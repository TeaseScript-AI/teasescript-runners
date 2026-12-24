import { compileChild, runCompileTask, type CompileTask } from "../../compile-continuation.js";
import type { TypePlan, TypePlanName, TypePropertyPlan } from "../../plan/model.js";
import {
  isScalarKind,
  NULL_TYPE,
  openType,
  union,
  UNKNOWN_TYPE,
  type StaticType,
} from "../../static-types.js";
import { typePlan } from "../../type-plans.js";
import { VALUE_KINDS, type PlainKind, type ValueKind } from "../../values/value-kinds.js";
import type { PlaceId, SourceSite } from "../graph.js";
import { concrete } from "./admission/kinds.js";
import type { AdmittedType, CorePass } from "./answers.js";
import { REASON, type Item, type ItemTag } from "./items.js";
import { propertyStep } from "./program.js";
import type { AnalysisInput } from "./region/input.js";
import { retainedModule } from "./retained/retained.js";

/**
 * The deepest nesting of collections whose element types the slice's facts follow: a place or a written type with a
 * collection at this depth is outside the slice, so no fact is cut short. The candidate's cut,
 * not a language rule: the facts' type keys, the plan's conversion and the backend's slice rule follow no deeper.
 */
export const SLICE_DEPTH = 256;

/**
 * V30's analysis limit on a value's nesting (`compiler.core-value-depth`, #6874): whether a level `steps` below a
 * value's root lies at the depth the facts no longer follow. The analysis refuses such a value with `TSC012`.
 */
export function pastValueDepth(steps: number, limit = SLICE_DEPTH): boolean {
  return steps + 1 >= limit;
}

/** The refusal of a value past `pastValueDepth`, which the backend reports as `TSC012` (`outsideSlice`). */
export const VALUE_DEPTH = "a value whose type nests deeper than the analysis follows";

/**
 * One distinct contract: a plan type, frozen, one node per distinct contract in an analysis's table (`ContractTable`),
 * so equal contracts share it by reference. Where a store's check is made, the receiving place's name belongs to the
 * check (`TypeCheckPlan.place`), never to the contract.
 */
export type ContractRef = TypePlan;

/** Each analysis's passes so far, and each pass's number among them: the admission epoch its contracts belong to. */
const PASSES = retainedModule<AnalysisInput, number>("contract-descriptors.PASSES", "weakMap");
const EPOCHS = retainedModule<CorePass, number>("contract-descriptors.EPOCHS", "weakMap");

/** Numbers a new admission pass of `program` (`createPass`), its contracts' epoch. */
export function newEpoch(program: AnalysisInput, pass: CorePass): number {
  const epoch = (PASSES().get(program) ?? 0) + 1;
  PASSES().set(program, epoch);
  EPOCHS().set(pass, epoch);
  return epoch;
}

/** A pass's epoch (`newEpoch`); 0 for one no analysis numbered. */
export function epochOf(pass: CorePass): number {
  return EPOCHS().get(pass) ?? 0;
}

/** A level of a place: its root and the path below it. */
export interface ContractLevel {
  readonly place: PlaceId;
  readonly path: readonly string[];
}

/**
 * A store's required contract: complete (each level written, decided, or proved open), open (nothing constrains it), or
 * lost (a required level's proof is unfinished: the stop of the analysis or of a decision cut it). A lost contract keeps
 * the part it holds (`partial`); it is never complete.
 */
export type ContractResult =
  | { readonly state: "complete"; readonly ref: ContractRef; readonly epoch: number }
  | {
      readonly state: "open";
      /** The level that proves it open, and by what (`null`: a written term of no place). */
      readonly proof: {
        readonly place: PlaceId | null;
        readonly path: readonly string[];
        readonly by: LevelProof["by"];
      };
      readonly epoch: number;
    }
  | {
      readonly state: "lost";
      readonly required: readonly ContractLevel[];
      /** What cut it: a decision's stop at its allowance, or a stop while it was captured. */
      readonly cause: "decision" | "extraction";
      readonly partial: ContractRef | null;
    };

/** The plan type a result's check carries: a complete contract, a lost one's part, none for an open one. */
export function checkedType(result: ContractResult): ContractRef | null {
  return result.state === "complete" ? result.ref : result.state === "lost" ? result.partial : null;
}

/** What one level of a place proves (`ContractReader.level`). */
export interface LevelProof {
  readonly by: "written" | "decided" | "undecided";
  /** Its kinds: written or decided, else (admission decided nothing) its contract's. */
  readonly tags: readonly ItemTag[];
  /** Whether a copy of a written type decides it (A4): its properties are the written type's, not filled. */
  readonly inherited: boolean;
  /**
   * Whether its proof is unfinished: admission decided nothing while its contract holds a kind admission decides by
   * (without a stop every such level is decided, A2) or the unknown a stop leaves (`REASON.budget`).
   */
  readonly unfinished: boolean;
}

/**
 * A level's proof from its admitted type and, where admission decided nothing, its contract's kinds (asked only then).
 */
export function levelProof(admitted: AdmittedType, contract: () => readonly Item[]): LevelProof {
  if (admitted.by !== "undecided")
    return {
      by: admitted.by,
      tags: [...admitted.kinds],
      inherited: admitted.by === "decided" && admitted.inherited,
      unfinished: false,
    };
  const kinds = contract();
  return {
    by: "undecided",
    tags: kinds.map((item) => item.tag),
    inherited: false,
    unfinished: kinds.some(
      (item) => concrete(item) || (item.tag === "unknown" && (item.reasons & REASON.budget) !== 0),
    ),
  };
}

/** The reader over the stable admission pass: each level's proof, and a decided object's property names. */
export interface ContractReader {
  level(place: PlaceId, path: readonly string[]): LevelProof;
  properties(place: PlaceId, path: readonly string[]): ReadonlySet<string>;
}

/**
 * What a stored value is written out as at a level: `nothing`; a list, set or dict; or objects with parts at the fields
 * `parted` alone, any other one being written as a constant there (`writtenConstant`), or left out.
 */
export type WrittenAs = "nothing" | "collection" | { readonly parted: ReadonlySet<string> };

/** The literal records below a level, which give a decided object's properties their order. */
export interface RecordsBelow<R> {
  readonly elements: R;
  field(name: string): R;
  order(names: ReadonlySet<string>): readonly string[];
  /** What the stored value is written out as here, where that is known: its check goes no deeper (#7071). */
  readonly written?: WrittenAs | null;
}

/**
 * A place's level walk, the one the store contracts and the facts share: the kinds at `path` and at each element step
 * below it, down to the first level that holds no collection. A collection at `limit` deep leaves the slice's facts
 * (`SLICE_DEPTH`).
 */
export function levelWalk(
  kindsAt: (path: readonly string[]) => readonly ItemTag[],
  path: readonly string[],
  limit = SLICE_DEPTH,
): (readonly ItemTag[])[] {
  const levels: (readonly ItemTag[])[] = [];
  for (let at = [...path]; ; at = [...at, "element"]) {
    const tags = kindsAt(at);
    levels.push(tags);
    if (!tags.some((tag) => COLLECTIONS.has(tag))) break;
    if (pastValueDepth(at.length, limit)) throw new SliceDepth();
  }
  return levels;
}

/** A place's collections nested deeper than the slice's facts follow (`levelWalk`). */
export class SliceDepth extends Error {
  public constructor() {
    super("A place of the slice holds collections deeper than its facts follow.");
  }
}

/** The type of a level walk, built from the deepest level up. */
export function typeOfLevels(levels: readonly (readonly ItemTag[])[]): StaticType {
  let type: StaticType = openType();
  for (let depth = levels.length - 1; depth >= 0; depth -= 1)
    type = typeOfKinds(levels[depth]!, type);
  return type;
}

/**
 * A type of these kinds for the facts: each kind's closed type (`closedType`), a collection's with `element` as its
 * element type; no kind is `?`. The slice's variables hold one kind or one numeric family, so one element type serves.
 */
export function typeOfKinds(tags: readonly ItemTag[], element: StaticType): StaticType {
  const kinds = [...new Set(tags)].filter((tag) => tag !== "empty");
  if (kinds.length === 0) return openType();
  return union(
    kinds.map((tag): StaticType =>
      tag === "list" || tag === "set" || tag === "dict"
        ? { kind: tag, element }
        : (closedType(tag) ?? UNKNOWN_TYPE),
    ),
  );
}

function isPlain(kind: ValueKind): kind is PlainKind {
  return VALUE_KINDS[kind].type === "kind";
}

/** An item's kind as a closed `StaticType` (the structure below it is asked through `project`). */
export function closedType(tag: ItemTag): StaticType | null {
  if (tag === "unknown" || tag === "empty") return null;
  if (tag === "null") return NULL_TYPE;
  if (isScalarKind(tag)) return { kind: "scalar", name: tag };
  if (tag === "list" || tag === "set" || tag === "dict")
    return { kind: tag, element: UNKNOWN_TYPE };
  if (tag === "object") return { kind: "object", properties: null };
  if (isPlain(tag)) return { kind: tag };
  return UNKNOWN_TYPE;
}

/** The kinds that hold elements. */
export const COLLECTIONS: ReadonlySet<ItemTag> = new Set(["list", "set", "dict"]);

/** A contract as far as it was built for one place and path, and the levels whose proof it lacks. */
interface Assembled {
  readonly plan: ContractRef | null;
  readonly lost: readonly ContractLevel[];
  readonly by: LevelProof["by"];
  /** Whether it ends where the stored value has no parts: a contract for a value that has none there (`#shape`). */
  readonly cut: boolean;
}

/** What the filling of one contract meets: the levels whose proof it lacks, and whether it was cut (`Assembled.cut`). */
interface Met {
  readonly lost: ContractLevel[];
  cut: boolean;
}

/**
 * long-comment -- invariant: what is kept and what each level of a contract is filled with
 * The service: each place's whole contract at a path assembled once (the first asker's records give its properties'
 * order), and one a stored literal cuts once for each shape of such a literal (`#shape`), so that many stores of one shape
 * cost no fields × stores; level by level on a task stack, so a deep contract does not deepen the native stack. A level's
 * kinds are its proof's (`levelWalk`); a collection's elements are filled below it, and an object's properties where
 * admission decided the object and no written type gives it, each by its own contract, an undecided one left out. Asks the
 * reader nothing a contract's levels do not need, each level once, in the order the levels are filled.
 */
export class ContractDescriptors<R> {
  readonly #table = new ContractTable();
  readonly #known = new Map<string, Assembled>();
  /** The contracts a stored literal cuts, by their place, path and the literal's shape. */
  readonly #byShape = new Map<string, Assembled>();
  /** Each level's proof, read once however often a contract with it is assembled. */
  readonly #proofs = new Map<string, LevelProof>();

  public constructor(
    private readonly reader: ContractReader,
    private readonly below: (records: R) => RecordsBelow<R>,
    /** The admission pass the proofs are read from. */
    private readonly epoch: number,
    private readonly limit = SLICE_DEPTH,
  ) {}

  /** A written type's or a retained copy's term as a contract: complete, or open where it constrains nothing. */
  public written(
    plan: TypePlan | null,
    place: PlaceId | null,
    path: readonly string[],
  ): ContractResult {
    if (plan !== null)
      return { state: "complete", ref: this.#table.intern(plan), epoch: this.epoch };
    return { state: "open", proof: { place, path, by: "written" }, epoch: this.epoch };
  }

  /** The contract of `place` at `path`; `outside` leaves the slice where a level lies `limit` deep. */
  public result(
    place: PlaceId,
    path: readonly string[],
    records: R,
    outside: () => never,
  ): ContractResult {
    const { plan, lost, by } = this.#assembled(place, path, records, outside);
    if (lost.length > 0)
      return { state: "lost", required: [...new Set(lost)], cause: "decision", partial: plan };
    if (plan === null) return { state: "open", proof: { place, path, by }, epoch: this.epoch };
    return { state: "complete", ref: plan, epoch: this.epoch };
  }

  #assembled(place: PlaceId, path: readonly string[], records: R, outside: () => never): Assembled {
    const key = levelKey(place, path);
    const shape = this.#known.has(key) ? "" : runCompileTask(this.#shape(records));
    const shapeKey = `${key}|${shape}`;
    let assembled = this.#byShape.get(shapeKey);
    if (assembled === undefined) {
      assembled = runCompileTask(this.#contract(place, path, records, outside));
      if (assembled.cut) this.#byShape.set(shapeKey, assembled);
    }
    return assembled;
  }

  /**
   * All that `#fill` reads of a stored literal to cut a contract, as one text: what each level is written as
   * (`WrittenAs`), down to where that is not known. It asks nothing of the place. Literals of one text can share a check
   * at one place and path: they may be cut differently only below a field one leaves out and another writes as a
   * constant, where neither brings parts. The properties' order comes from the first one assembled.
   */
  *#shape(records: R): CompileTask<string> {
    const below = this.below(records);
    const written = below.written ?? null;
    if (written === null) return "";
    if (written === "nothing") return "-";
    if (written === "collection") return `[${yield* compileChild(this.#shape(below.elements))}]`;
    let shape = "";
    for (const name of [...written.parted].sort())
      shape += `${name.length}:${name}${yield* compileChild(this.#shape(below.field(name)))}`;
    return `{${shape}}`;
  }

  #proof(place: PlaceId, path: readonly string[]): LevelProof {
    const key = levelKey(place, path);
    let proof = this.#proofs.get(key);
    if (proof === undefined) this.#proofs.set(key, (proof = this.reader.level(place, path)));
    return proof;
  }

  *#contract(
    place: PlaceId,
    path: readonly string[],
    records: R,
    outside: () => never,
  ): CompileTask<Assembled> {
    const key = levelKey(place, path);
    const known = this.#known.get(key);
    if (known !== undefined) return known;
    const met: Met = { lost: [], cut: false };
    let by: LevelProof["by"] | null = null;
    let levels: (readonly ItemTag[])[];
    try {
      levels = levelWalk(
        (at) => {
          const proof = this.#proof(place, at);
          by ??= proof.by;
          if (proof.unfinished) met.lost.push({ place, path: at });
          return proof.tags;
        },
        path,
        this.limit,
      );
    } catch (error) {
      // (collections nested deeper than the slice follows: the program leaves the slice there, as at an object's or a
      // collection's depth below, never with the walk's own error; `a.f=[a.f]` failed the compile so, #1646)
      if (!(error instanceof SliceDepth)) throw error;
      outside();
    }
    const admitted = typePlan(typeOfLevels(levels));
    const plan =
      admitted === null
        ? null
        : yield* compileChild(this.#fill(place, path, admitted, records, outside, met));
    const assembled: Assembled = { plan, lost: met.lost, by: by!, cut: met.cut };
    if (!met.cut) this.#known.set(key, assembled);
    return assembled;
  }

  *#fill(
    place: PlaceId,
    path: readonly string[],
    plan: TypePlan,
    records: R,
    outside: () => never,
    met: Met,
  ): CompileTask<ContractRef> {
    switch (plan.kind) {
      case "union": {
        const members: ContractRef[] = [];
        for (const member of plan.members)
          members.push(yield* compileChild(this.#fill(place, path, member, records, outside, met)));
        return this.#table.union(members);
      }
      case "list":
      case "set":
      case "dict":
        if (plan.element === null) return this.#table.intern(plan);
        if (pastValueDepth(path.length, this.limit)) outside();
        return this.#table.collection(
          plan.kind,
          yield* compileChild(
            this.#fill(
              place,
              [...path, "element"],
              plan.element,
              this.below(records).elements,
              outside,
              met,
            ),
          ),
        );
      case "object": {
        const level = this.#proof(place, path);
        if (plan.properties.length > 0 || level.by !== "decided" || level.inherited)
          return this.#table.intern(plan);
        if (pastValueDepth(path.length, this.limit)) outside();
        const properties: TypePropertyPlan[] = [];
        const below = this.below(records);
        const written = below.written ?? null;
        for (const name of below.order(this.reader.properties(place, path))) {
          const step = [...path, propertyStep(name)];
          const proof = this.#proof(place, step);
          if (proof.by === "undecided") {
            if (proof.unfinished) met.lost.push({ place, path: step });
            continue;
          }
          if (
            cuttable(proof) &&
            (written === "nothing" ||
              (written !== null && written !== "collection" && !written.parted.has(name)))
          ) {
            met.cut = true;
            const kinds = typePlan(typeOfKinds(proof.tags, openType()));
            if (kinds !== null) properties.push({ name, type: this.#table.intern(kinds) });
            continue;
          }
          const child = yield* compileChild(
            this.#contract(place, step, below.field(name), outside),
          );
          for (const level of child.lost) met.lost.push(level);
          if (child.cut) met.cut = true;
          if (child.plan !== null) properties.push({ name, type: child.plan });
        }
        return this.#table.object(properties);
      }
      default:
        return this.#table.intern(plan);
    }
  }
}

/** A level's key in the service's maps. */
function levelKey(place: PlaceId, path: readonly string[]): string {
  return `${place}|${path.join(".")}`;
}

/** Whether a property's own contract has parts that admission decided, which a value without parts there does not need. */
function cuttable(proof: LevelProof): boolean {
  return (
    proof.by === "decided" &&
    !proof.inherited &&
    proof.tags.some((tag) => tag === "object" || COLLECTIONS.has(tag))
  );
}

/** A trie node of `ContractTable`: the node its path of keys ends at, and the steps below. */
interface Trie {
  node: ContractRef | undefined;
  readonly next: Map<unknown, Trie>;
}

function trie(): Trie {
  return { node: undefined, next: new Map() };
}

/** The node a path of keys ends at in `root`, made by `make` the first time. */
function at(root: Trie, keys: readonly unknown[], make: () => ContractRef): ContractRef {
  let node = root;
  for (const key of keys) {
    let next = node.next.get(key);
    if (next === undefined) node.next.set(key, (next = trie()));
    node = next;
  }
  return (node.node ??= make());
}

type ObjectPlan = Extract<TypePlan, { kind: "object" }>;

/**
 * The distinct contracts of one analysis, each one frozen node: a kind by its name, a collection by its element's node,
 * an object by its properties in order (each a frozen node too, by its name and type's node), a union by its members'
 * nodes in order. Keyed by its parts' nodes, never by a text of the whole; an object costs one reference a property, as
 * a wide place may have a contract for each store into it (`ContractDescriptors.#shape`).
 */
class ContractTable {
  readonly #made = new WeakSet<object>();
  readonly #names = new Map<string, ContractRef>();
  readonly #collections = new Map<string, Map<ContractRef | null, ContractRef>>();
  readonly #properties = new Map<string, Map<ContractRef, TypePropertyPlan[]>>();
  readonly #numbers = new Map<TypePropertyPlan, number>();
  /** The objects by a number their properties give (`object`), those of one number told apart property by property. */
  readonly #objects = new Map<number, ObjectPlan[]>();
  readonly #unions = trie();

  #frozen(node: ContractRef): ContractRef {
    if (node.kind === "object") {
      for (const property of node.properties) Object.freeze(property);
      Object.freeze(node.properties);
    } else if (node.kind === "union") Object.freeze(node.members);
    this.#made.add(Object.freeze(node));
    return node;
  }

  public collection(kind: "list" | "set" | "dict", element: ContractRef | null): ContractRef {
    let byElement = this.#collections.get(kind);
    if (byElement === undefined) this.#collections.set(kind, (byElement = new Map()));
    let node = byElement.get(element);
    if (node === undefined) byElement.set(element, (node = this.#frozen({ kind, element })));
    return node;
  }

  public object(properties: readonly TypePropertyPlan[], keepExtra = false): ContractRef {
    const nodes = properties.map((property) => this.#property(property));
    let hash = nodes.length;
    for (const node of nodes) hash = (Math.imul(hash, 31) + this.#numbers.get(node)!) | 0;
    let found = this.#objects.get(hash);
    if (found === undefined) this.#objects.set(hash, (found = []));
    let object = found.find(
      (one) =>
        (one.keepExtra === true) === keepExtra &&
        one.properties.length === nodes.length &&
        one.properties.every((property, index) => property === nodes[index]),
    );
    if (object === undefined) {
      object = keepExtra
        ? { kind: "object", properties: nodes, keepExtra: true }
        : { kind: "object", properties: nodes };
      this.#frozen(object);
      found.push(object);
    }
    return object;
  }

  /** The one node of a property: its name, its type's node and its presence. */
  #property(property: TypePropertyPlan): TypePropertyPlan {
    let byType = this.#properties.get(property.name);
    if (byType === undefined) this.#properties.set(property.name, (byType = new Map()));
    let found = byType.get(property.type);
    if (found === undefined) byType.set(property.type, (found = []));
    const presence = property.presence ?? "required";
    let node = found.find((one) => (one.presence ?? "required") === presence);
    if (node === undefined) {
      node = Object.freeze({ ...property });
      found.push(node);
      this.#numbers.set(node, this.#numbers.size);
    }
    return node;
  }

  public union(members: readonly ContractRef[]): ContractRef {
    return at(this.#unions, members, () => this.#frozen({ kind: "union", members: [...members] }));
  }

  /** A plan type's node, each part made a node first (from the deepest up, on an explicit stack). */
  public intern(plan: TypePlan): ContractRef {
    if (this.#made.has(plan)) return plan;
    const done = new Map<TypePlan, ContractRef>();
    const node = (part: TypePlan): ContractRef => (this.#made.has(part) ? part : done.get(part)!);
    const pending: { readonly plan: TypePlan; expanded: boolean }[] = [{ plan, expanded: false }];
    while (pending.length > 0) {
      const top = pending.at(-1)!;
      if (this.#made.has(top.plan) || done.has(top.plan)) {
        pending.pop();
        continue;
      }
      if (!top.expanded) {
        top.expanded = true;
        for (const part of parts(top.plan)) pending.push({ plan: part, expanded: false });
        continue;
      }
      pending.pop();
      const at = top.plan;
      done.set(
        at,
        at.kind === "list" || at.kind === "set" || at.kind === "dict"
          ? this.collection(at.kind, at.element === null ? null : node(at.element))
          : at.kind === "object"
            ? this.object(
                at.properties.map((property) => ({ ...property, type: node(property.type) })),
                at.keepExtra === true,
              )
            : at.kind === "union"
              ? this.union(at.members.map(node))
              : this.#leaf(at.kind),
      );
    }
    return done.get(plan)!;
  }

  #leaf(kind: TypePlanName): ContractRef {
    let node = this.#names.get(kind);
    if (node === undefined) this.#names.set(kind, (node = this.#frozen({ kind })));
    return node;
  }
}

/** A plan type's parts: a collection's element, an object's properties' types, a union's members. */
function parts(plan: TypePlan): readonly TypePlan[] {
  if (plan.kind === "list" || plan.kind === "set" || plan.kind === "dict")
    return plan.element === null ? [] : [plan.element];
  if (plan.kind === "object") return plan.properties.map((property) => property.type);
  return plan.kind === "union" ? plan.members : [];
}

/** A check's required contract: the store's site and the destination it stores into, the place and the path below it. */
export interface ContractRequest {
  readonly site: SourceSite;
  readonly place: PlaceId;
  readonly path: readonly string[];
}

/** A request's contract as captured (`captureContracts`). */
export interface CapturedContract extends ContractRequest {
  readonly result: ContractResult;
}

/** No literal records below a level: a captured contract's properties take the order their names are found in. */
const NO_RECORDS: RecordsBelow<null> = {
  elements: null,
  field: () => null,
  order: (names) => [...names],
};

/**
 * The stores' required contracts (#1526): each request's from `reader` over the settled pass, in order, kept in `into`.
 * The first request deeper than the slice follows ends it, it and every later one unrecorded (outside the slice's
 * syntax, no `Lost`), and is returned, else `null`. A stop while it runs (`isStop`; `charge` first) leaves the cut
 * request and every later one lost, cause `extraction`, and is thrown on.
 */
export function captureContracts(
  requests: readonly ContractRequest[],
  reader: ContractReader,
  epoch: number,
  into: CapturedContract[],
  isStop: (error: unknown) => boolean,
  charge: () => void,
): ContractRequest | null {
  const descriptors = new ContractDescriptors<null>(reader, () => NO_RECORDS, epoch);
  let next = 0;
  try {
    // (finding the requests is the capture's work too: a stop there cuts every one of them)
    charge();
    for (; next < requests.length; next += 1) {
      const request = requests[next]!;
      try {
        const result = descriptors.result(request.place, request.path, null, () => {
          throw new SliceDepth();
        });
        into.push({ ...request, result });
      } catch (error) {
        if (!(error instanceof SliceDepth)) throw error;
        // (the program has left the slice: nothing more to capture)
        return request;
      }
    }
    return null;
  } catch (error) {
    if (isStop(error))
      for (; next < requests.length; next += 1) {
        const { place, path } = requests[next]!;
        into.push({
          ...requests[next]!,
          result: {
            state: "lost",
            required: [{ place, path }],
            cause: "extraction",
            partial: null,
          },
        });
      }
    throw error;
  }
}
