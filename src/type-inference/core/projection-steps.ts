import type { ProjectionStep } from "../graph.js";
import { isCalledProperty, isDrawnProperty } from "../../list-methods.js";
import { dictList, measuresLength, memberName, selectsElement } from "./method-categories.js";

/**
 * What a projection's step does, closed: a loop's visit; an element by index, by a pair loop's entry or by the
 * collector's element step; a length (F14); a selection of an element (F12); a dict's list of values or of keys, or a
 * declared member, which a built-in value answers by itself (V30 §35, §40); a property's read. A named step's spelling
 * decides it here alone.
 */
export type StepOp =
  | "iteration"
  | "index"
  | "entry"
  | "element"
  | "length"
  | "selection"
  | "values"
  | "keys"
  | "declared"
  | "property";

/**
 * A projection's step as its resolver gives it (#3979): what it does, and the step its keys take. A reader of a
 * projection takes these fields; its written name is a message's text (`writtenName`), which `KeyStep` excludes from
 * `keyOf`, `keyStep` and `keyOfText`.
 */
export interface ResolvedStep {
  readonly op: StepOp;
  /** The step in a read's key path: `element` for an index, an entry and a selection (F12), else `stored`. */
  readonly key: string;
  /**
   * The step as a store's own last step, a member's or a length's lookup, and a dict's or a selection's own read take
   * it: a property's name, quoted where it is an internal step's (`propertyStep`), or the structural step.
   */
  readonly stored: string;
  /** Whether it is a selection that draws anew at each read (`random()`), where `first` and `last` hold a position. */
  readonly draws: boolean;
}

/**
 * The operations a step named like a built-in member takes under the base dispatch, which an object's own field of the
 * name replaces (#3979, #2009): a selection, a dict's list, a declared member and a length (the member tables' names).
 */
const OWNABLE: ReadonlySet<StepOp> = new Set(["selection", "values", "keys", "declared", "length"]);

/** Whether an object's own field may replace `step` (`OWNABLE`): never `random()`, which no field is named (V30 §16). */
export function ownable(step: ResolvedStep): boolean {
  return OWNABLE.has(step.op) && !isCalledProperty(step.stored);
}

declare const WRITTEN: unique symbol;

/** A step's name as its author wrote it, a message's text, which `KeyStep` excludes from `keyOf`, `keyStep` and `keyOfText`. */
export type WrittenText = string & { readonly [WRITTEN]: true };

/** A step as the key helpers take it: any text but a step's written name (`WrittenText`). */
export type KeyStep = string & { readonly [WRITTEN]?: never };

/** A step's name as its author wrote it, for a message: never a key's step. */
export interface WrittenName {
  readonly text: WrittenText;
}

/**
 * The steps a projection takes that are no property (`ProjectionStep`, graph.ts): a key's path keeps a property of one
 * of these names apart from them, so `box.iteration` is `box`'s property, not a loop's visit.
 */
const INTERNAL_STEPS: ReadonlySet<string> = new Set(["element", "entry", "index", "iteration"]);

/** Whether a key's step is a projection's own (an element, an entry, an index, a visit), never a property's. */
export const internalStep = (step: string): boolean => INTERNAL_STEPS.has(step);

/** A property as a key's step: its name, quoted where it is an internal step's name (no identifier has a quote). */
export function propertyStep(name: string): string {
  return INTERNAL_STEPS.has(name) ? `'${name}` : name;
}

/** A key's step as its author wrote it: a quoted property's name. */
export function propertyName(step: string): string {
  return step.startsWith("'") ? step.slice(1) : step;
}

/** A collector's step as the base dispatch takes it: an object's own `first` is the selection F11 reads it as. */
export function baseStep(step: ProjectionStep): ResolvedStep {
  if (typeof step !== "object")
    return { op: step, key: ELEMENTS.has(step) ? "element" : step, stored: step, draws: false };
  const stored = propertyStep(step.property);
  const op: StepOp = measuresLength(stored)
    ? "length"
    : selectsElement(stored)
      ? "selection"
      : (dictList(stored) ?? (memberName(stored) ? "declared" : "property"));
  return {
    op,
    key: op === "selection" ? "element" : stored,
    stored,
    draws: isDrawnProperty(stored),
  };
}

/** The structural steps a key names `element` (F12). */
const ELEMENTS: ReadonlySet<string> = new Set(["index", "entry"]);

/** A resolved step's name as its author wrote it (`WrittenName`). */
export function writtenName(step: ResolvedStep): WrittenName {
  // EVIDENCE: invariant: a stored step's written name is the text a message shows.
  const text = propertyName(step.stored) as WrittenText;
  return { text };
}

/** The dict's list a step gives, of its values or its keys (`dictList`), else `undefined`. */
export function dictListOf(step: ResolvedStep): "values" | "keys" | undefined {
  return step.op === "values" || step.op === "keys" ? step.op : undefined;
}

/** Whether a step is a member a built-in value answers by itself: a dict's list or a declared member (`memberName`). */
export function membersStep(step: ResolvedStep): boolean {
  return dictListOf(step) !== undefined || step.op === "declared";
}
