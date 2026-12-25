import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProjectWithBackend } from "../../src/compiler.js";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { writeJson } from "../../src/compiler/javascript/json.js";
import type { Instruction, InstructionPlan } from "../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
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
  wrongLines,
} from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Globals in main.tease's root region (`globalDeclarationCode` and `assignmentCode` in `stores.ts`), a switch's range
// case, whose test is `in`, and the fallback check of an `otherwise` or a call's `default:`, which only the type core's
// candidate route gives. Each program states what each of the host's values gives, played on generated code, and its
// names are the plan's.

const HOST = { globals: ["h", "g"] };

/** A host list of `items`. */
function list(...items: SerializableRuntimeValue[]): SerializableRuntimeValue {
  return { kind: "list", items };
}

/** The plan of `source` with the host values `h` and `g`, which must compile. */
function plan(source: string): InstructionPlan {
  const result = compiled(source, HOST);
  assert.ok(result !== null, source);
  return result;
}

/**
 * A play: the host's `h` and `g`, its lines, and the program's own globals at its end, which the test states beside the
 * host's two (V30 §12: a global is set up once at the session's start, before the story's first statement).
 */
type Case = readonly [
  h: SerializableRuntimeValue,
  g: SerializableRuntimeValue,
  lines: readonly Expected[],
  globals?: Readonly<Record<string, unknown>>,
];

/**
 * The plays of `compiledPlan` with each case that do not give their lines and globals, after its names and bindings;
 * each case compared is `added`.
 */
async function wrongOf(
  compiledPlan: InstructionPlan,
  source: string,
  cases: readonly Case[],
  added: (row: Case) => void,
): Promise<string[]> {
  const wrong = checkNamesAgainstPlan(compiledPlan).map((each) => `${source}: names ${each}`);
  if (moduleBindings(generateJavaScript(compiledPlan).module).most > NATIVE_BINDINGS)
    wrong.push(`${source}: native bindings`);
  const build = await loadPlay(compiledPlan, generateJavaScript(compiledPlan));
  for (const row of cases) {
    const [h, g, lines, globals] = row;
    const trace = playTrace({
      build,
      fresh: { seed: 7, globals: { h, g } },
      operations: [{ kind: "run" }],
    });
    const stores = globals === undefined ? {} : { globals: { h, g, ...globals } };
    const message = wrongLines(trace, { "main.tease": source }, lines, stores);
    if (message !== null) wrong.push(`${source} (${JSON.stringify([h, g])}): ${message}`);
    added(row);
  }
  return wrong;
}

/** A play with `g` true that says each of `texts` and ends at the closing `exit`, with `globals` at its end. */
const saying = (
  h: SerializableRuntimeValue,
  texts: readonly string[],
  globals?: Readonly<Record<string, unknown>>,
): Case => {
  const lines = [...says(...texts), closing()];
  return globals === undefined ? [h, true, lines] : [h, true, lines, globals];
};

const SWITCH = (range: string): string =>
  `switch h {\n  case ${range} {\n    say "in", instant\n  }\n  default {\n    say "out", instant\n  }\n}\nexit`;

/** A range case's subjects, and whether `1..3` and `1..=3` match each (V30 §32). Each is a play of both ranges. */
const RANGES: readonly (readonly [
  h: SerializableRuntimeValue,
  exclusive: boolean,
  inclusive: boolean,
])[] = [
  [0, false, false],
  [1, true, true],
  [2.5, true, true],
  [3, false, true],
  [4, false, false],
  ["1", false, false],
  [null, false, false],
];

/** The two ranges' plays of `RANGES`, each by the name of its subject and range, from `RANGES` as declared. */
const RANGE_PLAY = new WeakMap<Case, string>();
const ranged = (h: SerializableRuntimeValue, range: string, matched: boolean): Case => {
  const play = saying(h, [matched ? "in" : "out"]);
  RANGE_PLAY.set(play, `${range} (${JSON.stringify(h)})`);
  return play;
};

/** The family, by group: each source with its plays. */
const FAMILY: readonly (readonly [group: string, source: string, ...cases: Case[]])[] = [
  ["declare", "global total = 1\nsay total, instant\nexit", saying(true, ["1"], { total: 1 })],
  [
    "declare",
    'global greeting = "hi " + "there"\nglobal size = 2 * 3 + 1\nsay greeting, instant\nsay size, instant\nexit',
    saying(true, ["hi there", "7"], { greeting: "hi there", size: 7 }),
  ],
  // A global's start value reads one declared before it.
  [
    "declare",
    "global a = 1\nglobal b = a + 1\nsay b, instant\nexit",
    saying(true, ["2"], { a: 1, b: 2 }),
  ],
  // Globals are set up at the session's start, before the story's first statement (V30 §12).
  [
    "declare",
    'say "first", instant\nglobal late = 5\nsay late, instant\nexit',
    saying(true, ["first", "5"], { late: 5 }),
  ],
  // A start value checked against the global's written type, at the start value (V30 §13, TSR058); `null` repeats `"no"`.
  [
    "declare typed",
    "global n: integer = h\nsay n, instant\nexit",
    saying(2, ["2"], { n: 2 }),
    ["no", true, [fault("TSR058", "store", "h")]],
    [null, true, [fault("TSR058", "store", "h")]],
  ],
  [
    "read",
    "global total = 1\nlet y = total + 1\nsay y, instant\nexit",
    saying(true, ["2"], { total: 1 }),
  ],
  [
    "assign",
    "global total = 1\ntotal = total + 2\nsay total, instant\nexit",
    saying(true, ["3"], { total: 3 }),
  ],
  [
    "assign",
    "global xs = [1]\nxs += [2]\nxs += [3, 4]\nsay xs, instant\nexit",
    saying(true, ["[1, 2, 3, 4]"], { xs: list(1, 2, 3, 4) }),
  ],
  // A copy is the global's: a let of it and a change to the let leave the global as it was (V30 §12).
  [
    "assign",
    "global xs = [1]\nlet ys = xs\nys += [2]\nxs = ys\nys += [3]\nsay xs, instant\nsay ys, instant\nexit",
    saying(true, ["[1, 2]", "[1, 2, 3]"], { xs: list(1, 2) }),
  ],
  [
    "assign in branches",
    "global n = 0\nif h {\n  n = 1\n} else {\n  n = 2\n}\nsay n, instant\nexit",
    saying(true, ["1"], { n: 1 }),
    saying(false, ["2"], { n: 2 }),
  ],
  [
    "assign in loops",
    "global n = 0\nrepeat 3 {\n  n = n + 1\n}\nfor x in [1, 2] {\n  n = n + x\n}\nwhile n < 10 {\n  n = n + 2\n}\nsay n, instant\nexit",
    saying(true, ["10"], { n: 10 }),
  ],
  // A loop's header reads the global once; the body changes it (V30 §23).
  [
    "loop headers",
    "global n = 3\nrepeat n {\n  n = n - 1\n  say n, instant\n}\nexit",
    saying(true, ["2", "1", "0"], { n: 0 }),
  ],
  [
    "loop headers",
    "global xs = [1, 2]\nfor x in xs {\n  xs += [x]\n  say x, instant\n}\nsay xs, instant\nexit",
    saying(true, ["1", "2", "[1, 2, 1, 2]"], { xs: list(1, 2, 1, 2) }),
  ],
  // An assignment checked against the global's type, at the value (V30 §13, TSR058).
  [
    "assign typed",
    "global n = 0\nn = h\nsay n, instant\nexit",
    saying(2, ["2"], { n: 2 }),
    ["no", true, [fault("TSR058", "store", "n = «h»")]],
  ],
  [
    "beside variables",
    "global n = 1\nlet m = n\nif true {\n  let k = n + m\n  n = k\n}\nsay n, instant\nsay m, instant\nexit",
    saying(true, ["2", "1"], { n: 2 }),
  ],
  // A switch's range case: `in`, exclusive and inclusive, at each end, above, below, and on a subject that is no number.
  ["range case", SWITCH("1..3"), ...RANGES.map(([h, exclusive]) => ranged(h, "1..3", exclusive))],
  [
    "range case",
    SWITCH("1..=3"),
    ...RANGES.map(([h, , inclusive]) => ranged(h, "1..=3", inclusive)),
  ],
];

test("each program of the globals family gives what V30 gives it on generated code, and its names are the plan's", async (t) => {
  const counts: Record<string, number> = {};
  const wrong: string[] = [];
  // The range plays are declared by `RANGES` itself, so a range play left out while the family is built fails too.
  const compared = new Compared<Case | string>([
    ...declaredCases<Case>(FAMILY, 2).filter(([row]) => !RANGE_PLAY.has(row)),
    ...["1..3", "1..=3"].flatMap((range) =>
      RANGES.map(([h]) => {
        const name = `${range} (${JSON.stringify(h)})`;
        return [name, name] as const;
      }),
    ),
  ]);
  for (const [group, source, ...cases] of FAMILY) {
    wrong.push(
      ...(await wrongOf(plan(source), source, cases, (row) =>
        compared.add(RANGE_PLAY.get(row) ?? row),
      )),
    );
    counts[group] = (counts[group] ?? 0) + cases.length;
  }
  t.diagnostic(`plays by group: ${JSON.stringify(counts)}`);
  assert.deepEqual(wrong, []);
  // Each play of the family as declared was compared, once.
  assert.equal(compared.wrong(), null);
});

/** The fallback check's fault at the fallback `text` (V30 §18: the fallback has the left's type without `null`, or is `null`). */
const unfit = (text: string) => fault("TSR058", "fallback", text);

/** A function `f` that says `f` and gives the host's `h`. */
const CALLED_F = 'function f {\n  say "f", instant\n  return h\n}\n';

/**
 * Sources whose `otherwise` or call `default:` the candidate route (`CORE_BACKEND`) checks, with their plays: the
 * fallback `h`, unless `null`, must fit what it stands in for, and runs only when it is needed (V30 §18); where a
 * function gives it, it is checked at its own store.
 */
const CHECKED_FALLBACKS: readonly (readonly [source: string, ...cases: Case[]])[] = [
  [
    "let choices = [7, null]\nlet rounds = choices[1] otherwise h\nsay rounds, instant\nexit",
    [5, null, [...says("5"), closing()]],
    ["x", null, [unfit("otherwise «h»")]],
    // An unwritten whole number's fallback may be a fraction (ADR 0021 rules 1.2, 7); `rounds` holds an integer.
    [2.5, null, [fault("TSR058", "store", "choices[1] otherwise h")]],
    [null, null, [fault("TSR058", "store", "choices[1] otherwise h")]], // RECORDED: #3889
  ],
  // The left decides: the fallback is neither evaluated nor checked.
  [
    "let anchor = 4\nlet value = anchor otherwise h\nsay value, instant\nexit",
    ["x", null, [...says("4"), closing()]],
  ],
  [
    'let item: integer? = g\nsay item otherwise h, instant\nsay "after", instant\nexit',
    [5, null, [...says("5", "after"), closing()]],
    ["x", 3, [...says("3", "after"), closing()]],
    ["x", null, [unfit("otherwise «h»")]],
    [2.5, null, [unfit("otherwise «h»")]],
    [null, null, [...says("null", "after"), closing()]],
  ],
  [
    "let one = {next: {value: 3}}\nlet two = one.next\none = two\nlet copied = one\nsay copied.value otherwise h, instant\nexit",
    ["x", null, [...says("3"), closing()]],
  ],
  // A checked fallback that is itself an `otherwise`: checked whichever of its operands gives the value.
  [
    "let item: integer? = g\nsay item otherwise (h otherwise 1), instant\nexit",
    [5, null, [...says("5"), closing()]],
    ["x", 3, [...says("3"), closing()]],
    ["x", null, [unfit("h otherwise 1")]],
    [2.5, null, [unfit("h otherwise 1")]],
    [null, null, [...says("1"), closing()]],
  ],
  [
    "let item: integer? = g\nsay (item otherwise h) otherwise 3, instant\nexit",
    [5, null, [...says("5"), closing()]],
    ["x", 3, [...says("3"), closing()]],
    ["x", null, [unfit("otherwise «h»")]],
    [2.5, null, [unfit("otherwise «h»")]],
    [null, null, [...says("3"), closing()]],
  ],
  [
    "let item: integer? = g\nlet n = 0\nn = item otherwise h\nsay n, instant\nexit",
    [5, null, [...says("5"), closing()]],
    ["x", 3, [...says("3"), closing()]],
    ["x", null, [unfit("otherwise «h»")]],
    [2.5, null, [unfit("otherwise «h»")]],
    // V30 §13, TSR058: `n` holds an integer.
    [null, null, [fault("TSR058", "store", "item otherwise h")]],
  ],
  // `f` runs only when the fallback is selected, before the check; in the first, the check falls at `f()`, not at its
  // parentheses.
  [
    'function f {\n  say "f", instant\n  return h\n}\nlet item: integer? = g\nsay item otherwise (f()), instant\nexit',
    [5, null, [...says("f", "5"), closing()]],
    [5, 3, [...says("3"), closing()]],
    ["x", null, [...says("f"), unfit("f()")]],
    [2.5, null, [...says("f"), unfit("f()")]],
    [null, null, [...says("f", "null"), closing()]],
  ],
  [
    'function f {\n  say "f", instant\n  return h\n}\nlet item: integer? = g\nlet n = 0\nn = item otherwise f()\nsay n, instant\nexit',
    ["x", null, [...says("f"), unfit("f()")]],
    [2.5, null, [...says("f"), unfit("f()")]],
    // The check passes `null`; V30 §13, TSR058: `n` holds an integer.
    [null, null, [...says("f"), fault("TSR058", "store", "item otherwise f()")]],
  ],
  // A call's `default:` that calls `f`, run only when the call needs it (V30 §16, §13, §33) and checked as an
  // `otherwise`'s fallback, at `f()` inside its parentheses.
  [
    `${CALLED_F}let xs = [1]\nsay xs.get(g, default: (f())), instant\nexit`,
    [5, 5, [...says("f", "5"), closing()]],
    ["x", 0, [...says("1"), closing()]],
    ["x", 5, [...says("f"), unfit("f()")]],
    [null, 5, [...says("f", "null"), closing()]],
  ],
  [
    `${CALLED_F}let n = 0\nn = [1].get(g, default: f())\nsay n, instant\nexit`,
    // The check passes `null`; V30 §13, TSR058: `n` holds an integer.
    [null, 5, [...says("f"), fault("TSR058", "store", "[1].get(g, default: f())")]],
  ],
  [
    `${CALLED_F}say fileFromBase64(g, default: f()), instant\nexit`,
    ["abc", "x", [...says("f", "abc"), closing()]],
    [5, "x", [...says("f"), unfit("f()")]],
  ],
  [
    `${CALLED_F}say decryptText(g, key: "k", default: f()), instant\nexit`,
    ["abc", "x", [...says("f", "abc"), closing()]],
    [5, "x", [...says("f"), unfit("f()")]],
  ],
  // Two checked stores: the inner `otherwise`'s checks first.
  [
    `${CALLED_F}let item: integer? = g\nsay [1].get(5, default: item otherwise f()), instant\nexit`,
    [5, 3, [...says("3"), closing()]],
    ["x", null, [...says("f"), unfit("f()")]],
    [2.5, null, [...says("f"), unfit("f()")]],
  ],
  [
    `${CALLED_F}let n: integer | string = fromJson(g, default: (f()), files: false)\nsay n, instant\nexit`,
    [true, "x", [...says("f"), unfit("f()")]],
  ],
];

/**
 * Sources whose conversion's `default:` only the conversion's own check takes, as it runs: `toInteger` requires a whole
 * number for its default and rejects `null`, whatever the destination takes (V30 §13, #2251; ruling 66346 on #4189).
 */
const CONVERTED_DEFAULTS: readonly (readonly [source: string, ...cases: Case[]])[] = [
  [
    `${CALLED_F}let n: integer | string = toInteger(g, default: (f()))\nsay n, instant\nexit`,
    ["fallback", "x", [...says("f"), fault("TSR058", "default", "f()")]],
    [null, "x", [...says("f"), fault("TSR058", "default", "f()")]],
  ],
  [
    `${CALLED_F}say toInteger(g, default: (f())), instant\nexit`,
    [2.5, "x", [...says("f"), fault("TSR058", "default", "f()")]],
  ],
];

test("the check of an otherwise's fallback or a call's default, or a conversion's own, from source through the type core's candidate route, gives what its row states", async (t) => {
  const wrong: string[] = [];
  const rows = [...CHECKED_FALLBACKS, ...CONVERTED_DEFAULTS];
  const compared = new Compared(declaredCases<Case>(rows, 1));
  for (const [source, ...cases] of rows) {
    const result = compileProjectWithBackend([{ path: "main.tease", source }], HOST, CORE_BACKEND);
    assert.ok(result.plan !== null, source);
    const checked = !CONVERTED_DEFAULTS.some(([converted]) => converted === source);
    // (the check stands at the fallback itself, before anything stores it)
    assert.equal(writeJson(result.plan).includes('"cellCheck"'), checked, source);
    wrong.push(...(await wrongOf(result.plan, source, cases, (row) => compared.add(row))));
  }
  t.diagnostic(`plays: ${rows.reduce((count, [, ...cases]) => count + cases.length, 0)}`);
  assert.deepEqual(wrong, []);
  assert.equal(compared.wrong(), null);
});

test("a global's declaration fails at the declaration's place and checks at its start value's, and an assignment stores at its target's", () => {
  const declaring = plan("global n: integer = h + 1\nn = h\nexit");
  const program = generateJavaScript(declaring);
  const places = program.table.places;
  const lines = program.module.split("\n").map((line) => line.trim());
  const at = (pattern: RegExp): number => {
    const line = lines.find((each) => pattern.test(each));
    assert.ok(line !== undefined, String(pattern));
    return Number(/, (\d+)[,)]/u.exec(line)![1]);
  };
  const index = declaring.instructions.findIndex((each) => each.kind === "declareGlobal");
  const declaration = declaring.instructions[index]!;
  assert.ok(declaration.kind === "declareGlobal");
  const begun = at(/^rt\.beginGlobal\(/u);
  const declared = at(/^rt\.declareGlobal\(/u);
  assert.deepEqual([places[begun]!.instruction, places[declared]!.instruction], [index, index]);
  assert.equal(writeJson(places[begun]!.span), writeJson(declaration.span));
  assert.equal(writeJson(places[declared]!.span), writeJson(declaration.value.span));
  // The table's row for the global names the declaration's place.
  assert.deepEqual(
    program.table.globals.map(({ name, place }) => [name, place]),
    [["n", begun]],
  );
  // The start value's code stands between the two; the stored value is not copied first (the entries copy).
  const line = (pattern: RegExp): number => lines.findIndex((each) => pattern.test(each));
  const sum = line(/rt\.binary\(/u);
  assert.ok(line(/^rt\.beginGlobal\(/u) < sum && sum < line(/^rt\.declareGlobal\(/u));
  assert.ok(!lines.some((each) => /rt\.(declareGlobal|assignGlobal)\(.*rt\.copy\(/u.test(each)));
  const assignment = declaring.instructions.find(
    (each): each is Extract<Instruction, { kind: "assign" }> => each.kind === "assign",
  )!;
  const assigned = at(/^rt\.assignGlobal\(/u);
  assert.equal(writeJson(places[assigned]!.span), writeJson(assignment.target.span));
});

test("an otherwise's fallback check stands on the fallback's way, inside the block the left leaves when it decides", () => {
  // A left that decides fits the check's type in this file's compiled plans, so their runs cannot show a check on its
  // way; the code does: the check stands between the left's way out and the end of the block it leaves.
  const source = "let item: integer? = g\nsay item otherwise h, instant\nexit";
  const checked = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    HOST,
    CORE_BACKEND,
  ).plan;
  assert.ok(checked !== null);
  const lines = generateJavaScript(checked)
    .module.split("\n")
    .map((line) => line.trim());
  const leaves = lines.findIndex((line) => /^if \(.* !== null\) break (\w+);$/u.test(line));
  const label = /break (\w+);$/u.exec(lines[leaves] ?? "")?.[1];
  assert.ok(label !== undefined);
  const opens = lines.indexOf(`${label}: {`);
  assert.ok(opens >= 0 && opens < leaves);
  // (the first `rt.typeCheck` is that of `item`'s store)
  const check = lines.findLastIndex((line) => line.startsWith("rt.typeCheck("));
  let closes = opens + 1;
  for (let depth = 1; depth > 0; closes += 1) {
    const line = lines[closes]!;
    depth += (line.endsWith("{") ? 1 : 0) - (line.startsWith("}") ? 1 : 0);
  }
  assert.ok(leaves < check && check < closes - 1, `${leaves} ${check} ${closes}`);
});
