import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { NO_MARKS, type HistoryMarks } from "../../player/debug/debug-history-marks.js";
import { BridgeRequestError } from "../../player/engine-bridge/client.js";
import { inProcessBridge, introduceNow } from "../helpers/bridge/in-process.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { createGeneratedPlayerSession } from "../../player/runtime/runtime-adapter.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { preparedPlan } from "../helpers/prepared-plan.js";

/*
 * Rewind in the host: a session's marks are the host's (`HeldSession.marks`), given at its construction on every route
 * that makes one and carried by every publication. An applied storage edit changes them in its own host step; a kept
 * session's Continue brings its kept marks; malformed marks are refused on each route.
 */

const START = { wallClockMs: 0, scriptStorage: [], persistentScriptStorage: true };
const SCRIPT = 'let a = askChoice "A1", "A2"\nlet b = askChoice "B1", "B2"\nexit';
const KEPT: HistoryMarks = Object.freeze({
  editedWhileDebugging: Object.freeze({ firstEditSceneTimeMs: 1_000, editCount: 3 }),
  rewoundWhileDebugging: Object.freeze({ restoredSceneTimeMs: 500, rewindCount: 2 }),
});
const MALFORMED: readonly (readonly [string, unknown])[] = [
  ["not an object", 7],
  ["a missing field", { editedWhileDebugging: null }],
  ["an extra field", { ...NO_MARKS, more: 1 }],
  [
    "a negative count",
    {
      editedWhileDebugging: { firstEditSceneTimeMs: 0, editCount: -1 },
      rewoundWhileDebugging: null,
    },
  ],
];

/** The token of `SCRIPT`'s generated build, prepared in the host of `bridge`. */
const prepared = (bridge: PlayerBridge): Promise<string> =>
  preparedPlan(Promise.resolve(bridge), compilePlayerProject(SCRIPT).plan!);

test("a Start's session has no marks, and its publications carry the host's", async () => {
  const bridge = await inProcessBridge(undefined, servedBuild);
  const session = await bridge.start(await prepared(bridge), START, false);
  assert.deepEqual(session.marks, NO_MARKS);
});

test("an applied storage edit publishes its mark in its own host step: the edit's publication carries it", async () => {
  const bridge = await inProcessBridge(undefined, servedBuild);
  const session = await bridge.start(await prepared(bridge), START, false);
  await bridge.request(session, "observeTime", { atMs: 1_500, media: [] });
  const outcome = await bridge.request(session, "applyStorageEdit", {
    key: "k",
    value: 1,
    expected: null,
  });
  assert.equal(outcome.kind, "applied");
  const edited = bridge.latest(session)!;
  assert.deepEqual(edited.marks.editedWhileDebugging, {
    firstEditSceneTimeMs: 1_500,
    editCount: 1,
  });
  await bridge.request(session, "observeTime", { atMs: 2_000, media: [] });
  await bridge.request(session, "applyStorageEdit", { key: "k", value: 2, expected: 1 });
  assert.deepEqual(bridge.latest(session)!.marks.editedWhileDebugging, {
    firstEditSceneTimeMs: 1_500,
    editCount: 2,
  });
});

test("a stop after the host applied a storage edit still publishes that edit with its mark", async () => {
  const bridge = await inProcessBridge(undefined, servedBuild);
  const session = await bridge.start(await prepared(bridge), START, false);
  await bridge.request(session, "observeTime", { atMs: 1_500, media: [] });
  const edit = bridge.request(session, "applyStorageEdit", { key: "k", value: 1, expected: null });
  await bridge.halt(session);
  assert.equal((await edit).kind, "applied");
  assert.ok(bridge.frozen(session));
  assert.deepEqual(bridge.latest(session)!.marks.editedWhileDebugging, {
    firstEditSceneTimeMs: 1_500,
    editCount: 1,
  });
});

test("every storage edit a held session takes passes the edit's mark: one adapter call, in the op that marks it", () => {
  // The calls that apply an external storage edit, by file: the adapter's (only `applyStorageEdit` makes it, and marks
  // the session when it applied), the runner's below the adapter, which passes it to its session, and a recording's
  // replay, which plays a recorded edit on a runner no session holds.
  const root = new URL("../../../player/", import.meta.url);
  const CALL = /(?:[\w#]+\.)*\b(?:applyPlayerRuntimeStorageEdit|applyExternalStorageEdit)\(/u;
  // A call as its receiver and arguments write it, up to its closing parenthesis or the line's end: no wrapper text.
  const callIn = (line: string) => {
    const start = line.search(CALL);
    let depth = 0;
    for (let at = line.indexOf("(", start); at < line.length; at += 1) {
      depth += line[at] === "(" ? 1 : line[at] === ")" ? -1 : 0;
      if (depth === 0) return line.slice(start, at + 1);
    }
    return line.slice(start).trim();
  };
  const calls: string[] = [];
  const walk = (folder: URL, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(new URL(`${entry.name}/`, folder), `${prefix}${entry.name}/`);
      else if (/\.(ts|vue)$/u.test(entry.name))
        for (const line of readFileSync(new URL(entry.name, folder), "utf8").split("\n"))
          if (CALL.test(line) && !/function /u.test(line))
            calls.push(`${prefix}${entry.name}: ${callIn(line)}`);
    }
  };
  walk(root, "player/");
  assert.deepEqual(calls.sort(), [
    "player/debug/generated-replay.ts: runner.applyExternalStorageEdit(first)",
    "player/engine-bridge/ops/input.ts: applyPlayerRuntimeStorageEdit(current, { key, value })",
    "player/runtime/generated-runner.ts: applyExternalStorageEdit(edit: unknown)",
    "player/runtime/generated-runner.ts: this.#session.applyExternalStorageEdit(change, given(trace))",
    "player/runtime/runtime-adapter.ts: runtime.applyExternalStorageEdit(edit)",
  ]);
  const input = readFileSync(new URL("engine-bridge/ops/input.ts", root), "utf8");
  assert.match(input, /if \(result\.outcome\.kind === "applied"\) held\.marksEdited\(\);/u);
});

test("the main side writes no marks: the composable's views of them are computed from the shown session", () => {
  const folder = new URL("../../../player/vue/src/", import.meta.url);
  const writers: string[] = [];
  const files = readdirSync(folder, { recursive: true })
    .map(String)
    .filter((name) => /\.(ts|vue)$/u.test(name));
  // A move that takes the composable out of the scan fails here instead of reading nothing.
  assert.ok(
    files.includes("session/usePlayerSession.ts"),
    "the scan reads session/usePlayerSession.ts",
  );
  for (const file of files)
    for (const [index, line] of readFileSync(new URL(file, folder), "utf8").split("\n").entries())
      if (/\b(debugEdits|rewound)\.value\s*(=[^=]|\?\?=|\|\|=|&&=)/u.test(line))
        writers.push(`${file}:${index + 1}: ${line.trim()}`);
  assert.deepEqual(writers, []);
});

test("a kept session's Continue brings its kept marks; malformed kept marks are refused", async () => {
  const bridge = await inProcessBridge(undefined, servedBuild);
  const plan = await prepared(bridge);
  const session = await bridge.start(plan, START, false);
  const keep = await bridge.read(session, "captureKeep", { plan });
  if (keep.kind !== "captured") assert.fail(`The capture gave ${keep.kind}.`);
  const events = bridge.latest(session)!.events.slice(0, keep.eventsThrough);
  const restored = await bridge.restoreKept(plan, keep.planJson!, keep.snapshotJson, events, KEPT);
  assert.ok(typeof restored === "object");
  assert.deepEqual(restored.marks, KEPT);
  for (const [name, value] of MALFORMED) {
    // EVIDENCE: fixture: a malformed value where the host expects marks, which is what this case checks.
    const marks = value as HistoryMarks;
    const refused: unknown = await bridge
      .restoreKept(plan, keep.planJson!, keep.snapshotJson, events, marks)
      .catch((error: unknown) => error);
    assert.ok(refused instanceof BridgeRequestError, name);
    assert.equal(refused.kind, "bridge", name);
  }
});

test("a restore registered through the facade takes the marks it is given; malformed ones throw", async () => {
  const bridge = await inProcessBridge(undefined, servedBuild);
  const plan = await prepared(bridge);
  const restore = (marks: HistoryMarks) =>
    introduceNow(bridge, (host) => createGeneratedPlayerSession(host.build(plan).fresh({})), marks);
  const restored = restore(KEPT);
  assert.deepEqual(restored.marks, KEPT);
  for (const [name, value] of MALFORMED) {
    // EVIDENCE: fixture: as above.
    const marks = value as HistoryMarks;
    assert.throws(() => restore(marks), /marks|editedWhileDebugging|must/u, name);
  }
});
