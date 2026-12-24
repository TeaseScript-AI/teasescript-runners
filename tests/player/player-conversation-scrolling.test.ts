import assert from "node:assert/strict";
import test, { before } from "node:test";

import type { ConversationWindow } from "../../player/vue/src/transcript/conversationWindow.js";
import type * as Follow from "../../player/vue/src/transcript/conversationFollow.js";
import type * as Thumb from "../../player/vue/src/transcript/scrollThumb.js";
import { loadPlayerModule } from "../helpers/player-modules.js";

let createWindow: () => ConversationWindow;
let follow: Pick<typeof Follow, "readerAfterMove" | "showsReturn">;
let thumb: Pick<typeof Thumb, "thumbLength" | "thumbOffset" | "offsetFromPointer">;

before(async () => {
  const windowModule = await loadPlayerModule("player/vue/src/transcript/conversationWindow.ts");
  const followModule = await loadPlayerModule("player/vue/src/transcript/conversationFollow.ts");
  const thumbModule = await loadPlayerModule("player/vue/src/transcript/scrollThumb.ts");
  // EVIDENCE: validation: Vite loaded the real source modules; these are their exports.
  const Window = windowModule.ConversationWindow as new () => ConversationWindow;
  createWindow = () => new Window();
  follow = {
    // EVIDENCE: validation: Vite loaded the real source module; this is its export.
    readerAfterMove: followModule.readerAfterMove as typeof Follow.readerAfterMove,
    // EVIDENCE: validation: Vite loaded the real source module; this is its export.
    showsReturn: followModule.showsReturn as typeof Follow.showsReturn,
  };
  thumb = {
    // EVIDENCE: validation: Vite loaded the real source module; this is its export.
    thumbLength: thumbModule.thumbLength as typeof Thumb.thumbLength,
    // EVIDENCE: validation: Vite loaded the real source module; this is its export.
    thumbOffset: thumbModule.thumbOffset as typeof Thumb.thumbOffset,
    // EVIDENCE: validation: Vite loaded the real source module; this is its export.
    offsetFromPointer: thumbModule.offsetFromPointer as typeof Thumb.offsetFromPointer,
  };
});

const key = (position: number) => `row-${position}`;

/** The room rows `from` to `to` take, summed from each row's own height: the oracle for the window's running sums. */
function summed(rows: ConversationWindow, from: number, to: number) {
  let sum = 0;
  for (let position = from; position < to; position += 1) sum += rows.height(position);
  return sum;
}

function assertSums(rows: ConversationWindow, when: string) {
  assert.ok(Math.abs(rows.before - summed(rows, 0, rows.first)) < 1e-6, `before, ${when}`);
  assert.ok(Math.abs(rows.after - summed(rows, rows.last, rows.count)) < 1e-6, `after, ${when}`);
}

test("the room before and after the window stays the sum of the rows left out, whatever changes", () => {
  const rows = createWindow();
  rows.setRoom(480);
  rows.replaceFrom(0, 300, key);
  rows.atEnd();
  assertSums(rows, "at the end");
  // Rows measured in the window, then rows outside it (a point's rows Debug keeps mounted).
  for (let position = rows.first; position < rows.last; position += 1)
    rows.measured(position, key(position), 20 + (position % 7) * 11);
  rows.measured(3, key(3), 140);
  rows.measured(299, key(299), 33);
  assertSums(rows, "after measuring");
  for (const first of [0, 150, 17, 280, 280, 0]) {
    rows.setFirst(first);
    assertSums(rows, `with the window from ${first}`);
  }
  // An update appends rows beyond the window, then an answer's row and its reply replace the last row.
  rows.setFirst(100);
  rows.replaceFrom(300, 340, key);
  rows.replaceFrom(339, 342, key);
  assertSums(rows, "after appends below the window");
  rows.reset(200, (position) => key(position * 2));
  assertSums(rows, "after a reset");
});

test("a row keeps its measured height by its key, as a reset counts it again", () => {
  const rows = createWindow();
  rows.setRoom(480);
  rows.replaceFrom(0, 10, key);
  rows.measured(4, key(4), 123);
  // Row 3 removed: row 4 now stands at position 3.
  rows.reset(9, (position) => key(position < 3 ? position : position + 1));
  assert.equal(rows.height(3), 123);
  assert.equal(rows.height(2), rows.height(0));
});

test("each offset maps to the row drawn there, and each row's top to that row", () => {
  const rows = createWindow();
  rows.setRoom(320);
  rows.replaceFrom(0, 120, key);
  rows.setFirst(60);
  for (let position = rows.first; position < rows.last; position += 1)
    rows.measured(position, key(position), 18 + (position % 5) * 9);
  for (let position = 0; position < rows.count; position += 1) {
    const top = rows.offsetOf(position);
    assert.equal(rows.positionAt(top), position, `the top of row ${position}`);
    assert.equal(
      rows.positionAt(top + rows.height(position) - 0.5),
      position,
      `the bottom of row ${position}`,
    );
    assert.ok(Math.abs(top - summed(rows, 0, position)) < 1e-6, `row ${position}'s top`);
  }
  assert.equal(rows.positionAt(-50), 0);
  assert.equal(rows.positionAt(1e9), rows.count - 1);
});

test("the window holds the view in rows as short as the shortest counted, 32 px at first and 8 px at least, and ten spare rows", () => {
  const rows = createWindow();
  rows.setRoom(480);
  rows.replaceFrom(0, 1000, key);
  assert.equal(rows.capacity, Math.ceil(480 / 32) + 10);
  rows.around(500);
  assert.equal(rows.first, 495);
  rows.measured(500, key(500), 20);
  assert.equal(rows.capacity, Math.ceil(480 / 20) + 10);
  rows.measured(501, key(501), 1);
  assert.equal(rows.capacity, Math.ceil(480 / 8) + 10);
  rows.atEnd();
  assert.equal(rows.last, 1000);
  // Covered: two rows mounted beyond each edge of the view, or the list's own edge.
  rows.around(500);
  assert.equal(rows.covers(497, rows.last - 3), true);
  assert.equal(rows.covers(496, rows.last - 3), false);
  assert.equal(rows.covers(497, rows.last - 2), false);
  rows.setFirst(0);
  assert.equal(rows.covers(0, 3), true);
  // A view that travels gets the spare rows ahead of it once fewer than half are left there.
  rows.around(500);
  rows.ahead(505, 520, 1);
  assert.equal(rows.first, 495);
  rows.ahead(540, 555, 1);
  assert.equal(rows.first, 538);
  rows.ahead(540, 555, -1);
  assert.equal(rows.last, 561);
  // Toward the end only as far as two rows above the view's top stay mounted.
  rows.towardEnd(540);
  assert.equal(rows.first, 538);
  rows.towardEnd(990);
  assert.equal(rows.last, 1000);
});

test("the player's travel decides the reader: none keeps it, back beyond the latest region reads, into it follows", () => {
  const { readerAfterMove } = follow;
  // No travel, or less than half a pixel of it, keeps either reader.
  assert.equal(readerAfterMove("following", 1000, 999.75, 1000), "following");
  assert.equal(readerAfterMove("reading", 1000, 1000, 1000), "reading");
  // Back within the latest region still follows; beyond it reads, also in steps smaller than the region.
  assert.equal(readerAfterMove("following", 1000, 990, 1000), "following");
  assert.equal(readerAfterMove("following", 990, 970, 1000), "reading");
  // Down into the latest region of the landing's range follows, also past that range's end; short of it keeps.
  assert.equal(readerAfterMove("reading", 900, 980, 1000), "following");
  assert.equal(readerAfterMove("reading", 920, 1100, 1000), "following");
  assert.equal(readerAfterMove("reading", 900, 975, 1000), "reading");
  assert.equal(readerAfterMove("following", 400, 500, 1000), "following");
  // A bounce past the top, as of a follower whose history fits the view, is no travel.
  assert.equal(readerAfterMove("following", 0, -30, 0), "following");
});

test("Return to latest shows only at rest and away from the end", () => {
  const { showsReturn } = follow;
  assert.equal(showsReturn(2000, 480, false), true);
  assert.equal(showsReturn(0, 480, false), false);
  assert.equal(showsReturn(2000, 480, true), false);
});

test("the thumb is Reka's: at least 18 px, linear in the offset, and a drag puts the offset back where it was", () => {
  const { thumbLength, thumbOffset, offsetFromPointer } = thumb;
  const sizes = { content: 4000, view: 400, track: 304, padding: 2 };
  assert.equal(thumbLength(sizes), 30);
  assert.equal(thumbLength({ ...sizes, content: 40_000 }), 18);
  assert.equal(thumbOffset(0, sizes), 0);
  assert.equal(thumbOffset(3600, sizes), 270);
  assert.equal(thumbOffset(9000, sizes), 270);
  assert.equal(thumbOffset(1800, sizes), 135);
  assert.ok(Math.abs(offsetFromPointer(2 + thumbOffset(900, sizes) + 10, 10, sizes) - 900) < 1e-6);
  // A press on the track puts the thumb's middle under the pointer.
  assert.ok(Math.abs(offsetFromPointer(2 + 15, 0, sizes)) < 1e-6);
  assert.ok(Math.abs(offsetFromPointer(302 - 15, 0, sizes) - 3600) < 1e-6);
});
