import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, nextTick, watch, type Ref } from "vue";

import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import type * as InProcess from "../helpers/bridge/in-process.js";
import type * as ClientModule from "../../player/engine-bridge/client.js";
import type { BridgeResult, ReplyHook } from "../../player/engine-bridge/client.js";
import type { UntypedSend } from "../helpers/bridge/untyped.js";
import type { DebugViewRequest } from "../../player/debug/debug-view.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type { InstructionPlan } from "../../src/index.js";
import { coverageGaps, product, type Coordinates } from "../helpers/family-coverage.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { preparedPlan, scriptSource, type PlanStart } from "../helpers/prepared-plan.js";
import { preparedBuild, servedBuilds } from "../helpers/player/generated-builds.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import { isRecord } from "../../player/engine-bridge/argument-checks.js";
import { decodeMessage } from "../../player/engine-bridge/transport.js";
import { hostIntroducedBuild, loadHostFacade } from "../helpers/player/host-sessions.js";
import { reportsInto } from "../helpers/player/rewind-host.js";
import { holdClocks } from "../helpers/player/page-clocks.js";

/*
 * long-comment -- The reference-run exceptions and the limits of the family's evidence need one overview.
 * The activation family: an activation's completions act only while it lives. Each case is a full tuple of the axes
 * below, on the Playroom's composable and its in-process engine: an operation the activation (or the page, for it)
 * issued, whose reply is held; an ownership transition while it is held; where the reply is let go relative to that
 * transition and its successor; how it settles; and the successor that follows.
 *
 * Most cases compare release with suppression of the page completion; the reference preserves successful host work and
 * quietly refuses a held section that Continue needs. For a completion whose activation retired (or whose begin a
 * preparation or stop replaced), the two must end alike: the page shows, reports, posts and holds nothing the second
 * does not. For a completion whose activation lives, they must differ by the operation's own effect. A settled begin
 * before replacement uses one run. For the lineage-owned successes of the three
 * captured-origin reporters (`reportActivationError`) the comparison checks errors, revisions and posts. The coverage
 * count (`completed`) follows the main assertions and run cleanup; host-error assertions also run in teardown. The
 * feasible tuples are derived from the axes alone, each excluded one with its reason.
 *
 * What this does not show: branches these schedules do not reach, and what a trusted adapter does beyond the effects
 * observed here, remain unverified.
 */

const AXES = {
  handle: [
    "startReply",
    "lateStartStop",
    "continueRecording",
    "continueDebugMode",
    "continueReply",
    "haltAck",
    "debugMode",
    "debugModePublish",
    "debugView",
    "callView",
    "mediaLoad",
  ],
  transition: [
    "none",
    "replacement",
    "sameLineage",
    "disposal",
    "loss",
    "preparation",
    "errorStop",
  ],
  window: ["inFlight", "settled", "afterSuccessor"],
  settlement: ["success", "rejection"],
  successor: ["none", "start", "continue", "newPlayer"],
} as const;
type Case = { readonly [A in keyof typeof AXES]: (typeof AXES)[A][number] };
type Handle = Case["handle"];

/** The begins: a later activation begins only once these settled (`begunInFlight`). */
const BEGINS: readonly Handle[] = [
  "startReply",
  "lateStartStop",
  "continueRecording",
  "continueDebugMode",
  "continueReply",
];
/** The error stop's own work, which its stop token authorizes. */
const STOPS: readonly Handle[] = ["haltAck"];
/** The three captured-origin reporters (`reportActivationError`), whose success stays the lineage's. */
const REPORTERS: readonly Handle[] = ["debugView", "callView", "mediaLoad"];
/**
 * The operations sent in a section of the session, which holds the session's other requests until it ends: a media
 * load's report, and Debug mode's transition (`debugModeTransition`).
 */
const SECTIONS: readonly Handle[] = ["mediaLoad", "debugMode", "debugModePublish"];
/** The operations whose entry gives a result its caller takes: the view. */
const RESULTS: readonly Handle[] = ["debugView"];

/** Why a tuple is no case, or `null` for a feasible one. */
function infeasible(c: Case): string | null {
  const begin = BEGINS.includes(c.handle);
  const stop = STOPS.includes(c.handle);
  const successors: Record<Case["transition"], readonly Case["successor"][]> = {
    none: ["none"],
    replacement: ["start"],
    sameLineage: ["continue"],
    disposal: ["none", "newPlayer"],
    loss: ["none"],
    preparation: ["none"],
    errorStop: ["none"],
  };
  if (!successors[c.transition].includes(c.successor))
    return "the successor is the transition's own: a replacement's Start, a Continue's, a new Playroom only after disposal, none else";
  if (c.transition === "none" && c.window !== "inFlight")
    return "nothing retires the activation: there is no transition to order the reply against";
  if (c.window === "afterSuccessor" && c.successor === "none") return "no successor begins";
  if (
    c.window === "afterSuccessor" &&
    c.transition === "sameLineage" &&
    SECTIONS.includes(c.handle)
  )
    return "the Continue's requests for the session wait for the section the held reply is in";
  if (
    begin &&
    (c.transition === "replacement" || c.transition === "sameLineage") &&
    c.window !== "settled"
  )
    return "a later activation begins only once the one in flight settled (`begunInFlight`)";
  if (begin && c.transition === "sameLineage")
    return "a same-lineage Continue continues the shown session, which a begin in flight has not shown yet";
  if (c.transition === "preparation" && !begin && !stop)
    return "a preparation invalidates the begin and stop tokens only, which this completion does not carry";
  if (c.transition === "errorStop" && !begin)
    return "an error stop retires nothing: what completes after it is the stop-ownership tests' (`player-stop-ownership`)";
  if (c.transition === "loss" && c.window === "inFlight" && c.settlement === "success")
    return "the loss rejects every reply in transit";
  if (c.handle === "haltAck" && c.settlement === "rejection")
    return "a halt's failed acknowledgement freezes the store as its success does (`PlayerBridge.halt`)";
  return null;
}

const FEASIBLE = product(AXES).filter((coordinates) => infeasible(asCase(coordinates)) === null);

function asCase(coordinates: Coordinates): Case {
  // EVIDENCE: invariant: `product` gives the declared axes' values.
  return coordinates as Case;
}

interface FamilyHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  observe(): Promise<PlayerSession | null>;
  readonly randomRevision: Readonly<Ref<number>>;
  readonly bridge: Promise<PlayerBridge>;
  prepare(create: PlanStart): void;
  prepareRestore(restored: PlayerSession): void;
  activate(): Promise<void>;
  setDebugMode(enabled: boolean): void;
  setDebugTracing(on: boolean): void;
  debugView(request: DebugViewRequest): Promise<object | null>;
  demandCallView(): { release(): void };
  loadScriptStorage(): Promise<void>;
  prepareScript(token: string, create: PlanStart): Promise<void>;
  reportHostError(error: unknown): void;
}

let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly resolveAsset?: (path: string) => string | null;
  readonly room?: "debug";
  readonly scriptStorage?: ScriptStorageProvider;
}) => FamilyHost;
let facade: typeof InProcess;
let client: typeof ClientModule;

before(async () => {
  await loadHostFacade();
  const session = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof session.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its host API.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: the bundle the composable runs in, whose facade reaches its sessions.
  facade = (await loadPlayerModule("tests/helpers/bridge/in-process.ts")) as typeof facade;
  // EVIDENCE: validation: the bundle's client module, whose loss error the composable recognizes.
  client = (await loadPlayerModule("player/engine-bridge/client.ts")) as typeof client;
});

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const SCRIPT = [
  "let r = randomInteger(1..=6)",
  'say "rolled", instant',
  'let pick = askChoice "One", "Two"',
  'say "picked ${pick}", instant',
  "exit",
].join("\n");

async function settle() {
  for (let round = 0; round < 6; round += 1) {
    for (let turn = 0; turn < 4; turn += 1) await nextTick();
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function until(done: () => boolean, what: string) {
  for (let round = 0; round < 2_000 && !done(); round += 1)
    await new Promise((resolve) => setTimeout(resolve, round < 100 ? 0 : 1));
  assert.ok(done(), what);
}

// Each script compiles once: its cases start sessions of the same plan.
const plans = new Map<string, InstructionPlan>();
function planOf(script: string): InstructionPlan {
  let plan = plans.get(script);
  if (plan === undefined) plans.set(script, (plan = compilePlayerProject(script).plan!));
  return plan;
}

/** A Start of `script`'s cached plan's build with the clock at 0, prepared in `player`'s host. */
const startOf = async (
  player: { readonly bridge: Promise<PlayerBridge> },
  script: string,
): Promise<PlanStart> => ({
  plan: await preparedPlan(player.bridge, planOf(script)),
  issuer: await player.bridge,
  options: () => ({ wallClockMs: 0 }),
});

/** A browser surface with event targets, and audio elements the test can find. */
function browser(context: TestContext) {
  const elements: (EventTarget & { readonly src: string })[] = [];
  const surface = {
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
    window: new EventTarget(),
    Audio: class extends EventTarget {
      src = "";
      constructor() {
        super();
        elements.push(this);
      }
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
  return elements;
}

/** A Playroom on `bridge` in its own scope. */
function playerOn(bridge: PlayerBridge) {
  const scope = effectScope();
  const player = scope.run(() =>
    usePlayerSession({ bridge: Promise.resolve(bridge), resolveAsset: (path) => path }),
  )!;
  return { player, stop: () => scope.stop() };
}

interface Post {
  readonly op: string;
  readonly phase: number;
}

/** A reply `wire` holds once armed: `release` lets it go (its answer, marked, or `error`), `held` says it arrived. */
interface Hold {
  held(): boolean;
  /** The host's answer to the held request. */
  answered(): Promise<BridgeResult>;
  /** `then` runs once the reply settled, before what consumes it. */
  release(error: Error | null, then?: () => void): Promise<void>;
  /** Applies only what the host's reply does to its session's store, as a held hook would, and nothing of the page's. */
  applyHost(): Promise<void>;
}

/**
 * The host's part of a held reply hook: what the session's store does with the reply (`PlayerBridge`'s `#send`,
 * `viewCalls` and `halt`), apart from the publication the page shows.
 */
function hostPart(bridge: PlayerBridge, op: string, session: string, result: BridgeResult) {
  const store = bridge.store(session);
  if (store === null) return;
  // EVIDENCE: fixture: these ops' replies carry the session's publication as their view.
  const view = result.view as Parameters<typeof store.apply>[0];
  // EVIDENCE: fixture: a `viewCalls` reply's result and a `halt` acknowledgement's are a call view or a stop.
  const final = result.result as Parameters<typeof store.freeze>[0];
  if (op === "halt") store.freeze(final);
  else if (op === "setDebugMode") store.apply(view);
  else if (op === "viewCalls" && final !== null) {
    store.apply(view);
    // EVIDENCE: fixture: as above, a `viewCalls` reply's result is its call view.
    store.mergeCallView(final as Parameters<typeof store.mergeCallView>[0]);
  }
}

/**
 * The page's traffic on `bridge`, with replies held: each `arm` holds the reply of the next `op` posted; with `hook`, its
 * reply hook (the store's application and publication) waits with it; `mark` changes the answer
 * it gives, so that what takes it shows.
 */
function wire(bridge: PlayerBridge) {
  const posts: Post[] = [];
  const state = { phase: 0 };
  interface Armed {
    readonly op: string;
    readonly hook: boolean;
    readonly mark: (result: BridgeResult) => BridgeResult;
    session: string | null;
    reply: {
      readonly answered: Promise<BridgeResult>;
      readonly hook: ReplyHook | undefined;
      open(result: BridgeResult): void;
      fail(error: unknown): void;
    } | null;
  }
  const armed: Armed[] = [];
  const hold = (
    op: string,
    args: unknown,
    session: string | null,
    answer: (hook: ReplyHook | undefined) => Promise<BridgeResult>,
    hook?: ReplyHook,
  ) => {
    // A halt that stops nothing but a superseded session (no stop) is an end, as a release is. A post that carries a
    // run names it: the carrier's origin.
    const run = typeof args === "object" && args !== null && "run" in args ? args.run : undefined;
    const label = op === "halt" && args === null ? "halt:plain" : op;
    posts.push({ op: typeof run === "number" ? `${label}@${run}` : label, phase: state.phase });
    const each = armed.find((candidate) => candidate.op === op && candidate.reply === null);
    if (each === undefined) return answer(hook);
    each.session = session;
    const deferred = each.hook && hook !== undefined;
    let open!: (result: BridgeResult) => void;
    let fail!: (error: unknown) => void;
    const outward = new Promise<BridgeResult>((resolve, reject) => {
      open = resolve;
      fail = reject;
    });
    const answered = answer(deferred ? undefined : hook);
    // A held reply that is never let go stays pending; its own rejection is the host's, settled here.
    answered.catch(() => {});
    each.reply = { answered, hook: deferred ? hook : undefined, open, fail };
    return outward;
  };
  // The wrappers forward each op as it is sent, whatever it is: the client as its transport carries requests.
  const client = untypedClient(bridge.client);
  const request = client.request.bind(client);
  client.request = (op, args, options) =>
    hold(
      op,
      args,
      options?.session ?? null,
      (hook) => {
        const { onReply: _held, ...rest } = options ?? {};
        return request(op, args, { ...rest, ...(hook && { onReply: hook }) });
      },
      options?.onReply,
    );
  const signal = client.signal.bind(client);
  client.signal = (op, args, session, onReply) =>
    hold(op, args, session, (hook) => signal(op, args, session, hook), onReply);
  const section = client.section.bind(client);
  client.section = (session, ticket, body) =>
    section(session, ticket, (send) => {
      const wrapped: UntypedSend = (op, args, basis, onReply) =>
        hold(op, args, session, (hook) => send(op, args, basis, hook), onReply);
      return body(wrapped);
    });
  return {
    posts,
    /** Holds the reply of the next `op` posted. */
    arm(op: string, { hook = false, mark = (result: BridgeResult) => result } = {}): Hold {
      const each: Armed = { op, hook, mark, session: null, reply: null };
      armed.push(each);
      return {
        held: () => each.reply !== null,
        answered: () => each.reply!.answered,
        async release(error, then) {
          const reply = each.reply!;
          const result = await reply.answered.then(
            (value) => ({ value }),
            (thrown: unknown) => ({ thrown }),
          );
          if (then !== undefined) queueMicrotask(then);
          if (error !== null) return reply.fail(error);
          if ("thrown" in result) return reply.fail(result.thrown);
          const answer = each.mark(result.value);
          reply.hook?.(answer);
          reply.open(answer);
        },
        async applyHost() {
          const reply = each.reply!;
          const result = await reply.answered.then(
            (value) => value,
            () => null,
          );
          if (result === null || reply.hook === undefined || each.session === null) return;
          hostPart(bridge, each.op, each.session, result);
        },
      };
    },
    /** Marks what is posted from now on as after the transition. */
    next: () => void (state.phase += 1),
  };
}

// The posts any end of an activation makes, whichever completions came: releases, a plain halt, a run's retirement, and
// the random control's teardown.
const RELEASES = new Set(["release", "releaseRandom", "retireRun", "randomControl", "halt:plain"]);

/**
 * What `c`'s completion may change, against the same schedule without it: `nothing`; its own `effect`; or, for a
 * captured-origin reporter's success after a same-lineage Continue, what its lineage keeps (`lineage`): no error stop,
 * and no post, of its own.
 */
function expected(c: Case): "nothing" | "effect" | "lineage" {
  if (c.transition === "none") return "effect";
  // An error stop while a Start is in flight takes its late session as its stop target; one while a Continue begins
  // stops at once at the session it continues, so the Continue's later reply has nothing left to do.
  if (c.transition === "errorStop")
    return c.handle === "startReply" || c.handle === "lateStartStop" ? "effect" : "nothing";
  if (c.transition === "sameLineage" && REPORTERS.includes(c.handle) && c.settlement === "success")
    return "lineage";
  return "nothing";
}

/** The page's view of a session, as the two runs compare it. */
function shown(session: PlayerSession | null): string {
  if (session === null) return "none";
  const texts = session.transcriptEntries.map((entry) => entry.text).join("|");
  const marks = [
    session.state.randomDraw === null ? "" : " draw",
    session.state.debugMode ? " debug" : "",
    session.callView === null ? "" : " calls",
  ].join("");
  // The scene clock's time, which a draw's rebase moves on.
  return `${session.state.status}${marks} @${session.state.currentSessionTimeMs} [${texts}]`;
}

const FAILED = () => new TypeError("The held reply failed.");

/** How a run ends the held reply: lets it go, never does (`drop`), or refuses it quietly (`quiet`). */
type Mode = "release" | "drop" | "quiet";

/** The reference run of `c`: never letting the reply go, unless the successor waits for the section it is in. */
const reference = (c: Case): Mode =>
  c.transition === "sameLineage" && SECTIONS.includes(c.handle) ? "quiet" : "drop";

async function bounded(pending: Promise<unknown> | null, what: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: not within 3 s`)), 3_000);
  });
  try {
    await Promise.race([pending, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What an entry gave, as it settles: `pending`, `null`, `undefined`, `value` or its rejection. */
function observe(pending: Promise<unknown> | null) {
  const outcome = { value: "pending" };
  void pending?.then(
    (value) => (outcome.value = value === null || value === undefined ? String(value) : "value"),
    (error: unknown) => (outcome.value = `rejected ${nameOf(error)}`),
  );
  return outcome;
}

const nameOf = (error: unknown) => (error instanceof Error ? error.name : String(error));

/** What a run of a case saw, from its transition on. */
interface Seen {
  readonly shows: readonly string[];
  readonly errors: readonly string[];
  /** Whether the last Playroom's session shows Debug mode on, at the end. */
  readonly debug: boolean;
  /** The scene time the last Playroom's next observation reads, a second of browser time after the end. */
  readonly clock: string;
  /** The random history's revisions each Playroom took. */
  readonly revisions: readonly number[];
  readonly posts: readonly string[];
  /** What the operation's entry gave: `pending`, `null`, `value` or its rejection. */
  readonly result: string;
  readonly unhandled: number;
  /** Whether the host held nothing of the Playrooms once they went (a released, answered, unlost run). */
  readonly cleaned: boolean;
}

/** A debug view of the recent chat. */
const VIEW: DebugViewRequest = {
  messages: { limit: 10, openNewest: true },
  selected: null,
  variables: null,
  image: false,
  trees: {},
};

const SUCCESSOR = 'say "successor", instant\nlet next = askChoice ["Go"]\nexit';

/**
 * The host errors one run of `c` reports, ending its held reply as `mode` says, each as often. A same-lineage Continue
 * (the composable's `prepareRestore` of the session it shows, which no page does) of a stopped session is refused, and
 * so is one after a Debug mode publication that had not succeeded: that request changed the host without publishing
 * its revision, so the Continue's `beginRecording` is refused `basis`, rightly, as for any foreign change.
 */
function runErrors(c: Case, mode: Mode): readonly string[] {
  const playerError = c.handle === "haltAck";
  const ownStop = c.handle === "lateStartStop";
  return [
    ...(mode === "release" && c.settlement === "rejection" && c.transition === "none" && !ownStop
      ? ["TypeError: The held reply failed."]
      : []),
    ...(c.transition === "loss" ? ["BridgeLostError: The engine Worker failed: injected."] : []),
    ...(c.handle === "lateStartStop" ? ["TypeError: The Playroom failed while it began."] : []),
    ...(playerError ? ["TypeError: The Playroom failed."] : []),
    ...(c.transition === "errorStop" ? ["RangeError: The Playroom failed while it began."] : []),
    ...(playerError && c.transition === "sameLineage"
      ? ["BridgeRefusal: The Playroom stopped this session."]
      : []),
    ...(c.handle === "debugModePublish" &&
    c.transition === "sameLineage" &&
    !(c.window === "settled" && c.settlement === "success")
      ? ["BridgeRefusal: The request was made from a revision the session no longer accepts."]
      : []),
  ];
}

/** That `reported` is exactly the host errors of `c`'s runs, ended as `runs` say, each as often. */
function assertOwnErrors(c: Case, runs: readonly Mode[], reported: readonly unknown[]) {
  assert.deepEqual(
    reported
      .map((error) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error)))
      .sort(),
    runs.flatMap((mode) => runErrors(c, mode)).sort(),
    "the host errors the case's schedule raises, each as often",
  );
}

/** The generated builds of the scripts the cases play, which each case's host is served. */
const SERVED = servedBuilds();

/** The handles of Debug, which a session of generated code does not take (#3027). */
const DEBUG_HANDLES: ReadonlySet<Handle> = new Set([
  "continueDebugMode",
  "debugMode",
  "debugModePublish",
  "debugView",
]);

/**
 * Whether `c` would play the interpreter rather than its scripts' generated builds: a Debug handle.
 */
function todays(c: Case): boolean {
  return DEBUG_HANDLES.has(c.handle);
}

/** Acknowledges the page's tracing requests without a trace, which the page needs to post a view; the Worker refuses both. */
function stubTracing(bridge: PlayerBridge) {
  const client = untypedClient(bridge.client);
  const request = client.request.bind(client);
  client.request = (op, args, options) => {
    if (op !== "debugTracing" && op !== "restartTrace") return request(op, args, options);
    const reply: BridgeResult = {
      session: null,
      revision: null,
      eventsThrough: null,
      result: op === "debugTracing" ? { traceId: null } : null,
      view: null,
    };
    return Promise.resolve(reply);
  };
}

/** Runs `c` on a page of its own, ending the held reply as `mode` says. */
async function run(context: TestContext, c: Case, mode: Mode): Promise<Seen> {
  const elements = browser(context);
  // The page's clock moves only where the case moves it, so that both runs observe the same times.
  const page = { now: 1_000 };
  holdClocks(context, () => page.now);
  let viewPosts = 0;
  const bridge = facade.createInProcessBackend(BUILD, {
    packageBuild: SERVED.loader,
    wrapPort: (port) => ({
      ...port,
      post(data) {
        const message = decodeMessage(structuredClone(data));
        if (isRecord(message) && message.kind === "request" && message.op === "debugView")
          viewPosts += 1;
        port.post(data);
      },
    }),
  });
  if (c.handle === "debugView") stubTracing(bridge);
  const listeners: ((error: ClientModule.BridgeLostError) => void)[] = [];
  bridge.client.onLoss = (listener) => void listeners.push(listener);
  const lose = () => {
    bridge.client.terminate();
    const lost = new client.BridgeLostError("The engine Worker failed: injected.");
    for (const listener of listeners) listener(lost);
  };
  const traffic = wire(bridge);
  const first = playerOn(bridge);
  const players = [first];
  context.after(() => players.forEach((each) => each.stop()));
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", record);
  context.after(() => void process.off("unhandledRejection", record));
  const host = first.player;
  await host.bridge;
  const tokenOf = async (script: string) =>
    todays(c)
      ? preparedPlan(Promise.resolve(bridge), planOf(script))
      : preparedBuild(bridge, SERVED.of(script));
  // A replacement Start of a held plan, whose begin posts `start`.
  const successorPlan = c.transition === "replacement" ? await tokenOf(SUCCESSOR) : null;
  // The other Starts of the case, prepared before anything is timed.
  const preparedAgain =
    c.transition === "preparation" ? await tokenOf('say "prepared", instant\nexit') : null;
  const nextPlayerPlan =
    c.successor === "newPlayer"
      ? await tokenOf('say "next Playroom", instant\nlet next = askChoice ["Go"]\nexit')
      : null;

  // Up to the held reply.
  let pending: Promise<unknown> | null = null;
  let demand: { release(): void } | null = null;
  let held: Hold;
  const script = c.handle === "mediaLoad" ? `playAudio async "bell.mp3"\n${SCRIPT}` : SCRIPT;
  const begin = async () => {
    host.prepare({
      plan: await tokenOf(script),
      issuer: await host.bridge,
      options: () => ({ wallClockMs: 0 }),
    });
    await host.activate();
    await settle();
  };
  switch (c.handle) {
    case "startReply":
    case "lateStartStop": {
      const token = await tokenOf(script);
      held = traffic.arm("start");
      host.prepare({ plan: token, issuer: await host.bridge, options: () => ({ wallClockMs: 0 }) });
      pending = host.activate();
      // The error stop waits for the Start's session, to stop at it.
      if (c.handle === "lateStartStop") {
        await until(() => held.held(), "the Start is in the host");
        host.reportHostError(new TypeError("The Playroom failed while it began."));
      }
      break;
    }
    case "continueRecording":
    case "continueReply":
      await begin();
      held = traffic.arm(c.handle === "continueRecording" ? "beginRecording" : "continue");
      host.prepareRestore(host.session.value!);
      pending = host.activate();
      break;
    case "continueDebugMode":
      await begin();
      host.setDebugMode(true);
      await settle();
      held = traffic.arm("setDebugMode");
      // A session kept with Debug off: Continue tells it Debug is on.
      host.prepareRestore(
        hostIntroducedBuild(bridge, await preparedPlan(Promise.resolve(bridge), planOf(script)), {
          wallClockMs: 0,
        }),
      );
      pending = host.activate();
      break;
    case "haltAck":
      await begin();
      // The in-process host acknowledges a halt at once: its acknowledgement waits only with its hook held.
      held = traffic.arm("halt", { hook: true });
      host.reportHostError(new TypeError("The Playroom failed."));
      break;
    case "debugMode":
    case "debugModePublish":
      await begin();
      held = traffic.arm("setDebugMode", { hook: c.handle === "debugModePublish" });
      host.setDebugMode(true);
      break;
    case "debugView":
      host.setDebugTracing(true);
      await begin();
      held = traffic.arm("debugView");
      pending = host.debugView(VIEW);
      break;
    case "callView":
      await begin();
      held = traffic.arm("viewCalls", { hook: true });
      demand = host.demandCallView();
      break;
    case "mediaLoad": {
      await begin();
      held = traffic.arm("reportMediaLoad");
      const element = elements.find((each) => each.src.endsWith("bell.mp3"));
      assert.ok(element !== undefined, "the session plays its audio");
      element.dispatchEvent(new Event("loadedmetadata"));
      break;
    }
  }
  const outcome = observe(pending);
  await until(() => held.held(), `${c.handle}'s reply is held`);
  if (c.handle === "debugView") {
    assert.equal(viewPosts, 1, `${mode}: the page posted its view`);
    const { result } = await held.answered();
    assert.ok(isRecord(result) && typeof result.revision === "number", `${mode}: the host's view`);
    assert.equal(result.status, null, `${mode}: with no trace`);
  }
  // Browser time goes on while the reply is held.
  page.now += 5_000;

  // What each Playroom shows and reports from the transition on.
  const shows: string[] = [];
  const errors: string[] = [];
  const revisions: number[] = [];
  const recording = { on: false };
  const watchOn = (player: FamilyHost, name: string) => {
    const stops = [
      watch(
        player.session,
        (session) => void (recording.on && shows.push(`${name} ${shown(session)}`)),
        { flush: "sync" },
      ),
      watch(
        player.stopped,
        (stopped) => void (recording.on && shows.push(`${name} stopped ${stopped}`)),
        { flush: "sync" },
      ),
      watch(player.randomRevision, (revision) => void (recording.on && revisions.push(revision)), {
        flush: "sync",
      }),
      watch(player.hostError, (error) => void (recording.on && errors.push(`${name} ${error}`)), {
        flush: "sync",
      }),
    ];
    context.after(() => stops.forEach((each) => each()));
  };
  watchOn(host, "first");
  // A Start or Continue retires its predecessor at its begin, before its first post, which is held until the reply let
  // go in flight arrived.
  const begun =
    c.window === "inFlight" && c.transition === "replacement"
      ? traffic.arm("start")
      : c.window === "inFlight" && c.transition === "sameLineage"
        ? traffic.arm("beginRecording")
        : null;
  // What the transition itself does in its turn (a loss's stop, a disposal) is the same in both runs; what each Playroom
  // shows and reports is recorded after it.
  const transition = () => {
    traffic.next();
    const began = transitionTurn();
    recording.on = true;
    return began;
  };
  const transitionTurn = () => {
    switch (c.transition) {
      case "none":
        return null;
      case "replacement":
        host.prepare({ plan: successorPlan!, issuer: bridge, options: () => ({ wallClockMs: 0 }) });
        return host.activate();
      case "sameLineage":
        host.prepareRestore(host.session.value!);
        return host.activate();
      case "disposal":
        first.stop();
        return null;
      case "loss":
        lose();
        return null;
      case "preparation":
        host.prepare({ plan: preparedAgain!, issuer: bridge, options: () => ({ wallClockMs: 0 }) });
        return null;
      case "errorStop":
        host.reportHostError(new RangeError("The Playroom failed while it began."));
        return null;
    }
  };
  const successor = async (began: Promise<void> | null) => {
    await bounded(began, "the successor begins");
    if (c.successor === "newPlayer") {
      const second = playerOn(bridge);
      players.push(second);
      watchOn(second.player, "second");
      await second.player.bridge;
      second.player.prepare({
        plan: nextPlayerPlan!,
        issuer: await second.player.bridge,
        options: () => ({ wallClockMs: 0 }),
      });
      await bounded(second.player.activate(), "the new Playroom's Start begins");
    }
    await settle();
  };
  // The reference run lets nothing go, or, where the successor waits for the held section, a refusal that ends quietly.
  const error =
    mode === "quiet"
      ? new client.BridgeLostError("The reply is refused quietly.")
      : c.settlement === "rejection"
        ? FAILED()
        : null;
  // Lets the held reply go; the reference run applies only its host part (a success's store application), also before
  // its quiet refusal, so that both runs differ by the page's completion alone.
  const letGo = async (then?: () => void) => {
    page.now += 700;
    if (mode !== "drop" && mode !== "quiet") return held.release(error, then);
    if (c.settlement === "success") await held.applyHost();
    if (mode === "quiet") return held.release(error, then);
    then?.();
  };
  if (c.window === "settled") {
    let began: Promise<void> | null = null;
    await letGo(() => void (began = transition()));
    await settle();
    await successor(began);
  } else if (c.window === "inFlight") {
    const began = transition();
    if (begun !== null) {
      await until(() => begun.held(), "the successor began");
      await letGo();
      await settle();
      await begun.release(null);
    } else await letGo();
    await successor(began);
  } else {
    await successor(transition());
    await letGo();
  }
  await settle();
  const posts = traffic.posts.filter((post) => post.phase > 0).length;
  const debug = players.at(-1)!.player.session.value?.state.debugMode === true;
  // The scene clock, as the last Playroom's next observation reads it a second later. A held section (`SECTIONS`) holds
  // the session's observations too, so its cases read none.
  page.now += 1_000;
  const observed = SECTIONS.includes(c.handle)
    ? "held"
    : await players
        .at(-1)!
        .player.observe()
        .then(
          (next) => (next === null ? "none" : String(next.state.observedSessionTimeMs)),
          (thrown: unknown) => `rejected ${nameOf(thrown)}`,
        );
  // The end: every Playroom goes, and with a connection that lives, the host holds nothing of theirs.
  demand?.release();
  players.forEach((each) => each.stop());
  await settle();
  // A failure put in place of the host's answer leaves what the host made unknown to the page; a loss leaves the host's
  // cleanup to the transport's close.
  const cleaned =
    mode !== "release" ||
    c.settlement === "rejection" ||
    c.transition === "loss" ||
    facade.heldRuns(bridge).length === 0;
  const after = traffic.posts.filter((post) => post.phase > 0);
  return {
    shows,
    errors,
    revisions,
    debug,
    clock: observed,
    posts: after
      .slice(0, posts)
      .filter((post) => !RELEASES.has(post.op))
      .map((post) => post.op),
    result: outcome.value,
    unhandled: unhandled.length,
    cleaned,
  };
}

/** What both runs of a case compare: what shows, is reported and posted, and the random history's revision. */
const effects = ({ shows, errors, revisions, posts, clock }: Seen) => ({
  shows,
  errors,
  revisions,
  posts,
  clock,
});

const completed: Coordinates[] = [];

for (const coordinates of FEASIBLE) {
  const c = asCase(coordinates);
  test(`activation family: ${Object.values(c).join(" ")}`, async (context) => {
    // Every host error the test's Playrooms report, both runs' and their teardown's: one capture for the test, compared
    // with the runs' own however the case ends, in a hook registered after the runs' own teardown hooks, so it runs
    // after them.
    const reported: unknown[] = [];
    reportsInto(context, reported);
    const runs: Mode[] = ["release"];
    try {
      const released = await run(context, c, "release");
      // A begin whose reply settled before its successor began: the successor waits for the begin's own reaction
      // (`begunInFlight`), so the completion acts while its activation lives, and only then the successor replaces it.
      // No run without the reply begins the successor; the oracle is the order of their effects.
      if (BEGINS.includes(c.handle) && c.transition === "replacement" && c.window === "settled") {
        assert.equal(released.unhandled, 0, "no rejection is left unhandled");
        assert.ok(released.cleaned, "the host holds no run of the Playrooms once they went");
        const last = released.shows.at(-1) ?? "";
        assert.ok(last.includes("[successor]"), `the replacement shows last: ${last}`);
        completed.push(coordinates);
        return;
      }
      runs.push(reference(c));
      const dropped = await run(context, c, reference(c));
      assert.equal(released.unhandled, 0, "no rejection is left unhandled");
      assert.ok(released.cleaned, "the host holds no run of the Playrooms once they went");
      const outcome = expected(c);
      // Two errors wait for one late Start: one stop, the current one, acts on its session, with the first error.
      if (c.handle === "lateStartStop" && c.transition === "errorStop") {
        const diagnostic = (seen: Seen) =>
          seen.posts.filter(
            (post) => post.startsWith("halt@") || post.startsWith("commitIncident@"),
          );
        assert.deepEqual(
          diagnostic(released),
          [c.settlement === "success" ? "halt@1" : "commitIncident@1"],
          "one stop of the late Start",
        );
        assert.equal(released.errors.at(-1), "first TypeError", "the first error stays");
      }
      if (outcome === "lineage") {
        // What the lineage keeps is its publication; its success stops, posts and revises nothing of its own.
        const kept = ({ errors, revisions, posts }: Seen) => ({ errors, revisions, posts });
        assert.deepEqual(kept(released), kept(dropped), "the lineage's success stops nothing");
        // Its successor shows the lineage still, so the caller gets a view, not `null`.
        if (c.handle === "debugView" && c.settlement === "success" && c.window === "afterSuccessor")
          assert.equal(released.result, "value", "the living lineage's caller gets a view");
      } else if (outcome === "nothing") {
        assert.deepEqual(effects(released), effects(dropped), "the completion changes nothing");
        // This comparison checks the debug view's page effects.
        if (
          c.handle === "debugView" &&
          (c.settlement === "rejection" ||
            (c.window === "afterSuccessor" && c.transition === "replacement"))
        )
          assert.equal(released.result, "null", "a retired activation's operation gives nothing");
      } else if (c.handle === "debugMode" && c.settlement === "success")
        // Its publication shows as the host's reply applies, which this case does not hold (`debugModePublish` does).
        assert.equal(released.debug, true, "Debug mode shows");
      else if (RESULTS.includes(c.handle) && c.settlement === "success")
        // Its effect is what its caller takes: its result (the others' failure is the stop's).
        assert.equal(released.result, "value", "the operation gives its result");
      else
        // Its own effect shows, is reported or posted: a promise that only settled is none.
        assert.notDeepEqual(
          effects(released),
          effects(dropped),
          "the completion has its own effect",
        );
      completed.push(coordinates);
    } finally {
      context.after(() => assertOwnErrors(c, runs, reported));
    }
  });
}

test("the activation family completed every feasible full tuple, and nothing else", () => {
  assert.deepEqual(coverageGaps(FEASIBLE, completed, { tuples: true }), []);
});

/*
 * long-comment -- The cause of each order the ledger declares, which its rows cannot explain.
 * The reaction ledger: each entry's settlement and effects, in order, against peers queued before and after it (a
 * microtask and a host reply). The page shows the loss in its listener's turn. The later peer's `prepare` has no
 * session queue, so in `mediaLoad` its reply overtakes the session effects in this ledger. The
 * bridge leaves those orders open. Loss rejects pending requests directly, putting `reply before lost` ahead of the
 * later microtask. Both `start` and `heldStart` use a held plan and show on its reply. With `ACTIVATION_LEDGER_OUT`
 * set, the ledgers are written there as JSON, to compare another head's run with this one's.
 */

const ENTRIES = [
  "start",
  "heldStart",
  "continue",
  "errorStop",
  "debugMode",
  "debugView",
  "callView",
  "mediaLoad",
  "loss",
] as const;
type Entry = (typeof ENTRIES)[number];

async function ledgerOf(context: TestContext, entry: Entry): Promise<string[]> {
  const reported: unknown[] = [];
  reportsInto(context, reported);
  const elements = browser(context);
  holdClocks(context, () => 1_000);
  const bridge = facade.createInProcessBackend(BUILD, { packageBuild: servedBuild });
  const listeners: ((error: ClientModule.BridgeLostError) => void)[] = [];
  bridge.client.onLoss = (listener) => void listeners.push(listener);
  const made = playerOn(bridge);
  context.after(made.stop);
  const host = made.player;
  await host.bridge;
  const script = entry === "mediaLoad" ? `playAudio async "bell.mp3"\n${SCRIPT}` : SCRIPT;
  if (entry === "debugView") {
    stubTracing(bridge);
    host.setDebugTracing(true);
  }
  // A Start of a held plan, prepared in the host first.
  const token =
    entry === "heldStart" || entry === "start"
      ? await preparedPlan(host.bridge, planOf(script))
      : null;
  if (entry !== "start" && entry !== "heldStart") {
    host.prepare(await startOf(host, script));
    await host.activate();
    await settle();
  }
  const log: string[] = [];
  const stops = [
    watch(host.session, (session) => void log.push(`show ${shown(session)}`), { flush: "sync" }),
    watch(host.hostError, (error) => void log.push(`error ${error}`), { flush: "sync" }),
    watch(host.randomRevision, () => void log.push("revision"), { flush: "sync" }),
  ];
  context.after(() => stops.forEach((each) => each()));
  const peer = (when: string) => {
    queueMicrotask(() => void log.push(`microtask ${when}`));
    void bridge.client.request("prepare", { source: scriptSource("exit") }).then(
      () => void log.push(`reply ${when}`),
      () => void log.push(`reply ${when} lost`),
    );
  };
  const settled = (pending: Promise<unknown>) =>
    void pending.then(
      (value) =>
        void log.push(`settled ${value === null || value === undefined ? String(value) : "value"}`),
      (error: unknown) => void log.push(`rejected ${nameOf(error)}`),
    );
  peer("before");
  switch (entry) {
    case "start":
      host.prepare({
        plan: token!,
        issuer: await host.bridge,
        options: () => ({ wallClockMs: 0 }),
      });
      settled(host.activate());
      break;
    case "heldStart":
      host.prepare({
        plan: token!,
        issuer: await host.bridge,
        options: () => ({ wallClockMs: 0 }),
      });
      settled(host.activate());
      break;
    case "continue":
      host.prepareRestore(host.session.value!);
      settled(host.activate());
      break;
    case "errorStop":
      host.reportHostError(new TypeError("The Playroom failed."));
      break;
    case "debugMode":
      host.setDebugMode(true);
      break;
    case "debugView":
      settled(host.debugView(VIEW));
      break;
    case "callView":
      context.after(host.demandCallView().release);
      break;
    case "mediaLoad":
      elements
        .find((each) => each.src.endsWith("bell.mp3"))!
        .dispatchEvent(new Event("loadedmetadata"));
      break;
    case "loss": {
      bridge.client.terminate();
      const lost = new client.BridgeLostError("The engine Worker failed: injected.");
      for (const listener of listeners) listener(lost);
      break;
    }
  }
  // Registered after the entry's own hooks, so that it also sees what the Playroom's stop reports.
  context.after(() =>
    assert.deepEqual(
      reported.map((error) =>
        error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      ),
      entry === "errorStop"
        ? ["TypeError: The Playroom failed."]
        : entry === "loss"
          ? ["BridgeLostError: The engine Worker failed: injected."]
          : [],
      "the entry's own host errors",
    ),
  );
  peer("after");
  await settle();
  return log;
}

const LEDGER: Readonly<Record<Entry, readonly string[]>> = {
  start: [
    "microtask before",
    "microtask after",
    "reply before",
    "show waiting @0 [rolled]",
    "settled undefined",
    "reply after",
  ],
  heldStart: [
    "microtask before",
    "microtask after",
    "reply before",
    "show waiting @0 [rolled]",
    "settled undefined",
    "reply after",
  ],
  continue: [
    "show none",
    "microtask before",
    "microtask after",
    "reply before",
    "reply after",
    "show waiting @0 [rolled]",
    "settled undefined",
  ],
  errorStop: [
    "show waiting calls @0 [rolled]",
    "error TypeError",
    "microtask before",
    "microtask after",
    "reply before",
    "reply after",
  ],
  debugMode: [
    "microtask before",
    "microtask after",
    "reply before",
    "show waiting debug @0 [rolled]",
    "reply after",
  ],
  debugView: [
    "microtask before",
    "microtask after",
    "reply before",
    "settled value",
    "reply after",
  ],
  callView: [
    "microtask before",
    "microtask after",
    "reply before",
    "show waiting calls @0 [rolled]",
    "reply after",
  ],
  mediaLoad: [
    "microtask before",
    "microtask after",
    "reply before",
    "reply after",
    "show waiting @0 []",
    "show waiting @0 [rolled]",
  ],
  loss: [
    "error BridgeLostError",
    "microtask before",
    "reply before lost",
    "microtask after",
    "reply after lost",
  ],
};

test("activation ledger: each entry settles and acts in the order it did, but for the declared differences", async (context) => {
  const ledgers: Record<string, string[]> = {};
  for (const entry of ENTRIES)
    await context.test(entry, async (subtest) => {
      ledgers[entry] = await ledgerOf(subtest, entry);
    });
  const out = process.env.ACTIVATION_LEDGER_OUT;
  if (out !== undefined) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(out, `${JSON.stringify(ledgers, null, 1)}\n`);
  }
  assert.deepEqual(ledgers, LEDGER);
});

test("Debug mode changes take turns in the session's queue, and the session ends as last asked", async (context) => {
  browser(context);
  const bridge = facade.createInProcessBackend(BUILD, { packageBuild: servedBuild });
  const traffic = wire(bridge);
  const made = playerOn(bridge);
  context.after(made.stop);
  const host = made.player;
  await host.bridge;
  host.prepare(await startOf(host, SCRIPT));
  await host.activate();
  await settle();
  const changes = () => traffic.posts.filter((post) => post.op === "setDebugMode").length;
  // The second change's reply waits with its application: what shows meanwhile is the first's.
  const [on, off] = [traffic.arm("setDebugMode"), traffic.arm("setDebugMode", { hook: true })];
  host.setDebugMode(true);
  host.setDebugMode(false);
  await until(() => on.held(), "the first change is in the host");
  await settle();
  assert.equal(changes(), 1, "the second change waits for the first's reply");
  await on.release(null);
  await until(() => off.held(), "the second change is in the host");
  host.setDebugMode(true);
  await off.release(null);
  await until(() => changes() === 3, "the third change is sent");
  await settle();
  assert.equal(host.session.value?.state.debugMode, true, "the session ends as last asked");
});
