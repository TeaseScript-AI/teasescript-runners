import type { Expression, FileTarget, Program, PropertyAccessExpression } from "../../ast.js";
import type { SourceSpan } from "../../source.js";
import type { TypeAnalysisFile, TypeAnalysisRequest } from "../backend.js";
import { collectGraph } from "../collector.js";
import { listMethod } from "../../list-methods.js";
import type {
  Constraint,
  ConstraintGraph,
  FunctionSignature,
  Place,
  PlaceId,
  SourceSite,
} from "../graph.js";
import { type Debit, ledgerFor, type WorkLedger } from "./budget.js";
import { CallSite } from "./invocations/call-site.js";
import { identityView, type IdentityView } from "./identity-view.js";
import { dominators, type Dominators } from "./flow-graph/dominators.js";
import {
  buildFlowGraph,
  type Callable,
  type FlowGraph,
  type FlowNode,
  type NamingNode,
  type FlowRegion,
  type FunctionRegion,
  type HandlerRegion,
} from "./flow-graph.js";
import { IngressGraph, type ItemScope, type Writer } from "./items.js";
import { baseStep, ownable, type ResolvedStep } from "./projection-steps.js";
import {
  internPrefixes,
  type Prefix,
  prefixPath,
  type ProjectionPrefixes,
} from "./projection-prefixes.js";
import { programSyntax } from "./program-syntax.js";
import type { AnalysisInput } from "./region/input.js";
import { Retained } from "./retained/retained.js";
import { SpeakerSets } from "./speaker-fields/speaker-set.js";

export { propertyName, propertyStep } from "./projection-steps.js";

/**
 * The input of the core's analysis: the request's files with both fields the core reads beside their programs. The
 * name pass's picks are the files each glob target may start; the source text names the operands an obligation checks
 * (`x` in `x / 4`).
 */
export interface CoreFile extends TypeAnalysisFile {
  readonly source: string;
  readonly picks: ReadonlyMap<FileTarget, readonly string[]>;
}

/** Regional requests and their probes answer no call in an environment (#2768). Only a retry carries prior work. */
export type CallMode =
  | { readonly kind: "environments" }
  | { readonly kind: "retryWithoutEnvironments"; readonly previousWork: number }
  | { readonly kind: "regional"; readonly debit: Debit };

/**
 * An analysis the route runs after another of the same program: whether it still makes the outside-part obligations
 * (#6463), whether it still leaves a default's `null` or absent field open (#8305), and the work before it, which it
 * counts apart in its own allowance: the sum of all dispatches, base screens and retries included, each unit once. No
 * third use may join before #2768 removes the second (`routeOutcome`'s row in `exceptions.tsv`).
 */
export interface LaterAnalysis {
  readonly outsideParts: boolean;
  readonly nullParts: boolean;
  readonly earlierWork: number;
}

export interface CoreAnalysisRequest extends TypeAnalysisRequest {
  readonly files: readonly CoreFile[];
  /**
   * The candidate route's alone (`backend.ts`): hears of the site where a settled pass's capture reached the slice's
   * depth (`captureContracts`), or where a rule of the analysis leaves the slice by its sentence (`what`), the program
   * established outside the slice there, and ends the analysis by throwing. Every other client passes none and gets
   * the whole analysis.
   */
  readonly leftSlice?: (site: SourceSite, what?: string) => never;
  /** Direct analyses start with environments, as the route does. */
  readonly callMode?: CallMode;
  readonly later?: LaterAnalysis;
  /** A region shares the enclosing attempt's decision and reports to the same root. */
  readonly outsideParts?: AnalysisInput["outsideParts"];
  /** The root attempt hears of a new obligation even when the analysis ends before returning answers. */
  readonly onOutsidePart?: (work: WorkLedger, store?: FlowNode) => void;
  /** The root hears of a default's field it left open; a region admits no `load` (`region/eligible.ts`). */
  readonly onNullPart?: () => void;
}

/**
 * A projection of an owner value into a place (`project`): its step as its resolver gives it, and its node; the node
 * whose expression names it is `nameNode`'s.
 */
export interface Projection {
  readonly owner: PlaceId;
  readonly step: ResolvedStep;
  readonly node: FlowNode | null;
}

/** A collector's projection constraint. */
type ProjectConstraint = Extract<Constraint, { readonly kind: "project" }>;

/** A projection constraint as the passes read it: without the collector's step, which only `projOf` resolves. */
export type ProjectView = Omit<ProjectConstraint, "step">;

/** A constraint as the passes read it (`ProjectView`). */
export type CoreConstraint = Exclude<Constraint, ProjectConstraint> | ProjectView;

/** A literal's own cell or property (`cell`, `property` places), by its owner. */
export interface CellOwner {
  readonly kind: "cell" | "property";
  readonly owner: PlaceId;
}

/** The constraints that compute a value: an operation, a `get`, a fallback, a call or a load. */
export type ValueConstraint = Extract<
  Constraint,
  { readonly kind: "operation" | "get" | "fallback" | "call" | "load" }
>;

/**
 * A join's operands in evaluation order (V30 §16): a list's `+` its two, a collection's `union` its receiver and
 * its argument; `null` for any other constraint. It reads the operation alone: a caller proves the operands' collection
 * kinds.
 */
export function joinOperands(c: ValueConstraint): readonly [PlaceId, PlaceId] | null {
  if (c.kind !== "operation") return null;
  const { family, name } = c.contract;
  if (family === "operator" && name === "+" && c.arguments.length === 2)
    return [c.arguments[0]!, c.arguments[1]!];
  if (
    family === "method" &&
    listMethod(name)?.elements === "both" &&
    c.receiver !== null &&
    c.arguments.length === 1
  )
    return [c.receiver, c.arguments[0]!];
  return null;
}

/**
 * What consumes a value place, as its constraint or use is registered: a store into `into`; an operand
 * (`index`) or the receiver of an operation; the receiver of a member or element access; an argument of a function, by
 * position or name; a function's returned value; a use of the flow graph (C2, C3, C12); or another constraint, whose
 * demand on the value a fix does not read (a save, a speaker's store). A side of `otherwise`, a `get`'s or a `load`'s
 * parts and an operation's named argument are part of its `result` (`part`), with a type of their own to fit.
 * A variable's or a parameter's place is consumed by each read of it, a function's result by each call (`read`, the
 * value read there).
 */
export type Consumption =
  | { readonly kind: "store"; readonly into: PlaceId }
  | {
      readonly kind: "operand";
      readonly operation: Extract<Constraint, { readonly kind: "operation" }>;
      readonly index: number;
    }
  | { readonly kind: "method"; readonly name: string; readonly site: SourceSite }
  | { readonly kind: "access"; readonly step: ProjectView }
  | {
      readonly kind: "argument";
      readonly fn: number;
      readonly parameter: number | string;
      /** The call's result value, its key in `callSites`. */
      readonly call: PlaceId;
    }
  | { readonly kind: "return"; readonly fn: number }
  | { readonly kind: "read"; readonly occurrence: PlaceId }
  | { readonly kind: "part"; readonly result: PlaceId }
  | {
      readonly kind: "use";
      readonly what: "index" | "count" | "condition" | "key";
      readonly span: SourceSite;
    }
  | { readonly kind: "other" };

export type HasConstraint = Extract<Constraint, { readonly kind: "has" }>;

/**
 * #4551: what the index needs to reserve literal cells (`reserveCells`), asked only where a witness for one stands
 * (guard P, design report 137938): a host binding nothing writes read once into a cell, or an initializer naming a host
 * global whose one read is so stored.
 */
export interface ReserveRequest {
  /** Whether the expression at `site` names a host global, parentheses aside. */
  namesHost(site: SourceSite): boolean;
  /**
   * The reserved stores, by constraint index, with their kinds; `keep` false where only `checkingP` asks, so that
   * nothing it decides reaches the answers.
   */
  run(keep: boolean): ReadonlyMap<number, ReservedRead>;
}

/**
 * What a reserved cell's value reads as: its literal's kind, or, for an outside value beside written numbers alone,
 * what a whole number written beside a fraction reads as, `integer` or `number` (ruling 138457).
 */
export type ReservedRead = "integer" | "number" | "integer|number";

/** Test-only: the reservations guard P left out, where an index asks without a witness (`checkingP`), else `null`. */
let leftOut: number[] | null = null;

/**
 * Test-only: runs `callback` with every index made inside it that has a reservation request (`mayReserve`) also asking
 * for reservations where guard P finds no witness, without keeping them, and gives the count of reserved stores in each
 * such ask: the clause no reader can see, that P leaves out nothing the checker reserves (design report 137938), holds
 * where every count is 0.
 */
export function checkingP<T>(callback: () => T): {
  readonly result: T;
  readonly leftOut: number[];
} {
  if (leftOut !== null) throw new Error("Guard P is already checked.");
  const found: number[] = [];
  leftOut = found;
  try {
    return { result: callback(), leftOut: found };
  } finally {
    leftOut = null;
  }
}

/**
 * What a projection's step does, closed so that each dispatch on it decides every kind: a loop's visit, a length (F14),
 * a selection of an element (F12), an element by index or entry, and a property's read, whose name is data.
 */
export type ProjectionKind = "iteration" | "length" | "selection" | "element" | "property";

/** The kind of a projection's step (`ResolvedStep.op`): a dict's list and a declared member are property reads here. */
export function projectionKind(step: ResolvedStep): ProjectionKind {
  switch (step.op) {
    case "index":
    case "entry":
    case "element":
      return "element";
    case "iteration":
    case "length":
    case "selection":
    case "property":
      return step.op;
    case "values":
    case "keys":
    case "declared":
      return "property";
    default:
      return step.op satisfies never;
  }
}

/** The key of a source site: its file and its span's offsets. */
export function siteKey(site: SourceSite): string {
  return `${site.file}:${site.start}:${site.end}`;
}

/** The place `placeBySite` holds at `span` in file `file`. */
export function placeAt(
  program: { readonly placeBySite: ReadonlyMap<string, PlaceId> },
  file: number,
  span: SourceSpan,
): PlaceId | undefined {
  return program.placeBySite.get(siteKey({ file, start: span.start.offset, end: span.end.offset }));
}

/**
 * The parsed nodes of the programs, every node with a kind, so formatting and comments do not count; the
 * deepest nesting of their blocks: a function's body, a block's, a branch's or a loop's body and an `else if`, each
 * one level; and the outermost blocks nested past the nesting limit, for which the analysis is refused (#2801). Each
 * program's by its one walk (`programSyntax`).
 */
function measureSyntax(programs: readonly Program[]): {
  readonly nodes: number;
  readonly nesting: number;
  readonly deep: readonly SourceSite[];
  readonly named: ReadonlySet<string>;
  readonly typeTest: boolean;
  readonly tested: ReadonlySet<string>;
} {
  let nodes = 0;
  let nesting = 0;
  let typeTest = false;
  const deep: SourceSite[] = [];
  const named = new Set<string>();
  const tested = new Set<string>();
  programs.forEach((program, file) => {
    const syntax = programSyntax(program);
    nodes += syntax.nodes;
    typeTest ||= syntax.typeTest;
    nesting = Math.max(nesting, syntax.nesting);
    for (const { start, end } of syntax.deep) deep.push({ file, start, end });
    for (const { start, end } of syntax.named) named.add(siteKey({ file, start, end }));
    for (const { start, end } of syntax.tested) tested.add(siteKey({ file, start, end }));
  });
  return { nodes, nesting, deep, named, typeTest, tested };
}

/** Every property access of the programs, with its file, by one walk of their parsed nodes. */
function propertyAccesses(
  programs: readonly Program[],
): { readonly file: number; readonly access: PropertyAccessExpression }[] {
  const found: { readonly file: number; readonly access: PropertyAccessExpression }[] = [];
  const pending: { readonly value: unknown; readonly file: number }[] = programs.map(
    (value, file) => ({ value, file }),
  );
  while (pending.length > 0) {
    const { value, file } = pending.pop()!;
    if (value === null || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const entry of value) pending.push({ value: entry, file });
      continue;
    }
    // EVIDENCE: invariant: a non-array object of the parsed program, read by key.
    const fields = value as Readonly<Record<string, unknown>>;
    if (fields["kind"] === "propertyAccessExpression") {
      // EVIDENCE: invariant: a parsed node of the kind `propertyAccessExpression` is a property access.
      const access = value as PropertyAccessExpression;
      found.push({ file, access });
    }
    for (const key of Object.keys(fields))
      if (key !== "span" && key !== "site") pending.push({ value: fields[key], file });
  }
  return found;
}

/**
 * The index of one analysis's input, built once. The collector's `PlaceId` and a path are a key's identity; a place's
 * label is only how it is shown.
 */
export class CoreProgram implements AnalysisInput {
  readonly #graph: ConstraintGraph;
  readonly flow: FlowGraph;
  readonly dom: Dominators;
  readonly work: WorkLedger;
  readonly scope: ItemScope;
  /** Every place; `#reserve` sets it once more before the index ends, with each reserved cell's checked value. */
  places: readonly Place[];
  /** Every constraint; `#reserve` sets it once more before the index ends, with each reserved cell's store. */
  constraints: readonly CoreConstraint[];
  readonly syntaxNodes: number;
  /** The analysis's view of the request: each call of an identity function read as its argument (#2493). */
  readonly identity: IdentityView;
  /** The view's files and host values. */
  readonly files: readonly CoreFile[];
  readonly globals: ReadonlySet<string>;
  /** The request's built-in names: none a fix may declare (`Answers.keptName`). */
  readonly builtins: ReadonlySet<string>;
  /** The request's `leftSlice`, the candidate route's alone. */
  readonly leftSlice: ((site: SourceSite, what?: string) => never) | undefined;
  /** The deepest nesting of the programs' blocks. */
  readonly nesting: number;
  /** Whether calls are answered in their callee's environment (`invocations/environments.ts`). */
  readonly environments: boolean;
  /** A region's request (`CallMode` `regional`): the compiler's own program around a function, not the creator's. */
  readonly regional: boolean;
  readonly outsideParts: AnalysisInput["outsideParts"];
  readonly nullParts: AnalysisInput["nullParts"];
  /** The outermost blocks nested past the nesting limit, by file and start: the analysis is refused for them. */
  readonly deep: readonly SourceSite[];
  /**
   * The asks of the source that name a selection field (`namesSelectionField`), by their sites' keys (`siteKey`): a
   * view's node keeps its source node's span.
   */
  readonly namedForms: ReadonlySet<string>;
  /**
   * Whether some file holds a type test (`programSyntax`): each may keep a handle out, and which reads and stores it
   * covers is not known (#4479). A function answered per call is a program of its own, which sees no test outside it;
   * no property access gets there (`region/eligible.ts`).
   */
  readonly holdsTypeTest: boolean;
  /** The steps on the tested paths of `is` (`testedPathSteps`), by their sites' keys. */
  readonly #tested: ReadonlySet<string>;

  /** A read's occurrence place, by the binding it reads. */
  readonly occurrenceOf = new Map<PlaceId, PlaceId>();
  /** A read's node: where the occurrence takes its value. */
  readonly occNode = new Map<PlaceId, FlowNode | null>();
  readonly projOf = new Map<PlaceId, Projection>();
  /** The place of an element step's index or key, by the place of the step (`projOf`). */
  readonly indexOf = new Map<PlaceId, PlaceId>();
  /** The interned prefixes of the projections (`ProjectionPrefixes`), a read's target's path among them. */
  readonly #prefixes: { readonly records: Prefix[]; readonly byPlace: Map<PlaceId, number> } = {
    records: [],
    byPlace: new Map(),
  };
  /** `#prefixes`, read-only once interned. */
  readonly prefixes: ProjectionPrefixes = this.#prefixes;
  /** The projections whose step a receiver may own (`ownable`), in constraint order (`certifiedTable`). */
  readonly ownable: PlaceId[] = [];
  /** An expression's place by its span: its value, or the result of a property or element read. */
  readonly placeBySite = new Map<string, PlaceId>();
  readonly hasOf = new Map<PlaceId, HasConstraint[]>();
  readonly opOf = new Map<PlaceId, ValueConstraint>();
  readonly speakerPlaces = new Set<PlaceId>();
  /**
   * The fields each access whose speakers the analysis names reaches (`ReachedFields`), by the access's site; none where
   * no block declares the field, or one does and the analysis does not follow its value.
   */
  readonly reachedFields = new Map<string, readonly PlaceId[]>();
  /** Each `add`'s and `addAll`'s store into its receiver's element, the collector's call target, in the collector's order. */
  readonly addStores: Extract<Constraint, { readonly kind: "store" }>[] = [];
  readonly cellOwner = new Map<PlaceId, CellOwner>();
  /** Each call's site, by the call's result value (`invocations/`). */
  readonly callSites = new Map<PlaceId, CallSite>();
  /** The sites of every store into a variable, by its binding, a part's and a dead one's included (`assign`, `mutate`). */
  readonly writes = new Map<PlaceId, SourceSite[]>();
  /** Each parameter's default value, by the parameter (`store` how `parameter default`). */
  readonly parameterDefaults = new Map<PlaceId, PlaceId>();
  readonly resultPlaces = new Set<PlaceId>();
  /** What consumes each value place, one entry per consuming constraint or use: the place a fix lands in. */
  readonly consumersOf = new Map<PlaceId, Consumption[]>();
  readonly #functions = new Map<number, FunctionSignature>();
  readonly #functionRegions = new Map<number, FunctionRegion>();
  readonly #parameterPlaces = new Map<string, PlaceId>();
  /** Each property access's step (`accessStep`), by its parsed node. */
  readonly #accessSteps = new Map<PropertyAccessExpression, ResolvedStep>();
  /** Each property access's projection place, where it makes one, by its parsed node (`accessPlace`). */
  readonly #accessPlaces = new Map<PropertyAccessExpression, PlaceId>();
  readonly #sources: readonly string[];

  /**
   * The input's graphs, built uncharged; `index` charges them and indexes the rest, so a stop there keeps them. `from`:
   * the program whose graphs, ledger and scope it takes, with another constraint graph (`resolved`).
   */
  public constructor(
    readonly asked: CoreAnalysisRequest,
    readonly from?: { readonly program: CoreProgram; readonly graph: ConstraintGraph },
  ) {
    const base = from?.program;
    this.identity = base?.identity ?? identityView(asked);
    // (the allowance and the nesting are the source's, as its author wrote it)
    const syntax = measureSyntax(this.identity.source.files.map((file) => file.program));
    this.syntaxNodes = syntax.nodes;
    this.nesting = syntax.nesting;
    this.deep = [...syntax.deep].sort((a, b) => a.file - b.file || a.start - b.start);
    this.namedForms = syntax.named;
    this.holdsTypeTest = syntax.typeTest;
    this.#tested = syntax.tested;
    const callMode = asked.callMode ?? { kind: "environments" };
    this.environments = callMode.kind === "environments";
    this.regional = callMode.kind === "regional";
    this.work =
      base?.work ??
      ledgerFor(
        this.syntaxNodes,
        asked.options.typeAnalysisWorkLimit,
        callMode.kind === "regional" ? callMode.debit : null,
      );
    this.scope = base?.scope ?? {
      work: this.work,
      ingress: new IngressGraph(),
      speakers: new SpeakerSets(),
    };
    const request = this.identity.request;
    this.#sources = request.files.map((file) => file.source);
    this.files = request.files;
    this.globals = new Set(request.options.globals ?? []);
    this.builtins = new Set(request.options.builtins ?? []);
    this.leftSlice = request.leftSlice;
    const shared = asked.outsideParts;
    this.outsideParts =
      shared === undefined
        ? {
            owed: asked.later?.outsideParts ?? true,
            made: (store) => asked.onOutsidePart?.(this.work, store),
          }
        : // A region signals the attempt, but cannot claim a store in the original files.
          { owed: shared.owed, made: () => shared.made() };
    let nullPartMet = false;
    this.nullParts = {
      open: asked.later?.nullParts ?? true,
      met: () => {
        nullPartMet = true;
        asked.onNullPart?.();
      },
      wasMet: () => nullPartMet,
    };
    this.#graph = from?.graph ?? collectGraph(request);
    this.flow =
      base?.flow.withSpeakerPaths(this.#graph.speakerPaths ?? []) ??
      buildFlowGraph(request.files, this.#graph.switchReads, (node) =>
        this.identity.sourceOf(node),
      );
    this.dom = base?.dom ?? dominators(this.flow);
    this.places = this.#graph.places;
    this.constraints = this.#graph.constraints.map(projectView);
  }

  /** This program with the constraint graph `resolve` makes of its own, not yet indexed. */
  public resolved(resolve: (graph: ConstraintGraph) => ConstraintGraph): CoreProgram {
    const graph = resolve(this.#graph);
    return graph === this.#graph ? this : new CoreProgram(this.asked, { program: this, graph });
  }

  /** Whether the source reads a speaker as a value (`ConstraintGraph.speakerValues`). */
  public get speakerValues(): boolean {
    return this.#graph.speakerValues;
  }

  /**
   * The setup work of the analysis, charged, and the indexes: once, before anything reads them. A stop in it refuses
   * the analysis (#2801).
   */
  public index(reserve?: ReserveRequest): void {
    if (this.#indexed) return;
    if (this.from === undefined || !this.from.program.#indexed) {
      this.work.charge("syntaxNodes", this.syntaxNodes);
      if (this.identity.steps > 0) this.work.charge("identitySteps", this.identity.steps);
      // the graph and its dominators are setup work too: their nodes, their edges, and a step per node and edge of the
      // dominator search
      const edges = this.flow.nodes.reduce(
        (sum, node) => sum + this.flow.successors(node).length,
        0,
      );
      this.work.charge("graphNodes", this.flow.nodes.length);
      this.work.charge("graphEdges", edges);
      this.work.charge("domSteps", this.flow.nodes.length + edges);
    }
    const regions = new Map<string, FunctionRegion>();
    for (const region of this.flow.regions)
      if (region.kind === "function")
        regions.set(`${region.file}:${region.declaration.name.name}`, region);
    for (const signature of this.#graph.functions) {
      this.work.charge("indexSteps");
      this.#functions.set(signature.id, signature);
      const region = regions.get(`${signature.site.file}:${signature.name}`);
      if (region !== undefined) this.#functionRegions.set(signature.id, region);
      this.resultPlaces.add(signature.result);
      for (const parameter of signature.parameters) {
        const place = this.places[parameter]!;
        if (place.kind.kind === "parameter")
          this.#parameterPlaces.set(`${signature.id}:${place.kind.name}`, parameter);
      }
    }
    this.work.charge("indexSteps", 6 * this.constraints.length + this.places.length);
    const collected = this.#graph.constraints;
    for (let at = 0; at < collected.length; at += 1) {
      const constraint = this.constraints[at]!;
      switch (constraint.kind) {
        case "read":
          this.occurrenceOf.set(constraint.occurrence, constraint.binding);
          this.occNode.set(
            constraint.occurrence,
            constraint.point === null
              ? null
              : ((constraint.message && this.flow.messageAt(constraint.message)) ??
                  this.readAt(constraint.point.site)),
          );
          break;
        case "project": {
          // EVIDENCE: invariant: `constraints` maps the collected constraints one to one, so this one is a projection.
          const step = baseStep((collected[at] as ProjectConstraint).step);
          this.projOf.set(constraint.into, {
            owner: constraint.owner,
            step,
            node: this.exprAt(constraint.site),
          });
          if (ownable(step)) this.ownable.push(constraint.into);
          break;
        }
        case "has": {
          const list = this.hasOf.get(constraint.place);
          if (list === undefined) this.hasOf.set(constraint.place, [constraint]);
          else list.push(constraint);
          break;
        }
        case "operation":
        case "get":
        case "fallback":
        case "load":
          this.opOf.set(constraint.result, constraint);
          break;
        case "call": {
          this.opOf.set(constraint.result, constraint);
          const fn = constraint.fn;
          const site = new CallSite(
            constraint,
            this.exprAt(constraint.site),
            this.#functions.get(fn),
            (name) => this.parameterPlace(fn, name),
          );
          this.callSites.set(constraint.result, site);
          break;
        }
        case "speakerRead":
          if (constraint.reached !== undefined)
            this.reachedFields.set(siteKey(constraint.site), constraint.reached.fields);
          else if (constraint.declared === true)
            this.reachedFields.set(siteKey(constraint.site), []);
          if (constraint.reached?.binding == null) this.speakerPlaces.add(constraint.occurrence);
          else {
            this.occurrenceOf.set(constraint.occurrence, constraint.reached.binding);
            // (a compound store reads its target where that is prepared, before the value beside it runs)
            this.occNode.set(
              constraint.occurrence,
              this.readAt(constraint.site) ?? this.flow.targetAt(constraint.site) ?? null,
            );
          }
          break;
        case "speakerStore":
          if (constraint.reached !== undefined && constraint.target !== undefined)
            this.reachedFields.set(siteKey(constraint.target), constraint.reached.fields);
          break;
        case "assign":
        case "mutate": {
          const sites = this.writes.get(constraint.binding);
          if (sites === undefined) this.writes.set(constraint.binding, [constraint.point.site]);
          else sites.push(constraint.point.site);
          break;
        }
        case "store": {
          const into = this.places[constraint.into]?.kind;
          if (into?.kind === "target" && into.node === "callExpression")
            this.addStores.push(constraint);
          if (constraint.how === "parameter default")
            this.parameterDefaults.set(constraint.into, constraint.value);
          break;
        }
        default:
          break;
      }
      this.#consumptions(constraint);
    }
    // (#4551, guard P: the witnesses for a reserved literal cell, read in the visits the index pays anyway)
    let witnessed = false;
    for (const place of this.places) {
      this.work.charge("indexSteps");
      const kind = place.kind;
      if (reserve !== undefined) {
        // (a read of a host binding nothing writes, stored once into a cell or property)
        const binding = this.occurrenceOf.get(place.id);
        witnessed ||=
          binding !== undefined &&
          this.isHost(binding) &&
          !this.writes.has(binding) &&
          this.#storedInCell(place.id);
      }
      if (kind.kind === "cell") this.cellOwner.set(place.id, { kind: "cell", owner: kind.owner });
      else if (kind.kind === "property")
        this.cellOwner.set(place.id, { kind: "property", owner: kind.owner });
      if (
        place.site !== null &&
        (kind.kind === "value" || (kind.kind === "target" && this.projOf.has(place.id)))
      ) {
        const key = siteKey(place.site);
        if (kind.kind === "value" || !this.placeBySite.has(key))
          this.placeBySite.set(key, place.id);
      }
    }
    // a speaker's field read is a consumer's operand
    for (const constraint of this.constraints) {
      if (constraint.kind === "speakerRead" && !this.placeBySite.has(siteKey(constraint.site)))
        this.placeBySite.set(siteKey(constraint.site), constraint.occurrence);
      // (an initializer naming a host global, of a variable nothing writes, whose one read stores once into a cell)
      if (
        reserve !== undefined &&
        !witnessed &&
        constraint.kind === "store" &&
        constraint.how === "initializer" &&
        !this.writes.has(constraint.into)
      ) {
        const reads = this.consumersOf.get(constraint.into);
        const site = this.places[constraint.value]?.site ?? null;
        witnessed =
          reads?.length === 1 &&
          reads[0]!.kind === "read" &&
          this.#storedInCell(reads[0]!.occurrence) &&
          site !== null &&
          reserve.namesHost(site);
      }
    }
    const uses = [
      ["index", this.flow.indexUses],
      ["count", this.flow.countUses],
      ["condition", this.flow.conditionUses],
      ["key", this.flow.keyUses],
    ] as const;
    for (const [what, list] of uses)
      for (const use of list) {
        const span = { file: use.file, start: use.span.start.offset, end: use.span.end.offset };
        const operand = {
          file: use.file,
          start: use.operand.span.start.offset,
          end: use.operand.span.end.offset,
        };
        const place = this.placeBySite.get(siteKey(operand));
        if (place === undefined) continue;
        this.#consumed(place, { kind: "use", what, span });
        const step = what === "index" ? this.placeBySite.get(siteKey(span)) : undefined;
        if (step !== undefined) this.indexOf.set(step, place);
      }
    internPrefixes(this.#prefixes, this.projOf, this.occurrenceOf);
    for (const { file, access } of propertyAccesses(this.files.map((each) => each.program))) {
      const { start, end } = access.span;
      const place = this.placeBySite.get(siteKey({ file, start: start.offset, end: end.offset }));
      const projection = place === undefined ? undefined : this.projOf.get(place);
      if (projection !== undefined) this.#accessPlaces.set(access, place!);
      this.#accessSteps.set(
        access,
        projection?.step ?? baseStep({ property: access.property.name }),
      );
    }
    if (reserve !== undefined && witnessed) {
      const stores = reserve.run(true);
      if (stores.size > 0) this.#reserve(stores);
    } else if (reserve !== undefined && leftOut !== null) leftOut.push(reserve.run(false).size);
    this.#indexed = true;
    // (#1072: its graph is held as it is from here on, its private fields with it)
    Retained.programPart(this, (program) => ({
      accessSteps: program.#accessSteps,
      accessPlaces: program.#accessPlaces,
      prefixes: program.#prefixes,
      functions: program.#functions,
      functionRegions: program.#functionRegions,
      graph: program.#graph,
      parameterPlaces: program.#parameterPlaces,
      sources: program.#sources,
      tested: program.#tested,
    }));
    Retained.program(this);
  }

  #indexed = false;

  /**
   * Whether the one consumer of the value `place` is a store into a cell or a property: a constant step of a visit the
   * index pays, uncharged, so that a script without a witness pays nothing more (guard P).
   */
  #storedInCell(place: PlaceId): boolean {
    const uses = this.consumersOf.get(place);
    const into = uses?.length === 1 && uses[0]!.kind === "store" ? uses[0]!.into : undefined;
    const kind = into === undefined ? undefined : this.places[into]?.kind.kind;
    return kind === "cell" || kind === "property";
  }

  /**
   * #4551: each reserved cell's store, by its index among the constraints, given a checked value of the kind its literal
   * fits there, before any reader asks a consumer. Its own value's one consumer, that store, moves to the checked value.
   */
  #reserve(stores: ReadonlyMap<number, ReservedRead>): void {
    this.work.charge("indexSteps");
    if (stores.size === 0) return;
    const places = [...this.places];
    const constraints = [...this.constraints];
    this.work.charge("indexSteps", places.length + constraints.length);
    for (const [at, kind] of stores) {
      this.work.charge("indexSteps", 7);
      const original = constraints[at];
      if (original?.kind !== "store") throw new Error("A reserved cell's constraint is no store.");
      const value = places.length;
      places.push({
        id: value,
        site: null,
        label: "checked cell",
        kind: { kind: "value", node: "checkedCell" },
      });
      const has: HasConstraint = {
        kind: "has",
        place: value,
        type:
          kind === "integer|number"
            ? {
                kind: "union",
                members: [
                  { kind: "atom", name: "integer" },
                  { kind: "atom", name: "number" },
                ],
              }
            : { kind: "atom", name: kind },
        site: original.site,
        region: original.region,
        role: original.role,
      };
      this.hasOf.set(value, [has]);
      constraints[at] = { ...original, value };
      constraints.push(has);
      const consumers = this.consumersOf.get(original.value);
      if (consumers === undefined) throw new Error("A reserved cell's value has no consumer.");
      this.consumersOf.set(value, consumers);
      this.consumersOf.delete(original.value);
    }
    this.places = places;
    this.constraints = constraints;
  }

  /** The number a callable's work is counted to (`WorkLedger.spender`): its region's, past setup's 0. */
  public spenderOf(node: FlowNode): number {
    const callable = this.flow.callableOf(node.region);
    return callable === null ? 0 : callable.id + 1;
  }

  /** A consumption of `place` (`consumersOf`), charged as its registration is: one entry each. */
  #consumed(place: PlaceId, consumption: Consumption): void {
    this.work.charge("indexSteps");
    const list = this.consumersOf.get(place);
    if (list === undefined) this.consumersOf.set(place, [consumption]);
    else list.push(consumption);
  }

  /** The value places a constraint consumes, each with what consumes it (`consumersOf`). */
  #consumptions(constraint: CoreConstraint): void {
    const other: Consumption = { kind: "other" };
    switch (constraint.kind) {
      case "read":
        this.#consumed(constraint.binding, { kind: "read", occurrence: constraint.occurrence });
        break;
      case "speakerRead":
        if (constraint.reached?.binding != null)
          this.#consumed(constraint.reached.binding, {
            kind: "read",
            occurrence: constraint.occurrence,
          });
        break;
      case "store":
        this.#consumed(constraint.value, { kind: "store", into: constraint.into });
        break;
      case "project":
        this.#consumed(constraint.owner, { kind: "access", step: constraint });
        break;
      case "operation":
        if (constraint.receiver !== null)
          this.#consumed(constraint.receiver, {
            kind: "method",
            name: constraint.contract.name,
            site: constraint.site,
          });
        constraint.arguments.forEach((argument, index) =>
          this.#consumed(argument, { kind: "operand", operation: constraint, index }),
        );
        for (const named of constraint.named)
          this.#consumed(named.value, { kind: "part", result: constraint.result });
        break;
      case "call": {
        const result = this.callSites.get(constraint.result)?.knownResult();
        if (result !== undefined)
          this.#consumed(result, { kind: "read", occurrence: constraint.result });
        constraint.arguments.forEach((argument, index) =>
          this.#consumed(argument, {
            kind: "argument",
            fn: constraint.fn,
            parameter: index,
            call: constraint.result,
          }),
        );
        for (const named of constraint.named)
          this.#consumed(named.value, {
            kind: "argument",
            fn: constraint.fn,
            parameter: named.name,
            call: constraint.result,
          });
        break;
      }
      case "return":
        if (constraint.value !== null)
          this.#consumed(constraint.value, { kind: "return", fn: constraint.fn });
        break;
      case "get":
      case "fallback":
      case "load": {
        const part: Consumption = { kind: "part", result: constraint.result };
        if (constraint.kind === "get") {
          this.#consumed(constraint.receiver, part);
          if (constraint.key !== null) this.#consumed(constraint.key, part);
          this.#consumed(constraint.fallback, part);
        } else if (constraint.kind === "fallback") {
          this.#consumed(constraint.left, part);
          this.#consumed(constraint.right, part);
        } else if (constraint.fallback !== null) this.#consumed(constraint.fallback, part);
        break;
      }
      case "save":
        this.#consumed(constraint.value, other);
        break;
      case "speakerStore":
        // (the stores into the fields it reaches stand for it, but where these hold what the setter lets through)
        if (constraint.reached === undefined || constraint.reached.fields.length === 0)
          this.#consumed(constraint.value, other);
        else if (constraint.checked === true)
          for (const into of constraint.reached.fields)
            this.#consumed(constraint.value, { kind: "store", into });
        break;
      default:
        break;
    }
  }

  /** Every place of the program: the root analyses them all. */
  public get ownPlaces(): readonly Place[] {
    return this.places;
  }

  public get functions(): readonly FunctionSignature[] {
    return this.#graph.functions;
  }

  public singleBinding(fn: number): boolean {
    const region = this.functionRegion(fn);
    const sites = region === undefined ? [] : this.flow.sitesOf(region);
    this.work.charge("indexSteps", sites.length + 1);
    return (
      region !== undefined &&
      sites.filter((site) => this.live(site.callIn)).length === 1 &&
      !this.flow.recursive.has(region)
    );
  }

  public pathOf(file: number): string {
    return this.files[file]!.path;
  }

  public place(id: PlaceId): Place {
    const place = this.places[id];
    if (place === undefined) throw new RangeError(`The analysis has no place ${id}.`);
    return place;
  }

  public functionOf(id: number): FunctionSignature {
    const signature = this.#functions.get(id);
    if (signature === undefined) throw new RangeError(`The analysis has no function ${id}.`);
    return signature;
  }

  /** The flow graph's region of a function, when the graph has one (a function in a file it walked). */
  public functionRegion(id: number): FunctionRegion | undefined {
    return this.#functionRegions.get(id);
  }

  public parameterPlace(fn: number, name: string): PlaceId | undefined {
    return this.#parameterPlaces.get(`${fn}:${name}`);
  }

  /** The node of the expression at `site`, or `null`. */
  public exprAt(site: SourceSite): NamingNode | null {
    // EVIDENCE: invariant: the graph finds this node by the expression at `site`, so that expression names it.
    return (this.flow.expressionAt(site) as NamingNode | undefined) ?? null;
  }

  /** The expression at `site` as the view writes it, or `null`. */
  public syntaxAt(site: SourceSite): Expression | null {
    return this.flow.syntaxAt(site) ?? null;
  }

  /** The node a read at `site` reads its variable's state at: its own, or its typed call's snapshot (F18). */
  public readAt(site: SourceSite): FlowNode | null {
    const node = this.exprAt(site);
    return node === null ? null : this.flow.snapshotOf(node);
  }

  /**
   * The node to look `read`'s path up from (`AnalysisInput.nameNode`); but a `speaker` read inside a message has the
   * node where the message starts (`messageAt`), whose expression may be another variable's.
   */
  public nameNode(read: PlaceId): NamingNode | null {
    const projection = this.projOf.get(read);
    const node = projection === undefined ? (this.occNode.get(read) ?? null) : projection.node;
    // EVIDENCE: invariant: it is the read's own expression's, or a store's or a typed call's (F18), which holds no path.
    return node as NamingNode | null;
  }

  /**
   * The node of the statement an expression at `site` belongs to, after every read of that statement, else (no
   * `enclosing`) the expression's own: where a store, a removal and a clear take effect. An `add` takes effect at its
   * call; inside a guard's own condition the text's order decides (`NarrowingEvents`, `#textEvent`).
   */
  public effectNode(site: SourceSite): FlowNode | null {
    const node = this.exprAt(site);
    return node === null ? null : (node.enclosing ?? node);
  }

  /** Whether a place is a host global: data the compiler knows nothing about (F19). */
  public isHost(id: PlaceId): boolean {
    const kind = this.places[id]?.kind;
    return kind?.kind === "binding" && kind.declared === "host";
  }

  /** The program's own view owns no step (`AnalysisInput.ownsAt`): its passes' tables do. */
  public ownsAt(_root: PlaceId, _steps: readonly string[], _length: number): boolean {
    return false;
  }

  /**
   * A property access's step, by the projection its site makes (`projOf`), so that a reader of the syntax takes the
   * step its resolver gives; the base dispatch of its name where the access makes none (a method's callee, a speaker's
   * field).
   */
  public accessStep(access: PropertyAccessExpression): ResolvedStep {
    // (one lookup, no text: every access of the programs is indexed by its node; another node is no program's)
    return this.#accessSteps.get(access) ?? baseStep({ property: access.property.name });
  }

  /**
   * Whether the read at `site` is a step on the tested path of `is`: where it leads to nothing, the test answers
   * instead of the read failing (ADR 0021 rule 4.6).
   */
  public onTestedPath(site: SourceSite): boolean {
    return this.#tested.has(siteKey(site));
  }

  /** A property access's projection place, where it makes one (`accessStep`): one lookup by its node. */
  public accessPlace(access: PropertyAccessExpression): PlaceId | undefined {
    return this.#accessPlaces.get(access);
  }

  /**
   * The place a value is stored into or read from, with the steps below its root. A store's own `first`, `last` or
   * `random` is the property the runtime sets (V30 §15, ADR 0021 §1.4); above it such a name is an object's own property
   * where `owns` says the receiver is an object (#1275), else an element; a read takes it as F11's selection.
   */
  public targetRoot(
    id: PlaceId,
    store = false,
    owns?: (root: PlaceId, steps: readonly string[], length: number) => boolean,
  ): { readonly root: PlaceId; readonly path: readonly string[] } {
    // (a read's target is its prefix, interned at indexing, its path made from the prefix's parents)
    if (!store && owns === undefined) {
      const prefix = this.prefixes.byPlace.get(id);
      return prefix === undefined
        ? { root: id, path: [] }
        : { root: this.prefixes.records[prefix]!.root, path: prefixPath(this.prefixes, prefix) };
    }
    return targetPath(this, this.projOf, id, store, owns);
  }

  /** A file's whole text as a site. */
  public fileSite(file: number): SourceSite {
    return { file, start: 0, end: (this.#sources[file] ?? "").length };
  }

  /** The source text at a site. */
  public textAt(site: SourceSite): string {
    return (this.#sources[site.file] ?? "").slice(site.start, site.end);
  }

  /** The writer token of a store or source (F28): its kind and its site. */
  public writer(kind: string, site: SourceSite): Writer {
    return { kind, file: site.file, start: site.start, end: site.end };
  }

  /** Whether the dominator search found a node, code after an `exit` included (`live` leaves that code out). */
  public reached(node: FlowNode): boolean {
    return this.dom.dfsIn(node) !== -1;
  }

  /**
   * Whether a way the checker follows reaches a node: also not past a call no callee returns from, nor into a default
   * every call supplies. Not whether the code may run by ADR 0021 rule 1.11, which `mayRun` answers.
   */
  public live(node: FlowNode): boolean {
    return !node.dead && this.reached(node);
  }

  /** Whether the checker follows the edge from `before` into `node`: `before` is live, and the edge is not a dead one. */
  public liveWay(before: FlowNode, node: FlowNode): boolean {
    return this.live(before) && !this.flow.isDeadEdge(before, node);
  }

  /**
   * Whether a node may run by ADR 0021 rule 1.11's list; code that cannot run is checked on its own. The list speaks of
   * the creator's code, which the root's analysis answers: in a region's request everything may run.
   */
  public mayRun(node: FlowNode): boolean {
    return this.regional || node.mayRun;
  }

  /** A node's position in the dominator tree's walk: where its interval starts. */
  public position(node: FlowNode): number {
    return this.dom.dfsIn(node);
  }

  /** Where a node's interval in the dominator tree's walk ends. */
  public positionEnd(node: FlowNode): number {
    return this.dom.dfsOut(node);
  }

  /** The block a node's code stands in, through the regions it is nested in, or `null`. */
  public handlerOf(node: FlowNode): HandlerRegion | null {
    for (let id: number | null = node.region; id !== null;) {
      this.work.charge("regionWalks");
      const region: FlowRegion = this.flow.regions[id]!;
      if (region.kind === "handler") return region;
      id = region.parent;
    }
    return null;
  }

  /** The function or file whose activation runs a node's code; a block's code is its creator's. */
  public callableAt(node: FlowNode): Callable | null {
    return this.flow.callableOf(node.region);
  }

  /** A block's own code, and the code of a callable a block may run (F24's handler stores, X7). */
  public inBlockCode(node: FlowNode): boolean {
    if (this.handlerOf(node) !== null) return true;
    const callable = this.flow.callableOf(node.region);
    return callable !== null && this.flow.blockCalled.has(callable);
  }

  /** Block code, and the code after a label that a `goto` in a block may reach (X7's handler-reachable code). */
  public blockReachable(node: FlowNode): boolean {
    return this.inBlockCode(node) || this.flow.blockReached.has(node);
  }
}

/** A collector's constraint as the passes read it: a projection's without its step (`ProjectView`). */
function projectView(constraint: Constraint): CoreConstraint {
  if (constraint.kind !== "project") return constraint;
  const { step: _step, ...view } = constraint;
  return view;
}

/**
 * `targetRoot`'s walk through the projections `projOf` gives, the program's or an epoch's (`OwnedInput`): a read's
 * steps by their key steps; a store's own selection, and with `owns` each one above it, kept as its stored name for
 * `owns` to settle from the root outward.
 */
export function targetPath(
  program: Pick<AnalysisInput, "occurrenceOf" | "work">,
  projOf: ReadonlyMap<PlaceId, Projection>,
  id: PlaceId,
  store = false,
  owns?: (root: PlaceId, steps: readonly string[], length: number) => boolean,
): { readonly root: PlaceId; readonly path: readonly string[] } {
  const steps: string[] = [];
  // (per step, whether it is a selection kept as its stored name for `owns` to settle)
  const selecting: boolean[] = [];
  let current = id;
  for (let projection = projOf.get(current); projection !== undefined;) {
    const kept =
      store &&
      (current === id || owns !== undefined) &&
      projection.step.op === "selection" &&
      ownable(projection.step);
    steps.push(kept ? projection.step.stored : projection.step.key);
    selecting.push(kept);
    current = program.occurrenceOf.get(projection.owner) ?? projection.owner;
    projection = projOf.get(current);
  }
  steps.reverse();
  selecting.reverse();
  // (from the root outward, each receiver's steps already settled)
  if (owns !== undefined)
    for (let index = 0; index + 1 < steps.length; index += 1) {
      program.work.charge("indexSteps");
      if (selecting[index]! && !owns(current, steps, index)) steps[index] = "element";
    }
  return { root: current, path: steps };
}
