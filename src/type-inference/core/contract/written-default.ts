import type { PlaceId, TypeTerm } from "../../graph.js";
import type { CorePass } from "../answers.js";
import type { DefinitionIndex } from "../definitions.js";
import { makeItem, REASON, spelledBy, type Item, type ItemTag } from "../items.js";
import { conversionCategory } from "../method-categories.js";
import { propertyStep } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";
import { unknownItem } from "./kinds.js";
import { defaultOf, typeTags, writtenOf } from "./terms.js";

// A typed parse's or load's default read by its written type (ADR 0021 rule 2.6, "its default's type"; #1072):
// the rule (`writtenDefault`) and the index of program facts it reads. A variable with a written type gives that type,
// whatever value it holds at the call: no narrowing at the read (rules 5.1, 5.2) enters it.

/** What a value is to the rule: the written type at a read of a written binding, a literal with parts, or nothing. */
type Start = { readonly term: TypeTerm } | { readonly literal: PlaceId } | null;

/**
 * A written type's kinds at one path into it, as `typeAtPath` then `typeKinds` give them: `null` where the path leaves
 * the written type or reaches another place's type. Its paths one step longer by their step. `open` where the type says
 * nothing about the level (#4923): an unwritten element, and, with `fieldsOpen`, for a load each property of an `object`
 * in a collection's element, which a stored element that fits keeps as it is (V30 §25); every level below one is open.
 */
interface KindsAt {
  readonly kinds: readonly ItemTag[] | null;
  readonly open: boolean;
  readonly fieldsOpen: boolean;
  readonly below: ReadonlyMap<string, KindsAt>;
}

/** A written type's kinds at a level (`KindsAt`), or `open` where it says nothing about the level. */
type LevelKinds = readonly ItemTag[] | "open" | null;

/** A literal's cells at one step: their written types, each once, and the literals among them, each once. */
interface Cells {
  readonly terms: readonly TypeTerm[];
  readonly literals: readonly PlaceId[];
}

/**
 * The facts of a program the rule reads, built once per pass from syntax alone, before anything is solved: for each
 * typed default, what it starts as, through unwritten bindings' start values; for each literal it reaches, its cells
 * at each step. It holds no answer of the analysis, so it is the same in every mode, order and budget, and its charge
 * (each binding followed, each step and cell entered) is paid where it is built, never by the demand that reads it.
 * A program with no typed default that reads a binding or is a literal builds nothing.
 */
export class WrittenDefaults {
  readonly #starts = Retained.map<PlaceId, Start>("WrittenDefaults.starts");
  /** Each written type a start gives, by its kinds at every path into it (`kindsOf`). */
  readonly #kinds = Retained.map<TypeTerm, KindsAt>("WrittenDefaults.kinds");
  /** Per literal, its cells by step; `null` where a cell gives nothing. */
  readonly #cells = Retained.map<PlaceId, Map<string, Cells | null>>("WrittenDefaults.cells");
  /** Each `load`'s default occurrence: its reader matches a stored element whole, where JSON's reads its named fields. */
  readonly #loadDefaults = Retained.set<PlaceId>("WrittenDefaults.loadDefaults");

  public constructor(program: AnalysisInput, definitions: DefinitionIndex) {
    const pending: PlaceId[] = [];
    const enter = (value: PlaceId): Start => {
      const start = this.#startOf(program, definitions, value);
      if (start !== null && "literal" in start && !this.#cells.has(start.literal)) {
        this.#cells.set(start.literal, Retained.map("WrittenDefaults.cells[]"));
        pending.push(start.literal);
      }
      return start;
    };
    for (const c of program.constraints) {
      const fallback =
        c.kind === "load"
          ? (c.fallback ?? undefined)
          : c.kind === "operation" &&
              c.contract.family === "conversion" &&
              conversionCategory(c.contract.name)?.kind === "parses"
            ? defaultOf(c)
            : undefined;
      if (fallback !== undefined) enter(fallback);
      if (fallback !== undefined && c.kind === "load") this.#loadDefaults.add(fallback);
    }
    // (literals in a worklist, each entered once: a deeply nested default recurses nowhere)
    // (a step's cells gathered in place, so a step two of a literal's cells share is never copied)
    type Gathered = {
      readonly terms: Set<TypeTerm>;
      readonly literals: Set<PlaceId>;
      found: boolean;
    };
    for (let literal = pending.pop(); literal !== undefined; literal = pending.pop()) {
      const gathered = new Map<string, Gathered>();
      for (const has of program.hasOf.get(literal) ?? [])
        for (const [step, cell] of cellSteps(has.type)) {
          program.work.charge("indexSteps");
          const at = gathered.get(step) ?? { terms: new Set(), literals: new Set(), found: true };
          gathered.set(step, at);
          if (!at.found) continue;
          for (const d of definitions.cellDefs.get(cell) ?? []) {
            program.work.charge("indexSteps");
            const start = d.value === undefined ? null : enter(d.value);
            if (start === null) at.found = false;
            else if ("term" in start) at.terms.add(start.term);
            else at.literals.add(start.literal);
          }
          if (at.terms.size + at.literals.size === 0) at.found = false;
        }
      const steps = this.#cells.get(literal)!;
      for (const [step, { terms, literals, found }] of gathered)
        steps.set(step, found ? { terms: [...terms], literals: [...literals] } : null);
    }
    // (#1072: registered once built, so the plain data it holds is sealed when the first run ends)
    Retained.owner(this, "WrittenDefaults");
  }

  /** What a value starts as (`Start`), through unwritten bindings' start values, each binding followed once. */
  #startOf(program: AnalysisInput, definitions: DefinitionIndex, value: PlaceId): Start {
    const known = this.#starts.get(value);
    if (known !== undefined) return known;
    let start: Start = program.hasOf.has(value) ? { literal: value } : null;
    // (a chain of copies, followed in a loop; each read on it given the chain's end; a binding met twice ends it)
    const reads: PlaceId[] = [value];
    const met = new Set<PlaceId>();
    for (let binding = program.occurrenceOf.get(value); binding !== undefined;) {
      program.work.charge("indexSteps");
      if (met.has(binding)) {
        start = null;
        break;
      }
      met.add(binding);
      const written = writtenOf(program.place(binding).kind);
      if (written !== null) {
        if (!this.#kinds.has(written)) this.#kinds.set(written, kindsOf(program, written));
        start = { term: written };
        break;
      }
      const d = definitions.declOf.get(binding);
      if (
        d === undefined ||
        d.how !== "initializer" ||
        d.kind !== "whole" ||
        d.path.length > 0 ||
        d.value === undefined
      ) {
        start = null;
        break;
      }
      const known = this.#starts.get(d.value);
      if (known !== undefined) {
        start = known;
        break;
      }
      reads.push(d.value);
      start = program.hasOf.has(d.value) ? { literal: d.value } : null;
      binding = program.occurrenceOf.get(d.value);
    }
    for (const read of reads) this.#starts.set(read, start);
    return start;
  }

  /** What a default starts as; `null` for one the index did not enter. */
  public start(value: PlaceId): Start {
    return this.#starts.get(value) ?? null;
  }

  /** A literal's cells at `step`; `null` where it has none or one gives nothing. */
  public cells(literal: PlaceId, step: string): Cells | null {
    return this.#cells.get(literal)?.get(step) ?? null;
  }

  /**
   * The kinds of a written type a start gave, at `rest` from its step `from` on (`KindsAt`), the fields of an `object` in
   * an element open where `fields` says, each step down charged to `work` (#2403: a demand's path is as long as its
   * source makes it).
   */
  public kindsAt(
    term: TypeTerm,
    rest: readonly string[],
    from: number,
    fields: boolean,
    work: AnalysisInput["work"],
  ): LevelKinds {
    let at = this.#kinds.get(term);
    if (at === undefined)
      throw new Error("A written default's type was read before the index held its kinds.");
    for (let index = from; index < rest.length && !at.open; index += 1) {
      work.charge("invSteps");
      const step = rest[index]!;
      const below: KindsAt | undefined = at.below.get(step);
      if (below === undefined) return fields && at.fieldsOpen && step !== "element" ? "open" : null;
      at = below;
    }
    return at.open ? "open" : at.kinds;
  }

  public isLoadDefault(fallback: PlaceId): boolean {
    return this.#loadDefaults.has(fallback);
  }
}

/**
 * A written type's kinds at every path into it, as `typeAtStep` reads them: a union taken apart into its members in
 * written order, whose terms one step on are the next path's; a step one member lacks drops that member, and a step to
 * another place's type (`ref`) leaves every path through it without kinds. Each term is entered once, charged
 * `indexSteps` where the index is built (#2403). A worklist: a deep type recurses nowhere.
 */
function kindsOf(program: AnalysisInput, term: TypeTerm): KindsAt {
  type Node = {
    kinds: readonly ItemTag[] | null;
    open: boolean;
    fieldsOpen: boolean;
    below: Map<string, KindsAt>;
  };
  const node = (): Node => ({
    kinds: null,
    open: false,
    fieldsOpen: false,
    below: Retained.map("WrittenDefaults.kinds.below"),
  });
  const root = node();
  const pending: {
    readonly node: Node;
    readonly parts: readonly TypeTerm[];
    readonly ref: boolean;
    /** Whether the path reaches the level through a collection's element. */
    readonly element: boolean;
  }[] = [{ node: root, parts: [term], ref: false, element: false }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.ref) continue;
    // (the parts with their unions taken apart, in written order)
    const terms: TypeTerm[] = [];
    const open = [...next.parts].reverse();
    for (let part = open.pop(); part !== undefined; part = open.pop()) {
      program.work.charge("indexSteps");
      if (part.kind === "union")
        for (let at = part.members.length - 1; at >= 0; at -= 1) open.push(part.members[at]!);
      else terms.push(part);
    }
    if (terms.length === 0) continue;
    next.node.kinds = [...new Set(terms.flatMap(typeTags))];
    if (terms.some((at) => at.kind === "dynamic" && at.why === "unwritten parts")) {
      next.node.open = true;
      continue;
    }
    const steps = new Map<string, { parts: TypeTerm[]; ref: boolean }>();
    const add = (step: string, below: TypeTerm): void => {
      const at = steps.get(step) ?? { parts: [], ref: false };
      if (below.kind === "ref") at.ref = true;
      else at.parts.push(below);
      steps.set(step, at);
    };
    for (const at of terms)
      if (at.kind === "list" || at.kind === "set" || at.kind === "dict") add("element", at.element);
      else if (at.kind === "object" && at.properties !== null) {
        // (a property's first entry only, as `typeAtStep` finds it)
        const seen = new Set<string>();
        for (const property of at.properties) {
          const step = propertyStep(property.name);
          if (!seen.has(step)) add(step, property.type);
          seen.add(step);
        }
      } else if (at.kind === "object" && next.element) next.node.fieldsOpen = true;
    for (const [step, { parts, ref }] of steps) {
      const below = node();
      next.node.below.set(step, below);
      pending.push({ node: below, parts, ref, element: next.element || step === "element" });
    }
  }
  return root;
}

/** The steps of a literal's own type to its cells: a collection's `element`, an object's properties. */
function cellSteps(type: TypeTerm): [string, PlaceId][] {
  if (type.kind === "list" || type.kind === "set" || type.kind === "dict")
    return type.element.kind === "ref" ? [["element", type.element.place]] : [];
  if (type.kind !== "object") return [];
  return (type.properties ?? []).flatMap((property): [string, PlaceId][] =>
    property.type.kind === "ref" ? [[propertyStep(property.name), property.type.place]] : [],
  );
}

/**
 * long-comment -- the admitted forms are a closed set by decision, and the charge per literal, reference, type and step
 * is a contract the work limit rests on; neither can be read from the code in one place.
 * A typed parse's or load's default at `rest` by its written type, from the index's program facts
 * (`WrittenDefaults`); `null` where its syntax gives none, and the default's demands (`dk`, `vdk`) then read the value
 * it holds at the call. The forms it admits, a closed set:
 * - a read of a binding or parameter with a written type: that type at the level, whatever value it holds there; where
 *   the type says nothing about the level (`KindsAt`'s `open`), an unknown from outside, for the default itself only;
 * - a read of an unwritten binding whose declaration has a start value: that value, at the same level;
 * - a list, set, dict or object literal above the level: its cells at the next step, which all give the same kinds.
 * Anything else gives `null`: another expression, a binding without a start value (a loop variable, an unwritten
 * parameter), a step the written type does not reach, an open level reached through a copy or a cell (which carries
 * the type the value has in its source, V30 §12, ADR 0021 rule 1.3), another level whose kinds hold `unknown`, cells
 * that disagree or a literal without cells. It charges a unit for each literal it enters at a level, each reference
 * to a literal it follows from there, each written type it meets at a level, however many of one literal's cells hold
 * it, and each step it reads that type down. One item per kind, spelled as written (#1398) and certain.
 */
export function writtenDefault(
  pass: CorePass,
  fallback: PlaceId,
  rest: readonly string[],
): readonly Item[] | null {
  const { program, writtenDefaults } = pass;
  const start = writtenDefaults.start(fallback);
  if (start === null) return null;
  // (rule 6.2: the default itself, a read of the written variable, gives the type where it is open)
  const binding = program.occurrenceOf.get(fallback);
  const direct = binding !== undefined && writtenOf(program.place(binding).kind) !== null;
  const fields = writtenDefaults.isLoadDefault(fallback);
  // (the kinds every written type met gives, each read from the level it is met at)
  const met: { kinds: LevelKinds } = { kinds: null };
  const meet = (term: TypeTerm, level: number, opens: boolean): boolean => {
    program.work.charge("invSteps");
    const own = writtenDefaults.kindsAt(term, rest, level, fields, program.work);
    if (own === null || (own === "open" ? !opens : own.includes("unknown"))) return false;
    const kinds = met.kinds;
    if (
      kinds !== null &&
      (own === "open" || kinds === "open"
        ? own !== kinds
        : own.length !== kinds.length || own.some((tag, i) => tag !== kinds[i]))
    )
      return false;
    met.kinds = own;
    return true;
  };
  if ("term" in start) {
    if (!meet(start.term, 0, direct)) return null;
  } else {
    let literals = new Set<PlaceId>([start.literal]);
    for (let level = 0; literals.size > 0; level += 1) {
      if (level === rest.length) return null;
      const below = new Set<PlaceId>();
      for (const literal of literals) {
        program.work.charge("invSteps");
        const cells = writtenDefaults.cells(literal, rest[level]!);
        if (cells === null) return null;
        for (const term of cells.terms) if (!meet(term, level + 1, false)) return null;
        // (each reference charged: literals of one level can share the literals below them, #2403)
        for (const each of cells.literals) {
          program.work.charge("invSteps");
          below.add(each);
        }
      }
      literals = below;
    }
  }
  const { kinds } = met;
  if (kinds === null) return null;
  if (kinds === "open") return [unknownItem(REASON.external)];
  const spelled = spelledBy(kinds);
  return kinds.map((tag) => makeItem(tag, null, { cert: "def", ...spelled }));
}
