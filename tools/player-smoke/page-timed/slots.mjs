// Missed frame-callback slots of a turn the page timed with its frame loop (`pass.mjs --frames`; #5473), as its play was
// made (`pass.mjs`: no debugger on the phone's plain play, a DevTools session for a dry play's touches, tracing attached
// for a traced one). What was shown on screen is not known from them: a frame whose callback ran may not be presented.

const INTERVAL = 1000 / 60;

/**
 * A turn's missed callback slots in the 500 ms after its release, in 60 Hz frames: `interior`, between its callbacks;
 * `whole`, also from the frame current at the release (`frameBefore`, or `frameDown` where `frameBefore` lies after the
 * release) and to the first callback past the window; `bracketed`, whether stamps lie on both sides of the window.
 */
export function missedSlots(turn) {
  const from = turn.release;
  const to = from + 500;
  const inside = (turn.frames ?? []).filter((time) => time >= from && time <= to);
  const interior = inside
    .slice(1)
    .reduce((sum, time, i) => sum + Math.max(0, Math.round((time - inside[i]) / INTERVAL) - 1), 0);
  const down =
    turn.frameDown != null &&
    turn.frameDown <= from &&
    (turn.frameBefore == null || turn.frameBefore > from)
      ? [turn.frameDown]
      : [];
  const frames = [
    ...down,
    ...(turn.frameBefore != null ? [turn.frameBefore] : []),
    ...(turn.frames ?? []),
  ];
  let whole = 0;
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1], frames[i]];
    if (b < from || a > to) continue;
    const slots = Math.round((b - a) / INTERVAL) - 1;
    for (let k = 1; k <= slots; k++) {
      const t = a + (k * (b - a)) / (slots + 1);
      if (t >= from && t <= to) whole++;
    }
  }
  const bracketed = frames.length > 0 && frames[0] <= from && frames.at(-1) >= to;
  return { interior, whole, bracketed };
}
