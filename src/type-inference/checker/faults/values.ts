/**
 * Holds one value against what takes it. Whether its kind is right the text settles; whether a `null` comes, or one side
 * of several, goes by what may stand there, and where that leaves a doubt the following is asked.
 */
import type { Step } from "../graph.js";
import { type Kinds, OPEN } from "../kinds.js";
import type { Line } from "../places/place.js";
import type { Standing } from "../standing/standing.js";
import type { Fault, Found, Weight } from "./fault.js";

export interface Question {
  /** The line that is told, and the value. */
  readonly line: Line;
  readonly of: Step;
  readonly name: string;
  /** The sides that are taken. */
  readonly good: (kinds: Kinds) => Kinds;
  /** Whether it asks for a kind, so that a value that nobody knows leaves a doubt. */
  readonly asksKind: boolean;
  /** Whether the play goes on with what is not taken. */
  readonly playsOn: boolean;
  readonly text: (wrong: Kinds) => string;
}

export class Values {
  constructor(
    private readonly standing: Standing,
    private readonly found: Found,
    private readonly isUncalled: boolean,
  ) {}

  hold(question: Question): void {
    const { line, of, good } = question;
    const value = line.reading.at(of);
    const text = value.kinds.drop("null", ...OPEN);
    if (!text.isEmpty && this.#wrongIn(text, good) === text) {
      this.tell(question, text, "sure");
      return;
    }
    if (!this.standing.isReached(line)) return;
    const stands = this.standing.at(value);
    const known = stands.drop(...OPEN);
    const wrong = this.#wrongIn(known, good).or(this.#worked(known, good));
    if (!wrong.isEmpty) {
      // (that nothing but `null` stands there says nothing of whether the line comes)
      const isSure = wrong === stands && !wrong.drop("null").isEmpty && !wrong.hasNumber;
      this.tell(question, wrong, isSure ? "sure" : "asked");
    } else if (question.asksKind && stands.has("outside"))
      this.tell(question, stands.only("outside"), "unknown");
  }
  /** What surely is of another kind. A number that is worked out may be whole: that is a question of its value. */
  #wrongIn(kinds: Kinds, good: Question["good"]): Kinds {
    const own = this.#worked(kinds, good).isEmpty ? kinds : kinds.drop("calculated");
    return own.without(good(own));
  }
  #worked(kinds: Kinds, good: Question["good"]): Kinds {
    const { table } = kinds;
    const worked = kinds.only("calculated");
    const mayFit = good(worked).isEmpty && !good(table.of("integer")).isEmpty;
    return mayFit ? worked : table.none;
  }
  tell({ line, of, name, playsOn, text }: Question, wrong: Kinds, weight: Weight): void {
    const fault: Fault = {
      step: line.step,
      name,
      of,
      wrong,
      weight: playsOn ? "playsOn" : weight,
      text: text(wrong),
      isUncalled: this.isUncalled,
    };
    // (in what nothing starts yet only what is surely wrong is told)
    if (!this.isUncalled || weight === "sure" || wrong === this.standing.at(line.reading.at(of)))
      this.found.add(fault);
  }
}
