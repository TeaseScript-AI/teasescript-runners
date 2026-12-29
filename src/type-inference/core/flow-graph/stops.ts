import type { Expression, SayParts, Statement, TimerParts } from "../../../ast.js";
import {
  isAskImageCall,
  isFileStoreCall,
  isLockCall,
  isTakePhotoCall,
} from "../../../capture-call.js";
import {
  DURATION_UNIT_MILLISECONDS,
  durationLiteralValue,
  wholeDuration,
} from "../../../duration.js";
import { mediaHandlerBlocks, unwrap } from "../../../expression-children.js";
import { HANDLE_MEMBERS, type HandleContract } from "../../../handle-members.js";
import type { FlowGraph, FlowNode } from "./model.js";

/**
 * What stops the script at a node, so that a block may run there and the host may change what is its own (V30 §13):
 * `wait`, the session may be left waiting (`PlanWaits.waitsAt`); `due`, it goes on, but a block that is due by then may
 * run first (`blockStartAfter`, `src/plan/resume-rows.ts`); `null`, neither. What a call runs is asked at the nodes of its
 * callee.
 */
export type Stop = "wait" | "due" | null;

type StopRule<Syntax> = Stop | ((syntax: Syntax) => Stop);
type StopRules<Syntax extends { readonly kind: string }> = {
  readonly [Kind in Syntax["kind"]]: StopRule<Extract<Syntax, { readonly kind: Kind }>>;
};

const saying = (say: SayParts): Stop => (say.pacing === "instant" ? null : "wait");

/** Only a round that may be 0 long makes the timer's own block due at once. */
const timing = (timer: TimerParts): Stop => {
  if (!timer.async) return "wait";
  return timer.handler === null || positiveLength(timer) ? null : "due";
};

function positiveLength({ duration, unit }: TimerParts): boolean {
  const length = unwrap(duration);
  if (length.kind === "durationLiteral") {
    const value = durationLiteralValue(length);
    return typeof value !== "string" && value.milliseconds > 0;
  }
  return (
    length.kind === "numberLiteral" &&
    unit !== null &&
    wholeDuration(length.value * DURATION_UNIT_MILLISECONDS[unit]).milliseconds > 0
  );
}

/** A store into one of these, or a call of one of these, on a timer or media may end its round or its playback. */
const HANDLES: readonly HandleContract[] = [HANDLE_MEMBERS.timer, HANDLE_MEMBERS.media];
const HANDLE_STORES: ReadonlySet<string> = new Set(
  HANDLES.flatMap(({ properties }) =>
    Object.keys(properties).filter((name) => properties[name]!.assign !== undefined),
  ),
);
const HANDLE_METHODS: ReadonlySet<string> = new Set(
  HANDLES.flatMap(({ methods }) => Object.keys(methods)),
);

/** After a play's wait, its own blocks start only once its handle is stored (V30, Cues; `storeOfPlay`). */
const storing = (value: Expression): Stop => {
  const play = unwrap(value);
  return play.kind === "playMediaExpression" && mediaHandlerBlocks(play).length > 0 ? "due" : null;
};

const STATEMENTS: StopRules<Statement> = {
  speakerDeclaration: null,
  speakerSetterStatement: null,
  sayStatement: saying,
  showButtonStatement: "wait",
  waitStatement: "wait",
  timerStatement: timing,
  // (the video it replaces first commits its playback, which can finish it)
  showImageStatement: "due",
  hideImageStatement: "due",
  showCameraStatement: null,
  hideCameraStatement: null,
  showPopupStatement: "wait",
  exportTextStatement: "wait",
  showPermanentButtonStatement: null,
  playMediaStatement: "wait",
  stopAudioStatement: "due",
  saveStatement: "wait",
  deleteStatement: "wait",
  exitStatement: null,
  endStatement: null,
  labelStatement: null,
  gotoStatement: null,
  callFileStatement: null,
  letStatement: ({ initializer }) => storing(initializer),
  globalStatement: null,
  assignmentStatement: ({ target, operator, value }) =>
    target.kind === "propertyAccessExpression" && HANDLE_STORES.has(target.property.name)
      ? "due"
      : operator === "="
        ? storing(value)
        : null,
  ifStatement: null,
  switchStatement: null,
  repeatStatement: null,
  forStatement: null,
  whileStatement: null,
  breakStatement: null,
  continueStatement: null,
  functionDeclaration: null,
  returnStatement: null,
  expressionStatement: null,
};

const EXPRESSIONS: StopRules<Expression> = {
  identifier: null,
  booleanLiteral: null,
  nullLiteral: null,
  numberLiteral: null,
  durationLiteral: null,
  unitExpression: null,
  angleExpression: null,
  stringLiteral: null,
  regexLiteral: null,
  listLiteral: null,
  objectLiteral: null,
  setLiteral: null,
  dictLiteral: null,
  parenthesizedExpression: null,
  propertyAccessExpression: null,
  indexExpression: null,
  callExpression: (call) => {
    if (isTakePhotoCall(call) || isAskImageCall(call) || isFileStoreCall(call) || isLockCall(call))
      return "wait";
    const callee = unwrap(call.callee);
    return callee.kind === "propertyAccessExpression" && HANDLE_METHODS.has(callee.property.name)
      ? "due"
      : null;
  },
  unaryExpression: null,
  binaryExpression: null,
  rangeExpression: null,
  interactionExpression: "wait",
  sayExpression: saying,
  showButtonExpression: "wait",
  showPopupExpression: "wait",
  timerExpression: timing,
  playMediaExpression: "wait",
  showCameraExpression: null,
  showPermanentButtonExpression: null,
  loadExpression: null,
  importTextExpression: "wait",
  tagQueryExpression: null,
  typeTestExpression: null,
};

/** The rule of a form, by its kind; a form the table does not hold is a stop. */
function ruled<Syntax extends { readonly kind: string }>(
  rules: Readonly<Record<string, StopRule<never>>>,
  syntax: Syntax,
): Stop {
  if (!Object.hasOwn(rules, syntax.kind)) return "wait";
  const rule = rules[syntax.kind]!;
  // EVIDENCE: invariant: `StopRules` gives each kind's row the syntax of that kind.
  return typeof rule === "function" ? (rule as (syntax: Syntax) => Stop)(syntax) : rule;
}

/** What the form at `node` itself does, after its parts. */
function ownStop(node: FlowNode): Stop {
  if (node.kind === "statement" && node.statement !== undefined)
    return ruled(STATEMENTS, node.statement);
  if (node.kind === "expression" && node.expression !== undefined)
    return ruled(EXPRESSIONS, node.expression);
  return null;
}

/** A step no block interrupts: one due meanwhile begins once the step's result is taken (`takersOfHeldResults`). */
function holdsBlocks(expression: Expression): boolean {
  return isTakePhotoCall(expression) || isFileStoreCall(expression) || isLockCall(expression);
}

/**
 * Every node where a block may run, with why. One that an expression made due begins only once what the expression is a
 * part of is done, after its store, its choice or its way into a callee (`blockStartAfter`). Which values on the way
 * there get an instruction of their own only the lowering knows, so each of them may be that end too.
 */
export function stopsOf(
  flow: Pick<FlowGraph, "nodes" | "successors" | "isDeadEdge" | "sites" | "skippedInto">,
): ReadonlyMap<FlowNode, "wait" | "due"> {
  const stops = new Map<FlowNode, "wait" | "due">();
  const pending: FlowNode[] = [];
  for (const node of flow.nodes) {
    const stop = ownStop(node);
    if (stop === null) continue;
    stops.set(node, stop);
    if (node.kind !== "expression" || node.expression === undefined) continue;
    if (stop === "due" || holdsBlocks(node.expression)) pending.push(node);
  }
  const entering = new Set(flow.sites.map(({ callIn }) => callIn));
  const met = new Set<FlowNode>();
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (met.has(at)) continue;
    met.add(at);
    const skippedInto = flow.skippedInto.get(at);
    for (const next of skippedInto === undefined ? flow.successors(at) : [skippedInto]) {
      if (flow.isDeadEdge(at, next) || stops.get(next) === "wait") continue;
      const part = entering.has(next) ? "end" : PARTS[next.kind];
      if (part === "value" || part === "end") stops.set(next, "due");
      if (part === "value" || part === "inside") pending.push(next);
    }
  }
  return stops;
}

/**
 * What a node of each kind is to an instruction under way: a `value` of it, which may be one of its own; `inside` it,
 * before a value is there; its `end`; or `apart`, where none can be under way.
 */
const PARTS: Readonly<Record<FlowNode["kind"], "value" | "inside" | "end" | "apart">> = {
  expression: "value",
  "default-probe": "value",
  "default-accepted": "value",
  "target-prepared": "value",
  // (a call that enters code of the script is an end: `stopsOf`)
  "call-in": "inside",
  "loop-head": "inside",
  branch: "end",
  "loop-body": "end",
  "loop-exit": "end",
  parameter: "end",
  statement: "end",
  join: "apart",
  "call-out": "apart",
  "program-entry": "apart",
  "program-end": "apart",
  "startup-entry": "apart",
  "startup-exit": "apart",
  "file-entry": "apart",
  "file-exit": "apart",
  "function-entry": "apart",
  "function-exit": "apart",
  "function-void": "apart",
  "handler-entry": "apart",
  "handler-exit": "apart",
};
