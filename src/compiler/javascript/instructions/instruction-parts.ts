import {
  type HANDED,
  handedOperand,
  type OwnerCode,
  slotOwner,
  temporaryWrite,
} from "../trace-hooks.js";
import type { TraceSite } from "../trace-declarations.js";
import type { ExpressionPlan, TypeCheckPlan } from "../../../plan/model.js";
import type { Variable } from "../../../plan/names.js";
import { entryCode } from "../entries.js";
import {
  type ExpressionCode,
  expressionCode,
  type ExpressionContext,
  FRAME_LOCALS,
  type TestExit,
} from "../expressions.js";
import type { Generation, SharedField } from "../generation-state.js";
import { countValue } from "../meter.js";
import type { Look } from "../model.js";

/** Where a variable's value is: its frame slot, or the field of a record a block shares it in. */
export interface VariableAccess {
  /** The code that reads it. */
  readonly read: string;
  /** The statement that stores `value` into it. */
  store(value: string): string;
  /** The tests that it holds no value (an unset slot, a record without the field), and that it holds one. */
  readonly unset: string;
  readonly bound: string;
  readonly field: SharedField | null;
}

export function slotAccess(slot: string): VariableAccess {
  return {
    read: slot,
    store: (value) => `${slot} = ${value};`,
    unset: `${slot} === undefined`,
    bound: `${slot} !== undefined`,
    field: null,
  };
}

export function fieldAccess(field: SharedField): VariableAccess {
  const key = JSON.stringify(field.name);
  return {
    read: `${field.record}.bindings.get(${key})`,
    store: (value) => `${field.record}.bindings.set(${key}, ${value});`,
    unset: `!${field.record}.bindings.has(${key})`,
    bound: `${field.record}.bindings.has(${key})`,
    field,
  };
}

/** Local, loop or parameter variable `id`, which instruction `index` asks for. */
export function variableAccess(generation: Generation, id: number, index: number): VariableAccess {
  const field = generation.records.get(id);
  if (field !== undefined) return fieldAccess(field);
  return slotAccess(variableSlot(generation, id, index));
}

/** The frame slot of local or loop variable `id`, which instruction `index` asks for. */
export function variableSlot(generation: Generation, id: number, index: number): string {
  const slot = generation.frameSlots.get(`variable:${id}`);
  if (slot !== undefined) return slot;
  throw new Error(
    `regionSlots lists no slot for variable ${id}, which instruction ${index} asks for.`,
  );
}

/** The frame slot of temporary `id`, which `regionSlots` lists for the region of instruction `index`. */
export function temporarySlot(generation: Generation, id: number, index: number): string {
  const slot = generation.frameSlots.get(`temporary:${id}`);
  if (slot === undefined)
    throw new Error(`regionSlots lists no temporary ${id} for instruction ${index}.`);
  return slot;
}

/** The row and variant of instruction `index` that a hook stands for (`trace-declarations.ts`). */
export function instructionSite(generation: Generation, index: number, variant: string): TraceSite {
  return { of: "instruction", kind: generation.plan.instructions[index]!.kind, variant };
}

/** Temporary `id`'s slot as instruction `index` hands it to its entry as `operand` (`HANDED`). */
export function handedSlot(
  generation: Generation,
  operand: keyof typeof HANDED,
  id: number,
  index: number,
): string {
  return handedOperand(
    instructionSite(generation, index, "operand"),
    operand,
    generation.marks !== null,
    id,
    () => generation.table.place(index),
    temporarySlot(generation, id, index),
  );
}

/**
 * The debug form's record of a temporary's store (`t.writeTemporary`, #3027), after the
 * store, at `place` (the instruction's own by default), as `variant` of the instruction's row; `copy` where the stored
 * value is a variable's or a temporary's read. Release, and a destination that is none, emit nothing.
 */
export function resultWrite(
  generation: Generation,
  destination: number | null | undefined,
  index: number,
  variant = "result",
  place: () => number = () => generation.table.place(index),
  copy = false,
): string[] {
  // Behind the gate: a place is registered when asked for, so Release asks for none (#3027).
  if (generation.marks === null || destination === null || destination === undefined) return [];
  const slot = temporarySlot(generation, destination, index);
  return [
    temporaryWrite(instructionSite(generation, index, variant), destination, place(), slot, copy),
  ];
}

/** The code of an expression of the region's instruction `index`, whose slots the region's function declares. */
export function fileExpression(
  generation: Generation,
  expression: ExpressionPlan,
  index: number,
  depth: number,
  from = 0,
  join = false,
  probe = false,
  tested?: TestExit,
): ExpressionCode {
  const code = expressionCode(expression, {
    ...expressionContext(generation, index, depth),
    from,
    join,
    probe,
    ...(tested === undefined ? {} : { tested }),
  });
  generation.expressionSlots = Math.max(generation.expressionSlots, code.slots);
  return code;
}

/** What the expressions of instruction `index`, which stands in `depth` constructs, read from the generation. */
export function expressionContext(
  generation: Generation,
  index: number,
  depth: number,
): ExpressionContext {
  return {
    plan: generation.plan,
    instruction: index,
    reads: generation.names.readsAt(index),
    inFunction: generation.region.kind === "function",
    traced: generation.marks !== null,
    frameSlots: generation.frameSlots,
    contextualTemporaries: generation.contextualTemporaries,
    variableSlots: generation.variableSlots,
    handoffs: generation.handoffs,
    handles: generation.handles,
    depth,
    label: () => {
      generation.blockLabels += 1;
      return `B${generation.blockLabels}`;
    },
    constant: generation.pool,
    place: (span) => generation.table.place(index, span),
    ...(generation.looks === null
      ? {}
      : { told: (expression, code) => toldCode(generation.looks!, index, expression, code) }),
  };
}

function toldCode(looks: Look[], index: number, expression: ExpressionPlan, code: string): string {
  const { kind, span } = expression;
  const read = expression.kind === "temporary" ? { temporary: expression.temporaryId } : {};
  looks.push({ instruction: index, kind, span, ...read });
  return countValue(looks.length - 1, code);
}

/** The check of a stored value's type (`TSR058`), at `place`. */
export function typeCheckCode(
  generation: Generation,
  check: TypeCheckPlan,
  place: number,
  value: string,
): string {
  return `${entryCode(generation.pool, "typeCheck", check, place, value)};`;
}

/** Frame slot `index` of a region: its native local, or its element of `f` from `FRAME_LOCALS` on. */
export function frameSlot(index: number): string {
  return index < FRAME_LOCALS ? `r${index}` : `f[${index}]`;
}

/** A variable's owner as the trace's hooks take it: a block-shared one's record, or its slot. */
export function ownerOf(generation: Generation, variable: Variable): OwnerCode {
  const field = generation.records.get(variable.id);
  return field === undefined ? slotOwner(variable) : { owner: "record", record: field.record };
}
