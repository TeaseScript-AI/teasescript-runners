import type { Expression, InteractionExpression } from "../../ast.js";
import type { SourceSpan } from "../../source.js";
import type {
  ExpressionPlan,
  InteractionChoiceOption,
  InteractionUiPayload,
  PreparedInteractionUiPayload,
  PlanSourceLocation,
} from "../../plan/model.js";
import { preparedInteractionOperands } from "../../plan/temporary-uses.js";
import { requestKey } from "../../ask-options.js";
import { isBlankTextAnswer, numberAnswerText } from "../../interaction-answers.js";
import { staticChoiceValue, staticVisibleText } from "../../static-evaluation.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import { DEFAULT_CHOICE_BUTTONS } from "../../choice-rules.js";
import { askParts, namedAskArguments, unwrap } from "../../expression-children.js";
import type { InstructionCompiler, LoweredExpression } from "./compiler.js";
import {
  emitResultInteraction,
  emitPreparedResultInteraction,
  type ResultUi,
  prepareInteractionSpeaker,
  lowerInteractionPayloadTask,
  lowerInteractionPayloadsTask,
  materializeDedicatedInteractionValue,
} from "./interactions.js";
import {
  type AskingSpeaker,
  type AskQuestion,
  openQuestionTask,
  prepareQuestionText,
  sayQuestion,
} from "./ask-question.js";
import { planSpan } from "./expression-plans.js";

/**
 * An ask says its question, then opens its field or its buttons. The question and the options are evaluated once, in
 * written order, before the question is said, so a prefill that asks itself comes first. It is said `instant`, so its
 * field or buttons appear with it (owner decision on #829, 2026-10-11).
 */
export function* lowerInteractionTask(
  compiler: InstructionCompiler,
  expression: InteractionExpression,
): CompileTask<LoweredExpression> {
  if (expression.interactionKind === "form" || expression.interactionKind === "booleans")
    return yield* compileChild(lowerFormTask(compiler, expression));
  const ui = staticInteractionUi(expression);
  const staticQuestion =
    expression.question === null ? null : staticVisibleText(expression.question);
  if (ui !== undefined && staticQuestion !== undefined && expression.presentation === null) {
    // Said and asked by the same speaker: nothing runs between the two instructions.
    if (staticQuestion !== null)
      sayQuestion(compiler, {
        speaker: expression.speaker?.name ?? null,
        value: {
          kind: "literal",
          value: staticQuestion,
          span: planSpan(expression.question!.span),
        },
        prepared: null,
        span: expression.span,
      });
    return emitResultInteraction(compiler, expression.speaker?.name ?? null, ui, expression.span);
  }
  const speakerTemporary = prepareInteractionSpeaker(
    compiler,
    expression.speaker?.name ?? null,
    expression.asSpan ?? expression.commandSpan,
  );
  let preparedUi: ResultUi<PreparedInteractionUiPayload>;

  if (expression.interactionKind !== "choice" && expression.interactionKind !== "boolean") {
    const { hint, prefill } = yield* compileChild(
      lowerAskQuestionTask(compiler, expression, speakerTemporary),
    );
    preparedUi = fieldUi(expression.interactionKind, {
      hintTemporary: hint?.temporaryId ?? null,
      ...(prefill === null ? {} : { prefillTemporary: prefill.temporaryId }),
    });
  } else
    preparedUi = yield* compileChild(lowerChoicePartsTask(compiler, expression, speakerTemporary));

  const lowered = emitPreparedResultInteraction(
    compiler,
    speakerTemporary,
    preparedUi,
    expression.span,
  );
  compiler.emitTemporaryCleanup(
    [speakerTemporary, ...preparedInteractionOperands(preparedUi)],
    expression.span,
  );
  return lowered;
}

/**
 * A basic ask's question and its `hint:` and `prefill:`: the question's speaker, mode, and text are prepared, the named
 * arguments are evaluated in written order into temporaries, and then the question is said. The caller clears the
 * temporaries it is given.
 */
export function* lowerAskQuestionTask(
  compiler: InstructionCompiler,
  expression: InteractionExpression,
  speakerTemporary: number,
): CompileTask<{
  readonly hint: { readonly temporaryId: number } | null;
  readonly prefill: { readonly temporaryId: number } | null;
}> {
  let question: AskQuestion | null = null;
  if (expression.question !== null) {
    const opened = yield* compileChild(
      openQuestionTask(
        compiler,
        askingSpeaker(expression),
        expression.presentation,
        speakerTemporary,
      ),
    );
    const lowered = yield* compileChild(
      lowerInteractionPayloadTask(compiler, expression.question, speakerTemporary),
    );
    question = {
      speaker: opened.speaker,
      value: lowered.plan,
      prepared: prepareQuestionText(compiler, opened, lowered.plan, expression.question.span),
      span: expression.span,
    };
    compiler.emitTemporaryCleanup(lowered.temporaryIds, expression.question.span);
  }
  let hint: { readonly temporaryId: number } | null = null;
  let prefill: { readonly temporaryId: number } | null = null;
  for (const operand of askParts(expression)) {
    if (operand === expression.question || operand === expression.presentation) continue;
    const materialized = materializeDedicatedInteractionValue(
      compiler,
      yield* compileChild(lowerInteractionPayloadTask(compiler, operand, speakerTemporary)),
      operand.span,
    );
    if (operand === expression.hint) hint = materialized;
    else if (operand === expression.prefill) prefill = materialized;
    else throw new TypeError("An ask's operand that is no part of it reached lowering.");
  }
  if (question !== null) sayQuestion(compiler, question);
  return { hint, prefill };
}

/**
 * An `askChoice`'s question, options and `prefill:`, evaluated once in written order after the question's mode; then the
 * question is said. Without options its buttons are the default yes/no ones. The caller clears the temporaries of the UI
 * it is given.
 */
function* lowerChoicePartsTask(
  compiler: InstructionCompiler,
  expression: InteractionExpression,
  speakerTemporary: number,
): CompileTask<ResultUi<PreparedInteractionUiPayload>> {
  const { question, prefill, presentation } = expression;
  const yesNo = expression.interactionKind === "boolean";
  const span = planSpan(expression.span);
  const opened =
    question === null
      ? null
      : yield* compileChild(
          openQuestionTask(compiler, askingSpeaker(expression), presentation, speakerTemporary),
        );
  const operands = askParts(expression).filter((operand) => operand !== presentation);
  const lowered = yield* compileChild(
    lowerInteractionPayloadsTask(compiler, operands, speakerTemporary),
  );
  const plans = new Map(operands.map((operand, at) => [operand, lowered[at]!.plan]));
  const store = (value: ExpressionPlan, at: PlanSourceLocation): number => {
    const temporaryId = compiler.allocateTemporary();
    compiler.instructions.push({
      kind: "storeTemporary",
      temporaryId,
      value,
      expectBoolean: false,
      span: at,
    });
    return temporaryId;
  };
  const optionsTemporary = store(
    {
      kind: "list",
      elements: yesNo
        ? DEFAULT_CHOICE_BUTTONS.map(({ text }) => ({ kind: "literal", value: text, span }))
        : expression.options.map((option) => plans.get(option.expression)!),
      span,
    },
    span,
  );
  const prefillTemporary =
    prefill === null ? undefined : store(plans.get(prefill)!, planSpan(prefill.span));
  const said: AskQuestion | null =
    question === null || opened === null
      ? null
      : {
          speaker: opened.speaker,
          value: plans.get(question)!,
          prepared: prepareQuestionText(compiler, opened, plans.get(question)!, question.span),
          span: expression.span,
        };
  compiler.emitTemporaryCleanup(
    lowered.flatMap((item) => item.temporaryIds),
    expression.span,
  );
  if (said !== null) sayQuestion(compiler, said);
  return {
    kind: "choice",
    optionsTemporary,
    values: yesNo
      ? DEFAULT_CHOICE_BUTTONS.map(({ value }) => value)
      : expression.options.map((option) =>
          option.value === null ? null : authoredChoiceValue(option.value),
        ),
    ...(prefillTemporary === undefined
      ? {}
      : { prefillTemporary, ...(yesNo ? { booleanPrefill: true as const } : {}) }),
    accessibleName: { kind: "localizedDefault", key: "chooseOption" },
  };
}

/**
 * `askForm` and `askBooleans`: after the requesting speaker, the question and the named arguments are evaluated once,
 * in written order, into one object that the form reads when it opens. Like a basic ask, it then says its question,
 * read from that object, and the form opens with the shape the type check found, or as a list of toggles for
 * `askBooleans`.
 */
function* lowerFormTask(
  compiler: InstructionCompiler,
  expression: InteractionExpression,
): CompileTask<LoweredExpression> {
  const { speakerTemporary, requestTemporary } = yield* compileChild(
    prepareAskRequestTask(compiler, expression),
  );
  const lowered = emitPreparedResultInteraction(
    compiler,
    speakerTemporary,
    {
      kind: "form",
      requestTemporary,
      shape:
        expression.interactionKind === "booleans"
          ? { kind: "booleanList" }
          : (compiler.formShapes.get(expression) ?? { kind: "unknown" }),
      accessibleName: { kind: "localizedDefault", key: "answer" },
    },
    expression.span,
  );
  compiler.emitTemporaryCleanup([speakerTemporary, requestTemporary], expression.span);
  return lowered;
}

/** The request of `askForm` or `askBooleans`: its question, as `message`, and its named arguments. */
function prepareAskRequestTask(
  compiler: InstructionCompiler,
  expression: InteractionExpression,
): CompileTask<PreparedRequest> {
  return prepareRequestTask(compiler, {
    ...askingSpeaker(expression),
    presentation: expression.presentation,
    arguments: namedAskArguments(expression).map(({ name, value }) => ({
      name: requestKey(expression.interactionKind, name),
      value,
      span: value.span,
    })),
    span: expression.span,
  });
}

interface PreparedRequest {
  readonly speakerTemporary: number;
  readonly requestTemporary: number;
}

/**
 * The requesting speaker, then an ask's `arguments`, evaluated once, in written order, into one object by their names;
 * then its question, the argument named `message`, read from that object.
 */
function* prepareRequestTask(
  compiler: InstructionCompiler,
  ask: AskingSpeaker & {
    readonly presentation: Expression | null;
    readonly arguments: readonly {
      readonly name: string;
      readonly value: Expression;
      readonly span: SourceSpan;
    }[];
    readonly span: SourceSpan;
  },
): CompileTask<PreparedRequest> {
  const span = planSpan(ask.span);
  const speakerTemporary = prepareInteractionSpeaker(compiler, ask.speaker, ask.speakerSpan);
  const message = ask.arguments.find((argument) => argument.name === "message");
  const opened =
    message === undefined
      ? null
      : yield* compileChild(openQuestionTask(compiler, ask, ask.presentation, speakerTemporary));
  const values = yield* compileChild(
    lowerInteractionPayloadsTask(
      compiler,
      ask.arguments.map((argument) => argument.value),
      speakerTemporary,
    ),
  );
  const requestTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId: requestTemporary,
    value: {
      kind: "object",
      properties: ask.arguments.map((argument, index) => ({
        name: argument.name,
        value: values[index]!.plan,
        span: planSpan(argument.span),
      })),
      span,
    },
    expectBoolean: false,
    span,
  });
  compiler.emitTemporaryCleanup(
    values.flatMap((value) => value.temporaryIds),
    ask.span,
  );
  if (message !== undefined && opened !== null) {
    const value: ExpressionPlan = {
      kind: "property",
      object: { kind: "temporary", temporaryId: requestTemporary, span },
      name: message.name,
      span,
    };
    sayQuestion(compiler, {
      speaker: opened.speaker,
      value,
      prepared: prepareQuestionText(compiler, opened, value, ask.span),
      span: ask.span,
    });
  }
  return { speakerTemporary, requestTemporary };
}

/**
 * `askImage(...)`: the written arguments are evaluated once, in source order, into one object, which the interaction
 * reads when it opens. It is always prepared: its request is checked then. Like a basic ask, it first says its
 * question, the message, read from that object; `speaker` in its mode and in every argument is the asking speaker.
 */
export function* lowerAskImageTask(
  compiler: InstructionCompiler,
  expression: Extract<Expression, { kind: "callExpression" }>,
): CompileTask<LoweredExpression> {
  const { speakerTemporary, requestTemporary } = yield* compileChild(
    prepareRequestTask(compiler, {
      speaker: expression.speaker?.name ?? null,
      speakerSpan: expression.asSpan ?? expression.span,
      presentation: expression.presentation ?? null,
      arguments: expression.arguments.map((argument) => ({
        name: argument.kind === "namedArgument" ? argument.name.name : "message",
        value: argument.value,
        span: argument.span,
      })),
      span: expression.span,
    }),
  );
  const lowered = emitPreparedResultInteraction(
    compiler,
    speakerTemporary,
    {
      kind: "image",
      requestTemporary,
      accessibleName: { kind: "localizedDefault", key: "answer" },
    },
    expression.span,
  );
  compiler.emitTemporaryCleanup([speakerTemporary, requestTemporary], expression.span);
  return lowered;
}

/** The value written before `:` in a choice option: an identifier is text, a literal its number, `true` or `false`. */
function authoredChoiceValue(
  value: NonNullable<InteractionExpression["options"][number]["value"]>,
): string | number | boolean {
  return value.kind === "identifier" ? value.name : Object.is(value.value, -0) ? 0 : value.value;
}

/**
 * The prefill text of a literal `prefill:` answer, or `undefined` when the prefill is evaluated at runtime, where
 * arithmetic, also inside an interpolation, keeps its ordinary runtime errors. Semantic validation has already rejected
 * literals of the wrong type; blank text, which opens the field empty (V30 §20), is evaluated at runtime too.
 */
function staticInteractionPrefill(expression: InteractionExpression): string | undefined {
  const kind = expression.interactionKind;
  // A date or time prefill is a value that the field shows as ISO text when it opens.
  if (kind === "date" || kind === "time" || kind === "datetime") return undefined;
  let literal = expression.prefill!;
  let negative = false;
  while (
    literal.kind === "parenthesizedExpression" ||
    (expression.interactionKind !== "text" &&
      literal.kind === "unaryExpression" &&
      (literal.operator === "-" || literal.operator === "+"))
  ) {
    if (literal.kind === "unaryExpression") {
      negative = negative !== (literal.operator === "-");
      literal = literal.operand;
    } else literal = literal.expression;
  }
  if (expression.interactionKind !== "text")
    return literal.kind === "numberLiteral"
      ? numberAnswerText(negative ? -literal.value : literal.value)
      : undefined;
  const text =
    literal.kind === "stringLiteral" && literal.parts.every((part) => part.kind === "stringText")
      ? staticVisibleText(literal)
      : undefined;
  return text === undefined || isBlankTextAnswer(text) ? undefined : text;
}

type AskKind = InteractionExpression["interactionKind"];

/** The UI of a basic ask of `kind` with its hint and prefill, as their texts or the temporaries that hold them. */
function fieldUi<Operands extends object>(
  kind: Exclude<AskKind, "choice" | "boolean" | "form" | "booleans">,
  operands: Operands,
) {
  switch (kind) {
    case "password":
      return { kind, ...operands, accessibleName: defaultName("password") } as const;
    case "text":
      return { kind, ...operands, accessibleName: defaultName("answer") } as const;
    case "number":
      return { kind, ...operands, accessibleName: defaultName("number") } as const;
    case "integer":
      return {
        kind: "number",
        ...operands,
        integer: true,
        accessibleName: defaultName("number"),
      } as const;
    case "date":
    case "time":
    case "datetime":
      return {
        kind: "temporal",
        temporalKind: kind,
        ...operands,
        accessibleName: defaultName("answer"),
      } as const;
    default:
      return kind satisfies never;
  }
}

const defaultName = <Key extends "answer" | "number" | "password">(key: Key) =>
  ({ kind: "localizedDefault", key }) as const;

/** The speaker an ask names, and where. */
function askingSpeaker(expression: InteractionExpression): AskingSpeaker {
  return {
    speaker: expression.speaker?.name ?? null,
    speakerSpan: expression.asSpan ?? expression.commandSpan,
  };
}

/** The UI of an interaction whose hint, values, and prefill are all known at compile time. */
function staticInteractionUi(
  expression: InteractionExpression,
): ResultUi<InteractionUiPayload> | undefined {
  // A form reads its fields when it opens.
  if (expression.interactionKind === "form" || expression.interactionKind === "booleans")
    return undefined;
  if (expression.interactionKind === "boolean") {
    // A literal `prefill:` preselects its button.
    const prefill = expression.prefill === null ? null : unwrap(expression.prefill);
    if (prefill !== null && prefill.kind !== "booleanLiteral") return undefined;
    return {
      kind: "choice",
      options: DEFAULT_CHOICE_BUTTONS,
      ...(prefill === null
        ? {}
        : {
            preselected: DEFAULT_CHOICE_BUTTONS.findIndex(({ value }) => value === prefill.value),
          }),
      accessibleName: { kind: "localizedDefault", key: "chooseOption" },
    };
  }
  // A choice with `prefill:` finds its preselected button when it opens.
  if (expression.interactionKind === "choice" && expression.prefill !== null) return undefined;
  if (expression.interactionKind !== "choice") {
    const hint = expression.hint === null ? null : staticVisibleText(expression.hint);
    const prefill = expression.prefill === null ? null : staticInteractionPrefill(expression);
    if (hint === undefined || prefill === undefined) return undefined;
    return fieldUi(expression.interactionKind, { hint, ...(prefill === null ? {} : { prefill }) });
  }
  const options: InteractionChoiceOption[] = [];
  for (const option of expression.options) {
    const text = staticVisibleText(option.expression);
    const known = option.value === null ? staticChoiceValue(option.expression) : undefined;
    if (text === undefined || (option.value === null && known === undefined)) return undefined;
    options.push({
      text,
      value: option.value === null ? known!.value : authoredChoiceValue(option.value),
    });
  }
  return {
    kind: "choice",
    options,
    accessibleName: { kind: "localizedDefault", key: "chooseOption" },
  };
}
