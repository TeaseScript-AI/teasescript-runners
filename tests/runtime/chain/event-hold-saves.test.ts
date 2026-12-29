import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { built, CASES, compiled, FRESH, type HoldCase, heldAt } from "./event-holds.cases.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// What a save holds at an event hold (#4388): the settlement and the handoff its row's ordinary place takes.

interface SavedState {
  chain: { kind: string; place: number; slots: unknown[] }[];
  lastSettlement: Record<string, unknown> | null;
  foregroundAction: unknown;
  interactionResultHandoff: Record<string, unknown> | null;
}

function stateOf(save: string): SavedState {
  // EVIDENCE: test-only: `save` is a session's `exportSave()`, whose state has its chain of frames.
  return (JSON.parse(save) as { state: SavedState }).state;
}
const top = (state: SavedState) => state.chain.at(-1)!;

/** `row`'s hold: its build, its save, and the event row's place it stands at. */
async function holdOf(row: HoldCase) {
  const build = await built(compiled(row.files));
  const { session } = heldAt(build, row);
  const save = session.exportSave();
  restoreGeneratedSession(build, save);
  return { build, save, place: top(stateOf(save)).place };
}

test("an await hold holds its last settlement; the wait before it holds its action", async () => {
  const { build, save } = await holdOf(CASES.awaitPlain!);
  const held = stateOf(save);
  assert.notEqual(held.lastSettlement, null);
  // The same play at its wait, before the settlement: its foreground action is the wait's.
  const waiting = createFreshGeneratedSession(build, FRESH);
  waiting.run();
  waiting.run();
  assert.equal(waiting.view().status, "waiting");
  const action = stateOf(waiting.exportSave()).foregroundAction;
  assert.notEqual(action, null);
});

test("an await hold of a value ask holds its answer's handoff", async () => {
  const { save } = await holdOf(CASES.awaitHandoff!);
  const handoff = stateOf(save).interactionResultHandoff;
  assert.notEqual(handoff, null);
});
