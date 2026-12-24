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
import type { RuntimeCheckSite, CoreRuntimeChecks } from "../../backend.js";
import { fits } from "../admission/kinds.js";
import type { Answers } from "../answers.js";
import { type ContractResult } from "../contract-descriptors.js";
import { type ItemTag } from "../items.js";
import { type CoreAnalysisRequest, propertyName } from "../program.js";
import { pathPhrase } from "../messages.js";
import { storeVerdicts } from "./store-verdicts.js";
import {
  readChecksItself,
  type FallbackRequirement,
  type Obligation,
  type RequiredKind,
} from "../result.js";
import { type CheckedDiagnostic } from "../result.js";
import { pathOf } from "./waived-paths.js";
import {
  DEFAULT_LOST_AT_BUDGET,
  LOST_RESERVED,
  OutsideContract,
  SliceIndex,
  UNESTABLISHED_AT_BUDGET,
  type Store,
  storedValue,
  declarations,
  nodeOf,
  unwrap,
} from "./slice-index.js";
import { writtenNullDefault } from "./conversion-operands.js";
import { FunctionPlaces } from "./function-places.js";
import { Contracts, kindsPlan, obligationStore } from "./store-contracts.js";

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

/** Publish the store verdicts and the checks at typed loads and parses. */
export function runtimeChecks(
  answers: Answers,
  index: SliceIndex,
  request: CoreAnalysisRequest,
  /** The diagnostics of a list the compiler reports, the ones in code that runs (`reportedDiagnostics`). */
  reported: (diagnostics: readonly CheckedDiagnostic[]) => readonly CheckedDiagnostic[],
  refuse: (refused: OutsideContract) => void = (refused) => {
    throw refused;
  },
): {
  checks: Map<RuntimeCheckSite, TypeCheckPlan>;
  core: CoreRuntimeChecks;
  contracts: ReadonlyMap<Store, ContractResult>;
  places: FunctionPlaces;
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
  warningChecks(answers, index, core, places);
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
  for (const load of index.loads) {
    const type = contracts.expected(load);
    if (type === null) continue;
    checks.set(load, { type, place: `Storage key ${textOf(unwrap(load.key))}` });
    core.repairs.add(load);
  }
  for (const call of index.calls)
    if (call.callee.kind === "identifier" && call.callee.name === "fromJson") {
      const type = contracts.expected(call);
      if (type === null) continue;
      core.expected.set(call, type);
    }
  // (a region answers the uses of one function; its stores are the whole program's to judge)
  if (answers.program().regional) return { checks, core, contracts: contracts.results, places };
  const stores = storeVerdicts(answers, index);
  for (const [site, check] of stores.checks) checks.set(site, check);
  // (what the walk says a load is read by, the plan reads it by)
  for (const [read, type] of stores.reads)
    if (read.kind === "loadExpression") {
      checks.set(read, { type, place: `Storage key ${textOf(unwrap(read.key))}` });
      core.repairs.add(read);
    } else if (read.kind === "callExpression") core.expected.set(read, type);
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
  return { checks, core, contracts: contracts.results, places };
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
 * site (#2183). A fallback leaves a default unchecked. Other rules leave a check unestablished.
 * This excludes a contract the stop left incomplete that a natural producer reads
 * (#2257), and a store whose destination-type warning the stop removed, where no obligation is owed (#2245).
 */
export function settledOwed(answers: Answers, index: SliceIndex): void {
  const { budget } = answers;
  const stopped =
    budget.exhausted !== null || budget.decisions.some((decision) => decision.stopped);
  if (!stopped || (budget.exhausted !== null && !budget.settled)) return;
  for (const diagnostic of answers.diagnostics) {
    if (diagnostic.class !== "warning-runtime-check") continue;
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
