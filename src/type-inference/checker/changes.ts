import type { Binding, Step } from "./graph.js";
import type { Reach } from "./reach.js";
import type { Frame } from "./walk.js";
import { fits, listOf, overlaps, part, uncertainPart, type Value } from "./values.js";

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

// Check the line against the last actual stores when no button can yet
// interrupt it. A call that writes the variable still ends the proof.
export function beforeRegistration(frame: Frame, step: Step, type: Value): boolean {
  const { graph, main } = frame.walk;
  if (frame !== main) return false;
  let at = bare(step);
  while (at.node.kind === "indexExpression") {
    at = bare(at.operands[0]!);
    type = listOf(type, true);
  }
  if (!at.read) return false;
  const sources = new Set(frame.from.get(at));
  let proved = false;
  for (const source of sources) {
    graph.work.charge(frame.body);
    if (source.write === at.read || source.filter) {
      const value = frame.saved(source);
      if (!value.length || uncertainPart(value, type) || !fits(value, type)) return false;
      proved = true;
    } else if (change(graph, source, at.read) === "wait" && !graph.afterRegistration.has(source)) {
      for (const previous of graph.sources(source, at.read)) sources.add(previous);
    } else return false;
  }
  return proved;
}

// V30 §13. An outside read, and a copy of it, can have lost a test the caller made.
export function lostCheck(frame: Frame, step: Step, type: Value): boolean {
  let lost = false;
  // A result is traced back to the arguments of this call only. A use in
  // the function itself has to consider every call that shares the body.
  type Read = { frame: Frame; step: Step; type: Value; via?: Read };
  const seen = new Map<Frame | Step, Set<Step>>();
  const queue: Read[] = [{ frame, step, type }];
  for (const read of queue) {
    const { frame: here, step: at, type, via } = read;
    const origin = via?.step ?? here;
    let visited = seen.get(origin);
    if (!visited) seen.set(origin, (visited = new Set()));
    if (visited.has(at)) continue;
    visited.add(at);
    here.walk.graph.work.charge(here.body);
    const target = here.calls.get(at);
    if (target) {
      for (const result of target.body.returns)
        if (result.operands[0])
          queue.push({ frame: target, step: result.operands[0], type, via: read });
    }
    if (at.node.kind === "parenthesizedExpression") queue.push({ ...read, step: at.operands[0]! });
    // A literal copies each item. Every item that needs a check must have a way to fit.
    if (at.node.kind === "listLiteral") {
      const item = part(type);
      for (const input of at.operands) {
        const value = here.value(input);
        if (fits(value, item)) continue;
        if (!overlaps(value, item)) return false;
        queue.push({ ...read, step: input, type: item });
      }
    }
    // A write to the list may have replaced the item. Trace the required
    // item type back through the same stores and interruptions as the list.
    if (at.node.kind === "indexExpression")
      queue.push({ ...read, step: at.operands[0]!, type: listOf(type, true) });
    if (!at.read) continue;
    const sources = new Set(here.from.get(at));
    for (const source of sources) {
      const graph = here.walk.graph;
      graph.work.charge(here.body);
      if (source.action === "entry") {
        if (at.read.declaration.kind === "letStatement" && at.read.declaration.constant)
          return false;
        lost = true;
        continue;
      }
      if (change(graph, source, at.read)) {
        const effect = here.calls.get(source)?.effects.get(at.read);
        if (effect && !effect.through && effect.value.length) {
          if (!overlaps(effect.value, type)) return false;
          if (fits(effect.value, type)) continue;
        }
        lost = true;
        // A wait cannot excuse an unchecked route that was wrong before it.
        for (const before of graph.sources(source, at.read)) sources.add(before);
        continue;
      }
      if (fits(here.saved(source), type)) continue;
      if (
        source.action === "parameter" &&
        source.node.kind === "functionParameter" &&
        !source.node.typeAnnotation &&
        here.body.source.kind === "functionDeclaration"
      ) {
        const index = here.body.source.parameters.indexOf(source.node);
        if (via) {
          const arg = via.step.operands[index];
          if (arg) queue.push({ ...via, step: arg, type });
        } else {
          for (const [caller, sites] of here.callers)
            for (const site of sites) {
              const arg = site.operands[index];
              if (arg) queue.push({ frame: caller, step: arg, type });
            }
        }
        continue;
      }
      if (!source.write || !source.operands.length) return false;
      const input = bare(source.operands[0]!);
      if (
        !input.read &&
        !input.call &&
        input.node.kind !== "indexExpression" &&
        input.node.kind !== "listLiteral"
      )
        return false;
      queue.push({ ...read, step: input });
    }
  }
  return lost;
}

export function usesDefault(frame: Frame, step: Step): boolean {
  const seen = new Set([step]);
  for (const current of seen) {
    if (current.node.kind === "functionParameter" && current.node.defaultValue) return true;
    for (const input of current.operands) seen.add(input);
    for (const definition of frame.from.get(current) ?? []) seen.add(definition);
  }
  return false;
}
