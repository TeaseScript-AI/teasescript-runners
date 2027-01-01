import type { TypeAnnotation } from "../../../ast.js";
import { expressionChildren, unwrap } from "../../../expression-children.js";
import { parse } from "../../../parser.js";
import { oneType } from "../written.js";
import { testedTypeOutside } from "../slice-syntax.js";
import type { SourceSite } from "../../graph.js";
import { WRITABLE_JSON_FIX } from "../../../conversions.js";
import { dictMethod } from "../../../dict-operations.js";
import { handleMemberMessage } from "../../../handle-members.js";
import { ASK_NAMES } from "../../../language-facts.js";
import { listMethod } from "../../../list-methods.js";
import { JOIN_FIX } from "../../../shown-text-rules.js";
import {
  alternatives,
  misspelledPropertyHint,
  nameList,
  speakerStartValue,
  UNQUOTED_STORAGE_KEY_FIX,
} from "../../../object-properties.js";
import { PERSON_FIELDS, PLAYER, SPEAKER_FIELD_DOMAINS } from "../../../speaker-terms.js";
import { isTemporalKind } from "../../../temporal-builtins.js";
import { hasIdentity, VALUE_KIND_NAMES, VALUE_KINDS } from "../../../values/value-kinds.js";
import { EMPTY_DEFAULT, originOf } from "../consumers/reports/origins.js";
import { REFERENCE } from "../contract.js";
import type { ContextWord, ItemTag } from "../items.js";
import type {
  ContextDetail,
  DiagnosticRule,
  NullWarned,
  SiteExpectation,
  SortedField,
  StoreStep,
} from "../result.js";
import { changingMethod, type Landing, type LandingStep, type MessageSource } from "./site.js";
import {
  argumentFixOf,
  capitalized,
  choiceSubject,
  collectionText,
  described,
  isLiteral,
  namesSpeaker,
  valueAgain,
  WHEN_REACHED,
  known,
  memberNoun,
  elementsSubject,
  missingMember,
  mixedTypes,
  operandRule,
  operandText,
  ownText,
  parsedExpression,
  pathPhrase,
  plural,
  setsProperty,
  SORT_ONE_TYPE,
  stablePath,
  typeText,
  variable,
} from "./words.js";
import { codeAt, type Diagnosed, unlike, UNPROVED } from "./code-forms.js";
import { defaultsToNull, readByType } from "./name-uses.js";
import {
  declaration,
  stepsBelow,
  handleDomain,
  storeFix,
  type StoreRule,
  storeSubject,
  textOf,
  typeAt,
} from "./stores.js";
import {
  choiceFix,
  conditionFix,
  joined,
  joinFix,
  keyFix,
  memberFix,
  mixedChoiceFix,
  roundFix,
  temporalFix,
} from "./errors.js";

// A warning's first sentence and its fix.

/** The consequence of a warning's check failing, after the warning's first sentence. */
export const STOPS = "the Tease stops with an error at this line.";

/**
 * The warning of a store into a shared place whose value calls bring from outside data through a parameter without a
 * written type (#7509, ADR 0021 rule 1.5: the check at the store, one warning there that lists the calls): `kinds`, what
 * the check admits; `part`, a store into one cell `[p]` or another part of the place; `calls`, the outside calls' lines,
 * and where `known`, those that bring a known value of another type, if they reach the store.
 */
export function storeCheckWarning(
  place: string,
  part: "cell" | "part" | null,
  value: string,
  kinds: readonly ItemTag[],
  calls: readonly CallLine[],
  known: boolean,
): string {
  const holds =
    part === null
      ? `'${place}' holds ${described(kinds)}`
      : part === "cell"
        ? `'${place}' holds a list of ${plural(kinds)}`
        : `the parts of '${place}' hold ${plural(kinds)}`;
  return (
    `${holds}, but '${value}' ${known ? "may get a value of another type" : "gets a value the compiler cannot know"} from ` +
    `${callsFrom(calls, false)}. If it is of another type, ${STOPS} Give '${value}' a written type to let the compiler ` +
    `check it now.`
  );
}

/** An existing warning at a store this check now names the outside calls of (#7509). */
export function withOutsideCalls(message: string, calls: readonly CallLine[]): string {
  return `${message} Outside data comes from ${callsFrom(calls, false)}.`;
}

/**
 * The warning of a store `old = fresh` into a parameter without a written type whose check `old`'s value chooses (V30
 * §11: one warning at the body's site that lists the calls): `kinds`, the families `old`'s values give, from the
 * `calls`, and from a default where `defaulted`.
 */
export function chosenCheckWarning(
  place: string,
  value: string,
  kinds: readonly ItemTag[],
  calls: readonly CallLine[],
  defaulted: boolean,
): string {
  return (
    `'${place}' has the type each call gives it, ${described(kinds)} from ${callsFrom(calls, defaulted)}, but '${value}' may hold ` +
    `another type here. If it does, ${STOPS} Test the type of '${value}' with 'is' before this line.`
  );
}

/**
 * The warning of such a store in the branch of `fresh is T` (#7414): some call brings `fresh` a value the compiler
 * cannot know, or, `known`, one of another type unless the function is left before the store, and `T`, `test`, lets
 * through a type one of `kinds` does not take.
 */
export function testedStoreWarning(
  place: string,
  value: string,
  test: string,
  kinds: readonly ItemTag[],
  calls: readonly CallLine[],
  defaulted: boolean,
  known: boolean,
): string {
  return (
    `'${place}' has the type each call gives it, ${described(kinds)} from ${callsFrom(calls, defaulted)}, but ` +
    `'${value}' may get a value ${known ? "of another type" : "the compiler cannot know"}, and 'is ${test}' lets through a type '${place}' may not ` +
    `take. If it does, ${STOPS} Give '${place}' the type '${value}' is tested for in each call, or declare ` +
    `'${place}' with a union type that allows both.`
  );
}

/** A call's line, with its file's path where the call is in another file than the warning (`null` in the same). */
export interface CallLine {
  readonly line: number;
  readonly path: string | null;
}

/** The distinct `calls`, in their order, each named by its line and another file's path, and a default where `defaulted`. */
function callsFrom(calls: readonly CallLine[], defaulted: boolean): string {
  const named = calls.map(({ line, path }) =>
    path === null ? `line ${line}` : `line ${line} of ${path}`,
  );
  const listed =
    calls.length === 1
      ? named[0]!
      : calls.every(({ path }) => path === null)
        ? `the calls on lines ${calls
            .slice(0, -1)
            .map(({ line }) => line)
            .join(", ")} and ${calls.at(-1)!.line}`
        : `the calls on ${named.slice(0, -1).join(", ")} and ${named.at(-1)!}`;
  return defaulted ? `${listed} and from a default` : listed;
}

/**
 * The whole message of a possible `null` that only warns: what may be `null`, what the place needs, and what a `null`
 * used there does. It names no edit, no moment and no cause, as the checker proves none
 * (docs/specifications/type-inference-accepted-record/contract.md#r4-567).
 */
export function warnedNullMessage(text: string, warned: NullWarned): string {
  const [needs, uses] =
    warned === "key"
      ? ["A load needs text (string) for its key.", "load with null as the key"]
      : ["A range needs a number at each end.", "make the range with null"];
  return `'${text}' may be null here. ${needs} If the Tease tries to ${uses}, it stops with an error.`;
}

/** What a warning adds for a property a `sort` names that no known object has: those there are, and the nearest. */
function knownProperties(field: SortedField | undefined): string {
  if (field === undefined || field.properties.length === 0) return "";
  const { name, properties } = field;
  const listed = ` Known properties include ${nameList(properties)}.`;
  return properties.includes(name) ? "" : `${listed}${misspelledPropertyHint(name, properties)}`;
}

export function warningSentence(
  rule: DiagnosticRule,
  text: string,
  kinds: readonly ItemTag[],
  source: MessageSource,
  site: SourceSite,
  context: ContextWord,
  detail: ContextDetail,
): string {
  const may = `may be ${described(kinds)} here. If it is, ${STOPS}`;
  switch (rule.rule) {
    case "store":
      return `${storeSubject(rule, source, site, context === "later")}, but '${text}' ${may}`;
    case "fallback":
      return (
        `The ${rule.fallback ? "fallback" : "default"} '${text}' stands in for ${described(rule.type)}, but ` +
        `${valueAgain(text)} ${may}`
      );
    case "member": {
      const noun = memberNoun(rule.member);
      if (kinds.includes("null")) return `'${rule.receiver}' may be null here. If it is, ${STOPS}`;
      if (rule.arguments !== undefined)
        return `'${rule.receiver}' may be ${described(kinds)} here. If it is, ${STOPS} ${rule.arguments}`;
      // (a call on a handle without the method: its own sentence names its methods, as the error does)
      if (rule.handle !== undefined && kinds.every((kind) => kind === rule.handle))
        return (
          `'${rule.receiver}' may be ${described(kinds)} here. If it is, ${STOPS} ` +
          handleMemberMessage(rule.handle, rule.member.replace(/^\.|\(\)$/g, ""), "call")
        );
      if (kinds.length > 0 && kinds.every((kind) => kind !== "unknown" && !REFERENCE.has(kind)))
        return `'${rule.receiver}' may be ${described(kinds)} here, which has no ${missingMember(rule, kinds)}. If it is, ${STOPS}`;
      if (rule.lacking !== undefined)
        return `'${rule.receiver}' may be ${alternatives(rule.lacking)} here, which has no ${noun}. If it is, ${STOPS}`;
      if (context === "missing")
        return `'${rule.receiver}' may hold an object without ${noun} here. If it does, ${STOPS}`;
      if (rule.tested)
        return `'${rule.receiver}' may be of a type that never has ${noun} here. If it is, ${STOPS}`;
      // (only a property is set by a store: a method is called, an element stored at its index)
      const settable = setsProperty(rule);
      // a store into a speaker sets a built-in field; it adds a property to `player` alone (V30 §37)
      const holder = detail.receiver?.kinds ?? kinds;
      const taken =
        rule.receiver === PLAYER || SPEAKER_FIELD_DOMAINS.has(rule.member.replace(/^\./, ""));
      if (settable && (kinds.includes("speaker") || holder.includes("speaker"))) {
        if (!taken)
          return `'${rule.receiver}' may not have ${noun} here. If it does not, ${STOPS} Only 'player' takes a new property.`;
        return holder.every((kind) => kind === "speaker")
          ? `'${rule.receiver}' may not have ${noun} here. A speaker takes the property when the script runs.`
          : `'${rule.receiver}' may not have ${noun} here. If it is an object without '${rule.member.slice(1)}', ` +
              `${STOPS} A speaker takes the property.`;
      }
      return `'${rule.receiver}' may not have ${noun}${settable ? " that can be set" : ""} here. If it does not, ${STOPS}`;
    }
    case "selection":
      return `'${rule.collection}' may be empty here. If it is, ${STOPS}`;
    case "run-checked":
      return `'${text}' ${may}`;
    case "operator":
      return rule.operand
        ? `${operandRule(rule, text)}, but '${text}' ${may}`
        : `'${rule.operator}' may not take the values in '${text}' here. If it does not, ${STOPS}`;
    case "json":
      return `'${text}' may ${rule.nested ? "hold" : "be"} ${described(kinds)} here, which toJson(...) cannot write. If it ${rule.nested ? "does" : "is"}, ${STOPS}`;
    case "choice":
      return `${operandRule(rule, text)}, but ${choiceSubject(rule, text)} ${may}`;
    case "speakerField":
      // (a name list judged by its elements, `list`)
      return rule.takes === "text list" && rule.list
        ? `${operandRule(rule, text)}, but '${text}' may hold an element that is not text (string) here. If it does, ${STOPS}`
        : `${operandRule(rule, text)}, but '${text}' ${may}`;
    case "elements":
      if (rule.field?.lacks === "property")
        return `An object in '${rule.receiver}' may have no property '${rule.field.name}' here. If it has none, ${STOPS}${knownProperties(rule.field)}`;
      return rule.families.length > 1
        ? `${SORT_ONE_TYPE}, but ${elementsSubject(rule)} may hold ${mixedTypes(rule.families)} here. If it does, ${STOPS}`
        : `${operandRule(rule, text)}, but ${elementsSubject(rule)} may hold ${known(kinds).length > 0 ? plural(kinds) : "values of another type"} here. If it does, ${STOPS}${knownProperties(rule.field)}`;
    case "absent":
    case "mixed":
      throw new Error(`The rule '${rule.rule}' gives errors only.`);
    case "mixed-choice":
      return (
        `A dict's button returns its key, which is ${described(kinds)}, but the other buttons of this ` +
        `${ASK_NAMES[rule.ask]} return ${described(rule.besideKey ?? [])} and ${rule.into} holds one type. ` +
        `If the dict has an entry and the player chooses its button, ${STOPS}`
      );
    case "count":
    case "boolean":
    case "key":
    case "argument":
    case "iterable":
      return `${operandRule(rule, text)}, but '${text}' ${may}`;
    case "shown":
      return `${operandRule(rule, text)}, but ${valueAgain(text)} ${may}`;
  }
}

/**
 * The fallback a null check names beside it: code to write, a fallback of the value's type in words, one that leaves a
 * range a number to draw (`drawn`), in words, or none. `bound`: in words at a range's bound, with its parentheses.
 */
type Fallback = { readonly code: string } | "words" | "bound" | "drawn" | null;

/**
 * The fallback a null check names beside it (ADR 0021 rule 1.9, owner decisions on #850 and #1268), of the value's
 * types that fit its use (`fits`), so that `otherwise` takes it (V30 §18) and the use too, else of the types the use
 * takes: `0` for numbers, `""` for text, `false` for true or false. Where none can be written, as for a list, set, dict
 * or object, or where the value has another type the use does not take (`besides`, a union) or another problem in its
 * text (not `alone`), the words say to give one of the same type; none for a handle, which has no value to write.
 */
function fallbackValue(
  kinds: readonly ItemTag[],
  besides: readonly ItemTag[],
  alone: boolean,
): Fallback {
  const found = known(kinds).filter((kind) => kind !== "null");
  if (found.some((kind) => hasIdentity(kind))) return null;
  // (a fallback for null alone leaves the use invalid beside another type the use does not take, as in a union, or
  // beside another problem of the value there, another diagnostic in its text)
  if (besides.length > 0 || !alone) return "words";
  const every = (...names: ItemTag[]): boolean =>
    found.length > 0 && found.every((kind) => names.includes(kind));
  return every("integer", "number")
    ? { code: "0" }
    : every("string")
      ? { code: '""' }
      : every("boolean")
        ? { code: "false" }
        : "words";
}

/** A test a check makes of a value: as code of the value (`n != null`, `n is integer`), and in words (`is not null`). */
interface Test {
  readonly code: (value: string) => string;
  readonly words: string;
  /** Whether the test rules out a value of the type (`MessageSource.alone`). */
  readonly rulesOut: (kind: ItemTag) => boolean;
}

const NOT_NULL: Test = {
  code: (value) => `${value} != null`,
  words: "is not null",
  rulesOut: (kind) => kind === "null",
};

/** A length check, which rules out an empty collection. */
const NOT_EMPTY: Test = {
  code: (value) => `${value}.length > 0`,
  words: "is not empty",
  rulesOut: (kind) => kind === "empty",
};

/** The type test of `kinds` (ADR 0021 rule 3.5), where a written type names them; else `null`. */
function typeTest(kinds: readonly ItemTag[]): Test | null {
  const type = typeText(kinds);
  return type === null
    ? null
    : {
        code: (value) => `${value} is ${type}`,
        words: `is ${described(kinds)}`,
        rulesOut: (kind) => !kinds.includes(kind),
      };
}

/** The use a check makes safe: the diagnostic's site and facts, and the source that finds the statement around it. */
interface Use {
  readonly source: MessageSource;
  readonly site: SourceSite;
  readonly diagnosed: Diagnosed;
}

/**
 * The statement a check holds (#1268): the statement of the use at `site` (`MessageSource.statement`),
 * with the subject's read in it (`read`), and its text as the check holds it: with the kept variable's `name` in the
 * place of `subject` where the fix keeps the subject in a new variable first and the statement reads it once (another
 * read would stay unchecked); else `null`.
 */
function guarded(
  source: MessageSource,
  site: SourceSite,
  subject: string,
  kept: boolean,
  name: string,
): { readonly statement: SourceSite; readonly read: SourceSite; readonly text: string } | null {
  // (the subject the use reads: its first text inside the use's own, a receiver's or a collection's to the left)
  const at = source.text(site).indexOf(subject);
  if (at === -1) return null;
  const read = { file: site.file, start: site.start + at, end: site.start + at + subject.length };
  const statement = source.statement(site, read);
  if (statement === null) return null;
  const text = source.text(statement);
  if (!kept) return { statement, read, text };
  // (the place a store changes, a compound assignment's target among them, is no value a kept one may replace)
  if (source.target(read)) return null;
  // (its only text in the statement)
  const from = read.start - statement.start;
  return text.indexOf(subject) !== from || text.includes(subject, from + 1)
    ? null
    : {
        statement,
        read,
        text: `${text.slice(0, from)}${name}${text.slice(from + subject.length)}`,
      };
}

/**
 * The check `test` of `subject` around the use's statement (`guarded`), and where `kept` the subject's `let` before it,
 * which moves its read first of all the statement evaluates (`checkBeforeCoversUse`): each where `codeAt` proves it in a
 * statement's place and the route's screen takes the test (`screenTakes`); else `null`, and the fix names the check in
 * words.
 */
function guardForms(
  use: Use,
  subject: string,
  kept: boolean,
  test: Test,
): { readonly check: string; readonly keep: string | null } | null {
  if (!ownText(subject)) return null;
  // (the kept variable's name, free in the whole project: `value`, else the first free `value2`, `value3`, … #1274;
  // asked only where the fix keeps a value, as its survey is charged, #1715)
  const name = kept ? use.source.freeName("value") : "";
  const held = guarded(use.source, use.site, subject, kept, name);
  if (held === null || (kept && namesSpeaker(subject))) return null;
  const form = (code: string, holds: SourceSite): string | null =>
    codeAt(
      {
        code,
        takes: [],
        diagnosed: use.diagnosed,
        reads: "own",
        holds: [holds],
        rulesOut: test.rulesOut,
        gives: [],
        elements: [],
        writes: false,
      },
      "statement",
    );
  const check = form(`if ${test.code(kept ? name : subject)} { ${held.text} }`, held.statement);
  // (the kept value's `let` only where a fact proves it (`keeps`): a plain one, or declared with a mixed answer's union,
  // which alone keeps it, V30 §19, #1352; else in words)
  const { keeps: types } = use.diagnosed;
  const keeps = types === "unproved" ? null : types === undefined ? "" : typeText(types);
  const keep =
    kept && keeps !== null
      ? form(`let ${name}${keeps === "" ? "" : `: ${keeps}`} = ${subject}`, held.read)
      : null;
  // (the screen last, so a fix in words charges the work a fix in code does: a budget's answer stays, #6918)
  return check === null || (kept && keep === null) || !screenTakes(test.code("value"))
    ? null
    : { check, keep };
}

/**
 * Whether the route's screen takes a test's code as an `if`'s condition: each type test's written type in it, as the
 * screen takes one there (`testedTypeOutside`, #6918); code that does not parse as a condition is not taken.
 */
function screenTakes(code: string): boolean {
  const parsed = parse(`if ${code} {\n}\nexit\n`);
  const statement = parsed.program.statements[0];
  if (parsed.diagnostics.length > 0 || statement?.kind !== "ifStatement") return false;
  const pending = [statement.condition];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.kind === "typeTestExpression" && testedTypeOutside(next.type) !== null) return false;
    pending.push(...expressionChildren(next));
  }
  return true;
}

/** A fallback `checkFix` names: its value, and what the subject's place, `at`, takes of the code that writes it. */
interface NamedFallback {
  readonly value: Exclude<Fallback, null>;
  readonly site: SiteExpectation;
  readonly at: SourceSite;
  readonly diagnosed: Diagnosed;
}

/**
 * How a check in words of `subject`, no variable, begins, before "that it …": in a new variable (`declared` with a
 * type), with its moment unless right before the use's statement is proved the same; in place for a message's speaker.
 */
function keepAndCheck(
  source: MessageSource,
  site: SourceSite,
  subject: string,
  declared = "",
): string {
  if (namesSpeaker(subject)) return "Check";
  const at = source.text(site).indexOf(subject);
  const start = site.start + at;
  const same =
    at !== -1 && source.keptBefore(site, { file: site.file, start, end: start + subject.length });
  return `Keep the value in a new variable${declared}${same ? "" : WHEN_REACHED} and check`;
}

/**
 * The check that makes a use safe (ADR 0021 rules 1.9 and 3.5): of a variable directly, of any other value kept in one
 * first, since only a variable narrows (rule 5); and for null a fallback, where it has one (V30 §18). Each is code where
 * `codeAt` proves it, around the use's statement (`guardForms`) or in the subject's place, else words: all of it where no
 * test is `written`. The fallback alone where the variable may get another value on the line before: it stays in place.
 */
function checkFix(
  text: string,
  test: Test,
  fallback: NamedFallback | null,
  use: Use,
  written = true,
): string {
  const name = variable(text);
  const forms = written ? guardForms(use, text, name === null, test) : null;
  // (a kept askChoice whose buttons return more than one type: the variable's union, V30 §19, #1352)
  const types = written ? use.diagnosed.keeps : undefined;
  const keeps = types === undefined || types === "unproved" ? null : typeText(types);
  const type = keeps === null ? null : typeAt(keeps, use.diagnosed);
  const begins =
    name === null && forms === null
      ? keepAndCheck(
          use.source,
          use.site,
          text,
          type === null ? "" : ` declared with the type '${type}'`,
        )
      : "";
  if ((begins === "Check" || begins.includes(WHEN_REACHED)) && fallback !== null)
    return `Give ${fallbackWords(text, fallback)}.`;
  const other = fallback === null || !ownText(text) ? null : fallbackWords(text, fallback);
  const check =
    name !== null
      ? forms === null
        ? `Check that '${name}' ${test.words} first`
        : `Check '${name}' first, as in '${forms.check}'`
      : forms === null
        ? `${begins} that it ${test.words} first`
        : `Keep the value in a new variable, as in '${forms.keep!}', and check it, as in '${forms.check}'`;
  return `${check}${other === null ? "" : `, or give ${other}`}.`;
}

/** The fallback a null check names beside it or alone, after "give" (`checkFix`). */
function fallbackWords(text: string, { value, site, at, diagnosed }: NamedFallback): string {
  if (value === "words") return "a fallback of the same type with 'otherwise'";
  if (value === "bound") return "a fallback of the same type with 'otherwise', in parentheses";
  if (value === "drawn")
    return "a fallback with which the range still holds a number, as in 'randomInteger(1..=(sides otherwise 6))'";
  // (a value the fix writes in the subject's place, in parentheses where an operand or a receiver binds tighter, and
  // only where it does not divide: `codeAt`; none of a value on more lines or with a comment)
  if (!ownText(text)) return divided(site);
  const fix = codeAt(
    {
      code: `${operandText(text)} otherwise ${value.code}`,
      takes: [],
      diagnosed,
      reads: "own",
      holds: [at],
      rulesOut: null,
      gives: [],
      elements: [],
      writes: true,
    },
    site,
  );
  return fix === null ? divided(site) : `a fallback, as in '${fix}'`;
}

/** The fallback in words, where no code of it is proved. */
function divided(site: SiteExpectation): string {
  return site.divides === true
    ? "a fallback after 'otherwise' that does not lead to a division by zero"
    : "a fallback after 'otherwise'";
}

/**
 * The check of a stored value whose place is an element below it through collections alone (#1753): the test of the whole
 * receiving type (ADR 0021 rule 4.2) where a written type proves each layer of it (`receivingType`), else the leaf's words
 * and whether the value is `given`, not added. `undefined`: the place's own test holds. `unproved`: no test does, as for a
 * storing method's argument that lands off the place's path, a collection there.
 */
function wholeCheck(
  rule: StoreRule,
  site: SourceSite,
  source: MessageSource,
):
  | { readonly test: Test }
  | { readonly words: string; readonly leaf: string; readonly given: boolean }
  | { readonly unproved: true }
  | undefined {
  // (its landing asked, and charged, only for a place below a collection)
  if (!rule.steps.some((step) => "collection" in step)) return undefined;
  const landing = source.landing(site);
  const below = stepsBelow(rule, landing);
  // (a storing method's argument off the place's path, or with no name to its receiver: no level proved, #1817:
  // `a.first.add(x)`, `f().add(x)`)
  if (
    landing?.method !== undefined &&
    (below === null || !below.every((step) => "collection" in step))
  )
    return { unproved: true };
  if (below === null || below.length === 0 || !below.every((step) => "collection" in step))
    return undefined;
  const type = receivingType(rule, landing!, below, source);
  // (unproved, a layer between keeps its own check, no test of the elements: the leaf's words name them)
  if (
    type === null &&
    rule.type.some((kind) => kind === "list" || kind === "set" || kind === "dict")
  )
    return undefined;
  if (type === null)
    return {
      words: `every ${below
        .toReversed()
        .map((step) => (step.collection === "dict" ? "value" : "element"))
        .join(" of every ")} of`,
      leaf: described(rule.type),
      given: landing!.method === undefined,
    };
  const optional = type.kind === "optionalType";
  const outer = below[0]!.collection;
  const written = annotationText(type);
  return {
    test: {
      code: (value) => `${value} is ${written}`,
      words: `is ${VALUE_KINDS[outer].description}${optional ? " or null" : ""} (${written})`,
      rulesOut: (kind) => kind !== outer && !(optional && kind === "null"),
    },
  };
}

/**
 * The written type a store's value receives (`wholeCheck`): its root's declared type (a `let`'s, a `global`'s or a
 * parameter's, as the parser read the declaration: no text of it is searched), followed down the value's landing,
 * which must reach the place through the collections `below`, a union of one type as that type or, beside `null`, its `?`
 * (`oneType`); else `null`.
 */
function receivingType(
  rule: StoreRule,
  landing: Landing,
  below: readonly { readonly collection: "list" | "set" | "dict" }[],
  source: MessageSource,
): TypeAnnotation | null {
  const { root } = rule;
  if (root === null || root.site === null) return null;
  const declared = source.declared(root.site);
  const sole = declared === null || declared === undefined ? null : oneType(declared);
  // (a type's `?` layer: a `?`, or a union of one type beside `null`, with the type below it)
  const layer = (type: TypeAnnotation): TypeAnnotation | null => {
    if (type.kind === "optionalType") return type.value;
    const one = type.kind === "unionType" ? sole?.get(type) : undefined;
    return one?.nullable === true ? one.first : null;
  };
  // (a union that writes one type more than once, with no `null`: that type)
  const once = (type: TypeAnnotation): TypeAnnotation => {
    const one = type.kind === "unionType" ? sole?.get(type) : undefined;
    return one?.nullable === false ? one.first : type;
  };
  // (each collection step's element type, through the layer's `?`; a union of several types there, or an unrestricted
  // collection, is none)
  // (an index's step is a list's or a dict's, #1763)
  const element = (type: TypeAnnotation | null, step: LandingStep): TypeAnnotation | null => {
    const at = type === null || type === undefined ? type : (layer(type) ?? once(type));
    return at !== null &&
      at !== undefined &&
      (("collection" in step &&
        (at.kind === "listType" || at.kind === "setType" || at.kind === "dictType")) ||
        ("index" in step && (at.kind === "listType" || at.kind === "dictType")) ||
        ("member" in step &&
          (at.kind === "listType" || at.kind === "setType" || at.kind === "dictType")))
      ? at.element
      : null;
  };
  let value = declared;
  for (const step of landing.steps) value = element(value, step);
  // (`addAll` takes a list, never null, whatever its receiver's layer holds: #1817)
  if (landing.method === "elements" && value !== null && value !== undefined)
    value = layer(value) ?? value;
  let leaf = value;
  for (const step of below) leaf = element(leaf, step);
  if (leaf === null || value === null || value === undefined) return null;
  const under = value.kind === "unionType" ? layer(value) : null;
  return under === null ? once(value) : { kind: "optionalType", value: under, span: value.span };
}

/**
 * The fix of a load or a `fromJson` given whole to a variable whose other lines decide what its elements are (#8849):
 * that type written on the variable, by which the value is then read (`readByType`). `null` where that would bring an
 * error the loaded value does not deserve (`takesType`), below a collection inside the variable, whose `?` the rule does
 * not carry, and for objects, which no `add` to a written `object[]` takes yet (#3706).
 */
function readTypeFix(
  rule: StoreRule,
  text: string,
  source: MessageSource,
  diagnosed: Diagnosed,
): string | null {
  const { root, type } = rule;
  const [step, ...deeper] = rule.steps;
  if (root === null || !(root.kind === "let" || root.kind === "global")) return null;
  if (step === undefined || !("collection" in step) || deeper.length > 0 || type.includes("object"))
    return null;
  const parsed = parsedExpression(text);
  if (parsed === null || readByType(parsed.expression) === undefined || !source.takesType(root))
    return null;
  const element = typeText(type);
  const written = element === null ? null : collectionText(step.collection, element);
  const declared =
    written === null ? null : declaration(root, written, source, diagnosed, `'${root.name}'`);
  return declared === null
    ? null
    : `${capitalized(declared)}: a value of another type then gives the default.`;
}

/** A written type as code (V30 §13): `integer[]?[]`, `(integer | string) dict`. */
function annotationText(type: TypeAnnotation): string {
  let text = "";
  const pending: (string | TypeAnnotation)[] = [type];
  const operand = (inner: TypeAnnotation, after: string): void => {
    if (inner.kind === "unionType") pending.push(after, ")", inner, "(");
    else pending.push(after, inner);
  };
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (typeof at === "string") {
      text += at;
      continue;
    }
    switch (at.kind) {
      case "namedType":
        text += at.name;
        break;
      case "optionalType":
        operand(at.value, "?");
        break;
      case "listType":
        operand(at.element, "[]");
        break;
      case "setType":
        operand(at.element, " set");
        break;
      case "dictType":
        operand(at.element, " dict");
        break;
      case "unionType":
        for (let index = at.members.length - 1; index >= 0; index -= 1) {
          pending.push(at.members[index]!);
          if (index > 0) pending.push(" | ");
        }
    }
  }
  return text;
}

const WRITTEN_DEFAULTS: Partial<Record<ItemTag, string>> = {
  string: '""',
  integer: "0",
  number: "0",
  boolean: "false",
};

/**
 * The fix of a load whose own `default: null` does not fit its place's written type: that type with `null`, but not
 * where another load may declare the key without it, or another default; `""` where neither is sure to compile. No
 * check and no `otherwise`: beside most loads they leave `default: null` without the declared type it needs (V30 §28).
 * For any other value or place, `null`.
 */
export function nullDefaultFix(
  rule: DiagnosticRule,
  kinds: readonly ItemTag[],
  text: string,
  site: SourceSite,
  source: MessageSource,
  diagnosed: Diagnosed,
): string | null {
  if (rule.rule !== "store" || rule.steps.length > 0 || kinds.some((kind) => kind !== "null"))
    return null;
  const { root } = rule;
  const written = root === null || root.site === null ? null : source.declared(root.site);
  const parsed = parsedExpression(text);
  if (root === null || root.site === null || written === null || parsed === null) return null;
  const load = unwrap(parsed.expression);
  if (load.kind !== "loadExpression" || !defaultsToNull(load)) return null;
  const key = textOf(unwrap(load.key));
  const type = annotationText(written);
  const nullable = written.kind === "unionType" ? `${type} | null` : `${type}?`;
  const declared =
    (key === null || !source.declaredKey(key)) && screenTakes(`value is ${nullable}`)
      ? declaration(root, nullable, source, diagnosed, `'${root.name}'`)
      : null;
  const example = rule.type.length === 1 ? WRITTEN_DEFAULTS[rule.type[0]!] : undefined;
  // (none for a speaker or a handle, which no key holds, for a date or a time in a `global`, whose start value calls
  // no function, nor beside another error at the load, as where another load declares the key with null)
  const unwritten =
    (root.kind === "global" && rule.type.some((kind) => kind !== "null" && isTemporalKind(kind))) ||
    VALUE_KIND_NAMES.some(
      (kind) => hasIdentity(kind) && new RegExp(`\\b${kind}\\b`, "u").test(type),
    );
  const other =
    !unwritten && diagnosed.alone(site, (kind) => kind === "unknown")
      ? `give the load a default that is ${described(rule.type)}${example === undefined ? "" : `, such as 'default: ${example}'`}.`
      : "";
  if (declared === null) return capitalized(other);
  return `To allow null, ${declared}.${other === "" ? "" : ` Otherwise, ${other}`}`;
}

/**
 * #1468: the fix of a store's place that is a property below the warned value, in words alone (`docs/DIAGNOSTICS.md`).
 * `""`, no fix, by `EMPTY_DEFAULT`; `null` where the value's own check is the fix: the place is the value or its
 * element, or, for `strict`, its landing is unknown or off the place's path (#1730).
 */
function propertyFix(
  rule: StoreRule,
  site: SourceSite,
  source: MessageSource,
  strict = false,
): string | null {
  if (!rule.steps.some((step) => "property" in step)) return null;
  const type = described(rule.type);
  // (where the place's type must come from: the expression that owns the property, the value where no part of it does)
  const where = (steps: readonly StoreStep[]): string => {
    const owner = source.text(source.owner(site, steps));
    return owner === source.text(site) && variable(owner) === null
      ? `Give ${rule.into} ${type} where the value is made.`
      : `Give ${rule.into} ${type} where '${owner}' gets its value.`;
  };
  const below = stepsBelow(rule, source.landing(site));
  if (below === null) return strict ? null : where([]);
  if (!below.some((step) => "property" in step)) return null;
  const found = originOf(rule);
  if (found === EMPTY_DEFAULT) return "";
  // (a type with null takes no default that discharges yet: a value of its other type narrows what the place takes,
  // and a default's `null` does not yet prove the property, #1470)
  if (found === undefined || rule.type.includes("null")) return where(below);
  // (the property by its way below the load where only properties lead there, else by its way from the variable that
  // holds the load)
  const named = pathPhrase(
    {
      code: found.path.every((step) => step !== "element" && step !== "entry") ? "" : found.holder,
    },
    found.path,
  );
  return `Give ${named} ${type} in the default of '${source.text(found.load)}'.`;
}

/**
 * The kinds a type test of an unknown value names, by its rule (the kinds the rule takes, where a value's own kinds
 * that fit are not known); none for the other rules, such as `iterable`, `shown` and `json`, whose kinds no test here
 * names.
 */
function ruleKinds(rule: DiagnosticRule): readonly ItemTag[] {
  switch (rule.rule) {
    case "count":
      return ["integer"];
    case "boolean":
      return ["boolean"];
    case "key":
      return ["string"];
    case "store":
    case "fallback":
      return rule.type.filter((kind) => kind !== "null");
    case "operator":
    case "argument":
    case "run-checked":
      return rule.domain;
    default:
      return [];
  }
}

/**
 * The warned use a fix is for: its rule; the warned value's text and offending kinds; its other known kinds the rule
 * takes (`fits`) and those the site's other diagnostics of the rule report (`besides`); why it may be of another type
 * (`detail`, `context`); its site; and what the place its value lands in takes (`expects`), for a null value's fallback
 * and an operation's text join or date and time form.
 */
export interface WarnedUse {
  readonly rule: DiagnosticRule;
  readonly text: string;
  readonly kinds: readonly ItemTag[];
  readonly fits: readonly ItemTag[];
  readonly besides: readonly ItemTag[];
  readonly detail: ContextDetail;
  readonly context: ContextWord;
  readonly site: SourceSite;
  readonly expects: SiteExpectation | undefined;
}

/** A warning's fix sentence, `""` where it has none. */
export function warningFix(warned: WarnedUse, source: MessageSource, diagnosed: Diagnosed): string {
  const { rule, text, kinds, site } = warned;
  if (rule.rule === "mixed-choice") return mixedChoiceFix(rule, source, diagnosed).text;
  // (a copy of a union whose member the compiler cannot see: the fix declares the union, V30 §12)
  const union = rule.rule === "store" && rule.union !== undefined ? typeText(rule.union) : null;
  if (union !== null && rule.rule === "store" && rule.root?.kind === "let") {
    const declared = declaration(rule.root, union, source, diagnosed);
    if (declared !== null) return `To allow either, ${declared}.`;
  }
  // (made first whatever is said: a kept value's name is charged work, which a message may not save)
  const fix = valueFix(warned, source, diagnosed);
  return nullDefaultFix(rule, kinds, text, site, source, diagnosed) ?? fix;
}

/** The fix of a warned value by its kinds and its place, where no rule for its source gives another. */
function valueFix(warned: WarnedUse, source: MessageSource, diagnosed: Diagnosed): string {
  const { rule, text, kinds, fits, besides, detail, context, site, expects } = warned;
  const subject = rule.rule === "member" ? rule.receiver : text;
  // (its message is `warnedNullMessage`'s, which names no edit)
  if (rule.rule === "run-checked" && rule.warned !== undefined) return "";
  // (the elements a call reads, and what toJson writes below its argument: no test of the value read fixes them; join's
  // elements of a known type are selected from)
  if (rule.rule === "elements")
    return rule.callee === "join" && known(kinds).length > 0 && !kinds.includes("unknown")
      ? JOIN_FIX
      : "";
  if (rule.rule === "json" && rule.nested) return WRITABLE_JSON_FIX;
  // (a store's place that is no variable, a compound assignment's target among them, is checked where it stands, in
  // words: a new variable would take the change instead)
  const inPlace = (test: Test): string | null =>
    source.target(site) && variable(subject) === null ? `Check that it ${test.words} first.` : null;
  // (a store whose place is an element below the value: the test of the whole receiving type, no fallback, which would
  // replace the whole value, #1753)
  const whole = rule.rule === "store" ? wholeCheck(rule, site, source) : undefined;
  if (whole !== undefined) {
    if (isLiteral(text) || context === "missing" || "unproved" in whole) return "";
    if ("test" in whole)
      return (
        inPlace(whole.test) ?? checkFix(subject, whole.test, null, { source, site, diagnosed })
      );
    const typed =
      whole.given && rule.rule === "store" ? readTypeFix(rule, text, source, diagnosed) : null;
    if (typed !== null) return typed;
    return variable(subject) !== null || source.target(site)
      ? `Check that ${whole.words} ${valueAgain(subject)} is ${whole.leaf} first.`
      : `${keepAndCheck(source, site, subject)} that ${whole.words} it is ${whole.leaf} first.`;
  }
  if (kinds.includes("null")) {
    // (no fallback for a value a store or a method changes in place, a compound assignment's target among them: the
    // change would be lost)
    const changed = source.target(site) || changes(rule);
    // (another diagnostic in the value's text is another problem of it at this use, beside which a fallback for null
    // alone leaves the use invalid, as `besides` says of one at its own site: V30 §18's words of the same type)
    const found = changed
      ? null
      : fallbackValue(
          fits.length > 0 ? fits : ruleKinds(rule),
          besides,
          diagnosed.alone(site, null),
        );
    // (a play's count is at least 1, V30 §22, where a `repeat`'s may be 0: its whole-number fallback is 1, #3742; and
    // a draw stops at a range without numbers, V30 §6, which the other bound decides)
    // (a run-checked operand's in words: a value of its kind may lie outside its domain, as `ln(0)` or a blank key)
    const zero = rule.rule === "count" && typeof found === "object" && found?.code === "0";
    const bound = rule.rule === "count" && (rule.use === "range" || rule.use === "randomInteger");
    // (a handle's property takes only values of its domain, V30 §22)
    const domain = rule.rule === "store" ? handleDomain(rule) : undefined;
    const fallback =
      rule.rule === "run-checked" && found !== null
        ? "words"
        : zero && rule.use === "play"
          ? { code: "1" }
          : zero && rule.use === "randomInteger"
            ? "drawn"
            : bound && found === "words"
              ? "bound"
              : domain !== undefined && typeof found === "object" && found !== null
                ? { code: domain.otherwise }
                : found;
    // (a fallback of the value's own kinds that the rule takes, rule 1.9, fits where the value does: its site adds how
    // it binds there, as a range's bound does, and whether the value divides)
    const binds =
      rule.rule === "member"
        ? "receiver"
        : rule.rule === "operator" ||
            (rule.rule === "boolean" && rule.operator !== null) ||
            (rule.rule === "count" && rule.use === "range")
          ? "operand"
          : "whole";
    // (beside another type the use does not take, a null check alone leaves the use invalid: the type test of the
    // value's types the use takes rules out both, else the check in words, #1268)
    const test = besides.every((kind) => fits.includes(kind)) ? NOT_NULL : typeTest(fits);
    const placed = inPlace(test ?? NOT_NULL);
    if (placed !== null) return placed;
    // (a receiver no variable holds that the use changes: a kept one would take the change, #2752)
    if (variable(subject) === null && changesKept(rule, known(fits), source, site)) return "";
    // (made first whatever is said: a kept value's name is charged work, which a message may not save)
    const check = checkFix(
      subject,
      test ?? NOT_NULL,
      fallback === null
        ? null
        : {
            value: fallback,
            site: {
              takes: null,
              binds,
              elements: "unproved",
              divides: expects?.divides ?? "unproved",
            },
            at: site,
            diagnosed,
          },
      { source, site, diagnosed },
      test !== null,
    );
    return (
      (rule.rule === "boolean" ? nullComparison(rule, text, site, source, diagnosed) : null) ??
      check
    );
  }
  switch (rule.rule) {
    case "selection": {
      // (a check of the collection itself only where reading it again gives the same one; any other is kept first, as
      // `groups.random()` or a call, so the check and the read see one selection; around the read's statement
      // where it holds there, #1268, the kept value's `let` with it)
      const { collection } = rule;
      const stable = stablePath(collection);
      const forms = guardForms({ source, site, diagnosed }, collection, !stable, NOT_EMPTY);
      const named = variable(collection) !== null;
      if (stable)
        return forms === null
          ? `Check ${named ? `the length of '${collection}'` : "its length"} first.`
          : `Check ${named ? `'${collection}.length'` : "its length"} first, as in '${forms.check}'.`;
      return forms === null
        ? `${keepAndCheck(source, site, collection)} its length first.`
        : `Keep the value in a new variable, as in '${forms.keep!}', and check its length, as in ` +
            `'${forms.check}'.`;
    }
    case "count":
      if (kinds.includes("number")) return roundFix(rule, text, site, source).trimStart();
      break;
    case "store":
      if (rule.type.includes("integer") && kinds.includes("number"))
        return storeFix(rule, kinds, text, site, source, diagnosed).trimStart();
      break;
    case "operator": {
      // (the repairs of the error the values would be: a text join, a date and time conversion)
      const join = joined(rule, text, kinds, fits, source);
      if (join !== null)
        return joinFix(
          join,
          site,
          !rule.operand,
          expects ?? UNPROVED,
          diagnosed,
          source.inAsk(site),
        );
      const temporal = temporalFix(
        rule,
        kinds,
        source,
        site,
        expects ?? UNPROVED,
        diagnosed,
      ).trimStart();
      if (temporal !== "" || !rule.operand) return temporal;
      break;
    }
    case "member":
      return memberWarningFix(rule, text, kinds, fits, detail, source, site, diagnosed);
    default:
      break;
  }
  // (a button's value from outside the script: a test of the types the other buttons' values hold is narrower than the
  // rule, and a kept option does not narrow its property)
  if (rule.rule === "choice" && kinds.includes("unknown")) return "";
  // (a value of a type the script cannot know: tested where a test can name the type; a literal is known, and a
  // property an object may lack fails at its read, before any test)
  if (kinds.includes("unknown") && fits.length === 0) {
    const test = typeTest(ruleKinds(rule));
    // (a store's place below the value, a property of what it holds: that property's fix, #1468)
    const property =
      rule.rule === "store" &&
      rule.handleStore === undefined &&
      !isLiteral(text) &&
      context !== "missing"
        ? propertyFix(rule, site, source)
        : null;
    if (property !== null) return property;
    return test === null || isLiteral(text) || context === "missing"
      ? ""
      : (inPlace(test) ?? checkFix(subject, test, null, { source, site, diagnosed }));
  }
  // (no test where the read itself stops, a property an object may lack, nor of a literal, whose type is its own)
  if (isLiteral(text) || context === "missing") return "";
  const test = typeTest(fits);
  // (a store's place below a value part of which fits, a property of what it holds: that property's fix, #1495; but a
  // declared place with no test of what fits keeps the store's own advice, a separate property: the type is the
  // author's declaration, #1730)
  if (rule.rule === "store" && kinds.includes("unknown") && !(rule.written && test === null)) {
    const property = propertyFix(rule, site, source, true);
    if (property !== null) return property;
  }
  if (test !== null)
    return inPlace(test) ?? checkFix(subject, test, null, { source, site, diagnosed });
  return errorFix(rule, text, kinds, site, source, diagnosed).trimStart();
}

/**
 * The way out of a `for` loop's warning that `warningFix` leaves without one: a test that rules out the types it names,
 * only where every type of the value is known and those left are ones the loop goes through. Apart from `warningFix`,
 * whose answer also decides which warnings are published (`warningGivesFix`).
 */
export function loopFix(warned: WarnedUse, source: MessageSource, diagnosed: Diagnosed): string {
  const { rule, text, kinds, fits, context, site } = warned;
  if (
    rule.rule !== "iterable" ||
    rule.leavesOutUnknown === true ||
    kinds.includes("unknown") ||
    fits.length === 0 ||
    // (another type to rule out at the same value, `null` among them, or a warning inside it)
    !diagnosed.alone(site, null) ||
    context === "missing" ||
    typeText(kinds) === null
  )
    return "";
  return variable(text) !== null
    ? `Check that '${text}' is not ${described(kinds)} first.`
    : `${keepAndCheck(source, site, text)} that it is not ${described(kinds)} first.`;
}

/**
 * The fix of a condition's value that may be null and is never true or false, whose null check or fallback would leave it
 * no condition: compared with null in its place. `null` beside `or`, which may be meant as `otherwise`, and where a type
 * of it is unknown, may be true or false, or the value is an ask without parentheses that took more than its question.
 */
function nullComparison(
  rule: Extract<DiagnosticRule, { rule: "boolean" }>,
  text: string,
  site: SourceSite,
  source: MessageSource,
  diagnosed: Diagnosed,
): string | null {
  const holds = rule.holds ?? [];
  if (
    rule.operator === "or" ||
    known(holds).every((kind) => kind === "null") ||
    known(holds).length < new Set(holds).size ||
    holds.includes("boolean") ||
    (source.ask(site)?.took ?? null) !== null
  )
    return null;
  const code = codeAt(
    {
      code: `${operandText(text)} != null`,
      takes: [],
      diagnosed,
      reads: "own",
      holds: [site],
      rulesOut: unlike(["boolean"]),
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
  );
  return (
    `'${text}' can be ${described(holds)} here, but never true or false (boolean). Compare it with null ` +
    `${rule.operator === "not" ? "after the 'not'" : "instead"}${code === null ? "" : `, as in '${code}'`}.`
  );
}

/** The fix of the error a value of `kinds` would be, for a warning whose value has no kind that fits. */
function errorFix(
  rule: DiagnosticRule,
  text: string,
  kinds: readonly ItemTag[],
  site: SourceSite,
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  switch (rule.rule) {
    case "store":
      return storeFix(rule, kinds, text, site, source, diagnosed);
    case "boolean":
      return conditionFix(rule, text, kinds, site, source, diagnosed);
    case "key":
      return keyFix(text, kinds, site, diagnosed);
    case "argument":
      return argumentFixOf(rule, kinds, text);
    case "elements":
      return rule.callee === "join" ? ` ${JOIN_FIX}` : "";
    case "json":
      return ` ${WRITABLE_JSON_FIX}`;
    case "choice":
      return choiceFix(rule, kinds, text);
    default:
      return "";
  }
}

/** Whether a member use may change its receiver: a store through it, or a call of a changing method by its name. */
function changes(rule: DiagnosticRule): boolean {
  return (
    rule.rule === "member" &&
    (rule.use === "store" || (rule.use === "call" && changingMethod(rule.member.slice(1, -2))))
  );
}

/**
 * Whether a use changes the value at `site` in place, which a kept copy would take instead (ADR 0014, #2752): a store or
 * a changing call on its path (`changedReceiver`, on any number of lines), or the member's own call of a method that
 * changes a list, set or dict among the receiver's kinds that have the member (`kinds`; by the method's name where none
 * is known). A text's `reverse()` gives a new text, and a kept speaker or handle is the same one.
 */
function changesKept(
  rule: DiagnosticRule,
  kinds: readonly ItemTag[],
  source: MessageSource,
  site: SourceSite,
): boolean {
  if (source.changedReceiver(site)) return true;
  if (rule.rule !== "member") return false;
  if (rule.use === "store") return true;
  if (rule.use !== "call") return false;
  const name = rule.member.slice(1, -2);
  if (kinds.length === 0) return changingMethod(name);
  const list = listMethod(name);
  const listed: readonly ItemTag[] = list?.changes === undefined ? [] : list.receivers;
  return kinds.some(
    (kind) => listed.includes(kind) || (kind === "dict" && dictMethod(name)?.changes !== undefined),
  );
}

/**
 * A member warning's fix: a type test for a receiver of another kind beside kinds that have the member, the member's
 * own fix where none has it; for a speaker's property the current checker's: assign it, or copy the player profile, or
 * put quotes around a storage key.
 */
function memberWarningFix(
  rule: Extract<DiagnosticRule, { rule: "member" }>,
  text: string,
  kinds: readonly ItemTag[],
  fits: readonly ItemTag[],
  detail: ContextDetail,
  source: MessageSource,
  site: SourceSite,
  diagnosed: Diagnosed,
): string {
  if (rule.lacking !== undefined)
    return `${speakerStartValue(rule.lacking[0]!, rule.member.slice(1))}.`;
  // (the warning's own reference kind: one warning per reference kind of a union)
  const speaker =
    (kinds.find((kind) => REFERENCE.has(kind)) ??
      detail.receiver?.kinds.find((kind) => REFERENCE.has(kind))) === "speaker";
  if (speaker && rule.member.startsWith(".")) {
    const name = rule.member.slice(1);
    if (rule.member.endsWith("()"))
      // (no property named: a speaker has those its script gives it)
      return "A speaker has no methods. Use one of its properties instead.";
    if (rule.use !== "read") return "";
    // (all that the receiver may be, not `fits`, which leaves out a value of unknown type that may have the property)
    if (
      detail.receiver?.kinds.every((kind) => kind === "speaker") === true &&
      source.unquotedKey(site, [rule.receiver], name)
    )
      return UNQUOTED_STORAGE_KEY_FIX;
    // (the value to assign is the author's own: no placeholder, #1268; the copy on a line of its own, where the player
    // and the player profile are always there)
    const copy =
      rule.receiver === PLAYER && PERSON_FIELDS.has(name)
        ? codeAt(
            {
              code: "player.copyFrom(playerProfile)",
              takes: [],
              diagnosed: { ...diagnosed, present: true },
              reads: "added",
              holds: [],
              rulesOut: null,
              gives: [],
              elements: [],
              writes: false,
            },
            "statement",
          )
        : null;
    if (rule.receiver === PLAYER && PERSON_FIELDS.has(name))
      return copy === null
        ? `Copy the player profile at the start of the script, or assign 'player.${name}' first.`
        : `Copy the player profile before this line, as in '${copy}' at the start of the script, or assign ` +
            `'player.${name}' first.`;
    if (rule.receiver !== PLAYER && !SPEAKER_FIELD_DOMAINS.has(name))
      return `Every speaker it may be needs '${name}' in its block. Only 'player' takes it from an assignment.`;
    return stablePath(rule.receiver)
      ? `Assign '${rule.receiver}.${name}' before this line.`
      : "Assign the property before this line.";
  }
  // (a reference's own members are the runtime's: no test narrows them)
  const lacking = known(kinds);
  if (lacking.length === 0 || lacking.some((kind) => REFERENCE.has(kind))) return "";
  const test = typeTest(fits.filter((kind) => !kinds.includes(kind)));
  // (none for a receiver no variable holds that the use changes: a kept one would take the change, and a test of the
  // receiver itself does not narrow it for the change, #2752)
  if (
    test !== null &&
    variable(rule.receiver) === null &&
    changesKept(
      rule,
      fits.filter((kind) => !kinds.includes(kind)),
      source,
      site,
    )
  )
    return "";
  return test !== null
    ? checkFix(rule.receiver, test, null, { source, site, diagnosed })
    : memberFix(
        rule,
        kinds,
        text,
        site,
        UNPROVED,
        detail.receiver?.kinds ?? [],
        diagnosed,
      ).trimStart();
}
