import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function errors(script: string, globals: readonly string[] = []): string[] {
  return compileSource(`${script}\nexit`, { globals }).diagnostics.map(({ message }) => message);
}

test("a use outside the block, loop or function of a variable says where that variable is declared", () => {
  const where =
    "'mood' is declared on line 1, and only the block, loop or function around it knows it.";
  for (const script of [
    'if true { let mood = 1 }\nsay "${mood}"',
    'function greet(mood) { wait 1 s }\nsay "${mood}"',
    'for mood in [1] { wait 1 s }\nsay "${mood}"',
    'for key, mood in dict { "a": 1 } { wait 1 s }\nsay "${mood}"',
  ])
    assert.deepEqual(errors(script), [`Unknown variable 'mood'. ${where}`], script);
  const [store] = errors("if true { let mood = 1 }\nmood = 2");
  assert.ok(
    store!.startsWith(
      `Cannot assign to unknown variable 'mood'. ${where} For a new variable, write 'let'`,
    ),
  );
});

test("a use above the declaration, or in its own start value, says what knows the variable", () => {
  const knows = "Only what stands below its declaration knows it.";
  assert.deepEqual(errors('if true { say "${mood}" }\nlet mood = 1'), [
    `Unknown variable 'mood'. 'mood' is declared on line 2, below this line. ${knows}`,
  ]);
  assert.deepEqual(errors('if true {\n  say "${mood}"\n  let mood = 1\n}'), [
    `Unknown variable 'mood'. 'mood' is declared on line 3, below this line. ${knows}`,
  ]);
  assert.deepEqual(errors("let mood = mood + 1"), [
    `Unknown variable 'mood'. 'mood' is declared on this line. ${knows}`,
  ]);
});

test("a name with several declarations, or refused, or used in a default, names no line", () => {
  for (const script of [
    'if true { let mood = 1 }\nif true { let mood = 2 }\nsay "${mood}"',
    "function f(a = mood, mood = 1) { wait 1 s }",
  ])
    assert.equal(errors(script).at(-1), "Unknown variable 'mood'.", script);
  assert.match(
    errors("if true { let round = 1 }\nround = 2").at(-1)!,
    /^Cannot assign to unknown variable 'round'\. 'round' is a protected TeaseScript name/,
  );
});

test("a declaration that takes a name in use says where that name is declared", () => {
  const change =
    "To give it another value, leave out 'let'. For a second variable, choose another name.";
  for (const [first, second, says] of [
    // The line of the declaration in reach, not of the first with that name.
    ["if true { let top = 1 }\nlet top = 2", "let top = 3", `on line 2. ${change}`],
    ["function f(top) {", "let top = 2 }", `on line 1. ${change}`],
    ['for key, top in dict { "a": 1 } {', "let top = 2 }", `on line 1. ${change}`],
    ["for top in [1] {", "let top = 2 }", `on line 1. ${change}`],
    ["let top = 1", "let top: integer = 2", "on line 1. Choose another name."],
    ["let top = 1", "const top = 2", "on line 1. Choose another name."],
    ["const top = 1", "let top = 2", "on line 1. Choose another name."],
    ["function top { wait 1 s }", "let top = 2", "on line 1. Choose another name."],
    ["let top = 1", "for top in [1] { wait 1 s }", "on line 1. Choose another name."],
    ["let top = 1", "function f(top) { wait 1 s }", "on line 1. Choose another name."],
  ] as const)
    assert.ok(
      errors(`${first}\n${second}`).includes(`'top' is already declared ${says}`),
      `${first}\n${second}`,
    );
  assert.deepEqual(errors("let level = 1", ["level"]), [
    "Declaration 'level' duplicates a visible name.",
  ]);
});
