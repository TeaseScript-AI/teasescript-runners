/**
 * The laws that the rules of a value keep, on random values. The walk stands on them: what a line gave is kept and only
 * added to, in any order, so a rule that takes back or that sees an order would let the work choose the answer.
 */
import { type Case, isSameCases, Sums } from "../../../src/type-inference/checker/cases.js";
import { Choices, limits, type Lost, other } from "../../../src/type-inference/checker/choices.js";
import { Facts } from "../../../src/type-inference/checker/facts.js";
import { fits, into, wrongIn } from "../../../src/type-inference/checker/fitting.js";
import { pairFits, resultOf } from "../../../src/type-inference/checker/operators.js";
import {
  ANY_SIZE,
  type Arm,
  HAS_ITEMS,
  ITEM,
  MAY_BE_EMPTY,
  type PartName,
  property,
  type Size,
  type Value,
  Values,
} from "../../../src/type-inference/checker/values.js";
import { randomFrom } from "./random-scripts.js";

/** Each law that is broken, with how often and its shortest case. */
export type Broken = ReadonlyMap<string, { readonly times: number; readonly words: string }>;
type Law = (name: string, holds: boolean, words: () => string) => void;

const values = new Values();
const facts = new Facts(values);
const { none, whole, fraction, number, string: text, boolean } = values;
const FEE = property("fee");
const LOCK = property("lock");

/** A value in words, the same for the same value. */
function wordsOf(value: Value): string {
  const arm = ({ kind, size, parts }: Arm): string => {
    const inside = [...parts].map(
      ([step, part]) => `${step}${part.surely ? "" : "?"}: ${wordsOf(part.value)}`,
    );
    return `${kind}${["+", "", " or nothing"][size]}${inside.length > 0 ? `(${inside.sort().join(", ")})` : ""}`;
  };
  return value.arms.map(arm).sort().join(" | ") || "nothing";
}

/** Runs every law `rounds` times on random values from this seed, and once on what is written out here. */
export function brokenLaws(seed: number, rounds: number): Broken {
  const broken = new Map<string, { times: number; words: string }>();
  const law: Law = (name, holds, words) => {
    if (holds) return;
    const [own, said] = [broken.get(name), words()];
    const isShorter = own === undefined || said.length < own.words.length;
    broken.set(name, { times: (own?.times ?? 0) + 1, words: isShorter ? said : own.words });
  };
  const random = randomValues(seed);
  for (let round = 0; round < rounds; round += 1) {
    ofJoin(law, random.value(), random.value(), random.value());
    ofParts(law, random.value(), random.value(), random.step());
    ofPlaces(law, random.value(), random.type());
    ofPairs(law, random.value(), random.value());
    ofMore(law, random);
    ofWays(law, random.ways(), random.ways());
  }
  ofFractions(law);
  ofTwoLists(law);
  ofObjects(law);
  ofDepth(law);
  return broken;
}

type Operation = readonly [name: string, make: (value: Value) => Value];
interface RandomValues {
  value(): Value;
  /** One kind. */
  arm(): Value;
  type(): Value;
  step(): PartName;
  operation(): Operation;
  ways(): readonly Case[];
}
function randomValues(seed: number): RandomValues {
  const below = randomFrom(seed);
  const of = <T>(all: readonly T[]): T => all[below(all.length)]!;
  const plain = [values.null, values.outside, values.unknown, boolean, text, whole, fraction];
  // DEPTH: at most three lists deep.
  function value(deep = 0): Value {
    let sum = none;
    for (let count = 1 + below(3); count > 0; count -= 1) sum = values.join(sum, arm(deep));
    return sum;
  }
  // DEPTH: as above.
  function arm(deep = 0): Value {
    const roll = deep < 3 ? below(10) : 9;
    // (a list without items is an empty one: of any other its items come later)
    const size = of<Size>([HAS_ITEMS, ANY_SIZE, MAY_BE_EMPTY]);
    const isEmpty = size === MAY_BE_EMPTY && below(2) === 0;
    const inner = roll < 4 && !isEmpty ? value(deep + 1) : none;
    if (roll === 0) return values.dict(inner, size);
    if (roll === 1)
      return values.object(
        new Map([[of([FEE, LOCK]), { value: value(deep + 1), surely: below(2) === 0 }]]),
      );
    return roll < 4 ? values.list(inner, size) : of(plain);
  }
  // DEPTH: at most three lists deep.
  function type(deep = 0): Value {
    const rows = [boolean, text, whole, number];
    let sum = of(rows);
    if (below(2) === 0) sum = values.join(sum, of([...rows, values.null]));
    if (deep < 2 && below(2) === 0)
      sum = values.join(sum, values.list(below(4) === 0 ? values.unknown : type(deep + 1)));
    // (two whole lists, V30 §13)
    if (deep === 0 && below(4) === 0) sum = values.join(sum, values.list(type(2)));
    return sum;
  }
  function operation(): Operation {
    const [other, takes, levels] = [value(), type(), 1 + below(3)];
    const sign = of(["+", "-"] as const);
    const step = of([ITEM, FEE]);
    return of<Operation>([
      [`part ${step}`, (one) => values.part(one, step)],
      [`${sign} ${wordsOf(other)}`, (one) => resultOf(values, sign, one, other)],
      [`${wordsOf(other)} ${sign}`, (one) => resultOf(values, sign, other, one)],
      [`into ${wordsOf(takes)}`, (one) => into(values, one, takes)],
      ["without null", (one) => values.withoutNull(one)],
      ["only null", (one) => values.onlyNull(one)],
      [`cut to ${levels}`, (one) => values.cut(one, levels)],
      ["as a type", (one) => facts.typeOf(one)],
    ]);
  }
  return {
    value: () => value(),
    arm: () => arm(),
    type: () => type(),
    step: () => of([ITEM, FEE]),
    operation,
    ways: () =>
      Array.from({ length: 1 + below(5) }, () => {
        const texts = values.list(text, MAY_BE_EMPTY);
        const fact = facts.plain(of([values.null, text, whole, optional, texts]));
        const taken = ANSWERS.flatMap((yes) => of([[], [], [yes], [other(yes)]]));
        const when = choices.when(taken, of<Lost>([0, 0, 0, 0, 1, 2]));
        const is = fact.now === text ? of([undefined, "a", "b"]) : undefined;
        const put = of([fact, facts.withoutNull(fact), facts.none]);
        return { fact, is, when, from: of(["put", "kept"] as const), put };
      }),
  };
}

function ofJoin(law: Law, a: Value, b: Value, c: Value): void {
  const words = (): string => [a, b, c].map(wordsOf).join(" , ");
  const join = (x: Value, y: Value): Value => values.join(x, y);
  law("join: the order changes nothing", join(a, b) === join(b, a), words);
  law(
    "join: what is there twice counts once",
    join(a, a) === a && join(join(a, b), b) === join(a, b),
    words,
  );
  law("join: the grouping changes nothing", join(join(a, b), c) === join(a, join(b, c)), words);
  law("covers: what has all of both covers both", values.covers(join(a, b), a), words);
  law(
    "covers: two that cover each other are one",
    a === b || !(values.covers(a, b) && values.covers(b, a)),
    words,
  );
}
function ofParts(law: Law, a: Value, b: Value, step: PartName): void {
  const both = values.part(values.join(a, b), step);
  const apart = values.join(values.part(a, step), values.part(b, step));
  law(
    "part: of both together it is what either has there",
    both === apart || values.has(both, "unknown") || hasAnyInside(both),
    () => `${step} of ${wordsOf(a)} , ${wordsOf(b)}`,
  );
  const open = values.join(values.outside, a);
  law(
    "a value from outside stays one beside anything, and so do its parts",
    values.openIn(open) === "outside" && values.openIn(values.part(open, step)) === "outside",
    () => `${step} of ${wordsOf(open)}`,
  );
}
/** The three answers about a value and a place say one thing: whether it fits, what of it is wrong, what goes on. */
function ofPlaces(law: Law, value: Value, type: Value): void {
  const words = (): string => `${wordsOf(value)} into ${wordsOf(type)}`;
  const fit = fits(value, type);
  law(
    "what always fits has nothing wrong, and all else has something",
    (fit === "always") === (wrongIn(values, value, type) === none),
    words,
  );
  const taken = into(values, value, type);
  law("into a type goes nothing that does not fit it", fits(taken, type) === "always", words);
  law("what never fits does not go on", fit !== "never" || taken === none, words);
  law("what always fits goes on whole", fit !== "always" || taken === value, words);
}
/** A sum gives something just where its two sides go together. */
function ofPairs(law: Law, a: Value, b: Value): void {
  for (const sign of ["+", "-"] as const) {
    const words = (): string => `${wordsOf(a)} ${sign} ${wordsOf(b)}`;
    const { is, left, right } = pairFits(values, sign, a, b);
    law(
      "a pair that never goes together gives nothing, and any other something",
      (is === "never") === (resultOf(values, sign, a, b) === none),
      words,
    );
    law(
      "a pair names a side just where it may go wrong",
      (is === "always") === (left === none && right === none),
      words,
    );
  }
}
const choices = new Choices([], null);
const ANSWERS = [1, 2, 3].map((question) => choices.isTrue(choices.written(question)));
const sums = new Sums(facts, choices);
const optional = values.join(whole, values.null);
/**
 * What is known of a variable is added up once more on each walk. Each sum is worked out from all that came, as far folded as
 * needed, so one that is folded may still change once when a part of it comes again. But nothing goes lost, and the
 * third time nothing changes: so a walk has an end.
 */
function ofWays(law: Law, a: readonly Case[], b: readonly Case[]): void {
  const wordsOfWay = ({ fact, is, when, from, put }: Case): string =>
    `${wordsOf(fact.now)}${is === undefined ? "" : `=${String(is)}`} ${from} ${wordsOf(put.now)} by ${when.all.join()}/${when.lost}`;
  const words = (): string => [a, b].map((all) => all.map(wordsOfWay).join("; ")).join(" , ");
  const { ways } = limits;
  for (const most of [1, 2, ways]) {
    limits.ways = most;
    const both = sums.of([...a, ...b]);
    for (const one of [...a, ...b])
      law(
        `at most ${most} ways: what one brings stands in the sum, and what was put with it`,
        both.all.some(
          ({ fact, put, from }) =>
            from === one.from && facts.covers(fact, one.fact) && facts.covers(put, one.put),
        ),
        words,
      );
    const parts = [sums.of(a), sums.of(b)] as const;
    const joined = sums.both(...parts);
    law(
      `at most ${most} ways: two parts give the same sum in either order`,
      isSameCases(joined, sums.both(parts[1], parts[0])),
      words,
    );
    for (const part of [...parts, joined]) {
      const again = sums.both(joined, part);
      const third = sums.both(again, part);
      law(
        `at most ${most} ways: the sum says all that each part says and all that it said before`,
        sums.holds(joined, part) && sums.holds(again, joined) && sums.holds(third, again),
        words,
      );
      law(
        `at most ${most} ways: a part added a third time changes nothing`,
        sums.isQuiet(again, third),
        words,
      );
    }
  }
  limits.ways = ways;
}
/** No rule chooses its answer by which kinds are there so far: one more kind takes nothing back (194088 on #7927). */
function ofMore(law: Law, random: RandomValues): void {
  const [name, make] = random.operation();
  let value = none;
  let before = make(value);
  for (let count = 0; count < 5; count += 1) {
    const next = values.join(value, random.arm());
    const words = (): string => `${name}: ${wordsOf(value)} ; then ${wordsOf(next)}`;
    const after = make(next);
    law(
      `${name.split(" ")[0]}: one more kind takes nothing back`,
      values.covers(after, before) || values.has(after, "unknown") || hasAnyInside(next),
      () => `${words()} => ${wordsOf(before)} ; ${wordsOf(after)}`,
    );
    [value, before] = [next, after];
  }
}
/** Whether a list has an item that nobody knows: beside that one its others count for nothing. */
// DEPTH: at most three lists deep.
const hasAnyInside = ({ arms }: Value): boolean =>
  arms.some(({ parts }) =>
    [...parts.values()].some(({ value }) => values.has(value, "unknown") || hasAnyInside(value)),
  );

const deeper = (value: Value, levels: number): Value =>
  Array.from({ length: levels }).reduce<Value>((inside) => values.list(inside), value);
const itemsOf = (value: Value, levels: number): Value =>
  Array.from({ length: levels }).reduce<Value>((inside) => values.part(inside, ITEM), value);
/** Whether a number is whole is known at every level of a list (V30 §11). */
function ofFractions(law: Law): void {
  for (let levels = 0; levels <= 12; levels += 1)
    for (const kind of [whole, fraction])
      law(
        "a number stays whole or not at every level",
        itemsOf(deeper(kind, levels), levels) === kind,
        () => `${wordsOf(kind)}, ${levels} lists down`,
      );
}
/** `integer[] | string[]` takes the one list or the other, and no list that mixes both (V30 §13). */
function ofTwoLists(law: Law): void {
  for (const [a, b] of [
    [whole, text],
    [text, boolean],
    [whole, boolean],
  ] as const)
    for (let levels = 0; levels <= 2; levels += 1)
      for (const size of [HAS_ITEMS, ANY_SIZE, MAY_BE_EMPTY]) {
        const two = values.join(values.list(a, size), values.list(b, size));
        const [either, mixed] = [
          deeper(two, levels),
          deeper(values.list(values.join(a, b), size), levels),
        ];
        const [ofEither, ofMixed] = [facts.typeOf(either), facts.typeOf(mixed)];
        const words = (): string => `${wordsOf(either)} , ${wordsOf(mixed)}`;
        law("two lists are not one that mixes both", either !== mixed, words);
        law(
          "an item is of the one or of the other",
          itemsOf(either, levels + 1) === itemsOf(mixed, levels + 1),
          words,
        );
        law(
          "a type of two lists takes each, and perhaps a mixed one",
          fits(either, ofEither) === "always" && fits(mixed, ofEither) !== "always",
          words,
        );
        law(
          "a type of mixed lists takes all three",
          fits(either, ofMixed) === "always" && fits(mixed, ofMixed) === "always",
          words,
        );
      }
}
/** Of which kind a property is and whether it is there are two facts (V30 §15). */
function ofObjects(law: Law): void {
  const object = (parts: Readonly<Record<PartName, Value>>): Value =>
    values.object(
      new Map(Object.entries(parts).map(([step, value]) => [step, { value, surely: true }])),
    );
  for (const held of [whole, fraction, text, values.null, values.list(text, MAY_BE_EMPTY)]) {
    const [has, lacks] = [object({ [FEE]: held }), object({ [LOCK]: text })];
    const both = values.join(has, lacks);
    law(
      "a property that may be missing keeps its kind",
      values.isThere(both, FEE) === "maybe" && values.part(both, FEE) === held,
      () => wordsOf(both),
    );
    law(
      "what both have is surely there",
      values.isThere(values.join(has, object({ [FEE]: held, [LOCK]: text })), FEE) === "surely",
      () => wordsOf(has),
    );
    law("what neither has is not there", values.isThere(lacks, FEE) === "not", () =>
      wordsOf(lacks),
    );
  }
}
/** A value is known so many lists deep, and what stands below is not known: nothing walks deeper than the stack goes. */
function ofDepth(law: Law): void {
  const deep = deeper(whole, 5_000);
  law(
    "a value has an end",
    deep.depth < 1_000 && deep === deeper(text, 5_000),
    () => `${deep.depth} lists deep`,
  );
}
