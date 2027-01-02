// What a creator reads where the checker knows the cause: the types a value has, the call that sorted a list,
// the form a list is written in, and that saved data may hold any type (#8079).

import assert from "node:assert/strict";
import test from "node:test";
import { compileSource } from "../../../src/compiler.js";
import {
  main,
  OUTSIDE_PROPERTY,
  reported,
} from "../../helpers/type-core/type-core-messages-setup.js";

/** Checks that a diagnostic of each script holds its sentence, and that none holds a text named after `never`. */
function check(rows: readonly (readonly [source: string, says: string, never?: string])[]): void {
  for (const [source, says, never] of rows) {
    const messages = reported(main(`${source}\nexit`)).map(({ message }) => message);
    const all = `${source}\n${messages.join("\n")}`;
    assert.ok(
      messages.some((message) => message.includes(says)),
      `${all}\nlacks: ${says}`,
    );
    if (never !== undefined) assert.ok(!all.includes(never), `${all}\nholds: ${never}`);
  }
}

const TEXT = 'let t = "a1"\n';
const FALLBACK = "with 'otherwise'";

test("a condition that is text or null, never true or false, is compared with null (#7877)", () => {
  check([
    [
      `${TEXT}if t.find(/a/) { say "x" }`,
      "'t.find(/a/)' can be text (string) or null here, but never true or false (boolean). Compare it with null instead, as in 't.find(/a/) != null'.",
      FALLBACK,
    ],
    // (beside `not`, the comparison needs its parentheses)
    [
      `${TEXT}if not t.find(/a/) { say "x" }`,
      "Compare it with null after the 'not', as in '(t.find(/a/) != null)'.",
      FALLBACK,
    ],
    // (beside `or` the value may be meant as a fallback's, which `otherwise` gives)
    [`${TEXT}let hit = t.find(/a/) or "0"`, FALLBACK, "Compare it with null"],
    // (a comment would be lost in the advice: words)
    [`${TEXT}if t.find(/* a */ /a/) { say "x" }`, "Compare it with null instead.", FALLBACK],
    // (one that may be true or false keeps its null check)
    [
      'let v: boolean? = load("v", default: null)\nif v { say "x" }',
      "or give a fallback, as in 'v otherwise false'.",
      "Compare it with null",
    ],
    [
      'let v: boolean | string | null = load("v", default: null)\nif v { say "x" }',
      "'v' must be checked for null",
      "Compare it with null",
    ],
  ]);
});

test("a list that its own method made null is told which call did (V30 §16, #7879)", () => {
  const list = 'let l = ["b", "a"]\n';
  const cause = "gives null, as the sort method changes the list it is called on.";
  check([
    [
      `${list}l = l.sort()\nsay l[0]`,
      `'l' is null here, so it has no elements. 'l.sort()' on line 2 ${cause}`,
    ],
    [`${list}l = l.sort()\nfor x in l { say x }`, `but 'l' is null. 'l.sort()' on line 2 ${cause}`],
    [`${list}say l.sort()[0]`, `'l.sort()' ${cause}`],
    // (dicts have this method too)
    [
      'let d = dict { "b": 1 }\nlet r = d.clear()\nsay r.length',
      "'d.clear()' on line 2 gives null, as the clear method changes what it is called on.",
    ],
    // (a dict has no such method: its own error at the call says so)
    [
      'let d = dict { "b": 1 }\nfor x in d.sort() { say x }',
      "A dict has no method 'sort'",
      "changes the list",
    ],
    // (of two stores the null keeps the first, which may not be the one that ran; so do a function's returns)
    [
      `${list}let r = l.sort()\nif l.length > 1 { r = l.reverse() }\nsay r[0]`,
      "Give 'r' a value first.",
      "changes the list",
    ],
    [
      `${list}let k = ["d"]\nfunction which(i) {\nif i > 1 { return l.sort() }\nreturn k.sort()\n}\nsay which(1)[0]`,
      "Give 'which(1)' a value first.",
      "changes the list",
    ],
  ]);
});

test("a key or a range's end that may be null takes no advice from the message around it (#8821)", () => {
  // (through the whole compile: the analysis alone does not give the warning for the null)
  for (const [body, says] of [
    [
      "let v: integer = load k, default: null",
      "Otherwise, give the load a default that is a whole number (integer), such as 'default: 0'.",
    ],
    [
      "say g(1..e).length",
      "as in 'if value != null { say value.length }', or give a fallback, as in '(g(1..e) otherwise \"\")'.",
    ],
    [
      "let l = [1..2]\nfor x in l.add(1..e) { say x }",
      "'l.add(1..e)' gives null, as the add method changes the list or set it is called on.",
    ],
  ] as const) {
    const source = `function g(r): string? { return "x" }\nfunction f(k: string?, e: integer?) {\n${body}\n}\nf("a", 3)\nexit`;
    const messages = compileSource(source).diagnostics.map(({ message }) => message);
    const all = `${source}\n${messages.join("\n")}`;
    assert.ok(
      messages.some((message) => message.includes(" may be null here. A ")),
      all,
    );
    assert.ok(
      messages.some((message) => message.includes(says)),
      `${all}\nlacks: ${says}`,
    );
  }
});

test("a form field's options of two types are not told to declare a type (V30 §20, #7878)", () => {
  const form = (field: string): string => `let a = askForm "Q", fields: { c: ${field} }`;
  check([
    [
      form('["x", 5]'),
      "This list mixes text (string) and a whole number (integer), but the options of a form field share one type. If the answer should be text, write them all as text, or write each as an object",
      "declare",
    ],
    // (what a descriptor's options may be hangs on its start and its type)
    [form('{ options: ["x", 5] }'), "share one type. Use values of one type in it.", "declare"],
    [
      form('{ value: 1, note: ["x", 5] }'),
      "To allow both, declare it as 'list[string | integer]'.",
    ],
  ]);
});

test("a property of saved data is told that its type is open too, once (#5691)", () => {
  const rows = (body: string): string =>
    `let rows = load("s", default: [])\nfor entry in rows { ${body} }`;
  const open = OUTSIDE_PROPERTY("entry", "v");
  check([
    [rows("say floor(entry.v)"), open],
    // (the operand's own warning says it)
    [
      rows("say entry.v + 1"),
      "'+' needs a number, but 'entry.v' may be a value of another type",
      open,
    ],
  ]);
});
