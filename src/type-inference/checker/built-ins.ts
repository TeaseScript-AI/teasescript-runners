/**
 * What the built-in functions, methods and properties take and give: a row for each, made from the language's own
 * tables (V30 §4, §8, §13, §16, §22, §27, §35, §37, §40). A name that no table has, and a method with a step of its
 * own, have no row here.
 */
import { ARGUMENT_KIND_RULES, type ArgumentKindRule } from "../../argument-kind-rules.js";
import type { CallArgument } from "../../ast.js";
import { type Conversion, CONVERSIONS, isConversion } from "../../conversions.js";
import { dictMethod, type DictMethod, dictProperty } from "../../dict-operations.js";
import { unwrap } from "../../expression-children.js";
import {
  HANDLE_KINDS,
  HANDLE_MEMBERS,
  type HandleContract,
  handleProperty,
  type HandleValueType,
} from "../../handle-members.js";
import type {
  ClockFunctionName,
  ConversionName,
  CORE_RUNTIME_BUILTINS,
  ListFunctionName,
  NumericFunctionName,
  PLATFORM_STANDARD_LIBRARY_PRELUDE,
  RandomFunctionName,
} from "../../language-facts.js";
import {
  isListFunction,
  LIST_FUNCTION_CONTRACTS,
  type ListFunction,
  type ListValueKind,
} from "../../list-function-rules.js";
import {
  type ListMethod,
  listMethod,
  type ListMethodResult,
  type ListParameterKind,
  listProperty,
} from "../../list-methods.js";
import {
  isNumericFunction,
  NUMERIC_CONTRACTS,
  type NumericFunction,
} from "../../numeric-functions.js";
import { isRandomFunction, RANDOM_CONTRACTS, type RandomFunction } from "../../random-functions.js";
import {
  SPEAKER_FIELD_TAKES,
  SPEAKER_NAME_LISTS,
  SPEAKER_TEXT_PROPERTIES,
} from "../../speaker-terms.js";
import {
  CALENDAR_DURATION_PARTS,
  type CalendarDurationPart,
  CLOCK_CONTRACTS,
  hasTemporalField,
  isCalendarDurationPart,
  isClockFunction,
  isTemporalMethod,
  TEMPORAL_FIELDS,
  TEMPORAL_KINDS,
  TEMPORAL_METHODS,
  type TemporalField,
  type TemporalMethod,
} from "../../temporal-builtins.js";
import {
  isTextMethod,
  TEXT_METHODS,
  type TextMethod,
  type TextParameterKind,
  type TextResult,
} from "../../text-operations.js";
import {
  ORDERED_FAMILIES,
  type OrderedFamily,
  VALUE_KIND_NAMES,
  VALUE_KINDS,
  type ValueKind,
} from "../../values/value-kinds.js";
import { Allowed } from "./allowed.js";
import { type Change, type Row, row } from "./forms.js";
import { type Kinds, type KindTable, NUMBERS, OPEN, type PlainSide, type Shape } from "./kinds.js";

type Arguments = readonly CallArgument[];
/** What one input may be, and the items in it. */
interface Asked {
  readonly takes: Allowed;
  readonly items: Allowed | null;
}
/** An input by its parameter's name; undefined where the call leaves it out. */
type Given = (parameter: string) => Kinds | undefined;
type Gives = (given: Given, table: KindTable) => Kinds;
/** One way to call a built-in. Where there are more, the side of the first input says which one it is. */
interface Form {
  /** What it takes without a name, in order; what a method or a property is asked of is `of`. */
  readonly takes: Readonly<Record<string, Asked>>;
  readonly named?: Readonly<Record<string, Asked>>;
  readonly gives: Gives;
  readonly alike?: Row["alike"];
  readonly change?: Change | null;
  readonly isOutside?: boolean;
  readonly mayFail?: boolean;
  readonly waits?: boolean;
}

type Member = PlainSide | Shape;
/** The sides of a kind of value: a `number` may be whole or not. */
const sidesOf = (kind: ValueKind): readonly Member[] =>
  kind === "number" ? ["fraction", "calculated"] : [kind];
const sidesOfFamily = (family: OrderedFamily): readonly Member[] =>
  family === "number" ? NUMBERS : [family];
/** These, or what nobody knows, which the play checks. */
const only = (...sides: readonly Member[]): Allowed => Allowed.only(...sides, ...OPEN);
const kindsThat = (take: (kind: ValueKind) => boolean): Allowed =>
  only(...VALUE_KIND_NAMES.filter(take).flatMap(sidesOf));
const asked = (takes: Allowed, items: Allowed | null = null): Asked => ({ takes, items });
const one = (...sides: readonly Member[]): Asked => asked(only(...sides));

const ANY = asked(Allowed.all);
const NUMBER = one(...NUMBERS);
/** Whether a number that is worked out is whole is a question of its value (ADR 0021 rule 1.2). */
const WHOLE = one("integer", "calculated");
const TEXT = one("string");
const BOOLEAN = one("boolean");
/** What the player can read on the screen. */
export const SHOWN = kindsThat((kind) => VALUE_KINDS[kind].shown !== null);
const WRITABLE = kindsThat((kind) => VALUE_KINDS[kind].json !== null);
const ORDERED = only(...ORDERED_FAMILIES.flatMap(sidesOfFamily));
const ruled = ({ kinds, elements }: ArgumentKindRule): Asked =>
  asked(
    only(...kinds.flatMap(sidesOf)),
    elements === undefined ? null : only(...elements.flatMap(sidesOf)),
  );
/** The arguments of a call that `ARGUMENT_KIND_RULES` has, by name. */
const ruledOf = (call: string): Readonly<Record<string, Asked>> =>
  Object.fromEntries(
    Object.entries(ARGUMENT_KIND_RULES)
      .filter(([position]) => position.startsWith(`${call}.`))
      .map(([, rule]) => [rule.option, ruled(rule)]),
  );

const give =
  (...sides: readonly PlainSide[]): Gives =>
  (_, table) =>
    table.of(...sides);
const itemsOf = (name: string, given: Given, table: KindTable): Kinds =>
  given(name)?.items ?? table.none;
/** Of an empty collection nobody knows what an item is. */
const orUnknown = (kinds: Kinds, table: KindTable): Kinds =>
  kinds.isEmpty ? table.of("unknown") : kinds;
const anItem: Gives = (given, table) => orUnknown(itemsOf("of", given, table), table);
/** A new collection of the same shape, with these items. */
const inShapeOf = (given: Given, table: KindTable, items: Kinds): Kinds => {
  const shape = given("of")?.collections[0]?.shape;
  return shape === undefined ? table.of("unknown") : items.in(shape);
};

/** What the words of the language's tables for a result mean. */
type Result =
  | TextResult
  | ListMethodResult
  | DictMethod["result"]
  | TemporalMethod["result"]
  | TemporalField["result"]
  | CalendarDurationPart["result"]
  | HandleValueType;
const RESULTS: Readonly<Record<Result, Gives>> = {
  null: give("null"),
  boolean: give("boolean"),
  integer: give("integer"),
  "integer?": give("integer", "null"),
  number: give("calculated"),
  string: give("string"),
  "string?": give("string", "null"),
  "string[]": (_, table) => table.of("string").in("list"),
  "string?[]?": (_, table) => table.of("string", "null").in("list").or(table.of("null")),
  duration: give("duration"),
  datetime: give("datetime"),
  absoluteDateTime: give("absoluteDateTime"),
  element: anItem,
  value: anItem,
  list: (given, table) => itemsOf("of", given, table).in("list"),
  set: (given, table) => itemsOf("of", given, table).in("set"),
  same: (given, table) => inShapeOf(given, table, itemsOf("of", given, table)),
};

const hasOwn = (named: Readonly<Record<string, unknown>>, name: string): boolean =>
  Object.hasOwn(named, name);
/** What the form asks of an argument; one that it does not know is no matter of kinds. */
const askedOf = ({ takes, named = {} }: Form, parameter: string): Asked => {
  const own = hasOwn(takes, parameter) ? takes[parameter] : undefined;
  return own ?? (hasOwn(named, parameter) ? named[parameter] : undefined) ?? ANY;
};
/** Whether the form is the one for this side of the first input. */
const isFor = (form: Form, side: Kinds): boolean => {
  const first = Object.values(form.takes)[0];
  return first === undefined || side.allowed(first.takes) === side;
};
/** The name of each input. */
type Naming = (form: Form) => readonly string[];
const naming =
  (args: Arguments, isMember: boolean): Naming =>
  ({ takes }) => {
    const names = Object.keys(takes);
    let at = isMember ? 1 : 0;
    const own = args.map((each) =>
      each.kind === "namedArgument" ? each.name.name : (names[at++] ?? ""),
    );
    return isMember ? ["of", ...own] : own;
  };
/** What all of them say; null where they do not say one thing. */
function agreed<T>(all: readonly T[]): T | null {
  const [first, ...others] = all;
  return first !== undefined && others.every((each) => each === first) ? first : null;
}

function rowOf(name: string, forms: readonly Form[], namesOf: Naming): Row {
  const all = forms.map((form) => {
    const names = namesOf(form);
    return { form, names, asks: names.map((each) => askedOf(form, each)) };
  });
  /** What any of the forms takes at a place; null where one of them takes anything. */
  const anyOf = (at: number, part: keyof Asked): Allowed | null =>
    all
      .map(({ asks }) => asks[at]?.[part] ?? null)
      .reduce((some, each) => (some === null || each === null ? null : some.or(each)));
  const places = Array.from(all[0]!.names, (_, at) => at);
  const other = all[0]!.names.indexOf("default");
  const changes = new Set(forms.flatMap(({ change }) => change ?? []));
  return row(name, {
    needs: places.map((at) => anyOf(at, "takes") ?? Allowed.all),
    items: places.map((at) => anyOf(at, "items")),
    alike: agreed(forms.map(({ alike = null }) => alike)),
    of:
      forms.length === 1
        ? null
        : (side) => {
            const own = forms.filter((form) => isFor(form, side));
            return rowOf(name, own.length === 0 ? forms : own, namesOf);
          },
    gives: (inputs, table) => {
      const [first, ...others] = inputs;
      /** What comes out where the first input is this; of more forms that disagree nobody knows. */
      const given = (of: Kinds | undefined, own: typeof all): Kinds | null =>
        agreed(
          own.map(({ form, names }) => {
            const by = of === undefined ? [] : [of, ...others];
            return form.gives((parameter) => by[names.indexOf(parameter)], table);
          }),
        );
      if (first === undefined || first.isEmpty) return given(first, all) ?? table.none;
      return first.each.reduce((sum, side) => {
        const own = all.filter(({ form }) => isFor(form, side));
        // (what a wrong side would have given, nobody knows)
        const came = own.length === 0 ? given(table.of("unknown"), all) : given(side, own);
        return sum.or(came ?? table.of("unknown"));
      }, table.none);
    },
    change: changes.size > 1 ? "mayTake" : ([...changes][0] ?? null),
    isOutside: forms.some(({ isOutside = false }) => isOutside),
    other: other < 0 ? null : other,
    mayFail: forms.some(({ mayFail = false }) => mayFail),
    waits: forms.some(({ waits = false }) => waits),
  });
}

/** How many arguments have no name. */
const countOf = (args: Arguments): number =>
  args.filter(({ kind }) => kind === "positionalArgument").length;
const isNamed = (args: Arguments, name: string): boolean =>
  args.some((each) => each.kind === "namedArgument" && each.name.name === name);
/** Whether an option is written as `false` itself. */
const isWrittenFalse = (args: Arguments, name: string): boolean =>
  args.some((each) => {
    if (each.kind !== "namedArgument" || each.name.name !== name) return false;
    const value = unwrap(each.value);
    return value.kind === "booleanLiteral" && !value.value;
  });
const eachOf = (names: readonly string[], ask: Asked): Readonly<Record<string, Asked>> =>
  Object.fromEntries(names.map((name) => [name, ask]));

/**
 * What comes from a save or JSON: of the kind of its default, where that says one, and else from outside (ADR 0044,
 * rule 4). The `null` of a default is the script's own.
 */
const fromOutside = (other: Kinds, table: KindTable): Kinds =>
  (other.says ? other : table.of("outside")).or(other.only("null"));
/** What a `load` gives: its key goes in, and its default where it has one. */
export const loaded: Row = row("load", {
  isOutside: true,
  other: 1,
  gives: ([, other], table) => fromOutside(other ?? table.none, table),
});

/** This kind, or what the default gives in its place. */
const orDefault =
  (side: PlainSide): Gives =>
  (given, table) => {
    const other = given("default") ?? table.none;
    const isNumber = side === "integer" || side === "calculated";
    return table.of(side).or(isNumber ? other.drop(...NUMBERS) : other);
  };
/** A default is of the kind that it stands in for, or `null` (V30 §18). */
function defaultFor(side: PlainSide): Asked {
  if (side === "calculated") return one(...NUMBERS, "null");
  return side === "integer" ? one("integer", "calculated", "null") : one(side, "null");
}

function numeric(name: NumericFunctionName): Form {
  const { takes, parameters, named = [], result }: NumericFunction = NUMERIC_CONTRACTS[name];
  const gives = ((): Gives => {
    switch (result) {
      case "integer":
        return give("integer");
      case "number":
        return give("calculated");
      case "angle":
        return give("angle");
      case "decimals":
        return (given, table) =>
          table.of(given("decimals") === undefined ? "integer" : "calculated");
      case "widest":
        return (given, table) => widest(name, parameters.map(given), table);
    }
  })();
  return {
    takes: eachOf(parameters, takes === "angles" ? one("angle") : NUMBER),
    named: eachOf(named, WHOLE),
    gives,
  };
}
/** A whole number where every argument is one. `mod` works out a new number; the others give one that they got. */
function widest(
  name: NumericFunctionName,
  given: readonly (Kinds | undefined)[],
  table: KindTable,
): Kinds {
  const all = given.map((kinds) => numbersIn(kinds ?? table.none, table));
  if (all.some((kinds) => kinds.isEmpty)) return table.none;
  if (name !== "mod") return all.reduce((sum, kinds) => sum.or(kinds));
  const whole = table.of("integer");
  if (all.every((kinds) => kinds === whole)) return whole;
  return table.of("calculated").or(all.every((kinds) => kinds.has("integer")) ? whole : table.none);
}
/** The numbers among what goes in; of what is none, or nobody knows, some number. */
function numbersIn(kinds: Kinds, table: KindTable): Kinds {
  const own = kinds.only(...NUMBERS);
  return kinds.isOpen || (own.isEmpty && !kinds.isEmpty) ? own.or(table.of("calculated")) : own;
}

function random(name: RandomFunctionName): readonly Form[] {
  const contract: RandomFunction = RANDOM_CONTRACTS[name];
  switch (contract.takes) {
    case "numbers":
      return [{ takes: eachOf(contract.parameters, NUMBER), gives: RESULTS[contract.result] }];
    case "range":
      return [{ takes: { range: one("range") }, gives: give("integer") }];
    case "choices":
      return [
        { takes: { of: asked(only("dict"), only(...NUMBERS)) }, gives: give("string") },
        {
          takes: { of: asked(only("list"), only("object")) },
          named: { weight: TEXT },
          gives: anItem,
        },
      ];
  }
}

function ofList(name: ListFunctionName, args: Arguments): Form {
  const contract: ListFunction = LIST_FUNCTION_CONTRACTS[name];
  const { parameters } = contract;
  const sides = (kinds: readonly ListValueKind[]): Allowed => only(...kinds.flatMap(sidesOfFamily));
  if (contract.takes === "line")
    // (a number or a duration, by the `slope` of the line, which the kind of an object does not say)
    return {
      takes: { line: one("object"), x: asked(sides(contract.positions)) },
      gives: give("unknown"),
    };
  const values = sides(contract.values);
  if (contract.takes === "values" && contract.orValues === true && countOf(args) > 1) {
    const each = Array.from({ length: countOf(args) }, (_, at) => `value ${at + 1}`);
    return {
      takes: eachOf(each, asked(values)),
      alike: "inputs",
      gives: (given, table) =>
        each.reduce(
          (all, value) => all.or((given(value) ?? table.none).allowed(values)),
          table.none,
        ),
    };
  }
  /** The items hold each value in a property of theirs, whose kind is not known here. */
  const areObjects = contract.named.some((option) => isNamed(args, option));
  const form = {
    takes: {
      ...eachOf(parameters, NUMBER),
      list: asked(only("list"), areObjects ? only("object") : values),
    },
    named: eachOf(contract.named, TEXT),
    alike: areObjects ? null : ("items" as const),
  };
  if (contract.takes === "points") return { ...form, gives: give("object") };
  const { integers, orValues } = contract;
  return {
    ...form,
    gives: (given, table) => {
      const items = itemsOf("list", given, table);
      if (areObjects || items.isOpen) return table.of("unknown");
      const own = items.allowed(values);
      // (`min` and `max` give one of the items itself)
      if (orValues === true || !own.hasNumber) return orUnknown(own, table);
      const isWhole = integers === "integer" && own.only(...NUMBERS) === table.of("integer");
      return own.drop(...NUMBERS).or(table.of(isWhole ? "integer" : "calculated"));
    },
  };
}

function conversion(name: ConversionName, args: Arguments): Form {
  const contract: Conversion = CONVERSIONS[name];
  // (the script waits only when files are involved, V30 §13, which nobody can see here: a wait, unless written off)
  const waits = !isWrittenFalse(args, "files");
  if (contract.takes === "json")
    return {
      takes: { value: asked(WRITABLE, WRITABLE) },
      named: { files: BOOLEAN },
      gives: give("string"),
      waits,
    };
  if (contract.result === "unknown")
    return {
      takes: { text: TEXT },
      named: { default: ANY, files: BOOLEAN },
      isOutside: true,
      waits,
      gives: (given, table) => fromOutside(given("default") ?? table.none, table),
    };
  const side = contract.result === "number" ? "calculated" : contract.result;
  const form = { named: { default: defaultFor(side) }, gives: orDefault(side) };
  if (contract.takes === "text") return { ...form, takes: { text: TEXT } };
  const { kinds, pair } = contract;
  if (pair !== undefined && countOf(args) === pair.length)
    return {
      ...form,
      takes: Object.fromEntries(pair.map((kind) => [kind, one(...sidesOf(kind))])),
    };
  // (a value that does not convert gives the default)
  const hasDefault = isNamed(args, "default");
  const converts = kinds === "shown" ? asked(SHOWN) : one("string", ...kinds.flatMap(sidesOf));
  return {
    ...form,
    takes: { value: hasDefault ? ANY : converts },
    mayFail: !hasDefault && side !== "string",
  };
}

/** A stored file is a text, and the script waits while the Playroom reads or stores one (V30 §13, §33). */
const ofFile: Form = { takes: { file: TEXT }, gives: give("string"), waits: true };
const ofText: Form = { takes: { text: TEXT }, gives: give("string") };
/** Each way to open a lock is a value of its own, or `true` or `false` (V30 §13, "Encryption"). */
const encrypts: Form = {
  ...ofFile,
  named: {
    password: one("string", "boolean"),
    publicKey: asked(only("string", "list", "boolean"), only("string")),
    timeLock: one("absoluteDateTime", "boolean"),
  },
};
const withDefault: Form = {
  ...ofFile,
  named: { password: TEXT, key: TEXT, default: defaultFor("string") },
  gives: orDefault("string"),
};
type OtherFunctionName =
  | Exclude<
      (typeof CORE_RUNTIME_BUILTINS)[number],
      | RandomFunctionName
      | ConversionName
      | NumericFunctionName
      | ListFunctionName
      | ClockFunctionName
    >
  | (typeof PLATFORM_STANDARD_LIBRARY_PRELUDE)[number]
  | "takePhoto"
  | "askImage";
/** The functions of no table: a name that the language gets here does not compile without its form. */
const OTHERS: Readonly<Record<OtherFunctionName, (args: Arguments) => Form>> = {
  fileFromBase64: () => withDefault,
  fileToBase64: () => ofFile,
  hashFile: () => ofFile,
  hashText: () => ofText,
  encryptText: () => encrypts,
  encryptFile: () => encrypts,
  decryptText: () => withDefault,
  decryptFile: () => withDefault,
  escapeMarkup: () => ofText,
  script: () => ({ ...ofText, gives: give("script") }),
  takePhoto: () => ({
    takes: {},
    named: ruledOf("takePhoto"),
    gives: give("string", "null"),
    waits: true,
  }),
  // (only without `allowSkip:`, or with a written `false`, the player cannot skip it, V30 §20)
  askImage: (args) => ({
    takes: { message: asked(SHOWN) },
    named: { hint: asked(SHOWN), ...ruledOf("askImage") },
    gives:
      !isNamed(args, "allowSkip") || isWrittenFalse(args, "allowSkip")
        ? give("string")
        : give("string", "null"),
    waits: true,
  }),
};
const isOther = (name: string): name is OtherFunctionName => Object.hasOwn(OTHERS, name);

function functionForms(name: string, args: Arguments): readonly Form[] {
  if (isNumericFunction(name)) return [numeric(name)];
  if (isRandomFunction(name)) return random(name);
  if (isListFunction(name)) return [ofList(name, args)];
  if (isConversion(name)) return [conversion(name, args)];
  if (isClockFunction(name)) return [{ takes: {}, gives: give(CLOCK_CONTRACTS[name].result) }];
  return isOther(name) ? [OTHERS[name](args)] : [];
}
/** The row of a built-in function, called with these arguments. */
export function functionRow(name: string, args: Arguments): Row | null {
  const forms = functionForms(name, args);
  return forms.length === 0 ? null : rowOf(name, forms, naming(args, false));
}

function textParameter(kind: TextParameterKind): Asked {
  switch (kind) {
    case "text":
      return TEXT;
    case "regex":
      return one("regex");
    case "textOrRegex":
      return one("string", "regex");
    case "position":
    case "count":
      return WHOLE;
  }
}
function listParameter(kind: ListParameterKind): Asked {
  switch (kind) {
    case "value":
      return ANY;
    case "list":
      return one("list");
    case "collection":
      return one("list", "set");
    case "index":
    case "count":
      return WHOLE;
    case "text":
      return TEXT;
  }
}
/** What a method does to the collection; `add` and `addAll` have a step of their own. */
function changeOf(name: string, changes: ListMethod["changes"]): Change | null {
  switch (changes) {
    case "removes":
      // (a list without the value stays as it is)
      return name === "remove" ? "mayTake" : "takes";
    case "clears":
      return "clears";
    case "reorders":
      return "orders";
    case "adds":
    case undefined:
      return null;
  }
}
function listForm(method: ListMethod, args: Arguments): Form {
  const { name, receivers, parameters, options = [], result } = method;
  const isBy = isNamed(args, "by");
  const isSort = method.changes === "reorders" && options.length > 0;
  const items = ((): Allowed | null => {
    if (isSort) return isBy ? only("object") : ORDERED;
    return name === "join" ? SHOWN : null;
  })();
  const isOfBoth = method.elements === "both";
  return {
    takes: {
      of: asked(only(...receivers), items),
      ...Object.fromEntries(parameters.map((each) => [each.name, listParameter(each.kind)])),
    },
    named: Object.fromEntries(
      options.map((each) => [each.name, each.kind === "property" ? TEXT : BOOLEAN]),
    ),
    alike: (isSort && !isBy) || isOfBoth ? "items" : null,
    change: changeOf(name, method.changes),
    gives: isOfBoth
      ? (given, table) => {
          const own = itemsOf("of", given, table).or(itemsOf("other", given, table));
          return inShapeOf(given, table, own);
        }
      : RESULTS[result],
  };
}
function textForm({ parameters, result }: TextMethod): Form {
  return {
    takes: {
      of: TEXT,
      ...Object.fromEntries(parameters.map((each) => [each.name, textParameter(each.kind)])),
    },
    gives: RESULTS[result],
  };
}

/** The methods whose step the reader makes: what goes into a collection, and a read with a default. */
const WITH_A_STEP: ReadonlySet<string> = new Set(["add", "addAll", "get"]);
function methodForms(name: string, args: Arguments): readonly Form[] {
  const forms: Form[] = [];
  if (WITH_A_STEP.has(name)) return forms;
  if (isTextMethod(name)) forms.push(textForm(TEXT_METHODS[name]));
  const ofLists = listMethod(name);
  if (ofLists !== undefined) forms.push(listForm(ofLists, args));
  const ofDicts = dictMethod(name);
  if (ofDicts !== undefined)
    forms.push({
      takes: {
        of: one("dict"),
        ...eachOf(
          ofDicts.parameters.map((each) => each.name),
          TEXT,
        ),
      },
      // (a key that the dict does not have stops the play, so one surely goes)
      change: ofDicts.changes === "removes" ? "takes" : changeOf(name, ofDicts.changes),
      gives: RESULTS[ofDicts.result],
    });
  // (the numbers of a range, V30 §6)
  if (name === "toList") forms.push({ takes: { of: one("range") }, gives: RESULTS.list });
  if (isTemporalMethod(name)) {
    const { receivers, result }: TemporalMethod = TEMPORAL_METHODS[name];
    forms.push({ takes: { of: one(...receivers) }, gives: RESULTS[result] });
  }
  for (const kind of HANDLE_KINDS) {
    const { methods }: HandleContract = HANDLE_MEMBERS[kind];
    const own = hasOwn(methods, name) ? methods[name] : undefined;
    if (own !== undefined) forms.push({ takes: { of: one(kind) }, gives: RESULTS[own.result] });
  }
  // (the name of an enum is no value, V30 §15, nor is the player's profile, V30 §37: nobody knows their kind)
  if (name === "toObject") forms.push({ takes: { of: one() }, gives: give("object") });
  if (name === "copyFrom")
    forms.push({ takes: { of: one("speaker"), profile: one() }, gives: give("unknown") });
  return forms;
}
/** The row of a built-in method, called with these arguments; its first input is what it is called on. */
export function methodRow(name: string, args: Arguments): Row | null {
  const forms = methodForms(name, args);
  return forms.length === 0 ? null : rowOf(`.${name}()`, forms, naming(args, true));
}

/** What a speaker's own field gives (V30 §37); a name or title is as it was stored: after `= 5` the play holds 5. */
function speakerField(name: string): Gives {
  if (SPEAKER_NAME_LISTS.has(name)) return RESULTS["string[]"];
  const kinds = SPEAKER_TEXT_PROPERTIES.has(name) ? undefined : SPEAKER_FIELD_TAKES.get(name);
  const sides = (kinds ?? []).flatMap(sidesOf).filter(isPlain);
  return (_, table) => orUnknown(table.of(...sides), table);
}
const isPlain = (side: Member): side is PlainSide =>
  side !== "list" && side !== "set" && side !== "dict";
function propertyForms(name: string): readonly Form[] {
  const forms: Form[] = [
    { takes: { of: one("object") }, gives: give("unknown") },
    { takes: { of: one("speaker") }, gives: speakerField(name) },
  ];
  const add = (sides: readonly Member[], gives: Gives): void => {
    forms.push({ takes: { of: one(...sides) }, gives });
  };
  if (name === "length") add(["string"], RESULTS.integer);
  if (listProperty(name)?.gives === "length") add(["list", "set"], RESULTS.integer);
  switch (dictProperty(name)?.gives) {
    case "length":
      add(["dict"], RESULTS.integer);
      break;
    case "keys":
      add(["dict"], RESULTS["string[]"]);
      break;
    case "values":
      add(["dict"], RESULTS.list);
      break;
    case undefined:
      break;
  }
  for (const kind of TEMPORAL_KINDS)
    if (hasTemporalField(kind, name)) add([kind], RESULTS[TEMPORAL_FIELDS[name].result]);
  if (isCalendarDurationPart(name))
    add(["calendarDuration"], RESULTS[CALENDAR_DURATION_PARTS[name].result]);
  for (const kind of HANDLE_KINDS) {
    const own = handleProperty(kind, name);
    const { unbuilt = [] }: HandleContract = HANDLE_MEMBERS[kind];
    if (own !== undefined)
      add([kind], (given, table) => {
        const gives = RESULTS[own.type](given, table);
        return own.nullable === true ? gives.or(table.of("null")) : gives;
      });
    else if (unbuilt.includes(name)) add([kind], give("unknown"));
  }
  return forms;
}
/** The row of a read of a property; its input is what it is read of. */
export const propertyRow = (name: string): Row =>
  rowOf(`.${name}`, propertyForms(name), naming([], true));

/** The row of a store into a property: what it is of, and the value. What only can be read takes none. */
export function propertyStoreRow(name: string): Row {
  const store = (of: Asked, value: Asked): Form => ({ takes: { of, value }, gives: give("null") });
  const field = SPEAKER_FIELD_TAKES.get(name);
  const forms = [
    store(one("object"), ANY),
    store(
      one("speaker"),
      field === undefined
        ? ANY
        : asked(
            only(...field.flatMap(sidesOf)),
            SPEAKER_NAME_LISTS.has(name) ? only("string") : null,
          ),
    ),
  ];
  for (const kind of HANDLE_KINDS) {
    const own = handleProperty(kind, name)?.assign;
    if (own !== undefined)
      forms.push(store(one(kind), own.type === "number" ? NUMBER : one(own.type)));
  }
  return rowOf(`.${name}`, forms, () => ["of", "value"]);
}
