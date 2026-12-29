import type { LockActionOf, RuntimeLockChoice, RuntimeLockNotice } from "../../src/index.js";
import {
  fileType,
  OCTET_STREAM,
  storedFileKind,
} from "../../src/runtime/host-data/stored-files.js";
import type { LockServices, ReadLock } from "./content-lock.js";
import { MAX_LOCK_PUBLIC_KEYS, parsePublicKey, type PublicKey } from "../../src/public-keys.js";
import { answerRecord, dropAnswer, sendAnswer, type AnswerRecord } from "../media/answer-media.js";
import { heldMedia } from "../engine-bridge/held-media.js";
import {
  endsQuietly,
  refusalCode,
  type RequestOrigin,
  type ServiceSection,
} from "../runtime/player-bridge.js";
import type { PlayerLockAnswer } from "../runtime/runtime-adapter.js";
import { activePlayerRuntimeLock, type PlayerSession } from "../runtime/runtime-view.js";
import type { PlayerDiagnostic } from "../media/session-camera.js";
import { base64FromBytes, bytesFromBase64, type FileStoreMedia } from "../media/stored-files.js";

/**
 * A dialog of a lock (V30 §13, docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md "Foreground interaction presentation"): the lock dialog
 * of an encrypt call, with the openers the player chooses, the unlock dialog of a decrypt call, with what opens this
 * lock, or the composer's password field of `password: askPassword(...)`.
 */
export type LockDialog =
  | {
      readonly kind: "lock";
      readonly key: string;
      readonly actionId: number;
      /** The openers the player chooses, in the order the dialog shows them. */
      readonly choices: readonly RuntimeLockChoice[];
      /** The moment the lock dialog suggests for a chosen time lock, 7 days from now, in epoch milliseconds. */
      readonly suggestedTimeLockMs: number | null;
      /** The openers the call itself gives besides them: a password, a time lock, and how many public keys. */
      readonly given: {
        readonly password: boolean;
        readonly timeLock: boolean;
        readonly publicKeys: number;
      };
    }
  | {
      readonly kind: "unlock";
      readonly key: string;
      readonly actionId: number;
      /** Whether a password opens it. */
      readonly password: boolean;
      /**
       * The ASCII armor of its age file, the unlock request for the owners of its private keys, or `null` without a
       * public key opener.
       */
      readonly ageText: string | null;
      /** The moments its time locks open at, in epoch milliseconds. */
      readonly moments: readonly number[];
      readonly notice: RuntimeLockNotice | null;
    }
  | {
      readonly kind: "password";
      readonly key: string;
      readonly actionId: number;
      /** Whether a "Repeat password" field asks for it again, as for an encrypt call. */
      readonly repeat: boolean;
      /** The `hint:` of `askPassword`, or `null`. */
      readonly hint: string | null;
    };

/**
 * What the player gave in a dialog: a password, and the lock dialog's moment, `null` where the player switched its time
 * lock off or the dialog does not ask for one, and the public keys the player gave, one per line, or the unlock
 * dialog's unlock key; nothing for "Try again".
 */
export interface LockDialogInput {
  readonly password: string | null;
  readonly timeLockMs: number | null;
  readonly publicKeys?: readonly string[];
  readonly key?: string | null;
}

export interface LockServiceHost {
  /** The published session, or `null` before one starts. */
  session(): PlayerSession | null;
  /** Identifies the published session; it changes when another session starts. */
  generation(): number;
  /**
   * Runs `body` as one exclusive section of the published session, after the clock's observation inside it, which
   * `observed` gives (`null` once the session no longer owns the UI); `null` without a session, or once a Playroom
   * error stopped it.
   */
  section<T>(
    body: (section: ServiceSection, observed: PlayerSession | null) => Promise<T>,
  ): Promise<T | null>;
  readonly media: FileStoreMedia;
  diagnostic(diagnostic: PlayerDiagnostic): void;
  /** Shows a lock dialog, or none; `busy` while the Playroom locks or opens with what the player gave in it. */
  dialog(dialog: LockDialog | null, busy: boolean): void;
  /** Runs `task` later, after the engine had a chance to run. */
  later(task: () => void): void;
  /** Runs `task` after `delayMs`; the returned function cancels it. */
  after(delayMs: number, task: () => void): () => void;
  /** The browser's WebCrypto, or `undefined` outside a secure context. */
  readonly subtle?: SubtleCrypto | undefined;
  /** The time lock's code, the relays, and the device clock; the browser's by default. */
  readonly crypto?: LockServices;
}

/** The lock code, which the Playroom loads only when a script locks or opens; locking works offline once it is loaded. */
function lockCode() {
  return import("./content-lock.js");
}

const browserLockServices: LockServices = {
  tlock: () => import("./time-lock.js"),
  age: () => import("./age.js"),
  fetch: (input, init) => fetch(input, init),
  nowMs: () => Date.now(),
};

/** A dialog's time lock that has passed by the device clock, but whose beacon was not out yet, is tried this often. */
const LATE_RETRY_MS = 30_000;
/** The longest a single wake waits for a dialog's time lock; a later moment is waited for in several wakes. */
const MAX_WAKE_MS = 60 * 60 * 1000;
/** How long after a round's moment its beacon is asked for, as relays publish it a moment later. */
const ROUND_MARGIN_MS = 2_000;

/**
 * Answers each lock step once and delivers that answer until the runtime settles it, as `FileStoreService` does, and
 * presents a step's dialog. What the player types stays in this service's memory, keyed by the dialog's action, until
 * the step after the dialog uses it; it never reaches the engine, and a reload forgets it, so that step asks again.
 */
export class LockService {
  readonly #host: LockServiceHost;
  readonly #crypto: LockServices;
  /**
   * The answer being made or delivered, with the step it answers; a locked or opened file in it is this service's until
   * the runtime takes it (#1882). Set only through `#replace`.
   */
  #answer: AnswerRecord<PlayerLockAnswer> | null = null;
  /** What the player typed, by `generation:actionId` of the `ask` step whose dialog they answered. */
  readonly #typed = new Map<string, LockDialogInput>();
  /**
   * An encrypt call's lock dialog, for the openers the player chooses, that follows its password field in the same
   * step, and then the password typed in that field, by the step's key.
   */
  #followUp: { readonly key: string; readonly dialog: LockDialog; password: string | null } | null =
    null;
  /** The answers the player gave in a dialog; every other answer, a time lock's wake or a step's work, is the lock's. */
  readonly #players = new WeakSet<AnswerRecord<PlayerLockAnswer>>();
  #dialog: LockDialog | null = null;
  #busy = false;
  /**
   * The unlock dialog being prepared (its lock read and its code loaded), or `null`. Only that preparation may show its
   * dialog or wait for its time lock; a reset or stop retires it, and a newer one replaces it.
   */
  #preparing: { readonly key: string } | null = null;
  #cancelRetry: (() => void) | null = null;
  /** The service under way, for the session generation it began in; another generation's does not hold this one. */
  #turn: { readonly generation: number } | null = null;
  #scheduled = false;
  #stopped = false;

  constructor(host: LockServiceHost) {
    this.#host = host;
    this.#crypto = host.crypto ?? browserLockServices;
  }

  /** Services the published session's lock step soon; call whenever the session changes. */
  request(): void {
    if (this.#scheduled || this.#stopped) return;
    this.#scheduled = true;
    this.#host.later(() => {
      this.#scheduled = false;
      void this.#service();
    });
  }

  /** Stops servicing, for example when the Playroom unmounts; answers still in flight are dropped. */
  stop(): void {
    this.#stopped = true;
    this.reset();
  }

  /** Forgets the answer being made, what was typed, the dialog and its preparation, as for a new or stopped session. */
  reset(): void {
    this.#preparing = null;
    this.#replace(null);
    this.#typed.clear();
    this.#followUp = null;
    this.#showDialog(null);
  }

  /** The player's answer to the dialog shown: what they typed, or nothing to try the time lock again. */
  submit(input: LockDialogInput): void {
    this.#submit(input, "player");
  }

  /** The answer to the dialog shown, the player's or a time lock's wake (`origin`). */
  #submit(input: LockDialogInput, origin: RequestOrigin): void {
    const dialog = this.#dialog;
    if (dialog === null || this.#answer?.key === dialog.key) return;
    const followUp = this.#followUp?.key === dialog.key ? this.#followUp : null;
    // The password field's password waits, in memory, for the lock dialog that follows it.
    if (followUp !== null && dialog.kind === "password") {
      followUp.password = input.password;
      this.#showDialog(followUp.dialog);
      return;
    }
    this.#followUp = null;
    this.#typed.set(
      `${this.#host.generation()}:${dialog.actionId}`,
      followUp === null ? input : { ...input, password: followUp.password },
    );
    const record = this.#given(dialog.key, { kind: "submitted" });
    if (origin === "player") this.#players.add(record);
    this.#replace(record);
    this.#showDialog(dialog, true);
    this.request();
  }

  /** The player cancels the unlock dialog shown, which gives the call's default. */
  cancel(): void {
    const dialog = this.#dialog;
    if (dialog?.kind !== "unlock" || this.#answer?.key === dialog.key) return;
    const record = this.#given(dialog.key, { kind: "cancelled" });
    this.#players.add(record);
    this.#replace(record);
    this.#showDialog(dialog, true);
    this.request();
  }

  async #service(): Promise<void> {
    if (this.#turn?.generation === this.#host.generation() || this.#stopped) return;
    // An answer of a session no longer published is never handed off.
    if (this.#answer !== null && this.#answer.generation !== this.#host.generation())
      this.#replace(null);
    const current = this.#host.session();
    const action = current && activePlayerRuntimeLock(current.state);
    if (!action) {
      // Also while an expiry block interrupts a dialog: it shows again once the block returns.
      this.#showDialog(null);
      return;
    }
    const generation = this.#host.generation();
    // A dialog that asks again after an expiry block is a new presentation, so nothing typed before stays.
    const key = `${generation}:${action.actionId}:${action.resumes}`;
    if (action.phase === "ask" && this.#answer?.key !== key) {
      if (this.#dialog?.key !== key) await this.#present(action, key);
      return;
    }
    const turn = { generation };
    this.#turn = turn;
    try {
      if (this.#answer?.key !== key) {
        // The dialog the player just answered stays, busy, while this step uses what they gave.
        const answered =
          action.dialogActionId !== null && this.#dialog?.actionId === action.dialogActionId;
        this.#showDialog(answered ? this.#dialog : null, answered);
        const typed =
          action.dialogActionId === null
            ? null
            : (this.#typed.get(`${generation}:${action.dialogActionId}`) ?? undefined);
        this.#typed.clear();
        this.#replace(answerRecord(key, generation, this.#work(action, typed)));
      }
      const record = this.#answer!;
      const answer = await record.promise;
      if (!this.#current(record)) return;
      await this.#host.section((section, observed) =>
        this.#deliver(section, observed, record, action, answer),
      );
    } catch (error) {
      // A refusal changed nothing: a basis another op replaced keeps this answer for the next service, a released
      // session needs none, and a Playroom error stop, or the Worker's loss, already dropped it.
      const refused = refusalCode(error);
      if (refused === "session") this.#settled(key);
      else if (refused !== "basis" && !endsQuietly(error)) throw error;
    } finally {
      if (this.#turn === turn) this.#turn = null;
      // A retry, or the next step of the same or a replacing session.
      this.request();
    }
  }

  /**
   * Delivers `answer` in a section, as `CaptureService` does: input happens at the observed time, and whether to send
   * is decided right before each send.
   */
  async #deliver(
    section: ServiceSection,
    observed: PlayerSession | null,
    record: AnswerRecord<PlayerLockAnswer>,
    action: LockActionOf<object>,
    answer: PlayerLockAnswer,
  ): Promise<void> {
    const { key } = record;
    if (!this.#current(record)) return;
    if (!observed || activePlayerRuntimeLock(observed.state)?.actionId !== action.actionId)
      return this.#settled(key);
    const outcome = await this.#send(record, () =>
      section.send(
        "answerLock",
        {
          actionId: action.actionId,
          answer,
          held: heldMedia(this.#host.media, madeLockFiles(answer)),
        },
        observed.revision,
        this.#players.has(record) ? "player" : "automatic",
      ),
    );
    // A reply after a stop or a replacement settles and reports nothing here.
    if (!this.#current(record)) return;
    // `executionPending`: the same answer is offered again in the next service.
    if (outcome.kind === "executionPending") return;
    if (outcome.kind !== "invalidPayload") return this.#settled(key);
    this.#host.diagnostic({ code: "lock-rejected", message: outcome.message });
    // Never leave the script waiting: a step fails, and a dialog's answer is dropped, so the dialog asks again.
    if (action.phase !== "work") {
      this.#settled(key);
      this.#showDialog(null);
      return;
    }
    // The failure is now this step's answer, so a retry offers it, not the lock again.
    const failed: PlayerLockAnswer = { kind: "failed", reason: "unavailable" };
    const fallback = answerRecord(key, record.generation, Promise.resolve(failed));
    this.#replace(fallback);
    await this.#send(fallback, () =>
      section.send(
        "answerLock",
        { actionId: action.actionId, answer: failed, held: null },
        observed.revision,
        "automatic",
      ),
    );
    if (this.#current(fallback)) this.#settled(key);
  }

  #send<R extends { readonly kind: string }>(
    record: AnswerRecord<PlayerLockAnswer>,
    send: () => Promise<R>,
  ): Promise<R> {
    return sendAnswer(
      record,
      send,
      () => this.#answer === record,
      (dropped) => dropAnswer(dropped, madeLockFiles, this.#host.media),
    );
  }

  /** A dialog's answer for the step of `key`, which makes no media. */
  #given(key: string, answer: PlayerLockAnswer): AnswerRecord<PlayerLockAnswer> {
    return answerRecord(key, this.#host.generation(), Promise.resolve(answer));
  }

  /** Makes `next` the answer, letting go of the one before (`dropAnswer`). */
  #replace(next: AnswerRecord<PlayerLockAnswer> | null): void {
    const previous = this.#answer;
    this.#answer = next;
    if (previous !== next) dropAnswer(previous, madeLockFiles, this.#host.media);
  }

  /** Whether `record` is still the answer to deliver: not stopped, not reset or replaced, the same session. */
  #current(record: AnswerRecord<PlayerLockAnswer>): boolean {
    return (
      !this.#stopped && this.#answer === record && this.#host.generation() === record.generation
    );
  }

  #settled(key: string): void {
    if (this.#answer?.key === key) this.#replace(null);
  }

  /** Shows the dialog of a step that asks; without WebCrypto it submits at once, so the next step reports it. */
  async #present(action: LockActionOf<object>, key: string): Promise<void> {
    if (this.#preparing?.key === key) return;
    if (this.#host.subtle === undefined) {
      this.#replace(this.#given(key, { kind: "submitted" }));
      this.request();
      return;
    }
    const encrypts = action.call === "encryptText" || action.call === "encryptFile";
    if (action.passwordField !== null) {
      // The password field asks first, and the lock dialog for the openers the player chooses after it.
      this.#followUp =
        encrypts && action.choices.length > 0
          ? { key, dialog: lockDialog(action, key), password: null }
          : null;
      this.#showDialog(
        {
          kind: "password",
          key,
          actionId: action.actionId,
          repeat: encrypts,
          hint: action.passwordField.hint,
        },
        false,
      );
      return;
    }
    if (encrypts) {
      this.#showDialog(lockDialog(action, key), false);
      return;
    }
    const preparation = { key };
    this.#preparing = preparation;
    const read = await this.#readLock(action).catch(() => null);
    if (!this.#goesOn(preparation)) return;
    // A lock that cannot be read any more is tried again, and its step reports why.
    if (read === null || read === "unreadable") {
      this.#preparing = null;
      this.#replace(this.#given(key, { kind: "submitted" }));
      this.request();
      return;
    }
    const code = await lockCode();
    if (!this.#goesOn(preparation)) return;
    this.#preparing = null;
    const moments = code.timeLockMoments(read);
    this.#showDialog(
      {
        kind: "unlock",
        key,
        actionId: action.actionId,
        password: read.passwords.length > 0,
        ageText: read.ages.length > 0 ? code.armoredAge(read.ages[0]!) : null,
        moments,
        notice: action.notice,
      },
      false,
    );
    // A time lock whose moment comes while the dialog shows opens then, without the player.
    if (moments.length === 0 || action.notice === "unreachable") return;
    const now = this.#crypto.nowMs();
    const next = moments.filter((moment) => moment + ROUND_MARGIN_MS > now);
    const due = next.length > 0 ? Math.min(...next) + ROUND_MARGIN_MS : now + LATE_RETRY_MS;
    // Bounded wakes, each checking the clock again, so a moment far ahead is waited for, never cut short.
    const wake = () => {
      if (this.#dialog?.key !== key || this.#busy) return;
      const remaining = due - this.#crypto.nowMs();
      if (remaining <= 0) this.#submit({ password: null, timeLockMs: null }, "automatic");
      else this.#cancelRetry = this.#host.after(Math.min(remaining, MAX_WAKE_MS), wake);
    };
    wake();
  }

  /**
   * Whether `preparation` goes on after an await: it still owns the preparation (no reset, stop or newer one retired
   * it), and the published session still asks its step. Otherwise it ends, and only while it still owns the preparation
   * does it release it: a step that changed is serviced again, and a session held for now is serviced once it is
   * published.
   */
  #goesOn(preparation: { readonly key: string }): boolean {
    if (this.#preparing !== preparation || this.#stopped) return false;
    const current = this.#host.session();
    const active = current === null ? null : activePlayerRuntimeLock(current.state);
    if (
      active !== null &&
      `${this.#host.generation()}:${active.actionId}:${active.resumes}` === preparation.key &&
      active.phase === "ask"
    )
      return true;
    this.#preparing = null;
    if (current !== null) this.request();
    return false;
  }

  #showDialog(dialog: LockDialog | null, busy = false): void {
    // The lock dialog after a password field is the same step's: the same key, another dialog.
    if (this.#dialog === dialog && this.#busy === busy) return;
    if (this.#dialog?.key !== dialog?.key || busy) {
      this.#cancelRetry?.();
      this.#cancelRetry = null;
    }
    this.#dialog = dialog;
    this.#busy = dialog !== null && busy;
    this.#host.dialog(dialog, this.#busy);
  }

  /** The lock a decrypt step opens, `null` for bytes that are no lock, or `"unreadable"` for a file it cannot read. */
  async #readLock(action: LockActionOf<object>): Promise<ReadLock | null | "unreadable"> {
    const bytes =
      action.call === "decryptText"
        ? bytesFromBase64(action.value)
        : await this.#file(action.value);
    return bytes === null ? "unreadable" : (await lockCode()).readLock(bytes);
  }

  async #file(reference: string): Promise<Uint8Array | null> {
    const record = await this.#host.media.read(reference);
    return record === null ? null : new Uint8Array(await record.data.arrayBuffer());
  }

  /**
   * The answer of a `work` step: the lock or the opened content, or why not. `typed` is what the player typed in the
   * dialog or password field before this step; `undefined` when this step follows one whose typed answer this Playroom
   * no longer has. An encrypt call locks with the openers it gives and, for its password field and the openers the
   * player chose, what they typed; a decrypt call's password field opens with the typed password alone.
   */
  async #work(
    action: LockActionOf<object>,
    typed: LockDialogInput | null | undefined,
  ): Promise<PlayerLockAnswer> {
    if (this.#host.subtle === undefined) return { kind: "failed", reason: "unavailable" };
    try {
      if (action.call === "encryptText" || action.call === "encryptFile") {
        if (typed === undefined) return { kind: "ask" };
        // A step without the dialog or password field takes nothing typed.
        const answer = typed ?? { password: null, timeLockMs: null };
        const openers = {
          password:
            action.passwordField !== null || action.choices.includes("password")
              ? answer.password
              : action.password,
          publicKeys: publicKeys(
            action.choices.includes("publicKey") ? (answer.publicKeys ?? []) : action.publicKeys,
          ),
          timeLockMs: action.choices.includes("timeLock") ? answer.timeLockMs : action.timeLockMs,
        };
        // No lock is without an opener or above its key limit: the dialog submits neither, and either asks again.
        if (
          (openers.password === null &&
            openers.publicKeys.length === 0 &&
            openers.timeLockMs === null) ||
          openers.publicKeys.length > MAX_LOCK_PUBLIC_KEYS
        )
          return { kind: "ask" };
        const content =
          action.call === "encryptText"
            ? new TextEncoder().encode(action.value)
            : await this.#file(action.value);
        if (content === null) return { kind: "failed", reason: "unreadable" };
        const made = await (await lockCode()).lock(content, openers, this.#crypto);
        if (action.call === "encryptText")
          return { kind: "locked", text: base64FromBytes(made.bytes) };
        const entry = this.#host.media.add("file", new Blob([made.bytes], { type: OCTET_STREAM }));
        return { kind: "locked", file: entry.reference };
      }
      if (action.passwordField !== null && typed === undefined) return { kind: "ask" };
      const read = await this.#readLock(action);
      if (read === "unreadable") return { kind: "failed", reason: "unreadable" };
      if (read === null) return { kind: "notOpened" };
      // A password or key written in the call, also through its password field, gives the default when it does not
      // open; one typed in the dialog asks again. The dialog gives a key or a password.
      const written =
        action.password !== null || action.key !== null || action.passwordField !== null;
      const key = action.key ?? typed?.key ?? null;
      if (key !== null) {
        const content = await (await lockCode()).openWithKey(read, key);
        if (content !== null) return this.#opened(action, content);
        if (!written) return { kind: "ask", notice: "wrongKey" };
      }
      const password = action.password ?? typed?.password ?? null;
      if (password !== null) {
        const content = await (await lockCode()).openWithPassword(read, password);
        if (content !== null) return this.#opened(action, content);
        return written ? { kind: "notOpened" } : { kind: "ask", notice: "wrongPassword" };
      }
      if (written) return { kind: "notOpened" };
      const timed = await (await lockCode()).openWithTime(read, this.#crypto);
      if (timed.kind === "opened") return this.#opened(action, timed.content);
      const other = read.passwords.length > 0 || read.ages.length > 0;
      if (timed.kind === "notYet") return { kind: "ask" };
      // Unreachable relays ask again where a password could open it or the dialog is already open, so it can try
      // again; otherwise a call with nothing else to try gives its default.
      if (timed.kind === "unreachable")
        return other || action.dialogActionId !== null
          ? { kind: "ask", notice: "unreachable" }
          : { kind: "notOpened" };
      // No time lock: a password may open it; a time lock whose key does not open it was changed.
      return read.times.length === 0 && other ? { kind: "ask" } : { kind: "notOpened" };
    } catch {
      // Such as a file too large for this browser's memory, or storage that cannot keep the locked file.
      return { kind: "failed", reason: "unavailable" };
    }
  }

  /** An opened text, which must be UTF-8, or an opened file, stored as a file of the type its bytes give. */
  #opened(action: LockActionOf<object>, content: Uint8Array): PlayerLockAnswer {
    if (action.call === "decryptText") {
      try {
        return {
          kind: "opened",
          text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content),
        };
      } catch {
        return { kind: "notOpened" };
      }
    }
    const type = fileType(binaryHeader(content));
    const entry = this.#host.media.add(
      storedFileKind(type),
      new Blob([new Uint8Array(content)], { type }),
    );
    return { kind: "opened", file: entry.reference, type };
  }
}

/**
 * The lock dialog of an encrypt step, for the openers the player chooses: a chosen time lock suggests the step's
 * moment, and the call's own openers, also its password field's, are given.
 */
function lockDialog(action: LockActionOf<object>, key: string): LockDialog {
  const timed = action.choices.includes("timeLock");
  return {
    kind: "lock",
    key,
    actionId: action.actionId,
    choices: action.choices,
    suggestedTimeLockMs: timed ? action.timeLockMs : null,
    given: {
      password: action.password !== null || action.passwordField !== null,
      timeLock: !timed && action.timeLockMs !== null,
      publicKeys: action.publicKeys.length,
    },
  };
}

/** Public keys as the engine and the lock dialog checked them; one that does not read is left out. */
function publicKeys(texts: readonly string[]): PublicKey[] {
  return texts.flatMap((text) => parsePublicKey(text) ?? []);
}

/** The first bytes of a file, as the one-byte characters that `fileType` reads. */
function binaryHeader(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes.subarray(0, 2048));
}

function madeLockFiles(answer: PlayerLockAnswer): readonly string[] {
  return "file" in answer ? [answer.file] : [];
}
