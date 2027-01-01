/**
 * Which type a place has that has no written one: which places are opened, which store decides (ADR 0033, "Which store
 * decides"), and what follows. The same steps settle the places of code that cannot run, once the live types are fixed, at a
 * level to which no live store gave a kind. This only says what is to be chosen: `choosing.ts` does it.
 */
import type { Choice, Choosing, Open } from "./choosing.js";
import { Disputes, familiesIn, kindsAt } from "./disputes.js";
import { doubtIn, fits, into, widened } from "./fitting.js";
import type { Node, PlaceNode } from "./givers.js";
import type { Step, Variable } from "./graph.js";
import type { Kind } from "./kinds.js";
import { type Offer, type Offers, offersOf, type Solved } from "./offers.js";
import { resultOf } from "./operators.js";
import { Order, type PlaceStore } from "./order.js";
import type { Tools } from "./tools.js";
import type { Listener } from "./tracing.js";
import type { Place, Types } from "./types.js";
import { isNull, ITEM, saysKind, type Value } from "./values.js";

/** Whether it is asked of what may run, or of what cannot once all that is settled. */
export type Of = "live code" | "dead code";

export class Settling {
  readonly #tools: Tools;
  readonly #types: Types;
  readonly #choosing: Choosing;
  readonly #listener: Listener | null;
  /** The places into which something goes at the end. */
  readonly offered = new Set<Place>();

  constructor(tools: Tools, types: Types, choosing: Choosing, listener: Listener | null) {
    this.#tools = tools;
    this.#types = types;
    this.#choosing = choosing;
    this.#listener = listener;
  }

  /** Does the first step that has something to do. Tells whether there was one, and so whether one more solve comes. */
  next(solved: Solved, of: Of): boolean {
    const order = new Order(this.#tools, [solved.played, solved.passed], solved.uncalled);
    const offers = offersOf(solved, order.stores, this.#tools, this.#types);
    const choosing = this.#choosing;
    this.#listener?.offered(offers, choosing, order);
    // (`#givesUp` asks what was ever chosen)
    this.#tools.looks(choosing.done.length);
    if (choosing.open.size > 0) return choosing.does(this.#settles(offers, order));
    const opens = this.#opens(offers);
    return (
      choosing.does(opens.flatMap((open) => this.#settledByText(open))) ||
      choosing.does(opens) ||
      choosing.does(this.#fills(offers)) ||
      // (a store that cannot run decides nothing that a play could miss)
      choosing.does(of === "live code" ? this.#givesUp(offers) : this.#finds(solved, offers))
    );
  }
  /**
   * Fixes the type that all stores together give each place. Of what live stores gave a kind code that cannot run changes
   * nothing: it widens no number and makes nothing optional.
   */
  finish(solved: Solved, of: Of): void {
    const order = new Order(this.#tools, [solved.played, solved.passed], solved.uncalled);
    const types = new Map<Place, Value>();
    for (const [place, own] of offersOf(solved, order.stores, this.#tools, this.#types)) {
      const type = this.#typeBy(place, own);
      types.set(
        place,
        of === "live code" ? type : this.#mended(this.#choosing.settledOf(place), type),
      );
      this.offered.add(place);
    }
    this.#choosing.fixes(types);
  }

  // Which places are opened.
  /**
   * Each place where two kinds clash, at the first level where they do, and with it all places that take their kinds from each
   * other with it, round a circle: what comes round brings the kinds of all stores at once (`disputes.ts`).
   */
  #opens(offers: Offers): readonly (Open & Choice)[] {
    const disputes = new Disputes(this.#tools, (place) => this.#choosing.settledOf(place), offers);
    const levels = new Map<Place, number>();
    const least = new Map<Node, number>();
    for (const [place, own] of offers) {
      const circle = disputes.circleOf(place);
      const isNews = (at: number): boolean => circle !== null && disputes.isNews(circle, at);
      const level = this.#clashIn(place, own, isNews);
      if (level === null) continue;
      levels.set(place, level);
      if (circle !== null) least.set(circle, Math.min(level, least.get(circle) ?? Infinity));
    }
    for (const [place, own] of offers) {
      const circle = disputes.circleOf(place);
      const from = circle === null ? undefined : least.get(circle);
      const level =
        from === undefined || levels.has(place) ? null : this.#levelFrom(place, own, from);
      if (level !== null) levels.set(place, level);
    }
    return [...levels].map(([place, level]) => {
      const all = offers.get(place)!;
      const above = this.#upTo(this.#typeBy(place, all), level);
      const first = all.find(
        ({ value }) => this.#kindsAt(value, level) !== this.#tools.values.none,
      )!;
      return { kind: "a place is opened", place, level, above, first, all };
    });
  }
  /**
   * The first level that is not settled at which a store brings another kind than the one that decides there. In a circle also one
   * where the stores bring more kinds than one all together, and that is news there, as deep as lists are surely known by the text.
   */
  #clashIn(
    place: Place,
    offers: readonly Offer[],
    isNews: (level: number) => boolean,
  ): number | null {
    const { least } = this.#depthOf(place.node);
    return this.#firstLevel(place, offers, (kinds, type, level) => {
      const own = familiesIn(type);
      const isOther = own.length > 0 && kinds.some((kind) => !own.includes(kind));
      const comesRound = (level === 0 || level < least) && new Set(kinds).size > 1;
      return isOther || (comesRound && isNews(level));
    });
  }
  /** The first level from there on that is not settled and at which something decides. */
  #levelFrom(place: Place, offers: readonly Offer[], from: number): number | null {
    return this.#firstLevel(
      place,
      offers,
      (_, type, level) => level >= from && familiesIn(type).length > 0,
    );
  }
  /**
   * The first level that is not settled and of which this is so. Below a level at which the place holds no list there is none:
   * what stands in a list that does not belong there says nothing of the place. One whole list or another is one choice, made at its
   * own level (V30 §13): there stands what is so below it, and once it is settled nothing below it is asked.
   */
  #firstLevel(
    place: Place,
    offers: readonly Offer[],
    isSo: (kinds: readonly string[], type: Value, level: number) => boolean,
  ): number | null {
    const { values } = this.#tools;
    let settled = this.#choosing.settledOf(place);
    let type = this.#typeBy(place, offers);
    let own = offers.map(({ value }) => value);
    let choice: number | null = null;
    for (let level = 0; ; level += 1) {
      this.#tools.looks(own.length, place.owner);
      const kinds = own.flatMap(familiesIn);
      if (kinds.length === 0) return null;
      const isSettled = settled.arms.some((arm) => !isNull(arm));
      if (!isSettled && isSo(kinds, type, level)) return choice ?? level;
      if (values.lists(type) === values.none || values.isOneOrAnother(settled)) return null;
      if (!isSettled && values.isOneOrAnother(type)) choice ??= level;
      [settled, type] = [values.part(settled, ITEM), values.part(type, ITEM)];
      own = own.map((value) => values.part(value, ITEM));
    }
  }

  // Which store decides.
  /**
   * In each open place the first store of those that still come, and of those stores the one that goes first (`order.ts`): one
   * place is settled, at one level. Where nobody can tell which store is the first, because a limit made up the way of that one,
   * the place is given up; where none comes at all, each open place is, in the same order by the store that opened it.
   */
  #settles(offers: Offers, order: Order): readonly Choice[] {
    const { values } = this.#tools;
    const placed = (open: Open, by: Offer, isFirst: boolean): PlaceStore & { open: Open } => {
      const { place, level, all } = open;
      const wasPlayed = all.some((was) => was.isPlayed && this.#comesStill(was, by, level));
      return { place, by, isFirst, wasPlayed, open };
    };
    const opened = [...this.#choosing.open.values()];
    const ready = opened.flatMap((open) => {
      const came = (offers.get(open.place) ?? []).filter(
        (own) =>
          this.#kindsAt(own.value, open.level) !== values.none &&
          !this.#isLookedAtOnly(own, open.all),
      );
      const by = came.find(({ isPlayed }) => isPlayed) ?? came[0];
      const isFirst = came.some((own) => this.#isSameStore(open.first, own));
      return by === undefined ? [] : [placed(open, by, isFirst)];
    });
    const [next, ...others] = ready.sort(order.places);
    if (next === undefined)
      return opened
        .map((open) => placed(open, open.first, false))
        .sort(order.places)
        .map(({ open }) => this.#givenUp(open, open.first, "no store comes"));
    const { by, open } = next;
    return [
      this.#isSure(by, open.level)
        ? this.#settled(open, by, others)
        : this.#givenUp(open, by, "a limit made up the first store"),
    ];
  }
  /**
   * The `let` of a variable goes before its every other store. So where it stores one number, text or boolean that is written there, it
   * decides by the text, and no place has to be open for that.
   */
  #settledByText(open: Open): readonly Choice[] {
    const { step } = open.first;
    const isLet = step?.kind === "store" && step.isDeclaration;
    return isLet && isWritten(step.value) && this.#isSure(open.first, open.level)
      ? [this.#settled(open, open.first, [])]
      : [];
  }
  /** Whether no limit made up a kind that a store brings there. */
  #isSure(by: Offer, level: number): boolean {
    const sure = familiesIn(this.#kindsAt(by.sure, level));
    return familiesIn(this.#kindsAt(by.value, level)).every((kind) => sure.includes(kind));
  }
  #settled({ place, level, above }: Open, by: Offer, before: readonly PlaceStore[]): Choice {
    const kinds = this.#decidedBy(by.value, level);
    return { kind: "a store settles a place", place, level, above, kinds, by, before };
  }
  /** What a store settles at a level: its kinds there, and nothing in them yet, but for one whole list or another (V30 §13). */
  #decidedBy(value: Value, level: number): Value {
    const { values } = this.#tools;
    const kinds = this.#kindsAt(value, level);
    if (values.isOneOrAnother(kinds)) return kinds;
    return values.withParts(kinds, (part, step) => (step === ITEM ? values.none : part));
  }
  /**
   * Whether a store to which some way came before the places were opened is now only found by a look into a side that nothing takes:
   * that side is closed because a value is held back, so the store needs the answer.
   */
  #isLookedAtOnly(now: Offer, all: readonly Offer[]): boolean {
    return !now.isTaken && all.some((was) => was.isTaken && this.#isSameStore(was, now));
  }
  /** The same store in the same call, also where that call makes another kind since. */
  #isSameStore(before: Offer, now: Offer): boolean {
    this.#tools.looks(1, now.by);
    if (before.step !== now.step || before.at !== now.at) return false;
    const heirs = this.#choosing.heirsOf(before.by);
    this.#tools.looks(heirs.size, now.by);
    return heirs.has(now.by);
  }
  /** The same store, with a kind at that level that it brought before. */
  #comesStill(before: Offer, now: Offer, level: number): boolean {
    const kinds = familiesIn(this.#kindsAt(before.value, level));
    return (
      this.#isSameStore(before, now) &&
      familiesIn(this.#kindsAt(now.value, level)).some((family) => kinds.includes(family))
    );
  }
  #givenUp(
    { place, level, above, all }: Pick<Open, "place" | "level" | "above" | "all">,
    first: Offer,
    why: Extract<Choice, { kind: "a place is given up" }>["why"],
  ): Choice {
    const kinds = familiesIn(this.#kindsAt(first.value, level));
    const isOther = ({ value }: Offer): boolean =>
      familiesIn(this.#kindsAt(value, level)).some((own) => !kinds.includes(own));
    // (two that are both a list there differ in what it holds)
    const isOtherBelow = ({ value }: Offer): boolean =>
      fits(this.#kindsAt(value, level), this.#kindsAt(first.value, level)) !== "always";
    const others = all.filter((own) => own !== first);
    const second = others.find(isOther) ?? others.find(isOtherBelow) ?? others[0];
    return {
      kind: "a place is given up",
      place,
      level,
      above,
      first,
      second: second ?? first,
      why,
    };
  }

  // What follows from that.
  /**
   * A settled place gets the items on which its stores agree (V30 §12), and so does one into which a value comes of which nobody
   * knows the kind. What comes from outside into a list is held to no later store (ADR 0021 rule 1.7). A literal goes on with the
   * union that one of its items brings (191649 on #7927), but takes nothing from code that cannot run where live code fills it.
   */
  #fills(offers: Offers): readonly Choice[] {
    const { values } = this.#tools;
    return [...offers].flatMap(([place, own]): Choice[] => {
      const settled = this.#choosing.settledOf(place);
      const type = this.#typeBy(place, own);
      const isInDoubt = ({ value }: Offer): boolean => {
        const doubt = doubtIn(values, value, type);
        return doubt === "unknown" || (doubt !== null && values.openIn(value) === "outside");
      };
      if (settled === values.none && !own.some(isInDoubt)) return [];
      const all = this.#withoutNull(type);
      const takesAll = place.node.kind === "list" && !this.offered.has(place);
      const more = takesAll ? values.join(settled, all) : this.#mended(settled, all);
      if (more === settled) return [];
      return [{ kind: "a place gets the items on which its stores agree", place, type: more }];
    });
  }
  /** (that something may be `null` is no kind, and hangs on what comes in the end) */
  // DEPTH: a value is at most DEEPEST lists deep.
  #withoutNull(type: Value): Value {
    const { values } = this.#tools;
    return values.withParts(values.withoutNull(type), (part) => this.#withoutNull(part));
  }
  /** What is settled, with the kinds of a type where nothing is. */
  // DEPTH: a value is at most DEEPEST lists deep.
  #mended(settled: Value, type: Value): Value {
    const { values } = this.#tools;
    if (!settled.arms.some((arm) => !isNull(arm))) return values.join(settled, type);
    return values.withParts(settled, (part, step) => this.#mended(part, values.part(type, step)));
  }
  /**
   * A store that settled a place has to come still, whatever else is settled since. If it does not while others do, nobody can
   * tell which of them is right.
   */
  #givesUp(offers: Offers): readonly Choice[] {
    const { values } = this.#tools;
    return this.#choosing.deciding.flatMap(({ place, level, by }): Choice[] => {
      const all = (offers.get(place) ?? []).filter(
        ({ value }) => this.#kindsAt(value, level) !== values.none,
      );
      if (all.length === 0 || all.some((now) => this.#comesStill(by, now, level))) return [];
      const above = this.#choosing.settledOf(place);
      return [this.#givenUp({ place, level, above, all }, by, "the deciding store does not come")];
    });
  }

  // What the blocks of a function that nothing calls find in its parameters.
  /**
   * Where each store needs the value first, as `reps += 1` in a button does, nothing is ever put there. A block then finds the
   * value of which nobody knows the kind for one solve, and from then on the kinds that were stored in it (ADR 0033, "Code that
   * cannot run", rule 5). Each step goes for all parameters at once: a row of them that take their kinds from each other does
   * not cost a solve each.
   */
  #finds(solved: Solved, offers: Offers): readonly Choice[] {
    const { values } = this.#tools;
    const choice = (of: Kind, variable: Variable, value: Value): Choice => ({
      kind: "a block finds this in a parameter",
      of,
      variable,
      value,
    });
    const first = this.#neverPut(solved).map(([of, own]) => choice(of, own, values.unknown));
    if (first.length > 0) return first;
    const all = [...this.#choosing.found].flatMap(([of, own]) =>
      [...own].map(([variable, value]) => ({ of, variable, value })),
    );
    if (all.some(({ value }) => value !== values.unknown)) return [];
    return all.flatMap(({ of, variable }) => {
      const value = this.#storedIn(variable, of, offers);
      return value === values.none ? [] : [choice(of, variable, value)];
    });
  }
  /** The parameters that no call gives, into which nothing was put, though another body names them. */
  #neverPut({ passed, uncalled }: Solved): readonly (readonly [Kind, Variable])[] {
    const { needs } = this.#tools;
    const put = new Map<Kind, Set<Variable>>();
    for (const { putsAside } of passed.values())
      for (const [of, variables] of putsAside) {
        const own = put.get(of) ?? new Set();
        put.set(of, own);
        this.#tools.looks(variables.size, of);
        for (const variable of variables.keys()) own.add(variable);
      }
    return [...uncalled.values()].flatMap((of) =>
      of.body.parameters
        .filter(({ fallback, variable }) => fallback === null && variable.written === null)
        .filter(({ variable }) => needs.isShared(variable) && put.get(of)?.has(variable) !== true)
        .map(({ variable }) => [of, variable] as const),
    );
  }
  /** The kinds that the stores give it, of what goes on there. The sum of two values that nobody knows says none. */
  #storedIn(variable: Variable, of: Kind, offers: Offers): Value {
    const { values } = this.#tools;
    const { type } = this.#types.intoVariable(variable, of);
    const anySum = resultOf(values, "+", values.unknown, values.unknown);
    const own = offers.get(this.#types.ofVariableIn(variable, of)) ?? [];
    this.#tools.looks(own.length, of);
    return values.sum(
      own
        .filter(({ value }) => value !== anySum)
        .map(({ value }) => (values.openIn(value) === null ? value : values.known(value)))
        .map((value) => into(values, value, type)),
    );
  }

  // The type of a place, by all that its stores bring.
  #typeBy(place: Place, offers: readonly Offer[]): Value {
    this.#tools.looks(offers.length, place.owner);
    let type = this.#decided(offers, this.#choosing.settledOf(place), false);
    for (const { value } of offers) type = this.#wide(type, value, place.node);
    const { most, least } = this.#depthOf(place.node);
    if (most === Infinity) return type;
    return this.#agreed(
      type,
      offers.map(({ value }) => value),
      most,
      least,
      this.#choosing.settledOf(place),
    );
  }
  /** At each level the kinds that are settled, and else those of the first store that shows one there. */
  // DEPTH: a value is at most DEEPEST lists deep.
  #decided(offers: readonly Offer[], settled: Value, isInside: boolean): Value {
    const { values } = this.#tools;
    // (into each list that stands beside another at a level: so often again at the next one)
    this.#tools.looks(offers.length);
    let kinds = values.known(settled);
    if (kinds === values.none) {
      if (values.openIn(settled) !== null) return settled;
      const first = this.#firstOf(offers, isInside);
      if (first === null) return settled;
      if (first === "nobody knows") return values.unknown;
      kinds = values.known(first.value);
    }
    if (values.isOneOrAnother(kinds)) return kinds;
    return values.withParts(kinds, (_, step) =>
      this.#decided(
        offers.map((offer) => ({ ...offer, value: values.part(offer.value, step) })),
        values.part(settled, step),
        true,
      ),
    );
  }
  /** The first store that shows a kind, or that nobody can know one. */
  #firstOf(offers: readonly Offer[], isInside: boolean): Offer | "nobody knows" | null {
    const { values } = this.#tools;
    let isUnknown = false;
    for (const offer of offers) {
      const isKnown = values.known(offer.value) !== values.none;
      const isAny = values.openIn(offer.value) !== null;
      if (isKnown && !isAny) return offer;
      isUnknown ||= isAny;
      // (a list that may still be empty at the copy, or hold what another store put into it, leaves it open)
      if (isInside && isUnknown && isKnown) return "nobody knows";
      // (a value of which nothing is known is that wherever it comes to stand: no later store gives it a kind)
      if (isUnknown && offer.at <= 0) return "nobody knows";
    }
    return isUnknown ? "nobody knows" : null;
  }
  /**
   * A list that goes a level deeper on each turn is known so many levels deep: on the next turn another list stands
   * there. Past the least that is known of it, also only as far as its stores agree (ADR 0021 rule 1.1). What is settled stays,
   * since the solves ran with it, and so does one whole list or another: a row that does not fit the one may fit the other.
   */
  // DEPTH: a value is at most DEEPEST lists deep.
  #agreed(
    type: Value,
    offered: readonly Value[],
    levels: number,
    least: number,
    settled: Value,
  ): Value {
    const { values } = this.#tools;
    this.#tools.looks(offered.length);
    if (values.isOneOrAnother(type)) return type;
    return values.withParts(type, (part, step) => {
      const own = offered.map((value) => values.part(value, step));
      const known = values.part(settled, step);
      const isSettled = values.known(known) !== values.none;
      const isOther =
        least <= 1 && own.some((value) => fits(values.withItems(value), part) === "never");
      if (!isSettled && (levels <= 1 || isOther)) return values.unknown;
      return this.#agreed(part, own, levels - 1, least - 1, known);
    });
  }
  /** The items of a literal also take a union that one of them brings (191649 on #7927). */
  #wide(type: Value, value: Value, node: PlaceNode): Value {
    const { values } = this.#tools;
    const wide = widened(values, type, value);
    if (node.kind !== "list") return wide;
    const kinds = values.known(value);
    const known = values.known(type);
    // (a number beside a whole one makes the union one of numbers)
    const bringsUnion =
      kinds.arms.length > 1 &&
      values.openIn(value) === null &&
      known !== values.none &&
      values.covers(widened(values, kinds, known), known);
    return bringsUnion ? values.join(wide, kinds) : wide;
  }

  // Levels.
  /** So many lists deep a place is known, and surely known. */
  #depthOf(node: PlaceNode): { readonly most: number; readonly least: number } {
    const { levels } = this.#tools;
    if (node.kind === "list") return { most: Infinity, least: Infinity };
    if (node.kind !== "variable")
      return { most: levels.ofResult(node), least: levels.ofResult(node) };
    return { most: levels.ofVariable(node), least: levels.leastOfVariable(node) };
  }
  #kindsAt(value: Value, level: number): Value {
    return kindsAt(this.#tools.values, value, level);
  }
  /** A type down to a level, and nothing there. */
  // DEPTH: a value is at most DEEPEST lists deep.
  #upTo(type: Value, level: number): Value {
    const { values } = this.#tools;
    if (level === 0) return values.none;
    return values.withParts(values.only(type, saysKind), (part, step) =>
      step === ITEM ? this.#upTo(part, level - 1) : part,
    );
  }
}
/** Whether a number, a text or a boolean stands there as it is. */
const isWritten = (step: Step): boolean =>
  step.kind === "literal" ||
  (step.kind === "text" && step.parts.every((part) => typeof part === "string"));
