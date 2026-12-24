import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";

// What a creator reads at a single or curly quote and at an invisible character outside a text (#7815 box 6, #7875
// box 8). Each error is given as its place, as `line:column` of its start, and its message.

const quote = (character: string) =>
  `The quote ${character} cannot stand here. For a text on one line, write a straight double quote at both ends, as in ` +
  `'say "Don't stop"'. To show a straight double quote in the text, write '\\"'.`;

function errors(source: string): string[] {
  return compileSource(source).diagnostics.map(
    ({ message, span: { start } }) => `${start.line + 1}:${start.column + 1} ${message}`,
  );
}

test("a single or curly quote says what a text needs, once for its line", () => {
  for (const [source, character, place] of [
    ["say 'Kneel'\nexit", "'", "1:5"],
    ["say „Kneel”\nexit", "„", "1:5"],
    ["let a = [‘b’, ‘c’]\nexit", "‘", "1:10"],
    ["let a = 1\nif a == 1 { say “x” }\nexit", "“", "2:17"],
  ] as const)
    assert.deepEqual(errors(source), [`${place} ${quote(character)}`], source);
  // Each line has its own, and a mistake below is still reported.
  assert.deepEqual(errors("say 'Kneel\nsay 'Stay'\nlet = 5\nexit").slice(0, 2), [
    `1:5 ${quote("'")}`,
    `2:5 ${quote("'")}`,
  ]);
  assert.ok(errors("say Don't stop\nlet = 5\nexit").some((error) => error.startsWith("2:")));
});

test("quotes and invisible characters inside a text are part of it", () => {
  const source = 'say "Don\'t say “no”, ‘pet’…\u00a0\u200b"\nexit';
  assert.deepEqual(errors(source), []);
});

test("an invisible character is named, and the creator decides what belongs in its place", () => {
  const space = (name: string) =>
    `The space here is a ${name}, not a normal space. Delete it, and type a normal space if one belongs there.`;
  const lineBreak = (name: string) =>
    `The line break here is a ${name}, not a normal line break. Delete it, and press Enter if a new line belongs there.`;
  const other = (name: string) =>
    `An invisible character stands here, a ${name}. Delete it, and type a normal space if one belongs there.`;
  for (const [source, expected] of [
    ["let a\u00a0= 1\nexit", `1:6 ${space("no-break space (U+00A0)")}`],
    ["let a\u2003= 1\nexit", `1:6 ${space("special space (U+2003)")}`],
    // A row of them, also between normal spaces, as a page indents a line.
    ['\u00a0 \u00a0 \u00a0say "x"\nexit', `1:1 ${space("no-break space (U+00A0)")}`],
    ['\ufeffsay "a"\nexit', `1:1 ${other("byte order mark (U+FEFF)")}`],
    ['say "a"\u200b\nexit', `1:8 ${other("zero-width space (U+200B)")}`],
    ['say "a"\u0007\nexit', `1:8 ${other("special character (U+0007)")}`],
    // Meant as `not ice`, or as the name `notice`.
    ["let ice = true\nsay not\u200bice\nexit", `2:8 ${other("zero-width space (U+200B)")}`],
  ] as const)
    assert.deepEqual(errors(source), [expected], JSON.stringify(source));
  for (const [source, name] of [
    ['say "a"\u2028say "b"\nexit', "line separator (U+2028)"],
    ['say "a"\rexit', "carriage return (U+000D)"],
  ] as const)
    assert.equal(errors(source)[0], `1:8 ${lineBreak(name)}`, JSON.stringify(source));
  // The second carriage return belongs to the line's real end, where the physical newline is reported.
  const [first, second] = errors('say "${1\r\r\n+ 2}"\nexit');
  assert.equal(first, `1:9 ${lineBreak("carriage return (U+000D)")}`);
  assert.match(second!, /^1:10 /u);
});

test("a regex may hold every such sign, also where the parser finds it only after a first reading", () => {
  for (const sign of ["'", "“", "\u00a0", "\u200b", "\u2028", "\v"])
    for (const flags of ["", "i"]) {
      const source = `say prose /a${sign}b/${flags}\nexit`;
      assert.notEqual(compileSource(source).plan, null, JSON.stringify(source));
    }
});
