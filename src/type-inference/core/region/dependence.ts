import type { PlaceId } from "../../graph.js";
import type { CoreConstraint as Constraint } from "../program.js";
import type { WorkLedger } from "../budget.js";
import { each, some, steps } from "../charged-iteration.js";

/** The counter the region's walks charge. */
const STEPS = "regionSteps";

/** What the dependence reads of a function: its constraints and its formals. */
interface DependenceInput {
  readonly constraints: readonly Constraint[];
  /** The signature's parameters, which a call binds and the body's reads read. */
  readonly formals: readonly PlaceId[];
  readonly work: WorkLedger;
}

/**
 * Whether a constraint of the function can depend on the call's values (#2768): it can where any place it names is
 * joined to a formal through the function's constraints, in either direction, which over-approximates dependence on the
 * formals' values; whether it runs in a call is control, which this does not read. One union of each constraint's
 * places, then a find per place asked.
 */
export function callDependence(input: DependenceInput): (c: Constraint) => boolean {
  input.work.charge(STEPS);
  const work = input.work;
  const parent = new Map<PlaceId, PlaceId>();
  const find = (id: PlaceId): PlaceId => {
    work.charge(STEPS);
    let at = id;
    let up = parent.get(at);
    for (const _ of steps(work, STEPS, () => up !== undefined && up !== at)) {
      const above = parent.get(up!);
      if (above !== undefined) parent.set(at, above);
      at = up!;
      up = parent.get(at);
    }
    return at;
  };
  for (const c of each(work, STEPS, input.constraints)) {
    const named = placesOf(work, c);
    const first = named[0];
    if (first === undefined) continue;
    // (the first joined to itself changes nothing)
    for (const id of each(work, STEPS, named)) {
      const a = find(first);
      const b = find(id);
      if (a !== b) parent.set(a, b);
    }
  }
  const formals = new Set<PlaceId>();
  for (const id of each(work, STEPS, input.formals)) formals.add(find(id));
  return (c) => {
    work.charge(STEPS);
    return some(work, STEPS, placesOf(work, c), (id) => formals.has(find(id)));
  };
}

/** Every place a constraint names directly, of each kind (not one a `has`'s type refers to). */
export function placesOf(work: WorkLedger, c: Constraint): readonly PlaceId[] {
  work.charge(STEPS);
  switch (c.kind) {
    case "has":
      return [c.place];
    case "store":
      return [c.value, c.into];
    case "project":
      return [c.owner, c.into];
    case "read":
      return [c.binding, c.occurrence];
    case "assign":
      return [c.binding, c.value];
    case "mutate":
      return [c.binding];
    case "test":
      return [c.subject];
    case "operation": {
      const named: PlaceId[] = c.receiver === null ? [] : [c.receiver];
      for (const id of each(work, STEPS, c.arguments)) named.push(id);
      for (const argument of each(work, STEPS, c.named)) named.push(argument.value);
      named.push(c.result);
      return named;
    }
    case "get":
      return c.key === null
        ? [c.receiver, c.fallback, c.result]
        : [c.receiver, c.key, c.fallback, c.result];
    case "fallback":
      return [c.left, c.right, c.result];
    case "call": {
      const named: PlaceId[] = [];
      for (const id of each(work, STEPS, c.arguments)) named.push(id);
      for (const argument of each(work, STEPS, c.named)) named.push(argument.value);
      named.push(c.result);
      return named;
    }
    case "return":
      return c.value === null ? [] : [c.value];
    case "exit":
      return [];
    case "load":
      return c.fallback === null ? [c.view, c.result] : [c.view, c.fallback, c.result];
    case "save":
    case "speakerStore":
      return [c.value];
    case "speakerRead":
    case "knownValue":
      return [c.occurrence];
    default:
      return unknownKind(work, c);
  }
}

function unknownKind(work: WorkLedger, _: never): never {
  work.charge(STEPS);
  throw new RangeError("A constraint of no kind the dependence names.");
}
