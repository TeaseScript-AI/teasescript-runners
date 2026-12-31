import type { DeclaredName, Program } from "../ast.js";
import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../diagnostics.js";
import { isLastingId, LASTING_ID_FORM_MESSAGE } from "../lasting-id.js";
import type { StorageKeyPlan } from "../plan/model.js";
import { sessionDeclarations } from "../project-globals.js";
import type { ProjectProgram } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import type { WrittenLastingId } from "../token.js";
import { semanticCode } from "./diagnostics.js";
import { type Key, keysWithIds, plannedKeys, reportKey, siteWord } from "./key-ids.js";
import type { ProjectNames } from "./project-names.js";

/** A lasting ID where the source has it, on a thing: a name or a key of the project, also where it can have none. */
export interface Mark {
  readonly id: string;
  /** The thing, the same text for two marks of one. */
  readonly thing: string;
  /** The thing in a message, such as `the variable 'points'`. */
  readonly words: string;
  readonly file: number;
  readonly span: SourceSpan;
  /** Whether the thing has its lasting ID there. */
  readonly right: boolean;
}

interface NameMark extends Mark {
  readonly name: string;
}

const ID_PLACES =
  "A lasting ID stands only where a function, a speaker, a global or a variable at the top level of a file is made.";

/** The words for what the project makes with each lasting ID; one that is not here stands where nothing can have it. */
function thingsWithIds(files: readonly ProjectProgram[]): ReadonlyMap<WrittenLastingId, string> {
  const things = new Map<WrittenLastingId, string>();
  const add = (kind: string, { name, lastingId }: DeclaredName) => {
    if (lastingId !== undefined) things.set(lastingId, `the ${kind} '${name}'`);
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

/** The lasting IDs behind the names of the project, also those of another form. */
function nameMarks(files: readonly ProjectProgram[]): readonly NameMark[] {
  if (files.every(({ program }) => program.lastingIds.length === 0)) return [];
  const things = thingsWithIds(files);
  return files.flatMap(({ program }, file) => {
    // A name where nothing can have an ID is of the thing that its file makes by that name with the same ID.
    const made = new Set(
      program.lastingIds.flatMap((each) => (things.has(each) ? [`${each.name}~${each.id}`] : [])),
    );
    return program.lastingIds.map((each) => {
      const { name, id, span } = each;
      const known = things.get(each);
      const thing =
        known !== undefined || made.has(`${name}~${id}`) ? `${file} ${name}` : `${file} '${name}'`;
      return { id, name, thing, words: known ?? `the name '${name}'`, file, span, right: !!known };
    });
  });
}

/**
 * Reports each lasting ID of the project that has another form, stands where nothing can have one, or stands on two
 * things, and gives the storage keys that have one. A file that `validate` leaves out gets no report, but its IDs count.
 * No message says whose an ID is: only the creator knows what had it before. While an ID stands on two things, nothing
 * else is said about either.
 */
export function reportLastingIds(
  project: ProjectNames,
  files: readonly ProjectProgram[],
  validate: (file: number) => boolean,
): readonly StorageKeyPlan[] {
  const names = nameMarks(files);
  const keys = keysWithIds(project);
  if (names.length === 0 && keys.length === 0) return [];
  const report = (
    { file, span }: Mark,
    code: "lastingIdForm" | "lastingIdPlace" | "lastingIdTwice",
    message: string,
  ) => {
    if (validate(file)) project.report(file, semanticCode[code], message, span, true);
  };
  const formed = names.filter((mark) => {
    if (isLastingId(mark.id)) return true;
    report(mark, "lastingIdForm", LASTING_ID_FORM_MESSAGE);
    return false;
  });
  const marks = [...formed, ...keys.flatMap((key) => key.marks)];
  const byThing = new Map(keys.map((key) => [key.thing, key]));
  const disputed = new Set<string>();
  for (const [id, group] of Map.groupBy(marks, (mark) => mark.id)) {
    const things = [...Map.groupBy(group, ({ thing }) => thing).values()];
    if (things.length < 2) continue;
    for (const { thing } of group) disputed.add(thing);
    const at = [...things.slice(1).flat(), ...things[0]!].find(({ file }) => validate(file));
    if (at !== undefined)
      report(at, "lastingIdTwice", whichHadIt(project, id, things, at.file, byThing));
  }
  const made = new Map(formed.flatMap((mark) => (mark.right ? [[mark.thing, mark]] : [])));
  for (const mark of formed) {
    if (mark.right || disputed.has(mark.thing)) continue;
    const had = made.get(mark.thing);
    const then =
      had === undefined
        ? `What had '~${mark.id}' in your previous version? Put it back there first, and then write '${mark.name}' here.`
        : `'${mark.name}' has '~${mark.id}' there, on ${project.where(had, mark.file)}. Write '${mark.name}' here.`;
    report(mark, "lastingIdPlace", `${ID_PLACES} ${then}`);
  }
  for (const key of keys) if (!disputed.has(key.thing)) reportKey(project, key);
  return plannedKeys(keys);
}

/** The error for one ID on several `things`, each with its marks, as seen from `file`. */
function whichHadIt(
  project: ProjectNames,
  id: string,
  things: readonly (readonly Mark[])[],
  file: number,
  keys: ReadonlyMap<string, Key>,
): string {
  const at = things.map(([mark]) => `${mark!.words} on ${project.where(mark!, file)}`);
  const sites = things.flatMap((marks) => {
    const key = keys.get(marks[0]!.thing);
    const [site] = key?.sites ?? [];
    if (key === undefined || site === undefined || marks.some(({ right }) => right)) return [];
    return [
      ` The place for ${key.words} is the '${siteWord(key)}' on ${project.where(site, file)}.`,
    ];
  });
  return `'~${id}' stands on ${at.slice(0, -1).join(", ")} and on ${at.at(-1)}, and it can be of one thing only. Which of them had it in your previous version? Leave it there, and take it out everywhere else. If something else had it, put it back there first.${sites.join("")}`;
}
