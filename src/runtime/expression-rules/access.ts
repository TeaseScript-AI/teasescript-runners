import { fault, RuntimeFault } from "../errors.js";
import {
  genderWithoutTermMessage,
  missingSpeakerPropertyMessage,
} from "../../object-properties.js";
import {
  BUILT_IN_SPEAKER_PROPERTIES,
  GENDER_TERMS,
  SPEAKER_FIELD_DOMAINS,
} from "../../speaker-terms.js";
import type { SerializableRuntimeList } from "../../values/value-shapes.js";
import { currentTemporalContext, type RuntimeSnapshot } from "../snapshot/state.js";
import { playerProfileFieldValue } from "../host-data/player-profile.js";
import { messageText } from "../values/text-length.js";
import type { Missing } from "../values/access-rules.js";
import { quotedText } from "../values/value-text.js";
import { type SourceSpan } from "./support.js";

/**
 * `playerProfile.<name>` (V30 §37): the profile's field as a speaker reads its own, `""` for an `alias` it lacks;
 * `missing` with `TSR017` when it lacks another.
 */
export function playerProfileFieldOf<M extends undefined>(
  state: Pick<RuntimeSnapshot, "playerProfile" | "temporalCaptures" | "currentSessionTimeMs">,
  name: string,
  span: SourceSpan,
  missing: Missing<M>,
): string | SerializableRuntimeList | M {
  const value = playerProfileFieldValue(
    state.playerProfile,
    name,
    span,
    currentTemporalContext(state),
  );
  if (value === undefined)
    return missing(
      () =>
        fault(
          "TSR017",
          `'playerProfile' has no '${name}': the player's profile does not give one. Give 'player.${name}' a value and read 'player.${name}' instead.`,
          span,
        ),
      // Without the names there: the compiler knows a profile's names, so this one is spelled right.
      name,
    );
  return value;
}

/** `TSR017`: a read of the property `name` that the speaker `identifier`, with its own `gender`, does not have. */
export function noSpeakerProperty(
  identifier: string,
  name: string,
  gender: unknown,
  span: SourceSpan,
): RuntimeFault {
  const message =
    typeof gender === "string" && GENDER_TERMS.has(name)
      ? genderWithoutTermMessage(identifier, name, quotedText(messageText(gender)))
      : `Speaker '${identifier}' has no property '${name}'.`;
  return fault("TSR017", message, span);
}

/**
 * `TSR017`: a store into the custom property `name` that the block of the speaker `speaker`, which has the properties
 * `held`, does not declare (V30 §37), in the compile error's sentence.
 */
export function undeclaredSpeakerProperty(
  speaker: string,
  name: string,
  held: readonly string[],
  span: SourceSpan,
): RuntimeFault {
  const properties = held.filter((each) => !SPEAKER_FIELD_DOMAINS.has(each));
  const names = [...properties, ...BUILT_IN_SPEAKER_PROPERTIES];
  return fault(
    "TSR017",
    missingSpeakerPropertyMessage(
      { speaker, name, sources: [], example: speaker },
      { kind: "never", properties, names },
    ),
    span,
  );
}
