// Where admission.md#r4-478's certificate holds, a live stepped cycle of copies (`a = a.inner` on a loop) owes the
// copy no check at a path only the cycle brings another kind to and nothing reads (V30 §12): its check and warning
// there go. A read or whole use of the path, a value no literal gives and a first-lap conflict keep them.
// No store runs in a loop that cannot start.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";

const A = 'let a = {n: 1, inner: {inner: {n: "bad"}}}\n';
const LOOP = "repeat 2 {\n  a = a.inner\n}\n";
const SIBLINGS =
  'let a = {left: 1, keep: 7, nest: {level: 2}, inner: {inner: {left: "bad", keep: 8, nest: {level: "wrong"}}}}\n';
const LEFT_OUT = "{inner: {inner: {n: string}}}";

interface Row {
  readonly name: string;
  readonly source: string;
  /** Where the certificate holds, the expected publication: the copy's check (`planText`'s form) without the path, and
   * the subjects of its kind warnings there. */
  readonly waived?: { readonly check: string; readonly warned: readonly string[] };
  /** No lap reaches the copy, so it needs no store check. */
  readonly unreachable?: true;
  /** What the run says before it halts; without it, it stops at the copy's check before saying anything. */
  readonly says?: readonly string[];
  /** Whether the copy is an error: its first lap brings the other kind (V30 §12, `a = a.inner`). */
  readonly errs?: true;
}

// An unread path's other kind stops nothing (V30 §12, stated before the build ran); where the certificate does not hold
// (a used path, a value no literal gives), the copy keeps its check as the narrow construction's guard, so the run
// stops at the copy, not yet at the read the language names (#4024).
const ROWS: readonly Row[] = [
  {
    name: "the issue's unread path",
    source: `${A}${LOOP}say "done"`,
    waived: { check: LEFT_OUT, warned: ["'a'"] },
    says: ["done"],
  },
  {
    name: "the copy through an identity function",
    source: `function same(x) {\n  return x\n}\n${A}repeat 2 {\n  a = same(a.inner)\n}\nsay "done"`,
    waived: { check: LEFT_OUT, warned: ["'a'"] },
    says: ["done"],
  },
  {
    name: "several unread paths beside a read one: the read one and the paths' object stay",
    source: `${SIBLINGS}${LOOP}say "\${a.keep}"`,
    waived: {
      check:
        "{keep: integer, nest: {}, inner: {inner: {left: string, keep: integer, nest: {level: string}}}}",
      warned: ["'a'"],
    },
    says: ["8"],
  },
  {
    name: "a property named like an internal step, unread beside a read twin",
    source:
      'let a = {index: 1, entry: 2, inner: {inner: {index: "bad", entry: 3}}}\n' +
      `${LOOP}say "\${a.entry}"`,
    waived: {
      check: "{entry: integer, inner: {inner: {index: string, entry: integer}}}",
      warned: ["'a'"],
    },
    says: ["3"],
  },
  { name: "a read of the path after the loop", source: `${A}${LOOP}say "\${a.n}"` },
  {
    name: "a read of the path through a whole copy",
    source: `${A}${LOOP}let b = a\nsay "\${b.n}"`,
  },
  {
    name: "a read of the path through its object's copy",
    source: `${SIBLINGS}${LOOP}let nest = a.nest\nsay "\${nest.level}"`,
  },
  {
    name: "a stored value at the path two levels down",
    source: `let a = {n: 1, inner: {inner: {n: (load "key", default: false)}}}\n${LOOP}say "done"`,
  },
  {
    name: "a stored value shown in a string at the path two levels down",
    source: `let a = {n: 1, inner: {inner: {n: "\${(load "key", default: false)}"}}}\n${LOOP}say "done"`,
  },
  {
    name: "a variable holding a stored value at the path two levels down",
    source: `let x = (load "key", default: false)\nlet a = {n: 1, inner: {inner: {n: x}}}\n${LOOP}say "done"`,
  },
  {
    name: "a wrong kind at the path on the first lap",
    source: `let a = {n: 1, inner: {n: "now", inner: {n: "bad"}}}\nrepeat 1 {\n  a = a.inner\n}\nsay "done"`,
    errs: true,
  },
  {
    name: "a copy in a loop that takes no lap",
    source: `let a = {v: 1, inner: {inner: {v: "later"}}}\nrepeat 0 {\n  a = a.inner\n}\nsay "done"`,
    unreachable: true,
    says: ["done"],
  },
  {
    name: "a copy in a loop whose condition is false",
    source: `let a = {v: 1, inner: {inner: {v: "later"}}}\nwhile false {\n  a = a.inner\n}\nsay "done"`,
    unreachable: true,
    says: ["done"],
  },
];

for (const row of ROWS)
  test(`a stepped copy waives proved unused paths and keeps the guard elsewhere: ${row.name} (#4024)`, () => {
    const source = `${row.source}\nexit\n`;
    const compiled = MODES.map((mode) =>
      inMode(mode, () =>
        compileProjectWithBackend([{ path: "main.tease", source }], { globals: [] }, CORE_BACKEND),
      ),
    );
    const plan = compiled[0]!.plan;
    if (row.errs === true) {
      const { start } = spanIn(source, "  a = «a.inner»");
      for (const result of compiled)
        assert.deepEqual(
          result.diagnostics.map(({ code, severity, span }) => [code, severity, span.start.offset]),
          [["TSV041", "error", start]],
        );
      return;
    }
    assert.ok(plan !== null, source);
    const line = source.split("\n").findIndex((text) => /^(repeat|while) /.test(text)) + 2;
    const at = (
      result: (typeof compiled)[number],
    ): { checks: string[] | null; warned: string[] } => ({
      checks:
        result.plan === null
          ? null
          : planCheckList(result.plan).map(({ line: on, type }) => `${on} ${type}`),
      warned: result.diagnostics
        .filter(({ code, span }) => code === "TSV041" && span.start.line + 1 === line)
        .map(({ message }) => message.slice(0, message.indexOf(" holds"))),
    });
    for (const other of compiled) assert.deepEqual(at(other), at(compiled[0]!));
    if (row.waived !== undefined)
      assert.deepEqual(at(compiled[0]!), {
        checks: [`${line} ${row.waived.check}`],
        warned: row.waived.warned,
      });
    if (row.unreachable) assert.deepEqual(at(compiled[0]!), { checks: [], warned: [] });
    const ran = runGlobals(plan, {});
    const copy = row.says === undefined ? spanIn(source, "  a = «a.inner»") : null;
    assert.deepEqual(
      { status: ran.status, failure: ran.failure, said: ran.said.map(({ text }) => text) },
      copy === null
        ? { status: "halted", failure: null, said: row.says }
        : { status: "failed", failure: `TSR058@${copy.start}:${copy.end}`, said: [] },
    );
  });
