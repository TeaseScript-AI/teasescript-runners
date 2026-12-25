import type { PlaceId, TypeTerm } from "../../graph.js";
import type { CorePass } from "../answers.js";
import { joinParts, joinSteps, keepText, keptSteps, type WorkLedger } from "../budget.js";
import type { Contract } from "../contract.js";
import { heldAsIs, type FlowSink } from "./contributions.js";
import { keyOf, writtenInsertion, type Definition, type DefinitionIndex } from "../definitions.js";
import { belowSelected, carriedKinds, completes, decides, withoutEmpty } from "../exact-path.js";
import { marked } from "../indexes/guards.js";
import { EMPTY, makeItem, mergeItems, REASON, spelledBy, STOPPED, type Item } from "../items.js";
import {
  declaredProperty,
  conversionCategory,
  measuresLength,
  dictList,
  interactionCategory,
  kindElement,
} from "../method-categories.js";
import { projectionKind, type ProjectionKind, type ValueConstraint } from "../program.js";
import type { ResolvedStep } from "../projection-steps.js";
import { inline, type Demand, type Work } from "../solver.js";
import {
  carried,
  emptyAt,
  heldReference,
  ONLY_NULL,
  OWN_SELECTION,
  ineligible,
  passedDefault,
  REFERENCE,
  typedDefault,
  unknownItem,
} from "./kinds.js";
import {
  canonicalRest,
  keyAtRef,
  keyIdAt,
  memberStepIn,
  memberStepOf,
  restPart,
  restRef,
  restSteps,
  stepsArray,
  stepsFrom,
  stepsJoin,
  stepsRest,
  stepsTo,
  type PathRef,
  type Rest,
  type Steps,
} from "./key-ids.js";
import { contractOfOp } from "./operations.js";
import { projected } from "./positions.js";
import { defaultOf, literalNull, parsesDefault, termAt, typeKinds, writtenOf } from "./terms.js";
import { writtenDefault } from "./written-default.js";
import { keyDeclaration, rejectedNullDefault } from "../storage/key-index.js";
import { Retained, retainedModule } from "../retained/retained.js";
import { appliedResult } from "../invocations/environments.js";

interface ValueKindMemos {
  readonly lands: Map<string, Landing | null>;
}

/** A written type a value lands in, and whether an `add` or `addAll` brings it there. */
export interface Landing {
  readonly term: TypeTerm;
  readonly added: boolean;
}

/** Only syntax enters a landing. The walk and the contracts share it for one definition index. */
const VALUE_KIND_MEMOS = retainedModule<DefinitionIndex, ValueKindMemos>(
  "value-kinds.VALUE_KIND_MEMOS",
  "weakMap",
);

function valueKindMemosOf(definitions: DefinitionIndex): ValueKindMemos {
  let memos = VALUE_KIND_MEMOS().get(definitions);
  if (memos === undefined)
    VALUE_KIND_MEMOS().set(definitions, (memos = { lands: Retained.map("value-kinds.lands") }));
  return memos;
}

// The kinds a value can have, by its kind and at a path, mirroring the value side's dispatch.

/** The kinds at a path of a value: a literal's field, a copied record's field. */
export function contractOfValueAt(
  contract: Contract,
  value: PlaceId,
  rest: Rest,
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  return through(contract, value, rest, 0, flow);
}

/**
 * A value's kinds along a path through a member a built-in value answers by itself, from the step `from` on, where
 * the path ends: at a literal or an operation (a projection passes its step to its owner, and a variable or a call its
 * key to `keyThrough`). A dict's `values` is a new list of its values and its `keys` one of text,
 * either may hold none (no count proof, no `null`); a temporal field or a calendar duration's part gives its declared
 * result (V30 §35); an object's own property of the name is read as any property, and a receiver that may be a
 * reference has the runtime's members.
 */
function through(
  contract: Contract,
  value: PlaceId,
  rest: Rest,
  from: number,
  flow: Flow = null,
): Work<readonly Item[]> {
  const { program } = contract.pass;
  // (a read, a projection or a call passes the path on whole, so its member steps are scanned where it ends: a chain of
  // k projections scans its path once, never once per link)
  if (
    program.occurrenceOf.has(value) ||
    program.projOf.has(value) ||
    program.speakerPlaces.has(value) ||
    contract.pass.invocations.site(value) !== undefined
  )
    return valueAt(contract, value, rest, flow);
  // (a span's member step from its path's steps, made once per path and kept, `memberStepIn`)
  const ref = restRef(contract, rest);
  const at =
    ref.kind === "span"
      ? spanMemberStep(contract, ref, from)
      : memberStepOf(contract, restSteps(rest), from);
  if (at < 0) return valueAt(contract, value, rest, flow);
  return memberAt(contract, value, restSteps(rest), at, from, flow);
}

/** `memberStepOf` for a span: its first member step from `from` on, from its path's kept steps (`memberStepIn`). */
function spanMemberStep(contract: Contract, ref: PathRef, from: number): number {
  const id = keyIdAt(0, ref.id());
  return memberStepIn(contract, id, from);
}

/**
 * `through` at the step `at`: the first of `rest` from `from` on that names a member a built-in value answers by itself
 * (a dict's `values` or `keys`, a temporal field, a calendar duration's part: `memberStep`).
 */
function* memberAt(
  contract: Contract,
  value: PlaceId,
  rest: Steps,
  at: number,
  from: number,
  given: Flow = null,
): Work<readonly Item[]> {
  const flow = runFlow(contract, given);
  // (the receiver read to decide its members, its unknowns included where the answer holds them as they are)
  const kinds = flow?.child() ?? null;
  const receiver = yield* through(contract, value, stepsRest(stepsTo(rest, at)), from, kinds);
  // (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44): a receiver that may be a
  // reference has the runtime's members, decided once for a whole value
  // #1668: a receiver decision
  const decided = at === 0 ? yield* contract.valueReceiver(value) : receiver;
  if (heldReference(decided) || decided.some((item) => REFERENCE.has(item.tag)))
    return yield* through(contract, value, stepsRest(rest), at + 1, flow);
  let unknowns = false;
  // each member read it makes takes the flow (`through`)
  const items = yield* members(
    contract,
    rest,
    at,
    receiver,
    (path, start, sink) => through(contract, value, stepsRest(path), start, sink),
    () => (unknowns = true),
    flow,
  );
  if (kinds !== null && unknowns) flow!.attach(kinds, "unknown");
  return items;
}

/**
 * The kinds along `path` whose step `at` is a member a built-in value answers by itself, given the receiver's kinds
 * before it, by `read` (a path through such steps from a step on): a dict's lists, a temporal field's or a calendar
 * duration's part's declared result, and an object's own property of the name read as any property.
 */
export function* members(
  contract: Contract,
  path: Steps,
  at: number,
  receiver: readonly Item[],
  read: (path: Steps, from: number, flow: FlowSink | null) => Work<readonly Item[]>,
  // (told where the answer holds a receiver's unknown as it is)
  onUnknown?: () => void,
  // (the flow each read takes, a dict's values staged, kept where their items survive its filter)
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  // (the steps after the member read by position; the path without it made only where a dict's values ask: a
  // record's joined, `stepsJoin`)
  const after = path.length - at - 1;
  const out: Item[] = [];
  let own = false;
  const step = path.at(at)!;
  for (const item of withoutEmpty(receiver)) {
    const declared = declaredProperty(item.tag, step);
    if (item.tag === "dict" && dictList(step) !== undefined) {
      if (after === 0) out.push(carried(makeItem("list", item.writer), [item]));
      else if (path.at(at + 1) === "element") {
        // the list's own selection takes its own emptiness (open); a deeper selection's marker is that selection's
        if (dictList(step) === "values") {
          const values = flow?.child() ?? null;
          const below = yield* read(
            stepsJoin(stepsTo(path, at), stepsFrom(path, at + 1)),
            at,
            values,
          );
          const kept = after === 1 ? withoutEmpty(below) : below;
          if (values !== null)
            flow!.attach(values, ...(after === 1 ? (["withoutEmpty"] as const) : []));
          out.push(...kept);
        } else if (after === 1)
          // a key is text, possible: no literal holds a derived list's element
          out.push(carried(makeItem("string", item.writer, { cert: "pos" }), [item]));
        if (after === 1) out.push(EMPTY);
      }
    } else if (declared !== undefined) {
      // a temporal field or a calendar duration's part: its declared result (V30 §35)
      if (after === 0) out.push(carried(makeItem(declared, item.writer), [item]));
    } else if (item.tag === "object") own = true;
    else if (heldAsIs(item)) {
      onUnknown?.();
      out.push(item);
    }
  }
  if (own) out.push(...(yield* read(path, at + 1, flow)));
  return mergeItems(out, contract.pass.program.scope);
}

/**
 * How a read of a value at a path is routed (`valueAt`), one classification shared with the presence query
 * (`objects.ts`), so the two never route a value differently: a speaker's handle, a binding's read, a projection,
 * a call's result, a literal, a choice, a fallback or `get` (its operands' answers composed), any other operation, or
 * none of them (opaque).
 */
export type ValueRoute =
  | "speaker"
  | "binding"
  | "projection"
  | "call"
  | "literal"
  | "choice"
  | "composite"
  | "operation"
  | "opaque";

/** `ValueRoute`'s classification of a value (`valueAt`'s order). */
export function valueRoute(program: CorePass["program"], value: PlaceId): ValueRoute {
  if (program.speakerPlaces.has(value)) return "speaker";
  if (program.occurrenceOf.has(value)) return "binding";
  if (program.projOf.has(value)) return "projection";
  if (program.callSites.has(value)) return "call";
  if (program.hasOf.has(value) || program.cellOwner.has(value)) return "literal";
  const operation = program.opOf.get(value);
  if (operation === undefined) return "opaque";
  if (
    operation.kind === "operation" &&
    operation.contract.family === "interaction" &&
    interactionCategory(operation.contract.name)?.kind === "options"
  )
    return "choice";
  return operation.kind === "fallback" || operation.kind === "get" ? "composite" : "operation";
}

/**
 * A test's proof at a path of a binding, where its written type there admits each kind as it is proved; else `null`,
 * the written contract: a kind the written type lacks is one no run reaches past its ingress check (V30 §13's
 * always-false test, #3844), and a kind wider than the written one would weaken it; a carried (`imported`) `integer`
 * never narrows a written `number` (V30 §13).
 */
function writtenAdmits(
  contract: Contract,
  binding: PlaceId,
  steps: Steps,
  proved: readonly Item[] | null,
  imported = false,
): readonly Item[] | null {
  const { program } = contract.pass;
  const written = proved === null ? null : writtenOf(program.place(binding).kind);
  const at = written === null ? null : termAt(written, steps);
  if (at === null) return proved;
  const kinds = typeKinds(at);
  if (kinds.includes("unknown")) return proved;
  for (const item of proved!) {
    program.work.charge("mergeItems");
    const admitted =
      item.tag === "empty" ||
      kinds.includes(item.tag) ||
      (item.tag === "integer" && kinds.includes("number") && !imported);
    if (!admitted) return null;
  }
  return proved;
}

/**
 * A test's proof of a read at its own path and `below` it where its written type admits it (#1668): a binding's own,
 * optional or not; a selection's own, or one carried along copies and cells completing `own`'s answer (#4006), only
 * where it `decides` (decision 54665); `null` where none does, the contract's route the conservative answer.
 */
function* selectedProof(
  contract: Contract,
  value: PlaceId,
  below: () => Steps,
  own: () => Work<readonly Item[]>,
): Work<readonly Item[] | null> {
  const { program, guards } = contract.pass;
  // (a selection's or a property's read is proved only by a type test: none in the program, none to walk to)
  if (program.projOf.has(value) && (guards.testless || !guards.narrowing.anyTypeTest()))
    return null;
  const path: string[] = [];
  let root = value;
  for (let projection = program.projOf.get(root); projection !== undefined;) {
    program.work.charge("invSteps");
    path.push(projection.step.key);
    root = projection.owner;
    projection = program.projOf.get(root);
  }
  const binding = program.occurrenceOf.get(root);
  if (binding === undefined) return null;
  const untested = guards.untested(binding);
  if (untested && (guards.testless || !guards.narrowing.anyTypeTest())) return null;
  // (the steps made only where a test may prove one: their key's text is charged as it is converted)
  const steps = below();
  const { values } = contract.pass;
  // #1668: a type test's proof, the value side's narrowed read: its includer records `opaque`
  const local = untested ? null : yield* values.provedItems(value, steps);
  if (local !== null && (path.length === 0 || decides(withoutEmpty(local), program.work)))
    return writtenAdmits(contract, binding, stepsJoin(path.reverse(), steps), local);
  if (local !== null) return null;
  if (guards.testless || !guards.narrowing.anyTypeTest()) return null;
  // #1668: the receiving place's own answer, read for its kinds alone: no value of it is returned (#4006)
  const answer = yield* own();
  // (only outside data's unknown leaves a kind for a carried proof to complete, and a proved answer of two kinds or more
  // one for the reads' null or negative tests along the copies to filter, r4-462: asked first, the answer its caller's)
  const unknown = answer.some((item) => item.tag === "unknown");
  const kinds = withoutEmpty(answer);
  if (!unknown && (kinds.length < 2 || kinds.some((item) => item.proved !== true))) return null;
  // #1668: a type test's proof carried along copies and cells (#4006): its includer records `opaque`
  const proved = yield* values.proofAlong(value, steps);
  if (proved === null) return null;
  if (!unknown)
    return narrows(kinds, proved, program.work)
      ? writtenAdmits(contract, binding, stepsJoin(path.reverse(), steps), proved)
      : null;
  if (!completes(answer, proved, program.work)) return null;
  const admitted = writtenAdmits(contract, binding, stepsJoin(path.reverse(), steps), proved, true);
  return admitted === null ? null : carriedKinds(admitted, program.work);
}

/** Whether a carried proof holds fewer of a proved answer's kinds and no other (a test along the copies filtered it). */
function narrows(kinds: readonly Item[], proved: readonly Item[], work: WorkLedger): boolean {
  work.charge("mergeItems", kinds.length + proved.length);
  const held = withoutEmpty(proved);
  return (
    held.length < kinds.length && held.every((item) => kinds.some((kind) => kind.tag === item.tag))
  );
}

function* valueAt(
  contract: Contract,
  value: PlaceId,
  rest: Rest,
  given: Flow = null,
): Work<readonly Item[]> {
  const flow = runFlow(contract, given);
  if (!contract.pass.solver.enterRead()) {
    flow?.opaque("stopped");
    return STOPPED;
  }
  try {
    const ref = restRef(contract, rest);
    if (ref.length === 0) return yield* contract.contractOfValue(value, flow);
    const { program, guards } = contract.pass;
    program.work.charge("invSteps");
    // (one classification with the presence query's, `valueRoute`)
    const route = valueRoute(program, value);
    if (route === "speaker") return [unknownItem(REASON.opaque)];
    if (route === "binding") {
      const binding = program.occurrenceOf.get(value)!;
      // #1668: a type test's proof, the value side's narrowed read: its includer records `opaque`
      const proved = yield* selectedProof(
        contract,
        value,
        () => ref.steps(),
        () =>
          // #1668: the receiving place's own answer, read for its kinds alone: no value of it is returned (#4006)
          contract.contractOf(keyAtRef(contract, binding, ref)),
      );
      if (proved !== null) {
        flow?.opaque("exact");
        return proved;
      }
      // (a binding read, the edge a copy of it makes, entered and marked as its value is)
      const read = flow?.child() ?? null;
      const items = contract.entered(
        value,
        yield* contract.contractOf(keyAtRef(contract, binding, ref), read),
      );
      // the mark travels with the value: none of a binding no test names
      const marks = !guards.untested(binding) && guards.guardedReadAt(value, ref.text(ref.length));
      if (read !== null) flow!.attach(read, "entered", ...(marks ? (["marked"] as const) : []));
      return marks ? marked(items) : items;
    }
    if (route === "projection") {
      const projection = program.projOf.get(value)!;
      const kind = projectionKind(projection.step);
      switch (kind) {
        // (an iteration's and a length's walk read arrays: a span's steps copied out, `stepsArray`)
        case "iteration":
          return yield* contractIteration(
            contract,
            projection.owner,
            stepsArray(ref.steps()),
            flow,
          );
        case "length":
          return yield* contractOwnersMember(
            contract,
            projection.owner,
            projection.step.stored,
            stepsArray(ref.steps()),
            flow,
          );
        case "selection":
        case "element":
        case "property":
          break;
        default:
          return kind satisfies never;
      }
      const selects = kind === "selection";
      if (kind === "property" || !asksItself(kind, ref.at(0)))
        return yield* chainAt(contract, value, ref, flow);
      const read = flow?.child() ?? null;
      // (the owner's answer one step down, read once: the place's own answer a carried proof completes and, where
      // none does, this read's; a read's chain asks each link once, #4006. Unattached where a proof answers)
      let owned: readonly Item[] | null = null;
      const ownerAt = function* (): Work<readonly Item[]> {
        owned ??= yield* contract.contractOfValueAt(
          projection.owner,
          ref.after([projection.step.key]),
          read,
        );
        return owned;
      };
      // #1668: a type test's proof, the value side's narrowed read: its includer records `opaque`
      const proved = yield* selectedProof(contract, value, () => ref.steps(), ownerAt);
      if (proved !== null) {
        flow?.opaque("exact");
        return proved;
      }
      // #1668: the owner's answer one step down, read with this read's flow (`ownerAt`)
      const elements = yield* ownerAt();
      if (!selects) {
        const indexed = yield* contract.pass.values.indexedCell(value, ref.steps(), elements);
        if (indexed !== null) return yield* contract.contractOfValueAt(indexed.value, rest, flow);
        if (read !== null) flow!.attach(read);
        return elements;
      }
      // #1668: the owner read whole for its selection alone, with no flow
      const owners = withoutEmpty(yield* contract.contractOfValue(projection.owner));
      if (read !== null && keepsElements(owners)) flow!.attach(read, "selected");
      return withOwnSelection(elements, owners, contract.pass);
    }
    if (route === "call")
      return yield* contract.contractOf(
        keyAtRef(contract, contract.pass.invocations.resultOf(value), ref),
        flow,
      );
    // a literal's contract at a path once per literal and path, whatever asks: a selection nested k deep reads each
    // level's literal once, adding its own items to the level inside's answer, never again per level above
    if (route === "literal") {
      const site = program.ownPlaces[value]?.site ?? null;
      const at = canonicalRest(contract, value, rest);
      const slot = joinParts("cl", value, restPart(at));
      flow?.include(slot, "literal");
      const demand: Demand = {
        key: slot,
        kind: "contract",
        file: site?.file ?? -1,
        offset: site?.start ?? -1,
        // #1668: the literal demand's run takes its own flow as it starts
        make: () => contract.contractOfLiteral(value, at),
      };
      return yield demand;
    }
    if (route === "opaque") return [unknownItem(REASON.opaque)];
    const operation = program.opOf.get(value)!;
    // a choice's, a fallback's or a `get`'s answer at a path once per value and path, whatever asks. A fallback's or a
    // `get`'s, as its root's: each composes its operands' answers at that path, so a chain of them read below its root
    // by k consumers (a fallback's check descending into a nullable collection's element) walks each link once, never
    // the chain before it again per reader of that path
    if (route === "choice" || route === "composite") {
      const site = program.ownPlaces[value]?.site ?? operation.site;
      const slot = joinParts("cop", value, restPart(rest));
      flow?.include(slot, "operation");
      const demand: Demand = {
        key: slot,
        kind: "contract",
        file: site.file,
        offset: site.start,
        // (an operation's walk reads arrays: a span's steps copied out, `stepsArray`)
        // #1668: the demand's own run: its frame's flow, taken as it starts
        make: () => contractOfOp(contract, operation, stepsArray(ref.steps())),
      };
      return contract.entered(value, yield demand);
    }
    // any other operation's on its frame's own stack, not the native one, its read chain new (`inline`): a chain of
    // operands (`o + o + …`, `a otherwise b otherwise …`) costs no native call per level
    return contract.entered(
      value,
      yield* inline(contractOfOp(contract, operation, stepsArray(ref.steps()), flow)),
    );
  } finally {
    contract.pass.solver.leaveRead();
  }
}

/**
 * Whether a projection's read at a path from the step `first` on asks more than its owner one step down: a type test's
 * proof (`selectedProof`), then an indexed cell (`Values.indexedCell`). A property's proof is its owner's, asked there,
 * and a rest below an element names no path a test proves (`ProofTransport.carry`) and no cell (#4006).
 */
function asksItself(kind: ProjectionKind, first: string): boolean {
  return kind !== "property" && first !== "element";
}

/**
 * A projection's kinds at a path where its read is its owner's one step down (not `asksItself`), as `valueAt` nests such
 * reads link by link: the links walked once while each owner reads so too, the last owner read once at the whole path,
 * then each selection's owner's own selection beside it, innermost first. Each owner passed is a read level, charged and
 * held as its own `valueAt` would.
 */
function* chainAt(
  contract: Contract,
  value: PlaceId,
  ref: PathRef,
  flow: FlowSink | null,
): Work<readonly Item[]> {
  const { program, solver } = contract.pass;
  const links: {
    readonly owner: PlaceId;
    readonly selects: boolean;
    readonly read: FlowSink | null;
  }[] = [];
  const keys: string[] = [];
  let entered = 0;
  try {
    let items: readonly Item[] | null = null;
    for (let place = value; ;) {
      const { owner, step } = program.projOf.get(place)!;
      const read = flow?.child() ?? null;
      links.push({ owner, selects: projectionKind(step) === "selection", read });
      keys.push(step.key);
      const below = valueRoute(program, owner) === "projection" ? program.projOf.get(owner)! : null;
      if (below === null) break;
      const kind = projectionKind(below.step);
      if (kind !== "selection" && kind !== "element" && kind !== "property") break;
      if (asksItself(kind, step.key)) break;
      if (!solver.enterRead()) {
        read?.opaque("stopped");
        items = STOPPED;
        break;
      }
      entered += 1;
      program.work.charge("invSteps");
      place = owner;
    }
    if (items === null) {
      const last = links.at(-1)!;
      items = yield* contract.contractOfValueAt(last.owner, ref.after(keys.reverse()), last.read);
    }
    for (let index = links.length - 1; index >= 0; index -= 1) {
      if (index < entered) {
        solver.leaveRead();
        entered -= 1;
      }
      const { owner, selects, read } = links[index]!;
      const above = index === 0 ? flow : links[index - 1]!.read;
      if (!selects) {
        if (read !== null) above!.attach(read);
        continue;
      }
      // #1668: the owner read whole for its selection alone, with no flow
      const owners = withoutEmpty(yield* contract.contractOfValue(owner));
      if (read !== null && keepsElements(owners)) above!.attach(read, "selected");
      items = withOwnSelection(items, owners, contract.pass);
    }
    return items;
  } finally {
    for (; entered > 0; entered -= 1) solver.leaveRead();
  }
}

/** The kinds a value can have at any point, mirroring the value side's dispatch. */
export function* contractOfValue(
  contract: Contract,
  value: PlaceId,
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  if (!contract.pass.solver.enterRead()) {
    flow?.opaque("stopped");
    return STOPPED;
  }
  try {
    const { program, guards } = contract.pass;
    program.work.charge("invSteps");
    if (program.speakerPlaces.has(value)) return [unknownItem(REASON.opaque)];
    const binding = program.occurrenceOf.get(value);
    if (binding !== undefined) {
      // #1668: a type test's proof, the value side's narrowed read: its includer records `opaque`
      const proved = yield* selectedProof(
        contract,
        value,
        () => [],
        () =>
          // #1668: the receiving place's own answer, read for its kinds alone: no value of it is returned (#4006)
          contract.contractOf(keyOf(binding, [])),
      );
      if (proved !== null) {
        flow?.opaque("exact");
        return proved;
      }
      const read = flow?.child() ?? null;
      const items = contract.entered(value, yield* contract.contractOf(keyOf(binding, []), read));
      const marks = guards.guardedRead(value);
      if (read !== null) flow!.attach(read, "entered", ...(marks ? (["marked"] as const) : []));
      return marks ? marked(items) : items;
    }
    const projection = program.projOf.get(value);
    if (projection !== undefined) {
      // a property read, a loop's visit, a length
      const kind = projectionKind(projection.step);
      switch (kind) {
        case "iteration":
          return yield* contractIteration(contract, projection.owner, [], flow);
        case "length":
          return yield* contractOwnersMember(
            contract,
            projection.owner,
            projection.step.stored,
            [],
            flow,
          );
        case "selection":
        case "element":
        case "property":
          break;
        default:
          return kind satisfies never;
      }
      if (projection.step.op === "declared") {
        // a field or a part of V30 §35 from its owner's kinds, once per value, as a selection: a chain of k field
        // reads reads each link once
        const site = program.ownPlaces[value]?.site ?? null;
        const slot = joinParts("cdm", value);
        flow?.include(slot, "projection");
        const demand: Demand = {
          key: slot,
          kind: "contract",
          file: site?.file ?? -1,
          offset: site?.start ?? -1,
          // #1668: the demand's own run: its frame's flow, taken as it starts
          make: () =>
            contractOwnersMember(
              contract,
              projection.owner,
              projection.step.stored,
              [],
              contract.pass.solver.sink(),
            ),
        };
        return yield demand;
      }
      // #1668: a type test's proof, the value side's narrowed read: its includer records `opaque`
      const proved = yield* selectedProof(
        contract,
        value,
        () => [],
        () =>
          // #1668: the receiving place's own answer, read for its kinds alone: no value of it is returned (#4006)
          contract.contractOfValueAt(projection.owner, [projection.step.key]),
      );
      if (proved !== null) {
        flow?.opaque("exact");
        return proved;
      }
      if (kind !== "selection") {
        // a property or index read's contract once per occurrence, its owner's one step down,
        // whatever asks: a chain of k such reads of nested literals asks each link once, never once per read above
        // (and once per stop: `stop` forgets it)
        const demand = projected(contract, value, projection);
        flow?.include(demand.key, "projection");
        return yield demand;
      }
      // a selection's whole value reads its owner twice, at its step and whole, so once per value, whatever asks: a
      // chain of k `.first` reads each link once whole, never each link 2^k times
      const site = program.ownPlaces[value]?.site ?? null;
      const slot = joinParts("cpj", value);
      flow?.include(slot, "selection");
      const demand: Demand = {
        key: slot,
        kind: "contract",
        file: site?.file ?? -1,
        offset: site?.start ?? -1,
        // #1668: the demand's own run: its frame's flow, taken as it starts
        make: () => selection(contract, projection),
      };
      return yield demand;
    }
    if (contract.pass.invocations.site(value) !== undefined) {
      // #2768 step 3a: the call's value in its callee's environment, where one answers it
      const applied = yield* appliedResult(contract, value, flow);
      if (applied.length > 0) return applied;
      return yield* contract.contractOf(keyOf(contract.pass.invocations.resultOf(value), []), flow);
    }
    const operation = program.opOf.get(value);
    // once per operation, whatever asks
    if (operation !== undefined) {
      const site = program.ownPlaces[value]?.site ?? operation.site;
      const slot = joinParts("cop", value);
      flow?.include(slot, "operation");
      const demand: Demand = {
        key: slot,
        kind: "contract",
        file: site.file,
        offset: site.start,
        // #1668: the demand's own run: its frame's flow, taken as it starts
        make: () => contractOfOp(contract, operation, []),
      };
      return contract.entered(value, yield demand);
    }
    if (program.hasOf.has(value) || program.cellOwner.has(value))
      return yield* contract.contractOfLiteral(value, [], flow);
    if (program.isHost(value)) return [unknownItem(REASON.external)];
    return yield* contract.contractOf(keyOf(value, []), flow);
  } finally {
    contract.pass.solver.leaveRead();
  }
}

/** An element selection's kinds (`contractOfValue`): its owner's at the step, with the owner's own selection. */
function* selection(
  contract: Contract,
  projection: { readonly owner: PlaceId; readonly step: ResolvedStep },
): Work<readonly Item[]> {
  const flow = contract.pass.solver.sink();
  const read = flow?.child() ?? null;
  const elements = yield* contract.contractOfValueAt(projection.owner, [projection.step.key], read);
  // (the owner read whole for its selection alone: no flow)
  // #1668: the owner read for its selection
  const owners = withoutEmpty(yield* contract.contractOfValue(projection.owner));
  if (read !== null && keepsElements(owners)) flow!.attach(read, "selected");
  return withOwnSelection(elements, owners, contract.pass);
}

/** What a loop visits: a list's or a set's elements, a dict's keys, a range's whole numbers. */
function* contractIteration(
  contract: Contract,
  owner: PlaceId,
  rest: readonly string[],
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  const out: Item[] = [];
  // (the owner's kinds decide what a loop visits; its elements visited are included, and its unknowns, which
  // the answer holds as they are)
  const kinds = flow?.child() ?? null;
  let unknowns = false;
  for (const item of withoutEmpty(yield* contract.contractOfValue(owner, kinds))) {
    if (item.tag === "list" || item.tag === "set") {
      // (kept under its filter: the snapshot drops it where the filter removes its items whole)
      const element = flow?.child() ?? null;
      const selected = belowSelected(
        yield* contract.contractOfValueAt(owner, joinSteps(["element"], rest), element),
        rest,
      );
      if (element !== null)
        flow!.attach(element, ...(rest.length === 0 ? (["withoutEmpty"] as const) : []));
      out.push(...selected);
    } else if ((item.tag === "dict" || kindElement(item.tag) !== undefined) && rest.length === 0)
      out.push(
        carried(makeItem(item.tag === "dict" ? "string" : kindElement(item.tag)!, item.writer), [
          item,
        ]),
      );
    // (an unknown's element: a collection below it may hold none)
    else if (heldAsIs(item)) {
      unknowns = true;
      out.push(item, ...emptyAt(rest));
    }
  }
  if (kinds !== null && unknowns) flow!.attach(kinds, "unknown");
  return mergeItems(out, contract.pass.program.scope);
}

/**
 * A member its owner's kinds decide: a text's or a collection's length is a whole number, a field or a part of V30 §35
 * its declared result (`declaredProperty`); an object's own member is its property.
 */
function* contractOwnersMember(
  contract: Contract,
  owner: PlaceId,
  step: string,
  rest: readonly string[],
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  // first: a receiver that may be a reference has the runtime's members, its `length` among them
  // #1668: a receiver decision
  if (heldReference(yield* contract.valueReceiver(owner)))
    return yield* contract.contractOfValueAt(owner, joinSteps([step], rest), flow);
  const out: Item[] = [];
  // (the owner's kinds decide the member's kinds; an object's own member is included, and its unknowns, which
  // the answer holds as they are)
  const kinds = flow?.child() ?? null;
  let unknowns = false;
  for (const item of withoutEmpty(yield* contract.contractOfValue(owner, kinds))) {
    const result =
      item.tag === "string" || item.tag === "list" || item.tag === "set" || item.tag === "dict"
        ? measuresLength(step)
          ? ("integer" as const)
          : undefined
        : declaredProperty(item.tag, step);
    if (result !== undefined) {
      if (rest.length === 0) out.push(carried(makeItem(result, item.writer), [item]));
    } else if (item.tag === "object" || REFERENCE.has(item.tag))
      out.push(...(yield* contract.contractOfValueAt(owner, joinSteps([step], rest), flow)));
    else if (heldAsIs(item)) {
      unknowns = true;
      out.push(item);
    }
  }
  if (kinds !== null && unknowns) flow!.attach(kinds, "unknown");
  return mergeItems(out, contract.pass.program.scope);
}

/**
 * The written type a load's or a parse's value is read as: a load's, the declared type of the variable it starts or is
 * assigned to, or else the type another load of its key declares (ADR 0021 rule 6.2: an argument, a `return` or a
 * literal's element it lands in declares nothing) without top-level `null`, as a stored value is never `null` (V30 §25);
 * a parse's, the written type of the place its value lands in directly (V30 §12); `null` without one.
 */
export function typedCallWritten(contract: Contract, c: ValueConstraint): TypeTerm | null {
  return destination(contract.pass.definitions, c);
}

function destination(definitions: DefinitionIndex, c: ValueConstraint): TypeTerm | null {
  return c.kind === "load"
    ? (c.receiver ?? storedTerm(keyDeclaration(definitions.program, c)))
    : (landing(definitions, c.result, [])?.term ?? null);
}

/** A written destination precedes a default's own annotation. A computed key has no reader (V30 §§13, 25). */
export function writtenReader(definitions: DefinitionIndex, c: ValueConstraint): TypeTerm | null {
  if (c.kind === "load" && c.key === null) return null;
  const term = destination(definitions, c);
  if (term !== null) return term;
  const fallback = c.kind === "load" ? c.fallback : defaultOf(c);
  if (fallback == null) return null;
  const { program } = definitions;
  const variable = program.occurrenceOf.get(fallback);
  return variable === undefined ? null : writtenOf(program.place(variable).kind);
}

/**
 * #5087: the default of a value that is a typed parse or load its default alone types (a load of a literal key, no
 * written or declared type, `typedCallWritten`), whose reader gives each object what all its default's objects have;
 * `null` for one without a default; `undefined` for any other value.
 */
export function typedDefaultPlace(contract: Contract, value: PlaceId): PlaceId | null | undefined {
  const c = contract.pass.program.opOf.get(value);
  if (c === undefined) return undefined;
  const parses =
    c.kind === "operation" &&
    c.contract.family === "conversion" &&
    conversionCategory(c.contract.name)?.kind === "parses";
  if (!(parses || (c.kind === "load" && c.key !== null))) return undefined;
  if (typedCallWritten(contract, c) !== null) return undefined;
  return c.kind === "load" ? c.fallback : (defaultOf(c) ?? null);
}

/**
 * A declared type without its `null` members at the top level, a nested union's (`(T?)?`) included: the type of a stored
 * value. A collection's element keeps its own.
 */
function storedTerm(term: TypeTerm | null): TypeTerm | null {
  if (term === null || term.kind !== "union") return term;
  const members: TypeTerm[] = [];
  const pending: TypeTerm[] = [term];
  for (let at = pending.pop(); at !== undefined; at = pending.pop())
    if (at.kind === "union")
      for (let i = at.members.length - 1; i >= 0; i -= 1) pending.push(at.members[i]!);
    else if (!(at.kind === "atom" && at.name === "null")) members.push(at);
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

/**
 * A load's or `fromJson`'s expected type, possible: its written type (`typedCallWritten`); at a property its default
 * lacks, where its reader fills the default's and keeps the others (an untyped load, or below a written `object`), data
 * that may be absent; an untyped load's at one below a collection, its default's kinds, beside `missing` where the
 * reader does not supply it (`suppliesElements`); `null` without one.
 */
export function* expectedOf(
  contract: Contract,
  c: ValueConstraint,
  rest: readonly string[],
  flow: FlowSink | null = null,
): Work<readonly Item[] | null> {
  const written = typedCallWritten(contract, c);
  // (a default's kinds included where the answer holds them, staged where a branch may not)
  if (written === null && c.kind === "load" && c.fallback !== null && rest.length > 0) {
    const staged = flow?.child() ?? null;
    const named = yield* contract.defaultKinds(c.fallback, rest, staged);
    const kinds = withoutEmpty(named);
    // (a stored object keeps every property it holds, `matchesValueType`, one its default lacks too: stored data there,
    // which may be absent, ADR 0021 1.8, its own `missing` owing the check. `#`, the presence rule's property no
    // literal lists (`unlistedObject`), keeps the default's answer: the reader fills each property the default lists)
    if (
      rest.at(-1) !== "#" &&
      kinds.length > 0 &&
      kinds.every((item) => item.tag === "unknown" && item.reasons === REASON.missing)
    )
      return [unknownItem(REASON.external | REASON.missing), ...emptyAt(rest)];
    // (the root object, the objects nested in it and, for JSON's reader, every level take a missing property from the
    // default)
    if (rest.includes("element") && rest.at(-1) !== "element") {
      if (staged !== null) flow!.attach(staged);
      if (rest.at(-1) !== "#" && (yield* suppliesElements(contract, c.fallback, null, rest)))
        return named;
      return [...named, unknownItem(REASON.missing)];
    }
  }
  if (written === null) return null;
  const term = termAt(written, rest);
  const fallback = c.kind === "load" ? (c.fallback ?? undefined) : defaultOf(c);
  let taken = readerDefault(c, written, rest);
  if (
    taken === undefined &&
    c.kind === "load" &&
    fallback !== undefined &&
    belowObject(written, rest)
  ) {
    if (
      rest.at(-1) !== "element" &&
      rest.at(-1) !== "#" &&
      !(yield* suppliesElements(contract, fallback, written, rest))
    )
      return [unknownItem(REASON.external | REASON.missing), ...emptyAt(rest)];
    taken = fallback;
  }
  // long-comment -- when the reader's defaults make a property under a written `object` present, and when a missing one owes a check (V30 §13)
  // V30 §13 (JSON): below a written `object` the value keeps every key, and has each one its default names, of the
  // default's type, where its reader takes a missing or misfitting key from the default: JSON's at every level, a
  // stored value's in its root object and the objects nested in it, and in an element of a collection, outside a dict,
  // a key every object of the default has (`suppliesElements`). There the default answers, and at the element itself,
  // which the reader checks by the default's type. `#`, the presence rule's property no literal lists
  // (`unlistedObject`), keeps the default's answer too: the reader fills each property the default names, `null` ones
  // included, so only a property the default may lack owes a check, carried by its own answer: data that may be
  // absent, ADR 0021 1.8
  if (taken !== undefined) {
    const staged = flow?.child() ?? null;
    // (#6001: the written type's reader takes no passed-on `null` as eligible, design report 2 clause 2)
    const named = withoutEmpty(yield* contract.defaultKinds(taken, rest, staged)).map(ineligible);
    if (rest.at(-1) === "#") {
      if (staged !== null) flow!.attach(staged, "withoutEmpty");
      return named;
    }
    if (named.some((item) => item.tag === "unknown" && (item.reasons & REASON.missing) !== 0))
      return [unknownItem(REASON.external | REASON.missing), ...emptyAt(rest)];
    if (named.length > 0) {
      if (staged !== null) flow!.attach(staged, "withoutEmpty");
      return [...named, ...emptyAt(rest)];
    }
  }
  const nullDefault =
    // #1668: a predicate on the default
    rest.length === 0 && fallback !== undefined && (yield* contract.onlyNull(fallback)).length > 0;
  // (the written type's kinds carry its spelling)
  const kinds = term === null ? ["unknown" as const] : typeKinds(term);
  const spelled = spelledBy(kinds);
  return [
    ...kinds.map((tag) =>
      tag === "unknown"
        ? unknownItem(REASON.external)
        : makeItem(tag, null, { cert: "pos", ...spelled }),
    ),
    ...(nullDefault ? [makeItem("null", null, { cert: "pos" })] : []),
    ...emptyAt(rest),
  ];
}

/**
 * Whether a load's reader supplies the property `rest` ends in to every stored element that lacks it (V30 §25): every
 * object the default can give there is proved to have it (`presenceOf`), and neither the written type nor the default
 * admits a dict above it (#6033). The plan asks presence alike and applies the dict's exception to each arm of a type by
 * itself (`Contracts.#answerTask`): this answer may keep a warning its repair makes needless, but drops none that is due.
 */
function* suppliesElements(
  contract: Contract,
  fallback: PlaceId,
  written: TypeTerm | null,
  rest: readonly string[],
): Work<boolean> {
  const property = rest.at(-1)!;
  const above = rest.slice(0, -1);
  if ((yield* contract.presenceOf(fallback, above, property)) !== "present") return false;
  for (let length = 0; length < above.length; length += 1) {
    contract.work.charge("objectSteps");
    const level = above.slice(0, length);
    const declared = written === null ? null : termAt(written, level);
    if (declared !== null && typeKinds(declared).includes("dict")) return false;
    // #1668: a predicate on the default
    const kinds = yield* contract.defaultKinds(fallback, level);
    if (kinds.some((item) => item.tag === "dict")) return false;
  }
  return true;
}

/**
 * The default a typed read's reader takes `rest` from (`expectedOf`, V30 §13): where the written type has no term
 * there and a level above it admits any object, below no element of a stored value; `undefined` where it takes none.
 */
export function readerDefault(
  c: ValueConstraint,
  written: TypeTerm,
  rest: readonly string[],
): PlaceId | undefined {
  const fallback = c.kind === "load" ? (c.fallback ?? undefined) : defaultOf(c);
  return termAt(written, rest) === null &&
    fallback !== undefined &&
    (c.kind !== "load" || !rest.includes("element")) &&
    belowObject(written, rest)
    ? fallback
    : undefined;
}

/** Whether a level of `written` above `rest`'s end admits any object (`object`, `object?`), which keeps every key. */
function belowObject(written: TypeTerm, rest: readonly string[]): boolean {
  let at: TypeTerm | null = written;
  for (const step of rest) {
    if (typeKinds(at).includes("object")) return true;
    at = termAt(at, [step]);
    if (at === null) return false;
  }
  return false;
}

/**
 * The kinds a `load` or `fromJson` takes from its default at `rest` (`typedDefault`): the default's value at its call's
 * snapshot, so the call's contract and its answer agree; the default's settled type decides only a `null`'s
 * eligibility (`passedDefault`).
 */
export function* defaultKinds(
  contract: Contract,
  fallback: PlaceId,
  rest: readonly string[],
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  const site = contract.pass.program.ownPlaces[fallback]?.site ?? null;
  const slot = joinParts("dk", fallback, rest);
  flow?.include(slot, "default");
  const items = yield {
    key: slot,
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // #1668: the typed default's run: literal data passes the run's flow, a read the value side's (opaque)
    make: () => snapshotKinds(contract, fallback, rest),
    decision: typedDefault(
      contract.pass.program,
      rest,
      false,
      rejectedNullDefault(contract.pass.program, fallback),
      literalNull(contract.pass.program, fallback),
      parsesDefault(contract.pass.program, fallback),
    ),
  };
  // #1668: a predicate on the default's settled type: it decides a `null`'s eligibility, never the answer's items
  return yield* passedDefault(items, rest, (at) => contract.contractOfValueAt(fallback, at));
}

/**
 * `defaultKinds`' run: the default's written type where its syntax gives one (`writtenDefault`); else literal data by
 * its contract; a default that reads a variable or computes, read at its call's snapshot (`FlowGraph.snapshotOf`), its
 * marks, narrowing, copies and stops included, never the settled type of a place it reads, so the call's contract and
 * its answer agree.
 */
function* snapshotKinds(
  contract: Contract,
  fallback: PlaceId,
  rest: readonly string[],
): Work<readonly Item[]> {
  const { program, values, solver } = contract.pass;
  const written = writtenDefault(contract.pass, fallback, rest);
  if (written !== null) {
    // (an answer of syntax alone, its slot's edges unavailable as the value side's read leaves them)
    solver.sink()?.opaque("exact");
    return written;
  }
  const site = program.ownPlaces[fallback]?.site;
  const expression = site === undefined || site === null ? null : program.exprAt(site);
  if (expression !== null && !program.flow.snapshotNeedsValue(expression))
    return yield* through(contract, fallback, rest, 0, "run");
  const node = expression === null ? null : program.flow.snapshotOf(expression);
  // (the value side's walk records no contribution flow, so the slot's edges are unavailable, never empty, as
  // an exact gather's are)
  solver.sink()?.opaque("exact");
  // #1668: the value side's read at the snapshot, its slot opaque above
  return yield* values.valueItems(fallback, node, rest);
}

/**
 * A flow given to the value side's walk: a caller's, none, or the running demand's own (`"run"`), taken as the
 * walk's code starts, so a demand whose run is this walk (`defaultKinds`) makes it as it did, with nothing moved
 * before its run starts (its demand's units unchanged).
 */
type Flow = FlowSink | null | "run";

/** A walk's flow (`Flow`) once its code runs. */
function runFlow(contract: Contract, flow: Flow): FlowSink | null {
  return flow === "run" ? contract.pass.solver.sink() : flow;
}

/**
 * Whether a default holds only `null` (or nothing), by its contract (`ONLY_NULL`): one ingress `null` item where it
 * does, none where it does not.
 */
export function* onlyNull(contract: Contract, fallback: PlaceId): Work<readonly Item[]> {
  const site = contract.pass.program.ownPlaces[fallback]?.site ?? null;
  // #1668: the null-only predicate's demand: its answer is made anew (`ONLY_NULL.flow`)
  return yield {
    key: joinParts("dn", fallback),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // #1668: the null-only demand's run: its answer is made anew (`ONLY_NULL.flow`)
    make: () => contract.contractOfValue(fallback),
    decision: ONLY_NULL,
  };
}

/** V30 §18: where a value lands in a written type at a path, or `null`. Only syntactic ancestors (literals,
 * fallbacks and defaults) are followed, so the explicit stack cannot cycle or cut off a deep nest.
 * A stop leaves only finished answers in `lands`.
 */
export function landing(
  definitions: DefinitionIndex,
  value: PlaceId,
  path: readonly string[],
): Landing | null {
  const memos = valueKindMemosOf(definitions);
  const { program } = definitions;
  // (each path met is some element steps, then the asked path's other steps, `rest`: a climb from a cell to its
  // literal adds an element step in front, a climb to an operation none; a lookup is keyed by their count, so its key
  // does not grow with the depth it is met at)
  let leading = 0;
  while (path[leading] === "element") leading += 1;
  const rest = path.slice(leading);
  /** A lookup under way: its stores still to try, then the operation it is a fallback or default of. */
  interface Lookup {
    readonly key: string;
    readonly value: PlaceId;
    readonly elements: number;
    readonly stores: readonly Definition[];
    next: number;
    upward: boolean;
  }
  const lookups: Lookup[] = [];
  const open = new Set<string>();
  // (a lookup's answer where it is known; `undefined` where it is entered, to run before the one that asked)
  const enter = (at: PlaceId, elements: number): Landing | null | undefined => {
    const key = joinParts(at, elements, rest);
    if (memos.lands.has(key)) return memos.lands.get(key)!;
    if (open.has(key)) throw new Error(`A landing's lookup met itself at '${key}'.`);
    keepText(program.work, key.length);
    open.add(key);
    const stores = definitions.byValue.get(at) ?? [];
    lookups.push({ key, value: at, elements, stores, next: 0, upward: false });
    return undefined;
  };
  let answer = enter(value, leading);
  while (lookups.length > 0) {
    const lookup = lookups[lookups.length - 1]!;
    // (the answer of the lookup this one entered last, if any: a written type there is this one's too)
    let found = answer ?? null;
    answer = undefined;
    while (found === null && lookup.next < lookup.stores.length) {
      const d = lookup.stores[lookup.next]!;
      lookup.next += 1;
      program.work.charge("checks");
      const whole = d.kind === "whole";
      const written = whole ? writtenOf(program.place(d.place).kind) : writtenInsertion(program, d);
      if (written !== null) {
        const elements = Array<string>(lookup.elements).fill("element");
        const term = termAt(written, keptSteps(program.work, whole ? d.path : [], elements, rest));
        found = term === null ? null : { term, added: !whole };
      }
      const owner = program.cellOwner.get(d.place);
      if (found === null && owner?.kind === "cell") {
        found = enter(owner.owner, lookup.elements + 1) ?? null;
        if (lookups[lookups.length - 1] !== lookup) break;
      }
    }
    if (lookups[lookups.length - 1] !== lookup) continue;
    if (found === null && !lookup.upward) {
      lookup.upward = true;
      const operation = definitions.fallbackOf.get(lookup.value);
      if (operation !== undefined) {
        found = enter(operation, lookup.elements) ?? null;
        if (lookups[lookups.length - 1] !== lookup) continue;
      }
    }
    lookups.pop();
    open.delete(lookup.key);
    memos.lands.set(lookup.key, found);
    answer = found;
  }
  return answer ?? null;
}

/** Whether `withOwnSelection` keeps the elements: not where every owner is an object (only its own selection). */
function keepsElements(owners: readonly Item[]): boolean {
  return (
    !owners.some((item) => item.tag === "object") || !owners.every((item) => item.tag === "object")
  );
}

/**
 * The collector reads an object's own `first`, `last` or `random` as an element selection; the core makes it
 * opaque, beside the element where the owner may also be a collection.
 */
export function withOwnSelection(
  elements: readonly Item[],
  owners: readonly Item[],
  pass: CorePass,
): readonly Item[] {
  if (!owners.some((item) => item.tag === "object")) return elements;
  if (owners.every((item) => item.tag === "object")) return [OWN_SELECTION];
  return mergeItems([...elements, OWN_SELECTION], pass.program.scope);
}
