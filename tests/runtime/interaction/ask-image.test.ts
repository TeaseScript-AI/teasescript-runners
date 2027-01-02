import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { onFork } from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Each operation below runs on a fork of the session it is given (`onFork`), so a test may take several ways from one
// stop.

const IMAGE = "captured-media:chosen:1";
// The trusted Playroom store vouches for exactly the images it stored.
const admission = {
  holds: (reference: string, kind: "image") => kind === "image" && reference === IMAGE,
};

/**
 * `source`'s generated session run to its first stop, its events, and the restore of a save on its build; `warnings`
 * the codes the compile gives.
 */
async function started(
  source: string,
  options: FreshRuntimeOptions = {},
  warnings: readonly string[] = [],
) {
  const plan = compileValidPlan(source, {}, warnings);
  assert.equal(validateInstructionPlan(plan).valid, true);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, options);
  const { events } = session.run();
  return { session, events, restore: (text: string) => restoreGeneratedSession(build, text) };
}

function pendingImage(session: GeneratedRuntimeSession) {
  const action = session.inspectState().state.foregroundAction;
  assert.ok(
    action?.kind === "interaction" && action.ui.kind === "image",
    `expected an image request, got ${action?.kind}`,
  );
  return { ...action, ui: action.ui };
}

/** The completion of `request` on a fork of `session`, with the store's admission unless `admitted` is false. */
function completed(
  session: GeneratedRuntimeSession,
  request: Parameters<GeneratedRuntimeSession["completeAction"]>[0],
  admitted = true,
) {
  return onFork(session, (fork) =>
    fork.completeAction(request, admitted ? { capturedMedia: admission } : {}),
  );
}

function answered(session: GeneratedRuntimeSession, reference = IMAGE) {
  return completed(session, {
    actionId: pendingImage(session).actionId,
    actionKind: "interaction",
    interactionKind: "image",
    payload: { kind: "image", reference },
  });
}

function skipped(session: GeneratedRuntimeSession) {
  return completed(session, {
    actionId: pendingImage(session).actionId,
    actionKind: "interaction",
    interactionKind: "image",
    payload: { kind: "skip" },
  });
}

/** A fork of `session` run to its next stop, and that run's events. */
function ran(session: GeneratedRuntimeSession) {
  return onFork(session, (fork) => ({ outcome: null, events: fork.run().events }));
}

/** A fork of `session` run to its end, which must be its `exit`. */
function finished(session: GeneratedRuntimeSession): GeneratedRuntimeSession {
  const { session: ended } = ran(session);
  assert.equal(ended.view().status, "halted");
  return ended;
}

/** A fork of `session` that observed the scene time `nowMs`, then ran to its next stop. */
function observed(session: GeneratedRuntimeSession, nowMs: number): GeneratedRuntimeSession {
  const forked = session.fork();
  assert.equal(forked.observeTime(nowMs, []).outcome.kind, "observed");
  forked.run();
  return forked;
}

function binding(session: GeneratedRuntimeSession, name: string) {
  return session.inspectState().chain[0]?.bindings.find((candidate) => candidate.name === name)
    ?.value;
}

/** `session`'s save, read back on its build, which must save as the original. */
function restoredFrom(
  session: GeneratedRuntimeSession,
  restore: (text: string) => GeneratedRuntimeSession,
): GeneratedRuntimeSession {
  const restored = restore(session.exportSave());
  assert.equal(restored.exportSave(), session.exportSave());
  return restored;
}

test("askImage waits for the player's image, and its reference reaches the Stage and storage", async () => {
  const { session, events } = await started(
    'let picture: string = askImage("Show me your outfit.", hint: "Add an image")\nshowImage picture\nsave picture as "outfit"\nexit',
  );
  assert.equal(session.view().status, "waiting");
  // The question is said before the request opens; the hint only labels it.
  assert.deepEqual(
    events.flatMap((event) =>
      event.kind === "say"
        ? [`say ${event.text}`]
        : event.kind === "actionRequested" && event.action.kind === "interaction"
          ? ["request"]
          : [],
    ),
    ["say Show me your outfit.", "request"],
  );
  const request = pendingImage(session);
  assert.equal(request.expectedResult, "string");
  assert.deepEqual(request.ui, {
    kind: "image",
    question: "Show me your outfit.",
    hint: "Add an image",
    allowCamera: true,
    allowFile: true,
    allowSkip: false,
    types: null,
    mime: null,
    accessibleName: { kind: "localizedDefault", key: "answer" },
  });
  const completion = answered(session);
  assert.equal(completion.outcome.kind, "completed");
  // The transcript records that the player answered with an image, never its reference.
  const transcript = completion.events.find((event) => event.kind === "playerTranscript");
  assert.ok(transcript?.kind === "playerTranscript");
  assert.equal(transcript.text, "Image");
  const { state } = finished(completion.session).inspectState();
  assert.equal(state.stageImage, IMAGE);
  assert.deepEqual(state.scriptStorage, [{ key: "outfit", value: IMAGE }]);
});

test("askImage takes its message by name and its source and file options in any order", async () => {
  const { session } = await started(
    'let pick = askImage(\n  types: [".jpg", ".PNG"],\n  allowCamera: false,\n  message: "Upload an image",\n  mime: ["image/jpeg", "image/png"]\n)\nexit',
  );
  assert.deepEqual(pendingImage(session).ui, {
    kind: "image",
    question: "Upload an image",
    hint: null,
    allowCamera: false,
    allowFile: true,
    allowSkip: false,
    types: [".jpg", ".PNG"],
    mime: ["image/jpeg", "image/png"],
    accessibleName: { kind: "localizedDefault", key: "answer" },
  });
  const bare = await started("let pick = askImage()\nexit");
  assert.equal(pendingImage(bare.session).ui.question, null);
  assert.equal(pendingImage(bare.session).ui.hint, null);
  // Without a question nothing is said.
  assert.equal(
    bare.events.some((event) => event.kind === "say"),
    false,
  );
});

test("allowSkip: true lets the player skip, which answers null, and a skippable request still takes an image", async () => {
  const { session } = await started(
    'let doc = askImage("Upload your contract", allowSkip: true)\nif doc == null {\n  say "No contract, then.", instant\n}\nlet pic = askImage("Show me your setup", allowSkip: true) otherwise "none"\nlet shown = pic\nexit',
  );
  assert.equal(pendingImage(session).ui.allowSkip, true);
  const skip = skipped(session);
  assert.equal(skip.outcome.kind, "completed");
  // The transcript shows the skip control's text, as for a button.
  const transcript = skip.events.find((event) => event.kind === "playerTranscript");
  assert.ok(transcript?.kind === "playerTranscript");
  assert.equal(transcript.text, "Skip");
  const next = ran(skip.session);
  assert.equal(binding(next.session, "doc"), null);
  assert.ok(
    next.events.some((event) => event.kind === "say" && event.text === "No contract, then."),
  );
  // The second request takes an image, also when it may be skipped.
  const answeredImage = finished(answered(next.session).session);
  assert.equal(binding(answeredImage, "pic"), IMAGE);
  assert.equal(binding(answeredImage, "shown"), IMAGE);
  // `otherwise` gives its fallback for a skip.
  assert.equal(binding(finished(skipped(next.session).session), "shown"), "none");
  // `allowSkip: false` is the same as no option: a skip is not an answer.
  for (const source of [
    'let pick = askImage("Add")\nexit',
    'let pick = askImage("Add", allowSkip: false)\nexit',
  ]) {
    const waiting = await started(source);
    assert.equal(pendingImage(waiting.session).ui.allowSkip, false);
    const refused = skipped(waiting.session);
    assert.equal(refused.outcome.kind, "invalidPayload");
    assert.equal(refused.session.exportSave(), waiting.session.exportSave());
  }
});

test("askImage evaluates computed arguments once, in source order, before it asks", async () => {
  const { session } = await started(
    'let order: list[string] = []\nfunction flag(value: boolean): boolean {\n  order.add("file")\n  return value\n}\nfunction text(value: string): string {\n  order.add("message")\n  return value\n}\nfunction kinds(value: list[string]): list[string] {\n  order.add("types")\n  return value\n}\nlet pick = askImage(allowFile: flag(true), message: text("Photo ${1 + 1}"), types: kinds([".png"]), hint: "Pick")\nlet after = order\nexit',
  );
  assert.deepEqual(binding(session, "order"), {
    kind: "list",
    items: ["file", "message", "types"],
  });
  const request = pendingImage(session);
  assert.equal(request.ui.question, "Photo 2");
  assert.equal(request.ui.hint, "Pick");
  assert.deepEqual(request.ui.types, [".png"]);
  const ended = finished(answered(session).session);
  assert.equal(binding(ended, "pick"), IMAGE);
  assert.deepEqual(binding(ended, "after"), { kind: "list", items: ["file", "message", "types"] });
});

test("an invalid answer, an unvouched image, or typed text leaves the request waiting", async () => {
  const { session } = await started('let pick = askImage("Add an image")\nexit');
  const before = session.exportSave();
  const id = pendingImage(session).actionId;
  const attempts: unknown[] = [
    // A well-formed string the store does not hold, for example a package asset path.
    { kind: "image", reference: "images/coast.svg" },
    { kind: "image", reference: "" },
    { kind: "image", reference: IMAGE, extra: true },
    { kind: "submittedText", submittedText: IMAGE },
    { kind: "image" },
    IMAGE,
  ];
  for (const payload of attempts) {
    const outcome = completed(session, {
      actionId: id,
      actionKind: "interaction",
      interactionKind: "image",
      payload,
    });
    assert.equal(outcome.outcome.kind, "invalidPayload", JSON.stringify(payload));
    assert.deepEqual(outcome.events, []);
    assert.equal(outcome.session.exportSave(), before);
  }
  // Without a trusted store even its own image is not admitted.
  const unvouched = completed(
    session,
    {
      actionId: id,
      actionKind: "interaction",
      interactionKind: "image",
      payload: { kind: "image", reference: IMAGE },
    },
    false,
  );
  assert.equal(unvouched.outcome.kind, "invalidPayload");
  const wrongKind = completed(session, {
    actionId: id,
    actionKind: "interaction",
    interactionKind: "text",
    payload: { kind: "submittedText", submittedText: "photo.png" },
  });
  assert.deepEqual(wrongKind.outcome, {
    kind: "wrongActionKind",
    actionId: id,
    expectedActionKind: "interaction",
    receivedActionKind: "interaction:text",
  });
  // The request is still the same one, and a valid image completes it.
  assert.equal(answered(session).outcome.kind, "completed");
});

test("a pending image request survives a save and completes like the original", async () => {
  const { session, restore } = await started(
    'let pick = askImage(message: "Show me", hint: "Add an image", types: [".png"])\nshowImage pick\nlet done = "yes"\nexit',
  );
  const restored = restoredFrom(session, restore);
  assert.deepEqual(pendingImage(restored).ui, pendingImage(session).ui);
  const original = answered(session);
  const resumed = answered(restored);
  assert.deepEqual(resumed.events, original.events);
  const originalRun = ran(original.session);
  // The question was said before the request opened and is not said again.
  assert.equal(
    [...original.events, ...originalRun.events].some(
      (event) => event.kind === "say" && event.text === "Show me",
    ),
    false,
  );
  const resumedRun = ran(resumed.session);
  assert.equal(resumedRun.session.exportSave(), originalRun.session.exportSave());
  assert.deepEqual(resumedRun.events, originalRun.events);
  assert.equal(resumedRun.session.inspectState().state.stageImage, IMAGE);
  // A settled request also round-trips, and a repeated answer replays its settlement.
  restoredFrom(original.session, restore);
  assert.equal(
    completed(original.session, {
      actionId: pendingImage(session).actionId,
      actionKind: "interaction",
      interactionKind: "image",
      payload: { kind: "image", reference: IMAGE },
    }).outcome.kind,
    "alreadySettled",
  );
});

test("the speaker an askImage names says the question and asks, live and after a restore", async () => {
  for (const ask of [
    'askImage as vera ("Show me", hint: "Your shoes")',
    'let photo = askImage as vera prose (message: "Show me", hint: "Your shoes")\nsave photo as "photo"',
  ]) {
    const { session, events, restore } = await started(`speaker vera {}\n${ask}\nexit`);
    assert.deepEqual(
      events.flatMap((event) =>
        event.kind === "say" ? [[event.speaker?.identifier, event.text]] : [],
      ),
      [["vera", "Show me"]],
    );
    const { speakers } = session.inspectState().state;
    const asker = speakers.find(({ id }) => id === pendingImage(session).speakerId);
    assert.equal(asker?.identifier, "vera");
    const live = ran(answered(session).session);
    const resumed = ran(answered(restoredFrom(session, restore)).session);
    assert.equal(live.session.view().status, "halted");
    assert.deepEqual(resumed.events, live.events);
    assert.equal(resumed.session.exportSave(), live.session.exportSave());
  }
});

test("a skippable request keeps its skip across a save, and a skip after restore returns null", async () => {
  const { session, restore } = await started(
    'let pick = askImage("Show me", allowSkip: true)\nif pick == null {\n  say "Skipped.", instant\n}\nexit',
  );
  const restored = restoredFrom(session, restore);
  assert.equal(pendingImage(restored).ui.allowSkip, true);
  const original = skipped(session);
  const resumed = skipped(restored);
  assert.equal(resumed.outcome.kind, "completed");
  assert.deepEqual(resumed.events, original.events);
  // The skip's result waits for the script in a save too.
  restoredFrom(original.session, restore);
  const originalRun = ran(original.session);
  const resumedRun = ran(resumed.session);
  assert.equal(resumedRun.session.exportSave(), originalRun.session.exportSave());
  assert.equal(resumedRun.session.view().status, "halted");
  assert.equal(binding(resumedRun.session, "pick"), null);
  assert.ok(resumedRun.events.some((event) => event.kind === "say" && event.text === "Skipped."));
  // A repeated skip replays its settlement.
  const again = completed(original.session, {
    actionId: pendingImage(session).actionId,
    actionKind: "interaction",
    interactionKind: "image",
    payload: { kind: "skip" },
  });
  assert.equal(again.outcome.kind, "alreadySettled");
});

test("a timer expiry block may interrupt askImage, also across a save, and the same request is answered after it", async () => {
  const { session, restore } = await started(
    'let ticks = 0\ntimer async 1 s {\n  wait 1 s\n  ticks = ticks + 1\n}\nlet pick = askImage("Add an image")\nexit',
  );
  const id = pendingImage(session).actionId;
  // The expiry block waits while the request is suspended; the save keeps both.
  const interrupted = observed(session, 1500);
  assert.equal(interrupted.inspectState().state.foregroundAction?.kind, "delay");
  const late = observed(restoredFrom(interrupted, restore), 2500);
  assert.equal(binding(late, "ticks"), 1);
  assert.equal(pendingImage(late).actionId, id);
  restoredFrom(late, restore);
  assert.equal(binding(finished(answered(late).session), "pick"), IMAGE);
});

test("a permanent button's block may interrupt askImage, and the same request is answered after it", async () => {
  const { session, restore } = await started(
    'let presses = 0\nshowPermanentButton "Help" {\n  presses = presses + 1\n}\nlet pick = askImage("Add an image")\nexit',
  );
  const id = pendingImage(session).actionId;
  const pressed = session.fork();
  assert.equal(pressed.pressPermanentButton(1).outcome.kind, "pressed");
  pressed.run();
  assert.equal(binding(pressed, "presses"), 1);
  assert.equal(pendingImage(pressed).actionId, id);
  const restored = restoredFrom(pressed, restore);
  assert.equal(binding(finished(answered(restored).session), "pick"), IMAGE);
});

test("askImage is a reserved call whose arguments the compiler checks", () => {
  const diagnostics = (source: string, options: Parameters<typeof compileSource>[1] = {}) =>
    compileSource(`${source}\nexit`, options).diagnostics.map((diagnostic) => diagnostic.code);
  assert.deepEqual(diagnostics('let pick = askImage("a", "b")'), ["TSV020"]);
  assert.deepEqual(diagnostics('let pick = askImage("a", message: "b")'), ["TSV020"]);
  assert.deepEqual(diagnostics("let pick = askImage(camera: true)"), ["TSV022"]);
  // The question and the hint are text fields.
  assert.deepEqual(diagnostics('let pick = askImage(["a"])'), ["TSV040"]);
  assert.deepEqual(diagnostics('let pick = askImage("a", hint: ["b"])'), ["TSV040"]);
  assert.deepEqual(diagnostics('let pick = askImage("a", hint: "b", hint: "c")'), ["TSV023"]);
  assert.deepEqual(diagnostics('let pick = askImage(invalidMessage: "No")'), ["TSV022"]);
  assert.deepEqual(diagnostics("let pick = askImage(allowFile: 1)"), ["TSV043"]);
  assert.deepEqual(diagnostics('let pick = askImage(types: ["png"])'), ["TSV043"]);
  assert.deepEqual(diagnostics('let pick = askImage(mime: ["video/mp4"])'), ["TSV043"]);
  assert.deepEqual(diagnostics("let pick = askImage(types: [])"), ["TSV043"]);
  assert.deepEqual(diagnostics("let pick = askImage(allowCamera: false, allowFile: false)"), [
    "TSV043",
  ]);
  assert.deepEqual(diagnostics("let pick: string = askImage()"), []);
  // A request that may be skipped answers `string?`, so its answer needs a check or a fallback.
  assert.deepEqual(diagnostics("let pick: string = askImage(allowSkip: false)"), []);
  assert.deepEqual(diagnostics("let pick: string = askImage(allowSkip: true)"), ["TSV041"]);
  assert.deepEqual(diagnostics("let pick = askImage(allowSkip: true)\nlet size = pick.length"), [
    "TSV043",
  ]);
  assert.deepEqual(
    diagnostics('let pick: string = askImage(allowSkip: (true)) otherwise "none"'),
    [],
  );
  assert.deepEqual(
    diagnostics("let pick = askImage(allowSkip: true)\nif pick != null {\n  showImage pick\n}"),
    [],
  );
  // A computed `allowSkip:` may be true, so the answer may be `null`.
  assert.deepEqual(
    diagnostics("let skip = chance(50)\nlet pick: string = askImage(allowSkip: skip)"),
    ["TSV041"],
  );
  assert.deepEqual(
    diagnostics("let skip = chance(50)\nlet pick: string? = askImage(allowSkip: skip)"),
    [],
  );
  assert.deepEqual(diagnostics('let pick = askImage(allowSkip: "yes")'), ["TSV043"]);
  assert.deepEqual(diagnostics("let pick: integer = askImage()"), ["TSV041"]);
  assert.deepEqual(diagnostics("let ask = askImage"), ["TSV028"]);
  assert.deepEqual(diagnostics("function frame(pick = askImage()) {\n}"), ["TSV032"]);
  assert.ok(diagnostics("let askImage = 1").length > 0);
  assert.ok(diagnostics("let pick = askImage()", { builtins: ["askImage"] }).length > 0);
});

test("a computed source or filter that the request cannot use fails before it asks", async () => {
  const cases: readonly [SerializableRuntimeValue, RegExp][] = [
    [
      { kind: "list", items: ["png"] },
      /types:\) takes file extensions such as "\.png", not 'png'/u,
    ],
    [{ kind: "list", items: [".png", 3] }, /types:\) takes texts such as "\.png", but it holds/u],
    [{ kind: "list", items: [] }, /types:\) needs at least one extension/u],
    [".png", /types:\) takes a list of file extensions/u],
    // A filter too long for an interaction fails at the interaction text limit, however long it is.
    // 150,000 entries overflow a spread of them into one call, which the limit check must not do (20,000 do not).
    [
      { kind: "list", items: Array(150_000).fill(".png") },
      /adds up to more than 65,536 bytes of UTF-8/u,
    ],
  ];
  for (const [stored, message] of cases) {
    const { session } = await started(
      'let kinds = load "" + "kinds", default: null\nlet pick = askImage(types: kinds)\nexit',
      { scriptStorage: [{ key: "kinds", value: stored }] },
      // (V30 §13: a value of unknown type, also one null through its own default, is checked when it runs)
      ["TSV078"],
    );
    const { status, failure } = session.view();
    assert.equal(status, "failed", JSON.stringify(stored));
    assert.equal(failure?.code, "TSR052");
    assert.match(failure?.message ?? "", message);
  }
  const { session } = await started(
    'let off = load "" + "off", default: null\nlet pick = askImage(allowCamera: off, allowFile: off)\nexit',
    { scriptStorage: [{ key: "off", value: false }] },
    ["TSV078", "TSV078"],
  );
  assert.equal(session.view().status, "failed");
  assert.match(
    session.view().failure?.message ?? "",
    /needs allowCamera: or allowFile: to be true/u,
  );
  const skip = async (value: SerializableRuntimeValue) =>
    (
      await started(
        'let skip = load "" + "skip", default: null\nlet pick = askImage(allowSkip: skip)\nexit',
        { scriptStorage: [{ key: "skip", value }] },
        ["TSV078"],
      )
    ).session;
  assert.equal(pendingImage(await skip(true)).ui.allowSkip, true);
  const notBoolean = (await skip("yes")).view().failure;
  assert.equal(notBoolean?.code, "TSR052");
  assert.match(notBoolean?.message ?? "", /askImage\(allowSkip:\) takes true or false, not/u);
});

test("an external plan cannot call askImage as an ordinary function", () => {
  const plan = compileValidPlan('let pick = random()\nshowImage "a"\nexit');
  const forged = JSON.parse(JSON.stringify(plan));
  const declare = forged.instructions.find(
    (instruction: { kind: string }) => instruction.kind === "declareBinding",
  );
  declare.value.callee.name = "askImage";
  declare.value.arguments = [];
  assert.equal(validateInstructionPlan(forged).valid, false);
});
