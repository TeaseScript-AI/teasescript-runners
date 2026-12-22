import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { planWaits } from "../../../src/plan/waits.js";
import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A save of generated code where a block that a default's bind, an `if`'s or `while`'s test or a `repeat`'s or `for`'s
// head made due stands above the frame (#3718): read back by the reader and played on, it gives what the uninterrupted
// play gives, in both forms.

/**
 * A block really queued inside the target instruction: the script waits 10 ms; at 5 ms a block replaces `t` by a 5 ms
 * timer, due at 10 ms, where the older wait wins the tie, and the target's `t.pause()` ends its round there. `t`'s
 * block says `dispatch` and waits 1 ms, so the frame below it is saved at its place.
 */
const NEAR =
  'let t = timer async 1 s\ntimer async 5 ms {\n  t.stop()\n  t = timer(duration: 5 ms, async: true, persist: true) {\n    say "dispatch", instant\n    wait 1 ms\n  }\n}\nwait 10 ms\n';
const END = '\nsay "after", instant\nwait 50 ms\nexit';

/**
 * A play: its files, the kind of the instruction whose block starts at the place, and that place: `bind`, `2(i + 1)`
 * after the bind; `true`, `2(i + 1)` after the test or in the round taken; `false`, `2 · target`.
 */
interface Row {
  readonly files: Readonly<Record<string, string>>;
  readonly kind: "bindDefaultParameter" | "jumpIfFalse" | "loopStart";
  readonly way: "bind" | "true" | "false";
  /** A say the place leads to, which a later jump to the same address also reaches: the first save comes before it. */
  readonly before?: string;
}

const main = (source: string, kind: Row["kind"], way: Row["way"]): Row => ({
  files: { "main.tease": source },
  kind,
  way,
});

// One row per place, and the false way's place where another role shares its address: a `call`, an `exit`, a
// `fileCall`, a label, an enclosing loop's `continue`.
const ROWS: Readonly<Record<string, Row>> = {
  "a default's bind": main(
    `function f(x = [t.pause()].length, y = 2) {\n  say "f \${x} \${y}", instant\n}\n${NEAR}f()${END}`,
    "bindDefaultParameter",
    "bind",
  ),
  "an if's true way": main(
    `${NEAR}if t.pause() == null {\n  say "yes", instant\n}${END}`,
    "jumpIfFalse",
    "true",
  ),
  "an if's false way": main(
    `${NEAR}if t.pause() != null {\n  say "yes", instant\n} else {\n  say "no", instant\n}${END}`,
    "jumpIfFalse",
    "false",
  ),
  "a while's true way, its round shared by a block": main(
    `${NEAR}let n = 0\nwhile [t.pause()].length + n < 3 {\n  let r = n\n  n += 1\n  timer async 1 ms {\n    say "shared \${r}", instant\n  }\n  wait 2 ms\n}${END}`,
    "loopStart",
    "true",
  ),
  "a while's false way": main(
    `${NEAR}let n = 5\nwhile [t.pause()].length + n < 2 {\n  n += 1\n}${END}`,
    "loopStart",
    "false",
  ),
  "an if's false way at the next link's call": main(
    `function w: boolean {\n  wait 2 ms\n  return true\n}\n${NEAR}if t.pause() != null {\n  say "first", instant\n} else if w() {\n  say "waited", instant\n}${END}`,
    "jumpIfFalse",
    "false",
  ),
  "an if's false way at an exit": main(
    `${NEAR}if t.pause() != null {\n  say "yes", instant\n}\nexit`,
    "jumpIfFalse",
    "false",
  ),
  "a while's false way at a file call": {
    files: {
      "main.tease": `${NEAR}let n = 5\nwhile [t.pause()].length + n < 2 {\n  n += 1\n}\ncall script("other.tease")${END}`,
      "other.tease": 'say "other", instant\nwait 2 ms\nend',
    },
    kind: "loopStart",
    way: "false",
  },
  "an if's false way at a label": {
    ...main(
      `${NEAR}let n = 0\nif t.pause() != null {\n  say "yes", instant\n}\nlabel again\nn += 1\nsay "at \${n}", instant\nif n < 2 {\n  goto again\n}${END}`,
      "jumpIfFalse",
      "false",
    ),
    before: "at 1",
  },
  // A loop's head: its state set in the round taken, unset past the loop.
  "a repeat's round taken, its round shared by a block": main(
    `${NEAR}let n = 0\nrepeat [t.pause()].length + 1 {\n  let r = n\n  n += 1\n  timer async 1 ms {\n    say "shared \${r}", instant\n  }\n  wait 2 ms\n}${END}`,
    "loopStart",
    "true",
  ),
  "a for's round taken, its list changed by the block": main(
    `let items = [1, 2]\n${NEAR.replace("    wait 1 ms", "    items.add(9)\n    wait 1 ms")}for x in [items][[t.pause()].length - 1] {\n  say "x \${x} of \${items.length}", instant\n}${END}`,
    "loopStart",
    "true",
  ),
  "a for's round taken over a dict's keys and values": main(
    `${NEAR}for k, v in dict{ a: [t.pause()].length, b: 2 } {\n  say "\${k} \${v}", instant\n}${END}`,
    "loopStart",
    "true",
  ),
  "a repeat entered again, its block of the round before": main(
    `let t = timer async 1 s\nlet n = 0\nrepeat 2 {\n  n += 1\n  let r = n\n  repeat [t.pause()].length {\n    let q = r\n    timer async 1 ms {\n      say "q \${q}", instant\n    }\n    wait 2 ms\n  }\n  if n == 1 {\n    timer async 5 ms {\n      t.stop()\n      t = timer(duration: 5 ms, async: true, persist: true) {\n        say "dispatch \${r}", instant\n        wait 1 ms\n      }\n    }\n    wait 10 ms\n  }\n}${END}`,
    "loopStart",
    "true",
  ),
  "a repeat's count 0, then a call": main(
    `function w {\n  wait 2 ms\n  say "w", instant\n}\n${NEAR}repeat [t.pause()].length - 1 {\n  say "round", instant\n}\nw()${END}`,
    "loopStart",
    "false",
  ),
  "a for's list empty, then exit": main(
    `${NEAR}for x in [[], [t.pause()]][0] {\n  say "round", instant\n}\nexit`,
    "loopStart",
    "false",
  ),
  "a repeat's count 0, then a file call": {
    files: {
      "main.tease": `${NEAR}repeat [t.pause()].length - 1 {\n  say "round", instant\n}\ncall script("other.tease")${END}`,
      "other.tease": 'say "other", instant\nwait 2 ms\nend',
    },
    kind: "loopStart",
    way: "false",
  },
  "a for's list empty, at a label": {
    ...main(
      `${NEAR}let n = 0\nfor x in [[], [t.pause()]][0] {\n  say "round", instant\n}\nlabel again\nn += 1\nsay "at \${n}", instant\nif n < 2 {\n  goto again\n}${END}`,
      "loopStart",
      "false",
    ),
    before: "at 1",
  },
  "a repeat's count 0, last in a repeat's round": main(
    `${NEAR}let n = 0\nrepeat 2 {\n  n += 1\n  say "outer \${n}", instant\n  repeat [t.pause()].length - 1 {\n    say "wrong", instant\n  }\n}${END}`,
    "loopStart",
    "false",
  ),
};

/** The host's steps: the start, then the clock at each millisecond up to 80 ms, each followed by a run. */
const STEPS: readonly number[] = Array.from({ length: 80 }, (_, at) => at + 1);

/** The place of `row`, read from the plan's own fields, at its one instruction of its kind that may make a block due. */
function placeOf(plan: InstructionPlan, row: Row): number {
  const waits = planWaits(plan);
  const at = plan.instructions.findIndex(
    (instruction, index) =>
      instruction.kind === row.kind && waits.mayStartBlockWithoutWaitingAt(index),
  );
  const instruction = plan.instructions[at]!;
  if (row.way === "false") {
    assert.ok(instruction.kind === "jumpIfFalse" || instruction.kind === "loopStart");
    return 2 * instruction.target;
  }
  return 2 * (at + 1);
}

/**
 * The events of `session` from step `from` on, as text, and its ending; `saved` is given, after each step where a frame
 * stands at `place` with a block right above it, the step, the number of events so far and the save.
 */
function play(
  session: GeneratedRuntimeSession,
  from: number,
  place: number,
  saved?: (step: number, count: number, text: string) => void,
): string[] {
  const events: string[] = [];
  const step = (at: number, done: { readonly events: readonly unknown[] }): void => {
    events.push(...done.events.map((event) => JSON.stringify(event)));
    if (saved === undefined || session.view().status === "ready") return;
    const text = session.exportSave();
    // EVIDENCE: `writeGeneratedSave` lists a save's `state.chain` from the bottom frame, each with its kind and place.
    const { state } = JSON.parse(text) as { state: { chain: { kind: string; place: number }[] } };
    // The frame at the place with the block right above it, not a caller or a halted root at a shared address.
    if (
      state.chain.some(
        (frame, below) => frame.place === place && state.chain[below + 1]?.kind === "block",
      )
    )
      saved(at, events.length, text);
  };
  if (from === 0) step(0, session.run());
  STEPS.forEach((nowMs, at) => {
    if (at + 1 <= from) return;
    session.observeTime(nowMs);
    step(at + 1, session.run());
  });
  events.push(session.view().status);
  return events;
}

test("a save where a default's bind, an if's or while's test or a repeat's or for's head left a block due, read back, plays on as the uninterrupted play, in both forms", async () => {
  for (const [name, row] of Object.entries(ROWS)) {
    const { plan } = compileProject(
      Object.entries(row.files).map(([path, source]) => ({ path, source })),
    );
    assert.ok(plan !== null, name);
    const place = placeOf(plan, row);
    for (const form of [{}, { form: "debug" }] as const) {
      const { module, table } = generateJavaScript(plan, form);
      const imported: unknown = await import(
        `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
      );
      assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
      // EVIDENCE: `PROGRAM_HEAD` and `DEBUG_PROGRAM_HEAD` write `program(rt)` and `program(rt, d)` as the default export.
      const build = loadBuild(plan, table, imported.default as ProgramFunction<GeneratedLibrary>);
      const label = `${name} ${form.form ?? "release"}`;
      const saves: [number, number, string][] = [];
      const whole = play(createFreshGeneratedSession(build, { seed: 7 }), 0, place, (...save) =>
        saves.push(save),
      );
      assert.ok(saves.length > 0, `${label}: no stop at ${String(place)}`);
      if (row.before !== undefined) {
        const said = (event: string): boolean =>
          event.includes(`"text":${JSON.stringify(row.before)}`);
        const first = saves[0]![1];
        assert.ok(!whole.slice(0, first).some(said) && whole.slice(first).some(said), label);
      }
      for (const [at, count, text] of saves) {
        const restored = restoreGeneratedSession(build, text);
        assert.equal(restored.exportSave(), text, label);
        assert.deepEqual(
          play(restored, at, place),
          whole.slice(count),
          `${label}, from step ${String(at)}`,
        );
      }
    }
  }
});
