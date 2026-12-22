import type { PropertyAccessExpression } from "../../../ast.js";
import { family } from "../admission/kinds.js";
import type { Answers } from "../answers.js";
import type { Item } from "../items.js";
import { siteKey } from "../program.js";
import { nodeOf, type SliceIndex } from "./slice-index.js";

/**
 * The property reads whose only value outside the read's kinds is a possible `null` (ADR 0021 rule 1.9, #4579): the
 * receiver holds `null` and one family of known kinds (`family`), each item of which `fits` (the screen's receiver-kind
 * test), and the analysis gives its own member-read error, the required check's, at the read: never another rule's at
 * the same span, such as a store's. The route gives that error there, not its refusal of the read.
 */
export function nullUseReads(
  answers: Answers,
  index: SliceIndex,
): (read: PropertyAccessExpression, fits: (item: Item) => boolean) => boolean {
  const errors = new Set(
    answers.diagnostics.flatMap((diagnostic) =>
      diagnostic.class === "compile-error" &&
      diagnostic.kind === "member-read" &&
      diagnostic.rule.rule === "member" &&
      diagnostic.rule.use === "read" &&
      "requiredCheck" in diagnostic &&
      diagnostic.requiredCheck !== undefined &&
      diagnostic.kinds.includes("null")
        ? [siteKey(diagnostic.site)]
        : [],
    ),
  );
  return (read, fits) => {
    if (!errors.has(siteKey(index.site(read)))) return false;
    const items = answers.at(nodeOf(answers, index, read.object))?.items ?? [];
    return (
      family(items.map((item) => item.tag)) &&
      items.every(
        (item) =>
          item.tag === "null" || (item.tag !== "unknown" && item.tag !== "empty" && fits(item)),
      )
    );
  };
}
