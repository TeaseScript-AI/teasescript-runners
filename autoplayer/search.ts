// The search: long plays from an archive of live sessions, kept wherever play showed something new. It learns answers and
// dates from what the script compares them with, and repeats a stretch of play that brings a missed comparison closer.
import type { RandomDrawView } from "../src/runtime/random/random-control.js";
import type { RandomOutcome } from "../src/runtime/random/random-kinds.js";
import { fromCanonical, toCanonical } from "../src/runtime/native/values/codec.js";
import { isWhole, plain, wordsOf } from "./acts.js";
import {
  byWorth,
  type Earlier,
  faultOf,
  isSameWay,
  isStop,
  isWatched,
  LONG_MS,
  lookOf,
  type Past,
  proofOf,
  type Witness,
  type Worth,
} from "./earlier.js";
import { kindOf, type Script, type Watch } from "./engine.js";
import { type Met, metAt, metIn } from "./faults.js";
import { answerOf, Attempt, unproven, type Verdict } from "./gone.js";
import type { KindsFound } from "./kinds-watch.js";
import { otherText, stepText, swapped, swapsOf } from "./outside.js";
import { BESIDE, Moves } from "./moves.js";
import { PlayMap } from "./play-map.js";
import { Reach } from "./reach.js";
import type { Risk } from "./risks.js";
import { Rows } from "./rows.js";
import { SaveWatch } from "./save-watch.js";
import { stepsOf, told } from "./ways.js";
import { ValueWatch } from "./value-watch.js";
import { fitting, foundPart, ofLength, partsOf, type Typed, typed, workedOut } from "./texts.js";
import { formsOf, PAUSES_MS, TYPED } from "./tries.js";
import {
  chance,
  hashOf,
  type Input,
  inputOf,
  isClockField,
  LIMITS,
  type Payload,
  photo,
  type Played,
  UNWATCHED,
  watchedBy,
  watchFor,
  watching,
  type When,
  World,
} from "./world.js";

interface Node {
  readonly world: World;
  readonly cell: string;
  picks: number;
  /** How many things no play had shown before the step to this node showed. */
  readonly news: number;
}

/** A comparison seen with one result only, and the play that came closest to the other one. */
export interface Target {
  readonly place: number;
  readonly want: boolean;
  operator: string;
  best: number;
  first: number;
  left: unknown;
  right: unknown;
  node: Node | null;
  /** The stretches of play that brought it closer, the one with the most gain per step first. */
  routes: { readonly steps: readonly Input[]; rate: number }[];
  tries: number;
}

/** A condition that went one way only, though a run can take the other. */
interface Gate {
  readonly at: number;
  /** Where the way it has not taken leads. */
  readonly behind: number;
  /** The instructions that give it the value it waits for. */
  readonly suppliers: readonly number[];
  /** Whether a counter among them works toward that value. */
  readonly counts: boolean;
  tries: number;
}

/** An answer, and how far a value was from breaking an instruction with it. */
interface Sample {
  readonly given: number;
  readonly away: number;
}

export interface Finding extends Met {
  readonly way: Played;
  /** How often the search met it, without the ways of earlier finds. */
  readonly seen: number;
}

export interface Options {
  readonly seconds: number;
  /** At most this many steps, so that two runs can be compared whatever the machine's load. */
  readonly steps: number;
  readonly seed: number;
  /** The run stops once this many steps, or as many as it had made by then, brought nothing new. */
  readonly patience: number;
  readonly off: ReadonlySet<string>;
  /** What earlier reports found, by fault, with the ways to each: played again before the search. */
  readonly earlier?: readonly (readonly Earlier[])[];
}

const FLIP: Readonly<Record<string, (left: number, right: number, want: boolean) => number>> = {
  "==": (a, b, want) => (want ? Math.abs(a - b) : 1),
  "!=": (a, b, want) => (want ? 1 : Math.abs(a - b)),
  "<": (a, b, want) => (want ? a - b + 1 : b - a),
  "<=": (a, b, want) => (want ? a - b : b - a + 1),
  ">": (a, b, want) => (want ? b - a + 1 : a - b),
  ">=": (a, b, want) => (want ? b - a : a - b + 1),
};
const CELLS_PER_STAND = 24;
/** Whether a risk's test holds, and how far past its bound the nearest whole number lies with which it does. */
const HOLDS: Readonly<Record<string, (left: number, right: number) => boolean>> = {
  "==": (a, b) => a === b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
};
const PAST: Readonly<Record<string, number>> = { "==": 0, "<": -1, "<=": 0, ">": 1, ">=": 0 };
const NODES = 1500;
/** How many of the answers to one question a walk tries before it takes the last. */
const PEEKS = 12;
/** How often an earlier way is played that meets a question or a draw it does not know, each time with another answer. */
const FOLLOWS = 6;
/** How often the way's last answer is given again where play comes back to its question. */
const AGAIN = 30;
/** How many answers that may break an instruction are kept for one question, the latest. */
const BREAKERS = 24;
/** Of how many elements of a list the script looks an answer up in each is tried as an answer. */
const LOOKED_UP = 20;
/** In one step, so many times an answer is looked up in a list count, and so many answers may move a value. */
const LOOK_UPS = 8;
const MOVERS = 8;
/** Lets two plays be timed over the same number of steps (`compare-plays.ts`). */
const MARKS = 500;
/** No answer larger than this is worked out: from a guess at how a value moves, and from how it was seen to move. */
const MOST_GUESSED = 1_000_000;
const MOST_SOLVED = 1_000_000_000;
/** So many calls that lead to one crash are findings of their own; the others are one together. */
const CALLERS = 4;
/** How many answers before the end of a session play goes back at most, and how long that session can be. */
const BACK = 4;
const LONGEST_BACK = 60;
/**
 * The plays in which a value from outside has another kind: how many at most, and what they may take of the time that
 * play took, with some milliseconds besides for a short one.
 */
const CHANGED = { plays: 20, share: 0.05, freeMs: 250 };
/** The share of the walks toward a comparison that go to one of a risk, where hardly any new code comes, and before. */
const AT_RISKS = 1 / 3;
const AT_RISKS_EARLY = 1 / 10;
/** After so many walks in a row that brought a value no closer to breaking its instruction, play lets it be. */
const IN_VAIN = 12;
/** How often play that aims at no risk still gives an answer worked out to break one, in place of what it needs. */
const BREAKS_ANYWAY = 1 / 10;
/** Longer texts are neither followed nor typed, and no more than so many texts worked out from answers are kept. */
const LONG_TEXT = 200;
const MOST_PIECES = 1_000;
/** How long play goes on between two looks at the processor's clock, which take longer than many a step. */
const LOOK_MS = 20;

/** Whether `value` is of a kind that a player types. */
const isTyped = (value: unknown): value is string | number =>
  typeof value === "string" || typeof value === "number";

/** A text as a comparison without case or spaces around it would see it. */
const keyOf = (value: string | number): string => String(value).toLowerCase().trim();

/** Whether a text, by its `keyOf`, meets much in a script that has nothing to do with it: a number, a letter or two. */
const isVague = (key: string): boolean => /^(?:[-\d.:]*|.{0,2})$/u.test(key);

/** A number, a duration or a moment as a number that distances can be taken of; else `null`. */
export function amount(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value !== "object" || value === null) return null;
  const parts = new Map<string, unknown>(Object.entries(value));
  const part = (name: string, otherwise = 0): number => {
    const found = parts.get(name);
    return typeof found === "number" ? found : otherwise;
  };
  if (parts.has("epochMilliseconds")) return part("epochMilliseconds");
  switch (kindOf(value)) {
    case "duration":
      return part("milliseconds");
    case "date":
    case "datetime":
      return Date.UTC(
        part("year"),
        part("month", 1) - 1,
        part("day", 1),
        part("hour"),
        part("minute"),
      );
    case "time":
      return (part("hour") * 60 + part("minute")) * 60_000;
    default:
      return null;
  }
}

export class Search implements Watch {
  readonly script: Script;
  readonly options: Options;
  /** What ran, by the meter's numbers: instructions, then each condition's two ways. */
  readonly seen: Uint8Array;
  readonly targets = new Map<number, Target>();
  readonly findings = new Map<string, Finding>();
  readonly done: Uint8Array;
  readonly results: Uint8Array;
  /** The risks that play came to, and those that broke, by their `id`. */
  readonly came: Uint8Array;
  readonly broken: Uint8Array;
  steps = 0;
  sessions = 1;
  ends = 0;
  /** The session that the script made longest: `ms` by the script at the least, `sceneMs` all the time that passed. */
  longest: { ms: number; sceneMs: number; way: Played | null } = { ms: 0, sceneMs: 0, way: null };
  /** How many sessions longer than `LONG_MS` the search itself played. */
  long = 0;
  /** The ways of earlier finds, by print, that were played exactly and led to a finding, by its key, or to `LONG`. */
  readonly again = new Map<string, string[]>();
  /** The findings that the way of an earlier find led to again, by the same keys; none of a watch. */
  readonly showed = new Set<string>();
  /** Those of `known` whose own ways led to them; none of a watch. */
  readonly shown = new Set<Earlier>();
  /** The earlier finds that did not show when their ways were played again. */
  readonly past: Past[] = [];
  /** What playing the earlier finds again took, and how much code that alone reached. */
  replayed = { finds: 0, steps: 0, seconds: 0, covered: 0 };
  lastNews = 0;
  stoppedBy = "";
  /** 1 for each instruction that a session got past: it went on from there, or waited or ended there. */
  readonly passed: Uint8Array;
  /** The instructions at which a session failed or came to a scene that is not there yet: one find can be of several. */
  readonly stops = new Set<number>();
  /** How many instructions had run by which step and second, at each news, each `MARKS` steps and the end. */
  readonly curve: { step: number; seconds: number; covered: number }[] = [];

  /** One find of each fault that earlier reports found. */
  readonly known: readonly Earlier[];
  /** The watch on what a save keeps, or `null` where it is off. */
  readonly saves: SaveWatch | null;
  /** The watch on what each expression leaves, likewise. */
  readonly values: ValueWatch | null;
  /** What the watch on kinds found, once play is over. */
  kinds: readonly KindsFound[] = [];
  /** The plays with a changed value from outside, how many more there were to try, and the seconds they took. */
  changed = { plays: 0, left: 0, seconds: 0 };

  readonly #archive: Node[] = [];
  readonly #cells = new Map<string, number>();
  readonly #stands = new Map<string, number>();
  /** By place, and there by the input's key; likewise what was refused. */
  readonly #tries = new Map<number, Map<string, number>>();
  readonly #refused = new Map<number, Set<string>>();
  /** What to answer at an ask's place, learnt from comparisons. */
  readonly #answers = new Map<number, Set<string>>();
  /** Likewise, what may break an instruction. */
  readonly #breakers = new Map<number, Set<string>>();
  /**
   * How far a risk's test was from holding, by its place, with the number that the player had given by the question:
   * the latest one, and the one that came nearest.
   */
  readonly #samples = new Map<number, Map<number, { latest: Sample; nearest: Sample }>>();
  /** Whether a comparison is a risk's test and none of the script's. */
  #testing = false;
  /** The place of the risk's test that play now aims at. */
  #aimedAt: number | null = null;
  /**
   * What came nearest in this step to breaking the risk that play aims at, and those that broke and may again for another
   * call, by their test's place; the answers move that.
   */
  readonly #nearest = new Map<number, { readonly away: number; readonly guess: boolean }>();
  #lookUps = 0;
  /** How far each risk's test was from holding at first, by its place, `NaN` for not met; and whether that changed. */
  readonly #firstAway: Float64Array;
  readonly #moves: Uint8Array;
  readonly #fields = new Map<string, Set<number>>();
  readonly #moments = new Set<number>();
  readonly #gaps = new Set<number>();
  readonly #draws = new Map<string, Map<string, number>>();
  readonly #ways: Uint8Array;
  /** The answers given on the way to where play stands, each by its `keyOf`. */
  #given = new Map<string, Typed>();
  /** The numbers among them, by their questions: the latest answers that can move a value, the last one last. */
  readonly #movers = new Map<number, number>();
  /** The texts worked out from them, likewise; a vague one only in the step that worked it out. */
  readonly #pieces = new Map<string, Typed>();
  readonly #rows = new Rows();
  /** The lengths measured in this step, each with the text that has it. */
  readonly #lengths = new Map<number, { readonly text: string; readonly from: Typed }>();
  #clock = new Map<number, string>();
  /** While a way is played again: what is left of the outcomes of its step. */
  #replaying: (RandomOutcome | null)[] | null = null;
  /** While an earlier way is followed: decides its draws. */
  #recall: ((draw: RandomDrawView) => RandomOutcome | null) | null = null;
  /** The key of the finding met last. */
  #met = "";
  #closer: Target[] = [];
  readonly #map = new PlayMap();
  readonly #gates = new Map<number, Gate | null>();
  /** The answers that the question itself names, by the place of its ask. */
  readonly #words = new Map<number, readonly string[]>();
  #open: Gate[] = [];
  /** The news `#open` was last worked out at. */
  #openAt = -1;
  /** The start of a player who never played. */
  #root: Node | null = null;
  /** The text the player typed in this step. */
  #typed: string | null = null;
  /** Whether the script found something it asks for in `#typed`. */
  #held = false;
  /** What to type in place of `#typed`, by what it was compared with or searched for last. */
  #hint: string | null = null;
  /** How many steps repeated a route toward a comparison. */
  #driven = 0;
  #random: number;
  #started = 0;
  /** When the clock was looked at last, and whether the asked time was over then. */
  #lookedAt = 0;
  #over = false;

  constructor(script: Script, options: Options) {
    this.script = script;
    this.options = options;
    const count = script.plan.instructions.length;
    this.seen = new Uint8Array(count * 3);
    this.passed = new Uint8Array(count);
    this.#ways = new Uint8Array(count);
    this.done = new Uint8Array(script.placeInstruction.length);
    this.results = new Uint8Array(script.placeInstruction.length);
    this.came = new Uint8Array(script.risks.list.length);
    this.broken = new Uint8Array(script.risks.list.length);
    this.#firstAway = new Float64Array(script.placeInstruction.length).fill(NaN);
    this.#moves = new Uint8Array(script.placeInstruction.length);
    this.#random = options.seed >>> 0 || 1;
    this.saves = options.off.has("save") ? null : new SaveWatch();
    this.values = options.off.has("values") ? null : new ValueWatch(script);
    this.known = options.off.has("earlier") ? [] : (options.earlier ?? []).map(([one]) => one!);
    script.kinds.on = !options.off.has("kinds");
    script.names.on = !options.off.has("names");
  }

  /** The computer time this play took, so that a busy machine does not shorten it. */
  get seconds(): number {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1e6 - this.#started;
  }

  /** Whether the asked time is over, by a look at the clock every `LOOK_MS`. */
  #isOver(): boolean {
    const now = Date.now();
    // Also where someone set the wall clock back.
    if (Math.abs(now - this.#lookedAt) >= LOOK_MS) {
      this.#lookedAt = now;
      this.#over = this.seconds > this.options.seconds;
    }
    return this.#over;
  }

  #draw(): number {
    let x = this.#random;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#random = x >>> 0;
    return this.#random / 2 ** 32;
  }
  #pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.#draw() * from.length)]!;
  }

  // ---- What the script shows while it runs.

  compare(place: number, operator: string, left: unknown, right: unknown, result: boolean): void {
    if (this.#typed !== null) {
      const wanted =
        this.#wanted(left, right, this.#typed) ?? this.#wanted(right, left, this.#typed);
      if (wanted !== null) {
        if (!this.#testing || this.#hint === null) [this.#hint = null] = wanted.answers;
        if (result) this.#held = true;
        // Both results are known here, though not yet together with the condition's other tests.
        if (this.done[place] === 1 && this.#waysAt(place) === 1)
          for (const answer of wanted.answers) this.#addAnswer(wanted.from.place, answer);
      }
    }
    if (this.done[place] === 1) return;
    const before = this.results[place]!;
    const now = before | (result ? 1 : 2);
    if (now === 3) {
      this.done[place] = 1;
      this.results[place] = 3;
      this.targets.delete(place);
      return;
    }
    this.results[place] = now;
    let target = this.targets.get(place);
    if (target === undefined) {
      target = {
        place,
        want: !result,
        operator,
        best: Infinity,
        first: Infinity,
        left,
        right,
        node: null,
        routes: [],
        tries: 0,
      };
      this.targets.set(place, target);
    }
    this.#learn(left, right);
    this.#learn(right, left);
    const a = amount(left);
    const b = amount(right);
    if (a === null || b === null) return;
    const distance = FLIP[operator]!(a, b, target.want);
    if (distance < target.best) {
      if (target.best === Infinity) target.first = distance;
      target.best = distance;
      target.left = left;
      target.right = right;
      if (!this.#closer.includes(target)) this.#closer.push(target);
    }
  }

  text(
    place: number,
    name: string,
    receiver: string,
    args: readonly unknown[],
    result: unknown,
  ): void {
    const from = this.#sourceOf(receiver);
    if (from === undefined) {
      const [part] = args;
      const found = foundPart(name, result);
      if (typeof part !== "string" || found === null) return;
      const asked = this.#sourceOf(part);
      if (asked === undefined) return;
      if (!found) this.#teach(asked, partsOf(receiver, part));
      else if (asked.text === this.#typed) this.#rows.learn(place, asked, part, receiver);
      return;
    }
    if (name === "length") {
      if (typeof result === "number") this.#lengths.set(result, { text: receiver, from });
      return;
    }
    for (const [text, each] of workedOut(name, receiver, args, result, from))
      if (this.#pieces.size < MOST_PIECES) this.#pieces.set(keyOf(text), each);
    const found = foundPart(name, result);
    if (found === null) return;
    const now = from.text === this.#typed;
    if (found) this.#held ||= now;
    else if (this.#waysAt(place) < 2) {
      const texts = fitting(name, receiver, args[0], false);
      if (now && this.#held) texts.push(...fitting(name, receiver, args[0], true));
      this.#teach(from, texts);
    }
  }

  /** Makes answers of `texts`, each of which the script would have found where it looked for `from`. */
  #teach(from: Typed, texts: readonly string[]): void {
    for (const answer of texts.flatMap((text) => from.answers([text]))) {
      this.#addAnswer(from.place, answer);
      if (from.text === this.#typed) this.#hint = answer;
    }
  }

  clock(field: string, value: number): void {
    if (isClockField(field)) this.#clock.set(value, field);
  }

  near(risk: Risk, operands: readonly unknown[]): void {
    this.came[risk.id] = 1;
    if (risk.safe || this.options.off.has("risks")) return;
    for (let n = 0; n < risk.tests.length; n += 1) {
      const place = this.script.risks.placeOf(risk, n);
      const done = this.done[place] === 1;
      const met = done && !risk.shared ? null : risk.tests[n]!(operands);
      if (met === null) continue;
      const [left, operator, right] = met;
      const away = left - right - PAST[operator]!;
      const first = this.#firstAway[place]!;
      if (Number.isNaN(first)) this.#firstAway[place] = away;
      else if (first !== away) this.#moves[place] = 1;
      // A value that no answer ever moved has nothing to teach.
      else if (this.#moves[place] === 0 && away !== 0) continue;
      // A loop comes by many times in one step, and only its nearest value counts.
      const nearest = this.#nearest.get(place);
      if (nearest !== undefined && Math.abs(nearest.away) <= Math.abs(away)) continue;
      const holds = HOLDS[operator]!(left, right);
      const closer = !done && Math.abs(away) < (this.targets.get(place)?.best ?? Infinity);
      if (done || place === this.#aimedAt)
        // A time is counted in milliseconds, and no answer moves it one for one.
        this.#nearest.set(place, { away, guess: kindOf(operands[0]) !== "duration" });
      if (!done && (holds || closer)) {
        this.#testing = true;
        this.compare(place, operator, left, right, holds);
        this.#testing = false;
      }
    }
  }

  lookUp(value: unknown, items: Iterable<unknown>): void {
    if (this.#lookUps === LOOK_UPS || !isTyped(value) || this.options.off.has("risks")) return;
    const from = this.#sourceOf(value);
    if (from === undefined) return;
    this.#lookUps += 1;
    const texts: string[] = [];
    for (const item of items) {
      if (texts.length === LOOKED_UP) break;
      if (typeof item === typeof value) texts.push(String(item));
    }
    this.#teach(from, texts);
  }

  /**
   * Works out answers with which the risks that this step came by would break. Two different answers to one question
   * show how a value moves with it; until then it may move one for one, either way.
   */
  #solve(): void {
    if (this.#nearest.size === 0) return;
    for (const [place, { away, guess }] of this.#movers.size === 0 ? [] : this.#nearest) {
      let samples = this.#samples.get(place);
      if (samples === undefined) this.#samples.set(place, (samples = new Map()));
      for (const [asked, given] of this.#movers) {
        const sample = { given, away };
        const { latest, nearest } = samples.get(asked) ?? { latest: sample, nearest: sample };
        // The same answer and the same value again work out nothing new.
        if (latest !== sample && latest.given === given && latest.away === away) continue;
        for (const known of new Set([latest, nearest]))
          if (known.given !== given && known.away !== away)
            this.#addBreaker(asked, given - (away * (given - known.given)) / (away - known.away));
        const nearer = Math.abs(away) < Math.abs(nearest.away) ? sample : nearest;
        samples.set(asked, { latest: sample, nearest: nearer });
        if (guess)
          for (const answer of [given - away, given + away])
            if (Math.abs(answer) <= MOST_GUESSED) this.#addBreaker(asked, answer);
      }
    }
    this.#nearest.clear();
  }

  #addBreaker(place: number, answer: number): void {
    if (!(Math.abs(answer) <= MOST_SOLVED)) return;
    let known = this.#breakers.get(place);
    if (known === undefined) this.#breakers.set(place, (known = new Set()));
    // A question may take whole numbers only, and a value may be cut to one.
    for (const each of new Set([Math.floor(answer), Math.ceil(answer), +answer.toFixed(6)])) {
      if (known.has(String(each))) continue;
      if (known.size === BREAKERS) known.delete(known.values().next().value!);
      known.add(String(each));
    }
  }

  /** Where `value` comes from, if from an answer: the latest one, since many questions first get the same text. */
  #sourceOf(value: string | number): Typed | undefined {
    if (typeof value === "string" && value.length >= LONG_TEXT) return undefined;
    const key = keyOf(value);
    return this.#pieces.get(key) ?? this.#given.get(key);
  }

  /** How many ways the condition at `place` has gone; 0 where its instruction is none. */
  #waysAt(place: number): number {
    const at = this.script.placeInstruction[place]!;
    const { length } = this.script.plan.instructions;
    return this.seen[length + 2 * at]! + this.seen[length + 2 * at + 1]!;
  }

  /**
   * The answers with which `value`, where an answer gave it, would be `other`, and for a number also one less and one
   * more; else `null`, also where `text` is given and the player typed something else.
   */
  #wanted(
    value: unknown,
    other: unknown,
    text: string | null = null,
  ): { from: Typed; answers: string[] } | null {
    if (!isTyped(value) || !isTyped(other)) return null;
    const source = this.#sourceOf(value);
    const measured =
      source === undefined && typeof value === "number" ? this.#lengths.get(value) : undefined;
    const from = source ?? measured?.from;
    // Most values that a script compares come from no answer.
    if (from === undefined || (text !== null && from.text !== text)) return null;
    const answers: string[] = [];
    for (const each of typeof other === "number" ? [other, other - 1, other + 1] : [other])
      if (measured === undefined) answers.push(...from.answers([String(each)]));
      else if (Number.isInteger(each) && Number(each) >= 0 && Number(each) < LONG_TEXT)
        answers.push(...from.answers([ofLength(measured.text, Number(each))]));
    return { from, answers };
  }

  /** `value` met `other` in a comparison: where the player gave `value`, or the clock did, `other` is worth trying. */
  #learn(value: unknown, other: unknown): void {
    if (typeof value === "string" || typeof value === "number") {
      const wanted = this.#wanted(value, other);
      if (wanted !== null)
        for (const answer of wanted.answers) this.#addAnswer(wanted.from.place, answer);
      const field = typeof value === "number" ? this.#clock.get(value) : undefined;
      if (field !== undefined && typeof other === "number" && Number.isInteger(other)) {
        let values = this.#fields.get(field);
        if (values === undefined) this.#fields.set(field, (values = new Set()));
        if (values.size < 40) for (const each of [other, other - 1, other + 1]) values.add(each);
      }
      return;
    }
    const at = amount(value);
    const to = amount(other);
    if (at === null || to === null) return;
    const kind = kindOf(value);
    if (kind === "duration") {
      if (to > at && this.#gaps.size < 200) this.#gaps.add(to - at + 1000).add(to + 1000);
    } else if (kind !== "time" && this.#moments.size < 200) this.#moments.add(to);
  }

  #addAnswer(place: number, answer: string): void {
    if (this.#testing) {
      if (answer.trim() !== "" && Number.isFinite(Number(answer)))
        this.#addBreaker(place, Number(answer));
      return;
    }
    let known = this.#answers.get(place);
    if (known === undefined) this.#answers.set(place, (known = new Set()));
    if (known.size < 60 && answer.length < LONG_TEXT) known.add(answer);
  }

  // ---- Random draws.

  #decide(draw: RandomDrawView): RandomOutcome | null {
    if (this.#recall !== null) return this.#recall(draw);
    if (this.#replaying !== null) return this.#replaying.shift() ?? null;
    return this.#outcome(draw);
  }

  /** Half the time what the session draws, else the outcome of this place that play had least. */
  #outcome(draw: RandomDrawView): RandomOutcome | null {
    const { support } = draw;
    if (this.#draw() < 0.5) return null;
    let options: RandomOutcome[];
    if (support.kind === "chance") {
      if (support.percent <= 0 || support.percent >= 100) return null;
      options = [true, false].map((value) => ({ kind: "boolean", value }));
    } else if (support.kind === "integer") {
      const { min, max } = support;
      options =
        max - min < 24
          ? Array.from({ length: max - min + 1 }, (_, at) => ({ kind: "number", value: min + at }))
          : [min, max, min + Math.floor(this.#draw() * (max - min + 1))].map((value) => ({
              kind: "number",
              value,
            }));
    } else if (support.kind === "candidates" || support.kind === "weighted") {
      const all = support.candidates.length;
      options = Array.from({ length: Math.min(all, 40) }, (_, at) =>
        all <= 40 ? at : Math.floor(this.#draw() * all),
      )
        .filter((index) => support.kind === "candidates" || support.weights[index]! > 0)
        .map((index) => ({ kind: "index", index }));
    } else if (support.kind === "unit")
      options = [0, 0.5, 1 - 2 ** -53, this.#draw()].map((value) => ({ kind: "number", value }));
    else return null;
    let had = this.#draws.get(draw.site);
    if (had === undefined) this.#draws.set(draw.site, (had = new Map()));
    let least = Infinity;
    let best: RandomOutcome[] = [];
    for (const option of options) {
      const count = had.get(JSON.stringify(option)) ?? 0;
      if (count < least) {
        least = count;
        best = [option];
      } else if (count === least) best.push(option);
    }
    if (best.length === 0) return null;
    const chosen = this.#pick(best);
    const key = JSON.stringify(chosen);
    had.set(key, (had.get(key) ?? 0) + 1);
    return chosen;
  }

  // ---- What the player can do.

  /** The place an ask or a wait stands at, which its options are counted under. */
  #placeOf(world: World): number {
    return world.view.place ?? -1;
  }

  options_(world: World): Input[] {
    const { stop } = world;
    if (stop.kind === "ended" || stop.kind === "failed" || stop.kind === "stuck")
      return this.#again(world);
    if (stop.kind !== "ask" && stop.kind !== "pause") return [];
    const options: Input[] = [];
    const had = new Map<string, number>();
    for (const { text, busy } of world.buttons) {
      const nth = (had.get(text) ?? 0) + 1;
      had.set(text, nth);
      if (!busy) options.push({ do: "press", key: `press ${JSON.stringify(text)}`, text, nth });
    }
    const { action } = stop;
    if (stop.kind === "pause") {
      if (action !== null) options.push({ do: "wait", key: "let time pass" });
      return options;
    }
    const answer = (key: string, payload: Payload, typed?: string): void => {
      options.push({ do: "answer", key, payload, ...(typed === undefined ? {} : { typed }) });
    };
    if (action?.kind === "capture") {
      answer("take the photo", { kind: "captured", media: { kind: "image", reference: photo() } });
      answer("have no camera", { kind: "unavailable", reason: "denied" });
      return options;
    }
    if (action?.kind !== "interaction") return options;
    if (
      action.timeoutMs !== null ||
      world.view.backgroundActions.some(({ kind }) => kind === "timer")
    )
      options.push({ do: "wait", key: "let time pass" });
    const place = this.#placeOf(world);
    const learnt = [
      ...(this.#answers.get(place) ?? []),
      ...(this.#aimedAt !== null || this.#draw() < BREAKS_ANYWAY
        ? (this.#breakers.get(place) ?? [])
        : []),
      ...this.#wordsAt(place),
    ];
    const { ui } = action;
    switch (ui.kind) {
      case "choice":
        ui.options.forEach((option, optionIndex) =>
          answer(`choose ${JSON.stringify(option.text)}`, { kind: "selectedOption", optionIndex }),
        );
        break;
      case "text":
      case "number":
      case "temporal": {
        const kind = ui.kind === "temporal" ? ui.temporalKind : ui.kind;
        for (const text of new Set([
          ...TYPED[kind]!,
          ...learnt,
          ...(ui.prefill === undefined ? [] : [ui.prefill]),
        ]))
          answer(`type ${JSON.stringify(text)}`, { kind: "submittedText", submittedText: text });
        break;
      }
      case "password":
        for (const text of ["test", ...learnt])
          answer(
            `type the password ${JSON.stringify(text)}`,
            { kind: "submittedPassword", hash: hashOf(text) },
            text,
          );
        break;
      case "image":
        answer("give a picture", { kind: "image", reference: photo() });
        if (ui.allowSkip) answer("skip the picture", { kind: "skip" });
        break;
      case "form":
        options.push(...formsOf(ui, learnt, () => this.#draw()));
        if (ui.cancel !== null) answer("cancel the form", { kind: "cancel" });
        break;
      case "export":
        answer("close the text", { kind: "close" });
        break;
      case "import":
        for (const text of ["test", ...learnt])
          answer(`import ${JSON.stringify(text)}`, { kind: "import", text });
        answer("import nothing", { kind: "cancel" });
        break;
      default: {
        const name = `press ${JSON.stringify(ui.kind === "button" ? ui.buttonLabel : ui.buttonText)}`;
        answer(name, { kind: "activate" });
        // The script keeps how long the press took.
        if (action.expectedResult === "duration") this.#gaps.add(5_000).add(90_000);
      }
    }
    return options;
  }

  /** The options that were not refused here before. */
  #openOptions(world: World): Input[] {
    const options = this.options_(world);
    const refused = this.#refused.get(this.#placeOf(world));
    return refused === undefined ? options : options.filter(({ key }) => !refused.has(key));
  }

  /** The answers that the text of the question names. */
  #wordsAt(place: number): readonly string[] {
    let words = this.#words.get(place);
    if (words === undefined) {
      const instruction = Math.floor(Math.max(0, place) / 2);
      words = this.options.off.has("words") ? [] : this.script.knowledge.words(instruction);
      this.#words.set(place, words);
    }
    return words;
  }

  /** Playing again: soon, after some usual gaps, after the gaps and at the dates the script asks about. */
  #again(world: World): Input[] {
    const options: Input[] = [];
    const again = (key: string, when: When): void => {
      options.push({ do: "again", key: `play again ${key}`, when });
    };
    again("a minute later", { afterMs: 0 });
    for (const hours of [1, 8, 24, 24 * 7, 24 * 30])
      again(`${hours} hours later`, { afterMs: hours * 3_600_000 });
    for (const gap of [...this.#gaps].slice(0, 20))
      again(`${Math.round(gap / 1000)} seconds later`, { afterMs: gap });
    for (const moment of [...this.#moments].slice(-20))
      if (moment > world.nowMs) again(`at ${new Date(moment).toISOString()}`, { atMs: moment });
    if (this.#fields.size > 0)
      for (let count = 0; count < 6; count += 1) {
        const fields: Record<string, number> = {};
        for (const [name, values] of this.#fields)
          if (this.#draw() < 0.75) fields[name] = this.#pick([...values]);
        if (Object.keys(fields).length > 0)
          again(
            `when ${Object.entries(fields)
              .map(([name, value]) => `${name} is ${value}`)
              .join(" and ")}`,
            { fields },
          );
      }
    return options;
  }

  /**
   * The pauses to take one of, where the draw `chosen` fell; none where the player answers at once. The times that a script
   * was seen to compare share with no other: a crash can need a chain of them.
   */
  #pausesFor(chosen: number): readonly number[] {
    if (this.#gaps.size === 0) return chosen < 0.08 ? PAUSES_MS : [];
    if (chosen < 0.08) return [...this.#gaps];
    return chosen < 0.09 ? PAUSES_MS : [];
  }

  /**
   * The option tried least at this place, mostly; now and then any, taking a while, or leaving to come back later. In a
   * row of answers, with a chance of 50 %, the next one.
   */
  #choose(world: World): Input | null {
    const place = this.#placeOf(world);
    if (world.stop.kind === "ask" || world.stop.kind === "pause") {
      const chosen = this.#draw();
      if (chosen < 0.01) {
        const back = this.#pick(this.#again(world));
        return { ...back, key: `leave, and ${back.key}` };
      }
      const pauses = world.stop.kind === "ask" ? this.#pausesFor(chosen) : [];
      if (pauses.length > 0) {
        const ms = this.#pick(pauses);
        return { do: "think", key: `think for ${Math.round(ms / 1000)} s`, ms };
      }
      const { action } = world.stop;
      const text =
        action?.kind === "interaction" && action.ui.kind === "text"
          ? this.#rows.next(world.way, place, () => this.#draw())
          : null;
      if (text !== null)
        return {
          do: "answer",
          key: `type ${JSON.stringify(text)}`,
          payload: { kind: "submittedText", submittedText: text },
        };
    }
    const options = this.#openOptions(world);
    if (options.length === 0) return null;
    if (options.length === 1 || this.#draw() < 0.35) return this.#pick(options);
    const tried = this.#tries.get(place);
    let least = Infinity;
    let best: Input[] = [];
    for (const option of options) {
      const tries = tried?.get(option.key) ?? 0;
      if (tries < least) {
        least = tries;
        best = [option];
      } else if (tries === least) best.push(option);
    }
    return this.#pick(best);
  }

  // ---- One step, and what it showed.

  /** Keeps the session of `world` where the script made it the longest, or as long with less of the player's pauses. */
  #keepLongest({ leastScriptMs: ms, sceneMs, way }: World): void {
    const { longest } = this;
    if (ms > longest.ms || (ms === longest.ms && sceneMs < longest.sceneMs))
      this.longest = { ms, sceneMs, way };
  }

  /** Does `input` in `world`; gives how much no play had shown before, or `null` where the input does not fit. */
  #step(world: World, input: Input): number | null {
    const { meter } = this.script;
    const place = world.view === null ? -1 : this.#placeOf(world);
    meter.clear();
    this.#replaying = null;
    this.#clock.clear();
    this.#closer = [];
    this.#hint = null;
    this.#typed = null;
    this.#held = false;
    this.#lengths.clear();
    this.#nearest.clear();
    this.#lookUps = 0;
    for (const key of this.#pieces.keys()) if (isVague(key)) this.#pieces.delete(key);
    this.#give(input, place);
    if (input.do === "answer" && typeof input.payload.submittedText === "string")
      this.#typed = input.payload.submittedText;
    const { key } = input;
    if (input.do === "again") this.#keepLongest(world);
    if (input.do === "again" && world.leastScriptMs > LONG_MS && this.#recall === null)
      this.long += 1;
    const fits = world.do(input);
    this.#solve();
    this.steps += 1;
    if (this.steps % MARKS === 0) this.#mark();
    if (input.do === "again") this.sessions += 1;
    if (!fits) {
      // A refused return is about the clock where this world stands, not about the place.
      if (world.stop.kind !== "broken" && input.do !== "again")
        this.#refused.set(place, (this.#refused.get(place) ?? new Set()).add(key));
      return null;
    }
    let tried = this.#tries.get(place);
    if (tried === undefined) this.#tries.set(place, (tried = new Map()));
    tried.set(key, (tried.get(key) ?? 0) + 1);
    let news = 0;
    const count = this.script.plan.instructions.length;
    for (const id of meter.trail) {
      if (this.seen[id] === 0) {
        this.seen[id] = 1;
        news += 1;
      }
      if (id >= count) this.#ways[(id - count) >> 1] = 1 + ((id - count) & 1);
    }
    if (world.stop.kind !== "broken")
      this.#map.note(place, key, this.#placeOf(world), meter.trail, count);
    if (news > 0) {
      this.lastNews = this.steps;
      this.#mark();
    }
    this.#judge(world);
    return news;
  }

  /** Remembers the texts of `input` as answers to the question at `place`; a vague one of an `earlier` step teaches nothing. */
  #give(input: Input, place: number, earlier = false): void {
    const give = (text: unknown): void => {
      if (typeof text !== "string") return;
      const key = keyOf(text);
      // The latest answer comes last.
      this.#given.delete(key);
      this.#given.set(key, typed(earlier && isVague(key) ? -1 : place, text));
      this.#pieces.delete(key);
      if (text.trim() === "" || !Number.isFinite(Number(text))) return;
      this.#movers.delete(place);
      this.#movers.set(place, Number(text));
      if (this.#movers.size > MOVERS) this.#movers.delete(this.#movers.keys().next().value!);
    };
    if (input.do === "answer") give(input.payload.submittedText);
    else if (input.do === "form") for (const { text } of input.edits) give(text);
  }

  #mark(): void {
    let covered = 0;
    for (let id = 0; id < this.script.plan.instructions.length; id += 1) covered += this.seen[id]!;
    this.curve.push({ step: this.steps, seconds: +this.seconds.toFixed(2), covered });
  }

  #judge(world: World): void {
    const { stop, way } = world;
    if (stop.kind === "ended") this.ends += 1;
    // What an earlier way leads to is none of the search's own finds.
    const seen = this.#recall === null ? 1 : 0;
    const met = metIn(world);
    const { meter } = this.script;
    const crash = stop.kind === "failed" ? met?.instruction : undefined;
    // It got past all that ran in this step, but for a crash where it stood for the first time.
    for (const id of meter.trail)
      if (id < this.passed.length && (id !== crash || meter.ranAgain(id))) this.passed[id] = 1;
    if (met === null) return;
    if (stop.kind === "failed" && met.kind === "crash") {
      const { start, end } = stop.failure.span;
      const risk = this.script.risks.brokenBy(met.instruction!, start.offset, end.offset);
      if (risk !== undefined) this.broken[risk.id] = 1;
    }
    const found = this.#asOne(met);
    this.#met = found.key;
    this.#note({ ...found, way, seen });
  }

  /** `met`, or the one find that a function that crashes for each of its many calls is: that is one mistake. */
  #asOne(met: Met): Met {
    if (met.caller === undefined || this.findings.has(met.key)) return met;
    const crash = crashOf(met);
    const others = [...this.findings.keys()].filter((each) => each.startsWith(`${crash} by `));
    if (others.length < CALLERS) return met;
    return { ...met, key: `${crash} by others`, calledAt: null, caller: null };
  }

  /**
   * Keeps all that a watch found in the last step of `world`, each with the way that led there, and gives their keys;
   * `seen` as in `Finding`.
   */
  collect({ faults, way }: World, seen: 0 | 1): string[] {
    const met = faults.map((lost) => metAt(this.script, lost, this.script.kinds.change));
    for (const each of met) this.#note({ ...each, way, seen });
    return met.map(({ key }) => key);
  }

  /** Keeps `found`, or of two ways to one fault the better, whole: what it says, and a watch's look, go with the way. */
  #note(found: Finding): void {
    if (isStop(found.kind) && found.instruction !== null) this.stops.add(found.instruction);
    const known = this.findings.get(found.key);
    const isBetter = known === undefined || byWorth(worthOf(found.way), worthOf(known.way)) < 0;
    const seen = (known?.seen ?? 0) + found.seen;
    this.findings.set(found.key, { ...(isBetter ? found : known), seen });
  }

  // ---- The archive.

  #cellOf(world: World): { stand: string; cell: string } {
    const stand = `${world.stop.kind} ${world.view.place} ${world.sessions > 1 ? "later" : "first"}`;
    let hash = 0;
    for (let at = 0; at < this.#ways.length; at += 1)
      if (this.#ways[at] !== 0) hash = (Math.imul(hash, 31) + at * 3 + this.#ways[at]!) | 0;
    return { stand, cell: `${stand} ${hash}` };
  }

  /** Keeps a copy of `world` where the step to it showed something new or stands somewhere new. */
  #keep(world: World, news: number): Node | null {
    if (world.stop.kind === "broken" || world.stop.kind === "frozen") return null;
    const { stand, cell } = this.#cellOf(world);
    const closer = this.#closer;
    const known = this.#cells.get(cell) ?? 0;
    const stands = this.#stands.get(stand) ?? 0;
    this.#cells.set(cell, known + 1);
    if (news === 0 && closer.length === 0 && (known > 0 || stands >= CELLS_PER_STAND)) return null;
    this.#stands.set(stand, stands + 1);
    const node: Node = { world: world.fork(), cell, picks: 0, news };
    this.#archive.push(node);
    for (const target of closer) {
      if (target.node !== null) this.#route(target, target.node, node);
      target.node = node;
      if (this.script.risks.isTest(target.place)) target.tries = 0;
    }
    if (this.#archive.length > NODES) this.#prune();
    return node;
  }

  #prune(): void {
    const held = new Set([...this.targets.values()].map(({ node }) => node));
    const kept = this.#archive
      .map((node, at) => ({
        node,
        worth: held.has(node) ? Infinity : (1 + node.news) / (1 + node.picks) + at / 1e6,
      }))
      .sort((a, b) => b.worth - a.worth)
      .slice(0, Math.floor(NODES * 0.7));
    this.#archive.length = 0;
    for (const { node } of kept) this.#archive.push(node);
  }

  /** The inputs between two nodes that each came closer to `target`: a stretch worth repeating. */
  #route(target: Target, from: Node, to: Node): void {
    const steps: Input[] = [];
    const { way } = from.world;
    for (let at = to.world.way; at !== way; at = at.from) {
      if (at.from === null) {
        // Another start than that of `from`, which only a stretch from the very beginning can do without.
        if (way.from !== null) return;
        break;
      }
      steps.push(at.input);
      if (steps.length > 2_000) return;
    }
    if (steps.length === 0) return;
    steps.reverse();
    if (target.routes.length < 6) target.routes.push({ steps, rate: 1 / steps.length });
    else target.routes[Math.floor(this.#draw() * 6)] = { steps, rate: 1 / steps.length };
  }

  #select(): Node {
    const total = this.#archive.length;
    // A tournament: of a few nodes at random, the one picked least for what it showed; late nodes are drawn more often.
    let best: Node | null = null;
    let bestScore = -Infinity;
    for (let count = 0; count < 6; count += 1) {
      const draw = this.#draw();
      const node = this.#archive[Math.floor((count % 2 === 0 ? draw : Math.sqrt(draw)) * total)]!;
      const score = Math.log2(2 + node.news) / (1 + node.picks);
      if (score > bestScore) {
        best = node;
        bestScore = score;
      }
    }
    return best!;
  }

  // ---- Playing.

  #enter(node: Node): World {
    node.picks += 1;
    this.script.kinds.play += 1;
    this.#given = new Map();
    this.#movers.clear();
    this.#pieces.clear();
    this.#ways.fill(0);
    const steps: Played[] = [];
    for (let at: Played | null = node.world.way; at !== null && steps.length < 200; at = at.from)
      steps.push(at);
    for (const { input, place } of steps.reverse()) this.#give(input, place, true);
    return node.world.fork();
  }

  /**
   * Where to play toward `target` from. Where the play that came closest has ended its session, only other answers in
   * that session come closer, so for a risk that is a few answers before its end, given by a new player.
   */
  #beforeEnd({ node, place }: Target): Node {
    const { stop } = node!.world;
    const over = stop.kind === "ended" || stop.kind === "failed";
    if (!over || !this.script.risks.isTest(place)) return node!;
    const session: Played[] = [];
    for (let at: Played | null = node!.world.way; at !== null; at = at.from) {
      if (at.input.do === "again" || at.input.do === "start") break;
      if (session.length === LONGEST_BACK) return node!;
      session.push(at);
    }
    session.splice(0, 1 + Math.floor(this.#draw() * BACK));
    const { watch } = this.script;
    watch.current = null;
    const steps = session.reverse().map((step) => ({ input: inputOf(step), draws: step.draws }));
    const world = watchedBy(UNWATCHED, () => this.replay(steps));
    watch.current = this;
    return world === null ? node! : { world, cell: "", picks: 0, news: 0 };
  }

  #roll(node: Node, length: number): void {
    const world = this.#enter(node);
    let without = 0;
    for (let count = 0; count < length; count += 1) {
      const input = this.#choose(world);
      if (input === null) return;
      const news = this.#step(world, input);
      if (news === null) {
        if (world.stop.kind === "broken") return;
        continue;
      }
      const kept = this.#keep(world, news);
      without = news > 0 ? 0 : without + 1;
      if (news > 0) length = Math.max(length, count + 40);
      void kept;
      if (world.stop.kind === "broken" || world.stop.kind === "frozen") return;
      if (this.#isOver()) return;
    }
  }

  /** Whether code that has not run lies behind the comparison of `target`, as far as its instruction shows. */
  #matters({ place }: Target): boolean {
    const { flow, knowledge, placeInstruction, plan } = this.script;
    if (this.script.risks.isTest(place)) return false;
    const at = placeInstruction[place]!;
    const { kind } = plan.instructions[at]!;
    if (kind !== "jumpIfFalse" && kind !== "loopStart") return true;
    const ways = plan.instructions.length + 2 * at;
    return flow
      .successors(at)
      .some(
        ({ target }, way) =>
          target !== null && this.seen[ways + way] === 0 && knowledge.reachable[target] === 1,
      );
  }

  /** The missed comparisons that may keep code closed. */
  get missed(): Target[] {
    return [...this.targets.values()].filter((target) => this.#matters(target));
  }

  /** The conditions that still have a way to take, each with what the plan says they wait for. */
  #openGates(): readonly Gate[] {
    if (this.#openAt === this.lastNews) return this.#open;
    this.#openAt = this.lastNews;
    const { flow, knowledge, plan } = this.script;
    const count = plan.instructions.length;
    this.#open = [];
    for (let at = 0; at < count; at += 1) {
      const held = this.seen[count + 2 * at];
      if (held === this.seen[count + 2 * at + 1]) continue;
      let gate = this.#gates.get(at);
      if (gate === undefined) {
        const [holds, fails] = flow.successors(at);
        const behind = (held === 1 ? fails : holds)?.target ?? null;
        const { sets, moves } = knowledge.openers(at, held === 0);
        gate =
          behind === null || knowledge.reachable[behind] === 0
            ? null
            : {
                at,
                behind,
                suppliers: [...(sets.size > 0 ? sets : moves)],
                counts: sets.size === 0 && [...moves].some((id) => knowledge.isCounter(id)),
                tries: 0,
              };
        this.#gates.set(at, gate);
      }
      if (gate !== null) this.#open.push(gate);
    }
    return this.#open;
  }

  /** Of a few open conditions, the one with the most code behind it for how often it was tried. */
  #aimAtGate(): Gate | null {
    const open = this.#openGates();
    let best: Gate | null = null;
    let bestScore = -1;
    for (let count = 0; count < 5 && open.length > 0; count += 1) {
      const gate = this.#pick(open);
      const behind = this.script.knowledge.behind(gate.behind, this.seen);
      const score = Math.log2(2 + behind) / (1 + gate.tries);
      if (score > bestScore) {
        best = gate;
        bestScore = score;
      }
    }
    return best;
  }

  /**
   * Plays from `node` by the map: to code that gives `end` the value it waits for, to `end`, and back until it `opened`.
   * Now and then it strays, since what stands in the way is often the state and not the place. Where an input that led
   * to the code before does not, it goes back and tries the others, first what the script compared the answer with.
   */
  #walk(
    node: Node,
    end: number,
    supplied: readonly number[],
    opened: () => boolean,
    nearness: () => number,
    counts = false,
  ): void {
    // A declaration only starts a value over, which no walk needs.
    const suppliers = supplied.filter(
      (id) => this.seen[id] === 1 && !this.script.plan.instructions[id]!.kind.startsWith("declare"),
    );
    let goal = suppliers.length === 0 ? end : this.#pick(suppliers);
    const peeks = !this.options.off.has("peek");
    // How often to come by a supplier before `end`. A long count needs many, with hardly a step beside the way.
    const patient = counts && this.#draw() < 0.3;
    const visits = peeks ? this.#pick(patient ? [10, 30, 100] : [1, 1, 3, 10, 30]) : 1;
    let visited = 0;
    let world = this.#enter(node);
    const used = new Map<number, Map<string, number>>();
    const length = this.#pick([20, 60, 200, 600]);
    const stray = this.#pick(patient ? [0, 0, 0.02] : [0, 0.05, 0.2, 0.5]);
    let left = length;
    let over = false;
    let before: { world: World; tried: Set<string> } | null = null;
    let hint: string | null = null;
    while (left > 0 && !this.#isOver()) {
      left -= 1;
      const place = this.#placeOf(world);
      let usedHere = used.get(place);
      if (usedHere === undefined) used.set(place, (usedHere = new Map()));
      let input: Input | null = null;
      let near = Infinity;
      if (!over && this.#draw() >= stray) {
        let least = Infinity;
        const options = this.#openOptions(world);
        const distances = this.#map.distances(
          place,
          options.map(({ key }) => key),
          goal,
        );
        const nearest = Math.min(...distances);
        for (const [at, option] of options.entries()) {
          const known = distances[at]!;
          if (before?.tried.has(option.key) === true) continue;
          // What was never tried here may lead there as well as the others do.
          const distance = peeks && known === Infinity ? nearest + 0.5 : known;
          const told =
            hint !== null && option.do === "answer" && option.payload.submittedText === hint;
          const far = told
            ? -1
            : distance + Math.log2(1 + (usedHere.get(option.key) ?? 0)) + this.#draw() / 2;
          if (far < least) {
            least = far;
            input = option;
            near = nearest;
          }
        }
      }
      hint = null;
      if (near !== 1 || !peeks) before = null;
      else before ??= { world: world.fork(), tried: new Set() };
      input ??= this.#choose(world);
      if (input === null) return;
      usedHere.set(input.key, (usedHere.get(input.key) ?? 0) + 1);
      const best = nearness();
      const news = this.#step(world, input);
      if (news === null) {
        if (world.stop.kind === "broken") return;
        continue;
      }
      const there = this.script.meter.trail.includes(goal);
      this.#keep(world, news);
      if (world.stop.kind === "broken" || world.stop.kind === "frozen") return;
      if (news > 0) left = Math.max(left, 40);
      if (over) continue;
      if (before !== null && !there && !opened() && before.tried.size < PEEKS) {
        before.tried.add(input.key);
        world = before.world.fork();
        hint = this.#hint;
        if (hint !== null) this.#addAnswer(place, hint);
        continue;
      }
      before = null;
      if (opened()) {
        over = true;
        left = 40;
      } else if (there) {
        if (goal !== end) visited += 1;
        if (suppliers.length === 0 || (goal !== end && visited % visits === 0)) goal = end;
        else goal = this.#pick(suppliers);
        used.clear();
        if (nearness() < best) left = length;
      }
    }
  }

  /** The comparisons to play toward now: the script's own that `fit`, or those of risks whose value play can move. */
  #toAimAt(stale: boolean, fit: (target: Target) => boolean): Target[] {
    const { risks } = this.script;
    const own: Target[] = [];
    const risky: Target[] = [];
    for (const target of this.targets.values()) {
      if (target.node === null) continue;
      if (!risks.isTest(target.place)) {
        if (fit(target)) own.push(target);
      } else if (this.#moves[target.place] === 1 && target.tries < IN_VAIN) risky.push(target);
    }
    if (risky.length === 0) return own;
    return own.length === 0 || this.#draw() < (stale ? AT_RISKS : AT_RISKS_EARLY) ? risky : own;
  }

  /** Repeats the routes that brought `target` closer, as long as they do. */
  #drive(target: Target): void {
    target.tries += 1;
    const node = target.node!;
    // A goal a million points away takes all the time there is, so other play keeps most of it.
    const mayGoOn = (): boolean => this.#driven < this.steps / 3 + 3_000;
    for (const route of [...target.routes].sort((a, b) => b.rate - a.rate)) {
      if (this.done[target.place] === 1 || !mayGoOn()) return;
      let world = this.#enter(target.node ?? node);
      const from = target.best;
      let best = from;
      let spent = 0;
      let idle = 0;
      while (this.done[target.place] === 0 && idle < 2 && mayGoOn() && !this.#isOver()) {
        for (const input of route.steps) {
          const news = this.#step(world, input);
          spent += 1;
          this.#driven += 1;
          if (news === null) {
            if (world.stop.kind === "broken") return;
            continue;
          }
          this.#closer = this.#closer.filter((each) => each !== target);
          if (news > 0) this.#keep(world, news);
          if (world.stop.kind === "broken" || world.stop.kind === "frozen") return;
        }
        if (target.best < best) {
          best = target.best;
          idle = 0;
          // Its own progress counts as progress: a goal a million points away is no loop while play gets nearer.
          this.lastNews = this.steps;
          target.node = { world: world.fork(), cell: "", picks: 0, news: 0 };
        } else idle += 1;
      }
      route.rate = (from - best) / Math.max(1, spent);
    }
    target.routes = target.routes.filter(({ rate }) => rate > 0);
  }

  run(): void {
    this.#started += this.seconds;
    this.script.watch.current = this;
    watching.save = this.saves;
    watching.values = this.values;
    watching.collect = (world) => this.collect(world, this.#recall === null ? 1 : 0);
    chance.decide = (draw) => this.#decide(draw);
    const { meter } = this.script;
    meter.clear();
    // As in `replay`, the session draws by itself before the player's first step.
    this.#replaying = [];
    const root = new World(this.script);
    for (const id of meter.trail) this.seen[id] = 1;
    this.#mark();
    this.#judge(root);
    this.#replayEarlier();
    if (root.stop.kind === "broken" || root.stop.kind === "frozen") {
      this.stoppedBy = "the first run";
      this.#finish();
      return;
    }
    this.#root = this.#keep(root, 1);
    for (let round = 0; ; round += 1) {
      if (this.#isOver()) {
        this.stoppedBy = "time";
        break;
      }
      if (this.steps - this.replayed.steps >= this.options.steps) {
        this.stoppedBy = "steps";
        break;
      }
      if (this.steps - this.lastNews > Math.max(this.options.patience, this.lastNews)) {
        this.stoppedBy = "nothing new";
        break;
      }
      // Where hardly any new code comes, more of play goes to looking for crashes and sessions without end.
      const stale = this.steps - this.lastNews > Math.max(2_000, this.lastNews / 4);
      this.#aimedAt = null;
      if (round % 4 === 1 && !this.options.off.has("drive")) {
        const open = this.#toAimAt(stale, () => true).filter(({ routes }) => routes.length > 0);
        if (open.length > 0) {
          const target = open.reduce((a, b) => (b.tries < a.tries ? b : a));
          this.#aimedAt = this.script.risks.isTest(target.place) ? target.place : null;
          this.#drive(target);
          continue;
        }
      }
      if (round % 4 === 3 && !(stale && this.#draw() < 0.5) && !this.options.off.has("gate")) {
        const gate = this.#aimAtGate();
        if (gate !== null) {
          gate.tries += 1;
          // What a stored answer decides may need a player who has not given it yet.
          const node = this.#root !== null && this.#draw() < 0.4 ? this.#root : this.#select();
          const opened = (): boolean => this.seen[gate.behind] === 1;
          this.#walk(node, gate.at, gate.suppliers, opened, () => 0, gate.counts);
          continue;
        }
      }
      if (round % 4 >= 2 && !this.options.off.has("aim")) {
        // On the way to a comparison that keeps no code closed there can still be a crash or a session without end.
        const any = this.#draw() < (stale ? 0.75 : 0.25);
        const open = this.#toAimAt(stale, (target) => any || this.#matters(target));
        if (open.length > 0) {
          const target = this.#pick(open);
          target.tries += 1;
          this.#aimedAt = this.script.risks.isTest(target.place) ? target.place : null;
          this.#walk(
            this.#beforeEnd(target),
            this.script.placeInstruction[target.place]!,
            [],
            () => this.done[target.place] === 1,
            () => target.best,
          );
          continue;
        }
      }
      const fresh = !this.options.off.has("fresh") && this.#root !== null && this.#draw() < 0.15;
      this.#roll(fresh ? this.#root! : this.#select(), this.#pick([8, 24, 80, 240]));
    }
    // What comes after this is no part of the search, and not timed with it.
    this.#mark();
    this.#finish();
  }

  #finish(): void {
    const { kinds, watch } = this.script;
    watch.current = null;
    watching.save = null;
    if (kinds.on) {
      this.#changePlays();
      this.kinds = kinds.found();
    }
    // What a report plays again is no play of the search.
    kinds.on = false;
    this.script.names.on = false;
    Object.assign(watching, UNWATCHED);
  }

  // ---- Playing with other values from outside.

  /**
   * Plays ways again on which something from outside comes into a place, with one part of it of another kind: that is
   * what a save or a page can hold as well, and the compiler cannot check it. Only the watches on kinds and on values
   * learn from it, and the one on names which were there: nothing else in such a play counts as reached or found.
   */
  #changePlays(): void {
    const { kinds } = this.script;
    const [steps, began] = [this.steps, this.seconds];
    const allowed = CHANGED.share * began + CHANGED.freeMs / 1000;
    const isOver = (): boolean => this.seconds - began > allowed;
    const ways = new Map<string, Set<Played>>();
    for (const { filling, ways: came } of kinds.lines())
      for (const source of kinds.origins.sourcesOf(filling))
        for (const way of came) ways.set(source, (ways.get(source) ?? new Set()).add(way));
    const queues = [...kinds.read].map(([source, { key, value, way: first }]) => {
      // A `null` fills no place, so of that only the way to where it was read is known.
      const known = [...(ways.get(source) ?? (first === undefined ? [] : [first]))]
        .sort((a, b) => a.depth - b.depth)
        .slice(0, 4);
      const sample = toCanonical(value);
      const swaps =
        known.length === 0
          ? []
          : swapsOf(sample, (path, kind) => kinds.origins.takes(source, path, kind));
      return swaps.map((swap, at) => ({
        source,
        key,
        sample,
        swap,
        way: known[at % known.length]!,
      }));
    });
    // Each source gets one before any gets a second.
    const all = queues
      .flatMap((queue) => queue.map((each, round) => ({ ...each, round })))
      .sort((a, b) => a.round - b.round);
    let plays = 0;
    for (const { source, key, sample, swap, way } of all) {
      if (plays === CHANGED.plays || isOver()) break;
      plays += 1;
      kinds.play += 1;
      const { kind, path } = swap;
      const [part, value] = [path.map(stepText).join(""), otherText(kind)];
      kinds.change = { at: Number(source.split(" ")[1]), part, kind, value };
      const isLoad = source.startsWith("load");
      if (!isLoad)
        kinds.swap = (from, value) =>
          from === source ? fromCanonical(swapped(toCanonical(value), swap)) : value;
      this.#playChanged(
        stepsOf(way),
        isLoad ? [{ key, value: swapped(sample, swap) }] : [],
        isOver,
      );
      kinds.swap = null;
      kinds.change = null;
    }
    this.steps = steps;
    this.changed = { plays, left: all.length - plays, seconds: +(this.seconds - began).toFixed(2) };
  }

  /** Plays `way` as far as it goes, from a start that finds `storage`; where that leads elsewhere, with answers of its own. */
  #playChanged(way: readonly Played[], storage: World["storage"], isOver: () => boolean): void {
    const [start, ...steps] = way;
    this.#recall = null;
    this.#replaying = start!.draws.map(plain);
    const world = new World(this.script, undefined, storage);
    for (const step of steps) {
      if (world.stop.kind === "broken" || world.stop.kind === "frozen" || isOver()) return;
      this.#replaying = step.draws.map(plain);
      if (!world.do(inputOf(step))) {
        const options = this.options_(world);
        if (options.length === 0) return;
        this.#replaying = null;
        world.do(this.#pick(options));
      }
    }
  }

  // ---- Playing earlier finds again.

  /** Plays the ways of what earlier reports found, each fault until one of its ways shows it; for a watch, every one. */
  #replayEarlier(): void {
    const { earlier = [], off } = this.options;
    if (off.has("earlier") || earlier.length === 0) return;
    const watched = earlier.flat().filter(({ kind }) => isWatched(kind));
    this.#retest(watched);
    for (const ways of earlier) {
      if (watched.includes(ways[0]!)) continue;
      let shown = false;
      const past: Past[] = [];
      for (const found of ways) {
        const reach = new Reach(this.script, found);
        let verdict = this.#follow(found, reach, 0);
        for (let again = 1; again < FOLLOWS && verdict?.state === "unsure"; again += 1)
          verdict = this.#follow(found, reach, again);
        shown = verdict === null;
        if (verdict === null) break;
        const proof = verdict.state === "gone" ? proofOf(found) : null;
        const proofs = proof === null ? [] : [proof];
        past.push({ ...found, ...verdict, proofs, added: [...found.added] });
      }
      if (shown) this.shown.add(ways[0]!);
      else this.past.push(...past);
    }
    this.#recall = null;
    const covered = this.curve.at(-1)!.covered;
    const { steps, seconds } = this;
    this.replayed = { finds: earlier.length, steps, seconds, covered };
    // What earlier plays found costs the search none of its own time.
    this.#started += this.seconds;
  }

  /** `found` showed again in `world`, as the finding `key`; `isExact`: by its own way as it was. */
  #showed(key: string, found: Earlier, world: World, isExact: boolean): null {
    this.showed.add(key);
    if (found.kind === "long") this.#keepLongest(world);
    const proof = isExact ? proofOf(found) : null;
    if (proof !== null) this.again.set(key, [...(this.again.get(key) ?? []), proof]);
    return null;
  }

  /**
   * Answers each of `finds`, a watch's of earlier reports, by itself: each way is played again to its end, with the watch
   * looking each time. It teaches the search nothing, so that the search is the same with the watch off.
   */
  #retest(finds: readonly Earlier[]): void {
    const ways = new Map<string, Earlier[]>();
    for (const found of finds) {
      const way = JSON.stringify([found.kind, found.steps]);
      ways.set(way, [...(ways.get(way) ?? []), found]);
    }
    for (const same of ways.values()) {
      const looks = same.flatMap(({ look }) => look ?? []);
      const { kind } = same[0]!;
      const isOff = (kind === "save" ? this.saves : this.values) === null;
      const watches = watchFor(this.script, kind, looks);
      const { saw } = (watches.save ?? watches.values)!;
      const met = new Set<string>();
      const collect = (world: World): void => {
        for (const key of this.collect(world, 0)) met.add(key);
      };
      const play = (): Played => {
        const world = this.#playedAgain(same[0]!.steps);
        const end = metIn(world);
        if (end !== null) this.#note({ ...this.#asOne(end), way: world.way, seen: 0 });
        return world.way;
      };
      const now = isOff ? [] : told(this.script, watchedBy({ ...watches, collect }, play), true);
      for (const found of same) {
        const answer = isOff
          ? ({ state: "unsure", why: "the watch that finds it is off" } as const)
          : answerOf(found, now, saw.get(lookOf(found.look) ?? ""), met.has(faultOf(found)));
        this.past.push({ ...found, ...answer, added: [...found.added] });
      }
    }
  }

  /** Plays `steps` of an earlier report again as far as they go, with nothing beside them; gives where that ends. */
  #playedAgain(steps: readonly Witness[]): World {
    const { script } = this;
    const moves = new Moves(script, steps, false, 0);
    const { on } = script.kinds;
    script.kinds.on = false;
    script.watch.current = null;
    this.#recall = (draw) => moves.luck(draw) ?? null;
    const world = new World(script);
    const isOver = (): boolean => world.stop.kind === "broken" || world.stop.kind === "frozen";
    while (!isOver() && moves.next(world, (each) => world.do(each)) === true);
    this.#recall = null;
    script.watch.current = this;
    script.kinds.on = on;
    return world;
  }

  /**
   * Plays the way of an earlier find as the player did, with the same answers and the same luck, until the find shows;
   * `null` where it does. What the way does not know gets an answer or an outcome of its own, another each `round`, which
   * can still lead to the find.
   */
  #follow(found: Earlier, reach: Reach, round: number): Verdict | null {
    const { meter } = this.script;
    const moves = new Moves(this.script, found.steps, round % 2 === 1, AGAIN);
    this.#recall = (draw) => {
      const luck = moves.luck(draw);
      return luck === undefined && round > 0 ? this.#outcome(draw) : (luck ?? null);
    };
    this.#given = new Map();
    this.#movers.clear();
    this.#pieces.clear();
    this.#ways.fill(0);
    meter.clear();
    const world = new World(this.script);
    for (const id of meter.trail) this.seen[id] = 1;
    this.#judge(world);
    const attempt = new Attempt(found, reach, this.script);
    const give = (input: Input): boolean => {
      const news = this.#step(world, input);
      if (news !== null) this.#keep(world, news);
      return news !== null;
    };
    /** How many answers that the way does not know came after its last own one. */
    let asked = 0;
    const isShown = play(world, attempt, () => {
      const wasOver = moves.isOver;
      const took = moves.next(world, give);
      if (took === true && !wasOver) asked = 0;
      if (took !== false) return took === true;
      const asks = world.stop.kind === "ask" || world.stop.kind === "pause";
      // Past the end of the way, a few more answers may still lead to the find: a question can have come before it.
      if (!asks || asked >= BESIDE) return false;
      const other = this.#choose(world);
      if (other === null) return false;
      asked += 1;
      give(other);
      return true;
    });
    if (!isShown) return attempt.verdict(world);
    const isLong = found.kind === "long";
    const isExact = attempt.isExact || (isLong && this.#isWholeAgain(found));
    return this.#showed(isLong ? LONG : this.#met, found, world, isExact);
  }

  /**
   * Whether all of the way of `found`, a session of days, can be played as it was. Play knows such a session once a day has
   * passed, and its way can go on. This teaches the search nothing.
   */
  #isWholeAgain(found: Earlier): boolean {
    if (unproven(found) !== null) return false;
    const world = watchedBy(UNWATCHED, () => this.#playedAgain(found.steps));
    return world.leastScriptMs > LONG_MS && isSameWay(found.steps, told(this.script, world.way));
  }

  // ---- Playing a path again.

  /**
   * Plays `steps` from the start, to their end; gives the world it ends in, whose `way` says
   * what it played, or `null` where a step no longer fits or `LIMITS.isOver` came before the end.
   */
  replay(steps: readonly Pick<Witness, "input" | "draws">[]): World | null {
    if (LIMITS.isOver()) return null;
    chance.decide = (draw) => this.#decide(draw);
    this.#given = new Map();
    this.#movers.clear();
    const start = steps[0]?.input.do === "start" ? steps[0] : null;
    this.#replaying = (start?.draws ?? []).map(plain);
    const world = new World(this.script);
    for (const { input, draws } of start === null ? steps : steps.slice(1)) {
      if (world.stop.kind === "broken" || world.stop.kind === "frozen") return null;
      if (LIMITS.isOver()) return null;
      this.#replaying = draws.map(plain);
      if (!world.do(input)) return null;
    }
    return LIMITS.isOver() ? null : world;
  }
}

/** The key of the one finding that is a session of days (`Search.again`). */
export const LONG = "long";

/** Has `next` play on in `world` until the find of `attempt` shows or is gone, or nothing is left to do. */
function play(world: World, attempt: Attempt, next: () => boolean): boolean {
  for (;;) {
    if (attempt.saw(world)) return true;
    if (attempt.isGone || world.stop.kind === "broken" || world.stop.kind === "frozen")
      return false;
    if (!next()) return false;
  }
}

/** The key of a crash without the call that it came through. */
export const crashOf = ({ key }: Met): string => key.replace(/ by (?:\d+|others)$/u, "");

/** A way that says all that it did is worth more than a shorter one that does not. */
function worthOf(way: Played): Worth {
  let isTold = true;
  for (let at: Played | null = way; isTold && at !== null; at = at.from)
    isTold =
      (at.act.act === "start" || at.chain !== null) &&
      isWhole(at.act) &&
      at.draws.every(({ chain }) => chain !== null);
  return [isTold ? 0 : 1, way.depth, wordsOf(way).length];
}
