/*
 * The encryption tests' shared host (`runtime/encryption`, `runtime/encryption-interruptions`,
 * `semantic/encryption-checks`): a fake Playroom that answers the lock dialogs, a play through them on generated code,
 * and the clock and keys. Who changes it: `docs/ORCHESTRATION.md`, "Repository ownership"; `semantic/encryption-checks`
 * uses its exports.
 */

import assert from "node:assert/strict";
import type {
  LockActionOf,
  RuntimeLockActionSnapshot,
} from "../../../src/runtime/actions/model.js";
import type { PlaceOwner } from "../../../src/runtime/chain/chain.js";
import type {
  GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  storedFileKind,
  type StoredFileKind,
} from "../../../src/runtime/host-data/stored-files.js";
import { freshPlay } from "./emitted-play.js";

/*
 * encryptText, encryptFile, decryptText, and decryptFile (V30 §13), from source through the engine's lock steps, which a
 * fake Playroom answers here: it keeps what each lock holds under a made-up Base64 lock or locked file, and opens it with
 * the right password, or with its time lock once its moment has passed. The real locks are tested with the Playroom.
 */

export const WALL_CLOCK_MS = Date.UTC(2026, 9, 14, 12, 0, 0);
/** Keyholders' public keys: an age recipient and an OpenSSH Ed25519 key. */
export const AGE_KEY = "age1szy34zwzdlhaxywum5gj5pvjp9z5auwqjl9m3kmv3gmz7t5tg9uqx4gu67";
export const SSH_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEa/HNw9HfBfxM2AimkF4iqPUNEnLALWhpLl/NrvV/61 keyholder";
const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

/** A lock step as the fake Playroom reads it: of generated code, or of the interpreter's form. */
export type LockStep = LockActionOf<PlaceOwner> | RuntimeLockActionSnapshot;

interface FakeLock {
  readonly content: string;
  readonly password: string | null;
  readonly timeLockMs: number | null;
}

type DialogAnswer =
  | {
      readonly password?: string;
      readonly timeLockMs?: number;
      readonly publicKeys?: readonly string[];
      readonly key?: string;
    }
  | "cancel";

/** The Playroom's store and its locks, as the engine meets them. */
export class FakePlayer {
  readonly files = new Map<string, { readonly kind: StoredFileKind; readonly content: string }>();
  readonly locks = new Map<string, FakeLock>();
  /** Each lock's public keys, and its content key as a keyholder sends it back: `key 1` for the first lock. */
  readonly publicKeys = new Map<string, readonly string[]>();
  readonly keys = new Map<string, string>();
  /** What the dialogs answer, in order: what the player typed, or a cancel. */
  readonly dialogs: DialogAnswer[] = [];
  /** Whether the typed answer is lost before the step after the dialog, as on a reload. */
  forget = false;
  #typed: Exclude<DialogAnswer, "cancel"> | null = null;
  #next = 1;

  readonly admission = {
    holds: (reference: string, kind: StoredFileKind) => this.files.get(reference)?.kind === kind,
  };

  /** The moment the Playroom's time service gives when it opens: the session's clock, moving with scene time. */
  nowMs(action: LockStep): number {
    return WALL_CLOCK_MS + action.createdAtMs;
  }

  keep(type: string, content: string): string {
    const reference = `stored:${this.#next++}`;
    this.files.set(reference, { kind: storedFileKind(type), content });
    return reference;
  }

  /** A made-up lock as standard Base64, unique per lock. */
  #lock(lock: FakeLock): string {
    const text = Buffer.from(`lock ${this.#next++}`).toString("base64");
    this.locks.set(text, lock);
    return text;
  }

  answer(action: LockStep) {
    if (action.phase === "ask") {
      const dialog = this.dialogs.shift() ?? {};
      if (dialog === "cancel") return { kind: "cancelled" };
      this.#typed = this.forget ? null : dialog;
      return { kind: "submitted" };
    }
    const typed = action.dialogActionId === null ? null : this.#typed;
    this.#typed = null;
    if (action.call === "encryptText" || action.call === "encryptFile") {
      if (action.dialogActionId !== null && typed === null) return { kind: "ask" };
      // The password field and the openers the player chose come from what was typed, the others from the call.
      const lock: FakeLock = {
        content:
          action.call === "encryptText" ? action.value : this.files.get(action.value)!.content,
        password:
          action.passwordField !== null || action.choices.includes("password")
            ? (typed?.password ?? null)
            : action.password,
        timeLockMs: action.choices.includes("timeLock")
          ? (typed?.timeLockMs ?? null)
          : action.timeLockMs,
      };
      const text = this.#lock(lock);
      this.publicKeys.set(
        text,
        action.choices.includes("publicKey") ? (typed?.publicKeys ?? []) : action.publicKeys,
      );
      this.keys.set(text, `key ${this.keys.size + 1}`);
      return action.call === "encryptText"
        ? { kind: "locked", text }
        : { kind: "locked", file: this.keep("application/octet-stream", text) };
    }
    if (action.dialogActionId !== null && action.passwordField !== null && typed === null)
      return { kind: "ask" };
    const text =
      action.call === "decryptText" ? action.value : this.files.get(action.value)?.content;
    const lock = text === undefined ? undefined : this.locks.get(text);
    if (lock === undefined) return { kind: "notOpened" };
    // A written password or key gives the default, also a password from the password field; so does a lock with
    // nothing else to try. The dialog gives a key or a password.
    const written =
      action.password !== null || action.key !== null || action.passwordField !== null;
    const key = action.key ?? typed?.key ?? null;
    const password = typed?.password ?? action.password;
    const passed = lock.timeLockMs !== null && lock.timeLockMs <= this.nowMs(action);
    const lockKey = text === undefined ? undefined : this.keys.get(text);
    if (key !== null && key !== lockKey && !written) return { kind: "ask", notice: "wrongKey" };
    const opens =
      key !== null && key === lockKey
        ? true
        : password !== null
          ? password === lock.password
          : key === null && passed;
    if (!opens) {
      if (written || (lock.password === null && passed)) return { kind: "notOpened" };
      return password === null ? { kind: "ask" } : { kind: "ask", notice: "wrongPassword" };
    }
    return action.call === "decryptText"
      ? { kind: "opened", text: lock.content }
      : { kind: "opened", file: this.keep("image/png", lock.content), type: "image/png" };
  }
}

/** What a play of generated code did: its session at its end, its events, and its lock steps in order. */
export interface GeneratedCodePlayed {
  readonly session: GeneratedRuntimeSession;
  readonly events: GeneratedEvent[];
  readonly steps: LockActionOf<PlaceOwner>[];
}

/**
 * Plays `source`'s generated code until it ends, answering each lock step from `player` and letting each wait's time
 * pass. It goes on from the session its save restores before serving each wait and again after the answer or
 * observation, so that each pending step and each handed-off answer is also carried by a save.
 */
export async function generatedCodePlay(
  source: string,
  player = new FakePlayer(),
  options: Pick<FreshRuntimeOptions, "storedFiles" | "wallClockMs"> = {
    wallClockMs: WALL_CLOCK_MS,
  },
): Promise<GeneratedCodePlayed> {
  const { session: fresh, restore } = await freshPlay(source, options);
  let session = fresh;
  const restored = () => {
    session = restore(session.exportSave());
  };
  const events: GeneratedEvent[] = [...session.run().events];
  const steps: LockActionOf<PlaceOwner>[] = [];
  for (let guard = 0; session.view().status === "waiting"; guard += 1) {
    assert.ok(guard < 50, "the script keeps waiting");
    restored();
    const action = session.view().foregroundAction!;
    if (action.kind === "delay") events.push(...session.observeTime(action.deadlineMs, []).events);
    else {
      assert.equal(action.kind, "lock");
      steps.push(action);
      const completed = session.completeAction(
        { actionId: action.actionId, actionKind: "lock", payload: player.answer(action) },
        { capturedMedia: player.admission },
      );
      assert.equal(completed.outcome.kind, "completed", JSON.stringify(completed.outcome));
      events.push(...completed.events);
    }
    restored();
    events.push(...session.run().events);
  }
  return { session, events, steps };
}

/** The lock step a session of generated code waits for. */
export function lockStep(session: GeneratedRuntimeSession): LockActionOf<PlaceOwner> {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "lock");
  return action;
}
