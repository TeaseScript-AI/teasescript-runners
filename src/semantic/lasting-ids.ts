import type { DeclaredName } from "../ast.js";
import { isLastingId, LASTING_ID_FORM, type WrittenLastingId } from "../lasting-id.js";
import { sessionDeclarations } from "../project-globals.js";
import type { ProjectProgram } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { semanticCode } from "./diagnostics.js";
import type { ProjectNames } from "./project-names.js";

/** A thing that can have a lasting ID, in the words of a message, with the place of its name. */
interface Thing {
  readonly words: string;
  readonly span: SourceSpan;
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
 * Reports each lasting ID of the project that has another form, stands where nothing is made that can have one, or is
 * that of a thing before it too. A file that `validate` leaves out gets no report, but the IDs in it are taken.
 */
export function reportLastingIds(
  project: ProjectNames,
  files: readonly ProjectProgram[],
  validate: (file: number) => boolean,
): void {
  if (files.every(({ program }) => program.lastingIds.length === 0)) return;
  const things = thingsWithIds(files);
  const taken = new Map<string, Thing & { readonly file: number }>();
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
        report(
          "lastingIdForm",
          `'~${id}' is no lasting ID, which is ${LASTING_ID_FORM}. Take '~${id}' out, or put the ID back as it was.`,
        );
      } else if (thing === undefined) {
        report(
          "lastingIdPlace",
          `Leave '~${id}' out here and write '${name}'. A lasting ID stands only where a function, a speaker, a global or a variable at the top level of a file is made.`,
        );
      } else {
        const first = taken.get(id);
        if (first === undefined) taken.set(id, { ...thing, file });
        else
          report(
            "lastingIdTwice",
            `The ${thing.words} has the same lasting ID as the ${first.words} on ${project.where(first, file)}. Each thing needs an ID of its own. Take '~${id}' out behind the name that is new.`,
          );
      }
    }
}
