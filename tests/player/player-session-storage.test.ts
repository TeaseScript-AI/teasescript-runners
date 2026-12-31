/*
 * A session's saved values and its place on the session host: a save waits for nothing, and each keep stores both or
 * neither (docs/DATA-AND-API.md "Script storage in the browser").
 */

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton,
  advancePlayerRuntimeTime as rawAdvancePlayerRuntimeTime,
} from "../../player/runtime/runtime-adapter.js";
import { pendingPlayerRuntimeStorageWrite } from "../../player/runtime/runtime-view.js";
import { keptSession } from "../../player/persistence/kept-sessions.js";
import { onHost } from "../helpers/player/host-sessions.js";
import {
  createHost,
  deferred,
  memoryStorage,
  said,
  settled,
  start,
} from "../helpers/player/storage-host.js";
import { keptBeside } from "../helpers/player/kept-beside.js";
import { sourceStart } from "../helpers/prepared-plan.js";

const activatePlayerRuntimeButton = onHost(rawActivatePlayerRuntimeButton);
const advancePlayerRuntimeTime = onHost(rawAdvancePlayerRuntimeTime);

// Two questions, with a value saved before each and one before the end.
const TWO = [
  'let before = load("k", default: 0)',
  'save 1 as "k"',
  'say "${before}, ${load("k", default: 0)}", instant',
  'showButton "One"',
  'save 2 as "k"',
  'showButton "Two"',
  'save 3 as "k"',
  "exit",
].join("\n");

type Host = ReturnType<typeof createHost>["host"];

function pair(context: TestContext, replacing?: () => Promise<void>, initial = {}) {
  const storage = memoryStorage(initial, undefined, undefined, replacing);
  const kept = keptBeside(storage.provider);
  const { host, scope } = createHost(context, storage.provider, undefined, kept);
  /** The stored value of `k` and the one the kept session holds. */
  const stored = async () => {
    const session = await kept.session("test");
    const found = session === null ? null : keptSession(session);
    if (found === null) return { value: storage.entries.get("k"), place: null };
    // EVIDENCE: test: a save this host wrote.
    const { state } = JSON.parse(found.snapshotJson) as {
      state: { scriptStorage: { key: string; value: unknown }[] };
    };
    return {
      value: storage.entries.get("k"),
      place: state.scriptStorage.find(({ key }) => key === "k")?.value,
    };
  };
  return { host, scope, storage, stored };
}

const answer = async (host: Host) => {
  host.update(activatePlayerRuntimeButton(host.session.value!)!.session);
  await settled();
};

/** Hides the page, which keeps the session. */
const hide = () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
};

test("a save counts at once and waits for nothing; each keep and the end store it with the place, and the next Start loads it", async (context) => {
  const { host, storage, stored } = pair(context);
  await start(host, TWO);
  assert.deepEqual(said(host.session.value), ["0, 1"]);
  assert.equal(pendingPlayerRuntimeStorageWrite(host.session.value!.state), null);
  await settled();
  assert.deepEqual(await stored(), { value: 1, place: 1 });
  await answer(host);
  assert.deepEqual(await stored(), { value: 2, place: 2 });
  await answer(host);
  assert.equal(host.session.value?.state.status, "halted");
  assert.deepEqual(await stored(), { value: 3, place: 3 });
  assert.deepEqual(storage.writes, [], "no write of a value alone");
  await start(host, TWO);
  assert.deepEqual(said(host.session.value), ["3, 1"]);
});

test("what a timer's block saves beside a question is stored within the interval, also one before a photo it waits for, and at an error stop; an export stores what the session saved first", async (context) => {
  const { host, storage, stored } = pair(context);
  await start(
    host,
    [
      'save 1 as "k"',
      "timer async hidden 1 s {",
      '    save 2 as "k"',
      "}",
      "timer async hidden 3 s {",
      '    save 3 as "k"',
      "    let photo = takePhoto()",
      '    save 4 as "k"',
      "}",
      "timer async hidden 4 s {",
      '    save 5 as "k"',
      "}",
      'showButton "Done"',
      "exit",
    ].join("\n"),
  );
  await settled();
  const at = async (ms: number) => {
    host.update(advancePlayerRuntimeTime(host.session.value!, ms));
    await settled();
  };
  const interval = async () => {
    context.mock.timers.tick(5_000);
    await settled();
  };
  await at(1_000);
  assert.deepEqual(await stored(), { value: 1, place: 1 });
  const exported = await host.savedScripts();
  assert.deepEqual(exported[0]?.script.entries, [{ key: "k", value: 2 }]);
  assert.deepEqual(await stored(), { value: 2, place: 2 });
  await at(3_000);
  await interval();
  assert.deepEqual(await stored(), { value: 3, place: 3 });
  // No camera here: the photo was refused meanwhile, and the block went on.
  await interval();
  assert.deepEqual(await stored(), { value: 4, place: 4 });
  await at(4_000);
  context.mock.method(console, "error", () => {});
  host.reportHostError(new Error("a defect of the page"));
  await settled();
  assert.deepEqual(await stored(), { value: 5, place: 5 });
  assert.deepEqual(storage.writes, []);
});

test("what a timer saves while a keep is still being written is kept once that is done, and a session that did not change is not kept again", async (context) => {
  let writing: Promise<void> | undefined;
  let keeps = 0;
  const { host, stored } = pair(context, async () => {
    keeps += 1;
    await writing;
  });
  await start(
    host,
    [1, 2]
      .map((n) => `timer async hidden ${n} s {\n    save ${n} as "k"\n}`)
      .concat('showButton "Done"', "exit")
      .join("\n"),
  );
  await settled();
  const interval = async (sceneTime?: number) => {
    if (sceneTime !== undefined)
      host.update(advancePlayerRuntimeTime(host.session.value!, sceneTime));
    context.mock.timers.tick(5_000);
    await settled();
  };
  const written = Promise.withResolvers<void>();
  writing = written.promise;
  await interval(1_000);
  await interval(2_000);
  assert.deepEqual(await stored(), { value: undefined, place: undefined });
  writing = undefined;
  written.resolve();
  await settled();
  assert.deepEqual(await stored(), { value: 2, place: 2 });
  await interval();
  const before = keeps;
  await interval();
  assert.equal(keeps, before);
});

test("a Start that an error of the Playroom stops before it shows is kept with the values it read and changed", async (context) => {
  const { host, stored } = pair(context);
  const source =
    'let before = load("k", default: 0)\nsave 7 as "k"\nif before == 1 {\n    showButton "Done"\n}\nexit';
  await start(host, source);
  await settled();
  assert.equal((await host.editSavedData({ key: "k", value: 1, expected: 7 })).kind, "saved");
  const create = await sourceStart(host.bridge, source, () => {
    // The Start is on its way to the host once its options are read.
    queueMicrotask(() => host.reportHostError(new Error("a defect of the page")));
    return host.scriptStorageOptions();
  });
  context.mock.method(console, "error", () => {});
  await host.prepareScript(create.plan, create);
  await host.activate();
  await settled();
  assert.equal(host.session.value?.state.status, "waiting");
  assert.deepEqual(await stored(), { value: 7, place: 7 });
});

test("a refused keep leaves value and place as they were and tells the player once; the next one stores both and withdraws the notice", async (context) => {
  let refusing = false;
  const { host, stored } = pair(context, async () => {
    if (refusing) throw new DOMException("The storage is full.", "QuotaExceededError");
  });
  const notices = () => host.notices.value.map(({ key }) => key);
  await start(host, TWO);
  await settled();
  refusing = true;
  await answer(host);
  assert.deepEqual(await stored(), { value: 1, place: 1 });
  assert.deepEqual(notices(), ["keep-refused"]);
  // Dismissed, it stays so while the browser goes on refusing.
  host.dismissNotice("keep-refused");
  await host.readSavedData({ asNow: true });
  assert.deepEqual(notices(), []);
  refusing = false;
  await host.readSavedData({ asNow: true });
  assert.deepEqual(await stored(), { value: 2, place: 2 });
  // Refused again after a keep that succeeded, it is told again, until the next one succeeds.
  refusing = true;
  await answer(host);
  assert.deepEqual(notices(), ["keep-refused"]);
  refusing = false;
  hide();
  await settled();
  assert.deepEqual(await stored(), { value: 3, place: 3 });
  assert.deepEqual(notices(), []);
});

test("a keep refused for another reason than the browser's storage says what a reload goes back to, not to free up space", async (context) => {
  let refusing = false;
  const { host, stored } = pair(context, async () => {
    if (refusing) throw new Error("The parent did not answer.");
  });
  await start(host, TWO);
  await settled();
  refusing = true;
  await answer(host);
  assert.deepEqual(await stored(), { value: 1, place: 1 });
  assert.deepEqual(
    host.notices.value.map(({ key }) => key),
    ["session-not-kept"],
  );
});

test("a continued session is kept with its values where the page's first read of the stored ones failed", async (context) => {
  let failing = false;
  const storage = memoryStorage({}, undefined, async () => {
    if (failing) throw new Error("The read did not answer.");
  });
  const kept = keptBeside(storage.provider);
  const first = createHost(context, storage.provider, undefined, kept);
  await start(first.host, TWO);
  await settled();
  first.scope.stop();
  context.mock.timers.reset();

  const { host } = createHost(context, storage.provider, undefined, kept);
  failing = true;
  await host.loadScriptStorage();
  const create = await sourceStart(host.bridge, TWO, () => host.scriptStorageOptions());
  await host.prepareScript(create.plan, create);
  assert.equal(host.activation.value, "continue");
  await host.activate();
  await answer(host);
  assert.equal(storage.entries.get("k"), 2);
  const session = keptSession((await kept.session("test"))!)!;
  assert.ok(session.snapshotJson.includes('{"key":"k","value":2}'));
});

test("a Start pressed while an earlier keep is under way loads what the ended session saved last", async (context) => {
  const holding = deferred();
  let held = false;
  const { host } = pair(context, async () => {
    if (!held) return;
    held = false;
    await holding.promise;
  });
  await start(host, TWO);
  await settled();
  held = true;
  await answer(host);
  host.update(activatePlayerRuntimeButton(host.session.value!)!.session);
  assert.equal(host.session.value?.state.status, "halted");
  const create = await sourceStart(host.bridge, TWO, () => host.scriptStorageOptions());
  host.prepare(create);
  const started = host.activate();
  await settled();
  assert.equal(host.session.value, null, "the Start waits for the ended session's keep");
  holding.resolve();
  await started;
  assert.deepEqual(said(host.session.value), ["3, 1"]);
});

test("a Clear after the end stays: the ended session is not kept again, and a new one stores the same value anew", async (context) => {
  const { host, storage, stored } = pair(context);
  await start(host, TWO);
  await answer(host);
  await answer(host);
  assert.equal(await host.clearScriptStorage(), "cleared");
  hide();
  await settled();
  assert.deepEqual([...storage.entries], []);
  await start(host, TWO);
  await settled();
  assert.deepEqual(await stored(), { value: 1, place: 1 });
});

test("a session that still asks for a write of its own, as one kept before keeps stored the values, gets its answer and is stored by the next keep", async (context) => {
  const { host, storage, stored } = pair(context);
  const create = await sourceStart(host.bridge, TWO, () => ({
    ...host.scriptStorageOptions(),
    persistentScriptStorage: true,
  }));
  await host.prepareScript(create.plan, create);
  await host.activate();
  assert.ok(pendingPlayerRuntimeStorageWrite(host.session.value!.state));
  context.mock.timers.tick(0);
  await settled();
  assert.deepEqual(said(host.session.value), ["0, 1"]);
  assert.deepEqual(await stored(), { value: 1, place: 1 });
  assert.deepEqual(storage.writes, []);
});
