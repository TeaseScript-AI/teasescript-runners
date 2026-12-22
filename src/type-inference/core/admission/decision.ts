import type { PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import type { Admission } from "../admission.js";
import { joinParts, joinSteps, keptParts, pathText, splitPath } from "../budget.js";
import { typeTags, writtenOf } from "../contract.js";
import { keyOf, sortCost, type Definition, type Key } from "../definitions.js";
import {
  isKeyId,
  isSteps,
  keptKeyAt,
  keyAt,
  keyIdDepth,
  keyIdPath,
  keyStepsIn,
  restSteps,
  spanRef,
  stepsArray,
  stepsRest,
  stepsText,
  type CanonicalKey,
  type KeyId,
  type PathRef,
  type Rest,
} from "../contract/key-ids.js";
import { withoutEmpty } from "../exact-path.js";
import { readNow } from "../inherited/reads.js";
import { marked } from "../indexes/guards.js";
import { ingressLeaves, ownItem, writerKey, type Item, type ItemTag } from "../items.js";
import { addRest, aliasKeyAt, covers } from "./classes.js";
import { hostRead, takeable, wholeOf } from "./eligibility.js";
import { entriesHolding, holdsNothing } from "./holders.js";
import { drive, inheritedAt, optionalOf } from "../inherited/inherited.js";
import {
  admitsNumber,
  concrete,
  deciding,
  family,
  isExternal,
  offending,
  ownTakes,
  SCALAR,
} from "./kinds.js";
import { inheritance, landedBelow } from "./landings/inheritance.js";
import type { Alias, Candidate, Decided, DecidedAt, Decision, Inputs } from "./model.js";
import { governedAt } from "./governed.js";
import { permittedAt } from "./permitted.js";
import { dictStepsRead, spellsValues } from "./structure.js";
import { inputsAt, inputsOf, provedFit, scanAt, scanNullable } from "./scan.js";
import { receivingProof } from "./inferred-read.js";
import { judgedTextStore } from "./message-text.js";
import {
  candidateRouteAnalysis,
  outsideCensus,
  storesBring,
  type Brought,
} from "./outside-stores.js";
import { compareKeys, stopsOf, writtenSource } from "./walk.js";

interface DecisionMemos {
  /** Per key, its decision before it is recorded (`decided`). */
  readonly decisions: Map<CanonicalKey, Decided | null>;
}

/** Each admission's decision memos, kept as long as the admission (a pass's). */
const DECISION_MEMOS = new WeakMap<Admission, DecisionMemos>();

function decisionMemosOf(admission: Admission): DecisionMemos {
  let known = DECISION_MEMOS.get(admission);
  if (known === undefined) DECISION_MEMOS.set(admission, (known = { decisions: new Map() }));
  return known;
}

/**
 * The member-answer oracle, for the tests: while `withMemberOracle` runs, every decided path compares each alias
 * member's own answer with its class representative's, each with its own guard applied (`marked` where a test of the
 * read's path holds its node), and reports every difference and every comparison made.
 */
let memberOracle: { readonly report: (difference: string | null) => void } | null = null;

export function withMemberOracle<T>(
  report: (difference: string | null) => void,
  callback: () => T,
): T {
  if (memberOracle !== null) throw new Error("The member-answer oracle is already active.");
  memberOracle = { report };
  try {
    return callback();
  } finally {
    memberOracle = null;
  }
}

/** An item as the oracle compares it: every field, its leaves by their ingresses. */
function itemText(item: Item, writer = true): string {
  const { ingress, ...rest } = item;
  return JSON.stringify({
    ...rest,
    writer: !writer || item.writer === null ? null : writerKey(item.writer),
    leaves: ingress === undefined ? [] : ingressLeaves(ingress).map(writerKey),
  });
}

/** A decision's fields where nothing is checked (`decided`). */
const NOTHING = {
  nullable: true,
  byWritten: false,
  permitsNull: false,
  decider: null,
  site: null,
  published: false,
  copied: null,
} as const;

/**
 * Under the member-answer oracle (`withMemberOracle`), after the decisions: every path copies land that `groups` left
 * out, compared as a decided one is, so the oracle covers each landed path as when every one was decided.
 */
export function compareLanded(admission: Admission): void {
  if (memberOracle === null) return;
  for (const place of inheritance(admission).into.keys())
    for (const text of landedBelow(admission, place, [])) {
      const path = splitPath(text);
      if (admission.attempted.has(keyAt(admission.pass.contract, place, path))) continue;
      const inputs = inputsOf(admission, place, path);
      if (inputs !== null) compareMembers(admission, place, path, inputs.prefixes);
    }
}

/**
 * Deletes a key's published decision: `decided`, `nullable`, `permitsNull`, `inheritsWrittenKeys`, `unrestricted` and
 * `deciderSites`. `decisions`, `attempted` and `budgetUndecided` are its callers' to keep or delete.
 */
function unrecord(admission: Admission, key: CanonicalKey): void {
  admission.decided.delete(key);
  admission.nullable.delete(key);
  admission.permitsNull.delete(key);
  admission.inheritsWrittenKeys.delete(key);
  admission.unrestricted.delete(key);
  admission.deciderSites.delete(key);
}

/**
 * A decision that stopped at its demand allowance: what it had recorded of its key is taken back, so the key is
 * undecided. Its unrecorded decision (`decisions`) and `attempted` stay, so a store above it is still checked against
 * the type a copy decided it by.
 */
export function stopDecision(admission: Admission, at: DecidedAt): void {
  const { key } = atOf(admission, at);
  unrecord(admission, key);
  if (at.key === undefined) admission.pass.contract.stop(at.root, at.path);
  else admission.pass.contract.stopKey(at.key);
}

/** #2289: whether a path's own decision met a literal's element a stop left undecided (`budgetUndecided`). */
export function budgetUndecidedKey(admission: Admission, at: DecidedAt): boolean {
  return (
    admission.budgetUndecided.size > 0 && admission.budgetUndecided.has(atOf(admission, at).key)
  );
}

/**
 * Whether the decision of a decided path or of a key above it stopped (`stopDecision`), or the path's own decision met a
 * literal's element a stop left undecided (#2289: `budgetUndecided`, the exact key; a key below it meets the same
 * element in its own evaluation).
 */
export function decisionStoppedAt(admission: Admission, at: DecidedAt): boolean {
  if (budgetUndecidedKey(admission, at)) return true;
  return at.key === undefined
    ? admission.pass.contract.stopped(at.root, at.path)
    : admission.pass.contract.keyStopped(at.key);
}

/**
 * A decided path in its identity: its key (`keyAt`: a wrapper's family's its cursor, else the text key, charged) and,
 * where that key is text, its steps; a cursor's depth from the arena.
 */
type At =
  | { readonly root: PlaceId; readonly key: KeyId; readonly path: null; readonly depth: number }
  | {
      readonly root: PlaceId;
      readonly key: CanonicalKey;
      readonly path: readonly string[];
      readonly depth: number;
    };

function atOf(admission: Admission, at: DecidedAt): At {
  const { contract } = admission.pass;
  if (at.key !== undefined)
    return { root: at.root, key: at.key, path: null, depth: keyIdDepth(contract, at.key) };
  const key = keptKeyAt(contract, at.root, at.path);
  return isKeyId(key)
    ? { root: at.root, key, path: null, depth: keyIdDepth(contract, key) }
    : { root: at.root, key, path: at.path, depth: at.path.length };
}

/** A decided path's `DecidedAt` in its identity: a cursor's key alone. */
function decidedAtOf(at: At): DecidedAt {
  return at.path === null ? { root: at.root, key: at.key } : { root: at.root, path: at.path };
}

/**
 * The decision of one place at one path, or `null` where nothing is checked: no store reaches it, it lies below a
 * reference, a settled single-family contract needs no scan, or nothing decides. `lazily`: a path of a copy `groups`
 * leaves to be decided where an answer asks for it: recorded, its candidates owe nothing (`hotSets`) and are not taken.
 */
export function decide(admission: Admission, asked: DecidedAt, lazily = false): Decision | null {
  // (#1444: a decision's scans are its own, never the written-decider summary's, `Admission.deciding`)
  admission.deciding += 1;
  try {
    return decisionOf(admission, asked, lazily);
  } finally {
    admission.deciding -= 1;
  }
}

function decisionOf(admission: Admission, asked: DecidedAt, lazily: boolean): Decision | null {
  const { program, definitions, lists, contract } = admission.pass;
  const work = program.work;
  const at = atOf(admission, asked);
  const { root, key, path } = at;
  admission.attempted.add(key);
  const inputs = inputsAt(admission, decidedAtOf(at));
  if (inputs === null) return null;
  const { direct, prefixes } = inputs;
  if (memberOracle !== null && !lazily)
    compareMembers(admission, root, stepsArray(path ?? keyStepsIn(contract, key)), prefixes);
  const found = decidedOf(admission, at, inputs);
  if (found === null || found.tags === null) return null;
  const { nullable, byWritten, permitsNull, decider, transfer, published } = found;
  const checksExternal = byWritten || found.copied !== null || found.proved === true;
  if (checksExternal && !found.own) admission.inheritsWrittenKeys.add(key);
  else admission.inheritsWrittenKeys.delete(key);
  // an unrestricted written, copied or proved part decides nothing: every kind fits there, no store owes it anything
  if (found.tags.includes("unknown")) {
    admission.unrestricted.add(key);
    work.charge("checksSkipped");
    return null;
  }
  const tags = found.tags;
  admission.decided.set(key, tags);
  admission.nullable.set(key, nullable);
  if (permitsNull) admission.permitsNull.add(key);
  else admission.permitsNull.delete(key);
  admission.deciderSites.set(key, found.site);
  if (lazily) return null;
  const offends = (items: readonly Item[]): boolean => offending(items, found);
  const candidates = new Map<string, Candidate>();
  work.charge("checks", direct.length);
  for (const candidate of direct)
    if (
      candidate.d.how !== "argument" ||
      transfer ||
      admission.pass.summaries.singleSite(candidate.d.fn)
    )
      candidates.set(
        keptParts(admission.work, candidate.d.uid, stepsText(candidate.at)),
        candidate,
      );
  if (transfer && at.depth > 0)
    for (const d of [
      ...(definitions.byKey.get(keyOf(root, [])) ?? []),
      ...(definitions.deadArguments.get(keyOf(root, [])) ?? []),
    ])
      if (lists.live(d) && d.kind === "whole")
        candidates.set(keptParts(admission.work, d.uid, path!), { d, at: path! });
  for (const { key: prefix, rest: ref } of prefixes) {
    const stored = contract.prefixStores(prefix);
    const rest: Rest = ref.kind === "span" ? ref : stepsRest(ref.steps());
    const take = (d: Definition): void => {
      // (a span's steps made through the charged boundary, only for a store taken)
      const at =
        d.kind !== "add" || d.how === "elements"
          ? restSteps(rest)
          : isSteps(rest)
            ? rest.slice(1)
            : restSteps(rest.from(1));
      const members = admission.members.get(d);
      // (a record's steps named by their record's text, `stepsText`, and read as theirs, `stepsRest`)
      const named = stepsText(at);
      const viewed = stepsRest(at);
      candidates.set(
        keptParts(admission.work, d.uid, named),
        members === undefined || !covers(admission, d, viewed) ? { d, at } : { d, at, members },
      );
      // (beside or above a literal's alias cell its members are their own candidates: their own terms stand there)
      if (members !== undefined && !covers(admission, d, viewed))
        for (const member of members)
          candidates.set(keptParts(admission.work, member.uid, named), { d: member, at });
    };
    // (among a prefix entry's stores, taken with the entry's raw answer `items`, one whose operand a test proves to fit
    // is no candidate: its outside unknown is that kind there, round 3 finding 2; a layer's summary takes all its own)
    const takeAll = (stores: ReadonlySet<Definition | null>, items?: readonly Item[]): void => {
      const { wholes, adds } = takeable(admission, stores, checksExternal);
      work.charge("checks", wholes.length);
      for (const d of wholes)
        if (items === undefined || !provedFit(admission, d, rest, items, offends)) take(d);
      if (ref.length === 0 || ref.at(0) !== "element") return;
      work.charge("checks", adds.length);
      for (const d of adds) take(d);
    };
    // (#2065: below an ordinary property, where the prefix's index is made, only the stores that may hold it and those
    // unproved (`entriesHolding`); until then each store holding nothing there is counted, a read the index saves. The
    // layers below read every store)
    const holding = entriesHolding(admission, prefix, rest, stored);
    const holders =
      holding === null ? (admission.pass.receivingDomain.holders.get(prefix) ?? null) : null;
    for (const entry of holding ?? stored.list) {
      work.charge("checks");
      const items = admission.run(contract.entryAt(entry, rest));
      if (holders !== null && holdsNothing(items)) holders.wasted += 1;
      if (offends(items)) takeAll(entry.ds, items);
    }
    // (the prefix's layers' summaries: an offending item in one is an offending source of it, whose layer's stores
    // are the candidates, #1466; each source by itself where a summary declines)
    const offended = contract.offendingStores(stored, rest, offends, (work) => admission.run(work));
    if (offended !== null) takeAll(offended);
    else
      for (const sub of contract.relevantSubs(stored, rest)) {
        work.charge("checks");
        if (offends(admission.run(contract.subAt(sub.key, rest)))) takeAll(sub.defs);
      }
    const retaken = admission.retaken.get(key) ?? [];
    work.charge("checks", retaken.length);
    for (const d of retaken)
      if (
        d.key === prefix &&
        (checksExternal || !hostRead(admission, d.value)) &&
        (d.kind === "whole" || (d.kind === "add" && ref.length > 0 && ref.at(0) === "element"))
      )
        take(d);
  }
  // (a member its class's candidate holds is checked there only, never as its own candidate too: an add is a direct
  // candidate at its element as well as its list's store, a return into a written result its root's at every path, a
  // rejected member is retaken; each charged where it was taken, #1077)
  for (const [key, candidate] of candidates) {
    const representative = admission.representative.get(candidate.d);
    if (
      representative !== undefined &&
      candidates.get(joinParts(representative.uid, stepsText(candidate.at)))?.members !== undefined
    )
      candidates.delete(key);
  }
  const ordered = [...candidates.values()].sort(
    (a, b) => admission.sourceOrder(a.d) - admission.sourceOrder(b.d),
  );
  work.charge("checks", ordered.length + sortCost(ordered.length));
  contract.facts.decidedPaths += 1;
  return {
    root,
    path,
    // (a written path's label from its written type, final at every stop; its text made where shown)
    label:
      at.path === null
        ? admission.labelOfKey(at.key)
        : admission.labelOf(
            root,
            at.path,
            byWritten ? writtenOf(admission.pass.program.place(root).kind) : null,
          ),
    tags,
    written: byWritten,
    checksExternal,
    ...(found.unsettledCopies === undefined ? {} : { unsettledCopies: found.unsettledCopies }),
    ...(found.openCopies === undefined ? {} : { openCopies: found.openCopies }),
    ...(found.open === undefined ? {} : { open: found.open }),
    own: found.own,
    nullable,
    decider,
    ...(found.deciderHost === true ? { deciderHost: true as const } : {}),
    candidates: ordered,
    published,
    ...(found.marks === true ? { marks: true as const } : {}),
  };
}

/**
 * A place's decision at a path as `decide` takes it, unrecorded and without its candidates: `null` where no store
 * reaches the path; `tags` `null` where nothing is checked, with `unknown` where an unrestricted part decides nothing.
 * Once per key and pass, so the paths `groups` tests (`hotAt`) and their decisions share it.
 */
export function decided(
  admission: Admission,
  root: PlaceId,
  path: readonly string[],
): Decided | null {
  const at = atOf(admission, { root, path });
  return decidedOf(admission, at, inputsAt(admission, decidedAtOf(at)));
}

/** `decided` of a decided path in its identity, its inputs found (`inputsAt`). */
function decidedOf(admission: Admission, at: At, inputs: Inputs | null): Decided | null {
  const key = at.path === null ? at.key : keptKeyAt(admission.pass.contract, at.root, at.path);
  const { decisions } = decisionMemosOf(admission);
  const known = decisions.get(key);
  if (known !== undefined) return known;
  const found = inputs === null ? null : computeDecided(admission, at, key, inputs);
  decisions.set(key, found);
  return found;
}

/**
 * A key's `Decided` from its inputs; where a literal element a stop left undecided leaves the path undecided, it also
 * records the key in `budgetUndecided`.
 */
function computeDecided(admission: Admission, at: At, key: Key, inputs: Inputs): Decided {
  const { root, path, depth } = at;
  const { program, contract } = admission.pass;
  const work = program.work;
  const place = program.place(root);
  const { direct, prefixes } = inputs;
  // #2727: a number the contract marks as possible only through external data counts as such (`marks`) only where
  // every contribution that brings a marked kind is an operation at its store (`storesBring`), read only where a
  // reading's kinds have one. In `candidateRouteAnalysis` alone, each `unproved` store leaves the route
  // (`unprovedOutside`), with its reason and this decision's place for the census (#6900)
  const route = candidateRouteAnalysis(program);
  let found: Brought | undefined;
  const scanned = (): Brought => {
    if (found !== undefined) return found;
    found = readNow(storesBring(admission, direct, prefixes, route));
    if (route)
      for (const { d, reason } of found.unproved) {
        const record = admission.unprovedOutside.get(d.uid) ?? { site: d.site, census: new Set() };
        record.census.add(outsideCensus(reason, d, place.kind, depth > 0));
        admission.unprovedOutside.set(d.uid, record);
      }
    return found;
  };
  let brought: Brought | null | undefined;
  const marks = (items: readonly Item[]): Brought | null => {
    if (brought !== undefined) return brought;
    if (route && items.some((item) => item.extOnly === true && concrete(item))) scanned();
    if (!items.some((item) => item.extOnly === true && item.tag === "number")) return null;
    brought = scanned().unproved.length > 0 ? null : scanned();
    return brought;
  };
  // (the key's contract's kinds, each read noted for the route where it holds a marked concrete kind)
  const held = (): Item[] => {
    const kinds = withoutEmpty(admission.run(contract.contractOf(key)));
    if (route && kinds.some((item) => item.extOnly === true && concrete(item))) scanned();
    return kinds;
  };
  const ruled = (items: readonly Item[]): boolean =>
    items.some((item) => item.extOnly === true) && marks(items) !== null;
  const owned = (items: readonly Item[]): Item[] => {
    const own = ruled(items) ? brought!.own : undefined;
    return own === undefined
      ? [...items]
      : items.map((item) => (item.extOnly === true && own.has(item.tag) ? ownItem(item) : item));
  };
  const written = writtenOf(place.kind);
  // (a cursor's family's place is unwritten: its shape requires it; its steps made where one is not)
  const term = written === null ? null : permittedAt(written, path ?? keyStepsIn(contract, key));
  const none = { key, own: term !== null, transfer: false, tags: null } as const;
  const transfer =
    term !== null && (place.kind.kind === "parameter" || place.kind.kind === "result");
  if (depth > 0 && admission.run(contract.refReceiver(key))) {
    work.charge("checksSkipped");
    return { ...NOTHING, ...none };
  }
  // r4-524: a store into a message's `text` that `judgedTextStore` judges is a written `string` place's, decided by no
  // store; where no declaration holds its receiver, its place has no contract kinds for `refReceiver` to read
  if (
    depth > 0 &&
    prefixes.length === 0 &&
    direct.length > 0 &&
    direct.every(({ d, at }) => at.length === 0 && judgedTextStore(admission, d) !== null)
  ) {
    work.charge("checksSkipped");
    return { ...NOTHING, ...none };
  }
  if (depth > 0 && term === null) {
    // a settled single-family contract needs no scan, where no store on the path was rejected and the program's own
    // kinds take each one possible only through external data (`ownTakes`, #2727), and no tested part's proof lands
    // there, which the contract may not hold (#4007, clause 4)
    const clean =
      isClean(admission, at) && !admission.provedLandings.has(contract.canonicalKey(key));
    const kinds = clean ? owned(held()) : [];
    if (
      clean &&
      kinds.every((item) => item.tag !== "unknown") &&
      family(kinds.map((item) => item.tag)) &&
      (!ruled(kinds) || ownTakes(kinds))
    ) {
      work.charge("checksSkipped");
      return { ...NOTHING, ...none };
    }
  }
  const writtenTags = term === null ? null : typeTags(term);
  let nullable = writtenTags === null ? true : writtenTags.includes("null");
  let tags: ItemTag[] | null =
    writtenTags === null ? null : writtenTags.filter((tag) => tag !== "null");
  let byWritten = writtenTags !== null;
  let permitsNull = false;
  let decider: Definition | null = null;
  let deciderSite: SourceSite | null = null;
  let published = false;
  let deciderHost = false;
  let proved = false;
  let copied: TypeTerm | null = null;
  let unsettledCopies: Decided["unsettledCopies"];
  let openCopies: Decided["openCopies"];
  let open: Decided["open"];
  // an inferred root whose every store's contract is plain scalar kinds of one family accepts every store; each store's
  // kinds are its `quietKinds`, where the program's own take each one possible only through external data (`ownTakes`,
  // #2727): else the place is decided by its contributions, and such a kind they do not take offends
  if (tags === null && depth === 0 && !admission.copyLandingKeys.has(keyOf(root, []))) {
    let plain = true;
    const all: Item[] = [];
    for (const { d, at } of direct) {
      work.charge("checks");
      if (d.how === "argument" && !admission.pass.summaries.singleSite(d.fn)) continue;
      const kinds = at.length === 0 ? admission.quietKinds(d.value) : null;
      if (kinds === null || !kinds.every((item) => SCALAR.has(item.tag) || item.tag === "null")) {
        plain = false;
        break;
      }
      all.push(...kinds);
    }
    if (plain && family(all.map((item) => item.tag)) && (!ruled(all) || ownTakes(owned(all)))) {
      work.charge("checksSkipped");
      return { ...NOTHING, ...none };
    }
  }
  // a path whose contract holds no kind (an unknown, a null) has no definite contribution to decide it, and no store
  // needs a scan (the contract holds every live store's kinds); a copy of a written binding on the path still decides,
  // and a store rejected there is decided again, as is a tested part's landing (`provedLandings`, #4007)
  if (
    tags === null &&
    isClean(admission, at) &&
    !admission.provedLandings.has(contract.canonicalKey(key)) &&
    !held().some((item) => concrete(item))
  ) {
    work.charge("checksSkipped");
    return { ...NOTHING, ...none };
  }
  if (tags === null) {
    const supplied =
      prefixes.length === 0 && admission.pass.values.canReadReceivingDecision(at.key)
        ? admission.run(admission.pass.solver.proven(receivingProof(admission, at.key))).proof?.scan
        : null;
    const found = supplied ?? drive(admission, scanAt(admission, direct, prefixes, key));
    // (#2289: a literal element a stop left undecided leaves the path undecided; the published branch is not asked)
    if (found?.stopped === true) {
      admission.budgetUndecided.set(contract.canonicalKey(key), {
        place: root,
        path: stepsArray(path ?? keyStepsIn(contract, key)),
      });
      return { ...NOTHING, ...none, budget: true };
    }
    if (found !== null) {
      ({ tags, nullable, byWritten, permitsNull, decider, site: deciderSite } = found);
      unsettledCopies = found.unsettledCopies;
      openCopies = found.openCopies;
      open = found.open;
      permitsNull ||= [...(unsettledCopies?.values() ?? [])].some((copy) =>
        copy.members.includes("null"),
      );
      deciderHost = found.host === true;
      proved = found.proved === true;
      copied = optionalOf(found.copied, found.nullable);
      nullable = scanNullable(found);
    } else {
      // where no contribution decides, but the contract holds kinds beside external data, those
      // kinds are the type the place is published with, so external data a store brings into it owes its check
      // there, named as well as inline (`published`); where only governed rights bring them, the place is open as their
      // lefts are (`governedAt`; V30 §18, ADR 0021 rule 7.1), also beside a written container's open part (r4-506)
      const kinds = held();
      if (kinds.some((item) => concrete(item)) && kinds.some(isExternal)) {
        if (governedAt(admission, direct, prefixes)) tags = ["unknown"];
        else {
          tags = [...new Set(kinds.filter((item) => concrete(item)).map((item) => item.tag))];
          deciderSite = concreteSite(admission, direct, prefixes);
          published = true;
        }
      } else if (
        kinds.some((item) => concrete(item)) &&
        kinds.some((item) => item.tag === "unknown" && item.openPart === true) &&
        governedAt(admission, direct, prefixes)
      )
        tags = ["unknown"];
    }
  }
  if (tags === null) return { ...NOTHING, ...none };
  // the decided family (ADR 0021 1.2): an integer decider with a number admitted at the path decides numbers; a
  // number possible solely through external data admits nothing
  if (
    !tags.includes("unknown") &&
    !byWritten &&
    tags.includes("integer") &&
    owned(held()).some(admitsNumber)
  )
    tags = [...new Set(tags.map((tag) => (tag === "integer" ? "number" : tag)))];
  return {
    key,
    own: writtenTags !== null,
    transfer,
    tags,
    nullable,
    byWritten,
    permitsNull,
    decider,
    ...(deciderHost ? { deciderHost: true as const } : {}),
    ...(proved ? { proved: true as const } : {}),
    site: deciderSite,
    published,
    // (the widening above read the contract's kinds, and with them the marks, wherever they decide a fit)
    ...(!byWritten && tags.includes("integer") && (brought ?? null) !== null
      ? { marks: true as const }
      : {}),
    copied,
    ...(unsettledCopies === undefined ? {} : { unsettledCopies }),
    ...(openCopies === undefined ? {} : { openCopies }),
    ...(open === undefined ? {} : { open }),
  };
}

/** The member-answer oracle at a decided path (`withMemberOracle`): every class at each prefix, at its rest. */
function compareMembers(
  admission: Admission,
  root: PlaceId,
  path: readonly string[],
  prefixes: readonly { readonly key: Key; readonly rest: PathRef }[],
): void {
  const { guards } = admission.pass;
  const report = memberOracle!.report;
  // (a member read through a chain of copies, or its class's, carries its own links' writers, provenance and not the
  // answer: that pair's answers are compared with them set aside, the published records' writers guarded apart)
  // (and its admission: the written type a copy decides it by at the path,
  // docs/specifications/type-inference-accepted-record/sharing.md#r4-72)
  const answer = (
    d: Definition,
    rest: readonly string[],
    writers: boolean,
  ): { readonly guard: boolean; readonly domain: string; readonly items: readonly string[] } => {
    const alias = admission.aliases.get(d)!;
    const key = aliasKeyAt(admission.pass.contract, alias, rest);
    return {
      guard: key !== null && guards.narrowed(key, alias.read),
      domain: JSON.stringify(
        key === null ? null : writtenDomainAt(admission, alias, rest.slice(alias.at.length)),
      ),
      items: admission
        .valueAt(d, rest)
        .map((item) => itemText(item, writers))
        .sort(),
    };
  };
  const marks = (d: Definition, rest: readonly string[], writers: boolean): string[] =>
    marked(admission.valueAt(d, rest))
      .map((item) => itemText(item, writers))
      .sort();
  for (const { key: prefix, rest } of prefixes) {
    // (the oracle's rest made, its steps through the charged boundary for a span)
    const below = stepsArray(rest.steps());
    for (const add of below[0] === "element" ? [false, true] : [false])
      for (const representative of wholeOf(admission, prefix, add)) {
        const members = admission.members.get(representative);
        const rest = add ? addRest(representative, below) : below;
        if (members === undefined || !covers(admission, representative, rest)) continue;
        for (const member of members) {
          const writers =
            admission.aliases.get(representative)!.chained !== true &&
            admission.aliases.get(member)!.chained !== true;
          const theirs = answer(representative, rest, writers);
          const own = answer(member, rest, writers);
          // (each with its own guard: a guarded one's answer is the other's marked)
          const expected =
            own.guard === theirs.guard || !own.guard
              ? theirs.items
              : marks(representative, rest, writers);
          const actual =
            own.guard !== theirs.guard && theirs.guard ? marks(member, rest, writers) : own.items;
          report(
            own.domain === theirs.domain && JSON.stringify(expected) === JSON.stringify(actual)
              ? null
              : `${keyOf(root, path)}: the member at ${member.site.start} answers ${JSON.stringify(actual)} ` +
                  `(written ${own.domain}) at ${pathText(rest)}, its class at ${representative.site.start} ` +
                  `${JSON.stringify(expected)} (written ${theirs.domain})`,
          );
        }
      }
  }
}

/**
 * The site of the earliest contribution of definite kinds at a path no contribution decides (`decide`'s fallback):
 * per store in source order, the first value standing at the path whose own items there are definite kinds (a
 * literal's element, an operand), else the store's own site; `null` without a store.
 */
function concreteSite(
  admission: Admission,
  direct: readonly Candidate[],
  prefixes: readonly { readonly key: Key; readonly rest: PathRef }[],
): SourceSite | null {
  const { program, values } = admission.pass;
  const tried: { readonly d: Definition; readonly text: string }[] = [
    ...direct.map(({ d, at }) => ({ d, text: stepsText(at) })),
    ...prefixes.flatMap(({ key, rest }) =>
      wholeOf(admission, key, false).map((d) => ({ d, text: rest.text(rest.length) })),
    ),
  ].sort((a, b) => admission.sourceOrder(a.d) - admission.sourceOrder(b.d));
  program.work.charge("checks", tried.length + sortCost(tried.length));
  const first = tried[0];
  for (const { d, text } of tried) {
    if (d.value === undefined) continue;
    const stops = stopsOf(admission, d.value, d.node);
    const here = [
      ...(stops.written.get(text) ?? []),
      ...(stops.values.get(text) ?? []),
      ...(stops.literals.get(text) ?? []),
    ].sort((x, y) => compareKeys(x.key, y.key));
    program.work.charge("checks", here.length + sortCost(here.length));
    for (const stop of here)
      if (
        deciding(withoutEmpty(admission.run(values.valueItems(stop.value, stop.node, stop.strip))))
          .length > 0
      )
        return program.ownPlaces[stop.value]?.site ?? d.site;
  }
  return first === undefined ? null : first.d.site;
}

/**
 * Whether no store on the path or a prefix of it was rejected or copies a written or inheriting binding
 * (`copyLandingKeys`), by one walk of the path down those keys' trie (`Admission.dirty`), never a key made per prefix.
 */
function isClean(admission: Admission, at: At): boolean {
  // (a cursor's path walked as its span, one step at a time: a wrapper's own cell that copies a written binding lands
  // below its place's own key)
  if (
    admission.dirty.along(
      at.root,
      at.path ?? spanRef(admission.pass.contract, keyIdPath(at.key)),
      true,
    ).length > 0
  )
    return false;
  // (#2378: a dict's values list below its own level is the dict's elements, where written copies land: walked as the
  // dict's path too, its `values` steps read by their owners' contracts, `dictStepsRead`)
  if (!spellsValues(admission, at.key)) return true;
  const steps = keyStepsIn(admission.pass.contract, at.key);
  const read = readNow(dictStepsRead(admission, at.key));
  const dropped = (read?.dropped ?? []).filter((index) => index < steps.length - 1);
  if (dropped.length === 0) return true;
  const path: string[] = [];
  for (let index = 0; index < steps.length; index += 1)
    if (!dropped.includes(index)) path.push(steps.at(index)!);
  return admission.dirty.along(at.root, path, true).length === 0;
}

/** The written type an alias's read copies at `rest` below its path (`writtenDomainKey`), `null` where none. */
function writtenDomainAt(
  admission: Admission,
  alias: Alias,
  rest: readonly string[],
): TypeTerm | null {
  const written = writtenSource(admission, alias.value, []);
  if (written === null) return null;
  const path = joinSteps(written.strip, rest);
  return written.from === null
    ? permittedAt(written.term!, path)
    : inheritedAt(admission, written.from, path);
}
