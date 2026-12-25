import type { PlaceId, SourceSite, TypeTerm } from "../graph.js";
import { Admission } from "./admission.js";
import { admittedLevel } from "./admission/admitted.js";
import type { CorePass } from "./answers.js";
import type { DecisionWork, ReadWork } from "./answers.js";
import { BudgetExhausted, demandAllowanceFor, joinSteps, keptSlice, workRecord } from "./budget.js";
import { keptKeyAt, type CanonicalKey, type Rest } from "./contract/key-ids.js";
import type { Label } from "./contract/labels.js";
import { termAt, writtenOf } from "./contract.js";
import {
  captureContracts,
  epochOf,
  levelProof,
  type CapturedContract,
  type ContractReader,
  type ContractRequest,
} from "./contract-descriptors.js";
import { withFacts } from "./consumers/reports/diagnostics.js";
import { mixedChoices } from "./consumers/stores/mixed.js";
import { operations } from "./consumers/operations/operations.js";
import { receivers } from "./consumers/operations/receivers.js";
import { findHandleStores } from "./consumers/stores/message-text.js";
import { decide } from "./consumers/stores/stores.js";
import type { DecidedAt } from "./admission/model.js";
import type { Waiver } from "./consumers/stores/stepped-copies.js";
import { speakers, uses } from "./consumers/operations/uses.js";
import { keptKey, keyOf, statementStores, type Definition, type Key } from "./definitions.js";
import { withoutEmpty } from "./exact-path.js";
import type { FlowNode } from "./flow-graph.js";
import { REASON, type Item } from "./items.js";
import { methodCategory } from "./method-categories.js";
import type { Judged } from "./moments/verdict.js";
import { momentsOf, type Moments } from "./moments/moments.js";
import { type CoreProgram, siteKey } from "./program.js";
import { propertyNames } from "./property-names.js";
import type { CoreDiagnostic, HandleStoreSubject, Obligation } from "./result.js";
import type { HandleKind } from "../../handle-members.js";
import type { Work } from "./solver.js";

/*
 * The consumers of the type core: every use that needs a kind asks its operand's items. As a rule: all items definite
 * and none fits is an error; some item does not fit, or an `unknown` is present, a warning with one obligation per
 * offending kind; all fit, quiet.
 */

/** The stores into a handle's own property that a pass found, which the verdict on the stores asks. */
export type HandleStores = Pick<Consumers, "handleStores" | "handleKinds">;

/** Whether two passes reject the same stores. */
export function sameStores(
  a: ReadonlyMap<number, unknown>,
  b: ReadonlyMap<number, unknown>,
): boolean {
  return a.size === b.size && [...a.keys()].every((uid) => b.has(uid));
}

let consumerOrder: (<T>(list: readonly T[]) => T[]) | null = null;

/** Test-only: runs `callback` with every analysis inside it visiting its consumers in `order` (ADR 0021 1.6). */
export function withConsumerOrder<T>(order: <U>(list: readonly U[]) => U[], callback: () => T): T {
  if (consumerOrder !== null) throw new Error("A consumer order is already active.");
  consumerOrder = order;
  try {
    return callback();
  } finally {
    consumerOrder = null;
  }
}

/** The walk's stages after admission's, in order. */
const STAGES = 4;

/**
 * A method whose body lives in `consumers/` is a function of its name there; the members those functions read are
 * public for them, and internal to the consumers.
 */
export class Consumers {
  readonly diagnostics: CoreDiagnostic[] = [];
  /**
   * Each diagnostic's rank: its consumer's place in the order the consumers run, from 1 (the published order's rules).
   */
  readonly rules = new Map<CoreDiagnostic, number>();
  /** The rank of the consumer running now (`rules`): admission's three, the walk's four stages, the publication. */
  rule = 0;
  /**
   * Whether admission settled in this pass: it rejects the stores the pass started with rejected (or it is the last
   * pass) and its store targets are its own, so its findings stand: the pass captures the owed contracts, and the
   * passes end unless a new key stopped (`analysedCore`).
   */
  settled = false;
  readonly #last: boolean;
  readonly #rejected: ReadonlyMap<number, ReadonlySet<Key>>;
  /**
   * Whether the store targets the pass keys by are its admission's own, asked before the walk: each receiver's
   * decision a lazy one of this pass's own (`decide`).
   */
  readonly #ownTargets: (
    admission: Admission,
    decide: (root: PlaceId, path: readonly string[]) => void,
  ) => boolean;
  /** Admission's decisions, rejections and boundary checks of external data at its ingress. */
  readonly admission: Admission;
  /** The values a consumer answered by the quiet path. */
  readonly quiet = new Set<PlaceId>();
  /** The literal cells a store's error names, which their fallback's check does not name again. */
  readonly wrongCells = new Set<PlaceId>();
  /** Each consumer read's demand and the work it was the first to compute; `null` outside `withWorkRecords`. */
  readonly reads: ReadWork[] | null = workRecord();
  /** Each admission decision's demand: its work, its allowance, whether it stopped. */
  readonly decisions: DecisionWork[] = [];
  #readingNode: FlowNode | null = null;
  #callableNodes: Map<unknown, number> | null = null;
  /** The order the consumers visit each list in: as the list is given, or a test's order (`withConsumerOrder`). */
  readonly order: <T>(list: readonly T[]) => T[];
  /** Each `get` result's receiver. */
  readonly getOf = new Map<PlaceId, PlaceId>();
  /**
   * A removing method's result by its receiver, and whether it is always the element it removed (`removeFirst()`,
   * `removeAt(i)`); else (`remove`) a list's or set's gives `null` and a dict's its value, by the receiver.
   */
  readonly removedOf = new Map<PlaceId, { readonly receiver: PlaceId; readonly always: boolean }>();
  /** Each call result's place of its function's result. */
  readonly resultOfCall = new Map<PlaceId, PlaceId>();
  /**
   * The fallbacks the route refuses by name, by site, with the refusal's words: a read whose syntax lacks the form its
   * graph steps through (`fallbackSource`), one only an undecided guard's receiving union could admit (`fallbackFits`).
   */
  readonly fallbackRefusals = new Map<
    string,
    { readonly site: SourceSite; readonly what: string }
  >();
  /** Each value's label's recipe (`keyLabel`), made once from its owner's. */
  readonly labels = new Map<PlaceId, Label>();
  /** The stores into a handle's own property judged as a written place's, by node (`handleStoreDecisions`). */
  readonly handleStores = new Map<FlowNode, HandleStoreSubject>();
  /** The handle kind each store into a handle's own property reaches, judged or not, by node (`handleStoreOf`). */
  readonly handleKinds = new Map<FlowNode, HandleKind>();
  /** Field reads use the same whole-program walk as stores, including in passes with an ownership table. */
  public speakerMoments(): Moments | undefined {
    const program = this.whole;
    if (program === undefined || (program.speakers.size === 0 && program.fieldStores.size === 0))
      return undefined;
    return momentsOf(program, this.pass.definitions);
  }

  /** The verdict on the program's stores (`moments/verdict.ts`), which the passes and the messages both read. */
  public judged: readonly Judged[] = [];

  public constructor(
    readonly pass: CorePass,
    rejected: ReadonlyMap<number, ReadonlySet<Key>> = new Map(),
    cycling: ReadonlySet<number> = new Set(),
    last = false,
    ownTargets: (
      admission: Admission,
      decide: (root: PlaceId, path: readonly string[]) => void,
    ) => boolean = () => true,
    private readonly judge: (handles: HandleStores) => readonly Judged[] = () => [],
    private readonly whole?: CoreProgram,
  ) {
    this.#rejected = rejected;
    this.#last = last;
    this.#ownTargets = ownTargets;
    this.order = consumerOrder ?? ((list) => [...list]);
    this.admission = new Admission(pass, { run: (work) => this.solve(work) }, rejected, cycling);
    const program = pass.program;
    for (const c of program.constraints) {
      if (c.kind === "get") this.getOf.set(c.result, c.receiver);
      if (c.kind === "operation" && c.receiver !== null) {
        const gives = methodCategory(c.contract.name)?.gives;
        if (gives?.kind === "removed")
          this.removedOf.set(c.result, {
            receiver: c.receiver,
            always: gives.fromList === "element",
          });
      }
      if (c.kind === "call") this.resultOfCall.set(c.result, program.functionOf(c.fn).result);
    }
  }

  /** The node a consumer reads at, its callable the spender of the work that follows (a stop's heaviest place). */
  public get reading(): FlowNode | null {
    return this.#readingNode;
  }

  public set reading(node: FlowNode | null) {
    this.#readingNode = node;
    if (node !== null) this.pass.program.work.spender = this.pass.program.spenderOf(node);
  }

  /** A value's items at a node and a path: every consumer's one read. */
  public valueItems(
    value: PlaceId,
    node: FlowNode | null,
    rest: readonly string[],
  ): readonly Item[] {
    const items = this.valueRun(value, node, rest);
    // (a stopped read of an ingress keeps its boundary check, structurally: the stop leaves its kinds unknown and its
    // reason `budget`, never its provenance, so its unknown is the ingress's external data, entering by it as an
    // unnarrowed read's; a projection's own read stays as it stopped, as its owner's read asks the occurrence's
    // check, which validates the whole value)
    const stopped = (item: Item) => (item.reasons & REASON.budget) !== 0;
    if (!items.some(stopped) || this.pass.contract.ingressOf(value) !== value) return items;
    return this.pass.contract.entered(
      value,
      items.map((item) => (stopped(item) ? { ...item, fromExternal: true } : item)),
    );
  }

  /** The boundary checks of external data at a consumer. */
  public boundariesAt(items: readonly Item[], here: Obligation | (() => Obligation) | null): void {
    for (const item of items) this.admission.boundaryFor(item, here);
  }

  /** A value's items at a node and a path, as a consumer's demand. */
  public valueRun(value: PlaceId, node: FlowNode | null, rest: Rest): readonly Item[] {
    const items = this.run(this.pass.values.consumerItems(value, node, rest));
    // an item a type test narrowed from external data brings its ingress stores' boundary checks, whatever
    // its consumer then finds fitting, and host data no ingress store brought its check at the read's root (at
    // the site and with the target the consumers' own requests use, so one check); the test proves its kind, never its
    // ingress (a look at each of the read's items, at most one per kind, inside the read's own charged step)
    for (const item of items)
      if (item.fromExternal === true)
        this.admission.boundaryFor(item, () => this.#hostCheck(value));
    return items;
  }

  /** The boundary check of host data at a read's root occurrence (`valueRun`): its site, its text as the target. */
  #hostCheck(value: PlaceId): Obligation {
    const program = this.pass.program;
    let root = value;
    for (let projection = program.projOf.get(root); projection !== undefined;) {
      program.work.charge("checks");
      root = projection.owner;
      projection = program.projOf.get(root);
    }
    const site = program.ownPlaces[root]?.site ?? program.ownPlaces[value]!.site!;
    const label = program.textAt(site);
    return {
      kind: "copy-type",
      target: label,
      against: [],
      on: `validate external data ${label}`,
      site: { file: site.file, start: site.start, end: site.end },
      boundary: false,
    };
  }

  /**
   * A consumer's question of a value's items, one demand. It has no allowance of its own: the analysis's work limit
   * bounds it, past which the analysis is refused (#2801).
   */
  public run(work: Work<readonly Item[]>): readonly Item[] {
    return this.solve(work);
  }

  /** A demand of the solver, its work recorded to the read that asked it (`reads`). */
  public solve<T>(work: Work<T>): T {
    const { reads } = this;
    if (reads === null) return this.pass.solver.run(work);
    const ledger = this.pass.program.work;
    const before = ledger.own;
    try {
      return this.pass.solver.run(work);
    } finally {
      if (this.reading !== null && ledger.own > before)
        reads.push({
          node: this.reading.id,
          units: ledger.own - before,
          allowance: this.#demandAllowance(this.reading),
          bounded: false,
          stopped: false,
        });
    }
  }

  /**
   * long-comment -- the type a stopped store's check takes, and why a restarted key keeps its checks, are this fallback's reasons
   * The stores and transfers at a key whose decision stopped: the stop stands for their obligations, so each owes its
   * check at its site when the script runs, against its destination's complete type where admission proves it apart
   * from the stopped decision (the written type, or the one the declaration's start value copies there), else marked
   * with its type undecided. A key below it is asked on its own, so a key a restarted pass carried stopped keeps its
   * stores' checks; each key once a pass, so a receiver asking it again scans no store again.
   */
  public stoppedStores(root: PlaceId, path: readonly string[]): void {
    const { program, definitions } = this.pass;
    const at = keptKey(program.work, root, path);
    if (this.#stoppedKeys.has(at)) return;
    this.#stoppedKeys.add(at);
    const lists = [definitions.byKey.get(at) ?? []];
    // (an add stores at its receiver's element)
    if (path.at(-1) === "element")
      lists.push(
        definitions.byKey.get(keyOf(root, keptSlice(program.work, path, 0, path.length - 1))) ?? [],
      );
    const stores: Definition[] = [];
    for (const list of lists)
      for (const d of list) {
        program.work.charge("checks");
        if (d.value === undefined || (d.kind !== "whole" && d.kind !== "add")) continue;
        const stored = d.kind === "add" ? joinSteps(d.path, ["element"]) : d.path;
        if (keyOf(d.place, stored) === at) stores.push(d);
      }
  }

  readonly #stoppedKeys = new Set<Key>();

  /**
   * A demand's allowance: 256 × the nodes of the reading site's function, or of the whole program at a file's top
   * level (a top-level read reads the globals every file stores, so its file's nodes do not bound its work).
   */
  #demandAllowance(node: FlowNode): number {
    const { program } = this.pass;
    if (this.#callableNodes === null) {
      this.#callableNodes = new Map();
      for (const found of program.flow.nodes) {
        const callable = program.flow.callableOf(found.region);
        if (callable?.kind === "function")
          this.#callableNodes.set(callable, (this.#callableNodes.get(callable) ?? 0) + 1);
      }
    }
    const callable = program.flow.callableOf(node.region);
    return demandAllowanceFor(
      callable?.kind === "function"
        ? (this.#callableNodes.get(callable) ?? 0)
        : program.flow.nodes.length,
    );
  }

  /** A consumer answered by the quiet path. */
  public skip(...values: readonly (PlaceId | undefined)[]): void {
    this.pass.program.work.charge("checksSkipped");
    for (const value of values) if (value !== undefined) this.quiet.add(value);
  }

  /**
   * Every consumer of the program, once; whether its findings stand is `settled`'s, since a later admission pass,
   * rejecting other stores, may still change them. A stop (the work allowance, a read chain's depth) refuses the
   * analysis, which publishes nothing of the pass (`analyseCore`).
   */
  public check(): void {
    try {
      this.rule = 1;
      // (the pass's decisions, before the first: what a stopped key forgets by is kept while they run)
      this.pass.contract.openDecisions(this.admission.groups());
      // (what a place takes, for the reads: whether a store fits is `moments/verdict.ts`'s to say)
      for (const group of this.order<DecidedAt>(this.admission.groups())) {
        if (this.pass.program.place(group.root).kind.kind === "speakerProperty") continue;
        decide(this, group);
        this.pass.contract.decided(group.root);
      }
      findHandleStores(this);
      // (the compiler ignores a value that a place refuses, V30 §12: a next pass reads without it)
      this.judged = this.judge(this);
      for (const one of this.judged)
        if (one.word === "wrong" && one.runs) this.admission.leaveOut(one);
      this.rule = 3;
      // (a pass whose admission gives the stores below a selection other targets starts the passes again)
      const own = this.#ownTargets(this.admission, (root, path) => {
        decide(this, { root, path }, true);
      });
      // (the pass's decisions end here, the targets' included: what a stopped key forgets by is dropped)
      this.pass.contract.closeDecisions();
      this.settled =
        own && (this.#last || sameStores(this.admission.newlyRejected, this.#rejected));
      // (the contracts the stores' checks require, read while the solver runs, before the walk)
      if (this.settled) this.#captureOwedContracts();
      this.#walk();
      this.rule = 4 + STAGES;
      this.admission.publish();
      // (a mixed askChoice ranks as an operation, `enter(0)`'s rank, but runs after the publication; after it only the
      // facts are read)
      this.rule = 4;
      mixedChoices(this);
    } catch (error) {
      if (!(error instanceof BudgetExhausted)) throw error;
      this.pass.program.work.stop(error.limit);
      throw error;
    }
  }

  /** The store warnings among the diagnostics so far: each runtime-check of kind `written-target`, rule `store`. */
  #storeWarnings(): Extract<CoreDiagnostic, { readonly obligation: Obligation }>[] {
    const found: Extract<CoreDiagnostic, { readonly obligation: Obligation }>[] = [];
    for (const d of this.diagnostics)
      if (
        d.class === "warning-runtime-check" &&
        d.kind === "written-target" &&
        d.rule.rule === "store"
      )
        found.push(d);
    return found;
  }

  /**
   * Once admission settled, before the walk, the contract of each destination whose store admission owes a check so
   * far, read while the solver runs, so each level's decision and contract are kept. It skips a program outside the
   * candidate slice's syntax screen, which `CORE_BACKEND` rejects before this walk.
   */
  #captureOwedContracts(): void {
    const { program, definitions, lists } = this.pass;
    const sites = new Map<string, SourceSite>();
    // (a stopped decision's own marks, the reason `budget`, stand for their stores' checks: the stop owes them, and a
    // stopped key decides nothing to capture)
    for (const d of this.#storeWarnings())
      if (d.provenance.context !== "budget") sites.set(siteKey(d.site), d.site);
    // (a program outside the candidate slice's syntax screen is skipped, with no request and no charge; the syntax walk
    // is the candidate route's own, uncharged as the route runs it before its analysis)
    if (sites.size === 0 || this.pass.outsideSliceSyntax) return;
    const destinations = statementStores(definitions.storeDefs, (d) => lists.kept(d));
    // (a site owes its check at the `let` or assignment whose stored value holds it, however deep inside: the statement
    // a store definition takes effect at (`effectNode`), as the lowering finds the store of an obligation's expression
    // (`SliceIndex.storeOf`) and reads its destination at that statement's node (`Answers.at`); host data in an object
    // literal's property is the whole store's)
    const requests: ContractRequest[] = [];
    const requested = new Set<Definition>();
    for (const site of sites.values()) {
      const node = program.effectNode(site);
      const kind = node?.statement?.kind;
      if (node === null || (kind !== "letStatement" && kind !== "assignmentStatement")) continue;
      // (each destination once, by its store: no key text made; the first owing site names it)
      const destination = destinations.get(node);
      if (destination === undefined || requested.has(destination)) continue;
      requested.add(destination);
      requests.push({ site, place: destination.place, path: destination.path });
    }
    const reader = this.#contractReader();
    // (its work is the capture's, no consumer read's)
    this.reading = null;
    const left = captureContracts(
      this.order(requests),
      reader,
      epochOf(this.pass),
      this.captured,
      (error) => error instanceof BudgetExhausted,
      () => program.work.charge("checks", definitions.storeDefs.length + sites.size),
    );
    if (left === null) return;
    // (the candidate route ends here, at the refusal the capture established, before the walk: the lowering's check of
    // that store would leave the slice at it; every other client hears nothing and has the whole analysis)
    program.leftSlice?.(left.site);
  }

  /** The answers' own level reader over this pass. */
  #contractReader(): ContractReader {
    const { program, contract } = this.pass;
    return {
      level: (place, path) => {
        const written = writtenOf(program.place(place).kind);
        const admitted = admittedLevel(
          this.admission,
          place,
          path,
          written === null ? null : termAt(written, path),
        );
        return levelProof(admitted, () =>
          withoutEmpty(this.solve(contract.contractOf(keyOf(place, path)))),
        );
      },
      properties: (place, path) => {
        // (kept with the names it finds: its text charged where it is text, `keptKeyAt`)
        const key = keptKeyAt(contract, place, path);
        const known = this.propertySets.get(key);
        if (known !== undefined) return known;
        const names: ReadonlySet<string> =
          contract.anyStopped && contract.keyStopped(key)
            ? new Set()
            : propertyNames(this.pass, (asked) => this.solve(asked), { key });
        this.propertySets.set(key, names);
        return names;
      },
    };
  }

  /**
   * Each store's waiver, by its site's `siteKey`: paths a cycle of copies that takes a step brings another kind to and
   * nothing reads, their warnings made and marked (`stepped-copies.ts`, ADR 0021 rule 1.1, #4024).
   */
  readonly waivers = new Map<string, Waiver>();

  /**
   * The property names the capture found for each decided object it filled, by the object's key in its identity: the
   * answers read them from here (`Answers.placeProperties`), so the search the capture made is not made again.
   */
  readonly propertySets = new Map<CanonicalKey, ReadonlySet<string>>();

  /** The stores' required contracts as the capture found them (`#captureOwedContracts`), in the order captured. */
  readonly captured: CapturedContract[] = [];

  /** The consumers that operations, uses, receivers and speakers are, in that order (the walk's stages). */
  #walk(): void {
    operations(this);
    uses(this);
    receivers(this);
    speakers(this);
  }

  /** The walk enters its stage `stage` (`#walk`'s order). */
  public enter(stage: number): void {
    this.rule = 4 + stage;
  }

  /** The stores checked against their destination's complete type, by uid, once (`requiredStores`). */
  readonly required = new Set<number>();
  /** Each such destination's complete type, which its stores' checks carry into the plan whole (`Answers.requirement`). */
  readonly requirements = new Map<Key, TypeTerm>();

  readonly marked = new Set<number>();
  readonly markedLiterals = new Set<PlaceId>();
  heldIn: Map<PlaceId, PlaceId> | null = null;
  storesOf: Map<PlaceId, Definition[]> | null = null;

  public withFacts(diagnostic: CoreDiagnostic): CoreDiagnostic {
    return withFacts(this, diagnostic);
  }
}
