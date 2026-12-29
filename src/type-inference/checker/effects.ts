import type { Binding, Body, Reach, Step } from "./reach.js";
import type { Frame } from "./frame.js";
import { included } from "./flow.js";

interface Changes {
  waits: boolean;
  readonly writes: Set<Binding>;
  readonly buttons: Set<Binding>;
}
const empty = (): Changes => ({ waits: false, writes: new Set(), buttons: new Set() });

/** Which references can a call touch? This conservative index bounds the
 * dependency graph. Only the selected body's actual paths supply values. */
export class Effects {
  readonly #byBody = new Map<Body, Changes>();
  readonly #shared = new Set<Binding>();
  constructor(graph: Reach) {
    const callers = new Map<Body, Set<Body>>();
    for (const body of graph.bodies) {
      const summary = empty();
      this.#byBody.set(body, summary);
      for (const step of body.steps) {
        if (step.write && step.write.body !== body) summary.writes.add(step.write);
        summary.waits ||= step.op.waits;
        const nested = step.call ?? step.button;
        if (!nested) continue;
        const set = callers.get(nested) ?? new Set();
        set.add(body);
        callers.set(nested, set);
      }
    }
    const todo = new Set(graph.bodies);
    for (const body of todo) {
      todo.delete(body);
      const child = this.#byBody.get(body)!;
      for (const outer of callers.get(body) ?? []) {
        const parent = this.#byBody.get(outer)!;
        const size = parent.writes.size + parent.buttons.size + Number(parent.waits);
        if (!body.registration) parent.waits ||= child.waits;
        for (const write of child.writes) {
          if (body.registration) {
            parent.buttons.add(write);
            this.#shared.add(write);
          } else if (write.body !== outer) parent.writes.add(write);
        }
        for (const write of child.buttons) parent.buttons.add(write);
        if (size !== parent.writes.size + parent.buttons.size + Number(parent.waits))
          todo.add(outer);
      }
    }
  }

  writes(step: Step, variable: Binding) {
    return !!step.call && this.#byBody.get(step.call)!.writes.has(variable);
  }
  interrupt(step: Step, variable: Binding) {
    return (
      this.#shared.has(variable) &&
      (step.op.waits || (!!step.call && this.#byBody.get(step.call)!.waits))
    );
  }
  changes(step: Step, variable: Binding) {
    return this.writes(step, variable) || this.interrupt(step, variable);
  }

  /** Which blocks could already have been registered on reaching this wait?
   * Follow back edges and the actual calls that installed handlers. */
  handlers(frame: Frame, wait: Step, variable: Binding): Frame[] {
    const blocks = new Set<Frame>();
    const scan = new Set<Frame>();
    const include = (step: Step, target: Frame) => {
      if (step.button) blocks.add(target);
      if (this.#byBody.get(target.body)!.buttons.has(variable)) scan.add(target);
    };
    const steps = new Set(wait.before);
    if (wait.call) steps.add(wait);
    for (const step of steps) {
      if (!included(frame.runs(step))) continue;
      frame.walk.graph.work.charge(frame.body);
      const target = frame.targets.get(step);
      if (target) include(step, target);
      for (const before of step.before) steps.add(before);
    }
    for (const inner of scan) {
      inner.installations.add(frame);
      for (const [step, target] of inner.targets) {
        if (!included(inner.runs(step))) continue;
        include(step, target);
      }
    }
    return [...blocks].filter((b) => this.#byBody.get(b.body)!.writes.has(variable));
  }
}
