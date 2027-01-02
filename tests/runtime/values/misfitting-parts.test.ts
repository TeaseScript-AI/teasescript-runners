import assert from "node:assert/strict";
import baseTest from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { skipping } from "../../helpers/core-refusals.js";
import { playValid, type PlayOptions } from "../../helpers/runtime/emitted-play.js";

const test = skipping(baseTest, import.meta.url);

/** The one developer warning of a play that ends. */
function warning(source: string, options: PlayOptions = {}): string {
  const { failure, events } = playValid(source, options);
  assert.equal(failure, null, source);
  const messages = events.flatMap((event) =>
    event.kind === "developerWarning" ? [event.message] : [],
  );
  assert.equal(messages.length, 1, messages.join("\n"));
  return messages[0]!;
}

function fromJson(json: string, fallback: string): string {
  return warning(`let read = fromJson(${JSON.stringify(json)}, default: ${fallback})\nexit`);
}

test("a fromJson warning names the part of the JSON that does not fit, however deep it stands", () => {
  for (const [json, fallback, message] of [
    [
      '{"days":"two"}',
      "{ days: [7] }",
      `'fromJson(...)' reads 'days' of this JSON as a list (list[integer]), but it is text (string) "two", so the call takes 'days' from its default.`,
    ],
    [
      '{"grid":[[1],[1.5]]}',
      "{ grid: [[7]] }",
      `'fromJson(...)' reads 'grid' of this JSON as a list (list[list[integer]]), but it has a number 1.5 at 'grid[1][0]', so the call takes 'grid' from its default.`,
    ],
    [
      '{"prices":{"cake":2,"tea":"x"}}',
      'dict {"prices": dict {"cake": 1}}',
      `'fromJson(...)' reads this JSON as a dict (dict[string, dict[string, integer]]), but it has text (string) "x" at '["prices"]["tea"]', so the call gives its default.`,
    ],
    [
      '{"people":{"ann":{"age":30},"bo":{}}}',
      '{ people: dict {"x": { age: 1 }} }',
      `'fromJson(...)' reads this JSON as an object, but the JSON has no 'people["bo"].age', so the call gives its default.`,
    ],
  ] as const)
    assert.equal(fromJson(json, fallback), message);
  assert.equal(
    warning('let days: list[integer]? = fromJson("[1, \\"two\\"]", default: null)\nexit'),
    `'fromJson(...)' reads this JSON as a list (list[integer]) or null, but it has text (string) "two" at '[1]', so the call gives its default.`,
  );
  assert.equal(
    fromJson("1.5", "1"),
    "'fromJson(...)' reads this JSON as a whole number (integer), but it is a number 1.5, so the call gives its default.",
  );
});

const LIST: SerializableRuntimeValue = { kind: "list", items: [1, "two"] };

test("a load's warning names the part of the saved value that does not fit", () => {
  const saved = (value: SerializableRuntimeValue): PlayOptions => ({
    scriptStorage: [{ key: "plan", value }],
  });
  assert.equal(
    warning(
      'let plan = load("plan", default: { days: [7] })\nexit',
      saved({ kind: "object", properties: [{ name: "days", value: LIST }] }),
    ),
    `Storage key "plan" is loaded with 'days' as a list (list[integer]) here, but the saved value has text (string) "two" at 'days[1]'. This load takes 'days' from its default, and the saved value is kept.`,
  );
  assert.equal(
    warning('let days: list[integer]? = load("plan", default: null)\nexit', saved(LIST)),
    `Storage key "plan" is loaded as a list (list[integer]) or null here, but the saved value has text (string) "two" at [1]. This load uses its default, and the saved value is kept.`,
  );
});

test("a warning about a missing field whose type nothing settles says that it is missing and names no type (#8391)", () => {
  const row: SerializableRuntimeValue = {
    kind: "object",
    properties: [{ name: "coins", value: 12 }],
  };
  assert.equal(
    warning('let sill = load("sill", default: { coins: 0, lastGift: null })\nexit', {
      scriptStorage: [{ key: "sill", value: row }],
    }),
    `Storage key "sill" has no 'lastGift' in the saved value. This load takes 'lastGift' from its default, and the saved value is kept.`,
  );
  // The default's first element, the template of each, is no object, so it has nothing for the field.
  const fallback = "[null, { coins: 0, lastGift: null }]";
  assert.equal(
    warning(`let sill = load("sill", default: ${fallback})\nexit`, {
      scriptStorage: [{ key: "sill", value: { kind: "list", items: [row] } }],
    }),
    `Storage key "sill" has no '[0].lastGift' in the saved value, and the default has nothing to take it from. This load uses its default, and the saved value is kept.`,
  );
  assert.equal(
    fromJson('[{"coins":12}]', fallback),
    `'fromJson(...)' finds no '[0].lastGift' in this JSON, and the default has nothing to take it from, so the call gives its default.`,
  );
});

test("a place of several types names the part of a value that does not fit it (TSR058)", () => {
  for (const [type, value, warnings, message] of [
    [
      "list[integer] | string",
      { kind: "list", items: [1.5] },
      ["TSV041", "TSV041"],
      "a list (list[integer]) or text (string), so it cannot take a list with a number 1.5 at [0].",
    ],
    ["integer?", LIST, ["TSV041"], "a whole number (integer) or null, so it cannot take a list."],
    [
      "list[list[integer]?]?",
      { kind: "list", items: [null, LIST] },
      ["TSV041", "TSV041", "TSV041"],
      `a list (list[list[integer]?]) or null, so it cannot take a list with text (string) "two" at [1][1].`,
    ],
  ] satisfies readonly (readonly [string, SerializableRuntimeValue, string[], string])[])
    assert.equal(
      playValid(`let bag: ${type} = hostValue\nexit`, { globals: { hostValue: value }, warnings })
        .failure?.message,
      `'bag' holds ${message}`,
    );
});

test("a load's default that does not fit is told each type of its key once (TSR058)", () => {
  for (const [type, fallback] of [
    ["integer", "start"],
    ["integer?", "start"],
    ["integer?", "first()"],
  ] as const)
    assert.equal(
      playValid(
        `let start = fromJson("\\"ten\\"", default: null)\nfunction first { return start }\nlet kept: ${type} = load("kept", default: ${fallback})\nsay "\${first() == null}"\nexit`,
        { warnings: ["TSV041"] },
      ).failure?.message,
      'Storage key "kept" holds a whole number (integer) or null, so it cannot take text (string) "ten".',
    );
});

test("an empty list in ${...} is named where it has a name", () => {
  const message = (text: string): string | undefined =>
    playValid(
      `let pets = ["Rex"]\nlet home = { pets: ["Rex"] }\npets.clear()\nhome.pets.clear()\nfunction all { return pets }\nsay "\${home.pets.length} ${text}"\nexit`,
    ).failure?.message;
  assert.equal(
    message("${pets}"),
    "'${pets}' shows one random element of a list, but 'pets' is empty. Check 'pets.length' first.",
  );
  assert.equal(
    message("${home.pets}"),
    "'${home.pets}' shows one random element of a list, but 'home.pets' is empty. Check 'home.pets.length' first.",
  );
  assert.equal(
    message("${all()}"),
    "'${...}' shows one random element of a list, but this list is empty. Check its length first.",
  );
});

test("take and takeLast name the count that is not a whole number (TSV043)", () => {
  for (const [method, value, given] of [
    [
      "take",
      1.5,
      "(integer), not 1.5. Round the number with the floor, round or ceil function first.",
    ],
    ["take", -1.5, "of at least 0, not -1.5."],
    ["takeLast", "2", '(integer), not text (string) "2".'],
  ] as const)
    assert.equal(
      playValid(`let n = hostValue\nsay [1, 2, 3].${method}(n)\nexit`, {
        globals: { hostValue: value },
        warnings: ["TSV043"],
      }).failure?.message,
      `${method}() needs a whole number ${given}`,
    );
});
