import type {
  SerializableRuntimeAngle,
  SerializableRuntimeDate,
  SerializableRuntimeDateTime,
  SerializableRuntimeCalendarDuration,
  SerializableRuntimeDuration,
  SerializableRuntimeTemporal,
  SerializableRuntimeTime,
  SerializableRuntimeAbsoluteDateTime,
  SerializableRuntimeList,
  SerializableRuntimeObject,
  SerializableRuntimeRange,
  SerializableRuntimeSet,
  SerializableRuntimeDict,
  SerializableRuntimeValue,
  SerializableSpeakerReference,
  SerializableTimerHandle,
  SerializableMediaHandle,
  SerializablePermanentButtonHandle,
  SerializableMessageHandle,
  SerializableCameraViewHandle,
  SerializableScriptReference,
  SerializableRegex,
} from "./value-shapes.js";

export function isList(value: SerializableRuntimeValue): value is SerializableRuntimeList {
  return typeof value === "object" && value !== null && value.kind === "list";
}

export function isSet(value: SerializableRuntimeValue): value is SerializableRuntimeSet {
  return typeof value === "object" && value !== null && value.kind === "set";
}

export function isDict(value: SerializableRuntimeValue): value is SerializableRuntimeDict {
  return typeof value === "object" && value !== null && value.kind === "dict";
}

export function isObject(value: SerializableRuntimeValue): value is SerializableRuntimeObject {
  return typeof value === "object" && value !== null && value.kind === "object";
}

export function isRange(value: SerializableRuntimeValue): value is SerializableRuntimeRange {
  return typeof value === "object" && value !== null && value.kind === "range";
}

export function isSpeakerReference(
  value: SerializableRuntimeValue,
): value is SerializableSpeakerReference {
  return typeof value === "object" && value !== null && value.kind === "speakerReference";
}

export function isDuration(value: SerializableRuntimeValue): value is SerializableRuntimeDuration {
  return typeof value === "object" && value !== null && value.kind === "duration";
}

export function isCalendarDuration(
  value: SerializableRuntimeValue,
): value is SerializableRuntimeCalendarDuration {
  return typeof value === "object" && value !== null && value.kind === "calendarDuration";
}

export function isAngle(value: SerializableRuntimeValue): value is SerializableRuntimeAngle {
  return typeof value === "object" && value !== null && value.kind === "angle";
}

export function isAnyDuration(
  value: SerializableRuntimeValue,
): value is SerializableRuntimeDuration | SerializableRuntimeCalendarDuration {
  return isDuration(value) || isCalendarDuration(value);
}

export function isTimerHandle(value: SerializableRuntimeValue): value is SerializableTimerHandle {
  return typeof value === "object" && value !== null && value.kind === "timerHandle";
}

export function isMediaHandle(value: SerializableRuntimeValue): value is SerializableMediaHandle {
  return typeof value === "object" && value !== null && value.kind === "mediaHandle";
}

export function isPermanentButton(
  value: SerializableRuntimeValue,
): value is SerializablePermanentButtonHandle {
  return typeof value === "object" && value !== null && value.kind === "permanentButtonHandle";
}

export function isMessageHandle(
  value: SerializableRuntimeValue,
): value is SerializableMessageHandle {
  return typeof value === "object" && value !== null && value.kind === "messageHandle";
}

export function isCameraView(
  value: SerializableRuntimeValue,
): value is SerializableCameraViewHandle {
  return typeof value === "object" && value !== null && value.kind === "cameraView";
}

export function isScriptReference(
  value: SerializableRuntimeValue,
): value is SerializableScriptReference {
  return typeof value === "object" && value !== null && value.kind === "script";
}

export function isRegex(value: SerializableRuntimeValue): value is SerializableRegex {
  return typeof value === "object" && value !== null && value.kind === "regex";
}

export function isDate(value: SerializableRuntimeValue): value is SerializableRuntimeDate {
  return typeof value === "object" && value !== null && value.kind === "date";
}

export function isTime(value: SerializableRuntimeValue): value is SerializableRuntimeTime {
  return typeof value === "object" && value !== null && value.kind === "time";
}

export function isDateTime(value: SerializableRuntimeValue): value is SerializableRuntimeDateTime {
  return typeof value === "object" && value !== null && value.kind === "datetime";
}

export function isAbsoluteDateTime(
  value: SerializableRuntimeValue,
): value is SerializableRuntimeAbsoluteDateTime {
  return typeof value === "object" && value !== null && value.kind === "absoluteDateTime";
}

export function isTemporal(value: SerializableRuntimeValue): value is SerializableRuntimeTemporal {
  return isDate(value) || isTime(value) || isDateTime(value) || isAbsoluteDateTime(value);
}
