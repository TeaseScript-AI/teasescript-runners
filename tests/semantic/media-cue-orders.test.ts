import assert from "node:assert/strict";
import test from "node:test";
import { pointsOf } from "../../src/block-runs.js";
import {
  commitMediaEvent,
  loadMedia,
  type MediaCore,
  nextMediaEvent,
  type RuntimeMediaRepeatSnapshot,
  seekMedia,
} from "../../src/runtime/background/media.js";

interface Cue {
  readonly kind: "at" | "beforeEnd";
  readonly offsetMs: number;
  /** Whether the script writes the length out, so that the compiler knows it. */
  readonly written: boolean;
}

/** The blocks that the runtime queues together, one set after another, in a clip of `clipMs`; the finish is the last. */
function played(
  cues: readonly Cue[],
  repeat: RuntimeMediaRepeatSnapshot,
  startAtMs: number,
  clipMs: number,
  seek: number | null,
): string[] {
  const media: MediaCore = {
    mediaId: 1,
    media: "audio",
    source: "a.mp3",
    state: "running",
    loaded: false,
    durationMs: null,
    startAtMs,
    endAtMs: null,
    volume: 1,
    repeat,
    cues: cues.map((cue, functionId) => ({ ...cue, functionId })),
    finishFunctionId: cues.length,
    segment: 1,
    committedProgressMs: 0,
    positionMs: 0,
    elapsedMs: 0,
    passesCompleted: 0,
    segmentPositionMs: 0,
    segmentPasses: 0,
    segmentElapsedMs: 0,
    startCuesPending: false,
    points: [],
  };
  loadMedia(media, clipMs, 0);
  const order: string[] = [];
  for (let step = 0; step < 12; step += 1) {
    if (step === 1 && seek !== null) seekMedia(media, seek, 0, "position");
    const event = nextMediaEvent(media);
    if (event === null) break;
    const { cueFunctionIds, finished } = commitMediaEvent(media, event);
    const now = finished ? [...cueFunctionIds, cues.length] : cueFunctionIds;
    if (now.length > 0) order.push(now.join());
  }
  return order;
}

test("the checks know every order in which the cues and the finish of a media come due", () => {
  const at = (offsetMs: number, written = true): Cue => ({ kind: "at", offsetMs, written });
  const beforeEnd = (offsetMs: number): Cue => ({ kind: "beforeEnd", offsetMs, written: true });
  const once: RuntimeMediaRepeatSnapshot = { kind: "once" };
  const short: RuntimeMediaRepeatSnapshot = { kind: "budget", milliseconds: 3 };
  // In a clip of 5 ms, the last number is where the script seeks to after the first start.
  for (const [cues, repeat, startAtMs, seek, starts] of [
    [[at(2), at(5), beforeEnd(0)], once, 0, null, ["0", "1,2,3"]],
    [[at(0), at(5)], once, 2, null, ["1,2"]],
    [[at(9), beforeEnd(4), at(3)], once, 0, null, ["1", "2", "3"]],
    [[at(2), at(2, false), beforeEnd(3)], once, 0, null, ["0,1,2", "3"]],
    [[at(2), beforeEnd(0)], once, 0, 0, ["0", "0", "1,2"]],
    [[at(2), beforeEnd(0)], { kind: "count", passes: 2 }, 0, null, ["0", "1", "0", "1,2"]],
    [[beforeEnd(0)], short, 0, null, ["1"]],
    [[at(3), beforeEnd(0)], short, 0, null, ["0,2"]],
  ] as const) {
    const order = played(cues, repeat, startAtMs, 5, seek);
    assert.deepEqual(order, starts);
    const media = {
      blocks: [
        ...cues.map(({ kind, offsetMs, written }, start) => ({
          start,
          point: { kind, length: written ? offsetMs : null },
        })),
        { start: cues.length, point: { kind: "finish" as const, length: null } },
      ],
      again: repeat !== once || seek !== null,
      startsLate: startAtMs > 0,
      stopsShort: repeat === short,
    };
    let lefts: (readonly number[])[] = [[...media.blocks.keys()]];
    for (const now of order)
      lefts = lefts
        .filter((left) => left.length > 0)
        .flatMap((left) => [...pointsOf(media, left, () => undefined)])
        .flatMap((point) => (point.now.join() === now ? [point.later] : []));
    assert.ok(lefts.length > 0, JSON.stringify({ cues, repeat, startAtMs, seek, order }));
  }
});
