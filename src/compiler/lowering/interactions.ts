import type {
  CallArgument,
  Expression,
  ShowButtonParts,
  ShowPopupParts,
  ExportTextStatement,
  ImportTextExpression,
} from "../../ast.js";
import type { SourceSpan } from "../../source.js";
import type {
  InteractionResultDomain,
  InteractionUiPayload,
  PreparedInteractionUiPayload,
} from "../../plan/model.js";
import { DEFAULT_POPUP_BUTTON_TEXT, openedInteractionKind } from "../../plan/model.js";
import { staticVisibleText } from "../../static-evaluation.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import { showButtonOptions } from "../../expression-children.js";
import type { InstructionCompiler, LoweredExpression } from "./compiler.js";
import { planSpan } from "./expression-plans.js";

/**
 * Lowers a `showButton`. A static label without options embeds its UI; otherwise the requesting speaker, the label,
 * and the options are prepared in source order. As a value, the button yields its elapsed waiting time.
 */
export function* lowerShowButtonTask(
  compiler: InstructionCompiler,
  parts: ShowButtonParts,
  valueWanted: boolean,
): CompileTask<LoweredExpression | null> {
  const accessibleName = { kind: "localizedDefault", key: "continue" } as const;
  const staticLabel = staticVisibleText(parts.label);
  if (staticLabel !== undefined && parts.background === null && parts.timeout === null) {
    const speaker = parts.speaker?.name ?? null;
    const ui = { kind: "button", text: staticLabel, accessibleName } as const;
    if (valueWanted) return emitResultInteraction(compiler, speaker, ui, parts.span);
    compiler.instructions.push({
      kind: "interaction",
      interactionKind: "button",
      target: "standardChat",
      speaker,
      expectedResult: "none",
      ui,
      span: planSpan(parts.span),
      destinationTemporary: null,
    });
    return null;
  }

  const speakerTemporary = prepareInteractionSpeaker(
    compiler,
    parts.speaker?.name ?? null,
    parts.asSpan ?? parts.commandSpan,
  );
  const label = materializeDedicatedInteractionValue(
    compiler,
    yield* compileChild(lowerInteractionPayloadTask(compiler, parts.label, speakerTemporary)),
    parts.label.span,
  );
  const optionTemporaries: { background?: number; timeout?: number } = {};
  for (const option of showButtonOptions(parts)) {
    optionTemporaries[option.name] = materializeDedicatedInteractionValue(
      compiler,
      yield* compileChild(lowerInteractionPayloadTask(compiler, option.value, speakerTemporary)),
      option.value.span,
    ).temporaryId;
  }
  const { background, timeout } = optionTemporaries;
  const preparedUi = {
    kind: "button",
    textTemporary: label.temporaryId,
    ...(background === undefined ? {} : { backgroundTemporary: background }),
    ...(timeout === undefined ? {} : { timeoutTemporary: timeout }),
    accessibleName,
  } as const;
  const preparedTemporaryIds = [
    speakerTemporary,
    label.temporaryId,
    ...Object.values(optionTemporaries),
  ];
  let lowered: LoweredExpression | null = null;
  if (valueWanted) {
    lowered = emitPreparedResultInteraction(compiler, speakerTemporary, preparedUi, parts.span);
  } else {
    compiler.instructions.push({
      kind: "interaction",
      interactionKind: "button",
      target: "standardChat",
      speakerTemporary,
      destinationTemporary: null,
      expectedResult: "none",
      preparedUi,
      span: planSpan(parts.span),
    });
  }
  compiler.emitTemporaryCleanup(preparedTemporaryIds, parts.span);
  return lowered;
}

/**
 * Lowers a `showPopup` (V30 §31). A static message and button text embed the popup's UI; otherwise the requesting
 * speaker is captured, as for any interaction, and the written arguments are evaluated once, in written order, into
 * temporaries that the popup reads when it opens. As a value, the popup yields its elapsed waiting time, as a button
 * does.
 */
export function* lowerShowPopupTask(
  compiler: InstructionCompiler,
  parts: ShowPopupParts,
  valueWanted: boolean,
): CompileTask<LoweredExpression | null> {
  const accessibleName = { kind: "localizedDefault", key: "continue" } as const;
  const message = parts.arguments.find(
    (argument) => argument.kind === "positionalArgument" || argument.name.name === "message",
  );
  if (message === undefined) throw new TypeError("A popup without a message reached lowering.");
  const buttonText = parts.arguments.find((argument) => argument !== message);
  const staticMessage = staticVisibleText(message.value);
  const staticButtonText =
    buttonText === undefined ? DEFAULT_POPUP_BUTTON_TEXT : staticVisibleText(buttonText.value);
  if (staticMessage !== undefined && staticButtonText !== undefined) {
    const ui = {
      kind: "popup",
      message: staticMessage,
      buttonText: staticButtonText,
      accessibleName,
    } as const;
    if (valueWanted) return emitResultInteraction(compiler, null, ui, parts.span);
    compiler.instructions.push({
      kind: "interaction",
      interactionKind: "popup",
      target: "standardChat",
      speaker: null,
      expectedResult: "none",
      ui,
      span: planSpan(parts.span),
      destinationTemporary: null,
    });
    return null;
  }
  const speakerTemporary = prepareInteractionSpeaker(compiler, null, parts.span);
  const temporaries = yield* compileChild(materializeArgumentsTask(compiler, parts.arguments));
  const buttonTextTemporary = buttonText === undefined ? undefined : temporaries.get(buttonText);
  const preparedUi = {
    kind: "popup",
    messageTemporary: temporaries.get(message)!,
    ...(buttonTextTemporary === undefined ? {} : { buttonTextTemporary }),
    accessibleName,
  } as const;
  let lowered: LoweredExpression | null = null;
  if (valueWanted) {
    lowered = emitPreparedResultInteraction(compiler, speakerTemporary, preparedUi, parts.span);
  } else {
    compiler.instructions.push({
      kind: "interaction",
      interactionKind: "popup",
      target: "standardChat",
      speakerTemporary,
      destinationTemporary: null,
      expectedResult: "none",
      preparedUi,
      span: planSpan(parts.span),
    });
  }
  compiler.emitTemporaryCleanup([speakerTemporary, ...temporaries.values()], parts.span);
  return lowered;
}

/**
 * Lowers an `exportText` (V30 §31), which waits until the player closes its dialog. The written arguments are
 * evaluated once, in written order, into temporaries that the dialog reads when it opens; its text is never embedded,
 * as it may be as long as any text.
 */
export function* lowerExportTextTask(
  compiler: InstructionCompiler,
  statement: ExportTextStatement,
): CompileTask<void> {
  const [text] = statement.arguments;
  if (text === undefined) throw new TypeError("exportText without its text reached lowering.");
  const named = (name: string) =>
    statement.arguments.find(
      (argument) => argument.kind === "namedArgument" && argument.name.name === name,
    );
  const title = named("title");
  const fileName = named("fileName");
  const speakerTemporary = prepareInteractionSpeaker(compiler, null, statement.span);
  const temporaries = yield* compileChild(materializeArgumentsTask(compiler, statement.arguments));
  const titleTemporary = title === undefined ? undefined : temporaries.get(title);
  const fileNameTemporary = fileName === undefined ? undefined : temporaries.get(fileName);
  compiler.instructions.push({
    kind: "interaction",
    interactionKind: "export",
    target: "standardChat",
    speakerTemporary,
    destinationTemporary: null,
    expectedResult: "none",
    preparedUi: {
      kind: "export",
      textTemporary: temporaries.get(text)!,
      ...(titleTemporary === undefined ? {} : { titleTemporary }),
      ...(fileNameTemporary === undefined ? {} : { fileNameTemporary }),
      accessibleName: { kind: "localizedDefault", key: "continue" },
    },
    span: planSpan(statement.span),
  });
  compiler.emitTemporaryCleanup([speakerTemporary, ...temporaries.values()], statement.span);
}

/**
 * Lowers an `importText` (V30 §31), which waits until the player imports the text of its dialog's field or cancels,
 * and gives that text or `null`. Its written `title:` and `prefill:` are evaluated once, in written order, into
 * temporaries that the dialog reads when it opens.
 */
export function* lowerImportTextTask(
  compiler: InstructionCompiler,
  expression: ImportTextExpression,
): CompileTask<LoweredExpression> {
  const speakerTemporary = prepareInteractionSpeaker(compiler, null, expression.span);
  const temporaries = new Map<string, number>();
  for (const argument of expression.arguments)
    if (argument.kind === "namedArgument")
      temporaries.set(
        argument.name.name,
        materializeDedicatedInteractionValue(
          compiler,
          yield* compileChild(compiler.lowerExpressionTask(argument.value)),
          argument.value.span,
        ).temporaryId,
      );
  const titleTemporary = temporaries.get("title");
  const prefillTemporary = temporaries.get("prefill");
  const lowered = emitPreparedResultInteraction(
    compiler,
    speakerTemporary,
    {
      kind: "import",
      ...(titleTemporary === undefined ? {} : { titleTemporary }),
      ...(prefillTemporary === undefined ? {} : { prefillTemporary }),
      accessibleName: { kind: "localizedDefault", key: "continue" },
    },
    expression.span,
  );
  compiler.emitTemporaryCleanup([speakerTemporary, ...temporaries.values()], expression.span);
  return lowered;
}

/** A UI that can give the script a value; `exportText`'s cannot. */
export type ResultUi<Ui extends { readonly kind: string }> = Exclude<
  Ui,
  { readonly kind: "export" }
>;

/** What an interaction gives where the script uses it as a value, which its UI alone decides. */
function resultOf(
  kind: ResultUi<PreparedInteractionUiPayload>["kind"],
): Exclude<InteractionResultDomain, "none"> {
  switch (kind) {
    case "button":
    case "popup":
      return "duration";
    case "text":
    case "password":
    case "image":
    case "import":
      return "string";
    case "choices":
      return "form";
    default:
      return kind;
  }
}

/** Opens `ui`, known at compile time, for `speaker` (`null`: the default one), and gives its result. */
export function emitResultInteraction(
  compiler: InstructionCompiler,
  speaker: string | null,
  ui: ResultUi<InteractionUiPayload>,
  span: SourceSpan,
): LoweredExpression {
  const transientTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "interaction",
    interactionKind: ui.kind,
    target: "standardChat",
    speaker,
    expectedResult: resultOf(ui.kind),
    ui,
    span: planSpan(span),
    destinationTemporary: transientTemporary,
  });
  return consumeInteractionResult(compiler, transientTemporary, span);
}

/** Opens `preparedUi` for the speaker in `speakerTemporary`, and gives its result. */
export function emitPreparedResultInteraction(
  compiler: InstructionCompiler,
  speakerTemporary: number,
  preparedUi: ResultUi<PreparedInteractionUiPayload>,
  span: SourceSpan,
): LoweredExpression {
  const transientTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "interaction",
    interactionKind: openedInteractionKind(preparedUi.kind),
    target: "standardChat",
    speakerTemporary,
    destinationTemporary: transientTemporary,
    expectedResult: resultOf(preparedUi.kind),
    preparedUi,
    span: planSpan(span),
  });
  return consumeInteractionResult(compiler, transientTemporary, span);
}

export function consumeInteractionResult(
  compiler: InstructionCompiler,
  transientTemporary: number,
  span: SourceSpan,
): LoweredExpression {
  const ordinaryTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId: ordinaryTemporary,
    value: { kind: "temporary", temporaryId: transientTemporary, span: planSpan(span) },
    expectBoolean: false,
    span: planSpan(span),
  });
  compiler.instructions.push({
    kind: "clearTemporary",
    temporaryId: transientTemporary,
    span: planSpan(span),
  });
  return {
    plan: { kind: "temporary", temporaryId: ordinaryTemporary, span: planSpan(span) },
    temporaryIds: [ordinaryTemporary],
  };
}

export function prepareInteractionSpeaker(
  compiler: InstructionCompiler,
  speaker: string | null,
  span: SourceSpan,
): number {
  const destinationTemporary = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "prepareInteractionSpeaker",
    speaker,
    destinationTemporary,
    span: planSpan(span),
  });
  return destinationTemporary;
}

export function lowerInteractionPayloadTask(
  compiler: InstructionCompiler,
  expression: Expression,
  speakerTemporary: number,
): CompileTask<LoweredExpression> {
  return withContextualSpeaker(
    compiler,
    speakerTemporary,
    compiler.lowerExpressionTask(expression),
  );
}

export function lowerInteractionPayloadsTask(
  compiler: InstructionCompiler,
  expressions: readonly Expression[],
  speakerTemporary: number,
): CompileTask<LoweredExpression[]> {
  return withContextualSpeaker(
    compiler,
    speakerTemporary,
    compiler.lowerOrderedExpressionsTask(expressions),
  );
}

/** Lowers `task` with `speaker` read from `speakerTemporary`, or, for `null`, from the message that runs. */
export function* withContextualSpeaker<T>(
  compiler: InstructionCompiler,
  speakerTemporary: number | null,
  task: CompileTask<T>,
): CompileTask<T> {
  const previous = compiler.contextualSpeakerTemporary;
  compiler.contextualSpeakerTemporary = speakerTemporary;
  try {
    return yield* compileChild(task);
  } finally {
    compiler.contextualSpeakerTemporary = previous;
  }
}

function* materializeArgumentsTask(
  compiler: InstructionCompiler,
  callArguments: readonly CallArgument[],
): CompileTask<Map<CallArgument, number>> {
  const temporaries = new Map<CallArgument, number>();
  for (const argument of callArguments)
    temporaries.set(
      argument,
      materializeDedicatedInteractionValue(
        compiler,
        yield* compileChild(compiler.lowerExpressionTask(argument.value)),
        argument.value.span,
      ).temporaryId,
    );
  return temporaries;
}

export function materializeDedicatedInteractionValue(
  compiler: InstructionCompiler,
  lowered: LoweredExpression,
  span: SourceSpan,
): { readonly temporaryId: number } {
  const temporaryId = compiler.allocateTemporary();
  compiler.instructions.push({
    kind: "storeTemporary",
    temporaryId,
    value: lowered.plan,
    expectBoolean: false,
    span: planSpan(span),
  });
  compiler.emitTemporaryCleanup(lowered.temporaryIds, span);
  return { temporaryId };
}
