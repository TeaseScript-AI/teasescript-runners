import { cellOfLiteral, type CellAnswer } from "./admission/literals/cell.js";
import {
  mayReserve,
  NO_RESERVATIONS,
  reserveRequest,
  type Reservations,
} from "./admission/literals/reserve.js";
import type { SliceIndex } from "./check-result/slice-index.js";
import { drive } from "./inherited/inherited.js";
import type { Expression, PropertyAccessExpression, TypeAnnotation } from "../../ast.js";
import type { HandleKind } from "../../handle-members.js";
import type { KnownValue } from "../../static-evaluation.js";
import type { StaticType } from "../../static-types.js";
import type {
  DynamicWhy,
  FormFieldSyntax,
  FunctionId,
  PlaceId,
  SourceSite,
  TypeTerm,
} from "../graph.js";
import {
  BudgetExhausted,
  joinParts,
  joinSteps,
  keptSlice,
  splitPath,
  type BudgetLimit,
  type WorkCounter,
  type WorkLedger,
} from "./budget.js";
import { Consumers, sameStores } from "./consumers.js";
import { outsideParts } from "./consumers/reports/origins.js";
import { keyLabel } from "./consumers/names.js";
import type { Waiver } from "./consumers/stores/stepped-copies.js";
import { nullAtOperand, warnedNull } from "./consumers/reports/warnings.js";
import { hostFunctions, outsideSyntax } from "./slice-syntax.js";
import { propertyNames, type PropertyNamesTask } from "./property-names.js";
import { Admission } from "./admission.js";
import type { CheckedRead, ReservedCheck } from "./admission/checked-read.js";
import { ReceivingDomain } from "./inherited/receiving-domain.js";
import { compareDemandNames, exportNames, importNames } from "./contract/key-ids.js";
import { labelText } from "./contract/labels.js";
import { factsOf } from "./contract/model.js";
import {
  fieldDecision,
  joinedDecision,
  type FieldDecision,
  type FieldRead,
} from "./contract/form-answers.js";
import { presenceOf } from "./contract/objects.js";
import { replayLayer } from "./contract/prefix-index/summaries.js";
import { selectLanes } from "./contract/lanes.js";
import {
  Contract,
  termAt,
  writtenOf,
  WrittenDefaults,
  type ContractFacts,
  type GatherSite,
  type StoppedKey,
} from "./contract.js";
import {
  DefinitionIndex,
  DefinitionLists,
  destinationOf,
  joinedOperand,
  keptKey,
  keyOf,
  statementStores,
  type Definition,
  type Key,
} from "./definitions.js";
import type { Dominators } from "./flow-graph/dominators.js";
import {
  type Corridor,
  type CorridorScratch,
  corridorScratch,
  liveCorridor,
} from "./flow-graph/live-paths.js";
import { ExactPath, withoutEmpty } from "./exact-path.js";
import type { Callable, FlowGraph, FlowNode, NamingNode } from "./flow-graph.js";
import { operandsOf } from "./carriers.js";
import { NestingIndex } from "./indexes/nesting.js";
import { Invocations } from "./invocations/invocation.js";
import { arrivalsOf, type Arrivals } from "./invocations/arrivals.js";
import { type Binding, Environments } from "./invocations/environments.js";
import { FunctionSummaries } from "./invocations/summary.js";
import { GuardIndex } from "./indexes/guards.js";
import { HandlerIndex } from "./indexes/handlers.js";
import { inItsOrder, kindsInOrder, REASON, type Item, type ItemTag } from "./items.js";
import { momentsOf, momentsOfAnyCall } from "./moments/moments.js";
import { type Allowed, EVERY, tagBits } from "./narrowing/kind-bits.js";
import { keepMentions } from "./narrowing/mentions.js";
import type { StablePath } from "./narrowing/narrowings.js";
import { provedAllowed, testedKinds } from "./narrowing/proof-query.js";
import { dictList, methodCategory } from "./method-categories.js";
import {
  CoreProgram,
  placeAt,
  propertyStep,
  siteKey,
  type CoreAnalysisRequest,
} from "./program.js";
import type { AnalysisInput } from "./region/input.js";
import { dictListOf, type ResolvedStep } from "./projection-steps.js";
import { certifiedTable, confirmed, heldForm, OwnedInput } from "./ownership.js";
import { withSpeakerFields } from "./speaker-fields/settle.js";
import {
  checksBySite,
  outcomeOf,
  type CoreDiagnostic,
  type CoreOutcome,
  type CoreResult,
  type HandleStoreSubject,
  type NullWarned,
  type Obligation,
  type WrittenTypeError,
} from "./result.js";
import { Solver, type DemandWork, type Proof, type ProofDemand, type Work } from "./solver.js";
import { narrowingKey, Values } from "./values.js";
import { keptVariableName } from "./messages.js";
import { writtenTypeErrors } from "./written.js";
import { closedType, epochOf, newEpoch, type CapturedContract } from "./contract-descriptors.js";
import { admittedLevel } from "./admission/admitted.js";
import { analysisRefusal } from "./stop-diagnostics.js";
import { Retained, retainedModule } from "./retained/retained.js";
import { analysedKeyIndex, type StorageKeyIndex } from "./storage/key-index.js";
import type { IdentityView } from "./identity-view.js";

export type { FieldDecision, FieldRead } from "./contract/form-answers.js";
export type { KeyLoad, StorageKeyIndex } from "./storage/key-index.js";

/** Whether an obligation is a part of one whole outside value, sharing its warning, never its check (`outsideParts`). */
export function outsidePart(obligation: Obligation): boolean {
  return outsideParts.has(obligation);
}

/** The parts of one pass of the analysis: each reads the others through it. */
export interface CorePass {
  readonly program: AnalysisInput;
  readonly definitions: DefinitionIndex;
  readonly lists: DefinitionLists;
  /** What the pass knows of each function as a whole, asked of its owners (`invocations/summary.ts`). */
  readonly summaries: FunctionSummaries;
  /** Where each call's value is answered from (`invocations/invocation.ts`). */
  readonly invocations: Invocations;
  /** The calls answered in their callee's environment (`invocations/environments.ts`), shared with its passes. */
  readonly environments: Environments;
  readonly handlers: HandlerIndex;
  readonly guards: GuardIndex;
  /** The cut depths of the cycles that nest a list deeper on each turn. */
  readonly nesting: NestingIndex;
  readonly exact: ExactPath;
  readonly contract: Contract;
  readonly values: Values;
  readonly solver: Solver;
  /**
   * The state of the written types copies of written bindings bring into unwritten places (`ReceivingDomain`): one
   * per pass, made empty with its parts.
   */
  readonly receivingDomain: ReceivingDomain;
  /** The program facts the typed defaults' written types read (`writtenDefault`), built before anything solves. */
  readonly writtenDefaults: WrittenDefaults;
  /**
   * Whether the program is outside the candidate slice's syntax (`slice-syntax.ts`), walked at most once per analysis.
   */
  readonly outsideSliceSyntax: boolean;
}

const OUTSIDE_SYNTAX = retainedModule<CoreProgram, boolean>("answers.OUTSIDE_SYNTAX", "weakMap");
/** Whether `program` is outside the candidate slice's syntax: the walk is uncharged, as the route runs it first. */
function outsideSliceSyntax(program: CoreProgram): boolean {
  let outside = OUTSIDE_SYNTAX().get(program);
  if (outside === undefined) {
    outside =
      outsideSyntax(program.files, program.globals, hostFunctions(program.builtins)) !== null;
    OUTSIDE_SYNTAX().set(program, outside);
  }
  return outside;
}

/** Stores' targets by their places (`DefinitionIndex`'s `storeTargets`); `null` for a store into nothing. */
type StoreTargets = ReadonlyMap<PlaceId, ReturnType<CoreProgram["targetRoot"]> | null>;

/**
 * One pass over an indexed program: the stores of `rejected` (by their definitions' order) left out, the keys of
 * `stopped` stopped from its start, and each selecting store (`selectingStores`) at its target in `targets`: an
 * object's own property or an element, or `null`, into nothing; each read of `owned` its receiver's own property
 * (`OwnedInput`).
 */
function createPass(
  program: CoreProgram,
  rejected: ReadonlyMap<number, unknown> = new Map(),
  stopped: readonly StoppedKey[] = [],
  targets: StoreTargets = Retained.map("DefinitionIndex.storeTargets"),
  owned: ReadonlySet<PlaceId> = NOT_OWNED,
): CorePass {
  // (a pass whose table owns no read reads the program itself)
  const input: AnalysisInput = owned.size === 0 ? program : new OwnedInput(program, owned);
  const definitions = new DefinitionIndex(input, targets);
  const lists = new DefinitionLists(
    definitions,
    // (#1072 R26: captures `rejected`, the pass's own, never written after it is given)
    Retained.closure("DefinitionLists.kept", (d: Definition) => !rejected.has(d.uid)),
    // (#1072 R26: as `kept`)
    Retained.closure(
      "DefinitionLists.joined",
      (operand: PlaceId) => !rejected.has(joinedOperand(operand)),
    ),
  );
  const guards = new GuardIndex(input);
  const shared: SharedParts = {
    program: input,
    definitions,
    lists,
    summaries: new FunctionSummaries(input, definitions, lists, guards),
    invocations: new Invocations(input),
    environments: new Environments(input, definitions, program.environments, {
      // (#1072 R26: captures the pass, made below, never written after it is made)
      root: Retained.closure("Environments.root", () => pass),
      // (#1072 R26: captures the pass and its stopped keys, never written after they are given)
      spawn: Retained.closure("Environments.spawn", (binding: Binding) =>
        environmentPass(program, pass, binding, stopped),
      ),
    }),
    handlers: new HandlerIndex(input, definitions),
    guards,
    nesting: new NestingIndex(
      input,
      definitions,
      // (#1072 R26: captures `rejected`, the pass's own, never written after it is given)
      Retained.closure("NestingIndex.kept", (d: Definition) => !rejected.has(d.uid)),
      // (#1072 R26: captures the pass's view of the indexed program)
      Retained.closure("NestingIndex.operands", (value: PlaceId) => operandsOf(input, value)),
    ),
    writtenDefaults: new WrittenDefaults(input, definitions),
  };
  const pass = passOf(program, shared, stopped);
  return pass;
}

/** What a pass shares with its environments' passes: its program's indexes; each makes its own `lists`, `summaries`. */
interface SharedParts {
  readonly program: AnalysisInput;
  readonly definitions: DefinitionIndex;
  readonly lists: DefinitionLists;
  readonly summaries: FunctionSummaries;
  readonly invocations: Invocations;
  readonly environments: Environments;
  readonly handlers: HandlerIndex;
  readonly guards: GuardIndex;
  readonly nesting: NestingIndex;
  readonly writtenDefaults: WrittenDefaults;
}

/**
 * A pass that reads the program in an environment (#2768 step 3a, `Binding`): `root`'s, but for each bound parameter's
 * arguments, which its input replaces, with a solver and memos of its own.
 */
function environmentPass(
  program: CoreProgram,
  root: CorePass,
  binding: Binding,
  stopped: readonly StoppedKey[],
): CorePass {
  const lists = new DefinitionLists(
    root.definitions,
    // (#1072 R26: captures the root's own and the binding, never written after they are given)
    Retained.closure(
      "DefinitionLists.kept",
      (d: Definition) => root.lists.kept(d) && !binding.replaces(d),
    ),
    root.lists.joined,
  );
  return passOf(
    program,
    {
      program: root.program,
      definitions: root.definitions,
      lists,
      summaries: new FunctionSummaries(root.program, root.definitions, lists, root.guards, binding),
      invocations: root.invocations,
      environments: root.environments,
      handlers: root.handlers,
      guards: root.guards,
      nesting: root.nesting,
      writtenDefaults: root.writtenDefaults,
    },
    stopped,
    root.contract,
  );
}

/** A pass of `shared`'s indexes with its own solver, receiving domain and readers; an environment's, `root`'s lanes. */
function passOf(
  program: CoreProgram,
  shared: SharedParts,
  stopped: readonly StoppedKey[],
  root: Contract | null = null,
): CorePass {
  const parts = {
    program: shared.program,
    definitions: shared.definitions,
    lists: shared.lists,
    summaries: shared.summaries,
    invocations: shared.invocations,
    environments: shared.environments,
    handlers: shared.handlers,
    guards: shared.guards,
    nesting: shared.nesting,
    writtenDefaults: shared.writtenDefaults,
    solver: new Solver(program.scope),
    receivingDomain: new ReceivingDomain(),
  };
  const pass: CorePass = {
    ...parts,
    get exact() {
      return exact;
    },
    get contract() {
      return contract;
    },
    get values() {
      return values;
    },
    get outsideSliceSyntax() {
      return outsideSliceSyntax(program);
    },
  };
  const exact = new ExactPath(pass);
  const contract = new Contract(pass);
  const values = new Values(pass);
  // (its getters give these three, made after it, and the program's syntax walk, made when first asked, which the
  // retained-state recorder does when it first settles the pass; its other fields are its parts)
  Retained.owner(pass, "CorePass", (made) => ({
    exact: made.exact,
    contract: made.contract,
    values: made.values,
    outsideSliceSyntax: made.outsideSliceSyntax,
  }));
  selectLanes(contract, root);
  parts.solver.names = (a, b) => compareDemandNames(contract, a, b);
  parts.solver.replayOf = (names) => exportNames(contract, names);
  for (const key of stopped) contract.stop(key.place, key.path);
  newEpoch(program, pass);
  return pass;
}

/**
 * long-comment -- the runtime reads a property receiver and an element receiver apart, and a dict's list is a copy: why these stores are collected
 * The stores whose receivers select a `first`, `last` or `random` above the stored place (`box.first.n = 2`), by their
 * places (ADR 0021 §1.1, §1.4). The runtime reads such a receiver as an object's own property or as a list's or a set's
 * element, so these stores' targets follow what admission admits there (`storeTargets`). So do the stores into or below
 * a list a `values` or `keys` gives (`d.values.add(x)`, `d.values[0].add(x)`), and the removals from it
 * (`d.values.clear()`, by their receivers): a dict's is a new list of copies each time (V30, ADR 0014), an object's own
 * property of the name a list it holds.
 */
function selectingStores(program: CoreProgram): SelectingStore[] {
  const out: SelectingStore[] = [];
  for (const c of program.constraints) {
    if (
      c.kind === "operation" &&
      c.contract.family === "method" &&
      typeof c.receiver === "number" &&
      methodCategory(c.contract.name)?.receiver !== undefined
    ) {
      let depth = 0;
      let list = false;
      for (
        let projection = program.projOf.get(program.occurrenceOf.get(c.receiver) ?? c.receiver);
        projection !== undefined;
        depth += 1
      ) {
        program.work.charge("indexSteps");
        if (dictListOf(projection.step) !== undefined) list = true;
        const at: PlaceId = program.occurrenceOf.get(projection.owner) ?? projection.owner;
        projection = program.projOf.get(at);
      }
      if (list) out.push({ into: c.receiver, value: null, depth, list });
      continue;
    }
    if (c.kind !== "store") continue;
    // (a `first`, `last` or `random` that is the stored place's own step names a property, ADR 0021 §1.4)
    const own = program.projOf.get(c.into);
    let at = own === undefined ? undefined : (program.occurrenceOf.get(own.owner) ?? own.owner);
    let selects = false;
    let depth = 1;
    let list = false;
    for (
      let projection = at === undefined ? undefined : program.projOf.get(at);
      projection !== undefined;
      depth += 1
    ) {
      program.work.charge("indexSteps");
      if (projection.step.op === "selection") selects = true;
      if (dictListOf(projection.step) !== undefined) list = true;
      at = program.occurrenceOf.get(projection.owner) ?? projection.owner;
      projection = program.projOf.get(at);
    }
    if (selects || list) out.push({ into: c.into, value: c.value, depth, list });
  }
  // (shallow first: a receiver a deeper store reads may be one a shallower store sets)
  program.work.charge("indexSteps", out.length);
  return out.sort((a, b) => a.depth - b.depth);
}

/**
 * A store `selectingStores` finds: its place (a removal's receiver), its value (a removal's `null`), its target's length,
 * and whether it goes into a list.
 */
interface SelectingStore {
  readonly into: PlaceId;
  readonly value: PlaceId | null;
  readonly depth: number;
  readonly list: boolean;
}

/**
 * long-comment -- a receiver's decision and its reads take a selection alike, and a dict's temporary list takes no store
 * The targets of `stores` (`selectingStores`) by a pass's admission: such a step above the stored place is an object's
 * own property where the receiver holds only objects (and null), else a list's or a set's element, as a read takes it.
 * Each receiver is decided lazily through the consumers (`decide`), so its decision is the pass's own. A store into
 * or below a list a `values` or `keys` gives, and a removal from it, goes into nothing (`null`) where an owner above
 * such a step holds only dicts (and null): no definition is made, so it decides nothing and nothing reads it.
 */
function storeTargets(
  program: CoreProgram,
  pass: CorePass,
  admission: Consumers["admission"],
  decide: (root: PlaceId, path: readonly string[]) => void,
  stores: readonly SelectingStore[],
): StoreTargets {
  const out = Retained.map<PlaceId, ReturnType<CoreProgram["targetRoot"]> | null>(
    "DefinitionIndex.storeTargets",
  );
  // (per target, the kinds of the earliest value set there that decides: each value asked once, until one decides)
  const settled = new Map<Key, readonly ItemTag[]>();
  const objects = (kinds: readonly ItemTag[]): boolean =>
    kinds.includes("object") && kinds.every((kind) => kind === "object");
  // (a target below a list a dict's `values` or `keys` gives: an owner above such a step that holds only dicts)
  const listed = ({ root, path }: ReturnType<CoreProgram["targetRoot"]>): boolean => {
    for (let index = 0; index < path.length; index += 1) {
      if (dictList(path[index]!) === undefined) continue;
      const owner = keptSlice(program.work, path, 0, index);
      decide(root, owner);
      const admitted = admission.admitted(root, owner).filter((kind) => kind !== "null");
      if (admitted.length > 0 && admitted.every((kind) => kind === "dict")) return true;
    }
    return false;
  };
  for (const { into, value, list } of stores) {
    // (a removal's receiver as its definition takes it)
    if (value === null) {
      if (listed(program.targetRoot(program.occurrenceOf.get(into) ?? into))) out.set(into, null);
      continue;
    }
    const target = program.targetRoot(into, true, (root, steps, length) => {
      const path = keptSlice(program.work, steps, 0, length);
      decide(root, path);
      const admitted = admission.admitted(root, path).filter((kind) => kind !== "null");
      return objects(admitted.length > 0 ? admitted : (settled.get(keyOf(root, path)) ?? []));
    });
    if (list && listed(target)) {
      out.set(into, null);
      continue;
    }
    out.set(into, target);
    const key = keptKey(program.work, target.root, target.path);
    if (settled.has(key)) continue;
    const items = withoutEmpty(pass.solver.run(pass.contract.contractOfValue(value)));
    const kinds = [...new Set(items.filter((item) => item.tag !== "null").map((item) => item.tag))];
    if (kinds.length > 0 && !kinds.includes("unknown")) settled.set(key, kinds);
  }
  return out;
}

/** Store targets as one text, for comparing passes' targets. */
function targetsText(targets: StoreTargets): string {
  return [...targets.values()]
    .map((target) => (target === null ? "-" : keyOf(target.root, target.path)))
    .join("|");
}

/** No read its receiver owns: a pass without an ownership table. */
const NOT_OWNED: ReadonlySet<PlaceId> = Object.freeze(new Set<PlaceId>());
/** The route's sentence where a request left to the base dispatch refuses a named form's ask (`heldForm`, r4-518). */
const HELD_FORM =
  "an askForm field named as a selection, beside a read the analysis does not classify";

/** Which path answered a read; a value that is no read: `value`. */
export type Route = "quiet" | "exact" | "contract" | "value";

export interface OccurrenceAnswer {
  readonly items: readonly Item[];
  /**
   * Which path answered the read; after a stop, a read of a place the consumers did not answer quietly is `contract`,
   * whatever source answered it.
   */
  readonly route: Route;
  /** The place the occurrence reads, with its path: the collector's place and the steps below it. */
  readonly place: { readonly id: PlaceId; readonly path: readonly string[] } | null;
  /** The obligations this occurrence owes as a consumer, one per offending kind. */
  readonly obligations: readonly Obligation[];
}

/**
 * A place's admitted type: its written type; else the kinds admission decided it by, or its contract's kinds where
 * admission found nothing to check (one family), with the site of the contribution that decided (the earliest definite
 * store, or the copy of a written type; `null` where no store decides), `null` among the kinds where a `null`
 * contribution is admitted: the type its boundary checks are against; `undecided` where it has no kind (an unknown
 * only, or no store).
 */
export type AdmittedType =
  | { readonly by: "written"; readonly kinds: readonly ItemTag[] }
  | {
      readonly by: "decided";
      readonly kinds: readonly ItemTag[];
      readonly decider: SourceSite | null;
      /** Whether a copy of a written type decides it: a written domain, not its own. */
      readonly inherited: boolean;
    }
  | { readonly by: "undecided" };

export interface PlaceAnswer {
  readonly admitted: AdmittedType;
  /**
   * `kinds`: the kinds, `null` among them for a nullable place; `elements`: the elements' kinds; `emptiness`: whether
   * it holds an element (`held`) or may be empty (`open`).
   */
  readonly contract: {
    readonly kinds: readonly Item[];
    readonly elements: readonly Item[];
    readonly emptiness: "held" | "open";
  };
  /** The boundary checks of the ingress stores into the place, against its admitted type. */
  readonly ingresses: readonly Obligation[];
  /**
   * The definitions the exact path uses: the live list in region order, the exit definitions of loops that end in an
   * add among them (`DefinitionIndex.loopAdds`); the activation that owns the place (`null`: a global's); whether
   * another callable stores the key, a prefix or a key below it; and the key's own events by position in the dominator
   * walk.
   */
  readonly definitions: {
    readonly list: readonly Definition[];
    readonly owner: Callable | null;
    readonly ownedAway: boolean;
    readonly events: { readonly stores: readonly number[]; readonly calls: readonly number[] };
  };
}

/**
 * What is known of a value at a node: the closed types it may have (`null`: none known), why it may hold data the
 * compiler cannot know, its folded value, and whether every item is definite.
 */
export interface CoreView {
  readonly alternatives: readonly StaticType[] | null;
  readonly dynamic: DynamicWhy | null;
  readonly known: KnownValue | undefined;
  readonly certain: boolean;
}

export interface BudgetAnswer {
  readonly total: number;
  readonly allowance: number;
  readonly counts: ReadonlyMap<WorkCounter, number>;
  /** The limit the analysis stopped proving at, or `null`. */
  readonly exhausted: BudgetLimit | null;
  /** The work after the stop: the finishing path's, apart from `total`. */
  readonly finishing: number;
  /** `finishing` by counter, with what was counted apart without a stop (`WorkLedger.apart`). */
  readonly apart: ReadonlyMap<WorkCounter, number>;
  /**
   * The phase the stop came in: the setup (a pass's own included), admission's walk, the
   * capture of the stores' contracts after admission settled (`extraction`), the consumers' walk, the publication
   * of boundaries, or the questions after a finished analysis; `null` without a stop.
   */
  readonly stoppedIn: StopPhase | null;
  /**
   * Whether what the analysis found before the stop stands: its pass's admission had settled, or the analysis had
   * finished; else nothing of it stands and every unit was finished afresh. True without a stop.
   */
  readonly settled: boolean;
  /**
   * Each consumer read's demand: the work it was the first to compute, against its demand allowance; `null` outside
   * `withWorkRecords`.
   */
  readonly demands: readonly ReadWork[] | null;
  /** Each admission decision's demand, likewise. */
  readonly decisions: readonly DecisionWork[];
  /** The finished demands with their work; `null` outside `withWorkRecords`. */
  readonly finished: readonly DemandWork[] | null;
  /** Facts of the indexes for the identity and mark controls (not work). */
  readonly facts: ContractFacts;
}

/** The budget's fields captured when the answers are made; the ledger holds the rest (`Answers.budget`). */
type AnalysisEnd = Omit<BudgetAnswer, "total" | "counts" | "finishing" | "apart">;

export type StopPhase = "setup" | "admission" | "extraction" | "walk" | "publication" | "questions";

export interface ReadWork {
  readonly node: number;
  readonly units: number;
  readonly allowance: number;
  /** Whether the allowance bounded it: a consumer's own read; admission's, for a store's check, has the program's. */
  readonly bounded: boolean;
  /** Whether it stopped at its allowance. */
  readonly stopped: boolean;
}

/** One admission decision for one key as a demand: its work, against its allowance, and whether it stopped. */
export interface DecisionWork {
  readonly place: PlaceId;
  readonly path: readonly string[];
  readonly units: number;
  readonly allowance: number;
  readonly stopped: boolean;
}

/** A value's answer at a path below it (`Answers.valueAt`). */
export interface ValueAnswer {
  readonly items: readonly Item[];
  readonly properties: ReadonlySet<string>;
}

export interface Answers {
  /** The view of the request the analysis read (`identity-view.ts`): its files are the ones a question's nodes are of. */
  readonly identity: IdentityView;
  /** The analysis's ledger, which the questions after it spend too (`asked`): the view's result translation. */
  readonly work: WorkLedger;
  readonly outcome: CoreOutcome;
  /** One per cell outcome: an error, or a warning with its one obligation. */
  readonly diagnostics: readonly CoreDiagnostic[];
  /** Every warning's obligation, one per warning, and the boundary checks. */
  readonly checks: readonly Obligation[];
  readonly graph: FlowGraph;
  /** Whether the request's ownership table owns any read (#3979): the route then screens the base dispatch too. */
  readonly ownsAny: boolean;
  /** Whether the analysis ran under an ownership table (r4-483). */
  readonly speculative: boolean;
  /** A property access's step as the program's resolver gives it (`CoreProgram.accessStep`). */
  accessStep(access: PropertyAccessExpression): ResolvedStep;
  /** Whether the ask at `site` is an `askForm` over a dict of toggles, as the collector found it (`SyntaxEvidence`). */
  asksToggleDict(site: SourceSite): boolean;
  readonly dominators: Dominators;
  /** Each read copies the ledger's totals and counts as they stand; `finished` stays the solver's own list. */
  readonly budget: BudgetAnswer;
  /**
   * The parameters the pass joins (`deferredParameters`) and the results with at least two return or no-value
   * definitions, for messages.
   */
  readonly deferred: {
    readonly parameters: readonly PlaceId[];
    readonly results: readonly PlaceId[];
  };
  /**
   * The input of the known values: each read of an unwritten `let` or `global` that counts as its
   * initializer, by the read's site key, with the initializer's site (the collector's links; no type answer).
   */
  readonly initializers: ReadonlyMap<string, SourceSite>;
  /** The admission pass these answers read, by its number among the analysis's passes (a contract's epoch). */
  readonly epoch: number;
  /**
   * The stores of outside data the analysis cannot show fit their places, in source order, as admission's
   * decisions record them (R, `Admission.unprovedOutside`), each with its census lines, sorted and joined (`because`,
   * #6900). Filled only in the candidate route's analysis, which alone reads it (`backend.ts`), and empty in the core's
   * own, so the core's own work and records stay as they were.
   */
  readonly unprovedOutsideStores: readonly {
    readonly site: SourceSite;
    readonly because: string;
  }[];
  /**
   * #4007: the stores of each copy edge where landing discovery is cut, in source order (`Admission.cycleStores`);
   * filled only in the candidate route's analysis, which declines them by name.
   */
  readonly cycleStores: readonly SourceSite[];
  /** The fallbacks refused by name (`Consumers.fallbackRefusals`), in source order, each with its words. */
  readonly fallbackRefusals: readonly { readonly site: SourceSite; readonly what: string }[];
  /**
   * The contracts the stores owing a check require, captured once admission settled and before the consumers'
   * walk: each store's destination with its result, in the order captured; none where admission did not settle.
   */
  readonly contracts: readonly CapturedContract[];
  /** The store at `site`'s waiver, where a cycle of copies that takes a step owes it none at its paths (#4024). */
  waiverAt(site: SourceSite): Waiver | undefined;
  /** The boundaries a checked read's proof relies on (`ReceivingDomain.reservedChecks`), in `publish`'s order. */
  reservedChecks(): readonly ReservedCheck[];
  /**
   * The value at `node`, or a storing statement's place; `null` at a parenthesized group, whose value its inner
   * expression holds (`flowNodeAt` unwraps). `place` is `null` where no binding holds the value. The items are its
   * kinds there, not a nearby test's, which need not still hold, nor the variable's type: a `number` holding 3 answers
   * `integer`.
   */
  at(node: FlowNode): OccurrenceAnswer | null;
  /**
   * The place and path a statement that stores stores into, as `at` reads them there (its node's own store,
   * `statementStores`), with no value read: `null` for a node that stores nothing.
   */
  storedPlace(node: FlowNode): { readonly id: PlaceId; readonly path: readonly string[] } | null;
  /** What the statement at a node sets, where it stores into a handle's own property as into a written place, else `null`. */
  handleStore(node: FlowNode): HandleStoreSubject | null;
  /** The handle kind the store at a node reaches, where its receiver holds handles alone (`handleStoreOf`), else `null`. */
  handleKind(node: FlowNode): HandleKind | null;
  /** Where the store at a node lands its value: `storedPlace`'s place at its definition's destination (`destinationOf`). */
  storedDestination(
    node: FlowNode,
  ): { readonly id: PlaceId; readonly path: readonly string[] } | null;
  /** Whether the store into a place goes into nothing: its target decision (`storeTargets`) made no definition. */
  storedIntoNothing(into: PlaceId): boolean;
  /** Whether a place is a host global's binding (`Program.isHost`). */
  isHost(id: PlaceId): boolean;
  /** The definitions at a place's whole-value key: its initializer, stores, arguments and default (#2768). */
  wholeDefinitions(id: PlaceId): readonly Definition[];
  /**
   * The definition whose stored value a read of a variable's whole value at `node` is, by the exact path (X1 to X7), or
   * `null` where the exact path does not answer the read.
   */
  exactDefinition(node: FlowNode): Definition | null;
  /** Whether a value is read under a test of its key (`GuardIndex.guardedRead`): the per-call admission's relays. */
  guardedRead(value: PlaceId): boolean;
  /** #2768: whether the call at `node` is answered in its callee's environment (`invocations/environments.ts`). */
  applied(node: FlowNode): boolean;
  /** The binding a read at `node` reads, or `null` where it is no read of one. */
  bindingAt(node: FlowNode): PlaceId | null;
  /**
   * What a possible `null` (`item`) owes at `node`, an operand of kinds `domain` that the run checks itself, beside the
   * items that fit there: the error or warning any consumer's `null` gets (`nullAtOperand`); `null` for no value's node.
   */
  nullAtOperand(
    node: FlowNode,
    item: Item,
    domain: readonly ItemTag[],
    fits: readonly Item[],
  ): CoreDiagnostic | null;
  /**
   * The warning of a possible `null` (`item`) at `node`, an operand of kinds `domain` whose place only warns
   * (docs/specifications/type-inference-accepted-record/contract.md#r4-567); `null` for no value's node.
   */
  warnedNull(
    node: FlowNode,
    item: Item,
    domain: readonly ItemTag[],
    warned: NullWarned,
  ): CoreDiagnostic | null;
  /**
   * #2768: the function whose body holds `node`, where it has one live call site, answered in one and the same
   * environment wherever it runs (`Environments.reached`); a read there of a value other than its own parameters' is
   * still the answer over all calls (`FunctionPlaces.#eachCall` passes only its own).
   */
  oneEnvironment(node: FlowNode): number | null;
  /**
   * The narrowing of a binding's whole value nearest `node` (`NarrowingIndex.nearestOf`), where it is a type test: its kinds
   * and the node it narrows from; `null` where none, or another form, is nearest.
   */
  typeTestAt(
    binding: PlaceId,
    node: FlowNode,
  ): { readonly kinds: readonly ItemTag[]; readonly node: FlowNode } | null;
  /**
   * A place's whole-value definitions in brief, read once per place: the latest position (`CoreProgram.position`) of
   * one, -1 for none, and whether each is a call's argument.
   */
  wholeDefinitionFacts(id: PlaceId): { readonly last: number; readonly argumentsOnly: boolean };
  /**
   * #5869: at a read of a variable with a written union, filled with values its stores check, the union's kinds
   * (`Values.writtenUnionAt`), for an operand's kind decision alone; `null` at any other read and under a test of it.
   */
  writtenUnionAt(node: FlowNode): readonly Item[] | null;
  /** The pass's indexed program: the per-call admission (`composeDirect`) reads its calls, places and records. */
  program(): CoreProgram;
  /** Whether a function's known returns must agree, whatever a call passes (`FunctionSummaries`). */
  returnsMustAgree(fn: FunctionId): boolean;
  /**
   * The place the analysis's definition of an argument, a parameter's default or a returned value (`how`: `argument`,
   * `parameter default`, `return`; `dead argument`, a dead call's argument for a written parameter) stores the value
   * at `site` into: its first such definition there, with a parameter's position, `null` for none.
   */
  transferPlace(
    site: SourceSite,
    how: string,
  ): { readonly id: PlaceId; readonly path: readonly string[]; readonly index?: number } | null;
  place(id: PlaceId, path?: readonly string[]): PlaceAnswer;
  /** A place's admitted type at a path, as `place` gives it, without its contract's work. */
  admittedType(id: PlaceId, path?: readonly string[]): AdmittedType;
  /**
   * The complete type, whole below the path, the stores into a place at a path are checked against where a stop at or
   * above the path or a literal's undecided element left the key undecided (`requiredStores`); `null` elsewhere.
   */
  requirement(id: PlaceId, path: readonly string[]): TypeTerm | null;
  /**
   * The name a fix's kept variable takes (`keptVariableName`): chosen once per program and base, its survey and
   * selection charged as a shared build, to the analysis's total and to no demand.
   */
  keptName(base: string): string;
  /**
   * Counts `units` of a message's work over the source (`MessageSource.landing` and `owner`) as a shared build,
   * to the analysis's total and to no demand.
   */
  messageWork(units: number): void;
  /** The occurrence answer at a path step below a value: a collection's `element`, a dict's `entry`, a property. */
  project(
    node: FlowNode,
    step: "element" | "entry" | { readonly property: string },
  ): readonly Item[];
  /** The known properties of an object value, with their answers. */
  properties(node: FlowNode): ReadonlyMap<string, readonly Item[]>;
  /** The names of a place's known properties at a path, as `properties` finds a value's from its key. */
  placeProperties(id: PlaceId, path?: readonly string[]): ReadonlySet<string>;
  /**
   * The occurrence answer at a path below a value (`project` over several steps) with the names of the properties the
   * value is known to have there (`properties` at that path).
   */
  valueAt(node: FlowNode, path: readonly string[]): ValueAnswer;
  /**
   * Whether an expression's value at a path below it may lack the property `step` (`presenceOf`): `absent` where an
   * object it holds there lacks it; `unresolved` where it cannot tell, also where the node has no value place.
   */
  presence(
    node: FlowNode,
    path: readonly string[],
    step: string,
  ): "absent" | "present" | "unresolved";
  /**
   * The kinds an expression's value may have at a path below it, a type test's proof at its read applied
   * (`contractOfValue`, `contractOfValueAt`): the kinds its type allows; none where the node has no value place.
   */
  valueContract(node: FlowNode, path: readonly string[]): readonly Item[];
  /**
   * The cell at `path` below the collection literal whose value `node` is, as admission's fitting reads it
   * (`cellOfLiteral`) with each element of no definite kind completed by its evidence, as the literal's verdict is
   * (r4-485); `stopped` where the value has no place or `path` is empty.
   */
  literalCell(node: FlowNode, path: readonly string[]): CellAnswer;
  /** Whether the analysis reserved any literal cell before its pass (`reserveCells`), whose answers then name them. */
  readonly reservesCells: boolean;
  /** The place the value at `node` is, by its site (`placeBySite`), or `null`. */
  placeAt(node: FlowNode): PlaceId | null;
  /**
   * The kinds the proof query allows the value read at `node` (`provedAllowed`): `null` where the read is no
   * tested binding's or no part of its proof holds there.
   */
  provedAllowed(node: FlowNode): Allowed | null;
  /**
   * The kinds the value at `node`, which the analysis answers with `items` for the calls there are, may be of whatever a
   * call of its function passes (ADR 0021 rule 1.11): those, and each that the table has for any call and not for these;
   * the table's alone where `items` say nothing. `null` where another call brings nothing new, or the table does not know.
   * Where the value is tested for the type `tested`, no collection that failed that test before.
   */
  ofAnyCall(node: FlowNode, items: readonly Item[], tested?: TypeAnnotation): Allowed | null;
  /**
   * The kinds that the tests covering the value read at `node`, `path` below it, allow, a lost one that may hold included
   * (`testedKinds`); `null` as `provedAllowed`'s.
   */
  testedKinds(node: FlowNode, path: readonly string[]): Allowed | null;
  /**
   * The value node of the one whole store that reaches the whole read of a binding at `node` with no event of its path
   * in between (`NarrowingEvents.reachingStore`), else `null`.
   */
  exactStore(node: FlowNode): FlowNode | null;
  /**
   * The key (`caseLiteral`) of the one literal that the whole binding read at `node` holds on every live way there
   * (`ProofTransport.heldAt`), else `null`.
   */
  heldLiteral(node: FlowNode): string | null;
  /** Whether a route brings a value of `tag` to the read at `node` without a check (`NarrowingRoutes.required`). */
  routeBrings(node: FlowNode, tag: ItemTag): boolean;
  /**
   * The code a live way from `from` passes before it reaches `to` (`liveCorridor`), or `null` where `from` does not
   * dominate `to` or the walk leaves its code. It answers until the next call.
   */
  between(from: FlowNode, to: FlowNode): Corridor | null;
  /**
   * The items the definition a `clear` call at `site` makes gives its place at the root (`ExactPath.defVal`), or `null`
   * where the call defines nothing (#2378). The map from call to definition is built at the first question, each store
   * definition an index step of the answers' work after the analysis (`messageWork`).
   */
  cleared(site: SourceSite): readonly Item[] | null;
  /**
   * The name an obligation gives the value at a node (`keyLabel`): its key path, else its text; `null`
   * where the node holds no value.
   */
  targetName(node: FlowNode): string | null;
  view(node: FlowNode): CoreView;
  /**
   * Gives `view` its known values: the one constant service the consumer owns, so the known
   * value a view reads and the consumer's own are one; until then a view knows none.
   */
  shareKnown(known: (expression: Expression) => KnownValue | undefined): void;
  /** Each function's calls and each binding's writers, as the program binds them (`arrivalsOf`, made once). */
  arrivals(): Pick<Arrivals, "callsOf" | "writersOf">;
  /** The program's literal storage keys, as the consumers' first stage indexed them (`analysedKeyIndex`). */
  storageKeys(): StorageKeyIndex;
  /**
   * A form field's decision from its reads and its written syntax (`fieldDecision`), at its first step: its reads are
   * the answers' own, which wait on no demand.
   */
  fieldDecision(read: FieldRead, written: FormFieldSyntax | null): FieldDecision;
  /** The one decision of a dict's fields (`joinedDecision`). */
  joinedDecision(decisions: readonly FieldDecision[]): FieldDecision;
}

/**
 * The end of an analysis under the ownership policy, by a pass that does not confirm its table: its units, for the base
 * dispatch's analysis to report.
 */
class SpeculativeRefusal extends Error {
  public constructor(readonly units: number) {
    super("The analysis under the ownership policy ended.");
  }
}

/**
 * The core's answers, published after its last pass; past a limit it throws `TypeAnalysisRefused` (ADR 0021 rule 1.10),
 * a statement nested past the nesting limit before the analysis. With `ownership`, under the request's table (r4-483); an
 * unconfirmed table reruns the base dispatch on its own allowance, the attempt counted apart.
 * `dispatches` records the prior work in each root ledger before indexing. Regions debit their parent. `holdForms`: r4-518.
 */
export function analyseCore(
  request: CoreAnalysisRequest,
  ownership = true,
  dispatches?: Map<WorkLedger, number>,
  holdForms = true,
  /** The request's syntax index, given where literal cells may be reserved (`reserveCells`), #4551. */
  index?: SliceIndex,
): Answers {
  try {
    return analysedCore(request, ownership, 0, dispatches, holdForms, index);
  } catch (error) {
    if (!(error instanceof SpeculativeRefusal)) throw error;
    return analysedCore(request, false, error.units, dispatches, holdForms, index);
  }
}

function analysedCore(
  request: CoreAnalysisRequest,
  ownership: boolean,
  ownershipWork: number,
  dispatches?: Map<WorkLedger, number>,
  holdForms = true,
  index?: SliceIndex,
): Answers {
  let program = new CoreProgram(request);
  if (program.deep.length > 0)
    throw analysisRefusal(program.flow, program.work, "nesting", program.deep[0]!);
  if (ownershipWork > 0) program.work.record("ownershipAttempt", ownershipWork);
  if (
    request.callMode?.kind === "retryWithoutEnvironments" &&
    (ownershipWork === 0 || request.later === undefined)
  )
    program.work.record("environmentAttempt", request.callMode.previousWork);
  // Only the first dispatch carries the earlier analyses. Retries already include them in their sum.
  else if (request.later !== undefined && dispatches?.size === 0)
    program.work.record("earlierAnalyses", request.later.earlierWork);
  dispatches?.set(program.work, program.work.whole);
  let analysed: { readonly pass: CorePass; readonly consumers: Consumers } | null = null;
  let rejected: ReadonlyMap<number, ReadonlySet<Key>> = new Map();
  let stops: readonly StoppedKey[] = [];
  // the stores below a selection, their targets by the receivers each pass admits; new targets start the passes
  // again from no rejection, and targets a pass has used before are kept (no cycle of targets)
  let targets: StoreTargets = Retained.map("DefinitionIndex.storeTargets");
  // (whether the analysis runs under a table: its passes and later questions are the speculative attempt's)
  let speculative = false;
  let reserved: Reservations = NO_RESERVATIONS;
  // (one list of a program for its reservation and its passes: a reserved cell's store has no receiver that selects,
  // and what the reservation adds to the constraints is no store)
  let found: { readonly of: CoreProgram; readonly stores: readonly SelectingStore[] } | null = null;
  const selectingOnce = (of: CoreProgram): readonly SelectingStore[] => {
    if (found?.of !== of) found = { of, stores: selectingStores(of) };
    return found.stores;
  };
  try {
    const indexed = (each: CoreProgram): void =>
      each.index(
        index !== undefined && mayReserve(index, each.globals)
          ? reserveRequest(
              each,
              index,
              () => selectingOnce(each).map((store) => store.into),
              (decided) => (reserved = decided),
            )
          : undefined,
      );
    program = withSpeakerFields(program, createPass, indexed);
    indexed(program);
    // (the roots tests may name, walked before the index ended, kept now that the program can hold them)
    if (reserved.mentioned !== null) keepMentions({ program }, reserved.mentioned);
    // the request's ownership table (#3979, #2009; r4-483), certified before the first pass and fixed; a pass whose
    // admission does not confirm it ends the analysis for the base dispatch's. The guard is counted apart, so a request
    // it finds no table for is the base dispatch's analysis on the base dispatch's allowance, in every later question
    const table =
      ownership && program.ownable.length > 0
        ? program.work.apart(() => certifiedTable(program))
        : null;
    speculative = table !== null;
    // (on base dispatch, refuse one named ask in constraint order, read or not, only if an ownable read has a receiver
    // that cannot be traced to a list, set or dict literal: `heldForm`, r4-518)
    const held =
      holdForms && table === null && program.leftSlice !== undefined && program.ownable.length > 0
        ? program.work.apart(() => heldForm(program))
        : null;
    if (held !== null) program.leftSlice!(held, HELD_FORM);
    const owned = table?.owned ?? NOT_OWNED;
    // the passes repeat, every memo recomputed, until the rejected set is stable; a set that
    // repeats is a cycle, whose changing stores stay possibilities. After a pass that stopped keys
    // the next starts with every stopped key stopped, once per rejected set (accepted record r4-180)
    let cycling: ReadonlySet<number> = new Set();
    const sets: ReadonlyMap<number, ReadonlySet<Key>>[] = [rejected];
    const selecting = selectingOnce(program);
    const used = new Set<string>();
    for (let last = false; ;) {
      const [passRejected, passTargets] = [rejected, targets];
      const pass = createPass(program, passRejected, stops, passTargets, owned);
      // (the stop records count its targets' receiver decisions as ones that can stop, though none has stopped since
      // #2801, so every place's stop records live until they have run)
      pass.contract.targetsDecide = (selecting.length > 0 || table !== null) && !last;
      // (the targets the pass's admission gives, and whether it confirms the table, asked before its walk: new targets
      // start the passes again; a table it does not confirm ends them)
      const asked: { next: StoreTargets | null; base: boolean } = { next: null, base: false };
      const consumers = new Consumers(pass, rejected, cycling, last, (admission, decide) => {
        if (table !== null && !confirmed(table, admission, decide, program.work)) {
          asked.base = true;
          return false;
        }
        if (selecting.length === 0 || last) return true;
        used.add(targetsText(targets));
        const next = storeTargets(program, pass, admission, decide, selecting);
        if (used.has(targetsText(next))) return true;
        asked.next = next;
        return false;
      });
      analysed = { pass, consumers };
      consumers.check();
      if (asked.base) throw new SpeculativeRefusal(program.work.whole);
      const stoppedMore = pass.contract.stoppedCount > stops.length;
      if (stoppedMore) {
        program.work.charge("stopPasses");
        stops = pass.contract.stoppedKeys();
      }
      if (asked.next !== null) {
        program.work.charge("rejectPasses");
        targets = asked.next;
        rejected = new Map();
        cycling = new Set();
        sets.splice(0, sets.length, rejected);
        continue;
      }
      if (stoppedMore) continue;
      // (`asked` handled above, the pass's targets are its own: `settled` is whether its rejected stores settled)
      if (consumers.settled) break;
      const now = consumers.admission.newlyRejected;
      program.work.charge("rejectPasses");
      const repeated = sets.findIndex((set) => sameStores(set, now));
      if (repeated >= 0) {
        const cycle = sets.slice(repeated);
        const every = new Map<number, ReadonlySet<Key>>();
        const some = new Set<number>();
        for (const set of cycle)
          for (const [uid, keys] of set)
            if (cycle.every((other) => other.has(uid))) every.set(uid, keys);
            else some.add(uid);
        rejected = every;
        cycling = some;
        last = true;
        continue;
      }
      rejected = now;
      sets.push(rejected);
    }
  } catch (error) {
    if (!(error instanceof BudgetExhausted)) throw error;
    throw analysisRefusal(program.flow, program.work, error.limit, null);
  }
  // the written types' own errors (V30 §13's union rule), from the declarations alone
  const written = writtenTypeErrors(request.files.map((file) => file.program));
  const { pass, consumers } = analysed!;
  try {
    return new CoreAnswers(program, pass, consumers, written, null, null, speculative, reserved);
  } catch (error) {
    // (the answers' own setup after the finished analysis: its questions spend the same limit)
    if (!(error instanceof BudgetExhausted)) throw error;
    throw analysisRefusal(program.flow, program.work, error.limit, null);
  }
}

/** The indexed program of `request` whose demands a question asks again, its speakers' fields resolved as an analysis does. */
function questionProgram(request: CoreAnalysisRequest): CoreProgram {
  const index = (each: CoreProgram): void => each.index();
  const program = withSpeakerFields(new CoreProgram(request), createPass, index);
  index(program);
  return program;
}

/**
 * The core's result as a record (`CoreResult`), derived from its answers: the diagnostics, and the checks none owns
 * (the boundary checks).
 */
export function coreResult(answers: Answers): CoreResult {
  return {
    outcome: answers.outcome,
    diagnostics: answers.diagnostics,
    checks: answers.checks.filter((check) => check.boundary),
  };
}

/**
 * Test-only: the answers of these demands, by their keys, in a fresh analysis that runs nothing else: the first key is
 * the entry of whatever component it closes (the solver's component test).
 */
export function solveDemands(
  request: CoreAnalysisRequest,
  asked: readonly string[],
  packet?: unknown,
): (readonly Item[])[] {
  const program = questionProgram(request);
  const pass = createPass(program);
  // (names holding cursors came with their packet, made here by its parent links, never per prefix, in this pass)
  const keys = packet === undefined ? asked : importNames(pass.contract, asked, packet);
  // (an inherited proof or a receiving decision is made by an admission on the pass, as the replayed pass's was:
  // `replayProof`, `inferredProof`)
  if (keys.some((key) => key.startsWith("a4|") || key.startsWith("a5|") || key.startsWith("a6|")))
    new Admission(pass, { run: (work) => pass.solver.run(work) }, new Map(), new Set());
  return keys.map((key) => {
    pass.solver.run(demandWork(pass, key));
    // the demand's own answer, not what its reader makes of it (a value's contract as it enters its store); a key's
    // contract by its key in this pass's identity (a wrapper's family's its cursor's)
    const [kind, ...parts] = key.split("|");
    // (a value demand whose path came back as text is named by its path's id where its steps are a record's, as a
    // copy's are: the key its memo entry has)
    const byId = (path: string): string => `.${pass.contract.pathIdOf(splitPath(path))}`;
    const answer =
      pass.solver.answer(key) ??
      (kind === "c" || kind === "rc" || kind === "a4" || kind === "a5" || kind === "a6"
        ? pass.solver.answer(joinParts(kind, pass.contract.canonicalKey(parts.join("|"))))
        : kind === "op" && parts[1] && !parts[1].startsWith(".")
          ? pass.solver.answer(joinParts("op", parts[0]!, byId(parts[1])))
          : kind === "lit" && parts[1] && !parts[1].startsWith(".")
            ? pass.solver.answer(joinParts("lit", parts[0]!, byId(parts[1]), parts[2] ?? "-"))
            : undefined);
    if (answer === undefined) throw new Error(`The demand '${key}' did not finish.`);
    return answer;
  });
}

/** Test-only: a proof demand asked for its answer alone. */
function* asked(demand: ProofDemand<Proof>): Work<readonly Item[]> {
  return yield demand;
}

/**
 * Test-only: each checked read's proof (`a6`) as its replay by key (`demandWork`) leaves it, read back in the same fresh
 * analysis (`null`: none).
 */
export function replayedCheckedReads(
  request: CoreAnalysisRequest,
  asked: readonly string[],
): (CheckedRead | null)[] {
  const program = questionProgram(request);
  const pass = createPass(program);
  new Admission(pass, { run: (work) => pass.solver.run(work) }, new Map(), new Set());
  return asked.map((key) => {
    pass.solver.run(demandWork(pass, key));
    const demand = pass.receivingDomain.checkedRead!(pass.contract.canonicalKey(key.slice(3)));
    return pass.solver.run(pass.solver.proven(demand)).proof;
  });
}

/**
 * Test-only: the computation a demand's key names, rebuilt from the key. The analysis makes its demands directly; a
 * kind missing here fails only these replays.
 */
function demandWork(pass: CorePass, key: string): Work<readonly Item[]> {
  const [kind, ...parts] = key.split("|");
  const { program, contract, values, exact } = pass;
  switch (kind) {
    // (a layer's summary by its origin and path, found again in this pass's stores by its origin and path)
    case "protoLayer":
      return replayLayer(contract, parts);
    case "c":
      return contract.contractOf(parts.join("|"));
    case "a4":
      return asked(pass.receivingDomain.replayProof!(parts.join("|")));
    case "a5":
      return asked(pass.receivingDomain.inferredProof!(contract.canonicalKey(parts.join("|"))));
    case "a6":
      return asked(pass.receivingDomain.checkedRead!(contract.canonicalKey(parts.join("|"))));
    case "s": {
      const rest = splitPath(parts[2] ?? "");
      return contract.subAt(joinParts(parts[0]!, parts[1] ?? ""), rest);
    }
    case "rc":
      return contract.receiverKinds(parts.join("|"));
    case "cv":
      return contract.valueReceiver(Number(parts[0]));
    case "wp":
      return contract.writtenStores(parts.join("|"));
    case "cop":
    case "cpv":
      return contract.contractOfValue(Number(parts[0]));
    case "def": {
      const uid = Number(parts[0]);
      const rest = splitPath(parts[1] ?? "");
      const d = definitionByUid(pass, uid);
      return exact.defVal(d, rest);
    }
    case "lit": {
      const rest = splitPath(parts[1] ?? "");
      const node = parts[2] === "-" ? null : (program.flow.nodes[Number(parts[2])] ?? null);
      return values.valueItems(Number(parts[0]), node, rest);
    }
    case "op": {
      const rest = splitPath(parts[1] ?? "");
      return values.valueItems(Number(parts[0]), null, rest);
    }
    case "dk": {
      const rest = splitPath(parts[1] ?? "");
      return contract.defaultKinds(Number(parts[0]), rest);
    }
    case "dn":
      return contract.onlyNull(Number(parts[0]));
    case "vdk": {
      const rest = splitPath(parts[1] ?? "");
      const node = parts[2] === "-" ? null : (program.flow.nodes[Number(parts[2])] ?? null);
      return values.defaultKinds(Number(parts[0]), node, rest);
    }
    case "vdn": {
      const node = parts[1] === "-" ? null : (program.flow.nodes[Number(parts[1])] ?? null);
      return values.onlyNull(Number(parts[0]), node);
    }
    case "lih": {
      const facts = [...pass.definitions.loopAdds.values()]
        .flat()
        .find((d) => d.loop?.loop.head.id === Number(parts[1]))?.loop;
      if (facts === undefined) throw new Error(`No loop is written '${key}'.`);
      return values.heldBy(facts, parts[0] === "contract" ? "contract" : "exact");
    }
    case "lp": {
      // (`Contract.gathered`: its kind, literal, range, node, flags, path and rest)
      const node = parts[4] === "-" ? null : (program.flow.nodes[Number(parts[4])] ?? null);
      // (the path by its steps, its id this pass's: `Contract.pathIdOf`)
      const [kind, flags] = [parts[0]!, parts[5] ?? ""];
      const path = contract.pathIdOf(splitPath(parts[6] ?? ""));
      const literal = Number(parts[1]);
      let site: GatherSite;
      if (kind === "selected")
        site = { kind, literal, path, byValue: flags.includes("v"), below: flags.includes("b") };
      else if (kind === "absent")
        site = {
          kind,
          literal,
          path,
          byValue: flags.includes("v"),
          below: flags.includes("b"),
          exact: flags.includes("x"),
        };
      else if (kind === "exact" || kind === "copies" || kind === "others")
        site = { kind, literal, path, deeper: flags === "d" };
      else throw new Error(`No gather is written '${key}'.`);
      return contract.gathered(
        site,
        node,
        splitPath(parts[7] ?? ""),
        Number(parts[2]),
        Number(parts[3]),
      );
    }
    case "cr": {
      // (`Values.choiceRange`: its choice's result, range, node and rest)
      const c = program.opOf.get(Number(parts[0]));
      if (c?.kind !== "operation") throw new Error(`No choice is written '${key}'.`);
      const node = parts[3] === "-" ? null : (program.flow.nodes[Number(parts[3])] ?? null);
      return values.choiceRange(
        c,
        node,
        splitPath(parts[4] ?? ""),
        Number(parts[1]),
        Number(parts[2]),
      );
    }
    case "ce": {
      // (`Values.choiceElements`: its choice's result, option, range, node and rest)
      const c = program.opOf.get(Number(parts[0]));
      if (c?.kind !== "operation") throw new Error(`No choice is written '${key}'.`);
      const node = parts[4] === "-" ? null : (program.flow.nodes[Number(parts[4])] ?? null);
      return values.choiceElements(
        c,
        node,
        splitPath(parts[5] ?? ""),
        Number(parts[1]),
        Number(parts[2]),
        Number(parts[3]),
      );
    }
    case "vg": {
      const node = parts[1] === "" ? null : (program.flow.nodes[Number(parts[1])] ?? null);
      return values.valueItems(Number(parts[0]), node, []);
    }
    case "gv": {
      const g = pass.guards.narrowing.all.find((each) => narrowingKey(each) === key);
      if (g === undefined) throw new Error(`No narrowing is written '${key}'.`);
      return values.narrowingValue(g);
    }
    // (the location last: a text key in it may hold the separator)
    case "n5":
      return pass.guards
        .narrowings(pass)
        .events.treeDemand(parts.slice(2).join("|"), Number(parts[0]), Number(parts[1]), null);
    case "n5-loop":
      return pass.guards
        .narrowings(pass)
        .events.treeDemand(parts.slice(1).join("|"), 0, 0, program.flow.nodes[Number(parts[0])]!);
    default:
      throw new Error(`No demand is written '${key}'.`);
  }
}

/** Test-only: the pass's definition numbered `uid`, by key, of a cell, or a loop's exit add. */
function definitionByUid(pass: CorePass, uid: number): Definition {
  for (const list of [
    ...pass.definitions.byKey.values(),
    ...pass.definitions.cellDefs.values(),
    ...pass.definitions.loopAdds.values(),
  ])
    for (const d of list) if (d.uid === uid) return d;
  throw new Error(`The analysis has no definition ${uid}.`);
}

const COLLECTION_TAGS: ReadonlySet<ItemTag> = new Set(["list", "set", "dict"]);

/** Why an unknown is one, as the adapters name it (ADR 0021 rule 1.7). */
function dynamicWhy(reasons: number): DynamicWhy {
  return (reasons & REASON.external) !== 0 ? "host" : "unknown member";
}

/**
 * Each warning with the value's other known kinds that its site's other diagnostics of the same rule report (`besides`):
 * one consumer reports one diagnostic per offending kind of the value at its use, so a warning's fix names no code
 * that leaves the use invalid beside them.
 */
function withBesides(diagnostics: readonly CoreDiagnostic[]): CoreDiagnostic[] {
  const key = (site: SourceSite, rule: string): string =>
    `${site.file}:${site.start}:${site.end}:${rule}`;
  const reported = new Map<string, Set<ItemTag>>();
  for (const diagnostic of diagnostics) {
    if (diagnostic.kind === "written-type") continue;
    const at = key(diagnostic.site, diagnostic.rule.rule);
    const found = reported.get(at) ?? new Set<ItemTag>();
    for (const kind of diagnostic.kinds) found.add(kind);
    reported.set(at, found);
  }
  return diagnostics.map((diagnostic) => {
    if (diagnostic.class !== "warning-runtime-check") return diagnostic;
    // (gathered from diagnostics, which carry no spelling: the table's order, whatever the analysis order)
    const besides = kindsInOrder(
      [...reported.get(key(diagnostic.site, diagnostic.rule.rule))!].filter(
        (kind) =>
          !diagnostic.kinds.includes(kind) &&
          kind !== "null" &&
          kind !== "unknown" &&
          kind !== "empty",
      ),
    );
    return besides.length === 0 ? diagnostic : { ...diagnostic, besides };
  });
}

/**
 * A published list in source order of its items' sites: at one site by rank (`rule`), and one consumer's by their own
 * text, so the order is the same whichever order a consumer visits in and with the sharing on or off. An item's text is
 * made only where its site and rule tie with another's, once per item: serializing flattens the operand text its
 * records share, which a stopped analysis's many records would then each keep.
 */
export function bySite<T extends { readonly site: SourceSite }>(
  list: readonly { readonly item: T; readonly rule: number }[],
): T[] {
  const texts = new Map<T, string>();
  const text = (item: T): string => {
    let found = texts.get(item);
    if (found === undefined) texts.set(item, (found = JSON.stringify(item)));
    return found;
  };
  return [...list]
    .sort((a, b) => {
      const order =
        a.item.site.file - b.item.site.file ||
        a.item.site.start - b.item.site.start ||
        a.item.site.end - b.item.site.end ||
        a.rule - b.rule;
      if (order !== 0) return order;
      const [left, right] = [text(a.item), text(b.item)];
      return left < right ? -1 : left > right ? 1 : 0;
    })
    .map(({ item }) => item);
}

/** The collector's known-value links: each linked read's site key, with its initializer's site. */
function initializersOf(program: CoreProgram): Map<string, SourceSite> {
  const links = new Map<string, SourceSite>();
  for (const c of program.constraints)
    if (c.kind === "knownValue") {
      const site = program.places[c.occurrence]?.site;
      if (site !== null && site !== undefined) links.set(siteKey(site), c.initializer);
    }
  return links;
}

/** Each program's kept-variable names by base (`keptName`), one survey for all the answers asked of it. */
const KEPT_NAMES = retainedModule<CorePass["program"], Map<string, string>>(
  "answers.KEPT_NAMES",
  "weakMap",
);

class CoreAnswers implements Answers {
  readonly identity: IdentityView;
  readonly work: WorkLedger;
  readonly outcome: CoreOutcome;
  readonly diagnostics: readonly CoreDiagnostic[];
  readonly checks: readonly Obligation[];
  readonly graph: FlowGraph;
  readonly ownsAny: boolean;
  readonly speculative: boolean;
  readonly dominators: Dominators;
  #corridors: CorridorScratch | undefined;
  readonly #end: AnalysisEnd;
  readonly deferred: {
    readonly parameters: readonly PlaceId[];
    readonly results: readonly PlaceId[];
  };
  readonly initializers: ReadonlyMap<string, SourceSite>;
  readonly epoch: number;
  readonly unprovedOutsideStores: readonly {
    readonly site: SourceSite;
    readonly because: string;
  }[];
  readonly cycleStores: readonly SourceSite[];
  readonly fallbackRefusals: readonly { readonly site: SourceSite; readonly what: string }[];
  readonly contracts: readonly CapturedContract[];
  /** The root program the pass analysed. */
  readonly #program: CoreProgram;
  readonly #pass: CorePass;
  readonly #consumers: Consumers;
  readonly #obligations = new Map<string, Obligation[]>();
  #stores: Map<FlowNode, Definition> | null = null;
  /** For the table, which itself finds where a selecting store lands: the pass's own index has the analysis's targets. */
  #plainDefinitions: DefinitionIndex | null = null;
  /**
   * The first transfer definition, or dead call's argument, of each `how` at each site, built on the first
   * `transferPlace`.
   */
  #transfers: Map<string, Map<string, Definition>> | null = null;
  #wholeFacts: Map<PlaceId, { readonly last: number; readonly argumentsOnly: boolean }> | null =
    null;
  #known: ((expression: Expression) => KnownValue | undefined) | null = null;
  readonly #reserved: Reservations;
  readonly reservesCells: boolean;

  public constructor(
    program: CoreProgram,
    pass: CorePass,
    consumers: Consumers,
    written: readonly WrittenTypeError[],
    exhausted: BudgetLimit | null,
    stoppedIn: StopPhase | null = null,
    speculative = false,
    reserved: Reservations = NO_RESERVATIONS,
  ) {
    this.#program = program;
    this.#pass = pass;
    this.#reserved = reserved;
    this.reservesCells = reserved.stores.size > 0;
    this.speculative = speculative;
    this.ownsAny = pass.program !== program;
    this.#consumers = consumers;
    this.epoch = epochOf(pass);
    this.unprovedOutsideStores = [...consumers.admission.unprovedOutside.values()]
      .map(({ site, census }) => ({ site, because: [...census].sort().join("; ") }))
      .sort(
        (a, b) =>
          a.site.file - b.site.file || a.site.start - b.site.start || a.site.end - b.site.end,
      );
    this.cycleStores = [...consumers.admission.cycleStores.values()].sort(
      (a, b) => a.file - b.file || a.start - b.start || a.end - b.end,
    );
    this.fallbackRefusals = [...consumers.fallbackRefusals.values()].sort(
      (a, b) => a.site.file - b.site.file || a.site.start - b.site.start || a.site.end - b.site.end,
    );
    this.contracts = consumers.captured;
    this.identity = program.identity;
    this.work = program.work;
    this.graph = program.flow;
    this.dominators = program.dom;
    this.initializers = initializersOf(program);
    // published in source order of their sites, at one site the written types' errors first, then each consumer's in
    // the order they run (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-86)
    const ranked = (
      item: CoreDiagnostic,
    ): { readonly item: CoreDiagnostic; readonly rule: number } => ({
      item,
      rule: consumers.rules.get(item) ?? 0,
    });
    this.diagnostics = withBesides(bySite([...written, ...consumers.diagnostics].map(ranked)));
    this.outcome = outcomeOf(this.diagnostics);
    const owned: Obligation[] = [];
    for (const diagnostic of this.diagnostics)
      if (diagnostic.class === "warning-runtime-check") {
        owned.push(diagnostic.obligation);
        const at = siteKey(diagnostic.obligation.site);
        const list = this.#obligations.get(at);
        if (list === undefined) this.#obligations.set(at, [diagnostic.obligation]);
        else list.push(diagnostic.obligation);
      }
    const others: { readonly item: Obligation; readonly rule: number }[] = [];
    for (const list of consumers.admission.boundaries.values())
      for (const item of list) others.push({ item, rule: 0 });
    for (const item of consumers.admission.readChecks) others.push({ item, rule: 1 });
    this.checks = checksBySite(owned, bySite(others));
    const deferredParameters: PlaceId[] = [];
    const deferredResults: PlaceId[] = [];
    for (const fn of program.functions) {
      for (const parameter of pass.summaries.deferredParameters(fn))
        deferredParameters.push(parameter);
      if (pass.summaries.deferredResult(fn)) deferredResults.push(fn.result);
    }
    this.deferred = { parameters: deferredParameters, results: deferredResults };
    // (the facts the fixes' code forms read, once the analysis ran to its end, counted apart from the allowance, so the
    // walk's charges stay the analysis's own)
    this.diagnostics = program.work.apart(() =>
      this.diagnostics.map((diagnostic) => consumers.withFacts(diagnostic)),
    );
    this.#end = {
      allowance: program.work.allowance,
      exhausted,
      stoppedIn,
      settled: exhausted === null || consumers.settled,
      demands: consumers.reads,
      decisions: consumers.decisions,
      finished: pass.solver.demandWork(),
      facts: factsOf(pass.contract.facts),
    };
  }

  public get budget(): BudgetAnswer {
    const { work } = this;
    return {
      ...this.#end,
      total: work.total,
      counts: work.counts(),
      finishing: work.finishing,
      apart: work.apartCounts(),
    };
  }

  /**
   * A value's items at a node and a path, for every question, direct or composed. Every list passes the one rule where
   * it is composed (`inItsOrder`) and once more here, where it is published: idempotent on items that carry
   * their spelling, so no source publishes out of the rule even where its producer missed it.
   */
  #items(value: PlaceId, node: FlowNode | null, path: readonly string[]): readonly Item[] {
    return inItsOrder(this.#pass.solver.run(this.#pass.values.valueItems(value, node, path)));
  }

  /**
   * The place a read reads: its binding's root and path, a step per projection; `null` for a projection of a literal, a
   * call or an operation, which is no place.
   */
  #readPlace(value: PlaceId): { readonly root: PlaceId; readonly path: readonly string[] } | null {
    const { program } = this.#pass;
    let base = value;
    for (
      let projection = program.projOf.get(base);
      projection !== undefined;
      projection = program.projOf.get(base)
    )
      base = projection.owner;
    return program.occurrenceOf.has(base)
      ? program.targetRoot(program.occurrenceOf.get(value) ?? value)
      : null;
  }

  /** The value place of an expression node, the place a statement stores into, or `null`. */
  #valueOf(node: FlowNode): PlaceId | null {
    if (node.span === null) return null;
    return placeAt(this.#pass.program, node.file, node.span) ?? null;
  }

  public keptName(base: string): string {
    const program = this.#program;
    let names = KEPT_NAMES().get(program);
    if (names === undefined)
      KEPT_NAMES().set(program, (names = Retained.map("answers.KEPT_NAMES[]")));
    let name = names.get(base);
    if (name === undefined) {
      const { work } = program;
      const spender = work.spender;
      work.spender = 0;
      try {
        name = work.shared(() =>
          keptVariableName(
            program.files.map((file) => file.program),
            [...program.globals, ...program.builtins],
            base,
            work,
          ),
        );
      } finally {
        work.spender = spender;
      }
      names.set(base, name);
    }
    return name;
  }

  public messageWork(units: number): void {
    const { work } = this.#pass.program;
    const spender = work.spender;
    work.spender = 0;
    try {
      work.shared(() => work.charge("indexSteps", units));
    } finally {
      work.spender = spender;
    }
  }

  public accessStep(access: PropertyAccessExpression): ResolvedStep {
    return this.#pass.program.accessStep(access);
  }

  public asksToggleDict(site: SourceSite): boolean {
    const { opOf, placeBySite } = this.#pass.program;
    const value = placeBySite.get(siteKey(site));
    const ask = value === undefined ? undefined : opOf.get(value);
    return ask?.kind === "operation" && ask.evidence?.kind === "toggleDict";
  }

  public at(node: FlowNode): OccurrenceAnswer | null {
    const { values } = this.#pass;
    if (node.span === null) return null;
    const obligations =
      this.#obligations.get(
        siteKey({ file: node.file, start: node.span.start.offset, end: node.span.end.offset }),
      ) ?? [];
    const value = this.#valueOf(node);
    if (value === null) {
      // a statement that stores: the place it stores into, with the stored value's items
      const d = this.#storeAt(node);
      return d === null
        ? null
        : {
            items: d.value === undefined ? [] : this.#items(d.value, node, []),
            route: "value",
            place: { id: d.place, path: d.path },
            obligations,
          };
    }
    const items = this.#items(value, node, []);
    // a read of a binding or of a path below one; a projection of a literal, a call or an operation is no place
    const target = this.#readPlace(value);
    const route: Route =
      target === null
        ? "value"
        : this.#consumers.quiet.has(value)
          ? "quiet"
          : values.valueRoute(value, node, []);
    return {
      items,
      route,
      place: target === null ? null : { id: target.root, path: target.path },
      obligations,
    };
  }

  public isHost(id: PlaceId): boolean {
    return this.#pass.program.isHost(id);
  }

  public wholeDefinitions(id: PlaceId): readonly Definition[] {
    return this.#pass.definitions.byKey.get(keyOf(id, [])) ?? [];
  }

  public exactDefinition(node: FlowNode): Definition | null {
    const value = this.#valueOf(node);
    const binding = value === null ? undefined : this.#pass.program.occurrenceOf.get(value);
    if (binding === undefined) return null;
    const answer = this.#pass.exact.exactPath(keyOf(binding, []), node);
    return "def" in answer && answer.rest.length === 0 ? answer.def : null;
  }

  public guardedRead(value: PlaceId): boolean {
    return this.#pass.guards.guardedRead(value);
  }

  public applied(node: FlowNode): boolean {
    const value = this.#valueOf(node);
    const environments = this.#pass.environments;
    return value !== null && environments.on && environments.appliedAt(value);
  }

  public bindingAt(node: FlowNode): PlaceId | null {
    const value = this.#valueOf(node);
    return value === null ? null : (this.#pass.program.occurrenceOf.get(value) ?? null);
  }

  public nullAtOperand(
    node: FlowNode,
    item: Item,
    domain: readonly ItemTag[],
    fits: readonly Item[],
  ): CoreDiagnostic | null {
    const site = this.#ownSite(node);
    if (site === null) return null;
    const own = this.at(node)?.items ?? [];
    // (a read of outside data holds its written type's `null` as part of its unknown, ADR 0021 rule 1.7)
    const arriving =
      own.find(({ tag }) => tag === "null") ??
      own.find(({ tag, reasons }) => tag === "unknown" && (reasons & REASON.external) !== 0);
    return this.#consumers.withFacts(
      nullAtOperand(this.#consumers, site, item, arriving, domain, fits),
    );
  }

  public warnedNull(
    node: FlowNode,
    item: Item,
    domain: readonly ItemTag[],
    warned: NullWarned,
  ): CoreDiagnostic | null {
    const site = this.#ownSite(node);
    return site === null ? null : warnedNull(this.#consumers, site, item, domain, warned);
  }

  /** The site of a node's own value, `null` for no value's node. */
  #ownSite(node: FlowNode): SourceSite | null {
    const value = this.#valueOf(node);
    return value === null ? null : (this.#pass.program.ownPlaces[value]?.site ?? null);
  }

  public oneEnvironment(node: FlowNode): number | null {
    const callable = this.#pass.program.callableAt(node);
    if (callable?.kind !== "function") return null;
    const fn = this.#pass.environments.functionOf(callable);
    if (fn === undefined || !this.#pass.summaries.singleSite(fn)) return null;
    const reached = this.#pass.environments.reached(fn);
    return reached?.length === 1 ? fn! : null;
  }

  public typeTestAt(
    binding: PlaceId,
    node: FlowNode,
  ): { readonly kinds: readonly ItemTag[]; readonly node: FlowNode } | null {
    const test = this.#pass.guards.narrowing.nearestOf({ root: binding, steps: [] }, node);
    return test?.form.kind === "is" ? { kinds: test.form.kinds, node: test.node } : null;
  }

  public wholeDefinitionFacts(id: PlaceId): {
    readonly last: number;
    readonly argumentsOnly: boolean;
  } {
    this.#wholeFacts ??= new Map();
    let facts = this.#wholeFacts.get(id);
    if (facts === undefined) {
      let last = -1;
      let argumentsOnly = true;
      for (const d of this.wholeDefinitions(id)) {
        last = Math.max(last, this.#pass.program.position(d.node));
        if (d.how !== "argument") argumentsOnly = false;
      }
      this.#wholeFacts.set(id, (facts = { last, argumentsOnly }));
    }
    return facts;
  }

  public writtenUnionAt(node: FlowNode): readonly Item[] | null {
    const value = this.#valueOf(node);
    if (value === null || this.#pass.guards.guardedRead(value)) return null;
    // (its items first: the side answer is recorded as they are answered)
    this.#items(value, node, []);
    return this.#pass.values.writtenUnionAt(value, node);
  }

  public program(): CoreProgram {
    return this.#program;
  }

  /** The store a statement makes, by its node: its own store definition there (`statementStores`). */
  public storedPlace(
    node: FlowNode,
  ): { readonly id: PlaceId; readonly path: readonly string[] } | null {
    const d = this.#storeAt(node);
    return d === null ? null : { id: d.place, path: d.path };
  }

  public storedDestination(
    node: FlowNode,
  ): { readonly id: PlaceId; readonly path: readonly string[] } | null {
    const d = this.#storeAt(node);
    return d === null ? null : { id: d.place, path: destinationOf(d) };
  }

  public storedIntoNothing(into: PlaceId): boolean {
    return this.#pass.definitions.storeTargets.get(into) === null;
  }

  public handleStore(node: FlowNode): HandleStoreSubject | null {
    return this.#consumers.handleStores.get(node) ?? null;
  }

  public handleKind(node: FlowNode): HandleKind | null {
    return this.#consumers.handleKinds.get(node) ?? null;
  }

  public transferPlace(
    site: SourceSite,
    how: string,
  ): { readonly id: PlaceId; readonly path: readonly string[]; readonly index?: number } | null {
    if (this.#transfers === null) {
      const transfers = new Map<string, Map<string, Definition>>();
      const add = (how: string, d: Definition): void => {
        const byHow = transfers.get(how) ?? new Map<string, Definition>();
        transfers.set(how, byHow);
        if (!byHow.has(siteKey(d.site))) byHow.set(siteKey(d.site), d);
      };
      const { transferDefs, deadArguments } = this.#pass.definitions;
      for (const d of transferDefs) add(d.how, d);
      for (const dead of deadArguments.values()) for (const d of dead) add("dead argument", d);
      this.#transfers = transfers;
    }
    const d = this.#transfers.get(how)?.get(siteKey(site));
    if (d === undefined) return null;
    const kind = this.#pass.program.place(d.place).kind;
    return {
      id: d.place,
      path: d.path,
      ...(kind.kind === "parameter" ? { index: kind.index } : {}),
    };
  }

  #storeAt(node: FlowNode): Definition | null {
    const { definitions, lists } = this.#pass;
    this.#stores ??= statementStores(definitions.storeDefs, (d) => lists.kept(d));
    return this.#stores.get(node) ?? null;
  }

  public place(id: PlaceId, path: readonly string[] = []): PlaceAnswer {
    const { program, contract, definitions, lists } = this.#pass;
    const key: Key = keyOf(id, path);
    const written = writtenOf(program.place(id).kind);
    const term = written === null ? null : termAt(written, path);
    const kinds = this.#pass.solver.run(contract.contractOf(key));
    const elements = kinds.some((item) => COLLECTION_TAGS.has(item.tag))
      ? this.#pass.solver.run(contract.contractOf(keyOf(id, joinSteps(path, ["element"]))))
      : [];
    let defined: PlaceAnswer["definitions"] | null = null;
    return {
      admitted: this.#admitted(id, path, term),
      // (published in their one order once more, as `#items` publishes)
      contract: {
        kinds: inItsOrder(withoutEmpty(kinds)),
        elements: inItsOrder(withoutEmpty(elements)),
        emptiness: elements.some((item) => item.tag === "empty") ? "open" : "held",
      },
      // (the key in its identity, as admission holds its boundaries)
      ingresses: this.#consumers.admission.boundaries.get(contract.canonicalKey(key)) ?? [],
      // the exact service's list, not the raw stores, made where it is read: a key's events walk its
      // prefixes, and most askers want the place's types alone (the slice's facts ask one per expression)
      get definitions() {
        return (defined ??= {
          list: lists.definitionsOf(key).list,
          owner: definitions.declaringCallable(id),
          ownedAway: definitions.ownedAway(key),
          events: lists.ownEvents(key),
        });
      },
    };
  }

  public returnsMustAgree(fn: FunctionId): boolean {
    return this.#pass.summaries.returnsMustAgree(fn);
  }

  public admittedType(id: PlaceId, path: readonly string[] = []): AdmittedType {
    const written = writtenOf(this.#pass.program.place(id).kind);
    return this.#admitted(id, path, written === null ? null : termAt(written, path));
  }

  public requirement(id: PlaceId, path: readonly string[]): TypeTerm | null {
    return this.#consumers.requirements.get(keyOf(id, path)) ?? null;
  }

  public waiverAt(site: SourceSite): Waiver | undefined {
    return this.#consumers.waivers.get(siteKey(site));
  }

  public reservedChecks(): readonly ReservedCheck[] {
    return this.#pass.receivingDomain.reservedChecks;
  }

  #admitted(id: PlaceId, path: readonly string[], term: TypeTerm | null): AdmittedType {
    return admittedLevel(this.#consumers.admission, id, path, term);
  }

  public project(
    node: FlowNode,
    step: "element" | "entry" | { readonly property: string },
  ): readonly Item[] {
    const value = this.#valueOf(node);
    if (value === null) return [];
    // a dict's entries are its element path (the collector's step names)
    const path = typeof step === "string" ? "element" : propertyStep(step.property);
    return this.#items(value, node, [path]);
  }

  public properties(node: FlowNode): ReadonlyMap<string, readonly Item[]> {
    const value = this.#valueOf(node);
    const out = new Map<string, readonly Item[]>();
    if (value === null) return out;
    for (const name of [...this.#propertyNames({ value, path: [] })].sort())
      out.set(name, this.#items(value, node, [propertyStep(name)]));
    return out;
  }

  public placeProperties(id: PlaceId, path: readonly string[] = []): ReadonlySet<string> {
    // (the key in its identity, as the property search names its tasks; the capture's search, where it made
    // one in this pass, is the answer)
    const key = this.#pass.contract.keyAt(id, path);
    return this.#consumers.propertySets.get(key) ?? this.#propertyNames({ key });
  }

  public targetName(node: FlowNode): string | null {
    // (the label the consumer that published the obligation made for the value, its walk's memos answering again: its
    // recipe's text, rendered and charged where it is asked, as a consumer's showing is)
    const value = this.#valueOf(node);
    return value === null ? null : labelText(this.#pass.contract, keyLabel(this.#consumers, value));
  }

  /** The first clear definition at each call site (`cleared`). */
  #clears: Map<string, Definition> | null = null;

  public cleared(site: SourceSite): readonly Item[] | null {
    if (this.#clears === null) {
      const { storeDefs } = this.#pass.definitions;
      if (storeDefs.length > 0) this.messageWork(storeDefs.length);
      this.#clears = new Map();
      for (const d of storeDefs)
        if (d.kind === "clear" && !this.#clears.has(siteKey(d.site)))
          this.#clears.set(siteKey(d.site), d);
    }
    const d = this.#clears.get(siteKey(site));
    return d === undefined ? null : this.#pass.solver.run(this.#pass.exact.defVal(d, []));
  }

  public valueContract(node: FlowNode, path: readonly string[]): readonly Item[] {
    const value = this.#valueOf(node);
    if (value === null) return [];
    const contract = this.#pass.contract;
    return this.#pass.solver.run(
      path.length === 0 ? contract.contractOfValue(value) : contract.contractOfValueAt(value, path),
    );
  }

  public placeAt(node: FlowNode): PlaceId | null {
    return this.#valueOf(node);
  }

  public arrivals(): Pick<Arrivals, "callsOf" | "writersOf"> {
    return arrivalsOf(this.#program);
  }

  public storageKeys(): StorageKeyIndex {
    return analysedKeyIndex(this.graph);
  }

  public fieldDecision(read: FieldRead, written: FormFieldSyntax | null): FieldDecision {
    const step = fieldDecision(read, written).next();
    if (step.done !== true)
      throw new Error("a form's decision waited on a demand after the analysis");
    return step.value;
  }

  public joinedDecision(decisions: readonly FieldDecision[]): FieldDecision {
    return joinedDecision(decisions);
  }

  public provedAllowed(node: FlowNode): Allowed | null {
    const read = this.#provedRead(node);
    return read === null ? null : this.#pass.solver.run(provedAllowed(this.#pass, read, []));
  }

  public ofAnyCall(
    node: FlowNode,
    items: readonly Item[],
    tested?: TypeAnnotation,
  ): Allowed | null {
    const program = this.#program;
    const value = this.#valueOf(node);
    if (value === null) return null;
    const definitions = (this.#plainDefinitions ??= new DefinitionIndex(program));
    const passed = momentsOfAnyCall(program, definitions).kindsNow(value, tested);
    // (the tests that hold here are the function's own, also those of an element, which the table does not follow)
    const any = passed === null ? 0 : passed & (this.provedAllowed(node) ?? EVERY);
    if (any === 0) return null;
    const now = items.reduce((kinds, { tag }) => kinds | tagBits(tag), 0);
    if (now === 0 || now === EVERY) return any;
    const more = any & ~(momentsOf(program, definitions).kindsNow(value) ?? 0);
    return more === 0 ? null : now | more;
  }

  public testedKinds(node: FlowNode, path: readonly string[]): Allowed | null {
    const read = this.#provedRead(node);
    return read === null ? null : this.#pass.solver.run(testedKinds(this.#pass, read, path));
  }

  #provedRead(node: FlowNode): NamingNode | null {
    const value = this.#valueOf(node);
    return value === null ? null : this.#pass.values.provedRead(value);
  }

  public exactStore(node: FlowNode): FlowNode | null {
    const { program, guards, solver } = this.#pass;
    const whole = this.#wholeRead(node);
    if (whole === null) return null;
    const store = solver.run(
      guards.narrowings(this.#pass).events.reachingStore(whole.path, whole.read),
    );
    const site =
      store === null || store.word !== null || store.def.value === undefined
        ? null
        : (program.ownPlaces[store.def.value]?.site ?? null);
    return site === null ? null : program.exprAt(site);
  }

  public heldLiteral(node: FlowNode): string | null {
    const { guards, solver } = this.#pass;
    const whole = this.#wholeRead(node);
    return whole === null
      ? null
      : solver.run(guards.narrowings(this.#pass).transport.heldAt(whole.path.root, whole.read));
  }

  /** The read of a whole binding at `node`, with its path of no steps, or `null` for any other value. */
  #wholeRead(node: FlowNode): { readonly read: FlowNode; readonly path: StablePath } | null {
    const { program, guards } = this.#pass;
    const value = this.#valueOf(node);
    if (value === null || !program.occurrenceOf.has(value) || program.projOf.has(value))
      return null;
    const read = program.occNode.get(value) ?? null;
    const name = program.nameNode(value);
    const path = name === null ? null : guards.narrowing.pathAt(name, []);
    return read === null || path === null || path.steps.length > 0 ? null : { read, path };
  }

  public routeBrings(node: FlowNode, tag: ItemTag): boolean {
    const value = this.#valueOf(node);
    return (
      value !== null &&
      this.#pass.solver.run(
        this.#pass.guards.narrowings(this.#pass).routes.required(value, tag),
      ) !== null
    );
  }

  public between(from: FlowNode, to: FlowNode): Corridor | null {
    if (!this.dominators.dominates(from, to)) return null;
    this.#corridors ??= corridorScratch(this.work);
    return liveCorridor(this.#program, this.work, this.#corridors, from, to);
  }

  public literalCell(node: FlowNode, path: readonly string[]): CellAnswer {
    const value = this.#valueOf(node);
    if (value === null || path.length === 0) return { kind: "stopped" };
    this.messageWork(path.length);
    const answer = drive(
      this.#consumers.admission,
      cellOfLiteral(this.#consumers.admission, value, node, path[0]!, path.slice(1)),
    );
    if (this.#reserved.cells.size === 0 || (answer.kind !== "fit" && answer.kind !== "none"))
      return answer;
    const reserved = this.#reserved.cells.get(keyOf(value, path));
    return reserved === undefined ? answer : { ...answer, reserved };
  }

  public valueAt(node: FlowNode, path: readonly string[]): ValueAnswer {
    const value = this.#valueOf(node);
    if (value === null) return { items: [], properties: new Set() };
    const items = this.#items(value, node, path);
    // only an object has properties to find
    return {
      items,
      properties: items.some((item) => item.tag === "object")
        ? this.#propertyNames({ value, path })
        : new Set(),
    };
  }

  public presence(
    node: FlowNode,
    path: readonly string[],
    step: string,
  ): "absent" | "present" | "unresolved" {
    const value = this.#valueOf(node);
    if (value === null) return "unresolved";
    const { contract, solver } = this.#pass;
    return solver.run(presenceOf(contract, value, node.id, path, step));
  }

  #propertyNames(start: PropertyNamesTask): ReadonlySet<string> {
    // (a key whose decision stopped names nothing, as every read of it holds nothing but `unknown`)
    const { contract } = this.#pass;
    if (contract.anyStopped) {
      const read = "value" in start ? this.#readPlace(start.value) : null;
      if (
        "value" in start
          ? read !== null && contract.stopped(read.root, joinSteps(read.path, start.path))
          : "key" in start && contract.keyStopped(start.key)
      )
        return new Set();
    }
    return propertyNames(this.#pass, (work) => this.#pass.solver.run(work), start);
  }

  public view(node: FlowNode): CoreView {
    const value = this.#valueOf(node);
    const items = value === null ? [] : withoutEmpty(this.#items(value, node, []));
    const alternatives = items
      .map((item) => closedType(item.tag))
      .filter((type): type is StaticType => type !== null);
    const unknown = items.find((item) => item.tag === "unknown");
    return {
      alternatives: alternatives.length > 0 ? alternatives : null,
      dynamic: unknown === undefined ? null : dynamicWhy(unknown.reasons),
      known: node.expression === undefined ? undefined : this.#known?.(node.expression),
      certain: items.length > 0 && items.every((item) => item.cert === "def"),
    };
  }

  public shareKnown(known: (expression: Expression) => KnownValue | undefined): void {
    this.#known = known;
  }
}
