import { OLDEST_RUNTIME_ABI, RUNTIME_ABI } from "../../src/runtime/entries/abi.js";

/** The levels before the engine's own whose code it still runs, oldest first; none while the oldest is its own. */
export const OLDER_LEVELS: readonly number[] = Array.from(
  { length: RUNTIME_ABI - OLDEST_RUNTIME_ABI },
  (_, above) => OLDEST_RUNTIME_ABI + above,
);

/** A level other than the engine's own: one it runs, where there is one. */
export const ANOTHER_LEVEL: number = OLDER_LEVELS.at(-1) ?? RUNTIME_ABI + 1;

/** The nearest levels it does not run: one before the oldest, one after the newest. */
export const OTHER_LEVELS: readonly number[] = [OLDEST_RUNTIME_ABI - 1, RUNTIME_ABI + 1];
