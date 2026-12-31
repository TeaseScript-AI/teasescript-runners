import type { FileTarget, Statement } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity } from "../diagnostics.js";
import type { PlanMissing } from "../plan/model.js";
import type { SemanticValidator } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { fileQuestion } from "./unknown-names.js";

/** A `goto` or `call` to a scene that the project does not have yet (ADR 0022 §4.5). */
export interface MissingTarget extends PlanMissing {
  readonly target: FileTarget;
  readonly statement: Extract<Statement, { kind: "gotoStatement" | "callFileStatement" }>;
}

/** A scene that the project does not have yet, with every place that leads to it, in project order. */
export interface MissingScene extends PlanMissing {
  readonly places: readonly MissingPlace[];
}

export interface MissingPlace {
  readonly file: number;
  readonly statement: Statement;
  readonly span: SourceSpan;
}

/**
 * The missing scenes of the project whose files `validators` checked, in project order, by their first place. Each gets
 * one warning, `TSV082` at that place, which names the other files that lead there.
 */
export function reportMissingScenes(
  validators: readonly (SemanticValidator | null)[],
): readonly MissingScene[] {
  const scenes = new Map<string, MissingScene & { readonly places: MissingPlace[] }>();
  for (const validator of validators) {
    // (a function's body and a block are checked after the code around them)
    const targets = [...(validator?.missing.values() ?? [])].sort(
      (left, right) => left.target.span.start.offset - right.target.span.start.offset,
    );
    for (const { what, name, target, statement } of targets) {
      const key = JSON.stringify([what, name]);
      const scene = scenes.get(key) ?? { what, name, places: [] };
      scenes.set(key, scene);
      scene.places.push({ file: validator!.file, statement, span: target.pathSpan });
    }
  }
  for (const { name, places } of scenes.values()) {
    const { file, statement, span } = places[0]!;
    const { project } = validators[file]!;
    const others = [...new Set(places.map((place) => place.file))]
      .slice(1)
      .map((other) => project.files[other]!.path);
    const message = `There is no scene '${name}' yet. If the story gets here, it stops.`;
    const asked = fileQuestion(validators[file]!, name, statement.kind);
    project.diagnostics[file]!.push(
      createDiagnostic(
        DiagnosticSeverity.Warning,
        "TSV082",
        `${message}${asked}${leadThereToo(others)}`,
        span,
      ),
    );
  }
  return [...scenes.values()];
}

/** The other files that lead to a missing scene, as a sentence: up to three by name. */
function leadThereToo(files: readonly string[]): string {
  if (files.length === 0) return "";
  const named = files.slice(0, files.length > 3 ? 2 : 3).map((path) => `'${path}'`);
  if (files.length > 3) named.push(`${files.length - 2} other files`);
  const last = named.pop()!;
  return ` ${named.length === 0 ? last : `${named.join(", ")} and ${last}`} ${files.length === 1 ? "leads" : "lead"} there too.`;
}
