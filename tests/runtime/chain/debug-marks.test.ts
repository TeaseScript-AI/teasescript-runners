import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { DebugTable, GeneratedTable } from "../../../src/plan/generated-table.js";
import {
  debugAddress,
  eventAddress,
  insidePosition,
  markPosition,
} from "../../../src/plan/instruction-places.js";
import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { skipping } from "../../helpers/core-refusals.js";
import { testPlace } from "../../helpers/resume-place.js";

const test = skipping(baseTest, import.meta.url);

// What the build load reads of a debug build's table (`debug-marks.ts`, `debug-events.ts`): its marks, unit rows and
// event rows with their places, each malformed one refused by its place, and a release build's table without them.

const NO_PROGRAM: ProgramFunction<GeneratedLibrary> = () => {
  throw new Error("The load does not call the program.");
};

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Debug = Mutable<DebugTable>;
type Files = Readonly<Record<string, string>>;

/** The plan of `files`, and its debug table with `change` made to a copy of its debug part. */
function debugTable(files: Files) {
  const sources = Object.entries(files).map(([path, source]) => ({ path, source }));
  const { plan, diagnostics } = compileProject(sources);
  assert.ok(plan !== null, JSON.stringify(diagnostics));
  const text = JSON.stringify(generateJavaScript(plan, { form: "debug" }).table);
  const load = (change: (debug: Debug) => void = () => {}) => {
    // EVIDENCE: definition: a copy of a debug form's `GeneratedTable`, which JSON keeps as it is.
    const table = JSON.parse(text) as GeneratedTable & { readonly debug: Debug };
    change(table.debug);
    return loadBuild(plan, table, NO_PROGRAM);
  };
  return { plan, load };
}

/** Loads each table of `cases` and says which is not refused, or by other words. */
function missed(
  { load }: ReturnType<typeof debugTable>,
  cases: readonly (readonly [string, (debug: Debug) => void, string])[],
): string[] {
  return cases.flatMap(([what, change, says]) => {
    try {
      load(change);
      return `${what}: loaded`;
    } catch (error) {
      return error instanceof TypeError && error.message.includes(says)
        ? []
        : `${what}: ${String(error)}`;
    }
  });
}

// A startup, an `if`, a `while` and a `repeat`; a draw with no mark before it; two reads of a method's receiver.
const MARKED = debugTable({
  "main.tease":
    'global g = 1\nfunction id(v: integer): integer { return v }\nlet n = 2\nif n > 1 {\n  say "big", instant\n}\nwhile n > 0 {\n  n -= 1\n}\nrepeat 2 {\n  n += 1\n}\nlet x = [id(1), randomInteger(1..=3)]\nlet xs = [1]\nxs.add(id(1))\nxs.add(id(2))\nexit',
});

test("a debug table loads with its marks and unit rows at their places, and a release table without", () => {
  const { plan, load } = MARKED;
  assert.equal(loadBuild(plan, generateJavaScript(plan).table, NO_PROGRAM).debug, null);
  const debug = load().debug!;
  const phases = debug.marks.map(({ phase }) => phase);
  assert.deepEqual([...new Set(phases)].sort(), ["entry", "round", "statement", "test"]);
  const loops = plan.instructions.flatMap((each) =>
    each.kind === "loopStart" && each.loopKind === "while" ? each.continueTarget : [],
  );
  for (const { phase, instruction, place } of debug.marks) {
    const inside = phase === "round" || (phase === "test" && loops.includes(instruction));
    assert.equal(place, debugAddress((inside ? insidePosition : markPosition)(instruction)), phase);
  }
  assert.equal(debug.units.length, 1);
  const { instruction, place } = debug.units[0]!;
  assert.equal(place, debugAddress(markPosition(instruction)));
  assert.deepEqual([...debug.unitsByPlace], [[place, 0]]);
  assert.equal(debug.starts.length, debug.marks.length + 1);
  assert.equal(debug.starts.at(-1)!.instruction, instruction);
  assert.equal(debug.receivers.size, 2);
});

test("a debug table with malformed marks or unit rows is refused by the place", () => {
  const { startInstruction } = MARKED.plan.files[0]!;
  assert.deepEqual(
    missed(MARKED, [
      ["no marks", (debug) => Reflect.deleteProperty(debug, "marks"), "debug.marks is missing"],
      [
        "a field of no meaning",
        (debug) => Object.assign(debug, { trace: true }),
        "debug.trace has no meaning here",
      ],
      [
        "a kind of its own",
        (debug) => Object.assign(debug.marks[0]!, { kind: "round" }),
        "debug.marks[0].kind must be one of statement, test, rounds",
      ],
      [
        "an instruction past the plan",
        (debug) => (debug.units[0]!.instruction = 999),
        "debug.units[0].instruction names no instruction",
      ],
      [
        "an empty span",
        (debug) => (debug.marks[0]!.span.eo = debug.marks[0]!.span.so),
        "debug.marks[0].span must end after it starts",
      ],
      [
        "a span that ends on an earlier line",
        ({ marks: [mark] }) => (mark!.span.sl = mark!.span.el + 1),
        "debug.marks[0].span must end after it starts",
      ],
      [
        "a span that ends at the column it starts at",
        ({ marks: [mark] }) => (mark!.span.ec = mark!.span.sc),
        "debug.marks[0].span must end after it starts",
      ],
      [
        "a round of no loop",
        ({ marks }) => {
          const rounds = marks.find((mark) => mark.kind === "rounds")!;
          if (rounds.kind === "rounds") rounds.round = 1;
        },
        ".round names no loop",
      ],
      [
        "a mark in the startup",
        (debug) => Object.assign(debug.marks[0]!, { instruction: startInstruction }),
        "debug.marks[0] stands in main.tease's startup",
      ],
      [
        "a mark twice",
        (debug) => debug.marks.splice(1, 0, debug.marks[0]!),
        "debug.marks[1] stands where debug.marks[0] does",
      ],
      [
        "a unit row at a mark",
        (debug) => {
          const mark = debug.marks[0]!;
          debug.units.push({
            instruction: mark.kind === "rounds" ? mark.entry : mark.instruction,
            unit: null,
          });
        },
        "debug.units[1] stands where debug.marks[0] does",
      ],
      [
        "a receiver at no place",
        (debug) => debug.receivers.push({ at: 99_999, temporary: 1 }),
        ".at names no place",
      ],
      [
        "receivers out of order",
        (debug) => debug.receivers.reverse(),
        "debug.receivers[1] must not be of an instruction before the last one's",
      ],
      [
        "a receiver twice",
        (debug) => debug.receivers.push(debug.receivers[1]!),
        "debug.receivers[2] repeats one before it",
      ],
      [
        "a receiver of no prepared reference",
        (debug) => (debug.receivers[0]!.temporary = 999),
        "debug.receivers[0].temporary names no prepared reference of its region",
      ],
    ]),
    [],
  );
});

// A plan with a row of each role but `boundary`: `wait 2 s` (`await`), `g(t.stop())` (`entry`), `return u.stop()`
// (`completedCall`).
const EVENTS =
  'function g(v) {\n  say "g ${v}", instant\n}\nfunction h(u) {\n  return u.stop()\n}\nlet t = timer async 10 s\nwait 2 s\ng(t.stop())\nsay "h ${h(timer async 10 s)}", instant\nexit';

test("a debug table's event rows load at their places, each with the ordinary row of its role at its resume", () => {
  const { plan, load } = debugTable({ "main.tease": EVENTS });
  const { events, rows } = load();
  assert.deepEqual(
    events!.rows.map(({ role }) => role),
    ["await", "entry", "completedCall"],
  );
  events!.rows.forEach((row, at) => {
    assert.equal(row.place, eventAddress(plan.instructions.length, at));
    assert.equal(events!.byPlace.get(row.place), at);
    assert.ok(rows.places.get(row.resume)!.includes(row.ordinary));
    assert.equal(row.ordinary.role, row.role);
  });
});

// A project with each destination of a transfer and each place a driver-only row must not name (#4476): `main.tease`'s
// entry (0), an author call's completed call (10), `g`'s and `h`'s entries (24, 36); `child.tease`'s (56) and a file
// that runs nothing (62); `room.tease`'s entry (72), its label (76), where its file call stands, and that call's
// continuation (78).
const DESTINATIONS = debugTable({
  "main.tease":
    'function g(v) {\n  say "g ${v}", instant\n}\nfunction h(u) {\n  return u.stop()\n}\nshowPermanentButton "Go" { exit }\nsay "h ${h(timer async 10 s)}", instant\ngoto "room.tease"',
  "room.tease": 'timer async 1 s\ngoto visit\nlabel visit\ncall "child.tease"\nexit',
  "child.tease": "timer async 1 s\nend",
  "lib.tease": 'function k {\n  say "k", instant\n}',
});
// The interface draft's three pairs of roles at one resume, each at 4, 4 and 12: a label at a file's first instruction,
// right after a file call, and right after a statement with a `boundary` row.
const PAIRS: readonly [Files, EventRow["role"], number][] = [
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
type EventRow = Debug["events"][number];
const cleanupRow = (role: EventRow["role"], resume: number): EventRow => ({
  role,
  resume,
  trigger: "transferCleanup",
});
/** Leaves the first stage's rows and puts `rows` after them. */
const withRows =
  (...rows: readonly Partial<Record<keyof EventRow | "place", unknown>>[]) =>
  (debug: Debug): void => {
    const own = debug.events.filter(({ trigger }) => trigger === undefined);
    Object.assign(debug, { events: [...own, ...rows] });
  };

test("a debug table's driver-only rows are found by role and by place, and the ordinary lookup sees only the others", () => {
  const drafted = [
    cleanupRow("completedCall", 78),
    cleanupRow("entry", 72),
    cleanupRow("label", 76),
  ];
  const { load } = DESTINATIONS;
  const found = (rows: readonly EventRow[], { events }: ReturnType<typeof load>) => {
    for (const { role, resume } of rows) {
      const at = events!.cleanupAt(role, testPlace(resume))!;
      assert.deepEqual([events!.rows[at]!.role, events!.rows[at]!.resume], [role, resume]);
      assert.equal(events!.byPlace.get(events!.rows[at]!.place), at);
    }
    return events!;
  };
  const events = found(drafted, load(withRows(...drafted)));
  for (const { resume } of drafted) assert.equal(events.at(testPlace(resume)), null);
  // An ordinary `completedCall` row stands at a file call's continuation, so one without `trigger` may too.
  const ordinary: EventRow = { role: "completedCall", resume: 78 };
  const both = found([ordinary, drafted[2]!], load(withRows(ordinary, drafted[2]!)));
  assert.equal(both.at(testPlace(78)), both.cleanupAt("completedCall", testPlace(78)));
  for (const [files, role, resume] of PAIRS) {
    const name = `${role} + label at ${resume}`;
    const own = role === "boundary" ? [] : [cleanupRow(role, resume)];
    const rows = [cleanupRow("label", resume), ...own];
    const pair = found(rows, debugTable(files).load(withRows(...rows)));
    const first = pair.rows.findIndex((row) => row.trigger === undefined && row.resume === resume);
    assert.equal(pair.at(testPlace(resume)), first < 0 ? null : first, name);
    assert.notEqual(
      pair.cleanupAt("label", testPlace(resume)),
      pair.cleanupAt(role, testPlace(resume)),
      name,
    );
  }
});

test("a debug table with malformed event rows is refused by the place", () => {
  assert.deepEqual(
    missed(DESTINATIONS, [
      ["another key", withRows({ ...cleanupRow("label", 76), place: -9 }), ".place has no meaning"],
      ["an unknown role", withRows({ role: "exit", resume: 78 }), ".role must be one of entry"],
      [
        "another trigger",
        withRows({ role: "label", resume: 76, trigger: true }),
        ".trigger must be",
      ],
      ["a resume before the first", withRows({ role: "entry", resume: -2 }), ".resume must be"],
      [
        "a label the region holds at",
        withRows({ role: "label", resume: 76 }),
        "must have a role of boundary, await, entry, completedCall",
      ],
      [
        "a boundary only the driver holds at",
        withRows(cleanupRow("boundary", 72)),
        "must have a role of entry, label, completedCall",
      ],
      ["no label there", withRows(cleanupRow("label", 72)), "has a resume that is no label place"],
      ["a started place", withRows(cleanupRow("entry", 73)), "has a resume that is no entry place"],
      ["a function's entry", withRows(cleanupRow("entry", 24)), "is no runnable file's entry"],
      [
        "a file that runs nothing",
        withRows(cleanupRow("entry", 62)),
        "is no runnable file's entry",
      ],
      [
        "a completed call after an author call",
        withRows(cleanupRow("completedCall", 10)),
        "is no continuation of a file call",
      ],
      [
        "one role and resume, with a trigger and without",
        withRows({ role: "completedCall", resume: 78 }, cleanupRow("completedCall", 78)),
        "repeats the completedCall row at 78",
      ],
    ]),
    [],
  );
});
