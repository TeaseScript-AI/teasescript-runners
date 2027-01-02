import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { TemporalContext } from "../../../src/temporal.js";
import { freshPlay, playValid } from "../../helpers/runtime/emitted-play.js";
import { AMSTERDAM } from "../../helpers/runtime/temporal-fixtures.js";
import { generated } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";
import { fromHost } from "./from-host.js";

const test = skipping(baseTest, import.meta.url);

// Calls whose result the compiler can follow.
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

function start(source: string, temporalContext?: TemporalContext) {
  return playValid(source, temporalContext === undefined ? {} : { temporalContext });
}

function runSays(source: string, temporalContext?: TemporalContext): string[] {
  const { failure, said } = start(source, temporalContext);
  assert.equal(failure, null, JSON.stringify(failure));
  return said;
}

function failureOf(source: string, temporalContext?: TemporalContext) {
  return start(source, temporalContext).failure;
}

/** The says of `session` observed at 1 s and run on. */
function finish(session: GeneratedRuntimeSession): string[] {
  session.observeTime(1_000, []);
  return session.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

test("ISO text converts to date and time values whose fields, ISO text, and Unix values follow the calendar", () => {
  const moment = Date.UTC(2026, 9, 4, 12, 30);
  assert.deepEqual(
    runSays(
      [
        'let d = toDate("2026-10-04")',
        'let t = toTime("14:30:05.250")',
        "let dt = toDateTime(d, t)",
        'let ts = toAbsoluteDateTime("2026-10-04T14:30:00+02:00")',
        "say d.year",
        "say d.month",
        "say d.day",
        "say d.weekday",
        "say d.weekdayNumber",
        "say t.millisecond",
        "say dt.toISO()",
        "say toDate(dt).toISO()",
        "say toTime(dt).toISO()",
        "say ts.toISO()",
        "say ts.toSeconds()",
        "say ts.toMilliseconds()",
        'say toAbsoluteDateTime("1969-12-31T23:59:59.500Z").toSeconds()',
        "exit",
      ].join("\n"),
    ),
    [
      "2026",
      "10",
      "4",
      "Sunday",
      "7",
      "250",
      "2026-10-04T14:30:05.250",
      "2026-10-04",
      "14:30:05.250",
      "2026-10-04T12:30:00Z",
      String(moment / 1_000),
      String(moment),
      "-1",
    ],
  );
});

test("weekNumber and weekYear give the ISO 8601 week, whose Thursday decides the year", () => {
  const weeks = (dates: readonly string[]) =>
    runSays(
      [
        ...dates.map(
          (date) => `say "\${toDate("${date}").weekNumber} \${toDate("${date}").weekYear}"`,
        ),
        'let dt = toDateTime("2026-10-09T23:30")',
        'say "${dt.weekNumber} ${dt.weekYear}"',
        "exit",
      ].join("\n"),
    );
  // Derived by hand: 2024-12-30 is the Monday before Thursday 2025-01-02, and 2021-01-01 the Friday after Thursday
  // 2020-12-31. A 400-year cycle is whole weeks, so 0000-01-01 and 9999-12-31 fall like 2000-01-01 and 1999-12-31, both
  // in week 52 of 1999. 2026-01-01 is a Thursday, so week 41 of 2026 starts on Monday 2026-10-05.
  assert.deepEqual(
    weeks([
      "2024-12-30",
      "2025-01-01",
      "2021-01-01",
      "2021-01-04",
      "2020-12-31",
      "0000-01-01",
      "9999-12-31",
    ]),
    ["1 2025", "1 2025", "53 2020", "1 2021", "53 2020", "52 -1", "52 9999", "41 2026"],
  );
});

test("text known only at runtime converts, falls back to default:, or fails with a reason", () => {
  assert.deepEqual(
    runSays(
      DYNAMIC +
        [
          'say toDate(dynamic("2026-10-04")).toISO()',
          'say toDate(dynamic("2026-02-30"), default: toDate("2000-01-01")).toISO()',
          'let backup = toAbsoluteDateTime("2000-01-01T00:00:00Z")',
          'say toAbsoluteDateTime(dynamic("2026-10-04T12:30"), default: backup).toISO()',
          "exit",
        ].join("\n"),
    ),
    ["2026-10-04", "2000-01-01", "2000-01-01T00:00:00Z"],
  );
  const { failure } = playValid("let day = toDate(invalidDate)\nexit", {
    globals: { invalidDate: "2026-02-30" },
    warnings: ["TSV078"],
  });
  assert.equal(failure?.code, "TSR058");
  assert.match(failure?.message ?? "", /to a date: February 2026 has 28 days\./u);
  const notIso = playValid("let day = toTime(badTime)\nexit", {
    globals: { badTime: "2:30 PM" },
    warnings: ["TSV078"],
  }).failure;
  assert.equal(notIso?.code, "TSR058");
  assert.equal(
    notIso?.message,
    `toTime(...) cannot convert text (string) "2:30 PM" to a time. The text must be ISO time text such as "14:30". Give a fallback with 'default:' if the value may not convert.`,
  );
});

const PRESENTATION_SOURCE = [
  'let d = toDate("2026-10-04")',
  'let dt = toDateTime("2026-10-04T18:30:05")',
  'let ts = toAbsoluteDateTime("2026-10-04T16:30:00Z")',
  "say d",
  'say "Dinner at ${dt}"',
  "say ts",
  "say dt.formatDate()",
  "say dt.formatTime()",
  'let mixed: list[date | time | datetime | absoluteDateTime] = [d, toTime("14:30"), dt, ts]',
  "say mixed",
  "exit",
].join("\n");
test("say, interpolation and format use the captured presentation", () => {
  assert.deepEqual(runSays(PRESENTATION_SOURCE, AMSTERDAM), [
    "4-10-2026",
    "Dinner at 4-10-2026, 18:30:05",
    "4-10-2026, 18:30",
    "4-10-2026",
    "18:30:05",
    "[<date 2026-10-04>, <time 14:30>, <datetime 2026-10-04 18:30:05>, <absoluteDateTime 2026-10-04T16:30:00Z>]",
  ]);
});
test("a value that is no text is shown as it stands, also a date whose local form begins like a list item, in a say, a question, a changed message and a form field's description (#7859, #7950)", () => {
  const presentation = {
    ...AMSTERDAM.presentation,
    date: "{day}. {month}. {year}",
    dateTime: "{day}. {month}. {year} {hour}:{minute}",
  };
  const shown = (body: string) =>
    start(`let d = toDate("2026-10-14")\n${body}\nexit`, {
      ...AMSTERDAM,
      presentation,
    }).events.flatMap((event) =>
      event.kind === "say" || event.kind === "messageUpdated"
        ? [[event.text, ...event.content.blocks.map(({ kind }) => kind)]]
        : [],
    );
  const date = ["14. 10. 2026", "paragraph"];
  assert.deepEqual(shown('say toDateTime("2026-10-14T14:05"), instant'), [
    ["14. 10. 2026 14:05", "paragraph"],
  ]);
  assert.deepEqual(shown("let name = askText d"), [date]);
  assert.deepEqual(shown('let name = askText prose "1. Name"'), [["Name", "list"]]);
  assert.deepEqual(
    shown("let r = askForm(fields: { ok: { value: false, description: /[a]*b*/ } })"),
    [["ok: /[a]*b*/", "paragraph"]],
  );
  assert.deepEqual(shown('let line = say d, instant\nline.text += " **now**"'), [
    date,
    ["14. 10. 2026 now", "paragraph"],
  ]);
  // A script reads a message's text back: a value the parse shows as it stands is not escaped in it.
  assert.deepEqual(shown('let line = say -3.5, instant\nsay line.text == "-3.5", instant'), [
    ["-3.5", "paragraph"],
    ["true", "paragraph"],
  ]);
});

test("say, interpolation and format use the neutral presentation", () => {
  assert.deepEqual(runSays(PRESENTATION_SOURCE).slice(0, 3), [
    "2026-10-04",
    "Dinner at 2026-10-04 18:30:05",
    "2026-10-04 16:30",
  ]);
});

test("askChoice shows date options in the captured presentation and returns the chosen date", () => {
  const { session } = start(
    'let picked = askChoice [toDate("2026-10-04"), toDate("2026-10-05")]\nsay picked.toISO()\nexit',
    AMSTERDAM,
  );
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction" && action.ui.kind === "choice");
  assert.deepEqual(
    action.ui.options.map((option) => option.text),
    ["4-10-2026", "5-10-2026"],
  );
  const completed = session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "choice",
    payload: { kind: "selectedOption", optionIndex: 1 },
  });
  assert.equal(completed.outcome.kind, "completed");
  assert.deepEqual(
    session.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["2026-10-05"],
  );
});

test("ordering, equality, and set membership compare kind and value", () => {
  assert.deepEqual(
    runSays(
      [
        'let d = toDate("2026-10-04")',
        'say d < toDate("2026-10-05")',
        'say toTime("23:59") > toTime("00:00")',
        'say toDateTime("2026-10-04T23:00") < toDateTime("2026-10-05T01:00")',
        'say toAbsoluteDateTime("2026-10-04T12:00:00Z") == toAbsoluteDateTime("2026-10-04T14:00:00+02:00")',
        'say d == toDate("2026-10-04")',
        'let days = set[d, toDate("2026-10-04"), toDate("2026-10-05")]',
        "say days.length",
        'say days.contains(toDate("2026-10-04"))',
        "say set[1 h, 60 min].length",
        'say [d] == [toDate("2026-10-04")]',
        "exit",
      ].join("\n"),
    ),
    ["true", "true", "true", "true", "true", "2", "true", "1", "true"],
  );
});

test("ordering temporal values of different kinds fails at runtime", () => {
  const failure = playValid(
    'let wrong = dynamic(toDate("2026-10-04")) < dynamic(toTime("14:30"))\nexit',
    fromHost(["TSV043", "TSV043"]),
  ).failure;
  assert.equal(failure?.code, "TSR009");
  assert.equal(
    playValid(
      'let wrong = dynamic(toAbsoluteDateTime("2026-10-04T12:00:00Z")) < dynamic(toDate("2026-10-04"))\nexit',
      fromHost(["TSV043", "TSV043"]),
    ).failure?.message,
    "'<' orders two values of the same kind, such as two dates or two absolute dates and times, but these are an absolute date and time and a date.",
  );
});

test("sort, min, and max order date and time values of one kind", () => {
  assert.deepEqual(
    runSays(
      [
        'let days = [toDate("2026-10-05"), toDate("2025-12-31"), toDate("2026-10-04")]',
        "days.sort()",
        'say days.join(", ")',
        'let first: time = min(toTime("14:30"), toTime("09:15:30"), toTime("23:00"))',
        "say first.toISO()",
        'say max(toAbsoluteDateTime("2026-10-04T12:00:00Z"), toAbsoluteDateTime("2026-10-04T13:00:00+02:00")).toISO()',
        'say max(toDateTime("2026-10-04T18:00"), toDateTime("2026-10-04T18:00:00.001")).toISO()',
        "exit",
      ].join("\n"),
    ),
    [
      "2025-12-31, 2026-10-04, 2026-10-05",
      "09:15:30",
      "2026-10-04T12:00:00Z",
      "2026-10-04T18:00:00.001",
    ],
  );
  // #6372, case 28.3: the declared union permits a mixed list, so the warning names both types.
  const sorted = compileSource(
    'let mixed: list[date | time] = [toDate("2026-10-04"), toTime("14:30")]\nmixed.sort()\nexit',
  );
  assert.notEqual(sorted.plan, null);
  assert.deepEqual(
    sorted.diagnostics.map(({ severity, code, message }) => [severity, code, message]),
    [
      [
        "warning",
        "TSV043",
        "sort() sorts elements of one type, but 'mixed' may hold both dates and times here. If it does, the Tease stops with an error at this line.",
      ],
    ],
  );
  // #6410: the sort warning omits that the elements come from the host.
  const mixedSort = playValid(
    'let mixed = [dynamic(toDate("2026-10-04")), dynamic(toTime("14:30"))]\nmixed.sort()\nexit',
    fromHost(["TSV043"]),
  ).failure;
  assert.equal(mixedSort?.code, "TSR060");
  assert.equal(
    mixedSort?.message,
    "sort() needs elements of one kind, but this list has dates and times.",
  );
  assert.equal(
    failureOf(
      `${DYNAMIC}let x = max(dynamic(toDate("2026-10-04")), dynamic(toDateTime("2026-10-04T18:00")))\nexit`,
    )?.code,
    "TSR059",
  );
});

test("min rejects a date and a time together at compile time", () => {
  const compiled = compileSource('let x = min(toDate("2026-10-04"), toTime("14:30"))\nexit');
  assert.deepEqual(
    compiled.diagnostics.map(({ severity, message }) => [severity, message]),
    [
      [
        "error",
        "min(...) needs values of one kind, but this is a time and an earlier one is a date.",
      ],
    ],
  );
});

test("exact durations move absolute dates and times, and conversions go through the captured zone", () => {
  assert.deepEqual(
    runSays(
      [
        // 24 elapsed hours after 18:00 on the eve of summer time is 19:00; the difference stays 24 h.
        'let dinner = toDateTime("2026-03-28T18:00")',
        "say (dinner.toAbsoluteDateTime() + 24 h).toDateTime().toISO()",
        "say (dinner.toAbsoluteDateTime() + 24 h) - dinner.toAbsoluteDateTime()",
        // A result in the repeated autumn hour is read back as its earlier occurrence.
        'let late = toDateTime("2026-10-24T03:30")',
        "let later = (late.toAbsoluteDateTime() + 24 h).toDateTime()",
        "say later.toISO()",
        "say later.toAbsoluteDateTime() - late.toAbsoluteDateTime()",
        'let start = toAbsoluteDateTime("2026-10-04T12:00:00Z")',
        "say (start + 90 min).toISO()",
        "say (start + 90 min) - start",
        "say (start + 1 ms).toISO()",
        "say dinner.toAbsoluteDateTime().toISO()",
        'say toAbsoluteDateTime("2026-03-29T01:30:00Z").toDateTime().toISO()',
        // 02:30 does not exist on 29 March; it moves forward by the skipped hour.
        'say toDateTime("2026-03-29T02:30").toAbsoluteDateTime().toISO()',
        "exit",
      ].join("\n"),
      AMSTERDAM,
    ),
    [
      "2026-03-29T19:00",
      "1 day",
      "2026-10-25T02:30",
      "23 hours",
      "2026-10-04T13:30:00Z",
      "1 hour 30 minutes",
      "2026-10-04T12:00:00.001Z",
      "2026-03-28T17:00:00Z",
      "2026-03-29T03:30",
      "2026-03-29T01:30:00Z",
    ],
  );
  const failure = failureOf(
    'let x = toDateTime("2101-07-01T12:00").toAbsoluteDateTime()\nexit',
    AMSTERDAM,
  );
  assert.equal(failure?.code, "TSR063");
  assert.match(failure?.message ?? "", /1970 through 2099/u);
});

test("a save keeps temporal values and the captured context", async () => {
  const source =
    'let d = toDate("2026-10-04")\nlet s = set[d, toDate("2026-10-05")]\nwait 1 s\nsay d\nsay s\nexit';
  const { session, restore } = await freshPlay(source, { temporalContext: AMSTERDAM });
  session.run();
  assert.equal(session.view().status, "waiting");
  const saved = session.exportSave();
  const restored = restore(saved);
  assert.equal(restored.exportSave(), saved);
  const resumed = finish(restored);
  assert.deepEqual(resumed, ["4-10-2026", "[<date 2026-10-04>, <date 2026-10-05>]"]);
  assert.deepEqual(finish(session), resumed);
});

test("typed storage keeps date and time kinds apart from each other and from text", () => {
  assert.deepEqual(
    runSays(
      [
        'save toDate("2026-10-04") as "day"',
        'save toAbsoluteDateTime("2026-10-04T12:00:00Z") as "moment"',
        'let day: date = load "day", default: toDate("2026-01-01")',
        'let moment: absoluteDateTime = load "moment", default: toAbsoluteDateTime("2026-01-01T00:00:00Z")',
        "say day.toISO()",
        "say moment.toISO()",
        "exit",
      ].join("\n"),
    ),
    ["2026-10-04", "2026-10-04T12:00:00Z"],
  );
  const { failure } = playValid(
    // A key computed at runtime has no type, so its value is checked where it is stored.
    'save "2026-10-04" as "day"\nlet day: date = load "d" + "ay", default: toDate("2026-01-01")\nexit',
    { warnings: ["TSV041"] },
  );
  assert.notEqual(failure, null);
  assert.match(failure?.message ?? "", /a date/u);
});

test("a fresh session rejects a malformed temporal context", async () => {
  const build = await generated('say "ready"\nexit');
  for (const temporalContext of [
    { zone: AMSTERDAM.zone },
    {
      ...AMSTERDAM,
      zone: {
        ...AMSTERDAM.zone,
        transitions: [
          [1, 3_600],
          [1, 7_200],
        ],
      },
    },
    { ...AMSTERDAM, presentation: { ...AMSTERDAM.presentation, hourCycle: "h13" } },
  ])
    assert.throws(
      // Host input arrives as JSON data, which the fresh-session boundary validates.
      () => createFreshGeneratedSession(build, JSON.parse(JSON.stringify({ temporalContext }))),
      RangeError,
    );
});

test("copies of a set hold their own date members", () => {
  const { said } = playValid(
    'let original = set[toDate("2026-10-04")]\nlet copy = original\ninspect(copy)\nsay original\nsay copy\nexit',
    {
      builtins: {
        inspect: (call) => {
          const set = call.positional[0];
          assert.ok(typeof set === "object" && set !== null && set.kind === "set");
          // The builtin receives its own copy, so changing it changes neither variable.
          Object.assign(set.items[0]!, { day: 5 });
          return null;
        },
      },
    },
  );
  assert.deepEqual(said, ["[<date 2026-10-04>]", "[<date 2026-10-04>]"]);
});

test("a session keeps the context it started with, whatever the host does with its own copy", async () => {
  const context = structuredClone(AMSTERDAM);
  const { session, restore } = await freshPlay(
    'let d = toDate("2026-10-04")\nwait 1 s\nsay d\nexit',
    { temporalContext: context },
  );
  session.run();
  Object.assign(context.presentation, { date: "{year}/{month}/{day}" });
  const restored = restore(session.exportSave());
  assert.deepEqual(finish(session), ["4-10-2026"]);
  assert.deepEqual(finish(restored), ["4-10-2026"]);
});

test("a speaker's name may be any shown value, in the captured presentation", () => {
  const { failure, events } = start(
    'speaker vera {}\nvera.firstName = toDate("2026-10-04")\nsay as vera "hello"\nexit',
    AMSTERDAM,
  );
  assert.equal(failure, null, JSON.stringify(failure));
  const said = events.find((event) => event.kind === "say");
  assert.ok(said?.kind === "say");
  assert.equal(said.speaker?.displayName, "4-10-2026");
});
