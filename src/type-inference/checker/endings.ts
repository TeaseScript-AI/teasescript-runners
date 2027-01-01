/**
 * Whether a function gives what its written result promises on each way to its end, by the text alone (V30 §17; owner,
 * 2027-01-01): no test is weighed and no value is followed, so the answer is the same however many questions stand in the function.
 * Only a test or a count that is written there as a fixed value counts as what it is.
 */
import { addTo } from "./circles.js";
import type { Body, Return, Script, Step, Turn, Way } from "./graph.js";
import type { Tools } from "./tools.js";

export class Endings {
  readonly #tools: Tools;
  readonly #ends: Reach;
  readonly #returns: Reach;

  constructor(script: Script, tools: Tools) {
    this.#tools = tools;
    this.#ends = new Reach(script, tools, "asWritten");
    this.#returns = new Reach(script, tools, "runs");
  }
  promisesValue({ writtenResult }: Body): boolean {
    const { values, showing } = this.#tools;
    return writtenResult !== null && !values.has(showing.ofPlan(writtenResult), "null");
  }
  /** Whether a function can come to its last line, where it gives `null`, though its written result takes none. */
  missesValue(body: Body): boolean {
    return this.promisesValue(body) && this.#ends.has(body);
  }
  /** Whether a `return` stands in code that can run. Behind a switch name that is off it does not (ADR 0021 rule 1.11). */
  canRun(step: Return): boolean {
    return this.#returns.has(step);
  }
}

/** What the ways of each function come to, where a test goes as it is written there, or as its switch name has it too. */
class Reach {
  readonly #tools: Tools;
  readonly #by: "asWritten" | "runs";
  /** Each `return` that a way comes to, and each function of which one comes to its last line. */
  readonly #reached = new Set<Return | Body>();
  /** The functions of which some way comes back to the call. */
  readonly #comeBack = new Set<Body>();
  /** By each function of which no way is known yet that comes back, those that go no further than a call to it. */
  readonly #waiting = new Map<Body, Body[]>();

  constructor({ bodies }: Script, tools: Tools, by: "asWritten" | "runs") {
    this.#tools = tools;
    this.#by = by;
    const next = new Set(bodies.filter(({ kind }) => kind === "function"));
    for (const own of next) {
      next.delete(own);
      if (this.#goesOn(own.way)) this.#comesTo(own, own);
      if (!this.#comeBack.has(own)) continue;
      for (const caller of this.#waiting.get(own) ?? []) next.add(caller);
      this.#waiting.delete(own);
    }
  }
  has(end: Return | Body): boolean {
    return this.#reached.has(end);
  }

  #comesTo(end: Return | Body, body: Body): void {
    this.#reached.add(end);
    this.#comeBack.add(body);
  }
  /** Whether a way comes to what stands behind this one. What stands behind a turn that no way comes out of is not looked at. */
  #goesOn(way: Way): boolean {
    this.#tools.looks(way.length);
    return way.every((turn) => this.#passes(turn));
  }
  /** (these two call each other as deep as statements nest: `compiler.checker-statement-nesting`) */
  #passes(turn: Turn): boolean {
    switch (turn.kind) {
      case "line":
        return true;
      case "step":
        return this.#passesStep(turn.step);
      case "fork": {
        const runs = turn[this.#by];
        const isPast = runs !== "second" && this.#goesOn(turn.first);
        return (runs !== "first" && this.#goesOn(turn.second)) || isPast;
      }
      case "loop": {
        const runs = turn[this.#by];
        if (!this.#goesOn(turn.head)) return false;
        const comesRound = runs !== "never" && this.#goesOn(turn.body);
        return runs === "surely" ? comesRound : runs !== "endlessly";
      }
    }
  }
  #passesStep(step: Step): boolean {
    if (step.kind === "return") this.#comesTo(step, step.body);
    if (step.kind !== "call") return step.kind !== "return" && step.kind !== "exit";
    const isBack = this.#comeBack.has(step.callee);
    if (!isBack) addTo(this.#waiting, step.callee, step.body);
    return isBack;
  }
}
