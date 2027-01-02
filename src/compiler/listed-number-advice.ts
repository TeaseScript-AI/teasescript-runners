import type { Expression, TagListOption, TagQueryExpression } from "../ast.js";
import { unwrap } from "../expression-children.js";
import { tagInElement } from "../tag-query.js";
import { readTagName, type Tag, tagNameText } from "../tags.js";

/** What one element of a query's list is, as far as the script shows it. */
export type ListedTag = { readonly at: Expression } & (
  | { readonly kind: "name"; readonly text: string }
  /** `tag` is `null` for a text with a colon of which a part is not known. */
  | { readonly kind: "number"; readonly text: string; readonly tag: Tag | null }
  | { readonly kind: "wrong"; readonly message: string }
  /** What only the run knows, and what is no text, which the type check judges. */
  | { readonly kind: "open" }
);

/** A list of a query's `all:`, `none:` or `any:` with what the script shows of its elements. */
export interface ReadTagList {
  readonly option: TagListOption;
  readonly list: Expression;
  readonly tags: readonly ListedTag[];
}

/** What a number in a list of `query` is told, by the list's option; one decision for the whole query. */
export function numberAdvice(
  query: TagQueryExpression,
  lists: readonly ReadTagList[],
): (option: TagListOption) => string {
  const place = query.select === "list" ? "where:" : "tagged";
  const whole = wholeEdit(query, lists, place);
  const hasCondition = query.steps.some(({ kind }) => kind === "tag" || kind === "tagCompare");
  const added = lists.filter(({ tags }) => tags.some(({ kind }) => kind === "number")).length;
  const join = place === "where:" ? "in one 'where:'" : "instead of commas, before any option";
  return (option) => {
    const general =
      added > 1 || hasCondition
        ? `${JOINED[option]}. Put every condition, this one too, in parentheses, and join them with 'and' ${join}, for example '${place} ("night" or "dusk") and (${EXAMPLES[option]})'.`
        : `${JOINED[option]}, for example '${place} ${EXAMPLES[option]}'.`;
    return `A list takes tag names only. ${whole ?? general}`;
  };
}

const JOINED = {
  all: "Compare each number in one condition instead",
  none: "Rule out each number in one condition instead",
  any: "For 'any:', write all the alternatives in one condition with 'or' instead",
} as const satisfies Record<TagListOption, string>;

const EXAMPLES = {
  all: '"rating" == 4 and "speed" == 2',
  none: 'not "rating" == 4 and not "speed" == 2',
  any: '"beach" or "rating" == 4',
} as const satisfies Record<TagListOption, string>;

/**
 * The query as it is right, where one edit makes it so: a written list with one known number among known names, in a query
 * with nothing else. `null` for any other, also for a `goto` or `call`, which still needs a file with that number.
 */
function wholeEdit(
  query: TagQueryExpression,
  lists: readonly ReadTagList[],
  place: "where:" | "tagged",
): string | null {
  const isTransfer = query.catalog === "scripts" && query.select === "random";
  if (isTransfer || query.from !== null || query.steps.length !== 1 || lists.length !== 1)
    return null;
  const { option, list, tags } = lists[0]!;
  const literal = unwrap(list);
  if (literal.kind !== "listLiteral" && literal.kind !== "setLiteral") return null;
  const number = tags.find((tag) => tag.kind === "number");
  const names = tags.filter((tag) => tag.kind === "name");
  if (number?.tag == null || names.length + 1 !== tags.length) return null;
  if (option === "any" && names.length > 0) return null;
  // (an ID from an ordinary text is not written here, where it could meet another one of its name)
  if ([number, ...names].some(({ text, at }) => text.includes("~") && tagInElement(at) === null))
    return null;
  const compared = `${option === "none" ? "not " : ""}"${tagNameText(number.tag)}" == ${number.tag.value}`;
  const open = literal.kind === "setLiteral" ? "set[" : "[";
  const rest = names.map(({ text }) => `"${tagNameText(readTagName(text)!)}"`).join(", ");
  return `Write '${place} ${compared}${rest === "" ? "" : `, ${option}: ${open}${rest}]`}' in place of '${place === "tagged" ? "tagged " : ""}${option}:' and its list.`;
}
