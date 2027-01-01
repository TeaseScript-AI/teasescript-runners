// Whether an earlier find is gone. This is the only place that says so. What play did is laid beside what the way of the
// find did, answer by answer and draw by draw. Only where they are the same can something show that the find is gone: for
// a watch's find the very look that showed it (`answerOf`), for another one of three proofs (`Attempt`). Else it is
// `unsure`, with the first thing that differs. A scene to which nothing in the plan leads any more needs no way.
import {
  type Deed,
  deedsOf,
  type Earlier,
  exactSite,
  isProven,
  isSameFault,
  isStop,
  isWatched,
  LONG_MS,
  NOT_THERE,
  type Past,
  proofOf,
  type Witness,
} from "./earlier.js";
import type { Script } from "./engine.js";
import { metIn } from "./faults.js";
import type { Reach } from "./reach.js";
import type { Sight } from "./save-watch.js";
import { toldStep } from "./ways.js";
import type { Fell, Played, World } from "./world.js";

export interface Verdict {
  readonly state: "gone" | "unsure";
  readonly why: string;
}

/** A play that did all of the way, where it waits or has ended. */
interface Done {
  readonly found: Earlier;
  readonly world: World;
  readonly reach: Reach;
}
/** Shows that a find is gone, in words, or gives `null`. */
type Proof = (done: Done) => string | null;

const WHOLE = "the whole way was played, with nothing guessed";
const NOWHERE = "its line is no longer in the script, and no new line can be it";
const THERE = "the scene is there now, or nothing leads to it any more";
const PAST = "the way was played to its end, and by the plan no run comes to its line from there";

const waits = ({ stop }: World): boolean => stop.kind === "ask" || stop.kind === "pause";
/** Whether a find names the very statement that failed: where a loop without end begins is a guess. */
const isPlaced = ({ kind }: Earlier): boolean => isStop(kind) || kind === "stuck";

/** Whether `world` can still hold a session of days, by all the time that passed: how much of it GOD paused is not known. */
const canBeLong = (world: World): boolean => world.sceneMs > LONG_MS;

/** The session came to its own end. */
const ended: Proof = ({ found, world }) =>
  world.stop.kind === "ended" && !(found.kind === "long" && canBeLong(world)) ? WHOLE : null;

/** Whatever the player does next, play cannot come to the find any more. */
const passed: Proof = ({ found, world, reach }) => {
  if (!isPlaced(found) || !waits(world) || !reach.isPast(world)) return null;
  return reach.isNowhere ? NOWHERE : PAST;
};

/** A session that took days stands where it stood then, and has not. */
const sooner: Proof = ({ found, world }) =>
  found.kind === "long" && waits(world) && !canBeLong(world) && isAt(world, found)
    ? "play is at the question where that session ended, and too soon"
    : null;

const PROOFS: readonly Proof[] = [ended, passed, sooner];

/** Whether play stands where `then` did, after the same calls. */
const isAt = ({ site }: World, then: Parameters<typeof exactSite>[0]): boolean =>
  exactSite(then) !== null && exactSite(then) === exactSite(site);

/** Why the report of `found` proves nothing of it, or `null` where it does. */
export function unproven(found: Earlier): string | null {
  const { changed, kind, look, replayed, steps } = found;
  const way = deedsOf(steps);
  if (changed !== undefined) return "it takes a value from outside that GOD had put in";
  if (!replayed) return "the report's own replay of its way did not lead to it";
  if (way.some(({ text }) => text === null))
    return "the report does not say exactly what its way did";
  const shown = look === undefined ? [] : [{ isSited: exactSite(look) !== null, ...look }];
  const unknown = [...way, ...shown].find(({ isSited }) => !isSited);
  if (unknown !== undefined)
    return `which call led to a part of its way is not known, at ${unknown.line ?? "a return"}`;
  if (isWatched(kind) ? proofOf(found) === null : !isProven(found))
    return `the report is of before ${isWatched(kind) ? "it told which look showed it" : "a way was told exactly"}`;
  return null;
}

/**
 * The answer to `found`, a watch's find, from a play that did its way again as far as it went. `now` is what play did,
 * `saw` what the watch saw at the very look that showed it, `undefined` where play did not come there, and `isMet`
 * whether the same was wrong anywhere on the way.
 */
export function answerOf(
  found: Earlier,
  now: readonly Witness[],
  saw: Sight | undefined,
  isMet: boolean,
): Pick<Past, "state" | "why"> {
  const why = unproven(found);
  if (why !== null) return unsure(why);
  const [then, done] = [deedsOf(found.steps), deedsOf(now)];
  const at = then.findIndex(({ text }, each) => text !== done[each]?.text);
  if (at >= 0) return unsure(apart(then[at]!, done[at]));
  if (done.length > then.length) return unsure(unknown(done[then.length]!));
  if (saw === undefined) return unsure(`its way no longer comes to ${found.line} as it did`);
  if (saw.wrong.includes(found.part!)) return { state: "same", why: WHOLE };
  if (saw.wrong.length > 0) return unsure(`something else is wrong now at ${found.line}`);
  if (!saw.isWhole) return unsure(`nobody knows now of all that is at ${found.line} what is right`);
  return isMet
    ? unsure(`it is right there now, but the same is wrong elsewhere on its way`)
    : { state: "gone", why: WHOLE };
}

/** One play of the way of an earlier find of no watch, which `saw` follows from its start on, step by step. */
export class Attempt {
  readonly #found: Earlier;
  readonly #reach: Reach;
  readonly #way: readonly Deed[];
  /** The last answer with its draws, which can be given more often where play comes back to its question. */
  readonly #last: readonly Deed[];
  /** How many of the way's deeds play did, and how many after them of the last ones again. */
  #met = 0;
  #again = 0;
  #hasLeftOut = false;
  #seen: Played | null = null;
  #verdict: Verdict | null = null;

  constructor(found: Earlier, reach: Reach, script: Script) {
    this.#found = found;
    this.#reach = reach;
    this.#way = deedsOf(found.steps);
    const { wording } = script;
    const last = this.#way.filter(
      (each) => each.step === found.steps.length - 1 && !isLost(each, wording),
    );
    this.#last = last[0]?.isDraw === false && last[0].line !== undefined ? last : [];
    const why = unproven(found);
    if (why !== null) this.#fail(why);
  }

  /** Whether play did all that the way did, with nothing left out, and so far nothing else. */
  get isExact(): boolean {
    const isWhole = this.#met === this.#way.length && !this.#hasLeftOut;
    return this.#verdict?.state !== "unsure" && isWhole && this.#again === 0;
  }

  get isGone(): boolean {
    return this.#verdict?.state === "gone";
  }

  /** What is known of the find where play stops at `world`. */
  verdict(world: World): Verdict {
    // No way needs to show it: its name says which scene it is.
    if (this.#found.code === NOT_THERE && this.#reach.isNowhere)
      return { state: "gone", why: THERE };
    if (this.#verdict !== null) return this.#verdict;
    const { script, stop, site } = world;
    const then = this.#way.slice(this.#met).find((each) => !isLost(each, script.wording));
    if (then !== undefined) return unsure(apart(then, undefined));
    if (this.#found.kind === "long" && canBeLong(world))
      return unsure("with the player's pauses that session still took more than a day");
    if (!waits(world)) return unsure(`it now ends in ${stop.kind}, at ${site.line}`);
    return unsure(
      this.#again > 0
        ? `its last answer is asked for again and again, at ${site.line}`
        : `a question it does not know, at ${site.line}`,
    );
  }

  /** Takes in what `world` did last; `true` where the find shows. */
  saw(world: World): boolean {
    const isNew = world.way !== this.#seen;
    this.#seen = world.way;
    if (isNew) this.#follow(world);
    if (this.#shows(world)) return true;
    if (isNew) this.#prove(world);
    return false;
  }

  /** Whether `world` stands at the find. */
  #shows(world: World): boolean {
    if (this.#found.kind === "long") return world.leastScriptMs > LONG_MS;
    const met = metIn(world);
    return met !== null && isSameFault(this.#found, met);
  }

  /** Lays the deeds of the last step beside those of the way that come next. */
  #follow({ script, way }: World): void {
    const { draws } = way;
    const deeds = deedsOf([toldStep(script, way)]);
    const drew = deeds.length - draws.length;
    for (const [at, now] of deeds.entries()) {
      if (this.#verdict?.state === "unsure") return;
      if (!this.#isNext(now, script)) this.#stray(now, draws[at - drew]);
    }
  }

  #isNext(now: Deed, { wording }: Script): boolean {
    for (; this.#met < this.#way.length; this.#met += 1) {
      const then = this.#way[this.#met]!;
      if (then.text === now.text) {
        this.#met += 1;
        return true;
      }
      if (!isLost(then, wording)) {
        this.#fail(apart(then, now));
        return true;
      }
      this.#hasLeftOut = true;
    }
    if (this.#last[this.#again % this.#last.length]?.text !== now.text) return false;
    this.#again += 1;
    return true;
  }

  get #isRoundOver(): boolean {
    return this.#last.length === 0 || this.#again % this.#last.length === 0;
  }

  /** `now` is the first thing that the way does not know: only a draw past the find changes nothing. */
  #stray(now: Deed, fell: Fell | undefined): void {
    const isPast =
      fell !== undefined &&
      this.#isRoundOver &&
      isPlaced(this.#found) &&
      this.#reach.isPastDraw(fell);
    if (isPast) this.#verdict = { state: "gone", why: this.#reach.isNowhere ? NOWHERE : PAST };
    else this.#fail(unknown(now));
  }

  #prove(world: World): void {
    if (this.#verdict !== null || !this.#isRoundOver) return;
    const left = this.#way.slice(this.#met);
    if (!left.every((each) => isLost(each, world.script.wording))) return;
    const done = { found: this.#found, world, reach: this.#reach };
    for (const proof of PROOFS) {
      const why = proof(done);
      if (why !== null) this.#verdict ??= { state: "gone", why };
    }
  }

  #fail(why: string): void {
    this.#verdict ??= unsure(why);
  }
}

const unsure = (why: string): Verdict => ({ state: "unsure", why });

/** Only what the script no longer has can be left out: it cannot be answered or drawn. */
const isLost = ({ isBound, line }: Deed, wording: Script["wording"]): boolean =>
  isBound && !wording.has(line ?? "");

const unknown = ({ isDraw, line }: Deed): string =>
  line === undefined
    ? "a return it does not know"
    : `a ${isDraw ? "draw" : "question"} it does not know, at ${line}`;

/** How what play did `now`, if anything, is not what the way did `then`. */
function apart(then: Deed, now: Deed | undefined): string {
  if (now?.line === then.line && now?.isDraw === then.isDraw)
    return `${then.isDraw ? "a draw" : "an answer"} of its way is another one now, at ${then.line ?? "a return"}`;
  if (then.isDraw) return `a draw of its way is not made, at ${then.line}`;
  if (now !== undefined && now.line !== undefined) return unknown(now);
  return `it no longer comes by ${then.line ?? "a return of its way"}`;
}
