import assert from "node:assert/strict";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { operandLabel, planLabel } from "../../../src/operand-labels.js";
import type { ExpressionPlan, Instruction, InstructionPlan } from "../../../src/plan/model.js";
import { sayStagesSelectively } from "../../../src/plan/say-staging.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileSourceWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import {
  differs,
  type ExpectedTrace,
  play,
  type PlayInput,
  runOnce,
} from "../../helpers/expected-play/expected-play.js";
import { emittedEntries } from "../../helpers/generated-play/emitted-calls.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";

// Generated code written by hand in the stage's module shape (`program(rt)`), played on the production session of
// generated code and checked against the rows its test states (`expected/`), recorded once from the interpreter.

export const HOST = { globals: ["hostValue"] };

/** The source each plan made here was compiled from: a play's identity in its expected row. */
const SOURCES = new WeakMap<InstructionPlan, string>();

/** `plan`, remembered as compiled from `source` (or a label naming how a stored plan was made from it). */
export function named<P extends InstructionPlan>(plan: P, source: string): P {
  SOURCES.set(plan, source);
  return plan;
}

/** The source `plan` was compiled from. */
export function sourceOf(plan: InstructionPlan): string {
  const source = SOURCES.get(plan);
  if (source === undefined)
    throw new Error("A played plan is one `program`, `corePlan` or `named` gave.");
  return source;
}

/**
 * The plan of `source`, a program to write code for, with the warnings its compile gives (`compileValidPlan`), and a
 * table to name its places in.
 */
export function program(
  source: string,
  options: Parameters<typeof compileValidPlan>[1] = HOST,
  warnings: readonly string[] = [],
): { plan: InstructionPlan; table: ProgramTable } {
  const plan = named(compileValidPlan(source, options, warnings), source);
  return { plan, table: new ProgramTable(plan, validatedPlanSha256(plan)) };
}

/** The index of the first instruction of `kind` that `matches`, and that instruction. */
export function first<K extends Instruction["kind"]>(
  plan: InstructionPlan,
  kind: K,
  matches: (instruction: Extract<Instruction, { kind: K }>) => boolean = () => true,
): { index: number; instruction: Extract<Instruction, { kind: K }> } {
  const isKind = (instruction: Instruction): instruction is Extract<Instruction, { kind: K }> =>
    instruction.kind === kind;
  const index = plan.instructions.findIndex(
    (instruction) => isKind(instruction) && matches(instruction),
  );
  const instruction = plan.instructions[index];
  assert.ok(instruction !== undefined && isKind(instruction), `the plan has no such '${kind}'`);
  return { index, instruction };
}

/**
 * main.tease's root region running `body` from the start place, `a` its activation record: the waiting form's shape
 * (`src/runtime/chain/README.md`, "A region in the waiting form"), one `try` whose catch is `rt.fault`. The body keeps
 * its temporaries in JavaScript locals, so the frame's slots stay unset: its frame at a fault is not the plan's.
 */
export function rootRegion(body: string): string {
  return [
    "function file0(fr) {",
    "    const a = fr.activation;",
    "    const v = rt.load(fr);",
    "    try {",
    "      switch (fr.place) {",
    `        case 0: {\n${body}\n        }`,
    "        default:",
    "          throw new Error(`No resume place ${fr.place} in main.tease's root region.`);",
    "      }",
    "    } catch (e) {",
    "      rt.fault(e, fr, v);",
    "      throw e;",
    "    }",
    "  }",
  ].join("\n");
}

/** A module whose file 0 runs `body`, with `constants` as its pool `K`, in the stage's shape. */
export function moduleText(body: string, constants: readonly unknown[]): string {
  return [
    `const K = JSON.parse(${JSON.stringify(JSON.stringify(constants))});`,
    "export default function program(rt) {",
    `  ${rootRegion(body)}`,
    "  return { files: [file0], functions: {}, blocks: {} };",
    "}",
  ].join("\n");
}

/** The play of `body` as main's root region of `plan`, checked against its row. */
export function compareModule(
  plan: InstructionPlan,
  table: ProgramTable,
  body: string,
  constants: readonly unknown[] = [],
  fresh: FreshRuntimeOptions = { seed: 7 },
): Promise<ExpectedTrace> {
  return playModule(plan, table, moduleText(body, constants), fresh);
}

/** How a play ended: its row's ending (`halted`, `failed`, `bound`, …). */
export function ending(trace: { readonly ending: string }): string {
  return trace.ending;
}

/** The events of every operation of `trace`, in order, each a plain record. */
export function eventsOf(trace: {
  readonly operations: readonly { readonly events: unknown }[];
}): readonly Readonly<Record<string, unknown>>[] {
  return trace.operations.flatMap((operation) => {
    assert.ok(Array.isArray(operation.events));
    // EVIDENCE: invariant: a trace's events are `projectRecord`'s, plain records.
    return operation.events as Readonly<Record<string, unknown>>[];
  });
}

/** The codes of `trace`'s developer warnings, in order. */
export function warningCodes(trace: Parameters<typeof eventsOf>[0]): string[] {
  return eventsOf(trace).flatMap((event) =>
    event.kind === "developerWarning" ? [String(event.code)] : [],
  );
}

/** Whether `body`, a deliberately wrong root region of `plan`, differs from `twin`, the right play, at `path`. */
export function moduleDiffers(
  plan: InstructionPlan,
  table: ProgramTable,
  body: string,
  constants: readonly unknown[],
  fresh: FreshRuntimeOptions,
  twin: ExpectedTrace,
  path: string,
): Promise<boolean> {
  return differs(moduleInput(plan, table, moduleText(body, constants), fresh), twin, path);
}

/** The field `name` of `trace`'s projected state after its last operation, `undefined` when it has none. */
export function fieldAtEnd(
  trace: { readonly operations: readonly { readonly state: PlainData }[] },
  name: string,
): PlainData | undefined {
  const state = trace.operations.at(-1)?.state;
  return typeof state === "object" && state !== null && !Array.isArray(state)
    ? state[name]
    : undefined;
}

/** The value of the global `name` in `trace`'s state after its last operation, `undefined` when it holds none. */
export function globalAtEnd(
  trace: Parameters<typeof fieldAtEnd>[0],
  name: string,
): PlainData | undefined {
  const globals = fieldAtEnd(trace, "globals");
  for (const entry of Array.isArray(globals) ? globals : [])
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry) && entry.name === name)
      return entry.value;
  return undefined;
}

/** A play's own ending: its row's ending, or its failure's code and message. */
export function ownEnding(trace: {
  readonly ending: string;
  readonly failure: { readonly code: string; readonly message: string } | null;
}): string {
  return trace.failure === null ? trace.ending : `${trace.failure.code} ${trace.failure.message}`;
}

/** The play of `module`'s text for `plan`, checked against its row, with host functions from `host`. */
export function playModule(
  plan: InstructionPlan,
  table: ProgramTable,
  module: string,
  fresh: FreshRuntimeOptions,
  host?: () => RuntimeCapabilities["builtins"],
): Promise<ExpectedTrace> {
  return play(moduleInput(plan, table, module, fresh, host));
}

/** The `run` of `module`'s text alone, checked against no row: for a defect the session refuses. */
export function runModule(
  plan: InstructionPlan,
  table: ProgramTable,
  module: string,
  fresh: FreshRuntimeOptions,
  host?: () => RuntimeCapabilities["builtins"],
) {
  return runOnce(moduleInput(plan, table, module, fresh, host));
}

function moduleInput(
  plan: InstructionPlan,
  table: ProgramTable,
  module: string,
  fresh: FreshRuntimeOptions,
  host?: () => RuntimeCapabilities["builtins"],
): PlayInput {
  return {
    plan,
    source: sourceOf(plan),
    program: { module, table: table.table(planAnalyses(plan)) },
    fresh,
    ...(host === undefined ? {} : { host }),
  };
}

/**
 * The play of the compiler's output for `plan`, checked against its row: for a program whose author functions the
 * production session runs as regions of their own. The output must call each of `entries`, those the claim is about.
 */
export function playCompiled(
  plan: InstructionPlan,
  entries: readonly string[],
  fresh: FreshRuntimeOptions,
  host?: () => RuntimeCapabilities["builtins"],
): Promise<ExpectedTrace> {
  const generated = generateJavaScript(plan);
  const emitted = emittedEntries(generated.module);
  assert.deepEqual(
    entries.filter((name) => emitted.get(name) !== true),
    [],
    "the compiler's output calls each entry the test is about",
  );
  return play({
    plan,
    source: sourceOf(plan),
    program: generated,
    fresh,
    ...(host === undefined ? {} : { host }),
  });
}

/**
 * The play of the generator's output for the waiting fixture `name` (`tests/helpers/generated-waiting/`), checked
 * against its row; `record` how a record run plays it, `continued` also restored and forked at each stop, `host` its
 * host functions.
 */
export async function playFixture(
  name: string,
  fresh: FreshRuntimeOptions,
  options: {
    readonly record?: PlayInput["record"];
    readonly continued?: true;
    readonly host?: PlayInput["host"];
    readonly warnings?: readonly string[];
  } = {},
): Promise<ExpectedTrace> {
  const fixture = await waitingFixture(name, options.warnings);
  return play({
    plan: fixture.plan,
    source: `fixture ${name}`,
    program: { fixture },
    fresh,
    ...(options.record === undefined ? {} : { record: options.record }),
    ...(options.continued === undefined ? {} : { continued: options.continued }),
    ...(options.host === undefined ? {} : { host: options.host }),
  });
}

/** Fresh options whose host supplies `hostValue`, or nothing. */
export function host(hostValue?: SerializableRuntimeValue): FreshRuntimeOptions {
  return { seed: 7, globals: hostValue === undefined ? {} : { hostValue } };
}

/** The statement of generated code for the `n`th `say` of `plan`, whose text `text` gives. */
export function say(
  plan: InstructionPlan,
  table: ProgramTable,
  n: number,
  text: string,
  K: number,
) {
  const indexes = plan.instructions.flatMap((instruction, index) =>
    instruction.kind === "say" ? [index] : [],
  );
  const index = indexes[n]!;
  const instruction = plan.instructions[index]!;
  assert.ok(instruction.kind === "say");
  const constant = {
    selective: sayStagesSelectively(instruction),
    pacing: "instant",
    skipPolicy: null,
    literal: instruction.value.kind === "literal",
    text: table.place(index, instruction.value.span),
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  };
  return { constant, code: `rt.say(K[${K}], ${table.place(index)}, () => ${text});` };
}

/** An operand's facts as the generator gives them, at `index`'s instruction. */
export function facts(
  plan: InstructionPlan,
  table: ProgramTable,
  index: number,
  operand: ExpressionPlan,
) {
  return {
    place: table.place(index, operand.span),
    label: operandLabel(operand, plan),
    name: planLabel(operand, plan),
    literal: operand.kind === "literal",
  };
}

export type CallPlan = Extract<ExpressionPlan, { kind: "call" }>;

/** The first call of the function or method `name` in `plan`, with the index of the instruction that holds it. */
export function callOf(plan: InstructionPlan, name: string): { index: number; call: CallPlan } {
  for (const [index, instruction] of plan.instructions.entries()) {
    const pending: unknown[] = [instruction];
    while (pending.length > 0) {
      const node = pending.pop();
      if (typeof node !== "object" || node === null) continue;
      // EVIDENCE: fixture: any plan node, read only by the fields a call has.
      const expression = node as Partial<CallPlan>;
      if (
        expression.kind === "call" &&
        (expression.callee?.kind === "identifier" || expression.callee?.kind === "property") &&
        expression.callee.name === name
      ) {
        // EVIDENCE: fixture: a plan node of kind `call` is a `CallExpressionPlan`.
        const call = node as CallPlan;
        return { index, call };
      }
      pending.push(...Object.values(node));
    }
  }
  throw new Error(`The plan calls no '${name}'.`);
}

/** The default's check, as the plan carries it: on the instruction that ends the default, or on the call itself. */
export function defaultConstant(plan: InstructionPlan, call: CallPlan, operation: string) {
  const ending = plan.instructions.find(
    (instruction): instruction is Extract<Instruction, { kind: "storeTemporary" }> =>
      instruction.kind === "storeTemporary" && instruction.defaultOf !== undefined,
  );
  if (ending !== undefined)
    return {
      constant: {
        operation: ending.defaultOf,
        ...(ending.typeCheck === undefined ? {} : { typeCheck: ending.typeCheck }),
        ...(ending.fallbackCheck === undefined ? {} : { fallbackCheck: ending.fallbackCheck }),
        ...(ending.repair === undefined ? {} : { repair: ending.repair }),
      },
      instruction: plan.instructions.indexOf(ending),
      span: ending.value.span,
    };
  const fallback = call.arguments.find(
    (argument) => argument.kind === "named" && argument.name === "default",
  )!;
  return {
    constant: {
      operation,
      ...(call.typeCheck === undefined ? {} : { typeCheck: call.typeCheck }),
      ...(call.fallbackCheck === undefined ? {} : { fallbackCheck: call.fallbackCheck }),
      ...(call.expected === undefined ? {} : { repair: call.expected }),
    },
    instruction: -1,
    span: fallback.value.span,
  };
}

/** The type core backend's plan of `source`, and a table for it; only that backend emits some plan facts. */
export function corePlan(
  source: string,
  options: Parameters<typeof compileValidPlan>[1],
): { plan: InstructionPlan; table: ProgramTable } {
  const plan = compileSourceWithBackend(source, options ?? {}, CORE_BACKEND).plan;
  assert.ok(plan !== null);
  named(plan, source);
  return { plan, table: new ProgramTable(plan, validatedPlanSha256(plan)) };
}

/** The message of a fault that is the Playroom's own (`ownFault`), where `what` failed. */
export const internalFault = (what: string): string =>
  `${what} This is a fault in the Playroom, not in the script.`;
