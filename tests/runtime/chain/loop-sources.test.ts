import assert from "node:assert/strict";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { loadBuild, regionFacts } from "../../../src/runtime/chain/build.js";
import { copyFrame, frameRoots } from "../../../src/runtime/chain/chain.js";
import { readGeneratedSave } from "../../../src/runtime/chain/save.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { LoopSource } from "../../../src/runtime/entries/loops.js";
import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";
import { MAX_COLLECTION_LENGTH } from "../../../src/runtime/values/collection-size.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { expectedTest, play, playFixture } from "../../helpers/expected-play/expected-play.js";
import { rewrittenSave } from "../../helpers/runtime/rewritten-save.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";

// A `for` loop's source restored from a save, or copied by a fork, holds only the items from its position on (#3028,
// #3240): the work does not grow with the rounds already passed, and a loop continued from a restore or a fork goes
// through the same items in the same order as the plain play, its row in `expected/loop-sources.json`.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

test("a restored loop and a fork of a running one go through the same items as the plain play for each kind of source", async () => {
  // `loop-kinds` goes through a list, a set, a dict's keys and a range, `loop-pairs` a dict's keys and values.
  for (const name of ["loop-kinds", "loop-pairs"]) {
    const played = await playFixture(name, {
      fresh: FRESH,
      record: { answers: 100 },
      continued: true,
    });
    assert.equal(played.ending, "halted", name);
  }
});

test("a fork of a running loop copies only the items from its position on, based there as a restore is", async () => {
  // `forSource`'s source, based at 0, with the loop's position after its first round, and the index of a list still
  // ahead in it.
  const rows: readonly (readonly [string, number, NativeValue[], NativeValue[], number])[] = [
    ["walk", 2, [["a"], ["b"]], [["b"]], 1],
    ["pairs", 3, ["a", ["x"], "b", ["y"]], ["b", ["y"]], 3],
  ];
  for (const [name, sourceSlot, items, tail, ahead] of rows) {
    const fixture = await waitingFixture(name);
    const build = loadBuild(fixture.plan, fixture.table, fixture.program);
    const running = createFreshGeneratedSession(build, FRESH);
    running.run();
    const callee = readGeneratedSave(build, running.exportSave()).chain[1]!;
    const facts = regionFacts(build, callee);
    const live = { ...callee, slots: [...callee.slots] };
    live.slots[sourceSlot] = { items, start: 0, length: 2, base: 0 };
    live.slots[sourceSlot + 1] = 1;
    const forked = copyFrame(live, facts, new Map(), new Map());
    // EVIDENCE: invariant: a fork's copy of the same slot is a `for` loop's source.
    const copy = forked.slots[sourceSlot] as LoopSource;
    assert.deepEqual([copy.items, copy.base], [tail, 1], name);
    assert.deepEqual([...frameRoots(forked, facts)], [...frameRoots(live, facts)], name);
    // The list ahead is the fork's own: a write through either frame leaves the other's as it was.
    const [original, copied] = [items[ahead], copy.items![ahead - (items.length - tail.length)]];
    assert.ok(Array.isArray(original) && Array.isArray(copied), name);
    original.push("original");
    copied.push("fork");
    assert.deepEqual(
      [original.at(-1), copied.at(-1), original.length, copied.length],
      ["original", "fork", 2, 2],
      name,
    );
  }
});

test("restoring a loop builds only the items from its position on, however many rounds it has passed, also past the longest collection a script can grow, and it plays on to its end", async () => {
  // The tail is one round: the item, or the key and its value, the next round binds.
  for (const [name, sourceSlot, tail] of [
    ["walk", 2, ["last"]],
    ["pairs", 3, ["last-key", "last-value"]],
  ] as const) {
    const fixture = await waitingFixture(name);
    const build = loadBuild(fixture.plan, fixture.table, fixture.program);
    const running = createFreshGeneratedSession(build, FRESH);
    running.run();
    const save = running.exportSave();
    // A host's collection one longer than a script can grow one (#3240): at its last round, and past it, an empty tail.
    const long = MAX_COLLECTION_LENGTH + 1;
    const rows = [
      { position: long - 1, length: long, items: tail },
      { position: long, length: long, items: [] },
    ];
    for (const row of rows) {
      const text = edited(save, sourceSlot, row);
      const at = `${name} at ${row.position}`;
      const callee = readGeneratedSave(build, text).chain[1]!;
      const facts = regionFacts(build, callee);
      // EVIDENCE: invariant: the region's slot list makes this slot a `for` loop's source.
      const source = callee.slots[sourceSlot] as LoopSource;
      assert.equal(source.items?.length, row.items.length, at);
      assert.equal(Object.keys(source.items!).length, row.items.length, at);
      assert.equal(source.base, row.position, at);
      assert.deepEqual(
        [...frameRoots(callee, facts)],
        [...callee.slots.slice(0, sourceSlot), ...row.items, row.position],
        at,
      );
      // EVIDENCE: invariant: a fork's copy of the same slot is a `for` loop's source.
      const copied = copyFrame(callee, facts, new Map(), new Map()).slots[sourceSlot] as LoopSource;
      assert.deepEqual([copied.items, copied.base], [source.items, source.base], at);

      // Restored, written again and forked: each writes the same save.
      const restored = restoreGeneratedSession(build, text);
      assert.equal(restored.exportSave(), text, at);
      const fork = restored.fork();
      assert.equal(fork.exportSave(), text, at);
      const step = () => {
        const action = fork.view().foregroundAction;
        assert.ok(action !== null && action.kind === "delay", at);
        fork.observeTime(action.deadlineMs);
        fork.run();
      };
      step();
      const chain = fork.inspectState().chain;
      if (row.items.length === 0) assert.equal(chain.length, 1, `${at}: the loop has ended`);
      else assert.deepEqual(chain[1]!.slots.slice(1, sourceSlot), tail, at);
      // On to the end: the last round's wait if any, the caller's, and its `exit`.
      for (let stop = 0; stop < 2 && fork.view().status !== "halted"; stop += 1) step();
      assert.equal(fork.view().status, "halted", at);
    }
  }
});

/**
 * `save` with its callee's loop source and position at `row`, the tail its items, written again: a loop that far into a
 * host's collection is a state no test can play to (`runtime.collection-length`).
 */
function edited(
  save: string,
  sourceSlot: number,
  row: { readonly position: number; readonly length: number; readonly items: readonly string[] },
): string {
  return rewrittenSave(save, (state) => {
    assert.ok(Array.isArray(state.chain));
    const callee: unknown = state.chain[1];
    assert.ok(isData(callee) && Array.isArray(callee.slots));
    callee.slots[sourceSlot] = { loopSource: { items: row.items, start: 0, length: row.length } };
    callee.slots[sourceSlot + 1] = row.position;
  });
}

/** Whether `value`, a save's plain data, is an object or a list. */
function isData(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

test("a message only an item a `for` loop has passed holds, which generated code drops and today's engine kept, plays as ADR 0027's decision 7 accepts, for a list's items and a dict's entries", async () => {
  // At the second round's wait the first message is in no binding: `messages` is empty, `m` the second.
  for (const [made, loop, emptied] of [
    ["[first, second]", "for m in messages", "[]"],
    ["dict { a: first, b: second }", "for k, m in messages", "dict {}"],
  ] as const) {
    const source = `function make(text) {\n  let first = say text, instant\n  let second = say "two", instant\n  return ${made}\n}\nlet messages = make("one")\n${loop} {\n  messages = ${emptied}\n  wait 1 s\n  say m, instant\n}\nexit`;
    const plan = compileValidPlan(source);
    const { module, table } = generateJavaScript(plan);
    const played = await play({ plan, source, program: { module, table }, fresh: FRESH });
    assert.equal(played.ending, "halted", source);
  }
});
