import type { Block, Expression, Identifier, LetStatement, Statement } from "../ast.js";
import { isDictMethod } from "../dict-operations.js";
import { expressionChildren } from "../expression-children.js";
import { isAnyHandleMethod } from "../handle-members.js";
import { COMMANDS } from "../language-facts.js";
import { isListMethod } from "../list-methods.js";
import { nearestEngineName } from "../nearest-name.js";
import type { SemanticValidator } from "../semantic.js";
import type { SourceSpan } from "../source.js";
import { PLAYER } from "../speaker-terms.js";
import { isTemporalMethod } from "../temporal-builtins.js";
import { isTextMethod } from "../text-operations.js";
import type { FileNameKind, VariableDeclaration } from "./project-names.js";
import { isConstant, type Binding, type SemanticScope } from "./scope.js";

type NamedKind =
  "variable" | "function" | "enum" | "speaker" | "label" | "file" | "command" | "profile" | "value";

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

export function functionValueMessage(name: string, startValue: boolean): string {
  return startValue
    ? `Function '${name}' is not a first-class runtime value.`
    : `'${name}' is a function, not a value, so nothing can hold the function to run later. To run the function at this place and use what it returns, write parentheses directly after its name, with the values it takes between them. If the function ends without returning a value, the call gives null. To run it only for what it does, write the call on a line of its own.`;
}

/** A refused declaration makes advice to call the built-in ambiguous (#8114). */
export function builtinValueMessage(
  validator: SemanticValidator,
  name: string,
  startValue: boolean,
): string {
  if (startValue || validator.project.declares(validator.file, name))
    return `Builtin '${name}' is not a first-class runtime value.`;
  return CALLED_COMMANDS.get(name) === false
    ? `'${name}' is a command, not a value. It gives no value, so it stands on a line of its own.`
    : `'${name}' is a built-in function, not a value, so nothing can hold the function to run later. To run the function at this place and use what it gives, write parentheses directly after its name, with the values it takes between them.`;
}

export function newVariableHelp(name: string, isProtected: boolean): string {
  return `${
    isProtected
      ? ` '${name}' is a protected TeaseScript name, so a new variable needs another name.`
      : ""
  } For a new variable, write 'let' before its name once, with a start value after '=', on a line that runs before every use. Each time that line runs, the variable gets its start value again. Declared with 'global' instead, the variable keeps its value. A variable declared with 'let' inside a block or function is known only there.`;
}

export const PART_THAT_COMES_BACK = "For a part that comes back, use a function.";

function onLine(declared: SourceSpan, use: SourceSpan): string {
  return declared.start.line === use.start.line
    ? "on this line"
    : `on line ${declared.start.line + 1}`;
}

function holds({ span }: { readonly span: SourceSpan }, place: SourceSpan): boolean {
  return span.start.offset <= place.start.offset && place.start.offset < span.end.offset;
}

/** Whether the declaration becomes an assignment without its `let`. */
function isPlainLet({ constant, typeAnnotation }: LetStatement): boolean {
  return !constant && typeAnnotation === null;
}

/** Where the file declares the variable `name`, once and out of reach at `use`, and why `use` does not know it. */
export function declaredElsewhere(
  validator: SemanticValidator,
  name: string,
  use: SourceSpan,
): string {
  const declared = validator.project.onlyDeclaration(validator.file, name);
  // The declaration of a protected name has an error of its own.
  if (declared === null || validator.isProtected(name)) return "";
  return whereDeclared(name, declared, use);
}

function whereDeclared(name: string, declared: VariableDeclaration, use: SourceSpan): string {
  const { node, span, block } = declared;
  const line = onLine(span, use);
  if (node.kind === "letStatement" && (block === null || holds(block, use)))
    return ` '${name}' is declared ${line}${holds(node, use) ? "" : ", below this line"}. Only what stands below its declaration knows it.`;
  // A default can use an earlier parameter, so the function's body is not all that knows it.
  if (node.kind === "functionDeclaration" && holds(node, use)) return "";
  return ` '${name}' is declared ${line}, and only the block, loop or function around it knows it.`;
}

const FIXED_VALUES: ReadonlySet<Expression["kind"]> = new Set<Expression["kind"]>([
  "booleanLiteral",
  "nullLiteral",
  "numberLiteral",
  "durationLiteral",
  "stringLiteral",
  "listLiteral",
  "setLiteral",
  "objectLiteral",
  "dictLiteral",
  "parenthesizedExpression",
  "unaryExpression",
  "binaryExpression",
  "rangeExpression",
]);

/** Whether an expression has the same value wherever it stands: it reads nothing, calls nothing and asks nothing. */
function isFixedValue(expression: Expression): boolean {
  const work = [expression];
  for (let current = work.pop(); current !== undefined; current = work.pop()) {
    if (!FIXED_VALUES.has(current.kind)) return false;
    for (const child of expressionChildren(current)) work.push(child);
  }
  return true;
}

const BELOW_BLOCK = {
  timer: "this timer, and its block",
  button: "this button, and its block",
  media: "this block's sound or video, and the block",
} as const;

/** Where a block of the kind `owner` runs: in or as `block`, which the top-level statement `creator` creates. */
interface BlockPlace {
  readonly owner: keyof typeof BELOW_BLOCK;
  readonly block: Block;
  readonly creator: Statement;
}

/** The declaration in `block` that `use` stands too early for: a variable that the block has not yet where `use` is. */
export function ownDeclaration(
  { project, file }: SemanticValidator,
  { name, span: use }: Identifier,
  block: Block,
): VariableDeclaration | undefined {
  return project
    .variableDeclarations(file, name)
    .find(
      (declared) =>
        declared.block !== null && holds(block, declared.span) && holds(declared.block, use),
    );
}

/**
 * Why a block does not see `use`, which its file declares below it in `later` (V30 §14), and what compiles and keeps the
 * story: to move `later`, unless that changes its value, code between has the name itself, or a goto to a label above it
 * runs it again, since the code between then finds the last round's value; else a function. Where the block declares the
 * name itself around `use`, that is the variable it does not know yet.
 */
export function laterVariableMessage(
  validator: SemanticValidator,
  use: Identifier,
  unknown: string,
  later: LetStatement,
  { owner, block, creator }: BlockPlace,
): string {
  const { project, file } = validator;
  const { name } = use;
  const own = ownDeclaration(validator, use, block);
  if (own !== undefined) return `${unknown}${whereDeclared(name, own, use.span)}`;
  const declarations = project.variableDeclarations(file, name);
  const isBetween = ({ start }: SourceSpan): boolean =>
    creator.span.start.offset <= start.offset && start.offset < later.span.start.offset;
  const moves =
    isFixedValue(later.initializer) &&
    !declarations.some(({ span }) => isBetween(span)) &&
    !project.files[file]!.program.statements.some(
      ({ kind, span }) => kind === "labelStatement" && span.start.offset < later.span.start.offset,
    );
  return `'${name}' is declared below ${BELOW_BLOCK[owner]} sees only the variables declared above it. ${
    moves
      ? `Move '${later.constant ? "const" : "let"} ${name}' to just above line ${creator.span.start.line + 1}.`
      : `Use '${name}' in a function that the block calls: a function sees every variable of its file.`
  }`;
}

/** Why a declaration at `place` cannot take `name`, which `first` has there; `statement` is its `let` or `const`. */
export function nameInUseMessage(
  name: string,
  first: Binding,
  place: SourceSpan,
  statement: LetStatement | null,
): string {
  const declared = first.site ?? first.declaration ?? first.enum;
  // A host's global and the handle that a media block has of its own media have no line.
  if (declared === undefined) return `Declaration '${name}' duplicates a visible name.`;
  const { span } =
    declared.kind === "identifier"
      ? declared
      : declared.kind === "forStatement"
        ? declared.variable
        : declared.name;
  return `'${name}' is already declared ${onLine(span, place)}. ${
    first.kind === "variable" && !isConstant(first) && statement !== null && isPlainLet(statement)
      ? "To give it another value, leave out 'let'. For a second variable, choose another name."
      : "Choose another name."
  }`;
}

/** What a name is where the file has a label of it: no transfer reaches a label from a global function. */
export function labelHelp(validator: SemanticValidator, name: string): string {
  return validator.globalFunction === null && validator.labels.has(name)
    ? ` '${name}' is a label of this file. A 'goto' with only the name of the label, without quotes or parentheses, continues there and does not come back. ${PART_THAT_COMES_BACK}`
    : "";
}

export function fileNameHelp(
  validator: SemanticValidator,
  kind: FileNameKind,
  name: string,
): string {
  const path = validator.project.otherFileWith(kind, name, validator.file);
  if (path === null) return "";
  return kind === "function"
    ? ` '${path}' has a function '${name}' of its own, which no other file can call. To call that function here, declare it there as a 'global function' with a name that no other variable, parameter, function or speaker in the project uses. It cannot use the variables and functions that only its own file has.`
    : ` '${path}' has a variable '${name}' of its own, which no other file can use. To use that variable here, declare it there with 'global' and a name that no other variable, parameter, function or speaker in the project uses. A 'global' gets its start value once, when the session starts. A value that '${path}' sets each time it runs needs an assignment there, and other files read that value only after the assignment has run.`;
}

/**
 * Why a `goto` or `call` cannot go to `name`, which is no label of the file but a variable or function in reach, or for
 * a `call` an enum. `null` where there is no such thing. Whether the variable holds a reference or a path there is not
 * known, so the message says what each needs.
 */
export function otherTargetMessage(
  validator: SemanticValidator,
  name: string,
  transfer: "gotoStatement" | "callFileStatement",
  scope: SemanticScope,
): string | null {
  const kind = (scope.lookup(name) ?? validator.laterVariable(name))?.kind;
  if (kind === "enum" && transfer === "callFileStatement")
    return `A 'call' starts another file, at its top, and '${name}' is an enum. Write the path of the file, as in 'call "scenes/evening.tease"'.`;
  if (kind === undefined || kind === "speaker" || kind === "enum") return null;
  const keyword = transfer === "gotoStatement" ? "goto" : "call";
  const labels = keyword === "goto" && validator.globalFunction === null;
  const problem =
    keyword === "goto"
      ? `This file has no label '${name}'.`
      : "A 'call' starts another file, at its top.";
  const what =
    kind === "function"
      ? ` '${name}' is a function. To run the function, write its name and parentheses without '${keyword}', with the values it takes between them. When the function returns, the script goes on after that call. To use a script reference that the function returns as the target, put the call in parentheses, as in '${keyword} (pick())'.`
      : ` '${name}' is a variable. If it holds the path of a file, write it in 'script', as in '${keyword} script(path)'. If it holds a script reference, write it in parentheses, as in '${keyword} (next)'. A label cannot be kept in a variable.${labels ? " To choose between labels, write an 'if' with a 'goto' for each." : ""}`;
  return `${problem}${labels ? labelQuestion(validator, name) : ""}${what}`;
}

function labelQuestion(validator: SemanticValidator, name: string): string {
  return question(
    "label",
    validator.labelNames.nearest(name, () => true),
  );
}

export function unknownLabelMessage(validator: SemanticValidator, name: string): string {
  const asked = labelQuestion(validator, name);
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
      ? `${question("label", path)} A label is written without quotes.`
      : fileQuestion(validator, path, transfer);
  return problem === null
    ? `The project has no file '${path}'.${asked || ' Paths start at the package root, such as "rooms/hall.tease".'}`
    : `'${path}' is not a package file path: ${problem}.${asked}`;
}

/** " Did you mean the file '…'?" for the file near `path` that `transfer` can start, or nothing without one. */
export function fileQuestion(
  validator: SemanticValidator,
  path: string,
  transfer: "gotoStatement" | "callFileStatement" | null,
): string {
  return question("file", nearestTarget(validator, path, transfer));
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
