import assert from "node:assert/strict";
import test from "node:test";

import { compileSource, parse } from "../../src/index.js";
import { Parser } from "../../src/parser.js";

// A statement word whose first letter a phone made a capital (#8114, step 2d).

/** The errors of `source`: each its code, its line and column from 1, and whether it is about a capital. */
function errorsOf(source: string): string[] {
  return compileSource(source)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ code, message, span: { start } }) => {
      const capital = message.includes("starts with a small letter") ? " capital" : "";
      return `${code} ${start.line + 1}:${start.column + 1}${capital}`;
    });
}

test("each word with a capital gets one error, and the script reads as with small letters", () => {
  // A `^` stands before each letter that is a capital in the script.
  const marked = `^function check(x) {
  ^if (x > 3) {
    ^return "big"
  } ^else ^if x > 2 { ^return "mid" } ^else if x > 1 { ^return "low" }
  ^else
  {
    ^return "small"
  }
}
^label start
^const limit = 4
^repeat (2) { ^say check(limit) }
let answer = askText "Go on?"
^switch answer {
  ^case "yes" { ^wait 2 s }
  ^default {
    ^showImage "a.jpg"
  }
}
^say "The end" // of the script
^exit`;
  const small = marked.replaceAll("^", "");
  const written = marked.replace(/\^(\w)/g, (_, letter: string) => letter.toUpperCase());
  const expected = [...marked.matchAll(/\^(\w+)/g)].map(({ 1: word = "", index }, before) => [
    index - before,
    `TeaseScript's own word '${word}' starts with a small letter, not a capital.`,
  ]);
  assert.deepEqual(errorsOf(small), []);
  const { program, diagnostics } = parse(written);
  assert.deepEqual(
    diagnostics.map(({ span, message }) => [span.start.offset, message]),
    expected,
  );
  assert.deepEqual(program, parse(small).program);
});

test("another mistake beside a word with a capital keeps its own error", () => {
  for (const [source, ...errors] of [
    ['Say "Hello\nexit', "TSL003 1:5", "TSP001 1:1 capital"],
    ["let x = 1\nIf x = 3 { exit }", "TSP001 2:1 capital", "TSP018 2:6"],
    // A regex that the parser finds, not the lexer.
    ["say prose /a+/\nExit", "TSP001 2:1 capital"],
    // A label is no name that a line can start with.
    ["goto Exit\nlabel Exit\nExit\nlet = 5", "TSP001 3:1 capital", "TSP013 4:5"],
    ['Let names = [\n  "a",\n  "b",\n]\nexit', "TSP001 1:1 capital", "TSP012 4:1"],
    // The block inside the `say` ends the trial of `Let`, not the reading.
    [
      'Let a = say showPermanentButton "Stop" { say "b" }\nlet = 5\nexit',
      "TSP001 1:1 capital",
      "TSP013 2:5",
    ],
    // A value on the line below a `:` is no block, so the mistake on its own line keeps the word.
    ['Let a = [1 +, { b:\n  say "b" }]\nexit', "TSP001 1:1", "TSP002 2:11"],
    // A mistake that recovery skips over keeps the word of its head, whatever stands above it.
    ["Function f(= 2) { exit }\nExit", "TSP001 1:1", "TSP001 2:1 capital"],
    [
      "Switch {\nSwitch {\nFunction f(= 2) { exit }\nExit",
      "TSP001 1:1",
      "TSP001 2:1",
      "TSP001 3:1",
      "TSP001 4:1 capital",
    ],
    ["v0[] = 5\nExit", "TSP012 1:4", "TSP001 2:1 capital"],
    // Nothing is skipped before the block.
    ["If [askChoice prefill: 5] { exit }", "TSP001 1:1 capital", "TSP030 1:15"],
    // Both mistakes in the block, which the trial of `Say` as a name reads first.
    [
      "Say(timer 5 s {\n  let = 5\n  let = 6\n})\nExit",
      "TSP001 1:1 capital",
      "TSP013 2:7",
      "TSP013 3:7",
      "TSP001 5:1 capital",
    ],
    ["if true { exit }\nElse:\n  exit", "TSP001 2:1 capital", "TSP018 2:5"],
    // The sentence holds also for a name of the script whose declaration the parser does not reach.
    [
      "Wait 2 s\nSay /[/*]/\nfunction /* delay */ Wait(t) { wait t }\nexit",
      "TSP001 1:1 capital",
      "TSP017 3:30",
      "TSP016 2:1",
      "TSP002 3:30",
    ],
  ] as const)
    assert.deepEqual(errorsOf(source), errors, source);
});

test("a name with a capital and a line of text keep their reading", () => {
  const names =
    'function Say(text) { say text }\nlet Wait = 5\nlet Exit = 6\nSay("a")\nWait = 6\nlet all = [\n  Wait,\n  Exit\n]\n';
  for (const [source, ...errors] of [
    [`${names}exit`],
    [`${names}Say "a"\nlet = 5\nEnd`, "TSP001 10:1", "TSP013 11:5", "TSP001 12:1 capital"],
    ['Say("a")\nlet = 5\nexit', "TSP013 2:5"],
    // A list of names from elsewhere that lost a comma.
    ["let all = [\n  Wait\n  Exit\n]\nexit", "TSP017 2:7", "TSP001 3:3", "TSP001 4:1"],
    ["Wait for me\nExit", "TSP001 1:1", "TSP001 2:1 capital"],
    ["Exit the room\nexit", "TSP001 1:1"],
    ["Let me =\nexit", "TSP001 1:1"],
    ["Switch 1 { Case 1 foo }\nExit", "TSP001 1:1", "TSP001 2:1 capital"],
    ["if true { exit }\nElse(5)\nElse = 5\nlet = 5", "TSP013 4:5"],
    ['if true { exit }\nElse say "b"', "TSP001 2:1"],
    // A regex that the first answer does not have, and one below a word that is read.
    ["Say /a+/\nExit", "TSL009 1:8", "TSP001 2:1 capital"],
    ["If true { say prose /a+/ }\nExit", "TSL009 1:24", "TSP001 1:1", "TSP001 2:1"],
    ['if true { exit } else\nIf("a")\nexit', "TSP018 2:1"],
    ['switch 1 {\n  Case("a")\n}\nExit', "TSP038 2:3", "TSP001 4:1 capital"],
  ] as const)
    assert.deepEqual(errorsOf(source), errors, source);
});

test("twice the words with a capital cost about twice the work, right or with another mistake", () => {
  const { parseProgram } = Parser.prototype;
  let reads = 0;
  // Every token that a parser takes or looks at, so that a walk along the line counts too.
  Parser.prototype.parseProgram = function (this: Parser) {
    const { tokens } = this;
    const counted = [...tokens];
    const count = (index: number) => {
      reads += 1;
      return tokens[index];
    };
    for (const index of tokens.keys())
      Object.defineProperty(counted, index, { get: () => count(index) });
    Object.defineProperty(this, "tokens", { value: counted });
    return parseProgram.call(this);
  };
  const readsOf = (source: string) => {
    reads = 0;
    parse(source);
    return reads;
  };
  try {
    for (const [name, script] of Object.entries({
      "clauses on a line": (count: number) => `switch 1 { ${"Case 1 { exit } ".repeat(count)}}`,
      "clauses without a block": (count: number) => `switch 1 { ${"Case 1 ".repeat(count)}}`,
      "statements with another mistake": (count: number) =>
        `switch 1 { ${"case 1 { Goto a b } ".repeat(count)}}`,
      "braces that nest": (count: number) => "Switch {\n".repeat(count) + "}\n".repeat(count),
      "texts with a mistake inside": (count: number) =>
        `switch 1 { ${'Default("a ${= 1 { exit } '.repeat(count)}}`,
    })) {
      const ratio = readsOf(script(128)) / readsOf(script(64));
      assert.ok(ratio < 2.3, `${name}: ${ratio.toFixed(2)} times the work for twice the words`);
    }
  } finally {
    Parser.prototype.parseProgram = parseProgram;
  }
});
