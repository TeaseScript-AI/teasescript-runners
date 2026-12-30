// Whether an earlier find is gone. This is the only place that says so. One attempt lays what play did beside what the way
// of the find did, answer by answer and draw by draw. Only where they are the same can one of four proofs show that the
// find is gone; else it is `unsure`, with the first thing that differs.
import {
  type Deed,
  deedsOf,
  type Earlier,
  exactSite,
  isFailure,
  isProven,
  isSameFault,
  LONG_MS,
} from "./earlier.js";
import type { Script } from "./engine.js";
import { metAt, metIn } from "./faults.js";
import type { Reach } from "./reach.js";
import { lookPrint, type SaveWatch } from "./save-watch.js";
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
  /** Whether it left out what the script no longer asks or draws. */
  readonly hasLeftOut: boolean;
  readonly watch: SaveWatch | null;
}
/** Shows that a find is gone, in words, or gives `null`. */
type Proof = (done: Done) => string | null;

const WHOLE = "the whole way was played, with nothing guessed";
const NOWHERE = "its line is no longer in the script, and no new line can be it";
const PAST = "the way was played to its end, and by the plan no run comes to its line from there";

const waits = ({ stop }: World): boolean => stop.kind === "ask" || stop.kind === "pause";
/** Whether a find names the very statement that failed: where a loop without end begins is a guess. */
const isPlaced = ({ kind }: Earlier): boolean => isFailure(kind) || kind === "stuck";

/** Whether `world` can still hold a session of days, by all the time that passed: how much of it GOD paused is not known. */
const canBeLong = (world: World): boolean => world.sceneMs > LONG_MS;

/** The session came to its own end. */
const ended: Proof = ({ found, world }) =>
  found.kind !== "save" &&
  world.stop.kind === "ended" &&
  !(found.kind === "long" && canBeLong(world))
    ? WHOLE
    : null;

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

/** The watch looked at the save of that very wait, and nothing was lost. */
const looked: Proof = ({ found, watch, hasLeftOut }) =>
  found.kind === "save" &&
  !hasLeftOut &&
  found.look !== undefined &&
  watch?.looked.has(lookPrint(found.look)) === true
    ? WHOLE
    : null;

const PROOFS: readonly Proof[] = [ended, passed, sooner, looked];

/** Whether play stands where `then` did, after the same calls. */
const isAt = ({ site }: World, then: Parameters<typeof exactSite>[0]): boolean =>
  exactSite(then) !== null && exactSite(then) === exactSite(site);

/** One play of the way of an earlier find, which `saw` follows from its start on, step by step. */
export class Attempt {
  readonly #found: Earlier;
  readonly #reach: Reach;
  readonly #watch: SaveWatch | null;
  readonly #way: readonly Deed[];
  /** The last answer with its draws, which can be given more often where play comes back to its question. */
  readonly #last: readonly Deed[];
  /** How many of the way's deeds play did, and how many after them of the last ones again. */
  #met = 0;
  #again = 0;
  #hasLeftOut = false;
  #seen: Played | null = null;
  #verdict: Verdict | null = null;

  constructor(found: Earlier, reach: Reach, script: Script, watch: SaveWatch | null = null) {
    this.#found = found;
    this.#reach = reach;
    this.#watch = watch;
    this.#way = deedsOf(found.steps);
    const { wording } = script;
    const last = this.#way.filter(
      (each) => each.step === found.steps.length - 1 && !isLost(each, wording),
    );
    this.#last = last[0]?.isDraw === false && last[0].line !== undefined ? last : [];
    const { look } = found;
    const looked = look === undefined ? [] : [{ isSited: exactSite(look) !== null, ...look }];
    const unknown = [...this.#way, ...looked].find(({ isSited }) => !isSited);
    if (!found.replayed) this.#fail("the report's own replay of its way did not lead to it");
    else if (this.#way.some(({ text }) => text === null))
      this.#fail("the report does not say exactly what its way did");
    else if (unknown !== undefined)
      this.#fail(
        `which call led to a part of its way is not known, at ${unknown.line ?? "a return"}`,
      );
    else if (!isProven(found)) this.#fail("the report is of before a way was told exactly");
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
    if (this.#verdict !== null) return this.#verdict;
    const { script, stop, site } = world;
    if (this.#found.kind === "save")
      return unsure(`its way no longer comes to ${this.#found.line}`);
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
    const { script } = world;
    if (this.#found.kind === "long") return world.leastScriptMs > LONG_MS;
    const met = [metIn(world), ...world.faults.map((each) => metAt(script, each))];
    return met.some((each) => each !== null && isSameFault(this.#found, each));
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
    const done = {
      found: this.#found,
      world,
      reach: this.#reach,
      hasLeftOut: this.#hasLeftOut || left.length > 0,
      watch: this.#watch,
    };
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
