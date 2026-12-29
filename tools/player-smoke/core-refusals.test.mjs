import assert from "node:assert/strict";
import { test } from "node:test";
import { leftOutText, listedEntries, runListed, staleEntriesText } from "./core-refusals.mjs";

const refusing = (refused) => async (script) => (refused.includes(script) ? "TSC014" : null);

test("the list refuses an entry that names no scenario of the smoke", () => {
  assert.throws(
    () =>
      listedEntries(
        ["playground"],
        [{ scenario: "playgrond", script: "package playground", issue: 5760 }],
      ),
    /lists playgrond, which names no scenario of the smoke/u,
  );
});

test("a listed script that compiles fails the list's check, which names each of its entries and the file", async () => {
  const listed = [
    { scenario: "stopDebugOff", script: "package debug-failure", issue: 5796 },
    { scenario: "debugRoom", script: "package debug-room", issue: 3966 },
    { scenario: "debugRoom", script: "package debug-failure", issue: 5796 },
  ];
  assert.equal(
    await staleEntriesText(refusing(["package debug-room"]), listed),
    [
      "tools/player-smoke/core-refusals.mjs: remove these entries, whose script no longer gets TSC014:",
      '  { scenario: "stopDebugOff", script: "package debug-failure", issue: 5796 },',
      '  { scenario: "debugRoom", script: "package debug-failure", issue: 5796 },',
    ].join("\n"),
  );
});

test("a listed scenario is left out while its script is refused, and fails the smoke once it compiles", async (t) => {
  const listed = listedEntries(
    ["keyboard"],
    [
      { scenario: "keyboard", script: "package smart-follow", issue: 3991 },
      { scenario: "keyboard", script: "package composer-area", issue: 5696 },
    ],
  );
  let ran = 0;
  const passes = async () => {
    ran += 1;
  };
  const fails = async () => {
    ran += 1;
    throw new Error("Timed out");
  };
  const keyboard = listed.get("keyboard");
  const leftOut = await runListed(
    "keyboard",
    keyboard,
    passes,
    refusing(["package composer-area"]),
  );
  assert.deepEqual([leftOut.map(({ issue }) => issue), ran], [[5696], 0]);
  assert.equal(
    leftOutText(leftOut),
    "; left out 1 listed in tools/player-smoke/core-refusals.mjs: #5696 keyboard",
  );
  await t.test("passing", () =>
    assert.rejects(
      runListed("keyboard", keyboard, passes, refusing([])),
      /^Error: keyboard: listed under #3991, #5696 in tools\/player-smoke\/core-refusals\.mjs but passes: remove its entry$/u,
    ),
  );
  await t.test("failing for another reason", () =>
    assert.rejects(runListed("keyboard", keyboard, fails, refusing([])), /Timed out/u),
  );
});
