import { nextTick } from "vue";
import type { SessionOp } from "../../../../engine-bridge/op-catalogue.js";
import { admitsAnswer, playerAnswer } from "../../../../runtime/answers.js";
import { refusalCode, type RequestOrigin } from "../../../../runtime/player-bridge.js";

/**
 * One run's answers from the player (`answers.ts`): how many the host admitted, and how many it has not answered yet,
 * which a loss may have lost. A view its ledger alone writes: one per run, so a holder compares runs by identity.
 */
export interface RunAnswers {
  readonly admitted: number;
  readonly outstanding: number;
}

/** The shown run's answer ledger (#6368): the one writer of each run's counts. */
export interface AnswerLedger {
  /** The shown run's answers. */
  run(): RunAnswers;
  /** Begins a new shown run (a Start, a Continue, a restore): an earlier run's late reply counts only in its own. */
  begin(): void;
  /**
   * Sends `op` from `origin`, counting it where it is the player's answer: outstanding in the run that sent it until its
   * reply or a refusal settles it; a reply its row admits counts it, and renews the save if that run still shows a tick
   * later, once the reply's publication rendered.
   */
  track<T>(op: SessionOp, origin: RequestOrigin, send: () => Promise<T>): Promise<T>;
}

/** A run's counts, which only this module holds, and its view. */
function newRun() {
  const counts = { admitted: 0, outstanding: 0 };
  const view: RunAnswers = Object.freeze({
    get admitted() {
      return counts.admitted;
    },
    get outstanding() {
      return counts.outstanding;
    },
  });
  return { counts, view };
}

export function createAnswerLedger(renew: () => void): AnswerLedger {
  let shown = newRun();
  return {
    run: () => shown.view,
    begin() {
      shown = newRun();
    },
    async track(op, origin, send) {
      if (!playerAnswer(op, origin)) return send();
      const run = shown;
      run.counts.outstanding += 1;
      let result;
      try {
        result = await send();
      } catch (error) {
        // A loss, or an engine's failure, leaves the answer outstanding.
        if (refusalCode(error) !== null) run.counts.outstanding -= 1;
        throw error;
      }
      run.counts.outstanding -= 1;
      if (!admitsAnswer(op, result)) return result;
      run.counts.admitted += 1;
      void nextTick(() => {
        if (run === shown) renew();
      });
      return result;
    },
  };
}
