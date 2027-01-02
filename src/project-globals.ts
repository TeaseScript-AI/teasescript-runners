import type {
  CallExpression,
  Expression,
  ExpressionStatement,
  GlobalStatement,
  Identifier,
  Program,
  SpeakerDeclaration,
  Statement,
  TagQueryExpression,
} from "./ast.js";
import { isTakePhotoCall } from "./capture-call.js";
import { isPlayerProfile, unwrap } from "./expression-children.js";
import { type SyntaxNode, syntaxNodes } from "./parser/syntax-nodes.js";
import { createSourcePosition, createSourceSpan } from "./source.js";
import { PLAYER } from "./speaker-terms.js";

/** A declaration that a session initializes before its story runs: a global or a speaker (ADR 0022 §6). */
export interface SessionDeclaration {
  /** The index of its file in project order: `main.tease` first, then the others by path. */
  readonly file: number;
  readonly declaration: GlobalStatement | SpeakerDeclaration;
}

const START = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(0, 0, 0));

/**
 * The built-in speaker `player` (V30 §37), which a session sets up first, without properties, as a speaker that
 * `main.tease` declares at its start; no script declares it. Only code that names `player` can reach it, so a project
 * that never names it does not set it up.
 */
export const PLAYER_DECLARATION: SpeakerDeclaration = Object.freeze({
  kind: "speakerDeclaration",
  name: Object.freeze({ kind: "identifier", name: PLAYER, span: START }),
  properties: Object.freeze([]),
  span: START,
});

/** What a file holds for the session start, found in one walk over it (see {@link fileSurvey}). */
interface FileSurvey {
  /** Its globals and speakers by source position, behind the constants of its enums (`bindEnums`). */
  readonly declarations: readonly (GlobalStatement | SpeakerDeclaration)[];
  readonly namesPlayer: boolean;
  /** Its first `player.copyFrom(playerProfile)` statement in walk order: its call. */
  readonly playerProfileCopy: CallExpression | undefined;
  readonly setsDefaultSpeaker: boolean;
  /** Its tag queries, and its `takePhoto` calls with arguments, whose photos join the image catalog (ADR 0023). */
  readonly tagSites: readonly (TagQueryExpression | CallExpression)[];
}

/** The survey of each file, so a compile walks a file once for all its validations, checks, and its lowering. */
const surveys = new WeakMap<Program, FileSurvey>();

function fileSurvey(program: Program): FileSurvey {
  const known = surveys.get(program);
  if (known !== undefined) return known;
  const declarations: (GlobalStatement | SpeakerDeclaration)[] = [];
  let namesPlayer = false;
  let copy: CallExpression | undefined;
  let setsDefault = false;
  const tagSites: (TagQueryExpression | CallExpression)[] = [];
  someNode(program, (node) => {
    if (node.kind === "globalStatement" || node.kind === "speakerDeclaration")
      // EVIDENCE: invariant: the parser gives these two kinds only to global and speaker declarations.
      declarations.push(node as GlobalStatement | SpeakerDeclaration);
    else if (node.kind === "identifier")
      // EVIDENCE: invariant: the parser gives this kind only to identifiers, each with its name.
      namesPlayer ||= (node as Identifier).name === PLAYER;
    else if (node.kind === "speakerSetterStatement") setsDefault = true;
    else if (node.kind === "expressionStatement" && copy === undefined) {
      // EVIDENCE: invariant: the parser gives this kind only to expression statements.
      const { expression } = node as ExpressionStatement;
      if (copiesPlayerProfile(expression)) copy = expression;
    } else if (node.kind === "callExpression") {
      // EVIDENCE: invariant: the parser gives this kind only to calls.
      const call = node as CallExpression;
      if (call.arguments.length > 0 && isTakePhotoCall(call)) tagSites.push(call);
    } else if (node.kind === "tagQueryExpression")
      // EVIDENCE: invariant: the parser gives this kind only to tag queries.
      tagSites.push(node as TagQueryExpression);
    return false;
  });
  const isOfEnum = (each: GlobalStatement | SpeakerDeclaration): boolean =>
    each.kind === "globalStatement" && each.ofEnum !== undefined;
  const survey: FileSurvey = Object.freeze({
    declarations: Object.freeze(
      declarations.sort(
        (left, right) =>
          Number(isOfEnum(right)) - Number(isOfEnum(left)) ||
          left.span.start.offset - right.span.start.offset,
      ),
    ),
    namesPlayer,
    playerProfileCopy: copy,
    setsDefaultSpeaker: setsDefault,
    tagSites: Object.freeze(tagSites),
  });
  surveys.set(program, survey);
  return survey;
}

/**
 * The globals and speakers of a project, in the order a session initializes them: the built-in `player` when a file
 * names it, then those of the files by file and source position. They may stand anywhere, also inside blocks,
 * functions, and timer or media blocks.
 */
export function sessionDeclarations(programs: readonly Program[]): readonly SessionDeclaration[] {
  const surveyed = programs.map(fileSurvey);
  const declared = surveyed.flatMap(({ declarations }, file) =>
    declarations.map((declaration) => ({ file, declaration })),
  );
  return surveyed.some((survey) => survey.namesPlayer)
    ? [{ file: 0, declaration: PLAYER_DECLARATION }, ...declared]
    : declared;
}

/** The speakers' names of a project: `player` and each one it declares, wherever (V30 §37). */
export function projectSpeakerNames(programs: readonly Program[]): ReadonlySet<string> {
  return new Set([
    PLAYER,
    ...sessionDeclarations(programs).flatMap(({ declaration }) =>
      declaration.kind === "speakerDeclaration" ? [declaration.name.name] : [],
    ),
  ]);
}

/**
 * The receiver as written of `player.copyFrom(playerProfile)`, the one form of `copyFrom` (V30 §37), with any part in
 * parentheses, which group without making a value (V30 §5); `null` for any other expression.
 */
export function playerProfileCopyReceiver(expression: Expression): Expression | null {
  if (expression.kind !== "callExpression" || expression.arguments.length !== 1) return null;
  const callee = unwrap(expression.callee);
  const argument = expression.arguments[0]!;
  if (callee.kind !== "propertyAccessExpression" || callee.property.name !== "copyFrom")
    return null;
  const receiver = unwrap(callee.object);
  return receiver.kind === "identifier" &&
    receiver.name === PLAYER &&
    argument.kind === "positionalArgument" &&
    isPlayerProfile(argument.value)
    ? callee.object
    : null;
}

export function copiesPlayerProfile(expression: Expression): expression is CallExpression {
  return playerProfileCopyReceiver(expression) !== null;
}

/**
 * A `player.copyFrom(playerProfile)` statement in a file of the project, wherever it stands, or `undefined` without
 * one: its call.
 */
export function playerProfileCopy(programs: readonly Program[]): CallExpression | undefined {
  for (const program of programs) {
    const copy = fileSurvey(program).playerProfileCopy;
    if (copy !== undefined) return copy;
  }
  return undefined;
}

/** Whether a statement of the project sets the default speaker, as `speaker vera` does, wherever it stands. */
export function setsDefaultSpeaker(programs: readonly Program[]): boolean {
  return programs.some((program) => fileSurvey(program).setsDefaultSpeaker);
}

/** Whether a photo that the project takes may join the image catalog. */
export function capturesTaggedPhotos(programs: readonly Program[]): boolean {
  return programs.some((program) =>
    fileSurvey(program).tagSites.some(({ kind }) => kind === "callExpression"),
  );
}

/** The tag queries of `program`, and its `takePhoto` calls with arguments. */
export function tagSites(program: Program): readonly (TagQueryExpression | CallExpression)[] {
  return fileSurvey(program).tagSites;
}

/** Whether `test` holds for a record that {@link syntaxNodes} finds in `program`, which it asks until one does. */
export function someNode(program: Program, test: (node: SyntaxNode) => boolean): boolean {
  for (const node of syntaxNodes(program)) if (test(node)) return true;
  return false;
}

/**
 * Whether a top-level statement runs anything where it stands. A speaker, or a global without `default:`, is set up at
 * the start of the session instead; a function only runs when called, a label only names a place, and what holds an
 * enum's data never runs (`bindEnums`).
 */
export function runsOnItsOwn(statement: Statement): boolean {
  return !(
    statement.kind === "functionDeclaration" ||
    statement.kind === "speakerDeclaration" ||
    statement.kind === "labelStatement" ||
    (statement.kind === "globalStatement" && statement.assignment === null) ||
    (statement.kind === "letStatement" && statement.ofEnum !== undefined)
  );
}
