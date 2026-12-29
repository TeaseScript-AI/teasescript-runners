// What a record run writes of the bridge tests' plays (`tests/helpers/bridge/frozen-record.ts`), read back as they were
// played; the plays themselves are `player-bridge-generated.test.ts`'s and its Variables test's.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  recordFile,
  recordingCases,
  recordOf,
  variableRows,
  writeVariables,
} from "../helpers/bridge/frozen-record.js";

const HOW = "how";
const step = (label: string, value: unknown) => ({ label, value });

function folderOf(t: test.TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), "frozen-record-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test("a record run writes each case as it is read back, its opening and shared steps once, and leaves a file that holds the same byte-identical", (t) => {
  const folder = folderOf(t);
  const off = "timer-block-bridge/in-process/calls-off";
  const on = "timer-block-bridge/in-process/calls-on";
  const onWorker = "timer-block-bridge/worker/calls-on";
  const value = {
    map: new Map([[{ a: 1 }, new Set([-0, NaN, -Infinity])]]),
    gone: undefined,
    $: "own",
    list: [null, "x"],
  };
  const plays = new Map([
    ["b/plain", [step("first", 1), step("second", value), step("third", 3)]],
    ["b/kept-1", [step("first", 1), step("second", value), step("fourth", 4)]],
    [off, [step("live start 1", value), step("other", 1)]],
    [on, [step("live start 1", structuredClone(value)), step("other", 1)]],
    [onWorker, [step("live start 1", structuredClone(value)), step("other", 1)]],
  ]);
  const recorded = (
    commit: string,
    moved: ReadonlyMap<string, ReturnType<typeof step>[]> = plays,
  ) => {
    const run = recordingCases(folder, () => [...plays.keys()], ["events"], HOW, commit);
    for (const [key, steps] of moved) run.play(key, steps);
    return run;
  };
  recorded("c1").write();
  for (const [key, steps] of plays)
    assert.deepStrictEqual(recordOf(folder, key, ["events"]), steps, key);
  const text = (key: string) => readFileSync(recordFile(folder, key), "utf8");
  assert.equal(existsSync(recordFile(folder, onWorker)), false, "a shared case has no file");
  assert.doesNotMatch(text("b/kept-1"), /"second"/u);
  assert.match(text(on), new RegExp(`"from": "${off}"`, "u"));
  assert.equal(text(on).match(/"from"/gu)?.length, 1);

  // (one case moved: its file alone is written, its first origin kept and its fields in the order they stood)
  const file = recordFile(folder, "b/plain");
  const { recorded: _run, format, case: name, ...rest } = JSON.parse(text("b/plain"));
  const origin = { format, case: name, provenance: { engine: "e" }, ...rest };
  writeFileSync(file, `${JSON.stringify(origin, null, 1)}\n`);
  const before = new Map(
    [...plays.keys()].filter((key) => key !== onWorker).map((key) => [key, text(key)]),
  );
  const { $: own, ...others } = value;
  const turned = { new: 1, $: own, ...others };
  recorded("c2").write();
  for (const [key, held] of before) assert.equal(text(key), held, key);
  recorded(
    "c3",
    new Map([
      ...plays,
      ["b/plain", [step("first", 1), step("second", turned), step("third", 3)]],
      ["b/kept-1", [step("first", 1), step("second", turned), step("fourth", 4)]],
    ]),
  ).write();
  for (const [key, held] of before) if (key !== "b/plain") assert.equal(text(key), held, key);
  const again = JSON.parse(text("b/plain"));
  assert.deepEqual(
    [again.provenance, again.recorded],
    [{ engine: "e" }, { how: HOW, commit: "c3" }],
  );
  assert.deepEqual(Object.keys(again.steps[1].value.value), ["map", "gone", "$", "list", "new"]);
});

test("a record run writes no file while a case is not played, or played otherwise than the one whose file, opening or steps it shares", (t) => {
  const folder = folderOf(t);
  const shared = ["ask-play/in-process", "ask-play/worker"];
  const missing = (plays: Readonly<Record<string, ReturnType<typeof step>[]>>, cases: string[]) => {
    const run = recordingCases(folder, () => cases, [], HOW, "c1");
    for (const [key, steps] of Object.entries(plays)) run.play(key, steps);
    return run.missing();
  };
  const [one, two] = [[step("a", 1)], [step("a", 2)]];
  assert.equal(missing({ [shared[0]!]: one }, shared), "1 case(s) not played, as ask-play/worker");
  assert.match(
    missing({ [shared[0]!]: one, [shared[1]!]: two }, shared) ?? "",
    /^ask-play\/worker played otherwise than ask-play\/in-process/u,
  );
  assert.equal(missing({ [shared[0]!]: one, [shared[1]!]: one }, shared), null);
  assert.match(
    missing({ "b/plain": one, "b/kept-0": [...two, step("b", 1)] }, ["b/plain", "b/kept-0"]) ?? "",
    /^b\/kept-0 opens otherwise than b\/plain/u,
  );
  assert.throws(() => recordingCases(folder, () => [], [], HOW, null), /handed no commit/u);
});

test("the Variables answers are written with an answer that repeats the one before it named so, and read back", (t) => {
  const file = join(folderOf(t), "variables.json");
  const answer = [{ key: "globals", label: "Globals", total: 0, variables: [] }];
  const rows = [
    { label: "start", answer },
    { label: "same", answer: structuredClone(answer) },
    { label: "none", answer: null },
    { label: "empty", answer: [] },
    { label: "empty again", answer: [] },
  ];
  writeVariables(file, new Map([["a", rows]]), ["a"], HOW, "c1");
  const text = readFileSync(file, "utf8");
  assert.equal(text.match(/"sameAnswer"/gu)?.length, 1);
  assert.deepEqual(variableRows(text), { a: rows });
  writeVariables(file, new Map([["a", rows]]), ["a"], HOW, "c2");
  assert.equal(readFileSync(file, "utf8"), text);
});
