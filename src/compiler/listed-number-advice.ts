import type { Expression, TagListOption, TagQueryExpression } from "../ast.js";
import { unwrap } from "../expression-children.js";
import { conditionPlace, listedNumberRule } from "../tag-query.js";
import type { Tag } from "../tags.js";

/** What one element of a query's list is, as far as the script shows it. */
export type ListedTag = { readonly at: Expression } & (
  | { readonly kind: "name"; readonly tag: Tag }
  /** `tag` is `null` for a text with a colon of which a part is not known. */
  | { readonly kind: "number"; readonly tag: Tag | null }
  | { readonly kind: "wrong"; readonly message: string; readonly hasNumber: boolean }
  /** What only the run knows, and what is no text, which the type check judges. */
  | { readonly kind: "open" }
);

/** A list of a query's `all:`, `none:` or `any:` with what the script shows of its elements. */
export interface ReadTagList {
  readonly option: TagListOption;
  readonly list: Expression;
  readonly tags: readonly ListedTag[];
}

/**
 * What a number in a list of `query` is told, by the list's option; one decision for the whole query. Only `wholeEdit`
 * tells what to write; any other query gets the rule and an example.
 */
export function numberAdvice(
  query: TagQueryExpression,
  lists: readonly ReadTagList[],
): (option: TagListOption) => string {
  const whole = wholeEdit(query, lists);
  return (option) =>
    whole === null ? listedNumberRule(query, option) : `A list takes tag names only. ${whole}`;
}

/**
 * The one edit that says the same with a comparison, for a written list with one known number among known names, in a query
 * with nothing else. `null` for any other, also for a `goto` or `call`, which still needs a file with that number, and for
 * a list with a lasting ID, as its name may have another one in the project (`TST008`).
 */
function wholeEdit(query: TagQueryExpression, lists: readonly ReadTagList[]): string | null {
  const isTransfer = query.catalog === "scripts" && query.select === "random";
  if (isTransfer || query.from !== null || query.steps.length !== 1 || lists.length !== 1)
    return null;
  const { option, list, tags } = lists[0]!;
  const literal = unwrap(list);
  if (literal.kind !== "listLiteral" && literal.kind !== "setLiteral") return null;
  const number = tags.find((tag) => tag.kind === "number");
  const names = tags.filter((tag) => tag.kind === "name").map(({ tag }) => tag);
  if (number?.tag == null || names.length + 1 !== tags.length) return null;
  if (option === "any" && names.length > 0) return null;
  if ([number.tag, ...names].some(({ lastingId }) => lastingId !== undefined)) return null;
  const compared = `${option === "none" ? "not " : ""}"${number.tag.name}" == ${number.tag.value}`;
  const place = conditionPlace(query);
  const open = literal.kind === "setLiteral" ? "set[" : "[";
  const rest = names.map(({ name }) => `"${name}"`).join(", ");
  return `Write '${place} ${compared}${rest === "" ? "" : `, ${option}: ${open}${rest}]`}' in place of '${place === "tagged" ? "tagged " : ""}${option}:' and its list.`;
}
