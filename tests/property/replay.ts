import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

import { compileSource } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import type { GeneratedBuild } from "../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRunResult,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../src/runtime/entries/library.js";
import { CheckpointError } from "../../src/runtime/snapshot/checkpoint-json.js";
import { loadPlay } from "../helpers/expected-play/trace.js";
import { emittedSession } from "../helpers/type-core/emitted-build.js";
import {
  createNearValidSourceCase,
  createValidSourceCase,
  MAX_SOURCE_FUZZ_LENGTH,
  type NearValidSourceCase,
  type ValidSourceCase,
} from "./source-fuzz.js";

// Properties of the compiler and of sessions of generated code over seeded cases, and fixed checks of the host
// operations, the save and the readers that refuse malformed data.

export const PROPERTY_DEFAULT_SEED = 1_364_229_357;
export const PROPERTY_DEFAULT_RUNS = 128;
export const MAX_PROPERTY_RUNS = 100_000;

const REJECTION_VARIANTS = ["time-completion", "duplicate-settlement"] as const;
const MALFORMED_VARIANTS = ["plan", "save-state", "save-text"] as const;

export interface PropertyCampaignConfig {
  readonly seed: number;
  readonly runs: number;
  readonly caseIndex?: number;
}

export interface PropertyCaseResult {
  readonly index: number;
  readonly id: string;
  readonly boundary: string;
  readonly context: string;
  readonly source?: string;
}

export interface PropertyCampaignResult {
  readonly seed: number;
  readonly runs: number;
  readonly executed: number;
  readonly firstCase: PropertyCaseResult;
  readonly lastCase: PropertyCaseResult;
}

export interface PropertyDefinition {
  readonly id: string;
  readonly boundary: string;
  readonly prepare: (seed: number, index: number) => PreparedPropertyCase;
}

/** A seed-independent fixture that runs once rather than in generated campaign slots. */
export interface FixedPropertyCheck {
  readonly id: string;
  readonly boundary: string;
  readonly variant: string;
  readonly execute: () => Promise<void>;
}

export interface PropertyCampaignDependencies {
  readonly compileSource?: typeof compileSource;
  readonly createValidSourceCase?: typeof createValidSourceCase;
  readonly createNearValidSourceCase?: typeof createNearValidSourceCase;
}

interface PreparedPropertyCase {
  readonly result: PropertyCaseResult;
  readonly execute: () => void;
}

interface PropertyCaseContext {
  readonly description: string;
  readonly source?: string;
}

const PROPERTIES = createPropertyDefinitions();

export class PropertyCampaignFailure extends Error {
  public constructor(
    readonly config: PropertyCampaignConfig,
    readonly result: PropertyCaseResult,
    readonly replayCommand: string,
    cause: unknown,
  ) {
    const causeText = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    const sourceLines =
      result.source === undefined ? [] : ["source-begin", result.source, "source-end"];

    super(
      [
        "Property campaign failed.",
        `seed=${config.seed}`,
        `runs=${config.runs}`,
        `case=${result.index}`,
        `property=${result.id}`,
        `boundary=${result.boundary}`,
        `context=${result.context}`,
        ...sourceLines,
        `replay=${replayCommand}`,
        `cause=${causeText}`,
      ].join("\n"),
      { cause },
    );
    this.name = "PropertyCampaignFailure";
  }
}

export function createPropertyDefinitions(
  overrides: PropertyCampaignDependencies = {},
): readonly PropertyDefinition[] {
  const dependencies = {
    compileSource: overrides.compileSource ?? compileSource,
    createValidSourceCase: overrides.createValidSourceCase ?? createValidSourceCase,
    createNearValidSourceCase: overrides.createNearValidSourceCase ?? createNearValidSourceCase,
  };

  return [
    ordinaryProperty(
      "same-seed-is-deterministic",
      "compile/run",
      describeSameSeed,
      assertSameSeedIsDeterministic,
    ),
    sourceProperty(
      "valid-source-pipeline",
      "compiler module compile/run",
      dependencies.createValidSourceCase,
      (scenario, seed, index) =>
        assertValidSourcePipeline(scenario, seed, index, dependencies.compileSource),
    ),
    sourceProperty(
      "near-valid-source-diagnostics",
      "compiler module compile",
      dependencies.createNearValidSourceCase,
      (scenario) => assertNearValidSourceDiagnostics(scenario, dependencies.compileSource),
    ),
  ];
}

/** Fixed operation, rejection, save and malformed-input fixtures consume no RNG. */
export function createFixedPropertyChecks(): readonly FixedPropertyCheck[] {
  return [
    {
      id: "operation-closure",
      boundary: "session operation",
      variant: "run-observeTime-completeAction",
      execute: assertOperationClosure,
    },
    ...REJECTION_VARIANTS.map((variant) => ({
      id: "rejected-completion-is-atomic",
      boundary: "completeAction",
      variant,
      execute: () => assertRejectedCompletionIsAtomic(variant),
    })),
    {
      id: "save-roundtrip-and-resume",
      boundary: "save/restore",
      variant: "wait-save-restore-resume",
      execute: assertSaveRoundTripAndResume,
    },
    ...MALFORMED_VARIANTS.map((variant) => ({
      id: "malformed-boundary-rejection",
      boundary: "external/persistence validation",
      variant,
      execute: () => assertMalformedBoundaryRejection(variant),
    })),
  ];
}

/** Runs every fixed check once and returns how many ran; a failure names its check. */
export async function runFixedPropertyChecks(
  checks: readonly FixedPropertyCheck[] = createFixedPropertyChecks(),
): Promise<number> {
  for (const check of checks) {
    try {
      await check.execute();
    } catch (error) {
      const causeText = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      throw new Error(
        [
          "Fixed property check failed.",
          `property=${check.id}`,
          `boundary=${check.boundary}`,
          `variant=${check.variant}`,
          `cause=${causeText}`,
        ].join("\n"),
        { cause: error },
      );
    }
  }
  return checks.length;
}

export function defaultPropertyCampaignConfig(): PropertyCampaignConfig {
  return Object.freeze({ seed: PROPERTY_DEFAULT_SEED, runs: PROPERTY_DEFAULT_RUNS });
}

export function parsePropertyCliArguments(argv: readonly string[]): PropertyCampaignConfig {
  let seed = PROPERTY_DEFAULT_SEED;
  let runs = PROPERTY_DEFAULT_RUNS;
  let caseIndex: number | undefined;
  const seen = new Set<string>();

  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index]!;
    if (seen.has(option)) {
      throw new Error(`Duplicate option: ${option}`);
    }
    seen.add(option);

    const raw = argv[index + 1];
    if (raw === undefined || raw.startsWith("--")) {
      throw new Error(`Missing value for ${option}.`);
    }
    index += 1;

    const value = parseDecimal(option, raw, option === "--case");
    switch (option) {
      case "--seed":
        seed = value;
        break;
      case "--runs":
        runs = value;
        break;
      case "--case":
        caseIndex = value;
        break;
      default:
        throw new Error(`Unknown option: ${option}`);
    }
  }

  const config = caseIndex === undefined ? { seed, runs } : { seed, runs, caseIndex };
  validateConfig(config);
  return Object.freeze(config);
}

export function runPropertyCampaign(
  config: PropertyCampaignConfig,
  definitions: readonly PropertyDefinition[] = PROPERTIES,
): PropertyCampaignResult {
  validateConfig(config);
  const count = config.caseIndex === undefined ? config.runs : 1;
  let firstCase: PropertyCaseResult | undefined;
  let lastCase: PropertyCaseResult | undefined;

  for (let offset = 0; offset < count; offset += 1) {
    const index = config.caseIndex ?? offset;
    const definition = definitions[index % definitions.length]!;
    let result = fallbackPropertyCaseResult(index, definition);

    try {
      const prepared = definition.prepare(config.seed, index);
      result = prepared.result;
      prepared.execute();
    } catch (error) {
      throw new PropertyCampaignFailure(config, result, createReplayCommand(config, index), error);
    }

    firstCase ??= result;
    lastCase = result;
  }

  if (firstCase === undefined || lastCase === undefined) {
    throw new Error("The property campaign did not select a case.");
  }
  return Object.freeze({
    seed: config.seed,
    runs: config.runs,
    executed: count,
    firstCase,
    lastCase,
  });
}

export function createReplayCommand(
  config: Pick<PropertyCampaignConfig, "seed" | "runs">,
  caseIndex: number,
): string {
  return [
    "pnpm run test:property",
    `--seed ${config.seed}`,
    `--runs ${config.runs}`,
    `--case ${caseIndex}`,
  ].join(" ");
}

export async function runPropertyCli(argv: readonly string[]): Promise<number> {
  try {
    const config = parsePropertyCliArguments(argv);
    if (config.caseIndex === undefined) {
      const checks = await runFixedPropertyChecks();
      process.stdout.write(`fixed property checks passed executed=${checks}\n`);
    }
    const result = runPropertyCampaign(config);
    process.stdout.write(
      `property campaign passed seed=${result.seed} runs=${result.runs} executed=${result.executed}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

function ordinaryProperty(
  id: string,
  boundary: string,
  describe: (seed: number, index: number) => PropertyCaseContext,
  execute: (seed: number, index: number) => void,
): PropertyDefinition {
  return {
    id,
    boundary,
    prepare: (seed, index) => ({
      result: createPropertyCaseResult(seed, index, id, boundary, describe(seed, index)),
      execute: () => execute(seed, index),
    }),
  };
}

function sourceProperty<T extends ValidSourceCase | NearValidSourceCase>(
  id: string,
  boundary: string,
  createScenario: (seed: number, index: number) => T,
  executeScenario: (scenario: T, seed: number, index: number) => void,
): PropertyDefinition {
  return {
    id,
    boundary,
    prepare: (seed, index) => {
      const scenario = createScenario(seed, index);
      return {
        result: createPropertyCaseResult(seed, index, id, boundary, describeSourceCase(scenario)),
        execute: () => executeScenario(scenario, seed, index),
      };
    },
  };
}

function createPropertyCaseResult(
  seed: number,
  index: number,
  id: string,
  boundary: string,
  context: PropertyCaseContext,
): PropertyCaseResult {
  return Object.freeze({
    index,
    id,
    boundary,
    context: formatCaseContext(seed, index, context),
    ...(context.source === undefined ? {} : { source: context.source }),
  });
}

function fallbackPropertyCaseResult(
  index: number,
  definition: PropertyDefinition,
): PropertyCaseResult {
  return Object.freeze({
    index,
    id: definition.id,
    boundary: definition.boundary,
    context: "preparation-failure context=unavailable",
  });
}

/** `source`'s generated build, and a fresh session of it at zero reading time, not yet run. */
async function freshSession(
  source: string,
): Promise<{ build: GeneratedBuild<GeneratedLibrary>; session: GeneratedRuntimeSession }> {
  const plan = compilePlan(source);
  const build = await loadPlay(plan, generateJavaScript(plan));
  return { build, session: createFreshGeneratedSession(build, IMMEDIATE) };
}

const IMMEDIATE = { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 } as const;

/** One button's life: `run`, `observeTime` and `completeAction` in turn, each result and the save after it checked. */
async function assertOperationClosure(): Promise<void> {
  const { build, session } = await freshSession('showButton "Go"\nwait 1 ms\nexit');
  const requested = assertButtonRequested(session, session.run());
  assertSaveReadsBack(build, session);

  const observed = session.observeTime(1);
  // Nothing is due while the button waits, so scene time reaches the observed time.
  assert.deepEqual(observed.outcome, { kind: "observed", currentSessionTimeMs: 1 });
  assert.equal(session.view().observedSessionTimeMs, 1);
  assert.equal(session.view().currentSessionTimeMs, 1);
  assert.deepEqual(session.view().foregroundAction, requested);
  assert.deepEqual(observed.events, []);
  assertSaveReadsBack(build, session);

  assertButtonCompleted(session, session.completeAction(buttonCompletion(requested)), requested);
  assertSaveReadsBack(build, session);

  session.run();
  assert.equal(session.view().foregroundAction?.kind, "delay");
}

function assertButtonRequested(session: GeneratedRuntimeSession, result: GeneratedRunResult) {
  const action = session.view().foregroundAction;
  assert.equal(session.view().status, "waiting");
  assert.ok(action?.kind === "interaction" && action.interactionKind === "button");
  assert.deepEqual(
    result.events.map((event) => (event.kind === "actionRequested" ? event.action : event.kind)),
    [action],
  );
  return action;
}

function assertButtonCompleted(
  session: GeneratedRuntimeSession,
  result: ReturnType<GeneratedRuntimeSession["completeAction"]>,
  action: ReturnType<typeof assertButtonRequested>,
): void {
  assert.equal(result.outcome.kind, "completed");
  assert.ok(result.outcome.kind === "completed");
  const { settlement } = result.outcome;
  assert.equal(settlement.actionId, action.actionId);
  assert.equal(settlement.actionKind, "interaction");
  assert.equal(settlement.interactionKind, "button");
  assert.equal(settlement.settlementKind, "completed");
  assert.equal(settlement.requestEventSequence, action.requestEventSequence);
  assert.equal(settlement.place, action.place);
  assert.deepEqual(session.inspectState().state.lastSettlement, settlement);
  assert.equal(session.view().foregroundAction, null);
  assert.equal(session.view().status, "running");
  const completed = result.events.at(-1);
  assert.ok(completed?.kind === "actionCompleted");
  assert.equal(completed.sequence, settlement.completionEventSequence);
  assert.deepEqual(completed.settlement, settlement);
}

async function assertRejectedCompletionIsAtomic(
  variant: (typeof REJECTION_VARIANTS)[number],
): Promise<void> {
  // Time reaches a wait only through observation; a button can be completed only once.
  const { session } = await freshSession(
    variant === "time-completion" ? "wait 10 ms\nexit" : 'showButton "Go"\nexit',
  );
  session.run();
  const waiting = session.view().foregroundAction!;
  const request =
    variant === "time-completion"
      ? {
          actionId: waiting.actionId,
          actionKind: "delay",
          payload: { kind: "time", currentSessionTimeMs: 10 },
        }
      : buttonCompletion(waiting);
  const settled = variant === "duplicate-settlement" ? session.completeAction(request) : undefined;
  // The first activation settles the button (`operation-closure` checks how).
  if (settled !== undefined) assert.equal(settled.outcome.kind, "completed");
  const before = session.exportSave();
  const result = session.completeAction(request);

  if (settled === undefined) {
    assert.equal(result.outcome.kind, "invalidPayload");
  } else {
    assert.deepEqual(result.outcome, { ...settled.outcome, kind: "alreadySettled" });
  }
  assert.equal(session.exportSave(), before);
  assert.deepEqual(result.events, []);
}

async function assertSaveRoundTripAndResume(): Promise<void> {
  const { build, session } = await freshSession('wait 1 ms\nsay "done"\nexit');
  session.run();
  assert.equal(session.view().foregroundAction?.kind, "delay");
  const restored = restoreGeneratedSession(build, session.exportSave());
  assert.equal(restored.exportSave(), session.exportSave());

  assert.deepEqual(restored.observeTime(1), session.observeTime(1));
  assert.equal(restored.exportSave(), session.exportSave());
  assert.deepEqual(restored.run(), session.run());
  assert.equal(session.view().status, "halted");
  assert.equal(restored.exportSave(), session.exportSave());
}

function assertSameSeedIsDeterministic(seed: number, index: number): void {
  const plan = compilePlan('let value = randomInteger(1..=100)\nsay "${value}"\nexit');
  const runtimeSeed = caseSeed(seed, index);
  const first = emittedSession(plan, "release", { seed: runtimeSeed });
  const second = emittedSession(plan, "release", { seed: runtimeSeed });

  assert.deepEqual(second.run(), first.run());
  assert.equal(first.view().status, "halted");
  assert.equal(second.exportSave(), first.exportSave());
}

function describeSameSeed(): PropertyCaseContext {
  return { description: "randomInteger same-source same-seed source=repository-authored" };
}

async function assertMalformedBoundaryRejection(
  variant: (typeof MALFORMED_VARIANTS)[number],
): Promise<void> {
  switch (variant) {
    case "plan": {
      const plan = compilePlan("exit");
      assert.equal(validateInstructionPlan({ ...plan, version: plan.version + 1 }).valid, false);
      break;
    }
    case "save-state": {
      const { build, session } = await freshSession("wait 1 ms\nexit");
      session.run();
      // EVIDENCE: a generated save is JSON whose `state` holds the session's status.
      const save = JSON.parse(session.exportSave()) as { state: { status: string } };
      save.state.status = "invalid";
      assert.throws(() => restoreGeneratedSession(build, JSON.stringify(save)), CheckpointError);
      break;
    }
    case "save-text": {
      const { build } = await freshSession("exit");
      assert.throws(() => restoreGeneratedSession(build, "{}"), CheckpointError);
      break;
    }
  }
}

function assertValidSourcePipeline(
  scenario: ValidSourceCase,
  seed: number,
  index: number,
  compile: typeof compileSource,
): void {
  assert.ok(scenario.source.length <= MAX_SOURCE_FUZZ_LENGTH, scenario.variant);

  const runtimeSeed = caseSeed(seed, index);
  const first = emittedSession(compilePlan(scenario.source, compile), "release", {
    seed: runtimeSeed,
  });
  const second = emittedSession(compilePlan(scenario.source, compile), "release", {
    seed: runtimeSeed,
  });

  assert.deepEqual(second.run(), first.run(), scenario.variant);
  assert.equal(first.view().status, "halted", scenario.variant);
  assert.equal(second.exportSave(), first.exportSave(), scenario.variant);
}

function assertNearValidSourceDiagnostics(
  scenario: NearValidSourceCase,
  compile: typeof compileSource,
): void {
  assert.ok(scenario.source.length <= MAX_SOURCE_FUZZ_LENGTH, scenario.variant);

  const first = compile(scenario.source);
  const second = compile(scenario.source);
  assert.equal(first.plan, null, scenario.variant);
  assert.equal(second.plan, null, scenario.variant);
  assert.ok(first.diagnostics.length > 0, scenario.variant);
  assert.deepEqual(diagnosticShape(second), diagnosticShape(first), scenario.variant);
  assert.deepEqual(
    first.diagnostics.map((diagnostic) => diagnostic.code),
    scenario.diagnosticCodes,
  );

  for (const diagnostic of first.diagnostics) {
    assert.ok(diagnostic.span.start.offset <= diagnostic.span.end.offset);
    assert.ok(diagnostic.span.start.offset >= 0);
    assert.ok(diagnostic.span.end.offset <= scenario.source.length);
  }
}

function describeSourceCase(scenario: ValidSourceCase | NearValidSourceCase): PropertyCaseContext {
  const diagnostic =
    "diagnosticCodes" in scenario ? ` diagnostic=${scenario.diagnosticCodes.join(",")}` : "";
  return {
    description: [
      `classification=${scenario.classification}`,
      `family=${scenario.family}`,
      `variant=${scenario.variant}${diagnostic}`,
    ].join(" "),
    source: scenario.source,
  };
}

function diagnosticShape(result: ReturnType<typeof compileSource>) {
  return result.diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.span.start.offset,
    diagnostic.span.end.offset,
  ]);
}

function compilePlan(
  source: string,
  compile: typeof compileSource = compileSource,
): InstructionPlan {
  const compiled = compile(source);
  assert.deepEqual(compiled.diagnostics, [], source);
  if (compiled.plan === null) {
    throw new Error(`Expected a compiled plan for source:\n${source}`);
  }
  assert.equal(validateInstructionPlan(compiled.plan).valid, true);
  return compiled.plan;
}

function buttonCompletion(action: { readonly actionId: number }): {
  readonly actionId: number;
  readonly actionKind: "interaction";
  readonly interactionKind: "button";
  readonly payload: { readonly kind: "activate" };
} {
  return {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "button",
    payload: { kind: "activate" },
  };
}

function assertSaveReadsBack(
  build: GeneratedBuild<GeneratedLibrary>,
  session: GeneratedRuntimeSession,
): void {
  const save = session.exportSave();
  assert.equal(restoreGeneratedSession(build, save).exportSave(), save);
}

function validateConfig(config: PropertyCampaignConfig): void {
  if (!Number.isSafeInteger(config.seed) || config.seed < 1 || config.seed > 0xffff_ffff) {
    throw new Error("--seed must be an integer from 1 through 4294967295.");
  }
  if (!Number.isSafeInteger(config.runs) || config.runs < 1 || config.runs > MAX_PROPERTY_RUNS) {
    throw new Error(`--runs must be an integer from 1 through ${MAX_PROPERTY_RUNS}.`);
  }
  if (
    config.caseIndex !== undefined &&
    (!Number.isSafeInteger(config.caseIndex) ||
      config.caseIndex < 0 ||
      config.caseIndex >= config.runs)
  ) {
    throw new Error(`--case must be an integer from 0 through ${config.runs - 1}.`);
  }
}

function parseDecimal(option: string, raw: string, allowZero: boolean): number {
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new Error(`${option} must be a base-10 integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || (!allowZero && value === 0)) {
    throw new Error(`${option} is outside the supported range.`);
  }
  return value;
}

function caseSeed(seed: number, index: number): number {
  const mixed = (seed ^ Math.imul(index + 1, 0x9e37_79b1)) >>> 0;
  return mixed === 0 ? 1 : mixed;
}

function formatCaseContext(seed: number, index: number, context: PropertyCaseContext): string {
  return `variantSeed=${caseSeed(seed, index)} ${context.description}`;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  process.exitCode = await runPropertyCli(process.argv.slice(2));
}
