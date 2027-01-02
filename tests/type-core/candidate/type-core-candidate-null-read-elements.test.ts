// A written optional read known `null` as a literal's element on the candidate route (#5260): narrowed to `null` (ADR
// 0021 rules 5.1, 5.2) it settles nothing (1.1) and makes the element optional (1.3). Where the `null` is no longer
// known, or the read holds a collection, its written type counts, an empty one's included (V30 §12). Answers written
// before any run; four held modes, a representative plan of each kind run in each.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { OPTIONS, answered } from "../../helpers/type-core/type-core-candidate-asks-setup.js";

/**
 * A compile error of `code` at the first `at` in the source (anywhere without one), a plan, or what the plan's run says
 * after `answers` asks, each answered with its first option.
 */
type Answer =
  | { readonly error: string; readonly at?: string }
  | { readonly plan: true }
  | { readonly said: string; readonly answers: number };
interface Row {
  readonly name: string;
  readonly source: string;
  readonly answer: Answer;
}

const error = (code: string, at?: string): Answer => ({
  error: code,
  ...(at === undefined ? {} : { at }),
});
const plays = (said: string, answers = 0): Answer => ({ said, answers });
const PLAN: Answer = { plan: true };
const row = (name: string, lines: string, answer: Answer): Row => ({
  name,
  source: `${lines.replaceAll(" | ", "\n")}\nexit\n`,
  answer,
});
const NULL = "let a: string? = null";
const NULL_LIST = "let a: list[integer]? = null";

const ROWS: readonly Row[] = [
  // each literal kind, `a` before and after the other element (both orders compile; the first of each pair plays)
  row("a list, first", `${NULL} | let xs = [a, 8] | say xs.length`, plays("2")),
  row("a list, last", `${NULL} | let xs = [8, a] | say xs.length`, PLAN),
  row("a set, first", `${NULL} | let xs = set[a, 8] | say xs.length`, plays("2")),
  row("a set, last", `${NULL} | let xs = set[8, a] | say xs.length`, PLAN),
  row("a dict, first", `${NULL} | let xs = dict{ a: a, b: 8 } | say xs.length`, plays("2")),
  row("a dict, last", `${NULL} | let xs = dict{ b: 8, a: a } | say xs.length`, PLAN),
  row(
    "a shared property, first",
    `${NULL} | let xs = [{n: a}, {n: 8}] | say xs.length`,
    plays("2"),
  ),
  row("a shared property, last", `${NULL} | let xs = [{n: 8}, {n: a}] | say xs.length`, PLAN),
  // (an author's property is one whatever its name, a built-in member's included)
  row(
    "a shared property named as a member",
    `${NULL} | let xs = [{length: a}, {length: 8}] | say xs.length`,
    plays("2"),
  ),
  row("a list type, first", `${NULL_LIST} | let xs = [a, ["birch"]] | say xs.length`, plays("2")),
  row("a list type, last", `${NULL_LIST} | let xs = [["birch"], a] | say xs.length`, PLAN),
  row(
    "a shared property holding a list type",
    `${NULL_LIST} | let xs = [{n: a}, {n: ["birch"]}] | say xs.length`,
    plays("2"),
  ),
  row(
    "a choice's value",
    `${NULL} | let options = [{value: a, text: "none"}, {value: 8, text: "eight"}] | let result: integer? = askChoice options | say (result otherwise 0)`,
    plays("0", 1),
  ),
  // the other ways the read is known `null`: a later assignment, a test
  row(
    "reassigned null",
    'let a: string? = "x" | a = null | let xs = [a, 8] | say xs.length',
    plays("2"),
  ),
  row(
    "a parameter tested null",
    "function f(a: string?) { | if a == null { | let xs = [a, 8] | say xs.length | } | } | f(null)",
    plays("2"),
  ),
  // the literal's type is decided by its other elements, as an inferred one is, so a later fraction widens it (rule 1.2)
  row(
    "a later number into whole numbers",
    "let a: integer? = null | let xs = [a, 1] | xs[0] = 2.5 | say xs[0]",
    plays("2.5"),
  ),
  // controls: the `null` is no longer known, so the written type's kind counts
  row(
    "control: assigned, first",
    `${NULL} | a = "x" | let xs = [a, 8] | say xs.length`,
    error("TSV044", "8]"),
  ),
  row(
    "control: assigned, last",
    `${NULL} | a = "x" | let xs = [8, a] | say xs.length`,
    error("TSV044", "a]"),
  ),
  row(
    "control: a list type assigned",
    `${NULL_LIST} | a = [1] | let xs = [a, ["birch"]] | say xs.length`,
    error("TSV044", '"birch"]]'),
  ),
  row(
    "control: after a branch",
    `${NULL} | if hostValue == 1 { a = "x" } | let xs = [a, 8] | say xs.length`,
    error("TSV044", "8]"),
  ),
  row(
    "control: in a loop",
    `${NULL} | while hostValue == 1 { | let xs = [a, 8] | say xs.length | a = "x" | }`,
    error("TSV044", "8]"),
  ),
  row(
    "control: after a call",
    `${NULL} | function setA { | a = "x" | } | setA() | let xs = [a, 8] | say xs.length`,
    error("TSV044", "8]"),
  ),
  // controls: a read that holds a collection keeps its written type below, an empty one's included (V30 §12)
  row(
    "control: an empty inner list beside a null-only one",
    'let a: list[list[integer?]] = [[null], []] | let xs = [a, [["text"]]] | say xs.length',
    error("TSV044"),
  ),
  row(
    "control: an empty list two levels down",
    "let a: list[list[list[string]?]] = [[null], []] | let xs = [a, [[[8]]]] | say xs.length",
    error("TSV044"),
  ),
  row(
    "control: an element chosen from a null-only and an empty one",
    "let choices: list[list[list[string?]]] = [[[null]], []] | let i: integer = 0 | if hostValue == 1 { i = 1 } | let a: list[list[string?]] = choices[i] | let xs = [a, [[8]]] | say xs.length",
    error("TSV044"),
  ),
];

/** The route's answer to a row in a mode, in the row's terms. */
function answerIn({ source, answer }: Row, mode: (typeof HELD_MODES)[number]): Answer | string {
  let compiled;
  try {
    compiled = mode.run(() =>
      compileProjectWithBackend([{ path: "main.tease", source }], OPTIONS, CORE_BACKEND),
    );
  } catch (thrown) {
    if (!(thrown instanceof CandidateOutsideSlice)) throw thrown;
    return `refused: ${thrown.what}`;
  }
  const { plan, diagnostics } = compiled;
  if (plan === null) {
    const at = "error" in answer && answer.at !== undefined ? source.indexOf(answer.at) : null;
    const found = diagnostics.some(
      (d) =>
        d.severity === "error" &&
        (at === null || d.span.start.offset === at) &&
        "error" in answer &&
        d.code === answer.error,
    );
    return found
      ? answer
      : `errors ${diagnostics.map((d) => `${d.code}@${d.span.start.offset}`).join(" ")}`;
  }
  // (a plan that still warns of a misfit, TSV041, is no answer of a row that plays)
  const warned = diagnostics.filter((d) => d.code === "TSV041");
  if (warned.length > 0)
    return `warns ${warned.map((d) => `TSV041@${d.span.start.offset}`).join(" ")}`;
  if ("plan" in answer) return answer;
  if (!("said" in answer)) return "a plan";
  // (what each ask opened with, which `answered` appends, is not this test's)
  const ran = answered(plan, 0, false, { scriptStorage: [] }).replace(/ \{.*\}$/u, "");
  return ran === `halted - after ${answer.answers} [${answer.said}]` ? answer : ran;
}

for (const row of ROWS)
  test(`a written optional read known null in a literal: ${row.name}, in every mode`, () => {
    for (const mode of HELD_MODES)
      assert.deepEqual(answerIn(row, mode), row.answer, `${row.name} [${mode.name}]`);
  });
