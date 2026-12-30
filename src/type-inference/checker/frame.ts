import type { Binding, Body, Step } from "./reach.js";
import type { Run, Reason } from "./runs.js";
import { base, type Flow, type Shown, type Track } from "./flow.js";
import { aggregate, type Line } from "./known.js";
import { Place } from "./places.js";
import { TypeAnalysisRefused } from "../backend.js";
import type { Walk } from "./walk.js";
import {
  NONE,
  NULL,
  UNKNOWN,
  OUTSIDE,
  operation,
  contents,
  depthOf,
  join,
  part,
  listOf,
  trace,
  tested,
  has,
  uncertain,
  waits,
  type Value,
} from "./values.js";

export interface Caller {
  frame: Frame;
  step: Step;
}

const fixed = (value: Value): Line => ({ inputs: [], evaluate: () => value });
function map(id: number, transform: (v: Value) => Value): Line {
  return { inputs: [id], evaluate: (read) => transform(read(id)) };
}

function project(v: Value, track: Track) {
  if ("keys" in track) for (const _ of track.keys) v = part(v);
  return v;
}

export class Frame {
  readonly targets = new Map<Step, Frame>();
  readonly places = new Map<Binding, Place>();
  readonly incoming = new Set<Caller>();
  readonly result: Place;
  readonly returns: number;
  readonly entry: number;
  readonly #base: number;
  readonly #flow: Flow;
  readonly #ways: number[] = [];
  readonly #onNull = new Map<number, boolean>();
  #selector?: Binding;
  #nullResult?: Place;
  readonly #why: Run[] = [];
  readonly #held = new Map<Step, number>();
  readonly #rows = new Map<Track, Map<Step, number>>();
  readonly #ends = new Map<Track, number>();
  readonly #fromCaller = new Map<Binding | Shown, number>();
  readonly #links = new Map<Step, ((target: Frame) => void)[]>();
  readonly #edges = new Map<Step, Set<Frame>>();
  rank = -1;

  constructor(
    readonly walk: Walk,
    readonly body: Body,
    readonly reason: Reason,
    readonly args: readonly Value[],
    readonly parent?: Frame,
    readonly inBlock = !!parent,
  ) {
    this.#flow = walk.flow(body);
    this.#base = walk.reserve(body, body.steps.length);
    this.entry = this.#row(aggregate());
    this.returns = this.#row(aggregate());
    for (const binding of body.names) this.places.set(binding, this.#place(binding, binding.type));
    this.result = this.#place(undefined, body.result);
    for (const step of body.steps) if (step.write) this.#held.set(step, walk.reserve(body));
  }
  #row(line: Line) {
    const id = this.walk.reserve(this.body);
    this.walk.assign(id, line);
    return id;
  }
  #place(binding: Binding | undefined, written: Value | undefined) {
    const place = new Place(
      this.walk.reserve(this.body),
      this.#row(aggregate()),
      binding,
      written,
      this.walk.cycles.limit(binding ?? this.body),
      binding?.stores ?? this.body.returns,
    );
    this.walk.assign(place.id, { inputs: [], evaluate: () => place.value });
    return place;
  }
  place(binding: Binding): Place {
    if (binding.body === this.body) return this.places.get(binding)!;
    let owner = this.parent;
    while (owner && owner.body !== binding.body) owner = owner.parent;
    return (owner ?? this.walk.main).places.get(binding)!;
  }
  id(step: Step) {
    return this.#base + step.id;
  }
  value(step: Step) {
    return this.walk.table.get(this.id(step));
  }
  way(step: Step) {
    return this.#ways[step.id]!;
  }
  open(step: Step) {
    return has(this.walk.table.get(this.way(step)), "boolean");
  }
  runs(step: Step): Run {
    const run = this.#why[step.id];
    if (run) return run;
    if (this.open(step))
      return this.reason === "unused"
        ? { kind: "nobody", reason: "unused" }
        : { kind: "somebody", reason: this.reason };
    const on = waits(this.walk.table.get(this.way(step)));
    return on.length ? { kind: "pending", on } : { kind: "nobody", reason: "kind" };
  }
  finish() {
    for (const step of this.body.steps) {
      let run = this.runs(step);
      if (step.omission !== undefined && this.#given(step))
        run = { kind: "nobody", reason: "supplied" };
      else if (!this.open(step)) {
        const closed =
          step.excluded ||
          (!step.test &&
            !step.before.some((s) => {
              const before = this.#why[s.id];
              return s.id < step.id && before?.kind === "nobody" && before.reason === "kind";
            }));
        run = { kind: "nobody", reason: closed ? "path" : "kind" };
      }
      this.#why[step.id] = run;
      if (run.kind === "somebody" && run.reason === "live") this.walk.reached.add(step);
    }
  }

  #given(step: Step) {
    const index = step.omission ?? step.write?.parameter;
    return index === undefined ? undefined : this.args[index];
  }

  #previous(step: Step) {
    if (step.stage !== "parameter" || !step.inputs.length) return step.before;
    return [step.before[this.#given(step) ? 0 : 1]!];
  }

  #gate(way: number, value: number) {
    return this.#row({
      inputs: [way, value],
      evaluate: (read) => (has(read(way), "boolean") ? read(value) : NONE),
    });
  }

  #path(step: Step) {
    if (step.stage === "entry") return this.entry;
    // V30 §§17,30 exclude a fallthrough from while true. Rule 1.11
    // still checks the explicit statements behind it as runnable.
    const pastLoop = step.side === "else" && step.node.kind === "whileStatement" && step.excluded;
    if ((step.excluded && !pastLoop) || (step.omission !== undefined && this.#given(step)))
      return this.#row(fixed(NONE));
    // Back edges can bring another value, never the first trip into a loop.
    const from = this.#previous(step)
      .filter((s) => s.id < step.id && !(s.excluded && s.stage === "join"))
      .map((s) => this.way(s));
    const way = from.length === 1 ? from[0]! : this.#row(aggregate(from));
    if (from.length > 1 && this.#selector) {
      const side = this.#onNull.get(from[0]!);
      if (side !== undefined && from.every((id) => this.#onNull.get(id) === side))
        this.#onNull.set(way, side);
    }
    if (pastLoop) return this.#row(map(way, (v) => trace(v, { pastLoop: true })));
    if (step.stage === "end") return this.#row(map(way, (v) => v.filter((x) => !x.pastLoop)));
    const test = step.test;
    if (!test || step.node.kind !== "ifStatement") return way;
    const parameter = test.subject.read;
    const argument =
      parameter?.parameter !== undefined &&
      parameter.stores.length === 1 &&
      parameter.body === this.body;
    const value = argument ? this.id(parameter.stores[0]!) : this.id(test.subject);
    const branch = this.#row({
      inputs: [way, value],
      evaluate: (read) => {
        const active = read(way);
        if (!has(active, "boolean")) return active;
        const v = read(value);
        let result: Value = active.filter((x) => x.kind === "waiting");
        for (const x of v) {
          if (x.kind === "waiting") result = join(result, [x]);
          else if (
            x.kind === "outside" ||
            x.kind === "unknown" ||
            (test.keep === "only") === (x.kind === "null")
          )
            result = join(result, active);
        }
        return result;
      },
    });
    // V30 §17. An unknown argument can select different result kinds.
    // A second choice on the same side still owes one consistent result.
    if (argument && uncertain(this.args[parameter.parameter!] ?? NONE))
      this.#selector ??= parameter;
    const side =
      this.#selector && parameter === this.#selector ? test.keep === "only" : this.#onNull.get(way);
    if (side !== undefined) this.#onNull.set(branch, side);
    return branch;
  }

  resultAt(step: Step) {
    return this.#nullResult && this.#onNull.get(this.way(step)) ? this.#nullResult : this.result;
  }

  build() {
    for (const step of this.body.steps) this.#ways.push(this.#path(step));
    if (!this.result.written && this.#selector) {
      const sides = new Set(this.body.returns.map((s) => this.#onNull.get(this.way(s))));
      if (sides.size === 2 && !sides.has(undefined))
        this.#nullResult = this.#place(undefined, undefined);
    }
    for (const step of this.body.steps) {
      const id = this.id(step);
      const way = this.way(step);
      if (step.call || step.button) {
        this.walk.assign(id, aggregate());
        this.walk.watch(this, step);
      } else this.walk.assign(id, this.#line(step));
      if (step.write) this.#store(step, this.place(step.write), this.#held.get(step)!);
      if (
        this.body.source.kind === "functionDeclaration" &&
        (step.stage === "end" || step.statement?.kind === "returnStatement")
      ) {
        const output = this.walk.reserve(this.body);
        this.#store(step, this.resultAt(step), output);
        this.walk.table.include(this.returns, this.#gate(way, output));
      }
    }
  }

  #store(step: Step, place: Place, output: number) {
    const id = this.id(step);
    const before =
      step.node.kind === "assignmentStatement" && step.op.give === "copy" && !place.written
        ? this.before(step, step.write!)
        : undefined;
    this.walk.assign(output, {
      inputs: [id, place.id, ...(before === undefined ? [] : [before])],
      evaluate: (read) => {
        const type = read(place.id);
        // A restart can visit this store before its destination's row.
        // Using an empty type then would publish an unchecked value.
        if (!type.length && place.value.length) return NONE;
        const value = read(id);
        if (step.stage === "parameter" && place.written) return contents(place.written, value);
        let prior = before === undefined ? NONE : read(before);
        // A handler may run at several different waits. A clear inside it
        // remembers its own stores. The interrupted line keeps its own prior.
        if (this.body.registration) prior = prior.filter((x) => !x.unchanged);
        const held = place.held(value, type, prior);
        return held.map((x) =>
          x.cause === undefined ? { ...x, cause: step.node.span.start.line } : x,
        );
      },
    });
    this.walk.offer(this, step, place, output);
  }

  identical(left: Step, right: Step) {
    const path = this.#flow.read(left);
    return (
      !!path &&
      path === this.#flow.read(right) &&
      this.#flow.version(left.before[0]!, path) === this.#flow.version(right.before[0]!, path)
    );
  }

  #line(step: Step): Line {
    const inputs = step.inputs.map((s) => this.id(s));
    if (step.stage === "end") return fixed(NULL);
    if (step.stage === "branch" && step.write) return aggregate([this.id(step.before[0]!)]);
    if (step.stage === "parameter") {
      const binding = step.write!;
      const arg = this.#given(step);
      if (arg) return fixed(arg);
      if (!inputs.length) return fixed(binding.type ?? NONE);
      return map(inputs[0]!, (v) => trace(v, { fallback: this.id(step) }));
    }
    const op = step.op.give;
    if (typeof op !== "string") return fixed(op);
    switch (op) {
      case "read":
        return step.read
          ? aggregate([this.before(step.readAt ?? step, step.read)])
          : fixed(trace(OUTSIDE, { cause: step.node.span.start.line }));
      case "copy":
        return aggregate(inputs);
      case "item": {
        const path = this.#flow.read(step);
        if (path) return aggregate([this.before(step, path)]);
        return map(inputs[0]!, (v) => part(v));
      }
      case "list": {
        const cells = this.#row(aggregate(inputs));
        return map(cells, (v) => {
          if (depthOf(v, this.walk.depths) >= 255)
            throw new TypeAnalysisRefused("value-depth", 0, step.node.span, "file");
          if (!inputs.length) return trace(listOf(NONE, true), { cleared: true });
          return v.length ? listOf(v) : NONE;
        });
      }
      case "+":
      case "-": {
        const identical = this.identical(step.inputs[0]!, step.inputs[1]!);
        return {
          inputs,
          evaluate: (read) => operation(op, read(inputs[0]!), read(inputs[1]!), identical).value,
        };
      }
      case "call":
        throw new Error("Unresolved call");
      default:
        throw new Error(op satisfies never);
    }
  }

  #onTarget(step: Step, link: (target: Frame) => void) {
    let links = this.#links.get(step);
    if (!links) this.#links.set(step, (links = []));
    links.push(link);
    for (const target of this.#edges.get(step) ?? []) link(target);
  }

  link(caller: Caller, target: Frame) {
    const step = caller.step;
    if (target.body !== (step.call ?? step.button)) throw new Error("Unlisted call target");
    let known = this.#edges.get(step);
    if (!known) this.#edges.set(step, (known = new Set()));
    this.targets.set(step, target);
    if (known.has(target)) return;
    known.add(target);
    target.incoming.add(caller);
    if (step.call) this.walk.table.include(this.id(step), target.returns);
    const entry = target.reason === "unused" ? this.walk.always : this.way(step);
    this.walk.table.include(target.entry, entry);
    for (const [binding, row] of target.#fromCaller) this.#send(caller, binding, row);
    for (const link of this.#links.get(step) ?? []) link(target);
  }

  /** Delay construction, never evaluation. A requested version is allocated
   * before its predecessors, including a possible edge back to itself. */
  #after(step: Step, track: Track, uninterrupted = false): number {
    const at = this.#flow.after(step, track, uninterrupted);
    if (at.write === track) return this.#held.get(at)!;
    let rows = this.#rows.get(track);
    if (!rows) this.#rows.set(track, (rows = new Map()));
    let id = rows.get(at);
    if (id !== undefined) return id;
    const reserved = this.walk.reserve(this.body);
    rows.set(at, reserved);
    this.walk.defer(() => this.#connect(reserved, at, track));
    return reserved;
  }

  before(step: Step, track: Track) {
    const previous = this.#previous(step);
    if (previous.length === 1) return this.#after(previous[0]!, track);
    return this.#meet(previous, track);
  }

  #meet(previous: Step[], track: Track, local = false) {
    const sources = previous.map((s) => this.#after(s, track));
    const row = this.#row(aggregate(previous.map((s, i) => this.#gate(this.way(s), sources[i]!))));
    // A join wholly inside a closed side still has local values to check.
    // Only the live predecessors contribute at its boundary and at a return.
    if (local)
      this.walk.whenClosed(() => {
        if (!previous.some((s) => this.open(s)))
          for (const [i, step] of previous.entries()) {
            if (step.excluded && step.stage === "join") continue;
            this.walk.table.include(row, sources[i]!);
          }
      });
    return row;
  }

  #connect(id: number, at: Step, track: Track) {
    const binding = base(track);
    const assign = (line: Line) => this.walk.assign(id, line);
    if (at.stage === "entry") {
      if ("shown" in track) return assign(aggregate());
      if (this.body === binding.body) return assign(fixed(NONE));
      // Only a button can touch another function's local here. Its owner
      // supplies the original value on every unchanged return.
      if (!this.parent && binding.body !== this.walk.main.body)
        return assign(fixed(trace(UNKNOWN, { unchanged: true })));
      const place = this.place(binding);
      // Only values already brought to a call can decide an inferred
      // copy. In particular a later fill cannot type an earlier empty list.
      if (!place.written && !this.body.registration && this.reason === "live")
        return assign(
          map(this.#incoming(binding), (v) =>
            project(trace(v, { captured: place.id, unchanged: true }), track),
          ),
        );
      return assign({
        inputs: [place.id, place.lifetime],
        evaluate: (read) => project(place.entry(read(place.id), read(place.lifetime)), track),
      });
    }
    if ("keys" in track && at.write === binding)
      return assign(map(this.#held.get(at)!, (v) => project(v, track)));
    const selected = this.#flow.repeated(at, track);
    if (selected) return assign(aggregate([this.#after(selected, track)]));
    const from = this.#previous(at);
    // At a later uninterrupted wait every block that could have run at
    // earlier waits is still available. A write or a test starts a new version.
    const prior =
      from.length === 1
        ? this.#after(from[0]!, track, at.op.waits && !this.inBlock)
        : this.#meet(from, track, true);
    if ("shown" in track) {
      assign(aggregate([prior]));
      if (this.#flow.changes(at, track))
        this.#onTarget(at, (target) => {
          const summary = this.walk.effects.summary(target.body);
          if (at.button && summary.writes.has(binding)) {
            const output = target.#end(binding);
            const changed = this.#row(map(output, (v) => v.filter((x) => !x.unchanged)));
            this.walk.table.include(id, changed);
          }
          if (summary.installs.has(binding))
            this.walk.table.include(id, target.#end(target.#flow.shown(binding)));
        });
      return;
    }
    if (this.#flow.question(at) === track) {
      const test = at.test!;
      const same =
        this.#flow.version(test.subject.before[0]!, track) ===
        this.#flow.version(at.before[0]!, track);
      if (same) {
        const narrowed = this.#row(map(prior, (v) => tested(v, test.keep)));
        assign(aggregate([narrowed]));
        if (test.keep === "only")
          this.walk.whenClosed(() => {
            if (!this.open(at)) this.walk.table.include(id, this.#row(fixed(NULL)));
          });
        return;
      }
    }
    if (at.write && "keys" in track && track.keys.includes(at.write))
      return assign(map(this.before(at, binding), (v) => project(v, track)));
    const effects = this.walk.effects;
    const pause = !this.inBlock && effects.pauses(at);
    if (
      "keys" in track &&
      track.keys.some(
        (key) =>
          typeof key !== "number" &&
          ((at.call && effects.summary(at.call).writes.has(key)) ||
            (pause && effects.buttons.has(key))),
      )
    )
      return assign(map(this.#after(at, binding), (v) => project(v, track)));
    if (!(pause && effects.buttons.has(binding)) && !(at.call && this.#flow.changes(at, track)))
      return assign(aggregate([prior]));
    if (!at.call) {
      const effect = this.#row(
        map(this.#visible(at, binding), (v) => trace(project(v, track), { lost: true })),
      );
      return assign(aggregate([prior, effect]));
    }
    // A wait can be followed by a store or an exit. Only the returning
    // paths in the target know which changes survived the call.
    assign(aggregate());
    this.#onTarget(at, (target) => {
      const result = target.#end(binding);
      this.walk.table.include(
        id,
        this.#row({
          inputs: [prior, result],
          evaluate: (read) => {
            const after = read(result);
            const unchanged = after.some((x) => x.unchanged) ? read(prior) : NONE;
            const changed = project(
              after.filter((x) => !x.unchanged),
              track,
            );
            return join(unchanged, trace(changed, { lost: true }));
          },
        }),
      );
    });
  }

  #visible(at: Step, binding: Binding) {
    const shown = this.#flow.shown(binding);
    const local = this.before(at, shown);
    if (this.body.source.kind === "program" || this.inBlock) return local;
    return this.#row(aggregate([local, this.#incoming(shown)]));
  }

  #incoming(binding: Binding | Shown) {
    let row = this.#fromCaller.get(binding);
    if (row === undefined) {
      row = this.#row(aggregate());
      this.#fromCaller.set(binding, row);
      for (const caller of this.incoming) this.#send(caller, binding, row);
    }
    return row;
  }

  #send(caller: Caller, binding: Binding | Shown, row: number) {
    const { frame, step } = caller;
    if (!step.call || (frame.inBlock && "shown" in binding)) return;
    this.walk.defer(() => {
      const available =
        "shown" in binding ? frame.#visible(step, binding.shown) : frame.before(step, binding);
      this.walk.table.include(row, frame.#gate(frame.way(step), available));
    });
  }

  #end(track: Track): number {
    let end = this.#ends.get(track);
    if (end === undefined) {
      end = this.#meet([...this.body.returns, this.body.end], track);
      this.#ends.set(track, end);
    }
    return end;
  }
}
