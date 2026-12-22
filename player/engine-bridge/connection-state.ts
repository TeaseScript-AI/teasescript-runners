import type { RandomControlOptions, RandomDecision, RandomDrawView } from "../../src/playback.js";
import {
  decideDraw,
  RandomHistory,
  type RandomHistorySnapshot,
  type RandomNext,
} from "../debug/random-decisions.js";
import { everyItem, exactly, isRecord } from "./argument-checks.js";

/*
 * The intents the Playroom's Debug presentation sends: the random intent (`ops/random.ts`), which the connection's random
 * state follows (`alignRandom`, `ownedRandom`), and the tracing intent (`ops/trace.ts`), which the connection's value
 * trace follows (`trace-ownership.ts`), each with its argument check. A leaf of the engine bridge: the ops and the
 * context's composition (`player-ops.ts`) import it, and it imports nothing of them.
 */

/**
 * Debug's random control as the newest random intent set it: its Playroom (`owner`), which draws it decides, and the
 * history of what each site took, which belongs to that Playroom and lasts until it asks for a reset.
 */
export interface RandomState {
  /** The serial of the newest random intent the host applied; `0` before any. */
  intent: number;
  /** The Playroom that sent it (`PlayerBridge.claim`); `0` before any. */
  owner: number;
  /** The control the owner's sessions run with, or `null` while Choose outcomes is off. */
  control: RandomControlOptions | null;
  settings: ReadonlyMap<string, RandomNext>;
  readonly history: RandomHistory;
  /** The serial of the newest reset applied (`RandomIntent.resetAt`). */
  forgotAt: number;
}

/** A connection's random state before any intent. */
export function freshRandomState(): RandomState {
  return {
    intent: 0,
    owner: 0,
    control: null,
    settings: new Map(),
    history: new RandomHistory(),
    forgotAt: 0,
  };
}

export type { RandomNext };

/**
 * One random change a live Playroom sent: its control (the sites set to go on by themselves), or none; the serial of the
 * newest reset of its history it asked for; and its own serial, which the connection counts up across the Playrooms that
 * use it (`PlayerBridge.nextRandomIntent`).
 */
export interface RandomIntent {
  readonly owner: number;
  readonly control: { readonly sites: readonly (readonly [string, RandomNext])[] } | null;
  readonly resetAt: number;
  readonly intent: number;
}

const isSerial = (value: unknown, least: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= least;
const isRandomNext = (value: unknown): value is RandomNext =>
  value === "random" || value === "untried";

/** Whether `value` is a `RandomIntent`. */
export const isRandomIntent = (value: unknown): value is RandomIntent =>
  isRecord(value) &&
  exactly(value, ["owner", "control", "resetAt", "intent"]) &&
  isSerial(value.owner, 1) &&
  isSerial(value.resetAt, 0) &&
  isSerial(value.intent, 1) &&
  value.resetAt <= value.intent &&
  (value.control === null ||
    (isRecord(value.control) &&
      exactly(value.control, ["sites"]) &&
      everyItem(
        value.control.sites,
        (site) =>
          Array.isArray(site) &&
          site.length === 2 &&
          typeof site[0] === "string" &&
          isRandomNext(site[1]),
      )));

/** Whether `intent` is newer than the newest the connection applied, so that `alignRandom` follows it. */
const follows = (random: RandomState, intent: RandomIntent): boolean =>
  intent.intent > random.intent;

/**
 * Makes the connection's random control follow the newest random intent; one older than the newest applied does
 * nothing. Another owner's intent, or a reset newer than the last applied, forgets the history first, before its
 * control can decide a draw: a reset an intent overtook still applies, as every later intent carries it.
 */
export function alignRandom(random: RandomState, intent: RandomIntent): void {
  if (!follows(random, intent)) return;
  random.intent = intent.intent;
  if (intent.owner !== random.owner || intent.resetAt > random.forgotAt) random.history.clear();
  random.forgotAt = intent.resetAt;
  random.settings = new Map(intent.control?.sites ?? []);
  if (intent.control === null) random.control = null;
  else if (random.owner !== intent.owner || random.control === null)
    random.control = ownerControl(random, intent.owner);
  random.owner = intent.owner;
}

/**
 * The control of `owner`'s sessions: it decides by the connection's settings and records into its history while
 * `owner` still holds them and Choose outcomes is on; otherwise every draw goes on naturally and nothing is recorded,
 * as for a session of a Playroom that ended.
 */
function ownerControl(random: RandomState, owner: number): RandomControlOptions {
  const natural: RandomDecision = { kind: "natural" };
  return Object.freeze({
    decide: (draw: RandomDrawView): RandomDecision => {
      // Through the one gate to the random state, as every other access is.
      const owned = ownedRandom(random, owner);
      return owned !== null && owned.control !== null
        ? decideDraw(owned.settings, owned.history, draw)
        : natural;
    },
  });
}

/** The random state `owner`'s sessions may use: the connection's while `owner` holds it, else none. */
export function ownedRandom(random: RandomState, owner: number | null): RandomState | null {
  return owner !== null && owner === random.owner ? random : null;
}

/** A connection's random state as a save of Debug's recording names it (`SaveContext.random`). */
export interface SavedRandom {
  readonly intent: number;
  readonly owner: number;
  readonly control: boolean;
  readonly settings: readonly (readonly [string, RandomNext])[];
  readonly history: RandomHistorySnapshot;
  readonly forgotAt: number;
}

/**
 * The random state `saved` names, for Debug's replay (#3040 design round 10), with its history restored
 * (`RandomHistory.restored`) and, while Choose outcomes was on, its owner's control made again against it.
 */
export function installedRandom(saved: SavedRandom): RandomState {
  const random: RandomState = {
    intent: saved.intent,
    owner: saved.owner,
    control: null,
    settings: new Map(saved.settings),
    history: RandomHistory.restored(saved.history),
    forgotAt: saved.forgotAt,
  };
  if (saved.control) random.control = ownerControl(random, saved.owner);
  return random;
}

/**
 * The control a session of `owner` was bound to (`HeldSession`'s), made again for Debug's replay: the connection's while
 * `owner` holds it, else one that decides nothing, as a control of a Playroom that let go does.
 */
export function boundControl(random: RandomState, owner: number): RandomControlOptions {
  return ownedRandom(random, owner)?.control ?? ownerControl(random, owner);
}

/**
 * One tracing change a live Playroom sent: on or off, with its serial, which the connection counts up across the Playrooms
 * that use it (`PlayerBridge.nextTracingIntent`). `debugTracing` and `restartTrace` carry one, in any order; the trace
 * follows the newest (`ConnectionTrace.align`).
 */
export interface TracingIntent {
  readonly on: boolean;
  readonly intent: number;
}

/** Whether `value` is a `TracingIntent`. */
export const isTracingIntent = (value: unknown): value is TracingIntent =>
  isRecord(value) &&
  exactly(value, ["on", "intent"]) &&
  typeof value.on === "boolean" &&
  typeof value.intent === "number" &&
  Number.isSafeInteger(value.intent) &&
  value.intent >= 1;
