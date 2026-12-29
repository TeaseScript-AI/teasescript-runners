// The runtime adapter's transcript (split from `player-runtime-adapter.test.ts`): message updates and removals, the
// conversation's positions, and an answer whose run throws.
import assert from "node:assert/strict";
import baseTest from "node:test";
import { loadPlayerModule } from "../helpers/player-modules.js";
import {
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  selectPlayerRuntimeChoice,
  setPlayerRuntimeRandomControl,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeForeground,
  playerRuntimeTranscript,
} from "../../player/runtime/runtime-view.js";
import { generatedStart, restoredFrom } from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("a message update replaces its row in place, keeping its identity, speaker, and presentation", async () => {
  const start = await generatedStart(
    [
      "speaker vera {",
      '    name: "Vera"',
      '    color: "#aa3366"',
      "}",
      "speaker coach {",
      '    name: "Coach"',
      "}",
      "speaker vera",
      'let line = say "Waiting.", instant',
      'say as coach "Meanwhile", instant',
      "wait 1 s",
      'line.text += "."',
      'line.text = "**Ready**"',
      "wait 1 s",
      "exit",
    ].join("\n"),
  );
  let session = start.session;
  const [created, other] = session.transcriptEntries;
  assert.ok(created?.kind === "message" && other?.kind === "message");
  assert.equal(created.text, "Waiting.");
  const revision = session.transcriptRevision;
  const restorePoint = createPlayerRuntimeRestorePoint(session);

  session = observePlayerRuntimeTime(session, 1_000)!.session;
  const updated = session.transcriptEntries[0];
  assert.ok(updated?.kind === "message");
  // The same row, at the same place, with the new content; the update is the event Explain values explains.
  assert.deepEqual(
    session.transcriptEntries.map((entry) => [entry.id, entry.text]),
    [
      [created.id, "Ready"],
      [other.id, "Meanwhile"],
    ],
  );
  assert.equal(updated.speakerId, created.speakerId);
  assert.deepEqual(updated.presentation, created.presentation);
  assert.equal(updated.content?.blocks[0]?.kind, "paragraph");
  const lastUpdate = session.events.findLast((event) => event.kind === "messageUpdated");
  assert.equal(updated.contentSequence, lastUpdate?.sequence);
  assert.ok(session.transcriptRevision > revision);
  // Rows are replaced, never changed: the earlier row still shows the earlier text.
  assert.equal(created.text, "Waiting.");

  // A restore rebuilds the same rows; one from before the update shows the text it had then.
  const restored = restoredFrom(start.held, createPlayerRuntimeRestorePoint(session));
  assert.deepEqual(restored.transcriptEntries, session.transcriptEntries);
  assert.equal(restoredFrom(start.held, restorePoint).transcriptEntries[0]?.text, "Waiting.");
});

test("a removed message keeps its row, marked removed, also through a restore and in a kept session's transcript", async () => {
  const start = await generatedStart(
    [
      'let first = say "First", instant',
      'let second = say "Second", instant',
      'say "Third", instant',
      "wait 1 s",
      "second.remove()",
      "first.remove()",
      "wait 1 s",
      "exit",
    ].join("\n"),
  );
  let session = start.session;
  const before = session.transcriptEntries.map((entry) => entry.id);
  const restorePoint = createPlayerRuntimeRestorePoint(session);
  assert.deepEqual(session.transcriptRemovedRows, []);

  session = observePlayerRuntimeTime(session, 1_000)!.session;
  // The rows keep their places, so the others keep theirs; the removal is the event Explain values explains.
  assert.deepEqual(
    session.transcriptEntries.map((entry) => [
      entry.id,
      entry.text,
      entry.kind === "message" && entry.removed === true,
    ]),
    [
      [before[0], "First", true],
      [before[1], "Second", true],
      [before[2], "Third", false],
    ],
  );
  assert.deepEqual(session.transcriptRemovedRows, [0, 1]);
  const removal = session.events.findLast((event) => event.kind === "messageRemoved");
  const first = session.transcriptEntries[0];
  assert.ok(first?.kind === "message");
  assert.equal(first.contentSequence, removal?.sequence);

  // A restore, and the transcript a kept session's events give, show the same rows.
  const restored = restoredFrom(start.held, createPlayerRuntimeRestorePoint(session));
  assert.deepEqual(restored.transcriptEntries, session.transcriptEntries);
  assert.deepEqual(restored.transcriptRemovedRows, [0, 1]);
  assert.deepEqual(playerRuntimeTranscript(session.events).entries, session.transcriptEntries);
  assert.deepEqual(restoredFrom(start.held, restorePoint).transcriptRemovedRows, []);
});

test("the conversation leaves removed messages out of its positions and groups the messages around them", async () => {
  const presentation: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/transcript/transcriptPresentation.ts",
  );
  for (const name of ["adjoins", "shownEntryIndex", "shownPosition"])
    assert.equal(typeof presentation[name], "function", name);
  // EVIDENCE: validation: Vite loaded the real source module and each export is callable.
  const { adjoins, shownEntryIndex, shownPosition } = presentation as {
    adjoins: (entry: unknown, neighbour: unknown) => boolean;
    shownEntryIndex: (removed: readonly number[], position: number) => number;
    shownPosition: (removed: readonly number[], index: number) => number;
  };
  const { session } = await generatedStart(
    [
      'say "First", instant',
      'let a = say "Gone A", instant',
      'let b = say "Gone B", instant',
      'say "Second", instant',
      'let c = say "Gone C", instant',
      "b.remove()",
      "c.remove()",
      "a.remove()",
      "wait 1 s",
      "exit",
    ].join("\n"),
  );
  const entries = session.transcriptEntries;
  const removed = session.transcriptRemovedRows;
  assert.deepEqual(removed, [1, 2, 4]);
  const shown = Array.from({ length: entries.length - removed.length }, (_, position) =>
    shownEntryIndex(removed, position),
  );
  assert.deepEqual(
    shown.map((index) => entries[index]?.text),
    ["First", "Second"],
  );
  // Past the last shown entry, a position names no entry.
  assert.equal(entries[shownEntryIndex(removed, shown.length)], undefined);
  // A removed message's place is that of the next message the conversation shows.
  assert.deepEqual(
    entries.map((_, index) => shownPosition(removed, index)),
    [0, 1, 1, 1, 2],
  );
  // First and Second adjoin, as if the removed messages between them had never been there.
  assert.equal(adjoins(entries[shown[1]!], entries[shown[0]!]), true);
});

test("an answer whose run throws leaves the transcript as the Playroom showed it", async () => {
  const source = [
    'let pick = askChoice again: "Again", long: "Long"',
    'if pick == "long" {',
    '  say "deep ${random()}", instant',
    "}",
    'say "done ${pick}", instant',
    "exit",
  ].join("\n");
  // The run after "Long" throws at the block's draw, whose host decision throws.
  const { session } = await generatedStart(source);
  setPlayerRuntimeRandomControl(session, {
    filter: { kinds: ["random"] },
    decide: () => {
      throw new Error("host decision failed");
    },
  });
  const choose = (session: PlayerRuntimeSession, label: string) => {
    const foreground = playerRuntimeForeground(session);
    assert.ok(foreground?.kind === "choose");
    const option = foreground.options.find((candidate) => candidate.label === label)!;
    return selectPlayerRuntimeChoice(session, option.id)!.session;
  };
  const events = [...session.events];
  const transcript = [...session.transcriptEntries];
  assert.throws(() => choose(session, "Long"), { name: "RandomDecisionError" });
  assert.deepEqual(session.events, events);
  assert.deepEqual(session.transcriptEntries, transcript);
});
