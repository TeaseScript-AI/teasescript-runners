// The contracts the plan's checks read a value as (`Contracts`): each store's, a typed parse's or load's, and a
// fallback's, from the analysis's answers and the written types; and the type-plan helpers they are made of.
import type {
  AssignmentStatement,
  Expression,
  LetStatement,
  CallExpression,
  LoadExpression,
  BinaryExpression,
} from "../../../ast.js";
import { type TypePlan, type TypeCheckPlan, type TypePropertyPlan } from "../../../plan/model.js";
import { staticText } from "../../../expression-children.js";
import { runCompileTask, type CompileTask, compileChild } from "../../../compile-continuation.js";
import { type StaticType, UNKNOWN_TYPE, union } from "../../../static-types.js";
import { typeFromAnnotation } from "../../../static-types/annotations.js";
import { typePlan } from "../../../type-plans.js";
import { isHandleKind, kindsWithProperty } from "../../../handle-members.js";
import { lazyDefaultArgument } from "../../../lazy-defaults.js";
import { familyOf, type ValueKind, VALUE_KIND_NAMES } from "../../../values/value-kinds.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import { type Answers, type ValueAnswer, type AdmittedType, type PlaceAnswer } from "../answers.js";
import { joinSteps } from "../budget.js";
import { onStack } from "../explicit-stack.js";
import {
  closedType,
  ContractDescriptors,
  type ContractResult,
  levelProof,
  checkedType,
  pastValueDepth,
  VALUE_DEPTH,
} from "../contract-descriptors.js";
import { typedDefault as defaultKinds } from "../contract.js";
import { writtenReader } from "../contract/value-kinds.js";
import { transferTarget } from "./transfers.js";
import { provedTextReceiver } from "./message-text.js";
import { diagnosticSites } from "./diagnostic-sites.js";
import { bindingGate, bodyGate } from "../invocations/gate.js";
import { type FlowNode } from "../flow-graph.js";
import { type ItemTag, REASON, type Item } from "../items.js";
import { propertyStep } from "../program.js";
import { propertyName } from "../projection-steps.js";
import { momentsOf } from "../moments/moments.js";
import { kindsIn, OUTSIDE, SUMMED, UNKNOWN, type Value } from "../moments/values.js";
import { NULL } from "../narrowing/kind-bits.js";
import { pathPhrase } from "../messages.js";
import { termAt, writtenOf } from "../contract/terms.js";
import { type HandleStoreSubject, type RequiredKind, wordedPath } from "../result.js";
import type { AddCall } from "../slice-syntax/operand-rules.js";
import {
  OPEN_BY_STOP,
  OutsideContract,
  SliceIndex,
  type Store,
  type Declaration,
  addsList,
  isTransfer,
  storedValue,
  storePlace,
  valuePlace,
  declaredAt,
  declarationOf,
  nodeOf,
  outsideStructure,
  unwrap,
} from "./slice-index.js";

/** The plan of the kinds an obligation requires: each kind, a collection's elements and an object's properties left open. */
export function kindsPlan(kinds: readonly (ItemTag | RequiredKind)[]): TypePlan | null {
  const members = [...new Set(kinds)].flatMap((kind): TypePlan[] =>
    kind === "non-null" || kind === "unknown" || kind === "empty" ? [] : [kindPlan(kind)],
  );
  if (kinds.includes("unknown") || members.length === 0) return null;
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

/** A kind's plan with its parts left open. */
function kindPlan(kind: ValueKind): TypePlan {
  if (kind === "list" || kind === "set" || kind === "dict") return { kind, element: null };
  if (kind === "object") return { kind: "object", properties: [] };
  return { kind };
}

/**
 * Every value: the plan of a level below a typed parse's or load's value whose type nothing settles (an unknown, or a
 * `null` in its default, ADR 0021 2.6), which a record must still have, so that a missing field takes the default's.
 */
const ANY_VALUE: TypePlan = { kind: "union", members: VALUE_KIND_NAMES.map(kindPlan) };

/** Where a value lands directly: the place a store brings it into, and the path below the place's root. */
interface Landing {
  readonly id: PlaceId;
  readonly path: readonly string[];
}

/** A read has one type for the store checks, the key checks and the emitted plan, per finished analysis. */
const READS = new WeakMap<Answers, Map<Expression, TypePlan | null>>();

/** What a default requires at this level. An open value or a lone null decides nothing. */
function known(value: Value | null): Value | null {
  return value === null || (value.marks & (OUTSIDE | SUMMED | UNKNOWN)) !== 0 || (value.kinds & ~NULL) === 0
    ? null
    : value;
}

/** The contracts the plan content of one program carries. */
export class Contracts {
  readonly #landings = new Map<Expression, Landing | null>();
  readonly #literals = new Map<Expression, Expression | null>();
  /** The stores' contracts (`ContractDescriptors`), read through the answers' places. */
  readonly #descriptors: ContractDescriptors<readonly Expression[]>;
  /** Each add place's written element (`writtenElement`), one object a binding and path. */
  readonly #written = new Map<string, TypePlan | null>();
  readonly #results = new Map<Store, ContractResult>();
  /** The adds into a host global, which owe no element check (`stored`). */
  readonly #intoHost = new Set<Store>();
  /** Each level's kinds for a message's words (`worded`), by its place and key path, asked once. */
  readonly #levelKinds = new Map<string, readonly ItemTag[] | null>();

  /** Each checked store's contract result. */
  public get results(): ReadonlyMap<Store, ContractResult> {
    return this.#results;
  }

  /** Whether `stored` found a store to be an add into a host global, which owes no element check. */
  public intoHost(store: Store): boolean {
    return this.#intoHost.has(store);
  }

  public constructor(
    private readonly answers: Answers,
    private readonly index: SliceIndex,
    private readonly lets: ReadonlyMap<PlaceId, LetStatement>,
  ) {
    this.#descriptors = new ContractDescriptors(
      {
        level: (id, path) => {
          const place = answers.place(id, path);
          return levelProof(place.admitted, () => place.contract.kinds);
        },
        properties: (id, path) => answers.placeProperties(id, path),
      },
      (records) => {
        const below = recordsBelow(records, this.#literalOf);
        return {
          elements: below.elements,
          field: (name) => below.fields.get(name) ?? [],
          order: (names) => fieldOrder(names, below, index),
        };
      },
      answers.epoch,
    );
  }

  /**
   * The check of a store: the destination's written type, else the complete whole type `requiredStores` found for a key
   * a stop or a literal's undecided element left undecided (`Answers.requirement`, #1416), else its contract at the
   * stored path: a complete one's, a lost one's part, none for an open one. `owed` words the obligation that asks, for
   * a refusal's reason.
   */
  public stored(store: Store, owed?: () => string): TypeCheckPlan | null {
    // (a store into a message's `text` taken as a written `string` place's is checked against V30's `string`, not the
    // receiver place's contract, which a parameter's other calls or a mixed place widen)
    if (store.kind === "assignmentStatement" && this.#textStore(store))
      return { type: { kind: "string" }, place: this.#textPlace(store) };
    // (a transfer's place by its function, labelled by `transferTarget`; a statement's by its declaration)
    const target = isTransfer(store) ? transferTarget(this.answers, this.index, store) : null;
    const declaration: Declaration | undefined = isTransfer(store)
      ? target?.declaration
      : declarationOf(this.answers, this.index, this.lets, store, owed);
    if (declaration === undefined) return null;
    // (an add into a host global owes no element check: outside data decides nothing (V30 §12); its receiver keeps
    // the member check the analysis gives it)
    if (declaration.kind === "hostGlobal") {
      this.#intoHost.add(store);
      return null;
    }
    // (a speaker's built-in field takes what its domain takes, which the runtime checks itself, and owes the store no
    // check; a store the analysis refused, by its own judgement of the stored value (`speakerField`), is refused here
    // by its field's reason, #2819)
    if (declaration.kind === "speakerField") {
      const at = this.index.site(storedValue(store));
      for (const diagnostic of diagnosticSites(this.answers).at(at))
        if (
          diagnostic.class === "warning-runtime-check" &&
          diagnostic.rule.rule === "speakerField" &&
          diagnostic.rule.refused !== null
        )
          throw new OutsideContract(storedValue(store), diagnostic.rule.refused);
      return null;
    }
    const value = storedValue(store);
    if (this.handlePropertyStore(store)) return null;
    const whole =
      isTransfer(store) ||
      store.kind === "letStatement" ||
      store.kind === "globalStatement" ||
      (store.kind === "assignmentStatement" && store.target.kind === "identifier");
    const place = storePlace(this.answers, this.index, store);
    const required = place === null ? null : this.answers.requirement(place.id, place.path);
    // (an `addAll`'s list is no record of its element: the element's fields take their written order)
    const settled =
      place === null || (whole && declaration.typeAnnotation !== null) || required !== null
        ? null
        : this.#descriptors.result(place.id, place.path, addsList(store) ? [] : [value], () =>
            outsideStructure(value),
          );
    const result =
      whole && declaration.typeAnnotation !== null
        ? this.#descriptors.written(
            typePlan(typeFromAnnotation(declaration.typeAnnotation)),
            place?.id ?? null,
            place?.path ?? [],
          )
        : required !== null
          ? this.#descriptors.written(
              typePlan(runCompileTask(termTask(required))),
              place!.id,
              place!.path,
            )
          : settled;
    if (result !== null) this.#results.set(store, result);
    const type = result === null ? null : checkedType(result);
    if (type === null) return null;
    if (target !== null) return { type, place: target.label };
    // (a part as messages name it: `'o.n'`, `an element of 'xs'`, `a value of 'd'`)
    return {
      type,
      place: pathPhrase(
        { code: declaration.name.name },
        whole || place === null ? [] : this.#worded(place.id, place.path),
      ),
    };
  }

  /** The words `stored` names an add's place by, where its contract there is open, else `null`. */
  public openPlace(store: AddCall): string | null {
    if (this.#results.get(store)?.state !== "open") return null;
    const declaration = declarationOf(this.answers, this.index, this.lets, store);
    const place = storePlace(this.answers, this.index, store);
    if (
      declaration === undefined ||
      declaration.kind === "speakerField" ||
      declaration.kind === "hostGlobal" ||
      place === null
    )
      return null;
    return pathPhrase({ code: declaration.name.name }, this.#worded(place.id, place.path));
  }

  /**
   * `path`, below the place `store` stores into (its key path's steps, an element `element`, `entry` or `index`), for a
   * message's words (`wordedPath`); unchanged where the answers name no place there.
   */
  public worded(store: Store, path: readonly string[]): readonly string[] {
    const place = storePlace(this.answers, this.index, store);
    return place === null ? path : this.#worded(place.id, path);
  }

  /** What an assignment sets where r4-524 or r4-549 judges it as a store into a handle's own property, else `null`. */
  #judgedStore(store: AssignmentStatement): HandleStoreSubject | null {
    return this.answers.handleStore(nodeOf(this.answers, this.index, store));
  }

  /**
   * Whether an assignment's check into a message's `text` is `string`: a judged store's (r4-524), or one of a value a
   * type test proved text, through message handles alone (r4-534).
   */
  #textStore(store: AssignmentStatement): boolean {
    return (
      this.#judgedStore(store)?.kind === "messageHandle" ||
      provedTextReceiver(this.answers, this.index, store) !== null
    );
  }

  /** A text store's place as messages name it: its receiver as written, then `.text`. */
  #textPlace(store: AssignmentStatement): string {
    const judged = this.#judgedStore(store)?.receiver ?? null;
    const object = judged === null ? provedTextReceiver(this.answers, this.index, store) : null;
    const receiver =
      object === null
        ? judged
        : this.answers
            .program()
            .textAt({
              file: this.index.fileOf(store),
              start: object.span.start.offset,
              end: object.span.end.offset,
            });
    return pathPhrase({ code: `${receiver!}.text` }, []);
  }

  /** `path` below place `id` for a message's words, each level by its admitted kinds (`Answers.admittedType`). */
  #worded(id: PlaceId, path: readonly string[]): readonly string[] {
    return wordedPath(
      path.map((step) => (step === "index" || step === "entry" ? "element" : step)),
      (above) => {
        const key = JSON.stringify([id, above]);
        let kinds = this.#levelKinds.get(key);
        if (kinds === undefined) {
          const level = this.answers.admittedType(id, above);
          kinds = level.by === "undecided" ? null : level.kinds;
          this.#levelKinds.set(key, kinds);
        }
        return kinds;
      },
    );
  }

  /**
   * Whether a store writes a function's parameter or result that has no written type (`untypedFunctionPlace`): a
   * transfer into one, an argument no parameter takes, or an assignment to such a parameter in its function's body, a
   * judged store into a property of a handle it holds apart, which has the property's type (r4-524, r4-549).
   */
  public untypedFunctionPlace(store: Store): boolean {
    if (isTransfer(store))
      return bindingGate(transferTarget(this.answers, this.index, store).declaration);
    if (store.kind === "letStatement" || store.kind === "globalStatement") return false;
    if (
      store.kind === "assignmentStatement" &&
      (this.#judgedStore(store) !== null || this.#textStore(store))
    )
      return false;
    const place = storePlace(this.answers, this.index, store);
    return bodyGate(
      place === null ? undefined : declaredAt(this.index, this.lets, store, place.id),
    );
  }

  /**
   * Whether a property store's receiver may, as it is read, hold a handle but a message: that leaves the value's check to
   * the runtime, which has the kind's table (TSV041), so the store owes none of its own, as before r4-529 typed the read.
   * Only `handleStoreOf` proves that a store reaches handles alone.
   */
  public handlePropertyStore(store: Store): boolean {
    return (
      store.kind === "assignmentStatement" &&
      store.target.kind === "propertyAccessExpression" &&
      kindsWithProperty(store.target.property.name).length > 0 &&
      (this.answers.at(nodeOf(this.answers, this.index, store.target.object))?.items ?? []).some(
        (item) => isHandleKind(item.tag) && item.tag !== "messageHandle",
      )
    );
  }

  /**
   * Whether a store's place is declared with a written type: a variable's, a parameter's or a function's result; or is
   * a handle's own property, where r4-524 or r4-549 judges the store so (`handleStoreDecisions`); a value a type test
   * proved text is no such store (r4-534), or its place would keep checks the test already makes.
   */
  public writtenPlace(store: Store): boolean {
    if (isTransfer(store)) {
      const declaration = transferTarget(this.answers, this.index, store).declaration;
      return declaration !== undefined && declaration.typeAnnotation !== null;
    }
    if (store.kind === "letStatement" || store.kind === "globalStatement")
      return store.typeAnnotation !== null;
    if (store.kind === "assignmentStatement" && this.#judgedStore(store) !== null) return true;
    // (an assignment into no declared place, as into the host's, has none)
    const place = storePlace(this.answers, this.index, store);
    const declaration =
      place === null ? undefined : declaredAt(this.index, this.lets, store, place.id);
    return declaration !== undefined && declaration.typeAnnotation !== null;
  }

  /**
   * The written type of an add's place at its path (#3706: its receiver's written element), as the core reads a written
   * type at a path (`writtenOf`, `termAt`), an optional receiver's included; `null` where it has none. One object for
   * each binding and path, so a proof keyed by it is that receiver's.
   */
  public writtenElement(store: AddCall): TypePlan | null {
    const place = storePlace(this.answers, this.index, store);
    if (place === null) return null;
    const key = JSON.stringify([place.id, place.path]);
    if (this.#written.has(key)) return this.#written.get(key)!;
    const written = writtenOf(this.answers.program().place(place.id).kind);
    const term = written === null ? null : termAt(written, place.path);
    const type = term === null ? null : typePlan(writtenTermType(term));
    this.#written.set(key, type);
    return type;
  }

  /**
   * The label of the place a store stores into (its variable, then the core's steps), as `stored` reads it;
   * `undefined` where the answers name no place there. It reads no value and asks for no contract (#1682).
   */
  public destination(store: Store): string | undefined {
    const place = storePlace(this.answers, this.index, store);
    const declaration: Declaration | undefined = isTransfer(store)
      ? transferTarget(this.answers, this.index, store).declaration
      : store.kind === "letStatement" || store.kind === "globalStatement"
        ? store
        : place === null
          ? undefined
          : declaredAt(this.index, this.lets, store, place.id);
    return place === null || declaration === undefined
      ? undefined
      : [declaration.name.name, ...place.path].join(".");
  }

  /**
   * A collection literal's own contract: its value's place read as a store's is (`#descriptors`), with the literal as
   * its record; `null` where the analysis gives its value no place. `deep` is called past the slice's depth.
   */
  public literal(literal: Expression, deep: () => never): ContractResult | null {
    const id = this.answers.placeAt(nodeOf(this.answers, this.index, literal));
    return id === null ? null : this.#descriptors.result(id, [], [literal], deep);
  }

  /** What a load or parse reads by, including the requirements its stores rely on (ADR 0021 rules 2.6 and 6.2). */
  public expected(call: CallExpression | LoadExpression): TypePlan | null {
    let reads = READS.get(this.answers);
    if (reads === undefined) READS.set(this.answers, (reads = new Map()));
    let type = reads.get(call);
    if (type === undefined) {
      type = this.#reader(call);
      reads.set(call, type);
    }
    return type;
  }

  #reader(call: CallExpression | LoadExpression): TypePlan | null {
    if (call.kind === "loadExpression") {
      const key = unwrap(call.key);
      if (key.kind !== "stringLiteral" || key.parts.some((part) => part.kind !== "stringText"))
        return null;
    }
    const landing = this.landing(call);
    const node = nodeOf(this.answers, this.index, call);
    const program = this.answers.program();
    const place = program.regional ? null : this.answers.placeAt(node);
    let required: Value | null = null;
    const operation = place === null ? undefined : program.opOf.get(place);
    const definitions = this.answers.definitions();
    if (place !== null && (operation === undefined || writtenReader(definitions, operation) === null)) {
      const walk = momentsOf(program, definitions);
      // A load reads by the default. Its result can also contain unchecked fields the default omits.
      const seen = walk.calls.seen(operation?.kind === "load" ? operation.fallback ?? place : place);
      if (seen !== undefined) required = known(walk.views.shared.resolved(seen));
    }
    const expected = runCompileTask(
      this.#answerTask({ node, call, landing, keeps: false }, [], [call], required),
    );
    // a copy of a written type inherits its source's written type as the typed call's receiving type, but without a
    // written reader the core answers the call by its default while its later facts follow that answer, which the
    // lowering cannot widen alone: so a level of the reader's plan that such a copy decides is admitted only for a load of
    // a key another load declares, read as that type (ADR 0021 rule 6.2), where the copy's kinds are the reader's (#6048)
    const declared = call.kind === "loadExpression" && this.#keyDeclared(call);
    if (
      landing !== null &&
      expected !== null &&
      levelsOf(expected).some((level) => {
        const admitted = this.answers.place(landing.id, [...landing.path, ...level]).admitted;
        return (
          admitted.by === "decided" &&
          admitted.inherited &&
          !(declared && sameKinds(admitted.kinds, kindsAt(expected, level)))
        );
      })
    )
      throw new OutsideContract(call, "a typed parse or load into a copy of a written type");
    return expected;
  }

  /** Whether a load's key is one string literal that a load with a written type declares (ADR 0021 rule 6.2). */
  #keyDeclared(call: LoadExpression): boolean {
    const key = staticText(call.key);
    return key !== undefined && this.answers.storageKeys().get(key)?.declaration != null;
  }

  /**
   * The literal data a value is at its level, whose records give a record's fields their order (`fieldOrder`): itself,
   * through parentheses and a typed parse's or load's default, each typed call's once (a chain of nested defaults is
   * followed once), `null` for a typed one without a default.
   */
  readonly #literalOf = (value: Expression): Expression | null => {
    const chain: Expression[] = [];
    let found: Expression | null = null;
    for (let node: Expression | null = unwrap(value); node !== null;) {
      const known = this.#literals.get(node);
      if (known !== undefined) {
        found = known;
        break;
      }
      const inner = typedDefault(node);
      if (inner === undefined) {
        found = node;
        break;
      }
      chain.push(node);
      node = inner === null ? null : unwrap(inner);
    }
    for (const call of chain) this.#literals.set(call, found);
    return found;
  };

  /**
   * The complete contract of the value a fallback stands in for at `steps` below it (ADR 0021 7.2): a `get`'s value,
   * an `otherwise`'s left one without `null`; `null` for another owner.
   */
  public direct(
    owner: BinaryExpression | CallExpression,
    steps: readonly string[],
  ): TypePlan | null {
    const value =
      owner.kind === "binaryExpression" ? owner.left : getReceiver(owner) === null ? null : owner;
    if (value === null) return null;
    // (a contract's path names a dict's value its element, as every key does)
    const below = steps.map(() => "element");
    const landing = this.landing(owner);
    const { contract, written } = this.#provenanceOf(
      value,
      below,
      landing === null ? null : { id: landing.id, path: joinSteps(landing.path, below) },
    );
    // a written level, or one a copy inherits from a written type (ADR 0021 1.3), keeps its type; any other is checked
    // in the fallback rule's family, whole numbers with numbers (ADR 0021 1.2, 7.2): never stricter than the fallback
    // rule for the same default written out (#1539)
    const checked =
      contract === null ? null : numberFamily(contract, (levels) => !writtenAt(written, levels));
    return checked === null || owner.kind === "callExpression" || steps.length > 0
      ? checked
      : withoutNull(checked);
  }

  /**
   * The value an expression gives at `path` below it as the core answers for it, with the provenance of each level below
   * that: the fallback completion's one lookup. On the heap (#2761): a chain of `otherwise` or `get` is as long as its
   * source writes it. Each `otherwise` asks for both operands' values, walks its left operand whole, then its right one,
   * then joins them (`#joined`), so the answers are asked in a recursion's order.
   */
  #provenanceOf(value: Expression, path: readonly string[], landing: Landing | null): Provenance {
    const pending: (
      | { readonly value: Expression; readonly path: readonly string[] }
      | {
          readonly join: BinaryExpression;
          readonly node: FlowNode;
          readonly path: readonly string[];
          readonly parts: number;
        }
    )[] = [{ value, path }];
    const done: Provenance[] = [];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if ("join" in next) {
        const joined = done.splice(done.length - next.parts);
        done.push(this.#joined(next.join, next.node, next.path, joined, landing));
        continue;
      }
      let steps = next.path;
      for (let at = next.value; ;) {
        const read = unwrap(at);
        const node = nodeOf(this.answers, this.index, read);
        const place = this.answers.at(node)?.place ?? null;
        if (place !== null) {
          const below = joinSteps(place.path, steps);
          done.push({
            contract: this.#contract(place.id, below, read),
            written: (levels) =>
              writtenDomain(this.answers.place(place.id, joinSteps(below, levels)).admitted),
          });
          break;
        }
        const receiver = getReceiver(read);
        if (receiver !== null) {
          at = receiver;
          steps = joinSteps(["element"], steps);
          continue;
        }
        if (read.kind === "binaryExpression" && read.operator === "otherwise") {
          const operands = [read.left, read.right].filter((operand) =>
            bringsCollection(this.answers.valueAt(nodeOf(this.answers, this.index, operand), [])),
          );
          pending.push({ join: read, node, path: steps, parts: operands.length });
          for (let part = operands.length - 1; part >= 0; part -= 1)
            pending.push({ value: operands[part]!, path: steps });
          break;
        }
        done.push({
          contract: runCompileTask(this.#answeredTask(node, steps, read)),
          written: NOT_WRITTEN,
        });
        break;
      }
    }
    // EVIDENCE: the walk ends with the first value's provenance alone, each join having taken its parts'.
    return done[0]!;
  }

  /**
   * An `otherwise`'s provenance from its operands' that may bring a collection (`joined`, left first): open where one is,
   * theirs where all are one plan, else the place it lands in, else the core's answer at the `otherwise` itself.
   */
  #joined(
    read: BinaryExpression,
    node: FlowNode,
    path: readonly string[],
    joined: readonly Provenance[],
    landing: Landing | null,
  ): Provenance {
    const contract = joined[0]?.contract ?? null;
    if (joined.some((part) => part.contract === null))
      return { contract: null, written: NOT_WRITTEN };
    if (contract !== null && joined.every((part) => samePlan(part.contract!, contract)))
      return { contract, written: joined.map((part) => part.written) };
    if (contract !== null) {
      // (operands of written types that differ: the core admits the join where it lands, by its copies)
      if (landing === null)
        throw new OutsideContract(read, "a join of different written types that no place admits");
      return {
        contract: this.#contract(landing.id, landing.path, read),
        written: (levels) =>
          writtenDomain(this.answers.place(landing.id, joinSteps(landing.path, levels)).admitted),
      };
    }
    return { contract: runCompileTask(this.#answeredTask(node, path, read)), written: NOT_WRITTEN };
  }

  /**
   * The core's answer at `path` below a value no place holds, as a plan: its kinds, whole numbers among numbers as
   * numbers, a collection's elements by the same rule, an object open; open (`null`) where it may hold an unknown or holds
   * nothing.
   */
  *#answeredTask(
    node: FlowNode,
    path: readonly string[],
    at: Expression,
  ): CompileTask<TypePlan | null> {
    const held = new Set<ItemTag>();
    for (const item of this.answers.valueAt(node, path).items)
      if (item.tag !== "empty") held.add(item.tag);
    if (held.has("unknown") || held.size === 0) return null;
    if (pastValueDepth(path.length)) throw new OutsideContract(at, VALUE_DEPTH);
    if (held.has("number")) held.delete("integer");
    const collection = held.has("list") || held.has("set") || held.has("dict");
    const element = collection
      ? yield* compileChild(this.#answeredTask(node, joinSteps(path, ["element"]), at))
      : null;
    const members = [...held]
      .filter((kind): kind is ValueKind => kind !== "unknown" && kind !== "empty")
      .map((kind) =>
        kind === "list" || kind === "set" || kind === "dict" ? { kind, element } : kindPlan(kind),
      );
    return members.length === 1 ? members[0]! : { kind: "union", members };
  }

  /**
   * Whether an element of a fallback at `steps` below it may be `null`: unless the fallback lands directly in a
   * written place whose type there excludes it.
   */
  public takesNull(owner: Expression, steps: readonly string[]): boolean {
    const landing = this.landing(owner);
    if (landing === null) return true;
    const admitted = this.answers.place(landing.id, [...landing.path, ...steps]).admitted;
    return admitted.by !== "written" || admitted.kinds.includes("null");
  }

  /**
   * Where `value` lands directly (ADR 0021 rule 7.3): through parentheses, either operand of `otherwise`, the `default:`
   * of a call or a load, a list's or set's element and an object's property, to the value a store brings into a place;
   * `null` where it lands in none.
   */
  public landing(value: Expression): Landing | null {
    const climbed: [Expression, readonly string[]][] = [];
    let base: Landing | null = null;
    for (let node = value; ;) {
      const known = this.#landings.get(node);
      if (known !== undefined) {
        base = known;
        break;
      }
      const parent = this.index.parentOf(node);
      if (parent === undefined) {
        const store = this.index.storeOf(node);
        const place =
          store === undefined || storedValue(store) !== node
            ? null
            : valuePlace(this.answers, this.index, store);
        base = place === null ? null : { id: place.id, path: place.path };
        this.#landings.set(node, base);
        break;
      }
      const step = landingStep(parent, node, this.index);
      if (step === null) {
        this.#landings.set(node, null);
        break;
      }
      climbed.push([node, step]);
      node = parent;
    }
    // the values climbed through land below their parent, from the outermost down
    for (let at = climbed.length - 1; at >= 0; at -= 1) {
      const [node, step] = climbed[at]!;
      base = base === null ? null : { id: base.id, path: [...base.path, ...step] };
      this.#landings.set(node, base);
    }
    return base;
  }

  /** A place's contract at a path as the plan's check carries it (`ContractDescriptors`), for a value read from it. */
  #contract(id: PlaceId, path: readonly string[], at: Expression): TypePlan | null {
    return checkedType(this.#descriptors.result(id, path, [], () => outsideStructure(at)));
  }

  /**
   * The core's answer at `path` below a call's value as a plan: its kinds (a written target's, else the default's),
   * integers among numbers as numbers (ADR 0021 1.2), elements and properties by the same rule. At the call an unknown
   * or no kind gives no plan; below it such a level takes every value (2.6). The program leaves the slice
   * (`OutsideContract`) where the plan cannot carry the core's answer exactly.
   */
  *#answerTask(
    at: AnsweredCall,
    path: readonly string[],
    records: readonly Expression[],
    required: Value | null,
    // (a dict place at or above the level: a property's presence there is `unproved`, #5087 ruling 88022)
    underDict = false,
  ): CompileTask<TypePlan | null> {
    const found = this.answers.valueAt(at.node, path);
    // below a written `object` the default's own answer: a `null` field stays open there too
    const decision = at.keeps
      ? defaultKinds(
          this.answers.program(),
          path,
          false,
          false,
          true,
          at.call.kind !== "loadExpression",
        )
      : null;
    const answer =
      decision === null
        ? found
        : { ...found, items: decision.answer(decision.choose(found.items), found.items) };
    const held = new Set<ItemTag>();
    for (const item of answer.items) {
      if (item.tag === "unknown" && (item.reasons & REASON.missing) !== 0) {
        if (item.reasons !== REASON.missing) held.add("unknown");
      } else if (item.tag !== "empty") held.add(item.tag);
    }
    // (a level a stop left open is no open level: the plan would read every value there, the natural one its type, so
    // the program leaves the slice rather than publish a check less, #1526 condition 1, #1767)
    if (answer.items.some(stoppedItem)) throw new OutsideContract(at.call, OPEN_BY_STOP);
    if (held.has("number")) held.delete("integer");
    // Without a written reader the expression's own numeric width decides, even for an integral value.
    if (required !== null) {
      const kinds = kindsIn(required.kinds);
      if (
        held.size === 0 ||
        [...held].some((kind) => !kinds.some((k) => k === kind))
      ) {
        held.clear();
        for (const kind of kinds) held.add(kind);
      }
    }
    // an unknown, or an empty collection's elements, is open; a known `null` is the `null` type
    if (held.has("unknown") || held.size === 0) {
      // (such a call has no type, so what it gives is checked where it is used. Where a default's open field gave the
      // value, that would stop a script the base plays, and the route takes the base's answer, #8305)
      const open = this.answers.program().nullParts.wasMet() && answer.items.some(asOpenField);
      if (path.length === 0 && !open) return null;
      const part =
        at.landing === null ? null : { id: at.landing.id, path: [...at.landing.path, ...path] };
      const place = part === null ? null : this.answers.place(part.id, part.path);
      if (
        part === null || place === null
          ? path.length === 0
          : typesLevel(place.admitted) &&
            !(this.#emptyPart(at.call, path) && this.#oneKindBelow(part, place, at.call))
      )
        throw new OutsideContract(
          at.call,
          "an open part of a typed parse's or load's default that its destination types",
        );
      return path.length === 0 ? null : ANY_VALUE;
    }
    if (pastValueDepth(path.length)) throw new OutsideContract(at.call, VALUE_DEPTH);
    const members: TypePlan[] = [];
    const structured =
      held.has("list") || held.has("set") || held.has("dict") || held.has("object");
    const below = structured ? recordsBelow(records, this.#literalOf) : null;
    for (const tag of VALUE_KIND_NAMES.filter((kind) => held.has(kind)))
      if (tag === "list" || tag === "set" || tag === "dict") {
        const element = yield* compileChild(
          this.#answerTask(
            at,
            [...path, "element"],
            below?.elements ?? [],
            known(required?.element ?? null),
            underDict || tag === "dict",
          ),
        );
        // elements that take every value leave the collection open, as a store's check has it
        members.push({ kind: tag, element: element === ANY_VALUE ? null : element });
      } else if (tag === "object") {
        // a level the place's written type leaves any object (`object`), and every level below one, keeps every key of
        // the value; its properties are the default's, each by the literal data's own answer, as the call's below a
        // written `object` takes every value (#1223)
        const opens = !at.keeps && this.#writtenObject(at.landing, path);
        const literal = opens ? this.#literalOf(at.call) : null;
        const inner =
          literal === null
            ? at
            : { ...at, node: nodeOf(this.answers, this.index, literal), keeps: true };
        const own = opens && inner !== at ? this.answers.valueAt(inner.node, path) : null;
        // (below a written `object` the default's own answer, whose names the plan keeps: a level of it a stop left
        // open is no open level either, #1767)
        if (own !== null && own.items.some(stoppedItem))
          throw new OutsideContract(at.call, OPEN_BY_STOP);
        const names = !opens ? answer.properties : own === null ? [] : own.properties;
        const fields = new Map<string, Value>();
        if (required?.parts != null) {
          const { values } = momentsOf(this.answers.program(), this.answers.definitions()).found;
          for (const [key, part] of values.trees.entries(required.parts))
            if (known(part) !== null) fields.set(propertyName(values.nameOf(key)), part);
        }
        const properties: TypePropertyPlan[] = [];
        const fallback = typedDefault(at.call) ?? null;
        const source = fallback === null ? null : nodeOf(this.answers, this.index, fallback);
        for (const name of fieldOrder([...names, ...fields.keys()], below ?? NO_RECORDS, this.index)) {
          const step = [...path, propertyStep(name)];
          // (ADR 0021 rule 1.4: `maybeAbsent` where a record the read's own source proves to reach the default lacks
          // it, `unproved` where the core cannot prove which records reach it or a dict place stands above, #6033)
          const found =
            source === null || underDict
              ? "unresolved"
              : this.answers.presence(source, path, propertyStep(name));
          const presence =
            found === "absent" ? "maybeAbsent" : found === "unresolved" ? "unproved" : undefined;
          // EVIDENCE: invariant: below the call a level always has a plan (`ANY_VALUE` at the least).
          const type = (yield* compileChild(
            this.#answerTask(
              inner,
              step,
              below?.fields.get(name) ?? [],
              fields.get(name) ?? null,
              underDict,
            ),
          ))!;
          properties.push(presence === undefined ? { name, type } : { name, type, presence });
        }
        members.push(
          opens || at.keeps
            ? { kind: "object", properties, keepExtra: true }
            : { kind: "object", properties },
        );
      } else members.push(kindPlan(tag));
    return unionOf(members);
  }

  /**
   * Whether a typed call's default gives no value at `path`, as at an element of `[]`: it types nothing there (V30
   * §13), so the call reads any value and the store it lands in checks it (V30 §12).
   */
  #emptyPart(call: Expression, path: readonly string[]): boolean {
    const fallback = typedDefault(call) ?? null;
    if (fallback === null) return false;
    const { items } = this.answers.valueAt(nodeOf(this.answers, this.index, fallback), path);
    return items.every((item) => item.tag === "empty");
  }

  /**
   * Whether a place's type at a part (`own`, its answer there), and at each level below it, is written, or of one kind
   * without the transfer mark (r4-458). Any other is joined from several stores or calls, wider than V30 §11 and §12
   * give one of them, so a check against it would pass a wrong value (r4-561).
   */
  #oneKindBelow(part: Landing, own: PlaceAnswer, at: Expression): boolean {
    const plan = this.#contract(part.id, part.path, at);
    return (
      plan !== null &&
      levelsOf(plan).every((level) => {
        const { admitted, contract } =
          level.length === 0 ? own : this.answers.place(part.id, joinSteps(part.path, level));
        if (!typesLevel(admitted) || admitted.by === "written") return true;
        const families = new Set<ValueKind>();
        for (const kind of admitted.kinds)
          if (kind !== "null" && kind !== "unknown" && kind !== "empty")
            families.add(familyOf(kind));
        return families.size <= 1 && !contract.kinds.some((item) => item.untypedParameter === true);
      })
    );
  }

  /** Whether the place a call lands in admits any object at `path` below it by its written type (`object`). */
  #writtenObject(landing: Landing | null, path: readonly string[]): boolean {
    if (landing === null) return false;
    const { admitted } = this.answers.place(landing.id, joinSteps(landing.path, path));
    return admitted.by === "written" && admitted.kinds.includes("object");
  }
}

/**
 * A typed parse or load whose expected type `Contracts.#answerTask` reads: the node it answers by, where it lands, and
 * whether the level is below a written `object`, where the node is its default's literal data (`#literalOf`).
 */
interface AnsweredCall {
  readonly node: FlowNode;
  readonly call: Expression;
  readonly landing: Landing | null;
  readonly keeps: boolean;
}

/**
 * A typed parse's or load's default, which its value is where it gives one: `null` for a typed one without a default,
 * `undefined` for any other expression.
 */
function typedDefault(node: Expression): Expression | null | undefined {
  if (node.kind === "loadExpression") return node.defaultValue;
  return node.kind === "callExpression" &&
    node.callee.kind === "identifier" &&
    node.callee.name === "fromJson"
    ? defaultOf(node)
    : undefined;
}

/**
 * The literal data one step below `values`, found once per level: a list's or set's elements, and each record field's
 * values by name, the names in the order the records first write them.
 */
interface RecordsBelow {
  readonly elements: readonly Expression[];
  readonly fields: ReadonlyMap<string, readonly Expression[]>;
}

/** No literal data below a level. */
const NO_RECORDS: RecordsBelow = { elements: [], fields: new Map() };

function recordsBelow(
  values: readonly Expression[],
  literalOf: (value: Expression) => Expression | null,
): RecordsBelow {
  const elements: Expression[] = [];
  const fields = new Map<string, Expression[]>();
  // element by element: a literal has as many as its source writes, more than a call takes as arguments
  for (const value of values) {
    const node = literalOf(value);
    if (node === null) continue;
    if (node.kind === "listLiteral" || node.kind === "setLiteral")
      for (const element of node.elements) elements.push(element);
    else if (node.kind === "objectLiteral")
      for (const property of node.properties) {
        const found = fields.get(property.name.name);
        if (found === undefined) fields.set(property.name.name, [property.value]);
        else found.push(property.value);
      }
  }
  return { elements, fields };
}

/**
 * A record's field names in the order its own literal records at this level write them, so that a repair's warnings and
 * a parsed record's fields follow its source; names they do not write follow, as the program first writes them.
 */
function fieldOrder(names: Iterable<string>, below: RecordsBelow, index: SliceIndex): string[] {
  const all = new Set(names);
  return [
    ...[...below.fields.keys()].filter((name) => all.has(name)),
    ...index.inWrittenOrder([...all].filter((name) => !below.fields.has(name))),
  ];
}

/** The `default:` a built-in call's value falls back on, or `null`; not a parameter's default. */
function defaultOf(call: CallExpression): Expression | null {
  return (
    call.arguments.find(
      (argument) => argument.kind === "namedArgument" && argument.name.name === "default",
    )?.value ?? null
  );
}

/** Whether an item is a stop's unknown, what the analysis left unread (#1767). */
export function stoppedItem(item: Item): boolean {
  return item.tag === "unknown" && (item.reasons & REASON.budget) !== 0;
}

/** Whether an item may come from outside the script and may be missing, as a default's open field (`nullOrAbsent`). */
function asOpenField(item: Item): boolean {
  const both = REASON.missing | REASON.external;
  return item.tag === "unknown" && (item.reasons & both) === both;
}

/**
 * Whether `node`, inside a store's value, lands in what the store stores: always for a statement or a transfer; for an
 * add, where `node` is its argument or climbs to it through `landingStep`'s steps, so its check checks it (#3706). An
 * add's check checks its argument's value, not what the argument made on the way, such as a list it indexes.
 */
function landsInStore(node: Expression, store: Store, index: SliceIndex): boolean {
  if (store.kind !== "callExpression") return true;
  const argument = storedValue(store);
  for (let at = node; at !== argument;) {
    const parent = index.parentOf(at);
    if (parent === undefined || landingStep(parent, at, index) === null) return false;
    at = parent;
  }
  return true;
}

/** The store an obligation at `expression` is owed at: its store, where the value lands in it (`landsInStore`). */
export function obligationStore(index: SliceIndex, expression: Expression): Store | undefined {
  const store = index.storeOf(expression);
  return store === undefined || landsInStore(expression, store, index) ? store : undefined;
}

/**
 * The steps a value adds below its parent where it lands where the parent does (`Contracts.landing`): none through
 * parentheses, `otherwise` and a `default:`, an element, a property; `null` where it lands nowhere.
 */
function landingStep(
  parent: Expression,
  node: Expression,
  index: SliceIndex,
): readonly string[] | null {
  switch (parent.kind) {
    case "parenthesizedExpression":
      return [];
    case "binaryExpression":
      return parent.operator === "otherwise" ? [] : null;
    case "listLiteral":
    case "setLiteral":
      return ["element"];
    case "objectLiteral": {
      const name = index.propertyOf(node);
      return name === undefined ? null : [propertyStep(name)];
    }
    case "callExpression":
      return lazyDefaultArgument(parent)?.argument.value === node ? [] : null;
    case "loadExpression":
      return parent.defaultValue === node ? [] : null;
    default:
      return null;
  }
}

/** Whether a place types a level: not where it admits every kind, an unrestricted part (V30 §13), or has no kind. */
function typesLevel(
  admitted: AdmittedType,
): admitted is Exclude<AdmittedType, { by: "undecided" }> {
  return admitted.by !== "undecided" && !admitted.kinds.includes("unknown");
}

/**
 * The paths below a value that a plan describes: the value itself, a collection's elements and an object's properties,
 * each structural member of a union's.
 */
function levelsOf(plan: TypePlan): string[][] {
  const levels = new Map<string, string[]>();
  const pending: [TypePlan, string[]][] = [[plan, []]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, path] = next;
    if (at.kind === "union") {
      for (const member of at.members) pending.push([member, path]);
      continue;
    }
    levels.set(path.join("\u0000"), path);
    if ((at.kind === "list" || at.kind === "set" || at.kind === "dict") && at.element !== null)
      pending.push([at.element, [...path, "element"]]);
    else if (at.kind === "object")
      for (const property of at.properties)
        pending.push([property.type, [...path, propertyStep(property.name)]]);
  }
  return [...levels.values()];
}

/**
 * The kinds a plan reads at a level `levelsOf` gives: each union member's there, a structure by its own kind. Only a
 * collection's element is followed: below an object's property it reads none.
 */
function kindsAt(plan: TypePlan, level: readonly string[]): Set<string> {
  const kinds = new Set<string>();
  const pending: [TypePlan, number][] = [[plan, 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, depth] = next;
    if (at.kind === "union") for (const member of at.members) pending.push([member, depth]);
    else if (depth === level.length) kinds.add(at.kind);
    else if (
      (at.kind === "list" || at.kind === "set" || at.kind === "dict") &&
      at.element !== null &&
      level[depth] === "element"
    )
      pending.push([at.element, depth + 1]);
  }
  return kinds;
}

/** Whether an admitted type's kinds are exactly a plan's kinds at a level. */
function sameKinds(admitted: readonly ItemTag[], plan: ReadonlySet<string>): boolean {
  const own = new Set<string>(admitted);
  return own.size === plan.size && [...own].every((kind) => plan.has(kind));
}

/** A value's contract at a path, and whether each level below it (by its steps) is a written domain (`writtenAt`). */
interface Provenance {
  readonly contract: TypePlan | null;
  readonly written: Written;
}

/** Whether a level is a written domain: a value's own test, or a join's, which holds where one of its parts' does. */
type Written = ((levels: readonly string[]) => boolean) | readonly Written[];

/** No level written. */
const NOT_WRITTEN: Written = () => false;

/**
 * `written` at `levels`: its parts asked left to right, each join's before the next part, until one holds; on the heap,
 * as a join holds a chain of `otherwise` as long as its source (#2761).
 */
function writtenAt(written: Written, levels: readonly string[]): boolean {
  const pending: Written[] = [written];
  for (let next = pending.pop(); next !== undefined; next = pending.pop())
    if (typeof next === "function") {
      if (next(levels)) return true;
    } else for (let part = next.length - 1; part >= 0; part -= 1) pending.push(next[part]!);
  return false;
}

/** Whether a value the core answers may be a collection: one of its kinds is, or it may hold an unknown. */
function bringsCollection(value: ValueAnswer): boolean {
  return value.items.some((item) => item.tag === "unknown" || isCollection(item.tag));
}

/** Whether two plans are one type: the same members, in any order, at every level. */
function samePlan(a: TypePlan, b: TypePlan): boolean {
  const key = (root: TypePlan): string => {
    const frame = (plan: TypePlan): PlanText => ({
      plan,
      below:
        plan.kind === "union"
          ? plan.members
          : plan.kind === "list" || plan.kind === "set" || plan.kind === "dict"
            ? plan.element === null
              ? []
              : [plan.element]
            : plan.kind === "object"
              ? plan.properties.map((property) => property.type)
              : [],
      parts: [],
    });
    const frames = [frame(root)];
    return onStack(frames, (at, part: string | undefined) => {
      const { plan, below, parts } = at;
      if (part !== undefined) parts.push(part);
      if (parts.length < below.length) {
        frames.push(frame(below[parts.length]!));
        return null;
      }
      return plan.kind === "union"
        ? parts.sort().join("|")
        : plan.kind === "list" || plan.kind === "set" || plan.kind === "dict"
          ? `${plan.kind}<${plan.element === null ? "" : parts[0]}>`
          : plan.kind === "object"
            ? `{${plan.properties.map((property, index) => `${property.name}${property.presence === undefined ? "" : `?${property.presence}`}: ${parts[index]}`).join(", ")}}`
            : plan.kind;
    });
  };
  return key(a) === key(b);
}

interface PlanText {
  readonly plan: TypePlan;
  readonly below: readonly TypePlan[];
  readonly parts: string[];
}

/** Whether the core answers a domain as written: its own written type, or one a copy inherits (ADR 0021 1.3). */
function writtenDomain(admitted: AdmittedType): boolean {
  return admitted.by === "written" || (admitted.by === "decided" && admitted.inherited);
}

/**
 * A plan with each whole number a number too (the fallback rule's family, ADR 0021 1.2) at each level `widens` says (by
 * its steps below the plan: `element`, a property's step), the levels it does not as they are.
 */
function numberFamily(
  plan: TypePlan,
  widens: (steps: readonly string[]) => boolean,
  steps: readonly string[] = [],
): TypePlan {
  const frame = (at: TypePlan, below: readonly string[]): FamilyFrame => ({
    plan: at,
    steps: below,
    made: [],
  });
  const frames = [frame(plan, steps)];
  return onStack(frames, (at, made: TypePlan | undefined) => {
    const { plan, steps, made: parts } = at;
    if (made !== undefined) parts.push(made);
    switch (plan.kind) {
      case "integer":
        return widens(steps) ? { kind: "union", members: [plan, { kind: "number" }] } : plan;
      case "union": {
        if (parts.length < plan.members.length) {
          frames.push(frame(plan.members[parts.length]!, steps));
          return null;
        }
        const members = parts.flatMap(membersOf);
        // (one member per kind but the collections and objects, which differ by what is below them)
        const kept = members.filter(
          (member, index) =>
            isCollection(member.kind) ||
            member.kind === "object" ||
            members.findIndex((other) => other.kind === member.kind) === index,
        );
        return unionOf(kept);
      }
      case "list":
      case "set":
      case "dict":
        if (plan.element === null) return plan;
        if (parts.length === 0) {
          frames.push(frame(plan.element, joinSteps(steps, ["element"])));
          return null;
        }
        return { kind: plan.kind, element: parts[0]! };
      case "object":
        if (parts.length < plan.properties.length) {
          const property = plan.properties[parts.length]!;
          frames.push(frame(property.type, joinSteps(steps, [propertyStep(property.name)])));
          return null;
        }
        return {
          ...plan,
          properties: plan.properties.map((property, index) => ({
            ...property,
            type: parts[index]!,
          })),
        };
      default:
        return plan;
    }
  });
}

interface FamilyFrame {
  readonly plan: TypePlan;
  readonly steps: readonly string[];
  readonly made: TypePlan[];
}

/** A `get` call's receiver, else `null`. */
function getReceiver(expression: Expression): Expression | null {
  return expression.kind === "callExpression" &&
    expression.callee.kind === "propertyAccessExpression" &&
    expression.callee.property.name === "get"
    ? expression.callee.object
    : null;
}

/** A plan's members: a union's, else the plan itself. */
export function membersOf(plan: TypePlan): readonly TypePlan[] {
  return plan.kind === "union" ? plan.members : [plan];
}

/** A plan without its `null`, `null` where nothing else is left. */
function withoutNull(plan: TypePlan): TypePlan | null {
  const members = membersOf(plan).filter((member) => member.kind !== "null");
  return members.length === 0 ? null : unionOf(members);
}

/** Whether a kind is a collection's. */
export function isCollection(kind: string): boolean {
  return kind === "list" || kind === "set" || kind === "dict";
}

/** One plan of several: the plan itself, or the union of their members. */
export function unionOf(plans: readonly TypePlan[]): TypePlan {
  const members = plans.flatMap((plan) => (plan.kind === "union" ? plan.members : [plan]));
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

/** A written type's term as the type a check takes (`termTask`). */
export function writtenTermType(term: TypeTerm): StaticType {
  return runCompileTask(termTask(term));
}

/**
 * A written type's term as the type a check takes (V30 §13: an unwritten part and a written `object`'s properties take
 * every value), level by level as written; a compile task, as an annotation's conversion is.
 */
function* termTask(term: TypeTerm): CompileTask<StaticType> {
  switch (term.kind) {
    case "atom":
      return closedType(term.name) ?? UNKNOWN_TYPE;
    case "list":
    case "set":
    case "dict":
      return { kind: term.kind, element: yield* compileChild(termTask(term.element)) };
    case "union": {
      const types: StaticType[] = [];
      for (const member of term.members) types.push(yield* compileChild(termTask(member)));
      return union(types);
    }
    case "object":
    default:
      // (a written `object` is any object; a written term holds no other part, and an open one restricts nothing)
      return term.kind === "object" ? { kind: "object", properties: null } : UNKNOWN_TYPE;
  }
}
