import type { Expression, Program, StringPart, TagQueryExpression } from "../ast.js";
import { type DeadCode, parkedWhereDead } from "../authored-presentation.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { unwrap } from "../expression-children.js";
import { LASTING_ID_FORM } from "../lasting-id.js";
import { tagSites } from "../project-globals.js";
import type { SourceSpan } from "../source.js";
import { knownVisibleText } from "../static-evaluation.js";
import { notATagNameMessage } from "../tag-query.js";
import {
  completedTagName,
  readTagName,
  readTagText,
  tagNumberIn,
  wrongIdIn,
  wrongNameIn,
} from "../tags.js";
import {
  elementsOf,
  type WrittenValue,
} from "../type-inference/core/check-result/argument-values.js";
import { writtenValues } from "../type-inference/core/check-result/check-result.js";
import { type ListedTag, numberAdvice, type ReadTagList } from "./listed-number-advice.js";

/**
 * The errors of what the lists of the tag queries in `program` show to be no tag name (V30 §41), each a warning in code
 * that cannot run (ADR 0021 rule 1.11).
 */
export function listedTagNameErrors(
  program: Program,
  source: string,
  dead: DeadCode,
): readonly Diagnostic[] {
  const written = writtenValues();
  const errors: Diagnostic[] = [];
  for (const query of tagSites(program)) {
    if (query.kind !== "tagQueryExpression") continue;
    const lists = query.steps.flatMap((step) =>
      step.kind === "tagList"
        ? [{ option: step.option, list: step.value, tags: listedTags(step.value, source, written) }]
        : [],
    );
    for (const error of queryErrors(query, lists)) errors.push(error);
  }
  return parkedWhereDead(program, errors, dead);
}

function queryErrors(
  query: TagQueryExpression,
  lists: readonly ReadTagList[],
): readonly Diagnostic[] {
  const advice = numberAdvice(query, lists);
  return lists.flatMap(({ option, tags }) => {
    const errors: Diagnostic[] = [];
    let before: SourceSpan | undefined;
    for (const tag of tags) {
      if (tag.kind !== "wrong" && tag.kind !== "number") continue;
      const { span } = unwrap(tag.at);
      // (the values of a collection that is not written out share its place: the play stops at the first)
      if (span === before) continue;
      before = span;
      const message = errorText(tag, advice(option));
      errors.push(createDiagnostic(DiagnosticSeverity.Error, "TST001", message, span));
    }
    return errors;
  });
}

/** What the error on `tag` says, `rule` being where a number goes. */
function errorText(tag: Extract<ListedTag, { kind: "wrong" | "number" }>, rule: string): string {
  if (tag.kind === "wrong") return tag.hasNumber ? `${tag.message} ${rule}` : tag.message;
  return tag.tag === null
    ? `If a number stands behind the ':', it has to be compared. ${rule}`
    : rule;
}

/** The elements of the lists and sets written in `list` and on both sides of its `+`, in their order. */
function listedTags(list: Expression, source: string, written: WrittenValue): readonly ListedTag[] {
  const tags: ListedTag[] = [];
  const pending = [list];
  while (pending.length > 0) {
    const node = unwrap(pending.pop()!);
    if (node.kind === "binaryExpression" && node.operator === "+") {
      pending.push(node.right, node.left);
      continue;
    }
    for (const { value, at } of elementsOf(node, written) ?? [])
      if (typeof value === "string") tags.push(knownTag(value, at));
      else if (value === undefined) tags.push(partlyKnownTag(at, source, written));
      else tags.push({ kind: "open", at });
  }
  return tags;
}

function knownTag(text: string, at: Expression): ListedTag {
  const tag = readTagText(text);
  if (tag === null) {
    const hasNumber = tagNumberIn(text) !== null;
    const message = spellingMessage(wrongNameIn(text) ?? text, text);
    return { kind: "wrong", message, hasNumber, at };
  }
  return { kind: tag.value === null ? "name" : "number", tag, at };
}

/** Judges a text by its known parts, each other part being any text, and shows it as it is written. */
function partlyKnownTag(at: Expression, source: string, written: WrittenValue): ListedTag {
  const parts = textParts(at, written);
  const completed = completedTagName(parts);
  if (readTagName(completed) !== null) return { kind: "open", at };
  if (parts.some((part) => part?.includes(":"))) return { kind: "number", tag: null, at };
  const node = unwrap(at);
  const quotes = node.kind === "stringLiteral" && node.form === "singleLine" ? 1 : 0;
  const text = source.slice(node.span.start.offset + quotes, node.span.end.offset - quotes);
  return { kind: "wrong", message: spellingMessage(text, completed), hasNumber: false, at };
}

/** What is wrong with the spelling of `shown`, by the `text` that it is or that its known parts make. */
function spellingMessage(shown: string, text: string): string {
  return wrongIdIn(text) === undefined
    ? notATagNameMessage(shown)
    : `'${shown}' is not a tag name. ${LASTING_ID_FORM} A name with an ID looks like 'night~q4r8s'.`;
}

/**
 * The parts of a text in order, through `${…}` and `+`, each `null` where it is not known. Of a `+` that is not known only
 * the texts count: `${0.5 + n}` may show `1`.
 */
function textParts(expression: Expression, written: WrittenValue): readonly (string | null)[] {
  const parts: (string | null)[] = [];
  const pending: (Expression | StringPart)[] = [expression];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (next.kind === "stringText") parts.push(next.value);
    else if (next.kind === "stringInterpolation") {
      const shown = knownVisibleText(written(next.expression));
      if (shown === undefined) pending.push(next.expression);
      else parts.push(shown);
    } else {
      const node = unwrap(next);
      const value = written(node);
      if (typeof value === "string") parts.push(value);
      else if (node.kind === "stringLiteral")
        for (const part of node.parts.toReversed()) pending.push(part);
      else if (node.kind === "binaryExpression" && node.operator === "+")
        pending.push(node.right, node.left);
      else parts.push(null);
    }
  }
  return parts;
}
