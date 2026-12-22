/*
 * Imported for its effect: a stubbed page's animation frames, at each multiple of 16 ms of the clock the test runs (its
 * vsync), as the scene clock samples at frames (#7278). Installed for the whole test file and never removed, so that a
 * clock a later `after` hook stops still cancels its frame.
 */
const frames = new Map<number, ReturnType<typeof setTimeout>>();
let lastId = 0;
let arm: () => typeof setTimeout = () => setTimeout;

/** Arms the frames on `timeout` (a mocked `setTimeout` that counts no frame as a wake-up) until `null`. */
export function armFramesOn(timeout: typeof setTimeout | null) {
  arm = timeout ? () => timeout : () => setTimeout;
}

globalThis.requestAnimationFrame ??= (callback) => {
  const id = ++lastId;
  frames.set(
    id,
    arm()(
      () => {
        frames.delete(id);
        callback(performance.now());
      },
      16 - (performance.now() % 16),
    ),
  );
  return id;
};
globalThis.cancelAnimationFrame ??= (id) => {
  clearTimeout(frames.get(id));
  frames.delete(id);
};
