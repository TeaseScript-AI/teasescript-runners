import { buildLine, type playerBuildIdentity } from "../../../build-identity.js";
import type { RuntimeFailureSnapshot } from "../../../../src/index.js";

/**
 * What Copy report and Download give of a fault of ours: enough to find it, without the conversation or saved data. The
 * engine's own sentence can quote a value, which a script may have from the player's answer (`TSR035`).
 */
export function faultReport(fault: {
  /** The dialog's title. */
  readonly title: string;
  /** The Tease's title, or its package's name where it has none. */
  readonly tease: string;
  readonly failure: Pick<RuntimeFailureSnapshot, "code" | "message" | "path" | "span">;
  /** The call path as Technical details shows it, or `null` outside a function. */
  readonly callPath: string | null;
  readonly build: typeof playerBuildIdentity;
}): string {
  const { failure } = fault;
  return [
    fault.title,
    ...(fault.tease === "" ? [] : [`Tease: ${fault.tease}`]),
    `Stopped at ${failure.path}, line ${failure.span.start.line + 1}`,
    `${failure.code}: ${failure.message}`,
    ...(fault.callPath === null ? [] : [`Call path: ${fault.callPath}`]),
    buildLine(fault.build),
  ].join("\n");
}
