import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";

import { readForImport } from "../helpers/player/transfer-read.js";
import {
  browser,
  FORMS,
  loadDebugStepsPage,
  page,
  pause,
  replies,
  SCOPE,
  stores,
  type Page,
} from "../helpers/player/debug-steps-page.js";
import {
  donorsOf,
  headName,
  json,
  open,
  storesOf,
  type Browser,
} from "../helpers/player/session-import-harness.js";
import { until } from "../helpers/player/worker-topology.js";

/*
 * A saved-data import of the shown script takes effect whole, its values stored and its kept session ended, or leaves
 * the script's data as it was (#4468, docs/DATA-AND-API.md#saved-data-transfer): each end of its writes (the staged
 * discard, the head's write that selects it, the finish) through the real composables and in-process host; each case
 * asserts the stores, the page's offer, and a page opened over the stores.
 */

before(loadDebugStepsPage);

const EARLIER = [{ key: "earlier", value: 1 }];
const IMPORTED = [{ key: "imported", value: 83 }];
const UNCHANGED = /^Not imported, and their saved data is unchanged: test \(it could not be saved/u;

/** A browser with the earlier values and the earlier session kept, in the harness's model of durable stores. */
async function browserOf(context: TestContext) {
  const { earlier } = await donorsOf(context);
  const at = storesOf();
  await at.repositories.scriptStorage.replace(EARLIER);
  await at.inner.publish(SCOPE, earlier);
  return { at, earlier: earlier.snapshotJson };
}

/** The saved-data import of `entries` for the shown script on `p`, through its review; its refusal's text, or `null`. */
async function importOn(p: Page, entries = IMPORTED): Promise<string | null> {
  const review = await p.player.reviewSavedDataImport({
    scripts: [{ scope: SCOPE, name: null, photos: [], entries }],
    images: [],
  });
  return p.player.importSavedData(review, new Set([SCOPE])).then(
    () => null,
    (error: Error) => error.message,
  );
}

/** What the stores hold, as a player meets it: the values, and whether the earlier session is kept, staged aside. */
async function stored(at: Browser, earlier: string) {
  const state = await at.state();
  const kind = state.staged?.kind;
  return {
    values: json(state.values),
    session:
      state.session === null
        ? "none"
        : state.session.snapshotJson === earlier
          ? "earlier"
          : "other",
    staged:
      state.staged === null
        ? "none"
        : kind === "discard"
          ? `discard ${state.head === state.staged.generation ? "selected" : "unselected"}`
          : "session",
  };
}

/** What a page opened over the stores offers. */
async function reopened(context: TestContext, at: Browser) {
  const next = await open(context, at);
  await pause(30);
  const offered = next.player.activation.value;
  next.scope.stop();
  return offered;
}

const AS_IT_WAS = { values: json(EARLIER), session: "earlier", staged: "none" };
const WHOLE = { values: json(IMPORTED), session: "none", staged: "none" };

test("an empty import still selects its discard: no values and no kept session", async (context) => {
  browser(context);
  const { at, earlier } = await browserOf(context);
  const p = await open(context, at);
  assert.equal(await importOn(p, []), null);
  assert.deepEqual(await stored(at, earlier), { ...WHOLE, values: [] });
  p.scope.stop();
  assert.equal(await reopened(context, at), "start");
});

test("a saved-data import whose head's write is refused leaves the data as it was, and Continue plays it", async (context) => {
  browser(context);
  const { at, earlier } = await browserOf(context);
  const p = await open(context, at);
  at.storage.refuse = (key) => key === headName;
  assert.match((await importOn(p)) ?? "", UNCHANGED);
  at.storage.refuse = null;
  assert.deepEqual(await stored(at, earlier), AS_IT_WAS);
  assert.equal(p.player.activation.value, "continue");
  await p.player.activate();
  await until(() => p.player.session.value !== null, "the earlier session goes on", "host");
  assert.equal(p.player.session.value!.events.length > 0, true);
  p.scope.stop();
});

test("a saved-data import whose page moves on before the head's write leaves the data as it was", async (context) => {
  browser(context);
  const { at, earlier } = await browserOf(context);
  const p = await open(context, at);
  const holding = at.arm("kept.gate", 0, "before");
  const importing = importOn(p);
  const release = await holding;
  // A new preparation waits for the import's writes; at the switch, the import no longer owns the page.
  const preparing = p.prepare();
  release();
  assert.equal(await importing, null, "a stale import says nothing");
  await preparing;
  assert.deepEqual(await stored(at, earlier), AS_IT_WAS);
  assert.equal(p.player.activation.value, "continue");
  p.scope.stop();
  assert.equal(await reopened(context, at), "continue");
});

test("a page opened before the head's write finds the data as it was, and the import then refuses", async (context) => {
  browser(context);
  const { at, earlier } = await browserOf(context);
  const p = await open(context, at);
  const holding = at.arm("kept.gate", 0, "before");
  const importing = importOn(p);
  const release = await holding;
  // Another page opens before the head's write, as after this page's JavaScript ended, and drops the stage that
  // selects nothing.
  assert.equal(await reopened(context, at), "continue");
  release();
  assert.match((await importing) ?? "", UNCHANGED);
  assert.deepEqual(await stored(at, earlier), AS_IT_WAS);
  assert.equal(p.player.activation.value, "continue");
  p.scope.stop();
});

for (const end of ["a page opened", "Debug on", "its finish refused"] as const)
  test(`a saved-data import committed before ${end} is whole for every reader`, async (context) => {
    browser(context);
    const { at, earlier } = await browserOf(context);
    const p = await open(context, at);
    if (end === "its finish refused") at.refusing.set("kept.finish", 1);
    const holding = end === "its finish refused" ? null : at.arm("kept.finish", 0, "before");
    const importing = importOn(p);
    if (holding !== null) {
      const release = await holding;
      // Selected and not finished: the earlier session is still stored, and no reader offers it.
      assert.deepEqual(await stored(at, earlier), {
        values: json(IMPORTED),
        session: "earlier",
        staged: "discard selected",
      });
      if (end === "a page opened") assert.equal(await reopened(context, at), "start");
      else p.debug.active.value = true;
      release();
    }
    assert.equal(await importing, null);
    if (end === "its finish refused")
      assert.deepEqual(await stored(at, earlier), {
        values: json(IMPORTED),
        session: "earlier",
        staged: "discard selected",
      });
    else assert.deepEqual(await stored(at, earlier), WHOLE);
    await until(() => p.player.activation.value !== null, "the page offers", "host");
    assert.equal(p.player.activation.value, "start");
    p.scope.stop();
    assert.equal(await reopened(context, at), "start");
    if (end !== "its finish refused") return;
    // A later write settles the owed finish: a Start's first keep.
    const next = await open(context, at);
    await next.player.activate();
    for (let turn = 0; turn < 50 && (await at.state()).staged !== null; turn++) await pause(10);
    assert.equal((await stored(at, earlier)).session, "other");
    next.scope.stop();
  });

for (const live of [false, true])
  test(`a host whose kept sessions take no session imports refuses the import${live ? " during its session, which goes on," : ""} and leaves the data as it was`, async (context) => {
    browser(context);
    const { at, earlier } = await browserOf(context);
    const { sessionImports: _imports, ...plain } = at.repositories;
    const p = await open(context, at, undefined, { repositories: plain });
    if (live) {
      await p.player.activate();
      await until(
        () => p.player.session.value?.state.status === "waiting",
        "the session waits",
        "host",
      );
    }
    assert.match((await importOn(p)) ?? "", UNCHANGED);
    if (live) {
      assert.equal(p.player.session.value?.state.status, "waiting", "the session goes on");
      assert.deepEqual((await stored(at, earlier)).values, json(EARLIER));
    } else {
      assert.deepEqual(await stored(at, earlier), AS_IT_WAS);
      assert.equal(p.player.activation.value, "continue");
    }
    p.scope.stop();
  });

test("with the kept sessions in page memory, the import stays possible", async (context) => {
  browser(context);
  const { at } = await browserOf(context);
  const p = await open(context, at, undefined, { repositories: at.fallback() });
  assert.equal(await importOn(p), null);
  assert.deepEqual(json(await at.repositories.scriptStorage.load()), json(IMPORTED));
  assert.equal(await at.memory.session(SCOPE), null);
  assert.equal(p.player.activation.value, "start");
  p.scope.stop();
});

test("with no kept store of the host's, a new preparation during the import offers no session it discards", async (context) => {
  const surface = browser(context);
  const { scriptStorage, debugRooms } = stores();
  const replace = scriptStorage.replace.bind(scriptStorage);
  let holding: ((release: () => void) => void) | null = null;
  const held = {
    ...scriptStorage,
    replace: async (entries: Parameters<typeof replace>[0]) => {
      const take = holding;
      holding = null;
      if (take !== null) await new Promise<void>((resolve) => take(resolve));
      return replace(entries);
    },
  };
  // The page's own kept store, in its memory: a session kept on a hide is offered again.
  const p = await page(
    context,
    { scriptStorage: held, debugRooms },
    FORMS.debug,
    false,
    FORMS.release,
    { wire: replies(), room: "normal" },
  );
  await p.player.activate();
  await until(
    () => p.player.session.value?.state.status === "waiting",
    "the session waits",
    "host",
  );
  surface.hideAndShow();
  await pause(50);
  await p.prepare();
  assert.equal(p.player.activation.value, "continue");
  const reached = new Promise<() => void>((resolve) => (holding = resolve));
  const importing = importOn(p);
  const release = await reached;
  const preparing = p.prepare();
  release();
  assert.equal(await importing, null);
  await preparing;
  assert.equal(p.player.activation.value, "start");
  p.scope.stop();
});

test("another tab's session import over a selected discard settles it first, and the discard's late finish leaves it", async (context) => {
  browser(context);
  const { transfer } = await donorsOf(context);
  const { at, earlier } = await browserOf(context);
  const first = await open(context, at);
  const holding = at.arm("kept.finish", 0, "before");
  const importing = importOn(first);
  const release = await holding;
  const second = await open(context, at);
  const review = await second.player.reviewSessionImport(
    await readForImport(second.player, transfer),
  );
  await second.player.importSession(review);
  const committed = await at.state();
  assert.deepEqual(json(committed.values), json(transfer.entries));
  release();
  assert.equal(await importing, null);
  const after = await stored(at, earlier);
  assert.deepEqual(after.values, json(transfer.entries));
  assert.equal(after.session, "other", "the second tab's session stays");
  first.scope.stop();
  second.scope.stop();
  assert.equal(await reopened(context, at), "continue");
});
