// A literal's cell: the type all its elements fit at one path (#2289, ADR 0021 1.3, V30 §12, §40).
import type { PlaceId, SourceSite, TypeTerm } from "../../../graph.js";
import type { Admission } from "../../admission.js";
import { typeTags } from "../../contract.js";
import { sortCost, type Key } from "../../definitions.js";
import { restRef, stepsAfter } from "../../contract/key-ids.js";
import type { FlowNode } from "../../flow-graph.js";
import { type ItemTag, REASON } from "../../items.js";
import { withoutEmpty } from "../../exact-path.js";
import type { Expansion, Inheriting, View } from "../model.js";
import type { DeciderAnswer } from "../scan.js";
import { cellSteps, expandRead, partOfRead, viaSignature, viewOfRead } from "../walk.js";
import { sourceOfRead } from "../structure.js";
import { isRead, type Reads } from "../../inherited/reads.js";
import {
  joinSteps,
  keep,
  keepText,
  keptParts,
  keptSteps,
  stepText,
  type WorkLedger,
} from "../../budget.js";
import { sharing } from "../../sharing.js";
import {
  decidedKinds,
  leafKinds,
  selection,
  type Evidence,
  type Selection,
} from "./decided-kinds.js";
import { storesAt } from "./stores.js";
import type { ReservedCell } from "./reserve.js";
import { internalStep } from "../../projection-steps.js";

interface CellMemos {
  /**
   * #2289: each literal reading's body (`bodyOfRead`), built when first asked, kept with the `stops` memo's lifetime.
   */
  readonly bodies: Map<string, Body>;
  /**
   * #2266: each evaluated cell answer's descriptors and the elements of them owing evidence (`Kept`), as long as the
   * answer is kept, so the evidence evaluation completes those alone (r4-485).
   */
  readonly kept: WeakMap<CellAnswer, Kept>;
}

/** A cell answer's descriptors in its elements' order, their scopes, the steps below them, and those owing evidence. */
interface Kept {
  readonly descriptors: readonly Descriptor[];
  readonly scopes: readonly BodyScope[];
  readonly below: readonly string[];
  /** Each owing descriptor's position, and whether it is a leaf read (`owes`). */
  readonly owed: readonly (readonly [number, Owing])[];
  readonly copies: ReadonlyMap<PlaceId, PlaceId> | undefined;
}

/** Each admission's cell memos, kept as long as the admission (a pass's). */
const CELL_MEMOS = new WeakMap<Admission, CellMemos>();

function cellMemosOf(admission: Admission): CellMemos {
  let known = CELL_MEMOS.get(admission);
  if (known === undefined)
    CELL_MEMOS.set(admission, (known = { bodies: new Map(), kept: new WeakMap() }));
  return known;
}

/**
 * An element of a cell at one path as the fitting reads it: its kinds there without `null` (none where it decides
 * nothing), whether it may be `null`, and whether it is declared (its written type, a copy of one, a typed host value,
 * an element of a written collection: its scan's `term`, unless `ownNull` proves that its read holds only `null` at its
 * own level) or inferred (its value's kinds, by family).
 */
export interface Descriptor {
  readonly value: PlaceId;
  readonly tags: readonly ItemTag[];
  readonly term: TypeTerm | null;
  readonly nullable: boolean;
  readonly site: SourceSite | null;
  readonly own: boolean;
  /** It decides nothing and may hold host data there (an external unknown): its value is checked where it leaves. */
  readonly host: boolean;
  /** A declared element whose non-null values the analysis holds here are all of one of its written kinds: that kind. */
  readonly narrowed?: ItemTag;
}

/**
 * A cell's answer at a path (`fitOf`'s rules): `fit`, the kinds every element fits (rule 1 or 2), strict where a
 * declared element has exactly them (rule 5), its term then the earliest such element's; `conflict`, none fits all
 * (rule 3), the earliest element's type counting, and each later element that does not fit it a misfit, by value
 * (`misfits`); `none`, no element decides; `stopped`, an element's value a stop left unknown, so the cell is undecided
 * (#2289).
 */
export type CellAnswer =
  | {
      readonly kind: "fit";
      readonly tags: readonly ItemTag[];
      readonly strict: boolean;
      /** The deciding element's written type (`strict` only), `null` added where a declared element's holds it. */
      readonly term: TypeTerm | null;
      readonly nullable: boolean;
      readonly site: SourceSite | null;
      readonly own: boolean;
      /** An element, or one nested in an element's literal, decides nothing and may hold host data (#2289). */
      readonly host: boolean;
      /** An element decides nothing there: the cell asked with the batch's evidence completes it (r4-485). */
      readonly undecided: boolean;
      /**
       * V30 §12 (#5758): where a copy of a written union that may hold more than one of its members here stands in the
       * cell, the kinds the other elements decide, `null` where none does or they conflict; absent where no such copy
       * stands or they give `tags`. Each such copy is checked against these (`literalCellRule`).
       */
      readonly decided?: readonly ItemTag[] | null;
      /** #4551: the cells here reserved before the pass (`reserveCells`), by their sites' keys. */
      readonly reserved?: ReadonlyMap<string, ReservedCell>;
    }
  | {
      readonly kind: "conflict";
      readonly earliest: Descriptor;
      /** The later elements that do not fit the earliest's type (`misfits`), with the copies of earlier elements its body leaves out. */
      readonly misfits: ReadonlyMap<PlaceId, Descriptor>;
      readonly nullable: boolean;
      readonly host: boolean;
      readonly undecided: boolean;
      /** Asked with the evidence (r4-485): each misfit's site the expression in it that supplied its kinds. */
      readonly evidenced?: true;
    }
  | {
      readonly kind: "none";
      readonly nullable: boolean;
      readonly host: boolean;
      /** #4551: as `fit`'s; a literal inside a reserved one decides nothing of its own where it holds only the host. */
      readonly reserved?: ReadonlyMap<string, ReservedCell>;
    }
  | { readonly kind: "stopped" };

/** Where a strict cell was asked: its literal's body, the steps below the literal, and the decision it is taken into. */
export interface CellSource {
  readonly body: Body;
  readonly rel: readonly string[];
  readonly into: Key | null;
}

/**
 * #2289: an element of a literal's body at a cell: its value, its position in the literal's source, the step it
 * stands at (`null` in a projection's body, where the cells stand at the literal's own path), the strip its reading
 * keeps, its recipe, and its view (`viewOfRead`), made when the body's index is first asked.
 */
export interface BodyScope {
  readonly position: number;
  readonly value: PlaceId;
  readonly node: FlowNode;
  readonly step: string | null;
  readonly strip: readonly string[];
  readonly expansion: Expansion;
  view: View | null;
}

/**
 * #2289: a literal's body for one reading of it (`strip` empty: whole; else through a projection, its cells the
 * strip's first step's), shared by every view that links it and by the comparisons: its elements by cell step, each
 * read as its own walk reads it (its recipe, its own context), a nested literal in one a link of that element's view,
 * never walked or copied again here. `index`: per local path, the elements with a stop or link there, made when first
 * asked. Once per literal, node and strip in the pass.
 */
export interface Body {
  readonly value: PlaceId;
  readonly node: FlowNode;
  readonly strip: readonly string[];
  readonly scopes: ReadonlyMap<string | null, readonly BodyScope[]>;
  /** Per cell step, each element left out as a copy of an earlier one, by the first it copies (both by value). */
  readonly copies: ReadonlyMap<string | null, ReadonlyMap<PlaceId, PlaceId>>;
  index: {
    readonly reach: Map<string, BodyScope[]>;
    readonly exact: Map<string, BodyScope[]>;
  } | null;
}

/**
 * A literal's body for a reading (`Body`), once: its cell steps' elements, of the elements reading one source identity
 * at one snapshot the first (#2289, with sharing on).
 */
export function* bodyOfRead(
  admission: Admission,
  value: PlaceId,
  node: FlowNode,
  strip: readonly string[],
): Reads<Body> {
  const name = `${value}\u0001${node.id}\u0001${strip.join("\u0001")}`;
  const known = cellMemosOf(admission).bodies.get(name);
  if (known !== undefined) return known;
  // (shared by every later reader: counted as `viewOfRead` counts a view, #2289)
  return yield* admission.pass.program.work.sharedStructure(
    buildBody(admission, name, value, node, strip),
  );
}

function* buildBody(
  admission: Admission,
  name: string,
  value: PlaceId,
  node: FlowNode,
  strip: readonly string[],
): Reads<Body> {
  const { program, contract } = admission.pass;
  const task = yield* expandRead(admission, value, node, strip);
  program.work.charge("checks", task.parts.length);
  const cellular = cellSteps(task);
  const scopes = new Map<string | null, BodyScope[]>();
  const copies = new Map<string | null, Map<PlaceId, PlaceId>>();
  const firsts = new Map<string, PlaceId>();
  // (a literal's parts stand in its source order, `cells`: positions ascending)
  for (const part of task.parts) {
    if (!cellular.has(part.step)) continue;
    const snapshot = sharing()
      ? program.work.outside(() => contract.readSnapshot(part.value))
      : null;
    if (snapshot !== null) {
      const same = `${String(part.step)}\u0001${program.work.outside(() => contract.identityOf(part.value).id)}\u0001${snapshot}`;
      const first = firsts.get(same);
      if (first !== undefined) {
        let left = copies.get(part.step);
        if (left === undefined) copies.set(part.step, (left = new Map()));
        left.set(part.value, first);
        continue;
      }
      firsts.set(same, part.value);
    }
    const scope: BodyScope = {
      position: part.position,
      value: part.value,
      node: part.node,
      step: part.step,
      strip: part.strip,
      expansion: yield* partOfRead(admission, part),
      view: null,
    };
    keep(admission.work, 1);
    const list = scopes.get(part.step);
    if (list === undefined) scopes.set(part.step, [scope]);
    else list.push(scope);
  }
  const body: Body = { value, node, strip, scopes, copies, index: null };
  cellMemosOf(admission).bodies.set(name, body);
  return body;
}

/** A body's index (`Body.index`), once: each element's view, its maps' paths as the body's own (below its step). */
function* indexOf(admission: Admission, body: Body): Reads<NonNullable<Body["index"]>> {
  if (body.index !== null) return body.index;
  // (shared as a view is, #2289)
  return yield* admission.pass.program.work.sharedStructure(buildIndex(admission, body));
}

function* buildIndex(admission: Admission, body: Body): Reads<NonNullable<Body["index"]>> {
  const { contract } = admission.pass;
  const { work } = admission.pass.program;
  const seen = new Set<string>();
  const reach = new Map<string, BodyScope[]>();
  const exact = new Map<string, BodyScope[]>();
  const add = (map: Map<string, BodyScope[]>, text: string, scope: BodyScope): void => {
    const list = map.get(text);
    if (list === undefined) map.set(text, [scope]);
    else if (list.at(-1) !== scope) list.push(scope);
  };
  for (const [step, list] of body.scopes)
    for (const scope of list) {
      const view = (scope.view ??= yield* viewOfRead(admission, scope.expansion));
      const mount = (text: string): string => {
        admission.pass.program.work.charge("checks");
        if (step === null) return text;
        keepText(admission.work, step.length + 1 + text.length);
        return text === "" ? step : stepText(step, text);
      };
      for (const map of [view.written, view.links])
        for (const text of map.keys()) add(reach, mount(text), scope);
      // (one stop per source identity across the body's elements: a value stop reading a source identity at a snapshot,
      // through the same operations, that an earlier element's view holds at the same path stands for nothing new,
      // #2289)
      for (const [text, stops] of view.values) {
        const at = mount(text);
        let fresh = !sharing() || at === "";
        for (const stop of stops) {
          if (fresh) break;
          if (
            (yield* work.outsideSteps(sourceOfRead(admission, stop.value))) === null ||
            work.outside(() => contract.ingressOf(stop.value)) !== null
          ) {
            fresh = true;
            break;
          }
          const identity = keptParts(
            admission.work,
            at,
            stop.strip,
            viaSignature(admission, stop.via),
            stop.deep,
            stop.single,
            work.outside(() => contract.identityOf(stop.value).id),
            work.outside(() => contract.readSnapshot(stop.value)) ?? "",
          );
          if (!seen.has(identity)) {
            seen.add(identity);
            fresh = true;
          }
        }
        if (fresh) add(reach, at, scope);
      }
      for (const text of view.literals.keys()) add(exact, mount(text), scope);
    }
  body.index = { reach, exact };
  return body.index;
}

/**
 * #2289: a literal's cell in its body at the steps below the literal (`rel`; whole, the cell's step first): `fitOf`
 * over the elements with a stop or link on the path, each element's descriptor its own view's scan (`scanView`) at the
 * rest below it, so a nested literal in it answers by its own body's cell. Answers are shared only as `memoCell` admits.
 */
export function* cellOfBody(
  admission: Admission,
  body: Body,
  rel: readonly string[],
  into: Key | null,
  batch: CellBatch | null = null,
): Inheriting<CellAnswer> {
  // (the evidence only outside the solver's runs and admission's decisions, which read their own proof inputs, #1072)
  const { solver } = admission.pass;
  const asked =
    batch?.evidence === true && (solver.running || admission.deciding > 0) ? null : batch;
  const named = cellKey(admission, body, rel, into);
  // (the evidence evaluation completes the plain cell's owing descriptors alone, asked in its plain evaluation first)
  if (asked?.evidence === true && asked.plain !== null) {
    const { plain: first } = asked;
    const plain = yield* memoCell(
      admission,
      named,
      () => evaluateBody(admission, body, rel, into, first),
      first,
    );
    const kept = cellMemosOf(admission).kept.get(plain);
    if (kept !== undefined)
      return yield* memoCell(
        admission,
        `${named}\u0003`,
        () => completed(admission, plain, kept, asked),
        asked,
      );
  }
  return yield* memoCell(
    admission,
    `${named}${asked?.evidence === true ? "\u0003" : ""}`,
    () => evaluateBody(admission, body, rel, into, asked),
    asked,
  );
}

/** A cell's memo key: its literal, node and reading, the steps below the literal, and the decision; charged. */
function cellKey(
  admission: Admission,
  body: Body,
  rel: readonly string[],
  into: Key | null,
): string {
  admission.pass.program.work.charge("checks", 1 + body.strip.length + rel.length);
  return `${body.value}\u0001${body.node.id}\u0001${into === null ? "" : String(into)}\u0001${body.strip.join("\u0001")}\u0002${rel.join("\u0001")}`;
}

/**
 * #2289: one comparison evaluation, lexical to one invocation of `literalElements` and passed down explicitly:
 * each completed cell answer it computed, by its normalised key (`cellKey`, `into` null), so a nest's inner cell is an
 * intermediate result of the enclosing comparison, never a result kept for another query. Never on `Admission`, in a
 * memoised closure or in a proof demand: a solver run entered from it (`drive` resolving a key) evaluates without it and
 * records its own reads. A forget empties it; a stopped answer empties it and ends its use, so no answer made before a
 * stop or a forget is consumed after it. Premise: an outside resolution returns finished inputs.
 */
export interface CellBatch {
  forgets: number;
  stopped: boolean;
  readonly slots: Map<string, CellAnswer>;
  /**
   * After admission settled (r4-485): each descriptor of no definite kind completed by its evidence (`decidedKinds`) at
   * its value's path before the fitting, its answers kept apart from the cell's own.
   */
  readonly evidence: boolean;
  /** An evidence evaluation's plain one, whose answers it completes. */
  readonly plain: CellBatch | null;
  /**
   * Its walks' selection facts, shared across its paths: emptied at their next lookup after a forget (`reachedArms`),
   * and with its slots at a stop.
   */
  readonly selection: Selection;
}

/**
 * A comparison evaluation, empty, at the solver's current forgets; an evidence one (`plain` given) only after admission
 * settled.
 */
export function cellBatch(admission: Admission, plain: CellBatch | null = null): CellBatch {
  return {
    forgets: admission.pass.solver.forgets,
    stopped: false,
    slots: new Map(),
    evidence: plain !== null,
    plain,
    selection: selection(admission),
  };
}

/**
 * The batch's selection facts where its walks may share them: outside solver runs and decisions, before a stop; else a
 * walk's own.
 */
export function selectionOf(admission: Admission, batch: CellBatch): Selection {
  const { solver } = admission.pass;
  return batch.stopped || solver.running || admission.deciding > 0
    ? selection(admission)
    : batch.selection;
}

/** The batch's slot for a key, where it may be consumed: outside solver runs and decisions, at its own forgets. */
function batchSlot(
  admission: Admission,
  batch: CellBatch | null,
  key: string,
): CellAnswer | undefined {
  const { solver } = admission.pass;
  if (batch === null || batch.stopped || solver.running || admission.deciding > 0) return undefined;
  if (batch.forgets !== solver.forgets) {
    batch.slots.clear();
    batch.forgets = solver.forgets;
  }
  return batch.slots.get(key);
}

/**
 * A memoized cell answer, else the evaluation's: entered only where the evaluation ran outside a solver run, waited on
 * no key, did not stop and saw no forget, so a proof run evaluates afresh and records each read.
 */
function* memoCell(
  admission: Admission,
  key: string,
  evaluate: () => Inheriting<CellAnswer>,
  batch: CellBatch | null,
): Inheriting<CellAnswer> {
  const { solver } = admission.pass;
  if (solver.running) return yield* evaluate();
  const slot = batchSlot(admission, batch, key);
  if (slot !== undefined) return slot;
  const forgets = solver.forgets;
  if (admission.cellMemo === null || admission.cellMemo.forgets !== forgets)
    admission.cellMemo = { forgets, answers: new Map() };
  const memo = admission.cellMemo;
  const known = memo.answers.get(key);
  if (known !== undefined) return known;
  const steps = evaluate();
  let waited = false;
  let step = steps.next();
  while (step.done !== true) {
    if (!isRead(step.value)) waited = true;
    step = steps.next(yield step.value);
  }
  const answer = step.value;
  if (batch !== null && answer.kind === "stopped") {
    batch.stopped = true;
    batch.slots.clear();
    batch.selection.wholes.clear();
    batch.selection.arms.clear();
  } else if (
    batch !== null &&
    !batch.stopped &&
    batch.forgets === forgets &&
    solver.forgets === forgets &&
    !solver.running &&
    admission.deciding === 0
  )
    batch.slots.set(key, answer);
  if (!waited && answer.kind !== "stopped" && solver.forgets === forgets && !solver.running)
    memo.answers.set(key, answer);
  return answer;
}

/**
 * A body's cell at a path, its elements' descriptors fitted (`fitOf`). Admission's decisions ask it inside the
 * solver's runs, so it reads only through its yields (`runRead`, `scanView`), never `Admission.run` or another place's
 * decision directly (#1072).
 */
function* evaluateBody(
  admission: Admission,
  body: Body,
  rel: readonly string[],
  into: Key | null,
  batch: CellBatch | null,
): Inheriting<CellAnswer> {
  const { program, contract, values } = admission.pass;
  const whole = body.strip.length === 0;
  const none: CellAnswer = { kind: "none", nullable: false, host: false };
  if (whole && rel.length === 0) return none;
  const step = whole ? rel[0]! : null;
  // (a whole body's scopes are its cell steps: a step of one element is that element's own reading, a stop of the view
  // itself, and a step of none, as a list's own `#value`, has no element to describe)
  if (!body.scopes.has(step)) return none;
  const below = whole ? rel.slice(1) : rel;
  // (#2289: a pseudo-step, `#value` and `#text` (V30 §19) or any other `#` step, is keyed by no walk: each element
  // is read through its projection up to that step, as the carrier rules read it (`carriedByRead`, `termAt`), and
  // every element of the cell is described, so none is omitted there)
  const selection = below.findIndex((each) => each.startsWith("#"));
  program.work.charge("checks", below.length);
  if (selection >= 0)
    return withCopies(
      admission,
      yield* evaluateSelected(admission, body.scopes.get(step)!, below, selection, into, batch),
      body.copies.get(step),
    );
  const index = yield* indexOf(admission, body);
  const found = new Set<BodyScope>();
  // (`buildIndex` appends to each list in the body's order, so one list's scopes need no sort; a merge of two or more
  // does, and is charged where it sorts: otherwise the choice lists' sort per evaluation grows as m·log m, #2289)
  let lists = 0;
  const take = (list: readonly BodyScope[] | undefined): void => {
    if (list === undefined) return;
    lists += 1;
    for (const scope of list) if (scope.step === step) found.add(scope);
  };
  let text = "";
  for (let length = whole ? 1 : 0; length <= rel.length; length += 1) {
    program.work.charge("checks");
    if (length > 0) text = length === 1 ? rel[0]! : stepText(text, rel[length - 1]!);
    take(index.reach.get(text));
    if (length === rel.length) take(index.exact.get(text));
  }
  const scopes = [...found];
  if (lists > 1) {
    scopes.sort((a, b) => a.position - b.position);
    program.work.charge("checks", sortCost(scopes.length));
  }
  const at = restRef(contract, below);
  const descriptors: Descriptor[] = [];
  for (const scope of scopes) {
    program.work.charge("checks");
    const view = scope.view!;
    const answer = yield* admission.scanView(
      view,
      at,
      below,
      into,
      () => viewDepths(admission, view),
      0,
      batch,
    );
    if (answer?.stopped === true) return { kind: "stopped" };
    const raw = yield* admission.runRead(() =>
      values.valueItems(scope.value, scope.node, stepsAfter(scope.strip, below)),
    );
    const descriptor = describe(
      scope.value,
      answer,
      withoutEmpty(raw),
      answer?.term != null && (yield* ownNull(admission, scope, below, raw, answer)),
    );
    if (descriptor === null) return { kind: "stopped" };
    const complete = yield* evidenced(
      admission,
      batch,
      descriptor,
      scope.node,
      joinSteps(scope.strip, below),
    );
    if (complete === null) return { kind: "stopped" };
    descriptors.push(complete);
  }
  const copies = body.copies.get(step);
  return kept(admission, batch, withCopies(admission, fitOf(admission, descriptors), copies), {
    descriptors,
    scopes,
    below,
    copies,
  });
}

/** A conflict's misfits with the copies its body left out: each misfits as the first it copies does. */
function withCopies(
  admission: Admission,
  answer: CellAnswer,
  copies: ReadonlyMap<PlaceId, PlaceId> | undefined,
): CellAnswer {
  if (answer.kind !== "conflict" || copies === undefined || answer.misfits.size === 0)
    return answer;
  admission.pass.program.work.charge("checks", copies.size);
  const misfits = new Map(answer.misfits);
  for (const [copy, first] of copies) {
    const misfit = answer.misfits.get(first);
    if (misfit !== undefined) misfits.set(copy, misfit);
  }
  return { ...answer, misfits };
}

/**
 * #2289: a cell at a path with a pseudo-step (`below[selection]`): each element's descriptor its projected
 * reading's scan, its recipe the element's strip and the path to that step (`expandRead`, the carrier rules), at the
 * rest below. A written read there keeps its written contribution, `null` alone or not (no `ownNull`, r4-486).
 */
function* evaluateSelected(
  admission: Admission,
  scopes: readonly BodyScope[],
  below: readonly string[],
  selection: number,
  into: Key | null,
  batch: CellBatch | null,
): Inheriting<CellAnswer> {
  const { program, contract, values } = admission.pass;
  const rest = below.slice(selection + 1);
  const at = restRef(contract, rest);
  const descriptors: Descriptor[] = [];
  for (const scope of scopes) {
    program.work.charge("checks", 1 + selection);
    const projected = yield* expandRead(
      admission,
      scope.value,
      scope.node,
      keptSteps(admission.work, scope.strip, below.slice(0, selection + 1)),
    );
    const view = yield* viewOfRead(admission, projected);
    const answer = yield* admission.scanView(
      view,
      at,
      rest,
      into,
      () => viewDepths(admission, view),
      0,
      batch,
    );
    if (answer?.stopped === true) return { kind: "stopped" };
    const items = withoutEmpty(
      yield* admission.runRead(() =>
        values.valueItems(scope.value, scope.node, stepsAfter(scope.strip, below)),
      ),
    );
    const descriptor = describe(scope.value, answer, items, false);
    if (descriptor === null) return { kind: "stopped" };
    const complete = yield* evidenced(
      admission,
      batch,
      descriptor,
      scope.node,
      joinSteps(scope.strip, below),
    );
    if (complete === null) return { kind: "stopped" };
    descriptors.push(complete);
  }
  return kept(admission, batch, fitOf(admission, descriptors), {
    descriptors,
    scopes,
    below,
    copies: undefined,
  });
}

/** A plain evaluation's answer, its descriptors kept (`Kept`) with those owing evidence. */
function kept(
  admission: Admission,
  batch: CellBatch | null,
  answer: CellAnswer,
  parts: Omit<Kept, "owed">,
): CellAnswer {
  if (batch?.evidence === true) return answer;
  const owed: [number, Owing][] = [];
  for (const [at, descriptor] of parts.descriptors.entries()) {
    const owing = owes(admission, descriptor, parts.scopes[at]!.strip[0] ?? parts.below[0]);
    if (owing !== null) owed.push([at, owing]);
  }
  cellMemosOf(admission).kept.set(answer, { ...parts, owed });
  return answer;
}

/** How a descriptor owes evidence: a leaf read alone (`leafKinds`), or a walk of its arms and literals. */
type Owing = "leaf" | "walk";

/**
 * How a descriptor owes evidence (`Owing`), `null` where it does not: it decides nothing there and its value could
 * supply a kind, an `otherwise` or a literal with stores at the path's next step (a walk), or a read of outside data.
 */
function owes(
  admission: Admission,
  descriptor: Descriptor,
  step: string | undefined,
): Owing | null {
  if (descriptor.tags.length > 0) return null;
  if (admission.pass.program.opOf.get(descriptor.value)?.kind === "fallback") return "walk";
  // (a read of a variable ends the walk at its occurrence, its literal's stores are not its own: a leaf)
  if (
    step !== undefined &&
    admission.pass.program.occurrenceOf.get(descriptor.value) === undefined
  ) {
    admission.pass.program.work.charge("checks");
    if (storesAt(admission, descriptor.value, step).length > 0) return "walk";
  }
  return descriptor.host ? "leaf" : null;
}

/** The evidence evaluation's answer from a plain one: its owing descriptors completed, then the same fitting. */
function* completed(
  admission: Admission,
  plain: CellAnswer,
  kept: Kept,
  batch: CellBatch,
): Inheriting<CellAnswer> {
  if (kept.owed.length === 0) return plain;
  const descriptors = [...kept.descriptors];
  for (const [at, owing] of kept.owed) {
    const scope = kept.scopes[at]!;
    const path = joinSteps(scope.strip, kept.below);
    const complete =
      owing === "leaf"
        ? completedBy(
            descriptors[at]!,
            leafKinds(admission, descriptors[at]!.value, scope.node, path),
          )
        : yield* evidenced(admission, batch, descriptors[at]!, scope.node, path);
    if (complete === null) return { kind: "stopped" };
    descriptors[at] = complete;
  }
  return withCopies(admission, fitOf(admission, descriptors), kept.copies);
}

type Held = readonly { readonly tag: ItemTag; readonly reasons: number }[];

/**
 * Whether a written element's read holds only `null` at its own level: the deciding read's (`writtenAt`) where every
 * step to it is an object property's, whatever its name (a key path holds a built-in member's step only below a value,
 * never above a stored read), else the element's own
 * (docs/specifications/type-inference-accepted-record/admission.md#r4-486).
 */
function* ownNull(
  admission: Admission,
  scope: BodyScope,
  below: readonly string[],
  raw: Held,
  answer: DeciderAnswer,
): Inheriting<boolean> {
  const at = answer.writtenAt ?? 0;
  const level = at <= below.length && !below.slice(0, at).some(internalStep) ? at : 0;
  const items =
    level === below.length
      ? raw
      : yield* admission.runRead(() =>
          admission.pass.values.valueItems(
            scope.value,
            scope.node,
            stepsAfter(scope.strip, below.slice(0, level)),
          ),
        );
  return items.length > 0 && items.every((item) => item.tag === "null");
}

/**
 * An element's descriptor from its scan's answer and its items at the path: declared by its scan's written type unless
 * `ownNull` proved that its read holds only `null` at its own level (`nullOnly`); `null` where a stop left it undecided.
 */
function describe(
  value: PlaceId,
  answer: DeciderAnswer | null,
  items: Held,
  nullOnly: boolean,
): Descriptor | null {
  const nullable = items.some((item) => item.tag === "null");
  if (answer?.term != null && !nullOnly) {
    const written = typeTags(answer.term);
    const held = [...new Set(items.map((item) => item.tag).filter((tag) => tag !== "null"))];
    const narrowed =
      held.length === 1 && held[0] !== "unknown" && written.includes(held[0]!)
        ? held[0]
        : undefined;
    return {
      value,
      tags: written.filter((tag) => tag !== "null"),
      term: answer.term,
      nullable: nullable || written.includes("null"),
      site: answer.site,
      own: answer.own === true,
      host: answer.host === true,
      ...(narrowed === undefined ? {} : { narrowed }),
    };
  }
  const tags = answer?.tags ?? [];
  if (
    tags.length === 0 &&
    items.some((item) => item.tag === "unknown" && (item.reasons & REASON.budget) !== 0)
  )
    return null;
  // (an inferred element's kinds by family: a whole number beside a number in one value is a number)
  const kinds = tags.includes("number") ? tags.filter((tag) => tag !== "integer") : tags;
  const host =
    kinds.length === 0 &&
    items.some((item) => item.tag === "unknown" && (item.reasons & REASON.external) !== 0);
  return { value, tags: kinds, term: null, nullable, site: answer?.site ?? null, own: false, host };
}

/**
 * With the batch's evidence, a descriptor of no definite kind completed by `decidedKinds` at its value's `path`, a
 * reached literal's cell asked in the same batch, its site the expression that supplied its first kind (r4-485);
 * `null` where a stop left it undecided.
 */
function* evidenced(
  admission: Admission,
  batch: CellBatch | null,
  descriptor: Descriptor,
  node: FlowNode,
  path: readonly string[],
): Inheriting<Descriptor | null> {
  if (batch?.evidence !== true || owes(admission, descriptor, path[0]) === null) return descriptor;
  const found = yield* decidedKinds(
    admission,
    descriptor.value,
    node,
    path,
    (literal, at, rel) => nestedCell(admission, literal, at, rel, batch),
    selectionOf(admission, batch),
  );
  return completedBy(descriptor, found);
}

/** A descriptor completed by its evidence: its kinds, by family, and the site that supplied the first. */
function completedBy(descriptor: Descriptor, found: Evidence): Descriptor | null {
  if (found.kind === "stopped") return null;
  if (found.kind === "open" || found.tags.length === 0) return descriptor;
  return {
    ...descriptor,
    tags: found.tags.includes("number")
      ? found.tags.filter((tag) => tag !== "integer")
      : found.tags,
    nullable: descriptor.nullable || found.nullable,
    host: false,
    site: found.sites.values().next().value ?? descriptor.site,
  };
}

/** A reached literal's cell at a path in the batch: its body at its own node, read through its index once. */
export function* nestedCell(
  admission: Admission,
  literal: PlaceId,
  node: FlowNode,
  path: readonly string[],
  batch: CellBatch,
): Inheriting<CellAnswer> {
  const body = yield* bodyOfRead(admission, literal, node, []);
  return yield* cellOfBody(admission, body, path, null, batch);
}

/** The depth of a path text (`pathText`): its steps' count, none for the empty path. */
export function textDepth(text: string): number {
  if (text === "") return 0;
  let depth = 1;
  for (let at = text.indexOf("."); at >= 0; at = text.indexOf(".", at + 1)) depth += 1;
  return depth;
}

/** A view's deepest path per map, once (`scanView`'s loops). */
export function viewDepths(
  admission: Admission,
  view: View,
): { readonly written: number; readonly values: number; readonly literals: number } {
  if (view.depths !== null) return view.depths;
  const deepest = (map: ReadonlyMap<string, unknown>): number => {
    let depth = 0;
    for (const text of map.keys()) {
      admission.pass.program.work.charge("checks");
      depth = Math.max(depth, textDepth(text));
    }
    return depth;
  };
  view.depths = {
    written: deepest(view.written),
    values: deepest(view.values),
    literals: deepest(view.literals),
  };
  return view.depths;
}

/**
 * A literal's verdict asked by its value: its whole body's cell at `step` and the rest below it, in `batches`' plain
 * evaluation; where that cell saw an element deciding nothing, the same cell asked again in their evidence evaluation
 * (r4-485), none before admission settled. `literalElements` for a literal with a named element and the check builder
 * (`Answers.literalCell`, with fresh evaluations) read this one gated answer.
 */
export function* cellOfLiteral(
  admission: Admission,
  literal: PlaceId,
  node: FlowNode,
  step: string,
  rest: readonly string[],
  batches?: { readonly plain: CellBatch; readonly evidence: CellBatch | null },
): Inheriting<CellAnswer> {
  const body = yield* bodyOfRead(admission, literal, node, []);
  const rel = joinSteps([step], rest);
  const plain = batches?.plain ?? cellBatch(admission);
  const answer = yield* cellOfBody(admission, body, rel, null, plain);
  const evidence = batches === undefined ? cellBatch(admission, plain) : batches.evidence;
  if (
    evidence === null ||
    !(answer.kind === "none" || (answer.kind !== "stopped" && answer.undecided))
  )
    return answer;
  const verdict = yield* cellOfBody(admission, body, rel, null, evidence);
  return verdict.kind === "conflict" ? { ...verdict, evidenced: true } : verdict;
}

/** Whether a kind fits a set of kinds: one of them, a whole number where they hold a number, any where unknown. */
function fitsIn(tag: ItemTag, set: readonly ItemTag[]): boolean {
  return (
    tag === "unknown" ||
    set.includes(tag) ||
    set.includes("unknown") ||
    (tag === "integer" && set.includes("number"))
  );
}

/**
 * Rule 3: whether kinds do not fit the earliest element's type: a declared one's by its kinds (a whole number fits a
 * number, a fraction no whole number), an inferred one's by their family, as a later store widens it (ADR 0021 1.2).
 */
export function misfits(earliest: Descriptor, tags: readonly ItemTag[]): boolean {
  const declared = earliest.term !== null;
  return tags.some(
    (tag) =>
      tag !== "null" &&
      !fitsIn(tag, earliest.tags) &&
      (declared || !(tag === "number" && earliest.tags.includes("integer"))),
  );
}

/** Whether known kind sets fit one of them: none conflict among themselves (each pair compared once per candidate). */
function knownFit(work: WorkLedger, known: readonly (readonly ItemTag[])[]): boolean {
  return known.some((candidate) => {
    work.charge("checks", known.length);
    return known.every((set) => set.every((tag) => fitsIn(tag, candidate)));
  });
}

function sameKinds(a: readonly ItemTag[], b: readonly ItemTag[]): boolean {
  return a.length === b.length && a.every((tag) => b.includes(tag));
}

/** Rules 1 and 2 over distinct kind sets: the kinds every set fits, `null` where none does (rule 3). */
function fitKinds(
  work: WorkLedger,
  distinct: readonly (readonly ItemTag[])[],
): readonly ItemTag[] | null {
  if (distinct.every((set) => set.length === 1 && (set[0] === "integer" || set[0] === "number")))
    return distinct.some((set) => set[0] === "number") ? ["number"] : ["integer"];
  const open = distinct.filter((set) => set.includes("unknown"));
  const known = distinct.filter((set) => !set.includes("unknown"));
  let kinds: readonly ItemTag[] | null = null;
  // (an open element's kinds, every kind fitting them, come after the known ones, and only where the known ones fit
  // one of them: a known peer decides the cell whichever stands first, and known peers no known kinds fit conflict
  // whatever an open element beside them holds, docs/specifications/type-inference-accepted-record/admission.md#r4-480)
  for (const candidate of [
    ...known,
    ...(open.length > 0 && (known.length === 0 || knownFit(work, known)) ? open : []),
  ]) {
    work.charge("checks", distinct.length);
    if (distinct.every((set) => set.every((tag) => fitsIn(tag, candidate)))) {
      // (kinds a whole number and a number spell alike, `integer | number | string` beside `number | string`: the
      // narrowest, so the order does not choose the spelling)
      if (kinds === null || candidate.length < kinds.length) kinds = candidate;
      if (!(kinds.includes("integer") && kinds.includes("number"))) break;
    }
  }
  return kinds;
}

/** Distinct kind sets, each once whatever its order. */
function distinctSets(sets: readonly (readonly ItemTag[])[]): (readonly ItemTag[])[] {
  const found = new Map<string, readonly ItemTag[]>();
  for (const set of sets) {
    const name = [...set].sort().join(",");
    if (!found.has(name)) found.set(name, set);
  }
  return [...found.values()];
}

/**
 * V30 §12 (#5758): whether an element is a copy of a written union that may hold more than one of its members here,
 * a whole number and a number counting as one: such a copy decides nothing.
 */
function deferred(x: Descriptor): boolean {
  return (
    x.term !== null &&
    x.narrowed === undefined &&
    new Set(x.tags.map((tag) => (tag === "integer" ? "number" : tag))).size > 1
  );
}

/**
 * The kinds the elements but the deferred copies decide (`deferred`), a whole number widened to a number where such a
 * copy may hold one; `null` where nothing else decides or the rest conflict; `undefined` where no such copy stands or
 * they give `kinds`.
 */
function decidedWithoutCopies(
  work: WorkLedger,
  deciding: readonly Descriptor[],
  kinds: readonly ItemTag[],
): readonly ItemTag[] | null | undefined {
  const copies = deciding.filter(deferred);
  if (copies.length === 0) return undefined;
  if (copies.length === deciding.length) return null;
  const rest = deciding
    .filter((x) => !deferred(x))
    .map((x) => (x.narrowed === undefined ? x.tags : [x.narrowed]));
  const found = fitKinds(work, distinctSets(rest));
  if (found === null) return null;
  const widened =
    found.includes("integer") && copies.some((x) => x.tags.includes("number"))
      ? [...new Set(found.map((tag) => (tag === "integer" ? "number" : tag)))]
      : found;
  return sameKinds(widened, kinds) ? undefined : widened;
}

/**
 * The cell rule (#2289) over the descriptors of one cell at one path, order-free but for the conflict's earliest and
 * the sites: rule 1 (whole numbers and numbers alone are numbers where any is one), rule 2 (the kinds every element
 * fits), rule 3 (none), rule 4 (`null` makes optional), rule 5 (strict where a declared element has exactly the kinds).
 * Over the distinct kind sets, so its cost is theirs, not the elements' square.
 */
export function fitOf(admission: Admission, descriptors: readonly Descriptor[]): CellAnswer {
  return fitDescriptors(admission.pass.program.work, descriptors);
}

export function fitDescriptors(work: WorkLedger, descriptors: readonly Descriptor[]): CellAnswer {
  const nullable = descriptors.some((x) => x.nullable);
  const host = descriptors.some((x) => x.host);
  const deciding = descriptors.filter((x) => x.tags.length > 0);
  if (deciding.length === 0) return { kind: "none", nullable, host };
  const undecided = deciding.length < descriptors.length;
  work.charge("checks", deciding.length);
  const kinds = fitKinds(work, distinctSets(deciding.map((x) => x.tags)));
  if (kinds === null) {
    // (the earliest known element: an open one fits every kind, so it is never the conflict's)
    const first = deciding.findIndex((x) => !x.tags.includes("unknown"));
    const earliest = deciding[Math.max(first, 0)]!;
    const misfit = new Map<PlaceId, Descriptor>();
    for (const x of deciding.slice(Math.max(first, 0) + 1))
      if (misfits(earliest, x.tags)) misfit.set(x.value, x);
    return { kind: "conflict", earliest, misfits: misfit, nullable, host, undecided };
  }
  const decided = decidedWithoutCopies(work, deciding, kinds);
  const narrower = decided === undefined ? {} : { decided };
  const declared = deciding.find((x) => x.term !== null && sameKinds(x.tags, kinds));
  if (declared !== undefined) {
    // (rule 4: a declared element's `null` stays in the written type the place is published with)
    const declaredNull = deciding.some((x) => x.term !== null && typeTags(x.term).includes("null"));
    const withNull: TypeTerm =
      declaredNull && !typeTags(declared.term!).includes("null")
        ? { kind: "union", members: [declared.term!, NULL] }
        : declared.term!;
    return {
      kind: "fit",
      tags: kinds,
      strict: true,
      term: withNull,
      nullable,
      site: declared.site,
      own: declared.own,
      host,
      undecided,
      ...narrower,
    };
  }
  const site = deciding.find((x) => sameKinds(x.tags, kinds))?.site ?? deciding[0]!.site;
  return {
    kind: "fit",
    tags: kinds,
    strict: false,
    term: null,
    nullable,
    site,
    own: false,
    host,
    undecided,
    ...narrower,
  };
}

const NULL: TypeTerm = { kind: "atom", name: "null" };

/** A non-scalar kind: a term built of kinds alone cannot stand for it (`completeTerm` keeps the written part). */
const SHAPED: ReadonlySet<ItemTag> = new Set(["list", "set", "dict", "object", "unknown", "empty"]);

/**
 * #2289: a strict answer's complete term, built down its deciding term: each collection's element and each object's
 * property the cell's own answer one step below (a strict one's complete term, an inferred one's kinds, a conflict's
 * earliest element's type), the written part kept where none decides there; `null` where a stop left any of them
 * undecided, so a strict answer is never published with an old leaf below a stopped one.
 */
export function* completeTerm(
  admission: Admission,
  source: CellSource,
  term: TypeTerm,
): Inheriting<TypeTerm | null> {
  const frames: CompleteCall[] = [{ term, source, made: [], properties: [] }];
  let done: TypeTerm | undefined;
  for (;;) {
    const frame = frames[frames.length - 1]!;
    const { term: at, source: from, made, properties } = frame;
    if (done !== undefined) {
      if (at.kind === "object") {
        const property = at.properties![properties.length]!;
        properties.push(done === property.type ? property : { name: property.name, type: done });
      } else made.push(done);
    }
    done = undefined;
    let below: { readonly at: TypeTerm; readonly step: string } | null = null;
    let own: TypeTerm | undefined;
    switch (at.kind) {
      case "list":
      case "set":
      case "dict":
        if (made.length === 0) below = { at: at.element, step: "element" };
        else own = made[0] === at.element ? at : { ...at, element: made[0]! };
        break;
      case "object":
        if (at.properties === null) own = at;
        else if (properties.length < at.properties.length) {
          const property = at.properties[properties.length]!;
          below = { at: property.type, step: property.name };
        } else own = { kind: "object", properties };
        break;
      case "union":
        if (made.length < at.members.length) {
          frames.push({ term: at.members[made.length]!, source: from, made: [], properties: [] });
          continue;
        }
        own = { kind: "union", members: made };
        break;
      default:
        own = at;
    }
    if (below !== null) {
      admission.pass.program.work.charge("checks");
      const rel = [...from.rel, below.step];
      const answer = yield* cellOfBody(admission, from.body, rel, from.into);
      switch (answer.kind) {
        case "stopped":
          return null;
        case "none":
          done = below.at;
          break;
        case "fit":
          if (answer.strict)
            frames.push({ term: answer.term!, source: { ...from, rel }, made: [], properties: [] });
          else done = termOfTags(answer.tags, answer.nullable) ?? below.at;
          break;
        case "conflict":
          done = answer.earliest.term ?? termOfTags(answer.earliest.tags, false) ?? below.at;
      }
      continue;
    }
    frames.pop();
    if (frames.length === 0) return own!;
    done = own;
  }
}

interface CompleteCall {
  readonly term: TypeTerm;
  readonly source: CellSource;
  readonly made: TypeTerm[];
  readonly properties: { readonly name: string; readonly type: TypeTerm }[];
}

/** A term of scalar kinds, `null` added where `nullable`; `null` where a kind needs a shape. */
function termOfTags(tags: readonly ItemTag[], nullable: boolean): TypeTerm | null {
  if (tags.some((tag) => SHAPED.has(tag))) return null;
  const members: TypeTerm[] = [];
  for (const tag of tags)
    if (tag !== "unknown" && tag !== "empty") members.push({ kind: "atom", name: tag });
  if (nullable) members.push(NULL);
  return members.length === 1 ? members[0]! : { kind: "union", members };
}
