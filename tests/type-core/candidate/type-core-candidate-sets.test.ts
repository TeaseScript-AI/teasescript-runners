// A set literal and a written set type on the candidate route (#4313, #4532): a representative source per form the
// route answers (literal, written type, outside data, member, method, iteration, copy, store, operator, ask), each row's
// V30 answer, or for a choice of set options its list twin's refusal, stated before any compiler runs; compiled in the
// four held modes, plans played as generated code.

import assert from "node:assert/strict";
import test from "node:test";

import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playGenerated } from "../../helpers/generated-play/generated-play.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

type Globals = Readonly<Record<string, SerializableRuntimeValue>>;
/** A run's end: what it said, then the code it stopped with, if it failed. */
type End = readonly string[];
type Answer =
  | { readonly runs: readonly { readonly globals: Globals; readonly end: End }[] }
  | { readonly error: string; readonly line: number }
  | { readonly refused: string };

const set = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "set",
  items,
});
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const says = (...said: string[]): Answer => ({ runs: [{ globals: {}, end: said }] });
const plays = (...runs: (readonly [SerializableRuntimeValue, End])[]): Answer => ({
  runs: runs.map(([hostValue, end]) => ({ globals: { hostValue }, end })),
});
const error = (code: string, line: number): Answer => ({ error: code, line });
const refused = (what: string): Answer => ({ refused: what });

/** A row: its name, its source's lines joined by " | ", and its answer. */
const ROWS: readonly (readonly [string, string, Answer])[] = [
  // a literal: its members' first occurrences in order (V30 §16), its element type their join (V30 §12)
  ["order", "let s = set[3, 1, 3, 2] | for x in s { | say x, instant | }", says("3", "1", "2")],
  ["nested equality", "let s = set[[1, 2], [1, 2], [3]] | say s.length, instant", says("2")],
  ["equal in any order", 'if set[1, 2] == set[2, 1] { | say "same", instant | }', says("same")],
  ["empty", "let s = set[] | say s.length, instant", says("0")],
  [
    "integers and numbers",
    "let s = set[1, 2.5] | let n: number = s.first | say n, instant",
    says("1"),
  ],
  ["mixed", 'let s = set[1, "two"]', error("TSV044", 1)],
  ["a global's start value", "global g = set[1, 1, 2] | say g.length, instant", says("2")],
  // a written type, alone and inside another, with outside data checked where it enters (V30 §13)
  ["written, a store of another type", 'let s: integer set = set["a"]', error("TSV041", 1)],
  [
    "written, outside data",
    "let s: integer set = hostValue | say s.length, instant",
    plays([set(1, 2), ["2"]], [set("a"), ["TSR058"]], [list(1), ["TSR058"]]),
  ],
  [
    "written inside a list, outside data",
    "let xs: (integer set)[] = hostValue | say xs[0].length, instant",
    plays([list(set(1)), ["1"]], [list(set("a")), ["TSR058"]]),
  ],
  [
    "an outside element of a literal",
    "let s = set[1, hostValue] | let i: integer = s.last | say i, instant",
    plays([2, ["2"]], ["a", ["TSR058"]]),
  ],
  // members and methods (V30 §16)
  [
    "members",
    "let s = set[4, 5] | say s.first, instant | say s.last, instant | say s.length, instant",
    says("4", "5", "2"),
  ],
  ["an index", "let s = set[1] | say s[0]", error("TSV043", 2)],
  ["contains", "let s = set[[1, 2]] | say s.contains([1, 2]), instant", says("true")],
  ["clear", "let s = set[1, 2] | s.clear() | say s.length, instant", says("0")],
  ["a list's method", "let s = set[2, 1] | s.sort()", error("TSV043", 2)],
  // iteration, copy and store
  [
    "a loop over outside data",
    "let s: integer set = hostValue | for x in s { | let y: integer = x * 2 | say y, instant | }",
    plays([set(1, 2), ["2", "4"]], [set("a"), ["TSR058"]]),
  ],
  ["a copy", "let a = set[1, 2] | let b = a | b.clear() | say a.length, instant", says("2")],
  [
    "save and load",
    'let s = set[1, 2] | save s as "k" | let t = load("k", default: set[0]) | for x in t { | say x, instant | }',
    says("1", "2"),
  ],
  // an operand of an operator no row takes (V30 §13, ADR 0021 rule 1.8), in both orders
  ["an arithmetic operand, left", "let r = set[1] + 1", error("TSV043", 1)],
  ["a comparison operand, right", "let r = 1 < set[1]", error("TSV043", 1)],
  [
    "a written operand",
    "function f(s: integer set) { | let r = 1 - s | } | f(set[1])",
    error("TSV043", 2),
  ],
  [
    "a written operand beside a joined answer, right",
    "function f(n, bad: integer set) { | let r = n + bad | } | f(4, set[2]) | f(5, set[2])",
    error("TSV043", 2),
  ],
  [
    "a literal operand beside a joined answer, left",
    "function f(n) { | let r = set[1] >= n | } | f(4) | f(5)",
    error("TSV043", 2),
  ],
  // a choice's set option, written in place or computed, judged as a list option is (V30 §19)
  ["a choice of an empty set", "let x = askChoice set[]", refused("a choice without buttons")],
  [
    "a choice of more members than it shows",
    `let x = askChoice set[${Array.from({ length: 4097 }, (_, at) => at + 1).join(", ")}]`,
    refused("a choice of more buttons than it shows"),
  ],
  [
    "a choice object without its text",
    "let x = askChoice set[{value: 1}]",
    refused("an operand its instruction does not take"),
  ],
  [
    "a labelled choice of an object whose text is not shown",
    "let o = {text: [1]} | let x = askChoice k: set[o]",
    refused("an operand its instruction does not take"),
  ],
  [
    "a labelled choice of a computed set of an object whose text is not shown",
    "let o = {text: [7]} | let opts = set[o] | let x = askChoice k: opts",
    refused("an operand its instruction does not take"),
  ],
];

async function played(plan: InstructionPlan, globals: Globals): Promise<End | string> {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: { seed: 7, globals: { hostValue: null, ...globals } },
    play: "first",
    restoreAtStops: true,
    events,
  });
  const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  const faults = events.flatMap((event) => (event.kind === "runtimeFailure" ? [event.code] : []));
  if (ended === "halted" && faults.length === 0) return said;
  if (ended === "failed" && faults.length === 1) return [...said, faults[0]!];
  return `ended ${ended}, failed ${faults.join(" ")}`;
}

test("a representative source of each set form the route answers plans and runs as V30 says or gives today's error, and a choice of set options is refused where its list twin is", async () => {
  for (const [name, lines, answer] of ROWS) {
    const files = [{ path: "main.tease", source: `${lines.split(" | ").join("\n")}\nexit\n` }];
    const each = MODES.map((mode) => inMode(mode, () => publishedRoute(files, ["hostValue"])));
    assert.ok(
      each.every((one) => one.text === each[0]!.text),
      `${name}: the four modes publish apart`,
    );
    const { plan, diagnostics, outside } = each[0]!;
    if ("refused" in answer) {
      // (a projection: a wrongly published plan can be too large for the assertion's diff)
      assert.deepEqual(
        [plan === "outside" ? "outside" : "planned", outside],
        ["outside", answer.refused],
        name,
      );
      continue;
    }
    if (plan === "outside") assert.fail(`${name}: refused, ${outside}`);
    const errors = diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => [d.code, d.span.start.line + 1]);
    if ("error" in answer) {
      assert.deepEqual([plan, errors], [null, [[answer.error, answer.line]]], name);
      continue;
    }
    assert.deepEqual(errors, [], name);
    for (const { globals, end } of answer.runs)
      assert.deepEqual(await played(plan!, globals), end, `${name} ${JSON.stringify(globals)}`);
  }
});
