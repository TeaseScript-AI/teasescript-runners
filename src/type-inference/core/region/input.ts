import type { Expression, PropertyAccessExpression } from "../../../ast.js";
import type { Constraint, FunctionSignature, Place, PlaceId, SourceSite } from "../../graph.js";
import type { WorkLedger } from "../budget.js";
import type { Dominators } from "../flow-graph/dominators.js";
import type { IdentityView } from "../identity-view.js";
import type {
  Callable,
  FlowGraph,
  FlowNode,
  NamingNode,
  FunctionRegion,
  HandlerRegion,
} from "../flow-graph/model.js";
import type { CallSite } from "../invocations/call-site.js";
import type { ItemScope, Writer } from "../items.js";
import type {
  CellOwner,
  Consumption,
  CoreConstraint,
  HasConstraint,
  Projection,
  ValueConstraint,
} from "../program.js";
import type { ResolvedStep } from "../projection-steps.js";

/** The flow graph a pass reads: the whole graph's, without the project's files. */
export type AnalysisFlow = Omit<FlowGraph, "files">;

/**
 * What the core's passes read of the program they analyse (#2768): the root's `CoreProgram` gives it for the whole
 * program. The members that take no coordinate are capabilities: `work` and `scope` the pass's ledger and item scope,
 * `leftSlice` its refusal path, `spenderOf` its spender, `globals` and `builtins` the request's names.
 */
export interface AnalysisInput {
  readonly flow: AnalysisFlow;
  readonly dom: Dominators;
  readonly work: WorkLedger;
  /** Whether to check parts of whole outside values and how to report one to the route (#6463). */
  readonly outsideParts: { readonly owed: boolean; readonly made: (store?: FlowNode) => void };
  /**
   * Whether a field a default gives as `null` or leaves out is a value not known yet where the base types it `null`
   * (`typedDefault`), how to report one to the route, and whether one was reported (#8305).
   */
  readonly nullParts: {
    readonly open: boolean;
    readonly met: () => void;
    readonly wasMet: () => boolean;
  };
  readonly scope: ItemScope;
  /** The view of the request the pass reads: each call of an identity function read as its argument (#2493). */
  readonly identity: IdentityView;
  /** Whether the script holds a type test (`CoreProgram.holdsTypeTest`). */
  readonly holdsTypeTest: boolean;
  /** Whether the read at `site` is a step on the tested path of `is` (`CoreProgram.onTestedPath`). */
  onTestedPath(site: SourceSite): boolean;
  /** The places the pass analyses, by id: the root's are every place of the program. */
  readonly ownPlaces: readonly Place[];
  readonly constraints: readonly CoreConstraint[];
  /** The functions the pass analyses, in declaration order. */
  readonly functions: readonly FunctionSignature[];
  readonly globals: ReadonlySet<string>;
  readonly builtins: ReadonlySet<string>;
  readonly leftSlice: ((site: SourceSite, what?: string) => never) | undefined;
  readonly occurrenceOf: ReadonlyMap<PlaceId, PlaceId>;
  readonly occNode: ReadonlyMap<PlaceId, FlowNode | null>;
  readonly projOf: ReadonlyMap<PlaceId, Projection>;
  readonly placeBySite: ReadonlyMap<string, PlaceId>;
  readonly hasOf: ReadonlyMap<PlaceId, readonly HasConstraint[]>;
  readonly opOf: ReadonlyMap<PlaceId, ValueConstraint>;
  readonly speakerPlaces: ReadonlySet<PlaceId>;
  readonly reachedFields: ReadonlyMap<string, readonly PlaceId[]>;
  readonly speakerValues: boolean;
  /** Each `add`'s and `addAll`'s store into its receiver's element, in the collector's order. */
  readonly addStores: readonly Extract<Constraint, { readonly kind: "store" }>[];
  readonly cellOwner: ReadonlyMap<PlaceId, CellOwner>;
  readonly callSites: ReadonlyMap<PlaceId, CallSite>;
  readonly resultPlaces: ReadonlySet<PlaceId>;
  readonly consumersOf: ReadonlyMap<PlaceId, readonly Consumption[]>;
  spenderOf(node: FlowNode): number;
  place(id: PlaceId): Place;
  functionOf(id: number): FunctionSignature;
  functionRegion(id: number): FunctionRegion | undefined;
  parameterPlace(fn: number, name: string): PlaceId | undefined;
  /**
   * Whether a function binds its parameters exactly: it has one live call site and no recursion. Charged a unit for
   * each of its call sites and one more.
   */
  singleBinding(fn: number): boolean;
  exprAt(site: SourceSite): NamingNode | null;
  syntaxAt(site: SourceSite): Expression | null;
  readAt(site: SourceSite): FlowNode | null;
  /**
   * The node to look up the path a read reads from, `null` or one without a path where the read has none of its own. A
   * reader takes the path or its text from no other: `occNode`, `readAt` and the graph's `usedAt` and `steppedAt` answer
   * when alone.
   */
  nameNode(read: PlaceId): NamingNode | null;
  effectNode(site: SourceSite): FlowNode | null;
  isHost(id: PlaceId): boolean;
  /**
   * Whether the receiver of `steps[length]` below `root`, at the key of the steps before it, owns a step named like a
   * built-in member (r4-581): a receiver of a read the pass was made with as its own (`OwnedInput`).
   */
  ownsAt(root: PlaceId, steps: readonly string[], length: number): boolean;
  /** A property access's step, by the projection its site makes (`CoreProgram.accessStep`). */
  accessStep(access: PropertyAccessExpression): ResolvedStep;
  targetRoot(
    id: PlaceId,
    store?: boolean,
    owns?: (root: PlaceId, steps: readonly string[], length: number) => boolean,
  ): { readonly root: PlaceId; readonly path: readonly string[] };
  fileSite(file: number): SourceSite;
  textAt(site: SourceSite): string;
  /** The project path of a file, by its index. */
  pathOf(file: number): string;
  writer(kind: string, site: SourceSite): Writer;
  reached(node: FlowNode): boolean;
  live(node: FlowNode): boolean;
  liveWay(before: FlowNode, node: FlowNode): boolean;
  position(node: FlowNode): number;
  positionEnd(node: FlowNode): number;
  handlerOf(node: FlowNode): HandlerRegion | null;
  callableAt(node: FlowNode): Callable | null;
  inBlockCode(node: FlowNode): boolean;
  blockReachable(node: FlowNode): boolean;
}
