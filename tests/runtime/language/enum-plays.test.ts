import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { skipping } from "../../helpers/core-refusals.js";
import { loadPlay, type PlayOperation, playTrace } from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";

const test = skipping(baseTest, import.meta.url);

// The data of an enum and the object made from it (V30 §15, #9514) on generated code, also restored at every stop.

test("an object made from an enum changes by itself, wherever it is made", async () => {
  const plan = compileValidPlan(`global mine = Exercise.toObject()
global speaker vera { own: Exercise.toObject() }
function raised(own = Exercise.toObject()): integer {
  own.squats.level += 1
  return own.squats.level
}
mine.squats.level += Exercise.squats.best.count
vera.own.squats.level += 1
wait Exercise.squats.pause
let rows = [Exercise.toObject(), Exercise.toObject()]
rows[0].squats.steps.add("hold")
for step in Exercise.squats.steps { say step, instant }
say "\${mine.squats.level} \${vera.own.squats.level} \${raised()} \${raised()}", instant
say "\${rows[0].squats.steps.length} \${rows[1].squats.steps.length} \${Exercise.squats.level}", instant
exit
enum Exercise { squats { level: 1, best: { count: 1 + 2 }, steps: ["down", "up"], pause: 1 s } }`);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const operations: PlayOperation[] = [
    { kind: "run" },
    { kind: "observeTime", nowMs: 1000, reports: [] },
    { kind: "run" },
  ];
  const fresh = { seed: 1, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0, globals: {} };
  for (const continued of [{}, { continued: { restoreAtStops: true } }])
    assert.deepEqual(
      eventsOf(playTrace({ build, fresh, operations, ...continued })).flatMap((event) =>
        event.kind === "say" ? [String(event.text)] : [],
      ),
      ["down", "up", "4 2 2 2", "3 2 1"],
    );
});

test("a read takes no more into the plan than it needs, and what could fail beside it", async () => {
  const reading = (beside: string) =>
    compileValidPlan(`enum E { a { level: 1, beside: ${beside} }, b { level: 2 } }
say "\${E.a.level} \${E.b.level}", instant
exit`);
  assert.ok(!JSON.stringify(reading('["never read"]')).includes("never read"));
  const plan = reading("[1, 2][3]");
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 1, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0, globals: {} },
    operations: [{ kind: "run" }],
  });
  assert.equal(trace.failure?.code, "TSR025");
});
