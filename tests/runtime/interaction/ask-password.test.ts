import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { restoreGeneratedSession } from "../../../src/runtime/chain/session.js";
import {
  answer,
  complete,
  eventsAt,
  played,
  RUN,
  said,
  stateAt,
  started,
  submitted,
  uiAt,
  unchanged,
} from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * askPassword (V30 §20): a masked field whose answer is the SHA-256 of what was typed, as hashText gives it. The Playroom
 * hashes; the session records only the hash and adds no player line to the transcript.
 */

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const PASSWORD = { kind: "submittedPassword", hash: sha256("corner") };

function diagnostics(source: string): [string, string][] {
  return compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
  ]);
}

test("askPassword says its question, opens a masked field, and gives the hash of what was typed", async () => {
  // Each stop's save restores the play: the field waits as any ask does.
  const trace = await played(
    [
      'let typed = askPassword "Keyholder, your code?", hint: "The code"',
      'let same = typed == hashText("corner")',
      'say "${typed} ${same}", instant',
      "exit",
    ].join("\n"),
    [RUN, answer("password", PASSWORD), RUN],
  );
  assert.deepEqual(uiAt(trace, 0), {
    kind: "password",
    hint: "The code",
    accessibleName: { kind: "localizedDefault", key: "password" },
  });
  // No player line enters the transcript.
  assert.ok(!eventsAt(trace, 1).some((event) => event.kind === "playerTranscript"));
  assert.equal(trace.ending, "halted");
  // Said, so that the play restored at the field gives it too.
  assert.deepEqual(said(trace), ["Keyholder, your code?", `${sha256("corner")} true`]);
});

test("a password answer must be a SHA-256 in lowercase hexadecimal digits, never the text", async () => {
  const payloads = [
    submitted("corner"),
    { kind: "submittedPassword", hash: "corner" },
    { kind: "submittedPassword", hash: sha256("corner").toUpperCase() },
    { kind: "submittedPassword", hash: sha256("corner"), text: "corner" },
  ];
  const trace = await played('let typed = askPassword("Code?")\nexit', [
    RUN,
    ...payloads.map((payload) => answer("password", payload)),
  ]);
  payloads.forEach((payload, index) =>
    unchanged(trace, index + 1, "invalidPayload", JSON.stringify(payload)),
  );
});

test("a password answer to another ask is refused as a password answer and changes nothing", async () => {
  const trace = await played('let name = askText("Name?")\nexit', [
    RUN,
    answer("password", PASSWORD),
  ]);
  unchanged(trace, 1, "wrongActionKind");
  assert.deepEqual(trace.operations[1]!.outcome, {
    kind: "wrongActionKind",
    actionId: stateAt(trace, 0).foregroundAction!.actionId,
    expectedActionKind: "interaction",
    receivedActionKind: "interaction:password",
  });
});

test("askPassword takes no prefill:, as a password is never suggested", () => {
  assert.deepEqual(diagnostics('let typed = askPassword("Code?", prefill: "corner")'), [
    [
      "TSV043",
      "askPassword takes no 'prefill:', since a password is never suggested. Remove 'prefill:'.",
    ],
  ]);
});
test("plans keep a password field's shape: no prefill, and no written password beside the field; a save at the lock's ask reads back", async () => {
  const source =
    'let typed = askPassword("Code?", hint: "The code")\nlet locked = encryptText("x", password: askPassword("New code"), publicKey: false, timeLock: false)\nexit';
  const { plan, build, session } = await started(source, { wallClockMs: 0 });
  assert.equal(validateInstructionPlan(plan).valid, true);
  const changed = (
    change: (instruction: Record<string, unknown>) => Record<string, unknown> | null,
  ) =>
    validateInstructionPlan({
      ...plan,
      instructions: plan.instructions.map(
        (instruction) => change({ ...instruction }) ?? instruction,
      ),
    }).valid;
  assert.equal(
    changed((instruction) =>
      instruction.kind === "interaction" && "ui" in instruction
        ? { ...instruction, ui: Object.assign({}, instruction.ui, { prefill: "corner" }) }
        : null,
    ),
    false,
  );
  assert.equal(
    changed((instruction) =>
      instruction.kind === "lock"
        ? { ...instruction, password: { kind: "literal", value: "corner", span: instruction.span } }
        : null,
    ),
    false,
  );

  complete(session, "password", PASSWORD);
  session.run();
  const asking = session.exportSave();
  const lock = session.inspectState().state.foregroundAction;
  assert.ok(lock?.kind === "lock" && lock.phase === "ask");
  assert.equal(restoreGeneratedSession(build, asking).exportSave(), asking);
});

test("a password field that a block interrupted counts its return, also after a block that returned at once, and a later block's time after that count, in the order they first came", async () => {
  const { build, session } = await started(
    [
      'timer async 1 s { say "Time is up", instant }',
      "timer async 2 s { wait 500 ms }",
      'let typed = askPassword("Code?")',
      'let text = askText("Name?")',
      "exit",
    ].join("\n"),
  );
  const field = () => {
    const action = live.inspectState().state.foregroundAction;
    assert.ok(action?.kind === "interaction" && action.interactionKind === "password");
    return action;
  };
  let live = session;
  const asked = field();
  assert.equal(asked.resumes, undefined);
  live.observeTime(1000, []);
  assert.ok(live.run().events.some((event) => event.kind === "say" && event.text === "Time is up"));
  const again = field();
  assert.deepEqual([again.actionId, again.resumes], [asked.actionId, 1]);
  live = restoreGeneratedSession(build, live.exportSave());
  assert.equal(field().resumes, 1);
  const restored = live.exportSave();
  // The second block stands still 500 ms: its time comes after the count, which the block that returned at once added.
  live.observeTime(2000, []);
  live.run();
  live.observeTime(2500, []);
  live.run();
  const later = field();
  assert.deepEqual([later.pausedMs, later.resumes], [500, 2]);
  assert.deepEqual(Object.keys(later).slice(-2), ["resumes", "pausedMs"]);
  // Another kind of interaction keeps no count: askText's save is read without one.
  live = restoreGeneratedSession(build, restored);
  complete(live, "password", PASSWORD);
  live.run();
  const text = live.inspectState().state.foregroundAction;
  assert.ok(text?.kind === "interaction" && text.interactionKind === "text");
  const answered = live.exportSave();
  assert.equal(restoreGeneratedSession(build, answered).exportSave(), answered);
});
