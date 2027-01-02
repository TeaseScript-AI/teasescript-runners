import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import {
  DICT_ACCESS,
  DICT_METHODS,
  DICT_PROPERTIES,
  type DictMethod,
  type DictMethodName,
} from "../../../src/dict-operations.js";
import { LIST_METHODS, type ListMethod } from "../../../src/list-methods.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function errors(source: string): [string, string][] {
  return compileSource(source)
    .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => [diagnostic.code, diagnostic.message]);
}

function failure(
  source: string,
  options: PlayOptions = {},
): [string | undefined, string | undefined] {
  const failed = playValid(source, options).failure;
  return [failed?.code, failed?.message];
}

function says(source: string, options: PlayOptions = {}): string[] {
  return playValid(source, options).said;
}

/** A script identity: the compiler follows its calls (V30 §11), so it knows what one gives, unlike a host value. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

/** A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host. */
function host(...warnings: string[]): PlayOptions {
  return { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

const TOYS = "let toys = dict{ collar: 1, gag: 2 }\n";

const ARGUMENTS: Readonly<
  Record<DictMethodName, { readonly has: string; readonly missing: string }>
> = {
  contains: { has: '"collar"', missing: '"cuffs"' },
  remove: { has: '"collar"', missing: '"cuffs"' },
  clear: { has: "", missing: "" },
  get: { has: '"collar", default: 0', missing: '"cuffs", default: 0' },
};

const NAMES = Object.values(DICT_METHODS).map((method) => method.name);
const contract = (name: DictMethodName): DictMethod => DICT_METHODS[name];

const RESULTS = { null: "null", boolean: "true", value: "1" };

test("a dict runs each method of its contract, also one a script's call gives", () => {
  for (const name of NAMES) {
    const call = `${name}(${ARGUMENTS[name].has})`;
    assert.deepEqual(says(`${TOYS}say toys.${call}\nexit`), [RESULTS[contract(name).result]], call);
    // The clear of a dict a call gives is held with the test below.
    if (name === "clear") continue;
    assert.deepEqual(says(`${DYNAMIC}${TOYS}say dynamic(toys).${call}\nexit`), [
      RESULTS[contract(name).result],
    ]);
  }
  assert.deepEqual(errors(`${TOYS}toys.sort()\nexit`), [
    [
      "TSV043",
      "A dict has no method 'sort', so 'toys.sort()' cannot be used. Use one of the dict's methods instead: contains, remove, clear, or get.",
    ],
  ]);
});

test("a dict runs each method of its contract, and fails without one with the compiler's text", () => {
  assert.deepEqual(says(`${DYNAMIC}${TOYS}say dynamic(toys).clear()\nexit`), [
    RESULTS[contract("clear").result],
  ]);
  for (const call of ["add(1)", "sort()", "toList()", "trim()"]) {
    const compiled = errors(`${TOYS}say toys.${call}\nexit`);
    assert.equal(compiled.length, 1, call);
    assert.deepEqual(failure(`${TOYS}say dynamic(toys).${call}\nexit`, host("TSV043")), [
      "TSR016",
      compiled[0]![1],
    ]);
  }
});

test("a method changes the dict it is called on exactly when its contract says so", () => {
  for (const name of NAMES) {
    const call = `${name}(${ARGUMENTS[name].has})`;
    const changes = contract(name).changes !== undefined;
    // A copy compares equal to the dict until one of them changes.
    assert.deepEqual(
      says(`${TOYS}let before = toys\ntoys.${call}\nsay toys == before\nexit`),
      [String(!changes)],
      call,
    );
  }
});

// A change to a dict that no variable holds would be lost with the copy.
for (const name of NAMES) {
  test(`a dict returned by a call rejects ${name} only if it changes the dict`, () => {
    const call = `${name}(${ARGUMENTS[name].has})`;
    const lost = errors(`function toys {\n    return dict{ collar: 1 }\n}\ntoys().${call}\nexit`);
    assert.deepEqual(
      lost.map(([code]) => code),
      contract(name).changes !== undefined ? ["TSV067"] : [],
      call,
    );
  });
}

test("a key the dict does not have fails, gives false, gives the default, or is added, as the contract says", () => {
  const outcome = (source: string): string => {
    const result = playValid(source);
    const failed = result.failure;
    return failed === null ? result.said.join(" ") : `${failed.code} ${failed.message}`;
  };
  const missing = 'TSR061 Dictionary has no key "cuffs". Check toys.contains(key) first';
  const expected = {
    fails: `${missing}.`,
    false: "false",
    default: "0",
    adds: 'dict{ "collar": 1, "gag": 2, "cuffs": 9 }',
  };
  // (drawn, so that the compiler does not know the key)
  const key = 'let key = ["cuffs"].random()\n';
  for (const name of NAMES) {
    const behaviour = contract(name).missing;
    if (behaviour === undefined) continue;
    const args = ARGUMENTS[name].missing.replace('"cuffs"', "key");
    assert.equal(
      outcome(`${TOYS}${key}say toys.${name}(${args})\nexit`),
      expected[behaviour],
      name,
    );
  }
  assert.equal(DICT_ACCESS.read.missing, "fails");
  assert.equal(
    outcome(`${TOYS}${key}say toys[key]\nexit`),
    `${missing}, or give it a value for when it is missing, with toys.get(key, default: …).`,
  );
  assert.equal(DICT_ACCESS.store.missing, "adds");
  assert.equal(outcome(`${TOYS}${key}toys[key] = 9\nsay toys\nexit`), expected.adds);
  // Where the dict is written in the source, a key it does not have is a compile error with the runtime's text.
  const literal =
    'Dictionary has no key "cuffs". Check it with contains("cuffs") first, or give it a value for when it is missing, with get("cuffs", default: …).';
  assert.deepEqual(errors('say dict{ collar: 1 }["cuffs"]\nexit'), [["TSV043", literal]]);
  // A key the source spells as a call is named by its text.
  assert.deepEqual(failure(`say dict{ collar: 1 }[dynamic("cuffs")]\nexit`, host("TSV043")), [
    "TSR061",
    literal,
  ]);
});

test("a dict literal's remove of a key it does not have is a compile error with the runtime's text", () => {
  assert.deepEqual(errors('say dict{ collar: 1 }.remove("cuffs")\nexit'), [
    ["TSV043", 'Dictionary has no key "cuffs". Check it with contains("cuffs") first.'],
  ]);
});

const NOT_TEXT =
  'A dict key is text (string), but this is a whole number (integer). Write a number key as text, as in "${count}".';
const KEY_USES = [
  "toys[count]",
  "toys.contains(count)",
  "toys.get(count, default: 0)",
  "dict{ [count]: 1 }",
];

test("a key that is not text fails when the script runs, with a text that names the key", () => {
  for (const use of KEY_USES)
    assert.deepEqual(
      failure(`${TOYS}let count = dynamic(5)\nsay ${use}\nexit`, host("TSV043")),
      ["TSR062", NOT_TEXT],
      use,
    );
  assert.deepEqual(
    failure(`${TOYS}let count = dynamic(5)\ntoys[count] = 3\nexit`, host("TSV043")),
    ["TSR062", NOT_TEXT],
  );
  // A key the source does not name by a variable or path, such as a call, is named `id`.
  assert.deepEqual(failure(`${TOYS}say toys[dynamic(5)]\nexit`, host("TSV043")), [
    "TSR062",
    NOT_TEXT.replace("${count}", "${id}"),
  ]);
});

test("a key that is not text has one text when compiled and when run, which names the key", () => {
  for (const use of KEY_USES)
    assert.deepEqual(errors(`${TOYS}let count = 5\nsay ${use}\nexit`), [["TSV043", NOT_TEXT]], use);
});

test("dict methods take as many arguments and the same names as the matching list methods", () => {
  for (const name of NAMES) {
    const method = contract(name);
    const list: ListMethod = LIST_METHODS[name];
    // A receiver of unknown type is checked with the list method's shape.
    assert.equal(method.parameters.length, list.parameters.length, name);
    assert.deepEqual(method.named, list.named, name);
  }
});

for (const name of NAMES) {
  test(`dict ${name} rejects an extra argument`, () => {
    const method = contract(name);
    const extra = errors(
      `${TOYS}say toys.${name}(${['"a"', ...method.parameters.map(() => '"a"')].join(", ")})\nexit`,
    );
    assert.deepEqual(
      extra.map(([code]) => code),
      ["TSV020"],
      name,
    );
  });
}

test("dict contains requires a key", () => {
  assert.deepEqual(errors(`${TOYS}say toys.contains()\nexit`), [
    ["TSV020", "contains() takes 1 argument (key), received 0."],
  ]);
});

test("dict get rejects fallback instead of default", () => {
  assert.deepEqual(errors(`${TOYS}say toys.get("a", fallback: 0)\nexit`), [
    ["TSV022", "get() has no parameter 'fallback'. Its only named argument is 'default:'."],
  ]);
});

test("contains on a dict or list checks the first union member's arguments", () => {
  // A dict in a union takes the arguments as a dict does (ADR 0021 rule 3.5); the first member's problem is reported.
  assert.deepEqual(
    errors(
      `${DYNAMIC}let d: (dict[string, integer] | list[string]) = dynamic(dict{ a: 1 })\nsay d.contains(1, 2)\nexit`,
    ),
    [["TSV020", "contains() takes 1 argument (key), received 2."]],
  );
});

test("a property gives its contract's value", () => {
  const values = { length: "2", keys: '["collar", "gag"]', values: "[1, 2]" };
  for (const property of Object.values(DICT_PROPERTIES))
    assert.deepEqual(
      says(`${TOYS}say toys.${property.name}\nexit`),
      [values[property.gives]],
      property.name,
    );
  // `keys` and `values` are new lists, so changing one leaves the dict as it was.
  assert.deepEqual(says(`${TOYS}let keys = toys.keys\nkeys.add("cuffs")\nsay toys.length\nexit`), [
    "2",
  ]);
});

test("a property gives its contract's value, and a name without one has one text when compiled and when run", () => {
  const compiled = errors(`${TOYS}say toys.first\nexit`);
  assert.deepEqual(compiled, [
    [
      "TSV043",
      "Dicts have no property 'first'. Use length, keys, or values. To read a value by its key, write 'toys[\"first\"]'.",
    ],
  ]);
  assert.deepEqual(failure(`${TOYS}let d = dynamic(toys)\nsay d.first\nexit`, host("TSV043")), [
    "TSR017",
    compiled[0]![1].replace("toys[", "d["),
  ]);
});

const CHANCE = 'say chance(d.get("a", default: 0))\nexit';
const PERCENTAGE = "chance(...) needs a percentage from 0 through 100, not 101.";

test("chance checks a known dict entry", () => {
  assert.deepEqual(errors(`let d = dict{ a: 101 }\n${CHANCE}`), [["TSV043", PERCENTAGE]]);
});

test("chance checks a known default for a missing dict entry", () => {
  assert.deepEqual(errors(`say chance(dict{ a: 101 }.get("b", default: 101))\nexit`), [
    ["TSV043", PERCENTAGE],
  ]);
});

test("changing a dict leaves its entry for chance to check at runtime", () => {
  for (const name of NAMES.filter((name) => contract(name).changes !== undefined)) {
    const source = `let d = dict{ a: 101, b: 1 }\nd.${name}(${ARGUMENTS[name].has.replace('"collar"', '"b"')})\n${CHANCE}`;
    assert.deepEqual(errors(source), [], name);
  }
  // A store changes it too, and so the run decides.
  const stored = `let d = dict{ a: 101 }\nd["b"] = 1\n${CHANCE}`;
  assert.deepEqual(failure(stored), ["TSR039", PERCENTAGE]);
});
