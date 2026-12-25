import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { Contract } from "../../../src/type-inference/core/contract.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";

// A copy cycle through a projection (`a = a.inner`) bringing a list of another element kind (#5305) answers in bounds,
// where it unrolled a level a demand to the work limit, with today's guard: the copy's check and the stop at the copy
// (#4024 keeps collection paths), or the error at a copy whose first lap brings it (V30 §12). It answers alike in every
// order, diagnostics included, though a deeper lap holds two sources of its own (the deeper-lap rows).

const LIST = 'let a = {xs: [1], inner: {inner: {xs: ["bad"]}}}';
const LOOP = "repeat 2 {\n  a = a.inner\n}\n";
const CALL =
  'function advance { a = a.inner }\nrepeat 2 { advance() }\nlet n: integer = a.xs[0]\nsay "${n}"\nexit\n';

const ROWS: readonly {
  readonly name: string;
  readonly source: string;
  /** The copy the run stops at, or that is the error where the row has no checks. */
  readonly copy: string;
  readonly checks: readonly string[] | null;
  /** A diagnostic's last sentence: the copy's reason the read keeps, as growth proves no several sources. */
  readonly word?: string;
}[] = [
  {
    name: "the copy's path unread",
    source: `${LIST}\n${LOOP}say "done"\nexit\n`,
    copy: "  a = «a.inner»",
    checks: ["3 {xs: list<integer>, inner: {inner: {xs: list<string>}}}"],
  },
  {
    name: "the copy's path read",
    source: `${LIST}\n${LOOP}say "\${a.xs[0]}"\nexit\n`,
    copy: "  a = «a.inner»",
    checks: ["3 {xs: list<integer>, inner: {inner: {xs: list<string>}}}"],
  },
  {
    name: "a member copy",
    source: `let a = {x: {xs: [1], inner: {inner: {xs: ["bad"]}}}}\nrepeat 2 {\n  a.x = a.x.inner\n}\nsay "\${a.x.xs[0]}"\nexit\n`,
    copy: "  a.x = «a.x.inner»",
    checks: ["3 {xs: list<integer>, inner: {inner: {xs: list<string>}}}"],
  },
  {
    name: "a lap with a shorter copy in it",
    source:
      'let a = {x: {y: {xs: [1], step: {deep: {xs: ["bad"]}}}}}\nlet b = {z: {xs: [1], step: {deep: {xs: ["bad"]}}}}\n' +
      'repeat 2 {\n  a.x.y = b.z\n  b.z = a.x.y.step.deep\n}\nsay "${a.x.y.xs[0]}"\nexit\n',
    copy: "  b.z = «a.x.y.step.deep»",
    checks: null,
  },
  {
    name: "two sources on a deeper lap, in one literal",
    source: `let a = {xs: [1], inner: {inner: {xs: ["bad", "worse"]}}}\n${CALL}`,
    copy: "function advance { a = «a.inner» }",
    checks: ["2 {xs: list<integer>, inner: {inner: {xs: list<string>}}}", "4 integer"],
    word: "'a.inner' is set outside 'advance', before 'advance' is called.",
  },
  {
    name: "two sources on a deeper lap, one a store",
    source: `${LIST}\na.inner.inner.xs = ["worse"]\n${CALL}`,
    copy: "function advance { a = «a.inner» }",
    checks: [
      "2 requireExisting",
      "3 {xs: list<integer>, inner: {xs: list<string>, inner: {xs: list<string>}}}",
      "5 integer",
    ],
  },
];

for (const row of ROWS)
  test(`a projection copy cycle over a list answers in bounds, alike in every order, with the copy's guard: ${row.name} (#5305)`, () => {
    const compiled = MODES.map((mode) =>
      inMode(mode, () =>
        compileProjectWithBackend(
          [{ path: "main.tease", source: row.source }],
          { globals: [] },
          CORE_BACKEND,
        ),
      ),
    );
    const answers = compiled.map((result) => ({
      diagnostics: result.diagnostics.map(({ code, severity, message, span }) => ({
        code,
        severity,
        message,
        span,
      })),
      checks: result.plan === null ? null : planCheckList(result.plan),
    }));
    assert.deepEqual(
      answers[0]!.checks?.map(({ line, field, type }) => `${line} ${type ?? field}`) ?? null,
      row.checks,
    );
    for (const other of answers.slice(1)) assert.deepEqual(other, answers[0]);
    if (row.word !== undefined)
      assert.ok(answers[0]!.diagnostics.some(({ message }) => message.endsWith(` ${row.word}`)));
    const copy = spanIn(row.source, row.copy);
    if (row.checks === null) {
      assert.deepEqual(
        answers[0]!.diagnostics.map(({ code, severity, span }) => [
          code,
          severity,
          span.start.offset,
        ]),
        [["TSV041", "error", copy.start]],
      );
      return;
    }
    for (const result of compiled) {
      const ran = runGlobals(result.plan!, {});
      assert.deepEqual(
        { status: ran.status, failure: ran.failure },
        { status: "failed", failure: `TSR058@${copy.start}:${copy.end}` },
      );
    }
  });

test("a copy read through an element step asks its several question with no growth edge (#5305)", () => {
  // (normalising such a copy's key cuts its tail, so no round trip can follow it: an ordinary demand)
  let asked: boolean[] = [];
  const several = Contract.prototype.severalElements;
  Contract.prototype.severalElements = function (this: Contract, ...args) {
    asked.push(args[1] !== undefined);
    return several.apply(this, args);
  };
  const pairs: Record<string, readonly boolean[]> = {};
  try {
    for (const step of ["items[0]", "items.first"])
      for (const mode of MODES) {
        asked = [];
        inMode(mode, () =>
          compileProjectWithBackend(
            [
              {
                path: "main.tease",
                source: `let a = {xs: [1], items: [{xs: ["bad"]}]}\nrepeat 1 {\n  a = a.${step}\n}\nsay "\${a.xs[0]}"\nexit\n`,
              },
            ],
            { globals: [] },
            CORE_BACKEND,
          ),
        );
        pairs[`${step} ${JSON.stringify(mode)}`] = asked;
      }
  } finally {
    Contract.prototype.severalElements = several;
  }
  for (const [pair, edged] of Object.entries(pairs)) {
    assert.ok(edged.length > 0, pair);
    assert.deepEqual(
      edged.filter((one) => one),
      [],
      pair,
    );
  }
});
