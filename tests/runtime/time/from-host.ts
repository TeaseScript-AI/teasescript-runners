import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";

/** A host builtin returns the argument unchanged. Its type is known only at runtime. */
export function fromHost(warnings: readonly string[]) {
  return { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}
