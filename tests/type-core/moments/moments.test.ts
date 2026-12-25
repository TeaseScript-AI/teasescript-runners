import assert from "node:assert/strict";
import test from "node:test";

import { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import {
  type HoldsNow,
  type MayHold,
  momentsOf,
  momentsOfAnyCall,
} from "../../../src/type-inference/core/moments/moments.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import { propertyStep } from "../../../src/type-inference/core/projection-steps.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { ADMISSION_FAMILIES } from "../../helpers/type-core/families/admission.js";
import type { WorkFamily } from "../../helpers/type-core/families/builders.js";
import { filesOf } from "../../helpers/type-core/type-core-flow-oracle.js";
import { FLOW_PROGRAMS } from "../../helpers/type-core/type-core-flow-programs.js";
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

const watchRow = ({ script, files = {} }: MomentRow): Watched =>
  watchMoments(
    [
      { path: "main.tease", source: script },
      ...Object.entries(files).map(([path, source]) => ({ path, source })),
    ],
    { hostValues: ROW_HOST_VALUES },
  );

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
    const place = program === null ? undefined : placeNamed(program, name);
    const answer = written(place === undefined ? undefined : moments?.mayHold(place));
    if (answer !== expected) found.push(`${name} ever: ${answer}, not ${expected}`);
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
  assert.deepEqual(handed, { compared: 1130, notKnown: 175, notReached: 52, noCheck: 64 });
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

test("what any call may bring a script of the rows or the corpus holds all that its own calls bring (ADR 0021 rule 1.11)", () => {
  const found: string[] = [];
  let wider = 0;
  const scripts = [
    ...MOMENT_ROWS.map(({ claim, script, files }) => ({
      name: claim,
      files: Object.entries({ "main.tease": script, ...files }).map(([path, source]) => ({
        path,
        source,
      })),
    })),
    ...FLOW_PROGRAMS.map((program) => ({ name: program.name, files: filesOf(program) })),
    {
      name: "a whole number stored where a call passed a fraction",
      files: [{ path: "main.tease", source: "function f(x) {\n  x = 1\n  let y = x\n}\nf(1.5)" }],
    },
  ];
  for (const { name, files } of scripts) {
    const request = coreRequest(files);
    if (request === null) continue;
    const program = new CoreProgram(request);
    program.index();
    const definitions = new DefinitionIndex(program);
    const today = momentsOf(program, definitions);
    const any = momentsOfAnyCall(program, definitions);
    for (const { id, label } of program.places) {
      const [now, ever] = [today.kindsNow(id), any.kindsNow(id)];
      if (now === null || ever === null) continue;
      if ((now & ~ever) !== 0) found.push(`${name}: ${label}`);
      else if (now !== ever) wider += 1;
    }
  }
  assert.deepEqual(found, []);
  assert.ok(wider > 0);
});

test("a source of any depth is walked, and a part that the table does not keep or the value does not have is not known", () => {
  const deep = 4000;
  const source = `let n: integer? = 1
if ${"(".repeat(deep)}n != null${" and n != 0)".repeat(deep)} { let tested = n }
let u: ${"(".repeat(deep)}integer${" | null)".repeat(deep)} = null
let held = u
let nested = ${"[".repeat(deep)}1${"]".repeat(deep)}
let ring = [1]
repeat 3 { ring = [ring] }
let grown = ring[0]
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
      grown: at("grown"),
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
      grown: "not known",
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

test("the walk's own work grows with the script, on every form the checker's work is held to and where a change goes from part to part", () => {
  const measure = ({ request }: Sized) => {
    const program = new CoreProgram(request);
    program.index();
    const definitions = new DefinitionIndex(program);
    const before = program.work.total;
    momentsOf(program, definitions);
    return { total: program.work.total - before, counts: program.work.counts() };
  };
  const families = [...ADMISSION_FAMILIES, HANDED_ON, SCREENS, SET, TESTED, TIMERS];
  assert.deepEqual(steepCounters(families, false, measure), []);
  // (below `PATIENCE` rounds it still grows with their number, so it is held from the size at which that ends)
  assert.deepEqual(steepCounters([LISTED], false, measure, [256, 512]), []);
});

test("every answer stays known however many functions and blocks change one object", () => {
  const lost: string[] = [];
  const sizes = [24, 32, 128, 256];
  for (const [family, at] of [
    [SET, sizes],
    [TESTED, sizes],
    [SCREENS, [256]],
    [TIMERS, [256]],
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
