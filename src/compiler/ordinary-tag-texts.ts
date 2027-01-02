import type { Expression, Program } from "../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { tagsInProgram } from "../semantic/tag-ids.js";
import type { KnownValue } from "../static-evaluation.js";
import { readTagText } from "../tags.js";
import { isList, isSet } from "../values/value-predicates.js";

/**
 * Warns where a text that is not written in the list itself brings the lasting ID of a tag to a tag query or to
 * `takePhoto(tags:)`, as `known` gives its value (V30 §41). It finds the tag, and a `say` of that text shows the ID.
 * Of several texts it speaks of one with a number first, which a query's list does not take.
 */
export function ordinaryTagWarnings(
  program: Program,
  known: (expression: Expression) => KnownValue | undefined,
): readonly Diagnostic[] {
  return tagsInProgram(program).others.flatMap(({ value: source, numberRule }) => {
    const withId = textsOf(known(source)).flatMap((text) => {
      const tag = readTagText(text);
      return tag?.lastingId === undefined
        ? []
        : [{ text, id: tag.lastingId, hasNumber: tag.value !== null }];
    });
    const found = withId.find(({ hasNumber }) => hasNumber) ?? withId[0];
    if (found === undefined) return [];
    const { text, id, hasNumber } = found;
    const ifFixed = "If the tag is fixed and its name has this ID everywhere in the Tease, write";
    const byName = `Leave '~${id}' out only to find the tag by its name alone.`;
    const advice =
      numberRule === undefined
        ? `${ifFixed} the same ${hasNumber ? "name, ID and number" : "name and ID"} in 'tags:' right here, beside any other tags. The photo keeps the names and numbers.`
        : hasNumber
          ? `${numberRule} If the name has this ID everywhere in the Tease, keep '~${id}' behind it there, to find the tag after a rename too. ${byName}`
          : `${ifFixed} the same name and ID in the list right here, beside any other tags, to keep finding the tag after a rename. ${byName}`;
    const message = `'${text}' comes from an ordinary text, which shows the lasting ID wherever the script says it. ${advice}`;
    return [createDiagnostic(DiagnosticSeverity.Warning, "TST010", message, source.span)];
  });
}

function textsOf(value: KnownValue | undefined): readonly string[] {
  const values = value !== undefined && (isList(value) || isSet(value)) ? value.items : [value];
  return values.filter((item): item is string => typeof item === "string");
}
