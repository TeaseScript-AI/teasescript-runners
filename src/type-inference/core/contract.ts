import { edgesOf, type Contributions, type FlowSink } from "./contract/contributions.js";
import type { PlaceId, TypeTerm } from "../graph.js";
import type { CorePass } from "./answers.js";
import { countApart, joinParts, keep, textUnits, type WorkLedger } from "./budget.js";
import {
  aliasWriter,
  boundClass,
  classMixed,
  classOf,
  classWriters,
  readClass,
  readSnapshot,
} from "./contract/classes.js";
import { gathered } from "./contract/gather.js";
import {
  choiceKeysStored,
  copiedKey,
  identityOf,
  identityWork,
  keyIdentity,
  keyIdentityWork,
  resultKey,
  structureOf,
  structureWork,
} from "./contract/identity.js";
import { entered, ingressOf } from "./contract/ingress.js";
import {
  contractOf,
  contractOfMade,
  contractRead,
  keyContract,
  keyMemberAt,
  literalRoute,
  handleMember,
  receiverKinds,
  refReceiver,
  severalElements,
  subAt,
  type Several,
  valueReceiver,
  writtenStores,
} from "./contract/key-contract.js";
import { entryAt } from "./contract/levels.js";
import type { ValueKind } from "../../values/value-kinds.js";
import {
  heldBelow,
  indexWork,
  kindsPart,
  literalIndex,
  loneRead,
  namesPart,
  pathDepth,
  pathIdOf,
  pathLast,
  pathParent,
  pathStep,
  pathSteps,
  signatureWork,
  standsAlong,
} from "./contract/literal-index.js";
import { contractOfLiteral, indexItems } from "./contract/literal-items.js";
import {
  canonicalKey,
  isKeyId,
  keptKeyBelowIn,
  keyAt,
  keyDepthIn,
  keyIdAt,
  keyIdOf,
  keyIdPath,
  keyIdPlace,
  keyLastIn,
  keyOfId,
  keyParentIn,
  memberStepIn,
  memberStepOf,
  spanRef,
  stepsArray,
  stepsOfId,
  type CanonicalKey,
  type PathFacts,
  type Rest,
} from "./contract/key-ids.js";
import { keyLane, wrapperShape } from "./contract/lanes.js";
import { newHolder } from "./contract/marks.js";
import { ContractCounters, SupportIds } from "./contract/model.js";
import type {
  ChainRoot,
  ChoiceGroup,
  EntryDraft,
  GatherSite,
  Holder,
  Identity,
  IdentityWork,
  IndexNode,
  KeptClass,
  LiteralIndex,
  LoneRead,
  NodeShape,
  OtherGroup,
  PrefixEntry,
  PrefixFrame,
  PrefixStores,
  Presence,
  PresenceStep,
  PropertyIndex,
  PropertyReads,
  StoppedKey,
  StoredChoiceKeys,
  SubSource,
  ValueEntry,
  WrapperHop,
} from "./contract/model.js";
import { choiceOptions, plusRepeatOf } from "./contract/class-groups.js";
import { presenceOf } from "./contract/objects.js";
import { chainOf, literalHop, remember } from "./contract/positions.js";
import { relevantSubs, subSources } from "./contract/prefix-index/layers.js";
import { prefixStores, prefixWork } from "./contract/prefix-index/stores.js";
import { offendingStores, summaryPresence } from "./contract/prefix-index/summaries.js";
import {
  contractOfValue,
  contractOfValueAt,
  defaultKinds,
  expectedOf,
  type Landing,
  landing,
  onlyNull,
} from "./contract/value-kinds.js";
import {
  keyOf,
  keptPath,
  keyPath,
  keyPlace,
  sortCost,
  type Definition,
  type Key,
} from "./definitions.js";
import type { FlowNode } from "./flow-graph.js";
import type { ContextWord, Item, Writer } from "./items.js";
import type { PlusIndex } from "./indexes/plus-index.js";
import type { ValueConstraint } from "./program.js";
import { pathPosition, twoElementSteps } from "./indexes/nesting.js";
import { everyRecordKept, type Work } from "./solver.js";
import type { ReadRoute } from "./values.js";
export { choiceItems, choiceLabels, WIDE } from "./contract/choices.js";
export {
  carried,
  carriesUnknownNull,
  convertedDefault,
  defaultBeside,
  ineligible,
  knownText,
  emptyAt,
  heldReference,
  hostAt,
  ingressNull,
  MEMBER_KINDS,
  isPlain,
  plainItems,
  HELD,
  ONLY_NULL,
  OPAQUE_MEMBER,
  OWN_SELECTION,
  passedDefault,
  propertyOnly,
  REFERENCE,
  selectedFallback,
  toggleItems,
  typedDefault,
  undecided,
  unknownItem,
} from "./contract/kinds.js";
export { formAnswerItems } from "./contract/form-answers.js";
export type {
  ChainRoot,
  ChoiceGroup,
  ChoicePart,
  ContractFacts,
  GatherSite,
  IndexNode,
  KeptClass,
  LiteralIndex,
  LoneRead,
  PrefixStores,
  PresenceStep,
  StoppedKey,
  StoredChoiceKeys,
  SubSource,
  TypeAt,
  ValueClass,
  WrapperHop,
} from "./contract/model.js";
export { plusElements } from "./contract/operations.js";
export { operatorOf } from "./operation-rows/gives.js";
export {
  annotationTags,
  conversionKind,
  defaultOf,
  termAt,
  typeKinds,
  typeTags,
  writtenOf,
  writtenPart,
  writtenTypeSteps,
} from "./contract/terms.js";
export { writtenDefault, WrittenDefaults } from "./contract/written-default.js";
import { amend, Retained } from "./retained/retained.js";
export { presenceSteps } from "./contract/prefix-index/tries.js";
export { withOwnSelection } from "./contract/value-kinds.js";

/*
 * long-comment -- invariant: what a key's contract holds and the two indexes it reads
 * The contract: the kinds a key can hold on any run, flow-insensitively: every kept definition's value kinds, a
 * written type's tags, `unknown` with its reasons for what the core does not model. An element key's contract is the
 * elements' kinds, with the emptiness mark where a source may leave the collection empty. It reads its sources through
 * two indexes that share every source by one identity: a prefix's whole stores (`prefixStores`, one entry per source
 * identity, with the stores that brought it) and a literal's structure (`literalIndex`). The marks live beside
 * identity, in one holder per source and projection, whose references compose and are never copied.
 */

/**
 * The contract side's per-pass state, its stop bookkeeping, and its entry points. Most public methods delegate to a
 * function of `contract/` (of the same name, or with `In` for `keyParent`, `keyLast` and `keyDepth`); `contract/`
 * modules call one another through them where a direct import would close a cycle, so none imports a sibling that
 * imports it back (`check:imports` refuses a value-import cycle). The fields are public for `contract/`; some are also
 * read or written outside it (#2745).
 */
export class Contract {
  readonly facts = new ContractCounters();
  /** The support nodes' ids (`tries.ts`, `made`). */
  readonly supportIds = new SupportIds();
  readonly prefix = Retained.map<CanonicalKey, PrefixStores>("Contract.prefix");
  /** The prefixes under discovery (`prefixWork`), each by its frame, so a query reaching one again reads it as it stands. */
  readonly discovering = Retained.map<CanonicalKey, PrefixFrame>("Contract.discovering");
  readonly keys = Retained.map<CanonicalKey, Identity>("Contract.keys");
  readonly identities = Retained.map<PlaceId, Identity>("Contract.identities");
  readonly holders = Retained.map<string, Holder>("Contract.holders");
  readonly literals = Retained.map<PlaceId, LiteralIndex>("Contract.literals");
  /** The literals whose index is being built, each its own cycle's stop (`own`). */
  readonly indexing = Retained.set<PlaceId>("Contract.indexing");
  /**
   * The paths of the literal indexes, each made once per pass as it is first asked: a path is its parent's
   * and one step, keeping that step alone, never its whole text; its id orders and names it in a literal's signature
   * and structure. The empty path is id 0.
   */
  readonly pathParents: number[] = Retained.arena("Contract.pathParents", [-1]);
  readonly pathDepths: number[] = Retained.arena("Contract.pathDepths", [0]);
  readonly pathLastSteps: string[] = Retained.arena("Contract.pathLastSteps", [""]);
  readonly pathChildren: (Map<string, number> | undefined)[] =
    Retained.arena("Contract.pathChildren");
  /**
   * Per path (`key-ids.ts`), made with it from its parent's in constant work: its first step, the
   * nearest path at or above it whose last step a built-in value answers (`memberStep`), 0 for none, whether every
   * step is a property's (`propertyOnly`), and whether every step is one a position advances by (`positionStep`, #1605).
   */
  readonly pathFirstSteps: string[] = Retained.arena("Contract.pathFirstSteps", [""]);
  readonly pathMembers: number[] = Retained.arena("Contract.pathMembers", [0]);
  readonly pathProperties: boolean[] = Retained.arena("Contract.pathProperties", [true]);
  readonly pathPositions: boolean[] = Retained.arena("Contract.pathPositions", [true]);
  /**
   * Per path of the arena, what the cursors derive from it, each made once and kept (`PathFacts`, `factsOf`).
   */
  readonly pathFacts = Retained.map<number, PathFacts>("Contract.pathFacts");
  /** What the key cursors' conversions made, by place and path (`keyOfId`). */
  readonly keyTexts = Retained.map<PlaceId, Map<number, Key>>("Contract.keyTexts");
  readonly signatures = Retained.map<PlaceId, string>("Contract.signatures");
  /** The shapes of literal indexes' nodes (`nodeShape`), interned. */
  readonly #nodeShapes = Retained.map<string, string>("Contract.#nodeShapes");
  /**
   * #1203: per literal path's computed values on either side that hold classes of computed-key loads (`othersAt`),
   * the classes a read below their root takes: in order, those of computed-key loads as one `null` where the first of
   * them stands, which answer there together (`loadsBelow`), so no read passes them one by one.
   */
  readonly othersBelowOf = Retained.weakMap<readonly OtherGroup[], readonly (OtherGroup | null)[]>(
    "Contract.othersBelowOf",
  );
  /** #1384: the pass's index of its `+` runs' terms by the properties they hold (`plusRun`), once one is asked. */
  plusIndex: PlusIndex | null = null;
  /** Each value's structure identity (`structureOf`), and its interned shapes. */
  readonly structures = Retained.map<PlaceId, string>("Contract.structures");
  readonly #structureIds = Retained.map<string, string>("Contract.#structureIds");
  /** The structures that hold a carrier whose operand read is marked below it (`guardsBelow`): no level's members. */
  readonly markedStructures = Retained.set<string>("Contract.markedStructures");
  /**
   * #1456: per prefix's stores whose entries are closed objects, its property index, or its reads until the folds they
   * would save reach the index's construction (`propertyItems`).
   */
  readonly propertyIndexes = Retained.weakMap<PrefixStores, PropertyIndex | PropertyReads>(
    "Contract.propertyIndexes",
  );

  /** The value-side literal reads that passed an element step over a copy, by literal, path and node. */
  readonly overCopy = Retained.set<string>("Contract.overCopy");

  /**
   * The paths whose admission decision stopped at its demand allowance, by place (`stop`): a text key's steps, a cursor's
   * path id; and per place the cursors' paths found at or below one, climbed once between stops.
   */
  readonly #stopped = Retained.map<PlaceId, (readonly string[] | number)[]>("Contract.#stopped");
  readonly #belowStop = Retained.map<PlaceId, Map<number, boolean>>("Contract.#belowStop");
  /**
   * The demands whose runs asked whether a key stopped, by place, with the keys they asked (`#asked`, `stop`): one key
   * as itself, several as a set; kept only for a place a decision can still stop (`#stops.open`, #1599).
   */
  readonly #askers = Retained.map<PlaceId, Map<string, CanonicalKey | Set<CanonicalKey>>>(
    "Contract.#askers",
  );
  /**
   * #1599: per place, how many of the decisions that can stop it have not ended (admission's groups by their root,
   * `openDecisions`, `decided`); a place absent from it no decision stops, so nothing asked of it is kept. `null` while
   * every place may still stop: before the groups are known, and in a pass whose targets decide receivers (#1275,
   * `targetsDecide`) until those have run (`closeDecisions`). With it, in a record (#1072): `#stopped`'s count of
   * stopped paths (`stoppedCount`), and `deciding`, whether a decision of the pass can still stop: else nothing a stop
   * forgets by is kept (`#close`).
   */
  readonly #stops = Retained.record<{
    open: Map<PlaceId, number> | null;
    stoppedCount: number;
    deciding: boolean;
  }>("Contract.stops", { open: null, stoppedCount: 0, deciding: true });
  /** The pass's targets decide the receivers of its selecting stores (#1275, `analyseCore`): any place may stop there. */
  targetsDecide = false;
  /**
   * The demands of the property and index reads' occurrence answers and of the positions (`positions.ts`) made since the
   * last stop (`contractOfValue`, `stop`).
   */
  readonly occurrences: string[] = Retained.array("Contract.occurrences");
  /** How many computations of the identity layer and collections of marks are running (`settle`, `collectMarks`). */
  readonly building = Retained.record("Contract.building", { depth: 0 });
  /** Per value, its chain of property reads of a read, or `null` (`chainOf`). */
  readonly chains = Retained.map<PlaceId, ChainRoot | null>("Contract.chains");

  public constructor(readonly pass: CorePass) {
    Retained.owner(this, "Contract");
  }

  /**
   * An admission decision that stopped at its demand allowance leaves its key's contract `unknown` with
   * the reason `budget` for every read, and every key's below it: `contractOf` and every value read of such a key
   * (`Values.keyItems`) answer `STOPPED` before their memo, so whatever reads it, directly or composed, carries it. The
   * pass in which a decision stops is not settled: the next starts with the key stopped (`analyseCore`),
   * so no result read the key before its stop, in any order. An answer the solver kept before the stop read the key if
   * its run asked whether the key, or one below it, stopped (`stopped`, `keyStopped`): the solver forgets those answers
   * and every answer that read one of them (`Solver.forget`), so each next read of them reaches the stop (#1403);
   * an answer that never asked is kept. A property or index read's occurrence answer and every position
   * (`positions.ts`) made since the last stop are forgotten too, and no position stands past a wrapper of a stopped place
   * (`wrapperHop`).
   */
  public stop(place: PlaceId, path: readonly string[]): void {
    // (a wrapper's family stops at its cursor, its path's steps inspected and charged once: `stopKey`)
    if (path.length > 0 && keyLane(this, place, path[0]!) === "cursor") {
      this.stopKey(keyIdOf(this, place, path));
      return;
    }
    this.#stopAt(place, path);
  }

  /** `stop` for a key in its identity: a cursor stops at its path's id, never its text. */
  public stopKey(asked: Key): void {
    const key = this.canonicalKey(asked);
    if (isKeyId(key)) this.#stopAt(keyIdPlace(key), keyIdPath(key));
    else this.#stopAt(keyPlace(key), keyPath(key));
  }

  #stopAt(place: PlaceId, path: readonly string[] | number): void {
    const paths = this.#stopped.get(place);
    if (paths === undefined)
      this.#stopped.set(place, Retained.array("Contract.#stopped[]", [path]));
    else paths.push(path);
    this.#stops.stoppedCount += 1;
    this.#belowStop.delete(place);
    // (an asked key at or below the stop: a text's by its steps; a cursor's, of a cursor stop, by climbing to its depth,
    // each step counted with the asks; a place's own key's stop is above every key of the place)
    const below = (key: Key): boolean => {
      if (typeof path !== "number") {
        if (isKeyId(key)) return path.length === 0;
        const steps = keyPath(key);
        return path.length <= steps.length && path.every((step, i) => steps[i] === step);
      }
      if (!isKeyId(key)) return false;
      let at = keyIdPath(key);
      const depth = this.pathDepths[path]!;
      countApart(this.work, "stopAsks", Math.max(0, this.pathDepths[at]! - depth));
      while (this.pathDepths[at]! > depth) at = this.pathParents[at]!;
      return at === path;
    };
    const askers = [...(this.#askers.get(place) ?? [])];
    this.pass.solver.forget(
      askers
        .filter(([, keys]) => (typeof keys === "object" ? [...keys].some(below) : below(keys)))
        .map(([demand]) => demand),
    );
    this.pass.solver.forget(this.occurrences);
    this.occurrences.length = 0;
  }

  /** The running demand asked whether `key` stopped: kept for `stop`, each new ask counted apart from the allowance. */
  #asked(place: PlaceId, key: () => CanonicalKey): void {
    const demand = this.pass.solver.reading;
    // (a place no decision can still stop: no stop forgets by what is asked of it, #1599)
    if (
      demand === null ||
      !this.#stops.deciding ||
      (this.#stops.open !== null && !this.#stops.open.has(place))
    )
      return;
    this.pass.solver.mayForget(demand);
    let byDemand = this.#askers.get(place);
    if (byDemand === undefined)
      this.#askers.set(place, (byDemand = Retained.map("Contract.#askers[]")));
    const keys = byDemand.get(demand);
    const asked = key();
    if (keys === asked || (typeof keys === "object" && keys.has(asked))) return;
    if (keys === undefined) byDemand.set(demand, asked);
    else if (typeof keys === "object") keys.add(asked);
    else byDemand.set(demand, Retained.set("Contract.#askers[][]", [keys, asked]));
    countApart(this.work, "stopAsks");
  }

  public remember(demand: string): void {
    if (!this.#stops.deciding) return;
    remember(this, demand);
    this.pass.solver.mayForget(demand);
  }

  /**
   * #1599: the decisions admission's walk makes (its groups, `Consumers.check`), the only ones besides a pass's targets'
   * that can stop (`consumers/stores/stores.ts`'s `decide`; a lazily decided copy path never does): each place is kept for what
   * a stop forgets by until its last group's decision ends (`decided`), and what was asked of any other is dropped.
   */
  public openDecisions(groups: readonly { readonly root: PlaceId }[]): void {
    if (!this.#stops.deciding || this.targetsDecide || everyRecordKept()) return;
    const open = Retained.map<PlaceId, number>("Contract.#stops.open");
    for (const { root } of groups) open.set(root, (open.get(root) ?? 0) + 1);
    amend(this);
    this.#stops.open = open;
    for (const place of this.#askers.keys()) if (!open.has(place)) this.#askers.delete(place);
    if (open.size === 0) this.#close();
  }

  /**
   * A group's decision at `root` ended: once the place's last has, no stop forgets by what was asked of it; once every
   * place's has, nothing a stop forgets by is kept (`#close`).
   */
  public decided(root: PlaceId): void {
    const open = this.#stops.open;
    const left = open?.get(root);
    if (open === null || left === undefined) return;
    if (left > 1) {
      open.set(root, left - 1);
      return;
    }
    open.delete(root);
    this.#askers.delete(root);
    if (open.size === 0) this.#close();
  }

  /**
   * No decision of the pass stops from now on: where its targets decide receivers once they have (`Consumers.check`),
   * and after a stop (`Consumers.finish`); elsewhere already when its last group's decision ended (`decided`).
   */
  public closeDecisions(): void {
    this.#close();
  }

  /** Nothing a stop forgets by is kept from now on: each asker, each demand's readers, the occurrences (#1599). */
  #close(): void {
    if (!this.#stops.deciding) return;
    amend(this);
    this.#stops.deciding = false;
    this.#askers.clear();
    this.occurrences.length = 0;
    this.pass.solver.closeForgetting();
  }

  /**
   * The keys whose decision stopped (`stop`), the set the next pass starts with: self-contained steps, a cursor's made
   * through the charged boundary (`stepsOfId`), since no path id leaves its pass. Not recorded as asked, as are the
   * three getters below (unlike `stopped` and `keyStopped`): read one inside a demand only where that demand, or one
   * its answer reads (`pushedRun`), is remembered (`remember`), or once no decision of the pass can still stop
   * (`#close`).
   */
  public stoppedKeys(): readonly StoppedKey[] {
    return [...this.#stopped].flatMap(([place, paths]) =>
      paths.map((path) => ({
        place,
        path: typeof path === "number" ? stepsArray(stepsOfId(this, keyIdAt(place, path))) : path,
      })),
    );
  }

  /** How many decisions stopped (`stop`). Not recorded as asked (`stoppedKeys`). */
  public get stoppedCount(): number {
    return this.#stops.stoppedCount;
  }

  /** Whether any decision stopped (`stop`). Not recorded as asked (`stoppedKeys`). */
  public get anyStopped(): boolean {
    return this.#stopped.size > 0;
  }

  /**
   * The places some decision stopped at (`stop`), each once, as a lookup: none of their keys made. Not recorded as
   * asked (`stoppedKeys`).
   */
  public get stoppedPlaces(): ReadonlyMap<PlaceId, unknown> {
    return this.#stopped;
  }

  /** Whether the decision of `place` at `path`, or at a key above it, stopped (`stop`); the running demand asked. */
  public stopped(place: PlaceId, path: readonly string[]): boolean {
    // (a wrapper's family is asked by its cursor, so one key is never asked in two forms)
    if (path.length > 0 && keyLane(this, place, path[0]!) === "cursor")
      return this.keyStopped(keyIdOf(this, place, path));
    this.#asked(place, () => keyAt(this, place, path));
    return this.#stoppedAt(place, path);
  }

  /**
   * Whether a key lies below its place's cut depth (#2764): its answer is then the cut's unknown, never a demand.
   */
  public cutAt(asked: Key): boolean {
    const key = this.canonicalKey(asked);
    // (a cut depth is 1 or more: a path of fewer than two element steps is never below it, and asks for no index)
    if (keyDepthIn(this, key) < 2 || (!isKeyId(key) && !twoElementSteps(key))) return false;
    const place = keyPlace(key);
    if (!this.pass.nesting.cuts(place)) return false;
    const at = pathPosition(
      isKeyId(key) ? stepsArray(stepsOfId(this, key)) : keptPath(this.work, key),
    );
    if (at === null) return false;
    const cut = this.pass.nesting.cutDepth(place, at.label);
    return cut !== null && at.depth > cut;
  }

  /** `stopped` for a key in its identity: a cursor's asked as itself, its stopped prefixes found in the arena. */
  public keyStopped(asked: Key): boolean {
    // (a key in its identity: a wrapper family's text read as its cursor, so its stop and its asker are the cursor's)
    const key = this.canonicalKey(asked);
    const place = keyPlace(key);
    this.#asked(place, () => key);
    if (!this.anyStopped || !this.#stopped.has(place)) return false;
    return isKeyId(key)
      ? this.#stoppedAtId(place, keyIdPath(key))
      : this.#stoppedAt(place, keptPath(this.work, key));
  }

  /**
   * Whether a cursor's path or one above it stopped: a place's own key's stop, or a cursor stop among its ancestors,
   * each path's answer kept from its parent's until the next stop, so a path is climbed once between stops.
   */
  #stoppedAtId(place: PlaceId, id: number): boolean {
    const paths = this.#stopped.get(place)!;
    this.work.charge("checks");
    if (paths.some((at) => typeof at !== "number" && at.length === 0)) return true;
    let known = this.#belowStop.get(place);
    if (known === undefined) {
      known = Retained.map(
        "Contract.#belowStop[]",
        paths.filter((at) => typeof at === "number").map((at) => [at, true] as const),
      );
      known.set(0, false);
      this.#belowStop.set(place, known);
    }
    const way: number[] = [];
    let at = id;
    for (; !known.has(at); at = this.pathParents[at]!) way.push(at);
    const found = known.get(at)!;
    for (const node of way) known.set(node, found);
    return found;
  }

  #stoppedAt(place: PlaceId, path: readonly string[]): boolean {
    const paths = this.#stopped.get(place);
    if (paths === undefined) return false;
    this.work.charge("checks");
    return paths.some(
      (at) =>
        typeof at !== "number" &&
        at.length <= path.length &&
        at.every((step, i) => path[i] === step),
    );
  }

  /** The analysis's ledger, which the paths and keys built here are charged to (`keptKey`, `keptText`). */
  public get work(): WorkLedger {
    return this.pass.program.work;
  }

  public literalRoute(literal: PlaceId, rest: readonly string[], node: FlowNode | null): ReadRoute {
    return literalRoute(this, literal, rest, node);
  }

  /**
   * #1668: the keys whose answers a key's contract includes in this settled pass, through the slots it includes
   * (`edgesOf`): `unavailable` in a pass that records none, while the solver runs, and where any slot on the way has no
   * published flow (unfinished, stopped, forgotten) or a route recorded none.
   */
  public contributions(key: Key): Contributions {
    const { solver } = this.pass;
    if (!solver.recording) return { state: "unavailable", reason: "the pass records none" };
    if (solver.reading !== null) return { state: "unavailable", reason: "the solver runs" };
    return edgesOf(
      joinParts("c", this.canonicalKey(key)),
      (slot) => solver.flowOf(slot),
      (slot) => solver.answer(slot),
      this.work,
    );
  }

  public contractOf(key: Key, flow: FlowSink | null = null): Work<readonly Item[]> {
    return contractOf(this, key, flow);
  }

  /**
   * A function's result in the pass's environment (`Binding`), made as `contractOf`'s demand makes it but with no
   * demand: a read of the result that is a demand is another call's, over all calls (`contractOf`).
   */
  public resultOf(result: PlaceId): Work<readonly Item[]> {
    return contractOfMade(this, this.canonicalKey(keyOf(result, [])));
  }

  /**
   * A key's contract along a path through a member a built-in value answers by itself from the step `from` on, its
   * receiver decided as a reference's or not once: a reference's member is the runtime's.
   */
  public keyThrough(asked: Key, from: number, flow: FlowSink | null = null): Work<readonly Item[]> {
    const key = this.canonicalKey(asked);
    // (a cursor's member step from the arena's nearest member, never its path's text)
    const at = isKeyId(key)
      ? memberStepIn(this, key, from)
      : memberStepOf(this, keyPath(key), from);
    return at < 0 ? keyContract(this, key, flow) : keyMemberAt(this, key, at, flow);
  }

  public severalElements(key: Key, edge?: Parameters<typeof severalElements>[2]): Work<Several> {
    return severalElements(this, key, edge);
  }

  public contractRead(
    key: Key,
    node: FlowNode,
    context: ContextWord,
    later?: boolean,
    given?: readonly Item[],
  ): Work<readonly Item[]> {
    return contractRead(this, key, node, context, later, given);
  }

  public refReceiver(key: Key): Work<boolean> {
    return refReceiver(this, key);
  }

  public handleMember(key: Key): Work<ValueKind | undefined> {
    return handleMember(this, key);
  }

  public receiverKinds(key: Key, flow: FlowSink | null = null): Work<readonly Item[]> {
    return receiverKinds(this, key, flow);
  }

  public valueReceiver(receiver: PlaceId): Work<readonly Item[]> {
    return valueReceiver(this, receiver);
  }

  public writtenStores(key: Key): Work<readonly Item[]> {
    return writtenStores(this, key);
  }

  public entryAt(
    entry: PrefixEntry,
    rest: Rest,
    flow: FlowSink | null = null,
  ): Work<readonly Item[]> {
    return entryAt(this, entry, rest, flow);
  }

  public subAt(sub: Key, rest: Rest, flow: FlowSink | null = null): Work<readonly Item[]> {
    return subAt(this, sub, rest, flow);
  }

  public contractOfValueAt(
    value: PlaceId,
    rest: Rest,
    flow: FlowSink | null = null,
  ): Work<readonly Item[]> {
    return contractOfValueAt(this, value, rest, flow);
  }

  public contractOfValue(value: PlaceId, flow: FlowSink | null = null): Work<readonly Item[]> {
    return contractOfValue(this, value, flow);
  }

  /**
   * A chain of property reads' root (`positions.ts`'s `chainOf`), from the pass's memoised index: its making is shared
   * work (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-349), counted to the total and to no
   * demand's allowance, whichever reader asks first.
   */
  public chainOf(value: PlaceId): ChainRoot | null {
    return this.work.shared(() => chainOf(this, value));
  }

  /** `keptKeyBelowIn`: `keyBelowIn`, a text below a text charged before it is made. */
  public keptKeyBelowIn(key: Key, rest: readonly string[]): CanonicalKey {
    return keptKeyBelowIn(this, key, rest);
  }

  /** `keyAt`: the key of `place` at `steps` in its identity, an array-born key. */
  public keyAt(place: PlaceId, steps: readonly string[]): CanonicalKey {
    return keyAt(this, place, steps);
  }

  /**
   * A key as the definition indexes and the exact path read it, its text: a cursor's made once through the
   * charged boundary (`keyOfId`); those indexes hold no key of a cursor's family below its root (its shape requires it).
   */
  public keyText(key: Key): Key {
    return isKeyId(key) ? keyOfId(this, key) : key;
  }

  /**
   * The nearest definition of a key at a node (`DefinitionLists.reachingDef`), with the path below it: a cursor's
   * from its place's own key, the one prefix of a wrapper's family with definitions (its shape requires it), charged
   * as that query is, its rest the cursor's steps, read one at a time as far as the reader goes (`spanRef`).
   */
  public reachingDef(
    key: Key,
    node: FlowNode,
    before = false,
  ): { readonly def: Definition; readonly rest: Iterable<string> } | null {
    const { lists } = this.pass;
    if (!isKeyId(key)) return lists.reachingDef(key, node, before);
    const root = lists.reachingDef(keyOf(keyIdPlace(key), []), node, before);
    if (root === null) return null;
    return {
      def: root.def,
      rest: {
        // (one step at a time from its spans' paths, `spanRef`, as far as the reader goes)
        [Symbol.iterator]: () => spanRef(this, keyIdPath(key))[Symbol.iterator](),
      },
    };
  }

  /** `DefinitionLists.eventBetween` for a key in its identity: a cursor's, its place's own key's stores (`eventBelowRoot`). */
  public eventBetween(key: Key, a: FlowNode, b: FlowNode): ContextWord | null {
    return isKeyId(key)
      ? this.pass.lists.eventBelowRoot(keyIdPlace(key), a, b)
      : this.pass.lists.eventBetween(key, a, b);
  }

  /** A key's parent in its identity (`keyParentIn`): a cursor's from the arena, a text's text made plain. */
  public keyParent(key: Key): CanonicalKey | null {
    return keyParentIn(this, key);
  }

  /** A key's last step (`keyLastIn`), `null` at a place's own key. */
  public keyLast(key: Key): string | null {
    return keyLastIn(this, key);
  }

  /** A key's number of steps in its identity (`keyDepthIn`), made nothing. */
  public keyDepth(key: Key): number {
    return keyDepthIn(this, key);
  }

  /** `canonicalKey`: a key in its family's identity. */
  public canonicalKey(key: Key): CanonicalKey {
    return canonicalKey(this, key);
  }

  public pathStep(parent: number, step: string): number {
    return pathStep(this, parent, step);
  }

  public pathLast(id: number): string {
    return pathLast(this, id);
  }

  public pathDepth(id: number): number {
    return pathDepth(this, id);
  }

  public pathParent(id: number): number {
    return pathParent(this, id);
  }

  public pathSteps(id: number): string[] {
    return pathSteps(this, id);
  }

  /**
   * long-comment -- invariant: every condition under which a read may pass a wrapper's step
   * A wrapper's step (`positions.ts`), or `null`. A read `read` of a binding (or the binding's key itself) is
   * passed at `step` to the one read its value holds there, a wrapper's, when every read of the binding at a path through
   * `step` is that read's at the rest of the path with the binding's writer, whatever the rest: the binding is a plain
   * unwritten `let` whose one definition anywhere at or below it is its declaration, live, outside block code, storing a
   * literal; no test names a key of it, no other callable stores it, no decision of it stopped; its declaration's entry is
   * the prefix's one entry and marks nothing whatever the path; the literal holds at `step` one read, of a binding,
   * unguarded and naming no ingress, and nothing else there or below, and every object at its root has `step`; and the
   * read occurrence names no ingress. Every condition is a fact of the program and of the pass's kept stores (and its
   * stops, which forget every position made), so no read of a path below the step differs. The occurrence's
   * and the stops' conditions are checked here, live; the program's and the kept stores' are the binding's wrapper shape
   * (`wrapperShape`), frozen for the pass.
   */
  public wrapperHop(read: PlaceId, step: string): WrapperHop | null {
    const { program } = this.pass;
    const occurrence = program.occurrenceOf.get(read);
    const binding = occurrence ?? read;
    if (occurrence !== undefined && (program.projOf.has(read) || this.ingressOf(read) !== null))
      return null;
    if (this.#stopped.has(binding)) return null;
    return wrapperShape(this, binding, step, "hop");
  }

  public literalHop(literal: PlaceId, step: string): LoneRead | null {
    return literalHop(this, literal, step);
  }

  public expectedOf(
    c: ValueConstraint,
    rest: readonly string[],
    flow: FlowSink | null = null,
  ): Work<readonly Item[] | null> {
    return expectedOf(this, c, rest, flow);
  }

  public defaultKinds(
    fallback: PlaceId,
    rest: readonly string[],
    flow: FlowSink | null = null,
  ): Work<readonly Item[]> {
    return defaultKinds(this, fallback, rest, flow);
  }

  public onlyNull(fallback: PlaceId): Work<readonly Item[]> {
    return onlyNull(this, fallback);
  }

  public presenceOf(value: PlaceId, rest: readonly string[], step: string): Work<Presence> {
    return presenceOf(this, value, -1, rest, step);
  }

  public landsIn(value: PlaceId, path: readonly string[]): TypeTerm | null {
    return this.landing(value, path)?.term ?? null;
  }

  public landing(value: PlaceId, path: readonly string[]): Landing | null {
    return landing(this.pass.definitions, value, path);
  }

  public copiedKey(value: PlaceId): CanonicalKey | null {
    return copiedKey(this, value);
  }

  public readSnapshot(value: PlaceId): string | null {
    return readSnapshot(this, value);
  }

  public readClass(value: PlaceId, exact: boolean): string | null {
    return readClass(this, value, exact);
  }

  public aliasWriter(value: PlaceId, exact: boolean): Writer | null {
    return aliasWriter(this, value, exact);
  }

  public boundClass(value: PlaceId, exact: boolean): KeptClass {
    return boundClass(this, value, exact);
  }

  public classOf(value: PlaceId, exact: boolean): string | null {
    return classOf(this, value, exact);
  }

  public classWriters(value: PlaceId, exact: boolean): readonly (Writer | null)[] | null {
    return classWriters(this, value, exact);
  }

  public classMixed(value: PlaceId, exact: boolean): number {
    return classMixed(this, value, exact);
  }

  public choiceOptions(
    c: Extract<ValueConstraint, { readonly kind: "operation" }>,
    exact: boolean,
  ): readonly ChoiceGroup[] {
    return choiceOptions(this, c, exact);
  }

  public plusRepeatOf(value: PlaceId, exact: boolean): PlaceId {
    return plusRepeatOf(this, value, exact);
  }

  public resultKey(value: PlaceId): Key | null {
    return resultKey(this, value);
  }

  public choiceKeysStored(): StoredChoiceKeys {
    return choiceKeysStored(this);
  }

  public keyIdentity(key: Key): Identity {
    return keyIdentity(this, key);
  }

  public identityOf(value: PlaceId): Identity {
    return identityOf(this, value);
  }

  public structureOf(value: PlaceId): string {
    return structureOf(this, value);
  }

  public internStructure(shape: string): string {
    const id = this.#structureIds.get(shape) ?? `t${this.#structureIds.size}`;
    this.#structureIds.set(shape, id);
    return id;
  }

  public *needStructure(value: PlaceId): Generator<() => IdentityWork, string, void> {
    if (!this.structures.has(value)) {
      if (this.indexing.has(value)) return `v${value}`;
      yield () => structureWork(this, value);
    }
    return this.structures.get(value)!;
  }

  /** Runs a computation of the identity layer and those it needs on an explicit stack. */
  public settle(work: IdentityWork): void {
    const stack: IdentityWork[] = [work];
    this.building.depth += 1;
    try {
      while (stack.length > 0) {
        const step = stack.at(-1)!.next();
        if (step.done === true) stack.pop();
        else stack.push(step.value());
      }
    } finally {
      this.building.depth -= 1;
    }
  }

  /** A key's identity inside the identity layer: computed first where it is not known (a cycle's is its stop). */
  public *needKey(asked: Key): Generator<() => IdentityWork, Identity, void> {
    const key = this.canonicalKey(asked);
    if (!this.keys.has(key)) yield () => keyIdentityWork(this, key);
    return this.keys.get(key)!;
  }

  public *needValue(value: PlaceId): Generator<() => IdentityWork, Identity, void> {
    if (!this.identities.has(value)) {
      if (this.indexing.has(value)) return this.own(value);
      yield () => identityWork(this, value);
    }
    return this.identities.get(value)!;
  }

  /**
   * #1229: a literal whose index is being built, read back by its own cycle (an element's identity reaching the literal
   * again through copies, as a ring of copies through one list does), stands as itself, as one holding a reference does,
   * so its index is built once, never again for each element on the way; kept nowhere, so its own identity, structure
   * and signature are made from its finished index.
   */
  public own(literal: PlaceId): Identity {
    const id = `v${literal}`;
    return { id, key: null, guarded: false, holder: this.holders.get(id) ?? newHolder(this, id) };
  }

  public *needPrefix(asked: Key): Generator<() => IdentityWork, PrefixStores, void> {
    const prefix = this.canonicalKey(asked);
    if (!this.prefix.has(prefix)) yield () => prefixWork(this, prefix);
    return this.prefix.get(prefix)!;
  }

  public *needIndex(literal: PlaceId): Generator<() => IdentityWork, LiteralIndex, void> {
    if (!this.literals.has(literal)) yield () => indexWork(this, literal);
    return this.literals.get(literal)!;
  }

  public *needSignature(literal: PlaceId): Generator<() => IdentityWork, string, void> {
    if (!this.signatures.has(literal)) {
      if (this.indexing.has(literal)) return `v${literal}`;
      yield () => signatureWork(this, literal);
    }
    return this.signatures.get(literal)!;
  }

  /** The identities an entry draft's id and holder read, computed first. */
  public *ready(e: EntryDraft): IdentityWork {
    if (e.key !== undefined) yield* this.needKey(e.key);
    else if (e.elem !== undefined) {
      yield* this.needValue(e.elem);
      yield* this.needStructure(e.elem);
    } else if (e.value !== undefined) {
      yield* this.needValue(e.value);
      yield* this.needStructure(e.value);
    }
  }

  public prefixStores(prefix: Key): PrefixStores {
    return prefixStores(this, prefix);
  }

  public relevantSubs(stores: PrefixStores, rest: Rest): readonly SubSource[] {
    return relevantSubs(this, stores, rest);
  }

  public subSources(stores: PrefixStores): Key[] {
    return subSources(stores);
  }

  public offendingStores(
    stores: PrefixStores,
    rest: Rest,
    offends: (items: readonly Item[]) => boolean,
    run: (
      work: Work<ReadonlySet<Definition | null> | null>,
    ) => ReadonlySet<Definition | null> | null,
  ): ReadonlySet<Definition | null> | null {
    return offendingStores(this, stores, rest, offends, run);
  }

  public summaryPresence(
    stores: PrefixStores,
    rest: Rest,
    mask: number,
    run: (work: Work<readonly Item[]>) => readonly Item[],
  ): PresenceStep | null {
    return summaryPresence(this, stores, rest, mask, run);
  }

  public entered(value: PlaceId, items: readonly Item[]): readonly Item[] {
    return entered(this, value, items);
  }

  public ingressOf(value: PlaceId): PlaceId | null {
    return ingressOf(this, value);
  }

  /**
   * Charges what the literal work keeps before it keeps it: `units` entries, scheduled tasks or elements
   * of a sorted copy, or a text's `textUnits`; so the allowance stops a deep literal's indexes before the heap does.
   */
  public keep(units: number): void {
    keep(this.work, units);
  }

  /** Charges a text of `length` UTF-16 code units the literal work keeps. */
  public keepText(length: number): void {
    this.keep(textUnits(length));
  }

  /** A text the literal work keeps, charged by its length. */
  public kept(text: string): string {
    this.keepText(text.length);
    return text;
  }

  /** `parts` joined by `separator`, the joined text's length charged first. */
  public joined(parts: readonly string[], separator: string): string {
    let length = parts.length === 0 ? 0 : separator.length * (parts.length - 1);
    for (const part of parts) length += part.length;
    this.keepText(length);
    return parts.join(separator);
  }

  public standsAlong(
    literal: PlaceId,
    path: readonly string[],
    kind: "reads" | "others",
  ): readonly { readonly depth: number; readonly entries: readonly ValueEntry[] }[] {
    return standsAlong(this, literal, path, kind);
  }

  public loneRead(
    literal: PlaceId,
  ): { readonly steps: readonly string[]; readonly value: PlaceId } | null {
    return loneRead(this, literal);
  }

  public pathIdOf(steps: readonly string[]): number {
    return pathIdOf(this, steps);
  }

  public literalIndex(literal: PlaceId): LiteralIndex {
    return literalIndex(this, literal);
  }

  /**
   * A node's shape for a literal's signature (`sig`: its reads' and computed values' identities) or structure (`str`:
   * their structures), once per node, bottom-up on an explicit walk: its own terms' kinds, its entries, its objects'
   * names, an empty collection, and per step below it that holds anything the shape there, by step; interned, so a
   * node that nested literals share is shaped once. Two literals' indexes hold the same at every path exactly where
   * their roots' shapes are one.
   */
  public *nodeShape(
    top: IndexNode,
    kind: "sig" | "str",
  ): Generator<() => IdentityWork, NodeShape, void> {
    const known = top.shapes?.[kind];
    if (known !== undefined) return known;
    const { program, definitions } = this.pass;
    const stack: {
      readonly node: IndexNode;
      readonly below: (readonly [string, IndexNode])[];
      at: number;
    }[] = [];
    const open = (node: IndexNode): void => {
      const below = [...node.children]
        .filter(([, child]) => heldBelow(this, child).holds)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      this.keep(below.length);
      program.work.charge("invSteps", sortCost(below.length));
      stack.push({ node, below, at: 0 });
    };
    open(top);
    while (stack.length > 0) {
      const frame = stack.at(-1)!;
      if (frame.at < frame.below.length) {
        const child = frame.below[frame.at]![1];
        if (child.shapes?.[kind] === undefined) open(child);
        else frame.at += 1;
        continue;
      }
      stack.pop();
      const { node } = frame;
      program.work.charge("invSteps");
      let plain = !node.reference;
      let marked = false;
      const parts: string[] = [kindsPart(this, -1, node.terms)];
      for (const [mark, entries] of [
        ["r", node.reads],
        ["o", node.others],
      ] as const)
        for (const entry of entries) {
          let part: string;
          if (kind === "sig") {
            // (an ingress occurrence is its own source; a projection of one reads its key, its leaf unioned in the
            // entry)
            const id = (yield* this.needValue(entry.value)).id;
            if (
              mark === "r" &&
              "ingress" in entry &&
              entry.ingress !== undefined &&
              definitions.ingress.has(entry.value)
            )
              plain = false;
            if (mark === "o" && id.startsWith("v")) plain = false;
            part = `${mark}${id}`;
          } else {
            const structure = yield* this.needStructure(entry.value);
            if (structure.startsWith("v")) plain = false;
            marked ||= this.markedStructures.has(structure);
            part = `s${structure}`;
          }
          parts.push(this.kept(part));
        }
      for (const object of node.objects?.list ?? []) parts.push(namesPart(this, object.names));
      if (node.empty) parts.push("empty");
      for (const [step, child] of frame.below) {
        const below = child.shapes![kind]!;
        plain &&= below.plain;
        marked ||= below.marked;
        parts.push(this.kept(`${step}=${below.name}`));
      }
      const shape = this.joined(parts, ";");
      const name = this.#nodeShapes.get(shape) ?? `n${this.#nodeShapes.size}`;
      this.#nodeShapes.set(shape, name);
      node.shapes ??= Retained.record<NonNullable<IndexNode["shapes"]>>("LiteralNode.shapes", {});
      node.shapes[kind] = { name, plain, marked };
      const parent = stack.at(-1);
      if (parent !== undefined) parent.at += 1;
    }
    return top.shapes![kind]!;
  }

  public indexItems(
    literal: PlaceId,
    rest: Rest,
    node: FlowNode | null,
    exact: boolean,
    below?: boolean,
    flow: FlowSink | null = null,
  ): Work<readonly Item[]> {
    return indexItems(this, literal, rest, node, exact, below, flow);
  }

  public gathered(
    site: GatherSite,
    node: FlowNode | null,
    rest: Rest,
    lo: number,
    hi: number,
    flow: FlowSink | null = null,
  ): Work<readonly Item[]> {
    return gathered(this, site, node, rest, lo, hi, flow);
  }

  public contractOfLiteral(
    literal: PlaceId,
    rest: Rest,
    flow?: FlowSink | null,
  ): Work<readonly Item[]> {
    return contractOfLiteral(this, literal, rest, flow);
  }
}
