import type {
  Expression,
  StringLiteral,
  TagComparisonOperator,
  TagListOption,
  TagQueryExpression,
  TagQueryStep,
} from "./ast.js";
import { staticText, unwrap } from "./expression-children.js";
import { isList, isSet } from "./values/value-predicates.js";
import type { SourceSpan } from "./source.js";
import type { KnownValue } from "./static-evaluation.js";
import { normalizeTagName } from "./tags.js";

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
      const name = queryTagName(node, report, recovered);
      if (name === null) return null;
      steps.push({ kind: "tag", name, span: node.span });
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
      const name = queryTagName(tag, report, recovered);
      if (name === null) return null;
      steps.push({
        kind: "tagCompare",
        name,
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

function queryTagName(
  literal: StringLiteral,
  report: (message: string, span: SourceSpan) => void,
  recovered: (literal: StringLiteral) => boolean,
): string | null {
  // The literal already reported an error inside an interpolation.
  if (recovered(literal)) return null;
  const text = literal.form === "singleLine" ? staticText(literal) : undefined;
  if (text === undefined) {
    report(
      "Write a tag name in a query out in full. For computed names, use all:, none:, or any: with a list.",
      literal.span,
    );
    return null;
  }
  const colon = text.indexOf(":");
  if (colon !== -1) {
    report(
      `Compare the tag's number instead, such as "${text.slice(0, colon).trim()}" == ${text.slice(colon + 1).trim()}.`,
      literal.span,
    );
    return null;
  }
  const name = normalizeTagName(text);
  if (name === null) {
    report(
      `'${text}' is not a tag name: use lowercase letters a–z, digits, and hyphens.`,
      literal.span,
    );
  }
  return name;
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
): {
  readonly key: string;
  readonly mayMatch: (tags: ReadonlyMap<string, number | null>) => boolean;
} {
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
): {
  readonly key: string;
  readonly matches: (tags: ReadonlyMap<string, number | null>) => boolean | null;
} {
  const facts: StepFacts = new Map();
  for (const step of steps)
    if (step.kind === "tagCompare") {
      const bound = known(step.bound);
      facts.set(step, typeof bound === "number" && Number.isFinite(bound) ? bound : null);
    } else if (step.kind === "tagList") facts.set(step, knownTagNames(known(step.value)));
  return tagMatcher(steps, facts, true);
}

/** What the steps read beyond a candidate's tags: each tag list's names and each comparison's bound, `null` unknown. */
type StepFacts = Map<TagQueryStep, number | readonly string[] | null>;

/**
 * Whether a candidate with these tags matches the steps, by their `facts`: `true` or `false` where they decide it, else
 * `null`, and every comparison `null` unless `comparisons`; and a `key` that step lists with the same facts share.
 */
function tagMatcher(
  steps: readonly TagQueryStep[],
  facts: StepFacts,
  comparisons: boolean,
): {
  readonly key: string;
  readonly matches: (tags: ReadonlyMap<string, number | null>) => boolean | null;
} {
  const key = JSON.stringify(
    steps.map((step) =>
      step.kind === "tag"
        ? [step.name]
        : step.kind === "tagCompare"
          ? [step.name, step.operator, facts.get(step) ?? null]
          : step.kind === "tagList"
            ? [step.option, facts.get(step) ?? null]
            : step.kind,
    ),
  );
  const matches = (tags: ReadonlyMap<string, number | null>): boolean | null =>
    evaluateTagSteps(steps, (step) => {
      if (step.kind === "tag") return tags.has(step.name);
      const fact = facts.get(step);
      if (step.kind === "tagCompare") {
        if (!comparisons) return null;
        const value = tags.get(step.name);
        if (value === undefined || value === null) return false;
        return typeof fact === "number" ? compareTagValue(value, step.operator, fact) : null;
      }
      if (step.kind !== "tagList") return null;
      return Array.isArray(fact) ? passesTagList(step.option, fact, tags) : null;
    });
  return { key, matches };
}

/** The names of a list or set of tag names, as the runtime reads them, or `null` for any other value. */
function knownTagNames(value: KnownValue | undefined): readonly string[] | null {
  if (value === undefined || (!isList(value) && !isSet(value))) return null;
  const names: string[] = [];
  for (const item of value.items) {
    const name = typeof item === "string" ? normalizeTagName(item) : null;
    if (name === null) return null;
    names.push(name);
  }
  return names;
}

/** The tag names of a list or set literal of quoted names, or `null` for anything else. */
function literalTagNames(written: Expression): readonly string[] | null {
  // Grouping changes nothing: `(["a"])` and `[("a")]` are literal lists too.
  const value = unwrap(written);
  if (value.kind !== "listLiteral" && value.kind !== "setLiteral") return null;
  const names: string[] = [];
  for (const item of value.elements) {
    const text = staticText(item);
    if (text === undefined) return null;
    const name = normalizeTagName(text);
    if (name === null) return null;
    names.push(name);
  }
  return names;
}

/** Whether tags with these names and numbers pass a tag list option; an empty list passes every candidate. */
export function passesTagList(
  option: TagListOption,
  names: readonly string[],
  tags: ReadonlyMap<string, number | null>,
): boolean {
  if (option === "all") return names.every((name) => tags.has(name));
  if (option === "none") return !names.some((name) => tags.has(name));
  return names.length === 0 || names.some((name) => tags.has(name));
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
