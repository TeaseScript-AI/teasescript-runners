import { GeneratedSessionRefused } from "../runtime/generated-session-refused.js";
import type { BridgeOp } from "./worker-host.js";

/*
 * Debug's ops whose senders the Playroom's Debug presentation has and the host does not serve: each keeps its name,
 * what the host reads of it (its session, basis, arguments' check, `ended`) and its reply's type, and the host refuses
 * its requests by name, for every session, once its checks admit them. Debug on generated code is #3027.
 */

/** `op`, named `name`, refusing every request its `checkArguments` and the host's session checks admit. */
export function refusedOp<A, R, S extends "none" | "existing">(
  name: string,
  op: Omit<BridgeOp<A, R, S>, "run" | "sends">,
): BridgeOp<A, R, S> {
  return {
    ...op,
    run: () => {
      throw new GeneratedSessionRefused(
        `A session of generated code has no '${name}' in the Playroom yet.`,
      );
    },
  };
}
