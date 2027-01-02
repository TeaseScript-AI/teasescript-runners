/** Goes through every line in every kind of call, and finds what can go wrong there. */
import { clash, fitting, type Type } from "../fitting.js";
import { isCalled, type Step, type StepOf } from "../graph.js";
import type { Kinds, KindTable } from "../kinds.js";
import { either, words, wordsOf } from "../messages/words.js";
import type { Line, Place, Reading } from "../places/place.js";
import type { Standing } from "../standing/standing.js";
import { usersIn } from "../uses.js";
import { eachOf, goesInWith, putInto } from "../values.js";
import { reachesEnd } from "../ways.js";
import { asksOf } from "./asks.js";
import type { Broken, Found, Weight } from "./fault.js";
import { aloneIn, goTogether, isPair, pairWords } from "./pairs.js";
import { type Question, Values } from "./values.js";

export class Faults {
  readonly broken: Broken[] = [];
  readonly #values: Values;

  constructor(
    private readonly standing: Standing,
    private readonly found: Found,
    private readonly table: KindTable,
    private readonly isUncalled: boolean,
  ) {
    this.#values = new Values(standing, found, isUncalled);
  }

  in(readings: Iterable<Reading>): void {
    for (const reading of readings) {
      for (const line of reading.lines) this.#line(line);
      this.#end(reading);
    }
  }
  #line(line: Line): void {
    const { step, reading } = line;
    for (const { of, takes, who, playsOn } of asksOf(step, (each) => reading.at(each).kinds))
      this.#values.hold({
        line,
        of,
        name: playsOn ? "shown" : "ask",
        good: (kinds) => kinds.allowed(takes),
        asksKind: takes.asksKind && !playsOn,
        playsOn,
        text: (wrong) =>
          playsOn
            ? `The player reads "null" here where this is empty. Write 'otherwise' and what to show then.`
            : takes.asksKind
              ? `${capital(who)} takes ${wordsOf(takes, this.table)}. This ${is(wrong)}.`
              : `${capital(who)} takes a value. This ${is(wrong)}.`,
      });
    if (isPair(step)) this.#pair(line, step);
    switch (step.kind) {
      case "store":
        this.#stores(line, step.value, reading.placeOf(step.variable));
        return;
      case "each":
        this.#stores(line, step.of, reading.placeOf(step.variable), (kinds) => eachOf(step, kinds));
        return;
      case "return":
        if (step.value !== null) this.#stores(line, step.value, reading.result);
        else if (!this.#fits(this.table.of("null"), reading.result)) this.#emptyReturn(line);
        return;
      case "put":
        this.#puts(line, step);
        return;
      case "call":
        this.#args(line, step);
        return;
      case "list":
        this.#cells(line, step);
        return;
      case "either":
        this.#other(line, step);
        return;
      case "known":
        this.#alike(line, step);
        return;
      default:
        this.#defaultOf(line);
    }
  }

  // Values that go into a place.
  #fits(kinds: Kinds, type: Type): boolean {
    return fitting(kinds, type) === kinds;
  }
  /** `as` is what goes in of the value, such as the items of a list. */
  #stores(line: Line, of: Step, place: Place, as: (kinds: Kinds) => Kinds = same): void {
    if (this.#isCopy(line, of, place, as)) return;
    this.#into(
      line,
      of,
      place,
      as,
      () => `${capital(nameOf(place))} holds ${words(place.kinds)}${since(place)}.`,
    );
  }
  #into(line: Line, of: Step, type: Type, as: (kinds: Kinds) => Kinds, text: () => string): void {
    this.#values.hold({
      line,
      of,
      name: "into",
      good: (kinds) => aloneIn(kinds, (side) => !this.#fits(as(side), type)),
      asksKind: !type.isWritten && type.kinds.says && !type.kinds.isOpen,
      playsOn: false,
      text: (wrong) => `${text()} This ${is(as(wrong))}.`,
    });
  }
  /** Where the text does not show what was in the source of a copy, nobody knows which kind its place has. */
  #isCopy(line: Line, of: Step, place: Place, as: (kinds: Kinds) => Kinds): boolean {
    const { doubt } = place;
    if (doubt === null) return false;
    const kinds = as(line.reading.at(of).kinds);
    if (doubt.by === line || !clash(doubt.copied, kinds)) return true;
    const text = `${capital(nameOf(place))} is a copy, made in line ${lineOf(doubt.by.step)}, and the text does not show what was in there. It may hold ${words(doubt.copied)}, and this ${is(kinds)}.`;
    this.#tell(line, of, "into", kinds, "unknown", text);
    return true;
  }
  #tell(line: Line, of: Step, name: string, wrong: Kinds, weight: Weight, text: string): void {
    const question: Question = {
      line,
      of,
      name,
      good: same,
      asksKind: true,
      playsOn: false,
      text: () => text,
    };
    this.#values.tell(question, wrong, weight);
  }
  #emptyReturn(line: Line): void {
    const { body, result } = line.reading;
    const text = `'${body.name}' gives back ${words(result.kinds)}. This line gives back nothing.`;
    const wrong = this.table.of("null");
    this.found.add({
      step: line.step,
      name: "into",
      of: null,
      wrong,
      weight: "sure",
      text,
      isUncalled: this.isUncalled,
    });
  }
  #puts(line: Line, step: StepOf<"put">): void {
    if (step.variable === null) return;
    const place = line.reading.placeOf(step.variable);
    const as = (kinds: Kinds): Kinds => putInto(place.kinds, step.depth, goesInWith(step, kinds));
    this.#stores(line, step.value, place, as);
  }
  #args(line: Line, step: StepOf<"call">): void {
    const { callee, args } = step;
    const own = line.reading.calls.get(step);
    for (const { index, variable } of callee.parameters) {
      const arg = args[index];
      const place = own?.placeOf(variable);
      if (arg !== undefined && place?.isWritten === true) this.#stores(line, arg, place);
    }
  }
  /** What a list literal holds together: what is written for it, or what its first cell says. */
  #cells(line: Line, step: StepOf<"list">): void {
    const type = { kinds: line.kinds.items, isWritten: true };
    const text = (): string => `This ${step.shape} holds ${words(type.kinds)}.`;
    for (const cell of step.cells) this.#into(line, cell, type, same, text);
  }
  /** The fallback of an `otherwise` is of the kind of its left side, unless a written type takes both (V30 §18). */
  #other(line: Line, { of, other }: StepOf<"either">): void {
    const kinds = line.reading.at(of).kinds.drop("null");
    if (this.#writtenFor(line) !== null || !clash(kinds, line.reading.at(other).kinds)) return;
    const text = `'otherwise' gives ${words(kinds)} or what stands behind it, and that has to be of one kind. This ${is(line.reading.at(other).kinds)}.`;
    this.#tell(line, other, "other", line.reading.at(other).kinds, "sure", text);
  }
  /** The written type of the place that this value goes straight into. */
  #writtenFor({ step, reading }: Line): Place | null {
    const [user] = usersIn(step.body)[step.number]!;
    const place =
      user?.kind === "store"
        ? reading.placeOf(user.variable)
        : user?.kind === "return"
          ? reading.result
          : null;
    return place?.isWritten === true ? place : null;
  }
  #alike(line: Line, { row, inputs }: StepOf<"known">): void {
    const of = (each: Step): Kinds => line.reading.at(each).kinds;
    if (row.other !== null && this.#writtenFor(line) === null) {
      const other = inputs[row.other]!;
      const own = row.gives(
        inputs.map((each) => (each === other ? this.table.none : of(each))),
        this.table,
      );
      if (clash(own, of(other))) {
        const text = `\`${row.name}\` gives ${words(own)}, and its default has to be of that kind. This ${is(of(other))}.`;
        this.#tell(line, other, "other", of(other), "sure", text);
      }
    }
    if (row.alike === null) return;
    const all = inputs.map((each) => ({
      each,
      kinds: row.alike === "items" ? of(each).items : of(each),
    }));
    const first = all.find(({ kinds }) => kinds.says);
    for (const { each, kinds } of all)
      if (first !== undefined && clash(first.kinds, kinds)) {
        const text = `\`${row.name}\` takes values of one kind. This ${is(kinds)}, beside ${words(first.kinds)}.`;
        this.#tell(line, each, "alike", kinds, "sure", text);
      }
  }
  #defaultOf(line: Line): void {
    const { step, reading } = line;
    for (const { variable, fallback } of reading.body.parameters)
      if (fallback?.value === step) this.#stores(line, step, reading.placeOf(variable));
  }

  /** Each of two values against the other one. */
  #pair(line: Line, step: StepOf<"sum" | "compare">): void {
    const { left, right } = step;
    const goes =
      (of: Step, other: Step) =>
      (side: Kinds): boolean => {
        const sides = this.#standsOrText(line, other).each;
        const isLeft = of === left;
        return (
          sides.length === 0 ||
          sides.some((each) =>
            isLeft ? goTogether(step, side, each) : goTogether(step, each, side),
          )
        );
      };
    const isNothing = (of: Step): boolean => this.#standsOrText(line, of) === this.table.of("null");
    // (where a text stands beside nothing at all, the fault is the nothing)
    const first = isNothing(right) && !isNothing(left) ? right : left;
    const second = first === left ? right : left;
    for (const [of, other] of [
      [first, second],
      [second, first],
    ] as const) {
      if (of === second && this.#isAllWrong(line, first, goes(first, second))) return;
      this.#values.hold({
        line,
        of,
        name: "pair",
        good: (kinds) => kinds.without(aloneIn(kinds, goes(of, other))),
        asksKind: this.#standsOrText(line, other).says,
        playsOn: false,
        text: (wrong) =>
          `${pairWords(step)}. This ${is(wrong)}, beside ${words(this.#standsOrText(line, other))}.`,
      });
    }
  }
  #isAllWrong(line: Line, of: Step, goes: (side: Kinds) => boolean): boolean {
    const kinds = this.#standsOrText(line, of);
    return aloneIn(kinds, goes) === kinds;
  }
  #standsOrText(line: Line, of: Step): Kinds {
    const value = line.reading.at(of);
    const stands = this.standing.at(value);
    return this.standing.isReached(line) && !stands.isEmpty ? stands : value.kinds;
  }

  /** A function with a written result gives a value on every way, by the text alone. */
  #end({ body, result }: Reading): void {
    if (!isCalled(body) || !result.isWritten || result.kinds.has("null", "unknown")) return;
    if (reachesEnd(body.way) && !this.broken.some((each) => each.body === body))
      this.broken.push({ body, isUncalled: this.isUncalled });
  }
}
const same = (kinds: Kinds): Kinds => kinds;
const capital = (text: string): string => `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;
const lineOf = ({ span }: Step): number => span.start.line + 1;
const since = ({ by, isWritten }: Place): string =>
  by === null || isWritten ? "" : ` since line ${lineOf(by.step)}`;
const nameOf = ({ variable, home }: Place): string =>
  variable === null ? `what '${home.body.name}' gives back` : `'${variable.name}'`;
const is = (wrong: Kinds): string =>
  wrong.isOne ? `is ${words(wrong)}` : `may be ${either([words(wrong)])}`;
