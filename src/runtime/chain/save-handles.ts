import type { RegionSlot } from "../../plan/slot-order.js";
import {
  type PendingReference,
  type RootOwner,
  SlotRoot,
} from "../native/operations/prepared-references.js";
import type { NativeValue } from "../native/values/native-value.js";
import { RuntimeDataError } from "../operations/support.js";
import {
  type ActivationRecord,
  isScopeRecord,
  type SaveRecordLookup,
  type ScopeRecord,
} from "../snapshot/save-records.js";
import { readSaveSlot, type SaveReference } from "../snapshot/save-values.js";
import { type ChainFrame, savedReference, type SlotValue } from "./chain.js";

// A held handle in a save of a session of generated code (`README.md`, "A save"): the writer's check that a handle is
// its frame's, and the reader's handle on the restored owners.

/**
 * `reference`, a handle `frame` holds, in the save's encoding (`savedReference`): its path ended and its root its
 * frame's own, a slot root still its slot's value, which nothing writes before the reference's last read, a record root
 * one of `scopes`, the frame's shared records. Anything else is a defect of this runtime, `TSR101`.
 */
export function savedHandle(
  frame: ChainFrame,
  reference: PendingReference,
  globals: Map<string, NativeValue>,
  scopes: ReadonlySet<ScopeRecord>,
): SaveReference {
  const { owner, key } = reference;
  let own = owner === null || owner === globals || owner === frame.activation;
  if (owner instanceof SlotRoot) {
    // EVIDENCE: invariant: a slot root's key is its slot's index.
    own = owner.value === frame.slots[key as number];
  } else if (isScopeRecord(owner)) own = scopes.has(owner);
  if (reference.preparing !== null || !own)
    throw new RuntimeDataError(
      "TSR101",
      "A session at a stop holds a prepared reference whose path has not ended or whose root is not its frame's.",
    );
  return savedReference(reference);
}

/** A handle on the restored owners from its saved data, as `savedHandle` wrote it. */
export function restoredHandle(
  kinds: readonly RegionSlot[],
  frame: {
    readonly globals: Map<string, NativeValue>;
    readonly slots: readonly SlotValue[];
    readonly activation: ActivationRecord;
    readonly records: SaveRecordLookup;
  },
  data: unknown,
): PendingReference {
  const { slots, activation, globals, records } = frame;
  // EVIDENCE: the checksum: `savedHandle` wrote this slot as `{reference}`.
  const reference = readSaveSlot(data, records) as SaveReference;
  const { root } = reference;
  let owner: RootOwner | null = null;
  let key: string | number | null = null;
  let name: string | null = null;
  if (root !== null) {
    if ("global" in root) {
      owner = globals;
      key = name = root.global;
    } else if ("activation" in root) {
      owner = activation;
      key = name = root.name;
    } else if ("slot" in root) {
      // EVIDENCE: invariant: `savedHandle` wrote a slot root only for a set variable's slot of the frame.
      const kind = kinds[root.slot] as Extract<RegionSlot, { readonly kind: "variable" }>;
      // EVIDENCE: the checksum: the slot of a slot root holds its variable's value.
      owner = new SlotRoot(slots[root.slot] as NativeValue);
      key = root.slot;
      name = kind.variable.name;
    } else {
      owner = root.scope;
      key = name = root.name;
    }
  }
  return {
    owner,
    key,
    name,
    path: [...reference.path],
    capturedRoot: reference.capturedRoot,
    detached: reference.detached,
    speaker: reference.speaker,
    preparing: null,
  };
}
