import assert from "node:assert/strict";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { expectedTest, play, playFixture } from "../../helpers/expected-play/expected-play.js";
// A prepared path whose step reads a property of a value the plan cannot type, a list element or an untyped parameter:
// a speaker's property is the speaker's own value, and a handle's is read from the session.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

test("a prepared step through a property of a list's speaker or handle plays as its row, restored at each stop and continued on a fork of it", async () => {
  for (const [name, ending] of [
    ["speaker-in-list-references", "halted"],
    ["handle-property-message", "failed"],
  ] as const) {
    const played = await playFixture(name, {
      fresh: FRESH,
      record: { answers: 5 },
      continued: true,
    });
    assert.equal(played.ending, ending, name);
  }
});

test("a held read through a dict's values is used where it leads after its key's call, also restored at the call's wait", async () => {
  // At `later`'s wait main holds `rows.values[1]` attached, with no copy of `rows`, which now has one entry: the read
  // after the key is the index error (V30 §5), though the plan keeps a root copy for the temporary.
  const source =
    'global rows = dict { a: [10], b: [20] }\nfunction later {\n  rows.remove("b")\n  wait 1 ms\n  return 0\n}\nsay rows.values[1][later()], instant\nexit';
  const plan = compileValidPlan(source);
  const { module, table } = generateJavaScript(plan);
  const played = await play({
    plan,
    source,
    program: { module, table },
    fresh: FRESH,
    continued: true,
  });
  assert.equal(played.ending, "failed");
});
