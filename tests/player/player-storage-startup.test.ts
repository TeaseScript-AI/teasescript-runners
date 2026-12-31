/*
 * Start and Continue on the session host's storage: what each Start loads, clears and resolves, and what Continue resumes.
 */

import assert from "node:assert/strict";
import test, { before } from "node:test";
import { nextTick } from "vue";
import {
  pendingPlayerRuntimeStorageWrite,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import type { SerializableRuntimeValue } from "../../src/index.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { AMSTERDAM, utc } from "../helpers/runtime/temporal-fixtures.js";
import { loadHostFacade } from "../helpers/player/host-sessions.js";
import {
  acknowledged,
  deferred,
  createHost,
  start,
  memoryStorage,
  said,
} from "../helpers/player/storage-host.js";
import { keptState } from "../helpers/player/state-values.js";
import { sourceStart } from "../helpers/prepared-plan.js";
import { keptForContinue } from "../helpers/player/worker-topology.js";

// `keptState` reads sessions through the facade of the bundle the composable runs in. Sessions play their script's
// generated build.
before(loadHostFacade);

test("Vue host reloads before each Start and falls back to session-local storage after load rejection", async (context) => {
  let loads = 0;
  let writes = 0;
  const { host } = createHost(context, {
    scope: "test",
    load: async () => {
      loads++;
      if (loads === 2) throw new Error("Read denied");
      return [{ key: "answer", value: loads }];
    },
    write: async () => {
      writes++;
    },
    replace: async () => {},
    move: async () => {},
    clear: async () => {},
  });
  const first = await start(
    host,
    'let answer: integer? = load "answer", default: null\nsay answer, instant\nexit',
  );
  assert.equal(keptState(first).state.scriptStoragePersistent, true);
  assert.deepEqual(
    first.transcriptEntries.map((entry) => entry.text),
    ["1"],
  );
  assert.equal(host.canClearScriptStorage.value, true);

  const local = await start(
    host,
    'save "local" as "answer"\nlet answer: string? = load "answer", default: null\nsay answer, instant\nexit',
  );
  assert.deepEqual(host.scriptStorageOptions(), {});
  assert.equal(keptState(local).state.scriptStoragePersistent, false);
  assert.equal(local.state.status, "halted");
  assert.equal(pendingPlayerRuntimeStorageWrite(local.state), null);
  assert.deepEqual(
    local.transcriptEntries.map((entry) => entry.text),
    ["local"],
  );
  assert.equal(host.canClearScriptStorage.value, false);
  assert.equal(writes, 0);
  assert.deepEqual(
    host.notices.value.map(({ key, level }) => [key, level]),
    [["storage-unavailable", "info"]],
  );

  const recovered = await start(
    host,
    'let answer: integer? = load "answer", default: null\nsay answer, instant\nexit',
  );
  assert.equal(loads, 3);
  assert.equal(keptState(recovered).state.scriptStoragePersistent, true);
  // A successful load withdraws the unavailable-storage notice.
  assert.deepEqual(host.notices.value, []);
  assert.deepEqual(
    recovered.transcriptEntries.map((entry) => entry.text),
    ["3"],
  );
});

test("Vue host clears once, and no Start begins until the clear settles", async (context) => {
  const clearing = deferred();
  let clears = 0;
  let stored = [{ key: "answer", value: "old" }];
  const { host } = createHost(context, {
    scope: "test",
    load: async () => stored,
    write: async () => {},
    replace: async () => {},
    move: async () => {},
    clear: async () => {
      clears++;
      await clearing.promise;
      stored = [];
    },
  });
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(host.bridge, 'let answer: string? = load "answer", default: null\nexit', () =>
      host.scriptStorageOptions(),
    ),
  );
  const first = host.clearScriptStorage();
  assert.equal(host.canClearScriptStorage.value, false);
  assert.equal(await host.clearScriptStorage(), false);
  assert.equal(host.activation.value, null);
  // Read through a function: an assertion narrows the reactive value's type for the rest of the test.
  const current = (): PlayerSession | null => host.session.value;
  await host.activate();
  assert.equal(current(), null);

  clearing.resolve();
  assert.equal(await first, true);
  assert.equal(clears, 1);
  assert.equal(host.activation.value, "start");
  await host.activate();
  // The session starts from the cleared view, not from the values loaded before the clear.
  assert.deepEqual(keptState(current()!).state.scriptStorage, []);
});

test("Vue host resolves the player's zone and presentation again at Start and at Continue", async (context) => {
  let account = AMSTERDAM;
  let resolved = 0;
  const { host } = createHost(
    context,
    {
      scope: "test",
      load: async () => [],
      write: async () => {},
      replace: async () => {},
      move: async () => {},
      clear: async () => {},
    },
    () => {
      resolved++;
      return account;
    },
  );
  context.mock.method(Date, "now", () => utc("2026-10-04T16:00:00"));
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(
      host.bridge,
      'let day = askChoice [toDate("2026-10-04")]\nsay day\nexit',
      () => ({ ...host.scriptStorageOptions(), ...host.temporalCapture() }),
    ),
  );
  await host.activate();
  const started = host.session.value;
  assert.ok(started);
  assert.equal(keptState(started).state.temporalCaptures[0]?.context.zone.name, "Europe/Amsterdam");

  // The account setting changed before the player continued the saved session.
  account = DEFAULT_TEMPORAL_CONTEXT;
  context.mock.method(Date, "now", () => utc("2026-10-05T09:00:00"));
  host.prepareRestore(await (await keptForContinue(await host.bridge, started))());
  await host.activate();
  const continued = keptState(host.session.value!).state;
  assert.ok(continued);
  assert.equal(resolved, 2);
  assert.deepEqual(
    continued.temporalCaptures.map((capture) => [capture.context.zone.name, capture.epochMs]),
    [
      ["Europe/Amsterdam", utc("2026-10-04T16:00:00")],
      ["UTC", utc("2026-10-05T09:00:00")],
    ],
  );
  // The choice keeps the buttons it was shown with.
  const choice = continued.foregroundAction;
  assert.ok(choice?.kind === "interaction" && choice.ui.kind === "choice");
  assert.deepEqual(
    choice.ui.options.map((option) => option.text),
    ["4-10-2026"],
  );
});

test("Vue host keeps a recovery notice until its condition resolves", async (context) => {
  const { host } = createHost(context, {
    scope: "test",
    load: async () => [],
    write: async () => {},
    replace: async () => {},
    move: async () => {},
    clear: async () => {},
  });
  host.publishNotice({
    key: "needs-action",
    level: "warning",
    message: "Act.",
    dismissible: false,
  });
  host.dismissNotice("needs-action");
  assert.deepEqual(
    host.notices.value.map(({ key }) => key),
    ["needs-action"],
  );
  // Its producer withdraws it once the condition resolves.
  host.withdrawNotice("needs-action");
  assert.deepEqual(host.notices.value, []);
});

test("Play again starts from the values the previous run saved and deleted", async (context) => {
  const stored = new Map<string, SerializableRuntimeValue>([["gone", "old"]]);
  const { host } = createHost(context, {
    scope: "test",
    load: async () => [...stored].map(([key, value]) => ({ key, value })),
    write: async (key, value) => {
      if (value === null) stored.delete(key);
      else stored.set(key, value);
    },
    replace: async () => {},
    move: async () => {},
    clear: async () => {},
  });
  // Each stored write reports in a later task; play on until the run ends.
  const playOut = async () => {
    for (let step = 0; step < 10 && host.session.value?.state.status !== "halted"; step++) {
      await nextTick();
      context.mock.timers.tick(0);
      await acknowledged();
    }
    assert.equal(host.session.value?.state.status, "halted");
    return host.session.value!.transcriptEntries.at(-1)?.text;
  };
  await start(
    host,
    [
      'let runs = load("runs", default: 0) + 1',
      'let gone = load("gone", default: "none")',
      'save runs as "runs"',
      'delete "gone"',
      'say "${runs} ${gone}", instant',
      "exit",
    ].join("\n"),
  );
  assert.equal(await playOut(), "1 old");
  await host.toStartPage();
  await host.activate();
  assert.equal(await playOut(), "2 none");
  assert.deepEqual([...stored], [["runs", 2]]);
});

test("Play again while storage stays unavailable starts from the defaults again and writes nothing", async (context) => {
  let loads = 0;
  const writes: string[] = [];
  const { host } = createHost(context, {
    scope: "test",
    load: async () => {
      loads++;
      throw new Error("Read denied");
    },
    write: async (key) => void writes.push(key),
    replace: async () => void writes.push("replace"),
    move: async () => {},
    clear: async () => {},
  });
  await start(host, 'let k = load("k", default: 0) + 1\nsave k as "k"\nsay "${k}", instant\nexit');
  assert.deepEqual(said(host.session.value), ["1"]);
  await host.toStartPage();
  await host.activate();
  assert.equal(loads, 2);
  assert.equal(host.session.value?.state.status, "halted");
  assert.deepEqual(
    said(host.session.value),
    ["1"],
    "the previous run's session-local value is gone",
  );
  assert.deepEqual(writes, []);
});

test("each Start loads what another tab saved since the page opened or the previous run", async (context) => {
  const storage = memoryStorage({});
  const { host } = createHost(context, storage.provider);
  await host.loadScriptStorage();
  host.prepare(
    await sourceStart(
      host.bridge,
      'let value = load("value", default: "empty")\nsay "Loaded: ${value}", instant\nexit',
      () => host.scriptStorageOptions(),
    ),
  );
  // Another tab's save reaches only the provider.
  storage.entries.set("value", "latest");
  await host.activate();
  assert.deepEqual(said(host.session.value), ["Loaded: latest"]);
  await host.toStartPage();
  storage.entries.set("value", "newer");
  await host.activate();
  assert.deepEqual(said(host.session.value), ["Loaded: newer"]);
});
