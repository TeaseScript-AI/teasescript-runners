import type { Binding, Body, Step } from "./reach.js";
import { pathOf } from "./reach.js";
import { runs, type Reason, type Decision } from "./runs.js";
import { Flow, included, type Feed } from "./flow.js";
import type { Line } from "./known.js";
import { Place } from "./places.js";
import { TypeAnalysisRefused } from "../backend.js";
import type { Walk } from "./walk.js";
import {
  NONE,
  NULL,
  OUTSIDE,
  UNKNOWN,
  arithmetic,
  depthOf,
  join,
  part,
  listOf,
  trace,
  tested,
  type Value,
} from "./values.js";

const fixed = (value: Value): Line => ({ inputs: [], evaluate: () => value });
function combine(inputs: readonly number[], map: (v: Value) => Value = (x) => x): Line {
  return { inputs, evaluate: (read) => map(inputs.reduce((v, id) => join(v, read(id)), NONE)) };
}

export interface Caller {
  frame: Frame;
  step: Step;
}
export class Frame {
  readonly targets = new Map<Step, Frame>();
  readonly places = new Map<Binding, Place>();
  readonly incoming = new Set<Caller>();
  /** Waits in these frames can see a registration made here. */
  readonly installations = new Set<Frame>();
  readonly runs: Decision;
  readonly result: Place;
  readonly #base: number;
  readonly #flow: Flow;
  readonly #feeds = new Map<Feed, number>();
  readonly #held = new Map<Step, number>();
  readonly #output = new Map<Binding, number>();
  readonly #entry = new Map<Binding, number>();
  readonly #effects = new Map<Feed, number>();
  readonly #ends: Step[];
  readonly returns: number;
  rank = -1;
  constructor(
    readonly walk: Walk,
    readonly body: Body,
    readonly reason: Reason,
    readonly args: readonly Value[],
    readonly parent?: Frame,
    readonly required = false,
  ) {
    this.runs = runs(body, reason, args);
    this.#flow = new Flow(walk.graph, this.runs, (s, b) => walk.effects.changes(s, b));
    this.#ends = [...body.returns, body.end].filter((s) => included(this.runs(s)));
    this.#base = walk.reserve(body, body.steps.length);
    for (const binding of body.names) this.places.set(binding, this.#place(binding, binding.type));
    this.result = this.#place(undefined, body.result);
    this.returns = walk.reserve(body);
    for (const step of body.steps) if (step.write) this.#held.set(step, walk.reserve(body));
  }
  #place(binding: Binding | undefined, type: Value | undefined) {
    const place = new Place(this.walk.reserve(this.body), binding, type);
    this.walk.assign(place.id, { inputs: [], evaluate: () => place.value });
    return place;
  }
  place(binding: Binding): Place {
    if (binding.body === this.body) return this.places.get(binding)!;
    let frame = this.parent;
    while (frame && frame.body !== binding.body) frame = frame.parent;
    return (frame ?? this.walk.main).places.get(binding)!;
  }
  id(step: Step) {
    return this.#base + step.id;
  }
  value(step: Step) {
    return this.walk.table.get(this.id(step));
  }

  build() {
    for (const step of this.body.steps) {
      if (step.call) {
        this.walk.watch(this, step);
      } else this.walk.assign(this.id(step), this.#line(step));
      if (step.write) {
        const place = this.place(step.write);
        const id = this.id(step);
        const prior =
          step.node.kind === "assignmentStatement" &&
          step.inputs[0]?.node.kind === "listLiteral" &&
          !step.inputs[0].inputs.length
            ? this.before(step, step.write)
            : undefined;
        this.walk.assign(this.#held.get(step)!, {
          inputs: [id, place.id, ...(prior === undefined ? [] : [prior])],
          evaluate: (read) =>
            step.stage === "parameter" &&
            place.written &&
            !place.written.some((x) => x.kind === "list" && !x.item.length)
              ? read(place.id)
              : read(place.id).length
                ? place.held(
                    read(id),
                    read(place.id),
                    prior === undefined ? undefined : read(prior),
                  )
                : NONE,
        });
      }
      if (step.button) {
        const why = this.runs(step);
        const child = this.walk.create(
          step.button,
          why.kind === "somebody" ? why.reason : "unused",
          [],
          this,
          this.required,
        );
        this.targets.set(step, child);
      }
    }
    const ends = this.#ends.map((s) => this.id(s));
    const place = this.result;
    this.walk.assign(this.returns, {
      inputs: [...ends, place.id],
      evaluate: (read) => {
        if (!ends.length) return UNKNOWN;
        if (!read(place.id).length) return NONE;
        if (place.written && !place.written.some((x) => x.kind === "list" && !x.item.length))
          return place.written;
        let result = NONE;
        for (const id of ends)
          result = join(result, place.held(read(id), read(place.id), undefined, ends.length > 1));
        return result;
      },
    });
  }

  #line(step: Step): Line {
    const inputs = step.inputs.map((s) => this.id(s));
    if (step.stage === "end") return fixed(NULL);
    if (step.stage === "branch" && step.write?.site.kind === "forStatement")
      return combine([this.id(step.before[0]!)]);
    if (step.stage === "parameter") {
      const binding = step.write!;
      const arg = this.args[binding.parameter!];
      if (arg) return fixed(arg);
      if (!inputs.length) return fixed(binding.type ?? UNKNOWN);
      return combine(inputs, (v) => trace(v, { fallback: this.id(step) }));
    }
    const op = step.op.give;
    if (typeof op !== "string") return fixed(op);
    switch (op) {
      case "read":
        return step.read ? combine([this.before(step, step.read)]) : fixed(OUTSIDE);
      case "copy":
        return combine(inputs);
      case "item": {
        const filter = this.#itemTest(step);
        return { inputs, evaluate: (read) => tested(part(read(inputs[0]!)), filter) };
      }
      case "list":
        return combine(inputs, (v) => {
          if (depthOf(v) >= 255)
            throw new TypeAnalysisRefused("value-depth", 0, step.node.span, "file");
          return v.length || !inputs.length ? listOf(v, !inputs.length) : NONE;
        });
      case "+":
      case "-":
        return { inputs, evaluate: (read) => arithmetic(op, read(inputs[0]!), read(inputs[1]!)) };
      case "call":
        throw new Error("Unresolved call");
      default:
        throw new Error(op satisfies never);
    }
  }

  #itemTest(step: Step) {
    const path = pathOf(step);
    if (!path?.keys.length) return "with";
    const seen = new Set<Step>();
    let at = step;
    while (at.before.length === 1 && !seen.has(at)) {
      seen.add(at);
      at = at.before[0]!;
      if (
        (at.write && (at.write === path.binding || path.keys.includes(at.write))) ||
        this.walk.effects.changes(at, path.binding)
      )
        break;
      if (
        at.test?.binding === path.binding &&
        at.test.keys.length === path.keys.length &&
        at.test.keys.every((k, i) => k === path.keys[i])
      )
        return at.test.keep;
    }
    return "with";
  }

  before(step: Step, binding: Binding) {
    const start = this.#flow.before(step, binding);
    const pending: Feed[] = [];
    const link = (feed: Feed) => {
      const known = this.#feeds.get(feed);
      if (known !== undefined) return known;
      if (feed.at.write === binding) {
        const input = this.#held.get(feed.at)!;
        return input;
      }
      const id = this.walk.reserve(this.body);
      this.#feeds.set(feed, id);
      pending.push(feed);
      return id;
    };
    const source = link(start);
    while (pending.length) {
      const feed = pending.pop()!;
      const id = this.#feeds.get(feed)!;
      const at = feed.at;
      if (at.stage === "entry") {
        this.#entry.set(binding, id);
        this.#start(binding, id);
      } else {
        const inputs = feed.from.map(link);
        if (this.walk.effects.changes(at, binding)) {
          this.#effects.set(feed, id);
          this.walk.assign(id, combine(inputs));
        } else {
          const test = at.test;
          const keep = test?.binding === binding && !test.keys.length ? test.keep : "with";
          this.walk.assign(
            id,
            combine(inputs, (v) => tested(v, keep)),
          );
        }
      }
    }
    return source;
  }

  #start(binding: Binding, id: number) {
    const place = this.place(binding);
    const inputs: number[] = [];
    const site = binding.site;
    if (
      this.body !== binding.body &&
      site.kind === "letStatement" &&
      (site.constant || binding.stores[0]?.inputs[0]?.node.kind === "listLiteral")
    ) {
      if (this.body.registration && this.parent)
        inputs.push(this.parent.before(this.body.registration, binding));
      else
        for (const caller of this.incoming)
          if (caller.frame.body === binding.body)
            inputs.push(caller.frame.before(caller.step, binding));
    }
    this.walk.assign(id, {
      inputs: [place.id, ...inputs],
      evaluate: (read) =>
        place.entry(
          read(place.id),
          inputs.length ? inputs.reduce((v, i) => join(v, read(i)), NONE) : undefined,
        ),
    });
  }

  #end(binding: Binding) {
    let id = this.#output.get(binding);
    if (id !== undefined) return id;
    id = this.walk.reserve(this.body);
    this.#output.set(binding, id);
    const sources = this.#ends.map((s) => this.before(s, binding));
    if (!sources.length) sources.push(this.place(binding).id);
    this.walk.assign(id, combine(sources));
    this.walk.effectsDue.add(this);
    return id;
  }

  connect() {
    for (const [binding, id] of this.#entry) this.#start(binding, id);
    for (const [feed, id] of this.#effects) {
      const { at, variable } = feed;
      let inputs = feed.from.map((f) => this.#feeds.get(f) ?? this.#held.get(f.at)!);
      const target = this.targets.get(at);
      if (target && this.walk.effects.writes(at, variable)) inputs = [target.#end(variable)];
      const interrupts = this.walk.effects.interrupt(at, variable)
        ? this.walk.effects.handlers(this, at, variable)
        : [];
      const changes = interrupts.map((b) => b.#end(variable));
      this.walk.assign(id, {
        inputs: [...inputs, ...changes],
        evaluate: (read) => {
          const before = inputs.reduce((v, i) => join(v, read(i)), NONE);
          if (!changes.length) return before;
          const changed = changes.reduce((v, i) => join(v, read(i)), NONE);
          return join(before, trace(changed, { lost: id }));
        },
      });
    }
  }

  link(step: Step, target: Frame) {
    const previous = this.targets.get(step);
    if (previous === target) return;
    if (previous)
      for (const edge of previous.incoming)
        if (edge.frame === this && edge.step === step) previous.incoming.delete(edge);
    this.targets.set(step, target);
    target.incoming.add({ frame: this, step });
    this.walk.assign(this.id(step), combine([target.returns]));
    this.walk.effectsDue.add(this);
    this.walk.effectsDue.add(target);
    for (const observer of this.installations) this.walk.effectsDue.add(observer);
  }
}
