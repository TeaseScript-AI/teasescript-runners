import { parseChild, type ParseTask } from "../parse-continuation.js";
import type {
  DeleteStatement,
  Expression,
  KeyLastingId,
  LoadExpression,
  SaveStatement,
  StringText,
} from "../ast.js";
import { startsCallForm } from "../language-facts.js";
import { isLastingId, MARKED_ID_LENGTH } from "../lasting-id.js";
import { createSourcePosition, createSourceSpan, type SourceSpan } from "../source.js";
import { TokenKind } from "../token.js";
import type { Parser } from "./statement-parser.js";
import { parserDiagnosticCode } from "./diagnostic-codes.js";
import { copySpan, spanFrom } from "./tokens.js";

export type StorageDelimiter = "as" | "default";

export const NO_STORAGE_DELIMITERS: ReadonlySet<StorageDelimiter> = new Set();

const SAVE_VALUE_DELIMITERS: ReadonlySet<StorageDelimiter> = new Set(["as"]);

export function parseSaveStatement(parser: Parser): SaveStatement | null {
  const command = parser.advance();
  let mark = parser.mark();
  const value = parser.parseStorageOperand(SAVE_VALUE_DELIMITERS);
  if (value === null) {
    parser.reportMissing(
      mark,
      parserDiagnosticCode.expectedExpression,
      "Expected a value to save after 'save'.",
    );
    parser.synchronizeStatement(true);
    return null;
  }
  if (!parser.match(TokenKind.KeywordAs)) {
    parser.reportPartEnd(
      parserDiagnosticCode.expectedStorageKey,
      "Expected 'as' and a storage key, such as 'save score as \"player.score\"'.",
    );
    // A text without its closing quote may have taken the 'as' behind it.
    if (parser.previous().kind === TokenKind.StringEnd && parser.previous().lexeme === "")
      parser.shared.followUps.add(parser.diagnostics.at(-1)!);
    parser.synchronizeStatement(true);
    return null;
  }
  const key = parseStorageKey(parser, "as");
  if (key === null) return null;
  return Object.freeze({
    kind: "saveStatement",
    value,
    key,
    span: spanFrom(command.span, key.span),
  });
}

export function parseDeleteStatement(parser: Parser): DeleteStatement | null {
  const command = parser.advance();
  const key = parseStorageKey(parser, "delete");
  if (key === null) return null;
  return Object.freeze({ kind: "deleteStatement", key, span: spanFrom(command.span, key.span) });
}

/** The storage key after `as` in a save or after `delete`, or `null` once reported. */
function parseStorageKey(parser: Parser, after: "as" | "delete"): Expression | null {
  const mark = parser.mark();
  const key = parser.parseStorageOperand(NO_STORAGE_DELIMITERS);
  if (key !== null) return withKeyIds(key);
  parser.reportMissing(
    mark,
    parserDiagnosticCode.expectedStorageKey,
    `Expected a storage key after '${after}'.`,
  );
  parser.synchronizeStatement(true);
  return null;
}

/**
 * `load(<key>[, default: <value>])`, or the compact `load <key>[, default: <value>]`, whose operands are full
 * expressions, so `(load "k") == null` needs parentheses. Like the prefill of an ask, the compact `, default:` binds to
 * the nearest `load` before it. The default is evaluated only when the key holds no value that fits the load's type.
 */
export function* parseLoadExpression(parser: Parser): ParseTask<LoadExpression | null> {
  const command = parser.advance();
  // Whitespace does not matter: `load ("k")` is the bounded form too, so its `)` ends the load.
  if (startsCallForm(command, parser.peek())) {
    const call = yield* parseChild(
      parser.withinDelimiters(parser.finishCall(parser.identifier(command), parser.advance())),
    );
    const parts = parser.boundedArguments(
      command,
      call,
      ["default"],
      parserDiagnosticCode.invalidLoadForm,
    );
    if (parts === null) return null;
    if (parts.value === null) {
      // An unnamed key that failed reported its own error.
      if (call.argumentStyle === "none" || call.argumentStyle === "named") {
        parser.reportSpan(
          parserDiagnosticCode.expectedStorageKey,
          "Expected a storage key in 'load(...)', such as 'load(\"name\", default: \"\")'.",
          call.span,
        );
      }
      return null;
    }
    return Object.freeze({
      kind: "loadExpression",
      key: withKeyIds(parts.value),
      defaultValue: parts.options.get("default") ?? null,
      span: copySpan(call.span),
    });
  }
  // The key ends at a bare `default`, the earlier fallback form, so that the message below names the fix.
  const enclosing = parser.storageDelimiters;
  parser.storageDelimiters = new Set([...enclosing, "default"]);
  const mark = parser.mark();
  const key = yield* parseChild(parser.parseOr());
  parser.storageDelimiters = enclosing;
  if (key === null) {
    parser.reportMissing(
      mark,
      parserDiagnosticCode.expectedStorageKey,
      "Expected a storage key after 'load'.",
    );
    return null;
  }
  let defaultOffset = parser.offsetAfterComma();
  if (defaultOffset === null && parser.checkIdentifier("default")) {
    // The removed V30 form `load "k" default v`, or a missing comma before `default:`.
    parser.reportToken(
      parserDiagnosticCode.expectedDelimiter,
      "Write a fallback for load as 'load key, default: value', with a comma and a colon.",
      parser.peek(),
    );
    // Recover with the fallback as written, so the rest of the statement parses normally.
    defaultOffset = parser.peek(1).kind === TokenKind.Colon ? 0 : -1;
  }
  let defaultValue: Expression | null = null;
  if (defaultOffset === -1) {
    parser.advance();
    defaultValue = yield* parseChild(parser.parseOr());
  } else if (defaultOffset !== null && parser.atNamedDefault(defaultOffset)) {
    for (let skipped = 0; skipped < defaultOffset + 2; skipped += 1) parser.advance();
    const mark = parser.mark();
    defaultValue = yield* parseChild(parser.parseColonValueTask(false));
    if (defaultValue === null) {
      parser.reportMissing(
        mark,
        parserDiagnosticCode.expectedExpression,
        "Expected a fallback value after 'default:'.",
      );
      if (parser.previous().kind === TokenKind.Newline && parser.atStatementStart())
        parser.recoveredAtStatementBoundary = true;
    }
  }
  return Object.freeze({
    kind: "loadExpression",
    key: withKeyIds(key),
    defaultValue,
    span: spanFrom(command.span, (defaultValue ?? key).span),
  });
}

/**
 * `key` with the lasting IDs of its text apart (`StringLiteral.keyIds`), so that everything else reads the text that the
 * engine looks up, `points` for `"points~k3x9m"`. A `~` before other signs is a sign of the key, and one in a key that
 * is worked out, as in `"points" + suffix`, is only seen when the script runs.
 */
function withKeyIds(key: Expression): Expression {
  if (key.kind === "parenthesizedExpression") {
    const expression = withKeyIds(key.expression);
    return expression === key.expression ? key : Object.freeze({ ...key, expression });
  }
  if (key.kind !== "stringLiteral") return key;
  const whole = key.parts.every((part) => part.kind === "stringText");
  const keyIds: KeyLastingId[] = [];
  const parts = key.parts.map((part, index) => {
    if (part.kind !== "stringText") return part;
    const found = lastingIdsIn(part.value);
    if (found.length === 0) return part;
    const spans = lastingIdsIn(part.raw).map((at) => idSpan(part, at));
    let value = "";
    let end = 0;
    found.forEach((at, nth) => {
      value += part.value.slice(end, at);
      end = at + MARKED_ID_LENGTH;
      keyIds.push(
        Object.freeze({
          id: part.value.slice(at + 1, end),
          place:
            index > 0
              ? "behindValue"
              : value === ""
                ? "noName"
                : keyIds.some(({ place }) => place === "own")
                  ? "second"
                  : whole && found.length === 1 && end < part.value.length
                    ? "notLast"
                    : "own",
          span: spans[nth]!,
        }),
      );
    });
    return Object.freeze({ ...part, value: value + part.value.slice(end) });
  });
  return keyIds.length === 0
    ? key
    : Object.freeze({ ...key, parts: Object.freeze(parts), keyIds: Object.freeze(keyIds) });
}

/** Where each lasting ID in `text` starts, at its `~`. None where the word goes on behind the five signs. */
function lastingIdsIn(text: string): readonly number[] {
  const found: number[] = [];
  for (let at = text.indexOf("~"); at !== -1; at = text.indexOf("~", at + 1))
    if (
      isLastingId(text.slice(at + 1, at + MARKED_ID_LENGTH)) &&
      !/^[\p{L}\p{N}_]/u.test(text.slice(at + MARKED_ID_LENGTH, at + MARKED_ID_LENGTH + 2))
    )
      found.push(at);
  return found;
}

/** The span of the lasting ID that starts at `at` in `raw`, the source of a text. */
function idSpan({ raw, span: { start } }: StringText, at: number): SourceSpan {
  const lines = raw.slice(0, at).split("\n");
  const column = lines.at(-1)!.length + (lines.length === 1 ? start.column : 0);
  const position = (offset: number) =>
    createSourcePosition(
      start.offset + at + offset,
      start.line + lines.length - 1,
      column + offset,
    );
  return createSourceSpan(position(0), position(MARKED_ID_LENGTH));
}
