import type { LockCall, LockInstruction, PlanSourceLocation } from "../../plan/model.js";
import { interactionStringFits } from "../../interaction-limits.js";
import { MAX_LOCK_PUBLIC_KEYS, parsePublicKey } from "../../public-keys.js";
import { internalFault, RuntimeFault } from "../errors.js";
import {
  type ParkedActions,
  assertEventSequenceCapacity,
  type OwingState,
  owedCompletionEvents,
  takeSequenceOwing,
} from "../operations/support.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { type RuntimeSnapshot } from "../snapshot/state.js";
import {
  base64FromBinary,
  holdsStoredFile,
  isRecognizedFileType,
  isStandardBase64,
  OCTET_STREAM,
  storedFileKind,
} from "../host-data/stored-files.js";
import { binaryFromBase64 } from "../values/base64.js";
import { temporalCaptureAt, wallClockAt } from "../host-data/temporal-captures.js";
import { checkTextLength, messageText } from "../values/text-length.js";
import type { CapturedMediaAdmission } from "./capture.js";
import type {
  InteractionOwnerField,
  RuntimeLockActionSnapshot,
  RuntimeLockChoice,
  RuntimeLockNotice,
  RuntimeLockOutcome,
} from "./model.js";
import { lockOptionMessage, malformedPublicKeyMessage } from "../../lock-rules.js";
import { storedFileFix, textOperandMessage } from "../../text-operand-rules.js";
import { describeValue } from "../../values/value-kinds.js";
import { copySpan } from "../../plan/source-location.js";
import { isPlainRecord } from "../values/plain-data.js";
import { ACTION_COMPLETION_EVENTS, isLockNotice, isLockOutcome } from "./model.js";
import { type SourceSpan, USE_DEFAULT } from "../expression-rules/support.js";

// Lock work/ask handoff, stable operands, lazy defaults and answers kept by the Playroom:
// docs/runtime/VALUES-AND-STORAGE.md#locks.

/** The moment the lock dialog suggests for its time lock: 7 days from now (owner decisions, 2026-10-13 and 2026-10-14). */
const SUGGESTED_TIME_LOCK_MS = 7 * 24 * 60 * 60 * 1000;

/** The openers of an encrypt call, in the order the lock dialog shows them. */
const LOCK_CHOICES: readonly RuntimeLockChoice[] = ["timeLock", "password", "publicKey"];

/** The operands of a run: the text, Base64 lock, or stored file, and the written options. */
export interface LockOperands {
  readonly value: SerializableRuntimeValue;
  readonly password: SerializableRuntimeValue | undefined;
  /** The password field of `password: askPassword(...)`, with its hint as text, or `null`. */
  readonly passwordField: RuntimeLockActionSnapshot["passwordField"];
  readonly publicKey: SerializableRuntimeValue | undefined;
  readonly key: SerializableRuntimeValue | undefined;
  readonly timeLock: SerializableRuntimeValue | undefined;
}

/** An encrypt call's written public keys, each as written but trimmed, and a decrypt call's written key. */
interface WrittenKeys {
  readonly publicKeys: readonly string[];
  readonly key: string | null;
}

/**
 * An encrypt call's openers: the password and the time lock's moment it gives, and those the player chooses in the lock
 * dialog, written `true` or, without any written, all of them. A password field gives its password when the call locks.
 */
interface EncryptOpeners {
  readonly password: string | null;
  readonly timeLockMs: number | null;
  readonly publicKeys: readonly string[];
  readonly choices: readonly RuntimeLockChoice[];
}

/** The fields of a session's state a lock's run reads: its stored files, scene time and clock. */
export type LockStepState = Pick<
  RuntimeSnapshot,
  "storedFiles" | "currentSessionTimeMs" | "temporalCaptures"
>;

type LockStep =
  | { readonly result: SerializableRuntimeValue | typeof USE_DEFAULT }
  | {
      readonly phase: RuntimeLockActionSnapshot["phase"];
      readonly value: string;
      readonly password: string | null;
      readonly timeLockMs: number | null;
      readonly choices: readonly RuntimeLockChoice[];
      readonly dialogActionId: number | null;
      readonly notice: RuntimeLockNotice | null;
      readonly passwordField: RuntimeLockActionSnapshot["passwordField"];
      readonly publicKeys: readonly string[];
      readonly key: string | null;
    };

function locks(call: LockCall): boolean {
  return call === "encryptText" || call === "encryptFile";
}

/** An answer a completion handed off: how the step ended, and the result text, file, or notice it carries. */
export interface LockAnswer {
  readonly outcome: RuntimeLockOutcome;
  readonly detail: string | null;
}

/** The answer the completion handed off as a list of one or two texts. */
export function lockAnswer(
  result: SerializableRuntimeValue,
  span: LockInstruction["span"] | SourceSpan,
): LockAnswer {
  const items =
    result !== null && typeof result === "object" && result.kind === "list" ? result.items : [];
  const outcome = items[0];
  const detail = items.length === 2 ? items[1] : null;
  if (
    !isLockOutcome(outcome) ||
    items.length > 2 ||
    (detail !== null && typeof detail !== "string")
  )
    throw new RuntimeFault(
      "TSR050",
      internalFault("The answer of a lock is malformed."),
      copySpan(span),
    );
  return { outcome, detail };
}

export function startLock(
  instruction: LockInstruction,
  operands: LockOperands,
  state: LockStepState,
): LockStep {
  const { value, password, passwordField } = operands;
  const span = instruction.span;
  const call = instruction.call;
  // In the compiler's order, with its code and text: `password:` and `timeLock:`, `key:` and `publicKey:`, whether the
  // call has a way to open, and the value; then what only the runtime checks.
  if (locks(call)) checkOpenerTypes(call, operands, span);
  else if (password !== undefined && typeof password !== "string")
    throw new RuntimeFault(
      "TSV043",
      lockOptionMessage(call, "password", false, describeValue(password)),
      copySpan(span),
    );
  const written = typeof password === "string" ? password : null;
  const keys = writtenKeys(call, operands, span);
  if (call === "decryptText") {
    if (typeof value !== "string")
      throw new RuntimeFault(
        "TSV043",
        textOperandMessage("decryptText", describeValue(value)),
        copySpan(span),
      );
    // Text that is not Base64 is no lock, as for `fromBase64`.
    const binary = binaryFromBase64(value);
    if (binary === undefined) return { result: USE_DEFAULT };
    const lock = base64FromBinary(binary);
    return passwordField === null
      ? workStep(lock, written, null, keys)
      : fieldStep(lock, passwordField, keys);
  }
  if (call === "decryptFile") {
    const file = storedFile(call, value, state, span);
    return passwordField === null
      ? workStep(file, written, null, keys)
      : fieldStep(file, passwordField, keys);
  }
  const openers = encryptOpeners(operands, keys);
  const closed =
    openers.choices.length === 0 &&
    openers.password === null &&
    passwordField === null &&
    openers.timeLockMs === null &&
    openers.publicKeys.length === 0;
  const noWay = (because: string) =>
    `${call}(...) has no way to open, because ${because}, so nothing could ever open it. Give one of them a value, or true to let the player choose.`;
  // The compiler sees openers written false, not an empty list of public keys.
  if (closed && operands.publicKey === false)
    throw new RuntimeFault(
      "TSV043",
      noWay("'password:', 'publicKey:', and 'timeLock:' are all false"),
      copySpan(span),
    );
  const text = call === "encryptText" ? value : storedFile(call, value, state, span);
  if (typeof text !== "string")
    throw new RuntimeFault(
      "TSV043",
      textOperandMessage("encryptText", describeValue(text)),
      copySpan(span),
    );
  if (closed)
    throw new RuntimeFault(
      "TSR059",
      noWay("'publicKey:' holds no key and 'password:' and 'timeLock:' are false"),
      copySpan(span),
    );
  if (keys.publicKeys.length > MAX_LOCK_PUBLIC_KEYS)
    throw new RuntimeFault(
      "TSR059",
      `'publicKey:' of ${call}(...) has ${keys.publicKeys.length} public keys, but a lock holds at most ${MAX_LOCK_PUBLIC_KEYS}.`,
      copySpan(span),
    );
  // An opener written `true`, or each without any written, is chosen by the player in the Playroom's lock dialog, after
  // the password field of `password: askPassword(...)` asked for its password.
  if (openers.choices.length > 0 || passwordField !== null)
    return dialogStep(call, text, openers, passwordField, state, span);
  return workStep(text, openers.password, openers.timeLockMs, keys);
}

/**
 * The openers of an encrypt call, whose types `checkOpenerTypes` and `writtenKeys` checked: `password:` takes text,
 * `timeLock:` a moment, `publicKey:` public keys, and each also `true`, which lets the player choose it, or `false`,
 * which leaves it out. A call writes each opener or none (plan validation).
 */
function checkOpenerTypes(
  call: LockCall,
  { password, timeLock }: LockOperands,
  span: LockInstruction["span"],
): void {
  if (password !== undefined && typeof password !== "string" && typeof password !== "boolean")
    throw new RuntimeFault(
      "TSV043",
      lockOptionMessage(call, "password", true, describeValue(password)),
      copySpan(span),
    );
  if (timeLock !== undefined && typeof timeLock !== "boolean" && !isAbsoluteDateTime(timeLock))
    throw new RuntimeFault(
      "TSV043",
      lockOptionMessage(call, "timeLock", true, describeValue(timeLock)),
      copySpan(span),
    );
}

function encryptOpeners(
  { password, passwordField, publicKey, timeLock }: LockOperands,
  { publicKeys }: WrittenKeys,
): EncryptOpeners {
  const written =
    password !== undefined ||
    passwordField !== null ||
    publicKey !== undefined ||
    timeLock !== undefined;
  const chosen = { password, publicKey, timeLock };
  return {
    password: typeof password === "string" ? password : null,
    timeLockMs:
      timeLock !== undefined && isAbsoluteDateTime(timeLock) ? timeLock.epochMilliseconds : null,
    publicKeys,
    choices: LOCK_CHOICES.filter((choice) => !written || chosen[choice] === true),
  };
}

function workStep(
  value: string,
  password: string | null,
  timeLockMs: number | null,
  { publicKeys, key }: WrittenKeys,
): LockStep {
  return {
    phase: "work",
    value,
    password,
    timeLockMs,
    choices: [],
    dialogActionId: null,
    notice: null,
    passwordField: null,
    publicKeys,
    key,
  };
}

/**
 * The checked `publicKey:` of an encrypt call, a public key, a list of them, `true`, or `false`, and `key:` of a decrypt
 * call, text. A public key is an age recipient, `age1…`, or an OpenSSH Ed25519 key, `ssh-ed25519 AAAA…`.
 */
function writtenKeys(
  call: LockCall,
  { publicKey, key }: LockOperands,
  span: LockInstruction["span"],
): WrittenKeys {
  if (key !== undefined && typeof key !== "string")
    throw new RuntimeFault(
      "TSV043",
      lockOptionMessage(call, "key", false, describeValue(key)),
      copySpan(span),
    );
  const written =
    publicKey === undefined || typeof publicKey === "boolean"
      ? []
      : publicKey !== null && typeof publicKey === "object" && publicKey.kind === "list"
        ? publicKey.items
        : [publicKey];
  const publicKeys: string[] = [];
  for (const item of written) {
    if (typeof item !== "string")
      throw new RuntimeFault(
        "TSV043",
        lockOptionMessage(call, "publicKey", true, describeValue(item), item !== publicKey),
        copySpan(span),
      );
    if (parsePublicKey(item) === null)
      throw new RuntimeFault(
        "TSV043",
        malformedPublicKeyMessage(call, JSON.stringify(messageText(item))),
        copySpan(span),
      );
    publicKeys.push(item.trim());
  }
  return { publicKeys, key: key ?? null };
}

/** The password field of a decrypt call's `password: askPassword(...)`, which asks before the call opens. */
function fieldStep(
  value: string,
  passwordField: NonNullable<RuntimeLockActionSnapshot["passwordField"]>,
  { key }: WrittenKeys,
): LockStep {
  return {
    phase: "ask",
    value,
    password: null,
    timeLockMs: null,
    choices: [],
    dialogActionId: null,
    notice: null,
    passwordField,
    publicKeys: [],
    key,
  };
}

/**
 * An encrypt call's password field, of `password: askPassword(...)`, and the lock dialog, which asks the player for the
 * openers they choose, a chosen time lock suggested 7 days from now. The step after them locks with the openers the call
 * gives and what the player gave.
 */
function dialogStep(
  call: LockCall,
  value: string,
  { password, timeLockMs, publicKeys, choices }: EncryptOpeners,
  passwordField: RuntimeLockActionSnapshot["passwordField"],
  state: LockStepState,
  span: LockInstruction["span"],
): LockStep {
  return {
    phase: "ask",
    value,
    password,
    timeLockMs: choices.includes("timeLock") ? suggestedTimeLockMs(call, state, span) : timeLockMs,
    choices,
    dialogActionId: null,
    notice: null,
    passwordField,
    publicKeys,
    key: null,
  };
}

/** The moment the lock dialog suggests: 7 days after the current moment, as `getAbsoluteDateTime()` gives it. */
function suggestedTimeLockMs(
  call: LockCall,
  state: LockStepState,
  span: LockInstruction["span"],
): number {
  const now = state.currentSessionTimeMs;
  const epochMs = wallClockAt(temporalCaptureAt(state.temporalCaptures, now), now);
  if (epochMs === undefined)
    throw new RuntimeFault(
      "TSR064",
      `${call}(...) needs the current time to suggest a time lock, but this Playroom supplied no clock when the session started or continued.`,
      copySpan(span),
    );
  return epochMs + SUGGESTED_TIME_LOCK_MS;
}

/**
 * A later run, with the answer to the step that `actionId` asked for: the result, the default, a failure, or the next
 * step, which asks the player, or works with what they typed.
 */
export function nextLockStep(
  instruction: LockInstruction,
  operands: LockOperands,
  { outcome, detail }: LockAnswer,
  actionId: number,
  state: LockStepState,
): LockStep {
  const span = instruction.span;
  const call = instruction.call;
  switch (outcome) {
    case "locked":
    case "opened":
      if (detail === null) throw malformed(call, span);
      if (call === "encryptText" || call === "decryptText")
        checkTextLength(detail.length, `${call}(...)`, span);
      return { result: detail };
    case "notOpened":
    case "cancelled":
      return { result: USE_DEFAULT };
    case "unreadable":
      throw new RuntimeFault(
        "TSR085",
        `${call}(...) could not read the stored file it ${locks(call) ? "locks" : "opens"}, because this browser no longer has it or could not read it. Take, choose, or store the file again.`,
        copySpan(span),
      );
    case "failed":
      throw new RuntimeFault(
        "TSR086",
        `${call}(...) could not ${locks(call) ? "lock" : "open"} here, because this browser cannot encrypt on this page or could not keep the result. Open the Playroom over https, and make sure the browser has room to store files.`,
        copySpan(span),
      );
    case "ask":
    case "submitted": {
      // The operands were checked when the first run asked.
      const value = startValue(call, operands.value);
      const field = operands.passwordField;
      const keys = writtenKeys(call, operands, span);
      if (!locks(call)) {
        if (outcome === "submitted")
          return {
            ...workStep(value, null, null, keys),
            dialogActionId: actionId,
            passwordField: field,
          };
        // The password field asks again for a password that this Playroom no longer has.
        if (field !== null) return fieldStep(value, field, keys);
        return {
          phase: "ask",
          value,
          password: null,
          timeLockMs: null,
          choices: [],
          dialogActionId: null,
          notice: isLockNotice(detail) ? detail : null,
          passwordField: null,
          publicKeys: [],
          key: null,
        };
      }
      checkOpenerTypes(call, operands, span);
      const openers = encryptOpeners(operands, keys);
      // The step after the dialog locks with what the player gave there, instead of the moment it suggested.
      if (outcome === "submitted")
        return {
          phase: "work",
          value,
          password: openers.password,
          timeLockMs: openers.choices.includes("timeLock") ? null : openers.timeLockMs,
          choices: openers.choices,
          dialogActionId: actionId,
          notice: null,
          passwordField: field,
          publicKeys: openers.publicKeys,
          key: null,
        };
      // The password field and the lock dialog ask again, a chosen time lock suggested from now.
      return dialogStep(call, value, openers, field, state, span);
    }
  }
}

/** The value a later step asks for: the text or file as the first run passed it on, Base64 lock text standard again. */
function startValue(call: LockCall, value: SerializableRuntimeValue): string {
  if (typeof value !== "string") throw new TypeError(`${call}(...) asked again without its value.`);
  if (call !== "decryptText") return value;
  const binary = binaryFromBase64(value);
  if (binary === undefined) throw new TypeError("decryptText(...) asked again without its lock.");
  return base64FromBinary(binary);
}

function malformed(call: LockCall, span: LockInstruction["span"]): RuntimeFault {
  return new RuntimeFault(
    "TSR050",
    internalFault(`The answer of the Playroom does not fit ${call}(...).`),
    copySpan(span),
  );
}

/** A lock's fields that do not name its owner: what any session's lock record holds. */
export type LockActionCore = Omit<RuntimeLockActionSnapshot, InteractionOwnerField>;

/** The fields a lock's request reads and writes of a session's state, whose actions keep their events' room. */
type LockRequestState = OwingState &
  Pick<RuntimeSnapshot, "nextActionId" | "nextEventSequence" | "currentSessionTimeMs">;

/**
 * The lock step `step` of `call` asked for on any session's state: `owner()`'s fields after its number, leaving room for
 * its request and completion and those of the state's actions and of `parked()` (`TSR051` at `span` when out of action
 * or event numbers). The caller makes it the foreground action and publishes it.
 */
export function requestedLock<Owner extends object>(
  state: LockRequestState,
  call: LockCall,
  step: Exclude<LockStep, { readonly result: unknown }>,
  owner: () => Owner,
  parked: () => ParkedActions,
  span: SourceSpan | PlanSourceLocation,
): LockActionCore & Owner {
  if (!Number.isSafeInteger(state.nextActionId) || state.nextActionId >= Number.MAX_SAFE_INTEGER)
    throw new RuntimeFault(
      "TSR051",
      internalFault("The session has used up its action numbers."),
      copySpan(span),
    );
  const owed = owedCompletionEvents(state, parked());
  // The request and the completion, besides what active actions reserve.
  assertEventSequenceCapacity(state, 1 + ACTION_COMPLETION_EVENTS.lock + owed, span);
  const requestEventSequence = takeSequenceOwing(state, owed);
  const head: Pick<LockActionCore, "kind" | "actionId"> = {
    kind: "lock",
    actionId: state.nextActionId,
  };
  const tail: Omit<LockActionCore, "kind" | "actionId"> = {
    createdAtMs: state.currentSessionTimeMs,
    requestEventSequence,
    call,
    phase: step.phase,
    value: step.value,
    password: step.password,
    timeLockMs: step.timeLockMs,
    choices: step.choices,
    dialogActionId: step.dialogActionId,
    notice: step.notice,
    passwordField: step.passwordField,
    publicKeys: step.publicKeys,
    key: step.key,
    resumes: 0,
  };
  // The owner's fields stand after the action number, as a snapshot's record orders them.
  const action: LockActionCore & Owner = Object.freeze(Object.assign({}, head, owner(), tail));
  state.nextActionId += 1;
  return action;
}

function storedFile(
  call: "encryptFile" | "decryptFile",
  value: SerializableRuntimeValue,
  state: Pick<RuntimeSnapshot, "storedFiles">,
  span: LockInstruction["span"],
): string {
  if (typeof value === "string" && holdsStoredFile(state.storedFiles, value)) return value;
  throw new RuntimeFault(
    typeof value === "string" ? "TSR059" : "TSV043",
    typeof value === "string"
      ? `${call}(...) ${call === "encryptFile" ? "locks" : "opens"} a stored file, but ${JSON.stringify(messageText(value))} is not one. ${storedFileFix(call)}`
      : textOperandMessage(call, describeValue(value)),
    copySpan(span),
  );
}

function isAbsoluteDateTime(
  value: SerializableRuntimeValue,
): value is { readonly kind: "absoluteDateTime"; readonly epochMilliseconds: number } {
  return value !== null && typeof value === "object" && value.kind === "absoluteDateTime";
}

export type LockCompletion =
  | {
      readonly ok: true;
      readonly outcome: RuntimeLockOutcome;
      readonly detail: string | null;
      /** The stored file the Playroom kept: a locked file, or an opened file of its type's kind. */
      readonly stored: string | null;
    }
  | { readonly ok: false; readonly message: string };

/**
 * Checks the host's answer for its call and phase; the initial unlock dialog is allowed only without a written password or key.
 * Payloads, lost-answer retries and stored-file admission: docs/runtime/VALUES-AND-STORAGE.md#locks.
 */
export function resolveLockCompletion(
  payload: unknown,
  action: Pick<
    LockActionCore,
    "call" | "phase" | "passwordField" | "dialogActionId" | "password" | "key"
  >,
  admission: CapturedMediaAdmission | undefined,
): LockCompletion {
  if (!isPlainRecord(payload)) return invalidLockPayload();
  const keys = Object.keys(payload).sort().join(",");
  const encrypts = locks(action.call);
  const ok = (
    outcome: RuntimeLockOutcome,
    detail: string | null = null,
    stored: string | null = null,
  ) => ({ ok: true, outcome, detail, stored }) as const;
  if (action.phase === "ask") {
    if (payload.kind === "submitted" && keys === "kind") return ok("submitted");
    // The unlock dialog has Cancel; the password field, like any ask, has none.
    if (
      payload.kind === "cancelled" &&
      keys === "kind" &&
      !encrypts &&
      action.passwordField === null
    )
      return ok("cancelled");
    return invalidLockPayload();
  }
  switch (payload.kind) {
    case "locked":
      if (!encrypts) break;
      if (action.call === "encryptText") {
        if (
          keys !== "kind,text" ||
          typeof payload.text !== "string" ||
          !isStandardBase64(payload.text)
        )
          break;
        return ok("locked", payload.text);
      }
      if (keys !== "file,kind" || !storedReference(payload.file)) break;
      if (admission?.holds(payload.file, "file") !== true)
        return { ok: false, message: "The locked file is not stored media of this host." };
      return ok("locked", payload.file, payload.file);
    case "opened":
      if (encrypts) break;
      if (action.call === "decryptText") {
        if (keys !== "kind,text" || typeof payload.text !== "string") break;
        return ok("opened", payload.text);
      }
      if (
        keys !== "file,kind,type" ||
        !storedReference(payload.file) ||
        typeof payload.type !== "string" ||
        !(isRecognizedFileType(payload.type) || payload.type === OCTET_STREAM)
      )
        break;
      if (admission?.holds(payload.file, storedFileKind(payload.type)) !== true)
        return { ok: false, message: "The opened file is not stored media of this host." };
      return ok("opened", payload.file, payload.file);
    case "notOpened":
      if (encrypts || keys !== "kind") break;
      return ok("notOpened");
    case "failed":
      if (
        keys !== "kind,reason" ||
        (payload.reason !== "unavailable" &&
          (payload.reason !== "unreadable" ||
            action.call === "encryptText" ||
            action.call === "decryptText"))
      )
        break;
      return ok(payload.reason === "unreadable" ? "unreadable" : "failed");
    case "ask": {
      // Only the dialog's own call asks: a decrypt call without `password:` or `key:`, or one whose typed answer was
      // lost. The password field asks again only for a password this Playroom no longer has, also with a written key. A
      // wrong password or key was typed in the dialog.
      const asksAgain =
        encrypts || action.passwordField !== null
          ? action.dialogActionId !== null
          : action.password === null && action.key === null;
      if (!asksAgain) break;
      if (keys === "kind") return ok("ask");
      if (
        encrypts ||
        action.passwordField !== null ||
        keys !== "kind,notice" ||
        !isLockNotice(payload.notice) ||
        (payload.notice !== "unreachable" && action.dialogActionId === null)
      )
        break;
      return ok("ask", payload.notice);
    }
  }
  return invalidLockPayload();
}

function storedReference(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && interactionStringFits(value);
}

function invalidLockPayload(): LockCompletion {
  return {
    ok: false,
    message:
      "Lock completion payload must be { kind: 'locked', text | file }, { kind: 'opened', text | file, type }, { kind: 'notOpened' }, { kind: 'failed', reason }, or { kind: 'ask', notice? } for a step, or { kind: 'submitted' } or { kind: 'cancelled' } for a dialog.",
  };
}
