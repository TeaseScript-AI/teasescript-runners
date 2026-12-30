import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedProgram } from "../../../src/compiler/javascript/model.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { resumePlaces } from "../../../src/plan/resume-rows.js";
import { planWaits } from "../../../src/plan/waits.js";
import { skipping } from "../../helpers/core-refusals.js";
import { debugRowsOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// The debug form's first-stage event rows (`eventEdges`, #4382) and the holds its regions write: each row of `HOLDING`
// gives exactly its rows, in order, each a resume place in its role below every mark's address, its hold where a save
// in its role stands; `NONE` gives none; the release form neither. Any arrival at such a row after an earlier event of
// the command holds (ruling 42275). The driver's rows after them (#4387) are `transfer-rows.test.ts`'s.

type Files = string | Readonly<Record<string, string>>;

/** The compiled plan of `files` (one source is `main.tease`), which must compile without an error. */
function compiled(files: Files): InstructionPlan {
  const sources = typeof files === "string" ? { "main.tease": files } : files;
  const result = compileProject(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
  );
  const errors = result.diagnostics.filter(({ severity }) => severity === "error");
  assert.deepEqual(errors, [], JSON.stringify(sources));
  return result.plan!;
}

/** The module's lines, trimmed. */
const linesOf = ({ module }: GeneratedProgram): string[] =>
  module.split("\n").map((line) => line.trim());

/**
 * The first-stage event rows of `plan`'s debug form as `role:resume`, after checking each row's address, its role, and
 * where its hold stands: a `boundary` row's right before its `rt.due(Q)`, an `await` row's right after its
 * `rt.await(A)` block and before any `rt.take(A)`; a driver row has none.
 */
function eventRows(plan: InstructionPlan): string[] {
  const debug = generateJavaScript(plan, { form: "debug" });
  const { marks, events } = debugRowsOf(debug.table);
  const roles = resumePlaces(plan, planWaits(plan));
  const lowest = Math.min(-1, ...marks.map(({ place }) => place));
  const lines = linesOf(debug);
  events.forEach((event, row) => {
    // A driver row after them is `transfer-rows.test.ts`'s; each row keeps its index for its hold's line.
    if ("trigger" in event) return;
    const { role, resume, place } = event;
    assert.equal(place, -1 - 4 * plan.instructions.length - row);
    assert.ok(place < lowest);
    assert.ok(
      roles.get(resume)?.includes(role),
      `${role}:${String(resume)} is a resume place in its role`,
    );
    const line = `if (d !== undefined && d.event(${String(row)})) return d.hold(fr, ${String(row)}, V());`;
    const hold = lines.indexOf(line);
    assert.equal(lines.lastIndexOf(line), hold, "one hold per row");
    if (role === "boundary") assert.equal(lines[hold + 1], `if (rt.due(${String(resume)})) {`);
    else if (role === "await") {
      // The hold is the line right after the closing brace of its own await guard, at the guard's indentation.
      const raw = debug.module.split("\n");
      const guard = raw.findIndex((text) => text.trim() === `if (rt.await(${String(resume)})) {`);
      const indent = raw[guard]!.slice(0, raw[guard]!.indexOf("if"));
      const close = raw.findIndex((text, at) => at > guard && text === `${indent}}`);
      assert.equal(hold, close + 1);
      const take = lines.findIndex((line) => line.includes(`rt.take(${String(resume)})`));
      assert.ok(take === -1 || take > hold);
    } else assert.equal(hold, -1);
  });
  return events.flatMap((row) => ("trigger" in row ? [] : [`${row.role}:${String(row.resume)}`]));
}

/** Each variant of the list: its source and its rows. */
const HOLDING: readonly {
  readonly name: string;
  readonly files: Files;
  readonly rows: readonly string[];
}[] = [
  {
    // Two arrivals at one entry: the computed `goto` after its load's warning, the literal one after its cleanup ends
    // the timer; each holds there after the command's first event.
    name: "a computed and a literal goto to one file",
    files: {
      "main.tease":
        'if load "branch", default: false {\n goto script(load "path", default: "room.tease")\n}\ntimer async 100 s\ngoto "room.tease"',
      "room.tease": 'say "room", instant\nexit',
    },
    rows: ["entry:0", "entry:14"],
  },
  {
    name: "a store that makes a block due",
    files:
      'let t = timer async 100 s { say "expired", instant }\nt.remaining = 0 ms\nsay "next", instant\nexit',
    rows: ["boundary:12"],
  },
  {
    // The boundary's own domain, by name: the store commits nothing, so a hold stands there only after an earlier
    // event of the same command (ruling 42266).
    name: "a plain object's store under a handle property's name",
    files:
      'let t = timer async 100 s { say "timer", instant }\nlet value = { remaining: 0 }\nvalue.remaining = 1\nsay value.remaining, instant\nexit',
    rows: ["boundary:14"],
  },
  {
    name: "a say of a positive constant",
    files: 'say "x", 2 s\nsay "next", instant\nexit',
    rows: ["await:1"],
  },
  {
    name: "a wait of a number and a unit",
    files: 'wait (2) ms\nsay "next", instant\nexit',
    rows: ["await:1"],
  },
  {
    name: "a timed button used as a value",
    files: 'let a = showButton "Q", timeout: 2 ms\nsay a, instant\nexit',
    rows: ["await:7"],
  },
  ...(["stop", "pause", "resume"] as const).map((method) => ({
    name: `a call with a timer's ${method}() as its argument`,
    files: `function f(x: integer?): integer { return x otherwise 0 }\nlet t = timer async 100 s\n${method === "stop" ? "" : "t.stop()\n"}let answer = f(t.${method}())\nsay answer, instant\nexit`,
    rows: [method === "stop" ? "entry:18" : "entry:20"],
  })),
  {
    name: "a call with a media's stop() as its argument",
    files:
      'function f(x: integer?): integer { return x otherwise 0 }\nlet m = playAudio async "a.mp3"\nlet result = f(m.stop())\nsay result, instant\nexit',
    rows: ["entry:18"],
  },
  {
    name: "a call with a load as its argument",
    files:
      'function f(x: integer): integer { return x }\nlet answer = f(load "k", default: 1)\nsay answer, instant\nexit',
    rows: ["entry:12"],
  },
  {
    name: "a computed goto, beside a file that runs nothing",
    files: {
      "main.tease": 'goto script(load "path", default: "room.tease")',
      "notes.tease": "function spare(x) { return x }",
      "room.tease": 'say "room", instant\nexit',
    },
    rows: ["entry:0", "entry:18"],
  },
  {
    // In a function the running root is the caller's: under a called room it may enter main.
    name: "a computed call in a global function",
    files: {
      "main.tease":
        'global function hop { call script(load "path", default: "main.tease") }\nif load "branch", default: false { call "room.tease" } else { hop() }\nexit',
      "room.tease": "hop()\nend",
      "notes.tease": "function spare(x) { return x }",
    },
    rows: ["entry:0", "entry:32", "entry:46"],
  },
  {
    name: "a computed call in a block of main while a called room waits",
    files: {
      "main.tease":
        'timer async 1 ms { call script(load "path", default: "main.tease") }\ncall "room.tease"\nexit',
      "room.tease": "wait 2 ms\nend",
    },
    rows: ["entry:0", "entry:16", "await:17"],
  },
  {
    // `callFile` refuses the running root's own file: here the room's, not main's.
    name: "a computed call in a called room's root",
    files: {
      "main.tease": 'call "room.tease"\nexit',
      "room.tease": 'call script(load "path", default: "main.tease")\nend',
      "notes.tease": "function spare(x) { return x }",
    },
    rows: ["entry:0", "entry:6"],
  },
  {
    // The first site leaves out main, its root's file; the room's site, whose root is another, admits it.
    name: "computed calls in two roots",
    files: {
      "main.tease": 'call script(load "path", default: "room.tease")\ncall "room.tease"\nexit',
      "room.tease": 'call script(load "path", default: "main.tease")\nend',
    },
    rows: ["entry:8", "entry:0"],
  },
  {
    name: "a return of a timer's stop()",
    files:
      'function f {\n let stopped = timer async 100 s\n timer async 200 s\n return stopped.stop()\n}\nlet answer = f()\nsay "next", instant\nexit',
    rows: ["completedCall:2"],
  },
  {
    name: "a return of a load",
    files:
      'function f: integer { return load "k", default: 1 }\nlet answer = f()\nsay answer, instant\nexit',
    rows: ["completedCall:2"],
  },
  {
    name: "a return of a fromJson",
    files:
      'function f(value: string): integer { return fromJson(value, files: false, default: 5) }\nlet answer = f("\\"bad\\"")\nsay answer, instant\nexit',
    rows: ["completedCall:2"],
  },
];

/** Sources with no variant of the list. */
const NONE: readonly { readonly name: string; readonly files: Files }[] = [
  { name: "a zero say", files: 'say "x", 0 ms\nsay "next", instant\nexit' },
  { name: "a smart say", files: 'say "x"\nsay "next", instant\nexit' },
  { name: "a wait of a load", files: 'wait (load "k", default: 0 ms)\nsay "next", instant\nexit' },
  { name: "a wait of a zero range", files: 'wait (0..=0) ms\nsay "next", instant\nexit' },
  {
    name: "a timed form",
    files:
      'let a = askForm "Q", fields: { ok: false }, timeout: 2 ms, onTimeout: "submit"\nsay a.ok, instant\nexit',
  },
  {
    name: "an untimed form",
    files: 'let a = askForm "Q", fields: { ok: false }\nsay a.ok, instant\nexit',
  },
  {
    name: "a prepared button without a timeout",
    files:
      'let caption = load "label", default: "Continue"\nlet elapsed = showButton caption\nsay elapsed, instant\nexit',
  },
  { name: "an untimed ask", files: 'let answer = askText "Q"\nsay answer, instant\nexit' },
  { name: "a capture", files: 'let answer = takePhoto()\nsay "next", instant\nexit' },
  { name: "a store", files: 'save 3 as "record"\nsay (load "record", default: 0), instant\nexit' },
  {
    name: "an audio wait",
    files: 'timer async 1 ms {\n let x = 1\n}\nplayAudio "a.mp3"\nsay "next", instant\nexit',
  },
  { name: "an instant say", files: 'say "x", instant\nexit' },
  {
    name: "a call with a list's remove() as its argument",
    files:
      "function f(x: integer?): integer { return x otherwise 0 }\nlet l = [1]\nlet answer = f(l.remove(2))\nsay answer, instant\nexit",
  },
  {
    name: "a call with a dict's remove() as its argument",
    files:
      'function f(x: integer): integer { return x }\nlet d: integer dict = dict{ a: 1 }\nlet answer = f(d.remove("a"))\nsay answer, instant\nexit',
  },
  {
    name: "quiet methods in a call and its return",
    files:
      'function f(x: string): string { return x.uppercase() }\nlet answer = f(" abc ".trim())\nsay answer, instant\nexit',
  },
  {
    name: "a one-file computed self-call",
    files: 'call script(load "path", default: "main.tease")\nsay "next", instant\nexit',
  },
  {
    name: "a plain call past a timer",
    files: {
      "main.tease": 'timer async 100 s\ncall "room.tease"\nexit',
      "room.tease": 'say "room", instant\nend',
    },
  },
  {
    name: "a file goto past a persistent timer",
    files: {
      "main.tease": 'timer(duration: 100 s, async: true, persist: true)\ngoto "room.tease"',
      "room.tease": 'say "room", instant\nexit',
    },
  },
  {
    name: "a label goto past a persistent timer",
    files:
      'timer(duration: 100 s, async: true, persist: true)\ngoto next\nlabel next\nsay "next", instant\nexit',
  },
  {
    // Each transition's cleanup ends a timer; its destination's row is the driver's alone (#4387).
    name: "cleanup at a file goto, a label goto and a called file's end",
    files: {
      "main.tease": 'timer async 100 s\ngoto "room.tease"',
      "room.tease": 'timer async 100 s\ngoto next\nlabel next\ncall "end.tease"\nexit',
      "end.tease": "timer async 100 s\nend",
    },
  },
];

test("each variant of the first stage's list gives its event row and its hold", () => {
  for (const { name, files, rows } of HOLDING)
    assert.deepEqual(eventRows(compiled(files)), rows, name);
});

test("a plan with no variant of the list gives no first-stage event row and no hold", () => {
  for (const { name, files } of NONE) {
    const plan = compiled(files);
    assert.deepEqual(eventRows(plan), [], name);
    assert.ok(!generateJavaScript(plan, { form: "debug" }).module.includes("d.event("), name);
  }
});

test("the release form holds no event row and asks for no hold", () => {
  // One source of each hold a region writes: a boundary's and an await's.
  for (const { name, files } of HOLDING.filter(({ rows }) =>
    ["boundary:12", "await:7"].includes(rows[0]!),
  )) {
    const plan = compiled(files);
    const release = generateJavaScript(plan);
    assert.equal(release.table.debug, undefined, name);
    assert.ok(!release.module.includes("d.event("), name);
    const { debug: _debug, places, ...table } = generateJavaScript(plan, { form: "debug" }).table;
    const { places: releasePlaces, ...releaseTable } = release.table;
    assert.deepEqual(table, releaseTable, name);
    assert.deepEqual(places.slice(0, releasePlaces.length), releasePlaces, name);
  }
});
