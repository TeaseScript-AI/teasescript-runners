// A join's element type on the candidate route (#2266, V30 §§12, 16), read in place or through a variable, a
// property, an index or a `load`'s default: two known kinds are a compile error; an operand whose kinds the join does
// not know keeps the base's answer, the result store's check (#5303), two such stay open (decision 65031). Each row
// states its answer before any run; four held modes, plans run.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { runGlobals } from "../../helpers/type-core-route.js";

/** A run's host globals, `null` where left out, and the stored `quantities` where given. */
interface Input {
  readonly hostValue?: SerializableRuntimeValue;
  readonly hostOther?: SerializableRuntimeValue;
  readonly quantities?: SerializableRuntimeValue;
}
/**
 * A compile error TSV044 on a line, its sentence holding `names` where given; or per input what the run says, or
 * `TSR…@line` where it stops.
 */
type Answer =
  | { readonly error: number; readonly names?: string }
  | { readonly runs: readonly (readonly [Input, string])[] };
interface Row {
  readonly name: string;
  readonly source: string;
  readonly answer: Answer;
}
/** What the route gives for a row: its answer where it matches, else what it gave instead. */
type Got = Answer | { readonly refused: string } | string;

const error = (line: number, names?: string): Answer => ({
  error: line,
  ...(names === undefined ? {} : { names }),
});
const runs = (...each: (readonly [Input, string])[]): Answer => ({ runs: each });
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const row = (name: string, lines: string, answer: Answer): Row => ({
  name,
  source: `${lines.replaceAll(" ; ", "\n")}\nexit\n`,
  answer,
});
/** A row in both element orders: `known` the joined element, `peer` the other. */
const both = (name: string, before: string, known: string, peer: string, answer: Answer) => [
  row(`${name}, first`, `${before}let xs = [${known}, ${peer}] ; say xs`, answer),
  row(`${name}, last`, `${before}let xs = [${peer}, ${known}] ; say xs`, answer),
];

const OPEN_FALLBACK =
  "let a: list? = hostValue ; let joined = (hostOther otherwise a) otherwise [9] ; ";
const opens = (first: string, last: string): Answer =>
  runs(
    [{ hostValue: null, hostOther: list("birch") }, first],
    [{ hostValue: null, hostOther: list(1) }, "TSR058@3"],
    [{ hostValue: null, hostOther: list() }, last],
  );

const ROWS: readonly Row[] = [
  // the issue's rows: a join of whole numbers beside a list of text, through a variable and in place
  ...both("a join through a variable", "let held = [1] + [2] ; ", "held", '["x"]', error(2)),
  ...both("a join in place", "", "[1] + [2]", '["x"]', error(1)),
  // the look's forms: `union` in place, a property and an index over a join, a `load`'s join default
  ...both("a union in place", "", "[4].union([8])", '["birch"]', error(1)),
  ...both("a property over a join", "let a = {n: [4] + [8]} ; ", "a.n", '["birch"]', error(2)),
  ...both("an index over a join", "let a = [[4] + [8]] ; ", "a[0]", '["birch"]', error(2)),
  ...both(
    "a load's join default",
    "",
    'load("quantities", default: [4] + [8])',
    '["birch"]',
    error(1),
  ),
  // whole numbers joined with fractions are numbers (V30 §12), whichever comes first
  row(
    "a join of a whole number and a fraction, first",
    'let xs = [[4] + [1.5], ["birch"]] ; say xs',
    error(1, "(list[number])"),
  ),
  row(
    "a join of a fraction and a whole number, last",
    'let xs = [["birch"], [1.5] + [4]] ; say xs',
    error(1, "(list[number])"),
  ),
  // a join of lists holding only `null` decides nothing beside text
  row(
    "a union of lists of null beside text",
    'let a = [null] ; let b = [null] ; let joined = a.union(b) ; let outer = [joined, ["cedar"]] ; say outer',
    runs([{}, '[[null], ["cedar"]]']),
  ),
  // `union` takes a set's elements as a list's, widened alike (V30 §16)
  ...both("a union with a set", "", "[1].union(set[2.5])", '["cedar"]', error(1, "(list[number])")),
  // a `load`'s `union` default: beside text an error; beside whole numbers what is stored, text by the default (V30 §25)
  ...both(
    "a load's union default",
    "",
    'load("quantities", default: [1].union([2]))',
    '["cedar"]',
    error(1),
  ),
  row(
    "a load's union default beside whole numbers",
    'let xs = [load("quantities", default: [1].union([2])), [3]] ; say xs',
    runs(
      [{}, "[[1, 2], [3]]"],
      [{ quantities: list(9) }, "[[9], [3]]"],
      [{ quantities: list("cedar") }, "[[1, 2], [3]]"],
    ),
  ),
  // an open part of a fallback stays open; the text it may hold beside text runs, a whole number stops where it meets
  row(
    "a join of an open fallback beside text, first",
    `${OPEN_FALLBACK}let xs = [joined + ["spruce"], ["cedar"]] ; say xs`,
    opens('[["birch", "spruce"], ["cedar"]]', '[["spruce"], ["cedar"]]'),
  ),
  row(
    "a join of an open fallback beside text, last",
    `${OPEN_FALLBACK}let xs = [["cedar"], joined + ["spruce"]] ; say xs`,
    opens('[["cedar"], ["birch", "spruce"]]', '[["cedar"], ["spruce"]]'),
  ),
  row(
    "a union of an open fallback beside text, first",
    `${OPEN_FALLBACK}let xs = [joined.union(["spruce"]), ["cedar"]] ; say xs`,
    opens('[["birch", "spruce"], ["cedar"]]', '[["spruce"], ["cedar"]]'),
  ),
  row(
    "a union of an open fallback beside text, last",
    `${OPEN_FALLBACK}let xs = [["cedar"], joined.union(["spruce"])] ; say xs`,
    opens('[["cedar"], ["birch", "spruce"]]', '[["cedar"], ["spruce"]]'),
  ),
  // controls: what the language asks no element kind of stays open (V30 §13; decision 65031 and 65037)
  // an open list beside known ones that conflict leaves their conflict, wherever it stands (r4-480)
  row(
    "an open list after a union and text",
    'let open: list = hostValue ; let xs = [[1].union([2]), ["elm"], open] ; say xs',
    error(2),
  ),
  row(
    "an open list before a join and text",
    'let open: list = hostValue ; let xs = [open, [1] + [2], ["elm"]] ; say xs',
    error(2),
  ),
  row(
    "an open list between two literals",
    'let open: list = hostValue ; let xs = [[1], open, ["elm"]] ; say xs',
    error(2),
  ),
  // a set joins in a `union` as a list does, the result of the receiver's kind (V30 §16)
  row(
    "a union of a set and text",
    'let joined = set[1].union(["elm"]) ; say joined',
    error(1, "set[integer | string]"),
  ),
  row(
    "a union of a list and a set of text",
    'let joined = [1].union(set["elm"]) ; say joined',
    error(1, "list[integer | string]"),
  ),
  row("a union of two sets", 'say set[1].union(set["elm"])', error(1, "union() would mix")),
  row(
    "a union of a set and fractions",
    "let joined = set[1].union([2.5]) ; say joined",
    runs([{}, "[1, 2.5]"]),
  ),
  row(
    "a union of a list and a set",
    "let joined = [1].union(set[2]) ; say joined",
    runs([{}, "[1, 2]"]),
  ),
  row(
    "an open list",
    "let a: list = hostValue ; say a",
    runs([{ hostValue: list("cedar", 1) }, '["cedar", 1]']),
  ),
  row(
    "a join of two open lists",
    "let a: list = hostValue ; let b: list = hostOther ; let joined = a + b ; say joined",
    runs([{ hostValue: list("cedar"), hostOther: list(1) }, '["cedar", 1]']),
  ),
  row(
    "a union of two open lists",
    "let a: list = hostValue ; let b: list = hostOther ; let joined = a.union(b) ; say joined",
    runs([{ hostValue: list("cedar"), hostOther: list(1) }, '["cedar", 1]']),
  ),
  // a join of whole numbers beside whole numbers
  row(
    "a join beside whole numbers",
    "let xs = [[1] + [2], [3]] ; say xs",
    runs([{}, "[[1, 2], [3]]"]),
  ),
];

const OPTIONS = { globals: ["hostValue", "hostOther"] };

/** What the route gives for a row in one mode, in the row's answer's form. */
function answerIn(row: Row, mode: (typeof HELD_MODES)[number]): Got {
  let compiled;
  try {
    compiled = mode.run(() =>
      compileProjectWithBackend(
        [{ path: "main.tease", source: row.source }],
        OPTIONS,
        CORE_BACKEND,
      ),
    );
  } catch (thrown) {
    if (!(thrown instanceof CandidateOutsideSlice)) throw thrown;
    return { refused: thrown.what };
  }
  const { plan, diagnostics } = compiled;
  const { answer } = row;
  if (plan === null) {
    const errors = diagnostics.filter((d) => d.severity === "error");
    return "error" in answer &&
      errors.length > 0 &&
      errors.every((d) => d.code === "TSV044" && d.span.start.line === answer.error - 1) &&
      (answer.names === undefined || errors.every((d) => d.message.includes(answer.names!)))
      ? answer
      : `errors ${errors.map((d) => `${d.code}@${d.span.start.line + 1} ${d.message}`).join(" | ")}`;
  }
  if (!("runs" in answer)) return "a plan";
  return runs(
    ...answer.runs.map(([input]): readonly [Input, string] => {
      const globals: Record<string, SerializableRuntimeValue> = {
        hostValue: input.hostValue ?? null,
        hostOther: input.hostOther ?? null,
      };
      const ran = runGlobals(
        plan,
        globals,
        input.quantities === undefined
          ? undefined
          : [{ key: "quantities", value: input.quantities }],
      );
      if (ran.failure === null) return [input, ran.said.map((each) => each.text).join(" | ")];
      const [code, at] = ran.failure.split("@");
      const line = row.source.slice(0, Number(at!.split(":")[0])).split("\n").length;
      return [input, `${code}@${line}`];
    }),
  );
}

for (const row of ROWS)
  test(`${row.name}: V30's answer in every mode`, () => {
    for (const mode of HELD_MODES)
      assert.deepEqual(answerIn(row, mode), row.answer, `${row.name} [${mode.name}]`);
  });
