// A list's `+` on the candidate route (#4309): its join's check, its operands' written elements and a loop storing into
// its loop variable (V30 §§12, 16). A typed default of a `+` keeps the base's answer (#4576), so a read below one gives
// no plan or V30's error. Each row states V30's answer before any run, or the sentence its issue holds the form by.
// Compiled in the four held modes, plans run.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { OPTIONS, answered } from "../../helpers/type-core/type-core-candidate-asks-setup.js";

const WHOLE_WITH_NUMBERS = "a join of a written type's whole numbers with numbers";
/** A row whose form the route refuses by any sentence (#4575). */
const ANY = "any";

/**
 * V30's answer: a compile error at the first `at` in the source, of `code` (or, where the route gives another code at
 * V30's site, a note in its issue, of `or`), or what the plan's run says.
 */
type Answer =
  { readonly error: string; readonly at: string; readonly or?: string } | { readonly said: string };
interface Row {
  readonly name: string;
  readonly source: string;
  readonly answer: Answer;
  /** The sentence the route may refuse the form by instead, under its issue (`ANY`: any sentence). */
  readonly held?: string;
}

const error = (code: string, at: string, or?: string): Answer => ({
  error: code,
  at,
  ...(or === undefined ? {} : { or }),
});
const plays = (said: string): Answer => ({ said });
const row = (name: string, lines: string, answer: Answer, held?: string): Row => ({
  name,
  source: `${lines.replaceAll(" | ", "\n")}\nexit\n`,
  answer,
  ...(held === undefined ? {} : { held }),
});

const ROWS: readonly Row[] = [
  // the join's check: `union` takes a list's `+` mixed-element check, `intersection` none
  row(
    "a union of booleans and text",
    'let seed: list[boolean] = [true] | let xs = seed.union(["a"]) | say xs[0]',
    error("TSV044", "seed.union"),
  ),
  row(
    "an intersection of booleans and text",
    'let seed: list[boolean] = [true] | let xs = seed.intersection(["a"]) | say xs.length',
    plays("0"),
  ),
  // whole numbers from a written type joined with numbers (#4574): both orders, inferred and written controls, a
  // landing and a `+=`
  row(
    "a written list plus numbers",
    "let seed: list[integer] = [1] | let xs = seed + [2.5] | say xs[1]",
    plays("2.5"),
    WHOLE_WITH_NUMBERS,
  ),
  row(
    "numbers plus a written list",
    "let seed: list[integer] = [1] | let xs = [2.5] + seed | say xs[1]",
    plays("1"),
    WHOLE_WITH_NUMBERS,
  ),
  row("inferred whole numbers plus numbers", "let xs = [1] + [2.5] | say xs[1]", plays("2.5")),
  row("numbers plus inferred whole numbers", "let xs = [2.5] + [1] | say xs[1]", plays("1")),
  row(
    "written numbers plus written whole numbers",
    "let seed: list[integer] = [1] | let ns: list[number] = [2.5] | let xs = ns + seed | say xs[1]",
    plays("1"),
  ),
  row(
    "written numbers' union with written whole numbers",
    "let seed: list[integer] = [1] | let ns: list[number] = [2.5] | let xs = ns.union(seed) | say xs[1]",
    plays("1"),
  ),
  row(
    "numbers plus a written list, into a written number list",
    "let seed: list[integer] = [1] | let xs: list[number] = [2.5] + seed | say xs[1]",
    plays("1"),
  ),
  row(
    "a fraction added onto a strict new list",
    "let seed: list[integer] = [1] | let xs = seed + [] | xs += [2.5] | say xs[1]",
    error("TSV041", "[2.5]", "TSV044"),
  ),
  // an operand of a list's `+` that reads a binding with a written type gives its elements that type
  row(
    "a written open list of a fraction plus whole numbers, into an integer",
    "let a: list = [2.5] | let xs = a + [2] | let y: integer = xs[0] | say y",
    plays("failed TSR058@54:59 after 0 []"),
  ),
  row(
    "whole numbers plus a written open list of a fraction, saved under a typed load",
    'let a: list = [2.5] | let xs = [2] + a | let z: list[integer] = load("k", default: []) | save [xs[1]] as "k" | say "saved"',
    plays("failed TSR058@88:95 after 0 []"),
    "a saved value whose type the analysis did not settle",
  ),
  row(
    "a written nested list plus a literal, its element's element into an integer",
    "let a: list[list[integer]] = [[1]] | let xs = a + [[2]] | let y: integer = xs[0][0] | say y",
    plays("1"),
  ),
  // a loop over a place, an element of one, a literal, a plus or a written dict's default (#4575), storing into its
  // loop variable, into another place, or reading
  row(
    "a loop over a plus, storing a fraction",
    "let seed: list[integer] = [1] | for v in seed + [] { |   v = 2.5 |   say v | }",
    plays("2.5"),
  ),
  row(
    "a loop over a plus storing into another list's element",
    "let seed: list[integer] = [1] | let ys = [0] | for v in seed + [2] { |   ys[0] = v | } | say ys[0]",
    plays("2"),
  ),
  row(
    "a loop over a plus, reading only, between stores of its name before and after it",
    "let seed: list[integer] = [1] | if true { |   let v = 1 |   v = 2 |   say v | } | for v in seed + [2] { |   say v | } | let v = 5 | v = 6 | say v",
    plays("2 | 1 | 2 | 6"),
  ),
  row(
    "a loop over a plus storing a fraction, after a store of its name in a block before it",
    "let seed: list[integer] = [1] | if true { |   let v = 1 |   v = 2 | } | for v in seed + [] { |   v = 2.5 |   say v | }",
    plays("2.5"),
  ),
  row(
    "a loop over a written dict's load default, a fraction into its value",
    'let d: dict[string, integer] = dict{ a: 1 } | for k, v in load("k", default: d) { |   v = 2.5 |   say v | }',
    plays("2.5"),
  ),
  // a loop over a value no variable holds (#5691): its variable has the element's type, as a copy
  row(
    "a loop over a text's words, storing text",
    'let line = "a b" | for word in line.split(" ") { |   word = word.uppercase() |   say word | }',
    plays("A | B"),
  ),
  row(
    "a loop over a text's words, storing a number",
    'let line = "a" | for word in line.split(" ") { |   word = 2 | }',
    error("TSV041", "2"),
  ),
  row(
    "a loop over a function's new list, storing a fraction",
    "function make { |   return [1, 2] | } | for v in make() { |   v += 0.5 |   say v | }",
    plays("1.5 | 2.5"),
  ),
  row(
    "a loop over an element of a written list, storing a fraction",
    "let seed: list[list[integer]] = [[1]] | for v in seed[0] { |   v = 2.5 |   say v | }",
    plays("2.5"),
  ),
  row(
    "a loop over a literal of an inferred variable, storing a fraction",
    "let a = 1 | for v in [a] { |   v = 2.5 |   say v | }",
    plays("2.5"),
  ),
  row(
    "a loop over a literal of null, storing a number",
    "for v in [null] { |   v = 2 |   say v | }",
    plays("2"),
  ),
  // a typed default of a list's `+`, read by a `get`: refused as at the base (#4575, #4576)
  row(
    "a store into a get of a typed load's plus default",
    'let seed: list[integer] = [1] | let xs = load("k", default: seed + []) | let x = xs.get(0, default: 0) | x = 2.5 | say x',
    error("TSV041", "2.5"),
    ANY,
  ),
  // a read below a set operation's result is a copy, which takes its source's type but not its strictness: a fraction
  // makes it a number (the owner's decision on #4575, comment 47725)
  row(
    "a loop over a literal of a union's first, through a variable",
    "let seed: list[integer] = [1] | let ys = [seed.union([]).first] | for v in ys { |   v = 2.5 |   say v | }",
    plays("2.5"),
  ),
  row(
    "a loop over a literal of a union held in a literal's cell",
    "let seed: list[integer] = [1] | for v in [[seed.union([])][0][0]] { |   v = 2.5 |   say v | }",
    plays("2.5"),
  ),
  row(
    "a loop over a literal of a get of a variable holding a union",
    "let seed: list[integer] = [1] | let xs = seed.union([]) | for v in [xs.get(0, default: 0)] { |   v = 2.5 |   say v | }",
    plays("2.5"),
  ),
  row(
    "a store into a get of a variable holding a union",
    "let seed: list[integer] = [1] | let xs = seed.union([]) | let x = xs.get(0, default: 0) | x = 2.5 | say x",
    plays("2.5"),
  ),
];

/** The route's answer to a row in a mode, in the row's terms. */
function answerIn(
  { source, answer }: Row,
  mode: (typeof HELD_MODES)[number],
): Answer | { readonly refused: string } | string {
  let compiled;
  try {
    compiled = mode.run(() =>
      compileProjectWithBackend([{ path: "main.tease", source }], OPTIONS, CORE_BACKEND),
    );
  } catch (thrown) {
    if (!(thrown instanceof CandidateOutsideSlice)) throw thrown;
    return { refused: thrown.what };
  }
  const { plan, diagnostics } = compiled;
  if (plan === null) {
    const at = "error" in answer ? source.indexOf(answer.at) : -1;
    const codes = "error" in answer ? [answer.error, answer.or] : [];
    const found = diagnostics.some(
      (d) => d.severity === "error" && d.span.start.offset === at && codes.includes(d.code),
    );
    return found
      ? answer
      : `errors ${diagnostics.map((d) => `${d.code}@${d.span.start.offset}`).join(" ")}`;
  }
  if (!("said" in answer)) return "a plan";
  const ran = answered(plan, null, false, { scriptStorage: [] });
  return plays(ran === `halted - after 0 [${answer.said}]` ? answer.said : ran);
}

for (const row of ROWS)
  test(`${row.name}: V30's answer, or the refusal its issue holds, in every mode`, () => {
    for (const mode of HELD_MODES) {
      const got = answerIn(row, mode);
      const at = `${row.name} [${mode.name}]`;
      if (row.held !== undefined && typeof got === "object" && "refused" in got) {
        if (row.held !== ANY) assert.equal(got.refused, row.held, at);
      } else assert.deepEqual(got, row.answer, at);
    }
  });
