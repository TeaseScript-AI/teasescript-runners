import type { PlanTag } from "../../plan/model.js";
import { conflictingTagMessage, notATagMessage, readTagText, TagSet } from "../../tags.js";
import { fault, ownFault } from "../errors.js";
import {
  type ParkedActions,
  assertEventSequenceCapacity,
  type OwingState,
  owedCompletionEvents,
  takeSequenceOwing,
} from "../operations/support.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import type { RuntimeCameraViewSnapshot, RuntimeSnapshot } from "../snapshot/state.js";
import {
  ACTION_COMPLETION_EVENTS,
  type InteractionOwnerField,
  type RuntimeCaptureActionSnapshot,
} from "../actions/model.js";
import { isList, isSet } from "../../values/value-predicates.js";
import { describeValue } from "../../values/value-kinds.js";
import { type SourceSpan } from "../expression-rules/support.js";

/** The session fields `showCamera` and `hideCamera` change: the camera view. */
export interface CameraState {
  cameraView: RuntimeCameraViewSnapshot | null;
}

/** Shows the default camera's view at `placement`, or moves a shown one; the Playroom brings the camera, if any. */
export function showCameraView(
  state: CameraState,
  placement: RuntimeCameraViewSnapshot["placement"],
): void {
  state.cameraView = { placement, shown: true };
}

/** Hides the camera view, if there is one. */
export function hideCameraView(state: CameraState): void {
  if (state.cameraView !== null) state.cameraView.shown = false;
}

/** A capture's fields that do not name its owner: what any session's capture record holds. */
export type CaptureActionCore = Omit<RuntimeCaptureActionSnapshot, InteractionOwnerField>;

/** The fields a capture's request reads and writes of a session's state, whose actions keep their events' room. */
export type CaptureRequestState = OwingState &
  Pick<RuntimeSnapshot, "nextActionId" | "nextEventSequence" | "currentSessionTimeMs">;

/**
 * A capture's request on any session's state once its tags are read: an action number left and room for its request,
 * its warning and its completion besides those of the state's actions and of `parked` (`TSR051` at `span`); then the
 * action, frozen, `owner`'s fields after its number.
 */
export function requestCapture<Owner extends object>(
  state: CaptureRequestState,
  request: Pick<CaptureActionCore, "capture" | "tags">,
  owner: Owner,
  parked: ParkedActions,
  span: SourceSpan,
): CaptureActionCore & Owner {
  if (!Number.isSafeInteger(state.nextActionId) || state.nextActionId >= Number.MAX_SAFE_INTEGER) {
    throw ownFault("TSR051", "The session has used up its action numbers.", span);
  }
  const owed = owedCompletionEvents(state, parked);
  assertEventSequenceCapacity(state, 1 + ACTION_COMPLETION_EVENTS.capture + owed, span);
  const head: Pick<CaptureActionCore, "kind" | "capture" | "tags" | "actionId"> = {
    kind: "capture",
    capture: request.capture,
    tags: request.tags,
    actionId: state.nextActionId,
  };
  const tail: Pick<CaptureActionCore, "createdAtMs" | "requestEventSequence"> = {
    createdAtMs: state.currentSessionTimeMs,
    requestEventSequence: takeSequenceOwing(state, owed),
  };
  // The owner's fields stand after the action number, as a snapshot's record orders them.
  const action: CaptureActionCore & Owner = Object.freeze(Object.assign({}, head, owner, tail));
  state.nextActionId += 1;
  return action;
}

/**
 * The tags of `takePhoto(tags: …)`: a list or set of texts such as `"bedroom"` or `"punishment: 4"`, read as tags in name
 * order. A repeated tag counts once, and its number wins; anything else fails before the capture is requested. The photo
 * keeps a tag's name and number, and not its lasting ID (#9512).
 */
export function captureTags(value: SerializableRuntimeValue, span: SourceSpan): readonly PlanTag[] {
  if (!isList(value) && !isSet(value)) {
    throw fault(
      "TSR083",
      `takePhoto(tags:) takes a list of tags, but this is ${describeValue(value)}.`,
      span,
    );
  }
  const tags = new TagSet();
  for (const item of value.items) {
    if (typeof item !== "string") {
      throw fault(
        "TSR083",
        `takePhoto(tags:) takes tags such as "bedroom" or "punishment: 4", but it holds ${describeValue(item)}.`,
        span,
      );
    }
    const tag = readTagText(item);
    if (tag === null) throw fault("TSR083", notATagMessage(item), span);
    const named = { name: tag.name, value: tag.value };
    if (tags.add(named) === "conflict")
      throw fault("TSR083", conflictingTagMessage(tags.find(named)!, named), span);
  }
  return tags
    .list()
    .toSorted((left, right) => (left.name < right.name ? -1 : 1))
    .map((tag) => Object.freeze({ name: tag.name, value: tag.value }));
}
