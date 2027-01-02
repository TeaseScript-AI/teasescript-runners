import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

function codes(source: string): [string, string][] {
  return diagnostics(source).map(([code, , text]) => [code, text]);
}

test("absoluteDateTime is a type name for annotations and type tests, and a protected name", () => {
  assert.deepEqual(
    codes(
      [
        "function latest(moments: list[absoluteDateTime], backup: absoluteDateTime?): absoluteDateTime? {",
        "    return backup",
        "}",
        "function kind(value: date | time | datetime | absoluteDateTime): string {",
        '    if value is absoluteDateTime { return "moment" }',
        '    return "local"',
        "}",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  assert.deepEqual(
    diagnostics(
      'function f(at: absoluteDateTime) {\n    at = "2026-10-04T12:30:00Z"\n}\nf(getAbsoluteDateTime())\nexit',
    ),
    [
      [
        "TSV041",
        `'at' is declared as an absolute date and time, so it cannot take text (string). Convert the text with 'toAbsoluteDateTime("2026-10-04T12:30:00Z")'.`,
        '"2026-10-04T12:30:00Z"',
      ],
    ],
  );
  assert.deepEqual(codes("let absoluteDateTime = 1"), [["TSV001", "absoluteDateTime"]]);
});

test("the earlier timestamp names are compile errors that name the fix", () => {
  assert.deepEqual(diagnostics("let started: timestamp = getAbsoluteDateTime()\nexit"), [
    ["TSP021", "'timestamp' is not a type. Use 'absoluteDateTime'.", "timestamp"],
  ]);
  assert.deepEqual(
    diagnostics(
      [
        "let started = getTimestamp()",
        'let parsed = toTimestamp("2026-10-04T12:30:00Z")',
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV018", "Unknown function 'getTimestamp'. Use 'getAbsoluteDateTime'.", "getTimestamp"],
      ["TSV018", "Unknown function 'toTimestamp'. Use 'toAbsoluteDateTime'.", "toTimestamp"],
    ],
  );
  // The earlier method name is an error on any value, also one whose type the compiler does not know.
  for (const source of [
    'let moment = toDateTime("2026-10-04T18:00").toTimestamp()\nexit',
    "function identity(value) {\n    return value\n}\nlet t = identity(getDateTime()).toTimestamp()\nexit",
    "function f(v: datetime | absoluteDateTime) {\n    return v.toTimestamp()\n}\nexit",
  ])
    assert.deepEqual(
      diagnostics(source),
      [["TSV018", "Unknown method 'toTimestamp'. Use 'toAbsoluteDateTime()'.", "toTimestamp"]],
      source,
    );
  // The earlier names stay protected, so an author's own declaration cannot hide the fix.
  assert.deepEqual(codes("let timestamp = 1\nlet getTimestamp = 2"), [
    ["TSV001", "timestamp"],
    ["TSV001", "getTimestamp"],
  ]);
});

test("conversions read ISO text and convert between temporal kinds", () => {
  assert.deepEqual(
    codes(
      [
        'let day: date = toDate("2026-10-04")',
        'let clock: time = toTime("14:30:15.250")',
        'let dinner: datetime = toDateTime("2026-10-04T18:00")',
        'let started: absoluteDateTime = toAbsoluteDateTime("2026-10-04T14:30:00+02:00")',
        "let combined: datetime = toDateTime(day, clock)",
        "let same: date = toDate(day, default: day)",
        "let part: time = toTime(dinner)",
        'let utc: absoluteDateTime = toAbsoluteDateTime("2026-10-04T12:30:00Z", default: started)',
        "function read(text: string): date {",
        "    return toDate(text)",
        "}",
        "exit",
      ].join("\n"),
    ),
    [],
  );
});

test("constant text that is not a valid value is a compile error", () => {
  const cases = [
    [
      'toDate("4-10-2026")',
      'toDate(...) cannot convert text (string) "4-10-2026" to a date. The text must be ISO date text such as "2026-10-04".',
    ],
    [
      'toDate("2026-02-30")',
      'toDate(...) cannot convert text (string) "2026-02-30" to a date: February 2026 has 28 days.',
    ],
    [
      'toTime("2:30 PM")',
      'toTime(...) cannot convert text (string) "2:30 PM" to a time. The text must be ISO time text such as "14:30".',
    ],
    [
      'toDateTime("2026-10-04T18:00Z")',
      'toDateTime(...) cannot convert text (string) "2026-10-04T18:00Z" to a date and time. The text must be local ISO date and time text without an offset, such as "2026-10-04T18:00".',
    ],
    [
      'toAbsoluteDateTime("2026-10-04T12:30")',
      'toAbsoluteDateTime(...) cannot convert text (string) "2026-10-04T12:30" to an absolute date and time. The text must be ISO text with Z or an offset, such as "2026-10-04T12:30:00Z".',
    ],
  ] as const;
  for (const [call, message] of cases) {
    const text = /"[^"]*"/u.exec(call)![0];
    assert.deepEqual(diagnostics(`let value = ${call}\nexit`), [["TSV043", message, text]], call);
  }
});

test("conversions report wrong arguments, argument counts, and named arguments", () => {
  assert.deepEqual(
    diagnostics(
      [
        "function check(dinner: datetime, started: absoluteDateTime) {",
        "    let a = toDate(5)",
        "    let b = toAbsoluteDateTime(dinner)",
        "    let c = toDateTime(started)",
        '    let d = toDateTime("2026-10-04", toTime("18:00"))',
        '    let e = toDate("2026-10-04", default: "2026-10-04")',
        "}",
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV043",
        "toDate(...) converts text, a date, or a date and time, not a whole number (integer).",
        "5",
      ],
      [
        "TSV043",
        "toAbsoluteDateTime(...) converts text or an absolute date and time, not a date and time. Convert it with 'dinner.toAbsoluteDateTime()'.",
        "dinner",
      ],
      [
        "TSV043",
        "toDateTime(...) converts text, a date and time, or a date and a time, not an absolute date and time. Convert it with 'started.toDateTime()'.",
        "started",
      ],
      [
        "TSV043",
        "toDateTime(date, time) needs a date first, not text (string). Convert the text first with toDate(...).",
        '"2026-10-04"',
      ],
      ["TSV043", "toDate(...) needs a date as its default:, not text (string).", '"2026-10-04"'],
    ],
  );
  assert.deepEqual(
    diagnostics(
      [
        "let a = toDate()",
        'let b = toDateTime(toDate("2026-10-04"), toTime("18:00"), toTime("19:00"))',
        'let c = toDate("2026-10-04", fallback: 1)',
        "exit",
      ].join("\n"),
    ).map(([code, message]) => [code, message]),
    [
      ["TSV020", "toDate() takes 1 argument (value), received 0."],
      ["TSV020", "toDateTime() takes 1 argument (value) or 2 (date, time), received 3."],
      ["TSV022", "toDate() has no parameter 'fallback'. Its only named argument is 'default:'."],
    ],
  );
  assert.deepEqual(diagnostics('let day: date = "2026-10-04"\nexit'), [
    [
      "TSV041",
      "'day' is declared as date, so it cannot start as text (string). Convert the text with toDate(...).",
      '"2026-10-04"',
    ],
  ]);
});

test("date and time values have read-only fields and methods by kind", () => {
  assert.deepEqual(
    codes(
      [
        "function parts(day: date, clock: time, dinner: datetime, started: absoluteDateTime) {",
        "    let fields: integer = day.year + day.month + day.day + day.weekdayNumber",
        "    let clockFields: integer = clock.hour + clock.minute + clock.second + clock.millisecond",
        "    let both: integer = dinner.year + dinner.millisecond",
        "    let weeks: integer = day.weekNumber + day.weekYear + dinner.weekNumber + dinner.weekYear",
        "    let name: string = dinner.weekday",
        "    let texts: list[string] = [day.toISO(), clock.formatTime(), dinner.formatDateTime(), started.formatDate()]",
        "    let moment: absoluteDateTime = dinner.toAbsoluteDateTime()",
        "    let local: datetime = started.toDateTime()",
        "    let unix: integer = started.toSeconds() + started.toMilliseconds()",
        "}",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  assert.deepEqual(
    diagnostics(
      [
        "function parts(day: date, clock: time, started: absoluteDateTime) {",
        "    let a = clock.year",
        "    let b = started.hour",
        "    let c = day.formatTime()",
        "    let d = clock.toAbsoluteDateTime()",
        '    let e = day.formatDate("dd-MM")',
        "    day.year = 2027",
        "}",
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV043", "A time has no property 'year'.", "year"],
      [
        "TSV043",
        "An absolute date and time has no property 'hour'. Convert it first, as in 'started.toDateTime().hour'.",
        "hour",
      ],
      ["TSV043", "A date has no method 'formatTime'.", "formatTime"],
      ["TSV043", "A time has no method 'toAbsoluteDateTime'.", "toAbsoluteDateTime"],
      [
        "TSV020",
        "formatDate() takes no arguments, received 1. It shows the value in the player's own date and time format.",
        "formatDate",
      ],
      [
        "TSV043",
        "Property 'year' of a date cannot be assigned. Date and time values do not change.",
        "year",
      ],
    ],
  );
});

test("a comparison of weekday fields with values they never have gives a warning", () => {
  assert.deepEqual(
    diagnostics(
      [
        "function check(day: date) {",
        '    if day.weekday == "Saturday" or day.weekdayNumber == 7 { say "weekend" }',
        '    if day.weekday == "saturday" { say "never" }',
        '    if day.weekdayNumber != 0 { say "always" }',
        "}",
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV046",
        `'day.weekday' is always "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday" or "Sunday" here, so this comparison is always false.`,
        'day.weekday == "saturday"',
      ],
      [
        "TSV046",
        "'day.weekdayNumber' is always 1, 2, 3, 4, 5, 6 or 7 here, so this comparison is always true.",
        "day.weekdayNumber != 0",
      ],
    ],
  );
});

test("date and time values order within one kind; local values move by calendar units, absolute values by durations", () => {
  assert.deepEqual(
    codes(
      [
        "function moments(day: date, clock: time, dinner: datetime, started: absoluteDateTime, later: absoluteDateTime) {",
        "    let ordered: boolean = day <= day and clock > clock and dinner < dinner and started >= later",
        "    let same: boolean = day == dinner",
        "    let deadline: absoluteDateTime = started + 1 h - 30 min",
        "    let earlier: datetime = dinner - 1 calendar day",
        "    let tomorrow: date = day + 1 calendar day + 1 calendar month",
        "    let waited: duration = later - started",
        "    let days: calendarDuration = day - day",
        "    let moving = started",
        "    moving += 5 min",
        "}",
        "exit",
      ].join("\n"),
    ),
    // A date is never equal to a date and time, so comparing them is only the always-false warning (ADR 0021 rule 4.5).
    [["TSV046", "day == dinner"]],
  );
});

test("ordering and arithmetic across kinds or on other values name the kinds and the fix", () => {
  // The script calls `moments`, so its body runs.
  const source = [
    "function moments(day: date, clock: time, dinner: datetime, started: absoluteDateTime) {",
    "    let a = day < dinner",
    "    let b = dinner >= started",
    "    let c = started < 5",
    "    let d = clock + 1 h",
    "    let e = started + started",
    "    let f = started - dinner",
    "    let g = 1 h + started",
    "    let h = dinner + 5",
    "}",
    'let evening = toDateTime("2026-10-04T18:00")',
    'moments(toDate("2026-10-04"), toTime("18:00"), evening, evening.toAbsoluteDateTime())',
    "exit",
  ].join("\n");
  assert.deepEqual(
    compileSource(source).diagnostics.map((diagnostic) => [
      diagnostic.severity,
      diagnostic.code,
      diagnostic.message,
      source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
    ]),
    [
      [
        "TSV043",
        "'<' cannot combine a date and a date and time. A date compares only with another date. Compare its date, as in 'toDate(dinner)'.",
        "day < dinner",
      ],
      [
        "TSV043",
        "'>=' cannot combine a date and time and an absolute date and time.",
        "dinner >= started",
      ],
      [
        "TSV043",
        "'<' cannot combine an absolute date and time and a whole number (integer). Write an absolute date and time with the toAbsoluteDateTime function, as in 'toAbsoluteDateTime(\"2026-12-31T18:30:00Z\")'.",
        "started < 5",
      ],
      [
        "TSV043",
        "'+' needs a duration, a calendar duration, or an absolute date and time, but 'clock' is a time. Arithmetic on a time is not available. Combine it with a date first, with the toDateTime function.",
        "clock",
      ],
      ["TSV043", "'+' needs a duration, but 'started' is an absolute date and time.", "started"],
      [
        "TSV043",
        "'-' needs a duration or an absolute date and time, but 'dinner' is a date and time.",
        "dinner",
      ],
      [
        "TSV043",
        "'+' needs a duration or a calendar duration, but 'started' is an absolute date and time. Write the absolute date and time first, as in 'getAbsoluteDateTime() + 90 min'.",
        "started",
      ],
      [
        "TSV043",
        "'+' cannot combine a date and time and a whole number (integer). A date and time moves by calendar units, as in 'getDateTime() + 3 calendar days'. To move a date and time by hours, convert the date and time for the sum, as in '(getDateTime().toAbsoluteDateTime() + 3 h).toDateTime()'.",
        "dinner + 5",
      ],
    ].map((diagnostic) => ["error", ...diagnostic]),
  );
});

test("date and time values show as text, give buttons, and are set elements", () => {
  assert.deepEqual(
    codes(
      [
        "function show(day: date, clock: time, dinner: datetime, started: absoluteDateTime) {",
        '    say "${day} ${clock} ${dinner} ${started} ${[day, day]}"',
        "    showButton started",
        "    let answer = askText dinner",
        '    let pick: date = askChoice day, toDate("2026-10-05")',
        '    let moment = askChoice [{ text: "Now", value: started }, { text: "Later", value: started + 1 h }]',
        '    let days: set[date] = set[day, toDate("2026-10-05")]',
        "    let spans: set[duration] = set[1 h, 2 h]",
        "    let mixed: set[time | absoluteDateTime] = set[]",
        "}",
        "exit",
      ].join("\n"),
    ),
    [],
  );
});
