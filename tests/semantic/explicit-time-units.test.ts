import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import {
  calendarDuration,
  type StoredCalendarDuration,
  type StoredDuration,
  wholeDuration,
} from "../../src/duration.js";
import { ANGLE_UNIT_NAMES, CALENDAR_DURATION_UNIT_NAMES } from "../../src/language-facts.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
} from "../../src/runtime/chain/session.js";
import type { RuntimeCapabilityCall } from "../../src/runtime/values/builtin-calls.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { loadPlay } from "../helpers/expected-play/trace.js";
import { playContinued, playValid } from "../helpers/runtime/emitted-play.js";
import { firstStop } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const DYNAMIC = "function dynamic(value) {\n  return value\n}\n";
const FORM = 'askForm "Ready?", fields: { ready: false }';
/** The seed of the plays across random waits below, which fixes their draws and so their stops. */
const SEED = 0x1234_5678;

function said(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

/** Each source's plan, keyed by its text and its expected warnings: a seed changes only the snapshot it runs from. */
const delayPlans = new Map<string, InstructionPlan>();

/** The scene time at which the foreground delay of `source`, which has the warnings named, ends. */
function delayDeadline(
  source: string,
  seed?: number,
  warnings: readonly string[] = [],
): number | null {
  const key = `${warnings.join(",")}\n${source}`;
  const plan = delayPlans.get(key) ?? compileValidPlan(source, {}, warnings);
  delayPlans.set(key, plan);
  const action = firstStop(plan, seed === undefined ? {} : { seed }).session.view()
    .foregroundAction;
  assert.equal(action?.kind, "delay", source);
  return action.deadlineMs;
}

test("a time without a unit is a compile error at every consumer, and the error names the fix", () => {
  for (const [source, subject, fix] of [
    ["wait 5", "5", "such as 'wait 5 s'"],
    ["wait 0", "0", "such as 'wait 0 s'"],
    ["let n = 3\nwait n", "n", "such as 'wait n s'"],
    [
      "wait 15 + randomInteger(0..35)",
      "15 + randomInteger(0..35)",
      "such as 'wait (15 + randomInteger(0..35)) s'",
    ],
    ["let n = 3\nwait n + 5", "n + 5", "such as 'wait (n + 5) s'"],
    ['timer async mystery 10 "Hold"', "10", "such as 'timer 10 s'"],
    ["timer 5..10", "5..10", "Give the range a unit, such as 'timer (5..10) s'."],
    ["let t = timer(duration: 10, async: true)", "10", "such as 'duration: 10 s'"],
    [
      "let secs = 3\nlet t = timer(duration: secs, async: true)",
      "secs",
      "such as 'duration: secs s'",
    ],
    [
      "let t = timer(duration: 5..=10, async: true, repeat: true)",
      "5..=10",
      "such as 'duration: (5..=10) s'",
    ],
    [
      "let a = 1\nlet t = timer(duration: a..=3, async: true, repeat: true)",
      "a..=3",
      "such as 'duration: (a..=3) s'",
    ],
    ['showButton "Go", timeout: 30', "30", "such as '30 s'"],
    [`let a = ${FORM}, timeout: 20, onTimeout: "submit"`, "20", "such as '20 s'"],
    ['say "Hold.", 3', "3", "such as '3 s'"],
    ['let n = 3\nsay "Hold.", n', "n", "such as 'n s'"],
    ['playAudio(file: "a.mp3", startAt: 30)', "30", "such as '30 s'"],
    ['playAudio(file: "a.mp3", endAt: 90)', "90", "such as '90 s'"],
    ['playAudio "a.mp3" {\n  at 20 {\n  }\n}', "20", "such as '20 s'"],
    ['playAudio "a.mp3" {\n  beforeEnd 5 {\n  }\n}', "5", "such as '5 s'"],
  ] as const) {
    const result = compileSource(`${source}\nexit`);
    const [diagnostic, ...rest] = result.diagnostics;
    // A media position is a rule of the play command, with its code.
    assert.equal(diagnostic?.code, source.startsWith("playAudio") ? "TSV036" : "TSV043", source);
    assert.ok(diagnostic.message.includes(fix), `${source}: ${diagnostic.message}`);
    assert.ok(!diagnostic.message.includes(";"), diagnostic.message);
    const start = source.lastIndexOf(subject);
    assert.deepEqual(
      [diagnostic.span.start.offset, diagnostic.span.end.offset],
      [start, start + subject.length],
      source,
    );
    assert.deepEqual(rest, [], source);
  }
});

test("a number or range the script's own function gives where a time is required is a compile error, as written there", () => {
  // V30 §27: a number without a unit where a time is required is a compile error that names the fix; V30 §11: each
  // call types an unwritten parameter from its argument, so `dynamic(5)` is the integer it returns. The codes are the
  // written forms' above: a media position the play command's.
  for (const source of [
    "let d = dynamic(5)\nwait d",
    "let d = dynamic(5)\ntimer d",
    "let d = dynamic(5..7)\ntimer d",
    "let d = dynamic(5)\nlet t = timer(duration: d, async: true)",
    'let d = dynamic(3)\nsay "Hold.", d',
    'let d = dynamic(30)\nshowButton "Go", timeout: d',
    `let d = dynamic(20)\nlet a = ${FORM}, timeout: d, onTimeout: "submit"`,
    'let d = dynamic(30)\nplayAudio(file: "a.mp3", startAt: d)',
  ]) {
    const result = compileSource(`${DYNAMIC}${source}\nexit`);
    const [diagnostic, ...rest] = result.diagnostics;
    assert.equal(diagnostic?.code, source.includes("playAudio") ? "TSV036" : "TSV043", source);
    const at = DYNAMIC.length + [...source.matchAll(/\bd\b/gu)].at(-1)!.index;
    assert.deepEqual(
      [diagnostic.span.start.offset, diagnostic.span.end.offset],
      [at, at + 1],
      source,
    );
    assert.deepEqual(rest, [], source);
    assert.equal(result.plan, null, source);
  }
});

test("an askForm timeout from outside the script that is a number fails as the form opens, and opens nothing", () => {
  // (V30 §13: outside data, checked when it runs, with its warning; V30 §27: a time needs its unit)
  const result = playValid(`let a = ${FORM}, timeout: hostValue.x, onTimeout: "submit"\nexit`, {
    globals: { hostValue: { kind: "object", properties: [{ name: "x", value: 20 }] } },
    warnings: ["TSV043"],
  });
  assert.equal(result.failure?.code, "TSR052");
  assert.match(result.failure?.message ?? "", /duration|unit/u);
  assert.equal(result.session.view().foregroundAction, null);
  assert.deepEqual(result.session.view().backgroundActions, []);
});

// What a unit after a name holding text or a duration says, at compile time and at runtime.
const UNIT_OPERANDS = [
  ['"5"', "text (string)", 'text (string) "5"', "Use a number before the 's'."],
  ["5 s", "a duration", "5 seconds", "Remove the 's' after it."],
] as const;

test("a unit follows a number, a name, a member, a call, or parentheses, and binds before + and *", async () => {
  assert.equal(delayDeadline("let n = 2\nwait n s\nexit"), 2_000);
  assert.equal(delayDeadline("let n = 2\nwait n ms\nexit"), 2);
  assert.equal(delayDeadline("let p = { pause: 4 }\nwait p.pause s\nexit"), 4_000);
  assert.equal(delayDeadline("let pauses = [3, 4]\nwait pauses[1] s\nexit"), 4_000);
  // Long unit names work wherever a short one does.
  assert.equal(delayDeadline("let count = 2\nwait count minutes\nexit"), 120_000);
  assert.equal(delayDeadline("let n = 4\nwait (n / 2) hours\nexit"), 7_200_000);
  assert.equal(delayDeadline("let n = 3\ntimer n seconds\nexit"), 3_000);
  assert.equal(delayDeadline("let n = 5\nwait n milliseconds\nexit"), 5);
  assert.equal(delayDeadline("wait 1 minute + 2 seconds\nexit"), 62_000);
  assert.equal(delayDeadline("let n = 2\nwait (n + 5) s\nexit"), 7_000);
  assert.equal(delayDeadline("let count = 6\nwait (count / 2) min\nexit"), 180_000);
  assert.equal(delayDeadline("let n = 2\nwait n * 1 h\nexit"), 7_200_000);
  assert.equal(delayDeadline("let n = 2\nwait 1 s + n s\nexit"), 3_000);
  for (const seed of [1, 7, 42, 0x1234_5678]) {
    const deadline = delayDeadline("wait (15 + randomInteger(0..35)) s\nexit", seed);
    const drawn = delayDeadline("let r = randomInteger(0..35)\nwait 15 s + r s\nexit", seed);
    assert.equal(deadline, drawn);
    assert.ok(deadline !== null && deadline >= 15_000 && deadline <= 49_000, `${deadline}`);
    const called = delayDeadline("wait randomInteger(5..=10) s\nexit", seed);
    assert.ok(called !== null && called >= 5_000 && called <= 10_000, `${called}`);
  }
  // A unit needs a space before it, one duration has one unit, and the operand of a unit is a number.
  for (const [source, code, message] of [
    ["let x = 90s", "TSP033", "A unit needs a space before it. Write '90 s'."],
    [
      "let n = 2\nlet x = (n + 1)min",
      "TSP033",
      "A unit needs a space before it. Write '(n + 1) min'.",
    ],
    [
      "let x = 2calendar months",
      "TSP033",
      "A unit needs a space before it. Write '2 calendar months'.",
    ],
    [
      "let n = 2\nlet x = (n)calendar months",
      "TSP033",
      "A unit needs a space before it. Write '(n) calendar months'.",
    ],
    ["let x = 1 h 30 min", "TSP033", "Add the parts of a duration with '+', as in '1 h + 30 min'."],
    ["let x = 5 s ms", "TSP033", "This duration already has a unit. Remove the 'ms' after it."],
  ] as const) {
    const [diagnostic, ...rest] = compileSource(`${source}\nexit`).diagnostics;
    assert.deepEqual([diagnostic?.code, diagnostic?.message], [code, message], source);
    assert.deepEqual(rest, [], source);
  }
  assert.notEqual(compileSource("let n = 2\nlet x = (n) calendar months\nexit").plan, null);
  // A word taken for a unit names the unit meant and every unit, also with capitals: four words at every place a unit
  // stands, every word at one. A number with the unit is shown only where its place takes an exact duration, and
  // compiles pasted there; where the place is not known to take one (an operand, a written type without 'duration', a
  // statement with another error) or the amount is no number (only the type checker knows), the fix is in words.
  const units =
    "The units of time are ms, s, min, h, d, and w. After 'calendar', the units are d, w, mo, and y.";
  const names =
    "let n = 5\nlet p = { delay: 2 }\nlet xs = [2]\nfunction f(value) {\n  return value\n}\n";
  const meant = new Map([
    ["m", ["min", "minutes"]],
    ["msec", ["ms", "milliseconds"]],
    ["msecs", ["ms", "milliseconds"]],
    ["sec", ["s", "seconds"]],
    ["secs", ["s", "seconds"]],
    ["mins", ["min", "minutes"]],
    ["hr", ["h", "hours"]],
    ["hrs", ["h", "hours"]],
    ["S", ["s", "seconds"]],
    ["Min", ["min", "minutes"]],
    ["MS", ["ms", "milliseconds"]],
    ["HOURS", ["h", "hours"]],
    ["D", ["d", "days"]],
    ["W", ["w", "weeks"]],
    ["Sec", ["s", "seconds"]],
    ["M", ["min", "minutes"]],
  ] as const);
  // Each place, the other errors of its statement (none, or the range's and another one), and whether it takes an exact
  // duration.
  const places = [
    ["wait #", [], true],
    ["timer #", [], true],
    ["let x = #", [], true],
    ['say "x", #', [], true],
    ['say "${#}"', [], true],
    ["timer(duration: #)", [], true],
    ["let d: duration = #", [], true],
    ["let d: duration | calendarDuration = #", [], true],
    ["let x = -#", [], true],
    ["let x = # + 1 s", [], false],
    ["let x = # + 1", [], false],
    ["let value: integer = #", [], false],
    ["let value: number = #", [], false],
    ["let d: calendarDuration = #", [], false],
    ["say f(#)", [], false],
    ["wait -#", [], false],
    [
      "wait 1..#",
      [
        "A unit after a range belongs to its end alone. Put the range in parentheses, with the unit after the closing parenthesis.",
      ],
      true,
    ],
    ["let x = [#, 1 s", ["Expected ']' after the list literal."], true],
    // The head of a media cue, which is no statement on its own, where the fix still compiles.
    ['playAudio "a.mp3" {\n  beforeEnd # {\n    say "cue"\n  }\n}', [], true],
  ] as const;
  const typos = ["m", "hrs", "S", "Min"] as const;
  const cases = [
    ...[...meant.keys()]
      .filter((word) => !typos.some((each) => each === word))
      .map((word) => [places[0], "5", " ", word] as const),
    ...places.flatMap((place) =>
      typos.flatMap((word) => [
        [place, "5", " ", word] as const,
        [place, "1.5", "", word] as const,
        [place, "n", " ", word] as const,
      ]),
    ),
    ...[places[0], places[2]].flatMap((place) =>
      ["(n)", "p.delay", "f(1)", "xs[0]", "(n + 1)"].map(
        (amount) => [place, amount, " ", "mins"] as const,
      ),
    ),
  ];
  const pastedSources = new Set<string>();
  for (const [[place, others, exact], amount, space, word] of cases) {
    const [unit, name] = meant.get(word)!;
    const source = place.replace("#", `${amount}${space}${word}`);
    const why = word.toLowerCase() === "m" ? ", because it could mean minutes or months" : "";
    const lowercase = word === word.toLowerCase() ? "" : " Units are written in lowercase.";
    const offered = `${amount} ${unit}`;
    const shown = exact && others.length === 0 && /^[\d.]+$/u.test(amount);
    const fix = shown ? `write '${offered}'` : `use the unit ${unit}`;
    assert.deepEqual(
      compileSource(`${names}${source}\nexit`).diagnostics.map(({ message }) => message),
      [`'${word}' is not a unit${why}.${lowercase} For ${name}, ${fix}. ${units}`, ...others],
      source,
    );
    const pasted = place.replace("#", offered);
    if (shown && !pastedSources.has(pasted)) {
      pastedSources.add(pasted);
      assert.notEqual(compileSource(`${names}${pasted}\nexit`).plan, null, pasted);
    }
  }
  // A name with the unit can fail by its value, and a number by its place, so the words are needed there.
  for (const [source, word, unit, name] of [
    ['let n = "five"\nwait n #', "mins", "min", "minutes"],
    ["let n = 2 s\nwait n #", "mins", "min", "minutes"],
    ["let n = 2\nlet value: integer = n #", "mins", "min", "minutes"],
    ["let value: integer = 5 #", "SEC", "s", "seconds"],
    ["let value: number = 5 #", "HRS", "h", "hours"],
    ["let value = 5 # + 1", "M", "min", "minutes"],
  ] as const) {
    assert.match(
      compileSource(`${source.replace("#", word)}\nexit`).diagnostics[0]!.message,
      new RegExp(`For ${name}, use the unit ${unit}\\.`, "u"),
      source,
    );
    assert.equal(compileSource(`${source.replace("#", unit)}\nexit`).plan, null, source);
  }
  // After a say mode or skip word, a name that is such a word is the text, as a name that is a unit is.
  for (const word of ["hr", "S", "mins"])
    assert.deepEqual(
      compileSource(`let ${word} = "x"\nsay skippable ${word}\nsay bubble ${word}\nexit`)
        .diagnostics,
      [],
      word,
    );
  // The range in parentheses is shown where nothing else in the statement is wrong, and compiles there.
  assert.deepEqual(
    compileSource("wait 1..5 min\nexit").diagnostics.map(({ message }) => message),
    [
      "A unit after a range belongs to its end alone. Put the range in parentheses, as in 'wait (1..5) min'.",
    ],
  );
  assert.notEqual(compileSource("wait (1..5) min\nexit").plan, null);
  // The range in parentheses is shown only where the range rules hold for the bounds the parser knows: a whole number
  // written as it is, which a wait or timer counts from 0, or a repeating timer from 1, and at least one number. A value
  // that the known-value fold gives may have decimals by its type, and a name is the type checker's to check.
  const words =
    "A unit after a range belongs to its end alone. Put the range in parentheses, with the unit after the closing parenthesis.";
  for (const [statement, range, shown] of [
    ["wait # s", "0..5", true],
    ["wait # s", "1..n", true],
    ["timer(duration: # s, repeat: true, async: true)", "1..=n", true],
    ["wait # s", "1..5.5", false],
    ["timer # s", "1.5..5", false],
    ["wait # s", "1..(11 / 2)", false],
    ["wait # s", "(4 / 2)..n", false],
    ["wait # s", "-1..n", false],
    ["timer # s", "5..5", false],
    ["timer(duration: # s, repeat: true, async: true)", "0..5", false],
    // A bound with a name is the type checker's to check, and one that the fold cannot give is no proved number.
    ["wait # s", "n + 1..5", true],
    ["wait # s", "true..3", false],
    ["wait # s", "1..(1 / 0)", false],
    ["timer(duration: # s, repeat: true, async: true)", "1 calendar month..3", false],
  ] as const) {
    const source = `let n = 3\n${statement.replace("#", range)}\nexit`;
    const command = statement.startsWith("timer(")
      ? "duration:"
      : statement.slice(0, statement.indexOf(" "));
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ message }) => message),
      [
        shown
          ? `A unit after a range belongs to its end alone. Put the range in parentheses, as in '${command} (${range}) s'.`
          : words,
      ],
      source,
    );
    const pasted = source.replace(`${range} s`, `(${range}) s`);
    assert.equal(compileSource(pasted).plan !== null, shown, pasted);
  }
  // A word that is no unit and not taken for one, and a unit, keep their meaning.
  assert.deepEqual(
    compileSource("wait 5 foo\nexit").diagnostics.map(({ code }) => code),
    ["TSP002"],
  );
  assert.notEqual(compileSource("let m = 2\nwait 5 min\nsay 5 + m\nexit").plan, null);
  // A wait or timer keeps its unit apart, as it also takes a range there, but the amount before the unit is one rule with
  // one code and text wherever a unit stands, at compile time and at runtime.
  const consumers = [
    "wait d s",
    "timer d s",
    "timer(duration: d s)",
    'showButton "Go", timeout: d s',
  ];
  for (const [operand, type, value, fix] of UNIT_OPERANDS) {
    for (const consumer of consumers) {
      const compiled = compileSource(`let d = ${operand}\n${consumer}\nexit`).diagnostics;
      assert.deepEqual(
        compiled.map(({ code, message }) => [code, message]),
        [["TSV043", `A unit follows a number, but this is ${type}. ${fix}`]],
        consumer,
      );
      const result = playValid(`${DYNAMIC}let d = dynamic(${operand})\n${consumer}\nexit`);
      assert.deepEqual(
        [result.failure?.code, result.failure?.message],
        ["TSR027", `A unit follows a number, but this is ${value}. ${fix}`],
        consumer,
      );
    }
  }
  await playContinued(
    'let n = 1\nwait (n + randomInteger(1..=2)) s\ntimer (n * 2) s\nsay "done"\nexit',
    { seed: SEED },
  );
});

test("a number added to a duration in a wait has its own code", () => {
  // The unit belongs to the call alone, so a number would be added to a duration.
  const grouped = compileSource("wait 15 + randomInteger(0..35) s\nexit").diagnostics;
  assert.deepEqual(
    grouped.map(({ code, message }) => [code, message]),
    [
      [
        "TSV035",
        "A duration and a number cannot be combined with '+'. Put the expression in parentheses with the unit after them, such as 'wait (15 + randomInteger(0..35)) s'.",
      ],
    ],
  );
});

test("a unit after a name that holds a duration has the unit's code and text", () => {
  const [diagnostic, ...rest] = compileSource("let d = 5 s\nlet x = d s\nexit").diagnostics;
  assert.deepEqual(
    [diagnostic?.code, diagnostic?.message],
    ["TSV043", "A unit follows a number, but this is a duration. Remove the 's' after it."],
  );
  assert.deepEqual(rest, []);
});

test("a unit after a parenthesized range literal has the unit's code and text", () => {
  const [diagnostic, ...rest] = compileSource("let x = (1..3) s\nexit").diagnostics;
  assert.deepEqual(
    [diagnostic?.code, diagnostic?.message],
    [
      "TSV043",
      "A unit follows a number, but this is a range. Only a wait or timer takes a range with a unit, as in 'wait (1..3) s'.",
    ],
  );
  assert.deepEqual(rest, []);
});

// A unit after a name that holds the operand, in a `let`: one code and text at compile time and at runtime.
function assertLetUnit([operand, type, value, fix]: (typeof UNIT_OPERANDS)[number]): void {
  const consumer = "let x = d s";
  const compiled = compileSource(`let d = ${operand}\n${consumer}\nexit`).diagnostics;
  assert.deepEqual(
    compiled.map(({ code, message }) => [code, message]),
    [["TSV043", `A unit follows a number, but this is ${type}. ${fix}`]],
    consumer,
  );
  const result = playValid(`${DYNAMIC}let d = dynamic(${operand})\n${consumer}\nexit`);
  assert.deepEqual(
    [result.failure?.code, result.failure?.message],
    ["TSR027", `A unit follows a number, but this is ${value}. ${fix}`],
    consumer,
  );
}

test("a unit after a name that holds text in a let has one code and text, at compile time and at runtime", () => {
  assertLetUnit(UNIT_OPERANDS[0]);
});

test("a unit after a name that holds a duration in a let has one code and text, at compile time and at runtime", () => {
  assertLetUnit(UNIT_OPERANDS[1]);
});

test("a random timer length takes its unit after the range in the short and the named form", async () => {
  const short = new Set<number | null>();
  for (let seed = 1; seed <= 40; seed += 1)
    short.add(delayDeadline("timer (5..=7) s\nexit", Math.imul(seed, 0x9e37_79b9) >>> 0 || 1));
  assert.deepEqual([...short].sort(), [5_000, 6_000, 7_000]);

  // A repeating named timer draws each round anew within its range.
  const plan = compileValidPlan(
    'let rounds = []\nlet beat = timer(duration: (1..=3) s, async: true, repeat: true) {\n  rounds.add(beat.elapsed)\n}\nwait 60 s\nbeat.stop()\nsay "${rounds.length}"\nexit',
  );
  const { session } = firstStop(plan, { seed: 99 });
  const timer = session.view().backgroundActions.find((action) => action.kind === "timer");
  assert.ok(timer?.kind === "timer");
  assert.deepEqual(timer.timer.range, { start: 1, end: 3, inclusive: true, unit: "s" });
  session.observeTime(60_000);
  session.run();
  const rounds = session
    .inspectState()
    .chain[0]?.bindings.find(({ name }) => name === "rounds")?.value;
  assert.ok(typeof rounds === "object" && rounds !== null && rounds.kind === "list");
  const ends = rounds.items.map((item) =>
    typeof item === "object" && item !== null && item.kind === "duration" ? item.milliseconds : -1,
  );
  const lengths = ends.map((end, index) => end - (index === 0 ? 0 : ends[index - 1]!));
  assert.ok(lengths.length >= 20, `${lengths.length} rounds`);
  assert.ok(
    lengths.every((length) => [1_000, 2_000, 3_000].includes(length)),
    `${lengths}`,
  );
  assert.equal(new Set(lengths).size, 3);

  // Computed bounds and a range in a variable take the unit after the range, and the rounds restore from the save at
  // every stop. A unit after an unparenthesized range would belong to its end alone.
  for (const [range, expected] of [
    ["(a..=b) s", { start: 1, end: 3, inclusive: true, unit: "s" }],
    ["(a..b + 1) s", { start: 1, end: 4, inclusive: false, unit: "s" }],
    // A range held in a variable takes the unit after its name (owner decision on #512, 2026-10-09).
    ["r s", { start: 1, end: 3, inclusive: true, unit: "s" }],
    ["r minutes", { start: 1, end: 3, inclusive: true, unit: "min" }],
  ] as const) {
    const computed = compileValidPlan(
      `let a = 1\nlet b = 3\nlet r = 1..=3\nlet t = timer(duration: ${range}, async: true, repeat: true)\nwait 1 s\nexit`,
    );
    const started = firstStop(computed).session.view();
    const action = started.backgroundActions.find((candidate) => candidate.kind === "timer");
    assert.ok(action?.kind === "timer", range);
    assert.deepEqual(action.timer.range, expected, range);
  }
  await playContinued(
    'let a = 1\nlet b = 3\nlet n = 0\nlet beat = timer(duration: (a..=b) s, async: true, repeat: true) {\n  n += 1\n}\nwait 7 s\nbeat.stop()\nsay "${n}"\nexit',
    { seed: SEED },
  );
  for (const [source, fix] of [
    ["timer 5..10 s", "timer (5..10) s"],
    ["let a = 1\nlet b = 3\nlet t = timer(duration: a..=b s, async: true)", "duration: (a..=b) s"],
  ] as const) {
    const [diagnostic, ...rest] = compileSource(`${source}\nexit`).diagnostics;
    assert.deepEqual(
      [diagnostic?.code, diagnostic?.message],
      [
        "TSP033",
        `A unit after a range belongs to its end alone. Put the range in parentheses, as in '${fix}'.`,
      ],
      source,
    );
    assert.deepEqual(rest, [], source);
  }
});

test("zero and negative times follow the rule of each consumer", () => {
  // `wait`, a one-shot timer, and pacing take zero, which is immediate.
  for (const source of [
    'wait 0 s\nsay "now"',
    'timer 0 s\nsay "now"',
    'say "first", 0 s\nsay "now"',
  ]) {
    const result = playValid(`${source}\nexit`);
    assert.equal(result.session.view().status, "halted", source);
    assert.deepEqual(result.session.view().backgroundActions, [], source);
  }
  // A one-shot timer of zero expires at once.
  const once = playValid('timer async 0 s { say "expired" }\nwait 1 s\nexit');
  assert.deepEqual(said(once.events), ["expired"]);

  // A known negative time and a zero timeout are compile errors.
  for (const [source, code] of [
    ["wait -1 s", "TSV011"],
    ["timer -1 s", "TSV011"],
    ['say "x", -1 s', "TSV011"],
    ['showButton "Go", timeout: 0 s', "TSV011"],
  ] as const)
    assert.equal(compileSource(`${source}\nexit`).diagnostics[0]?.code, code, source);

  // The same values fail at runtime when they come from the host, so that the compiler cannot see them; each is stored
  // in a place written as a duration, which gets the warning of outside data (V30 §13) and leaves the sign to the run.
  const builtins = { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! };
  for (const source of [
    "let d: duration = dynamic(-1 s)\nwait d",
    "let d: duration = dynamic(-1 s)\ntimer d",
    'let d: duration = dynamic(-1 s)\nsay "x", d',
    "let d: duration = dynamic(0 s)\nlet t = timer(duration: d, async: true, repeat: true)",
    'let d: duration = dynamic(0 s)\nshowButton "Go", timeout: d',
    `let d: duration = dynamic(0 s)\nlet a = ${FORM}, timeout: d, onTimeout: "submit"`,
    'let d: duration = dynamic(-1 s)\nplayAudio(file: "a.mp3", startAt: d)',
  ]) {
    const result = playValid(`${source}\nexit`, { builtins, warnings: ["TSV041"] });
    assert.equal(result.session.view().status, "failed", source);
  }
});

test("a known zero round of a repeating timer is a compile error", () => {
  const source = "let t = timer(duration: 0 s, async: true, repeat: true)\nexit";
  assert.equal(compileSource(source).diagnostics[0]?.code, "TSV011");
});

test("setting a timer's remaining time to zero or less settles its round at once", () => {
  const settled = playValid(
    'let t = timer async 5 s\nt.remaining = -5 s\nsay "${t.state} ${t.remaining}"\nexit',
  );
  assert.deepEqual(said(settled.events), ["finished 0 seconds"]);
});

test("a name after a say mode or skip word stays the text, also when it is a unit word", () => {
  for (const [source, text, presentation] of [
    ['let s = "Hi"\nsay bubble() s, instant', "Hi", "bubble"],
    ['let s = "Hi"\nsay bubble(color: "red") s, instant', "Hi", "bubble"],
    ['let h = "Hi"\nsay prose h, instant', "Hi", "prose"],
    ['let ms = "Hi"\nsay skippable ms, instant', "Hi", "bubble"],
    // A month or a year written out after a value asks for 'calendar', and 'calendar' alone for a unit after it, but
    // after a mode, a skip word, or a speaker either is the text too.
    ['let months = "Hi"\nsay skippable months, instant', "Hi", "bubble"],
    ['let calendar = "Hi"\nsay skippable calendar, instant', "Hi", "bubble"],
    ['let calendar = "Hi"\nsay bubble(color: "red") calendar, instant', "Hi", "bubble"],
    // So in a value that goes on after it, such as a type test.
    [`${DYNAMIC}let ms = dynamic("Hi")\nsay skippable ms is string, instant`, "true", "bubble"],
    [
      `${DYNAMIC}let calendar = dynamic("Hi")\nsay skippable calendar is string, instant`,
      "true",
      "bubble",
    ],
    [
      `${DYNAMIC}let calendar = dynamic("Hi")\nsay bubble(color: "red") calendar is not integer and true, instant`,
      "true",
      "bubble",
    ],
    ['let year = "Hi"\nsay bubble() year, instant', "Hi", "bubble"],
    ['let y = "Hi"\nsay prose y, instant', "Hi", "prose"],
    [
      'speaker narrator { displayName: "Narrator" }\nlet months = "Hi"\nsay as narrator months, instant',
      "Hi",
      "bubble",
    ],
    ['let mo = "Hi"\nlet shown = say unskippable mo, instant', "Hi", "bubble"],
    // Without a mode or skip word before it, the unit belongs to the value, also to a member, an element, or a call
    // named like one.
    ["let n = 3\nsay n s, instant", "3 seconds", "bubble"],
    ["let bubble = { n: 3 }\nsay bubble.n s, instant", "3 seconds", "bubble"],
    ["let skippable = [3]\nsay skippable[0] s, instant", "3 seconds", "bubble"],
    ["function prose(n) {\n  return n\n}\nsay prose(3) s, instant", "3 seconds", "bubble"],
    ["function f {\n  return 2\n}\nsay f() min, instant", "2 minutes", "bubble"],
  ] as const) {
    const result = playValid(`${source}\nexit`);
    const shown = result.events.flatMap((event) => (event.kind === "say" ? [event] : []));
    assert.deepEqual(
      shown.map((event) => [event.text, event.presentation?.kind]),
      [[text, presentation]],
      source,
    );
  }
});

test("a call named like a skip word runs as a call before its unit", () => {
  const result = playValid(
    'function unskippable(n) {\n  say "called", instant\n  return n + 1\n}\nsay unskippable(3) s, instant\nexit',
  );
  assert.deepEqual(said(result.events), ["called", "4 seconds"]);
});

test("a wait takes a range with a unit like a hidden timer, drawn once in whole seconds", async () => {
  const seed = (index: number): number => Math.imul(index, 0x9e37_79b9) >>> 0 || 1;
  const written = new Set<number | null>();
  for (let index = 1; index <= 40; index += 1) {
    const deadline = delayDeadline("wait (5..=7) s\nexit", seed(index));
    written.add(deadline);
    // One draw, as `randomInteger` makes it, also for a range in a variable.
    assert.equal(delayDeadline("let r = 5..=7\nwait r s\nexit", seed(index)), deadline);
    assert.equal(
      delayDeadline("let drawn = randomInteger(5..=7)\nwait drawn s\nexit", seed(index)),
      deadline,
    );
  }
  assert.deepEqual([...written].sort(), [5_000, 6_000, 7_000]);
  const hidden = playValid("wait (5..7) s\nexit").session.view().foregroundAction;
  assert.ok(hidden?.kind === "delay" && hidden.display === "hidden");
  await playContinued('let n = 0\nwait (1..=3) s\nn += 1\nwait (n..n + 2) s\nsay "done"\nexit', {
    seed: SEED,
  });

  for (const [source, code, fix] of [
    ["wait 1..3 s", "TSP033", "Put the range in parentheses, as in 'wait (1..3) s'."],
    ["wait 1..3", "TSV043", "Give the range a unit, such as 'wait (1..3) s'."],
    [
      "wait (1.5..3) s",
      "TSV010",
      "A wait needs a range of whole numbers, but its start is a number. Round the bounds with the floor, round or ceil function first.",
    ],
  ] as const) {
    const [diagnostic, ...rest] = compileSource(`${source}\nexit`).diagnostics;
    assert.equal(diagnostic?.code, code, source);
    assert.ok(diagnostic.message.includes(fix), `${source}: ${diagnostic.message}`);
    assert.deepEqual(rest, [], source);
  }
  const negative = playValid(`${DYNAMIC}let r = dynamic(-2..3)\nwait r s\nexit`);
  assert.equal(
    negative.failure?.message,
    "A wait range must not start below 0, but this range is -2..3.",
  );
});

test("a wait or timer range takes any exact unit and draws whole units of it", async () => {
  const seed = (index: number): number => Math.imul(index, 0x9e37_79b9) >>> 0 || 1;
  for (const [unit, milliseconds] of [
    ["ms", 1],
    ["min", 60_000],
    ["hours", 3_600_000],
    ["days", 86_400_000],
  ] as const) {
    // A wait or timer in days gets warning TSV061.
    const warnings = unit === "days" ? ["TSV061"] : [];
    for (const command of ["wait", "timer"]) {
      const drawn = new Set<number | null>();
      for (let index = 1; index <= 40; index += 1) {
        const deadline = delayDeadline(`${command} (2..=4) ${unit}\nexit`, seed(index), warnings);
        drawn.add(deadline);
        // One draw, as `randomInteger` makes it.
        assert.equal(
          delayDeadline(`${command} randomInteger(2..=4) ${unit}\nexit`, seed(index), warnings),
          deadline,
          `${command} ${unit}`,
        );
      }
      assert.deepEqual(
        [...drawn].sort((a, b) => a! - b!),
        [2, 3, 4].map((count) => count * milliseconds),
        `${command} ${unit}`,
      );
    }
  }

  // A repeating timer draws each round in its unit.
  const plan = compileValidPlan(
    "let rounds = []\nlet r = 1..=3\nlet beat = timer(duration: r min, async: true, repeat: true) {\n  rounds.add(beat.elapsed)\n}\nwait 1 h\nbeat.stop()\nexit",
  );
  const { session } = firstStop(plan, { seed: 7 });
  session.observeTime(3_600_000);
  session.run();
  const rounds = session
    .inspectState()
    .chain[0]?.bindings.find(({ name }) => name === "rounds")?.value;
  assert.ok(typeof rounds === "object" && rounds !== null && rounds.kind === "list");
  const ends = rounds.items.map((item) =>
    typeof item === "object" && item !== null && item.kind === "duration" ? item.milliseconds : -1,
  );
  const lengths = ends.map((end, index) => end - (index === 0 ? 0 : ends[index - 1]!));
  assert.ok(lengths.length >= 20, `${lengths.length} rounds`);
  assert.ok(
    lengths.every((length) => [60_000, 120_000, 180_000].includes(length)),
    `${lengths}`,
  );

  // Every draw restores from the save at every stop.
  await playContinued(
    'let n = 0\nlet beat = timer(duration: (1..=4) h, async: true, repeat: true) {\n  n += 1\n}\nwait (100..500) ms\nwait (1..3) min\ntimer (1..=4) h\nwait (1..=2) h\ntimer (100..=300) ms\nbeat.stop()\nsay "${n}"\nexit',
    { seed: SEED },
  );

  // A calendar unit after a range is refused like any calendar duration.
  const calendar =
    "but this is a calendar duration. A calendar day or month has no fixed length. Use a fixed length such as '1 day' or '24 h'.";
  for (const [source, rule] of [
    ["wait 3 calendar days", "A wait takes a duration"],
    ["wait (1..3) calendar days", "A wait takes a duration"],
    ["let r = 1..3\nwait r calendar days", "A wait takes a duration"],
    ["timer (1..3) calendar weeks", "A timer takes a duration"],
    ["let t = timer(duration: (1..3) calendar months, async: true)", "A timer takes a duration"],
  ] as const) {
    const [diagnostic, ...rest] = compileSource(`${source}\nexit`).diagnostics;
    assert.deepEqual(
      [diagnostic?.code, diagnostic?.message],
      ["TSV043", `${rule}, ${calendar}`],
      source,
    );
    assert.deepEqual(rest, [], source);
  }
});

test("a calendar unit follows a name, a call, or parentheses like an exact unit", () => {
  const result = playValid(
    'let n = 2\nfunction f {\n  return 3\n}\nsay "${n calendar months} ${f() calendar days} ${(n + 1) calendar years}", instant\nexit',
  );
  assert.deepEqual(said(result.events), ["2 calendar months 3 calendar days 3 calendar years"]);
  for (const [source, message] of [
    [
      "let d = 2 s\nlet x = d calendar days",
      "A unit follows a number, but this is a duration. Remove the 'calendar d' after it.",
    ],
    [
      "let n = 3\nwait n calendar days",
      "A wait takes a duration, but this is a calendar duration. A calendar day or month has no fixed length. Use a fixed length such as '1 day' or '24 h'.",
    ],
  ] as const) {
    const [diagnostic, ...rest] = compileSource(`${source}\nexit`).diagnostics;
    assert.deepEqual([diagnostic?.code, diagnostic?.message], ["TSV043", message], source);
    assert.deepEqual(rest, [], source);
  }
  // A known amount is checked like a literal: whole calendar days or months, and a representable duration.
  for (const [source, code, message] of [
    [
      "let d = (1.5) calendar days",
      "TSV043",
      "1.5 calendar days is not a whole number of days. Use whole calendar days, or exact hours such as '36 h'.",
    ],
    [
      "let d = (1 / 2) calendar months",
      "TSV043",
      "0.5 calendar months is not a whole number of months. Use whole calendar months.",
    ],
    [
      "let d = (1 day / 2 days) calendar days",
      "TSV043",
      "0.5 calendar days is not a whole number of days. Use whole calendar days, or exact hours such as '12 h'.",
    ],
    [
      "let d = (1e306) h",
      "TSV050",
      "This calculation gives a duration too long to represent. Use a shorter duration.",
    ],
  ] as const) {
    const [diagnostic, ...rest] = compileSource(`${source}\nexit`).diagnostics;
    assert.deepEqual([diagnostic?.code, diagnostic?.message], [code, message], source);
    assert.deepEqual(rest, [], source);
  }
  assert.deepEqual(
    said(
      playValid('say "${(0.5) calendar years} ${(1 day / 2 days) calendar years}", instant\nexit')
        .events,
    ),
    ["6 calendar months 6 calendar months"],
  );
  // An amount the compiler cannot see fails when it is given the unit, and a wait never measures a calendar duration.
  for (const [source, code, message] of [
    [
      "let n = dynamic(1.5)\nlet d = n calendar days",
      "TSR009",
      "1.5 calendar days is not a whole number of days. Use a whole number before the 'calendar d'.",
    ],
    [
      "let d = dynamic(3 calendar days)\nwait d",
      "TSR065",
      "'wait' needs a duration such as '30 s', not a calendar duration. A calendar day or month has no fixed length. Use a fixed length such as '1 day' or '24 h'.",
    ],
  ] as const) {
    const failure = playValid(`${DYNAMIC}${source}\nexit`).failure;
    assert.deepEqual([failure?.code, failure?.message], [code, message], source);
  }
});

test("a calendar or angle unit with capitals is read as the unit, and its error names the unit in lowercase", () => {
  const messages = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map(({ message }) => message);
  const capitals = (word: string) => `'${word}' is not a unit. Units are written in lowercase.`;
  const spellings = (name: string) => [
    ...new Set([name[0]!.toUpperCase() + name.slice(1), name.toUpperCase()]),
  ];
  // After 'calendar', every calendar unit name: the unit in lowercase is shown where the statement has no other error, and
  // an error that the unit in lowercase would still give, as in a wait, is its own.
  for (const name of CALENDAR_DURATION_UNIT_NAMES.keys()) {
    for (const word of spellings(name)) {
      const source = `let d = 2 calendar ${word}`;
      assert.deepEqual(messages(source), [`${capitals(word)} Write '${name}'.`], source);
    }
    assert.deepEqual(messages(`let d = 2 calendar ${name}`), [], name);
  }
  assert.deepEqual(messages("wait 2 calendar Months"), [`${capitals("Months")} Write 'months'.`]);
  assert.deepEqual(
    compileSource("wait 2 calendar months\nexit").diagnostics.map(({ code }) => code),
    ["TSV043"],
  );
  assert.deepEqual(messages("let d = [2 calendar Months, 1"), [
    capitals("Months"),
    "Expected ']' after the list literal.",
  ]);
  // Every angle unit name after a number, at places that take an angle, and after a name, which keeps the words.
  const withUnit = new Set<string>();
  for (const [name, unit] of ANGLE_UNIT_NAMES)
    for (const word of spellings(name))
      for (const [amount, place] of [
        ["90", "let a = #"],
        ["90", "say sin(#)"],
        ["n", "let a = #"],
      ] as const) {
        const source = `let n = 90\n${place.replace("#", `${amount} ${word}`)}`;
        const named = amount === "n";
        assert.deepEqual(
          messages(source),
          [
            `${capitals(word)} For ${unit === "deg" ? "degrees" : "radians"}, ${named ? `use the unit ${unit}` : `write '${amount} ${unit}'`}. The units of an angle are deg and rad.`,
          ],
          source,
        );
        const fixed = source.replace(word, unit);
        if (withUnit.has(fixed)) continue;
        withUnit.add(fixed);
        assert.deepEqual(messages(fixed), [], source);
      }
  // A name that is such a word stays the text after a say mode or skip word, as a name that is a unit does.
  for (const word of ["Months", "MO", "DEG", "Rad"])
    assert.deepEqual(
      messages(`let ${word} = "x"\nsay skippable ${word}\nsay bubble ${word}`),
      [],
      word,
    );
});

/** A deciding source of #4130 and what each compile route and engine gives for it. */
interface WholeRow {
  readonly source: string;
  readonly codes?: readonly string[];
  readonly messages?: readonly string[];
  /** A text no message holds. */
  readonly absent?: string;
  readonly said?: readonly string[];
  readonly deadlines?: readonly number[];
}

/**
 * Checks `row`'s codes and texts on the compiler, then plays the plan's generated code, letting scene time reach each
 * foreground delay's deadline.
 */
async function assertWholeEverywhere(row: WholeRow): Promise<void> {
  const { source } = row;
  const compiled = compileSource(`${source}\nexit`);
  assert.deepEqual(
    compiled.diagnostics.map(({ code }) => code),
    row.codes ?? [],
    source,
  );
  const messages = compiled.diagnostics.map(({ message }) => message);
  for (const text of row.messages ?? [])
    assert.ok(
      messages.some((message) => message.includes(text)),
      `${source}: ${messages.join(" | ")}`,
    );
  if (row.absent !== undefined)
    assert.ok(
      !messages.some((message) => message.includes(row.absent!)),
      `${source}: ${messages.join(" | ")}`,
    );
  if (row.said === undefined && row.deadlines === undefined) return;
  const plan = compiled.plan!;
  const fresh = { seed: 1, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
  const session = createFreshGeneratedSession(
    await loadPlay(plan, generateJavaScript(plan)),
    fresh,
  );
  const deadlineOf = () => session.inspectState().state.foregroundAction;
  const texts = said(session.run().events);
  const deadlines: number[] = [];
  for (
    let at = deadlineOf();
    session.view().status === "waiting" && at?.kind === "delay";
    at = deadlineOf()
  ) {
    deadlines.push(at.deadlineMs);
    texts.push(
      ...said(session.observeTime(at.deadlineMs, []).events),
      ...said(session.run().events),
    );
  }
  assert.deepEqual(
    { said: texts, deadlines, status: session.view().status },
    { said: row.said ?? [], deadlines: row.deadlines ?? [], status: "halted" },
    source,
  );
}

test("a duration is made a whole number of milliseconds, a half away from zero as stored (#4130)", async () => {
  for (const row of [
    { source: "say 2.01 s == 2010 ms, instant", said: ["true"] },
    { source: "let pause = 2.01\nsay pause s == 2010 ms, instant", said: ["true"] },
    { source: "say (1 s / 3) * 3 == 999 ms, instant", said: ["true"] },
    // (0.5005 s is stored as 500.49999999999994 ms)
    {
      source: 'say "${0.5 ms} ${-0.5 ms} ${0.5005 s}", instant',
      said: ["1 millisecond -1 millisecond 500 milliseconds"],
    },
    { source: "wait (3 ms * 0.5)", deadlines: [2] },
    { source: "wait (2 ms + (-1 ms) / 2)", deadlines: [1] },
    { source: 'wait 0.4 ms\nsay "done", instant', said: ["done"] },
    // (a calendar duration's exact offset too: a quarter millisecond is none, so the date moves by whole days)
    {
      source:
        'let day = toDate("2026-01-02")\nsay (day + ((4 calendar days + 1 ms) / 4)).toISO(), instant',
      // #6425: '+' and '/' warn that they may not take these values.
      codes: ["TSV043", "TSV043"],
      said: ["2026-01-03"],
    },
  ])
    await assertWholeEverywhere(row);
});

test("a written amount is checked for its sign as written, and one made zero where zero is refused says so (#4130)", async () => {
  const rounds = "which rounds to 0 seconds";
  for (const row of [
    { source: "wait -0.4 ms", codes: ["TSV011"], messages: ["but this is -0.4 milliseconds."] },
    { source: "wait -((0.4 ms))", codes: ["TSV011"], messages: ["but this is -0.4 milliseconds."] },
    { source: "wait -(-(0.4 ms))" },
    { source: 'say "x", -0.4 ms', codes: ["TSV011"], messages: ["but this is -0.4 milliseconds."] },
    {
      source: "wait -0.0004 ms",
      codes: ["TSV011"],
      messages: ["but this is -0.0004 milliseconds."],
    },
    {
      source: 'playAudio(file: "b.mp3", startAt: -0.4 ms)',
      codes: ["TSV036"],
      messages: ["but this is -0.4 milliseconds."],
    },
    { source: "let x = -0.4\nwait x ms", codes: ["TSV011"], messages: ["but this is -0.4."] },
    {
      source: "let x = -2\nwait x s",
      codes: ["TSV011"],
      messages: ["but this is -2."],
      absent: rounds,
    },
    {
      source: "timer(duration: 0.4 ms, async: true, repeat: true)\nwait 1 ms",
      codes: ["TSV011"],
      messages: [`but this round can be 0.4 milliseconds, ${rounds}.`],
    },
    {
      source: "let x = 0.4\ntimer(duration: x ms, async: true, repeat: true)\nwait 1 ms",
      codes: ["TSV011"],
      messages: [`but this round can be 0.4 milliseconds, ${rounds}.`],
    },
    {
      source: 'showButton "Go", timeout: 0.4 ms',
      codes: ["TSV011"],
      messages: [`but this is 0.4 milliseconds, ${rounds}.`],
    },
    // (an amount under the half that three significant digits would show at it is shown in full)
    {
      source: 'showButton "Go", timeout: 0.49999999999999994 ms',
      codes: ["TSV011"],
      messages: [`but this is 0.49999999999999994 milliseconds, ${rounds}.`],
    },
    // (a unit after a name is a calculation: its duration is made before the check, as when the script runs)
    {
      source: 'let x = 0.4\nshowButton "Go", timeout: x ms',
      codes: ["TSV011"],
      messages: ["but this is 0 seconds."],
    },
    {
      source: 'playAudio(file: "b.mp3", repeat: 0.4 ms)',
      codes: ["TSV036"],
      messages: [`but this is 0.4 milliseconds, ${rounds}.`],
    },
    {
      source: 'playAudio(file: "b.mp3", startAt: 0.1 ms, endAt: 0.3 ms)',
      codes: ["TSV036"],
      messages: [`endAt is 0.3 milliseconds, ${rounds}`, `startAt is 0.1 milliseconds, ${rounds}`],
    },
  ])
    await assertWholeEverywhere(row);
});

test("only a duration's makers give it an amount: a record may copy a made one, not hold a new one (#4130)", () => {
  const made = wholeDuration(1);
  const records: (StoredDuration | StoredCalendarDuration)[] = [
    made,
    { ...made },
    calendarDuration({ months: 0, days: 1, milliseconds: 0.4 }),
    // @ts-expect-error -- an exact duration's literal holds an amount no maker made
    { kind: "duration", milliseconds: 0.4 },
    // @ts-expect-error -- so does a calendar duration's
    { kind: "calendarDuration", months: 0, days: 1, milliseconds: 0.4 },
    // @ts-expect-error -- a spread that replaces the amount holds a new one
    { ...made, milliseconds: 0.4 },
  ];
  // The type check alone checks these forms.
  void records;
});
