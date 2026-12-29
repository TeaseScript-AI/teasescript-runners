import type { StartValueOwner } from "../../../start-value-rules.js";
import type { SourceSite } from "../../graph.js";
import type { ItemTag } from "../items.js";
import type { MessageSource } from "./site.js";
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
 * values unchecked), and the host value it comes from. The fix's `let` in words where it may get another value than
 * the literal does (`keptBefore`). Without a name or a single kind, the general sentence.
 */
export function literalCellMessage(
  cell: LiteralCellSubject,
  site: SourceSite,
  source: MessageSource,
): string {
  const start = source.startValue(site);
  if (cell.name === null || cell.kind === null)
    return (
      "This value may be of another type than its collection holds here, so it is checked when the " +
      `script runs. ${
        start === null
          ? "Write the collection's type, with a union to keep both, or give this value a type."
          : startValueFix(start, cell.kind)
      }`
    );
  const origin =
    cell.host === null
      ? ""
      : cell.host === cell.name
        ? ` '${cell.host}' comes from outside the script, so its type is known only when the script runs.`
        : ` '${cell.name}' gets its value from '${cell.host}', which comes from outside the script.`;
  let fix: string;
  if (start !== null) fix = startValueFix(start, cell.kind);
  else if (source.keptBefore(site, site)) {
    const checked = source.freeName("checked");
    fix = `Give it a type first, as in 'let ${checked}: ${cell.kind} = ${cell.name}', and use '${checked}' here.`;
  } else
    fix = `Keep '${cell.name}' in a new variable declared with the type '${cell.kind}'${WHEN_REACHED} and use that variable here.`;
  return (
    `'${cell.name}' may be a value of another type than this ${cell.literal} holds here, ` +
    `${described([cell.kind])}. If it is, the Tease stops with an error at this line. ` +
    `${fix}${origin}`
  );
}

/**
 * The fix in a start value, which takes no `let`, test or call, and in a speaker's block no written type (ADR 0022 §6):
 * the value waits for the story, where a test can stand before it. A constant cannot be assigned there (V30 §12).
 */
function startValueFix(owner: StartValueOwner, kind: ItemTag | null): string {
  const place = owner.kind === "speaker" ? "the property" : `'${owner.name}'`;
  const test =
    kind === null
      ? "after a test of the value's type"
      : `where a test shows that the value is ${described([kind])}`;
  return (
    `A start value cannot test a type. Start ${place} without this value, and assign ${place} in the story ${test}.` +
    (owner.kind === "constant" ? " For that, change 'global const' to 'global'." : "")
  );
}
