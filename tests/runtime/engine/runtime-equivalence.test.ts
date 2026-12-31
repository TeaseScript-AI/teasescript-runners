import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { HANDLE_MEMBERS, type HandleKind, handleProperty } from "../../../src/handle-members.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { type PlayOptions, playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Plays on generated code, restored and forked at each stop where the source waits. Loops, copies and the paths of
// stores and methods in general are `tests/compiler-javascript/{loops,stores,held-append-family}.test.ts`'s; these
// are the list warnings, the prepared receivers' edge cases and the generator across saves.

/**
 * `source` played to its end on generated code; continued at each stop (`playContinued`, each media playing
 * `mediaDurationMs`) when it waits, else to its first stop: what it said and its failure, which it has when `ending` is
 * `failed`.
 */
async function play(
  source: string,
  {
    ending = "halted",
    mediaDurationMs,
    ...given
  }: { ending?: "halted" | "failed"; mediaDurationMs?: number } & PlayOptions = {},
) {
  const { status, said, failure, events } = playValid(source, given);
  if (status === "waiting")
    return playContinued(source, {
      ...given,
      ending,
      ...(mediaDurationMs === undefined ? {} : { mediaDurationMs }),
    });
  assert.equal(status, ending, source);
  return { said, failure, events };
}

test("a list's warnings come in the order its changes ran, each with its own sequence", () => {
  const { events, said, session } = playValid(
    ["let values = [1]", "values.remove(2)", "values.remove(2)", "say values", "exit"].join("\n"),
  );
  assert.deepEqual(
    events.map((event) => [event.kind, event.kind === "developerWarning" ? event.code : null]),
    [
      ["developerWarning", "TSW002"],
      ["developerWarning", "TSW002"],
      ["say", null],
      ["exit", null],
    ],
  );
  // Each event has its own sequence, and the session hands none of them out again.
  assert.deepEqual(
    events.map((event) => event.sequence),
    [1, 2, 3, 4],
  );
  assert.equal(session.view().nextEventSequence, 5);
  assert.deepEqual(said, ["[1]"]);
});

test("a prepared receiver whose index removes its ancestor is the index error where the path leads after the index", async () => {
  // The index empties `rows` after `rows[0]` was resolved; the path is checked where it leads once the index ran (V30 §5).
  for (const change of [
    "rows[0][rows.removeFirst().length - 1].add(dynamic(7))",
    "rows[0][rows.removeFirst().length - 1][0] = 7",
  ]) {
    const result = await play(
      [
        "function dynamic(value) {",
        "    return value",
        "}",
        "let rows = [[[0]]]",
        change,
        "say rows",
        "exit",
      ].join("\n"),
      { ending: "failed" },
    );

    assert.equal(result.failure?.code, "TSR025", change);
  }
});

test("a prepared receiver whose argument removes or clears its entry is the missing entry where it is used", async () => {
  // The argument takes the receiver's entry out of its dict or list, so the path leads nowhere when the change is made
  // (V30 §5); an entry the receiver does not go through takes the change.
  for (const [change, said] of [
    ['table["k"].add(dynamic(table.remove("k").length))', "TSR061"],
    ['table["k"].add(dynamic(({ drop: table.clear(), n: 5 }).n))', "TSR061"],
    ['table["j"].add(dynamic(table.remove("k").length))', 'dict{ "j": [1, 1] }'],
    ['nested["k"]["m"][dynamic(({ drop: nested.remove("k"), i: 0 }).i)] = 9', "TSR061"],
    ["rows[0].add(dynamic(({ drop: rows.clear(), n: 5 }).n))", "TSR025"],
  ] as const) {
    const subject = change.split(/[[.]/u, 1)[0]!;
    const fails = said.startsWith("TSR");
    const result = await play(
      [
        "function dynamic(value) {",
        "    return value",
        "}",
        'let table = dict{ "k": [0], "j": [1] }',
        'let nested = dict{ "k": dict{ "m": [0] } }',
        "let rows = [[0], [1]]",
        change,
        `say ${subject}`,
        "exit",
      ].join("\n"),
      { ending: fails ? "failed" : "halted" },
    );

    if (fails) assert.equal(result.failure?.code, said, change);
    else assert.deepEqual(result.said, [said], change);
  }
});

test("a list joined with += under a prepared receiver is changed where the receiver's path leads afterwards", async () => {
  // `rows += more` stores a new list in `rows` (V30 §16); the receiver `rows[0]` is used in it (V30 §5).
  const result = await play(
    [
      "let rows = [[0]]",
      "function grow: integer {",
      "    rows += [[1]]",
      "    return 7",
      "}",
      "rows[0].add(grow())",
      "say rows",
      "exit",
    ].join("\n"),
  );

  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["[[0, 7], [1]]"]);
});

test("a prepared receiver whose index adds the value it names takes the change where the path leads after the index", async () => {
  // The index adds the element or entry it names, and the path is checked where it leads once the index ran.
  for (const [setup, change, shown, expected] of [
    [
      "let rows = [[0]]\nfunction pick {\n    rows.add([1])\n    return 1\n}",
      "rows[pick()].add(dynamic(7))",
      "rows",
      "[[0], [1, 7]]",
    ],
    [
      'let table = dict{}\nfunction pick {\n    table["added"] = [0]\n    return "added"\n}',
      "table[pick()].add(dynamic(7))",
      'table["added"]',
      "[0, 7]",
    ],
    [
      "let state = { rows: [] }\nfunction pick {\n    state.rows.add([0])\n    return 0\n}",
      "state.rows[pick()].add(dynamic(7))",
      "state",
      "{ rows: [[0, 7]] }",
    ],
    [
      "let rows = [[0]]",
      "rows[({ grow: rows.add([1]), index: 1 }).index].add(dynamic(7))",
      "rows",
      "[[0], [1, 7]]",
    ],
    [
      "let rows = [[0]]",
      "rows[({ grow: rows.add([1]), index: 1 }).index][0] = dynamic(7)",
      "rows",
      "[[0], [7]]",
    ],
  ] as const) {
    const result = await play(
      [
        "function dynamic(value) {",
        "    return value",
        "}",
        setup,
        change,
        `say ${shown}`,
        "exit",
      ].join("\n"),
      {},
    );

    assert.deepEqual(result.said, [expected], change);
  }
});

test("a prepared receiver that leads nowhere fails", async () => {
  // The index adds the element to a list that it then removes from `rows`, so the path leads to no element.
  for (const change of [
    "rows[0][({ grow: rows[0].add([0]), drop: rows.removeFirst(), index: 0 }).index].add(dynamic(7))",
    "rows[0][({ grow: rows[0].add([0]), drop: rows.removeFirst(), index: 0 }).index][0] = dynamic(7)",
  ]) {
    const result = await play(
      [
        "function dynamic(value) {",
        "    return value",
        "}",
        "let rows = [[]]",
        change,
        "say rows",
        "exit",
      ].join("\n"),
      { ending: "failed" },
    );

    assert.equal(result.failure?.code, "TSR025", change);
    assert.deepEqual(result.said, [], change);
  }
});

test("a prepared receiver through any property that its value does not hold fails where it is used, not where it is read", async () => {
  // The receiver `subject.<property>` is prepared before its index runs, which then fails, as no such property is a list.
  // A value comes from the host's `dynamic`, so its type is known only when the script runs (V30 §13); the host gives no
  // handle, so a handle comes through the script's own identity function. Its property that may be `null` the compiler
  // leaves to the run (V30 §13); an index into one it types (accepted record r4-529) is V30's compile error.
  const host = {
    builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! },
    warnings: ["TSV043", "TSV043", "TSV043"],
  };
  const identity = "function dynamic(value) {\n    return value\n}\n";
  const dateFields = ["year", "month", "day", "weekday", "weekdayNumber", "weekNumber", "weekYear"];
  const timeFields = ["hour", "minute", "second", "millisecond"];
  const cases: [setup: string, properties: readonly string[], options: PlayOptions][] = [
    ['let subject = dynamic("abc")', ["length"], host],
    ["let subject = dynamic(1 calendar month)", ["months", "days", "exactOffset"], host],
    ['let subject = dynamic(toDate("2026-10-05"))', dateFields, host],
    ['let subject = dynamic(toTime("20:15"))', timeFields, host],
    [
      'let subject = dynamic(toDateTime(toDate("2026-10-05"), toTime("20:15")))',
      [...dateFields, ...timeFields],
      host,
    ],
  ];
  const handles: [setup: string, kind: HandleKind, properties: readonly string[]][] = [
    [
      'let clock = timer async 10 s {\n    say "done"\n}\nlet subject = dynamic(clock)',
      "timer",
      [...Object.keys(HANDLE_MEMBERS.timer.properties), "state.length"],
    ],
    [
      'let sound = playAudio async "a.mp3"\nlet subject = dynamic(sound)',
      "media",
      Object.keys(HANDLE_MEMBERS.media.properties),
    ],
    [
      "let view = showCamera stage\nlet subject = dynamic(view)",
      "camera",
      Object.keys(HANDLE_MEMBERS.camera.properties),
    ],
  ];
  for (const [setup, properties, options] of cases)
    for (const property of properties) {
      const result = await play(`${setup}\nlet probe = subject.${property}[dynamic(0)]\nexit`, {
        ...options,
        ending: "failed",
      });
      // Not TSR017: the runtime read the property while preparing the receiver.
      assert.equal(result.failure?.code, "TSR008", `${setup}: ${property}`);
    }
  for (const [setup, kind, properties] of handles)
    for (const property of properties) {
      const source = `${identity}${setup}\nlet probe = subject.${property}[dynamic(0)]\nexit`;
      if (handleProperty(kind, property.split(".")[0]!)?.nullable !== true) {
        assert.deepEqual(
          compileSource(source).diagnostics.map(
            (diagnostic) => `${diagnostic.severity} ${diagnostic.code}`,
          ),
          ["error TSV043"],
          `${setup}: ${property}`,
        );
        continue;
      }
      const result = await play(source, {
        ending: "failed",
        mediaDurationMs: 1_000,
        warnings: Array<string>(property.split(".").length + 1).fill("TSV043"),
      });
      assert.equal(result.failure?.code, "TSR008", `${setup}: ${property}`);
    }
  // A receiver that a method uses keeps working through such a property.
  const said = await play(
    [
      "function dynamic(value) {",
      "    return value",
      "}",
      'let day = toDate("2026-10-05")',
      'say day.weekday.startsWith(dynamic("Mon"))',
      "exit",
    ].join("\n"),
    {},
  );
  assert.deepEqual(said.said, ["true"]);
});

test("a draw after a restored or forked stop takes the generator where the stop left it", async () => {
  const draws = [
    'let values = ["a", "b", "c", "d"]',
    "say values.random()",
    "wait 1 s",
    "say random()",
    "wait 1 s",
    "say randomInteger(1..=6)",
    "wait 1 s",
    "say chance(50)",
    "exit",
  ].join("\n");
  const once = await playContinued(draws, { seed: 0x2468_ace1 });
  assert.equal(once.said.length, 4);
  // Another seed draws otherwise: the plays above take the seed's generator.
  assert.notDeepEqual((await playContinued(draws, { seed: 7 })).said, once.said);
});
