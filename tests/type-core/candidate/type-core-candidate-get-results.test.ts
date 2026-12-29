// A `get`'s result on the candidate route (#4306): #4306's family (`get-result-family.ts`), each case's V30 answer
// derived from its axes before any run, compiled in the four held modes and its plans run; a row an open issue holds
// at the base's answer keeps only its floor (`floor`).

import assert from "node:assert/strict";
import test from "node:test";

import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";
import { OPTIONS, answered } from "../../helpers/type-core/type-core-candidate-asks-setup.js";
import {
  getResultCases,
  type GetAnswer,
  type GetCase,
} from "../../helpers/type-core/get-result-family.js";

const CASES = getResultCases();

/** The route's plan and diagnostics of a case in a mode, or its refusal. */
const routeIn = ({ source }: GetCase, mode: (typeof HELD_MODES)[number]) =>
  mode.run(() => publishedRoute([{ path: "main.tease", source }], OPTIONS.globals));

/** Whether a run's end (`answered`'s text) is a failure of `code` (any TSR code where none) on `line` of `source`. */
function stopsOn(ran: string, source: string, line: number, code?: string): boolean {
  const failed = /^failed (TSR\d+)@(\d+):/.exec(ran);
  if (failed === null || (code !== undefined && failed[1] !== code)) return false;
  const start =
    source
      .split("\n")
      .slice(0, line - 1)
      .join("\n").length + (line > 1 ? 1 : 0);
  const offset = Number(failed[2]);
  return offset >= start && offset < start + source.split("\n")[line - 1]!.length;
}

/** The route's answer to a case in a mode, in V30's terms where it meets them, else what it gave. */
function answerIn(each: GetCase, mode: (typeof HELD_MODES)[number]): GetAnswer | string {
  const { source, answer } = each;
  const { plan, diagnostics, outside } = routeIn(each, mode);
  if (plan === "outside") return `refused: ${outside}`;
  const errors = diagnostics.filter((d) => d.severity === "error");
  // (a span's line and column count from 0, the answer's line and the text's columns from 1)
  const given = `errors ${errors.map((d) => `${d.code}@${d.span.start.line + 1}:${d.span.start.column + 1}`).join(" ")}`;
  if (answer.kind === "error") {
    const lineText = source.split("\n")[answer.line - 1]!;
    const at = answer.at === null ? null : lineText.indexOf(answer.at) + 1;
    const found = errors.some(
      (d) =>
        d.span.start.line + 1 === answer.line &&
        (answer.code === null || d.code === answer.code) &&
        (at === null || d.span.start.column + 1 === at),
    );
    return found ? answer : plan === null ? given : "a plan";
  }
  if (plan === null || errors.length > 0) return given;
  const fits = answered(plan, answer.kind === "checked" ? answer.fits : answer.host);
  if (answer.kind === "plays") return fits === `halted - after 0 [${answer.says}]` ? answer : fits;
  const misfits = answered(plan, answer.misfits);
  return fits === `halted - after 0 [${answer.says}]` && stopsOn(misfits, source, each.line)
    ? answer
    : `${fits}; ${misfits}`;
}

for (const each of CASES)
  if (each.residual === undefined)
    test(`a get's result, ${each.name}: V30's answer in every mode`, () => {
      for (const mode of HELD_MODES)
        assert.deepEqual(answerIn(each, mode), each.answer, `${each.name} [${mode.name}]`);
    });
  else
    test(`a get's result, ${each.name}: no whole number where text is wanted unchecked, in every mode (${each.residual})`, () => {
      for (const mode of HELD_MODES) {
        const { plan, diagnostics, outside } = routeIn(each, mode);
        if (plan === "outside") assert.fail(`${each.name} [${mode.name}]: ${outside}`);
        if (plan === null || diagnostics.some((d) => d.severity === "error")) continue;
        for (const host of each.floor) {
          const ran = answered(plan, host);
          assert.ok(
            stopsOn(ran, each.source, each.line, "TSR058"),
            `${each.name} [${mode.name}] ${host}: ${ran}`,
          );
        }
      }
    });

/** A row's answer by V30: a compile error at the first `at`, or each outside value's run: what it says, or its stop's
 * code and the text it stops at. */
type RowAnswer =
  | { readonly error: string; readonly at: string }
  | { readonly runs: readonly (readonly [number | string | null, string, string?])[] };

// #4306's own sources and the look's checks that must stay (comment 66743 on #4306), apart from the family: a list
// default, both orders, each error at the later element's innermost offending expression (ADR 0021 1.3)
const ROWS: readonly (readonly [string, string, RowAnswer])[] = [
  [
    "a literal list default",
    'let h = [] | let xs = h.get(0, default: [1]) | let ys = [xs, ["bad"]] | say ys[1][0]',
    { error: "TSV044", at: '"bad"]]' },
  ],
  [
    "a literal list default, other order",
    'let h = [] | let xs = h.get(0, default: [1]) | let ys = [["bad"], xs] | say ys[0][0]',
    { error: "TSV044", at: "xs]" },
  ],
  [
    "a list default from a variable",
    'let h = [] | let d = [1] | let xs = h.get(0, default: d) | let ys = [xs, ["bad"]] | say ys[1][0]',
    { error: "TSV044", at: '"bad"]]' },
  ],
  [
    "a dict's list default",
    'let c = dict{} | let xs = c.get("k", default: [1]) | let ys = [["bad"], xs] | say ys[0][0]',
    { error: "TSV044", at: "xs]" },
  ],
  [
    "a decided list of lists",
    'let h = [[2]] | let xs = h.get(0, default: [1]) | let ys = [xs, ["bad"]] | say ys[1][0]',
    { error: "TSV044", at: '"bad"]]' },
  ],
  [
    "a null default over a list of lists",
    'let h = [[2]] | let xs = h.get(5, default: null) | let ys = [["bad"], xs] | say ys[0][0]',
    { error: "TSV044", at: "xs]" },
  ],
  [
    "a list default of one kind",
    "let h = [] | let xs = h.get(0, default: [1]) | let ys = [xs, [2]] | say ys[1][0]",
    { runs: [[0, "2"]] },
  ],
  [
    "a nested outside default into a written integer",
    "let src = [1] | let inner = [] | let n: integer = src.get(8, default: inner.get(3, default: hostValue)) | say n",
    {
      runs: [
        [2, "2"],
        ["wrong", "TSR058", "inner.get(3"],
        [null, "TSR058", "src.get(8"],
      ],
    },
  ],
  [
    "an otherwise's outside default into a written integer",
    'let src = dict{a: 1} | let maybe = null | let n: integer = src.get("b", default: maybe otherwise hostValue) | say n',
    {
      runs: [
        [2, "2"],
        ["wrong", "TSR058", "maybe otherwise"],
        [null, "TSR058", 'src.get("b"'],
      ],
    },
  ],
  [
    "a projected outside field beside text",
    'let src = [] | let xs = src.get(8, default: {part: [hostValue]}) | let ys = [xs.part, ["same"]] | say ys[0][0]',
    {
      runs: [
        ["ok", "ok"],
        [4, "TSR058", "[xs.part"],
      ],
    },
  ],
  [
    "a projected outside field beside text, other order",
    'let src = dict{} | let xs = src.get("b", default: {part: [hostValue]}) | let ys = [["same"], xs.part] | say ys[1][0]',
    {
      runs: [
        ["ok", "ok"],
        [4, "TSR058", '[["same"]'],
      ],
    },
  ],
  [
    "an outside index",
    "let src = [1] | let n = src.get(hostValue, default: 2) | say n",
    {
      runs: [
        [0, "1"],
        [5, "2"],
        [0.5, "TSR024", "hostValue"],
      ],
    },
  ],
];

for (const [name, lines, answer] of ROWS)
  test(`a get's result, ${name}: V30's answer in every mode`, () => {
    const source = `${lines.replaceAll(" | ", "\n")}\nexit\n`;
    for (const mode of HELD_MODES) {
      const at = `${name} [${mode.name}]`;
      const { plan, diagnostics, outside } = mode.run(() =>
        publishedRoute([{ path: "main.tease", source }], OPTIONS.globals),
      );
      if (plan === "outside") assert.fail(`${at}: ${outside}`);
      if ("error" in answer) {
        const offset = source.indexOf(answer.at);
        assert.ok(
          diagnostics.some(
            (d) =>
              d.severity === "error" && d.code === answer.error && d.span.start.offset === offset,
          ),
          `${at}: ${diagnostics.map((d) => `${d.code}@${d.span.start.offset}`).join(" ")}`,
        );
        continue;
      }
      assert.ok(plan !== null, `${at}: ${diagnostics.map((d) => d.code).join(" ")}`);
      for (const [host, ends, stop] of answer.runs) {
        const ran = answered(plan, host);
        assert.ok(
          stop === undefined
            ? ran === `halted - after 0 [${ends}]`
            : ran.startsWith(`failed ${ends}@${source.indexOf(stop)}:`),
          `${at} ${host}: ${ran}`,
        );
      }
    }
  });
