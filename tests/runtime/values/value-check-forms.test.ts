import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { FINISH_NEVER_RUNS_MESSAGE } from "../../../src/handle-rules.js";
import { timerRecord } from "../../../src/runtime/operations/timer-lifecycle.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { PARKED_SENTENCE } from "../../../src/type-inference/core/check-result/parked-faults.js";
import { playValid, type PlayOptions } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The compiler checks every value rule, so one problem gets one code and one text in every form of the source, the
// runtime gives the same rule's text where the compiler cannot know the value, and no value problem waits for another
// error to be fixed (IMPLEMENTATION-AND-REVIEW.md, "One home for each language rule").

const PICK = "function pick(value) {\n    return value\n}\n";

/** What a problem's text ends with in a function no one calls, where it is a warning (ADR 0021 rule 1.11). */
const PARKED = ` ${PARKED_SENTENCE}`;

/** A host function that gives back its argument, so `pick(...)` gives a value that comes from the host. */
function host(warnings: readonly string[]): PlayOptions {
  return { builtins: { pick: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

const CLOCK = "let clock = timer async 1 s\n";
const FINISH = '{\n    finish {\n        say "x"\n    }\n}';
const REPEATING = "let t = timer(duration: 5 s, async: true, repeat: true)\n";
const ZERO_ROUND =
  "A repeating timer needs every round to last longer than zero, but this round can be 0 seconds. Use a duration of at least 1 second.";

function diagnostics(source: string): (readonly [string, string, string])[] {
  return compileSource(`${source}\nexit`).diagnostics.map(({ code, message, span }) => [
    code,
    message,
    source.slice(span.start.offset, span.end.offset),
  ]);
}

/** `source`'s diagnostics, each as its severity and code. */
function severities(source: string): string[] {
  return compileSource(`${source}\nexit`).diagnostics.map(
    ({ severity, code }) => `${severity} ${code}`,
  );
}

function failure(source: string, options: PlayOptions = {}): readonly [string, string] | null {
  const fault = playValid(`${source}\nexit`, options).failure;
  return fault === null ? null : [fault.code, fault.message];
}

/**
 * The forms held under an issue, by what holds them: V30's compile error that the route gives as a plan stopped when
 * the script runs, with a warning, or as a refusal; a number with a duration (V30 §27) that it gives another code.
 */
const HOLDS = {
  round: {
    issue: 6848,
    title:
      "a repeating timer's round or an askForm timeout the compiler can compute has the one code and text of its rule",
  },
  repeatDuration: {
    issue: 6466,
    title:
      "a timer's repeatDuration the compiler can compute has the one code and text of its rule",
  },
  refused: {
    issue: 2720,
    title:
      "a value V30 calls wrong where the route refuses its operand has the one code and text of its rule",
  },
  index: {
    issue: 3746,
    title: "a list index the compiler can prove negative has the one code and text of its rule",
  },
  key: {
    issue: 6847,
    title: "a storage key that a sign makes a number has the one code and text of its rule",
  },
  unit: { issue: 6850, title: "a duration with a number has its own code in every form" },
  union: {
    issue: 6140,
    title: "a duration with a number has its own code where a written union may hold the number",
  },
} as const;
type Hold = keyof typeof HOLDS;

/**
 * A rule's forms, each with the one problem at `subject`, and what holds it; its code and text (one text, or one that
 * names the subject); and the runtime failure of a form the compiler cannot know, where the runtime checks the rule,
 * played with its options, and what holds it.
 */
type Family = readonly [
  forms: readonly (readonly [source: string, subject: string, hold?: Hold])[],
  code: string,
  message: string | ((subject: string) => string),
  runtime:
    | readonly [source: string, code: string, message: string, options?: PlayOptions, hold?: Hold]
    | null,
];

/** Checks `families`' forms and runtime failures that `hold` (a key of `HOLDS`) holds, or those nothing holds. */
function checkFamilies(families: readonly Family[], hold?: string): void {
  for (const [forms, code, message, runtime] of families) {
    for (const [source, subject, formHold] of forms) {
      if (formHold !== hold) continue;
      assert.deepEqual(
        diagnostics(source),
        [[code, typeof message === "string" ? message : message(subject), subject]],
        source,
      );
    }
    if (runtime === null || runtime[4] !== hold) continue;
    const [source, runtimeCode, runtimeMessage, options] = runtime;
    assert.deepEqual(failure(source, options), [runtimeCode, runtimeMessage], source);
  }
}

const NO_MISSING = "Timer handles have no property 'missing'.";
const ELAPSED =
  "Timer handle property 'elapsed' cannot be assigned. You can assign remaining, display, or repeatDuration.";
const DISPLAY = 'Timer display must be "visible", "mystery", or "hidden", but this is "big".';

test("a range, handle member, or media position problem has one code and its text in every written form, and is checked when the script runs where the compiler cannot see it", () => {
  checkFamilies([
    [
      [
        ["say randomInteger(1.5..=3)", "1.5"],
        ["say randomInteger((1.5..=3))", "1.5"],
        ["let low = 1.5\nsay randomInteger(low..=3)", "low"],
        [
          "function draw(low: number) {\n    return randomInteger(low..=3)\n}\nsay draw(1.5)",
          "low",
        ],
      ],
      "TSV010",
      (subject) =>
        `randomInteger(range) needs a range of whole numbers, but '${subject}' is a number that can have decimals. Round the number with the floor, round or ceil function first.`,
      // Its runtime form is control-flow-runtime's invalid random built-in arguments test.
      null,
    ],
    [
      [
        ["for i in 1.5..=3 {\n}", "1.5"],
        ["for i in (1.5..=3) {\n}", "1.5"],
      ],
      "TSV010",
      (subject) =>
        `A 'for' loop needs a range of whole numbers, but '${subject}' is a number that can have decimals. Round the number with the floor, round or ceil function first.`,
      [
        "for i in pick(1.5)..=3 {\n}",
        "TSR045",
        "A 'for' loop needs a range of whole numbers, but this range is 1.5..=3. Round the bounds with the floor, round or ceil function first.",
        host(["TSV010"]),
      ],
    ],
    [
      [
        ['for i in "a"..3 {\n}', '"a"'],
        ['for i in ("a")..3 {\n}', '"a"'],
      ],
      "TSV010",
      (subject) =>
        `A 'for' loop needs a range of whole numbers, but '${subject}' is text (string). Use a whole number here.`,
      [
        'for i in pick("a")..3 {\n}',
        "TSR027",
        `A range needs a number as its start, but this is text (string) "a". Use a number instead.`,
        host(["TSV010"]),
      ],
    ],
    [
      [['for i in "3"..5 {\n}', '"3"']],
      "TSV010",
      (subject) =>
        `A 'for' loop needs a range of whole numbers, but '${subject}' is text (string). Use a whole number here.`,
      [
        'for i in pick("3")..5 {\n}',
        "TSR027",
        `A range needs a number as its start, but this is text (string) "3". Convert the text with the toNumber function.`,
        host(["TSV010"]),
      ],
    ],
    [
      // A name that says "duration" is still a range bound, which takes a number.
      [["let durationValue = 1 calendar day\nfor i in durationValue..3 {\n}", "durationValue"]],
      "TSV010",
      (subject) =>
        `A 'for' loop needs a range of whole numbers, but '${subject}' is a calendar duration. Use a whole number here.`,
      [
        "let durationValue = pick(1 calendar day)\nfor i in durationValue..3 {\n}",
        "TSR027",
        "'durationValue..3' needs a number for 'durationValue', but this is 1 calendar day. Use a number instead.",
        host(["TSV010"]),
      ],
    ],
    [
      [["let durationValue = 1 calendar day\nfor i in 1..durationValue {\n}", "durationValue"]],
      "TSV010",
      (subject) =>
        `A 'for' loop needs a range of whole numbers, but '${subject}' is a calendar duration. Use a whole number here.`,
      [
        "let durationValue = pick(1 calendar day)\nfor i in 1..durationValue {\n}",
        "TSR027",
        "'1..durationValue' needs a number for 'durationValue', but this is 1 calendar day. Use a number instead.",
        host(["TSV010"]),
      ],
    ],
    [
      [
        ['let low = "a"\nsay randomInteger(low..=3)', "low"],
        ['let low = "a"\nsay randomInteger((low)..=3)', "low"],
      ],
      "TSV010",
      (subject) =>
        `randomInteger(range) needs a range of whole numbers, but '${subject}' is text (string). Use a whole number here.`,
      [
        'let low = pick("a")\nsay randomInteger(low..=3)',
        "TSR027",
        `'low..=3' needs a number for 'low', but this is text (string) "a". Use a number instead.`,
        host(["TSV010"]),
      ],
    ],
    [
      [
        ["wait (3..=1) s", "3..=1"],
        ["wait ((3..=1)) s", "3..=1"],
      ],
      "TSV010",
      "A wait needs a range that holds at least one whole number, but 3..=1 holds none. Check that the range is not empty first.",
      [
        "let high = pick(3)\nwait (high..=1) s",
        "TSR041",
        "A wait needs a range that holds at least one whole number, but 3..=1 holds none. Check that the range is not empty first.",
        host([]),
      ],
    ],
    [
      [
        ["wait (-1..=3) s", "-1..=3"],
        ["wait ((0 - 1)..=3) s", "(0 - 1)..=3"],
        ["let low = -1\nwait (low..=3) s", "low..=3"],
      ],
      "TSV010",
      "A wait range must not start below 0, but this range is -1..=3.",
      [
        "let low = pick(-1)\nwait (low..=3) s",
        "TSR050",
        "A wait range must not start below 0, but this range is -1..=3.",
        host([]),
      ],
    ],
    [
      [
        [`${CLOCK}clock.clear()`, "clock.clear()"],
        [`${CLOCK}let alias = clock\nalias.clear()`, "alias.clear()"],
      ],
      "TSV034",
      "Timer handles have no method 'clear'. Use pause(), resume(), or stop().",
      // (a parameter two calls give a list and a timer: the read warns, the run checks, V30 §13)
      [
        `${CLOCK}function f(v) {\n    v.clear()\n}\nf([1])\nf(clock)`,
        "TSR016",
        "Timer handles have no method 'clear'. Use pause(), resume(), or stop().",
        { warnings: ["TSV034"] },
      ],
    ],
    [
      [
        ['playAudio(file: "a.mp3", startAt: -1 s)', "-1 s"],
        ['playAudio(file: "a.mp3", startAt: (-1 s))', "(-1 s)"],
      ],
      "TSV036",
      "Media startAt must be a duration of at least 0 seconds, but this is -1 second.",
      null,
    ],
  ]);
  // Where every written form of a rule is held below, a form the compiler cannot see fails when it runs: a host value,
  // or a helper that an object with the property reaches too.
  for (const [source, code, message, options] of [
    [
      "let high = pick(3)\nsay randomInteger(high..=1)",
      "TSR041",
      "randomInteger(range) needs a range that holds at least one whole number, but 3..=1 holds none. Check that the range is not empty first.",
      host(["TSV010"]),
    ],
    [
      "let low = pick(0)\nlet t = timer(duration: (low..=3) s, async: true, repeat: true)",
      "TSR050",
      "A repeating timer needs every round to last longer than zero, but this range can draw 0 seconds. Start the range at 1 or more.",
      host([]),
    ],
    [
      `function show(x) {\n    say x.missing\n}\n${CLOCK}show({ missing: "a" })\nshow(clock)`,
      "TSR017",
      NO_MISSING,
      { warnings: ["TSV043"] },
    ],
    [`${CLOCK}clock.display = pick("big")`, "TSV034", DISPLAY, host(["TSV041"])],
  ] as const) {
    assert.deepEqual(failure(source, options), [code, message], source);
  }
  // A wait or a repeating timer whose bounds are not both written as numbers compiles with no diagnostic (failure()
  // states none) and is checked when it runs (V30 §6, §27).
  for (const [source, code, message] of [
    [
      "let high = 3\nwait (high..=1) s",
      "TSR041",
      "A wait needs a range that holds at least one whole number, but 3..=1 holds none. Check that the range is not empty first.",
    ],
    [
      "let t = timer(duration: (0..=3) s, async: true, repeat: true)",
      "TSR050",
      "A repeating timer needs every round to last longer than zero, but this range can draw 0 seconds. Start the range at 1 or more.",
    ],
    [
      "let low = 0\nlet t = timer(duration: (low..=3) s, async: true, repeat: true)",
      "TSR050",
      "A repeating timer needs every round to last longer than zero, but this range can draw 0 seconds. Start the range at 1 or more.",
    ],
  ] as const) {
    assert.deepEqual(failure(source), [code, message], source);
  }
  // A typed handle parameter of a function no run calls warns of a member it lacks (ADR 0021 rule 1.11).
  for (const [source, code] of [
    ["function show(t: timer) {\n    say t.missing\n}", "TSV034"],
    ["function show(m: media) {\n    say m.missing\n}", "TSV037"],
  ] as const)
    assert.deepEqual(severities(source), [`warning ${code}`], source);
});

/** An empty draw: it compiles with `warnings` and stops when it runs (V30 §6). */
function emptyDraw(source: string, warnings: readonly string[]): void {
  assert.deepEqual(failure(source, { warnings }), [
    "TSR041",
    "randomInteger(range) needs a range that holds at least one whole number, but 3..=1 holds none. Check that the range is not empty first.",
  ]);
}

test("a draw from 3..=1, whose bounds are written as numbers, warns and stops when it runs", () => {
  emptyDraw("say randomInteger(3..=1)", ["TSV046"]);
});

test("a draw from (3..=1) in parentheses warns and stops when it runs", () => {
  emptyDraw("say randomInteger((3..=1))", ["TSV046"]);
});

test("a draw from 3..=(2 - 1), a computed bound, stops when it runs", () => {
  emptyDraw("say randomInteger(3..=(2 - 1))", []);
});

test("a draw from high..=1 with a variable bound stops when it runs", () => {
  emptyDraw("let high = 3\nsay randomInteger(high..=1)", []);
});

/** A form held from its family: `source`'s one diagnostic is the error `code` with `message` at `subject`; no plan. */
function held(source: string, code: string, message: string, subject: string): void {
  const { diagnostics, plan } = compileSource(`${source}\nexit`);
  assert.deepEqual(
    diagnostics.map((found) => [
      `${found.severity} ${found.code}`,
      found.message,
      source.slice(found.span.start.offset, found.span.end.offset),
    ]),
    [[`error ${code}`, message, subject]],
    source,
  );
  assert.equal(plan, null, source);
}

test("a timer's property it does not have is a compile error", () => {
  held(`${CLOCK}say clock.missing`, "TSV034", NO_MISSING, "clock.missing");
});

test("a timer's property it does not have is a compile error in parentheses", () => {
  held(`${CLOCK}say (clock).missing`, "TSV034", NO_MISSING, "(clock).missing");
});

test("a timer's property it does not have is a compile error through a copy of the handle", () => {
  held(`${CLOCK}let alias = clock\nsay alias.missing`, "TSV034", NO_MISSING, "alias.missing");
});

test("a timer's property it does not have is a compile error through a list of the handle", () => {
  held(
    `${CLOCK}let clocks = [clock]\nsay clocks[0].missing`,
    "TSV034",
    NO_MISSING,
    "clocks[0].missing",
  );
});

test("a timer's method it does not have is a compile error through a handle the script's function hands back", () => {
  held(
    `${PICK}${CLOCK}pick(clock).clear()`,
    "TSV034",
    "Timer handles have no method 'clear'. Use pause(), resume(), or stop().",
    "pick(clock).clear()",
  );
});

const PAUSE = "pause() takes no arguments, received 1.";

test("a timer's pause with an argument is a compile error", () => {
  held(`${CLOCK}clock.pause(1)`, "TSV034", PAUSE, "pause");
});

test("a timer's pause with an argument is a compile error through a copy of the handle", () => {
  held(`${CLOCK}let alias = clock\nalias.pause(1)`, "TSV034", PAUSE, "pause");
});

test("a store to a timer's elapsed, which can only be read, is a compile error", () => {
  held(`${CLOCK}clock.elapsed = 1 s`, "TSV034", ELAPSED, "clock.elapsed");
});

test("a store to a timer's elapsed is a compile error through a copy of the handle", () => {
  held(`${CLOCK}let alias = clock\nalias.elapsed = 1 s`, "TSV034", ELAPSED, "alias.elapsed");
});

test("a timer's display given a word it does not take is a compile error", () => {
  held(`${CLOCK}clock.display = "big"`, "TSV034", DISPLAY, '"big"');
});

test("a timer's display given a word it does not take is a compile error through a copy of the handle", () => {
  held(`${CLOCK}let alias = clock\nalias.display = "big"`, "TSV034", DISPLAY, '"big"');
});

const MEDIA = 'let m = playAudio async "a.mp3"\n';

test("a media handle's property it does not have is a compile error", () => {
  held(`${MEDIA}say m.missing`, "TSV037", "Media handles have no property 'missing'.", "m.missing");
});

test("a media handle's property it does not have is a compile error through a copy of the handle", () => {
  held(
    `${MEDIA}let alias = m\nsay alias.missing`,
    "TSV037",
    "Media handles have no property 'missing'.",
    "alias.missing",
  );
});

test("a media volume above 1 is a compile error", () => {
  held(
    `${MEDIA}m.volume = 2`,
    "TSV037",
    "Media volume must be a number from 0 through 1, but this is 2.",
    "2",
  );
});

test("a media volume above 1 that the compiler computes is a compile error through a copy of the handle", () => {
  held(
    `${MEDIA}let alias = m\nalias.volume = 1 + 1`,
    "TSV037",
    "Media volume must be a number from 0 through 1, but this is 2.",
    "1 + 1",
  );
});

const CAMERA = "Camera views have no property 'missing'. Use the placement property.";

test("a camera view's property it does not have is a compile error", () => {
  held("let view = showCamera stage\nsay view.missing", "TSV059", CAMERA, "view.missing");
});

test("a camera view's property it does not have is a compile error through a copy of the view", () => {
  held(
    "let view = showCamera stage\nlet alias = view\nsay alias.missing",
    "TSV059",
    CAMERA,
    "alias.missing",
  );
});

/**
 * The families of the length, count, file, repeat, index, loop source, key, colour and presentation rules; a runtime
 * failure that a value the script writes would show the compiler takes that value from the host (`host`).
 */
function lengthFamilies(): readonly Family[] {
  const playing = 'playAudio(file: "a.mp3", ';
  const timeout = "Remove the timeout to wait for the click without a time limit.";
  const form = 'let a = askForm "Q", fields: { rope: false }, ';
  const formTimeout = "Remove 'timeout:' and 'onTimeout:' to wait without a time limit.";
  return [
    [
      [
        ["wait -1 s", "-1 s"],
        ["wait (-1 s)", "(-1 s)"],
        ["wait ((1 - 2) s)", "((1 - 2) s)"],
        ["let d = -1 s\nwait d", "d"],
      ],
      "TSV011",
      "Wait duration must not be negative, but this is -1 second.",
      [
        "let d: duration = pick(-1 s)\nwait d",
        "TSR050",
        "Wait duration must not be negative, but this is -1 second.",
        host(["TSV041"]),
      ],
    ],
    [
      [
        ["wait (1 - 2) s", "(1 - 2)"],
        ["wait (-1) s", "(-1)"],
        ["let n = -1\nwait n s", "n"],
      ],
      "TSV011",
      "Wait duration must not be negative, but this is -1.",
      [
        "let n: number = pick(-1)\nwait n s",
        "TSR050",
        "Wait duration must not be negative, but this is -1.",
        host(["TSV041"]),
      ],
    ],
    [
      [
        ["let t = timer(duration: 0 s, async: true, repeat: true)", "0 s", "round"],
        ["let t = timer(duration: ((1 - 1) s), async: true, repeat: true)", "((1 - 1) s)", "round"],
        ["let d = 0 s\nlet t = timer(duration: d, async: true, repeat: true)", "d", "round"],
      ],
      "TSV011",
      "A repeating timer needs every round to last longer than zero, but this round can be 0 seconds. Use a duration of at least 1 second.",
      [
        "let d: duration = pick(0 s)\nlet t = timer(duration: d, async: true, repeat: true)",
        "TSR050",
        "A repeating timer needs every round to last longer than zero, but this round can be 0 seconds. Use a duration of at least 1 second.",
        host(["TSV041"]),
      ],
    ],
    // A number written apart from its unit that rounds to 0 (#4130): the written amount and the rounding, on both sides.
    [
      [
        ["let x = 0.4\nlet t = timer(duration: x ms, async: true, repeat: true)", "x", "round"],
        ["let x = 0.0004\nlet t = timer(duration: x s, async: true, repeat: true)", "x", "round"],
      ],
      "TSV011",
      "A repeating timer needs every round to last longer than zero, but this round can be 0.4 milliseconds, which rounds to 0 seconds. Use a duration of at least 1 second.",
      [
        "let x: number = pick(0.4)\nlet t = timer(duration: x ms, async: true, repeat: true)",
        "TSR050",
        "A repeating timer needs every round to last longer than zero, but this round can be 0.4 milliseconds, which rounds to 0 seconds. Use a duration of at least 1 second.",
        host(["TSV041"]),
      ],
    ],
    // Its sign is the written number's: a negative one is refused as written, though it rounds to 0.
    [
      [["let x = -0.4\nwait x ms", "x"]],
      "TSV011",
      "Wait duration must not be negative, but this is -0.4.",
      [
        "let x: number = pick(-0.4)\nwait x ms",
        "TSR050",
        "Wait duration must not be negative, but this is -0.4.",
        host(["TSV041"]),
      ],
    ],
    // A timer's repeatDuration is a later round's length, checked as the timer's round (#4274); a value made before
    // the property takes it, as `x ms` or one the compiler cannot see, is shown as made.
    [
      [
        [`${REPEATING}t.repeatDuration = 0 ms`, "0 ms", "repeatDuration"],
        [`${REPEATING}t.repeatDuration = 1 s - 1 s`, "1 s - 1 s", "repeatDuration"],
        [`${REPEATING}let d = 0 s\nt.repeatDuration = d`, "d", "repeatDuration"],
        [`${REPEATING}let x = 0.4\nt.repeatDuration = x ms`, "x ms", "repeatDuration"],
        [`${REPEATING}let u = t\nu.repeatDuration = 0 ms`, "0 ms", "repeatDuration"],
        [`${REPEATING}function f {\n    t.repeatDuration = 0 ms\n}\nf()`, "0 ms", "repeatDuration"],
        [
          `${REPEATING}function f(h: timer) {\n    h.repeatDuration = 0 ms\n}\nf(t)`,
          "0 ms",
          "repeatDuration",
        ],
      ],
      "TSV011",
      ZERO_ROUND,
      null,
    ],
    [
      [
        [`${REPEATING}t.repeatDuration = 0.4 ms`, "0.4 ms", "repeatDuration"],
        [`${REPEATING}t.repeatDuration = ((0.4 ms))`, "((0.4 ms))", "repeatDuration"],
      ],
      "TSV011",
      "A repeating timer needs every round to last longer than zero, but this round can be 0.4 milliseconds, which rounds to 0 seconds. Use a duration of at least 1 second.",
      null,
    ],
    [
      [[`${REPEATING}t.repeatDuration = -5 s`, "-5 s", "repeatDuration"]],
      "TSV011",
      "Timer duration must not be negative, but this is -5 seconds.",
      [
        `${REPEATING}let d: duration = pick(-5 s)\nt.repeatDuration = d`,
        "TSR050",
        "Timer duration must not be negative, but this is -5 seconds.",
        host(["TSV041"]),
        "repeatDuration",
      ],
    ],
    [
      [[`${REPEATING}t.repeatDuration = -0.4 ms`, "-0.4 ms", "repeatDuration"]],
      "TSV011",
      "Timer duration must not be negative, but this is -0.4 milliseconds.",
      null,
    ],
    [
      [
        ["repeat -1 {\n}", "-1"],
        ["repeat (0 - 1) {\n}", "(0 - 1)"],
      ],
      "TSV011",
      "A repeat count must be a whole number (integer) of at least 0, but this is -1. Check that it is at least 0 first.",
      [
        "repeat pick(-1) {\n}",
        "TSR043",
        "A repeat count must be a whole number (integer) of at least 0, but this is -1. Check that it is at least 0 first.",
        host(["TSV011"]),
      ],
    ],
    [
      [
        ["repeat 1.5 {\n}", "1.5"],
        ["let n = 1.5\nrepeat n {\n}", "n"],
        ["function f(n: number) {\n    repeat n {\n    }\n}\nf(1.5)", "n"],
      ],
      "TSV011",
      (subject) =>
        `A repeat count must be a whole number (integer) of at least 0, but '${subject}' is a number that can have decimals. Round the number with the floor, round or ceil function first.`,
      null,
    ],
    [
      [
        ['say "a", -1 s', "-1 s"],
        ['say "a", (0 - 1) s', "(0 - 1) s"],
        ['let d = -1 s\nsay "a", d', "d"],
      ],
      "TSV011",
      "Say pacing must be a duration of at least 0 seconds, but this is -1 second.",
      [
        'let d: duration = pick(-1 s)\nsay "a", d',
        "TSR050",
        "Say pacing must be a duration of at least 0 seconds, but this is -1 second.",
        host(["TSV041"]),
      ],
    ],
    [
      [
        ['showButton "Go", timeout: 0 s', "0 s"],
        ['showButton "Go", timeout: (1 - 1) s', "(1 - 1) s"],
        ['let d = 0 s\nshowButton "Go", timeout: d', "d"],
      ],
      "TSV011",
      `A showButton timeout must be a duration greater than zero, but this is 0 seconds. ${timeout}`,
      [
        'let d: duration = pick(0 s)\nshowButton "Go", timeout: d',
        "TSR050",
        `A showButton timeout must be a duration greater than zero, but this is 0 seconds. ${timeout}`,
        host(["TSV041"]),
      ],
    ],
    [
      [
        [`${form}timeout: 0 s, onTimeout: "submit"`, "0 s", "round"],
        [`${form}timeout: (1 - 1) s, onTimeout: "cancel"`, "(1 - 1) s", "round"],
        [
          'let a = askForm("Q", fields: { rope: false }, timeout: 0 ms, onTimeout: "submit")',
          "0 ms",
          "round",
        ],
        [`let d = 0 s\n${form}timeout: d, onTimeout: "submit"`, "d", "round"],
      ],
      "TSV011",
      `An askForm timeout must be a duration greater than zero, but this is 0 seconds. ${formTimeout}`,
      [
        `let d: duration = pick(0 s)\n${form}timeout: d, onTimeout: "submit"`,
        "TSR052",
        `An askForm timeout must be a duration greater than zero, but this is 0 seconds. ${formTimeout}`,
        host(["TSV041"]),
      ],
    ],
    [
      [[`${form}timeout: 1e16 ms, onTimeout: "cancel"`, "1e16 ms", "round"]],
      "TSV011",
      "This askForm timeout is too long for scene time to reach. Use a shorter timeout, or remove 'timeout:' and 'onTimeout:' to wait without a time limit.",
      [
        `let d: duration = pick(1e16 ms)\n${form}timeout: d, onTimeout: "cancel"`,
        "TSR052",
        "This askForm timeout is too long for scene time to reach. Use a shorter timeout, or remove 'timeout:' and 'onTimeout:' to wait without a time limit.",
        host(["TSV041"]),
      ],
    ],
    [
      [
        ['let t = timer(duration: 1 s, async: true, display: "loud")', '"loud"', "refused"],
        ['let t = timer(duration: 1 s, async: true, display: ("loud"))', '("loud")', "refused"],
      ],
      "TSV068",
      'Timer display must be "visible", "mystery", or "hidden", but this is "loud".',
      [
        'let s = "loud"\nlet t = timer(duration: 1 s, async: true, display: s)',
        "TSR050",
        'Timer display must be "visible", "mystery", or "hidden", but this is "loud".',
      ],
    ],
    [
      [
        ["wait (5 s) s", "(5 s)", "refused"],
        ["let d = 5 s\nwait d s", "d", "refused"],
      ],
      // One rule with the amount before any unit (#951).
      "TSV043",
      "A unit follows a number, but this is a duration. Remove the 's' after it.",
      [
        "wait pick(5 s) s",
        "TSR027",
        "A unit follows a number, but this is 5 seconds. Remove the 's' after it.",
        host(["TSV078"]),
      ],
    ],
    [
      [
        ["playAudio 3", "3", "refused"],
        ["let f = 3\nplayAudio f", "f", "refused"],
      ],
      "TSV036",
      "playAudio needs a file reference in text (string) or null, but this is a whole number (integer).",
      [
        "playAudio pick(3)",
        "TSR050",
        "playAudio needs a file reference in text (string) or null, but this is 3.",
        host(["TSV078"]),
      ],
    ],
    [
      [
        [`${playing}volume: 2)`, "2"],
        [`${playing}volume: 1 + 1)`, "1 + 1"],
        [`let v = 2\n${playing}volume: v)`, "v"],
      ],
      "TSV036",
      "Media volume must be a number from 0 through 1, but this is 2.",
      [
        `let v: number = pick(2)\n${playing}volume: v)`,
        "TSR050",
        "Media volume must be a number from 0 through 1, but this is 2.",
        host(["TSV041"]),
      ],
    ],
    [
      [
        [`${playing}repeat: 0 s)`, "0 s"],
        [`${playing}repeat: (1 - 1) s)`, "(1 - 1) s"],
        [`let d = 0 s\n${playing}repeat: d)`, "d"],
      ],
      "TSV036",
      "Media repeat must be true, false, a count such as '3 times', or a positive duration, but this is 0 seconds.",
      [
        `let d: duration = pick(0 s)\n${playing}repeat: d)`,
        "TSR050",
        "Media repeat must be true, false, a count such as '3 times', or a positive duration, but this is 0 seconds.",
        host(["TSV041"]),
      ],
    ],
    [
      [
        [`${playing}repeat: 0 times)`, "0"],
        [`${playing}repeat: (1 - 1) times)`, "(1 - 1)"],
        [`let n = 0\n${playing}repeat: n times)`, "n"],
      ],
      "TSV036",
      "A repeat count must be a whole number of at least 1, such as '3 times', but this is 0.",
      [
        `let n = pick(0)\n${playing}repeat: n times)`,
        "TSR050",
        "A repeat count must be a whole number of at least 1, such as '3 times', but this is 0.",
        host(["TSV036"]),
      ],
    ],
    [
      [
        [`${playing}repeat: true)`, "true"],
        [`${playing}repeat: (true))`, "(true)"],
        ['playAudio repeat "a.mp3"', "repeat"],
        [`playAudio repeat "a.mp3" ${FINISH}`, "repeat"],
      ],
      "TSV036",
      "Blocking media cannot repeat indefinitely. Use 'playAudio async', a count such as 'repeat: 3 times', or a duration such as 'repeat: 60 s'.",
      [
        `let r = true\n${playing}repeat: r)`,
        "TSR050",
        "Blocking media cannot repeat indefinitely. Use 'playAudio async', a count such as 'repeat: 3 times', or a duration such as 'repeat: 60 s'.",
      ],
    ],
    [
      [
        [`playAudio(file: "a.mp3", async: true, repeat: (true)) ${FINISH}`, "finish"],
        [`let m = playVideo async repeat "a.mp4" ${FINISH}`, "finish"],
      ],
      "TSV036",
      FINISH_NEVER_RUNS_MESSAGE,
      [
        `playAudio(file: "a.mp3", async: true, repeat: pick(true)) ${FINISH}`,
        "TSR050",
        FINISH_NEVER_RUNS_MESSAGE,
        host(["TSV078"]),
      ],
    ],
    [
      [
        ["let l = [1]\nsay l[-1]", "-1", "index"],
        ["let l = [1]\nsay l[(0 - 1)]", "(0 - 1)", "index"],
        ["let l = [1]\nl[-1] = 2", "-1", "index"],
        ["let l = [1]\nl.removeAt(-1)", "-1"],
      ],
      "TSV045",
      "A list index cannot be negative, but the index is -1. The first element is at index 0, and the last at 'l.length - 1'.",
      // An index the compiler does not know fails with the same code and text.
      [
        "let l = [1]\nsay l[pick(-1)]",
        "TSV045",
        "A list index cannot be negative, but the index is -1. The first element is at index 0, and the last at 'l.length - 1'.",
        host(["TSV043"]),
      ],
    ],
    [
      [
        ["let l = [1]\nlet i = -1\nsay l[i]", "i", "index"],
        ["let l = [1]\nlet i = -1\nl[i] = 2", "i", "index"],
      ],
      "TSV045",
      "A list index cannot be negative, but 'i' is -1. The first element is at index 0, and the last at 'l.length - 1'.",
      [
        "let l = [1]\nlet i = pick(-1)\nsay l[i]",
        "TSV045",
        "A list index cannot be negative, but 'i' is -1. The first element is at index 0, and the last at 'l.length - 1'.",
        host(["TSV043"]),
      ],
    ],
    [
      [
        // A dict's keys are text (V30 §40), so only a list takes the negative index or removeAt, and the receiver need
        // not be known; on a receiver the compiler cannot know, removeAt checks no other index rule.
        ["function f(x) {\n    say x[-1]\n}", "-1", "index"],
        ["function f(x) {\n    x.removeAt(-1)\n}", "-1"],
      ],
      "TSV045",
      `A list index cannot be negative, but the index is -1. The first element is at index 0, and the last at 'x.length - 1'.${PARKED}`,
      null,
    ],
    [
      [
        ["function f(x) {\n    x.removeAt(-1.5)\n}", "-1.5"],
        ["function f(x) {\n    x.removeAt((-3 / 2))\n}", "(-3 / 2)"],
      ],
      "TSV045",
      `A list index cannot be negative, but the index is -1.5. The first element is at index 0, and the last at 'x.length - 1'.${PARKED}`,
      null,
    ],
    [
      [
        ["say 1 / 0", "1 / 0"],
        ["say 1 s / 0 s", "1 s / 0 s"],
      ],
      "TSV050",
      "This divides by zero, so it has no result. Divide by a value other than zero.",
      null,
    ],
    [
      [["function f(x) {\n    return x / 0\n}", "x / 0"]],
      "TSV050",
      `This divides by zero, so it has no result. Divide by a value other than zero.${PARKED}`,
      null,
    ],
    [
      [
        ["for i in 5 {\n}", "5"],
        ["let n = 5\nfor i in n {\n}", "n"],
      ],
      "TSV012",
      (subject) =>
        `A 'for' loop goes through a list, set, dict, or range, but '${subject}' is a whole number (integer). To count, write a range of whole numbers: '1..=5' counts from 1 to 5, and '0..5' from 0 to 4.`,
      [
        "for i in pick(5) {\n}",
        "TSR044",
        "A 'for' loop goes through a list, set, dict, or range, but this is 5.",
        host(["TSV012"]),
      ],
    ],
    [
      [
        ["save 1 as 5", "5"],
        ["let k = 5\nsave 1 as k", "k"],
      ],
      "TSV038",
      "Storage key must be a string.",
      null,
    ],
    [
      // A sign never gives text, also of a value the compiler cannot know.
      [
        ["function f(k) {\n    save 1 as -k\n}", "-k", "key"],
        ["function f(k) {\n    delete ((+k))\n}", "((+k))", "key"],
      ],
      "TSV038",
      `Storage key must be a string.${PARKED}`,
      null,
    ],
    [
      [[`${PICK}save 1 as -pick(3)`, "-pick(3)", "refused"]],
      "TSV038",
      "Storage key must be a string.",
      null,
    ],
    [
      [["function f(k) {\n    return load(-k, default: 0)\n}", "-k", "key"]],
      "TSV038",
      `Storage key must be a string. To compare the loaded value, load it on a line before this one, as in 'let value: string? = load("k", default: null)', then use 'value == null'.${PARKED}`,
      null,
    ],
    [
      [
        ['showButton "Go", background: "nope"', '"nope"'],
        ['showButton "Go", background: ("nope")', '"nope"'],
        ['let a = askChoice [{ text: "A", background: "nope" }]', '"nope"'],
        ['let c = "nope"\nshowButton "Go", background: c', "c"],
      ],
      "TSV029",
      'A button background must be an opaque CSS colour, such as "#336699", but this is text (string) "nope".',
      [
        'function c { return "nope" }\nshowButton "Go", background: c()',
        "TSR052",
        'A button background must be an opaque CSS colour, such as "#336699", but this is text (string) "nope".',
      ],
    ],
    [
      [
        ["let a = askChoice []", "askChoice []", "refused"],
        ["let a = askChoice [], set[]", "askChoice [], set[]", "refused"],
      ],
      "TSV029",
      "A choice needs at least one button, but every list, set or dict given to it is empty.",
      [
        "let l = []\nlet a = askChoice l",
        "TSR052",
        "A choice needs at least one button, but every list, set or dict given to it is empty.",
      ],
    ],
    [
      [
        ["let a = askChoice { value: 1 }, 2", "{ value: 1 }", "refused"],
        ["let a = askChoice [{ value: 1 }]", "{ value: 1 }", "refused"],
      ],
      "TSV029",
      "A choice object needs a 'text' property to label its button.",
      [
        "let o = { value: 1 }\nlet a = askChoice o, 2",
        "TSR052",
        "A choice object needs a 'text' property to label its button.",
      ],
    ],
    [
      [
        ['say prose(color: "not-a-color") "x"', '"not-a-color"'],
        ['say prose(color: ("not-a-color")) "x"', '"not-a-color"'],
        ['speaker vera { color: "not-a-color" }', '"not-a-color"'],
        ['let shade = "not-a-color"\nsay prose(color: shade) "x"', "shade"],
        ['say prose(color: "not-a-" + "color") "x"', '"not-a-" + "color"'],
        ['global shade = "not-a-color"\nglobal copy = shade\nspeaker vera { color: copy }', "copy"],
        ['let a = askChoice prose(color: "not-a-color") "Sure?"', '"not-a-color"'],
      ],
      "TSC008",
      'A message\'s color must be a CSS colour, such as "#336699", not "not-a-color".',
      null,
    ],
  ];
}

/** A duration with a number, each form with what holds it: an error by V30 §27, its own code TSV035 (DIAGNOSTICS.md). */
const DURATION_WITH_NUMBER: readonly (readonly [source: string, hold: Hold])[] = [
  ["say 1 + 2 s", "unit"],
  ["let n = 1\nsay n + 2 s", "unit"],
  ["say (1) + 2 s", "unit"],
  ["function f(n: number | duration) {\n    say 1 s + n\n}", "union"],
  ["function f(n: number | duration) {\n    say n + 1 s\n}", "union"],
];

function checkLengthFamilies(hold?: string): void {
  checkFamilies(lengthFamilies(), hold);
  for (const [source, formHold] of DURATION_WITH_NUMBER)
    if (formHold === hold)
      assert.deepEqual(
        diagnostics(source).map(([code]) => code),
        ["TSV035"],
        source,
      );
}

test("a length, count, file, repeat, index, loop source, key, colour, or presentation problem has one code and one text in every form", () => {
  checkLengthFamilies();
});

for (const [hold, { title }] of Object.entries(HOLDS))
  test(title, () => {
    checkLengthFamilies(hold);
  });

test("a refused repeatDuration keeps an active timer's period and range and fails before a stopped timer's warning; only a known `=` value is checked when compiling", () => {
  for (const [source, warnings] of [
    [`${REPEATING}t.remaining = -5 s`, []],
    [`${REPEATING}t.repeatDuration += -1 s`, ["TSV043"]],
    ["function f(h: timer) {\n    h.repeatDuration = 1 ms\n}", []],
  ] as const)
    compileValidPlan(`${source}\nexit`, {}, warnings);
  // A repeating range's timer: a store it takes sets repeatDurationMs and drops the range.
  const ranged = "let t = timer(duration: (1..=3) s, async: true, repeat: true)\n";
  for (const [store, message, initialSessionTimeMs] of [
    ["[0.4 ms].random()", ZERO_ROUND, 0],
    [
      "20 s",
      "This timer is too long for scene time to reach. Use a shorter duration.",
      Number.MAX_SAFE_INTEGER - 10_000,
    ],
  ] as const)
    for (const state of ["", "t.pause()\n", "t.stop()\n"]) {
      const {
        failure: fault,
        events,
        session,
      } = playValid(`${ranged}${state}t.repeatDuration = ${store}\nexit`, { initialSessionTimeMs });
      assert.deepEqual([fault?.code, fault?.message], ["TSR050", message]);
      const timer = timerRecord(session.inspectState().state, 1)!;
      assert.equal(timer.repeatDurationMs, null, state);
      if (state !== "t.stop()\n") {
        assert.ok("range" in timer, state);
        assert.notEqual(timer.range, null, state);
      }
      // A stopped timer warns (TSW010) at a store it ignores; an invalid value fails before that.
      assert.deepEqual(
        events.filter((event) => event.kind === "developerWarning"),
        [],
        state,
      );
    }
});

test("a value problem does not hide a type error elsewhere in the script", () => {
  const typeError = [
    "TSV041",
    `'b' is declared as a whole number (integer), so it cannot take text (string). To allow both, put the type before '=' in the declaration, as in ': integer | string'.`,
    '"x"',
  ] as const;
  for (const [source, code] of [
    ["let a = randomInteger(1.5..=3)", "TSV010"],
    ["say randomInteger(3..=1)", "TSV046"],
    ["wait (3..=1) s", "TSV010"],
    [`${CLOCK}say clock.missing`, "TSV034"],
    ['playAudio(file: "a.mp3", startAt: -1 s)', "TSV036"],
    ["wait (-1 s)", "TSV011"],
    ["repeat -1 {\n}", "TSV011"],
    ['let t = timer(duration: 1 s, async: true, display: "loud")', "TSV068"],
    ['playAudio(file: "a.mp3", volume: 2)', "TSV036"],
    ["let l = [1]\nsay l[-1]", "TSV045"],
    ["say 1 / 0", "TSV050"],
    ["for i in 5 {\n}", "TSV012"],
    ["say 1 + 2 s", "TSV035"],
    ["save 1 as 5", "TSV038"],
    ["let a = askChoice [{ value: 1 }]", "TSV029"],
    ['say prose(color: "not-a-color") "x"', "TSC008"],
  ] as const) {
    const found = diagnostics(`${source}\nlet b: integer = "x"`);
    assert.deepEqual(
      found.map(([foundCode]) => foundCode),
      [code, "TSV041"],
      source,
    );
    assert.deepEqual(found[1], typeError, source);
  }
});

test("a value problem inside a start value, or in a load without default:, is reported beside that error", () => {
  const empty =
    "randomInteger(range) needs a range that holds at least one whole number, but 3..=1 holds none. Check that the range is not empty first.";
  for (const [source, placement, subject] of [
    ["global g = randomInteger(3..=1)", "TSV055", "3..=1"],
    ['speaker vera {\n    title: "${randomInteger(3..=1)}"\n}', "TSV055", "3..=1"],
    ['let x = load "k" == null', "TSV020", null],
  ] as const) {
    const found = diagnostics(source);
    assert.ok(
      found.some(([code]) => code === placement),
      `${source}: ${found.map(([code]) => code).join(" ")}`,
    );
    if (subject !== null)
      assert.ok(
        found.some(
          ([code, message, at]) => code === "TSV010" && message === empty && at === subject,
        ),
        source,
      );
    else
      assert.ok(
        found.some(([code]) => code === "TSV038"),
        source,
      );
  }
});
