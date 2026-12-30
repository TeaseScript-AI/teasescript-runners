import type { Identifier } from "../ast.js";
import { isLastingId, LASTING_ID_FORM } from "../lasting-id.js";
import { sessionDeclarations } from "../project-globals.js";
import type { ProjectProgram } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { semanticCode } from "./diagnostics.js";
import type { ProjectNames } from "./project-names.js";

/** What each file makes that can have a lasting ID, by the offset of its name: any other place has none. */
function thingsWithIds(files: readonly ProjectProgram[]): readonly ReadonlyMap<number, string>[] {
  const things = files.map(() => new Map<number, string>());
  const add = (file: number, kind: string, { name, span }: Identifier) =>
    things[file]!.set(span.start.offset, `${kind} '${name}'`);
  for (const { file, declaration } of sessionDeclarations(files.map(({ program }) => program)))
    add(file, declaration.kind === "speakerDeclaration" ? "speaker" : "global", declaration.name);
  for (const [file, { program }] of files.entries())
    for (const statement of program.statements)
      if (statement.kind === "letStatement") add(file, "variable", statement.name);
      else if (statement.kind === "functionDeclaration") add(file, "function", statement.name);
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
  if (!files.some(({ lastingIds = [] }) => lastingIds.length > 0)) return;
  const things = thingsWithIds(files);
  const taken = new Map<string, { file: number; span: SourceSpan; thing: string }>();
  for (const [file, { lastingIds = [] }] of files.entries())
    for (const { name, nameSpan, id, span } of lastingIds) {
      const report = (
        code: "lastingIdForm" | "lastingIdPlace" | "lastingIdTwice",
        message: string,
      ) => {
        if (validate(file)) project.report(file, semanticCode[code], message, span, true);
      };
      const thing = things[file]!.get(nameSpan.start.offset);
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
        if (first === undefined) taken.set(id, { file, span: nameSpan, thing });
        else
          report(
            "lastingIdTwice",
            `The ${thing} has the same lasting ID as the ${first.thing} on ${project.where(first, file)}. Each thing needs an ID of its own. Take '~${id}' out behind the name that is new.`,
          );
      }
    }
}
