import { buildLine, type playerBuildIdentity } from "../../../build-identity.js";
import { failurePlace, technicalCallPath } from "./technical-details.js";
import type { StopFacts } from "./useLeftFault.js";

/**
 * What Copy report and Download give of a fault of ours: enough to find it, without the conversation or saved data. The
 * engine's own sentence can quote a value, which a script may have from the player's answer (`TSR035`).
 */
export function faultReport(
  title: string,
  { failure, calls, tease }: StopFacts,
  build: typeof playerBuildIdentity,
): string {
  const callPath = technicalCallPath(calls);
  return [
    title,
    ...(tease === "" ? [] : [`Tease: ${tease}`]),
    `Stopped at ${failurePlace(failure)}`,
    `${failure.code}: ${failure.message}`,
    ...(callPath === null ? [] : [`Call path: ${callPath}`]),
    buildLine(build),
  ].join("\n");
}
