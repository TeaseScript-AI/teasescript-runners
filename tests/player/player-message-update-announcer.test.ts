import assert from "node:assert/strict";
import test from "node:test";

import { MessageUpdateAnnouncer } from "../../player/presentation/message-update-announcer.js";

/**
 * An announcer on a manual clock: `advance` runs the scheduled flushes that come due. Messages of one ten, such as 10
 * and 11, show in one group.
 */
function announcer() {
  let now = 0;
  let scheduled: { at: number; callback: () => void } | null = null;
  const spoken: [number, string][] = [];
  const subject = new MessageUpdateAnnouncer({
    now: () => now,
    schedule: (callback, delayMs) => {
      const entry = { at: now + delayMs, callback };
      scheduled = entry;
      return () => {
        if (scheduled === entry) scheduled = null;
      };
    },
    announce: (text) => spoken.push([now, text]),
    sameGroup: (heard, id) => Math.floor(heard / 10) === Math.floor(id / 10),
  });
  const advance = (to: number) => {
    while (scheduled !== null && scheduled.at <= to) {
      const due: { at: number; callback: () => void } = scheduled;
      scheduled = null;
      now = due.at;
      due.callback();
    }
    now = to;
  };
  return { subject, spoken, advance, pending: () => scheduled !== null };
}

test("changes of one message coalesce to the latest text, at most once per five seconds", () => {
  const { subject, spoken, advance } = announcer();
  subject.update(1, "Vera", "Strokes: 0", "Strokes: 1");
  subject.update(1, "Vera", "Strokes: 1", "Strokes: 2");
  advance(0);
  for (let count = 3; count <= 20; count += 1) {
    advance((count - 2) * 500);
    subject.update(1, "Vera", `Strokes: ${count - 1}`, `Strokes: ${count}`);
  }
  // The trailing value is spoken once the message may be spoken again, also after the burst ends.
  advance(60_000);
  assert.deepEqual(spoken, [
    [0, "Vera: Strokes: 2"],
    [5_000, "Vera: Strokes: 11"],
    [10_000, "Vera: Strokes: 20"],
  ]);
});

test("a busy message does not hold back another one, and each keeps its place in line", () => {
  const { subject, spoken, advance } = announcer();
  subject.update(1, "Vera", "a0", "a1");
  subject.update(2, "Coach", "b0", "b1");
  subject.update(1, "Vera", "a1", "a2");
  advance(0);
  advance(1_000);
  subject.update(1, "Vera", "a2", "a3");
  subject.update(2, "Coach", "b1", "b2");
  advance(10_000);
  assert.deepEqual(spoken, [
    [0, "Vera: a2"],
    [1_000, "Coach: b1"],
    [5_000, "Vera: a3"],
    [6_000, "Coach: b2"],
  ]);
});

test("a message that may be spoken now is not held back by another one's wait", () => {
  const { subject, spoken, advance } = announcer();
  advance(100);
  subject.update(1, "Vera", "a0", "a1");
  advance(100);
  advance(200);
  subject.update(1, "Vera", "a1", "a2");
  advance(1_100);
  subject.update(2, "Coach", "b0", "b1");
  advance(10_000);
  assert.deepEqual(spoken, [
    [100, "Vera: a1"],
    [1_100, "Coach: b1"],
    [5_100, "Vera: a2"],
  ]);
});

test("a change back to the text last seen, or one that keeps the visible text, is not spoken", () => {
  const { subject, spoken, advance, pending } = announcer();
  subject.update(1, "Vera", "Waiting", "Waiting.");
  subject.update(1, "Vera", "Waiting.", "Waiting");
  subject.update(2, "Vera", "Ready", "Ready");
  advance(10_000);
  assert.deepEqual(spoken, []);
  assert.equal(pending(), false);
  subject.update(2, "Vera", "Ready", "");
  advance(20_000);
  assert.deepEqual(spoken, [[10_000, "Vera: message cleared"]]);
});

test("a removal is spoken as such, also after a change of the same message that is still queued", () => {
  const { subject, spoken, advance } = announcer();
  subject.update(1, "Vera", "Waiting", "Waiting.");
  subject.update(1, "Vera", "Waiting", null);
  subject.update(2, "Vera", "Ready", null);
  advance(10_000);
  assert.deepEqual(spoken, [
    [0, "Vera: message removed"],
    [1_000, "Vera: message removed"],
  ]);
});

test("reset forgets every change and cancels the next announcement", () => {
  const { subject, spoken, advance, pending } = announcer();
  subject.update(1, "Vera", "a", "b");
  subject.reset();
  assert.equal(pending(), false);
  advance(10_000);
  assert.deepEqual(spoken, []);
});

test("new messages that wait are spoken in one go, named where a group begins and closed where another follows", () => {
  const { subject, spoken, advance } = announcer();
  subject.add(11, "Vera", "Stand up");
  subject.add(12, "Vera", 'Say "yes."');
  subject.add(13, "Vera", "a belt\na rope");
  subject.add(24, "You", "I promise it");
  advance(100);
  // The group goes on over two announcements, until a change is heard in between.
  subject.add(35, "Coach", "One");
  advance(1_100);
  subject.add(36, "Coach", "Two");
  subject.update(9, "Vera", "Strokes: 1", "Strokes: 2\nRest");
  advance(3_500);
  subject.add(37, "Coach", "Three");
  advance(10_000);
  assert.deepEqual(spoken, [
    [0, 'Vera: Stand up. Say "yes." a belt. a rope. You: I promise it'],
    [1_000, "Coach: One"],
    [2_000, "Two"],
    [3_000, "Vera: Strokes: 2. Rest"],
    [4_000, "Coach: Three"],
  ]);
});

test("a new message that changes before its turn is spoken once as it is then, and one that is removed or empty not at all", () => {
  const { subject, spoken, advance, pending } = announcer();
  subject.add(11, "Vera", "Strokes: 0");
  subject.add(12, "Vera", "Never mind.");
  subject.add(23, "Coach", "");
  subject.update(11, "Vera", "Strokes: 0", "Strokes: 1");
  subject.update(12, "Vera", "Never mind.", null);
  advance(4_000);
  assert.equal(pending(), false);
  subject.update(11, "Vera", "Strokes: 1", "Strokes: 2");
  advance(20_000);
  assert.deepEqual(spoken, [
    [0, "Vera: Strokes: 1"],
    [5_000, "Vera: Strokes: 2"],
  ]);
});

test("nothing is spoken in a quiet time, which a later call makes longer or ends", () => {
  const { subject, spoken, advance } = announcer();
  subject.quietUntil(1_500);
  subject.add(11, "Vera", "Sit up.");
  subject.update(2, "Coach", "a", "b");
  advance(1_400);
  subject.quietUntil(2_900);
  advance(2_900);
  subject.quietUntil(9_000);
  advance(5_000);
  subject.quietUntil(Number.NEGATIVE_INFINITY);
  advance(5_000);
  assert.deepEqual(spoken, [
    [2_900, "Vera: Sit up."],
    [5_000, "Coach: b"],
  ]);
});
