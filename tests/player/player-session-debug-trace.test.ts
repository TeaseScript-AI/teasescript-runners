import assert from "node:assert/strict";
import test, { before } from "node:test";
import { effectScope, nextTick, ref, shallowRef, watch, type Ref } from "vue";

import { loadPlayerModule } from "../helpers/player-modules.js";
import type { DebugView, DebugViewRequest } from "../../player/debug/debug-view.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";

/*
 * The page's Debug view (`useDebugView`) of a host that answers by hand: only the latest reply shows, while of the shown
 * publication, lineage and trace.
 */

let useDebugView: (
  player: {
    readonly session: Readonly<Ref<unknown>>;
    readonly debugTracing: Readonly<Ref<boolean>>;
    readonly traceId: Readonly<Ref<number | null>>;
    debugView(
      request: DebugViewRequest,
      issuer?: PlayerSession["lineage"] | null,
    ): Promise<DebugView | null>;
  },
  request: () => DebugViewRequest | null,
  issuer?: () => PlayerSession["lineage"] | null,
) => Readonly<Ref<(DebugView & { readonly issuer: PlayerSession["lineage"] }) | null>>;
let variablesPaging: () => {
  issuer(): object | null;
  pages(): Record<string, number>;
  count(key: string): number;
  more(key: string): void;
  receive(view: { readonly issuer: object }): void;
};

before(async () => {
  const views = await loadPlayerModule("player/vue/src/debug/useDebugView.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is its composable.
  useDebugView = views.useDebugView as typeof useDebugView;
  // EVIDENCE: validation: the same module's page counts of the Variables view.
  variablesPaging = views.variablesPaging as typeof variablesPaging;
});

/** Recent chat, with the newest message closed and the tree state `trees`. */
const recent = (trees: DebugViewRequest["trees"] = {}): DebugViewRequest => ({
  messages: { limit: 20, openNewest: false },
  selected: null,
  variables: null,
  image: false,
  trees,
});

const settle = async () => {
  for (let index = 0; index < 5; index += 1) await nextTick();
};

test("a view's reply that a newer publication overtook never shows", async (context) => {
  const lineage = {};
  const session = shallowRef({ lineage, revision: 1 });
  const replies: ((revision: number) => void)[] = [];
  const player = {
    session,
    debugTracing: ref(true),
    traceId: ref<number | null>(7),
    debugRecovery: ref(null),
    debugView: () =>
      new Promise<DebugView & { readonly issuer: PlayerSession["lineage"] }>((resolve) =>
        replies.push((revision) =>
          resolve({
            revision,
            traceId: 7,
            status: null,
            messages: null,
            selected: null,
            variables: [],
            image: null,
            issuer: lineage,
          }),
        ),
      ),
  };
  const active = ref(true);
  const scope = effectScope();
  context.after(() => scope.stop());
  const view = scope.run(() => useDebugView(player, () => (active.value ? recent() : null)))!;
  const shown = () => view.value?.revision ?? null;
  replies.pop()!(1);
  await settle();
  assert.equal(shown(), 1);
  // A newer publication asks again; while the tab is hidden, another shows, and then that reply arrives.
  session.value = { lineage, revision: 2 };
  await settle();
  assert.equal(shown(), null, "an older publication's view does not stay shown");
  const second = replies.pop()!;
  active.value = false;
  await settle();
  session.value = { lineage, revision: 3 };
  await settle();
  second(2);
  await settle();
  assert.equal(shown(), null, "the overtaken reply never shows");
  active.value = true;
  await settle();
  replies.pop()!(3);
  await settle();
  assert.equal(shown(), 3);
});

test("the Variables view's page counts follow the reply that gave their keys: a reply that passed the host's check before another session showed never shows, and that session's first reply drops every count but the globals'", async (context) => {
  const lineageA = {};
  const lineageB = {};
  const sessionA = { lineage: lineageA, revision: 1 };
  const sessionB = { lineage: lineageB, revision: 1 };
  // As the host holds it, unwrapped: a publication is plain data.
  const session = shallowRef<object | null>(sessionA);
  const asked: { readonly issuer: PlayerSession["lineage"] | null; readonly pages: unknown }[] = [];
  const replies: ((issuer: PlayerSession["lineage"]) => void)[] = [];
  const player = {
    session,
    debugTracing: ref(true),
    traceId: ref<number | null>(7),
    debugRecovery: ref(null),
    debugView: (request: DebugViewRequest, issuer: PlayerSession["lineage"] | null = null) => {
      asked.push({ issuer, pages: request.variables?.pages ?? null });
      return new Promise<DebugView & { readonly issuer: PlayerSession["lineage"] }>((resolve) =>
        replies.push((by) =>
          resolve({
            revision: 1,
            traceId: 7,
            status: null,
            messages: null,
            selected: null,
            variables: [],
            image: null,
            issuer: by,
          }),
        ),
      );
    },
  };
  const active = ref(true);
  const scope = effectScope();
  context.after(() => scope.stop());
  const paging = variablesPaging();
  const view = scope.run(() => {
    const made = useDebugView(
      player,
      () =>
        active.value
          ? {
              messages: null,
              selected: null,
              variables: { filter: "", pages: paging.pages() },
              image: false,
              trees: {},
            }
          : null,
      paging.issuer,
    );
    watch(made, (shown) => shown !== null && paging.receive(shown));
    return made;
  })!;
  const shownIssuer = () => view.value?.issuer;
  replies.pop()!(lineageA);
  await settle();
  assert.equal(shownIssuer(), lineageA);
  // A's own counts, asked under A's issuer; its reply passes the host's check while A shows.
  paging.more("root:1");
  paging.more("globals");
  await settle();
  assert.deepEqual(asked.at(-1), { issuer: lineageA, pages: { "root:1": 2, globals: 2 } });
  // The latest request's reply; replies to the requests it replaced would not show anyway.
  const heldA = replies.pop()!;
  replies.length = 0;
  // B shows, of equal revision and trace, while the tab is hidden; then A's reply arrives.
  session.value = sessionB;
  active.value = false;
  await settle();
  heldA(lineageA);
  await settle();
  assert.equal(shownIssuer(), undefined, "A's reply does not show while B does");
  assert.equal(paging.count("root:1"), 2, "nor does it touch the counts");
  // Shown again: the request still names A's issuer, which the page's bridge refuses for B's groups but the globals.
  active.value = true;
  await settle();
  assert.deepEqual(asked.at(-1), { issuer: lineageA, pages: { "root:1": 2, globals: 2 } });
  replies.pop()!(lineageB);
  await settle();
  assert.equal(shownIssuer(), lineageB);
  assert.equal(paging.count("root:1"), 1, "B's group of an equal key starts at its first page");
  assert.equal(paging.count("globals"), 2, "the globals keep their count");
  assert.deepEqual(asked.at(-1), { issuer: lineageB, pages: { globals: 2 } });
  // B's own next page, under B's issuer.
  paging.more("root:1");
  await settle();
  assert.deepEqual(asked.at(-1), { issuer: lineageB, pages: { globals: 2, "root:1": 2 } });
  // Hidden and shown again on one session: the counts stay.
  replies.pop()?.(lineageB);
  active.value = false;
  await settle();
  active.value = true;
  await settle();
  assert.equal(paging.count("root:1"), 2);
});

test("a lost session's view held for its publication and request, as the host admits it, is not asked again", async (context) => {
  const lineage = {};
  const session = shallowRef({ lineage, revision: 1 });
  const debugRecovery = ref<string | null>(null);
  const asked: ((view: DebugView & { readonly issuer: PlayerSession["lineage"] }) => void)[] = [];
  const player = {
    session,
    debugTracing: ref(false),
    traceId: ref<number | null>(null),
    debugRecovery,
    debugView: () =>
      new Promise<DebugView & { readonly issuer: PlayerSession["lineage"] }>((resolve) =>
        asked.push(resolve),
      ),
  };
  const issuer = ref<PlayerSession["lineage"] | null>(null);
  const variables: DebugViewRequest = { ...recent(), variables: { filter: "", pages: {} } };
  const scope = effectScope();
  context.after(() => scope.stop());
  const view = scope.run(() =>
    useDebugView(
      player,
      () => variables,
      () => issuer.value,
    ),
  )!;
  asked[0]!({
    revision: 1,
    traceId: null,
    status: null,
    messages: null,
    selected: null,
    variables: [],
    image: null,
    issuer: lineage,
  });
  await settle();
  // The reply names its issuer, which asks again; the engine is lost before that reply, its view still shown.
  issuer.value = lineage;
  await settle();
  assert.equal(asked.length, 2);
  session.value = { lineage, revision: 1 };
  debugRecovery.value = "reserved";
  await settle();
  assert.equal(asked.length, 2, "the held view is the one recovery would find: nothing is asked");
  assert.equal(view.value?.revision, 1);
});
