import assert from "node:assert/strict";
import test from "node:test";

import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { candidate, insideSlice } from "../../helpers/type-core/type-core-candidate-setup.js";

// V30 §13 "Type conversion": without a `default:`, an input that may not convert gets a warning that suggests one, and is
// checked when the script runs; beside a `default:` it needs none.

/** Each conversion that text may fail, with a default and what that default shows. */
const CONVERSIONS: readonly (readonly [name: string, fallback: string, shown: string])[] = [
  ["toInteger", "4", "4"],
  ["toNumber", "2.5", "2.5"],
  ["toBoolean", "false", "false"],
  ["toDate", 'toDate("2026-02-02")', "2026-02-02"],
  ["toTime", 'toTime("07:07")', "07:07"],
  ["toDateTime", 'toDateTime("2026-02-02T07:07")', "2026-02-02 07:07"],
  ["toAbsoluteDateTime", 'toAbsoluteDateTime("2026-02-02T07:07:00Z")', "2026-02-02T07:07:00Z"],
];

/** What the compiler says of `source`, which plans: each conversion's warning by the text it stands at. */
function warned(source: string) {
  const result = insideSlice(() => candidate(source));
  assert.notEqual(result?.plan ?? null, null, source);
  const found = result!.diagnostics.filter((d) => d.message.includes("(...) converts"));
  return {
    at: found.map((d) => source.slice(d.span.start.offset, d.span.end.offset)),
    words: found.map((d) => d.message).join("\n"),
    plan: result!.plan!,
    diagnostics: result!.diagnostics,
  };
}

test("every conversion of text the compiler does not know warns at it, whatever way the text came (V30 §13)", () => {
  for (const source of [
    ...CONVERSIONS.map(([name]) => `let t = askText "?"\nlet v = ${name}(t)\nexit\n`),
    // Text that a test let in, and text a store's own check let in.
    'let t = "a"\nif hostValue is string { t = hostValue }\nlet v = toInteger(t)\nexit\n',
    'let t = "a"\nt = hostValue\nlet v = toInteger(t)\nexit\n',
    // A parameter without a type.
    'function f(t) { return toInteger(t) }\nlet v = f(askText "?")\nexit\n',
  ]) {
    const { at, words } = warned(source);
    assert.deepEqual(at, ["t"], source);
    assert.match(words, /Give a fallback with 'default:' if the value may not convert\.$/u);
    const defaulted = source.replace(/(to\w+)\(t\)/u, "$1(t, default: null)");
    assert.deepEqual(warned(defaulted).at, [], defaulted);
  }
});

test("a conversion warns by what its value may be where it stands (V30 §13)", () => {
  const cases: readonly (readonly [source: string, at: readonly string[]])[] = [
    // A value that always converts, and text the compiler sees.
    ['let n = askNumber "?"\nlet v = toInteger(n)\nexit\n', []],
    ["let n = 4\nn = hostValue\nlet v = toInteger(n)\nexit\n", []],
    ['let s = "a"\ns = hostValue\nlet v = toString(s)\nexit\n', []],
    ['let t = "4"\nlet v = toInteger(t)\nexit\n', []],
    // The same text, changed before the conversion runs.
    [
      'let t = "4"\nfunction change { t = askText "?" }\nchange()\nlet v = toInteger(t)\nexit\n',
      ["t"],
    ],
    // A written type with a kind the conversion does not take.
    [
      'let u: string | integer = "2026-01-01"\nif hostValue == true { u = 4 }\nlet v = toDate(u)\nexit\n',
      ["u"],
    ],
    // Code that cannot run has its own warning, TSV065; a function that always exits still counts as returning.
    ['let t = askText "?"\nexit\nlet v = toInteger(t)\n', []],
    ['function stop { exit }\nlet t = askText "?"\nstop()\nlet v = toInteger(t)\nexit\n', ["t"]],
  ];
  for (const [source, at] of cases) assert.deepEqual(warned(source).at, at, source);
});

test("where a question would take the default: for its own, the warning shows how to close it, and its advice plans", () => {
  const closed = 'askText("...")';
  for (const [ask, shown, followed, name = "toInteger"] of [
    ['askText "?"', closed, 'askText("?")'],
    ['"1" + askText "?"', closed, '"1" + askText("?")'],
    ['askChoice "5", "10"', '(askChoice "...", "...")', '(askChoice "5", "10")'],
    ['askText prose "?"', '(askText "...")', '(askText prose "?")'],
    [
      'hostValue otherwise askBoolean "?", yesText: "Y"',
      '(askBoolean "...")',
      'hostValue otherwise (askBoolean "?", yesText: "Y")',
      "toBoolean",
    ],
    ['load "k", default: askText "?"', closed, 'load "k", default: askText("?")'],
    // Closed already: nothing to add but the `default:`.
    ['askText("?")', null, 'askText("?")'],
    ['(askChoice "5", "10")', null, '(askChoice "5", "10")'],
    ['load("k", default: askText "?")', null, 'load("k", default: askText "?")'],
  ] as const) {
    const { at, words } = warned(`let v = ${name}(${ask})\nexit\n`);
    assert.equal(at.length, 1, ask);
    const advice =
      shown === null
        ? "Give a fallback with 'default:' if the value may not convert."
        : `, and put the question in parentheses, as in '${name}(${shown}, default: ...)'.`;
    assert.ok(words.endsWith(advice), words);
    const defaulted = `let v = ${name}(${followed}, default: null)\nexit\n`;
    assert.deepEqual(warned(defaulted).diagnostics, [], defaulted);
  }
});

test("a conversion of a value tested null gives its default without a word (V30 §13)", () => {
  const said = (source: string) => {
    const { plan, diagnostics } = warned(source);
    assert.deepEqual(diagnostics, [], source);
    return saidTexts(firstStop(plan, { globals: { hostValue: null } }).events);
  };
  for (const [name, fallback, shown] of CONVERSIONS) {
    const text = name === "toAbsoluteDateTime" ? ".toISO()" : "";
    const call = `say "\${${name}(hostValue, default: ${fallback})${text}}"`;
    assert.deepEqual(said(`if hostValue is null { ${call} }\nexit\n`), [shown]);
  }
  const none =
    'if hostValue is null {\n  let r = toInteger(hostValue, default: null)\n  say "${r == null}"\n}\nexit\n';
  assert.deepEqual(said(none), ["true"]);
});
