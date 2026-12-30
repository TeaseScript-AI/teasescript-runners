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

/** The blocks that the runtime starts together, one after another, in a clip of `clipMs`; the finish is the last one. */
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

test("the checks know every order in which the runtime starts the cues and the finish of a media", () => {
  const single = (["at", "beforeEnd"] as const).flatMap((kind) =>
    [0, 2, 5].flatMap((offsetMs) =>
      [true, false].map((written): Cue => ({ kind, offsetMs, written })),
    ),
  );
  const lists = [[], ...single.map((cue) => [cue])];
  for (const one of single) for (const other of single) lists.push([one, other]);
  const repeats: [string, RuntimeMediaRepeatSnapshot][] = [
    ["once", { kind: "once" }],
    ["times", { kind: "count", passes: 2 }],
    ["indefinite", { kind: "indefinite" }],
    ...[3, 5, 8].map((milliseconds): [string, RuntimeMediaRepeatSnapshot] => [
      "value",
      { kind: "budget", milliseconds },
    ]),
  ];
  for (const cues of lists)
    for (const [plan, repeat] of repeats)
      for (const startAtMs of [0, 2])
        for (const seek of [null, 0, 9]) {
          const media = {
            blocks: [
              ...cues.map(({ kind, offsetMs, written }, start) => ({
                start,
                point: { kind, length: written ? offsetMs : null },
              })),
              { start: cues.length, point: { kind: "finish" as const, length: null } },
            ],
            again: plan !== "once" || seek !== null,
            startsLate: startAtMs > 0,
            stopsShort: plan === "value",
          };
          for (const clipMs of [5, 8]) {
            const order = played(cues, repeat, startAtMs, clipMs, seek);
            let lefts: (readonly number[])[] = [[...media.blocks.keys()]];
            for (const now of order)
              lefts = lefts
                .filter((left) => left.length > 0)
                .flatMap((left) => [...pointsOf(media, left, () => undefined)])
                .flatMap((point) => (point.now.join() === now ? [point.later] : []));
            assert.ok(
              lefts.length > 0,
              JSON.stringify({ cues, repeat, startAtMs, clipMs, seek, order }),
            );
          }
        }
});
