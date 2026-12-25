import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { writeJson } from "../../src/compiler/javascript/json.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import type { RuntimeBuiltinFunction } from "../../src/runtime/values/builtin-calls.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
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
  warning,
  wrongLines,
} from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Calls of built-in and host functions in main.tease's root region (`callStep` in `expression-steps.ts`), with a
// conversion's `default:`. Each program states what each of the host's values and functions gives, played on generated
// code, and its names are the plan's.

const HOST = { globals: ["h", "g"], builtins: ["hostThing", "hostOther"] };

/** The host's functions: what each gives, or none. */
type Functions = "given" | "missing" | "failing" | "unholdable";

function functions(kind: Functions): Record<string, RuntimeBuiltinFunction> {
  if (kind === "missing") return {};
  if (kind === "failing")
    return {
      hostThing: () => {
        throw new Error("the host refuses");
      },
      hostOther: () => 1,
    };
  if (kind === "unholdable")
    return { hostThing: () => Number.POSITIVE_INFINITY, hostOther: () => 1 };
  // What it was given, as text: each argument as the host received it, a list as `{ kind, items }`.
  return {
    hostThing: (call) => JSON.stringify({ positional: call.positional, named: call.named }),
    hostOther: () => 1,
  };
}

/** The plan of `source`, which must compile. */
function plan(source: string): InstructionPlan {
  const result = compiled(source, HOST);
  assert.ok(result !== null, source);
  return result;
}

/** A play: the host's `h` and `g`, its lines, and the host's functions (`given` unless named). */
type Case = readonly [
  h: SerializableRuntimeValue,
  g: SerializableRuntimeValue,
  lines: readonly Expected[],
  kind?: Functions,
];

/** A play that says each of `texts` and ends at the closing `exit`. */
const saying = (
  h: SerializableRuntimeValue,
  g: SerializableRuntimeValue,
  ...texts: string[]
): Case => [h, g, [...says(...texts), closing()]];

/** A conversion's fault at its call `text`: a value it cannot convert (V30 §13, TSR058). */
const unconverted = (text: string) => fault("TSR058", "conversion", text);

/** A built-in or host function's fault at its call `text`. */
const failed = (code: string, text: string) => fault(code, "function", text);

/**
 * The family, by group: each source, to which the test appends `exit`, with its plays. Not played: the plays that
 * witness #3789 and #3791, with those issues.
 */
const FAMILY: readonly (readonly [group: string, body: string, ...cases: Case[]])[] = [
  // A conversion gives the converted value, or fails at the call (V30 §13, Type conversion).
  [
    "conversions",
    "say toInteger(h), instant",
    saying("7", 1, "7"),
    ["x", 1, [unconverted("toInteger(h)")]],
    ["", 1, [unconverted("toInteger(h)")]],
    saying(2, 1, "2"),
    // `toInteger` discards the fractional part toward zero, of number text and of a number; `true` is neither.
    saying("2.5", 1, "2"),
    saying(2.5, 1, "2"),
    [true, 1, [unconverted("toInteger(h)")]],
    [null, 1, [unconverted("toInteger(h)")]],
  ],
  [
    "conversions",
    'say toString(h) + "!", instant\nsay toNumber(h) + 1, instant',
    saying("7", 1, "7!", "8"),
    saying("2.5", 1, "2.5!", "3.5"),
    ["x", 1, [...says("x!"), unconverted("toNumber(h)")]],
    ["", 1, [...says("!"), unconverted("toNumber(h)")]],
    [null, 1, [...says("null!"), unconverted("toNumber(h)")]],
  ],
  [
    "conversions",
    "say toBoolean(h), instant",
    saying("true", 1, "true"),
    ["no", 1, [unconverted("toBoolean(h)")]],
    ["yes", 1, [unconverted("toBoolean(h)")]],
  ],
  // Without a context a session uses UTC and locale-neutral text (`docs/runtime/HOST-INTEGRATION.md`).
  [
    "conversions",
    "say toDate(h), instant",
    saying("2026-11-17", 1, "2026-11-17"),
    ["x", 1, [unconverted("toDate(h)")]],
  ],
  // A `default:` is evaluated only when the value cannot be converted, then checked at its own place (V30 §13).
  [
    "defaults",
    "say toInteger(h, default: 0), instant",
    saying("7", 1, "7"),
    saying("2.5", 1, "2"),
    saying("x", 1, "0"),
    saying("", 1, "0"),
    saying(3, 1, "3"),
  ],
  [
    "defaults",
    "say toNumber(h, default: g), instant",
    saying("x", 4, "4"),
    ["x", "y", [fault("TSR058", "default", "default: «g»")]],
    saying("2", "y", "2"),
  ],
  [
    "defaults",
    "say toInteger(h, default: toInteger(g, default: 9)), instant",
    saying("x", "y", "9"),
    saying("x", "5", "5"),
    saying("3", "y", "3"),
  ],
  // Its twin shows the default runs when owed; the first play, that it does not run otherwise (plan C6).
  [
    "defaults",
    "let xs = [1, 2]\nsay toInteger(h, default: xs.removeFirst()), instant\nsay xs, instant",
    saying("7", 1, "7", "[1, 2]"),
    saying("x", 1, "1", "[2]"),
  ],
  [
    "defaults",
    "repeat 2 {\n  say toInteger(h, default: 0) + 1, instant\n}",
    saying("x", 1, "1", "1"),
    saying("4", 1, "5", "5"),
  ],
  // `toJson` writes JSON text; `fromJson` gives its default for text that is not JSON (V30 §13, JSON and Base64).
  [
    "json",
    "say toJson([h, 1], files: false), instant",
    saying(2, 1, "[2,1]"),
    // (V30 §12: the `1` makes it a list of whole numbers, which a value from outside has to fit; a `null` goes in)
    ["a", 1, [fault("TSR058", "store", "[«h», 1]")]],
    saying(null, 1, "[null,1]"),
  ],
  [
    "json",
    "say toJson([h], files: false), instant",
    saying("a", 1, '["a"]'),
    saying(null, 1, "[null]"),
  ],
  [
    "json",
    "say toJson(fromJson(h, files: false, default: 0), files: false), instant",
    saying("bad", 1, "0"),
    saying("3", 1, "3"),
  ],
  [
    "json",
    "let n: integer = fromJson(h, files: false, default: 0)\nsay n + 1, instant",
    saying("3", 1, "4"),
    saying("bad", 1, "1"),
  ],
  // SHA-256 as 64 lowercase hexadecimal characters, of text only (V30 §13, Hashes). A say's line shows its visible text
  // (`docs/runtime/INTERACTIONS.md`), and `escapeMarkup`'s flattens to its input (`message-markup.md`, its contract).
  [
    "text",
    "say hashText(h), instant\nsay escapeMarkup(h), instant",
    saying(
      "<b>x</b>",
      1,
      "e31e3a8eedaa655937bfed7e66be6af1ec5b31b3850ac669dedda6c3de453c79",
      "<b>x</b>",
    ),
    [5, 1, [failed("TSV043", "hashText(h)")]],
  ],
  // RECORDED: the draws of seed 7. V30 §4 gives one deterministic session RNG and `docs/runtime/DEBUGGING.md` its
  // algorithm, but no document says how a draw becomes `random()`, `randomInteger`, `chance` or `randomNormal`'s value.
  // `toInteger(0.5)` is 0 (V30 §13), `1..=0` holds no number (V30 §6, TSR041); a percentage, 0 to 100 (V30 §4, TSR039).
  [
    "random",
    "let a = random()\nlet b = randomInteger(1..=toInteger(h, default: 4))\nsay a + b, instant",
    saying(6, 1, "1.0004406513180584"),
    saying("x", 1, "1.0004406513180584"),
    [0.5, 1, [failed("TSR041", "randomInteger(1..=toInteger(h, default: 4))")]],
  ],
  [
    "random",
    "say chance(h), instant\nsay randomNormal(0, h), instant",
    saying(0.5, 1, "true", "0.19824035594281986"),
    saying(2, 1, "true", "0.7929614237712794"),
    [-1, 1, [failed("TSR039", "chance(h)")]],
  ],
  // `round` half away from zero (V30 §13); every argument is a number, and `sqrt` of a negative number has no result
  // (V30 §13, Numeric functions); an angle shows in degrees (Exponentials, logarithms, and angles).
  [
    "numeric",
    "say round(h) + abs(g), instant\nsay pow(h, 2), instant",
    saying(2.5, -3, "6", "6.25"),
    [-2, "y", [failed("TSV043", "abs(g)")]],
    ["x", 1, [failed("TSV043", "round(h)")]],
  ],
  [
    "numeric",
    "say clamp(h, 0, 10), instant\nsay atan2(h, g), instant\nsay sqrt(h), instant",
    saying(4, 1, "4", "75.96375653207352°", "2"),
    [-4, 0, [...says("0", "-90°"), failed("TSR036", "sqrt(h)")]],
    [20, "x", [...says("10"), failed("TSV043", "atan2(h, g)")]],
  ],
  // Statistics over a list, which fail on values of other or mixed kinds (V30 §16, Statistics); a list written beside a
  // known number holds numbers, so a value from outside that is none stops at its cell before the call, but a `null`,
  // which goes in and stops at the call (V30 §12).
  [
    "lists",
    "say sum([1, h]), instant\nsay average([h, 2]), instant\nsay min([h, 3]), instant",
    saying(4, 1, "5", "3", "3"),
    ["x", 1, [fault("TSR058", "store", "sum([1, «h»])")]],
    [null, 1, [failed("TSV043", "sum([1, h])")]],
  ],
  [
    "lists",
    "say sum(h), instant",
    [{ kind: "list", items: [1, "x"] }, 1, [failed("TSV043", "sum(h)")]],
    [{ kind: "list", items: [null] }, 1, [failed("TSV043", "sum(h)")]],
  ],
  [
    "lists",
    "say percentile([1, 2, h], 50), instant\nsay median([h]), instant",
    saying(9, 1, "2", "9"),
    ["x", 1, [fault("TSR058", "store", "[1, 2, «h»]")]],
  ],
  [
    "lists",
    'say sum([{a: 1}, {a: h}], by: "a"), instant',
    saying(2, 1, "3"),
    ["x", 1, [fault("TSR058", "store", "{a: h}")]],
  ],
  // The engine reads no clock (V30 §35, Current values; TSR064).
  [
    "clock",
    "say getDate(), instant\nsay getTime(), instant\nsay getDateTime(), instant",
    [1, 1, [failed("TSR064", "getDate()")]],
  ],
  // A host function gets its positional and named arguments; a missing one fails at its name, a throwing one and one
  // whose value a script cannot hold at the call (`docs/runtime/ERRORS.md`, TSR011 to TSR013).
  [
    "host",
    "say hostThing(h), instant\nsay hostThing(a: h, b: [g]), instant",
    saying(
      1,
      1,
      '{"positional":[1],"named":{}}',
      '{"positional":[],"named":{"a":1,"b":{"kind":"list","items":[1]}}}',
    ),
    // Text reaches the host intact, positional and named.
    saying(
      "x",
      1,
      '{"positional":["x"],"named":{}}',
      '{"positional":[],"named":{"a":"x","b":{"kind":"list","items":[1]}}}',
    ),
    [1, 1, [fault("TSR011", "read", "say «hostThing»(h)")], "missing"],
    [1, 1, [failed("TSR012", "hostThing(h)")], "failing"],
    [1, 1, [failed("TSR013", "hostThing(h)")], "unholdable"],
    ["x", 1, [fault("TSR011", "read", "say «hostThing»(h)")], "missing"],
    ["x", 1, [failed("TSR012", "hostThing(h)")], "failing"],
    ["x", 1, [failed("TSR013", "hostThing(h)")], "unholdable"],
  ],
  // Arguments reach the host as they were read, before a later argument runs (V30 §5).
  [
    "copies",
    "let v = [h]\nsay hostThing(v, hostOther()), instant\nsay hostThing(a: v, b: hostOther(), c: v), instant",
    saying(
      1,
      1,
      '{"positional":[{"kind":"list","items":[1]},1],"named":{}}',
      '{"positional":[],"named":{"a":{"kind":"list","items":[1]},"b":1,"c":{"kind":"list","items":[1]}}}',
    ),
  ],
  [
    "copies",
    "say hostThing(1, hostOther()), instant\nsay max([h, hostOther()]), instant",
    saying(1, 1, '{"positional":[1,1],"named":{}}', "1"),
  ],
  // Arguments run left to right, then the call; a failing one stops it (V30 §5).
  [
    "order",
    "say pow(toInteger(h), toInteger(g)), instant",
    ["x", "y", [unconverted("toInteger(h)")]],
    ["2", "y", [unconverted("toInteger(g)")]],
    saying("2", "3", "8"),
  ],
  [
    "order",
    "say toInteger(toNumber(h) + toNumber(g)), instant",
    ["x", "y", [unconverted("toNumber(h)")]],
    saying("1.5", "2", "3"),
  ],
  [
    "in constructs",
    "let n = 0\nwhile n < 3 {\n  n = n + toInteger(h, default: 1)\n}\nif toBoolean(g) {\n  say round(n / 2), instant\n}",
    saying("x", "true", "2"),
    ["2", "no", [unconverted("toBoolean(g)")]],
  ],
];

/**
 * The plays of `compiledPlan` with each case that do not give their lines, after its names and native bindings; each
 * case compared is added to `compared`.
 */
async function wrongOf(
  compiledPlan: InstructionPlan,
  source: string,
  cases: readonly Case[],
  compared: Compared<Case>,
): Promise<string[]> {
  const wrong = checkNamesAgainstPlan(compiledPlan).map((each) => `${source}: names ${each}`);
  if (moduleBindings(generateJavaScript(compiledPlan).module).most > NATIVE_BINDINGS)
    wrong.push(`${source}: native bindings`);
  const build = await loadPlay(compiledPlan, generateJavaScript(compiledPlan));
  for (const row of cases) {
    const [h, g, lines, kind = "given"] = row;
    const trace = playTrace({
      build,
      fresh: { seed: 7, globals: { h, g } },
      operations: [{ kind: "run" }],
      host: () => functions(kind),
    });
    const message = wrongLines(trace, { "main.tease": source }, lines);
    if (message !== null) wrong.push(`${source} (${kind}, ${JSON.stringify([h, g])}): ${message}`);
    compared.add(row);
  }
  return wrong;
}

test("each program of the calls family gives what V30 gives it on generated code, and its names are the plan's", async (t) => {
  const counts: Record<string, number> = {};
  const wrong: string[] = [];
  const compared = new Compared(declaredCases<Case>(FAMILY, 2));
  for (const [group, body, ...cases] of FAMILY) {
    const source = `${body}\nexit`;
    const result = compileProject([{ path: "main.tease", source }], HOST);
    const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    if (result.plan === null || errors.length > 0) {
      wrong.push(`${source}: ${errors.map((error) => error.code).join(", ")}`);
      continue;
    }
    wrong.push(...(await wrongOf(result.plan, source, cases, compared)));
    counts[group] = (counts[group] ?? 0) + cases.length;
  }
  t.diagnostic(`plays by group: ${JSON.stringify(counts)}`);
  assert.deepEqual(wrong, []);
  // Each play of the family as declared was compared, once.
  assert.equal(compared.wrong(), null);
});

/**
 * `fromJson` calls the type core reads as a type (`expected`), with their plays: JSON of the written type, and of the
 * wrong shape, where the default stands in with a developer
 * warning (V30 §13, JSON and Base64; TSW020). JSON `null` fits `string?`.
 */
const EXPECTED: readonly (readonly [source: string, ...cases: Case[]])[] = [
  [
    "let n: integer = fromJson(h, files: false, default: 5)\nsay n, instant\nexit",
    saying("7", 1, "7"),
    [
      '"x"',
      1,
      [warning("TSW020", "fromJson(h, files: false, default: 5)"), ...says("5"), closing()],
    ],
    [
      "[1, 2]",
      1,
      [warning("TSW020", "fromJson(h, files: false, default: 5)"), ...says("5"), closing()],
    ],
    [
      '["a"]',
      1,
      [warning("TSW020", "fromJson(h, files: false, default: 5)"), ...says("5"), closing()],
    ],
    [
      "null",
      1,
      [warning("TSW020", "fromJson(h, files: false, default: 5)"), ...says("5"), closing()],
    ],
  ],
  [
    "let s: string? = fromJson(h, files: false, default: null)\nsay s, instant\nexit",
    [
      "7",
      1,
      [warning("TSW020", "fromJson(h, files: false, default: null)"), ...says("null"), closing()],
    ],
    saying('"x"', 1, "x"),
    [
      "[1, 2]",
      1,
      [warning("TSW020", "fromJson(h, files: false, default: null)"), ...says("null"), closing()],
    ],
    [
      '["a"]',
      1,
      [warning("TSW020", "fromJson(h, files: false, default: null)"), ...says("null"), closing()],
    ],
    saying("null", 1, "null"),
  ],
];

test("fromJson's expected type, from source through the type core, gives what V30 gives it", async () => {
  const wrong: string[] = [];
  const compared = new Compared(declaredCases<Case>(EXPECTED, 1));
  for (const [source, ...cases] of EXPECTED) {
    const result = compileProject([{ path: "main.tease", source }], HOST);
    assert.ok(result.plan !== null, source);
    assert.ok(writeJson(result.plan).includes('"expected"'), source);
    wrong.push(...(await wrongOf(result.plan, source, cases, compared)));
  }
  assert.deepEqual(wrong, []);
  assert.equal(compared.wrong(), null);
});

test("a say stages the whole state where its text calls a host function, as today's sayStagesSelectively says", () => {
  const selective = (source: string): unknown[] => {
    const { module } = generateJavaScript(plan(`${source}\nexit`));
    const pool = /^const K = JSON\.parse\((".*")\);$/mu.exec(module);
    assert.ok(pool !== null);
    // EVIDENCE: `programModule` writes the pool as one JSON string of an array, which `JSON.parse` reads twice.
    const constants = JSON.parse(JSON.parse(pool[1]!) as string) as unknown[];
    return constants.flatMap((constant) =>
      typeof constant === "object" && constant !== null && "selective" in constant
        ? [constant.selective]
        : [],
    );
  };
  assert.deepEqual(selective("say hostThing(h), instant"), [false]);
  assert.deepEqual(selective("say toInteger(h, default: 0), instant"), [true]);
  assert.deepEqual(selective('say "a", instant'), [true]);
});

test("a call's arguments go through rt.copy exactly where a later one may change a value, and are passed as they are elsewhere", () => {
  const lines = (source: string): string[] =>
    generateJavaScript(plan(`${source}\nexit`))
      .module.split("\n")
      .map((line) => line.trim());
  const copied = lines("let v = [h]\nsay hostThing(v, hostOther()), instant");
  // `v`, before the host call, is copied; the host call's own value, last, is not.
  assert.equal(copied.filter((line) => /\.push\(rt\.copy\(/u.test(line)).length, 1);
  // A literal before it is not, nor anything before a call that changes nothing.
  assert.equal(
    lines("say hostThing(1, hostOther()), instant").filter((line) =>
      /\.push\(rt\.copy\(/u.test(line),
    ).length,
    0,
  );
  assert.equal(
    lines("let v = [h]\nsay hostThing(v, toInteger(g)), instant").filter((line) =>
      /\.push\(rt\.copy\(/u.test(line),
    ).length,
    0,
  );
  // Both earlier arguments, not only the one right before.
  assert.equal(
    lines("let v = [h]\nsay hostThing(v, v, hostOther()), instant").filter((line) =>
      /\.push\(rt\.copy\(/u.test(line),
    ).length,
    2,
  );
});

test("a call fails at its place and a default is checked at its own", () => {
  const checked = plan("say toInteger(h, default: g), instant\nexit");
  const program = generateJavaScript(checked);
  const places = program.table.places;
  const lines = program.module.split("\n").map((line) => line.trim());
  const say = checked.instructions.findIndex((each) => each.kind === "say");
  const instruction = checked.instructions[say];
  assert.ok(instruction?.kind === "say" && instruction.value.kind === "call");
  const call = instruction.value;
  const placeOf = (pattern: RegExp): number => {
    const line = lines.find((each) => pattern.test(each));
    assert.ok(line !== undefined, String(pattern));
    return Number(/rt\.\w+\((?:K\[\d+\]|null), (\d+)[,)]/u.exec(line)![1]);
  };
  assert.equal(writeJson(places[placeOf(/= rt\.builtin\(/u)]!.span), writeJson(call.span));
  assert.equal(
    writeJson(places[placeOf(/= rt\.acceptDefault\(/u)]!.span),
    writeJson(call.arguments[1]!.value.span),
  );
  // A missing host function's `TSR011` falls at its callee's span: the "host" group's `missing` play states it.
});
