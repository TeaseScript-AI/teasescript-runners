/**
 * What a body leaves behind: what it gives, what it put into the variables that it shares, and by which choices, together. So
 * a caller that learns one of them knows the others (`coming-back.ts`).
 */
import type { Case, Cases } from "./cases.js";
import type { When } from "./choices.js";
import type { Fact, Facts } from "./facts.js";
import type { Variable } from "./graph.js";
import type { Here } from "./here.js";
import type { Kind } from "./kinds.js";
import { NOTHING_BELOW } from "./moments.js";
import { LONG_AGO } from "./times.js";
import type { Tools } from "./tools.js";

/** What one way out leaves behind, or all of them together. */
export interface Exit {
  readonly result: Cases;
  /** What was chosen on the way to it. */
  readonly when: When;
  readonly waits: boolean;
  /** What stands in each variable from outside that it touched; of what stood there before only whether it was `null`. */
  readonly puts: ReadonlyMap<Variable, Cases>;
  /** Those that a block may have changed since, which was there before the call. */
  readonly open: ReadonlySet<Variable>;
  /** The blocks that it showed, and whether one could run since. */
  readonly shows: ReadonlyMap<Kind, boolean>;
  /** Those of them that a line of its own showed. */
  readonly showsItself: ReadonlySet<Kind>;
}

/** What a way out leaves behind that gives this. */
export function exitAt(here: Here, result: Cases): Exit {
  const { kind, now, facts, sums, choices, stands } = here;
  const { stop, chosen } = now;
  const changed = here.since(NOTHING_BELOW);
  const shows = new Map<Kind, boolean>();
  const showsItself = new Set<Kind>();
  for (const [block, { byAny, byItself }] of changed.blocksShown) {
    shows.set(block, byAny <= stop);
    if (byItself < Infinity) showsItself.add(block);
  }
  const puts = new Map<Variable, Cases>();
  const open = new Set<Variable>();
  here.charge(changed.entries.size + shows.size);
  for (const variable of changed.entries.keys()) {
    if (variable.owner === kind.body) continue;
    const { cases, source } = stands.known(variable);
    const { all } = cases;
    const own = all.flatMap((one): Case[] => {
      if (one.from === "others") return [];
      return [one.from === "put" ? { ...one, fact: one.put } : { ...one, ...keptOf(facts, one) }];
    });
    if (own.length < all.length) open.add(variable);
    const began = here.start.entry(variable).fact;
    // (a variable whose `let` had not run when the body began is no more made behind it: V30 §29)
    if (facts.arrives(began) && facts.values.real(began.now) === facts.values.none) continue;
    // (nothing is known of what stands there where a way holds its value back)
    const isPut = all.length === 0 && source !== choices.held(variable, LONG_AGO);
    const isTouched = open.has(variable) || isPut || own.some(({ from }) => from === "put");
    if (isTouched || !mayAllStand(facts, own, began)) puts.set(variable, sums.of(own));
  }
  return { result, when: chosen, waits: stop > LONG_AGO, puts, open, shows, showsItself };
}
/** Of what stood there before the body began only whether it was `null`: its caller knows what it was. */
const keptOf = (facts: Facts, { fact }: Case): Pick<Case, "fact" | "is"> => ({
  fact: whetherNull(facts, facts.hasNull(fact), facts.hasOther(fact)),
  is: undefined,
});
/** What stood there before a body began, of which it only says whether it may be `null` and whether anything else. */
function whetherNull(facts: Facts, isNull: boolean, isOther: boolean): Fact {
  const { unknown } = facts.values;
  if (!isOther) return isNull ? facts.null : facts.none;
  return facts.plain(isNull ? unknown : facts.values.withoutNull(unknown));
}
/** Whether whatever stood there when the body began may stand there still, a `null` and anything else. */
function mayAllStand(facts: Facts, own: readonly Case[], began: Fact): boolean {
  const left = facts.sum(own.map(({ fact }) => fact));
  return (
    (!facts.hasNull(began) || facts.hasNull(left)) &&
    (!facts.hasOther(began) || facts.hasOther(left))
  );
}

/** What the lines of a body put into a variable themselves, and those of what it calls. */
export function putBy(facts: Facts, { all }: Cases): Fact {
  return facts.sum(all.filter(({ from }) => from === "put").map(({ put }) => put));
}

/** What all ways out of a body leave behind, or null where there is none. What was chosen on a way goes along with each value. */
export function leftBy(exits: readonly Exit[], kind: Kind, tools: Tools): Exit | null {
  const { sums, choices } = tools;
  const way = (cases: Cases, exit: Exit): Cases =>
    exit.when.all.length === 0 && exit.when.lost === 0
      ? cases
      : sums.of(
          cases.all.flatMap((one) => {
            const when = choices.both(exit.when, one.when);
            return when === null ? [] : [{ ...one, when }];
          }),
          cases.degree,
        );
  const whole = wholeOf(tools);
  const touched = new Set(exits.flatMap((exit) => [...exit.puts.keys()]));
  // (each way out was charged for what it put there itself)
  if (exits.length > 1) tools.charge(kind, exits.length * touched.size);
  const own = exits.map((exit) => ({
    ...exit,
    result: way(exit.result, exit),
    puts: new Map([...touched].map((each) => [each, way(exit.puts.get(each) ?? whole, exit)])),
    // (a way that put nothing there says nothing of what a block may have put there at its stops)
    open: exit.waits
      ? new Set([...exit.open, ...[...touched].filter((each) => !exit.puts.has(each))])
      : exit.open,
  }));
  return own.length === 0 ? null : togetherLeft(own, tools);
}
/** Both of what two turns say of it. */
export const bothLeft = (a: Exit | null, b: Exit | null, tools: Tools): Exit | null =>
  a === null || b === null ? (a ?? b) : togetherLeft([a, b], tools);
function togetherLeft(exits: readonly Exit[], tools: Tools): Exit {
  const { sums, choices } = tools;
  const [first, ...others] = exits;
  if (others.length === 0) return first!;
  tools.looks(exits.reduce((all, { puts, shows }) => all + puts.size + shows.size, 0));
  const whole = wholeOf(tools);
  const all = (casesOf: (exit: Exit) => Cases): Cases =>
    exits.map(casesOf).reduce((a, b) => sums.both(a, b));
  const puts = new Map<Variable, Cases>();
  const open = new Set(exits.flatMap((exit) => [...exit.open]));
  for (const variable of new Set(exits.flatMap((exit) => [...exit.puts.keys()])))
    puts.set(
      variable,
      all((exit) => exit.puts.get(variable) ?? whole),
    );
  const shows = new Map<Kind, boolean>();
  for (const exit of exits)
    for (const [block, hasMet] of exit.shows) shows.set(block, hasMet || shows.get(block) === true);
  return {
    result: all(({ result }) => result),
    when: others.reduce((when, exit) => choices.common(when, exit.when), first!.when),
    waits: exits.some(({ waits }) => waits),
    puts,
    open,
    shows,
    showsItself: new Set(exits.flatMap((exit) => [...exit.showsItself])),
  };
}
/** Whatever stood there before. */
const wholeOf = ({ facts, sums }: Tools): Cases =>
  sums.one(whetherNull(facts, true, true), undefined, "kept");

/** How one of two exits stands to the other: whether it says all of it, or nothing more than it. */
function compared(
  a: Exit,
  b: Exit,
  tools: Tools,
  isRight: (a: Cases, b: Cases) => boolean,
): boolean {
  const whole = wholeOf(tools);
  const variables = new Set([...a.puts.keys(), ...b.puts.keys()]);
  tools.looks(variables.size + b.shows.size);
  return (
    isRight(a.result, b.result) &&
    [...variables].every((variable) =>
      isRight(a.puts.get(variable) ?? whole, b.puts.get(variable) ?? whole),
    ) &&
    (a.waits || !b.waits) &&
    [...b.open].every((variable) => a.open.has(variable)) &&
    [...b.showsItself].every((block) => a.showsItself.has(block)) &&
    [...b.shows].every(([block, hasMet]) => a.shows.has(block) && (a.shows.get(block)! || !hasMet))
  );
}
/** Whether `all` says everything that `part` says. */
export const holdsLeft = (all: Exit, part: Exit | null, tools: Tools): boolean =>
  part === null ||
  (compared(all, part, tools, (a, b) => tools.sums.holds(a, b)) &&
    all.when.all.every((taken) => part.when.all.includes(taken)));
/** Whether `now` adds nothing to `was`. */
export const isQuietLeft = (was: Exit | null, now: Exit | null, tools: Tools): boolean =>
  was === now ||
  (was !== null &&
    now !== null &&
    compared(was, now, tools, (a, b) => tools.sums.isQuiet(a, b)) &&
    tools.choices.isWithin(was.when, now.when));
