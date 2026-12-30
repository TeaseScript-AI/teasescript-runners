import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { writeJson } from "../../src/compiler/javascript/json.js";
import type { GeneratedProgram } from "../../src/compiler/javascript/model.js";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { STRUCTURE_DEPTH } from "../../src/compiler/javascript/structure-depth.js";
import type { Instruction, InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { regionSlots } from "../../src/plan/slot-order.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { checkNamesAgainstPlan } from "../helpers/plan-names-check.js";
import { moduleBindings } from "./bindings.js";
import { compiled, SHOWN, WRITTEN } from "./literals.js";
import {
  closing,
  Compared,
  declaredCases,
  exit,
  type Expected,
  fault,
  says,
  wrongLines,
} from "./played.js";
import { EXIT, type RecordedCall, recordProgram, type RecordedValue } from "./recording-runtime.js";
import { placesOf } from "../helpers/plan-facts.js";

// Control without waits in main.tease's root region (`control.ts`): `if`/`else` and `switch`, scope blocks and their
// locals, `while` with `break` and `continue`, and `and`, `or` and `otherwise`. The recording runtime returns scripted
// values for `rt.global`, so each test drives the ways a branch or a loop takes, through the host values `h` and `g`.

const HOST = { globals: ["h", "g"] };

/** The plan of `source` with the host values `h` and `g`, which must compile. */
function plan(source: string): InstructionPlan {
  const result = compiled(source, HOST);
  assert.ok(result !== null, source);
  return result;
}

/** `source`'s program run on the recording runtime, the reads of `h` and `g` giving `globals` in order. */
async function run(
  source: string,
  globals: readonly RecordedValue[],
): Promise<{
  program: GeneratedProgram;
  calls: RecordedCall[];
  returned: RecordedValue | undefined;
}> {
  const program = generateJavaScript(plan(source));
  const { calls, returned } = await recordProgram(program, { global: globals });
  return { program, calls, returned };
}

/** The texts the program said, in order. */
function said(calls: readonly RecordedCall[]): RecordedValue[] {
  return calls.filter(({ entry }) => entry === "say").map(({ values }) => values[0]!);
}

/** `depth` nested `if h`, around one say. */
function nested(depth: number): string {
  return `${"if h {\n".repeat(depth)}say "deep", instant\n${"}\n".repeat(depth)}exit`;
}

const IF_ELSE = 'if h {\n  say "a", instant\n} else {\n  say "b", instant\n}\nexit';

test("an if runs the way its condition gives, and a condition that is not true or false is TSR026", async () => {
  assert.deepEqual(said((await run(IF_ELSE, [true])).calls), ["a"]);
  assert.deepEqual(said((await run(IF_ELSE, [false])).calls), ["b"]);
  // The check names the condition as a condition does, at its place; the recording runtime does not throw.
  const { calls, program } = await run(IF_ELSE, ["x"]);
  const check = calls.find(({ entry }) => entry === "notBoolean")!;
  assert.deepEqual(check.constant, { rule: "condition", label: "h" });
  assert.deepEqual(check.values, ["x"]);
  const condition = plan(IF_ELSE).instructions.find(
    (instruction): instruction is Extract<Instruction, { kind: "jumpIfFalse" }> =>
      instruction.kind === "jumpIfFalse",
  )!;
  assert.equal(
    writeJson(placesOf(program.table)[check.place]!.span),
    writeJson(condition.condition.span),
  );
  const chain =
    'if h {\n  say "a", instant\n} else if g {\n  say "b", instant\n} else {\n  say "c", instant\n}\nexit';
  assert.deepEqual(said((await run(chain, [false, true])).calls), ["b"]);
  assert.deepEqual(said((await run(chain, [false, false])).calls), ["c"]);
  assert.deepEqual(said((await run(chain, [true])).calls), ["a"]);
});

test("a switch keeps its subject in a frame slot and tests the cases in order", async () => {
  const source =
    'switch h {\n  case 1 {\n    say "one", instant\n  }\n  default {\n    say "other", instant\n  }\n}\nexit';
  const switched = plan(source);
  const slots = regionSlots(switched, planNames(switched), { kind: "root", file: 0 });
  assert.ok(slots.some((slot) => slot.kind === "temporary"));
  const { program, calls } = await run(source, [1]);
  assert.match(
    program.module,
    new RegExp(`let \\[${slots.map((_, at) => `r${at}`).join(", ")}\\] = f;`, "u"),
  );
  // The subject is read once and copied into its slot, as a temporary takes a copy; each case compares the
  // slot's value with the case's.
  assert.equal(calls.filter(({ entry }) => entry === "global").length, 1);
  const copy = calls.find(({ entry }) => entry === "copy")!;
  assert.deepEqual(copy.values, [1]);
  assert.ok(
    calls.some(
      ({ entry, values }) => entry === "binary" && values[0] === copy.result && values[1] === 1,
    ),
  );
});

test("a while runs its rounds while its condition is true; break and continue go where V30 says", async () => {
  const loop = 'while h {\n  say "r", instant\n}\nexit';
  const twice = await run(loop, [true, true, false]);
  assert.deepEqual(said(twice.calls), ["r", "r"]);
  assert.equal(twice.calls.filter(({ entry }) => entry === "global").length, 3);
  assert.equal(twice.returned, EXIT);
  const breaking = 'while true {\n  if h {\n    break\n  }\n  say "r", instant\n}\nexit';
  assert.deepEqual(said((await run(breaking, [false, true])).calls), ["r"]);
  // Reads alternate: h (the loop), g (the if); a continue goes back to the condition.
  const continuing = 'while h {\n  if g {\n    continue\n  }\n  say "r", instant\n}\nexit';
  assert.deepEqual(said((await run(continuing, [true, true, true, false, false])).calls), ["r"]);
});

test("and, or and otherwise read their right operand only when the left does not decide", async () => {
  const reads = async (source: string, globals: readonly RecordedValue[]) => {
    const { calls } = await run(source, globals);
    return { reads: calls.filter(({ entry }) => entry === "global").length, said: said(calls) };
  };
  assert.deepEqual(await reads("say h and g, instant\nexit", [false]), { reads: 1, said: [false] });
  assert.deepEqual(await reads("say h and g, instant\nexit", [true, true]), {
    reads: 2,
    said: [true],
  });
  assert.deepEqual(await reads("say h or g, instant\nexit", [true]), { reads: 1, said: [true] });
  assert.deepEqual(await reads("say h or g, instant\nexit", [false, false]), {
    reads: 2,
    said: [false],
  });
  assert.deepEqual(await reads("say h otherwise 1, instant\nexit", [null]), {
    reads: 1,
    said: [1],
  });
  assert.deepEqual(await reads("say h otherwise 1, instant\nexit", [5]), { reads: 1, said: [5] });
  // A left operand that is not true or false is TSR026 by the logical rule, naming the operand.
  const { calls } = await run("say h and g, instant\nexit", ["x", true]);
  const check = calls.find(({ entry }) => entry === "notBoolean")!;
  assert.deepEqual(check.constant, { rule: "and", label: "h" });
});

test("a local is a frame slot in regionSlots' order, and its let checks the name first", async () => {
  const source = "if h {\n  let y = 1\n  let z = [y]\n  say z, instant\n}\nexit";
  const local = plan(source);
  const slots = regionSlots(local, planNames(local), { kind: "root", file: 0 });
  assert.deepEqual(
    slots.map((slot) => (slot.kind === "variable" ? slot.variable.name : slot.kind)),
    ["y", "z"],
  );
  const { program, calls } = await run(source, [true]);
  assert.match(program.module, /let \[r0, r1\] = f;/u);
  assert.match(program.module, /r0 = 1;/u);
  assert.deepEqual(
    calls.filter(({ entry }) => entry === "declare").map(({ constant }) => constant),
    [{ name: "y" }, { name: "z" }],
  );
  assert.deepEqual(checkNamesAgainstPlan(local), []);
});

test("expression slots are declared once at the top of their function, none in an instruction's block", () => {
  const { module } = generateJavaScript(
    plan("let x = 1\nwhile h {\n  if g and h {\n    x = x + 1\n  }\n}\nsay x, instant\nexit"),
  );
  // In `file0`'s body, for the condition, the loop's condition and the assignment, and in the say's callback.
  const bindings = moduleBindings(module);
  assert.ok(bindings.slots > 0);
  assert.deepEqual(bindings.nested, []);
  assert.ok(bindings.most <= NATIVE_BINDINGS);
});

test("an else if chain's ways nest one level deeper than the chain, to the bound", () => {
  // An `else if` chain is one `if` however long: its way holds what an `if`'s does, and it stands as deep as one.
  const ways = (first: string, links = 200): string =>
    `if h {\n${first}}${' else if g {\nsay "g", instant\n}'.repeat(links - 1)}\n`;
  // A `while` is one level, an `if` two, so the way's own level shows.
  const deep = (depth: number, loops = 0): string =>
    `${"if h {\n".repeat(depth)}${"while h {\n".repeat(loops)}say "deep", instant\n${"}\n".repeat(depth + loops)}`;
  generateJavaScript(plan(`${ways(deep(STRUCTURE_DEPTH / 2 - 2, 2), 2)}exit`));
  generateJavaScript(
    plan(`${deep(STRUCTURE_DEPTH / 2 - 1).replace('say "deep", instant\n', ways(""))}exit`),
  );
});

test("code nested to the bound imports and runs its innermost way", async () => {
  const depth = STRUCTURE_DEPTH / 2;
  const { calls } = await run(
    nested(depth),
    Array.from({ length: depth }, () => true),
  );
  assert.deepEqual(said(calls), ["deep"]);
});

/** A play: the host's `h` and `g`, its lines, and the host's other values, if any. */
type Case = readonly [
  h: SerializableRuntimeValue,
  g: SerializableRuntimeValue,
  lines: readonly Expected[],
  others?: Readonly<Record<string, SerializableRuntimeValue>>,
];

/** A play with `g` true that says each of `texts` and ends at the closing `exit`. */
const saying = (h: SerializableRuntimeValue, ...texts: string[]): Case => [
  h,
  true,
  [...says(...texts), closing()],
];

/** A condition, or an `and` or `or` operand, that is not true or false, at `text` (V30 §7, TSR026). */
const notBoolean = (text: string) => fault("TSR026", "condition", text);

/** A play with `h` `h` that ends at the `exit` at `text` (V30 §30: `exit` never returns). */
const exiting = (h: SerializableRuntimeValue, text: string): Case => [h, true, [exit(text)]];

/** Where a literal of each kind comes from, with how `say` shows it (`SHOWN`). */
const SHOWN_LITERALS = WRITTEN.map(({ kind, literal }) => ({ kind, literal, ...SHOWN[kind]! }));

/** The plays built from another table, each by its name there (`WRITTEN`'s kinds, the switch's subjects). */
const BUILT = new WeakMap<Case, string>();
const built = (name: string, play: Case): Case => {
  BUILT.set(play, name);
  return play;
};
const SUBJECTS = ["3", "2.5"] as const;

/**
 * The family, by group: each source with its plays. Not here: a source of the old family that does not compile, a
 * play of the same text as one played (a second `true and true`), and an input the source does not name (an `h` of
 * `false` where the source has no `h`).
 */
const FAMILY: readonly (readonly [group: string, source: string, ...cases: Case[]])[] = [
  // A literal condition or operand takes its way (V30 §7, §5).
  ["if", 'if true {\n  say "t", instant\n} else {\n  say "f", instant\n}\nexit', saying(true, "t")],
  [
    "while",
    "let n = 0\nwhile true and n < 2 {\n  n = n + 1\n  say n, instant\n}\nexit",
    saying(true, "1", "2"),
  ],
  ["and", "say true and true, instant\nexit", saying(true, "true")],
  ["or", "say false or true, instant\nexit", saying(true, "true")],
  // `otherwise` gives its fallback when the left is `null` (V30 §18); a local of a scope block is bound and read in its
  // frame slot (V30 §14). Each kind shows as `SHOWN` gives it.
  ...SHOWN_LITERALS.map(
    ({ kind, literal, said }) =>
      [
        "otherwise",
        `say [${literal}, null][1] otherwise ${literal}, instant\nexit`,
        built(`otherwise ${kind}`, saying(true, said)),
      ] as const,
  ),
  ...SHOWN_LITERALS.map(
    ({ kind, literal, nested }) =>
      [
        "local",
        `if true {\n  let y = ${literal}\n  let z = [y, y]\n  say z, instant\n}\nexit`,
        built(`local ${kind}`, saying(true, `[${nested}, ${nested}]`)),
      ] as const,
  ),
  // The subject is tested against the cases in order; no match runs `default` (V30 §32).
  ...SUBJECTS.map(
    (literal) =>
      [
        "switch",
        `switch ${literal} {\n  case 3 {\n    say "three", instant\n  }\n  default {\n    say "other", instant\n  }\n}\nexit`,
        built(`switch ${literal}`, saying(true, literal === "3" ? "three" : "other")),
      ] as const,
  ),
  // A condition or a logical operand is `true` or `false`, with no truthiness (V30 §7); `otherwise` gives any left
  // that is not `null` (V30 §18).
  [
    "host",
    IF_ELSE,
    saying(true, "a"),
    saying(false, "b"),
    ["x", true, [notBoolean("h")]],
    [null, true, [notBoolean("h")]],
    [0, true, [notBoolean("h")]],
  ],
  [
    "host",
    "say h and g, instant\nexit",
    [true, false, [...says("false"), closing()]],
    [false, false, [...says("false"), closing()]],
    ["x", false, [notBoolean("h")]],
    [null, false, [notBoolean("h")]],
    [0, false, [notBoolean("h")]],
  ],
  [
    "host",
    "say h or g, instant\nexit",
    [true, false, [...says("true"), closing()]],
    [false, false, [...says("false"), closing()]],
    ["x", false, [notBoolean("h")]],
    [null, false, [notBoolean("h")]],
    [0, false, [notBoolean("h")]],
  ],
  [
    "host",
    "say h otherwise 2, instant\nexit",
    saying(null, "2"),
    ...[0, true, false, "x"].map((left) => saying(left, String(left))),
  ],
  // `continue` goes back to the condition, `break` leaves the loop, an inner loop's `let` is new each round (V30 §23).
  [
    "loops",
    "let i = 0\nwhile i < 3 {\n  i = i + 1\n  if i == 2 {\n    continue\n  }\n  say i, instant\n}\nexit",
    saying(true, "1", "3"),
  ],
  [
    "loops",
    "let i = 0\nwhile true {\n  i = i + 1\n  if i > 2 {\n    break\n  }\n  say i, instant\n}\nexit",
    saying(true, "1", "2"),
  ],
  [
    "loops",
    "let i = 0\nwhile i < 2 {\n  let j = 0\n  while j < 2 {\n    j = j + 1\n    say [i, j], instant\n  }\n  i = i + 1\n}\nexit",
    saying(true, "[0, 1]", "[0, 2]", "[1, 1]", "[1, 2]"),
  ],
  // A local named like a host value fails at its `let` (the old test's fact; TSR001).
  [
    "declare",
    "if true {\n  let x = 1\n  say x, instant\n}\nexit",
    [true, true, [fault("TSR001", "declare", "let x = 1")], { x: 0 }],
  ],
  [
    "declare",
    "while h {\n  let x = 1\n  say x, instant\n}\nexit",
    [true, true, [fault("TSR001", "declare", "let x = 1")], { x: 0 }],
  ],
  // A main whose closing `end` no way reaches ends at the `exit` its way takes (V30 §30).
  ["ends", 'exit\nsay "dead", instant', exiting(true, "exit")],
  ["ends", "exit\nlet x = 1", exiting(true, "exit")],
  ["ends", 'exit\nif true {\n  say "dead", instant\n}', exiting(true, "exit")],
  [
    "ends",
    'if h {\n  exit\n  say "dead", instant\n} else {\n  exit\n}',
    exiting(true, "«exit»\n  say"),
    exiting(false, "«exit»\n}"),
  ],
  [
    "ends",
    'if h {\n  exit\n} else {\n  exit\n}\nsay "dead", instant',
    exiting(true, "if h {\n  «exit»"),
    exiting(false, "else {\n  «exit»"),
  ],
  ["ends", "if true {\n  exit\n}", exiting(true, "exit")],
  ["ends", "while true {\n  exit\n}", exiting(true, "exit")],
  ["ends", 'if false {\n  say "a", instant\n} else {\n  exit\n}', exiting(true, "exit")],
  [
    "ends",
    "if h {\n  exit\n} else {\n  exit\n}",
    exiting(true, "if h {\n  «exit»"),
    exiting(false, "else {\n  «exit»"),
  ],
  ["ends", "while h {\n  exit\n}\nexit", exiting(true, "{\n  «exit»"), exiting(false, "}\n«exit»")],
  // A condition the compiler alone shows constant still runs to its `exit`.
  ["constant", "if true and true {\n  exit\n}", exiting(true, "exit")],
  ["constant", "while true and true {\n  exit\n}", exiting(true, "exit")],
  ["constant", "let value = 1\nif value is integer {\n  exit\n}", exiting(true, "exit")],
  // A round that passes a `let` by still runs (V30 §14: a block's own `let` is new each time it runs).
  [
    "rounds",
    "let visits = 0\nwhile visits < 2 {\n  visits += 1\n  if visits == 1 {\n    let prior = 10\n  }\n  say visits, instant\n}\nexit",
    saying(true, "1", "2"),
  ],
];

test("each program of the control family gives what V30 gives it on generated code, and its names are the plan's", async (t) => {
  const counts: Record<string, number> = {};
  const wrong: string[] = [];
  // The built plays are declared by their own tables, so one left out while the family is built fails too.
  const compared = new Compared<Case | string>([
    ...declaredCases<Case>(FAMILY, 2).filter(([row]) => !BUILT.has(row)),
    ...[
      ...WRITTEN.flatMap(({ kind }) => [`otherwise ${kind}`, `local ${kind}`]),
      ...SUBJECTS.map((subject) => `switch ${subject}`),
    ].map((name) => [name, name] as const),
  ]);
  for (const [group, source, ...cases] of FAMILY) {
    const compiledPlan = plan(source);
    const names = checkNamesAgainstPlan(compiledPlan);
    if (names.length > 0) wrong.push(`${source}: names ${names.join("; ")}`);
    const bindings = moduleBindings(generateJavaScript(compiledPlan).module);
    if (bindings.nested.length > 0 || bindings.most > NATIVE_BINDINGS)
      wrong.push(`${source}: bindings`);
    const build = await loadPlay(compiledPlan, generateJavaScript(compiledPlan));
    for (const row of cases) {
      const [h, g, lines, others = {}] = row;
      const trace = playTrace({
        build,
        fresh: { seed: 7, globals: { ...others, h, g } },
        operations: [{ kind: "run" }],
      });
      const message = wrongLines(trace, { "main.tease": source }, lines);
      if (message !== null) wrong.push(`${source} (${JSON.stringify([h, g])}): ${message}`);
      compared.add(BUILT.get(row) ?? row);
      counts[group] = (counts[group] ?? 0) + 1;
    }
  }
  t.diagnostic(`plays by group: ${JSON.stringify(counts)}`);
  assert.deepEqual(wrong, []);
  // Each play of the family as declared was credited once, where a comparison ran under its key (that the comparison
  // played that row's input is #3936's).
  assert.equal(compared.wrong(), null);
});
