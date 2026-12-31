import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { ProjectImageFile } from "../../../src/image-catalog.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const images: readonly ProjectImageFile[] = [
  { path: "images/bedroom.jpg", keywords: ["bedroom"] },
  { path: "images/hall.jpg", keywords: ["hall"] },
];
const PHOTO = "captured-media:photo:1";
const OTHER = "captured-media:photo:2";
// The trusted Playroom store vouches for exactly the photos it captured.
const admission = {
  holds: (reference: string, kind: "image") =>
    kind === "image" && (reference === PHOTO || reference === OTHER),
};

/** `plan`'s generated session, not yet run, and the restore of a save on its build. */
async function opened(plan: InstructionPlan) {
  const build = await loadPlay(plan, generateJavaScript(plan));
  return {
    session: createFreshGeneratedSession(build, {}),
    restore: (text: string) => restoreGeneratedSession(build, text),
  };
}

/** `source`, knowing the package's images, with the `warnings` V30 gives it, run to its first stop. */
async function started(source: string, warnings: readonly string[] = []) {
  const plan = compileValidPlan(source, { images }, warnings);
  assert.equal(validateInstructionPlan(plan).valid, true);
  const { session, restore } = await opened(plan);
  const { events } = session.run();
  return { session, events, restore };
}

function pendingCapture(session: GeneratedRuntimeSession) {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "capture", `expected a capture, got ${action?.kind}`);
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

function binding(session: GeneratedRuntimeSession, name: string) {
  return session.inspectState().chain[0]?.bindings.find((candidate) => candidate.name === name)
    ?.value;
}

const capturedImages = (session: GeneratedRuntimeSession) =>
  session.inspectState().state.capturedImages;

test("a photo taken with tags joins the image catalog, and tag queries find it after the package images", async () => {
  const { session } = await started(
    [
      "let level = 3",
      'let photo = takePhoto(tags: ["Bedroom", "punishment: ${level}", "bedroom"])',
      'let found = findImages(where: "bedroom")',
      'let strict = findImages(where: "punishment" >= 3)',
      'showImage tagged "punishment" > 2',
      "wait 1 ms",
      "exit",
    ].join("\n"),
  );
  // The tag expressions run before the capture is requested, whose tags hold each name once, in name order.
  assert.deepEqual(pendingCapture(session).tags, [
    { name: "bedroom", value: null },
    { name: "punishment", value: 3 },
  ]);
  const completion = captured(session);
  assert.equal(completion.outcome.kind, "completed");
  assert.deepEqual(capturedImages(session), [
    {
      reference: PHOTO,
      tags: [
        { name: "bedroom", value: null },
        { name: "punishment", value: 3 },
      ],
    },
  ]);
  session.run();
  assert.deepEqual(binding(session, "found"), {
    kind: "list",
    items: ["images/bedroom.jpg", PHOTO],
  });
  assert.deepEqual(binding(session, "strict"), { kind: "list", items: [PHOTO] });
  assert.equal(session.inspectState().state.stageImage, PHOTO);
});

test("a photo without tags, or no photo, stays out of the catalog", async () => {
  for (const [source, complete] of [
    ["let photo = takePhoto()\nlet all = findImages()\nwait 1 ms\nexit", "captured"],
    [
      'let photo = takePhoto(tags: ["bedroom"])\nlet all = findImages()\nwait 1 ms\nexit',
      "unavailable",
    ],
  ] as const) {
    const { session } = await started(source);
    if (complete === "captured") captured(session);
    else
      session.completeAction({
        actionId: pendingCapture(session).actionId,
        actionKind: "capture",
        payload: { kind: "unavailable", reason: "denied" },
      });
    assert.deepEqual(capturedImages(session), [], source);
    session.run();
    assert.deepEqual(
      binding(session, "all"),
      { kind: "list", items: ["images/bedroom.jpg", "images/hall.jpg"] },
      source,
    );
  }
});

test("tags that are not tags fail before the capture is requested", async () => {
  for (const [source, message, warnings] of [
    [
      'let names = load "names", default: ["Bed Room"]\nlet photo = takePhoto(tags: names)\nexit',
      /^'Bed Room' is not a tag: /u,
      [],
    ],
    [
      'let names = load "names", default: ["level: 1", "level: 2"]\nlet photo = takePhoto(tags: names)\nexit',
      /^The tag 'level' has two different numbers, 1 and 2\./u,
      [],
    ],
    [
      // (a computed key's value is outside data, checked as the capture starts: V30 §13's warning)
      'let names = load "na" + "mes", default: "bedroom"\nlet photo = takePhoto(tags: names)\nexit',
      /takes a list of tags/u,
      ["TSV078"],
    ],
  ] as const) {
    const { session, events } = await started(source, warnings);
    const { status, failure, foregroundAction } = session.view();
    assert.equal(status, "failed", source);
    assert.equal(failure?.code, "TSR083", source);
    assert.match(failure!.message, message, source);
    assert.equal(foregroundAction, null, source);
    assert.ok(!events.some((event) => event.kind === "actionRequested"), source);
  }
});

test("written tags and the tags argument are checked at compile time", () => {
  const errors = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => [
      diagnostic.code,
      diagnostic.message,
    ]);
  assert.deepEqual(errors('let photo = takePhoto(tags: ["Bed Room"])'), [
    [
      "TST005",
      `'Bed Room' is not a tag: use lowercase letters a–z, digits, and hyphens, with an optional number, such as "punishment: 4".`,
    ],
  ]);
  assert.deepEqual(errors('let photo = takePhoto(tags: ["level: 1", "level: 2"])'), [
    ["TST004", "The tag 'level' has two different numbers, 1 and 2. Keep one, such as 'level: 1'."],
  ]);
  assert.deepEqual(
    errors('let photo = takePhoto(tags: "bedroom")').map(([code]) => code),
    ["TSV043"],
  );
  assert.deepEqual(errors('let photo = takePhoto("bedroom")'), [
    [
      "TSV020",
      `takePhoto() takes no arguments without a name, received 1. Name its tags, as in 'takePhoto(tags: ["bedroom"])'.`,
    ],
  ]);
  assert.deepEqual(errors('let photo = takePhoto(labels: ["a"])'), [
    ["TSV022", "takePhoto() has no parameter 'labels'. Its only named argument is 'tags:'."],
  ]);
});

test("a pending capture keeps its tags across a restore, and a repeated completion adds no second entry", async () => {
  const { session, restore } = await started(
    [
      'function tag { wait 1 ms\nreturn "corner" }',
      'let photo = takePhoto(tags: [tag(), "punishment: 2"])',
      'let found = findImages(where: "corner")',
      "wait 1 ms",
      "exit",
    ].join("\n"),
  );
  // The tag call waits; restoring there and continuing still captures with both tags.
  const delay = session.view().foregroundAction;
  assert.equal(delay?.kind, "delay");
  const resumed = restore(session.exportSave());
  resumed.observeTime(delay.deadlineMs, []);
  resumed.run();
  assert.deepEqual(pendingCapture(resumed).tags, [
    { name: "corner", value: null },
    { name: "punishment", value: 2 },
  ]);

  const restored = restore(resumed.exportSave());
  const request = {
    actionId: pendingCapture(restored).actionId,
    actionKind: "capture",
    payload: { kind: "captured", media: { kind: "image", reference: PHOTO } },
  };
  assert.equal(captured(restored).outcome.kind, "completed");
  assert.equal(
    restored.completeAction(request, { capturedMedia: admission }).outcome.kind,
    "alreadySettled",
  );
  assert.equal(capturedImages(restored).length, 1);
  restored.run();
  assert.deepEqual(binding(restored, "found"), { kind: "list", items: [PHOTO] });
});

test("a second photo with a reference already in the catalog is rejected", async () => {
  const { session } = await started(
    'let first = takePhoto(tags: ["a"])\nlet second = takePhoto(tags: ["b"])\nexit',
  );
  captured(session);
  session.run();
  const waiting = session.inspectState();
  const repeated = captured(session, PHOTO);
  assert.equal(repeated.outcome.kind, "invalidPayload");
  assert.deepEqual(session.inspectState(), waiting);
  captured(session, OTHER);
  assert.equal(capturedImages(session).length, 2);
});

test("a project that takes tagged photos cannot prove a pick empty at compile time", () => {
  const pick = { path: "main.tease", source: 'showImage tagged "selfie"\nexit' };
  assert.deepEqual(
    compileProject([pick], { images }).diagnostics.map((diagnostic) => diagnostic.code),
    ["TST002"],
  );
  const result = compileProject(
    [
      pick,
      {
        path: "camera.tease",
        source: 'let ok = askBoolean(message: "${takePhoto(tags: ["selfie"]) == null}")\nexit',
      },
    ],
    { images },
  );
  // Only that nothing starts camera.tease here.
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    [["camera.tease", "TSV065"]],
  );
});

test("a photo taken with tags in a called file is in the catalog after the call returns", async () => {
  const result = compileProject(
    [
      {
        path: "main.tease",
        source: 'call "camera.tease"\nlet found = findImages(where: "selfie")\nwait 1 ms\nexit',
      },
      { path: "camera.tease", source: 'let photo = takePhoto(tags: ["selfie"])\nend' },
    ],
    { images },
  );
  assert.deepEqual(result.diagnostics, []);
  const { session } = await opened(result.plan!);
  session.run();
  assert.deepEqual(pendingCapture(session).tags, [{ name: "selfie", value: null }]);
  captured(session);
  session.run();
  assert.deepEqual(binding(session, "found"), { kind: "list", items: [PHOTO] });
});
