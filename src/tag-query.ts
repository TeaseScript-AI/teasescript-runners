import type {
  Expression,
  StringLiteral,
  TagComparisonOperator,
  TagListOption,
  TagQueryExpression,
  TagQueryStep,
} from "./ast.js";
import { staticText, unwrap } from "./expression-children.js";
import { tagIdFormMessage } from "./lasting-id.js";
import { isList, isSet } from "./values/value-predicates.js";
import type { SourceSpan } from "./source.js";
import type { KnownValue } from "./static-evaluation.js";
import {
  type NamedTag,
  readTagName,
  readTagText,
  type Tag,
  tagNameText,
  TagLookup,
  tagNumberIn,
  wrongIdIn,
  wrongNameIn,
  writtenTagName,
  type WrittenTag,
} from "./tags.js";

const TAG_LIST_OPTIONS: readonly string[] = ["all", "none", "any"];
const COMPARISON_OPERATORS: readonly string[] = ["==", "!=", "<", "<=", ">", ">="];

/**
 * What a tag query gives of each catalog (V30 §41): an image's path or a photo's reference, or a `script` reference to
 * a file's top; a pick gives one, `findImages` and `findScripts` a list of them.
 */
export const TAG_QUERY_MATCHES = {
  images: "string",
  scripts: "script",
} as const satisfies Readonly<Record<TagQueryExpression["catalog"], string>>;

/** A tag query by its catalog and what it selects, as the type checker's graph names it. */
export type TagQueryName = `${TagQueryExpression["catalog"]}.${TagQueryExpression["select"]}`;

export function isTagListOption(name: string): name is TagListOption {
  return TAG_LIST_OPTIONS.includes(name);
}

function isTagComparisonOperator(operator: string): operator is TagComparisonOperator {
  return COMPARISON_OPERATORS.includes(operator);
}

const QUERY_FORM =
  'Inside a tag query, write tags in quotes and combine them with and, or, not, and comparisons such as "punishment" > 3.';

/**
 * What a query that is one bare name may mean besides a tag. Beside another test, `all:` could match something else, or
 * read the variable after that test instead of before it.
 */
const NAME_FROM_VARIABLE =
  " For a tag name in a variable, use the option 'all:', as in 'showImage tagged all: [place]' or 'findImages(all: [place])'. The option 'all:' asks for every tag in the list, and 'any:' for at least one, but an empty list leaves nothing out. A variable that already holds a list of tag names stands there without brackets.";

function bareNameMessage(whole: boolean): string {
  return `Write a tag name in quotes, as in "bedroom".${whole ? NAME_FROM_VARIABLE : " The value of a variable cannot be a tag name here."}`;
}

/**
 * Converts a parsed predicate such as `("bedroom" or "bathroom") and "punishment" > minimum` to postfix steps. A quoted
 * name tests a tag; a quoted name before a comparison reads the tag's number, compared with an ordinary expression.
 * Returns `null` after reporting the first part that is not a tag predicate, or at a quoted name that is `recovered`
 * from an error already reported. `whole` says that the query has no other predicate and no option.
 */
export function tagPredicateSteps(
  expression: Expression,
  whole: boolean,
  report: (message: string, span: SourceSpan) => void,
  recovered: (literal: StringLiteral) => boolean,
): TagQueryStep[] | null {
  const steps: TagQueryStep[] = [];
  // An explicit stack instead of recursion, because predicates may nest as deeply as the parser allows.
  const pending: { readonly node: Expression; readonly combine: boolean }[] = [
    { node: expression, combine: false },
  ];
  while (pending.length > 0) {
    const { node, combine } = pending.pop()!;
    if (node.kind === "parenthesizedExpression") {
      pending.push({ node: node.expression, combine: false });
    } else if (
      (node.kind === "binaryExpression" && (node.operator === "and" || node.operator === "or")) ||
      (node.kind === "unaryExpression" && node.operator === "not")
    ) {
      if (combine) {
        steps.push({ kind: node.kind === "unaryExpression" ? "not" : node.operator });
        continue;
      }
      pending.push({ node, combine: true });
      if (node.kind === "unaryExpression") {
        pending.push({ node: node.operand, combine: false });
      } else {
        pending.push({ node: node.right, combine: false }, { node: node.left, combine: false });
      }
    } else if (node.kind === "stringLiteral") {
      const tag = queryTagName(node, false, report, recovered);
      if (tag === null) return null;
      steps.push({ kind: "tag", ...tag, span: node.span });
    } else if (node.kind === "binaryExpression" && isTagComparisonOperator(node.operator)) {
      const tag = unwrap(node.left);
      if (tag.kind !== "stringLiteral") {
        report(
          tag.kind === "identifier"
            ? bareNameMessage(false)
            : 'Write the quoted tag name before the comparison, such as "punishment" > 3.',
          tag.span,
        );
        return null;
      }
      const named = queryTagName(tag, true, report, recovered);
      if (named === null) return null;
      steps.push({
        kind: "tagCompare",
        ...named,
        nameSpan: tag.span,
        operator: node.operator,
        bound: node.right,
        span: node.span,
      });
    } else {
      report(
        node.kind === "identifier"
          ? bareNameMessage(whole && node === unwrap(expression))
          : QUERY_FORM,
        node.span,
      );
      return null;
    }
  }
  return steps;
}

/**
 * The tag that a query names, its ID as it is written: the name pass reports a wrong one. `isCompared` says that a
 * comparison stands behind it.
 */
function queryTagName(
  literal: StringLiteral,
  isCompared: boolean,
  report: (message: string, span: SourceSpan) => void,
  recovered: (literal: StringLiteral) => boolean,
): NamedTag | null {
  // The literal already reported an error inside an interpolation.
  if (recovered(literal)) return null;
  const text = literal.form === "singleLine" ? staticText(literal) : undefined;
  if (text === undefined) {
    report(
      `Only a fixed tag name goes in a condition. A number can be worked out, outside the quotes, as in '"speed" == level'. The options all:, none: and any: take computed names, but test only whether the tag is there. To compare the number of a name that changes, write a condition for each name.`,
      literal.span,
    );
    return null;
  }
  if (tagNumberIn(text) !== null) {
    report(quotedNumberMessage(text, isCompared), literal.span);
    return null;
  }
  const tag = text.includes(":") ? null : writtenTagName(text);
  if (tag === null) report(notATagNameMessage(wrongNameIn(text) ?? text), literal.span);
  return tag;
}

/** What a tag with its number in the quotes, as in `"punishment: 4"`, is told in a condition. */
function quotedNumberMessage(text: string, isCompared: boolean): string {
  const tag = readTagText(text);
  // (one with an ID may bring `TST008`, so it gets no line to paste)
  if (!isCompared && tag !== null && tag.lastingId === undefined) {
    const [name, number] = text.split(":").map((part) => part.trim());
    return `Compare the tag's number instead, such as "${name}" == ${number}.`;
  }
  const id = wrongIdIn(text);
  const wrong =
    id !== undefined
      ? [tagIdFormMessage([id])]
      : tag === null
        ? [notATagNameMessage(wrongNameIn(text) ?? text)]
        : [];
  const number = isCompared
    ? `'${text}' has a number in its quotes, and a comparison stands behind it. The number goes outside the quotes. Which comparison did you mean? One is, for example, '"speed" == 2'.`
    : `Write only the name in the quotes, with its ID if it has one, then '==' and the same number, as in '"speed~q4r8s" == 2'.`;
  return [...wrong, number].join(" ");
}

export function notATagNameMessage(text: string): string {
  return `'${text}' is not a tag name: use lowercase letters a–z, digits, and hyphens.`;
}

/** What stands before the condition of a query. */
export function conditionPlace({
  select,
}: Pick<TagQueryExpression, "select">): "where:" | "tagged" {
  return select === "list" ? "where:" : "tagged";
}

/** How the comparisons in place of numbers in a list join, and an example of them. */
const COMPARED_NUMBERS = {
  all: {
    join: "Join several comparisons with 'and'. Tags without a number stay in 'all:'.",
    example: '"rating" == 4 and "speed" == 2',
  },
  none: {
    join: "Put 'not' before each comparison, and join several with 'and'. Tags without a number stay in 'none:'.",
    example: 'not "rating" == 4 and not "speed" == 2',
  },
  any: {
    join: "The condition replaces the whole list: join all its tags with 'or', also those without a number.",
    example: '"beach" or "rating" == 4',
  },
} as const satisfies Record<TagListOption, { readonly join: string; readonly example: string }>;

/** Where the number goes of a text in a list of `query`, which takes names alone (V30 §41), with a general example. */
export function listedNumberRule(
  query: Pick<TagQueryExpression, "select">,
  option: TagListOption,
): string {
  const place = conditionPlace(query);
  const where = place === "where:" ? "in 'where:'" : "right behind 'tagged'";
  const { join, example } = COMPARED_NUMBERS[option];
  return `Only tag names go in '${option}:'. Compare a number in a condition, ${where}: the tag's full name in quotes, with its ID if it has one, then '==' and the same number. ${join} If there is a condition already, put both in parentheses and join them with 'and'. If a name changes, a single fixed comparison cannot stand for it: write a condition for each name. A whole condition is, for example, '${place} ("night" or "dusk") and (${example})'.`;
}

const candidates = new WeakMap<readonly Tag[], TagLookup>();
const NO_TAGS = new TagLookup([]);

/**
 * The tag that an element of a list is written as, up to a number that may be worked out, as in
 * `"punishment~a7k2p: ${level}"`, and whether it has one; `null` for an element that only has a tag as its value.
 */
export function tagInElement(
  element: Expression,
): (WrittenTag & { readonly hasNumber: boolean }) | null {
  const literal = unwrap(element);
  if (literal.kind !== "stringLiteral") return null;
  const [start] = literal.parts;
  const text = start?.kind === "stringText" ? start.value : "";
  const colon = text.indexOf(":");
  const isWorkedOut = literal.parts.length > 1;
  if (colon === -1 && isWorkedOut) return null;
  const tag = writtenTagName(colon === -1 ? text : text.slice(0, colon));
  const hasNumber = isWorkedOut || tagNumberIn(text) !== null;
  return tag && { ...tag, span: literal.span, hasNumber };
}

/**
 * What a query finds a candidate's tags by, for a file, a picture and a photo taken in play alike; made once for each
 * list of tags. `null` has none.
 */
export function candidateTags(tags: readonly Tag[] | null): TagLookup {
  if (tags === null || tags.length === 0) return NO_TAGS;
  let found = candidates.get(tags);
  if (found === undefined) {
    found = new TagLookup(tags);
    candidates.set(tags, found);
  }
  return found;
}

/**
 * Evaluates postfix steps for one candidate. `leaf` gives a tag test, comparison, or tag list as true, false, or
 * `null` when unknown; the result is then unknown only if the known parts do not decide it. Steps must form one
 * complete postfix expression, or be empty, which matches every candidate.
 */
export function evaluateTagSteps<Step extends { readonly kind: string }>(
  steps: readonly Step[],
  leaf: (step: Step) => boolean | null,
): boolean | null {
  const values: (boolean | null)[] = [];
  for (const step of steps) {
    if (step.kind === "not") {
      const value = values.pop()!;
      values.push(value === null ? null : !value);
    } else if (step.kind === "and" || step.kind === "or") {
      const right = values.pop()!;
      const left = values.pop()!;
      const decisive = step.kind === "or";
      values.push(
        left === decisive || right === decisive
          ? decisive
          : left === null || right === null
            ? null
            : !decisive,
      );
    } else {
      values.push(leaf(step));
    }
  }
  return steps.length === 0 ? true : values[0]!;
}

/**
 * Whether a candidate with these tags may match a query's steps by their tag tests and literal tag lists: a computed
 * list counts as possibly true, and so does a comparison without `bound` (ADR 0023); with it, a comparison is decided
 * as in `matchesTags`, by the bound where `bound` knows it. Each list and bound is read once. Two queries with the same
 * `key` and `from:`, both read with `bound` or both without, may match the same candidates.
 */
export function mayMatchTags(
  steps: readonly TagQueryStep[],
  bound?: (step: Extract<TagQueryStep, { kind: "tagCompare" }>) => number | undefined,
): { readonly key: string; readonly mayMatch: (tags: TagLookup) => boolean } {
  const facts: StepFacts = new Map();
  for (const step of steps)
    if (step.kind === "tagList") facts.set(step, literalTagNames(step.value));
    else if (step.kind === "tagCompare") facts.set(step, bound?.(step) ?? null);
  const { key, matches } = tagMatcher(steps, facts, bound !== undefined);
  return { key, mayMatch: (tags) => matches(tags) !== false };
}

/**
 * Whether a candidate with these tags matches a query's steps when the script runs: `true` or `false` where its tag
 * tests and the values `known` gives its bounds and lists decide it, else `null`. A comparison is false for a candidate
 * without a number for its tag, whatever its bound (a bound that is no number fails the query first). Each bound and
 * list is read once. Two queries with the same `key` match the same candidates.
 */
export function matchesTags(
  steps: readonly TagQueryStep[],
  known: (expression: Expression) => KnownValue | undefined,
): { readonly key: string; readonly matches: (tags: TagLookup) => boolean | null } {
  const facts: StepFacts = new Map();
  for (const step of steps)
    if (step.kind === "tagCompare") {
      const bound = known(step.bound);
      facts.set(step, typeof bound === "number" && Number.isFinite(bound) ? bound : null);
    } else if (step.kind === "tagList") facts.set(step, knownTagNames(known(step.value)));
  return tagMatcher(steps, facts, true);
}

/** What the steps read beyond a candidate's tags: each tag list's tags and each comparison's bound, `null` unknown. */
type StepFacts = Map<TagQueryStep, number | readonly NamedTag[] | null>;

/**
 * Whether a candidate with these tags matches the steps, by their `facts`: `true` or `false` where they decide it, else
 * `null`, and every comparison `null` unless `comparisons`; and a `key` that step lists with the same facts share.
 */
function tagMatcher(
  steps: readonly TagQueryStep[],
  facts: StepFacts,
  comparisons: boolean,
): { readonly key: string; readonly matches: (tags: TagLookup) => boolean | null } {
  const key = JSON.stringify(
    steps.map((step) =>
      step.kind === "tag"
        ? [tagNameText(step)]
        : step.kind === "tagCompare"
          ? [tagNameText(step), step.operator, facts.get(step) ?? null]
          : step.kind === "tagList"
            ? [step.option, facts.get(step) ?? null]
            : step.kind,
    ),
  );
  const matches = (tags: TagLookup): boolean | null =>
    evaluateTagSteps(steps, (step) => {
      if (step.kind === "tag") return tags.find(step) !== undefined;
      const fact = facts.get(step);
      if (step.kind === "tagCompare") {
        if (!comparisons) return null;
        const value = tags.find(step)?.value;
        if (value === undefined || value === null) return false;
        return typeof fact === "number" ? compareTagValue(value, step.operator, fact) : null;
      }
      if (step.kind !== "tagList") return null;
      return Array.isArray(fact) ? passesTagList(step.option, fact, tags) : null;
    });
  return { key, matches };
}

/** The tags of a list or set of tag names, as the runtime reads them, or `null` for any other value. */
function knownTagNames(value: KnownValue | undefined): readonly NamedTag[] | null {
  if (value === undefined || (!isList(value) && !isSet(value))) return null;
  const tags: NamedTag[] = [];
  for (const item of value.items) {
    const tag = typeof item === "string" ? readTagName(item) : null;
    if (tag === null) return null;
    tags.push(tag);
  }
  return tags;
}

/** The tags of a list or set literal of quoted names, or `null` for anything else. */
function literalTagNames(written: Expression): readonly NamedTag[] | null {
  // Grouping changes nothing: `(["a"])` and `[("a")]` are literal lists too.
  const value = unwrap(written);
  if (value.kind !== "listLiteral" && value.kind !== "setLiteral") return null;
  const tags: NamedTag[] = [];
  for (const item of value.elements) {
    const text = staticText(item);
    if (text === undefined) return null;
    const tag = readTagName(text);
    if (tag === null) return null;
    tags.push(tag);
  }
  return tags;
}

/** Whether a candidate's tags pass a tag list option; an empty list passes every candidate. */
export function passesTagList(
  option: TagListOption,
  asked: readonly NamedTag[],
  tags: TagLookup,
): boolean {
  const has = (tag: NamedTag) => tags.find(tag) !== undefined;
  if (option === "all") return asked.every(has);
  if (option === "none") return !asked.some(has);
  return asked.length === 0 || asked.some(has);
}

/** Compares a candidate's number for a tag with a bound; a missing tag or a tag without a number never passes. */
export function compareTagValue(
  value: number | null | undefined,
  operator: TagComparisonOperator,
  bound: number,
): boolean {
  if (value === null || value === undefined) return false;
  switch (operator) {
    case "==":
      return value === bound;
    case "!=":
      return value !== bound;
    case "<":
      return value < bound;
    case "<=":
      return value <= bound;
    case ">":
      return value > bound;
    case ">=":
      return value >= bound;
  }
}
