/*
 * A session's saved values and its place on the session host: a save waits for nothing, and each keep stores both or
 * neither (docs/DATA-AND-API.md "Script storage in the browser").
 */

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { activatePlayerRuntimeButton as rawActivatePlayerRuntimeButton } from "../../player/runtime/runtime-adapter.js";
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
