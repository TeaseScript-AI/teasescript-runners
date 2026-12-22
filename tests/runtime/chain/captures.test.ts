import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";

import type { CapturedMediaAdmission } from "../../../src/runtime/actions/capture.js";
import { type GeneratedBuild, loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { ActionCompletionOptions } from "../../../src/runtime/operations/complete-action.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  type ExpectedTrace,
  expectedTest,
  fieldOf,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import type { PlayStep } from "../../helpers/expected-play/trace.js";
import type { PlayPolicy } from "../../helpers/generated-play/play.js";
import {
  type WaitingFixture,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";
// Photos and the camera view in a session of generated code, played as their rows state over the `capture` fixtures
// in `tests/helpers/generated-waiting/modules/`: each played plainly and saved, restored and forked at every stop, with
// answers that give both a photo and an unavailable camera.

const test = expectedTest(import.meta.url);
const FRESH: FreshRuntimeOptions = { seed: 7 };

/**
 * A fixture's plays, one per row and labelled by `policies` (a record run's `Play` policy), each ending as `ended`:
 * plainly, and saved, restored and forked at every stop; `fixture-plays.test.ts` plays the first of `capture` and
 * `capture-function`.
 */
async function plays(
  name: string,
  ended: string,
  policies: readonly PlayPolicy[],
  fresh: FreshRuntimeOptions = FRESH,
): Promise<void> {
  for (const play of policies) {
    const played = await playFixture(name, {
      fresh,
      record: { policy: play, answers: 20 },
      continued: true,
    });
    assert.equal(played.ending, ended, `${name} ${JSON.stringify(play)}`);
  }
}

test("captures into a variable, a global with tags and a statement, and the camera view shown, moved and hidden, play as their rows state", async () => {
  await plays("capture", "halted", ["last"]);
  // A session that starts with stored files keeps them beside the photos.
  await plays("capture", "halted", ["first"], { ...FRESH, storedFiles: ["file:kept", "photo:zz"] });
});

test("a photo taken in a function and in each round of a loop with tags a variable holds plays as its rows state", async () => {
  await plays("capture-function", "halted", ["last"]);
});

test("a store through a prepared reference held across a capture's await plays as its rows state", async () => {
  await plays("capture-reference", "halted", ["first", "last"]);
});

test("conflicting tags fail at their span before the capture is requested, and the fault is saved", async () => {
  await plays("capture-fault", "failed", ["first", "last"]);
});

/** A host that vouches for every image reference starting `photo:`. */
const ADMISSION: CapturedMediaAdmission = {
  holds: (reference, kind) => kind === "image" && reference.startsWith("photo:"),
};
const ADMITTED: ActionCompletionOptions = { capturedMedia: ADMISSION };

/** A session of generated code of `fixture`, run to its first stop. */
function started(fixture: WaitingFixture): {
  readonly build: GeneratedBuild<GeneratedLibrary>;
  readonly generated: GeneratedRuntimeSession;
} {
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const generated = createFreshGeneratedSession(build, FRESH);
  generated.run();
  return { build, generated };
}

/** A completion of the session's capture with `payload`. */
function captured(session: GeneratedRuntimeSession, payload: unknown) {
  const action = session.view().foregroundAction;
  assert.equal(action?.kind, "capture");
  return { actionId: action.actionId, actionKind: "capture", payload };
}

/** A photo's payload. */
const photo = (reference: string) => ({ kind: "captured", media: { kind: "image", reference } });

/**
 * A play's completion of the capture it waits on with `payload`, the host admitting its own references (`test-`) of
 * `kinds`, or no admission given (`null`).
 */
function capture(payload: unknown, kinds: readonly string[] | null = ["image"]): PlayStep {
  return (before) => {
    const action = fieldOf(before.at(-1)?.state, "foregroundAction");
    assert.equal(fieldOf(action, "kind"), "capture");
    return {
      kind: "completeAction",
      request: { actionId: fieldOf(action, "actionId"), actionKind: "capture", payload },
      admission: kinds,
    };
  };
}

const run: PlayStep = { kind: "run" };

/** Each operation's outcome kind in `played`, `null` for a run's. */
const outcomes = (played: ExpectedTrace) =>
  played.operations.map(({ outcome }) => fieldOf(outcome, "kind") ?? null);

test("a capture's completion gives its row's outcome for each payload and admission, and a repeat replays after a restore and on a fork", async () => {
  const played = await playFixture("capture", {
    fresh: FRESH,
    operations: [
      run,
      // Refused: a photo without an admission, a reference the host does not hold, a photo of another kind, a photo
      // without media, an unknown reason, no payload.
      capture(photo("test-photo-1"), null),
      capture(photo("file:1")),
      capture({ kind: "captured", media: { kind: "audio", reference: "test-photo-1" } }),
      capture({ kind: "captured" }),
      capture({ kind: "unavailable", reason: "lost" }),
      capture(null),
      capture(photo("test-photo-1")),
      // A repeat of the first photo's completion, also on the restored session and on forks at its stop.
      {
        kind: "completeAction",
        request: { actionId: 1, actionKind: "capture", payload: photo("test-photo-1") },
        admission: ["image"],
      },
      run,
      capture(photo("test-photo-2")),
      run,
      // A photo already in the image catalog is taken again by a capture without tags.
      capture(photo("test-photo-2")),
      run,
    ],
    continued: true,
  });
  const refused = Array.from({ length: 6 }, () => "invalidPayload");
  assert.deepEqual(outcomes(played), [
    null,
    ...refused,
    "completed",
    "alreadySettled",
    null,
    "completed",
    null,
    "completed",
    null,
  ]);
  assert.equal(played.ending, "halted");
  const { generated } = started(await waitingFixture("capture"));
  // An admission without `holds` is refused before anything changes.
  const before = generated.inspectState();
  const bad = {
    // EVIDENCE: fixture: an admission without `holds`, which the session refuses when it checks it.
    capturedMedia: {} as CapturedMediaAdmission,
  };
  assert.throws(
    () => generated.completeAction(captured(generated, photo("photo:1")), bad),
    /capturedMedia must have a holds\(reference, kind\) method/,
  );
  // An answer is not traced: a trace option is refused by name, before anything changes.
  for (const [option, given] of [
    ["debugTrace", { debugTrace: generated.view() }],
    ["instructionTrace", { instructionTrace: true }],
  ] as const)
    assert.throws(
      () =>
        generated.completeAction(
          captured(generated, photo("photo:1")),
          // EVIDENCE: fixture: a trace option the session refuses by name before it reads its value.
          given as Parameters<GeneratedRuntimeSession["completeAction"]>[1],
        ),
      new RegExp(`takes no ${option}`),
    );
  assert.deepEqual(generated.inspectState(), before);
});

test("a tagged photo already in the image catalog is refused, and another one is taken, as its row states", async () => {
  const played = await playFixture("capture-function", {
    fresh: FRESH,
    operations: [
      run,
      capture(photo("test-photo-1")),
      run,
      capture(photo("test-photo-9")),
      run,
      capture(photo("test-photo-9")),
      capture(photo("test-photo-10")),
    ],
    continued: true,
  });
  assert.deepEqual(outcomes(played).slice(1), [
    "completed",
    null,
    "completed",
    null,
    "invalidPayload",
    "completed",
  ]);
  assert.deepEqual(fieldOf(played.operations.at(-1)?.state, "capturedImages"), [
    { reference: "test-photo-9", tags: [{ name: "round", value: null }] },
    { reference: "test-photo-10", tags: [{ name: "round", value: null }] },
  ]);
});
test("a capture's constant names its own await and its tags exactly when it has them: anything else is a defect that ends the session", async () => {
  const fixture = await waitingFixture("capture-fault");
  type Call = Parameters<GeneratedLibrary["capture"]>;
  for (const [change, message] of [
    [
      (call: Call): Call => [{ ...call[0], resume: testPlace(9) }, call[1]],
      /names the resume place 9, not its own await/,
    ],
    [(call: Call): Call => [...call, "extra"], /takes no tags, given 1 operands/],
    [
      (call: Call): Call => (call[0].tags === null ? call : [call[0], call[1]]),
      /takes its tags, given 0 operands/,
    ],
  ] as const) {
    const build = loadBuild(fixture.plan, fixture.table, (rt: GeneratedLibrary) =>
      fixture.program({ ...rt, capture: (...call) => rt.capture(...change(call)) }),
    );
    const running = createFreshGeneratedSession(build, FRESH);
    assert.throws(() => {
      for (let turn = 0; turn < 3; turn += 1) {
        running.run();
        running.completeAction(captured(running, photo(`photo:${turn}`)), ADMITTED);
      }
    }, message);
    assert.throws(() => running.view(), /ended when one of its operations threw/);
  }
});
test("a save holds a pending capture, its settlement, its handoff and the photos in today's records", async () => {
  const fixture = await waitingFixture("capture");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const running = createFreshGeneratedSession(build, { ...FRESH, storedFiles: ["file:kept"] });
  running.run();
  running.completeAction(captured(running, photo("photo:1")), ADMITTED);
  running.run();
  const pending = running.exportSave();
  const tags = [
    { name: "bedroom", value: null },
    { name: "punishment", value: 4 },
  ];
  assert.deepEqual(JSON.parse(pending).state.foregroundAction, {
    kind: "capture",
    capture: "photo",
    tags,
    actionId: 2,
    place: 19,
    createdAtMs: 0,
    requestEventSequence: 4,
  });
  running.completeAction(captured(running, photo("photo:2")), ADMITTED);
  const settled = running.exportSave();
  const state = JSON.parse(settled).state;
  assert.deepEqual(
    [state.lastSettlement, state.interactionResultHandoff, state.capturedImages, state.storedFiles],
    [
      {
        actionId: 2,
        actionKind: "capture",
        capture: "photo",
        settlementKind: "completed",
        place: 19,
        requestEventSequence: 4,
        warningEventSequence: null,
        completionEventSequence: 5,
        completedAtMs: 0,
        result: "photo:2",
        unavailableReason: null,
      },
      { actionKind: "capture", actionId: 2, place: 19, result: "photo:2" },
      [{ reference: "photo:2", tags }],
      ["file:kept", "photo:1", "photo:2"],
    ],
  );
  assert.equal(restoreGeneratedSession(build, settled).exportSave(), settled);
});

// Its play, plainly and restored at each stop, is its row in `expected/fixtures.json`.
test("the camera view as a value is held through a save, shown in a say, and its placement read and stored: a hidden view warns and stays", async () => {
  const fixture = await waitingFixture("camera-view", ["TSV043", "TSV043"]);
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const running = createFreshGeneratedSession(build, FRESH);
  running.run();
  const save = JSON.parse(running.exportSave());
  assert.deepEqual(save.state.activations[0].bindings, [
    { name: "v", value: { kind: "cameraView" } },
  ]);
  const action = running.view().foregroundAction;
  assert.ok(action?.kind === "delay");
  running.observeTime(action.deadlineMs);
  const { events } = restoreGeneratedSession(build, running.exportSave()).run();
  assert.deepEqual(
    events.flatMap((event) =>
      event.kind === "say"
        ? [event.text]
        : event.kind === "developerWarning"
          ? [`${event.code} ${event.message}`]
          : [],
    ),
    [
      "<camera window>",
      "stage",
      "TSW010 This camera view is hidden, so its placement does not change. Show it with showCamera first.",
      "<camera, hidden>",
    ],
  );
});

test("tag queries find the photos captures add to the image catalog, through saves and restores, as their rows state", async () => {
  await plays("capture-tags", "halted", ["first"]);
  // Without a photo no image matches the pick, which fails.
  await plays("capture-tags", "failed", ["last"]);
  const played = await playFixture("capture-tags", {
    fresh: FRESH,
    operations: [run, capture(photo("test-photo-b")), run, capture(photo("test-photo-h")), run],
    continued: true,
  });
  const last = played.operations.at(-1)!;
  assert.deepEqual(
    (Array.isArray(last.events) ? last.events : []).flatMap((event) =>
      fieldOf(event, "kind") === "say" ? [fieldOf(event, "text")] : [],
    ),
    ['["test-photo-b"]'],
  );
  assert.deepEqual([fieldOf(last.state, "stageImage"), played.ending], ["test-photo-b", "halted"]);
});
