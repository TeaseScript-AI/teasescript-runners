import type { Expression, PropertyAccessExpression } from "../../ast.js";
import type { Constraint, PlaceId, SourceSite } from "../graph.js";
import type { Consumers } from "./consumers.js";
import { operatorOf } from "./operation-rows/gives.js";
import { type Key, keptKey, keyOf } from "./definitions.js";
import type { FlowNode, NamingNode } from "./flow-graph.js";
import { OPERATOR_ROWS } from "./operator-table.js";
import { type CoreProgram, type Projection, siteKey, targetPath } from "./program.js";
import type { ResolvedStep } from "./projection-steps.js";
import type { AnalysisInput } from "./region/input.js";
import { Retained } from "./retained/retained.js";

/** A step its receiver owns: the object's property of the step's name (V30 §15, ADR 0021 §1.4). */
function ownedStep(step: ResolvedStep): ResolvedStep {
  return { op: "property", key: step.stored, stored: step.stored, draws: false, called: false };
}

/** A projection with its step resolved as its receiver owns it (`ownedStep`). */
function resolved(projection: Projection): Projection {
  return { owner: projection.owner, node: projection.node, step: ownedStep(projection.step) };
}

/**
 * A request's ownership table (#3979, #2009; r4-483), certified once before its first pass and fixed for every pass: the
 * reads whose receiver owns their step, and the roots whose admission each pass confirms.
 */
export interface OwnershipTable {
  readonly owned: ReadonlySet<PlaceId>;
  /**
   * Each binding an owned read's receiver reads, once, with one read it receives (for the decision's demand); a literal
   * receiver is an object by its node and has none.
   */
  readonly roots: ReadonlyMap<PlaceId, PlaceId>;
}

/**
 * What a receiver's value comes from, by whole local copies: an object source (literal or named form answer), a
 * collection literal, or neither.
 */
type Source = "object" | "collection" | "other";

const COLLECTION_LITERALS: ReadonlySet<string> = new Set([
  "listLiteral",
  "setLiteral",
  "dictLiteral",
]);

/**
 * Whether a value is the answer of an ask its author wrote with a field named as a selection (`namesSelectionField`, on
 * the source, never the identity view): a fresh object of the descriptor's own fields (V30 §20, r4-518).
 */
function namedForm(program: CoreProgram, place: PlaceId): boolean {
  const made = program.opOf.get(place);
  return (
    made?.kind === "operation" &&
    made.evidence?.kind === "form" &&
    made.evidence.fields !== null &&
    program.namedForms.has(siteKey(made.site))
  );
}

/** Each receiver's source by whole local copies (`Source`), and the object's place where it is one, memoized. */
function receiverSources(program: CoreProgram): {
  readonly sourceOf: (place: PlaceId) => Source;
  readonly literalOf: ReadonlyMap<PlaceId, PlaceId>;
} {
  const { work } = program;
  // (each binding's one whole store, or `null` where it has several)
  const stores = new Map<PlaceId, { readonly value: PlaceId; readonly initial: boolean } | null>();
  for (const constraint of program.constraints) {
    work.charge("indexSteps");
    if (constraint.kind !== "store" || program.place(constraint.into).kind.kind !== "binding")
      continue;
    stores.set(
      constraint.into,
      stores.has(constraint.into)
        ? null
        : { value: constraint.value, initial: constraint.how === "initializer" },
    );
  }
  const sources = new Map<PlaceId, Source>();
  // (each place whose source is an object literal or a named form's answer, with that value's place)
  const literalOf = new Map<PlaceId, PlaceId>();
  const sourceOf = (place: PlaceId): Source => {
    const way: PlaceId[] = [];
    const on = new Set<PlaceId>();
    let found: Source = "other";
    let literal: PlaceId | undefined;
    for (let at = place; ;) {
      work.charge("indexSteps");
      const known = sources.get(at);
      if (known !== undefined) {
        found = known;
        literal = literalOf.get(at);
        break;
      }
      // (a cycle of copies reaches no literal)
      if (on.has(at)) break;
      on.add(at);
      way.push(at);
      const binding = program.occurrenceOf.get(at);
      if (binding === undefined) {
        const kind = program.place(at).kind;
        if ((kind.kind === "value" && kind.node === "objectLiteral") || namedForm(program, at)) {
          found = "object";
          literal = at;
        } else if (kind.kind === "value" && COLLECTION_LITERALS.has(kind.node))
          found = "collection";
        break;
      }
      const declared = program.place(binding).kind;
      const store = stores.get(binding);
      if (
        declared.kind !== "binding" ||
        declared.declared !== "let" ||
        declared.written !== null ||
        store === undefined ||
        store === null ||
        !store.initial
      )
        break;
      at = store.value;
    }
    for (const each of way) {
      sources.set(each, found);
      if (literal !== undefined) literalOf.set(each, literal);
    }
    return found;
  };
  return { sourceOf, literalOf };
}

/**
 * Where a request left to the base dispatch is refused (r4-518): the first named form's ask in constraint order
 * (`namedForm`), read or not, where any ownable read's receiver is not a collection literal.
 */
export function heldForm(program: CoreProgram): SourceSite | null {
  if (program.namedForms.size === 0) return null;
  let form: SourceSite | null = null;
  for (const constraint of program.constraints) {
    program.work.charge("indexSteps");
    if (constraint.kind === "operation" && namedForm(program, constraint.result)) {
      form = constraint.site;
      break;
    }
  }
  if (form === null) return null;
  const { sourceOf } = receiverSources(program);
  return program.ownable.some((read) => sourceOf(program.projOf.get(read)!.owner) !== "collection")
    ? form
    : null;
}

/**
 * The request's table (clauses 1 and 2 of #3979's design round 2), or `null`, the base dispatch for the whole request
 * (#5346): every ownable read, store targets included, classified by its receiver as r4-483 states, and every owned
 * result's use admitted (`usedAsAdmitted`), and every owned receiver's object source (literal or named form answer) kept
 * in local bindings (`keptInBindings`).
 */
export function certifiedTable(program: CoreProgram): OwnershipTable | null {
  const { sourceOf, literalOf } = receiverSources(program);
  const owned = Retained.set<PlaceId>("Ownership.owned");
  const roots = Retained.map<PlaceId, PlaceId>("Ownership.roots");
  const literals = new Set<PlaceId>();
  for (const read of program.ownable) {
    const { owner } = program.projOf.get(read)!;
    const source = sourceOf(owner);
    if (source === "other") return null;
    if (source === "collection") continue;
    owned.add(read);
    literals.add(literalOf.get(owner)!);
    // (a literal receiver is an object by its node: only a binding's admission can disagree)
    const root = program.occurrenceOf.get(owner);
    if (root !== undefined && !roots.has(root)) roots.set(root, read);
  }
  return owned.size > 0 && usedAsAdmitted(program, owned) && keptInBindings(program, literals)
    ? { owned, roots }
    : null;
}

/**
 * Whether no structure holds an owned receiver's object source (literal or named form answer), so no owned read's
 * source is cyclic (#5346): followed through reads, whole stores into bindings, parts and operations whose result may
 * hold it (`carriesOperand`), it is never stored at another place (a property, element or cell), passed as an argument,
 * returned or consumed otherwise, wherever a store would land. Each place and consumption is visited once.
 */
function keptInBindings(program: CoreProgram, literals: ReadonlySet<PlaceId>): boolean {
  const { work } = program;
  const seen = new Set<PlaceId>(literals);
  const pending = [...literals];
  for (let place = pending.pop(); place !== undefined; place = pending.pop()) {
    for (const consumption of program.consumersOf.get(place) ?? []) {
      work.charge("indexSteps");
      let next: PlaceId;
      switch (consumption.kind) {
        case "use":
        case "access":
        case "method":
          continue;
        case "store":
          if (program.place(consumption.into).kind.kind !== "binding") return false;
          next = consumption.into;
          break;
        case "read":
          next = consumption.occurrence;
          break;
        case "operand":
          if (!carriesOperand(consumption.operation)) continue;
          next = consumption.operation.result;
          break;
        case "part":
          next = consumption.result;
          break;
        default:
          return false;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(next);
    }
  }
  return true;
}

/** The kinds whose values hold no other value, which an operation's result of only these kinds cannot carry. */
const SCALAR_KINDS: ReadonlySet<string> = new Set([
  "integer",
  "number",
  "string",
  "boolean",
  "duration",
  "calendarDuration",
  "angle",
  "date",
  "time",
  "datetime",
  "absoluteDateTime",
  "regex",
  "range",
  "messageHandle",
  "null",
]);

/**
 * Whether an operation's result may hold an operand's value: not where its contract declares only scalar results (a
 * type test's, logic's or comparison's boolean, an interpolation's text, a unit's, an angle's, a range's, a message's
 * handle, an operator with rows that all give a scalar, the rowless equality); any other may, an
 * operator without a row included (r4-483: the walk follows its result, #5346).
 */
function carriesOperand(operation: Extract<Constraint, { readonly kind: "operation" }>): boolean {
  const { family, name } = operation.contract;
  switch (family) {
    case "logic":
    case "typeTest":
    case "interpolation":
    case "unit":
    case "angle":
    case "range":
    case "say":
      return false;
    case "operator":
    case "unary":
    case "comparison": {
      if (ROWLESS_SCALARS.has(`${family} ${name}`)) return false;
      const operator = operatorOf(operation);
      const rows = OPERATOR_ROWS.filter((row) => row.operator === operator);
      return rows.length === 0 || rows.some((row) => !SCALAR_KINDS.has(row.result));
    }
    default:
      return true;
  }
}

/**
 * The operators the table has no row for that give a scalar: equality's and inequality's boolean.
 */
const ROWLESS_SCALARS: ReadonlySet<string> = new Set(["comparison ==", "comparison !="]);

/**
 * Whether each owned read's result is used only as r4-483 admits (clause 2), followed through each admitted edge to its
 * end: a property step right below an owned read, a whole store into a local `let` and its reads, an operation's
 * operand to its result; a flow's use ends a path. Each place and consumption is visited once.
 */
function usedAsAdmitted(program: CoreProgram, owned: ReadonlySet<PlaceId>): boolean {
  const { work } = program;
  const seen = new Set<PlaceId>(owned);
  const pending = [...owned];
  for (let place = pending.pop(); place !== undefined; place = pending.pop()) {
    for (const consumption of program.consumersOf.get(place) ?? []) {
      work.charge("indexSteps");
      let next: PlaceId;
      switch (consumption.kind) {
        case "use":
          continue;
        case "access":
          if (
            !owned.has(place) ||
            program.projOf.get(consumption.step.into)?.step.op !== "property"
          )
            return false;
          next = consumption.step.into;
          break;
        case "store": {
          const into = program.place(consumption.into).kind;
          if (into.kind !== "binding" || into.declared !== "let") return false;
          next = consumption.into;
          break;
        }
        case "read":
          next = consumption.occurrence;
          break;
        case "operand":
          next = consumption.operation.result;
          break;
        default:
          return false;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(next);
    }
  }
  return true;
}

/**
 * Whether a pass's admission confirms the table (clause 3): at each root, decided through the consumers (`decide`),
 * a nonempty set of kinds that, `null` aside, are all objects, as for a store's receiver (#1275).
 */
export function confirmed(
  table: OwnershipTable,
  admission: Consumers["admission"],
  decide: (root: PlaceId, path: readonly string[], read: PlaceId) => void,
  work: CoreProgram["work"],
): boolean {
  for (const [root, read] of table.roots) {
    work.charge("checks");
    decide(root, [], read);
    const kinds = admission.admitted(root, []).filter((kind) => kind !== "null");
    if (kinds.length === 0 || kinds.some((kind) => kind !== "object")) return false;
  }
  return true;
}

/** The projections of a program with the steps of `owned` resolved as their receivers own them (`ownedStep`). */
class OwnedProjections implements ReadonlyMap<PlaceId, Projection> {
  /** Each owned projection resolved, made at once: a pass's table never changes. */
  readonly #resolved = Retained.map<PlaceId, Projection>("OwnedProjections.resolved");

  public constructor(
    readonly base: ReadonlyMap<PlaceId, Projection>,
    owned: ReadonlySet<PlaceId>,
  ) {
    for (const place of owned) this.#resolved.set(place, resolved(base.get(place)!));
  }

  public get size(): number {
    return this.base.size;
  }

  public get(place: PlaceId): Projection | undefined {
    return this.#resolved.get(place) ?? this.base.get(place);
  }

  public has(place: PlaceId): boolean {
    return this.base.has(place);
  }

  public forEach(
    callback: (value: Projection, key: PlaceId, map: ReadonlyMap<PlaceId, Projection>) => void,
  ): void {
    for (const [place, projection] of this.entries()) callback(projection, place, this);
  }

  public *entries(): MapIterator<[PlaceId, Projection]> {
    for (const place of this.base.keys()) yield [place, this.get(place)!];
  }

  public keys(): MapIterator<PlaceId> {
    return this.base.keys();
  }

  public *values(): MapIterator<Projection> {
    for (const place of this.base.keys()) yield this.get(place)!;
  }

  public [Symbol.iterator](): MapIterator<[PlaceId, Projection]> {
    return this.entries();
  }
}

/**
 * A pass's view of the program under an ownership table (`certifiedTable`): its projections, its accesses' steps and its
 * targets' paths resolved as the table's receivers own them; everything else the program's own. A pass whose table is
 * empty reads the program itself.
 */
export class OwnedInput implements AnalysisInput {
  readonly flow: AnalysisInput["flow"];
  readonly dom: AnalysisInput["dom"];
  readonly work: AnalysisInput["work"];
  readonly outsideParts: AnalysisInput["outsideParts"];
  readonly nullParts: AnalysisInput["nullParts"];
  readonly scope: AnalysisInput["scope"];
  readonly identity: AnalysisInput["identity"];
  readonly holdsTypeTest: boolean;
  readonly ownPlaces: AnalysisInput["ownPlaces"];
  readonly constraints: AnalysisInput["constraints"];
  readonly functions: AnalysisInput["functions"];
  readonly globals: AnalysisInput["globals"];
  readonly builtins: AnalysisInput["builtins"];
  readonly leftSlice: AnalysisInput["leftSlice"];
  readonly occurrenceOf: AnalysisInput["occurrenceOf"];
  readonly occNode: AnalysisInput["occNode"];
  readonly projOf: ReadonlyMap<PlaceId, Projection>;
  readonly placeBySite: AnalysisInput["placeBySite"];
  readonly hasOf: AnalysisInput["hasOf"];
  readonly opOf: AnalysisInput["opOf"];
  readonly speakerPlaces: AnalysisInput["speakerPlaces"];
  readonly reachedFields: AnalysisInput["reachedFields"];
  readonly speakerValues: boolean;
  readonly addStores: readonly Extract<Constraint, { readonly kind: "store" }>[];
  readonly cellOwner: AnalysisInput["cellOwner"];
  readonly callSites: AnalysisInput["callSites"];
  readonly resultPlaces: AnalysisInput["resultPlaces"];
  readonly consumersOf: AnalysisInput["consumersOf"];
  /** The receivers' keys of the reads `owned` owns, each at its resolved path. */
  readonly #receivers = Retained.set<Key>("OwnedInput.receivers");

  public constructor(
    readonly root: CoreProgram,
    owned: ReadonlySet<PlaceId>,
  ) {
    this.flow = root.flow;
    this.dom = root.dom;
    this.work = root.work;
    this.outsideParts = root.outsideParts;
    this.nullParts = root.nullParts;
    this.scope = root.scope;
    this.identity = root.identity;
    this.holdsTypeTest = root.holdsTypeTest;
    this.ownPlaces = root.ownPlaces;
    this.constraints = root.constraints;
    this.functions = root.functions;
    this.globals = root.globals;
    this.builtins = root.builtins;
    this.leftSlice = root.leftSlice;
    this.occurrenceOf = root.occurrenceOf;
    this.occNode = root.occNode;
    this.projOf = new OwnedProjections(root.projOf, owned);
    this.placeBySite = root.placeBySite;
    this.hasOf = root.hasOf;
    this.opOf = root.opOf;
    this.speakerPlaces = root.speakerPlaces;
    this.reachedFields = root.reachedFields;
    this.speakerValues = root.speakerValues;
    this.addStores = root.addStores;
    this.cellOwner = root.cellOwner;
    this.callSites = root.callSites;
    this.resultPlaces = root.resultPlaces;
    this.consumersOf = root.consumersOf;
    for (const read of owned) {
      const projection = root.projOf.get(read)!;
      const receiver = targetPath(
        root,
        this.projOf,
        root.occurrenceOf.get(projection.owner) ?? projection.owner,
      );
      this.#receivers.add(keptKey(root.work, receiver.root, receiver.path));
    }
    // (#1072: a pass's view is fixed once made, as the indexed program is)
    Retained.programPart(this, (input) => ({ receivers: input.#receivers }));
  }

  public ownsAt(root: PlaceId, steps: readonly string[], length: number): boolean {
    return this.#receivers.has(keyOf(root, steps.slice(0, length)));
  }

  public accessStep(access: PropertyAccessExpression): ResolvedStep {
    const place = this.root.accessPlace(access);
    return place === undefined ? this.root.accessStep(access) : this.projOf.get(place)!.step;
  }

  public targetRoot(
    id: PlaceId,
    store?: boolean,
    owns?: (root: PlaceId, steps: readonly string[], length: number) => boolean,
  ): { readonly root: PlaceId; readonly path: readonly string[] } {
    return targetPath(this.root, this.projOf, id, store, owns);
  }

  public spenderOf(node: FlowNode): number {
    return this.root.spenderOf(node);
  }

  public onTestedPath(site: SourceSite): boolean {
    return this.root.onTestedPath(site);
  }

  public place(id: PlaceId): ReturnType<AnalysisInput["place"]> {
    return this.root.place(id);
  }

  public functionOf(id: number): ReturnType<AnalysisInput["functionOf"]> {
    return this.root.functionOf(id);
  }

  public functionRegion(id: number): ReturnType<AnalysisInput["functionRegion"]> {
    return this.root.functionRegion(id);
  }

  public parameterPlace(fn: number, name: string): PlaceId | undefined {
    return this.root.parameterPlace(fn, name);
  }

  public singleBinding(fn: number): boolean {
    return this.root.singleBinding(fn);
  }

  public exprAt(site: SourceSite): NamingNode | null {
    return this.root.exprAt(site);
  }

  public syntaxAt(site: SourceSite): Expression | null {
    return this.root.syntaxAt(site);
  }

  public readAt(site: SourceSite): FlowNode | null {
    return this.root.readAt(site);
  }

  public nameNode(read: PlaceId): NamingNode | null {
    return this.root.nameNode(read);
  }

  public effectNode(site: SourceSite): FlowNode | null {
    return this.root.effectNode(site);
  }

  public isHost(id: PlaceId): boolean {
    return this.root.isHost(id);
  }

  public fileSite(file: number): SourceSite {
    return this.root.fileSite(file);
  }

  public textAt(site: SourceSite): string {
    return this.root.textAt(site);
  }

  public pathOf(file: number): string {
    return this.root.pathOf(file);
  }

  public writer(kind: string, site: SourceSite): ReturnType<AnalysisInput["writer"]> {
    return this.root.writer(kind, site);
  }

  public reached(node: FlowNode): boolean {
    return this.root.reached(node);
  }

  public live(node: FlowNode): boolean {
    return this.root.live(node);
  }

  public liveWay(before: FlowNode, node: FlowNode): boolean {
    return this.root.liveWay(before, node);
  }

  public position(node: FlowNode): number {
    return this.root.position(node);
  }

  public positionEnd(node: FlowNode): number {
    return this.root.positionEnd(node);
  }

  public handlerOf(node: FlowNode): ReturnType<AnalysisInput["handlerOf"]> {
    return this.root.handlerOf(node);
  }

  public callableAt(node: FlowNode): ReturnType<AnalysisInput["callableAt"]> {
    return this.root.callableAt(node);
  }

  public inBlockCode(node: FlowNode): boolean {
    return this.root.inBlockCode(node);
  }

  public blockReachable(node: FlowNode): boolean {
    return this.root.blockReachable(node);
  }
}
