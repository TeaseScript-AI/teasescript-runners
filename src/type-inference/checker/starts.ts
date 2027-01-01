/**
 * With what a body begins: as a call has it that waits for it, or as all that begin it bring together. What a run asked of it
 * is remembered, since only that counts where another begins with the same.
 */
import { type Cases, isSameCases, truthOf } from "./cases.js";
import type { Came, Fact } from "./facts.js";
import type { Body, Variable } from "./graph.js";
import type { Here } from "./here.js";
import type { Tools } from "./tools.js";
import type { Value } from "./values.js";

/** What a call brings for a parameter. */
export interface Arg {
  /** What stands in the parameter when the body begins, and what the call gave where a written type says more than that. */
  readonly cases: Cases;
  readonly passed: Value | null;
  /** What was given, before it was held against a type; null where nobody knows of a call. */
  readonly came: Came | null;
}
/** What a body finds when it begins. */
export interface Start {
  /** Whether some play surely comes to it. */
  readonly isSure: boolean;
  /** Null for a parameter that the call leaves out. */
  readonly args: readonly (Arg | null)[];
  /** Whether it says which blocks were shown before: a body that begins by itself may find any of them. */
  readonly knowsShown: boolean;
  /** Where the call stands, for as long as it waits. */
  readonly caller: Here | null;
  /** What stands in a variable from outside. */
  entry(variable: Variable): Cases;
  /** What blocks may put there while the body runs, of those that were shown before. */
  posted(variable: Variable): Fact;
}

/** A start that remembers what was asked of it. */
export class Asked implements Start {
  readonly #from: Start;
  readonly entries = new Map<Variable, Cases>();
  readonly posts = new Map<Variable, Fact>();

  constructor(from: Start) {
    this.#from = from;
  }
  get isSure(): boolean {
    return this.#from.isSure;
  }
  get args(): Start["args"] {
    return this.#from.args;
  }
  get knowsShown(): boolean {
    return this.#from.knowsShown;
  }
  get caller(): Here | null {
    return this.#from.caller;
  }
  // DEPTH: one call further out: `#around` asks those that lie further out first.
  entry(variable: Variable): Cases {
    const known = this.entries.get(variable);
    if (known !== undefined) return known;
    for (const start of this.#around(
      ({ start, now }) => start.entries.has(variable) || now.top.entry(variable) !== undefined,
    ))
      start.entry(variable);
    const own = this.#from.entry(variable);
    this.entries.set(variable, own);
    return own;
  }
  // DEPTH: one call further out: `#around` asks those that lie further out first.
  posted(variable: Variable): Fact {
    const known = this.posts.get(variable);
    if (known !== undefined) return known;
    for (const start of this.#around(({ start }) => start.posts.has(variable)))
      start.posted(variable);
    const own = this.#from.posted(variable);
    this.posts.set(variable, own);
    return own;
  }
  /** Calls may lie deep in each other: the ones around are asked first, from the outermost in, so that none asks further than one. */
  #around(knows: (caller: Here) => boolean): readonly Asked[] {
    const around: Asked[] = [];
    for (let at = this.caller; at !== null && !knows(at); at = at.start.caller)
      around.push(at.start);
    this.caller?.looks(around.length + 1);
    return around.reverse();
  }
  /** Whether another start gives the same answers. */
  isSameAs(other: Start): boolean {
    return (
      this.isSure === other.isSure &&
      this.knowsShown === other.knowsShown &&
      this.args.every((arg, i) => isSameArg(arg, other.args[i]!)) &&
      [...this.entries].every(([variable, cases]) => isSameCases(cases, other.entry(variable))) &&
      [...this.posts].every(([to, fact]) => fact === other.posted(to))
    );
  }
}
const isSameArg = (a: Arg | null, b: Arg | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.passed === b.passed &&
    a.came?.fact === b.came?.fact &&
    a.came?.sure === b.came?.sure &&
    isSameCases(a.cases, b.cases));

/** A call finds in the variables of the file what stands there where it is made, whatever was chosen on the way to it. */
export class Called implements Start {
  readonly caller: Here;
  readonly args: Start["args"];
  readonly knowsShown = true;
  readonly isSure: boolean;
  readonly #entries = new Map<Variable, Cases>();

  constructor(caller: Here, args: Start["args"]) {
    this.caller = caller;
    this.args = args;
    this.isSure = caller.now.isSure;
  }
  entry(variable: Variable): Cases {
    let own = this.#entries.get(variable);
    if (own === undefined) {
      const { cases } = this.caller.stands.known(variable);
      this.#entries.set(variable, (own = broughtBy(cases, this.caller.pass.tools)));
    }
    return own;
  }
  posted(variable: Variable): Fact {
    return this.caller.blocks.mayPut(variable, "in a call");
  }
}
/**
 * Of a value only `true` and `false` go along: a word or a number that a call passes rules no side out (ADR 0021 rule 1.11,
 * owner, 2026-12-28).
 */
const broughtBy = (cases: Cases, { sums, choices, facts }: Tools): Cases =>
  sums.of(
    cases.all.map(({ fact, is, when }) => ({
      fact,
      is: truthOf(is),
      when: choices.when([], when.lost),
      from: "kept",
      put: facts.none,
    })),
    cases.degree,
  );

/** All that several calls bring to one kind, worked out where they are made. */
export class Brought implements Start {
  readonly caller = null;
  readonly knowsShown = true;
  readonly isSure: boolean;
  readonly args: Start["args"];
  readonly #entries: ReadonlyMap<Variable, Cases>;
  readonly #posts: ReadonlyMap<Variable, Fact>;

  private constructor(
    own: Pick<Start, "isSure" | "args">,
    entries: ReadonlyMap<Variable, Cases>,
    posts: ReadonlyMap<Variable, Fact>,
  ) {
    this.isSure = own.isSure;
    this.args = own.args;
    this.#entries = entries;
    this.#posts = posts;
  }
  /** What a start has for all that a body needs. */
  static of(start: Start, body: Body, { needs }: Tools): Brought {
    const variables = [...needs.of(body)];
    return new Brought(
      start,
      new Map(variables.map((variable) => [variable, start.entry(variable)])),
      new Map(variables.map((variable) => [variable, start.posted(variable)])),
    );
  }
  entry(variable: Variable): Cases {
    return held(this.#entries, variable);
  }
  posted(variable: Variable): Fact {
    return held(this.#posts, variable);
  }
  /** The same, where no play surely comes to the call. */
  unsure({ values }: Tools): Brought {
    const args = this.args.map((arg): Arg | null =>
      arg?.came ? { ...arg, came: { ...arg.came, sure: values.none } } : arg,
    );
    return new Brought({ isSure: false, args }, this.#entries, this.#posts);
  }
  /** What two calls bring. */
  with(other: Brought, tools: Tools): Brought {
    if (this === other) return this;
    const { sums, facts, values } = tools;
    tools.looks(this.#entries.size);
    const args = this.args.map((arg, i): Arg | null => {
      const more = other.args[i]!;
      if (arg === null || more === null) return arg ?? more;
      const came =
        arg.came === null || more.came === null
          ? (arg.came ?? more.came)
          : {
              fact: facts.join(arg.came.fact, more.came.fact),
              sure: values.join(arg.came.sure, more.came.sure),
            };
      const passed =
        arg.passed === null || more.passed === null ? null : values.join(arg.passed, more.passed);
      return { cases: sums.both(arg.cases, more.cases), passed, came };
    });
    return new Brought(
      { isSure: this.isSure || other.isSure, args },
      new Map(
        [...this.#entries].map(([variable, cases]) => [
          variable,
          sums.both(cases, other.entry(variable)),
        ]),
      ),
      new Map(
        [...this.#posts].map(([variable, fact]) => [
          variable,
          facts.join(fact, other.posted(variable)),
        ]),
      ),
    );
  }
  /** Whether this says all that the other does; or, asked for `quiet`, whether the other adds nothing to it. */
  stands(other: Brought, to: "holds" | "is quiet", tools: Tools): boolean {
    const { sums, facts, values } = tools;
    tools.looks(this.#entries.size);
    const isRight = (a: Cases, b: Cases): boolean =>
      to === "holds" ? sums.holds(a, b) : sums.isQuiet(a, b);
    return (
      this === other ||
      ((this.isSure || !other.isSure) &&
        this.args.every((arg, i) => {
          const more = other.args[i]!;
          if (arg === null || more === null) return arg === more;
          return (
            isRight(arg.cases, more.cases) &&
            (arg.passed === null || values.covers(arg.passed, more.passed ?? arg.passed)) &&
            (more.came === null ||
              (arg.came !== null &&
                facts.covers(arg.came.fact, more.came.fact) &&
                values.covers(arg.came.sure, more.came.sure)))
          );
        }) &&
        [...this.#entries].every(([variable, cases]) => isRight(cases, other.entry(variable))) &&
        [...this.#posts].every(([variable, fact]) => facts.covers(fact, other.posted(variable))))
    );
  }
}
/** What a start holds of a variable. It holds all that its body needs, so a question about another one is a mistake of the walk. */
function held<T>(all: ReadonlyMap<Variable, T>, variable: Variable): T {
  const own = all.get(variable);
  if (own === undefined)
    throw new Error(`A start is asked for '${variable.name}', which its body does not need.`);
  return own;
}
