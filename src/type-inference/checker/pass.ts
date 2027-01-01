/**
 * One time through the whole script, under fixed types, kinds of call and open places; it chooses nothing that lasts. It goes in
 * rounds (ADR 0033, "One solve only adds"), since a block runs whenever the script waits: it finds what is ever put into a
 * variable, and puts something itself. Each round goes through the file, the blocks that are shown and the functions whose calls
 * share a start, and reads only the round before it.
 */
import type { Asking } from "./asking.js";
import type { Cases } from "./cases.js";
import type { Choosing } from "./choosing.js";
import type { Exit } from "./exits.js";
import type { Fact } from "./facts.js";
import { finish, type Walking } from "./frames.js";
import type { Call, Show, Variable } from "./graph.js";
import { Here } from "./here.js";
import { type Kind, ownerOf } from "./kinds.js";
import type { Naming } from "./naming.js";
import { begins, type Notes, notesOf, type Run } from "./record.js";
import { ADDS_FROM } from "./rounds.js";
import { MOST_APART, MOST_STARTS, Runs, startsIn } from "./runs.js";
import { Brought, type Start } from "./starts.js";
import { Tables } from "./tables.js";
import type { Tools } from "./tools.js";
import { Circle } from "./turning.js";
import type { Types } from "./types.js";
import { ITEM } from "./values.js";
import { Walk } from "./walk.js";

/**
 * As a play goes, which ends where the script stops; the same with each stop passed, for what stands behind it; or the same
 * with the code that cannot run, for which nothing that it finds of the rest counts.
 */
export type Goes = "as it plays" | "past its stops" | "through dead code";
/** What a pass found of each kind of call. */
export interface Found {
  readonly record: ReadonlyMap<Kind, Notes>;
  /** Whether a way ended in it where the script stops, or where a call never comes back: only then something stands behind. */
  readonly hasStopped: boolean;
  /** The kinds that began in too many ways, with how many. If there is one nothing else of the pass counts. */
  readonly tooMany: ReadonlyMap<Kind, number>;
}
/** What stays the same over all passes. */
export interface Setting {
  readonly tools: Tools;
  readonly types: Types;
  readonly naming: Naming;
  readonly choosing: Choosing;
  readonly asking: Asking;
  readonly file: Kind;
}

export class Pass {
  /** The order in which what stands beside each other in a round is worked out. Any other gives the same. */
  static order = <T>(all: readonly T[]): readonly T[] => all;
  readonly goes: Goes;
  readonly tools: Tools;
  readonly types: Types;
  readonly naming: Naming;
  readonly choosing: Choosing;
  readonly asking: Asking;
  readonly #file: Kind;
  #tables: Tables;
  #runs = new Runs();
  /** The functions that share a start and from which no call ever comes back. */
  readonly #never = new Set<Kind>();
  readonly #asked = new Set<Kind>();
  #hasStopped = false;
  /** The kinds that began in so many ways within one run that it went no further. */
  readonly #cut = new Map<Kind, number>();

  constructor(goes: Goes, setting: Setting) {
    this.goes = goes;
    this.tools = setting.tools;
    this.types = setting.types;
    this.naming = setting.naming;
    this.choosing = setting.choosing;
    this.asking = setting.asking;
    this.#file = setting.file;
    this.#tables = new Tables(this.tools, setting.file);
  }
  inOrder<T>(all: readonly T[]): readonly T[] {
    return Pass.order(all);
  }
  /** Whether some place is open, so that this pass only shows which stores come without an answer that is not there yet. */
  get isEvidence(): boolean {
    return this.choosing.open.size > 0;
  }

  // The rounds.
  /** `uncalled` are the kinds that stand for the functions which nothing calls. */
  work(uncalled: readonly Kind[]): Found {
    const byItself = [this.#file, ...uncalled];
    for (let round = 0; ; round += 1) {
      this.#runs = new Runs();
      this.#hasStopped = false;
      const units = this.#round(byItself);
      if (this.#cut.size > 0) return { record: new Map(), hasStopped: false, tooMany: this.#cut };
      const sure = surelyBegun(units);
      const found = new Tables(this.tools, this.#file);
      found.found([...units.values()], sure);
      const isAdding = round >= ADDS_FROM;
      const next = isAdding ? this.#tables.with(found) : found;
      if (isAdding && !next.stands(this.#tables, "holds"))
        throw new Error("A round over the script says less than the one before it.");
      const isQuiet = this.#tables.stands(next, "is quiet");
      if (!isQuiet) this.#tables = next;
      else if (this.#passesCalls()) round = Math.max(round, ADDS_FROM);
      else return this.#found([...units.values()], sure);
    }
  }
  /** Goes once through all that begins by itself, and through each block as soon as something shows it. */
  #round(byItself: readonly Kind[]): ReadonlyMap<Kind, Run> {
    const units = new Map<Kind, Run>();
    const next = new Map([
      ...byItself.map((kind) => [kind, this.#beginOf(kind)] as const),
      ...this.#tables.starts,
    ]);
    const seen = new Set<Run>();
    while (next.size > 0) {
      const own = [...next];
      next.clear();
      for (const [kind, start] of this.inOrder(own)) {
        const walk = new Walk(new Here(this, kind, start, null));
        finish(walk.run());
        units.set(kind, walk.finished());
      }
      const runs = new Set(own.map(([kind]) => units.get(kind)!));
      for (const run of runs) {
        if (seen.has(run)) continue;
        seen.add(run);
        for (const kinds of run.notes.runs.values())
          for (const kind of kinds)
            if (kind.body.kind === "block" && !units.has(kind)) next.set(kind, this.#beginOf(kind));
        for (const used of run.notes.used) runs.add(used);
      }
    }
    return units;
  }
  /** At rest. A kind that began in more ways than are worked out apart comes to share one start (`solving.ts`). */
  #found(units: readonly Run[], sure: ReadonlySet<Run>): Found {
    const tooMany = new Map([...startsIn(units)].filter(([, starts]) => starts > MOST_STARTS));
    const isWaiting = [...this.#asked].some((kind) => this.#tables.leftBy(kind) === null);
    return {
      record: notesOf(units, sure, this.tools),
      hasStopped: this.#hasStopped || isWaiting,
      tooMany,
    };
  }
  /**
   * What a body finds that begins by itself: anything that is ever put there, and in a block a variable not made yet where it
   * may run before its `let`. Of a function that nothing calls nobody knows what a call would bring. Whether a play surely comes
   * to a block follows once the round is through ({@link surelyBegun}).
   */
  #beginOf(own: Kind): Start {
    const { sums, facts, values } = this.tools;
    const tables = this.#tables;
    return {
      isSure: true,
      args: own.args.map((arg) =>
        arg === null ? null : { cases: sums.one(arg), passed: null, came: null },
      ),
      knowsShown: own === this.#file,
      caller: null,
      posted: () => facts.none,
      entry: (variable) => {
        const ever = this.everIn(variable, own);
        if (!tables.isEarly(own, variable)) return ever;
        const early = sums.one(facts.plain(values.unmade), undefined, "kept");
        return sums.of([...ever.all, ...early.all]);
      },
    };
  }
  /** Once nothing moves any more a function of which the calls share a start and never come back is passed like a stop. */
  #passesCalls(): boolean {
    if (this.goes === "as it plays") return false;
    const more = [...this.#asked].filter(
      (kind) => !this.#never.has(kind) && this.#tables.leftBy(kind) === null,
    );
    return this.choosing.does(
      more.map((of) => ({ kind: "a call never comes back", of, among: this.#never })),
    );
  }
  /** A way ended where the script stops, or where a call never comes back. */
  stopped(): void {
    this.#hasStopped = true;
  }
  /** Whether some kind began in so many ways in this round that one run may hold more of them than it may. */
  get mayBeTooMany(): boolean {
    return this.#runs.most > MOST_APART;
  }
  /** One run and all that it used began these kinds in too many ways, and it goes no further there. */
  cuts(tooMany: ReadonlyMap<Kind, number>): void {
    for (const [kind, starts] of tooMany)
      this.#cut.set(kind, Math.max(starts, this.#cut.get(kind) ?? 0));
  }

  // What a body asks of the script around it.
  /** What a block, or a function whose calls share a start, left behind on the round before. */
  leftByUnit(kind: Kind): Exit | null {
    return this.#tables.leftBy(kind);
  }
  putByAnyBlock(variable: Variable, { kind, isAside }: Here): Fact {
    return this.#tables.byAnyBlock(ownerOf(variable, kind, this.#file), variable, isAside);
  }
  /**
   * Anything that is ever put there; with a written type all that it takes. A list that starts empty may still be that, so that
   * a copy of it may take another kind (195417 on #7927, point 3). What only code that cannot run puts there is not seen by the
   * rest.
   */
  everIn(variable: Variable, kind: Kind): Cases {
    const { sums, facts, values } = this.tools;
    if (variable.written !== null)
      return sums.one(this.types.ofWrittenType(variable.written), undefined, "kept");
    const ever = this.#tables.ever(ownerOf(variable, kind, this.#file), variable, kind.isAside);
    const [start] = variable.stores;
    const isEmptyFirst =
      start?.kind === "store" && start.value.kind === "list" && start.value.cells.length === 0;
    if (!isEmptyFirst) return ever;
    return sums.each(ever, ({ fact }) => ({
      fact: facts.of(
        fact.now,
        values.withParts(fact.may, (part, step) =>
          step === ITEM ? values.join(part, values.unknown) : part,
        ),
      ),
    }));
  }
  /** Notes what is put into a variable that another body names. */
  puts(variable: Variable, cases: Cases, { kind, isAside, notes }: Here): void {
    const { needs, sums, choices, facts } = this.tools;
    if (!needs.isShared(variable) || variable.written !== null) return;
    const ever = sums.of(
      cases.all.map(({ fact, when }) => ({
        fact,
        is: undefined,
        when: choices.when([], when.lost),
        from: "kept" as const,
        put: facts.none,
      })),
      cases.degree,
    );
    notes.putsInto(ownerOf(variable, kind, this.#file), variable, ever, isAside, sums);
  }

  // The calls.
  /** The kind that a call makes here, or null as long as a circle of calls has not come to rest without it. */
  kindAt(step: Call, brought: Kind["args"], { kind: from, circle, isAside }: Here): Kind | null {
    const known = this.choosing.madeAt({ from, step, isAside });
    if (known !== null) return known.kind;
    if (circle !== null && this.tools.needs.circleOf(step.callee) === circle.number)
      return circle.kindAt({ from, step, isAside }, brought);
    return this.naming.of(step.callee, null, brought, isAside);
  }
  /** The block that a line shows, in the kind whose variables it shares. */
  shown(step: Show, { kind, now, notes, isAside }: Here): Kind {
    const block = this.naming.of(step.block, kind, [], isAside);
    if (now.isSure) notes.sureShown.add(block);
    return block;
  }
  /** What a call leaves behind. Its body is gone through first, unless a finished run began with the same. */
  *leftOf(kind: Kind, start: Start, here: Here): Walking<Exit | null | "not yet"> {
    const circle = this.tools.needs.circleOf(kind.body);
    if (circle !== null && here.circle?.number === circle)
      return here.circle.leftOf(kind, start, here);
    if (this.choosing.sharesStart(kind)) {
      here.charge(this.tools.needs.of(kind.body).size);
      begins(here.notes.starts, kind, Brought.of(start, kind.body, this.tools), this.tools);
      this.#asked.add(kind);
      const left = this.#tables.leftBy(kind);
      return left ?? (this.#never.has(kind) ? null : "not yet");
    }
    let run = this.#runs.find(kind, start, (many) => here.looks(many));
    if (run === null) {
      if (circle === null) {
        const walk = new Walk(new Here(this, kind, start, null));
        yield walk.run();
        run = walk.finished();
      } else {
        const own = new Circle(this, circle, kind, start);
        yield own.work();
        run = own.finished();
      }
      this.#runs.add(run);
    }
    return here.uses(run) ? run.left : "not yet";
  }
}
/**
 * The runs of a round that some play surely begins. A run says what is sure for a play that surely begins it, so this goes from the
 * file, and each other body that begins by itself but a block, through what they used and the blocks that they surely show.
 */
function surelyBegun(units: ReadonlyMap<Kind, Run>): ReadonlySet<Run> {
  const sure = new Set([...units.values()].filter(({ kind }) => kind.body.kind !== "block"));
  for (const { notes } of sure) {
    for (const used of notes.used) sure.add(used);
    for (const block of notes.sureShown) if (units.has(block)) sure.add(units.get(block)!);
  }
  return sure;
}
