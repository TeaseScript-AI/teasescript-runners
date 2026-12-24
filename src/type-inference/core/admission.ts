import type { PlaceId, SourceSite, TypeTerm } from "../graph.js";
import { admitted, inheritsWritten, retained } from "./admission/admitted.js";
import {
  boundariesAt,
  boundaryAt,
  boundaryFor,
  ingressStores,
  publish,
} from "./admission/boundaries.js";
import {
  budgetUndecidedKey,
  compareLanded,
  decide,
  decisionStoppedAt,
  stopDecision,
} from "./admission/decision.js";
import { groups } from "./admission/groups.js";
import { atCopy } from "./admission/held.js";
import {
  cellSited,
  contributionSited,
  ingressSiteOf,
  namedExternalSite,
  ownIngress,
  ownReadItem,
  wholeBelow,
} from "./admission/ingress.js";
import { copyGraph, inheritedProofOf } from "./inherited/inherited.js";
import { typedByDefault } from "./admission/ingress-landings.js";
import { literalElements } from "./admission/literals/elements.js";
import { joinElements } from "./admission/literals/join.js";
import { type MixedOptional } from "./admission/literals/mixed-sentence.js";
import { literalChildren, offendingAt, siteAt, storesAt } from "./admission/literals/stores.js";
import type {
  Alias,
  CopyForest,
  DecidedAt,
  Decision,
  HeldOwn,
  Inheritance,
  Join,
} from "./admission/model.js";
import type { CellAnswer } from "./admission/literals/cell.js";
import { levelsOf, permittedAt } from "./admission/permitted.js";
import { storeRequirement } from "./admission/requirements.js";
import type { DeciderCaches } from "./admission/transfers/regions.js";
import { scanView } from "./admission/scan.js";
import { copySources } from "./admission/walk.js";
import type { CorePass } from "./answers.js";
import { keptSteps, type WorkLedger } from "./budget.js";
import type { ReceivingDomain } from "./inherited/receiving-domain.js";
import { receivingProof } from "./admission/inferred-read.js";
import { checkedReadProof } from "./admission/checked-read.js";
import { read, readNow, type Reads } from "./inherited/reads.js";
import {
  arrayStrip,
  carried,
  carriedBy,
  carriedByRead,
  keepsOwn,
  keepsOwnRead,
  type DispatchReads,
  type CarrierRole,
  type Dispatch,
  type StepsStrip,
  type Strip,
} from "./carriers.js";
import { heldReference, termAt, typeTags, writtenOf } from "./contract.js";
import type { DecisionWork } from "./answers.js";
import {
  appendKeyId,
  keyIdParent,
  keyIdPath,
  keyIdPlace,
  keyIdStep,
  keyPacket,
  keyParentIn,
  restRef,
  stepsOfId,
  type CanonicalKey,
  type KeyId,
  type KeyPacketMaking,
  type Rest,
  type Steps,
} from "./contract/key-ids.js";
import { labelBelow, labelPlainText, labelRoot, type Label } from "./contract/labels.js";
import type { Judged } from "./moments/verdict.js";
import { propertyName } from "./projection-steps.js";
import {
  destinationOf,
  joinedOperand,
  KeyTrie,
  keptKey,
  keyOf,
  SELECTED_TEXT,
  SELECTED_VALUE,
  type Definition,
  type Key,
} from "./definitions.js";
import { withoutEmpty } from "./exact-path.js";
import type { FlowNode } from "./flow-graph.js";
import type { IngressNode, Item, ItemTag } from "./items.js";
import { propertyStep } from "./program.js";
import { Retained } from "./retained/retained.js";
import { elementStep, type MixedSteps, type Obligation } from "./result.js";
import type { Work } from "./solver.js";
export { requiredKind } from "./admission/boundaries.js";
export { withoutChains } from "./admission/classes.js";
export { withMemberOracle } from "./admission/decision.js";
export {
  concrete,
  contributes,
  deciding,
  fits,
  fitsItem,
  isExternal,
  isOpaque,
} from "./admission/kinds.js";
export type { DecidedAt, Decision } from "./admission/model.js";

/*
 * Admission and the boundary checks of external data. The rules and their reasons:
 * `docs/specifications/type-inference-accepted-record/admission.md`.
 */

/** A demanded rest (`demandsOf`): a decided path and the step its rest starts at, kept where the index reads it. */
export interface Demand {
  readonly path: Steps;
  readonly from: number;
}

/** What admission asks of the consumers it runs beside: their solver runs, with each read's accounting. */
export interface AdmissionHost {
  run<T>(work: Work<T>): T;
}

/** A cursor decision's path read from its pass's packet (`decisionWork`), nothing charged: the analysis's output. */
function packetPath(packet: KeyPacketMaking, index: number): readonly string[] {
  const { nodes, keys } = packet;
  const steps: string[] = [];
  for (let at = keys[index]![1]; at >= 0; at = nodes[at]![0]) steps.push(nodes[at]![1]);
  return steps.reverse();
}

/** The runs `Admission.run` refused inside a solver run (#1072): none over the corpora. */
let runsInsideSolverRuns = 0;

/** `runsInsideSolverRuns`, for the tests that count them over a corpus. */
export function admissionRunsInsideSolverRuns(): number {
  return runsInsideSolverRuns;
}

/**
 * Admission's per-pass state and its entry points. The fields are public because the modules in `admission/` read and
 * write them.
 */
export class Admission {
  /** The decider's kinds per key. */
  readonly decided = new Map<CanonicalKey, readonly ItemTag[]>();
  /**
   * The stores rejected in this pass, by their definitions' order, and a list `+`'s right operands rejected from their
   * joins, each with the places and paths it is rejected at.
   */
  readonly newlyRejected = new Map<number, Set<Key>>();
  /**
   * Every store and argument the store check rejected in this pass, by their definitions' order: its error stands for
   * its value, so a stop owes no mark there (`requiredStores`); an argument's rejection takes no effect in
   * the next pass (the parameter is its callee's).
   */
  readonly refused = new Set<number>();
  /** The boundary checks of the ingress stores, by the key each enters, published after the consumers ran. */
  readonly boundaries = new Map<CanonicalKey, Obligation[]>();
  /**
   * The boundary checks no store into a place owes: an ingress read no store brought, host data read where it is
   * consumed, and a typed `load`'s or `fromJson`'s result against its expected type.
   */
  readonly readChecks: Obligation[] = [];
  readonly #rejectedKeys = new Set<Key>();
  /**
   * #2727: each store of outside data the analysis cannot show fits its place, as a decision records it
   * (`outsideClass`'s R), by its definition's number, with its site and its census lines (`outsideCensus`, #6900).
   * Filled only in the candidate route's analysis (`candidateRouteAnalysis`), which alone reads it
   * (`Answers.unprovedOutsideStores`), and empty in the core's own, whose work and records stay as they were.
   */
  readonly unprovedOutside = new Map<
    number,
    { readonly site: SourceSite; readonly census: Set<string> }
  >();
  /**
   * #4007: the stores of each copy edge where landing discovery is cut (`provedLandings`: the same steps put twice before
   * a tested path at one place, a disjoint return between not counted, so a finite chain too, #5027), by definition
   * number, with their sites; filled only in the candidate route's analysis, which declines them by name
   * (`Answers.cycleStores`).
   */
  readonly cycleStores = new Map<number, SourceSite>();
  /** The previous pass's rejected stores by the place and path each was rejected at, candidates there again. */
  readonly retaken = new Map<Key, Definition[]>();
  get copyLandingKeys(): ReceivingDomain["copyLandingKeys"] {
    return this.pass.receivingDomain.copyLandingKeys;
  }
  /** The parameters with a default (ADR 0021 1.5). */
  readonly #defaulted = new Set<PlaceId>();
  get writtenCopyLandings(): ReceivingDomain["writtenCopyLandings"] {
    return this.pass.receivingDomain.writtenCopyLandings;
  }
  /** Whether each decision admits `null` (a copy of a written type without one does not). */
  readonly nullable = new Map<CanonicalKey, boolean>();
  /**
   * The decisions a copy of a written type with `null` made: they admit it whatever the stored kinds hold (ADR 0021
   * 1.3: the kinds present never narrow a written domain).
   */
  readonly permitsNull = new Set<CanonicalKey>();
  /** The paths a copy of a written type decides, not the place's own. */
  readonly inheritsWrittenKeys = new Set<CanonicalKey>();
  /** The paths a written type, or a copy of one, leaves unrestricted (`permittedAt`): no decision, every kind fits. */
  readonly unrestricted = new Set<CanonicalKey>();
  /** The site of the contribution each decision took, `null` for a written type. */
  readonly deciderSites = new Map<CanonicalKey, SourceSite | null>();
  get copies(): ReceivingDomain["copies"] {
    return this.pass.receivingDomain.copies;
  }
  get inheritingCopyLandings(): ReceivingDomain["inheritingCopyLandings"] {
    return this.pass.receivingDomain.inheritingCopyLandings;
  }
  get inheriting(): ReceivingDomain["inheriting"] {
    return this.pass.receivingDomain.inheriting;
  }
  get inheritedOwn(): ReceivingDomain["inheritedOwn"] {
    return this.pass.receivingDomain.inheritedOwn;
  }
  get inheritedValueTyped(): ReceivingDomain["inheritedValueTyped"] {
    return this.pass.receivingDomain.inheritedValueTyped;
  }
  get reach(): number {
    return this.pass.receivingDomain.reach;
  }
  set reach(value: number) {
    this.pass.receivingDomain.reach = value;
  }
  get termLevels(): ReceivingDomain["termLevels"] {
    return this.pass.receivingDomain.termLevels;
  }
  readonly #fields = new WeakMap<TypeTerm, Map<string, TypeTerm>>();
  get landedFrontiers(): ReceivingDomain["landedFrontiers"] {
    return this.pass.receivingDomain.landedFrontiers;
  }
  get landingHops(): ReceivingDomain["landingHops"] {
    return this.pass.receivingDomain.landingHops;
  }
  get frontiers(): ReceivingDomain["frontiers"] {
    return this.pass.receivingDomain.frontiers;
  }
  get scanHops(): ReceivingDomain["scanHops"] {
    return this.pass.receivingDomain.scanHops;
  }
  /** The keys `isClean` and `inputsOf` ask along a path (`dirty`, `stored`). */
  #dirty: KeyTrie | null = null;
  #stored: KeyTrie | null = null;
  /**
   * The carriers' transfers over those recipes (`admission/transfers/`): the decider's groups by their members, and per
   * operation link its answers and the kinds it holds at a path.
   */
  readonly deciderCaches: DeciderCaches = {
    deciders: new Map(),
    linkTests: new Map(),
    linkKinds: new Map(),
    summaries: new WeakMap(),
  };
  /**
   * The decisions running (`decide`, #1444): the written-decider summary answers outside them only, so each decision's
   * scan is its own (`writtenDecider`).
   */
  deciding = 0;
  /** The solver's `forgets` when admission began, and the summary's maps for the count they were made at. */
  readonly forgetsAtStart: number;
  summary: { readonly forgets: number; readonly caches: DeciderCaches } | null = null;
  /** The summary's maps made and its groups' answers made in this admission (counted, never charged: evidence). */
  summaryEpochs = 0;
  summaryStates = 0;
  /**
   * A representative store's later equivalent ones (`grouped`), each recorded once per pass with its representative
   * (`representative`), and the bindings defined by one whole store.
   */
  readonly members = new Map<Definition, Definition[]>();
  /** An alias's source path and the node it is read at (`aliasKey`). */
  readonly aliases = new Map<Definition, Alias>();
  /** Per key with stores, the rests below it of the paths the pass decides (`groups()`), once: each by reference. */
  demands: Map<CanonicalKey, Demand[]> | null = null;
  readonly representative = new Map<Definition, Definition>();
  readonly pending = new Map<number, Definition>();
  readonly readSeen = new Set<PlaceId>();
  readonly hostSeen = new Set<string>();
  /** Per provenance node, whether one of the ingresses its leaves name no walk reached (`resolve`). */
  readonly resolved = new Map<IngressNode, boolean>();
  groupList: DecidedAt[] | null = null;
  /**
   * The cursors decision records name, as one packet of their paths made as each record is (`decisionWork`): compact
   * records, each path's node once, never a path per record, and no arena id past the pass.
   */
  readonly #decisionPacket: KeyPacketMaking = keyPacket();
  /** Per decided cursor, its label's recipe (`labelOfKey`). */
  readonly #keyLabels = new Map<KeyId, Label>();
  get inherits(): Inheritance | null {
    return this.pass.receivingDomain.inherits;
  }
  set inherits(value: Inheritance | null) {
    this.pass.receivingDomain.inherits = value;
  }
  get landedPaths(): ReceivingDomain["landedPaths"] {
    return this.pass.receivingDomain.landedPaths;
  }
  get listings(): ReceivingDomain["listings"] {
    return this.pass.receivingDomain.listings;
  }
  get pendingListings(): ReceivingDomain["pendingListings"] {
    return this.pass.receivingDomain.pendingListings;
  }
  get forest(): CopyForest | null {
    return this.pass.receivingDomain.forest;
  }
  set forest(value: CopyForest | null) {
    this.pass.receivingDomain.forest = value;
  }
  get copyIndexes(): ReceivingDomain["copyIndexes"] {
    return this.pass.receivingDomain.copyIndexes;
  }
  get cycleLandings(): ReceivingDomain["cycleLandings"] {
    return this.pass.receivingDomain.cycleLandings;
  }
  get cycleMembers(): Map<number, PlaceId[]> | null {
    return this.pass.receivingDomain.cycleMembers;
  }
  set cycleMembers(value: Map<number, PlaceId[]> | null) {
    this.pass.receivingDomain.cycleMembers = value;
  }
  get seedIndex(): ReceivingDomain["seedIndex"] {
    return this.pass.receivingDomain.seedIndex;
  }
  /** The keys `decide` took (`lazily`). */
  readonly attempted = new Set<CanonicalKey>();
  /**
   * #2289: the keys whose decision met a literal element a stop left undecided, each with its place and
   * path. Each enters every list a stopped key enters but the contract's stops: no forget, no restart, its values never
   * `STOPPED`.
   */
  readonly budgetUndecided = new Map<
    CanonicalKey,
    { readonly place: PlaceId; readonly path: readonly string[] }
  >();
  /**
   * #2289: the keys copies of written bindings land at through a literal's cell of more than one element, where the
   * literal's type is the one all its elements fit, not the copy's: a seed there or below is never retained.
   */
  readonly literalLandings = new Set<Key>();
  /**
   * #2289: cell answers by literal, the steps below the cell and the decision they go
   * into, for the solver's `forgets` they were made at; only an evaluation outside every solver run that waited on no
   * key and did not stop enters (`memoCell`).
   */
  cellMemo: { readonly forgets: number; readonly answers: Map<string, CellAnswer> } | null = null;
  get keptCopies(): ReceivingDomain["keptCopies"] {
    return this.pass.receivingDomain.keptCopies;
  }
  /** The keys where what a place's stores definitely hold meets (`groups`): checked where the copy meets it. */
  readonly atCopies = new Set<CanonicalKey>();
  /** The keys a type test's named part lands at through copies (`groups`' `provedLandings`), decided by their stores. */
  readonly provedLandings = new Set<CanonicalKey>();
  /** The keys a member of a kept group owes where the group's contributions meet (`finishHeld`, read by `groups`). */
  readonly groupMeetings: CanonicalKey[] = [];
  /** Each place's kept stores, each with its own points and reads (`keptOwn`), for a kept group's members. */
  readonly keptStores = new Map<PlaceId, readonly HeldOwn[]>();
  /** The places with definitions, every one of them rejected (`keptOwn`). */
  readonly rejectedOnly = new Set<PlaceId>();

  public constructor(
    readonly pass: CorePass,
    readonly host: AdmissionHost,
    /**
     * The stores rejected by the previous pass, each with the places and paths it was rejected at, and those a rejection
     * cycle changes.
     */
    rejected: ReadonlyMap<number, ReadonlySet<Key>>,
    readonly cycling: ReadonlySet<number>,
  ) {
    pass.receivingDomain.reset();
    pass.receivingDomain.replayProof = (key) => inheritedProofOf(this, key);
    pass.receivingDomain.inferredProof = (key) => receivingProof(this, key);
    pass.receivingDomain.checkedRead = (key) => checkedReadProof(this, key);
    const { definitions, program } = pass;
    this.forgetsAtStart = pass.solver.forgets;
    for (const list of definitions.byKey.values()) {
      program.work.charge("indexSteps", list.length);
      for (const d of list) {
        const keys = rejected.get(d.uid);
        if (keys === undefined) continue;
        this.#rejectedKeys.add(d.key);
        for (const key of keys) {
          const retaken = this.retaken.get(key);
          if (retaken === undefined) this.retaken.set(key, [d]);
          else retaken.push(d);
        }
      }
    }
    for (const d of definitions.transferDefs)
      if (d.how === "parameter default") this.#defaulted.add(d.place);
    copyGraph(this);
    for (const d of [...definitions.storeDefs, ...definitions.transferDefs])
      if (
        (d.kind === "whole" || d.kind === "add") &&
        d.value !== undefined &&
        (d.how !== "argument" || pass.summaries.singleSite(d.fn)) &&
        !this.besideDefault(d)
      ) {
        // (one landing path and key per copied path, its copies' shared one, charged before it is made)
        const landed = new Map<
          readonly string[],
          { readonly at: readonly string[]; readonly key: Key }
        >();
        for (const { path, binding, strip, cellsKept, literal } of copySources(this, d.value)) {
          const written = writtenOf(program.place(binding).kind);
          const term = written === null ? null : permittedAt(written, strip);
          if (term === null && (written !== null || !this.inheriting.has(binding))) continue;
          let landing = landed.get(path);
          if (landing === undefined) {
            const at = keptSteps(
              this.work,
              d.path,
              d.kind === "add" && d.how !== "elements" ? ["element"] : [],
              path,
            );
            landing = { at, key: keptKey(this.work, d.place, at) };
            landed.set(path, landing);
            this.copyLandingKeys.add(landing.key);
          }
          const { at, key } = landing;
          if (term !== null) {
            this.writtenCopyLandings.push({ place: d.place, path: at, term });
            if (literal) this.literalLandings.add(key);
          } else
            this.inheritingCopyLandings.push({
              place: d.place,
              path: at,
              from: binding,
              strip,
              store: d,
              cellsKept,
            });
        }
      }
    for (const { path, term } of this.writtenCopyLandings)
      this.reach = Math.max(this.reach, path.length + levelsOf(this, term).length - 1);
    for (const { path } of this.inheritingCopyLandings) this.reach += path.length;
  }

  /** The keys a store was rejected at or a copy of a written or inheriting binding lands at, as a trie. */
  public get dirty(): KeyTrie {
    return (this.#dirty ??= new KeyTrie(
      this.work,
      "checks",
      // (#1072 R26: captures `this`, the admission)
      Retained.closure("Admission.dirty", () => [...this.#rejectedKeys, ...this.copyLandingKeys]),
    ));
  }

  /** The keys whole stores or adds, or dead arguments, reach, as a trie. */
  public get stored(): KeyTrie {
    const { definitions } = this.pass;
    return (this.#stored ??= new KeyTrie(
      this.work,
      "checks",
      // (#1072 R26: captures the pass's definition index, an owner)
      Retained.closure("Admission.stored", () => [
        ...[...definitions.byKey]
          .filter(([, list]) => list.some((d) => d.kind === "whole" || d.kind === "add"))
          .map(([key]) => key),
        ...definitions.deadArguments.keys(),
      ]),
    ));
  }

  /** The analysis's ledger, which the paths and keys built here are charged to (`keptKey`, `keptText`). */
  public get work(): WorkLedger {
    return this.pass.program.work;
  }

  public run<T>(work: Work<T>): T {
    // (a run inside a solver run is a read an inherited proof's run did not yield: refused, and counted for the tests'
    // corpora, #1072)
    if (this.pass.solver.running) {
      runsInsideSolverRuns += 1;
      throw new Error(
        "Admission ran a computation inside a solver run (#1072): yield it as a read.",
      );
    }
    return this.host.run(work);
  }

  /** `run` as a read (`Read`): run now outside a solver run, yielded inside an inherited proof (#1072). */
  public *runRead<T>(work: () => Work<T>): Reads<T> {
    return yield* read(() => this.run(work()), work);
  }

  /** The rejections made in this pass, counted. */
  public rejections = 0;

  /**
   * A definite contribution that does not fit at a place's path is rejected, a return against its own result's decision
   * too, so it leaves the result's contract (an argument stays: the parameter is its callee's).
   */
  public reject(d: Definition, root: PlaceId, path: readonly string[]): void {
    this.rejections += 1;
    this.refused.add(d.uid);
    if (d.how === "argument") return;
    let keys = this.newlyRejected.get(d.uid);
    if (keys === undefined) this.newlyRejected.set(d.uid, (keys = new Set()));
    keys.add(keptKey(this.work, root, path));
  }

  /** Leaves out of the next pass what the verdict on the stores calls wrong: a store, a literal's cell, a join's side. */
  public leaveOut({ brings, path }: Pick<Judged, "brings" | "path">): void {
    if (brings === null) return;
    if (typeof brings === "number") this.newlyRejected.set(joinedOperand(brings), new Set());
    else this.reject(brings, brings.place, path);
  }

  /**
   * ADR 0021 1.6: source order, in which a declaration's start value comes before every other store into its place; a
   * single-site parameter's is its argument.
   */
  public sourceOrder(d: Definition): number {
    return d.how === "initializer" || (d.how === "argument" && this.pass.summaries.singleSite(d.fn))
      ? -1
      : d.site.file * 1e9 + d.site.start;
  }

  /**
   * ADR 0021 1.5: an argument for an unannotated parameter with a default. Each call types such a parameter from its
   * argument, and the default is the parameter's start value, checked once at the function against the body: the
   * argument decides nothing and is no candidate, so the two never constrain each other. Without a default a single-site
   * argument is the start value; a written parameter checks every argument.
   */
  public besideDefault(d: Definition): boolean {
    return (
      d.how === "argument" &&
      this.#defaulted.has(d.place) &&
      writtenOf(this.pass.program.place(d.place).kind) === null
    );
  }

  public atCopy(root: PlaceId, path: readonly string[]): boolean {
    return atCopy(this, root, path);
  }

  /** A store's value at the path below its destination, at the store's node. */
  public valueAt(d: Definition, at: Rest): Item[] {
    return readNow(this.valueAtRead(d, at));
  }

  /** `valueAt` as a read (`Read`): run now outside a solver run, yielded inside an inherited proof (#1072). */
  public *valueAtRead(d: Definition, at: Rest): Reads<Item[]> {
    this.pass.program.work.charge("checks");
    if (d.kind === "const")
      return restRef(this.pass.contract, at).length === 0 ? [...(d.items ?? [])] : [];
    return yield* this.itemsRead(d.value!, d.node, at);
  }

  /** `items` as a read: inside an inherited proof the solver's. */
  public *itemsRead(value: PlaceId, node: FlowNode, at: Rest): Reads<Item[]> {
    const values = this.pass.values;
    return yield* read(
      () => this.items(value, node, at),
      function* () {
        return withoutEmpty(yield* values.storedItems(value, node, at));
      },
    );
  }

  /** A value's items at a node and a path, the solver's. */
  public items(value: PlaceId, node: FlowNode, at: Rest): Item[] {
    return withoutEmpty(this.run(this.pass.values.storedItems(value, node, at)));
  }

  /**
   * A place's path as a label's recipe (`labels.ts`): a dict's element step is its `entry`, by the contract now or by
   * `written` where it reaches, asking no solver. Each step is spelled here, a
   * property by its written name (`propertyName`), so the text made later asks nothing; one spelling is one recipe.
   */
  public labelOf(place: PlaceId, path: readonly string[], written: TypeTerm | null = null): Label {
    const { contract } = this.pass;
    let label = labelRoot(contract, place);
    // (the written type at each prefix one step below the one before, never walked again from its root, #1194)
    let term = written;
    path.forEach((step, index) => {
      if (step !== "element") label = labelBelow(label, propertyName(step));
      else {
        const tags =
          term !== null
            ? typeTags(term)
            : withoutEmpty(this.stepKinds(keyOf(place, path.slice(0, index)))).map(
                (item) => item.tag,
              );
        label = labelBelow(label, elementStep(tags));
      }
      if (term !== null) term = termAt(term, [step]);
    });
    return label;
  }

  /**
   * `labelOf` for a decided cursor: its parent's recipe one step on, each cursor's once (`#keyLabels`), an element
   * step's kinds asked of its parent's key, shallowest first; its place is unwritten (its family's shape requires it).
   */
  public labelOfKey(key: KeyId): Label {
    const { contract } = this.pass;
    const way: KeyId[] = [];
    let at: KeyId | null = key;
    for (
      ;
      at !== null && keyIdPath(at) !== 0 && !this.#keyLabels.has(at);
      at = keyIdParent(contract, at)
    )
      way.push(at);
    let label =
      at === null || keyIdPath(at) === 0
        ? labelRoot(contract, keyIdPlace(key))
        : this.#keyLabels.get(at)!;
    for (let index = way.length - 1; index >= 0; index -= 1) {
      const id = way[index]!;
      const step = keyIdStep(contract, id);
      if (step !== "element") label = labelBelow(label, propertyName(step));
      else {
        const parent = keyParentIn(contract, id)!;
        const tags = withoutEmpty(this.stepKinds(parent)).map((item) => item.tag);
        label = labelBelow(label, elementStep(tags));
      }
      this.#keyLabels.set(id, label);
    }
    return label;
  }

  /** A label's element step's kinds: the key's contract. */
  private stepKinds(key: Key): readonly Item[] {
    return this.run(this.pass.contract.contractOf(key));
  }

  /** `labelOf`'s text made plain, for a check that charges the text it keeps itself (`labelPlainText`). */
  public pathLabel(place: PlaceId, path: readonly string[]): string {
    return labelPlainText(this.labelOf(place, path));
  }

  public groups(): readonly DecidedAt[] {
    return groups(this);
  }

  public compareLanded(): void {
    compareLanded(this);
  }

  /** `stopDecision` of a decided path in its identity (`DecidedAt`: a cursor's key alone). */
  public stopDecision(at: DecidedAt): void {
    stopDecision(this, at);
  }

  /** `decisionStopped` of a decided path in its identity. */
  public decisionStoppedAt(at: DecidedAt): boolean {
    return decisionStoppedAt(this, at);
  }

  public decisionStopped(place: PlaceId, path: readonly string[]): boolean {
    return this.decisionStoppedAt({ root: place, path });
  }

  /**
   * #2289: `earliestDecider`'s scan of a view (`scanView`), as a literal's cell describes its elements through it: the
   * cell's module reaches the scan here, since the scan reads the cell's.
   */
  public scanView(
    stops: Parameters<typeof scanView>[1],
    at: Parameters<typeof scanView>[2],
    asked: Parameters<typeof scanView>[3],
    into: Parameters<typeof scanView>[4],
    depthsOf: Parameters<typeof scanView>[5],
    from?: Parameters<typeof scanView>[6],
    batch?: Parameters<typeof scanView>[7],
  ): ReturnType<typeof scanView> {
    return scanView(this, stops, at, asked, into, depthsOf, from, batch);
  }

  /** #2289: whether a path's own decision met a literal's element a stop left undecided (`budgetUndecided`). */
  public budgetUndecidedKey(at: DecidedAt): boolean {
    return budgetUndecidedKey(this, at);
  }

  /**
   * #2289: whether a stop left a literal's element on a key's path undecided (`budgetUndecided`), at the key, or
   * with `above` at the key or a key above it (the readers after the pass's decisions, where no decision runs).
   */
  public budgetUndecidedAt(place: PlaceId, path: readonly string[], above: boolean): boolean {
    for (const at of this.budgetUndecided.values()) {
      this.pass.program.work.charge("checks");
      if (at.place !== place || at.path.length > path.length) continue;
      if (!above && at.path.length !== path.length) continue;
      if (at.path.every((step, index) => path[index] === step)) return true;
    }
    return false;
  }

  /** The decision of a decided path in its identity (`DecidedAt`: a cursor's key alone, its steps never made). */
  public decide(at: DecidedAt, lazily?: boolean): Decision | null {
    return decide(this, at, lazily);
  }

  /**
   * A decision's work record: a cursor's path not made but named by its key, its steps kept in the pass's one packet of
   * cursor decisions' paths (`decisionPacket`).
   */
  public decisionWork(
    at: DecidedAt,
    units: number,
    allowance: number,
    stopped: boolean,
  ): DecisionWork {
    if (at.key === undefined) return { place: at.root, path: at.path, units, allowance, stopped };
    // (its path's nodes the packet lacks added, charged, as its record is made: one packet a pass, each node once)
    const index = appendKeyId(this.pass.contract, this.#decisionPacket, at.key);
    // (the record holds the packet alone, never the admission: the analysis's output)
    const packet = this.#decisionPacket;
    return {
      place: at.root,
      get path(): readonly string[] {
        return packetPath(packet, index);
      },
      units,
      allowance,
      stopped,
    };
  }

  /** A decided path's steps, made: a cursor's through the charged boundary (`stepsOfId`), for a stop's stores. */
  public stepsAt(at: DecidedAt): Steps {
    return at.key === undefined ? at.path : stepsOfId(this.pass.contract, at.key);
  }

  public storeRequirement(place: PlaceId, path: readonly string[]): TypeTerm | null {
    return storeRequirement(this, place, path);
  }

  public admitted(place: PlaceId, path: readonly string[]): ItemTag[] {
    return admitted(this, place, path);
  }

  public retained(
    place: PlaceId,
    path: readonly string[],
  ): { readonly tags: ItemTag[]; readonly inherited: boolean } | null {
    return retained(this, place, path);
  }

  public inheritsWritten(place: PlaceId, path: readonly string[]): boolean {
    return inheritsWritten(this, place, path);
  }

  /**
   * A value's contract items for the quiet path, `null` with an unknown; one whose kind is possible only through
   * external data keeps its mark (`Item.extOnly`), which the plain-scalar shortcut reads (#2727).
   */
  public quietKinds(value: PlaceId | undefined): Item[] | null {
    if (value === undefined) return null;
    const items = withoutEmpty(this.run(this.pass.contract.contractOfValueAt(value, [])));
    return items.length === 0 || items.some((item) => item.tag === "unknown") ? null : items;
  }

  /** The value side's decisions the carrier table asks before it carries (`carriers.ts`). */
  readonly #dispatch: Dispatch = {
    kinds: (of) =>
      new Set(this.run(this.pass.contract.contractOfValue(of)).map((item) => item.tag)),
    reference: (receiver) => heldReference(this.run(this.pass.contract.valueReceiver(receiver))),
    joined: (operand) => this.pass.lists.joined(operand),
  };

  /** The values a value carries, with the path into each its value is read at: the carrier table's (`carried`). */
  public carriersOf(
    value: PlaceId,
    strip: readonly string[],
  ): readonly (readonly [PlaceId, readonly string[], CarrierRole, number])[] {
    return carried(this.pass.program, value, strip, this.#dispatch);
  }

  /** `carriersOf` of a `Strip`, each operand's strip in its form (`copySources`). */
  public carriersBy<S extends Strip<S>>(
    value: PlaceId,
    strip: S,
  ): readonly (readonly [PlaceId, S, CarrierRole, number])[] {
    return carriedBy(this.pass.program, value, strip, this.#dispatch);
  }

  /** An array of steps as a `Strip` (`carried`'s). */
  public arrayStrip(steps: readonly string[]): StepsStrip {
    return arrayStrip(this.pass.program, steps);
  }

  /** Whether the receiver's or the key's decision leaves a value's operation its own value. */
  public keepsOwn(value: PlaceId): boolean {
    return keepsOwn(this.pass.program, value, this.#dispatch);
  }

  /** `keepsOwn` with the receiver's decision a read (`Read`, #1072). */
  public keepsOwnRead(value: PlaceId): Reads<boolean> {
    return keepsOwnRead(this.pass.program, value, (receiver) =>
      this.#dispatchReads.reference(receiver),
    );
  }

  /** `carriersOf` with the value side's decisions reads (`Read`, #1072). */
  public *carriersOfRead(
    value: PlaceId,
    strip: readonly string[],
  ): Reads<readonly (readonly [PlaceId, readonly string[], CarrierRole, number])[]> {
    const { program } = this.pass;
    return (yield* carriedByRead(
      program,
      value,
      arrayStrip(program, strip),
      this.#dispatchReads,
    )).map(([operand, below, role, position]) => [operand, below.steps, role, position] as const);
  }

  /** `#dispatch` with its decisions reads (`Read`, #1072): run now outside a solver run, yielded inside one. */
  readonly #dispatchReads: DispatchReads = ((admission) => ({
    *kinds(of) {
      const items = yield* admission.runRead(() => admission.pass.contract.contractOfValue(of));
      return new Set(items.map((item) => item.tag));
    },
    *reference(receiver) {
      const decided = yield* admission.runRead(() =>
        admission.pass.contract.valueReceiver(receiver),
      );
      return heldReference(decided);
    },
    joined: (operand) => admission.pass.lists.joined(operand),
  }))(this);

  /** A literal's term at one step: an object's property by its step, a collection's element; built once per literal. */
  public termAt(term: TypeTerm, step: string): TypeTerm | undefined {
    const { work } = this.pass.program;
    work.charge("checks");
    if (term.kind === "list" || term.kind === "set" || term.kind === "dict")
      return step === "element" ? term.element : undefined;
    if (term.kind !== "object") return undefined;
    let fields = this.#fields.get(term);
    if (fields === undefined) {
      fields = new Map();
      for (const property of term.properties ?? []) {
        work.charge("indexSteps");
        const at = propertyStep(property.name);
        if (!fields.has(at)) fields.set(at, property.type);
      }
      this.#fields.set(term, fields);
    }
    // V30 §19: a choice object's selected value, its `value` where it has one, else its `text`
    if (step === SELECTED_VALUE) return fields.get("value");
    if (step === SELECTED_TEXT) return fields.has("value") ? undefined : fields.get("text");
    return fields.get(step);
  }

  public literalChildren(value: PlaceId, step: string): Definition[] {
    return literalChildren(this, value, step);
  }

  public offendingAt(
    d: Definition,
    at: Steps,
    leaf: (items: readonly Item[]) => boolean,
    landing: boolean,
  ): Definition | null {
    return offendingAt(this, d, at, leaf, landing);
  }

  public siteAt(d: Definition, at: Steps, leaf: (items: readonly Item[]) => boolean): SourceSite {
    return siteAt(this, d, at, leaf);
  }

  public storesAt(value: PlaceId, step: string): readonly Definition[] {
    return storesAt(this, value, step);
  }

  public ingressSiteOf(d: Definition, at: Steps, item?: Item): SourceSite {
    return ingressSiteOf(this, d, at, item);
  }

  public namedExternalSite(d: Definition, at: Steps): SourceSite | null {
    return namedExternalSite(this, d, at);
  }

  public ownReadItem(item: Item, d: Definition): boolean {
    return ownReadItem(this, item, d);
  }

  public wholeBelow(value: PlaceId, at: Steps): PlaceId | null {
    return wholeBelow(this, value, at);
  }

  public literalElements(
    order: <T>(list: readonly T[]) => T[],
    error: (
      site: SourceSite,
      found: {
        readonly d: Definition;
        readonly cell: PlaceId;
        readonly path: readonly string[];
        readonly decided: readonly ItemTag[];
        readonly earliest: readonly ItemTag[];
        readonly kinds: readonly ItemTag[];
        readonly atCopy: boolean;
        readonly optional?: MixedOptional;
        readonly shown?: MixedSteps;
      },
    ) => void,
    undecided?: (cell: PlaceId) => void,
    stopped?: (cell: PlaceId) => void,
  ): void {
    literalElements(this, order, error, undecided, stopped);
  }

  public joinElements(
    order: <T>(list: readonly T[]) => T[],
    error: (found: {
      readonly c: Join;
      readonly path: readonly string[];
      readonly earliest: readonly ItemTag[];
      readonly kinds: readonly ItemTag[];
      readonly value: PlaceId;
      readonly levels: readonly (readonly ItemTag[])[] | null;
      readonly optional?: MixedOptional;
      readonly shown?: MixedSteps;
      readonly collection: "list" | "set";
      readonly joined: "list" | "set" | null;
    }) => void,
    undecided?: (value: PlaceId) => void,
    stopped?: (value: PlaceId) => void,
  ): void {
    joinElements(this, order, error, undecided, stopped);
  }

  public typedByDefault(value: PlaceId): boolean {
    return typedByDefault(this, value);
  }

  /** A store's destination: the stored value's path; an added value's the collection's element. */
  public destPath(d: Definition): readonly string[] {
    return destinationOf(d);
  }

  public ownIngress(item: Item, d: Definition, at: Steps): boolean {
    return ownIngress(this, item, d, at);
  }

  public cellSited(site: SourceSite, item: Item, d: Definition): SourceSite {
    return cellSited(this, site, item, d);
  }

  public contributionSited(site: SourceSite, item: Item, d: Definition): SourceSite {
    return contributionSited(this, site, item, d);
  }

  public boundaryAt(d: Definition): void {
    boundaryAt(this, d);
  }

  public boundaryFor(item: Item, here: Obligation | (() => Obligation) | null): void {
    boundaryFor(this, item, here);
  }

  public boundariesAt(items: readonly Item[], here: Obligation | null): void {
    boundariesAt(this, items, here);
  }

  public ingressStores(): void {
    ingressStores(this);
  }

  public publish(): void {
    publish(this);
  }
}
