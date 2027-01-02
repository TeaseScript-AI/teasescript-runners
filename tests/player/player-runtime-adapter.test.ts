import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/index.js";
import { utc } from "../helpers/runtime/temporal-fixtures.js";
import {
  continuePlayerRuntimeSession,
  createPlayerRuntimeRestorePoint,
  playerRuntimeKeptStateJson,
  restoreGeneratedPlayerSession,
  selectPlayerRuntimeChoice,
  skipPlayerRuntimePacing,
} from "../../player/runtime/runtime-adapter.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import {
  playerTemporalContext,
  playerRuntimeDeadlines,
  playerRuntimeForeground,
} from "../../player/runtime/runtime-view.js";
import {
  generatedBuildOf,
  generatedStart,
  heldBuildOf,
  restoredFrom,
} from "../helpers/player/generated-builds.js";
import { keptStateOf } from "../helpers/player/state-values.js";

test("a Playroom session starts at main.tease of a project", async () => {
  const files = [
    {
      path: "rooms/hall.tease",
      source: 'global function enter {\n  say "In the hall.", instant\n}',
    },
    {
      path: "main.tease",
      source: 'say "At the door.", instant\nenter()\nshowButton "Leave"\nexit',
    },
  ];
  const { session } = await generatedStart({ files });
  assert.deepEqual(
    session.transcriptEntries.map((entry) => entry.text),
    ["At the door.", "In the hall."],
  );
});

test("a project that does not compile names the file, without its lasting ID, and the position of its error", () => {
  const files = [
    { path: "main.tease", source: "exit" },
    { path: "rooms/hall~9c2ex.tease", source: "global function enter {\n  say missing\n}" },
  ];
  assert.deepEqual(
    compilePlayerProject({ files })
      .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
      .map(({ path, line, column, message }) => [path, line, column, message]),
    [["rooms/hall.tease", 2, 7, "Unknown variable 'missing'."]],
  );
  assert.deepEqual(
    compilePlayerProject({ files: [], media: ["a~m4q8t.mp3", "a~a7k2p.mp3"] }).diagnostics.map(
      ({ path, code }) => [path, code],
    ),
    [
      ["main.tease", "TSC009"],
      ["a.mp3", "TSC009"],
      ["a.mp3", "TSC009"],
    ],
  );
});

test("a restore reconstructs presentation without replay or completion", async () => {
  const start = await generatedStart(
    'say "Question", instant\nlet answer = askChoice one: "One", two: "Two"\nsay answer, instant\nexit',
  );
  let session = start.session;
  const before = playerRuntimeForeground(session);
  const restorePoint = createPlayerRuntimeRestorePoint(session);

  if (before?.kind !== "choose") throw new Error("Expected choice presentation.");
  session = selectPlayerRuntimeChoice(session, before.options[0]!.id)!.session;
  assert.equal(session.state.status, "halted");

  const restored = restoredFrom(start.held, restorePoint);
  assert.deepEqual(playerRuntimeForeground(restored), before);
  assert.deepEqual(
    restored.transcriptEntries.map((entry) => entry.text),
    ["Question"],
  );
  assert.equal(restored.state.status, "waiting");
  assert.equal(restored.events.length, restorePoint.events.length);
});

test("a restore preserves a paced history and its continuation", async () => {
  const start = await generatedStart('repeat 4 { say "x" }\nexit');
  let session = start.session;
  for (let index = 0; index < 2; index++) session = skipPlayerRuntimePacing(session)!.session;
  const restored = restoredFrom(start.held, createPlayerRuntimeRestorePoint(session));
  assert.deepEqual(restored.events, session.events);
  assert.deepEqual(restored.transcriptEntries, session.transcriptEntries);
  const resumed = skipPlayerRuntimePacing(restored)!.session;
  const direct = skipPlayerRuntimePacing(session)!.session;
  assert.equal(playerRuntimeKeptStateJson(resumed), playerRuntimeKeptStateJson(direct));
  assert.deepEqual(resumed.transcriptEntries, direct.transcriptEntries);
});

test("Continue runs a restored ready session at once, after recording its capture", async () => {
  const held = await heldBuildOf(
    generatedBuildOf(
      'say "Resumed at ${getAbsoluteDateTime().toISO()}", instant\nwait 1 s\nsay "Later", instant\nexit',
    ),
  );
  // A session saved before its first run.
  const ready = held.fresh({ wallClockMs: utc("2026-10-04T16:00:00") }).exportSave();
  const capture = {
    wallClockMs: utc("2026-10-05T09:00:00"),
    temporalContext: DEFAULT_TEMPORAL_CONTEXT,
  };
  const restored = restoreGeneratedPlayerSession(held.restore(ready), []);
  assert.equal(restored.state.status, "ready");
  assert.deepEqual(playerRuntimeDeadlines(restored.state), []);

  // No time observation follows: Continue itself resumes, with its own wall clock already in force.
  const continued = continuePlayerRuntimeSession(restored, capture);
  assert.equal(continued.outcome.kind, "recorded");
  const resumedTranscript = ["Resumed at 2026-10-05T09:00:00Z"];
  assert.deepEqual(
    continued.session.transcriptEntries.map((entry) => entry.text),
    resumedTranscript,
  );
  // Continue consumes no scene time: the wait keeps its full duration.
  assert.deepEqual(playerRuntimeDeadlines(continued.session.state), [1_000]);

  // Continuing the saved wait settles nothing early.
  const waiting = restoredFrom(held, createPlayerRuntimeRestorePoint(continued.session));
  const again = continuePlayerRuntimeSession(waiting, capture);
  assert.equal(again.outcome.kind, "recorded");
  assert.deepEqual(
    again.session.transcriptEntries.map((entry) => entry.text),
    resumedTranscript,
  );
  assert.deepEqual(playerRuntimeDeadlines(again.session.state), [1_000]);

  // A rejected capture runs nothing.
  const rejected = continuePlayerRuntimeSession(
    restoreGeneratedPlayerSession(held.restore(ready), []),
    { ...capture, wallClockMs: 0.5 },
  );
  assert.equal(rejected.outcome.kind, "invalidCapture");
  assert.equal(rejected.session.state.status, "ready");
  assert.deepEqual(rejected.session.events, []);
});

test("a restore handles retained event histories above the native spread limit", async () => {
  // Size is the regression input: spreading this many arguments exceeded the supported Node stack.
  const count = 150_000;
  const start = await generatedStart(`repeat ${count} { say "x", instant }\nwait 1 s\nexit`);
  const point = createPlayerRuntimeRestorePoint(start.session);
  const restored = restoredFrom(start.held, point);
  assert.deepEqual(restored.events, point.events);
  assert.equal(restored.transcriptEntries.length, count);
  assert.equal(new Set(restored.transcriptEntries.map((entry) => entry.id)).size, count);
  assert.equal(restored.transcriptEntries[0]?.text, "x");
  assert.equal(restored.transcriptEntries.at(-1)?.text, "x");
  assert.equal(playerRuntimeKeptStateJson(restored), point.checkpointJson);
});

test("a session records the account's zone and presentation, falling back to the browser's", async () => {
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const account = playerTemporalContext({ timeZone: "Asia/Tokyo", locale: "en-US" });
  assert.equal(account.zone.name, "Asia/Tokyo");
  assert.equal(account.presentation.hourCycle, "h12");
  // A zone this browser does not know falls back to the browser's own zone and language.
  assert.equal(playerTemporalContext({ timeZone: "Mars/Olympus_Mons" }).zone.name, browserZone);

  const { session } = await generatedStart('say toDateTime("2026-10-04T18:30")\nwait 1 s\nexit', {
    temporalContext: account,
  });
  assert.deepEqual(
    keptStateOf(playerRuntimeKeptStateJson(session)).state.temporalCaptures[0]?.context,
    account,
  );
  assert.equal(
    session.events.find((event) => event.kind === "say")?.text,
    new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      numberingSystem: "latn",
      calendar: "gregory",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    })
      .format(Date.UTC(2026, 9, 4, 18, 30))
      .replace(/[\u00a0\u202f]/gu, " "),
  );
});
