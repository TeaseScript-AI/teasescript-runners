/** A call: what it brings, the body that it has gone through before its caller goes on, and what the caller has of it. */
import { ComingBack } from "./coming-back.js";
import type { Deciding } from "./deciding.js";
import type { Walking } from "./frames.js";
import type { Call } from "./graph.js";
import type { Here } from "./here.js";
import { HELD } from "./moments.js";
import type { Placing } from "./placing.js";
import { Called } from "./starts.js";
import type { Steps } from "./steps.js";

export class Calling {
  readonly #here: Here;
  readonly #steps: Steps;
  readonly #deciding: Deciding;
  readonly #placing: Placing;

  constructor(here: Here, steps: Steps, deciding: Deciding, placing: Placing) {
    this.#here = here;
    this.#steps = steps;
    this.#deciding = deciding;
    this.#placing = placing;
  }

  *call(step: Call): Walking {
    const here = this.#here;
    if (!this.#steps.comesTo(step)) return;
    // (a way that waits counts nothing: what the call would do is not asked)
    if (here.now.runs === HELD) {
      here.givesNothing(step);
      return;
    }
    const { pass, facts, sums, choices } = here;
    const { levels } = pass.tools;
    const brought = step.callee.parameters.map(({ index }) => {
      const arg = step.args[index];
      return arg === undefined
        ? null
        : facts.cut(here.given(arg).fact, levels.ofArgument(step, arg));
    });
    here.notes.brings(step, brought, here.isAside, facts);
    const target = pass.kindAt(step, brought, here);
    if (target === null) {
      // (a circle gives its calls their kinds once it has come to rest without them)
      this.#waits(step);
      return;
    }
    here.notes.runsKind(step, target);
    const args = this.#placing.arguments(step, target);
    if (args === null) return;
    here.charge(args.length + 1);
    const left = yield* pass.leftOf(target, new Called(here, args), here);
    if (left === "not yet") {
      this.#waits(step);
      return;
    }
    // (what stands behind a call that never comes back counts as code that may run: ADR 0021 rule 1.11)
    if (left === null) {
      if (here.stops()) this.#givesAsWritten(step);
      return;
    }
    const source = choices.given(step);
    const result = new ComingBack(here, step, target, left).follow();
    if (facts.arrives(result.fact)) here.give(step, this.#deciding.split(result, source), source);
    // (while a result is held back a line that takes it goes on no further, and one that does not does)
    else if (pass.isEvidence) here.give(step, sums.none);
    else here.givesNothing(step);
  }
  #waits(step: Call): void {
    this.#here.waits();
    if (this.#here.goesOn) this.#here.givesNothing(step);
  }
  /** Behind a call that never comes back stands what is written for its result, if anything is. */
  #givesAsWritten(step: Call): void {
    const { pass, sums } = this.#here;
    const { writtenResult } = step.callee;
    if (writtenResult === null) this.#here.givesNothing(step);
    else this.#here.give(step, sums.one(pass.types.ofWrittenType(writtenResult)));
  }
}
