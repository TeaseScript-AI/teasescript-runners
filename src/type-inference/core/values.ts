import type { TypeAnnotation } from "../../ast.js";
import { isHandleKind, type HandleKind } from "../../handle-members.js";
import type { ValueKind } from "../../values/value-kinds.js";
import type { PlaceId, TypeTerm } from "../graph.js";
import type { CorePass } from "./answers.js";
import type { RemovedRead } from "./admission/model.js";
import {
  carried,
  carriesUnknownNull,
  convertedDefault,
  choiceItems,
  conversionKind,
  annotationTags,
  defaultOf,
  defaultBeside,
  emptyAt,
  heldReference,
  hostAt,
  ingressNull,
  mediaItems,
  handlePropertyKind,
  ONLY_NULL,
  OPAQUE_MEMBER,
  operatorOf,
  passedDefault,
  personFieldItems,
  plusElements,
  propertyOnly,
  REFERENCE,
  selectedFallback,
  toggleItems,
  formAnswerItems,
  importItems,
  ineligible,
  knownText,
  typedDefault,
  undecided,
  unknownItem,
  WIDE,
  withOwnSelection,
  writtenDefault,
  termAt,
  typeTags,
  writtenOf,
  type ChoicePart,
} from "./contract.js";
import { declaredListField, declaredPlus, kindedCallOf, UNITED } from "./contract/operations.js";
import { weightedOrLineItems, weightedOrLineOf } from "./contract/weighted-line-results.js";
import { joinParts, joinSteps, keepText, keptParts } from "./budget.js";
import {
  type CanonicalKey,
  isPathSteps,
  isSteps,
  keyIdAt,
  type PathSteps,
  keyStepsIn,
  type Rest,
  someStep,
  restRef,
  spanRef,
  stepsAfter,
  stepsArray,
  stepsFrom,
  stepsJoin,
  stepsOfId,
  stepsRest,
  stepsText,
  stepsTo,
  type Steps,
} from "./contract/key-ids.js";
import {
  keptKey,
  keyOf,
  keyOfText,
  keyPlace,
  type Definition,
  type ForLoopFacts,
  type Key,
} from "./definitions.js";
import {
  belowSelected,
  carriedKinds,
  completes,
  decides,
  withoutEmpty,
  withWriter,
} from "./exact-path.js";
import type { FlowNode } from "./flow-graph.js";
import { marked } from "./indexes/guards.js";
import {
  builtinResult,
  clockResult,
  contractKind,
  conversionCategory,
  declaredResult,
  declaredMethod,
  declaredElement,
  fixedDeclaredResult,
  declaredProperty,
  dictList,
  interactionCategory,
  kindElement,
  mediaRequest,
  memberStep,
  memberResult,
  type MethodCategory,
  methodCategory,
  shownResult,
  tagQueryElement,
  tagQueryPick,
} from "./method-categories.js";
import {
  alternatives,
  EMPTY,
  firstContext,
  makeItem,
  mergeItems,
  REASON,
  reasonsWord,
  spelledBy,
  spellingIdentity,
  STOPPED,
  weaken,
  type ContextWord,
  type Item,
  type ItemTag,
  type Spelling,
  type Writer,
} from "./items.js";
import {
  narrowedItems,
  pathKey,
  type Narrowing,
  type NarrowingForm,
  type StablePath,
} from "./narrowing/narrowings.js";
import type { Carried } from "./narrowing/transport.js";
import { callItems, operationItems } from "./operator-table.js";
import { placeMarked } from "./untyped-mark.js";
import { writtenRead, writtenUnionRead } from "./written-read.js";
import { indexedPlus } from "./indexes/plus-index.js";
import { joinOperands, type ValueConstraint } from "./program.js";
import { dictListOf, membersStep, type ResolvedStep } from "./projection-steps.js";
import type { AnalysisInput } from "./region/input.js";
import { Position, positions, UNPOSITIONED } from "./positions.js";
import type { Proof, ProofDemand, Proven, Work } from "./solver.js";
import { Retained } from "./retained/retained.js";
import { appliedResult, NOT_APPLIED } from "./invocations/environments.js";
import { rejectedNullDefault } from "./storage/key-index.js";
import { literalNull, parsesDefault } from "./contract/terms.js";

/*
 * The value side of the coarse core: a read of a key at a node takes, in this order, the host or reference answer, the
 * exact path's value at its definition, or the contract, and under a test of its key its kinds are possible and
 * marked. A read inside a stored value takes its narrowing definition where that holds: so a copy, an operation or a
 * store check sees the tested kinds, and the test whether a loop's store preserves a narrowing, which reads the store's
 * own value, takes them too.
 */

const COLLECTIONS: ReadonlySet<string> = new Set(["list", "set", "dict", "object"]);
/** #4006: `#supplied`'s sentinel where no supplying edge proves a kind, which `#filtered` passes as it is. */
const UNPROVED: readonly Item[] = Object.freeze([unknownItem(REASON.opaque)]);

/** The receiver kinds a copy of their elements is not. */
const COPIED: ReadonlySet<ItemTag> = new Set(["list", "set", "range"]);

/** Which path answered a read: the exact path's definition, or the contract (the host or reference answer included). */
export type ReadRoute = "exact" | "contract";

/**
 * Where a read of a key at a node takes its value (`Values.keySource`): the exact path's definition and the path below
 * its key, or why the read takes another answer (a stopped key, a host's, a handle's property of one type, a
 * reference's member, no node, or the exact path's failed condition, `loop` for a loop's exit add the loop may change).
 */
export type KeySource =
  | { readonly kind: "stopped" | "host" | "reference" | "unplaced" }
  | { readonly kind: "handle"; readonly member: ValueKind }
  | { readonly kind: "exact"; readonly def: Definition; readonly rest: readonly string[] }
  | { readonly kind: "inexact"; readonly word: ContextWord | "loop"; readonly later: boolean };

/**
 * A read that takes its narrowing (`Values.#narrowingOf`): the narrowing definition (`g`) and its node, and the key,
 * binding occurrence and node the exact path reads it by.
 */
interface NarrowedRead {
  readonly g: Narrowing;
  readonly read: FlowNode;
  readonly root: PlaceId;
  readonly key: Key;
  readonly node: FlowNode | null;
}

/** A link of a read's chain of projections (`Values.#chainLinks`). */
interface ChainLink {
  readonly owner: PlaceId;
  /** The node its owner is read at. */
  readonly node: FlowNode | null;
  readonly key: string;
  readonly selects: boolean;
}

/**
 * Whether a projection passes a path below it to its owner one step down (`stepsAfter`), as `Values.#valueAt` reads
 * it: every step but a loop's visit, a length and a dict's list, which answer by themselves.
 */
function passesPath(step: ResolvedStep): boolean {
  return step.op !== "iteration" && step.op !== "length" && dictListOf(step) === undefined;
}

/**
 * A narrowing definition's items' demand key (`Values.narrowingValue`); its input's stable path, with the element
 * steps, is its location.
 */
export function narrowingKey(g: Narrowing): string {
  return joinParts("gv", g.node.id, g.input.id, g.form.kind, g.elements);
}

/**
 * The key of `place` at `rest`: a record's steps spelled by their record (`PathSteps.text`), an array's by its steps.
 */
function keyOfSteps(place: PlaceId, rest: Steps): Key {
  return isPathSteps(rest) ? keyOfText(place, rest.text()) : keyOf(place, rest);
}

/** Whether a place's contract holds the program's own `number` (ADR 0021 rule 1.2), not only outside data's. */
function holdsNumber(domain: readonly Item[]): boolean {
  return domain.some((item) => item.tag === "number" && item.extOnly !== true);
}

/** What a method that gives a copy of its receiver's elements gives (`toList`, `toSet`, `take`, `takeLast`). */
type CopyGives = Extract<MethodCategory["gives"], { readonly kind: "copy" }>;

/** An operation that is such a method, with its receiver. */
type CopyOperation = Extract<ValueConstraint, { readonly kind: "operation" }> & {
  readonly receiver: PlaceId;
};

/** Whether an operation is a method that gives a copy of its receiver's elements (`#copied`). */
function copyMethod(c: ValueConstraint): c is CopyOperation {
  return (
    c.kind === "operation" &&
    c.contract.family === "method" &&
    c.receiver !== null &&
    methodCategory(c.contract.name)?.gives.kind === "copy"
  );
}

export class Values {
  /** The route each read took, by key, node and `before`, recorded as the read is answered. */
  readonly #routes = Retained.map<string, ReadRoute>("Values.#routes");
  /** #5869: a read's written-union answer (`writtenUnionRead`), by key, node and `before`: no item of the read's. */
  readonly #writtenUnions = Retained.map<string, readonly Item[]>("Values.#writtenUnions");
  /** Per read, the narrowing it takes (`#narrowingOf`), and per place, its stable chain's binding (`#stableBinding`). */
  readonly #narrowings = Retained.map<PlaceId, NarrowedRead | null>("Values.#narrowings");
  readonly #narrowingsBelow = Retained.map<PlaceId, Map<string, NarrowedRead | null>>(
    "Values.#narrowingsBelow",
  );
  readonly #bindings = Retained.map<PlaceId, PlaceId | null>("Values.#bindings");
  /** #4545: the bindings a store copies a tested binding into (`#copyTargets`), made at the first ask (`-1` marks it). */
  readonly #copies = Retained.map<PlaceId, true>("Values.#copies");
  /** Whether a narrowing may prove a kind (`#mayProve`), by narrowing. */
  readonly #proving = Retained.map<Narrowing, boolean>("Values.#proving");
  /** Whether a narrowing or a test it composes is a null test (`#nullTested`), by narrowing. */
  readonly #nullTests = Retained.map<Narrowing, boolean>("Values.#nullTests");
  /** Per type test's written type, its spelling (`#testSpelling`). */
  readonly #testSpellings = Retained.map<TypeAnnotation, Spelling>("Values.#testSpellings");
  /** Per key, the stores a run can reach (`canReadReceivingDecision`). */
  readonly #reachedStores = Retained.map<CanonicalKey, readonly Definition[]>(
    "Values.#reachedStores",
  );

  public constructor(readonly pass: CorePass) {
    Retained.owner(this, "Values");
  }

  /**
   * A type test's spelling (`NarrowingForm`'s `test`): its kinds in their written order, which the kinds it narrows to
   * keep (#1398); none for any other form. Read where the narrowing is answered: one walk of the written type per
   * pass, charged by its kinds and shared by every form and read that names the type, so the walks grow with the
   * tests' sizes alone (#1558).
   */
  #testSpelling(form: NarrowingForm): Spelling | undefined {
    if (form.kind !== "is" || form.test === undefined) return undefined;
    let spelling = this.#testSpellings.get(form.test);
    if (spelling === undefined) {
      const tags = annotationTags(form.test);
      this.pass.program.work.charge("eventSteps", tags.length);
      this.#testSpellings.set(form.test, (spelling = spelledBy(tags).spelling));
    }
    return spelling;
  }

  /** A read of `key` at `node`; `before`: a definition at `node` itself does not count. */
  public *keyItems(asked: Key, node: FlowNode | null, before = false): Work<readonly Item[]> {
    // (a key in its identity: a wrapper family's text read as its cursor, whose stop it then meets)
    const key = this.pass.contract.canonicalKey(asked);
    const read = yield* this.#keyRead(key, node, before);
    // under a test of its variable a read's kinds are possible and marked, and no consumer errs on them
    return read.guardable && this.pass.guards.narrowed(key, node!)
      ? marked(read.items)
      : read.items;
  }

  /**
   * A read's items of `key`, marked where its root is a parameter without a written type: what it holds depends on the
   * parameter, so it gets no unused-fallback warning (V30 §18).
   */
  #parameterMarked(key: Key, items: readonly Item[]): readonly Item[] {
    const { program, contract } = this.pass;
    return placeMarked(
      program.ownPlaces[keyPlace(key)]?.kind,
      () => keyStepsIn(contract, key),
      items,
    );
  }

  /**
   * `keyItems` before its mark under a test (`#keyReadOf`), every read of a key, narrowed or not, marked where the key's
   * root is a parameter without a written type (`#parameterMarked`); a guardable read's outside unknown settled by its
   * root's receiving decision (`#receivingItems`).
   */
  *#keyRead(
    key: CanonicalKey,
    node: FlowNode | null,
    before: boolean,
  ): Work<{
    readonly items: readonly Item[];
    readonly def: Definition | null;
    readonly guardable: boolean;
  }> {
    const read = yield* this.#keyReadOf(key, node, before);
    const items =
      node !== null && read.guardable ? yield* this.#receivingItems(key, read.items) : read.items;
    return { ...read, items: this.#parameterMarked(key, items) };
  }

  /** An unwritten binding's key whose scan's proof of a type-tested copy can be its domain (`receivingProof`). */
  public canProveReceivingDecision(key: CanonicalKey): boolean {
    const { program, guards } = this.pass;
    const root = keyPlace(key);
    const kind = program.ownPlaces[root]?.kind;
    return (
      !guards.testless &&
      kind?.kind === "binding" &&
      kind.declared === "let" &&
      writtenOf(kind) === null &&
      guards.narrowing.anyTypeTest()
    );
  }

  /** Such a root with one live store, its initializer, which a read of it takes that proof from (`#receivingItems`). */
  public canReadReceivingDecision(key: CanonicalKey): boolean {
    const { program, lists, definitions } = this.pass;
    if (key !== keyOf(keyPlace(key), []) || !this.canProveReceivingDecision(key)) return false;
    // (the stores a run can reach found once per key, so unreachable ones cost no read; a rejection ends a store's
    // liveness during the pass, so the live one is counted per read, stopping at a second)
    let reached = this.#reachedStores.get(key);
    if (reached === undefined) {
      const defs = definitions.byKey.get(key) ?? [];
      program.work.charge("checks", defs.length);
      reached = defs.filter((d) => program.live(d.node));
      this.#reachedStores.set(key, reached);
    }
    let store: Definition | null = null;
    for (const d of reached) {
      program.work.charge("checks");
      if (!lists.live(d)) continue;
      if (store !== null) return false;
      store = d;
    }
    return (
      store !== null &&
      store.kind === "whole" &&
      store.how === "initializer" &&
      store.value !== undefined
    );
  }

  /**
   * #4007 (report 53475 clause 4, ruling 55510): a read's outside unknown takes the kind a test's proof settles for its
   * root's one live initializer (`receivingProof`), where every kind beside it is that one; with two live stores or
   * more, the text or truth-value kind each store of outside data is checked against (`checkedReadProof`, #5272), `null`
   * beside it where that kind admits one.
   */
  *#receivingItems(key: CanonicalKey, items: readonly Item[]): Work<readonly Item[]> {
    const { program, guards, solver } = this.pass;
    if (
      guards.testless ||
      !items.some((item) => item.tag === "unknown") ||
      items.some(
        (item) =>
          item.tag === "unknown" && (item.reasons !== REASON.external || item.tested === true),
      )
    )
      return items;
    const { inferredProof, checkedRead } = this.pass.receivingDomain;
    let tag: ItemTag;
    let nullable = false;
    let checked = false;
    if (this.canReadReceivingDecision(key)) {
      const settled = inferredProof === null ? null : yield* solver.proven(inferredProof(key));
      if (settled === null || settled.open || settled.proof?.tag == null) return items;
      tag = settled.proof.tag;
    } else {
      if (checkedRead === null || !this.canProveReceivingDecision(key)) return items;
      const settled = yield* solver.proven(checkedRead(key));
      if (settled.open || settled.proof?.tag == null) return items;
      tag = settled.proof.tag;
      nullable = settled.proof.nullable;
      checked = true;
    }
    // (a checked read that may find no element stays raw, as at base: projected beside its `empty` mark, the route
    // refused a list's `first` after a `clear`)
    const kept = (item: Item): Item | null =>
      item.tag === "unknown" || (item.tag === "empty" && !checked) || item.tag === tag
        ? item
        : item.tag === "null" && nullable
          ? item
          : null;
    program.work.charge("mergeItems", items.length);
    const joined: Item[] = [];
    for (const item of items) {
      const found = kept(item);
      if (found === null) return items;
      if (found.tag !== "unknown") {
        joined.push(found);
        continue;
      }
      const { guarded: _guarded, proved: _proved, ...raw } = found;
      const settledAs = { ...raw, reasons: 0, context: null, fromExternal: true as const };
      if (nullable)
        joined.push({ ...settledAs, tag, cert: "pos" }, { ...settledAs, tag: "null", cert: "pos" });
      else joined.push({ ...settledAs, tag, cert: "def" });
    }
    return mergeItems(joined, program.scope);
  }

  /**
   * `keyItems` before both marks: the host or reference answer, the exact path's value at its definition (`def`, where
   * one answers) or its variable's written kind there (`writtenRead`), or the contract; `guardable` where the mark under
   * a test applies.
   */
  *#keyReadOf(
    key: CanonicalKey,
    node: FlowNode | null,
    before: boolean,
  ): Work<{
    readonly items: readonly Item[];
    readonly def: Definition | null;
    readonly guardable: boolean;
  }> {
    const { program, exact, contract } = this.pass;
    const at = joinParts(key, node?.id ?? "-", before ? 1 : 0);
    const route = (taken: ReadRoute): void => {
      // (a route's text charged where it is kept first; a written-union answer's, kept beside it, is the same text)
      if (!this.#routes.has(at)) keepText(program.work, at.length);
      this.#routes.set(at, taken);
    };
    const source = yield* this.keySource(key, node, before);
    if (source.kind !== "exact" && source.kind !== "inexact") route("contract");
    switch (source.kind) {
      case "stopped":
        return { items: STOPPED, def: null, guardable: false };
      case "host":
        return { items: hostAt(keyStepsIn(this.pass.contract, key)), def: null, guardable: false };
      case "handle":
        return { items: [makeItem(source.member)], def: null, guardable: false };
      case "reference":
        return { items: [OPAQUE_MEMBER], def: null, guardable: false };
      case "unplaced":
        return { items: yield* contract.contractOf(key), def: null, guardable: false };
      default:
        break;
    }
    if (source.kind === "exact") {
      const stored = yield* exact.defVal(source.def, source.rest);
      const written = yield* writtenRead(this.pass, key, source.def, source.rest, stored, node!);
      if (written === null) {
        const union = yield* writtenUnionRead(
          this.pass,
          key,
          source.def,
          source.rest,
          stored,
          node!,
        );
        if (union !== null) this.#writtenUnions.set(at, union);
      }
      route(written === null ? exact.defRoute(source.def, source.rest) : "contract");
      return { items: written ?? stored, def: source.def, guardable: true };
    }
    const items = yield* contract.contractRead(key, node!, source.word, source.later);
    route("contract");
    return { items, def: null, guardable: true };
  }

  /**
   * Where a read of `key` at `node` takes its value: the one decision `#keyReadOf` reads by and the presence walk
   * follows (`presenceOf`); `before`: a definition at `node` itself does not count.
   */
  public *keySource(key: CanonicalKey, node: FlowNode | null, before: boolean): Work<KeySource> {
    const { program, exact, contract, lists } = this.pass;
    // (a key whose decision stopped: its contract, `budget`, for every read, a narrowed one's input included:
    // `Contract.stop`)
    if (contract.keyStopped(key)) return { kind: "stopped" };
    if (program.isHost(keyPlace(key))) return { kind: "host" };
    if (yield* contract.refReceiver(key)) {
      // a handle's property of one type, read off a receiver whose decided kinds are handles but for `null`
      // (docs/specifications/type-inference-accepted-record/contract.md#r4-529)
      const member = yield* contract.handleMember(key);
      return member === undefined ? { kind: "reference" } : { kind: "handle", member };
    }
    if (node === null) return { kind: "unplaced" };
    const answer = exact.exactPath(contract.keyText(key), node, before);
    // (a loop's exit add: the loop ran only over a held iterable, and nothing between the add and the body's end may
    // change the collection: no own store or call event of the key, a call into a callable that stores it included)
    let loop = false;
    if ("def" in answer && answer.def.loop !== undefined) {
      const facts = answer.def.loop;
      loop =
        !(yield* this.#iterableHeld(facts)) ||
        facts.backs.some(
          (back) => lists.eventBetween(contract.keyText(key), answer.def.orig!.node, back) !== null,
        );
    }
    if ("def" in answer && !loop) return { kind: "exact", def: answer.def, rest: answer.rest };
    return {
      kind: "inexact",
      word: loop ? "loop" : "fail" in answer ? answer.fail : "loop",
      later: loop || ("fail" in answer && answer.later === true),
    };
  }

  /**
   * The narrowing a read takes, `null` for none. A read of a stable path at its own path (a binding's occurrence, or a
   * chain of its properties and indexes), stored or read by a consumer (#1073), takes the nearest narrowing definition
   * its node finds. A selection at any step
   * (`xs.first`, `rows[0].random`, `rs.first.f`, `rows.first.last`) reads its element's (#1073: an element's narrowing
   * proves its kinds, never its emptiness, which a selection's check asks of the owner), each selected owner's own
   * selection beside it (`#narrowedChain`); an iteration, a length or a member step answers by itself (a narrowing
   * proves kinds only). Once per read.
   */
  #narrowingOf(value: PlaceId): NarrowedRead | null {
    const known = this.#narrowings.get(value);
    if (known !== undefined) return known;
    const { program, guards } = this.pass;
    program.work.charge("eventSteps");
    let found: NarrowedRead | null = null;
    const outer = program.projOf.get(value);
    const read = outer === undefined ? (program.occNode.get(value) ?? null) : outer.node;
    const binding = read !== null && read.span !== null ? this.#stableBinding(value) : null;
    // (a root no test names is never narrowed: a program without a condition, a switch or an `and`/`or` makes no
    // narrowing definition and builds no narrowing index (#1251); else the index's lookup, the stored values and the
    // tested paths)
    if (binding !== null && !guards.testless && guards.narrowing.tests(binding)) {
      const g = guards.narrowing.nearestAt(read!);
      if (g !== null) {
        const { steps, root, node } = this.#chainOf(value);
        found = {
          g,
          read: read!,
          root,
          key: keptKey(program.work, binding, steps),
          node: program.occNode.get(root) ?? node,
        };
      }
    }
    this.#narrowings.set(value, found);
    return found;
  }

  /**
   * A consumer's read of a value at a path (#1073): a descendant demand (`${xs}` asks its element, `['element']`) takes
   * the narrowing of its whole path, as a read takes its own.
   */
  public *consumerItems(value: PlaceId, node: FlowNode | null, asked: Rest): Work<readonly Item[]> {
    if (!isSteps(asked) || asked.length === 0) return yield* this.valueItems(value, node, asked);
    const narrowed = this.#narrowingBelow(value, asked);
    if (narrowed === null) return yield* this.valueItems(value, node, asked);
    return yield* this.#narrowedBelow(value, node, narrowed);
  }

  /** A read's value below its path under the narrowing of that path (`consumerItems`), its demand once per path. */
  *#narrowedBelow(
    value: PlaceId,
    node: FlowNode | null,
    narrowed: NarrowedRead,
  ): Work<readonly Item[]> {
    if (!this.pass.solver.enterRead()) return STOPPED;
    try {
      const site = this.pass.program.ownPlaces[value]?.site ?? null;
      return yield {
        key: joinParts("vgb", value, narrowed.key, narrowed.node === null ? (node?.id ?? "-") : ""),
        kind: "value",
        file: site?.file ?? -1,
        offset: site?.start ?? -1,
        make: () => this.#narrowedChain(value, node, narrowed),
      };
    } finally {
      this.pass.solver.leaveRead();
    }
  }

  /**
   * Whether a narrowing may prove a kind: it or a test of its location around its operand, in turn, is a type test
   * (`is T`) of the path itself; null tests and negative tests prove none, and leave the proof of a test around them
   * (V30 §13). One charged step per test on the chain.
   */
  #mayProve(g: Narrowing): boolean {
    const { guards } = this.pass;
    if (!guards.narrowing.typeTests(g.path.root)) return false;
    // (each test's answer once: k reads under a chain of t tests walk it once, never k times, #3844)
    const walked: Narrowing[] = [];
    let answer = false;
    for (let at: Narrowing | null = g; at !== null;) {
      this.pass.program.work.charge("eventSteps");
      const known = this.#proving.get(at);
      if (known !== undefined) {
        answer = known;
        break;
      }
      walked.push(at);
      if (at.form.kind === "is") {
        answer = true;
        break;
      }
      const prior: Narrowing | null = guards.narrowing.nearest(at.location, at.input);
      at = prior === at ? null : prior;
    }
    for (const at of walked) {
      this.pass.program.work.charge("eventSteps");
      this.#proving.set(at, answer);
    }
    return answer;
  }

  /**
   * Whether a narrowing, or a test around its operand that it composes (`#underPrior`), in turn, is a null test that
   * leaves `null` (V30 §13). Each test's answer once (#3844).
   */
  #nullTested(g: Narrowing): boolean {
    const { guards } = this.pass;
    const typeTested = guards.narrowing.typeTests(g.path.root);
    const walked: Narrowing[] = [];
    let answer = false;
    for (let at: Narrowing | null = g; at !== null;) {
      this.pass.program.work.charge("eventSteps");
      const known = this.#nullTests.get(at);
      if (known !== undefined) {
        answer = known;
        break;
      }
      walked.push(at);
      if (!typeTested && at.form.kind !== "is-not") break;
      const prior: Narrowing | null = guards.narrowing.nearest(at.location, at.input);
      at = prior === at ? null : prior;
    }
    for (let index = walked.length - 1; index >= 0; index -= 1) {
      this.pass.program.work.charge("eventSteps");
      answer ||= walked[index]!.form.kind === "null";
      this.#nullTests.set(walked[index]!, answer);
    }
    return answer;
  }

  /**
   * A stored value's items at a path below its destination, as admission reads them: a demand below a read takes the
   * narrowing of its whole path, as a consumer's does (`consumerItems`, #3844), where a type test names the read's
   * binding; a cursor's span stands as asked. For a copy's facts (`occurrence`, `copyFacts`), what a test proves along
   * the copies and cells reaching the read where no test of its own path does (#4006, design round 1, clause 3).
   */
  public *storedItems(
    value: PlaceId,
    node: FlowNode | null,
    asked: Rest,
    occurrence = false,
  ): Work<readonly Item[]> {
    const { guards } = this.pass;
    const binding = guards.testless ? null : this.#stableBinding(value);
    const steps =
      binding === null || !guards.narrowing.typeTests(binding)
        ? null
        : isSteps(asked)
          ? asked
          : asked.kind === "steps"
            ? asked.steps()
            : null;
    const narrowed =
      steps === null || steps.length === 0 ? null : this.#narrowingBelow(value, steps);
    const own =
      narrowed === null
        ? yield* this.valueItems(value, node, asked)
        : yield* this.#narrowedBelow(value, node, narrowed);
    // (#4006: no test of the read's own path: what one proves along the copies and cells reaching it, where that
    // completes the read's own answer, `completes`)
    const along =
      !occurrence || narrowed !== null || guards.testless
        ? null
        : yield* this.proofAlong(
            value,
            isSteps(asked) ? asked : asked.kind === "steps" ? asked.steps() : null,
          );
    const items =
      along !== null && completes(own, along, this.pass.program.work)
        ? carriedKinds(along, this.pass.program.work)
        : own;
    // Only a whole stored list can use a contract element kind as its domain. Its root answer must agree across
    // alternatives, including choices or operations above a contract read. Presence keeps its ordinary answer.
    const kinds = items.filter((item) => item.tag !== "empty");
    if (
      kinds.length !== 1 ||
      kinds[0]!.domainOnly !== true ||
      kinds[0]!.guarded === true ||
      items.some((item) => item.tag === "empty" && item.declared !== true)
    )
      return items;
    const at = restRef(this.pass.contract, asked);
    if (at.length !== 1 || at.at(0) !== "element") return items;
    const roots = yield* this.valueItems(value, node, []);
    this.pass.program.work.charge("invSteps", roots.length + 1);
    if (
      roots.length === 0 ||
      roots.some((root) => root.tag !== "list" || root.declaredList !== kinds[0]!.tag)
    )
      return items;
    return items.map((item) => (item.tag === "empty" ? item : { ...item, cert: "def" as const }));
  }

  public *copyFacts(
    value: PlaceId,
    at: FlowNode,
    path: Rest,
    projected: TypeTerm,
    inherited: Key | null,
    /** A removal's element decides the copy: its receiver's selection, read as the twin's (ruling 50642). */
    removed: RemovedRead | null = null,
  ): Work<{ term: TypeTerm; items: readonly Item[] }> {
    const { program, contract } = this.pass;
    // (a removal's holder reads what its selection twin reads too, the receiver's element there, #4615, ruling 50642)
    const own = yield* this.storedItems(value, at, path, true);
    const items =
      removed === null
        ? own
        : [...own, ...(yield* this.storedItems(removed.value, removed.node, removed.rest))];
    if (inherited === null) return { term: projected, items };
    const domain = yield* contract.contractOf(inherited);
    program.work.charge("checks", items.length + domain.length);
    const numeric = projected.kind === "atom" && projected.name === "integer";
    let term: TypeTerm =
      numeric && holdsNumber(domain) ? { kind: "atom", name: "number" } : projected;
    if (!typeTags(term).includes("null") && domain.some((item) => item.tag === "null"))
      term = { kind: "union", members: [term, { kind: "atom", name: "null" }] };
    return { term, items };
  }

  /** The receiver of an `intersection` or `difference`, whose elements the result copies; else `null`. */
  public copyReceiver(value: PlaceId): PlaceId | null {
    const operation = this.pass.program.opOf.get(value);
    if (operation?.kind !== "operation" || operation.contract.family !== "method") return null;
    const name = operation.contract.name;
    return name === "intersection" || name === "difference" ? operation.receiver : null;
  }

  /**
   * A token for a read's indexed narrowing at a path, `null` for none, also where it proves no kind (`provedItems`): the
   * narrowing's site, which fixes the tests around it that it composes (`#underPrior`), and the read's mark there
   * (`#answerMark`), so two reads of one source prove alike only under one test with one environment, and a write
   * between them parts them (#3844, `keyIdentityWork`).
   */
  public provingTest(value: PlaceId, steps: Steps): string | null {
    const narrowed =
      steps.length === 0 ? this.#narrowingOf(value) : this.#narrowingBelow(value, steps);
    if (narrowed === null) return null;
    const { g } = narrowed;
    const { program } = this.pass;
    return keptParts(
      program.work,
      g.location,
      program.position(g.node),
      this.#answerMark(narrowed),
    );
  }

  /**
   * What a read's narrowing proves at a path: its narrowed answer (`consumerItems`'s) where a type test proved every
   * kind it holds; else under a null test (`#nullTested`) what it holds where that names its kinds (V30 §§12–13, ADR
   * 0021 rule 5.2, #4917, #4951), but not an `integer` into a `number` place (#5060); else `null`, the key's contract,
   * marked as a guarded read's is. Asked only where a test names the read's binding.
   */
  public *provedItems(value: PlaceId, steps: Steps): Work<readonly Item[] | null> {
    const narrowed =
      steps.length === 0 ? this.#narrowingOf(value) : this.#narrowingBelow(value, steps);
    if (narrowed === null) return null;
    const nullTest = this.#nullTested(narrowed.g);
    if (!nullTest && !this.#mayProve(narrowed.g)) return null;
    const items =
      steps.length === 0
        ? yield* this.valueItems(value, null, [])
        : yield* this.#narrowedBelow(value, null, narrowed);
    // (no kind yet, a provisional answer in a cycle, takes the proof's route too, #2764)
    const held = withoutEmpty(items);
    if (held.every((item) => item.proved === true)) return items;
    if (!nullTest) return null;
    // An `unknown` does not say whether the assigned value's `null` was admitted or excluded before the read (#5071)
    this.pass.program.work.charge("mergeItems", held.length);
    if (held.some((item) => item.tag === "unknown")) return null;
    const numeric =
      held.some((item) => item.tag === "integer") &&
      holdsNumber(yield* this.pass.contract.contractOf(narrowed.key));
    return numeric ? null : items;
  }

  /**
   * The narrowing a consumer's descendant demand of a read takes: the nearest narrowing definition of the read's path
   * and the steps below it, asked only where a test names the read's binding, once per read and path, its key made
   * kept.
   */
  #narrowingBelow(value: PlaceId, rest: Steps): NarrowedRead | null {
    const { program, guards } = this.pass;
    program.work.charge("eventSteps");
    const outer = program.projOf.get(value);
    const read = outer === undefined ? (program.occNode.get(value) ?? null) : outer.node;
    if (read === null || read.span === null || guards.testless) return null;
    const binding = this.#stableBinding(value);
    if (binding === null || !guards.narrowing.tests(binding)) return null;
    const { steps: path, root: at, node } = this.#chainOf(value);
    for (let index = 0; index < rest.length; index += 1) {
      program.work.charge("eventSteps");
      path.push(rest.at(index)!);
    }
    const key = keptKey(program.work, binding, path);
    let byKey = this.#narrowingsBelow.get(value);
    const known = byKey?.get(key);
    if (known !== undefined) return known;
    // (a member's name below the read is its receiver's property where the pass's table owns it there, #3979)
    const above = path.length - rest.length;
    const g = guards.narrowing.nearestAt(read, rest, (index) =>
      program.ownsAt(binding, path, above + index),
    );
    const found: NarrowedRead | null =
      g === null ? null : { g, read, root: at, key, node: program.occNode.get(at) ?? node };
    if (byKey === undefined)
      this.#narrowingsBelow.set(value, (byKey = Retained.map("Values.#narrowingsBelow[]")));
    byKey.set(key, found);
    return found;
  }

  /**
   * #4440: the read node of a place whose binding a test names, or one a whole store copies a tested binding into
   * (#4545, `#copyTargets`), the proof query's read (`provedAllowed`, `provedThrough`), else `null`: asked before the
   * solver's demand, so a read that gate refuses costs no demand.
   */
  public provedRead(value: PlaceId): FlowNode | null {
    const { program, guards } = this.pass;
    const outer = program.projOf.get(value);
    const read = outer === undefined ? (program.occNode.get(value) ?? null) : outer.node;
    if (read === null || read.span === null || guards.testless) return null;
    const binding = this.#stableBinding(value);
    return binding === null ||
      !(guards.narrowing.tests(binding) || this.#copyTargets().has(binding))
      ? null
      : read;
  }

  /**
   * #4545: the bindings a whole store or `let` copies a tested binding's read into (`saved = n`, `n` tested), once: a
   * read of one may be proved through its copy (`provedThrough`).
   */
  #copyTargets(): ReadonlyMap<PlaceId, true> {
    if (this.#copies.has(-1)) return this.#copies;
    const { program, guards, definitions } = this.pass;
    for (const defs of definitions.byKey.values())
      for (const d of defs) {
        program.work.charge("eventSteps");
        if (d.kind !== "whole" || d.value === undefined || d.path.length > 0) continue;
        const source = this.#stableBinding(d.value);
        if (source !== null && guards.narrowing.tests(source))
          this.#copies.set(keyPlace(d.key), true);
      }
    this.#copies.set(-1, true);
    return this.#copies;
  }

  /**
   * #4006: what a type test proves of a read's value at `below`, at its own fixed or held selectors (a path of
   * properties its own narrowing answers), followed along the supplying edge on each live way to a read a test names
   * (`ProofTransport`; V30 §§12–13, r4-472), less what the null and negative tests on each read's chain exclude
   * (`#filtered`); `null` where what it carries is no single family without `null` (`decides`; #4903, #4029).
   */
  public *proofAlong(value: PlaceId, below: Steps | null): Work<readonly Item[] | null> {
    const { guards } = this.pass;
    if (guards.testless || below === null || !guards.narrowing.anyTypeTest()) return null;
    this.pass.program.work.charge("eventSteps");
    const { transport } = guards.narrowings(this.pass);
    const read = transport.readNode(value);
    const carried = read === null ? null : transport.carry(read, below);
    if (read === null || carried === null) return null;
    const selected = carried.steps.some(
      (step) => step.kind === "fixed" || step.kind === "variable",
    );
    this.pass.program.work.charge("eventSteps", carried.steps.length);
    const items = yield* this.#alongFrom(value, read, carried, selected);
    const kinds = withoutEmpty(items);
    return decides(kinds, this.pass.program.work) ? items : null;
  }

  /** Whether an index read's own literal cell may answer for it (`indexedCell`): a sliced program with a type test. */
  public canReadIndexedCell(value: PlaceId): boolean {
    const { program, guards } = this.pass;
    return (
      program.leftSlice !== undefined &&
      !guards.testless &&
      program.projOf.get(value)?.step.op === "index" &&
      guards.narrowing.anyTypeTest()
    );
  }

  /**
   * The evaluated operand where only a proved kind beside an unknown would supply the aggregate answer; asked at a
   * selection's outermost index (one whose next step selects no element), whose supply walks every literal cell inside.
   */
  public *indexedCell(
    value: PlaceId,
    below: Steps,
    aggregate: readonly Item[],
  ): Work<{ readonly value: PlaceId; readonly read: FlowNode } | null> {
    if (below.length === 0 || below.at(0) === "element" || !this.canReadIndexedCell(value))
      return null;
    const { program, guards } = this.pass;
    program.work.charge("eventSteps");
    let unknown = false;
    let proved = false;
    for (const item of aggregate) {
      program.work.charge("eventSteps");
      if (item.tag === "empty") continue;
      if (item.tag === "unknown") unknown = true;
      else if (item.proved === true) proved = true;
      else return null;
    }
    if (!unknown || !proved) return null;
    const { transport } = guards.narrowings(this.pass);
    const read = transport.readNode(value);
    const carried = read === null ? null : transport.carry(read, below);
    if (
      read === null ||
      carried === null ||
      carried.steps.length !== below.length + 1 ||
      writtenOf(program.place(carried.root).kind) !== null
    )
      return null;
    const edge = yield* transport.supply(carried, read, true);
    return edge?.kind === "read" && edge.indexedCellRest === below.length ? edge : null;
  }

  /**
   * `proofAlong` from one read of `carried`: its demand, an unproved item where nothing proves a kind; without `own`,
   * only what its supplying edges carry, the read's own type test being its caller's.
   */
  *#alongFrom(value: PlaceId, read: FlowNode, carried: Carried, own = true): Work<readonly Item[]> {
    const { program, guards } = this.pass;
    program.work.charge("eventSteps");
    const site = program.ownPlaces[value]?.site ?? null;
    return yield {
      key: joinParts(
        own ? "pa" : "pb",
        value,
        read.id,
        guards.narrowings(this.pass).transport.text(carried),
      ),
      kind: "value",
      file: site?.file ?? -1,
      offset: site?.start ?? -1,
      make: () => this.#alongMade(value, read, carried, own),
    };
  }

  /**
   * `#alongFrom`'s demand: the read's own type test of its exact path, else what its supplying edges carry, filtered
   * by the null or negative tests on the read's chain (`#filtered`).
   */
  *#alongMade(
    value: PlaceId,
    read: FlowNode,
    carried: Carried,
    own: boolean,
  ): Work<readonly Item[]> {
    const { program, guards } = this.pass;
    program.work.charge("eventSteps");
    if (own && guards.narrowing.typeTests(carried.root)) {
      const proved = yield* this.#provedOn(value, read, {
        root: carried.root,
        steps: carried.steps,
      });
      if (proved !== null) return proved;
    }
    return yield* this.#filtered(read, carried, yield* this.#supplied(carried, read, true));
  }

  /**
   * `items` less what each null or negative test of `path` that still answers `read` excludes, the nearest and those
   * around its input out to a type test, not an `and`'s earlier operand (#4903; r4-462); a store replacing the path
   * between ends one (`holds`).
   */
  *#filtered(read: FlowNode, path: StablePath, items: readonly Item[]): Work<readonly Item[]> {
    const { program, guards } = this.pass;
    program.work.charge("eventSteps");
    if (items === UNPROVED || !guards.narrowing.tests(path.root)) return items;
    const { events } = guards.narrowings(this.pass);
    let kept = items;
    for (let g = guards.narrowing.nearestOf(path, read); g !== null && g.form.kind !== "is";) {
      program.work.charge("eventSteps");
      const { form } = g;
      if ((yield* events.holds(g, read, null)) === null)
        kept = narrowedItems(form, kept, program.scope, undefined);
      const prior: Narrowing | null = guards.narrowing.nearest(g.location, g.input);
      g = prior === g ? null : prior;
    }
    return kept;
  }

  /**
   * What the supplying edges of `carried` at `node` carry (`ProofTransport.supply`): the read's along an edge; a join's
   * ways' united, each way's its own demand, where every way proves; an unproved item for anything else.
   */
  *#supplied(carried: Carried, node: FlowNode, before: boolean): Work<readonly Item[]> {
    const { program, guards } = this.pass;
    program.work.charge("eventSteps");
    const { transport } = guards.narrowings(this.pass);
    const supply = yield* transport.supply(carried, node, before);
    if (supply === null) return UNPROVED;
    if (supply.kind === "read")
      return yield* this.#alongFrom(supply.value, supply.read, supply.carried);
    const text = transport.text(supply.carried);
    const united: Item[] = [];
    for (const way of supply.ways) {
      program.work.charge("eventSteps");
      const items: readonly Item[] = yield {
        key: joinParts("pw", way.id, text),
        kind: "value",
        file: way.file,
        offset: -1,
        make: () => this.#supplied(transport.onWay(supply.carried, way), way, false),
      };
      const kinds = withoutEmpty(items);
      if (kinds.length === 0 || kinds.some((item) => item.proved !== true)) return UNPROVED;
      program.work.charge("eventSteps", items.length);
      united.push(...items);
    }
    return mergeItems(united, program.scope);
  }

  /** What the nearest test of `path` at `read` proves of `value` (as `provedItems` does), else `null`. */
  *#provedOn(value: PlaceId, read: FlowNode, path: StablePath): Work<readonly Item[] | null> {
    const { program, guards } = this.pass;
    const g = guards.narrowing.nearestOf(path, read);
    if (g === null || !this.#mayProve(g)) return null;
    const { root, node } = this.#chainOf(value);
    const narrowed: NarrowedRead = {
      g,
      read,
      root,
      key: pathKey(path, program.work),
      node: program.occNode.get(root) ?? node,
    };
    const site = program.ownPlaces[value]?.site ?? null;
    const items: readonly Item[] = yield {
      key: joinParts("vga", value, g.location, read.id),
      kind: "value",
      file: site?.file ?? -1,
      offset: site?.start ?? -1,
      make: () => this.#narrowedChain(value, null, narrowed),
    };
    return withoutEmpty(items).every((item) => item.proved === true) ? items : null;
  }

  /** A read's chain of projections down to its root. */
  #chainOf(value: PlaceId): {
    readonly steps: string[];
    readonly root: PlaceId;
    readonly node: FlowNode | null;
  } {
    const { program } = this.pass;
    const steps: string[] = [];
    let at = value;
    let node: FlowNode | null = null;
    for (let projection = program.projOf.get(value); projection !== undefined;) {
      program.work.charge("eventSteps");
      steps.push(projection.step.key);
      node = projection.node ?? node;
      at = projection.owner;
      projection = program.projOf.get(at);
    }
    return { steps: steps.reverse(), root: at, node };
  }

  /** `#stableBinding`, for the proof query (`narrowing/proof-query.ts`). */
  public stableBinding(value: PlaceId): PlaceId | null {
    return this.#stableBinding(value);
  }

  /**
   * The binding by which a place's chain of projections takes its narrowing, where no step answers by itself (a loop's
   * visit, a length or a member step), `null` for none: one memo per place, each projection step walked charged once, so
   * the prefixes of one chain, each a read of its own (`#narrowedChain`'s owners), walk it once together (#1742).
   */
  #stableBinding(value: PlaceId): PlaceId | null {
    const { program } = this.pass;
    const pending: PlaceId[] = [];
    let at = value;
    let known = this.#bindings.get(at);
    while (known === undefined) {
      const projection = program.projOf.get(at);
      if (projection === undefined) {
        known = program.occurrenceOf.get(at) ?? null;
        break;
      }
      program.work.charge("eventSteps");
      const step = projection.step;
      // (a loop's visit, `iteration` or a pair loop's `entry`, selects anew each round: no path, V30 §13, #3839)
      if (
        step.op === "iteration" ||
        step.op === "entry" ||
        step.op === "length" ||
        membersStep(step)
      ) {
        known = null;
        break;
      }
      pending.push(at);
      at = projection.owner;
      known = this.#bindings.get(at);
    }
    this.#bindings.set(at, known);
    for (const place of pending) this.#bindings.set(place, known);
    return known;
  }

  /**
   * A read that takes its narrowing definition G (`g`): where G holds, G's items under the read's own word, or, where
   * the exact path's definition D reaches the read, D's value (after G's entry: a preserving store there, the read's
   * nearest candidate) or D's value filtered by G's form (before it); where G fails, the read without G, marked as a
   * read under a test of its key is (`keyItems`). A demand per read. The read, G's items and whether G holds
   * (`NarrowingEvents.holds`) are always asked, so what it reads never depends on what they answer. G's kinds never
   * wait on the read's own component (`narrowingValue`); were they still being solved, whether G holds would be asked
   * with no preserving store, the conservative answer.
   */
  *#narrowedRead(narrowed: NarrowedRead, node: FlowNode | null): Work<readonly Item[]> {
    const { program, contract, guards, solver } = this.pass;
    const { g, root, key } = narrowed;
    const at = narrowed.node ?? node;
    const read = yield* this.#keyRead(contract.canonicalKey(key), at, false);
    const items = yield* this.narrowingValue(g);
    const kinds =
      solver.answer(narrowingKey(g)) === undefined
        ? null
        : withoutEmpty(items).map((item) => item.tag);
    const fails = yield* guards.narrowings(this.pass).events.holds(g, narrowed.read, kinds);
    // (a definition after G's entry that reaches the read answers it, whether G holds or a later event failed it: the
    // nearest candidate, #1073)
    if (read.def !== null && program.dom.dominates(g.node, read.def.node))
      return contract.entered(root, read.items);
    // (a check on every route that the compiler cannot keep names what dropped it, the failing event's word, V30 §13)
    if (fails !== null) {
      const worded = read.items.map((item): Item =>
        item.tag === "empty"
          ? item
          : {
              ...item,
              context: fails,
              // (the test removes this kind where it holds: a check of the needed form the compiler cannot keep)
              ...(kinds !== null && !kinds.includes(item.tag) ? { tested: true as const } : {}),
            },
      );
      return contract.entered(
        root,
        read.guardable && guards.narrowed(key, at!) ? marked(worded) : worded,
      );
    }
    // (an exact definition before G's entry is the value G tested, under the tests around G's operand, filtered by G's
    // form)
    if (read.def !== null)
      return contract.entered(
        root,
        narrowedItems(
          g.form,
          yield* this.#underPrior(g, read),
          program.scope,
          this.#testSpelling(g.form),
        ),
      );
    // (G holds and no definition answers the read: G's kinds under the one word the read without G names, since a
    // test that holds removes kinds, not the read's cause (#2024); a read with no word, or several, leaves G's items:
    // several is data from outside the script beside a store, and that data, which may itself be empty, is the cause)
    const worded = read.items.filter((item) => item.tag !== "empty" && item.context !== null);
    const word = worded[0]?.context ?? null;
    if (word === null || worded.some((item) => item.context !== word))
      return contract.entered(root, items);
    // (the word through r4-457's one helper, as everywhere: nothing else makes G's items carry the read's reasons)
    return contract.entered(
      root,
      items.map((item): Item =>
        item.tag === "empty" ? item : { ...item, context: reasonsWord(item.reasons, word) },
      ),
    );
  }

  /**
   * A narrowing definition G's items: its key read at its input (the exact path's definition value at the test, else
   * the contract; unmarked, no other narrowing), filtered by its form; a definition inside a
   * loop around the test is read as the contract, since its value may read the loop's own narrowings (through a store
   * of the loop, by copies), so G's kinds never wait on the component they decide, and a read the definition still
   * reaches filters its value itself (`#narrowedRead`).
   */
  public *narrowingValue(g: Narrowing): Work<readonly Item[]> {
    return yield {
      key: narrowingKey(g),
      kind: "value",
      file: g.input.file,
      offset: g.input.span?.start.offset ?? -1,
      make: () => this.#narrowingMade(g),
    };
  }

  /** The demand of `narrowingValue`. */
  *#narrowingMade(g: Narrowing): Work<readonly Item[]> {
    const { program, contract, exact } = this.pass;
    // (the contract chosen before any definition's value is asked: asking it would make G wait on it)
    const loopDefinition =
      g.input.loops.length > 0 &&
      !program.isHost(keyPlace(g.key)) &&
      !(yield* contract.refReceiver(g.key)) &&
      "def" in exact.exactPath(g.key, g.input);
    if (loopDefinition)
      return narrowedItems(
        g.form,
        yield* contract.contractOf(g.key),
        program.scope,
        this.#testSpelling(g.form),
      );
    const read = yield* this.#keyRead(contract.canonicalKey(g.key), g.input, false);
    return narrowedItems(
      g.form,
      yield* this.#underPrior(g, read),
      program.scope,
      this.#testSpelling(g.form),
    );
  }

  /**
   * A test's operand read under the test of its location around it, `prior`'s value, where that one holds at the
   * operand and no definition after its entry answers the read (V30 §13: after `s is string`, `s != null` tests a
   * text), else the read as it is. `prior`'s value composes the tests around it in turn.
   */
  *#underPrior(
    g: Narrowing,
    read: { readonly items: readonly Item[]; readonly def: Definition | null },
  ): Work<readonly Item[]> {
    const { program, guards, solver } = this.pass;
    // (only a type test proves a kind: where none names the path's root, the read stands as it is, but for a negative
    // test inside a null test, which keeps that test's `null` where it still holds, #4917)
    if (
      !guards.narrowing.typeTests(g.path.root) &&
      !(g.form.kind === "is-not" && this.#nullTested(g))
    )
      return read.items;
    const prior = guards.narrowing.nearest(g.location, g.input);
    if (prior === null || prior === g) return read.items;
    if (read.def !== null && program.dom.dominates(prior.node, read.def.node)) return read.items;
    const items = yield* this.narrowingValue(prior);
    const kinds =
      solver.answer(narrowingKey(prior)) === undefined
        ? null
        : withoutEmpty(items).map((item) => item.tag);
    return (yield* guards.narrowings(this.pass).events.holds(prior, g.input, kinds)) === null
      ? items
      : read.items;
  }

  /**
   * What a read's answer takes from its narrowing, for the value classes that share answers: nothing for a read that
   * takes none; else its narrowing's environment (`NarrowingEvents.environment`: two reads with one answer it alike)
   * and its type test's spelling (`spellingIdentity`, read once per form: two tests of one kinds in two written orders
   * give two answers, #1558).
   */
  public narrowingMark(value: PlaceId): string {
    const narrowed = this.#narrowingOf(value);
    return narrowed === null ? "" : `n${this.#answerMark(narrowed)}`;
  }

  /** A narrowed read's environment (`NarrowingEvents.environment`) and its type test's spelling (`narrowingMark`). */
  #answerMark(narrowed: NarrowedRead): string {
    const environment = this.pass.guards
      .narrowings(this.pass)
      .events.environment(narrowed.g, narrowed.read);
    const spelling = spellingIdentity(this.#testSpelling(narrowed.g.form));
    return spelling === "" ? environment : `${environment}~${spelling}`;
  }

  /**
   * The written-union answer recorded at a read of a variable's whole value (`writtenUnionRead`), its items asked
   * first; else `null`.
   */
  public writtenUnionAt(value: PlaceId, node: FlowNode): readonly Item[] | null {
    const { program, contract } = this.pass;
    const binding = program.occurrenceOf.get(value);
    if (binding === undefined) return null;
    const at = program.occNode.get(value) ?? node;
    return (
      this.#writtenUnions.get(joinParts(contract.canonicalKey(keyOf(binding, [])), at.id, 0)) ??
      null
    );
  }

  /**
   * The route the value of a place at a node took at a path, read from the routes recorded as it was answered (its
   * items are asked first).
   */
  public valueRoute(value: PlaceId, node: FlowNode | null, rest: readonly string[]): ReadRoute {
    const { program, contract } = this.pass;
    // (a key in its identity: a wrapper family's text read as its cursor)
    const recorded = (key: Key, at: FlowNode | null): ReadRoute =>
      this.#routes.get(joinParts(contract.canonicalKey(key), at?.id ?? "-", 0)) ?? "exact";
    const above: string[] = [];
    let at = node;
    for (let projection = program.projOf.get(value); projection !== undefined;) {
      if (projection.step.op === "iteration") return "exact";
      above.push(projection.step.key);
      at = projection.node ?? at;
      value = projection.owner;
      projection = program.projOf.get(value);
    }
    const path = above.length === 0 ? rest : joinSteps(above.reverse(), rest);
    if (program.speakerPlaces.has(value) || program.isHost(value)) return "contract";
    const binding = program.occurrenceOf.get(value);
    if (binding !== undefined)
      return recorded(keyOf(binding, path), program.occNode.get(value) ?? at);
    const site = this.pass.invocations.site(value);
    if (site !== undefined)
      return recorded(keyOf(this.pass.invocations.resultPlace(site), path), site.node ?? at);
    if (program.opOf.has(value)) return "exact";
    if (program.hasOf.has(value) || program.cellOwner.has(value))
      return contract.literalRoute(value, path, at);
    return recorded(keyOf(value, path), at);
  }

  /**
   * For a loop's exit add (`ForLoopFacts`): whether the loop's iterable holds an element at the loop's entry, by the
   * contract or by the exact value, as a selection's non-emptiness is tested.
   */
  *#iterableHeld(facts: ForLoopFacts): Work<boolean> {
    const { contract } = this.pass;
    const elements = yield* contract.contractOfValueAt(facts.value, ["element"]);
    if (
      elements.length > 0 &&
      !elements.some((item) => item.tag === "empty") &&
      !(yield* contract.contractOfValue(facts.value)).some((item) => item.tag === "unknown")
    )
      return true;
    const read = yield* this.valueItems(facts.value, facts.node, ["element"]);
    return (
      withoutEmpty(read).length > 0 &&
      !read.some((item) => item.tag === "empty") &&
      !(yield* this.valueItems(facts.value, facts.node, [])).some((item) => item.tag === "unknown")
    );
  }

  /**
   * What a computed value's exact answer rests on beside its operands, as a part of its class
   * (`Contract.classOf`): a `get`'s whether its default runs, and alone (`getProof`), an `otherwise`'s whether its
   * fallback runs only where the left is null; each at the operation's own node, so where it has none, or for any other
   * value, `null`.
   */
  public proofOf(value: PlaceId): string | null {
    const { program } = this.pass;
    const c = program.opOf.get(value);
    const at = c === undefined ? null : program.exprAt(c.site);
    if (at === null || c === undefined) return null;
    if (c.kind === "get") {
      const { reached, only } = getProof(program, c, at);
      return `${reached ? "r" : ""}${only ? "o" : ""}`;
    }
    if (c.kind !== "fallback") return null;
    const rightAt = program.exprAt(program.ownPlaces[c.right]?.site ?? c.site);
    return rightAt === null
      ? "-"
      : program.flow.predecessors(at).length === 1 && program.flow.predecessors(at)[0] === rightAt
        ? "d"
        : "";
  }

  /** The value of a place at a node, read at the path `asked` below it (steps, or a cursor's path or span). */
  public valueItems(value: PlaceId, node: FlowNode | null, asked: Rest): Work<readonly Item[]> {
    if (!isSteps(asked) && asked.kind === "span")
      return this.#valueItemsAt(value, node, asked.id());
    const rest = isSteps(asked) ? asked : asked.steps();
    if (
      rest.length > 0 &&
      positions() &&
      !someStep(rest, (step) => !propertyOnly(step)) &&
      this.#rooted(value, rest.at(0)!)
    )
      return this.#positioned(value, node, rest);
    return this.#through(value, node, rest, 0);
  }

  /**
   * Whether a value's read at a path of property steps stands at a position (`#position`): a read, a literal, or a chain
   * of property reads of a read, whose first step passes a wrapper (`Contract.wrapperHop`, `Contract.literalHop`); a
   * read through no wrapper is its own read.
   */
  #rooted(value: PlaceId, first: string): boolean {
    const { program, contract } = this.pass;
    if (program.occurrenceOf.has(value)) return contract.wrapperHop(value, first) !== null;
    if (program.hasOf.has(value)) return contract.literalHop(value, first) !== null;
    const chain = contract.chainOf(value);
    return chain !== null && contract.wrapperHop(chain.root, chain.first) !== null;
  }

  /**
   * A value's read at a path with its position (`#position`'s proof), `null` where it stands at none (a read through
   * no wrapper, outside positions).
   */
  public *valuePosition(
    value: PlaceId,
    node: FlowNode | null,
    rest: readonly string[],
  ): Work<{ readonly items: readonly Item[]; readonly proof: Position | null }> {
    if (
      rest.length > 0 &&
      positions() &&
      rest.every(propertyOnly) &&
      this.#rooted(value, rest[0]!)
    ) {
      const { items, proof } = yield* this.pass.solver.proven(
        this.#position(value, node, this.pass.contract.pathIdOf(rest)),
      );
      return { items, proof: proof instanceof Position ? proof : null };
    }
    return { items: yield* this.#through(value, node, rest, 0), proof: null };
  }

  /** `valuePosition` at the path of a path id (a decided cursor's), from the arena's metadata. */
  public *valuePositionAt(
    value: PlaceId,
    node: FlowNode | null,
    path: number,
  ): Work<{ readonly items: readonly Item[]; readonly proof: Position | null }> {
    const { contract } = this.pass;
    if (
      path > 0 &&
      positions() &&
      contract.pathProperties[path]! &&
      this.#rooted(value, contract.pathFirstSteps[path]!)
    ) {
      const { items, proof } = yield* this.pass.solver.proven(this.#position(value, node, path));
      return { items, proof: proof instanceof Position ? proof : null };
    }
    return {
      items: yield* this.#through(value, node, spanRef(contract, path).steps(), 0),
      proof: null,
    };
  }

  *#positioned(value: PlaceId, node: FlowNode | null, rest: Steps): Work<readonly Item[]> {
    // (a record's steps their path's own id)
    return yield this.#position(
      value,
      node,
      isPathSteps(rest) ? rest.path : this.pass.contract.pathIdOf(rest),
    );
  }

  /**
   * `valueItems` at the path of a path id (a decided cursor's path, or a span of it): positioned where its
   * steps are property steps and its first passes a wrapper, from the arena's metadata; else its steps made (uncharged,
   * as a caller's array was) for the read's own computation.
   */
  #valueItemsAt(value: PlaceId, node: FlowNode | null, path: number): Work<readonly Item[]> {
    const { contract } = this.pass;
    if (
      path > 0 &&
      positions() &&
      contract.pathProperties[path]! &&
      this.#rooted(value, contract.pathFirstSteps[path]!)
    )
      return this.#positionedAt(value, node, path);
    // (no position: its steps made through the charged boundary)
    return this.#through(value, node, spanRef(contract, path).steps(), 0);
  }

  *#positionedAt(value: PlaceId, node: FlowNode | null, path: number): Work<readonly Item[]> {
    return yield this.#position(value, node, path);
  }

  /**
   * A value at a node and a path of property steps as a demand that proves its position (`positions.ts`).
   */
  #position(value: PlaceId, node: FlowNode | null, path: number): ProofDemand<Proof> {
    const { contract, program } = this.pass;
    const site = program.ownPlaces[value]?.site ?? null;
    const key = joinParts("vq", value, node?.id ?? "-", path);
    return {
      key,
      kind: "value",
      file: site?.file ?? -1,
      offset: site?.start ?? -1,
      proves: true,
      make: () => {
        contract.remember(key);
        return this.#advance(value, node, path);
      },
    };
  }

  /**
   * A value's read one step below its parent's position. Where every receiver of the read's key on the way holds
   * no reference (`Contract.refReceiver`'s walk, step by step), a read past a wrapper or a literal's lone read is its
   * frontier's read at its path below, as one literal's alternatives with the outermost wrapper's writer (the wrapper's
   * lemma: `Contract.wrapperHop`); its frontier passes the next wrapper where it stands at one, a wrapper's read where
   * the exact path answers its key at the step from its declaration. A read through no wrapper, and wherever a receiver
   * fails, is the read's own computation from its root, which every read answers outside positions.
   */
  *#advance(value: PlaceId, node: FlowNode | null, path: number): Work<Proven<Proof>> {
    const { contract, program } = this.pass;
    const step = contract.pathLast(path);
    // (the read's own computation takes its path's steps, made where it runs: a position carries its path's id alone)
    const own = (): Work<readonly Item[]> =>
      this.#through(value, node, contract.pathSteps(path), 0);
    const from = yield* this.#positionOf(value, node, contract.pathParent(path));
    const hop =
      from !== null && from.rest === 0 ? yield* this.#hop(from.read, from.node, step) : null;
    if (from === null || (!from.hopped && hop === null))
      return { items: yield* own(), proof: UNPOSITIONED };
    const noRef =
      from.noRef &&
      (from.outer === null || !heldReference(yield* contract.receiverKinds(from.outer)));
    if (!noRef) return { items: yield* own(), proof: UNPOSITIONED };
    const items = from.hopped
      ? mergeItems(
          withWriter(
            alternatives(
              yield* this.#through(
                from.read,
                from.node,
                joinSteps(contract.pathSteps(from.rest), [step]),
                0,
              ),
              program.scope,
            ),
            from.writer,
          ),
          program.scope,
        )
      : yield* own();
    // (the receiver's key one step down in its identity: a wrapper's family's its cursor's child)
    const outer = from.outer === null ? null : contract.keptKeyBelowIn(from.outer, [step]);
    return {
      items,
      proof:
        hop === null
          ? new Position(
              from.read,
              contract.pathStep(from.rest, step),
              from.node,
              true,
              from.writer,
              true,
              false,
              outer,
            )
          : new Position(
              hop.read,
              0,
              hop.node,
              true,
              from.writer ?? hop.writer,
              true,
              false,
              outer ?? keptKey(program.work, program.occurrenceOf.get(hop.read)!, []),
            ),
    };
  }

  /**
   * A value's position at a path (`#advance`): a read's or a literal's own at no path, a property read's its owner's one
   * step down; else its demand's proof; `null` for any other value, and outside positions.
   */
  // DEPTH: two calls: the inner call's path is a nonzero path id, which takes the solver's branch
  *#positionOf(value: PlaceId, node: FlowNode | null, path: number): Work<Position | null> {
    const { program, solver, contract } = this.pass;
    if (!positions()) return null;
    if (path === 0) {
      const binding = program.occurrenceOf.get(value);
      if (binding !== undefined)
        return new Position(
          value,
          0,
          node,
          false,
          null,
          true,
          false,
          keptKey(program.work, binding, []),
        );
      if (program.hasOf.has(value)) return new Position(value, 0, node, false, null, true, false);
      const projection = program.projOf.get(value);
      if (projection === undefined || projection.step.op !== "property") return null;
      const step = projection.step.key;
      return yield* this.#positionOf(
        projection.owner,
        projection.node ?? node,
        contract.pathStep(0, step),
      );
    }
    const { proof } = yield* solver.proven(this.#position(value, node, path));
    return proof instanceof Position ? proof : null;
  }

  /**
   * The wrapper a value position's frontier passes at `step` (`#advance`): a literal's lone read there
   * (`Contract.literalHop`), read at the literal's node; or a read of a wrapper (`Contract.wrapperHop`) whose key at the
   * step the exact path answers from the wrapper's declaration, read at the node its literal reads it at.
   */
  *#hop(
    read: PlaceId,
    node: FlowNode | null,
    step: string,
  ): Work<{
    readonly read: PlaceId;
    readonly node: FlowNode | null;
    readonly writer: Writer | null;
  } | null> {
    const { program, contract, exact } = this.pass;
    if (program.hasOf.has(read)) {
      const lone = contract.literalHop(read, step);
      return lone === null ? null : { read: lone.read, node: lone.node ?? node, writer: null };
    }
    const binding = program.occurrenceOf.get(read);
    const hop = binding === undefined ? null : contract.wrapperHop(read, step);
    const at = program.occNode.get(read) ?? node;
    if (hop === null || at === null) return null;
    const answer = exact.exactPath(keyOf(binding!, [step]), at);
    if (!("def" in answer) || answer.def !== hop.decl || answer.rest.length !== 1) return null;
    return { read: hop.read, node: hop.node, writer: hop.writer };
  }

  /**
   * A value read along a path through a member a built-in value answers by itself, from the step `from` on, where the
   * path ends: at a literal or an operation. A dict's `values` is a new list of its values and its
   * `keys` one of text, as certain as the dict, either may hold none (no count proof, no `null`); a
   * temporal field or a calendar duration's part gives its declared result (V30 §35); an object's own property of the
   * name is read as any property, and a receiver that may be a reference has the runtime's members.
   */
  #through(
    value: PlaceId,
    node: FlowNode | null,
    rest: Steps,
    from: number,
  ): Work<readonly Item[]> {
    const { program } = this.pass;
    if (
      program.occurrenceOf.has(value) ||
      program.projOf.has(value) ||
      program.speakerPlaces.has(value) ||
      this.pass.invocations.site(value) !== undefined
    )
      return this.#valueAt(value, node, rest);
    const at = memberStep(rest, from);
    if (at < 0) return this.#valueAt(value, node, rest);
    return this.#members(value, node, rest, at, from);
  }

  /** `#through` at the step `at`, the first of `rest` from `from` on that a built-in value answers by itself. */
  *#members(
    value: PlaceId,
    node: FlowNode | null,
    rest: Steps,
    at: number,
    from: number,
  ): Work<readonly Item[]> {
    const { program } = this.pass;
    // (a record's steps before and after the member their views)
    const before = stepsTo(rest, at);
    const after = stepsFrom(rest, at + 1);
    // a receiver that may be a reference, by its completed contract, has the runtime's members
    const contract = this.pass.contract;
    const decided =
      before.length === 0
        ? yield* contract.valueReceiver(value)
        : yield* contract.contractOfValueAt(value, stepsRest(before));
    if (heldReference(decided) || decided.some((item) => REFERENCE.has(item.tag)))
      return yield* this.#through(value, node, rest, at + 1);
    const receiver = withoutEmpty(yield* this.#through(value, node, before, from));
    const out: Item[] = [];
    let own = false;
    const step = rest.at(at)!;
    for (const item of receiver) {
      const of = (tag: ItemTag): Item =>
        carried({ ...makeItem(tag, item.writer, { context: item.context }), cert: item.cert }, [
          item,
        ]);
      const declared = declaredProperty(item.tag, step);
      if (item.tag === "dict" && dictList(step) !== undefined) {
        if (after.length === 0) out.push(of("list"));
        else if (after.at(0) === "element") {
          // a key is text (V30 §40), as certain as its dict
          const below =
            dictList(step) === "keys"
              ? after.length === 1
                ? [of("string")]
                : []
              : yield* this.#through(value, node, stepsJoin(before, after), at);
          // the list's own selection takes its own emptiness (open); a deeper selection's marker is that selection's
          const elements = after.length === 1 ? withoutEmpty(below) : below;
          out.push(...(item.cert === "def" ? elements : weaken(elements)));
          if (after.length === 1) out.push(EMPTY);
        }
      } else if (declared !== undefined) {
        // a temporal field or a calendar duration's part: its declared result, as certain as its receiver
        if (after.length === 0) out.push(of(declared));
      } else if (item.tag === "object") own = true;
      else if (item.tag === "unknown") out.push(item);
    }
    if (own) out.push(...(yield* this.#through(value, node, rest, at + 1)));
    return mergeItems(out, program.scope);
  }

  /** A written element of a list or set at a path, read as the list's literal reads it, below its element step. */
  *#belowElement(
    literal: PlaceId,
    node: FlowNode | null,
    rest: readonly string[],
  ): Work<readonly Item[]> {
    const { program, contract } = this.pass;
    if (!program.hasOf.has(literal)) return yield* this.valueItems(literal, node, rest);
    return alternatives(yield* contract.indexItems(literal, rest, node, true, true), program.scope);
  }

  /** The value of a place at a node at a path, by the place's kind. */
  *#valueAt(value: PlaceId, node: FlowNode | null, rest: Steps): Work<readonly Item[]> {
    if (!this.pass.solver.enterRead()) return STOPPED;
    try {
      const { program, contract } = this.pass;
      if (program.speakerPlaces.has(value))
        return [makeItem("unknown", null, { reasons: REASON.opaque, context: "unmodelled" })];
      // a read takes its narrowing (a consumer's descendant demand of it, `consumerItems`); a selection at any step its
      // element's, beside each selected owner's own selection (#1073)
      const narrowed = rest.length === 0 ? this.#narrowingOf(value) : null;
      if (narrowed !== null) {
        const site = program.ownPlaces[value]?.site ?? null;
        return yield {
          key: joinParts("vg", value, narrowed.node === null ? (node?.id ?? "-") : ""),
          kind: "value",
          file: site?.file ?? -1,
          offset: site?.start ?? -1,
          make: () => this.#narrowedChain(value, node, narrowed),
        };
      }
      const binding = program.occurrenceOf.get(value);
      if (binding !== undefined)
        return contract.entered(
          value,
          yield* this.keyItems(keyOfSteps(binding, rest), program.occNode.get(value) ?? node),
        );
      const projection = program.projOf.get(value);
      if (projection !== undefined) {
        const at = projection.node ?? node;
        if (passesPath(projection.step)) {
          // a field or a part of V30 §35 from its owner's kinds (`#members`), once per value and node, as a selection:
          // a chain of k field reads reads each link once
          if (rest.length === 0 && projection.step.op === "declared") {
            const site = program.ownPlaces[value]?.site ?? null;
            return yield {
              key: joinParts("vdm", value, projection.node === null ? (node?.id ?? "-") : ""),
              kind: "value",
              file: site?.file ?? -1,
              offset: site?.start ?? -1,
              make: () => this.#members(projection.owner, at, [projection.step.stored], 0, 0),
            };
          }
          // a selection reads its owner twice, at its step and whole, so its whole value once per value and node,
          // whatever asks: a chain of k `.first` reads each link once whole, never each link 2^k times
          if (rest.length === 0 && projection.step.op === "selection") {
            const site = program.ownPlaces[value]?.site ?? null;
            return yield {
              key: joinParts("vpj", value, projection.node === null ? (node?.id ?? "-") : ""),
              kind: "value",
              file: site?.file ?? -1,
              offset: site?.start ?? -1,
              make: () => this.#chainRead(value, node, []),
            };
          }
          return yield* this.#chainRead(value, node, rest);
        }
        if (projection.step.op === "iteration")
          return yield* this.#iteration(projection.owner, at, rest);
        if (projection.step.op === "length")
          return yield* this.#length(projection.owner, at, projection.step.stored, rest);
        // a `keys` or `values` step from its owner's kinds (`#members`; an object's property as any): a dict's is a
        // list whatever its value, its elements the dict's own at its node, so an entry store reaches them as `d[key]`;
        // the whole list once per value and node, as a field
        if (rest.length > 0)
          return yield* this.#members(
            projection.owner,
            at,
            stepsJoin([projection.step.stored], rest),
            0,
            0,
          );
        const site = program.ownPlaces[value]?.site ?? null;
        return yield {
          key: joinParts("vdl", value, projection.node === null ? (node?.id ?? "-") : ""),
          kind: "value",
          file: site?.file ?? -1,
          offset: site?.start ?? -1,
          make: () => this.#members(projection.owner, at, [projection.step.stored], 0, 0),
        };
      }
      const site = this.pass.invocations.site(value);
      if (site !== undefined) {
        const at = site.node ?? node;
        // #2768 step 3a: the call's value in its callee's environment, read as a call's value is
        const applied =
          rest.length === 0 && at !== null ? yield* appliedResult(contract, value) : NOT_APPLIED;
        if (applied.length > 0) {
          // (the route a call's read takes, as `#keyReadOf` keeps it)
          const key = contract.canonicalKey(keyOf(site.result(), []));
          const route = joinParts(key, at!.id, 0);
          if (!this.#routes.has(route)) keepText(program.work, route.length);
          this.#routes.set(route, "contract");
          return yield* contract.contractRead(key, at!, "call", true, applied);
        }
        return yield* this.keyItems(
          keyOfSteps(this.pass.invocations.resultPlace(site), rest),
          site.node ?? node,
        );
      }
      const operation = program.opOf.get(value);
      if (operation !== undefined)
        return contract.entered(value, yield* this.#operationItems(operation, node, rest));
      if (program.hasOf.has(value) || program.cellOwner.has(value))
        return yield* this.#literalItems(value, rest, node);
      if (program.isHost(value)) return hostAt(rest);
      return yield* this.keyItems(keyOfSteps(value, rest), node);
    } finally {
      this.pass.solver.leaveRead();
    }
  }

  /**
   * A projection's value at a path its link passes to its owner (`passesPath`), as reads nested link by link give it:
   * the chain walked once (`#chainLinks`), its last owner read once at the whole path, each selection's owner's own
   * selection beside it (`#ownSelections`). Each link passed is a read level, held until its link is folded.
   */
  *#chainRead(value: PlaceId, node: FlowNode | null, rest: Steps): Work<readonly Item[]> {
    const { solver } = this.pass;
    const { links, positioned } = this.#chainLinks(value, node, rest);
    const held = { levels: 0 };
    try {
      let reached = links.length;
      for (let index = 1; index < links.length; index += 1) {
        if (!solver.enterRead()) {
          reached = index;
          break;
        }
        held.levels += 1;
      }
      let items: readonly Item[] = STOPPED;
      if (reached === links.length) {
        const last = links.at(-1)!;
        const keys: string[] = [];
        for (let index = links.length - 1; index >= 0; index -= 1) keys.push(links[index]!.key);
        const path = stepsAfter(keys, rest);
        items = positioned
          ? yield* this.#positioned(last.owner, last.node, isSteps(path) ? path : path.steps())
          : yield* this.valueItems(last.owner, last.node, path);
      }
      return yield* this.#ownSelections(items, links.slice(0, reached), held);
    } finally {
      for (; held.levels > 0; held.levels -= 1) solver.leaveRead();
    }
  }

  /**
   * A read's chain of projections, outermost first, each owner's node its link's own, else the one above's. With a path
   * (`#chainRead`) it ends at the first owner `#valueAt` would not pass on, or `valueItems` reads at a position; without
   * one (`#narrowedChain`), at the root, a step charged per link: a read's walk takes a step per step of the path its
   * last owner is read at, and charges none.
   */
  #chainLinks(
    value: PlaceId,
    node: FlowNode | null,
    rest: Steps | null,
  ): { readonly links: readonly ChainLink[]; readonly positioned: boolean } {
    const { program } = this.pass;
    const links: ChainLink[] = [];
    let property = rest !== null && !someStep(rest, (step) => !propertyOnly(step));
    let at = node;
    if (rest === null) program.work.charge("eventSteps");
    for (let projection = program.projOf.get(value); projection !== undefined;) {
      if (rest === null) program.work.charge("eventSteps");
      const { owner, step } = projection;
      at = projection.node ?? at;
      links.push({ owner, node: at, key: step.key, selects: step.op === "selection" });
      projection = program.projOf.get(owner);
      if (rest === null || projection === undefined) continue;
      if (program.speakerPlaces.has(owner) || program.occurrenceOf.has(owner)) break;
      if (!passesPath(projection.step)) break;
      property &&= propertyOnly(step.key);
      if (property && positions() && this.#rooted(owner, step.key))
        return { links, positioned: true };
    }
    return { links, positioned: false };
  }

  /**
   * Items read at a chain's innermost link, with each selection's owner's own selection beside them, innermost first,
   * each owner read whole at its link's node (its own demand where it is a selection). `held` counts the read levels of
   * the links below the first still held: each is left before the link above it is folded.
   */
  *#ownSelections(
    inner: readonly Item[],
    links: readonly ChainLink[],
    held: { levels: number },
  ): Work<readonly Item[]> {
    let items = inner;
    for (let index = links.length - 1; index >= 0; index -= 1) {
      if (index < held.levels) {
        this.pass.solver.leaveRead();
        held.levels -= 1;
      }
      const link = links[index]!;
      if (!link.selects) continue;
      const owners = withoutEmpty(yield* this.valueItems(link.owner, link.node, []));
      items = withOwnSelection(items, owners, this.pass);
    }
    return items;
  }

  /**
   * A narrowed read's value (#1073): its narrowing's read of the whole path, rebuilt as the ordinary route nests its
   * links (`#ownSelections`), so where the narrowing holds and where it fails each owner that may be an object keeps its
   * own selection.
   */
  *#narrowedChain(
    value: PlaceId,
    node: FlowNode | null,
    narrowed: NarrowedRead,
  ): Work<readonly Item[]> {
    const { links } = this.#chainLinks(value, node, null);
    // (a loop's narrowing may answer from its key's contract, `#narrowingMade`, which no key read marked)
    const items = this.#parameterMarked(narrowed.key, yield* this.#narrowedRead(narrowed, node));
    return yield* this.#ownSelections(items, links, { levels: 0 });
  }

  /**
   * The loop variable is the element of the iterable's value at loop entry; a dict's key is text, a range's a whole
   * number.
   */
  *#iteration(owner: PlaceId, node: FlowNode | null, rest: Steps): Work<readonly Item[]> {
    const out: Item[] = [];
    for (const item of withoutEmpty(yield* this.valueItems(owner, node, []))) {
      if (item.tag === "list" || item.tag === "set") {
        // (a narrowing of the iterable's elements holds for what the loop visits, #3844)
        const elements = belowSelected(
          yield* this.consumerItems(owner, node, ["element", ...stepsArray(rest)]),
          rest,
        );
        out.push(...(item.cert === "def" ? elements : weaken(elements)));
      } else if ((item.tag === "dict" || kindElement(item.tag) !== undefined) && rest.length === 0)
        out.push(
          carried(
            {
              ...makeItem(item.tag === "dict" ? "string" : kindElement(item.tag)!, item.writer, {
                context: item.context,
              }),
              cert: item.cert,
            },
            [item],
          ),
        );
      // (an unknown's element: a collection below it may hold none)
      else if (item.tag === "unknown") out.push(item, ...emptyAt(rest));
    }
    return mergeItems(out, this.pass.program.scope);
  }

  /**
   * A text's or a collection's length is a whole number, as certain as the receiver; an object's own `length` is its
   * property; a kind without it gives nothing (the receiver's member check reports it).
   */
  *#length(
    owner: PlaceId,
    node: FlowNode | null,
    step: string,
    rest: Steps,
  ): Work<readonly Item[]> {
    // (before the length rule and the exact value) a receiver that may be a reference has the runtime's members, its
    // `length` among them, read as a member so its route is the member's
    if (heldReference(yield* this.pass.contract.valueReceiver(owner)))
      return yield* this.valueItems(owner, node, stepsAfter([step], rest));
    const out: Item[] = [];
    for (const item of withoutEmpty(yield* this.valueItems(owner, node, []))) {
      if (
        item.tag === "string" ||
        item.tag === "list" ||
        item.tag === "set" ||
        item.tag === "dict"
      ) {
        if (rest.length === 0)
          out.push(
            carried(
              { ...makeItem("integer", item.writer, { context: item.context }), cert: item.cert },
              [item],
            ),
          );
      } else if (item.tag === "object" || REFERENCE.has(item.tag)) {
        const own = yield* this.valueItems(owner, node, stepsAfter([step], rest));
        out.push(...(item.cert === "def" ? own : weaken(own)));
      } else if (item.tag === "unknown") out.push(item);
    }
    return mergeItems(out, this.pass.program.scope);
  }

  /** A literal's value at a path: a demand per literal, path and node. */
  *#literalItems(literal: PlaceId, rest: Steps, node: FlowNode | null): Work<readonly Item[]> {
    const site = this.pass.program.ownPlaces[literal]?.site ?? null;
    return yield {
      key: joinParts("lit", literal, this.#pathPart(rest), node?.id ?? "-"),
      kind: "value",
      file: site?.file ?? -1,
      offset: site?.start ?? -1,
      make: () => this.#literalValue(literal, stepsRest(rest), node),
    };
  }

  /** The demand of `#literalItems`. */
  *#literalValue(literal: PlaceId, rest: Rest, node: FlowNode | null): Work<readonly Item[]> {
    const { program, definitions, contract } = this.pass;
    // the element cell of an empty literal holds no element
    if (!program.hasOf.has(literal) && (definitions.cellDefs.get(literal) ?? []).length === 0)
      return rest.length === 0 && program.cellOwner.get(literal)?.kind === "cell" ? [EMPTY] : [];
    return alternatives(yield* contract.indexItems(literal, rest, node, true), program.scope);
  }

  /**
   * An operation's value at a path: a demand per result and path, and one for every path below a computed-key load's
   * root, where a computed key gives host data whatever the path (`#operationValue`; #1203: `loadsBelow`).
   */
  *#operationItems(c: ValueConstraint, node: FlowNode | null, asked: Steps): Work<readonly Item[]> {
    const site = this.pass.program.ownPlaces[c.result]?.site ?? c.site;
    // (a copy of a collection's elements carries its path down as the arena's steps, made once here, so the carriers
    // below it name and extend one record, never a longer array and its text at each, #1857)
    const rest =
      copyMethod(c) && !isPathSteps(asked) && asked.length > 0 ? this.#stepsOf(asked) : asked;
    const below = rest.length > 0 && c.kind === "load" && c.key === null;
    const items = yield {
      key: below
        ? joinParts("op-below", c.result)
        : joinParts("op", c.result, this.#pathPart(rest)),
      kind: "value",
      file: site.file,
      offset: site.start,
      // (an operation's own walk keeps its paths: a record's steps copied out; a copy of a collection's elements reads
      // its path as steps, its views kept, #1857)
      make: () =>
        copyMethod(c)
          ? this.#copyValue(c, node, rest)
          : this.#operationValue(c, node, stepsArray(rest)),
    };
    // (the one answer below the root is the path's but for the mark of an element step there, `hostAt`)
    return below ? [...items, ...emptyAt(rest)] : items;
  }

  /**
   * A path as a value demand's name has it: a record's by its id, a span's name (`.id`), whose length does not grow with
   * the path's; an array's by its text (#1857).
   */
  #pathPart(rest: Steps): string {
    return isPathSteps(rest) ? `.${rest.path}` : stepsText(rest);
  }

  /** The arena's steps of an array's path (`stepsOfId`), each step made or found once (`Contract.pathIdOf`). */
  #stepsOf(steps: readonly string[]): PathSteps {
    const { contract } = this.pass;
    return stepsOfId(contract, keyIdAt(0, contract.pathIdOf(steps)));
  }

  /**
   * The demand of `#operationItems` for a method that gives a copy of its receiver's elements (`copyMethod`), its path
   * read as steps (#1857).
   */
  *#copyValue(c: CopyOperation, node: FlowNode | null, rest: Steps): Work<readonly Item[]> {
    const { program, contract } = this.pass;
    const at = program.exprAt(c.site) ?? node;
    // a reference's method is opaque, by the receiver's contract before its exact value
    // (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44)
    if (heldReference(yield* contract.valueReceiver(c.receiver)))
      return alternatives([OPAQUE_MEMBER], program.scope);
    const gives = methodCategory(c.contract.name)?.gives;
    // (`copyMethod` chose it: a copy's, whose `#operation` branch this is)
    if (gives?.kind !== "copy") return yield* this.#operationValue(c, node, stepsArray(rest));
    return alternatives(yield* this.#copied(gives, c.receiver, at, rest), program.scope);
  }

  /** The demand of `#operationItems`. */
  *#operationValue(
    c: ValueConstraint,
    node: FlowNode | null,
    rest: readonly string[],
  ): Work<readonly Item[]> {
    const { program, contract } = this.pass;
    const scope = program.scope;
    const at = program.exprAt(c.site) ?? node;
    const external = (): Item[] => [unknownItem(REASON.external)];
    let out: Item[] = [];
    if (c.kind === "fallback") {
      const left = yield* this.valueItems(c.left, at, rest);
      // (a left operand that is only null gives nothing, at its path or below it: the fallback is the value)
      const value = rest.length === 0 ? left : yield* this.valueItems(c.left, at, []);
      const kept = value.some((item) => item.tag !== "null")
        ? left.filter((item) => rest.length > 0 || item.tag !== "null")
        : [];
      // the left's kinds without `null`, and the fallback's only where the left may be `null` or unknown
      // (`fallbackSelection`; docs/specifications/type-inference-accepted-record/contract.md#r4-475), as it selects them
      // (`selectedFallback`); at the selected value itself, a fallback item other than `unknown` with no context takes
      // the left null's diagnostic context
      const reached = fallbackSelection(value).fallback;
      const rightSite = program.ownPlaces[c.right]?.site ?? c.site;
      const rightAt = program.exprAt(rightSite);
      const rightDefinite =
        rightAt !== null &&
        at !== null &&
        program.flow.predecessors(at).length === 1 &&
        program.flow.predecessors(at)[0] === rightAt;
      const why =
        rest.length === 0 ? (left.find((item) => item.tag === "null")?.context ?? null) : null;
      const right = reached ? yield* this.valueItems(c.right, rightAt ?? at, rest) : [];
      // (ADR 0021 rule 7.4: a left side of no known type passes the fallback's unknown value on as it is, `undecided`)
      const passedOn =
        carriesUnknownNull(right, rest) &&
        undecided(yield* contract.contractOfValueAt(c.left, [])) &&
        undecided(yield* contract.contractOfValueAt(c.right, []));
      out = [
        ...kept,
        ...selectedFallback(right, rest, passedOn).map((item) => {
          const possible =
            rightDefinite || kept.length === 0 ? item : { ...item, cert: "pos" as const };
          return why !== null && possible.context === null && possible.tag !== "unknown"
            ? { ...possible, context: why }
            : possible;
        }),
      ];
    } else if (c.kind === "get" && heldReference(yield* contract.valueReceiver(c.receiver))) {
      // a receiver that may be a reference has the runtime's `get`, no default merged beside it
      out = [OPAQUE_MEMBER];
    } else if (c.kind === "get") {
      const receiver = belowSelected(
        yield* this.valueItems(c.receiver, at, joinSteps(["element"], rest)),
        rest,
      );
      const { fallbackAt, reached, only } = getProof(program, c, at);
      let fallback: readonly Item[] = [];
      if (reached) {
        // (the receiver's own kinds only where they decide a literal `null` default's word)
        const beside =
          rest.length === 0 && literalNull(program, c.fallback)
            ? yield* this.valueItems(c.receiver, at, [])
            : null;
        const defaulted = yield* this.valueItems(c.fallback, fallbackAt, rest);
        // (ADR 0021 rule 7.4: an element no kind decides passes the default's unknown value on as it is, `undecided`)
        const passedOn =
          carriesUnknownNull(defaulted, rest) &&
          undecided(yield* contract.contractOfValueAt(c.receiver, ["element"])) &&
          undecided(yield* contract.contractOfValueAt(c.fallback, []));
        fallback = defaultBeside(beside, defaulted, rest, passedOn);
      }
      // the element or the default, of one type: where both arms are settled each keeps its certainty for
      // `alternatives` below, else both are possibilities
      // (docs/specifications/type-inference-accepted-record/contract.md#r4-482)
      const settled = settledArm(receiver) && settledArm(fallback);
      out = [
        ...(!reached
          ? receiver
          : only
            ? []
            : settled
              ? receiver.map((item) => ({ ...item, context: firstContext(item.context, "member") }))
              : weaken(receiver, "member")),
        ...(only || settled ? fallback : weaken(fallback)),
      ];
    } else if (c.kind === "load" && c.key === null) {
      // a computed key is host data
      if (rest.length > 0) out = external();
      else {
        const nullDefault =
          c.fallback !== null && (yield* this.onlyNull(c.fallback, at)).length > 0;
        out = [
          ...external(),
          ...(nullDefault ? [ingressNull(null, literalNull(program, c.fallback!))] : []),
        ];
      }
    } else if (c.kind === "load") {
      // the expected type (the load checks the value)
      const expected = yield* contract.expectedOf(c, rest);
      if (expected !== null) out = [...expected];
      else if (c.fallback !== null)
        out = [...(yield* this.defaultKinds(c.fallback, at, rest)), ...emptyAt(rest)];
      else out = external();
    } else if (c.kind === "operation") out = yield* this.#operation(c, at, rest);
    else out = external();
    return alternatives(out, scope);
  }

  /**
   * A copy of the elements, which may hold none where it takes a count: a receiver's own elements, or those its kind
   * declares (a range's whole numbers), read at `rest`, steps or an array (#1857).
   */
  *#copied(copy: CopyGives, owner: PlaceId, at: FlowNode | null, rest: Steps): Work<Item[]> {
    const receiver = yield* this.valueItems(owner, at, []);
    // the receiver's own collection is not the copy's kind (a range's `toList` gives a list)
    if (rest.length === 0)
      return [
        carried(makeItem(copy.into), receiver),
        ...receiver.filter((item) => !COPIED.has(item.tag)),
      ];
    const kinds = withoutEmpty(receiver);
    const declared = kinds.some((item) => kindElement(item.tag) !== undefined);
    return [
      // a kind's declared elements may be none (a range's bounds decide): the copy's element step keeps that mark
      ...(declared && rest.length === 1 ? [EMPTY] : []),
      ...(rest.length === 1
        ? kinds.flatMap((item) => {
            const element = kindElement(item.tag);
            return element === undefined
              ? []
              : [
                  carried(
                    {
                      ...makeItem(element, item.writer, { context: item.context }),
                      cert: item.cert,
                    },
                    [item],
                  ),
                ];
          })
        : []),
      ...(kinds.some((item) => kindElement(item.tag) === undefined)
        ? yield* this.valueItems(
            owner,
            at,
            // (the copy's element step stands for the receiver's: a path that starts with it is the receiver's own)
            rest.at(0) === "element"
              ? stepsRest(rest)
              : stepsAfter(["element"], stepsFrom(rest, 1)),
          )
        : []),
      ...(copy.mayHoldNone && rest.length === 1 ? [EMPTY] : []),
    ];
  }

  /**
   * A wide choice's options [lo, hi) (V30 §19), read at `rest` and merged by kind: a balanced tree of demands, so where
   * the options' answers change one by one (a component of a loop's preserving stores reading them), a change re-runs
   * only the nodes above it (`Contract.gathered` for a literal's).
   */
  public *choiceRange(
    c: Extract<ValueConstraint, { readonly kind: "operation" }>,
    at: FlowNode | null,
    rest: readonly string[],
    lo: number,
    hi: number,
  ): Work<readonly Item[]> {
    return yield {
      key: joinParts("cr", c.result, lo, hi, at?.id ?? "-", rest),
      kind: "value",
      file: c.site.file,
      offset: c.site.start,
      make: () => this.#choiceRangeMade(c, at, rest, lo, hi),
    };
  }

  /** The demand of `choiceRange`. */
  *#choiceRangeMade(
    c: Extract<ValueConstraint, { readonly kind: "operation" }>,
    at: FlowNode | null,
    rest: readonly string[],
    lo: number,
    hi: number,
  ): Work<readonly Item[]> {
    const { contract, program } = this.pass;
    program.work.charge("invSteps");
    if (hi - lo <= WIDE) {
      const options = contract.choiceOptions(c, true);
      return mergeItems(
        yield* choiceItems(c, rest, this.#choiceRead(at), contract.choiceKeysStored(), options, {
          ...this.#choiceWide(c, at),
          lo,
          hi,
        }),
        program.scope,
      );
    }
    const middle = (lo + hi) >> 1;
    return mergeItems(
      [
        ...(yield* this.choiceRange(c, at, rest, lo, middle)),
        ...(yield* this.choiceRange(c, at, rest, middle, hi)),
      ],
      program.scope,
    );
  }

  /** A choice's part whose wide written lists read their elements as trees of demands (`choiceElements`). */
  #choiceWide(
    c: Extract<ValueConstraint, { readonly kind: "operation" }>,
    at: FlowNode | null,
  ): ChoicePart {
    return { wide: (index, count, rest) => this.choiceElements(c, at, rest, index, 0, count) };
  }

  /**
   * A choice's written list or set option's elements [lo, hi) (V30 §19): a balanced tree of demands, each node its
   * range's items merged by kind.
   */
  public *choiceElements(
    c: Extract<ValueConstraint, { readonly kind: "operation" }>,
    at: FlowNode | null,
    rest: readonly string[],
    index: number,
    lo: number,
    hi: number,
  ): Work<readonly Item[]> {
    return yield {
      key: joinParts("ce", c.result, index, lo, hi, at?.id ?? "-", rest),
      kind: "value",
      file: c.site.file,
      offset: c.site.start,
      make: () => this.#choiceElementsMade(c, at, rest, index, lo, hi),
    };
  }

  /** The demand of `choiceElements`. */
  *#choiceElementsMade(
    c: Extract<ValueConstraint, { readonly kind: "operation" }>,
    at: FlowNode | null,
    rest: readonly string[],
    index: number,
    lo: number,
    hi: number,
  ): Work<readonly Item[]> {
    const { contract, program } = this.pass;
    program.work.charge("invSteps");
    if (hi - lo <= WIDE)
      return mergeItems(
        yield* choiceItems(
          c,
          rest,
          this.#choiceRead(at),
          contract.choiceKeysStored(),
          contract.choiceOptions(c, true),
          { elements: { index, lo, hi } },
        ),
        program.scope,
      );
    const middle = (lo + hi) >> 1;
    return mergeItems(
      [
        ...(yield* this.choiceElements(c, at, rest, index, lo, middle)),
        ...(yield* this.choiceElements(c, at, rest, index, middle, hi)),
      ],
      program.scope,
    );
  }

  /** How a choice's options are read at its node `at` (`choiceItems`). */
  #choiceRead(
    at: FlowNode | null,
  ): (value: PlaceId, path: readonly string[], element?: true) => Work<readonly Item[]> {
    return (value, path, element) =>
      element === true ? this.#belowElement(value, at, path) : this.valueItems(value, at, path);
  }

  /**
   * The kinds a `load` or `fromJson` takes from its default's value at `at` and `rest` (`typedDefault`): definite, the
   * runtime checks the value against the default's type. A demand per default, path and node.
   */
  public *defaultKinds(
    fallback: PlaceId,
    at: FlowNode | null,
    rest: readonly string[],
  ): Work<readonly Item[]> {
    const site = this.pass.program.ownPlaces[fallback]?.site ?? null;
    const items = yield {
      key: joinParts("vdk", fallback, rest, at?.id ?? "-"),
      kind: "value",
      file: site?.file ?? -1,
      offset: site?.start ?? -1,
      make: () => this.#defaultRun(fallback, at, rest),
      decision: typedDefault(
        rest,
        true,
        rejectedNullDefault(this.pass.program, fallback),
        literalNull(this.pass.program, fallback),
        parsesDefault(this.pass.program, fallback),
      ),
    };
    return yield* passedDefault(items, rest, (at) =>
      this.pass.contract.contractOfValueAt(fallback, at),
    );
  }

  /**
   * `defaultKinds`' run: the default's written type where its syntax gives one (`writtenDefault`), as the contract's
   * `defaultKinds` reads it, else its value at `at`.
   */
  *#defaultRun(
    fallback: PlaceId,
    at: FlowNode | null,
    rest: readonly string[],
  ): Work<readonly Item[]> {
    return (
      writtenDefault(this.pass, fallback, rest) ?? (yield* this.valueItems(fallback, at, rest))
    );
  }

  /** Whether a default's value at `at` holds only `null` (or nothing) (`ONLY_NULL`). */
  public *onlyNull(fallback: PlaceId, at: FlowNode | null): Work<readonly Item[]> {
    const site = this.pass.program.ownPlaces[fallback]?.site ?? null;
    return yield {
      key: joinParts("vdn", fallback, at?.id ?? "-"),
      kind: "value",
      file: site?.file ?? -1,
      offset: site?.start ?? -1,
      make: () => this.valueItems(fallback, at, []),
      decision: ONLY_NULL,
    };
  }

  /** An operation's value at a node and a path, by its family. */
  *#operation(
    c: Extract<ValueConstraint, { readonly kind: "operation" }>,
    at: FlowNode | null,
    rest: readonly string[],
  ): Work<Item[]> {
    const { program, contract } = this.pass;
    const { family, name } = c.contract;
    const out: Item[] = [];
    // a method whose contract fixes its result: a value of that kind made anew, whatever the receiver (its checks are
    // the receiver's own consumers')
    const fixed =
      family === "method" && c.receiver !== null ? fixedDeclaredResult(name) : undefined;
    if (fixed !== undefined) return rest.length === 0 ? [makeItem(fixed)] : [];
    // a reference's method is opaque, by the receiver's contract before its exact value
    // (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44)
    if (
      family === "method" &&
      c.receiver !== null &&
      heldReference(yield* contract.valueReceiver(c.receiver))
    )
      return [OPAQUE_MEMBER];
    if (family === "interpolation") return rest.length === 0 ? [makeItem("string")] : [];
    const person = family === "speakerField" ? personFieldItems(name, rest) : null;
    if (person !== null) return person;
    // a tag query's list of its matches, which may hold none (V30 §41); nothing below its element
    const listed = family === "tagQuery" ? tagQueryElement(name) : undefined;
    if (listed !== undefined)
      return rest.length === 0
        ? [makeItem("list", null, { declaredList: listed })]
        : rest.length === 1 && rest[0] === "element"
          ? [makeItem(listed), EMPTY]
          : [];
    // a tag query's pick, one match (V30 §41)
    const picked = family === "tagQuery" ? tagQueryPick(name) : undefined;
    if (picked !== undefined) return rest.length === 0 ? [makeItem(picked)] : [];
    // a say value's own `text`, and each handle's own property of one type below (`ownProperty`,
    // docs/specifications/type-inference-accepted-record/contract.md#r4-529); a read below it is that value's own
    // member read
    const ownProperty = (handle: HandleKind): Item[] => {
      if (rest.length === 0) return [makeItem(handle)];
      const kind = rest.length === 1 ? handlePropertyKind([handle], rest[0]!) : undefined;
      return kind === undefined ? [OPAQUE_MEMBER] : [makeItem(kind)];
    };
    if (family === "say") return ownProperty("messageHandle");
    // `2 s`, `1 calendar day`, `20 deg`
    if (family === "unit" || family === "angle")
      return rest.length > 0
        ? []
        : [
            makeItem(
              family === "angle"
                ? "angle"
                : name.startsWith("calendar ")
                  ? "calendarDuration"
                  : "duration",
            ),
          ];
    // the builtins' declared results (`script(...)`, the text functions); a host function's is outside data
    if (family === "builtin") {
      const result = builtinResult(name);
      if (result === undefined) return [unknownItem(REASON.external)];
      if (rest.length > 0) return [];
      const fallback = defaultOf(c);
      return [
        makeItem(result),
        ...(fallback === undefined ? [] : yield* this.valueItems(fallback, at, [])),
      ];
    }
    const method = family === "method" && c.receiver !== null ? methodCategory(name) : undefined;
    if (method !== undefined && c.receiver !== null && method.gives.kind !== "copy") {
      const gives = method.gives;
      for (const item of withoutEmpty(yield* this.valueItems(c.receiver, at, []))) {
        if (gives.kind === "declared") {
          const kinds = declaredResult(name, gives.kinds, item.tag);
          if (rest.length === 0)
            out.push(
              ...kinds.map((tag) =>
                carried(
                  { ...makeItem(tag), cert: kinds.length === 1 ? item.cert : ("pos" as const) },
                  [item],
                ),
              ),
            );
        } else if (item.tag === "unknown") {
          // a dict's removed value, or a list's or a set's `null` where it gives that
          out.push(item);
          if (gives.fromList === "null" && rest.length === 0)
            out.push(carried(makeItem("null", null, { cert: "pos" }), [item]));
        } else if (gives.fromList === "null" && item.tag !== "dict") {
          if (rest.length === 0)
            out.push(carried(makeItem("null", null, { cert: item.cert }), [item]));
        } else if (COLLECTIONS.has(item.tag))
          out.push(
            ...weaken(
              belowSelected(
                yield* this.valueItems(c.receiver, at, joinSteps(["element"], rest)),
                rest,
              ),
            ),
          );
      }
      return out;
    }
    if (method !== undefined && c.receiver !== null && method.gives.kind === "copy")
      return yield* this.#copied(method.gives, c.receiver, at, rest);
    // (a new list's operand that reads a binding with a written type gives its elements the type they have there, V30
    // §§12, 16)
    const writtenElements = (operand: PlaceId): Item[] | null => {
      const binding = program.occurrenceOf.get(operand);
      const written = binding === undefined ? null : writtenOf(program.place(binding).kind);
      const term = written === null ? null : termAt(written, rest);
      return term === null
        ? null
        : typeTags(term).map((tag) =>
            tag === "unknown" ? unknownItem(REASON.opaque) : makeItem(tag),
          );
    };
    if (
      family === "method" &&
      c.receiver !== null &&
      (name === "difference" || name === "intersection")
    ) {
      const receiver = yield* this.valueItems(c.receiver, at, []);
      if (rest.length === 0) return [...receiver];
      const from = withoutEmpty(yield* this.valueItems(c.receiver, at, rest));
      const observed = from.length === 0 ? (writtenElements(c.receiver) ?? []) : from;
      return [...observed, ...emptyAt(rest)];
    }
    if (family === "operator" && name === "+" && rest.length > 0) {
      // #1384: an indexed run's terms holding the property, and those between them
      const indexed = yield* indexedPlus(this.pass, c.result, rest, true, (term) =>
        this.valueItems(term, at, rest),
      );
      if (indexed !== null) return indexed;
      // (docs/specifications/type-inference-accepted-record/sharing.md#r4-87): a `+` fourth or later in a run of terms
      // answers below its root as the run's third
      const repeated = contract.plusRepeatOf(c.result, true);
      if (repeated !== c.result) return [...(yield* this.valueItems(repeated, at, rest))];
      const operands: (readonly Item[])[] = [];
      for (const argument of c.arguments)
        if (this.pass.lists.joined(argument))
          operands.push(writtenElements(argument) ?? (yield* this.valueItems(argument, at, rest)));
      return [...plusElements(operands, rest, this.pass)];
    }
    // a collection's `union`: a new collection of the receiver's kind, its elements joined as `+` joins them
    // (docs/specifications/type-inference-accepted-record/contract.md#r4-479)
    const united = family === "method" ? joinOperands(c) : null;
    if (united !== null) {
      if (rest.length === 0)
        return withoutEmpty(yield* this.valueItems(united[0], at, [])).map((item) =>
          item.tag === "unknown"
            ? item
            : UNITED.has(item.tag)
              ? carried({ ...makeItem(item.tag, item.writer), cert: item.cert }, [item])
              : OPAQUE_MEMBER,
        );
      if (rest[0] !== "element") return [OPAQUE_MEMBER];
      const operands: (readonly Item[])[] = [];
      for (const operand of united)
        if (this.pass.lists.joined(operand))
          operands.push(writtenElements(operand) ?? (yield* this.valueItems(operand, at, rest)));
      return [...plusElements(operands, rest, this.pass)];
    }
    const operator = operatorOf(c);
    if (operator !== null) {
      if (rest.length > 0) return [];
      const operands: (readonly Item[])[] = [];
      for (const argument of c.arguments)
        operands.push(withoutEmpty(yield* this.valueItems(argument, at, [])));
      const items = operationItems(operator, operands, program.scope, c.site);
      return operator === "+" ? declaredPlus(c.arguments, operands, items, this.pass) : items;
    }
    if (family === "logic" || family === "comparison" || family === "typeTest")
      return rest.length > 0 ? [] : [makeItem("boolean")];
    // a call whose result's kind its arguments decide, as an operator's: of one list, by its compared values
    const kinded = kindedCallOf(c, program);
    if (kinded !== null) {
      if (rest.length > 0) return [];
      const operands: (readonly Item[])[] = [];
      if (kinded.compared !== null) {
        const list = c.arguments[0]!;
        operands.push(
          withoutEmpty([
            ...(yield* this.valueItems(list, at, [])).filter((item) => item.tag === "unknown"),
            ...(yield* this.valueItems(list, at, kinded.compared)),
          ]),
        );
      } else
        for (const argument of c.arguments)
          operands.push(withoutEmpty(yield* this.valueItems(argument, at, [])));
      return callItems(kinded.name, operands, program.scope, c.site);
    }
    // a weighted choice's or a line's, from its argument's items (#5779)
    const chosen = weightedOrLineOf(c, program);
    if (chosen !== null)
      return yield* weightedOrLineItems(
        chosen,
        c.arguments,
        rest,
        (value, path) => this.valueItems(value, at, path),
        program.scope,
        c.site,
        null,
      );
    const conversion = family === "conversion" ? conversionCategory(name) : undefined;
    if (conversion?.kind === "converts") {
      if (rest.length > 0) return [];
      const kind = conversionKind(conversion.result);
      const fallback = defaultOf(c);
      if (fallback !== undefined)
        return [
          makeItem(kind),
          ...convertedDefault(conversion, yield* this.valueItems(fallback, at, [])),
        ];
      return conversion.optional
        ? [makeItem(kind, null, { cert: "pos" }), makeItem("null", null, { cert: "pos" })]
        : [makeItem(kind)];
    }
    if (conversion?.kind === "parses") {
      const expected = yield* contract.expectedOf(c, rest);
      if (expected !== null) return [...expected];
      const fallback = defaultOf(c);
      if (fallback === undefined) return [unknownItem(REASON.external)];
      const items = yield* this.defaultKinds(fallback, at, rest);
      const known =
        items.some((item) => item.eligible === true) &&
        (yield* knownText(c.arguments[0], (text) => contract.contractOfValueAt(text, [])));
      return [...(known ? items.map(ineligible) : items), ...emptyAt(rest)];
    }
    const interaction = family === "interaction" ? interactionCategory(name) : undefined;
    if (interaction?.kind === "asks")
      return rest.length === 0 ? [makeItem(interaction.result)] : [];
    if (interaction?.kind === "toggles") return toggleItems(c, rest);
    if (interaction?.kind === "import") return importItems(rest);
    if (interaction?.kind === "form") return yield* formAnswerItems(contract, c, rest);
    const media = mediaRequest(family, name, c.evidence);
    if (media !== undefined) return mediaItems(media, rest);
    // a clock read gives its declared kind, as an ask does
    const clock = family === "clock" ? clockResult(name) : undefined;
    if (clock !== undefined) return rest.length === 0 ? [makeItem(clock)] : [];
    // a function of numbers or a random draw whose contract gives one kind for any arguments
    const kind =
      family === "numeric" || family === "random"
        ? contractKind(
            name,
            c.arguments.length,
            c.named.map((argument) => argument.name),
          )
        : undefined;
    if (kind !== undefined) return rest.length === 0 ? [makeItem(kind)] : [];
    // V30 §19: askChoice's answer, per option its label, or each of its buttons' values
    if (interaction?.kind === "options") {
      const options = contract.choiceOptions(c, true);
      // (a wide choice's options as a tree of demands, `choiceRange`)
      if (options.length > WIDE)
        return [...(yield* this.choiceRange(c, at, rest, 0, options.length))];
      return yield* choiceItems(
        c,
        rest,
        this.#choiceRead(at),
        contract.choiceKeysStored(),
        options,
        this.#choiceWide(c, at),
      );
    }
    const member = family === "member" ? memberResult(name) : undefined;
    if (member !== undefined) return member.map((kind) => makeItem(kind));
    if (family === "timer" || family === "media") return ownProperty(family);
    const shown = shownResult(name);
    if (shown !== undefined)
      return isHandleKind(shown) ? ownProperty(shown) : rest.length === 0 ? [makeItem(shown)] : [];
    // a range: its elements are its kind's (`kindElement`), nothing stands below it by path
    if (family === "range") return rest.length === 0 ? [makeItem("range")] : [];
    // A receiver without items yet is a provisional bottom, no answer: the method's result stays the bottom, which the
    // solver completes (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44), never an
    // `unknown` with a reason of its own
    if (family === "method" && c.receiver !== null) {
      const receiver = withoutEmpty(yield* this.valueItems(c.receiver, at, []));
      return receiver.flatMap((item) => {
        if (item.tag === "unknown") return [item];
        const declared = declaredMethod(item.tag, name);
        if (declared === undefined) return [OPAQUE_MEMBER];
        // a list of text's element (`declaredElement`), with none where it may hold none; nothing below it
        if (rest.length > 0) {
          const element =
            rest.length === 1 && rest[0] === "element"
              ? declaredElement(item.tag, name)
              : undefined;
          if (element === undefined) return [];
          return [
            ...element.kinds.map((tag) =>
              carried(
                {
                  ...makeItem(tag, item.writer, { context: item.context }),
                  cert: element.kinds.length === 1 ? item.cert : ("pos" as const),
                },
                [item],
              ),
            ),
            ...(element.mayHoldNone ? [EMPTY] : []),
          ];
        }
        return declared.map((tag) =>
          carried(
            {
              ...makeItem(tag, item.writer, {
                context: item.context,
                ...(tag === "list" ? declaredListField(item.tag, name) : {}),
              }),
              cert: declared.length === 1 ? item.cert : ("pos" as const),
            },
            [item],
          ),
        );
      });
    }
    return [unknownItem(REASON.external)];
  }
}

/**
 * The kinds a `get`'s arm may hold definitely and still decide the result, the values without an identity: a
 * reference's kind (`REFERENCE`), an `unknown` or a merely possible kind leaves both arms possibilities (r4-482).
 */
const SETTLED_KINDS: ReadonlySet<ItemTag> = new Set<ItemTag>([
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
  "script",
  "regex",
  "range",
  "list",
  "set",
  "dict",
  "object",
]);

/** Whether each of a `get` arm's items is an emptiness mark, a `null`, or a definite kind of `SETTLED_KINDS`. */
function settledArm(items: readonly Item[]): boolean {
  return items.every(
    (item) =>
      item.tag === "empty" ||
      item.tag === "null" ||
      (item.cert === "def" && SETTLED_KINDS.has(item.tag)),
  );
}

/**
 * What the graph's literal facts say of a `get` at its node `at`: its default is reached where its node is
 * live (`reached`), and only a `get` on a list literal with a literal index is certain: the default dead, the element
 * the value; the literal with no element there, the default the only value (`only`), its receiver's element given
 * nowhere. Elsewhere the element may be absent and both are possible.
 */
export function getProof(
  program: AnalysisInput,
  c: Extract<ValueConstraint, { readonly kind: "get" }>,
  at: FlowNode | null,
): { readonly fallbackAt: FlowNode | null; readonly reached: boolean; readonly only: boolean } {
  const fallbackAt = program.exprAt(program.ownPlaces[c.fallback]?.site ?? c.site);
  const reached = fallbackAt !== null && !fallbackAt.dead;
  const only =
    reached && at?.kind === "default-accepted" && program.flow.predecessors(at).length === 1;
  return { fallbackAt, reached, only };
}

/**
 * Which operands an `otherwise` may give, from its left operand's items `left` (V30 §18, ADR 0021 rule 7.1): the left
 * where it has a kind other than `null`, the fallback where it may be `null` or a value the compiler cannot know. A left
 * with no kind (no items, or an element read's emptiness mark alone) gives neither.
 */
export function fallbackSelection(left: readonly Item[]): {
  readonly left: boolean;
  readonly fallback: boolean;
} {
  const kinds = withoutEmpty(left);
  return {
    left: kinds.some((item) => item.tag !== "null"),
    fallback: kinds.some((item) => item.tag === "null" || item.tag === "unknown"),
  };
}
