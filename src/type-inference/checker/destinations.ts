/**
 * The places that take a value on a line: which type each has, whether what comes fits it, and what goes on from there. The
 * walk, the judge and the look at the plan ask it here.
 *
 * The whole of a list literal is held against a type that is written for it, cell by cell. So a cell that nobody knows leaves
 * open which of two written lists it is, and one that fits neither is told where it stands.
 */
import type { TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { CheckedPlace } from "../backend.js";
import type { Calls } from "./calls.js";
import type { Fact } from "./facts.js";
import { doubtIn, type Fit, fits, into, takesAll, wrongIn } from "./fitting.js";
import type { List, Parameter, Return, Step } from "./graph.js";
import type { Kind } from "./kinds.js";
import { isOpen, ITEM, type Value, type Values } from "./values.js";

/** Whether the type of a list literal is written for the place that it goes into, through the literals around it. */
export function isWrittenFor(list: List): boolean {
  let outermost = list;
  while (outermost.goesInto?.kind === "list") outermost = outermost.goesInto;
  return writtenFor(outermost) !== null;
}
function writtenFor(list: List): TypePlan | null {
  const { goesInto: taker } = list;
  if (taker === null) return null;
  if (taker.kind === "parameter") return taker.variable.written;
  if (taker.kind === "store") return taker.variable.written;
  if (taker.kind === "return") return taker.body.writtenResult;
  return taker.kind === "call"
    ? (taker.callee.parameters[taker.args.indexOf(list)]?.variable.written ?? null)
    : null;
}

/** What of a value does not fit or is not known, where it stands, and what is asked there. */
interface Off {
  /** Null for the `null` of a function that gives nothing. */
  readonly at: Step | null;
  readonly is: Exclude<Fit, "always">;
  readonly type: Value;
  readonly wrong: Value;
}
interface Held {
  readonly is: Fit;
  /** What goes on from the place. */
  readonly value: Value;
  readonly off: readonly Off[];
}
/** Holds what goes into a place against its type. `from` is the step that gives it. */
export function held(
  values: Values,
  from: Step | null,
  now: Value,
  type: Value,
  isWritten: boolean,
  givenBy: (step: Step) => Fact,
): Held {
  return isWritten && from?.kind === "list"
    ? heldLiteral(values, from, type, givenBy)
    : heldWhole(values, from, now, type);
}
// DEPTH: compiler.checker-statement-nesting.
function heldLiteral(values: Values, step: Step, type: Value, givenBy: (step: Step) => Fact): Held {
  const rows = values.lists(type).arms.map((arm) => values.of([arm]));
  const { now } = givenBy(step);
  if (step.kind !== "list" || rows.length === 0 || takesAll(type))
    return heldWhole(values, step, now, type);
  const found = rows.map((row) => {
    const item = values.part(row, ITEM);
    const cells = step.cells.map((cell) => heldLiteral(values, cell, item, givenBy));
    const isNever = cells.some(({ is }) => is === "never");
    const isSure = cells.every(({ is }) => is === "always");
    return {
      is: isNever ? ("never" as const) : isSure ? ("always" as const) : ("perhaps" as const),
      value: values.list(values.sum(cells.map(({ value }) => value)), cells.length === 0),
      off: cells.flatMap((cell) => cell.off),
    };
  });
  const [only] = found;
  if (found.length === 1)
    return { ...only!, value: only!.is === "never" ? values.none : only!.value };
  const possible = found.filter(({ is }) => is !== "never");
  if (possible.length === 0) return heldWhole(values, step, now, type, "never");
  const value = values.sum(possible.map((each) => each.value));
  if (possible.some(({ is }) => is === "always")) return { is: "always", value, off: [] };
  return possible.length === 1
    ? { ...possible[0]!, value }
    : { ...heldWhole(values, step, now, type, "perhaps"), value };
}
/** One value against a type. Two lists that take turns may each fit where their items together do not. */
function heldWhole(
  values: Values,
  at: Step | null,
  now: Value,
  type: Value,
  is: Fit = fits(now, type),
): Held {
  const value = is === "never" ? values.none : into(values, now, type);
  if (is === "always") return { is, value, off: [] };
  const wrong = wrongIn(values, now, type);
  return { is, value, off: [{ at, is, type, wrong: wrong === values.none ? now : wrong }] };
}

/** A place that takes a value on a line, in one kind of call. */
export interface Destination {
  /** Where a message stands that is about the whole value. */
  readonly at: { readonly span: SourceSpan };
  /** What gives the value; null for a function that gives nothing. */
  readonly from: Step | null;
  /** The place of its check in the plan; null where the plan has no line for it. */
  readonly place: CheckedPlace | null;
  readonly name: string;
  readonly type: Value;
  /** How many lists deep a value is known there. */
  readonly levels: number;
  /** What says its type: the creator, the values that the script puts there, or the returns of a function. */
  readonly by: "written" | "script" | "returns";
}
/** What takes a value on this line, with the type that was settled for it. It asks nothing of what the judge says. */
export function destinationsOf(calls: Calls, step: Step, kind: Kind): readonly Destination[] {
  const { none } = calls.values;
  switch (step.kind) {
    case "store": {
      const { variable, value, node } = step;
      return [
        {
          at: value,
          from: value,
          place: { kind: "store", node },
          name: `'${variable.name}'`,
          type: calls.typeOf(variable, kind, null),
          levels: calls.levels.ofVariable(variable),
          by: variable.written === null ? "script" : "written",
        },
      ];
    }
    case "call": {
      const target = kind.runs.get(step);
      return step.args.flatMap((from, i): Destination[] => {
        const variable = step.callee.parameters[i]?.variable;
        // (a parameter without a type that no line stores into takes whatever comes: V30 §11)
        if (variable === undefined || (variable.written === null && variable.stores.length === 0))
          return [];
        const isKnown = variable.written !== null || target !== undefined;
        return [
          {
            at: from,
            from,
            place: { kind: "argument", node: step.node.arguments[i]! },
            name: `'${variable.name}'`,
            type: isKnown ? calls.typeOf(variable, target ?? kind, null) : none,
            levels: calls.levels.ofArgument(step, i),
            by: variable.written === null ? "script" : "written",
          },
        ];
      });
    }
    case "return": {
      const { value: from, node, body } = step;
      const place: CheckedPlace | null = from === null ? null : { kind: "return", node };
      const now = from === null ? calls.values.null : (kind.given.get(from)?.now ?? none);
      const givenBy = (tested: Step): Fact => kind.given.get(tested) ?? calls.facts.none;
      const own = resultOf(
        calls,
        kind,
        { at: from ?? step, from, place, name: resultName(body) },
        now,
      );
      const isOpen = own.by === "returns" && isChosen(step, givenBy);
      return [isOpen ? { ...own, type: calls.values.unknown } : own];
    }
    case "list": {
      const type = isWrittenFor(step) ? null : calls.places.typeOf(step, kind.owner);
      if (type === null) return [];
      return step.cells.map((from, i) => ({
        at: from,
        from,
        place: { kind: "cell", node: step.nodes[i]! },
        name: "an element of the list",
        type,
        levels: Infinity,
        by: "script",
      }));
    }
    default:
      return [];
  }
}
const resultName = ({ name }: Kind["body"]): string => `the result of '${name}'`;
function resultOf(
  calls: Calls,
  kind: Kind,
  own: Pick<Destination, "at" | "from" | "place" | "name">,
  now: Value,
): Destination {
  const type = calls.resultTypeOf(kind, null);
  const levels = calls.levels.ofResult(kind.body);
  if (kind.body.writtenResult !== null) return { ...own, type, levels, by: "written" };
  const known = calls.values.cut(now, levels);
  return { ...own, type: resultTaken(calls.values, known, type), levels, by: "returns" };
}
/** The end of a function that does not give what it says it does. */
export function endOf(calls: Calls, kind: Kind): Destination | null {
  const { node, writtenResult } = kind.body;
  if (writtenResult === null || node === null) return null;
  const own = { at: node, from: null, place: null, name: resultName(kind.body) };
  return resultOf(calls, kind, own, calls.values.null);
}
/** The default of a parameter, where this kind of call uses it or a look at dead code came to it. */
export function defaultOf(
  calls: Calls,
  { fallback, node, variable }: Parameter,
  kind: Kind,
): Destination | null {
  if (fallback === null || variable.written === null) return null;
  if (!kind.came.has(fallback.value) && !kind.dead.has(fallback.value)) return null;
  const type = calls.typeOf(variable, kind, null);
  const place: CheckedPlace = { kind: "default", node };
  const from = fallback.value;
  const name = `'${variable.name}'`;
  return { at: from, from, place, name, type, levels: Infinity, by: "written" };
}
/**
 * The type that a `return` is held against where none is written. One that may be anything leaves the result not known, and
 * holds up no other (V30 §17).
 */
export function resultTaken(values: Values, now: Value, type: Value): Value {
  const isLeftOpen = doubtIn(values, now, type) !== null && fits(now, type) !== "never";
  return isLeftOpen ? values.unknown : type;
}
/**
 * Whether a value that nobody knows decides if this `return` is the one that gives. Each call is right by itself then, so
 * this one needs to agree with no other (ADR 0021 rule 1.5).
 */
export function isChosen({ under }: Return, givenBy: (step: Step) => Fact): boolean {
  for (let test = under; test !== null; test = test.tested.under)
    if (givenBy(test.tested).now.arms.some(isOpen)) return true;
  return false;
}
