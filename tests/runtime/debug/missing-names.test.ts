import assert from "node:assert/strict";
import test from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { readGeneratedTable } from "../../../src/plan/read-program-facts.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  playOn,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { RuntimeSessionError } from "../../../src/runtime/errors.js";
import { stepPlace } from "../../../src/runtime/debug/step-places.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { GeneratedTable } from "../../../src/plan/generated-table.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { generatedFixture, loadPlanned } from "../../helpers/generated-waiting/waiting-side.js";

// What a play in Debug says of a name that a test or a read with a default asked for and that was not there (ADR 0021
// rule 4.6): each form that goes on at one, from source to the generated session, once however often it runs.

const GAME = String.raw`let game = fromJson("{\"mood\": \"calm\", \"day1\": 1}", default: dict{})`;
const DEBUG: FreshRuntimeOptions = { seed: 7, debugMode: true };

/** The play of `source`, whose compile tells `told` and nothing else, each by its severity and code. */
async function started(source: string, options = DEBUG, told: readonly string[] = []) {
  const { plan: compiled, diagnostics } = compileProject([{ path: "main.tease", source }]);
  assert.deepEqual(
    diagnostics.map(({ severity, code }) => `${severity} ${code}`),
    told,
  );
  const { plan, table, program } = await generatedFixture(compiled!);
  const build = loadPlanned(plan, table, program);
  return { build, session: createFreshGeneratedSession(build, options) };
}

const found = (session: GeneratedRuntimeSession) =>
  session.missingNames().map(({ path, line, name, near }) => [`${path}:${line}`, name, near]);

/** What the forms read, with a function that waits, whose key makes the path before it a prepared one. */
const FIRST = `global speaker anna {
  name: "Anna"
  score: 1
  alais: 1
}
global speaker bea {
  name: "Bea"
  scores: 2
}
let who = bea
if load("level", default: "one") == "two" { who = anna }
function later(key: string) {
  wait 1 ms
  return key
}
let heroes = dict{ "first": dict{ "name": "Ann" } }
heroes[later("second")] = dict{ "name": "Bo" }
function taken {
  heroes.remove("first")
  return "name"
}
let box = load("box", default: { name: "Bo" })
${GAME}`;

/** Each form as a line of one script, and the name and the look-alike it tells; `null` where it tells none. */
const FORMS: readonly (readonly [
  line: string,
  told: readonly [name: string, near: string | null] | null,
])[] = [
  ['say "${game["moood"] is string}", instant', ["moood", "mood"]],
  ['say "${game["moood"] == "calm"}", instant', ["moood", "mood"]],
  ['say "${"calm" != game[later("moood")]}", instant', ["moood", "mood"]],
  ['switch game["moood"] { default { say "None.", instant } }', ["moood", "mood"]],
  ['say "${box.nmae is string}", instant', ["nmae", "name"]],
  // (a key that a call gives; a step before one, at one, and one that the call takes away)
  ['say "${game[later("moood")] is null}", instant', ["moood", "mood"]],
  ['say "${heroes["frist"][later("name")] is string}", instant', ["frist", "first"]],
  ['say "${heroes["first"][later("nmae")] is string}", instant', ["nmae", "name"]],
  ['say "${heroes["first"][taken()] is string}", instant', ["first", null]],
  ['say "${who.score is integer}", instant', ["score", "scores"]],
  ['say "${who.alais is integer}", instant', ["alais", "alias"]],
  ['say "${playerProfile.lastName is string}", instant', ["lastName", null]],
  ['say "${game.contains("moood")}", instant', ["moood", "mood"]],
  ['say game.get("moood", default: "none"), instant', ["moood", "mood"]],
  ['say "${load("levle", default: 1)}", instant', ["levle", "level"]],
  ['say "${game.contains("Mood")}", instant', ["Mood", "mood"]],
  ['say "${game.contains("day2")}", instant', ["day2", null]],
  // (a name that is there, a saved value of another type, and a place in a list)
  ['say "${game["mood"] is string}", instant', null],
  ['say "${load("size", default: 1)}", instant', null],
  ['say "${[1][later("four").length] is integer}", instant', null],
];

test("in Debug each form that goes on at a missing name tells its line, the name and the name like it", async () => {
  const { session } = await started(
    [FIRST, ...FORMS.map(([line]) => line), "exit"].join("\n"),
    {
      ...DEBUG,
      scriptStorage: [
        { key: "box", value: { kind: "object", properties: [{ name: "name", value: "Ann" }] } },
        { key: "level", value: "three" },
        { key: "size", value: "large" },
      ],
    },
    // (the compiler asks about `box.nmae` and `heroes["frist"]` too)
    ["info TSV081", "info TSV081"],
  );
  session.run();
  for (let atMs = 1; session.view().status === "waiting"; atMs += 1) {
    session.observeTime(atMs);
    session.run();
  }
  assert.equal(session.view().status, "halted");
  const before = FIRST.split("\n").length;
  assert.deepEqual(
    found(session),
    FORMS.flatMap(([, told], at) =>
      told === null ? [] : [[`main.tease:${before + at + 1}`, ...told]],
    ),
  );
});

const REPEATED = [
  GAME,
  'let key = "moood"',
  "repeat 2 {",
  '  if game[key] is string or game.contains("feeling") { say "There.", instant }',
  '  key = "met"',
  "  wait 1 s",
  "}",
  "exit",
].join("\n");

test("each read tells the first name it missed once in a play, a fork's included; a restored session starts afresh", async () => {
  const { build, session } = await started(REPEATED);
  const once = [
    ["main.tease:4", "moood", "mood"],
    ["main.tease:4", "feeling", null],
  ];
  session.run();
  assert.deepEqual(found(session), once);
  const save = session.exportSave();
  const forked = session.fork();
  assert.deepEqual(found(forked), once);
  for (const played of [session, forked]) {
    played.observeTime(1000);
    played.run();
    assert.deepEqual(found(played), once);
  }
  const restored = restoreGeneratedSession(build, save);
  assert.deepEqual(found(restored), []);
  restored.observeTime(1000);
  restored.run();
  assert.deepEqual(found(restored), [["main.tease:4", "met", null], once[1]]);
});

test("a step that a later key takes away is its own read, and a long name is shown where it differs", async () => {
  const long = "https://example.org/".padEnd(1100, "a");
  const { session } = await started(
    `let heroes = dict{ "first": dict{ "stats": dict{ "name": "Ann" } } }
let turn = 0
function ability {
  wait 1 ms
  if turn == 2 { heroes["first"].remove("stats") } else { heroes.remove("first") }
  return "name"
}
repeat 3 {
  turn = turn + 1
  say "\${heroes["first"]["stats"][ability()] is string}", instant
  heroes["first"] = dict{ "stats": dict{ "name": "Ann" } }
}
let rooms = [{ stats: dict{ "name": "Hall" }, which: "name" }, { other: dict{ "name": "Attic" }, which: "name" }]
repeat 2 {
  say "\${rooms[0].stats[rooms.removeFirst().which] is string}", instant
}
let colours = dict{ "${long}color": 1 }
say "\${colours.contains(["${long}colour"].random())}", instant
exit`,
  );
  session.run();
  for (let atMs = 1; session.view().status === "waiting"; atMs += 1) {
    session.observeTime(atMs);
    session.run();
  }
  const [colour] = session.missingNames(3);
  assert.match(`${colour?.name} ${colour?.near}`, /^…a+colour …a+color$/u);
  assert.deepEqual(found(session).slice(0, 3), [
    ["main.tease:10", "first", null],
    ["main.tease:10", "stats", null],
    ["main.tease:15", "stats", null],
  ]);
});

test("a step taken away from the path that a file begins with is its own read, also in a restored session", async () => {
  const { plan, diagnostics } = compileProject([
    {
      path: "main.tease",
      source: `global speaker ann {
  info: dict{ "stats": dict{ "name": "Ann" } }
}
global squad = set[ann]
global heroes = dict{ "first": dict{ "stats": dict{ "name": "Ann" } } }
call "check.tease"
heroes["first"] = dict{ "score": dict{ "name": "Bo" } }
call "check.tease"
call "copy.tease"
exit`,
    },
    {
      path: "check.tease",
      source: `if (
  heroes["first"]["stats"]
)[ability()] is string { say "There.", instant }
end
function ability {
  wait 1 ms
  heroes.remove("first")
  return "name"
}`,
    },
    {
      // (a member of a set is a copy, which the path goes on from)
      path: "copy.tease",
      source: `if (
  squad.first.info["stats"]
)[ability()] is string { say "There.", instant }
end
function ability {
  wait 1 ms
  ann.info.remove("stats")
  return "name"
}`,
    },
  ]);
  assert.ok(plan, JSON.stringify(diagnostics));
  for (const options of [{}, { form: "debug" }] as const) {
    const { table, program } = await generatedFixture(plan, options);
    const build = loadPlanned(plan, table, program);
    const waiting = createFreshGeneratedSession(build, DEBUG);
    waiting.run();
    const session = restoreGeneratedSession(build, waiting.exportSave());
    for (let atMs = 1; session.view().status === "waiting"; atMs += 1) {
      session.observeTime(atMs);
      session.run();
    }
    assert.equal(session.view().status, "halted");
    assert.deepEqual(
      found(session),
      [
        ["check.tease:2", "first", null],
        ["check.tease:2", "stats", null],
        ["copy.tease:2", "stats", null],
      ],
      JSON.stringify(options),
    );
  }
});

test("a step is found of a path that is the whole of what a file begins with, and past its start the start", () => {
  const path = "rooms[0].stats[rooms.removeFirst().which]";
  const source = `global rooms = [{ stats: dict{ name: "Hall" }, which: "name" }]
switch ${path} {
  case "Hall" { say "There.", instant }
}
exit`;
  const plan = compileValidPlan(source);
  const { facts } = readGeneratedTable(generateJavaScript(plan).table);
  const { entryInstruction } = plan.files[0]!;
  const whole = facts.places.find(({ instruction }) => instruction === entryInstruction)!;
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((after) => {
      const { span } = stepPlace(facts, whole, after);
      return source.slice(span.so, span.eo);
    }),
    [path, "rooms[0].stats", "rooms[0]", "rooms", "rooms"],
  );
});

test("a play in Debug goes on where a damaged table does not lead to a lost step", async () => {
  const plan =
    compileValidPlan(`global heroes = dict{ "first": dict{ "stats": dict{ "name": "Ann" } } }
if heroes["first"]["stats"][ability()] is string { say "There.", instant }
exit
function ability {
  wait 1 ms
  heroes.remove("first")
  return "name"
}`);
  const { table, program } = await generatedFixture(plan);
  const { entryInstruction } = plan.files[0]!;
  const root = table.places.findIndex(
    (row) => typeof row !== "number" && row.instruction === entryInstruction,
  );
  // (another instruction's place after the path's root cuts the root off from the steps)
  const places = table.places.with(root + 1, entryInstruction + 1);
  const session = createFreshGeneratedSession(
    loadPlanned(plan, { ...table, places } satisfies GeneratedTable, program),
    DEBUG,
  );
  session.run();
  session.observeTime(1);
  session.run();
  assert.equal(session.view().status, "halted");
  assert.deepEqual(found(session), [["main.tease:2", "first", null]]);
});

test("a host's list of missing names is its own, and it gets none of an operation that is running or threw", async () => {
  const { session } = await started(
    `${GAME}\nsay "\${game.contains("moood")}", instant\nwait 1 s\nsay "\${game.contains("met")}", instant\nexit`,
  );
  session.run();
  const kept = Object.freeze(session.missingNames());
  const forked = session.fork();
  session.observeTime(1000);
  session.run();
  assert.equal(session.view().status, "halted");
  assert.equal(kept.length, 1);
  assert.deepEqual(
    [0, 1, 2].map((from) => session.missingNames(from).map(({ name }) => name)),
    [["moood", "met"], ["met"], []],
  );
  assert.throws(() => session.missingNames(-1), TypeError);
  const refused = () => assert.throws(() => forked.missingNames(), RuntimeSessionError);
  assert.throws(
    () =>
      playOn(forked, () => {
        refused();
        throw new Error("the host's own");
      }),
    /the host's own/u,
  );
  refused();
});

test("a play tells of missing names only while Debug is on", async () => {
  const { session } = await started(REPEATED, { seed: 7 });
  session.run();
  assert.deepEqual(found(session), []);
  session.setDebugMode(true);
  session.observeTime(1000);
  session.run();
  assert.equal(found(session).length, 2);
  session.setDebugMode(false);
  assert.equal(found(session).length, 2);
});
