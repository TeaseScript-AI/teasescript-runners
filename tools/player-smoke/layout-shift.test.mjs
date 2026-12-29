import assert from "node:assert/strict";
import { test } from "node:test";
import { checkedContract, layoutFaults } from "./layout-shift.mjs";

const contract = (more = {}) => ({
  name: "a press",
  stay: ["#use", "#random"],
  action: async () => {},
  reached: { refused: "true" },
  ...more,
});
const at = (x, y, width = 100, height = 44) => ({ box: [x, y, width, height], scroll: [0, 0] });
const BEFORE = [at(10, 300), at(120, 300)];
const record = (boxes, more = {}) => ({
  viewport: [360, 667],
  before: BEFORE,
  reads: [{ state: "refused", boxes }],
  entries: [],
  ...more,
});
// An entry whose one source holds the protected controls `holds` names by index.
const entry = (holds) => ({
  start: 30,
  value: 0.02,
  recentInput: true,
  sources: [{ node: "div[data-actions]", holds, from: [0, 280, 360, 60], to: [0, 300, 360, 60] }],
});

test("a protected box that changed fails without any entry, naming the control, the change and both boxes", () => {
  assert.deepEqual(layoutFaults(contract(), record(BEFORE)), []);
  assert.deepEqual(layoutFaults(contract(), record([at(10, 320), at(120, 300)])), [
    '#use changed at "refused": y +20 (box 10, 300, 100, 44 → 10, 320, 100, 44, scroll 0, 0 → 0, 0)',
  ]);
});

test("a protected control that is missing or matched twice fails, as does a state not reached or held already", () => {
  assert.deepEqual(layoutFaults(contract(), record([{ count: 0 }, { count: 2 }])), [
    '#use matches 0 elements at "refused"',
    '#random matches 2 elements at "refused"',
  ]);
  assert.match(
    layoutFaults(contract(), record([], { reads: [], unreached: "refused" })).join(),
    /^"refused" was not reached/u,
  );
  assert.deepEqual(layoutFaults(contract(), record([], { reads: [], heldBefore: "refused" })), [
    '"refused" held before the action',
  ]);
});

test("an entry that moved a protected control fails though its box is back; others fail only where no entry is allowed", () => {
  assert.match(
    layoutFaults(contract(), record(BEFORE, { entries: [entry([0])] })).join(),
    /^a layout-shift entry of 0\.02 at 30 ms after input moved div\[data-actions\] \(holding #use\)$/u,
  );
  assert.deepEqual(layoutFaults(contract(), record(BEFORE, { entries: [entry([])] })), []);
  assert.equal(
    layoutFaults(contract({ shifts: "none" }), record(BEFORE, { entries: [entry([])] })).length,
    1,
  );
});

test("a contract that allows a move is refused, naming the two ways to state one", () => {
  assert.throws(
    () =>
      checkedContract(contract({ allow: [{ control: "#use", reason: "the player moved it" }] })),
    /allow is no field: leave what moves on purpose out of stay, or give that move a window of its own/u,
  );
});
