import type { PlaceId } from "../../graph.js";
import { joinParts, type WorkLedger } from "../budget.js";
import type { Contract } from "../contract.js";
import { keyOf } from "../definitions.js";
import type { AnalysisInput } from "../region/input.js";
import { marksNothing } from "./marks.js";
import type { WrapperHop } from "./model.js";
import { writtenOf } from "./terms.js";
import { wrapperFacts } from "./wrapper-facts.js";
import { Retained, retainedModule } from "../retained/retained.js";

interface LaneMemos {
  /** Per binding and step, its wrapper's step or `null` (`wrapperShape`), and those being found. */
  readonly hops: Map<string, WrapperHop | null>;
  readonly shaping: Set<string>;
  /** Per binding and first step, the lane its keys take this pass (`keyLane`). */
  readonly lanes: Map<PlaceId, Map<string, KeyLane>>;
  /** An environment's pass: its root's lanes, which it reads before choosing one of its own (#6170). */
  inherited: ReadonlyMap<PlaceId, ReadonlyMap<string, KeyLane>> | null;
}

/** Each contract's lane memos, kept as long as the contract (a pass's). */
const LANE_MEMOS = retainedModule<Contract, LaneMemos>("lanes.LANE_MEMOS", "weakMap");

function laneMemosOf(contract: Contract): LaneMemos {
  let memos = LANE_MEMOS().get(contract);
  if (memos === undefined)
    LANE_MEMOS().set(
      contract,
      (memos = {
        hops: Retained.map("lanes.hops"),
        shaping: Retained.set("lanes.shaping"),
        lanes: Retained.map("lanes.lanes"),
        inherited: null,
      }),
    );
  return memos;
}

// A binding's wrapper shape (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-196), the frozen
// structural part of `wrapperHop`, and the lane the keys of each `(binding, first step)` family take from it.

/** The representation a family's keys take in a pass: cursors (`key-ids.ts`) or their text. */
export type KeyLane = "cursor" | "text";

/** Who asked a wrapper shape: `wrapperHop`'s live answer, or a key's lane (`keyLane`). */
export type ShapeAsker = "hop" | "lane";

/**
 * A wrapper shape or a key lane asked, with what the question cost: its pass (in the order the recording first saw it),
 * binding and first step; for a shape its asker, answer (`stopped` where the ledger stopped it), whether its memo
 * answered, and the units it charged, as the demand's own work, a shared build's or work counted apart; for a lane its
 * lane, whether its family was frozen already or was being built, which leaves it text for the pass.
 */
export type KeyRecord =
  | {
      readonly kind: "shape";
      readonly pass: number;
      readonly binding: PlaceId;
      readonly step: string;
      readonly asker: ShapeAsker;
      readonly outcome: "wrapper" | "none" | "stopped";
      readonly hit: boolean;
      readonly own: number;
      readonly shared: number;
      readonly apart: number;
    }
  | {
      readonly kind: "lane";
      readonly pass: number;
      readonly binding: PlaceId;
      readonly step: string;
      readonly lane: KeyLane;
      readonly hit: boolean;
      readonly building: boolean;
      /** Text from the program's facts alone (`wrapperFacts`): no shape asked, nothing charged or frozen. */
      readonly facts: boolean;
    };

let recording: {
  readonly records: KeyRecord[];
  readonly passes: WeakMap<Contract, number>;
  next: number;
} | null = null;

/** Test and evidence only: `run`, with every wrapper shape and key lane asked inside it recorded (`KeyRecord`). */
export function withKeyRecords<T>(run: () => T): {
  readonly result: T;
  readonly records: readonly KeyRecord[];
} {
  if (recording !== null) throw new Error("Key records are already being recorded.");
  const records: KeyRecord[] = [];
  recording = { records, passes: Retained.weakMap("lanes.recording.passes"), next: 0 };
  try {
    return { result: run(), records };
  } finally {
    recording = null;
  }
}

let textKeys = false;

/**
 * Test and evidence only: `run` with every family's keys their text, its lane's question still asked and its shape
 * still found (`keyLane`): the early selector's work alone, beside the representation's.
 */
export function withTextKeys<T>(run: () => T): T {
  if (textKeys) throw new Error("Text keys are already in force.");
  textKeys = true;
  try {
    return run();
  } finally {
    textKeys = false;
  }
}

/** The recording's number of a pass, by its contract. */
function passOf(contract: Contract): number {
  const { passes } = recording!;
  let pass = passes.get(contract);
  if (pass === undefined) passes.set(contract, (pass = recording!.next++));
  return pass;
}

/** The ledger as it stands, to tell a question's units (`KeyRecord`). */
interface LedgerMark {
  readonly sharing: boolean;
  readonly total: number;
  readonly own: number;
  readonly finishing: number;
}

function ledgerMark(work: WorkLedger): LedgerMark {
  return { sharing: work.sharing, total: work.total, own: work.own, finishing: work.finishing };
}

/**
 * The units charged since `before`, by how the ledger counted them: inside a `shared` build already running at
 * `before`, all shared, though the ledger books them so only when that build ends.
 */
function chargedSince(
  work: WorkLedger,
  before: LedgerMark,
): Pick<Extract<KeyRecord, { kind: "shape" }>, "own" | "shared" | "apart"> {
  const own = before.sharing ? 0 : work.own - before.own;
  return { own, shared: work.total - before.total - own, apart: work.finishing - before.finishing };
}

/**
 * The binding's wrapper at `step` (`wrapperHop`), or `null`, from the facts of the program and the pass's kept stores
 * alone, never its stops or the occurrence that asks: so one answer per binding and step for the pass, found once (its
 * memo key's text charged first) by whichever asker comes first.
 */
export function wrapperShape(
  contract: Contract,
  binding: PlaceId,
  step: string,
  asker: ShapeAsker,
): WrapperHop | null {
  const memos = laneMemosOf(contract);
  const memoKey = joinParts(binding, step);
  const known = memos.hops.get(memoKey);
  if (known !== undefined) {
    if (recording !== null)
      recording.records.push({
        kind: "shape",
        pass: passOf(contract),
        binding,
        step,
        asker,
        outcome: known === null ? "none" : "wrapper",
        hit: true,
        own: 0,
        shared: 0,
        apart: 0,
      });
    return known;
  }
  const before = recording === null ? null : ledgerMark(contract.work);
  let hop: WrapperHop | null | undefined;
  try {
    contract.keepText(memoKey.length);
    memos.shaping.add(memoKey);
    hop = shapeOf(contract, binding, step);
    memos.hops.set(memoKey, hop);
    return hop;
  } finally {
    memos.shaping.delete(memoKey);
    if (before !== null && recording !== null)
      recording.records.push({
        kind: "shape",
        pass: passOf(contract),
        binding,
        step,
        asker,
        outcome: hop === undefined ? "stopped" : hop === null ? "none" : "wrapper",
        hit: false,
        ...chargedSince(contract.work, before),
      });
  }
}

/** `wrapperShape`'s finding: the conditions of `wrapperHop` on the binding, its declaration and its literal. */
function shapeOf(contract: Contract, binding: PlaceId, step: string): WrapperHop | null {
  const { program, definitions, lists, guards } = contract.pass;
  program.work.charge("invSteps");
  const place = program.ownPlaces[binding];
  if (
    place === undefined ||
    place.kind.kind !== "binding" ||
    writtenOf(place.kind) !== null ||
    program.isHost(binding) ||
    program.speakerPlaces.has(binding)
  )
    return null;
  const root = keyOf(binding, []);
  const defs = definitions.byKey.get(root) ?? [];
  const d = defs[0];
  if (
    defs.length !== 1 ||
    d === undefined ||
    d.how !== "initializer" ||
    d.kind !== "whole" ||
    d.weak ||
    d.value === undefined ||
    d.orig !== undefined ||
    d.loop !== undefined ||
    !lists.kept(d) ||
    !program.live(d.node) ||
    program.inBlockCode(d.node) ||
    !program.hasOf.has(d.value) ||
    definitions.keysBelow(root).length > 0 ||
    definitions.loopAdds.has(root) ||
    definitions.ownedAway(root) ||
    !guards.untested(binding)
  )
    return null;
  // its declaration's entry, alone and marking nothing, at its root
  const stores = contract.prefixStores(root);
  const entry = stores.list[0];
  if (
    stores.list.length !== 1 ||
    entry === undefined ||
    entry.value !== d.value ||
    entry.at !== undefined ||
    entry.key !== undefined ||
    entry.elem !== undefined ||
    entry.unk !== undefined ||
    entry.guarded ||
    entry.ingress !== undefined ||
    !marksNothing(contract, entry.holder) ||
    stores.subs !== null ||
    stores.also.length > 0 ||
    stores.other ||
    stores.cut
  )
    return null;
  const read = contract.literalHop(d.value, step);
  if (read === null) return null;
  contract.keep(3);
  return {
    decl: d,
    literal: d.value,
    read: read.read,
    node: read.node ?? d.node,
    writer: definitions.writerOf(d),
  };
}

/**
 * long-comment -- when a family's lane is frozen, and why a question while shapes, identities or marks are built takes text
 * The lane of the keys of `place` (a binding, or a read of one: its binding's) whose first step is `firstStep`, frozen
 * at the family's first question for the pass: cursors where the step passes the binding's wrapper
 * (`wrapperShape`), text where it does not; text for the pass, too, where the question comes while the shape is being
 * found or the identity layer or the marks are being built (`building`), whose unfinished state a shape found then
 * would read, never promoted later. A key with no first step keeps its text, and the live conditions of `wrapperHop`
 * (an ingress, a stop) decide answers, never a lane. A fresh pass (admission's next pass after a rejection, a stopped
 * set, the finishing) asks afresh. A
 * family the program's facts alone leave without a wrapper (`wrapperFacts`) is text at once, asking no shape: a typed
 * key's identity and charges stay what they were.
 */
export function keyLane(contract: Contract, place: PlaceId, firstStep: string | null): KeyLane {
  const memos = laneMemosOf(contract);
  if (firstStep === null) return "text";
  const binding = contract.pass.program.occurrenceOf.get(place) ?? place;
  if (!wrapperFacts(contract, binding, firstStep)) {
    if (recording !== null) noteLane(contract, binding, firstStep, "text", false, false, true);
    return "text";
  }
  let byStep = memos.lanes.get(binding);
  const frozen = byStep?.get(firstStep);
  if (frozen !== undefined) {
    if (recording !== null) noteLane(contract, binding, firstStep, frozen, true, false);
    return frozen;
  }
  const inherited = memos.inherited?.get(binding)?.get(firstStep);
  // (#6170: an environment's pass takes the lane its root froze)
  if (inherited !== undefined) {
    if (recording !== null) noteLane(contract, binding, firstStep, inherited, true, false);
    return inherited;
  }
  const memoKey = joinParts(binding, firstStep);
  const known = memos.hops.get(memoKey);
  const building =
    known === undefined && (contract.building.depth > 0 || memos.shaping.has(memoKey));
  const shape = building ? null : (known ?? wrapperShape(contract, binding, firstStep, "lane"));
  // (a question while the shape was being found froze the family first: its lane stands)
  const meanwhile = memos.lanes.get(binding)?.get(firstStep);
  if (meanwhile !== undefined) {
    if (recording !== null) noteLane(contract, binding, firstStep, meanwhile, true, false);
    return meanwhile;
  }
  const lane: KeyLane = shape === null || textKeys ? "text" : "cursor";
  contract.keep(1);
  byStep ??= memos.lanes.get(binding);
  if (byStep === undefined) memos.lanes.set(binding, (byStep = Retained.map("lanes.lanes[]")));
  byStep.set(firstStep, lane);
  if (recording !== null) noteLane(contract, binding, firstStep, lane, false, building);
  return lane;
}

/**
 * The lanes of the families reads start, frozen at the pass's start (`createPass`), before any identity layer or marks
 * are built: a key born while they are (`copiedKey`) is then born in its family's lane, which a question asked then
 * could not find (`building`). Each family once, charged (`readFamilies`: so the pass's selection is bounded by its
 * read families), its shape as `keyLane` finds it.
 */
export function selectLanes(contract: Contract, root: Contract | null = null): void {
  const { program } = contract.pass;
  // (#6170: an environment's pass selects none, reading its root's lanes, so N environments beside N read families
  // cost no N² steps; a family its root never froze it chooses as any pass does)
  if (root !== null) {
    laneMemosOf(contract).inherited = laneMemosOf(root).lanes;
    return;
  }
  for (const [binding, step] of readFamilies(program)) {
    program.work.charge("indexSteps");
    keyLane(contract, binding, step);
  }
}

const READ_FAMILIES = retainedModule<AnalysisInput, readonly (readonly [PlaceId, string])[]>(
  "lanes.READ_FAMILIES",
  "weakMap",
);

/** A program's read families, each once in its first read's order: an index of its syntax, made once per program. */
function readFamilies(program: AnalysisInput): readonly (readonly [PlaceId, string])[] {
  const known = READ_FAMILIES().get(program);
  if (known !== undefined) return known;
  const seen = new Map<PlaceId, Set<string>>();
  const families: (readonly [PlaceId, string])[] = [];
  for (const projection of program.projOf.values()) {
    if (projection.step.op === "iteration") continue;
    const binding = program.occurrenceOf.get(projection.owner);
    if (binding === undefined) continue;
    const step = projection.step.key;
    let steps = seen.get(binding);
    if (steps === undefined) seen.set(binding, (steps = new Set()));
    if (steps.has(step)) continue;
    steps.add(step);
    families.push([binding, step]);
  }
  READ_FAMILIES().set(program, families);
  return families;
}

function noteLane(
  contract: Contract,
  binding: PlaceId,
  step: string,
  lane: KeyLane,
  hit: boolean,
  building: boolean,
  facts = false,
): void {
  recording!.records.push({
    kind: "lane",
    pass: passOf(contract),
    binding,
    step,
    lane,
    hit,
    building,
    facts,
  });
}
