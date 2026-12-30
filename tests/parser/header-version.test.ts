import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, compileSource } from "../../src/index.js";
import { compareReleases } from "../../src/release.js";

// A Tease's own version, `version: 2.0.0` in the header of `main.tease` (V30 §41, #9524).

const withVersion = (line: string) => `---\n${line}\n---\nexit\n`;

/** Each diagnostic of `source`: its code, its line and column from 1, the text it marks, and its message. */
function told(source: string): string[] {
  return compileSource(source).diagnostics.map(({ code, message, span: { start, end } }) => {
    const text = source.slice(start.offset, end.offset);
    return `${code} ${start.line + 1}:${start.column + 1} ${text} | ${message}`;
  });
}

test("a version is whole numbers with a dot between them, kept as it is written", () => {
  for (const [line, text] of [
    ["version: 2.0.0", "2.0.0"],
    ["version: 10.12.3", "10.12.3"],
    ["version: 2", "2"],
    ["version: 2026.12.30.1", "2026.12.30.1"],
    ["version: 0.0.1 // the first one", "0.0.1"],
    ["version:\n  1.05", "1.05"],
    ['title: "Hall"\nversion: 3.1\ntags: 1easy: 4', "3.1"],
  ] as const) {
    const { header, diagnostics } = compileSource(withVersion(line));
    assert.deepEqual(diagnostics, [], line);
    assert.equal(header!.version!.text, text, line);
  }
});

test("another value of version: gets one error that says what to write", () => {
  const notAVersion = (text: string) =>
    `TSH017 2:10 ${text} | '${text}' is not a version. Write whole numbers with a dot between them, such as version: 2.0.0.`;
  const zero = "A version is above 0, such as version: 0.1 or version: 1.0.";
  for (const [line, ...expected] of [
    ['version: "2.0.0"', 'TSH017 2:10 "2.0.0" | Write the version without quotes: version: 2.0.0'],
    ['version: "0"', `TSH017 2:10 "0" | ${zero}`],
    ["version: 0.00", `TSH017 2:10 0.00 | ${zero}`],
    ["version: v2.0.0", notAVersion("v2.0.0")],
    ["version: 2.0.0-beta", notAVersion("2.0.0-beta")],
    ["version: 2.0.", notAVersion("2.0.")],
    ["version: 1..2", notAVersion("1..2")],
    ["version: 2.0 .0", notAVersion("2.0 .0")],
    ["version: -2.0", notAVersion("-2.0")],
    // The lexer reads a malformed exponent here, which is no second problem.
    ["version: 2.0.0e", notAVersion("2.0.0e")],
    ["version:", "TSH016 3:1 - | Expected a value after the ':' or ','."],
    [
      "version: 1\nversion: 2",
      "TSH005 3:1 version | The header field 'version' appears more than once.",
    ],
  ] as const) {
    assert.deepEqual(told(withVersion(line)), expected, line);
  }
  // A sign that no TeaseScript text has stays the lexer's error, and the version does not pass without it.
  assert.deepEqual(
    compileSource(withVersion("version: 2.0.0€")).diagnostics.map(({ code }) => code),
    ["TSL001"],
  );
});

test("only main.tease gives the version, and another file's is an error at its value", () => {
  const { diagnostics, plan } = compileProject([
    { path: "main.tease", source: '---\nversion: 2.0.0\n---\ncall "part.tease"\nexit\n' },
    { path: "part.tease", source: "---\nversion: 1.0.0\n---\nsave 1 as 2\nend\n" },
  ]);
  assert.equal(plan, null);
  // The type error beside it is told in the same compile.
  assert.deepEqual(
    diagnostics.map(({ path, code, span }) => [path, code, span.start.line + 1]),
    [
      ["part.tease", "TSH018", 2],
      ["part.tease", "TSV038", 4],
    ],
  );
  assert.equal(
    diagnostics[0]!.message,
    "A Tease has one version, in the header of main.tease. Move this line there, or leave it out if main.tease has one.",
  );
});

test("releases are compared part by part as whole numbers, and a missing part counts as 0", () => {
  const rising = [
    ["0", "0.0", "00"],
    ["0.0.1"],
    ["1", "1.0.0", "01"],
    ["1.2", "1.02.0"],
    ["1.10"],
    ["2", "2.0", "2.0.0"],
    ["2.0.0.1"],
    ["9.9.9"],
    ["10.0.0"],
    // Past the whole numbers that a JavaScript number tells apart.
    ["10.9007199254740992"],
    ["10.9007199254740993"],
  ];
  rising.forEach((lefts, at) =>
    rising.forEach((rights, other) => {
      for (const left of lefts)
        for (const right of rights)
          assert.equal(
            Math.sign(compareReleases(left, right)),
            Math.sign(at - other),
            `${left} beside ${right}`,
          );
    }),
  );
});
