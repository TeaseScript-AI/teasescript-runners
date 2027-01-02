import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject, compileSource } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InterpreterEvent } from "../../src/runtime/events.js";
import { playGenerated } from "../helpers/generated-play/generated-play.js";
import { loadPlay, type PlayStep, playTrace } from "../helpers/expected-play/trace.js";
import {
  closing,
  Compared,
  type Expected,
  observedAfter,
  says,
  stack,
  waited,
  wrongLines,
} from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A join into a variable appends in place where its right side changes only other variables' lists (#3595), and keeps
// the read-when-evaluated result (V30 §5) wherever the right side may change the target's own list. Each row states
// generated code's lines to its halt at the appended `exit` (`played.ts`).

/** A flat list said element by element, then `end`. */
const said = (value: string) => `for v in ${value} {\n  say v, instant\n}\nsay "end", instant`;
/** A nested list compared with the value it holds. */
const equals = (value: string, expected: string) => `say ${value} == ${expected}, instant`;
/** A function whose timer block takes the first of its shared `x` while `join`'s right side asks, then says `x`. */
const blockDuringAsk = (join: string) => [
  "function f {",
  '  let x = ["a", "b"]',
  "  timer async 1 s {",
  "    x.removeFirst()",
  '    say "during ${x[0]} ${x.length}", instant',
  "  }",
  `  ${join}`,
  '  say "after ${x[0]} ${x[1]} ${x[2]} ${x.length}", instant',
  "}",
  "f()",
];
const inFunction = (...lines: string[]) => [
  "function f: list[integer] {",
  ...lines.map((line) => `  ${line}`),
  "  return x",
  "}",
];

/** A one-second timer's request, as written: `timer(duration: 1 s, async: true)`. */
const TIMER = 'request timer timer(roundDurationMs=1000 display="visible")';
/** The block-shared row's `wait 2 s`. */
const WAIT = waited(2000);

/**
 * The lines of `blockDuringAsk`: the timer, the ask said and requested in `f`, the block's run at its second, the answer
 * at the second second (`ANSWERED`), and the join's result.
 */
const ASK_LINES: readonly Expected[] = [
  TIMER,
  ...says("Add?"),
  'request interaction interactionKind="text" expectedResult="string" target="standardChat" ui={"accessibleName":{"key":"answer","kind":"localizedDefault"},"hint":null,"kind":"text"}',
  stack(["f", "f()"]),
  "observe 1000",
  "completed timer finished",
  ...says("during b 1"),
  "observe 2000",
  'complete interaction text {"kind":"submittedText","submittedText":"A1"}',
  'transcript standardChat "A1"',
  'completed interaction completed interactionKind="text" result="A1" transcriptText="A1"',
  ...says("after a b A1 3"),
];

/**
 * [the source's lines, the lines generated code gives (`played.ts`) before the appended `exit`].
 */
const ROWS: Record<string, readonly [readonly string[], readonly Expected[]]> = {
  // the same root variable
  "same root, +=": [
    ["let x = [7, 8]", "x += [x.removeFirst()]", said("x")],
    says("7", "8", "7", "end"),
  ],
  "same root, global": [
    ["global x = [7, 8]", "x += [x.removeFirst()]", said("x")],
    says("7", "8", "7", "end"),
  ],
  "same root, local": [
    [...inFunction("let x = [7, 8]", "x += [x.removeFirst()]"), said("f()")],
    says("7", "8", "7", "end"),
  ],
  // a path from it
  "the held variable's own element": [
    ["let out = [[7, 8]]", "out += [[out[0].removeFirst()]]", equals("out", "[[7, 8], [7]]")],
    says("true"),
  ],
  "the held variable's own property": [
    [
      "let out = [{l: [7, 8]}]",
      "out += [{l: [out[0].l.removeFirst()]}]",
      equals("out", "[{l: [7, 8]}, {l: [7]}]"),
    ],
    says("true"),
  ],
  // a speaker's list by two names (the speaker's and a variable's, two variables'), a speaker's list in a variable
  "a speaker by two names": [
    [
      "speaker vera { items: [7, 8] }",
      "let s = vera",
      "vera.items += [s.items.removeFirst()]",
      said("vera.items"),
    ],
    says("7", "8", "7", "end"),
  ],
  "a speaker by two variables": [
    [
      "speaker rose { pieces: [[20, 30], [40, 50]] }",
      "let a = rose",
      "let b = rose",
      "a.pieces = a.pieces + [[b.pieces[0].removeLast()]]",
      equals("a.pieces", "[[20, 30], [40, 50], [30]]"),
    ],
    says("true"),
  ],
  "a speaker's list in a variable": [
    [
      "speaker vera { items: [7, 8] }",
      "let out = vera.items",
      "out += [vera.items.removeFirst()]",
      said("out"),
      said("vera.items"),
    ],
    says("7", "8", "7", "end", "8", "end"),
  ],
  // a variable a timer block shares with its creator
  "a block-shared variable": [
    [
      "let out = [1]",
      "let q = [7, 8]",
      "timer(duration: 1 s, async: true) {",
      "  out += [q.removeFirst()]",
      "  out += [out.removeFirst()]",
      "}",
      "wait 2 s",
      said("out"),
    ],
    // the timer and the wait requested, the block's run at its second, the wait's end
    [
      TIMER,
      WAIT[0],
      "observe 1000",
      "completed timer finished",
      ...WAIT.slice(1),
      ...says("1", "7", "1", "end"),
    ],
  ],
  // a block that shares the target changes its list in place while the right side asks (the left as it was read): the
  // ask is answered after the block ran (`ANSWERED`)
  "a block's change during an ask, +=": [blockDuringAsk('x += [askText("Add?")]'), ASK_LINES],
  "a block's change during an ask, a join": [
    blockDuringAsk('x = x + [askText("Add?")]'),
    ASK_LINES,
  ],
  // a `get` default, changing another list or the target
  "a default that changes another list": [
    [
      "let out = [1]",
      "let q = [7, 8]",
      "out += [q.get(5, default: q.removeFirst())]",
      said("out"),
      said("q"),
    ],
    says("1", "7", "end", "8", "end"),
  ],
  "a default that changes the target": [
    [
      "let out = [7, 8]",
      "let q = [1]",
      "out += [q.get(5, default: out.removeFirst())]",
      said("out"),
    ],
    says("7", "8", "7", "end"),
  ],
  // another variable: a copy of the target, the idiom's forms, a dict, two others, another and the target
  "a copy of the target": [
    ["let out = [7, 8]", "let q = out", "out += [q.removeFirst()]", said("out"), said("q")],
    says("7", "8", "7", "end", "8", "end"),
  ],
  "the idiom, +=": [
    ["let out = [1]", "let q = [7, 8]", "out += [q.removeFirst()]", said("out"), said("q")],
    says("1", "7", "end", "8", "end"),
  ],
  "the idiom, local": [
    [
      "function f: list[integer] {",
      "  let x = [1]",
      "  let q = [7, 8]",
      "  x += [q.removeFirst()]",
      "  return x",
      "}",
      said("f()"),
    ],
    says("1", "7", "end"),
  ],
  "the idiom, global": [
    ["global out = [1]", "let q = [7, 8]", "out += [q.removeFirst()]", said("out")],
    says("1", "7", "end"),
  ],
  "a dict's remove": [
    ["let out = [1]", "let d = dict{a: 7}", 'out += [d.remove("a")]', said("out")],
    says("1", "7", "end"),
  ],
  // the right side clears the dict without reading what `clear()` gives: V30 gives that for lists and sets (V30 §16),
  // not for dicts (V30 §40)
  "a dict's clear": [
    [
      "let out = [1]",
      "let d = dict{a: 7}",
      "out += [[d.clear()].length + 8]",
      said("out"),
      "say d.length, instant",
    ],
    says("1", "9", "end", "0"),
  ],
  "two other lists": [
    [
      "let out = [1]",
      "let q = [7, 8]",
      "let r = [9]",
      "out += [q.removeFirst(), r.removeFirst()]",
      said("out"),
    ],
    says("1", "7", "9", "end"),
  ],
  "another list and the target": [
    ["let out = [1]", "let q = [7, 8]", "out += [q.removeFirst(), out.removeFirst()]", said("out")],
    says("1", "7", "1", "end"),
  ],
  // another variable bound to the target's list: a loop's variable and a parameter, each a copy
  "a loop's variable over the target": [
    [
      "let out = [[7, 8], [9]]",
      "for q in out {",
      "  out += [[q.removeFirst()]]",
      "}",
      "for r in out {",
      "  say r.length, instant",
      "}",
    ],
    says("2", "1", "1", "1"),
  ],
  "a parameter bound to the target's list": [
    [
      "global out = [7, 8]",
      "function f(q: list[integer]) {",
      "  out += [q.removeFirst()]",
      "}",
      "f(out)",
      said("out"),
    ],
    says("7", "8", "7", "end"),
  ],
  // a join whose left reads another variable, the one its right side changes
  "the left reads another, top-level": [
    ["let out = [1]", "let q = [7, 8]", "out = q + [q.removeFirst()]", said("out")],
    says("7", "8", "7", "end"),
  ],
  "the left reads another, nested": [
    [
      "let out = [[1]]",
      "let q = [[7], [8]]",
      "out = q + [q.removeFirst()]",
      equals("out", "[[7], [8], [7]]"),
    ],
    says("true"),
  ],
  "the left reads another, through a path": [
    [
      "let out = [[1]]",
      "let q = [[7, 8]]",
      "out = q + [[q[0].removeFirst()]]",
      equals("out", "[[7, 8], [7]]"),
    ],
    says("true"),
  ],
};

/** The rows whose ask is answered (`ANSWERED`): a block changes the target while the right side asks. */
const ASKED = new Set([
  "a block's change during an ask, +=",
  "a block's change during an ask, a join",
]);

/** Each second observed in turn while the play waits, the open ask answered `A1` at the second second (`ASKED`). */
const ANSWERED: readonly PlayStep[] = [
  { kind: "run" },
  { kind: "observeTime", nowMs: 1000, reports: [] },
  { kind: "run" },
  { kind: "observeTime", nowMs: 2000, reports: [] },
  (before) => {
    // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, whose `foregroundAction` is the open ask.
    const { foregroundAction } = before.at(-1)!.state as { foregroundAction: { actionId: number } };
    return {
      kind: "completeAction",
      request: {
        actionId: foregroundAction.actionId,
        actionKind: "interaction",
        interactionKind: "text",
        payload: { kind: "submittedText", submittedText: "A1" },
      },
    };
  },
  { kind: "run" },
];

/** Each second observed in turn while the play waits, up to two. */
const SERVED: readonly PlayStep[] = [
  { kind: "run" },
  { kind: "observeTime", nowMs: 1000, reports: [] },
  { kind: "run" },
  { kind: "observeTime", nowMs: 2000, reports: [] },
  { kind: "run" },
];

test("a join into a variable keeps its read-when-evaluated result, whichever list its right side changes (#3595)", async () => {
  const failures: string[] = [];
  const compared = new Compared(Object.entries(ROWS).map(([name, row]) => [row, name] as const));
  for (const [name, row] of Object.entries(ROWS)) {
    const [lines, expected] = row;
    const files = { "main.tease": [...lines, "exit"].join("\n") };
    const compiled = compileSource(files["main.tease"]);
    if (compiled.plan === null) {
      failures.push(`${name}: ${compiled.diagnostics.map((d) => d.code).join(", ")}`);
      continue;
    }
    const program = generateJavaScript(compiled.plan);
    const steps = ASKED.has(name) ? ANSWERED : SERVED;
    const trace = playTrace({
      build: await loadPlay(compiled.plan, program),
      fresh: { seed: 7 },
      operations: steps,
    });
    // A play that stopped in a function ends with the bare `stack`: the stack emptied.
    const stopped = expected.some((line) => typeof line === "object" && line.kind === "stack");
    const stated = [...expected, closing(), ...(stopped ? ["stack"] : [])];
    // An answered row's answer is made from the trace, so its lines state its observations (`ASK_LINES`).
    const wrong = wrongLines(
      trace,
      files,
      ASKED.has(name) ? stated : observedAfter(stated, SERVED),
    );
    if (wrong !== null || trace.ending !== "halted")
      failures.push(`${name}: ${trace.ending}, ${wrong ?? "lines met"}`);
    compared.add(row);
  }
  assert.deepEqual(failures, []);
  // Each row as declared was compared, once.
  assert.equal(compared.wrong(), null);
});

const F = ["function f(i: integer): integer {", "  return i * 10", "}"];
const WAITING = ["function f(i: integer): integer {", "  wait 1 s", "  return i", "}"];
/** `f`, which waits two seconds, so a one-second timer's block runs during the call, and returns 5. */
const LONG = ["function f: integer {", "  wait 2 s", "  return 5", "}"];
const TIMER_BLOCK = (...body: string[]) => [
  "timer(duration: 1 s, async: true) {",
  ...body.map((line) => `  ${line}`),
  "}",
];

/**
 * [the source's lines, the says and faults its play gives, the module's kept copies of a `+=` current value and its
 * joins offered in place to a variable, the project's other files by path].
 */
type AcrossCall = readonly [
  readonly string[],
  readonly string[],
  number,
  number,
  Record<string, string>?,
];

const ACROSS_CALLS: Record<string, AcrossCall> = {
  // A local, a parameter or a loop variable no block shares, and a top-level variable that no block and no function the
  // join's calls reach writes or may change: no copy.
  "a local, the call waiting": [
    [
      ...WAITING,
      "function g: list[integer] {",
      "  let xs = [1]",
      "  for i in [2, 3] {",
      "    xs += [f(i)]",
      "  }",
      "  return xs",
      "}",
      "say g(), instant",
    ],
    ["[1, 2, 3]"],
    0,
    1,
  ],
  "a local other names copied, before and between its joins": [
    [
      ...F,
      "function g {",
      "  let xs = [1]",
      "  let ys = xs",
      "  xs += [f(2)]",
      "  let zs = xs",
      "  xs += [f(3)]",
      "  say ys, instant",
      "  say zs, instant",
      "  say xs, instant",
      "}",
      "g()",
    ],
    ["[1]", "[1, 20]", "[1, 20, 30]"],
    0,
    2,
  ],
  "a local joined with an ask in a plan with a block": [
    [
      "let other = [0]",
      ...TIMER_BLOCK("other.removeFirst()"),
      "function g: list[integer] {",
      "  let xs = [1]",
      '  xs += [askInteger "n?"]',
      "  return xs",
      "}",
      "say g(), instant",
      "wait 2 s",
      "say other, instant",
    ],
    ["n?", "[1, 1]", "[]"],
    0,
    1,
  ],
  "a top-level variable the callee reads": [
    [
      "let xs = [1]",
      "function f(i: integer): integer {",
      "  return xs.length + i",
      "}",
      "for i in [0, 0] {",
      "  xs += [f(i)]",
      "}",
      "say xs, instant",
    ],
    ["[1, 1, 2]"],
    0,
    1,
  ],
  "a top-level variable a block reads during the call": [
    [
      "let xs = [1, 2]",
      ...TIMER_BLOCK('say "block ${xs.length}", instant'),
      ...LONG,
      "xs += [f()]",
      "say xs, instant",
    ],
    ["block 2", "[1, 2, 5]"],
    0,
    1,
  ],
  "a top-level variable a loop goes over while it joins into it": [
    ["let xs = [1, 2]", ...F, "for q in xs {", "  xs += [f(q)]", "}", "say xs, instant"],
    ["[1, 2, 10, 20]"],
    0,
    1,
  ],
  // A join with no call into a global stays stored; into a local, a parameter or a loop variable it goes in place.
  "joins with no call": [
    [
      "global gs = [1]",
      'gs += [(say "a", instant).text.length]',
      "function g(xs: list[integer]): list[integer] {",
      '  xs += [(say "b", instant).text.length]',
      "  return xs",
      "}",
      "say g([2]), instant",
      "for ys in [[3]] {",
      '  ys += [(say "c", instant).text.length]',
      "  say ys, instant",
      "}",
      "function h: list[integer] {",
      "  let zs = [4]",
      '  zs += [(say "d", instant).text.length]',
      "  return zs",
      "}",
      "say h(), instant",
      "say gs, instant",
    ],
    ["a", "b", "[2, 1]", "c", "[3, 1]", "d", "[4, 1]", "[1, 1]"],
    0,
    3,
  ],
  "a parameter whose argument's variable the callee changes": [
    [
      "let xs = [1]",
      "function f(i: integer): integer {",
      "  xs.removeFirst()",
      "  return i",
      "}",
      "function g(ys: list[integer]): list[integer] {",
      "  ys += [f(2)]",
      "  return ys",
      "}",
      "say g(xs), instant",
      "say xs, instant",
    ],
    ["[1, 2]", "[]"],
    0,
    1,
  ],
  "a loop variable whose list the callee stores into": [
    [
      "let lists = [[1], [2]]",
      "function f(n: integer): integer {",
      "  lists[0] = [7]",
      "  return n",
      "}",
      "for ys in lists {",
      "  ys += [f(ys.length)]",
      "  say ys, instant",
      "}",
      "say lists, instant",
    ],
    ["[1, 1]", "[2, 1]", "[[7], [2]]"],
    0,
    1,
  ],
  "a parameter passed down to the recursion of the call": [
    [
      "function walk(xs: list[integer], depth: integer): integer {",
      "  if depth == 0 {",
      "    wait 1 s",
      "    return 2",
      "  }",
      "  xs += [walk(xs, depth - 1)]",
      "  say xs, instant",
      "  return xs[0] + xs[1]",
      "}",
      "let seed = [7]",
      "say walk(seed, 2), instant",
      "say seed, instant",
    ],
    ["[7, 2]", "[7, 9]", "16", "[7]"],
    0,
    1,
  ],
  "a dict's value variable, the callee calling a file with a top-level variable of the same name": [
    [
      "let ledger = dict{a: [2], bb: [3]}",
      "function measure(key: string): integer {",
      '  call "side.tease"',
      "  return key.length",
      "}",
      "for key, amounts in ledger {",
      "  amounts += [measure(key)]",
      "  say amounts, instant",
      "}",
      "say ledger == dict{a: [2], bb: [3]}, instant",
    ],
    ["[99]", "[2, 1]", "[99]", "[3, 2]", "true"],
    0,
    1,
    { "side.tease": "let ledger = [99]\nwait 1 s\nsay ledger, instant\nend" },
  ],
  "a top-level variable a function writes between two joins whose calls do not reach it": [
    [
      "let xs = [1]",
      "function reset {",
      "  xs = [0]",
      "}",
      ...F,
      "xs += [f(1)]",
      "reset()",
      "xs += [f(2)]",
      "say xs, instant",
    ],
    ["[0, 20]"],
    0,
    2,
  ],
  // The copy kept: a block's change of a local it shares, a top-level variable a block, a function a block calls, or a
  // function a call of the join (an omitted default's included) reaches writes, stores into through a path, or changes
  // in place; and a path, whose steps may reach a speaker (#5144).
  "a local a block shares and changes during the call": [
    [
      ...LONG,
      "function g {",
      "  let xs = [1, 2]",
      ...TIMER_BLOCK("xs.removeFirst()").map((line) => `  ${line}`),
      "  xs += [f()]",
      "  say xs, instant",
      "}",
      "g()",
    ],
    ["[1, 2, 5]"],
    1,
    0,
  ],
  "a top-level variable a function the callee calls changes": [
    [
      "let xs = [1, 2]",
      "function h {",
      "  xs.removeFirst()",
      "}",
      "function f: integer {",
      "  h()",
      "  return 5",
      "}",
      "xs += [f()]",
      "say xs, instant",
    ],
    ["[1, 2, 5]"],
    1,
    0,
  ],
  "a top-level variable a function a block calls changes during the call": [
    [
      "let xs = [1, 2]",
      "function h {",
      "  xs.removeFirst()",
      "}",
      ...TIMER_BLOCK("h()"),
      ...LONG,
      "xs += [f()]",
      "say xs, instant",
    ],
    ["[1, 2, 5]"],
    1,
    0,
  ],
  "a top-level variable the second of two calls writes": [
    [
      "let xs = [1]",
      ...F,
      "function g(i: integer): integer {",
      "  xs = [9]",
      "  return i",
      "}",
      "xs += [f(2), g(3)]",
      "say xs, instant",
    ],
    ["[1, 20, 3]"],
    1,
    0,
  ],
  "a top-level variable an omitted default's call changes": [
    [
      "let amounts = [10, 20]",
      "function take: integer {",
      "  wait 1 s",
      "  return amounts.removeLast()",
      "}",
      "function pick(n: integer = take()): integer {",
      "  return n",
      "}",
      "amounts += [pick()]",
      "say amounts, instant",
    ],
    ["[10, 20, 20]"],
    1,
    0,
  ],
  "a path from a variable that holds a speaker the callee changes by its own name": [
    [
      "speaker vera { items: [7, 8] }",
      "let s = vera",
      "function f: integer {",
      "  vera.items.removeFirst()",
      "  return 5",
      "}",
      "s.items += [f()]",
      "say s.items, instant",
    ],
    ["[7, 8, 5]"],
    1,
    0,
  ],
  "a top-level variable the callee writes": [
    [
      "let xs = [1]",
      "function f: integer {",
      "  xs = [100]",
      "  return 5",
      "}",
      "xs += [f()]",
      "say xs, instant",
    ],
    ["[1, 5]"],
    1,
    0,
  ],
  "a top-level variable the callee changes in place": [
    [
      "let xs = [1, 2]",
      "function f: integer {",
      "  xs.removeFirst()",
      "  return 5",
      "}",
      "xs += [f()]",
      "say xs, instant",
    ],
    ["[1, 2, 5]"],
    1,
    0,
  ],
  "a top-level variable the callee stores into through a path": [
    [
      "let xs = [[1]]",
      "function f: integer {",
      "  xs[0] = [9]",
      "  return 5",
      "}",
      "xs += [[f()]]",
      "say xs, instant",
    ],
    ["[[1], [5]]"],
    1,
    0,
  ],
  "a top-level variable a button's block writes during the call": [
    [
      "let xs = [1, 2]",
      'showPermanentButton "B" {',
      "  xs = [7]",
      "}",
      ...LONG,
      "xs += [f()]",
      "say xs, instant",
    ],
    ["[1, 2, 5]"],
    1,
    0,
  ],
  "a top-level variable a block changes during the call": [
    [
      "let xs = [1, 2]",
      ...TIMER_BLOCK("xs.removeFirst()"),
      ...LONG,
      "xs += [f()]",
      "say xs, instant",
    ],
    ["[1, 2, 5]"],
    1,
    0,
  ],
  "a top-level variable joined into in a function, recursion": [
    [
      "let log = [0]",
      "function add(n: integer) {",
      "  log += [step(n)]",
      "}",
      "function step(n: integer): integer {",
      "  if n > 0 {",
      "    add(n - 1)",
      "  }",
      "  return n",
      "}",
      "add(2)",
      "say log, instant",
    ],
    ["[0, 2]"],
    1,
    0,
  ],
};

/** Joins through a call or an ask whose right side also takes an item from a list, by whose list it is. */
const TAKING_ITEMS: Record<string, AcrossCall> = {
  "a local, from another list after an ask": [
    [
      "let pool = [7, 8, 9]",
      "repeat 2 {",
      "  let xs = [1]",
      '  xs += [askInteger("n?"), pool.removeFirst()]',
      "  say xs, instant",
      "}",
    ],
    ["n?", "[1, 1, 7]", "n?", "[1, 1, 8]"],
    0,
    1,
  ],
  "a top-level variable, from another list before a call": [
    [
      ...F,
      "let xs = [1]",
      "let pool = [7, 8]",
      "xs += [pool.removeFirst(), f(2)]",
      "say xs, instant",
    ],
    ["[1, 7, 20]"],
    0,
    1,
  ],
  "a local, from its own list after a call": [
    [
      ...F,
      "function g {",
      "  let xs = [7, 8]",
      "  xs += [f(2), xs.removeFirst()]",
      "  say xs, instant",
      "}",
      "g()",
    ],
    ["[7, 8, 20, 7]"],
    0,
    0,
  ],
  "a local, from its own list in the call's argument": [
    [
      ...F,
      "function g: list[integer] {",
      "  let xs = [7, 8]",
      "  xs += [f(xs.removeFirst())]",
      "  return xs",
      "}",
      "say g(), instant",
    ],
    ["[7, 8, 70]"],
    1,
    0,
  ],
};

/** The programs of `ACROSS_CALLS` whose plays press every shown button (`GeneratedPlayInput.presses`). */
const PRESSED = new Set(["a top-level variable a button's block writes during the call"]);

/** How a program of `ACROSS_CALLS` that waits is played: as it runs, restored at each stop, forked there. */
const WAYS = {
  plain: {},
  restored: { restoreAtStops: true },
  forked: { forkAtStops: true },
} as const;

/** What `rows`' modules and plays give other than they state, one line per difference. */
async function wrongAcrossCalls(rows: Record<string, AcrossCall>): Promise<string[]> {
  const failures: string[] = [];
  for (const [name, [source, lines, copies, offers, others = {}]] of Object.entries(rows)) {
    const result = compileProject([
      { path: "main.tease", source: [...source, "exit"].join("\n") },
      ...Object.entries(others).map(([path, text]) => ({ path, source: text })),
    ]);
    const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    if (result.plan === null || errors.length > 0) {
      failures.push(`${name}: ${errors.map((error) => error.code).join(", ")}`);
      continue;
    }
    const { plan } = result;
    const { module } = generateJavaScript(plan);
    const form = [
      module.match(/rt\.prepareValue\(K\[\d+\], \d+, rt\.referenceValue\(/gu)?.length ?? 0,
      module.match(/rt\.append(?:Slot|Field|Global)\(/gu)?.length ?? 0,
    ];
    if (form[0] !== copies || form[1] !== offers)
      failures.push(`${name}: copies and offers ${form}`);
    const ways = [...source, ...Object.values(others)].some((text) => text.includes("wait "))
      ? Object.entries(WAYS)
      : [["plain", {}] as const];
    for (const [way, options] of ways) {
      const events: InterpreterEvent[] = [];
      const played = await playGenerated({
        plan,
        events,
        ...options,
        ...(PRESSED.has(name) ? { presses: "shown" as const } : {}),
      });
      const said = events.flatMap((event) =>
        event.kind === "say" ? [event.text] : event.kind === "runtimeFailure" ? [event.code] : [],
      );
      const ended = played.ended === "halted" || played.ended === "failed";
      if (!ended || JSON.stringify(said) !== JSON.stringify(lines))
        failures.push(`${name} (${way}): ${played.ended} ${JSON.stringify(said)}`);
    }
  }
  return failures;
}

test("a += through an author call keeps a copy of its left only where a call or a block may change it, giving the values it states (#3669)", async () => {
  assert.deepEqual(await wrongAcrossCalls(ACROSS_CALLS), []);
});

test("a += whose right side has a call or an ask and takes an item from a list keeps its left's value, by a copy only where the list is its own (#8013)", async () => {
  assert.deepEqual(await wrongAcrossCalls(TAKING_ITEMS), []);
});
