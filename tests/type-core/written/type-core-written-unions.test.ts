// V30 §13's union rule (ADR 0029 decision 1): its examples, and at every place and depth one compile error at the
// written type naming a union that holds a whole collection beside `object` or a program-control type.

import assert from "node:assert/strict";
import test from "node:test";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import { analyseCore, coreResult } from "../../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { type CoreAnalysisRequest } from "../../../src/type-inference/core/program.js";
import { coreRecord, type WrittenTypeError } from "../../../src/type-inference/core/result.js";
import { withoutSharing } from "../../../src/type-inference/core/sharing.js";
import { syntaxRefusals } from "../../../src/type-inference/core/slice-syntax.js";
import { writtenTypeErrors } from "../../../src/type-inference/core/written.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import {
  TAKING_PLACEMENTS,
  UNION_RULE_MATRIX,
} from "../../helpers/type-core/written/type-core-written-unions.js";
import { inBothOrders, GLOBALS } from "../../helpers/type-core/written/type-core-written-setup.js";

/** A written type's error as `written-type start:end union start:end suggests …` (`WrittenTypeError`). */
const errorText = (found: WrittenTypeError): string =>
  `written-type ${found.site.start}:${found.site.end} union ${found.union.start}:${found.union.end} ` +
  `suggests ${found.suggestion}`;

/** A request's outcome and every diagnostic, sorted, each `class kind start:end`; a written type's `errorText`. */
function writtenErrors(request: CoreAnalysisRequest) {
  const answers = analyseCore(request);
  return {
    outcome: answers.outcome,
    diagnostics: answers.diagnostics
      .map((found) =>
        found.kind === "written-type"
          ? errorText(found)
          : `${found.class} ${found.kind} ${found.site.start}:${found.site.end}`,
      )
      .sort(),
  };
}

/** A single-file request (no binding ids, unlike `prepare`). */
function requestOf(source: string): CoreAnalysisRequest {
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS);
  assert.ok(request !== null, `${JSON.stringify(source)}: its file parses and resolves`);
  return request;
}

/** The candidate route's answer: `refused`, or whether it plans and each diagnostic's severity, code and span. */
function routeAnswer(source: string): string {
  try {
    const { plan, diagnostics } = compileSourceWithBackend(
      source,
      { globals: GLOBALS },
      CORE_BACKEND,
    );
    const found = diagnostics.map(
      (d) => `${d.severity} ${d.code} ${d.span.start.offset}:${d.span.end.offset}`,
    );
    return JSON.stringify({ plan: plan !== null, diagnostics: found });
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    return "refused";
  }
}

/** The examples whose route answer this test reads, a union as a dict's value type: TSV075 at the written type. */
const ROUTE_TAKES: ReadonlySet<string> = new Set([
  "(range | integer[]) dict",
  "(integer[] | range) dict",
]);

/**
 * V30 §13's union examples as V30 writes them, and each union with its members in the other order: `a`–`m` valid, `n`–`q`
 * one compile error at the written type naming the union, `n`'s form (`T | U[]`, so `o`'s, `p`'s and `q`'s union too)
 * with V30's suggestion. Each line is the written type, its offending union and the suggestion.
 */
const V30_UNION_EXAMPLES: readonly (readonly [string, string?, string?, (string | null)?])[] = [
  ['let a: (integer | string)[] = [1, "two"]'],
  ['let a: (string | integer)[] = [1, "two"]'],
  ['let b: (integer | string) set = set[1, "two"]'],
  ['let b: (string | integer) set = set[1, "two"]'],
  ["let c: (integer | string) dict = dict{}"],
  ["let c: (string | integer) dict = dict{}"],
  ["let d: integer?[] = [1, null]"],
  ["let e: integer[]? = null"],
  ["let f: integer[] | string[] = []"],
  ["let f: string[] | integer[] = []"],
  ['let g: string[] | string = "a"'],
  ['let g: string | string[] = "a"'],
  ["let h: integer | string[] = 1"],
  ["let h: string[] | integer = 1"],
  ["let i: integer set | string dict = set[]"],
  ["let i: string dict | integer set = set[]"],
  ["let l: list | integer = []"],
  ["let l: integer | list = []"],
  ["let m: (integer[] | string[])[] = []"],
  ["let m: (string[] | integer[])[] = []"],
  [
    'let n: object | string[] = ["a"]',
    "object | string[]",
    "object | string[]",
    "(object | string)[]",
  ],
  [
    'let n: string[] | object = ["a"]',
    "string[] | object",
    "string[] | object",
    "(string | object)[]",
  ],
  [
    "let o: (range | integer[]) dict = dict{}",
    "(range | integer[]) dict",
    "range | integer[]",
    "(range | integer)[]",
  ],
  [
    "let o: (integer[] | range) dict = dict{}",
    "(integer[] | range) dict",
    "integer[] | range",
    "(integer | range)[]",
  ],
  [
    "function p(x: integer[] | speaker) { }",
    "integer[] | speaker",
    "integer[] | speaker",
    "(integer | speaker)[]",
  ],
  [
    "function p(x: speaker | integer[]) { }",
    "speaker | integer[]",
    "speaker | integer[]",
    "(speaker | integer)[]",
  ],
  [
    "function q: integer[] | object { return [] }",
    "integer[] | object",
    "integer[] | object",
    "(integer | object)[]",
  ],
  [
    "function q: object | integer[] { return [] }",
    "object | integer[]",
    "object | integer[]",
    "(object | integer)[]",
  ],
];

/**
 * One type written twice is one type, not another type beside it (ADR 0021 3.2, `T?` is `T | null`), also when
 * spelled two ways; two list types are two types, which a union may hold.
 */
const SAME_TYPE_UNIONS: readonly (readonly [string, string?, string?, (string | null)?])[] = [
  ["let a: integer[] | integer[] = []"],
  ["let b: list | list = []"],
  ["let c: integer[]? | integer[] = []"],
  ["let d: integer[] | (integer[] | null) = []"],
  ["let e: integer?[] | (integer | null)[] = []"],
  ["let f: integer?[] | integer[] = []"],
];

test("V30 §13's union examples: n–q one compile error at the written type naming the union, with its suggestion, a–m and a type written twice valid", () => {
  const wrong: string[] = [];
  for (const [line, type, unionText, suggestion] of [...V30_UNION_EXAMPLES, ...SAME_TYPE_UNIONS])
    // (also in code that never runs: the rule reads the written type alone)
    for (const source of [`${line}\nexit\n`, `exit\n${line}\n`]) {
      const request = requestOf(source);
      const run = () => writtenErrors(request);
      const seen = inBothOrders(run);
      assert.deepEqual(
        inBothOrders(() => withoutSharing(run)),
        seen,
      );
      let expected: ReturnType<typeof writtenErrors> = { outcome: "valid", diagnostics: [] };
      if (type !== undefined && unionText !== undefined) {
        const start = source.indexOf(type);
        const at = start + type.indexOf(unionText);
        expected = {
          outcome: "compile-error",
          diagnostics: [
            `written-type ${start}:${start + type.length} union ${at}:${at + unionText.length} suggests ${suggestion}`,
          ],
        };
        const route = JSON.stringify({
          plan: false,
          diagnostics: [`error TSV075 ${start}:${start + type.length}`],
        });
        if (ROUTE_TAKES.has(type) && routeAnswer(source) !== route)
          wrong.push(`${JSON.stringify(source)}: the candidate route gives ${routeAnswer(source)}`);
      }
      if (JSON.stringify(seen) !== JSON.stringify(expected))
        wrong.push(`${JSON.stringify(source)}: ${JSON.stringify(seen)}`);
    }
  assert.deepEqual(wrong, []);
  // the record carries the union and the suggestion as data beside the written type's site
  const n = 'let n: object | string[] = ["a"]\nexit\n';
  assert.deepEqual(coreRecord(coreResult(analyseCore(requestOf(n))), ["main.tease"]).diagnostics, [
    {
      class: "compile-error",
      kind: "written-type",
      site: { file: "main.tease", offset: 7, end: 24 },
      union: { file: "main.tease", offset: 7, end: 24 },
      suggestion: "(object | string)[]",
    },
  ]);
  // a written type of another file errs in that file
  const project = coreRequest(
    [
      { path: "main.tease", source: "exit\n" },
      { path: "other.tease", source: "function use(x: object | list) {\n}\n" },
    ],
    GLOBALS,
  );
  assert.ok(project !== null);
  assert.deepEqual(
    analyseCore(project).diagnostics.map((found) => [found.kind, found.site]),
    [["written-type", { file: 1, start: 16, end: 29 }]],
  );
  // the place keeps its written type (A4): stores and copies that fit it add nothing to the one error (the copy holds
  // the member its value has, V30 §12)
  const kept = writtenErrors(
    requestOf(
      'let n: object | string[] = ["a"]\nn = ["b"]\nlet copy = n\ncopy = ["c"]\nn = copy\nexit\n',
    ),
  );
  assert.deepEqual(kept, {
    outcome: "compile-error",
    diagnostics: ["written-type 7:24 union 7:24 suggests (object | string)[]"],
  });
});

/**
 * The rule reads the written types alone: no solver order or sharing reaches it, and the analysis reports its errors as
 * they are (`analyseCore`), which each placement's first error and first valid control show in both orders.
 */
test("V30 §13's union rule at every place and depth: one compile error at the written type naming the union, or none where ADR 0029 allows it", (t) => {
  const wrong: string[] = [];
  let errors = 0;
  const analysed = new Set<string>();
  for (const c of UNION_RULE_MATRIX) {
    const request = requestOf(c.source);
    const expected =
      c.error === null
        ? []
        : [`written-type ${c.error.site} union ${c.error.union} suggests ${c.error.suggestion}`];
    if (c.error !== null) errors += 1;
    const found = writtenTypeErrors(request.files.map((file) => file.program)).map(errorText);
    if (JSON.stringify(found) !== JSON.stringify(expected))
      wrong.push(`${c.name}: ${JSON.stringify(found)}`);
    const sample = `${c.placement}, ${c.error === null ? "valid" : "error"}`;
    if (analysed.has(sample)) continue;
    analysed.add(sample);
    const seen = inBothOrders(() => writtenErrors(request));
    const outcome = c.error === null ? "valid" : "compile-error";
    if (JSON.stringify(seen) !== JSON.stringify({ outcome, diagnostics: expected }))
      wrong.push(`${c.name} (analysed): ${JSON.stringify(seen)}`);
  }
  t.diagnostic(
    `${UNION_RULE_MATRIX.length} sources (${errors} errors, ${UNION_RULE_MATRIX.length - errors} valid controls) ` +
      `at the check, ${analysed.size} of them (a first error and valid control per placement) analysed in both orders`,
  );
  assert.deepEqual(wrong, []);
  assert.equal(analysed.size, 2 * new Set(UNION_RULE_MATRIX.map((c) => c.placement)).size);
});

/**
 * The screen's cut of ADR 0029 decision 1 (#4795, rulings 81118 and 81726): each union of the matrix that its `taken` states the
 * screen takes, and each valid union of a collection beside `null` at those placements (`oneType`, as its `?` form),
 * passes the screen with no refusal at its written type.
 */
test("the screen takes a union of a scalar and whole collections of one element type at a let and a result, and a collection beside null there", (t) => {
  const wrong: string[] = [];
  const taken = UNION_RULE_MATRIX.filter(
    (c) =>
      c.taken === true ||
      (c.taken === null &&
        c.error === null &&
        TAKING_PLACEMENTS.has(c.placement) &&
        /\| null\b|\bnull \|/.test(c.name)),
  );
  for (const c of taken) {
    const type = c.name.slice(c.name.indexOf(": ") + 2);
    const start = c.source.indexOf(type);
    const refused = [...syntaxRefusals(requestOf(c.source).files, new Set(GLOBALS))].filter(
      ({ what, span }) =>
        what === "this written type" &&
        span.start.offset >= start &&
        span.end.offset <= start + type.length,
    );
    if (refused.length !== 0)
      wrong.push(`${c.name}: ${refused.length} refusals at the written type`);
  }
  t.diagnostic(`${taken.length} taken`);
  assert.ok(taken.length > 0);
  assert.deepEqual(wrong, []);
});

/**
 * A dict's value (#4795, ruling 81726): a union of several types with a whole collection is held at its written type in
 * every spelling, `null` beside it or not, also inside a root union's arm (#5758: no check guards its cell where a
 * literal receives its read); a union of one collection type, repeated or beside `null`, plans as `main` plans it.
 */
test("a dict's value union of several types with a whole collection is held in every spelling, one of one collection type is not", () => {
  const held = [
    "(integer | integer[]) dict",
    "(integer[] | integer) dict",
    "(integer | integer[] | null) dict",
    "((integer | integer[]) | null) dict",
    "(integer | integer[])? dict",
    "((integer | integer[])?)? dict",
    "(integer | (integer[] | integer)) dict",
    "(integer | list) dict",
    "(boolean | (integer | integer[]) dict | null) dict",
    "((boolean | (integer | integer[]) dict) | null) dict",
    "(boolean | (integer | integer[]) dict)? dict",
  ];
  const planned = [
    "(integer[] | integer[]) dict",
    "(integer[] | null) dict",
    "integer[]? dict",
    "(integer?[] | (integer | null)[]) dict",
    "(list | list) dict",
  ];
  const refusals = (type: string): number =>
    [
      ...syntaxRefusals(requestOf(`let d: ${type} = dict{}\nexit\n`).files, new Set(GLOBALS)),
    ].filter(({ what }) => what === "this written type").length;
  assert.deepEqual(
    [
      ...held.map((type) => [type, refusals(type)]),
      ...planned.map((type) => [type, refusals(type)]),
    ],
    [...held.map((type) => [type, 1]), ...planned.map((type) => [type, 0])],
  );
  // (a root union's dict arm whose value union holds a whole collection)
  assert.equal(refusals("string | (integer | integer[]) dict"), 1);
});

/**
 * Ruling 82042 (#4795): a root union is held where a collection member's element, at any depth, holds several kinds, in
 * every spelling (#5758: a read of several kinds reaches an inferred cell unchecked); of one kind beside `null` it is
 * taken; a plain collection of such elements keeps `main`'s answer.
 */
test("a root union whose collection member's element holds several kinds is held in every spelling, at a let and a result", () => {
  const held = [
    "boolean | (integer | string) dict",
    "boolean | (string | integer) dict",
    "boolean | (integer | string | integer) dict",
    "boolean | (integer | (string | integer)) dict",
    "boolean | ((integer | string) | integer) dict",
    "boolean | (integer | string)? dict",
    "boolean | (integer | string)[][]",
    "boolean | (integer | string)[] set",
    "boolean | ((integer | string) dict)[]",
  ];
  const taken = [
    "boolean | integer dict",
    "boolean | integer? dict",
    "boolean | (integer | null) dict",
    "boolean | (integer | integer) dict",
    "boolean | integer[][]",
    "boolean | integer dict[] set",
  ];
  const places = [
    (type: string) => `let x: ${type} = hostValue\nexit\n`,
    (type: string) => `function f: ${type} {\n  return hostValue\n}\nexit\n`,
  ];
  const held1 = (source: string): boolean =>
    [...syntaxRefusals(requestOf(source).files, new Set(GLOBALS))].some(
      ({ what }) => what === "this written type",
    );
  for (const at of places)
    assert.deepEqual(
      [...held, ...taken].map((type) => [type, held1(at(type))]),
      [...held.map((type) => [type, true]), ...taken.map((type) => [type, false])],
    );
  // (a plain dict of a scalar union keeps `main`'s answer)
  assert.equal(held1("let d: (integer | string) dict = hostValue\nexit\n"), false);
});

test("a call of a function whose written result is no union stands at a receiving literal (`unionResult`'s control)", () => {
  const source = 'function g: integer {\n  return 1\n}\nlet y = [g()]\nsave y as "seen"\nexit\n';
  assert.deepEqual([...syntaxRefusals(requestOf(source).files, new Set(GLOBALS))], []);
});

/** V30 §13, ADR 0021 rule 3.2 (#5770): a union of one collection type, however often written, is that type. */
test("a collection type a union writes more than once is read, tested and reported as that type", () => {
  const uses: readonly (readonly [
    string,
    (type: string) => string,
    once: string,
    again: string[],
  ])[] = [
    [
      "a store and a read",
      (type) => `let d: ${type} = hostValue\nsay d["a"]\n`,
      "integer dict",
      ["integer dict | integer dict", "integer dict | (integer dict | integer dict)"],
    ],
    [
      "a store and a read of a bare collection",
      (type) => `let d: ${type} = hostValue\nsay d["a"]\n`,
      "dict",
      ["dict | dict"],
    ],
    [
      "a type test",
      (type) => `let d = hostValue\nif d is ${type} {\n  let n: integer = d[0]\n  say n\n}\n`,
      "integer[]",
      ["integer[] | integer[]"],
    ],
    [
      "a store and a read beside another type",
      (type) => `let d: ${type} = hostValue\nif d is list {\n  say d[0]\n}\n`,
      "integer[] | string",
      ["integer[] | string | integer[]"],
    ],
  ];
  for (const [name, source, once, again] of uses)
    for (const mode of HELD_MODES) {
      const answer = (type: string) => {
        const { plan, diagnostics, outside } = mode.run(() =>
          publishedRoute([{ path: "main.tease", source: `${source(type)}exit\n` }], GLOBALS),
        );
        if (plan === null || plan === "outside") assert.fail(`${name}, ${type}: ${outside}`);
        return {
          diagnostics: diagnostics.map(({ code, message }) => [code, message]),
          checks: planCheckList(plan).map(({ field, type: checked, place }) => [
            field,
            checked,
            place,
          ]),
        };
      };
      const expected = answer(once);
      for (const type of again)
        assert.deepEqual(answer(type), expected, `${name}, ${type} [${mode.name}]`);
    }
});

/**
 * Ruling 81823 (#4795): a root union with a whole collection is taken only where the read screen's facts reach its
 * `let`; in a timer's or a permanent button's block, as a statement or a value, it is held at its written type, while a
 * scalar root union keeps `main`'s answer there. At the top level and in a function both are taken.
 */
test("a root union with a whole collection is held in a handler's block, which the read screen's facts do not reach", () => {
  const declared = (type: string): string => `let x: ${type} = hostValue`;
  const places: readonly (readonly [string, (body: string) => string, boolean])[] = [
    ["the top level", (body) => body, true],
    ["a function", (body) => `function f {\n  ${body}\n}\nf()`, true],
    ["a timer statement", (body) => `timer(duration: 1 s, async: true) {\n  ${body}\n}`, false],
    ["a timer value", (body) => `let t = timer(duration: 1 s, async: true) {\n  ${body}\n}`, false],
    ["a permanent button statement", (body) => `showPermanentButton "Try" {\n  ${body}\n}`, false],
    [
      "a permanent button value",
      (body) => `let b = showPermanentButton "Try" {\n  ${body}\n}`,
      false,
    ],
  ];
  const held = (source: string): boolean =>
    [...syntaxRefusals(requestOf(`${source}\nwait 2 s\nexit\n`).files, new Set(GLOBALS))].some(
      ({ what }) => what === "this written type",
    );
  assert.deepEqual(
    places.map(([place, within]) => [
      place,
      held(within(declared("integer | integer[]"))),
      held(within(declared("integer | string"))),
    ]),
    places.map(([place, , reached]) => [place, !reached, false]),
  );
});
