import type { Expression, Program, TagListOption, TagQueryExpression } from "../ast.js";
import { type DeadCode, parkedWhereDead } from "../authored-presentation.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { unwrap } from "../expression-children.js";
import { tagSites } from "../project-globals.js";
import { knownVisibleText } from "../static-evaluation.js";
import { notATagNameMessage } from "../tag-query.js";
import { mayBeTagName, notATagReason, readTagName, readTagText, tagNameText } from "../tags.js";
import {
  elementsOf,
  type WrittenValue,
} from "../type-inference/core/check-result/argument-values.js";
import { writtenValues } from "../type-inference/core/check-result/check-result.js";

/**
 * The errors of what a list of a tag query's `all:`, `none:` or `any:` shows to be no tag name (V30 §41), each a warning in
 * code that cannot run (ADR 0021 rule 1.11).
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
    for (const step of query.steps) {
      if (step.kind !== "tagList") continue;
      const elements = elementsOf(step.value, written) ?? [];
      // (the plain case, where the advice for a number is the whole solution)
      const plain = query.steps.length === 1 && (step.option !== "any" || elements.length === 1);
      for (const { value, at } of elements) {
        const message =
          typeof value === "string"
            ? textProblem(value, query.select, step.option, plain)
            : value === undefined
              ? partsProblem(at, source, query.select, step.option, written)
              : null;
        if (message === null) continue;
        errors.push(createDiagnostic(DiagnosticSeverity.Error, "TST001", message, unwrap(at).span));
        // (the values of a list that is not written out share its place: the play stops at the first)
        if (at === step.value) break;
      }
    }
  }
  return parkedWhereDead(program, errors, dead);
}

function textProblem(
  text: string,
  select: TagQueryExpression["select"],
  option: TagListOption,
  plain: boolean,
): string | null {
  if (readTagName(text) !== null) return null;
  const tag = readTagText(text);
  if (tag === null) return notATagReason(text, notATagNameMessage(text));
  if (!plain) return numberMessage(select, option);
  const number = text.slice(text.indexOf(":") + 1).trim();
  const place = select === "list" ? "where:" : "tagged";
  return `Take '${text}' out of the list, and compare its number with ${place} ${option === "none" ? "not " : ""}"${tagNameText(tag)}" == ${number}.`;
}

/** The problem of a text that is not known, by the parts of it that are. */
function partsProblem(
  element: Expression,
  source: string,
  select: TagQueryExpression["select"],
  option: TagListOption,
  written: WrittenValue,
): string | null {
  const parts = textParts(element, written);
  if (mayBeTagName(parts)) return null;
  if (parts.some((part) => part?.includes(":"))) return numberMessage(select, option);
  const node = unwrap(element);
  const quotes = node.kind === "stringLiteral" && node.form === "singleLine" ? 1 : 0;
  const { span } = node;
  return notATagNameMessage(source.slice(span.start.offset + quotes, span.end.offset - quotes));
}

/** The parts of a text with `${...}` or `+`, each `undefined` where it is not known. */
function textParts(expression: Expression, written: WrittenValue): readonly (string | undefined)[] {
  const parts: (string | undefined)[] = [];
  const pending = [expression];
  while (pending.length > 0) {
    const node = unwrap(pending.pop()!);
    if (node.kind === "binaryExpression" && node.operator === "+")
      pending.push(node.right, node.left);
    else if (node.kind === "stringLiteral")
      for (const part of node.parts)
        parts.push(
          part.kind === "stringText" ? part.value : knownVisibleText(written(part.expression)),
        );
    else {
      // (a number here is of a sum, which the type check refuses)
      const value = written(node);
      parts.push(typeof value === "string" ? value : undefined);
    }
  }
  return parts;
}

/** How a query compares a number, with an example of its own, as the creator's query has more than this to join. */
function numberMessage(select: TagQueryExpression["select"], option: TagListOption): string {
  const [where, place] =
    select === "list" ? ["in 'where:'", "where:"] : ["right behind 'tagged'", "tagged"];
  const [joined, example] = {
    all: ["", '"rating" == 4'],
    none: ["", 'not "rating" == 4'],
    any: [", with 'or' between all the alternatives", '"beach" or "rating" == 4'],
  }[option];
  return `A tag in a list has no number. Compare a number ${where} instead${joined}, for example ${place} ${example}.`;
}
