import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type BuildTable,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import type { DebugEventRow } from "../../../src/runtime/debug/event-holds.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { skipping } from "../../helpers/core-refusals.js";
import { testPlace } from "../../helpers/resume-place.js";

const test = skipping(baseTest, import.meta.url);

// What the build load checks of a debug build's table (`debug-marks.ts`, `debug-events.ts`): its marks and its event
// rows as outside data, the driver-only rows of a table with `transferCleanup` (#4476), each refusal by name, and a
// release build's table without them.

const SOURCE = 'global g = 1\nlet n = 2\nif n > 1 {\n  say "big", instant\n}\nexit';

function compiled(): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source: SOURCE }]);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

const NO_PROGRAM: ProgramFunction<GeneratedLibrary> = () => {
  throw new Error("The load does not call the program.");
};

function asTable(table: unknown): BuildTable {
  // EVIDENCE: validation: `loadBuild` reads each field of a table as outside data, which these tests change.
  return table as BuildTable;
}

function copied(
  table: unknown,
): Record<string, unknown> & { debug: { marks: Record<string, unknown>[] } } {
  return JSON.parse(JSON.stringify(table));
}

test("a release table loads with no statement stops, and a debug table with its marks", () => {
  const plan = compiled();
  assert.equal(loadBuild(plan, generateJavaScript(plan).table, NO_PROGRAM).debug, null);
  const table = copied(generateJavaScript(plan, { form: "debug" }).table);
  const { debug } = loadBuild(plan, asTable(table), NO_PROGRAM);
  assert.deepEqual(debug!.marks, table.debug.marks);
});

test("each listed debug-table defect is refused by name, and no session is made", () => {
  const plan = compiled();
  const valid = generateJavaScript(plan, { form: "debug" }).table;
  const startup = plan.files[0]!.startInstruction;
  assert.ok(startup < plan.files[0]!.entryInstruction);
  type Table = ReturnType<typeof copied>;
  const mark = (table: Table) => table.debug.marks[0]!;
  const cases: readonly [string, (table: Table) => void, RegExp][] = [
    [
      "not { marks, events }",
      (table) => Object.assign(table.debug, { more: 1 }),
      /must be \{ marks, events \}/,
    ],
    ["marks no list", (table) => Object.assign(table.debug, { marks: {} }), /marks must be a list/],
    [
      "a row's keys",
      (table) => (mark(table).extra = 1),
      /must be \{ phase, instruction, span, place \}/,
    ],
    ["a phase", (table) => (mark(table).phase = { toString: null }), /phase must be one of/],
    [
      "an instruction past the plan",
      (table) => (mark(table).instruction = plan.instructions.length),
      /names no instruction/,
    ],
    [
      "an instruction not whole",
      (table) => (mark(table).instruction = 1.5),
      /names no instruction/,
    ],
    [
      "a span not in whole numbers",
      (table) => (mark(table).span = { so: 0.5, sl: 0, sc: 0, eo: 3, el: 0, ec: 3 }),
      /span must be six whole numbers/,
    ],
    [
      "an instruction in the startup",
      (table) => (mark(table).instruction = startup),
      /in main.tease's startup/,
    ],
    [
      "a span's keys",
      (table) => (mark(table).span = { so: 0, sl: 0, sc: 0, eo: 1, el: 0 }),
      /span must be six whole numbers/,
    ],
    [
      "an empty span",
      (table) => (mark(table).span = { so: 3, sl: 0, sc: 3, eo: 3, el: 0, ec: 3 }),
      /span must end after it starts/,
    ],
    ["a place from 0", (table) => (mark(table).place = 0), /place must be a negative whole number/],
    [
      "a place not whole",
      (table) => (mark(table).place = -2.5),
      /place must be a negative whole number/,
    ],
    [
      "a place twice",
      (table) => (mark(table).place = table.debug.marks[1]!.place),
      /is mark 0's too/,
    ],
  ];
  for (const [name, change, message] of cases) {
    const table = copied(valid);
    change(table);
    assert.throws(
      () => loadBuild(plan, asTable(table), NO_PROGRAM),
      { name: "TypeError", message },
      name,
    );
  }
});

// A plan with a row of each role but `boundary`: `wait 2 s` (`await`), `g(t.stop())` (`entry`), `return u.stop()`
// (`completedCall`).
const EVENTS =
  'function g(v) {\n  say "g ${v}", instant\n}\nfunction h(u) {\n  return u.stop()\n}\nlet t = timer async 10 s\nwait 2 s\ng(t.stop())\nsay "h ${h(timer async 10 s)}", instant\nexit';

test("a debug table's event rows load, each with the ordinary row of its role at its resume", () => {
  const result = compileProject([{ path: "main.tease", source: EVENTS }]);
  const plan = result.plan!;
  const table = generateJavaScript(plan, { form: "debug" }).table;
  const { events, rows } = loadBuild(plan, table, NO_PROGRAM);
  assert.deepEqual(
    events!.rows.map(({ role, resume, place }) => ({ role, resume, place })),
    table.debug!.events,
  );
  assert.deepEqual(
    events!.rows.map(({ role }) => role),
    ["await", "entry", "completedCall"],
  );
  for (const row of events!.rows)
    assert.ok(
      rows.places.get(row.resume)!.includes(row.ordinary) && row.ordinary.role === row.role,
    );
});

test("each listed event-row defect is refused by name, and no session is made", () => {
  const plan = compileProject([{ path: "main.tease", source: EVENTS }]).plan!;
  const valid = generateJavaScript(plan, { form: "debug" }).table;
  type Table = Record<string, unknown> & {
    debug: { marks: Record<string, unknown>[]; events: Record<string, unknown>[] };
  };
  const row = (table: Table) => table.debug.events[0]!;
  const cases: readonly [string, (table: Table) => void, RegExp][] = [
    [
      "an older table, { marks }",
      (table) => Reflect.deleteProperty(table.debug, "events"),
      /must be \{ marks, events \}/,
    ],
    [
      "events no list",
      (table) => Object.assign(table.debug, { events: {} }),
      /events must be a list/,
    ],
    ["a row's keys", (table) => (row(table).extra = 1), /must be \{ role, resume, place \}/],
    ["a role outside the four", (table) => (row(table).role = "label"), /role must be one of/],
    [
      "a role not at its resume",
      (table) => (row(table).role = "entry"),
      /resume names no entry place/,
    ],
    ["a resume not whole", (table) => (row(table).resume = -3), /resume names no await place/],
    ["a place from 0", (table) => (row(table).place = 0), /place must be a negative whole number/],
    ["a mark's place", (table) => (row(table).place = table.debug.marks[0]!.place), /is mark 0's/],
    [
      "a place twice",
      (table) => (table.debug.events[1]!.place = row(table).place),
      /is event 0's too/,
    ],
    [
      "a row twice",
      (table) => table.debug.events.push({ ...row(table), place: -1_000_000 }),
      /repeats the await row/,
    ],
  ];
  for (const [name, change, message] of cases) {
    // EVIDENCE: test-only: a copy of a debug table the generator wrote, which has its marks and event rows.
    const table = JSON.parse(JSON.stringify(valid)) as Table;
    change(table);
    assert.throws(
      () => loadBuild(plan, asTable(table), NO_PROGRAM),
      { name: "TypeError", message },
      name,
    );
  }
});

// A project with each destination of a transfer and each place a driver-only row must not name (#4476): `main.tease`'s
// entry (0), an author call's completed call (10), `g`'s and `h`'s entries (24, 36); `child.tease`'s (56) and a file
// that runs nothing (62); `room.tease`'s entry (72), its label (76), where its file call stands, and that call's
// continuation (78). The rows are written by hand in the form of the interface draft (#4387).
const DESTINATIONS = {
  "main.tease":
    'function g(v) {\n  say "g ${v}", instant\n}\nfunction h(u) {\n  return u.stop()\n}\nshowPermanentButton "Go" { exit }\nsay "h ${h(timer async 10 s)}", instant\ngoto "room.tease"',
  "room.tease": 'timer async 1 s\ngoto visit\nlabel visit\ncall "child.tease"\nexit',
  "child.tease": "timer async 1 s\nend",
  "lib.tease": 'function k {\n  say "k", instant\n}',
};
// The interface draft's three pairs of roles at one resume, each at 4, 4 and 12: a label at a file's first instruction,
// right after a file call, and right after a statement with a `boundary` row.
const PAIRS: readonly [Readonly<Record<string, string>>, DebugEventRow["role"], number][] = [
  [
    {
      "main.tease": 'goto "room.tease"',
      "room.tease": "label top\nlet n = 0\nn += 1\nif n < 2 {\n  goto top\n}\nexit",
    },
    "entry",
    4,
  ],
  [
    {
      "main.tease":
        'let n = 0\ncall "child.tease"\nlabel back\nn += 1\nif n < 2 {\n  goto back\n}\nexit',
      "child.tease": 'say "child", instant\nend',
    },
    "completedCall",
    4,
  ],
  [
    {
      "main.tease":
        'let n = 0\nlet t = timer async 9 s {\n  say "late", instant\n}\nt.pause()\nt.resume()\nlabel again\nn += 1\nif n < 2 {\n  goto again\n}\nexit',
    },
    "boundary",
    12,
  ],
];
const cleanupRow = (role: string, resume: number, place: number) => ({
  role,
  resume,
  place,
  trigger: "transferCleanup",
});
type Rows = Record<string, unknown>[];

/** `files`' plan, and its debug table with `debug` made from the generated marks and first-stage rows. */
function tables(files: Readonly<Record<string, string>>) {
  const plan = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
  ).plan!;
  const valid = generateJavaScript(plan, { form: "debug" }).table;
  const table = (debug: (marks: unknown[], events: Rows) => Record<string, unknown>) => {
    // EVIDENCE: test-only: a copy of a debug table the generator wrote, which has its marks and event rows.
    const copy = JSON.parse(JSON.stringify(valid)) as { debug: { marks: unknown[]; events: Rows } };
    const firstStage = copy.debug.events.filter((row) => !("trigger" in row));
    return asTable({ ...copy, debug: debug(copy.debug.marks, firstStage) });
  };
  const generated = valid.debug!.events.filter((row) => !("trigger" in row)).length;
  return { plan, table, generated };
}

/** The rows `rows` load after the generated ones under `transferCleanup: true`; each is found by role and by place. */
function loads(files: Readonly<Record<string, string>>, rows: Rows, name: string) {
  const { plan, table, generated } = tables(files);
  const events = loadBuild(
    plan,
    table((marks, events) => ({ marks, events: [...events, ...rows], transferCleanup: true })),
    NO_PROGRAM,
  ).events!;
  assert.deepEqual(
    events.rows
      .slice(generated)
      .map(({ role, resume, place, trigger }) => ({
        role,
        resume,
        place,
        ...(trigger === undefined ? {} : { trigger }),
      })),
    rows,
    name,
  );
  for (const [index, row] of events.rows.entries()) {
    assert.equal(events.cleanupAt(row.role, row.resume), index, name);
    assert.equal(events.byPlace.get(row.place), index, name);
  }
  return events;
}

test("a debug table with transferCleanup loads its driver-only rows at any distinct places, in any order, and the ordinary lookup sees only the others", () => {
  const drafted = [
    cleanupRow("entry", 72, -501),
    cleanupRow("label", 76, -502),
    cleanupRow("completedCall", 78, -503),
  ];
  for (const [name, rows] of [
    [
      "in another order, at other places",
      [
        { ...drafted[2]!, place: -9_007_199_254_740_991 },
        { ...drafted[0]!, place: -7400 },
        { ...drafted[1]!, place: -5_000_000 },
      ],
    ],
    ["none", []],
  ] as const) {
    const events = loads(DESTINATIONS, [...rows], name);
    for (const resume of [72, 76, 78])
      assert.equal(events.at(testPlace(resume)), null, `${name}: ${resume}`);
  }
  // A table of the first stage, without the capability, loads as before.
  const { plan, table } = tables(DESTINATIONS);
  assert.equal(
    loadBuild(
      plan,
      table((marks, events) => ({ marks, events })),
      NO_PROGRAM,
    ).debug!.transferCleanup,
    false,
  );
  // An ordinary `completedCall` row stands at a file call's continuation, so today's three-key rule admits one there.
  const three = loads(
    DESTINATIONS,
    [{ role: "completedCall", resume: 78, place: -600 }, drafted[1]!],
    "a three-key completedCall at a file call's continuation",
  );
  assert.equal(three.at(testPlace(78)), three.cleanupAt("completedCall", testPlace(78)));
  for (const [files, role, resume] of PAIRS) {
    const name = `${role} + label at ${resume}`;
    const own = role === "boundary" ? [] : [cleanupRow(role, resume, -800)];
    const events = loads(files, [cleanupRow("label", resume, -801), ...own], name);
    const ordinary = events.rows.findIndex(
      (row) => row.trigger === undefined && row.resume === resume,
    );
    assert.equal(events.at(testPlace(resume)), ordinary < 0 ? null : ordinary, name);
    assert.notEqual(
      events.cleanupAt("label", testPlace(resume)),
      events.cleanupAt(role, testPlace(resume)),
      name,
    );
  }
});

test("each form outside the closed set of a debug table's driver-only rows is refused by name, and no session is made", () => {
  const { plan, table } = tables(DESTINATIONS);
  const label = cleanupRow("label", 76, -502);
  const keyed = (keys: readonly string[], row: Record<string, unknown>) =>
    Object.fromEntries(keys.map((key) => [key, row[key]]));
  // One key that names the whole list, its fields there but not enumerable: no key list compares joined.
  const joined = (keys: readonly string[], row: Record<string, unknown>) =>
    Object.defineProperties(
      { [keys.join(", ")]: 0 },
      Object.fromEntries(keys.map((key) => [key, { value: row[key], enumerable: false }])),
    );
  const adding =
    (...rows: Rows) =>
    (marks: unknown[], events: Rows) => ({
      marks,
      events: [...events, ...rows],
      transferCleanup: true,
    });
  const shape =
    /must be \{ marks, events \}, \{ marks, events, transferCleanup: true \}, \{ marks, events, transferCleanup: true, units \} or \{ marks, events, transferCleanup: true, units, trace: true \}/;
  const rowShape = /must be \{ role, resume, place \} or \{ role, resume, place, trigger \}/;
  const cases: readonly [
    string,
    (marks: unknown[], events: Rows) => Record<string, unknown>,
    RegExp,
  ][] = [
    ["another key", (marks, events) => ({ marks, events, transferCleanup: true, extra: 1 }), shape],
    ["events before marks", (marks, events) => ({ events, marks }), shape],
    [
      "the capability between",
      (marks, events) => ({ marks, transferCleanup: true, events }),
      shape,
    ],
    [
      "transferCleanup false",
      (marks, events) => ({ marks, events, transferCleanup: false }),
      shape,
    ],
    ["transferCleanup 1", (marks, events) => ({ marks, events, transferCleanup: 1 }), shape],
    [
      "trace false",
      (marks, events) => ({ marks, events, transferCleanup: true, units: [], trace: false }),
      shape,
    ],
    [
      "trace before units",
      (marks, events) => ({ marks, events, transferCleanup: true, trace: true, units: [] }),
      shape,
    ],
    [
      "trace without units",
      (marks, events) => ({ marks, events, transferCleanup: true, trace: true }),
      shape,
    ],
    [
      "the keys in one key",
      (marks, events) => joined(["marks", "events"], { marks, events }),
      shape,
    ],
    [
      "the capability's keys in one key",
      (marks, events) =>
        joined(["marks", "events", "transferCleanup"], { marks, events, transferCleanup: true }),
      shape,
    ],
    [
      "three keys in one key",
      adding(joined(["role", "resume", "place"], { role: "entry", resume: 72, place: -9 })),
      rowShape,
    ],
    [
      "four keys in one key",
      adding(joined(["role", "resume", "place", "trigger"], label)),
      rowShape,
    ],
    ["a fifth key", adding({ ...label, extra: 1 }), rowShape],
    [
      "a trigger without transferCleanup",
      (marks, events) => ({ marks, events: [...events, label] }),
      /has a trigger, which only a debug with transferCleanup admits/,
    ],
    [
      "three keys in another order",
      adding(keyed(["resume", "role", "place"], { role: "entry", resume: 72, place: -9 })),
      rowShape,
    ],
    [
      "four keys in another order",
      adding(keyed(["role", "resume", "trigger", "place"], label)),
      rowShape,
    ],
    [
      "label in three keys",
      adding({ role: "label", resume: 76, place: -9 }),
      /role must be one of boundary, await, entry, completedCall\./,
    ],
    [
      "boundary in four keys",
      adding(cleanupRow("boundary", 72, -9)),
      /role must be one of entry, label, completedCall\./,
    ],
    ["await in four keys", adding(cleanupRow("await", 72, -9)), /role must be one of entry, label/],
    ["an unknown role", adding(cleanupRow("exit", 78, -9)), /role must be one of entry, label/],
    [
      "another trigger",
      adding({ ...label, trigger: "cleanup" }),
      /trigger must be "transferCleanup"/,
    ],
    ["a trigger true", adding({ ...label, trigger: true }), /trigger must be "transferCleanup"/],
    ["an odd resume", adding(cleanupRow("entry", 73, -9)), /resume must be an even whole number/],
    [
      "a negative resume",
      adding(cleanupRow("entry", -2, -9)),
      /resume must be an even whole number/,
    ],
    ["a resume not whole", adding(cleanupRow("entry", 2.5, -9)), /resume must be an even whole/],
    ["no label there", adding(cleanupRow("label", 72, -9)), /resume names no label place/],
    ["a function's entry", adding(cleanupRow("entry", 24, -9)), /is no runnable file's entry/],
    [
      "a file that runs nothing",
      adding(cleanupRow("entry", 62, -9)),
      /is no runnable file's entry/,
    ],
    [
      "a completed call after an author call",
      adding(cleanupRow("completedCall", 10, -9)),
      /is no continuation of a file call/,
    ],
    [
      "a mark's place",
      adding({
        ...label,
        place: generateJavaScript(plan, { form: "debug" }).table.debug!.marks[0]!.place,
      }),
      /is mark 0's/,
    ],
    [
      "another row's place, across shapes",
      (marks, events) => adding({ ...label, place: events[0]!.place })(marks, events),
      /is event 0's too/,
    ],
    ["a place from 0", adding({ ...label, place: 0 }), /place must be a negative whole number/],
    [
      "a place not whole",
      adding({ ...label, place: -2.5 }),
      /place must be a negative whole number/,
    ],
    [
      "one role and resume in both shapes",
      adding(
        { role: "completedCall", resume: 78, place: -9 },
        cleanupRow("completedCall", 78, -10),
      ),
      /repeats the completedCall row at 78/,
    ],
  ];
  for (const [name, debug, message] of cases)
    assert.throws(
      () => loadBuild(plan, table(debug), NO_PROGRAM),
      { name: "TypeError", message },
      name,
    );
});

// A plan with a unit row (#3027): `randomInteger` in the binding after the call, and a startup of its own.
const UNITS =
  "global g = 1\nfunction id(v: integer): integer { return v }\nlet x = [id(1), randomInteger(1..=3)]\nwait 2 s\nexit";

test("a debug table's unit rows load by their places, and each listed unit-row defect is refused by name", () => {
  const plan = compileProject([{ path: "main.tease", source: UNITS }]).plan!;
  const valid = generateJavaScript(plan, { form: "debug" }).table;
  const loaded = loadBuild(plan, valid, NO_PROGRAM).debug!;
  assert.deepEqual(loaded.units, valid.debug!.units);
  assert.equal(loaded.units.length, 1);
  assert.deepEqual([...loaded.unitsByPlace], [[loaded.units[0]!.place, 0]]);
  // A row where no draw happens loads too: which instructions have a row the reader does not decide.
  const extra = { instruction: plan.files[0]!.entryInstruction, place: -1_000_001 };
  const over = { ...valid, debug: { ...valid.debug!, units: [...valid.debug!.units, extra] } };
  assert.equal(loadBuild(plan, over, NO_PROGRAM).debug!.units.length, 2);
  type Table = Record<string, unknown> & {
    debug: Record<string, unknown> & {
      marks: Record<string, unknown>[];
      events: Record<string, unknown>[];
      units: Record<string, unknown>[];
    };
  };
  const row = (table: Table) => table.debug.units[0]!;
  const startup = plan.files[0]!.startInstruction;
  assert.ok(startup < plan.files[0]!.entryInstruction);
  const cases: readonly [string, (table: Table) => void, RegExp][] = [
    [
      "units without the capability",
      (table) => {
        const { marks, events, units } = table.debug;
        table.debug = { marks, events, units };
      },
      /must be \{ marks, events \}/,
    ],
    [
      "units before the capability",
      (table) => {
        const { marks, events, units } = table.debug;
        table.debug = { marks, events, units, transferCleanup: true };
      },
      /must be \{ marks, events \}/,
    ],
    ["units no list", (table) => Reflect.set(table.debug, "units", {}), /units must be a list/],
    ["a row's keys", (table) => (row(table).extra = 1), /must be \{ instruction, place \}/],
    [
      "an instruction past the plan",
      (table) => (row(table).instruction = plan.instructions.length),
      /names no instruction/,
    ],
    ["an instruction not whole", (table) => (row(table).instruction = 1.5), /names no instruction/],
    [
      "an instruction in the startup",
      (table) => (row(table).instruction = startup),
      /in main.tease's startup/,
    ],
    [
      "an instruction twice",
      (table) => table.debug.units.push({ ...row(table), place: -1_000_000 }),
      /instruction \d+ is unit row 0's too/,
    ],
    ["a place from 0", (table) => (row(table).place = 0), /place must be a negative whole number/],
    [
      "a place not whole",
      (table) => (row(table).place = -2.5),
      /place must be a negative whole number/,
    ],
    ["a mark's place", (table) => (row(table).place = table.debug.marks[0]!.place), /is mark 0's/],
    [
      "a place twice",
      (table) =>
        table.debug.units.push({
          instruction: plan.files[0]!.entryInstruction,
          place: row(table).place,
        }),
      /is unit row 0's too/,
    ],
    [
      "an event row at a unit row's place",
      (table) => (table.debug.events[0]!.place = row(table).place),
      /is unit row 0's/,
    ],
  ];
  assert.ok(valid.debug!.events.length > 0);
  for (const [name, change, message] of cases) {
    // EVIDENCE: test-only: a copy of a debug table the generator wrote, which has its marks, event rows and unit row.
    const table = JSON.parse(JSON.stringify(valid)) as Table;
    change(table);
    assert.throws(
      () => loadBuild(plan, asTable(table), NO_PROGRAM),
      { name: "TypeError", message },
      name,
    );
  }
});
