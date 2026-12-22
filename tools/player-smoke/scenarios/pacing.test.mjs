import assert from "node:assert/strict";
import { test } from "node:test";
import { MissedReplay, untilJudged } from "./pacing.mjs";

/** A case whose plays answer `answers` in turn: "miss" throws `MissedReplay`, "fail" a failure, "judged" returns. */
function playsOf(answers) {
  const played = [];
  const cell = async () => {
    const answer = answers[played.length];
    played.push(answer);
    if (answer === "miss") throw new MissedReplay(`miss ${played.length}`);
    if (answer === "fail") throw new Error("a wrong state");
  };
  return { cell, played };
}

test("a case plays again after each miss until one play judges", async (t) => {
  t.mock.method(console, "error", () => {});
  const { cell, played } = playsOf(["miss", "miss", "judged", "judged"]);
  await untilJudged(cell, 5);
  assert.deepEqual(played, ["miss", "miss", "judged"]);
});

test("a case that misses every play fails as not judged, naming each miss, and plays no more than its bound", async (t) => {
  t.mock.method(console, "error", () => {});
  const { cell, played } = playsOf(["miss", "miss", "miss", "judged"]);
  await assert.rejects(untilJudged(cell, 3), {
    message:
      "Not judged: none of 3 plays could observe the late click. play 1: miss 1; play 2: miss 2; play 3: miss 3",
  });
  assert.equal(played.length, 3);
});

test("a wrong state after a miss fails at once, not as a miss", async (t) => {
  t.mock.method(console, "error", () => {});
  const { cell, played } = playsOf(["miss", "fail", "judged"]);
  await assert.rejects(untilJudged(cell, 5), { message: "a wrong state" });
  assert.equal(played.length, 2);
});
