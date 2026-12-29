import type { TypeTerm } from "../../graph.js";
import type { Admission } from "../admission.js";
import { keep } from "../budget.js";
import { termAt, typeTags } from "../contract/terms.js";
import { onStack, WAITING } from "../explicit-stack.js";
import type { ItemTag } from "../items.js";

// What a written type permits at a path: its open steps, its levels, and the unrestricted parts below it.

/** The part below an unrestricted written part: every kind fits it. */
const OPEN: TypeTerm = { kind: "dynamic", why: "unwritten parts" };

/**
 * The written type a path stands under (V30 §13: `list`, `set`, `dict` and `object` stand for any list, set, dict or
 * object): its term, or below an unrestricted part (an unwritten element, an `object`'s properties, an optional's or a
 * union's member's too) a part whose every kind fits; `null` where the written type does not reach the path. One step
 * at a time, so a path costs its length.
 */
export function permittedAt(
  term: TypeTerm,
  path: { readonly length: number; at(index: number): string | undefined },
): TypeTerm | null {
  let at: TypeTerm | null = term;
  for (let index = 0; index < path.length; index += 1) {
    if (at === null || unrestricted(at)) return at;
    at = permittedStep(at, path.at(index)!);
  }
  return at;
}

/** One step of `permittedAt`: a union is unrestricted below where any of its members is, else read as `termAt` reads it. */
function permittedStep(term: TypeTerm, step: string): TypeTerm | null {
  const own = (at: TypeTerm): TypeTerm | null =>
    unrestricted(at) || (at.kind === "object" && at.properties === null)
      ? OPEN
      : termAt(at, [step]);
  if (term.kind !== "union") return own(term);
  const frames: { readonly union: Extract<TypeTerm, { kind: "union" }>; next: number }[] = [
    { union: term, next: 0 },
  ];
  return onStack(
    frames,
    (frame, below: TypeTerm | null | undefined) => {
      if (below !== undefined && below !== null && unrestricted(below)) return OPEN;
      while (frame.next < frame.union.members.length) {
        const member = frame.union.members[frame.next++]!;
        if (member.kind === "union") {
          frames.push({ union: member, next: 0 });
          return WAITING;
        }
        const found = own(member);
        if (found !== null && unrestricted(found)) return OPEN;
      }
      return termAt(frame.union, [step]);
    },
    WAITING,
  );
}

/** Whether a written part restricts nothing (`typeTags`' `unknown`: an unwritten element, a type the core leaves open). */
export function unrestricted(term: TypeTerm): boolean {
  return typeTags(term).includes("unknown");
}

/**
 * ADR 0021 1.3, V30 §13 and §16 (#1310): what a type an operand's elements have at a path brings into a
 * list join, whose joined list follows a literal's element rule: an unrestricted type (`list`'s elements) leaves the
 * joined list open there and below, whichever operand came first, so no conflict is proved from it; a type that holds
 * only `null` decides nothing, its `null` making the joined list optional; any other type decides by its kinds.
 */
export function joinedDomain(tags: readonly ItemTag[]): "open" | "null" | "kinds" {
  if (tags.includes("unknown")) return "open";
  return tags.every((tag) => tag === "null") ? "null" : "kinds";
}

/**
 * A written type's element levels: the type, its element type, that one's, as deep as the type goes, each
 * one step below the one before (`termAt`), once per type and pass: k copies of a type d levels deep read its levels
 * once, never once per copy and each level from the root (#1194).
 */
export function levelsOf(admission: Admission, term: TypeTerm): readonly TypeTerm[] {
  const known = admission.termLevels.get(term);
  if (known !== undefined) return known;
  const levels = [term];
  for (let at = termAt(term, ["element"]); at !== null; at = termAt(at, ["element"])) {
    admission.work.charge("indexSteps");
    levels.push(at);
  }
  keep(admission.work, levels.length);
  admission.termLevels.set(term, levels);
  return levels;
}

/** Each admission's answers of `leavesPartsOpen`, by written type. */
const OPEN_TERMS = new WeakMap<Admission, Map<TypeTerm, boolean>>();

/**
 * Whether a written type leaves a part of its value open (#1749): it reaches, through union members, collection
 * elements and object properties, an `object` of unknown properties or a kind it does not prove closed (`dynamic`, as a
 * bare `list`'s elements); `atom`, `never` and `restricted` are closed. Once per type and admission, each node charged
 * as it is queued, so a walk that ends early has paid for every node it queued.
 */
export function leavesPartsOpen(admission: Admission, term: TypeTerm | null): boolean {
  if (term === null) return false;
  let known = OPEN_TERMS.get(admission);
  if (known === undefined) OPEN_TERMS.set(admission, (known = new Map()));
  const found = known.get(term);
  if (found !== undefined) return found;
  let open = false;
  const pending: TypeTerm[] = [];
  const queue = (next: TypeTerm): void => {
    admission.work.charge("indexSteps");
    pending.push(next);
  };
  queue(term);
  for (let at = pending.pop(); at !== undefined && !open; at = pending.pop()) {
    switch (at.kind) {
      case "atom":
      case "never":
      case "restricted":
        break;
      case "list":
      case "set":
      case "dict":
        queue(at.element);
        break;
      case "union":
        for (const member of at.members) queue(member);
        break;
      case "object":
        if (at.properties === null) open = true;
        else for (const property of at.properties) queue(property.type);
        break;
      default:
        open = true;
    }
  }
  known.set(term, open);
  return open;
}
