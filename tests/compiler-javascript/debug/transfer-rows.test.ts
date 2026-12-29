import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { PlanControlFlow } from "../../../src/plan/control-flow.js";
import type { Instruction, InstructionPlan } from "../../../src/plan/model.js";
import { resumePlaces } from "../../../src/plan/resume-rows.js";
import { planWaits } from "../../../src/plan/waits.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The debug form's driver-only rows (#4387, `TransferCleanupRow`): after the first stage's rows, a four-key row for
// each destination of a file `goto`, a label `goto` and a file `end` whose role and resume have no row yet, in the
// order of the interface draft #4387's comment 43798 accepted. Each case names its destinations by source facts before
// the generator runs; the plan's own tables turn them into resume places.

type Files = Readonly<Record<string, string>>;

/** A destination as the source names it: a file's entry, a root label, or the continuation of a file's nth call. */
type Destination =
  | { readonly role: "entry"; readonly file: string }
  | { readonly role: "label"; readonly file: string; readonly label: string }
  | { readonly role: "completedCall"; readonly file: string; readonly call: number };

const entry = (file: string): Destination => ({ role: "entry", file });
const label = (file: string, name: string): Destination => ({ role: "label", file, label: name });
const completedCall = (file: string, call = 0): Destination => ({
  role: "completedCall",
  file,
  call,
});

/** The compiled plan of `files`, which must compile without an error. */
function compiled(files: Files): InstructionPlan {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  const errors = result.diagnostics.filter(({ severity }) => severity === "error");
  assert.deepEqual(errors, [], JSON.stringify(files));
  return result.plan!;
}

function fileOf(plan: InstructionPlan, path: string) {
  const file = plan.files.find((candidate) => candidate.path === path);
  assert.ok(file !== undefined, path);
  return file;
}

/** The resume place `destination` names in `plan`: `2 × instruction` of an entry or label, `2(i + 1)` of call `i`. */
function resumeOf(plan: InstructionPlan, destination: Destination): number {
  const file = fileOf(plan, destination.file);
  if (destination.role === "entry") return 2 * file.entryInstruction;
  if (destination.role === "label") {
    const found = file.labels.find(({ name }) => name === destination.label);
    assert.ok(found !== undefined, destination.label);
    return 2 * found.instruction;
  }
  const calls: number[] = [];
  for (let at = file.startInstruction; at < file.endInstruction; at += 1) {
    const instruction = plan.instructions[at]!;
    if (instruction.kind === "transfer" && instruction.mode === "call") calls.push(at);
  }
  assert.ok(
    destination.call < calls.length,
    `${destination.file} has call ${String(destination.call)}`,
  );
  return 2 * (calls[destination.call]! + 1);
}

/**
 * Checks `plan`'s debug table: its four-key rows are exactly `added`, after every first-stage row, each `reused`
 * destination is a first-stage row, and every row is held at `-1 - 4N - k`, unique by role and resume, a resume place
 * of its role, with no hold a region writes at a four-key row.
 */
function checkRows(
  name: string,
  plan: InstructionPlan,
  added: readonly Destination[],
  reused: readonly Destination[] = [],
): void {
  const debug = generateJavaScript(plan, { form: "debug" });
  const { events } = debug.table.debug!;
  const first = events.findIndex((row) => "trigger" in row);
  const driver = first < 0 ? [] : events.slice(first);
  assert.ok(
    driver.every((row) => "trigger" in row),
    `${name}: first-stage rows come first`,
  );
  assert.deepEqual(
    driver,
    added.map((destination, at) => ({
      role: destination.role,
      resume: resumeOf(plan, destination),
      place: -1 - 4 * plan.instructions.length - (first + at),
      trigger: "transferCleanup",
    })),
    name,
  );
  for (const row of driver)
    assert.deepEqual(Object.keys(row), ["role", "resume", "place", "trigger"], name);
  for (const destination of reused)
    assert.ok(
      events.some(
        (row) =>
          !("trigger" in row) &&
          row.role === destination.role &&
          row.resume === resumeOf(plan, destination),
      ),
      `${name}: ${destination.role} at ${destination.file} is a first-stage row`,
    );
  const roles = resumePlaces(plan, planWaits(plan));
  const keys = new Set<string>();
  events.forEach(({ role, resume, place }, row) => {
    assert.equal(place, -1 - 4 * plan.instructions.length - row, name);
    assert.ok(
      roles.get(resume)?.includes(role),
      `${name}: ${role}:${String(resume)} is a resume place in its role`,
    );
    keys.add(`${role}:${String(resume)}`);
  });
  assert.equal(keys.size, events.length, `${name}: one row per role and resume`);
  for (let row = Math.max(first, 0); first >= 0 && row < events.length; row += 1)
    assert.ok(
      !debug.module.includes(`d.event(${String(row)})`),
      `${name}: no region asks at row ${String(row)}`,
    );
}

const tagged = (source: string): string => `---\ntags: "scene"\n---\n${source}`;
const ROOM = { "room.tease": 'say "room", instant\nexit' };
const NOTES = { "notes.tease": "function spare(x) { return x }" };

/** Each region a transfer stands in: its statement `s` placed there in `main.tease`, and the handler kind it has. */
const REGIONS: Readonly<Record<string, { wrap: (s: string) => string; handler: string | null }>> = {
  root: { wrap: (s) => s, handler: "root" },
  function: { wrap: (s) => `function f {\n  ${s}\n}\nf()`, handler: null },
  timer: { wrap: (s) => `timer async 1 s {\n  ${s}\n}\nwait 2 s`, handler: "timer" },
  media: {
    wrap: (s) => `playAudio async "a.mp3" {\n  finish {\n    ${s}\n  }\n}\nwait 2 s`,
    handler: "media",
  },
  button: { wrap: (s) => `showPermanentButton "Go" {\n  ${s}\n}\nwait 2 s`, handler: "button" },
};

/** Source variants that exercise the closed list: each project around the statement, the instruction, its rows. */
const FORMS: Readonly<
  Record<
    string,
    {
      readonly files: (wrap: (s: string) => string) => Files;
      /** In `site`'s file: `main.tease`, or the called `child.tease` for an `end`. */
      readonly site: (instruction: Instruction) => boolean;
      readonly siteFile?: string;
      readonly added: readonly Destination[];
      readonly reused?: readonly Destination[];
    }
  >
> = {
  gotoLiteral: {
    files: (r) => ({ "main.tease": `${r('goto "room.tease"')}\nexit`, ...ROOM }),
    site: (i) => i.kind === "transfer" && i.mode === "goto" && "file" in i.destination,
    added: [entry("room.tease")],
  },
  gotoGlob: {
    files: (r) => ({
      "main.tease": `${r('goto "room-*.tease"')}\nexit`,
      "room-a.tease": 'say "a", instant\nexit',
      "room-b.tease": 'say "b", instant\nexit',
    }),
    site: (i) => i.kind === "transfer" && i.mode === "goto" && "pick" in i.destination,
    added: [entry("room-a.tease"), entry("room-b.tease")],
  },
  gotoTagged: {
    files: (r) => ({
      "main.tease": `${r('goto tagged "scene"')}\nexit`,
      "a.tease": tagged('say "a", instant\nexit'),
      "b.tease": tagged('say "b", instant\nexit'),
    }),
    site: (i) => i.kind === "transfer" && i.mode === "goto" && "value" in i.destination,
    added: [entry("main.tease"), entry("a.tease"), entry("b.tease")],
  },
  gotoComputedQuiet: {
    files: (r) => ({
      "main.tease": `let p = "room.tease"\n${r("goto script(p)")}\nexit`,
      ...ROOM,
      ...NOTES,
    }),
    site: (i) => i.kind === "transfer" && i.mode === "goto" && "value" in i.destination,
    added: [entry("main.tease"), entry("room.tease")],
  },
  gotoComputedLoad: {
    files: (r) => ({
      "main.tease": `${r('goto script(load "path", default: "room.tease")')}\nexit`,
      ...ROOM,
    }),
    site: (i) => i.kind === "transfer" && i.mode === "goto" && "value" in i.destination,
    added: [],
    reused: [entry("main.tease"), entry("room.tease")],
  },
  label: {
    files: (r) => ({
      "main.tease": `${r("goto spot")}\nexit\nlabel spot\nsay "spot", instant\nexit`,
    }),
    site: (i) => i.kind === "goto",
    added: [label("main.tease", "spot")],
  },
  endExplicit: {
    files: (r) => ({
      "main.tease": 'call "child.tease"\nsay "back", instant\nexit',
      "child.tease": `${r("end")}\nsay "after", instant\nend`,
    }),
    site: (i) => i.kind === "end",
    siteFile: "child.tease",
    added: [completedCall("main.tease")],
  },
  callLiteral: {
    files: (r) => ({ "main.tease": `${r('call "child.tease"')}\nexit`, "child.tease": "end" }),
    site: (i) => i.kind === "transfer" && i.mode === "call" && "file" in i.destination,
    added: [completedCall("main.tease")],
  },
  callGlob: {
    files: (r) => ({
      "main.tease": `${r('call "child-*.tease"')}\nexit`,
      "child-a.tease": "end",
      "child-b.tease": "end",
    }),
    site: (i) => i.kind === "transfer" && i.mode === "call" && "pick" in i.destination,
    added: [completedCall("main.tease")],
  },
  callTagged: {
    files: (r) => ({
      "main.tease": `${r('call tagged "scene"')}\nexit`,
      "a.tease": tagged("end"),
      "b.tease": tagged("end"),
    }),
    site: (i) => i.kind === "transfer" && i.mode === "call" && "value" in i.destination,
    added: [completedCall("main.tease")],
  },
  callComputed: {
    files: (r) => ({
      "main.tease": `let p = "child.tease"\n${r("call script(p)")}\nexit`,
      "child.tease": "end",
    }),
    site: (i) => i.kind === "transfer" && i.mode === "call" && "value" in i.destination,
    added: [completedCall("main.tease")],
  },
};

test("each form of the closed list in each region gives its destinations' rows, and every combination is a case", () => {
  const cases: string[] = [];
  for (const [form, { files, site, siteFile, added, reused }] of Object.entries(FORMS))
    for (const [region, { wrap, handler }] of Object.entries(REGIONS)) {
      const name = `${form}/${region}`;
      const plan = compiled(files(wrap));
      const flow = new PlanControlFlow(plan);
      const { startInstruction, endInstruction } = fileOf(plan, siteFile ?? "main.tease");
      const held = plan.instructions.some((instruction, at) => {
        if (at < startInstruction || at >= endInstruction || !site(instruction)) return false;
        const owner = flow.functionOf(at);
        return handler === "root" ? owner === null : owner !== null && owner.handler === handler;
      });
      assert.ok(held, `${name}: its form stands in its region`);
      checkRows(name, plan, added, reused);
      cases.push(name);
    }
  assert.deepEqual(
    cases,
    Object.keys(FORMS).flatMap((form) => Object.keys(REGIONS).map((region) => `${form}/${region}`)),
  );
});

test("each pair of roles that can share a resume gives two rows there", () => {
  const pairs: readonly {
    name: string;
    files: Files;
    added: readonly Destination[];
    reused: readonly Destination[];
    shared: readonly [Destination, Destination];
  }[] = [
    {
      name: "entry and label: a file goto into a file that opens with a label",
      files: {
        "main.tease": 'goto "room.tease"',
        "room.tease": 'label top\nsay "room", instant\nif false { goto top }\nexit',
      },
      added: [entry("room.tease"), label("room.tease", "top")],
      reused: [],
      shared: [entry("room.tease"), label("room.tease", "top")],
    },
    {
      name: "completedCall and label: a label right after a file call",
      files: {
        "main.tease":
          'call "child.tease"\nlabel after\nsay "back", instant\nif false { goto after }\nexit',
        "child.tease": "end",
      },
      added: [label("main.tease", "after"), completedCall("main.tease")],
      reused: [],
      shared: [label("main.tease", "after"), completedCall("main.tease")],
    },
  ];
  for (const { name, files, added, reused, shared } of pairs) {
    const plan = compiled(files);
    assert.equal(resumeOf(plan, shared[0]), resumeOf(plan, shared[1]), name);
    checkRows(name, plan, added, reused);
  }
  // boundary and label: a label right after `t.resume()`, whose first-stage boundary hold stays.
  const plan = compiled({
    "main.tease":
      'let t = timer async 9 s { say "t", instant }\nt.pause()\nt.resume()\nlabel after\nsay "x", instant\nif false { goto after }\nexit',
  });
  const at = resumeOf(plan, label("main.tease", "after"));
  const { events } = generateJavaScript(plan, { form: "debug" }).table.debug!;
  const boundary = events.findIndex((row) => row.role === "boundary" && row.resume === at);
  assert.ok(boundary >= 0 && !("trigger" in events[boundary]!));
  assert.ok(
    generateJavaScript(plan, { form: "debug" }).module.includes(`d.event(${String(boundary)})`),
  );
  checkRows("boundary and label", plan, [label("main.tease", "after")]);
});

test("rows are offered by instruction, then a computed goto's runnable entries, then every file call's continuation", () => {
  // main's startup declaration puts its start before its entry. The callee is declarations-only, and the project holds
  // no written `end`. A literal `goto` names a file the later pick holds too, with a label `goto` between them.
  const plan = compiled({
    "main.tease":
      'global level = 1\nlet p = "room.tease"\nif level > 5 { goto script(p) }\nif level > 4 { goto "room-b.tease" }\nif level > 3 { goto spot }\nif level > 2 { goto "room-*.tease" }\ncall "notes.tease"\ncall script("notes.tease")\nexit\nlabel spot\nsay "spot", instant\nexit',
    ...ROOM,
    "room-a.tease": 'say "a", instant\nexit',
    "room-b.tease": 'say "b", instant\nexit',
    ...NOTES,
  });
  const main = fileOf(plan, "main.tease");
  assert.notEqual(main.startInstruction, main.entryInstruction);
  // Only the closing `end`s, each of no width, which `compileStableProject` writes.
  assert.ok(!plan.instructions.some(({ kind, span }) => kind === "end" && span.so !== span.eo));
  checkRows("order", plan, [
    entry("room-b.tease"),
    label("main.tease", "spot"),
    entry("room-a.tease"),
    entry("main.tease"),
    entry("room.tease"),
    completedCall("main.tease", 0),
    completedCall("main.tease", 1),
  ]);
  // The release table is the debug one without `debug`, and without the places after the release form's.
  const { debug: _debug, places, ...table } = generateJavaScript(plan, { form: "debug" }).table;
  const { places: releasePlaces, ...releaseTable } = generateJavaScript(plan).table;
  assert.deepEqual(releaseTable, table);
  assert.deepEqual(places.slice(0, releasePlaces.length), releasePlaces);
});

test("every Debug table carries the capability after its rows, then its unit rows and the trace's, and the release table has no debug", () => {
  const plan = compiled({ "main.tease": 'say "x", instant\nexit' });
  const { debug } = generateJavaScript(plan, { form: "debug" }).table;
  assert.deepEqual(Object.keys(debug!), ["marks", "events", "transferCleanup", "units", "trace"]);
  assert.deepEqual(debug!.events, []);
  assert.equal(debug!.transferCleanup, true);
  assert.deepEqual(debug!.units, []);
  assert.equal(debug!.trace, true);
  assert.equal(generateJavaScript(plan).table.debug, undefined);
});
