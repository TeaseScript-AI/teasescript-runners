import type { PackageNames } from "../package-names.js";
import { globMatches, isPathGlob, readPathPart } from "../project-paths.js";
import type { SemanticValidator } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { semanticCode } from "./diagnostics.js";

/** Reports the lasting IDs in `path`, a path or glob of script files written out (V30 §29). Returns whether it did. */
export function reportIdInFilePath(
  validator: SemanticValidator,
  path: string,
  span: SourceSpan,
): boolean {
  const written = readWrittenPath(validator.project.packaged, path, isPathGlob(path));
  return report(validator, written, span);
}

/** The same for the file of a picture, sound or video, where that is a file of the package without the IDs. */
export function reportIdInMediaPath(
  validator: SemanticValidator,
  path: string,
  span: SourceSpan,
): void {
  const { packaged } = validator.project;
  const written = readWrittenPath(packaged, path, false);
  if (packaged.files.has(written.name)) report(validator, written, span);
}

interface WrittenPath {
  /** The path without its lasting IDs. */
  readonly name: string;
  /** Its folders and its file whose name ends like one with a lasting ID, where that is no name of the package. */
  readonly ids: readonly PartWithId[];
  /** Those where it is one. */
  readonly kept: readonly PartWithId[];
}

interface PartWithId {
  readonly id: string;
  /** Which part of the path it is, in the words of a message. */
  readonly part: string;
}

/**
 * Reads the lasting IDs out of a path that a script writes. A part that is a name of the package stays as it is, since a
 * name may end in such signs too: `sea~beach` is the name of the folder `sea~beach~9c2ex`.
 */
function readWrittenPath(
  { files, folders }: PackageNames,
  written: string,
  glob: boolean,
): WrittenPath {
  const ids: PartWithId[] = [];
  const kept: PartWithId[] = [];
  if (!written.includes("~") || files.has(written)) return { name: written, ids, kept };
  const parts = written.split("/");
  let name = "";
  for (const [index, part] of parts.entries()) {
    const isFile = index === parts.length - 1;
    const read = readPathPart(part, isFile);
    const known: ReadonlyMap<string, unknown> | ReadonlySet<string> = isFile ? files : folders;
    const before = index === 0 ? "" : `${name}/`;
    const asWritten = before + part;
    name = before + read.name;
    if (read.id === undefined) continue;
    const words = isFile ? "the file" : parts.length === 2 ? "the folder" : `folder ${index + 1}`;
    const isName =
      glob && isPathGlob(asWritten)
        ? globMatches(asWritten, known.keys()).length > 0
        : known.has(asWritten);
    if (isName) name = asWritten;
    (isName ? kept : ids).push({ id: read.id, part: words });
  }
  return { name, ids, kept };
}

/**
 * The message says what to take off where, and gives no path: whether the path is right then is for the checks of its use.
 * Where no file or folder has an ID, the script may hold its only copy, so the message asks for it first.
 */
function report(
  validator: SemanticValidator,
  { ids, kept }: WrittenPath,
  span: SourceSpan,
): boolean {
  const [first, second] = ids;
  if (first === undefined) return false;
  const { owners } = validator.project.packaged;
  const signs = ({ id }: PartWithId) => `'~${id}'`;
  const lost = [...new Set(ids.filter(({ id }) => !owners.has(id)).map(signs))].join(" or ");
  const leave = lost === "" ? "Leave" : "Then leave";
  const sentences = [
    ...(lost === ""
      ? []
      : [
          `None of the listed files or folders has ${lost}. If one had it in your previous version, put it back on that name first.`,
        ]),
    second === undefined
      ? `${leave} the lasting ID ${signs(first)} off ${nameOf(first)} in this path.`
      : `${leave} the lasting IDs out of this path: ${listed(ids.map((each) => `${signs(each)} on ${each.part}`))}.`,
    ...(kept.length === 0 ? [] : [`Keep ${listed(kept.map(nameOf))} as written.`]),
    ids.some(({ part }) => part === "the file")
      ? "For example, a file named 'hall~9c2ex.tease' is 'hall.tease' in a script."
      : "For example, a folder named 'rooms~h2v7d' is 'rooms' in a script.",
  ];
  validator.report(semanticCode.lastingIdPlace, sentences.join(" "), span);
  return true;
}

const nameOf = ({ part }: PartWithId) => (part.startsWith("the ") ? `${part} name` : part);

const listed = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)!}`;
