import type {
  SaveCodeIdentity,
  SaveExpectation,
} from "../../../src/runtime/snapshot/save-envelope.js";
import { readSaveText, writeSave } from "../../../src/runtime/snapshot/save-envelope.js";
import {
  SaveRecordLookup,
  SaveRecordNumbering,
  type ActivationRecord,
  type ScopeRecord,
} from "../../../src/runtime/snapshot/save-records.js";
import {
  readSaveSlot,
  writeSaveSlot,
  type SaveSlot,
} from "../../../src/runtime/snapshot/save-values.js";

// A stand-in for the chain's writer and reader, which the save's data layer leaves to its caller: frames with an
// optional activation, slots and captures, visited in the save's key order. Its state, `{chain, activations, scopes}`,
// is not a session's state; it holds what the data layer writes and reads.

export const CODE: SaveCodeIdentity = Object.freeze({
  plan: `sha256:${"0123456789abcdef".repeat(4)}`,
  generator: 1,
  runtimeAbi: 1,
});

export const EXPECTED: SaveExpectation = Object.freeze({
  code: CODE,
  supportedRuntimeAbis: Object.freeze([1]),
});

export interface FixtureFrame {
  readonly activation?: ActivationRecord;
  readonly slots: readonly SaveSlot[];
  readonly captures?: readonly { readonly name: string; readonly scope: ScopeRecord }[];
}

interface WrittenFrame {
  activation?: number;
  slots: unknown[];
  captures?: { name: string; scope: number }[];
}

/** The text of a save of `frames`. */
export function writeFixtureSave(frames: readonly FixtureFrame[]): string {
  const records = new SaveRecordNumbering();
  const chain = frames.map((frame) => {
    // The keys in the order of the save's frames: activation, then slots, then captures.
    const written: WrittenFrame =
      frame.activation === undefined
        ? { slots: [] }
        : { activation: records.activation(frame.activation), slots: [] };
    written.slots = frame.slots.map((slot) => writeSaveSlot(slot, records));
    if (frame.captures !== undefined)
      written.captures = frame.captures.map(({ name, scope }) => ({
        name,
        scope: records.scope(scope),
      }));
    return written;
  });
  return writeSave(CODE, {
    chain,
    activations: records.writeActivations(),
    scopes: records.writeScopes(),
  });
}

/** The frames of a save that `writeFixtureSave` wrote, its records rebound. */
export function readFixtureSave(text: string, expected = EXPECTED): FixtureFrame[] {
  // EVIDENCE: test fixture: the state is the shape writeFixtureSave writes, which the checksum keeps.
  const state = readSaveText(text, expected).state as {
    readonly chain: readonly WrittenFrame[];
    readonly activations: unknown;
    readonly scopes: unknown;
  };
  const records = new SaveRecordLookup(state.activations, state.scopes);
  records.readValues();
  return state.chain.map((frame): FixtureFrame => ({
    ...(frame.activation === undefined ? {} : { activation: records.activation(frame.activation) }),
    slots: frame.slots.map((slot) => readSaveSlot(slot, records)),
    ...(frame.captures === undefined
      ? {}
      : {
          captures: frame.captures.map((capture) => ({
            name: capture.name,
            scope: records.scope(capture.scope),
          })),
        }),
  }));
}
