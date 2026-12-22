// The plan's runtime checks: the checks the warnings owe at their stores and fallbacks, and the boundaries' at their
// stores or a typed load's or parse's own expression (`runtimeChecks`); and the gate of an obligation a stopped
// decision left against `unknown` (`settledOwed`).
import type {
  BinaryExpression,
  Expression,
  AssignmentStatement,
  CallExpression,
  LoadExpression,
} from "../../../ast.js";
import {
  type TypeCheckPlan,
  type AddCheckPlan,
  type TypePlan,
  type PartCheckPlan,
  type PartStep,
} from "../../../plan/model.js";
import { readPartStep } from "../../../plan/part-steps.js";
import { typePlan } from "../../../type-plans.js";
import type { RuntimeCheckSite, CoreRuntimeChecks } from "../../backend.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import { fits } from "../admission/kinds.js";
import { type Answers, leftOutWarning, outsidePart } from "../answers.js";
import { type ContractResult } from "../contract-descriptors.js";
import { writtenPart } from "../contract.js";
import { below as termBelow } from "../consumers/names.js";
import { type ItemTag } from "../items.js";
import { carriesPartChecks } from "../invocations/gate.js";
import { joinSteps, keptSteps } from "../budget.js";
import { type CoreAnalysisRequest, propertyName, propertyStep } from "../program.js";
import { pathPhrase } from "../messages.js";
import {
  readChecksItself,
  type FallbackRequirement,
  type Obligation,
  type RequiredKind,
} from "../result.js";
import { type CheckedDiagnostic, type CoreDiagnostic } from "../result.js";
import type { RunChecked } from "../slice-syntax.js";
import type { AddCall } from "../slice-syntax/operand-rules.js";
import { pathOf, standingWaiver, waiversStand, withoutPaths } from "./waived-paths.js";
import { diagnosticSites } from "./diagnostic-sites.js";
import {
  DEFAULT_LOST_AT_BUDGET,
  LOST_RESERVED,
  OutsideContract,
  SliceIndex,
  UNESTABLISHED_AT_BUDGET,
  type Store,
  isTransfer,
  storedValue,
  PART_CHECK_AT_ADD,
  PART_CHECK_AT_START,
  PART_CHECK_AT_TRANSFER,
  declarations,
  nodeOf,
  unwrap,
} from "./slice-index.js";
import { CallItems } from "./call-items.js";
import { writtenNullDefault } from "./conversion-operands.js";
import { joinCovers } from "./single-call-join.js";
import {
  type LiftedAdds,
  collectionFree,
  outsideItem,
  unionFree,
  writtenDomain,
} from "./insertions.js";
import { noKindDecides, type ReceiverAdd, SettledReceivers } from "./settled-receivers.js";
import { FunctionPlaces } from "./function-places.js";
import {
  Contracts,
  isCollection,
  kindsPlan,
  membersOf,
  obligationStore,
  readsPlace,
  unionOf,
  writtenTermType,
} from "./store-contracts.js";

/** A selected fallback's checks (the fallback rule's). */
interface Selected {
  readonly fallback: Expression;
  readonly depths: FallbackDepth[];
  /** A written source's requirement at the deepest depth a warning carries it (`DiagnosticRule`'s), and that depth. */
  required: { readonly at: FallbackRequirement; readonly depth: number } | undefined;
}

/** An obligation owed at its store, or a boundary's at a typed load's or parse's own expression. */
interface Owed {
  readonly obligation: Obligation;
  /** Its canonical steps from its rule's root, where its rule names them (a store's, `pathOf`). */
  readonly steps: readonly string[] | null;
}

function warningChecks(
  answers: Answers,
  index: SliceIndex,
  core: {
    readonly requireExisting: Set<AssignmentStatement>;
    readonly indexChecks: Set<CallExpression>;
  },
  places: FunctionPlaces,
): { owed: Owed[]; fallbacks: Map<BinaryExpression | CallExpression, Selected> } {
  const owed: Owed[] = [];
  const fallbacks = new Map<BinaryExpression | CallExpression, Selected>();
  for (const diagnostic of answers.diagnostics) {
    if (diagnostic.class !== "warning-runtime-check") continue;
    if (leftOutWarning(diagnostic)) continue;
    if (places.superseded(diagnostic)) continue;
    // (an operator's warning owes no plan content: the runtime checks its operands itself; it may be sited at a whole
    // compound assignment, #2807, so its site is not read as an expression)
    if (diagnostic.kind === "operator" || readChecksItself(diagnostic)) continue;
    const expression = index.expressionAt(diagnostic.site);
    switch (diagnostic.kind) {
      case "written-target": {
        const held = index.fallbackOf(expression);
        const steps =
          held === undefined
            ? null
            : fallbackSteps(
                diagnostic.obligation.target,
                answers.targetName(nodeOf(answers, index, expression)),
              );
        const owner = steps === null ? undefined : held;
        if (owner === undefined)
          owed.push({ obligation: diagnostic.obligation, steps: pathOf(diagnostic) });
        // (a load's default is checked as the load's result)
        else if (owner.kind !== "loadExpression") {
          const found = fallbacks.get(owner) ?? {
            fallback: expression,
            depths: [],
            required: undefined,
          };
          found.depths.push({ steps: steps!, against: diagnostic.obligation.against });
          const rule = diagnostic.rule;
          if (
            rule.rule === "fallback" &&
            rule.requirement !== undefined &&
            steps!.length >= (found.required?.depth ?? -1)
          )
            found.required = { at: rule.requirement, depth: steps!.length };
          fallbacks.set(owner, found);
        }
        break;
      }
      case "member-read": {
        // a store whose receiver may lack the property, or not be an object, needs it there
        const store = index.storeOfReceiver(expression);
        if (store !== undefined) core.requireExisting.add(store);
        break;
      }
      case "integer-use": {
        // a list `get` checks its index's kind; a count or an index read is the runtime's own check
        const call = index.getOfIndex(expression);
        if (call !== undefined) core.indexChecks.add(call);
        break;
      }
      default:
        // (a new kind names its check here or above: the runtime's own, a planned one, or none)
        diagnostic.kind satisfies never;
    }
  }
  return { owed, fallbacks };
}

/**
 * The runtime checks the core's obligations owe: one whole check per store, whatever the obligations inside its value,
 * and part checks below its destination where that check does not reach; a typed load is read by field by its type
 * (ADR 0021 rule 6.5); an add a gate lifted gets its element check at the call (`lifted`), or an `AddCheckPlan` with
 * `warn`'s warning. A boundary at a load or a `fromJson` that no store takes is its own type's.
 */
export function runtimeChecks(
  answers: Answers,
  index: SliceIndex,
  request: CoreAnalysisRequest,
  /** The diagnostics of a list the compiler reports, the ones in code that runs (`reportedDiagnostics`). */
  reported: (diagnostics: readonly CheckedDiagnostic[]) => readonly CheckedDiagnostic[],
  refuse: (refused: OutsideContract) => void = (refused) => {
    throw refused;
  },
  lifted: LiftedAdds = new Map(),
  warn: (outside: RunChecked) => void = () => {},
): {
  checks: Map<RuntimeCheckSite, TypeCheckPlan>;
  core: CoreRuntimeChecks;
  contracts: ReadonlyMap<Store, ContractResult>;
  places: FunctionPlaces;
  waived: readonly CoreDiagnostic[];
} {
  const textOf = (node: Expression): string => {
    const file = index.fileOf(node);
    return request.files[file]!.source.slice(node.span.start.offset, node.span.end.offset);
  };
  const contracts = new Contracts(answers, index, declarations(answers, index));
  const places = new FunctionPlaces(answers, index, contracts, reported);
  const checks = new Map<RuntimeCheckSite, TypeCheckPlan>();
  const core = {
    requireExisting: new Set<AssignmentStatement>(),
    indexChecks: new Set<CallExpression>(),
    fallbackChecks: new Map<BinaryExpression | CallExpression, TypeCheckPlan>(),
    expected: new Map<CallExpression, TypePlan>(),
    repairs: new Set<LoadExpression>(),
    partChecks: new Map<
      Extract<Store, { kind: "letStatement" | "assignmentStatement" }>,
      readonly PartCheckPlan[]
    >(),
    addChecks: new Map<CallExpression, AddCheckPlan>(),
  };
  // (a store's check without the paths a stepped cycle of copies owes none at, and its warnings there, together,
  // `waived-paths.ts`)
  const waived: CoreDiagnostic[] = [];
  let stand: boolean | null = null;
  const waivedCheck = (store: Store, check: TypeCheckPlan): TypeCheckPlan => {
    const site = index.site(storedValue(store));
    if (answers.waiverAt(site) === undefined) return check;
    if (!(stand ??= waiversStand(answers))) return check;
    const waiver = standingWaiver(answers, site, diagnosticSites(answers).at(site));
    const type = waiver === null ? null : withoutPaths(check.type, waiver.paths);
    if (waiver === null || type === null) return check;
    for (const diagnostic of waiver.waived) waived.push(diagnostic);
    return { ...check, type };
  };
  const { owed, fallbacks } = warningChecks(answers, index, core, places);
  for (const [owner, { fallback, depths, required }] of fallbacks) {
    const type = fallbackPlan(
      fallback,
      depths,
      (steps) => contracts.takesNull(owner, steps),
      (steps) => contracts.direct(owner, steps),
      required,
    );
    if (type !== null)
      core.fallbackChecks.set(owner, { type, place: `the value of '${textOf(owner)}'` });
  }
  // (a conversion's `default:` written `null`: the check of its optional result lets that `null` past the run's own
  // default check, which takes only the result, r4-533)
  for (const call of index.calls) {
    const result = writtenNullDefault(call);
    if (result !== null)
      core.fallbackChecks.set(call, {
        type: kindsPlan([result, "null"])!,
        place: `the value of '${textOf(call)}'`,
      });
  }
  for (const check of answers.checks)
    if (check.boundary) owed.push({ obligation: check, steps: null });
  const typed = new Set<Expression>();
  for (const load of index.loads) {
    const type = contracts.expected(load);
    if (type === null) continue;
    typed.add(load);
    checks.set(load, { type, place: `Storage key ${textOf(unwrap(load.key))}` });
    core.repairs.add(load);
  }
  for (const call of index.calls)
    if (call.callee.kind === "identifier" && call.callee.name === "fromJson") {
      const type = contracts.expected(call);
      if (type === null) continue;
      typed.add(call);
      core.expected.set(call, type);
    }
  // (#4575: a loop storing into its loop variable is taken where its iterable reads a place the analysis names, whose
  // strictness the variable takes, is a range (V30 §6), holds literal data (`readsPlace`), or holds elements the
  // analysis decides without a copy of a written type (`inherited`), the variable then taking the read's answer;
  // elsewhere the loop is refused by name)
  const stores = storeStarts(index);
  for (const loop of index.loops) {
    const iterable = unwrap(loop.iterable);
    if (iterable.kind === "rangeExpression") continue;
    const node = nodeOf(answers, index, iterable);
    if ((answers.at(node)?.place ?? null) !== null) continue;
    const { start, end } = loop.body.span;
    const file = stores.get(index.fileOf(loop));
    const storedIn = (name: string | undefined): boolean => {
      const starts = name === undefined ? undefined : file?.get(name);
      if (starts === undefined) return false;
      let low = 0;
      for (let high = starts.length; low < high;) {
        const middle = (low + high) >> 1;
        if (starts[middle]! < start.offset) low = middle + 1;
        else high = middle;
      }
      return low < starts.length && starts[low]! < end.offset;
    };
    if (!storedIn(loop.variable.name) && !storedIn(loop.valueVariable?.name)) continue;
    const admitted = answers.valueAdmitted(node, ["element"]);
    if (admitted !== null && admitted.by === "decided" && !admitted.inherited) continue;
    if (iterable.kind === "listLiteral" && !readsPlace(iterable)) continue;
    refuse(new OutsideContract(loop.iterable, "a check of a loop variable"));
  }
  // each store's owed obligations, for the parts below its destination its own check does not reach (#1224)
  const atStore = new Map<Store, Obligation[]>();
  // (each owed obligation's canonical steps where its rule names them, never read back from its target's text)
  const canonical = new Map<Obligation, readonly string[]>();
  for (const { obligation, steps } of owed) {
    if (steps !== null) canonical.set(obligation, steps);
    // (an obligation against `unknown` alone carries no plan content: a boundary's is the runtime's validation of
    // representable external data, which runs for every plan)
    if (obligation.against.length === 1 && obligation.against[0] === "unknown") continue;
    const expression = index.expressionAt(obligation.site);
    const store = obligationStore(index, expression);
    // (a store into a handle's property owes nothing, as when its read was opaque: the runtime checks it, r4-529)
    if (store !== undefined && contracts.handlePropertyStore(store)) continue;
    // (the store's own obligation into a covered formal: at the stored value itself)
    if (
      store !== undefined &&
      unwrap(storedValue(store)) === expression &&
      places.coveredTransfer(store)
    )
      continue;
    if (store === undefined) {
      if (obligation.boundary && typed.has(expression)) continue;
      // (a check inside a `for` loop's iterable, the value its loop variable takes, has no store and so no place in the
      // plan)
      let loop: Expression | undefined;
      for (let at: Expression | undefined = expression; at !== undefined; at = index.parentOf(at))
        if (index.iterates(at)) {
          loop = at;
          break;
        }
      // (nor has any other check that no store takes, such as one inside a command's operand: a check without a store
      // has no destination in this slice)
      refuse(
        loop === undefined
          ? new OutsideContract(expression, "a check that no store takes")
          : new OutsideContract(loop, "a check of a loop variable"),
      );
      continue;
    }
    // (an obligation a return that follows each call owes nowhere takes no part check either)
    const owesNothing = places.returnOwesNothing(store, expression, obligation.target);
    if (!owesNothing) {
      const held = atStore.get(store);
      if (held === undefined) atStore.set(store, [obligation]);
      else held.push(obligation);
    }
    if (checks.has(store)) continue;
    // (#2667's rule: a check is published into a function's place only where it has a written type)
    // (r4-504: but a return whose result stands as a variable takes the variable's check, below)
    if (contracts.untypedFunctionPlace(store) && !places.resultAsVariable(store)) {
      // (but a store into a parameter its function never reads owes none, #2768)
      if (places.unreadParameter(store)) continue;
      // (a proved list join owes its one check for its items' obligations, outside data's too)
      const join = places.joins.proved(store);
      if (join !== null && joinCovers(join, expression, obligation)) {
        checks.set(store, join.check);
        continue;
      }
      // (only the transfer's own obligation, at the stored value itself: outside data entering there, or a check against
      // the whole place, which a return waives only where it follows each call, through an `otherwise` too
      // (`returnOwesNothing`); one a literal cell or a part inside it owes stands apart from the place, #2768)
      const unowed =
        store.kind === "returnStatement"
          ? owesNothing || (unwrap(storedValue(store)) === expression && obligation.boundary)
          : unwrap(storedValue(store)) === expression &&
            (obligation.boundary || obligation.target === contracts.destination(store));
      refuse(
        new OutsideContract(
          storedValue(store),
          {
            reason: "untypedFunctionPlace",
            overAllCalls: unowed && isTransfer(store) ? places.unowed(store) : undefined,
          },
          () =>
            `${
              unowed
                ? isTransfer(store)
                  ? "owes no check"
                  : "an assignment to the place"
                : unwrap(storedValue(store)) !== expression
                  ? "a check inside the stored value"
                  : store.kind === "returnStatement"
                    ? places.followsEachCall(store)
                      ? "a part of the result, at a return that follows each call"
                      : "the result, at a return in a function whose parameters all have a type"
                    : "a part of the place"
            }${obligation.boundary ? ", outside data" : ""} @${store.kind} obligation`,
        ),
      );
      continue;
    }
    const type = contracts.stored(
      store,
      () => `${obligation.boundary ? "outside data " : ""}against ${obligation.against.join("|")}`,
    );
    if (type !== null) checks.set(store, waivedCheck(store, type));
    // (an add owes its check at the call, or the value it owes it of would land unchecked)
    else if (store.kind === "callExpression")
      refuse(new OutsideContract(storedValue(store), "a check that no store takes"));
  }
  // A lifted add needs a complete written or inferred check (r4-493, r4-495, #5691), but for one into a host global,
  // which owes none (r4-526). Otherwise decide the comparison with earlier items for all adds to the receiver together
  // (#3706 design round 2, clause 2).
  const proofs = new Map<TypePlan, Map<TypePlan, boolean>>();
  const free = new Map<TypePlan, boolean>();
  const unionless = new Map<TypePlan, boolean>();
  // (for the count: classify each refused descriptor once)
  const shown = new Map<TypePlan, string>();
  const charge = (): void => answers.messageWork(1);
  const collectionless = (type: TypePlan): boolean => {
    let known = free.get(type);
    if (known === undefined) free.set(type, (known = collectionFree(type, charge)));
    return known;
  };
  const decided: {
    readonly add: AddCall;
    readonly proved: boolean;
    readonly refusal: OutsideContract | null;
  }[] = [];
  const receivers = new Map<PlaceId, ReceiverAdd[]>();
  let callItems: CallItems | undefined;
  for (const [add, { what, because, own, settled, receiver }] of lifted) {
    const type = contracts.stored(add);
    // (but an add into a host global, which has the receiver's own check alone)
    if (contracts.intoHost(add)) continue;
    const result = contracts.results.get(add);
    const published =
      type === null || result?.state !== "complete"
        ? undefined
        : (checks.get(add) ?? waivedCheck(add, type));
    const openPlace =
      published === undefined &&
      receiver !== undefined &&
      result?.state === "open" &&
      noKindDecides(answers.place(receiver, ["element"]).contract.kinds)
        ? (contracts.openPlace(add) ?? undefined)
        : undefined;
    if (receiver !== undefined) {
      const group = receivers.get(receiver);
      if (group === undefined) receivers.set(receiver, [{ add, published, openPlace, what }]);
      else group.push({ add, published, openPlace, what });
    }
    if (what === null) continue;
    if (published === undefined) {
      const element = type === null ? "no check" : "an incomplete check";
      const refusal = new OutsideContract(add, what, () => `${because()} | ${element}`);
      decided.push({ add, proved: false, refusal });
      continue;
    }
    const written = contracts.writtenElement(add);
    let proved = written === null ? false : proofs.get(written)?.get(published.type);
    if (proved === undefined && written !== null) {
      proved = writtenDomain(published.type, written, charge);
      proofs.set(written, (proofs.get(written) ?? new Map()).set(published.type, proved));
    }
    // #5780 proves a single type only for elements free of collections. CallItems can also prove nested collections
    // and different types across calls by following each item back to its sources (#6475).
    let inFunction = false;
    if (written === null) {
      if (receiver === undefined) {
        inFunction =
          index.statementOfAdd(add) === undefined || index.functionOfAdd(add) !== undefined;
      } else {
        const node = answers.graph.expressionAt(index.site(add));
        inFunction = node === undefined || answers.graph.callableOf(node.region)?.kind !== "file";
      }
      // (a value come through a typed parameter or a result narrows within a union per call, V30 §13: a settled check
      // over all calls is one only where it holds no union; each descriptor walked once)
      let oneType = own && !inFunction;
      if (!oneType && collectionless(published.type) && settled()) {
        const known = unionless.get(published.type);
        oneType = known ?? unionFree(published.type, charge);
        if (known === undefined) unionless.set(published.type, oneType);
      }
      if (oneType) proved = collectionless(published.type);
      if (!proved && own)
        proved = (callItems ??= new CallItems(answers, index)).proves(add, published.type);
    }
    if (proved !== true) {
      // (for the count, lazily: the check's class where it stays refused)
      const element = (): string => {
        if (written !== null) return "written, its check another domain";
        let kinds = shown.get(published.type);
        if (kinds === undefined) {
          const idle = (): void => {};
          kinds = `${collectionFree(published.type, idle) ? "no collection" : "holding a collection"}${
            unionFree(published.type, idle) ? "" : ", a union"
          }`;
          shown.set(published.type, kinds);
        }
        return `${inFunction ? "in a function body, " : ""}${kinds}`;
      };
      const refusal = new OutsideContract(add, what, () => `${because()} | ${element()}`);
      decided.push({ add, proved: false, refusal });
    } else {
      decided.push({ add, proved: true, refusal: null });
      if (!checks.has(add)) checks.set(add, published);
    }
  }
  // (a receiver an add of which is unproved: its adds publish together a check against the items before, with the
  // warning, where `decline` finds none that keeps its answer; each add's independent obligations are its own check,
  // the rest the comparison's)
  const proven = new Set(decided.flatMap(({ add, proved }) => (proved ? [add] : [])));
  // (a reserved check's canonical steps below its store, never read back from its label: #5272)
  const reserved = new Map(
    answers.reservedChecks().map(({ obligation, below }) => [obligation, below]),
  );
  const settledReceivers = new SettledReceivers(answers, index, request, warn);
  const declined = new Map<AddCall, string>();
  // (an obligation at a value of outside data: the live reading admits one only at a level the script's own items fix,
  // in another add or the same batch, and no call's non-null value decides (`liveUnsettled`), so its check by that
  // kind stays its own add's, clause 2)
  const outside = (obligation: Obligation): boolean => {
    const node = answers.graph.expressionAt(obligation.site);
    const items = node === undefined ? [] : answers.valueAt(node, []).items;
    return items.length > 0 && items.every(outsideItem);
  };
  for (const [binding, adds] of receivers) {
    if (adds.every(({ add, what }) => what === null || proven.has(add))) continue;
    // (each add's own type, asked by `decline` once the live reading has found where its value holds outside data:
    // `null` where it cannot be one or does not carry that data, #3706)
    const owned = new Map<AddCall, TypePlan | null | undefined>();
    const ownOf = (add: AddCall): TypePlan | null | undefined => {
      if (owned.has(add)) return owned.get(add);
      const destination = contracts.destination(add);
      const stepsOf = (obligation: Obligation): readonly string[] | undefined =>
        reserved.get(obligation) ?? belowDestination(destination, canonical.get(obligation));
      const batch = add.callee.property.name === "addAll";
      const tagsAt = (steps: readonly string[]): readonly ItemTag[] =>
        answers
          .valueAt(
            nodeOf(answers, index, add.arguments[0].value),
            keptSteps(answers.work, batch ? ["element"] : [], steps),
          )
          .items.map((item) => item.tag);
      const own = ownCheck(destination, atStore.get(add), stepsOf, outside, tagsAt);
      const named = new Map<TypePlan, ReadonlyMap<string, TypePlan>>();
      const found = lifted
        .get(add)!
        .outsideAt()
        .every((steps) => carries(own, steps, named))
        ? own
        : null;
      owned.set(add, found);
      return found;
    };
    const why = settledReceivers.decline(
      adds,
      lifted.get(adds[0]!.add)!.whenRun,
      collectionless,
      ownOf,
    );
    if (why !== null) {
      for (const { add } of adds) declined.set(add, why);
      continue;
    }
    for (const [add, check] of settledReceivers.publish(binding, adds, owned)) {
      checks.delete(add);
      atStore.delete(add);
      core.addChecks.set(add, check);
    }
  }
  for (const { add, refusal } of decided) {
    if (refusal === null || core.addChecks.has(add)) continue;
    const why = declined.get(add);
    refuse(
      why === undefined
        ? refusal
        : new OutsideContract(add, refusal.what, () => `${refusal.because!()} | ${why}`),
    );
  }
  // (a written function place whose stored value depends on a parameter without a written type keeps its check, as
  // today's plan has it, with no warning: the core proves that value from all calls together, `FunctionPlaces`)
  for (const store of places.keptChecks()) {
    if (checks.has(store)) continue;
    const type = contracts.stored(store);
    if (type !== null) checks.set(store, type);
  }
  // (a waived warning's obligation goes with its path: no part check takes it back)
  const left = new Set(
    waived.flatMap((diagnostic) => ("obligation" in diagnostic ? [diagnostic.obligation] : [])),
  );
  for (const [store, held] of atStore) {
    const destination = contracts.destination(store);
    if (destination === undefined) continue;
    const obligations = left.size === 0 ? held : held.filter((obligation) => !left.has(obligation));
    const whole = checks.get(store)?.type ?? null;
    // (each object type's properties by name, made once for every part the store's check is read at: no search per part)
    const named = new Map<TypePlan, ReadonlyMap<string, TypePlan>>();
    const parts = partChecksOf(destination, obligations, reserved, canonical, (path) =>
      contracts.worded(store, path),
    ).filter((part) => whole === null || !reaches(whole, part.path, named, () => true));
    if (parts.length > 0) {
      if (carriesPartChecks(store)) core.partChecks.set(store, parts);
      else if (isTransfer(store))
        refuse(
          new OutsideContract(
            storedValue(store),
            PART_CHECK_AT_TRANSFER,
            () =>
              `${
                store.kind === "returnStatement" && places.followsEachCall(store)
                  ? "a return that follows each call"
                  : store.kind === "returnStatement"
                    ? "a return in a function whose parameters all have a type"
                    : "an argument or a default"
              }${obligations.some((obligation) => obligation.boundary) ? ", outside data" : ""}, a ${
                unwrap(storedValue(store)).kind
              } @${store.kind}`,
          ),
        );
      else if (store.kind === "callExpression")
        refuse(new OutsideContract(storedValue(store), PART_CHECK_AT_ADD));
      else refuse(new OutsideContract(storedValue(store), PART_CHECK_AT_START));
    }
  }
  // (#5272: a checked read's proof relies on each reserved check; a plan whose store does not hold the key's part to the
  // proof's kind, by its whole check or a part check, would let another kind reach the read, so it is refused: a lost
  // check, r4-487, as at a compared add, which has neither; parts and properties are indexed once, not per reservation)
  const madeAt = new Map<Store, ReadonlySet<string>>();
  const typesNamed = new Map<TypePlan, ReadonlyMap<string, TypePlan>>();
  for (const { obligation, below } of answers.reservedChecks()) {
    const expression = index.expressionAt(obligation.site);
    const store = obligationStore(index, expression);
    const destination = store === undefined ? undefined : contracts.destination(store);
    const type = kindsPlan(obligation.against);
    const part =
      store === undefined || destination === undefined || type === null
        ? null
        : partOf(destination, below, type, (path) => contracts.worded(store, path));
    if (store !== undefined && part !== null) {
      let made = madeAt.get(store);
      if (made === undefined) {
        const parts =
          store.kind === "letStatement" || store.kind === "assignmentStatement"
            ? (core.partChecks.get(store) ?? [])
            : [];
        madeAt.set(store, (made = new Set(parts.map((at) => JSON.stringify([at.path, at.type])))));
      }
      if (holdsPart(checks.get(store)?.type ?? null, made, part, typesNamed)) continue;
    }
    refuse(
      new OutsideContract(store === undefined ? expression : storedValue(store), LOST_RESERVED),
    );
  }
  return { checks, core, contracts: contracts.results, places, waived };
}

/**
 * An add's own check beside its items' comparison (clause 2): the kinds each obligation the comparison does not
 * discharge (a boundary's, another kind than a copy's, one at `outside` data) requires at its canonical property path
 * below `destination`, as one type, an object level taking `null` only where its value may be no object (`tagsAt`);
 * `undefined` where it owes none, `null` where it cannot be one or does not take a kind the add's own items fix.
 */
function ownCheck(
  destination: string | undefined,
  obligations: readonly Obligation[] | undefined,
  stepsOf: (obligation: Obligation) => readonly string[] | undefined,
  outside: (obligation: Obligation) => boolean,
  tagsAt: (steps: readonly string[]) => readonly ItemTag[],
): TypePlan | null | undefined {
  const owed = (obligations ?? []).filter(
    (one) => one.boundary || one.kind !== "copy-type" || outside(one),
  );
  if (owed.length === 0) return undefined;
  if (destination === undefined) return null;
  interface Node {
    type: TypePlan | null;
    readonly below: Map<string, Node>;
  }
  const root: Node = { type: null, below: new Map() };
  for (const obligation of owed) {
    const type = kindsPlan(obligation.against);
    if (type === null) return null;
    const steps = stepsOf(obligation) ?? (obligation.target === destination ? [] : null);
    // (an own check reads only its parts' paths, never their place's words)
    const part = steps === null ? null : partOf(destination, steps, type, (path) => path);
    if (part === null) return null;
    let at = root;
    for (const step of part.path) {
      // (an own check names properties alone)
      const name = readPartStep<string | null>(step, {
        property: ({ property }) => property,
        elements: () => null,
      });
      if (name === null) return null;
      let next = at.below.get(name);
      if (next === undefined) at.below.set(name, (next = { type: null, below: new Map() }));
      at = next;
    }
    if (at.type !== null && JSON.stringify(at.type) !== JSON.stringify(type)) return null;
    at.type = type;
  }
  // (ruling 89522 point 3: the own type takes every kind the add's own items fix at a path, `null` included, else it is
  // none; an object's level checks only the properties a value has, and a `null` one where the value may be another)
  // DEPTH: a part's property steps, within the slice's depth (`SLICE_DEPTH`) as every place path is
  const typeOf = (node: Node, steps: readonly string[]): TypePlan | null => {
    const tags = tagsAt(steps);
    if (node.below.size === 0)
      return node.type === null || tags.every((tag) => takes(node.type!, tag)) ? node.type : null;
    // (a level's own kind beside its parts': only an object's with no parts named, which the parts' object takes)
    if (node.type !== null && (node.type.kind !== "object" || node.type.properties.length > 0))
      return null;
    if (
      !tags.every(
        (tag) => tag === "object" || tag === "null" || tag === "unknown" || tag === "empty",
      )
    )
      return null;
    const properties = [];
    for (const [name, below] of node.below) {
      const type = typeOf(below, joinSteps(steps, [propertyStep(name)]));
      if (type === null) return null;
      properties.push({ name, type });
    }
    const object: TypePlan = { kind: "object", properties };
    return tags.some((tag) => tag !== "object")
      ? { kind: "union", members: [object, { kind: "null" }] }
      : object;
  };
  return typeOf(root, []);
}

/**
 * Whether a check of `type` lets a value of the kind `tag` through, a tag the add's value holds at a path (a value a type
 * test proved included); `unknown` and `empty` constrain nothing.
 */
export function takes(type: TypePlan, tag: ItemTag): boolean {
  if (tag === "unknown" || tag === "empty") return true;
  if (tag === "null") return takesNull(type);
  const members = type.kind === "union" ? type.members : [type];
  return members.some(
    (member) => member.kind !== "union" && member.kind !== "never" && fits(tag, member.kind, true),
  );
}

/** Whether `type` lets `null` through. */
// DEPTH: a type's union nesting, flat in the plans `kindsPlan` makes
function takesNull(type: TypePlan): boolean {
  return type.kind === "null" || (type.kind === "union" && type.members.some(takesNull));
}

/**
 * Whether an add's own type checks its value at `steps` below the element, each step a property (ruling 88136 point 7:
 * outside data its value holds there is carried by that check, not left to the items' comparison); `named`, each
 * object type's properties by name, made once for all the add's paths.
 */
function carries(
  type: TypePlan | null | undefined,
  steps: readonly string[],
  named: Map<TypePlan, ReadonlyMap<string, TypePlan>>,
): boolean {
  let at: TypePlan | null = type ?? null;
  for (const step of steps) {
    const object =
      at === null
        ? undefined
        : at.kind === "union"
          ? at.members.find((one) => one.kind === "object")
          : at;
    if (object?.kind !== "object") return false;
    let properties = named.get(object);
    if (properties === undefined) {
      const byName = new Map<string, TypePlan>();
      for (const property of object.properties)
        if (!byName.has(property.name)) byName.set(property.name, property.type);
      named.set(object, (properties = byName));
    }
    at = properties.get(propertyName(step)) ?? null;
  }
  return at !== null;
}

/**
 * A store rule's steps from its root (`pathOf`) below `destination`, whose label names that root and then the steps to
 * the stored place; `undefined` where they do not start with those.
 */
function belowDestination(
  destination: string | undefined,
  steps: readonly string[] | undefined,
): readonly string[] | undefined {
  if (destination === undefined || steps === undefined) return undefined;
  const above = destination.split(".").slice(1);
  return steps.length >= above.length && above.every((step, at) => steps[at] === step)
    ? steps.slice(above.length)
    : undefined;
}

/**
 * Whether a store's checks hold every value at `part`'s path to `part`'s type: a part check of that path and type (in
 * `made`, by their text), or a whole check whose every member reaching the path lets through only the part type's kinds
 * there (`named`: each object type's properties by name, shared by the stores).
 */
function holdsPart(
  whole: TypePlan | null,
  made: ReadonlySet<string>,
  part: PartCheckPlan,
  named: Map<TypePlan, ReadonlyMap<string, TypePlan>>,
): boolean {
  if (made.has(JSON.stringify([part.path, part.type]))) return true;
  if (whole === null) return false;
  const allowed = new Set(
    (part.type.kind === "union" ? part.type.members : [part.type]).map((member) => member.kind),
  );
  return reaches(whole, part.path, named, (at) => allowed.has(at.kind));
}

/**
 * After a settled stop, an owed obligation against exactly `unknown` that is not a store's declines the program at its
 * site (#2183): a fallback's, which no `fallbackCheck` can carry (`fallbackPlan`), as a default left unchecked; any other
 * rule's as an unestablished check. Not caught: a contract the stop left incomplete that a natural producer reads
 * (#2257), and a store whose destination-type warning the stop removed, where no obligation is owed (#2245).
 */
export function settledOwed(answers: Answers, index: SliceIndex): void {
  const { budget } = answers;
  const stopped =
    budget.exhausted !== null || budget.decisions.some((decision) => decision.stopped);
  if (!stopped || (budget.exhausted !== null && !budget.settled)) return;
  for (const diagnostic of answers.diagnostics) {
    if (diagnostic.class !== "warning-runtime-check") continue;
    if (leftOutWarning(diagnostic)) continue;
    const { obligation } = diagnostic;
    if (obligation.against.length !== 1 || obligation.against[0] !== "unknown") continue;
    if (diagnostic.rule.rule === "store") continue;
    throw new OutsideContract(
      index.expressionAt(obligation.site),
      diagnostic.rule.rule === "fallback" ? DEFAULT_LOST_AT_BUDGET : UNESTABLISHED_AT_BUDGET,
    );
  }
}

/**
 * The part checks a store's owed obligations below its destination make (#1224): nothing is checked that the analysis
 * does not owe there. For new outside parts use the store rule's steps to distinguish a property
 * named `element` from an element. Other obligations keep their reserved path or target text.
 */
function partChecksOf(
  destination: string,
  obligations: readonly Obligation[],
  reserved: ReadonlyMap<Obligation, readonly string[]>,
  canonical: ReadonlyMap<Obligation, readonly string[]>,
  worded: (path: readonly string[]) => readonly string[],
): PartCheckPlan[] {
  const out: PartCheckPlan[] = [];
  const made = new Set<string>();
  for (const obligation of obligations) {
    const below =
      reserved.get(obligation) ??
      (outsidePart(obligation)
        ? belowDestination(destination, canonical.get(obligation))
        : undefined);
    if (below?.length === 0) continue;
    if (below === undefined && !obligation.target.startsWith(`${destination}.`)) continue;
    const type = kindsPlan(obligation.against);
    const part =
      type === null
        ? null
        : partOf(
            destination,
            below ?? obligation.target.slice(destination.length + 1).split("."),
            type,
            worded,
          );
    if (part === null) continue;
    const key = JSON.stringify([part.path, part.type]);
    if (made.has(key)) continue;
    made.add(key);
    out.push(part);
  }
  return out;
}

/**
 * A part check of `type` at `steps` below a destination (`pathText`'s steps: a property's name, quoted for an internal
 * one, `element`, `entry` or `index` for an element), its place the path as messages name one (`pathPhrase`), its steps
 * below the destination's place `worded`; `null` for a step of another form, which makes no part.
 */
function partOf(
  destination: string,
  steps: readonly string[],
  type: TypePlan,
  worded: (path: readonly string[]) => readonly string[],
): PartCheckPlan | null {
  const path: PartStep[] = [];
  for (const step of steps)
    if (step === "element" || step === "entry" || step === "index") path.push({ element: true });
    else if (
      step !== "iteration" &&
      (step.startsWith("'") || /^[\p{L}_][\p{L}\p{N}_]*$/u.test(step))
    )
      path.push({ property: propertyName(step) });
    else return null;
  // (the place as messages name a path below one in words: `'copy.open'`, `an element of 'copy.xs'`, `a value of 'd'`)
  const [root, ...above] = destination.split(".");
  return { path, type, place: pathPhrase({ code: root! }, worded([...above, ...steps])) };
}

/**
 * Whether a check of `type` checks every value at `path` below it, and `takes` each type the path reaches (`named`:
 * object types' properties by name): a member that cannot hold the next step leaves no value there; an open level
 * (an object without the property, a collection with open elements) reaches nothing below.
 */
function reaches(
  type: TypePlan,
  path: readonly PartStep[],
  named: Map<TypePlan, ReadonlyMap<string, TypePlan>>,
  takes: (at: TypePlan) => boolean,
): boolean {
  const pending: [TypePlan, number][] = [[type, 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, depth] = next;
    if (at.kind === "union") {
      for (const member of at.members) pending.push([member, depth]);
      continue;
    }
    if (depth === path.length) {
      if (!takes(at)) return false;
      continue;
    }
    const below = readPartStep<TypePlan | "none" | "open">(path[depth]!, {
      property: ({ property: name }) => {
        if (at.kind !== "object") return "none";
        let properties = named.get(at);
        if (properties === undefined) {
          const byName = new Map<string, TypePlan>();
          for (const property of at.properties)
            if (!byName.has(property.name)) byName.set(property.name, property.type);
          named.set(at, (properties = byName));
        }
        return properties.get(name) ?? "open";
      },
      elements: () =>
        at.kind !== "list" && at.kind !== "set" && at.kind !== "dict"
          ? "none"
          : (at.element ?? "open"),
    });
    // (a member that cannot hold the step leaves no value there; an open level checks nothing below)
    if (below === "open") return false;
    if (below !== "none") pending.push([below, depth + 1]);
  }
  return true;
}

/**
 * The fallback rule's obligation at one depth of a fallback: its element steps below the fallback, and the kinds it
 * requires there.
 */
interface FallbackDepth {
  readonly steps: readonly string[];
  readonly against: readonly RequiredKind[];
}

/**
 * The element steps of a fallback rule's target below the fallback named `name` (`targetName`), or `null` for another
 * (a store rule's).
 */
function fallbackSteps(target: string, name: string | null): string[] | null {
  if (name === null) return null;
  if (target === name) return [];
  if (!target.startsWith(`${name}.`)) return null;
  const steps = target.slice(name.length + 1).split(".");
  return steps.every((step) => step === "element" || step === "entry") ? steps : null;
}

/**
 * A selected fallback's check from the fallback rule's kinds at its depths (ADR 0021 7.2), `null` where none; a
 * collection no literal holds checked whole, as the value it stands in for is there (#1539), else outside the slice.
 * A written source's requirement (`required`, r4-484) gives, at each depth, whether `null` fits, the collection kinds,
 * and the complete type of a collection no literal holds, as the fallback rule decided them.
 */
function fallbackPlan(
  fallback: Expression,
  depths: readonly FallbackDepth[],
  takesNull: (steps: readonly string[]) => boolean,
  whole: (steps: readonly string[]) => TypePlan | null,
  required: { readonly at: FallbackRequirement; readonly depth: number } | undefined,
): TypePlan | null {
  const deepest = depths.reduce((most, depth) => Math.max(most, depth.steps.length), 0);
  // (a written source's requirement per depth, from the deepest a warning carries up)
  const requirements: (FallbackRequirement | undefined)[] = [];
  for (
    let at = required?.at ?? null, depth = required?.depth ?? -1;
    at !== null && depth >= 0;
    at = at.above, depth -= 1
  )
    requirements[depth] = at;
  const nullAt = (depth: number, steps: readonly string[]): boolean =>
    requirements[depth]?.takesNull ?? takesNull(steps);
  // the literal the fallback's value is at each depth, as far as a literal holds it
  const literals: (Expression | null)[] = [];
  for (
    let at: Expression | null = selectedLiteral(fallback), depth = 0;
    depth <= deepest;
    depth += 1
  ) {
    literals.push(at);
    at =
      at !== null &&
      (at.kind === "listLiteral" || at.kind === "setLiteral") &&
      at.elements.length > 0
        ? selectedLiteral(at.elements[0]!)
        : null;
  }
  let below: TypePlan | null = null;
  // (whether a receiving union's kinds add to the source's at a depth below the one in hand, carried up once)
  let addsBelow = false;
  for (
    let depth = deepest;
    depth >= 0;
    addsBelow ||= requirements[depth] !== undefined && receivingAdds(requirements[depth]!),
      depth -= 1
  ) {
    const here = depths.filter((entry) => entry.steps.length === depth);
    const kinds = here.flatMap((entry) => entry.against);
    const step = depths.find((entry) => entry.steps.length > depth)?.steps[depth];
    const literal = literals[depth] ?? null;
    const requirement = requirements[depth];
    // (a written source's collection kinds there, and the receiving type's where its union exception holds, whatever
    // its first element is)
    const written =
      requirement === undefined
        ? null
        : [
            ...(writtenPart(requirement.part)?.kinds ?? []),
            ...(requirement.receiving === null || !requirement.holds
              ? []
              : (writtenPart(requirement.receiving)?.kinds ?? [])),
          ];
    const collections: TypePlan[] =
      below === null || step === undefined
        ? []
        : step === "entry"
          ? [{ kind: "dict", element: below }]
          : literal?.kind === "listLiteral"
            ? [{ kind: "list", element: below }]
            : literal?.kind === "setLiteral"
              ? [{ kind: "set", element: below }]
              : (["list", "set"] as const)
                  .filter((kind) => written === null || written.includes(kind))
                  .map((kind) => ({ kind, element: below! }));
    // below the fallback itself an element may be `null` too, as the rule decided for a written source, else unless a
    // written place it lands in excludes it
    const steps = depths.find((entry) => entry.steps.length >= depth)?.steps.slice(0, depth) ?? [];
    if (literal === null && collections.length === 0 && kinds.some(isCollection)) {
      const complete =
        requirement === undefined
          ? whole(steps)
          : jointPlan(requirement.part, requirement.receiving, requirement.holds);
      const held =
        complete === null ? [] : membersOf(complete).filter((member) => isCollection(member.kind));
      if (held.length === 0)
        throw new OutsideContract(
          fallback,
          "a default whose collection the value it stands in for does not type",
        );
      const scalars = kindsPlan(kinds.filter((kind) => !isCollection(kind)));
      below = unionOf([
        ...held,
        ...(scalars === null ? [] : [scalars]),
        ...(depth > 0 && nullAt(depth, steps) ? [{ kind: "null" } as const] : []),
      ]);
      continue;
    }
    // (ruling 68735's fallback: a literal level no step assembles whose elements owe a check below it, as a dict beside
    // `null` whose cells an `element` step reads, is checked whole by the written source's complete term; where only the
    // receiving union's kinds below it could admit the fallback, it is refused by name, #4667)
    if (
      requirement !== undefined &&
      below !== null &&
      collections.length === 0 &&
      !kinds.some(isCollection)
    ) {
      if (addsBelow)
        throw new OutsideContract(
          fallback,
          "a literal collection holding an opaque element only its receiving union's kinds below it could admit",
        );
      below = jointPlan(requirement.part, requirement.receiving, requirement.holds);
      continue;
    }
    // (a collection kind no literal step assembles here, as a dict literal beside an opaque sibling at an element step,
    // is the written source's complete term at this depth, so its leaves keep their check: design report 66204 clause 4)
    const complete =
      requirement === undefined || collections.length > 0 || !kinds.some(isCollection)
        ? null
        : jointPlan(requirement.part, requirement.receiving, requirement.holds);
    const accepted =
      complete === null
        ? []
        : membersOf(complete).filter(
            (member) => isCollection(member.kind) && kinds.some((kind) => kind === member.kind),
          );
    const others = kindsPlan([
      ...(collections.length === 0
        ? kinds.filter((kind) => !accepted.some((member) => member.kind === kind))
        : kinds.filter((kind) => kind !== "list" && kind !== "set" && kind !== "dict")),
      ...(depth > 0 && (kinds.length > 0 || collections.length > 0) && nullAt(depth, steps)
        ? (["null"] as const)
        : []),
    ]);
    const parts = [...collections, ...accepted, ...(others === null ? [] : [others])];
    below = parts.length === 0 ? null : unionOf(parts);
  }
  return below;
}

/** Whether a depth's requirement takes a kind, or a `null`, only its receiving union's exception admits there. */
function receivingAdds(at: FallbackRequirement): boolean {
  const own = writtenPart(at.part);
  const into = at.receiving === null ? null : writtenPart(at.receiving);
  return (
    at.holds &&
    own !== null &&
    into !== null &&
    (into.kinds.some((tag) => !own.kinds.some((ref) => fits(tag, ref, true))) ||
      (into.optional && !own.optional))
  );
}

/** The literal a value is, through parentheses and constant indexes of list literals, or `null`. */
function selectedLiteral(expression: Expression): Expression | null {
  let at = unwrap(expression);
  while (at.kind === "indexExpression") {
    const list = unwrap(at.object);
    const index = unwrap(at.index);
    const element =
      list.kind === "listLiteral" && index.kind === "numberLiteral"
        ? list.elements[index.value]
        : undefined;
    if (element === undefined) return null;
    at = unwrap(element);
  }
  return at.kind === "listLiteral" || at.kind === "setLiteral" || at.kind === "dictLiteral"
    ? at
    : null;
}

/** Start offsets of identifier assignments, grouped by file and target name and sorted within each group. */
function storeStarts(index: SliceIndex): Map<number, Map<string, number[]>> {
  const out = new Map<number, Map<string, number[]>>();
  for (const store of index.assignments) {
    if (store.target.kind !== "identifier") continue;
    const file = index.fileOf(store);
    const names = out.get(file) ?? new Map<string, number[]>();
    out.set(file, names);
    const starts = names.get(store.target.name) ?? [];
    names.set(store.target.name, starts);
    starts.push(store.span.start.offset);
  }
  for (const names of out.values())
    for (const starts of names.values()) starts.sort((a, b) => a - b);
  return out;
}

/**
 * The complete check of a written source's part beside the type the value lands in there, one element step a level
 * (r4-484): a level takes the receiving kinds and `null` only where they hold the part's, the fallback rule's own test
 * (`fallbackFitsAt`; `holds`, its answer at the requirement's depth), so a literal and an opaque value get one answer.
 * Linear in the terms' size: a level matches its kinds once each (`writtenPart`), never its written members.
 */
// DEPTH: the written terms' collection depth, below `SLICE_DEPTH` in the slice's written types (`annotationOutside`)
function jointPlan(
  part: TypeTerm | null,
  receiving: TypeTerm | null,
  holds?: boolean,
): TypePlan | null {
  // (past the written part, the receiving type's own there; an open written part takes every value)
  if (part === null) return receiving === null ? null : typePlan(writtenTermType(receiving));
  const own = writtenPart(part);
  if (own === null) return typePlan(writtenTermType(part));
  // (an open receiving part is no union and adds no alternative: the written part alone, design report 66204 clause 3)
  const into = receiving === null ? null : writtenPart(receiving);
  const eligible =
    into !== null &&
    (holds ?? own.kinds.every((tag) => into.kinds.some((ref) => fits(tag, ref, true))));
  const kinds = [...new Set([...own.kinds, ...(eligible ? into.kinds : [])])];
  const nullable =
    (into === null || into.optional) && (own.optional || (eligible && into.optional));
  // (an object's properties as the written type spells them, the part's and an eligible receiving type's)
  const objects = (term: TypeTerm | null): TypePlan[] => {
    const plan = term === null ? null : typePlan(writtenTermType(term));
    return plan === null ? [] : membersOf(plan).filter((member) => member.kind === "object");
  };
  const scalars = kindsPlan(kinds.filter((kind) => !isCollection(kind) && kind !== "object"));
  const members: TypePlan[] = [
    ...(scalars === null ? [] : membersOf(scalars)),
    ...kinds.filter(isCollection).map((kind): TypePlan => {
      // (one step below on both sides; the receiving type's level below is weighed there, as the rule weighs each depth)
      const element = jointPlan(
        own.kinds.includes(kind) ? termBelow(part, "element") : null,
        into !== null && into.kinds.includes(kind) ? termBelow(receiving, "element") : null,
      );
      return kind === "list"
        ? { kind: "list", element }
        : kind === "set"
          ? { kind: "set", element }
          : { kind: "dict", element };
    }),
    ...(kinds.includes("object")
      ? [...objects(part), ...(eligible ? objects(receiving) : [])]
      : []),
    ...(nullable ? [{ kind: "null" } as const] : []),
  ];
  return members.length === 0 ? null : unionOf(members);
}
