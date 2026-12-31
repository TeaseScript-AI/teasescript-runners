import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, parse, validateSemantics } from "../../src/index.js";

// Where `lastVersion` may stand, and what it may be compared with (V30 §41, ADR 0043 decision 4).

/** The diagnostics of `body` in a Tease of this version, each as its code and the source text it stands at. */
function found(body: string, version: string | null = "2.0.0"): readonly string[] {
  const source = `${version === null ? "" : `---\nversion: ${version}\n---\n`}${body}\nexit\n`;
  return compileProject([{ path: "main.tease", source }]).diagnostics.map(
    ({ code, span }) => `${code} ${source.slice(span.start.offset, span.end.offset)}`,
  );
}

test("lastVersion stands beside a version, in a switch over versions, in a text and in a say, and nowhere else", () => {
  for (const right of [
    'if ("2.0") >= (lastVersion) and lastVersion != "0" { say "x" }',
    'switch lastVersion {\n  case "1", ("1.5") { say "x" }\n}',
    'let shown = "${lastVersion}"',
    "say (lastVersion)",
    'let same = { lastVersion: "mine" }',
  ])
    assert.deepEqual(found(right), [], right);
  for (const wrong of [
    "let from = lastVersion",
    "let versions = [lastVersion]",
    'say lastVersion + "!"',
    'say "${lastVersion.length}"',
    'say lastVersion otherwise "none"',
    'if not lastVersion { say "x" }',
    'if lastVersion is string { say "x" }',
    'save lastVersion as "from"',
    "showButton lastVersion",
  ])
    assert.deepEqual(found(wrong), ["TSV090 lastVersion"], wrong);
});

test("lastVersion compares only with a version written in quotes, at most the Tease's own", () => {
  for (const [compared, fault = `TSV091 ${compared}`] of [
    ['"2"', null],
    ['"2.0.1"'],
    ['"1.x"'],
    ["2.0"],
    ["2.0.0", "TSL006 2.0.0"],
    ["null"],
    ["lastVersion"],
    ['"${2}.0"'],
  ] as const) {
    const expected = fault === null ? [] : [fault];
    assert.deepEqual(found(`if lastVersion < ${compared} { say "x" }`), expected);
    assert.deepEqual(found(`if ${compared} == lastVersion { say "x" }`), expected);
  }
  for (const [cases, ...faults] of [
    ['case "3.0" { say "x" }', 'TSV091 "3.0"'],
    ['case 1..2 { say "x" }', "TSV091 1..2"],
    ['case is string { say "x" }', "TSV091 is string"],
    ['case "1.0" { say "x" }\n  case "2", "1" { say "y" }', 'TSV048 "1"'],
  ] as const)
    assert.deepEqual(found(`switch lastVersion {\n  ${cases}\n}`), faults, cases);
});

test("a number beside lastVersion is told to stand in quotes only where that version may stand there", () => {
  const told = (number: string) =>
    compileProject([
      {
        path: "main.tease",
        source: `---\nversion: 2.0\n---\nlet old = lastVersion < ${number}\nexit\n`,
      },
    ]).diagnostics.map(({ message }) => message);
  assert.deepEqual(told("1.5"), ['Write the version in quotes: "1.5".']);
  assert.match(told("2.1").join("\n"), /^A version stands in quotes.*Version 2\.1 is higher than/u);
});

test("a Tease without a version is told once that lastVersion needs one, and a wrong version has only its own error", () => {
  const twice = 'if lastVersion < "1.0" { say "a" }\nif lastVersion < "2.0" { say "b" }';
  assert.deepEqual(found(twice, null), ["TSV092 lastVersion"]);
  assert.deepEqual(found(twice, "v2"), ["TSH017 v2"]);
});

test("the check of one parsed file knows its version as the compiler does", () => {
  for (const [version, expected] of [
    ["10.0", []],
    ["8", ["TSV091"]],
    ["two", ["TSH017"]],
  ] as const) {
    const parsed = parse(`---\nversion: ${version}\n---\nlet old = lastVersion < "9"\nexit\n`);
    assert.deepEqual(
      validateSemantics(parsed).diagnostics.map(({ code }) => code),
      expected,
    );
  }
});

test("below a variable that was refused the name, its uses give no error of their own", () => {
  const uses =
    'let next = lastVersion\nif lastVersion == 3 { say "a" }\nswitch lastVersion {\n  case 3 { say "b" }\n}';
  assert.deepEqual(found(`let lastVersion = 3\n${uses}`, null), ["TSV001 lastVersion"]);
});
