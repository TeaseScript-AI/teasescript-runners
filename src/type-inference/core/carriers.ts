import type { PlaceId } from "../graph.js";
import { choiceLabels, defaultOf, REFERENCE } from "./contract.js";
import { keptSteps } from "./budget.js";
import { SELECTED_TEXT, SELECTED_VALUE } from "./definitions.js";
import type { ItemTag } from "./items.js";
import { interactionCategory, methodCategory } from "./method-categories.js";
import { givesOf } from "./operation-rows/gives.js";
import { joinOperands } from "./program.js";
import type { AnalysisInput } from "./region/input.js";
import { dictListOf } from "./projection-steps.js";
import { readNow, type Reads } from "./inherited/reads.js";

/*
 * The carriers (S6): the values that are, or hold, another value, their operand. A literal is structure, no carrier:
 * its cells stand at its element or property step, read through the literal index.
 */

export const CARRIER_KINDS = [
  "projection",
  "iteration",
  "otherwise",
  "get",
  "load default",
  "parse default",
  "copy",
  "removal",
  "concatenation",
  "choice",
] as const;

export type CarrierKind = (typeof CARRIER_KINDS)[number];

/**
 * The roles an operand plays for its carrier, each `kind/role`: a choice option's four rows read its
 * selected value or text, directly or at a list option's element (V30 §19).
 */
export const CARRIER_ROLES = [
  "projection/owner",
  "projection/record field",
  "projection/dict values",
  "iteration/collection",
  "otherwise/operand",
  "otherwise/fallback",
  "get/receiver",
  "get/default",
  "load default/default",
  "parse default/default",
  "copy/receiver",
  "removal/receiver",
  "concatenation/operand",
  "choice/option value",
  "choice/option text",
  "choice/option element value",
  "choice/option element text",
] as const;

export type CarrierRole = (typeof CARRIER_ROLES)[number];

/**
 * One operand of a carrier: its role, and its evaluation position among the carrier's operands (a `get`'s default is
 * 2, its key 1); the carrier's value stands at `below` inside it; `own` where it is the carrier's own read (C10: a
 * fallback or a default names its own read, an ingress there checked at it); `when`, the decision of the value side it
 * needs (`carried`): the operand a list or a set (F27), an object or a dict, read at its elements only (a
 * copy of the elements, a list's `+`: F10), or a dict where a removal gives a list's possible element (F7).
 */
export interface Operand {
  readonly kind: CarrierKind;
  readonly role: CarrierRole;
  readonly position: number;
  readonly operand: PlaceId;
  readonly below: readonly string[];
  readonly own: boolean;
  readonly when: "list or set" | "object" | "dict" | "elements" | null;
}

/** A value's carrier operands by its syntax alone, before any decision. */
export function operandsOf(program: AnalysisInput, value: PlaceId): readonly Operand[] {
  const operand = (
    role: CarrierRole,
    position: number,
    of: PlaceId,
    below: readonly string[],
    own = false,
    when: Operand["when"] = null,
  ): Operand => ({
    // EVIDENCE: invariant: every role of `CARRIER_ROLES` begins with its kind of `CARRIER_KINDS`, before the slash.
    kind: role.slice(0, role.indexOf("/")) as CarrierKind,
    role,
    position,
    operand: of,
    below,
    own,
    when,
  });
  const projection = program.projOf.get(value);
  if (projection !== undefined) {
    const { owner, step } = projection;
    if (step.op === "iteration")
      return [operand("iteration/collection", 0, owner, ["element"], false, "list or set")];
    const list = dictListOf(step);
    if (list === undefined) return [operand("projection/owner", 0, owner, [step.key])];
    return [
      operand("projection/record field", 0, owner, [step.stored], false, "object"),
      ...(list === "values"
        ? [operand("projection/dict values", 0, owner, [], false, "dict")]
        : []),
    ];
  }
  const c = program.opOf.get(value);
  if (c === undefined) return [];
  if (c.kind === "fallback")
    return [
      operand("otherwise/operand", 0, c.left, []),
      operand("otherwise/fallback", 1, c.right, [], true),
    ];
  if (c.kind === "get")
    return [
      operand("get/receiver", 0, c.receiver, ["element"]),
      operand("get/default", 2, c.fallback, [], true),
    ];
  if (c.kind === "load")
    return c.fallback === null ? [] : [operand("load default/default", 1, c.fallback, [], true)];
  if (c.kind !== "operation") return [];
  const row = givesOf(c);
  switch (row.kind) {
    case "parse": {
      const fallback = defaultOf(c);
      const position = fallback === undefined ? -1 : c.arguments.indexOf(fallback);
      return fallback === undefined
        ? []
        : [operand("parse default/default", position < 0 ? 1 : position, fallback, [], true)];
    }
    case "method": {
      const { receiver, contract } = row.call;
      const gives = methodCategory(contract.name)?.gives;
      switch (gives?.kind) {
        case "copy":
          return [operand("copy/receiver", 0, receiver, [], false, "elements")];
        case "removed":
          return [
            operand(
              "removal/receiver",
              0,
              receiver,
              ["element"],
              false,
              gives.fromList === "element" ? null : "dict",
            ),
          ];
        // (a collection's `union` joins its receiver's elements and its argument's, as a list's `+` does: r4-479)
        case "joined":
          return (joinOperands(c) ?? []).map((each, index) =>
            operand("concatenation/operand", index, each, [], false, "elements"),
          );
        // (a scalar made anew; text's methods, whose lists hold texts made anew; a call the screen refuses; the walk goes
        // to a set operation's receiver by itself, `copyReceiver`)
        case "declared":
        case "filtered":
        case "notModelled":
        case undefined:
          return [];
        default:
          return gives satisfies never;
      }
    }
    case "operator":
      return row.operator === "+"
        ? c.arguments.map((argument, index) =>
            operand("concatenation/operand", index, argument, [], false, "elements"),
          )
        : [];
    case "options": {
      const labels = choiceLabels(c);
      // V30 §19: an unlabelled option's button value, a choice object's selected `value` or `text`, or each of a list's
      return c.arguments.flatMap((argument, index) =>
        labels[index] === undefined
          ? [
              operand("choice/option value", index, argument, [SELECTED_VALUE]),
              operand("choice/option text", index, argument, [SELECTED_TEXT]),
              operand("choice/option element value", index, argument, ["element", SELECTED_VALUE]),
              operand("choice/option element text", index, argument, ["element", SELECTED_TEXT]),
            ]
          : [],
      );
    }
    // #7995: a weighted list's pick is a copy of an element that no carrier says; its property names alone follow it
    // (`weightedOrLineNames`)
    case "weighted or line":
      return [];
    // values made anew, a form's scalars and defaults that are scalars, and what only the runtime knows
    case "value":
    case "handle":
    case "list":
    case "rows":
    case "conversion":
    case "builtin":
    case "toggles":
    case "form":
    case "outside":
    case "open":
      return [];
    default:
      return row satisfies never;
  }
}

/**
 * The value side's decisions a walk asks before it carries (F19a's RECEIVER decision, the contract's kinds, and whether
 * a list `+` keeps an operand admission did not reject from it: A6, `joinElements`).
 */
export interface Dispatch {
  kinds(of: PlaceId): ReadonlySet<ItemTag>;
  reference(receiver: PlaceId): boolean;
  joined(operand: PlaceId): boolean;
}

/**
 * F19a, F19: whether the receiver's or the key's decision leaves a value's operation its own value, before any operand
 * is selected or a written type carried: a projection, a `get` or a method of a receiver that may be a reference (the
 * runtime's member, opaque), a `load` of a computed key (external data, whatever its default).
 */
export function keepsOwn(program: AnalysisInput, value: PlaceId, dispatch: Dispatch): boolean {
  return readNow(
    keepsOwnRead(program, value, function* (receiver) {
      return dispatch.reference(receiver);
    }),
  );
}

/** `keepsOwn` of a receiver decision that is a read (`Read`, #1072). */
export function* keepsOwnRead(
  program: AnalysisInput,
  value: PlaceId,
  reference: (receiver: PlaceId) => Reads<boolean>,
): Reads<boolean> {
  const projection = program.projOf.get(value);
  if (projection !== undefined)
    return projection.step.op !== "iteration" && (yield* reference(projection.owner));
  const c = program.opOf.get(value);
  if (c?.kind === "get") return yield* reference(c.receiver);
  if (c?.kind === "load") return c.key === null;
  return (
    c?.kind === "operation" &&
    c.contract.family === "method" &&
    c.receiver !== null &&
    (yield* reference(c.receiver))
  );
}

/** Whether a value is an `askChoice`'s answer. */
function isChoice(program: AnalysisInput, value: PlaceId): boolean {
  const c = program.opOf.get(value);
  return (
    c?.kind === "operation" &&
    c.contract.family === "interaction" &&
    interactionCategory(c.contract.name)?.kind === "options"
  );
}

/**
 * A path below a value still to read (`carried`'s strip), read at its front and extended there: an array of steps, or
 * a walk's own form (`copySources`' for a wrapper's family: a path of the arena kept in reverse, so a step
 * goes on in front in constant work and a chain of k projections never makes k strips of up to k steps).
 */
export interface Strip<S> {
  readonly length: number;
  /** Its step at `index` (0 or 1), `undefined` past its end. */
  at(index: 0 | 1): string | undefined;
  /** It without its first step. */
  rest(): S;
  /** The steps of `below`, then its own (`keptSteps(below, strip)`). */
  under(below: readonly string[]): S;
}

export interface StepsStrip extends Strip<StepsStrip> {
  readonly kind: "steps";
  readonly steps: readonly string[];
}

export function arrayStrip(program: AnalysisInput, steps: readonly string[]): StepsStrip {
  return {
    kind: "steps",
    steps,
    length: steps.length,
    at: (index) => steps[index],
    rest: () => arrayStrip(program, steps.slice(1)),
    under: (below) => arrayStrip(program, keptSteps(program.work, below, steps)),
  };
}

/**
 * The values a value carries, each with the path into it its own value is read at (`strip`: the path below it still to
 * read), its role and its evaluation position, after the value side's decisions: nothing where the operation keeps its
 * own value (F19a, F19), and each operand only where its decision allows it.
 */
export function carried(
  program: AnalysisInput,
  value: PlaceId,
  strip: readonly string[],
  dispatch: Dispatch,
): readonly (readonly [PlaceId, readonly string[], CarrierRole, number])[] {
  return carriedBy(program, value, arrayStrip(program, strip), dispatch).map(
    ([operand, below, role, position]) => [operand, below.steps, role, position],
  );
}

/** `carried` of a `Strip`, each operand's strip in its form. */
export function carriedBy<S extends Strip<S>>(
  program: AnalysisInput,
  value: PlaceId,
  strip: S,
  dispatch: Dispatch,
): readonly (readonly [PlaceId, S, CarrierRole, number])[] {
  return readNow(
    carriedByRead(program, value, strip, {
      *kinds(of) {
        return dispatch.kinds(of);
      },
      *reference(receiver) {
        return dispatch.reference(receiver);
      },
      joined: (operand) => dispatch.joined(operand),
    }),
  );
}

/** `Dispatch` with the value side's decisions reads (`Read`, #1072). */
export interface DispatchReads {
  kinds(of: PlaceId): Reads<ReadonlySet<ItemTag>>;
  reference(receiver: PlaceId): Reads<boolean>;
  joined(operand: PlaceId): boolean;
}

/** `carriedBy` with the value side's decisions reads (`Read`, #1072). */
export function* carriedByRead<S extends Strip<S>>(
  program: AnalysisInput,
  value: PlaceId,
  asked: S,
  dispatch: DispatchReads,
): Reads<readonly (readonly [PlaceId, S, CarrierRole, number])[]> {
  let strip = asked;
  for (;;) {
    if (yield* keepsOwnRead(program, value, (receiver) => dispatch.reference(receiver))) return [];
    if (!isChoice(program, value)) break;
    // a choice's answer is a scalar button (V30 §19, TSV029), so an outer choice's rows reach it once: its
    // `#value` row as the button itself, its `#text` row the same button again, its element rows nothing
    const selection = (step: string | undefined): boolean =>
      step === SELECTED_VALUE || step === SELECTED_TEXT;
    if (strip.at(0) === SELECTED_TEXT || (strip.at(0) === "element" && selection(strip.at(1))))
      return [];
    if (strip.at(0) !== SELECTED_VALUE) break;
    strip = strip.rest();
  }
  const elements = strip.length === 0 || strip.at(0) === "element";
  const out: (readonly [PlaceId, S, CarrierRole, number])[] = [];
  let kinds: ReadonlySet<ItemTag> | null = null;
  for (const { operand, below, when, role, position } of operandsOf(program, value)) {
    if (when === "elements" && !elements) continue;
    if (role === "concatenation/operand" && !dispatch.joined(operand)) continue;
    if (when === "list or set" || when === "object" || when === "dict") {
      kinds ??= yield* dispatch.kinds(operand);
      if (when === "list or set" && !kinds.has("list") && !kinds.has("set")) continue;
      // (a receiver that may be a reference has the runtime's members, none known: F19a)
      if (when !== "list or set" && [...kinds].some((tag) => REFERENCE.has(tag))) continue;
      if (when === "object" && !kinds.has("object")) continue;
      if (when === "dict" && !kinds.has("dict")) continue;
      // (a dict's `values` are its elements: read at an element path only)
      if (when === "dict" && below.length === 0 && !elements) continue;
    }
    out.push([operand, strip.under(below), role, position]);
  }
  return out;
}
