// Durations, unit expressions and angles on the candidate route (#2657, step 2d of #2488).

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import baseTest from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import {
  withTestAllowance,
  withTestDemandAllowance,
} from "../../../src/type-inference/core/budget.js";
import { operandRules } from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { checkedByLine, compiledByLine, MODES } from "../../helpers/type-core-oracles.js";
import {
  checkKey,
  type DifferentialRecord,
  type Entry,
  errorsOf,
  outcome,
  records,
  script,
} from "../../helpers/type-core/row-guard-records.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The host values a source runs with beside the domain. */
const HOSTS = [
  { kind: "duration", milliseconds: 2000 },
  { kind: "calendarDuration", months: 1, days: 0, milliseconds: 0 },
  { kind: "angle", degrees: 90 },
  1e308,
];

/** An entry's diagnostics, each with its site and words. */
const words = (entry: Entry): string[] =>
  (entry.diagnostics ?? []).map(
    (found) => `${found.severity} ${found.code} ${found.offset}:${found.end} ${found.message}`,
  );

/** A source and the refusal the route makes where it gives no plan (`null`: errors, alike in every mode). */
interface Case {
  readonly source: string;
  readonly refusal: string | null;
}

const UNIT = "this unit expression";
const ANGLE = "this angle expression";

const UNITS: readonly (readonly [string, string])[] = [
  ["s", UNIT],
  ["calendar days", UNIT],
  ["calendar months", UNIT],
  ["deg", ANGLE],
  ["rad", ANGLE],
];

/** The amounts before a unit, as (prelude, amount). */
const AMOUNTS: readonly (readonly [string, string])[] = [
  ["", "(2)"],
  ["", "(1.5)"],
  ["", "(1e300)"],
  ["", "hostValue"],
  ["let n = 2\n", "n"],
  ["let n = 1.5\n", "n"],
  ["let n = 1e300\n", "n"],
  ["let n = 2\nn = 1.5\n", "n"],
  ['let n = "a"\n', "n"],
  ["let n = true\n", "n"],
  ["let n = null\n", "n"],
  ["let n = 2 s\n", "n"],
  ["let n = [1]\n", "n"],
  ["let n: integer = hostValue\n", "n"],
  ["let n: number = hostValue\n", "n"],
  ["let n: string = hostValue\n", "n"],
  ["let n: integer? = hostValue\n", "n"],
  ["let n: duration = hostValue\n", "n"],
  ["let n = hostValue\n", "n"],
  ["let x: integer? = hostValue\n", "(x otherwise 1)"],
  ["let xs = [2]\n", "xs[0]"],
  ['let xs = ["a"]\n', "xs[0]"],
  ["let o = {v: 2}\n", "o.v"],
  ["", "[2].get(0, default: 1)"],
  ["", "[1][4]"],
  ["let m: integer = hostValue\n", "[m][0]"],
  ["let m: string = hostValue\n", "[m][0]"],
  ['let v = fromJson(hostValue, default: "a")\n', "v"],
  ['let o = {v: hostValue}\no.v = "a"\n', "o.v"],
];

const AMOUNT_CASES: readonly Case[] = AMOUNTS.flatMap(([prelude, amount]) =>
  UNITS.map(([unit, refusal]) => ({
    source: `${prelude}let d = ${amount} ${unit}\nsay "AFTER"`,
    refusal,
  })),
);

const LITERAL_CASES: readonly Case[] = [
  ...["ms", "s", "min", "h", "d", "w", "seconds", "minutes"].flatMap((unit) =>
    ["2", "1.5", "0"].map((amount) => `${amount} ${unit}`),
  ),
  ...["days", "weeks", "months", "years"].flatMap((unit) =>
    ["1", "0.5", "1.5", "0.1", "1e300", "9007199254740993"].map(
      (amount) => `${amount} calendar ${unit}`,
    ),
  ),
  "1e308 w",
  "90 deg",
  "1.5 rad",
  "1e308 rad",
].map((literal) => ({
  source: `let d = ${literal}\nsay "AFTER"`,
  refusal: literal.endsWith("deg") || literal.endsWith("rad") ? ANGLE : null,
}));

const NARROWED: readonly string[] = [
  "let n: integer? = hostValue\nif n != null {\n  let d = n s\n  wait d\n}",
  "let n: integer? = hostValue\nif null != n {\n  let d = n s\n  wait d\n}",
  "let n: integer? = hostValue\nif n == null {\n  exit\n}\nlet d = n s",
  'let n: integer? = hostValue\nif n == null {\n  say "none"\n} else {\n  let d = n s\n}',
];

const PLACE_CASES: readonly Case[] = [
  "wait 2 s",
  "let n = 2\nwait n s",
  'showButton "Go", timeout: 2 s',
  'say "a", 2 s',
  'let n = 2\nsay "a", n ms',
  "let d: duration = 2 s\nwait d",
  "let d: duration = 1 calendar month",
  "let c: calendarDuration = 2 s",
  "let a: angle = 90 deg",
  "let n: integer = 2 s",
  "let xs = [1 s, 2 s]\nfor x in xs {\n  wait x\n}",
  "let o = {t: 2 s}\nwait o.t",
  "let d: duration? = hostValue\nwait d otherwise 2 s",
  'let d: duration = load "k", default: 2 s\nwait d',
  "let t = toJson(2 s)",
  "let d = 1 s\nd = 2 s\nwait d",
  "let n = 2\nif hostValue == null {\n  n = 1.5\n}\nlet c = n calendar months",
  ...NARROWED,
  // (no duration, unit or angle: the refusal's own walk of known values leaves the checks' work as it was)
  'let a = ("x".repeat(9999995))\nlet b = "abcdefghij".substring(50)',
  'let a = ("x".repeat(9999995))\nlet b = ["abcdefghij"].get(0, default: "").substring(50)',
].map((source) => ({ source: `${source}\nsay "AFTER"`, refusal: null }));

/** The sources the route refuses at the unit or the angle (under-offers). */
const UNDER_OFFERS: ReadonlySet<string> = new Set(
  UNITS.flatMap(([unit]) =>
    [
      `let v = fromJson(hostValue, default: "a")\nlet d = v ${unit}`,
      `let o = {v: hostValue}\no.v = "a"\nlet d = o.v ${unit}`,
    ].map((source) => `${source}\nsay "AFTER"`),
  ),
);

/** Sources whose amount or duration an `otherwise` or a test proves: each plans (V30 §13, Type tests and narrowing). */
const PLANNED: ReadonlySet<string> = new Set(
  [
    ...UNITS.map(([unit]) => `let x: integer? = hostValue\nlet d = (x otherwise 1) ${unit}`),
    ...NARROWED,
    "let d: duration? = hostValue\nwait d otherwise 2 s",
  ].map((source) => `${source}\nsay "AFTER"`),
);

/** The judge's failures for one case's record. */
function judge(sample: Case, record: DifferentialRecord, refusals: Set<string>): string[] {
  const failures: string[] = [];
  const first = record.candidate.modes[0]!;
  for (const mode of record.candidate.modes) {
    const at = `${JSON.stringify(sample.source)} [${mode.mode}]`;
    if (mode.threw !== undefined) {
      failures.push(`${at}: the route throws ${mode.threw}`);
      continue;
    }
    if (mode.outside !== undefined) refusals.add(`${sample.source}\n${mode.outside}`);
    if (UNDER_OFFERS.has(sample.source)) {
      if (mode.outside !== UNIT && mode.outside !== ANGLE)
        failures.push(
          `${at}: an under-offer ${mode.outside ?? "publishes"}, not refused at its unit`,
        );
      continue;
    }
    if (PLANNED.has(sample.source) && !mode.plan) {
      failures.push(`${at}: no plan: ${mode.outside ?? errorsOf(mode).join(" ")}`);
      continue;
    }
    if (first.plan) {
      if (!mode.plan) {
        failures.push(
          `${at}: the first mode a plan, this one ${mode.outside ?? errorsOf(mode).join(" ")}`,
        );
        continue;
      }
      const carried = new Set(mode.plan.checks.map(checkKey));
      for (const check of first.plan.checks.map(checkKey))
        if (!carried.has(check)) failures.push(`${at}: the first mode's check missing: ${check}`);
      const [runs, firsts] = [(mode.runs ?? []).map(outcome), (first.runs ?? []).map(outcome)];
      if (JSON.stringify(runs) !== JSON.stringify(firsts))
        failures.push(`${at}: runs ${runs.join(", ")}, the first mode's ${firsts.join(", ")}`);
      continue;
    }
    if (mode.plan) failures.push(`${at}: a plan where the first mode gives none`);
    else if (mode.outside !== undefined) {
      if (mode.outside !== sample.refusal)
        failures.push(`${at}: refused "${mode.outside}", not "${sample.refusal}"`);
    } else if (JSON.stringify(errorsOf(mode)) !== JSON.stringify(errorsOf(first)))
      failures.push(
        `${at}: errors ${errorsOf(mode).join(" ")}, the first mode's ${errorsOf(first).join(" ")}`,
      );
  }
  return failures;
}

test("each duration literal, unit and angle publishes alike in every mode, but for the listed under-offers, and is refused with its text or answered alike where it gives no plan", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "durations-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const cases = [...LITERAL_CASES, ...AMOUNT_CASES, ...PLACE_CASES];
  assert.equal(cases.filter((sample) => PLANNED.has(sample.source)).length, PLANNED.size);
  const found = records(
    cases.map((sample, at) => ({ name: `${at}`, source: script(sample.source), hosts: HOSTS })),
    folder,
  );
  const refusals = new Set<string>();
  const failures = cases.flatMap((sample, at) => judge(sample, found[at]!, refusals));
  assert.deepEqual(failures, []);
  for (const source of UNDER_OFFERS)
    assert.ok(refusals.has(`${source}\n${UNIT}`) || refusals.has(`${source}\n${ANGLE}`), source);
  for (const text of [UNIT, ANGLE])
    assert.ok(
      [...refusals].some((refusal) => refusal.endsWith(`\n${text}`)),
      text,
    );
  assert.ok(
    found.filter((record) => record.candidate.modes.every((mode) => mode.plan)).length > 40,
  );
});

/** The analysis stopped by the program's allowance, and stopped by a demand's. */
const STOPS: Readonly<Record<string, <T>(make: () => T) => T>> = {
  program: (make) => withTestAllowance(1, make),
  demand: (make) => withTestDemandAllowance(1, make),
};

test("under a stop as without one, an amount of no number never publishes, nor a number's where the analysis without a stop gives no plan", () => {
  const amounts = [
    ['let n = "a"\n', "n", false],
    ["let n = 2\n", "n", true],
    ["let n = 1.5\n", "n", true],
    ["", "hostValue", true],
  ] as const;
  for (const [prelude, amount, number] of amounts)
    for (const [unit] of UNITS) {
      const files = [
        { path: "main.tease", source: script(`${prelude}let d = ${amount} ${unit}\nsay "AFTER"`) },
      ];
      const plans = (mode: (typeof HELD_MODES)[number], within: <T>(make: () => T) => T) => {
        try {
          return mode.run(() =>
            within(
              () =>
                compileProjectWithBackend(files, { globals: ["hostValue"] }, CORE_BACKEND).plan !==
                null,
            ),
          );
        } catch (error) {
          if (!(error instanceof CandidateOutsideSlice)) throw error;
          return false;
        }
      };
      for (const mode of HELD_MODES) {
        const unstopped = plans(mode, (make) => make());
        if (!number) assert.equal(unstopped, false, `${files[0]!.source} [${mode.name}]`);
        for (const [stop, within] of Object.entries(STOPS))
          if (!unstopped || !number)
            assert.equal(plans(mode, within), false, `${files[0]!.source} [${mode.name}, ${stop}]`);
      }
    }
});

test("each amount's cited check names the function that checks it, whose file holds that function's run-time codes", () => {
  for (const [row, check, codes] of [
    ["unitExpression", "unitAmountValue", ["TSR027", "TSR009", "TSR036"]],
    ["angleExpression", "angleAmountValue", ["TSR027", "TSR036"]],
  ] as const) {
    const amount = operandRules(row)!.amount!;
    assert.deepEqual([amount.takes, amount.unknowns], [["integer", "number"], undefined], row);
    assert.equal(amount.check.function, check, row);
    const text = readFileSync(amount.check.file, "utf8");
    const start = text.indexOf(`export function ${check}(`);
    assert.ok(start >= 0, row);
    const body = text.slice(start, text.indexOf("\nexport function ", start + 1));
    for (const code of codes) assert.ok(body.includes(`"${code}"`), `${row} ${code}`);
  }
  // (the generated route's value entries call each where they read its amount)
  const entries = readFileSync("src/runtime/entries/values.ts", "utf8");
  for (const check of ["unitAmountValue", "angleAmountValue"])
    assert.match(entries, new RegExp(`\\b${check}\\(`, "u"));
});

/** One source for each length check of a wait, a timer (#3705), a say's pacing and a show button's timeout (#3114). */
const KNOWN_LENGTHS: readonly string[] = [
  "wait -1 s",
  "wait 9007199254740992 ms",
  "let n = -2\nwait n s",
  "let n = 9007199254741\nwait n s",
  "wait (3..1) s",
  "wait (9007199254741..9007199254742) s",
  "wait (2.0..1) s",
  "wait (hostValue..2.5) s",
  "wait (-1..3) s",
  "wait (1.5..2.5) s",
  "wait (-1..hostValue) s",
  "let hi = [2]\nif hostValue is boolean {\n  hi = []\n}\nwait (-1..hi[0]) s",
  "timer -1 s",
  "timer async 9007199254740992 ms",
  "let v: number = -0.5\ntimer v min",
  "timer (3..1) s",
  "timer(async: true, duration: (2.0..1) s)",
  "timer (-1..3) s",
  "timer hidden (1.5..2.5) s",
  "timer(duration: (9007199254741..9007199254742) s)",
  "timer(async: true, duration: 0 s, repeat: true)",
  "let z = 0\ntimer(async: true, duration: z s, repeat: true)",
  "timer(async: true, duration: (0..3) s, repeat: true)",
  "timer(async: true, duration: (-1.5..2.5) s, repeat: true)",
  'say "a", -1 s',
  'showButton "Go", timeout: 0 s',
  'let d = showButton "Go", timeout: 9007199254740992 ms',
];

/**
 * One source for each known value a play's option cannot have (#3705), with both commands and forms, each option written
 * as a literal and, but the count (its reads: `type-core-candidate-play-counts.test.ts`), as a read the known values
 * follow, and a play with every option but its file wrong. The bounds no rule refuses are the row guard's templates, which publish a plan.
 */
const KNOWN_MEDIA: readonly string[] = [
  'playAudio(file: "a.mp3", volume: 2)',
  'playVideo(async: true, file: "v.mp4", volume: -0.1)',
  'let v: number = 1.5\nplayAudio(file: "a.mp3", volume: v)',
  'playAudio(file: "a.mp3", volume: 3 - 4)',
  'playAudio(file: "a.mp3", repeat: 0 times)',
  'playVideo(async: true, file: "v.mp4", repeat: (-2) times)',
  'playAudio(file: "a.mp3", repeat: -(3) times)',
  'playAudio(file: "a.mp3", repeat: 0 s)',
  'playVideo(async: true, file: "v.mp4", repeat: -1 s)',
  'playAudio repeat "a.mp3"',
  'playVideo repeat "v.mp4"',
  'playAudio(file: "a.mp3", repeat: true)',
  'playVideo(file: "v.mp4", repeat: ((true)))',
  'playAudio(file: "a.mp3", startAt: -1 s)',
  'playAudio(file: "a.mp3", endAt: 0 s)',
  'playVideo(file: "v.mp4", endAt: 5 s, startAt: 5 s)',
  'playAudio(async: true, file: "a.mp3", startAt: 5 s, endAt: 4 s)',
  'let e = -2 s\nplayAudio(file: "a.mp3", endAt: e)',
  'let s = -1 s\nplayVideo(file: "v.mp4", startAt: s)',
  'let b = 0 s\nplayVideo(async: true, file: "v.mp4", repeat: b)',
  "playVideo(repeat: 0 s, volume: 2, file: null)",
  "playVideo(endAt: -2 s, volume: 2, repeat: 0 times, file: null, startAt: -1 s)",
  'playAudio(file: "a.mp3", volume: 2, repeat: ((true)))',
];

test("a length or a play's value known to be one its command cannot take is an error, at the same site and in the same words in every mode", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "lengths-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const sources = [...KNOWN_LENGTHS, ...KNOWN_MEDIA];
  const found = records(
    sources.map((source, at) => ({ name: `${at}`, source: script(source), compileOnly: true })),
    folder,
  );
  for (const [at, record] of found.entries()) {
    const source = sources[at]!;
    const first = record.candidate.modes[0]!;
    assert.ok(errorsOf(first).length > 0, source);
    for (const mode of record.candidate.modes)
      assert.deepEqual(words(mode), words(first), `${source} [${mode.mode}]`);
  }
});

/**
 * V30 §35: each operation on known durations the runtime refuses (#4914), the calendar
 * duration on either side of `*`; each operand in turn written as a literal, a folded constant, a copy and a place of
 * its written type, the other as a literal.
 */
const KNOWN_DURATION_ERRORS: readonly (readonly [string, string, string])[] = [
  ["1 calendar month", "*", "1.5"],
  ["1.5", "*", "1 calendar month"],
  ["2 calendar days", "/", "1.5"],
  ["1 calendar month", "/", "1 calendar day"],
  ...["<", "<=", ">", ">="].map(
    (operator) => ["1 calendar month", operator, "30 calendar days"] as const,
  ),
];

function operandForms(operand: string, name: string): (readonly [string, string])[] {
  const type = operand.includes("calendar") ? "calendarDuration" : "number";
  const folded = operand.includes("calendar")
    ? `(${operand} + 0 calendar days)`
    : `(${Number(operand) * 2} / 2)`;
  return [
    ["", operand],
    ["", folded],
    [`let ${name} = ${operand}\n`, name],
    [`let ${name}: ${type} = ${operand}\n`, name],
  ];
}

/**
 * V30 §35's valid operations on known durations, and calendar operations on values the fold does not know (a loop's
 * variable, a reassigned variable, an object's field), which stop with TSR009 where they run (`true`): each plans and
 * runs alike in every mode.
 */
const KNOWN_DURATION_CONTROLS: readonly (readonly [string, boolean])[] = [
  ["let y = 6 calendar months * 0.5", false],
  ["let y = 0.5 * 6 calendar months", false],
  ["let y = 4 calendar days / 2", false],
  ["let y = 18 calendar months / 1 calendar year", false],
  ["let y = 1 calendar week >= 7 calendar days", false],
  ["let y = 1 day * 1.5", false],
  ["let y = 1 day / 1 h", false],
  ["let y = 1 day > 1 h", false],
  ["for f in [2, 1.5] {\n  let y = 1 calendar month * f\n}", true],
  ["let x = 1 calendar month\nx = x * 1.5", true],
  ["let o = {d: 1 calendar month}\nlet y = o.d * 1.5", true],
];

test("a known calendar amount that would not stay whole, or two known calendar durations of two families divided or ordered, is TSV043, at the same site and in the same words in every mode", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "known-durations-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (the two literals, each operand's first form, once)
  const errors = KNOWN_DURATION_ERRORS.flatMap(([left, operator, right]) => [
    ...operandForms(left, "a").map(
      ([prelude, read]) => `${prelude}let y = ${read} ${operator} ${right}`,
    ),
    ...operandForms(right, "b")
      .slice(1)
      .map(([prelude, read]) => `${prelude}let y = ${left} ${operator} ${read}`),
  ]);
  const sources = [...errors, ...KNOWN_DURATION_CONTROLS.map(([source]) => source)];
  const found = records(
    sources.map((source, at) => ({ name: `${at}`, source: script(source), oneRun: true })),
    folder,
  );
  t.diagnostic(`${errors.length} errors, ${KNOWN_DURATION_CONTROLS.length} controls`);
  for (const [at, record] of found.entries()) {
    const source = sources[at]!;
    const first = record.candidate.modes[0]!;
    if (at < errors.length) {
      for (const mode of record.candidate.modes) {
        assert.equal(mode.plan ?? null, null, `${source} [${mode.mode}]`);
        assert.deepEqual(errorsOf(mode), ["TSV043"], `${source} [${mode.mode}]`);
        assert.deepEqual(words(mode), words(first), `${source} [${mode.mode}]`);
      }
      continue;
    }
    const stops = KNOWN_DURATION_CONTROLS[at - errors.length]![1];
    for (const mode of record.candidate.modes) {
      assert.deepEqual(errorsOf(mode), [], `${source} [${mode.mode}]`);
      assert.ok(mode.plan, `${source} [${mode.mode}]`);
      assert.deepEqual(
        (mode.runs ?? []).map((run) => [run.status, run.failure?.split("@")[0] ?? null]),
        [stops ? ["failed", "TSR009"] : ["halted", null]],
        `${source} [${mode.mode}]`,
      );
      assert.deepEqual(
        mode.plan.checks.map(checkKey),
        first.plan?.checks.map(checkKey),
        `${source} [${mode.mode}]`,
      );
      assert.deepEqual(
        (mode.runs ?? []).map(outcome),
        (first.runs ?? []).map(outcome),
        `${source} [${mode.mode}]`,
      );
    }
  }
});

test("a calendar duration is not known in an arm narrowed to null, so its fallback's valid scale plans, and outside such an arm it is TSV043 (V30 §13, §35)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "duration-narrowed-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const arm = (test: string): string =>
    `let d: calendarDuration? = 1 calendar day\nif ${test} {\n  say (d otherwise 2 calendar days) * 0.5, instant\n}\nsay "done", instant`;
  const [narrowed, kept] = records(
    [
      { name: "null", source: script(arm("d == null")), oneRun: true },
      { name: "not-null", source: script(arm("d != null")), compileOnly: true },
    ],
    folder,
  );
  for (const mode of narrowed!.candidate.modes) {
    assert.deepEqual(errorsOf(mode), [], mode.mode);
    assert.deepEqual((mode.runs ?? []).map(outcome), ["halted null"], mode.mode);
  }
  for (const mode of kept!.candidate.modes) {
    assert.equal(mode.plan ?? null, null, mode.mode);
    assert.deepEqual(errorsOf(mode), ["TSV043"], mode.mode);
  }
});

test("ordering long texts leaves the known values' work to the other known-value checks and to a calendar amount's (#4914)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "duration-work-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (a fold of each comparison's left side, 128 reads of a 78,125-unit text, would take all of `KNOWN_VALUE_WORK`; each
  // line after them is V30's compile error)
  const size = 78_125;
  const n = (offset: number): string => `((text.indexOf("2") otherwise 0) - ${size - offset})`;
  const source = [
    `let text = ${JSON.stringify(`${"a".repeat(size - 1)}2`)}`,
    ...Array.from({ length: 128 }, (_, at) => `let cmp${at} = text < text`),
    `let d = 1 calendar month * ${n(0.5)}`,
    `let dt = toDate("2026-01-01") + (${n(2)} calendar days + 1 h)`,
    `repeat ${n(0)} {\n  say "never"\n}`,
    `let xs = [1, 2]\nxs.removeAt(${n(0)})`,
    'say "abc".substring(4)',
  ].join("\n");
  const [record] = records([{ name: "work", source: script(source), compileOnly: true }], folder);
  const first = record!.candidate.modes[0]!;
  for (const mode of record!.candidate.modes) {
    assert.deepEqual(errorsOf(mode), ["TSV011", "TSV043", "TSV043", "TSV043", "TSV045"], mode.mode);
    assert.deepEqual(words(mode), words(first), mode.mode);
  }
});

test("a range's bounds are read once from the known values, so after many large reads its words keep its end, alike in every mode", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "budget-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (a test narrows text to a bound the kind check admits, whose known value is still the long text)
  const lines = [
    `let digits = ${JSON.stringify(`${"a".repeat(99_998)}2`)}`,
    `let p = ${JSON.stringify("a".repeat(80_000))}`,
    "if p is integer {",
    ...Array<string>(63).fill("wait (-1..p) s"),
    "}",
    'wait (-1..((digits.indexOf("2") otherwise 0) - 99996)) s',
  ];
  const source = lines.join("\n");
  const last = source.lastIndexOf("\n") + 1;
  const late = (entry: Entry): string[] =>
    (entry.diagnostics ?? [])
      .filter((found) => (found.offset ?? -1) >= last)
      .map((found) => `${found.code} ${found.offset}:${found.end} ${found.message}`);
  const [record] = records([{ name: "budget", source: script(source) }], folder);
  const first = record!.candidate.modes[0]!;
  for (const mode of record!.candidate.modes) {
    assert.match(late(mode).join("\n"), /this range is -1\.\.2/u, mode.mode);
    assert.deepEqual(late(mode), late(first), mode.mode);
  }
});

test("a length or a play's value read through fromJson is not known, so the run's check stands where the run may give its default", () => {
  const read = (json: string): string =>
    `let n: integer = fromJson("${json}", default: 1, files: false)`;
  // (the run reads -1.5 as its default, 1; a -5 that fits its type fails the run's check)
  const sources = [
    [`${read("-1.5")}\nwait n ms`, "halted"],
    [`${read("-1.5")}\nwait (n..2) ms`, "halted"],
    [`${read("-1.5")}\nsay "paced", n ms`, "halted"],
    [`${read("-1.5")}\nshowButton "Go", timeout: n ms`, "halted"],
    [`${read("-1.5")}\ntimer n ms`, "halted"],
    [`${read("-5")}\nwait n ms`, "TSR050 at line 2"],
    [
      'let v: number = fromJson("2", default: 0.5, files: false)\nplayAudio(file: null, volume: v)',
      "TSR050 at line 2",
    ],
  ] as const;
  for (const [source, ends] of sources)
    for (const mode of MODES) {
      const compiled = compiledByLine([{ path: "main.tease", source: script(source) }], mode);
      const what = `${source} ${JSON.stringify(mode)}`;
      assert.deepEqual(
        compiled.diagnostics.filter((diagnostic) => diagnostic.includes(" error ")),
        [],
        what,
      );
      assert.ok(compiled.run?.includes(ends), `${what}: ${JSON.stringify(compiled.run)}`);
    }
});

test("a calendar duration, a range with a bound of another kind and a show button's option other than its timeout get no known-length error, and a function call's known length gets TSV011", () => {
  // (the route refuses a calendar operand, a background and the call, so the core's own analysis is what shows them; a
  // text bound fails the run first; only `fromJson`'s result is withheld)
  const source = script(
    'wait (1 calendar month - 5 s)\nwait (-1.."x") s\nshowButton "Go", background: -1 s\nwait floor(-1.5) s',
  );
  for (const mode of MODES)
    assert.deepEqual(
      checkedByLine([{ path: "main.tease", source }], mode)!.errors.filter((error) =>
        /TSV01[01]$/u.test(error),
      ),
      ["main.tease:4 TSV011"],
      JSON.stringify(mode),
    );
});

test("a wait range compiles without throwing, and with no error in one mode that the first mode does not give", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "widened-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (a bound holding a read: of a place a later store widens to a number, of a place a test narrows to a number, of a
  // place written a number; and one inclusive number, an outside start, a text start a test narrows to an integer)
  const widened = [
    "let hi = 9007199254742\nwait (9007199254741..hi) s\nhi = 9007199254742.5",
    "let hi = 9007199254742\nwait (9007199254741..hi + 0) s\nhi = 9007199254742.5",
    "let n: number = 3\nif n is not integer {\nwait (9007199254741..n + 9007199254741) s\n}",
    "let hi: number = 9007199254742\nwait (9007199254741..hi) s",
    "let hi: number = hostValue\nwait (9007199254741..hi) s",
    "wait (0..=0) s",
    "wait (hostValue..2) s",
    'let p = "-1"\nif p is integer {\nwait (p..3) s\n}',
  ];
  const found = records(
    widened.map((source, at) => ({ name: `${at}`, source: script(source), compileOnly: true })),
    folder,
  );
  const errors = (entry: Entry): string[] =>
    (entry.diagnostics ?? [])
      .filter((diagnostic) => diagnostic.severity === "error")
      .map((diagnostic) => `${diagnostic.code} ${diagnostic.offset}`);
  for (const [at, record] of found.entries())
    for (const mode of record.candidate.modes) {
      assert.equal(mode.threw, undefined, `${widened[at]} [${mode.mode}]`);
      for (const error of errors(mode))
        assert.ok(
          errors(record.candidate.modes[0]!).includes(error),
          `${widened[at]} [${mode.mode}]: ${error}`,
        );
    }
});
