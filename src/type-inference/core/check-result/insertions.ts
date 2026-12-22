// Adds the route answers: an add on a name or a part of its value (`addCall`), a statement's or a value's whose place
// the walk proves (r4-517), that passes the gates below with the check publication proves (`LiftedAdds`, r4-493,
// r4-495, r4-497 to r4-499, r4-514, r4-516); and one on a value no name holds (`temporaryAdd`). Any other is refused.
import type { Expression } from "../../../ast.js";
import { expressionParts } from "../../../expression-children.js";
import type { TypePlan } from "../../../plan/model.js";
import { VALUE_KINDS } from "../../../values/value-kinds.js";
import type { Constraint, PlaceId, RegionRef, SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import { concrete, fits } from "../admission/kinds.js";
import { keptSlice, keptSteps, keptText } from "../budget.js";
import { levelWalk, SLICE_DEPTH, SliceDepth } from "../contract-descriptors.js";
import { termAt, writtenOf } from "../contract/terms.js";
import { REASON, type Item, type ItemTag } from "../items.js";
import { propertyName, propertyStep, siteKey } from "../program.js";
import type { CoreDiagnostic } from "../result.js";
import type { Outside } from "../slice-syntax.js";
import { type AddCall, sliceCall } from "../slice-syntax/operand-rules.js";
import { mayLoseChange } from "./changed-copies.js";
import { diagnosticSites } from "./diagnostic-sites.js";
import { type SliceIndex, nodeOf, storePlace, unwrap } from "./slice-index.js";

const RECEIVER =
  "an add to a list or set other than one started empty and changed only by its own adds";
const ELEMENT = "an add to a list or set whose element type the analysis does not settle";
const READER = "an add of a typed parse, a load or a default";
const NOT_A_LIST = "an addAll of a value that is no list";
const OWED = "an add whose argument check cannot be published where it is owed";
const TEMPORARY = "this add to a value no name holds";
const SETTLED = "element settled";

/**
 * The adds a gate below lifted (#5691), each with its gate's words, awaiting their proof at publication (`runtimeChecks`):
 * each carries its element check, or that refusal; and the other adds of a receiver whose items may settle its element
 * when the script runs (`receiver`), which publication decides together. Not `outcomeOf`'s `liftable`, the refusals it
 * goes on past.
 */
export type LiftedAdds = Map<AddCall, LiftedAdd>;

/**
 * A lifted add's refusal words, `null` for an add no gate held that stands here for its `receiver`, and its receiver's
 * class for the count (`Outside`'s `because`).
 */
export interface LiftedAdd {
  readonly what: string | null;
  readonly because: () => string;
  /**
   * Whether #5780's inferred check may stand outside every function body without `settled`: a `let` a literal starts
   * and its own adds in its own code alone change.
   */
  readonly own: boolean;
  /**
   * Whether the analysis settles every level of the receiver's element over all calls (`elementSettled`, r4-495): one
   * kind at each level, an item come through a call or a parameter without a written type counting as the kind it holds;
   * publication also asks the check to hold no union. Asked only where `own` does not decide, once a binding.
   */
  readonly settled: () => boolean;
  /**
   * `null` where each level of the receiver's element holds only items its run's values settle (`liveUnsettled`,
   * #3706 design round 2), else the first level's reason, in words. Once a binding.
   */
  readonly whenRun: () => string | null;
  /**
   * The steps below the element where the add's own value holds outside data, as the live reading (`whenRun`) found
   * them, but for a value a type test proved of a kind the script's items fix there: each its own check must carry
   * (#3706, ruling 88136 point 7). Known once `whenRun` has run.
   */
  readonly outsideAt: () => readonly (readonly string[])[];
  /**
   * The binding, where every write of it is an add the route takes and its items may settle its element when the script
   * runs (#3706 design round 2, clause 1): a `let` without a written type that `[]` starts, never stored again.
   */
  readonly receiver: PlaceId | undefined;
}

/** A descriptor's row: a list, set, dict, object or union, or an atom (a scalar's, a plain kind's or `never`). */
type DescriptorRow = "atom" | "list" | "set" | "dict" | "object" | "union";

function rowOf(node: TypePlan): DescriptorRow | null {
  switch (node.kind) {
    case "list":
    case "set":
    case "dict":
    case "object":
    case "union":
      return node.kind;
  }
  if (node.kind === "never") return "atom";
  const facts: { readonly type?: string } | undefined = Object.hasOwn(VALUE_KINDS, node.kind)
    ? VALUE_KINDS[node.kind]
    : undefined;
  return facts?.type === "scalar" || facts?.type === "kind" ? "atom" : null;
}

/** Each node of a descriptor once, an array's members by index; `false` at a node `take` refuses. */
function everyNode(
  from: TypePlan,
  take: (node: TypePlan, row: DescriptorRow) => boolean,
  charge: () => void,
): boolean {
  const pending = [from];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    charge();
    const row = rowOf(node);
    if (row === null || !take(node, row)) return false;
    if (node.kind === "union") for (const member of node.members) pending.push(member);
    else if (node.kind === "object")
      for (const property of node.properties) pending.push(property.type);
    else if (
      (row === "list" || row === "set" || row === "dict") &&
      "element" in node &&
      node.element !== null
    )
      pending.push(node.element);
  }
  return true;
}

/**
 * Whether a lifted add's descriptor is its receiving binding's own written element domain (`written`, #3706 design round
 * 2, clause 2): every level of it written, no object and no open element, and the descriptor that domain, a union's
 * members as a set. An inferred element's lift is `collectionFree`'s (#5780). Work: a unit a written node, and one a
 * pair of descriptor nodes compared, each pair once (`charge`).
 */
export function writtenDomain(
  type: TypePlan,
  written: TypePlan | null,
  charge: () => void,
): boolean {
  return (
    written !== null &&
    everyNode(
      written,
      (node, row) => row !== "object" && !("element" in node && node.element === null),
      charge,
    ) &&
    sameDomain(type, written, charge)
  );
}

/**
 * Whether two descriptors of known rows take the same values: equal rows and atoms, parts alike, unions as sets. Each
 * pair of nodes is compared once (`seen`), and a call descends only where both share a row, one the written element.
 */
// DEPTH: `annotationOutside` bounds collection nesting by `SLICE_DEPTH`; at most one union level between collections
function sameDomain(
  a: TypePlan,
  b: TypePlan,
  charge: () => void,
  seen = new Map<TypePlan, Map<TypePlan, boolean>>(),
): boolean {
  const known = seen.get(a)?.get(b);
  if (known !== undefined) return known;
  charge();
  const same = (one: TypePlan, other: TypePlan): boolean => sameDomain(one, other, charge, seen);
  let answer: boolean;
  if (a.kind !== b.kind) answer = false;
  else if (a.kind === "union" && b.kind === "union")
    answer =
      a.members.every((one) => b.members.some((other) => same(one, other))) &&
      b.members.every((one) => a.members.some((other) => same(other, one)));
  // (no written domain holds an object: `writtenDomain` refuses it before)
  else if (a.kind === "object") answer = false;
  else if ("element" in a && "element" in b)
    answer =
      a.element === null || b.element === null
        ? a.element === b.element
        : same(a.element, b.element);
  else answer = !("element" in a) && !("element" in b);
  seen.set(a, (seen.get(a) ?? new Map<TypePlan, boolean>()).set(b, answer));
  return answer;
}

/** Whether a descriptor holds no list, set or dict at any depth, each node of a known row (#5780). */
export function collectionFree(type: TypePlan, charge: () => void): boolean {
  return everyNode(type, (_node, row) => row !== "list" && row !== "set" && row !== "dict", charge);
}

/** Whether a descriptor holds no union at any depth, each node of a known row (#3706). */
export function unionFree(type: TypePlan, charge: () => void): boolean {
  return everyNode(type, (_node, row) => row !== "union", charge);
}

/**
 * The adds on a value no name holds that the route refuses: each without its own compile error, one of two: TSV067 at
 * its receiver (`changedCopies`), or its method's member error at the call (`receivers`). Any other error at either
 * site, or inside the argument, is not its own. Work: each copy error and each add charged once (`messageWork`); an add
 * with no copy error also pays for its call-site query (`diagnosticSites`).
 */
export function* temporaryAddRefusals(
  answers: Answers,
  index: SliceIndex,
  copyErrors: readonly { readonly site: SourceSite }[],
): Generator<Outside> {
  if (index.temporaryAdds.length === 0) return;
  answers.messageWork(copyErrors.length + index.temporaryAdds.length);
  const lost = new Set<string>();
  for (const error of copyErrors) lost.add(siteKey(error.site));
  const sites = diagnosticSites(answers);
  for (const call of index.temporaryAdds)
    if (
      !lost.has(siteKey(index.site(call.callee.object))) &&
      !sites.at(index.site(call)).some(methodError)
    )
      yield { file: index.fileOf(call), span: call.span, what: TEMPORARY };
}

/** At an add's call, its own error there: the member error of the call's method (`methodReceiver`), TSV043. */
const methodError = (diagnostic: CoreDiagnostic): boolean =>
  diagnostic.class === "compile-error" &&
  diagnostic.kind !== "written-type" &&
  diagnostic.rule.rule === "member" &&
  diagnostic.rule.use === "call";

/** The writes of a binding the receiver decision reads: the collector's stores into it, its `assign`s and `mutate`s. */
interface Writes {
  readonly stores: Extract<Constraint, { kind: "store" }>[];
  assigns: number;
  readonly mutates: Extract<Constraint, { kind: "mutate" }>[];
}

/**
 * The adds' gates in source order, each add at its first failing rule in `main`'s order: receiver, element, reader,
 * known non-list for `addAll`, owed check. One that may lift (#5691) goes into `lifted`, proved at publication; a typed
 * reader but a whole load, a non-list or an unnamed form never lifts. Work: each argument once (twice a whole load's
 * parts), a part's chain once, each binding's reads once per settlement, a part's destination once (`elements`, `parts`).
 */
export function* insertionRefusals(
  answers: Answers,
  index: SliceIndex,
  lifted: LiftedAdds,
  copyErrors: readonly { readonly site: SourceSite }[],
): Generator<Outside> {
  if (index.adds.length === 0 && index.otherAdds.length === 0) return;
  const program = answers.program();
  answers.messageWork(program.constraints.length);
  // (#6567: an add whose receiver has TSV067 and whose store went into nothing, through a dict's `values` or `keys`, is
  // answered by that compile error, as `temporaryAddRefusals` answers a temporary's; any other keeps its refusal)
  const lost = new Set(copyErrors.map((error) => siteKey(error.site)));
  const intoNothing = new Set<string>();
  const bindingAt = (expression: Expression): PlaceId | undefined => {
    const occurrence = program.placeBySite.get(siteKey(index.site(unwrap(expression))));
    return occurrence === undefined ? undefined : program.occurrenceOf.get(occurrence);
  };
  const addOf = new Map<string, PlaceId | undefined>();
  for (const call of index.adds)
    addOf.set(siteKey(index.site(call)), bindingAt(call.callee.object));
  const writes = new Map<PlaceId, Writes>();
  const writesOf = (binding: PlaceId): Writes => {
    let found = writes.get(binding);
    if (found === undefined) writes.set(binding, (found = { stores: [], assigns: 0, mutates: [] }));
    return found;
  };
  for (const constraint of program.constraints)
    if (constraint.kind === "store" && program.place(constraint.into).kind.kind === "binding")
      writesOf(constraint.into).stores.push(constraint);
    else if (constraint.kind === "store") {
      // (a store into nothing, by its place's site: an add's place is its call's)
      const site = program.place(constraint.into).site;
      if (site !== null && answers.storedIntoNothing(constraint.into))
        intoNothing.add(siteKey(site));
    } else if (constraint.kind === "assign") writesOf(constraint.binding).assigns += 1;
    else if (constraint.kind === "mutate") writesOf(constraint.binding).mutates.push(constraint);
  const receivers = new Map<PlaceId, boolean>();
  const liftable = new Map<PlaceId, boolean>();
  const fresh = new Map<PlaceId, boolean>();
  const elements = new Map<PlaceId, boolean>();
  const acrossCalls = new Map<PlaceId, boolean>();
  const settledOf =
    (binding: PlaceId): (() => boolean) =>
    () => {
      let found = acrossCalls.get(binding);
      if (found === undefined)
        acrossCalls.set(binding, (found = elementSettled(answers, binding, "called")));
      return found;
    };
  const runs = new Map<PlaceId, string | null>();
  // (each receiver's adds, the writes whose values its items are: read apart where a level holds outside data, clause 2;
  // complete once the refusals are walked, before any `whenRun`)
  const writers = new Map<PlaceId, AddCall[]>();
  const argumentAt = (add: AddCall, path: readonly string[]) =>
    answers.valueAt(
      nodeOf(answers, index, add.arguments[0].value),
      keptSteps(
        answers.work,
        add.callee.property.name === "addAll" ? ["element"] : [],
        keptSlice(answers.work, path, 1),
      ),
    );
  // (each path's adds whose value reaches it, in the adds' order, from its parent's: a closed object reaches only the
  // names it has, as a property it lacks holds nothing that decides; one that may be another value (outside data, a
  // call's value, another kind) reaches every name below, so its work is each path below it)
  interface Below {
    readonly named: Map<string, AddCall[]>;
    readonly open: AddCall[];
  }
  const reaching = new Map<PlaceId, Map<string, readonly AddCall[]>>();
  const below = new Map<PlaceId, Map<string, Below>>();
  const order = new Map<AddCall, number>();
  // DEPTH: a path's steps, below the slice's depth (`SLICE_DEPTH`), each prefix's answer kept once
  const reachOf = (binding: PlaceId, path: readonly string[]): readonly AddCall[] => {
    if (path.length <= 1) return writers.get(binding) ?? [];
    let known = reaching.get(binding);
    if (known === undefined) reaching.set(binding, (known = new Map()));
    const key = keptText(answers.work, path);
    const kept = known.get(key);
    if (kept !== undefined) return kept;
    const parent = keptSlice(answers.work, path, 0, path.length - 1);
    const step = path[path.length - 1]!;
    let found: readonly AddCall[];
    if (step === "element") found = reachOf(binding, parent);
    else {
      let levels = below.get(binding);
      if (levels === undefined) below.set(binding, (levels = new Map()));
      const parentKey = keptText(answers.work, parent);
      let level = levels.get(parentKey);
      if (level === undefined) {
        level = { named: new Map(), open: [] };
        for (const add of reachOf(binding, parent)) {
          answers.messageWork(1);
          const at = argumentAt(add, parent);
          if (
            at.items.some(
              (item) =>
                (item.tag !== "object" && item.tag !== "null" && item.tag !== "empty") ||
                outsideItem(item) ||
                item.called === true ||
                item.untypedParameter === true,
            )
          )
            level.open.push(add);
          else
            for (const name of at.properties) {
              const adds = level.named.get(name);
              if (adds === undefined) level.named.set(name, [add]);
              else adds.push(add);
            }
        }
        levels.set(parentKey, level);
      }
      const named = level.named.get(propertyName(step)) ?? [];
      found =
        level.open.length === 0
          ? named
          : keptSteps(answers.work, named, level.open).sort(
              (a, b) => order.get(a)! - order.get(b)!,
            );
    }
    known.set(key, found);
    return found;
  };
  // (ruling 89522 point 2: an add's outside data at a path is its own check's to carry, but for a value a type test
  // proved of a kind the script's own items fix there)
  const outsideAt = new Map<AddCall, (readonly string[])[]>();
  const writtenAt = (binding: PlaceId, path: readonly string[]): readonly Item[] => {
    const each = reachOf(binding, path).map((add) => {
      answers.messageWork(1);
      return { add, items: argumentAt(add, path).items };
    });
    const all = each.flatMap(({ items }) => items);
    // (each kind once: the search per outside item is bounded by the table of kinds, not the items)
    const fixed = new Set<ItemTag>();
    for (const item of all) if (!outsideItem(item) && concrete(item)) fixed.add(item.tag);
    const isFixed = (tag: ItemTag): boolean => {
      for (const ref of fixed) if (fits(tag, ref, true)) return true;
      return false;
    };
    for (const { add, items } of each)
      if (
        items.some((item) => outsideItem(item) && (item.tag === "unknown" || !isFixed(item.tag)))
      ) {
        const steps = keptSlice(answers.work, path, 1);
        const known = outsideAt.get(add);
        if (known === undefined) outsideAt.set(add, [steps]);
        else known.push(steps);
      }
    return all;
  };
  // (deferred to publication: it reads an add's argument again per path it reaches where the level holds outside data)
  const whenRunOf =
    (binding: PlaceId): (() => string | null) =>
    () => {
      let found = runs.get(binding);
      if (found === undefined) {
        const reason = elementClass(answers, binding, "live", (path) => writtenAt(binding, path));
        runs.set(binding, (found = reason === SETTLED ? null : reason));
      }
      return found;
    };
  /** A `let`'s start, unwrapped, where it is its one store and nothing assigns it. */
  const startOf = (binding: PlaceId): Expression | undefined => {
    const place = program.place(binding).kind;
    if (place.kind !== "binding" || place.declared !== "let") return undefined;
    const site = program.place(binding).site;
    const statement = site === null ? undefined : index.findStatementAt(site);
    if (statement?.kind !== "letStatement") return undefined;
    const { stores, assigns } = writesOf(binding);
    if (assigns > 0 || stores.length !== 1 || stores[0]!.how !== "initializer") return undefined;
    return unwrap(statement.initializer);
  };
  // (`proved`: a `let` without a written type started by `[]` or `set[]`; liftable: a `let` started by a list or set
  // literal; each with one store, no `assign`, each `mutate` its own add in its own code. A copy, written or not, is
  // neither; r4-499's gate below takes it)
  const receiverOwn = (binding: PlaceId, proved: boolean): boolean => {
    const written = program.place(binding).kind;
    if (proved && written.kind === "binding" && written.written !== null) return false;
    const start = startOf(binding);
    if (start === undefined) return false;
    const literal = start.kind === "listLiteral" || start.kind === "setLiteral";
    if (!literal || (proved && start.elements.length > 0)) return false;
    const region = writesOf(binding).stores[0]!.region;
    return writesOf(binding).mutates.every(
      (mutate) =>
        addOf.get(siteKey(mutate.point.site)) === binding && sameRegion(mutate.region, region),
    );
  };
  // (#3706: a `let` whose every store, its start and each assignment, is a list or set literal: never a copy, so its
  // element is its own place's on every run, whatever else changes it in place and in whichever body; its check needs
  // `settled`, and stands at an add in any body: one that runs before the `let` stops with `TSR070` at its receiver,
  // never on a host global of its name (V30 §29, r4-497)
  const receiverFresh = (binding: PlaceId): boolean => {
    const place = program.place(binding).kind;
    if (place.kind !== "binding" || place.declared !== "let") return false;
    const { stores } = writesOf(binding);
    return (
      stores.some((store) => store.how === "initializer") &&
      stores.every((store) => {
        const value = program.place(store.value).kind;
        return (
          value.kind === "value" && (value.node === "listLiteral" || value.node === "setLiteral")
        );
      })
    );
  };
  // (#3706 design round 2, clause 1: a `let` without a written type that `[]` starts, never stored again, whose every
  // change is an add the route takes, in any body: its items may settle its element when the script runs)
  const settling = (binding: PlaceId): boolean => {
    const place = program.place(binding).kind;
    if (place.kind !== "binding" || place.written !== null) return false;
    const start = startOf(binding);
    if (start === undefined) return false;
    return (
      start.kind === "listLiteral" &&
      start.elements.length === 0 &&
      writesOf(binding).mutates.every((mutate) => addOf.get(siteKey(mutate.point.site)) === binding)
    );
  };
  const settlings = new Map<PlaceId, boolean>();
  const at = (expression: Expression, what: string): Outside => ({
    file: index.fileOf(expression),
    span: expression.span,
    what,
  });
  // (for the count, `Outside`'s `because`: the receiver's origin, what changes it besides its own adds, and whether the
  // analysis settles its element; test-only and lazy, so the route neither runs nor charges it)
  let calls: Map<string, Expression> | undefined;
  const classes = new Map<PlaceId, string>();
  const classOf = (binding: PlaceId): string => {
    let found = classes.get(binding);
    if (found === undefined) classes.set(binding, (found = receiverClass(binding)));
    return found;
  };
  const receiverClass = (binding: PlaceId): string => {
    if (calls === undefined) {
      calls = new Map();
      for (const call of index.calls) calls.set(siteKey(index.site(call)), call);
    }
    const place = program.place(binding).kind;
    if (place.kind !== "binding") return "no binding";
    if (place.declared !== "let") return `a ${place.declared}`;
    const site = program.place(binding).site;
    const statement = site === null ? undefined : index.findStatementAt(site);
    let origin = place.written === null ? "" : "written, ";
    if (statement?.kind !== "letStatement") origin += "another declaration";
    else {
      const start = unwrap(statement.initializer);
      origin +=
        start.kind === "listLiteral" || start.kind === "setLiteral"
          ? start.elements.length === 0
            ? "started empty"
            : "started filled"
          : start.kind === "callExpression"
            ? start.callee.kind === "propertyAccessExpression"
              ? "a method's result"
              : "a function's result"
            : start.kind === "identifier" ||
                start.kind === "propertyAccessExpression" ||
                start.kind === "indexExpression"
              ? "a copy"
              : start.kind;
    }
    const { stores, assigns, mutates } = writesOf(binding);
    const changes = new Set<string>();
    if (assigns > 0) changes.add("assigned");
    if (stores.some((store) => store.how !== "initializer")) changes.add("stored");
    const region = stores.find((store) => store.how === "initializer")?.region;
    for (const mutate of mutates) {
      const key = siteKey(mutate.point.site);
      if (addOf.get(key) === binding) {
        if (region === undefined || !sameRegion(mutate.region, region))
          changes.add("its adds in another body");
        continue;
      }
      const call = calls.get(key);
      const node =
        index.findExpressionAt(mutate.point.site) ?? index.findStatementAt(mutate.point.site);
      changes.add(
        call?.kind === "callExpression" && call.callee.kind === "propertyAccessExpression"
          ? `.${call.callee.property.name}()`
          : `a change at ${node?.kind ?? "no node"}`,
      );
    }
    const changed = changes.size === 0 ? "its own adds alone" : [...changes].sort().join(" + ");
    const strict = elementClass(answers, binding);
    const over = strict === SETTLED ? strict : elementClass(answers, binding, "called");
    return `${origin} | ${changed} | ${strict}${over === strict ? "" : ` (over all calls: ${over.replace("element ", "")})`}`;
  };
  const otherClass = (call: Expression): string => {
    if (call.kind !== "callExpression" || call.callee.kind !== "propertyAccessExpression")
      return "another call";
    const receiver = unwrap(call.callee.object);
    return receiver.kind === "identifier"
      ? "an add as a value, or of other arguments"
      : receiver.kind === "propertyAccessExpression" || receiver.kind === "indexExpression"
        ? "an add to a part of a value"
        : `an add to ${receiver.kind}`;
  };
  const others = index.otherAdds;
  const parts = new Map<string, boolean>();
  let other = 0;
  const before = (call: Expression): boolean => {
    const next = others[other];
    if (next === undefined) return false;
    const [file, callFile] = [index.fileOf(next), index.fileOf(call)];
    return (
      file < callFile || (file === callFile && next.span.start.offset < call.span.start.offset)
    );
  };
  for (const call of index.adds) {
    for (; before(call); other += 1) {
      const one = others[other]!;
      yield { ...at(one, RECEIVER), because: () => otherClass(one) };
    }
    if (
      lost.has(siteKey(index.site(call.callee.object))) &&
      intoNothing.has(siteKey(index.site(call)))
    )
      continue;
    // (#3706: an add to a part of a name's value, `xs[0]` or `o.items`, at the destination its definition names)
    const projected = unwrap(call.callee.object).kind !== "identifier";
    const destination = projected ? storePlace(answers, index, call) : null;
    const binding = projected ? destination?.id : addOf.get(siteKey(index.site(call)));
    if (binding === undefined) {
      yield { ...at(call, RECEIVER), because: () => "no binding" };
      continue;
    }
    // (a part whose value has no add: the member error at the call answers it, V30 §16)
    if (
      projected &&
      diagnosticSites(answers)
        .at(index.site(call))
        .some(
          (d) =>
            d.class === "compile-error" &&
            d.kind === "member-read" &&
            d.rule.rule === "member" &&
            d.rule.use === "store",
        )
    )
      continue;
    // (a part passes the receiver gate where no step of its chain may compute a copy (V30 §16, TSV067's rule) and its
    // destination has a written term, else the analysis settles the element there over all writes and calls, V30 §12;
    // publication proves the check or refuses it, as for a name)
    if (projected) {
      const path = destination!.path;
      const key = `${binding}:${keptText(answers.work, path)}`;
      let decided = parts.get(key);
      if (decided === undefined) {
        const written = writtenOf(program.place(binding).kind);
        decided =
          (written !== null && termAt(written, path) !== null) ||
          elementClass(answers, binding, "called", undefined, path) === SETTLED;
        parts.set(key, decided);
      }
      if (!decided || mayLoseChange(answers, index, call.callee.object)) {
        yield {
          ...at(call, RECEIVER),
          because: () => (decided ? "a part through a copy" : "a part, unsettled"),
        };
        continue;
      }
    }
    if (!receivers.has(binding)) receivers.set(binding, receiverOwn(binding, true));
    const proved = !projected && receivers.get(binding)!;
    if (!proved && !liftable.has(binding)) liftable.set(binding, receiverOwn(binding, false));
    const own = !projected && (proved || liftable.get(binding)!);
    if (!own && !fresh.has(binding)) fresh.set(binding, receiverFresh(binding));
    // (r4-499: a receiver neither its own nor fresh, a copy's or an answer's included, passes the receiver gate where the
    // analysis settles its element over all its writes, V30 §12; publication may still refuse its check)
    if (!projected && !own && !fresh.get(binding)!) {
      // (r4-516: as r4-514's destination, a written type or the element settled over all writes and calls also passes)
      if (!elements.has(binding))
        elements.set(
          binding,
          elementSettled(answers, binding) ||
            writtenOf(program.place(binding).kind) !== null ||
            settledOf(binding)(),
        );
      if (!elements.get(binding)!) {
        yield { ...at(call, RECEIVER), because: () => classOf(binding) };
        continue;
      }
    }
    const argument = call.arguments[0].value;
    const walk = argumentWalk(argument, answers, index);
    const notList =
      call.callee.property.name === "addAll" &&
      (answers.at(nodeOf(answers, index, argument))?.items ?? []).some(
        (item) => item.tag !== "list" && item.tag !== "unknown" && item.tag !== "empty",
      );
    if (proved && !elements.has(binding)) elements.set(binding, elementSettled(answers, binding));
    // (the first gate in `main`'s order, the receiver, the element, a reader, a known non-list, an owed check: the add's
    // refusal where it cannot lift, a typed parse or load (#5771), a non-list or a form the walk does not name; else the
    // words its lift is proved under at publication)
    const first = !proved
      ? RECEIVER
      : !elements.get(binding)!
        ? ELEMENT
        : walk.typedReader || walk.reader
          ? READER
          : notList
            ? NOT_A_LIST
            : walk.unnamed || walk.owed
              ? OWED
              : undefined;
    const because = (): string => classOf(binding);
    if (!settlings.has(binding)) settlings.set(binding, settling(binding));
    const receiver = !projected && settlings.get(binding)! ? binding : undefined;
    if (receiver !== undefined) {
      const known = writers.get(receiver);
      order.set(call, order.size);
      if (known === undefined) writers.set(receiver, [call]);
      else known.push(call);
    }
    if (first === undefined) {
      if (receiver !== undefined)
        lifted.set(call, {
          what: null,
          because,
          own,
          settled: settledOf(binding),
          whenRun: whenRunOf(binding),
          outsideAt: () => outsideAt.get(call) ?? [],
          receiver,
        });
      continue;
    }
    // (a load that is the whole argument, its key and default holding no reader of their own, reads by its own reader,
    // checked where it loads (ADR 0021 rules 6.2 and 6.5): it lifts as a fallback does, the add's own check proved at
    // publication (#6048))
    if ((walk.typedReader && !wholeLoad(argument, answers, index)) || walk.unnamed || notList)
      yield { ...at(call, first), because: () => `${because()} | held at its argument` };
    else
      lifted.set(call, {
        what: first,
        because,
        own,
        // (a part's destination passed the receiver gate written or settled over all calls)
        settled: projected ? () => true : settledOf(binding),
        whenRun: whenRunOf(binding),
        outsideAt: () => outsideAt.get(call) ?? [],
        receiver,
      });
  }
  for (; other < others.length; other += 1) {
    const one = others[other]!;
    yield { ...at(one, RECEIVER), because: () => otherClass(one) };
  }
}

/** Whether an add's argument is one load whose key and default hold no typed parse or load of their own. */
function wholeLoad(argument: Expression, answers: Answers, index: SliceIndex): boolean {
  const load = unwrap(argument);
  return (
    load.kind === "loadExpression" &&
    expressionParts(load).every((part) => !argumentWalk(part, answers, index).typedReader)
  );
}

/**
 * One walk of an add's argument over its operands as the screen and the index take them (`expressionParts`), each node
 * once: a reader, a fallback's or a `default:`'s value or a typed one, a load or `fromJson`, classed at its node; a check
 * the call's cannot make (`OWED`): a name in a literal `proved` does not take, a call but the slice's built-ins, methods
 * and `toJson`, an ask or an import; and a form whose operands it does not enumerate whole (`unnamed`).
 */
function argumentWalk(
  argument: Expression,
  answers: Answers,
  index: SliceIndex,
): { reader: boolean; typedReader: boolean; owed: boolean; unnamed: boolean } {
  let reader = false;
  let typedReader = false;
  let owed = false;
  let unnamed = false;
  const pending: [Expression, boolean][] = [[argument, false]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [expression, inside] = next;
    answers.messageWork(1);
    const typed =
      expression.kind === "loadExpression" ||
      (expression.kind === "callExpression" &&
        expression.callee.kind === "identifier" &&
        expression.callee.name === "fromJson");
    if (typed) typedReader = true;
    if (typed || index.fallbackOf(expression) !== undefined) reader = true;
    let below = inside;
    switch (expression.kind) {
      case "booleanLiteral":
      case "nullLiteral":
      case "numberLiteral":
      case "durationLiteral":
      case "regexLiteral":
      case "loadExpression":
      case "parenthesizedExpression":
      case "stringLiteral":
      case "propertyAccessExpression":
      case "indexExpression":
      case "unaryExpression":
      case "unitExpression":
      case "angleExpression":
      case "rangeExpression":
      case "typeTestExpression":
      case "binaryExpression":
        break;
      case "identifier":
        if (inside && !proved(answers, index, expression)) owed = true;
        break;
      case "listLiteral":
      case "setLiteral":
      case "dictLiteral":
      case "objectLiteral":
        below = true;
        break;
      case "callExpression": {
        // (a callee the screen takes: a function's name, which selects it, or a method's, whose receiver is an operand)
        if (
          expression.callee.kind !== "identifier" &&
          expression.callee.kind !== "propertyAccessExpression"
        )
          unnamed = true;
        const kind = sliceCall(expression);
        const author = expression.arguments.some((given) => index.calleeOf(given) !== undefined);
        if (author || (kind !== "builtin" && kind !== "method" && kind !== "toJson")) owed = true;
        break;
      }
      case "interactionExpression":
      case "importTextExpression":
        owed = true;
        break;
      default:
        unnamed = true;
    }
    const children = expressionParts(expression);
    for (let at = children.length - 1; at >= 0; at -= 1) {
      const child = children[at]!;
      // a callee's name selects the function; a method's receiver is a value
      if (expression.kind === "callExpression" && child === expression.callee) {
        if (child.kind === "propertyAccessExpression") pending.push([child.object, below]);
      } else pending.push([child, below]);
    }
  }
  return { reader, typedReader, owed, unnamed };
}

/**
 * Whether a name's value is proved at every level: each element step and, at an object level, each property it may
 * hold, each level holding items and none an unknown, outside data, or a value marked as come through a call or a
 * parameter without a written type (`settles`' marks). A level deeper than the slice follows proves nothing.
 */
function proved(answers: Answers, index: SliceIndex, name: Expression): boolean {
  const node = nodeOf(answers, index, name);
  const pending: (readonly string[])[] = [[]];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (path.length >= SLICE_DEPTH) return false;
    answers.messageWork(1);
    const value = answers.valueAt(node, path);
    if (value.items.length === 0 || !value.items.every(known)) return false;
    if (value.items.some((item) => COLLECTION_TAGS.has(item.tag)))
      pending.push(keptSteps(answers.work, path, ["element"]));
    for (const property of value.properties)
      pending.push(keptSteps(answers.work, path, [propertyStep(property)]));
  }
  return true;
}

const COLLECTION_TAGS: ReadonlySet<Item["tag"]> = new Set(["list", "set", "dict"]);

/** An item of a known kind, of no outside data and with none of `settles`' marks. */
function known(item: Item): boolean {
  return settles(item) && item.tag !== "unknown" && (item.reasons & REASON.external) === 0;
}

export function sameRegion(a: RegionRef, b: RegionRef): boolean {
  switch (a.kind) {
    case "start":
      return b.kind === "start";
    case "file":
      return b.kind === "file" && b.file === a.file;
    case "function":
      return b.kind === "function" && b.fn === a.fn;
    case "handler":
      return b.kind === "handler" && b.handler === a.handler;
  }
}

/**
 * Whether the analysis settles every level of a list's or set's element place: the element steps `levelWalk` takes, and at an
 * object level each property the place may hold, each level's contract holding only items `settles` admits. A level
 * deeper than the slice follows settles nothing.
 */
function elementSettled(answers: Answers, binding: PlaceId, reading: Reading = "strict"): boolean {
  return elementClass(answers, binding, reading) === SETTLED;
}

/**
 * How an element's items are read: `strict`, by `settles`; `called`, also those come through a call or a parameter
 * without a written type, each level one kind, `null` counted as one; `live`, by `liveUnsettled`, each add's own items
 * where the level holds outside data.
 */
type Reading = "strict" | "called" | "live";

/**
 * `elementSettled`'s answer in words, from the path `from` (the element, or a part's destination): settled, or the first
 * reason a level is not, for the count (`because`); `called` reads the answer over all calls (r4-495): an item come
 * through a call or a parameter without a written type counts as the kind it holds where each level holds one kind; the
 * body is walked once, so a parameter's own value holds a kind only where the analysis has one for it there.
 */
function elementClass(
  answers: Answers,
  binding: PlaceId,
  reading: Reading = "strict",
  written: (path: readonly string[]) => readonly Item[] = () => [],
  from: readonly string[] = ["element"],
): string {
  const called = reading === "called";
  const pending: (readonly string[])[] = [from];
  let reason = SETTLED;
  for (let start = pending.pop(); start !== undefined; start = pending.pop()) {
    if (start.length >= SLICE_DEPTH) return "element unsettled: deeper than the slice";
    try {
      levelWalk((path) => {
        answers.messageWork(1);
        const place = answers.place(binding, path);
        const unsettled =
          reading !== "live"
            ? place.contract.kinds.find((item) => !settles(item, called))
            : // (each add's items apart only where outside data is: elsewhere the merged ones decide alike)
              liveUnsettled(
                place.contract.kinds.some(outsideItem) ? written(path) : place.contract.kinds,
              );
        if (unsettled !== undefined && reason === SETTLED)
          reason = `element unsettled: ${
            unsettled.untypedParameter === true
              ? "an untyped parameter's"
              : unsettled.called === true
                ? "through a call"
                : unsettled.fromExternal === true
                  ? "a tested outside value"
                  : `an unknown (${unsettled.reasons})`
          }`;
        if (called && reason === SETTLED) {
          const kinds = new Set<string>();
          for (const item of place.contract.kinds)
            if (item.tag !== "empty" && item.tag !== "unknown") kinds.add(item.tag);
          // (V30 §12: integers beside numbers are numbers)
          if (kinds.has("number")) kinds.delete("integer");
          if (kinds.size > 1) reason = "element unsettled: several kinds over all calls";
        }
        const tags = place.contract.kinds.map((item) => item.tag);
        if (tags.includes("object"))
          for (const name of answers.placeProperties(binding, path))
            pending.push(keptSteps(answers.work, path, [propertyStep(name)]));
        return reason === SETTLED ? tags : [];
      }, start);
    } catch (error) {
      if (!(error instanceof SliceDepth)) throw error;
      return "element unsettled: deeper than the slice";
    }
    if (reason !== SETTLED) return reason;
  }
  return reason;
}

/**
 * An item the element decision admits, of three forms: `empty`; a kind; an unknown of outside data alone (`REASON`),
 * whose check the add publishes at the call. None marked as a type test of outside data proved it (#3844); without
 * `called`, none marked as come through a call or a parameter without a written type (#2686).
 */
function settles(item: Item, called = false): boolean {
  if (
    item.fromExternal === true ||
    (item.called === true && !called) ||
    (item.untypedParameter === true && !called)
  )
    return false;
  return item.tag !== "unknown" || item.reasons === REASON.external;
}

/**
 * Outside data at its level (V30 §12: it decides nothing): raw, or one a type test proved (#3844). An item merges the
 * values of one tag in a value, so one marked `fromExternal` may hold a source-fixed value of its kind too: read as
 * outside data, it is held, never decided by.
 */
export function outsideItem(item: Item): boolean {
  return (
    (item.tag === "unknown" && (item.reasons & REASON.external) !== 0) || item.fromExternal === true
  );
}

/**
 * A level's first item its runs' values do not settle (#3706 design round 2, clause 2), of each add's own items there
 * where outside data is: outside data where no other item fixes the level's kind or a call's non-null value may decide
 * it; an unknown of another origin than a call's parameter (`deferred`) or a property some item lacks (`missing`).
 */
function liveUnsettled(kinds: readonly Item[]): Item | undefined {
  const perCall = (item: Item): boolean =>
    item.tag !== "null" &&
    item.tag !== "empty" &&
    ((item.tag === "unknown" && (item.reasons & REASON.deferred) !== 0) ||
      item.untypedParameter === true ||
      item.called === true);
  let fixed = false;
  let decided = false;
  for (const item of kinds)
    if (!outsideItem(item))
      if (perCall(item)) decided = true;
      else if (item.tag !== "unknown" && item.tag !== "empty" && item.tag !== "null") fixed = true;
  return kinds.find((item) =>
    outsideItem(item)
      ? !fixed || decided
      : item.tag === "unknown" && (item.reasons & ~(REASON.deferred | REASON.missing)) !== 0,
  );
}
