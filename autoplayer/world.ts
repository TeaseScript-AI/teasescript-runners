// One player's world: the session being played, what earlier sessions stored, and the clock. It moves only by what a
// player or the world can do: an answer, a press, time passing, a random draw, playing again. It never sets a variable.
import { createHash } from "node:crypto";
import { mediaTerminalProgressMs } from "../src/runtime/background/media.js";
import { interactionDeadlineMs } from "../src/runtime/actions/model.js";
import type { PermanentButtonProjection } from "../src/runtime/background/permanent-buttons.js";
import type { GeneratedState } from "../src/runtime/chain/chain.js";
import type { GeneratedSessionView } from "../src/runtime/chain/host-operations.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../src/runtime/chain/session.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../src/runtime/host-data/script-storage.js";
import type { RandomDrawView } from "../src/runtime/random/random-control.js";
import type { RandomOutcome } from "../src/runtime/random/random-kinds.js";
import type { RuntimeFailureSnapshot } from "../src/runtime/snapshot/state.js";
import { PlayHost } from "../tests/helpers/generated-play/fixtures.js";
import type { Script } from "./engine.js";

interface Completion {
  readonly actionId: number;
  readonly actionKind: string;
  readonly interactionKind?: string;
  readonly payload: Payload;
}

/** What a player hands an ask or a camera, and one edit of a form: plain data the session checks itself. */
export type Payload = { readonly kind: string } & Readonly<
  Record<string, string | number | Readonly<Record<string, string>>>
>;

export type Action = NonNullable<GeneratedState["foregroundAction"]>;
type Moment = Pick<GeneratedState, "currentSessionTimeMs" | "backgroundActions">;

/** A sound or film, and the scene time it ends at when it plays on undisturbed, or `null`. */
interface Sound {
  readonly mediaId: number;
  readonly loaded: boolean;
  readonly endsAtMs: number | null;
}

/** What the Playroom does by itself: time passes, a sound's load is reported, or an action is answered. */
type Move =
  | { readonly kind: "observe"; readonly nowMs: number }
  | { readonly kind: "load"; readonly mediaId: number; readonly report: unknown }
  | { readonly kind: "complete"; readonly request: unknown };

/** Something the player or the world does. `key` names it among the options of its place. */
export type Input =
  | { readonly do: "answer"; readonly key: string; readonly payload: Payload }
  | { readonly do: "form"; readonly key: string; readonly edits: readonly Payload[] }
  | { readonly do: "press"; readonly key: string; readonly text: string }
  | { readonly do: "wait"; readonly key: string }
  /** The player takes this long before doing anything. */
  | { readonly do: "think"; readonly key: string; readonly ms: number }
  | { readonly do: "again"; readonly key: string; readonly when: When };

/** When the player plays again: some time later, or the next moment that has these date and time fields. */
export type When =
  { readonly afterMs: number } | { readonly fields: Readonly<Record<string, number>> };

export type Stop =
  | { readonly kind: "ask"; readonly action: Action }
  /** `null`: the script waits for nothing but a press of a button. */
  | { readonly kind: "pause"; readonly action: Action | null }
  | { readonly kind: "ended" }
  | { readonly kind: "failed"; readonly failure: RuntimeFailureSnapshot }
  /** The script waits for nothing that can happen. */
  | { readonly kind: "stuck" }
  /** The script ran on without ever waiting until its fuel was used. */
  | { readonly kind: "frozen"; readonly instruction: number }
  /** The runtime itself threw: a defect of ours, never of the script. */
  | { readonly kind: "broken"; readonly error: string };

/** The start of play: 2 October 2026, 12:00 UTC. */
export const EPOCH = Date.UTC(2026, 9, 2, 12);
/** No one plays after this: a crash that only a clock past it gives is none a player meets. */
const LAST_START = Date.UTC(2060, 0, 1);
export const LIMITS = { fuel: 2_000_000, automatic: 400 };
const MEDIA_MS = 10_000;
const HOST = new PlayHost();
const ADMISSION = { capturedMedia: HOST.admission };

/** Answers the session's draws: set by whoever plays, asked for each draw in turn. */
export const chance: { decide: (draw: RandomDrawView) => RandomOutcome | null } = {
  decide: () => null,
};
const CONTROL = {
  randomControl: {
    decide: (draw: RandomDrawView) => {
      const outcome = chance.decide(draw);
      return outcome === null
        ? ({ kind: "natural" } as const)
        : ({ kind: "choose", outcome } as const);
    },
  },
};

export class World {
  readonly script: Script;
  session: GeneratedRuntimeSession;
  stop: Stop = { kind: "ended" };
  buttons: readonly PermanentButtonProjection[] = [];
  startedAt: number;
  sessions = 1;
  storage: readonly RuntimeScriptStorageEntrySnapshot[] = [];
  view: GeneratedSessionView;
  /** The sounds and films that play where the session stands. */
  sounds: readonly Sound[] = [];
  #automatic = 0;
  /** The time that passes first in `settle`, or `null`. */
  #until: number | null = null;

  constructor(script: Script, from?: World) {
    this.script = script;
    if (from === undefined) {
      this.startedAt = EPOCH;
      this.session = this.#fresh();
      this.view = this.session.view();
      this.settle();
      return;
    }
    this.session = from.session.fork();
    this.stop = from.stop;
    this.buttons = from.buttons;
    this.startedAt = from.startedAt;
    this.sessions = from.sessions;
    this.storage = from.storage;
    this.sounds = from.sounds;
    this.view = from.view;
  }

  /** A copy that plays on by itself. A world whose session threw has none. */
  fork(): World {
    return new World(this.script, this);
  }

  get nowMs(): number {
    return this.startedAt + this.view.currentSessionTimeMs;
  }

  get sceneMs(): number {
    return this.view.currentSessionTimeMs;
  }

  /** The place the session stands at, or -1 before its first run. */
  get place(): number {
    return this.view.place ?? -1;
  }

  #fresh(): GeneratedRuntimeSession {
    return createFreshGeneratedSession(
      this.script.build,
      {
        seed: 20_261_221,
        wallClockMs: this.startedAt,
        scriptStorage: this.storage,
        persistentScriptStorage: true,
        // Reading takes a player time, but none of it decides which code runs.
        baseDelayMs: 0,
        delayPerWordMs: 0,
        delayPerCharacterMs: 0,
      },
      undefined,
      CONTROL,
    );
  }

  /** Does `input`; `false` where it does not fit here or the session refuses it, which changes nothing that matters. */
  do(input: Input): boolean {
    try {
      if (!this.#do(input)) return false;
    } catch (error) {
      this.#threw(error);
      return true;
    }
    this.settle();
    return true;
  }

  #do(input: Input): boolean {
    if (input.do === "again") {
      const startedAt = nextTime(this.nowMs + 60_000, input.when);
      if (startedAt > LAST_START) return false;
      this.storage = this.session.inspectState().state.scriptStorage;
      this.startedAt = startedAt;
      this.sessions += 1;
      this.session = this.#fresh();
      return true;
    }
    if (input.do === "press") {
      const button = this.buttons.find(({ text, busy }) => text === input.text && !busy);
      return (
        button !== undefined &&
        this.session.pressPermanentButton(button.buttonId).outcome.kind === "pressed"
      );
    }
    const { stop } = this;
    if (stop.kind !== "ask" && stop.kind !== "pause") return false;
    const { action } = stop;
    if (input.do === "wait") {
      this.#until =
        stop.kind === "pause" && action !== null
          ? this.#endOf(action, this.view)
          : this.#nextMoment(action, this.view);
      return this.#until !== null;
    }
    if (input.do === "think") {
      this.#until = this.sceneMs + input.ms;
      return true;
    }
    if (action?.kind !== "interaction" && action?.kind !== "capture") return false;
    const base = { actionId: action.actionId, actionKind: action.kind };
    if (input.do === "form") {
      if (action.kind !== "interaction" || action.ui.kind !== "form") return false;
      for (const update of input.edits)
        this.session.updateInteraction({ ...base, interactionKind: "form", update });
      return this.#complete({ ...base, interactionKind: "form", payload: { kind: "submit" } });
    }
    return this.#complete({
      ...base,
      ...(action.kind === "capture" ? {} : { interactionKind: action.interactionKind }),
      payload: input.payload,
    });
  }

  #complete(request: Completion): boolean {
    return this.session.completeAction(request, ADMISSION).outcome.kind === "completed";
  }

  #threw(error: unknown): void {
    this.stop =
      error === this.script.meter.spent
        ? { kind: "frozen", instruction: this.script.meter.stoppedAt }
        : {
            kind: "broken",
            error: String(error instanceof Error ? error.stack : error).slice(0, 600),
          };
  }

  /** Runs on to the next place where the player has a choice, answering what the Playroom answers by itself. */
  settle(): void {
    const { session } = this;
    const { meter } = this.script;
    this.#automatic = 0;
    try {
      for (;;) {
        meter.fuel = LIMITS.fuel;
        session.run();
        this.view = session.view();
        const move = this.#next(this.view);
        if (move === null) return;
        if (move.kind === "observe")
          session.observeTime(move.nowMs, playedTo(this.view, move.nowMs));
        else if (move.kind === "load") session.reportMediaLoad(move.mediaId, move.report);
        else session.completeAction(move.request, ADMISSION);
      }
    } catch (error) {
      this.#threw(error);
    }
  }

  /** What the Playroom does by itself where the session stands, or `null` where `stop` says what the player meets. */
  #next(state: GeneratedSessionView): Move | null {
    if (state.status === "failed") {
      this.stop = { kind: "failed", failure: state.failure! };
      return null;
    }
    if (state.status === "halted") {
      this.stop = { kind: "ended" };
      return null;
    }
    if (this.#until !== null) {
      const nowMs = this.#until;
      this.#until = null;
      return { kind: "observe", nowMs };
    }
    const now = state.currentSessionTimeMs;
    if (state.runnable) return { kind: "observe", nowMs: now };
    let hasMedia = false;
    let hasButtons = false;
    for (const { kind } of state.backgroundActions) {
      if (kind === "media") hasMedia = true;
      else if (kind === "permanentButton") hasButtons = true;
    }
    this.sounds = hasMedia ? soundsOf(state) : [];
    for (const { mediaId, loaded } of this.sounds)
      if (!loaded)
        return { kind: "load", mediaId, report: { kind: "loaded", durationMs: MEDIA_MS } };
    const action = state.foregroundAction;
    this.buttons = hasButtons ? this.session.permanentButtonProjection() : [];
    const free = this.buttons.some(({ busy }) => !busy);
    if (action === null) {
      const at = this.#nextMoment(null, state);
      if (at !== null) return { kind: "observe", nowMs: at };
      this.stop = free ? { kind: "pause", action: null } : { kind: "stuck" };
      return null;
    }
    if (action.kind === "interaction" || action.kind === "capture") {
      this.stop = { kind: "ask", action };
      return null;
    }
    if (action.kind === "storageWrite" || action.kind === "fileStore" || action.kind === "lock") {
      const payload = hostAnswer(action);
      if (payload === null) throw new Error(`The autoplayer cannot answer a ${action.kind}.`);
      const { actionId, kind: actionKind } = action;
      return { kind: "complete", request: { actionId, actionKind, payload } };
    }
    // A wait: the player has a choice only where a button is there to press, or after very many of them.
    this.#automatic += 1;
    if (free || this.#automatic >= LIMITS.automatic) {
      this.stop = { kind: "pause", action };
      return null;
    }
    return { kind: "observe", nowMs: this.#endOf(action, state) };
  }

  /** When a wait ends. */
  #endOf(action: Action, state: Moment): number {
    const now = state.currentSessionTimeMs;
    if (action.kind === "mediaPlayback") {
      const ends = this.sounds.find(({ mediaId }) => mediaId === action.mediaId)?.endsAtMs ?? null;
      return ends === null
        ? (this.#nextMoment(null, state) ?? now + 3_600_000)
        : Math.max(ends, now + 1);
    }
    const deadlineMs = "deadlineMs" in action ? action.deadlineMs : null;
    return deadlineMs ?? this.#nextMoment(null, state) ?? now + 60_000;
  }

  /** The next moment something happens by itself: a timer, an ask's time limit, the end of a sound; else `null`. */
  #nextMoment(action: Action | null, state: Moment): number | null {
    let next = Infinity;
    if (action?.kind === "interaction") next = interactionDeadlineMs(action) ?? Infinity;
    for (const each of state.backgroundActions)
      if (each.kind === "timer" && each.timer.state === "running" && each.timer.deadlineMs !== null)
        next = Math.min(next, each.timer.deadlineMs);
    for (const { endsAtMs } of this.sounds) if (endsAtMs !== null) next = Math.min(next, endsAtMs);
    return next === Infinity ? null : Math.max(next, state.currentSessionTimeMs);
  }
}

// A sound plays on undisturbed from the last moment the session knows of, not from when the autoplayer first saw it: a
// block that resumes a sound makes such a moment in between.

function soundsOf({ backgroundActions }: Moment): Sound[] {
  return backgroundActions.flatMap((action) => {
    if (action.kind !== "media") return [];
    const { mediaId, loaded, state, points } = action.media;
    const last = points.at(-1);
    const end = state === "running" ? mediaTerminalProgressMs(action.media) : null;
    const endsAtMs = end === null || last === undefined ? null : last.atMs + end - last.progressMs;
    return [{ mediaId, loaded, endsAtMs }];
  });
}

/** What each sound that runs has played by `nowMs`, as a host reports it. */
function playedTo({ backgroundActions }: Moment, nowMs: number): object[] {
  return backgroundActions.flatMap((action) => {
    if (action.kind !== "media" || action.media.state !== "running" || !action.media.loaded)
      return [];
    const { mediaId, segment, points } = action.media;
    const last = points.at(-1)!;
    const played = last.progressMs + Math.max(0, nowMs - last.atMs);
    const progressMs = Math.min(played, mediaTerminalProgressMs(action.media) ?? Infinity);
    return [{ mediaId, segment, progressMs }];
  });
}

type HostAction = Extract<Action, { readonly kind: "storageWrite" | "fileStore" | "lock" }>;

function hostAnswer(action: HostAction): object | null {
  if (action.kind === "storageWrite") return { kind: "stored" };
  if (action.kind === "lock") return HOST.lockAnswer(action);
  if (action.operation === "store")
    return { kind: "stored", references: action.files.map(() => HOST.freshReference("file")) };
  return action.operation === "read"
    ? { kind: "read", files: action.references.map((name) => HOST.fileBytes(name)) }
    : { kind: "hashed", hashes: action.references.map((name) => HOST.fileHash(name)) };
}

export const photo = (): string => HOST.freshReference("photo");
export const hashOf = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

const FIELDS: Readonly<Record<string, (at: Date) => number>> = {
  year: (at) => at.getUTCFullYear(),
  month: (at) => at.getUTCMonth() + 1,
  day: (at) => at.getUTCDate(),
  weekday: (at) => at.getUTCDay() || 7,
  dayOfWeek: (at) => at.getUTCDay() || 7,
  hour: (at) => at.getUTCHours(),
  minute: (at) => at.getUTCMinutes(),
};
export const isClockField = (name: string): boolean => Object.hasOwn(FIELDS, name);

/** The first moment from `from` on that `when` describes; `from` itself where no moment within 9 years does. */
export function nextTime(from: number, when: When): number {
  if ("afterMs" in when) return from + when.afterMs;
  const wanted = Object.entries(when.fields);
  const holds = (at: number, names: readonly string[]) => {
    const date = new Date(at);
    return wanted.every(([name, value]) => !names.includes(name) || FIELDS[name]!(date) === value);
  };
  const DAY = 86_400_000;
  const days = ["year", "month", "day", "weekday", "dayOfWeek"];
  for (let day = 0; day < 9 * 366; day += 1) {
    const start = day === 0 ? from : Math.floor(from / DAY) * DAY + day * DAY;
    if (!holds(start, days)) continue;
    const end = Math.floor(start / DAY) * DAY + DAY;
    for (let at = start; at < end; at = Math.floor(at / 60_000) * 60_000 + 60_000)
      if (holds(at, ["hour", "minute"])) return at;
  }
  return from;
}
