/**
 * What was found of each kind of call while the script was gone through: what each step gave, where a way came, which sides were
 * taken and what the calls bring. Everything that is decided or told afterwards reads this, and nothing that is found while a
 * way is still followed asks for it.
 */
import type { Cases } from "./cases.js";
import type { When } from "./choices.js";
import type { Exit } from "./exits.js";
import type { Came, Fact, Facts } from "./facts.js";
import type { Call, Return, Show, Side, Statement, Step, Variable } from "./graph.js";
import type { Kind } from "./kinds.js";
import type { Asked, Brought } from "./starts.js";
import type { Tools } from "./tools.js";

interface Sides {
  readonly gone: Set<Side>;
  /** Those that only the values close. */
  readonly shut: Set<Side>;
}
/** What a way out gives, and what sets it apart from others. */
export interface Given extends Came {
  readonly apart: When;
}
/** A finished run. */
export interface Run {
  readonly kind: Kind;
  readonly start: Asked;
  /** Null where no way comes out of it. */
  readonly left: Exit | null;
  readonly notes: Notes;
  /** Whether it is a part of a circle of calls that is worked out as one, and not begun by a call from outside. */
  readonly isInside: boolean;
  /** How many runs began in it, itself among them, if none were used twice. */
  readonly begun: number;
}
type Place = Step | Statement;
type Args = readonly (Fact | null)[];
type Puts = Map<Kind, Map<Variable, Cases>>;

export class Notes {
  readonly given = new Map<Step, Came>();
  /** The steps and lines that a way comes to, and whether a play surely does. */
  readonly came = new Map<Place, boolean>();
  /** Those of code that cannot run, by the text or the kinds, or by the values alone. */
  readonly dead = new Set<Place>();
  readonly shut = new Set<Place>();
  /** Those of all of them to which a way comes on sides that something takes. */
  readonly taken = new Set<Place>();
  /** The steps that find a variable which is not made yet, and whether a way finds it made. */
  readonly unmade = new Map<Step, boolean>();
  /** Which sides of each `if` and loop were gone on, where the text alone does not decide. */
  readonly sides = new Map<Statement, Sides>();
  /** The kinds that each call runs or each line shows. */
  readonly runs = new Map<Call | Show, Set<Kind>>();
  /** What each call brings, and the same of calls that cannot run. */
  readonly brought = new Map<Call, Args>();
  readonly broughtAside = new Map<Call, Args>();
  /** What came into each parameter, and what each way out gives; null is the last line. */
  readonly began = new Map<Variable, Came>();
  readonly results = new Map<Return | null, Given[]>();
  /** What was put into variables that another body names, by the kind whose variable it is, and the same by what cannot run. */
  readonly puts: Puts = new Map();
  readonly putsAside: Puts = new Map();
  /** The variables that a block may find not made yet, and the blocks that a play surely shows which surely begins this. */
  readonly early = new Map<Kind, Set<Variable>>();
  readonly sureShown = new Set<Kind>();
  /** With what the functions begin whose calls share a start, and the kinds of the same circle of calls. */
  readonly starts = new Map<Kind, Brought>();
  readonly inside = new Map<Kind, Brought>();
  /** The finished runs that this one used. */
  readonly used = new Set<Run>();

  /** Takes in what another run found. `isSure` is whether some play surely begins it. */
  add(other: Notes, tools: Tools, isSure = true): void {
    const { facts } = tools;
    const { values } = facts;
    const both = (a: Came | undefined, { fact, sure }: Came): Came => {
      const own = isSure ? sure : values.none;
      return a === undefined
        ? { fact, sure: own }
        : { fact: facts.join(a.fact, fact), sure: values.join(a.sure, own) };
    };
    for (const [step, came] of other.given) this.given.set(step, both(this.given.get(step), came));
    // (a run that finds nothing to note there found the variable made)
    for (const step of this.unmade.keys())
      if (other.came.has(step) && !other.unmade.has(step)) this.unmade.set(step, true);
    for (const [step, isMade] of other.unmade) {
      const wasMade = this.came.has(step) && this.unmade.get(step) !== false;
      this.unmade.set(step, isMade || wasMade);
    }
    for (const [place, isSureThere] of other.came)
      this.came.set(place, (isSure && isSureThere) || this.came.get(place) === true);
    for (const place of other.dead) this.dead.add(place);
    for (const place of other.shut) this.shut.add(place);
    for (const place of other.taken) this.taken.add(place);
    for (const [node, { gone, shut }] of other.sides) {
      const own = this.sidesOf(node);
      for (const side of gone) own.gone.add(side);
      for (const side of shut) own.shut.add(side);
    }
    for (const [step, kinds] of other.runs) for (const kind of kinds) this.runsKind(step, kind);
    for (const [step, args] of other.brought) this.brings(step, args, false, facts);
    for (const [step, args] of other.broughtAside) this.brings(step, args, true, facts);
    for (const [puts, isAside] of [
      [other.puts, false],
      [other.putsAside, true],
    ] as const)
      for (const [owner, variables] of puts)
        for (const [variable, cases] of variables)
          this.putsInto(owner, variable, cases, isAside, tools.sums);
    for (const [block, variables] of other.early)
      for (const variable of variables) this.findsEarly(block, variable);
    for (const block of other.sureShown) this.sureShown.add(block);
    for (const [kind, start] of other.starts) begins(this.starts, kind, start, tools);
    for (const [kind, start] of other.inside) begins(this.inside, kind, start, tools);
    for (const [variable, came] of other.began)
      this.began.set(variable, both(this.began.get(variable), came));
    for (const [step, given] of other.results)
      for (const each of given) this.gives(step, isSure ? each : { ...each, sure: values.none });
    for (const run of other.used) this.used.add(run);
  }
  /** Whether a way comes to a line, or a look at code that cannot run went through it. */
  isReached(where: Place): boolean {
    return this.came.has(where) || this.dead.has(where) || this.shut.has(where);
  }
  sidesOf(node: Statement): Sides {
    let own = this.sides.get(node);
    if (own === undefined) this.sides.set(node, (own = { gone: new Set(), shut: new Set() }));
    return own;
  }
  runsKind(step: Call | Show, kind: Kind): void {
    const own = this.runs.get(step);
    if (own === undefined) this.runs.set(step, new Set([kind]));
    else own.add(kind);
  }
  brings(step: Call, args: Args, isAside: boolean, facts: Facts): void {
    const all = isAside ? this.broughtAside : this.brought;
    const own = all.get(step);
    all.set(
      step,
      own === undefined
        ? args
        : own.map((arg, i) => (arg === null ? null : facts.join(arg, args[i]!))),
    );
  }
  putsInto(
    owner: Kind,
    variable: Variable,
    cases: Cases,
    isAside: boolean,
    sums: Tools["sums"],
  ): void {
    const puts = isAside ? this.putsAside : this.puts;
    let own = puts.get(owner);
    if (own === undefined) puts.set(owner, (own = new Map()));
    const was = own.get(variable);
    own.set(variable, was === undefined ? cases : sums.both(was, cases));
  }
  findsEarly(block: Kind, variable: Variable): void {
    const own = this.early.get(block);
    if (own === undefined) this.early.set(block, new Set([variable]));
    else own.add(variable);
  }
  gives(step: Return | null, given: Given): void {
    const own = this.results.get(step) ?? [];
    if (
      !own.some(
        (each) =>
          each.apart === given.apart && each.fact === given.fact && each.sure === given.sure,
      )
    )
      this.results.set(step, [...own, given]);
  }
}

/** Notes with what one more call begins a kind. */
export const begins = (
  all: Map<Kind, Brought>,
  kind: Kind,
  start: Brought,
  tools: Tools,
): Map<Kind, Brought> => all.set(kind, all.get(kind)?.with(start, tools) ?? start);

/** The notes of all runs of each kind together, in the order in which they are first come to. `sure` are those that some play surely begins. */
export function notesOf(
  first: Iterable<Run>,
  sure: ReadonlySet<Run>,
  tools: Tools,
): ReadonlyMap<Kind, Notes> {
  const all = new Map<Kind, Notes>();
  const runs = new Set(first);
  for (const run of runs) {
    let own = all.get(run.kind);
    if (own === undefined) all.set(run.kind, (own = new Notes()));
    own.add(run.notes, tools, sure.has(run));
    for (const used of run.notes.used) runs.add(used);
  }
  return all;
}
