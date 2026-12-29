import type { Expression } from "../../ast.js";
import { TypeAnalysisRefused } from "../backend.js";
import { Effects } from "./effects.js";
import { Frame, type Caller } from "./frame.js";
import { included } from "./flow.js";
import { CallKinds } from "./kinds.js";
import { Known, type Line } from "./known.js";
import type { Place, Offer, Choice } from "./places.js";
import type { Body, Reach, Step } from "./reach.js";
import type { Reason } from "./runs.js";
import { NONE, UNKNOWN, brought, depthOf, passing, same, waitsIn, type Value } from "./values.js";

const blank: Line = { inputs: [], evaluate: () => NONE };
interface Calls {
  readonly next: Map<number, Calls>;
  target?: Frame;
}
function branch(): Calls {
  return { next: new Map() };
}

/** The one table carries reads, stores, effects and results across every
 * activation. A call changes its links only between rounds of increasing values. */
export class Walk {
  readonly table: Known;
  readonly effects: Effects;
  readonly effectsDue = new Set<Frame>();
  readonly main: Frame;
  readonly #owner: Body[] = [];
  readonly #todo = new Set<Caller>();
  readonly #listeners = new Map<number, Caller>();
  readonly #calls = new Map<Body, Calls>();
  readonly #arguments = new Map<Body, number[]>();
  readonly #kinds = new CallKinds();
  #point = -1;
  readonly #roots: Frame[] = [];
  frames: Frame[] = [];
  rounds = 0;

  constructor(readonly graph: Reach) {
    this.table = new Known([], (id, n) => {
      graph.work.charge(this.#owner[id]!, n);
      const caller = this.#listeners.get(id);
      if (caller) this.#todo.add(caller);
    });
    this.effects = new Effects(graph);
    this.main = this.create(graph.bodies[0]!, "live", []);
    this.#roots.push(this.main);
    this.#settle();
    const seen = new Set(this.frames.map((f) => f.body));
    for (const body of graph.functions.values()) {
      const node = body.source;
      if (node.kind !== "functionDeclaration") continue;
      if (node.parameters.some((p) => p.defaultValue))
        this.#roots.push(this.#select(body, "declaration", [], false));
      else if (!seen.has(body)) this.#roots.push(this.#select(body, "unused", [], false));
    }
    if (this.#roots.length > 1) this.#settle();
  }

  reserve(body: Body, count = 1) {
    const lines = [];
    for (let i = 0; i < count; i++) {
      this.#owner.push(body);
      lines.push(blank);
    }
    return this.table.append(lines);
  }
  assign(id: number, line: Line) {
    this.table.replace(id, line);
  }
  create(body: Body, reason: Reason, args: readonly Value[], parent?: Frame, required = false) {
    body.kinds++;
    const frame = new Frame(this, body, reason, args, parent, required);

    frame.build();
    this.effectsDue.add(frame);
    return frame;
  }
  watch(frame: Frame, step: Step) {
    const edge = { frame, step };
    this.#todo.add(edge);
    for (const arg of step.inputs) this.#listeners.set(frame.id(arg), edge);
  }
  #select(body: Body, reason: Reason, args: readonly Value[], required: boolean): Frame {
    let key = this.#calls.get(body);
    if (!key) this.#calls.set(body, (key = branch()));
    const ids = this.#arguments.get(body) ?? body.names.map(() => this.#point--);
    this.#arguments.set(body, ids);
    const values = args.map((v, i) => passing(v, ids[i]!));
    const numbers = [reason === "live" ? 0 : reason === "unused" ? 1 : required ? 2 : 3];
    for (const v of values) {
      const shape = brought(v);
      numbers.push(this.#kinds.key(shape));
      if (reason === "declaration") numbers.push(Number(v.some((x) => x.fallback !== undefined)));
    }
    for (const id of numbers) {
      let next: Calls | undefined = key.next.get(id);
      if (!next) key.next.set(id, (next = branch()));
      key = next;
    }
    return (key.target ??= this.create(body, reason, values, undefined, required));
  }

  #link({ frame, step }: Caller, force: boolean) {
    const run = frame.runs(step);
    const args = step.inputs.map((s) => frame.value(s));
    if (!force && args.some((v) => !v.length)) return false;
    // Keep an installed dependency while the result it supplies is waiting.
    // Replacing it by a call on its own wait would disconnect the result.
    const installed = frame.targets.get(step);
    const pending = (v: Value) => waitsIn(v).size > 0;
    if (
      installed &&
      ((pending(installed.result.value) && !installed.args.some(pending)) || args.some(pending))
    )
      return true;
    const target = this.#select(
      step.call!,
      run.kind === "somebody" ? run.reason : "unused",
      args.map((v) => (v.length ? v : UNKNOWN)),
      frame.required || step.omission !== undefined,
    );
    frame.link(step, target);
    return true;
  }

  #solve() {
    const deferred = new Set<Caller>();
    for (;;) {
      this.rounds++;
      for (const frame of this.effectsDue) {
        this.effectsDue.delete(frame);
        frame.connect();
      }
      this.table.solve((id) => {
        const caller = this.#listeners.get(id);
        if (caller) this.#todo.add(caller);
      });
      if (!this.#todo.size && !deferred.size) break;
      const force = !this.#todo.size;
      const batch = [...(force ? deferred : this.#todo)];
      this.#todo.clear();
      for (const caller of batch) {
        if (this.#link(caller, force)) deferred.delete(caller);
        else deferred.add(caller);
      }
    }
  }

  #offers() {
    const offers = new Map<Place, Offer[]>();
    const reached = new Set(this.#roots);
    this.frames = [];
    for (const frame of reached) {
      frame.rank = this.frames.length;
      this.frames.push(frame);
      const { body } = frame;
      this.graph.work.charge(body, body.steps.length);
      for (const place of frame.places.values()) offers.set(place, []);
      if (body.source.kind === "functionDeclaration") offers.set(frame.result, []);
      for (const step of body.steps) {
        const target = frame.targets.get(step);
        if (target) reached.add(target);
        const run = frame.runs(step);
        if (!included(run)) continue;
        if (!step.write && step.stage !== "end" && step.statement?.kind !== "returnStatement")
          continue;
        const place = step.write ? frame.place(step.write) : frame.result;
        if (step.write && step.write.body !== body && frame.reason !== "live" && !frame.parent)
          continue;
        const list = offers.get(place);
        if (!list) continue;
        if (
          step.write?.body !== body &&
          step.write?.body === this.main.body &&
          frame.reason !== "live"
        )
          continue;
        const value = frame.value(step);
        if (depthOf(value) > 255)
          throw new TypeAnalysisRefused("value-depth", 0, step.node.span, "file");
        list.push({ step, value, order: frame.rank });
      }
    }
    return offers;
  }

  #settle() {
    for (;;) {
      this.#solve();
      const offered = this.#offers();
      const changes = new Map<Place, Choice>();
      const blocked = new Map<Place, Choice>();
      for (const [place, offers] of offered) {
        if (place.written) continue;
        const choice = place.decide(offers);
        if (choice.needs.length) {
          blocked.set(place, choice);
          continue;
        }
        place.by = choice.by;
        if (!same(choice.value, place.value)) changes.set(place, choice);
      }
      if (!changes.size && blocked.size) {
        let first = Infinity;
        let selected: Value | undefined;
        for (const [place, choice] of blocked) {
          const order = choice.by?.node.span.start.offset ?? Number.MAX_SAFE_INTEGER;
          if (order > first) continue;
          const decided = place.decide(offered.get(place)!, true);
          if (same(place.value, decided.value)) continue;
          if (order === first && selected && !same(selected, decided.value)) continue;
          if (order < first) changes.clear();
          first = order;
          selected = decided.value;
          changes.set(place, decided);
        }
      }
      if (!changes.size) break;
      const ids = [];
      for (const [place, choice] of changes) {
        place.by = choice.by;
        place.value = choice.value;
        ids.push(place.id);
      }
      this.table.restart(ids);
    }
  }
}

export function valueAt(frame: Frame, expression: Expression) {
  const step = frame.body.steps.find((s) => s.expression === expression || s.node === expression);
  return step ? frame.value(step) : undefined;
}
