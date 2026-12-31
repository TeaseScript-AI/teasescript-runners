import type { Expression, InteractionExpression } from "../../ast.js";
import type { SourceSpan } from "../../source.js";
import type {
  ExpressionPlan,
  InteractionChoiceOption,
  InteractionUiPayload,
  PreparedInteractionUiPayload,
} from "../../plan/model.js";
import { preparedInteractionOperands } from "../../plan/temporary-uses.js";
import { requestKey } from "../../ask-options.js";
import { isBlankTextAnswer, numberAnswerText } from "../../interaction-answers.js";
import { staticChoiceValue, staticVisibleText } from "../../static-evaluation.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import { askParts, namedAskArguments, unwrap } from "../../expression-children.js";
import type { InstructionCompiler, LoweredExpression } from "./compiler.js";
import {
  emitResultInteraction,
  emitPreparedResultInteraction,
  type ResultUi,
  prepareInteractionSpeaker,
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
 * A basic ask says its question, then opens its field, `askChoice` its buttons, and `askBoolean` its two buttons. The
 * question and the options are evaluated once, in written order, before the question is said, so a prefill that asks
 * itself comes first. It is said `instant`, so its field or buttons appear with it (owner decision on #829, 2026-10-11).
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
  if (expression.interactionKind === "boolean")
    return yield* compileChild(lowerAskBooleanTask(compiler, expression));

  const speakerTemporary = prepareInteractionSpeaker(
    compiler,
    expression.speaker?.name ?? null,
    expression.asSpan ?? expression.commandSpan,
  );
  const { options, hint, prefill } = yield* compileChild(
    lowerAskPartsTask(compiler, expression, speakerTemporary),
  );
  const preparedUi: ResultUi<PreparedInteractionUiPayload> =
    expression.interactionKind === "choice"
      ? {
          kind: "choice",
          optionsTemporary: options!,
          values: expression.options.map((option) =>
            option.value === null ? null : authoredChoiceValue(option.value),
          ),
          ...(prefill === null ? {} : { prefillTemporary: prefill }),
          accessibleName: { kind: "localizedDefault", key: "chooseOption" },
        }
      : fieldUi(expression.interactionKind, {
          hintTemporary: hint,
          ...(prefill === null ? {} : { prefillTemporary: prefill }),
        });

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
 * The parts of a basic ask or an `askChoice`, each evaluated once at its written place, after the question's speaker and
 * mode: the question to its text, the buttons to one list, `hint:` and `prefill:` to their values. Then the question is
 * said. The caller clears the temporaries it is given.
 */
export function* lowerAskPartsTask(
  compiler: InstructionCompiler,
  expression: InteractionExpression,
  speakerTemporary: number,
): CompileTask<{
  readonly options: number | null;
  readonly hint: number | null;
  readonly prefill: number | null;
}> {
  const { question, presentation } = expression;
  const opened =
    question === null
      ? null
      : yield* compileChild(
          openQuestionTask(compiler, askingSpeaker(expression), presentation, speakerTemporary),
        );
  let said: AskQuestion | null = null;
  const temporaries = new Map<string, number>();
  for (const { name, operands } of askParts(expression)) {
    if (name === "presentation") continue;
    const lowered = yield* compileChild(
      lowerInteractionPayloadsTask(compiler, operands, speakerTemporary),
    );
    const temporaryIds = lowered.flatMap((item) => item.temporaryIds);
    if (opened !== null && name === "message") {
      const value = lowered[0]!.plan;
      const { span } = operands[0]!;
      said = {
        speaker: opened.speaker,
        value,
        prepared: prepareQuestionText(compiler, opened, value, span),
        span: expression.span,
      };
      compiler.emitTemporaryCleanup(temporaryIds, span);
      continue;
    }
    const span = name === "options" ? expression.span : operands[0]!.span;
    const plan: ExpressionPlan =
      name === "options"
        ? { kind: "list", elements: lowered.map((item) => item.plan), span: planSpan(span) }
        : lowered[0]!.plan;
    temporaries.set(
      name,
      materializeDedicatedInteractionValue(compiler, { plan, temporaryIds }, span).temporaryId,
    );
  }
  if (said !== null) sayQuestion(compiler, said);
  return {
    options: temporaries.get("options") ?? null,
    hint: temporaries.get("hint") ?? null,
    prefill: temporaries.get("prefill") ?? null,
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

/**
 * `askBoolean` with an operand only known at runtime, or with its question named `message:`: like a form, its
 * arguments are evaluated in written order into one object, from which it says its question. Its two buttons,
 * `yesText:` (default "Yes") returning `true` and `noText:` (default "No") returning `false`, then open as an
 * `askChoice` of two choice objects.
 */
function* lowerAskBooleanTask(
  compiler: InstructionCompiler,
  expression: InteractionExpression,
): CompileTask<LoweredExpression> {
  const span = planSpan(expression.span);
  const { speakerTemporary, requestTemporary } = yield* compileChild(
    prepareAskRequestTask(compiler, expression),
  );
  const written = new Set(expression.formArguments.map((argument) => argument.name.name));
  const request: ExpressionPlan = { kind: "temporary", temporaryId: requestTemporary, span };
  const button = (name: string, value: boolean): ExpressionPlan => ({
    kind: "object",
    properties: [
      {
        name: "text",
        value: written.has(name)
          ? { kind: "property", object: request, name, span }
          : { kind: "literal", value: ASK_BOOLEAN_TEXTS[name]!, span },
        span,
      },
      { name: "value", value: { kind: "literal", value, span }, span },
    ],
    span,
  });
  const optionsTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId: optionsTemporary,
    value: { kind: "list", elements: [button("yesText", true), button("noText", false)], span },
    expectBoolean: false,
    span,
  });
  // `prefill:` preselects the button whose value it is.
  let prefillTemporary: number | undefined;
  if (written.has("prefill")) {
    prefillTemporary = compiler.allocateTemporary();
    compiler.instructions.push({
      kind: "storeTemporary",
      temporaryId: prefillTemporary,
      value: { kind: "property", object: request, name: "prefill", span },
      expectBoolean: false,
      span,
    });
  }
  compiler.emitTemporaryCleanup([requestTemporary], expression.span);
  const lowered = emitPreparedResultInteraction(
    compiler,
    speakerTemporary,
    {
      kind: "choice",
      optionsTemporary,
      values: [null, null],
      ...(prefillTemporary === undefined
        ? {}
        : { prefillTemporary, booleanPrefill: true as const }),
      accessibleName: { kind: "localizedDefault", key: "chooseOption" },
    },
    expression.span,
  );
  compiler.emitTemporaryCleanup(
    [
      speakerTemporary,
      optionsTemporary,
      ...(prefillTemporary === undefined ? [] : [prefillTemporary]),
    ],
    expression.span,
  );
  return lowered;
}

/** The request of `askForm`, `askBoolean`, or `askBooleans`: its question, as `message`, and its named arguments. */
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

/** The value written before `:` in a choice option: an identifier is text, a numeric literal a number. */
function authoredChoiceValue(
  value: NonNullable<InteractionExpression["options"][number]["value"]>,
): string | number {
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

/** The texts of the `askBoolean` buttons without `yesText:` or `noText:` (V30 §20). */
const ASK_BOOLEAN_TEXTS: Readonly<Record<string, string>> = { yesText: "Yes", noText: "No" };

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
    // A question written as `message:` is said from the prepared arguments.
    if (expression.formArguments.some((argument) => argument.name.name === "message"))
      return undefined;
    const options: InteractionChoiceOption[] = [];
    for (const [name, value] of [
      ["yesText", true],
      ["noText", false],
    ] as const) {
      const written = expression.formArguments.find((argument) => argument.name.name === name);
      const text =
        written === undefined ? ASK_BOOLEAN_TEXTS[name]! : staticVisibleText(written.value);
      if (text === undefined) return undefined;
      options.push({ text, value });
    }
    // A literal `prefill:` preselects its button: Yes for `true`, No for `false`.
    const prefill = expression.formArguments.find((argument) => argument.name.name === "prefill");
    const preselected = prefill === undefined ? undefined : unwrap(prefill.value);
    if (preselected !== undefined && preselected.kind !== "booleanLiteral") return undefined;
    return {
      kind: "choice",
      options,
      ...(preselected === undefined ? {} : { preselected: preselected.value ? 0 : 1 }),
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
