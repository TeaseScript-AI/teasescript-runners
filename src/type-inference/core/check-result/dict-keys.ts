import type { Expression } from "../../../ast.js";
import { staticChoiceValue } from "../../../static-evaluation.js";
import type { SliceIndex } from "./slice-index.js";

/**
 * V30 §40: each dict literal's keys whose literal text an earlier key of the same literal has (TSV007), in entry order,
 * by today's checker's reading of a key (`staticChoiceValue`). A key from a variable is never one, also where its text is
 * known: an equal key replaces when the script runs.
 */
export function duplicateDictKeys(
  index: SliceIndex,
): { readonly at: Expression; readonly key: string }[] {
  const found: { readonly at: Expression; readonly key: string }[] = [];
  for (const literal of index.dicts) {
    const keys = new Set<string>();
    for (const { key: at } of literal.entries) {
      const key = staticChoiceValue(at)?.value;
      if (typeof key !== "string") continue;
      if (keys.has(key)) found.push({ at, key });
      keys.add(key);
    }
  }
  return found;
}
