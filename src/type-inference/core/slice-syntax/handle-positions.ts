import type {
  AssignmentStatement,
  CallExpression,
  Expression,
  PropertyAccessExpression,
  SayParts,
  Statement,
} from "../../../ast.js";
import { isConversion } from "../../../conversions.js";
import { expressionParts } from "../../../expression-children.js";
import {
  HANDLE_MEMBERS,
  type HandleContract,
  type HandleKind,
  handleProperty,
  type HandleValueType,
  isAssignableHandleProperty,
  kindsWithProperty,
} from "../../../handle-members.js";
import type { SliceIndex } from "../check-result/slice-index.js";
import { fits } from "../admission/kinds.js";
import { type Item, type ItemTag, onlyHandles } from "../items.js";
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

/** One position of a node kind: the expressions standing there, and whether the route takes a handle there. */
export type HandleArm<N extends PositionNode = PositionNode> = PositionArm<N, SliceIndex>;

/** A statement that stores into a property by its name. */
export type PropertyStore = AssignmentStatement & { readonly target: PropertyAccessExpression };

/** Whether a property has a name that some kind of handle can be assigned (`HANDLE_MEMBERS`). */
export function assignableName(name: string): boolean {
  return kindsWithProperty(name, (property) => property.assign !== undefined).length > 0;
}

/** A store into a property whose name some kind of handle can be assigned. */
export function handleStore(statement: Statement): statement is PropertyStore {
  return (
    statement.kind === "assignmentStatement" &&
    statement.target.kind === "propertyAccessExpression" &&
    assignableName(statement.target.property.name)
  );
}

/** A store with `=` or `+=` into a property a message handle can be assigned (V30 §37: its `text`). */
export function messageStore(statement: Statement): statement is PropertyStore {
  return (
    statement.kind === "assignmentStatement" &&
    (statement.operator === "=" || statement.operator === "+=") &&
    statement.target.kind === "propertyAccessExpression" &&
    isAssignableHandleProperty("messageHandle", statement.target.property.name)
  );
}

/** Whether a receiver's kinds are message handles and nothing else but `null` (an `empty` kind is no value). */
export function handlesAlone(kinds: readonly string[]): boolean {
  return (
    kinds.includes("messageHandle") &&
    kinds.every((kind) => kind === "messageHandle" || kind === "null" || kind === "empty")
  );
}

/**
 * A handle kind a store into `name` reaches, where the receiver holds handles that can all be assigned it and nothing
 * else (`onlyHandles`); else `null`. Kinds that share an assignable property give it one type.
 */
export function storedHandle(receiver: readonly Item[], name: string): HandleKind | null {
  const handles = onlyHandles(receiver);
  return handles?.every((kind) => isAssignableHandleProperty(kind, name)) ? handles[0]! : null;
}

/**
 * The handle kinds of a receiver that holds nothing else but `null` (`onlyHandles`), where they surely lack `member`: an
 * element (`[i]`), which no handle has, or a property (`.name`) that its one kind does not have to read, or a script
 * cannot `store` into. Else `null`: also for a value read under a test of its path (`guarded`), on which no consumer
 * errs, or past one that may keep it out (`barred`), for several kinds at a property, and for one V30 gives the kind
 * that is not built.
 */
export function handlesWithout(
  receiver: readonly Item[],
  member: string,
  use: "read" | "store",
): readonly HandleKind[] | null {
  const kinds = [...new Set(onlyHandles(receiver))];
  const [kind] = kinds;
  if (kind === undefined || receiver.some((item) => item.guarded === true || item.barred === true))
    return null;
  if (member === "[i]") return kinds;
  if (kinds.length > 1 || !member.startsWith(".")) return null;
  const name = member.slice(1);
  const { unbuilt }: HandleContract = HANDLE_MEMBERS[kind];
  if (unbuilt?.includes(name) === true) return null;
  const property = handleProperty(kind, name);
  return (use === "read" ? property : property?.assign) === undefined ? kinds : null;
}

/** Whether a value's kinds show it to be of `type`: some kind, and every one known fits it (`empty` is no value). */
export function shownAs(kinds: readonly ItemTag[], type: HandleValueType): boolean {
  const values = kinds.filter((kind) => kind !== "empty");
  return values.length > 0 && values.every((kind) => kind !== "unknown" && fits(kind, type, true));
}

const method = (call: CallExpression): PropertyAccessExpression | null =>
  call.callee.kind === "propertyAccessExpression" ? call.callee : null;
const conversion = (call: CallExpression): boolean =>
  call.callee.kind === "identifier" && isConversion(call.callee.name);
const values = (call: CallExpression): readonly Expression[] =>
  call.arguments.map((argument) => argument.value);
/** How many of a conversion's arguments are its value: its first, where it is positional. */
const valueCount = (call: CallExpression): number =>
  conversion(call) && call.arguments[0]?.kind === "positionalArgument" ? 1 : 0;

const SAY: PositionRow<HandleArm<PositionNode & SayParts>> = {
  text: takes((say) => [say.value]),
  presentation: refuses((say) => [say.presentation]),
  pacing: refuses((say) => [say.pacing === "instant" ? null : say.pacing]),
};

/**
 * Where the route takes a value that may be a message handle (#4478), by node kind and position: where V30 §37 copies it
 * naming the same message, compares, tests or shows it, or gives the analysis's error V30 gives there (an operator, a
 * condition, a conversion, a save, a load's default); a member read's receiver, a method call's, and a `messageStore`'s.
 * Every other position keeps the refusal.
 */
export const HANDLE_POSITIONS: PositionTable<SliceIndex> = {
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
  // (taken where the parentheses are, `handlePositions`)
  parenthesizedExpression: { inner: refuses((node) => [node.expression]) },
  listLiteral: { elements: takes((node) => node.elements) },
  setLiteral: { elements: takes((node) => node.elements) },
  objectLiteral: {
    members: takes((node, index) =>
      index.isPresentation(node) ? [] : node.properties.map((property) => property.value),
    ),
    "presentation options": refuses((node, index) =>
      index.isPresentation(node) ? node.properties.map((property) => property.value) : [],
    ),
  },
  dictLiteral: {
    keys: refuses((node) => node.entries.map((entry) => entry.key)),
    values: takes((node) => node.entries.map((entry) => entry.value)),
  },
  propertyAccessExpression: { receiver: takes((node) => [node.object]) },
  indexExpression: {
    receiver: refuses((node) => [node.object]),
    index: refuses((node) => [node.index]),
  },
  callExpression: {
    callee: refuses((node) => (method(node) === null ? [node.callee] : [])),
    "a method's receiver": takes((node) => [method(node)?.object ?? null]),
    "an author function's argument": takes((node, index) =>
      index.authorOf(node) === undefined ? [] : values(node),
    ),
    "a method's argument": takes((node) => (method(node) === null ? [] : values(node))),
    "a conversion's value": takes((node) => values(node).slice(0, valueCount(node))),
    "another function's argument": refuses((node, index) =>
      method(node) !== null || index.authorOf(node) !== undefined
        ? []
        : values(node).slice(valueCount(node)),
    ),
    presentation: refuses((node) => [node.presentation ?? null]),
  },
  showPopupExpression: EVERY_OPERAND,
  importTextExpression: EVERY_OPERAND,
  unaryExpression: { operand: takes((node) => [node.operand]) },
  unitExpression: EVERY_OPERAND,
  angleExpression: EVERY_OPERAND,
  binaryExpression: { left: takes((node) => [node.left]), right: takes((node) => [node.right]) },
  rangeExpression: EVERY_OPERAND,
  playMediaExpression: EVERY_OPERAND,
  typeTestExpression: { value: takes((node) => [node.value]) },
  loadExpression: {
    key: refuses((node) => [node.key]),
    default: takes((node) => [node.defaultValue]),
  },
  tagQueryExpression: EVERY_OPERAND,
  timerExpression: EVERY_OPERAND,
  showPermanentButtonExpression: EVERY_OPERAND,

  letStatement: { "start value": takes((node) => [node.initializer]) },
  assignmentStatement: {
    "a plain store's value": takes((node) => (node.operator === "=" ? [node.value] : [])),
    // (a handle that `+=` or `-=` combines gives the operator's error, as its twin `s += line` does, V30 §37)
    "a compound store's value": takes((node) => (node.operator === "=" ? [] : [node.value])),
    "a text store's receiver": takes((node) => (messageStore(node) ? [node.target.object] : [])),
    // (a `-=` into `text` gives the operator's error, a store into another member the run's check, V30 §37)
    "another store's receiver": takes((node) =>
      node.target.kind === "identifier" || messageStore(node) ? [] : [node.target.object],
    ),
    "an element store's index": refuses((node) =>
      node.target.kind === "indexExpression" ? [node.target.index] : [],
    ),
  },
  // (a discarded call's result, as `refs.removeFirst()`: the statement drops it, V30 §37)
  expressionStatement: { "a discarded value": takes((node) => [node.expression]) },
  // (a switch tests its subject as `is` and `==` do, V30 §32; a case value is a literal, a numeric range or a speaker)
  switchStatement: {
    subject: takes((node) => [node.subject]),
    "case values": refuses((node) => node.cases.flatMap((switchCase) => switchCase.values)),
  },
  speakerDeclaration: EVERY_STATEMENT_OPERAND,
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
  saveStatement: { value: takes((node) => [node.value]), key: refuses((node) => [node.key]) },
  deleteStatement: EVERY_STATEMENT_OPERAND,
  ifStatement: { condition: takes((node) => [node.condition]) },
  whileStatement: { condition: takes((node) => [node.condition]) },
  repeatStatement: EVERY_STATEMENT_OPERAND,
  forStatement: EVERY_STATEMENT_OPERAND,
  returnStatement: { value: takes((node) => [node.value]) },
  gotoStatement: EVERY_STATEMENT_OPERAND,
  callFileStatement: EVERY_STATEMENT_OPERAND,
  // (a start value cannot say, V30 §37, and reads no local)
  globalStatement: NONE,
  // (a default cannot say either, but may read a global or an earlier parameter that holds a handle)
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

/** The expressions at the positions `HANDLE_POSITIONS` takes, on the identity view, each through its parentheses. */
export function handlePositions(index: SliceIndex): ReadonlySet<Expression> {
  return positionsTaken(HANDLE_POSITIONS, index, index);
}
