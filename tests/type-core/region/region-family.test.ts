// The generated family of functions and root statements answered per call (#2768, `region-family.ts`): each row in
// every held mode gives the route's answer the claim states, and a plan runs as V30 says, or as its frozen play where
// V30 states no run.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  check,
  type FrozenPlay,
  frozenPlays,
  readPlays,
  visited,
  writeFrozen,
} from "../../helpers/type-core/per-call-route.js";
import { RECORD_FROZEN } from "../../helpers/frozen-files.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { CLOSURES, regionRows } from "../../helpers/type-core/region-family.js";
import { valueDependent } from "../../helpers/type-core/region-requests.js";

const ROWS = regionRows();
const PLAYS = "tests/type-core/expected/per-call-region.json";
const ENTRIES = ROWS.map(({ row, answer }) => [row, answer] as const);
const FROZEN = frozenPlays(PLAYS, ENTRIES);
/**
 * The groups every row of which a run visits: a few rows each, and the input forms, whose stated inputs no sampled row
 * may skip; the entries' grid is sampled (`visited`).
 */
const WHOLE: ReadonlySet<string> = new Set([
  "producers",
  "invocations",
  "screen",
  "independence",
  "slots",
  "widening",
  "a button's label",
  "an ask's prompt",
  ...Object.keys(CLOSURES).map((form) => `calls: ${form}`),
  "calls: left out",
  "receiving: left out",
  "receiving: shared",
]);

// (the answers below are keyed by a row's name)
test("the family's rows are distinct, and its calls stand in each caller form it claims", () => {
  assert.equal(new Set(ROWS.map(({ row }) => row.name)).size, ROWS.length);
  const axes = new Set(ROWS.map(({ axes }) => axes));
  for (const form of [
    "statements",
    "a say's value",
    "a button's label",
    "an ask's prompt",
    "list",
    "dict values",
    "object fields",
    "operands",
    "interpolation",
    "another call's arguments",
    "branch",
    "another function's default",
    "a loop's head",
  ])
    assert.ok(axes.has(form), form);
});

test("each row's answer on the candidate route is the claim's", async () => {
  const axes = new Map(ROWS.map(({ row, axes }) => [row.name, axes]));
  const answers = new Map(ROWS.map(({ row, answer }) => [row.name, answer]));
  for (const row of visited(
    ROWS.filter(({ axes }) => !WHOLE.has(axes)).map(({ row }) => row),
    (row) => axes.get(row.name)!,
  ))
    await check(row, answers.get(row.name)!, FROZEN);
  for (const { row, answer, axes } of ROWS) if (WHOLE.has(axes)) await check(row, answer, FROZEN);
});

// (a refusal or warning a callee's copy lifts is dropped from the root's result with it: V30 warns of nothing there)
test("a closure's plan carries no diagnostic", () => {
  for (const name of ["a forwarded formal's result", "another file"]) {
    const { row } = ROWS.find(({ row }) => row.name === `${name}, integer then text`)!;
    assert.deepEqual(publishedRoute(row.files, ["hostValue"]).diagnostics, [], row.name);
  }
});

// (a request is keyed by its facts' kinds and made with its first call's value: no rule may read that value; of the
// receiving rows, one function's request and one root statement's, each holding a stub)
const STUBBED: ReadonlySet<string> = new Set([
  "receiving: a callee also called at the top",
  "receiving: receivers nested in a receiver",
]);
/** Of the independence rows, those whose new operation reads the actuals a request varies. */
const VARIED: ReadonlySet<string> = new Set(["`not` of a formal", "a unary minus of a formal"]);
test("each row's regions answer the same under another value of each fact's kind", () => {
  const own = ROWS.filter(
    ({ row, axes }) =>
      !axes.startsWith("receiving:") && (axes !== "independence" || VARIED.has(row.name)),
  );
  const axes = new Map(own.map(({ row, axes }) => [row.name, axes]));
  for (const row of visited(
    own.filter(({ axes }) => !WHOLE.has(axes)).map(({ row }) => row),
    (row) => axes.get(row.name)!,
  ))
    assert.deepEqual(valueDependent(row.files[0]!.source, row.files[1]?.source), [], row.name);
  // (a form the cut leaves out makes no request to vary)
  for (const { row, axes } of own)
    if (WHOLE.has(axes) && axes !== "calls: left out")
      assert.deepEqual(valueDependent(row.files[0]!.source, row.files[1]?.source), [], row.name);
  for (const { row } of ROWS.filter(({ row }) => STUBBED.has(row.name)))
    assert.deepEqual(valueDependent(row.files[0]!.source, row.files[1]?.source), [], row.name);
  assert.equal(ROWS.filter(({ row }) => STUBBED.has(row.name)).length, STUBBED.size);
});

test("recording the frozen plays again replaces the file with the plays a check makes, once every row has passed", async () => {
  // (read as committed, whether or not this run records, and before a record run gives the file new keys)
  const committed = readPlays(PLAYS);
  const key = Object.keys(committed)[0]!;
  const { row, answer } = ROWS.find(({ row }) => key.startsWith(`${row.name} | `))!;
  const dir = mkdtempSync(join(tmpdir(), "frozen-plays-"));
  try {
    const file = join(dir, "plays.json");
    // (a play of no row, which a play recorded again drops)
    const stale = JSON.stringify({
      recorded: {},
      plays: { "no such row | hostValue 0": committed[key] },
    });
    writeFileSync(file, stale);
    const recording = frozenPlays(file, [[row, answer]], true, false, "c0");
    assert.throws(() => writeFrozen(recording), /not checked/u);
    assert.equal(readFileSync(file, "utf8"), stale);
    await check(row, answer, recording);
    // (a play of no key the file holds keeps the recording from it too)
    recording.plays["another row | hostValue 1"] = committed[key]!;
    assert.throws(() => writeFrozen(recording), /of no key the file holds/u);
    delete recording.plays["another row | hostValue 1"];
    writeFrozen(recording);
    assert.deepEqual(
      readPlays(file),
      // (a record run's plays are to differ from the committed ones: it would keep itself from the file, #8756)
      Object.fromEntries(
        [...recording.keys]
          .sort()
          .map((k) => [k, (RECORD_FROZEN ? recording.plays : committed)[k]]),
      ),
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a play equal to an earlier key's is stored once as that key's name and read back under both keys", () => {
  const play: FrozenPlay = { ended: "halted", records: ["0"], events: [] };
  const dir = mkdtempSync(join(tmpdir(), "frozen-plays-"));
  try {
    const file = join(dir, "plays.json");
    const plays = { a: play, b: structuredClone(play) };
    const keys = new Set(["a", "b"]);
    writeFrozen({
      file,
      plays,
      keys,
      rows: new Set(),
      checked: new Set(),
      recorded: {},
      record: true,
    });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).plays.b, "a");
    assert.deepEqual(readPlays(file), { a: play, b: play });
    // (a name the file does not hold, which a plain object's prototype would answer)
    writeFileSync(file, JSON.stringify({ plays: { b: "__proto__" } }));
    assert.throws(() => readPlays(file), /b names no stored play/u);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
