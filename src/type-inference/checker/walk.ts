import { TypeAnalysisRefused } from "../backend.js";
import { runs, type Body, type Binding, type Step } from "./graph.js";
import { change } from "./changes.js";
import type { Reach } from "./reach.js";
import { Known, components, type Line } from "./known.js";
import { Calls } from "./calls.js";
import { Place } from "./places.js";
import {
  BOOLEAN,
  NONE,
  NULL,
  NUMBER,
  OUTSIDE,
  TEXT,
  UNKNOWN,
  WHOLE,
  arithmetic,
  decide,
  depthOf,
  has,
  indexed,
  join,
  landed,
  listOf,
  part,
  remember,
  same,
  tested,
  waiting,
  written,
  waitsIn,
  type Value,
} from "./values.js";

function expressionValue(step: Step, arg: (index: number) => Value): Value {
  const { node, operands } = step;
  switch (node.kind) {
    case "identifier":
      return OUTSIDE;
    case "numberLiteral":
      return node.numericType === "integer" ? WHOLE : NUMBER;
    case "booleanLiteral":
    case "interactionExpression":
      return BOOLEAN;
    case "nullLiteral":
      return NULL;
    case "stringLiteral":
      return TEXT;
    case "listLiteral": {
      const item = operands.reduce((sum, _, i) => join(sum, arg(i)), NONE);
      if (operands.length && !item.length) return NONE;
      if (depthOf(item) >= 255) throw new TypeAnalysisRefused("value-depth", 0, node.span, "file");
      return listOf(item, operands.length === 0);
    }
    case "indexExpression":
      return indexed(arg(0));
    case "binaryExpression":
      return node.operator === "+" || node.operator === "-"
        ? arithmetic(node.operator, arg(0), arg(1))
        : BOOLEAN;
    default:
      throw new Error("Missing operation for " + node.kind);
  }
}

interface Effect {
  readonly sources: number[];
  readonly through: boolean;
  value: Value;
}

export class Frame {
  readonly locals = new Map<Binding, Place>();
  readonly calls = new Map<Step, Frame>();
  readonly callers = new Map<Frame, Set<Step>>();
  readonly handlers = new Map<Step, Frame>();
  readonly dirty = new Set<number>();
  readonly effects = new Map<Binding, Effect>();
  readonly from = new Map<Step, Step[]>();
  readonly #changedAt = new Map<Step, Map<Binding, number>>();
  readonly #saved = new Map<Step, number>();
  readonly #past = new Map<Step, Map<Binding, number>>();
  readonly #history: Array<{ step: Step; binding: Binding; id: number }> = [];
  readonly #lines: Line[] = [];
  readonly #pending: Array<{ step: Step; binding: Binding; id: number }> = [];
  readonly resultType: Value;
  readonly returned?: Place;
  // A call whose result has not been published yet waits on no particular place.
  result: Value = waiting(-1);
  inferred: Value = NONE;
  order = -1;
  table?: Known;

  constructor(
    readonly walk: Walk,
    readonly body: Body,
    readonly args: Value[],
    readonly parent?: Frame,
    readonly separate = false,
  ) {
    body.kinds++;
    for (const binding of body.bindings) {
      const place = new Place(walk.graph, walk.places.length, binding);
      walk.places.push(place);
      this.locals.set(binding, place);
    }
    const result =
      body.source.kind === "functionDeclaration" ? body.source.returnTypeAnnotation : null;
    this.resultType = result ? written(result) : NONE;
    if (body.source.kind === "functionDeclaration" && !result && body.returns.length > 1) {
      const place = (this.returned = new Place(walk.graph, walk.places.length, {
        declaration: body.source,
        name: body.source.name.name,
        body,
        written: null,
        stores: body.returns,
      }));
      walk.places.push(place);
      for (const step of body.returns) place.add(step, () => this.value(step));
      place.stores.add(() => this.wake(body.end.id));
    }
  }

  place(binding: Binding): Place {
    const own = this.locals.get(binding);
    if (own) return own;
    let frame = this.parent;
    while (frame) {
      const local = frame.locals.get(binding);
      if (local) return local;
      frame = frame.parent;
    }
    return this.walk.main.locals.get(binding)!;
  }

  value(step: Step): Value {
    return this.table!.get(step.id);
  }
  saved(step: Step): Value {
    return this.table!.get(this.#saved.get(step) ?? step.id);
  }
  runs(step: Step): boolean {
    return runs(step, this.args.length);
  }

  wake(id: number): void {
    this.dirty.add(id);
    this.walk.pending.add(this);
  }

  // A read follows the definitions of its own body. Only an entry, wait or call crosses the boundary.
  #sources(step: Step, binding: Binding): Step[] {
    const links = this.walk.graph.sources(step, binding);
    if (step.read === binding) this.from.set(step, links);
    return links;
  }

  #source(step: Step, binding: Binding): number {
    if (step.write === binding) return this.#saved.get(step)!;
    if (step.filter) return step.id;
    let changes = this.#changedAt.get(step);
    if (!changes) this.#changedAt.set(step, (changes = new Map()));
    const existing = changes.get(binding);
    if (existing !== undefined) return existing;
    const id = this.#lines.length++;
    changes.set(binding, id);
    this.#pending.push({ step, binding, id });
    return id;
  }

  // Unlike the latest store, the history of the item kinds survives a store of null.
  #prior(links: Step[], binding: Binding): number[] {
    return links.map((prior) => {
      let places = this.#past.get(prior);
      if (!places) this.#past.set(prior, (places = new Map()));
      const seen = places.get(binding);
      if (seen !== undefined) return seen;
      const id = this.#lines.length++;
      places.set(binding, id);
      this.#history.push({ step: prior, binding, id });
      return id;
    });
  }

  #change(step: Step, binding: Binding, id: number): Line {
    const place = this.place(binding);
    const before =
      step.action === "entry"
        ? []
        : this.#sources(step, binding).map((s) => this.#source(s, binding));
    place.readers.add(() => this.wake(id));
    return {
      inputs: before,
      evaluate: (read) => {
        if (step.action === "entry") return place.atEntry();
        const prior = () => before.reduce((value, i) => join(value, read(i)), NONE);
        if (!this.runs(step)) return prior();
        const effect = this.calls.get(step)?.effects.get(binding);
        if (effect?.value.length)
          return effect.through ? join(prior(), effect.value) : effect.value;
        const event = change(this.walk.graph, step, binding);
        if (event === "call") return waiting(place.id);
        if (event === "wait") return place.afterWait(prior);
        return prior();
      },
    };
  }

  #line(step: Step): Line {
    const links = step.read ? this.#sources(step, step.read) : [];
    const sources = links.map((s) => this.#source(s, step.read!));
    const place = step.read && this.place(step.read);
    const past = place && !place.explicit && !place.single ? this.#prior(links, place.binding) : [];
    const tests = step.itemTests;
    if (tests && !tests.interrupted) {
      const inputs = tests.branches.map((test) => test.id);
      return { inputs, evaluate: (read) => inputs.reduce((sum, id) => join(sum, read(id)), NONE) };
    }
    const inputs = step.operands.map((o) => o.id).concat(sources, past);
    const { node } = step;
    const parameter =
      step.action === "parameter" &&
      this.body.source.kind === "functionDeclaration" &&
      node.kind === "functionParameter"
        ? this.body.source.parameters.indexOf(node)
        : -1;
    // A written parameter exposes its declared type. Its argument and
    // default are checked separately at the call and the declaration.
    if (parameter >= 0 && step.write?.written) {
      const type = this.place(step.write).type;
      return { inputs: [], evaluate: () => type };
    }
    return {
      inputs,
      nests: node.kind === "listLiteral",
      evaluate: (read) => {
        const arg = (i: number) => read(step.operands[i]!.id);
        if (step.read) {
          const value = tested(
            sources.reduce((sum, id) => join(sum, read(id)), NONE),
            step.filter ?? "with",
          );
          return past.length && has(value, "list")
            ? remember(
                value,
                past.reduce((sum, id) => join(sum, read(id)), NONE),
              )
            : value;
        }
        if (step.testedItem) return tested(arg(0), step.filter!);
        if (step.action === "item") return part(arg(0));
        if (parameter >= 0) return this.args[parameter] ?? (inputs.length ? arg(0) : UNKNOWN);
        if (step.action === "end") return NULL;
        if (step.action === "statement") {
          if (node.kind === "assignmentStatement" && node.operator !== "=")
            return arithmetic(node.operator === "+=" ? "+" : "-", arg(0), arg(1));
          return inputs.length ? arg(0) : NULL;
        }
        if (step.action !== "value") return NONE;
        if (node.kind === "callExpression") return this.calls.get(step)?.result ?? waiting(-1);
        return expressionValue(step, arg);
      },
    };
  }

  #build(): void {
    this.#lines.length = this.body.steps.length;
    for (const step of this.body.steps) {
      if (step.write) {
        const place = this.place(step.write);
        // The step offers its value. This extra line holds what the place keeps.
        const id = this.#lines.length;
        this.#saved.set(step, id);
        this.#lines.push({
          inputs: [step.id],
          evaluate: (read) => {
            return place.store(read(step.id));
          },
        });
        place.stores.add(() => this.wake(id));
        if (this.runs(step) && (!this.separate || step.write.body === this.body)) {
          const shared = step.write.body !== this.body;
          place.add(step, () => this.value(step), shared ? this : undefined);
          if (shared) this.walk.shared.add(place);
          this.walk.offered.add(place);
        }
      }
      if (step.registers) {
        const frame = this.walk.create(step.registers, [], this, this.separate || !this.runs(step));
        this.handlers.set(step, frame);
      }
    }
    for (const step of this.body.steps) this.#lines[step.id] = this.#line(step);
    for (const step of this.body.steps) {
      if (!step.repeats || !step.write || !step.operands[0]?.call) continue;
      const call = step.operands[0];
      for (const [index, arg] of call.operands.entries())
        if (arg.read === step.write && this.from.get(arg)?.includes(step))
          this.place(step.write).feedback.set(step, () => {
            const target = this.calls.get(call);
            // After a relink the line still holds the previous call's result.
            if (!target || !same(target.result, this.value(call))) return Infinity;
            return depthOf(target.args[index]!);
          });
    }
    for (const binding of this.body.writes) {
      const exits = this.body.returns.flatMap((step) => this.#sources(step, binding));
      const sources = exits
        .filter((s) => s !== this.body.entry)
        .map((s) => this.#source(s, binding));
      this.effects.set(binding, { sources, through: exits.includes(this.body.entry), value: NONE });
    }
    for (const { step, binding, id } of this.#history) {
      const inputs =
        step.node === binding.declaration ? [] : this.#prior(this.#sources(step, binding), binding);
      if (!step.filter) inputs.push(this.#source(step, binding));
      this.#lines[id] = {
        inputs,
        evaluate: (read) => {
          return inputs.reduce((sum, i) => join(sum, read(i)), NONE);
        },
      };
    }
    for (const { step, binding, id } of this.#pending)
      this.#lines[id] = this.#change(step, binding, id);
    this.table = new Known(this.#lines, (units) => this.walk.graph.work.charge(this.body, units));
  }

  #link(step: Step): void {
    const args = step.operands.map((value) => this.value(value));
    const prior = this.calls.get(step);
    const separate = this.separate || !this.runs(step);
    const calls = separate ? this.walk.isolated : this.walk.calls;
    if (step.call === this.body) calls.cycle(step, this.args);
    else if (
      prior &&
      step.repeats &&
      prior.args.every((v) => v.length && !waitsIn(v).size) &&
      args.some((arg, i) => depthOf(arg) > depthOf(prior.args[i] ?? NONE))
    )
      calls.cycle(step, prior.args);
    const next = calls.choose(step, args, (body, values) =>
      this.walk.create(body, values, undefined, separate),
    );
    if (next === prior) return;
    this.walk.linksChanged = true;
    prior?.callers.get(this)?.delete(step);
    this.calls.set(step, next);
    let links = next.callers.get(this);
    if (!links) next.callers.set(this, (links = new Set()));
    links.add(step);
    this.#notice(step);
  }

  #notice(step: Step): void {
    this.wake(step.id);
    for (const id of this.#changedAt.get(step)?.values() ?? []) this.wake(id);
  }

  run(): () => void {
    const first = !this.table;
    const dirty = this.dirty;
    const changed = this.table?.refresh(dirty);
    dirty.clear();
    if (first) this.#build();
    const steps = changed
      ? [...changed].flatMap((id) => this.body.steps[id] ?? [])
      : this.body.steps;
    for (const step of steps) {
      if (step.write) this.walk.offered.add(this.place(step.write));
      for (const call of this.#uses.get(step) ?? []) this.#link(call);
    }
    if (first)
      for (const step of this.body.steps)
        if (step.call) {
          for (const arg of step.operands) {
            let uses = this.#uses.get(arg);
            if (!uses) this.#uses.set(arg, (uses = []));
            uses.push(step);
          }
          this.#link(step);
        }
    const returns = this.body.returns.map((step) => this.value(step));
    if (this.returned) this.walk.offered.add(this.returned);
    const type = this.resultType.length
      ? this.resultType
      : (this.returned?.type ?? decide(returns));
    this.inferred = type;
    const values = returns.reduce((sum, raw) => join(sum, raw), NONE);
    const value = this.resultType.length
      ? landed(values, type, true)
      : has(values, "outside")
        ? OUTSIDE
        : has(values, "unknown")
          ? UNKNOWN
          : this.returned
            ? this.returned.store(values)
            : values;
    // Publish only after every caller in this round has seen the same set of results.
    return () => {
      let notify = !same(value, this.result);
      this.result = value;
      for (const effect of this.effects.values()) {
        const after = effect.sources.reduce((sum, id) => join(sum, this.table!.get(id)), NONE);
        if (!same(effect.value, after)) {
          effect.value = after;
          notify = true;
        }
      }
      if (notify)
        for (const [caller, links] of this.callers) for (const site of links) caller.#notice(site);
    };
  }
  readonly #uses = new Map<Step, Step[]>();
}

export class Walk {
  readonly main: Frame;
  readonly calls = new Calls<Frame>();
  readonly isolated = new Calls<Frame>();
  readonly frames: Frame[] = [];
  readonly places: Place[] = [];
  readonly pending = new Set<Frame>();
  readonly offered = new Set<Place>();
  readonly shared = new Set<Place>();
  linksChanged = true;
  rounds = 0;

  constructor(readonly graph: Reach) {
    this.main = this.create(graph.bodies[0]!, []);
    this.#solve();
    for (const body of graph.bodies)
      if (
        body.source.kind === "functionDeclaration" &&
        (!body.kinds || body.source.parameters.some((p) => p.defaultValue))
      )
        this.create(body, [], undefined, true);
    this.#solve();
  }

  create(body: Body, args: Value[], parent?: Frame, separate = false): Frame {
    const frame = new Frame(this, body, args, parent, separate);
    this.frames.push(frame);
    this.pending.add(frame);
    return frame;
  }

  // Several calls can reach the same store. Only the calls still selected by the
  // script contribute, in source order, even during a round that changed a call.
  #rank(): void {
    if (!this.linksChanged || !this.shared.size) return;
    this.linksChanged = false;
    for (const frame of this.frames) frame.order = -1;
    const live = new Set([this.main]);
    let order = 0;
    for (const frame of live) {
      frame.order = order++;
      this.graph.work.charge(frame.body, 1 + frame.calls.size + frame.handlers.size);
      for (const target of frame.calls.values()) if (!target.separate) live.add(target);
      for (const handler of frame.handlers.values()) if (!handler.separate) live.add(handler);
    }
    for (const place of this.shared) this.offered.add(place);
  }

  // A copy waiting on a ring cannot decide its own kind before the ring does.
  // Within the ring it is the first known store, not the first declaration.
  #first(blocked: Set<Place>): Place {
    const places = [...blocked];
    const index = new Map(places.map((p, i) => [p.id, i]));
    const users = places.map(() => new Array<number>());
    const offsets = new Array<number>();
    const inputs = places.map((p, i) => {
      this.graph.work.charge(p.binding.body, 1 + p.offers.length);
      const { pending, step } = p.candidate()!;
      offsets.push(step.node.span.start.offset);
      const needs: number[] = [];
      for (const id of pending) {
        const input = index.get(id);
        if (input === undefined) continue;
        users[input]!.push(i);
        needs.push(input);
      }
      return needs;
    });
    let first: number | undefined;
    for (const group of components(users, inputs)) {
      const members = new Set(group);
      if (group.some((i) => inputs[i]!.some((j) => !members.has(j)))) continue;
      for (const i of group)
        if (
          first === undefined ||
          offsets[i]! < offsets[first]! ||
          (offsets[i] === offsets[first] && places[i]!.id < places[first]!.id)
        )
          first = i;
    }
    return places[first!]!;
  }

  #solve(): void {
    const blocked = new Set<Place>();
    const deferred = new Set<Place>();
    while (this.pending.size || this.offered.size || blocked.size) {
      this.rounds++;
      const batch = [...this.pending];
      this.pending.clear();
      const results = batch.map((frame) => frame.run());
      for (const publish of results) publish();
      // An argument or initializer with a known kind always ranks first. It can unblock a
      // recursive call now. A later store has to wait for every callable body to have its say.
      if (this.pending.size) {
        for (const place of this.offered) {
          this.graph.work.charge(place.binding.body);
          if (this.shared.has(place) || (!place.explicit && !place.first && !place.initialized())) {
            deferred.add(place);
            continue;
          }
          this.graph.work.charge(place.binding.body, place.offers.length);
          place.settle(false);
          deferred.delete(place);
          blocked.delete(place);
        }
        this.offered.clear();
        continue;
      }
      this.#rank();
      for (const place of deferred) this.offered.add(place);
      deferred.clear();
      for (const place of this.offered) {
        this.graph.work.charge(place.binding.body, 1 + place.offers.length);
        place.settle(false);
        if (!place.first && !place.explicit && place.candidate()?.blocked) blocked.add(place);
        else blocked.delete(place);
      }
      this.offered.clear();
      if (!this.pending.size && blocked.size) {
        const first = this.#first(blocked);
        blocked.delete(first);
        first.settle(true);
      } else if (!this.pending.size && !blocked.size) {
        for (const place of this.places) {
          this.graph.work.charge(place.binding.body);
          if (place.closeNull()) this.offered.add(place);
        }
      }
    }
  }
}
