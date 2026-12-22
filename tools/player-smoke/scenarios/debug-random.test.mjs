import assert from "node:assert/strict";
import { test } from "node:test";
import { refusedJumpFault } from "./debug-random.mjs";

test("a +1 min jump whose last time step was refused stops the scenario, naming #6573 (#5803)", () => {
  const steps = (last) => [
    { op: "stepTime", reply: "ok" },
    { op: "stepTime", reply: last },
  ];
  assert.match(
    refusedJumpFault(steps("failed"), ["⏩ 28 s skipped"]),
    /last time step refused \(#6573\)/u,
  );
  assert.equal(refusedJumpFault(steps("ok"), ["⏩ 59 s skipped"]), null);
});
