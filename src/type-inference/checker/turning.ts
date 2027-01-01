/**
 * Functions that call each other, worked out together for one call from outside. A turn reads only the one before it, and from the
 * third on each adds to what was found and goes only through the kinds of which something that they read has changed. A call
 * inside gets its kind once the circle has come to rest without it, for this circle only (for good: `naming.ts`). Of the calls of
 * one body the first in the text goes first, since only once that comes back the next one brings all that it does.
 */
import type { Site } from "./choosing.js";
import { bothLeft, type Exit, holdsLeft, isQuietLeft } from "./exits.js";
import type { Walking } from "./frames.js";
import type { Call } from "./graph.js";
import { Here } from "./here.js";
import type { Kind } from "./kinds.js";
import type { Pass } from "./pass.js";
import { begins, Notes, type Run } from "./record.js";
import { ADDS_FROM } from "./rounds.js";
import { Asked, Brought, type Start } from "./starts.js";
import { Walk } from "./walk.js";

/** What the turns found: with what each kind begins, and what it leaves behind, or null where nothing came out of it yet. */
interface State {
  readonly starts: Map<Kind, Brought>;
  readonly left: Map<Kind, Exit | null>;
}
/** The calls of one kind to others of the circle, each with what it brought, that have no kind yet. */
type Unnamed = readonly { readonly site: Site; readonly brought: Kind["args"] }[];

export class Circle {
  readonly number: number;
  readonly #pass: Pass;
  readonly #entry: Kind;
  readonly #start: Asked;
  readonly #names = {
    live: new Map<Kind, Map<Call, Kind>>(),
    aside: new Map<Kind, Map<Call, Kind>>(),
  };
  readonly #runs = new Map<Kind, Run>();
  readonly #unnamed = new Map<Kind, Unnamed>();
  /** For each kind those that read what it leaves behind. */
  readonly #readers = new Map<Kind, Set<Kind>>();
  /** The kinds from which no call ever comes back. */
  readonly #never = new Set<Kind>();
  #was: State = { starts: new Map(), left: new Map() };

  constructor(pass: Pass, number: number, entry: Kind, start: Start) {
    this.#pass = pass;
    this.number = number;
    this.#entry = entry;
    this.#start = new Asked(start);
  }

  /** The kind of a call inside, or null as long as the circle has not come to rest without it. */
  kindAt(site: Site, brought: Kind["args"]): Kind | null {
    const known = this.#nameOf(site);
    if (known !== null) return known;
    // (what is written out can come to be nothing else)
    return site.step.args.every(({ kind }) => kind === "literal")
      ? this.#names_(site, brought)
      : null;
  }
  #nameOf({ from, step, isAside }: Site): Kind | null {
    return this.#names[isAside ? "aside" : "live"].get(from)?.get(step) ?? null;
  }
  #names_({ from, step, isAside }: Site, brought: Kind["args"]): Kind {
    const kind = this.#pass.naming.of(step.callee, null, brought, isAside);
    const all = this.#names[isAside ? "aside" : "live"];
    const own = all.get(from) ?? new Map<Call, Kind>();
    all.set(from, own.set(step, kind));
    return kind;
  }
  /** What a call inside left behind on the turn before. */
  leftOf(kind: Kind, start: Start, here: Here): Exit | null | "not yet" {
    const { tools } = this.#pass;
    here.charge(tools.needs.of(kind.body).size);
    begins(here.notes.inside, kind, Brought.of(start, kind.body, tools), tools);
    const readers = this.#readers.get(kind);
    if (readers === undefined) this.#readers.set(kind, new Set([here.kind]));
    else readers.add(here.kind);
    return this.#was.left.get(kind) ?? (this.#never.has(kind) ? null : "not yet");
  }

  *work(): Walking {
    const { tools } = this.#pass;
    const outside = Brought.of(this.#start, this.#entry.body, tools);
    const empty = (): State => ({ starts: new Map([[this.#entry, outside]]), left: new Map() });
    this.#was = empty();
    let isQuiet = false;
    for (let turn = 0; turn < ADDS_FROM && !isQuiet; turn += 1) {
      const kinds = [...this.#was.starts.keys()];
      for (const kind of this.#pass.inOrder(kinds)) yield* this.#walk(kind);
      const now = empty();
      this.#adds(now, kinds);
      isQuiet = this.#isQuiet(now);
      if (!isQuiet) this.#was = now;
    }
    // (what each of them read may have changed since: from here on only what is new counts)
    let next: ReadonlySet<Kind> = new Set(isQuiet ? [] : this.#was.starts.keys());
    for (;;) {
      if (next.size === 0) next = this.#goesOn();
      if (next.size === 0) return;
      for (const kind of this.#pass.inOrder([...next])) yield* this.#walk(kind);
      next = this.#adds(this.#was, [...next]);
    }
  }
  /** Goes through one of its kinds. */
  *#walk(kind: Kind): Walking {
    const walk = new Walk(new Here(this.#pass, kind, this.#was.starts.get(kind)!, this));
    yield* walk.run();
    const run = walk.finished();
    this.#runs.set(kind, run);
    const { brought, broughtAside } = run.notes;
    const unnamed = [brought, broughtAside].flatMap((all, i) =>
      [...all]
        .map(([step, args]) => ({
          site: { from: kind, step, isAside: i === 1 || kind.isAside },
          brought: args,
        }))
        .filter(({ site }) => this.#hasNoKind(site)),
    );
    if (unnamed.length > 0) this.#unnamed.set(kind, unnamed);
    else this.#unnamed.delete(kind);
  }
  #hasNoKind(site: Site): boolean {
    const { choosing, tools } = this.#pass;
    return (
      tools.needs.circleOf(site.step.callee) === this.number &&
      choosing.madeAt(site) === null &&
      this.#nameOf(site) === null
    );
  }
  /** Joins what these kinds found with what stands there. Gives those that read something which that changed. */
  #adds(to: State, kinds: readonly Kind[]): ReadonlySet<Kind> {
    const { tools } = this.#pass;
    const starts = new Map<Kind, Brought>();
    const next = new Set<Kind>();
    for (const kind of kinds) {
      const { left, notes } = this.#runs.get(kind)!;
      for (const [other, start] of notes.inside) begins(starts, other, start, tools);
      const was = to.left.get(kind) ?? null;
      const now = bothLeft(was, left, tools);
      if (now !== null && !holdsLeft(now, was, tools)) throw saysLess();
      if (isQuietLeft(was, now, tools)) {
        if (!to.left.has(kind)) to.left.set(kind, now);
        continue;
      }
      to.left.set(kind, now);
      for (const reader of this.#readers.get(kind) ?? [])
        if (to.starts.has(reader)) next.add(reader);
    }
    for (const [kind, start] of starts) {
      const was = to.starts.get(kind);
      const now = was?.with(start, tools) ?? start;
      if (was !== undefined && !now.stands(was, "holds", tools)) throw saysLess();
      if (was?.stands(now, "is quiet", tools) === true) continue;
      to.starts.set(kind, now);
      next.add(kind);
    }
    return next;
  }
  /** Whether what stands there says all that this does. */
  #isQuiet(now: State): boolean {
    const { tools } = this.#pass;
    const { starts, left } = this.#was;
    return (
      [...now.starts].every(
        ([kind, start]) => starts.get(kind)?.stands(start, "is quiet", tools) === true,
      ) &&
      [...now.left].every(
        ([kind, own]) => own === null || isQuietLeft(left.get(kind) ?? null, own, tools),
      )
    );
  }
  /** At rest: gives in each body the first call its kind that has none yet, else passes the calls that never come back. */
  #goesOn(): ReadonlySet<Kind> {
    const next = new Set<Kind>();
    for (const [from, calls] of this.#unnamed) {
      if (!this.#was.starts.has(from)) continue;
      const first = calls.reduce((least, { site }) => Math.min(least, site.step.number), Infinity);
      for (const { site, brought } of calls)
        if (site.step.number === first) this.#names_(site, brought);
      next.add(from);
    }
    if (next.size > 0 || this.#pass.goes === "as it plays") return next;
    const more = this.#unleft();
    const passed = more.map((of) => ({
      kind: "a call never comes back" as const,
      of,
      among: this.#never,
    }));
    if (!this.#pass.choosing.does(passed)) return next;
    for (const kind of more)
      for (const reader of this.#readers.get(kind)!)
        if (this.#was.starts.has(reader)) next.add(reader);
    return next;
  }
  /** The kinds that others called and out of which nothing came. */
  #unleft(): readonly Kind[] {
    const { starts, left } = this.#was;
    return [...this.#readers.keys()].filter(
      (kind) => starts.has(kind) && !this.#never.has(kind) && (left.get(kind) ?? null) === null,
    );
  }
  finished(): Run {
    const notes = new Notes();
    const runs = [...this.#was.starts.keys()].map((kind) => this.#runs.get(kind)!);
    for (const run of runs) notes.used.add(run);
    if (this.#pass.goes === "as it plays" && this.#unleft().length > 0) this.#pass.stopped();
    return {
      kind: this.#entry,
      start: this.#start,
      left: this.#was.left.get(this.#entry) ?? null,
      notes,
      isInside: false,
      begun: runs.reduce((sum, { begun }) => sum + begun, 1),
    };
  }
}
const saysLess = (): Error =>
  new Error("A turn of functions that call each other says less than the one before it.");
