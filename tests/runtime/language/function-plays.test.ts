import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeList } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  loadPlay,
  type PlayOperation,
  type PlayTrace,
  playTrace,
} from "../../helpers/expected-play/trace.js";
import type { PlayOptions } from "../../helpers/runtime/emitted-play.js";
import { eventsOf } from "../entries/hand-written.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Calls on generated code: arguments, loops and paths around a call, played plain and restored from its save at every
// stop, the two plays required equal.

/** No reading times. */
const FRESH = { seed: 0x1234_5678, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

/** Runs, then observes each of `stops` and runs again. */
function through(...stops: number[]): PlayOperation[] {
  return [
    { kind: "run" },
    ...stops.flatMap((nowMs): PlayOperation[] => [
      { kind: "observeTime", nowMs, reports: [] },
      { kind: "run" },
    ]),
  ];
}

/** The play of `source`, required equal when restored from its save at every stop. */
async function played(
  source: string,
  operations: readonly PlayOperation[],
  options: {
    readonly fresh?: FreshRuntimeOptions;
    readonly builtins?: PlayOptions["builtins"];
    /** The warnings `source` compiles with, by code in compiler order. */
    readonly warnings?: readonly string[];
  } = {},
): Promise<PlayTrace> {
  const plan = compileValidPlan(
    source,
    { builtins: Object.keys(options.builtins ?? {}) },
    options.warnings,
  );
  const build = await loadPlay(plan, generateJavaScript(plan));
  const input = {
    build,
    fresh: options.fresh ?? FRESH,
    operations,
    ...(options.builtins === undefined ? {} : { host: () => options.builtins }),
  };
  const plain = playTrace(input);
  const restored = playTrace({ ...input, continued: { restoreAtStops: true } });
  assert.deepEqual(restored.operations, plain.operations, "the restored play is the plain one");
  return plain;
}

function said(trace: PlayTrace): unknown[] {
  return eventsOf(trace).flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

test("in a function's loop, continue skips a round and return ends the loop and the call", async () => {
  const trace = await played(
    [
      "function find(limit) {",
      "  for value in 1..=limit {",
      "    if value == 1 { continue }",
      '    say "loop:${value}"',
      "    if value == 3 { return value }",
      "  }",
      "  return null",
      "}",
      "say find(4)",
      "exit",
    ].join("\n"),
    through(),
  );
  assert.deepEqual(said(trace), ["loop:2", "loop:3", "3"]);
});

test("a call waiting inside nested loops whose outer header called a function resumes the outer loop", async () => {
  const size = "function size(n) {\n  return n\n}";
  const pause = "function pause {\n  wait 1 s\n}";
  // Started again, the outer loop would wait a second time.
  const nested = await played(
    [size, pause, "repeat size(1) {", "  repeat 1 {", "    pause()", "  }", "}", "exit"].join("\n"),
    through(1_000),
  );
  assert.equal(nested.ending, "halted");

  // Loop control around the suspended calls, and a while loop whose condition calls a function on every pass.
  const controlled = await played(
    [
      size,
      "function pauseFor(seconds = 1) {\n  wait seconds s\n  return seconds\n}",
      "function ready(value) {\n  return value < 2\n}",
      "let log = []",
      "let count = 0",
      "repeat size(2) {",
      "  for item in [1, 2, 3] {",
      "    if item == 2 {\n      continue\n    }",
      "    log.add(pauseFor())",
      "    if item == 3 {\n      break\n    }",
      "  }",
      "  while ready(count) {",
      "    count += 1",
      "    log.add(pauseFor())",
      "  }",
      "}",
      'say "${log.length}"',
      "exit",
    ].join("\n"),
    through(1_000, 2_000, 3_000, 4_000, 5_000, 6_000),
  );
  assert.deepEqual(said(controlled), ["6"]);
  assert.equal(controlled.ending, "halted");

  // Nested loops of a called function, interrupted by a repeating timer's block while they wait.
  const interrupted = await played(
    [
      size,
      pause,
      "let ticks = 0",
      "let t = timer(duration: 1500 ms, async: true, repeat: true) {\n  ticks += 1\n  wait 1 s\n}",
      "function rounds(n) {",
      "  repeat size(n) {",
      "    repeat size(1) {",
      "      pause()",
      "    }",
      "  }",
      "  return n",
      "}",
      'say "${rounds(2)}"',
      "t.stop()",
      'say "${ticks}"',
      "exit",
    ].join("\n"),
    through(1_000, 1_500, 2_500, 3_000, 4_000),
  );
  assert.deepEqual(said(interrupted), ["2", "2"]);
  assert.equal(interrupted.ending, "halted");
});

test("calls in one expression run in order", async () => {
  const trace = await played(
    [
      'function first { say "first"\nreturn 1 }',
      'function second { say "second"\nreturn 2 }',
      "say first() + second()",
      "exit",
    ].join("\n"),
    through(),
  );
  assert.deepEqual(said(trace), ["first", "second", "3"]);
});

test("a callee changes its own copies of its arguments, also through a waiting default", async () => {
  const trace = await played(
    [
      "let numbers = [1, 2]",
      "let table = dict{ a: [1] }",
      "let record = { inner: { values: [1] } }",
      "function later { wait 1 ms\nreturn 5 }",
      "function change(items, entries, nested, again, extra = later()) {",
      "  items.add(extra)",
      '  entries["a"].add(extra)',
      '  entries["b"] = [extra]',
      "  nested.inner.values[0] = extra",
      "  again.add(0)",
      '  return "${items.join(",")}|${entries["a"].join(",")}|${entries.contains("b")}|${nested.inner.values.join(",")}|${again.join(",")}"',
      "}",
      "say change(numbers, table, record, numbers)",
      // (drawn, so that the compiler does not know the key)
      'say "${numbers.join(",")}|${table["a"].join(",")}|${table.contains(["b"].random())}|${record.inner.values.join(",")}"',
      "exit",
    ].join("\n"),
    through(1),
  );
  // The callee changed its own copies, of the list passed twice too, and the caller's values stayed as they were.
  assert.deepEqual(said(trace), ["1,2,5|1,5|true|5|1,2,0", "1,2|1|false|1"]);
});

test("an argument evaluated before a later argument's call waits is kept through that wait and the callee's", async () => {
  const fresh = { ...FRESH, seed: 0x2468_ace1 };
  const kept = await played(
    [
      "function later { wait 1 ms\nreturn random() }",
      "function combine(first, second) { wait 2 ms\nreturn first + second }",
      "say combine(random(), later())",
      "exit",
    ].join("\n"),
    through(1, 3),
    { fresh },
  );
  // The same two draws, in the same order, with nothing between them.
  const drawn = await played("let first = random()\nsay first + random()\nexit", through(), {
    fresh,
  });
  assert.equal(kept.ending, "halted");
  assert.equal(said(kept).length, 1);
  assert.deepEqual(said(kept), said(drawn));
});

test("a receiver path that reached a speaker goes on from it after a call replaces its holder", async () => {
  // The path leads to vera when the store's path is prepared; the call then binds anna to `current`, or replaces
  // `box` and clears the dict that led to vera (V30 §5).
  const throughValues = [
    "speaker dora { roles: dict{ boss: vera } }",
    "let box = { who: dora }",
    "function change { box = { who: anna }\ndora.roles.clear()\nwait 1 s\nreturn 5 }",
  ];
  const scenarios: readonly (readonly [readonly string[], readonly number[], string])[] = [
    [
      [
        "let current = vera",
        "function change { wait 1 s\ncurrent = anna\nwait 1 s\nreturn 5 }",
        "current.items.add(change())",
      ],
      [1_000, 2_000],
      "[1,5] [2]",
    ],
    [[...throughValues, "box.who.roles.values[0].items.add(change())"], [1_000], "[1,5] [2]"],
    // The store changes vera's own property.
    [[...throughValues, "box.who.roles.values[0].items = [change()]"], [1_000], "[5] [2]"],
  ];
  const results: unknown[][] = [];
  for (const [statements, stops] of scenarios) {
    const trace = await played(
      [
        "speaker vera { items: [1] }",
        "speaker anna { items: [2] }",
        ...statements,
        'say "${toJson(vera.items)} ${toJson(anna.items)}"',
        "exit",
      ].join("\n"),
      through(...stops),
    );
    results.push(said(trace));
  }
  assert.deepEqual(
    results,
    scenarios.map(([, , expected]) => [expected]),
  );
});

test("a store through a speaker path is used where the path leads after a call replaced or shifted what it goes through", async () => {
  // `alias` is vera: the calls replace `config` and shift `items` under the prepared paths (V30 §5).
  const trace = await played(
    [
      "speaker vera {",
      "  config: { value: 0 }",
      "  items: [{ value: 0 }, { value: 1 }]",
      "}",
      "let alias = vera",
      "function replaceConfig { alias.config = { value: 2 }\nreturn 7 }",
      "function shiftItems { alias.items.removeFirst()\nreturn 9 }",
      "vera.config.value = replaceConfig()",
      "vera.items[0].value = shiftItems()",
      'say "${vera.config.value}:${vera.items[0].value}"',
      "exit",
    ].join("\n"),
    through(),
  );
  assert.deepEqual(said(trace), ["7:9"]);
});

test("a prepared list position is used after the call shifted the list: after remove and after removeAt", async () => {
  // Each store uses the prepared index in the list after the removal (V30 §5).
  const trace = await played(
    [
      "let direct = [{ value: 0 }, { value: 1 }, { value: 2 }]",
      "function removeMiddle { direct.remove({ value: 1 })\nreturn 8 }",
      "let positions = [{ value: 0 }, { value: 1 }, { value: 2 }]",
      "function removePosition { positions.removeAt(0)\nreturn 6 }",
      "direct[1].value = removeMiddle()",
      "positions[1].value = removePosition()",
      'say "${direct[1].value}:${positions[1].value}"',
      "exit",
    ].join("\n"),
    through(),
  );
  assert.deepEqual(said(trace), ["8:6"]);
});

test("a timer state read through a list item is the timer the path leads to after the call", async () => {
  // The receiver `rows[0].state` names the running timer; `f` moves or assigns the paused one to that position, so the
  // state read after `f` returns is the paused timer's (V30 §5).
  for (const change of ["rows.removeFirst()", "rows[0] = paused"]) {
    const trace = await played(
      [
        "let running = timer async 10 s",
        "let paused = timer async 10 s",
        "paused.pause()",
        "let rows = [running, paused]",
        `function f {\n    ${change}\n    return "running"\n}`,
        "say rows[0].state.contains(f())",
        "exit",
      ].join("\n"),
      through(),
      { warnings: [] },
    );
    assert.deepEqual(said(trace), ["false"], change);
  }
});

test("a host function's cyclic result fails at the call's span", async () => {
  const source = "say cyclic()\nexit";
  const cyclic: SerializableRuntimeList = { kind: "list", items: [] };
  cyclic.items.push(cyclic);
  const trace = await played(source, through(), { builtins: { cyclic: () => cyclic } });
  assert.equal(trace.ending, "failed");
  const failures = eventsOf(trace).filter((event) => event.kind === "runtimeFailure");
  assert.equal(failures.length, 1);
  // EVIDENCE: invariant: a projected `runtimeFailure` event holds its failure's code and span.
  const { code, span } = failures[0] as {
    code: string;
    span: { start: { offset: number }; end: { offset: number } };
  };
  assert.equal(code, "TSR013");
  assert.deepEqual(
    [span.start.offset, span.end.offset],
    [source.indexOf("cyclic()"), source.indexOf("cyclic()") + "cyclic()".length],
  );
});
