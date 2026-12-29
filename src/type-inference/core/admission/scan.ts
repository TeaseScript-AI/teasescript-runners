import type { PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import type { Admission } from "../admission.js";
import { joinParts, joinSteps, keepText } from "../budget.js";
import { typeTags, writtenOf } from "../contract.js";
import { keyOf, keyPath, keyPlace, sortCost, type Definition, type Key } from "../definitions.js";
import {
  arrayRef,
  keyIdPath,
  keyStepsIn,
  restPart,
  restRef,
  restSteps,
  spanRef,
  stepsAfter,
  stepsArray,
  stepsFrom,
  stepsJoin,
  stepsRest,
  type PathRef,
  type Rest,
  type Steps,
} from "../contract/key-ids.js";
import { completes, withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import { storeCarriesPartChecks } from "../invocations/gate.js";
import type { Item, ItemTag } from "../items.js";
import { sharing } from "../sharing.js";
import { addRest } from "./classes.js";
import { eligibleOf } from "./eligibility.js";
import { holdsNothing, type PrefixHolders } from "./holders.js";
import { selectedRead } from "./literals/stores.js";
import { dictStepsRead, spellsValues } from "./structure.js";
import { concrete, deciding, family, fits, isExternal, SCALAR } from "./kinds.js";
import { chooses, liveValue, snapshotOf } from "./links.js";
import type {
  Candidate,
  UnsettledCopy,
  DecidedAt,
  EvaluationKey,
  Inheriting,
  Inputs,
  Link,
  RemovedRead,
  Stop,
  Stops,
  Via,
  ViaChain,
  View,
} from "./model.js";
import { joinedDomain, permittedAt } from "./permitted.js";
import { deciderRoot, literalRoute, transferredDecider } from "./transfers/transferred-decider.js";
import { writtenDecider } from "./transfers/written-decider.js";
import {
  bodyOfRead,
  cellOfBody,
  completeTerm,
  textDepth,
  viewDepths,
  type CellAnswer,
  type CellBatch,
  type CellSource,
} from "./literals/cell.js";
import { inheritedInto } from "../inherited/waiting.js";
import { read, readNow, type Reads } from "../inherited/reads.js";
import { compareKeys, expandRead, stopsOfRead, viaSignature, viewOfRead } from "./walk.js";

interface ScanMemos {
  /** Per chain of operations, its name by its values' classes (`viaClasses`), and those names by their parts. */
  readonly viaClassNames: WeakMap<ViaChain, string>;
  readonly viaClassParts: Map<string, string>;
  /** Per chain, whether its operations give the operand the walk took (`chosen`), and surely give it. */
  readonly chosenLinks: readonly WeakMap<ViaChain, boolean>[];
  /**
   * Per list of a walk's stops, the decider's snapshots of it, all and the unselected ones, each also with the first of a
   * class alone (`snapshots`).
   */
  readonly snapshotLists: WeakMap<readonly Stop[], (readonly Stop[] | undefined)[]>;
  /** Per such snapshot, its stops a list join carries (`joinedOf`), in the snapshot's order. */
  readonly joinedLists: WeakMap<readonly Stop[], readonly Stop[]>;
}

/** Each admission's scan memos, kept as long as the admission (a pass's). */
const SCAN_MEMOS = new WeakMap<Admission, ScanMemos>();

function scanMemosOf(admission: Admission): ScanMemos {
  let known = SCAN_MEMOS.get(admission);
  if (known === undefined)
    SCAN_MEMOS.set(
      admission,
      (known = {
        viaClassNames: new WeakMap(),
        viaClassParts: new Map(),
        chosenLinks: [new WeakMap(), new WeakMap()],
        snapshotLists: new WeakMap(),
        joinedLists: new WeakMap(),
      }),
    );
  return known;
}

/**
 * The stores a place's path is decided from: its direct candidates (a store beside an unannotated parameter's default
 * none) and the prefixes of the path whole stores or adds reach; `null` for a literal's own cell or
 * property, and where none reaches it.
 */
export function inputsOf(
  admission: Admission,
  root: PlaceId,
  path: readonly string[],
): Inputs | null {
  const { definitions, contract } = admission.pass;
  if (!decidesPaths(admission, root)) return null;
  const direct = (definitions.candidates.get(keyOf(root, path)) ?? []).filter(
    (candidate) => !admission.besideDefault(candidate.d),
  );
  // (the keys whole stores, adds or dead arguments reach along the path, shortest first, by one walk of its
  // steps down their trie: never a key made per prefix of the path)
  const prefixes: { readonly key: Key; readonly rest: PathRef }[] = [];
  for (const { key, depth } of admission.stored.along(root, path, false))
    prefixes.push({ key, rest: arrayRef(contract, path.slice(depth)) });
  return direct.length === 0 && prefixes.length === 0 ? null : { direct, prefixes };
}

/**
 * `inputsOf` for a decided path in its identity: a cursor's family holds no definition or candidate below
 * its place's own key (its shape requires it), so it has no direct store, and its one prefix with stores is that own
 * key, its rest the cursor's whole path as a span, asked of the trie as the path's walk asks it there.
 */
export function inputsAt(admission: Admission, at: DecidedAt): Inputs | null {
  if (at.key === undefined) return inputsOf(admission, at.root, at.path);
  if (!decidesPaths(admission, at.root)) return null;
  const prefixes: { readonly key: Key; readonly rest: PathRef }[] = [];
  for (const { key } of admission.stored.along(at.root, [], true))
    prefixes.push({ key, rest: spanRef(admission.pass.contract, keyIdPath(at.key)) });
  return prefixes.length === 0 ? null : { direct: [], prefixes };
}

/** Whether admission decides a place's paths: no literal's own cell or property. */
function decidesPaths(admission: Admission, root: PlaceId): boolean {
  const { program } = admission.pass;
  const place = program.place(root);
  return !(
    place.kind.kind === "cell" ||
    place.kind.kind === "property" ||
    program.cellOwner.has(root) ||
    program.hasOf.has(root)
  );
}

/**
 * A store's evaluated copy operand at `at` (`evaluatedOperand`) where its value there holds outside data's unknown and
 * a test may prove it (report 53475 clause 1).
 */
function operandAt(
  admission: Admission,
  d: Definition,
  at: Rest,
  items: readonly Item[],
): EvaluatedOperand | null {
  const { guards } = admission.pass;
  if (
    d.value === undefined ||
    guards.testless ||
    !items.some(isExternal) ||
    !guards.narrowing.anyTypeTest()
  )
    return null;
  return evaluatedOperand(admission, d, at);
}

interface EvaluatedOperand {
  readonly value: PlaceId;
  readonly steps: Steps;
  readonly cell: boolean;
}

/**
 * A store's evaluated copy operand at `at`: a record literal's named cell holding the path is the operand evaluated
 * there, its value and the path's rest below it, whose own test proves its kind as a whole copy's read does
 * (`Values.provedItems`); a named selection written on a record literal reads that literal's cell (`selectedRead`)
 * along a chain of properties; one that reaches an index there (`{take: p[0]}.take`) stays the operand as written.
 */
function evaluatedOperand(admission: Admission, d: Definition, at: Rest): EvaluatedOperand | null {
  const { contract, program } = admission.pass;
  program.work.charge("checks");
  if (d.value === undefined) return null;
  let value = d.value;
  let steps: Steps = restRef(contract, at).steps();
  for (;;) {
    program.work.charge("checks");
    const selection = selectedRead(admission, value);
    if (selection?.literal === true) {
      value = selection.at;
      steps = stepsJoin(selection.select, steps);
    }
    const step = steps.at(0);
    if (step === undefined) break;
    const place = program.ownPlaces[value];
    if (place?.kind.kind !== "value" || place.kind.node !== "objectLiteral") break;
    const cells = admission.literalChildren(value, step);
    if (cells.length !== 1 || cells[0]!.value === undefined) break;
    value = cells[0]!.value;
    steps = stepsFrom(steps, 1);
  }
  return { value, steps, cell: value !== d.value };
}

/**
 * #4007 (round 3 finding 2): whether a store whose value at `at` holds outside data's unknown has that unknown
 * completed by its evaluated operand's proof (`operandAt`) with kinds the decision admits (`offends` false): the store
 * then brings nothing that owes the decided type a check or a warning there.
 */
export function provedFit(
  admission: Admission,
  d: Definition,
  at: Rest,
  items: readonly Item[],
  offends: (items: readonly Item[]) => boolean,
): boolean {
  const operand = operandAt(admission, d, at, items);
  if (operand === null) return false;
  const { values } = admission.pass;
  const { value, steps, cell } = operand;
  const proved =
    admission.run(cell ? values.provedItems(value, steps) : values.proofAlong(value, steps)) ??
    (cell ? admission.run(values.proofAlong(value, steps)) : null);
  return proved !== null && completes(items, proved, admission.work) && !offends(proved);
}

/** What `scanAt` finds deciding a path. */
export interface ScanFound {
  readonly tags: ItemTag[];
  readonly nullable: boolean;
  readonly byWritten: boolean;
  readonly unsettledCopies?: ReadonlyMap<Definition, UnsettledCopy>;
  readonly openCopies?: ReadonlySet<Definition>;
  /** A copy typed its part as its value, where its written type leaves the part open (`WaitingAnswer.valueTyped`). */
  readonly valueTyped?: true;
  /** That copy's written type at its own level, its kinds (`object`, a bare `list` or `dict`): a fix declares it. */
  readonly open?: readonly ItemTag[];
  /** The copied written type admits `null` at the path (`permitsNull`). */
  readonly permitsNull: boolean;
  /** The copied written type at the path, where a copy decides it (`inheritedAt`). */
  readonly copied: TypeTerm | null;
  /** Whether the copy reads its written type at its own level (`earliestDecider`'s `own`, #1901). */
  readonly own?: boolean;
  readonly decider: Definition;
  readonly site: SourceSite | null;
  /** #2289: the deciding strict cell holds an element that decides nothing and may hold host data. */
  readonly host?: true;
  /** #2289: a stop left a literal's element on the path undecided, so the path is: nothing else is set. */
  readonly stopped?: true;
  /**
   * #4006: a test's proof decides the path, at a store or carried to it (`Values.proofAlong`): it settles the place's
   * type for every store of it, so each store bringing outside data owes that type its check, as a written type's
   * stores do (design round 1, comment 53163, clause 4).
   */
  readonly proved?: true;
}

/** Whether a scan's decision admits `null`: an unwritten place a copy decides takes a later one (ADR 0021 rule 1.3). */
export const scanNullable = (scan: ScanFound): boolean =>
  scan.nullable || (!scan.byWritten && scan.copied !== null);

/**
 * The earliest contribution in source order that decides a path (`into`, the decision's own place and path),
 * with what it decides: a lazy merge of the direct stores and the prefixes' whole stores and adds, each read only as
 * far as the scan goes; `null` where none decides.
 */
export function* scanAt(
  admission: Admission,
  direct: readonly Candidate[],
  prefixes: readonly { readonly key: Key; readonly rest: PathRef }[],
  into: Key,
): Inheriting<ScanFound | null> {
  const { program } = admission.pass;
  const work = program.work;
  const seen = new Map<string, Item[]>();
  // (a span's memo by its path's id, `(uid, span)`, never its text)
  function* evaluate(d: Definition, at: Rest): Reads<Item[]> {
    const memoKey = joinParts(d.uid, restPart(at));
    let items = seen.get(memoKey);
    if (items === undefined) {
      keepText(admission.work, memoKey.length);
      seen.set(memoKey, (items = yield* admission.valueAtRead(d, at)));
    }
    return items;
  }
  // #4007 (report 53475 clauses 1–2): a store whose value holds outside data's unknown takes the kinds its evaluated
  // copy operand carries, its own test's or its supplying edges' (`Values.proofAlong`), where they complete that
  // unknown (`completes`), so the first store that settles a kind in source order decides the place (V30 §12)
  function* carried(d: Definition, at: Rest, items: readonly Item[]): Reads<readonly Item[]> {
    const operand = operandAt(admission, d, at, items);
    if (operand === null) return items;
    const { values } = admission.pass;
    const { value, steps, cell } = operand;
    const demand = () =>
      cell ? values.provedItems(value, steps) : values.proofAlong(value, steps);
    const along = () => values.proofAlong(value, steps);
    const proved =
      (yield* read(() => admission.run(demand()), demand)) ??
      (cell ? yield* read(() => admission.run(along()), along) : null);
    return proved !== null && completes(items, proved, work) ? proved : items;
  }
  // (each list is in source order and read only as far as the scan goes: a prefix's stores are listed once per pass)
  const own = direct.filter(
    (candidate) =>
      ((candidate.d.how !== "argument" || admission.pass.summaries.singleSite(candidate.d.fn)) &&
        candidate.d.kind !== "add") ||
      candidate.at.length === 0,
  );
  own.sort((a, b) => admission.sourceOrder(a.d) - admission.sourceOrder(b.d));
  work.charge("checks", direct.length + sortCost(own.length));
  const scans: {
    readonly ds: readonly Definition[];
    readonly at: (index: number) => Rest;
    /** #2065: its prefix's state until the prefix's index is made, which counts the stores read holding nothing. */
    readonly holders: PrefixHolders | null;
  }[] = [
    {
      ds: own.map((candidate) => candidate.d),
      at: (index) => stepsRest(own[index]!.at),
      holders: null,
    },
  ];
  const restOf = (rest: PathRef): Rest => (rest.kind === "span" ? rest : stepsRest(rest.steps()));
  for (const { key: prefix, rest } of prefixes) {
    const ds = yield* eligibleOf(admission, prefix, restOf(rest));
    const holders = admission.pass.receivingDomain.holders.get(prefix) ?? null;
    scans.push({ ds, at: () => restOf(rest), holders: holders?.whole === null ? holders : null });
  }
  for (const { key: prefix, rest } of prefixes)
    if (rest.length > 0 && rest.at(0) === "element") {
      const adds = yield* eligibleOf(admission, prefix, restOf(rest), true);
      scans.push({ ds: adds, at: (index) => addRest(adds[index]!, restOf(rest)), holders: null });
    }
  const positions = scans.map(() => 0);
  let sawNull = false;
  let unsettledCopies: Map<Definition, UnsettledCopy> | undefined;
  let openCopies: Set<Definition> | undefined;
  // (the scan reads equal copies by their class's representative: an equal copy before the decider is as open where its
  // own store carries the parts' checks; one after it meets the decided kind and owes an ordinary check)
  const openBefore = (decider: Definition): Pick<ScanFound, "openCopies"> => {
    if (openCopies === undefined) return {};
    const end = admission.sourceOrder(decider);
    const found = new Set(openCopies);
    for (const copy of openCopies)
      for (const member of admission.members.get(copy) ?? []) {
        work.charge("checks");
        if (admission.sourceOrder(member) >= end) break;
        if (storeCarriesPartChecks(program, member)) found.add(member);
      }
    return { openCopies: found };
  };
  // (the written unions' kinds of the unsettled copies so far: a store that would settle one with a kind no member takes
  // keeps main's answer, its error at that store, #4262 ruling 50297; a member takes a kind as its written type does,
  // so a fraction settles no `integer` member: widening is the decided copy's, after its member is chosen)
  const unsettledUnions: (readonly ItemTag[])[] = [];
  const outsideUnion = (kinds: readonly ItemTag[]): boolean =>
    unsettledUnions.some((union) =>
      kinds.some((kind) => kind !== "null" && !union.some((tag) => fits(kind, tag, true))),
    );
  // (a copy that settles no kind, where no later store settles one, keeps main's answer, the earliest such copy's: a
  // copy of a written `null` the check of data reaching the place by that type (#4262 ruling 49231 point 2), an
  // unsettled one its check and that check's warning, an open one outside data may fill every kind, never the
  // contract's kinds; a later store of `null` widens it all the same, V30 §12)
  let unsettledKept: (() => Inheriting<ScanFound>) | null = null;
  for (;;) {
    let best = -1;
    for (let index = 0; index < scans.length; index += 1)
      if (
        positions[index]! < scans[index]!.ds.length &&
        (best < 0 ||
          admission.sourceOrder(scans[index]!.ds[positions[index]!]!) <
            admission.sourceOrder(scans[best]!.ds[positions[best]!]!))
      )
        best = index;
    if (best < 0) break;
    const position = positions[best]!++;
    const d = scans[best]!.ds[position]!;
    const at = scans[best]!.at(position);
    work.charge("checks", scans.length);
    const first =
      d.value === undefined ? null : yield* earliestDecider(admission, d.value, d.node, at, into);
    if (first?.stopped === true) return stoppedScan(d);
    // (#2289: a literal's strict cell carries its complete type)
    let copied =
      first?.cell === undefined || first.term === null
        ? (first?.term ?? null)
        : yield* completeTerm(admission, first.cell, first.term);
    if (first?.cell !== undefined && copied === null) return stoppedScan(d);

    if (copied !== null) {
      const { values } = admission.pass;
      const startsFrom = first!.source ?? null;
      const seed = copied;
      // main's answer for a copy: its written type, strict (kept by the cuts below)
      const kept = function* (term: TypeTerm, unsettled = true): Inheriting<ScanFound> {
        const tags = typeTags(term);
        const joinedNull =
          first!.joinedNull === true ||
          (first!.joined === true && (yield* evaluate(d, at)).some((item) => item.tag === "null"));
        return {
          tags: tags.filter((tag) => tag !== "null"),
          nullable:
            sawNull ||
            tags.includes("null") ||
            joinedNull ||
            (admission.pass.program.hasOf.has(d.value!) &&
              (yield* evaluate(d, at)).some((item) => item.tag === "null")),
          byWritten: true,
          ...(unsettledCopies === undefined || !unsettled ? {} : { unsettledCopies }),
          ...openBefore(d),
          permitsNull: tags.includes("null") || joinedNull,
          copied: term,
          own: first!.own === true,
          decider: d,
          site: first?.site ?? d.site,
          ...(first!.host === true ? { host: true as const } : {}),
        };
      };
      // (a list or dict literal whose elements' complete type is a written union of two non-null kinds or more keeps
      // main's answer: that type reads each element's written union, not the member its value has, #4700)
      if (
        first!.cell !== undefined &&
        at.length > 0 &&
        at.at(0) === "element" &&
        typeTags(copied).filter((tag) => tag !== "null").length > 1
      )
        return yield* kept(copied);
      // (a list join's operand that leaves the path open keeps main's answer, every kind, #4701)
      if (first!.joinedOpen === true) return yield* kept(copied);
      const facts = function* () {
        const demand = () =>
          values.copyFacts(d.value!, d.node, at, seed, startsFrom, first!.removed ?? null);
        return yield* read(() => admission.run(demand()), demand);
      };
      // (#4136: what the copied read's own test gives, never a proof carried along copies)
      const ownProof = function* () {
        const operand = evaluatedOperand(admission, d, at);
        if (operand === null) return null;
        const demand = () => values.provedItems(operand.value, operand.steps);
        return yield* read(() => admission.run(demand()), demand);
      };
      // (the copy stands at the asked path's end where it reads its source at the source's own level, or where it is
      // the store's whole value: `let copy = typed[0]` narrows as `let copy = typed` does)
      const answer = yield* copyAt(
        admission,
        copied,
        first!.joined === true,
        startsFrom !== null,
        first!.own === true || at.length === 0,
        facts,
        ownProof,
      );
      sawNull ||= answer.nullable;
      if (answer.kind === "null" && answer.written === true) {
        // (below the copy's own level, a copied `null` part keeps main's answer: its copies carry the check of data
        // reaching it only from there, #4262 ruling 49231 point 2)
        if (at.length > 0) return yield* kept(copied);
        const nullTerm = copied;
        const nullSite = first?.site ?? d.site;
        // (main's answer: the copied written type, a union's other members included; no later copy's members)
        unsettledKept ??= function* () {
          return {
            tags: typeTags(nullTerm).filter((tag) => tag !== "null"),
            nullable: true,
            byWritten: true,
            permitsNull: true,
            copied: nullTerm,
            decider: d,
            site: nullSite,
          };
        };
      }
      if (answer.kind === "open" && answer.external) {
        // (an open part outside data may fill decides nothing; inside a literal it keeps main's answer, every kind: the
        // literal reads the copied binding's earlier stores too, #4711)
        if (admission.pass.program.hasOf.has(d.value!)) return yield* kept(copied);
        (openCopies ??= new Set()).add(d);
        const seedTerm = copied;
        unsettledKept ??= () => kept(seedTerm, false);
        continue;
      }
      if (answer.kind === "null" || answer.kind === "open") continue;
      if (answer.kind === "unsettled") {
        // (a union copy inside a literal keeps main's answer: the literal's other elements are not yet read apart from
        // it, #4700)
        if (!admission.pass.program.hasOf.has(d.value!)) {
          (unsettledCopies ??= new Map()).set(d, { members: answer.members });
          unsettledUnions.push(typeTags(copied));
          const seedTerm = copied;
          unsettledKept ??= () => kept(seedTerm, false);
          continue;
        }
        return yield* kept(copied);
      }
      copied = answer.term;
      const copiedTags = answer.tags;
      if (outsideUnion(copiedTags)) return yield* unsettledKept!();
      // (#4712: a copy that narrowed its written type's `null` away keeps main's strict answer where a later store of
      // its own brings outside data, whose check keeps that `null` (#4712), so no widening store of the copy lets it by)
      if (typeTags(seed).includes("null") && !copiedTags.includes("null")) {
        const order = admission.sourceOrder(d);
        for (let index = 0; index < own.length; index += 1) {
          work.charge("checks");
          if (admission.sourceOrder(own[index]!.d) <= order) continue;
          if ((yield* evaluate(own[index]!.d, stepsRest(own[index]!.at))).some(isExternal))
            return yield* kept(seed);
        }
      }
      const joinedNull =
        first!.joinedNull === true ||
        (first!.joined === true && (yield* evaluate(d, at)).some((item) => item.tag === "null"));
      // where the deciding store also brings a kind the copied type does not take (a fallback beside the copy), the
      // decision keeps its strict answer, so the store keeps its check (#4262, ruling 49410)
      const strict = (yield* evaluate(d, at))
        .filter(concrete)
        .some((item) => !copiedTags.some((tag) => fits(item.tag, tag, true)));
      // (a copy typed as its value: its written type at its own level, which a store's fix declares, V30 §12)
      const openAt =
        answer.valueTyped !== true
          ? null
          : at.length === 0
            ? seed
            : ((yield* earliestDecider(admission, d.value!, d.node, stepsRest([]), null))?.term ??
              null);
      return {
        tags: copiedTags.filter((tag) => tag !== "null"),
        nullable:
          sawNull ||
          copiedTags.includes("null") ||
          joinedNull ||
          (admission.pass.program.hasOf.has(d.value!) &&
            (yield* evaluate(d, at)).some((item) => item.tag === "null")),
        byWritten: strict,
        ...(unsettledCopies === undefined ? {} : { unsettledCopies }),
        ...openBefore(d),
        ...(answer.valueTyped === true ? { valueTyped: true as const } : {}),
        ...(openAt === null ? {} : { open: typeTags(openAt) }),
        permitsNull: sawNull || copiedTags.includes("null") || joinedNull,
        copied,
        own: first!.own === true,
        decider: d,
        site: first?.site ?? d.site,
        ...(first!.host === true ? { host: true as const } : {}),
      };
    }
    // an unknown beside a kind does not decide, unless a literal's own element decides beside it; a null beside one
    // does
    const raw = yield* evaluate(d, at);
    const items = first === null ? yield* carried(d, at, raw) : raw;
    // (#2065: a store holding nothing at the path, which the prefix's index, once made, does not read)
    const holders = scans[best]!.holders;
    if (holders !== null && first === null && holdsNothing(raw)) holders.wasted += 1;
    // (nor does a value whose possible kinds span families, as a union a copy carries may: #4262)
    const possible = [
      ...new Set(
        items.filter((item) => concrete(item) && item.cert !== "def").map((item) => item.tag),
      ),
    ];
    const definite =
      (first === null && items.some((item) => item.tag === "unknown")) ||
      (possible.length > 0 && !family(possible))
        ? []
        : deciding(items);
    sawNull ||= items.some((item) => item.tag === "null");
    if (definite.length > 0 && outsideUnion(definite.map((item) => item.tag)))
      return yield* unsettledKept!();
    if (definite.length > 0)
      return {
        tags: [...new Set(definite.map((item) => item.tag))],
        nullable: true,
        byWritten: false,
        ...(unsettledCopies === undefined ? {} : { unsettledCopies }),
        ...openBefore(d),
        permitsNull: false,
        copied: null,
        decider: d,
        site: first?.site ?? d.site,
        ...(definite.every((item) => item.proved === true) ? { proved: true as const } : {}),
      };
  }
  return unsettledKept === null ? null : yield* unsettledKept();
}

/** A union's members, a union written inside another (`(integer | string)?`) flattened and a repeat dropped, per term. */
const OFFERED = new WeakMap<TypeTerm, readonly TypeTerm[]>();

function offeredOf(term: TypeTerm): readonly TypeTerm[] {
  let found = OFFERED.get(term);
  if (found === undefined) {
    const seen = new Map<string, TypeTerm>();
    // (one worklist in written order, however deeply the unions nest)
    const pending: TypeTerm[] = [term];
    for (let at = pending.pop(); at !== undefined; at = pending.pop())
      if (at.kind === "union")
        for (let index = at.members.length - 1; index >= 0; index -= 1)
          pending.push(at.members[index]!);
      else seen.set(JSON.stringify(at), at);
    OFFERED.set(term, (found = [...seen.values()]));
  }
  return found;
}

type CopyAt =
  | { kind: "null"; nullable: true; written?: true }
  /** `external`: outside data may fill the part (`isExternal`). */
  | { kind: "open"; nullable: false; external: boolean }
  | { kind: "unsettled"; nullable: boolean; members: readonly ItemTag[] }
  | {
      kind: "decided";
      nullable: boolean;
      term: TypeTerm;
      tags: readonly ItemTag[];
      /** Typed as its value, its written type leaving the part open. */
      valueTyped?: true;
    };

function* copyAt(
  admission: Admission,
  term: TypeTerm,
  joined: boolean,
  inherited: boolean,
  /** Whether the copy stands at the asked path's end: only there does ordinary union-member selection apply (V30 §12). */
  own: boolean,
  read: () => Reads<{ term: TypeTerm; items: readonly Item[] }>,
  /** What the copied read's own test gives (`Values.provedItems`), `null` for none. */
  proof: () => Reads<readonly Item[] | null>,
): Inheriting<CopyAt> {
  const decided = (term: TypeTerm, tags: readonly ItemTag[], valueTyped = false): CopyAt => ({
    kind: "decided",
    nullable: tags.includes("null"),
    term,
    tags,
    ...(valueTyped ? { valueTyped: true as const } : {}),
  });
  const seed = typeTags(term);
  if (seed.length === 1 && seed[0] === "null")
    return { kind: "null", nullable: true, written: true };
  const open = seed.includes("unknown");
  if (!inherited && !open && (term.kind !== "union" || joined)) return decided(term, seed);
  const { term: projected, items } = yield* read();
  const declared = [...new Set(typeTags(projected))];
  const known = [...new Set(deciding(items).map((item) => item.tag))];
  if (open) {
    if (known.length !== 1 || items.some((item) => item.tag === "unknown"))
      return { kind: "open", nullable: false, external: items.some(isExternal) };
    const kind = known[0];
    if (kind === "integer" || kind === "number" || kind === "string" || kind === "boolean")
      return decided({ kind: "atom", name: kind }, [kind], true);
    return decided(projected, declared, true);
  }
  const tested = inherited ? testedScalar(admission, yield* proof(), declared) : null;
  if (tested !== null) return decided({ kind: "atom", name: tested }, [tested]);
  if (projected.kind !== "union" || joined || !own) return decided(projected, declared);
  const offered = offeredOf(projected);
  admission.work.charge("checks", items.length + offered.length);
  const tags = new Set(items.map((item) => item.tag));
  const unknown = tags.has("unknown");
  const reach = offered.filter(
    (member) =>
      unknown ||
      typeTags(member).some((tag) => tags.has(tag) || (tag === "number" && tags.has("integer"))),
  );
  if (reach.length === 1 && !unknown) {
    const term = reach[0]!;
    const kinds = typeTags(term);
    if (kinds.every((tag) => tag === "null"))
      return { kind: "null", nullable: true, written: true };
    if (term.kind !== "union") return decided(term, kinds);
  }
  const members =
    unknown || items.length === 0
      ? declared
      : [
          ...new Set([
            ...items.filter(concrete).map((item) => item.tag),
            ...(tags.has("null") ? ["null" as const] : []),
          ]),
        ];
  return { kind: "unsettled", nullable: members.includes("null"), members };
}

type Scalar = "integer" | "number" | "string" | "boolean";
const isScalar = (tag: ItemTag): tag is Scalar => SCALAR.has(tag);

/**
 * The one scalar kind the copied read's own test gives (`proof`) of an unwritten place that inherits a written type,
 * where that type admits it: the test narrows the place at the read, so the copy takes that kind (V30 §§12–13, #4136);
 * else `null`. A written binding's copy (#3980) is no inherited copy and skips this query.
 */
function testedScalar(
  admission: Admission,
  proof: readonly Item[] | null,
  declared: readonly ItemTag[],
): Scalar | null {
  const held = proof === null ? [] : withoutEmpty(proof);
  admission.work.charge("checks", held.length + declared.length);
  const kind = held[0]?.tag;
  if (kind === undefined || !isScalar(kind)) return null;
  if (held.some((item) => item.tag !== kind)) return null;
  return declared.some((tag) => fits(kind, tag, true)) ? kind : null;
}

/** What `earliestDecider` answers: a deciding copy's type and site, or a deciding value's kinds. */
export interface DeciderAnswer {
  readonly term: TypeTerm | null;
  readonly site: SourceSite | null;
  /** A deciding value's kinds there (`term` `null`). */
  readonly tags?: readonly ItemTag[];
  /** Whether a list join carries the deciding copy (`term`), and whether one of its written operands holds `null`. */
  readonly joined?: boolean;
  readonly joinedNull?: boolean;
  /** A list join's written operand that leaves the path open decides (`term`): the join keeps `main`'s answer (#4701). */
  readonly joinedOpen?: true;
  readonly source?: Key;
  /**
   * The deciding copy is a removal's element (`chooses`, r4-468): its receiver's read and the path there, whose
   * selection facts type the holder as its selection twin's (ruling 50642).
   */
  readonly removed?: RemovedRead;
  /** Whether the deciding copy (`term`) stands at the asked path's end: the path is the copy's own level (#1901). */
  readonly own?: boolean;
  /** #2289: a literal's strict cell decides (`term`), where it was asked (`completeTerm`). */
  readonly cell?: CellSource;
  /** #2289: that strict cell holds an element that decides nothing and may hold host data. */
  readonly host?: true;
  /** #2289: a stop left an element of a literal on the path undecided; nothing is set beside it. */
  readonly stopped?: true;
  /**
   * #5260: the asked path's steps above the deciding copy's stop (`term`) where that stop is one direct read (a single
   * stop, not deep, through no operation), whether its written type is its own or one it copies (`inheritedInto`): the
   * level whose items say what that read holds.
   */
  readonly writtenAt?: number;
}

/**
 * The earliest contribution in evaluation order that decides a stored value's path (ADR 0021 1.1–1.3): a copy of a
 * written binding (its written type at the rest of the path), or of a place that inherits one there, taken into the
 * decision of `into` (`inheritedInto`; `null` outside a place's decision), or a value whose items there are of definite
 * kinds; a `null` or an unknown decides nothing, and a value an unknown may stand beside (a read, a copy, a call)
 * neither, while a literal's other elements still may (`[1, hostValue]`'s elements are whole numbers); a later copy
 * never comes before an earlier definite element. A list join's written operands count by
 * `joinedDomain`, each whatever came before or after it: an open one leaves the path open, and one holding `null` makes
 * the copy's type optional (`joinedNull`). `null` where nothing on the path decides.
 */
export function* earliestDecider(
  admission: Admission,
  value: PlaceId,
  node: FlowNode,
  path: Rest,
  into: Key | null,
): Inheriting<DeciderAnswer | null> {
  const { program, contract } = admission.pass;
  const asked = into === null ? path : yield* dictAsked(admission, into, path);
  // (a cursor's span read one step at a time and by its path's id, never made)
  const at = restRef(contract, asked);
  const task = yield* expandRead(admission, value, node, []);
  // #2289: where a literal stands on the path and a declared contribution (a written copy) in the value's region, the
  // literal's cell answers, one contribution, never a summary of its parts; with none declared every cell is inferred,
  // and the summaries answer (the decision takes the store's own kinds there, `scanAt`)
  const root = deciderRoot(admission, task, asked);
  const literal = yield* literalRoute(admission, root);
  if (!literal) {
    const transferred = yield* transferredDecider(admission, task, asked, root);
    // #1444: outside every decision and into no decision's place, the groups' written-decider summary answers; a
    // decision's scan stays its stops', so a decision's charges never depend on the summary
    if (transferred === undefined && into === null && admission.deciding === 0)
      return yield* writtenDecider(admission, task, asked, root);
    if (transferred !== undefined)
      return transferred === null
        ? null
        : {
            term: null,
            site: program.ownPlaces[transferred.value]?.site ?? null,
            tags: transferred.tags,
          };
  }
  // (#2289: the value's view, each literal with a cell a link to its body, where the literal route answers)
  if (literal) {
    const view = yield* viewOfRead(admission, task);
    return yield* scanView(admission, view, at, asked, into, () => viewDepths(admission, view));
  }
  const raw = yield* stopsOfRead(admission, value, node);
  return yield* scanView(admission, raw, at, asked, into, () => stopDepths(admission, raw));
}

/**
 * #2378: a store's path into a decided key that reads a dict's values list below its own level, as the dict's elements:
 * the key's dict `values` steps read by their owners' contracts (`dictStepsRead`, as `sourceOfRead` reads a copy's
 * source) dropped from the path where it holds them, so a requirement on `d.values.element` is the one on `d`'s
 * elements, whatever reads it. The list itself, the key's last step, keeps its own level; a dict's `keys` hold text.
 */
function* dictAsked(admission: Admission, into: Key, path: Rest): Reads<Rest> {
  if (!spellsValues(admission, into)) return path;
  const steps = keyStepsIn(admission.pass.contract, into);
  const read = yield* dictStepsRead(admission, into);
  const rest = restSteps(path);
  const offset = steps.length - rest.length;
  const dropped = (read?.dropped ?? []).filter(
    (index) => index >= offset && index < steps.length - 1,
  );
  if (dropped.length === 0) return path;
  const kept: string[] = [];
  for (let index = 0; index < rest.length; index += 1)
    if (!dropped.includes(offset + index)) kept.push(rest.at(index)!);
  return kept;
}

/**
 * `earliestDecider`'s scan of one set of stops: a walk's own, or a view's (`View`, #2289: a value's, or an element's
 * in a literal's body), each link among them one contribution by its body's cell (`cellOfBody`).
 */
export function* scanView(
  admission: Admission,
  stops: Pick<View, "written" | "values" | "literals"> & { readonly links?: View["links"] },
  at: PathRef,
  asked: Rest,
  into: Key | null,
  depthsOf: () => { readonly written: number; readonly values: number; readonly literals: number },
  /** The shallowest path any of the stops stands at: an element scope's own (#2289). */
  from = 0,
  /** The comparison evaluation a cell's scan belongs to (#2289), passed down to the cells it reads. */
  batch: CellBatch | null = null,
): Inheriting<DeciderAnswer | null> {
  const { program, values, contract } = admission.pass;
  const siteOf = (stop: Stop): SourceSite | null => program.ownPlaces[stop.value]?.site ?? null;
  // the earliest copy whose written type reaches the rest of the path
  let copy: {
    readonly key: EvaluationKey;
    readonly term: TypeTerm;
    readonly site: SourceSite | null;
    readonly joined: boolean;
    readonly source?: Key;
    readonly removed?: RemovedRead;
    readonly own: boolean;
    readonly cell?: CellSource;
    readonly host?: boolean;
    readonly writtenAt?: number;
  } | null = null;
  // (a list join's written operands by `joinedDomain`, each whatever came before or after it: an open one leaves the
  // value open there, one holding `null` makes it optional, #1310)
  let joinedNull = false;
  const self = admission;
  // (a copy's type at the path, and whether it reads its written type at its own level (`own`): a written copy's where
  // no step of the asked path is left below it, an inheriting copy's as the inheritance pass recorded it,
  // `inheritedInto`'s `own`, #1901)
  function* termOf(
    stop: Stop,
    length: number,
  ): Inheriting<{
    readonly term: TypeTerm | null;
    readonly own: boolean;
    readonly source?: Key;
    readonly removed?: RemovedRead;
  }> {
    // (at the path's end itself a carried copy decides only where it surely is the value there: each literal it was
    // read out of has it alone, and each operation surely gives it)
    if (
      stop.deep &&
      length === at.length &&
      !(stop.single && (yield* selectsRead(self, stop, true)))
    )
      return { term: null, own: false };
    const rest: Rest =
      at.kind === "span"
        ? at.from(length).after(stop.strip)
        : stepsAfter(stop.strip, stepsFrom(restSteps(asked), length));
    const inherited: { value: boolean; valueTyped?: boolean } = { value: false };
    const copiedTerm =
      stop.from === null
        ? permittedAt(stop.term!, rest)
        : yield* inheritedInto(self, stop.from, rest, into, inherited);
    // (an operation that carries a copy typed as its value, its written type leaving the part open, keeps `main`'s
    // answer, every kind, #4701)
    const term: TypeTerm | null =
      copiedTerm !== null && stop.via !== null && inherited.valueTyped === true
        ? { kind: "dynamic", why: "unwritten parts" }
        : copiedTerm;
    const own = stop.from === null ? rest.length === 0 : inherited.value;
    // (a written copy an operation carries decides only where the operation selects it: an operand it never gives is
    // no copy of the place, while a selected copy keeps its whole written type)
    const selected =
      term !== null && (stop.via === null || (yield* selectsRead(self, stop))) ? term : null;
    return {
      term: selected,
      own,
      // (the copied source's key, where a copy decides: `copyFacts` reads its contract)
      ...(stop.from === null || selected === null
        ? {}
        : { source: keyOf(stop.from, stepsArray(restSteps(rest))) }),
      // (a removal's element: its receiver read at the path, the selection a removal surely makes, `chooses`)
      ...(selected !== null && stop.via?.level.role === "removal/receiver"
        ? { removed: { value: stop.value, node: stop.node, rest } }
        : {}),
    };
  }
  // (no stop stands deeper than its value's own paths, `stopDepths`; a join's written calls stand among the
  // values)
  const depths = depthsOf();
  const deepest = Math.min(at.length, Math.max(depths.written, depths.values));
  for (let length = from; length <= deepest; length += 1) {
    program.work.charge("checks");
    const prefix = at.text(length);
    const written = snapshots(admission, stops.written.get(prefix), false);
    // (and a call a join carries, by its written result; such a call is a written stop too, and this read answers
    // alike)
    const calls = joinedOf(admission, snapshots(admission, stops.values.get(prefix), false));
    for (const stop of [...joinedOf(admission, written), ...calls]) {
      program.work.charge("checks");
      let term: TypeTerm | null;
      let own: boolean;
      if (stop.term !== null || stop.from !== null) ({ term, own } = yield* termOf(stop, length));
      else {
        own = false;
        const key = contract.resultKey(stop.value);
        const result = key === null ? null : writtenOf(program.place(keyPlace(key)).kind);
        term =
          result === null || !(yield* selectsRead(admission, stop))
            ? null
            : permittedAt(
                result,
                stepsJoin(
                  joinSteps(keyPath(key!), stop.strip),
                  stepsFrom(restSteps(asked), length),
                ),
              );
      }
      if (term === null) continue;
      const domain = joinedDomain(typeTags(term));
      if (domain === "open") return { term, site: siteOf(stop), joinedOpen: true };
      joinedNull ||= typeTags(term).includes("null");
      if (domain === "kinds" && (copy === null || compareKeys(stop.key, copy.key) < 0))
        copy = { key: stop.key, term, site: siteOf(stop), joined: true, own };
    }
    for (const stop of written ?? []) {
      program.work.charge("checks");
      if (copy !== null && compareKeys(stop.key, copy.key) > 0) break;
      if (stop.via?.joined === true) continue;
      const { term, own, source, removed } = yield* termOf(stop, length);
      if (term !== null)
        copy = {
          key: stop.key,
          term,
          site: siteOf(stop),
          joined: false,
          own,
          ...(source === undefined ? {} : { source }),
          ...(removed === undefined ? {} : { removed }),
          ...(stop.single && !stop.deep && stop.via === null ? { writtenAt: length } : {}),
        };
    }
  }
  // #2289: each literal task on the path, in key order, by its cell's answer: a strict one as a written copy, an
  // inferred one as a value, a stopped one ending the scan where it comes first (#2289)
  const cellValues: {
    readonly key: EvaluationKey;
    readonly task: Link;
    readonly tags: readonly ItemTag[] | null;
    readonly site: SourceSite | null;
  }[] = [];
  for (const { link: t, length } of stops.links === undefined
    ? []
    : linksOn(admission, stops.links, at, from)) {
    const joined = t.via?.joined === true;
    if (!joined && copy !== null && compareKeys(t.key, copy.key) > 0) continue;
    // (a literal read whole is asked at a step below it: at its own path its own stop answers)
    if (t.strip.length === 0 && length === at.length) continue;
    const rel = stepsArray(stepsFrom(restSteps(asked), length));
    program.work.charge("checks", rel.length);
    const body = yield* bodyOfRead(admission, t.value, t.node, t.strip);
    const answer: CellAnswer = yield* cellOfBody(admission, body, rel, into, batch);
    if (answer.kind === "none") continue;
    if (answer.kind === "stopped") {
      cellValues.push({ key: t.key, task: t, tags: null, site: null });
      continue;
    }
    const term = answer.kind === "fit" ? answer.term : answer.earliest.term;
    if (term === null) {
      // (an inferred cell decides as a value: never under a typed default, nor at the path's end below an operation)
      if (t.via?.typed !== true && !(t.deep && length === at.length))
        cellValues.push({
          key: t.key,
          task: t,
          tags: answer.kind === "fit" ? answer.tags : answer.earliest.tags,
          // (the deciding element's own site, as its own reading gives it)
          site: answer.kind === "fit" ? answer.site : answer.earliest.site,
        });
      continue;
    }
    // (a strict cell as a written copy: selected by its operations, at the path's end below one only where surely)
    if (t.deep && length === at.length && !(t.single && (yield* taskSelected(admission, t, true))))
      continue;
    if (t.via !== null && !(yield* taskSelected(admission, t))) continue;
    const site = answer.kind === "fit" ? answer.site : answer.earliest.site;
    const own = answer.kind === "fit" ? answer.own : answer.earliest.own;
    if (joined) {
      const domain = joinedDomain(typeTags(term));
      if (domain === "open") return { term, site, joinedOpen: true };
      joinedNull ||= typeTags(term).includes("null");
      if (domain !== "kinds") continue;
    }
    if (copy === null || compareKeys(t.key, copy.key) < 0)
      copy = {
        key: t.key,
        term,
        site,
        joined,
        own,
        ...(answer.kind === "fit" ? { cell: { body, rel, into }, host: answer.host } : {}),
      };
  }
  const copied = () => ({
    term: copy!.term,
    site: copy!.site,
    joined: copy!.joined,
    joinedNull,
    own: copy!.own,
    ...(copy!.source === undefined ? {} : { source: copy!.source }),
    ...(copy!.removed === undefined ? {} : { removed: copy!.removed }),
    ...(copy!.cell === undefined ? {} : { cell: copy!.cell }),
    ...(copy!.host === true ? { host: true as const } : {}),
    ...(copy!.writtenAt === undefined ? {} : { writtenAt: copy!.writtenAt }),
  });
  // the values in evaluation order, those standing above the path's end with its rest, the literals at its end
  const lists: { readonly list: readonly Stop[]; readonly length: number }[] = [];
  // (a value a projection selects stands for its parts below the path, never at it; of the values of one class the
  // first alone, the others answering as it does)
  for (let length = from; length <= Math.min(at.length, depths.values); length += 1) {
    const list = snapshots(
      admission,
      stops.values.get(at.text(length)),
      length === at.length,
      true,
    );
    if (list !== undefined) lists.push({ list, length });
  }
  const literals =
    at.length > depths.literals
      ? undefined
      : snapshots(admission, stops.literals.get(at.text(at.length)), true);
  if (literals !== undefined) lists.push({ list: literals, length: at.length });
  const positions = lists.map(() => 0);
  const throughs = new Map<string, WeakMap<ViaChain, boolean>>();
  let cellPosition = 0;
  for (;;) {
    let best = -1;
    for (let index = 0; index < lists.length; index += 1)
      if (
        positions[index]! < lists[index]!.list.length &&
        (best < 0 ||
          compareKeys(
            lists[index]!.list[positions[index]!]!.key,
            lists[best]!.list[positions[best]!]!.key,
          ) < 0)
      )
        best = index;
    const stopNext = best < 0 ? null : lists[best]!.list[positions[best]!]!;
    const cellNext = cellValues[cellPosition] ?? null;
    const next =
      cellNext !== null && (stopNext === null || compareKeys(cellNext.key, stopNext.key) < 0)
        ? cellNext
        : stopNext;
    // (a copy of a place that inherits a written type comes before that copy's own value)
    if (next === null || (copy !== null && compareKeys(copy.key, next.key) <= 0))
      return copy === null ? null : copied();
    program.work.charge("checks", lists.length + (cellValues.length > 0 ? 1 : 0));
    if (next === cellNext) {
      cellPosition += 1;
      if (cellNext.tags === null) return { term: null, site: null, stopped: true };
      if (!(yield* chosen(admission, cellNext.task.via))) continue;
      const tags = cellNext.tags;
      const kinds = [...tags].sort().join(",");
      let holds = throughs.get(kinds);
      if (holds === undefined) throughs.set(kinds, (holds = new WeakMap()));
      if (yield* through(admission, cellNext.task.via, asked, tags, holds))
        return { term: null, site: cellNext.site, tags };
      continue;
    }
    const nextStop = stopNext!;
    positions[best]! += 1;
    // (a typed default's literal is the call's input, not the stored value's own element: where the default holds host
    // data it leaves the path open, and the call decides nothing there beside it)
    if (nextStop.via?.typed === true) continue;
    const items = withoutEmpty(
      yield* admission.runRead(() =>
        values.valueItems(
          nextStop.value,
          nextStop.node,
          at.kind === "span"
            ? at.from(lists[best]!.length).after(nextStop.strip)
            : stepsAfter(nextStop.strip, stepsFrom(restSteps(asked), lists[best]!.length)),
        ),
      ),
    );
    const definite = items.some((item) => item.tag === "unknown") ? [] : deciding(items);
    // (an operand its operation does not give decides nothing)
    if (definite.length === 0 || !(yield* chosen(admission, nextStop.via))) continue;
    // (each chain's operations asked once per set of kinds at the path, whatever stops share them)
    const tags = definite.map((item) => item.tag);
    const kinds = [...tags].sort().join(",");
    let holds = throughs.get(kinds);
    if (holds === undefined) throughs.set(kinds, (holds = new WeakMap()));
    if (yield* through(admission, nextStop.via, asked, tags, holds))
      return { term: null, site: siteOf(nextStop), tags };
  }
}

/** A scan that met a stopped literal element (#2289): nothing decides, and the path is undecided. */
function stoppedScan(decider: Definition) {
  const tags: ItemTag[] = [];
  return {
    tags,
    nullable: false,
    byWritten: false,
    permitsNull: false,
    copied: null,
    decider,
    site: null,
    stopped: true as const,
  };
}

/**
 * #2289: the links of a view on the asked path's prefixes, in key order, with the path's length at each (the
 * literal's own path).
 */
function linksOn(
  admission: Admission,
  links: View["links"],
  at: PathRef,
  from = 0,
): { readonly link: Link; readonly length: number }[] {
  const { program } = admission.pass;
  if (links.size === 0) return [];
  const out: { readonly link: Link; readonly length: number }[] = [];
  for (let length = from; length <= at.length; length += 1) {
    program.work.charge("checks");
    for (const link of links.get(at.text(length)) ?? []) out.push({ link, length });
  }
  program.work.charge("checks", sortCost(out.length));
  return out.sort((a, b) => compareKeys(a.link.key, b.link.key));
}

/** Whether a literal task's operations select it (`selectsRead`), or `surely` do. */
function* taskSelected(admission: Admission, task: Link, surely = false): Reads<boolean> {
  return liveValue(admission, task.value) && (yield* chosen(admission, task.via, surely));
}

/** The deepest path a walk's stops stand at, per kind of stop, once per walk (`earliestDecider`'s loops). */
function stopDepths(
  admission: Admission,
  stops: Stops,
): { readonly written: number; readonly values: number; readonly literals: number } {
  let known = admission.pass.receivingDomain.stopDepths.get(stops);
  if (known === undefined) {
    const deepest = (map: ReadonlyMap<string, readonly Stop[]>): number => {
      let depth = 0;
      for (const text of map.keys()) {
        admission.pass.program.work.charge("checks");
        depth = Math.max(depth, textDepth(text));
      }
      return depth;
    };
    known = {
      written: deepest(stops.written),
      values: deepest(stops.values),
      literals: deepest(stops.literals),
    };
    admission.pass.receivingDomain.stopDepths.set(stops, known);
  }
  return known;
}

/**
 * A list of a walk's stops as the decider reads it, once per list: each snapshot once (one key read here),
 * so of the reads of one key through one chain of operations at one strip that read the same only the
 * first is read, the later ones holding what it holds (k reads of one host global, decided at k paths); so too k calls
 * of one function; `shallow` leaves out the values a projection
 * selects, `classes` all but the first of a class (`classFirsts`).
 */
// DEPTH: two calls: the inner call passes classes as false, which does not recurse
function snapshots(
  admission: Admission,
  list: readonly Stop[] | undefined,
  shallow: boolean,
  classes = false,
): readonly Stop[] | undefined {
  if (list === undefined) return undefined;
  const { snapshotLists } = scanMemosOf(admission);
  let memo = snapshotLists.get(list);
  if (memo === undefined) snapshotLists.set(list, (memo = []));
  const slot = (shallow ? 1 : 0) + (classes ? 2 : 0);
  const known = memo[slot];
  if (known !== undefined) return known;
  let out: readonly Stop[];
  if (classes) out = classFirsts(admission, snapshots(admission, list, shallow)!);
  else {
    out = distinctStops(admission, shallow ? list.filter((stop) => !stop.deep) : list);
    admission.pass.program.work.charge("checks", list.length);
  }
  memo[slot] = out;
  return out;
}

/** Of a snapshot of a walk's stops, those a list join carries (`ViaChain.joined`), once per snapshot. */
function joinedOf(admission: Admission, list: readonly Stop[] | undefined): readonly Stop[] {
  if (list === undefined) return [];
  const { joinedLists } = scanMemosOf(admission);
  let out = joinedLists.get(list);
  if (out === undefined) {
    admission.pass.program.work.charge("checks", list.length);
    joinedLists.set(list, (out = list.filter((stop) => stop.via?.joined === true)));
  }
  return out;
}

/**
 * Of a decider's values (`earliestDecider`), the first of each value-side class (`Contract.boundClass`) at one node,
 * strip and chain of operations: the values of one class answer alike at every path but for their roles' writers and
 * the leaves or operands they name, none of which decides, so a later one decides as the first does and is never read
 * where the first decides nothing (k loads of one default before a literal's object, decided at its k properties; k
 * bindings of them, #1313). Each value of no class as itself.
 */
function classFirsts(admission: Admission, list: readonly Stop[]): readonly Stop[] {
  if (!sharing() || list.length < 2) return list;
  const { program, contract } = admission.pass;
  const seen = new Set<string>();
  const out: Stop[] = [];
  for (const stop of list) {
    program.work.charge("checks");
    const cls = contract.boundClass(stop.value, true).cls;
    if (cls !== null) {
      const key = joinParts(
        cls,
        stop.node.id,
        viaClasses(admission, stop.via),
        stop.strip,
        stop.deep,
        stop.single,
      );
      if (seen.has(key)) continue;
      keepText(admission.work, key.length);
      seen.add(key);
    }
    out.push(stop);
  }
  return out;
}

/**
 * Stops with each snapshot once, in their order: of the reads of one key through one chain of operations at one strip
 * that read the same (`Contract.readSnapshot`), and of k calls of one function (as in the literal index), the
 * first; any other stop as itself.
 */
export function distinctStops(admission: Admission, list: readonly Stop[]): Stop[] {
  if (!sharing()) return [...list];
  const { program } = admission.pass;
  const seen = new Set<string>();
  const out: Stop[] = [];
  for (const stop of list) {
    program.work.charge("checks");
    const read = snapshotOf(admission, stop.value);
    if (read !== null) {
      const snapshot = joinParts(
        viaSignature(admission, stop.via),
        stop.strip,
        stop.deep,
        stop.single,
        read,
      );
      if (seen.has(snapshot)) continue;
      keepText(admission.work, snapshot.length);
      seen.add(snapshot);
    }
    out.push(stop);
  }
  return out;
}

/**
 * A chain of operations by its values' classes (`classFirsts`): each level's value-side class (`Contract.classOf`),
 * else its value, with its role, node, strip and path's length, all a decider asks of it (`chosen`, `through`), so k
 * loads of one class, each the operation the walk reaches its default through, have one name. Once per chain, named
 * as `viaSignature` names it.
 */
function viaClasses(admission: Admission, via: ViaChain | null): string {
  const { viaClassNames, viaClassParts } = scanMemosOf(admission);
  const unnamed: ViaChain[] = [];
  let at = via;
  for (; at !== null && !viaClassNames.has(at); at = at.outer) unnamed.push(at);
  let name = at === null ? "" : viaClassNames.get(at)!;
  for (let index = unnamed.length - 1; index >= 0; index -= 1) {
    const { level } = unnamed[index]!;
    admission.pass.program.work.charge("checks");
    const cls = admission.pass.contract.classOf(level.value, true);
    const parts = joinParts(
      name,
      cls === null ? "v" : "c",
      cls ?? level.value,
      level.role,
      level.node.id,
      level.strip,
      level.path.length,
    );
    let known = viaClassParts.get(parts);
    if (known === undefined) {
      keepText(admission.work, parts.length);
      viaClassParts.set(parts, (known = `${viaClassParts.size}`));
    }
    viaClassNames.set(unnamed[index]!, (name = known));
  }
  return name;
}

/**
 * Whether a decider reached through operations decides at `at`: each of them, outermost to innermost, holds its kinds
 * definitely in its own value there; per link in `holds` (one decision's, for these kinds).
 */
function* through(
  admission: Admission,
  via: ViaChain | null,
  at: Rest,
  definite: readonly ItemTag[],
  holds: WeakMap<ViaChain, boolean>,
): Reads<boolean> {
  const ref = restRef(admission.pass.contract, at);
  return yield* perLinkRead(admission, holds, via, true, function* (level) {
    const carried = withoutEmpty(
      yield* admission.runRead(() =>
        admission.pass.values.valueItems(
          level.value,
          level.node,
          ref.kind === "span"
            ? ref.from(level.path.length).after(level.strip)
            : stepsAfter(level.strip, stepsFrom(restSteps(at), level.path.length)),
        ),
      ),
    );
    return definite.every((tag) => carried.some((own) => own.tag === tag && own.cert === "def"));
  });
}

/** Whether some operation of a chain passes `test`, a test that makes no reads (`perLinkRead`). */
export function perLink(
  admission: Admission,
  memo: WeakMap<ViaChain, boolean>,
  via: ViaChain | null,
  test: (level: Via) => boolean,
): boolean {
  return readNow(
    perLinkRead(admission, memo, via, false, function* (level) {
      return test(level);
    }),
  );
}

/**
 * A chain's answer kept per link in `memo` (#1230): `every` operation passes `test`, else some does, each link's
 * answer from the chain outside it and its own operation, asked outermost first and only where the answer outside it
 * leaves it open, as `every` and `some` ask them; each link once, so the chains of a walk's k stops cost their links
 * once, never a chain per stop. `test` makes reads (`Read`, #1072).
 */
function* perLinkRead(
  admission: Admission,
  memo: WeakMap<ViaChain, boolean>,
  via: ViaChain | null,
  every: boolean,
  test: (level: Via) => Reads<boolean>,
): Reads<boolean> {
  const open: ViaChain[] = [];
  let at = via;
  for (; at !== null && !memo.has(at); at = at.outer) open.push(at);
  let answer = at === null ? every : memo.get(at)!;
  for (let index = open.length - 1; index >= 0; index -= 1) {
    admission.pass.program.work.charge("checks");
    if (answer === every) answer = yield* test(open[index]!.level);
    memo.set(open[index]!, answer);
  }
  return answer;
}

/**
 * Whether a written copy reached through operations is selected: its own read runs, and each operation gives the
 * operand the walk took to it, by the operation's rule, never by what the copy's items say of their writers (a written
 * parameter's have none): a `get` its receiver's element unless the graph's literal proof leaves only its default, and
 * its default only where that is reached; `otherwise` its own operand only where that may be a value, and its
 * fallback only where the operand may be null; the other carriers give every operand that runs.
 */
export function selects(admission: Admission, stop: Stop): boolean {
  return readNow(selectsRead(admission, stop));
}

/** `selects` as reads (#1072). */
function* selectsRead(admission: Admission, stop: Stop, surely = false): Reads<boolean> {
  return liveValue(admission, stop.value) && (yield* chosen(admission, stop.via, surely));
}

/**
 * Whether each operation of a chain gives the operand the walk took (`selects`'s rule), or `surely` gives it: a `get`
 * its receiver's element where its default is dead and its default where that is the only value, `otherwise` its
 * operand where that is never null and its fallback where the operand is only null; an element-returning removal its
 * receiver's element (`chooses`); no other carrier surely.
 */
function* chosen(admission: Admission, via: ViaChain | null, surely = false): Reads<boolean> {
  return yield* perLinkRead(
    admission,
    scanMemosOf(admission).chosenLinks[surely ? 1 : 0]!,
    via,
    true,
    (level) => chooses(admission, level, surely),
  );
}
