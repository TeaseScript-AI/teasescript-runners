import { startedPlace } from "../../../plan/instruction-places.js";
import type { ExpressionPlan, Instruction } from "../../../plan/model.js";
import { entryCode } from "../entries.js";
import { slotName } from "../expressions.js";
import { fileExpression, resultWrite, temporarySlot } from "./instruction-parts.js";
import type { Generation } from "../generation-state.js";
import { awaitOf } from "./resume-cases.js";

/**
 * A play of audio or video, in this order: each operand the plan writes, `null` for an omitted one, then each cue's
 * position in block order, each held in its slot while the next is walked; then `playMedia` with the positions and one
 * record per name its blocks share, the handle into the destination's slot, and its await. A `literal` operand (a
 * string, a number, a boolean or `null`) is written inline, in no slot.
 */
export function mediaCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "playMedia" }>,
  index: number,
  depth: number,
): string[] {
  const resumed = awaitOf(generation, index);
  const { file, repeat, startAt, endAt, volume } = instruction;
  const place = (expression: ExpressionPlan | null) =>
    expression === null ? null : generation.table.place(index, expression.span);
  const constant = {
    media: instruction.media,
    async: instruction.async,
    resume: startedPlace(index),
    file: place(file)!,
    repeat:
      repeat.kind === "times"
        ? { kind: "times" as const, count: place(repeat.count)! }
        : repeat.kind === "value"
          ? { kind: "value" as const, value: place(repeat.value)! }
          : repeat,
    startAt: place(startAt),
    endAt: place(endAt),
    volume: place(volume),
    cues: instruction.cues.map((cue) => ({
      kind: cue.kind,
      functionId: cue.functionId,
      offset: place(cue.offset)!,
    })),
    finish: instruction.finishFunctionId,
  };
  const repeated =
    repeat.kind === "times" ? repeat.count : repeat.kind === "value" ? repeat.value : null;
  // Each operand's lines are one part, flattened once: a wide operand overflows `push`'s spread arguments.
  const parts: (readonly string[])[] = [];
  const values: string[] = [];
  let from = 0;
  const operands = [
    file,
    repeated,
    startAt,
    endAt,
    volume,
    ...instruction.cues.map((cue) => cue.offset),
  ];
  for (const operand of operands) {
    if (operand === null) {
      values.push("null");
      continue;
    }
    const code = fileExpression(generation, operand, index, depth, from);
    parts.push(code.statements);
    values.push(code.value);
    from = Math.max(from, code.slots);
  }
  const call = entryCode(
    generation.pool,
    "playMedia",
    constant,
    generation.table.place(index),
    values[0]!,
    values[1]!,
    values[2]!,
    values[3]!,
    values[4]!,
    `[${values.slice(5).join(", ")}]`,
    capturesCode(generation, instruction, index),
  );
  const handle =
    instruction.destinationTemporary === null
      ? ""
      : `${temporarySlot(generation, instruction.destinationTemporary, index)} = `;
  const lines = [
    ...parts.flat(),
    `${handle}${call};`,
    ...resultWrite(generation, instruction.destinationTemporary, index),
  ];
  return [
    ...(lines.length === 1 ? lines : ["{", ...lines.map((line) => `  ${line}`), "}"]),
    ...resumed,
  ];
}

/**
 * A `wait` or a blocking `timer`: the duration, then a timer's display and label, each checked where it is an
 * expression, then the request and its await. Each operand's walk starts at expression slot 0, so an earlier operand's
 * value is held in a slot above every later walk's.
 */
export function waitCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "wait" }>,
  index: number,
  depth: number,
): string[] {
  const resume = awaitOf(generation, index);
  const constant = {
    unit: instruction.unit,
    duration: generation.table.place(index, instruction.duration.span),
    resume: startedPlace(index),
  };
  const place = generation.table.place(index);
  if (instruction.command === "wait") {
    const duration = fileExpression(generation, instruction.duration, index, depth);
    return [
      ...duration.statements,
      `${entryCode(generation.pool, "wait", constant, place, duration.value)};`,
      ...resume,
    ];
  }
  const { lines, values } = timerOperands(generation, instruction, index, depth);
  const call = entryCode(generation.pool, "timer", constant, place, ...values);
  return [...lines, `${call};`, ...resume];
}

/**
 * A timer's duration, display and label, evaluated in that order; a display or label that is an expression is checked
 * as it is evaluated, the duration by the entry that takes all three (`rt.timer`, `rt.startTimer`). Each operand's walk
 * starts at expression slot 0, so an earlier operand's value is held in a slot above every later walk's.
 */
function timerOperands(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "wait" | "startTimer" }>,
  index: number,
  depth: number,
): { readonly lines: string[]; readonly values: [string, string, string] } {
  const { display, label } = instruction;
  const walk = (expression: ExpressionPlan) => fileExpression(generation, expression, index, depth);
  const duration = walk(instruction.duration);
  const shown = typeof display === "string" ? null : walk(display);
  const named = label === null ? null : walk(label);
  const lines = [...duration.statements];
  const append = (statements: readonly string[]): void => {
    for (const line of statements) lines.push(line);
  };
  // The duration's slot is above both later walks', the checked display's above the label's and apart from it.
  const later = Math.max(shown?.slots ?? 0, named?.slots ?? 0);
  const held = (at: number, value: string): string => {
    generation.expressionSlots = Math.max(generation.expressionSlots, at + 1);
    lines.push(`${slotName(at)} = ${value};`);
    return slotName(at);
  };
  const durationValue =
    shown === null && named === null ? duration.value : held(later, duration.value);
  // Only a static display is written as JSON; an expression's code is its walk's.
  let displayValue = shown === null ? JSON.stringify(display) : "";
  if (shown !== null && typeof display !== "string") {
    append(shown.statements);
    const check = entryCode(
      generation.pool,
      "timerDisplay",
      null,
      generation.table.place(index, display.span),
      shown.value,
    );
    displayValue = held(Math.max(later + 1, named?.slots ?? 0), check);
  }
  let labelValue = "null";
  if (named !== null && label !== null) {
    append(named.statements);
    labelValue = entryCode(
      generation.pool,
      "timerLabel",
      null,
      generation.table.place(index, label.span),
      named.value,
    );
  }
  return { lines, values: [durationValue, displayValue, labelValue] };
}

/**
 * `timer async`: its operands as a blocking timer's (`timerOperands`), then `rt.startTimer` with one record per name of
 * its `captures`, its handle into the destination's slot when the timer is a value.
 */
export function startTimerCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "startTimer" }>,
  index: number,
  depth: number,
): string[] {
  const constant = {
    unit: instruction.unit,
    duration: generation.table.place(index, instruction.duration.span),
    repeat: instruction.repeat,
    persist: instruction.persist,
    block: instruction.handlerFunctionId,
  };
  const { lines, values } = timerOperands(generation, instruction, index, depth);
  const call = entryCode(
    generation.pool,
    "startTimer",
    constant,
    generation.table.place(index),
    ...values,
    capturesCode(generation, instruction, index),
  );
  return [
    ...lines,
    `${handleInto(generation, instruction.destinationTemporary, index)}${call};`,
    ...resultWrite(generation, instruction.destinationTemporary, index),
  ];
}

/**
 * `showPermanentButton`: its text, then its `background`, `undefined` without one, then `rt.showPermanentButton` with one
 * record per name of its `captures`, its handle into the destination's slot when the button is a value.
 */
export function buttonCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "showPermanentButton" }>,
  index: number,
  depth: number,
): string[] {
  const text = fileExpression(generation, instruction.text, index, depth);
  const background =
    instruction.background === null
      ? null
      : fileExpression(generation, instruction.background, index, depth, text.slots);
  const call = entryCode(
    generation.pool,
    "showPermanentButton",
    { persist: instruction.persist, block: instruction.handlerFunctionId },
    generation.table.place(index),
    text.value,
    background?.value ?? "undefined",
    capturesCode(generation, instruction, index),
  );
  const lines = [
    ...text.statements,
    ...(background?.statements ?? []),
    `${handleInto(generation, instruction.destinationTemporary, index)}${call};`,
    ...resultWrite(generation, instruction.destinationTemporary, index),
  ];
  return lines.length === 1 ? lines : ["{", ...lines.map((line) => `  ${line}`), "}"];
}

/** `<slot> = ` for a destination temporary, or nothing. */
function handleInto(generation: Generation, destination: number | null, index: number): string {
  return destination === null ? "" : `${temporarySlot(generation, destination, index)} = `;
}

/**
 * The records a timer's, button's or play's blocks share, `[c0, …]`: for each name of `captures`, the record of the
 * variable it names where the instruction stands, the frame's own or one its block shares.
 */
function capturesCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "startTimer" | "showPermanentButton" | "playMedia" }>,
  index: number,
): string {
  const reads = generation.names.readsAt(index);
  const records = instruction.captures.map((name) => {
    const target = reads.get(name);
    const field =
      target?.kind === "variable" ? generation.records.get(target.variable.id) : undefined;
    if (field === undefined)
      throw new Error(
        `Instruction ${index} shares '${name}', which no record of its region holds.`,
      );
    return field.record;
  });
  return `[${records.join(", ")}]`;
}
