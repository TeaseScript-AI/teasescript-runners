import { stateKey } from "../debug/debug-trace.js";
import { PLAYER } from "../../speaker-terms.js";
import { playerProfileFieldOf } from "../expression-rules/access.js";
import { copyPlayerProfileFields, speakerNamed } from "../expression-rules/speakers.js";
import { setSpeakerProperty } from "../native/operations/speakers.js";
import { fromCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import type { PlaceId, SessionState } from "./library.js";
import type { TestedRead } from "../values/access-rules.js";
import { atPlace, missingIn } from "./support.js";

/**
 * The entries that read the player's profile and copy it into `player` (V30 §37), failing at `P`'s span unless a member
 * says otherwise. The profile is the state's `playerProfile`, which the host gives at the start
 * (`FreshRuntimeOptions.playerProfile`) and a save holds as it is; no entry changes it. Neither draws or writes events.
 */
export interface PlayerProfileEntries {
  /**
   * `playerProfile.<name>`, the profile's field as a speaker reads its own (`playerProfileFieldOf`: its own field, a
   * title through the other, its derived `displayName`, a term its `gender` gives, `""` for an `alias` it lacks), as a
   * new native copy: `TSR017` when the profile lacks another field, `undefined` instead where `K.tested`; `TSR084` for a
   * derived `displayName` too long.
   */
  playerProfileField(
    constant: TestedRead & { readonly name: string },
    place: PlaceId,
  ): NativeValue | undefined;
  /**
   * `player.copyFrom(playerProfile)`: the global `player`'s speaker (`speakerNamed`; `TSR023`, a defect, when none),
   * each person field set in place to a copy of the profile's (`setSpeakerProperty`) or removed where it lacks it
   * (`copyPlayerProfileFields`), both in `PERSON_FIELDS`' order. Other properties keep their order.
   */
  copyPlayerProfile(constant: null, place: PlaceId): void;
}

/** The player-profile entries for the session `state` is. */
export function playerProfileEntries<S extends EntryState<S>>(
  state: SessionState<S>,
): PlayerProfileEntries {
  return {
    playerProfileField: (constant, place) =>
      atPlace(state, place, () => {
        const { name } = constant;
        const field = playerProfileFieldOf(
          state.snapshot,
          name,
          state.span(place),
          missingIn(state, constant, place),
        );
        if (field === undefined) return undefined;
        const value = fromCanonical(field);
        // The host gave the player profile, so a read has no recorded origin (#3027 step 7).
        state.trace?.hostStateRead(stateKey("playerProfile", name), `playerProfile.${name}`, value);
        return value;
      }),
    copyPlayerProfile: (_constant, place) =>
      atPlace(state, place, () => {
        const span = state.span(place);
        const player = speakerNamed(state.speakers, state.globals.get(PLAYER), PLAYER, span);
        copyPlayerProfileFields(state.snapshot.playerProfile, {
          set: (name, value) => {
            setSpeakerProperty(player, name, fromCanonical(value), span);
            // Each field depends only on the player profile's field it copies (#3027 step 7).
            state.trace?.profileFieldCopied(
              { kind: "speakerReference", speakerId: player.id, identifier: player.identifier },
              name,
              value,
              span,
            );
          },
          remove: (name) => player.properties.delete(name),
        });
      }),
  };
}
