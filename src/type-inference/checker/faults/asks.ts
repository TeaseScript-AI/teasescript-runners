/** What each step of the script asks of the values that it takes, where that hangs on no place: one row for each. */
import { Allowed } from "../allowed.js";
import { SHOWN } from "../built-ins.js";
import type { Known, Part, Put, Step } from "../graph.js";
import { type Kinds, NUMBERS, OPEN } from "../kinds.js";

export interface Ask {
  readonly of: Step;
  readonly takes: Allowed;
  /** What takes it, as a message names it. */
  readonly who: string;
  /** Whether the play goes on with a value that is not taken, so that it is a warning and never an error (rule 9). */
  readonly playsOn: boolean;
}
const ask = (of: Step, takes: Allowed, who: string, playsOn = false): Ask => ({
  of,
  takes,
  who,
  playsOn,
});

const BOOLEAN = Allowed.only("boolean", ...OPEN);
/** Whether a number that is worked out is whole is a question of its value, which the play checks. */
const WHOLE = Allowed.only("integer", "calculated", ...OPEN);
const TEXT = Allowed.only("string", ...OPEN);
const COLLECTION = Allowed.only("list", "set", "dict", "object", "range", ...OPEN);
const LENGTH = Allowed.only("duration", ...NUMBERS, ...OPEN);
const HANDLE = Allowed.only("permanentButton", "timer", "media", "messageHandle", ...OPEN);
const NOTHING = Allowed.only("null");

/** `of` says what a value may be by the text. */
export function asksOf(step: Step, of: (step: Step) => Kinds): readonly Ask[] {
  switch (step.kind) {
    case "text":
      return step.shown.flatMap((each) => shown(each, of(each), "a text"));
    case "list":
      return (step.keys ?? []).map((key) => ask(key, TEXT, "a key of a dict"));
    case "part":
      return partAsks(step, of);
    case "range":
      return [step.left, step.right].map((side) => ask(side, WHOLE, "a range"));
    case "ask":
      return [
        ...(step.question === null ? [] : shown(step.question, of(step.question), "a question")),
        ...step.inputs.map((each, i) => ask(each, step.row.needs[i] ?? Allowed.all, step.row.name)),
      ];
    case "known":
      return knownAsks(step, of);
    case "each":
      return [ask(step.of, COLLECTION, "a `for`")];
    case "put":
      return putAsks(step, of);
    case "say":
      return step.value.kind === "text" ? [] : shown(step.value, of(step.value), "`say`");
    case "wait":
      return step.length === null ? [] : [ask(step.length, LENGTH, "`wait`")];
    case "show":
      return step.caption === null ? [] : shown(step.caption, of(step.caption), "a button");
    case "gone":
      return step.of === null ? [] : [ask(step.of, HANDLE, "`stop()` or `remove()`")];
    case "stir":
      return [ask(step.of, HANDLE, "`.remaining`")];
    case "condition":
      return [ask(step.value, BOOLEAN, "a condition")];
    case "count":
      return [ask(step.value, WHOLE, "`repeat`")];
    case "literal":
    case "read":
    case "host":
    case "call":
    case "sum":
    case "compare":
    case "same":
    case "nullTest":
    case "kindTest":
    case "anyOf":
    case "logic":
    case "either":
    case "store":
    case "handle":
    case "return":
    case "exit":
      return [];
  }
}
/** One value, or a list of values that are no lists themselves. The player reads `null` where nothing stands. */
function shown(of: Step, kinds: Kinds, who: string): readonly Ask[] {
  const nested = kinds.each
    .filter(({ items }) => items.collections.length > 0)
    .reduce((all, side) => all.or(side), kinds.table.none);
  const takes = SHOWN.or(NOTHING).and(Allowed.ofKinds(nested).opposite);
  return [ask(of, takes, who), ask(of, Allowed.not("null"), who, true)];
}
/** What the index has to be, by the collection that it goes into. */
function indexOf(into: Kinds): Allowed {
  const isDict = into.hasShape("dict");
  const isList = into.hasShape("list") || into.has("range");
  if (isDict === isList) return isDict ? TEXT.or(WHOLE) : Allowed.all;
  return isDict ? TEXT : WHOLE;
}
const indexWho = (into: Kinds): string => (into.hasShape("dict") ? "a key of a dict" : "an index");
function partAsks({ of: from, by, isTested }: Part, of: (step: Step) => Kinds): readonly Ask[] {
  const into = of(from);
  const takes = isTested ? COLLECTION.or(NOTHING) : COLLECTION;
  const who = by.kind === "index" ? "an index" : `\`.${by.name}\``;
  const own = ask(from, takes, who);
  return by.kind === "index" ? [own, ask(by.index, indexOf(into), indexWho(into))] : [own];
}
function putAsks({ into, index, how }: Put, of: (step: Step) => Kinds): readonly Ask[] {
  const own = ask(into, COLLECTION, how === "index" ? "an index" : `\`.${how}()\``);
  return index === null ? [own] : [own, ask(index, indexOf(of(into)), indexWho(of(into)))];
}
/** What the others have to be hangs on the side of the first one. */
function knownAsks({ row, inputs }: Known, of: (step: Step) => Kinds): readonly Ask[] {
  const [first, ...others] = inputs;
  if (first === undefined) return [];
  const sides = row.of === null ? [] : of(first).each.map((side) => row.of!(side));
  const takes = (at: number): Allowed => {
    const own = sides.map(({ needs }) => needs[at] ?? Allowed.all);
    return own.length === 0 ? (row.needs[at] ?? Allowed.all) : own.reduce((a, b) => a.or(b));
  };
  return [
    ask(first, row.needs[0] ?? Allowed.all, `\`${row.name}\``, row.playsOn),
    ...others.map((each, i) => ask(each, takes(i + 1), `\`${row.name}\``)),
  ];
}
