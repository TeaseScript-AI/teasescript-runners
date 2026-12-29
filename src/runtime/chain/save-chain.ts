import type { PlanRegion } from "../../plan/resume-rows.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { SaveRecordLookup } from "../snapshot/save-records.js";
import { readSaveValue } from "../snapshot/save-values.js";
import type { ChainFrame, RegionSlotFacts, SlotValue } from "./chain.js";
import { readCaptures } from "./creators.js";
import {
  beforePlace,
  byFrame,
  instructionOfPlace,
  savedFramePlace,
  type ResumePlace,
} from "../../plan/instruction-places.js";
import { restoredHandle } from "./save-handles.js";
import type { SavedBuild } from "./save.js";

/** The statuses of an ended session, which a save holds as terminal state that runs nothing. */
export const TERMINAL = new Set<unknown>(["failed", "halted"]);

/** The fields a save encodes: a frame's records by their numbers, and its slots by their kinds (`writeFrame`). */
interface EncodedFields {
  readonly activation: number;
  readonly captures: readonly number[];
  readonly slots: readonly unknown[];
}

/** `Frame` as a save holds it: its fields, the `Encoded` ones replaced, optional ones kept optional. */
type WrittenFrameOf<Frame, Encoded = EncodedFields> = {
  [Key in keyof Frame]: Key extends keyof Encoded ? Encoded[Key] : Frame[Key];
};

/** A chain frame as a save holds it, of each kind. */
export type WrittenFrame = WrittenFrameOf<ChainFrame>;

/** A written frame as `readChain` reads it: its place a plain number until `savedFramePlace` takes it. */
type ReadFrame = WrittenFrameOf<ChainFrame, EncodedFields & { readonly place: number }>;

/** The keys `Frame` and the member of `Frames` of its kind do not share, optional ones included. */
type KeysApart<Frame extends { readonly kind: string }, Frames> = Exclude<
  keyof Frame | keyof Extract<Frames, { readonly kind: Frame["kind"] }>,
  keyof Frame & keyof Extract<Frames, { readonly kind: Frame["kind"] }>
>;

/**
 * No further argument for a frame with exactly its kind's keys, else one, which no caller gives: assignability alone
 * lets a frame omit an optional key, which Continue would then lose.
 */
type KeysChecked<Frame extends { readonly kind: string }, Frames> = [
  KeysApart<Frame, Frames>,
] extends [never]
  ? []
  : [keysApart: KeysApart<Frame, Frames>];

/** `frame`, which `writeFrame` writes, of its kind's keys exactly (`KeysChecked`). */
export function writtenFrame<Frame extends WrittenFrame>(
  frame: Frame,
  ..._: KeysChecked<Frame, WrittenFrame>
): WrittenFrame {
  return frame;
}

/** `frame`, which `readChain` reads, of its kind's keys exactly (`KeysChecked`). */
function readFrame<Frame extends ChainFrame>(
  frame: Frame,
  ..._: KeysChecked<Frame, ChainFrame>
): ChainFrame {
  return frame;
}

/** A loop's source as `writeFrame` wrote it: its items from the loop's position on, `null` for a range. */
interface WrittenSource {
  readonly items: readonly unknown[] | null;
  readonly start: number;
  readonly length: number;
}

/**
 * The chain a save holds, bottom first, as `writeFrame` wrote it, on the restored records and globals: each frame's
 * region (a root frame's the file its place is in), its slots by their kinds, a loop's source with its items from its
 * position on, and each handle once its frame's other slots are read.
 */
export function readChain(
  build: SavedBuild,
  state: Record<string, unknown>,
  records: SaveRecordLookup,
  globals: Map<string, NativeValue>,
): ChainFrame[] {
  // EVIDENCE: the checksum: the writer's frames (`writeFrame`).
  return (state.chain as readonly ReadFrame[]).map((written): ChainFrame => {
    const place = savedFramePlace(written.place);
    const region: PlanRegion =
      written.kind === "root"
        ? { kind: "root", file: fileOf(build, place) }
        : { kind: "function", functionId: written.functionId };
    const activation = records.activation(written.activation);
    const slots = readSlots(build, region, written, records, activation, globals);
    if (written.kind === "root") return readFrame({ kind: "root", place, slots, activation });
    if (written.kind === "function")
      return readFrame({
        kind: "function",
        functionId: written.functionId,
        place,
        slots,
        activation,
      });
    const variables = build.captured.get(written.functionId) ?? [];
    return readFrame({
      kind: "block",
      functionId: written.functionId,
      place,
      slots,
      activation,
      interruption: written.interruption,
      captures: readCaptures(written.captures, variables, records).map(({ record }) => record),
    });
  });
}

/**
 * The file of a root frame standing at `place`: a save names no file of its own. A place below 0 is a debug build's
 * statement stop, event hold or unit row (`README.md`, "Places"), whose boundary is its instruction's place.
 */
function fileOf(build: SavedBuild, place: ChainFrame["place"]): number {
  const at = instructionOfPlace(place >= 0 ? place : boundaryOf(build, place));
  return build.plan.files.findIndex(
    (file) => at >= file.startInstruction && at < file.rootEndInstruction,
  );
}

function boundaryOf(build: SavedBuild, place: ChainFrame["place"]): ResumePlace {
  // EVIDENCE: invariant: a save at a place below 0 is read by a debug build (`readSavedState`).
  const debug = build.debug!;
  const mark = byFrame(debug.byPlace).get(place);
  if (mark !== undefined) return beforePlace(debug.marks[mark]!.instruction);
  const unit = byFrame(debug.unitsByPlace).get(place);
  if (unit !== undefined) return beforePlace(debug.units[unit]!.instruction);
  // EVIDENCE: invariant: any other place below 0 of a debug build is an event row's.
  return build.events!.rows[byFrame(build.events!.byPlace).get(place)!]!.resume;
}

/** A frame's slots: a handle after the rest, since a slot root is its slot's value. */
function readSlots(
  build: SavedBuild,
  region: PlanRegion,
  written: ReadFrame,
  records: SaveRecordLookup,
  activation: ChainFrame["activation"],
  globals: Map<string, NativeValue>,
): SlotValue[] {
  const kinds = build.regionSlots(region);
  const facts = slotFacts(build, region, written);
  const saved = written.slots;
  const slots = saved.map((data, index): SlotValue => {
    if (unset(data) || facts.references.has(index)) return undefined;
    if (facts.records.has(index)) {
      // EVIDENCE: the checksum: the writer's marker of a record slot, `{scope}`.
      return records.scope((data as { readonly scope: number }).scope);
    }
    const source = facts.sources.get(index);
    if (source === undefined) return readSaveValue(data);
    // EVIDENCE: the checksum: the writer's `{loopSource}`, its items from the position its loop's slot holds.
    const { items, start, length } = (data as { readonly loopSource: WrittenSource }).loopSource;
    if (items === null) return { items: null, start, length, base: 0 };
    // EVIDENCE: the checksum: a set loop source's position slot holds a whole number.
    const base = saved[source.position] as number;
    return { items: items.map(readSaveValue), start, length, base };
  });
  for (const index of facts.references.keys())
    if (!unset(saved[index]))
      slots[index] = restoredHandle(kinds, { slots, activation, records, globals }, saved[index]);
  return slots;
}

/** Whether a slot as saved is the writer's `{unset: true}`. */
function unset(data: unknown): boolean {
  return typeof data === "object" && data !== null && Object.hasOwn(data, "unset");
}

/** The slot facts of the region a frame runs. */
function slotFacts(build: SavedBuild, region: PlanRegion, written: ReadFrame): RegionSlotFacts {
  if (region.kind === "root") return build.roots[region.file]!.slots;
  return written.kind === "block"
    ? build.blocks.get(region.functionId)!.slots
    : build.functions.get(region.functionId)!.slots;
}
