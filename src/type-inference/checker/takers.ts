/**
 * The places that take a value on a line, by the text alone: what gives the value, where it goes, and where its check stands
 * in the plan. Of which type a place is `judge.ts` asks for one kind of call.
 */
import type { SourceSpan } from "../../source.js";
import type { CheckedPlace } from "../backend.js";
import type { Body, List, Parameter, Step, Variable } from "./graph.js";
import type { Held } from "./held.js";
import type { Value } from "./values.js";

export interface Taker {
  /** Where a message stands that is about the whole value. */
  readonly at: { readonly span: SourceSpan };
  /** What gives the value; null for a `return` with nothing behind it. */
  readonly from: Step | null;
  /** What has the type: a variable, what a body gives, or the items of a literal. */
  readonly into: Variable | Body | List;
  /** The place of its check in the plan; null where the plan has no line for it. */
  readonly place: CheckedPlace | null;
  readonly name: string;
  /** Whether the creator wrote the type. */
  readonly isWritten: boolean;
}
/** What a line put into such a place in one kind of call. */
export interface Taking {
  readonly taker: Taker;
  readonly type: Value;
  /** What came, as far as it is known there. */
  readonly now: Value;
  readonly held: Held;
}

/** Whether the type of a list literal is written for the place that it goes into, through the literals around it. */
function isWrittenFor(list: List): boolean {
  let { goesInto } = list;
  while (goesInto?.kind === "list") ({ goesInto } = goesInto);
  if (goesInto === null) return false;
  if (goesInto.kind === "parameter") return goesInto.variable.written !== null;
  return takersOf(goesInto).some(({ from, isWritten }) => isWritten && isIn(from, list));
}
/** Whether a literal is this one, or stands in it. */
function isIn(outer: Step | null, list: List): boolean {
  let at: List | Step | Parameter | null = list;
  while (at !== outer && at?.kind === "list") at = at.goesInto;
  return at === outer;
}

const known = new WeakMap<Step, readonly Taker[]>();
export function takersOf(step: Step): readonly Taker[] {
  let takers = known.get(step);
  if (takers === undefined) known.set(step, (takers = found(step)));
  return takers;
}
function found(step: Step): readonly Taker[] {
  switch (step.kind) {
    case "store": {
      const { variable, value, node } = step;
      return [intoVariable(variable, value, { kind: "store", node })];
    }
    case "call":
      return step.args.flatMap((from, i): Taker[] => {
        const variable = step.callee.parameters[i]?.variable;
        // (a parameter without a type that no line stores into takes whatever comes: V30 §11)
        if (variable === undefined || (variable.written === null && variable.stores.length === 0))
          return [];
        return [intoVariable(variable, from, { kind: "argument", node: step.node.arguments[i]! })];
      });
    case "return": {
      const { value: from, node, body } = step;
      const isWritten = body.writtenResult !== null;
      // (whether a function may end without the value that it promises is asked by the text: `endings.ts`)
      if (from === null && isWritten) return [];
      const place: CheckedPlace | null = from === null ? null : { kind: "return", node };
      const name = resultOf(body);
      return [{ at: from ?? step, from, into: body, place, name, isWritten }];
    }
    case "list":
      if (isWrittenFor(step)) return [];
      return step.cells.map((from, i) => ({
        at: from,
        from,
        into: step,
        place: { kind: "cell", node: step.nodes[i]! },
        name: "an element of the list",
        isWritten: false,
      }));
    // (none of these puts what it takes into a place; the item of a `for` decides what its variable is)
    case "literal":
    case "text":
    case "read":
    case "host":
    case "part":
    case "sum":
    case "compare":
    case "nullTest":
    case "ask":
    case "each":
    case "say":
    case "wait":
    case "show":
    case "condition":
    case "count":
    case "exit":
      return [];
  }
}
function intoVariable(variable: Variable, from: Step, place: CheckedPlace): Taker {
  const { name, written } = variable;
  return { at: from, from, into: variable, place, name: `'${name}'`, isWritten: written !== null };
}
export const resultOf = ({ name }: Body): string => `the result of '${name}'`;
/** The default of a parameter that has a written type, or into which a line stores: only the first has a check in the plan. */
export function takerOfDefault({ fallback, variable, node }: Parameter): Taker | null {
  if (fallback === null || (variable.written === null && variable.stores.length === 0)) return null;
  const taker = intoVariable(variable, fallback.value, { kind: "default", node });
  return variable.written === null ? { ...taker, place: null } : taker;
}
