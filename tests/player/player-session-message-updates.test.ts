import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, nextTick, shallowRef, type Ref } from "vue";

import type * as Adapter from "../../player/runtime/runtime-adapter.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { loadHostFacade, onHostAll, type OnHostAll } from "../helpers/player/host-sessions.js";
import { sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { newSince } from "../../player/runtime/new-rows.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { inProcessBackend, keptForContinue } from "../helpers/player/worker-topology.js";

/*
 * The Playroom speaks new and changed messages from a status region (docs/ui/playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md "Message presentation and provenance"):
 * only what live play publishes, never the history of a restored session.
 */

// Sessions play their script's generated build.

interface MessageHost {
  readonly bridge: Promise<PlayerBridge>;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly generation: Readonly<Ref<number>>;
  readonly rooms: { readonly current: Readonly<Ref<"normal" | "debug">> };
  prepare(create: PlanStart): void;
  prepareRestore(restored: PlayerSession): void;
  activate(): Promise<void>;
  update(session: PlayerSession): void;
}
let usePlayerSession: (options: { readonly bridge: Promise<PlayerBridge> }) => MessageHost;
let useMessageUpdateAnnouncements: (
  host: Pick<MessageHost, "session" | "rooms">,
) => Readonly<Ref<string>>;
let adapter: OnHostAll<
  Pick<typeof Adapter, "submitPlayerRuntimeComposer" | "observePlayerRuntimeTime">
>;

before(async () => {
  await loadHostFacade();
  // Load the real Vue composables through the existing build tool: their browser-source imports use Vite resolution.
  const host: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/session/usePlayerSession.ts",
  );
  const announcements: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/transcript/useMessageUpdateAnnouncements.ts",
  );
  const loaded: Record<string, unknown> = await loadPlayerModule(
    "player/runtime/runtime-adapter.ts",
  );
  assert.equal(typeof host.usePlayerSession, "function");
  assert.equal(typeof announcements.useMessageUpdateAnnouncements, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its tested host API.
  usePlayerSession = host.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable.
  useMessageUpdateAnnouncements =
    announcements.useMessageUpdateAnnouncements as typeof useMessageUpdateAnnouncements;
  assert.equal(typeof loaded.submitPlayerRuntimeComposer, "function");
  assert.equal(typeof loaded.observePlayerRuntimeTime, "function");
  adapter = onHostAll({
    // EVIDENCE: validation: Vite loaded the real adapter source, and each export is callable.
    submitPlayerRuntimeComposer:
      loaded.submitPlayerRuntimeComposer as typeof Adapter.submitPlayerRuntimeComposer,
    observePlayerRuntimeTime:
      // EVIDENCE: validation: checked as a function above; it is the adapter's own export.
      loaded.observePlayerRuntimeTime as typeof Adapter.observePlayerRuntimeTime,
  });
});

function createHost(context: TestContext, visibilityState: DocumentVisibilityState = "visible") {
  // Event targets are the only browser surface these scripts use, with the silent audio elements Start primes.
  const surface = {
    document: Object.assign(new EventTarget(), { visibilityState }),
    window: new EventTarget(),
    Audio: class {
      src = "";
      play = async () => {};
      pause() {}
      load() {}
      removeAttribute() {}
    },
  };
  for (const [name, value] of Object.entries(surface)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const scope = effectScope();
  const created = scope.run(() => {
    const host = usePlayerSession({ bridge: inProcessBackend() });
    // What the page shows where Debug's rewind shows another session.
    const shown = shallowRef<PlayerSession | null>(null);
    const room = shallowRef<"normal" | "debug">("normal");
    return {
      host,
      spoken: useMessageUpdateAnnouncements(host),
      shown,
      room,
      heard: useMessageUpdateAnnouncements({ session: shown, rooms: { current: room } }),
    };
  });
  assert.ok(created);
  context.after(() => scope.stop());
  return created;
}

async function settle(context: TestContext, ms: number) {
  context.mock.timers.tick(ms);
  await nextTick();
}

const SOURCE = [
  'let line = say "Waiting", instant',
  'let answer = askText "Go?"',
  'line.text = "Ready ${answer}"',
  'let more = askText "More?"',
  'line.text = "Done"',
  "exit",
].join("\n");

test("messages and changes that live play publishes are spoken, and a restored session speaks none of its history", async (context) => {
  const { host, spoken } = createHost(context);
  host.prepare(await sourceStart(host.bridge, SOURCE));
  await host.activate();
  await settle(context, 0);
  assert.equal(spoken.value, "Narrator: Waiting. Go?");

  // The answer itself is not repeated, and the message that changed was spoken less than five seconds ago.
  host.update(adapter.submitPlayerRuntimeComposer(host.session.value!, "now")!.session);
  await settle(context, 1_000);
  assert.equal(spoken.value, "Narrator: More?");
  await settle(context, 4_000);
  assert.equal(spoken.value, "Narrator: Ready now");

  // Continue of a kept session begins again from the messages as they are.
  const restore = await keptForContinue(await host.bridge, host.session.value!);
  host.prepareRestore(await restore());
  await host.activate();
  // The kept session itself: at its second question, after its eight events, with the message as it was edited.
  const restored = host.session.value!;
  assert.deepEqual([restored.events.length, restored.state.foregroundAction?.actionId], [8, 2]);
  assert.ok(
    restored.transcriptEntries.some((entry) => entry.text === "Ready now"),
    "Continue did not show the edited message",
  );
  await settle(context, 10_000);
  assert.equal(spoken.value, "");

  // A change made before a new session shows is never spoken after it.
  host.update(adapter.submitPlayerRuntimeComposer(host.session.value!, "yes")!.session);
  // A reader that first looks now finds the answer and the change since Continue, not the four rows before it.
  assert.deepEqual(newSince(host.session.value!, undefined).rows, [
    { row: 4, added: true },
    { row: 0, added: false },
  ]);
  host.prepare(await sourceStart(host.bridge, SOURCE));
  await host.activate();
  await settle(context, 10_000);
  assert.equal(spoken.value, "Narrator: Waiting. Go?");
});

test("a session shown again speaks what came while another was shown, and nothing twice", async (context) => {
  const { host, shown, heard } = createHost(context);
  const source = [
    'let first = askText "First?"',
    'say as player "I promise it.", instant',
    'let gone = say("Never mind.", instant)',
    "gone.remove()",
    'let more = say as player "And", instant',
    'more.text = "I mean it."',
    'let second = askText "Second?"',
    'say "Done.", instant',
    "exit",
  ].join("\n");
  host.prepare(await sourceStart(host.bridge, source));
  await host.activate();
  const live = host.session.value!;
  shown.value = live;
  await settle(context, 0);
  assert.equal(heard.value, "Narrator: First?");

  const restore = await keptForContinue(await host.bridge, live);
  shown.value = await restore();
  await settle(context, 10_000);
  assert.equal(heard.value, "");
  shown.value = live;
  await settle(context, 10_000);
  assert.equal(heard.value, "");

  shown.value = await restore();
  const { mark } = newSince(live, undefined);
  const latest = adapter.submitPlayerRuntimeComposer(live, "yes")!.session;
  // The answer, both messages of the player and the question; what changed since it came is new, not changed.
  assert.deepEqual(
    newSince(latest, mark).rows,
    [1, 2, 4, 5].map((row) => ({ row, added: true })),
  );
  shown.value = latest;
  await settle(context, 0);
  assert.equal(heard.value, "You: I promise it. I mean it. Narrator: Second?");

  // What still waited goes with the session it was of.
  shown.value = adapter.submitPlayerRuntimeComposer(latest, "yes")!.session;
  shown.value = await restore();
  await settle(context, 10_000);
  assert.equal(heard.value, "");
});

test("one publication's changes and messages are spoken in the order the script made them", async (context) => {
  const { host, spoken } = createHost(context);
  const source = [
    'let a = say "A", instant',
    'let b = say "B", instant',
    "wait 6 s",
    'say "Update", instant',
    'b.text = "First"',
    'a.text = "Second"',
    "exit",
  ].join("\n");
  host.prepare(await sourceStart(host.bridge, source));
  await host.activate();
  await settle(context, 0);
  await settle(context, 6_000);
  host.update(adapter.observePlayerRuntimeTime(host.session.value!, 6_000).session);
  const heard: string[] = [];
  for (const ms of [0, 1_000, 1_000]) {
    await settle(context, ms);
    heard.push(spoken.value);
  }
  assert.deepEqual(heard, ["Update", "Narrator: First", "Narrator: Second"]);
});

test("a message removed before its turn does not divide a group, and one removed after it was spoken still ends its own", async (context) => {
  const { host, spoken } = createHost(context);
  const source = [
    'say "One", instant',
    'let aside = say as player "Aside", instant',
    'say "Two", instant',
    "wait 1 s",
    "aside.remove()",
    'say "Three", instant',
    'let four = say as player "Four", instant',
    "wait 1 s",
    "four.remove()",
    'say "Five", instant',
    "exit",
  ].join("\n");
  document.dispatchEvent(Object.assign(new Event("keydown"), { key: "Tab" }));
  host.prepare(await sourceStart(host.bridge, source));
  await host.activate();
  await settle(context, 1_000);
  host.update(adapter.observePlayerRuntimeTime(host.session.value!, 1_000).session);
  await settle(context, 500);
  assert.equal(spoken.value, "Narrator: One. Two. Three. You: Four");
  await settle(context, 500);
  host.update(adapter.observePlayerRuntimeTime(host.session.value!, 2_000).session);
  await settle(context, 500);
  assert.equal(spoken.value, "Narrator: Five");
});

test("nothing is spoken until the player's keys and edits pause, but Enter ends that wait", async (context) => {
  const { host, spoken } = createHost(context);
  const press = (key: string) =>
    document.dispatchEvent(Object.assign(new Event("keydown"), { key }));
  press("Tab");
  host.prepare(await sourceStart(host.bridge, 'let a = askText "Go?"\nsay "Good.", instant\nexit'));
  await host.activate();
  await settle(context, 1_000);
  // A space written in a field is an edit.
  press(" ");
  document.dispatchEvent(new Event("input"));
  await settle(context, 1_499);
  assert.equal(spoken.value, "");
  await settle(context, 1);
  assert.equal(spoken.value, "Narrator: Go?");

  await settle(context, 1_000);
  press("a");
  press("Enter");
  host.update(adapter.submitPlayerRuntimeComposer(host.session.value!, "a")!.session);
  await settle(context, 0);
  assert.equal(spoken.value, "Narrator: Good.");
});

test("what comes or waits while the page is hidden is spoken once, 1.5 s after the return, as it is then", async (context) => {
  const { host, spoken } = createHost(context, "hidden");
  const show = (visibilityState: DocumentVisibilityState) =>
    Object.assign(document, { visibilityState }).dispatchEvent(new Event("visibilitychange"));
  const source = [
    'say "Stand up", instant',
    'let look = say "Look lfet", instant',
    'let gone = say "Never mind", instant',
    "wait 1 s",
    'look.text = "Look left"',
    "gone.remove()",
    "wait 1 s",
    'say "Sit down", instant',
    "exit",
  ].join("\n");
  host.prepare(await sourceStart(host.bridge, source));
  await host.activate();
  await settle(context, 1_000);
  host.update(adapter.observePlayerRuntimeTime(host.session.value!, 1_000).session);
  show("visible");
  await settle(context, 1_499);
  assert.equal(spoken.value, "");
  await settle(context, 1);
  assert.equal(spoken.value, "Narrator: Stand up. Look left");

  // Due a second after the one before it, when the page is hidden again.
  host.update(adapter.observePlayerRuntimeTime(host.session.value!, 2_000).session);
  show("hidden");
  await settle(context, 60_000);
  assert.equal(spoken.value, "Narrator: Stand up. Look left");
  show("visible");
  await settle(context, 1_500);
  assert.equal(spoken.value, "Sit down");
});

test("a normal room's messages are not spoken in its Debug copy, which goes on with the same session", async (context) => {
  const { host, shown, room, heard } = createHost(context);
  const source = [
    'say "One", instant',
    "wait 1 s",
    'say "Two", instant',
    "wait 5 s",
    'say "Three", instant',
    "exit",
  ].join("\n");
  host.prepare(await sourceStart(host.bridge, source));
  await host.activate();
  shown.value = host.session.value;
  await settle(context, 0);
  assert.equal(heard.value, "Narrator: One");
  await settle(context, 999);
  shown.value = adapter.observePlayerRuntimeTime(shown.value!, 1_000).session;
  room.value = "debug";
  await settle(context, 5_001);
  assert.equal(heard.value, "");
  shown.value = adapter.observePlayerRuntimeTime(shown.value, 6_000).session;
  await settle(context, 0);
  assert.equal(heard.value, "Narrator: Three");
});
