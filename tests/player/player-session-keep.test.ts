import assert from "node:assert/strict";
import baseTest from "node:test";
import type { KeptSessionUpdate } from "../../player/persistence/kept-sessions.js";
import {
  keptSession,
  memoryKeptRoomStore,
  memoryKeptSessionStore,
} from "../../player/persistence/kept-sessions.js";
import {
  draftPlayerRuntimeImport as rawDraftPlayerRuntimeImport,
  submitPlayerRuntimeComposer as rawSubmitPlayerRuntimeComposer,
} from "../../player/runtime/runtime-adapter.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import {
  activePlayerRuntimeInteraction,
  playerRuntimeForeground,
} from "../../player/runtime/runtime-view.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type { InstructionPlan } from "../../src/index.js";
import { INSTRUCTION_PLAN_VERSION } from "../../src/plan/model.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint.js";
import { GENERATOR_VERSION } from "../../src/compiler/javascript/model.js";
import { validatedPlanSha256 } from "../../src/plan/plan-hash.js";
import { RUNTIME_ABI } from "../../src/runtime/entries/abi.js";
import { onHost } from "../helpers/player/host-sessions.js";
import { keptState } from "../helpers/player/state-values.js";
import {
  stubBrowser,
  browser,
  page,
  tasks,
  until,
  ASKS,
  ASKS_OTHER,
  ENDS,
  mount,
  prepareAgain,
  prepareOn,
  SCOPE,
} from "../helpers/player/keep-host.js";
import { setValues } from "../helpers/player/import-storage.js";
import { refuseRequest } from "../helpers/player/session-import-harness.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The adapter's functions, also on the sessions the composables' host holds (`helpers/player/host-sessions.ts`).
const submitPlayerRuntimeComposer = onHost(rawSubmitPlayerRuntimeComposer);
const draftPlayerRuntimeImport = onHost(rawDraftPlayerRuntimeImport);

// Sessions play their plan's generated build.
/** What a kept session of `plan`'s generated build holds in place of its JSON: the build's code identity and revision. */
const identity = (plan: InstructionPlan) =>
  serializeValidatedRuntimeJson({
    plan: `sha256:${validatedPlanSha256(plan)}`,
    planVersion: INSTRUCTION_PLAN_VERSION,
    generator: GENERATOR_VERSION,
    runtimeAbi: RUNTIME_ABI,
  });

/** Each kept event as the engine writes it, which a store keeping text stores. */
function assertEventsJson(update: KeptSessionUpdate) {
  assert.deepEqual(update.eventsJson, update.events.map(serializeValidatedRuntimeJson));
}

/** A save's state, as the session's host keeps it. */
type SavedState = ReturnType<typeof keptState>["state"];

/** The state of the save `at`'s store keeps (`null` with none): identity and event offset alone do not tell which. */
async function storedState(at: ReturnType<typeof browser>): Promise<SavedState | null> {
  const record = await at.kept.session(SCOPE);
  const kept = record === null ? null : keptSession(record);
  // EVIDENCE: test: a kept save is JSON; a state that is not one fails the comparison.
  return kept ? (JSON.parse(kept.snapshotJson) as { readonly state: SavedState }).state : null;
}

test("a save the store refused is resubmitted with the same identity, and kept", async (context) => {
  const shown = stubBrowser(context);
  const at = browser();
  at.state.failing = 1;
  const { host } = await page(context, at, ASKS);
  await tasks();
  await host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  await tasks();
  shown.hide();
  await until(() => at.published.length > 1, "the session was not kept again");
  const [refused, retried] = at.published;
  assert.equal(refused!.planJson, identity(ASKS), "the refused save's identity");
  assert.equal(retried!.planJson, refused!.planJson);
  assert.equal(retried!.eventsFrom, 0);
  assertEventsJson(retried!);
  await tasks();
  const stored = await at.kept.session(SCOPE);
  assert.equal(
    stored === null ? null : keptSession(stored)?.planJson,
    identity(ASKS),
    "the store holds the retry",
  );
  // The retry is a capture of its own, at a later time; what it keeps is the waiting session the page shows.
  assert.deepEqual(
    await storedState(at),
    keptState(host.session.value!).state,
    "the store holds the shown session's state",
  );
  // Kept now: the next save keeps the stored plan.
  shown.hide();
  await until(() => at.published.length > 2, "the session was not kept a third time");
  assert.equal(at.published[2]!.planJson, null, "the next save carries no identity");
});

test("after an error of the engine itself, which leaves nothing to save, a hidden page keeps the earlier save, which a reload continues", async (context) => {
  const shown = stubBrowser(context);
  const at = browser();
  const plan = compilePlayerProject(
    'let a = askText(hint: "One")\nsay "Got ${toInteger(a)}.", instant\nexit',
  ).plan!;
  const { host, scope } = await page(context, at, plan);
  await host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  await tasks();
  const earlier = await at.kept.session(SCOPE);

  const conversion = context.mock.method(Math, "trunc", () => {
    throw new TypeError("a defect of the engine");
  });
  assert.throws(
    () => submitPlayerRuntimeComposer(host.session.value!, "7"),
    /defect of the engine/,
  );
  conversion.mock.restore();
  shown.hide();
  await until(
    () => host.notices.value.some(({ key }) => key === "session-not-kept"),
    "the player was not told that a reload goes back",
  );
  assert.equal(at.published.length, 1);
  assert.deepEqual(await at.kept.session(SCOPE), earlier);
  scope.stop();

  const reloaded = await page(context, at, plan);
  assert.equal(reloaded.host.activation.value, "continue");
});

test("a build's first save stores its identity and the events up to its question, and the save at its end adds the events after them", async (context) => {
  stubBrowser(context);
  const at = browser();
  const { host } = await page(context, at, ASKS);
  // The Start offered, with no task run since.
  await host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  const [first] = at.published;
  assert.equal(first!.planJson, identity(ASKS));
  assert.equal(first!.eventsFrom, 0);
  // At its question: the session's one event, the question's request, the first of the session's sequence.
  assert.deepEqual(
    first!.events.map((event) => [event.kind, event.sequence]),
    [["actionRequested", 1]],
  );
  assertEventsJson(first!);
  // The answer plays the script to its end, which is kept after the events the first save stored.
  host.update(submitPlayerRuntimeComposer(host.session.value!, "x")!.session);
  await until(
    () => at.published.some((update) => update.events.some((event) => event.kind === "exit")),
    "the end was not kept",
  );
  const end = at.published.at(-1)!;
  assert.deepEqual([end.planJson, end.eventsFrom], [null, 1]);
  assertEventsJson(end);
  const stored = keptSession((await at.kept.session(SCOPE))!)!;
  assert.equal(stored.planJson, identity(ASKS));
  assert.deepEqual(stored.events, host.session.value!.events);
});

test("a keep that fails on a defect is told to the player, and one asked meanwhile still runs and withdraws the notice", async (context) => {
  const shown = stubBrowser(context);
  context.mock.method(console, "error", () => {});
  const at = browser();
  const { media } = at.kept;
  let failing = false;
  Object.defineProperty(at.kept, "media", {
    get() {
      if (failing) throw new TypeError("a defect of the keep");
      return media;
    },
  });
  const { host } = await page(context, at, ASKS);
  await host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  await tasks();
  const told = () => host.notices.value.map(({ key }) => key);
  failing = true;
  shown.hide();
  await until(() => told().includes("session-not-kept"), "the player was not told");
  shown.hide();
  failing = false;
  shown.hide();
  await until(() => at.published.length > 1, "no keep ran after the failed one");
  await tasks();
  assert.deepEqual(told(), []);
});

const SAVES = compilePlayerProject('save 1 as "k"\nsay "Done.", instant\nexit').plan!;

test("an ended session whose end was never stored does not come back over an import, asked to be kept while that commits", async (context) => {
  const shown = stubBrowser(context);
  const at = browser();
  const replacing = Promise.withResolvers<void>();
  const committing = Promise.withResolvers<void>();
  const { replaceScope } = at.kept;
  at.kept.replaceScope = async (...given) => {
    replacing.resolve();
    await committing.promise;
    return replaceScope(...given);
  };
  at.state.failing = Infinity;
  const { host } = await page(context, at, SAVES);
  await host.activate();
  await until(() => at.published.length > 0, "the end was not offered to the store");
  const review = await host.reviewSavedDataImport({
    scripts: [{ scope: SCOPE, name: null, photos: [], entries: [{ key: "k", value: 9 }] }],
    images: [],
  });
  const importing = host.importSavedData(review, new Set([SCOPE]));
  await replacing.promise;
  at.state.failing = 0;
  shown.hide();
  committing.resolve();
  await importing;
  for (let turn = 0; turn < 5; turn += 1) await tasks();
  assert.deepEqual(await at.kept.values(SCOPE).load(), [{ key: "k", value: 9 }]);
  assert.equal(await at.kept.session(SCOPE), null);
});

test("while a kept session is not offered, as its build changed, a Debug edit changes nothing and says what to do; after the new session's end it stands through a later keep", async (context) => {
  const shown = stubBrowser(context);
  const at = browser();
  const first = await page(
    context,
    at,
    compilePlayerProject('save 1 as "k"\nlet a = askText(hint: "One")\nexit').plan!,
  );
  await first.host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  await tasks();
  first.scope.stop();

  const { host } = await page(context, at, SAVES);
  assert.equal(host.activation.value, "start");
  const [values, session] = [at.kept.values(SCOPE), await at.kept.session(SCOPE)];
  const refused = await host.editSavedData({ key: "k", value: 9, expected: 1 });
  assert.equal(refused.kind, "failed");
  assert.match(refused.message!, /^An unfinished session .+ play it to the end/u);
  assert.deepEqual(await values.load(), [{ key: "k", value: 1 }]);
  assert.deepEqual(await at.kept.session(SCOPE), session);

  await host.activate();
  await until(() => at.published.length > 1, "the end was not kept");
  assert.equal((await host.editSavedData({ key: "k", value: 9, expected: 1 })).kind, "saved");
  shown.hide();
  for (let turn = 0; turn < 5; turn += 1) await tasks();
  assert.deepEqual(await values.load(), [{ key: "k", value: 9 }]);
});

const COUNTS = compilePlayerProject(
  'save load("k", default: 0) + 1 as "k"\nlet a = askText(hint: "One")\nexit',
).plan!;

for (const where of ["during play", "beside a Continue that is not on the screen"])
  test(`Clear ${where} takes the kept session with the values and offers Start, which begins from zero; refused by the browser, it changes nothing`, async (context) => {
    const shown = stubBrowser(context);
    const at = browser();
    let { host, scope } = await page(context, at, COUNTS);
    await host.activate();
    await until(() => at.published.length > 0, "the session was not kept");
    await tasks();
    if (where !== "during play") {
      scope.stop();
      ({ host, scope } = await page(context, at, COUNTS));
      assert.equal(host.activation.value, "continue");
    }
    const [playing, offered] = [host.session.value, host.activation.value];
    const kept = await at.kept.session(SCOPE);
    const { clear } = at.kept;
    at.kept.clear = () => Promise.reject(new DOMException("Refused.", "QuotaExceededError"));
    assert.equal(await host.clearScriptStorage(), "failed");
    assert.deepEqual([host.session.value, host.activation.value], [playing, offered]);
    assert.deepEqual(await at.kept.session(SCOPE), kept);

    at.kept.clear = clear;
    const clearing = host.clearScriptStorage();
    // A keep asked while the Clear commits keeps nothing of what it ended.
    shown.hide();
    assert.equal(await clearing, "cleared");
    assert.deepEqual([host.session.value, host.activation.value], [null, "start"]);
    for (let turn = 0; turn < 5; turn += 1) await tasks();
    assert.equal(await at.kept.session(SCOPE), null);
    assert.deepEqual(await at.kept.values(SCOPE).load(), []);

    const before = at.published.length;
    await host.activate();
    await until(() => at.published.length > before, "the new session was not kept");
    await tasks();
    assert.deepEqual(await at.kept.values(SCOPE).load(), [{ key: "k", value: 1 }]);
    scope.stop();
  });

test("a session its room left at once keeps what Debug did to it, and its Continue goes on with it", async (context) => {
  stubBrowser(context);
  const at = browser();
  const plan = compilePlayerProject('save 1 as "k"\nlet a = askText(hint: "One")\nexit').plan!;
  const first = await page(context, at, plan);
  await first.host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  await tasks();
  first.scope.stop();

  // Kept after an edit and an adopted rewind.
  const marks = {
    editedWhileDebugging: { firstEditSceneTimeMs: 3, editCount: 1 },
    rewoundWhileDebugging: { restoredSceneTimeMs: 2, rewindCount: 4 },
  };
  const { session } = at.kept;
  const kept = context.mock.method(at.kept, "session", async (scope: string) => {
    const stored = await session(scope);
    return stored && { ...stored, marks };
  });
  const { host, scope } = await page(context, at, plan);
  kept.mock.restore();
  await host.activate();
  assert.equal((await host.editSavedData({ key: "k", value: 9, expected: 1 })).kind, "saved");
  const leaving = host.leaveRoom();
  assert.equal(host.session.value, null, "nothing plays on");
  await leaving;
  scope.stop();
  const after = { ...marks, editedWhileDebugging: { firstEditSceneTimeMs: 3, editCount: 2 } };
  assert.deepEqual((await at.kept.session(SCOPE))!.marks, after);

  const { host: next } = await page(context, at, plan);
  assert.equal(next.activation.value, "continue");
  await next.activate();
  assert.deepEqual(next.session.value!.marks, after);
});

test("a value written from outside a run stands through the run's keeps and its Continue's, which store what the run changed", async (context) => {
  stubBrowser(context);
  const at = browser();
  await setValues(at.kept, SCOPE, [{ key: "score", value: 10 }]);
  const { publish } = at.kept;
  let written = false;
  at.kept.publish = async (scope, update) => {
    // Before the run's first keep, while no session is kept yet.
    if (!written) {
      written = true;
      const edit = { rows: ["score"], value: 15, expected: 10 } as const;
      assert.equal(await at.kept.editValue(scope, edit), "stored");
    }
    return publish(scope, update);
  };
  const source =
    'save 1 as "k"\nlet a = askText(hint: "One")\nsave a as "k"\nlet b = askText(hint: "Two")\nexit';
  const plan = compilePlayerProject(source).plan!;
  const { host, scope } = await page(context, at, plan);
  await host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  await tasks();
  const values = async () =>
    Object.fromEntries((await at.kept.values(SCOPE).load()).map(({ key, value }) => [key, value]));
  assert.deepEqual(await values(), { score: 15, k: 1 });
  host.update(submitPlayerRuntimeComposer(host.session.value!, "x")!.session);
  await until(() => at.published.length > 1, "the session was not kept again");
  await tasks();
  assert.deepEqual(await values(), { score: 15, k: "x" });
  // An export carries the values of the session's own checkpoint.
  const { entries } = (await host.exportSession()).transfer;
  assert.deepEqual(entries, [
    { key: "k", value: "x" },
    { key: "score", value: 10 },
  ]);
  scope.stop();
  const { length } = at.published;
  const { host: next } = await page(context, at, plan);
  assert.equal(next.activation.value, "continue");
  await next.activate();
  await until(() => at.published.length > length, "the continued session was not kept");
  await tasks();
  assert.deepEqual(await values(), { score: 15, k: "x" });
});

test("a Continue that two errors of the Playroom stop in its handoff of Debug mode leaves a value written from outside its run", async (context) => {
  stubBrowser(context);
  const rooms = memoryKeptRoomStore();
  const at = { ...browser(), rooms };
  await setValues(at.kept, SCOPE, [{ key: "score", value: 10 }]);
  const plan = compilePlayerProject('save 1 as "k"\nlet a = askText(hint: "One")\nexit').plan!;
  const open = async () => {
    const opened = await mount(context, at, undefined, "debug");
    await prepareOn(opened.host, plan);
    return opened;
  };
  const first = await open();
  // Written in the room before the run's first keep.
  const edit = { rows: ["score"], value: 15, expected: 10 } as const;
  const publish = context.mock.method(rooms, "publish");
  publish.mock.mockImplementationOnce(async (...args) => {
    assert.equal(await rooms.editValue(SCOPE, edit), "stored");
    return rooms.publish(...args);
  });
  await first.host.activate();
  await until(() => publish.mock.callCount() > 1, "the session was not kept");
  await tasks();
  first.scope.stop();

  const { host } = await open();
  assert.equal(host.activation.value, "continue");
  const { client } = await host.bridge;
  const { request, section } = client;
  let handing = false;
  context.mock.method(client, "request", (...args: Parameters<typeof request>) => {
    if (args[0] === "continue")
      queueMicrotask(() => {
        host.setDebugMode(true);
        handing = true;
      });
    return request.apply(client, args);
  });
  // The first section after it is the handoff's.
  context.mock.method(client, "section", (...args: Parameters<typeof section>) => {
    if (handing)
      queueMicrotask(() => {
        for (const error of ["first", "second"]) host.reportHostError(new Error(error));
      });
    handing = false;
    return section.apply(client, args);
  });
  const errors = context.mock.method(console, "error", () => {});
  const before = publish.mock.callCount();
  await host.activate();
  await until(() => publish.mock.callCount() > before, "the stopped session was not kept");
  await tasks();
  assert.equal(errors.mock.callCount(), 2);
  assert.deepEqual(
    (await rooms.values(SCOPE).load()).find(({ key }) => key === "score"),
    { key: "score", value: 15 },
  );
});

test("where the end of the session shown could not be stored, a value is not edited or deleted, which says why, and once it is, a change stands", async (context) => {
  const shown = stubBrowser(context);
  const at = browser();
  await setValues(at.kept, SCOPE, [{ key: "k", value: 10 }]);
  at.state.failing = Infinity;
  const { host } = await page(context, at, compilePlayerProject('save 1 as "k"\nexit').plan!);
  await host.activate();
  await until(() => at.published.length > 0, "the end was not offered to the store");
  await tasks();
  const stored = () => at.kept.values(SCOPE).load();
  for (const value of [9, null]) {
    const refused = await host.editSavedData({ key: "k", value, expected: 10 });
    assert.match(refused.message!, /Free up disk space/u);
    assert.deepEqual(await stored(), [{ key: "k", value: 10 }]);
  }
  at.state.failing = 0;
  refuseRequest(context, await host.bridge, "captureKeep");
  const unkept = await host.editSavedData({ key: "k", value: 9, expected: 10 });
  assert.match(unkept.message!, /couldn't be saved, so this value hasn't changed/u);
  assert.deepEqual(await stored(), [{ key: "k", value: 10 }]);
  assert.equal((await host.editSavedData({ key: "k", value: 9, expected: 1 })).kind, "saved");
  shown.hide();
  for (let turn = 0; turn < 5; turn += 1) await tasks();
  assert.deepEqual(await stored(), [{ key: "k", value: 9 }]);
  assert.equal(await host.clearEndsSession(), false);
});

test("where the end just played could not be stored over a kept session, an edit asks for space, and Clear names that session and works without space", async (context) => {
  stubBrowser(context);
  const at = browser();
  const plan = compilePlayerProject('save 1 as "k"\nlet a = askText(hint: "One")\nexit').plan!;
  const { host } = await page(context, at, plan);
  await host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  await tasks();
  at.state.failing = Infinity;
  host.update(submitPlayerRuntimeComposer(host.session.value!, "x")!.session);
  await until(() => at.published.length > 1, "the end was not offered to the store");
  const refused = await host.editSavedData({ key: "k", value: 9, expected: 1 });
  assert.match(refused.message!, /Free up disk space/u);
  assert.deepEqual(await at.kept.values(SCOPE).load(), [{ key: "k", value: 1 }]);
  assert.equal(await host.clearEndsSession(), true);
  const read = context.mock.method(at.kept, "session", () => Promise.reject(new Error("unread")));
  assert.equal(await host.clearEndsSession(), true, "a session that cannot be read may be one");
  read.mock.restore();
  assert.equal(await host.clearScriptStorage(), "cleared");
  assert.deepEqual(await at.kept.values(SCOPE).load(), []);
  assert.equal(await at.kept.session(SCOPE), null);
});

test("a build's session that ended starts anew, and the new session's save stores the build's identity", async (context) => {
  stubBrowser(context);
  const at = browser();
  const { host } = await page(context, at, ENDS);
  await tasks();
  await host.activate();
  assert.equal(host.session.value?.state.status, "halted");
  await host.toStartPage();
  assert.equal(host.activation.value, "start");
  await host.activate();
  await until(
    () => at.published.filter((update) => update.planJson !== null).length > 1,
    "the new session was not kept",
  );
  for (const update of at.published.filter((update) => update.planJson !== null))
    assert.equal(update.planJson, identity(ENDS));
});

test("an importText's stored draft is in the keep that follows it, so Continue after a reload once it is written shows the draft", async (context) => {
  stubBrowser(context);
  const at = browser();
  const imports = compilePlayerProject("let notes = importText()\nsay notes, instant\nexit").plan!;
  const { host } = await page(context, at, imports);
  await host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  const actionId = activePlayerRuntimeInteraction(host.session.value!.state)!.actionId;
  host.update(draftPlayerRuntimeImport(host.session.value!, actionId, "Day 1")!.session);
  await until(() => at.published.length > 1, "the draft was not kept");
  const reloaded = await page(context, at, imports);
  await reloaded.host.activate();
  const foreground = playerRuntimeForeground(reloaded.host.session.value!);
  assert.ok(foreground?.kind === "import-text");
  assert.equal(foreground.text, "Day 1");
});

test("Start and Continue record the zone and clock at the click, not those prepared before it", async (context) => {
  stubBrowser(context);
  const zone = process.env["TZ"];
  context.after(() => {
    if (zone === undefined) delete process.env["TZ"];
    else process.env["TZ"] = zone;
  });
  const recorded = (session: PlayerSession | null) => {
    const capture = keptState(session!).state.temporalCaptures.at(-1)!;
    return { zone: capture.context.zone.name, epochMs: capture.epochMs };
  };
  const at = browser();
  process.env["TZ"] = "Europe/Amsterdam";
  const { host } = await page(context, at, ASKS);
  await tasks();
  process.env["TZ"] = "Asia/Tokyo";
  const started = Date.now();
  await host.activate();
  const start = recorded(host.session.value);
  assert.equal(start.zone, "Asia/Tokyo");
  assert.ok(start.epochMs! >= started && start.epochMs! <= Date.now());
  await until(() => at.published.length > 0, "the session was not kept");

  // A reload continues the kept session.
  process.env["TZ"] = "Europe/Amsterdam";
  const reloaded = (await page(context, at, ASKS)).host;
  assert.equal(reloaded.activation.value, "continue");
  await tasks();
  process.env["TZ"] = "America/Sao_Paulo";
  // The host's first reply of the Continue (`beginRecording`) is held; meanwhile the zone and the clock change. The
  // Continue records them as they were at the click (#1886).
  const bridge = await reloaded.bridge;
  const request = bridge.client.request.bind(bridge.client);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
    const sent = request(...args);
    return args[0] === "beginRecording" ? sent.then(async (reply) => (await held, reply)) : sent;
  });
  const resumed = Date.now();
  const continuing = reloaded.activate();
  const clicked = Date.now();
  process.env["TZ"] = "Asia/Kolkata";
  context.mock.method(Date, "now", () => clicked + 20_000);
  release();
  await continuing;
  const go = recorded(reloaded.session.value);
  assert.equal(go.zone, "America/Sao_Paulo");
  assert.ok(go.epochMs! >= resumed && go.epochMs! <= clicked, "the clock of the click");
});

/** Holds `at`'s next publication until `release()`; `entered()` waits, bounded, for its update to be issued. */
function holdNext(at: ReturnType<typeof browser>) {
  let issued: KeptSessionUpdate | undefined;
  let release: () => void = () => {};
  const entered = async () => {
    await until(() => issued !== undefined, "the held save was not issued");
    return issued!;
  };
  const released = new Promise<void>((resolve) => (release = resolve));
  const publish = at.kept.publish;
  let held = false;
  at.kept.publish = async (scope, update) => {
    if (!held) {
      held = true;
      issued = update;
      await released;
    }
    return publish(scope, update);
  };
  return { entered, release };
}

test("a Start prepared while a save is being stored keeps the identity of the script it starts", async (context) => {
  stubBrowser(context);
  const at = browser();
  const pending = holdNext(at);
  const { host } = await page(context, at, ASKS);
  await tasks();
  await host.activate();
  const first = await pending.entered();
  await prepareAgain(host, ASKS_OTHER);
  assert.equal(host.activation.value, "start");
  await tasks();
  pending.release();
  await until(() => at.published.length > 0, "the first session was not kept");
  await host.activate();
  await until(() => at.published.length > 1, "the next session was not kept");
  assert.equal(first.planJson, identity(ASKS), "the first save's identity");
  const begun = at.published.at(-1)!;
  assert.equal(begun.eventsFrom, 0, "the new Start's first save");
  assert.equal(begun.planJson, identity(ASKS_OTHER), "the started script's identity");
  // Identity and start alone do not tell the saved state: it is the new Start's, which the store holds.
  assert.notEqual(begun.snapshotJson, first.snapshotJson, "the new Start's own state");
  await tasks();
  const later = await at.kept.session(SCOPE);
  assert.equal(
    later === null ? null : keptSession(later)?.snapshotJson,
    begun.snapshotJson,
    "the store holds the new Start's state",
  );
});

test("keep requests during a write become one more save, which appends the events after it", async (context) => {
  const shown = stubBrowser(context);
  const at = browser();
  const pending = holdNext(at);
  const { host } = await page(context, at, ASKS);
  await tasks();
  await host.activate();
  await pending.entered();
  shown.hide();
  shown.hide();
  pending.release();
  await until(() => at.published.length > 1, "the requests were not kept");
  await tasks();
  assert.equal(at.published.length, 2);
  const [first, second] = at.published;
  assert.equal(second!.eventsFrom, first!.events.length);
  assert.equal(second!.planJson, null);
  assertEventsJson(second!);
  assert.deepEqual(
    await storedState(at),
    keptState(host.session.value!).state,
    "the store holds the shown session's state",
  );
});

test("Start and Continue capture a zone not seen before ahead of the click, and the click reuses it", async (context) => {
  stubBrowser(context);
  const zone = process.env["TZ"];
  context.after(() => {
    if (zone === undefined) delete process.env["TZ"];
    else process.env["TZ"] = zone;
  });
  // A zone's rules are captured with a `longOffset` formatter, once per zone and page.
  const captured: string[] = [];
  const RealFormat = Intl.DateTimeFormat;
  const note = (options: Intl.DateTimeFormatOptions | undefined) => {
    if (options?.timeZoneName === "longOffset") captured.push(String(options.timeZone));
  };
  Intl.DateTimeFormat = new Proxy(RealFormat, {
    construct(target, args) {
      note(args[1]);
      return new target(args[0], args[1]);
    },
    apply(target, _self, args) {
      note(args[1]);
      return target(args[0], args[1]);
    },
  });
  context.after(() => (Intl.DateTimeFormat = RealFormat));
  const at = browser();
  process.env["TZ"] = "Pacific/Marquesas";
  const { host } = await page(context, at, ASKS);
  assert.deepEqual(captured, [], "not within the preparation itself");
  await tasks();
  assert.deepEqual(captured, ["Pacific/Marquesas"]);
  await host.activate();
  await until(() => at.published.length > 0, "the session was not kept");
  assert.deepEqual(captured, ["Pacific/Marquesas"], "Start captured the zone again");

  process.env["TZ"] = "Pacific/Chatham";
  const reloaded = (await page(context, at, ASKS)).host;
  assert.equal(reloaded.activation.value, "continue");
  await tasks();
  assert.deepEqual(captured, ["Pacific/Marquesas", "Pacific/Chatham"]);
  await reloaded.activate();
  assert.deepEqual(
    captured,
    ["Pacific/Marquesas", "Pacific/Chatham"],
    "Continue captured it again",
  );
});

test("a keep names the release its plan was written with, a later step keeps it, and a stored name the host does not make is no session", async () => {
  const store = memoryKeptSessionStore();
  const marks = { editedWhileDebugging: null, rewoundWhileDebugging: null };
  const values = { rows: [], changed: [], at: 0 };
  const step = { snapshotJson: "{}", events: [], eventsJson: [], values, marks, eventsFrom: 0 };
  const release = "20261212-010203-0a1b2c3d";
  await store.publish("scope", { ...step, planJson: "{}", release });
  await store.publish("scope", { ...step, planJson: null });
  const kept = await store.session("scope");
  assert.ok(kept !== null);
  assert.equal(keptSession(kept)?.release, release);
  for (const stored of ["latest", 1]) assert.equal(keptSession({ ...kept, release: stored }), null);
});
