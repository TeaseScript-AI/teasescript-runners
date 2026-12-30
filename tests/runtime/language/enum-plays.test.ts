import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay, type PlayOperation, playTrace } from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The data of an enum and the object made from it (V30 §15, #9514) on generated code, also restored at every stop.

test("an object made from an enum changes by itself, wherever it is made", async () => {
  const plan = compileValidPlan(`enum Exercise {
  squats { text: "Squats", level: 1, best: { count: 3 }, steps: ["down", "up"], pause: 1 s }
  plank { text: "Plank", level: 1 }
  rest
}
global mine = Exercise.toObject()
global speaker vera { own: Exercise.toObject() }
function raised(own = Exercise.toObject()): integer {
  own.squats.level += 1
  return own.squats.level
}
mine.squats.level += Exercise.squats.best.count
mine.plank.level = 2.5
vera.own.squats.level += 1
wait Exercise.squats.pause
let rows = [Exercise.toObject(), Exercise.toObject()]
rows[0].squats.steps.add("hold")
for step in Exercise.squats.steps { say step, instant }
say "\${mine.squats.level} \${mine.plank.level} \${vera.own.squats.level} \${raised()} \${raised()}", instant
say "\${rows[0].squats.steps.length} \${rows[1].squats.steps.length} \${Exercise.squats.level}", instant
exit`);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const operations: PlayOperation[] = [
    { kind: "run" },
    { kind: "observeTime", nowMs: 1000, reports: [] },
    { kind: "run" },
  ];
  const fresh = { seed: 1, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0, globals: {} };
  for (const continued of [{}, { continued: { restoreAtStops: true } }]) {
    const trace = playTrace({ build, fresh, operations, ...continued });
    assert.deepEqual(
      eventsOf(trace).flatMap((event) => (event.kind === "say" ? [String(event.text)] : [])),
      ["down", "up", "4 2.5 2 2 2", "3 2 1"],
    );
  }
});
