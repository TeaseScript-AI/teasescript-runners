import type { Binding, Body, Reach, Step } from "./reach.js";

interface Changes {
  waits: boolean;
  readonly writes: Set<Binding>;
  readonly installs: Set<Binding>;
}

/** A sparse index of possible destinations. The selected frame's rows decide
 * whether a particular call reaches a store, an installation or a wait. */
export class Effects {
  readonly #byBody = new Map<Body, Changes>();
  readonly buttons = new Set<Binding>();
  constructor(graph: Reach) {
    const callers = new Map<Body, Set<Body>>();
    for (const body of graph.bodies) {
      const summary: Changes = { waits: false, writes: new Set(), installs: new Set() };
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
      const child = this.summary(body);
      for (const outer of callers.get(body) ?? []) {
        const parent = this.summary(outer);
        graph.work.charge(outer, 1 + child.writes.size + child.installs.size);
        const size = parent.writes.size + parent.installs.size + Number(parent.waits);
        if (!body.registration) parent.waits ||= child.waits;
        for (const write of child.writes) {
          if (body.registration) {
            parent.installs.add(write);
            this.buttons.add(write);
          } else if (write.body !== outer) parent.writes.add(write);
        }
        for (const write of child.installs) parent.installs.add(write);
        if (size !== parent.writes.size + parent.installs.size + Number(parent.waits))
          todo.add(outer);
      }
    }
  }

  summary(body: Body) {
    return this.#byBody.get(body)!;
  }

  pauses(step: Step) {
    return step.op.waits || (step.call && this.summary(step.call).waits);
  }
}
