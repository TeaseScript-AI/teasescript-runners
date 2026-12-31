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
    ["version: 2", "2"],
    ["version: 0.0.1 // the first one", "0.0.1"],
    ["version:\n  1.05", "1.05"],
    ['tags:\n"calm",\nversion:\n4\nversion: 3.1', "3.1"],
    ['title: "Hall"\nversion: 2026.12.30.1\ntags: 1easy: 4', "2026.12.30.1"],
  ] as const) {
    const { header, diagnostics } = compileSource(withVersion(line));
    assert.deepEqual(
      diagnostics.filter(({ severity }) => severity === "error"),
      [],
      line,
    );
    assert.equal(header!.version!.text, text, line);
  }
});

test("another value of version: gets one error that says what to write", () => {
  const notAVersion = (text: string) =>
    `TSH017 2:10 ${text} | '${text}' is not a version. Write whole numbers with a dot between them, such as version: 2.0.0.`;
  const zero = "A version is above 0, such as version: 0.1 or version: 1.0.";
  const quoted = (text: string) =>
    `TSH017 2:10 ${text} | Write the version without quotes: version: 2.0`;
  for (const [line, ...expected] of [
    ['version: "2.0"', quoted('"2.0"')],
    ["version: ‘2.0’", quoted("‘2.0’")],
    // A quote on one side opens no text that runs into the lines below.
    ['version: 2.0"\ntitle: "Hall"', quoted('2.0"')],
    ['version: """2.0\ndescription: """Day"""', quoted('"""2.0')],
    ['version: """2.0\n/* the\nday */ description: """Day"""', quoted('"""2.0')],
    ['version: """\n2.0\n"""', notAVersion('"""')],
    ['version: "0"', `TSH017 2:10 "0" | ${zero}`],
    ["version: 0.00", `TSH017 2:10 0.00 | ${zero}`],
    ["version: v2.0.0", notAVersion("v2.0.0")],
    ["version: 2.0.", notAVersion("2.0.")],
    ["version: 2. 0 /* ? */ .1 // !", notAVersion("2. 0 /* ? */ .1")],
    // Signs that TeaseScript has no use for are no second problem.
    ["version: 2.0e#€", notAVersion("2.0e#€")],
    ...["", '\ntitle: "Hall"', '\n/* a */ title /* b */ : "Hall"'].map(
      (below) =>
        [
          `version:${below}`,
          "TSH017 2:1 version | Write the version behind 'version:', such as version: 2.0.0.",
        ] as const,
    ),
    [
      "version: 1\nversion: 2",
      "TSH005 3:1 version | The header field 'version' appears more than once.",
    ],
    [
      "version: 1\nversion:\n2.0",
      "TSH005 3:1 version | The header field 'version' appears more than once.",
    ],
  ] as const) {
    assert.deepEqual(told(withVersion(line)), expected, line);
  }
});

test("only main.tease gives the version, and another file's is one error at its value, right or wrong", () => {
  const { diagnostics, plan } = compileProject([
    { path: "main.tease", source: '---\nversion: 2.0.0\n---\ncall "part.tease"\nexit\n' },
    { path: "part.tease", source: '---\nversion: "1.0.0"\n---\nsave 1 as 2\nend\n' },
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
  for (const [left, order, right] of [
    ["0", 0, "0.0"],
    ["2", 0, "2.0.0"],
    ["1.02", 0, "1.2"],
    ["9.0.0", -1, "10.0.0"],
    ["1.9.9", -1, "2.0"],
    ["2", -1, "2.0.1"],
    // Past the whole numbers that a JavaScript number tells apart.
    ["1.9007199254740992", -1, "1.9007199254740993"],
  ] as const) {
    assert.equal(Math.sign(compareReleases(left, right)), order, `${left} beside ${right}`);
    assert.equal(Math.sign(compareReleases(right, left)), 0 - order, `${right} beside ${left}`);
  }
});
