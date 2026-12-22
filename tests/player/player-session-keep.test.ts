import assert from "node:assert/strict";
import baseTest from "node:test";
import type { KeptSessionUpdate } from "../../player/persistence/kept-sessions.js";
import { keptSession, memoryKeptSessionStore } from "../../player/persistence/kept-sessions.js";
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
import { validatedPlanSha256 } from "../../src/runtime/debug/source-sidecar.js";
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
  prepareAgain,
  SCOPE,
} from "../helpers/player/keep-host.js";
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

test("a keep while a save is still unanswered holds it so: the next page continues from it and sends the same write once more", async (context) => {
  const shown = stubBrowser(context);
  const at = browser();
  const writes: { readonly key: string; readonly value: unknown }[] = [];
  let answer: () => void = () => {};
  const unanswered = new Promise<void>((resolve) => (answer = resolve));
  const held = {
    ...at,
    provider: {
      ...at.provider,
      async write(key: string, value: unknown) {
        writes.push({ key, value });
        if (writes.length === 1) await unanswered;
      },
    },
  };
  const plan = compilePlayerProject('save 42 as "value"\nlet a = askText(hint: "One")\nexit').plan!;
  const { host } = await page(context, held, plan);
  await host.activate();
  await until(() => writes.length === 1, "the save is sent");
  const before = at.published.length;
  shown.hide();
  await until(() => at.published.length > before, "the hidden page's keep is published");
  // The next page goes on from that keep: the same write once more, then the question.
  const next = await page(context, held, plan);
  assert.equal(next.host.activation.value, "continue");
  await next.host.activate();
  await until(() => writes.length === 2, "the write is sent again");
  assert.deepEqual(writes[1], writes[0]);
  await until(() => {
    const shown = next.host.session.value;
    return shown !== null && activePlayerRuntimeInteraction(shown.state) !== null;
  }, "the question asks");
  answer();
});

test("a keep names the release its plan was written with, a later step keeps it, and a stored name the host does not make is no session", async () => {
  const store = memoryKeptSessionStore();
  const marks = { editedWhileDebugging: null, rewoundWhileDebugging: null };
  const step = { snapshotJson: "{}", events: [], eventsJson: [], marks, eventsFrom: 0 };
  const release = "20261212-010203-0a1b2c3d";
  await store.publish("scope", { ...step, planJson: "{}", release });
  await store.publish("scope", { ...step, planJson: null });
  const kept = await store.session("scope");
  assert.ok(kept !== null);
  assert.equal(keptSession(kept)?.release, release);
  for (const stored of ["latest", 1])
    assert.equal(
      keptSession({ planJson: "{}", snapshotJson: "{}", events: [], marks, release: stored }),
      null,
    );
});
