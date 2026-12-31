import type { Expression } from "../../../ast.js";
import type { SourceSite } from "../../graph.js";
import { CONVERSIONS, conversionTo } from "../../../conversions.js";
import { UNIT_OPERANDS } from "../../../duration.js";
import { anyTypeDomain, assignedTypeFix, handleProperty } from "../../../handle-members.js";
import { ROUND_COUNT_FIX } from "../../../loop-rules.js";
import { isTemporalKind } from "../../../temporal-builtins.js";
import type { ItemTag } from "../items.js";
import type { DiagnosticRule, SiteExpectation, StoreRoot, StoreStep } from "../result.js";
import { bindingsOf } from "../consumers/stores/bindings.js";
import type { Landing, LandingStep, MessageSource } from "./site.js";
import {
  capitalized,
  collectionText,
  described,
  expressionKind,
  isLiteral,
  known,
  type Known,
  ownText,
  parsedExpression,
  plural,
  typeText,
  valueAgain,
} from "./words.js";
import { codeAt, type Diagnosed } from "./code-forms.js";

// The store rule's subject, its declaration and its fix, a conversion's included.

export type StoreRule = Extract<DiagnosticRule, { rule: "store" }>;

/**
 * The steps from a store's value at its site down to the rule's place: those of the place below the value's landing
 * (`MessageSource.landing`, or `callableLanding`, a function's result its returned value's), where the landing is on the
 * place's path; else `null`. An index is a list's or a dict's step (#1763).
 */
export function stepsBelow(rule: StoreRule, landing: Landing | null): readonly StoreStep[] | null {
  const above = landing?.steps ?? [];
  const same = (a: LandingStep, b: StoreStep): boolean =>
    "property" in a
      ? "property" in b && a.property === b.property
      : "index" in a
        ? "collection" in b && b.collection !== "set"
        : "member" in a
          ? "collection" in b
          : "collection" in b && a.collection === b.collection;
  return landing === null ||
    rule.root === null ||
    (rule.root.kind === "result") !== (landing.callable === "result") ||
    landing.root !== rule.root.name ||
    above.length > rule.steps.length ||
    !above.every((step, index) => same(step, rule.steps[index]!))
    ? null
    : rule.steps.slice(above.length);
}

/**
 * Whether the value at `at` is the rule's place itself, not a whole value holding it (#1749): by its landing
 * (`stepsBelow`), false only where that landing proves the place a part below the value; true where no landing on the
 * place's path is known. Advice on the one value, a rounding or a conversion, needs it.
 */
function standsAt(rule: StoreRule, source: MessageSource, at: SourceSite): boolean {
  const below = stepsBelow(rule, source.landing(at) ?? source.callableLanding(at));
  return below === null || below.length === 0;
}

/** The domain that a value of any other type is outside of too, where a store's place is a handle's property with one. */
export function handleDomain(rule: StoreRule): ReturnType<typeof anyTypeDomain> {
  return rule.handleStore === undefined
    ? undefined
    : anyTypeDomain(rule.handleStore.kind, rule.handleStore.name);
}

/**
 * A store's place as its sentence names it: what a handle's property takes (`handleDomain`); declared with a type; a
 * copy of a declared variable (`copyOf`, #2289); or holding the type a store's line decided, with its declaration's line
 * (`declaredOn`); an element or dict value as its collection (#1195). Lines are named from the file of `at`, the
 * diagnostic's site. `later`: the deciding store comes after the warned line, so that line gives the place its type.
 */
export function storeSubject(
  rule: StoreRule,
  source: MessageSource,
  at: SourceSite,
  later = false,
): string {
  const domain = handleDomain(rule);
  if (domain !== undefined) return domain.rule;
  const line = rule.decider === null ? null : source.lineFrom(rule.decider, at.file);
  const since = line === null ? "" : later ? ` because of ${line}` : ` since ${line}`;
  // (a copy decides the place: a written type with the store that decided it)
  const copy =
    (rule.written || rule.copied === true) && rule.decider !== null
      ? copyOf(rule, source, at.file)
      : null;
  const why =
    copy === null
      ? since
      : ` because ${copy.form === "value" ? "it is a copy" : `its ${copy.form} are copies`} of ${copy.of}`;
  const collection = elementOf(rule);
  const type = collection === null ? null : typeText(rule.type);
  const declared = declaredOn(rule, source, at);
  if (collection !== null && type !== null)
    return `'${collection.name}'${declared} holds ${plural(rule.type)} (${collectionText(collection.kind, type)})${why}`;
  if (rule.written && rule.decider === null && rule.handleStore === undefined)
    return `${capitalized(rule.into)} is declared as ${described(rule.type)}`;
  return `${capitalized(rule.into)}${declared} holds ${described(rule.type)}${why}`;
}

/**
 * The line that declares a store's place, for a variable or parameter that started without a type (V30 §12): one whose
 * type another line decided. Empty for a property, whose declaration is not its own, and on the declaration's own line.
 */
function declaredOn(rule: StoreRule, source: MessageSource, at: SourceSite): string {
  const { root, decider } = rule;
  if (decider === null || root === null || root.site === null) return "";
  if (rule.steps.length > 0 && elementOf(rule)?.root !== true) return "";
  const line = source.lineFrom(root.site, at.file);
  return [decider, at].some((site) => source.lineFrom(site, at.file) === line)
    ? ""
    : `, declared on ${line},`;
}

/**
 * The declared variable or function a copy-decided store's place copies, where the source proves it (#2289): the
 * deciding value is the start value of the root's own `let` or `global` declaration, which stores it alone, and read
 * along the place's steps it is one read of a variable or parameter with its own written type, or one call of a
 * function by its name, the place's type. `null` where any of it is not proved; the declaration is looked up last.
 */
function copyOf(
  rule: StoreRule,
  source: MessageSource,
  from: number,
): { readonly form: "value" | "elements" | "values"; readonly of: string } | null {
  const { root, decider } = rule;
  if (
    (!rule.written && rule.copied !== true) ||
    root === null ||
    (root.kind !== "let" && root.kind !== "global") ||
    root.site === null ||
    decider === null ||
    decider.file !== root.site.file ||
    decider.start < root.site.start ||
    decider.end > root.site.end
  )
    return null;
  const declaration = source.text(root.site);
  const start = declaration.indexOf("=");
  const value = source.text(decider);
  if (
    start === -1 ||
    declaration
      .slice(start + 1)
      .trim()
      .replace(/;$/, "")
      .trimEnd() !== value
  )
    return null;
  const parsed = parsedExpression(value);
  if (parsed === null) return null;
  let form: "value" | "elements" | "values" = "value";
  let reads: readonly Expression[] = [parsed.expression];
  for (const [index, step] of rule.steps.entries()) {
    const [expression] = reads;
    if ("property" in step) {
      const found =
        expression!.kind === "objectLiteral"
          ? expression!.properties.filter((property) => property.name.name === step.property)
          : [];
      if (found.length !== 1) return null;
      reads = [found[0]!.value];
      continue;
    }
    // (a collection's elements or values: the last step alone)
    if (index !== rule.steps.length - 1) return null;
    if (step.collection === "dict" && expression!.kind === "dictLiteral") {
      reads = expression!.entries.map((entry) => entry.value);
      form = "values";
    } else if (
      (step.collection === "list" && expression!.kind === "listLiteral") ||
      (step.collection === "set" && expression!.kind === "setLiteral")
    ) {
      reads = expression!.elements;
      form = "elements";
    } else return null;
  }
  // (a read of a variable, or a call of a function by its name: a copy of its written result, #2378)
  const nameOf = (read: Expression): string | null =>
    read.kind === "identifier"
      ? read.name
      : read.kind === "callExpression" && read.callee.kind === "identifier"
        ? `${read.callee.name}()`
        : null;
  const [first] = reads;
  const name = first === undefined ? null : nameOf(first);
  if (name === null || reads.some((read) => nameOf(read) !== name)) return null;
  const at = (offset: number): number => decider.start + offset - parsed.at;
  const binding =
    bindingsOf(rule)?.({
      file: decider.file,
      start: at(first!.span.start.offset),
      end: at(first!.span.end.offset),
    }) ?? null;
  const declared = binding === null ? null : typeText(binding.type);
  return binding === null ||
    declared === null ||
    binding.type.length !== rule.type.length ||
    binding.type.some((kind) => !rule.type.includes(kind))
    ? null
    : {
        form,
        of: `${first!.kind === "callExpression" ? "the result of " : ""}'${binding.name}', declared '${declared}' on ${source.lineFrom(binding.site, from)}`,
      };
}

/**
 * The collection a store's place is an element or a dict value of, where the source names it: a variable or parameter,
 * or a property path below one; with its kind, and whether it is the root itself, which a fix declares.
 */
export function elementOf(
  rule: StoreRule,
): {
  readonly name: string;
  readonly kind: "list" | "set" | "dict";
  readonly root: boolean;
} | null {
  const last = rule.steps.at(-1);
  if (
    rule.root === null ||
    rule.root.kind === "result" ||
    last === undefined ||
    !("collection" in last)
  )
    return null;
  const names = [rule.root.name];
  for (const step of rule.steps.slice(0, -1)) {
    if (!("property" in step)) return null;
    names.push(step.property);
  }
  return { name: names.join("."), kind: last.collection, root: names.length === 1 };
}

/**
 * A written type a fix names (docs/specifications/type-inference-accepted-record/contract.md#r4-171): a form at a
 * type's position, which reads nothing and holds no author's text; `null` where it is none.
 */
export function typeAt(type: string, diagnosed: Diagnosed): string | null {
  return codeAt(
    {
      code: type,
      takes: [],
      diagnosed,
      reads: "none",
      holds: [],
      rulesOut: null,
      gives: [],
      elements: [],
      writes: false,
    },
    "type",
  );
}

/**
 * How a fix declares a store's root (`subject` in its sentence, `named` in its words) with the type `type`: the whole
 * declaration as the source writes it where `codeAt` proves it there (#1268), a statement or a parameter whose text is
 * clear of the other diagnostics; else in words. `null` where the type is no form (`typeAt`) or the root no declaration.
 */
export function declaration(
  root: StoreRoot | null,
  type: string,
  source: MessageSource,
  diagnosed: Diagnosed,
  subject = "it",
  named = subject,
): string | null {
  const written = typeAt(type, diagnosed);
  if (root === null || root.kind === "result" || root.kind === "speaker" || written === null)
    return null;
  const parameter = root.kind === "parameter";
  const code = declarationCode(root, written, source, diagnosed);
  return code === null
    ? `declare ${parameter ? `the parameter '${root.name}'` : named} with the type '${written}'`
    : `declare ${parameter ? "the parameter" : subject} as '${code}'`;
}

/** How the author declares a root variable: `let`, `const`, `global` or `global const`. */
export function declaredBy(root: StoreRoot, source: MessageSource): string {
  const text = root.site === null ? "" : source.text(root.site);
  return /^(?:let|const|global(?:\s+const)?)(?=\s)/u.exec(text)?.[0] ?? root.kind;
}

/** `declaration`'s code: the root's declaration as the source writes it, with the written type `written`, or `null`. */
function declarationCode(
  root: StoreRoot,
  written: string,
  source: MessageSource,
  diagnosed: Diagnosed,
): string | null {
  if (root.site === null) return null;
  const parameter = root.kind === "parameter";
  // (its text up to the name, the type, and its text from the `=` on, which no written type holds: a global's
  // `default:` stays with it)
  const text = source.text(root.site);
  const start = text.indexOf("=");
  const declared = `${parameter ? "" : `${declaredBy(root, source)} `}${root.name}: ${written}`;
  return codeAt(
    {
      code: start === -1 ? declared : `${declared} ${text.slice(start)}`,
      takes: [],
      diagnosed,
      // (it restates the author's own declaration, its start value as written, and adds no read)
      reads: "none",
      holds: [root.site],
      rulesOut: null,
      gives: [],
      elements: [],
      writes: false,
    },
    parameter ? "parameter" : "statement",
  );
}

/**
 * The fix of a store of `kinds` at `at` into a place of `type`, as the current checker gives it: rounding a number into
 * a whole number; a conversion into the place's one type; for null a nullable type, else a written union (ADR 0021 rule
 * 1.1), where the place is a variable, a parameter, or an element or dict value of one; else a separate property or
 * collection for a property's or an element's values, or a separate variable. `whole`: proved whole at its place.
 */
export function storeFix(
  rule: StoreRule,
  kinds: readonly ItemTag[],
  text: string,
  at: SourceSite,
  source: MessageSource,
  diagnosed: Diagnosed,
  whole = false,
): string {
  // (a handle's property: the fix its own check gives, `assignedTypeMessage`, also of a value another call brings; none
  // where the sentence names the values it takes, `handleDomain`)
  if (rule.handleStore !== undefined)
    return handleDomain(rule) === undefined
      ? assignedTypeFix(handleProperty(rule.handleStore.kind, rule.handleStore.name)!.assign!.type)
      : "";
  if (
    rule.type.includes("integer") &&
    kinds.includes("number") &&
    (whole || standsAt(rule, source, at))
  )
    return ROUND_COUNT_FIX;
  const values = known(kinds);
  const place = known(rule.type).filter((kind) => kind !== "null");
  const conversion = conversionFix(rule, place, values, text, at, source, diagnosed, whole);
  if (conversion !== "")
    return whole ? conversion : conversion + unionBesideText(rule, place, values, source);
  const nullOnly = values.length > 0 && values.every((kind) => kind === "null");
  const both = typeText([...rule.type, ...kinds]);
  const collection = elementOf(rule);
  // (a collection a property holds: that property's first value, as the current checker says)
  const first =
    collection === null || collection.root || both === null
      ? null
      : typeAt(collectionText(collection.kind, both), diagnosed);
  if (first !== null)
    return (
      ` To allow both, give '${collection!.name}' a first value of type '${first}', ` +
      "such as a variable declared with that type."
    );
  if (rule.steps.some((step) => "property" in step)) {
    // (a copy typed as its value: its source's written type keeps its parts open, V30 §12)
    const open = rule.open === undefined ? null : typeText(rule.open);
    const fix =
      open === null || rule.root === null
        ? null
        : declaration(rule.root, open, source, diagnosed, `'${rule.root.name}'`);
    return fix === null
      ? " Use a separate property for a value of another type."
      : ` To allow both, ${fix}.`;
  }
  if (rule.steps.length > 0 && collection === null) {
    const last = rule.steps.at(-1)!;
    return ` Use a separate ${"collection" in last ? last.collection : "list"} for values of another type.`;
  }
  const written =
    both === null ? null : collection === null ? both : collectionText(collection.kind, both);
  const declared = written === null ? null : declaration(rule.root, written, source, diagnosed);
  // (null into an element widens the element's type, which the current checker calls both)
  if (declared !== null)
    return ` To allow ${nullOnly && collection === null ? "null" : "both"}, ${declared}.`;
  const result = rule.root?.kind === "result" && both !== null ? typeAt(both, diagnosed) : null;
  if (result !== null) return ` To return both, declare its result type as '${result}'.`;
  return nullOnly
    ? " Use a separate variable for null."
    : " Use a separate variable for a value of another type.";
}

/**
 * The conversion of a store's value at `at` into the place's one type (`place`), as the current checker gives it
 * (`conversionFix`): a number a unit (V30 §13), into an element too; and into a variable, a parameter, a result or a
 * property, text a date or a time with its conversion, and a number or a truth value shown as text; else "". Each code
 * form stands in place of the stored value and is offered where `codeAt` proves it there.
 */
function conversionFix(
  rule: StoreRule,
  place: readonly Known[],
  values: readonly Known[],
  text: string,
  at: SourceSite,
  source: MessageSource,
  diagnosed: Diagnosed,
  whole: boolean,
): string {
  const [type] = place;
  if (type === undefined || place.length > 1 || values.length === 0) return "";
  // (none for a place below the value, a whole copy's part: the code would convert the whole, #1749)
  if (!whole && !standsAt(rule, source, at)) return "";
  // (the place's written or decided type; a conversion writes no value of its own)
  const site: SiteExpectation = {
    takes: rule.type,
    binds: "whole",
    elements: "unproved",
    divides: "unproved",
  };
  const converted = (
    code: string,
    subject: readonly ItemTag[],
    takes: readonly ItemTag[],
    gives: readonly ItemTag[] = [type],
  ) =>
    codeAt(
      {
        code,
        takes: [{ subject, takes, held: false }],
        diagnosed,
        reads: "own",
        holds: [at],
        rulesOut: null,
        gives,
        elements: [],
        writes: false,
      },
      site,
    );
  if (
    (type === "duration" || type === "angle") &&
    values.every((kind) => kind === "integer" || kind === "number")
  ) {
    if (!ownText(text)) return " Put the expression in parentheses with a unit after them.";
    const kind = expressionKind(text);
    const operand =
      kind === "numberLiteral" || (kind !== null && UNIT_OPERANDS.has(kind)) ? text : `(${text})`;
    const code = converted(`${operand} ${type === "duration" ? "s" : "deg"}`, values, [
      "integer",
      "number",
    ]);
    return code === null
      ? " Give the number a unit."
      : ` Give the number a unit, such as '${code}'.`;
  }
  const last = rule.steps.at(-1);
  if (last !== undefined && "collection" in last) return "";
  const conversion = isTemporalKind(type) ? conversionTo(type) : undefined;
  if (conversion !== undefined && values.every((kind) => kind === "string")) {
    const entry = CONVERSIONS[conversion];
    const literal = textLiteral(text);
    const reads =
      literal !== null && entry.takes === "value" && entry.textProblem(literal) === undefined;
    const code = converted(`${conversion}(${text})`, reads ? values : [], ["string"]);
    return code === null
      ? ` Convert the text with the ${conversion} function.`
      : ` Convert the text with '${code}'.`;
  }
  if (
    type === "string" &&
    values.every((kind) => kind === "integer" || kind === "number" || kind === "boolean")
  ) {
    // (#1213's decided text: the value in `${...}` in place, read once, where `codeAt` proves it there, else the advice
    // alone, #1268)
    const code = converted(`"\${${text}}"`, values, ["integer", "number", "boolean"], ["string"]);
    return code === null
      ? " To show the value as text, put it in a text."
      : ` To show ${isLiteral(text) ? `'${text}'` : valueAgain(text)} as text, write '${code}'.`;
  }
  return "";
}

/**
 * How to keep both types (V30 §12), beside the text form, for a whole number or a truth value stored in a variable or a
 * parameter that holds text: an example, since every other use and caller decides whether the script's own declaration
 * takes the union (`docs/DIAGNOSTICS.md`, "How far a hint goes"). "" with `number` and at a `global`.
 */
function unionBesideText(
  rule: StoreRule,
  place: readonly Known[],
  values: readonly Known[],
  source: MessageSource,
): string {
  const { root, steps, type } = rule;
  if (place[0] !== "string" || steps.length > 0 || values.includes("number")) return "";
  if (root?.kind !== "let" && root?.kind !== "parameter") return "";
  const both = typeText([...type, ...values]);
  if (both === null) return "";
  const example = `${source.exampleName("answer")}: ${both}`;
  const how =
    root.kind === "parameter"
      ? "A parameter can hold several types. List all the types it can get from calls and assignments, " +
        `as in '${example}'.`
      : "To keep different types in one variable, list them where you declare it, " +
        `as in 'let ${example} = "yes"'.`;
  return ` ${how} If a use needs just one type, keep the other values in a separate variable.`;
}

/** The text a text literal without `${...}` holds, its code on one line, else `null`. */
export function textLiteral(code: string): string | null {
  const expression = ownText(code) ? parsedExpression(code)?.expression : undefined;
  return expression === undefined ? null : textOf(expression);
}

/** The text a text literal expression without `${...}` holds, else `null`. */
export function textOf(expression: Expression): string | null {
  if (expression.kind !== "stringLiteral") return null;
  let text = "";
  for (const part of expression.parts) {
    if (part.kind !== "stringText") return null;
    text += part.value;
  }
  return text;
}
