import type { RandomDrawPendingOutcome } from "../random/random-control.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";

export type DebugModeOutcome =
  /** `debugMode` reads `enabled` from now on; setting the value it already has changes nothing. */
  | { readonly kind: "set"; readonly enabled: boolean }
  | { readonly kind: "invalidRequest"; readonly message: string }
  /** An ended or failed session reads nothing more. */
  | { readonly kind: "invalidState"; readonly status: RuntimeSnapshot["status"] }
  | RandomDrawPendingOutcome;
