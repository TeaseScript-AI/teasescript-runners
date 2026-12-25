import type { SourceSite } from "../../graph.js";
import { type BindingRead, readsBindings } from "../consumers/stores/bindings.js";
import type { ContextWord, ItemTag } from "../items.js";
import { codeOf, coreMessage, errorCodeOf } from "../messages.js";
import { propertyName } from "../projection-steps.js";
import type {
  ContextDetail,
  CoreDiagnostic,
  DiagnosticRule,
  HandleStoreSubject,
  RequiredCheck,
  StoreRoot,
  StoreStep,
} from "../result.js";
import type { WrongCall } from "../moments/verdict.js";
import type { Diagnosed } from "./code-forms.js";
import { literalCellMessage } from "./literal-cells.js";
import type { MessageSource } from "./site.js";
import { declaration, elementOf, storeFix, storeSubject, type StoreRule, tellStore } from "./stores.js";
import { callList } from "./warnings.js";
import { collectionText, described, isLiteral, pathPhrase, typeText } from "./words.js";

/*
 * TRIAL (`pj-switch-words`). The one place that turns the verdict on a store (`moments/verdict.ts`) into words: it fills in
 * the record main's sentences are made from and asks main for the sentence. It judges nothing and asks nothing of the walk:
 * `Told` is all it knows, which `verdict-facts.ts` fills.
 */

/** The collection names and optional layers on one side of a mixed literal or join. */
export interface MixedSide {
  readonly shown: readonly string[];
  readonly optional: readonly boolean[];
  readonly nullable: boolean | undefined;
}

/** What takes the value. */
export type Into =
  /** A variable, a parameter, a result, or a part of one. */
  | {
      readonly form: "place";
      /** Its name as the source has it, `f()` for a result, and its declaration, which a fix rewrites. */
      readonly name: string;
      readonly root: StoreRoot | null;
      /** The way from it to the part: a property's step, `element`, or a dict's `entry`. */
      readonly path: readonly string[];
      readonly steps: readonly StoreStep[];
      /** Whether a written type says what the part takes. */
      readonly written: boolean;
      /** Whether the root itself also holds a `null`. */
      readonly optional: boolean;
      /** A handle's property (V30 §22, §37), which no store decides. */
      readonly handle: HandleStoreSubject | null;
    }
  /** The cells of one literal, or the two sides of a join, which are held to each other. */
  | {
      readonly form: "mixed";
      readonly collection: "list" | "set" | "dict";
      readonly path: readonly string[];
      readonly operator: "+" | "+=" | "union()" | null;
      readonly root: StoreRoot | null;
      /** What stands at each level from the elements down to the part, both sides together (`mixed`'s `levels`). */
      readonly levels: readonly (readonly ItemTag[])[] | null;
      readonly first: MixedSide;
      readonly other: MixedSide;
    }
  /** What stands in for a value that is not there. */
  | { readonly form: "fallback"; readonly otherwise: boolean; readonly root: StoreRoot | null }
  /** A speaker's built-in field. */
  | {
      readonly form: "field";
      readonly field: string;
      readonly takes: "text" | "text list" | readonly ItemTag[];
      readonly list: boolean;
    }
  /** A literal that goes into no place with a name. */
  | { readonly form: "literal"; readonly literal: "list" | "set" | "dict" };

/** Why the kind that arrives is not known to fit, in the words main has for it (`causes.ts`). */
export type Why =
  /** It comes from outside the script. */
  | { readonly word: "outside" }
  /** The selected button supplies a value from a collection or an option object. */
  | { readonly word: "choice" }
  /** It comes by a parameter of a function that is called from more than one place; `own`: it is that parameter. */
  | { readonly word: "parameter"; readonly own: boolean; readonly callable: string | null }
  /** It is one element of a collection, any of which may be of the kind. */
  | {
      readonly word: "element";
      readonly receiver: {
        readonly text: string;
        readonly kinds: readonly ItemTag[];
        readonly member: string;
      };
    }
  /** A function's body found it so when it began, and has not tested it. */
  | { readonly word: "before the call"; readonly callable: string }
  /** The same of a button's, a timer's or a media block's body. */
  | { readonly word: "before the block"; readonly handler: "button" | "timer" | "media" }
  /** The store that brings it to the variable read here stands in a block, a call, an earlier round, a branch. */
  | { readonly word: "changed"; readonly by: "block" | "call" | "round" | "branch" }
  /** The walk does not know what it is. */
  | { readonly word: "not known" }
  /** The walk knows what it may be and not by which way. No reason is given then, rather than a wrong one. */
  | { readonly word: "not said" };


/** One value and what takes it, where it does not, or may not, fit: all that the words need of a verdict. */
export interface Told {
  readonly error: boolean;
  readonly into: Into;
  /** What the part takes, `null` among it where a store that fits brings one. */
  readonly takes: readonly ItemTag[];
  /** Without a written type: the value that decided the part; `null` where the verdict does not say which. */
  readonly decider: {
    readonly site: SourceSite;
    /** Whether it stands after this store in the source. */
    readonly later: boolean;
    /** Whether it is a copy of a value whose written type then says what the part takes. */
    readonly copied: boolean;
    /** The kinds of the written type it copies where that type leaves this part open. */
    readonly open: readonly ItemTag[] | null;
  } | null;
  /** The innermost expression that brings the kind: an element or a property's value of a literal, else the value. */
  readonly site: SourceSite;
  /** The steps from the value at `site` down to the part; none where it is that value, so that a test of it settles it. */
  readonly below: readonly StoreStep[];
  /** The kinds that do not fit, `unknown` for a value whose kind is not known; and those beside them that do. */
  readonly brings: readonly ItemTag[];
  readonly fits: readonly ItemTag[];
  readonly why: Why;
  /** The members of the written union it copies, where the copy does not say which. */
  readonly union: readonly ItemTag[] | null;
  /** The source collection has a written union where the receiver takes only some of its kinds. */
  readonly narrow: boolean;
  /** The one store that brings the kind to the variable read here; `null` where several do or it is not known. */
  readonly writer: { readonly site: SourceSite; readonly file: string | null } | null;
  /** The parameter whose written type lets the `null` in. */
  readonly nullable: { readonly site: SourceSite; readonly file: string | null } | null;
  readonly calls: readonly WrongCall[];
  readonly warningCalls: readonly SourceSite[];
  readonly deciders: ReadonlyMap<SourceSite, SourceSite>;
  readonly each: boolean;
  readonly fallback: SourceSite | null;
  readonly chosen: {
    readonly calls: readonly SourceSite[];
    readonly defaulted: boolean;
    /** What the value is known to be. */
    readonly brings: readonly ItemTag[];
    /** Whether some store of the place brings a `null`, which a type that a fix declares must keep. */
    readonly optional: boolean;
  } | null;
  /** Whether all that the value reads is there when the script runs, so that a fix may write it down again. */
  readonly present: boolean;
  /** The host value it is, by name. */
  readonly host: string | null;
}

/** A sentence and where it stands. */
export interface Saying {
  readonly site: SourceSite;
  readonly code: ReturnType<typeof codeOf>;
  readonly message: string;
}

type Made = Exclude<CoreDiagnostic, { readonly kind: "written-type" }>;

/** The place as a sentence names it. */
export function placeWords(into: Into): string {
  switch (into.form) {
    case "place":
      return into.handle === null
        ? pathPhrase({ code: into.name }, into.path)
        : `'${into.handle.receiver}.${into.handle.name}'`;
    case "mixed":
      return pathPhrase({ words: `this ${into.collection}` }, ["element", ...into.path]);
    case "fallback":
      return into.otherwise ? "the fallback" : "the default";
    case "field":
      return `the speaker's ${into.field}`;
    case "literal":
      return pathPhrase({ words: `this ${into.literal}` }, ["element"]);
  }
}

/** The verdict's rule as main's sentences read it. */
function ruleOf(told: Told, binding: BindingRead): DiagnosticRule | null {
  const { into, takes, decider } = told;
  switch (into.form) {
    case "place": {
      const rule: StoreRule = {
        rule: "store",
        into: placeWords(into),
        type: takes,
        written: into.written,
        decider: decider?.site ?? null,
        brought: null,
        root: into.root,
        steps: into.steps,
        ...(decider?.copied === true ? { copied: true as const } : {}),
        ...(decider === null || decider.open === null ? {} : { open: decider.open }),
        ...(told.union === null ? {} : { union: told.union }),
        ...(into.handle === null ? {} : { handleStore: into.handle }),
      };
      if (decider?.copied === true) readsBindings(rule, binding);
      tellStore(rule, {
        below: told.below,
        optional: into.optional && into.path.length > 0,
        narrow: told.narrow && told.fits.length > 0,
      });
      return rule;
    }
    case "mixed":
      // (what main refuses as a mistake it never checks; a check of a side of a join is told as a store into it)
      if (!told.error) {
        const above = { collection: into.collection };
        const steps = [above, ...into.path.map((step) => storeStep(step, []))];
        const rule: StoreRule = {
          rule: "store",
          into: placeWords(into),
          type: takes,
          written: false,
          decider: null,
          brought: null,
          root: null,
          steps,
        };
        tellStore(rule, { below: told.below, optional: false });
        return rule;
      }
      return {
        rule: "mixed",
        collection: into.collection,
        path: into.path,
        type: withNull(takes, into.first.nullable),
        shown: { type: into.first.shown, kinds: into.other.shown },
        optional: { type: into.first.optional, kinds: into.other.optional },
        root: into.root,
        ...(into.operator === null
          ? {}
          : {
              operator: into.operator,
              levels: into.levels,
              joined: into.collection === "set" ? "set" : "list",
            }),
      };
    case "fallback":
      return {
        rule: "fallback",
        fallback: into.otherwise,
        type: takes.filter((kind) => kind !== "null"),
        root: into.root,
        forms: [],
      };
    case "field":
      return {
        rule: "speakerField",
        field: into.field,
        takes: into.takes,
        list: into.list,
        known: told.error,
        refused: null,
      };
    case "literal":
      return null;
  }
}

function withNull(kinds: readonly ItemTag[], nullable: boolean | undefined): readonly ItemTag[] {
  if (nullable === undefined || nullable === kinds.includes("null") || kinds.every((kind) => kind === "null"))
    return kinds;
  return nullable ? [...kinds, "null"] : kinds.filter((kind) => kind !== "null");
}

const NONE = {
  direct: false,
  outside: false,
  callable: null,
  label: null,
  handler: null,
  later: null,
  receiver: null,
} satisfies ContextDetail;

const CHANGED = { block: "handler", call: "call", round: "loop", branch: "branch" } as const;

/** The cause as main's words have it. */
function causeOf({ why }: Told): { readonly context: ContextWord; readonly detail: ContextDetail } {
  switch (why.word) {
    case "outside":
      return { context: "unknown", detail: { ...NONE, outside: true } };
    case "parameter":
      return {
        context: "deferred-parameter",
        detail: { ...NONE, direct: why.own, callable: why.callable },
      };
    case "element":
      return { context: "member", detail: { ...NONE, direct: true, receiver: why.receiver } };
    case "choice":
      return { context: "member", detail: NONE };
    case "before the call":
      return { context: "call", detail: { ...NONE, direct: true, callable: why.callable } };
    case "changed":
      return { context: CHANGED[why.by], detail: { ...NONE, direct: true } };
    case "not known":
      return { context: "unmodelled", detail: NONE };
    case "before the block":
    case "not said":
      return { context: "unknown", detail: NONE };
  }
}

/** The diagnostic main's own judge would have made of it. */
export function diagnosticOf(
  told: Told,
  binding: BindingRead,
  source: Pick<MessageSource, "text">,
): Made | null {
  const rule = ruleOf(told, binding);
  if (rule === null) return null;
  const { into, decider, fits, site } = told;
  const cause = causeOf(told);
  const later = !told.error && decider?.later === true && rule.rule === "store";
  const provenance = later
    ? {
        writers: [],
        context: "later" as const,
        detail: {
          ...NONE,
          direct: true,
          later: { place: rule.into, kinds: rule.type, decider: decider.site },
        },
      }
    : { writers: [], ...cause };
  const shared = {
    kind: into.form === "field" ? "operator" : "written-target",
    site,
    rule,
    present: told.present ? true : "unproved",
    // (a value that keeps an ask's answer may need a type of its own, which only the ask's buttons say)
    ...(source.text(site).includes("askChoice") ? { keeps: "unproved" as const } : {}),
    // (a speaker's setter takes its field's kinds as a written place does)
    ...((rule.rule === "store" || (rule.rule === "speakerField" && !rule.list)) && told.below.length === 0
      ? {
          expects: {
            takes: rule.rule === "store" ? rule.type : told.takes,
            binds: "whole",
            elements: "unproved",
            divides: false,
          } as const,
        }
      : {}),
  } as const;
  if (!told.error)
    return {
      ...shared,
      class: "warning-runtime-check",
      code: codeOf(rule),
      kinds: told.brings,
      provenance,
      obligation: { kind: "copy-type", target: "", against: [], on: "", site, boundary: false },
      fits,
      // (a test for `null` alone leaves the others)
      besides: told.brings.includes("null") ? told.brings.filter((kind) => kind !== "null") : [],
    };
  const required = requiredOf(told, provenance, source);
  return {
    ...shared,
    class: "compile-error",
    code: errorCodeOf(rule),
    kinds:
      into.form === "mixed"
        ? withNull(told.brings, into.other.nullable)
        : (required?.kinds ?? told.brings),
    ...(required === null ? {} : { requiredCheck: required.check }),
  };
}

/**
 * Of a value that may be of several kinds, the one that does not fit is one it *can* be: main's words for a use without
 * its test, which exist for a written place. The sentence names one kind, a `null` only where it is alone.
 */
function requiredOf(
  told: Told,
  provenance: RequiredCheck["provenance"],
  source: Pick<MessageSource, "text">,
): { readonly kinds: readonly ItemTag[]; readonly check: RequiredCheck } | null {
  const { into, brings, fits, site, writer, nullable } = told;
  if (into.form !== "field" && (into.form !== "place" || !into.written || into.handle !== null)) return null;
  if (told.below.length > 0 || fits.length === 0 || brings.includes("unknown")) return null;
  // (a number that can have decimals has a cure of its own: rounding)
  if (brings.includes("number") || isLiteral(source.text(site))) return null;
  const others = brings.filter((kind) => kind !== "null");
  const kinds = others.length > 0 ? others : brings;
  return {
    kinds,
    check: {
      rule: "N3",
      writer: writer?.site ?? null,
      writerFile: writer?.file ?? null,
      block: null,
      written: kinds.includes("null") ? nullable : null,
      missingTests: [],
      subject: source.text(site),
      fits,
      provenance,
    },
  };
}

/** What is said of a verdict: one sentence, or where each call types the place for itself, one at each wrong call. */
export function sayingsOf(told: Told, made: Made | null, source: MessageSource): readonly Saying[] {
  const sayings = sentences(told, made, source);
  if (told.warningCalls.length === 0) return sayings;
  const calls = callsWords(told.warningCalls, told.site.file, source);
  return sayings.map((saying) => ({
    ...saying,
    message: `${saying.message} This check applies to ${calls}.`,
  }));
}

function sentences(told: Told, made: Made | null, source: MessageSource): readonly Saying[] {
  const { site, each, calls } = told;
  const text = source.text(site);
  const diagnosed: Diagnosed = {
    present: told.present ? true : "unproved",
    severity: told.error ? "error" : "warning",
    alone: (held, rulesOut) => made !== null && source.alone(made, held, rulesOut),
  };
  if (each)
    return calls.map((call) => ({
      site: call,
      code: "TSV041",
      message: eachCallError(told, call, source, diagnosed),
    }));
  if (told.chosen !== null)
    return [{ site, code: "TSV041", message: chosenWarning(told, told.chosen, source, diagnosed) }];
  if (made === null) return [{ site, code: "TSV041", message: looseCell(told, source) }];
  const { rule } = made;
  // Where a default supplies a collection, testing the collection itself for the leaf type cannot help.
  if (!told.error && rule.rule === "fallback" && rule.type.length > 0 && told.below.length > 0 &&
      told.below.every((step) => "collection" in step)) {
    const parts = told.below.toReversed()
      .map((step) => step.collection === "dict" ? "value" : "element").join(" of every ");
    const name = rule.fallback ? "fallback" : "default";
    const problem = told.brings.length === 1 && told.brings[0] === "number" && rule.type.includes("integer")
      ? "a number with a fractional part" : described(told.brings);
    const message = `The ${name} '${text}' may contain ${problem} here. ` +
      `If it does, the Tease stops with an error at this line. ` +
      `Check that every ${parts} of the ${name} is ${described(rule.type)} first.`;
    return [{ site, code: made.code, message }];
  }
  if (told.error && calls.length > 0 && rule.rule === "store") {
    const verb = elementOf(rule) === null ? "take" : "contain";
    const kinds = [...new Set(calls.flatMap((call) => call.misfits))];
    const message = `${storeSubject(rule, source, site)}, so it cannot ${verb} '${text}', which is ` +
      `${described(kinds)} in ${callsWords(calls, site.file, source)}.` +
      storeFix(rule, kinds, text, site, source, diagnosed);
    return [{ site, code: made.code, message }];
  }
  if (told.fallback !== null && rule.rule === "store" && rule.root?.kind === "let" &&
      rule.steps.length === 0 && told.host === text) {
    const type = typeText(told.takes);
    const fallback = source.text(told.fallback);
    const place = rule.root.name;
    const statement = source.statement(site, site);
    if (type !== null && !type.includes("|") && isLiteral(fallback) &&
        statement !== null && source.text(statement).trimStart().startsWith(`${place} =`)) {
      const message = `${storeSubject(rule, source, site)}, but '${text}' may hold another type here. ` +
        `If it does, the Tease stops with an error at this line. ` +
        `Write 'if ${text} is ${type} { ${place} = ${text} } else { ${place} = ${fallback} }'.`;
      return [{ site, code: made.code, message }];
    }
  }
  const message = `${coreMessage(made, source)}${blockCause(told, text)}`;
  return [{ site, code: made.code, message }];
}

/** `the call on line 4`, `the calls on lines 4 and 7`, each line of another file with that file. */
function callsWords(calls: readonly SourceSite[], from: number, source: MessageSource): string {
  const named = callList(calls, (call) => call.file === from, (call) => source.lineFrom(call, from));
  return calls.length === 1 ? `the call on ${named}` : named;
}

function blockCause({ error, why, decider }: Told, text: string): string {
  if (error || why.word !== "before the block" || decider?.later === true) return "";
  const runs = {
    button: "the button is pressed",
    timer: "its timer expires",
    media: "its media ends or reaches its cue",
  };
  return ` This block runs when ${runs[why.handler]}, and '${text}' may have changed by then, so a check before the block does not count.`;
}

function allowBoth(
  into: Into,
  kinds: readonly ItemTag[],
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  let type = typeText(kinds);
  if (into.form === "place" && into.root !== null && into.root.kind !== "global" && !into.written) {
    for (const step of [...into.steps].reverse()) {
      if (!("collection" in step)) return "";
      if (type !== null) type = collectionText(step.collection, type);
    }
    const how = type === null ? null : declaration(into.root, type, source, diagnosed, "it", `'${into.name}'`);
    if (how !== null) return ` To allow both, ${how}.`;
  }
  return " Use a written union type that allows both.";
}

function eachCallError(told: Told, call: WrongCall, source: MessageSource, diagnosed: Diagnosed): string {
  const { into, site } = told;
  const place = placeWords(into);
  const { takes, misfits } = call;
  const decided = told.deciders.get(call);
  const since = decided === undefined ? "" : ` since ${source.lineFrom(decided, call.file)}`;
  return `In the call on line ${source.line(call)}, ${place} holds ${described(takes)}${since}, ` +
    `so it cannot take '${source.text(site)}' on ${source.lineFrom(site, call.file)}, which is ${described(misfits)}.` +
    allowBoth(into, [...takes, ...misfits], source, diagnosed);
}

function chosenWarning(
  { into, site, takes }: Told,
  { calls, defaulted, brings, optional }: NonNullable<Told["chosen"]>,
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  const text = source.text(site);
  const whole = into.form === "place" && into.path.length === 0;
  const literal = isLiteral(text) && brings.length > 0;
  const from = !literal && whole && calls.length > 0
    ? ` from ${callsWords(calls, site.file, source)}${defaulted ? " and from a default" : ""}`
    : "";
  const subject = into.form === "place" && into.path.length === 1 && into.path[0] === "element"
    ? `The elements of '${into.name}' have the type each call gives them`
    : `${placeWords(into)} has the type each call gives it`;
  const start = `${subject[0]!.toUpperCase()}${subject.slice(1)}, ${described(takes)}${from}, but '${text}'`;
  const stops = takes.filter((kind) => !brings.includes(kind) && !(kind === "number" && brings.includes("integer")));
  const cause = literal && stops.length > 0
    ? `is ${described(brings)}. In a call that gives ${described(stops)}`
    : "may hold another type here. If it does";
  const union: ItemTag[] = [...takes, ...brings];
  if (whole && optional) union.push("null");
  return `${start} ${cause}, the Tease stops with an error at this line.` +
    allowBoth(into, union, source, diagnosed);
}

/** A cell of a literal that goes into no place with a name (`literalCellMessage`). */
function looseCell({ into, takes, site, host }: Told, source: MessageSource): string {
  const text = source.text(site);
  const kinds = takes.filter((kind) => kind !== "null");
  return literalCellMessage({
    name: /^[A-Za-z_]\w*$/.test(text) ? text : null,
    literal: into.form === "literal" ? into.literal : "list",
    kind: kinds.length === 1 && takes.length === 1 ? kinds[0]! : null,
    host,
  });
}

export function refusedWords(into: Into, value: string | null, perCall: boolean): string {
  const name = into.form === "place" ? into.name : null;
  const cell = into.form === "literal" || into.form === "mixed" || (into.form === "place" && into.path.length > 0);
  const place = cell ? `in ${name === null ? "this collection" : `'${name}'`}` : placeWords(into);
  const reason = perCall ? "which has another type in each call" : "whose type it does not know";
  const advice = into.form === "place" && !into.written && into.root !== null && into.root.kind !== "global" &&
    into.root.kind !== "result" ? ` Give '${name}' a written type.` : "";
  return `The type checker cannot check yet whether ${value === null ? "a value" : `'${value}'`} fits ${place}, ${reason}, so this script cannot play.${advice}`;
}

/** A step's name as a sentence writes it, for a store's steps. */
export function storeStep(step: string, above: readonly ItemTag[]): StoreStep {
  if (step !== "element" && step !== "entry") return { property: propertyName(step) };
  return { collection: above.includes("dict") ? "dict" : above.includes("set") ? "set" : "list" };
}
