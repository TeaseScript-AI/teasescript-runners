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
    const advice =
      hasNumber && numberRule !== undefined
        ? `${numberRule} Keep '~${id}' behind the name there, so that the tag is still found after a rename.`
        : `To keep finding the tag after a rename, write '${text}' in the list right here, beside any other tags. A name has one ID in the whole Tease.`;
    const message = `'${text}' comes from an ordinary text, which shows the lasting ID wherever the script says it. ${advice} Leave '~${id}' out only to find the tag by its name alone.`;
    return [createDiagnostic(DiagnosticSeverity.Warning, "TST010", message, source.span)];
  });
}

function textsOf(value: KnownValue | undefined): readonly string[] {
  const values = value !== undefined && (isList(value) || isSet(value)) ? value.items : [value];
  return values.filter((item): item is string => typeof item === "string");
}
