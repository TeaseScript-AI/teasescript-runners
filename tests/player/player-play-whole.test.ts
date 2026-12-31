import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import {
  keptSession,
  memoryKeptSessionStore,
  type SavedDataStore,
} from "../../player/persistence/kept-sessions.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { activePlayerRuntimeInteraction } from "../../player/runtime/runtime-view.js";
import {
  browser,
  type KeepHost,
  page,
  SCOPE,
  stubBrowser,
  until,
} from "../helpers/player/keep-host.js";
import { FakeMediaRepository } from "../helpers/player/media/fake-media-repository.js";
import { answerWith, runtimeInput } from "../helpers/player/player-input.js";

/*
 * An ordinary play whose page ends at any call of its stores leaves the saved values and the place of one moment, both
 * new or both old, and a page opened then plays on to the values of a play nothing cut (docs/DATA-AND-API.md#script-storage-in-the-browser).
 * A cut inside a store's transaction is the browser's, which commits it whole or not at all.
 */

// A value counted up at three places, a photo that is saved, one only the session shows, and a timer.
const PLAY = compilePlayerProject(
  [
    'save load("n", default: 0) + 1 as "n"',
    'let kept: string = askImage(hint: "One")',
    'save kept as "photo"',
    'save load("n", default: 0) + 1 as "n"',
    'let shown: string = askImage(hint: "Two")',
    "showImage shown",
    "wait 20 ms",
    'save load("n", default: 0) + 1 as "n"',
    'let name = askText(hint: "Three")',
    'save name as "name"',
    "exit",
  ].join("\n"),
).plan!;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PHOTO = /captured-media:[0-9a-f-]+:\d+/gu;

/** Each store call of a play nothing cuts, in order: the places a page can end at, each before and after its effect. */
const CALLS: readonly string[] = [
  "load",
  "read",
  "load",
  "keep",
  "saved photo",
  "keep",
  "session photo",
  "keep",
  "session photo",
  "keep",
  "session photo",
  "keep",
];
/** The pair (`pair`) before the Start, then after each keep: at each question, the timed wait between them, the end. */
const PAIRS: readonly Awaited<ReturnType<typeof pair>>[] = [
  { stored: "[]", held: null, place: null },
  ...[
    { place: "One", values: { n: 1 } },
    { place: "Two", values: { n: 2, photo: "photo 1" } },
    { place: "delay", values: { n: 2, photo: "photo 1" } },
    { place: "Three", values: { n: 3, photo: "photo 1" } },
    { place: "halted", values: { n: 3, name: "Kim", photo: "photo 1" } },
  ].map(({ place, values }) => {
    const stored = JSON.stringify(Object.entries(values).map(([key, value]) => ({ key, value })));
    return { stored, held: stored, place };
  }),
];

interface Cut {
  readonly call: number;
  readonly position: "before" | "after";
}

/**
 * One page's view of the browser `store` and `photos`, whose call `cut` names is the page's last, with the pair stored
 * after each keep.
 */
function pageStores(
  store: SavedDataStore,
  photos: FakeMediaRepository,
  named: Map<string, string>,
  cut: Cut | null = null,
) {
  const calls: string[] = [];
  const pairs: Awaited<ReturnType<typeof pair>>[] = [];
  let ended = false;
  let end = () => {};
  const gone = new Promise<void>((resolve) => (end = resolve));
  const never = <T>() => new Promise<T>(() => {});
  const cutHere = <T>() => {
    ended = true;
    end();
    return never<T>();
  };
  const run = async <T>(name: string, effect: () => Promise<T>): Promise<T> => {
    if (ended) return never();
    calls.push(name);
    const position = cut?.call === calls.length - 1 ? cut.position : null;
    if (position === "before") return cutHere();
    // A photo stored before is refused, which is the call's effect too.
    const [made] = await Promise.allSettled([effect()]);
    if (name === "keep") pairs.push(await pair(store, named));
    if (position === "after") return cutHere();
    if (made.status === "rejected") throw made.reason;
    return made.value;
  };
  const provider = { scope: SCOPE, load: () => run("load", () => store.values(SCOPE).load()) };
  const kept: SavedDataStore = {
    ...store,
    session: (scope) => run("read", () => store.session(scope)),
    publish: (scope, update) => run("keep", () => store.publish(scope, update)),
    media: { ...store.media, add: (record) => run("session photo", () => store.media.add(record)) },
  };
  const repository = Object.assign(new FakeMediaRepository(), {
    records: photos.records,
    add: (record: Parameters<typeof photos.add>[0]) => run("saved photo", () => photos.add(record)),
  });
  return {
    at: { ...browser(), provider, kept, repository },
    calls,
    pairs,
    ended: () => ended,
    gone,
  };
}

/**
 * The stored values, those the kept session holds, and what that session waits for, `null` without one. Each photo by
 * its number in the play, whose `named` numbers its references as they are first stored.
 */
async function pair(store: SavedDataStore, named: Map<string, string>) {
  const text = (values: unknown) =>
    JSON.stringify(values).replaceAll(PHOTO, (reference) => {
      if (!named.has(reference)) named.set(reference, `photo ${named.size + 1}`);
      return named.get(reference)!;
    });
  const session = await store.session(SCOPE);
  const found = session === null ? null : keptSession(session);
  const stored = text(await store.values(SCOPE).load());
  if (found === null) return { stored, held: null, place: null };
  // EVIDENCE: test: a save this page wrote.
  const { state } = JSON.parse(found.snapshotJson) as {
    state: {
      scriptStorage: unknown;
      status: string;
      foregroundAction: { kind: string; ui?: { hint: string } } | null;
    };
  };
  const waits = state.foregroundAction;
  return {
    stored,
    held: text(state.scriptStorage),
    place: waits === null ? state.status : (waits.ui?.hint ?? waits.kind),
  };
}

/**
 * Answers each question of `host` until its session ended or `stores` ended its page, each once a keep since the last
 * answer stored its pair; the first at once where its session `continues` from it.
 */
async function playOut(
  host: KeepHost,
  stores: ReturnType<typeof pageStores>,
  continues: boolean,
): Promise<void> {
  const input = await runtimeInput();
  const state = () => host.session.value?.state;
  for (let answered = continues ? -1 : 0; ; answered = stores.pairs.length) {
    const halted = () => state()?.status === "halted";
    const asking = () => state() !== undefined && activePlayerRuntimeInteraction(state()!) !== null;
    await until(
      () => stores.ended() || ((halted() || asking()) && stores.pairs.length > answered),
      "the play went on to no kept question or end",
    );
    if (stores.ended() || halted()) return;
    if (activePlayerRuntimeInteraction(state()!)!.interactionKind === "image") {
      const file = new File([PNG], "photo.png");
      const stored = await host.images.store(file, { types: null, mime: null });
      assert.ok("reference" in stored);
      assert.ok(host.imageCapture.choose(stored.reference));
      await answerWith(host, host.imageCapture.answer("button"));
    } else await answerWith(host, input.intents.composer("Kim", "enter"));
  }
}

/** A play from the start in a new browser, cut at `cut`, with the pair stored after each keep. */
async function play(context: TestContext, cut: Cut | null) {
  const [store, photos] = [memoryKeptSessionStore(), new FakeMediaRepository()];
  const named = new Map<string, string>();
  const stores = pageStores(store, photos, named, cut);
  const before = await pair(store, named);
  const opening = page(context, stores.at, PLAY).then(async ({ host, scope }) => {
    void host.activate();
    await playOut(host, stores, false);
    scope.stop();
  });
  // A page that ends while it opens never settles.
  await Promise.race([opening, stores.gone]);
  return { store, photos, named, calls: stores.calls, pairs: [before, ...stores.pairs] };
}

test("a play nothing cuts keeps its values with its place at each question and at its end", async (context) => {
  stubBrowser(context);
  const { calls, pairs } = await play(context, null);
  assert.deepEqual(calls, CALLS);
  assert.deepEqual(pairs, PAIRS);
});

for (const [call, name] of CALLS.entries())
  for (const position of ["before", "after"] as const)
    test(`a play whose page ends ${position} call ${call}, ${name}, is stored whole and goes on to the same end`, async (context) => {
      stubBrowser(context);
      const { store, photos, named } = await play(context, { call, position });
      const keeps = CALLS.slice(0, call + (position === "after" ? 1 : 0)).filter(
        (made) => made === "keep",
      ).length;
      assert.deepEqual(await pair(store, named), PAIRS[keeps]);
      if (keeps === PAIRS.length - 1) return;

      const stores = pageStores(store, photos, named);
      const { host } = await page(context, stores.at, PLAY);
      assert.equal(host.activation.value, keeps === 0 ? "start" : "continue");
      await host.activate();
      await playOut(host, stores, keeps > 0);
      assert.deepEqual(await pair(store, named), PAIRS.at(-1));
    });
