import type { PlaceId, SourceSite, TypeTerm } from "../../../graph.js";
import { concrete, fits, isExternal, isOpaque, requiredKind } from "../../admission.js";
import { family as oneFamily } from "../../admission/kinds.js";
import { joinParts, joinSteps, keepText } from "../../budget.js";
import type { Consumers } from "../../consumers.js";
import { termAt, typeKinds, typeTags, writtenPart } from "../../contract.js";
import { labelBelow } from "../../contract/labels.js";
import { keyPlace } from "../../definitions.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import { kindsInItsOrder, makeItem, type Item, type ItemTag } from "../../items.js";
import { provedParts } from "../../narrowing/proof-query.js";
import type { ValueConstraint } from "../../program.js";
import {
  elementStep,
  offendingKinds,
  type DiagnosticRule,
  type FallbackRequirement,
} from "../../result.js";
import { conversionCategory } from "../../method-categories.js";
import { error } from "../reports/diagnostics.js";
import { unsettledItem } from "../kinds.js";
import {
  below,
  copiedCheckKinds,
  keyLabel,
  ownSpan,
  quietKinds,
  shownLabel,
  writtenTermOf,
} from "../names.js";
import { obligation, storeRoot, storeWarning, warnGroups } from "../reports/warnings.js";
import { type CanonicalKey } from "../../contract/key-ids.js";
import type { FallbackSource } from "./fallback-source.js";

// A fallback's or a default's kinds against the direct value's, and an unwritten parameter's default (ADR 1.5).

/**
 * A fallback's requirement at each depth, one for its admission and for the check its selection runs: `null`, or the
 * written type of the value it stands in for, compared by type, with a directly receiving union's kinds where that holds
 * them and no guard bears on the left (ADR 0021 rule 7.3), else that value's family (`fallbackFitsAt`, r4-484).
 */
export function fallbackFits(
  walk: Consumers,
  c: ValueConstraint,
  node: FlowNode,
  directAt: (rest: readonly string[]) => readonly Item[],
  value: PlaceId,
  written = false,
  domainAt: ((rest: readonly string[], unknown: boolean) => Domain | null) | null = null,
  source: FallbackSource | null = null,
): void {
  const { contract, program } = walk.pass;
  // the label's recipe: the fallback's own, then one step below it per depth, its text made where a check or a
  // warning there shows it (a label stepped at every depth made k nested `otherwise` k² code units, uncharged, #1433)
  let label = keyLabel(walk, value);
  // (a written source's term one step below per depth, `undefined` for an inferred source, and the requirement decided
  // at the depth above)
  let term: TypeTerm | null | undefined = source?.kind === "written" ? source.term : undefined;
  let above: FallbackRequirement | null = null;
  // (a guard bears on the left, or a `get`'s receiver, where a proof part holds at its read, the query stopped, or its
  // read carries the guard mark, contract.md section 3.2; ruling 67540's final cut takes no eligibility from a proof)
  const left = c.kind === "fallback" ? c.left : c.kind === "get" ? c.receiver : null;
  const guarded =
    left !== null &&
    term !== undefined &&
    (proofHolds(walk, left) ||
      walk.valueItems(left, node, []).some((item) => item.guarded === true) ||
      directAt([]).some((item) => item.guarded === true));
  for (let rest: readonly string[] = []; ; rest = joinSteps(rest, ["element"])) {
    const descend = fallbackFitsAt(
      walk,
      c,
      node,
      directAt,
      domainAt,
      term,
      above,
      source?.forms ?? [],
      guarded,
      value,
      rest,
      written,
      shownLabel(walk, label),
    );
    if (descend === null) return;
    above = descend.requirement;
    program.work.charge("checks");
    if (term !== undefined) term = below(term, "element");
    label = labelBelow(
      label,
      elementStep(
        withoutEmpty(walk.run(contract.contractOfValueAt(value, rest))).map((item) => item.tag),
      ),
    );
  }
}

/** A value's domain at a path (`domainFamily`): its kinds. */
export interface Domain {
  readonly kinds: readonly ItemTag[];
}

/**
 * A fallback's requirement from a domain: the join of the non-null members' families of a direct value's domain at
 * `rest`. An `otherwise` chain's contract is its operands' joined at the path; an unknown makes it unknown. `null` where
 * it gives none: no written or retained type (an unknown read keeps its runtime check), two families or more (the
 * receiving union decides), or only `null`.
 */
export function domainFamily(
  walk: Consumers,
  value: PlaceId,
  rest: readonly string[],
  unknown: boolean,
): Domain | null {
  // (asked only where it can stand for the value: a read of unknown kinds, or a value with a written type there; a
  // known unwritten value, an operator's or a join's, asks nothing, so a chain of them stays linear, #1310)
  // (a copy of a written type: its copied kinds, judged by family as the same value written without a type is, V30
  // §12, ruling 50259)
  const copied = copiedCheckKinds(walk, value, rest);
  if (copied !== null && oneFamily(copied)) return { kinds: copied };
  const term = writtenTermOf(walk, value);
  const written = term !== null && termAt(term, rest) !== null;
  if (!written && !unknown) return null;
  walk.pass.program.work.charge("checks");
  const kinds = quietKinds(walk, value, rest);
  // (its `null` contributes no family: a fallback's check reads a direct value's concrete kinds)
  return kinds === null || !oneFamily(kinds) ? null : { kinds };
}

/**
 * The fallback's check at one path, labelled by `label`, and the requirement it hands its elements. A written source's
 * part (`term`; `null` past it, open) gives its kinds by type and below the top its optionality; a receiving written
 * union holding them adds its own (rule 7.3) unless a guard bears on the left; an open one adds nothing. An inferred
 * source (`undefined`) gives its family (r4-484).
 */
function fallbackFitsAt(
  walk: Consumers,
  c: ValueConstraint,
  node: FlowNode,
  directAt: (rest: readonly string[]) => readonly Item[],
  domainAt: ((rest: readonly string[], unknown: boolean) => Domain | null) | null,
  term: TypeTerm | null | undefined,
  above: FallbackRequirement | null,
  forms: readonly string[],
  guarded: boolean,
  value: PlaceId,
  rest: readonly string[],
  written: boolean,
  label: () => string,
): { readonly requirement: FallbackRequirement | null } | null {
  const { program, contract, definitions } = walk.pass;
  const site = program.ownPlaces[value]?.site;
  if (site === null || site === undefined || !("result" in c)) return null;
  const part = term === undefined ? undefined : term === null ? null : writtenPart(term);
  if (part === null || part?.kinds.length === 0) return null;
  const read = directAt(rest);
  const unsettled = read.some(unsettledItem);
  const domain =
    part !== undefined
      ? part
      : domainAt === null ||
          read.length === 0 ||
          unsettled ||
          read.every((item) => item.tag === "null")
        ? null
        : domainAt(
            rest,
            read.some((item) => item.tag === "unknown"),
          );
  const strict = written || part !== undefined;
  const direct = domain === null ? read : domain.kinds.map((tag) => makeItem(tag));
  const lands = contract.landing(c.result, rest);
  // (after a guarded left an added value keeps the written source's requirement, r4-560, #7438)
  const landing = lands === null || (guarded && lands.added) ? null : lands.term;
  // (the declaration the value lands in directly, where a written type is)
  const root =
    landing === null || rest.length > 0
      ? null
      : ((whole) => (whole === undefined ? null : storeRoot(walk, whole.place)))(
          (definitions.byValue.get(c.result) ?? []).find(
            (d) => d.kind === "whole" && d.path.length === 0,
          ),
        );
  // (after a written source, an open receiving part is no union: it adds no kind and silences nothing, the written
  // requirement alone deciding, design report 66204 clause 3)
  const into =
    part !== undefined && landing !== null && writtenPart(landing) === null ? null : landing;
  const family = (tag: ItemTag): ItemTag => (tag === "integer" ? "number" : tag);
  const directTags = [...new Set(direct.filter(concrete).map((item) => item.tag))];
  if (directTags.length === 0) return null;
  const directFamilies = new Set(directTags.map(family));
  // one domain for the quiet path, the error, the warning and the check: a written type's own kinds, else the family
  const admits = (tag: ItemTag, refs: readonly ItemTag[]): boolean =>
    refs.some((ref) =>
      strict ? tag !== "unknown" && fits(tag, ref, true) : family(tag) === family(ref),
    );
  // the written union the value lands in directly, where it holds the direct kinds: a fallback of its kinds fits too
  const intoTags = into === null ? [] : typeKinds(into);
  const union = into === null ? null : new Set(intoTags.map(family));
  // (r4-484: the receiving union's eligibility comes from the written source's kinds; under a guard on the left, from
  // nothing, as no proof is complete enough to decide it either way, #4667: a fallback only a receiving union, of two
  // kinds or more, could admit there or below is refused by name; one inside the written source's domain, one fitting
  // neither, and a plain written target, decision 66215, stay as they are; a store narrows no `number`, rule 5.2)
  const barred = guarded && part !== undefined && into !== null && typeKinds(into).length > 1;
  if (guarded && part !== undefined && into !== null) {
    // (`null` always fits at the top; an empty collection brings no element; any other item not concrete is opaque)
    const outside = (item: Item): boolean =>
      item.tag === "null"
        ? barred && rest.length > 0 && !part.optional && intoTags.includes("null")
        : item.tag === "empty"
          ? false
          : concrete(item)
            ? barred && !admits(item.tag, directTags) && admits(item.tag, intoTags)
            : unionAdds(term ?? null, into, rest.length > 0);
    if (withoutEmpty(walk.valueItems(value, node, rest)).some(outside)) {
      walk.fallbackRefusals.set(`${site.file}:${site.start}:${site.end}`, {
        site,
        what: "a fallback only its receiving union could admit, after a guarded left, whose proof is not complete enough to decide that union",
      });
      return null;
    }
  }
  const unionHolds = union !== null && !barred && directTags.every((tag) => admits(tag, intoTags));
  // (below the fallback itself an element may be `null` where the written part takes it, or the receiving union does)
  const takesNull =
    rest.length === 0 ||
    ((into === null || intoTags.includes("null")) &&
      (part === undefined || part.optional || (unionHolds && intoTags.includes("null"))));
  const requirement: FallbackRequirement | null =
    term === undefined || term === null
      ? null
      : { takesNull, part: term, receiving: into, holds: unionHolds, above };
  const fitsKind = (tag: ItemTag): boolean =>
    tag === "null" ? takesNull : admits(tag, directTags) || (unionHolds && admits(tag, intoTags));
  const own: ItemTag[] = strict
    ? direct.filter(concrete).map((item) => item.tag)
    : [...directFamilies].flatMap((found): ItemTag[] =>
        found === "number" ? ["integer", "number"] : [found],
      );
  const added = unionHolds
    ? typeTags(into!).filter((tag) => tag !== "null" && tag !== "unknown" && !own.includes(tag))
    : [];
  // (in their one order, #1398: a written type's spelling where nothing beside it adds a kind, the receiving union
  // repeating it included; a family, or a kind the union adds, the table's)
  const joined: ItemTag[] = [...new Set([...own, ...added])];
  const against = kindsInItsOrder(joined, strict ? own : undefined);
  const quiet = quietKinds(walk, value, rest);
  const fallback =
    quiet !== null && quiet.every(fitsKind) ? [] : withoutEmpty(walk.valueItems(value, node, rest));
  const off = fallback.filter((item) => item.tag !== "unknown" && !fitsKind(item.tag));
  const what = c.kind === "fallback" ? "the fallback" : "the default";
  const rule: DiagnosticRule = {
    rule: "fallback",
    fallback: c.kind === "fallback",
    type: against,
    root,
    forms,
    ...(requirement === null ? {} : { requirement }),
  };
  const fitting = fallback.filter((item) => concrete(item) && fitsKind(item.tag));
  // an unknown the fallback may hold is possible: `copy-type` on the fallback against that family, unless a written
  // destination admits `unknown` or the owner is a conversion whose runtime check admits only its result, and `null`
  // where its table lets it (`convertsDefault`): a check of the fallback's own would let any `null` through (rule 7.1)
  const unknowns = fallback.filter((item) => isOpaque(item) || isExternal(item));
  if (unknowns.length > 0 && !(union !== null && union.has("unknown")) && !convertsDefault(c)) {
    warnGroups(unknowns, (item) => storeWarning(walk, site, label(), item, against, rule, fitting));
    walk.boundariesAt(fallback, () => {
      const text = label();
      return obligation(
        "copy-type",
        site,
        text,
        against.map(requiredKind),
        `check ${what} ${text}`,
      );
    });
  }
  if (off.length === 0) {
    // nested literals by their elements
    const kinds = quiet ?? fallback.map((item) => item.tag);
    return (["list", "set", "dict"] as const).some(
      (kind) => directFamilies.has(kind) && kinds.includes(kind),
    )
      ? { requirement }
      : null;
  }
  if (union !== null && union.has("unknown")) return null;
  const element = offendingElement(walk, value, node, rest, fitsKind);
  if (element !== null) {
    if (!walk.wrongCells.has(element.cell))
      error(walk, "written-target", element.site, rule, element.kinds);
  } else if (
    direct.filter(concrete).every((item) => item.cert === "def") &&
    off.every((item) => item.cert === "def") &&
    !fallback.some((item) => concrete(item) && fitsKind(item.tag))
  )
    error(
      walk,
      "written-target",
      site,
      rule,
      off.map((item) => item.tag),
    );
  else
    for (const { item } of offendingKinds(off))
      storeWarning(walk, site, label(), item, against, rule, fitting);
  return null;
}

/**
 * The innermost element of a fallback's literals at `rest` whose kinds are definite and none fits, in source
 * order, with its kinds; `null` at the fallback itself or where no literal holds one.
 */
function offendingElement(
  walk: Consumers,
  value: PlaceId,
  node: FlowNode,
  rest: readonly string[],
  fitsKind: (tag: ItemTag) => boolean,
): {
  readonly cell: PlaceId;
  readonly site: SourceSite;
  readonly kinds: readonly ItemTag[];
} | null {
  const { program } = walk.pass;
  const pending: [PlaceId, FlowNode, number][] = rest.length === 0 ? [] : [[value, node, 0]];
  while (pending.length > 0) {
    const [current, at, index] = pending.pop()!;
    const children = walk.admission.literalChildren(current, rest[index]!);
    for (let position = children.length - 1; position >= 0; position -= 1) {
      program.work.charge("checks");
      const child = children[position]!;
      if (index + 1 < rest.length) pending.push([child.value!, child.node ?? at, index + 1]);
    }
    if (index + 1 < rest.length) continue;
    for (const child of children) {
      program.work.charge("checks");
      const items = withoutEmpty(walk.valueItems(child.value!, child.node ?? at, []));
      if (
        items.length > 0 &&
        items.every((item) => item.cert === "def" && concrete(item)) &&
        !items.some((item) => fitsKind(item.tag))
      ) {
        const site = program.place(child.value!).site;
        return site === null
          ? null
          : { cell: child.value!, site, kinds: items.map((item) => item.tag) };
      }
    }
  }
  return null;
}

/** Each walk's default sources by key and node (`defaultSource`), kept as long as the walk. */
const sources = new WeakMap<
  Consumers,
  Map<string, { readonly key: CanonicalKey; readonly at: FlowNode } | null>
>();

/**
 * The unwritten parameter a read of `key` at `at` reads (`defaultNull`), with the node its value is read at: the
 * parameter itself, or the one whose value reaches the key unchanged and unguarded through whole copies (and a copied
 * literal's fields) with no event between; `null` where none does. Each key and node on the chain kept with the chain's
 * answer (`sources`).
 */
function defaultSource(
  walk: Consumers,
  key: CanonicalKey,
  at: FlowNode,
): { readonly key: CanonicalKey; readonly at: FlowNode } | null {
  const { program, guards } = walk.pass;
  let memo = sources.get(walk);
  if (memo === undefined) sources.set(walk, (memo = new Map()));
  // a loop along the copies, each step memoised with the chain's answer
  const visited: string[] = [];
  let found: { readonly key: CanonicalKey; readonly at: FlowNode } | null = null;
  let next: { readonly key: CanonicalKey; readonly at: FlowNode } | null = { key, at };
  try {
    while (next !== null) {
      const step: { readonly key: CanonicalKey; readonly at: FlowNode } = next;
      next = null;
      const memoKey = joinParts(step.key, step.at.id);
      if (memo.has(memoKey)) {
        found = memo.get(memoKey)!;
        break;
      }
      // a copy cycle leads to no parameter
      keepText(program.work, memoKey.length);
      memo.set(memoKey, null);
      visited.push(memoKey);
      program.work.charge("checks");
      const place = program.place(keyPlace(step.key)).kind;
      if (guards.narrowed(step.key, step.at)) found = null;
      else if (place.kind === "parameter" && walk.pass.contract.keyDepth(step.key) === 0)
        found = place.written === null ? step : null;
      else {
        // (a key in its identity, a wrapper's family's its cursor: its definitions and events through the contract,
        // no text made)
        const reaching = walk.pass.contract.reachingDef(step.key, step.at);
        const copy =
          reaching !== null &&
          reaching.def.kind === "whole" &&
          reaching.def.value !== undefined &&
          reaching.def.how !== "argument" &&
          reaching.def.how !== "parameter default" &&
          walk.pass.contract.eventBetween(step.key, reaching.def.node, step.at) === null;
        // the copy's value at the rest of the path, through its literal's fields
        let value: PlaceId | undefined = copy ? reaching.def.value : undefined;
        for (const part of copy ? reaching.rest : []) {
          const children = value === undefined ? [] : walk.admission.storesAt(value, part);
          value = children.length === 1 ? children[0]!.value : undefined;
          if (value === undefined) break;
        }
        const copied = value === undefined ? null : walk.pass.contract.copiedKey(value);
        found = null;
        if (copied !== null && reaching !== null) next = { key: copied, at: reaching.def.node };
      }
    }
  } catch (error) {
    // a stop inside leaves no step's provisional answer behind
    for (const memoKey of visited) memo.delete(memoKey);
    throw error;
  }
  for (const memoKey of visited) memo.set(memoKey, found);
  return found;
}

/**
 * ADR 1.5: an unwritten parameter's default must suit the body: where the default is `null` and reaches the member
 * access at `site` as its receiver `owner` with no store between, also through copies of the parameter that reach it
 * unchanged and unguarded (`defaultSource`), the access is an error.
 */
export function defaultNull(
  walk: Consumers,
  owner: PlaceId,
  node: FlowNode,
  site: SourceSite,
  member: string,
  use: "read" | "call",
): void {
  const { program, lists, contract } = walk.pass;
  const key = contract.copiedKey(owner);
  const source = key === null ? null : defaultSource(walk, key, program.occNode.get(owner) ?? node);
  if (source === null) return;
  const reaching = lists.reachingDef(source.key, source.at);
  const fallback = walk.pass.summaries.defaultOf(keyPlace(source.key));
  if (
    fallback !== undefined &&
    reaching !== null &&
    reaching.rest.length === 0 &&
    (reaching.def.how === "argument" || reaching.def.how === "parameter default") &&
    lists.eventBetween(source.key, reaching.def.node, source.at) === null
  ) {
    const items = walk.valueRun(fallback.value!, fallback.node, []);
    if (items.length > 0 && items.every((item) => item.tag === "null"))
      error(
        walk,
        "member-read",
        site,
        { rule: "member", receiver: program.textAt(ownSpan(walk, owner, site)), member, use },
        ["null"],
      );
  }
}

/** Whether `c` is a conversion whose runtime check admits as a default only its result, and `null` where it may. */
function convertsDefault(c: ValueConstraint): boolean {
  if (c.kind !== "operation" || c.contract.family !== "conversion") return false;
  const category = conversionCategory(c.contract.name);
  return category?.kind === "converts" && category.checksDefault;
}

/** Whether a proof part holds at the read at `value` (`provedParts`). */
function proofHolds(walk: Consumers, value: PlaceId): boolean {
  const { values } = walk.pass;
  const read = values.provedRead(value);
  if (read === null) return false;
  return walk.solve(provedParts(walk.pass, read, [])).kind === "held";
}

/**
 * Whether a receiving written union, at `into` or a collection level below it, admits a kind, or below the top a
 * `null`, that the written part there does not: what an opaque fallback may bring only by its exception.
 */
// DEPTH: the written terms' collection depth, below `SLICE_DEPTH` in the slice's written types (`annotationOutside`)
function unionAdds(part: TypeTerm | null, into: TypeTerm | null, nested: boolean): boolean {
  if (part === null || into === null) return false;
  const own = writtenPart(part);
  const receiving = writtenPart(into);
  if (own === null || receiving === null) return false;
  if (
    typeKinds(into).length > 1 &&
    (receiving.kinds.some((tag) => !own.kinds.some((ref) => fits(tag, ref, true))) ||
      (nested && receiving.optional && !own.optional))
  )
    return true;
  return (["list", "set", "dict"] as const).some(
    (kind) =>
      own.kinds.includes(kind) &&
      receiving.kinds.includes(kind) &&
      unionAdds(below(part, "element"), below(into, "element"), true),
  );
}
