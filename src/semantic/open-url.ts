import type { CallArgument, Expression } from "../ast.js";
import { unwrap } from "../expression-children.js";
import { parseMessageMarkup } from "../message-markup.js";
import { quotedText } from "../runtime/values/value-text.js";
import { canonicalWebUrl } from "../web-url.js";

/** What a call of `openUrl` in a project that has no such function says: the link to write instead (ADR 0034). */
export function openUrlMessage(callArguments: readonly CallArgument[]): string {
  const argument = callArguments.find(({ kind }) => kind === "positionalArgument");
  const address = argument === undefined ? null : writtenAddress(argument.value);
  const target = address === null || address === HOLDS_VALUE ? null : linkTarget(address);
  return (
    "TeaseScript writes a website as a link in a message instead of 'openUrl'. " +
    `Write 'say "[Open link](${target ?? "https://example.com"})"'` +
    (address === HOLDS_VALUE
      ? " with your own address. A value goes in the address as '${name}'. In that value, percent-encode what a " +
        "link cannot hold, for example a '(' or ')' without its pair as '%28' or '%29'."
      : ".")
  );
}

const HOLDS_VALUE = Symbol("an address that the script works out");

/** The text of an address written whole: a string or a join of strings; `null` for what gives no text, as a number. */
function writtenAddress(address: Expression): string | typeof HOLDS_VALUE | null {
  let text = "";
  let holdsValue = false;
  const pending = [address];
  while (pending.length > 0) {
    const value = unwrap(pending.pop()!);
    if (value.kind === "binaryExpression" && value.operator === "+")
      pending.push(value.right, value.left);
    else if (value.kind === "stringLiteral")
      for (const part of value.parts)
        if (part.kind === "stringText") text += part.value;
        else holdsValue = true;
    else if (
      VALUES.has(value.kind) ||
      (value.kind === "binaryExpression" && value.operator === "otherwise")
    )
      holdsValue = true;
    else return null;
  }
  return holdsValue ? HOLDS_VALUE : text;
}

/** The expressions beside a string and a join that can give a text. */
const VALUES: ReadonlySet<Expression["kind"]> = new Set([
  "identifier",
  "propertyAccessExpression",
  "indexExpression",
  "callExpression",
  "interactionExpression",
  "loadExpression",
  "importTextExpression",
]);

/** The target, as a string's source, of a link that opens `address`; `null` where that is no website's. */
function linkTarget(address: string): string | null {
  const canonical = canonicalWebUrl(address);
  if (canonical === null) return null;
  const target = [address, encoded(canonical)].find((written) => opens(written, canonical));
  return target === undefined ? null : quotedText(target).slice(1, -1);
}

/** Whether a message shows a link to `canonical`, and nothing more, for `written` as the link's target. */
function opens(written: string, canonical: string): boolean {
  const { blocks, visibleText } = parseMessageMarkup(`[Open link](${written})`);
  const span = blocks[0]?.kind === "paragraph" ? blocks[0].lines[0]?.spans[0] : undefined;
  return (
    visibleText === "Open link" &&
    span?.kind === "link" &&
    encoded(span.target) === encoded(canonical)
  );
}

/** `address`, a canonical one, with the characters percent-encoded that a link's target cannot always hold. */
function encoded(address: string): string {
  return address.replace(
    /[()\\]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
