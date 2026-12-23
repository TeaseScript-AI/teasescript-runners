import type { Expression, SayParts } from "../../ast.js";
import type { SayInstruction } from "../../plan/model.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import type { InstructionCompiler, LoweredExpression } from "./compiler.js";
import { lowerInteractionPayloadTask, withContextualSpeaker } from "./interactions.js";
import { planSpan } from "./expression-plans.js";

/**
 * A `say`: plain when no operand emits instructions, otherwise with its speaker, context, and, before a pacing that
 * emits instructions, its text prepared. Used as a value, it gets a temporary for the handle of its message, which
 * the instruction sets once the message is shown. A plain one finds its own speaker when it runs, also inside another
 * message, whose prepared speaker is not this message's (V30 §37).
 */
export function* lowerSayTask(
  compiler: InstructionCompiler,
  say: SayParts,
  value: boolean,
): CompileTask<LoweredExpression | null> {
  const textCanSuspend = say.presentation !== null || compiler.emitsInstructions(say.value);
  const pacingCanSuspend =
    say.pacing !== null && say.pacing !== "instant" && compiler.emitsInstructions(say.pacing);
  const pacingOf = (lowered: LoweredExpression | null): SayInstruction["pacing"] =>
    say.pacing === null ? "smart" : lowered === null ? "instant" : lowered.plan;
  let destinationTemporary: number | undefined;
  const result = (): LoweredExpression | null =>
    destinationTemporary === undefined
      ? null
      : {
          plan: { kind: "temporary", temporaryId: destinationTemporary, span: planSpan(say.span) },
          temporaryIds: [destinationTemporary],
        };
  if (!textCanSuspend && !pacingCanSuspend) {
    const lowerOwn = (operand: Expression): CompileTask<LoweredExpression> =>
      withContextualSpeaker(compiler, null, compiler.lowerExpressionTask(operand));
    const lowered = yield* compileChild(lowerOwn(say.value));
    const loweredPacing =
      say.pacing === null || say.pacing === "instant"
        ? null
        : yield* compileChild(lowerOwn(say.pacing));
    if (value) destinationTemporary = compiler.allocateTemporary();
    compiler.instructions.push({
      kind: "say",
      presentation: null,
      speaker: say.speaker?.name ?? null,
      value: lowered.plan,
      skipPolicy: say.skipPolicy,
      pacing: pacingOf(loweredPacing),
      ...(destinationTemporary === undefined ? {} : { destinationTemporary }),
      span: planSpan(say.span),
    });
    compiler.emitTemporaryCleanup(
      [...lowered.temporaryIds, ...(loweredPacing?.temporaryIds ?? [])],
      say.span,
    );
    return result();
  }
  const speakerTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "prepareSaySpeaker",
    speaker: say.speaker?.name ?? null,
    destinationTemporary: speakerTemporary,
    span: planSpan(say.span),
  });
  const contextualSpeakerTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "prepareSayContextualSpeaker",
    speakerTemporary,
    destinationTemporary: contextualSpeakerTemporary,
    span: planSpan(say.span),
  });
  const loweredPresentation =
    say.presentation === null
      ? null
      : compiler.materializeExpression(
          yield* compileChild(
            lowerInteractionPayloadTask(compiler, say.presentation, contextualSpeakerTemporary),
          ),
          say.presentation.span,
        );
  const lowered = yield* compileChild(
    lowerInteractionPayloadTask(compiler, say.value, contextualSpeakerTemporary),
  );
  // Where the pacing emits instructions, they run after the text, which is prepared first and read from its temporary.
  let textTemporary: number | undefined;
  let pacing: SayInstruction["pacing"];
  let operandTemporaries: readonly number[];
  if (!pacingCanSuspend) {
    const loweredPacing =
      say.pacing === null || say.pacing === "instant"
        ? null
        : yield* compileChild(
            lowerInteractionPayloadTask(compiler, say.pacing, contextualSpeakerTemporary),
          );
    pacing = pacingOf(loweredPacing);
    operandTemporaries = [...lowered.temporaryIds, ...(loweredPacing?.temporaryIds ?? [])];
  } else {
    textTemporary = compiler.allocateTemporary();
    compiler.instructions.push({
      kind: "prepareSayText",
      value: lowered.plan,
      destinationTemporary: textTemporary,
      span: planSpan(say.value.span),
    });
    compiler.emitTemporaryCleanup(lowered.temporaryIds, say.value.span);
    const loweredPacing = compiler.materializeExpression(
      yield* compileChild(
        lowerInteractionPayloadTask(compiler, say.pacing!, contextualSpeakerTemporary),
      ),
      say.pacing!.span,
    );
    pacing = loweredPacing.plan;
    operandTemporaries = loweredPacing.temporaryIds;
  }
  if (value) destinationTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "say",
    presentation: loweredPresentation?.plan ?? null,
    speaker: say.speaker?.name ?? null,
    value: lowered.plan,
    speakerTemporary,
    contextualSpeakerTemporary,
    ...(textTemporary === undefined ? {} : { textTemporary }),
    skipPolicy: say.skipPolicy,
    pacing,
    ...(destinationTemporary === undefined ? {} : { destinationTemporary }),
    span: planSpan(say.span),
  });
  compiler.emitTemporaryCleanup(
    [
      speakerTemporary,
      contextualSpeakerTemporary,
      ...(textTemporary === undefined ? [] : [textTemporary]),
      ...(loweredPresentation?.temporaryIds ?? []),
      ...operandTemporaries,
    ],
    say.span,
  );
  return result();
}
