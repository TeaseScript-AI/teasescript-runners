/**
 * What the checker chose on its way through a script and from what, in words that hang on nothing but the text. Where two runs
 * of one script say something else, the first record in which they differ names the choice that went another way.
 */
import type { SourceSpan } from "../../../src/source.js";
import type { Source, Taken, When } from "../../../src/type-inference/checker/choices.js";
import type { Choice, Choosing, Site } from "../../../src/type-inference/checker/choosing.js";
import type { Fact } from "../../../src/type-inference/checker/facts.js";
import type { Kind } from "../../../src/type-inference/checker/kinds.js";
import type { Offer, Offers } from "../../../src/type-inference/checker/offers.js";
import type { Found, Goes } from "../../../src/type-inference/checker/pass.js";
import type { Tools } from "../../../src/type-inference/checker/tools.js";
import type { Listener } from "../../../src/type-inference/checker/tracing.js";
import type { Place } from "../../../src/type-inference/checker/types.js";
import type { Value } from "../../../src/type-inference/checker/values.js";

/** What was told at one moment of the work. The lines have no order: they hang on nothing of each other. */
interface Entry {
  readonly at: string;
  readonly lines: Set<string>;
}
type Of<K extends Choice["kind"]> = Extract<Choice, { kind: K }>;

export class Trace implements Listener {
  readonly entries: Entry[] = [];
  #words: Words | null = null;
  #at = "";
  /** What limits made the ways of this pass forget: how often the same is forgotten hangs on the order of the work. */
  #losses = new Set<string>();

  begins(tools: Tools): void {
    this.#words = new Words(tools);
  }
  passes(goes: Goes, solve: number, { open }: Choosing): void {
    this.#at = `solve ${solve} ${goes}${open.size > 0 ? ", with open places" : ""}`;
    this.#losses = new Set();
  }
  passed({ tooMany }: Found): void {
    this.#tells(
      "began in too many ways",
      [...tooMany].map(([kind, ways]) => `${this.#words!.kind(kind)}: ${ways}`),
    );
    this.#tells("forgotten", this.#losses);
  }
  offered(offers: Offers): void {
    const words = this.#words!;
    this.#tells(
      "offered",
      [...offers].map(
        ([place, all]) => `${words.place(place)}: ${all.map((own) => words.offer(own)).join("; ")}`,
      ),
    );
  }
  chose(step: readonly Choice[]): void {
    this.#tells(
      "chosen",
      step.map((choice) => `${choice.kind}: ${this.#words!.choice(choice)}`),
    );
  }
  fixed(types: ReadonlyMap<Place, Value>): void {
    const words = this.#words!;
    this.#tells(
      "at the end",
      [...types].map(([place, type]) => `${words.place(place)} is ${words.value(type)}`),
    );
  }
  forgot(kept: readonly Taken[], dropped: readonly Taken[]): void {
    const words = (all: readonly Taken[]): string =>
      all
        .map((taken) => this.#words!.taken(taken))
        .sort()
        .join(", ");
    this.#losses.add(`${words(dropped)}, beside ${words(kept)}`);
  }
  #tells(what: string, lines: Iterable<string>): void {
    const own = new Set(lines);
    if (own.size > 0) this.entries.push({ at: `${this.#at}, ${what}`, lines: own });
  }
}

/** The first moment at which two runs of one script tell something else, or null where all that is recorded is the same. */
export function firstDifference(here: Trace, there: Trace): string | null {
  for (let i = 0; i < Math.max(here.entries.length, there.entries.length); i += 1) {
    const [a, b] = [here.entries[i], there.entries[i]];
    const only = (own: Entry | undefined, other: Entry | undefined): readonly string[] =>
      [...(own?.lines ?? [])]
        .filter((line) => own!.at !== other?.at || !other.lines.has(line))
        .sort();
    const [one, two] = [only(a, b), only(b, a)];
    if (one.length === 0 && two.length === 0) continue;
    const told = (own: Entry | undefined, lines: readonly string[]): string =>
      own === undefined ? "nothing" : `${own.at}: ${lines[0] ?? "nothing more"}`;
    return `here ${told(a, one)}\n  there ${told(b, two)}`;
  }
  return null;
}

/** Names what is in the record by where it stands in the text. */
class Words {
  readonly #tools: Tools;
  /** The kinds that a call got for good, by that call: what they bring says the same as of another kind. */
  readonly #own = new Map<Kind, string>();

  constructor(tools: Tools) {
    this.#tools = tools;
  }
  #at({ span }: { readonly span: SourceSpan }): string {
    return `${span.start.line + 1}:${span.start.column + 1}`;
  }
  value(value: Value): string {
    const { facts, showing } = this.#tools;
    return showing.spelled(facts.of(value, facts.values.none)).split(" ")[0]!;
  }
  /** An argument that a call leaves out, a `null`, an empty list, a value that is held back and one that nobody knows all differ. */
  #fact(fact: Fact | null): string {
    return fact === null ? "left out" : this.#tools.showing.spelled(fact);
  }
  kind(kind: Kind): string {
    const { body, frame, args, isAside } = kind;
    if (body.kind === "file") return "the file";
    const own =
      body.kind === "block"
        ? `the block at ${this.#at(body.node!)} in ${this.kind(frame!)}`
        : `${body.name}(${args.map((arg) => this.#fact(arg)).join(", ")})`;
    return `${own}${this.#own.get(kind) ?? ""}${isAside ? " that cannot run" : ""}`;
  }
  #site({ from, step, isAside }: Site): string {
    return `the call at ${this.#at(step)} in ${this.kind(from)}${isAside ? " that cannot run" : ""}`;
  }
  place({ node, owner, apart }: Place): string {
    const own =
      node.kind === "list"
        ? `the items of the list at ${this.#at(node)}`
        : node.kind !== "variable"
          ? `the result of '${node.name}'`
          : `'${node.name}' of ${this.#at(node.parameter?.node ?? node.stores[0]!)}`;
    const way = this.#way(apart);
    return `${own} in ${this.kind(owner)}${way === "" ? "" : ` where ${way}`}`;
  }
  offer({ where, by, value, sure, isPlayed, apart }: Offer): string {
    const [all, own] = [this.value(value), this.value(sure)];
    const way = this.#way(apart);
    return `${all} at ${this.#at(where)} by ${this.kind(by)}${isPlayed ? "" : ", past a stop"}${all === own ? "" : `, surely only ${own}`}${way === "" ? "" : `, where ${way}`}`;
  }
  #way({ all, lost }: When): string {
    const own = all
      .map((taken) => this.taken(taken))
      .sort()
      .join(" and ");
    return `${own}${lost === 0 ? "" : ` (${lost === 1 ? "some left out" : "made one"})`}`;
  }
  taken(taken: Taken): string {
    const { asks, of } = this.#tools.choices.of(taken);
    return `${this.#source(of)} is ${(taken & 1) === 0 ? "" : "not "}${asks}`;
  }
  #source({ is }: Source): string {
    if (is.kind === "written") return JSON.stringify(is.value);
    if (is.kind === "held")
      return `'${is.variable.name}' of ${this.#at(is.variable.parameter?.node ?? is.variable.stores[0]!)} since ${is.by}`;
    if (is.kind === "made") return `${is.how}(${is.of.map((own) => this.#source(own)).join(", ")})`;
    const own = `what ${this.#at(is.step)} gave`;
    return is.inside === null ? own : `${own}, where inside ${this.taken(is.inside * 2)}`;
  }

  choice(choice: Choice): string {
    // EVIDENCE: invariant: each word stands under the kind of the choices that it takes.
    return (this.#choices[choice.kind] as (own: Choice) => string)(choice);
  }
  /** (a kind of choice without words does not compile) */
  readonly #choices: { readonly [K in Choice["kind"]]: (choice: Of<K>) => string } = {
    "a call makes a kind": ({ site, makes, isOwn }) => {
      if (isOwn) this.#own.set(makes, ` of its own for ${this.#site(site)}`);
      return `${this.#site(site)} makes ${this.kind(makes)}`;
    },
    "calls share a start": ({ of, starts }) => `${this.kind(of)}, after ${starts}`,
    "a place is opened": ({ place, level, above, first, all }) =>
      `${this.place(place)} from level ${level} on, above it ${this.value(above)}, first ${this.offer(first)}, of ${all.length}`,
    "a store settles a place": ({ place, level, above, kinds, by, before }) => {
      const others = before.map(
        (own) =>
          `${this.place(own.place)} by ${this.offer(own.by)}${own.isFirst ? ", the first" : ""}${own.wasPlayed ? ", played before" : ""}`,
      );
      return `${this.place(place)} at level ${level} to ${this.value(kinds)}, above it ${this.value(above)}, by ${this.offer(by)}, before ${others.join("; ") || "no other"}`;
    },
    "a place gets the items on which its stores agree": ({ place, type }) =>
      `${this.place(place)} is ${this.value(type)}`,
    "a place is given up": ({ place, level, first, second, why }) =>
      `${this.place(place)} at level ${level}, since ${why}: ${this.offer(first)}, and ${this.offer(second)}`,
    "a call never comes back": ({ of }) => this.kind(of),
    "a block finds this in a parameter": ({ of, variable, value }) =>
      `'${variable.name}' of ${this.kind(of)} is ${this.value(value)}`,
  };
}
