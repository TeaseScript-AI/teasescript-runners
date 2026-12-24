import type { PlaceId, SourceSite } from "../../graph.js";
import type { Admission } from "../admission.js";
import type { CorePass } from "../answers.js";
import { keptSlice } from "../budget.js";
import { operandsOf } from "../carriers.js";
import { defaultOf, termAt, typeTags } from "../contract.js";
import { SELECTED_TEXT, SELECTED_VALUE, sortCost, type Definition } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import { writerKey, type IngressNode, type ItemTag, type Writer } from "../items.js";
import { conversionCategory, measuresLength } from "../method-categories.js";
import { concrete, measuredKinds } from "./kinds.js";
import type { IngressStop, Landing, LandingIndex, Stop, Via, ViaChain } from "./model.js";
import { compareKeys, contributionSite, OWN_ROLES, stopsOf, TYPED_ROLES } from "./walk.js";

interface LandingMemos {
  /** Per provenance node, the ingresses its leaves name (`resolve`). */
  readonly nodeIngresses: Map<IngressNode, ReadonlySet<PlaceId>>;
  /** Per call's result, its `typedCallKinds` answer, once per call. */
  readonly typedCallKindsByResult: Map<
    PlaceId,
    { readonly label: string; readonly tags: readonly ItemTag[] } | null
  >;
  landings: LandingIndex | null;
}

/** Each admission's landing memos, kept as long as the admission (a pass's). */
const LANDING_MEMOS = new WeakMap<Admission, LandingMemos>();

function landingMemosOf(admission: Admission): LandingMemos {
  let known = LANDING_MEMOS.get(admission);
  if (known === undefined)
    LANDING_MEMOS.set(
      admission,
      (known = { nodeIngresses: new Map(), typedCallKindsByResult: new Map(), landings: null }),
    );
  return known;
}

/**
 * Every store, add and transfer landing admission does not reject walked once (`stopsOf`), then each operation's own
 * read as its own landing; each ingress stop recorded by its store, or as an own read. Built once per pass. A store in
 * dead code and a dead call's argument for a written parameter are walked too: their boundaries are against the
 * destination's admitted type, as live code's (a written type is no flow fact).
 */
export function landingIndex(admission: Admission): LandingIndex {
  const memos = landingMemosOf(admission);
  if (memos.landings !== null) return memos.landings;
  const { program, definitions, lists } = admission.pass;
  const byStore = new Map<Definition, IngressStop[]>();
  const byIngress = new Map<PlaceId, Landing>();
  const entry = (ingress: PlaceId): Landing => {
    let found = byIngress.get(ingress);
    if (found === undefined) byIngress.set(ingress, (found = { stores: new Set(), own: false }));
    return found;
  };
  // the ingress a stop is, or reads through projections of it (a member of it); a length of an owner that is surely
  // a text or a collection is derived, no member of its external data, an object's own `length` one
  const ingressOf = (value: PlaceId): PlaceId | null => {
    let at = value;
    while (!definitions.ingress.has(at)) {
      program.work.charge("indexSteps");
      const projection = program.projOf.get(at);
      if (projection === undefined) return null;
      if (projection.step.op === "length" && measured(admission, projection.owner)) return null;
      at = projection.owner;
    }
    return at;
  };
  // long-comment -- invariant: why each row is walked once, and why a typed default's host data is its call's
  // the own reads some walk reached through its own row (never walked again as their own landing), and per
  // row of a walk (its carrier and operand) whether it or a row outside it is an own row, and the innermost typed
  // default's call at or outside it: each row once, so a stop costs only the rows no stop before it went through
  // (each value has one syntactic parent, so a row's outer rows are the same in every stop through it)
  // host data in the default of a `load` or `fromJson` of an inferred place typed by that
  // default (its kinds definite) is the call's: the boundary at the call validates the loaded value, so the default
  // owes no own read; a default without definite kinds types nothing, its read an own read as any; the innermost
  // such call
  const reached = new Set<PlaceId>();
  const rows = new Map<string, { readonly own: boolean; readonly call: PlaceId | null }>();
  const rowOf = (
    via: ViaChain | null,
  ): { readonly own: boolean; readonly call: PlaceId | null } => {
    const rowKey = (level: Via): string => `${level.value}:${level.operand}`;
    // (the rows no stop before went through, from the innermost out)
    const fresh: Via[] = [];
    let at = via;
    for (; at !== null && !rows.has(rowKey(at.level)); at = at.outer) {
      program.work.charge("indexSteps");
      fresh.push(at.level);
    }
    let row = at !== null ? rows.get(rowKey(at.level))! : { own: false, call: null };
    for (let index = fresh.length - 1; index >= 0; index -= 1) {
      const level = fresh[index]!;
      if (OWN_ROLES.has(level.role)) reached.add(level.operand);
      row = {
        own: row.own || OWN_ROLES.has(level.role),
        call: TYPED_ROLES.has(level.role)
          ? typedByDefault(admission, level.value)
            ? level.value
            : null
          : row.call,
      };
      rows.set(rowKey(level), row);
    }
    return row;
  };
  const walk = (
    value: PlaceId,
    node: FlowNode,
    found: (stop: Stop, ingress: PlaceId, own: boolean) => void,
  ): void => {
    const stops = stopsOf(admission, value, node, admission.pass.program.work.stopped === null);
    for (const map of [stops.written, stops.values, stops.literals])
      for (const list of map.values())
        for (const stop of list) {
          program.work.charge("indexSteps");
          const row = rowOf(stop.via);
          const own = row.own;
          const ingress = lengthAt(admission, stop.value, stop.strip)
            ? null
            : ingressOf(stop.value);
          if (ingress === null) continue;
          const call = own ? row.call : null;
          if (call !== null) entry(ingress).call = call;
          else found(stop, ingress, own);
        }
  };
  for (const d of [
    ...definitions.storeDefs,
    ...definitions.transferDefs,
    ...[...definitions.deadArguments.values()].flat(),
  ]) {
    if ((d.kind !== "whole" && d.kind !== "add") || d.value === undefined) continue;
    if (!lists.kept(d)) continue;
    walk(d.value, d.node, (stop, ingress, own) => {
      if (own) {
        entry(ingress).own = true;
        return;
      }
      const site = program.ownPlaces[ingress]?.site;
      if (site === null || site === undefined) return;
      entry(ingress).stores.add(d);
      let list = byStore.get(d);
      if (list === undefined) byStore.set(d, (list = []));
      const property = stop.path.findIndex((step) => step !== "element");
      list.push({
        ingress,
        d,
        path: stop.path,
        recordPath: property < 0 ? stop.path : keptSlice(admission.work, stop.path, 0, property),
        key: stop.key,
        site,
        reads: program.ownPlaces[stop.value]?.site ?? site,
        contribution: contributionSite(admission, stop, d),
        // (a loop variable's place takes its domain from the iterable, never inline: the store check beside the
        // boundary)
        whole:
          d.how !== "loop variable" &&
          ingress === stop.value &&
          stop.strip.every((step) => step === SELECTED_VALUE || step === SELECTED_TEXT),
      });
    });
  }
  // an operation's own read is an own read wherever it stands: one no walk reached is its own landing, the
  // outermost first, so a nested own read its enclosing one's walk reaches is walked once (not for some stores' stops)
  const owns: { readonly operand: PlaceId; readonly site: SourceSite }[] = [];
  for (const carrier of [...program.projOf.keys(), ...program.opOf.keys()])
    for (const { operand, own } of operandsOf(program, carrier)) {
      program.work.charge("indexSteps");
      const site = own ? program.ownPlaces[operand]?.site : null;
      if (site !== null && site !== undefined) owns.push({ operand, site });
    }
  program.work.charge("indexSteps", sortCost(owns.length));
  owns.sort(
    (a, b) => a.site.file - b.site.file || a.site.start - b.site.start || b.site.end - a.site.end,
  );
  for (const { operand, site } of owns) {
    program.work.charge("indexSteps");
    const node = reached.has(operand) ? null : program.exprAt(site);
    if (node !== null) walk(operand, node, (_, ingress) => (entry(ingress).own = true));
  }
  for (const list of byStore.values()) {
    program.work.charge("checks", sortCost(list.length));
    list.sort((a, b) => compareKeys(a.key, b.key));
  }
  // (a typed default's data is the call's that lands: each chain of nested typed defaults followed once)
  for (const landing of byIngress.values()) {
    const chain: Landing[] = [];
    let at: Landing | undefined = landing;
    while (at?.call !== undefined && at.stores.size === 0 && !at.own) {
      program.work.charge("indexSteps");
      chain.push(at);
      const next = byIngress.get(at.call);
      if (next?.call === undefined || next.stores.size > 0 || next.own) break;
      at = next;
    }
    const last = chain.at(-1)?.call;
    if (last !== undefined) for (const member of chain) member.call = last;
  }
  memos.landings = { byStore, byIngress };
  return memos.landings;
}

/**
 * Whether an ingress is a `load` or a `fromJson` typed by its default alone: no declared or written expected
 * type, a default whose own kinds type it.
 */
export function typedByDefault(admission: Admission, value: PlaceId): boolean {
  const { program, contract } = admission.pass;
  const c = program.opOf.get(value);
  if (c === undefined || !("result" in c)) return false;
  const parses =
    c.kind === "operation" &&
    c.contract.family === "conversion" &&
    conversionCategory(c.contract.name)?.kind === "parses";
  if (c.kind !== "load" && !parses) return false;
  if (c.kind === "load" && (c.key === null || c.receiver !== null)) return false;
  const fallback = c.kind === "load" ? (c.fallback ?? undefined) : defaultOf(c);
  return (
    fallback !== undefined &&
    contract.landsIn(c.result, []) === null &&
    typedCallKinds(admission, c) !== null
  );
}

function measured(admission: Admission, value: PlaceId, path: readonly string[] = []): boolean {
  return measuredKinds(
    withoutEmpty(admission.run(admission.pass.contract.contractOfValueAt(value, path))),
  );
}

/** Whether a stop reads a value's length where it is surely measured: derived, no member of external data. */
function lengthAt(admission: Admission, value: PlaceId, strip: readonly string[]): boolean {
  for (let at = 0; at < strip.length; at += 1) {
    admission.pass.program.work.charge("indexSteps");
    if (measuresLength(strip[at]!) && measured(admission, value, strip.slice(0, at))) return true;
  }
  return false;
}

/** The ingress a leaf names (`ingressLeaf`), or `null` for none of the program's. */
export function leafIngress(admission: Admission, leaf: Writer): PlaceId | null {
  return admission.pass.definitions.ingressAt.get(writerKey(leaf)) ?? null;
}

/** The ingresses an item's leaves name, once per provenance node and pass. */
export function leafIngresses(admission: Admission, node: IngressNode): ReadonlySet<PlaceId> {
  const memos = landingMemosOf(admission);
  const known = memos.nodeIngresses.get(node);
  if (known !== undefined) return known;
  const out = new Set<PlaceId>();
  const seen = new Set<IngressNode>();
  const pending = [node];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    admission.pass.program.work.charge("checks");
    if ("ingress" in current) {
      const ingress = leafIngress(admission, current.ingress);
      if (ingress !== null) out.add(ingress);
    } else if ("parts" in current) for (const part of current.parts) pending.push(part);
    else if (current.contents !== null) pending.push(current.contents);
  }
  memos.nodeIngresses.set(node, out);
  return out;
}

/**
 * A typed `load`'s or `fromJson`'s label and expected kinds, once per call: the concrete kinds its live result holds,
 * with `null` where it holds a `null` too and its written destination, if it has one, admits it; `null` where the
 * constraint is no typed call, is dead, or holds no concrete kind.
 */
export function typedCallKinds(
  admission: Admission,
  c: CorePass["program"]["constraints"][number],
): { readonly label: string; readonly tags: readonly ItemTag[] } | null {
  const memos = landingMemosOf(admission);
  if (!("result" in c)) return null;
  const known = memos.typedCallKindsByResult.get(c.result);
  if (known !== undefined) return known;
  const { program, contract, values } = admission.pass;
  const parses = c.kind === "operation" && typedIngress(c);
  let found: { readonly label: string; readonly tags: readonly ItemTag[] } | null = null;
  const node = c.kind === "load" || parses ? program.exprAt(c.site) : null;
  if (node !== null && program.live(node)) {
    const items = withoutEmpty(admission.run(values.valueItems(c.result, node, [])));
    const tags: ItemTag[] = [
      ...new Set(items.filter((item) => concrete(item)).map((item) => item.tag)),
    ];
    // the admitted domain keeps its null: a nullable written type, or an untyped place's `default: null`
    const written = (c.kind === "load" ? c.receiver : null) ?? contract.landsIn(c.result, []);
    const term = written === null ? null : termAt(written, []);
    if (
      tags.length > 0 &&
      items.some((item) => item.tag === "null") &&
      (term === null || typeTags(term).includes("null"))
    )
      tags.push("null");
    if (tags.length > 0) found = { label: `${parses ? "fromJson" : "load"}.result`, tags };
  }
  memos.typedCallKindsByResult.set(c.result, found);
  return found;
}

/** Whether a constraint is a typed ingress: a load, or a parse of text to a type. */
export function typedIngress(c: CorePass["program"]["constraints"][number]): boolean {
  return (
    c.kind === "load" ||
    (c.kind === "operation" &&
      c.contract.family === "conversion" &&
      conversionCategory(c.contract.name)?.kind === "parses")
  );
}
