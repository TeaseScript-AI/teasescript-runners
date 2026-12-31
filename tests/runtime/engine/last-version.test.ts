import assert from "node:assert/strict";
import test from "node:test";

import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { freshPlay } from "../../helpers/runtime/emitted-play.js";
import { saidTexts } from "../../helpers/type-core/emitted-build.js";

// What `lastVersion` reads and how it compares in a play (V30 §41, ADR 0043 decisions 2 and 3).

const SAVED = [{ key: "visits", value: 3 }];

async function said(body: string, options: FreshRuntimeOptions): Promise<readonly string[]> {
  const { session } = await freshPlay(`---\nversion: 10.0.0\n---\n${body}\nexit\n`, options);
  return saidTexts(session.run().events);
}

test("lastVersion compares as a version, part by part, with every operator, on either side and in a switch", async () => {
  const OPERATORS = ["<", "<=", "==", "!=", ">=", ">"];
  // The operators that hold for `left operator right`, by the order of the two versions (V30 §41).
  const HOLD = { before: "< <= !=", same: "<= == >=", after: "!= >= >" };
  const TURNED = { before: "after", same: "same", after: "before" } as const;
  for (const [lastVersion, compared, order] of [
    ["9.0.0", "10.0.0", "before"],
    ["2.0.0", "2.0.0.1", "before"],
    ["2", "2.0.0", "same"],
    ["1.10", "1.9", "after"],
  ] as const) {
    const tests = (left: string, right: string) =>
      OPERATORS.map((sign) => `if ${left} ${sign} ${right} { say "${sign}", instant }`).join("\n");
    const options = { lastVersion, scriptStorage: SAVED };
    assert.deepEqual(
      await said(tests("lastVersion", `"${compared}"`), options),
      HOLD[order].split(" "),
    );
    assert.deepEqual(
      await said(tests(`"${compared}"`, "lastVersion"), options),
      HOLD[TURNED[order]].split(" "),
    );
    assert.deepEqual(
      await said(
        `switch lastVersion {\n  case "0", "${compared}" { say "case", instant }\n  default { say "none", instant }\n}`,
        options,
      ),
      [order === "same" ? "case" : "none"],
    );
  }
});

test("lastVersion is the host's record, else the Tease's own for a new player and 0 beside saved values", async () => {
  const show = "say lastVersion, instant";
  assert.deepEqual(await said(show, { lastVersion: "1.0", scriptStorage: SAVED }), ["1.0"]);
  assert.deepEqual(await said(show, {}), ["10.0.0"]);
  assert.deepEqual(await said(show, { scriptStorage: SAVED }), ["0"]);
  await assert.rejects(said(show, { lastVersion: "new" }), {
    name: "TypeError",
    message: "lastVersion must be a version: whole numbers with a dot between them, such as 2.0.0.",
  });
});

test("lastVersion keeps the value of the start after a save and when the session goes on from its own", async () => {
  const { session, restore } = await freshPlay(
    '---\nversion: 2.0.0\n---\nsave 1 as "visits"\nwait 1 s\nsay "${lastVersion}", instant\nexit\n',
  );
  session.run();
  const restored = restore(session.exportSave());
  const { events } = restored.observeTime(1000, []);
  assert.deepEqual(saidTexts([...events, ...restored.run().events]), ["2.0.0"]);
});
