import { fault, RuntimeFault } from "../errors.js";
import type { SerializableRuntimeList } from "../../values/value-shapes.js";
import { currentTemporalContext, type RuntimeSnapshot } from "../snapshot/state.js";
import { playerProfileFieldValue } from "../host-data/player-profile.js";
import { type SourceSpan } from "./support.js";

/**
 * `playerProfile.<name>` (V30 §37): the profile's field as a speaker reads its own, `""` for an `alias` it lacks,
 * `TSR017` when it lacks another.
 */
export function playerProfileFieldOf(
  state: Pick<RuntimeSnapshot, "playerProfile" | "temporalCaptures" | "currentSessionTimeMs">,
  name: string,
  span: SourceSpan,
): string | SerializableRuntimeList {
  const value = playerProfileFieldValue(
    state.playerProfile,
    name,
    span,
    currentTemporalContext(state),
  );
  if (value === undefined)
    throw fault(
      "TSR017",
      `'playerProfile' has no '${name}': the player's profile does not give one. Give 'player.${name}' a value and read 'player.${name}' instead.`,
      span,
    );
  return value;
}

/** `TSR017`: a read of the property `name` that the speaker `identifier` does not have. */
export function noSpeakerProperty(
  identifier: string,
  name: string,
  span: SourceSpan,
): RuntimeFault {
  return fault("TSR017", `Speaker '${identifier}' has no property '${name}'.`, span);
}
