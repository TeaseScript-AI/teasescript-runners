import "../helpers/player/animation-frames.js";
import assert from "node:assert/strict";
import baseTest, { before, type TestContext } from "node:test";
import { effectScope, watch, type Ref } from "vue";

import type * as CompileProject from "../../player/runtime/compile-project.js";
import type * as InProcess from "../helpers/bridge/in-process.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type * as RuntimeAdapter from "../../player/runtime/runtime-adapter.js";
import type { PlayerRuntimeSessionOptions } from "../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeForeground,
  playerRuntimePacingGate,
  type PlayerSession,
  type PlayerSessionView,
} from "../../player/runtime/runtime-view.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import {
  presentedAction,
  runtimeInput,
  type Intent,
  type RuntimeInput,
} from "../helpers/player/player-input.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { reportsInto } from "../helpers/player/rewind-host.js";
import { until } from "../helpers/player/worker-topology.js";
import type { ClockTicket } from "../../player/runtime/clock-ticket.js";
import { clockTicket } from "../helpers/clock-ticket.js";
import type { InputSectionHost } from "../../player/vue/src/session/runtime-input.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import { scriptSource, sourceStart, type PlanStart } from "../helpers/prepared-plan.js";
import type { StartOptions } from "../../player/engine-bridge/ops/session.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** Ends the capture `reportsInto` began, at the check of what it captured, so that a later host error prints again. */
function endCapture() {
  // EVIDENCE: fixture: `reportsInto` replaced `console.error` by a mock of the test's context, a proxy whose `mock` a read finds but `in` does not.
  const capture: unknown = (console.error as { readonly mock?: unknown }).mock;
  assert.ok(
    typeof capture === "object" &&
      capture !== null &&
      "restore" in capture &&
      typeof capture.restore === "function",
    "the capture reportsInto began",
  );
  capture.restore();
}

/*
 * The Playroom's input through the production intents and the input chain. A session that loses the UI while its
 * observation is in transit opens no tab and posts nothing; after the post it shows nothing more of the answer, but a
 * stop shows an answer already dispatched. Input ops read no basis, though the stop fence still refuses them. A storage
 * write is stored and acknowledged once, even if shown pending again; a Debug edit is stored once.
 */

interface InputHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly bridge: Promise<PlayerBridge>;
  readonly inputSection: unknown;
  observe(): Promise<PlayerSession | null>;
  prepare(create: PlanStart): void;
  prepareRestore(restored: PlayerSession): void;
  activate(): Promise<void>;
  reportHostError(error: unknown): void;
  update(next: PlayerSession): void;
  pressPermanentButton(buttonId: number): Promise<void>;
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  editSavedData(edit: {
    readonly key: string;
    readonly value: SerializableRuntimeValue;
    readonly expected: SerializableRuntimeValue | undefined;
  }): Promise<{ readonly kind: string; readonly live?: boolean }>;
  readonly images: {
    store(
      file: File,
      request: { readonly types: null; readonly mime: null },
    ): Promise<{ readonly reference: string } | { readonly message: string }>;
    discard(reference: string): void;
  };
  resolveAsset(path: string): string | null;
  readonly imageCapture: {
    readonly view: Readonly<Ref<{ readonly ready: boolean } | null>>;
    choose(reference: string): boolean;
    answer(input: "button"): Intent;
  };
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly scriptStorage?: ScriptStorageProvider;
  readonly decodeImage?: () => Promise<{ readonly width: number; readonly height: number }>;
}) => InputHost;
let facade: typeof InProcess;
let compiler: typeof CompileProject;
let adapter: typeof RuntimeAdapter;
let input: RuntimeInput;

before(async () => {
  const module = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: the bundle the composable runs in, whose facade reaches its sessions.
  facade = (await loadPlayerModule("tests/helpers/bridge/in-process.ts")) as typeof facade;
  // EVIDENCE: validation: the bundle's compiler module, from the same module graph.
  compiler = (await loadPlayerModule("player/runtime/compile-project.ts")) as typeof compiler;
  // EVIDENCE: validation: the bundle's adapter, whose sessions the facade's host holds.
  adapter = (await loadPlayerModule("player/runtime/runtime-adapter.ts")) as typeof adapter;
  input = await runtimeInput();
});

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const turn = () => new Promise((resolve) => setImmediate(resolve));
async function settle(turns = 10) {
  for (let index = 0; index < turns; index += 1) await turn();
}
/** Waits `ms` of real time: a storage write is reported in a later task (`setTimeout`), then acknowledged. */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A Playroom on a host that replies after `delayMs`, in a browser surface with event targets and silent audio. */
async function mount(
  context: TestContext,
  {
    delayMs = 250,
    scriptStorage,
  }: { delayMs?: number | null; scriptStorage?: ScriptStorageProvider } = {},
) {
  const surface = {
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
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
  // `delayMs: null`: each reply arrives on a microtask, as in production.
  const bridge = facade.createInProcessBackend(BUILD, {
    ...(delayMs === null ? {} : { delayMs }),
    packageBuild: servedBuild,
  });
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      bridge: Promise.resolve(bridge),
      decodeImage: async () => ({ width: 1, height: 1 }),
      ...(scriptStorage === undefined ? {} : { scriptStorage }),
    }),
  )!;
  context.after(() => {
    scope.stop();
    bridge.client.terminate();
  });
  await host.bridge;
  if (scriptStorage !== undefined) await host.loadScriptStorage();
  return { bridge, host, scope, posted: track(context, bridge) };
}

/**
 * The ops each section of `bridge` posts, in order, with their arguments; `on(op, …)` runs once when `op` is posted, and
 * `replied` lists the replies' ops as they arrive; each post says whether its own reply has. `arrivals()` counts the
 * replies to sections and to requests alike, and each post has its own reply's place among them.
 */
function track(context: TestContext, bridge: PlayerBridge) {
  // Each post, with whether its own reply has arrived, and its place among all arrivals (1 for the first).
  const posts: {
    readonly op: string;
    readonly args: Record<string, unknown>;
    readonly basis: number | null;
    replied: boolean;
    arrival: number | null;
  }[] = [];
  const replied: string[] = [];
  let arrivals = 0;
  const hooks = new Map<string, () => void>();
  // The mocks forward each op as it is sent, whatever it is: the client as its transport carries requests.
  const client = untypedClient(bridge.client);
  const request = client.request.bind(client);
  context.mock.method(client, "request", (...args: Parameters<typeof request>) =>
    request(...args).finally(() => void (arrivals += 1)),
  );
  const section = client.section.bind(client);
  context.mock.method(
    client,
    "section",
    (session: string, ticket: ClockTicket, body: Parameters<typeof section>[2]) =>
      section(session, ticket, (send) =>
        body((op, args, basis, onReply) => {
          // EVIDENCE: fixture: the ops of this file's tests post record arguments.
          const record = args as Record<string, unknown>;
          const post: (typeof posts)[number] = {
            op,
            args: record,
            basis,
            replied: false,
            arrival: null,
          };
          posts.push(post);
          const sent = send(op, args, basis, onReply);
          const hook = hooks.get(op);
          hooks.delete(op);
          hook?.();
          return sent.then((reply) => {
            post.replied = true;
            replied.push(op);
            post.arrival = ++arrivals;
            return reply;
          });
        }),
      ),
  );
  return {
    posts,
    replied,
    arrivals: () => arrivals,
    ops: () => posts.map((post) => post.op),
    on: (op: string, hook: () => void) => void hooks.set(op, hook),
  };
}

/** A Start of `script` with the clock at 0, prepared for `host`'s host (`sourceStart`); `extra` adds options read at the activation. */
const startOf = (
  host: { readonly bridge: Promise<PlayerBridge> },
  script: string,
  extra: () => Omit<StartOptions, "debugMode"> = () => ({}),
) => sourceStart(host.bridge, script, () => ({ ...extra(), wallClockMs: 0 }));

async function start(host: InputHost, script: string, storage = false) {
  host.prepare(await startOf(host, script, () => (storage ? host.scriptStorageOptions() : {})));
  await host.activate();
  assert.ok(host.session.value);
  return host.session.value;
}

/** Answers the presented interaction with `intent` through the input chain, as a control does. */
function answer(host: InputHost, intent: Intent, presented = presentedAction(host.session.value!)) {
  return input.runInput(host.inputSection, presented, presentedAction, intent);
}

const options = (session: PlayerSessionView) => {
  const foreground = playerRuntimeForeground(session);
  assert.ok(foreground?.kind === "choose");
  return foreground.options;
};
const said = (host: InputHost) =>
  host.session.value?.transcriptEntries.map((entry) => entry.text) ?? [];

const CONTROLS = [
  'let name = askText "Name?"',
  'say "hi ${name}", instant',
  'let pick = askChoice "A", "B"',
  'showButton "Go"',
  'let answers = askForm fields: { first: { type: "text", text: "First" } }',
  'let skipped = askImage("Skip", allowSkip: true)',
  'showPopup "Done"',
  'exportText("Plain")',
  'let imported = importText(title: "Notes")',
  'let dropped = importText(title: "More")',
  'openUrl("https://example.com")',
  'say "end", instant',
  "exit",
].join("\n");

test("every control answers with its op and how the player answered", async (context) => {
  // Each answer is awaited before the next and nothing is asserted while a reply is in transit.
  const { host, posted } = await mount(context, { delayMs: null });
  await start(host, CONTROLS);
  const steps: readonly (readonly [string, () => Intent])[] = [
    ["composer", () => input.intents.composer("Ann", "enter")],
    ["choice", () => input.intents.choice(options(host.session.value!)[1]!.id, "button")],
    ["button", () => input.intents.choice(null, "preselectedKey")],
    ["step", () => input.intents.formStep("first", undefined)],
    ["clear", () => input.intents.formClear],
    ["dismiss", () => input.intents.formDismiss],
    ["step again", () => input.intents.formStep("first", undefined)],
  ];
  for (const [name, intent] of steps)
    assert.equal((await answer(host, intent())).kind, "answered", name);
  const drafted = await input.draftInput(
    host.inputSection,
    { actionId: presentedAction(host.session.value!)!, fieldId: "first" },
    "Bo",
  );
  assert.ok(drafted.taken && drafted.session, "the draft updated the form");
  for (const [name, intent] of [
    ["submit", input.intents.formSubmit("Bo", "button")],
    ["skip", input.intents.imageSkip("button")],
    ["popup", input.intents.popupClose("button")],
    ["export", input.intents.exportClose("button")],
    ["import", input.intents.importText("notes", "button")],
    ["cancel import", input.intents.importCancel("button")],
    ["url", input.intents.url(() => true, "button")],
  ] as const)
    assert.equal((await answer(host, intent)).kind, "answered", name);
  assert.deepEqual(
    posted.posts.map((post) => [post.op, post.args.input ?? null]),
    [
      ["submitComposer", "enter"],
      ["selectChoice", "button"],
      ["activateButton", "preselectedKey"],
      ["stepFormField", null],
      ["clearFormField", null],
      ["dismissFormField", null],
      ["stepFormField", null],
      ["draftForm", null],
      ["submitForm", "button"],
      ["skipImage", "button"],
      ["closePopup", "button"],
      ["closeExport", "button"],
      ["importText", "button"],
      ["cancelImport", "button"],
      ["openUrl", "button"],
    ],
  );
  // Each answer carries its observation, one message (#6970); the draft, under a row that observes nothing, none.
  assert.deepEqual(
    posted.posts.filter((post) => !("observe" in post.args)).map((post) => post.op),
    ["draftForm"],
  );
  assert.equal(host.session.value?.state.status, "halted");
  assert.ok(said(host).includes("hi Ann") && said(host).includes("end"), said(host).join(" | "));
});

test("the composer's text is the one of the click, also when the player types before the answer's section runs", async (context) => {
  const { host, posted } = await mount(context);
  await start(
    host,
    'let name = askText "Name?"\nsay "hi ${name}", instant\nshowButton "End"\nexit',
  );
  let typed = "One";
  const answering = answer(host, input.intents.composer(typed, "enter"));
  typed = "OneX";
  assert.equal((await answering).kind, "answered");
  assert.equal(posted.posts.find((post) => post.op === "submitComposer")?.args.text, "One");
  assert.ok(said(host).includes("hi One"));
});

test("an input to an action no longer presented posts no op", async (context) => {
  const { host, posted } = await mount(context);
  await start(host, 'let pick = askChoice "A", "B"\nexit');
  const presented = presentedAction(host.session.value!)!;
  const result = await answer(host, input.intents.choice(null, "button"), presented + 1);
  assert.equal(result.kind, "unavailable");
  assert.deepEqual(posted.ops(), []);
});

for (const gate of ["shown", "ended"] as const)
  test(`a pacing skip ${gate === "shown" ? "posts skipPacing with the shown gate's action ID and its observation" : "whose own observation ends the gate skips nothing, and the gate ends by its time"}`, async (context) => {
    let now = 1_000;
    context.mock.method(performance, "now", () => now);
    const { host, posted } = await mount(context, { delayMs: null });
    await start(host, 'say "paced"\nshowButton "Next"\nexit');
    const presented = playerRuntimePacingGate(host.session.value!);
    assert.ok(presented?.skippable);
    // The skip carries the clock's now, which the host observes first: past the gate's deadline, it ends the gate.
    if (gate === "ended") now += 60_000;
    const result = await input.runInput(
      host.inputSection,
      presented.actionId,
      (session) => playerRuntimePacingGate(session)?.actionId,
      input.intents.pacing,
    );
    const skips = posted.posts.filter((post) => post.op === "skipPacing");
    assert.equal(result.kind, gate === "shown" ? "answered" : "unanswered");
    assert.deepEqual(
      skips.map((post) => [post.args.actionId, "observe" in post.args]),
      [[presented.actionId, true]],
    );
    assert.deepEqual(posted.ops(), ["skipPacing"], "one message");
    assert.equal(
      host.session.value!.state.foregroundAction?.kind,
      "interaction",
      "the button shows",
    );
  });

test("a pacing skip whose own observation passes its gate on to the next message skips nothing: the next message keeps its reading time", async (context) => {
  let now = 1_000;
  context.mock.method(performance, "now", () => now);
  const { host } = await mount(context, { delayMs: null });
  await start(host, 'say "paced"\nsay "the next paced message, longer than the first"\nexit');
  const first = playerRuntimePacingGate(host.session.value!);
  assert.ok(first?.skippable);
  // The press lands just past the first gate's deadline, before any wake observed it.
  now += first.deadlineMs - host.session.value!.state.observedSessionTimeMs + 1;
  const result = await input.runInput(
    host.inputSection,
    first.actionId,
    (session) => playerRuntimePacingGate(session)?.actionId,
    input.intents.pacing,
  );
  assert.equal(result.kind, "unanswered");
  const next = playerRuntimePacingGate(host.session.value!);
  assert.ok(next !== null && next.actionId !== first.actionId, "the next message's gate shows");
});

test("an answer whose time limit ran out before the clock observed it is stale by the observation it carries: the limit's branch shows", async (context) => {
  let now = 1_000;
  context.mock.method(performance, "now", () => now);
  const { host, posted } = await mount(context, { delayMs: null });
  await start(host, 'showButton "Go", timeout: 1 s\nsay "after", instant\nshowButton "End"\nexit');
  const presented = presentedAction(host.session.value!);
  // The tap comes after the limit and before any wake observed it: the host observes first, in the answer's op.
  now += 1_500;
  const result = await answer(host, input.intents.choice(null, "button"), presented);
  assert.deepEqual([result.kind, result.outcome?.kind], ["answered", "staleAction"]);
  assert.deepEqual(posted.ops(), ["activateButton"]);
  assert.deepEqual(said(host), ["after"]);
  assert.notEqual(presentedAction(host.session.value!), presented);
});

test("a request still queued in the host at a stop is refused without effect, and the chain retires", async (context) => {
  const { bridge, host, posted } = await mount(context);
  await start(host, 'let pick = askChoice "A", "B"\nexit');
  // The host awaits a `prepare`, so the answer, which carries its observation, waits behind it in the host.
  const compiling = bridge.client.request("prepare", { source: scriptSource("exit") });
  const answering = answer(host, input.intents.choice(null, "button"));
  const reported: unknown[] = [];
  reportsInto(context, reported);
  const failure = new TypeError("a component failed");
  host.reportHostError(failure);
  endCapture();
  assert.deepEqual(reported, [failure]);
  await compiling;
  const result = await answering;
  assert.equal(result.kind, "retired");
  assert.deepEqual(posted.ops(), ["activateButton"]);
  assert.equal(host.hostError.value, "TypeError");
  assert.equal(host.session.value?.state.status, "waiting");
});

test("an answer dispatched before a stop shows through the stop's commit, and nothing after the stop line", async (context) => {
  const { bridge, host, posted } = await mount(context);
  await start(
    host,
    'let pick = askChoice "A", "B"\nsay "picked ${pick}", instant\nshowButton "End"\nexit',
  );
  const afterStop: unknown[] = [];
  const stopWatch = watch(
    host.session,
    (shown) => {
      if (host.hostError.value !== null) afterStop.push(shown?.revision);
    },
    { flush: "sync" },
  );
  context.after(stopWatch);
  const reported: unknown[] = [];
  reportsInto(context, reported);
  const failure = new TypeError("a component failed");
  posted.on("selectChoice", () => queueMicrotask(() => host.reportHostError(failure)));
  const result = await answer(
    host,
    input.intents.choice(options(host.session.value!)[1]!.id, "button"),
  );
  await settle();
  endCapture();
  assert.deepEqual(reported, [failure]);
  assert.equal(result.kind, "retired", "no feedback after the stop");
  assert.equal(host.hostError.value, "TypeError");
  assert.ok(said(host).includes("picked B"), "the dispatched answer shows");
  assert.equal(bridge.frozen(host.session.value!), true);
  assert.equal(host.session.value, bridge.latest(host.session.value!));
  assert.deepEqual(afterStop, []);
});

for (const interference of ["a replacement", "an unmount"] as const)
  test(`${interference} while an answer's reply is in transit shows nothing of the old session`, async (context) => {
    const { host, scope, posted } = await mount(context);
    const replacement = await startOf(host, 'say "replacement", instant\nshowButton "New"\nexit');
    await start(
      host,
      'let pick = askChoice "A", "B"\nsay "picked ${pick}", instant\nshowButton "End"\nexit',
    );
    let replaced: Promise<void> = Promise.resolve();
    let atStart: PlayerSession | null = null;
    posted.on("selectChoice", () => {
      atStart = host.session.value;
      if (interference === "an unmount") scope.stop();
      else {
        host.prepare(replacement);
        replaced = host.activate();
      }
    });
    const result = await answer(
      host,
      input.intents.choice(options(host.session.value!)[1]!.id, "button"),
    );
    await replaced;
    await settle();
    assert.equal(result.kind, "retired");
    if (interference === "an unmount") assert.equal(host.session.value, atStart);
    else assert.deepEqual(said(host), ["replacement"]);
  });

test("a blocked tab posts no answer, so its button stays; a tab opens before its answer is posted, which carries the observation", async (context) => {
  const { host, posted } = await mount(context);
  await start(host, 'openUrl("https://example.com")\nsay "after", instant\nexit');
  const blocked = await answer(
    host,
    input.intents.url(() => false, "button"),
  );
  assert.equal(blocked.kind, "unanswered");
  assert.equal(posted.ops().includes("openUrl"), false);
  assert.equal(playerRuntimeForeground(host.session.value!)?.kind, "open-url");
  const order: string[] = [];
  const opened = await answer(
    host,
    input.intents.url(() => {
      order.push(`effect after ${posted.replied.join(",")}; posted ${posted.ops().join(",")}`);
      return true;
    }, "button"),
  );
  assert.equal(opened.kind, "answered");
  assert.deepEqual(order, ["effect after ; posted "]);
  assert.deepEqual(posted.ops(), ["openUrl"]);
});

for (const target of ["an answer", "the pacing skip"] as const)
  test(`${target} is not refused when the session changed while its requests waited in the host`, async (context) => {
    const { bridge, host, posted } = await mount(context, { delayMs: 50 });
    await start(
      host,
      target === "an answer"
        ? 'timer async 10 ms {\n    say "tick", instant\n}\nlet pick = askChoice "A", "B"\nsay "picked ${pick}", instant\nshowButton "End"\nexit'
        : 'timer async 10 ms {\n    say "tick", instant\n}\nsay "paced"\nsay "next", instant\nshowButton "End"\nexit',
    );
    // The host awaits a `prepare`; the input's requests wait behind it while a facade call changes the session.
    const compiling = bridge.client.request("prepare", { source: scriptSource("exit") });
    const shown = host.session.value!;
    // The input waits for its turn behind a section of the session, so the page hide's observation is admitted while
    // the input's own has not run yet, and that one, at its turn, retires it.
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    const holding = bridge.section(shown, clockTicket(), () => opened);
    const answering =
      target === "an answer"
        ? answer(host, input.intents.choice(options(shown)[1]!.id, "button"))
        : input.runInput(
            host.inputSection,
            playerRuntimePacingGate(shown)?.actionId,
            (session) => playerRuntimePacingGate(session)?.actionId,
            input.intents.pacing,
          );
    // A page-hide opportunity for the stale session: the clock's observation, queued behind the input.
    window.dispatchEvent(new Event("pagehide"));
    const changed = facade.hatch(shown, (current) =>
      adapter.observePlayerRuntimeTime(current, 20, []),
    );
    assert.notEqual(
      changed.session.revision,
      shown.revision,
      "the facade call changed the session",
    );
    open();
    await holding;
    await compiling;
    const result = await answering;
    // Each publication from here on, as the number of replies that had arrived when it was shown.
    const published: number[] = [];
    context.after(
      watch(host.session, () => void published.push(posted.arrivals()), { flush: "sync" }),
    );
    await settle();
    assert.equal(result.kind, "answered");
    assert.equal(host.hostError.value, null);
    // The input's op is posted once.
    const ops = posted.ops().filter((op) => op !== "observeInput" && op !== "observeTime");
    assert.equal(ops.length, 1, `one op besides the observations: ${ops.join(", ")}`);
    // The clock's observations travel in sections of the session (`observeTime`, at their queue turn), so the tracker
    // sees them. The page hide's is the first queued behind the input, whose own observation retires it: it still
    // reaches the host (the barrier), and publishes nothing.
    const inputAt = posted.posts.findIndex((post) => post.op === ops[0]);
    const hidden = posted.posts.slice(inputAt + 1).find((post) => post.op === "observeTime");
    assert.ok(
      hidden !== undefined,
      "the page hide's observation reaches the host, queued behind the input",
    );
    // Its own reply arrives a host delay later; what it publishes, it publishes before the next reply arrives.
    for (let waited = 0; !hidden.replied; waited += 10) {
      assert.ok(waited < 2_000, "the page hide's observation has its reply");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await settle();
    assert.deepEqual(
      published.filter((arrived) => arrived === hidden.arrival),
      [],
      "the retired observation publishes nothing",
    );
    // The 10 ms script timer's deadline wakes the clock in real time, racing this test's steps under the 50 ms host
    // delay. Admitted before the synchronous steps above, its observation is for the stale session (revision 1), which
    // the facade call then replaced, and the input's observation retires it: none or one such. Admitted after them, it
    // queues behind the page hide's and nothing retires it: it publishes once its own reply arrives, a host delay after
    // the page hide's, so the check above counts only what was shown before that next reply.
    const deadlines = posted.posts.slice(0, inputAt).filter((post) => post.op === "observeTime");
    assert.ok(deadlines.length <= 1, `at most one deadline observation: ${deadlines.length}`);
    for (const deadline of deadlines)
      assert.equal(deadline.basis, shown.revision, "for the stale session");
  });

/** A provider that keeps what it stored, records each write, and settles each as `settle` decides. */
function provider(settle: (key: string) => Promise<void> = async () => {}) {
  const stored = new Map<string, SerializableRuntimeValue>();
  const writes: string[] = [];
  const storage: ScriptStorageProvider = {
    scope: "test",
    load: async () => [...stored].map(([key, value]) => ({ key, value })),
    write: async (key, value) => {
      writes.push(key);
      await settle(key);
      stored.set(key, value);
    },
    replace: async () => {},
    clear: async () => {},
  };
  return { storage, writes, stored };
}

test("a storage write's acknowledgement is not refused when the session changed while it waited in the host", async (context) => {
  // Debug's mode changes the session (#3027).
  let stored!: () => void;
  const store = provider(() => new Promise<void>((resolve) => (stored = resolve)));
  const { bridge, host, posted } = await mount(context, {
    delayMs: null,
    scriptStorage: store.storage,
  });
  await start(
    host,
    'showButton "Go"\nsave 1 as "kept"\nsay "saved", instant\nshowButton "End"\nexit',
    true,
  );
  assert.equal((await answer(host, input.intents.choice(null, "button"))).kind, "answered");
  assert.deepEqual(store.writes, ["kept"]);
  // The write settles; its report waits for a task (`setTimeout`), which the test runs once the host awaits a
  // `prepare`. So the acknowledgement is posted while the host awaits it, and waits behind it in the host; a facade call
  // then changes the session's state (Debug's `debugMode`) before the acknowledgement's dispatch.
  context.mock.timers.enable({ apis: ["setTimeout"] });
  stored();
  await settle(3);
  let compiled = false;
  let queued = false;
  let changed = false;
  posted.on("completeStorageWrite", () => {
    queued = !compiled;
    const shown = host.session.value!;
    const set = facade.hatch(shown, (session) => adapter.setPlayerRuntimeDebugMode(session, true));
    changed = set.outcome.kind === "set" && set.session.revision !== shown.revision;
  });
  const compiling = bridge.client
    .request("prepare", { source: scriptSource("exit") })
    .then(() => (compiled = true));
  context.mock.timers.tick(0);
  await compiling;
  await settle();
  assert.equal(queued, true, "the acknowledgement waited behind the host's `prepare`");
  assert.equal(changed, true, "the session changed while the acknowledgement waited");
  assert.equal(posted.ops().filter((op) => op === "completeStorageWrite").length, 1);
  assert.deepEqual(store.writes, ["kept"]);
  assert.ok(said(host).includes("saved"), "the acknowledgement was accepted");
  assert.equal(host.hostError.value, null);
});

test("a storage write is stored and acknowledged once, also when a publication shows it pending again before its acknowledgement", async (context) => {
  let stored!: () => void;
  const store = provider(() => new Promise<void>((resolve) => (stored = resolve)));
  const { host, posted } = await mount(context, { delayMs: 50, scriptStorage: store.storage });
  await start(
    host,
    'showButton "Go"\nsave 1 as "kept"\nsay "saved", instant\nshowButton "End"\nexit',
    true,
  );
  assert.equal((await answer(host, input.intents.choice(null, "button"))).kind, "answered");
  assert.deepEqual(store.writes, ["kept"]);
  // The clock's observation, half a second later, holds the session's section when the write is stored: the
  // acknowledgement waits behind it, and the observation's publication still shows the write pending.
  const now = performance.now() + 500;
  context.mock.method(performance, "now", () => now);
  const before = host.session.value!;
  const observing = host.observe();
  stored();
  await observing;
  assert.notEqual(host.session.value?.revision, before.revision, "the observation published");
  await until(
    () => posted.ops().includes("completeStorageWrite") && said(host).includes("saved"),
    "the acknowledgement shown",
    "host",
  );
  // A second write or acknowledgement would come within this time.
  await wait(200);
  assert.deepEqual(store.writes, ["kept"], "one provider write");
  assert.equal(posted.ops().filter((op) => op === "completeStorageWrite").length, 1);
  assert.ok(said(host).includes("saved"));
});

for (const interference of ["a replacement", "a stop", "an unmount"] as const)
  test(`${interference} while a storage write's acknowledgement is in transit shows nothing more of the old session`, async (context) => {
    const store = provider();
    const { bridge, host, scope, posted } = await mount(context, {
      delayMs: 50,
      scriptStorage: store.storage,
    });
    const replacement = await startOf(host, 'say "replacement", instant\nshowButton "New"\nexit');
    await start(
      host,
      'showButton "Go"\nsave 1 as "kept"\nsay "saved", instant\nshowButton "End"\nexit',
      true,
    );
    let replaced: Promise<void> = Promise.resolve();
    const reported: unknown[] = [];
    reportsInto(context, reported);
    const failure = new TypeError("a component failed");
    // The acknowledgement is posted after the answer, once the write is stored in a later task.
    let interfered!: () => void;
    const interfering = new Promise<void>((resolve) => (interfered = resolve));
    posted.on("completeStorageWrite", () => {
      if (interference === "a replacement") {
        host.prepare(replacement);
        replaced = host.activate();
      } else if (interference === "a stop") host.reportHostError(failure);
      else scope.stop();
      interfered();
    });
    await answer(host, input.intents.choice(null, "button"));
    await interfering;
    await replaced;
    const atInterference = host.session.value;
    // The old session's acknowledgement reply would show within this time.
    await wait(200);
    endCapture();
    assert.deepEqual(reported, interference === "a stop" ? [failure] : []);
    assert.deepEqual(store.writes, ["kept"]);
    if (interference === "a replacement") assert.deepEqual(said(host), ["replacement"]);
    else if (interference === "an unmount") assert.equal(host.session.value, atInterference);
    else {
      // A dispatched acknowledgement shows through the stop's commit, as any reply before the stop line.
      assert.equal(host.hostError.value, "TypeError");
      assert.equal(host.session.value, bridge.latest(host.session.value!));
    }
  });

const EDITED = [
  'showButton "Go"',
  'save 2 as "kept"',
  'let edited: integer? = load "edited", default: null',
  'let kept: integer? = load "kept", default: null',
  'say "edited ${edited} kept ${kept}", instant',
  'showButton "End"',
  "exit",
].join("\n");

for (const when of ["while it waits for its section", "after it was posted"] as const)
  for (const [key, failing] of [
    ["edited", false],
    ["kept", false],
    ["kept", true],
  ] as const)
    test(`a Debug edit of "${key}" meets a script write${failing ? " that fails" : ""} that became pending ${when}, and is stored once`, async (context) => {
      const store = provider(async (written) => {
        if (failing && written === "kept" && store.writes.filter((k) => k === "kept").length > 1)
          throw new Error("denied");
      });
      const { bridge, host, posted } = await mount(context, {
        delayMs: 50,
        scriptStorage: store.storage,
      });
      await start(host, EDITED, true);
      let edit!: Promise<{ readonly kind: string; readonly live?: boolean }>;
      if (when === "while it waits for its section") {
        // The edit's section waits behind an input whose answer reaches the save.
        posted.on("activateButton", () => {
          edit = host.editSavedData({ key, value: 7, expected: undefined });
        });
        await answer(host, input.intents.choice(null, "button"));
      } else {
        // The edit is posted while the host awaits a `prepare`; a facade call then reaches the save.
        const compiling = bridge.client.request("prepare", { source: scriptSource("exit") });
        posted.on("applyStorageEdit", () => {
          const shown = host.session.value!;
          host.update(
            facade.hatch(shown, (session) => adapter.activatePlayerRuntimeButton(session))!.session,
          );
        });
        edit = host.editSavedData({ key, value: 7, expected: undefined });
        await compiling;
      }
      const result = await edit;
      await until(
        () => store.writes.filter((written) => written === key).length >= (key === "kept" ? 2 : 1),
        "the writes stored",
        "host",
      );
      // A further write would come within this time.
      await wait(200);
      assert.equal(
        store.writes.filter((written) => written === key).length,
        key === "kept" ? 2 : 1,
      );
      if (key === "kept" && !failing) assert.deepEqual(result, { kind: "overtaken" });
      else assert.deepEqual(result, { kind: "saved", live: true });
      assert.equal(host.hostError.value, null);
    });

test("a stored Debug edit the bridge cannot carry settles as saved, not live, and is stored once", async (context) => {
  const store = provider();
  const { host } = await mount(context, { delayMs: null, scriptStorage: store.storage });
  await start(host, EDITED, true);
  // The in-process port's clone refuses the edit's request, as a port refuses what it cannot clone: the refusal takes
  // the client's own path (encode and post inside `send`), after the edit is stored.
  const nativeClone = globalThis.structuredClone;
  let refusals = 0;
  // Read inside the clone, asserted after the edit: a throw in the clone would only be taken as the refusal.
  let storedAtPost: SerializableRuntimeValue | undefined;
  context.mock.method(
    globalThis,
    "structuredClone",
    (message: unknown, options?: StructuredSerializeOptions) => {
      if (
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "request" &&
        "op" in message &&
        message.op === "applyStorageEdit"
      ) {
        refusals += 1;
        storedAtPost = store.stored.get("edited");
        throw new DOMException("The value could not be cloned.", "DataCloneError");
      }
      return nativeClone(message, options);
    },
  );
  const result = await host.editSavedData({ key: "edited", value: 7, expected: undefined });
  assert.deepEqual(result, { kind: "saved", live: false });
  assert.deepEqual(store.writes, ["edited"]);
  assert.equal(host.hostError.value, null);
  assert.equal(refusals, 1, "refused once, at the port's clone");
  assert.equal(storedAtPost, 7, "stored before it is posted");
});

test("an image answer keeps its image held, also when the capture moved on before the answer settled", async (context) => {
  const { host, posted } = await mount(context);
  await start(host, 'let first = askImage("First")\nlet second = askImage("Second")\nexit');
  const choose = async (name: string) => {
    const stored = await host.images.store(new File([PNG], name), { types: null, mime: null });
    assert.ok("reference" in stored);
    assert.equal(host.imageCapture.choose(stored.reference), true);
    return stored.reference;
  };
  // Another image is chosen while the answer is in transit: the answered image stays, as the host admitted it.
  const first = await choose("first.png");
  const other = await host.images.store(new File([PNG], "other.png"), { types: null, mime: null });
  assert.ok("reference" in other);
  posted.on("answerImage", () => assert.equal(host.imageCapture.choose(other.reference), true));
  const answered = await answer(host, host.imageCapture.answer("button"));
  assert.equal(answered.kind, "answered");
  assert.equal(answered.outcome?.kind, "completed");
  assert.notEqual(host.resolveAsset(first), null, "the answered image stays held");
  // An image the store no longer holds is refused, as the held table says, and the preview returns.
  const second = await choose("second.png");
  host.images.discard(second);
  const refused = await answer(host, host.imageCapture.answer("button"));
  assert.equal(refused.kind, "answered");
  assert.equal(refused.outcome?.kind, "invalidPayload");
  assert.equal(host.imageCapture.view.value?.ready, true, "the preview returns");
});

test("a permanent button is pressed at the observed time, and a replaced session's press posts nothing", async (context) => {
  const { host, posted } = await mount(context);
  const replacement = await startOf(host, 'say "replacement", instant\nshowButton "New"\nexit');
  await start(
    host,
    'showPermanentButton "Tick" {\n    say "tick", instant\n}\nshowButton "End"\nexit',
  );
  await host.pressPermanentButton(1);
  await settle();
  assert.ok(said(host).includes("tick"));
  // A replacement while the press's observation is in transit: the press goes to neither session.
  let replaced: Promise<void> = Promise.resolve();
  posted.on("observeInput", () => {
    host.prepare(replacement);
    replaced = host.activate();
  });
  await host.pressPermanentButton(1);
  await replaced;
  await settle();
  assert.deepEqual(said(host), ["replacement"]);
  assert.equal(posted.ops().filter((op) => op === "pressPermanentButton").length, 1);
});

test("an input section names the clock's row it runs under (#1983)", () => {
  // Typed, never called: the type check decides that a sender names a row, and which rows input may name.
  const typed = (section: InputSectionHost) => {
    // @ts-expect-error -- no row.
    void section(async () => null);
    // @ts-expect-error -- a service's row is no input work.
    void section("service", async () => null);
    void section("inputDraft", async () => null);
  };
  assert.equal(typeof typed, "function");
});

// #2104: a failure of an input section reaches the page's reporter (`PlayerApp.vue`'s `onErrorCaptured` hands it to
// `reportHostError`), which stops the run that opened the section, never one a same-lineage Continue began since.
for (const transition of ["none", "same-lineage Continue"] as const)
  test(`a permanent button's failed press reaches the reporter and stops the run that pressed it (${transition})`, async (context) => {
    const reported: unknown[] = [];
    reportsInto(context, reported);
    const { bridge, host } = await mount(context, { delayMs: null });
    await start(
      host,
      'showPermanentButton "Tick" {\n    say "tick", instant\n}\nshowButton "End"\nexit',
    );
    // Run 1's press never reaches the host: its send fails once it is let go.
    const client = untypedClient(bridge.client);
    const section = client.section.bind(client);
    let fail: ((error: Error) => void) | null = null;
    let held = false;
    context.mock.method(
      client,
      "section",
      (session: string, ticket: ClockTicket, body: Parameters<typeof section>[2]) =>
        section(session, ticket, (send) =>
          body((op, args, basis, onReply) => {
            if (op !== "pressPermanentButton" || held) return send(op, args, basis, onReply);
            held = true;
            return new Promise((_, reject) => (fail = reject));
          }),
        ),
    );
    const failure = new TypeError("The press failed.");
    const press = host.pressPermanentButton(1).catch((error: unknown) => {
      assert.equal(error, failure, "the press rejects with its failure, as before");
      host.reportHostError(error);
    });
    for (let turns = 0; turns < 50 && !held; turns += 1) await turn();
    assert.ok(held, "run 1's press is in its section");
    const lineage = host.session.value!.lineage;
    let continued: Promise<void> | null = null;
    if (transition === "same-lineage Continue") {
      // Run 2 begins at once; its requests for the session wait for run 1's section.
      host.prepareRestore(host.session.value!);
      continued = host.activate();
      await settle();
    }
    fail!(failure);
    await press;
    await continued;
    await settle();
    assert.equal(host.session.value?.lineage, lineage, "the session shown keeps its lineage");
    if (transition === "none") {
      assert.equal(host.hostError.value, "TypeError", "the run that pressed stops");
      assert.deepEqual(reported, [failure]);
      endCapture();
      return;
    }
    assert.equal(host.hostError.value, null, "run 2 goes on");
    assert.deepEqual(reported, [], "run 1 retired: its failure stops nothing");
    endCapture();
    await host.pressPermanentButton(1);
    await settle();
    assert.deepEqual(said(host), ["tick"], "run 2 takes input");
  });

// #2052: when an answer's success reply cannot be posted, the host has run it and the page never sees it: the session
// can never publish again. Its input section's failure stops the session with a Playroom error instead.
test("an answer whose reply could not be posted stops the session with a Playroom error", async (context) => {
  const reported: unknown[] = [];
  reportsInto(context, reported);
  const { host, posted } = await mount(context, { delayMs: null });
  await start(host, 'let first = askText "First?"\nlet second = askText "Second?"\nexit');
  // The in-process host posts each reply through `structuredClone`: the answer's success reply fails there.
  const clone = globalThis.structuredClone;
  const opOf = new Map<unknown, unknown>();
  let failing = true;
  context.mock.method(
    globalThis,
    "structuredClone",
    (value: unknown, options?: StructuredSerializeOptions) => {
      if (typeof value === "object" && value !== null && "kind" in value && "id" in value) {
        if (value.kind === "request" && "op" in value) opOf.set(value.id, value.op);
        const success = value.kind === "reply" && "ok" in value && value.ok === true;
        if (failing && success && opOf.get(value.id) === "submitComposer") {
          failing = false;
          throw new Error("The reply could not be posted.");
        }
      }
      return clone(value, options);
    },
  );
  const result = await answer(host, input.intents.composer("one", "enter"));
  assert.equal(failing, false, "the answer's reply failed");
  assert.equal(result.kind, "retired", "the answer settles with its stopped session");
  assert.equal(host.hostError.value, "Error", "the session stops with a Playroom error");
  assert.equal(reported.length, 1);
  endCapture();
  assert.equal((await answer(host, input.intents.composer("two", "enter"))).kind, "retired");
  assert.equal(
    posted.ops().filter((op) => op === "submitComposer").length,
    1,
    "nothing more is sent",
  );
});
