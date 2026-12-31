import type { CallExpression, Expression, Identifier, InteractionExpression } from "./ast.js";
import { conversionWaitsForFiles, isConversion } from "./conversions.js";
import { namedAskArguments } from "./expression-children.js";

/**
 * Whether an expression is the accepted `takePhoto()` call. It looks like an ordinary call, but it waits for the
 * Playroom and therefore lowers to a capture instruction rather than a synchronous builtin call.
 */
export function isTakePhotoCall(expression: Expression): boolean {
  return (
    expression.kind === "callExpression" &&
    expression.callee.kind === "identifier" &&
    expression.callee.name === "takePhoto"
  );
}

type AskImageCall = CallExpression & {
  readonly callee: Identifier & { readonly name: "askImage" };
};

/**
 * Whether an expression is the accepted `askImage(...)` call (V30 §20). Like `takePhoto()` it looks like an ordinary
 * call, but it waits for the player's image and therefore lowers to an interaction.
 */
export function isAskImageCall(expression: Expression): expression is AskImageCall {
  return (
    expression.kind === "callExpression" &&
    expression.callee.kind === "identifier" &&
    expression.callee.name === "askImage"
  );
}

/** Whether an expression is an ask, `askImage(...)` among them (V30 §20). */
export function isAsk(expression: Expression): expression is InteractionExpression | AskImageCall {
  return expression.kind === "interactionExpression" || isAskImageCall(expression);
}

/**
 * The question of an ask that `isAsk` tells, as `message`, and what the tree keeps as its named arguments; an ask's
 * `hint` or `prefill` that has a field of its own is not among them.
 */
export function askArguments(
  ask: InteractionExpression | CallExpression,
): readonly { readonly name: string; readonly value: Expression }[] {
  if (ask.kind === "interactionExpression") return namedAskArguments(ask);
  return ask.arguments.map((argument) => ({
    name: argument.kind === "namedArgument" ? argument.name.name : "message",
    value: argument.value,
  }));
}

/**
 * Whether an expression is a call that may use the Playroom's file store (V30 §13 and §33): `fileFromBase64(...)`,
 * `fileToBase64(...)`, `hashFile(...)`, or a conversion that takes `files:` without a literal `files: false`. Like
 * `takePhoto()` it may wait for the Playroom, so it lowers to a file store instruction.
 */
export function isFileStoreCall(expression: Expression): boolean {
  if (expression.kind !== "callExpression" || expression.callee.kind !== "identifier") return false;
  const name = expression.callee.name;
  if (name === "fileFromBase64" || name === "fileToBase64" || name === "hashFile") return true;
  if (!isConversion(name)) return false;
  // Only a plain `false`, which plan validation recognizes as a literal; any other `files:` is read when it runs.
  return conversionWaitsForFiles(
    name,
    expression.arguments.some(
      (argument) =>
        argument.kind === "namedArgument" &&
        argument.name.name === "files" &&
        argument.value.kind === "booleanLiteral" &&
        !argument.value.value,
    ),
  );
}

/** The calls that lock and open text and stored files (V30 §13), which `lock` instructions run. */
export const LOCK_CALLS: ReadonlySet<string> = new Set([
  "encryptText",
  "encryptFile",
  "decryptText",
  "decryptFile",
]);

/**
 * Whether an expression is `encryptText(...)`, `encryptFile(...)`, `decryptText(...)`, or `decryptFile(...)` (V30 §13).
 * Like `takePhoto()` it waits for the Playroom, which may ask the player first, so it lowers to a lock instruction.
 */
export function isLockCall(expression: Expression): boolean {
  return (
    expression.kind === "callExpression" &&
    expression.callee.kind === "identifier" &&
    LOCK_CALLS.has(expression.callee.name)
  );
}

/**
 * The `askPassword(...)` written directly as the `password:` of a lock call, also in parentheses, or `null` (V30 §13). It
 * asks in the Playroom's own password field, so the typed text is the password and never becomes a script value.
 */
export function directPasswordField(expression: Expression): InteractionExpression | null {
  let node = expression;
  while (node.kind === "parenthesizedExpression") node = node.expression;
  return node.kind === "interactionExpression" && node.interactionKind === "password" ? node : null;
}
