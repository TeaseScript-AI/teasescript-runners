import { reentryBefore, type ResumePlace } from "../../plan/instruction-places.js";
import type {
  InteractionKind,
  InteractionResultDomain,
  InteractionUiPayload,
  PreparedInteractionUiPayload,
} from "../../plan/model.js";
import { awaitResumePlace } from "../../plan/resume-rows.js";
import { blockMayStart } from "../operations/timer-lifecycle.js";
import { copySpan } from "../../plan/source-location.js";
import { preparedInteractionOperands } from "../../plan/temporary-uses.js";
import { type GeneratedBuild, inRegion, instructionRegionOf } from "../chain/build.js";
import type { GeneratedState, PlaceOwner } from "../chain/chain.js";
import type { ActionRequestedEvent } from "../events.js";
import { outputSpeakerOf, speakerNamed, speakerWithId } from "../expression-rules/speakers.js";
import {
  copiedInteraction,
  interactionSpeakerFrom,
  interactionSpeakerOf,
  type OpenedInteraction,
  openPreparedInteraction,
  requestInteraction,
  sayFormProse,
} from "../statement-rules/interaction.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import { speakerView } from "../native/operations/speakers.js";
import type { NativeValue } from "../native/values/native-value.js";
import { owedCompletionEvents, takeSequenceOwing } from "../operations/support.js";
import type { ChainCalls } from "./await.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace } from "./support.js";

/**
 * The entries of an ask, for a session of generated code that waits (`../chain/README.md`, "An ask"), its request
 * made through `requestInteraction`: its prepared speaker, the request, the read of
 * its answer by the instruction that consumes it, and the release of the answer after that instruction. `take` and
 * `releaseHandoff` take resume places, not a `PlaceId` (condition 1, by `inRegion` first), and no `K`.
 */
export interface InteractionEntries {
  /**
   * A prepared ask's speaker, as `prepareInteractionSpeaker` gives it, after the defect of an absent or foreign `P`
   * (`atPlace`): the one `interactionSpeakerOf` finds, a name by its global (`speakerNamed`), its faults at `P`'s span,
   * as a new frozen speaker reference; `null` with none. It emits no event and prepares no output speaker.
   */
  prepareInteractionSpeaker(
    constant: { readonly speaker: string | null },
    place: PlaceId,
  ): NativeValue;
  /**
   * long-comment -- One entry asks both UI forms: its defects in order, the request's span and owner, and each form's opening are its own.
   * An ask, its defects an absent or foreign `P` (`atPlace`), then a UI not of `K.interactionKind`, a static UI's
   * operand or form, a prepared one's operands other than its speaker and one per position (`1 + i` for position `i`)
   * or a `K.prepared` not numbered by `preparedInteractionOperands`, and a `K.resume` not `P`'s instruction's await
   * (`state.ownAwait`). Then the owner `requestOwner` gives for the await at `K.resume`, and `requestInteraction` with
   * it at `P`'s instruction's span, opening a static UI with the speaker `K.speaker`'s global names (`speakerNamed`),
   * else the default one, else none, a fault changing nothing; a prepared one with `interactionSpeakerFrom`'s speaker
   * and `openPreparedInteraction` over canonical copies of the operands, then any prose the opening gives
   * (`sayFormProse`), the frame's values unchanged. The action is then the foreground one, the status `"waiting"`, and
   * an `actionRequested` event holds a copy of it (`copiedInteraction`) at that span. A prepared one's caller evaluates
   * its expressions once in the lowered plan's source order before this call; the call passes their already evaluated
   * values in `preparedInteractionOperands`' order (`../../plan/temporary-uses.ts`). The caller retains those original
   * operand values in its frame at the await and settlement stop.
   */
  interaction(constant: InteractionConstant, place: PlaceId, ...operands: unknown[]): void;
  /**
   * The consumer's read of the answer the await at `place`, an ask's or a capture's `2i + 1`, was given: a native copy
   * of the result its handoff holds (`fromCanonical`). Defects: no ask's or capture's handoff, or one another place
   * owns. The caller never writes the ask's or capture's own destination.
   */
  take(place: number): NativeValue;
  /**
   * The handoff released at the boundary `place`: `2(i + 2)` of the ask or capture `i` whose answer it holds, after its
   * consumer, or `2(i + 1)` of a file conversion or lock `i`, its own answer cleared if it holds one, none held being
   * no defect there (as where it asked for no step). It gives whether a block may start there now (`blockMayStart`, as
   * `rt.due`'s). Any other handoff or place is a defect.
   */
  releaseHandoff(place: number): boolean;
}

/** An interaction's constant: a static UI's, or a prepared one's. */
export type InteractionConstant = StaticInteractionConstant | PreparedInteractionConstant;

/**
 * A static interaction's constant, from its instruction: its kind, the domain of its result (`none` when it gives none),
 * its target, the speaker it names (`null`: the default one), its static UI, and the resume place `2i + 1` of its await.
 */
export interface StaticInteractionConstant {
  readonly interactionKind: InteractionKind;
  readonly expectedResult: InteractionResultDomain;
  readonly target: "standardChat";
  readonly speaker: string | null;
  readonly ui: InteractionUiPayload;
  readonly resume: ResumePlace;
}

/**
 * A prepared interaction's constant, from its instruction: as a static one's, but its prepared UI's descriptor in place
 * of the speaker and the UI, each of its operands' fields holding the operand's position in place of the temporary's ID,
 * dense from 0 in `preparedInteractionOperands`' order.
 */
export interface PreparedInteractionConstant {
  readonly interactionKind: InteractionKind;
  readonly expectedResult: InteractionResultDomain;
  readonly target: "standardChat";
  readonly prepared: PreparedInteractionUiPayload;
  readonly resume: ResumePlace;
}

/** The ask entries of the session `state` is: `build` gives its table's places, `calls` holds its running region. */
export function interactionEntries(
  state: SessionState<GeneratedState>,
  build: Pick<GeneratedBuild<unknown>, "places" | "reentries" | "instructionRegions">,
  calls: Pick<ChainCalls, "region">,
): InteractionEntries {
  const handoffAt = (place: number) => {
    const handoff = state.snapshot.interactionResultHandoff;
    if (
      handoff === null ||
      (handoff.actionKind !== "interaction" && handoff.actionKind !== "capture")
    )
      throw new Error(`No answer is held for the ask at place ${place}.`);
    return handoff;
  };
  /** Requests `constant`'s interaction at `place`, its speaker and UI from `open`. */
  const request = (
    constant: InteractionConstant,
    place: PlaceId,
    open: (snapshot: GeneratedState, span: ReturnType<typeof copySpan>) => OpenedInteraction,
  ) => {
    state.ownAwait(place, constant.resume);
    const snapshot = state.snapshot;
    const span = copySpan(state.instructionSpan(place));
    const owner: PlaceOwner = state.execution.requestOwner(
      snapshot,
      awaitResumePlace(constant.resume),
    );
    const action = requestInteraction(
      snapshot,
      constant,
      owner,
      state.execution.parkedAction(snapshot),
      span,
      () => open(snapshot, span),
    );
    snapshot.foregroundAction = action;
    snapshot.status = "waiting";
    const requested: ActionRequestedEvent<PlaceOwner> = Object.freeze({
      kind: "actionRequested",
      sequence: action.requestEventSequence,
      action: copiedInteraction(action),
      span,
    });
    state.events.push(requested);
  };
  return {
    prepareInteractionSpeaker: ({ speaker: name }, place) =>
      atPlace(state, place, () => {
        const snapshot = state.snapshot;
        const span = state.span(place);
        const speaker = interactionSpeakerOf(
          name,
          snapshot,
          (named) =>
            speakerView(speakerNamed(state.speakers, state.globals.get(named), named, span)),
          (id) => speakerView(speakerWithId(state.speakers, id, span)),
        );
        return speaker === null
          ? null
          : Object.freeze({
              kind: "speakerReference" as const,
              speakerId: speaker.id,
              identifier: speaker.identifier,
            });
      }),
    interaction: (constant, place, ...operands) =>
      atPlace(state, place, () => {
        // Every UI is of its interaction's own kind.
        const kind = "ui" in constant ? constant.ui.kind : constant.prepared.kind;
        if (kind !== constant.interactionKind)
          throw new Error(`An interaction of kind ${constant.interactionKind} has a ${kind} UI.`);
        if ("ui" in constant) {
          if (operands.length > 0)
            throw new Error("An interaction with a static UI takes no operand.");
          // A form's state and time limit open from its request, which only a prepared UI has.
          if (constant.ui.kind === "form")
            throw new Error("A static form is not admitted: a form's UI opens from its request.");
          request(constant, place, (snapshot, span) => {
            const speaker =
              constant.speaker !== null
                ? speakerNamed(
                    state.speakers,
                    state.globals.get(constant.speaker),
                    constant.speaker,
                    span,
                  )
                : snapshot.defaultSpeaker === null
                  ? null
                  : speakerWithId(state.speakers, snapshot.defaultSpeaker, span);
            return { speakerId: speaker?.id ?? null, ui: constant.ui, timeoutMs: null };
          });
          return;
        }
        const prepared = constant.prepared;
        // The speaker, then one operand per position of the descriptor, numbered by the plan's table.
        const [speaker, ...ui] = operands;
        const positions = preparedInteractionOperands(prepared);
        if (
          speaker === undefined ||
          ui.length !== positions.length ||
          positions.some((position, index) => position !== index) ||
          ui.includes(undefined)
        )
          throw new Error(
            `The prepared interaction at place ${place} is given ${operands.length} operands, not its speaker and its UI's ${positions.length}, numbered by their table.`,
          );
        request(constant, place, (snapshot, span) => {
          // EVIDENCE: invariant: generated code passes each operand's slot, a native value, as it stands.
          const values = ui as NativeValue[];
          // EVIDENCE: invariant: the speaker's slot holds `prepareInteractionSpeaker`'s native value.
          const asking = interactionSpeakerFrom(
            toCanonical(speaker as NativeValue),
            (id) => speakerView(speakerWithId(state.speakers, id, span)),
            span,
          );
          const parked = state.execution.parkedAction(snapshot);
          const opened = openPreparedInteraction(
            snapshot,
            prepared,
            (position) => toCanonical(values[position]!),
            span,
            {
              push: (event) => state.events.push(event),
              sequence: () => takeSequenceOwing(snapshot, owedCompletionEvents(snapshot, parked)),
            },
          );
          if (opened.prose !== undefined)
            sayFormProse(snapshot, parked, state.events, span, asking, opened.prose, (speaker) =>
              outputSpeakerOf(
                snapshot,
                (owing) => owedCompletionEvents(owing, parked),
                speaker,
                span,
                state.events,
              ),
            );
          // No `commit` is returned: this entry does not apply what opening staged (`stagedWrites`).
          return {
            speakerId: asking?.id ?? null,
            ui: opened.ui,
            timeoutMs: opened.timeoutMs,
            ...(opened.form === undefined ? {} : { form: opened.form }),
          };
        });
      }),
    take: (place) => {
      inRegion(calls.region, instructionRegionOf(build, place), place, "resume place");
      const handoff = handoffAt(place);
      if (handoff.place !== place)
        throw new Error(`The answer held is the ask's at ${handoff.place}, not at ${place}.`);
      const value = fromCanonical(handoff.result);
      state.trace?.taken(handoff.place, value);
      return value;
    },
    releaseHandoff: (place) => {
      inRegion(calls.region, instructionRegionOf(build, place), place, "resume place");
      // A file conversion's or lock's boundary, after its re-entry `2i + 1`: its own answer, held from its last step.
      const reentry = reentryBefore(build.reentries, place);
      if (reentry !== undefined) {
        const held = state.snapshot.interactionResultHandoff;
        if (
          held !== null &&
          ((held.actionKind !== "fileStore" && held.actionKind !== "lock") ||
            held.place !== reentry)
        )
          throw new Error(
            `The answer held is the ${held.actionKind}'s at ${held.place}, released at ${place}, not at its boundary.`,
          );
        state.snapshot.interactionResultHandoff = null;
        return blockMayStart(state.snapshot, state.execution.blockRunning);
      }
      const handoff = handoffAt(place);
      // The ask's await is `2i + 1`, the boundary after its consumer `2(i + 2)`.
      if (place !== handoff.place + 3)
        throw new Error(
          `The answer held is the ask's at ${handoff.place}, released at ${place}, not at its boundary.`,
        );
      state.snapshot.interactionResultHandoff = null;
      return blockMayStart(state.snapshot, state.execution.blockRunning);
    },
  };
}
