import { changesCollection } from "../../collector.js";
import type { PlaceId, PlaceKind, SourceSite, TypeTerm } from "../../graph.js";
import type { CorePass } from "../answers.js";
import type { WorkLedger } from "../budget.js";
import { each, steps } from "../charged-iteration.js";
import { EVERY, FRACTION, kindBits, WHOLE, type Allowed } from "../narrowing/kind-bits.js";
import { validity, type Validity } from "../narrowing/validity.js";
import { operatorRow, type Operator } from "../operator-table.js";
import { siteKey, type CoreConstraint } from "../program.js";
import { sourceInventory } from "../region/source-calls.js";
import { retainedModule } from "../retained/retained.js";
import type { Work } from "../solver.js";
import { operatorOf } from "./operations.js";
import { typeKinds, writtenOf } from "./terms.js";

/*
 * #7239: the kinds a place's stores can bring it, per place and level, read from every constraint before any liveness
 * filter, a dead call's argument included. Only the rows `term`, `classify` and `apply` name bring kinds; every other
 * producer, and every value no source grounds, leaves its place incomplete, and incompleteness reaches every place its
 * value flows to.
 */

/** 0: the place's value; 1: the elements of the list or dict it holds. */
export type Level = 0 | 1;

export interface StoredEvidence {
  /** One site introducing a possible fraction (a literal, a written `number`, a division), or `null` if none. */
  readonly widened: SourceSite | null;
  /** Whether a type test's proof at a read (`validity`'s `held`) established a whole number on the way. */
  readonly proved: boolean;
}

export type StoredKinds =
  | { readonly kind: "complete"; readonly kinds: Allowed; readonly evidence: StoredEvidence }
  | { readonly kind: "incomplete" };

/** A slot's flags: a source not known; a host binding's own value, which only a held proof at its read bounds; a proof. */
const INCOMPLETE = 1;
const HOST = 2;
const PROVED = 4;
const NUMERIC = WHOLE | FRACTION;
const LIST = kindBits("list");
const DICT = kindBits("dict");

/** Each slot's end state, by slot (`2 * place + level`). */
interface Saturated {
  readonly kinds: readonly Allowed[];
  readonly flags: readonly number[];
  readonly widened: readonly (SourceSite | null)[];
}

/** How a slot takes kinds from others: a copy, a read through its proof, an owner's element, an operation. */
type Rule =
  | { readonly kind: "copy"; readonly from: number; readonly to: number }
  | {
      readonly kind: "read";
      readonly from: number;
      readonly to: number;
      readonly validity: Validity;
    }
  /** `owners`: the kinds the owner may be for its elements to be what its level 1 holds. */
  | {
      readonly kind: "element";
      readonly owner: PlaceId;
      readonly owners: Allowed;
      readonly to: number;
    }
  | {
      readonly kind: "operation";
      readonly operator: Operator;
      readonly operands: readonly number[];
      readonly site: SourceSite;
      readonly to: number;
    };

const STORED = retainedModule<CorePass, Saturated>("stored-kinds.STORED", "weakMap");
const CALLS = retainedModule<object, readonly (readonly string[] | null)[]>(
  "stored-kinds.CALLS",
  "weakMap",
);

/** What the stores of `place` can bring it at `level`; level 1 is complete only where level 0 is. */
export function* storedKinds(pass: CorePass, place: PlaceId, level: Level): Work<StoredKinds> {
  pass.program.work.charge("indexSteps");
  let saturated = STORED().get(pass);
  if (saturated === undefined) {
    saturated = yield* pass.program.work.sharedStructure(saturate(pass));
    STORED().set(pass, saturated);
  }
  const slot = 2 * place + level;
  if (((saturated.flags[2 * place]! | saturated.flags[slot]!) & (INCOMPLETE | HOST)) !== 0)
    return { kind: "incomplete" };
  return {
    kind: "complete",
    kinds: saturated.kinds[slot]!,
    evidence: {
      widened: saturated.widened[slot]!,
      proved: (saturated.flags[slot]! & PROVED) !== 0,
    },
  };
}

/**
 * The sites of each function's calls as written (`sourceInventory`), by function, `null` for one the view declares
 * nowhere: kept per view of the source, shared by every pass. The original source's, since a call the identity view
 * reads as its argument has no call constraint, so no `CallSite`, to show it.
 */
function writtenCalls(pass: CorePass): readonly (readonly string[] | null)[] {
  const program = pass.program;
  const work = program.work;
  work.charge("indexSteps");
  const known = CALLS().get(program.identity);
  if (known !== undefined) return known;
  const made = work.shared(() => {
    work.charge("indexSteps");
    const inventory = sourceInventory(
      program.identity.source.files.map((file) => file.program),
      work,
    );
    const sites: (readonly string[] | null)[] = [];
    for (const signature of each(work, "indexSteps", program.functions)) {
      const region = program.functionRegion(signature.id);
      if (region === undefined) {
        sites[signature.id] = null;
        continue;
      }
      const keys: string[] = [];
      for (const { call, file } of each(
        work,
        "indexSteps",
        inventory.callsOf(program.identity.sourceOf(region.declaration)),
      ))
        keys.push(siteKey({ file, start: call.span.start.offset, end: call.span.end.offset }));
      sites[signature.id] = keys;
    }
    return sites;
  });
  CALLS().set(program.identity, made);
  return made;
}

/**
 * Every slot's kinds: each place and constraint classed, each read's validity asked, then each rule applied until
 * nothing changes. A slot only grows, and `INCOMPLETE` is its top, so the worklist ends.
 */
function* saturate(pass: CorePass): Work<Saturated> {
  const { program, definitions } = pass;
  const work = program.work;
  work.charge("indexSteps");
  const places = program.ownPlaces;
  const kinds = new Array<Allowed>(2 * places.length).fill(0);
  const flags = new Array<number>(2 * places.length).fill(0);
  const widened = new Array<SourceSite | null>(2 * places.length).fill(null);
  const produced = new Array<boolean>(2 * places.length).fill(false);
  const rules: Rule[] = [];
  const dependents = new Map<number, number[]>();
  // (a written place keeps its written kinds: a store into it is checked against them)
  const strict = new Set<PlaceId>();
  // (per function, the sites of its call constraints, and the functions a call binds an actual of to no formal or twice)
  const viewCalls = new Map<number, string[]>();
  const unbound = new Set<number>();
  const queue: number[] = [];

  const join = (to: number, more: Allowed, how: number, site: SourceSite | null): void => {
    work.charge("indexSteps");
    if ((flags[to]! & INCOMPLETE) !== 0) return;
    const nextKinds = kinds[to]! | more;
    const nextFlags = flags[to]! | how;
    const nextSite = widened[to] ?? ((more & FRACTION) !== 0 ? site : null);
    if (nextKinds === kinds[to] && nextFlags === flags[to] && nextSite === widened[to]) return;
    kinds[to] = nextKinds;
    flags[to] = nextFlags;
    widened[to] = nextSite;
    queue.push(to);
  };
  const seed = (to: number, more: Allowed, how = 0, site: SourceSite | null = null): void => {
    work.charge("indexSteps");
    produced[to] = true;
    join(to, more, how, site);
  };
  const rule = (made: Rule, inputs: readonly number[]): void => {
    work.charge("indexSteps");
    produced[made.to] = true;
    rules.push(made);
    for (const input of each(work, "indexSteps", inputs)) {
      const list = dependents.get(input);
      if (list === undefined) dependents.set(input, [rules.length - 1]);
      else list.push(rules.length - 1);
    }
  };
  const copyLevel = (from: number, to: number): void => {
    work.charge("indexSteps");
    rule({ kind: "copy", from, to }, [from]);
  };
  const copy = (from: PlaceId, to: PlaceId): void => {
    work.charge("indexSteps");
    copyLevel(2 * from, 2 * to);
    copyLevel(2 * from + 1, 2 * to + 1);
  };
  const unknown = (place: PlaceId): void => {
    work.charge("indexSteps");
    seed(2 * place, 0, INCOMPLETE);
    seed(2 * place + 1, 0, INCOMPLETE);
  };

  /** A type as the kinds it brings `place`: numbers, `null`, one level of a list or dict, a literal's cell. */
  const term = (written: TypeTerm, place: PlaceId, site: SourceSite | null): void => {
    work.charge("indexSteps");
    const pending: { readonly type: TypeTerm; readonly level: Level }[] = [
      { type: written, level: 0 },
    ];
    for (const _ of steps(work, "indexSteps", () => pending.length > 0)) {
      const { type, level } = pending.pop()!;
      const slot = 2 * place + level;
      switch (type.kind) {
        case "atom":
          if (type.name === "integer" || type.name === "number" || type.name === "null")
            seed(slot, kindBits(type.name), 0, site);
          else seed(slot, 0, INCOMPLETE);
          if (level === 0) seed(slot + 1, 0);
          break;
        case "list":
        case "dict":
          seed(slot, type.kind === "list" ? LIST : DICT);
          if (level === 0) pending.push({ type: type.element, level: 1 });
          break;
        case "union":
          for (const member of each(work, "indexSteps", type.members))
            pending.push({ type: member, level });
          break;
        case "ref":
          copyLevel(2 * type.place, slot);
          if (level === 0) copyLevel(2 * type.place + 1, slot + 1);
          break;
        case "never":
        case "dynamic":
        case "set":
        case "object":
        case "restricted":
          seed(slot, 0, INCOMPLETE);
          break;
        default: {
          const other: never = type;
          void other;
        }
      }
    }
  };

  for (const place of each(work, "indexSteps", places)) {
    const kind = place.kind;
    switch (kind.kind) {
      case "binding":
      case "parameter":
      case "result":
      case "speakerProperty": {
        // (a host binding's value is one only a held proof bounds, beside any store a script makes into it)
        if (kind.kind === "binding" && kind.declared === "host") {
          seed(2 * place.id, 0, HOST);
          seed(2 * place.id + 1, 0, HOST);
        }
        const written = writtenOf(kind);
        if (written !== null) {
          strict.add(place.id);
          term(written, place.id, place.site);
        } else if (kind.kind === "result" || kind.kind === "speakerProperty") unknown(place.id);
        break;
      }
      case "value":
      case "target":
      case "cell":
        break;
      case "property":
      case "storageKey":
      case "loadView":
        unknown(place.id);
        break;
      default: {
        const other: never = kind;
        void other;
      }
    }
  }

  /** One constraint's rows: what it brings which place, or that it brings none. */
  function* classify(constraint: CoreConstraint): Work<void> {
    work.charge("indexSteps");
    switch (constraint.kind) {
      case "has":
        // (a literal's kinds; any other place's own evidence, a built-in's fixed result among them, is no row)
        if (literal(program.ownPlaces[constraint.place]?.kind))
          term(constraint.type, constraint.place, constraint.site);
        else unknown(constraint.place);
        return;
      case "store": {
        // (#2378: a store into or below a dict's `values` or `keys` goes into nothing)
        const known = definitions.storeTargets.get(constraint.into);
        if (known === null) return;
        const target = known ?? program.targetRoot(constraint.into, true);
        const root = program.occurrenceOf.get(target.root) ?? target.root;
        if (strict.has(root)) return;
        switch (constraint.how) {
          case "elements":
            seed(2 * root + 1, 0, INCOMPLETE);
            return;
          case "initializer":
          case "assignment":
          case "compound":
          case "element":
          case "entry":
          case "property":
          case "parameter default":
          case "loop variable":
          case "start value":
            if (target.path.length === 0) copy(constraint.value, root);
            else if (target.path.length === 1 && target.path[0] === "element")
              copyLevel(2 * constraint.value, 2 * root + 1);
            else seed(2 * root + 1, 0, INCOMPLETE);
            return;
          default: {
            const other: never = constraint.how;
            void other;
            return;
          }
        }
      }
      case "project": {
        const op = program.projOf.get(constraint.into)?.step.op;
        const owners =
          op === "index" || op === "entry" || op === "element"
            ? LIST | DICT
            : op === "iteration"
              ? LIST
              : 0;
        if (owners === 0) seed(2 * constraint.into, 0, INCOMPLETE);
        else
          rule({ kind: "element", owner: constraint.owner, owners, to: 2 * constraint.into }, [
            2 * constraint.owner,
            2 * constraint.owner + 1,
          ]);
        // (an element's own elements are a level this does not keep)
        seed(2 * constraint.into + 1, 0, INCOMPLETE);
        return;
      }
      case "read": {
        const found = yield* validity(pass, constraint.occurrence, []);
        const from = 2 * constraint.binding;
        const to = 2 * constraint.occurrence;
        rule({ kind: "read", from, to, validity: found }, [from]);
        if (found.kind === "clear") copyLevel(from + 1, to + 1);
        else seed(to + 1, 0, INCOMPLETE);
        return;
      }
      case "operation": {
        const operator = operatorOf(constraint);
        const operands: number[] = [];
        for (const operand of each(work, "indexSteps", constraint.arguments))
          operands.push(2 * operand);
        if (
          operator !== null &&
          constraint.receiver === null &&
          constraint.named.length === 0 &&
          arithmetic(operator, operands.length)
        ) {
          const to = 2 * constraint.result;
          rule({ kind: "operation", operator, operands, site: constraint.site, to }, operands);
          seed(to + 1, 0);
        } else unknown(constraint.result);
        // (a method that changes its receiver's elements in place, by the collector's `mutate` rule)
        if (
          constraint.contract.family === "method" &&
          constraint.receiver !== null &&
          changesCollection(constraint.contract.name)
        ) {
          const target = program.targetRoot(constraint.receiver, true);
          const root = program.occurrenceOf.get(target.root) ?? target.root;
          if (!strict.has(root)) seed(2 * root + 1, 0, INCOMPLETE);
        }
        return;
      }
      case "get":
      case "fallback":
      case "load":
        unknown(constraint.result);
        return;
      case "call": {
        const site = program.callSites.get(constraint.result);
        const signature = site?.signature;
        if (site === undefined || signature === undefined) {
          unknown(constraint.result);
          return;
        }
        // (a written result whose kinds are numbers or `null`; any other result is no row)
        const result = program.ownPlaces[signature.result]?.kind;
        const written = result === undefined ? null : writtenOf(result);
        if (written !== null && numericTerm(work, written))
          copy(signature.result, constraint.result);
        else unknown(constraint.result);
        const list = viewCalls.get(constraint.fn);
        if (list === undefined) viewCalls.set(constraint.fn, [siteKey(constraint.site)]);
        else list.push(siteKey(constraint.site));
        // (each actual by the formal it binds, a unit for the call's walk of it and one for its binding; one that binds
        // none, or a formal bound twice, refuses the certificate)
        work.charge("indexSteps", constraint.arguments.length + constraint.named.length);
        const bindings = site.bindings();
        if (bindings === null) unbound.add(constraint.fn);
        else
          for (const { formal, value } of each(work, "indexSteps", bindings))
            if (!strict.has(formal)) copy(value, formal);
        return;
      }
      case "speakerRead":
        unknown(constraint.occurrence);
        return;
      // (an effect whose value a store or a call above brings, or no value at all)
      case "assign":
      case "mutate":
      case "test":
      case "return":
      case "exit":
      case "save":
      case "speakerStore":
      case "knownValue":
        return;
      default: {
        const other: never = constraint;
        void other;
      }
    }
  }

  for (const constraint of each(work, "indexSteps", program.constraints))
    yield* classify(constraint);

  // An unwritten parameter is complete only where each call of its function as written has its call constraint.
  const written = writtenCalls(pass);
  for (const signature of each(work, "indexSteps", program.functions)) {
    const sites = written[signature.id] ?? null;
    const seen = viewCalls.get(signature.id) ?? [];
    let certified = sites !== null && !unbound.has(signature.id) && seen.length === sites.length;
    if (certified) {
      const left = new Set<string>();
      for (const key of each(work, "indexSteps", sites!)) left.add(key);
      for (const key of each(work, "indexSteps", seen)) certified &&= left.delete(key);
    }
    if (!certified)
      for (const parameter of each(work, "indexSteps", signature.parameters))
        if (!strict.has(parameter)) unknown(parameter);
  }

  // A value, a target or an unwritten binding whose elements nothing produces holds what this does not know.
  for (const place of each(work, "indexSteps", places)) {
    const kind = place.kind.kind;
    if (kind !== "value" && kind !== "target" && (kind !== "binding" || strict.has(place.id)))
      continue;
    if (!produced[2 * place.id + 1]) seed(2 * place.id + 1, 0, INCOMPLETE);
  }

  /** What `made` brings its destination from the slots it reads now. */
  const apply = (made: Rule): void => {
    work.charge("indexSteps");
    switch (made.kind) {
      case "copy":
        join(made.to, kinds[made.from]!, flags[made.from]!, widened[made.from]!);
        return;
      case "read": {
        const { from, to, validity: found } = made;
        // (the host's value passes only a held proof at its own read: through a copy it is unknown)
        if (found.kind === "clear")
          join(
            to,
            kinds[from]!,
            (flags[from]! & HOST) !== 0 ? INCOMPLETE : flags[from]!,
            widened[from]!,
          );
        else if (found.kind === "undecided" || (flags[from]! & INCOMPLETE) !== 0)
          join(to, 0, INCOMPLETE, null);
        else {
          // (a proof passes only a whole number it establishes: no fraction in its mask, and exactly the whole numbers
          // left of the source's kinds, or of the host's value; an intersection still empty waits for the source, and
          // one empty at the end holds nothing, which the grounding makes incomplete)
          const seen = found.allowed & ((flags[from]! & HOST) !== 0 ? EVERY : kinds[from]!);
          if ((found.allowed & FRACTION) === 0 && seen === 0) return;
          if ((found.allowed & FRACTION) === 0 && seen === WHOLE) join(to, WHOLE, PROVED, null);
          else join(to, 0, INCOMPLETE, null);
        }
        return;
      }
      case "element": {
        const owner = 2 * made.owner;
        if ((flags[owner]! & (INCOMPLETE | HOST)) !== 0 || (kinds[owner]! & ~made.owners) !== 0)
          join(made.to, 0, INCOMPLETE, null);
        else
          join(
            made.to,
            kinds[owner + 1]!,
            flags[owner + 1]! | (flags[owner]! & PROVED),
            widened[owner + 1]!,
          );
        return;
      }
      case "operation": {
        // (each combination of the operands' numeric kinds by the operator's row, V30 §4: `/` gives a `number`)
        let combinations: ("integer" | "number")[][] = [[]];
        let how = 0;
        let site: SourceSite | null = null;
        for (const operand of each(work, "indexSteps", made.operands)) {
          if ((flags[operand]! & (INCOMPLETE | HOST)) !== 0 || (kinds[operand]! & ~NUMERIC) !== 0) {
            join(made.to, 0, INCOMPLETE, null);
            return;
          }
          how |= flags[operand]! & PROVED;
          if ((kinds[operand]! & FRACTION) !== 0) site ??= widened[operand]!;
          const tags: ("integer" | "number")[] = [];
          if ((kinds[operand]! & WHOLE) !== 0) tags.push("integer");
          if ((kinds[operand]! & FRACTION) !== 0) tags.push("number");
          const longer: ("integer" | "number")[][] = [];
          for (const done of each(work, "indexSteps", combinations))
            for (const tag of each(work, "indexSteps", tags)) longer.push([...done, tag]);
          combinations = longer;
        }
        let result: Allowed = 0;
        for (const combination of each(work, "indexSteps", combinations)) {
          const row = operatorRow(made.operator, combination);
          if (row !== undefined) result |= kindBits(row.result);
        }
        join(made.to, result, (result & ~NUMERIC) !== 0 ? INCOMPLETE : how, site ?? made.site);
        return;
      }
      default: {
        const other: never = made;
        void other;
      }
    }
  };

  let next = 0;
  const drain = (): void => {
    work.charge("indexSteps");
    for (const _ of steps(work, "indexSteps", () => next < queue.length)) {
      const slot = queue[next]!;
      next += 1;
      for (const index of each(work, "indexSteps", dependents.get(slot) ?? []))
        apply(rules[index]!);
    }
  };
  for (const made of each(work, "indexSteps", rules)) apply(made);
  drain();
  // A value no source grounds (a parameter nothing calls, a cycle, an empty list's element) is one this does not know,
  // also where a sibling source brings kinds; only a literal's cell may hold nothing, as `[]` does.
  for (const place of each(work, "indexSteps", places)) {
    const slot = 2 * place.id;
    if (
      place.kind.kind !== "cell" &&
      kinds[slot] === 0 &&
      (flags[slot]! & (INCOMPLETE | HOST)) === 0
    )
      join(slot, 0, INCOMPLETE, null);
  }
  drain();
  return { kinds, flags, widened };
}

/** Whether a place is a literal's value: a number, `null`, a list or a dict written in place. */
function literal(kind: PlaceKind | undefined): boolean {
  return (
    kind?.kind === "value" &&
    (kind.node === "numberLiteral" ||
      kind.node === "nullLiteral" ||
      kind.node === "listLiteral" ||
      kind.node === "dictLiteral")
  );
}

/** Whether every kind a written type allows is a number or `null`. */
function numericTerm(work: WorkLedger, type: TypeTerm): boolean {
  work.charge("indexSteps");
  for (const tag of each(work, "indexSteps", typeKinds(type)))
    if (tag !== "integer" && tag !== "number" && tag !== "null") return false;
  return true;
}

/** Whether `operator` with `count` operands is a sign or one of `+ - * / %`, the operations whose numbers this follows. */
function arithmetic(operator: Operator, count: number): boolean {
  switch (operator) {
    case "neg":
    case "pos":
      return count === 1;
    case "+":
    case "-":
    case "*":
    case "/":
    case "%":
      return count === 2;
    case "<":
    case "<=":
    case ">":
    case ">=":
      return false;
    default: {
      const other: never = operator;
      void other;
      return false;
    }
  }
}
