import { TypeAnalysisRefused } from "../backend.js";
import { Cycles } from "./cycles.js";
import { stored } from "./contracts.js";
import { Effects } from "./effects.js";
import { Flow } from "./flow.js";
import { Frame, type Caller } from "./frame.js";
import { CallKinds } from "./kinds.js";
import { Known, type Line } from "./known.js";
import type { Place, Offer, Choice } from "./places.js";
import type { Body, Reach, Step } from "./reach.js";
import type { Reason } from "./runs.js";
import {
  BOOLEAN,
  NONE,
  UNKNOWN,
  brought,
  depthOf,
  has,
  listOf,
  same,
  waiting,
  waitsIn,
  type Value,
} from "./values.js";

const blank: Line = { inputs: [], evaluate: () => NONE };
interface Calls {
  readonly next: Map<number, Calls>;
  target?: Frame;
}
function branch(): Calls {
  return { next: new Map() };
}

interface Store {
  frame: Frame;
  step: Step;
}

/** New call targets and settled levels only add information. A change to a
 * place restarts its readers together, including arguments still awaiting
 * a result. Only the final target is published. */
export class Walk {
  readonly table: Known;
  readonly effects: Effects;
  readonly cycles: Cycles;
  readonly depths = new WeakMap<Value, number>();
  readonly main: Frame;
  readonly always: number;
  readonly #owner: Body[] = [];
  readonly #flows = new Map<Body, Flow>();
  readonly #todo = new Set<Caller>();
  readonly #watches = new Map<number, Set<Caller>>();
  readonly #affected = new Map<number, Set<Place>>();
  readonly #stores = new Map<Place, Store[]>();
  readonly #dirty = new Set<Place>();
  readonly #calls = new Map<Body, Calls>();
  readonly #kinds = new CallKinds();
  readonly #later: (() => void)[] = [];
  readonly #closed: (() => void)[] = [];
  readonly #missing = new Set<Caller>();
  readonly reached = new Set<Step>();
  readonly frames: Frame[] = [];
  #dead = false;
  rounds = 0;

  constructor(readonly graph: Reach) {
    this.table = new Known([], (id, n) => graph.work.charge(this.#owner[id]!, n));
    this.effects = new Effects(graph);
    this.cycles = new Cycles(graph);
    const root = graph.bodies[0]!;
    this.always = this.reserve(root);
    this.assign(this.always, { inputs: [], evaluate: () => BOOLEAN });
    this.main = this.create(root, "live", []);
    this.table.include(this.main.entry, this.always);
    this.#settle();
    // Supplied parameters do not execute their defaults. An unused
    // declaration checks them separately, without writing the live script.
    const seen = new Set(this.frames.map((f) => f.body));
    for (const body of graph.functions.values()) {
      if (seen.has(body)) continue;
      const frame = this.#select(body, "unused", [], false);
      this.table.include(frame.entry, this.always);
    }
    this.#settle();
    this.#dead = true;
    for (const place of this.#stores.keys())
      if (!place.value.length || has(place.value, "waiting")) this.#dirty.add(place);
    for (const caller of this.#missing) this.#todo.add(caller);
    this.#settle();
    for (const frame of this.frames) frame.finish();
  }

  flow(body: Body) {
    let flow = this.#flows.get(body);
    if (!flow) this.#flows.set(body, (flow = new Flow(this.graph, body, this.effects)));
    return flow;
  }
  defer(task: () => void) {
    this.#later.push(task);
  }
  whenClosed(task: () => void) {
    this.#closed.push(task);
  }
  reserve(body: Body, count = 1) {
    const lines: Line[] = [];
    for (let i = 0; i < count; i++) {
      this.#owner.push(body);
      lines.push(blank);
    }
    return this.table.append(lines);
  }
  assign(id: number, line: Line) {
    this.table.replace(id, line);
  }
  create(body: Body, reason: Reason, args: readonly Value[], parent?: Frame, inBlock = !!parent) {
    body.kinds++;
    const frame = new Frame(this, body, reason, args, parent, inBlock);
    frame.rank = this.frames.length;
    this.frames.push(frame);
    frame.build();
    return frame;
  }
  #listen<T>(map: Map<number, Set<T>>, id: number, what: T) {
    let set = map.get(id);
    if (!set) map.set(id, (set = new Set()));
    set.add(what);
  }
  watch(frame: Frame, step: Step) {
    const edge = { frame, step };
    this.#todo.add(edge);
    this.#missing.add(edge);
    this.#listen(this.#watches, frame.way(step), edge);
    for (const arg of step.inputs) this.#listen(this.#watches, frame.id(arg), edge);
  }
  offer(frame: Frame, step: Step, place: Place, output: number) {
    if (
      frame.reason !== "live" &&
      step.write &&
      step.write.body !== frame.body &&
      step.write.body === this.graph.bodies[0]
    )
      return;
    const way = frame.way(step);
    const live = this.reserve(frame.body);
    this.assign(live, {
      inputs: [way, output],
      evaluate: (read) => (has(read(way), "boolean") ? read(output) : NONE),
    });
    this.table.include(place.lifetime, live);
    if (place.written) return;
    let list = this.#stores.get(place);
    if (!list) this.#stores.set(place, (list = []));
    list.push({ frame, step });
    this.#listen(this.#affected, way, place);
    this.#listen(this.#affected, frame.id(step), place);
    this.#dirty.add(place);
  }

  #select(body: Body, reason: Reason, args: readonly Value[], inBlock: boolean): Frame {
    let key = this.#calls.get(body);
    if (!key) this.#calls.set(body, (key = branch()));
    const values = args.map((v, i) => this.cycles.bound(body.names[i]!, brought(v)));
    for (const id of [
      reason === "live" ? 0 : 1,
      Number(inBlock),
      ...values.map((v) => this.#kinds.key(v)),
    ]) {
      let next: Calls | undefined = key.next.get(id);
      if (!next) key.next.set(id, (next = branch()));
      key = next;
    }
    return (key.target ??= this.create(body, reason, values, undefined, inBlock));
  }

  #link(caller: Caller) {
    const { frame, step } = caller;
    const live = frame.open(step);
    if (!live && !this.#dead) return;
    const reason = live ? frame.reason : "unused";
    let target: Frame;
    if (step.button) {
      if (frame.targets.has(step)) return;
      target = this.create(step.button, reason, [], frame);
    } else {
      const args = step.inputs.map((s) => frame.value(s));
      const pending = (v: Value) => !v.length || waitsIn(v).size > 0;
      if (args.some(pending) && (!this.#dead || frame.targets.has(step))) return;
      target = this.#select(
        step.call!,
        reason,
        args.map((v, i) => {
          if (!pending(v)) return v;
          // A closed call can lack an item without losing the list around it.
          return step.inputs[i]!.op.give === "list" ? listOf(UNKNOWN) : UNKNOWN;
        }),
        frame.inBlock,
      );
    }
    this.#missing.delete(caller);
    frame.link(caller, target);
  }

  #solve() {
    for (;;) {
      this.rounds++;
      for (const task of this.#later) task();
      this.#later.length = 0;
      this.table.solve((id) => {
        for (const caller of this.#watches.get(id) ?? []) this.#todo.add(caller);
        for (const place of this.#affected.get(id) ?? []) this.#dirty.add(place);
      });
      // A call on a closed path needs the path's local values before
      // selecting a body. This applies also to bodies that call discovers.
      if (this.#dead && this.#closed.length) {
        for (const task of this.#closed) task();
        this.#closed.length = 0;
        continue;
      }
      if (!this.#todo.size) return;
      const batch = [...this.#todo].sort(
        (a, b) =>
          a.step.node.span.start.offset - b.step.node.span.start.offset ||
          a.frame.rank - b.frame.rank,
      );
      this.#todo.clear();
      for (const caller of batch) this.#link(caller);
    }
  }

  #offers(place: Place): Offer[] {
    const list = this.#stores.get(place)!;
    const offers: Offer[] = [];
    for (const { frame, step } of list) {
      this.graph.work.charge(frame.body);
      if (!frame.open(step)) continue;
      const value = stored(frame, step);
      if (depthOf(value, this.depths) > 255)
        throw new TypeAnalysisRefused("value-depth", 0, step.node.span, "file");
      offers.push({ step, value: value.length ? value : waiting(place.id), order: frame.rank });
    }
    if (!offers.length && this.#dead)
      for (const { frame, step } of list)
        offers.push({ step, value: stored(frame, step), order: frame.rank });
    return offers;
  }

  #settle() {
    const blocked = new Map<Place, Choice>();
    for (;;) {
      this.#solve();
      const changed: number[] = [];
      const update = (place: Place, choice: Choice) => {
        place.by = choice.by;
        if (!same(choice.value, place.value)) {
          place.value = choice.value;
          changed.push(place.id);
        }
      };
      for (const place of this.#dirty) {
        const offers = this.#offers(place);
        const choice = place.decide(offers);
        if (choice.needs.length) blocked.set(place, choice);
        else blocked.delete(place);
        update(place, choice);
      }
      this.#dirty.clear();
      if (!changed.length && blocked.size) {
        let first = Infinity;
        for (const [, choice] of blocked)
          if (choice.by) first = Math.min(first, choice.by.node.span.start.offset);
        for (const [place, choice] of blocked) {
          if ((choice.by?.node.span.start.offset ?? Infinity) !== first) continue;
          blocked.delete(place);
          update(place, place.decide(this.#offers(place), true));
        }
      }
      if (!changed.length) {
        if (blocked.size) continue;
        break;
      }
      this.table.restart(changed);
    }
  }

  verify() {
    if (this.#missing.size) throw new Error("Missing call target");
    for (const place of this.#stores.keys()) place.verify(this.#offers(place));
    for (const frame of this.frames) {
      for (const step of frame.body.steps)
        if (waitsIn(frame.value(step)).size)
          throw new Error("Waiting at " + step.node.span.start.offset);
    }
  }
}
