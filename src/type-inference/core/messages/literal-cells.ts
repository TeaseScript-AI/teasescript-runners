import type { ItemTag } from "../items.js";
import { described, WHEN_REACHED } from "./words.js";

/** What a literal cell's warning names (`StaticRule` `literal-cell`): the value, its literal, the kind, the host value. */
export interface LiteralCellSubject {
  /** The value as written, where it is a name. */
  readonly name: string | null;
  readonly literal: "list" | "set" | "dict" | "object";
  /** The one kind its literal holds there, where the check is one kind. */
  readonly kind: ItemTag | null;
  /** The host value it holds, by name, where it is one. */
  readonly host: string | null;
}

/**
 * The warning of a literal cell checked where the literal is built (V30 §12, §13): the value and the kind by name,
 * with a fix that keeps every value checked (a type test around the read would leave the literal's other outside
 * values unchecked), and the host value it comes from. The fix's `let` in words where it may get another value than the
 * literal does (not `kept`). Without a name or a single kind, the general sentence.
 */
export function literalCellMessage(cell: LiteralCellSubject, kept: boolean): string {
  if (cell.name === null || cell.kind === null)
    return (
      "This value may be of another type than its collection holds here, so it is checked when the " +
      "script runs. Write the collection's type, with a union to keep both, or give this value a type."
    );
  const source =
    cell.host === null
      ? ""
      : cell.host === cell.name
        ? ` '${cell.host}' comes from outside the script, so its type is known only when the script runs.`
        : ` '${cell.name}' gets its value from '${cell.host}', which comes from outside the script.`;
  const fix = kept
    ? `Give it a type first, as in 'let checked: ${cell.kind} = ${cell.name}', and use 'checked' here.`
    : `Keep '${cell.name}' in a new variable declared with the type '${cell.kind}'${WHEN_REACHED} and use that variable here.`;
  return (
    `'${cell.name}' may be a value of another type than this ${cell.literal} holds here, ` +
    `${described([cell.kind])}. If it is, the Tease stops with an error at this line. ` +
    `${fix}${source}`
  );
}
