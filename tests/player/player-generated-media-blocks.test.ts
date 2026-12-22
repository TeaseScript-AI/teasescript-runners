import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import {
  keptSession,
  memoryKeptSessionStore,
  type KeptSessionStore,
} from "../../player/persistence/kept-sessions.js";
import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { playerRuntimeCalls, type PlayerSession } from "../../player/runtime/runtime-view.js";
import {
  PUBLISHED_SCRIPT_FORMAT,
  PUBLISHED_SCRIPT_VERSION,
} from "../../playground/package-catalog.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import { validatedPlanSha256 } from "../../src/runtime/debug/source-sidecar.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { waitingFixture } from "../helpers/generated-waiting/waiting-side.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import {
  loadTopology,
  TOPOLOGIES,
  topologyBridge,
  type TopologyBridge,
  until,
  withinHostTime,
} from "../helpers/player/worker-topology.js";

/*
 * A media play's cue and finish blocks on generated code through the Playroom (#3035): the generator's code for sources
 * of `tests/helpers/generated-waiting/modules/` played as packages on the page's own route (the package address's
 * hosted script, `usePlayerSession`, its engine on a Worker), the media device's load and samples through the scene
 * clock; where the device cannot report (a video, an exact progress), the reports go to the engine's bridge instead.
 */

/** The composable, as far as these tests read and drive it. */
interface MediaHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly endings: Readonly<Ref<number>>;
  readonly bridge: Promise<PlayerBridge>;
  activate(): Promise<void>;
  observe(): Promise<PlayerSession | null>;
  prepareScript(plan: string, ...rest: unknown[]): Promise<void>;
}
/** A package address's host, as `prepareHostedScript` takes it. */
interface ScriptHost {
  readonly storageScope: string;
  resolveAsset(path: string): string | null;
}
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly debug: boolean;
  readonly resolveAsset: (path: string) => string | null;
  readonly keptSessions: KeptSessionStore;
  readonly scriptStorage: {
    readonly scope: string;
    load(): Promise<[]>;
    write(): Promise<void>;
    replace(): Promise<void>;
    clear(): Promise<void>;
  };
}) => MediaHost;
let developmentPackageHost: (id: string) => ScriptHost;
let prepareHostedScript: (
  player: MediaHost,
  host: ScriptHost,
) => { readonly failure: Readonly<Ref<{ readonly title: string } | null>> };

/** The fixtures these tests play, each the package of its name. */
const FIXTURES = [
  "media-cue-pass",
  "media-cue-own",
  "media-late-stop-audio",
  "media-video-null",
  "media-cue-exit",
] as const;
type Fixture = (typeof FIXTURES)[number];

const builds: Record<string, PackageBuild> = {};
const planHashes: Record<string, string> = {};

before(async () => {
  const session = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof session.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its host API.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
  const hosts = await loadPlayerModule("player/vue/src/packageHost.ts");
  assert.equal(typeof hosts.developmentPackageHost, "function");
  // EVIDENCE: validation: as above; a package address's host.
  developmentPackageHost = hosts.developmentPackageHost as typeof developmentPackageHost;
  const hosted = await loadPlayerModule("player/vue/src/hostedScript.ts");
  assert.equal(typeof hosted.prepareHostedScript, "function");
  // EVIDENCE: validation: as above; the route's preparation of a hosted script, as the page runs it.
  prepareHostedScript = hosted.prepareHostedScript as typeof prepareHostedScript;
  await loadTopology();
  for (const name of FIXTURES) {
    const { plan } = await waitingFixture(name);
    const program = generateJavaScript(plan);
    builds[name] = {
      plan: serializeValidatedRuntimeJson(plan),
      table: JSON.stringify(program.table),
      module: program.module,
    };
    planHashes[name] = validatedPlanSha256(plan);
  }
});

/** An audio element of the page's media device, as a browser makes it: its metadata and position set by the test. */
class Audio extends EventTarget {
  static made: Audio[] = [];
  src = "";
  volume = 1;
  duration = 2;
  currentTime = 0;
  paused = true;
  ended = false;
  constructor() {
    super();
    Audio.made.push(this);
  }
  play = async () => {
    this.paused = false;
  };
  pause() {
    this.paused = true;
  }
  load() {}
  removeAttribute() {
    this.src = "";
  }
  /** Reports `durationMs` of metadata, as a loaded source does. */
  loads(durationMs: number) {
    this.duration = durationMs / 1000;
    this.dispatchEvent(new Event("loadedmetadata"));
  }
}

/**
 * The browser surface the page runs on: a page that can be hidden, audio elements, the scene clock's `performance.now`
 * at `time(atMs)`, and the development server's publication of each fixture's plan.
 */
function browser(context: TestContext) {
  let nowMs = 0;
  Audio.made = [];
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const publish = async (input: string | URL) => {
    const id = /\/dev-package\/([^/]+)\/published\.json$/u.exec(String(input))?.[1] ?? "";
    const catalog = {
      images: [],
      media: ["beat.mp3", "music.mp3", "short.mp3", "m.mp3", "m.mp4", "videos/long.mp4"],
      sources: [],
      unreadable: [],
    };
    const build = builds[id];
    assert.ok(build !== undefined, `a fixture's package: ${id}`);
    return new Response(
      JSON.stringify({
        format: PUBLISHED_SCRIPT_FORMAT,
        version: PUBLISHED_SCRIPT_VERSION,
        identity: { title: null, author: null },
        catalog,
        result: {
          kind: "prepared",
          plan: build.plan,
          sidecar: JSON.stringify({ planSha256: planHashes[id] }),
        },
      }),
    );
  };
  const surface = { document, window: new EventTarget(), Audio, fetch: publish };
  for (const [name, value] of Object.entries(surface)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  Object.defineProperty(performance, "now", { configurable: true, value: () => nowMs });
  context.after(() => Reflect.deleteProperty(performance, "now"));
  return {
    /** Sets the scene clock to `atMs`. */
    time: (atMs: number) => void (nowMs = atMs),
    /** Hides the page, as the browser reports it: the keep at the hidden page follows. */
    hide() {
      document.visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    show: () => void (document.visibilityState = "visible"),
  };
}

/** The composable on `connection` for `host`'s package, kept in `kept`, stopped after the test. */
function composable(
  context: TestContext,
  connection: TopologyBridge,
  host: ScriptHost,
  kept: KeptSessionStore,
) {
  const scope = effectScope();
  const player = scope.run(() =>
    usePlayerSession({
      bridge: Promise.resolve(connection.bridge),
      debug: false,
      resolveAsset: host.resolveAsset,
      keptSessions: kept,
      scriptStorage: {
        scope: host.storageScope,
        load: async () => [],
        write: async () => {},
        replace: async () => {},
        clear: async () => {},
      },
    }),
  )!;
  context.after(() => scope.stop());
  return { player, scope };
}

/**
 * The package page of fixture `name` on a fresh Worker, its Start or Continue offered, kept in `kept`, with the prepared
 * plan the hosted script gave the page (`prepared()`).
 */
async function page(context: TestContext, name: Fixture, kept = memoryKeptSessionStore()) {
  const connection = await topologyBridge(context, TOPOLOGIES[0]!, { packageBuilds: builds });
  const host = developmentPackageHost(name);
  const { player, scope } = composable(context, connection, host, kept);
  let plan: string | null = null;
  const page: MediaHost = {
    ...player,
    prepareScript: (prepared, ...rest) => {
      plan = prepared;
      return player.prepareScript(prepared, ...rest);
    },
  };
  const { failure } = prepareHostedScript(page, host);
  await until(
    () => failure.value !== null || player.activation.value !== null,
    "Start, Continue or the opening's notice",
    "host",
  );
  assert.equal(failure.value, null, JSON.stringify(failure.value));
  return { player, scope, connection, storageScope: host.storageScope, prepared: () => plan };
}

/** The element of the page's device that plays `source`, once made. */
async function element(source: string): Promise<Audio> {
  await until(() => Audio.made.some((made) => made.src.endsWith(source)), source, "host");
  return Audio.made.findLast((made) => made.src.endsWith(source))!;
}

/** The session the page shows once `source` has loaded and plays. */
async function loaded(player: MediaHost, audio: Audio, durationMs: number, source: string) {
  audio.loads(durationMs);
  await until(
    () =>
      !audio.paused &&
      (player.session.value?.state.media.some((entry) => entry.source === source && entry.loaded) ??
        false),
    `${source} loaded`,
    "host",
  );
  return player.session.value!;
}

/** The scene clock at `atMs` with each element at its position `[audio, ms]`, observed as the page observes. */
async function sample(
  surface: ReturnType<typeof browser>,
  player: MediaHost,
  atMs: number,
  positions: readonly (readonly [Audio, number])[],
) {
  surface.time(atMs);
  for (const [audio, ms] of positions) audio.currentTime = ms / 1000;
  const observed = await player.observe();
  assert.ok(observed !== null, `the observation at ${atMs} ms`);
  return observed;
}

/** A kept save's JSON, as far as these tests read it. */
interface SaveData {
  readonly code: { readonly plan?: unknown };
  readonly state: { readonly currentSessionTimeMs: number };
}

const said = (session: PlayerSession) => session.transcriptEntries.map((entry) => entry.text);

test("a cue an observation makes due runs in that observation's publication, and a load report's run moves the foreground to the script's delay: two passes' cues, then the finish once", async (context) => {
  const surface = browser(context);
  const { player } = await page(context, "media-cue-pass");
  await player.activate();
  const beat = await element("beat.mp3");
  assert.equal(player.session.value!.state.foregroundAction?.kind, "mediaPlayback");
  const load = await loaded(player, beat, 2000, "beat.mp3");
  // A start cue departs only on positive progress (TIME-AND-MEDIA.md, "Progress observations").
  assert.deepEqual([said(load), load.state.foregroundAction?.kind], [[], "delay"]);
  const steps: readonly (readonly [number, number, readonly string[]])[] = [
    [1100, 1100, ["start 0 seconds", "one"]],
    [2100, 2000, ["end 2 seconds"]],
    [3200, 1100, ["start 0 seconds", "one"]],
    [4200, 2000, ["end 4 seconds", "finish finished"]],
  ];
  const transcript: string[] = [];
  let last = load;
  for (const [atMs, position, words] of steps) {
    transcript.push(...words);
    last = await sample(surface, player, atMs, [[beat, position]]);
    assert.deepEqual(said(last), transcript);
  }
  assert.deepEqual(last.state.media, []);
});

for (const [atMs, words] of [
  [2000, ["finish", "after"]],
  [2500, ["after"]],
] as const)
  test(`a late audio sample as the device sends it, capped at its range's end, first at ${atMs} ms: ${words.join(", ")}`, async (context) => {
    const surface = browser(context);
    const { player, connection } = await page(context, "media-late-stop-audio");
    await player.activate();
    const audio = await element("m.mp3");
    await loaded(player, audio, 5000, "m.mp3");
    assert.deepEqual(said(await sample(surface, player, atMs, [[audio, atMs]])), words);
    // The device reports 1,500 ms, its range's end, with the scene time in one observation.
    const sent = connection.posts.filter(({ op }) => op === "observeTime").map(({ args }) => args);
    assert.deepEqual(sent.at(-1), { atMs, media: [{ mediaId: 1, segment: 1, progressMs: 1500 }] });
  });

/**
 * Fixture `name`'s package page, its plan as the hosted script prepared it started on the page's engine, reports then
 * sent to its bridge as a host that plays video.
 */
async function bridged(context: TestContext, name: Fixture) {
  browser(context);
  const { connection, prepared } = await page(context, name);
  const bridge = connection.bridge;
  const plan = prepared();
  assert.ok(plan !== null, "the hosted script prepared the plan");
  let session = await bridge.start(plan, { wallClockMs: 0 }, false);
  return {
    /** Reports media `mediaId` loaded with `durationMs`. */
    async load(mediaId: number, durationMs: number) {
      const report = { kind: "loaded" as const, durationMs };
      assert.equal(
        (await bridge.request(session, "reportMediaLoad", { mediaId, report })).kind,
        "accepted",
      );
      return (session = bridge.latest(session)!);
    },
    /** Observes scene time `atMs` with each media's progress `[mediaId, ms]` in its current segment. */
    async observe(atMs: number, progress: readonly (readonly [number, number])[]) {
      const media = progress.map(([mediaId, progressMs]) => ({
        mediaId,
        segment: session.state.media.find((entry) => entry.mediaId === mediaId)!.segment,
        progressMs,
      }));
      assert.equal(
        (await bridge.request(session, "observeTime", { atMs, media })).kind,
        "observed",
      );
      return (session = bridge.latest(session)!);
    },
  };
}

test("a cue's media operations reach the publication of the observation that ran it: a volume, a Stage image that stops the video", async (context) => {
  const host = await bridged(context, "media-cue-own");
  await host.load(1, 5000);
  await host.load(2, 5000);
  const quiet = await host.observe(1000, [
    [1, 1000],
    [2, 1000],
  ]);
  assert.deepEqual(
    [said(quiet), quiet.state.media.find((entry) => entry.mediaId === 1)?.volume],
    [["quiet"], 0.25],
  );
  const image = await host.observe(2000, [
    [1, 2000],
    [2, 2000],
  ]);
  assert.deepEqual(
    [said(image), image.state.stage, image.state.media, image.state.status],
    [["quiet", "after video 0.25"], { image: "images/end.jpg", videoMediaId: null }, [], "halted"],
  );
});

test("a late video sample ends the video past its range while main waits: its finish runs and waits in that publication, the parked delay moved by its wait, and main resumes at that deadline", async (context) => {
  const host = await bridged(context, "media-video-null");
  await host.load(1, 5000);
  const late = await host.observe(2000, [[1, 2000]]);
  assert.deepEqual(
    [
      said(late),
      late.state.foregroundAction?.kind === "delay" && late.state.foregroundAction.deadlineMs,
    ],
    [["finish", "finish done"], 2100],
  );
  assert.deepEqual(said(await host.observe(2100, [])), ["finish", "finish done", "after"]);
});

test("a cue waiting in a left activation is kept at the hidden page as generated code, named a media block in the calls, and Continue reaches it; its finish's exit then ends the page", async (context) => {
  const surface = browser(context);
  const kept = memoryKeptSessionStore();
  const first = await page(context, "media-cue-exit", kept);
  await first.player.activate();
  const music = await element("music.mp3");
  await loaded(first.player, music, 60_000, "music.mp3");
  const short = await element("short.mp3");
  await loaded(first.player, short, 2000, "short.mp3");
  const waiting = await sample(surface, first.player, 1000, [
    [music, 1000],
    [short, 1000],
  ]);
  /** The foreground's kind and deadline: the cue's 3 s wait from scene time 1,000 ms. */
  const wait = (session: PlayerSession) => {
    const action = session.state.foregroundAction;
    return [action?.kind, action?.kind === "delay" ? action.deadlineMs : null];
  };
  assert.deepEqual(wait(waiting), ["delay", 4000]);
  const calls = async (connection: TopologyBridge, session: PlayerSession) => {
    const viewed = await connection.bridge.viewCalls(session, true);
    assert.ok(viewed !== null, "the call view");
    return playerRuntimeCalls(viewed)?.map(({ kind, name, from }) => [
      kind,
      name,
      from.path,
      from.line,
    ]);
  };
  assert.deepEqual(await calls(first.connection, waiting), [
    ["media", "media cue", "next.tease", 1],
  ]);
  surface.hide();
  // The keep at the hidden page, of generated code: its save names the build's code at the cue's scene time.
  for (const within = withinHostTime(); ;) {
    const stored = await kept.session(first.storageScope);
    const save = stored === null ? null : keptSession(stored);
    // EVIDENCE: test-only: a save this runtime wrote (`src/runtime/chain/README.md`, "A save").
    const data = save === null ? null : (JSON.parse(save.snapshotJson) as SaveData);
    if (data !== null && data.state.currentSessionTimeMs === 1000) {
      assert.equal(typeof data.code.plan, "string");
      break;
    }
    assert.ok(within(), "the keep at the hidden page");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  first.scope.stop();
  surface.show();
  const second = await page(context, "media-cue-exit", kept);
  assert.equal(second.player.activation.value, "continue");
  await second.player.activate();
  const resumed = second.player.session.value!;
  assert.deepEqual(wait(resumed), ["delay", 4000]);
  assert.deepEqual(await calls(second.connection, resumed), [
    ["media", "media cue", "next.tease", 1],
  ]);
  const music2 = await element("music.mp3");
  const short2 = await element("short.mp3");
  assert.notEqual(music2, music);
  await loaded(second.player, music2, 60_000, "music.mp3");
  await loaded(second.player, short2, 2000, "short.mp3");
  // At scene time 2,500 ms `short.mp3` reports 2,000 ms of progress, its end; its finish waits behind the running cue,
  // and nothing is said before the cue's deadline.
  const queued = await sample(surface, second.player, 2500, [
    [music2, 2500],
    [short2, 2000],
  ]);
  assert.deepEqual(said(queued), []);
  assert.deepEqual(said(await sample(surface, second.player, 3999, [[music2, 3999]])), []);
  const ended = await sample(surface, second.player, 4000, [[music2, 4000]]);
  assert.deepEqual(
    [said(ended), ended.state.status, ended.state.media, second.player.endings.value],
    [["cue running", "finish"], "halted", [], 1],
  );
});
