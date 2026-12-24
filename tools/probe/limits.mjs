// `probe.mjs --route --limits`: what a creator gets of each case over its work limits (`typeAnalysisWorkLimit`), in each
// held mode, as intervals of limits with equal answers. An answer is the plan and the diagnostics; every refusal at a
// limit (`TSC012` alone, no plan) counts as one answer, wherever it stands. Per case, a paragraph per group of modes
// that agree: the units its largest analysis charges with the default limit, then a line per interval,
// `FROM to TO: ANSWER`, one that is neither a refusal at the limit nor the default limit's answer marked `ANOTHER ANSWER`.
//
// It compiles at about `SAMPLES` limits up to a tenth past those units, and halves between two samples that differ, so a
// border is exact and an answer that holds for fewer limits than a step can be missed: a step is 1 up to `SAMPLES`
// units, else the units over `SAMPLES`. A case that charges nothing, as one with a syntax error, is compiled at limit 1
// alone.
import { join } from "node:path";

import { compileOptionsFor } from "./cases.mjs";
import { builtModule as load } from "./tree.mjs";

const SAMPLES = 250;

/**
 * The intervals of equal `answerAt(limit)` over 1 to `top`, `[{ from, to, answer }]`, sampled as the header says;
 * `answerAt` is asked once a limit and its answers compared with `===`.
 */
export function intervalsOf(answerAt, top, samples = SAMPLES) {
  const known = new Map();
  const at = (limit) => {
    if (!known.has(limit)) known.set(limit, answerAt(limit));
    return known.get(limit);
  };
  // (a range of one limit has no pair to compare)
  at(1);
  const step = Math.max(1, Math.ceil(top / samples));
  const between = (low, high) => {
    if (at(low) === at(high) || high - low <= 1) return;
    const middle = (low + high) >> 1;
    between(low, middle);
    between(middle, high);
  };
  for (let low = 1; low < top; low += step) between(low, Math.min(top, low + step));
  const intervals = [];
  for (const limit of [...known.keys()].sort((a, b) => a - b)) {
    const last = intervals.at(-1);
    if (last?.answer === at(limit)) last.to = limit;
    else intervals.push({ from: limit, to: limit, answer: at(limit) });
  }
  return intervals;
}

/** Prints the header's lines for each of `cases`, compiled with `dist`'s build and `globals` as `--route` does. */
export async function probeLimits({ dist, cases, globals, print }) {
  const helpers = join(dist, "..", "tests", "helpers");
  const { compileProjectWithBackend } = await load(dist, "compiler.js");
  const { WorkLedger } = await load(dist, "type-inference/core/budget.js");
  const { HELD_MODES } = await load(helpers, "type-core-held-host.js");
  const { planCheckList } = await load(helpers, "plan-checks.js");

  for (const each of cases) {
    const options = compileOptionsFor(each, each.inputs ?? [{}], globals);
    /** The answer's text, by which two answers are the same, and the words it is printed with. */
    const words = new Map();
    const answered = (mode, limit) => {
      let text;
      let said;
      try {
        const { plan, diagnostics } = mode.run(() =>
          compileProjectWithBackend(
            each.files,
            limit === undefined ? options : { ...options, typeAnalysisWorkLimit: limit },
          ),
        );
        if (plan === null && diagnostics.length === 1 && diagnostics[0].code === "TSC012")
          text = said = "TSC012";
        else {
          text = JSON.stringify([plan, diagnostics]);
          const codes = diagnostics.map(
            (d) => `${d.severity} ${d.code} at ${d.path}:${(d.span?.start.line ?? 0) + 1}`,
          );
          said = [
            plan === null ? "no plan" : `plan with ${planCheckList(plan).length} checks`,
            ...(codes.length === 0 ? ["no diagnostics"] : codes),
          ].join(", ");
        }
      } catch (error) {
        text = said = `threw ${error?.name}: ${error?.message}`;
      }
      words.set(text, said);
      return text;
    };
    const byLines = new Map();
    for (const mode of HELD_MODES) {
      const { units, answer: whole } = largestCharge(WorkLedger, () => answered(mode, undefined));
      const top = Math.ceil(units * 1.1) + 1;
      const lines = intervalsOf((limit) => answered(mode, limit), top).map(
        ({ from, to, answer }) =>
          `  ${from} to ${to}: ${answer === whole || answer === "TSC012" ? "" : "ANOTHER ANSWER: "}${words.get(answer)}`,
      );
      const text = [`${units} units`, ...lines].join("\n");
      byLines.set(text, [...(byLines.get(text) ?? []), mode.name]);
    }
    for (const [text, modes] of byLines) print(`${each.name} [${modes.join("; ")}]: ${text}`);
  }
}

/** `run`'s answer, and the units the ledger that charged the most of those it used holds after it. */
function largestCharge(WorkLedger, run) {
  const { charge } = WorkLedger.prototype;
  const ledgers = new Set();
  WorkLedger.prototype.charge = function (...given) {
    ledgers.add(this);
    return charge.apply(this, given);
  };
  try {
    const answer = run();
    return { answer, units: [...ledgers].reduce((most, work) => Math.max(most, work.total), 0) };
  } finally {
    WorkLedger.prototype.charge = charge;
  }
}
