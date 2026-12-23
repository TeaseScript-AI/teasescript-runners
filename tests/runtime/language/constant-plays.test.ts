import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  loadPlay,
  type PlayOperation,
  type PlayTrace,
  playTrace,
} from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Constants (V30 §12) on generated code, each play also restored from its save at every stop.

const FRESH = { seed: 0x1234_5678, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

/**
 * `source` compiled once: what it then says for a value of `outside` and the failure it ends with, the same plain and
 * restored at each stop.
 */
async function playing(
  source: string,
  warnings: readonly string[] = [],
): Promise<(outside: boolean) => string[]> {
  const plan = compileValidPlan(source, { globals: ["outside"] }, warnings);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const operations: PlayOperation[] = [
    { kind: "run" },
    { kind: "observeTime", nowMs: 1000, reports: [] },
    { kind: "run" },
  ];
  const told = (trace: PlayTrace): string[] => [
    ...eventsOf(trace).flatMap((event) => (event.kind === "say" ? [String(event.text)] : [])),
    ...(trace.failure === null ? [] : [`${trace.failure.code} ${trace.failure.message}`]),
  ];
  return (outside) => {
    const input = { build, fresh: { ...FRESH, globals: { outside } }, operations };
    const plain = told(playTrace(input));
    assert.deepEqual(told(playTrace({ ...input, continued: { restoreAtStops: true } })), plain);
    return plain;
  };
}

test("a constant keeps its value while each copy of it changes, and its declaration sets it anew", async () => {
  const play = await playing(`global const limit = 2
const settings = { rounds: 3, tags: ["a"] }
function change(value) {
    value.rounds = 5
    return value
}
let own = settings
own.rounds = 4
own.tags[0] = "b"
let given = change(settings)
for row in [[1], [2]] {
    const first = row
    let copy = first
    copy[0] += limit
    say "\${first[0]} \${copy[0]}", instant
}
wait 1 s
say "\${settings.rounds} \${settings.tags[0]} \${own.rounds} \${own.tags[0]} \${given.rounds}", instant
exit`);
  assert.deepEqual(play(false), ["1 3", "2 4", "3 a 4 b 5"]);
});

test("a write that may reach a timer or data runs its right side, then changes the timer or stops", async () => {
  const source = `function later {
    wait 1 s
    say "right", instant
    return 2 s
}
function hurry(x) {
    const own = x
    own.remaining = later()
    say "changed", instant
}
let t = timer async hidden 30 s
if outside {
    hurry(t)
} else {
    hurry({ remaining: 5 s })
}
exit`;
  const play = await playing(source, ["TSV004", "TSV043", "TSV043"]);
  assert.deepEqual(play(true), ["right", "changed"]);
  assert.deepEqual(play(false), [
    "right",
    "TSV004 Cannot change 'own.remaining' because 'own' was declared with 'const' on line 7. Copy it into a 'let' variable to make changes.",
  ]);
});

test("a method and a join that may reach a handle or data stop at the data", async () => {
  for (const [change, data, warnings] of [
    ["own.remove()", "[1, 2]", ["TSV004", "TSV020", "TSV043"]],
    ['own.text += "!"', '{ text: "b" }', ["TSV004", "TSV043"]],
  ] as const) {
    const source = `function change(x) {
    const own = x
    ${change}
    say "changed", instant
}
let m = say("line", instant)
if outside { change(m) } else { change(${data}) }
exit`;
    const play = await playing(source, warnings);
    assert.deepEqual(play(true), ["line", "changed"], change);
    assert.match(play(false).at(-1)!, /^TSV004 /u, change);
  }
  // (a list joined in place would change the constant before a store could stop it)
  const joined = `function change(x) {
    const own = x
    own.tags += ["b"]
}
let t = timer async hidden 30 s
if outside { change(t) } else { change({ tags: ["a"] }) }
exit`;
  const play = await playing(joined, ["TSV004", "TSV043", "TSV043", "TSV043"]);
  assert.match(play(false)[0]!, /^TSV004 /u);
});

test("a method changes a speaker in a constant's list and stops at data there", async () => {
  const play = await playing(
    `speaker vera { names: ["a"] }
function change(x) {
    const own = [x]
    own[0].names.clear()
    say "\${vera.names.length}", instant
}
change(vera)
change({ names: ["a"] })
exit`,
    ["TSV004", "TSV043", "TSV043", "TSV043", "TSV042", "TSV043"],
  );
  const [length, stop] = play(false);
  assert.equal(length, "0");
  assert.match(stop!, /^TSV004 /u);
});
