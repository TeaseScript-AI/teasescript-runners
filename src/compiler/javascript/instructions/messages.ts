import { startedPlace } from "../../../plan/instruction-places.js";
import type { ExpressionPlan, Instruction } from "../../../plan/model.js";
import { sayStagesSelectively } from "../../../plan/say-staging.js";
import { entryCode } from "../entries.js";
import { expressionCode, slotDeclarations } from "../expressions.js";
import { GenerationRefused } from "../refusal.js";
import { expressionContext, handedSlot, resultWrite, temporarySlot } from "./instruction-parts.js";
import type { Generation } from "../generation-state.js";
import { awaitOf } from "./resume-cases.js";

/**
 * A `say`: `rt.say` stages the message, runs the text's callback or uses the prepared text it was passed, then a pacing
 * value's callback, and emits it, shown by the speaker it names, the one `prepareSaySpeaker` prepared, or the default
 * one, which the runtime finds by its ID. Whether it stages selectively is decided by `sayStagesSelectively`. A say used
 * as a value writes its message's handle into its destination's slot; a paced one's await follows.
 */
export function sayCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "say" }>,
  index: number,
  depth: number,
): string[] {
  const { pacing } = instruction;
  const resume = pacing === "instant" ? [] : awaitOf(generation, index);
  // A presentation is a read of the temporary the plan stores it in, so its evaluation before the text's changes no
  // order; no compilation gives another.
  const { presentation } = instruction;
  if (presentation !== null && presentation.kind !== "temporary")
    throw new GenerationRefused("instruction:say:presentation", index);
  // A prepared text is the slot `prepareSayText` wrote, in place of the callback.
  const { textTemporary } = instruction;
  const text =
    textTemporary === undefined
      ? callbackCode(generation, instruction.value, index, depth)
      : handedSlot(generation, "sayText", textTemporary, index);
  // The operands not given are `undefined`, up to the last one given: the pacing, the presentation, the prepared speaker.
  const operands = [
    typeof pacing === "string" ? "undefined" : callbackCode(generation, pacing, index, depth),
    presentation === null
      ? "undefined"
      : handedSlot(generation, "sayPresentation", presentation.temporaryId, index),
    instruction.speakerTemporary === undefined
      ? "undefined"
      : handedSlot(generation, "saySpeaker", instruction.speakerTemporary, index),
  ];
  while (operands.at(-1) === "undefined") operands.pop();
  const call = entryCode(
    generation.pool,
    "say",
    {
      selective: sayStagesSelectively(instruction),
      ...(pacing === "instant"
        ? { pacing }
        : { pacing: pacing === "smart" ? pacing : "value", resume: startedPlace(index) }),
      skipPolicy: instruction.skipPolicy,
      literal: textTemporary === undefined && instruction.value.kind === "literal",
      text: generation.table.place(index, instruction.value.span),
      speaker: instruction.speaker,
      prepared: instruction.speakerTemporary !== undefined,
      presentation: presentation !== null,
      preparedText: textTemporary !== undefined,
      ...(instruction.destinationTemporary === undefined ? {} : { handle: true as const }),
    },
    generation.table.place(index),
    text,
    ...operands,
  );
  const destination =
    instruction.destinationTemporary === undefined
      ? ""
      : `${temporarySlot(generation, instruction.destinationTemporary, index)} = `;
  return [
    ...`${destination}${call};`.split("\n"),
    ...resultWrite(generation, instruction.destinationTemporary, index),
    ...resume,
  ];
}

/**
 * The callback that evaluates `value` for an entry that calls it: a function of its own, so it declares its own
 * expression slots. No line of generated code holds a line break of its own, so a call that holds one splits into its
 * lines.
 */
function callbackCode(
  generation: Generation,
  value: ExpressionPlan,
  index: number,
  depth: number,
): string {
  const code = expressionCode(value, expressionContext(generation, index, depth));
  return [
    "() => {",
    ...[...slotDeclarations(code.slots), ...code.statements].map((line) => `  ${line}`),
    `  return ${code.value};`,
    "}",
  ].join("\n");
}

/**
 * A speaker's declaration: `rt.declareSpeaker` stages the state, declares the speaker and calls one callback per
 * property, in the plan's order, each evaluating its start value at the property's place. A declaration of another
 * file than `main.tease` runs at the startup, in `main.tease`'s root region, at its own file's place.
 */
export function speakerDeclarationCode(
  generation: Generation,
  instruction: Extract<Instruction, { kind: "declareSpeaker" }>,
  index: number,
  depth: number,
): string[] {
  const callbacks = instruction.properties.map((property) =>
    callbackCode(generation, property.value, index, depth),
  );
  const call = entryCode(
    generation.pool,
    "declareSpeaker",
    {
      name: instruction.name,
      properties: instruction.properties.map((property) => ({
        name: property.name,
        place: generation.table.place(index, property.span),
      })),
    },
    generation.table.place(index),
    `[${callbacks.join(", ")}]`,
  );
  return `${call};`.split("\n");
}
