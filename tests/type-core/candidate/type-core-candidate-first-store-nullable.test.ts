// A read of one family, with or without a `null`, on the candidate route (#3972): a first store of a function's result
// that may be `null` beside one family is decided by that family (ADR 0021 rules 1.1, 1.5, 1.6 and 2.1), so a later
// store of another kind is the compile error at that store, with no plan; the `null` stays possible, and an unknown
// kind, a second family or a call in unreachable code decides nothing.

import assert from "node:assert/strict";
import test from "node:test";

import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";

const GLOBALS = ["hostValue"];

/** A row: its source, and the route's errors as `code «site»`, written from the rules above before any engine ran. */
type Row = readonly [name: string, source: string, errors: readonly string[]];

const ROWS: readonly Row[] = [
  // an untyped function's result, text or `null`
  [
    "a choice returned",
    'function f {\n  return askChoice ["a", null]\n}\nlet p = f()\np = 1',
    ["TSV041 «1»"],
  ],
  [
    "a choice returned, with a fallback",
    'function f {\n  return askChoice ["a", null]\n}\nlet p = f() otherwise "fallback"\np = 1',
    ["TSV041 «1»"],
  ],
  ["a photo returned", "function f {\n  return takePhoto()\n}\nlet p = f()\np = 1", ["TSV041 «1»"]],
  [
    "text, or null where the body ends without a return",
    'function f(b) {\n  if b {\n    return "a"\n  }\n}\nlet p = f(true)\np = 1',
    ["TSV041 «1»"],
  ],
  // (a whole number and a number are one family, rule 2.1)
  [
    "a whole number, a number or null",
    "function f(mode: integer) {\n  if mode == 0 {\n    return null\n  }\n  if mode == 1 {\n    return 8\n  }\n  return 4.5\n}\nlet r = f(hostValue)\nr = false",
    ["TSV041 «false»"],
  ],
  // (with or without a `null`: a result that can be a non-whole number is a `number`, rule 1.2)
  [
    "a whole number or a number",
    "function f(mode: integer) {\n  if mode == 1 {\n    return 8\n  }\n  return 4.5\n}\nlet r = f(hostValue)\nr = false",
    ["TSV041 «false»"],
  ],
  // (AD-3: unreachable code drops flow facts, and a call there binds nothing, so a family through it decides nothing,
  // as one kind through it does; before the `exit`, the same lines decide)
  [
    "a family through a call after an exit",
    "function f {\n  return 4.5\n}\nexit\nlet p = 8\nif hostValue == 1 {\n  p = f()\n}\nlet q = p\nq = false",
    [],
  ],
  [
    "a family through a call before the exit",
    "function f {\n  return 4.5\n}\nlet p = 8\nif hostValue == 1 {\n  p = f()\n}\nlet q = p\nq = false",
    ["TSV041 «false»"],
  ],
  // the controls, which keep their answers
  [
    "a written optional result",
    "function f: string? {\n  return takePhoto()\n}\nlet p = f()\np = 1",
    ["TSV041 «1»"],
  ],
  [
    "a literal fallback",
    'let c = askChoice ["a", null]\nlet q = c otherwise "b"\nq = 8',
    ["TSV041 «8»"],
  ],
  // (a result that may be outside data decides nothing, rule 1.7: the later store decides, and a fallback beside it is
  // of no known other type, so it is checked where it stands in)
  [
    "text or outside data returned",
    'function f(b) {\n  if b {\n    return "a"\n  }\n  return hostValue\n}\nlet p = f(true)\np = 1',
    [],
  ],
  [
    "text or outside data returned, with a fallback of another kind",
    'function f(b) {\n  if b {\n    return "a"\n  }\n  return hostValue\n}\nsay f(true) otherwise false',
    [],
  ],
];

for (const [name, body, errors] of ROWS)
  test(`a read of one family, with or without a null, decides as that family: ${name}`, () => {
    const source = `${body}\nexit\n`;
    for (const mode of HELD_MODES) {
      const compiled = mode.run(() => publishedRoute([{ path: "main.tease", source }], GLOBALS));
      const found = compiled.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => `${d.code} «${source.slice(d.span.start.offset, d.span.end.offset)}»`);
      assert.deepEqual(found, errors, `${name}, ${mode.name}`);
      assert.equal(compiled.plan === null, errors.length > 0, `${name}, ${mode.name}: plan`);
    }
  });

/** A row: its source and its one error's message, written from the rules each names. */
type Message = readonly [name: string, source: string, message: string];

const TEXT_OR_NULL = 'function f(b) {\n  if b {\n    return "red"\n  }\n}\n';

const MESSAGES: readonly Message[] = [
  // (rule 1.1: the error suggests the written union that takes every kind the value may have, its `null` included,
  // which a written union takes only where it names it)
  [
    "a written place",
    'function f {\n  return askChoice ["a", null]\n}\nlet n: integer = f()',
    `'n' is declared as a whole number (integer), so it cannot take text (string) or null. To allow both, put the type before '=' in the declaration, as in ': integer | string | null'.`,
  ],
  [
    "a place a whole number decided",
    `${TEXT_OR_NULL}let p = 8\np = f(true)`,
    `'p' holds a whole number (integer) since line 6, so it cannot take text (string) or null. To allow both, put the type before '=' in the declaration, as in ': integer | string | null'.`,
  ],
  [
    "a written result of two families",
    'function f(b): string | boolean {\n  if b {\n    return "red"\n  }\n  return false\n}\nlet p: integer = f(true)',
    `'p' is declared as a whole number (integer), so it cannot take text (string) or true or false (boolean). To allow both, put the type before '=' in the declaration, as in ': integer | string | boolean'.`,
  ],
  // (rule 1.9: a value that may be `null`, not one that is, where its non-null type is required: the error names the
  // check)
  [
    "a whole number or null into a written whole number",
    "function f(b) {\n  if b {\n    return 8\n  }\n}\nlet n: integer = f(true)",
    `'f(true)' must be checked for null before it is used here: 'f' on line 6 can give null. Keep the value in a new variable and check that it is not null first, or give a fallback, as in 'f(true) otherwise 0'.`,
  ],
];

for (const [name, body, message] of MESSAGES)
  test(`a store's misfit error names what the value may be: ${name}`, () => {
    const source = `${body}\nexit\n`;
    const compiled = publishedRoute([{ path: "main.tease", source }], GLOBALS);
    assert.deepEqual(
      compiled.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
      [message],
    );
  });

test("the union a decided place's error suggests takes both of the function's results", () => {
  const source = `${TEXT_OR_NULL}let p: integer | string | null = 8\np = f(hostValue == 1)\nsay p\nexit\n`;
  const compiled = publishedRoute([{ path: "main.tease", source }], GLOBALS);
  assert.deepEqual(compiled.diagnostics, []);
  const plan = compiled.plan;
  assert.ok(plan !== null && plan !== "outside");
  for (const [hostValue, said] of [
    [1, "red"],
    [0, "null"],
  ] as const)
    assert.deepEqual(
      runGlobals(plan, { hostValue }).said.map(({ text }) => text),
      [said],
    );
});
