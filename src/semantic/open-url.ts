import type { CallArgument, Expression } from "../ast.js";
import { unwrap } from "../expression-children.js";
import { parseMessageMarkup } from "../message-markup.js";
import { quotedText } from "../runtime/values/value-text.js";
import { canonicalWebUrl } from "../web-url.js";

/** What a call of `openUrl` in a project that has no such function says: the link to write instead (ADR 0034). */
export function openUrlMessage(callArguments: readonly CallArgument[]): string {
  const argument = callArguments.find(({ kind }) => kind === "positionalArgument");
  return (
    "TeaseScript writes a website as a link in a message instead of 'openUrl'. " +
    linkAdvice(argument === undefined ? null : writtenAddress(argument.value))
  );
}

/** The line to write for `address`: with it where a link keeps it exactly, else with an example. */
function linkAdvice(address: ReturnType<typeof writtenAddress>): string {
  const encode =
    "percent-encode what a link cannot hold, for example a '(' or ')' without its pair as '%28' or '%29'.";
  if (address === HOLDS_VALUE)
    return `${lineTo(EXAMPLE)} with your own address. A value goes in the address as '\${name}'. In that value, ${encode}`;
  const canonical = address === null ? null : canonicalWebUrl(address);
  if (address === null || canonical === null) return `${lineTo(EXAMPLE)}.`;
  const target = [address, canonical].find((written) => opens(written, canonical));
  return target === undefined
    ? `${lineTo(EXAMPLE)} with your own address. In it, ${encode}`
    : `${lineTo(target)}.`;
}

const EXAMPLE = "https://example.com";

const lineTo = (target: string) => `Write 'say "[Open link](${quotedText(target).slice(1, -1)})"'`;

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

/** Whether a message shows a link to exactly `canonical`, and nothing more, for `written` as the link's target. */
function opens(written: string, canonical: string): boolean {
  const { blocks, visibleText } = parseMessageMarkup(`[Open link](${written})`);
  const span = blocks[0]?.kind === "paragraph" ? blocks[0].lines[0]?.spans[0] : undefined;
  return visibleText === "Open link" && span?.kind === "link" && span.target === canonical;
}
