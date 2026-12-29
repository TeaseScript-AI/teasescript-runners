import { adoptParsedJson } from "../../external-data-capture.js";
import { isNativeStackExhaustion } from "../../stack-exhaustion.js";
import { MAX_TEXT_LENGTH } from "../values/text-length.js";
import { textSha256 } from "../values/sha256.js";
import {
  CheckpointError,
  checkpointError,
  serializeValidatedRuntimeJsonWithin,
} from "./checkpoint-json.js";
import { positiveSafeInteger, SAVE_FORMAT, SAVE_VERSION } from "./snapshot-format.js";

// A save's envelope, `{format, version, code, state, checksum}` in this order: `checksum` is the SHA-256 of the text
// before `,"checksum"`, in UTF-8 (ADR 0028 point 5). The reader refuses, in order: size `TSK004`, JSON `TSK003`, format
// and version `TSK001`, shape `TSK002`, interface `TSK005`, code `TSK006`, checksum `TSK007`. It checks nothing the state
// holds: a text that does not match its checksum is refused whole.

/** Which code a save belongs to: the plan's SHA-256, the generator's version and the engine interface level. */
export interface SaveCodeIdentity {
  /** `"sha256:"` and 64 lowercase hexadecimal digits. */
  readonly plan: string;
  /** A positive safe integer. */
  readonly generator: number;
  /** A positive safe integer. */
  readonly runtimeAbi: number;
}

/** What the reader checks a save against: the loaded build's identity and the interface levels this runtime runs. */
export interface SaveExpectation {
  readonly code: SaveCodeIdentity;
  readonly supportedRuntimeAbis: readonly number[];
}

/** A save after steps 1 to 7: its code identity, its state captured as plain data, and the checksum it verified. */
export interface ReadSave {
  readonly code: SaveCodeIdentity;
  readonly state: unknown;
  /** `"sha256:"` and the SHA-256 of the text before it, which fixes the whole text. */
  readonly checksum: string;
}

const ENVELOPE_KEYS = ["format", "version", "code", "state", "checksum"] as const;
const CODE_KEYS = ["plan", "generator", "runtimeAbi"] as const;
const PLAN_HASH = /^sha256:[0-9a-f]{64}$/;
/** What a save's text ends with after the text its checksum covers, the hexadecimal digits between the two parts. */
const CHECKSUM_OPEN = ',"checksum":"sha256:';
const CHECKSUM_CLOSE = '"}';
const CHECKSUM_LENGTH = CHECKSUM_OPEN.length + 64 + CHECKSUM_CLOSE.length;

/** The save's text: the envelope's keys and `code`'s in their order, `state` as it is given, then its checksum. */
export function writeSave(code: SaveCodeIdentity, state: unknown): string {
  return writeSaveWithin(code, state, MAX_TEXT_LENGTH);
}

/** `writeSave` with `limit` as the longest text it writes (`TSK004` beyond it); tests give a small one. */
export function writeSaveWithin(code: SaveCodeIdentity, state: unknown, limit: number): string {
  const json = serializeValidatedRuntimeJsonWithin(
    {
      format: SAVE_FORMAT,
      version: SAVE_VERSION,
      code: { plan: code.plan, generator: code.generator, runtimeAbi: code.runtimeAbi },
      state,
    },
    limit - CHECKSUM_LENGTH + 1,
  );
  const covered = json.slice(0, -1);
  return `${covered}${CHECKSUM_OPEN}${textSha256(covered)}${CHECKSUM_CLOSE}`;
}

/** A save's text, through steps 1 to 7, its state then adopted as plain data. */
export function readSaveText(text: string, expected: SaveExpectation): ReadSave {
  return readSaveTextWithin(text, expected, MAX_TEXT_LENGTH);
}

/** `readSaveText` with `limit` as the longest text it reads; tests give a small one. */
export function readSaveTextWithin(
  text: string,
  expected: SaveExpectation,
  limit: number,
): ReadSave {
  if (text.length > limit)
    throw checkpointError(
      "TSK004",
      `The save is too large to read: it is longer than the limit of ${limit.toLocaleString("en-US")} characters.`,
      "$",
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (isNativeStackExhaustion(error)) throw tooDeep();
    if (!(error instanceof SyntaxError)) throw error;
    throw checkpointError("TSK003", `The save is not valid JSON: ${error.message}`, "$");
  }
  // The format and version come first, so that a save of another revision, whose envelope may differ, is refused as
  // such.
  const named = isOwnRecord(parsed) ? parsed : {};
  if (named.format !== SAVE_FORMAT)
    throw checkpointError("TSK001", "The save is not of the format teasescript-save.", "$.format");
  if (named.version !== SAVE_VERSION)
    throw checkpointError(
      "TSK001",
      `The save's version is not ${SAVE_VERSION}, the one this runtime reads.`,
      "$.version",
    );
  const envelope = byDescriptor(parsed, ENVELOPE_KEYS, "$");
  const code = byDescriptor(envelope.code, CODE_KEYS, "$.code");
  const runtimeAbi = code.runtimeAbi;
  if (!positiveSafeInteger(runtimeAbi) || !expected.supportedRuntimeAbis.includes(runtimeAbi))
    throw checkpointError(
      "TSK005",
      positiveSafeInteger(runtimeAbi)
        ? `The save needs engine interface ${runtimeAbi}; this runtime has ${expected.supportedRuntimeAbis.join(", ")}.`
        : "The save names no engine interface: its runtimeAbi is not a positive whole number.",
      "$.code.runtimeAbi",
    );
  const otherCode = (key: string) =>
    checkpointError("TSK006", "The save belongs to other code.", `$.code.${key}`);
  const { plan, generator } = code;
  if (!isPlanHash(plan) || plan !== expected.code.plan) throw otherCode("plan");
  if (!positiveSafeInteger(generator) || generator !== expected.code.generator)
    throw otherCode("generator");
  if (runtimeAbi !== expected.code.runtimeAbi) throw otherCode("runtimeAbi");
  checkChecksum(text, envelope.checksum);
  // EVIDENCE: the checksum: the writer wrote no number that is not finite, the one thing adoption stops at.
  adoptParsedJson(envelope.state, false);
  return Object.freeze({
    code: Object.freeze({ plan, generator, runtimeAbi }),
    state: envelope.state,
    // EVIDENCE: validation: `checkChecksum` found it the text's own, a string.
    checksum: envelope.checksum as string,
  });
}

/**
 * Refuses `TSK007` unless `text` is well formed and ends with its `checksum`, the SHA-256 of the text before it: the
 * text as it was written with that checksum. A lone surrogate, which UTF-8 cannot hold, is never in a text the writer
 * writes.
 */
function checkChecksum(text: string, checksum: unknown): void {
  const covered = text.length - CHECKSUM_LENGTH;
  if (
    typeof checksum !== "string" ||
    !isPlanHash(checksum) ||
    !text.isWellFormed() ||
    !text.endsWith(`${CHECKSUM_OPEN}${checksum.slice(7)}${CHECKSUM_CLOSE}`) ||
    textSha256(text.slice(0, covered)) !== checksum.slice(7)
  )
    throw checkpointError(
      "TSK007",
      "The save is not the text the runtime wrote: its checksum does not match.",
      "$.checksum",
    );
}

function isOwnRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The own data properties `keys` of `value`, in this order and no others, read by descriptor: a plain object (not an
 * array, its prototype `Object.prototype` or null) whose keys are each an enumerable data property. A reflection that
 * throws, such as a proxy's trap, is a refusal like any other shape.
 */
function byDescriptor<const K extends string>(
  value: unknown,
  keys: readonly K[],
  path: string,
): Record<K, unknown> {
  const refuse = () =>
    checkpointError(
      "TSK002",
      `${path === "$" ? "The save" : path} must be an object of exactly ${keys.join(", ")}, in this order, each a plain value.`,
      path,
    );
  if (typeof value !== "object" || value === null) throw refuse();
  const captured: Record<string, unknown> = {};
  try {
    if (Array.isArray(value)) throw refuse();
    const prototype = Reflect.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw refuse();
    const own = Reflect.ownKeys(value);
    if (own.length !== keys.length || own.some((key, index) => key !== keys[index])) throw refuse();
    for (const key of keys) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor))
        throw refuse();
      captured[key] = descriptor.value;
    }
  } catch {
    throw refuse();
  }
  // EVIDENCE: validation: the loop above captured exactly `keys`.
  return captured as Record<K, unknown>;
}

function tooDeep() {
  return checkpointError("TSK002", "The save is nested deeper than this host can read.", "$");
}

function isPlanHash(value: unknown): value is string {
  return typeof value === "string" && PLAN_HASH.test(value);
}

/** Whether `value` has a save's envelope as the reader takes it (`byDescriptor`), whatever it holds. */
export function hasSaveEnvelope(value: unknown): boolean {
  return unlessRefused(() => byDescriptor(value, ENVELOPE_KEYS, "$")) !== null;
}

/**
 * Whether `value` is a save as the reader takes its envelope and `code` (their shape, by `byDescriptor`), of the save's
 * format, with a well-formed version and code identity, whatever revision, code and state it holds.
 */
export function identifiesSave(value: unknown): boolean {
  const envelope = unlessRefused(() => byDescriptor(value, ENVELOPE_KEYS, "$"));
  const code = unlessRefused(() => byDescriptor(envelope?.code, CODE_KEYS, "$.code"));
  return (
    envelope !== null &&
    code !== null &&
    envelope.format === SAVE_FORMAT &&
    positiveSafeInteger(envelope.version) &&
    isPlanHash(code.plan) &&
    positiveSafeInteger(code.generator) &&
    positiveSafeInteger(code.runtimeAbi)
  );
}

/**
 * The reader's refusal of `value`'s ordered envelope or ordered `code` (`byDescriptor`), whatever they hold, or `null`;
 * `null` for a save of another version too, whose envelope may differ and which the reader refuses as such (`TSK001`).
 */
export function saveEnvelopeRefusal(value: unknown): CheckpointError | null {
  if (isOwnRecord(value) && value.version !== SAVE_VERSION) return null;
  try {
    byDescriptor(byDescriptor(value, ENVELOPE_KEYS, "$").code, CODE_KEYS, "$.code");
    return null;
  } catch (error) {
    if (error instanceof CheckpointError) return error;
    throw error;
  }
}

/** `read`'s result, or `null` when the reader refuses the shape it reads. */
function unlessRefused<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof CheckpointError) return null;
    throw error;
  }
}
