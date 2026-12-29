import type { Binding, Step } from "./graph.js";
import type { Reach } from "./reach.js";

// Which event ended a fact about a binding? A call's own stores take effect before it returns.
export function change(graph: Reach, step: Step, place: Binding): "call" | "wait" | undefined {
  if (step.call?.writes.has(place)) return "call";
  if ((step.waits || step.call?.waits) && graph.shared.has(place)) return "wait";
  return undefined;
}

function path(step: Step): (Binding | number)[] | undefined {
  const keys: (Binding | number)[] = [];
  while (step.node.kind === "indexExpression") {
    const key = step.operands[1]!;
    if (key.read) keys.push(key.read);
    else if (key.node.kind === "numberLiteral") keys.push(key.node.value);
    else return;
    step = step.operands[0]!;
  }
  if (!step.read) return;
  keys.push(step.read);
  return keys;
}

// ADR 0021 rule 5.4. Every incoming route must test the same keys, without an
// intervening store. A possible interruption leaves evidence of a test,
// but the read can no longer take the value the test proved.
export function itemTest(graph: Reach, read: Step): Step["itemTests"] {
  const keys = path(read);
  if (!keys) return;
  const branches: Step[] = [];
  let interrupted = false;
  const work = new Set(read.before);
  for (const point of work) {
    graph.work.charge(read.body, keys.length);
    if (point.action === "entry") return;
    for (const key of keys) {
      if (typeof key === "number") continue;
      if (point.write === key) return;
      if (change(graph, point, key)) interrupted = true;
    }
    if (point.testedItem) {
      const tested = path(point.testedItem);
      if (tested && tested.length === keys.length && tested.every((key, i) => key === keys[i])) {
        branches.push(point);
        continue;
      }
    }
    for (const prior of point.before) work.add(prior);
  }
  return branches.length ? { branches, interrupted } : undefined;
}
