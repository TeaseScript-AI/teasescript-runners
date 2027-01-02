// A change of a value that no variable holds is lost with it, a compile error (V30 §16, TSV067, #2590): the core gives
// the error and its sentence (`changed-copy-messages.ts`); a speaker, a handle or external data on the way takes the
// change; an unknown of the program's own there leaves the candidate route by name.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource, compileSourceWithBackend } from "../../src/compiler.js";
import { DICT_PROPERTIES } from "../../src/dict-operations.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, coreOutcome } from "../../src/type-inference/core/backend.js";
import { checkedResult } from "../../src/type-inference/core/check-result/check-result.js";
import { baseStep } from "../../src/type-inference/core/projection-steps.js";
import type { TypeAnalysisBackend } from "../../src/type-inference/backend.js";
import { coreRequest } from "../helpers/type-core-analysis.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const OPTIONS = { globals: ["hostValue"] };
// (the candidate route past its syntax check, as the route reaches a program inside it)
const ROUTE: TypeAnalysisBackend = { name: "core", analyze: (request) => coreOutcome(request) };
const SPEAKER = 'speaker vera {\n    firstName: "Vera"\n    mood: "calm"\n}\n';
const OBJ = "let o = { n: 1 }\nfunction obj {\n    return o\n}\n";

/** Each TSV067 the core gives, as the text it reports at and its sentence. */
function coreErrors(source: string): [string, string][] {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  return checkedResult(analyseCore(request), request).diagnostics.flatMap((diagnostic) =>
    diagnostic.code === "TSV067" &&
    diagnostic.kind === "static" &&
    diagnostic.rule.rule === "changed-copy"
      ? [[source.slice(diagnostic.site.start, diagnostic.site.end), diagnostic.rule.message]]
      : [],
  );
}

/** Each TSV067 a compile gives, as the text it reports at and its sentence. */
function compiledErrors(source: string, backend?: TypeAnalysisBackend): [string, string][] {
  const result =
    backend === undefined
      ? compileSource(source, OPTIONS)
      : compileSourceWithBackend(source, OPTIONS, backend);
  assert.equal(result.plan, null, source);
  return result.diagnostics.flatMap((diagnostic) =>
    diagnostic.code === "TSV067"
      ? [
          [
            source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
            diagnostic.message,
          ],
        ]
      : [],
  );
}

const LOST = "This changes a copy that no variable holds";

test("a change of a value no variable holds is TSV067, with its sentence", () => {
  for (const [source, at, sentence] of [
    [
      "[1, 2][0] = 3\nexit\n",
      "[1, 2][0]",
      `${LOST}, so the change is lost. Store the value in a variable first, then change the variable.`,
    ],
    [
      "let d = dict{ a: [1] }\nd.values.add([5])\nexit\n",
      "d.values",
      `${LOST}: 'd.values' gives a new list each time, so the change is lost. Change the dict through its keys, as in 'd[key]'.`,
    ],
    // (a method's callee in parentheses)
    [
      "let d = dict{ a: [1] }\n(d.values.add)([5])\nexit\n",
      "d.values",
      `${LOST}: 'd.values' gives a new list each time, so the change is lost. Change the dict through its keys, as in 'd[key]'.`,
    ],
    // (a set at a store's path at this statement, though a later store puts host data there)
    [
      "let a = { first: { last: { random: set[{ n: 1 }] } } }\na.first.last.random.first.n = 2\na.first.last.random = hostValue\nexit\n",
      "a.first.last.random.first.n",
      `${LOST}: 'a.first.last.random.first' gives a copy of the member, so the change is lost. To change the set, replace the member: 'let member = a.first.last.random.first', 'a.first.last.random.remove(member)', then change 'member' and 'a.first.last.random.add(member)'.`,
    ],
  ] as const)
    assert.deepEqual(compiledErrors(source), [[at, sentence]], source);
  // (through the route, in parentheses: no plan, the error at the store's target)
  const call = `${OBJ}(obj()).n = 5\nexit\n`;
  assert.deepEqual(compiledErrors(call, ROUTE), [
    [
      "(obj()).n",
      `${LOST}: 'obj()' gives a new value each time, so the change is lost. Store it in a variable first, as in 'let o = obj()', then change 'o.n'.`,
    ],
  ]);
});

test("a change through an untyped function's result is TSV067 where the core knows the value", () => {
  const source = "let xs = [3, 1, 2]\nfunction g(p) {\n    return p\n}\ng(xs).sort()\nexit\n";
  const lost: [string, string][] = [
    [
      "g(xs)",
      "This changes a copy that no variable holds: 'g(...)' gives a new value each time, so the change is lost. Store it in a variable first, as in 'let value = g(...)', then change 'value'.",
    ],
  ];
  assert.deepEqual(coreErrors(source), lost);
  // (published as the core's raw answer: the same span and sentence)
  assert.deepEqual(compiledErrors(source), lost);
});

test("a speaker, a handle, a held property and a method's value in an expression keep their change", () => {
  for (const source of [
    `${SPEAKER}function selected {\n    return vera\n}\nselected().mood = "angry"\nexit\n`,
    'function line {\n    return say "hello"\n}\nline().text = "changed"\nexit\n',
  ])
    assert.deepEqual(coreErrors(source), [], source);
  // (the route plans them: an object's properties named as a dict's or a set's (#2847) hold their values)
  for (const source of [
    "let ov = { values: { n: 1 } }\nov.values.n = 2\nexit\n",
    "let a = { first: { last: { random: 1 } } }\na.first.last.random = 2\nexit\n",
    "let first = [1].removeFirst()\nexit\n",
  ])
    assert.notEqual(compileSourceWithBackend(source, OPTIONS, ROUTE).plan, null, source);
});

test("a change an unknown of the program's own may let land in a copy leaves the candidate route by name", () => {
  // (`two`'s result is unknown, its parameter taking two kinds: a speaker would take the change, a list would not)
  const source = `let o = { n: 1 }\nfunction two(p) {\n    let q = p\n    return q\n}\nlet early = two(1)\ntwo(o).n = 2\nexit\n`;
  assert.deepEqual(coreErrors(source), []);
  assert.throws(
    () => compileSourceWithBackend(source, OPTIONS, ROUTE),
    (error) =>
      error instanceof CandidateOutsideSlice &&
      error.what === "a change the analysis cannot show reaches a value a variable holds" &&
      error.site.start === source.indexOf("two(o).n"),
  );
});

test("a change of a value that can only be null leaves the candidate route by name where the analysis does not report it", () => {
  for (const [source, at] of [
    // (a warning elsewhere in the statement leaves the store refused)
    ["function nothing {\n    return null\n}\nnothing().n = hostValue + 1\nexit\n", "nothing().n"],
  ] as const)
    assert.throws(
      () => compileSourceWithBackend(source, OPTIONS, ROUTE),
      (error) =>
        error instanceof CandidateOutsideSlice &&
        error.what === "a change of a value that can only be null" &&
        error.site.start === source.indexOf(at),
      source,
    );
  // (a null a variable's property holds: the analysis's TSV043)
  const held = compileSourceWithBackend(
    "let x = { values: null }\nx.values.n = 2\nexit\n",
    OPTIONS,
    ROUTE,
  );
  assert.deepEqual(
    held.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSV043"],
  );
  // (#4142: a changing method's call on a null no name holds: the analysis's TSV043 at the call stands)
  assert.deepEqual(
    compileSourceWithBackend("(null).sort()\nexit\n", OPTIONS, ROUTE).diagnostics.map(
      (d) => d.code,
    ),
    ["TSV043"],
  );
  // (an error inside the changed value: the analysis's answer stands, the change is not refused)
  const inside = compileSourceWithBackend('[null][1 * "a"].n = 1\nexit\n', OPTIONS, ROUTE);
  assert.deepEqual(
    inside.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSV043"],
  );
});

// (#6567: each list a dict's property gives, by the step the resolver gives it; for an add and a store into the values
// copy, the read after it is wrong where the change reaches the source; `X` is the owner)
const COPIES: Readonly<
  Record<string, { source: string; add: string; store: string; read: string }>
> = {
  values: {
    source: "dict{ a: [1] }",
    add: ".add([2.5])",
    store: "[0] = [2.5]",
    read: 'let r: list[integer] = X["a"]',
  },
  keys: {
    source: "dict{ a: [1] }",
    add: '.add("b")',
    store: '[0] = "b"',
    read: "let r: integer = X.length",
  },
};

test("a change through a dict's values or keys is TSV067 alone, and its dict keeps its type", () => {
  const steps = Object.keys(DICT_PROPERTIES).filter((name) =>
    ["values", "keys"].includes(baseStep({ property: name }).op),
  );
  assert.deepEqual(Object.keys(COPIES).sort(), steps.sort());
  const roots: readonly [string, (source: string) => string, string][] = [
    ["a name", (source) => `let x = ${source}`, "x"],
    ["a property", (source) => `let o = { p: ${source} }`, "o.p"],
    ["an element", (source) => `let l = [${source}]`, "l[0]"],
    ["a name in a function body", (source) => `let x = ${source}`, "x"],
  ];
  for (const [step, copy] of Object.entries(COPIES))
    for (const [change, tail] of [
      ["an add", copy.add],
      ["a removal", ".clear()"],
      ["a store below", copy.store],
    ] as const)
      for (const [root, start, owner] of roots) {
        const line = `${owner}.${step}${tail}`;
        const body = root.endsWith("body") ? `function g {\n    ${line}\n}\ng()` : line;
        const source = `${start(copy.source)}\n${body}\n${copy.read.replace("X", owner)}\nexit\n`;
        const result = compileSource(source, OPTIONS);
        const at =
          change === "a store below" ? line.slice(0, line.indexOf(" =")) : `${owner}.${step}`;
        assert.equal(result.plan, null, `${step}, ${change}, ${root}`);
        assert.deepEqual(
          result.diagnostics.map((diagnostic) => [
            diagnostic.code,
            source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
          ]),
          [["TSV067", at]],
          `${step}, ${change}, ${root}`,
        );
      }
});
