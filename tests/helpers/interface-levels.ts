import { OLDEST_RUNTIME_ABI, RUNTIME_ABI } from "../../src/runtime/entries/abi.js";

/** The interface levels whose code the engine runs, oldest first. */
export const RUN_LEVELS: readonly number[] = Array.from(
  { length: RUNTIME_ABI - OLDEST_RUNTIME_ABI + 1 },
  (_, above) => OLDEST_RUNTIME_ABI + above,
);

/** The nearest levels it does not run: one before the oldest, one after the newest. */
export const OTHER_LEVELS: readonly number[] = [OLDEST_RUNTIME_ABI - 1, RUNTIME_ABI + 1];
