import assert from "node:assert/strict";
import { testPlace } from "../helpers/resume-place.js";
import baseNodeTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import type { Instruction, InstructionPlan } from "../../src/plan/model.js";
import { enteredPlaces, planLayout, resumePlaces, resumeRows } from "../../src/plan/resume-rows.js";
import { planWaits } from "../../src/plan/waits.js";
import { generatedBuild, playStops, type Stop, type StopFrame } from "./generated-stops.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseNodeTest, import.meta.url);

function compiled(files: Readonly<Record<string, string>>): InstructionPlan {
  const result = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { images: [] },
  );
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

const main = (source: string): Record<string, string> => ({ "main.tease": source });

const tied =
  "let b = timer async hidden 100 s { }\nlet a = timer async hidden 1 s { b = timer async hidden 1 s { wait 1 s } }";

/** Sources whose plays stop in every role: waits in loops and functions, calls, results, blocks, files, asks. */
const sources: readonly Record<string, string>[] = [
  main('wait 1 s\nlet n = 2\nwait 1 s\nsay "${n}"\nexit'),
  main("repeat 3 { wait 1 s }\nexit"),
  main('let total = 0\nfor x in [1, 2, 3] { wait 1 s\n total += x }\nsay "${total}"\nexit'),
  main("let i = 0\nwhile i < 2 { i += 1\n wait 1 s }\nexit"),
  main('function f(a) { wait 1 s\n return a + 1 }\nlet r = f(1) + f(2)\nsay "${r}"\nexit'),
  main(
    "function f(a) { wait 1 s\n return a }\nfunction outer(v) { wait 1 s\n return v }\nlet r = outer(f(1))\nexit",
  ),
  main("function f(a, b = 2) { wait 1 s\n return a + b }\nlet r = f(1)\nlet s = f(1, 3)\nexit"),
  main(
    "function d { wait 1 s\n return 5 }\nfunction f(a, b = d()) { return a + b }\nlet r = f(1)\nexit",
  ),
  main("function f { repeat 2 { wait 1 s } }\nrepeat 2 { f() }\nexit"),
  // A loop's list from a call is read on entry only: a caller stopped in the inner loop holds neither list.
  main(
    "function items { return [1, 2] }\nfunction pause { wait 1 s\n return 0 }\nfor a in items() { for b in items() { let r = pause() } }\nexit",
  ),
  main('let name = askText "Name?"\nsay "${name}"\nlet c = askChoice "a", "b"\nexit'),
  main('function ask { return askText "Name?" }\nlet name = ask()\nexit'),
  main("let items = [0, 0]\nfunction f { wait 1 s\n return 1 }\nitems[f()] = 7\nexit"),
  main("let beat = timer async hidden 1 s { wait 1 s }\nwait 3 s\nexit"),
  main("function site { let t = timer async hidden 0 s { wait 1 s } }\nsite()\nwait 2 s\nexit"),
  main(
    "let beat = timer async hidden 10 s { wait 1 s }\nfunction site(h) { h.remaining = 0 s }\nsite(beat)\nwait 2 s\nexit",
  ),
  main(
    `${tied}\nfunction site(h) { return h.pause() otherwise 7 }\nwait 2 s\nlet result = site(b)\nwait 2 s\nexit`,
  ),
  main(
    `${tied}\nfunction quiet(value) { }\nfunction site(h) { quiet(h.pause()) }\nwait 2 s\nsite(b)\nwait 2 s\nexit`,
  ),
  // A block made due by a pause inside an expression starts at its boundary, where the root holds the left operand.
  main(
    `${tied}\nfunction f(n) { return n + 1 }\nwait 2 s\nlet r = f(1) + [b.pause()].length + f(2)\nsay "\${r}", instant\nexit`,
  ),
  {
    "main.tease": 'function visit { call "rooms/hall.tease" }\nrepeat 2 { visit() }\nexit',
    "rooms/hall.tease": 'wait 1 s\nfunction onward { goto "rooms/side.tease" }\nonward()\nend',
    "rooms/side.tease": 'say "Which?", instant\nlet choice = askChoice "left", "right"\nend',
  },
  main('let locked = encryptText("x", password: "p", publicKey: false, timeLock: false)\nexit'),
  main(
    'function f { return encryptText("x", password: "p", publicKey: false, timeLock: false) }\nlet l = f()\nexit',
  ),
  main("goto later\nlet n = 1\nlabel later\nwait 1 s\nexit"),
  // a's block leaves by goto while b's is queued for the same time, so b starts above the root at the label or entry.
  main(
    "let a = timer async hidden 1 s { goto later }\nlet b = timer async hidden 1 s { wait 1 s }\nwait 5 s\nlabel later\nwait 1 s\nexit",
  ),
  {
    "main.tease":
      'let a = timer async hidden 1 s { goto "next.tease" }\nlet b = timer(duration: 1 s, async: true, persist: true) { wait 1 s }\nwait 5 s\nexit',
    "next.tease": "wait 1 s\nexit",
  },
  { "main.tease": 'call "side.tease"\nwait 1 s\nexit', "side.tease": "wait 1 s\nend" },
  // A caller that waits on its callee holding a say's prepared speaker and text, and a prepared reference.
  main(
    'speaker guide {\n    firstName: "Ann"\n}\nfunction f(n = 1) { wait 1 s\n return n - 1 }\nlet items = [1, 2]\nitems[f()] = 3\nsay as guide "n ${f(2)}"\nexit',
  ),
  // An ask in a while loop's condition, asked again each round.
  main('while askBoolean("Again?") {\n    wait 1 s\n}\nexit'),
  // An exit in a called file, in a file it calls, and after a called file's goto: today keeps the base root only.
  { "main.tease": 'call "side.tease"\nexit', "side.tease": "wait 1 ms\nexit" },
  {
    "main.tease": 'call "side.tease"\nexit',
    "side.tease": 'call "inner.tease"\nend',
    "inner.tease": "wait 1 ms\nexit",
  },
  {
    "main.tease": 'call "side.tease"\nexit',
    "side.tease": 'goto "other.tease"',
    "other.tease": "wait 1 ms\nexit",
  },
  // #2836: a store's prepared target held across an ask by the top frame.
  main('let obj = { x: "old" }\nobj.x = askText "Q"\nsay obj.x, instant\nexit'),
];

/**
 * The role of the row at `frame`'s place that a frame standing there is saved in, the first that fits: the top frame's
 * await or re-entry; below a block, a row a block may stand above (every role but a call, a file call and an exit);
 * below a callee or a called file's root, its call or file call.
 */
function rolesAt(rows: ReturnType<typeof resumeRows>, frame: StopFrame): string[] {
  const fits = ({ role }: { readonly role: string }) =>
    frame.above === null
      ? role === "await" || role === "reentry"
      : frame.above === "block"
        ? role !== "call" && role !== "fileCall" && role !== "exit"
        : role === (frame.above === "root" ? "fileCall" : "call");
  return (rows.places.get(testPlace(frame.place)) ?? [])
    .filter((row) => fits(row) && JSON.stringify(row.region) === JSON.stringify(frame.region))
    .slice(0, 1)
    .map((row) => row.role);
}

test("no false refusal: at every stop of every play on generated code, its save is read back, and each frame stands at a place its region is entered at", async () => {
  const roles = new Set<string>();
  let resumed = 0;
  let afterCall = 0;
  for (const files of sources) {
    const { plan, build } = await generatedBuild(files);
    const waits = planWaits(plan);
    const rows = resumeRows(plan, waits);
    const entered = enteredPlaces(planLayout(plan, waits), rows);
    // The ask in a loop's condition, whose first choice asks again, is played for its first rounds.
    const looping = Object.values(files)[0]!.startsWith("while askBoolean");
    const result = playStops(
      plan,
      build,
      ({ session, frames }) => {
        // An ended session's one root frame stands at its exit or at its file call, where no region is entered.
        if (session.view().status === "halted") {
          roles.add("exit");
          return;
        }
        for (const frame of frames) {
          // A frame with a callee or a called file above stands at its call place and is entered after the call.
          const waitsOnCall = frame.above === "function" || frame.above === "root";
          const place = waitsOnCall ? frame.place + 2 : frame.place;
          assert.ok(
            entered(frame.region).includes(testPlace(place)),
            `${JSON.stringify(files)}: ${JSON.stringify(frame.region)} at ${place}`,
          );
          if (waitsOnCall) afterCall += 1;
          else resumed += 1;
          for (const role of rolesAt(rows, frame)) roles.add(role);
        }
      },
      looping ? 7 : 200,
    );
    assert.ok(result.stops > 0, JSON.stringify(files));
    // Every play halts, but for the locks, which the play does not answer, and the looping ask, at its fourth ask.
    assert.deepEqual(
      [result.ending, result.waitingFor],
      Object.values(files)[0]!.includes("encryptText")
        ? ["unanswered lock", null]
        : looping
          ? ["the bound", "interaction"]
          : ["halted", null],
      JSON.stringify(files),
    );
  }
  // Every role is reached except `label`: a block's `goto` drops the other queued block, so no frame stands there.
  assert.deepEqual([...roles].sort(), [
    "await",
    "boundary",
    "call",
    "completedCall",
    "entry",
    "exit",
    "fileCall",
    "reentry",
  ]);
  assert.ok(resumed > 0 && afterCall > 0);
});

test("a place's row composes its roles: a block above the completed inner call, then the outer callee above it", async () => {
  // f's return value ends b's round, so b's block starts once the inner call completed, above the caller at 2(i + 1);
  // after it, the outer call stands at the same place with outer's frame above: one place, two roles.
  const { plan, build } = await generatedBuild(
    main(
      `${tied}\nfunction f(h) { return h.pause() otherwise 7 }\nfunction outer(v) { wait 1 s\n return v }\nwait 2 s\nlet r = outer(f(b))\nwait 2 s\nexit`,
    ),
  );
  const rows = resumeRows(plan, planWaits(plan));
  const placeRoles = new Map<number, Set<string>>();
  playStops(plan, build, ({ frames }) => {
    for (const frame of frames) {
      const seen = placeRoles.get(frame.place) ?? new Set<string>();
      for (const role of rolesAt(rows, frame)) seen.add(role);
      placeRoles.set(frame.place, seen);
    }
  });
  const both = [...placeRoles].filter(
    ([, roles]) => roles.has("completedCall") && roles.has("call"),
  );
  assert.equal(
    both.length,
    1,
    JSON.stringify([...placeRoles].map(([place, roles]) => [place, [...roles]])),
  );
});

test("after an author call, a return and a file call or goto a block may start after, its place holds no boundary role, and its other roles stay", () => {
  // The block starts above the destination the transition installs (#3718); no code stands at `2(i + 1)` to resume a
  // block's save in the `boundary` role, and a call's `completedCall` there needs its result.
  const timer = 'let t = timer async 1 s {\n  say "t", instant\n}\n';
  const rows: Readonly<
    Record<string, readonly [Record<string, string>, readonly string[] | undefined]>
  > = {
    "an author call": [
      main(`function g(v) {\n  say "g", instant\n}\n${timer}g(t.pause())\nexit`),
      ["completedCall"],
    ],
    "a value return": [
      main(`function r {\n  return t.pause()\n}\n${timer}say r(), instant\nexit`),
      undefined,
    ],
    "a file call": [
      { ...main(`${timer}call script("x\${t.pause()}.tease")\nexit`), "xnull.tease": "end" },
      ["completedCall", "exit"],
    ],
    "a file goto": [
      {
        ...main(`${timer}goto script(["x.tease"][[t.pause()].length - 1])\nexit`),
        "x.tease": "exit",
      },
      ["exit"],
    ],
  };
  for (const [name, [files, roles]] of Object.entries(rows)) {
    const plan = compiled(files);
    const waits = planWaits(plan);
    const at = plan.instructions.findIndex(
      (instruction, index) =>
        ["callFunction", "returnValue", "transfer"].includes(instruction.kind) &&
        waits.mayStartBlockWithoutWaitingAt(index),
    );
    assert.ok(at !== -1, name);
    assert.deepEqual(resumePlaces(plan, waits).get(testPlace(2 * (at + 1))), roles, name);
  }
});

test("after an if's test or a loop's head a block may start after, both ways' places hold the boundary role", () => {
  // The block starts at the place the chosen way leads to (#3718): the true way's `2(i + 1)`, the false way's
  // `2 · target`, where another role may stand too (here an `exit`).
  const timer = 'let t = timer async 1 s {\n  say "t", instant\n}\n';
  const rows: Readonly<Record<string, readonly [string, Instruction["kind"]]>> = {
    "an if": [`${timer}if t.pause() == null {\n  say "s", instant\n}\nexit`, "jumpIfFalse"],
    "a while": [
      `${timer}let n = 0\nwhile [t.pause()].length + n < 2 {\n  n += 1\n}\nexit`,
      "loopStart",
    ],
    "a repeat": [`${timer}repeat [t.pause()].length {\n  say "r", instant\n}\nexit`, "loopStart"],
    "a for": [`${timer}for x in [t.pause()] {\n  say "r", instant\n}\nexit`, "loopStart"],
  };
  for (const [name, [source, kind]] of Object.entries(rows)) {
    const plan = compiled(main(source));
    const waits = planWaits(plan);
    const places = resumePlaces(plan, waits);
    const at = plan.instructions.findIndex((instruction) => instruction.kind === kind);
    const head = plan.instructions[at]!;
    assert.ok(head.kind === "jumpIfFalse" || head.kind === "loopStart", name);
    assert.ok(waits.mayStartBlockWithoutWaitingAt(at), name);
    assert.deepEqual(places.get(testPlace(2 * (at + 1))), ["boundary"], name);
    assert.deepEqual(places.get(testPlace(2 * head.target)), ["boundary", "exit"], name);
  }
});

test("an instruction kind the rows do not classify is refused, not given no requirement", () => {
  const plan = compiled(main("wait 1 s\nexit"));
  const waits = planWaits(plan);
  assert.ok(resumePlaces(plan, waits).size > 0);
  const external: unknown = JSON.parse(
    JSON.stringify({
      ...plan,
      instructions: [
        { ...plan.instructions[0]!, kind: "unknownKind" },
        ...plan.instructions.slice(1),
      ],
    }),
  );
  // EVIDENCE: test input: a plan with a kind outside the plan model, as a newer compiler could emit one.
  const changed = external as InstructionPlan;
  assert.throws(() => resumePlaces(changed, waits), /No roles for instruction kind unknownKind/);
});

type Build = Awaited<ReturnType<typeof generatedBuild>>["build"];

/** The first stop of the play of `files` on generated code where `matches` holds, with its plan and build. */
async function stopAt(
  files: Readonly<Record<string, string>>,
  matches: (stop: Stop, plan: InstructionPlan) => boolean,
): Promise<{ readonly plan: InstructionPlan; readonly build: Build; readonly stop: Stop }> {
  const { plan, build } = await generatedBuild(files);
  let found: Stop | undefined;
  playStops(plan, build, (stop) => {
    if (matches(stop, plan)) found = stop;
    return found !== undefined;
  });
  assert.ok(found !== undefined, `no stop matches in ${JSON.stringify(files)}`);
  return { plan, build, stop: found };
}

/** The index of the plan's first instruction `matches` holds for. */
const indexOf = (plan: InstructionPlan, matches: (instruction: Instruction) => boolean): number => {
  const index = plan.instructions.findIndex(matches);
  assert.ok(index >= 0);
  return index;
};
test("a media block has no place before its body, where its own handle is bound", async () => {
  const { plan, stop } = await stopAt(
    main(
      'function scene { let other = playAudio async "other.mp3" { }\nlet music = playAudio async "music.mp3" { at 1 s { wait 5 s } }\nwait 3 s\nwait 3 s }\nscene()\nexit',
    ),
    ({ frames }) => frames.length === 3 && frames[2]!.kind === "block",
  );
  const block = stop.frames[2]!.region;
  assert.ok(block.kind === "function");
  // Whatever stands above, a frame of a block is never before its body: no place of its prologue has a row.
  const places = [...resumePlaces(plan, planWaits(plan)).keys()];
  for (const each of plan.functions.filter((definition) => definition.handler !== null))
    assert.deepEqual(
      places.filter(
        (place) => place >= 2 * each.entryInstruction && place < 2 * each.bodyEntryInstruction,
      ),
      [],
      each.name,
    );
});

test("a halted save's root stands at its exit, or at the call it stood at when a called file exited", async () => {
  const plays: readonly (readonly [Readonly<Record<string, string>>, Instruction["kind"]])[] = [
    [main("wait 1 ms\nexit"), "exit"],
    [{ "main.tease": 'call "side.tease"\nexit', "side.tease": "wait 1 ms\nexit" }, "transfer"],
    [
      {
        "main.tease": 'call "side.tease"\nexit',
        "side.tease": 'call "inner.tease"\nend',
        "inner.tease": "wait 1 ms\nexit",
      },
      "transfer",
    ],
    [
      {
        "main.tease": 'call "side.tease"\nexit',
        "side.tease": 'goto "other.tease"',
        "other.tease": "wait 1 ms\nexit",
      },
      "transfer",
    ],
  ];
  for (const [files, kind] of plays) {
    const name = Object.keys(files).join("+");
    const { plan, stop } = await stopAt(files, ({ session }) => session.view().status === "halted");
    // The main file's root, at its first instruction of `kind`: its exit, or its file call.
    assert.deepEqual(
      stop.frames.map(({ region, place }) => [region, place]),
      [[{ kind: "root", file: 0 }, 2 * indexOf(plan, (instruction) => instruction.kind === kind)]],
      name,
    );
  }
});

test("a frame is entered at its region's start, entries, labels, awaits and completed calls, not at a call or an exit", () => {
  const plan = compiled({
    "main.tease":
      'global g = 1\nfunction f { wait 1 s\n return 1 }\nlabel top\nsay "Go.", instant\nlet r = f()\ncall "side.tease"\nsay "Back.", instant\nexit',
    "side.tease": 'say "Here.", instant\nend',
  });
  const waits = planWaits(plan);
  const entered = enteredPlaces(planLayout(plan, waits), resumeRows(plan, waits));
  const [main, side] = plan.files;
  const definition = plan.functions[0]!;
  const at = (kind: Instruction["kind"], from = 0): number =>
    plan.instructions.findIndex((instruction, index) => index >= from && instruction.kind === kind);
  const call = at("callFunction", main!.startInstruction);
  const fileCall = at("transfer");
  const exit = at("exit", fileCall);
  assert.ok(call >= 0 && fileCall > call && exit > fileCall + 1);
  // The startup's `global` puts the start before the entry, which the label shares.
  assert.ok(main!.startInstruction < main!.entryInstruction);
  assert.equal(main!.labels[0]!.instruction, main!.entryInstruction);
  const sorted = (places: readonly number[]): number[] =>
    [...new Set(places)].sort((l, r) => l - r);
  assert.deepEqual(
    entered({ kind: "root", file: 0 }),
    sorted([
      2 * main!.startInstruction,
      2 * main!.entryInstruction,
      2 * main!.labels[0]!.instruction,
      2 * (call + 1),
      2 * (fileCall + 1),
    ]),
  );
  assert.deepEqual(entered({ kind: "root", file: 1 }), [2 * side!.entryInstruction]);
  assert.deepEqual(entered({ kind: "function", functionId: definition.id }), [
    2 * definition.entryInstruction,
    2 * at("wait", definition.entryInstruction) + 1,
  ]);
});

test("a second label is entered at a place of its own", () => {
  const plan = compiled({
    "main.tease":
      'global g = 1\nlabel top\nsay "Go.", instant\nlabel next\nsay "Next.", instant\nexit',
  });
  const waits = planWaits(plan);
  const entered = enteredPlaces(planLayout(plan, waits), resumeRows(plan, waits));
  const [main] = plan.files;
  // The startup's `global` puts the start before the entry, which the first label shares; the second has a place of its
  // own.
  assert.ok(main!.startInstruction < main!.entryInstruction);
  const [top, next] = main!.labels;
  assert.equal(top!.instruction, main!.entryInstruction);
  assert.ok(next!.instruction > main!.entryInstruction);
  const others = [2 * main!.startInstruction, 2 * main!.entryInstruction];
  assert.deepEqual(entered({ kind: "root", file: 0 }), [...others, 2 * next!.instruction]);
});
