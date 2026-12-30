// What to do next to play the way of an earlier find in a script that may have changed since. It only proposes: whether a
// move does the same as then, the world writes down and `Attempt` compares.
import type { RandomDrawView } from "../src/runtime/random/random-control.js";
import type { RandomOutcome } from "../src/runtime/random/random-kinds.js";
import { fitted, Recall } from "./acts.js";
import { isAnswer, type Witness } from "./earlier.js";
import type { Script } from "./engine.js";
import { type Input, photo, type World } from "./world.js";

/** How many steps, or answers that no way knows, may stand between two of a way. */
export const BESIDE = 8;

const START: Witness = { input: { do: "start", key: "start" }, act: { act: "start" }, draws: [] };

export class Moves {
  readonly #wording: Script["wording"];
  readonly #way: readonly Witness[];
  /** Whether what does not fit is taken for something that was changed, not for something new. */
  readonly #isLoose: boolean;
  /** How often the last answer may be given again, where play is back at its question. */
  #rounds: number;
  /** The step that was done last, and from which to which of the way's steps a draw can be now. */
  #at = 0;
  #recall: Recall;
  #stretch: readonly [from: number, to: number];

  constructor({ wording }: Script, steps: readonly Witness[], isLoose: boolean, rounds: number) {
    this.#wording = wording;
    // A report leaves out a start that drew nothing.
    this.#way = steps[0]?.input.do === "start" ? steps : [START, ...steps];
    this.#isLoose = isLoose;
    this.#rounds = rounds;
    this.#recall = new Recall(this.#way);
    this.#stretch = [0, this.#nextAsked(0) - 1];
  }

  get isOver(): boolean {
    return this.#at === this.#way.length - 1;
  }

  /** What `draw` gave then: `null` where it could not be made, `undefined` where the way does not know it. */
  luck(draw: RandomDrawView): RandomOutcome | null | undefined {
    const { line } = this.#wording.site(draw.site);
    const [from, to] = this.#stretch;
    const luck = this.#recall.take(draw, line, this.#stretch);
    // As where the question between them now reads differently.
    return luck === undefined && this.#isLoose
      ? this.#recall.take(draw, line, [from, to + BESIDE])
      : luck;
  }

  /**
   * Has `give` do what comes next where `world` stands, until it takes one; `false` where it takes none, `null` where the
   * last answer was given again as often as it may.
   */
  next(world: World, give: (input: Input) => boolean): boolean | null {
    const { line } = world.site;
    if (this.isOver && this.#isBack(line)) {
      if (this.#rounds === 0) return null;
      this.#rounds -= 1;
      // More rounds can lie between the way's last answer and the find.
      const input = this.#fitted(this.#at, world, line, false);
      this.#recall = new Recall([this.#way.at(-1)!]);
      this.#stretch = [0, 0];
      if (input !== null && give(input)) return true;
    }
    const first = this.#at + 1;
    const end = Math.min(this.#way.length, first + BESIDE);
    for (let next = first; next < end; next += 1) {
      const input = this.#fitted(next, world, line, this.#isLoose);
      if (input === null) continue;
      const was = this.#stretch;
      this.#stretch = [first, this.#nextAsked(next) - 1];
      if (give(input)) {
        this.#at = next;
        return true;
      }
      this.#stretch = was;
    }
    return false;
  }

  #isBack(line: string): boolean {
    const last = this.#way.at(-1)!;
    return (
      last.input.do !== "again" && last.line === line && this.#wording.linesOf(line).length === 1
    );
  }

  /** The step after `at` whose question the script still has. */
  #nextAsked(at: number): number {
    const isGone = ({ input, line }: Witness): boolean =>
      isAnswer(input) && line !== undefined && !this.#wording.has(line);
    let next = at + 1;
    while (next < this.#way.length && isGone(this.#way[next]!)) next += 1;
    return next;
  }

  /**
   * The input of the step `next` as it can be done in `world`, or `null` where it does not belong. With `edited`, a question
   * no step of the way knows is taken for that of the first step still to do, whose text was changed, not for a new one.
   */
  #fitted(next: number, { stop }: World, here: string, edited: boolean): Input | null {
    const { input, line, ...then } = this.#way[next]!;
    const has = (text = ""): boolean => this.#wording.has(text);
    const first = Math.min(this.#at + 1, next);
    const asks = stop.kind === "ask" || stop.kind === "pause";
    if (input.do === "again") {
      // A player can leave at any question, so this only waits while one before it can still come.
      const before = this.#way.slice(first, next).some((step) => has(step.line));
      return asks && before ? null : input;
    }
    if (!asks) return null;
    // What answers no question can be done at any, once its own is gone.
    if (line !== here && line !== undefined && (isAnswer(input) || has(line))) {
      // A line that is in the script no more may be this one, changed, unless a later step knows this one.
      if (has(line) && !(edited && next === first)) return null;
      const ahead = edited ? this.#way : this.#way.slice(next, next + BESIDE);
      if (ahead.some((step) => step.line === here)) return null;
    }
    return fitted(input, then, stop, photo);
  }
}
