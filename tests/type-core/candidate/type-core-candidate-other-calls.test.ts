// The built-in calls of `OTHER_BUILTINS`, the numeric functions beside them and a function the host declares, on the
// type checker's route (#5697): each in its V30 shape, its arguments judged by their rows; a built-in's result is the
// type its contract fixes, a host function's outside data checked where it is used. Each answer is stated before it
// runs, by V30 §4, §13, §16, §35 and the owner's order of 2026-12-05 (a type not settled warns and is checked as it runs).

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { ProjectDiagnostic } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { restoreGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import {
  BUILTIN_OPERANDS,
  OTHER_BUILTINS,
  SLICE_BUILTINS,
} from "../../../src/type-inference/core/slice-builtins.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { jsonText } from "../../helpers/type-core-oracles-publication.js";
import { emittedBuild, firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { narrowingPass } from "../../helpers/type-core/type-core-narrowing.js";
import { planCheckList } from "../../helpers/plan-checks.js";

const GLOBALS = ["hostValue"];
// (`escapeMarkup`, the prelude's, registered by the host too)
const HOSTS = ["hostThing", "escapeMarkup"];
const HOST_FUNCTIONS = {
  hostThing: (call: { readonly positional: readonly SerializableRuntimeValue[] }) =>
    call.positional[0] ?? null,
};
const END = 'say "end", instant';

type At = readonly [code: string, at: string];

/**
 * A row's answer: a plan, with every warning (`warnings`), and its run with a host value (`host`) to its end, its said
 * texts (`says`); or errors; or a refusal at a text.
 */
type Expected =
  | {
      readonly warnings: readonly At[];
      readonly host?: SerializableRuntimeValue;
      readonly says?: readonly string[];
    }
  | { readonly errors: readonly At[] }
  | { readonly refused: string; readonly at: string };

const ARGUMENT = "an argument that its built-in checks";

const ROWS: readonly (readonly [name: string, source: string, expected: Expected])[] = [
  [
    "a text's hash, as text",
    `let h = hashText("a")\nsay "\${h.length}", instant\n${END}`,
    { warnings: [], says: ["64", "end"] },
  ],
  [
    "an encrypt call with its openers",
    'let l = encryptText("x", password: "p", publicKey: false, timeLock: false)\nsay l.uppercase()',
    { warnings: [] },
  ],
  [
    "an encrypt call with one opener",
    'let l = encryptText("x", password: "p")',
    { errors: [["TSV020", 'encryptText("x", password: "p")']] },
  ],
  [
    "a file's encrypt call and Base64, from outside data",
    "let l = encryptFile(hostValue, password: true, publicKey: false, timeLock: false)\nlet b = fileToBase64(hostValue)",
    {
      warnings: [
        ["TSV078", "encryptFile(«hostValue»"],
        ["TSV078", "fileToBase64(«hostValue»"],
      ],
    },
  ],
  ["escapeMarkup's text", 'let t = escapeMarkup("<b>").uppercase()', { warnings: [] }],
  [
    "escapeMarkup of two texts",
    'let t = escapeMarkup("a", "b")',
    { errors: [["TSV020", 'escapeMarkup("a", "b")']] },
  ],
  [
    "the numeric functions beside the slice's",
    "let s = sign(-2) + toDeg(atan2(1, 1)) + exp(1) + log10(10)",
    { warnings: [] },
  ],
  [
    "a draw of the beta and PERT distributions",
    "let r = randomBeta(2, 3) + randomPert(1, 2, 3)",
    { warnings: [] },
  ],
  // a host function's result: outside data, a warning at its use and the runtime's check there
  [
    "a host function's result stored in a whole number and as a method's receiver",
    `let n: integer = hostThing(hostValue)\nsay "\${n}", instant\nsay hostThing("a").uppercase(), instant\n${END}`,
    {
      warnings: [
        ["TSV041", "hostThing(hostValue)"],
        ["TSV043", 'hostThing("a").uppercase()'],
      ],
      host: 2,
      says: ["2", "A", "end"],
    },
  ],
  [
    "a computed outside value as a hash's text",
    'let h = hashText(hostValue otherwise "a")',
    { warnings: [["TSV078", 'hostValue otherwise "a"']] },
  ],
  // an argument the default rule does not admit stays held (#5691), named; one V30 calls wrong is refused there
  ["a number as a hash's text", "let h = hashText(5)", { refused: ARGUMENT, at: "5" }],
  // (a percentage that is text, which V30 §16 calls a compile error, and a known one outside 0 through 100, V30's error)
  ["text as a percentage", 'let p = percentile([1, 2], "50")', { refused: ARGUMENT, at: '"50"' }],
  [
    "a known percentage outside its range",
    "let p = percentile([1, 2], 150)",
    { errors: [["TSV043", "150"]] },
  ],
  [
    "a hash of two texts",
    'let h = hashText("a", "b")',
    { errors: [["TSV020", 'hashText("a", "b")']] },
  ],
  [
    "a hash with a name it does not take",
    'let h = hashText("a", x: 1)',
    { refused: "this call expression", at: 'hashText("a", x: 1)' },
  ],
  ["an undeclared function", "let v = notDeclared(0)", { errors: [["TSV018", "notDeclared"]] }],
  // a weighted dict's key is text (V30 §4, §40): a later store of outside data checks it, and a written integer place
  // takes none
  [
    "a weighted dict's key, then a store of outside data",
    `let e = randomWeighted(dict{ "a": 1 })\ne = hostValue\nsay e, instant\n${END}`,
    { warnings: [["TSV041", "hostValue"]], host: "x", says: ["x", "end"] },
  ],
  [
    "a weighted dict's key in a whole number",
    'let e: integer = randomWeighted(dict{ "a": 3 })',
    { errors: [["TSV041", 'randomWeighted(dict{ "a": 3 })']] },
  ],
  // a line (V30 §16): its amounts of y's kind, its start of x's, no other property; `predict` of the slope's kind
  [
    "a line of durations' slope in a number",
    "let t = linearRegression([1 s, 2 s])\nlet s: number = t.slope",
    { errors: [["TSV041", "t.slope"]] },
  ],
  [
    "a line's start and prediction by dates, and a prediction of a line of durations",
    `let sessions = [{day: toDate("2026-10-01"), count: 3}, {day: toDate("2026-10-02"), count: 5}]\nlet trend = linearRegression(sessions, x: "day", y: "count")\nlet d: date = trend.start\nsay "\${predict(trend, toDate("2026-10-03"))}", instant\nlet v: duration = predict(linearRegression([1 s, 3 s]), 2)\nsay "\${v}", instant\n${END}`,
    { warnings: [], says: ["7", "5 seconds", "end"] },
  ],
  [
    "a property a line lacks",
    "let t = linearRegression([1, 2])\nsay t.foo",
    { errors: [["TSV043", "t.foo"]] },
  ],
];

const sites = (source: string, list: readonly At[]): string[] =>
  list.map(([code, text]) => `${code}@${spanIn(source, text).start}:${spanIn(source, text).end}`);
const coded = (diagnostics: readonly ProjectDiagnostic[]): string[] =>
  diagnostics.map((d) => `${d.code}@${d.span.start.offset}:${d.span.end.offset}`);

/** A plan's run with a host value to its first stop: its said texts, and its status. */
function ran(plan: InstructionPlan, host: SerializableRuntimeValue | undefined): string {
  const { status, events } = firstStop(
    plan,
    host === undefined ? {} : { globals: { hostValue: host } },
    undefined,
    HOST_FUNCTIONS,
  );
  const says = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  return JSON.stringify({ says, end: status });
}

/**
 * What the route gives `source`, alike in the four modes, as the JSON text `wanted` gives; its plan played once where
 * the row gives what it says.
 */
function routed(source: string, expected: Expected): string {
  const files = [{ path: "main.tease", source: `${source}\nexit\n` }];
  const each = HELD_MODES.map((mode) =>
    mode.run(() => {
      try {
        const { plan, diagnostics } = compileProjectWithBackend(
          files,
          { globals: GLOBALS, builtins: HOSTS },
          CORE_BACKEND,
        );
        return { plan, diagnostics, text: jsonText({ plan, diagnostics }) ?? "" };
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        return { refused: error, text: `${error.what} ${error.site.start}:${error.site.end}` };
      }
    }),
  );
  if (each.some((one) => one.text !== each[0]!.text)) return "the four modes publish apart";
  const first = each[0]!;
  if ("refused" in first)
    return JSON.stringify({
      refused: first.refused.what,
      at: `${first.refused.site.start}:${first.refused.site.end}`,
    });
  if (first.plan === null)
    return JSON.stringify({
      errors: coded(first.diagnostics.filter((d) => d.severity === "error")),
    });
  if (!("warnings" in expected)) return JSON.stringify({ plan: coded(first.diagnostics) });
  return JSON.stringify({
    warnings: coded(first.diagnostics.filter((d) => d.severity !== "error")),
    ...(expected.says === undefined ? {} : { run: ran(first.plan, expected.host) }),
  });
}

function wanted(source: string, expected: Expected): string {
  if ("refused" in expected) {
    const { start, end } = spanIn(source, expected.at);
    return JSON.stringify({ refused: expected.refused, at: `${start}:${end}` });
  }
  if ("errors" in expected) return JSON.stringify({ errors: sites(source, expected.errors) });
  return JSON.stringify({
    warnings: sites(source, expected.warnings),
    ...(expected.says === undefined
      ? {}
      : { run: JSON.stringify({ says: expected.says, end: "halted" }) }),
  });
}

test("the other built-in calls and a host function's call plan as V30 says, their arguments judged, alike in the four modes", () => {
  const failing: string[] = [];
  for (const [name, source, expected] of ROWS) {
    const got = routed(source, expected);
    const want = wanted(source, expected);
    if (got !== want) failing.push(`${name}: ${got}, not ${want}`);
  }
  assert.deepEqual(failing, []);
});

test("a toRegex default that is neither a regex nor null gets no plan (V30 §8)", () => {
  for (const call of ['toRegex("a", default: "b")', "toRegex(hostValue, default: 1)"])
    assert.notEqual(refusal(call), null, call);
});

/**
 * Each built-in giving text, in a list's first add: the list holds text, one item (V30 §16), with no warning. Each one
 * that waits for the host plans; a file's hash is also played, saved at its wait and restored.
 */
const FIRST_ADDS: readonly (readonly [call: string, waits: boolean])[] = [
  ['hashText("item")', false],
  ['escapeMarkup("<b>")', false],
  ['hashFile("stored")', true],
  ['fileToBase64("stored")', true],
  ['encryptText("item", password: "p", publicKey: false, timeLock: false)', true],
  ['encryptFile("stored", password: "p", publicKey: false, timeLock: false)', true],
];
const added = (call: string): string =>
  `let xs = []\nxs.add(${call})\nsay "\${xs.length}", instant\n${END}`;

test("a built-in's text in a list's first add plans, as the same text stored first does, and says the list's length", () => {
  const failing: string[] = [];
  const rows: (readonly [source: string, expected: Expected])[] = [
    ...FIRST_ADDS.map(
      ([call, waits]) =>
        [added(call), { warnings: [], ...(waits ? {} : { says: ["1", "end"] }) }] as const,
    ),
    [`let h = hashText("item")\n${added("h")}`, { warnings: [], says: ["1", "end"] }],
  ];
  for (const [source, expected] of rows) {
    const got = routed(source, expected);
    const want = wanted(source, expected);
    if (got !== want) failing.push(`${source.split("\n")[1]}: ${got}, not ${want}`);
  }
  assert.deepEqual(failing, []);

  // a file's hash, saved at its wait and restored, then answered: the add runs on the restored session
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source: `${added('hashFile("stored")')}\nexit\n` }],
    { globals: GLOBALS },
    CORE_BACKEND,
  );
  assert.ok(plan !== null);
  const build = emittedBuild(plan);
  const waiting = firstStop(plan, { storedFiles: ["stored"] });
  assert.equal(waiting.status, "waiting");
  const action = waiting.events.find((event) => event.kind === "actionRequested")?.action;
  assert.ok(action !== undefined);
  const restored = restoreGeneratedSession(build, waiting.session.exportSave());
  const answer = { kind: "hashed", hashes: ["0".repeat(64)] };
  const completion = restored.completeAction({
    actionId: action.actionId,
    actionKind: action.kind,
    payload: answer,
  });
  assert.equal(completion.outcome.kind, "completed");
  assert.deepEqual(saidTexts(restored.run().events), ["1", "end"]);
  assert.equal(restored.view().status, "halted");
});

/** Each built-in of `SLICE_BUILTINS` and `OTHER_BUILTINS`, which `sampleCall` calls, and the type V30 gives its result. */
const RESULTS: Readonly<Record<string, string>> = {
  round: "integer",
  floor: "integer",
  ceil: "integer",
  sign: "integer",
  abs: "number",
  mod: "number",
  clamp: "number",
  sqrt: "number",
  pow: "number",
  ln: "number",
  exp: "number",
  log10: "number",
  sin: "number",
  cos: "number",
  tan: "number",
  asin: "angle",
  acos: "angle",
  atan: "angle",
  atan2: "angle",
  toDeg: "number",
  toRad: "number",
  random: "number",
  chance: "boolean",
  randomNormal: "number",
  randomBeta: "number",
  randomPert: "number",
  randomInteger: "integer",
  getDate: "date",
  getTime: "time",
  getDateTime: "datetime",
  getAbsoluteDateTime: "absoluteDateTime",
  toString: "string",
  toBase64: "string",
  fromBase64: "string",
  script: "script",
  hashText: "string",
  hashFile: "string",
  fileToBase64: "string",
  escapeMarkup: "string",
  encryptText: "string",
  encryptFile: "string",
};

/**
 * Calls of the dispatch's other branches (`sliceCall`) and a shape of another result, each with the types V30 gives
 * its result (V30 §13, V30 §33): a call with a default gives its default's beside the converted value's, unknown beside
 * `null` for `fromJson`; a photo's is text or `null`.
 */
const OTHER_RESULTS: readonly (readonly [call: string, types: readonly string[]])[] = [
  ["round(0.5, decimals: 1)", ["number"]],
  ['toNumber("1")', ["number"]],
  ['toInteger("1", default: 0)', ["integer"]],
  ['toBoolean("true")', ["boolean"]],
  ['toDate("2020-01-01")', ["date"]],
  ['toTime("10:00")', ["time"]],
  ['toDateTime(toDate("2020-01-01"), toTime("10:00"))', ["datetime"]],
  ['toDateTime("2020-01-01T10:00")', ["datetime"]],
  ['toAbsoluteDateTime("2020-01-01T10:00Z")', ["absoluteDateTime"]],
  ["min(1, 2)", ["integer"]],
  ["max(1, 2)", ["integer"]],
  ["sum([1, 2])", ["integer"]],
  ["average([1, 2])", ["number"]],
  ["median([1, 2])", ["number"]],
  ["percentile([1, 2], 50)", ["number"]],
  ["stddev([1, 2])", ["number"]],
  ['randomWeighted(dict{ "a": 1 })', ["string"]],
  ['randomWeighted([{w: 1}], weight: "w")', ["object"]],
  ["linearRegression([1, 3])", ["object"]],
  ["predict(linearRegression([1 s, 3 s]), 2)", ["duration"]],
  ["toJson(2)", ["string"]],
  ["toJson(2, files: false)", ["string"]],
  ['fromJson("1", default: 0)', ["integer"]],
  ['fromJson("1", default: null)', ["null", "unknown"]],
  ['fileFromBase64("YQ==", default: "a")', ["string"]],
  ['fileFromBase64("YQ==", default: null)', ["null", "string"]],
  ['decryptText("x", default: "a", password: "p")', ["string"]],
  ['decryptText("x", default: null, password: "p")', ["null", "string"]],
  ['decryptFile("x", default: "a", password: "p")', ["string"]],
  ['decryptFile("x", default: "a", key: "k")', ["string"]],
  ['encryptFile("a", password: "p", publicKey: false, timeLock: false)', ["string"]],
  ["takePhoto()", ["null", "string"]],
  ['askImage("m")', ["string"]],
];

const SAMPLES: Readonly<Record<string, string>> = {
  integer: "2",
  number: "0.5",
  angle: "30 deg",
  string: '"a"',
  range: "1..3",
};

/**
 * A call of `name` in its shape, each argument a value of a kind its row takes, and each required name given text; a
 * script reference names the project's own file.
 */
function sampleCall(name: string): string {
  if (name === "script") return 'script("main.tease")';
  const shape = SLICE_BUILTINS.get(name) ?? OTHER_BUILTINS.get(name)!.shape;
  const sample = (parameter: string): string => {
    const takes = BUILTIN_OPERANDS[`${name}.${parameter}`]?.takes ?? ["integer"];
    return SAMPLES[takes.includes("number") ? "number" : takes[0]!]!;
  };
  return `${name}(${[
    ...shape.parameters.map(sample),
    ...shape.required.map((parameter) => `${parameter}: "a"`),
  ].join(", ")})`;
}

const callee = (call: string): string => call.slice(0, call.indexOf("("));

/** The refusal of `let r = <call>` on the route, or its errors where it gives no plan; `null` for a plan. */
function refusal(call: string): string | null {
  try {
    const { plan, diagnostics } = compileProjectWithBackend(
      [{ path: "main.tease", source: `let r = ${call}\nexit\n` }],
      { globals: GLOBALS },
      CORE_BACKEND,
    );
    return plan === null ? `no plan, ${coded(diagnostics).join(" ")}` : null;
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    return error.what;
  }
}

test("every built-in call the screen takes gives its contract's type in both result views", () => {
  assert.deepEqual(
    [...SLICE_BUILTINS.keys(), ...OTHER_BUILTINS.keys()].sort(),
    Object.keys(RESULTS).sort(),
  );
  const admitted: readonly (readonly [call: string, types: readonly string[]])[] = [
    ...Object.entries(RESULTS).map(([name, type]) => [sampleCall(name), [type]] as const),
    ...OTHER_RESULTS,
  ];
  const failing: string[] = [];
  for (const [call, types] of admitted) {
    const refused = refusal(call);
    if (refused !== null) {
      failing.push(`${call}: ${refused}`);
      continue;
    }
    const source = `let r = ${call}\nexit\n`;
    const made = coreRequest([{ path: "main.tease", source }]);
    assert.ok(made !== null, source);
    const pass = narrowingPass(made);
    const operation = [...pass.program.opOf.values()].find(
      (c) => c.kind === "operation" && c.contract.name === callee(call),
    );
    assert.ok(operation?.kind === "operation", source);
    const node = pass.program.exprAt(operation.site);
    const views = {
      values: pass.solver.run(pass.values.valueItems(operation.result, node, [])),
      contract: pass.solver.run(pass.contract.contractOfValueAt(operation.result, [])),
    };
    for (const [view, items] of Object.entries(views)) {
      const tags = items.map((item) => item.tag).sort();
      if (tags.join() !== types.join()) failing.push(`${call}: ${view} ${tags.join()}`);
    }
  }
  assert.deepEqual(failing, []);
});

/**
 * A whole store of outside data into a line, or into a copy of a chosen element: its check names each property the
 * result has (V30 §4, §16; ADR 0021 rules 1.1, 1.7), alike in the four modes.
 */
const WHOLE_STORES: readonly (readonly [source: string, check: string])[] = [
  [
    "let line = linearRegression([1, 3])\nline = hostValue",
    "typeCheck {intercept: number, r2: number, slope: number, start: integer}",
  ],
  [
    'let task = randomWeighted([{label: "oak", w: 1}], weight: "w")\nlet copy = task\ncopy = hostValue',
    "typeCheck {label: string, w: integer}",
  ],
];

test("a whole store of outside data into a line or a chosen element checks each of its properties", () => {
  for (const [source, check] of WHOLE_STORES)
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() =>
        compileProjectWithBackend(
          [{ path: "main.tease", source: `${source}\nexit\n` }],
          { globals: GLOBALS },
          CORE_BACKEND,
        ),
      );
      assert.deepEqual(
        plan === null ? null : planCheckList(plan).map(({ field, type }) => `${field} ${type}`),
        [check],
        source,
      );
    }
});
