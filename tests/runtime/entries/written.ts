import assert from "node:assert/strict";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { loweredOperand, planLabel } from "../../../src/operand-labels.js";
import { continuationAnalysis } from "../../../src/plan/continuation-analysis.js";
import type { ExpressionPlan, Instruction, InstructionPlan } from "../../../src/plan/model.js";
import { sayStagesSelectively } from "../../../src/plan/say-staging.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  differs,
  type ExpectedTrace,
  play,
  runOnce,
} from "../../helpers/expected-play/expected-play.js";
import { emittedEntries } from "../../helpers/generated-play/emitted-calls.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";
import { ending, first, named, rootRegion } from "./hand-written.js";

// Hand-written generated code for a compiled program, as the store and method entries' tests write it: its table, a
// constant pool, the calls that prepare a reference, and its play, checked against the test's expected rows.

/** A program, its table, and the code written for it: statements, and the constant pool `K` they read. */
export class Written {
  readonly source: string;
  readonly plan: InstructionPlan;
  readonly table: ProgramTable;
  readonly constants: unknown[] = [];

  /** `source`'s program, compiled with `warnings` (`compileValidPlan`), its plan given to `change` where there is one. */
  constructor(
    source: string,
    {
      change,
      globals = ["hostValue"],
      warnings = [],
    }: {
      readonly change?: (plan: InstructionPlan) => InstructionPlan;
      readonly globals?: readonly string[];
      readonly warnings?: readonly string[];
    } = {},
  ) {
    const plan = compileValidPlan(source, { globals: [...globals] }, warnings);
    this.source = change === undefined ? source : `${source} (its plan changed)`;
    this.plan = named(change === undefined ? plan : change(structuredClone(plan)), this.source);
    this.table = new ProgramTable(this.plan, validatedPlanSha256(this.plan));
  }

  /** `K[n]` for a new constant. */
  K(value: unknown): string {
    this.constants.push(value);
    return `K[${this.constants.length - 1}]`;
  }

  /** The index and instruction of the `n`th instruction of `kind`. */
  at<Kind extends Instruction["kind"]>(
    kind: Kind,
    n = 0,
  ): { index: number; instruction: Extract<Instruction, { kind: Kind }> } {
    let seen = 0;
    return first(this.plan, kind, () => seen++ === n);
  }

  place(index: number, expression?: ExpressionPlan): number {
    return this.table.place(index, expression?.span);
  }

  /** An operand's facts, as the generator gives them. */
  facts(index: number, operand: ExpressionPlan) {
    return {
      place: this.place(index, operand),
      label: planLabel(operand, this.plan),
      name: planLabel(operand, this.plan),
      literal: operand.kind === "literal",
    };
  }

  /** An index's facts: a list position names it as written. */
  indexFacts(index: number, operand: ExpressionPlan) {
    const lowered = loweredOperand(this.plan, operand);
    return {
      ...this.facts(index, operand),
      label:
        lowered.kind === "literal"
          ? typeof lowered.value === "number"
            ? String(lowered.value)
            : null
          : planLabel(lowered, this.plan),
    };
  }

  /**
   * The calls that prepare the `n`th `prepareReference` as `name`: its root's call (`root` says which and gives its
   * operand), then a call per step, an index step's key from `keys` in order, evaluated between its two calls.
   */
  prepare(name: string, n: number, root: Root, keys: string[] = []): string[] {
    const { index, instruction } = this.at("prepareReference", n);
    const steps: Extract<ExpressionPlan, { kind: "property" | "index" }>[] = [];
    let expression = instruction.expression;
    while (expression.kind === "property" || expression.kind === "index") {
      steps.unshift(expression);
      expression = expression.object;
    }
    const keepsRoot =
      continuationAnalysis(this.plan).preparedReferenceTemporaries.get(
        instruction.destinationTemporary,
      ) === true;
    const at = (last: boolean) =>
      `${this.K({ ...root.K, keepsRoot, last })}, ${this.place(index, expression)}`;
    const lines = [
      `const ${name} = rt.prepare${root.kind}(${at(steps.length === 0)}${root.operand === undefined ? "" : `, ${root.operand}`});`,
    ];
    let next = 0;
    for (const [position, step] of steps.entries()) {
      const last = position === steps.length - 1;
      const object =
        step.object.kind === "preparedReference"
          ? "reference"
          : { label: planLabel(step.object, this.plan) };
      const P = this.place(index, step);
      if (step.kind === "property") {
        lines.push(
          `rt.prepareProperty(${this.K({ name: step.name, object, last })}, ${P}, ${name});`,
        );
        continue;
      }
      const K = this.K({ object, index: this.indexFacts(index, step.index), last });
      const key = keys[next++];
      assert.ok(key !== undefined, "a key for each index step");
      lines.push(
        `rt.prepareReceiver(${K}, ${P}, ${name});`,
        `rt.prepareIndex(${K}, ${P}, ${name}, ${key});`,
      );
    }
    assert.equal(next, keys.length, "no key left over");
    return lines;
  }

  /** `rt.referenceValue(…)` of `handle`, the `n`th instruction of `kind`'s read of its prepared reference `leaf`. */
  referenceValue(handle: string, index: number, leaf: ExpressionPlan): string {
    return `rt.referenceValue(${this.K({})}, ${this.place(index, leaf)}, ${handle})`;
  }

  /** The `K` of the `n`th instruction of `kind` that has a store target, for `validateTarget` or a store. */
  target(kind: "validateAssignmentTarget" | "assign", n = 0): { K: string; P: number } {
    const { index, instruction } = this.at(kind, n);
    const { target } = instruction;
    assert.ok(target.kind !== "identifier");
    const object = this.place(index, target.object);
    const constant =
      target.kind === "property"
        ? {
            property: target.name,
            object,
            requireExisting: instruction.kind === "assign" && instruction.requireExisting === true,
          }
        : { index: this.indexFacts(index, target.index), object };
    return { K: this.K(constant), P: this.place(index, target) };
  }

  /** The `n`th `say`, of the value `text` gives. */
  say(n: number, text: string): string {
    const { index, instruction } = this.at("say", n);
    const constant = this.K({
      selective: sayStagesSelectively(instruction),
      pacing: "instant",
      skipPolicy: null,
      literal: instruction.value.kind === "literal",
      text: this.place(index, instruction.value),
      speaker: null,
      prepared: false,
      presentation: false,
      preparedText: false,
    });
    return `rt.say(${constant}, ${this.place(index)}, () => ${text});`;
  }

  /** The read of `hostValue` at instruction `index`'s `operand`. */
  host(index: number, operand?: ExpressionPlan): string {
    return `rt.global(${this.K({ name: "hostValue" })}, ${this.place(index, operand)})`;
  }

  /** The read of `plan`, `hostValue` or a property path from it, at instruction `index`. */
  read(index: number, plan: ExpressionPlan): string {
    if (plan.kind !== "property") return this.host(index, plan);
    const object = this.facts(index, plan.object);
    return `rt.property(${this.K({ name: plan.name, object })}, ${this.place(index, plan)}, ${this.read(index, plan.object)})`;
  }

  /** The read of `hostValue` that is the value of the `n`th instruction of `kind`. */
  hostValue(kind: "assign" | "declareBinding" | "storeTemporary", n = 0): string {
    const { index, instruction } = this.at(kind, n);
    return this.host(index, instruction.value);
  }

  exit(): string {
    return `return rt.exit(null, ${this.place(this.at("exit").index)});`;
  }

  /** The module, whose file 0 runs `body` with `a`, its activation record; `others` are the other globals' values. */
  module(body: string[]): string {
    return [
      `const K = JSON.parse(${JSON.stringify(JSON.stringify(this.constants))});`,
      "export default function program(rt) {",
      `  ${rootRegion(body.join("\n"))}`,
      "  return { files: [file0], functions: {}, blocks: {} };",
      "}",
    ].join("\n");
  }

  /** The play of `body`, checked against its row, `hostValue` and `others` the host's globals. */
  async compare(
    body: string[],
    hostValue?: SerializableRuntimeValue,
    seed = 7,
    others: Readonly<Record<string, SerializableRuntimeValue>> = {},
  ): Promise<ExpectedTrace> {
    return play({
      plan: this.plan,
      source: this.source,
      program: { module: this.module(body), table: this.table.table(planAnalyses(this.plan)) },
      fresh: this.fresh(hostValue, seed, others),
    });
  }

  /**
   * The play of the compiler's output for the plan, checked against its row: for a program whose author functions the
   * production session runs as regions of their own, which a hand-written body in main's region cannot call. The
   * output must call each of `entries`, the entries the test's claim is about.
   */
  async compiled(
    entries: readonly string[],
    hostValue?: SerializableRuntimeValue,
    seed = 7,
    others: Readonly<Record<string, SerializableRuntimeValue>> = {},
  ): Promise<ExpectedTrace> {
    const generated = generateJavaScript(this.plan);
    const emitted = emittedEntries(generated.module);
    assert.deepEqual(
      entries.filter((name) => emitted.get(name) !== true),
      [],
      "the compiler's output calls each entry the test is about",
    );
    return play({
      plan: this.plan,
      source: this.source,
      program: generated,
      fresh: this.fresh(hostValue, seed, others),
    });
  }

  /** Whether `body`, a deliberately wrong module, differs from `twin`, the right play, at `path`. */
  async differs(
    body: string[],
    twin: ExpectedTrace,
    path: string,
    hostValue?: SerializableRuntimeValue,
    seed = 7,
    others: Readonly<Record<string, SerializableRuntimeValue>> = {},
  ): Promise<boolean> {
    return differs(
      {
        plan: this.plan,
        source: this.source,
        program: { module: this.module(body), table: this.table.table(planAnalyses(this.plan)) },
        fresh: this.fresh(hostValue, seed, others),
      },
      twin,
      path,
    );
  }

  /** The play of `body`'s `run` alone, checked against no row: for a defect the session refuses. */
  async runOnce(body: string[], hostValue?: SerializableRuntimeValue, seed = 7) {
    return runOnce({
      plan: this.plan,
      source: this.source,
      program: { module: this.module(body), table: this.table.table(planAnalyses(this.plan)) },
      fresh: this.fresh(hostValue, seed),
    });
  }

  /** The fresh options of a play with `hostValue` and `others`. */
  fresh(
    hostValue?: SerializableRuntimeValue,
    seed = 7,
    others: Readonly<Record<string, SerializableRuntimeValue>> = {},
  ) {
    return { seed, globals: { ...others, ...(hostValue === undefined ? {} : { hostValue }) } };
  }
}

/** A prepared path's root call: its entry's name after `prepare`, the fields of its `K` that name the root, its operand. */
export interface Root {
  readonly kind: "Field" | "Slot" | "Global" | "Value" | "From";
  readonly K: Record<string, unknown>;
  readonly operand?: string;
}
export const field = (name: string): Root => ({ kind: "Field", K: { name }, operand: "a" });
export const global = (name: string): Root => ({ kind: "Global", K: { name } });
export const slot = (slot: number, name: string, operand: string): Root => ({
  kind: "Slot",
  K: { slot, name },
  operand,
});
export const from = (earlier: string): Root => ({ kind: "From", K: {}, operand: earlier });

/** How a play ended, once it met its row. */
export function matched(trace: ExpectedTrace): string {
  return ending(trace);
}
