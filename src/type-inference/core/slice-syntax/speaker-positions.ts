import type {
  AssignmentStatement,
  CallExpression,
  Expression,
  PropertyAccessExpression,
  SayParts,
} from "../../../ast.js";
import { expressionParts } from "../../../expression-children.js";
import { copiesPlayerProfile, playerProfileCopyReceiver } from "../../../project-globals.js";
import type { SliceIndex } from "../check-result/slice-index.js";
import {
  EVERY_OPERAND,
  EVERY_STATEMENT_OPERAND,
  NONE,
  type PositionArm,
  type PositionNode,
  type PositionRow,
  type PositionTable,
  positionsTaken,
  refuses,
  takes,
} from "./positions.js";

/** What a speaker arm reads beside a node: the slice's index, and which property stores it takes. */
export interface SpeakerContext {
  readonly index: SliceIndex;
  /** Whether a property store writes fields of speakers the analysis names (`CoreProgram.reachedFields`). */
  readonly fieldStore: (store: AssignmentStatement) => boolean;
}

/**
 * An arm that takes a speaker into a part of a value is marked `part`: a speaker at such an arm starts `toJson`'s walk
 * of its argument (`speakerParts`, `outsideAnswers`), which refuses one that may hold a speaker, as a speaker's start
 * values are not all checked (#4553): of a custom property's, only a literal's cells are (`literalCellRule`, #4557).
 */
type Mark = { readonly part?: true };
export type SpeakerArm<N extends PositionNode = PositionNode> = PositionArm<N, SpeakerContext> &
  Mark;

const intoPart = <N extends PositionNode>(of: SpeakerArm<N>["of"]): SpeakerArm<N> => ({
  takes: true,
  part: true,
  of,
});

const method = (call: CallExpression): PropertyAccessExpression | null =>
  call.callee.kind === "propertyAccessExpression" ? call.callee : null;
const authorArguments = (call: CallExpression, { index }: SpeakerContext): Expression[] =>
  call.arguments.flatMap((argument) =>
    index.calleeOf(argument) === undefined ? [] : [argument.value],
  );
const otherArguments = (call: CallExpression, { index }: SpeakerContext): Expression[] =>
  call.arguments.flatMap((argument) =>
    index.calleeOf(argument) === undefined ? [argument.value] : [],
  );
const COMPARES: ReadonlySet<string> = new Set(["==", "!=", "otherwise"]);

const SAY: PositionRow<SpeakerArm<PositionNode & SayParts>> = {
  text: takes((say) => [say.value]),
  presentation: refuses((say) => [say.presentation]),
  pacing: refuses((say) => [say.pacing === "instant" ? null : say.pacing]),
};

/**
 * Where the route takes a value that may be a speaker (V30 §37), by node kind and position: where V30 copies it naming
 * the same speaker, compares or tests it, shows it, or reads its member (`readsMember` judges the member), and a `field`
 * store's receiver. `toJson`'s argument is none: `outsideAnswers` refuses one that may hold a speaker (#4553).
 */
export const SPEAKER_POSITIONS: PositionTable<SpeakerContext, Mark> = {
  booleanLiteral: NONE,
  nullLiteral: NONE,
  numberLiteral: NONE,
  durationLiteral: NONE,
  regexLiteral: NONE,
  identifier: NONE,
  stringLiteral: { interpolations: refuses((node) => expressionParts(node)) },
  interactionExpression: EVERY_OPERAND,
  sayExpression: SAY,
  showButtonExpression: EVERY_OPERAND,
  showCameraExpression: NONE,
  // (taken where the parentheses are, `positionsTaken`)
  parenthesizedExpression: { inner: refuses((node) => [node.expression]) },
  listLiteral: { elements: intoPart((node) => node.elements) },
  // (V30 §16: a set holds speakers, equal by identity, #5805)
  setLiteral: { elements: intoPart((node) => node.elements) },
  objectLiteral: { members: intoPart((node) => node.properties.map((property) => property.value)) },
  dictLiteral: {
    keys: refuses((node) => node.entries.map((entry) => entry.key)),
    values: intoPart((node) => node.entries.map((entry) => entry.value)),
  },
  // (a member read's: a store's target is no answered expression, `SliceIndex`)
  propertyAccessExpression: { receiver: takes((node) => [node.object]) },
  indexExpression: {
    receiver: refuses((node) => [node.object]),
    index: refuses((node) => [node.index]),
  },
  callExpression: {
    callee: refuses((node) => (method(node) === null ? [node.callee] : [])),
    // (`player.copyFrom(playerProfile)`, the one method a speaker has, V30 §37)
    "the player profile copy's receiver": takes((node) => [playerProfileCopyReceiver(node)]),
    "a method's receiver": refuses((node) =>
      copiesPlayerProfile(node) ? [] : [method(node)?.object ?? null],
    ),
    "an author function's argument": takes(authorArguments),
    "another argument": refuses(otherArguments),
    presentation: refuses((node) => [node.presentation ?? null]),
  },
  showPopupExpression: EVERY_OPERAND,
  importTextExpression: EVERY_OPERAND,
  unaryExpression: EVERY_OPERAND,
  unitExpression: EVERY_OPERAND,
  angleExpression: EVERY_OPERAND,
  binaryExpression: {
    "a comparison's or a fallback's operand": takes((node) =>
      COMPARES.has(node.operator) ? [node.left, node.right] : [],
    ),
    "another operator's operand": refuses((node) =>
      COMPARES.has(node.operator) ? [] : [node.left, node.right],
    ),
  },
  rangeExpression: EVERY_OPERAND,
  playMediaExpression: EVERY_OPERAND,
  typeTestExpression: { value: takes((node) => [node.value]) },
  loadExpression: EVERY_OPERAND,
  tagQueryExpression: EVERY_OPERAND,
  timerExpression: EVERY_OPERAND,
  showPermanentButtonExpression: EVERY_OPERAND,

  letStatement: { "start value": takes((node) => [node.initializer]) },
  // (V30 §37: a speaker's start values follow a global's rules, "earlier globals and speakers", #5805)
  globalStatement: { "start value": takes((node) => [node.initial]) },
  assignmentStatement: {
    "a plain store's value into a name": takes((node) =>
      node.operator === "=" && node.target.kind === "identifier" ? [node.value] : [],
    ),
    "a plain store's value into an element or a dict value": intoPart((node) =>
      node.operator === "=" && node.target.kind === "indexExpression" ? [node.value] : [],
    ),
    "another store's value": refuses((node) =>
      node.operator === "=" && node.target.kind !== "propertyAccessExpression" ? [] : [node.value],
    ),
    "a field store's receiver": takes((node, { fieldStore }) =>
      node.target.kind === "propertyAccessExpression" && fieldStore(node)
        ? [node.target.object]
        : [],
    ),
    "another store's receiver": refuses((node, { fieldStore }) =>
      node.target.kind === "identifier" ||
      (node.target.kind === "propertyAccessExpression" && fieldStore(node))
        ? []
        : [node.target.object],
    ),
    "an element store's index": refuses((node) =>
      node.target.kind === "indexExpression" ? [node.target.index] : [],
    ),
  },
  expressionStatement: { "a discarded value": refuses((node) => [node.expression]) },
  switchStatement: {
    subject: takes((node) => [node.subject]),
    "a case's value": takes((node) => node.cases.flatMap((switchCase) => switchCase.values)),
  },
  speakerDeclaration: {
    "a property's value": takes((node) => node.properties.map((property) => property.value)),
  },
  sayStatement: SAY,
  showButtonStatement: EVERY_STATEMENT_OPERAND,
  waitStatement: EVERY_STATEMENT_OPERAND,
  timerStatement: EVERY_STATEMENT_OPERAND,
  showPermanentButtonStatement: EVERY_STATEMENT_OPERAND,
  playMediaStatement: EVERY_STATEMENT_OPERAND,
  showImageStatement: EVERY_STATEMENT_OPERAND,
  showPopupStatement: EVERY_STATEMENT_OPERAND,
  openUrlStatement: EVERY_STATEMENT_OPERAND,
  exportTextStatement: EVERY_STATEMENT_OPERAND,
  saveStatement: EVERY_STATEMENT_OPERAND,
  deleteStatement: EVERY_STATEMENT_OPERAND,
  ifStatement: EVERY_STATEMENT_OPERAND,
  whileStatement: EVERY_STATEMENT_OPERAND,
  repeatStatement: EVERY_STATEMENT_OPERAND,
  forStatement: EVERY_STATEMENT_OPERAND,
  returnStatement: { value: takes((node) => [node.value]) },
  gotoStatement: EVERY_STATEMENT_OPERAND,
  callFileStatement: EVERY_STATEMENT_OPERAND,
  functionDeclaration: {
    "a parameter's default": takes((node) =>
      node.parameters.map((parameter) => parameter.defaultValue),
    ),
  },
  speakerSetterStatement: NONE,
  hideImageStatement: NONE,
  showCameraStatement: NONE,
  hideCameraStatement: NONE,
  stopAudioStatement: NONE,
  exitStatement: NONE,
  endStatement: NONE,
  labelStatement: NONE,
  breakStatement: NONE,
  continueStatement: NONE,
};

/** The expressions at the positions `SPEAKER_POSITIONS` takes, each through its parentheses. */
export function speakerPositions(context: SpeakerContext): ReadonlySet<Expression> {
  return positionsTaken(SPEAKER_POSITIONS, context.index, context);
}

/** The expressions at the arms marked `part`, each through its parentheses: where a speaker enters a part of a value. */
export function speakerParts(context: SpeakerContext): ReadonlySet<Expression> {
  return positionsTaken(SPEAKER_POSITIONS, context.index, context, (arm) => arm.part === true);
}
