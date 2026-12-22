/*
 * A lock dialog interrupted by a due block and resumed, and a lock's completion, choices and handoff checked on restore,
 * on the encryption tests' shared host.
 */

import assert from "node:assert/strict";
import baseTest from "node:test";
import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import { freshPlay } from "../../helpers/runtime/emitted-play.js";
import { WALL_CLOCK_MS, DAY_MS, lockStep } from "../../helpers/runtime/encryption-host.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** `source`'s fresh session with the host's clock, run to its first stop, and the restore of a save. */
async function started(source: string) {
  const { session, restore } = await freshPlay(source, { wallClockMs: WALL_CLOCK_MS });
  session.run();
  return { session, restore };
}

/** What a session says, and how it then stands, once it observes `nowMs` and runs on. */
function at(session: GeneratedRuntimeSession, nowMs: number): string[] {
  const events = [...session.observeTime(nowMs, []).events, ...session.run().events];
  return events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

/** A completion of `session`'s lock step with `payload`: its outcome's kind. */
const complete = (session: GeneratedRuntimeSession, payload: unknown) =>
  session.completeAction({ actionId: lockStep(session).actionId, actionKind: "lock", payload })
    .outcome.kind;

test("a due expiry block interrupts a lock dialog, which asks again afterwards, but waits for a lock step", async () => {
  const { session, restore } = await started(
    [
      'timer async 1 s { say "Time is up", instant\n wait 2 s }',
      'let locked = encryptText("x")',
      "exit",
    ].join("\n"),
  );
  const dialog = lockStep(session);
  assert.deepEqual([dialog.kind, dialog.phase], ["lock", "ask"]);
  // The block interrupts the dialog: while it waits, the dialog is suspended, also through a save, and a completion of
  // it is refused.
  assert.ok(at(session, 1000).includes("Time is up"));
  assert.equal(session.view().foregroundAction?.kind, "delay");
  const restored = restore(session.exportSave());
  assert.equal(
    restored.completeAction({
      actionId: dialog.actionId,
      actionKind: "lock",
      payload: { kind: "submitted" },
    }).outcome.kind,
    "suspendedAction",
  );
  // Once the block returns, the dialog asks again.
  at(restored, 3000);
  const resumed = restored.exportSave();
  assert.equal(restore(resumed).exportSave(), resumed);
  const again = lockStep(restored);
  assert.deepEqual([again.actionId, again.phase], [dialog.actionId, "ask"]);

  const working = (
    await started(
      [
        'timer async 1 s { say "Time is up", instant }',
        'let locked = encryptText("x", password: "p", publicKey: false, timeLock: false)',
        "exit",
      ].join("\n"),
    )
  ).session;
  const work = lockStep(working);
  assert.equal(work.phase, "work");
  assert.deepEqual(at(working, 1000), []);
  assert.equal(working.view().foregroundAction?.actionId, work.actionId);
  // Once the step settles, the block runs before the script goes on.
  assert.equal(complete(working, { kind: "locked", text: "AAAA" }), "completed");
  const after = working.run().events;
  assert.ok(after.some((event) => event.kind === "say" && event.text === "Time is up"));
  assert.equal(working.view().status, "halted");

  // The password field of `password: askPassword(...)` is interrupted as the dialog is, and asks anew afterwards.
  const asking = await started(
    [
      'timer async 1 s { say "Time is up", instant\n wait 2 s }',
      'let locked = encryptText("x", password: askPassword("Code?"), publicKey: false, timeLock: false)',
      "exit",
    ].join("\n"),
  );
  const field = asking.session;
  const first = lockStep(field);
  assert.deepEqual([first.phase, first.passwordField, first.resumes], ["ask", { hint: null }, 0]);
  at(field, 1000);
  assert.equal(field.view().foregroundAction?.kind, "delay");
  at(field, 3000);
  const anewSave = field.exportSave();
  assert.equal(asking.restore(anewSave).exportSave(), anewSave);
  const anew = lockStep(field);
  assert.deepEqual(
    [anew.actionId, anew.phase, anew.passwordField, anew.resumes],
    [first.actionId, "ask", { hint: null }, 1],
  );
});

test("a lock completion must fit its call and step, and its handoff and dialog read back", async () => {
  const { session, restore } = await started(
    'let a = encryptText("x", password: "p", publicKey: false, timeLock: false)\nlet b = decryptText(a, default: null)\nexit',
  );
  const pending = session.exportSave();
  for (const payload of [
    { kind: "locked", text: "not base64!" },
    { kind: "locked", text: "AAAA", extra: 1 },
    { kind: "locked", file: "stored:1" },
    { kind: "opened", text: "x" },
    { kind: "notOpened" },
    { kind: "cancelled" },
    { kind: "submitted" },
    // A step with a written password never asks.
    { kind: "ask" },
    { kind: "failed", reason: "unreadable" },
    { kind: "failed" },
  ])
    assert.equal(complete(session, payload), "invalidPayload", JSON.stringify(payload));
  assert.equal(complete(session, { kind: "failed", reason: "unavailable" }), "completed");
  const locked = restore(pending);
  assert.equal(complete(locked, { kind: "locked", text: "AAAA" }), "completed");
  // The handoff carries the outcome and the lock.
  assert.deepEqual(locked.inspectState().state.interactionResultHandoff?.result, {
    kind: "list",
    items: ["locked", "AAAA"],
  });
  const handedOff = locked.exportSave();
  restore(handedOff);
  // The decrypt step without a password may ask; its dialog may only be submitted or cancelled.
  locked.run();
  const unlock = lockStep(locked);
  assert.deepEqual([unlock.call, unlock.phase, unlock.password], ["decryptText", "work", null]);
  const decrypting = locked.exportSave();
  // A wrong password needs a password the dialog asked for.
  assert.equal(complete(locked, { kind: "ask", notice: "wrongPassword" }), "invalidPayload");
  assert.equal(complete(locked, { kind: "ask", notice: "unreachable" }), "completed");
  assert.equal(restore(decrypting).exportSave(), decrypting);
  locked.run();
  const asking = lockStep(locked);
  assert.deepEqual([asking.phase, asking.notice], ["ask", "unreachable"]);
  for (const payload of [{ kind: "opened", text: "x" }, { kind: "notOpened" }, { kind: "ask" }])
    assert.equal(complete(locked, payload), "invalidPayload");
  const dialog = locked.exportSave();
  assert.equal(restore(dialog).exportSave(), dialog);
});

test("a lock dialog's choices fit the call's openers, and read back", async () => {
  const { session, restore } = await started(
    'let a = encryptText("x", password: "given", publicKey: false, timeLock: true)\nlet b = encryptText("y")\nexit',
  );
  const asking = lockStep(session);
  assert.deepEqual(
    [asking.phase, asking.password, asking.timeLockMs, asking.choices],
    ["ask", "given", WALL_CLOCK_MS + 7 * DAY_MS, ["timeLock"]],
  );
  // The step after the dialog takes the chosen time lock from the player's answer.
  assert.equal(complete(session, { kind: "submitted" }), "completed");
  session.run();
  const working = lockStep(session);
  assert.deepEqual(
    [working.phase, working.timeLockMs, working.choices],
    ["work", null, ["timeLock"]],
  );
  // A call that writes no opener lets the player choose each.
  assert.equal(complete(session, { kind: "locked", text: "AAAA" }), "completed");
  session.run();
  assert.deepEqual(lockStep(session).choices, ["timeLock", "password", "publicKey"]);
  const choosing = session.exportSave();
  assert.equal(restore(choosing).exportSave(), choosing);
});

test("a late time observation lets a due block interrupt a lock dialog, and the state stays valid until it runs", async () => {
  const { session, restore } = await started(
    [
      'timer async 1 s { say "Time is up", instant\n wait 2 s }',
      'let locked = encryptText("x")',
      "exit",
    ].join("\n"),
  );
  const dialog = lockStep(session);
  // Observed after the block's moment: the session waits for the block, saves, and runs it after a restore.
  session.observeTime(1500, []);
  const restored = restore(session.exportSave());
  const ran = restored.run().events;
  assert.ok(ran.some((event) => event.kind === "say" && event.text === "Time is up"));
  const running = restored.exportSave();
  assert.equal(restore(running).exportSave(), running);
  at(restored, 4000);
  assert.equal(lockStep(restored).actionId, dialog.actionId);
});

test("a lock dialog that a block interrupted counts the return, also after a block that returned at once", async () => {
  const { session, restore } = await started(
    ['timer async 1 s { say "due", instant }', 'let locked = encryptText("x")', "exit"].join("\n"),
  );
  const first = lockStep(session);
  assert.equal(first.resumes, 0);
  assert.ok(at(session, 1000).includes("due"));
  const again = lockStep(session);
  assert.deepEqual([again.actionId, again.phase, again.resumes], [first.actionId, "ask", 1]);
  const back = session.exportSave();
  assert.equal(restore(back).exportSave(), back);
});
