import type { Expression } from "../../../ast.js";
import { expressionParts } from "../../../expression-children.js";
import { MEDIA_REPEAT_COUNT_RULE } from "../../../handle-rules.js";
import { parse } from "../../../parser.js";
import {
  CHOICE_ELEMENT_RULE,
  CHOICE_ENTRY_RULE,
  CHOICE_OPTION_RULE,
  CHOICE_VALUE_RULE,
  LABELLED_DICT_RULE,
  onlyOptionRule,
} from "../../../choice-rules.js";
import { dictProperty } from "../../../dict-operations.js";
import { isCalledProperty, listProperty, SORT_RULE } from "../../../list-methods.js";
import { FOR_SOURCE_RULE, REPEAT_COUNT_RULE } from "../../../loop-rules.js";
import { LIST_INDEX_RULE, logicalOperandRule } from "../../../operand-rules.js";
import { JOIN_RULE } from "../../../shown-text-rules.js";
import { SKIP_DEFAULT_RULE } from "../../../speaker-terms.js";
import { argumentFix } from "../../../text-operations.js";
import { VALUE_KINDS } from "../../../values/value-kinds.js";
import { declaredProperty, measuresLength, selectsElement } from "../method-categories.js";
import { propertyName } from "../program.js";
import type { ItemTag } from "../items.js";
import type { CoreCode, CountUse, DiagnosticRule } from "../result.js";

// The kinds in words: how a message names types, values, paths and operands, and a subject's own code.

export type Known = Exclude<ItemTag, "unknown" | "empty">;

export function known(kinds: readonly ItemTag[]): Known[] {
  return [...new Set(kinds)].filter(
    (kind): kind is Known => kind !== "unknown" && kind !== "empty",
  );
}

/** Words in a list: `a`, `a or b`, `a, b, or c`. */
export function either(words: readonly string[]): string {
  return words.length < 3
    ? words.join(" or ")
    : `${words.slice(0, -1).join(", ")}, or ${words.at(-1)!}`;
}

/** The kinds a sentence names: a whole number among numbers is one of them (V30 §2). */
export function named(kinds: readonly ItemTag[]): Known[] {
  const found = known(kinds);
  return found.includes("number") ? found.filter((kind) => kind !== "integer") : found;
}

/** Kinds as one value is described: `a whole number (integer)`, `text (string) or null`. */
export function described(kinds: readonly ItemTag[]): string {
  const found = named(kinds);
  return found.length === 0
    ? "a value of another type"
    : either(found.map((kind) => VALUE_KINDS[kind].description));
}

/** Kinds as one value is described where a whole number is required: a `number` is "a number that can have decimals" (DIAGNOSTICS.md). */
export function wholeDescribed(kinds: readonly ItemTag[]): string {
  return described(kinds).replace(/\ba number\b/, "a number that can have decimals");
}

/** Kinds as many values are described: `whole numbers`, `texts or null`. */
export function plural(kinds: readonly ItemTag[]): string {
  const found = named(kinds);
  return found.length === 0
    ? "values of one type"
    : either(found.map((kind) => (kind === "null" ? "null" : VALUE_KINDS[kind].plural)));
}

/**
 * Kinds as a written type (V30 §13): `integer`, `integer | string`, `integer?`; `null` where a list, set or dict among
 * them has no written element type.
 */
export function typeText(kinds: readonly ItemTag[]): string | null {
  const found = named(kinds);
  const unwritten = (kind: Known): boolean =>
    !VALUE_KINDS[kind].written || (VALUE_KINDS[kind].type === "parts" && kind !== "object");
  if (found.length === 0 || found.some(unwritten)) return null;
  const values = found.filter((kind) => kind !== "null");
  if (values.length === 0) return "null";
  if (values.length < found.length && values.length === 1) return `${values[0]!}?`;
  return [...values, ...(values.length < found.length ? ["null"] : [])].join(" | ");
}

/** A collection's written type of elements of `element` (V30 §13): `integer[]`, `(integer | string) set`. */
export function collectionText(collection: "list" | "set" | "dict", element: string): string {
  const written = element.includes(" | ") ? `(${element})` : element;
  return collection === "list" ? `${written}[]` : `${written} ${collection}`;
}

/** The text of a plain variable, which a test narrows (ADR 0021 rule 5), else `null`. */
export function variable(text: string): string | null {
  return expressionKind(text) === "identifier" ? text : null;
}

/**
 * How a message's later sentences name the value its first one names (at a sentence's start where `starts`): a variable
 * by its name, any other code as "the value", so that a call or a path is read once (DIAGNOSTICS.md, #8079).
 */
export const valueAgain = (text: string, starts = false): string =>
  variable(text) !== null ? `'${text}'` : starts ? "The value" : "the value";

/**
 * After "in a new variable", where nothing proves that right before the statement is the same
 * (`MessageSource.keptBefore`, #8079): true of every order, a condition before the value and a loop's test.
 */
export const WHEN_REACHED = " only when the script gets to it,";

/** Whether a value names `speaker`, which only a message's own text has (V30 §37): no other line can read it. */
export function namesSpeaker(text: string): boolean {
  const parsed = parsedExpression(text);
  const pending = parsed === null ? [] : [parsed.expression];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.kind === "identifier" && next.name === "speaker") return true;
    pending.push(...expressionParts(next));
  }
  return false;
}

/**
 * Whether a text is a stable path as written, on one line: a variable followed by properties, fixed
 * indexes or keys, or indexes and keys held in plain variables; not `.random()`, a call or a computed index: code that
 * reads it again reads the same value (#1195).
 */
export function stablePath(text: string): boolean {
  const fixed = (index: Expression): boolean =>
    index.kind === "identifier" ||
    index.kind === "numberLiteral" ||
    (index.kind === "unaryExpression" &&
      index.operator === "-" &&
      index.operand.kind === "numberLiteral") ||
    (index.kind === "stringLiteral" && index.parts.every((part) => part.kind === "stringText"));
  const stable = (path: Expression): boolean => {
    for (let at = path; ;) {
      if (at.kind === "identifier") return true;
      if (at.kind === "propertyAccessExpression" && !isCalledProperty(at.property.name))
        at = at.object;
      else if (at.kind === "indexExpression" && fixed(at.index)) at = at.object;
      else return false;
    }
  };
  const parsed = parsedExpression(text);
  return parsed !== null && ownText(text) && stable(parsed.expression);
}

/**
 * Whether a text ends in a selection of a list's or a set's element, as `x.first`, by its name alone (an object may have
 * a property of that name): a type test of it proves nothing of a second read, only of a variable that keeps it.
 */
export function selectionLast(text: string): boolean {
  const expression = parsedExpression(text)?.expression;
  return (
    expression?.kind === "propertyAccessExpression" && selectsElement(expression.property.name)
  );
}

/** The literals whose type is their own: a number (also negated), text, `true`/`false`, null, a quantity, a regex. */
const LITERALS: ReadonlySet<Expression["kind"]> = new Set([
  "numberLiteral",
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "unitExpression",
  "angleExpression",
  "regexLiteral",
]);

/** Whether a text is a literal, by the language's own parser. */
export function isLiteral(text: string): boolean {
  const expression = parsedExpression(text)?.expression;
  if (expression === undefined) return false;
  return expression.kind === "unaryExpression"
    ? expression.operator === "-" && expression.operand.kind === "numberLiteral"
    : LITERALS.has(expression.kind);
}

/** Whether a text is a literal whose parts are literals too, so that nothing runs or is read in it. */
export function fixedLiteral(text: string): boolean {
  const parsed = parsedExpression(text);
  if (parsed === null || !isLiteral(text)) return false;
  const pending = [parsed.expression];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (!LITERALS.has(next.kind) && next.kind !== "unaryExpression") return false;
    pending.push(...expressionParts(next));
  }
  return true;
}

/** The expressions a member may follow without parentheses. */
export const POSTFIX: ReadonlySet<Expression["kind"]> = new Set([
  "identifier",
  "propertyAccessExpression",
  "indexExpression",
  "callExpression",
  "parenthesizedExpression",
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
  "listLiteral",
  "objectLiteral",
  "setLiteral",
  "dictLiteral",
]);

/** The expressions an operator may stand beside without parentheses: a postfix one, a number, a quantity. */
export const OPERANDS: ReadonlySet<Expression["kind"]> = new Set([
  ...POSTFIX,
  "numberLiteral",
  "durationLiteral",
  "unitExpression",
  "angleExpression",
]);

/** The kind of expression code is, by the language's own parser (its binding, whatever its spacing); `null` if none. */
export function expressionKind(code: string): Expression["kind"] | null {
  return parsedExpression(code)?.expression.kind ?? null;
}

/** Code as an operand of an operator or `otherwise` a fix writes: in parentheses unless it binds tighter. */
export function operandText(code: string): string {
  const kind = expressionKind(code);
  return kind !== null && OPERANDS.has(kind) ? code : `(${code})`;
}

/** Code as the receiver of a member a fix writes: in parentheses unless it binds tighter. */
export function receiverText(code: string): string {
  const kind = expressionKind(code);
  return kind !== null && POSTFIX.has(kind) ? code : `(${code})`;
}

/**
 * A path below a place in words (D2: source text, never code the source does not hold): its properties as code after
 * the place's own (`'box.a.n'`), and each element or dict value step in words (`'n' of an element of 'xs'`). `root`: the
 * place's code, or words for a place the source has no name for (`its elements`); `steps`: a key's steps, a property
 * named as an internal step quoted (`propertyStep`), so `x.element` stays a property.
 */
export function pathPhrase(
  root: { readonly code: string } | { readonly words: string },
  steps: readonly string[],
): string {
  let phrase = "words" in root ? root.words : null;
  let chain = "code" in root ? root.code : "";
  const named = (): string =>
    chain === "" ? phrase! : phrase === null ? `'${chain}'` : `'${chain}' of ${phrase}`;
  for (const step of steps)
    if (step === "element" || step === "entry") {
      phrase = `${step === "entry" ? "a value" : "an element"} of ${named()}`;
      chain = "";
    } else {
      const name = propertyName(step);
      chain = chain === "" ? name : chain + "." + name;
    }
  return named();
}

/** A member as its sentence names it: `property 'n'`, `method 'add'`, `elements`. */
export function memberNoun(member: string): string {
  if (!member.startsWith(".")) return "elements";
  return member.endsWith("()")
    ? `method '${member.slice(1, -2)}'`
    : `property '${member.slice(1)}'`;
}

/**
 * Whether the language's tables give a type the property `name`: the consumers' `hasProperty`, which the messages may
 * not import, for the types whose stores a message words (no handle's).
 */
function hasOwnProperty(kind: ItemTag, name: string): boolean {
  if (kind === "list" || kind === "set") return listProperty(name) !== undefined;
  if (kind === "dict") return dictProperty(name) !== undefined;
  return kind === "string" ? measuresLength(name) : declaredProperty(kind, name) !== undefined;
}

/**
 * Whether a member's use sets a built-in property one of `kinds` has, which can only be read: a list's `length`, a
 * date's `year`. Not a list's `first` or `last`, which V30 §5 lets a store set (#1140).
 */
export function setsOwnProperty(
  rule: Extract<DiagnosticRule, { rule: "member" }>,
  kinds: readonly ItemTag[],
): boolean {
  if (!setsProperty(rule)) return false;
  const name = rule.member.slice(1);
  return (
    !(kinds.includes("list") && selectsElement(name)) &&
    kinds.some((kind) => hasOwnProperty(kind, name))
  );
}

/**
 * The member `kinds` lack, as its sentence names it, true of each of them: a property that can only be read lacks its
 * store, and a set, which holds elements, their numbers.
 */
export function missingMember(
  rule: Extract<DiagnosticRule, { rule: "member" }>,
  kinds: readonly ItemTag[],
): string {
  const noun = memberNoun(rule.member);
  if (!rule.member.startsWith(".") && kinds.includes("set")) return `numbered ${noun}`;
  return setsOwnProperty(rule, kinds) ? `${noun} that can be set` : noun;
}

/**
 * Whether a member's use sets a property: a store of a property (`.name`), not of a method that changes its value nor
 * of an element, which a store's `use` also marks.
 */
export function setsProperty(rule: DiagnosticRule): boolean {
  return (
    rule.rule === "member" &&
    rule.use === "store" &&
    rule.member.startsWith(".") &&
    !rule.member.endsWith("()")
  );
}

export function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What `${...}` shows (compile error `TSV042`). */
export const SHOWN_RULE =
  "It shows text, numbers, true, false, null, durations, angles, date and time values, script references, and " +
  "regexes, and selects one element of a list.";

export const SORT_ONE_TYPE = "sort() sorts elements of one type";

/**
 * The conversion that turns an argument of one known kind into what its method takes (the text methods' own fix,
 * `argumentFix`), or a set or a range into a list.
 */
export function argumentFixOf(
  rule: Extract<DiagnosticRule, { rule: "argument" }>,
  kinds: readonly ItemTag[],
  text: string,
): string {
  const kind = known(kinds).length === 1 ? known(kinds)[0] : undefined;
  const { takes } = rule;
  if (kind === undefined || takes === "boolean") return "";
  if (takes === "list" || takes === "collection")
    return kind === "range" || (kind === "set" && takes === "list") ? ` ${listCopyFix(text)}` : "";
  return argumentFix(
    { name: rule.parameter, kind: takes === "integer" ? "count" : takes },
    kind === "string" || kind === "integer" || kind === "number" || kind === "boolean"
      ? kind
      : null,
  );
}

/** A range or a set where a list is needed, copied into one in words (#1268: no code that does not compile there). */
export function listCopyFix(text: string): string {
  return `Copy '${text}' into a list with the toList method first.`;
}

/**
 * Whom a TSV029 sentence names: the operand, or the property a choice object it holds returns (`'w.value'`, the text
 * of an element of `'ws'`), never the object; an element of a list or set the operand holds, or an entry of a dict.
 */
export function choiceSubject(
  rule: Extract<DiagnosticRule, { rule: "choice" }>,
  text: string,
): string {
  if (rule.member === undefined)
    return rule.within === true
      ? `${rule.part === "entry" ? "an entry" : "an element"} of '${text}'`
      : `'${text}'`;
  return rule.within === true
    ? `the ${rule.member} of an element of '${text}'`
    : `'${text}.${rule.member}'`;
}

/** The ordered types a sort may mix, in words: `both numbers and text`, `numbers, text, and durations`. */
export function mixedTypes(families: readonly ItemTag[]): string {
  const words = named(families).map((kind) =>
    kind === "string" ? "text" : kind === "null" ? "null" : VALUE_KINDS[kind].plural,
  );
  return words.length === 2
    ? `both ${words[0]!} and ${words[1]!}`
    : `${words.slice(0, -1).join(", ")}, and ${words.at(-1)!}`;
}

/** A count's code and the rule its sentence begins with, by the count's use. */
export const COUNT_RULES: {
  readonly [U in CountUse]: { readonly code: CoreCode; readonly rule: string };
} = {
  repeat: { code: "TSV011", rule: REPEAT_COUNT_RULE },
  play: { code: "TSV036", rule: MEDIA_REPEAT_COUNT_RULE },
  range: { code: "TSV010", rule: "A 'for' loop needs a range of whole numbers" },
  randomInteger: { code: "TSV010", rule: "randomInteger(range) needs a range of whole numbers" },
  index: { code: "TSV043", rule: LIST_INDEX_RULE },
  get: { code: "TSV043", rule: LIST_INDEX_RULE },
  removeAt: { code: "TSV043", rule: "removeAt() needs a whole number (integer)" },
  take: { code: "TSV043", rule: "take() needs a whole number (integer)" },
  takeLast: { code: "TSV043", rule: "takeLast() needs a whole number (integer)" },
  round: { code: "TSV043", rule: "round() needs a whole number (integer)" },
};

/** What an elements rule judges, as its sentence names it: the elements, or the property a `sort` reads of each. */
export function elementsSubject(rule: Extract<DiagnosticRule, { rule: "elements" }>): string {
  return rule.field?.lacks === null
    ? `'${rule.field.name}' of the objects in '${rule.receiver}'`
    : `'${rule.receiver}'`;
}

export const ELEMENT_RULES: {
  readonly [C in Extract<DiagnosticRule, { readonly rule: "elements" }>["callee"]]: {
    readonly code: CoreCode;
    readonly rule: string;
  };
} = { join: { code: "TSV042", rule: JOIN_RULE }, sort: { code: "TSV043", rule: SORT_RULE } };

const CHOICE_RULES: {
  readonly [
    P in Exclude<Extract<DiagnosticRule, { readonly rule: "choice" }>["part"], "only">
  ]: string;
} = {
  value: CHOICE_VALUE_RULE,
  option: CHOICE_OPTION_RULE,
  element: CHOICE_ELEMENT_RULE,
  entry: CHOICE_ENTRY_RULE,
  labelled: LABELLED_DICT_RULE,
};

/** The rules whose sentence begins with the rule an operand breaks (`operandRule`). */
type OperandRuled = Extract<
  DiagnosticRule,
  {
    readonly rule:
      | "count"
      | "boolean"
      | "operator"
      | "key"
      | "iterable"
      | "argument"
      | "elements"
      | "choice"
      | "speakerField"
      | "shown";
  }
>;

/** The rule an operand's kinds break: the first part of its consumer's sentence; `text`, the operand as written. */
export function operandRule(rule: OperandRuled, text: string): string {
  switch (rule.rule) {
    case "count":
      return COUNT_RULES[rule.use].rule;
    case "boolean":
      return rule.operator === null
        ? "A condition must be true or false (boolean)"
        : rule.operator === "not"
          ? "'not' needs true or false (boolean)"
          : logicalOperandRule(rule.operator === "and" ? "and" : "or");
    case "operator":
      return `'${rule.operator}' needs ${described(rule.domain)}`;
    case "key":
      return "A dict key is text (string)";
    case "iterable":
      return rule.entries
        ? "A 'for' loop with a key and a value goes through a dict"
        : FOR_SOURCE_RULE;
    case "argument":
      return `${rule.callee}() needs ${described(rule.domain)} for '${rule.parameter}'`;
    case "elements":
      return rule.field?.lacks === "object"
        ? "sort(by: ...) needs a list of objects"
        : ELEMENT_RULES[rule.callee].rule;
    case "choice":
      return rule.part === "only" ? onlyOptionRule(rule.ask ?? "choice") : CHOICE_RULES[rule.part];
    case "speakerField":
      return rule.takes === "text"
        ? `The speaker's ${rule.field} shows its value as text`
        : rule.takes === "text list"
          ? `The speaker's ${rule.field} is a list of text (string[])`
          : rule.field === "defaultSaySkippable"
            ? SKIP_DEFAULT_RULE
            : `The speaker's ${rule.field} takes ${described(rule.takes)}`;
    // (the operand in its own '${…}', which is no placeholder, #1268)
    case "shown":
      return rule.element
        ? `'\${${text}}' shows one element of a list as text`
        : `'\${${text}}' shows its value as text`;
  }
}

/** An expression the source parsed from code, read as the initializer of a `let`, with the offset its code starts at. */
export function parsedExpression(
  code: string,
): { readonly expression: Expression; readonly at: number } | null {
  const prefix = "let fix = ";
  const parsed = parse(`${prefix}${code}\nexit\n`);
  const statement = parsed.program.statements[0];
  if (parsed.diagnostics.length > 0 || statement?.kind !== "letStatement") return null;
  const { span } = statement.initializer;
  return span.start.offset === prefix.length && span.end.offset === prefix.length + code.length
    ? { expression: statement.initializer, at: prefix.length }
    : null;
}

/** Whether a subject's own text may stand in a fix's code: on one line, and without a comment. */
export function ownText(code: string): boolean {
  return !/[\n\r]|\/\/|\/\*/.test(code);
}
