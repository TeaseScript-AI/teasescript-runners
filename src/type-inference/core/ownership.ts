import type { Expression, PropertyAccessExpression } from "../../ast.js";
import type { Constraint, PlaceId, SourceSite } from "../graph.js";
import type { CorePass } from "./answers.js";
import { keptSteps } from "./budget.js";
import type { Consumers } from "./consumers.js";
import { hasProperty } from "./consumers/kinds.js";
import { type Key, keptKey, keyOf } from "./definitions.js";
import type { FlowNode, NamingNode } from "./flow-graph.js";
import { type Item, type ItemTag, REASON, withoutMissing } from "./items.js";
import { withoutEmpty } from "./exact-path.js";
import { type CoreProgram, type Projection, propertyName, targetPath } from "./program.js";
import type { ResolvedStep } from "./projection-steps.js";
import type { AnalysisInput } from "./region/input.js";
import { Retained } from "./retained/retained.js";
import type { Work } from "./solver.js";

/** A step its receiver owns: the object's property of the step's name (V30 §15, ADR 0021 §1.4). */
function ownedStep(step: ResolvedStep): ResolvedStep {
  return { op: "property", key: step.stored, stored: step.stored, draws: false };
}

/** A projection with its step resolved as its receiver owns it (`ownedStep`). */
function resolved(projection: Projection): Projection {
  return { owner: projection.owner, node: projection.node, step: ownedStep(projection.step) };
}

/** The reads an analysis takes as their receivers' own, and how often each read has entered that set. */
export interface OwnedReads {
  readonly owned: ReadonlySet<PlaceId>;
  readonly entered: ReadonlyMap<PlaceId, number>;
}

/**
 * The reads above the places of the stores that have an answer of their own, and whether each is an add's: an add is
 * held to its list's element type where it stands, or refused (`insertionRefusals`); a store into a parameter without a
 * written type owes what it owes whatever reads the part (#2768).
 */
function readsOfStores(program: CoreProgram): ReadonlyMap<PlaceId, "add" | "parameter"> {
  const reads = new Map<PlaceId, "add" | "parameter">();
  const reaching = (into: PlaceId, by: "add" | "parameter"): void => {
    for (let read = program.projOf.get(into); read !== undefined;) {
      program.work.charge("checks");
      const at = program.occurrenceOf.get(read.owner) ?? read.owner;
      if (reads.has(at)) return;
      reads.set(at, by);
      read = program.projOf.get(at);
    }
  };
  for (const { into } of program.addStores) reaching(into, "add");
  if (program.ownable.length > 0)
    for (const c of program.constraints) {
      program.work.charge("checks");
      if (c.kind !== "store") continue;
      const { kind } = program.place(program.targetRoot(c.into).root);
      if (kind.kind === "parameter" && kind.written === null) reaching(c.into, "parameter");
    }
  return reads;
}

/**
 * The reads a pass's receivers own (`receives`), or `null` where they are those the pass was made with (`before`): the
 * request is analysed again until they are (`analyseCore`). It ends: a read enters at most twice, then keeps the list's
 * reading. But for `readsOfStores`, the tests, reads and stores of one `first` or `last`, by the place that keeps it
 * (`fieldOf`), are its object's own only together, as its key differs with the answer (r4-581).
 */
export function otherReads(
  program: CoreProgram,
  before: OwnedReads,
  receives: (read: PlaceId, admitted: boolean) => Receiver,
  fieldOf: (read: PlaceId) => Key,
): OwnedReads | null {
  const owned = Retained.set<PlaceId>("Ownership.owned");
  const entered = Retained.map<PlaceId, number>("Ownership.entered");
  const together = new Map<Key, Receiver>();
  const storing = readsOfStores(program);
  const each = program.ownable.map((read) => {
    program.work.charge("checks");
    const selects = program.projOf.get(read)!.step.op === "selection";
    const by = selects ? storing.get(read) : undefined;
    const receiver = receives(read, by === "parameter");
    if (!selects || by === "add") return { read, field: null, receiver };
    const field = fieldOf(read);
    const others = together.get(field) ?? receiver;
    together.set(
      field,
      RECEIVERS[Math.max(RECEIVERS.indexOf(others), RECEIVERS.indexOf(receiver))]!,
    );
    // (what reads a part never decides what a store into it owes, but where the store goes decides for the reads)
    return { read, field: by === "parameter" ? null : field, receiver };
  });
  const receivers = each.map(
    ({ read, field, receiver }) =>
      [read, field === null ? receiver : together.get(field)!] as const,
  );
  const found = receivers.some(([, receiver]) => receiver === "object" || receiver === "partly");
  let same = true;
  for (const [read, receiver] of receivers) {
    const held = before.owned.has(read);
    const times = before.entered.get(read) ?? 0;
    // (a receiver seen through reads not yet resolved is an object until the analysis with it says otherwise; one seen
    // only so, where some read finds an object: else a script with an unknown value would be analysed again for nothing)
    const owns =
      receiver === "object"
        ? held || times < 2
        : times === 0 && (receiver === "partly" || (receiver === "unresolved" && found));
    if (owns) owned.add(read);
    if (owns !== held) same = false;
    if (times > 0 || owns) entered.set(read, owns && !held ? times + 1 : times);
  }
  return same ? null : { owned, entered };
}

/**
 * What a read's receiver holds: an object, and no other kind that has a member of the read's name (a list's `first`, a
 * text's `length`); that and a value the core does not model (`REASON.opaque`), such as one read through a read not yet
 * resolved (`partly`); only such a value; or anything else, each saying less than the one before.
 */
const RECEIVERS = ["object", "partly", "unresolved", "other"] as const;
export type Receiver = (typeof RECEIVERS)[number];

/** What a receiver of the kinds `tags`, perhaps also a value unknown for `reasons`, holds for a read of `name`. */
function receiving(name: string, tags: readonly ItemTag[], reasons = 0): Receiver {
  if (tags.some((tag) => hasProperty(tag, name))) return "other";
  // (a value of several calls is marked `deferred`, and each of its kinds is among `tags`)
  if ((reasons & ~(REASON.opaque | REASON.deferred)) !== 0) return "other";
  const resolved = (reasons & REASON.opaque) === 0;
  if (tags.includes("object")) return resolved ? "object" : "partly";
  return resolved ? "other" : "unresolved";
}

/** The place that holds the receiver of `read`, and the path below it, as a pass resolves them. */
function receiverPlace(
  program: CoreProgram,
  pass: CorePass,
  read: PlaceId,
): { readonly root: PlaceId; readonly path: readonly string[] } {
  const { owner } = program.projOf.get(read)!;
  return pass.program.targetRoot(program.occurrenceOf.get(owner) ?? owner);
}

/** The field that `read` names, at its receiver's place: one for `xs[0].first` and `xs.first.first`. */
export function fieldOf(program: CoreProgram, pass: CorePass, read: PlaceId): Key {
  const { root, path } = receiverPlace(program, pass, read);
  const { step } = program.projOf.get(read)!;
  return keptKey(program.work, root, keptSteps(program.work, path, [step.stored]));
}

/**
 * What the receiver of `read` holds, `null` aside (V30 §15, ADR 0021 §1.4). A place whose stores are checked against its
 * admitted type holds only that, whatever outside data is stored there; any receiver has the kinds its value may have
 * anywhere. Else the value that arrives at the read decides, where a kind that is not known may be a list. `admitted`:
 * the place's admitted type alone decides (`readsOfStores`).
 */
export function receiverOf(
  program: CoreProgram,
  pass: CorePass,
  read: PlaceId,
  admission: Consumers["admission"],
  decide: (root: PlaceId, path: readonly string[]) => void,
  admitted: boolean,
): Receiver {
  const { owner, step, node } = program.projOf.get(read)!;
  const name = propertyName(step.stored);
  const { root, path } = receiverPlace(program, pass, read);
  const { kind } = program.place(root);
  if (kind.kind === "binding" || admitted) {
    decide(root, path);
    const receiver = receiving(name, admission.admitted(root, path));
    if (receiver === "object" || admitted) return receiver;
  }
  const holding = (value: Work<readonly Item[]>): Receiver => {
    const items = withoutMissing(withoutEmpty(pass.solver.run(value)));
    return receiving(
      name,
      items.map(({ tag }) => tag),
      items.reduce((all, item) => all | (item.tag === "unknown" ? item.reasons : 0), 0),
    );
  };
  const allowed = holding(pass.contract.contractOfValue(owner));
  return allowed === "object" ? allowed : holding(pass.values.valueItems(owner, node, []));
}

/** The projections of a program with the steps of `owned` resolved as their receivers own them (`ownedStep`). */
class OwnedProjections implements ReadonlyMap<PlaceId, Projection> {
  /** Each owned projection resolved, made at once: a pass's owned reads never change. */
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
 * A pass's view of the program with the reads their receivers own (`OwnedReads`): its projections, its accesses' steps
 * and its targets' paths resolved so; everything else the program's own. A pass with none reads the program itself.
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
  ): { readonly root: PlaceId; readonly path: readonly string[] } {
    return targetPath(this.root, this.projOf, id, store);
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
