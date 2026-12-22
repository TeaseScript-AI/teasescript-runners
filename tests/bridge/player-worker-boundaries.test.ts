import assert from "node:assert/strict";
import { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import type { PlayerBridge, SessionRequestOptions } from "../../player/runtime/player-bridge.js";
import type { OpResult, SessionOp } from "../../player/engine-bridge/op-catalogue.js";
import type { PlayerRuntimeSessionOptions } from "../../player/runtime/runtime-adapter.js";
import {
  activePlayerRuntimeInteraction,
  playerRuntimeForeground,
  playerRuntimePacingGate,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import {
  memoryKeptSessionStore,
  sessionImports,
  type KeptSessionStore,
  type SessionImports,
} from "../../player/persistence/kept-sessions.js";
import type { SessionTransfer } from "../../player/persistence/session-transfer.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { DEMO_PLAYER_PROFILE } from "../../player/demo-player-profile.js";
import { playerProfileFromInput } from "../../src/runtime/host-data/player-profile.js";
import type { RuntimeSnapshot } from "../../src/playback.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { presentedAction, runtimeInput, type Intent } from "../helpers/player/player-input.js";
import type { PlanStart } from "../helpers/prepared-plan.js";
import { buildStart, preparedBuild, servedBuilds } from "../helpers/player/generated-builds.js";
import { readForImport, type SessionRead } from "../helpers/player/transfer-read.js";
import { reportsInto } from "../helpers/player/host-error-reports.js";
import { headGenerations } from "../helpers/player/import-storage.js";
import {
  loadTopology,
  rerunRegistry,
  TOPOLOGIES,
  topologyBridge,
  until,
  type Topology,
  type TopologyBridge,
  withinHostTime,
} from "../helpers/player/worker-topology.js";

/*
 * The composable's boundaries on the engine's Worker (#2321): representative cases for the boundaries that still had
 * only in-process rows after #2308. The real composable runs them over the Worker, across structured clone and a later
 * reply turn. A row asserts only what the public path shows (the shown session and its transcript, the requests that
 * reached the port, the stores), never the in-process facade.
 */

/** A session import's review, which a row passes back to the import as it got it. */
interface ImportReview {
  readonly [field: string]: unknown;
}

interface Host {
  readonly bridge: Promise<PlayerBridge>;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly inputSection: unknown;
  prepare(create: PlanStart): void;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  activate(): Promise<void>;
  loadScriptStorage(): Promise<void>;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  temporalCapture(): PlayerRuntimeSessionOptions;
  pressPermanentButton(buttonId: number): Promise<void>;
  exportSession(): Promise<{ readonly transfer: SessionTransfer }>;
  readTransfer(input: {
    readonly bytes: Uint8Array<ArrayBuffer>;
  }): Promise<{ readonly kind: string }>;
  reviewSessionImport(transfer: SessionRead): Promise<ImportReview>;
  importSession(review: ImportReview): Promise<void>;
  readonly images: {
    store(
      file: File,
      request: { readonly types: null; readonly mime: null },
    ): Promise<{ readonly reference: string } | { readonly message: string }>;
  };
  readonly imageCapture: { choose(reference: string): boolean; answer(input: "button"): Intent };
  setDebugTracing(on: boolean): void;
  readonly traceId: Readonly<Ref<number | null>>;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly scriptStorage?: ScriptStorageProvider;
  readonly keptSessions?: KeptSessionStore;
  readonly sessionImports?: SessionImports;
  readonly capabilities?: { readonly camera: boolean };
  readonly room?: "normal" | "debug";
  readonly decodeImage?: () => Promise<{ readonly width: number; readonly height: number }>;
}) => Host;

before(async () => {
  await loadTopology();
  const module = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its host API.
  usePlayerSession = module.usePlayerSession as typeof usePlayerSession;
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** The browser surface a Playroom uses here, each call of audio, wake lock and camera noted in `calls` in order. */
function stubBrowser(context: TestContext) {
  const calls: string[] = [];
  const values = {
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    window: new EventTarget(),
    navigator: {
      wakeLock: {
        request: () => {
          calls.push("wakeLock");
          return new Promise(() => {});
        },
      },
      mediaDevices: Object.assign(new EventTarget(), {
        getUserMedia: () => {
          calls.push("getUserMedia");
          return new Promise(() => {});
        },
      }),
    },
    Audio: class extends EventTarget {
      src = "";
      play = () => {
        calls.push("play");
        return Promise.resolve();
      };
      pause() {}
      load() {}
      removeAttribute() {}
    },
  };
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return calls;
}

/** The real composable on `transport`'s bridge, in its own scope, stopped after the test or by `stop()`. */
async function mount(
  context: TestContext,
  transport: TopologyBridge,
  options: Omit<Parameters<typeof usePlayerSession>[0], "bridge"> = {},
) {
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({
      decodeImage: async () => ({ width: 1, height: 1 }),
      ...options,
      bridge: Promise.resolve(transport.bridge),
    }),
  );
  assert.ok(host);
  context.after(() => scope.stop());
  await host.bridge;
  if (options.scriptStorage !== undefined) await host.loadScriptStorage();
  return { host, stop: () => scope.stop() };
}

/**
 * The build of each script the rows here play on generated code, as a development server serves them; a Worker is given
 * them where it is constructed (`served`). Made at the first row, once every script constant exists.
 */
let SERVED: ReturnType<typeof servedBuilds> | null = null;
/** W2's two pages. */
const FIRST_PAGE = 'say "first", instant\nshowButton "End"\nexit';
const SECOND_PAGE = 'say "second", instant\nshowButton "End"\nexit';
const servedScripts = () =>
  (SERVED ??= servedBuilds(
    KEPT,
    SAVED_KEPT,
    CONTROLS,
    ROUNDS,
    REPLACEMENT,
    PICKED,
    LOOK,
    TICKING,
    FAILING,
    FIRST_PAGE,
    SECOND_PAGE,
  ));

/** A Worker of `topology` given the builds, as a browser's loads them from its server. */
const served = (context: TestContext, topology: Topology) =>
  topologyBridge(context, topology, { packageBuilds: servedScripts().builds() });

/** A Start of `script`'s generated build in `host`'s host, its clock at 0 and `extra` read at the click. */
async function start(
  host: Host,
  script: string,
  extra: () => PlayerRuntimeSessionOptions = () => ({}),
): Promise<PlayerSession> {
  host.prepare(
    await buildStart(host.bridge, servedScripts().of(script), () => ({
      ...extra(),
      wallClockMs: 0,
    })),
  );
  await host.activate();
  assert.ok(host.session.value, "the Start shows its session");
  return host.session.value;
}

/** The host's state of `session`, a session of generated code, read over the bridge as its save (`captureCheckpoint`). */
async function savedState(bridge: PlayerBridge, session: PlayerSession) {
  const { checkpointJson } = await bridge.read(session, "captureCheckpoint");
  // EVIDENCE: fixture: a session of generated code's save holds its state.
  return (JSON.parse(checkpointJson) as { readonly state: SavedState }).state;
}
type SavedState = Pick<RuntimeSnapshot, "temporalCaptures" | "playerProfile" | "scriptStorage">;

/** The options of the choice `host` shows. */
function choiceOptions(host: Host): readonly { readonly id: string; readonly label: string }[] {
  const foreground = playerRuntimeForeground(host.session.value!);
  assert.ok(foreground?.kind === "choose", "a choice is shown");
  return foreground.options;
}

/** A call of `PlayerBridge.request` with its overloads erased. */
type Call = readonly [PlayerSession, SessionOp, unknown, SessionRequestOptions?];

/** The label of the button `host` shows, if it shows one. */
function buttonLabel(host: Host): string | undefined {
  const foreground = host.session.value && playerRuntimeForeground(host.session.value);
  return foreground?.kind === "show-button" ? foreground.label : undefined;
}

/** Whether `host` shows a session that asks for an answer. */
const asks = (host: Host) =>
  host.session.value !== null && presentedAction(host.session.value) !== undefined;

const said = (host: Host) => host.session.value?.transcriptEntries.map((entry) => entry.text) ?? [];

/** Answers the presented interaction with `intent` through the input chain, as a control does. */
async function answer(host: Host, intent: Intent) {
  const input = await runtimeInput();
  return input.runInput(
    host.inputSection,
    presentedAction(host.session.value!),
    presentedAction,
    intent,
  );
}

const RERUN = rerunRegistry({
  "W1 stop with a reply in transit": TOPOLOGIES,
  "W2 claim reused": TOPOLOGIES,
  "W3 click activation and Start options": TOPOLOGIES,
  "W4 input kinds": TOPOLOGIES,
  "W8 transfer": TOPOLOGIES,
  "W10 catch-up": TOPOLOGIES,
  "W10b catch-up behind an answer": TOPOLOGIES,
  "W11 failure": TOPOLOGIES,
});

RERUN.rows(
  "W1 stop with a reply in transit",
  "W1: a replacement while an answer's reply is in transit shows nothing of the old session, and the next Start runs",
  async (context, topology, end) => {
    stubBrowser(context);
    const transport = await served(context, topology);
    const { host } = await mount(context, transport);
    const replacement = await buildStart(host.bridge, servedScripts().of(REPLACEMENT));
    await start(host, PICKED);
    const input = await runtimeInput();
    const option = choiceOptions(host)[0]!;
    // The answer's observation is posted; its reply, and every later one, wait at the port while the replacement
    // begins, which clears the shown session. Released, the old answer's section resumes: only the checks that its
    // session is still the shown one (the section's `owned` and `publishOwned`) keep it from posting its op and showing.
    transport.hold("observeInput");
    const answering = answer(host, input.intents.choice(option.id, "button"));
    await transport.held();
    host.prepare(replacement);
    const replacing = host.activate();
    for (let index = 0; index < 5; index += 1) await turn();
    transport.release();
    await Promise.all([answering, replacing]);
    await until(() => said(host).includes("replacement"), "the replacement shows", "step");
    for (let index = 0; index < 10; index += 1) await turn();
    assert.deepEqual(said(host), ["replacement"], "nothing of the old session shows");
    // An input op is posted only while its session owns the UI (`inputSection`).
    const ops = transport.posts.map((post) => post.op);
    assert.equal(ops.indexOf("selectChoice"), -1, ops.join(", "));
    assert.equal(host.hostError.value, null);
    return end();
  },
);

RERUN.rows(
  "W2 claim reused",
  "W2: a bridge a disposed Playroom asked Debug's trace of is claimed by the next Playroom, which sends no tracing and shows its own Start only",
  async (context, topology, end) => {
    stubBrowser(context);
    const transport = await served(context, topology);
    const first = await mount(context, transport);
    await start(first.host, FIRST_PAGE);
    first.host.setDebugTracing(true);
    await until(() => first.host.traceId.value !== null, "the host's trace", "host");
    first.stop();
    for (let index = 0; index < 5; index += 1) await turn();
    const from = transport.posts.length;
    const reported: unknown[] = [];
    reportsInto(context, reported);
    const second = await mount(context, transport);
    await start(second.host, SECOND_PAGE);
    assert.deepEqual(said(second.host), ["second"]);
    // Start clears the page's error, so the reports from the mount on show one before it too.
    assert.deepEqual([second.host.hostError.value, reported], [null, []]);
    assert.deepEqual(
      transport.posts.slice(from).filter((post) => post.op === "debugTracing"),
      [],
    );
    return end();
  },
);

RERUN.rows(
  "W3 click activation and Start options",
  "W3: a Start, a Continue and a camera Start do their browser work within the click, and the Start's options reach the host as sampled",
  async (context, topology, end) => {
    const calls = stubBrowser(context);
    const at = keptBrowser();
    await at.provider.write("seen", "before");
    const extra = {
      wallClockMs: Date.UTC(2026, 10, 11, 9, 30),
      playerProfile: DEMO_PLAYER_PROFILE,
    };
    const first = await page(context, topology, at, KEPT, { extra });
    const within = () => calls.filter((call, index, all) => call !== all[index - 1]);
    first.transport.hold("start");
    const starting = first.host.activate();
    assert.deepEqual(within(), ["play", "wakeLock"], "the Start's audio unlock and wake lock");
    await first.transport.held();
    assert.equal(first.host.session.value, null, "the host has not replied yet");
    first.transport.release();
    await starting;
    await until(() => asks(first.host), "the first question is asked", "host");
    // The options as the host holds them: its checkpoint of the started session.
    const sampled = first.sampled();
    assert.ok(sampled?.temporalContext, "the click sampled a temporal context");
    const snapshot = await savedState(first.transport.bridge, first.host.session.value!);
    assert.equal(snapshot.temporalCaptures[0]?.epochMs, extra.wallClockMs);
    assert.deepEqual(snapshot.temporalCaptures[0]?.context, sampled.temporalContext);
    assert.deepEqual(snapshot.playerProfile, playerProfileFromInput(DEMO_PLAYER_PROFILE));
    assert.deepEqual(snapshot.scriptStorage.map(({ key, value }) => [key, value]).sort(), [
      ["seen", "before"],
      ["visits", 1],
    ]);
    const input = await runtimeInput();
    assert.equal(
      (await answer(first.host, input.intents.composer("one", "enter"))).kind,
      "answered",
    );
    await keptWith(at, "Got one.");
    first.stop();
    // A Continue on the next page: the same browser work, within its click.
    const second = await page(context, topology, at);
    await until(
      () => second.host.activation.value === "continue",
      "the next page offers Continue",
      "step",
    );
    calls.length = 0;
    const continuing = second.host.activate();
    assert.deepEqual(within(), ["play", "wakeLock"], "the Continue's audio unlock and wake lock");
    assert.equal(second.host.session.value, null, "the host has not replied yet");
    await continuing;
    assert.ok(said(second.host).includes("Got one."), said(second.host).join(" | "));
    second.stop();
    // A Start with the camera asks for it within the click; the stub's camera never answers.
    const transport = await served(context, topology);
    const camera = await mount(context, transport, { capabilities: { camera: true } });
    camera.host.prepare(await buildStart(camera.host.bridge, servedScripts().of(LOOK)));
    calls.length = 0;
    void camera.host.activate();
    assert.deepEqual(
      [...new Set(calls)].sort(),
      ["getUserMedia", "play", "wakeLock"],
      calls.join(", "),
    );
    camera.stop();
    return end();
  },
);

const CONTROLS = [
  'let name = askText "Name?"',
  'say "hi ${name}", instant',
  'let pick = askChoice "A", "B"',
  'say "picked ${pick}", instant',
  'let answers = askForm fields: { first: { type: "text", text: "First" } }',
  'say "first ${answers.first}", instant',
  'let image = askImage("Your image")',
  'let skipped = askImage("Skip", allowSkip: true)',
  'showPermanentButton "Tick" {\n    say "tick", instant\n}',
  'say "paced"',
  'say "end", instant',
  'showButton "End"',
  "exit",
].join("\n");

RERUN.rows(
  "W4 input kinds",
  "W4: each kind of input crosses as the control gave it, and an answer to an action no longer presented is refused",
  async (context, topology, end) => {
    stubBrowser(context);
    const transport = await served(context, topology);
    const { host } = await mount(context, transport);
    const input = await runtimeInput();
    await start(host, CONTROLS);
    const presented = presentedAction(host.session.value!);
    assert.equal((await answer(host, input.intents.composer("Ann", "enter"))).kind, "answered");
    // The composer's action ended: an answer to it is refused by its action ID, without effect.
    const sent = transport.posts.length;
    const stale = await input.runInput(
      host.inputSection,
      presented,
      presentedAction,
      input.intents.composer("Bo", "enter"),
    );
    assert.notEqual(stale.kind, "answered");
    assert.equal(
      transport.posts.slice(sent).some((post) => post.op === "submitComposer"),
      false,
      "the stale answer sends no submitComposer",
    );
    const options = choiceOptions(host);
    assert.equal(
      (await answer(host, input.intents.choice(options[1]!.id, "button"))).kind,
      "answered",
    );
    assert.equal((await answer(host, input.intents.formStep("first", undefined))).kind, "answered");
    const undrafted = activePlayerRuntimeInteraction(host.session.value!.state)?.form;
    assert.ok(undrafted !== undefined, "the form is open");
    const drafted = await input.draftInput(
      host.inputSection,
      { actionId: presentedAction(host.session.value!)!, fieldId: "first" },
      "Cy",
    );
    assert.ok(drafted.taken && drafted.session, "the draft crossed and updated the form");
    // A draft is the editor's text, no answer: the form's answers stay as they were.
    assert.deepEqual(activePlayerRuntimeInteraction(drafted.session.state)?.form, {
      ...undrafted,
      editor: { fieldId: "first", text: "Cy" },
    });
    assert.equal((await answer(host, input.intents.formSubmit("Cy", "button"))).kind, "answered");
    // A chosen file: the image's bytes stay in the page, its reference crosses.
    const stored = await host.images.store(new File([PNG], "a.png"), { types: null, mime: null });
    assert.ok("reference" in stored);
    assert.equal(host.imageCapture.choose(stored.reference), true);
    const image = await answer(host, host.imageCapture.answer("button"));
    assert.equal(image.outcome?.kind, "completed");
    assert.equal((await answer(host, input.intents.imageSkip("button"))).kind, "answered");
    await until(
      () => playerRuntimePacingGate(host.session.value!) != null,
      "the paced message holds the session",
      "step",
    );
    const skipped = await input.runInput(
      host.inputSection,
      playerRuntimePacingGate(host.session.value!)?.actionId,
      (session) => playerRuntimePacingGate(session)?.actionId,
      input.intents.pacing,
    );
    assert.equal(skipped.kind, "answered", "the pacing skip");
    await host.pressPermanentButton(1);
    await until(() => said(host).includes("tick"), "the permanent button's block ran", "step");
    await until(() => said(host).includes("end"), "the script reached its end", "step");
    for (const text of ["hi Ann", "picked B", "first Cy"])
      assert.ok(said(host).includes(text), said(host).join(" | "));
    assert.equal(
      said(host).filter((text) => text === "hi Ann").length,
      1,
      "one answer, applied once",
    );
    // How each answer was given, as the page posted it to the host.
    assert.deepEqual(
      transport.posts.flatMap((post) => {
        // EVIDENCE: fixture: an input op's arguments carry how the answer was given as `input`.
        const input = (post.args as { readonly input?: unknown } | null)?.input;
        return input === undefined || input === null ? [] : [input];
      }),
      ["enter", "button", "button", "button", "button"],
      "each answer crosses with how it was given",
    );
    assert.equal(host.hostError.value, null);
    return end();
  },
);

/** A browser's kept sessions and script storage, with the session imports over both, shared by the pages a row opens. */
function keptBrowser() {
  const entries = new Map<string, SerializableRuntimeValue>();
  const replace = (
    next: readonly { readonly key: string; readonly value: SerializableRuntimeValue }[],
  ) => {
    entries.clear();
    for (const { key, value } of next) entries.set(key, value);
  };
  const provider: ScriptStorageProvider = {
    scope: "development-package:worker-rows",
    load: async () => [...entries].map(([key, value]) => ({ key, value })),
    write: async (key, value) => {
      if (value === null) entries.delete(key);
      else entries.set(key, value);
    },
    replace: async (next) => replace(next),
    clear: async () => entries.clear(),
  };
  const kept = memoryKeptSessionStore();
  return { provider, kept, imports: sessionImports(kept, headGenerations(replace)), entries };
}

const KEPT = [
  'save 1 as "visits"',
  'let a = askText(hint: "One")',
  'say "Got ${a}.", instant',
  'let b = askText(hint: "Two")',
  'say "Then ${b}.", instant',
  "exit",
].join("\n");

/** `KEPT`, its second answer saved. */
const SAVED_KEPT = `${KEPT}\n`.replace("exit", 'save b as "second"\nexit');
/** The scripts of W1, W3's camera Start and W10b. */
const REPLACEMENT = 'say "replacement", instant\nshowButton "New"\nexit';
const PICKED =
  'let pick = askChoice "A", "B"\nsay "picked ${pick}", instant\nshowButton "End"\nexit';
const LOOK = 'say "Look.", instant\nexit';
/** W11's: a division by zero in its third line. */
const FAILING =
  'say "Counting", instant\nlet zero = dynamic(0)\nlet result = 1 / zero\nexit\nfunction dynamic(value) {\n    return value\n}';
const TICKING =
  'let n = 0\ntimer(duration: 1000 ms, async: true, repeat: true, display: "hidden") {\n  n += 1\n}\nshowButton "Next"\nshowButton "After"\nexit';

/** A page of `at` on `topology` that prepares `script`'s Start, or Continue for the session `at` keeps. */
async function page(
  context: TestContext,
  topology: Topology,
  at: ReturnType<typeof keptBrowser>,
  script = KEPT,
  { extra = {} }: { readonly extra?: PlayerRuntimeSessionOptions } = {},
) {
  const transport = await served(context, topology);
  const opened = await mount(context, transport, {
    scriptStorage: at.provider,
    keptSessions: at.kept,
    sessionImports: at.imports,
  });
  const token = await preparedBuild(opened.host.bridge, servedScripts().of(script));
  // What the Start's click sampled last.
  let sampled: PlayerRuntimeSessionOptions | null = null;
  await opened.host.prepareScript(token, {
    plan: token,
    issuer: await opened.host.bridge,
    options: () =>
      (sampled = {
        ...opened.host.scriptStorageOptions(),
        ...opened.host.temporalCapture(),
        ...extra,
      }),
  });
  return { ...opened, transport, sampled: () => sampled };
}

/**
 * Waits until `at`'s normal room keeps a session whose events hold `text`: a keep that follows the host's reply, for as
 * long as a wait on the host may take.
 */
async function keptWith(at: ReturnType<typeof keptBrowser>, text: string) {
  for (const within = withinHostTime(); within();) {
    const stored = await at.kept.session(at.provider.scope);
    if (stored !== null && JSON.stringify(stored.events).includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.fail(`never kept: ${text}`);
}

/** Imports `transfer` on `host`'s page and continues it, as the player's Continue after an import does. */
async function importAndContinue(host: Host, transfer: SessionTransfer) {
  const review = await host.reviewSessionImport(await readForImport(host, transfer));
  await host.importSession(review);
  await until(() => host.activation.value === "continue", "the import offers Continue", "step");
  await host.activate();
  await until(() => said(host).length > 0, "the import shows its session", "step");
}

/** Plays `KEPT` on `host` to its second question and lets its keep commit. */
async function playToSecondQuestion(host: Host) {
  const input = await runtimeInput();
  await host.activate();
  await until(() => asks(host), "the first question is asked", "host");
  assert.equal((await answer(host, input.intents.composer("one", "enter"))).kind, "answered");
  await until(() => said(host).includes("Got one."), "the first answer shows", "step");
  await until(() => asks(host), "the second question is asked", "step");
}

RERUN.rows(
  "W8 transfer",
  "W8: a session exported and imported goes on, its storage writes after the import's",
  async (context, topology, end) => {
    stubBrowser(context);
    const at = keptBrowser();
    const first = await page(context, topology, at, SAVED_KEPT);
    await playToSecondQuestion(first.host);
    const shown = said(first.host);
    const { transfer } = await first.host.exportSession();
    const elsewhere = keptBrowser();
    const writes: string[] = [];
    const write = elsewhere.provider.write;
    elsewhere.provider.write = async (key, value) => {
      writes.push(key);
      return write(key, value);
    };
    const second = await page(context, topology, elsewhere, SAVED_KEPT);
    await importAndContinue(second.host, transfer);
    assert.deepEqual(said(second.host), shown);
    const input = await runtimeInput();
    assert.equal(
      (await answer(second.host, input.intents.composer("two", "enter"))).kind,
      "answered",
    );
    await until(
      () => elsewhere.entries.get("second") === "two",
      "the imported session's save",
      "step",
    );
    assert.equal(writes.at(-1), "second", writes.join(", "));
    assert.equal(elsewhere.entries.get("visits"), 1, "the export's saved values came with it");
    return end();
  },
);

const ROUNDS =
  'let rounds = 0\ntimer(duration: 10 ms, async: true, repeat: true, display: "hidden") {\n  rounds += 1\n}\nshowButton "Done"\nsay "${rounds} rounds", instant\nexit';

RERUN.rows(
  "W10 catch-up",
  "W10: a page hidden while time passes catches up in steps, once shown, to the scene time one late observation gives",
  async (context, topology, end) => {
    stubBrowser(context);
    let nowMs = 0;
    context.mock.method(performance, "now", () => (nowMs += 1));
    const transport = await served(context, topology);
    const { host } = await mount(context, transport);
    await start(host, ROUNDS);
    // Hidden, then a second passes, then shown: the page's visibility, as the browser reports it.
    const show = (state: "hidden" | "visible") => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    show("hidden");
    await turn();
    nowMs += 1_000;
    const shownAt = transport.posts.length;
    show("visible");
    await until(
      () => host.session.value!.state.observedSessionTimeMs >= 1_000,
      "the catch-up ends",
      "host",
    );
    const input = await runtimeInput();
    assert.equal((await answer(host, input.intents.choice(null, "button"))).kind, "answered");
    await until(
      () => said(host).some((text) => text.endsWith(" rounds")),
      "the button's answer",
      "step",
    );
    const observed = host.session.value!.state.observedSessionTimeMs;
    assert.ok(observed >= 1_000);
    assert.deepEqual(said(host), ["Done", `${Math.floor(observed / 10)} rounds`]);
    // Once shown, the late observation ran as a catch-up over the bridge: begun, stepped in tasks with a budget, and
    // adopted.
    const ops = transport.posts.map((post) => post.op);
    const begun = ops.indexOf("beginCatchUp", shownAt);
    assert.ok(begun >= shownAt, ops.join(", "));
    const steps = transport.posts.filter(
      (post, index) => index > begun && post.op === "stepCatchUp",
    );
    const budgets = steps.map((post) =>
      typeof post.args === "object" && post.args !== null && "budgetMs" in post.args
        ? post.args.budgetMs
        : undefined,
    );
    assert.ok(
      budgets.length > 0 && budgets.every((budget) => typeof budget === "number"),
      String(budgets),
    );
    assert.ok(ops.indexOf("adoptCatchUp", begun) > begun, ops.join(", "));
    return end();
  },
);

RERUN.rows(
  "W10b catch-up behind an answer",
  "a late catch-up queued behind a button answer is refused for the revision it was sampled from; the clock observes afresh, the answer stands, and nothing is reported",
  async (context, topology, end) => {
    stubBrowser(context);
    let nowMs = 0;
    context.mock.method(performance, "now", () => (nowMs += 1));
    const transport = await served(context, topology);
    const { host } = await mount(context, transport);
    const refusals: unknown[] = [];
    let catchUps = 0;
    // EVIDENCE: test: the bridge's erased overload; the row forwards each call unchanged, reading its op and refusal.
    const request = transport.bridge.request.bind(transport.bridge) as (
      ...call: Call
    ) => Promise<OpResult<SessionOp>>;
    context.mock.method(transport.bridge, "request", async (...call: Call) => {
      if (call[1] === "beginCatchUp") catchUps += 1;
      try {
        return await request(...call);
      } catch (error) {
        if (call[1] === "beginCatchUp")
          refusals.push(error instanceof Error && "code" in error ? error.code : error);
        throw error;
      }
    });
    // The timer's first deadline is a scene second away: the clock's own wake-up for it (a real timer, armed from the
    // mocked scene time) is then about a second of real time away, a wide margin for the setup and the held reply. Were
    // it still to run before the page is shown again, it would take the catch-up's place with an observation of its own,
    // and the assertion after the dispatch fails at once (#2494).
    await start(host, TICKING);
    const input = await runtimeInput();
    // The answer's section holds the session's queue while its observation's reply waits at the port. Five seconds later
    // the page is shown again: the late observation's catch-up, sampled from the revision before the answer, queues behind
    // it.
    transport.hold("observeInput");
    const answering = answer(host, input.intents.choice(null, "button"));
    await transport.held();
    const heldAt = transport.posts.length;
    nowMs += 5_000;
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(catchUps, 1, "the page asks for the catch-up as it is shown again");
    for (let index = 0; index < 5; index += 1) await turn();
    const queued = transport.posts.slice(heldAt).map((post) => post.op);
    assert.equal(queued.indexOf("beginCatchUp"), -1, queued.join(", "));
    transport.release();
    assert.equal((await answering).kind, "answered");
    await until(() => refusals.length > 0, "the catch-up's refusal", "host");
    assert.deepEqual(refusals, ["basis"]);
    await until(() => buttonLabel(host) === "After", "the answer's next button", "step");
    await until(
      () => host.session.value!.state.observedSessionTimeMs >= 5_000,
      "the fresh observation",
      "host",
    );
    // Refused, the catch-up adopted nothing (a step already queued finds no copy); the clock observed the late seconds in
    // one go instead. Read once that observation is in, so a later adoption is in the log.
    const ops = transport.posts.slice(heldAt).map((post) => post.op);
    const begun = ops.indexOf("beginCatchUp");
    assert.ok(begun >= 0, ops.join(", "));
    assert.equal(ops.indexOf("adoptCatchUp", begun), -1, ops.join(", "));
    assert.ok(ops.indexOf("observeTime", begun) > begun, ops.join(", "));
    assert.equal(host.hostError.value, null);
    assert.equal(buttonLabel(host), "After", "the next button still asks");
    return end();
  },
);

RERUN.rows(
  "W11 failure",
  "W11: a script error stops the session, and its failure is the error where it stands",
  async (context, topology, end) => {
    stubBrowser(context);
    const { host } = await mount(context, await served(context, topology));
    await start(host, FAILING);
    await until(() => host.session.value?.state.status === "failed", "the script error", "step");
    // A division by zero (TSR036, docs/runtime/ERRORS.md) in the third line (a span counts lines from 0).
    const { failure } = host.session.value!.state;
    assert.deepEqual([failure?.code, failure?.span.start.line], ["TSR036", 2]);
    assert.equal(host.hostError.value, null);
    return end();
  },
);
