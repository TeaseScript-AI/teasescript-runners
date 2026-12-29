// Which saves thinning drops (#3040 comments 68184, 81737 and 94112): by the work a seek would then replay, as the
// recorded work estimates it, the older half first, each session's first save kept. Each expected list was worked out
// by hand from the rule's text.

import assert from "node:assert/strict";
import test from "node:test";

import { HeldText } from "../../player/persistence/debug-recording/held-text.js";
import { type HeldSave, thinned } from "../../player/persistence/debug-recording/thinning.js";

/**
 * Saves of one session at rows 10, 20, …, 100 units each, the first with no work before it and each other `gaps[i]`,
 * none following a request of its own work.
 */
const saves = (gaps: readonly number[]): HeldSave[] => {
  let position = 0;
  return [0, ...gaps].map((gap, index) => ({
    descriptor: 10 * (index + 1),
    session: "s",
    units: 100,
    position: (position += gap),
    closing: 0,
  }));
};

/** `thinned` asked for `excess` units: what it drops and frees. */
const thin = (held: readonly HeldSave[], excess: number) => {
  const { drop, freed } = thinned(held, excess, excess);
  return { drop: drop.map((save) => save.descriptor), freed };
};

test("with equal work, the oldest candidates go, never two neighbours while another costs less", () => {
  // Candidates S1..S4 cost 2 each: S1 goes; then S2 costs 3 and S3 2, so S3 goes.
  assert.deepEqual(thin(saves([1, 1, 1, 1, 1, 1, 1, 1]), 150), { drop: [20, 40], freed: 200 });
});

test("the save whose removal leaves the least work goes first, the older on a tie", () => {
  // S1..S4 cost 20, 11, 2, 11: S3 goes; then S2 and S4 cost 12 each, and S2 is older.
  assert.deepEqual(thin(saves([10, 10, 1, 1, 10, 10, 10, 10]), 150), {
    drop: [40, 30],
    freed: 200,
  });
});

test("a save's cost leaves out the request the save after it follows, which no seek before that save replays", () => {
  // A at Start; B after answer 1, C after answer 3, D after answer 5, the answers' work 8, 2, 100, 1, 2. Without B a seek
  // replays answers 1 and 2 (10); without C, answers 2 to 4 (103): B goes. Their whole spans would weigh 110 and 105.
  const held: HeldSave[] = [
    { descriptor: 10, session: "s", units: 100, position: 0, closing: 0 },
    { descriptor: 20, session: "s", units: 100, position: 8, closing: 8 },
    { descriptor: 30, session: "s", units: 100, position: 110, closing: 100 },
    { descriptor: 40, session: "s", units: 100, position: 113, closing: 2 },
  ];
  assert.deepEqual(thin(held, 50), { drop: [20], freed: 100 });
});

test("each session's first save stays, and what is freed falls short once only first saves are left", () => {
  const held: HeldSave[] = [
    { descriptor: 10, session: "a", units: 100, position: 0, closing: 0 },
    { descriptor: 20, session: "b", units: 100, position: 0, closing: 0 },
    { descriptor: 30, session: "a", units: 100, position: 5, closing: 0 },
    { descriptor: 40, session: "b", units: 100, position: 5, closing: 0 },
    { descriptor: 50, session: "b", units: 100, position: 10, closing: 0 },
  ];
  // Round 1, of a1 and b1: b1 costs 10, a1 has none of its session after it; round 2, b2.
  assert.deepEqual(
    thinned(held, 1000, 300).drop.map((save) => save.descriptor),
    [40, 30, 50],
  );
});

test("the newest save is the last to go", () => {
  assert.deepEqual(thin(saves([1, 1]), 50), { drop: [20], freed: 100 });
});

test("a round takes only the older half, even where a newer save would cost less", () => {
  // S1..S4 cost 20, 20, 20, 11; S5 would cost 2 but is in the newer half.
  assert.deepEqual(thin(saves([10, 10, 10, 10, 1, 1, 1, 1]), 50), { drop: [50], freed: 100 });
});

/**
 * A recording's text of one save per entry, `[connection, session, work]`, each a descriptor of 100 units and a payload
 * that frees `PAYLOAD` units, or its stub where the entry's index is in `stubbed`, then `log` units of other rows, its
 * rows' numbers from after `first` saves' rows: what `HeldText` counts from rows in order.
 */
const PAYLOAD = 10_000;
type Entry = readonly [string, string, number];
function text(
  held: HeldText,
  entries: readonly Entry[],
  {
    log = 0,
    first = 0,
    stubbed = [],
  }: { readonly log?: number; readonly first?: number; readonly stubbed?: readonly number[] } = {},
) {
  entries.forEach(([connection, session, work], index) => {
    const descriptor = 2 * (first + index) + 1;
    held.add(
      { ordinal: descriptor, kind: "save", receipt: { connection }, session, work, closing: 0 },
      100,
    );
    const stub = { ordinal: descriptor + 1, kind: "thinned", descriptor };
    if (stubbed.includes(index)) held.add(stub, JSON.stringify(stub).length);
    else
      held.add(
        { ordinal: descriptor + 1, kind: "savePayload", descriptor },
        PAYLOAD + JSON.stringify(stub).length,
      );
  });
  held.add({ ordinal: 2 * (first + entries.length) + 1, kind: "request" }, log);
  return held;
}
const descriptors = (stubs: readonly { readonly descriptor: number }[]) =>
  stubs.map(({ descriptor }) => (descriptor + 1) / 2 - 1);
const equal = (count: number): Entry[] =>
  Array.from({ length: count }, (_, index) => ["c1", "s1", index === 0 ? 0 : 1] as const);

test("a Worker's sessions are told apart by connection: a Continue's first save on another connection stays", () => {
  // c1's s1 then c2's s1, as each host names its sessions from s1. Keyed by connection, the round is c1's 2nd and 3rd:
  // the 2nd costs 20, the 3rd has none after it, so the 2nd (index 1) goes; keyed by name alone, c2's first would.
  const held = text(new HeldText(), [
    ["c1", "s1", 0],
    ["c1", "s1", 10],
    ["c1", "s1", 10],
    ["c2", "s1", 0],
    ["c2", "s1", 1],
    ["c2", "s1", 10],
  ]);
  // One unit over a budget of six payloads and a little: an eighth below asks for less than one payload.
  const { stubs } = held.fit(1, held.units);
  assert.deepEqual(descriptors(stubs), [1]);
});

test("a later pass weighs the saves a pass left by the work since the save before, the saves it dropped included, live and read back alike", () => {
  // Pass 1 drops S1 and S3, as the rule's first case; pass 2's round is S2, S4, S5, costing 4, 3, 2 by position: S5
  // goes, then S2 and S4 cost 4 each and S2 is older. The same rows read back, stubs in place, weigh alike.
  const live = text(new HeldText(), equal(9));
  const budget = Math.floor((8 / 7) * (live.units - 1.5 * PAYLOAD));
  assert.deepEqual(descriptors(live.fit(0, budget).stubs), [1, 3]);
  const read = text(new HeldText(), equal(9), { stubbed: [1, 3] });
  assert.equal(read.units, live.units);
  for (const held of [live, read])
    assert.deepEqual(descriptors(held.fit(2 * PAYLOAD, budget).stubs), [5, 2]);
});

test("a session's newest save dropped leaves its work to the session's next save", () => {
  // S1's 100 dropped as the session's newest; then S2..S4 of 1 each. S2 now spans 101: without S2 a seek replays
  // 102, without S3 2, so S3 goes, live and read back alike.
  const entries: Entry[] = [
    ["c1", "s1", 0],
    ["c1", "s1", 100],
  ];
  const live = text(new HeldText(), entries);
  assert.deepEqual(descriptors(live.fit(1, live.units).stubs), [1]);
  const read = text(new HeldText(), entries, { stubbed: [1] });
  const later: Entry[] = [
    ["c1", "s1", 1],
    ["c1", "s1", 1],
    ["c1", "s1", 1],
  ];
  for (const held of [live, read]) {
    text(held, later, { first: 2 });
    assert.deepEqual(descriptors(held.fit(1, held.units).stubs), [3]);
  }
});

test("a payload that does not follow its descriptor makes no save to thin, and a cut at a descriptor none", () => {
  const held = new HeldText();
  held.add(
    { ordinal: 1, kind: "save", receipt: { connection: "c1" }, session: "s1", work: 0, closing: 0 },
    100,
  );
  held.add({ ordinal: 2, kind: "savePayload", descriptor: 1 }, PAYLOAD);
  held.add(
    { ordinal: 3, kind: "save", receipt: { connection: "c1" }, session: "s1", work: 1, closing: 0 },
    100,
  );
  held.add({ ordinal: 4, kind: "request" }, 100);
  held.add({ ordinal: 5, kind: "savePayload", descriptor: 3 }, PAYLOAD);
  held.add(
    { ordinal: 6, kind: "save", receipt: { connection: "c1" }, session: "s1", work: 1, closing: 0 },
    100,
  );
  assert.deepEqual(held.fit(1, held.units), { stubs: [], fits: false });
});

test("where the log leaves too little to thin to an eighth below, only what the row needs goes, the newest staying", () => {
  // A log of 100 payloads beside 9 saves: an eighth of the budget is more than the 8 saves that may go free, so only
  // half a payload is needed, and S1 goes.
  const held = text(new HeldText(), equal(9), { log: 100 * PAYLOAD });
  const fitted = held.fit(PAYLOAD / 2, held.units);
  assert.deepEqual(descriptors(fitted.stubs), [1]);
  assert.equal(fitted.fits, true);
});

test("where the saves that may go do not free even what the row needs, none goes", () => {
  const held = text(new HeldText(), equal(3));
  assert.deepEqual(held.fit(3 * PAYLOAD, held.units), { stubs: [], fits: false });
});
