import type { Expression } from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import type { ExpressionPlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { InstructionCompiler, LoweredExpression } from "./compiler.js";
import { planSpan } from "./expression-plans.js";
import { lowerInteractionPayloadTask } from "./interactions.js";

// The question of every ask (V30 §20): opened before the ask's operands are evaluated, said after them.

/** The speaker an ask names, or `null` for the default one, and where. */
export interface AskingSpeaker {
  readonly speaker: string | null;
  readonly speakerSpan: SourceSpan;
}

interface OpenedQuestion {
  readonly speaker: string | null;
  readonly speakerTemporary: number;
  readonly contextualSpeakerTemporary: number;
  readonly presentation: LoweredExpression | null;
}

/** A question whose operands are evaluated: `prepared` holds its temporaries, `null` for a static text without a mode. */
export interface AskQuestion {
  readonly speaker: string | null;
  readonly value: ExpressionPlan;
  readonly prepared: (OpenedQuestion & { readonly textTemporary: number }) | null;
  readonly span: SourceSpan;
}

/**
 * The question's output speaker, captured right after the requesting speaker in `speakerTemporary`, which it therefore
 * matches; then the options of its mode, `bubble(...)` or `prose(...)` (#832), evaluated once as those of a `say`.
 */
export function* openQuestionTask(
  compiler: InstructionCompiler,
  asking: AskingSpeaker,
  presentation: Expression | null,
  speakerTemporary: number,
): CompileTask<OpenedQuestion> {
  const { speaker } = asking;
  const span = planSpan(asking.speakerSpan);
  const outputSpeaker = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "prepareSaySpeaker",
    speaker,
    destinationTemporary: outputSpeaker,
    span,
  });
  const contextualSpeakerTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "prepareSayContextualSpeaker",
    speakerTemporary: outputSpeaker,
    destinationTemporary: contextualSpeakerTemporary,
    span,
  });
  return {
    speaker,
    speakerTemporary: outputSpeaker,
    contextualSpeakerTemporary,
    presentation:
      presentation === null
        ? null
        : compiler.materializeExpression(
            yield* compileChild(
              lowerInteractionPayloadTask(compiler, presentation, speakerTemporary),
            ),
            presentation.span,
          ),
  };
}

/** Converts the opened question's evaluated `value` to its text, by the rules of a field text. */
export function prepareQuestionText(
  compiler: InstructionCompiler,
  opened: OpenedQuestion,
  value: ExpressionPlan,
  span: SourceSpan,
): NonNullable<AskQuestion["prepared"]> {
  const textTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "prepareSayText",
    value,
    destinationTemporary: textTemporary,
    field: true,
    span: planSpan(span),
  });
  return { ...opened, textTemporary };
}

/** Says the question `instant`, so that the ask's field or buttons appear with it (#829). */
export function sayQuestion(compiler: InstructionCompiler, question: AskQuestion): void {
  const { speaker, value, prepared, span } = question;
  compiler.instructions.push({
    kind: "say",
    presentation: prepared?.presentation?.plan ?? null,
    speaker,
    value,
    ...(prepared === null
      ? {}
      : {
          speakerTemporary: prepared.speakerTemporary,
          contextualSpeakerTemporary: prepared.contextualSpeakerTemporary,
          textTemporary: prepared.textTemporary,
        }),
    skipPolicy: null,
    pacing: "instant",
    span: planSpan(span),
  });
  if (prepared !== null)
    compiler.emitTemporaryCleanup(
      [
        prepared.speakerTemporary,
        prepared.contextualSpeakerTemporary,
        ...(prepared.presentation?.temporaryIds ?? []),
        prepared.textTemporary,
      ],
      span,
    );
}
