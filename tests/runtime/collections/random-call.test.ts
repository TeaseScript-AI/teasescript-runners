import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";

// `random()` of a list or a set (V30 §16): one draw from the session's generator, written as a call. `.random`, the
// form it replaces (#9486), gives the same.

function failure(source: string, options: PlayOptions): [string | undefined, string | undefined] {
  const result = playValid(source, options);
  return [result.failure?.code, result.failure?.message];
}

function errors(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

const CAST = 'speaker vera { name: "Vera" }\n';
const ROWS = "let rows = [{ n: 0 }, { n: 0 }, { n: 0 }]\n";

/** A program with `~` for the draw, and what it says. */
const DRAWS: readonly (readonly [string, readonly string[]])[] = [
  ['let toys = ["rope"]\nsay toys~', ["rope"]],
  ["say set[7]~", ["7"]],
  // (kept in a variable, an element is a copy)
  ["let toys = [{ n: 1 }]\nlet pick = toys~\npick.n = 9\nsay toys[0].n", ["1"]],
  [`${CAST}let cast = [vera]\nlet lead = cast~\nsay lead.name`, ["Vera"]],
  ["let rows = [[[4]]]\nsay rows~~[0]", ["4"]],
  // (below a store or a changing method, it is the position it drew once: V30 §5)
  [`${ROWS}rows~.n += 1\nsay rows[0].n + rows[1].n + rows[2].n`, ["1"]],
  ["let rows = [[1]]\nrows~.add(2)\nsay rows[0].length", ["2"]],
  // (an empty list answers a type test: V30 §13)
  ['let none = []\nsay "${none~ is string} ${none~ is null}"', ["false true"]],
];

test("a list and a set draw with random(), as with the form it replaces", () => {
  for (const [source, said] of DRAWS)
    for (const spelling of [".random()", ".random"]) {
      const written = `${source.replaceAll("~", spelling)}\nexit`;
      assert.deepEqual(playValid(written).said, said, written);
    }
  const many =
    'let toys = ["a", "b", "c", "d", "e"]\nlet all = ""\nfor i in 1..=8 { all = "${all}${toys~}" }\nsay all\nsay randomInteger(1..=1000)\nexit';
  for (const seed of [1, 2, 3]) {
    const [called, bare] = [".random()", ".random"].map(
      (spelling) => playValid(many.replace("~", spelling), { seed }).said,
    );
    assert.deepEqual(called, bare);
  }
});

test("random() is a call: it stands alone on a line, groups, and takes no arguments or store", () => {
  const draws = (line: string) =>
    playValid(`let toys = ["a", "b"]\n${line}\nsay randomInteger(1..=1000)\nexit`, { seed: 5 })
      .said;
  assert.deepEqual(draws("toys.random()"), draws("let skipped = (toys.random)()"));
  const refused = (line: string) => errors(`let toys = ["a", "b"]\n${line}\nexit`);
  assert.deepEqual(refused("say toys.random(2)"), [
    [
      "TSV020",
      "random() takes no arguments, received 1. It gives one element of a list or a set.",
      "toys.random(2)",
    ],
  ]);
  assert.deepEqual(
    refused('toys.random() = "c"').map(([code]) => code),
    ["TSP015"],
  );
  assert.deepEqual(
    refused("say toys.random()()").map(([code]) => code),
    ["TSV019"],
  );
});

test("only a list or a set has random(): no other value, nor an object with a property of that name", () => {
  const lacks: readonly (readonly [string, string])[] = [
    ["let x = { random: 5 }", "An object has no method 'random', so 'x.random()' cannot be used."],
    ['let x = "rope"', "Text (string) has no method 'random', so 'x.random()' cannot be used."],
    [
      'let x = dict{ "a": 1 }',
      "A dict has no method 'random', so 'x.random()' cannot be used. Use one of the dict's methods instead: contains, remove, clear, or get.",
    ],
    [
      'speaker x {\n    name: "Vera"\n    random: "calm"\n}',
      "A speaker has no method 'random', so 'x.random()' cannot be used.",
    ],
    ["let x = []", "Cannot read 'x.random()': 'x' is empty. Check 'x.length' first."],
  ];
  for (const [declared, message] of lacks)
    assert.deepEqual(errors(`${declared}\nlet pick = x.random()\nexit`), [
      ["TSV043", message, "x.random()"],
    ]);
  assert.match(
    errors("global pick = [1, 2].random()\nexit")[0]![1],
    /cannot select a random element with 'random\(\)'/u,
  );
});

test("a host's value is judged when random() runs", () => {
  const own: SerializableRuntimeValue = {
    kind: "object",
    properties: [{ name: "random", value: { kind: "object", properties: [] } }],
  };
  const play = (line: string, hostValue: SerializableRuntimeValue, ...more: string[]) =>
    failure(`${line}\nexit`, { globals: { hostValue }, warnings: ["TSV043", ...more] });
  const none = "An object has no method 'random'.";
  assert.deepEqual(play("say hostValue.random()", own), ["TSR016", none]);
  assert.deepEqual(play('say "${hostValue.random() is null}"', own), ["TSR016", none]);
  assert.deepEqual(play("hostValue.random().n = 1", own, "TSV043"), ["TSR016", none]);
  assert.deepEqual(play("say hostValue.random()", { kind: "list", items: [] }), [
    "TSR019",
    "Cannot read 'hostValue.random()': 'hostValue' is empty. Check 'hostValue.length' first.",
  ]);
});
