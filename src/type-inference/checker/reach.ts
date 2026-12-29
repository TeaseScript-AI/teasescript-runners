import type { Statement } from "../../ast.js";
import { placeKey, type WayFacts } from "../../way-facts.js";
import { type TypeAnalysisRequest } from "../backend.js";
import { Body, Graph, NotTaken, runs, type Binding, type Step } from "./graph.js";
import { change, itemTest } from "./changes.js";

// In each straight stretch, jump to the last store or test of the requested name.
// Calls and waits can also give a name a value, but only where that name may change.
class Stretch {
  readonly definitions = new Map<Binding, Step[]>();
  readonly stops: Step[] = [];
  constructor(readonly first: Step) {}
  append(step: Step): void {
    const place = step.write ?? (step.filter ? step.read : undefined);
    if (place) {
      let entries = this.definitions.get(place);
      if (!entries) this.definitions.set(place, (entries = []));
      entries.push(step);
    }
    if (step.call || step.waits) this.stops.push(step);
  }
}

function last(entries: Step[], id: number): number {
  let lo = 0,
    hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid]!.id > id) hi = mid;
    else lo = mid + 1;
  }
  return lo - 1;
}

export class Reach extends Graph {
  readonly #stretch = new Map<Step, Stretch>();
  readonly shared = new Set<Binding>();
  readonly afterRegistration = new Set<Step>();
  readonly unreachable = new Set<Statement>();
  readonly ways: WayFacts;
  constructor(request: TypeAnalysisRequest) {
    super(request);
    const functions = new Map<string, Body>();
    for (const body of this.bodies)
      if (body.source.kind === "functionDeclaration") functions.set(body.source.name.name, body);
    for (const body of this.bodies) {
      let stretch = new Stretch(body.entry);
      for (const step of body.steps) {
        if (step.node.kind === "callExpression") {
          const { callee } = step.node;
          const name = callee.kind === "identifier" ? callee.name : "indirect call";
          const target = functions.get(name);
          if (!target) throw new NotTaken(step.node.span, name);
          step.call = target;
          if (runs(step)) target.callers.push(step);
        }
        if (step.before.length !== 1 || step.before[0]!.id !== step.id - 1)
          stretch = new Stretch(step);
        this.#stretch.set(step, stretch);
        stretch.append(step);
      }
    }
    const running = new Set([this.bodies[0]!]);
    for (const body of running) {
      body.live = true;
      for (const step of body.steps) {
        if (!runs(step)) continue;
        if (step.call) running.add(step.call);
        if (step.registers) running.add(step.registers);
      }
    }
    const cannotRun = new Set<string>();
    const pending = new Set<Body>();
    for (const body of this.bodies) {
      for (const step of body.steps) {
        if ((step.action === "statement" || step.call) && (!body.live || !runs(step))) {
          cannotRun.add(placeKey(0, step.node.span));
          if (step.statement) this.unreachable.add(step.statement);
        }
        if (!runs(step)) continue;
        if (step.waits) body.waits = true;
        if (step.write && step.write.body !== body) {
          body.writes.add(step.write);
          if (body.live) this.shared.add(step.write);
        }
      }
      if (body.writes.size || body.waits) pending.add(body);
    }
    // A registration has no immediate effect. Only a call brings writes back to its caller.
    for (const callee of pending) {
      pending.delete(callee);
      for (const site of callee.callers) {
        const caller = site.body;
        this.work.charge(caller, 1 + callee.writes.size);
        const size = caller.writes.size;
        for (const binding of callee.writes)
          if (binding.body !== caller) caller.writes.add(binding);
        if (size !== caller.writes.size || (callee.waits && !caller.waits)) pending.add(caller);
        caller.waits ||= callee.waits;
      }
    }
    // Follow registrations through calls as well as over back edges. This is
    // evidence about warnings only. It never changes the kind a copy takes.
    const showing = new Set(this.bodies.filter((b) => b.steps.some((s) => runs(s) && s.registers)));
    for (const body of showing) for (const site of body.callers) showing.add(site.body);
    const root = this.bodies[0]!;
    if (showing.has(root)) {
      const after = root.steps.map(() => new Array<Step>());
      for (const step of root.steps) {
        if (!runs(step)) continue;
        if (step.registers || (step.call && showing.has(step.call)))
          this.afterRegistration.add(step);
        for (const before of step.before) after[before.id]!.push(step);
      }
      for (const step of this.afterRegistration) {
        this.work.charge(root);
        for (const next of after[step.id]!) this.afterRegistration.add(next);
      }
    }
    this.ways = { cannotRun, paths: this.paths, operands: new Map() };
    for (const body of this.bodies) {
      if (!body.steps.some((s) => s.testedItem)) continue;
      for (const step of body.steps)
        if (step.node.kind === "indexExpression") {
          const tests = itemTest(this, step);
          if (tests) step.itemTests = tests;
        }
    }
  }

  // A list can grow across rounds only if a repeated store can get the list
  // back. A deep value supplied to a helper is not by itself such a cycle.
  readonly #cycles = new Map<Binding, boolean>();
  cycles(place: Binding): boolean {
    const known = this.#cycles.get(place);
    if (known !== undefined) return known;
    const pending = new Set(
      place.stores.filter((s) => runs(s) && (s.repeats || s.body !== place.body)),
    );
    for (const step of pending) {
      this.work.charge(place.body, 1 + step.operands.length);
      if (step.read === place) {
        this.#cycles.set(place, true);
        return true;
      }
      for (const source of step.read?.stores ?? []) if (runs(source)) pending.add(source);
      for (const operand of step.operands) pending.add(operand);
      for (const result of step.call?.returns ?? []) pending.add(result);
      if (
        step.action === "parameter" &&
        step.body.source.kind === "functionDeclaration" &&
        step.node.kind === "functionParameter"
      ) {
        const index = step.body.source.parameters.indexOf(step.node);
        for (const call of step.body.callers) {
          const input = call.operands[index];
          if (input) pending.add(input);
        }
      }
    }
    this.#cycles.set(place, false);
    return false;
  }

  // First definitions on every way back to this read, once each, including a way out of a loop.
  sources(read: Step, binding: Binding): Step[] {
    const found = new Set<Step>();
    const pending = new Set(read.before);
    for (const point of pending) {
      this.work.charge(read.body);
      const stretch = this.#stretch.get(point)!;
      const definitions = stretch.definitions.get(binding);
      let source = definitions?.[last(definitions, point.id)];
      for (let i = last(stretch.stops, point.id); i >= 0; i--) {
        const stop = stretch.stops[i]!;
        if (source && stop.id <= source.id) break;
        this.work.charge(read.body);
        if (change(this, stop, binding)) {
          source = stop;
          break;
        }
      }
      if (source) found.add(source);
      else if (stretch.first.action === "entry") found.add(stretch.first);
      else for (const previous of stretch.first.before) pending.add(previous);
    }
    return [...found];
  }
}

export function reach(request: TypeAnalysisRequest): Reach {
  return new Reach(request);
}
