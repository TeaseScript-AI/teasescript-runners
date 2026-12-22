// When each frame of a clip, and of a pair of clips side by side, shows: the clips' times, apart from the browser.

/** A clip starts this long before its play's first input, so that each clip's input comes at the same moment. */
export const LEAD_MS = 500;

// The first frame at least this long after the last key frame is a key frame, so that a player seeks within about a
// second.
const KEY_EVERY_MS = 1_000;

// A pair's frames per second, and how often a clip's last frame repeats until its end: Chromium's player ends a clip at
// its last frame, not at the file's duration, so a still tail would not play.
const FPS = 30;

/**
 * The frames of a clip that starts at `start` and ends at `end` (ms on one clock), from `captured`, each `{ at, data }`
 * in the order it was painted: the one showing at `start` (the last before it, else the first) opens the clip at 0,
 * those painted before `end` follow at their whole milliseconds from `start`, each at least 1 ms after the one before,
 * and the last repeats each 1/`FPS` s until `end`; each is `key` as `KEY_EVERY_MS` says. Returns `{ frames, duration }`.
 */
export function clipFrames(captured, start, end) {
  if (captured.length === 0) throw new Error("The page painted no frame");
  const before = captured.findLastIndex(({ at }) => at <= start);
  const [first, ...rest] = captured.slice(Math.max(before, 0));
  const frames = [{ at: 0, key: true, data: first.data }];
  let keyAt = 0;
  const add = (shown, data) => {
    const key = shown - keyAt >= KEY_EVERY_MS;
    if (key) keyAt = shown;
    frames.push({ at: shown, key, data });
  };
  for (const { at, data } of rest) {
    if (at >= end) break;
    add(Math.max(frames.at(-1).at + 1, Math.round(at - start)), data);
  }
  const duration = Math.max(Math.round(end - start), frames.at(-1).at + 1);
  const { at: last, data } = frames.at(-1);
  for (let index = 1; last + Math.round((index * 1000) / FPS) < duration; index++)
    add(last + Math.round((index * 1000) / FPS), data);
  return { frames, duration };
}

/**
 * The frames of a pair of clips lasting `durations` ms, both from 0: one each 1/`FPS` s, one where the shorter ends and
 * one at the longer's last millisecond, each `{ at, key, sides }`, a side `{ at, held }`: the clip's time it shows, and
 * whether that clip has ended, so that it holds its last frame. Returns `{ steps, duration }`.
 */
export function pairPlan(durations) {
  const duration = Math.max(...durations);
  const keys = new Set();
  for (let index = 0; Math.round((index * 1000) / FPS) < duration; index += FPS)
    keys.add(Math.round((index * 1000) / FPS));
  const times = new Set([duration - 1, ...durations.filter((length) => length < duration)]);
  for (let index = 0; Math.round((index * 1000) / FPS) < duration; index++)
    times.add(Math.round((index * 1000) / FPS));
  const steps = [...times]
    .sort((one, other) => one - other)
    .map((at) => ({
      at,
      key: keys.has(at),
      sides: durations.map((length) => ({ at: Math.min(at, length - 1), held: at >= length })),
    }));
  return { steps, duration };
}

/** A pair side's caption: its label, and once its clip has ended, that it holds its last frame. */
export function pairCaption(label, duration, held) {
  return held ? `${label} · ended at ${(duration / 1000).toFixed(1)} s, last frame held` : label;
}
