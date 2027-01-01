import type { PlaceId } from "../../graph.js";
import type { Expression } from "../../../ast.js";
import { unwrap } from "../../../expression-children.js";
import type { Admission } from "../admission.js";
import {
  joinSteps,
  keep,
  keepText,
  keptParts,
  keptSplit,
  keptSteps,
  keptText,
  pathText,
  splitPath,
} from "../budget.js";
import { writtenOf } from "../contract.js";
import { answeredAsk } from "../contract/choices.js";
import {
  canonicalKey,
  type CanonicalKey,
  isKeyId,
  keptKeyAt,
  keptParentIn,
  type KeyId,
  keyIdAt,
  keyIdBelow,
  keyIdOf,
  keyIdPath,
  rootId,
  stepsJoin,
  stepsRest,
} from "../contract/key-ids.js";
import { keyLane } from "../contract/lanes.js";
import {
  keptKey,
  keptPath,
  keptPathText,
  keptPrefixes,
  keyPlace,
  sortCost,
  type Definition,
  type Key,
} from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { Item } from "../items.js";
import { decided } from "./decision.js";
import { heldMeetings } from "./held.js";
import { offending, SCALAR } from "./kinds.js";
import { landingIndex } from "./ingress-landings.js";
import { candidateRouteAnalysis } from "./outside-stores.js";
import { byPath, inheritance, landedBelow, wholeCycle } from "./landings/inheritance.js";
import { landed } from "./landings/landed.js";
import type { ByPath, DecidedAt, InheritedCopy } from "./model.js";
import { siteKey } from "../program.js";
import { selectedRead } from "./literals/stores.js";
import { ownStructure } from "./own.js";
import { levelsOf } from "./permitted.js";
import { depthOf, elementsBelow, valueStructure } from "./structure.js";
import { touchOf } from "./touches.js";

interface GroupingMemos {
  storeList: readonly Definition[] | null;
  /** Per place copies land in, the landed paths whose contents may not fit (`hotSets`). */
  hots: ReadonlyMap<PlaceId, readonly (readonly string[])[]> | null;
}

/** Each admission's grouping memos, kept as long as the admission (a pass's). */
const GROUPING_MEMOS = new WeakMap<Admission, GroupingMemos>();

function groupingMemosOf(admission: Admission): GroupingMemos {
  let known = GROUPING_MEMOS.get(admission);
  if (known === undefined) GROUPING_MEMOS.set(admission, (known = { storeList: null, hots: null }));
  return known;
}

/**
 * Whether contents are known and scalar: some, each a scalar or `null`, so no copy meets them below their root
 * (`groups`); an unknown or anything else may hold properties or elements.
 */
function scalarOnly(items: readonly Item[]): boolean {
  return items.length > 0 && items.every((item) => SCALAR.has(item.tag) || item.tag === "null");
}

/**
 * The stores admission walks: the stores, adds, returns, parameter defaults and single-site arguments into each key (a
 * multi-site argument decides nothing), found once.
 */
function stores(admission: Admission): readonly Definition[] {
  const memos = groupingMemosOf(admission);
  if (memos.storeList === null) {
    const { definitions } = admission.pass;
    memos.storeList = [...definitions.storeDefs, ...definitions.transferDefs].filter(
      (d) =>
        (d.kind === "whole" || d.kind === "add") &&
        (d.how !== "argument" || admission.pass.summaries.singleSite(d.fn)) &&
        !admission.besideDefault(d),
    );
  }
  return memos.storeList;
}

/**
 * Every place and path admission decides: the keys with definitions, below them a literal's structure, written elements.
 * Each in its identity (`keyAt`): a wrapper's family's path its key's cursor, a projection's one step below
 * its owner's (`projectionCursor`), a parent by the arena (`keyParentIn`), never its path's text or steps.
 */
export function groups(admission: Admission): readonly DecidedAt[] {
  if (admission.groupList !== null) return admission.groupList;
  const { program, definitions, contract } = admission.pass;
  const work = program.work;
  // (each key in its identity: a definition's key is its family's text)
  const tracked = new Set<CanonicalKey>();
  for (const key of [...definitions.byKey.keys(), ...definitions.candidates.keys()])
    tracked.add(canonicalKey(contract, key));
  const chains = new Map<PlaceId, ChainLink>();
  for (const c of program.constraints)
    if (c.kind === "project") {
      const cursor = projectionCursor(admission, chains, c.into);
      if (cursor !== null) {
        tracked.add(cursor);
        continue;
      }
      const target = program.targetRoot(c.into);
      if (!program.cellOwner.has(target.root) && !program.hasOf.has(target.root))
        tracked.add(keptKeyAt(contract, target.root, target.path));
    }
  for (const [, binding] of program.occurrenceOf) tracked.add(keptKeyAt(contract, binding, []));
  const reaching = stores(admission);
  // (an `askChoices` whose dict may be empty: its store checks the key beside the other buttons' type, V30 §20, read or
  // not)
  for (const d of reaching)
    if (
      answeredAsk(program, d.value!) === "choices" &&
      admission.valueAt(d, stepsRest(["element"])).some((item) => item.dictKey === true)
    ) {
      const added = d.kind === "add" && d.how !== "elements" ? ["element"] : [];
      tracked.add(keptKeyAt(contract, d.place, joinSteps(d.path, added, ["element"])));
    }
  const storeCounts = new Map<Key, number>();
  for (const d of reaching)
    for (const key of [d.key, ...keptPrefixes(admission.work, d.key)]) {
      work.charge("indexSteps");
      storeCounts.set(key, (storeCounts.get(key) ?? 0) + 1);
    }
  const deepest = new Map<Key, number>();
  for (const d of reaching)
    if ((storeCounts.get(d.key) ?? 0) > 1) {
      const base = joinSteps(d.path, d.kind === "add" && d.how !== "elements" ? ["element"] : []);
      const structure = valueStructure(admission, d.value!);
      for (const path of structure.paths)
        tracked.add(keptKeyAt(contract, d.place, joinSteps(base, path)));
      for (const { below, key } of structure.sources) {
        work.charge("indexSteps");
        const landing = keptKey(admission.work, d.place, joinSteps(base, below));
        const depth = depthOf(admission, key);
        if (depth <= (deepest.get(landing) ?? 0)) continue;
        deepest.set(landing, depth);
        tracked.add(
          keptKeyAt(
            contract,
            d.place,
            joinSteps(base, below, Array<string>(depth).fill("element")),
          ),
        );
      }
    }
  // a literal holding a named value (a copy, a call, what an operation carries of either) decides the paths its own
  // structure gives with its store, read or not, so the named value's uncertain contents meet the store check there
  for (const d of reaching)
    if ((storeCounts.get(d.key) ?? 0) === 1) {
      const structure = valueStructure(admission, d.value!);
      if (structure.sources.length === 0) continue;
      const base = joinSteps(d.path, d.kind === "add" && d.how !== "elements" ? ["element"] : []);
      for (const path of structure.paths) {
        work.charge("indexSteps");
        tracked.add(keptKeyAt(contract, d.place, joinSteps(base, path)));
      }
    }
  // a place receiving copies is checked where they meet it, read or not: the paths where what two of its stores
  // definitely hold meets with two kinds or more (`heldMeetings`), so the store that brings the other type errs there;
  // not where all the place holds is known and scalar, as a scalar has no property to meet at
  const byPlace = new Map<PlaceId, { readonly d: Definition; readonly at: readonly string[] }[]>();
  const named = new Set<PlaceId>();
  for (const d of reaching) {
    work.charge("indexSteps");
    const at = keptSteps(
      admission.work,
      d.path,
      d.kind === "add" && d.how !== "elements" ? ["element"] : [],
    );
    const list = byPlace.get(d.place);
    if (list === undefined) byPlace.set(d.place, [{ d, at }]);
    else list.push({ d, at });
    if (valueStructure(admission, d.value!).sources.length > 0) named.add(d.place);
  }
  for (const [place, list] of byPlace)
    if (
      list.length > 1 &&
      named.has(place) &&
      !scalarOnly(
        withoutEmpty(
          admission.run(admission.pass.contract.contractOf(keptKey(admission.work, place, []))),
        ),
      )
    )
      for (const path of heldMeetings(admission, list, [])) {
        const key = keptKeyAt(contract, place, path);
        tracked.add(key);
        admission.atCopies.add(key);
      }
  // (and where a kept group's members owe its meetings, `finishHeld`; the groups the discovery above made, so every
  // order of the consumers sees the same)
  for (const key of admission.groupMeetings) {
    work.charge("indexSteps");
    tracked.add(key);
    admission.atCopies.add(key);
  }
  // each ingress store's external data is decided with the store, whether a consumer reads the place or not, for its
  // boundary check
  for (const [d, stops] of landingIndex(admission).byStore)
    for (const stop of stops) {
      work.charge("indexSteps");
      const below = elementsBelow(d, stop.path);
      if (below.length > 0)
        tracked.add(keptKeyAt(contract, d.place, joinSteps(admission.destPath(d), below)));
    }
  // where evaluated copies land a type test's named part (`provedLandings`), read or not:
  // decided there, a store bringing another proved kind refused at that store (`atCopies`, #4029)
  for (const key of provedLandings(admission, reaching)) {
    tracked.add(key);
    admission.atCopies.add(key);
  }
  // (each key's prefixes, walked up a step at a time to one whose own are in already: each prefix made once, so a
  // literal nested k deep makes its k keys' prefixes in k steps, not k² made again per key)
  const closed = new Set<CanonicalKey>();
  // oxlint-disable-next-line unicorn/no-useless-spread -- EVIDENCE: invariant: the loop adds to `tracked`; the copy is the keys it walks.
  for (const key of [...tracked])
    for (let at: CanonicalKey | null = key; at !== null && !closed.has(at);) {
      closed.add(at);
      at = keptParentIn(contract, at);
      if (at === null) break;
      work.charge("indexSteps");
      tracked.add(at);
    }
  work.charge(
    "checks",
    tracked.size +
      program.ownPlaces.length +
      program.constraints.length +
      definitions.storeDefs.length,
  );
  // (per place its paths' texts, a cursor's its path's id after a NUL, which no path's text holds)
  const roots = new Map<PlaceId, Set<string>>();
  for (const key of tracked) {
    let paths = roots.get(keyPlace(key));
    if (paths === undefined) roots.set(keyPlace(key), (paths = new Set()));
    paths.add(
      isKeyId(key) ? cursorEntry(admission, keyIdPath(key)) : keptPathText(admission.work, key),
    );
  }
  const entry = (place: PlaceId, path: readonly string[] | string): string => {
    if (typeof path === "string") {
      const first = path === "" ? null : path.split(".", 1)[0]!;
      return first !== null && keyLane(contract, place, first) === "cursor"
        ? cursorEntry(admission, keyIdPath(keyIdOf(contract, place, splitPath(path))))
        : path;
    }
    return path.length > 0 && keyLane(contract, place, path[0]!) === "cursor"
      ? cursorEntry(admission, keyIdPath(keyIdOf(contract, place, path)))
      : keptText(admission.work, path);
  };
  for (const place of program.ownPlaces) {
    const written = writtenOf(place.kind);
    const paths = roots.get(place.id);
    if (written === null || paths === undefined) continue;
    let path: readonly string[] = [];
    for (let level = 1; level < levelsOf(admission, written).length; level += 1)
      paths.add(keptText(admission.work, (path = joinSteps(path, ["element"]))));
  }
  const at = (place: PlaceId): Set<string> => {
    let paths = roots.get(place);
    if (paths === undefined) roots.set(place, (paths = new Set()));
    return paths;
  };
  const { seeds, into, order } = inheritance(admission);
  for (const [place, paths] of seeds) {
    const own = at(place);
    for (const text of paths.keys()) own.add(entry(place, text));
  }
  // A copy that may inherit a written type lands at its own path. Below it, decide eagerly where a store might
  // diverge (`hotSets`: host data or other kinds, copies of different sources meeting, a retaken store).
  // Other paths are decided on demand (`lazily`), so a copy costs only the paths it needs (#1049).
  const hots = hotSets(admission);
  for (const component of order)
    for (const place of component) {
      const copies = into.get(place);
      if (copies === undefined) continue;
      const own = at(place);
      for (const { path } of copies) {
        work.charge("indexSteps");
        own.add(entry(place, path));
      }
      for (const path of hots.get(place) ?? []) {
        work.charge("indexSteps");
        own.add(entry(place, path));
      }
    }
  const groups: DecidedAt[] = [];
  for (const [root, paths] of roots)
    for (const entry of paths)
      groups.push(
        entry.startsWith("\u0000")
          ? { root, key: keyIdAt(root, Number(entry.slice(1))) }
          : { root, path: keptSplit(admission.work, entry) },
      );
  admission.groupList = groups;
  return groups;
}

/** A cursor's entry among a place's paths (`groups`): its path's id after a NUL, its slot charged as a kept text. */
function cursorEntry(admission: Admission, path: number): string {
  const text = `\u0000${path}`;
  keepText(admission.work, text.length);
  return text;
}

/** A projection's chain (`projectionCursor`): its root, its first step, its key's cursor in a wrapper's family. */
interface ChainLink {
  readonly root: PlaceId;
  readonly first: string;
  readonly key: KeyId | null;
}

/**
 * The cursor of a projection's key (`targetRoot`'s, a read's steps by their resolved key steps) where its family is a wrapper's
 * (`keyLane`), else `null`: down from the nearest projection of its chain known in `chains`, each one step below its
 * owner's (`keyIdBelow`), so a chain of k projections makes k cursors and walks k links, never k².
 */
function projectionCursor(
  admission: Admission,
  chains: Map<PlaceId, ChainLink>,
  value: PlaceId,
): KeyId | null {
  const { program, contract } = admission.pass;
  const way: PlaceId[] = [];
  let at = value;
  for (;;) {
    if (chains.has(at)) break;
    const projection = program.projOf.get(at);
    if (projection === undefined) break;
    way.push(at);
    at = program.occurrenceOf.get(projection.owner) ?? projection.owner;
  }
  let link = chains.get(at) ?? null;
  for (let index = way.length - 1; index >= 0; index -= 1) {
    const step = program.projOf.get(way[index]!)!.step.key;
    if (link === null) {
      const key =
        keyLane(contract, at, step) === "cursor" ? keyIdBelow(contract, rootId(at), step) : null;
      link = { root: at, first: step, key };
    } else
      link = {
        root: link.root,
        first: link.first,
        key: link.key === null ? null : keyIdBelow(contract, link.key, step),
      };
    chains.set(way[index]!, link);
  }
  return chains.get(value)?.key ?? null;
}

/**
 * Per place copies land in, the landed paths a copy decides with its store (`groups`): those where the place's
 * contents may hold a kind its decision there does not admit (`hotAt`), among its candidates: where its written types
 * land (a written binding's own host data, which each copy carries on to its boundary check), its own stores' host
 * data, other values and literals (`ownStructure`), the hot paths of the sources it copies where it lands them, and
 * where its contributions meet (`touchOf`); and each store a rejection takes again (`retaken`). Elsewhere a copy's
 * contents fit what its source's decision admits, so its decision there owes nothing; a copy that only copies one
 * source, whole, stands for that source's. Sources first; a cycle's members test every landed path.
 */
export function hotSets(
  admission: Admission,
): ReadonlyMap<PlaceId, readonly (readonly string[])[]> {
  const memos = groupingMemosOf(admission);
  if (memos.hots !== null) return memos.hots;
  const { seeds, into, cycleOf, cycles, order } = inheritance(admission);
  const work = admission.pass.program.work;
  const hots = new Map<PlaceId, readonly (readonly string[])[]>();
  // (the source a copy that only copies one source whole stands for, and a bound on each place's landed paths)
  const origins = new Map<PlaceId, PlaceId>();
  const retaken = new Map<PlaceId, (readonly string[])[]>();
  for (const key of admission.retaken.keys()) {
    work.charge("indexSteps");
    const list = retaken.get(keyPlace(key));
    if (list === undefined) retaken.set(keyPlace(key), [keptPath(admission.work, key)]);
    else list.push(keptPath(admission.work, key));
  }
  // (a copy's source's hot paths at or below its strip, from an index of each hot set: never the whole set for each
  // copy)
  const indexed = new Map<readonly (readonly string[])[], ByPath<readonly string[]>>();
  const hotUnder = (copy: InheritedCopy): readonly (readonly string[])[] => {
    work.charge("indexSteps");
    const list = hots.get(copy.from) ?? [];
    let index = indexed.get(list);
    if (index === undefined) indexed.set(list, (index = byPath(admission, list, (path) => path)));
    return index.under.get(keptText(admission.work, copy.strip)) ?? [];
  };
  for (const component of order) {
    if (cycleOf.has(component[0]!)) {
      const cycle = cycleOf.get(component[0]!);
      const owns = component.map((member) => ownStructure(admission, member));
      if (wholeCycle(admission, component)) {
        // a cycle of whole copies holds what all its members' stores and its copies from outside bring, at its one
        // landing (`Inheritance.wholes`, or the place outside it that feeds it, asked): its candidates the members',
        // and a path hot where any member's contents may not fit there
        const lands = (path: readonly string[]): boolean => landed(admission, component[0]!, path);
        const candidates = new Map<string, readonly string[]>();
        const put = (path: readonly string[]): void => {
          work.charge("indexSteps");
          candidates.set(keptText(admission.work, path), path);
        };
        const classes = new Map<string, InheritedCopy>();
        for (const [index, member] of component.entries()) {
          work.charge("indexSteps");
          for (const text of seeds.get(member)?.keys() ?? []) put(keptSplit(admission.work, text));
          const own = owns[index]!;
          for (const path of own?.points ?? []) if (lands(path)) put(path);
          // (its other values and its reads, everything landed below each)
          for (const prefixes of [own?.below ?? [], (own?.reads ?? []).map(({ at }) => at)])
            for (const prefix of prefixes)
              for (const text of landedBelow(admission, member, prefix))
                put(keptSplit(admission.work, text));
          for (const copy of into.get(member) ?? []) {
            if (cycleOf.get(copy.from) === cycle) continue;
            const origin = origins.get(copy.from) ?? copy.from;
            const id = keptParts(admission.work, origin, copy.path, copy.strip);
            if (!classes.has(id))
              classes.set(id, origin === copy.from ? copy : { ...copy, from: origin });
          }
        }
        for (const copy of classes.values())
          for (const path of hotUnder(copy)) {
            work.charge("indexSteps");
            put(keptSteps(admission.work, copy.path, path.slice(copy.strip.length)));
          }
        if (inheritance(admission).wholes.has(component[0]!)) {
          const met = new Set<object>();
          for (const member of component) {
            const touched = touchOf(admission, member);
            if (met.has(touched)) continue;
            met.add(touched);
            for (const path of touched.found) put(path);
          }
        }
        const hot: (readonly string[])[] = [];
        for (const path of candidates.values())
          if (component.some((member) => hotAt(admission, member, path))) hot.push(path);
        for (const member of component)
          for (const path of retaken.get(member) ?? []) if (lands(path)) hot.push(path);
        for (const member of component) {
          hots.set(member, hot);
          origins.set(member, member);
        }
        continue;
      }
      for (const member of component) {
        const hot: (readonly string[])[] = [];
        for (const text of cycles.get(member)!) {
          const path = keptSplit(admission.work, text);
          if (hotAt(admission, member, path)) hot.push(path);
        }
        for (const path of retaken.get(member) ?? [])
          if (cycles.get(member)!.has(pathText(path))) hot.push(path);
        hots.set(member, hot);
        origins.set(member, member);
      }
      continue;
    }
    const place = component[0]!;
    const copies = into.get(place) ?? [];
    // its copies, a copy of a place standing for one source by that source
    const classes = new Map<string, InheritedCopy>();
    for (const copy of copies) {
      work.charge("indexSteps");
      const origin = origins.get(copy.from) ?? copy.from;
      const id = keptParts(admission.work, origin, copy.path, copy.strip);
      if (!classes.has(id))
        classes.set(id, origin === copy.from ? copy : { ...copy, from: origin });
    }
    const own = ownStructure(admission, place);
    const only = classes.size === 1 ? [...classes.values()][0]! : null;
    if (
      only !== null &&
      own === null &&
      !seeds.has(place) &&
      !retaken.has(place) &&
      only.path.length === 0 &&
      only.strip.length === 0
    ) {
      origins.set(place, only.from);
      hots.set(place, hots.get(only.from) ?? []);
      continue;
    }
    const candidates = new Map<string, readonly string[]>();
    const put = (path: readonly string[]): void => {
      work.charge("indexSteps");
      candidates.set(keptText(admission.work, path), path);
    };
    for (const copy of copies)
      for (const path of hotUnder(copy)) {
        work.charge("indexSteps");
        put(keptSteps(admission.work, copy.path, path.slice(copy.strip.length)));
      }
    for (const text of seeds.get(place)?.keys() ?? []) put(keptSplit(admission.work, text));
    for (const path of own?.points ?? []) if (landed(admission, place, path)) put(path);
    for (const prefix of own?.below ?? [])
      for (const text of landedBelow(admission, place, prefix))
        put(keptSplit(admission.work, text));
    for (const path of touchOf(admission, place).found) put(path);
    const hot: (readonly string[])[] = [];
    for (const path of candidates.values()) if (hotAt(admission, place, path)) hot.push(path);
    for (const path of retaken.get(place) ?? []) if (landed(admission, place, path)) hot.push(path);
    hots.set(place, hot);
  }
  memos.hots = hots;
  return hots;
}

/** Whether a place's contents at a path hold a kind its decision there does not admit (`hotSets`). */
function hotAt(admission: Admission, place: PlaceId, path: readonly string[]): boolean {
  const found = decided(admission, place, path);
  if (found === null || found.tags === null || found.tags.includes("unknown")) return false;
  return offending(
    withoutEmpty(admission.run(admission.pass.contract.contractOf(found.key))),
    found,
  );
}

/**
 * Decision 57378, ruling 57445: discovery's answer per case of the expression grammar, after `unwrap` (no default, so a
 * new case does not compile without one): an edge (`read`), record cells, no value of the source (a call's own route, an
 * operation, a test, a host or stored value, a literal), or not followed, `main`'s answer (`unfollowed`: an element or an
 * index's selection, #5037; `otherwise`, a `load`'s default, #5038; unary `+`, #5053); see `edgesIn` for #5054, #5058.
 */
function operandForm(expression: Expression): "read" | "cells" | "none" | "unfollowed" {
  switch (expression.kind) {
    case "identifier":
    case "propertyAccessExpression":
    // (none left after `unwrap`)
    case "parenthesizedExpression":
      return "read";
    case "objectLiteral":
      return "cells";
    case "booleanLiteral":
    case "nullLiteral":
    case "numberLiteral":
    case "durationLiteral":
    case "unitExpression":
    case "angleExpression":
    case "stringLiteral":
    case "regexLiteral":
    case "callExpression":
    case "rangeExpression":
    case "typeTestExpression":
    case "interactionExpression":
    case "sayExpression":
    case "showButtonExpression":
    case "showPopupExpression":
    case "importTextExpression":
    case "timerExpression":
    case "playMediaExpression":
    case "showCameraExpression":
    case "showPermanentButtonExpression":
    case "tagQueryExpression":
      return "none";
    case "unaryExpression":
      return expression.operator === "+" ? "unfollowed" : "none";
    case "binaryExpression":
      return expression.operator === "otherwise" ? "unfollowed" : "none";
    case "loadExpression":
      return expression.defaultValue === null ? "none" : "unfollowed";
    case "listLiteral":
    case "setLiteral":
    case "dictLiteral":
    case "indexExpression":
      return "unfollowed";
  }
}

/**
 * #3986, #4029 (report 56032): where a tested property path lands, read or not. Each copy operand is an edge from a
 * selected source path to a destination path; a state reaching one lands there as a new state, decided by its stores
 * where an operand proves or carries a kind. Not list, dict or index cells (#4848, #5037), parameters or results, nor
 * the other forms `operandForm` does not follow (#5038, #5053, #5054).
 */
function provedLandings(
  admission: Admission,
  reaching: readonly Definition[],
): Iterable<CanonicalKey> {
  const { program, guards, values, contract } = admission.pass;
  if (guards.testless || !guards.narrowing.anyTypeTest()) return [];
  const work = program.work;
  /**
   * One route of evaluated copy operands (clause 1): they read `source` at `select` and land at `into` below `place`;
   * each store's operand beside it (`operands`: its value, with the steps a literal's selection puts before the path);
   * `deferred` where the store is an unwritten `let`'s sole initializer, decided where it is read or copied on (clause
   * 3). A path routes each route once, however many stores share it.
   */
  type Edge = {
    readonly source: PlaceId;
    readonly select: readonly string[];
    readonly place: PlaceId;
    readonly into: readonly string[];
    readonly deferred: boolean;
    readonly operands: Operand[];
    readonly stores: Definition[];
  };
  type Operand = { readonly value: PlaceId; readonly before: readonly string[] };
  const edgesOf = new Map<PlaceId, Edge[]>();
  const edgeByKey = new Map<string, Edge>();
  // (a deferred whole copy of a whole binding: its place in the forest below its source's, clause 3)
  const parentOf = new Map<PlaceId, PlaceId>();
  type Cell = {
    readonly expression: Expression | null;
    readonly value: PlaceId | undefined;
    readonly file: number;
    readonly name: string;
    readonly parent: Cell | null;
  };
  const placeOf = (file: number, expression: Expression): PlaceId | undefined =>
    program.placeBySite.get(
      siteKey({ file, start: expression.span.start.offset, end: expression.span.end.offset }),
    ) ??
    program.placeBySite.get(
      siteKey({
        file,
        start: unwrap(expression).span.start.offset,
        end: unwrap(expression).span.end.offset,
      }),
    );
  // (a live read of a binding or a property path of one, a record literal's selection read through its cell: its source
  // and path; null for a selected cell that is no such read)
  function readOf(
    value: PlaceId | undefined,
  ): { source: PlaceId; select: string[]; literal: Operand | null } | null {
    const path = value === undefined ? null : selectedRead(admission, value);
    const source = path === null ? undefined : program.occurrenceOf.get(path.at);
    if (path === null || source === undefined) return null;
    const read = program.projOf.get(value!)?.node ?? program.occNode.get(path.at);
    if (read == null || !program.live(read)) return null;
    return {
      source,
      select: path.select,
      literal: path.literal ? { value: path.at, before: path.select } : null,
    };
  }
  // a store's operand, or a record literal's named cell at any depth (a name given twice, which V30 §15 refuses, keeps
  // its last), by its form (`operandForm`): an edge for a read of a binding or its property path, named cells (a selected
  // cell's too) each by theirs; not followed: a step's name in a selected cell's destination (#5054), a deferred
  // initializer's literal selection (#5058)
  function edgesIn(d: Definition, deferred: boolean): void {
    const site = program.ownPlaces[d.value!]?.site ?? null;
    const stack: Cell[] = [
      {
        expression: site === null ? null : (program.exprAt(site)?.expression ?? null),
        value: d.value!,
        file: site?.file ?? 0,
        name: "",
        parent: null,
      },
    ];
    for (let cell = stack.pop(); cell !== undefined; cell = stack.pop()) {
      work.charge("indexSteps");
      const read = readOf(cell.value);
      if (read !== null) {
        const cells: string[] = [];
        for (let at: Cell | null = cell; at?.parent != null; at = at.parent) {
          work.charge("indexSteps");
          cells.push(at.name);
        }
        cells.reverse();
        if (deferred && read.select.length === 0 && cells.length === 0) {
          parentOf.set(d.place, read.source);
          continue;
        }
        const into = joinSteps(d.path, cells);
        // (the selector's length first, so its steps and the destination's stay apart)
        const id = keptText(work, [
          String(read.source),
          String(d.place),
          String(read.select.length),
          ...read.select,
          ...into,
        ]);
        let edge = edgeByKey.get(id);
        if (edge === undefined) {
          edge = {
            source: read.source,
            select: keptSteps(work, read.select),
            place: d.place,
            into: keptSteps(work, into),
            deferred,
            operands: [],
            stores: [],
          };
          edgeByKey.set(id, edge);
          const list = edgesOf.get(read.source);
          if (list === undefined) edgesOf.set(read.source, [edge]);
          else list.push(edge);
        }
        edge.operands.push(read.literal ?? { value: cell.value!, before: [] });
        edge.stores.push(d);
        continue;
      }
      // (a record literal's selected cell that is itself a record literal: its cells, at this cell's destination)
      const chosen = cell.value === undefined ? null : selectedRead(admission, cell.value);
      if (chosen?.literal === true && chosen.select.length === 0) {
        const at = program.ownPlaces[chosen.at]?.site ?? null;
        const inner = at === null ? null : (program.exprAt(at)?.expression ?? null);
        if (inner !== null && unwrap(inner).kind === "objectLiteral") {
          stack.push({ ...cell, expression: inner, value: chosen.at });
          continue;
        }
      }
      if (cell.expression === null) continue;
      const expression = unwrap(cell.expression);
      switch (operandForm(expression)) {
        case "cells":
          if (expression.kind === "objectLiteral") {
            const named = new Set<string>();
            for (let index = expression.properties.length - 1; index >= 0; index -= 1) {
              work.charge("indexSteps");
              const { name, value } = expression.properties[index]!;
              if (named.has(name.name)) continue;
              named.add(name.name);
              stack.push({
                expression: value,
                value: placeOf(cell.file, value),
                file: cell.file,
                name: name.name,
                parent: cell,
              });
            }
          }
          continue;
        // (a read that reaches no binding selects from a call's or an operation's result, which holds none, or from an
        // element, an `otherwise`'s value or a property a step's name classes, `length` and the like: not followed,
        // `main`'s answer, #5037, #5038, #5054)
        case "read":
        case "none":
        case "unfollowed":
          continue;
      }
    }
  }
  // (clause 3: the program-live stores into each key, its descendants' writes and mutators included, each counted
  // once, so a store no run reaches neither keeps an initializer from its deferral nor makes an edge)
  const liveCounts = new Map<Key, number>();
  for (const d of admission.pass.definitions.storeDefs) {
    work.charge("indexSteps");
    if (!program.live(d.node)) continue;
    for (const key of [d.key, ...keptPrefixes(work, d.key)]) {
      work.charge("indexSteps");
      liveCounts.set(key, (liveCounts.get(key) ?? 0) + 1);
    }
  }
  for (const d of reaching) {
    work.charge("indexSteps");
    if (d.kind !== "whole" || d.value === undefined || !program.live(d.node)) continue;
    const kind = program.place(d.place).kind;
    // (a transfer's destination keeps its own route, clause 5)
    if (kind.kind === "parameter" || kind.kind === "result") continue;
    edgesIn(
      d,
      d.how === "initializer" &&
        d.path.length === 0 &&
        kind.kind === "binding" &&
        kind.declared === "let" &&
        writtenOf(kind) === null &&
        liveCounts.get(d.key) === 1,
    );
  }
  if (edgesOf.size === 0) return [];

  // The forest of deferred whole copies (clause 3): each place's entry and exit in its tree's depth-first order, so a
  // state at a place reaches the edges of every copy below it as one interval of positions.
  const childrenOf = new Map<PlaceId, PlaceId[]>();
  for (const [child, parent] of parentOf) {
    work.charge("indexSteps");
    const list = childrenOf.get(parent);
    if (list === undefined) childrenOf.set(parent, [child]);
    else list.push(child);
  }
  const entryOf = new Map<PlaceId, number>();
  const exitOf = new Map<PlaceId, number>();
  const treeOf = new Map<PlaceId, PlaceId>();
  let position = 0;
  function enter(root: PlaceId): void {
    const frames: { readonly place: PlaceId; index: number }[] = [{ place: root, index: 0 }];
    entryOf.set(root, position++);
    treeOf.set(root, root);
    for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
      work.charge("indexSteps");
      const child = childrenOf.get(frame.place)?.[frame.index++];
      if (child === undefined) {
        exitOf.set(frame.place, position);
        frames.pop();
      } else if (!entryOf.has(child)) {
        entryOf.set(child, position++);
        treeOf.set(child, root);
        frames.push({ place: child, index: 0 });
      }
    }
  }
  for (const place of [...edgesOf.keys(), ...childrenOf.keys()]) {
    work.charge("indexSteps");
    if (!parentOf.has(place) && !entryOf.has(place)) enter(place);
  }
  // (a cycle of deferred copies has no root: the first of its places left is entered as one, the rest below it)
  for (const place of parentOf.keys()) {
    work.charge("indexSteps");
    if (!entryOf.has(place)) enter(place);
  }

  // Per tree, the edges by selector (clause 3): a trie of property steps whose nodes post their edges by the source's
  // entry, so a path's prefixes find the matching edges of a subtree by binary search.
  type Posting = { readonly entry: number; readonly edge: Edge };
  type Node = { readonly children: Map<string, Node>; readonly postings: Posting[] };
  const tries = new Map<PlaceId, Node>();
  const nodes: Node[] = [];
  const made = (): Node => {
    const node = { children: new Map<string, Node>(), postings: [] };
    nodes.push(node);
    return node;
  };
  for (const [source, edges] of edgesOf) {
    const tree = treeOf.get(source)!;
    let trie = tries.get(tree);
    if (trie === undefined) tries.set(tree, (trie = made()));
    for (const edge of edges) {
      let node = trie;
      for (const step of edge.select) {
        work.charge("indexSteps");
        let child = node.children.get(step);
        if (child === undefined) node.children.set(step, (child = made()));
        node = child;
      }
      work.charge("indexSteps");
      node.postings.push({ entry: entryOf.get(source)!, edge });
    }
  }
  for (const node of nodes) {
    work.charge("indexSteps", sortCost(node.postings.length));
    node.postings.sort((a, b) => a.entry - b.entry);
  }
  // The strongly connected groups of places (iterative Tarjan over edges and deferred copies), within which a copy
  // cycle can put the same steps before a path on each turn (clause 5, `repeats`).
  const groupOf = new Map<PlaceId, number>();
  {
    const index = new Map<PlaceId, number>();
    const low = new Map<PlaceId, number>();
    const stack: PlaceId[] = [];
    const on = new Set<PlaceId>();
    const next = (place: PlaceId): PlaceId[] => {
      const out: PlaceId[] = [];
      for (const edge of edgesOf.get(place) ?? []) out.push(edge.place);
      for (const child of childrenOf.get(place) ?? []) out.push(child);
      return out;
    };
    let count = 0;
    let groups = 0;
    for (const start of [...edgesOf.keys(), ...childrenOf.keys()]) {
      if (index.has(start)) continue;
      const frames: { readonly place: PlaceId; readonly out: PlaceId[]; at: number }[] = [];
      const open = (place: PlaceId): void => {
        index.set(place, count);
        low.set(place, count++);
        stack.push(place);
        on.add(place);
        frames.push({ place, out: next(place), at: 0 });
      };
      open(start);
      for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
        work.charge("indexSteps");
        const to = frame.out[frame.at++];
        if (to !== undefined) {
          if (!index.has(to)) open(to);
          else if (on.has(to))
            low.set(frame.place, Math.min(low.get(frame.place)!, index.get(to)!));
          continue;
        }
        frames.pop();
        const parent = frames.at(-1);
        if (parent !== undefined)
          low.set(parent.place, Math.min(low.get(parent.place)!, low.get(frame.place)!));
        if (low.get(frame.place) !== index.get(frame.place)) continue;
        for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
          work.charge("indexSteps");
          on.delete(member);
          groupOf.set(member, groups);
          if (member === frame.place) break;
        }
        groups += 1;
      }
    }
  }

  const found = admission.provedLandings;
  // (a state's path as a list its suffixes share, each made once per pass: its first step, its rest's id and its
  // length, 0 the empty path; a matched rest is an id, and a destination path its own steps put before it, clause 3)
  const firstOf: string[] = [""];
  const restOf: number[] = [0];
  const lengthOf: number[] = [0];
  const before = new Map<number, Map<string, number>>();
  function cons(step: string, rest: number): number {
    work.charge("indexSteps");
    let byStep = before.get(rest);
    if (byStep === undefined) before.set(rest, (byStep = new Map()));
    let id = byStep.get(step);
    if (id === undefined) {
      keep(work, 1);
      id = firstOf.length;
      firstOf.push(step);
      restOf.push(rest);
      lengthOf.push(lengthOf[rest]! + 1);
      byStep.set(step, id);
    }
    return id;
  }
  function prefixed(steps: readonly string[], rest: number): number {
    let id = rest;
    for (let index = steps.length - 1; index >= 0; index -= 1) id = cons(steps[index]!, id);
    return id;
  }
  // (a path's steps, made where a proof or a key asks for them)
  function stepsOf(id: number): string[] {
    keep(work, lengthOf[id]!);
    const steps: string[] = [];
    for (let at = id; at !== 0; at = restOf[at]!) steps.push(firstOf[at]!);
    return steps;
  }
  /** The landings one state reaches, by place and path: the edges reaching each, with the rest each lands. */
  type Landing = [Edge, number][];
  const visited = new Map<PlaceId, Set<number>>();
  const marked = new Map<PlaceId, Set<number>>();
  // (each state: its place, its path and the state it was reached from, -1 for a test's own)
  const statePlace: PlaceId[] = [];
  const statePath: number[] = [];
  const stateFrom: number[] = [];
  const queue: number[] = [];
  function visit(place: PlaceId, path: number, from: number): void {
    let at = visited.get(place);
    if (at === undefined) visited.set(place, (at = new Set()));
    if (at.has(path)) return;
    at.add(path);
    queue.push(statePlace.length);
    statePlace.push(place);
    statePath.push(path);
    stateFrom.push(from);
  }
  // (the nearest state `path` was reached from, in the same strongly connected group, that stood at `place` with a
  // proper suffix of it: the turn that put the steps before it; -1 for none)
  function turnOf(place: PlaceId, path: number, from: number): number {
    const group = groupOf.get(place);
    for (let state = from; state >= 0 && groupOf.get(statePlace[state]!) === group;) {
      work.charge("indexSteps");
      const shorter = lengthOf[statePath[state]!]!;
      if (statePlace[state] === place && shorter < lengthOf[path]!) {
        let at = path;
        for (let left = lengthOf[path]! - shorter; left > 0; left -= 1) {
          work.charge("indexSteps");
          at = restOf[at]!;
        }
        if (at === statePath[state]) return state;
      }
      state = stateFrom[state]!;
    }
    return -1;
  }
  // (clause 5: the cut's condition, the steps this turn put before the path at `place` equal to those the turn before
  // put, a turn being `turnOf`'s state; a disjoint return between the two is passed over, so a finite chain can meet it
  // too, #5027; otherwise the walk goes on to its end)
  function repeats(place: PlaceId, path: number, from: number): boolean {
    const last = turnOf(place, path, from);
    if (last < 0) return false;
    const added = lengthOf[path]! - lengthOf[statePath[last]!]!;
    const before = turnOf(place, statePath[last]!, stateFrom[last]!);
    if (before < 0 || lengthOf[statePath[last]!]! - lengthOf[statePath[before]!]! !== added)
      return false;
    for (let at = path, earlier = statePath[last]!, left = added; left > 0; left -= 1) {
      work.charge("indexSteps");
      if (firstOf[at] !== firstOf[earlier]) return false;
      at = restOf[at]!;
      earlier = restOf[earlier]!;
    }
    return true;
  }
  // (where the cut fires, the closing edge's stores are declined by name on the candidate route, also where the state
  // was already queued, so no landing beyond it passes undiscovered, ruling 57057)
  const declining = candidateRouteAnalysis(program);
  // (clause 2: an edge reached by a path lands its rest; the landing is a state whether or not its operand's proof
  // completes, so another supplier or a later filter can still answer at the real operand)
  function follow(
    edge: Edge,
    rest: number,
    landings: Map<PlaceId, Map<number, Landing>>,
    from: number,
  ): void {
    work.charge("indexSteps");
    const into = prefixed(edge.into, rest);
    if (!edge.deferred) {
      let byPath = landings.get(edge.place);
      if (byPath === undefined) landings.set(edge.place, (byPath = new Map()));
      let landing = byPath.get(into);
      if (landing === undefined) byPath.set(into, (landing = []));
      landing.push([edge, rest]);
    }
    if (edge.into.length > edge.select.length && repeats(edge.place, into, from)) {
      if (declining) for (const d of edge.stores) admission.cycleStores.set(d.uid, d.site);
      return;
    }
    visit(edge.place, into, from);
  }
  // (each matching posting reported once per routed path, across overlapping subtrees: the reported indices of a node
  // for a path, as runs whose last index each points past)
  const reported = new Map<Node, Map<number, Map<number, number>>>();
  function past(runs: Map<number, number>, index: number): number {
    let at = index;
    for (let next = runs.get(at); next !== undefined; next = runs.get(at)) {
      work.charge("indexSteps");
      at = next;
    }
    if (at !== index) runs.set(index, at);
    return at;
  }
  function route(state: number): void {
    const place = statePlace[state]!;
    const path = statePath[state]!;
    const tree = treeOf.get(place);
    if (tree === undefined) return;
    const low = entryOf.get(place)!;
    const high = exitOf.get(place)!;
    const landings = new Map<PlaceId, Map<number, Landing>>();
    let node: Node | undefined = tries.get(tree);
    for (let rest = path; node !== undefined; rest = restOf[rest]!) {
      work.charge("indexSteps");
      const { postings } = node;
      let byPath = reported.get(node);
      if (byPath === undefined) reported.set(node, (byPath = new Map()));
      let runs = byPath.get(path);
      if (runs === undefined) byPath.set(path, (runs = new Map()));
      let start = 0;
      for (let until = postings.length; start < until;) {
        work.charge("indexSteps");
        const mid = start + ((until - start) >> 1);
        if (postings[mid]!.entry < low) start = mid + 1;
        else until = mid;
      }
      for (let index = past(runs, start); index < postings.length; index = past(runs, index)) {
        work.charge("indexSteps");
        const { entry, edge } = postings[index]!;
        if (entry >= high) break;
        runs.set(index, index + 1);
        follow(edge, rest, landings, state);
      }
      if (rest === 0) break;
      node = node.children.get(firstOf[rest]!);
    }
    // (clause 4: a landing where an edge's operand proves or carries a kind is decided, its stores each admitted,
    // checked or refused there; routing goes on where no proof completes)
    for (const [into, byPath] of landings)
      for (const [at, edges] of byPath) {
        work.charge("indexSteps");
        let done = marked.get(into);
        if (done === undefined) marked.set(into, (done = new Set()));
        if (done.has(at)) continue;
        const tested = (edge: Edge): boolean => guards.narrowing.tests(edge.source);
        const proves = ([edge, rest]: [Edge, number]): boolean => {
          return edge.operands.some(({ value, before }) => {
            work.charge("indexSteps");
            const steps = before.length === 0 ? stepsOf(rest) : stepsJoin(before, stepsOf(rest));
            return (
              (tested(edge) && admission.run(values.provedItems(value, steps)) !== null) ||
              admission.run(values.proofAlong(value, steps)) !== null
            );
          });
        };
        if (!edges.some(proves)) continue;
        done.add(at);
        found.add(keptKeyAt(contract, into, stepsOf(at)));
      }
  }
  // (clause 2: a search from each tested binding and property path, the empty path included, its path made from its
  // last step while each step is a property's)
  for (const g of guards.narrowing.all) {
    work.charge("indexSteps");
    if (g.form.kind !== "is" || g.elements > 0) continue;
    const { root, steps } = g.path;
    let path = 0;
    for (let index = steps.length - 1; index >= 0 && path >= 0; index -= 1) {
      const step = steps[index]!;
      path = step.kind === "property" ? cons(step.name, path) : -1;
    }
    if (path >= 0) visit(root, path, -1);
  }
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) route(next);
  return found.values();
}
