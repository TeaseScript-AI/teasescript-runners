import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";
import { COMMANDS, commandFacts, isAsk, RESERVED_WORDS } from "../../src/language-facts.js";
import { parse } from "../../src/parser.js";

// A `say`'s pacing on the line below its comma (V30 §1, #5634).

/** The program without its places. */
function shape(source: string): string {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, [], source);
  return JSON.stringify(program, (key, value: unknown) =>
    /span$/iu.test(key) ? undefined : value,
  );
}

function found(source: string, wanted: "error" | "warning" = "error"): string[] {
  return compileSource(source).diagnostics.flatMap(({ severity, code, span, message }) =>
    severity === wanted
      ? [`${code} ${span.start.line + 1}:${span.start.column + 1} ${message}`]
      : [],
  );
}

test("a value that fills the line below a say's comma is its pacing, as on one line", () => {
  for (const source of [
    'say "a",\n  2 s',
    'say """\n  a\n  """,\n  instant',
    // The words `prose` and `skippable` are names here only when the pacing below them is read.
    "say prose,\n  2 s",
    "say skippable,\n  instant",
    'let line = say "a",\n  spans.random()',
    'if ready { say "a",\n  2 s }',
    'let all = [say "a",\n  2 s, 3]',
  ])
    assert.equal(shape(source), shape(source.replace(/,\n +/u, ", ")), source);
  assert.equal(shape('say "a", // slowly\n\n  1 s +\n  2 s'), shape('say "a", 1 s + 2 s'));
});

test("a statement below a say's comma stays one, and the comma misses its pacing", () => {
  // Parentheses after a word give it the form of a call, which could be a pacing.
  const words = [
    ...Object.entries(RESERVED_WORDS).flatMap(([word, { statement }]) =>
      statement === null ? [] : [word],
    ),
    ...Object.keys(COMMANDS).filter(
      (word) => commandFacts(word)?.statement !== undefined || isAsk(word),
    ),
  ];
  for (const line of ["score = 5", ...words.map((word) => `${word} (2 s)`)]) {
    const [missing] = parse(`say "a",\n${line}`).diagnostics;
    assert.deepEqual(
      [missing?.code, missing?.message, missing?.span.start.line, missing?.span.start.column],
      ["TSP012", "Expected a pacing value after ','.", 0, 8],
      line,
    );
  }
});

test("a pacing that gives nothing is an error that names its comma, and the line it ends", () => {
  const nothing = "the say's pacing, but it gives nothing. A pacing is a duration such as '3 s'.";
  const below = `The comma that ends line 2 makes this ${nothing}`;
  const beside = `The comma before this makes it ${nothing}`;
  const music = 'let m = playAudio async "a.mp3"\n';
  for (const [source, place, message] of [
    [`${music}say "a",\nm.stop()`, "3:1", below],
    ['let xs = ["a"]\nsay "a", // b, c\n\nxs.add("b")', "4:1", below],
    ['function f(n) { say n }\nlet line = say "a",\nf(3)', "3:1", below],
    [`${music}say "a", m.stop()`, "2:10", beside],
    ['let all = [say "a", null]', "1:21", beside],
    // In parentheses the comma may start a line.
    [`${music}say ("a",\nm.stop())`, "3:1", beside],
  ] as const)
    assert.deepEqual(found(`${source}\nexit\n`), [`TSV043 ${place} ${message}`], source);
  // Only handles have a `stop`. Nothing calls this function, so it is a warning, which says so behind the sentence.
  const [uncalled] = found('function f(t) {\nsay "a",\nt.stop()\n}\nexit\n', "warning");
  assert.ok(uncalled?.startsWith(`TSV043 3:1 ${below}`), uncalled);
});

test("a pacing that gives a duration, or may give one, is no error", () => {
  for (const source of [
    'function f { return 1 s }\nsay "a",\nf()',
    'let t = timer async 5 s { exit }\nsay "a", t.remaining',
    // Of unknown type, as nothing calls it: a handle's `remove` gives nothing, but a dict's gives the duration.
    'function f(d) { say "a", d.remove("k") }',
    'let p = null\nsay "a", p otherwise 2 s',
    // What an untyped parameter holds is its callers' to say, and the run's to check.
    'function f(p) { say "a", p }\nif askBoolean "?" { f(null) }',
  ])
    assert.deepEqual(
      compileSource(`${source}\nexit\n`).diagnostics.filter(
        ({ severity, code }) => severity === "error" || code === "TSV043",
      ),
      [],
      source,
    );
});
