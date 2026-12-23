import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { RANDOM_FUNCTIONS, type RandomFunctionName } from "../../../src/language-facts.js";
import { domainFailure } from "../../../src/numeric-functions.js";
import { RANDOM_CONTRACTS, type NumberRandomFunction } from "../../../src/random-functions.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { checkedOutcome, type RandomOutcome } from "../../../src/runtime/random/random-control.js";
import { PARKED_SENTENCE } from "../../../src/type-inference/core/check-result/parked-faults.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { built } from "../chain/paused-draws.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

function failure(source: string): [string | undefined, string | undefined] {
  const failed = playValid(source).failure;
  return [failed?.code, failed?.message];
}

type NumberFunctionName = {
  [Name in RandomFunctionName]: (typeof RANDOM_CONTRACTS)[Name] extends {
    readonly takes: "numbers";
  }
    ? Name
    : never;
}[RandomFunctionName];

const NUMBER_FUNCTIONS = RANDOM_FUNCTIONS.filter(
  (name): name is NumberFunctionName => RANDOM_CONTRACTS[name].takes === "numbers",
);

function contract(name: NumberFunctionName): NumberRandomFunction {
  return RANDOM_CONTRACTS[name];
}

/**
 * Calls of the random functions of numbers whose numbers fail one domain, the first in the contract's order: each
 * domain of every contract has one.
 */
const INVALID: readonly {
  readonly name: NumberFunctionName;
  readonly values: readonly number[];
}[] = [
  { name: "chance", values: [101] },
  { name: "chance", values: [-1] },
  { name: "randomNormal", values: [20, -1] },
  { name: "randomBeta", values: [0, 5] },
  { name: "randomBeta", values: [2, -1] },
  { name: "randomPert", values: [20, 10, 5] },
  { name: "randomPert", values: [10, 5, 20] },
  { name: "randomPert", values: [5, 20, 10] },
];

test("a domain of a random function's numbers fails alike when the compiler can see them, whatever the others are", () => {
  const covered = new Set<string>();
  for (const { name, values } of INVALID) {
    const random = contract(name);
    const positions = (reads: readonly string[]) =>
      reads.map((parameter) => random.parameters.indexOf(parameter));
    const failing = random.domains.findIndex(
      (domain) =>
        domain.problem(positions(domain.reads).map((position) => values[position]!)) !== undefined,
    );
    covered.add(`${name} ${failing}`);
    const reads = positions(random.domains[failing]!.reads);
    const message = domainFailure(random, values)!.failure;
    const call = `${name}(${values.join(", ")})`;
    // The runtime checks the numbers it is given, before it draws.
    const parameters = values.map((_, position) => `p${position}`).join(", ");
    assert.deepEqual(
      failure(
        `function draw(${parameters}) {\n    return ${name}(${parameters})\n}\nsay draw(${values.join(", ")})\nexit`,
      ),
      ["TSR039", message],
      call,
    );
    // The compiler gives the runtime's text when it sees all the numbers, and when it sees only those the domain reads,
    // here in a function no one calls (a warning, ADR 0021 rule 1.11).
    const at = reads.length === 1 ? String(values[reads[0]!]) : undefined;
    assert.deepEqual(diagnostics(`say ${call}\nexit`), [["TSV043", message, at ?? call]], call);
    const seen = `${name}(${values.map((value, position) => (reads.includes(position) ? value : "n")).join(", ")})`;
    assert.deepEqual(
      diagnostics(`function draw(n) {\n    return ${seen}\n}\nexit`),
      [["TSV043", `${message} ${PARKED_SENTENCE}`, at ?? seen]],
      seen,
    );
  }
  for (const name of NUMBER_FUNCTIONS)
    contract(name).domains.forEach((_, index) =>
      assert.ok(covered.has(`${name} ${index}`), `${name} domain ${index}`),
    );
  // Numbers the compiler cannot see, or that no domain refuses, compile.
  for (const source of [
    "function draw(n) {\n    return randomPert(n, 10, n)\n}\nexit",
    "function draw(n) {\n    return randomBeta(n, n)\n}\nexit",
    "say randomPert(4, 4, 4)\nsay randomNormal(20, 0)\nsay chance(0)\nsay chance(100)\nexit",
  ])
    assert.deepEqual(diagnostics(source), [], source);
});

test("randomWeighted's weights fail alike when the compiler can see them", () => {
  // The dict or list, its weight:, where the compiler reports the weights, and where given the exact message.
  const invalid = [
    [
      'dict{ "a": -1, "b": 1 }',
      "",
      "-1",
      "randomWeighted(...) needs weights of at least 0, not -1.",
    ],
    [
      'dict{ "a": -1, "b": 2 }',
      "",
      "-1",
      "randomWeighted(...) needs weights of at least 0, not -1.",
    ],
    ["(dict{ a: 1, b: 1 - 3 })", "", "1 - 3"],
    [
      'dict{ "a": 0, "b": 0 }',
      "",
      'dict{ "a": 0, "b": 0 }',
      "randomWeighted(...) needs at least one weight above 0.",
    ],
    [
      'dict{ "a": 0 }',
      "",
      'dict{ "a": 0 }',
      "randomWeighted(...) needs at least one weight above 0.",
    ],
    ['[{ name: "a", w: 2 }, ({ name: "b", w: -0.5 })]', ', weight: "w"', "-0.5"],
    ['[({ name: "a", w: 0 })]', ', weight: "w"', '[({ name: "a", w: 0 })]'],
  ] as const;
  for (const [choices, weight, at, text] of invalid) {
    const [code, message] = failure(
      `function hide(value) {\n    return value\n}\nlet chosen = randomWeighted(hide(${choices})${weight})\nexit`,
    );
    assert.equal(code, "TSR039", choices);
    if (text !== undefined) assert.equal(message, text, choices);
    assert.deepEqual(
      diagnostics(`let chosen = randomWeighted(${choices}${weight})\nexit`),
      [["TSV043", message, at]],
      choices,
    );
  }
  // A later key known only when the script runs may replace an entry, so only the last entry's weight counts then.
  for (const [entries, chosen] of [
    ['[k]: -1, "a": 2', "a"],
    ['"a": -1, [k]: 2', "a"],
  ] as const)
    assert.deepEqual(
      playValid(`let k = "a"\nsay randomWeighted(dict{ ${entries} })\nexit`).said,
      [chosen],
      entries,
    );
  assert.deepEqual(diagnostics('let k = "b"\nsay randomWeighted(dict{ "a": 1, [k]: -2 })\nexit'), [
    ["TSV043", "randomWeighted(...) needs weights of at least 0, not -2.", "-2"],
  ]);
});

test("a random draw's support is its contract's, which the debug picker checks outcomes against", async () => {
  const number = (value: number): RandomOutcome => ({ kind: "number", value });
  const boolean = (value: boolean): RandomOutcome => ({ kind: "boolean", value });
  // A call, and outcomes its draw takes and refuses (`docs/runtime/DEBUGGING.md#controlled-randomness`).
  for (const [name, values, accepted, refused] of [
    ["random", [], [number(0), number(0.999)], [number(1), number(-0.1)]],
    ["chance", [30], [boolean(true), boolean(false)], [number(1)]],
    ["chance", [0], [boolean(false)], [boolean(true)]],
    ["randomNormal", [20, 5], [number(-1e9), number(20)], [number(Infinity)]],
    ["randomNormal", [20, 0], [number(20)], [number(21)]],
    ["randomBeta", [2, 5], [number(0), number(1)], [number(1.5)]],
    ["randomPert", [5, 10, 20], [number(5), number(20)], [number(4.9), number(21)]],
  ] as const) {
    const random = contract(name);
    const { session } = await pausedAtDraw(`let value = ${name}(${values.join(", ")})\nexit`);
    const draw = session.view().randomDraw!;
    assert.equal(draw.kind, name);
    assert.deepEqual(draw.support, random.support(values));
    for (const outcome of [draw.natural, ...accepted])
      assert.equal(typeof checkedOutcome(draw.support, outcome), "object", name);
    for (const outcome of refused)
      assert.equal(typeof checkedOutcome(draw.support, outcome), "string", name);
  }
  const { session } = await pausedAtDraw(
    'let key = randomWeighted(dict{ "a": 1, "b": 0, "c": 2 })\nexit',
  );
  const draw = session.view().randomDraw!;
  assert.deepEqual(draw.support, {
    kind: "weighted",
    candidates: ["a", "b", "c"],
    weights: [1, 0, 2],
  });
  assert.equal(typeof checkedOutcome(draw.support, { kind: "index", index: 1 }), "string");
});

/**
 * `source`'s debug build, where the debug picker pauses at a draw, run to its first draw, and the restore of a save on
 * that build.
 */
async function pausedAtDraw(source: string) {
  const build = await built(source, "debug");
  const session = createFreshGeneratedSession(build, { seed: 5 }, undefined, {
    randomControl: { mayPause: true },
  });
  session.run();
  return { session, restore: (text: string) => restoreGeneratedSession(build, text) };
}
