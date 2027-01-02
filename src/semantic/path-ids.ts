import type {
  AssignmentStatement,
  Expression,
  FileTarget,
  PropertyAccessExpression,
  SpeakerProperty,
  TagQueryExpression,
} from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import { staticText, unwrap } from "../expression-children.js";
import type { PackageNames } from "../package-names.js";
import { globMatches, isPathGlob, readPathPart } from "../project-paths.js";
import type { SemanticValidator } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { semanticCode } from "./diagnostics.js";
import type { SemanticScope } from "./scope.js";

/** A path that a script writes out: the whole quoted path or pattern, with its parentheses. */
export interface PathOperand {
  readonly path: string;
  readonly span: SourceSpan;
  /** Whether it is the path or glob of script files, and not the path of one picture, sound or video. */
  readonly scripts: boolean;
}

/** The speaker fields that take the path of a picture, in a speaker's block and in a store into the field (V30 §37). */
const PICTURE_FIELDS: ReadonlySet<string> = new Set(["avatar"]);

const scripts = (path: string, span: SourceSpan): PathOperand => ({ path, span, scripts: true });

const literal = (operand: Expression, ofScripts = false): PathOperand | undefined => {
  const path = staticText(operand);
  return path === undefined ? undefined : { path, span: operand.span, scripts: ofScripts };
};

/**
 * Every place where the language takes the path of something in the package, each with how its path is read where the
 * script writes it out; `undefined` where it does not. A text on its way to such a place, as in a variable or an
 * argument, is a computed path there. `written-path-sites.test.ts` compares the list with the syntax and the contracts.
 */
export const writtenPathSites = {
  /** `goto "…"` and `call "…"`. */
  target: ({ path, pathSpan }: FileTarget) => scripts(path, pathSpan),
  /** The `from:` of a query for scripts. */
  from: ({ from }: TagQueryExpression) =>
    from === null ? undefined : scripts(from.pattern, from.span),
  /** The argument of `script(...)`. */
  script: (argument: Expression) => literal(argument, true),
  showImage: (image: Expression) => literal(image),
  /** `playAudio` and `playVideo`. */
  play: (file: Expression) => literal(file),
  speakerBlock: ({ name, value }: SpeakerProperty) =>
    PICTURE_FIELDS.has(name.name) ? literal(value) : undefined,
  /** A store into a field of this name, which may be a speaker's. */
  speakerStore: ({ target, operator, value }: AssignmentStatement) =>
    operator === "=" &&
    target.kind === "propertyAccessExpression" &&
    PICTURE_FIELDS.has(target.property.name)
      ? literal(value)
      : undefined,
} as const;

/**
 * Reports the lasting IDs in a path that is written out (V30 §29), for a picture, sound or video where the path names a
 * file of the package without them. Returns whether it did. `checkable` as in `ProjectNames.report`.
 */
export function reportPathIds(
  validator: SemanticValidator,
  operand: PathOperand,
  checkable = false,
): boolean {
  const message = idsMessage(validator.project.packaged, operand);
  if (message === undefined) return false;
  validator.report(semanticCode.lastingIdPlace, message, operand.span, checkable);
  return true;
}

/** A store of a written path into such a field, where only the type check can tell that the receiver is a speaker. */
export interface PictureStore {
  readonly target: PropertyAccessExpression;
  readonly operand: PathOperand;
}

/** Reports the IDs in a picture's path stored into a speaker: through its name here, else after the type check. */
export function checkPictureStore(
  validator: SemanticValidator,
  store: AssignmentStatement,
  scope: SemanticScope,
): void {
  const operand = writtenPathSites.speakerStore(store);
  const { target } = store;
  if (operand === undefined || target.kind !== "propertyAccessExpression") return;
  const receiver = unwrap(target.object);
  if (receiver.kind === "identifier" && scope.lookup(receiver.name)?.kind === "speaker")
    reportPathIds(validator, operand, true);
  else if (operand.path.includes("~")) validator.pictureStores.push({ target, operand });
}

/** The errors at the kept `stores` whose receiver is a speaker for certain, as `isSpeakerStore` says. */
export function pictureStoreErrors(
  packaged: PackageNames,
  stores: readonly PictureStore[],
  isSpeakerStore: (target: PropertyAccessExpression) => boolean,
): readonly Diagnostic[] {
  return stores.flatMap(({ target, operand }) => {
    const message = isSpeakerStore(target) ? idsMessage(packaged, operand) : undefined;
    return message === undefined
      ? []
      : [
          createDiagnostic(
            DiagnosticSeverity.Error,
            semanticCode.lastingIdPlace,
            message,
            operand.span,
          ),
        ];
  });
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
 * Where no file or folder has an ID, the script may hold its only copy, so the message asks for it first. `undefined`
 * where there is no ID to take off.
 */
function idsMessage(packaged: PackageNames, { path, scripts }: PathOperand): string | undefined {
  const { name, ids, kept } = readWrittenPath(packaged, path, scripts && isPathGlob(path));
  const [first, second] = ids;
  if (first === undefined || (!scripts && !packaged.files.has(name))) return undefined;
  const { owners } = packaged;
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
  return sentences.join(" ");
}

const nameOf = ({ part }: PartWithId) => (part.startsWith("the ") ? `${part} name` : part);

const listed = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)!}`;
