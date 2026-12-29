// A text's or a collection's length in a literal copied whole into a place on the candidate route (#4593): a whole
// number, checked where the copy meets the place (V30 §12).

import assert from "node:assert/strict";
import test from "node:test";

import {
  assertRuns,
  candidate,
  inBothOrders,
  sited,
} from "../../helpers/type-core/type-core-candidate-setup.js";

/** The lines that make an owner `w` of a measured kind, besides the issue's written list. */
const OWNERS: readonly string[] = [
  "let w: string = hostValue\n",
  "let w: set = hostValue\n",
  "let w: dict = hostValue\n",
  "let w = [1, 2]\n",
  // (an owner that is `null` gives no length: its other kinds decide)
  'let w: string? = "ab"\n',
];

/** `w.length` in `a`, copied whole into `c`, whose `p` the literal `decided` decides. */
const meeting = (head: string, decided: string): string =>
  `${head}let a = {p: w.length}\nlet b = {p: ${decided}}\nlet c = b\nc = a\nsay "AFTER"\nexit\n`;

function compiled(source: string): { readonly errors: string[]; readonly planned: boolean } {
  return inBothOrders(() => {
    const result = candidate(source);
    return {
      errors: sited(result).filter((d) => d.startsWith("error")),
      planned: result.plan !== null,
    };
  });
}

test("a length copied whole into a part a text decided is a compile error at the copy", () => {
  const sources = [
    ...OWNERS.map((head) => meeting(head, '"text"')),
    // the issue's source: copies of the written list beside it
    'let w: list = hostValue\nlet w0 = w\nlet w1 = w0\nlet a = {p: w.length}\nlet b = {p: "text"}\nlet c = b\nc = a\nexit\n',
    // a written list a parameter without a type fills
    'function f(v) {\n    let w: list = v\n    let a = {p: w.length}\n    let b = {p: "text"}\n    let c = b\n    c = a\n}\nf([1])\nf([2])\nexit\n',
    'let w: list = hostValue\nlet a = {q: {p: w.length}}\nlet b = {q: {p: "text"}}\nlet c = b\nc = a\nexit\n',
  ];
  for (const source of sources)
    assert.deepEqual(
      compiled(source),
      { errors: [`error TSV041@${source.lastIndexOf("c = a") + 4}`], planned: false },
      source,
    );
});

test("a length copied whole into a part a whole number decided plans and runs on", () => {
  const source = meeting("let w: list = hostValue\n", "1");
  const { plan, diagnostics } = inBothOrders(() => {
    const result = candidate(source);
    return { plan: result.plan, diagnostics: sited(result) };
  });
  assert.ok(plan !== null);
  assert.ok(!diagnostics.some((d) => d.startsWith("error")));
  assertRuns(plan, source, ["AFTER"], [[{ kind: "list", items: [1] }, null]]);
});

test("an object's own length property is its value, not a measured length", () => {
  // V30 §12: o.length holds the object {q: "x"}; its q meets c.p.q, decided a whole number
  const source =
    'let o = {length: {q: "x"}}\nlet a = {p: o.length}\nlet b = {p: {q: 1}}\nlet c = b\nc = a\nexit\n';
  assert.deepEqual(compiled(source), {
    errors: [`error TSV041@${source.lastIndexOf("c = a") + 4}`],
    planned: false,
  });
});
