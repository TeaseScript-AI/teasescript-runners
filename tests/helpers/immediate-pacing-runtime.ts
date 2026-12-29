import type { FreshRuntimeOptions } from "../../src/runtime/snapshot/state.js";

/** A fresh session's options but its reading times, which a test without them sets to zero. */
export type ImmediatePacingRuntimeOptions = Omit<
  FreshRuntimeOptions,
  "baseDelayMs" | "delayPerWordMs" | "delayPerCharacterMs"
>;
