import { validSessionTime } from "../../../src/runtime/snapshot/state.js";
import { resumedAction } from "../../../src/runtime/actions/interrupts.js";
import { interactionDeadlineMs } from "../../../src/runtime/actions/model.js";
import {
  crossingDueMs,
  type MediaBlockRead,
  type MediaCore,
  mediaSampleReaches,
} from "../../../src/runtime/background/media.js";
import { validateObservation } from "../../../src/runtime/operations/observe-time.js";
import {
  type RuntimeBlockWork,
  runtimeBlockWork,
} from "../../../src/runtime/operations/timed-work.js";
import type { PlayView } from "./play.js";
import type { MediaProgressReport } from "./generated-side.js";

// The host sample of the play's due step (plan 2 of #4448 and #4464, design round 2's steps 1, 2 and 4): when to
// observe, at 1× from each medium's last sample, so that the first block the runtime's read names is reached.

/**
 * The due step's observation for `view`, or `null`: none while a random draw is pending (the host's first refusal);
 * else the sample `dueSample` chooses after the observed time, at most `boundMs` and before the presented and the parked
 * ask's timeouts, with the 1× report of every running, loaded medium; and the count of unresolved windows. A choice the
 * runtime's checks of the sample refuse throws: it is never sent or replaced.
 */
export function chooseDueSample(
  view: PlayView,
  boundMs: number,
): {
  readonly operation: { readonly nowMs: number; readonly reports: MediaProgressReport[] } | null;
  readonly unresolved: number;
} {
  if (view.randomDraw !== null) return { operation: null, unresolved: 0 };
  const cutoffs: number[] = [];
  const action = view.foregroundAction;
  const own = action?.kind === "interaction" ? interactionDeadlineMs(action) : null;
  if (own !== null) cutoffs.push(own);
  for (const { suspendedAction: parked, startedAtMs } of view.interruptions) {
    if (parked?.kind !== "interaction") continue;
    const resumed = resumedAction(parked, view.currentSessionTimeMs - startedAtMs);
    const parkedCutoff = resumed.kind === "interaction" ? interactionDeadlineMs(resumed) : null;
    if (parkedCutoff !== null) cutoffs.push(parkedCutoff);
  }
  const media: MediaCore[] = [];
  for (const pending of view.backgroundActions)
    if (pending.kind === "media" && pending.media.state === "running" && pending.media.loaded)
      media.push(pending.media);
  const observed = view.observedSessionTimeMs;
  const window = sampleWindow(observed, boundMs, cutoffs, media);
  if (window === null) return { operation: null, unresolved: 0 };
  const { sample, unresolved } = dueSample(runtimeBlockWork(view), window, observed);
  if (sample === null) return { operation: null, unresolved };
  const reports = batchAt(media, sample.atMs);
  const work = sample.work;
  if (work.kind === "media" && work.read.kind === "block") {
    const report = reports.find(({ mediaId }) => mediaId === work.media.mediaId)!;
    if (!mediaSampleReaches(work.media, work.read, sample.atMs, report.progressMs))
      throw new Error("The runtime does not confirm the due sample it was chosen for.");
  }
  if (validateObservation(sample.atMs, reports).kind !== "valid")
    throw new Error("The runtime refuses the due sample's observation.");
  return { operation: { nowMs: sample.atMs, reports }, unresolved };
}

/** The times a sample may take, both edges included; strict edges are already the next double inside. */
interface SampleWindow {
  readonly fromMs: number;
  readonly toMs: number;
}

/** The chosen sample, or `null`; and how many block-producing works the rule left without a sample (unresolved). */
interface DueSample {
  readonly sample: { readonly atMs: number; readonly work: RuntimeBlockWork } | null;
  readonly unresolved: number;
}

/**
 * The window after `observedMs`, at most `boundMs`, strictly before each cutoff, in the host's time range, clipped where
 * every report of `media`'s 1× batch is still valid; `null` when it holds no time.
 */
function sampleWindow(
  observedMs: number,
  boundMs: number,
  cutoffsMs: readonly number[],
  media: readonly MediaCore[],
): SampleWindow | null {
  const fromMs = nextDouble(observedMs, 1n);
  let toMs = Math.min(boundMs, Number.MAX_SAFE_INTEGER);
  for (const cutoff of cutoffsMs) toMs = Math.min(toMs, nextDouble(cutoff, -1n));
  const valid = (atMs: number): boolean =>
    media.every((item) => validSessionTime(progressAt1x(item, atMs)));
  if (fromMs > toMs || !valid(fromMs)) return null;
  // Each report grows with time, so the valid times are an initial run of the window.
  return {
    fromMs,
    toMs: valid(toMs)
      ? toMs
      : nextDouble(
          firstTime(fromMs, toMs, (atMs) => !valid(atMs)),
          -1n,
        ),
  };
}

/**
 * The least sample over `work` in `window`: a timer's deadline, or a medium's first time `L` at which its report meets
 * what its read needs when the runtime's crossing confirms there, else the whole millisecond after `L` when admitted,
 * else none and one unresolved window. Media whose read is covered by `observedMs` belong to catch-up. While a medium's
 * read is `passLimit`, no sample is sent, and a winner it withholds is one more unresolved window (#4487).
 */
function dueSample(
  work: readonly RuntimeBlockWork[],
  window: SampleWindow,
  observedMs: number,
): DueSample {
  let sample: DueSample["sample"] = null;
  let unresolved = 0;
  let passLimit = false;
  for (const item of work) {
    let atMs: number | null;
    if (item.kind === "timer") {
      atMs =
        item.deadlineMs >= window.fromMs && item.deadlineMs <= window.toMs ? item.deadlineMs : null;
    } else if (item.read.kind === "passLimit") {
      unresolved += 1;
      passLimit = true;
      atMs = null;
    } else {
      const media = mediaSample(item.media, item.read, window, observedMs);
      if (media === "unresolved") unresolved += 1;
      atMs = typeof media === "number" ? media : null;
    }
    if (atMs !== null && (sample === null || atMs < sample.atMs)) sample = { atMs, work: item };
  }
  if (passLimit && sample !== null) return { sample: null, unresolved: unresolved + 1 };
  return { sample, unresolved };
}

/** A medium's sample under design round 2's steps 1 and 2, `null` without one, or `"unresolved"`. */
function mediaSample(
  media: MediaCore,
  read: Extract<MediaBlockRead, { readonly kind: "block" }>,
  window: SampleWindow,
  observedMs: number,
): number | "unresolved" | null {
  const { publishedMs, neededProgressMs, strict, crossingMs } = read;
  if (neededProgressMs === null && publishedMs !== null && publishedMs <= observedMs) return null;
  const fromMs = Math.max(window.fromMs, publishedMs ?? 0);
  if (fromMs > window.toMs) return null;
  const meets = (atMs: number): boolean => {
    if (neededProgressMs === null) return true;
    const progressMs = progressAt1x(media, atMs);
    return strict ? progressMs > neededProgressMs : progressMs >= neededProgressMs;
  };
  if (!meets(window.toMs)) return null;
  const lowerMs = meets(fromMs) ? fromMs : firstTime(fromMs, window.toMs, meets);
  const last = media.points.at(-1)!;
  if (
    crossingMs === null ||
    crossingDueMs(last, { atMs: lowerMs, progressMs: progressAt1x(media, lowerMs) }, crossingMs) <=
      lowerMs
  )
    return lowerMs;
  const wholeMs = Math.floor(lowerMs) + 1;
  return wholeMs <= window.toMs ? wholeMs : "unresolved";
}

/** The 1× batch at `atMs` for `media`: each report `q + (t − a)` from its last sample `(a, q)`, as Debug reports. */
function batchAt(media: readonly MediaCore[], atMs: number): MediaProgressReport[] {
  return media.map((item) => ({
    mediaId: item.mediaId,
    segment: item.segment,
    progressMs: progressAt1x(item, atMs),
  }));
}

function progressAt1x(media: MediaCore, atMs: number): number {
  const last = media.points.at(-1)!;
  return last.progressMs + (atMs - last.atMs);
}

/** The first time in `[fromMs, toMs]` where `holds` turns true, given it is false at `fromMs` and true at `toMs`. */
function firstTime(fromMs: number, toMs: number, holds: (atMs: number) => boolean): number {
  let low = bitsOf(fromMs);
  let high = bitsOf(toMs);
  while (high - low > 1n) {
    const middle = low + (high - low) / 2n;
    if (holds(doubleOf(middle))) high = middle;
    else low = middle;
  }
  return doubleOf(high);
}

/** The double `steps` places from a non-negative `value` in their order; one below zero stays zero. */
function nextDouble(value: number, steps: bigint): number {
  const bits = bitsOf(value) + steps;
  return bits < 0n ? 0 : doubleOf(bits);
}

function bitsOf(value: number): bigint {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigUint64(0);
}

function doubleOf(bits: bigint): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}
