import type { RuntimeCaptureSnapshot } from "./captures.js";

export function cloneCaptures(
  captures: readonly RuntimeCaptureSnapshot[],
): RuntimeCaptureSnapshot[] {
  return captures.map((capture) => ({ name: capture.name, scopeId: capture.scopeId }));
}
