import type { Binding, Body, Path, Reach, Step } from "./reach.js";
import type { Effects } from "./effects.js";

export interface Shown {
  readonly shown: Binding;
}
export type Track = Binding | Path | Shown;

export function base(track: Track) {
  return "shown" in track ? track.shown : "binding" in track ? track.binding : track;
}

interface Paths {
  path?: Path;
  readonly children: Map<Binding | number, Paths>;
}
const pauses = Symbol();

/** Index a body's versions once. A change inside an arm also makes a
 * version at its boundaries, so an unrelated branch needs no row at all.
 * The predecessors of a boundary are its source edges, including back edges. */
export class Flow {
  readonly #events = new Map<Track | symbol, Step[]>();
  readonly #paths = new Map<Binding, Paths>();
  readonly #affected = new Map<Binding, Set<Path>>();
  readonly #shown = new Map<Binding, Shown>();
  readonly #changes = new Map<Step, Set<Track>>();
  readonly #questions = new Map<Step, Track>();
  readonly #reads = new Map<Step, Track>();
  readonly #repeated = new Map<Step, Step>();

  constructor(
    readonly graph: Reach,
    readonly body: Body,
    readonly effects: Effects,
  ) {
    for (const step of body.steps) {
      if (step.read) this.#reads.set(step, step.read);
      if (step.path) this.#reads.set(step, this.#path(step.path));
      if (step.test) this.#questions.set(step, this.#path(step.test));
    }
    const sets = new Map<Track | symbol, Set<Step>>();
    const mark = (step: Step, track: Track | symbol) => {
      let events = sets.get(track);
      if (!events) sets.set(track, (events = new Set()));
      events.add(step);
      for (let region = step.region; region; region = region.outer) {
        if (region.edges.length && events.has(region.edges[0]!) && region.edges[0] !== step) break;
        graph.work.charge(body, region.edges.length);
        for (const edge of region.edges) events.add(edge);
      }
    };
    for (const step of body.steps) {
      const change = (track: Track) => {
        mark(step, track);
        let tracks = this.#changes.get(step);
        if (!tracks) this.#changes.set(step, (tracks = new Set()));
        tracks.add(track);
      };
      const write = (binding: Binding) => {
        change(binding);
        for (const path of this.#affected.get(binding) ?? []) change(path);
      };
      if (step.write) write(step.write);
      const question = this.#questions.get(step);
      if (question) change(question);
      if (effects.pauses(step)) mark(step, pauses);
      const target = step.call ?? step.button;
      if (!target) continue;
      const summary = effects.summary(target);
      for (const binding of summary.writes) {
        if (step.button) change(this.shown(binding));
        else write(binding);
      }
      for (const binding of summary.installs) change(this.shown(binding));
    }
    // Two tests of one saved answer select the same arm. An expression
    // evaluated twice (even the same words) can draw a different answer.
    const last = new Map<Binding, Step>();
    const again = new Map<Step, Step>();
    for (const end of body.steps) {
      if (end.stage !== "join" || end.node.kind !== "ifStatement") continue;
      const edges = end.region!.edges;
      if (edges.length !== 3 || end.before.length !== 2) continue;
      const flag = edges[0]!.before[0]!.inputs[0]?.read;
      if (!flag || flag.stores.length !== 1) continue;
      const store = flag.stores[0]!;
      const copy = store.node.kind === "letStatement" && store.inputs[0]?.read;
      const key = copy && copy.stores.length === 1 ? copy : flag;
      const previous = last.get(key);
      if (previous && previous.id < edges[0]!.id) {
        again.set(previous, edges[0]!);
        this.#repeated.set(edges[0]!, previous);
        this.#repeated.set(edges[1]!, previous);
      }
      last.set(key, end);
    }
    for (const [track, set] of sets) {
      // Mark the next test of an actual change. Propagating the marks
      // themselves would copy every prior change to every later test.
      const original = [...set];
      for (const changed of original) {
        const branch = again.get(changed);
        if (branch) mark(branch, track);
      }
      this.#events.set(
        track,
        [...set].sort((a, b) => a.id - b.id),
      );
    }
  }

  repeated(step: Step, track: Track) {
    const previous = this.#repeated.get(step);
    if (previous && this.version(step.before[0]!, track) === previous)
      return previous.before[step.side === "then" ? 0 : 1];
  }

  #path(path: Path): Track {
    const binding = path.binding;
    if (!path.keys.length) return binding;
    let node: Paths = this.#paths.get(binding) ?? { children: new Map() };
    this.#paths.set(binding, node);
    for (const key of path.keys) {
      let next = node.children.get(key);
      if (!next) node.children.set(key, (next = { children: new Map() }));
      node = next;
    }
    if (!node.path) {
      node.path = path;
      for (const key of [binding, ...path.keys]) {
        if (typeof key === "number") continue;
        let set = this.#affected.get(key);
        if (!set) this.#affected.set(key, (set = new Set()));
        set.add(path);
      }
    }
    return node.path;
  }

  shown(binding: Binding): Shown {
    let key = this.#shown.get(binding);
    if (!key) this.#shown.set(binding, (key = { shown: binding }));
    return key;
  }

  read(step: Step) {
    return this.#reads.get(step);
  }
  question(step: Step) {
    return this.#questions.get(step);
  }
  changes(step: Step, track: Track) {
    return !!this.#changes.get(step)?.has(track);
  }

  after(step: Step, track: Track, uninterrupted = false): Step {
    return this.version(step, track, uninterrupted);
  }
  version(step: Step, track: Track, uninterrupted = false): Step {
    const event = this.#last(step, track);
    if (uninterrupted || "shown" in track) return event;
    if (
      !this.effects.buttons.has(base(track)) &&
      !(
        "keys" in track &&
        track.keys.some((k) => typeof k !== "number" && this.effects.buttons.has(k))
      )
    )
      return event;
    const wait = this.#last(step, pauses);
    return wait.id > event.id ? wait : event;
  }

  #last(step: Step, key: Track | symbol): Step {
    const events = this.#events.get(key);
    if (!events) return this.body.steps[0]!;
    let l = 0,
      r = events.length;
    while (l < r) {
      const mid = (l + r) >>> 1;
      if (events[mid]!.id <= step.id) l = mid + 1;
      else r = mid;
    }
    return events[l - 1] ?? this.body.steps[0]!;
  }
}
