/**
 * A kept session's cut in Debug's recording (design round 6, #3040 comment 68207): the recording's UUID, and the row of
 * the reply that captured the keep with the journal's rolling digest and units through it. A Continue appends to that
 * recording only where this is its whole end.
 */
export interface RecordingLink {
  readonly uuid: string;
  readonly ordinal: number;
  readonly prefix: string;
  readonly units: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Whether `left` and `right` name the same cut. */
export function sameLink(
  left: RecordingLink | undefined,
  right: RecordingLink | undefined,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.uuid === right.uuid &&
    left.ordinal === right.ordinal &&
    left.prefix === right.prefix &&
    left.units === right.units
  );
}

/** `value`, read back from a keep, as a link; `null` where it is none, which leaves an ordinary keep. */
export function recordingLink(value: unknown): RecordingLink | null {
  if (!isRecord(value)) return null;
  const { uuid, ordinal, prefix, units } = value;
  return typeof uuid === "string" &&
    UUID.test(uuid) &&
    count(ordinal) &&
    ordinal > 0 &&
    count(units) &&
    units > 0 &&
    typeof prefix === "string" &&
    /^[0-9a-f]{64}$/u.test(prefix)
    ? { uuid, ordinal, prefix, units }
    : null;
}
import { isRecord } from "../../../src/values/records.js";

/** Whether `value` is a count: a safe integer, not negative. */
export function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
