import type { Expression } from "../ast.js";
import { unwrap } from "../expression-children.js";

/**
 * The texts around the `${...}` of a string literal, looking through parentheses: `["rooms/", ".tease"]` for
 * `"rooms/${room}.tease"`. `undefined` for any other expression.
 */
export function interpolatedTexts(expression: Expression): string[] | undefined {
  const literal = unwrap(expression);
  if (literal.kind !== "stringLiteral") return undefined;
  const texts = [""];
  for (const part of literal.parts) {
    if (part.kind === "stringText") texts[texts.length - 1] += part.value;
    else texts.push("");
  }
  return texts;
}
