import { INSTRUCTION_PLAN_FORMAT, INSTRUCTION_PLAN_VERSION } from "../../src/plan/model.js";
import {
  positiveSafeInteger,
  RUNTIME_ABI,
  RUNTIME_SNAPSHOT_FORMAT,
  RUNTIME_SNAPSHOT_VERSION,
  SAVE_FORMAT,
  SAVE_VERSION,
} from "../../src/session-formats.js";
import type { KeptBuildIdentity } from "./kept-build-identity.js";

/*
 * Whether a kept session's plan or state names another well-formed revision
 * (docs/DATA-AND-API.md#refusals-of-an-import-or-a-kept-session).
 */

/** A revision the data names, and the one this Playroom reads in its place. */
export interface OtherRevision {
  readonly saved: number;
  readonly supported: number;
}

/** Where and how a reader refused the data: its `CheckpointError`'s code and path. */
export interface Refusal {
  readonly code: string;
  readonly path: string;
}

/** The held build's code by the revisions a save names beside its plan. */
type HeldCode = Pick<KeptBuildIdentity, "generator" | "runtimeAbi">;

/** A format a reader of the Playroom's session data reads. */
type SessionFormat =
  typeof SAVE_FORMAT | typeof INSTRUCTION_PLAN_FORMAT | typeof RUNTIME_SNAPSHOT_FORMAT;

/**
 * The other revision that `data` of `format` names: its own, whatever a reader refused; else, given a `refusal` of code
 * `TSK005` of a save at the Playroom's revision, its engine interface's, and of code `TSK006` at its generator or engine
 * interface, that one's beside the `held` build's.
 */
function otherRevision(
  data: unknown,
  format: SessionFormat,
  refusal: Refusal | null = null,
  held: HeldCode | null = null,
): OtherRevision | null {
  if (!isRecord(data) || data["format"] !== format) return null;
  const supported = supportedRevision(format);
  const saved = data["version"];
  if (positiveSafeInteger(saved) && saved !== supported) return { saved, supported };
  if (refusal === null || saved !== supported || format !== SAVE_FORMAT) return null;
  if (refusal.code === "TSK005") return interfaceRevision(data);
  if (refusal.code !== "TSK006" || held === null) return null;
  if (refusal.path === "$.code.generator") return codeRevision(data, "generator", held);
  return refusal.path === "$.code.runtimeAbi" ? codeRevision(data, "runtimeAbi", held) : null;
}

/** A save's engine interface, which its reader refused as one this runtime does not run (`readGeneratedSave`). */
function interfaceRevision(save: Readonly<Record<string, unknown>>): OtherRevision | null {
  const code = save["code"];
  const runtimeAbi = isRecord(code) ? code["runtimeAbi"] : undefined;
  return positiveSafeInteger(runtimeAbi) ? { saved: runtimeAbi, supported: RUNTIME_ABI } : null;
}

/** A save's `part` of its code other than the `held` build's, which its reader alone compares (`readGeneratedSave`). */
function codeRevision(
  save: Readonly<Record<string, unknown>>,
  part: keyof HeldCode,
  held: HeldCode,
): OtherRevision | null {
  const code = save["code"];
  const saved = isRecord(code) ? code[part] : undefined;
  return positiveSafeInteger(saved) && saved !== held[part]
    ? { saved, supported: held[part] }
    : null;
}

/** `otherRevision` of the data `json` holds; `null` for text that is not JSON. */
export function otherRevisionIn(
  json: string,
  format: SessionFormat,
  refusal: Refusal | null = null,
  held: HeldCode | null = null,
): OtherRevision | null {
  return otherRevision(recordIn(json), format, refusal, held);
}

/** The format the data `json` holds names; `null` for text that is not JSON or data that names none. */
export function formatIn(json: string): string | null {
  const format = recordIn(json)?.["format"];
  return typeof format === "string" ? format : null;
}

function supportedRevision(format: SessionFormat): number {
  switch (format) {
    case SAVE_FORMAT:
      return SAVE_VERSION;
    case INSTRUCTION_PLAN_FORMAT:
      return INSTRUCTION_PLAN_VERSION;
    case RUNTIME_SNAPSHOT_FORMAT:
      return RUNTIME_SNAPSHOT_VERSION;
  }
}

/** The object the data `json` holds; `null` for text that is not JSON or data that is no object. */
function recordIn(json: string): Readonly<Record<string, unknown>> | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  return isRecord(data) ? data : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
