import assert from "node:assert/strict";
import test, { before } from "node:test";
import { DRIVERS, loadDrivers, type PostEntry } from "../helpers/player/post-order-drivers.js";

/*
 * The production post order of a Start and a Continue: every request the real composable posts, in order, on a
 * Worker. Against the order before them, these drivers differed only by the
 * lock preload's `planMetadata`.
 */

before(loadDrivers);

const text = (posts: readonly PostEntry[]) =>
  posts.map(([op, session]) => (session === null ? op : `${op}@${session}`));

test("a hosted script's Start posts its preparation, its start, the lock preload's metadata read, then its keep", async (context) => {
  assert.deepEqual(text(await DRIVERS["hosted Start, Debug off"](context)), [
    "prepare",
    "start",
    "planMetadata",
    "captureKeep",
  ]);
});

test("with Debug on, a hosted script's Start posts what it posts with Debug off, and once whether its plan has a debug form: Debug asks for no trace and no random draws", async (context) => {
  assert.deepEqual(text(await DRIVERS["hosted Start, Debug on"](context)), [
    "prepare",
    "loadDebugForm",
    "start",
    "planMetadata",
    "captureKeep",
  ]);
});

test("Continue of a kept session restores it, records it, continues it, then reads its plan's metadata and keeps it", async (context) => {
  assert.deepEqual(text(await DRIVERS["Continue of a kept session"](context)), [
    "prepare",
    "restoreKept",
    "beginRecording@s1",
    "continue@s1",
    "planMetadata",
    "captureKeep",
  ]);
});
