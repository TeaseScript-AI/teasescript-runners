import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";
import { existsSync, readFileSync } from "node:fs";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { planNames } from "../../../src/plan/names.js";
import { type PlanRegion, resumeRows } from "../../../src/plan/resume-rows.js";
import { type RegionSlot, regionSlots } from "../../../src/plan/slot-order.js";
import { planWaits } from "../../../src/plan/waits.js";
import { type GeneratedBuild, loadBuild } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { generatedFixture, waitingPlan } from "../../helpers/generated-waiting/waiting-side.js";
import { closing, type Expected, exit, type Files, fault, says, waited } from "../played.js";
import { wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";
import { factsOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

const FRESH = { seed: 7 };
const MODULES = "tests/helpers/generated-waiting/modules";

/** A delay until `deadlineMs` with its display and label as written, observed at it (`waited`). */
const delayed = (deadlineMs: number, display: string, label?: string): string[] => [
  `request delay deadlineMs=${deadlineMs} display=${JSON.stringify(display)}${label === undefined ? "" : ` label=${JSON.stringify(label)}`}`,
  `observe ${deadlineMs}`,
  `completed delay completed deadlineMs=${deadlineMs}`,
];
/** A paced say's reading time until `deadlineMs`, skippable, observed at it. */
const paced = (deadlineMs: number): string[] => [
  `request chatPacingGate deadlineMs=${deadlineMs} skippable=true`,
  `observe ${deadlineMs}`,
  `completed chatPacingGate completed deadlineMs=${deadlineMs}`,
];

/** The rows of `ROOT` that draw, and how often (V30 §27): none else. */
const DRAWS: Readonly<Record<string, number>> = { "wait-family": 8, "wait-limit": 1 };

/**
 * Each fixture's files with its play, each delay observed at its deadline: a `wait`'s and a blocking timer's (V30 §27),
 * a paced say's reading time (`docs/runtime/INTERACTIONS.md`, "Smart-autoplay session settings": 1,500 ms and the
 * larger of 300 ms a word and 30 ms a character), and its stores at the end.
 */
const ROOT: readonly (readonly [
  fixture: string,
  files: readonly string[],
  lines: readonly Expected[],
  globals?: Readonly<Record<string, unknown>>,
])[] = [
  ["wait", ["main.tease"], [...waited(1000), ...waited(3000), ...waited(3500), exit("exit")]],
  // Each wait or timer round with a range draws once (V30 §27): eight, a one-value range's too. RECORDED: seed 7's
  // draws from the five ranges of more than one value, `(1..3) s` 1, `r`'s two 1, the timers' 2, 2 and 1, as
  // calls.test.ts's "random" rows: no document says which number a draw gives. A zero `wait` waits for nothing (`wait z s`, `wait 0 s`); a timer
  // with no display is visible, its label shown where written, `""` too (V30 §27).
  [
    "wait-family",
    ["main.tease"],
    [
      ...waited(1000),
      ...waited(1001),
      ...waited(1003),
      ...delayed(2003, "visible"),
      ...delayed(2503, "visible"),
      ...delayed(122503, "hidden"),
      ...delayed(124503, "mystery", "Hold"),
      ...delayed(125503, "mystery", ""),
      ...delayed(126503, "mystery", "Beat"),
      ...delayed(127503, "hidden", "Late"),
      exit("exit"),
    ],
  ],
  // The largest safe deadline is waited for; one more millisecond, drawn from its range, is a deadline no session can
  // hold (TSR050, the timer's duration).
  ["wait-limit", ["main.tease"], [...waited(9007199254740991), fault("TSR050", "range", "1..=1")]],
  // "first" is one word of 5 characters, 1,800 ms; `2 s` is its own reading time; `instant` none.
  [
    "paced-say",
    ["main.tease"],
    [
      ...says("first"),
      ...paced(1800),
      ...says("second"),
      ...paced(3800),
      ...says("now"),
      ...waited(4800),
      exit("exit"),
    ],
  ],
  ["startup", ["main.tease"], [...waited(1000), exit("exit")], { n: 1, title: "a" }],
  ["fault-root", ["main.tease"], [...waited(1000), fault("TSR025", "key", "5")]],
  // main.tease enters room.tease; its second round says and exits (V30 §26).
  [
    "goto-self",
    ["main.tease", "room.tease"],
    [...waited(1000), ...says("again"), ...waited(2000), exit("exit", "room.tease")],
    { rounds: 2 },
  ],
  // room.tease's loop, then main.tease again after its startup, its global kept and its `let` fresh (V30 §26, §29).
  [
    "goto-file",
    ["main.tease", "room.tease"],
    [
      ...waited(1000),
      ...waited(2000),
      ...says("a"),
      ...waited(3000),
      ...says("b"),
      ...waited(4000),
      ...says("main"),
      exit("exit"),
    ],
    { visits: 2 },
  ],
];

/** A fixture's files by path, as compiled: `<name>.tease` as main.tease, or each file of its folder. */
function fixtureFiles(name: string, paths: readonly string[]): Files {
  return paths.length === 1 && existsSync(`${MODULES}/${name}.tease`)
    ? { "main.tease": readFileSync(`${MODULES}/${name}.tease`, "utf8") }
    : Object.fromEntries(
        paths.map((path) => [path, readFileSync(`${MODULES}/${name}/${path}`, "utf8")]),
      );
}

/** The stage's build of `plan`. */
async function stageBuild(plan: InstructionPlan): Promise<GeneratedBuild<GeneratedLibrary>> {
  const { table, program } = await generatedFixture(plan);
  return loadBuild(plan, table, program);
}

test("a wait, a timer and a paced say in a root region run on the chain, restored at each stop or not", async () => {
  for (const [name, paths, lines, globals] of ROOT) {
    const plan = waitingPlan(name);
    const files = fixtureFiles(name, paths);
    const stores = globals === undefined ? {} : { stores: { globals } };
    const draws = DRAWS[name] ?? 0;
    assert.equal(
      await wrongRow({ files, plan, lines, draws, ways: ["-", "R"], ...stores }),
      null,
      name,
    );
  }
});

test("the save at a wait inside a function holds the frame its row gives, over the root frame its call row gives", async () => {
  // `goto-label`'s first stop: `wait 1 s` in `again(n)`, called by `box.text = again(i)` in `for i`'s first round: 38,
  // the root's call of `again` (`resumeRows`), loop 1 active; 69, `again`'s await, its parameter supplied by that call.
  const written: readonly (readonly [
    frame: { kind: "root" | "function"; functionId?: number; activation: number; place: number },
    slots: [string, unknown][],
  ])[] = [
    [
      { kind: "root", activation: 0, place: 38 },
      [
        ["temporary 1", { unset: true }], // 38: past its lifetime
        ["temporary 2", { unset: true }], // 38: not held across the call
        ["i", 1], // 38: loop 1 active, at its first item
        ["loop 1 source", { loopSource: { items: [2], start: 0, length: 2 } }], // 38: `[1, 2]` from position 1 on
        ["loop 1 position", 1], // 38: loop 1 active, past its first item
        ["x", { unset: true }], // 38: its scope, the `if` in the loop, not entered
        // 38: the target of `box.text`, held across the call
        [
          "temporary 3",
          { reference: { root: { activation: 0, name: "box" }, path: [], detached: false } },
        ],
        ["temporary 4", { unset: true }], // 38: unset, the call's destination
      ],
    ],
    [
      { kind: "function", functionId: 1, activation: 0, place: 69 },
      [["n", 1]], // 69: parameter 0, which 38's call supplies with `i`
    ],
  ];
  const plan = waitingPlan("goto-label");
  const rows = resumeRows(plan, planWaits(plan)).places;
  assert.deepEqual(
    rows.get(testPlace(38))?.map(({ role }) => role),
    ["call"],
  );
  assert.deepEqual(factsOf(plan).calls.get(testPlace(38))?.supplied, [0]);
  assert.deepEqual(
    rows.get(testPlace(69))?.map(({ role }) => role),
    ["await"],
  );
  const names = planNames(plan);
  const slotName = (slot: RegionSlot): string => {
    switch (slot.kind) {
      case "temporary":
        return `temporary ${slot.id}`;
      case "variable":
        return slot.variable.name;
      case "loop":
        return `loop ${slot.loopId} ${slot.part}`;
      default:
        return "record";
    }
  };
  for (const [{ kind, functionId }, slots] of written) {
    const region: PlanRegion =
      kind === "root" ? { kind: "root", file: 0 } : { kind: "function", functionId: functionId! };
    assert.deepEqual(
      regionSlots(plan, names, region).map(slotName),
      slots.map(([name]) => name),
      kind,
    );
  }
  const session = createFreshGeneratedSession(await stageBuild(plan), FRESH);
  session.run();
  // EVIDENCE: `exportSave` writes the chain in `state` (FORMATS.md).
  const saved = JSON.parse(session.exportSave()) as { state: { chain: unknown } };
  assert.deepEqual(
    saved.state.chain,
    written.map(([frame, slots]) => ({ ...frame, slots: slots.map(([, value]) => value) })),
  );
});

test("each slot whose lifetime ends before an await is unset in the frame saved there, which restores and runs on", async () => {
  // A switch's subject, a loop's state and a block's `let`, each ended before the wait.
  for (const [source, said] of [
    ['let n = 1\nswitch n {\n  case 1 {\n    say "one", instant\n  }\n}\nwait 1 s\nexit', "one"],
    ['repeat 1 {\n  say "a", instant\n}\nwait 1 s\nexit', "a"],
    ["if true {\n  let b = 1\n  say b, instant\n}\nwait 1 s\nexit", "1"],
  ] as const) {
    const plan = compileProject([{ path: "main.tease", source }]).plan!;
    assert.ok(regionSlots(plan, planNames(plan), { kind: "root", file: 0 }).length > 0, source);
    const session = createFreshGeneratedSession(await stageBuild(plan), FRESH);
    session.run();
    assert.equal(session.view().status, "waiting", source);
    const [frame] = session.inspectState().chain;
    assert.ok(frame !== undefined && frame.slots.length > 0, source);
    for (const slot of frame.slots) assert.deepEqual(slot, { unset: true }, source);
    assert.equal(
      await wrongRow({
        files: source,
        lines: [...says(said), ...waited(1000), closing()],
        ways: ["R"],
      }),
      null,
      source,
    );
  }
});
