import { hasExactKeys, nonNegativeSafeInteger } from "../../plan/validation-support.js";
import type { SourceSpan } from "../../source.js";
import { isPlainRecord } from "../values/plain-data.js";

// The snapshot's and a save's format and revision, and the checks host data shares with their readers, without the
// snapshot model (`state.ts`), whose scope helpers are the engine's, or the save's reader (`save-envelope.ts`).

export const RUNTIME_SNAPSHOT_FORMAT = "teasescript-runtime-snapshot";
export const RUNTIME_SNAPSHOT_VERSION = 102; // #1111
export const SAVE_FORMAT = "teasescript-save";
export const SAVE_VERSION = 12; // #1111

/** Whether `value` is a source span: exactly a start and an end position, the end not before the start. */
export function validSpan(value: unknown): value is SourceSpan {
  return (
    isPlainRecord(value) &&
    hasExactKeys(value, ["start", "end"]) &&
    validPosition(value.start) &&
    validPosition(value.end) &&
    value.end.offset >= value.start.offset
  );
}

function validPosition(value: unknown): value is { offset: number; line: number; column: number } {
  return (
    isPlainRecord(value) &&
    hasExactKeys(value, ["offset", "line", "column"]) &&
    nonNegativeSafeInteger(value.offset) &&
    nonNegativeSafeInteger(value.line) &&
    nonNegativeSafeInteger(value.column)
  );
}

export { positiveSafeInteger } from "../../plan/validation-support.js";
