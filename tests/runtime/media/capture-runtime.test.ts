import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { freshPlay } from "../../helpers/runtime/emitted-play.js";
import { Session } from "./media-session.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const PHOTO = "captured-media:photo:1";
// The trusted Playroom store vouches for exactly the photos it captured.
const admission = {
  holds: (reference: string, kind: "image") => kind === "image" && reference === PHOTO,
};

/** `source`'s generated session run to its first stop, its events, and the restore of a save on its build. */
async function started(source: string) {
  const { session, restore } = await freshPlay(source);
  const { events } = session.run();
  return { session, events, restore };
}

function pendingCapture(session: GeneratedRuntimeSession) {
  const action = session.view().foregroundAction;
  assert.ok(
    action !== null && action.kind === "capture",
    `expected a capture, got ${action?.kind}`,
  );
  return action;
}

function captured(session: GeneratedRuntimeSession, reference = PHOTO) {
  return session.completeAction(
    {
      actionId: pendingCapture(session).actionId,
      actionKind: "capture",
      payload: { kind: "captured", media: { kind: "image", reference } },
    },
    { capturedMedia: admission },
  );
}

function unavailable(session: GeneratedRuntimeSession, reason: string) {
  return session.completeAction({
    actionId: pendingCapture(session).actionId,
    actionKind: "capture",
    payload: { kind: "unavailable", reason },
  });
}

function binding(session: GeneratedRuntimeSession, name: string) {
  return session.inspectState().chain[0]?.bindings.find((candidate) => candidate.name === name)
    ?.value;
}

/** Whether `session` waits at the wait of 1 ms that each script here has before its exit. */
const beforeExit = (session: GeneratedRuntimeSession) =>
  session.view().foregroundAction?.kind === "delay";

const kinds = (events: readonly GeneratedEvent[]) => events.map((event) => event.kind);

test("takePhoto() waits for the Playroom and its captured reference reaches the Stage", async () => {
  const { session, events } = await started(
    "let photo: string? = takePhoto()\nif photo != null {\n  showImage photo\n}\nwait 1 ms\nexit",
  );
  assert.equal(session.view().status, "waiting");
  assert.deepEqual(kinds(events), ["actionRequested"]);
  const completion = captured(session);
  assert.equal(completion.outcome.kind, "completed");
  // A capture is silent: no transcript, no warning.
  assert.deepEqual(kinds(completion.events), ["actionCompleted"]);
  session.run();
  assert.ok(beforeExit(session));
  assert.equal(session.inspectState().state.stageImage, PHOTO);
});

test("an unavailable camera yields null with a developer warning and the script continues", async () => {
  for (const reason of [
    "unconfigured",
    "denied",
    "notFound",
    "busy",
    "unsupported",
    "revoked",
    "failed",
  ]) {
    const { session } = await started(
      'let photo = takePhoto()\nlet seen = photo == null\nshowImage "images/fallback.svg"\nwait 1 ms\nexit',
    );
    const completion = unavailable(session, reason);
    assert.equal(completion.outcome.kind, "completed", reason);
    const warning = completion.events.find((event) => event.kind === "developerWarning");
    assert.ok(warning?.kind === "developerWarning" && warning.code === "TSW015", reason);
    assert.match(warning.message, /takePhoto\(\) returned null/u);
    session.run();
    assert.ok(beforeExit(session), reason);
    assert.equal(binding(session, "seen"), true, reason);
  }
});

test("only a reference the trusted store holds becomes a captured photo", async () => {
  const { session } = await started("let photo = takePhoto()\nexit");
  const before = session.inspectState();
  const id = pendingCapture(session).actionId;
  const attempts: unknown[] = [
    // A well-formed string the store does not hold, for example a package asset path.
    { kind: "captured", media: { kind: "image", reference: "images/coast.svg" } },
    { kind: "captured", media: { kind: "video", reference: PHOTO } },
    { kind: "captured", media: { kind: "image", reference: "" } },
    { kind: "captured", media: { kind: "image", reference: PHOTO, extra: true } },
    { kind: "captured", media: PHOTO },
    { kind: "unavailable", reason: "lost" },
    { kind: "unavailable" },
    PHOTO,
  ];
  for (const payload of attempts) {
    const outcome = session.completeAction(
      { actionId: id, actionKind: "capture", payload },
      { capturedMedia: admission },
    );
    assert.equal(outcome.outcome.kind, "invalidPayload", JSON.stringify(payload));
    assert.deepEqual(outcome.events, []);
    assert.deepEqual(session.inspectState(), before);
  }
  // Without a trusted store even its own reference is not admitted.
  const unvouched = session.completeAction({
    actionId: id,
    actionKind: "capture",
    payload: { kind: "captured", media: { kind: "image", reference: PHOTO } },
  });
  assert.equal(unvouched.outcome.kind, "invalidPayload");
  const wrongKind = session.completeAction({
    actionId: id,
    actionKind: "interaction",
    interactionKind: "text",
    payload: { kind: "text", text: PHOTO },
  });
  assert.deepEqual(wrongKind.outcome, {
    kind: "wrongActionKind",
    actionId: id,
    expectedActionKind: "capture",
    receivedActionKind: "interaction",
  });
  assert.deepEqual(session.inspectState(), before);
});

test("a repeated completion replays its settlement instead of capturing twice", async () => {
  const { session } = await started("let photo = takePhoto()\nlet again = takePhoto()\nexit");
  const request = {
    actionId: pendingCapture(session).actionId,
    actionKind: "capture",
    payload: { kind: "unavailable", reason: "denied" },
  };
  session.completeAction(request);
  const replay = session.completeAction(request);
  assert.equal(replay.outcome.kind, "alreadySettled");
  assert.deepEqual(replay.events, []);
  session.run();
  captured(session);
  session.run();
  assert.equal(session.completeAction(request).outcome.kind, "staleAction");
});

test("a pending capture survives a save and completes like the original", async () => {
  const { session, restore } = await started(
    'let photo = takePhoto()\nshowImage photo\nlet done = "yes"\nwait 1 ms\nexit',
  );
  const restored = restore(session.exportSave());
  assert.deepEqual(restored.inspectState(), session.inspectState());
  const original = [...captured(session).events, ...session.run().events];
  const resumed = [...captured(restored).events, ...restored.run().events];
  assert.deepEqual(restored.inspectState(), session.inspectState());
  assert.deepEqual(resumed, original);
  assert.equal(restored.inspectState().state.stageImage, PHOTO);
  // A settled capture also reads back, with its replayable settlement.
  const { session: settled, restore: again } = await started(
    "let photo = takePhoto()\nshowImage photo\nexit",
  );
  unavailable(settled, "busy");
  const text = settled.exportSave();
  assert.equal(again(text).exportSave(), text);
});

test("captures keep source order inside expressions and as discarded statements", async () => {
  const { session } = await started(
    "takePhoto()\nlet pair = [takePhoto(), takePhoto()]\nlet first = pair[0]\nlet second = pair[1]\nwait 1 ms\nexit",
  );
  unavailable(session, "denied");
  session.run();
  captured(session);
  session.run();
  unavailable(session, "busy");
  session.run();
  assert.ok(beforeExit(session));
  assert.equal(binding(session, "first"), PHOTO);
  assert.equal(binding(session, "second"), null);
});

test("a timer expiry block waits until a pending capture settles", async () => {
  const { session } = await started(
    "let fired = false\ntimer async 1 s {\n  fired = true\n}\nlet photo = takePhoto()\nwait 5 s\nexit",
  );
  session.observeTime(2000, []);
  assert.equal(session.view().foregroundAction?.kind, "capture");
  assert.equal(binding(session, "fired"), false);
  const completion = unavailable(session, "denied");
  assert.equal(completion.outcome.kind, "completed");
  session.run();
  assert.equal(binding(session, "fired"), true);
});

test("takePhoto() is a reserved call, not a value, argument-taking call, or host builtin", () => {
  const diagnostics = (source: string, options: Parameters<typeof compileSource>[1] = {}) =>
    compileSource(source, options).diagnostics.map((diagnostic) => diagnostic.code);
  assert.deepEqual(diagnostics("let photo = takePhoto(1)"), ["TSV020"]);
  assert.deepEqual(diagnostics("let take = takePhoto"), ["TSV028"]);
  assert.deepEqual(diagnostics("function frame(photo = takePhoto()) {\n}"), ["TSV032"]);
  assert.ok(diagnostics("let takePhoto = 1").length > 0);
  assert.ok(diagnostics("let photo = takePhoto()", { builtins: ["takePhoto"] }).length > 0);
});

test("an external plan cannot call takePhoto() as an ordinary function", () => {
  const plan = compileValidPlan('let photo = random()\nshowImage "a"\nexit');
  const forged = JSON.parse(JSON.stringify(plan));
  const declare = forged.instructions.find(
    (instruction: { kind: string }) => instruction.kind === "declareBinding",
  );
  declare.value.callee.name = "takePhoto";
  declare.value.arguments = [];
  assert.equal(validateInstructionPlan(forged).valid, false);
});

test("a capture after a paced say starts only when the say's reading time ends", async () => {
  for (const answer of ["captured", "unavailable"] as const) {
    const paced = await Session.of(
      'say "hi"\nlet photo = takePhoto()\nshowImage photo\nwait 1 ms\nexit',
      { pacing: true },
    );
    const { session } = paced;
    const gate = session.view().foregroundAction;
    assert.equal(gate?.kind, "chatPacingGate", "the script waits for the message's reading time");
    const skipped = session.completeAction({
      actionId: gate!.actionId,
      actionKind: "chatPacingGate",
      payload: { kind: "skip" },
    });
    assert.equal(skipped.outcome.kind, "completed", answer);
    session.run();
    pendingCapture(session);
    const text = session.exportSave();
    assert.equal(paced.restored().exportSave(), text, answer);
    const settled = answer === "captured" ? captured(session) : unavailable(session, "denied");
    assert.equal(settled.outcome.kind, "completed", answer);
    session.run();
    assert.ok(beforeExit(session), `${answer}: the script goes on to its exit`);
    assert.equal(
      session.inspectState().state.stageImage,
      answer === "captured" ? PHOTO : null,
      answer,
    );
  }
});
