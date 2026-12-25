import {
  argumentCountMessage,
  argumentsTaken,
  leadingArgumentMessage,
  leadingArgumentTwiceMessage,
  missingArgumentMessage,
  unknownNamedArgumentMessage,
} from "../argument-rules.js";
import type {
  CallArgument,
  ExportTextStatement,
  Expression,
  FunctionDeclaration,
  ImportTextExpression,
  NamedArgument,
  OpenUrlStatement,
  ShowPopupParts,
} from "../ast.js";
import { IMAGE_REQUEST_OPTIONS } from "../image-input.js";
import {
  EXPORT_TEXT_OPTIONS,
  IMPORT_TEXT_OPTIONS,
  OPEN_URL_OPTIONS,
  SHOW_POPUP_OPTIONS,
} from "../parser/buttons-and-popups.js";
import type { SemanticValidator } from "../semantic.js";
import { semanticCode } from "./diagnostics.js";

/**
 * Positional arguments fill parameters from left to right; named arguments that follow them fill parameters by name.
 * Each parameter receives at most one value, and every parameter without a default needs one.
 */
export function validateFunctionCall(
  validator: SemanticValidator,
  expression: Extract<Expression, { kind: "callExpression" }>,
  declaration: FunctionDeclaration,
): void {
  const positional = expression.arguments.filter(
    (argument) => argument.kind === "positionalArgument",
  );
  const named = expression.arguments.filter((argument) => argument.kind === "namedArgument");
  const functionName = declaration.name.name;
  const parameterNames = declaration.parameters.map((parameter) => parameter.name.name);
  const required = declaration.parameters.filter(
    (parameter) => parameter.defaultValue === null,
  ).length;
  if (positional.length > parameterNames.length) {
    validator.report(
      semanticCode.argumentCount,
      argumentCountMessage(
        functionName,
        argumentsTaken(parameterNames, required),
        positional.length,
      ),
      expression.span,
    );
    return;
  }
  if (named.length === 0) {
    if (positional.length < required)
      validator.report(
        semanticCode.argumentCount,
        argumentCountMessage(
          functionName,
          argumentsTaken(parameterNames, required),
          positional.length,
        ),
        expression.span,
      );
    return;
  }
  const indexes = new Map(parameterNames.map((name, index) => [name, index]));
  const supplied = new Set(parameterNames.slice(0, positional.length));
  for (const argument of named) {
    const name = argument.name.name;
    const index = indexes.get(name);
    if (index === undefined) {
      validator.report(
        semanticCode.unknownNamedArgument,
        unknownNamedArgumentMessage(functionName, name, parameterNames, false),
        argument.name.span,
      );
    } else if (index < positional.length) {
      validator.report(
        semanticCode.duplicateNamedArgument,
        `Parameter '${name}' already receives positional argument ${index + 1}. Remove one of the two.`,
        argument.name.span,
      );
    } else if (supplied.has(name)) {
      validator.report(
        semanticCode.duplicateNamedArgument,
        `Argument '${name}' is given twice. Remove one of them.`,
        argument.name.span,
      );
    }
    supplied.add(name);
  }
  for (const parameter of declaration.parameters) {
    if (parameter.defaultValue === null && !supplied.has(parameter.name.name)) {
      validator.report(
        semanticCode.missingNamedArgument,
        missingArgumentMessage(
          functionName,
          `a value for '${parameter.name.name}'`,
          `Give that value by name, with '${parameter.name.name}:' in front of it.`,
        ),
        expression.span,
      );
    }
  }
}

/**
 * `askImage(...)` takes its message without a name first, or as `message:` among the named options of V30 §20. The
 * invalid-input options are not supported yet.
 */
export function validateAskImageArguments(
  validator: SemanticValidator,
  expression: Extract<Expression, { kind: "callExpression" }>,
): void {
  validateLeadingMessage(
    validator,
    "askImage",
    'askImage("Add an image", allowCamera: false)',
    expression.arguments,
    ({ name }) => {
      if (name.name === "invalidMessage" || name.name === "invalidLlmInstruction")
        validator.report(
          semanticCode.unknownNamedArgument,
          `askImage(${name.name}:) is not supported yet.`,
          name.span,
        );
      else if (!IMAGE_REQUEST_OPTIONS.has(name.name))
        validator.report(
          semanticCode.unknownNamedArgument,
          unknownNamedArgumentMessage("askImage", name.name, ["message", ...IMAGE_REQUEST_OPTIONS]),
          name.span,
        );
    },
  );
}

/**
 * `showPopup` takes its message without a name first, or as `message:`, and an optional `buttonText:` (V30 §31). A
 * repeated name is reported with the other arguments.
 */
export function validateShowPopupArguments(
  validator: SemanticValidator,
  parts: ShowPopupParts,
): void {
  validateDistinctNamedArguments(validator, parts);
  const message = validateLeadingMessage(
    validator,
    "showPopup",
    'showPopup("Task completed", buttonText: "Continue")',
    parts.arguments,
    ({ name }) => {
      if (!SHOW_POPUP_OPTIONS.includes(name.name))
        validator.report(
          semanticCode.unknownNamedArgument,
          unknownNamedArgumentMessage("showPopup", name.name, ["message", ...SHOW_POPUP_OPTIONS]),
          name.span,
        );
    },
  );
  if (!message)
    validator.report(
      semanticCode.missingNamedArgument,
      missingArgumentMessage(
        "showPopup",
        "a message",
        `Give it first, as in 'showPopup "Task completed"'.`,
      ),
      parts.span,
    );
}

/**
 * The message of `command` once, without a name as the first argument or as `message:` anywhere among the named ones,
 * each misplaced or repeated one reported in order; `other` checks each other named argument. Whether one was given.
 */
function validateLeadingMessage(
  validator: SemanticValidator,
  command: "askImage" | "showPopup",
  example: string,
  callArguments: readonly CallArgument[],
  other: (argument: NamedArgument) => void,
): boolean {
  let message = false;
  for (const [index, argument] of callArguments.entries()) {
    if (argument.kind === "positionalArgument") {
      if (index > 0 || message)
        validator.report(
          semanticCode.argumentCount,
          leadingArgumentMessage(command, "its message", example),
          argument.span,
        );
      message = true;
      continue;
    }
    if (argument.name.name === "message") {
      if (message)
        validator.report(
          semanticCode.argumentCount,
          leadingArgumentTwiceMessage(command, "message"),
          argument.name.span,
        );
      message = true;
    } else other(argument);
  }
  return message;
}

/**
 * `openUrl` takes one web address without a name, first, and the optional `buttonText:` and `alwaysButton:` (V30
 * §33); `exportText` one text, and the optional `title:` and `fileName:` (V30 §31). `named` is the name a script may
 * wrongly give that argument: where the positional one is missing or misplaced, only that error is reported for it.
 */
const LEADING_ARGUMENT = {
  openUrlStatement: {
    command: "openUrl",
    argument: "one web address",
    example: 'openUrl("https://example.com", buttonText: "Open the page")',
    options: OPEN_URL_OPTIONS,
    named: "url",
  },
  exportTextStatement: {
    command: "exportText",
    argument: "one text",
    example: 'exportText("Day 1: done", title: "Your report")',
    options: EXPORT_TEXT_OPTIONS,
    named: "text",
  },
} as const;

/** The arguments of `openUrl` or `exportText` (`LEADING_ARGUMENT`). A repeated name is reported with the others. */
export function validateLeadingArgument(
  validator: SemanticValidator,
  statement: OpenUrlStatement | ExportTextStatement,
): void {
  const { command, argument: expected, example, options, named } = LEADING_ARGUMENT[statement.kind];
  validateDistinctNamedArguments(validator, statement);
  const positional = statement.arguments.filter(
    (argument) => argument.kind === "positionalArgument",
  );
  const given = positional.length === 1 && statement.arguments[0]?.kind === "positionalArgument";
  if (!given)
    validator.report(
      semanticCode.argumentCount,
      leadingArgumentMessage(command, expected, example),
      statement.span,
    );
  for (const argument of statement.arguments)
    if (
      argument.kind === "namedArgument" &&
      !options.includes(argument.name.name) &&
      (given || argument.name.name !== named)
    )
      validator.report(
        semanticCode.unknownNamedArgument,
        unknownNamedArgumentMessage(command, argument.name.name, options),
        argument.name.span,
      );
}

/** `importText` takes only its `title:` and `prefill:`, by name (V30 §31). A repeated name is reported with the others. */
export function validateImportTextArguments(
  validator: SemanticValidator,
  expression: ImportTextExpression,
): void {
  validateDistinctNamedArguments(validator, expression);
  for (const argument of expression.arguments)
    if (argument.kind === "positionalArgument")
      validator.report(
        semanticCode.argumentCount,
        `importText() takes its options by name, as in 'importText(title: "Paste your saved notes")'.`,
        argument.span,
      );
    else if (!IMPORT_TEXT_OPTIONS.includes(argument.name.name))
      validator.report(
        semanticCode.unknownNamedArgument,
        unknownNamedArgumentMessage("importText", argument.name.name, IMPORT_TEXT_OPTIONS),
        argument.name.span,
      );
}

/** Reports a parameter name given twice in a call whose parameters only the callee knows. */
export function validateDistinctNamedArguments(
  validator: SemanticValidator,
  expression: Pick<Extract<Expression, { kind: "callExpression" }>, "arguments">,
): void {
  const names = new Set<string>();
  for (const argument of expression.arguments) {
    if (argument.kind !== "namedArgument") continue;
    if (names.has(argument.name.name))
      validator.report(
        semanticCode.duplicateNamedArgument,
        `Argument '${argument.name.name}' is given twice. Remove one of them.`,
        argument.name.span,
      );
    names.add(argument.name.name);
  }
}
