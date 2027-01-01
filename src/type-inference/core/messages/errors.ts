import type { Expression } from "../../../ast.js";
import type { SourceSite } from "../../graph.js";
import { ANGLE_ARITHMETIC_ROUTE, angleUnit } from "../../../angle.js";
import type { ChoiceAsk } from "../../../ask-options.js";
import { LABELLED_DICT_FIX } from "../../../choice-rules.js";
import { choiceValueFix } from "../../../choice-values.js";
import { unwritableJsonMessage, WRITABLE_JSON_FIX } from "../../../conversions.js";
import { DICT_METHODS, DICT_PROPERTIES, dictMethod } from "../../../dict-operations.js";
import { elapsedDurationUnit } from "../../../duration.js";
import { assignedTypeMessage, handleMemberMessage } from "../../../handle-members.js";
import { ASK_NAMES } from "../../../language-facts.js";
import { listMethod, listPropertyNames } from "../../../list-methods.js";
import { ROUND_COUNT_FIX } from "../../../loop-rules.js";
import {
  alternatives,
  misspelledPropertyHint,
  missingSpeakerPropertyMessage,
  nameList,
  speakerStartValue,
  unquotedStorageKeyMessage,
} from "../../../object-properties.js";
import { threeDotsFix } from "../../../range-checks.js";
import {
  EMPTY_INTERPOLATED_LIST_MESSAGE,
  INTERPOLATED_LIST_MESSAGE,
  JOIN_FIX,
  listInTextMessage,
  unshownInTextMessage,
} from "../../../shown-text-rules.js";
import {
  CALENDAR_DURATION_PARTS,
  hasTemporalField,
  TEMPORAL_FIELDS,
} from "../../../temporal-builtins.js";
import {
  isRegexMethod,
  isTextMember,
  isTextMethod,
  regexMemberMessage,
  TEXT_METHODS,
  textMemberSuggestion,
} from "../../../text-operations.js";
import { VALUE_KINDS } from "../../../values/value-kinds.js";
import { BUILT_IN_SPEAKER_PROPERTIES } from "../../../speaker-terms.js";
import { propertyName } from "../program.js";
import { ungroupedCall } from "../program-syntax.js";
import type { ItemTag } from "../items.js";
import type { DiagnosticRule, SiteExpectation, SortedField, WrittenTypeError } from "../result.js";
import type { MessageSource } from "./site.js";
import {
  argumentFixOf,
  capitalized,
  choiceSubject,
  collectionText,
  described,
  either,
  elementsSubject,
  expressionKind,
  fixedLiteral,
  isLiteral,
  known,
  type Known,
  listCopyFix,
  memberNoun,
  missingMember,
  mixedTypes,
  named,
  operandRule,
  operandText,
  ownText,
  parsedExpression,
  plural,
  POSTFIX,
  receiverText,
  selectionLast,
  setsOwnProperty,
  SHOWN_RULE,
  SORT_ONE_TYPE,
  stablePath,
  typeText,
  WHEN_REACHED,
  wholeDescribed,
} from "./words.js";
import {
  codeAt,
  type Diagnosed,
  SHOWN_KINDS_ALL,
  SHOWN_SITE,
  type Takes,
  textResult,
  unlike,
  UNPROVED,
} from "./code-forms.js";
import { type AskPlace, comparedAsk, joinedAsks } from "./asks.js";
import { dateSumFix } from "./date-sums.js";
import { numberBesideDuration, unitFix } from "./duration-numbers.js";
import { addedNumber, comparisonFix } from "./other-types.js";
import { declaration, elementOf, storeFix, storeSubject, textOf, typeAt } from "./stores.js";
import { transferMessage } from "./transfers.js";

/** An access to a property that no speaker `receiver` may be declares in its block (V30 §37). */
function undeclaredField(
  rule: Extract<DiagnosticRule, { readonly rule: "absent" }>,
  speakers: readonly string[],
  unquotedKey: boolean,
): string {
  const { property, properties } = rule;
  // (read in its own block, above the line that declares it)
  if (properties.includes(property))
    return `Speaker '${speakers[0]}' has no '${property}' yet here: its block declares it below. Move '${property}' above this line.`;
  const [speaker, ...more] = speakers;
  const names = [...properties, ...BUILT_IN_SPEAKER_PROPERTIES];
  if (unquotedKey)
    return unquotedStorageKeyMessage(
      rule.receiver,
      speakers,
      property,
      more.length === 0 ? misspelledPropertyHint(property, names) : "",
    );
  if (more.length === 0)
    return missingSpeakerPropertyMessage(
      { speaker: speaker!, name: property, sources: [] },
      { kind: "never", properties, names },
    );
  const none = more.length === 1 ? "neither" : "none of them";
  return `'${rule.receiver}' may be ${alternatives(speakers)} here, and ${none} has a property '${property}'. ${speakerStartValue(speaker!, property)}.`;
}

// An error's first sentence and its rules' fixes, and a written type's error.

/**
 * The way out where a parameter brings one kind of handle to a property another kind has: the type test V30 §13 counts,
 * around the use; for a last selection of an element, whose test reaches no second read, of a new variable that keeps it.
 */
function handleTestFix(
  { receiver, use, tests }: Extract<DiagnosticRule, { rule: "member" }>,
  site: SourceSite,
  source: MessageSource,
): string {
  if (tests === undefined || !stablePath(receiver)) return "";
  const kept = selectionLast(receiver) ? source.freeName("selected") : null;
  const code = alternatives(tests.map((kind) => `if ${kept ?? receiver} is ${kind} { … }`));
  const uses = use === "store" ? "set" : "read";
  if (kept === null)
    return ` Where '${receiver}' may be ${described(tests)}, ${uses} the property inside ${code}.`;
  const start = site.start + source.text(site).indexOf(receiver);
  const same = source.keptBefore(site, { file: site.file, start, end: start + receiver.length });
  return (
    ` Where '${receiver}' may be ${described(tests)}, keep it in a new variable${same ? "," : WHEN_REACHED} ` +
    `as in 'let ${kept} = ${receiver}', and ${uses} that variable's property inside ${code}.`
  );
}

/**
 * A member's fix where its receiver's kind has no such member. Each code form stands in place of the member access the
 * diagnostic sits on (`at`; `text`, its code) where `codeAt` proves it there (#1268), else words. `holder`: the
 * receiver's kinds, an error's own, a warning's whole receiver's, none where its facts are lost; `site`: what the
 * access's place takes.
 */
export function memberFix(
  rule: Extract<DiagnosticRule, { rule: "member" }>,
  kinds: readonly ItemTag[],
  text: string,
  at: SourceSite,
  site: SiteExpectation,
  holder: readonly ItemTag[],
  diagnosed: Diagnosed,
): string {
  const kind = known(kinds).find((found) => found !== "null");
  if (kind === undefined) return "";
  const receiver = rule.receiver;
  const named = stablePath(receiver);
  // (code in place of the access: the form `codeAt` tests)
  const access = (
    code: string,
    takes: readonly ItemTag[],
    gives: readonly ItemTag[],
    also: readonly Takes[] = [],
  ) =>
    codeAt(
      {
        code,
        takes: [{ subject: holder, takes, held: false }, ...also],
        diagnosed,
        reads: "own",
        holds: [at],
        rulesOut: unlike(gives),
        gives,
        elements: [],
        writes: false,
      },
      site,
    );
  // (code on the receiver, where it is written as a stable path)
  const on = (
    code: string,
    takes: readonly ItemTag[],
    gives: readonly ItemTag[],
    also: readonly Takes[] = [],
  ) => (named ? access(code, takes, gives, also) : null);
  if (!rule.member.startsWith("."))
    return kind === "object" ? objectIndexFix(rule, text) : kind === "set" ? setIndexFix(rule) : "";
  const method = rule.member.endsWith("()");
  const name = method ? rule.member.slice(1, -2) : rule.member.slice(1);
  if (kind === "string") {
    if (rule.use === "store") return ` Assign a new text to '${receiver}' instead.`;
    if (method && name === "length") {
      const code = on(`${receiver}.length`, ["string"], ["integer"]);
      return code === null
        ? " Read the length property without parentheses."
        : ` Write '${code}' without parentheses.`;
    }
    if (!method && isTextMethod(name)) {
      const signature = TEXT_METHODS[name];
      if (signature.parameters.some((parameter) => !("optional" in parameter)))
        return ` Call the ${name} method with its arguments in parentheses.`;
      const code = on(`${receiver}.${name}()`, ["string"], textResult(signature.result));
      return code === null
        ? ` Call the ${name} method with parentheses.`
        : ` Write '${code}' with parentheses.`;
    }
    const suggestion = textMemberSuggestion(name);
    // (a method's arguments are the script's to choose: the method in words)
    if (suggestion?.endsWith("(...)")) return ` Use the ${suggestion.slice(0, -5)} method.`;
    if (suggestion !== undefined) {
      const member = suggestion.replace("()", "");
      const gives = suggestion.endsWith(")")
        ? isTextMethod(member)
          ? textResult(TEXT_METHODS[member].result)
          : []
        : ["integer" as const];
      const code = on(`${receiver}.${suggestion}`, ["string"], gives);
      return code === null
        ? ` Use the ${member} ${suggestion.endsWith(")") ? "method" : "property"}.`
        : ` Use '${code}'.`;
    }
  }
  // (each member has its own type, which the read's use may not take: named in words, #1268)
  if (kind === "dict") {
    if (method)
      return name === "add"
        ? " Assign the value to a key of the dict instead."
        : ` Use one of the dict's methods instead: ${either(Object.keys(DICT_METHODS))}.`;
    // (a key's value is there only where the dict has the key when the script runs, which no fact here proves: the key
    // in words, for a read and a store)
    return rule.use === "store"
      ? " To store a value by its key, write the key in brackets." +
          (setsOwnProperty(rule, kinds) ? " To empty the dict, call the clear method." : "")
      : ` Use one of the dict's properties instead: ${either(Object.keys(DICT_PROPERTIES))}.` +
          ` To read a value by its key, write the key in brackets, where '${receiver}' has that key.`;
  }
  // (a property stored on a type without it: a read's repair is no place to store into)
  if (!method && rule.use === "store")
    return setsOwnProperty(rule, kinds) ? readOnlyFix(kind, name) : "";
  const angle = method || kind !== "angle" ? undefined : angleUnit(name);
  if (angle !== undefined) {
    const conversion = angle === "deg" ? "toDeg" : "toRad";
    const code = on(`${conversion}(${receiver})`, ["angle"], ["number"]);
    return (
      ` Use ${code === null ? `the ${conversion} function` : `'${code}'`} for its size in ` +
      `${angle === "deg" ? "degrees" : "radians"}.`
    );
  }
  if (!method && kind === "list" && name === "join") {
    // (the join method joins only elements `${...}` shows, V30 §8: its elements' type's kinds)
    const elements = rule.elements ?? [];
    const code = on(
      `${receiver}.join()`,
      ["list"],
      ["string"],
      [{ subject: elements, takes: SHOWN_KINDS_ALL, held: false }],
    );
    if (code !== null) return ` Write '${code}' with parentheses.`;
    return !elementsKnown(elements)
      ? unknownJoinFix("call the join method with parentheses")
      : elements.every((found) => SHOWN_KINDS_ALL.includes(found))
        ? " Call the join method with parentheses."
        : UNSHOWN_JOIN_FIX;
  }
  if (!method && kind === "absoluteDateTime" && hasTemporalField("datetime", name)) {
    const code = on(
      `${receiver}.toDateTime().${name}`,
      ["absoluteDateTime"],
      [TEMPORAL_FIELDS[name].result],
    );
    return code === null
      ? ` Convert '${receiver}' with the toDateTime method first.`
      : ` Convert '${receiver}' first, as in '${code}'.`;
  }
  if (method && kind === "regex" && regexOfText(name))
    return ` ${regexMemberMessage(name, "method")}`;
  // (a property read whole; another receiver converted in its place, which keeps a call's own arguments; a method's
  // result is its own, which no fact here gives: words, #1268)
  if (kind !== "string" && VALUE_KINDS[kind].type === "scalar" && isTextMember(name)) {
    const code =
      method || name !== "length"
        ? null
        : access(`toString(${receiver}).length`, SHOWN_KINDS_ALL, ["integer"]);
    return code === null
      ? " Convert the value to text first with the toString function."
      : named
        ? ` Convert '${receiver}' to text first, as in '${code}'.`
        : ` Convert '${receiver}' to text first with 'toString(${receiver})'.`;
  }
  if (kind === "duration") {
    // (a method by the unit it names, `toSeconds()`)
    const called = method ? name.replace(/^(?:to|in|as|get)(?=[A-Z])/, "") : name;
    const measured = called.charAt(0).toLowerCase() + called.slice(1);
    const unit = elapsedDurationUnit(measured);
    if (unit !== undefined) {
      const single =
        measured.length > 2 && measured.endsWith("s") ? measured.slice(0, -1) : measured;
      // (the division in place of the access, grouped as the access's place takes it, #1268; a call's arguments and a
      // comment would be lost)
      const code =
        !ownText(text) || (method && !text.endsWith("()"))
          ? null
          : access(`${operandText(receiver)} / 1 ${single}`, ["duration"], ["number"]);
      return code === null
        ? ` Divide the duration by a unit of time, such as '1 ${single}'.`
        : named
          ? ` Divide '${receiver}' by a unit, as in '${code}'.`
          : ` Divide '${receiver}' by a unit, such as '1 ${single}'.`;
    }
  }
  if (!method && kind === "calendarDuration")
    return ` Use one of its properties instead: ${either(Object.keys(CALENDAR_DURATION_PARTS))}.`;
  if (method && kind === "set" && listMethod(name)?.notOnSet !== undefined)
    return name === "get"
      ? " Use the contains method instead."
      : ` Copy '${receiver}' into a list with the toList method first.`;
  if (!method && (kind === "list" || kind === "set") && name === "random")
    return named
      ? ` Write '${receiver}.random()' with parentheses.`
      : " Write 'random()' with parentheses.";
  if (!method && kind === "list" && rule.use === "read")
    return ` Use one of its properties instead: ${listPropertyNames()}.`;
  return "";
}

/**
 * Whether a method called on a regex is one the run's sentence helps with, which names the text's methods that take a
 * regex: not a text method that takes none, whose fix converts the regex.
 */
function regexOfText(method: string): boolean {
  return !isTextMember(method) || (isTextMethod(method) && isRegexMethod(method));
}

/** The way to a member of a set, which has no indexes (V30 §16): in words, as the index says nothing of what was meant. */
function setIndexFix(rule: Extract<DiagnosticRule, { rule: "member" }>): string {
  return rule.use === "store"
    ? " To change the set, use the add and remove methods."
    : ` To read an element by its number, copy '${rule.receiver}' into a list with the toList method first. To check ` +
        "whether the set holds a value, use the contains method.";
}

/** What gives the change a store into a type's own property was after: in words, with an example of its own. */
function readOnlyFix(kind: ItemTag, name: string): string {
  switch (kind) {
    case "list":
    case "set":
      return name === "length"
        ? " The length follows the elements: add or remove elements instead, or call the clear method to remove all of them."
        : " To change the set, use the add and remove methods.";
    case "date":
      return (
        " Make a new date instead: write it out, as in 'toDate(\"2026-12-31\")', or move a date by calendar units, " +
        "as in 'getDate() + 1 calendar year'."
      );
    case "time":
      return " Make a new time instead, as in 'toTime(\"18:30\")'.";
    case "datetime":
      return ' Make a new date and time instead, as in \'toDateTime(toDate("2026-12-31"), toTime("18:30"))\'.';
    case "calendarDuration":
      return " Make a new calendar duration instead, as in '2 calendar days'.";
    default:
      return "";
  }
}

/**
 * An object indexed, which V30 §15 forbids, with the current checker's fix: a dict looks up by a name, and a fixed name
 * written as text is the object's property where the object has it, which no fact here proves: in words,
 * naming the receiver where it is a stable path; `text`, the access.
 */
function objectIndexFix(rule: Extract<DiagnosticRule, { rule: "member" }>, text: string): string {
  const access = parsedExpression(text)?.expression;
  const key = access?.kind === "indexExpression" ? textOf(access.index) : null;
  if (key === null || !/^[A-Za-z_]\w*$/.test(key)) return " Use a dict to look up by name.";
  const owner = stablePath(rule.receiver) ? `'${rule.receiver}'` : "the object";
  return ` Use a dict to look up by name. If ${owner} has a property '${key}', use a dot instead of brackets.`;
}

/**
 * The fix of a value that is not true or false where a condition needs one (#1195's decided text): its advice always, its
 * example only of a stable path that `codeAt` proves in the value's place at `at`. An ask without parentheses is told of
 * them, since a comparison written after it becomes a part of it (V30 §20, #3907): with a fixed example if its kind has one.
 */
export function conditionFix(
  rule: Extract<DiagnosticRule, { rule: "boolean" }>,
  text: string,
  kinds: readonly ItemTag[],
  at: SourceSite,
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  const kind = known(kinds)[0];
  const ask = source.ask(at);
  if (ask !== null && ask.took !== null) {
    const { start, end } = ask.took;
    const took = source.text({ file: at.file, start: start.offset, end: end.offset });
    // (the diagnostic stands at the first operand of the `and` or `or` the ask took, else at the ask)
    const joins = at.start === start.offset && rule.operator !== null;
    const shown = joins ? joinedAsks(ask, rule.operator) : comparedAsk(ask);
    return (
      " An ask without parentheses takes the rest of the expression" +
      `${ownText(took) ? `, so '${took}' is part of it` : ""}. Put the ask in parentheses` +
      `${shown === null ? "" : `, as in '${shown}'`}.`
    );
  }
  const example = (code: string, takes: readonly ItemTag[]): string => {
    const proved = stablePath(text)
      ? codeAt(
          {
            code,
            takes: [{ subject: kinds, takes, held: false }],
            diagnosed,
            reads: "own",
            holds: [at],
            rulesOut: null,
            gives: ["boolean"],
            elements: [],
            writes: false,
          },
          {
            takes: ["boolean"],
            binds: rule.operator === null ? "whole" : "operand",
            elements: null,
            divides: false,
          },
        )
      : null;
    return proved === null ? "." : `, as in '${proved}'.`;
  };
  const comparable = kind === "integer" || kind === "number" || kind === "string";
  if (ask !== null && comparable) {
    const compared = comparedAsk(ask);
    return ` Compare it instead, with the ask in parentheses${compared === null ? "" : `, as in '${compared}'`}.`;
  }
  if (kind === "integer" || kind === "number")
    return ` Compare it instead${example(`${text} > 0`, ["integer", "number"])}`;
  if (kind === "string") return ` Compare it instead${example(`${text} != ""`, ["string"])}`;
  if (kind === "list" || kind === "set" || kind === "dict")
    return ` Check its length instead${example(`${text}.length > 0`, ["list", "set", "dict"])}`;
  return "";
}

/**
 * The fix of a key that is not text: a number written as text, as the current checker gives it (`dict-operations.ts`),
 * in place of the key at `at` where `codeAt` proves it there: every known type of it one `${...}` shows.
 */
export function keyFix(
  text: string,
  kinds: readonly ItemTag[],
  at: SourceSite,
  diagnosed: Diagnosed,
): string {
  if (!kinds.some((kind) => kind === "integer" || kind === "number")) return "";
  const code = stablePath(text)
    ? codeAt(
        {
          code: `"\${${text}}"`,
          takes: [
            {
              subject: kinds,
              takes: SHOWN_KINDS_ALL.filter((kind) => kind !== "null"),
              held: false,
            },
          ],
          diagnosed,
          reads: "own",
          holds: [at],
          rulesOut: null,
          gives: ["string"],
          elements: [],
          writes: false,
        },
        { takes: ["string"], binds: "whole", elements: null, divides: false },
      )
    : null;
  return code === null
    ? " Write a number key as text."
    : ` Write a number key as text, as in '${code}'.`;
}

/**
 * How `${...}` shows a value of each kind it cannot show, where one has a fix (#1195's decided texts): code in place of
 * the value at `at` inside its braces, where `codeAt` proves it there (#1268): an object's property that `${...}` shows
 * (the consumer's `property`, whose every type it shows), a set's elements joined where `${...}` shows each;
 * none for an element `${...}` selects from a list, whose text names the list.
 */
function shownFix(
  rule: Extract<DiagnosticRule, { rule: "shown" }>,
  text: string,
  kinds: readonly ItemTag[],
  at: SourceSite,
  diagnosed: Diagnosed,
): string {
  const kind = known(kinds).length === 1 ? known(kinds)[0] : undefined;
  const shown = (code: string, takes: readonly Takes[], gives: readonly ItemTag[]) => {
    const proved = rule.element
      ? null
      : codeAt(
          {
            code,
            takes,
            diagnosed,
            reads: "own",
            holds: [at],
            rulesOut: null,
            gives,
            elements: [],
            writes: false,
          },
          SHOWN_SITE,
        );
    return proved === null ? null : `\${${proved}}`;
  };
  const receiver = receiverText(text);
  if (kind === "object") {
    const code =
      rule.property === null
        ? null
        : shown(
            `${receiver}.${rule.property}`,
            [{ subject: kinds, takes: ["object"], held: false }],
            SHOWN_KINDS_ALL,
          );
    return code === null
      ? "Show one of its properties instead."
      : `Show one of its properties instead, as in '${code}'.`;
  }
  if (kind === "dict" && !rule.element) {
    const code = shown(
      `${receiver}.values.join()`,
      [
        { subject: kinds, takes: ["dict"], held: false },
        { subject: rule.elements, takes: SHOWN_KINDS_ALL, held: false },
      ],
      ["string"],
    );
    return (
      "Select one value with a key, or show every value " +
      (code === null ? "with the values and join methods." : `with '${code}'.`)
    );
  }
  if (kind === "set") {
    const code = shown(
      `${receiver}.toList().join()`,
      [
        { subject: kinds, takes: ["set"], held: false },
        { subject: rule.elements, takes: SHOWN_KINDS_ALL, held: false },
      ],
      ["string"],
    );
    return code === null
      ? "Show its elements with the toList and join methods instead."
      : `Show all its elements with '${code}'.`;
  }
  return SHOWN_RULE;
}

/**
 * A literal whose elements mix types (ADR 0021 rule 1.3), in the current checker's sentences (#1195): its elements' own
 * types; a nested collection's as its kind and written type (`a list (integer[])`); objects by the differing property.
 * The fix: a written union of scalar elements, declared on the variable the literal starts, else the type alone; one
 * type for the property; values of one type in a nested collection, whose union V30 §13 forbids (rule 3.4).
 */
function mixedSentence(
  rule: Extract<DiagnosticRule, { rule: "mixed" }>,
  kinds: readonly ItemTag[],
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  const { collection, path } = rule;
  const holds = `A ${collection} holds one type.`;
  // the steps to the property that differs, and the collections below it
  const property = path.findLastIndex((step) => step !== "element" && step !== "entry");
  // (each layer between them optional where it may hold null, #1765: `optional`'s flags for the steps after the first;
  // each side's own steps where they differ, a dict's layer its `entry`, #1762, a set's its `member`, #1825)
  const layer = (step: string | undefined): "list" | "set" | "dict" =>
    step === "entry" ? "dict" : step === "member" ? "set" : "list";
  const nested = (
    types: readonly ItemTag[],
    optional: readonly boolean[] = [],
    steps: readonly string[] = path,
  ): string => {
    const below = steps.slice(property + 1);
    let written = typeText(types);
    for (let at = below.length - 1; at >= 0; at -= 1) {
      written = written === null ? null : collectionText(layer(below[at]), written);
      if (written !== null && at > 0 && optional[at - 1] === true) written = `${written}?`;
    }
    const outer = layer(below[0]);
    return below.length === 0 || written === null
      ? described(types)
      : `${VALUE_KINDS[outer].description} (${written})`;
  };
  // (a list's `+` and a collection's `union()` as the current checker words them, #1272)
  const mixes =
    rule.operator === undefined
      ? `This ${collection} mixes`
      : rule.operator === "union()"
        ? "union() would mix"
        : `'${rule.operator}' would mix`;
  if (property >= 0) {
    const name = path
      .slice(0, property + 1)
      .filter((step) => step !== "element" && step !== "entry")
      .map(propertyName)
      .join(".");
    const first = nested(rule.type, rule.optional?.type, rule.shown?.type);
    const other = nested(kinds, rule.optional?.kinds, rule.shown?.kinds);
    if (rule.ofEnum !== undefined)
      return `The entries of the enum '${rule.ofEnum}' mix types: '${name}' holds ${first} in one and ${other} in another. Give '${name}' one type in every entry.`;
    return (
      `${mixes} objects whose property '${name}' holds ${first} in one and ${other} in another. ${holds} Give '${name}' one type in every ` +
      `${collection === "dict" ? "value" : "element"}.`
    );
  }
  const sides = `${mixes} ${nested(rule.type, rule.optional?.type, rule.shown?.type)} and ${nested(kinds, rule.optional?.kinds, rule.shown?.kinds)}`;
  // (what a descriptor's options may be hangs on its `value:` and `type:`, which are not known here)
  if (rule.options !== undefined && path.length === 0)
    return (
      `${sides}, but the options of a form field share one type. ` +
      (rule.options === "descriptor"
        ? "Use values of one type in it."
        : "If the answer should be text, write them all as text, or write each as an object with its own text and a " +
          "value, where the values have one type, as in '{ text: \"None\", value: 0 }'.")
    );
  const first = `${sides}. ${holds}`;
  if (rule.inEnum === true)
    return `${first} Use values of one type in ${rule.operator === undefined ? "it" : `both ${collection}s`}.`;
  if (rule.operator !== undefined) return `${first}${mixedJoinFix(rule, source, diagnosed)}`;
  const both = path.length === 0 ? typeText([...rule.type, ...kinds]) : null;
  if (both === null) return `${first} Use values of one type in it.`;
  const written = collectionText(collection, both);
  const { root } = rule;
  const declared =
    root?.kind === "let" || root?.kind === "global"
      ? declaration(root, written, source, diagnosed)
      : null;
  const type = typeAt(written, diagnosed);
  if (declared === null && type === null) return `${first} Use values of one type in it.`;
  return `${first} To allow both, ${declared ?? `declare it as '${type}'`}.`;
}

/**
 * A choice ask whose buttons return more than one type, stored where its type would be inferred (V30 §19, #1352):
 * their union as the type for its root's declaration (`declaration`), as its elements' type where the choice is an
 * element of a collection, or as a function's result type, each beside buttons of one type; else buttons of one type in
 * words, where no written type holds the answer.
 */
function mixedChoiceSentence(
  rule: Extract<DiagnosticRule, { rule: "mixed-choice" }>,
  kinds: readonly ItemTag[],
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  const first =
    rule.ask === "choice"
      ? `This ${ASK_NAMES.choice} returns ${described(kinds)}.`
      : `The buttons of this ${ASK_NAMES.choices} return ${described(kinds)}.`;
  const fix = mixedChoiceFix(rule, source, diagnosed);
  return fix.declares
    ? `${first} ${fix.text}`
    : `${first.slice(0, -1)}, but ${rule.into} holds one type. ${fix.text}`;
}

/** How to keep a choice's values of more than one type, or that they must be of one where nothing can be declared. */
export function mixedChoiceFix(
  rule: Extract<DiagnosticRule, { rule: "mixed-choice" }>,
  source: MessageSource,
  diagnosed: Diagnosed,
): { readonly text: string; readonly declares: boolean } {
  const one = "give every button a value of one type";
  const union = typeText(rule.type);
  const { root, steps } = rule;
  // (the collection whose element the choice is, `null` for a deeper or a property's place, the root itself without)
  const step = steps[0];
  const collection =
    step === undefined
      ? undefined
      : steps.length === 1 && "collection" in step
        ? step.collection
        : null;
  const written =
    union === null || collection === null
      ? null
      : collection === undefined
        ? union
        : `${collectionText(collection, union)}${rule.optional === true ? "?" : ""}`;
  const result = root?.kind === "result" && collection === undefined && written !== null;
  const type = result ? typeAt(written!, diagnosed) : null;
  const declared =
    written === null || root === null
      ? null
      : result
        ? type === null
          ? null
          : `declare the result type of function '${root.name}' as '${type}'`
        : ((subject) => declaration(root, written, source, diagnosed, `${subject} '${root.name}'`))(
            collection === undefined ? "the variable" : `the ${collection}`,
          );
  if (declared === null) return { text: `${capitalized(one)}.`, declares: false };
  const all =
    named(rule.type).filter((kind) => kind !== "null").length > 2 ? "all of them" : "both";
  return {
    text: `To ${result ? "return" : "keep"} ${all}, ${declared}, or ${one}.`,
    declares: true,
  };
}

/**
 * A join that mixes types (#1272): the written union its elements need at each level (`levels`), `null` and numbers kept
 * (#1310), in the tree's result's collection (`joined`) on the declaration whose start value it is, where `codeAt`
 * proves it (#1268); else the type at the operation, or values of one type where no type holds them.
 */
function mixedJoinFix(
  rule: Extract<DiagnosticRule, { rule: "mixed" }>,
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  const levels = rule.levels ?? null;
  const words = ` Use values of one type in both ${rule.operator === "union()" ? "collections" : "lists"}.`;
  if (levels === null || levels.length === 0) return words;
  // (a type as an element: in parentheses where it is optional or a union outside parentheses, as V30 §13 writes
  // `(integer | string)[]` and `(integer | string) set set`)
  const element = (type: string): string => {
    let depth = 0;
    let union = false;
    for (const char of type)
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      else union ||= char === "|" && depth === 0;
    return type.endsWith("?") || union ? `(${type})` : type;
  };
  const inside = (kind: "list" | "set" | "dict", type: string): string =>
    kind === "set" ? `${element(type)} set` : `${element(type)}[]`;
  let written = typeText(levels.at(-1)!);
  if (written === null) return words;
  for (const kinds of levels.slice(0, -1).toReversed()) {
    const layer = (["list", "set"] as const).find((kind) =>
      kinds.every((each) => each === kind || each === "null"),
    );
    if (layer === undefined) return words;
    written = `${inside(layer, written)}${kinds.includes("null") ? "?" : ""}`;
  }
  // (a declaration writes the tree's result's collection; where it is not known, the type is the diagnosed operation's)
  const outer = rule.joined === undefined ? rule.collection : rule.joined;
  const whole = (kind: "list" | "set" | "dict") => inside(kind, written!);
  const declared =
    outer === null ? null : declaration(rule.root, whole(outer), source, diagnosed, `the ${outer}`);
  const named = outer ?? rule.collection;
  const type = typeAt(whole(named), diagnosed);
  if (declared === null && type === null) return words;
  return ` To allow both, ${declared ?? `declare the ${named} with the type '${type}'`}.`;
}

/**
 * The fixes of an operator on date and time values (`operation-check-support.ts`): a code form in place of the operation
 * (`at`), offered where `codeAt` proves it there: the operands of the kinds its conversions take, and a result the
 * operation's place takes (`expects`); an operand's diagnostic proves nothing of the operation's place. Else the
 * conversion in words.
 */
export function temporalFix(
  rule: Extract<DiagnosticRule, { rule: "operator" }>,
  kinds: readonly ItemTag[],
  source: MessageSource,
  at: SourceSite,
  expects: SiteExpectation,
  diagnosed: Diagnosed,
): string {
  const [left, right] = rule.operands.map((site) => source.text(site));
  if (left === undefined || right === undefined) return "";
  const [a, b] = rule.operand ? [undefined, kinds[0]] : rule.pair;
  const { operator } = rule;
  const moves = operator === "+" || operator === "-";
  const compares = ["<", "<=", ">", ">="].includes(operator);
  const named =
    stablePath(left) &&
    (stablePath(right) || LITERAL_OPERAND.has(expressionKind(right) ?? "identifier"));
  // (the operation with its operands of the kinds the code's conversions take, one per operand)
  // (an operand's diagnostic proves neither the other operand's kinds nor the operation's place: words)
  const operation = (code: string, takes: readonly ItemTag[], gives: readonly ItemTag[]) =>
    rule.operand || a === undefined || b === undefined
      ? null
      : codeAt(
          {
            code,
            takes: [a, b].map((kind, index) => ({
              subject: [kind],
              takes: [takes[index]!],
              held: false,
            })),
            diagnosed,
            reads: "own",
            holds: [at],
            rulesOut: unlike(gives),
            gives,
            elements: [],
            writes: false,
          },
          expects,
        );
  if (moves && a === "absoluteDateTime" && b === "calendarDuration") {
    const code = named
      ? operation(
          `(${left}.toDateTime() ${operator} ${right}).toAbsoluteDateTime()`,
          ["absoluteDateTime", "calendarDuration"],
          ["absoluteDateTime"],
        )
      : null;
    return code === null
      ? " An absolute date and time has no calendar. Convert it with the toDateTime method first."
      : ` An absolute date and time has no calendar. Convert it first, as in '${code}'.`;
  }
  if (moves && a === "date" && b === "duration") {
    const amount = /^(\d+) ?(d|day|days|w|week|weeks)$/.exec(right);
    const unit = amount?.[2]!.startsWith("d") ? "day" : "week";
    const written =
      amount === null ? null : `${amount[1]!} calendar ${unit}${amount[1] === "1" ? "" : "s"}`;
    // (the amount in calendar units in the place of its own, a date's move giving a date or none)
    const code =
      written === null
        ? null
        : operation(
            `${operandText(left)} ${operator} ${written}`,
            ["date", "duration"],
            ["date", "null"],
          );
    return code === null
      ? " A date moves only by calendar units, such as calendar days."
      : ` A date moves only by calendar units. Write '${written!}'.`;
  }
  if (moves && a === "datetime" && b === "duration") {
    const code = named
      ? operation(
          `(${left}.toAbsoluteDateTime() ${operator} ${right}).toDateTime()`,
          ["datetime", "duration"],
          ["datetime"],
        )
      : null;
    return (
      " A date and time has no time zone, so it cannot move by elapsed time. " +
      (code === null
        ? "Convert it with the toAbsoluteDateTime method first, "
        : `Convert it first, as in '${code}', `) +
      "or use calendar units to keep the clock time."
    );
  }
  if (operator === "-" && b === "datetime" && rule.domain.includes("calendarDuration")) {
    const code =
      stablePath(left) && stablePath(right)
        ? operation(
            `toDate(${left}) - toDate(${right})`,
            ["datetime", "datetime"],
            ["calendarDuration"],
          )
        : null;
    return (
      " A date and time has no time zone, so one cannot be subtracted from another. Subtract their dates with " +
      (code === null ? "the toDate function" : `'${code}'`) +
      ", or convert both with the toAbsoluteDateTime method for the elapsed time."
    );
  }
  // (an operand's own time, on either side of any arithmetic, #4455: today's route through a date)
  if (
    (moves && b === "time") ||
    (rule.proved !== undefined && !compares && (a === "time" || b === "time"))
  )
    return " Arithmetic on a time is not available. Combine it with a date first, with the toDateTime function.";
  // (an angle that no row takes on its side, `%`'s, #4455)
  if (rule.proved !== undefined && !compares && (a === "angle" || b === "angle"))
    return ` ${ANGLE_ARITHMETIC_ROUTE}`;
  if (compares && a === "date" && b === "datetime") {
    // (the other operand's date in its place)
    const code = stablePath(right)
      ? operation(
          `${operandText(left)} ${operator} toDate(${right})`,
          ["date", "datetime"],
          ["boolean"],
        )
      : null;
    return code === null
      ? " A date compares only with another date. Compare its date with the toDate function."
      : ` A date compares only with another date. Compare its date, as in 'toDate(${right})'.`;
  }
  if ((compares || operator === "/") && a !== undefined && b !== undefined) {
    const pair = new Set([a, b]);
    if (pair.has("calendarDuration") && pair.has("duration"))
      return ` A calendar day or month has no fixed length. ${compares ? "Compare" : "Divide"} two calendar durations, or two durations.`;
  }
  return "";
}

/**
 * The fix of '+' between a list or a set and a value that is not one (V30 §4). Each code form stands in place of the
 * diagnosed site, the operation or the one operand it names, where `codeAt` proves it there; else the fix in words. A
 * side's type is the operand's own at `site` and the other's place (`domain`), or the operation's `pair`.
 */
function listJoinFix(
  rule: Extract<DiagnosticRule, { rule: "operator" }>,
  kinds: readonly ItemTag[],
  site: SourceSite,
  expects: SiteExpectation,
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  const [leftSite, rightSite] = rule.operands;
  if (rule.operator !== "+" || leftSite === undefined || rightSite === undefined) return "";
  const own = known(kinds);
  const atRight = rule.operand && rightSite.file === site.file && rightSite.start === site.start;
  const sides = !rule.operand
    ? rule.pair.map((kind) => [kind])
    : atRight
      ? [rule.domain, own]
      : [own, rule.domain];
  const [a, b] = sides.every((types) => types.length === 1) ? sides.map(([kind]) => kind) : [];
  if (a === undefined || b === undefined || sides.length !== 2) return "";
  if ((a === "set" || b === "set") && (a === "list" || b === "list" || a === b))
    return " Join sets with the union method, or copy a set into a list with the toList method first.";
  const listLeft = a === "list" && b !== "list";
  if (!listLeft && !(b === "list" && a !== "list" && a !== "string")) return "";
  // (an operand's diagnostic sits on the value beside the list, which the code replaces)
  if (rule.operand && atRight !== listLeft) return "";
  const listSite = listLeft ? leftSite : rightSite;
  const [list, value] = listLeft
    ? [source.text(leftSite), source.text(rightSite)]
    : [source.text(rightSite), source.text(leftSite)];
  const range = (listLeft ? b : a) === "range";
  const holds: Takes = {
    subject: range ? ["integer"] : [listLeft ? b : a],
    takes: rule.elements ?? [],
    held: true,
  };
  // (the value's new code, and the code at the site: the operation with it, or that operand alone)
  const written = (code: string): string | null =>
    stablePath(list) && ownText(value)
      ? codeAt(
          {
            code: rule.operand ? code : listLeft ? `${list} + ${code}` : `${code} + ${list}`,
            takes: [holds],
            diagnosed,
            reads: "own",
            holds: [site],
            rulesOut: rule.operand ? null : unlike(["list"]),
            gives: ["list"],
            elements: rule.elements ?? "unproved",
            writes: false,
          },
          expects,
        )
      : null;
  if (range) {
    const code = written(
      POSTFIX.has(expressionKind(value) ?? "binaryExpression")
        ? `${value}.toList()`
        : `(${value}).toList()`,
    );
    return code === null
      ? " To add the numbers of a range, convert the range with the toList method first."
      : ` Write '${code}' to add the numbers of the range.`;
  }
  const join = written(`[${value}]`);
  // (the list an add changes, read where the add stands: in the place of a `+=`)
  const itself =
    rule.elements === undefined
      ? null
      : codeAt(
          {
            code: list,
            takes: [],
            diagnosed,
            reads: "added",
            holds: [listSite],
            rulesOut: null,
            gives: ["list"],
            elements: rule.elements,
            writes: false,
          },
          expects,
        );
  // (the add in the place of a `+=` alone, which changes the list itself; and only of a value whose own evaluation
  // changes nothing: `+=` reads the list before the value, an add after it)
  const adds = source.target(leftSite) && (fixedLiteral(value) || stablePath(value));
  const add =
    adds && listLeft && stablePath(list) && ownText(value) && itself !== null
      ? codeAt(
          {
            code: `${list}.add(${value})`,
            takes: [holds],
            diagnosed,
            reads: "added",
            holds: [leftSite, rightSite],
            rulesOut: null,
            gives: [],
            elements: [],
            writes: false,
          },
          "statement",
        )
      : null;
  if (!listLeft)
    return join === null
      ? " Put the element in brackets for a new list."
      : ` Write '${join}' for a new list.`;
  return (
    (join === null
      ? " To add one element, put the element in brackets for a new list"
      : ` Write '${join}' for a new list`) +
    (!adds
      ? "."
      : add === null
        ? ", or call the add method on a line of its own."
        : `, or add the element to '${list}' itself with '${add}' on a line of its own.`)
  );
}

/** The join method's fix for a list with an element that cannot be shown as text. */
const UNSHOWN_JOIN_FIX =
  " The join method joins only elements that can be shown as text, so select an element or a property first.";

/** Whether every kind a list's elements can have is known. */
function elementsKnown(elements: readonly ItemTag[]): boolean {
  return elements.length > 0 && elements.every((kind) => kind !== "unknown" && kind !== "empty");
}

/** The join method's fix for a list whose elements are not known, true of each list: `step`, the way to the join. */
function unknownJoinFix(step: string): string {
  return ` If every element can be shown as text, ${step}. Otherwise, select an element or a property first.`;
}

/**
 * The fix of text joined with a list on its right (V30 §4: interpolation or `add`): the list's elements joined into the
 * text, never `${...}` of the list, which shows one random element; and a new list that starts with the text, for a list
 * of texts. Each code form stands in place of its own operand, a stable path or a literal, proved as the operation it
 * gives.
 */
function textListFix(
  rule: Extract<DiagnosticRule, { rule: "operator" }>,
  site: SourceSite,
  expects: SiteExpectation,
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  if (rule.operator !== "+" || rule.pair[0] !== "string" || rule.pair[1] !== "list") return "";
  const [text, list] = rule.operands.map((operand) => source.text(operand));
  if (text === undefined || list === undefined) return "";
  const elements = rule.elements ?? [];
  const operation = (code: string, takes: Takes, gives: "string" | "list"): boolean =>
    codeAt(
      {
        code,
        takes: [takes],
        diagnosed,
        reads: "own",
        holds: [site],
        rulesOut: unlike([gives]),
        gives: [gives],
        elements: gives === "list" ? elements : [],
        writes: false,
      },
      expects,
    ) !== null;
  const joinedList = `${receiverText(list)}.join(", ")`;
  if (!elementsKnown(elements)) return unknownJoinFix("use the list's join method");
  if (!elements.every((kind) => SHOWN_KINDS_ALL.includes(kind))) return UNSHOWN_JOIN_FIX;
  const shown =
    (stablePath(list) || expressionKind(list) === "listLiteral") &&
    operation(
      `${text} + ${joinedList}`,
      { subject: elements, takes: SHOWN_KINDS_ALL, held: false },
      "string",
    );
  const added =
    (stablePath(text) || isLiteral(text)) &&
    elements.every((kind) => kind === "string" || kind === "null") &&
    operation(`[${text}] + ${list}`, { subject: ["string"], takes: elements, held: true }, "list");
  return (
    (shown
      ? ` To put every element in the text, write '${joinedList}' instead of '${list}'.`
      : " To put every element in the text, join the elements with the list's join method first.") +
    (added
      ? ` For a new list that starts with the text, write '[${text}]' instead of '${text}'.`
      : "")
  );
}

/**
 * Why a value is null, where a method gave it that changes what it is called on (V30 §16): `from`, the value stored, else
 * the null value's own `text`. `null` for any other null. Given only where no other diagnostic but those `alone` leaves
 * out touches the call, which may then be refused. Dicts have some of these methods too, which name no list then.
 */
function changedInPlace(
  from: SourceSite | undefined,
  text: string,
  site: SourceSite,
  source: MessageSource,
  diagnosed: Diagnosed,
): string | null {
  if (!diagnosed.alone(from ?? site, null)) return null;
  const code = from === undefined ? text : source.text(from);
  const parsed = ownText(code) ? parsedExpression(code) : null;
  if (parsed?.expression.kind !== "callExpression") return null;
  const { callee } = ungroupedCall(parsed.expression);
  if (callee.kind !== "propertyAccessExpression") return null;
  const name = callee.property.name;
  const method = listMethod(name);
  if (method?.changes === undefined || method.result !== "null") return null;
  const changed = dictMethod(name) === undefined ? `the ${either(method.receivers)}` : "what";
  const line = from === undefined ? "" : ` on ${source.lineFrom(from, site.file)}`;
  return ` '${code}'${line} gives null, as the ${name} method changes ${changed} it is called on.`;
}

/** Which operand types an operation that offends as a whole cannot combine. */
function combined(
  rule: Extract<DiagnosticRule, { rule: "operator" }>,
  kinds: readonly ItemTag[],
): string {
  return `'${rule.operator}' cannot combine ${kinds.map((kind) => described([kind])).join(" and ")}.`;
}

/** The advice for `1...3` (`threeDotsFix`), where a range's end `text`, at `site`, is right after its two dots. */
export function threeDotsAt(text: string, site: SourceSite, source: MessageSource): string | null {
  return source.text({ ...site, start: site.start - 2 }) === `..${text}`
    ? threeDotsFix(text)
    : null;
}

/** The fix, from a space, for a number where `rule` counts whole numbers. */
export function roundFix(
  rule: Extract<DiagnosticRule, { rule: "count" }>,
  text: string,
  site: SourceSite,
  source: MessageSource,
): string {
  const threeDots =
    rule.use === "range" || rule.use === "randomInteger" ? threeDotsAt(text, site, source) : null;
  return threeDots === null ? ROUND_COUNT_FIX : ` ${threeDots}`;
}

/** Today's sentence naming the store that makes the read place a `number` (ADR 0021 rule 1.2), and its other file. */
function widenedNote(
  rule: { readonly widened?: SourceSite; readonly widenedFile?: string },
  text: string,
  source: MessageSource,
): string {
  if (rule.widened === undefined) return "";
  const file = rule.widenedFile === undefined ? "" : ` of ${rule.widenedFile}`;
  return ` '${text}' is a number because line ${source.line(rule.widened)}${file} can store a non-whole number in it.`;
}

/** No object in the list `receiver` has the property that a `sort` names: the properties they have, and the nearest. */
function missingFieldMessage(receiver: string, { name, properties }: SortedField): string {
  const others = properties.filter((property) => property !== name);
  const listed =
    others.length === 0
      ? ""
      : ` ${others.length === 1 ? "Their only property is" : "Their properties are"} ${nameList(others)}.`;
  return `No object in '${receiver}' has a property '${name}'.${listed}${misspelledPropertyHint(name, others)}`;
}

export function errorSentence(
  rule: DiagnosticRule,
  text: string,
  kinds: readonly ItemTag[],
  source: MessageSource,
  site: SourceSite,
  expects: SiteExpectation | undefined,
  diagnosed: Diagnosed,
): string {
  switch (rule.rule) {
    case "run-checked":
      throw new Error("An error of the rule 'run-checked' is the route rule's (`requiredCheck`).");
    case "store":
      // (a handle's property, in the words of the handle's own check: one message for the one rule)
      if (rule.handleStore !== undefined)
        return assignedTypeMessage(
          rule.handleStore.kind,
          rule.handleStore.name,
          described(kinds),
          rule.handleStore.receiver,
        );
      // ADR 0021 rule 1.1: a property that reached the place only through copies, at its first direct read or store
      if (rule.brought !== null)
        return (
          `${storeSubject(rule, source, site)}, but '${source.text(rule.brought)}' on ` +
          `${source.lineFrom(rule.brought, site.file)} brings ${described(kinds)} into that property. Use a separate property for a ` +
          "value of another type."
        );
      return (
        transferMessage(rule, kinds, text, site, source, diagnosed) ??
        `${storeSubject(rule, source, site)}, so it cannot ${elementOf(rule) === null ? "take" : "contain"} ${described(kinds)}.${storeFix(rule, kinds, text, site, source, diagnosed)}`
      );
    case "fallback": {
      // ADR 0021 rule 7.3: a written union of the place the value lands in directly holds both
      const both = typeText([...rule.type, ...kinds]);
      const declared =
        both === null || (rule.type.includes("integer") && kinds.includes("number"))
          ? null
          : declaration(rule.root, both, source, diagnosed, `'${rule.root?.name ?? ""}'`);
      return (
        `The ${rule.fallback ? "fallback" : "default"} '${text}' is ${described(kinds)}, but the value it stands ` +
        `in for is ${described(rule.type)}. Use null or a value of that type instead` +
        (declared === null ? "." : `, or to allow both, ${declared}.`)
      );
    }
    case "member": {
      // (a kind with the method that does not take the call's arguments: its contract's sentence, as the run's)
      if (rule.arguments !== undefined) return rule.arguments;
      // (a handle without the member: the handle's own sentence, which names what it has, as the run's)
      if (rule.handle !== undefined)
        return (
          handleMemberMessage(
            rule.handle,
            rule.member.replace(/^\.|\(\)$/g, ""),
            rule.use === "store" ? "assign" : rule.use,
          ) + handleTestFix(rule, site, source)
        );
      const method = rule.member.endsWith("()") ? rule.member.slice(1, -2) : null;
      if (
        method !== null &&
        kinds.length > 0 &&
        kinds.every((kind) => kind === "regex") &&
        regexOfText(method)
      )
        return regexMemberMessage(method, "method");
      const noun = memberNoun(rule.member);
      if (kinds.length > 0 && kinds.every((kind) => kind === "null")) {
        const changed = changedInPlace(rule.nullFrom, rule.receiver, site, source, diagnosed);
        return (
          `'${rule.receiver}' is null here, so it has no ${noun}.` +
          (changed ?? ` Give '${rule.receiver}' a value first.`)
        );
      }
      if (kinds.includes("unknown"))
        return `'${rule.receiver}' has no ${noun}. Add it to the object first.`;
      return `${capitalized(described(kinds))} has no ${missingMember(rule, kinds)}, so '${text}' cannot be ${setsOwnProperty(rule, kinds) ? "set" : "used"}.${memberFix(rule, kinds, text, site, expects ?? UNPROVED, kinds, diagnosed)}`;
    }
    case "absent": {
      if (rule.speakers !== undefined)
        return undeclaredField(
          rule,
          rule.speakers,
          source.unquotedKey(site, rule.speakers, rule.property),
        );
      // (the properties it has, as the current checker names them: a misspelt name's fix, ADR 0021 rule 1.4)
      const others = rule.properties.filter((name) => name !== rule.property);
      const listed =
        others.length === 0
          ? ""
          : ` ${others.length === 1 ? "Its only property is" : "Its properties are"} ${nameList(others)}.`;
      // (the nearest name, as the current checker suggests it)
      const hint = misspelledPropertyHint(rule.property, others);
      if (rule.store === null)
        return `'${rule.receiver}' has no property '${rule.property}'.${listed || ` Add '${rule.property}' to its object first.`}${hint}`;
      return (
        `This object has no property '${rule.property}', so '${source.text(rule.store)}' on ` +
        `${source.lineFrom(rule.store, site.file)} cannot set '${rule.property}'.${listed}${hint} Add '${rule.property}' to this ` +
        "object."
      );
    }
    case "selection":
      return `'${rule.collection}' is empty here, so it has no element for '${rule.member}'.`;
    case "mixed":
      return mixedSentence(rule, kinds, source, diagnosed);
    case "mixed-choice":
      return mixedChoiceSentence(rule, kinds, source, diagnosed);
    case "operator": {
      const join = joined(rule, text, kinds, [], source);
      if (join !== null)
        return `'+' joins text only with other text, not with ${described(join.other)}. ${joinFix(join, site, !rule.operand, expects ?? UNPROVED, diagnosed, source.inAsk(site))}`;
      if (numberBesideDuration(rule)) return `${combined(rule, kinds)}${unitFix(rule, source)}`;
      const fix =
        textListFix(rule, site, expects ?? UNPROVED, source, diagnosed) +
        temporalFix(rule, kinds, source, site, expects ?? UNPROVED, diagnosed) +
        dateSumFix(rule, kinds) +
        listJoinFix(rule, kinds, site, expects ?? UNPROVED, source, diagnosed) +
        comparisonFix(rule, source, site);
      return rule.operand
        ? `${operandRule(rule, text)}, but '${text}' is ${described(kinds)}.${fix}`
        : `${combined(rule, kinds)}${fix}`;
    }
    case "shown": {
      if (rule.list === "empty") return EMPTY_INTERPOLATED_LIST_MESSAGE;
      if (rule.list !== undefined) return INTERPOLATED_LIST_MESSAGE;
      const kind = known(kinds).length === 1 ? known(kinds)[0] : undefined;
      // (the operand in its own '${…}', #1268)
      return (
        `'\${${text}}' cannot show ${kind === "dict" && !rule.element ? "a dict" : described(kinds)}. ` +
        shownFix(rule, text, kinds, site, diagnosed)
      );
    }
    case "count":
      return (
        `${operandRule(rule, text)}, but '${text}' is ${wholeDescribed(kinds)}.` +
        widenedNote(rule, text, source) +
        (kinds.includes("number")
          ? roundFix(rule, text, site, source)
          : " Use a whole number here.")
      );
    case "boolean":
      return `${operandRule(rule, text)}, but '${text}' is ${described(kinds)}.${conditionFix(rule, text, kinds, site, source, diagnosed)}`;
    case "key":
      return `${operandRule(rule, text)}, but '${text}' is ${described(kinds)}.${keyFix(text, kinds, site, diagnosed)}`;
    case "argument":
      return `${operandRule(rule, text)}, but '${text}' is ${rule.takes === "integer" ? wholeDescribed(kinds) : described(kinds)}.${widenedNote(rule, text, source)}${argumentFixOf(rule, kinds, text)}`;
    case "elements":
      if (rule.field?.lacks === "property") return missingFieldMessage(rule.receiver, rule.field);
      return rule.families.length > 1
        ? `${SORT_ONE_TYPE}, but ${elementsSubject(rule)} holds ${mixedTypes(rule.families)}.`
        : `${operandRule(rule, text)}, but ${elementsSubject(rule)} holds ${plural(kinds)}.${rule.callee === "join" ? ` ${JOIN_FIX}` : ""}`;
    case "json": {
      // (the runtime's own sentence: one message for the compile-time and the runtime check, V30 §13)
      const kind = known(kinds)[0];
      if (kind === undefined) return `toJson(...) cannot write '${text}'. ${WRITABLE_JSON_FIX}`;
      const holder =
        rule.holder === null || rule.holder === "empty" || rule.holder === "unknown"
          ? null
          : rule.holder;
      return rule.nested ? unwritableJsonMessage(kind, holder) : unwritableJsonMessage(kind);
    }
    case "choice": {
      if (rule.part === "only" && source.ask(site)?.took != null)
        return (
          `${operandRule(rule, text)}, but '${text}' is ${described(kinds)}.` + groupedAsk(rule.ask)
        );
      if (kinds.includes("unknown"))
        return `${operandRule(rule, text)}, but the type of '${text}' is known only when the script runs.${choiceFix(rule, kinds, text)}`;
      return `${operandRule(rule, text)}, but ${choiceSubject(rule, text)} is ${described(kinds)}.${choiceFix(rule, kinds, text)}`;
    }
    // (today's checker's sentences: `shown-text-rules.ts` for a name or title, the rule and the value otherwise)
    case "speakerField": {
      // (as today's: a field that takes some kinds names every kind of the value, a text field the first it cannot show)
      if (rule.takes === "text list" && rule.list)
        return `${operandRule(rule, text)}, but its elements are ${plural(kinds)}.`;
      // (V30 §37, #4299: storing `null` into `alias` is a compile error whose fix is `""`)
      if (rule.takes !== "text")
        return `${operandRule(rule, text)}, but this is ${described(kinds)}.${rule.field === "alias" && kinds.includes("null") ? ' Use text, or "" for no alias.' : ""}`;
      const kind = known(kinds)[0];
      const value = kind === undefined ? "a value" : VALUE_KINDS[kind].description;
      const field = `the speaker's ${rule.field}`;
      return rule.list ? listInTextMessage(field) : unshownInTextMessage(field, value);
    }
    case "iterable": {
      const changed = kinds.every((kind) => kind === "null")
        ? changedInPlace(rule.nullFrom, text, site, source, diagnosed)
        : null;
      return (
        `${operandRule(rule, text)}, but '${text}' is ${described(kinds)}.${iterableFix(rule, kinds, site, source)}` +
        (changed ?? "")
      );
    }
  }
}

/**
 * What text is joined with: the other operand's kinds and code, and the text's own code where the operation is known to
 * offend with these two kinds.
 */
interface TextJoin {
  readonly other: readonly Known[];
  readonly operand: string | null;
  readonly text: string | null;
}

/**
 * A `+` of text and a value of another kind that `${...}` shows, where none of the operand's kinds fits (`fits`): the kinds
 * the text is joined with, else `null`. An operand that is text where its place takes another kind (`domain`) is joined
 * with that kind; an operand of another kind where its place takes text, with its own; the operation, with the kind of
 * its operand (`pair`) that is not text.
 */
export function joined(
  rule: Extract<DiagnosticRule, { rule: "operator" }>,
  text: string,
  kinds: readonly ItemTag[],
  fits: readonly ItemTag[],
  source: MessageSource,
): TextJoin | null {
  if (rule.operator !== "+" || fits.length > 0 || rule.operands.length !== 2) return null;
  const texts = rule.operands.map((site) => source.text(site));
  // the combination the operation offends in, one kind per operand: the operand that is not text
  if (rule.pair.length === 2 && rule.pair.includes("string")) {
    const index = rule.pair.findIndex((kind) => kind !== "string");
    const kind = rule.pair[index];
    return index < 0 || kind === undefined || !TEXT_JOIN_KINDS.has(kind) || kind === "null"
      ? null
      : {
          other: known([kind]),
          operand: texts[index] ?? null,
          text: texts[rule.pair.indexOf("string")] ?? null,
        };
  }
  const own = known(kinds);
  if (!rule.operand) return null;
  // (an operand whose combination is unknown: text where its place takes another kind, or the other way round)
  const other = own.includes("string")
    ? named(rule.domain).filter((kind) => kind !== "string")
    : rule.domain.includes("string")
      ? own
      : [];
  if (other.length === 0 || other.some((kind) => !TEXT_JOIN_KINDS.has(kind) || kind === "null"))
    return null;
  return {
    other,
    operand: own.includes("string") ? (texts.find((found) => found !== text) ?? null) : text,
    text: null,
  };
}

/**
 * The text-join fix (#1195): the operand that is not text, in `${...}` as the source writes it, where `codeAt` proves
 * the text it gives in place of the diagnosed site `at` (the operation, `whole`, or the operand an operand's diagnostic
 * sits on): a value of a kind `${...}` shows, and text (for `whole`, which the failed operation never gave), one the
 * place takes (`expects`); else the sentence alone. The chain around it is kept: rebuilding it can change what it says.
 */
export function joinFix(
  join: TextJoin,
  at: SourceSite,
  whole: boolean,
  expects: SiteExpectation,
  diagnosed: Diagnosed,
  place: AskPlace | null,
): string {
  const code =
    join.operand === null
      ? null
      : codeAt(
          {
            code: `"\${${join.operand}}"`,
            takes: [{ subject: join.other, takes: SHOWN_KINDS_ALL, held: false }],
            diagnosed,
            reads: "own",
            holds: [at],
            rulesOut: whole ? unlike(["string"]) : null,
            gives: ["string"],
            elements: [],
            writes: false,
          },
          expects,
        );
  const sum = !join.other.every((kind) => kind === "integer" || kind === "number")
    ? ""
    : addedNumber(join.text, place);
  const shown = code === null ? "" : ` as '\${${join.operand!}}'`;
  if (sum === "") return `Put the value in the text${shown} instead.`;
  return place === "taken" && code === null
    ? `${sum} To join text, put the value in the text, as in 'askText "Round \${turn}"'.`
    : `${sum} To join text, put the value in the text${shown} instead.`;
}

/** The kinds other than text that `${...}` shows as text, not in a notation (as a script reference or a regex is). */
const TEXT_JOIN_KINDS: ReadonlySet<ItemTag> = new Set([
  "integer",
  "number",
  "boolean",
  "null",
  "duration",
  "calendarDuration",
  "angle",
  "date",
  "time",
  "datetime",
  "absoluteDateTime",
]);

/** The literals an example may write beside a named value as the source writes them. */
const LITERAL_OPERAND: ReadonlySet<Expression["kind"]> = new Set([
  "numberLiteral",
  "durationLiteral",
  "unitExpression",
  "angleExpression",
  "booleanLiteral",
]);

/**
 * The way through a value of one type that a `for` loop does not go through: a range's numbers for a number, a text's
 * parts, and a list's positions for a loop with two variables.
 */
function iterableFix(
  rule: Extract<DiagnosticRule, { rule: "iterable" }>,
  kinds: readonly ItemTag[],
  at: SourceSite,
  source: MessageSource,
): string {
  const types = named(kinds);
  const kind = types.length === 1 ? types[0] : undefined;
  if (rule.entries)
    return kind === "list"
      ? " To go through a list with its positions, write a range, as in 'for i in 0..names.length', and read each element as 'names[i]'. Keep the list unchanged during the loop."
      : kind === "set"
        ? " A set has no positions, so go through a set with one variable, as in 'for name in names'."
        : kind === "range"
          ? " Go through a range with one variable, as in 'for i in 1..5'."
          : "";
  if (kind === "integer" || kind === "number")
    return " To count, write a range of whole numbers: '1..=5' counts from 1 to 5, and '0..5' from 0 to 4.";
  if (kind !== "string") return "";
  const text = source.text(at);
  const split =
    source.ask(at) !== null
      ? '(askText "Names?").split'
      : expressionKind(text) === "interactionExpression" || receiverText(text) === text
        ? "names.split"
        : "(first + last).split";
  return ` To go through a text, split it: '${split}("")' gives its characters, and '${split}(",")' the parts between commas.`;
}

/**
 * A TSV029 fix of one known kind: a value no button returns is picked from the answer (the buttons return text or
 * numbers, `choiceValueFix`), a range option is copied into a list. An only option has its own (`onlyOptionFix`).
 */
export function choiceFix(
  rule: Extract<DiagnosticRule, { rule: "choice" }>,
  kinds: readonly ItemTag[],
  text: string,
): string {
  if (rule.part === "only") return onlyOptionFix(rule, kinds, text);
  if (rule.part === "labelled") return ` ${LABELLED_DICT_FIX}`;
  const kind = known(kinds).length === 1 ? known(kinds)[0] : undefined;
  if (kind === undefined) return "";
  if (rule.part === "value") return ` ${choiceValueFix(kind)}`;
  return rule.part === "option" && kind === "range" ? ` ${listCopyFix(text)}` : "";
}

/**
 * The fix of a choice ask that took the condition written after it (V30 §20): the ask in parentheses. An example, not
 * the maker's own code: `askChoice`'s question in a variable needs `message:`, and its answer is `true` or `false`.
 */
const groupedAsk = (ask: ChoiceAsk = "choice"): string =>
  " An ask without parentheses takes the rest of the expression. Put the ask in parentheses, as in " +
  (ask === "choice"
    ? `'(${ASK_NAMES.choice} message: "Ready?") == true'.`
    : `'(${ASK_NAMES.choices} "Rope", "Cane").length == 0'.`);

/**
 * What a maker does about an only option that is not surely a list, set or dict (V30 §20): a question, a pause, two
 * buttons, a test, or a list.
 */
function onlyOptionFix(
  { asked, elements, ask = "choice" }: Extract<DiagnosticRule, { rule: "choice" }>,
  kinds: readonly ItemTag[],
  text: string,
): string {
  const command = ASK_NAMES[ask];
  const listed = elements === undefined ? null : typeText(elements);
  const tests = [
    ...(kinds.includes("list")
      ? [
          listed === null
            ? "A list gives the buttons: test for a list of the type its elements have."
            : `A list gives the buttons, as in 'if choices is ${collectionText("list", listed)} { let picked = ${command} choices }'.`,
        ]
      : []),
    ...(kinds.includes("set")
      ? [`A set gives the buttons, as in 'if choices is set { let picked = ${command} choices }'.`]
      : []),
    ...(kinds.includes("dict")
      ? [
          `A dict gives the buttons, as in 'if choices is dict { let picked = ${command} choices }'.`,
        ]
      : []),
  ];
  // (without buttons `askChoice` asks yes or no, and `askChoices` is no ask)
  const mayAsk = ask === "choice" && asked !== true;
  if (tests.length > 0)
    return (
      ` Check its type first. ${tests.join(" ")}` +
      (!mayAsk || !(kinds.includes("string") || kinds.includes("unknown"))
        ? ""
        : ` Text is the question, as in 'if choices is string { let answer = ${command} message: choices }'.`)
    );
  if (kinds.includes("unknown"))
    return (
      (mayAsk ? ` If it is the question, write '${command} message: ${text}'.` : "") +
      ` If it gives the buttons, write their type where you get them, as in 'let choices: string[] = ["Stay", "Go"]', and then '${command} choices'.`
    );
  if (ask === "choices")
    return (
      ` For one button, write it in a list, as in '${command} ["Rope"]'.` +
      (asked || !kinds.includes("string")
        ? ""
        : ` If it is the question, write it after the buttons, as in '${command} "Rope", "Cane", message: "Which toys?"'.`)
    );
  return asked
    ? ` Remove it to show Yes and No, or give both buttons a text, as in 'true: "Sure!", false: "No, thanks"'.`
    : ` To ask a yes or no question, write it after 'message:', as in '${command} message: "Ready?"'. For one button to go on, use showButton.`;
}

/**
 * V30 §13: a union that holds a whole collection beside a type that is neither `null`, a scalar type nor a whole
 * collection, with V30's suggestion where it has one.
 */
export function writtenTypeMessage(
  error: WrittenTypeError,
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  // (the suggestion is a type at the type's position,
  // docs/specifications/type-inference-accepted-record/contract.md#r4-171)
  const suggestion = error.suggestion === null ? null : typeAt(error.suggestion, diagnosed);
  return (
    `A union can hold a whole list, set, or dict only beside null, a scalar type, or another whole list, set, or dict, but '${source.text(error.union)}' holds another type. ` +
    (suggestion === null
      ? "Write the union inside the collection instead."
      : `Write '${suggestion}' instead.`)
  );
}

/**
 * A call's error where its own arguments make a store in `fn` one of another type (V30 §11): the place holds `decided`
 * from `decidedFrom` (`decidedAt`); the store (`storedAt`) gives `stored` from `storedFrom`, else a literal. A whole
 * number is named a number (another call can widen it, V30 §12), a list by its element and depth, and a `part` store as
 * one into its parts.
 */
export function perCallStoreError(error: {
  readonly place: string;
  readonly fn: string;
  readonly decided: ItemTag;
  readonly decidedDepth?: number;
  readonly decidedFrom: string;
  readonly decidedAt: string;
  readonly part?: boolean;
  readonly stored: ItemTag;
  readonly storedDepth?: number;
  readonly storedFrom: string | null;
  readonly storedAt: string;
  readonly callLine: number;
}): string {
  const kind = (tag: ItemTag, depth = 0): string => {
    const scalar: ItemTag = tag === "integer" ? "number" : tag;
    return depth === 0
      ? described([scalar])
      : `a list of ${"lists of ".repeat(depth - 1)}${plural([scalar])}`;
  };
  const { place, fn, decidedFrom, storedFrom } = error;
  const decided = kind(error.decided, error.decidedDepth);
  const stored = kind(error.stored, error.storedDepth);
  const part = error.part === true;
  return (
    `In the call on line ${error.callLine}, '${place}' holds ${decided} from '${decidedFrom}' ` +
    `(${error.decidedAt}), so ${part ? "its parts" : "it"} cannot take ${stored}` +
    `${storedFrom === null ? "" : ` from '${storedFrom}'`} on ${error.storedAt}. ` +
    (storedFrom === null
      ? `Pass values that make '${decidedFrom}' ${part ? kind(error.stored, (error.storedDepth ?? 0) + 1) : stored} in '${fn}'`
      : part
        ? `Pass values that give '${storedFrom}' the type of the parts of '${decidedFrom}' in '${fn}'`
        : `Pass values that give '${decidedFrom}' and '${storedFrom}' one type in '${fn}'`) +
    `, or declare '${place}' with ${part ? "a list of a union type" : "a union type"} that allows both.`
  );
}

/**
 * The error of a call that stores into a shared place through a parameter without a written type a value of another
 * family than the earlier call that decides it (#7509, ADR 0021 rules 1.1 and 1.5; r4-466 blames the later call):
 * `part`, a store into one cell `[p]` or another part of the place; each line with its file's path where that is not
 * the call's.
 */
export function sharedStoreError(error: {
  readonly place: string;
  readonly part: "cell" | "part" | null;
  readonly stored: ItemTag;
  readonly storedAt: { readonly line: number; readonly path: string | null };
  readonly decided: ItemTag;
  readonly decidedAt: { readonly line: number; readonly path: string | null };
}): string {
  const at = ({ line, path }: { readonly line: number; readonly path: string | null }): string =>
    `line ${line}${path === null ? "" : ` of ${path}`}`;
  const { place, part } = error;
  const decided =
    part === null
      ? `'${place}' ${described([error.decided])}`
      : `its parts ${plural([error.decided])}`;
  return (
    `This call stores ${described([error.stored])} in ${part === null ? "" : "a part of "}'${place}' on ` +
    `${at(error.storedAt)}, but the call on ${at(error.decidedAt)} gives ${decided} first. Pass values of one type` +
    (part === "part"
      ? "."
      : `, or declare '${place}' with ${part === "cell" ? "a list of a union type" : "a union type"} that allows both.`)
  );
}
