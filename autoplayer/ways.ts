// A way that play took, as a report keeps it: each step with what it did and the text of the line where it did it.
import { instructionOfPlace } from "../src/plan/instruction-places.js";
import { type Act, type Drawn, drawnOf } from "./acts.js";
import type { Witness } from "./earlier.js";
import { placeIn, type Script, siteOf } from "./engine.js";
import { inputOf, type Played } from "./world.js";

export function stepsOf(way: Played): Played[] {
  const steps: Played[] = [];
  for (let at: Played | null = way; at !== null; at = at.from) steps.push(at);
  return steps.reverse();
}

/** `step` as a report keeps it; `isWhole`: with the prints of the calls, as for what a watch found. */
export function toldStep(script: Script, step: Played, isWhole = false): Witness {
  const { edits, answers } = step;
  const act = isWhole ? step.act : withoutPrints(step.act);
  const input = inputOf(step);
  const draws = step.draws.map((each): Drawn =>
    drawnOf(each, siteOf(script, each.site, each.chain, isWhole)),
  );
  if (act.act === "start") return { input, act, draws };
  const done = { act, ...(edits && { edits }), ...(answers && { answers }) };
  const place = placeIn(script, instructionOfPlace(Math.max(0, step.place)));
  return { input, ...done, draws, ...siteOf(script, place, step.chain, isWhole) };
}

const withoutPrints = (act: Act): Act =>
  // EVIDENCE: an act is JSON data, as a report keeps it, and a `print` is optional.
  JSON.parse(JSON.stringify(act, (key, value) => (key === "print" ? undefined : value))) as Act;

/** `way` as a report keeps it, `isWhole` as in `toldStep`. A start without a draw says nothing. */
export const told = (script: Script, way: Played, isWhole = false): Witness[] =>
  stepsOf(way)
    .map((step) => toldStep(script, step, isWhole))
    .filter(({ input, draws }) => input.do !== "start" || draws.length > 0);
