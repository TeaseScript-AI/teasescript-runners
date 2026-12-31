// One player's world: the session being played, what earlier sessions stored, and the clock. It moves only by what a
// player or the world can do: an answer, a press, time passing, a random draw, playing again. It never sets a variable.
import { createHash } from "node:crypto";
import {
  type Act,
  actOf,
  answersIn,
  chosenOf,
  type Done,
  type Due,
  type Edit,
  editOf,
  type Made,
  type Outcome,
  printOf,
  type Site,
} from "./acts.js";
import {
  cloneMedia,
  recordUndisturbedProgress,
  undisturbedEndMs,
} from "../src/runtime/background/media.js";
import type { PermanentButtonProjection } from "../src/runtime/background/permanent-buttons.js";
import { interactionDeadlineMs } from "../src/runtime/actions/model.js";
import type { GeneratedState } from "../src/runtime/chain/chain.js";
import type { GeneratedSessionView } from "../src/runtime/chain/host-operations.js";
import type { GeneratedHostMove, GeneratedPlayPoint } from "../src/runtime/chain/play-on.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  playOn,
} from "../src/runtime/chain/session.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../src/runtime/host-data/script-storage.js";
import type { RandomDrawView } from "../src/runtime/random/random-control.js";
import { checkedOutcome, type RandomOutcome } from "../src/runtime/random/random-kinds.js";
import { runtimeTimedWork } from "../src/runtime/operations/timed-work.js";
import {
  MAX_RUNTIME_SESSION_TIME_MS,
  type RuntimeFailureSnapshot,
} from "../src/runtime/snapshot/state.js";
import { PlayHost } from "../tests/helpers/generated-play/fixtures.js";
import { instructionOfPlace } from "../src/plan/instruction-places.js";
import { placeIn, type Script, siteOf } from "./engine.js";
import type { SessionCalls } from "./call-chains.js";
import type { Fault, Look } from "./earlier.js";
import { type Lost, SaveWatch } from "./save-watch.js";
import { ValueWatch } from "./value-watch.js";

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

/**
 * Something the player or the world does. `key` names it among the options of its place, for the search to count by;
 * what was done, the world writes down (`Done`). `before`: edits of the open form that come first.
 */
export type Input = { readonly key: string; readonly before?: readonly Payload[] } &
  /** The first run, before the player does anything. */
  (
    | { readonly do: "start" }
    /** `typed`: the text of a password, of which the payload has only the hash. */
    | { readonly do: "answer"; readonly payload: Payload; readonly typed?: string }
    | { readonly do: "form"; readonly edits: readonly Payload[] }
    /** The `nth` permanent button with that text, the first where that is left out. */
    | { readonly do: "press"; readonly text: string; readonly nth?: number }
    | { readonly do: "wait" }
    /** The player takes this long before doing anything. */
    | { readonly do: "think"; readonly ms: number }
    | { readonly do: "again"; readonly when: When }
  );

/** When the player plays again: some time later, a minute past a moment, or the next one with these date and time fields. */
export type When =
  | { readonly afterMs: number }
  | { readonly atMs: number }
  | { readonly fields: Readonly<Record<string, number>> };

/** What a draw gave, by which function and which kind of draw, from which items, if any, and where in the script. */
export type Fell = Outcome & {
  readonly site: string;
  readonly chain: number | null;
  /** The instruction that ran. */
  readonly at: number;
  readonly draw: string;
  readonly call: string;
  readonly items?: readonly unknown[];
};

/** One step that a world played, after those before it. The first is its start. */
export interface Played extends Done {
  readonly from: Played | null;
  /** What the search asked for, but of a form only the edits that it took. `inputOf` gives what does the step again. */
  readonly input: Input;
  /** The edits that the open form had kept before those of `input`. */
  readonly before?: readonly Payload[];
  /** What chance gave, in order. */
  readonly draws: readonly Fell[];
  /** The place where play stood before it, or -1, and the calls that led there (`CallChains`). */
  readonly place: number;
  readonly chain: number | null;
  readonly depth: number;
}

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
/**
 * `playOn`: whether the runtime plays on through waits in one operation, or the autoplayer does each by itself. `isOver`:
 * whether a replay is to give up, asked at its start and end, before each input, and at each stop and wait of the script.
 */
export const LIMITS = { fuel: 2_000_000, automatic: 400, playOn: true, isOver: () => false };
const MEDIA_MS = 10_000;
const HOST = new PlayHost();
const ADMISSION = { capturedMedia: HOST.admission };

/** Answers the session's draws: set by whoever plays, asked for each draw in turn. One it cannot give is left to chance. */
export const chance: { decide: (draw: RandomDrawView) => RandomOutcome | null } = {
  decide: () => null,
};
/** The draws of the step that is played now, and the script it plays. */
let fell: Fell[] = [];
let playing: Script | null = null;
interface Watching {
  /** Looks at each session where it waits. */
  save: SaveWatch | null;
  /** Looks at what each expression leaves. */
  values: ValueWatch | null;
  /** Gets each world in which a watch found something in its last step, once the way to there is written down. */
  collect: ((world: World) => void) | null;
}
export const UNWATCHED: Readonly<Watching> = { save: null, values: null, collect: null };
/** What looks while a world plays: set by whoever plays. */
export const watching: Watching = { ...UNWATCHED };

/** Has these alone look while `play` runs. */
export function watchedBy<T>(watches: Readonly<Watching>, play: () => T): T {
  const before = { ...watching };
  Object.assign(watching, watches);
  try {
    return play();
  } finally {
    Object.assign(watching, before);
  }
}

/** The watch that finds what is of `kind`, if one does, looking each time; it keeps what it saw at the looks `wanted`. */
export const watchFor = (
  script: Script,
  kind: Fault["kind"],
  wanted: readonly Look[] = [],
): Pick<Watching, "save" | "values"> => ({
  save: kind === "save" ? new SaveWatch(wanted) : null,
  values: kind === "value" ? new ValueWatch(script, wanted) : null,
});
const CONTROL = {
  randomControl: {
    decide: (draw: RandomDrawView) => {
      const wanted = chance.decide(draw);
      const outcome = wanted === null ? "" : checkedOutcome(draw.support, wanted);
      const { kind: call, natural, site, support } = draw;
      const given = typeof outcome === "string" ? natural : outcome;
      const items =
        "items" in support
          ? { items: support.items }
          : "candidates" in support
            ? { items: support.candidates }
            : {};
      const gave = given.kind === "failure" ? ({ kind: "failure" } as const) : given;
      const { kinds, meter } = playing!;
      const where = { site, chain: kinds.calls.running, at: meter.running };
      fell.push({ ...gave, ...where, draw: support.kind, call, ...items });
      return typeof outcome === "string"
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
  /** How much of this session the player paused and the script was not seen to wait, by `#think`. */
  #pausedMs = 0;
  view: GeneratedSessionView;
  /** What the watches found since the last input. */
  faults: readonly Lost[] = [];
  /** How play came here, written down as it was played. */
  way: Played;
  /** The edits of the open form since the last step, which a form that was refused keeps. */
  #edits: readonly { readonly update: Payload; readonly edit: Edit }[] = [];
  /** The last stop, or `null` before the first. */
  #point: PlayPoint | null = null;
  #automatic = 0;
  /** The time that passes first in `settle`, or `null`. */
  #until: number | null = null;
  /** Whether play stopped only for the watch, and whether that has looked at the wait play stands at. */
  #looking = false;
  #looked = false;
  /** How many steps play has done, the one that is played now included. */
  #steps = 0;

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
      fell = [];
      playing = script;
      [this.session, this.#calls] = script.kinds.made(() => this.#fresh());
      this.view = this.session.view();
      this.#watch();
      this.settle();
      const start: Input = { do: "start", key: "start" };
      const act: Act = { act: "start" };
      this.way = { from: null, input: start, act, draws: fell, place: -1, chain: 0, depth: 0 };
      this.#came();
      return;
    }
    [this.session, this.#calls] = script.kinds.made(() => from.session.fork(), from.#calls);
    this.stop = from.stop;
    this.startedAt = from.startedAt;
    this.sessions = from.sessions;
    this.storage = from.storage;
    this.way = from.way;
    this.#steps = from.#steps;
    this.#edits = from.#edits;
    this.#stored = from.#stored;
    this.#pausedMs = from.#pausedMs;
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
   * The least that the session took by the script: what is not seen of a pause of the player is left out. The most is
   * `sceneMs`, all the time that passed. So this can show that a session was long, and only that one that it was not.
   */
  get leastScriptMs(): number {
    return this.sceneMs - this.#pausedMs;
  }

  /** The place the session stands at, or -1 before its first run. */
  get place(): number {
    return this.view.place ?? -1;
  }

  /** Where the session stands, and the calls that led there. */
  get site(): Site {
    return this.#siteAt(this.place);
  }

  #siteAt(place: number, isWhole = false): Site {
    const instruction = instructionOfPlace(Math.max(0, place));
    const calls = this.#calls.at(place);
    return siteOf(this.script, placeIn(this.script, instruction), calls, isWhole);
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

  /**
   * Does `input` and writes it down in `way`; `false` where it does not fit here or the session refuses it. A refused
   * form keeps its edits, as on the page, and they are written down with the next step, whatever that is.
   */
  do(input: Input): boolean {
    this.faults = [];
    const { place, way, stop } = this;
    const chain = this.#calls.at(place);
    fell = [];
    playing = this.script;
    this.#steps = way.depth + 1;
    this.#watch();
    let own = 0;
    let answers: Done["answers"];
    let act: Act | null;
    try {
      this.#edit(input.before ?? []);
      own = this.#edits.length;
      if (input.do === "form") this.#edit(input.edits);
      answers = this.#answers(input);
      act = this.#do(input);
      if (act === null) return false;
      // A pause has settled by then, and an answer that the session threw at is how play ends.
      if (this.stop === stop) this.settle();
    } catch (error) {
      this.#threw(error);
      act = { act: "threw" };
    }
    const done = { from: way, input, act, draws: fell, place, chain, depth: way.depth + 1 };
    this.way = input.do === "form" || this.#edits.length > 0 ? this.#formed(done, own) : done;
    if (answers !== undefined) this.way = { ...this.way, answers };
    this.#came();
    return true;
  }

  /** The last step is done, and written down in `way`: the one place that tells of it. */
  #came(): void {
    this.script.kinds.came(this.way);
    const { collect, values } = watching;
    if (values !== null) this.faults = [...this.faults, ...values.found];
    if (this.faults.length > 0) collect?.(this);
  }

  /** `done` with the edits of the form, of which the first `own` were there before those of its input. */
  #formed(done: Played, own: number): Played {
    const { input } = done;
    const updates = this.#edits.map(({ update }) => update);
    const edits = this.#edits.map(({ edit }) => edit);
    this.#edits = [];
    return {
      ...done,
      input: input.do === "form" ? { ...input, edits: updates.slice(own) } : input,
      ...(own === 0 ? {} : { before: updates.slice(0, own) }),
      ...(edits.length === 0 ? {} : { edits }),
    };
  }

  /** Makes `updates` in the form that is open, if one is, and keeps those it took. */
  #edit(updates: readonly Payload[]): void {
    if (updates.length === 0) return;
    const action = this.stop.kind === "ask" ? this.stop.action : null;
    if (action?.kind !== "interaction" || action.ui.kind !== "form") return;
    const { ui } = action;
    const base = { actionId: action.actionId, actionKind: action.kind, interactionKind: "form" };
    const took = updates.filter((update) => {
      const { kind } = this.session.updateInteraction({ ...base, update }).outcome;
      return kind === "updated" || kind === "unchanged";
    });
    this.#edits = [...this.#edits, ...took.map((update) => ({ update, edit: editOf(ui, update) }))];
  }

  /** What the open form holds, where `input` sends it or can let its time run out. */
  #answers(input: Input): Done["answers"] {
    const { stop } = this;
    if (stop.kind !== "ask" || stop.action.kind !== "interaction") return undefined;
    const { ui } = stop.action;
    if (ui.kind !== "form") return undefined;
    const passes = input.do === "wait" || input.do === "think";
    if (input.do !== "form" && !(passes && ui.timeout?.onTimeout === "submit")) return undefined;
    // The stop shows the form as it was before the edits.
    const { foregroundAction: now } = this.session.view();
    return now?.kind === "interaction" && now.form ? answersIn(ui, now.form) : undefined;
  }

  /** Does `input` and gives what was done, or `null` where it does not fit or is refused. */
  #do(input: Input): Act | null {
    if (input.do === "start") return null;
    const { stop } = this;
    if (input.do === "again") return this.#again(input.when);
    if (input.do === "press") return this.#press(input.text, input.nth);
    if (stop.kind !== "ask" && stop.kind !== "pause") return null;
    const { action } = stop;
    if (input.do === "wait") {
      const point = this.#point!;
      const ends = stop.kind === "pause" && action !== null;
      const until = ends ? endOf(action, point) : nextMoment(point);
      if (until === null) return null;
      this.#until = until;
      const due = this.#due(until);
      return { act: "wait", on: ends ? "end" : "event", ms: until - this.sceneMs, due };
    }
    if (input.do === "think") return this.#think(input.ms);
    if (action?.kind !== "interaction" && action?.kind !== "capture") return null;
    const base = { actionId: action.actionId, actionKind: action.kind };
    if (input.do === "form") {
      if (action.kind !== "interaction" || action.ui.kind !== "form") return null;
      const { submit } = action.ui;
      const request = { ...base, interactionKind: "form", payload: { kind: "submit" } };
      return this.#took(
        () => this.#complete(request),
        () => ({ act: "submit", button: submit.text }),
      );
    }
    const { payload, typed } = input;
    const asked = action.kind === "capture" ? {} : { interactionKind: action.interactionKind };
    return this.#took(
      () => this.#complete({ ...base, ...asked, payload }),
      () => {
        if (action.kind === "interaction") return actOf(action.ui, payload, typed);
        return payload.kind === "captured"
          ? { act: "photo" }
          : { act: "no photo", why: String(payload.reason) };
      },
    );
  }

  /** The player pauses for `ms`; the part of it that the script waited through by itself is not counted as a pause. */
  #think(ms: number): Act | null {
    const until = this.sceneMs + ms;
    const due = this.#due(until);
    return this.#took(
      () => {
        const waited = this.#passTo(until);
        this.settle();
        this.#pausedMs += Math.max(0, Math.min(until, this.sceneMs) - waited);
        return true;
      },
      () => ({ act: "think", ms, due }),
    );
  }

  /**
   * Lets the time of a pause pass in one go and gives until when the script is seen to wait by itself: at a question
   * whose time runs out, and after it by `waitedFrom`, unless a timer or a sound runs beside it, which can break in.
   */
  #passTo(until: number): number {
    const { sceneMs, stop, view, session } = this;
    const asked = stop.kind === "ask" && stop.action.kind === "interaction" ? stop.action : null;
    const deadline = asked && interactionDeadlineMs(asked);
    if (deadline === null || deadline > until) {
      this.#until = until;
      return sceneMs;
    }
    // Here and not in `settle`, since `playOn` does not tell what happened.
    this.script.meter.fuel = LIMITS.fuel;
    const { outcome, events } = session.observeTime(until, playedTo(view, until));
    if (outcome.kind !== "observed")
      throw new Error(`The session refused a move: ${outcome.kind}.`);
    const ranOut = events.some(
      (event) => event.kind === "actionCompleted" && event.settlement.actionId === asked!.actionId,
    );
    if (!ranOut) return sceneMs;
    if (view.backgroundActions.some(({ kind }) => kind === "timer" || kind === "media"))
      return deadline;
    return waitedFrom(deadline, session.run().events, until);
  }

  /** Begins the next session at `when`. */
  #again(when: When): Act | null {
    const { nowMs, stop } = this;
    const startedAt = nextTime(nowMs + 60_000, when);
    if (startedAt > LAST_START) return null;
    // It copies the whole state, which takes longer than many a session of a few lines.
    if (this.#stored) this.storage = this.session.inspectState().state.scriptStorage;
    this.#stored = false;
    this.#pausedMs = 0;
    this.startedAt = startedAt;
    this.sessions += 1;
    [this.session, this.#calls] = this.script.kinds.made(() => this.#fresh());
    return {
      act: "again",
      leaves: stop.kind === "ask" || stop.kind === "pause",
      ...("afterMs" in when ? { afterMs: startedAt - nowMs } : { atMs: startedAt }),
    };
  }

  /** Presses the `nth` permanent button that says `caption`. */
  #press(caption: string, nth = 1): Act | null {
    const { buttons } = this;
    const alike = buttons.filter(({ text }) => text === caption);
    const button = alike[nth - 1];
    if (button === undefined || button.busy) return null;
    const { buttonId } = button;
    const shown = this.view.backgroundActions
      .filter(isBeside)
      .find((each) => each.kind === "permanentButton" && each.button.buttonId === buttonId)!;
    const chosen = chosenOf(buttons, buttons.indexOf(button));
    const act = { act: "press", on: "permanent", button: chosen, by: this.#madeBy(shown) } as const;
    return this.#took(
      () => this.session.pressPermanentButton(buttonId).outcome.kind === "pressed",
      () => act,
    );
  }

  /** What `run` did, `act`, where the session took it, or threw at it; else `null`. */
  #took(run: () => boolean, act: () => Act): Act | null {
    try {
      if (!run()) return null;
    } catch (error) {
      this.#threw(error);
    }
    return act();
  }

  /** What made `action`, which tells it from another one that reads the same. */
  #madeBy(action: Beside): Made {
    const { flow, plan, wording } = this.script;
    const { owningInstruction } = action;
    const chain = this.#calls.startedBy(
      action.kind === "timer"
        ? action.timer
        : action.kind === "media"
          ? action.media
          : action.button,
    );
    const site = siteOf(this.script, placeIn(this.script, owningInstruction), chain, true);
    if (site.twin === undefined) return site;
    const { path } = plan.files[flow.fileOf(owningInstruction)]!;
    const blocks = flow.handlersOf(owningInstruction).map((id) => {
      const { so, eo } = flow.functionById(id)!.declarationSpan;
      return wording.part(path, so, eo);
    });
    return { ...site, blocks: printOf(blocks.join()) };
  }

  /**
   * What comes due by itself up to `untilMs`, the first one first. All that follows from it, the script does. What can come
   * more than once, or on its way, is open here.
   */
  #due(untilMs: number): Due[] {
    const { currentSessionTimeMs: now, timedWork, sounds } = this.#point!;
    const beside = this.view.backgroundActions.filter(isBeside);
    const due = timedWork.map(({ kind, actionId, deadlineMs }): Due => {
      const action = beside.find((each) => each.actionId === actionId);
      const isRepeated = action?.kind === "timer" && action.timer.repeat && deadlineMs < untilMs;
      const isOpen = action?.kind === "media" || isRepeated;
      const by = action === undefined ? this.#siteAt(this.place, true) : this.#madeBy(action);
      return { what: kind, ms: deadlineMs - now, by: isOpen ? null : by };
    });
    for (const action of beside) {
      if (action.kind !== "media") continue;
      const { cues, mediaId } = action.media;
      const { endsAtMs = null } = sounds.find((each) => each.mediaId === mediaId) ?? {};
      if (cues.length > 0) due.push({ what: "sound", ms: 0, by: null });
      else if (endsAtMs !== null)
        due.push({ what: "sound", ms: endsAtMs - now, by: this.#madeBy(action) });
    }
    return due.filter(({ ms }) => now + ms <= untilMs).sort((a, b) => a.ms - b.ms);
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

  /** Has the watch on values look at what this world runs in the step that begins. */
  #watch(): void {
    this.script.meter.values = watching.values;
    watching.values?.begins(this.#steps);
  }

  #look(): void {
    const { place } = this.session.view();
    const [site, step] = [this.#siteAt(place ?? -1, true), this.#steps];
    const lost = watching.save!.look(this.script.build, this.session, { ...site, step });
    this.faults = [...this.faults, ...lost];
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
    if (LIMITS.isOver()) {
      this.stop = { kind: "pause", action: point.foregroundAction };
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

/**
 * Until when the script waited from `from` on without a break, by the `events` of its run: at its own waits, and at
 * questions whose time ran out by `until`.
 */
function waitedFrom(from: number, events: readonly GeneratedEvent[], until: number): number {
  let to = from;
  for (const event of events) {
    if (event.kind !== "actionRequested") continue;
    const { action } = event;
    if (action.kind === "delay" && action.createdAtMs === to) to = action.deadlineMs;
    else {
      const end = action.kind === "interaction" ? interactionDeadlineMs(action) : null;
      if (end === null || end > until || action.createdAtMs !== to) break;
      to = end;
    }
  }
  return to;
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

/** What runs beside the script, or can be pressed. */
type Beside = Extract<
  GeneratedSessionView["backgroundActions"][number],
  { readonly kind: "timer" | "media" | "permanentButton" }
>;
const isBeside = (action: GeneratedSessionView["backgroundActions"][number]): action is Beside =>
  action.kind === "timer" || action.kind === "media" || action.kind === "permanentButton";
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

/** The input that does `step` again in the same script. */
export function inputOf({ input: { before: _before, ...input }, before, act }: Played): Input {
  const again = { ...input, ...(before === undefined ? {} : { before }) };
  // The minute that `nextTime` adds is in the moment.
  return again.do === "again" && act.act === "again" && "atMs" in act
    ? { ...again, when: { atMs: act.atMs - 60_000 } }
    : again;
}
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
