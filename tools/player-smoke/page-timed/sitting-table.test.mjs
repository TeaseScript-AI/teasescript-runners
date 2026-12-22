import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { plays, table, tableRow, withPreferences } from "./sitting-table.mjs";

const F = 1000 / 60;
// A photo turn released at `release` whose answer's frame callback ran 40 ms and photo's `effect` ms later; with the
// frame loop, its callbacks every frame but `skip` of them.
const turn = (release, effect, { loop = true, skip = [] } = {}) => ({
  kind: "turn",
  label: "Far",
  release,
  answer: { at: release + 30, ran: release + 40 },
  nextRow: null,
  photo: { at: release + effect - 30, ran: release + effect },
  ...(loop
    ? {
        frameBefore: release - 5,
        frames: Array.from({ length: 32 }, (_, i) => release + 5 + i * F).filter(
          (_, i) => !skip.includes(i),
        ),
      }
    : {}),
});

test("the plays are LABEL=TREE in order, and anything else is refused", () => {
  assert.deepEqual(plays(["main=/t/main", "off=/t/a=b"]), [
    { label: "main", tree: "/t/main" },
    { label: "off", tree: "/t/a=b" },
  ]);
  assert.throws(() => plays(["/t/main"]), /not LABEL=TREE/u);
});

test("a preference goes to every play of its label, and one of no play's label is refused", () => {
  const list = plays(["a=/t/main", "b=/t/head", "a=/t/main"]);
  assert.deepEqual(
    withPreferences(list, ["b:player-controls-tint=subtle", "a:player-photo-fade-time=off"]),
    [
      { label: "a", tree: "/t/main", preferences: ["player-photo-fade-time=off"] },
      { label: "b", tree: "/t/head", preferences: ["player-controls-tint=subtle"] },
      { label: "a", tree: "/t/main", preferences: ["player-photo-fade-time=off"] },
    ],
  );
  assert.throws(
    () => withPreferences(list, ["c:player-controls-tint=subtle"]),
    /not LABEL:KEY=VALUE/u,
  );
  assert.throws(
    () => withPreferences(list, ["player-controls-tint=subtle"]),
    /not LABEL:KEY=VALUE/u,
  );
});

test("a play's row gives slots, reaction and effect as medians, and names a turn late by more than 50 ms", () => {
  const notes = [
    turn(1000, 170, { skip: [2] }),
    turn(4000, 180, { skip: [2, 3, 4] }),
    turn(7000, 240),
    { kind: "turn", label: "Left", release: 9000 },
  ];
  const battery = [
    "before: status 2 (2 charging), level 100 %, temperature 23 °C, AC true",
    "after: status 2 (2 charging), level 99 %, temperature 23.7 °C, AC true",
  ];
  assert.equal(
    tableRow("1-main", notes, battery),
    "| 1-main | 1 (0–3) | 1 (0–3) | 0 of 3 | 40 (40–40) | 180 (170–240) | #3 +60 (210) | 100 %, 23 °C → 99 %, 23.7 °C |",
  );
});

test("a play without the frame loop has no slot figures", () => {
  assert.match(
    tableRow("2-plain", [turn(1000, 170, { loop: false })], []),
    /^\| 2-plain \| – \(no loop\) \| – \(no loop\) \| – \|/u,
  );
});

test("a failed play's row gives its failure in place of its figures", (t) => {
  const run = mkdtempSync(join(tmpdir(), "sitting-"));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  for (const [play, failure] of [
    ["1-main", null],
    ["2-main", { reason: "spoiled", detail: "photo effect median 201 ms" }],
  ]) {
    mkdirSync(join(run, play));
    writeFileSync(join(run, play, "pass.json"), JSON.stringify({ failure }));
    writeFileSync(join(run, play, "page-timing.jsonl"), JSON.stringify(turn(1000, 170)) + "\n");
  }
  const rows = table(run).split("\n").slice(2);
  assert.match(rows[0], /^\| 1-main \| 0 \(0–0\) \|/u);
  assert.equal(rows[1], "| 2-main | no figures: spoiled, photo effect median 201 ms | | | | | | |");
});
