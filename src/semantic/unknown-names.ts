import { isDictMethod } from "../dict-operations.js";
import { isAnyHandleMethod } from "../handle-members.js";
import { COMMANDS } from "../language-facts.js";
import { isListMethod } from "../list-methods.js";
import { nearestEngineName } from "../nearest-name.js";
import type { SemanticValidator } from "../semantic.js";
import { PLAYER } from "../speaker-terms.js";
import { isTemporalMethod } from "../temporal-builtins.js";
import { isTextMethod } from "../text-operations.js";
import type { Binding, SemanticScope } from "./scope.js";

type NamedKind =
  "variable" | "function" | "speaker" | "label" | "file" | "command" | "profile" | "value";

/**
 * What a name that is not known may have been meant as (#8114): the kind of thing and its spelling. It has no place for
 * code, a line, or a promise that the name fits there, which this pass cannot know.
 */
function question(kind: NamedKind, name: string | null | undefined): string {
  return name === null || name === undefined ? "" : ` Did you mean the ${kind} '${name}'?`;
}

const ENGINE_VALUES: ReadonlyMap<string, NamedKind> = new Map([
  ["true", "value"],
  ["false", "value"],
  ["null", "value"],
  ["debugMode", "value"],
  [PLAYER, "speaker"],
  ["playerProfile", "profile"],
]);

/** Whether a question in a declaration of a global or speaker offers the name: only host and project variables. */
function isGlobal({ kind, project }: Binding): boolean {
  return kind === "global" || (kind === "variable" && project !== undefined);
}

/** The nearest name of the script itself: `player`, which a script can use as a speaker, is the engine's. */
function nearestOwn(
  name: string,
  scope: SemanticScope,
  stands: (binding: Binding) => boolean,
): string | null | undefined {
  const player = scope.lookup(PLAYER);
  return scope.nearest(name, (binding) => binding !== player && stands(binding));
}

export function variableQuestion(name: string, scope: SemanticScope, startValue: boolean): string {
  const own = nearestOwn(name, scope, startValue ? isGlobal : () => true);
  if (own !== undefined || startValue) {
    const kind = own === null || own === undefined ? "variable" : scope.lookup(own)!.kind;
    return question(kind === "global" ? "variable" : kind, own);
  }
  const engine = nearestEngineName(name, ENGINE_VALUES.keys());
  if (engine === null || engine === undefined) return "";
  const asked = question(ENGINE_VALUES.get(engine)!, engine);
  return engine === "playerProfile"
    ? `${asked} A script reads one of its fields, as in 'playerProfile.firstName'.`
    : asked;
}

export function assignmentQuestion(name: string, scope: SemanticScope): string {
  return question(
    "variable",
    nearestOwn(name, scope, ({ kind }) => kind === "variable"),
  );
}

export function speakerQuestion(name: string, scope: SemanticScope): string {
  const own = nearestOwn(name, scope, ({ kind }) => kind === "speaker");
  return question("speaker", own === undefined ? nearestEngineName(name, [PLAYER]) : own);
}

/** The commands and asks that take their values in parentheses, and whether each gives a value. */
const CALLED_COMMANDS: ReadonlyMap<string, boolean> = new Map(
  Object.entries(COMMANDS).flatMap(([name, facts]) =>
    ("callForm" in facts || "interaction" in facts) && !("renamed" in facts)
      ? [[name, "value" in facts] as const]
      : [],
  ),
);

export function functionQuestion(
  name: string,
  scope: SemanticScope,
  builtins: ReadonlySet<string>,
): string {
  const own = nearestOwn(name, scope, ({ kind }) => kind === "function");
  // A method called as a function, such as `sort(names)`, is spelt right: `sqrt` is a stranger.
  if (own !== undefined || isMethod(name)) return question("function", own);
  const engine = nearestEngineName(name, [
    ...builtins,
    ...CALLED_COMMANDS.keys(),
    "takePhoto",
    "askImage",
  ]);
  if (engine === null || engine === undefined) return "";
  const givesValue = CALLED_COMMANDS.get(engine);
  const asked = question(givesValue === undefined ? "function" : "command", engine);
  return givesValue === false
    ? `${asked} It gives no value, so it stands on a line of its own.`
    : asked;
}

function isMethod(name: string): boolean {
  return (
    isListMethod(name) ||
    isDictMethod(name) ||
    isTextMethod(name) ||
    isTemporalMethod(name) ||
    isAnyHandleMethod(name) ||
    name === "copyFrom"
  );
}

export function unknownLabelMessage(validator: SemanticValidator, name: string): string {
  const asked = question(
    "label",
    validator.labelNames.nearest(name, () => true),
  );
  return `This file has no label '${name}'.${
    asked === ""
      ? ` Add 'label ${name}' in the outer level of the file.`
      : `${asked} For a new label, write 'label' followed by its name at the outer level of the file.`
  }`;
}

/**
 * Why the project has no file `path`; `problem` is why it is no package path at all, or `null`. `transfer` is the
 * statement that goes there, or `null` for a reference that is kept, and `quoted` a target without `script(...)`.
 */
export function unknownFileMessage(
  validator: SemanticValidator,
  path: string,
  problem: string | null,
  transfer: "gotoStatement" | "callFileStatement" | null,
  quoted: boolean,
): string {
  const asked =
    quoted &&
    transfer === "gotoStatement" &&
    validator.globalFunction === null &&
    validator.labels.has(path)
      ? question("label", path)
      : question("file", nearestTarget(validator, path, transfer));
  return problem === null
    ? `The project has no file '${path}'.${asked || ' Paths start at the package root, such as "rooms/hall.tease".'}`
    : `'${path}' is not a package file path: ${problem}.${asked}`;
}

/** The file near `path`, for a goto without those of declarations only, for a call without the one it stands in. */
function nearestTarget(
  { file, globalFunction, project }: SemanticValidator,
  path: string,
  transfer: "gotoStatement" | "callFileStatement" | null,
): string | null {
  if (transfer !== "callFileStatement")
    return project.projectFiles.nearest(
      path,
      (known) => transfer === null || !project.declarationsOnly.has(known),
    );
  // A global function does not know which file is running.
  if (globalFunction !== null) return null;
  const sourcePath = project.files[file]!.path;
  return project.projectFiles.nearest(path, (known) => known !== sourcePath);
}
