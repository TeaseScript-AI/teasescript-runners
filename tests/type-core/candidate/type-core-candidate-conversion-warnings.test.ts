import assert from "node:assert/strict";
import test from "node:test";

import { candidate, insideSlice } from "../../helpers/type-core/type-core-candidate-setup.js";

// #4938, V30 §13 "Type conversion": without a `default:`, an input that may not convert gets a warning that suggests one,
// and is checked when the script runs; no script that plans is refused for it.

/** The conversion warnings of `source`, which plans, each as the text it stands at. */
function warned(source: string): { readonly at: readonly string[]; readonly words: string } {
  const result = insideSlice(() => candidate(source));
  assert.notEqual(result?.plan ?? null, null, source);
  const found = result!.diagnostics.filter((d) => d.code === "TSV078");
  return {
    at: found.map((d) => source.slice(d.span.start.offset, d.span.end.offset)),
    words: found.map((d) => d.message).join("\n"),
  };
}

test("every conversion of asked text without a default: warns at it (V30 §13)", () => {
  for (const name of [
    "toInteger",
    "toNumber",
    "toBoolean",
    "toDate",
    "toTime",
    "toDateTime",
    "toAbsoluteDateTime",
  ]) {
    const { at, words } = warned(`let t = askText "?"\nlet v = ${name}(t)\nexit\n`);
    assert.deepEqual(at, ["t"], name);
    assert.match(words, /Give a fallback with 'default:' if the value may not convert\.$/u);
    assert.deepEqual(
      warned(`let t = askText "?"\nlet v = ${name}(t, default: null)\nexit\n`).at,
      [],
    );
  }
});

test("a conversion warns by what its value may be where it stands (V30 §13)", () => {
  const cases: readonly (readonly [source: string, at: readonly string[]])[] = [
    // A value that always converts, and text the compiler sees.
    ['let n = askNumber "?"\nlet v = toInteger(n)\nexit\n', []],
    ['let v = toInteger("4")\nlet w = toDate("2026-01-01")\nexit\n', []],
    ['let t = "4"\nlet v = toInteger(t)\nexit\n', []],
    // The same text, changed before the conversion runs.
    ['let t = "4"\nt = askText "?"\nlet v = toInteger(t)\nexit\n', ["t"]],
    [
      'let t = "4"\nfunction change { t = askText "?" }\nchange()\nlet v = toInteger(t)\nexit\n',
      ["t"],
    ],
    // A written type with a kind the conversion does not take.
    [
      'let u: string | integer = "2026-01-01"\nif hostValue == true { u = 4 }\nlet v = toDate(u)\nexit\n',
      ["u"],
    ],
    // Code that never runs has its own warning, TSV065.
    ['let t = askText "?"\nexit\nlet v = toInteger(t)\n', []],
  ];
  for (const [source, at] of cases) assert.deepEqual(warned(source).at, at, source);
});

test("at a question in the call the warning names the parentheses, and its advice plans without it", () => {
  // (without them the `default:` is the question's: an error, or one more button at `askChoice`)
  for (const [ask, shown] of [
    ['askText "?"', 'askText "..."'],
    ['askChoice "5", "10"', 'askChoice "...", "..."'],
    ['"1" + askChoice "5", "10"', 'askChoice "...", "..."'],
  ] as const) {
    const { at, words } = warned(`let v = toInteger(${ask})\nexit\n`);
    assert.deepEqual(at, [ask]);
    assert.ok(
      words.endsWith(`in parentheses, as in 'toInteger((${shown}), default: ...)'.`),
      words,
    );
    assert.deepEqual(warned(`let v = toInteger((${ask}), default: 0)\nexit\n`).at, []);
  }
});
