/** Which steps a step takes the value of, and who takes the value of each step of a body. */
import type { Body, Step } from "./graph.js";
import { eachStep } from "./ways.js";

const present = (all: readonly (Step | null | undefined)[]): readonly Step[] =>
  all.filter((each) => each !== null && each !== undefined);

function takenBy(step: Step): readonly Step[] {
  switch (step.kind) {
    case "literal":
    case "read":
    case "host":
    case "handle":
    case "exit":
    case "logic":
      return [];
    case "text":
      return step.shown;
    case "list":
      return [...step.cells, ...(step.keys ?? [])];
    case "part":
      return present([step.of, step.by.kind === "index" ? step.by.index : null, step.other?.value]);
    case "call":
      return present(step.args);
    case "sum":
    case "compare":
    case "same":
    case "range":
      return [step.left, step.right];
    case "nullTest":
    case "kindTest":
    case "stir":
    case "each":
      return [step.of];
    case "anyOf":
      return step.all;
    case "either":
      return [step.of, step.other];
    case "ask":
      return present([step.question, ...step.inputs]);
    case "known":
      return step.inputs;
    case "store":
    case "say":
    case "condition":
    case "count":
      return [step.value];
    case "put":
      return present([step.into, step.index, step.value]);
    case "wait":
      return present([step.length]);
    case "show":
      return present([step.caption]);
    case "gone":
      return present([step.of]);
    case "return":
      return present([step.value]);
  }
}

const users = new WeakMap<Body, readonly (readonly Step[])[]>();
/** By the number of each step. */
export function usersIn(body: Body): readonly (readonly Step[])[] {
  const had = users.get(body);
  if (had !== undefined) return had;
  const all: Step[][] = body.steps.map(() => []);
  // (what a default or a caption takes may stand in another body: nobody is woken for that)
  for (const step of body.steps)
    for (const each of takenBy(step)) if (each.body === body) all[each.number]!.push(step);
  users.set(body, all);
  return all;
}

const defaults = new WeakMap<Body, ReadonlyMap<Step, number>>();
/** The steps that work out a default, each with the index of its parameter. */
export function defaultsIn(body: Body): ReadonlyMap<Step, number> {
  const had = defaults.get(body);
  if (had !== undefined) return had;
  const all = new Map<Step, number>();
  for (const { index, fallback } of body.parameters)
    if (fallback !== null) {
      eachStep(fallback.way, (step) => all.set(step, index));
      all.set(fallback.value, index);
    }
  defaults.set(body, all);
  return all;
}
