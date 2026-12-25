import { copySpan } from "../../plan/source-location.js";
import { noSpeaker, speakerNamed, speakerWithId } from "../expression-rules/speakers.js";
import {
  preparedSaySpeaker,
  preparedSpeakerOf,
  setUpSpeaker,
  speakerSetUpTwice,
} from "../statement-rules/say.js";
import {
  copySpeakers,
  newSpeaker,
  putBackSpeakers,
  setUpSpeakerProperty,
  speakerView,
} from "../native/operations/speakers.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import { owedCompletionEvents } from "../operations/support.js";
import type { PlaceId, SessionEvent, SessionState } from "./library.js";
import { atPlace, faultsAt, keepingContents, tracedStage } from "./support.js";

/**
 * The entries that declare speakers, set the default one, and prepare and read a say's speaker, by the rules of
 * `../statement-rules/say.ts` and `../expression-rules/speakers.ts`, failing at `P`'s span unless a member says otherwise. A
 * speaker lives in the state (`nextSpeakerId`, `warnedSpeakerIds`, `defaultSpeaker`, `contextualSpeaker`) and in
 * `state.speakers`, the owner of its properties, its global in `state.globals` as a frozen `speakerReference`.
 */
export interface SpeakerEntries {
  /**
   * long-comment -- A declaration's order of checks, stage, property callbacks and rollback is this entry's alone.
   * Speaker `K.name`'s declaration, `values` one callback per property of `K`:
   * 1. A count of `values` not `K.properties`' is a defect; then `TSR001`, a defect, when the globals hold the name;
   *    then each property's place (condition 1 of `README.md`'s `P`).
   * 2. On a stage (`state.stage(false)`, its events staged, the speakers copied), `setUpSpeaker` (the speaker counter's
   *    `TSR101` without a place), before any property's callback.
   * 3. Each property in `K`'s order, at its place in a closure of its own, with a copy of that span
   *    (`setUpSpeakerProperty`): `TSR007` there, a defect, when already set; its callback once,
   *    `SessionState.startValue` the speaker's (its faults, a draw's `TSR067` too, at the callback's own place); its
   *    value copied and checked (`TSR050` there).
   * 4. The contextual speaker cleared, the stage committed: the speaker, its properties in order, its global in
   *    declaration order. A fault leaves the state, globals, `startValue` and events as they were: it removes the
   *    global it added, puts the speakers back (`putBackSpeakers`) and gives each value a callback changed in place
   *    through `method` its contents back (`keepingContents`).
   * A callback only evaluates its start value, awaits nothing and uses slots of its own, as a `say`'s text callback
   * does.
   */
  declareSpeaker(
    constant: DeclareSpeakerConstant,
    place: PlaceId,
    values: readonly (() => NativeValue)[],
  ): void;
  /**
   * `speaker name` as a statement: the session's default speaker is the one the global `name` refers to
   * (`speakerNamed`); `TSR023`, a defect, when it refers to none.
   */
  setDefaultSpeaker(constant: { readonly name: string }, place: PlaceId): void;
  /**
   * A prepared say's speaker: the one the global `K.speaker` refers to (`speakerNamed`; `TSR023`, a defect, when none),
   * with `null` the default one by its ID (`speakerWithId`), else none. Then, on the session's state, not staged, what a
   * say shows of it (`outputSpeakerOf`: `TSR022`, `TSR030`, `TSR084`), canonical, as a new native object with its ID
   * (`preparedSaySpeaker`), or `null`. A `TSW001` it appends to the session's events stays when the say after it fails.
   */
  prepareSaySpeaker(constant: { readonly speaker: string | null }, place: PlaceId): NativeValue;
  /**
   * The contextual `speaker` of a prepared say: `prepared`, `prepareSaySpeaker`'s value, read by `preparedSpeakerOf`
   * (an invalid non-null shape `TSR052`, a defect), then its speaker by ID (`speakerWithId`; `TSR023`, a defect, when
   * none); a new frozen `speakerReference`, or `null` when `prepared` is.
   */
  prepareSayContextualSpeaker(constant: null, place: PlaceId, prepared: NativeValue): NativeValue;
  /**
   * A read of the contextual `speaker`: `prepared` itself, the value of the temporary that holds a prepared message's
   * speaker when the read is one of it, else a frozen `speakerReference` to the speaker of the say or declaration that
   * runs (the state's contextual speaker, found by `speakerWithId`); `TSR071` when `prepared` is `null` or the
   * state's contextual ID is `null`.
   */
  contextualSpeaker(constant: null, place: PlaceId, prepared?: NativeValue): NativeValue;
}

/** A speaker's declaration: its name, and each property's name and the place of its start value, in source order. */
export interface DeclareSpeakerConstant {
  readonly name: string;
  readonly properties: readonly { readonly name: string; readonly place: PlaceId }[];
}

/** The speaker entries for the session `state` is. */
export function speakerEntries<S extends EntryState<S>>(state: SessionState<S>): SpeakerEntries {
  // A warning's sequence leaves room for the completions of the actions of the state it is taken from.
  const owed = (snapshot: S) =>
    owedCompletionEvents(snapshot, state.execution.parkedActions(snapshot));
  return {
    declareSpeaker: ({ name, properties }, place, values) =>
      atPlace(state, place, () => {
        if (properties.length !== values.length)
          throw new Error(
            `Speaker '${name}' has ${properties.length} properties but ${values.length} values.`,
          );
        if (state.globals.has(name)) throw speakerSetUpTwice(name, state.span(place));
        // Each property's place is checked before anything is staged, so a refused one puts nothing back.
        for (const property of properties) state.here(property.place);
        const session = state.snapshot;
        const events = state.events;
        // A declaration is staged on a copy of the whole state; the global and the speakers are the parts
        // outside it, which a fault puts back.
        const staged = state.stage(false);
        const stagedEvents: SessionEvent<S>[] = [];
        const kept = copySpeakers(state.speakers);
        state.snapshot = staged;
        state.events = stagedEvents;
        let bound = false;
        // Staged in the trace as on the state (#3027 step 7).
        tracedStage(state, () =>
          keepingContents(state, () => {
            try {
              const speaker = setUpSpeaker(
                staged,
                state.speakers,
                name,
                (reference) => {
                  state.globals.set(name, fromCanonical(reference));
                  bound = true;
                },
                newSpeaker,
              );
              for (const [index, property] of properties.entries())
                faultsAt(state, property.place, () =>
                  setUpSpeakerProperty(
                    speaker,
                    { name: property.name, span: copySpan(state.span(property.place)) },
                    () => {
                      state.startValue = { kind: "speaker", name };
                      try {
                        return values[index]!();
                      } finally {
                        state.startValue = null;
                      }
                    },
                  ),
                );
              state.trace?.speakerDeclared(name, speaker.id);
              // This operation clears the stage's contextual speaker before it commits.
              staged.contextualSpeaker = null;
            } catch (error) {
              if (bound) state.globals.delete(name);
              putBackSpeakers(state.speakers, kept);
              throw error;
            } finally {
              state.snapshot = session;
              state.events = events;
            }
          }),
        );
        state.commit(staged);
        events.push(...stagedEvents);
      }),
    setDefaultSpeaker: ({ name }, place) =>
      atPlace(state, place, () => {
        const snapshot = state.snapshot;
        snapshot.defaultSpeaker = speakerNamed(
          state.speakers,
          state.globals.get(name),
          name,
          state.span(place),
        ).id;
      }),
    prepareSaySpeaker: ({ speaker: name }, place) =>
      atPlace(state, place, () => {
        const snapshot = state.snapshot;
        const span = state.span(place);
        const speaker =
          name === null
            ? snapshot.defaultSpeaker === null
              ? null
              : speakerWithId(state.speakers, snapshot.defaultSpeaker, span)
            : speakerNamed(state.speakers, state.globals.get(name), name, span);
        return speaker === null
          ? null
          : fromCanonical(
              preparedSaySpeaker(snapshot, owed, speakerView(speaker), span, state.events),
            );
      }),
    prepareSayContextualSpeaker: (_constant, place, prepared) =>
      atPlace(state, place, () => {
        const span = state.span(place);
        const { speakerId } = preparedSpeakerOf(toCanonical(prepared), span);
        if (speakerId === null) return null;
        const speaker = speakerWithId(state.speakers, speakerId, span);
        return Object.freeze({
          kind: "speakerReference" as const,
          speakerId: speaker.id,
          identifier: speaker.identifier,
        });
      }),
    contextualSpeaker: (_constant, place, prepared) =>
      atPlace(state, place, () => {
        if (prepared !== undefined) {
          if (prepared === null) throw noSpeaker(state.span(place));
          return prepared;
        }
        const id = state.snapshot.contextualSpeaker;
        if (id === null) throw noSpeaker(state.span(place));
        const speaker = speakerWithId(state.speakers, id, state.span(place));
        const reference = Object.freeze({
          kind: "speakerReference" as const,
          speakerId: speaker.id,
          identifier: speaker.identifier,
        });
        // The contextual speaker's state, read as a whole (`speaker` in a message's text).
        state.trace?.stateRead(reference, null);
        return reference;
      }),
  };
}
