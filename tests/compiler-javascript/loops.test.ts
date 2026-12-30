import assert from "node:assert/strict";
import baseTest from "node:test";
import { isDeepStrictEqual } from "node:util";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { GeneratedProgram } from "../../src/compiler/javascript/model.js";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { STRUCTURE_DEPTH } from "../../src/compiler/javascript/structure-depth.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { regionSlots } from "../../src/plan/slot-order.js";
import { loadBuild, type ProgramFunction, regionFacts } from "../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../src/runtime/entries/library.js";
import type { LoopSource } from "../../src/runtime/entries/loops.js";
import { toCanonical } from "../../src/runtime/native/values/codec.js";
import type { NativeValue } from "../../src/runtime/native/values/native-value.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { loadPlay, type PlayStep, playTrace } from "../helpers/expected-play/trace.js";
import { loadPlanned, type PlannedBuild } from "../helpers/generated-waiting/waiting-side.js";
import { checkNamesAgainstPlan } from "../helpers/plan-names-check.js";
import { moduleBindings } from "./bindings.js";
import { compiled } from "./literals.js";
import {
  closing,
  Compared,
  declaredCases,
  type Expected,
  fault,
  says,
  stack,
  waited,
  wrongLines,
} from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Loops (`control.ts`, `loopCode` in `generate.ts`): `repeat` and `for`, their expression evaluated once, their state
// in frame slots. Each program of the family, which waits on nothing in main.tease's root region, gives what V30
// gives it on generated code, and its names are checked against the plan; then loops that wait, and what a round
// leaves in its source.

const HOST = { globals: ["h", "g"] };

/** The plan of `source` with the host values `h` and `g`, which must compile. */
function plan(source: string): InstructionPlan {
  const result = compiled(source, HOST);
  assert.ok(result !== null, source);
  return result;
}

/** A play's steps: a run, then `waits` times a second later observed and run on. */
const served = (waits: number): PlayStep[] => [
  { kind: "run" },
  ...Array.from({ length: waits }, (_, at): PlayStep[] => [
    { kind: "observeTime", nowMs: 1000 * (at + 1), reports: [] },
    { kind: "run" },
  ]).flat(),
];

/** Each source's build, made once: each play starts a fresh session of it. */
const BUILDS = new Map<string, ReturnType<typeof loadPlay>>();

/**
 * Where the play of `source` with `operations`, continued as `continued` says, does not give `lines`; else `null`. With
 * `compared`, credited under the `source` and `continued` it was given (that they are its row's is #3936's).
 */
async function wrongOf(
  source: string,
  operations: readonly PlayStep[],
  lines: readonly Expected[],
  continued?: Parameters<typeof playTrace>[0]["continued"],
  compared?: Compared<string>,
): Promise<string | null> {
  let build = BUILDS.get(source);
  if (build === undefined) {
    const compiledPlan = plan(source);
    build = loadPlay(compiledPlan, generateJavaScript(compiledPlan));
    BUILDS.set(source, build);
  }
  const trace = playTrace({
    build: await build,
    fresh: { seed: 7 },
    operations,
    ...(continued === undefined ? {} : { continued }),
  });
  const wrong = wrongLines(trace, { "main.tease": source }, lines);
  compared?.add(source, JSON.stringify(continued ?? {}));
  return wrong;
}

const SAY = '  say "r", instant\n';

/** A list as the host supplies it. */
const LIST: SerializableRuntimeValue = { kind: "list", items: [1, 2] };

/** A play: the host's `h`, its lines, and the host's other values, if any (`g` is true). */
type Case = readonly [
  h: SerializableRuntimeValue,
  lines: readonly Expected[],
  others?: Readonly<Record<string, SerializableRuntimeValue>>,
];

/** A play that says each of `texts` and ends at the closing `exit`. */
const saying = (h: SerializableRuntimeValue, ...texts: string[]): Case => [
  h,
  [...says(...texts), closing()],
];

/**
 * The family, by group: each source with its plays (V30 §23). A source of the old family that does not compile is not
 * here.
 */
const FAMILY: readonly (readonly [group: string, source: string, ...cases: Case[]])[] = [
  // A count gives its rounds, checked at the header after the earlier says, and read once (the old test's fact).
  ["repeat count", `repeat 0 {\n${SAY}}\nsay "after", instant\nexit`, saying(true, "after")],
  ["repeat count", `repeat 1 {\n${SAY}}\nsay "after", instant\nexit`, saying(true, "r", "after")],
  [
    "repeat count",
    `repeat 3 {\n${SAY}}\nsay "after", instant\nexit`,
    saying(true, "r", "r", "r", "after"),
  ],
  // A count that is an expression gives its value's rounds.
  [
    "repeat count",
    `repeat (1 + 2) {\n${SAY}}\nsay "after", instant\nexit`,
    saying(true, "r", "r", "r", "after"),
  ],
  [
    "repeat count",
    `say "before", instant\nrepeat h {\n${SAY}}\nsay "after", instant\nexit`,
    saying(3, "before", "r", "r", "r", "after"),
    saying(0, "before", "after"),
    // A count that is not a whole number of at least 0, or too large to count exactly (`docs/runtime/ERRORS.md`,
    // TSR043).
    ...[-1, 2.5, "3", null, true, 2 ** 53].map((count): Case => [
      count,
      [...says("before"), fault("TSR043", "count", "repeat «h»")],
    ]),
  ],
  [
    "repeat count",
    "let n = 3\nrepeat n {\n  n = n - 1\n  say n, instant\n}\nsay n, instant\nexit",
    saying(true, "2", "1", "0", "0"),
  ],
  [
    "repeat count",
    "let n = 2\nrepeat n {\n  n = -1\n  say n, instant\n}\nexit",
    saying(true, "-1", "-1"),
  ],
  // `continue` and `break` reach the innermost loop.
  [
    "repeat control",
    'let i = 0\nrepeat 5 {\n  i = i + 1\n  if i == 2 {\n    continue\n  }\n  if i == 4 {\n    break\n  }\n  say i, instant\n}\nsay "after", instant\nexit',
    saying(true, "1", "3", "after"),
  ],
  [
    "repeat control",
    `repeat 3 {\n  if true {\n    if h {\n      break\n    }\n  }\n${SAY}}\nexit`,
    saying(true),
    saying(false, "r", "r", "r"),
  ],
  [
    "repeat control",
    "repeat 2 {\n  let j = 0\n  while true {\n    j = j + 1\n    if j > 1 {\n      break\n    }\n  }\n  say j, instant\n}\nexit",
    saying(true, "2", "2"),
  ],
  [
    "repeat control",
    'repeat 2 {\n  repeat 3 {\n    if h {\n      continue\n    }\n    break\n  }\n  say "outer", instant\n}\nexit',
    saying(true, "outer", "outer"),
    saying(false, "outer", "outer"),
  ],
  // An inner count is read again each time the outer round reaches it (the old test's fact).
  [
    "repeat nesting",
    'repeat 2 {\n  repeat 2 {\n    say "in", instant\n  }\n  say "out", instant\n}\nexit',
    saying(true, "in", "in", "out", "in", "in", "out"),
  ],
  [
    "repeat nesting",
    "let i = 0\nwhile i < 3 {\n  i = i + 1\n  repeat i {\n    say i, instant\n  }\n}\nexit",
    saying(true, "1", "2", "2", "3", "3", "3"),
  ],
  [
    "repeat nesting",
    "let i = 0\nrepeat 2 {\n  i = i + 1\n  let j = 0\n  while j < i {\n    j = j + 1\n    say [i, j], instant\n  }\n}\nexit",
    saying(true, "[1, 1]", "[2, 1]", "[2, 2]"),
  ],
  // Each run of a loop body has its own variables (V30 §14); a local named like a host value fails at its `let`.
  [
    "repeat let",
    "let n = 0\nrepeat 3 {\n  n = n + 1\n  let y = n * 2\n  say y, instant\n}\nexit",
    saying(true, "2", "4", "6"),
  ],
  [
    "repeat let",
    "repeat 2 {\n  let x = 1\n  say x, instant\n}\nexit",
    [true, [fault("TSR001", "declare", "let x = 1")], { x: 0 }],
  ],
  // A fault in a later round comes after the earlier rounds' says (V30 §16: an index past the end; TSR025).
  [
    "repeat faults",
    "let n = 0\nrepeat 3 {\n  n = n + 1\n  say n, instant\n  say [1, 2][n], instant\n}\nexit",
    [true, [...says("1", "2", "2"), fault("TSR025", "key", "[1, 2][«n»]")]],
  ],
  // `for` goes through a list's or a set's elements, a dict's keys (or keys and values) and a range's whole numbers;
  // another source fails at the header (TSR044), and a range bound that is not whole at the range (TSR045).
  [
    "for source",
    'for x in (1..3) {\n  say x, instant\n}\nsay "after", instant\nexit',
    saying(true, "1", "2", "after"),
  ],
  [
    "for source",
    'for x in [1, 2] {\n  say x, instant\n}\nsay "after", instant\nexit',
    saying(true, "1", "2", "after"),
  ],
  [
    "for source",
    'for x in set[1, 2] {\n  say x, instant\n}\nsay "after", instant\nexit',
    saying(true, "1", "2", "after"),
  ],
  [
    "for source",
    'for x in dict{ a: 1 } {\n  say x, instant\n}\nsay "after", instant\nexit',
    saying(true, "a", "after"),
  ],
  [
    "for source",
    "for k, v in dict{ a: 1 } {\n  say k, instant\n  say v, instant\n}\nexit",
    saying(true, "a", "1"),
  ],
  [
    "for source",
    'say "before", instant\nfor x in h {\n  say x, instant\n}\nexit',
    ...["ab", 3, null, true].map((source): Case => [
      source,
      [...says("before"), fault("TSR044", "source", "for x in «h»")],
    ]),
  ],
  [
    "for source",
    "for k, v in h {\n  say k, instant\n}\nexit",
    ...["ab", 3].map((source): Case => [source, [fault("TSR044", "source", "for k, v in «h»")]]),
  ],
  ["for source", "for item in h {\n  say item, instant\n}\nexit", saying(LIST, "1", "2")],
  // A range from a larger start holds no number (V30 §6).
  ["for source", "for x in (3..1) {\n  say x, instant\n}\nexit", saying(true)],
  [
    "for source",
    "for x in (h..3) {\n  say x, instant\n}\nexit",
    saying(1, "1", "2"),
    [1.5, [fault("TSR045", "range", "h..3")]],
  ],
  // An empty source runs no round, a one-item source one (V30 §6: `5..5` contains no numbers).
  [
    "for rounds",
    'for x in [] {\n  say x, instant\n}\nsay "none", instant\nexit',
    saying(true, "none"),
  ],
  [
    "for rounds",
    'for k, v in dict{} {\n  say k, instant\n}\nsay "none", instant\nexit',
    saying(true, "none"),
  ],
  ["for rounds", "for x in [7] {\n  say x, instant\n}\nexit", saying(true, "7")],
  ["for rounds", "for x in (5..5) {\n  say x, instant\n}\nexit", saying(true)],
  // The source is taken as it was when the loop started, and each round's value is its own copy (V30 §23, §12).
  [
    "for copies",
    "let xs = [1, 2]\nfor x in xs {\n  xs += [x]\n  say xs, instant\n}\nsay xs, instant\nexit",
    saying(true, "[1, 2, 1]", "[1, 2, 1, 2]", "[1, 2, 1, 2]"),
  ],
  [
    "for copies",
    "let n = 1\nfor x in (1..3) {\n  n = n + x\n  x = 0\n  say [x, n], instant\n}\nexit",
    saying(true, "[0, 2]", "[0, 4]"),
  ],
  [
    "for values changed in place",
    "let xs = [[1], [2]]\nfor x in xs {\n  x += [9]\n  say x, instant\n}\nsay xs, instant\nexit",
    saying(true, "[1, 9]", "[2, 9]", "[[1], [2]]"),
  ],
  [
    "for values changed in place",
    "let d = dict{ a: [1], b: [2] }\nfor k, v in d {\n  v += [9]\n  say k, instant\n  say v, instant\n}\nsay d, instant\nexit",
    saying(true, "a", "[1, 9]", "b", "[2, 9]", 'dict{ "a": [1], "b": [2] }'),
  ],
  // A message's handle names its message, which `==` compares (V30 §37): each round's copy holds its own round's
  // handle, and the two rounds' messages, of one text, have two handles. The loop test at the end of this file plays
  // its display.
  [
    "for values changed in place",
    'let xs = [[], []]\nlet seen = []\nfor x in xs {\n  let m = say "hi", instant\n  x += [m]\n  seen += [m]\n  say x.length, instant\n  say x[0] == m, instant\n}\nsay seen[0] == seen[1], instant\nexit',
    saying(true, "hi", "1", "true", "hi", "1", "true", "false"),
  ],
  [
    "for control",
    'for x in [1, 2, 3, 4] {\n  if x == 2 {\n    continue\n  }\n  if x == 4 {\n    break\n  }\n  say x, instant\n}\nsay "after", instant\nexit',
    saying(true, "1", "3", "after"),
  ],
  [
    "for control",
    "for x in (1..3) {\n  if true {\n    if h {\n      break\n    }\n  }\n  say x, instant\n}\nexit",
    saying(true),
    saying(false, "1", "2"),
  ],
  [
    "for control",
    "for k, v in dict{ a: 1, b: 2 } {\n  repeat 3 {\n    if h {\n      continue\n    }\n    break\n  }\n  for x in [1, 2] {\n    if x == 2 {\n      break\n    }\n    say k, instant\n    say x, instant\n  }\n}\nexit",
    saying(true, "a", "1", "b", "1"),
    saying(false, "a", "1", "b", "1"),
  ],
  // An inner source is taken again each outer round.
  [
    "for nesting",
    "for row in [[1, 2], [3]] {\n  for x in row {\n    say x, instant\n  }\n}\nexit",
    saying(true, "1", "2", "3"),
  ],
  [
    "for nesting",
    "let i = 0\nwhile i < 3 {\n  i = i + 1\n  for x in (1..i) {\n    say [i, x], instant\n  }\n}\nexit",
    saying(true, "[2, 1]", "[3, 1]", "[3, 2]"),
  ],
  [
    "for nesting",
    "let acc = [0]\nrepeat 3 {\n  acc += [1]\n  for x in acc {\n    say x, instant\n  }\n}\nexit",
    saying(true, "0", "1", "0", "1", "1", "0", "1", "1", "1"),
  ],
  [
    "for nesting",
    "for x in set[1, 2] {\n  let j = 0\n  while j < x {\n    j = j + 1\n    repeat x {\n      say [x, j], instant\n    }\n  }\n}\nexit",
    saying(true, "[1, 1]", "[2, 1]", "[2, 1]", "[2, 2]", "[2, 2]"),
  ],
  // A `let` of a host value's name fails (TSR001, V30 §14). RECORDED, the next two rows: a loop variable named like a
  // host global supplied at run time runs, as both engines run it; V30 §14 and §23 do not say whether it may, and the
  // compiler refuses both sources with the names declared (TSV001). #3949 asks.
  [
    "for names",
    "for x in [1, 2] {\n  say x, instant\n}\nexit",
    [true, [...says("1", "2"), closing()], { x: 0 }],
  ],
  [
    "for names",
    "for k, v in dict{ a: 1 } {\n  say k, instant\n  say v, instant\n}\nexit",
    [true, [...says("a", "1"), closing()], { k: 0, v: 0 }],
  ],
  [
    "for names",
    "for x in [1, 2] {\n  let y = x\n  say y, instant\n}\nexit",
    [true, [fault("TSR001", "declare", "let y = x")], { y: 0 }],
  ],
  [
    "for names",
    "for x in [1] {\n  say x, instant\n}\nfor x in [2, 3] {\n  say x, instant\n}\nlet x = 5\nsay x, instant\nexit",
    saying(true, "1", "2", "3", "5"),
  ],
  [
    "for let",
    "for x in [1, 2, 3] {\n  if x == 2 {\n    continue\n  }\n  let y = x * 2\n  say y, instant\n}\nexit",
    saying(true, "2", "6"),
  ],
  [
    "for faults",
    'say "a", instant\nfor x in [0, 1, 2] {\n  say x, instant\n  say [5][x], instant\n}\nexit',
    [true, [...says("a", "0", "5", "1"), fault("TSR025", "key", "[5][«x»]")]],
  ],
];

test("each program of the loop family gives what V30 gives it on generated code, and its names are the plan's", async (t) => {
  const counts: Record<string, number> = {};
  const wrong: string[] = [];
  const compared = new Compared(declaredCases<Case>(FAMILY, 2));
  for (const [group, source, ...cases] of FAMILY) {
    const compiledPlan = plan(source);
    const names = checkNamesAgainstPlan(compiledPlan);
    if (names.length > 0) wrong.push(`${source}: names ${names.join("; ")}`);
    const bindings = moduleBindings(generateJavaScript(compiledPlan).module);
    if (bindings.nested.length > 0 || bindings.most > NATIVE_BINDINGS)
      wrong.push(`${source}: bindings`);
    const build = await loadPlay(compiledPlan, generateJavaScript(compiledPlan));
    for (const row of cases) {
      const [h, lines, others = {}] = row;
      const trace = playTrace({
        build,
        fresh: { seed: 7, globals: { ...others, h, g: true } },
        operations: [{ kind: "run" }],
      });
      const message = wrongLines(trace, { "main.tease": source }, lines);
      if (message !== null) wrong.push(`${source} (${JSON.stringify(h)}): ${message}`);
      compared.add(row);
      counts[group] = (counts[group] ?? 0) + 1;
    }
  }
  t.diagnostic(`plays by group: ${JSON.stringify(counts)}`);
  assert.deepEqual(wrong, []);
  // Each play of the family as declared was credited once, where a comparison ran under its key (that the comparison
  // played that row's input is #3936's).
  assert.equal(compared.wrong(), null);
});

test("a repeat's state is a frame slot in regionSlots' order, installed by its count's check", () => {
  const source = 'repeat h {\n  say "r", instant\n}\nexit';
  const compiledPlan = plan(source);
  const slots = regionSlots(compiledPlan, planNames(compiledPlan), { kind: "root", file: 0 });
  const at = slots.findIndex((slot) => slot.kind === "loop" && slot.part === "remaining");
  assert.ok(at >= 0);
  const { module } = generateJavaScript(compiledPlan);
  // The slot is written only from `repeatCount`'s result, so a count it refuses leaves it as it was (and unset where the
  // loop ends).
  const writes = module
    .split("\n")
    .filter((line) => new RegExp(`\\br${at} = (?!undefined;)`, "u").test(line));
  assert.equal(writes.length, 1, module);
  assert.match(writes[0]!, new RegExp(`r${at} = rt\\.repeatCount\\(`, "u"));
});

test("a slot is unset on each way the plan ends its lifetime, just before the jump or the block's end", () => {
  // A round's end (its `continue`), a `break` out of a block in the body, the loop's exhausted exit, and the block's own
  // end, each with what `endedOnWay` ends there, of a `repeat` and of a `for`.
  for (const [source, expected] of [
    [
      "repeat 2 {\n  let m = 1\n  if h {\n    let k = m\n    if k > 0 {\n      break\n    }\n    say k, instant\n  }\n  say m, instant\n}\nexit",
      {
        "continue L1;": [["m"]],
        "break L1;": [["remaining"], ["k", "m", "remaining"]],
        "}": [["k"]],
      },
    ],
    [
      "for x in h {\n  say x, instant\n}\nexit",
      { "continue L1;": [["x"]], "break L1;": [["position", "source"]], "}": [] },
    ],
  ] as const) {
    const compiledPlan = plan(source);
    const slots = regionSlots(compiledPlan, planNames(compiledPlan), { kind: "root", file: 0 });
    const named = new Map(
      slots.map((slot, at) => [
        `r${at}`,
        slot.kind === "variable" ? slot.variable.name : slot.kind === "loop" ? slot.part : "",
      ]),
    );
    const lines = generateJavaScript(compiledPlan)
      .module.split("\n")
      .map((line) => line.trim());
    // The slots unset in the lines just before each `line`, by what they hold.
    const before = (line: string): string[][] =>
      lines.flatMap((each, at) => {
        if (each !== line) return [];
        const unset: string[] = [];
        for (let back = at - 1; lines[back]?.endsWith(" = undefined;") === true; back -= 1)
          unset.push(named.get(lines[back]!.split(" ")[0]!)!);
        return unset.length === 0 ? [] : [unset.sort()];
      });
    // Nothing else is unset: an early clear beside the expected one fails too.
    const sets: readonly (readonly (readonly string[])[])[] = Object.values(expected);
    const expectedCount = sets.flat().flat().length;
    assert.equal(
      lines.filter((line) => line.endsWith(" = undefined;")).length,
      expectedCount,
      source,
    );
    for (const [line, sets] of Object.entries(expected))
      assert.deepEqual(
        before(line).sort(),
        [...sets].map((set) => [...set]).sort(),
        `${source}: ${line}`,
      );
  }
});

test("loops nested to the bound run their innermost round", async () => {
  const nested = (depth: number): string =>
    `${"repeat 1 {\n".repeat(depth)}  say "in", instant\n${"}\n".repeat(depth)}exit`;
  const deepest = nested(STRUCTURE_DEPTH);
  assert.equal(await wrongOf(deepest, [{ kind: "run" }], [...says("in"), closing()]), null);
  // Each `while`'s head waits, so each also holds its head's switch, restored at each stop; `more()` holds for each of
  // them, so the innermost round is reached through a resume in every head.
  const heads = `let n = 0\nfunction more {\n  wait 1 s\n  n = n + 1\n  return n <= ${STRUCTURE_DEPTH}\n}\n${"while more() {\n".repeat(STRUCTURE_DEPTH)}  say "in", instant\n${"}\n".repeat(STRUCTURE_DEPTH)}exit`;
  // The way in waits once in each head, from the outermost; after `in`, each head's next call ends its loop, from the
  // innermost: 128 waits, a second apart, each in `more` called from its head (V30 §23, §27, §11).
  const head = (k: number) => `}\n${"while more() {\n".repeat(k - 1)}while «more()»`;
  const order = [
    ...Array.from({ length: STRUCTURE_DEPTH }, (_, at) => at + 1),
    ...Array.from({ length: STRUCTURE_DEPTH }, (_, at) => STRUCTURE_DEPTH - at),
  ];
  const lines = order.flatMap((k, at): Expected[] => {
    const [request, ...completion] = waited(1000 * (at + 1));
    // The stack changes at each wait but where the same head calls twice running, at the innermost.
    const moved = at === 0 || order[at - 1] !== k;
    return [
      ...(at === STRUCTURE_DEPTH ? says("in") : []),
      request,
      ...(moved ? [stack(["more", head(k)])] : []),
      ...completion,
    ];
  });
  assert.equal(
    await wrongOf(heads, served(order.length), [...lines, closing(), "stack"], {
      restoreAtStops: true,
    }),
    null,
  );
});

test("a for's state and variables are frame slots in regionSlots' order, its source installed by its check", () => {
  const compiledPlan = plan(
    "for x in h {\n  say x, instant\n}\nfor y in [1] {\n  say y, instant\n}\nfor k, v in dict{ a: 1 } {\n  say k, instant\n  say v, instant\n}\nexit",
  );
  const slots = regionSlots(compiledPlan, planNames(compiledPlan), { kind: "root", file: 0 });
  const lines = generateJavaScript(compiledPlan).module.split("\n");
  // A slot's writes, its unsets where its lifetime ends left out.
  const writes = (slot: number): string[] =>
    lines.filter((line) => new RegExp(`\\br${slot} = (?!undefined;)`, "u").test(line));
  const loops = compiledPlan.instructions.flatMap((instruction) =>
    instruction.kind === "loopStart" ? [instruction.loopId] : [],
  );
  assert.equal(loops.length, 3);
  for (const loopId of loops) {
    const part = (name: string): number =>
      slots.findIndex(
        (slot) => slot.kind === "loop" && slot.loopId === loopId && slot.part === name,
      );
    const source = part("source");
    const position = part("position");
    // The source is written only from `forSource`'s result, and the position only after it, so a source it refuses
    // leaves both as they were.
    assert.equal(writes(source).length, 1, lines.join("\n"));
    assert.match(writes(source)[0]!, new RegExp(`r${source} = rt\\.forSource\\(`, "u"));
    const installed = lines.indexOf(writes(source)[0]!);
    assert.equal(lines[installed + 1]!.trim(), `r${position} = 0;`);
    assert.ok(lines.some((line) => line.trim() === `r${position} += 1;`));
  }
  // Each round's variable has its own slot, bound at one place from the round's item.
  const variables = slots.flatMap((slot, at) =>
    slot.kind === "variable" && slot.variable.kind === "loop"
      ? [[slot.variable.name, at] as const]
      : [],
  );
  assert.deepEqual(
    variables.map(([name]) => name),
    ["x", "y", "k", "v"],
  );
  // A round reads its items relative to its source's base, the round its first item is.
  const [s, p] = (["source", "position"] as const).map((name) =>
    loops.map((loopId) =>
      slots.findIndex(
        (slot) => slot.kind === "loop" && slot.loopId === loopId && slot.part === name,
      ),
    ),
  );
  const read = (loop: number, at: string) => `r${s![loop]}.items[${at}]`;
  const round = (loop: number) => `r${p![loop]} - r${s![loop]}.base`;
  const single = (loop: number) =>
    `r${s![loop]}.items === null ? r${s![loop]}.start + r${p![loop]} : ${read(loop, round(loop))};`;
  const expected = [
    single(0),
    single(1),
    `${read(2, `2 * (${round(2)})`)};`,
    `${read(2, `2 * (${round(2)}) + 1`)};`,
  ];
  variables.forEach(([name, at], index) => {
    assert.equal(writes(at).length, 1, name);
    assert.equal(writes(at)[0]!.trim(), `r${at} = ${expected[index]}`, name);
  });
});

/** How a play continues at each stop: as it is, restored from its save, restored then forked, forked (`waitingSide`). */
const WAYS = [
  {},
  { restoreAtStops: true },
  { restoreAtStops: true, forkRestored: true },
  { forkAtStops: true },
] as const;

/** The stage's module of `plan`: its table and its program function, imported from its text. */
async function stageProgram(
  plan: InstructionPlan,
): Promise<{ table: GeneratedProgram["table"]; program: ProgramFunction<GeneratedLibrary> }> {
  const { module, table } = generateJavaScript(plan);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the module's one export is `program(rt)` (`PROGRAM_HEAD`), which gives the program's parts.
  const program = imported.default as ProgramFunction<GeneratedLibrary>;
  return { table, program };
}

/**
 * The stage's build of `plan`, whose one `for` loop goes through `items` (two cells per pair, key then value), and
 * where its sessions' saved frames differ from the oracle: after each call of a library's `save`, each live loop source
 * has `width · (length - base)` cells, and its cell `c`, read at every index, is `items[c + width · base]` from the
 * position on, and below it `null`, or that item where a single variable bound a number.
 */
async function watchedBuild(
  plan: InstructionPlan,
  items: readonly NativeValue[],
): Promise<{ build: PlannedBuild; mismatches: string[] }> {
  const { table, program } = await stageProgram(plan);
  const mismatches: string[] = [];
  const build: PlannedBuild = loadPlanned(plan, table, (rt) => {
    const save = rt.save;
    return program(
      Object.assign(rt, {
        save: (...[frame, place, values]: Parameters<GeneratedLibrary["save"]>) => {
          save(frame, place, values);
          for (const [index, loop] of regionFacts(build, frame).sources) {
            // EVIDENCE: the region's slot list makes this slot a `for` loop's source, unset, from `forSource` or rebased.
            const source = frame.slots[index] as LoopSource | undefined;
            if (source?.items === null || source === undefined) continue;
            const position = Number(frame.slots[loop.position]);
            const width = loop.pairs ? 2 : 1;
            const expected = (at: number): NativeValue | undefined => {
              const cell = at + width * source.base;
              if (at >= width * (position - source.base)) return items[cell];
              return !loop.pairs && typeof items[cell] === "number" ? items[cell] : null;
            };
            const length = width * (source.length - source.base);
            if (source.length * width !== items.length || source.items.length !== length)
              mismatches.push(`at ${place}: ${source.items.length} cells, not ${length}`);
            for (let at = 0; at < source.items.length; at += 1)
              if (!isDeepStrictEqual(source.items[at], expected(at)))
                mismatches.push(`at ${place}, round ${position}, base ${source.base}: cell ${at}`);
          }
        },
      }),
    );
  });
  return { build, mismatches };
}

test("a for loop over a list and over a dict's keys and values gives what V30 gives it through branches, waits, a waiting callee, continue, break and joins into its variable between waits, plain, restored, forked after a restore and forked", async () => {
  const sources = [
    [
      "function hold(x) {",
      "  wait 1 s",
      "  return x",
      "}",
      "let xs = [[1], [2], [3], [4], [5]]",
      "let kept = [[0]]",
      "for x in xs {",
      "  if x[0] == 2 {",
      "    continue",
      "  }",
      "  if x[0] == 5 {",
      "    break",
      "  }",
      "  x.add(9)",
      "  x += [x.length]",
      "  kept.add(x)",
      "  wait 1 s",
      "  let y = hold(x)",
      "  x += x",
      "  say y, instant",
      "  say x, instant",
      "}",
      "say kept, instant",
      "say xs, instant",
      "exit",
    ].join("\n"),
    [
      "function hold(v) {",
      "  wait 1 s",
      "  return v",
      "}",
      "function walk(d) {",
      "  let n = 0",
      "  for k, v in d {",
      '    if k == "b" {',
      "      v.add(9)",
      "    } else {",
      "      v += [7]",
      "      let w = hold(v)",
      "      say w, instant",
      "    }",
      "    wait 1 s",
      "    v += v",
      "    say k, instant",
      "    say v, instant",
      "    n = n + 1",
      "  }",
      "  return n",
      "}",
      "let toys = dict{ a: [1], b: [2], c: [3] }",
      "say walk(toys), instant",
      "say toys, instant",
      "exit",
    ].join("\n"),
  ];
  // Source 1: rounds 1, 3 and 4 run, each waiting at its `wait` and in `hold`; each round's `x` is its own copy
  // (V30 §23), `kept` holds copies as they were (V30 §12), `xs` stays as it was. Source 2: `walk` goes through its
  // copy of `toys`, waiting in `hold` and at its `wait`; `toys` stays as it was.
  const kept = ["[[0], [1, 9, 2], [3, 9, 2], [4, 9, 2]]", "[[1], [2], [3], [4], [5]]"];
  const expected: readonly (readonly Expected[])[] = [
    [
      ...waited(1000),
      waited(2000)[0],
      stack(["hold", "let y = «hold(x)»"]),
      ...waited(2000).slice(1),
      ...says("[1, 9, 2]", "[1, 9, 2, 1, 9, 2]"),
      waited(3000)[0],
      "stack",
      ...waited(3000).slice(1),
      waited(4000)[0],
      stack(["hold", "let y = «hold(x)»"]),
      ...waited(4000).slice(1),
      ...says("[3, 9, 2]", "[3, 9, 2, 3, 9, 2]"),
      waited(5000)[0],
      "stack",
      ...waited(5000).slice(1),
      waited(6000)[0],
      stack(["hold", "let y = «hold(x)»"]),
      ...waited(6000).slice(1),
      ...says("[4, 9, 2]", "[4, 9, 2, 4, 9, 2]", ...kept),
      closing(),
      "stack",
    ],
    [
      waited(1000)[0],
      stack(["walk", "walk(toys)"], ["hold", "let w = «hold(v)»"]),
      ...waited(1000).slice(1),
      ...says("[1, 7]"),
      waited(2000)[0],
      stack(["walk", "walk(toys)"]),
      ...waited(2000).slice(1),
      ...says("a", "[1, 7, 1, 7]"),
      ...waited(3000),
      ...says("b", "[2, 9, 2, 9]"),
      waited(4000)[0],
      stack(["walk", "walk(toys)"], ["hold", "let w = «hold(v)»"]),
      ...waited(4000).slice(1),
      ...says("[3, 7]"),
      waited(5000)[0],
      stack(["walk", "walk(toys)"]),
      ...waited(5000).slice(1),
      ...says("c", "[3, 7, 3, 7]", "3", 'dict{ "a": [1], "b": [2], "c": [3] }'),
      closing(),
      "stack",
    ],
  ];
  const compared = new Compared(
    sources.map((source) => [source, source] as const),
    WAYS.map((way) => JSON.stringify(way)),
  );
  for (const [at, source] of sources.entries())
    for (const way of WAYS) {
      const waits = at === 0 ? 6 : 5;
      assert.equal(
        await wrongOf(source, served(waits), expected[at]!, way, compared),
        null,
        `${source}\n${JSON.stringify(way)}`,
      );
    }
  // Each source as declared was credited once in each way, under the parameters its comparison was given (#3936).
  assert.equal(compared.wrong(), null);
});

test("a loop over an element a call picks visits it as it was while its body assigns the source, and reads the source anew when it starts again, plain, restored and forked (V30 §23)", async () => {
  const source = [
    "function pick {",
    "  return 0",
    "}",
    "function rounds(counts: integer[]) {",
    "  repeat counts[pick()] {",
    "    counts = [9]",
    "    wait 1 s",
    "    say counts[0], instant",
    "  }",
    "}",
    "let xs = [[1, 2], [3]]",
    "for n in [5, 6] {",
    "  for x in xs[pick()] {",
    "    xs = [[n]]",
    "    wait 1 s",
    "    say x, instant",
    "  }",
    "}",
    "rounds([2, 3])",
    "exit",
  ].join("\n");
  const expected: readonly Expected[] = [
    ...waited(1000),
    ...says("1"),
    ...waited(2000),
    ...says("2"),
    ...waited(3000),
    ...says("5"),
    waited(4000)[0],
    stack(["rounds", "rounds([2, 3])"]),
    ...waited(4000).slice(1),
    ...says("9"),
    ...waited(5000),
    ...says("9"),
    closing(),
    "stack",
  ];
  for (const way of WAYS)
    assert.equal(await wrongOf(source, served(5), expected, way), null, JSON.stringify(way));
});

test("at every save of a loop, plain, restored, forked after a restore or forked, its source holds null below the position (a single variable's number kept) and each round's item from it on, and Debug's view shows only the items ahead", async () => {
  // A list of lists; a list of strings and a null, whose rounds call a function that waits, so the loop's frame is
  // saved before a call too; a dict's keys and number values, whose pair cells are cleared whatever they hold.
  const loops: readonly (readonly [string, NativeValue[]])[] = [
    ["for x in [[1], [2]] {\n  wait 1 s\n}\nexit", [[1], [2]]],
    [
      'function hold(x) {\n  wait 1 s\n  return x\n}\nfor x in ["a", null, "b"] {\n  let y = hold(x)\n}\nexit',
      ["a", null, "b"],
    ],
    ["for k, v in dict{ a: 1.5, b: 2.5 } {\n  wait 1 s\n}\nexit", ["a", 1.5, "b", 2.5]],
  ];
  // Each play waits a second per round, in `hold` for the second, and ends at its `exit`.
  const plays: readonly (readonly Expected[])[] = [
    [...waited(1000), ...waited(2000), closing()],
    [
      waited(1000)[0],
      stack(["hold", "let y = «hold(x)»"]),
      ...waited(1000).slice(1),
      ...waited(2000),
      ...waited(3000),
      closing(),
      "stack",
    ],
    [...waited(1000), ...waited(2000), closing()],
  ];
  // Each play is credited by its source and its input's continuation (that the play used them is #3936's).
  const compared = new Compared(
    loops.map(([source]) => [source, source] as const),
    WAYS.map((way) => JSON.stringify(way)),
  );
  for (const [index, [source, items]] of loops.entries()) {
    const compiledPlan = plan(source);
    for (const way of WAYS) {
      const { build, mismatches } = await watchedBuild(compiledPlan, items);
      const at = `${source}\n${JSON.stringify(way)}`;
      const input = {
        build,
        fresh: { seed: 7 },
        operations: served(items.length / (index === 2 ? 2 : 1)),
        continued: way,
      };
      const trace = playTrace(input);
      assert.equal(wrongLines(trace, { "main.tease": source }, plays[index]!), null, at);
      assert.deepEqual(mismatches, [], at);
      compared.add(source, JSON.stringify(input.continued));
    }
  }
  assert.equal(compared.wrong(), null);
  // At the first stop, Debug's view of a single variable's and of a pair's source skips the cells of the round taken,
  // on the session as it ran and restored, forked, restored then forked, and forked then restored (its source rebased).
  for (const [[source, items], width] of [
    [loops[1]!, 1],
    [loops[2]!, 2],
  ] as const) {
    const compiledPlan = plan(source);
    const { table, program } = await stageProgram(compiledPlan);
    const build = loadBuild(compiledPlan, table, program);
    const session = createFreshGeneratedSession(build, { seed: 7 });
    session.run();
    const restored = (from: GeneratedRuntimeSession) =>
      restoreGeneratedSession(build, from.exportSave());
    const length = items.length / width;
    for (const [way, at] of [
      ["as it ran", session],
      ["restored", restored(session)],
      ["forked", session.fork()],
      ["restored then forked", restored(session).fork()],
      ["forked then restored", restored(session.fork())],
    ] as const) {
      const views = at
        .inspectState()
        .chain[0]!.slots.filter(
          (slot) => typeof slot === "object" && slot !== null && "loopSource" in slot,
        );
      assert.deepEqual(
        views,
        [{ loopSource: { items: items.slice(width).map(toCanonical), start: 0, length } }],
        `${source}, ${way}`,
      );
    }
  }
});

test("a round's list that holds its round's message handle shows the handle of that round's say (V30 §16, §37)", async () => {
  const source =
    'let xs = [[], []]\nfor x in xs {\n  let m = say "hi", instant\n  x += [m]\n  say x, instant\n}\nexit';
  const compiledPlan = plan(source);
  const trace = playTrace({
    build: await loadPlay(compiledPlan, generateJavaScript(compiledPlan)),
    fresh: { seed: 7 },
    operations: [{ kind: "run" }],
  });
  const says = trace.operations
    .flatMap((each) => (Array.isArray(each.events) ? each.events : []))
    .flatMap((event) =>
      typeof event === "object" && event !== null && !Array.isArray(event) && event.kind === "say"
        ? [event]
        : [],
    );
  // A handle shows as `<message N>`, `N` its say's sequence, whatever number the session's events start at.
  const rounds = says.filter((event) => event.text === "hi");
  assert.equal(rounds.length, 2);
  assert.deepEqual(
    says.map((event) => event.text),
    rounds.flatMap((event) => ["hi", `[<message ${String(event.sequence)}>]`]),
  );
  assert.equal(trace.ending, "halted");
});
