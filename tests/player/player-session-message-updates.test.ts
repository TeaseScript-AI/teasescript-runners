import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, nextTick, type Ref } from "vue";

import type * as Adapter from "../../player/runtime/runtime-adapter.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { loadHostFacade, onHostAll, type OnHostAll } from "../helpers/player/host-sessions.js";
import { sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { inProcessBackend, keptForContinue } from "../helpers/player/worker-topology.js";

/*
 * The Playroom speaks messages changed in place from a status region (docs/ui/playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md "Message presentation and provenance"):
 * only changes that live play publishes, never the history of a restored or newly started session.
 */

// Sessions play their script's generated build.

interface MessageHost {
  readonly bridge: Promise<PlayerBridge>;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly generation: Readonly<Ref<number>>;
  prepare(create: PlanStart): void;
  prepareRestore(restored: PlayerSession): void;
  activate(): Promise<void>;
  update(session: PlayerSession): void;
}
let usePlayerSession: (options: { readonly bridge: Promise<PlayerBridge> }) => MessageHost;
let useMessageUpdateAnnouncements: (host: MessageHost) => Readonly<Ref<string>>;
let adapter: OnHostAll<Pick<typeof Adapter, "submitPlayerRuntimeComposer">>;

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
  adapter = onHostAll({
    // EVIDENCE: validation: Vite loaded the real adapter source, and each export is callable.
    submitPlayerRuntimeComposer:
      loaded.submitPlayerRuntimeComposer as typeof Adapter.submitPlayerRuntimeComposer,
  });
});

function createHost(context: TestContext) {
  // Event targets are the only browser surface these scripts use, with the silent audio elements Start primes.
  const surface = {
    document: new EventTarget(),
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
    return { host, spoken: useMessageUpdateAnnouncements(host) };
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

test("a change that live play publishes is spoken, and a restored or new session speaks none of its history", async (context) => {
  const { host, spoken } = createHost(context);
  host.prepare(await sourceStart(host.bridge, SOURCE));
  await host.activate();
  await settle(context, 0);
  // The message itself is no change.
  assert.equal(spoken.value, "");

  host.update(adapter.submitPlayerRuntimeComposer(host.session.value!, "now")!.session);
  await settle(context, 0);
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

  // A change made before a new generation is never spoken after it.
  host.update(adapter.submitPlayerRuntimeComposer(host.session.value!, "yes")!.session);
  host.prepare(await sourceStart(host.bridge, SOURCE));
  await host.activate();
  await settle(context, 10_000);
  assert.equal(spoken.value, "");
});
