import assert from "node:assert/strict";
import test from "node:test";
import type { PlanSourceLocation } from "../../../src/plan/model.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import {
  changeSet,
  type ChangeFacts,
} from "../../../src/runtime/native/operations/collection-changes.js";
import { NativeSet } from "../../../src/runtime/native/values/native-set.js";
import { XORSHIFT32_ALGORITHM } from "../../../src/runtime/random/random.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";

// #6038's type checks on native values: a check reads a set's elements and a dict's values through the value's view and
// names the part that does not fit as the check of a canonical value does (ADR 0021 rule 4.2, `TSR058`): a whole dict's
// check by the entry's key, a part check by the plan's place.

const dict = (entries: Record<string, SerializableRuntimeValue>): SerializableRuntimeValue => ({
  kind: "dict",
  entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
});
const misfit = (place: string, rest: string) =>
  `${place} holds a whole number (integer), so it cannot take ${rest}`;

test("a store, a part check, an add and a save read a set's or dict's parts and name the one that does not fit", () => {
  const rows: readonly (readonly [
    string,
    Record<string, SerializableRuntimeValue>,
    string[],
    string,
  ])[] = [
    // a typed store of host data: the dict's values, the misfit named by its key
    [
      "let scores = dict{ a: 1 }\nscores = hostValue\nexit",
      { hostValue: dict({ a: 1, b: "x" }) },
      ["TSV041"],
      `'scores' holds a dict (dict[string, integer]), so it cannot take a dict with text (string) "x" at ["b"].`,
    ],
    // part checks through a dict's values and a set's elements
    [
      'let seed: integer = 7\nlet xs = hostInit\nxs["k"] = seed\nxs = hostValue\nexit',
      { hostInit: dict({ k: 1 }), hostValue: dict({ k: "x" }) },
      ["TSV041", "TSV043", "TSV043", "TSV041"],
      misfit("An element of 'xs'", 'text (string) "x".'),
    ],
    [
      "let seed: integer = 7\nlet xs = hostInit\nxs[0] = seed\nxs = hostValue\nexit",
      { hostInit: { kind: "list", items: [1] }, hostValue: { kind: "set", items: ["x"] } },
      ["TSV041", "TSV043", "TSV041"],
      misfit("An element of 'xs'", 'text (string) "x".'),
    ],
    // an add checks its value as the expression's own, with the fix hint
    [
      "let items = [1]\nitems.add(hostValue)\nexit",
      { hostValue: "3" },
      ["TSV041"],
      misfit(
        "An element of 'items'",
        'text (string) "3". Convert the text with the toInteger function.',
      ),
    ],
    // a save checks the canonical value it writes
    [
      'let scores = load("scores", default: dict{ a: 1 })\nsave hostValue as "scores"\nexit',
      { hostValue: dict({ a: 1, b: "x" }) },
      [],
      `Storage key "scores" holds a dict (dict[string, integer]), so it cannot take a dict with text (string) "x" at ["b"].`,
    ],
  ];
  for (const [source, globals, warnings, message] of rows) {
    const { failure } = playValid(source, { globals, warnings });
    assert.deepEqual([failure?.code, failure?.message], ["TSR058", message], source);
  }
});

test("an add checked against its list's items refuses a set held there, as a malformed save can give (#3706)", () => {
  const span: PlanSourceLocation = { so: 0, eo: 1, sl: 0, sc: 0, el: 0, ec: 1 };
  const facts: ChangeFacts = {
    span,
    added: { check: { place: "an element of 'rows'", first: true }, span },
    receiverLabel: () => "rows",
    warnUnchanged: () => {},
    draws: {
      trace: null,
      control: null,
      startValue: null,
      snapshot: { rng: { algorithm: XORSHIFT32_ALGORITHM, state: 7 } },
      drawInstruction: 0,
      drawId: 0,
    },
    adds: () => {},
  };
  assert.throws(
    () => changeSet(facts, NativeSet.of([1]), "add", [2]),
    (error) =>
      error instanceof RuntimeFault &&
      error.code === "TSR058" &&
      error.message === "'rows' holds a list, so it cannot take a set.",
  );
});
