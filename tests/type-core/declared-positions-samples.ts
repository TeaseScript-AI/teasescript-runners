// The samples and readers the declared-positions tests share: the table's positions with their literals, contexts and
// host values (split for time, #7283).

import { type SyntaxKind } from "../../src/type-inference/core/slice-syntax.js";
import {
  operandRules,
  type OperandRule,
} from "../../src/type-inference/core/slice-syntax/operand-rules.js";
import { SWEEP } from "../helpers/sweep.js";
import {
  CONTEXTS,
  DECLARED_REFUSALS,
  type Sample,
  samples,
} from "../helpers/type-core/declared-samples.js";

/*
 * The operand table (#2488's step 1½, its expression positions #2709's 3-0): what the route refuses at an operand, and
 * what a plan's instruction does with a value it does not take.
 */

/** The text of the table's refusal at a row's operand, and where it stands: the operand, or a unit's whole expression. */
export const TABLE_REFUSAL = "an operand its instruction does not take";
const REFUSALS: Readonly<Partial<Record<SyntaxKind, readonly [string, "operand" | "unit"]>>> = {
  callExpression: ["an argument that its built-in checks", "operand"],
  unitExpression: ["this unit expression", "unit"],
  angleExpression: ["this angle expression", "unit"],
};
export const refusalOf = (row: SyntaxKind): readonly [string, "operand" | "unit"] =>
  REFUSALS[row] ?? [TABLE_REFUSAL, "operand"];

export const ruleOf = (sample: Sample): OperandRule | undefined =>
  operandRules(sample.row)?.[sample.operand];

/** A sample's source with its command in `context`: its prelude first. */
export const inContext = (sample: Sample, command: string, context: string): string =>
  `${sample.prelude}${CONTEXTS[context]!(command)}`;

/**
 * The `askForm` positions whose samples of each origin and context only `TEASESCRIPT_SWEEP=full` runs (#3770): CI runs
 * them at the question, a field's text, the `integer` and `text` starts and `submit:`, and the asks test holds every
 * position's kinds in CI ("each askForm position's admitted kinds and its canonical operand agree").
 */
const SWEPT_POSITIONS: ReadonlySet<string> = new Set(
  ["hint", "outro", "description", "optionText", "optionValue"]
    .concat(["boolean", "number", "date", "time", "datetime"].map((type) => `${type}Value`))
    .map((operand) => `interactionExpression askForm.${operand}`),
);

/**
 * The samples judged here: at a position of the table, those a declared refusal names aside (the row guard's), and a
 * value ending in a number before a `wait`'s unit, whose number the unit makes a duration literal (`wait 2 s`,
 * `wait hostValue otherwise 2 s`), not an amount; outside the sweep, a position of `SWEPT_POSITIONS` aside.
 */
export const SAMPLES = samples().filter(
  (sample) =>
    ruleOf(sample) !== undefined &&
    !DECLARED_REFUSALS.some((declared) => declared.refused === sample.prelude + sample.command) &&
    !(sample.operand === "amount" && /\d$/u.test(sample.value)) &&
    (SWEEP || !SWEPT_POSITIONS.has(`${sample.row} ${sample.operand}`)),
);

/**
 * The samples sampled in every context: in each position, a list written in place, a date by a conversion and a dict
 * by a typed ingress, each a value most positions do not take, and the failing producer.
 */
export const IN_CONTEXTS = SAMPLES.filter(
  (sample) =>
    (sample.origin === "literal" && sample.kind === "list") ||
    (sample.origin === "conversion" && sample.kind === "date") ||
    (sample.origin === "ingress" && sample.kind === "dict") ||
    sample.origin === "failing",
);
