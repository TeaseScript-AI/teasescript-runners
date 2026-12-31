import { mayChangeValue } from "../../../plan/effect-facts.js";
import { beforePlace, startedPlace } from "../../../plan/instruction-places.js";
import type { ExpressionPlan, Instruction } from "../../../plan/model.js";
import { numberedPreparedInteraction } from "../../../plan/temporary-uses.js";
import { copyCode, entryCode, reentryYieldCode } from "../entries.js";
import { owned } from "../expression-steps.js";
import { slotName } from "../expressions.js";
import { hasRole } from "../../../plan/instruction-roles.js";
import { GenerationRefused } from "../refusal.js";
import { visitCode } from "../visits.js";
import {
  fileExpression,
  handedSlot,
  instructionSite,
  resultWrite,
  temporarySlot,
} from "./instruction-parts.js";
import type { Generation } from "../generation-state.js";
import { released, awaitOf, resumeCase } from "./resume-cases.js";

/**
 * An ask: `rt.interaction(K, P)` with a static UI, or with a prepared one `rt.interaction(K, P, s, o0, o1, …)`, its
 * speaker's slot, then its operands' slots in the order `numberedPreparedInteraction` numbers `K.prepared`'s fields by;
 * then its await.
 */
export function askCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "interaction" }>,
  index: number,
): string[] {
  const resumed = awaitOf(generation, index);
  const { interactionKind, expectedResult, target, destinationTemporary } = instruction;
  if (destinationTemporary !== null) handOff(generation, destinationTemporary, index);
  const resume = startedPlace(index);
  const place = generation.table.place(index);
  let call: string;
  if ("preparedUi" in instruction) {
    const { descriptor: prepared, operands } = numberedPreparedInteraction(instruction.preparedUi);
    const constant = { interactionKind, expectedResult, target, prepared, resume };
    const slots = [
      handedSlot(generation, "interactionSpeaker", instruction.speakerTemporary, index),
      ...operands.map((id) => handedSlot(generation, "interactionPayload", id, index)),
    ];
    call = entryCode(generation.pool, "interaction", constant, place, ...slots);
  } else {
    const { speaker, ui } = instruction;
    const constant = { interactionKind, expectedResult, target, speaker, ui, resume };
    call = entryCode(generation.pool, "interaction", constant, place);
  }
  return [`${call};`, ...resumed];
}

/**
 * A `takePhoto()`: `rt.capture(K, P)`, or with its tags `rt.capture(K, P, tags)` after their operand's lines, `K.tags`
 * the place of their span, where the entry reports tags it refuses (`TSR083`); then its await, and its result handed
 * off as a value ask's.
 */
export function captureCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "capture" }>,
  index: number,
  depth: number,
): string[] {
  const resumed = awaitOf(generation, index);
  handOff(generation, instruction.destinationTemporary, index);
  const { tags } = instruction;
  const constant = {
    capture: instruction.capture,
    tags: tags === null ? null : generation.table.place(index, tags.span),
    resume: startedPlace(index),
  };
  const place = generation.table.place(index);
  if (tags === null)
    return [`${entryCode(generation.pool, "capture", constant, place)};`, ...resumed];
  const value = fileExpression(generation, tags, index, depth);
  const call = `${entryCode(generation.pool, "capture", constant, place, value.value)};`;
  return [
    ...(value.statements.length === 0
      ? [call]
      : ["{", ...[...value.statements, call].map((line) => `  ${line}`), "}"]),
    ...resumed,
  ];
}

/**
 * A file conversion or a lock's step, which the driver runs again at `case R:` (`R = 2i + 1`) with each host answer, so
 * no `rt.await` follows it. Its operands are temporaries or literals (`lowerFileStoreTask`, `lowerLockTask`), already
 * evaluated, so every run reads the same values.
 */
export function reentryCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "fileStore" | "lock" }>,
  index: number,
  depth: number,
): string[] {
  const resume = startedPlace(index);
  const statements: string[] = [];
  let from = 0;
  // Each operand's code, in the entry's order; one the source leaves out is `undefined`.
  const code = (operand: ExpressionPlan | null): string => {
    if (operand === null) return "undefined";
    const written = fileExpression(generation, operand, index, depth, from);
    statements.push(...written.statements);
    from = Math.max(from, written.slots);
    return written.value;
  };
  const place = generation.table.place(index);
  const constant = { resume };
  const call =
    instruction.kind === "fileStore"
      ? instruction.files === null
        ? entryCode(generation.pool, "fileStore", constant, place, code(instruction.value))
        : entryCode(
            generation.pool,
            "fileStore",
            constant,
            place,
            code(instruction.value),
            code(instruction.files),
          )
      : entryCode(
          generation.pool,
          "lock",
          constant,
          place,
          code(instruction.value),
          code(instruction.password),
          code(instruction.publicKey),
          code(instruction.key),
          code(instruction.timeLock),
          code(instruction.passwordField?.hint ?? null),
        );
  const result = slotName(from);
  generation.expressionSlots = Math.max(generation.expressionSlots, from + 1);
  const destination = temporarySlot(generation, instruction.destinationTemporary, index);
  const taken =
    instruction.defaultTemporary === null
      ? `${destination} = ${result};`
      : `[${destination}, ${temporarySlot(generation, instruction.defaultTemporary, index)}] = ${result};`;
  const entry = [...statements, `${result} = ${call};`];
  const boundary = beforePlace(index + 1);
  return [
    ...resumeCase(generation, resume),
    // Each re-entry visits: the driver enters at `case R:` with each host answer (#3027 step 7).
    ...visitCode(generation, instructionSite(generation, index, "re-entry"), index),
    ...(statements.length === 0 ? entry : ["{", ...entry.map((line) => `  ${line}`), "}"]),
    ...reentryYieldCode(result, resume),
    taken,
    ...resultWrite(generation, instruction.destinationTemporary, index),
    ...resultWrite(generation, instruction.defaultTemporary, index),
    ...released(generation, index, boundary),
  ];
}

/**
 * A result instruction `index` hands off in `destination`, which has no slot named: its consumer, the next instruction,
 * must be a plain store of it (no check, default or repair), which reads it as `rt.take(R)` (the `temporary` step);
 * after the consumer, at `Q = 2(index + 2)`, the handoff is released (`released`).
 */
function handOff(generation: Generation, destination: number, index: number): void {
  const consumer = generation.plan.instructions[index + 1];
  if (
    !hasRole(consumer, "temporary") ||
    consumer.value.kind !== "temporary" ||
    consumer.value.temporaryId !== destination ||
    consumer.expectBoolean ||
    consumer.defaultTemporary !== undefined ||
    consumer.defaultOf !== undefined ||
    consumer.typeCheck !== undefined ||
    consumer.fallbackCheck !== undefined ||
    consumer.repair !== undefined
  )
    throw new GenerationRefused(
      `instruction:${generation.plan.instructions[index]!.kind}:consumer`,
      index,
    );
  generation.handoffs.set(destination, startedPlace(index));
  generation.boundaries.set(index + 1, beforePlace(index + 2));
}

/**
 * A `save` or `delete`, in this order: its value (none for `delete`), held in its slot and copied when its key may
 * change a value in place, unless nothing else holds it; then its key,
 * the write at the instruction's place, and its await, where a write to persistent storage waits for the host. A value
 * or key of the plan kind `literal` (a string, a number, a boolean or `null`) is written inline, in no slot.
 */
export function storageWriteCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "storageWrite" }>,
  index: number,
  depth: number,
): string[] {
  const resumed = awaitOf(generation, index);
  const { key, value } = instruction;
  const constant = {
    key: generation.table.place(index, key.span),
    value: value === null ? null : generation.table.place(index, value.span),
    resume: startedPlace(index),
  };
  // Lines are joined by array literals, not `push`, whose spread arguments a wide operand would overflow.
  let lines: readonly string[] = [];
  let stored = "null";
  let from = 0;
  if (value !== null) {
    const code = fileExpression(generation, value, index, depth);
    lines = code.statements;
    stored = code.value;
    if (!code.literal) {
      // The value stays in its slot while the key is walked in the slots after the value's.
      if (mayChangeValue(key) && !owned(value, false))
        lines = [...lines, `${stored} = ${copyCode(stored)};`];
      from = code.slots;
    }
  }
  const keyCode = fileExpression(generation, key, index, depth, from);
  const place = generation.table.place(index);
  const call = entryCode(generation.pool, "storageWrite", constant, place, stored, keyCode.value);
  lines = [...lines, ...keyCode.statements, `${call};`];
  return [
    ...(lines.length === 1 ? lines : ["{", ...lines.map((line) => `  ${line}`), "}"]),
    ...resumed,
  ];
}
