import type { Expression, Program } from "../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { tagsInProgram } from "../semantic/tag-ids.js";
import type { KnownValue } from "../static-evaluation.js";
import { readTagText } from "../tags.js";
import { isList, isSet } from "../values/value-predicates.js";

/**
 * Warns where a text that is not written in the list itself brings the lasting ID of a tag to a tag query or to
 * `takePhoto(tags:)`, as `known` gives its value (V30 §41). It finds the tag, and a `say` of that text shows the ID.
 */
export function ordinaryTagWarnings(
  program: Program,
  known: (expression: Expression) => KnownValue | undefined,
): readonly Diagnostic[] {
  return tagsInProgram(program).others.flatMap((source) => {
    for (const text of textsOf(known(source))) {
      const id = readTagText(text)?.lastingId;
      if (id === undefined) continue;
      const message = `'${text}' comes from an ordinary text, which shows the lasting ID wherever the script says it. To keep finding the tag after a rename, write its current name and ID in the list right here. Leave '~${id}' out only to find it by its name alone.`;
      return [createDiagnostic(DiagnosticSeverity.Warning, "TST010", message, source.span)];
    }
    return [];
  });
}

function textsOf(value: KnownValue | undefined): readonly string[] {
  const values = value !== undefined && (isList(value) || isSet(value)) ? value.items : [value];
  return values.filter((item): item is string => typeof item === "string");
}
