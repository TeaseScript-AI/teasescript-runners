// `add` and `addAll` on the candidate route (#3706): on a `let` its own adds alone change (#4321), past their gates with
// their element check (#5691), and on a value no name holds (#4142). The table of cases, each row's V30 answer or the
// sentence the route refuses it by (with the issue holding its form) stated before any compiler runs, compiled in the
// four held modes, plans played as generated code; then family G.

import assert from "node:assert/strict";
import test from "node:test";

import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playGenerated } from "../../helpers/generated-play/generated-play.js";
import { MODES, inMode, publishedRoute, typeCheckPlaces } from "../../helpers/type-core-oracles.js";
import { emittedSession } from "../../helpers/type-core/emitted-build.js";
import type { Mode } from "../../helpers/type-core-oracles-modes.js";
import { type FamilyRow, familyRows, walkRows } from "../../helpers/type-core/insertions-family.js";

const GLOBALS = ["hostValue", "hostFlag", "hostOther"];
const RECEIVER =
  "an add to a list or set other than one started empty and changed only by its own adds";
const ELEMENT = "an add to a list or set whose element type the analysis does not settle";
const OWED = "an add whose argument check cannot be published where it is owed";
const ORDER = "an expression whose order leaves a literal cell's check no place";
const NOT_A_LIST = "an addAll of a value that is no list";
const OUTSIDE_STORE = "a store of outside data that the analysis cannot show fits its place";
const NO_STORE = "a check that no store takes";
const CELL_ORDER = "an expression whose order leaves a literal cell's check no place";
const CELL_TYPE = "a literal cell whose complete type is not established";
const TEMPORARY = "this add to a value no name holds";

type Globals = Readonly<Record<string, SerializableRuntimeValue>>;
/** A run's end: what it said, then the code it stopped with, if it failed. */
type End = readonly string[];
type Answer =
  | { readonly runs: readonly { readonly globals: Globals; readonly end: End }[] }
  | { readonly error: string }
  | { readonly refused: string };

/** A plan's runs as played; a run that ends otherwise than as an `End` says how in text. */
type Played = {
  readonly runs: readonly { readonly globals: Globals; readonly end: End | string }[];
};

interface Row {
  readonly name: string;
  readonly source: string;
  readonly answer: Answer;
}

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const ONE: readonly Globals[] = [{ hostValue: 2 }, { hostValue: 2.5 }, { hostValue: "x" }];
const BULK: readonly Globals[] = [list(2), list(2, "x"), list("x", 2), "x", list(2.5)].map(
  (hostValue) => ({ hostValue }),
);
const NONE: readonly Globals[] = [{}];
const plays = (runs: readonly Globals[], ...ends: End[]): Answer => {
  assert.equal(runs.length, ends.length);
  return { runs: runs.map((globals, at) => ({ globals, end: ends[at]! })) };
};
const error = (code: string): Answer => ({ error: code });
const refused = (what: string): Answer => ({ refused: what });
/** A row whose source is its lines joined by " | ". */
const row = (name: string, lines: string, answer: Answer): Row => ({
  name,
  source: `${lines.split(" | ").join("\n")}\nexit\n`,
  answer,
});
/** A helper whose result is written `list[string]` (#6305), in a row's lines. */
const KEEP = "function keep(items: list[string]): list[string] { | return items | }";

// The plan's table (V30, ADR 0021 rules 1.1 to 1.8): the brief's first rows (a check lost at an insertion, a later
// decider), known operands, placements, then the controls that stay refused, a lifted add whose inferred element holds
// a list or a set among them (#5780). "TSR058" is a run stopped by the call's check, "TSR058 x" one stopped at the
// source text `x`; "TSV043" an `addAll` of no list.
const ROWS: readonly Row[] = [
  row(
    "L1 lost check, add",
    "let xs = [] | xs.add(1) | xs.add(hostValue) | say xs[1], instant",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "L2 lost check, addAll of an outside list",
    "let xs = [] | xs.add(1) | xs.addAll(hostValue) | say xs.length, instant",
    plays(BULK, ["2"], ["TSR058"], ["TSR058"], ["TSV043"], ["TSR058"]),
  ),
  row(
    "L3 lost check, addAll of a list holding an outside value (#4461)",
    "let xs = [] | xs.addAll([1]) | xs.addAll([hostValue]) | say xs[1], instant",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "D1 later decider, add",
    "let xs = [] | xs.add(hostValue) | xs.add(1) | say xs[0], instant",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "D2 later decider, addAll",
    "let xs = [] | xs.addAll(hostValue) | xs.addAll([1]) | say xs[0], instant",
    plays(BULK, ["2"], ["TSR058"], ["TSR058"], ["TSV043"], ["TSR058"]),
  ),
  row(
    "D3 later decider past a branch",
    "let xs = [] | if hostFlag { | xs.add(hostValue) | } | xs.add(1) | say xs.length, instant",
    plays(
      [
        { hostFlag: true, hostValue: "x" },
        { hostFlag: false, hostValue: "x" },
        { hostFlag: true, hostValue: 2 },
      ],
      ["TSR058"],
      ["1"],
      ["2"],
    ),
  ),
  row(
    "D4 V30's division before a later text",
    'let ys = [] | ys.add(hostValue / 4) | ys.add("a") | say ys.length, instant',
    refused(OUTSIDE_STORE),
  ),
  row(
    "K1 widening by a fraction",
    "let xs = [] | xs.add(1) | xs.add(2.5) | say xs[1], instant",
    plays(NONE, ["2.5"]),
  ),
  row("K2 known conflict", 'let xs = [] | xs.add(1) | xs.add("a")', error("TSV041")),
  row(
    "K3 text first",
    'let xs = [] | xs.add("a") | xs.add("b") | say xs[1], instant',
    plays(NONE, ["b"]),
  ),
  row(
    "K4 addAll widening",
    "let xs = [] | xs.addAll([1, 2]) | xs.addAll([2.5]) | say xs[2], instant",
    plays(NONE, ["2.5"]),
  ),
  row(
    "K5 addAll conflict, first position",
    'let xs = [] | xs.addAll([1]) | xs.addAll(["a", 2])',
    error("TSV044"),
  ),
  row(
    "K6 addAll conflict, second position",
    'let xs = [] | xs.addAll([1]) | xs.addAll([2, "a"])',
    error("TSV044"),
  ),
  row(
    "K23 addAll conflict, one kind",
    'let xs = [] | xs.addAll([1]) | xs.addAll(["a", "b"])',
    error("TSV041"),
  ),
  row(
    "K7 add then addAll widening",
    "let xs = [] | xs.add(1) | xs.addAll([2.5]) | say xs[1], instant",
    plays(NONE, ["2.5"]),
  ),
  row(
    "K8 an empty addAll decides nothing",
    'let xs = [] | xs.addAll([]) | xs.add("a") | say xs[0], instant',
    plays(NONE, ["a"]),
  ),
  row(
    "K9 null first",
    "let xs = [] | xs.add(null) | xs.add(1) | say xs.length, instant",
    plays(NONE, ["2"]),
  ),
  row(
    "K10 nested list widening",
    "let xs = [] | xs.add([1]) | xs.add([2.5]) | say xs[1][0], instant",
    plays(NONE, ["2.5"]),
  ),
  row("K11 nested list conflict", 'let xs = [] | xs.add([1]) | xs.add(["a"])', error("TSV041")),
  row(
    "K12 nested list, outside element (#4461)",
    "let xs = [] | xs.add([1]) | xs.add([hostValue]) | say xs[1][0], instant",
    refused(OWED),
  ),
  row(
    "K13 object widening",
    "let xs = [] | xs.add({n: 1}) | xs.add({n: 2.5}) | say xs[1].n, instant",
    plays(NONE, ["2.5"]),
  ),
  row("K14 object conflict", 'let xs = [] | xs.add({n: 1}) | xs.add({n: "a"})', error("TSV041")),
  row(
    "K15 object, outside property (#4461)",
    "let xs = [] | xs.add({n: 1}) | xs.add({n: hostValue}) | say xs[1].n, instant",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "K16 integer-only read before a later fraction",
    'let xs = [] | xs.add(1) | repeat xs[0] { | say "r", instant | } | xs.add(2.5)',
    error("TSV011"),
  ),
  row(
    "K17 interpolated text",
    'let xs = [] | xs.add("n") | xs.add("v${hostValue}") | say xs[1], instant',
    plays([{ hostValue: 2 }], ["v2"]),
  ),
  row(
    "K18 a copy read after the adds",
    "let xs = [] | xs.add(1) | let ys = xs | say ys[0], instant",
    plays(NONE, ["1"]),
  ),
  // (the copy takes its element type from the list the loop surely filled, not from its own later store, #8074)
  row(
    "K18a a store into a copy of a list a loop filled",
    'let xs = [] | for v in [3, 4] { xs.add(v) } | let ys = xs | ys[0] = "three"',
    error("TSV041"),
  ),
  row(
    "K18b an add to a copy of a list a loop filled",
    'let xs = [] | for v in [3, 4] { xs.add(v) } | let ys = xs | ys.add("three")',
    error("TSV041"),
  ),
  row(
    "K19 receiver in parentheses",
    "let xs = [] | (xs).add(1) | (xs).add(2.5) | say xs[1], instant",
    plays(NONE, ["2.5"]),
  ),
  row(
    "K20 two lists",
    'let xs = [] | let ys = [] | xs.add(1) | ys.add("a") | say ys[0], instant',
    plays(NONE, ["a"]),
  ),
  row(
    "K21 the receiver's own length as operand",
    "let xs = [] | xs.add(xs.length) | xs.add(2.5) | say xs[1], instant",
    plays(NONE, ["2.5"]),
  ),
  row(
    "K22 addAll of the receiver itself",
    "let xs = [] | xs.add(1) | xs.addAll(xs) | say xs.length, instant",
    plays(NONE, ["2"]),
  ),
  row(
    "P1 in a function",
    "function f { | let xs = [] | xs.add(1) | xs.add(hostValue) | say xs[1], instant | } | f()",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "P2 in a function, known conflict",
    'function f { | let xs = [] | xs.add(1) | xs.add("a") | } | f()',
    error("TSV041"),
  ),
  row(
    "P3 a loop's own list",
    "repeat 2 { | let xs = [] | xs.add(1) | xs.add(hostValue) | say xs[1], instant | }",
    plays(ONE, ["2", "2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "P4 adds in a loop",
    "let xs = [] | for v in [1, 2] { | xs.add(v) | } | xs.add(hostValue) | say xs[2], instant",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "P5 an add in a branch",
    "let xs = [] | if hostFlag { | xs.add(1) | } | xs.add(2.5) | say xs.length, instant",
    plays([{ hostFlag: true }, { hostFlag: false }], ["2"], ["1"]),
  ),
  row(
    "P6 a function's list, a loop's adds",
    "function f { | let xs = [] | for v in [1, 2] { | xs.add(v) | } | xs.add(hostValue) | say xs[2], instant | } | f()",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "P7 a two-variable loop's value",
    "let d = dict{a: 1, b: 2} | let xs = [] | for k, v in d { | xs.add(v) | } | xs.add(2.5) | say xs.length, instant",
    plays(NONE, ["3"]),
  ),
  row(
    "P8 a two-variable loop's value, then text",
    'let d = dict{a: 1} | let xs = [] | for k, v in d { | xs.add(v) | } | xs.add("a")',
    error("TSV041"),
  ),
  row(
    "C1 typed copy (#4214)",
    "let t: list[integer] = [1] | let xs = t | xs.add(2.5) | say xs[1], instant | say t.length, instant",
    plays(NONE, ["2.5", "1"]),
  ),
  row(
    "C3 operation through an earlier add (#4309)",
    "let seed: list[integer] = [1] | let xs = [] | xs.addAll(seed.difference([9])) | xs.add(hostValue) | say xs[1], instant",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "C4 nonempty start (#3706)",
    "let xs = [1] | xs.add(2.5) | say xs[1], instant",
    plays(NONE, ["2.5"]),
  ),
  row("C5 written receiver (#4214)", "let xs: list[integer] = [] | xs.add(2.5)", error("TSV041")),
  row(
    // (a receiver whose every store is a list or set literal: its element is its own place's, whatever else changes it
    // in place, so its settled element's check stands at its adds in any body, #3706)
    "C6 another writer: clear (#3706)",
    "let xs = [] | xs.add(1) | xs.clear() | xs.add(2.5) | say xs[0], instant",
    plays(NONE, ["2.5"]),
  ),
  row(
    "C7 another writer: assignment (#3706)",
    "let xs = [] | xs.add(1) | xs = [2] | say xs[0], instant",
    plays(NONE, ["2"]),
  ),
  row(
    "C8 another writer: element store (#3706)",
    "let xs = [] | xs.add(1) | xs[0] = 2.5 | say xs[0], instant",
    plays(NONE, ["2.5"]),
  ),
  row(
    "C9 receiver captured by a function, called after its let and before it (#3706)",
    "let early = hostValue == 1 | function f { | xs.add(1) | } | if early { | f() | } | let xs = [] | f() | say xs[0], instant",
    plays([{ hostValue: 0 }, { hostValue: 1 }], ["1"], ["TSR070"]),
  ),
  row(
    "C20 a copy assigned to the receiver (#3706)",
    "let ys = [] | let xs = [1] | xs = ys | xs.add(2) | say xs.length, instant | say ys.length, instant",
    plays(NONE, ["1", "0"]),
  ),
  row(
    "C21 a copy of another kind assigned to the receiver (#3706)",
    'let ys = ["a"] | let xs = [] | xs = ys | xs.add(1)',
    error("TSV041"),
  ),
  // (r4-517: an add used as a value, where the walk proves its place file scope, a block registered there, a function's
  // body or a parameter's default, is the add as a statement, then `null`, V30 §16; in a block a function registers it
  // keeps the refusal, #6660)
  row(
    "C10 an add as a value at file scope: its add, then null (r4-517)",
    "let xs = [] | let r = xs.add(1) | say r == null, instant | say xs.length, instant",
    plays(NONE, ["true", "1"]),
  ),
  row(
    "V1 an add's null where no null is taken (r4-517)",
    "let xs = [1] | say xs.add(2) + 1, instant",
    error("TSV043"),
  ),
  row(
    "V2 a value add of another kind into a written list (r4-517)",
    "let xs: list[integer] = [1] | say xs.add(2.5) == null, instant",
    error("TSV041"),
  ),
  row(
    "V3 a value add in a function's body, after a handler in an earlier operand, on its written parameter (r4-517)",
    'function f(b: list[integer]) { | let o = { t: timer async 30 s { | say "e", instant | }, r: b.add(hostValue) } | say o.r == null, instant | say b.length, instant | } | f([1])',
    plays(ONE, ["true", "2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "V4 a value add in a parameter's default (r4-517)",
    "function d(xs: list[integer], r = xs.add(4)) { | say r == null, instant | say xs.length, instant | } | d([1]) | d([1], 5)",
    plays(NONE, ["true", "2", "false", "1"]),
  ),
  row(
    "V5 a value add in a block registered at file scope (r4-517)",
    "let t = timer async 5 ms { | let xs = [1] | say xs.add(2) == null, instant | say xs.length, instant | } | wait 10 ms",
    plays(NONE, ["true", "2"]),
  ),
  row(
    "V6 a value add after a handler in an earlier operand, its function's calls of two kinds: refused, its per-call check none (#6115, r4-517)",
    'function stage(v) { | let bag = [v] | let o = { t: timer async 30 s { | say "e", instant | }, r: bag.add(hostValue) } | say o.r == null, instant | } | stage(1) | stage("a")',
    refused(RECEIVER),
  ),
  row(
    "V7 a value add in a block a function registers: refused (#6660, r4-517)",
    'function g(seed) { | let t = timer async 5 ms { | let xs = [seed] | say xs.add(hostValue) == null, instant | } | wait 10 ms | } | g(1) | g("a")',
    refused(RECEIVER),
  ),
  row(
    "V8 an add's null added at file scope: its list's element takes null (r4-517)",
    "let xs = [1] | xs.add(xs.add(2)) | say xs.length, instant",
    plays(NONE, ["3"]),
  ),
  row(
    "R1 an element as receiver (#4135, r4-514)",
    "let ys = [[1]] | ys[0].add(2) | say ys[0].length, instant",
    plays(NONE, ["2"]),
  ),
  row(
    "R3 a part through a set's member: refused, never widening the set's element (#6567, r4-514)",
    "let s = set[[1]] | s.first.add(2.5) | let xs: list[integer] = s.first",
    refused(RECEIVER),
  ),
  row(
    "R3d a part through a dict's values whose element outside data may be: no TSV067, so refused, though its store goes into nothing (#6567)",
    "let d = dict{ a: hostValue } | d.values[0].items.add(1)",
    refused(RECEIVER),
  ),
  row(
    "R4 a part of a copy whose destination outside data leaves unsettled: refused (r4-514)",
    'let pool: dict[string, number|string] = hostValue | let base = [[5]] | let out = base | out[0].add(pool["a"])',
    refused(RECEIVER),
  ),
  row(
    "C11 narrowed outside decider (#3844)",
    "let s = hostValue | let xs = [] | if s is string { | xs.add(s) | xs.add(7) | }",
    error("TSV041"),
  ),
  row(
    "C12 narrowed outside decider, later outside value (#3844)",
    "let s = hostValue | let xs = [] | if s is string { | xs.add(s) | } | xs.add(hostOther) | say xs.length, instant",
    plays(
      [
        { hostValue: "a", hostOther: "b" },
        { hostValue: "a", hostOther: 1 },
        { hostValue: 1, hostOther: "b" },
        { hostValue: 1, hostOther: 1 },
      ],
      ["2"],
      ["TSR058"],
      ["1"],
      ["TSR058"],
    ),
  ),
  row(
    "C13 typed parse as operand (#5771)",
    "let xs = [] | xs.add(1) | xs.add(fromJson(hostValue, default: 0, files: false)) | say xs[1], instant",
    plays([{ hostValue: "2" }, { hostValue: "1.5" }], ["2"], ["0"]),
  ),
  row(
    "C14 an author function's result as operand (#2686)",
    "function one { | return 1 | } | let xs = [] | xs.add(one()) | xs.add(2.5) | say xs[1], instant",
    plays(NONE, ["2.5"]),
  ),
  row(
    "C15 a parameter as operand (#2686)",
    "function f(n) { | let xs = [] | xs.add(n) | xs.add(2.5) | say xs[1], instant | } | f(1)",
    plays(NONE, ["2.5"]),
  ),
  row(
    "C16 a list adding itself as an element (#3706)",
    "let xs = [] | xs.add(xs) | say xs.length, instant",
    refused(ELEMENT),
  ),
  row(
    "C17 a list adding itself, then outside data (#3706)",
    "let xs = [] | xs.add(xs) | xs.add(hostValue) | say xs.length, instant",
    refused(ELEMENT),
  ),
  row(
    "C18 a narrowed decider below the element, through a copy (#3844)",
    "let s = hostValue | let xs = [] | if s is string { | let o = {n: s} | xs.add(o) | } | xs.add({n: hostOther}) | say xs.length, instant",
    plays(
      [
        { hostValue: "a", hostOther: "b" },
        { hostValue: "a", hostOther: 1 },
        { hostValue: 1, hostOther: "b" },
        { hostValue: 1, hostOther: 1 },
      ],
      ["2"],
      ["TSR058"],
      ["1"],
      ["TSR058"],
    ),
  ),
  row(
    "C19 a set operation's result below the element, through a copy (#4309)",
    "let seed: list[integer] = [1] | let xs = [] | let o = {p: seed.difference([9])} | xs.add(o) | xs.add({p: [hostValue]}) | say xs.length, instant",
    refused(ELEMENT),
  ),
  row(
    "A1 a check inside the argument, an index of a temporary list (#4551)",
    "let xs = [] | xs.add([1, hostValue][0]) | say xs.length, instant",
    plays(ONE, ["1"], ["TSR058 hostValue"], ["TSR058 hostValue"]),
  ),
  row(
    "A2 a check inside the argument, addAll (#4551)",
    "let xs = [] | xs.addAll([[1, hostValue][0]]) | say xs.length, instant",
    plays(ONE, ["1"], ["TSR058 hostValue"], ["TSR058 hostValue"]),
  ),
  row(
    "A3 a check inside the argument, below a property (#4551)",
    "let xs = [] | xs.add({n: [1, hostValue][0]}) | say xs[0].n, instant",
    plays(ONE, ["1"], ["TSR058 hostValue"], ["TSR058 hostValue"]),
  ),
  row(
    "A4 a check inside the argument, an outside index (#4551)",
    "let xs = [] | xs.add([1, hostValue][hostOther]) | say xs.length, instant",
    plays(
      [
        { hostValue: 2, hostOther: 1 },
        { hostValue: 2.5, hostOther: 0 },
        { hostValue: "x", hostOther: 0 },
      ],
      ["1"],
      ["TSR058 hostValue"],
      ["TSR058 hostValue"],
    ),
  ),
  row(
    "A5 a check inside the argument, a temporary list's length (#5691)",
    "let xs = [] | xs.add([1, hostValue].length) | say xs.length, instant",
    refused("an expression whose order leaves a literal cell's check no place"),
  ),
  row(
    "W1 adds in a while loop",
    "let xs = [] | let i = 0 | while i < 1 { | xs.add(i) | i += 1 | } | xs.add(hostValue) | say xs.length, instant",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "E1 a dict element, outside entry (#4461)",
    "let xs = [] | xs.add(dict{n: 1}) | xs.add(dict{n: hostValue}) | say xs.length, instant",
    refused(NO_STORE),
  ),
  row(
    "E2 a dict entry the later entry replaces (#4461)",
    "let xs = [] | xs.add(dict{n: 1}) | xs.add(dict{[hostOther]: hostValue, n: 1}) | say xs.length, instant",
    refused(NO_STORE),
  ),
  row(
    "A6 a temporary list's contains (#4461)",
    "let xs = [] | xs.add([1, hostValue].contains(1)) | say xs.length, instant",
    refused(CELL_ORDER),
  ),
  row(
    "A7 a temporary object's property (#4461)",
    "let xs = [] | xs.add({keep: 1, hidden: [1, hostValue]}.keep) | say xs.length, instant",
    refused(CELL_TYPE),
  ),
  row(
    "N1 a temporary list of proved cells, an index of it",
    "let held = 2 | let xs = [] | xs.add([1, held][0]) | say xs[0], instant",
    plays(NONE, ["1"]),
  ),
  row(
    "N2 a temporary list of proved cells, addAll",
    "let held = 2 | let xs = [] | xs.addAll([[1, held][0]]) | say xs[0], instant",
    plays(NONE, ["1"]),
  ),
  row(
    "N3 a dict of proved cells",
    "let held = 2 | let xs = [] | xs.add(dict{n: held}) | say xs.length, instant",
    plays(NONE, ["1"]),
  ),
  row(
    "O1 a held outside value inside a literal (#4461)",
    "let h = hostValue | let xs = [] | xs.add([h]) | say xs.length, instant",
    refused(OWED),
  ),
  row(
    "O2 a held list of an outside value inside a literal (#4461)",
    "let h = [hostValue] | let xs = [] | xs.add([h]) | say xs.length, instant",
    refused(OWED),
  ),
  row(
    "O3 a held record of an outside value inside a literal (#4461)",
    "let h = {n: hostValue} | let xs = [] | xs.add([h]) | say xs.length, instant",
    refused(OWED),
  ),
  row(
    "O4 a held list of a list of an outside value, a method's receiver and argument (#4461)",
    "let held = [[hostValue]] | let xs = [] | xs.add([held].contains(held)) | say xs[0], instant",
    plays(ONE, ["true"], ["true"], ["true"]),
  ),
  row(
    "O5 an ask in the argument (#3706)",
    'let xs = [] | xs.add(askChoice("q")) | say xs.length, instant',
    plays(NONE, ["q", "1"]),
  ),
  row(
    "O6 a typed transfer in an interpolation (#4461)",
    'function pick(n: integer): integer { | return n | } | let xs = [] | xs.add("a${pick(hostValue)}") | say xs[0], instant',
    plays(ONE, ["a2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "O7 a typed parse in an author call's argument and in a placeholder (#5771)",
    'function pick(n: integer): integer { | return n | } | let xs = [] | xs.add("${pick(fromJson(hostValue, default: 0, files: false))}:${fromJson(hostValue, default: 0, files: false)}") | say xs[0], instant',
    plays([{ hostValue: "2" }, { hostValue: "1.5" }], ["2:2"], ["0:0"]),
  ),
  row(
    "O10 a skipped add of an outside cell beside a decided text cell (#4461)",
    'let xs = [] | xs.add(["a"]) | if hostFlag { | xs.add([1, hostValue]) | } | say "continued", instant',
    refused(OWED),
  ),
  row(
    "O11 a skipped add of a known integer cell beside a decided text cell",
    'let xs = [] | xs.add(["a"]) | if hostFlag { | xs.add([1]) | } | say "continued", instant',
    error("TSV041"),
  ),
  row(
    "S1 addAll of known text (#3706)",
    'let xs = [] | xs.addAll("x") | say xs.length, instant',
    refused(NOT_A_LIST),
  ),
  row(
    "N1 outside data after null",
    "let xs = [] | xs.add(null) | xs.add(hostValue) | xs.add(1) | say xs.length, instant",
    plays(
      [{ hostValue: null }, { hostValue: 2 }, { hostValue: 2.5 }, { hostValue: "x" }],
      ["3"],
      ["3"],
      ["TSR058"],
      ["TSR058"],
    ),
  ),
  row(
    "N2 an outside fallback after a guarded left (#7438)",
    "let word: string? = null | if word != null { exit } | let xs: list[integer|string] = [] | xs.add(word otherwise hostValue) | say xs.length, instant",
    plays([{ hostValue: "b" }, { hostValue: true }], ["1"], ["TSR058"]),
  ),
  // a set `set[]` starts keeps the first of equal members; it has no addAll (V30 §16)
  row(
    "E1 a set keeps one of equal members (#4321)",
    "let xs = set[] | xs.add(1) | xs.add(1) | xs.add(2) | say xs.length, instant",
    plays(NONE, ["2"]),
  ),
  row("E2 a set has no addAll (#4321)", "let xs = set[] | xs.addAll([1])", error("TSV043")),
  // an add on a value no name holds (V30 §16): the change is lost with the copy, TSV067; another known kind, the
  // method's TSV043 (the rest of its forms: `type-core-candidate-temporary-adds.test.ts`)
  row("T1 a list literal (#4142)", "[1].add(2)", error("TSV067")),
  row("T2 in parentheses, addAll (#4142)", "([1]).addAll([2])", error("TSV067")),
  row("T3 a literal's element (#4142)", "[[1]][0].add(2)", error("TSV067")),
  row("T4 an element in parentheses (#4142)", "([[1]])[0].add(2)", error("TSV067")),
  row("T5 an object literal's property (#4142)", "{ xs: [1] }.xs.add(2)", error("TSV067")),
  row("T6 a set literal (#4142)", "set[1].add(2)", error("TSV067")),
  row(
    "T7 a function's result (#4142)",
    "function pick: list[integer] { | return [1] | } | pick().addAll([2])",
    error("TSV067"),
  ),
  row("T8 text, after a save (#4142)", 'save 7 as "count" | "abc".add(2)', error("TSV043")),
  // (the call's own error comes first; TSV067 shows once it is repaired)
  row("T11 two arguments (#4142)", "[1].add(1, 2)", error("TSV020")),
  row("T12 a named argument (#4142)", "[1].add(value: 1)", error("TSV022")),
  // (decision 49707 point 3: the receiver read's own error is not the add's)
  row("T13 text's element, its read an error (#4142)", '"ab"[0].add(2)', refused(TEMPORARY)),
  // (#3706's lifted adds and the limits of a check the plan carries, #5691 design round 2: the check runs on the value
  // its argument gives, after a call that waits or a fallback, on an all-literal argument, and in each call of a function
  // where the receiver's element is fully written)
  row(
    "X1 the check after an argument that waits (#3706)",
    "function later(n: integer): integer { | wait 1 ms | return n | } | let xs: list[integer] = [2] | xs.add(hostValue otherwise later(8)) | say xs.length, instant",
    plays([{ hostValue: null }, { hostValue: 5 }, { hostValue: "x" }], ["2"], ["2"], ["TSR058"]),
  ),
  row(
    "X2 an all-literal argument (#3706)",
    "let xs: list[integer] = [] | xs.add(2) | xs.addAll([3, 4]) | say xs.length, instant",
    plays(NONE, ["3"]),
  ),
  row(
    // (an add in a function body whose element the analysis settles over all calls: one type in every call, #3706)
    "X3 in each call of a function (#3706)",
    "function f(n: integer) { | let xs = [1] | xs.add(hostValue) | say xs[1] + n, instant | } | f(1) | f(2)",
    plays(ONE, ["3", "4"], ["TSR058"], ["TSR058"]),
  ),
  row(
    // (a parameter without a written type gives the element a kind its own does not decide: text in every call)
    "X19 an element a parameter gives through text (#3706)",
    'function f(n) { | let xs = ["a"] | xs.add("${n}") | xs.add(hostValue) | say xs.length, instant | } | f(1) | f("b")',
    plays([{ hostValue: 2 }, { hostValue: "x" }], ["TSR058"], ["3", "3"]),
  ),
  // (a load that is the whole argument reads by its own reader and is checked where it loads, the add's element check
  // beside it (X5, #6048); an `addAll` of no list stays refused (X6, #3706); a typed parse reads by the written type it
  // lands in directly, the list's element included, else by its default's (X10, X14, #5771), and a load by its key's,
  // else by its default's (X15))
  row(
    "X5 an add of a load (#6048)",
    'let xs = [] | xs.add(load("k", default: 0)) | say xs[0], instant',
    plays(NONE, ["0"]),
  ),
  row(
    "X6 an addAll of known text to a written list (#3706)",
    'let xs: list[string] = [] | xs.addAll("x") | say xs.length, instant',
    refused(RECEIVER),
  ),
  // (a receiver's element that holds its own copy nests its own type, so its gates stay: through a `let` too)
  row(
    "X8 a list adding its copy, then outside data (#3706)",
    "let xs = [] | let empty = xs | xs.add(empty) | xs.add(hostValue) | say xs.length, instant",
    refused(ELEMENT),
  ),
  row(
    "X9 a copy with a written type as the receiver (#3706)",
    "let bag = [1] | let xs: list[integer] = bag | xs.add(2) | say xs.length, instant",
    plays(NONE, ["2"]),
  ),
  row(
    "X10 a typed parse as a fallback's value (#5771)",
    "let xs: list[number] = [3] | xs.add(null otherwise fromJson(hostValue, default: 0)) | say xs[1], instant",
    plays([{ hostValue: "1.5" }, { hostValue: "x" }], ["1.5"], ["0"]),
  ),
  row(
    "X14 a typed parse in a batch, and in a list of lists (#5771)",
    "let xs: list[list[number]] = [] | xs.add([fromJson(hostValue, default: 0)]) | xs[0].addAll([fromJson(hostValue, default: 0)]) | say toJson(xs), instant",
    plays([{ hostValue: "1.5" }], ["[[1.5,1.5]]"]),
  ),
  row(
    "X15 a load in a list literal, and one in a parse's default (#5771)",
    'let xs: list[number] = [] | xs.addAll([load("k", default: 0), fromJson(hostValue, default: load("j", default: 2))]) | say toJson(xs), instant',
    plays([{ hostValue: "x" }], ["[0,2]"]),
  ),
  row(
    "X11 a form the argument's walk does not name (#3706)",
    'let xs = [] | xs.add(findImages(where: "a"))',
    refused(OWED),
  ),
  row(
    "X7 a fallback's value added to a list its adds settle (#3706)",
    "let xs = [] | xs.add(1) | xs.add(hostValue otherwise 2) | say xs[1], instant",
    plays([{ hostValue: null }, { hostValue: 5 }, { hostValue: "a" }], ["2"], ["5"], ["TSR058"]),
  ),
  // (a check of the receiver's fully written element plays, a collection in it or not, and an `addAll` checks each
  // member before it appends any, #3706 design round 1)
  row(
    "X12 a written nested element, addAll of outside data (#3706)",
    "let xs: list[list[integer]] = [[3]] | xs.addAll(hostValue) | say xs.length, instant",
    plays([{ hostValue: list(list(2)) }, { hostValue: list(list("a")) }], ["2"], ["TSR058"]),
  ),
  row(
    "X13 a bad later member of an addAll (#3706)",
    "let xs: list[integer] = [3] | xs.addAll(hostValue) | say xs.length, instant",
    plays([{ hostValue: list(2) }, { hostValue: list(2, "a") }], ["2"], ["TSR058"]),
  ),
  // (round 3: a written receiver's proof is its own, never lent through an equal check to an inferred receiver; an
  // optional receiver's fully written element is its written domain, its `null` arm taking no element)
  row(
    "X14 an inferred receiver beside a written one of the same check (#3706)",
    "let primed: list[list[integer]] = [[3]] | primed.add(hostOther) | let xs = [[3]] | xs.add(hostValue)",
    refused(RECEIVER),
  ),
  row(
    "X15 an optional receiver with a fully written element (#3706)",
    'let xs: list[list[integer]]? = [[3]] | xs.add(hostValue) | say "added", instant',
    plays([{ hostValue: list(2) }, { hostValue: list("a") }], ["added"], ["TSR058"]),
  ),
  // (#5780: an inferred element with no list, set or dict at any depth, at an add outside every function body, carries
  // its check; one holding a collection, which a copy of an empty one may fill, keeps its gate)
  row(
    "X16 an inferred scalar element (#5780)",
    "let xs = [4] | xs.add(hostValue) | say xs[1], instant",
    plays(ONE, ["2"], ["TSR058"], ["TSR058"]),
  ),
  row(
    "X17 an inferred element holding a dict, after a scalar's lift (#5780)",
    "let zs = [4] | zs.add(hostValue) | let ys = [dict{seed: 4}] | ys.add(hostOther)",
    refused(RECEIVER),
  ),
  row(
    "X18 an inferred element holding a list (#5780)",
    "let xs = [[4]] | xs.add(hostValue)",
    refused(RECEIVER),
  ),
  // (#5780 round 1: a written element of optional lists nested 25 deep, its domain compared once a node pair)
  row(
    "X19 a written element of nested optional lists (#5780)",
    `let xs: list[${Array.from({ length: 25 }).reduce<string>((type) => `(list[${type}]?)`, "integer")}] = [] | xs.add([]) | xs.add(hostValue) | say xs.length, instant`,
    plays([{ hostValue: list() }, { hostValue: 2 }], ["2"], ["TSR058"]),
  ),
  // (#3706 design round 2: a `let` that `[]` starts in a function, never stored again, takes its element in each run
  // from that run's items, V30 §§11, 12; a value of another kind than an earlier item's stops at its add when it runs,
  // as the owner's order of 2026-12-05 keeps V30's compile error for such a call: compiled, warned, checked)
  row(
    "P2 a later add of another kind in one call (#3706)",
    'function put(v) { | let xs = [] | xs.add({label: v}) | xs.add({label: "b"}) | say xs.length, instant | } | put("a") | put(1)',
    plays(NONE, ["2", "TSR058"]),
  ),
  row(
    "P3 a null item and a null property settle nothing, each call's list its own element (#3706)",
    'function put(v, w) { | let xs = [] | xs.add(null) | xs.add({p: null}) | xs.add({p: v}) | xs.add({p: w}) | say xs.length, instant | } | put("a", "b") | put(1, 2) | put(1, "c")',
    plays(NONE, ["4", "4", "TSR058"]),
  ),
  row(
    "P4 an addAll's later member against its earlier ones (#3706)",
    'function put(v, w) { | let xs = [] | xs.addAll([{p: v}, {p: w}]) | say xs.length, instant | } | put(1, 2.5) | put("a", true)',
    plays(NONE, ["2", "TSR058"]),
  ),
  row(
    "P5 a list in a file's code its function's adds fill (#3706)",
    'let xs = [] | function put(v) { | xs.add({p: v}) | say xs.length, instant | } | put("a") | put(true)',
    plays(NONE, ["1", "TSR058"]),
  ),
  row(
    "P6 a later literal decides no earlier add a call's value decides (#3706)",
    'function put(v) { | let xs = [] | xs.add({f: null}) | xs.add({f: v}) | say "settled", instant | xs.add({f: "end"}) | } | put("start") | put(true)',
    plays(NONE, ["settled", "settled", "TSR058"]),
  ),
  // (the receiver a removal changes, and one outside data fills beside a call's value, keep their gates: an item's
  // comparison cannot stand for the place's element there, V30 §12)
  row(
    "P7 a removal between two adds (#3706)",
    'function put(v, w) { | let xs = [] | xs.add({a: v}) | xs.removeLast() | xs.add({a: w}) | } | put(1, 2) | put("s", "t")',
    refused(RECEIVER),
  ),
  row(
    "P8 outside data beside a call's value, a literal fixing its kind after both (#3706)",
    'function put(v) { | let xs = [] | xs.add({a: v}) | xs.add({a: hostValue}) | xs.add({a: 1}) | } | put(1) | put("s")',
    refused(ELEMENT),
  ),
  // (outside data at a property a later literal fixes is checked by that kind at its own add, a step's name too; the
  // comparison owns a property a call's value decides, clause 2; a batch's cell of outside data its peers fix is
  // checked at the cell, so a later cell's call of an author's function, which no ordered form runs, keeps its gate)
  row(
    "P9 outside data a later literal fixes, beside a call's value at another property (#3706)",
    'function put(v) { | let xs = [] | xs.add({element: hostValue}) | say "kept", instant | xs.add({element: 1}) | xs.add({other: v}) | say xs.length, instant | } | put(4) | put("four")',
    plays([{ hostValue: 3 }, { hostValue: "three" }], ["kept", "3", "kept", "3"], ["TSR058"]),
  ),
  row(
    "P10 a batch of a call's value (#3706)",
    'function put(v) { | let xs = [] | xs.addAll([v]) | say xs.length, instant | } | put(4) | put("four")',
    plays(NONE, ["1", "1"]),
  ),
  row(
    "P11 a batch's cell of outside data its peers fix, before a later cell's call (#3706)",
    'function next: integer { | say "later", instant | return 1 | } | function put(v) { | let xs = [] | xs.addAll([{key: hostValue}, {key: 1}, {later: next()}]) | xs.add({other: v}) | say xs.length, instant | } | put(4) | put("four")',
    refused(ORDER),
  ),
  row(
    "P12 a tested value of outside data beside a literal of its kind (#3706)",
    'function put(w) { | let xs = [] | if hostValue is integer { xs.add({key: hostValue}) } | xs.add({key: 1}) | xs.add({other: w}) | say xs.length, instant | } | put(4) | put("four")',
    plays([{ hostValue: 3 }, { hostValue: "three" }], ["3", "3"], ["2", "2"]),
  ),
  row(
    "P13 a batch of outside data and its fixing peer, a call's value added apart (#3706)",
    'function put(v) { | let xs = [] | xs.addAll([{key: hostValue}, {key: 1}]) | xs.add({other: v}) | say xs.length, instant | } | put(4) | put("four")',
    plays([{ hostValue: 3 }, { hostValue: "three" }], ["3", "3"], ["TSR058 hostValue"]),
  ),
  row(
    "P14 a call's null beside outside data and a literal of its kind (#3706)",
    "function put(v) { | let xs = [] | xs.add({key: hostValue}) | xs.add({key: v}) | xs.add({key: 1}) | say xs.length, instant | } | put(null)",
    plays([{ hostValue: 3 }, { hostValue: "three" }], ["3"], ["TSR058"]),
  ),
  row(
    "P15 a tested outside record beside a literal and a call's value at properties it may have (#3706)",
    'function put(v) { | let xs = [] | if hostValue is object { xs.add(hostValue) } | xs.add({key: 1}) | xs.add({other: v}) | } | put(4) | put("four")',
    refused(ELEMENT),
  ),
  // (ruling 88136 point 7: outside data an add's own type does not carry, as through a local, keeps the element gate, as
  // at the base)
  row(
    "P16 outside data through a local beside a literal of its kind (#3706)",
    'function put(v) { | let xs = [] | let x = hostValue | xs.add({key: x}) | xs.add({key: 1}) | xs.add({other: v}) | } | put(4) | put("four")',
    refused(ELEMENT),
  ),
  row(
    "P17 a batch's null beside outside data a later literal fixes (#3706)",
    'function put(v) { | let xs = [] | xs.addAll([{key: hostValue}, {key: null}]) | xs.add({key: 1}) | xs.add({other: v}) | } | put(4) | put("four")',
    // (the check takes the `null` its sentence names, #8245)
    plays([{ hostValue: 3 }, { hostValue: null }, { hostValue: "three" }], [], [], ["TSR058"]),
  ),
  // (#3706: an element only `null` reaches through an untyped parameter's calls, an add's or a batch's, decides no type
  // and keeps the items' fold)
  row(
    "N1 null at each call of an untyped parameter (#3706)",
    "function put(v) { | let xs = [] | xs.add(v) | say xs.length, instant | } | put(null) | put(null)",
    plays(NONE, ["1", "1"]),
  ),
  row(
    "N2 a batch null alone reaches (#3706)",
    "function put(v) { | let xs = [] | xs.addAll([v, v]) | say xs.length, instant | } | put(null) | put(null)",
    plays(NONE, ["2", "2"]),
  ),
  // (r4-547: several calls that pass a parameter one known kind settle the element as one call does; not where they
  // differ, `null` included, nor beside outside data, which decides nothing in the call that brings it, V30 §§11-12)
  row(
    "SC1 calls that agree, beside an element store (#3706)",
    'let marks = [] | function keep(mark) { | marks.add(mark) | marks[0] = mark | } | keep("red") | keep("blue") | say marks.join(), instant',
    plays(NONE, ["blue, blue"]),
  ),
  row(
    "SC2 a list a helper's result replaces twice (#3706)",
    'function without(items, gone) { | let kept = [] | for item in items { | if item != gone { kept.add(item) } | } | return kept | } | let bag = ["rope", "key", "hat"] | bag = without(bag, "key") | bag.add("lamp") | bag = without(bag, "hat") | say bag.join(), instant',
    plays(NONE, ["rope, lamp"]),
  ),
  row(
    "SC3 an empty list at one call, whose result takes another kind (#3706)",
    'function copy(items) { | let kept = [] | for item in items { kept.add(item) } | return kept | } | let texts = copy(["a"]) | let bag = copy([]) | bag.add(5) | say bag[0], instant',
    refused(RECEIVER),
  ),
  row(
    "SC4 a stored value in one call's list (#3706)",
    'function put(items) { | let xs = [] | xs.add(items[0]) | xs[0] = items[0] | } | let key = "kept" | let kept = load(key, default: 0) | put([kept]) | put([1])',
    refused(RECEIVER),
  ),
  row(
    "F1 a batch returned from a non-list argument carries the nested item into the list (#6475)",
    "function part(p) { | if p is list { return p } | return [p] | } | let xs = [] | xs.addAll(part({v: [1]})) | say toJson(xs), instant",
    plays(NONE, ['[{"v":[1]}]']),
  ),
  row(
    "F2 two parts of one argument must agree at the same element union (#6475)",
    'function put(p) { | let xs = [] | xs.add(p.a) | xs.add(p.b) | } | put({a: 1, b: "x"}) | put({a: 2, b: "y"})',
    plays(NONE, ["TSR058 p.b"]),
  ),
  row(
    "F3 passing the same variables in both orders still checks both parameters (#6475)",
    'function put(p, q) { | let xs = [] | xs.add(p) | xs.add(q) | say toJson(xs), instant | } | let a = 1 | let b = "s" | put(a, b) | put(b, a)',
    plays(NONE, ["TSR058 q"]),
  ),
  // (r4-516: a receiver whose element settles over all writes and calls, a store from a written result's call (#6305,
  // ruling 97886) or any other; outside data each store or index write brings is checked where it lands, V30 §12)
  row(
    "Y1 a receiver stored back from a call whose result is written list[string] (#6305)",
    `${KEEP} | let shelf = ["oak"] | shelf = keep(shelf) | wait 1 s | shelf.add(hostValue) | say shelf.join(","), instant`,
    plays([{ hostValue: "pine" }, { hostValue: 23 }], ["oak,pine"], ["TSR058"]),
  ),
  row(
    "Y4 another store from a call whose result is not written, and the written call inside an identity call (r4-516)",
    `${KEEP} | function through(v) { | return v | } | function other(items) { | let out = items | return out | } | let shelf = ["oak"] | shelf = other(shelf) | shelf = through(keep(shelf)) | shelf.add("end") | say shelf.join(","), instant`,
    plays(NONE, ["oak,end"]),
  ),
  row(
    "Y6 the receiver's own add of outside data in a block it registers (r4-516)",
    `${KEEP} | let shelf = ["oak"] | shelf = keep(shelf) | showPermanentButton "More" { shelf.add(hostValue) } | shelf.add("end") | say shelf.join(","), instant`,
    plays(NONE, ["oak,end"]),
  ),
  row(
    "Y7 an index write of outside data to the receiver, checked where it lands (r4-516)",
    `${KEEP} | let shelf = ["oak"] | shelf = keep(shelf) | shelf[0] = hostValue | shelf.add("end") | say shelf.join(","), instant`,
    plays([{ hostValue: "pine" }, { hostValue: 23 }], ["pine,end"], ["TSR058"]),
  ),
  row(
    "Y8 a result written list[integer] (r4-516)",
    "function counts(n: integer): list[integer] { | return [n] | } | let shelf = counts(2) | shelf.add(3) | say shelf.length, instant",
    plays(NONE, ["2"]),
  ),
  row(
    "Y10 another store of a value that is no list (r4-516)",
    `${KEEP} | let shelf = keep(["oak"]) | shelf = "oak" | shelf.add("end")`,
    error("TSV041"),
  ),
  // (r4-516: a parameter and a global as the receiver, its declaration theirs; a written place strict, V30 §§11-12)
  row(
    "P1 a written parameter as the receiver (r4-516)",
    "function f(b: list[integer]) { | b.add(2) | say b.length, instant | } | f([1])",
    plays(NONE, ["2"]),
  ),
  row(
    "P2 a fraction into a written parameter (r4-516)",
    "function f(b: list[integer]) { | b.add(2.5) | } | f([1])",
    error("TSV041"),
  ),
  row(
    "P3 a global added to in a function called before its declaration in the source (r4-516)",
    "function g { | b.add(2) | } | g() | global b = [1] | say b.length, instant",
    plays(NONE, ["2"]),
  ),
  row(
    "P4 a written union receiver whose items come through a call (r4-516)",
    'function g { | return [1] | } | let b: list[integer|string] = g() | b.add("x") | say b.join(","), instant',
    plays(NONE, ["1,x"]),
  ),
  // (a block shares the parameters and loop variables of the code that creates it, V30 §14; a parameter without a
  // written type there owes each call's own element, #2768, #6660)
  row(
    "BP1 a written parameter as the receiver in a timer's block",
    "function f(b: list[integer]) { | timer async 1 ms { | b.add(2) | } | wait 2 ms | say b.length, instant | } | f([1])",
    plays(NONE, ["2"]),
  ),
  row(
    "BP2 a text into a written parameter in a permanent button's block",
    'function f(b: list[integer]) { | showPermanentButton "B" { | b.add("x") | } | } | f([1])',
    error("TSV041"),
  ),
  row(
    "BP3 a loop variable as the receiver, a copy of its element (V30 §12)",
    "let rows = [[1], [2]] | for r in rows { | r.add(3) | say r.length, instant | } | say rows[0].length, instant",
    plays(NONE, ["2", "2", "1"]),
  ),
  row(
    "BP4 a text into a loop variable of whole numbers",
    'for r in [[1]] { | r.add("x") | }',
    error("TSV041"),
  ),
  // (a host global: outside data decides nothing and owes no element check, V30 §12; its receiver is checked when the
  // script runs, V30 §13)
  row(
    "HG1 a host global as the receiver",
    "hostValue.add(2) | say hostValue.length, instant",
    plays([{ hostValue: list("x") }, { hostValue: 5 }], ["2"], ["TSR016"]),
  ),
  row(
    "HG2 a host global's element as the receiver",
    "hostValue[0].add(9) | say hostValue[0].length, instant",
    plays([{ hostValue: list(list(1, 2)) }], ["3"]),
  ),
];

/**
 * A play of the generated code, saved and resumed at every stop: what it said, then its one failure's code, and the
 * source text it stopped at where `source` is given.
 */
async function played(
  plan: InstructionPlan,
  globals: Globals,
  source?: string,
): Promise<End | string> {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: { seed: 7, globals: { hostValue: null, hostFlag: true, hostOther: null, ...globals } },
    play: "first",
    restoreAtStops: true,
    events,
  });
  const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  const faults = events.flatMap((event) =>
    event.kind !== "runtimeFailure"
      ? []
      : [
          source === undefined
            ? event.code
            : `${event.code} ${source.slice(event.span.start.offset, event.span.end.offset)}`,
        ],
  );
  if (ended === "halted" && faults.length === 0) return said;
  if (ended === "failed" && faults.length === 1) return [...said, faults[0]!];
  return `ended ${ended}, failed ${faults.join(" ")}`;
}

/** The route's answer to a row, alike in the four modes, its plan played as the row's runs say. */
async function answered(source: string, expected: Answer): Promise<Answer | Played | string> {
  const files = [{ path: "main.tease", source }];
  const each = MODES.map((mode) => inMode(mode, () => publishedRoute(files, GLOBALS)));
  if (each.some((one) => one.text !== each[0]!.text)) return "the four modes publish apart";
  const { plan, diagnostics, outside } = each[0]!;
  if (plan === "outside") return refused(outside!);
  const errors = diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
  if (plan === null)
    return "error" in expected && errors.includes(expected.error) ? expected : `errors ${errors}`;
  if (!("runs" in expected)) return "a plan";
  const runs = [];
  for (const { globals, end } of expected.runs) {
    const at = typeof end !== "string" && end.at(-1)?.includes(" ") === true ? source : undefined;
    runs.push({ globals, end: await played(plan, globals, at) });
  }
  return { runs };
}

test("the plan's table: each row as V30 states it, or refused by the sentence of the issue that holds its form", async () => {
  for (const { name, source, answer } of ROWS)
    assert.deepEqual(await answered(source, answer), answer, name);
});

// (#3706 round 3: X12's and X13's adds carry their receiver's written element check; an `addAll` judges each member at
// its argument before it appends any, so a bad later member stops there with the receiver as it was, V30 §16)
test("a lifted addAll carries its element check and judges every member before it appends one", () => {
  const nested = "let xs: list[list[integer]] = [[3]]\nxs.addAll(hostValue)\nexit\n";
  const flat = "let xs: list[integer] = [3]\nwait 1 ms\nxs.addAll(hostValue)\nexit\n";
  for (const mode of MODES)
    for (const [source, check] of [
      [nested, "an element of 'xs' list"],
      [flat, "an element of 'xs' integer"],
    ] as const) {
      const { plan } = inMode(mode, () =>
        publishedRoute([{ path: "main.tease", source }], GLOBALS),
      );
      assert.ok(plan !== null && plan !== "outside", source);
      assert.deepEqual(typeCheckPlaces(plan), [check], source);
    }
  const { plan } = inMode(MODES[0]!, () =>
    publishedRoute([{ path: "main.tease", source: flat }], GLOBALS),
  );
  assert.ok(plan !== null && plan !== "outside");
  for (const form of ["release", "debug"] as const) {
    const session = emittedSession(plan, form, {
      globals: { hostValue: list(2, "x"), hostFlag: true, hostOther: null },
    });
    session.run();
    const held = (): SerializableRuntimeValue | undefined =>
      session
        .inspectState()
        .chain.flatMap((frame) => frame.bindings)
        .find((binding) => binding.name === "xs")?.value;
    const action = session.view().foregroundAction;
    if (action?.kind !== "delay") assert.fail(`${form}: no wait before the addAll`);
    assert.deepEqual(held(), list(3), form);
    const events = [...session.observeTime(action.deadlineMs).events, ...session.run().events];
    const fault = events.find((event) => event.kind === "runtimeFailure");
    if (fault?.kind !== "runtimeFailure") assert.fail(`${form}: no stop`);
    assert.deepEqual(
      [fault.code, flat.slice(fault.span.start.offset, fault.span.end.offset)],
      ["TSR058", "hostValue"],
      form,
    );
    assert.deepEqual(held(), list(3), form);
  }
});

// (#3706 design round 1: the argument's walk takes an ask's operands as `askOperands` gives them; at each, a form with no
// complete operand row, a tag query, keeps the add from lifting, refused at `main`'s first gate, the receiver of a
// literal start; a typed parse, which reads by the place it stands in, lifts (#5771))
test("each ask operand holding an unenumerated form keeps the add refused, and one holding a typed parse does not", async () => {
  const operands: readonly (readonly [string, string, (text: string) => string])[] = [
    ["the question", "let xs = [false]", (text) => `xs.add(askChoice(message: ${text}))`],
    [
      "a named value",
      "let xs = [false]",
      (text) => `xs.add(askChoice(message: "q", true: ${text}, false: "n"))`,
    ],
    [
      "the presentation",
      "let xs = [false]",
      (text) => `xs.add(askChoice prose(align: ${text}) "q")`,
    ],
    ["an option", 'let xs = ["start"]', (text) => `xs.add(askChoice ${text}, "close")`],
    ["the hint", 'let xs = [""]', (text) => `xs.add(askText("q", hint: ${text}))`],
    ["the prefill", 'let xs = [""]', (text) => `xs.add(askText("q", prefill: ${text}))`],
    ["an addAll's list", "let xs = [false]", (text) => `xs.addAll([askChoice(message: ${text})])`],
  ];
  const held = refused(RECEIVER);
  for (const [where, start, at] of operands) {
    const source = `${start}\n${at('"${findImages(where: "a").length}"')}\nexit\n`;
    assert.deepEqual(await answered(source, held), held, where);
  }
  const parse =
    'let xs = [false]\nxs.add(askChoice("${fromJson(hostValue, default: "center")}"))\nexit\n';
  assert.deepEqual(await answered(parse, held), "a plan");
});

test("a lifted add carries its element check, and its value one warning, the analysis's own, where it may fail (#3706)", () => {
  // (r4-493: the check at the call, also for a value no store owes one; V30 "Valid code": a warning says a value may go
  // wrong; an ask's answer and a known value cannot fail the check)
  const ELEMENT_INTEGER = "an element of 'xs' integer";
  const cases: readonly (readonly [
    string,
    readonly string[],
    readonly (readonly [string, string])[],
  ])[] = [
    [
      "let xs = [1]\nxs.add(hostValue otherwise 0)\nexit\n",
      [ELEMENT_INTEGER],
      [["TSV041", "hostValue"]],
    ],
    ['let xs = [false]\nxs.add(askChoice("q"))\nexit\n', ["an element of 'xs' boolean"], []],
    ["let xs = [1]\nxs.add(2)\nexit\n", [ELEMENT_INTEGER], []],
    // (X2's all-literal adds: each carries the integer check, though its value fits)
    [
      "let xs: list[integer] = []\nxs.add(2)\nxs.addAll([3, 4])\nexit\n",
      [ELEMENT_INTEGER, ELEMENT_INTEGER],
      [],
    ],
  ];
  for (const [source, checks, warnings] of cases)
    for (const mode of MODES) {
      const { plan, diagnostics } = inMode(mode, () =>
        publishedRoute([{ path: "main.tease", source }], GLOBALS),
      );
      assert.ok(plan !== null && plan !== "outside", source);
      assert.deepEqual(typeCheckPlaces(plan), checks, source);
      assert.deepEqual(
        diagnostics
          .filter((d) => d.severity === "warning")
          .map((d) => [d.code, source.slice(d.span.start.offset, d.span.end.offset)]),
        warnings,
        `${source} ${JSON.stringify(mode)}`,
      );
    }
});

test("a fresh list takes one element type per call, widening integers beside numbers (#6475)", async () => {
  const rows = [
    "function collect(rows) {",
    "  let xs = []",
    "  for row in rows { xs.add(row) }",
    "  say toJson(xs), instant",
    "}",
    "collect([[1]])",
    'collect([["a"]])',
    "collect([[1],[2.5]])",
    "exit",
  ].join("\n");
  const flat =
    'function put(v) {\nlet xs = []\nxs.add({label: v})\nxs.add({label: v})\n}\nput(1)\nput("a")\nexit\n';
  for (const [source, checks] of [
    [rows, ["an element of 'xs' list"]],
    [flat, ["an element of 'xs' object", "an element of 'xs' object"]],
  ] as const) {
    for (const mode of MODES) {
      const { plan, diagnostics } = inMode(mode, () =>
        publishedRoute([{ path: "main.tease", source }], GLOBALS),
      );
      assert.ok(plan !== null && plan !== "outside", source);
      assert.deepEqual(typeCheckPlaces(plan), checks, source);
      assert.deepEqual(diagnostics, [], source);
      if (source === rows && mode === MODES[0])
        assert.deepEqual(await played(plan, {}), ["[[1]]", '[["a"]]', "[[1],[2.5]]"]);
    }
  }
});

test("every add on a list its items settle carries a check against them, and each that can fail it V30's warning naming its calls (#3706, #6090)", () => {
  const source =
    'function put(v) {\nlet xs = []\nxs.add({label: v})\nxs.add({label: "b"})\n}\nput(1)\nput("a")\nexit\n';
  const calls = 'function relay(w) { put(w) }\nrelay(1)\nrelay("a")\nexit\n';
  const alone = "function put(v) {\nlet xs = []\nxs.add({label: v})\n}\n" + calls;
  const looped =
    "function put(v) {\nlet xs = []\nfor n in [1, 2] {\nxs.add({label: v})\n}\n}\n" + calls;
  const written = [
    "let rows = []",
    "function append(x) {",
    "  rows.add({item: x})",
    "}",
    'let first = showPermanentButton "First" { append(4) }',
    'let third = showPermanentButton "Third" {',
    "  rows.add({item: 5})",
    "}",
    "if false { append(true) }",
    'append("a")',
    "exit",
  ].join("\n");
  for (const mode of MODES) {
    const route = (text: string) =>
      inMode(mode, () => publishedRoute([{ path: "main.tease", source: text }], GLOBALS));
    const { plan, diagnostics } = route(source);
    assert.ok(plan !== null && plan !== "outside", source);
    assert.deepEqual(typeCheckPlaces(plan), [
      "an element of 'xs' first",
      "an element of 'xs' first",
    ]);
    const warned = diagnostics.filter((d) => d.severity === "warning");
    assert.deepEqual(
      warned.map((d) => [d.code, source.slice(d.span.start.offset, d.span.end.offset)]),
      [["TSV078", '{label: "b"}']],
    );
    for (const d of warned) assert.match(d.message, /for the calls on line 6, line 7\.$/u);
    // (a list's only add, in its own run's code, has no earlier item to differ from)
    const one = route(alone);
    assert.ok(one.plan !== null && one.plan !== "outside", alone);
    assert.deepEqual(typeCheckPlaces(one.plan), ["an element of 'xs' first"]);
    assert.deepEqual(one.diagnostics, []);
    // (an only add inside a loop its list's `let` is not in meets the items of the loop's earlier rounds)
    const again = route(looped);
    assert.deepEqual(
      again.diagnostics.map((d) => [d.code, looped.slice(d.span.start.offset, d.span.end.offset)]),
      [["TSV078", "{label: v}"]],
    );
    // (each add's warning names where its own code's runs come from: a function's live calls, a block's registration;
    // and stands in place of the warning of the fixed check it displaces)
    const writers = route(written);
    assert.deepEqual(
      writers.diagnostics
        .filter((d) => d.code === "TSV078" || d.code === "TSV041")
        .map((d) => [d.code, d.message.replace(/^.*, for /u, "")]),
      [
        ["TSV078", "the calls on line 5, line 10."],
        ["TSV078", "the button on line 6."],
      ],
    );
  }
});

test("an add warns only where an item before it on the same list may be of another kind (#6090)", async () => {
  const body = (adds: string, calls = 'put(1, 2)\nput("a", "b")') =>
    `function put(v, w) {\nlet xs = []\n${adds}\nsay xs.length, instant\n}\n${calls}\nexit\n`;
  const control = body("xs.add({k: v})\nwait 1 s\nxs.add({k: w})", 'put(1, 3)\nput("a", false)');
  const rows: readonly (readonly [string, readonly string[], readonly string[]])[] = [
    [control, ["{k: w}"], ["2", "TSR058"]],
    [body("xs.add({k: v})\nxs.add({j: w})"), [], ["2", "2"]],
    [body("xs.add({k: v})\nxs.add({k: null})\nxs.add(null)"), [], ["3", "3"]],
    [body("xs.add({k: v})\nif false { xs.add({k: w}) }"), [], ["1", "1"]],
    [body("if v == w { xs.add({k: v}) } else { xs.add({k: w}) }"), [], ["1", "1"]],
    [body("xs.addAll([{k: v}, {k: w}])"), ["[{k: v}, {k: w}]"], ["2", "2"]],
    [
      "let xs = []\nfunction put(v) { xs.add(v) }\nput(1)\nput(2.5)\nsay xs.length, instant\nexit\n",
      [],
      ["2"],
    ],
    [
      'let xs = []\nfunction put(v) { xs.add({k: v}) }\nput("a")\nif xs.length > 5 { put(1) }\nxs.add({k: 5})\nexit\n',
      ["{k: v}", "{k: 5}"],
      ["TSR058"],
    ],
  ];
  for (const [source, expected, said] of rows)
    for (const mode of MODES) {
      const { plan, diagnostics } = inMode(mode, () =>
        publishedRoute([{ path: "main.tease", source }], GLOBALS),
      );
      assert.ok(plan !== null && plan !== "outside", source);
      assert.deepEqual(
        diagnostics
          .filter((d) => d.code === "TSV078")
          .map((d) => source.slice(d.span.start.offset, d.span.end.offset)),
        expected,
        source,
      );
      if (mode === MODES[0]) assert.deepEqual(await played(plan, {}), said, source);
    }
});

test("a value no name holds: its receiver's error names the call, as a named method's does (#4142)", () => {
  const source = '("crate").addAll([20])\nexit\n';
  for (const mode of MODES) {
    const { plan, diagnostics } = inMode(mode, () =>
      publishedRoute([{ path: "main.tease", source }], GLOBALS),
    );
    const named = diagnostics.map((d) => [
      d.code,
      source.slice(d.span.start.offset, d.span.end.offset),
    ]);
    assert.deepEqual(
      [plan, named],
      [null, [["TSV043", '("crate").addAll([20])']]],
      JSON.stringify(mode),
    );
  }
});

/** Each generated row's route answer in the modes `modesOf` gives, as its judge states it; a plan played as its runs say. */
async function judged(
  rows: readonly FamilyRow[],
  modesOf: (at: number) => readonly Mode[] = () => MODES,
): Promise<void> {
  for (const [at, { name, source, answer }] of rows.entries()) {
    const files = [{ path: "main.tease", source }];
    const each = modesOf(at).map((mode) => inMode(mode, () => publishedRoute(files, GLOBALS)));
    assert.ok(
      each.every((one) => one.text === each[0]!.text),
      `${name}: its modes publish apart`,
    );
    const { plan, diagnostics, outside } = each[0]!;
    if ("refused" in answer) {
      assert.deepEqual([plan, outside], ["outside", answer.refused], name);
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
    for (const { globals, end } of answer.runs) {
      const expected = "fails" in end ? [end.fails] : end;
      assert.deepEqual(
        await played(plan!, globals),
        expected,
        `${name} ${JSON.stringify(globals)}`,
      );
    }
  }
}

test("the family: a list's method × operand × state × placement, whole, and a set's add, each row as its judge states V30's answer", async () => {
  const rows = familyRows();
  // (a list's add and addAll; a set's add at top level, and in the three other placements once)
  assert.equal(new Set(rows.map((r) => r.name)).size, 4 * 3 * 4 + 5 * 3 * 4 + 4 * 3 + 3);
  await judged(rows);
});

test("the walk's family: method × producer × step × leaf × depth, whole, each row in two modes by turns as its judge states", async () => {
  const rows = walkRows();
  // 2 methods × 11 producer placings (directly, 5 below one literal, 5 below two) × 15 steps × 3 leaves
  assert.equal(new Set(rows.map((r) => r.name)).size, 2 * 11 * 15 * 3);
  // (each row in the compiler's own mode and one other, turning over the leaves, the steps and the producers)
  await judged(rows, (at) => [
    MODES[0]!,
    MODES[1 + ((at + Math.floor(at / 3) + Math.floor(at / 45)) % 3)]!,
  ]);
});
