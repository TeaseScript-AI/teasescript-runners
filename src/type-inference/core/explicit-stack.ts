/**
 * Runs a walk that would call itself once per level frame by frame, on an explicit stack (`frames`, its first frame
 * pushed): `run` resumes a frame with the answer of the call it waits on (`undefined` at its start) and returns its
 * own answer, or `waiting` (`null` unless given) once it has pushed the frame of a call to wait on.
 */
export function onStack<F, R>(frames: F[], run: (frame: F, answer: R | undefined) => R | null): R;
export function onStack<F, R, W>(
  frames: F[],
  run: (frame: F, answer: R | undefined) => R | W,
  waiting: W,
): R;
export function onStack<F, R, W>(
  frames: F[],
  run: (frame: F, answer: R | undefined) => R | W | null,
  waiting: W | null = null,
): R {
  let answer: R | undefined;
  for (;;) {
    const done = run(frames[frames.length - 1]!, answer);
    if (done === waiting) answer = undefined;
    else {
      // EVIDENCE: invariant: `run` gives `waiting` or its frame's own answer, so `done` is the latter here.
      const own = done as R;
      frames.pop();
      if (frames.length === 0) return own;
      answer = own;
    }
  }
}

/** The `waiting` of a walk whose own answers may be `null`. */
export const WAITING: unique symbol = Symbol("waiting");
