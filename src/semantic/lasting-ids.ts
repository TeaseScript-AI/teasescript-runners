import type { DeclaredName, Program } from "../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { isLastingId, LASTING_ID_FORM_MESSAGE } from "../lasting-id.js";
import { sessionDeclarations } from "../project-globals.js";
import type { ProjectProgram } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import type { WrittenLastingId } from "../token.js";
import { semanticCode } from "./diagnostics.js";
import type { ProjectNames } from "./project-names.js";

/** A thing that can have a lasting ID, in the words of a message, with the place of its name. */
interface Thing {
  readonly words: string;
  readonly span: SourceSpan;
}

/** By each lasting ID of the project, the first thing that has it. */
export type TakenLastingIds = Map<string, Thing & { readonly file: number }>;

/** What an error says where the thing named `words` in `file` has the lasting ID of `first` too. */
export function sameLastingId(
  project: ProjectNames,
  words: string,
  id: string,
  first: Thing & { readonly file: number },
  file: number,
): string {
  return `The ${words} has the same lasting ID as the ${first.words} on ${project.where(first, file)}. Each thing needs an ID of its own. Take '~${id}' out behind the name that is new.`;
}

/** The thing that the project makes with each lasting ID; one that is not here stands where nothing can have it. */
function thingsWithIds(files: readonly ProjectProgram[]): ReadonlyMap<WrittenLastingId, Thing> {
  const things = new Map<WrittenLastingId, Thing>();
  const add = (kind: string, { name, span, lastingId }: DeclaredName) => {
    if (lastingId !== undefined) things.set(lastingId, { words: `${kind} '${name}'`, span });
  };
  for (const { declaration } of sessionDeclarations(files.map(({ program }) => program)))
    add(declaration.kind === "speakerDeclaration" ? "speaker" : "global", declaration.name);
  for (const { program } of files)
    for (const statement of program.statements)
      if (statement.kind === "letStatement") add("variable", statement.name);
      else if (statement.kind === "functionDeclaration") add("function", statement.name);
  return things;
}

/**
 * The errors of the IDs of `program` that have another form: all that is known of its IDs where it has a syntax error,
 * which can hide what makes a name or move it into a block.
 */
export function lastingIdFormErrors({ lastingIds }: Program): readonly Diagnostic[] {
  return lastingIds
    .filter(({ id }) => !isLastingId(id))
    .map(({ span }) =>
      createDiagnostic(
        DiagnosticSeverity.Error,
        semanticCode.lastingIdForm,
        LASTING_ID_FORM_MESSAGE,
        span,
      ),
    );
}

/**
 * Reports each lasting ID behind a name of the project that has another form, stands where nothing is made that can have
 * one, or is that of a thing before it too. A file that `validate` leaves out gets no report, but the IDs in it are
 * taken.
 */
export function reportLastingIds(
  project: ProjectNames,
  files: readonly ProjectProgram[],
  validate: (file: number) => boolean,
): TakenLastingIds {
  const taken: TakenLastingIds = new Map();
  if (files.every(({ program }) => program.lastingIds.length === 0)) return taken;
  const things = thingsWithIds(files);
  for (const [file, { program }] of files.entries())
    for (const written of program.lastingIds) {
      const { name, id, span } = written;
      const report = (
        code: "lastingIdForm" | "lastingIdPlace" | "lastingIdTwice",
        message: string,
      ) => {
        if (validate(file)) project.report(file, semanticCode[code], message, span, true);
      };
      const thing = things.get(written);
      if (!isLastingId(id)) {
        report("lastingIdForm", LASTING_ID_FORM_MESSAGE);
      } else if (thing === undefined) {
        report(
          "lastingIdPlace",
          `Leave '~${id}' out here and write '${name}'. A lasting ID stands only where a function, a speaker, a global or a variable at the top level of a file is made.`,
        );
      } else {
        const first = taken.get(id);
        if (first === undefined) taken.set(id, { ...thing, file });
        else report("lastingIdTwice", sameLastingId(project, thing.words, id, first, file));
      }
    }
  return taken;
}
