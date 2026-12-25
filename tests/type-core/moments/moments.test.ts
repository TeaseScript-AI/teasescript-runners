import assert from "node:assert/strict";
import test from "node:test";

import { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import { Expressions } from "../../../src/type-inference/core/moments/expressions.js";
import {
  type HoldsNow,
  type MayHold,
  momentsOf,
} from "../../../src/type-inference/core/moments/moments.js";
import { Places } from "../../../src/type-inference/core/moments/places.js";
import { type Value, Values } from "../../../src/type-inference/core/moments/values.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import { propertyStep } from "../../../src/type-inference/core/projection-steps.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { coreRequest, type SourceFile } from "../../helpers/type-core-analysis.js";
import { ADMISSION_FAMILIES } from "../../helpers/type-core/families/admission.js";
import type { WorkFamily } from "../../helpers/type-core/families/builders.js";
import { filesOf } from "../../helpers/type-core/type-core-flow-oracle.js";
import { FLOW_PROGRAMS } from "../../helpers/type-core/type-core-flow-programs.js";
import { deepened } from "../../helpers/type-core/moment-depth.js";
import { countedWalk } from "../../helpers/type-core/moment-patience.js";
import {
  MOMENT_ROWS,
  type MomentRow,
  ROW_HOST_VALUES,
} from "../../helpers/type-core/moment-rows.js";
import {
  type Watched,
  givenTo,
  placeNamed,
  watchMoments,
} from "../../helpers/type-core/moment-watch.js";
import { type Sized, steepCounters } from "../../helpers/type-core/type-core-work.js";

const written = (now: HoldsNow | MayHold | undefined): string =>
  now === undefined
    ? "no such value"
    : now.answer !== "known"
      ? now.answer
      : [
          ...now.kinds,
          ...(["outside", "unsettled", "unasked", "unmet"] as const).filter((mark) => now[mark]),
        ].join("|");

/** The script with a statement that has nothing to do with it before each that starts at the beginning of a line. */
const besideOthers = (script: string): string =>
  `let beside = 1\n${script.replaceAll(/^(?=[a-z])/gm, "beside += 1\n")}`;

const filesOfRow = ({ script, files = {} }: MomentRow): readonly SourceFile[] => [
  { path: "main.tease", source: script },
  ...Object.entries(files).map(([path, source]) => ({ path, source })),
];

const watchRow = (row: MomentRow): Watched =>
  watchMoments(filesOfRow(row), { hostValues: ROW_HOST_VALUES });

const programOf = (files: readonly SourceFile[], globals: readonly string[] = []): CoreProgram => {
  const program = new CoreProgram(coreRequest(files, globals)!);
  program.index();
  return program;
};

/** What of a row the table answers otherwise, and what its run shows the table to have wrong. */
function amiss({ got, ever = {}, noPlan }: MomentRow, seen: Watched): string[] {
  const { moments, program, came, wrong, ended, refused } = seen;
  const found: string[] = [...wrong];
  for (const [name, expected] of Object.entries(got)) {
    const value = program === null ? undefined : givenTo(program, name);
    const answer = written(value === undefined ? undefined : moments?.now(value));
    const admitted = expected.split(" or ");
    if (!admitted.includes(answer)) found.push(`${name}: ${answer}, not ${expected}`);
    // (a run that never brings the value proves nothing of it: none can where none is, or where the table says no more)
    const silent = admitted.includes("not known") || expected.endsWith("unmet");
    if (ended !== null && !silent && !came.has(value!))
      found.push(`${name}: no value came before the run was ${ended}`);
  }
  for (const [name, expected] of Object.entries(ever)) {
    const [variable, ...path] = name.split(".");
    const place = program === null ? undefined : placeNamed(program, variable!);
    const answer = written(place === undefined ? undefined : moments?.mayHold(place, path));
    if (!expected.split(" or ").includes(answer))
      found.push(`${name} ever: ${answer}, not ${expected}`);
  }
  if (ended === null && noPlan === undefined) found.push(`refused: ${refused.join(", ")}`);
  return found;
}

test("the table answers each deciding script as V30 does and as it runs, also beside lines that have nothing to do with it", () => {
  const found: string[] = [];
  const handed = { compared: 0, notKnown: 0, notReached: 0, noCheck: 0 };
  for (const row of MOMENT_ROWS) {
    const seen = watchRow(row);
    const beside = watchRow({ ...row, script: besideOthers(row.script) });
    found.push(...amiss(row, seen).map((lack) => `${row.claim}: ${lack}`));
    found.push(...amiss(row, beside).map((lack) => `${row.claim}, beside other lines: ${lack}`));
    handed.compared += seen.handed?.compared ?? 0;
    handed.notKnown += seen.handed?.notKnown ?? 0;
    handed.notReached += seen.handed?.notReached ?? 0;
    handed.noCheck += seen.handed?.noCheck ?? 0;
  }
  assert.deepEqual(found, []);
  // At how many places the runs of the rows themselves compare a value: a watcher that comes to see less fails here.
  assert.deepEqual(handed, { compared: 2322, notKnown: 524, notReached: 59, noCheck: 156 });
});

/** What the host's variables hold in the flow corpus. */
const HOST_VALUES: Readonly<Record<string, SerializableRuntimeValue>> = {
  hostValue: 3,
  hostFlag: false,
  hostText: "x",
  hostList: { kind: "list", items: [1] },
  hostDict: { kind: "dict", entries: [{ key: "a", value: 1 }] },
};

/**
 * What hands a value on, by the text alone: `=`, a returned value, an added one, a `for`'s variable, a function's
 * parameter. The watcher's own count could not show a site that it misses.
 */
const HANDS_ON = /[^=!<>]=[^=]|\breturn [^\s}]|\.add|\bfor \w|function \w+\([^)]/;

/**
 * The programs of the corpus that hand a value on and compare none: each has no plan, waits for a player who does more
 * than the watcher's, hands it on only after its `exit`, only as a global's start value or to a `for`'s variable, or
 * hands on one that the table does not know.
 */
const COMPARES_NOTHING: ReadonlySet<string> = new Set([
  "blocks-due-before-the-statement-is-done",
  "popup-value",
  "take-photo",
  "lock-password-field",
  "file-store-hash",
  "dead-suffix",
  "ask-choice",
  "for-empty",
  "for-list",
  "for-once",
  "for-literal-range-and-dict",
  "global-start",
  "global-in-dead-block",
  "global-in-handler",
  "global-cross-file",
]);

test("no value that a program of the flow corpus gives a whole variable or a parameter, or returns, is one the table rules out", () => {
  const wrong: string[] = [];
  for (const program of FLOW_PROGRAMS) {
    if (program.endless === true || COMPARES_NOTHING.has(program.name)) continue;
    const files = filesOf(program);
    const seen = watchMoments(files, { hostValues: HOST_VALUES });
    wrong.push(...seen.wrong.map((each) => `${program.name}: ${each}`));
    if (seen.values === 0 && files.some(({ source }) => HANDS_ON.test(source)))
      wrong.push(`${program.name}: nothing compared`);
  }
  assert.deepEqual(wrong, []);
});

test("a source of any depth is walked, and a part that the table does not keep or the value does not have is not known", () => {
  const deep = 4000;
  const source = `let n: integer? = 1
if ${"(".repeat(deep)}n != null${" and n != 0)".repeat(deep)} { let tested = n }
let u: ${"(".repeat(deep)}integer${" | null)".repeat(deep)} = null
let held = u
let nested = ${"[".repeat(deep)}1${"]".repeat(deep)}
let none = []
let who = { name: "Ada" }
exit`;
  const program = new CoreProgram(coreRequest([{ path: "main.tease", source }])!);
  program.index();
  const moments = momentsOf(program, new DefinitionIndex(program));
  const at = (name: string, path: readonly string[] = []): string =>
    written(moments.now(givenTo(program, name)!, path));
  assert.deepEqual(
    {
      tested: at("tested"),
      held: at("held"),
      nested: at("nested"),
      deeper: at("nested", new Array<string>(deep - 1).fill("element")),
      empty: at("none", ["element"]),
      noList: at("who", ["element"]),
      ofNull: at("held", ["element"]),
      misspelt: at("who", [propertyStep("nmae")]),
    },
    {
      tested: "integer",
      held: "null",
      nested: "list",
      deeper: "not known",
      empty: "nothing",
      noList: "not known",
      ofNull: "not known",
      misspelt: "not known",
    },
  );
});

/** Each round of the loop hands a value to one property more, so every reader of the object is asked again. */
const HANDED_ON: WorkFamily = {
  name: "handed-on",
  measures: "a value that goes round a loop, one property further each time",
  program: (k) => {
    const numbers = Array.from({ length: k }, (_, at) => k - at);
    const properties = ["k0: 1", ...numbers.map((at) => `k${at}: null`)].join(", ");
    const stores = numbers.map((at) => `  held.k${at} = held.k${at - 1}`).join("\n");
    const source = `let held = { ${properties} }\nrepeat 9 {\n${stores}\n}\nexit`;
    return [{ path: "main.tease", source }];
  },
};

/** The one object that holds a script's state, with a field for each of `k` functions, and what each of them does. */
const stateOf = (k: number, each: (at: number) => string): readonly string[] => [
  `let game = { ${Array.from({ length: k }, (_, at) => `seen${at}: null`).join(", ")} }`,
  ...Array.from({ length: k }, (_, at) => `function room${at} {\n  ${each(at)}\n}`),
];
const calls = (k: number, room: (at: number) => number): readonly string[] =>
  Array.from({ length: k }, (_, at) => `room${room(at)}()`);

/**
 * A story told in screens, each of which opens the next by a button: every block is set by the one before it, sets its
 * own field of the state and calls the helper that they all call.
 */
const SCREENS: WorkFamily = {
  name: "screens",
  measures: "blocks that blocks set, one after the other",
  program: (k) => {
    const source = [
      ...stateOf(
        k,
        (at) =>
          `game.seen${at} = true\n  status()\n  showPermanentButton "Next ${at}" { room${(at + 1) % k}() }`,
      ),
      "function status {\n  let shown = game.seen0\n}",
      "room0()",
      "wait 10 s",
      "exit",
    ].join("\n");
    return [{ path: "main.tease", source }];
  },
};

/** A change that reaches one variable more on each round, and a list that reads them all. */
const LISTED: WorkFamily = {
  name: "listed",
  measures: "a value read from many places that change one after the other",
  program: (k) => {
    const names = Array.from({ length: k }, (_, at) => `x${at}`);
    const source = [
      ...[...names, `x${k}`].map((name) => `let ${name} = 1`),
      ...names.map((name, at) => `${name} = x${at + 1}`),
      `x${k} = 0.5`,
      `let all = [${names.join(", ")}]`,
      "exit",
    ].join("\n");
    return [{ path: "main.tease", source }];
  },
};

/** Rooms that each set their own field of the state, each gone into twice and read, and then all gone back through. */
const rooms = (name: string, each: (at: number) => string): WorkFamily => ({
  name,
  measures: "one object that every function changes",
  program: (k) => {
    const there = calls(k, (at) => at).map(
      (call, at) => `${call}\n${call}\nlet saw${at} = game.seen${at}`,
    );
    const back = calls(k, (at) => k - 1 - at);
    const source = [...stateOf(k, each), ...there, ...back, "exit"].join("\n");
    return [{ path: "main.tease", source }];
  },
});
const SET = rooms("rooms", (at) => `game.seen${at} = true`);
const TESTED = rooms(
  "tested rooms",
  (at) => `if game.seen${at} == null { say "New" }\n  game.seen${at} = true`,
);

/** Timers that each set their own field of the state, with a stop after each. */
const TIMERS: WorkFamily = {
  name: "timers",
  measures: "one object that every timer's block changes",
  program: (k) => {
    const timers = Array.from(
      { length: k },
      (_, at) =>
        `timer async hidden ${at + 1} s { room${at}() }\nwait 1 ms\nlet saw${at} = game.seen${at}`,
    );
    const source = [
      ...stateOf(k, (at) => `game.seen${at} = true`),
      ...timers,
      "wait 1 s",
      "exit",
    ].join("\n");
    return [{ path: "main.tease", source }];
  },
};

/** A function that builds a tree of `k` kinds of node, each around three trees of its own. */
const KINDS_OF_NODE: WorkFamily = {
  name: "kinds of node",
  measures: "values that a function puts around what it gives, each read by the type of them all",
  program: (k) => {
    const kinds = Array.from({ length: k }, (_, at) => {
      const parts = ["a", "b", "c"].map((name) => `${name}${at}: tree(size - 1)`).join(", ");
      return `  if size == ${at + 1} { return { ${parts} } }`;
    });
    const source = [
      "function tree(size: integer) {",
      ...kinds,
      "  return { size: size }",
      "}",
      "let got = tree(3)",
      "exit",
    ].join("\n");
    return [{ path: "main.tease", source }];
  },
};

/** An object that a loop puts in each of `k` properties of its own, so that every store holds what all the others put in. */
const IN_ITSELF: WorkFamily = {
  name: "in itself",
  measures: "stores that each put the others' work around their own",
  program: (k) => {
    const stores = Array.from({ length: k }, (_, at) => `  box.p${at} = box`).join("\n");
    const source = `let box = { name: "a" }\nrepeat 3 {\n${stores}\n}\nexit`;
    return [{ path: "main.tease", source }];
  },
};

/** A loader of a saved tree, which puts its own result in an empty list or an empty dict, and `k` lines that call it. */
const LOADER: WorkFamily = {
  name: "loader",
  measures: "a function's result that holds what the function gives",
  program: (k) => {
    const source = [
      `function loaded(key) {
  let value = load(key, default: null)
  if value == null {
    let parts = ["a", "b"]
    let numbered = key == "k"
    if numbered {
      let items = []
      for part in parts {
        while items.length <= 1 { items.add(null) }
        items[toInteger(part)] = loaded("\${key}\${part}")
      }
      value = items
    } else if parts.length > 0 {
      let entries = dict{}
      for part in parts { entries[part] = loaded("\${key}\${part}") }
      value = entries
    }
  }
  return value
}`,
      ...Array.from({ length: k }, (_, at) => `let saved${at} = loaded("k${at}")`),
      "exit",
    ].join("\n");
    return [{ path: "main.tease", source }];
  },
};

test("the walk's own work grows with the script, on every form the checker's work is held to and where a change goes from part to part", () => {
  const measure = ({ request }: Sized) => {
    const program = new CoreProgram(request);
    program.index();
    const definitions = new DefinitionIndex(program);
    const before = program.work.total;
    momentsOf(program, definitions);
    return { total: program.work.total - before, counts: program.work.counts() };
  };
  const families = [...ADMISSION_FAMILIES, SCREENS, SET, TESTED, TIMERS];
  assert.deepEqual(steepCounters(families, false, measure), []);
  // (below `PATIENCE` rounds they still grow with their number, so they are held from the size at which that ends)
  assert.deepEqual(steepCounters([HANDED_ON, LISTED], false, measure, [512, 1024]), []);
  // (each kind adds to maps that get deeper with the number of kinds, for which a counter's bound leaves room)
  const counted = (at: Sized) => ({ ...measure(at), total: 0 });
  assert.deepEqual(steepCounters([KINDS_OF_NODE], false, counted), []);
  assert.deepEqual(steepCounters([IN_ITSELF], false, counted, [128, 256]), []);
});

test("every answer stays known however many functions and blocks change one object, and where a function puts its own result in a list", () => {
  const lost: string[] = [];
  const sizes = [24, 32, 128, 256];
  for (const [family, at] of [
    [SET, sizes],
    [TESTED, sizes],
    [SCREENS, [256]],
    [TIMERS, [256]],
    [LOADER, [2]],
  ] as const)
    for (const k of at) {
      const program = new CoreProgram(coreRequest(family.program(k))!);
      program.index();
      const moments = momentsOf(program, new DefinitionIndex(program));
      const stored = new Set(
        program.constraints.flatMap((c) => (c.kind === "store" ? [c.into] : [])),
      );
      for (const value of [...program.occurrenceOf.keys(), ...program.projOf.keys()])
        if (!stored.has(value) && moments.now(value).answer !== "known")
          lost.push(`${family.name} ${k}: ${program.textAt(program.place(value).site!)}`);
    }
  assert.deepEqual(lost, []);
});

/**
 * Things that are read below what other steps put in, and put back: where a place was named by the place it was read from,
 * these named new ones until `PATIENCE` ended the walk, after some 400,000 steps.
 */
const READ_BACK: readonly MomentRow[] = [
  {
    claim: "a key dropped two rooms back, and one step back",
    script: `let room = { name: "hall", floor: 1, things: [], from: { name: "door", floor: 1, things: [], from: null } }
let here = room
repeat 3 {
  room = { name: "attic", floor: 2, things: [], from: { name: "stairs", floor: 1, things: [], from: room } }
  here = room
  if here.from != null { if here.from.from != null { here.from.from.things.add({ name: "key", of: 1 }) } }
}
if here.from != null { room = here.from }
let got = room.floor
exit`,
    got: { got: "integer" },
  },
  ...["room = refill(room, room)", "room.seen = room.seen"].map((again) => ({
    claim: `rooms seen from rooms, with '${again}'`,
    script: `let room = { size: 1, seen: [], before: { size: 1, seen: [], before: null } }
function refill(x, y) {
  x.seen = y.seen
  return x
}
repeat 3 {
  room = { size: 2, seen: [room], before: null }
  ${again}
  if room.seen.length > 0 { if room.seen[0].before != null { room.seen[0].before.seen.add({ size: 3, seen: [], before: room }) } }
}
if room.seen.length > 0 { if room.seen[0].before != null { if room.seen[0].before.before != null { if room.seen[0].before.before.size is integer { room = room.seen[0].before } } } }
let got = room.size
exit`,
    got: { got: "integer" },
  })),
];

test("every walk settles by itself, but where a script changes more in a row than the walk's patience", async () => {
  const gaveUp = await countedWalk();
  const program = (row: MomentRow) => programOf(filesOfRow(row), Object.keys(ROW_HOST_VALUES));
  const found = [...READ_BACK, ...MOMENT_ROWS].filter((row) => {
    const walked = program(row);
    return gaveUp(walked, new DefinitionIndex(walked)) > 0;
  });
  assert.deepEqual(
    found.map(({ claim }) => claim),
    [
      "past the rounds the walk goes, what a call in a block passed is not known",
      "a variable that a loop still changes after the last round the walk goes along with is not known",
      "so is one that blocks still change",
      "and a number that every property widens, one a round",
      "nor is what an earlier call holds of it known, after a chain of copies in a loop",
      "nor is what an earlier call holds of it known, after a ring of 96 functions",
      "nor is what an earlier call holds of it known, after a ring of 145 functions",
      "nor is what an earlier call holds of it known, after a block that hands on round after round",
      "nor what an outer call holds of it, after an inner one",
    ],
  );
  // (the checker of today refuses these three as too costly, so no run is set against them)
  for (const row of READ_BACK) {
    const walked = program(row);
    const moments = momentsOf(walked, new DefinitionIndex(walked));
    assert.deepEqual({ got: written(moments.now(givenTo(walked, "got")!)) }, row.got, row.claim);
  }
});

test("no answer of a finished table depends on what was asked of it before", () => {
  const source = `let bike = { laps: 3, wins: [] }
let garage = { bike: bike }
let team = { garage: garage }
let race = { red: team, blue: team }
let laps = race.red.garage.bike.laps
race = {
  red: { garage: { bike: { laps: 2, wins: ["May"] } } },
  blue: { garage: { bike: { laps: 2.5, wins: ["May"] } } }
}
exit`;
  const program = programOf([{ path: "main.tease", source }]);
  const ways = [
    ["bike", "laps"],
    ["blue", "garage", "bike", "laps"],
  ];
  const asked = [...program.projOf.values()].flatMap(({ owner }) =>
    ways.map((way) => [owner, way] as const),
  );
  const answers = (questions: typeof asked) => {
    const moments = momentsOf(program, new DefinitionIndex(program));
    return new Map(
      questions.map(([place, way]) => [
        `${place} ${way.join(".")}`,
        written(moments.now(place, way)),
      ]),
    );
  };
  assert.deepEqual(answers(asked.toReversed()), answers(asked));
});

/** The methods of `Values` that make a value deeper than a store or the script may, in the walk of these files. */
const deepenedIn = (files: readonly SourceFile[], globals: readonly string[] = []): string[] => {
  const program = programOf(files, globals);
  const walked = () => momentsOf(program, new DefinitionIndex(program));
  return deepened(
    files.map(({ source }) => source),
    walked,
  );
};

test("nothing but a store or what the script writes makes a value deeper, which is why every value settles", (t) => {
  const found: string[] = [];
  const globals = Object.keys(ROW_HOST_VALUES);
  for (const row of [...READ_BACK, ...MOMENT_ROWS])
    found.push(...deepenedIn(filesOfRow(row), globals).map((fault) => `${row.claim}: ${fault}`));
  assert.deepEqual(found, []);

  // The check finds a value that a store puts in unsigned, and a read that hands on more than the value holds.
  const planted = (
    name: "put" | "widened",
    source: string,
    method: (this: Values, value: Value, type: Value) => Value,
  ) => {
    const { mock } = t.mock.method(Values.prototype, name, method);
    const faults = deepenedIn([{ path: "main.tease", source }]);
    mock.restore();
    return faults;
  };
  const grows = `let tree = []
repeat 20 {
  let next = []
  next.add(tree)
  tree = next
}
exit`;
  const read = "let held = [1]\nlet got = held\nheld = [[1]]\nexit";
  assert.deepEqual(
    {
      unsigned: planted("put", grows, (given) => given),
      read: planted("widened", read, function (value, type) {
        return this.join(value, type);
      }),
    },
    {
      unsigned: ["more levels stand in a row without a store than the script writes"],
      read: ["widened made a value deeper than it was given"],
    },
  );
  // And places named by the place that a part was read from.
  const { mock } = t.mock.method(Places.prototype, "rootOf", (place: number) => place);
  const named = deepenedIn(filesOfRow(READ_BACK[2]!));
  mock.restore();
  assert.deepEqual(named, ["a place is named by a longer way down than the script writes"]);

  // And an expression that asks for its own value, by either way that it asks for another's.
  const { valueOf } = Expressions.prototype;
  for (const asks of ["operand", "receiver"] as const) {
    const asking: Expressions["valueOf"] = function (this: Expressions, value, here) {
      here[asks](value);
      return valueOf.call(this, value, here);
    };
    const { mock } = t.mock.method(Expressions.prototype, "valueOf", asking);
    const waits = deepenedIn([{ path: "main.tease", source: "let got = [1].length\nexit" }]);
    mock.restore();
    assert.deepEqual(waits, ["an expression waits for its own value"], asks);
  }
});
