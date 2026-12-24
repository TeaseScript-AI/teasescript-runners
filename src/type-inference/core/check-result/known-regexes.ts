import { canonicalRegexFlags, compileRegex } from "../../../regex.js";
import type { StaticDiagnostic } from "../result.js";
import type { SliceIndex } from "./slice-index.js";

/**
 * `TSV064`'s text for a regex that no search can use (coordinator, #8424). Whoever follows its advice keeps the matches:
 * in alphabetical order "rain" would come before "rainbow" and match in its place.
 */
const TOO_MANY_WAYS =
  "This regex has too many ways to match from one place, so no search can use it. In a long list, put words with the same beginning together, but keep the order of words that can match at the same place, because the first one that matches is used. Repeat an optional part fewer times only if the lower limit is enough. For 'matches' or 'contains', you can also split a list into two regexes and join the two tests with 'or'.";

/**
 * V30 §8: the errors of the regex literals that no search can use (`RegexProgram.canSearch`). They parse and a plan holds
 * them, so rule 1.11 parks them where code cannot run, unlike the name pass's errors of a regex that does not compile.
 */
export function unsearchableRegexErrors(index: SliceIndex): StaticDiagnostic[] {
  const found: StaticDiagnostic[] = [];
  for (const expression of index.expressions) {
    if (expression.kind !== "regexLiteral") continue;
    const compiled = compileRegex(expression.source, canonicalRegexFlags(expression.flags));
    if (!compiled.ok || compiled.program.canSearch()) continue;
    found.push({
      class: "compile-error",
      kind: "static",
      code: "TSV064",
      site: index.site(expression),
      at: expression,
      rule: { rule: "operand", code: "TSV064", message: TOO_MANY_WAYS },
    });
  }
  return found;
}
