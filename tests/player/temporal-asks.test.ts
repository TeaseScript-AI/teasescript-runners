import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createPlayerRuntimeRestorePoint,
  playerRuntimeKeptStateJson,
  submitPlayerRuntimeComposer,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import { playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import { compileSource } from "../../src/compiler.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { generatedStart, restoredFrom } from "../helpers/player/generated-builds.js";
import { AMSTERDAM } from "../helpers/runtime/temporal-fixtures.js";
import { skipping } from "../helpers/player-refusals.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";

const test = skipping(baseTest, import.meta.url);

const start = (source: string) => generatedStart(source, { temporalContext: AMSTERDAM });

function answer(session: PlayerRuntimeSession, text: string) {
  const result = submitPlayerRuntimeComposer(session, text);
  assert.ok(result !== null, "a date or time field accepts composer text");
  return result;
}

function transcript(session: PlayerRuntimeSession): string[] {
  return session.transcriptEntries.map((entry) => entry.text);
}

test("askDate, askTime, and askDateTime return the ISO answer as a value", async () => {
  for (const { command, kind, text, iso } of [
    { command: "askDate", kind: "ask-date", text: "2026-10-04", iso: "2026-10-04" },
    { command: "askTime", kind: "ask-time", text: "14:30", iso: "14:30" },
    { command: "askTime", kind: "ask-time", text: " 14:30:15 ", iso: "14:30:15" },
    {
      command: "askDateTime",
      kind: "ask-datetime",
      text: "2026-10-04T18:00",
      iso: "2026-10-04T18:00",
    },
    // A time the zone skips in spring is still a valid local value.
    {
      command: "askDateTime",
      kind: "ask-datetime",
      text: "2026-03-29T02:30",
      iso: "2026-03-29T02:30",
    },
  ] as const) {
    const { session } = await start(
      `let value = ${command} "When?", hint: "Pick one"\nsay value, instant\nsay value.toISO(), instant\nexit`,
    );
    assert.deepEqual(playerRuntimeForeground(session), {
      kind,
      accessibleName: "Answer",
      hint: "Pick one",
    });
    const answered = answer(session, text);
    assert.equal(answered.outcome.kind, "completed", text);
    assert.equal(answered.session.state.status, "halted");
    // The transcript shows the answer as `say` shows the value, in the player's presentation.
    const [shownAnswer, said, toIso] = transcript(answered.session).slice(-3);
    assert.equal(shownAnswer, said, text);
    assert.equal(toIso, iso, text);
  }
});

test("a date or time field asks again for anything but strict ISO text", async () => {
  for (const { command, message, texts } of [
    {
      command: "askDate",
      message: "That is wrong. I asked for a date.",
      texts: ["", "   ", "4-10-2026", "2026-02-30", "2026-10-04T18:00", "26-10-04", "20261004"],
    },
    {
      command: "askTime",
      message: "That is wrong. I asked for a time.",
      texts: ["", "2:30 PM", "24:00", "14:30Z", "14:30:15.2500", "14h30"],
    },
    {
      command: "askDateTime",
      message: "That is wrong. I asked for a date and time.",
      texts: ["", "2026-10-04", "2026-10-04 18:00", "2026-10-04T18:00Z", "2026-10-04T18:00+02:00"],
    },
  ]) {
    const { session } = await start(`let value = ${command} "When?"\nexit`);
    const before = playerRuntimeKeptStateJson(session);
    for (const text of texts) {
      const rejected = answer(session, text);
      assert.equal(rejected.outcome.kind, "invalidPayload", `${command} ${JSON.stringify(text)}`);
      assert.equal(rejected.outcome.kind === "invalidPayload" && rejected.outcome.message, message);
      assert.equal(playerRuntimeKeptStateJson(rejected.session), before);
    }
  }
});

test("a default answer prefills the field as ISO text and submitting it returns the default", async () => {
  for (const { source, prefill } of [
    { source: 'let value = askDate prefill: toDate("2026-10-04")', prefill: "2026-10-04" },
    { source: 'let value = askTime "At?", prefill: toTime("07:05:09")', prefill: "07:05:09" },
    {
      source:
        'let dinner = toDateTime("2026-10-04T18:00:15.250")\nlet value = askDateTime prefill: dinner',
      prefill: "2026-10-04T18:00:15.250",
    },
  ]) {
    const { session } = await start(`${source}\nsay value.toISO()\nexit`);
    const foreground = playerRuntimeForeground(session);
    assert.equal(foreground !== null && "prefill" in foreground && foreground.prefill, prefill);
    // Clearing the field never falls back to the default.
    assert.equal(answer(session, "").outcome.kind, "invalidPayload");
    assert.equal(transcript(answer(session, prefill).session).at(-1), prefill, source);
    assert.equal(foreground !== null && "isoText" in foreground, false, source);
  }
  // A native date control has no year 0000, so the Playroom shows such a default as ISO text it can edit and submit.
  const { session: yearZero } = await start(
    'let value = askDate prefill: toDate("0000-01-01")\nsay value.toISO()\nexit',
  );
  assert.deepEqual(playerRuntimeForeground(yearZero), {
    kind: "ask-date",
    accessibleName: "Answer",
    hint: "",
    prefill: "0000-01-01",
    isoText: true,
  });
  assert.equal(transcript(answer(yearZero, "0000-01-01").session).at(-1), "0000-01-01");
});

test("a default of another kind fails at compile time or before the field opens", async () => {
  for (const { source, fix } of [
    {
      source: 'let value = askDate prefill: "2026-10-04"\nexit',
      fix: "Convert the text with toDate(...)",
    },
    { source: 'let value = askTime prefill: toDate("2026-10-04")\nexit', fix: "must be a time" },
    { source: "let value = askDateTime prefill: 5\nexit", fix: "must be a date and time" },
  ]) {
    const diagnostics = compileSource(source).diagnostics;
    assert.equal(diagnostics[0]?.code, "TSV039", source);
    assert.ok(diagnostics[0]?.message.includes(fix), diagnostics[0]?.message);
  }
  assert.ok(compileSource("let value: date = askTime\nexit").diagnostics.length > 0);

  const { state } = (
    await start(
      'function same(text) {\n    return text\n}\nlet value = askTime prefill: same("20:00")\nexit',
    )
  ).session;
  assert.equal(state.status, "failed");
  assert.equal(state.foregroundAction, null);
  assert.equal(state.failure?.code, "TSR052");
  assert.equal(
    state.failure?.message,
    'The prefill of askTime must be a time, not text (string) "20:00". Convert the text with the toTime function.',
  );
});

test("a checkpoint while the field is open restores the control and its default", async () => {
  const { held, session } = await start(
    'let day = toDate("2026-10-04")\nlet value = askDate "Which day?", prefill: day\nexit',
  );
  const restored = restoredFrom(held, createPlayerRuntimeRestorePoint(session));
  held.readSave(playerRuntimeKeptStateJson(restored));
  assert.deepEqual(playerRuntimeForeground(restored), playerRuntimeForeground(session));
  assert.equal(answer(restored, "4-10-2026").outcome.kind, "invalidPayload");
  assert.equal(
    playerRuntimeKeptStateJson(answer(restored, "2026-10-05").session),
    playerRuntimeKeptStateJson(answer(session, "2026-10-05").session),
  );
});
test("plan validation keeps the date and time rules", () => {
  const plan = compileValidPlan('let value = askTime prefill: toTime("14:30")\nexit');
  const instruction = plan.instructions.find((candidate) => candidate.kind === "interaction")!;
  assert.ok("preparedUi" in instruction && instruction.preparedUi.kind === "temporal");
  const instructions = plan.instructions.map((candidate) =>
    candidate === instruction
      ? { ...instruction, preparedUi: { ...instruction.preparedUi, temporalKind: "week" } }
      : candidate,
  );
  assert.equal(validateInstructionPlan({ ...plan, instructions }).valid, false);
});
