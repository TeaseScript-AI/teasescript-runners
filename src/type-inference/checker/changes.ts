import type { Binding, Step } from "./graph.js";
import type { Reach } from "./reach.js";

// Which event ended a fact about a binding? A call's own stores take effect before it returns.
export function change(graph: Reach, step: Step, place: Binding): "call" | "wait" | undefined {
  if (step.call?.writes.has(place)) return "call";
  if ((step.waits || step.call?.waits) && graph.shared.has(place)) return "wait";
  return undefined;
}

function bare(step: Step): Step {
  while (step.node.kind === "parenthesizedExpression") step = step.operands[0]!;
  return step;
}

function path(step: Step): (Binding | number)[] | undefined {
  const keys: (Binding | number)[] = [];
  while (step.node.kind === "indexExpression") {
    const key = bare(step.operands[1]!);
    if (key.read) keys.push(key.read);
    else if (key.node.kind === "numberLiteral") keys.push(key.node.value);
    else return;
    step = bare(step.operands[0]!);
  }
  if (!step.read) return;
  keys.push(step.read);
  return keys;
}

// ADR 0021 rule 5.4. Every incoming route must test the same keys, without an
// intervening change to either the list or any of the keys.
export function itemTest(graph: Reach, read: Step): Step["filter"] {
  const keys = path(read);
  if (!keys) return;
  let answer: Step["filter"];
  const work = new Set(read.before);
  for (const point of work) {
    graph.work.charge(read.body, keys.length);
    if (point.action === "entry") return;
    if (
      keys.some(
        (key) => typeof key !== "number" && (point.write === key || change(graph, point, key)),
      )
    )
      return;
    if (point.testedItem) {
      const { subject, keep } = point.testedItem;
      const tested = path(subject);
      if (tested && tested.length === keys.length && tested.every((key, i) => key === keys[i])) {
        if (answer && answer !== keep) return;
        answer = keep;
        continue;
      }
    }
    for (const prior of point.before) work.add(prior);
  }
  return answer;
}
