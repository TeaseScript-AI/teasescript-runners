import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRandomOptions,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import {
  RuntimeDebugContext,
  type RuntimeDebugTraceOptions,
} from "../../../src/runtime/debug/debug-trace.js";
import type { RandomDrawView } from "../../../src/runtime/random/random-control.js";
import type { RuntimeSessionVariablePreviews } from "../../../src/runtime/debug/session-views.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import { PlayHost } from "../generated-play/fixtures.js";
import { type HostOperation, Play } from "../generated-play/play.js";
import type { GeneratedTable } from "../../../src/plan/generated-table.js";

// The value trace's parity (#3027 step 7; `docs/runtime/DEBUGGING.md`, "Debug trace"): a session of generated code's
// debug form, traced, gives the trace frozen in `expected/` for the same source and host operations, first from
// the interpreter (#1695): each check's digest, and one readable observation per case. Beside it an untraced twin of the
// same build and the release form must give the traced side's events and saves: a trace changes nothing it observes.

/** A source the comparison plays: its text, its trace's options, and the host's globals at the start. */
export interface TraceCase {
  readonly name: string;
  readonly source: string;
  readonly trace?: RuntimeDebugTraceOptions;
  readonly globals?: FreshRuntimeOptions["globals"];
  /** The host's globals the compiler is told of, by name. */
  readonly declared?: readonly string[];
  /** The host's player profile at the start (`playerProfile`). */
  readonly playerProfile?: FreshRuntimeOptions["playerProfile"];
  /** Whether a save waits for the host's acknowledgement (`persistentScriptStorage`). */
  readonly persistent?: boolean;
  /** In a record run, whether the play presses each shown permanent button (`Play`'s `"shown"`). */
  readonly presses?: boolean;
  /** In a record run, the host's outcome where it has a choice (`Play`'s policy, `"first"` by default). */
  readonly policy?: "first" | "last";
  /** In a record run, whether a timed interaction times out, observed at its deadline, instead of being answered. */
  readonly timeouts?: boolean;
  /** An external storage edit (Debug's), made on every side before host operation `before`. */
  readonly edit?: { readonly before: number; readonly key: string; readonly value: number | null };
  /** The modes it is played in, all of them by default. */
  readonly modes?: readonly TraceMode[];
}

/**
 * How the generated side is driven: `step`, `event` and `stepRun` take Step, Step to event, or Step then Run on in
 * place of `run`; `attach` begins the trace at the third operation; `restore` saves and restores the traced session
 * after the second; `pause` pauses each draw and resumes it, alternately natural and chosen; `choose` chooses at once.
 */
export const MODES = [
  "run",
  "step",
  "event",
  "stepRun",
  "attach",
  "restore",
  "pause",
  "choose",
] as const;
export type TraceMode = (typeof MODES)[number];

const FRESH = { seed: 0x2468ace1, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
const ATTACH = 3;
const RESTORE = 2;
/** After these operations the trace releases the first half of its records. */
const RELEASES = new Set([2, 4]);

/** The plan of `source`, as the case file compiles it, told of the host's globals `declared`. */
export function tracePlan(source: string, declared: readonly string[] = []): InstructionPlan {
  const compiled = compileProject([{ path: "main.tease", source }], {
    images: [],
    globals: [...declared],
  });
  if (compiled.plan === null) throw new Error(`The case does not compile: ${source}`);
  return compiled.plan;
}

/** A build of `plan` from a module text and its table. */
async function moduleBuild(
  plan: InstructionPlan,
  table: GeneratedTable,
  module: string,
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const url = `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`;
  // EVIDENCE: invariant: a generated module's default export is its program (`program-module.ts`).
  const loaded = (await import(url)) as { readonly default: ProgramFunction<GeneratedLibrary> };
  return loadBuild(plan, table, loaded.default);
}

/** The debug build of `plan` from the generator, its module changed in memory by `change` (a planted handoff). */
export function debugBuild(
  plan: InstructionPlan,
  change: (module: string) => string = (module) => module,
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const { table, module } = generateJavaScript(plan, { form: "debug" });
  return moduleBuild(plan, table, change(module));
}

/** The release build of `plan` from today's generator. */
export function releaseBuild(plan: InstructionPlan): Promise<GeneratedBuild<GeneratedLibrary>> {
  const { table, module } = generateJavaScript(plan);
  return moduleBuild(plan, table, module);
}

/** Where a play first differs. */
export interface TraceDifference {
  readonly path: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

/** A play's first difference, or how many records its trace made. */
export type TraceVerdict = TraceDifference | { readonly records: number };

/**
 * What a record run's play of a case in one mode gives its frozen files: the host operations an untraced session's
 * play chose, each check's label and digest, the digest of the records at the end of each command it stopped in, and
 * the last check's observation.
 */
export interface TraceRecording {
  readonly operations: FrozenPlay["operations"][number][];
  readonly checks: (readonly [string, string])[];
  readonly holds: Record<string, string>;
  last: { readonly label: string; readonly observation: TraceObservation } | null;
}

/** What a trace gives the host at a check (`observed`). */
export type TraceObservation = ReturnType<typeof observed>;

/** The frozen plays' file, and the readable observations'. */
export const PLAYS = "tests/runtime/chain/expected/value-trace.json";
export const OBSERVATIONS = "tests/runtime/chain/expected/value-trace-observations.json";
/** How both files are recorded again, as their headers say. */
const HOW =
  "node tools/test-runner/record-frozen.mjs dist/tests/runtime/chain/value-trace.test.js, after a build";

/**
 * A play's frozen host operations, each with the event sequences the play's untraced session gave it and whether that
 * session then waited; each mode's checks, their labels and the digests of their observations; and, in a stepping
 * mode, the digest of the records at the end of each command the generated side stopped in, before any release.
 */
interface FrozenPlay {
  readonly operations: readonly {
    readonly operation: HostOperation;
    readonly sequences: readonly number[];
    readonly waiting: boolean;
  }[];
  readonly checks: Readonly<Partial<Record<TraceMode, readonly (readonly [string, string])[]>>>;
  readonly holds?: Readonly<Partial<Record<TraceMode, Readonly<Record<string, string>>>>>;
}

/** A case's readable observation: the frozen one at the last check of a mode. */
interface FrozenObservation {
  readonly mode: TraceMode;
  readonly label: string;
  readonly observation: TraceObservation;
}

/** What a case's play is checked against. */
export interface TraceExpectation {
  readonly play: FrozenPlay;
  readonly observation: FrozenObservation;
}

/**
 * The frozen trace of each case, by name (`expected/value-trace.json` and `value-trace-observations.json`; how they
 * were recorded is in their `recorded` entries).
 */
export function traceExpectations(): {
  readonly plays: Readonly<Record<string, FrozenPlay>>;
  readonly observations: Readonly<Record<string, FrozenObservation>>;
} {
  // EVIDENCE: test data: the files this helper's cases were recorded into, their keys checked where they load.
  const { plays } = JSON.parse(readFileSync(PLAYS, "utf8")) as {
    readonly plays: Readonly<Record<string, FrozenPlay>>;
  };
  // EVIDENCE: test data: as `plays`.
  const { observations } = JSON.parse(readFileSync(OBSERVATIONS, "utf8")) as {
    readonly observations: Readonly<Record<string, FrozenObservation>>;
  };
  return { plays, observations };
}

/**
 * `item`'s frozen play and readable observation from its record run, one recording per mode in its modes' order: the
 * host operations each mode chose alike, and the first mode's last check.
 */
export function frozenTrace(
  item: TraceCase,
  recordings: readonly TraceRecording[],
): TraceExpectation {
  const modes = item.modes ?? MODES;
  const [first] = recordings;
  assert.equal(new Set(modes).size, modes.length, `${item.name}: a mode given twice`);
  assert.equal(recordings.length, modes.length, `${item.name}: a mode not recorded`);
  assert.ok(first?.last != null, `${item.name}: no check recorded`);
  for (const [index, recording] of recordings.entries())
    assert.deepEqual(
      recording.operations,
      first.operations,
      `${item.name}: ${modes[index]}'s host operations`,
    );
  const held = modes.flatMap((mode, index) => {
    const { holds } = recordings[index]!;
    return Object.keys(holds).length > 0 ? [[mode, holds] as const] : [];
  });
  return {
    play: {
      operations: first.operations,
      checks: Object.fromEntries(modes.map((mode, index) => [mode, recordings[index]!.checks])),
      ...(held.length > 0 ? { holds: Object.fromEntries(held) } : {}),
    },
    observation: { mode: modes[0]!, ...first.last },
  };
}

/**
 * Writes the two files from `traces`, each case's in `names`' order: a play a line, and an observation with a line for
 * each field and each record, so that a diff shows what moved. Both are written beside their files first and then put
 * in their places, the first put back if the second cannot be, so that a failed write leaves the pair as it was. Not
 * claimed: a process ended between the two. `paths` is for this helper's own test.
 */
export function writeTraceFiles(
  commit: string,
  names: readonly string[],
  traces: ReadonlyMap<string, TraceExpectation>,
  paths: { readonly plays: string; readonly observations: string } = {
    plays: PLAYS,
    observations: OBSERVATIONS,
  },
): void {
  const json = (value: unknown) => JSON.stringify(value);
  const observationText = ({ mode, label, observation }: FrozenObservation) =>
    `{"mode": ${json(mode)}, "label": ${json(label)}, "observation": {\n${Object.entries(
      observation,
    )
      .map(([key, value]) =>
        key === "records" && Array.isArray(value) && value.length > 0
          ? `  "records": [\n${value.map((record) => `    ${json(record)}`).join(",\n")}\n  ]`
          : `  ${json(key)}: ${json(value)}`,
      )
      .join(",\n")}\n}}`;
  assert.equal(
    new Set(names).size,
    names.length,
    "the trace files: not written, a case named twice",
  );
  const kept = names.map((name) => {
    const trace = traces.get(name);
    assert.ok(trace !== undefined, `the trace files: not written, ${name} not recorded`);
    return [name, trace] as const;
  });
  assert.equal(traces.size, names.length, "the trace files: not written, a trace of no case");
  const text = (kind: "plays" | "observations") =>
    `{\n"recorded": ${json({ how: HOW, commit })},\n${json(kind)}: {\n${kept
      .map(
        ([name, trace]) =>
          `${json(name)}: ${kind === "plays" ? json(trace.play) : observationText(trace.observation)}`,
      )
      .join(",\n")}\n}\n}\n`;
  const files = [
    [paths.plays, text("plays")],
    [paths.observations, text("observations")],
  ] as const;
  const staged = files.map(([file]) => `${file}.recording`);
  // The first file's bytes, put back if the second cannot be replaced after it was.
  const [[first]] = files;
  const before = existsSync(first) ? readFileSync(first) : null;
  let replaced = false;
  try {
    for (const [index, [, content]] of files.entries()) writeFileSync(staged[index]!, content);
    renameSync(staged[0]!, first);
    replaced = true;
    renameSync(staged[1]!, files[1][0]);
  } catch (error) {
    if (replaced) {
      if (before === null) rmSync(first, { force: true });
      else writeFileSync(first, before);
    }
    throw error;
  } finally {
    for (const file of staged) rmSync(file, { force: true });
  }
}

/** The digest of an observation, or of a command's records, as the frozen play holds it. */
function digestOf(value: TraceObservation | TraceObservation["records"]): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

/** An operation's events. */
interface Played<Event> {
  readonly events: readonly Event[];
  readonly outcome?: unknown;
}

/** A pause the generated side refuses at `site`: the play is played again answering that site at once. */
class Unsupported extends Error {
  constructor(readonly site: string) {
    super(`a pause generated code does not take at ${site}`);
  }
}

type VariableNames = readonly (readonly [number | "global", string])[];

function liveVariables(variables: RuntimeSessionVariablePreviews): VariableNames {
  const found: (readonly [number | "global", string])[] = variables.globals.map(
    (variable) => ["global", variable.name] as const,
  );
  for (const scope of [...variables.frames, ...variables.retainedScopes])
    for (const variable of scope.variables) found.push([scope.id, variable.name]);
  return found;
}

/** What a trace gives the host, comparable across engines: each engine's scope numbers named by first appearance. */
function observed(
  trace: RuntimeDebugContext,
  sequences: readonly number[],
  variables: VariableNames,
  keys: readonly string[],
) {
  const status = trace.status();
  const scopes = new Map<number | "global", string>();
  const scopeOf = (scope: number | "global") => {
    if (scope === "global") return "global";
    if (!scopes.has(scope)) scopes.set(scope, `s${scopes.size + 1}`);
    return scopes.get(scope)!;
  };
  const records = [];
  if (status.firstRecord !== null)
    for (let id = status.firstRecord; id <= status.lastRecord!; id += 1) {
      const record = trace.record(id)!;
      const { variable } = record;
      records.push({
        ...record,
        variable:
          variable === null ? null : { scope: scopeOf(variable.scope), name: variable.name },
      });
    }
  const { accountedBytes: _bytes, ...rest } = status;
  return {
    status: rest,
    records,
    outputs: trace.outputs(10_000),
    recent: trace.recentMessages(10_000),
    image: trace.stageImageRecord(),
    byEvent: sequences.map((sequence) => [sequence, trace.outputRecord(sequence)]),
    storage: keys.map((key) => [key, trace.storageRecord(key)]),
    variables: variables.map(([scope, name]) => [name, trace.variableRecord(scope, name)]),
  };
}

function difference(expected: unknown, actual: unknown, path = ""): TraceDifference | null {
  if (JSON.stringify(expected) === JSON.stringify(actual)) return null;
  if (
    typeof expected !== "object" ||
    typeof actual !== "object" ||
    expected === null ||
    actual === null
  )
    return { path, expected, actual };
  // EVIDENCE: invariant: both are non-null objects here, whose own keys are compared.
  const left = expected as Readonly<Record<string, unknown>>;
  // EVIDENCE: invariant: as `left`.
  const right = actual as Readonly<Record<string, unknown>>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const found = difference(left[key], right[key], `${path}/${key}`);
    if (found !== null) return found;
  }
  return { path, expected, actual };
}

function applyGenerated(
  session: GeneratedRuntimeSession,
  operation: HostOperation,
  host: PlayHost,
  options: GeneratedRandomOptions,
): Played<GeneratedEvent> {
  switch (operation.kind) {
    case "run":
      return session.run(options);
    case "observeTime":
      return session.observeTime(operation.nowMs, operation.reports, options);
    case "completeAction":
      return session.completeAction(operation.request, {
        ...options,
        capturedMedia: host.admission,
      });
    case "updateInteraction":
      return session.updateInteraction(
        operation.request,
        options.debugTrace === undefined ? {} : { debugTrace: options.debugTrace },
      );
    case "reportMediaLoad":
      return session.reportMediaLoad(operation.mediaId, operation.report, options);
    case "pressPermanentButton":
      return session.pressPermanentButton(operation.buttonId, options);
  }
}

/** A command on a debug session in `mode`: Step or Step to event in place of `run`, or Step then Run on. */
function applyDebug(
  session: GeneratedRuntimeSession,
  operation: HostOperation,
  host: PlayHost,
  options: GeneratedRandomOptions,
  mode: TraceMode,
  atHold: () => void,
): Played<GeneratedEvent> {
  if (operation.kind !== "run" || (mode !== "step" && mode !== "event" && mode !== "stepRun"))
    return applyGenerated(session, operation, host, options);
  const command = mode === "event" ? "stepToEvent" : "step";
  const events = [...session[command](options).events, ...session.run(options).events];
  const held = () => session.statementStop() !== null || session.eventStop() !== null;
  if (mode === "stepRun") {
    if (held()) {
      atHold();
      events.push(...session.runOn(options).events);
    }
    return { events };
  }
  for (let guard = 0; held(); guard += 1) {
    if (guard > 100_000) throw new Error("Stepping does not end.");
    atHold();
    events.push(...session[command](options).events);
  }
  return { events };
}

function saveOf(session: GeneratedRuntimeSession): string {
  try {
    return session.exportSave();
  } catch (error) {
    return `no save: ${String(error instanceof Error ? error.message : error)}`;
  }
}

/** The draw a generated session waits at. */
function pendingDraw(session: GeneratedRuntimeSession): RandomDrawView | null {
  return session.view().randomDraw;
}

/**
 * Plays `item` in `mode` on `debug` traced, with an untraced twin of `debug` and `release` beside it, by `expected`'s
 * host operations, checking the trace against `expected` after every host operation and every resume. Gives the first
 * difference, or the count of records; a draw site the generated side cannot pause at is answered at once. `alter`
 * changes each observation before it is checked, to show a changed trace refused.
 */
export function traceParity(
  item: TraceCase,
  mode: TraceMode,
  debug: GeneratedBuild<GeneratedLibrary>,
  release: GeneratedBuild<GeneratedLibrary>,
  expected: TraceExpectation,
  alter: (observation: TraceObservation) => TraceObservation = (observation) => observation,
): TraceVerdict {
  const verdict = excluding((excluded) =>
    play(item, mode, excluded, debug, release, expected, alter),
  );
  return "path" in verdict ? verdict : { records: verdict.records };
}

/**
 * A record run's play of `item` in `mode`: as `traceParity`, with the host operations an untraced release session's
 * play chooses (`Play`, by `item`'s `policy`, `presses` and `timeouts`), and each check recorded instead of compared.
 */
export function recordTrace(
  item: TraceCase,
  mode: TraceMode,
  debug: GeneratedBuild<GeneratedLibrary>,
  release: GeneratedBuild<GeneratedLibrary>,
): TraceDifference | (TraceRecording & { readonly records: number }) {
  const verdict = excluding((excluded) =>
    play(item, mode, excluded, debug, release, null, (observation) => observation),
  );
  if ("path" in verdict) return verdict;
  if (verdict.recording === null) throw new Error("A record run's play recorded nothing.");
  return { ...verdict.recording, records: verdict.records };
}

/** `attempt` again with each draw site the generated side cannot pause at answered at once. */
function excluding(attempt: (excluded: ReadonlySet<string>) => PlayVerdict): PlayVerdict {
  const excluded = new Set<string>();
  for (;;)
    try {
      return attempt(excluded);
    } catch (error) {
      if (!(error instanceof Unsupported) || excluded.has(error.site) || excluded.size > 30)
        throw error;
      excluded.add(error.site);
    }
}

/** A play's first difference, or its count of records and, in a record run, what it recorded. */
type PlayVerdict =
  TraceDifference | { readonly records: number; readonly recording: TraceRecording | null };

/** A record run's chooser of host operations: the untraced session, its play, and what is recorded. */
interface Choosing {
  readonly decider: GeneratedRuntimeSession;
  readonly driver: Play;
  readonly recording: TraceRecording;
}

/** A timed interaction's answer replaced by an observation of its deadline (`TraceCase.timeouts`). */
function timedOut(session: GeneratedRuntimeSession, operation: HostOperation): HostOperation {
  const action = session.view().foregroundAction;
  if (
    operation.kind !== "completeAction" ||
    action?.kind !== "interaction" ||
    action.timeoutMs === null
  )
    return operation;
  const nowMs = action.createdAtMs + (action.pausedMs ?? 0) + action.timeoutMs;
  return { kind: "observeTime", nowMs, reports: [], answers: null };
}

/** The record run's next host operation, applied to its untraced session, which decides its events and waiting. */
function chooseOperation(
  choosing: Choosing | null,
  next: HostOperation | string,
  timeouts: boolean,
  host: PlayHost,
) {
  if (choosing === null || typeof next === "string")
    throw new Error("No host operation to choose.");
  const operation = timeouts ? timedOut(choosing.decider, next) : next;
  const chosen = applyGenerated(choosing.decider, operation, host, {});
  const step = {
    operation,
    sequences: chosen.events.map((event) => event.sequence),
    waiting: choosing.decider.view().status === "waiting",
  };
  choosing.recording.operations.push(step);
  return { ...step, chosen };
}

function play(
  item: TraceCase,
  mode: TraceMode,
  excluded: ReadonlySet<string>,
  debug: GeneratedBuild<GeneratedLibrary>,
  release: GeneratedBuild<GeneratedLibrary>,
  expected: TraceExpectation | null,
  alter: (observation: TraceObservation) => TraceObservation,
): PlayVerdict {
  const host = new PlayHost();
  const pausing = mode === "pause";
  let asked = "";
  const decide = (draw: RandomDrawView) => {
    asked = draw.site;
    return excluded.has(draw.site) ? { kind: "natural" as const } : { kind: "suspend" as const };
  };
  const chooseNatural = (draw: RandomDrawView) =>
    draw.natural.kind === "failure"
      ? { kind: "natural" as const }
      : { kind: "choose" as const, outcome: draw.natural };
  const control = pausing ? { decide } : mode === "choose" ? { decide: chooseNatural } : null;
  const generatedControl =
    control === null ? {} : { randomControl: pausing ? { mayPause: true, ...control } : control };
  // Read once: a case may make its globals when they are read.
  const { globals } = item;
  const fresh = {
    ...FRESH,
    ...(globals === undefined ? {} : { globals }),
    ...(item.playerProfile === undefined ? {} : { playerProfile: item.playerProfile }),
    ...(item.persistent === true ? { persistentScriptStorage: true } : {}),
  };
  let actual = createFreshGeneratedSession(debug, fresh, undefined, generatedControl);
  const plain = createFreshGeneratedSession(debug, fresh, undefined, generatedControl);
  // A random control's modes compare nothing of the release form's (events and saves alike).
  const releaseSide =
    pausing || mode === "choose" ? null : createFreshGeneratedSession(release, fresh);
  const actualTrace = new RuntimeDebugContext(item.trace);
  const checks = expected === null ? [] : expected.play.checks[mode];
  if (checks === undefined) throw new Error(`No frozen checks of ${item.name} in ${mode}.`);
  const decider = expected === null ? createFreshGeneratedSession(release, fresh) : null;
  const choosing: Choosing | null =
    decider === null
      ? null
      : {
          decider,
          driver: new Play(
            decider,
            host,
            item.policy ?? "first",
            { answers: 50, sceneTimeMs: 3_600_000, pressesPerBlock: 2 },
            "deadlines",
            item.presses === true ? "shown" : [],
          ),
          recording: { operations: [], checks: [], holds: {}, last: null },
        };
  const recording = choosing?.recording ?? null;
  let checked = 0;
  // The event sequences the trace is asked about: each operation's, as the play's untraced session gave them, and
  // each resume's.
  const sequences: number[] = [];
  const storedKeys = new Set<string>();
  const check = (label: string): TraceDifference | null => {
    for (const entry of plain.inspectState().state.scriptStorage) storedKeys.add(entry.key);
    const keys = [...storedKeys].sort();
    const got = alter(
      observed(actualTrace, sequences, liveVariables(actual.variables().variables), keys),
    );
    if (expected === null) {
      recording?.checks.push([label, digestOf(got)]);
      if (recording !== null) recording.last = { label, observation: got };
      return null;
    }
    const frozen = checks[checked];
    checked += 1;
    if (frozen === undefined)
      return {
        path: `${label}: a check the frozen play did not make`,
        expected: null,
        actual: got,
      };
    const [frozenLabel, digest] = frozen;
    if (frozenLabel !== label)
      return { path: `${label}: the check`, expected: frozenLabel, actual: label };
    const { observation } = expected;
    if (observation.mode === mode && checked === checks.length) {
      if (observation.label !== label)
        return {
          path: `${label}: the readable observation's check`,
          expected: observation.label,
          actual: label,
        };
      const found = difference(observation.observation, got);
      if (found !== null) return { ...found, path: `${label}: ${found.path}` };
    }
    return digestOf(got) === digest
      ? null
      : {
          path: `${label}: the digest of the frozen observation; its ${observation.mode} mode's last observation is readable in ${OBSERVATIONS}`,
          expected: digest,
          actual: got,
        };
  };
  // At a stop of the generated side, its records so far are the first of the command's, which the frozen play holds.
  const holds: unknown[][] = [];
  const atHold = () => holds.push(observed(actualTrace, [], [], []).records);
  const heldDigests = expected?.play.holds?.[mode] ?? {};
  let resumes = 0;
  let next: HostOperation | string = choosing?.driver.first() ?? "";
  for (let index = 1; ; index += 1) {
    const frozen = expected?.play.operations[index - 1];
    if (expected === null ? typeof next === "string" : frozen === undefined) break;
    if (expected === null && index > 500) throw new Error("The play does not end.");
    const traced = mode !== "attach" || index >= ATTACH;
    const actualOptions = traced ? { debugTrace: actualTrace } : {};
    if (item.edit?.before === index) {
      const edit = { key: item.edit.key, value: item.edit.value };
      choosing?.decider.applyExternalStorageEdit(edit);
      const edited = actual.applyExternalStorageEdit(edit, actualOptions).events;
      const plainEdited = plain.applyExternalStorageEdit(edit).events;
      releaseSide?.applyExternalStorageEdit(edit);
      if (JSON.stringify(plainEdited) !== JSON.stringify(edited))
        return { path: `edit: events`, expected: plainEdited, actual: edited };
      const found = check("edit");
      if (found !== null) return found;
    }
    const {
      operation,
      sequences: decided,
      waiting,
      chosen,
    } = frozen === undefined
      ? chooseOperation(choosing, next, item.timeouts === true, host)
      : { ...frozen, chosen: null };
    sequences.push(...decided);
    holds.length = 0;
    let actualEvents;
    let plainEvents;
    try {
      actualEvents = applyDebug(actual, operation, host, actualOptions, mode, atHold).events;
      plainEvents = applyDebug(plain, operation, host, {}, mode, () => {}).events;
    } catch (error) {
      const text = error instanceof Error ? `${error.message}${error.name}` : String(error);
      if (pausing && /RandomSuspendUnsupported|cannot pause/u.test(text))
        throw new Unsupported(asked);
      throw error;
    }
    const releaseEvents =
      releaseSide === null ? [] : applyGenerated(releaseSide, operation, host, {}).events;
    const heldDigest = heldDigests[String(index)];
    if (recording !== null) {
      if (holds.length > 0)
        recording.holds[String(index)] = digestOf(observed(actualTrace, [], [], []).records);
    } else if (holds.length > 0 !== (heldDigest !== undefined))
      return {
        path: `operation ${index}: a stop in the command`,
        expected: heldDigest !== undefined,
        actual: holds.length > 0,
      };
    if (holds.length > 0) {
      const records = observed(actualTrace, [], [], []).records;
      if (recording === null && digestOf(records) !== heldDigest)
        return {
          path: `operation ${index}: the digest of the records at the command's end, frozen in ${PLAYS}; the case's last observation is readable in ${OBSERVATIONS}`,
          expected: heldDigest,
          actual: records,
        };
      for (const held of holds) {
        const found = difference(records.slice(0, held.length), held);
        if (found !== null)
          return { ...found, path: `operation ${index}, at a stop: ${found.path}` };
      }
    }
    if (JSON.stringify(plainEvents) !== JSON.stringify(actualEvents))
      return { path: `operation ${index}: events`, expected: plainEvents, actual: actualEvents };
    if (
      !pausing &&
      mode !== "choose" &&
      JSON.stringify(plainEvents) !== JSON.stringify(releaseEvents)
    )
      return {
        path: `operation ${index}: release events`,
        expected: plainEvents,
        actual: releaseEvents,
      };
    for (let guard = 0; pausing; guard += 1) {
      if (guard > 10_000) throw new Error("The pauses do not end.");
      const [traced, twin] = [pendingDraw(actual), pendingDraw(plain)];
      if ((traced === null) !== (twin === null))
        return { path: `operation ${index}: a pause`, expected: twin, actual: traced };
      if (traced === null || twin === null) break;
      if (JSON.stringify(twin) !== JSON.stringify(traced))
        return { path: `operation ${index}: the pending draw`, expected: twin, actual: traced };
      resumes += 1;
      const outcome = (draw: RandomDrawView) =>
        resumes % 2 === 1 || draw.natural.kind === "failure" ? "natural" : draw.natural;
      const resumed = [
        actual.resumeRandomDraw({ drawId: traced.drawId, outcome: outcome(traced) }, actualOptions),
        plain.resumeRandomDraw({ drawId: twin.drawId, outcome: outcome(twin) }),
      ] as const;
      for (const event of resumed[1].events) sequences.push(event.sequence);
      if (JSON.stringify(resumed[1].events) !== JSON.stringify(resumed[0].events))
        return {
          path: `operation ${index}: a resume's events`,
          expected: resumed[1].events,
          actual: resumed[0].events,
        };
      const found = check(`operation ${index}, a resume`);
      if (found !== null) return found;
    }
    const [tracedSave, plainSave, releaseSave] = [
      saveOf(actual),
      saveOf(plain),
      releaseSide === null ? "" : saveOf(releaseSide),
    ];
    if (plainSave !== tracedSave)
      return { path: `operation ${index}: save`, expected: plainSave, actual: tracedSave };
    const refused = plainSave.startsWith("no save") || releaseSave.startsWith("no save");
    if (waiting && !pausing && refused)
      return {
        path: `operation ${index}: save at a wait`,
        expected: "admitted",
        actual: `${plainSave} ${releaseSave}`,
      };
    if (!pausing && mode !== "choose" && !refused && plainSave !== releaseSave)
      return { path: `operation ${index}: release save`, expected: plainSave, actual: releaseSave };
    if (RELEASES.has(index))
      actualTrace.release(Math.floor((actualTrace.status().nextRecord - 1) / 2));
    const found = check(`operation ${index}`);
    if (found !== null) return found;
    if (mode === "restore" && index === RESTORE) {
      actual = restoreGeneratedSession(debug, actual.exportSave());
      actualTrace.reset("restore");
    }
    if (choosing !== null && chosen !== null)
      // EVIDENCE: invariant: a generated session's events are today's events' shape (`GeneratedEvent`).
      next = choosing.driver.next(
        operation,
        chosen.outcome,
        chosen.events as readonly InterpreterEvent[],
      );
  }
  if (expected !== null && checked !== checks.length)
    return {
      path: `the play's end, after ${checked} checks`,
      expected: `${checks.length} checks`,
      actual: `${checked} checks`,
    };
  return { records: actualTrace.status().nextRecord - 1, recording };
}
