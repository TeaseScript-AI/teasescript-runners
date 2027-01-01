/**
 * What the whole script goes round by: what is ever put into a variable, and what the blocks leave behind, which run whenever
 * the script waits. A round over the script reads only the tables of the one before it. What only code that cannot run does
 * stands apart: it finds what the rest does, and the rest finds nothing of it.
 */
import type { Cases } from "./cases.js";
import { bothLeft, type Exit, holdsLeft, isQuietLeft, putBy } from "./exits.js";
import type { Fact } from "./facts.js";
import type { Variable } from "./graph.js";
import { type Kind, ownerOf } from "./kinds.js";
import type { Run } from "./record.js";
import type { Brought } from "./starts.js";
import type { Tools } from "./tools.js";

type Puts<T> = Map<Kind, Map<Variable, T>>;

export class Tables {
  readonly #tools: Tools;
  readonly #file: Kind;
  /** What is ever put into a variable that another body names, by the kind whose variable it is, and that by dead code alone. */
  readonly #ever: Puts<Cases> = new Map();
  readonly #everAside: Puts<Cases> = new Map();
  /** What the blocks leave behind, and the functions whose calls share a start; null where no way comes out of one. */
  readonly #left = new Map<Kind, Exit | null>();
  /** The variables that a block may find not made yet. */
  readonly #early = new Map<Kind, Set<Variable>>();
  /** With what those functions begin. */
  readonly #starts = new Map<Kind, Brought>();
  #byAnyBlock: { readonly live: Puts<Fact>; readonly aside: Puts<Fact> } | null = null;

  constructor(tools: Tools, file: Kind) {
    this.#tools = tools;
    this.#file = file;
  }
  ever(owner: Kind, variable: Variable, isAside: boolean): Cases {
    const { sums } = this.#tools;
    const own = this.#ever.get(owner)?.get(variable) ?? sums.none;
    return isAside ? sums.both(own, this.#everAside.get(owner)?.get(variable) ?? sums.none) : own;
  }
  leftBy(kind: Kind): Exit | null {
    return this.#left.get(kind) ?? null;
  }
  isEarly(block: Kind, variable: Variable): boolean {
    return this.#early.get(block)?.has(variable) === true;
  }
  get starts(): ReadonlyMap<Kind, Brought> {
    return this.#starts;
  }
  /** What any block may put into a variable. */
  byAnyBlock(owner: Kind, variable: Variable, isAside: boolean): Fact {
    const { facts } = this.#tools;
    const { live, aside } = (this.#byAnyBlock ??= this.#blocksPut());
    const of = (puts: Puts<Fact>): Fact => puts.get(owner)?.get(variable) ?? facts.none;
    return isAside ? facts.join(of(live), of(aside)) : of(live);
  }
  #blocksPut(): { readonly live: Puts<Fact>; readonly aside: Puts<Fact> } {
    const { facts } = this.#tools;
    const all = {
      live: new Map<Kind, Map<Variable, Fact>>(),
      aside: new Map<Kind, Map<Variable, Fact>>(),
    };
    for (const [block, left] of this.#left)
      if (block.body.kind === "block" && left !== null)
        for (const [variable, cases] of left.puts)
          addsTo(
            block.isAside ? all.aside : all.live,
            ownerOf(variable, block, this.#file),
            variable,
            (was = facts.none) => facts.join(was, putBy(facts, cases)),
          );
    return all;
  }

  // What a round found.
  /** Adds what a run found, and all that it used. */
  found(units: readonly Run[], sure: ReadonlySet<Run>): void {
    for (const { kind, left } of units) if (kind.body.kind !== "file") this.#left.set(kind, left);
    const runs = new Set(units);
    for (const run of runs) {
      const { notes } = run;
      this.#puts(this.#ever, notes.puts);
      this.#puts(this.#everAside, notes.putsAside);
      for (const [block, variables] of notes.early)
        for (const variable of variables) this.#finds(block, variable);
      for (const [kind, start] of notes.starts)
        this.#brings(kind, sure.has(run) ? start : start.unsure(this.#tools));
      for (const used of notes.used) runs.add(used);
    }
  }
  #puts(to: Puts<Cases>, puts: Puts<Cases>): void {
    const { sums } = this.#tools;
    for (const [owner, variables] of puts) {
      this.#tools.looks(variables.size, owner);
      for (const [variable, cases] of variables)
        addsTo(to, owner, variable, (was = sums.none) => sums.both(was, cases));
    }
  }
  #finds(block: Kind, variable: Variable): void {
    const own = this.#early.get(block);
    if (own === undefined) this.#early.set(block, new Set([variable]));
    else own.add(variable);
  }
  #brings(kind: Kind, start: Brought): void {
    this.#starts.set(kind, this.#starts.get(kind)?.with(start, this.#tools) ?? start);
  }

  // From one round to the next.
  /** Both of what two rounds found. */
  with(other: Tables): Tables {
    const both = new Tables(this.#tools, this.#file);
    for (const tables of [this, other]) {
      both.#puts(both.#ever, tables.#ever);
      both.#puts(both.#everAside, tables.#everAside);
      for (const [kind, left] of tables.#left)
        both.#left.set(kind, bothLeft(both.leftBy(kind), left, this.#tools));
      for (const [block, variables] of tables.#early)
        for (const variable of variables) both.#finds(block, variable);
      for (const [kind, start] of tables.#starts) both.#brings(kind, start);
    }
    return both;
  }
  /** Whether these say all that the others do; or, asked for `quiet`, whether the others add nothing to them. */
  stands(other: Tables, to: "holds" | "is quiet"): boolean {
    const { sums } = this.#tools;
    const isRight = (own: Puts<Cases>, puts: Puts<Cases>): boolean =>
      [...puts].every(([owner, variables]) =>
        [...variables].every(([variable, cases]) => {
          const all = own.get(owner)?.get(variable) ?? sums.none;
          return to === "holds" ? sums.holds(all, cases) : sums.isQuiet(all, cases);
        }),
      );
    return (
      isRight(this.#ever, other.#ever) &&
      isRight(this.#everAside, other.#everAside) &&
      [...other.#left].every(([kind, left]) => {
        const own = this.leftBy(kind);
        if (!this.#left.has(kind)) return false;
        if (left === null) return true;
        return (
          own !== null &&
          (to === "holds" ? holdsLeft(own, left, this.#tools) : isQuietLeft(own, left, this.#tools))
        );
      }) &&
      [...other.#early].every(([block, variables]) =>
        [...variables].every((variable) => this.isEarly(block, variable)),
      ) &&
      [...other.#starts].every(
        ([kind, start]) => this.#starts.get(kind)?.stands(start, to, this.#tools) === true,
      )
    );
  }
}
function addsTo<T>(puts: Puts<T>, owner: Kind, variable: Variable, make: (was?: T) => T): void {
  let own = puts.get(owner);
  if (own === undefined) puts.set(owner, (own = new Map()));
  own.set(variable, make(own.get(variable)));
}
