import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";

// `random()` of a list or a set (V30 §16): one draw from the session's generator, written as a call.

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

test("without its parentheses it is an error that names random()", () => {
  for (const [declared, read, message] of [
    [
      'let toys = ["a", "b"]\n',
      "toys.random",
      "A list has no property 'random', so 'toys.random' cannot be used. Write 'toys.random()' with parentheses.",
    ],
    [
      "",
      "set[1, 2].random",
      "A set has no property 'random', so 'set[1, 2].random' cannot be used. Write 'random()' with parentheses.",
    ],
  ] as const)
    assert.deepEqual(errors(`${declared}say ${read}\nexit`), [["TSV043", message, read]]);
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
    [
      'speaker x {\n    name: "Vera"\n    random: "calm"\n}',
      "A speaker has no method 'random', so 'x.random()' cannot be used.",
    ],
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
  assert.deepEqual(play('say "${hostValue.random() is null}"', own), ["TSR016", none]);
  assert.deepEqual(play("hostValue.random().n = 1", own, "TSV043"), ["TSR016", none]);
});
