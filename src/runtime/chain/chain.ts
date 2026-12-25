import type { DebugPlace, ResumePlace } from "../../plan/instruction-places.js";
import type { AwaitResumePlace } from "../../plan/resume-rows.js";
import type { ForegroundActionOf, PendingActionOf, SettlementOf } from "../actions/model.js";
import type { InterruptibleActionOf } from "../actions/interrupts.js";
import { type LoopSource, loopItemsFrom } from "../entries/loops.js";
import type { GeneratedQueuedBlock, HandoffOf } from "../operations/catch-up-state.js";
import {
  type PendingReference,
  type RootOwner,
  SlotRoot,
} from "../native/operations/prepared-references.js";
import { toCanonical } from "../native/values/codec.js";
import { copyNativeValue } from "../native/values/copy.js";
import { copyPlainData } from "../values/plain-data.js";
import type { NativeValue } from "../native/values/native-value.js";
import {
  type ActivationRecord,
  createActivationRecord,
  createScopeRecord,
  isScopeRecord,
  type SaveRecordNumbering,
  type ScopeRecord,
} from "../snapshot/save-records.js";
import {
  type SavedReference,
  SaveReference,
  type SaveReferenceRoot,
  writeSaveSlot,
} from "../snapshot/save-values.js";
import type { SessionFields, TimerInterruptionOf } from "../snapshot/state.js";
import type { RegionSlot } from "../../plan/slot-order.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";

// The frame chain of a session of generated code, and the state its entries share: `main.tease`'s root frame and the
// author calls' frames above it.

/**
 * The owner a generated session's foreground wait names (`waiting-kinds.ts`), and its settlement and handoff: the resume
 * place `2i + 1` of the await it waits at.
 */
export interface PlaceOwner {
  readonly place: AwaitResumePlace;
}

/**
 * The state of a session of generated code: the session's fields, without its speakers, whose properties the session's
 * native owner holds (`SessionState.speakers`); its foreground waits, their settlements and an answer's handoff owned by
 * their await's place (`PlaceOwner`); and its queued blocks, whose creators the session keeps beside them. Its position
 * is the chain.
 */
export type GeneratedState = SessionFields & {
  readonly pendingTimerHandlers: GeneratedQueuedBlock[];
  foregroundAction: ForegroundActionOf<PlaceOwner> | null;
  backgroundActions: PendingActionOf<PlaceOwner>[];
  lastSettlement: SettlementOf<PlaceOwner> | null;
  interactionResultHandoff: HandoffOf<PlaceOwner> | null;
};

/**
 * What a frame's slot holds: a native value, a `for` loop's source, a prepared reference's handle, the record of the
 * variables blocks share that its scope opened, or `undefined` while unset. A handle is held from its root call to the
 * plan's clear, through stops and calls (`README.md`).
 */
export type SlotValue = NativeValue | LoopSource | PendingReference | ScopeRecord | undefined;

/**
 * A frame on the chain: its region's function runs it from `place`, the resume place it last saved, with `slots`, its
 * region's slot list (`regionSlots`) at its full size, and its file's activation record. A root frame runs a file's
 * root region; a function frame an author function's, sharing its caller's record; a block frame a timer's or button's
 * block, with its creator's activation record and the interruption it runs under.
 */
export type ChainFrame =
  | (FrameFields & { readonly kind: "root" })
  | (FrameFields & { readonly kind: "function"; readonly functionId: number })
  | BlockFrame;

/**
 * A block's frame (`ChainFrame`): its handler's plan function ID, the interruption it runs under, and the records of the
 * variables it shares, one per name of its `startTimer`'s or `showPermanentButton`'s `captures`, in that order
 * (`fr.captures`).
 */
export type BlockFrame = FrameFields & {
  readonly kind: "block";
  readonly functionId: number;
  /** Replaced when media releases the wait it parked (`releaseParkedMedia`). */
  interruption: BlockInterruption;
  readonly captures: readonly ScopeRecord[];
};

/** The interruption a block of generated code runs under: a snapshot's, its parked action owned by place. */
export type BlockInterruption = TimerInterruptionOf<InterruptibleActionOf<PlaceOwner>>;

/** The blocks running on `chain`, outermost first: at most a basic one and one of the higher level over it (#8508). */
export function runningBlocks(chain: readonly ChainFrame[]): BlockFrame[] {
  return chain.filter((frame) => frame.kind === "block");
}

/** The innermost block on `chain`, also while it called a function or a file, or `undefined` while no block runs. */
export function innermostBlock(chain: readonly ChainFrame[]): BlockFrame | undefined {
  return chain.findLast((frame) => frame.kind === "block");
}

/** The foreground actions the blocks running on `chain` interrupted, outermost first. */
export function parkedActions(chain: readonly ChainFrame[]): InterruptibleActionOf<PlaceOwner>[] {
  return runningBlocks(chain).flatMap(({ interruption }) => interruption.suspendedAction ?? []);
}

/** The permanent buttons whose blocks run on `chain`. */
export function runningButtons(chain: readonly ChainFrame[]): number[] {
  return runningBlocks(chain).flatMap(({ interruption }) =>
    "buttonId" in interruption ? interruption.buttonId : [],
  );
}

interface FrameFields {
  place: ResumePlace | DebugPlace;
  readonly slots: SlotValue[];
  readonly activation: ActivationRecord;
}

/**
 * A `for` loop's source slot, with the index of its position slot, whether each round binds a key and a value, and its
 * `loopStart` instruction and `target`: its body is the instructions between them.
 */
export interface LoopSourceSlot {
  readonly position: number;
  readonly pairs: boolean;
  readonly loopStart: number;
  readonly target: number;
}

/**
 * What a region's slots are, as the chain reads them: its size, its `for` loops' source slots by index, and its
 * prepared references' slots by index, each with whether the plan keeps a copy of its root, and its record slots by
 * index, each with its scope and fields; and the slot of its call's kind, `null` where all its calls are of one kind.
 */
export interface RegionSlotFacts {
  readonly size: number;
  readonly callKind: number | null;
  readonly sources: ReadonlyMap<number, LoopSourceSlot>;
  readonly references: ReadonlyMap<number, boolean>;
  readonly records: ReadonlyMap<number, RecordSlot>;
}

/** A record slot of a region (`regionSlots`): where its scope opens and the variables it holds. */
export type RecordSlot = Extract<RegionSlot, { readonly kind: "record" }>;

/** The kind of the call `frame` runs for: `undefined` where its region has no slot for one, or a save gave none. */
export function callKindOf(frame: ChainFrame, facts: RegionSlotFacts): number | undefined {
  const kind = facts.callKind === null ? undefined : frame.slots[facts.callKind];
  return typeof kind === "number" ? kind : undefined;
}

/**
 * A fresh root frame of a file's activation entered at `entry`, standing at `place`, by default its entry: every slot
 * unset. A session starts `main.tease` at its start place, before the startup declarations, its activation entered at
 * the file's entry.
 */
export function rootFrame(
  file: number,
  entry: ResumePlace,
  slots: Pick<RegionSlotFacts, "size">,
  place: ResumePlace = entry,
): ChainFrame {
  return {
    kind: "root",
    place,
    slots: new Array<SlotValue>(slots.size).fill(undefined),
    activation: activateRoot(file, entry),
  };
}

/** `createActivationRecord`, which a save's reader gives a plain entry, as a root frame gives it a resume place. */
const activateRoot: (file: number, entry: ResumePlace) => ActivationRecord = createActivationRecord;

/**
 * An independent copy of `frame` for a fork: its native values by `copyNativeValue`, a loop source's items from its
 * position on each so, and its activation record's and its shared records' copies from `records` (`copyActivation`,
 * `copyScope`), one copy per record across the session, so frames, blocks and timers that share a record share its
 * copy. A handle is a new one on `globals` (a fork's, or a unit undo's session map), the record's copy or the slot's.
 */
export function copyFrame(
  frame: ChainFrame,
  slots: RegionSlotFacts,
  records: Map<object, object>,
  globals: Map<string, NativeValue>,
): ChainFrame {
  const activation = copyActivation(frame.activation, records);
  const copied = frame.slots.map((slot, index): SlotValue => {
    if (slot === undefined || slots.references.has(index)) return undefined;
    if (slots.records.has(index))
      // EVIDENCE: invariant: the region's slot list makes this slot a record's, which holds a scope record when set.
      return copyScope(slot as ScopeRecord, records);
    const loop = slots.sources.get(index);
    if (loop !== undefined) {
      // EVIDENCE: invariant: the region's slot list makes this slot a `for` loop's source.
      const source = slot as LoopSource;
      const { items, start, length } = source;
      if (items === null) return { items, start, length, base: source.base };
      // As a restore holds it: the items from the loop's position on, based at the position.
      const position = frame.slots[loop.position];
      return {
        items: items.slice(loopItemsFrom(source, position, loop.pairs)).map(copyNativeValue),
        start,
        length,
        base: typeof position === "number" ? position : source.base,
      };
    }
    // EVIDENCE: invariant: a slot that is neither unset, a loop source nor a reference's holds a native value.
    return copyNativeValue(slot as NativeValue);
  });
  // After the other slots, so that a slot root is the copied slot's value.
  for (const index of slots.references.keys()) {
    // EVIDENCE: invariant: the region's slot list makes this slot a prepared reference's.
    const reference = frame.slots[index] as PendingReference | undefined;
    if (reference === undefined) continue;
    const { owner, key } = reference;
    let copiedOwner: RootOwner | null = null;
    if (owner instanceof SlotRoot) {
      // EVIDENCE: invariant: a slot root's key is its slot's index, which holds the root's value at a stop.
      copiedOwner = new SlotRoot(copied[key as number] as NativeValue);
    } else if (owner instanceof Map) copiedOwner = globals;
    else if (isScopeRecord(owner)) copiedOwner = copyScope(owner, records);
    else if (owner !== null) copiedOwner = activation;
    copied[index] = {
      owner: copiedOwner,
      key,
      name: reference.name,
      path: [...reference.path],
      capturedRoot:
        reference.capturedRoot === undefined ? undefined : copyNativeValue(reference.capturedRoot),
      detached: reference.detached,
      speaker: reference.speaker,
      preparing: null,
    };
  }
  switch (frame.kind) {
    case "root":
      return { kind: "root", place: frame.place, slots: copied, activation };
    case "function":
      return {
        kind: "function",
        functionId: frame.functionId,
        place: frame.place,
        slots: copied,
        activation,
      };
    case "block":
      return {
        kind: "block",
        functionId: frame.functionId,
        place: frame.place,
        slots: copied,
        activation,
        interruption: copyPlainData(frame.interruption, "fork"),
        captures: frame.captures.map((record) => copyScope(record, records)),
      };
  }
}

/**
 * The fork's one copy of `activation`, from `records`, made the first time anything of the session names the record:
 * its bindings copied by `copyNativeValue`.
 */
export function copyActivation(
  activation: ActivationRecord,
  records: Map<object, object>,
): ActivationRecord {
  // EVIDENCE: invariant: `records` maps each record to its copy, of its own kind.
  let copied = records.get(activation) as ActivationRecord | undefined;
  if (copied === undefined) {
    const bindings = new Map<string, NativeValue>();
    for (const [name, value] of activation.bindings) bindings.set(name, copyNativeValue(value));
    copied = createActivationRecord(activation.file, activation.entry, bindings);
    records.set(activation, copied);
  }
  return copied;
}

/** The fork's one copy of `record`, from `records`, as `copyActivation` makes an activation record's. */
export function copyScope(record: ScopeRecord, records: Map<object, object>): ScopeRecord {
  // EVIDENCE: invariant: `records` maps each record to its copy, of its own kind.
  let copied = records.get(record) as ScopeRecord | undefined;
  if (copied === undefined) {
    const bindings = new Map<string, NativeValue>();
    for (const [name, value] of record.bindings) bindings.set(name, copyNativeValue(value));
    copied = createScopeRecord(bindings);
    records.set(record, copied);
  }
  return copied;
}

/**
 * The shared records `frame` reaches: a block's captures, in their order, then its set record slots, in slot order.
 * A save numbers them in this order, before the frame's handles name any.
 */
export function* frameRecords(
  frame: ChainFrame,
  slots: RegionSlotFacts,
): Generator<ScopeRecord, void, undefined> {
  if (frame.kind === "block") yield* frame.captures;
  for (const index of slots.records.keys()) {
    const slot = frame.slots[index];
    if (slot !== undefined)
      // EVIDENCE: invariant: the region's slot list makes this slot a record's, which holds a scope record when set.
      yield slot as ScopeRecord;
  }
}

/** The handles `frame` holds: its prepared references' set slots, in slot order. */
export function* heldReferences(
  frame: ChainFrame,
  slots: RegionSlotFacts,
): Generator<PendingReference, void, undefined> {
  for (const index of slots.references.keys()) {
    const slot = frame.slots[index];
    if (slot === undefined) continue;
    // EVIDENCE: invariant: the region's slot list makes this slot a prepared reference's.
    yield slot as PendingReference;
  }
}

/**
 * The values a frame's slots hold where a script can reach them, for record collection: every set slot, of a `for`
 * loop's source the items from its position on, which are the loop's state (the items below it are not), and of a
 * handle its copy of its root and a slot root's value. Its activation's bindings and its shared records' are the
 * records', which the chain's roots walk once per record.
 */
export function* frameRoots(
  frame: ChainFrame,
  slots: RegionSlotFacts,
): Generator<NativeValue, void, undefined> {
  for (let index = 0; index < frame.slots.length; index += 1) {
    const slot = frame.slots[index];
    if (slot === undefined || slots.records.has(index)) continue;
    if (slots.references.has(index)) {
      // EVIDENCE: invariant: the region's slot list makes this slot a prepared reference's.
      const { owner, capturedRoot } = slot as PendingReference;
      if (capturedRoot !== undefined) yield capturedRoot;
      if (owner instanceof SlotRoot) yield owner.value;
      continue;
    }
    const source = slots.sources.get(index);
    if (source === undefined) {
      // EVIDENCE: invariant: a slot that is neither unset, a loop source nor a reference's holds a native value.
      yield slot as NativeValue;
      continue;
    }
    // EVIDENCE: invariant: the region's slot list makes this slot a `for` loop's source.
    const loop = slot as LoopSource;
    const items = loop.items;
    if (items === null) continue;
    const from = loopItemsFrom(loop, frame.slots[source.position], source.pairs);
    for (let item = from; item < items.length; item += 1) yield items[item]!;
  }
}

/**
 * Every value the chain holds where a script can reach it: each activation record's and shared record's bindings once,
 * however many frames and blocks share the record, and each frame's slots read with its own region's facts (`factsOf`).
 * `walked` holds the records already walked, which a later walker shares (`creatorRoots`).
 */
export function* chainRoots(
  chain: readonly ChainFrame[],
  factsOf: (frame: ChainFrame) => RegionSlotFacts,
  walked = new Set<object>(),
): Generator<NativeValue, void, undefined> {
  for (const frame of chain) {
    const facts = factsOf(frame);
    if (!walked.has(frame.activation)) {
      walked.add(frame.activation);
      yield* frame.activation.bindings.values();
    }
    for (const record of frameRecords(frame, facts))
      if (!walked.has(record)) {
        walked.add(record);
        yield* record.bindings.values();
      }
    yield* frameRoots(frame, facts);
  }
}

/**
 * `reference` in a save's encoding (`../snapshot/save-values.ts`), its root by its owner's kind: a slot root's slot, a
 * global, a record's binding, or none. The writer checks that each owner is its frame's.
 */
export function savedReference(reference: PendingReference): SaveReference {
  const { owner, key } = reference;
  let root: SaveReferenceRoot | null = null;
  if (owner instanceof SlotRoot) {
    // EVIDENCE: invariant: a slot root's key is its slot's index.
    const slot = key as number;
    root = { slot };
  } else if (owner instanceof Map) {
    // EVIDENCE: invariant: a global root's key is its name.
    const global = key as string;
    root = { global };
  } else if (isScopeRecord(owner)) {
    // EVIDENCE: invariant: a record root's key is its variable's name.
    const name = key as string;
    root = { scope: owner, name };
  } else if (owner !== null) {
    // EVIDENCE: invariant: a session of generated code roots a binding only at an activation or a shared record, by its name.
    const [activation, name] = [owner as ActivationRecord, key as string];
    root = { activation, name };
  }
  return new SaveReference(
    root,
    reference.path,
    reference.capturedRoot,
    reference.detached,
    reference.speaker,
  );
}

/**
 * A frame's slot as detached plain data: `{ unset: true }`, a loop's source from its position on, a handle as a save
 * holds it, a shared record by its number (`{ scope }`), or a value.
 */
export type SlotView =
  | { readonly unset: true }
  | { readonly reference: SavedReference }
  | { readonly scope: number }
  | {
      readonly loopSource: {
        readonly items: readonly SerializableRuntimeValue[] | null;
        readonly start: number;
        readonly length: number;
      };
    }
  | SerializableRuntimeValue;

/**
 * A frame as detached plain data: its kind (a function's or block's with its ID), place, slots and bindings, and a
 * block's captures by their records' numbers.
 */
export interface FrameView {
  readonly kind: ChainFrame["kind"];
  readonly functionId?: number;
  readonly captures?: readonly number[];
  readonly place: ChainFrame["place"];
  readonly slots: readonly SlotView[];
  readonly bindings: readonly { readonly name: string; readonly value: SerializableRuntimeValue }[];
}

/** An activation record's bindings as plain data, their values canonical: what each frame sharing it shows. */
export function activationView(activation: ActivationRecord): FrameView["bindings"] {
  return [...activation.bindings].map(([name, value]) => ({ name, value: toCanonical(value) }));
}

/**
 * `frame` as plain data, its values canonical, with `bindings`, its activation record's view (`activationView`); a
 * shared record and a handle's record by its number in `records`, the frame's shared records numbered first
 * (`frameRecords`), as a save numbers them.
 */
export function frameView(
  frame: ChainFrame,
  slots: RegionSlotFacts,
  bindings: FrameView["bindings"],
  records: SaveRecordNumbering,
): FrameView {
  for (const record of frameRecords(frame, slots)) records.scope(record);
  return {
    kind: frame.kind,
    ...(frame.kind === "root" ? {} : { functionId: frame.functionId }),
    ...(frame.kind === "block"
      ? { captures: frame.captures.map((record) => records.scope(record)) }
      : {}),
    place: frame.place,
    slots: frame.slots.map((slot, index): SlotView => {
      if (slot === undefined) return { unset: true };
      if (slots.references.has(index))
        // EVIDENCE: invariant: the region's slot list makes this slot a prepared reference's, and its view a reference's.
        return writeSaveSlot(savedReference(slot as PendingReference), records) as SlotView;
      if (slots.records.has(index)) {
        // EVIDENCE: invariant: the region's slot list makes this slot a record's, which holds a scope record when set.
        const record = slot as ScopeRecord;
        return { scope: records.scope(record) };
      }
      const source = slots.sources.get(index);
      if (source === undefined) {
        // EVIDENCE: invariant: a slot that is neither unset, a loop source nor a reference's holds a native value.
        return toCanonical(slot as NativeValue);
      }
      // EVIDENCE: invariant: the region's slot list makes this slot a `for` loop's source.
      const loop = slot as LoopSource;
      const { items, start, length } = loop;
      const from = loopItemsFrom(loop, frame.slots[source.position], source.pairs);
      return {
        loopSource: {
          items: items === null ? null : items.slice(from).map(toCanonical),
          start,
          length,
        },
      };
    }),
    bindings,
  };
}
