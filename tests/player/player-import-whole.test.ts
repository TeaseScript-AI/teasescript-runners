import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";

import {
  browser,
  loadDebugStepsPage,
  pause,
  replies,
  SCOPE,
  type Page,
} from "../helpers/player/debug-steps-page.js";
import {
  donorsOf,
  json,
  keepEarlier,
  open,
  refuseRequest,
  storesOf,
  type Browser,
} from "../helpers/player/session-import-harness.js";
import { holding, readForImport } from "../helpers/player/transfer-read.js";
import { setValues } from "../helpers/player/import-storage.js";
import { until } from "../helpers/player/worker-topology.js";

/*
 * An import of a session, or of the shown script's saved data, replaces the saved values and the kept session together
 * or leaves both as they were (docs/DATA-AND-API.md#session-transfer, #saved-data-transfer), through the real composables
 * and in-process host: each case asserts the stores, and representative ones what a page opened over them offers. What a
 * page that moves on during an import still calls is `player-keep-ownership.test.ts`'s.
 */

before(loadDebugStepsPage);

const EARLIER = [{ key: "earlier", value: 1 }];
const IMPORTED = [{ key: "answer", value: 42 }];
const NOTHING =
  /^StorageTransferError: Nothing was imported: this browser could not save the session's data/u;
const LOST = /^StorageTransferError: The session read for this import was lost/u;
const UNREADABLE = /^StorageTransferError: Session imported, but this browser can't open it/u;
const FAILED = /The request failed/u;

/** A browser with the earlier values and, unless `kept` is `false`, the earlier session. */
async function browserOf(context: TestContext, kept = true) {
  const at = storesOf();
  if (kept) await keepEarlier(at, (await donorsOf(context)).earlier, EARLIER);
  else await setValues(at.inner, SCOPE, EARLIER);
  return at;
}

/** What a page opened over the stores offers. */
async function reopened(context: TestContext, at: Browser) {
  const next = await open(context, at);
  const offered = next.player.activation.value;
  next.scope.stop();
  return offered;
}

/** Where a case meets the import: a host request's reply, or a store call before or after it took effect. */
const PLACES = {
  "its state's reply": { op: "transferCommit" },
  "its plan's reply": { op: "planText" },
  "before its transaction": { call: "replaceScope", position: "before" },
  "after its transaction": { call: "replaceScope", position: "after" },
  "its read of the values": { call: "load", position: "before" },
  "its read of the session": { call: "session", position: "before" },
  "its restore's reply": { op: "restoreKept" },
} as const;

/** Each meeting: `whole` whether the import then holds, and how its promise ends (`null`: it resolves). */
const MEETINGS: readonly {
  readonly end: "refused" | "loss";
  readonly place: keyof typeof PLACES;
  readonly whole: boolean;
  readonly says: RegExp | null | "either";
}[] = [
  { end: "refused", place: "its state's reply", whole: false, says: FAILED },
  { end: "refused", place: "its plan's reply", whole: false, says: FAILED },
  { end: "refused", place: "before its transaction", whole: false, says: NOTHING },
  { end: "refused", place: "its read of the values", whole: true, says: null },
  { end: "refused", place: "its read of the session", whole: true, says: UNREADABLE },
  { end: "refused", place: "its restore's reply", whole: true, says: UNREADABLE },
  { end: "loss", place: "its state's reply", whole: false, says: LOST },
  { end: "loss", place: "before its transaction", whole: false, says: LOST },
  { end: "loss", place: "after its transaction", whole: true, says: "either" },
];

for (const { end, place, whole, says } of MEETINGS)
  test(`a session import that meets ${end} at ${place} ${whole ? "is whole" : "changes nothing"}`, async (context) => {
    browser(context);
    const { transfer: file } = await donorsOf(context);
    const transfer = holding(file, IMPORTED);
    const at = await browserOf(context);
    const before = await at.state();
    const wire = replies();
    const p = await open(context, at, wire);
    const review = await p.player.reviewSessionImport(await readForImport(p.player, transfer));
    const met = PLACES[place];
    let reaching: Promise<() => void> | null = null;
    if ("op" in met) {
      if (end === "refused") refuseRequest(context, p.bridge, met.op);
      else reaching = wire.hold(met.op);
    } else {
      const armed = at.arm(met.call, end === "refused" ? "refuse" : met.position);
      if (end !== "refused") reaching = armed;
    }
    const importing = p.player.importSession(review).then(
      () => null,
      (error: unknown) => String(error),
    );
    const release = await reaching;
    if (end === "loss") {
      p.lose();
      await until(() => p.player.stopped.value, "the connection lost", "host");
    }
    release?.();
    const outcome = await importing;
    if (says === null) assert.equal(outcome, null);
    else if (says !== "either") assert.match(outcome ?? "resolved", says);
    p.scope.stop();

    const after = await at.state();
    if (whole) {
      assert.deepEqual(after.values, IMPORTED);
      assert.deepEqual(json(after.session?.events), json(transfer.session.events));
    } else assert.deepEqual(after, before);
    // Unchanged stores reopen alike, so one case of them does.
    if (whole || (end === "loss" && place === "before its transaction"))
      assert.equal(await reopened(context, at), "continue");
  });

for (const { name, entries, events, kept } of [
  { name: "without values", entries: [], events: true, kept: true },
  { name: "without events", entries: IMPORTED, events: false, kept: true },
  { name: "into a browser without a session", entries: IMPORTED, events: true, kept: false },
])
  test(`a session import ${name} keeps nothing of what was there`, async (context) => {
    browser(context);
    const { transfer: file } = await donorsOf(context);
    const session = events ? file.session : { ...file.session, events: [] };
    const at = await browserOf(context, kept);
    const p = await open(context, at);
    await p.player.importSession(
      await p.player.reviewSessionImport(
        await readForImport(p.player, holding({ ...file, session }, entries)),
      ),
    );
    assert.equal(p.player.activation.value, "continue");
    p.scope.stop();
    const after = await at.state();
    assert.deepEqual(after.values, entries);
    assert.deepEqual(json(after.session?.events), json(session.events));
  });

/** The saved-data import of `entries` for the shown script on `p`, through its review; its refusal's text, or `null`. */
async function importOn(p: Page, entries: typeof IMPORTED): Promise<string | null> {
  const review = await p.player.reviewSavedDataImport({
    scripts: [{ scope: SCOPE, name: null, photos: [], entries }],
    images: [],
  });
  return p.player.importSavedData(review, new Set([SCOPE])).then(
    () => null,
    (error: Error) => error.message,
  );
}

test("a saved-data import ends the kept session with the values it replaces, an empty one too", async (context) => {
  browser(context);
  for (const entries of [IMPORTED, []]) {
    const at = await browserOf(context);
    const p = await open(context, at);
    assert.equal(await importOn(p, entries), null);
    assert.equal(p.player.activation.value, "start");
    p.scope.stop();
    assert.deepEqual(await at.state(), { values: entries, session: null });
    assert.equal(await reopened(context, at), "start");
  }
});

test("a saved-data import the browser refuses leaves the data as it was, and Continue plays it", async (context) => {
  browser(context);
  const at = await browserOf(context);
  const before = await at.state();
  const p = await open(context, at);
  void at.arm("replaceScope", "refuse");
  assert.match(
    (await importOn(p, IMPORTED)) ?? "",
    /^Not imported, and their saved data is unchanged: test \(it could not be saved/u,
  );
  assert.deepEqual(await at.state(), before);
  assert.equal(p.player.activation.value, "continue");
  await p.player.activate();
  await until(() => p.player.session.value !== null, "the earlier session goes on", "host");
  p.scope.stop();
});

test("a saved-data import whose page moves on before its transaction leaves the data as it was", async (context) => {
  browser(context);
  const at = await browserOf(context);
  const before = await at.state();
  const p = await open(context, at);
  const holding = at.arm("replaceScope", "before");
  const importing = importOn(p, IMPORTED);
  const release = await holding;
  // A new preparation waits for the import; in its transaction, the import no longer owns the page.
  const preparing = p.prepare();
  release();
  assert.equal(await importing, null, "a stale import says nothing");
  await preparing;
  await pause(20);
  assert.deepEqual(await at.state(), before);
  assert.equal(p.player.activation.value, "continue");
  p.scope.stop();
});
