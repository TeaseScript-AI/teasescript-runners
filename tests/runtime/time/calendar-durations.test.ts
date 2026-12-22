import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { calendarDuration } from "../../../src/duration.js";
import { withValidationTestStatistics } from "../../../src/validation-testing.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  type PlayOptions,
  playValid,
  savedAtFirstStop,
} from "../../helpers/runtime/emitted-play.js";
import { AMSTERDAM } from "../../helpers/runtime/temporal-fixtures.js";
import { skipping } from "../../helpers/core-refusals.js";
import { fromHost } from "./from-host.js";

const test = skipping(baseTest, import.meta.url);

// An identity written in the script leaves its argument visible to the compiler.
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

function says(source: string, options: PlayOptions = {}): string[] {
  const { failure, said } = playValid(source, options);
  assert.equal(failure, null, JSON.stringify(failure));
  return said;
}

function compileErrors(source: string): string[] {
  const compiled = compileSource(source);
  assert.equal(compiled.plan, null, `${JSON.stringify(source)} must not compile`);
  return compiled.diagnostics.map((diagnostic) => {
    assert.equal(diagnostic.severity, "error", source);
    return diagnostic.code;
  });
}

function runtimeFailure(source: string): string | undefined {
  return playValid(source).failure?.code;
}

function hostFailure(source: string, warnings: readonly string[]) {
  return playValid(source, fromHost(warnings)).failure;
}

function diagnostics(source: string, severity: "warning" | "error" = "error"): [string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => {
    assert.equal(diagnostic.severity, severity, source);
    return [diagnostic.code, diagnostic.message];
  });
}

test("days and weeks are exact, calendar units follow 'calendar', and both show their parts", () => {
  assert.deepEqual(
    says(
      [
        "say 1 day",
        "say 2 weeks",
        "say 1 w",
        "say 2 days + 6 h",
        "say 1 day / 2",
        "say 1 calendar day",
        "say 2 calendar day",
        "say 2 calendar weeks",
        "say 1 calendar w",
        "say 1 calendar year",
        "say 18 calendar months",
        "say 0.5 calendar years",
        "say 1 calendar mo",
        "say 1 calendar y + 2 calendar mo + 3 calendar d + 4 h",
        "say 1 calendar day - 2 h",
        "exit",
      ].join("\n"),
    ),
    [
      "1 day",
      "14 days",
      "7 days",
      "2 days 6 hours",
      "12 hours",
      "1 calendar day",
      "2 calendar days",
      "14 calendar days",
      "7 calendar days",
      "1 calendar year",
      "1 calendar year 6 calendar months",
      "6 calendar months",
      "1 calendar month",
      "1 calendar year 2 calendar months 3 calendar days 4 hours",
      "1 calendar day -2 hours",
    ],
  );
  // Calendar months and days are whole after normalizing.
  for (const source of ["let a = 1 calendar month * 1.5\nexit", "let a = 1 calendar day / 2\nexit"])
    assert.ok(compileErrors(source).includes("TSV043"), source);
  assert.equal(
    hostFailure("let a: calendarDuration = 1 calendar month * dynamic(1.5)\nexit", ["TSV043"])
      ?.code,
    "TSR009",
  );
  assert.deepEqual(
    says(
      "say 2 calendar months / 2\nsay 2 * 1 calendar week\nsay 1 calendar month - 1 calendar month\nexit",
      { warnings: ["TSV043", "TSV043"] }, // #6425
    ),
    ["1 calendar month", "14 calendar days", "0 calendar days"],
  );
  // A month or a year has no fixed length, so it needs 'calendar'; 'calendar' needs a unit after it.
  assert.deepEqual(diagnostics("let a = 3 months\nexit"), [
    ["TSP033", "A month has no fixed length. Write '3 calendar months'."],
  ]);
  assert.deepEqual(diagnostics("let a = 1 y\nexit"), [
    ["TSP033", "A year has no fixed length. Write '1 calendar y'."],
  ]);
  // After a name, a member, a call, or parentheses too, also in an interpolation and over lines in parentheses.
  const named = "let n = 3\nlet p = { delay: 3 }\nfunction f {\n  return 3\n}\nlet xs = [3]\n";
  for (const [source, message] of [
    ["let a = n months", "A month has no fixed length. Write 'n calendar months'."],
    ["let a = p.delay years", "A year has no fixed length. Write 'p.delay calendar years'."],
    ["let a = f() month", "A month has no fixed length. Write 'f() calendar month'."],
    ['let a = "${n months}"', "A month has no fixed length. Write 'n calendar months'."],
    [
      "let a = (\n  n + 1\n) months",
      "A month has no fixed length. Write '(n + 1) calendar months'.",
    ],
  ] as const)
    assert.deepEqual(diagnostics(`${named}${source}\nexit`), [["TSP033", message]], source);
  // So does a short 'mo' or 'y', at the unit, also where a list or a call goes on after it. Inside a calculation or a
  // list, which type fits is not known, so the error names both choices in words.
  const inWords = (unit: string) =>
    `A ${unit} has no fixed length. For a length, use days or weeks. For a calendar step, write 'calendar' before the unit.`;
  for (const [source, message, column, unit] of [
    ["let a = n mo", "A month has no fixed length. Write 'n calendar mo'.", 10, "mo"],
    ["let a = getDate() + xs[0] y", inWords("year"), 26, "y"],
    ['let a = "${p.delay y}"', "A year has no fixed length. Write 'p.delay calendar y'.", 19, "y"],
    ["let a = [f() mo, 1 calendar day]", inWords("month"), 13, "mo"],
    [
      'let b = showButton "Go", timeout: (n + 1) y',
      "A showButton timeout needs an exact length, and a year has none. Write the length in days or weeks, as in '365 days'.",
      42,
      "y",
    ],
  ] as const) {
    const full = `${named}${source}\nexit`;
    assert.deepEqual(
      compileSource(full).diagnostics.map(({ severity, code, message, span }) => [
        severity,
        code,
        message,
        span.start.line,
        span.start.column,
        full.slice(span.start.offset, span.end.offset),
      ]),
      [["error", "TSP033", message, 6, column, unit]],
      source,
    );
  }
  // With an exact unit or with 'calendar', the same operands compile.
  for (const source of [
    "wait n s",
    "wait (n + 1) seconds",
    "let a = n calendar mo",
    'let a = "${p.delay calendar y}"',
    "let a = [f() calendar mo, 1 calendar day]",
  ])
    compileValidPlan(`${named}${source}\nexit`);
  // #6425: the date addition warns even with a calendar unit.
  compileValidPlan(`${named}let a = getDate() + xs[0] calendar y\nexit`, {}, ["TSV043"]);
  // Without a unit after it, 'calendar' gets the same error after a name, a member, an element, a call, or parentheses
  // as after a number, at the word, also where a list or an operator goes on after it.
  for (const [source, column] of [
    ["let a = 2 calendar", 10],
    ["let a = n calendar", 10],
    ["let a = p.delay calendar", 16],
    ["let a = getDate() + xs[0] calendar", 26],
    ["let a = [f() calendar, 1 calendar day]", 13],
    ["let a = (n + 1) calendar + 1 s", 16],
  ] as const) {
    const full = `${named}${source}\nexit`;
    assert.deepEqual(
      compileSource(full).diagnostics.map(({ severity, code, message, span }) => [
        severity,
        code,
        message,
        span.start.line,
        span.start.column,
        full.slice(span.start.offset, span.end.offset),
      ]),
      [
        [
          "error",
          "TSP033",
          "Expected a calendar unit after 'calendar': day, week, month, or year.",
          6,
          column,
          "calendar",
        ],
      ],
      source,
    );
  }
  // Elsewhere 'calendar' is an ordinary name.
  assert.deepEqual(says("let calendar = { month: 3 }\nsay calendar.month * 2\nexit"), ["6"]);
});

test("fractional calendar weeks require whole days", () => {
  assert.ok(compileErrors("let a = 1.5 calendar weeks\nexit").includes("TSV043"));
});

test("fractional calendar days require whole days or exact hours", () => {
  const compiled = compileSource("let a = 1.5 calendar days\nexit");
  assert.equal(compiled.plan, null);
  assert.deepEqual(
    compiled.diagnostics.map(({ severity, code, message }) => [severity, code, message]),
    [
      [
        "error",
        "TSV043",
        "1.5 calendar days is not a whole number of days. Use whole calendar days, or exact hours such as '36 h'.",
      ],
    ],
  );
});

test("a calendar duration stays one; durations compare by length, calendar durations within one family", () => {
  assert.deepEqual(
    says(
      [
        "say 1 week == 7 days",
        "say 1 day == 24 h",
        "say 1 calendar week == 7 calendar days",
        "say 1 calendar year == 12 calendar months",
        "say 1 calendar month + 1 day == 1 day + 1 calendar month",
        "say (2 days + 6 h) / 1 h",
        "say (2 days + 6 h) / 1 day",
        "say 18 calendar months / 1 calendar year",
        "say 1 day >= 24 h",
        "say 3 calendar days > 1 calendar day",
        "exit",
      ].join("\n"),
      { warnings: ["TSV043", "TSV043"] }, // #6425
    ),
    ["true", "true", "true", "true", "true", "54", "2.25", "1.5", "true", "true"],
  );
  // A calendar duration never equals a duration, even when both are zero.
  assert.deepEqual(
    says(
      `${DYNAMIC}let zero = dynamic(1 calendar month - 1 calendar month)\nsay dynamic(1 calendar day) == dynamic(1 day)\nsay zero == dynamic(0 s)\nsay zero is calendarDuration\nexit`,
    ),
    ["false", "false", "true"],
  );
  assert.deepEqual(
    says(
      [
        "let span = 1 calendar year + 2 calendar months + 3 calendar days + 90 min",
        'say "${span.months} ${span.days} ${span.exactOffset}"',
        "exit",
      ].join("\n"),
    ),
    ["14 3 1 hour 30 minutes"],
  );
  assert.deepEqual(diagnostics("let x = 1 calendar day >= 24 h\nexit"), [
    [
      "TSV043",
      "'>=' cannot combine a calendar duration and a duration. A calendar day or month has no fixed length. Compare two calendar durations, or two durations.",
    ],
  ]);
  assert.deepEqual(diagnostics("let span = 2 days\nlet n = span.days\nexit"), [
    [
      "TSV043",
      "A duration has no property 'days', so 'span.days' cannot be used. Divide 'span' by a unit, as in 'span / 1 day'.",
    ],
  ]);
  for (const source of [
    "let x = 1 calendar month >= 30 calendar days\nexit",
    "let x = 1 calendar week / 2 h\nexit",
    "let x = 1 calendar month * 1.5\nexit",
    "let x = (1 calendar month).hours\nexit",
  ])
    assert.ok(compileErrors(source).includes("TSV043"), source);
  assert.equal(
    hostFailure("let x = dynamic(1 calendar day) >= dynamic(24 h)\nexit", ["TSV043", "TSV043"])
      ?.code,
    "TSR009",
  );
  assert.equal(
    hostFailure("let x = dynamic(1 calendar day + 1 h) < dynamic(2 calendar days)\nexit", [
      "TSV043",
      "TSV043",
    ])?.code,
    "TSR009",
  );
  assert.equal(hostFailure("let n = dynamic(1 day).days\nexit", ["TSV043"])?.code, "TSR017");
  // A switch matches as == does: `1 week` and `7 days` are one case value, and so are `1 d` and `24 h`.
  assert.deepEqual(
    says(
      [
        "function describe(span: duration) {",
        "    switch span {",
        '        case 7 days { say "a week" }',
        '        case 24 h { say "a day" }',
        "    }",
        "}",
        "describe(1 week)",
        "describe(1 day)",
        "exit",
      ].join("\n"),
    ),
    ["a week", "a day"],
  );
  assert.deepEqual(compileErrors("switch 1 week {\n    case 1 week {}\n    case 1 d, 24 h {}\n}"), [
    "TSV048",
  ]);
});

test("dividing a calendar duration by zero is a compile error", () => {
  // A zero of any family divides by zero, as `1 s / 0 s` does.
  assert.deepEqual(compileErrors("let x = 1 calendar day / 0 calendar days"), ["TSV050"]);
});

test("comparing a calendar day for equality with a duration warns that it is always false", () => {
  assert.deepEqual(diagnostics("let x = 1 calendar day == 1 day\nexit", "warning"), [
    [
      "TSV046",
      "This value holds a calendar duration, never a duration, so this comparison is always false.",
    ],
  ]);
});

test("sort, min, max, and set operations order durations by length and calendar durations by their parts", () => {
  assert.deepEqual(
    says(
      [
        "let days = [3 days, 1 week, 1 d]",
        "days.sort()",
        "say days",
        "let months = [1 calendar year, 1 calendar month, 18 calendar months]",
        "months.sort()",
        "say months",
        "say min(1 calendar month, 1 calendar year)",
        "say max(2 weeks, 10 days)",
        "say [1 day, 2 days].union([24 h, 3 days])",
        "say [1 calendar day, 1 calendar month].intersection([1 calendar mo, 2 calendar days])",
        // A set holds equal durations once: an exact one by its length, a calendar one by its parts.
        "say set[1 day, 24 h, 1 week, 7 days].length",
        "say set[1 calendar day, 1 calendar week, 7 calendar days, 12 calendar months, 1 calendar year].length",
        "exit",
      ].join("\n"),
    ),
    [
      "[1 day, 3 days, 7 days]",
      "[1 calendar month, 1 calendar year, 1 calendar year 6 calendar months]",
      "1 calendar month",
      "14 days",
      "[1 day, 2 days, 3 days]",
      "[1 calendar month]",
      "2",
      "3",
    ],
  );
});

test("calendar durations of different families or beside exact ones have no order", () => {
  // #6410: the sort warning omits that the elements come from the host.
  assert.equal(
    hostFailure("let spans = [dynamic(1 calendar day), dynamic(24 h)]\nspans.sort()\nexit", [
      "TSV043",
    ])?.code,
    "TSR060",
  );
  assert.equal(
    runtimeFailure(
      `${DYNAMIC}let spans = [dynamic(1 calendar month), dynamic(30 calendar days)]\nspans.sort()\nexit`,
    ),
    "TSR060",
  );
  assert.equal(
    runtimeFailure(`${DYNAMIC}say min(dynamic(1 calendar day), dynamic(24 h))\nexit`),
    "TSR059",
  );
  assert.equal(
    runtimeFailure(
      `${DYNAMIC}say max(0 calendar days, dynamic(-1 calendar day), dynamic(-1 calendar month))\nexit`,
    ),
    "TSR059",
  );
});

test("a zero minimum does not hide incompatible calendar families at compile time", () => {
  // A zero winner does not hide the other arguments' families.
  assert.ok(
    compileErrors("say min(0 calendar days, 1 calendar day, 1 calendar month)\nexit").includes(
      "TSV043",
    ),
  );
});

test("dates move by calendar units with clamping, and subtract to calendar days", () => {
  assert.deepEqual(
    says(
      [
        'say (toDate("2026-01-31") + 1 calendar month).toISO()',
        'say (toDate("2028-01-31") + 1 calendar month).toISO()',
        'say (toDate("2028-02-29") + 1 calendar year).toISO()',
        'say (toDate("2026-10-04") + 2 calendar weeks + 1 calendar day).toISO()',
        'say (toDate("2026-03-31") - 1 calendar month).toISO()',
        // Clamping is not undone: January 31 plus one month minus one month is January 28.
        'say (toDate("2026-01-31") + 1 calendar month - 1 calendar month).toISO()',
        'say toDate("2026-10-09") - toDate("2026-10-04")',
        'say (toDate("2026-10-04") - toDate("2026-10-09")).days',
        'say toDate("2026-10-11") - toDate("2026-10-04") >= 7 calendar days',
        "say (2 calendar years).months",
        "exit",
      ].join("\n"),
      { warnings: Array<string>(9).fill("TSV043") }, // #6425
    ),
    [
      "2026-02-28",
      "2028-02-29",
      "2029-02-28",
      "2026-10-19",
      "2026-02-28",
      "2026-01-28",
      "5 calendar days",
      "-5",
      "true",
      "24",
    ],
  );
  // A date moves only by calendar units, even when an exact duration is a whole number of days.
  assert.deepEqual(diagnostics('let d = toDate("2026-10-04") + 1 day\nexit'), [
    [
      "TSV043",
      "'+' cannot combine a date and a duration. A date moves only by calendar units, such as calendar days.",
    ],
  ]);
  assert.deepEqual(diagnostics('let d = toDate("2026-10-04") + 2 h\nexit'), [
    [
      "TSV043",
      "'+' cannot combine a date and a duration. A date moves only by calendar units, such as calendar days.",
    ],
  ]);
  assert.deepEqual(diagnostics('let d = toDate("2026-10-04") + (1 calendar month + 2 h)\nexit'), [
    [
      "TSV043",
      "A date moves only by calendar units, not by 1 calendar month 2 hours. A date has no clock time, so leave out the 2 hours.",
    ],
  ]);
  // A compound assignment checks a known calendar duration as the operator does.
  for (const [declaration, kind] of [
    ['let d = toDate("2026-10-09")', "A date"],
    ['let d = toDateTime("2026-10-09T18:00")', "A date and time"],
  ])
    for (const operator of ["+=", "-="]) {
      const diagnostics = compileSource(
        `${declaration}\nd ${operator} 1 calendar day + 1 h\nexit`,
      ).diagnostics;
      assert.deepEqual(
        diagnostics.map((diagnostic) => [
          diagnostic.severity,
          diagnostic.code,
          diagnostic.message.split(",")[0],
        ]),
        [["error", "TSV043", `${kind} moves only by calendar units`]],
        `${declaration} ${operator}`,
      );
    }
  assert.deepEqual(
    says(
      'let d = toDate("2026-10-09")\nd += 1 calendar day\nd -= 2 calendar days\nsay d.toISO()\nexit',
      { warnings: ["TSV043", "TSV043"] }, // #6425
    ),
    ["2026-10-08"],
  );
  for (const duration of ["dynamic(1 day)", "dynamic(1 calendar day + 2 h)"])
    assert.equal(
      hostFailure(`let d: date = toDate("2026-10-04") + ${duration}\nexit`, ["TSV043"])?.code,
      "TSR009",
      duration,
    );
});

test("a local date and time moves only by calendar units, keeping its clock time; elapsed time goes through an absolute date and time", () => {
  assert.deepEqual(
    says(
      [
        'let dinner = toDateTime("2026-03-28T18:00")',
        "say (dinner + 1 calendar day).toISO()",
        "say (dinner + (1 calendar month + 1 calendar day)).toISO()",
        'say (toDateTime("2026-01-31T09:00") + 1 calendar month).toISO()',
        // 24 elapsed hours across the spring change in Amsterdam end at 19:00, and a calendar day there is 23 h.
        "say (dinner.toAbsoluteDateTime() + 24 h).toDateTime().toISO()",
        "say (dinner + 1 calendar day).toAbsoluteDateTime() - dinner.toAbsoluteDateTime()",
        "exit",
      ].join("\n"),
      { temporalContext: AMSTERDAM, warnings: ["TSV043", "TSV043", "TSV043", "TSV043"] }, // #6425
    ),
    ["2026-03-29T18:00", "2026-04-29T18:00", "2026-02-28T09:00", "2026-03-29T19:00", "23 hours"],
  );
  const dinner =
    'let dinner = toDateTime("2026-03-28T18:00")\nlet lunch = toDateTime("2026-03-28T12:00")\n';
  assert.deepEqual(diagnostics(`${dinner}let later = dinner + 2 h\nexit`), [
    [
      "TSV043",
      "'+' cannot combine a date and time and a duration. A date and time has no time zone, so it cannot move by elapsed time. Convert it first, as in '(dinner.toAbsoluteDateTime() + 2 h).toDateTime()', or use calendar units to keep the clock time.",
    ],
  ]);
  assert.deepEqual(diagnostics(`${dinner}let gap = dinner - lunch\nexit`), [
    [
      "TSV043",
      "'-' needs a calendar duration, but 'lunch' is a date and time. A date and time has no time zone, so one cannot be subtracted from another. Subtract their dates with the toDate function, or convert both with the toAbsoluteDateTime method for the elapsed time.",
    ],
  ]);
  assert.ok(
    compileErrors(`${dinner}let x = dinner + (1 calendar month + 30 min)\nexit`).includes("TSV043"),
  );
  assert.deepEqual(diagnostics(`${dinner}dinner += 30 min\nexit`), [
    [
      "TSV043",
      "'+' cannot combine a date and time and a duration. A date and time has no time zone, so it cannot move by elapsed time. Convert it first, as in '(dinner.toAbsoluteDateTime() + 30 min).toDateTime()', or use calendar units to keep the clock time.",
    ],
  ]);
  for (const source of [
    `${dinner}let later = dynamic(dinner) + dynamic(2 h)\nexit`,
    `${dinner}let gap = dynamic(dinner) - dynamic(lunch)\nexit`,
    `${dinner}let x = dynamic(dinner) + dynamic(1 calendar month + 30 min)\nexit`,
  ])
    assert.equal(hostFailure(source, ["TSV043", "TSV043"])?.code, "TSR009", source);
  // The runtime has the values but not their source, so it names the fix in words.
  assert.equal(
    hostFailure(`${dinner}let gap = dynamic(dinner) - dynamic(lunch)\nexit`, ["TSV043", "TSV043"])
      ?.message,
    "A date and time has no time zone, so one cannot be subtracted from another. For the days between them, convert both with the toDate function first. For the elapsed time, convert both with their toAbsoluteDateTime method first.",
  );
});

test("an absolute date and time moves only by exact time, and elapsed-time consumers reject calendar durations", () => {
  assert.deepEqual(
    says('say (toAbsoluteDateTime("2026-10-04T12:00:00Z") + 1 week).toISO()\nexit'),
    ["2026-10-11T12:00:00Z"],
  );
  assert.deepEqual(
    diagnostics(
      'let t = toAbsoluteDateTime("2026-10-04T12:00:00Z")\nlet later = t + 1 calendar day\nexit',
    ),
    [
      [
        "TSV043",
        "'+' cannot combine an absolute date and time and a calendar duration. An absolute date and time has no calendar. Convert it first, as in '(t.toDateTime() + 1 calendar day).toAbsoluteDateTime()'.",
      ],
    ],
  );
  assert.equal(
    hostFailure(
      'let t: absoluteDateTime = toAbsoluteDateTime("2026-10-04T12:00:00Z") + dynamic(1 calendar day)\nexit',
      ["TSV043"],
    )?.code,
    "TSR009",
  );
  assert.ok(compileErrors("timer 1 calendar day\nexit").length > 0);
  assert.equal(
    playValid(`${DYNAMIC}let t = timer async 10 s\nt.remaining = dynamic(1 calendar week)\nexit`, {
      warnings: ["TSV043"],
    }).failure?.code,
    "TSR065",
  );
});

test("an audio repeat budget given a calendar duration through the script's own function is a compile error", () => {
  // V30 §35: where only an exact duration fits, a media repeat budget among them, a calendar duration is a compile
  // error; V30 §11: `dynamic(1 calendar day)` is the calendar duration it returns.
  assert.ok(
    compileErrors(`${DYNAMIC}playAudio(file: "a", repeat: dynamic(1 calendar day))\nexit`).includes(
      "TSV036",
    ),
  );
});

test("an audio repeat budget rejects a known calendar duration at compile time", () => {
  assert.ok(compileErrors('playAudio(file: "a", repeat: 1 calendar day)\nexit').includes("TSV036"));
});

test("an audio repeat budget from outside the script that is a calendar duration fails when it runs", () => {
  // (V30 §13: outside data, checked when it runs, with its warning; V30 §35: the budget is an exact duration)
  assert.equal(
    playValid('playAudio(file: "a", repeat: hostValue.x)\nexit', {
      globals: {
        hostValue: {
          kind: "object",
          properties: [
            { name: "x", value: calendarDuration({ months: 0, days: 1, milliseconds: 0 }) },
          ],
        },
      },
      warnings: ["TSV043"],
    }).failure?.code,
    "TSR065",
  );
});

test("a button timeout rejects a calendar duration at runtime", () => {
  assert.equal(
    playValid('showButton "Go", timeout: dynamic(1 calendar day)\nexit', fromHost(["TSV078"]))
      .failure?.code,
    "TSR065",
  );
});

test("assigning a calendar day to timer remaining is a compile error", () => {
  assert.ok(
    compileErrors("let t = timer async 10 s\nt.remaining = 1 calendar day\nexit").includes(
      "TSV041",
    ),
  );
});

test("where only an exact duration fits, a month or a year without 'calendar' asks for days or weeks", () => {
  const header =
    "let n = 2\nlet c = 1 calendar month\nfunction f(d) {\n  return 1 s\n}\n" +
    "function rest(length: duration) {\n  wait length\n}\nlet t = timer async 10 s {\n}\n";
  const form = 'askForm "Q", fields: { ok: false }, onTimeout: "submit", timeout:';
  for (const [source, subject, written] of [
    ["wait #", "A wait", "1 month"],
    ["wait (#)", "A wait", "n months"],
    ["timer #", "A timer", "n months"],
    ["timer(duration: #)", "A timer", "1 y"],
    ['say "Hi", #', "Say pacing", "1 month"],
    ['say("Hi", #)', "Say pacing", "n months"],
    ['showButton "Go", timeout: #', "A showButton timeout", "1 month"],
    [`let a = ${form} #`, "An askForm timeout", "n years"],
    ['playVideo(file: "videos/intro.mp4", startAt: #)', "A media position", "1 month"],
    ['playVideo(file: "videos/intro.mp4", endAt: #)', "A media position", "1 month"],
    ['playVideo(file: "videos/intro.mp4", repeat: #)', "A repeat budget", "1 month"],
    [
      'playVideo "videos/intro.mp4" {\n  beforeEnd # {\n    say "x"\n  }\n}',
      "A cue position",
      "1 month",
    ],
    // A written type that holds only durations.
    ["let delay: duration = #\nwait delay", "'delay'", "1 month"],
    ["global delay: duration? = #", "'delay'", "n years"],
    ["function pause(length: duration = #) {\n  wait length\n}", "'length'", "1 month"],
  ] as const) {
    const [unit, example] = /y/u.test(written) ? ["year", "365 days"] : ["month", "30 days"];
    assert.deepEqual(
      diagnostics(`${header}${source.replace("#", written)}\nexit`),
      [
        [
          "TSP033",
          `${subject} needs an exact length, and a ${unit} has none. Write the length in days or weeks, as in '${example}'.`,
        ],
      ],
      source,
    );
    // The example compiles in its place.
    assert.notEqual(
      compileSource(`${header}${source.replace("#", example)}\nexit`).plan,
      null,
      source,
    );
  }
  // Inside arithmetic it may be part of a ratio, so which fix compiles depends on the other operand: the fix is in words.
  const inWords = (unit: string): [string, string] => [
    "TSP033",
    `A ${unit} has no fixed length. For a length, use days or weeks. For a calendar step, write 'calendar' before the unit.`,
  ];
  for (const [source, expected] of [
    ["wait 1 h + (n months)", [inWords("month")]],
    ["wait 1 month + 2 months", [inWords("month"), inWords("month")]],
    ["wait 1 month / (2)", [inWords("month")]],
    ["wait 1 month / +2", [inWords("month")]],
    ["wait 1 month / n", [inWords("month")]],
    ["wait (2 h / 1 month) * 1 s", [inWords("month")]],
    ["wait (1 month / 1 calendar month) * 1 s", [inWords("month")]],
    ["wait (1 month / (2 * 1 calendar month)) * 1 s", [inWords("month")]],
    ["wait (1 month / c) * 1 s", [inWords("month")]],
    ['showButton "Go", timeout: f(1) otherwise 1 y', [inWords("year")]],
    // An argument may be for a 'duration' parameter, and an assigned value for a timer's or a media handle's
    // duration, which the parser cannot tell.
    ["rest(1 month)", [inWords("month")]],
    ["wait f(1 month)", [inWords("month")]],
    ["t.remaining = 1 month", [inWords("month")]],
    ["c = 2 years", [inWords("year")]],
  ] as const)
    assert.deepEqual(diagnostics(`${header}${source}\nexit`), expected, source);
  // A written type that also holds calendar durations keeps the calendar fix, which compiles there.
  for (const type of ["calendarDuration", "duration | calendarDuration"]) {
    assert.deepEqual(diagnostics(`let d: ${type} = 1 month\nexit`), [
      ["TSP033", "A month has no fixed length. Write '1 calendar month'."],
    ]);
    assert.notEqual(compileSource(`let d: ${type} = 1 calendar month\nexit`).plan, null, type);
  }
});

test("a month or a year without 'calendar', or a calendar unit without a space, gets a fix only where its place proves that the fix compiles", () => {
  const header =
    // A global, which a global's start value may read too.
    "global n = 2\nlet elapsed = 10 s\nlet c = 1 calendar month\nfunction rest(length: duration) {\n  wait length\n}\n" +
    "function f2(value) {\n  return value\n}\nlet t = timer async 10 s {\n}\n";
  // Each form: the part that a fix replaces, the code that a calendar place shows (with 'calendar', or with the space),
  // and its place inside the value: after a sign, and with an amount that is a whole number of months or days, also
  // where only the known-value fold gives it, or is not.
  const forms: readonly {
    readonly form: string;
    readonly written: string;
    readonly calendar: string;
    readonly name: string;
    readonly spaced?: true;
    readonly whole?: false;
    readonly capitals?: string;
  }[] = [
    { form: "1 month", written: "1 month", calendar: "1 calendar month", name: "month" },
    { form: "n months", written: "n months", calendar: "n calendar months", name: "month" },
    { form: "(2 years)", written: "2 years", calendar: "2 calendar years", name: "year" },
    { form: "-1 month", written: "1 month", calendar: "1 calendar month", name: "month" },
    { form: "1.5 month", written: "1.5 month", calendar: "", name: "month", whole: false },
    { form: "0.5 year", written: "0.5 year", calendar: "0.5 calendar year", name: "year" },
    { form: "(3) months", written: "(3) months", calendar: "(3) calendar months", name: "month" },
    { form: "(1.5) month", written: "(1.5) month", calendar: "", name: "month", whole: false },
    { form: "(3 / 2) month", written: "(3 / 2) month", calendar: "", name: "month", whole: false },
    // An amount with a name is the type checker's to check, and one that the fold cannot give is no proved number.
    {
      form: "(n + 1) months",
      written: "(n + 1) months",
      calendar: "(n + 1) calendar months",
      name: "month",
    },
    { form: "(1 / 0) month", written: "(1 / 0) month", calendar: "", name: "month", whole: false },
    ...(
      [
        ["2calendar months", "2 calendar months", "month"],
        ["(n)calendar weeks", "(n) calendar weeks", "calendar week"],
        ["-2calendar d", "2 calendar d", "calendar day"],
      ] as const
    ).map(([form, calendar, name]) => ({
      form,
      written: form.replace("-", ""),
      calendar,
      name,
      spaced: true as const,
    })),
    {
      form: "1.5calendar months",
      written: "1.5calendar months",
      calendar: "",
      name: "month",
      spaced: true,
      whole: false,
    },
    // A month or a year with capitals, whose error first names the unit in lowercase.
    {
      form: "5 Months",
      written: "5 Months",
      calendar: "5 calendar months",
      name: "month",
      capitals: "Months",
    },
    {
      form: "(2 YEARS)",
      written: "2 YEARS",
      calendar: "2 calendar years",
      name: "year",
      capitals: "YEARS",
    },
  ];
  const places: readonly (readonly [string, "calendar" | "words" | string])[] = [
    // Places that take any duration: the calendar unit compiles there.
    ["let d = #", "calendar"],
    ["global g = #", "calendar"],
    ["let d: calendarDuration = #", "calendar"],
    ["let d: duration | calendarDuration = #", "calendar"],
    ['function f(d = #) {\n  say "${d}"\n}', "calendar"],
    ["say #", "calendar"],
    ['say "${#}"', "calendar"],
    ["let d: calendarDuration | duration[] = #", "calendar"],
    ["global g: calendarDuration = 1 calendar month, default: #", "calendar"],
    // Places that take only an exact duration: a length in days or weeks compiles there.
    ["wait #", "A wait"],
    ["let d: duration = #", "'d'"],
    ["global g: duration? = #", "'g'"],
    ["function f(d: duration = #) {\n  wait d\n}", "'d'"],
    ['say "x", #', "Say pacing"],
    ["timer(duration: #)", "A timer"],
    ["global g: duration = #, default: 1 s", "'g'"],
    // Places whose type is not known here, and calculations: the fix in words.
    ["rest(#)", "words"],
    ["f2(#)", "words"],
    ["t.remaining = #", "words"],
    ["c = #", "words"],
    ['let x = toDate("2026-01-01") + #', "words"],
    ["let b = elapsed > #", "words"],
    ["let xs = [#]", "words"],
    ["let s: string = #", "words"],
    ["wait # + 1 h", "words"],
    ["let d: duration | duration[] = #", "words"],
    // Without a written type, a global's value and its start value fix each other's type.
    ["global g = #, default: 1 s", "words"],
    ["global g = 1 s, default: #", "words"],
  ];
  const space = "A unit needs a space before it.";
  for (const [place, advice] of places)
    for (const { form, written, calendar, name, spaced, whole, capitals } of forms) {
      const source = place.replace("#", form);
      const exact = advice !== "calendar" && advice !== "words";
      // A calendar amount must be whole, and a negative length is wrong whatever its unit, so no code form compiles:
      // the words name the choice that remains. A calendar day or week has no example in days or weeks.
      const unproved =
        (advice === "calendar" && whole === false) ||
        (exact && (form.startsWith("-") || name.startsWith("calendar")));
      const offered =
        unproved || advice === "words"
          ? null
          : advice === "calendar"
            ? calendar
            : name === "year"
              ? "365 days"
              : "30 days";
      const advised = exact
        ? `${advice} needs an exact length, and a ${name} has none. ${name.startsWith("calendar") ? "Leave out 'calendar' and put a space before the unit." : `Write the length in days or weeks${offered === null ? "" : `, as in '${offered}'`}.`}`
        : spaced
          ? offered === null
            ? space
            : `${space} Write '${offered}'.`
          : advice === "words"
            ? `A ${name} has no fixed length. For a length, use days or weeks. For a calendar step, write 'calendar' before the unit.`
            : unproved
              ? `A ${name} has no fixed length, and a calendar step needs whole months. Write the length in days or weeks.`
              : `A ${name} has no fixed length. Write '${offered}'.`;
      const expected =
        capitals === undefined
          ? advised
          : `'${capitals}' is not a unit. Units are written in lowercase. ${advised}`;
      assert.deepEqual(diagnostics(`${header}${source}\nexit`), [["TSP033", expected]], source);
      if (offered !== null) {
        const pasted = `${header}${source.replace(written, offered)}\nexit`;
        assert.notEqual(compileSource(pasted).plan, null, pasted);
      }
    }
});

for (const [part, source] of [
  ["days", `${DYNAMIC}let result = dynamic(9007199254740991 calendar days) + 1 calendar day\nexit`],
  ["months", `${DYNAMIC}let result = dynamic(9007199254740991 calendar months) * 2\nexit`],
] as const) {
  test(`calendar ${part} that exceed the whole number limit fail where computed`, () => {
    assert.equal(runtimeFailure(source), "TSR036", source);
  });
}

test("folding known durations takes work in proportion to the source", () => {
  const shapes: Record<string, (steps: number) => string> = {
    "number sums": (steps) => Array<string>(steps).fill("1").join(" + "),
    "duration sums": (steps) => Array<string>(steps).fill("1 day").join(" + "),
    "duration products": (steps) => `1 day${" * 1".repeat(steps)}`,
    "right-nested sums": (steps) => `${"1 day + (".repeat(steps)}1 day${")".repeat(steps)}`,
  };
  const folds = (source: string) =>
    withValidationTestStatistics((finish) => {
      // A fixture that fails to compile would measure a different path.
      assert.notEqual(compileSource(`let x = ${source}\nexit`).plan, null, source.slice(0, 40));
      return finish().counts.staticFolds ?? 0;
    });
  for (const [name, shape] of Object.entries(shapes)) {
    const [small, large] = [folds(shape(400)), folds(shape(800))];
    // Twice the steps take at most about twice the folds; refolding each operand's subtree would take four times.
    assert.ok(large <= 2.5 * small, `${name}: ${small} folds for 400 steps, ${large} for 800`);
  }
});

test("calendar durations survive saves and choices with their parts", async () => {
  const source =
    "let d = 1 calendar mo + 2 calendar d + 3 h\nlet e = 2 days\nlet pick = askChoice [1 calendar day, 1 calendar week]\nsay d\nsay e\nsay pick\nexit";
  const { save, restore } = await savedAtFirstStop(source);
  const restored = restore(save);
  const action = restored.view().foregroundAction;
  assert.ok(action?.kind === "interaction" && action.ui.kind === "choice");
  assert.deepEqual(
    action.ui.options.map((option) => option.text),
    ["1 calendar day", "7 calendar days"],
  );
  const completed = restored.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "choice",
    payload: { kind: "selectedOption", optionIndex: 1 },
  });
  assert.equal(completed.outcome.kind, "completed");
  assert.deepEqual(
    restored.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["1 calendar month 2 calendar days 3 hours", "2 days", "7 calendar days"],
  );
});
