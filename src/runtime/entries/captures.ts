import type { ResumePlace } from "../../plan/instruction-places.js";
import { stateKey } from "../debug/debug-trace.js";
import { awaitResumePlace } from "../../plan/resume-rows.js";
import type { GeneratedState, PlaceOwner } from "../chain/chain.js";
import { actionRequested } from "../events.js";
import type { WaitingFamily } from "../chain/waiting-kinds.js";
import {
  captureTags,
  hideCameraView,
  requestCapture,
  showCameraView,
} from "../statement-rules/camera.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import { settleCapture } from "../operations/capture-completion.js";
import type { RuntimeCameraViewSnapshot } from "../snapshot/state.js";
import type { SerializableCameraViewHandle } from "../../values/value-shapes.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace } from "./support.js";

/**
 * The entries of the camera, for a session of generated code that waits (`../chain/`), by the rules of
 * `../statement-rules/camera.ts`: showing and hiding its view, and a capture, which waits at its await for the host's
 * photo. A capture's completion is `settleCapture`'s ( `../operations/capture-completion.ts`), with the admission
 * `completeAction`'s `capturedMedia` gives.
 */
export interface CaptureEntries {
  /**
   * `showCamera` (`showCameraView`): the camera view shown at `K.placement`, moved when it is shown already.
   * Gives the view's handle, frozen `{ kind: "cameraView" }`. It never fails. A handle the caller does not keep asks
   * nothing of it (no release, no count).
   */
  showCamera(constant: ShowCameraConstant, place: PlaceId): NativeValue;
  /** `hideCamera` (`hideCameraView`): the camera view hidden; without one nothing. It never fails. */
  hideCamera(constant: null, place: PlaceId): void;
  /**
   * long-comment -- A capture's defects, checks in their order and request are this entry's alone.
   * `takePhoto()`. Defects first: a `tags` operand given or missing against `K.tags`, and a `K.resume` that
   * is not `P`'s own await, `2i + 1` of `P`'s instruction `i` (condition 2 of `README.md`'s `P`).
   * Then any `tags`, a canonical copy read as tags in name order (`captureTags`, `TSR083` at `K.tags`' span); then
   * `requestCapture`: an action number left and room for its request, warning, completion and the completions active
   * actions owe (`TSR051`); the capture, owned by `state.execution.requestOwner` for `K.resume`'s await, as the
   * foreground action; the status `"waiting"`; an `actionRequested` event with a copy; each at `P`'s instruction's span.
   * A fault changes nothing. The caller never writes the capture's own destination: it takes the result as a value
   * ask's (`InteractionEntries.take`, `releaseHandoff`).
   */
  capture(constant: CaptureConstant, place: PlaceId, ...tags: NativeValue[]): void;
}

/** A `showCamera`'s constant: where its view is shown. */
export interface ShowCameraConstant {
  readonly placement: RuntimeCameraViewSnapshot["placement"];
}

/** A capture's constant: what it captures, the place of its tags' span (`null` without tags), and its await `2i + 1`. */
export interface CaptureConstant {
  readonly capture: "photo";
  readonly tags: PlaceId | null;
  readonly resume: ResumePlace;
}

// A camera view's handle follows the rules of `../expression-rules/handles.ts`, each at its entry's `P` span: `property`'s
// `placement` reads the session's view (`cameraProperty`, another name `TSR017`); `storeProperty` through a reference to
// it writes the view (`writeCameraProperty`), its outcomes by state in `../expression-rules/README.md`, "Handle methods and
// writes by state".

/** Whether a native value is a camera view's handle. */
export function isCameraViewValue(value: NativeValue): value is SerializableCameraViewHandle {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.kind === "cameraView"
  );
}

/** The camera view's handle, which a `showCamera` used as a value gives. */
const CAMERA_VIEW: SerializableCameraViewHandle = Object.freeze({ kind: "cameraView" });

/** The camera entries of the session `state` is. */
function captureEntries(state: SessionState<GeneratedState>): CaptureEntries {
  return {
    showCamera: (constant, place) =>
      atPlace(state, place, () => {
        showCameraView(state.snapshot, constant.placement);
        // Showing the view sets all of it, its placement too (#3027 step 7).
        state.trace?.stateChanged("assignment", stateKey("camera"), "whole", "camera", CAMERA_VIEW);
        return fromCanonical(CAMERA_VIEW);
      }),
    hideCamera: (_constant, place) =>
      atPlace(state, place, () => {
        hideCameraView(state.snapshot);
        // Hiding it changes only whether it is shown.
        state.trace?.stateChanged(
          "assignment",
          stateKey("camera"),
          { property: "shown" },
          "camera.shown",
          CAMERA_VIEW,
        );
      }),
    capture: (constant, place, ...tags) =>
      atPlace(state, place, () => {
        if (tags.length !== (constant.tags === null ? 0 : 1))
          throw new Error(
            `The capture at place ${place} takes ${constant.tags === null ? "no tags" : "its tags"}, given ${tags.length} operands.`,
          );
        state.ownAwait(place, constant.resume);
        const read =
          constant.tags === null
            ? null
            : captureTags(toCanonical(tags[0]!), state.span(constant.tags));
        const snapshot = state.snapshot;
        const span = state.instructionSpan(place);
        const action = requestCapture(
          snapshot,
          { capture: constant.capture, tags: read },
          state.execution.requestOwner(snapshot, awaitResumePlace(constant.resume)),
          state.execution.parkedActions(snapshot),
          span,
        );
        snapshot.foregroundAction = action;
        snapshot.status = "waiting";
        state.events.push(actionRequested(action, span));
      }),
  };
}

/**
 * The capture's row of the waiting-kinds table (`../chain/waiting-kinds.ts`): its entries, its completion by the
 * host's photo, the photos its records make a save hold, and its result handed off as a value ask's.
 */
export const CAPTURE: WaitingFamily<"capture", CaptureEntries> = {
  kind: "capture",
  admitted: true,
  names: { plural: "captures", singular: "a capture" },
  entries: ({ state }) => captureEntries(state),
  complete: (active, request, { state, awaits, parked, capturedMedia, trace }) => {
    const owner = awaits.get(active.place);
    if (owner === undefined) throw new Error(`The place ${active.place} is no await of the plan.`);
    let input: number | null = null;
    // The result stays in the handoff for the capture's consumer, and the frame stays at its await.
    return settleCapture<PlaceOwner>(state, active, request, capturedMedia, {
      owner: { place: active.place },
      span: owner.span,
      parked,
      deliver: (reference) => {
        input =
          trace?.answered(
            active.place,
            reference,
            Object.freeze({
              kind: "input",
              actionId: active.actionId,
              actionKind: "capture",
              interactionKind: null,
              outcome: "completed",
            }),
          ) ?? null;
      },
      cataloged: (reference) => trace?.photoCataloged(input, reference),
      continueAfter: () => undefined,
    });
  },
  fields: ["capturedImages", "storedFiles"],
  handoff: true,
};
