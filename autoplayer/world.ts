// One player's world: the session being played, what earlier sessions stored, and the clock. It moves only by what a
// player or the world can do: an answer, a press, time passing, a random draw, playing again. It never sets a variable.
import { createHash } from "node:crypto";
import {
  cloneMedia,
  recordUndisturbedProgress,
  undisturbedEndMs,
} from "../src/runtime/background/media.js";
import type { PermanentButtonProjection } from "../src/runtime/background/permanent-buttons.js";
import type { GeneratedState } from "../src/runtime/chain/chain.js";
import type { GeneratedSessionView } from "../src/runtime/chain/host-operations.js";
import type { GeneratedHostMove, GeneratedPlayPoint } from "../src/runtime/chain/play-on.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  playOn,
} from "../src/runtime/chain/session.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../src/runtime/host-data/script-storage.js";
import type { RandomDrawView } from "../src/runtime/random/random-control.js";
import type { RandomOutcome } from "../src/runtime/random/random-kinds.js";
import { runtimeTimedWork } from "../src/runtime/operations/timed-work.js";
import {
  MAX_RUNTIME_SESSION_TIME_MS,
  type RuntimeFailureSnapshot,
} from "../src/runtime/snapshot/state.js";
import { PlayHost } from "../tests/helpers/generated-play/fixtures.js";
import type { Script } from "./engine.js";
import type { SessionCalls } from "./call-chains.js";
import type { Fault, SaveWatch } from "./save-watch.js";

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
/** Where the session stops and asks what comes next: from `playOn`, or from a view after each single operation. */
type PlayPoint = Omit<GeneratedPlayPoint, "forcedRandomChoices">;

/** Something the player or the world does. `key` names it among the options of its place. */
export type Input =
  /** The first run, before the player does anything. */
  | { readonly do: "start"; readonly key: string }
  | { readonly do: "answer"; readonly key: string; readonly payload: Payload }
  | { readonly do: "form"; readonly key: string; readonly edits: readonly Payload[] }
  | { readonly do: "press"; readonly key: string; readonly text: string }
  | { readonly do: "wait"; readonly key: string }
  /** The player takes this long before doing anything. */
  | { readonly do: "think"; readonly key: string; readonly ms: number }
  | { readonly do: "again"; readonly key: string; readonly when: When };

/** When the player plays again: some time later, a minute past a moment, or the next one with these date and time fields. */
export type When =
  | { readonly afterMs: number }
  | { readonly atMs: number }
  | { readonly fields: Readonly<Record<string, number>> };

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
/** `playOn`: whether the runtime plays on through waits in one operation, or the autoplayer does each by itself. */
export const LIMITS = { fuel: 2_000_000, automatic: 400, playOn: true };
const MEDIA_MS = 10_000;
const HOST = new PlayHost();
const ADMISSION = { capturedMedia: HOST.admission };

/** Answers the session's draws: set by whoever plays, asked for each draw in turn. */
export const chance: { decide: (draw: RandomDrawView) => RandomOutcome | null } = {
  decide: () => null,
};
/** The watch that looks at each session where it waits, or `null`: set by whoever plays. */
export const watching: { save: SaveWatch | null } = { save: null };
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
  /** The calls that stand in the session, for the watch on kinds. */
  #calls: SessionCalls;
  stop: Stop = { kind: "ended" };
  startedAt: number;
  sessions = 1;
  storage: readonly RuntimeScriptStorageEntrySnapshot[] = [];
  /** Whether this session changed what was stored. */
  #stored = false;
  view: GeneratedSessionView;
  /** What a watch found at the waits since the last input. */
  faults: readonly Fault[] = [];
  /** The last stop, or `null` before the first. */
  #point: PlayPoint | null = null;
  #automatic = 0;
  /** The time that passes first in `settle`, or `null`. */
  #until: number | null = null;
  /** Whether play stopped only for the watch, and whether that has looked at the wait play stands at. */
  #looking = false;
  #looked = false;

  /** Stands at the script's start, with `storage` kept from before, or is a copy of `from`. */
  constructor(
    script: Script,
    from?: World,
    storage: readonly RuntimeScriptStorageEntrySnapshot[] = [],
  ) {
    this.script = script;
    if (from === undefined) {
      this.storage = storage;
      this.startedAt = EPOCH;
      [this.session, this.#calls] = script.kinds.made(() => this.#fresh());
      this.view = this.session.view();
      this.settle();
      return;
    }
    [this.session, this.#calls] = script.kinds.made(() => from.session.fork(), from.#calls);
    this.stop = from.stop;
    this.startedAt = from.startedAt;
    this.sessions = from.sessions;
    this.storage = from.storage;
    this.#stored = from.#stored;
    this.#point = from.#point;
    this.view = from.view;
  }

  /** A copy that plays on by itself. A world whose session threw has none. */
  fork(): World {
    return new World(this.script, this);
  }

  get nowMs(): number {
    return this.startedAt + this.view.currentSessionTimeMs;
  }

  get buttons(): readonly PermanentButtonProjection[] {
    return this.#point?.buttons ?? [];
  }

  get sceneMs(): number {
    return this.view.currentSessionTimeMs;
  }

  /**
   * All that the script knows where it stands, as text: two equal ones go on the same way when the player does the same
   * and the script reads no clock. `null` while a timer or a sound runs beside it.
   */
  get known(): string | null {
    const { state, globals, chain, scopes } = this.session.inspectState();
    const { backgroundActions, scriptStorage, speakers, defaultSpeaker, contextualSpeaker } = state;
    if (backgroundActions.some(({ kind }) => kind === "timer" || kind === "media")) return null;
    const speaking = [speakers, defaultSpeaker, contextualSpeaker];
    return JSON.stringify([globals, chain, scopes, scriptStorage, speaking]);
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
    this.faults = [];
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
    if (input.do === "start") return false;
    if (input.do === "again") {
      const startedAt = nextTime(this.nowMs + 60_000, input.when);
      if (startedAt > LAST_START) return false;
      // It copies the whole state, which takes longer than many a session of a few lines.
      if (this.#stored) this.storage = this.session.inspectState().state.scriptStorage;
      this.#stored = false;
      this.startedAt = startedAt;
      this.sessions += 1;
      [this.session, this.#calls] = this.script.kinds.made(() => this.#fresh());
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
      const point = this.#point!;
      this.#until =
        stop.kind === "pause" && action !== null ? endOf(action, point) : nextMoment(point);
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
      meter.fuel = LIMITS.fuel;
      do {
        this.#looking = false;
        const refusal = LIMITS.playOn
          ? playOn(session, (point) => this.#next(point), ADMISSION).refusal
          : this.#eachWait();
        if (refusal !== null) throw new Error(`The session refused a move: ${refusal.kind}.`);
        if (this.#looking) this.#look();
      } while (this.#looking);
      this.view = session.view();
    } catch (error) {
      this.#threw(error);
    }
  }

  #look(): void {
    this.faults = [...this.faults, ...watching.save!.look(this.script.build, this.session)];
    this.#looked = true;
  }

  /** What `playOn` does, by the session's single operations. */
  #eachWait(): { readonly kind: string } | null {
    const { session } = this;
    for (;;) {
      session.run();
      const view = session.view();
      const move = this.#next({
        ...view,
        timedWork: runtimeTimedWork(view),
        sounds: soundsOf(view),
        buttons: session.permanentButtonProjection(),
      });
      if (move === null) return null;
      const { outcome } =
        move.kind === "observe"
          ? session.observeTime(move.nowMs, playedTo(view, move.nowMs))
          : move.kind === "load"
            ? session.reportMediaLoad(move.mediaId, move.report)
            : session.completeAction(move.request, ADMISSION);
      if (!["observed", "accepted", "completed"].includes(outcome.kind)) return outcome;
    }
  }

  /** What the Playroom does by itself where the session stands, or `null` where `stop` says what the player meets. */
  #next(point: PlayPoint): GeneratedHostMove | null {
    this.script.meter.fuel = LIMITS.fuel;
    this.#point = point;
    if (point.status === "failed") {
      this.stop = { kind: "failed", failure: point.failure! };
      return null;
    }
    if (point.status === "halted") {
      this.stop = { kind: "ended" };
      return null;
    }
    if (this.#until !== null) {
      const nowMs = this.#until;
      this.#until = null;
      return { kind: "observe", nowMs };
    }
    if (this.#looked) this.#looked = false;
    else if (watching.save?.due(waitOf(point)) === true) {
      this.#looking = true;
      return null;
    }
    for (const { mediaId, loaded } of point.sounds)
      if (!loaded)
        return { kind: "load", mediaId, report: { kind: "loaded", durationMs: MEDIA_MS } };
    const action = point.foregroundAction;
    const free = point.buttons.some(({ busy }) => !busy);
    if (action === null) {
      const at = nextMoment(point);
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
      if (actionKind === "storageWrite") this.#stored = true;
      return { kind: "complete", request: { actionId, actionKind, payload } };
    }
    // A wait: the player has a choice only where a button is there to press, or after very many of them.
    this.#automatic += 1;
    if (free || this.#automatic >= LIMITS.automatic) {
      this.stop = { kind: "pause", action };
      return null;
    }
    return { kind: "observe", nowMs: endOf(action, point) };
  }
}

/** What the script waits for and what runs beside it, by kind: what a save holds differs with each. */
function waitOf({ foregroundAction: action, timedWork, sounds, buttons }: PlayPoint): string {
  const beside = [timedWork, sounds, buttons].map(({ length }) => Math.min(length, 2));
  return `${action?.place} ${action?.kind} ${beside.join(" ")}`;
}

/** When a wait ends. */
function endOf(action: Action, point: PlayPoint): number {
  const now = point.currentSessionTimeMs;
  if (action.kind === "mediaPlayback") {
    const ends = point.sounds.find(({ mediaId }) => mediaId === action.mediaId)?.endsAtMs ?? null;
    return ends === null ? (nextMoment(point) ?? now + 3_600_000) : Math.max(ends, now + 1);
  }
  const own = point.timedWork.find(({ actionId }) => actionId === action.actionId);
  return own?.deadlineMs ?? nextMoment(point) ?? now + 60_000;
}

/** The next moment something happens by itself: a timer, a time limit, the end of a sound; else `null`. */
function nextMoment({ currentSessionTimeMs, timedWork, sounds }: PlayPoint): number | null {
  let next = Infinity;
  for (const { deadlineMs } of timedWork) next = Math.min(next, deadlineMs);
  for (const { endsAtMs } of sounds) if (endsAtMs !== null) next = Math.min(next, endsAtMs);
  return next === Infinity ? null : Math.max(next, currentSessionTimeMs);
}

function soundsOf(view: GeneratedSessionView): GeneratedPlayPoint["sounds"] {
  const { backgroundActions, observedSessionTimeMs, status } = view;
  return backgroundActions.flatMap((action) => {
    if (action.kind !== "media") return [];
    const { mediaId, loaded } = action.media;
    const endsAtMs =
      status === "failed"
        ? null
        : undisturbedEndMs(action.media, observedSessionTimeMs, MAX_RUNTIME_SESSION_TIME_MS);
    return [{ mediaId, loaded, endsAtMs }];
  });
}

/** What each sound that runs has played by `nowMs`, as a host reports it. */
function playedTo({ backgroundActions }: GeneratedSessionView, nowMs: number): object[] {
  return backgroundActions.flatMap((action) => {
    if (action.kind !== "media" || action.media.state !== "running" || !action.media.loaded)
      return [];
    const media = cloneMedia(action.media);
    recordUndisturbedProgress(media, nowMs);
    const { mediaId, segment, points } = media;
    const { progressMs } = points.at(-1)!;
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

/** The least and the most each field can be, beyond which no moment holds it. */
const BOUNDS: Readonly<Record<string, readonly [number, number]>> = {
  month: [1, 12],
  day: [1, 31],
  weekday: [1, 7],
  dayOfWeek: [1, 7],
  hour: [0, 23],
  minute: [0, 59],
};

/** The first moment from `from` on that `when` describes; `from` itself where no moment within 9 years does. */
export function nextTime(from: number, when: When): number {
  if ("afterMs" in when) return from + when.afterMs;
  if ("atMs" in when) return Math.max(from, when.atMs + 60_000);
  const { hour, minute, ...days } = when.fields;
  const wanted = Object.entries(days);
  for (const [name, value] of Object.entries(when.fields)) {
    const [least, most] = BOUNDS[name] ?? [new Date(from).getUTCFullYear(), Infinity];
    if (value < least || value > most) return from;
  }
  const DAY = 86_400_000;
  for (let day = 0; day < 9 * 366; day += 1) {
    const start = day === 0 ? from : Math.floor(from / DAY) * DAY + day * DAY;
    const date = new Date(start);
    if (!wanted.every(([name, value]) => FIELDS[name]!(date) === value)) continue;
    const first = date.getUTCHours() * 60 + date.getUTCMinutes();
    for (let at = first; at < 24 * 60; at += 1)
      if ((hour ?? Math.floor(at / 60)) === Math.floor(at / 60) && (minute ?? at % 60) === at % 60)
        return at === first ? start : Math.floor(start / DAY) * DAY + at * 60_000;
  }
  return from;
}
