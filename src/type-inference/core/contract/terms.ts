import type { TypeAnnotation } from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import { SPEAKER_TEXT_PROPERTIES } from "../../../speaker-terms.js";
import { VALUE_KIND_NAMES } from "../../../values/value-kinds.js";
import type { PlaceId, PlaceKind, TypeTerm } from "../../graph.js";
import type { Item, ItemTag } from "../items.js";
import { onStack, WAITING } from "../explicit-stack.js";
import { propertyStep, type ValueConstraint } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import type { TypeAt } from "./model.js";

// Written types as terms: their kinds, their term at a path, a value's written type and its default.

/** The kinds a written type gives: each V30 type its own tag, `unknown` for a type the core does not model. */
export function typeTags(term: TypeTerm): ItemTag[] {
  const tags: ItemTag[] = [];
  const pending: TypeTerm[] = [term];
  for (let at = pending.pop(); at !== undefined; at = pending.pop())
    switch (at.kind) {
      case "atom":
        tags.push(at.name);
        break;
      case "list":
      case "set":
      case "dict":
      case "object":
        tags.push(at.kind);
        break;
      case "union":
        for (let index = at.members.length - 1; index >= 0; index -= 1)
          pending.push(at.members[index]!);
        break;
      default:
        tags.push("unknown");
    }
  return tags;
}

/**
 * A written type annotation's kinds in their written order, repeats included (`T?` is `T | null`), as a type test's
 * narrowed kinds keep them (#1398): only a kind's first place decides that spelling (`spelledBy`). One ordered worklist:
 * each node of the annotation and each kind it gives handled once, however deeply its unions and optionals nest (#1558).
 */
export function annotationTags(annotation: TypeAnnotation): ItemTag[] {
  const tags: ItemTag[] = [];
  // (taken from the end: a union's members pushed last first, an optional's `null` below its type, so after it)
  const pending: (TypeAnnotation | "null")[] = [annotation];
  for (let type = pending.pop(); type !== undefined; type = pending.pop()) {
    if (type === "null") {
      tags.push("null");
      continue;
    }
    switch (type.kind) {
      case "namedType":
        tags.push(type.name);
        break;
      case "listType":
        tags.push("list");
        break;
      case "setType":
        tags.push("set");
        break;
      case "dictType":
        tags.push("dict");
        break;
      case "optionalType":
        pending.push("null", type.value);
        break;
      case "unionType":
        for (let at = type.members.length - 1; at >= 0; at -= 1) pending.push(type.members[at]!);
        break;
    }
  }
  return tags;
}

/**
 * `typeTags` once each, in written order: the items a written type stands for, where a repeated member of a union adds
 * no alternative (V30 §13), so a read merging them pays for its kinds, never its written members (#1256).
 */
export function typeKinds(term: TypeTerm): ItemTag[] {
  return [...new Set(typeTags(term))];
}

/**
 * The steps every walk of a written type took (`typeAtPath`), uncharged work no ledger reaches: the work test counts
 * them for #1194's gate (`writtenTypeSteps`).
 */
let typeSteps = 0;

/** The steps the walks of written types took so far in this process (`typeAtPath`): the work test's count, #1194. */
export function writtenTypeSteps(): number {
  return typeSteps;
}

/** Steps read by position: an array's, or a cursor's path's as its record keeps them (`PathSteps`). */
export interface StepRead {
  readonly length: number;
  at(index: number): string | undefined;
}

/** The written type at `path`, a step at a time: no copy of the path's rest per step (#1194). */
export function typeAtPath(term: TypeTerm, path: readonly string[]): TypeAt | null {
  const at = typeAtStep(term, path, 0);
  return at === null || "term" in at ? at : { place: at.place, rest: path.slice(at.below) };
}

/** `typeAtPath` read by position: a ref's rest as the step it starts at. */
function typeAtStep(term: TypeTerm, path: StepRead, from: number): TypeAtStep {
  const frames: TypeAtFrame[] = [{ term, from, union: null }];
  return onStack(
    frames,
    (frame, member: TypeAtStep | undefined) => {
      if (frame.union === null) {
        let at = frame.term;
        let index = frame.from;
        for (; index < path.length; index += 1) {
          typeSteps += 1;
          if (at.kind === "union") break;
          const step = path.at(index)!;
          let below: TypeTerm;
          if ((at.kind === "list" || at.kind === "set" || at.kind === "dict") && step === "element")
            below = at.element;
          else if (at.kind === "object" && at.properties !== null) {
            const property = at.properties.find(
              (candidate) => propertyStep(candidate.name) === step,
            );
            if (property === undefined) return null;
            below = property.type;
          } else return null;
          if (below.kind === "ref") return { place: below.place, below: index + 1 };
          at = below;
        }
        if (at.kind !== "union" || index === path.length) return { term: at };
        frame.union = { members: at.members, from: index, found: [], next: 0 };
      } else if (member !== undefined && member !== null) frame.union.found.push(member);
      const union = frame.union;
      if (union.next < union.members.length) {
        frames.push({ term: union.members[union.next++]!, from: union.from, union: null });
        return WAITING;
      }
      const { found } = union;
      if (found.length === 1) return found[0]!;
      const terms = found.flatMap((each) => ("term" in each ? [each.term] : []));
      if (found.length > 1 && terms.length === found.length)
        return { term: { kind: "union", members: terms } };
      return null;
    },
    WAITING,
  );
}

type TypeAtStep =
  { readonly term: TypeTerm } | { readonly place: PlaceId; readonly below: number } | null;

interface TypeAtFrame {
  readonly term: TypeTerm;
  readonly from: number;
  union: {
    readonly members: readonly TypeTerm[];
    readonly from: number;
    readonly found: Exclude<TypeAtStep, null>[];
    next: number;
  } | null;
}

/** The term of a written type at a path, when the path stays in the written type. */
export function termAt(term: TypeTerm, path: StepRead): TypeTerm | null {
  const at = typeAtStep(term, path, 0);
  return at !== null && "term" in at ? at.term : null;
}

/**
 * What a fallback's written part takes (#3790): its kinds but `null`, once each in their written order (`typeKinds`),
 * and whether it takes `null`; `null` for an open part, which takes every value (V30 §13).
 */
export function writtenPart(
  term: TypeTerm,
): { readonly kinds: readonly ItemTag[]; readonly optional: boolean } | null {
  const tags = typeKinds(term);
  if (tags.includes("unknown")) return null;
  return { kinds: tags.filter((tag) => tag !== "null"), optional: tags.includes("null") };
}

/** The written type of a place, when it has one. */
export function writtenOf(kind: PlaceKind): TypeTerm | null {
  return kind.kind === "binding" ||
    kind.kind === "parameter" ||
    kind.kind === "result" ||
    kind.kind === "speakerProperty"
    ? kind.written
    : null;
}

/**
 * What a place keeps at the path of a choice's answer whose text may be a dict's key (`Item.dictKey`): the other
 * buttons' kind alone, as the store's check stops at the key, but for a written type that takes text, and for a
 * parameter or result without one, which holds what each call gives it, unchecked.
 */
export function landedKeys(
  items: readonly Item[],
  kind: PlaceKind,
  path: () => StepRead,
): readonly Item[] {
  if (kind.kind === "value" || !items.some((item) => item.dictKey === true)) return items;
  const written = writtenOf(kind);
  const term = written === null ? null : termAt(written, path());
  const taken =
    term === null
      ? written === null && (kind.kind === "parameter" || kind.kind === "result")
      : typeKinds(term).some((tag) => tag === "string" || tag === "unknown");
  const others = items.filter((item) => item.dictKey !== true);
  return !taken && others.some(({ tag }) => !["empty", "unknown", "null"].includes(tag))
    ? others
    : items.map(({ dictKey: _landed, ...item }) => item);
}

/** Whether a place holds a speaker's name or title, whose setter takes only what `${...}` shows (V30 §16). */
export function isSpeakerText(kind: PlaceKind): boolean {
  return (
    (kind.kind === "speakerProperty" || kind.kind === "speakerProperties") &&
    SPEAKER_TEXT_PROPERTIES.has(kind.name)
  );
}

/**
 * Whether a default is the literal `null` in the analysis's view: written as such, in parentheses or as an identity
 * call's argument (r4-452).
 */
export function literalNull(program: AnalysisInput, fallback: PlaceId): boolean {
  const site = program.ownPlaces[fallback]?.site ?? null;
  const expression = site === null ? undefined : program.exprAt(site)?.expression;
  return expression !== undefined && unwrap(expression).kind === "nullLiteral";
}

/** The value of a built-in call's `default:` argument, not a parameter's default (`DefinitionIndex.defaultOf`). */
export function defaultOf(c: ValueConstraint): PlaceId | undefined {
  return "named" in c ? c.named.find((argument) => argument.name === "default")?.value : undefined;
}

/** Whether `fallback` is a `fromJson`'s `default:` value. */
export function parsesDefault(program: AnalysisInput, fallback: PlaceId): boolean {
  for (const consumer of program.consumersOf.get(fallback) ?? []) {
    const c = consumer.kind === "part" ? program.opOf.get(consumer.result) : undefined;
    if (c?.kind === "operation" && defaultOf(c) === fallback)
      return c.contract.family === "conversion" && c.contract.name === "fromJson";
  }
  return false;
}

/** A conversion's result as a value kind. */
export function conversionKind(result: string): ItemTag {
  const kind = VALUE_KIND_NAMES.find((candidate) => candidate === result);
  if (kind === undefined) throw new Error(`A conversion gives no value kind '${result}'.`);
  return kind;
}

/** The steps one level below a written type: a collection's `element`, an object type's written properties. */
export function writtenSteps(term: TypeTerm): ReadonlySet<string> {
  const steps = new Set<string>();
  for (const member of term.kind === "union" ? term.members : [term])
    if (member.kind === "list" || member.kind === "set" || member.kind === "dict")
      steps.add("element");
    else if (member.kind === "object")
      for (const property of member.properties ?? []) steps.add(propertyStep(property.name));
  return steps;
}

/**
 * Whether a parameter's written type spells every part of its value, so the type answers its reads in the body
 * (docs/specifications/type-inference-accepted-record/contract.md#r4-458): every level has a kind, none is `unknown`,
 * an `object` without written properties or a named type, and none lies deeper than 8 steps. Otherwise its transfers
 * answer it as a whole, and its reads carry the transfer mark (`untyped-mark.ts`).
 */
export function spellsEveryPart(term: TypeTerm): boolean {
  const pending: { readonly term: TypeTerm; readonly depth: number }[] = [{ term, depth: 0 }];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    const tags = typeTags(at.term);
    if (at.depth > 8 || tags.length === 0 || tags.includes("unknown")) return false;
    for (const member of at.term.kind === "union" ? at.term.members : [at.term])
      if (member.kind === "ref" || (member.kind === "object" && member.properties === null))
        return false;
    for (const step of writtenSteps(at.term)) {
      const below = termAt(at.term, [step]);
      if (below === null) return false;
      pending.push({ term: below, depth: at.depth + 1 });
    }
  }
  return true;
}
