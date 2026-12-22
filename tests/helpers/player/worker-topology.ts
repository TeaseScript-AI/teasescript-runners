import assert from "node:assert/strict";
import baseTest, { after, type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import type * as Client from "../../../player/engine-bridge/client.js";
import type * as InProcess from "../bridge/in-process.js";
import type { BuildIdentity } from "../../../player/engine-bridge/protocol.js";
import {
  ADMITTED_FOR_GENERATED,
  type PackageBuild,
} from "../../../player/engine-bridge/player-ops.js";
import { decodeMessage } from "../../../player/engine-bridge/transport.js";
import { isHostRequest } from "../../../player/engine-bridge/worker-host.js";
import type * as Bridge from "../../../player/runtime/player-bridge.js";
import type { PlayerBridge } from "../../../player/runtime/player-bridge.js";
import { coverageGaps, type Coordinates } from "../family-coverage.js";
import { loadPlayerModule } from "../player-modules.js";
import type { PlayerSession } from "../../../player/runtime/runtime-view.js";
import { servedBuild, servedSoFar } from "./build-registry.js";
import { NO_MARKS } from "../../../player/debug/debug-history-marks.js";
import { issueOf, skipping } from "../core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The composable uses the engine host on a Node Worker, normally through `node-worker.ts`. At this connection's port,
 * `hold(op)` buffers every reply arriving once the first later request for `op` is posted, until `release`;
 * `held(later?)` waits for the targeted reply or the latest request for `later` since `hold`; `posts` logs what reached
 * the port. `lose()` ends the thread and resolves once its exit ran the loss listeners.
 */

/** Where a row's engine runs: the Playroom's only topology, a Worker. Rows keep it in their names. */
export type Topology = "worker";

/** Whether the engine's host admits a request of op `op` for a session of generated code: its Playroom ops, or its own. */
export function admittedForGenerated(op: string): boolean {
  return ADMITTED_FOR_GENERATED.has(op) || isHostRequest(op);
}

/*
 * A setting of a run, read once when this module loads (docs/testing/VERIFY-PLAYROOM-AND-BRIDGE.md "Worker-topology
 * settings"): `PLAYER_TEST_WORKER_DELAY_MS`, a whole number of milliseconds (default 0) by which every message from a
 * Worker reaches its client late, in the order the Worker sent it (`delayedDelivery`).
 */

/** The delay `setting` gives every message from a Worker: a whole number of milliseconds, 0 when empty. */
export function workerDelayMs(setting: string | undefined): number {
  if (setting === undefined || setting === "") return 0;
  const ms = /^\d+$/u.test(setting) ? Number(setting) : Number.NaN;
  if (!Number.isSafeInteger(ms))
    throw new Error(
      `PLAYER_TEST_WORKER_DELAY_MS is a whole number of milliseconds, not ${JSON.stringify(setting)}.`,
    );
  return ms;
}

export const TOPOLOGIES: readonly Topology[] = ["worker"];
const WORKER_DELAY_MS = workerDelayMs(process.env["PLAYER_TEST_WORKER_DELAY_MS"]);

// The real timer and monotonic clock, as this module loads: a test that mocks timers, `Date` or `performance` later
// neither moves nor holds a delayed delivery.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const monotonicMs = () => Number(process.hrtime.bigint() / 1_000_000n);

/**
 * Runs each callback given to `run` `delayMs` after it was given, in the order given, on the real timer; at 0, at once.
 * Each runs in a task of its own, as each of a Worker's events does, so the promise work one starts settles before the
 * next. `cancel` drops the callbacks not yet run and every later one, so none runs after the test that owned them.
 */
export function delayedDelivery(delayMs: number) {
  const queue: { readonly due: number; readonly deliver: () => void }[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;
  const schedule = () => {
    if (timer === null && queue.length > 0)
      timer = realSetTimeout(drain, Math.max(0, queue[0]!.due - monotonicMs()));
  };
  const drain = () => {
    timer = null;
    try {
      if (queue.length > 0 && queue[0]!.due <= monotonicMs()) queue.shift()!.deliver();
    } finally {
      schedule();
    }
  };
  return {
    run(deliver: () => void): void {
      if (cancelled) return;
      if (delayMs === 0) return deliver();
      queue.push({ due: monotonicMs() + delayMs, deliver });
      schedule();
    },
    cancel(): void {
      cancelled = true;
      queue.length = 0;
      if (timer !== null) realClearTimeout(timer);
      timer = null;
    },
    pending: (): number => queue.length,
  };
}

/** A request the client posted, as it reached the port, with the page's clock then (`performance.now()`). */
export interface Posted {
  readonly id: number;
  readonly op: string;
  readonly session: string | null;
  readonly args: unknown;
  readonly at: number;
}

export interface TopologyBridge {
  readonly topology: Topology;
  readonly bridge: PlayerBridge;
  readonly posts: readonly Posted[];
  /** Posted requests whose replies have not reached the client, including held or delayed replies. */
  unanswered(): number;
  lose(): Promise<void>;
  hold(op: string): void;
  held(later?: string): Promise<void>;
  release(): void;
  assertTopology(): void;
  /** Resolves with the thread's exit code once it exited. */
  readonly exited: Promise<number>;
  /** The thread that runs the host: its id, and how many messages it sent. */
  readonly thread: { readonly id: number; readonly messages: () => number };
}

const BUILD: BuildIdentity = { commit: null, dirty: null, mode: null, appVersion: null };
// The engine's Node Worker entry, which hosts these tests' Worker sessions.
const ENGINE_WORKER = new URL("../../../player/engine-bridge/node-worker.js", import.meta.url);

let client: typeof Client | null = null;
let bridgeModule: typeof Bridge | null = null;

/** Loads the bundle's client and bridge: call it in a `before` hook of a file that uses the helper. */
export async function loadTopology(): Promise<void> {
  // EVIDENCE: validation: the bundle's own modules, whose instances the composable runs with.
  client = (await loadPlayerModule("player/engine-bridge/client.ts")) as typeof Client;
  // EVIDENCE: validation: as above.
  bridgeModule = (await loadPlayerModule("player/runtime/player-bridge.ts")) as typeof Bridge;
}

/**
 * The in-process backend of the bundle the composable runs in, for a test to pass as the composable's `bridge`. Its
 * options are the backend's: replies after `delayMs`, and `packageBuild`, by default the builds the test process serves
 * (`build-registry.ts`).
 */
export async function inProcessBackend(
  options: NonNullable<Parameters<typeof InProcess.createInProcessBackend>[1]> = {},
): Promise<PlayerBridge> {
  // EVIDENCE: validation: the bundle's own module, whose instances the composable runs with.
  const module = (await loadPlayerModule("tests/helpers/bridge/in-process.ts")) as typeof InProcess;
  return module.createInProcessBackend(BUILD, {
    ...options,
    packageBuild: options.packageBuild ?? servedBuild,
  });
}

/**
 * How long a wait on the engine's host may take: a reply or publication of a real Worker, which the host's load decides.
 * The slowest measured took about 0.6 s on a loaded queue host.
 */
const HOST_MS = 30_000;

/**
 * Whether a wait on the engine's host that began now may still go on: for `HOST_MS`, on the process's monotonic clock
 * (`process.hrtime`), which no test mocks as it does `Date`, `performance` and timers. Make it once per wait, outside
 * its loop: one made again each round renews the allowance without end. It neither waits nor fails: its caller yields
 * to real time between checks, so a Worker's messages arrive, and fails with its own label. For `until`, and for a wait
 * that steps a mocked clock itself. A test's several host waits still share the runner's limit per test.
 */
export function withinHostTime(): () => boolean {
  const deadline = process.hrtime.bigint() + BigInt(HOST_MS) * 1_000_000n;
  return () => process.hrtime.bigint() < deadline;
}

/**
 * Waits in short real-time turns until `check` holds, else fails `never: <label>` (a label function is read only then).
 * `on` is what `check` depends on: `"step"`, local work after the host replies it needs (1,000 turns); `"host"`, a host
 * reply or publication still under way, a held one too (`HOST_MS`). A wrong `"step"` fails on a slow runner or under
 * the delayed challenge. Real timers: a loop that steps a mocked clock uses `withinHostTime`.
 */
export async function until(
  check: () => boolean,
  label: string | (() => string),
  on: "step" | "host",
): Promise<void> {
  const within = withinHostTime();
  const waiting = (turn: number) => (on === "host" ? within() : turn < 1_000);
  for (let turn = 0; waiting(turn); turn += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.fail(`never: ${typeof label === "string" ? label : label()}`);
}

/**
 * Makes an in-process `bridge`'s client lose its Worker on the returned call, as a real loss: the client ends, and its
 * loss listeners get a `Lost` (the error class of the client module the bridge was built with). Call it before anything
 * registers a loss listener.
 */
export function inProcessLoss(
  bridge: PlayerBridge,
  Lost: new (message: string) => Client.BridgeLostError,
): () => void {
  const listeners: ((error: Client.BridgeLostError) => void)[] = [];
  bridge.client.onLoss = (listener) => void listeners.push(listener);
  // The loss ends the client itself, not through a `terminate` a test counts as the Playroom's.
  const end = bridge.client.terminate.bind(bridge.client);
  return () => {
    end();
    const lost = new Lost("The engine Worker failed: injected.");
    for (const listener of listeners) listener(lost);
  };
}

/** A message as it crosses: the request or reply it decodes to, or `null` for another kind. */
function decoded(
  message: unknown,
): {
  readonly kind: string;
  readonly id: number;
  readonly op?: string;
  readonly session?: string | null;
  readonly args?: unknown;
} | null {
  const value: unknown = decodeMessage(message);
  if (typeof value !== "object" || value === null || !("kind" in value) || !("id" in value))
    return null;
  // EVIDENCE: fixture: the bridge's requests and replies carry `kind` and a numeric `id`; a request, `op`, `session` and `args`.
  return value as {
    kind: string;
    id: number;
    op?: string;
    session?: string | null;
    args?: unknown;
  };
}

/** The log's entry for a request as it reaches the port. */
const postOf = (request: {
  readonly id: number;
  readonly op?: string;
  readonly session?: string | null;
  readonly args?: unknown;
}): Posted => ({
  id: request.id,
  op: request.op!,
  session: request.session ?? null,
  args: request.args ?? null,
  at: performance.now(),
});

/**
 * A bridge on a Worker, ended after the test. Its post log and reply gate are this connection's alone. Its host loads
 * the generated builds `packageBuilds` gives by package id, as a browser's loads them from its server: by default those
 * the test process serves when it is constructed (`build-registry.ts`).
 */
export async function topologyBridge(
  context: TestContext,
  topology: Topology,
  {
    packageBuilds = servedSoFar(),
  }: { readonly packageBuilds?: Readonly<Record<string, PackageBuild>> } = {},
): Promise<TopologyBridge> {
  assert.ok(client && bridgeModule, "call loadTopology first");
  const delivery = delayedDelivery(WORKER_DELAY_MS);
  const made = await onWorker(ENGINE_WORKER, delivery, packageBuilds);
  // A delivery received before the test's end still reaches the client through the test's own loss, release and
  // waits; at its end, those not yet delivered are dropped.
  context.after(() => {
    made.bridge.client.terminate();
    delivery.cancel();
  });
  const assertTopology = () => {
    assert.ok(
      made.thread.id > 0 && made.thread.messages() > 0,
      "the host runs on a thread that answered",
    );
  };
  // No row can run labelled `worker` without a Worker.
  assertTopology();
  return { ...made, topology, assertTopology };
}

/**
 * The connections of one Playroom on a Worker: the first, and each fresh one its `nextConnection` (`next`) opens after a
 * loss, each ended after the test. `calls()` counts `next`'s calls; `failNext()` makes the next call
 * reject, as a connection that cannot open; `armNext(step)` runs `step` on the next fresh connection, and waits for it,
 * before `next` gives it. `ends(connection)` counts the calls of its client's `terminate()` during the test.
 */
export async function topologyConnections(
  context: TestContext,
  topology: Topology,
  options: { readonly packageBuilds?: Readonly<Record<string, PackageBuild>> } = {},
) {
  const ends = new Map<TopologyBridge, number>();
  const counted = (connection: TopologyBridge) => {
    const client = connection.bridge.client;
    const terminate = client.terminate.bind(client);
    ends.set(connection, 0);
    client.terminate = () => {
      ends.set(connection, (ends.get(connection) ?? 0) + 1);
      terminate();
    };
    return connection;
  };
  const made: TopologyBridge[] = [counted(await topologyBridge(context, topology, options))];
  let calls = 0;
  let failing = false;
  let armed: ((fresh: TopologyBridge) => void | Promise<void>) | null = null;
  return {
    /** Each connection made, the first included, in order. */
    get made(): readonly TopologyBridge[] {
      return made;
    },
    first: made[0]!,
    /** The connection opened last. */
    current: () => made.at(-1)!,
    calls: () => calls,
    ends: (connection: TopologyBridge) => ends.get(connection) ?? 0,
    failNext: () => void (failing = true),
    armNext: (step: (fresh: TopologyBridge) => void | Promise<void>) => void (armed = step),
    async next(): Promise<PlayerBridge> {
      calls += 1;
      if (failing) {
        failing = false;
        throw new Error("The engine Worker could not be opened.");
      }
      const fresh = counted(await topologyBridge(context, topology, options));
      made.push(fresh);
      const step = armed;
      armed = null;
      await step?.(fresh);
      return fresh.bridge;
    },
  };
}
export type TopologyConnections = Awaited<ReturnType<typeof topologyConnections>>;

/**
 * `port` with this connection's post log and reply gate: each request it posts is logged; once the gate's target op is
 * posted, every reply from then on waits at the port, the target's among them, until `release`.
 */
function gatedPort(port: Client.ClientPort) {
  const posts: Posted[] = [];
  const unanswered = new Set<number>();
  const gate: {
    target: string | null;
    id: number | null;
    holding: boolean;
    heldTarget: boolean;
    from: number;
  } = { target: null, id: null, holding: false, heldTarget: false, from: 0 };
  const buffered: unknown[] = [];
  let deliver: (data: unknown) => void = () => {};
  const gated: Client.ClientPort = {
    ...port,
    post: (message) => {
      const request = decoded(message);
      if (request?.kind === "request") {
        posts.push(postOf(request));
        unanswered.add(request.id);
        if (gate.target !== null && request.op === gate.target && gate.id === null) {
          gate.id = request.id;
          gate.holding = true;
        }
      }
      port.post(message);
    },
    listen: (listener) => {
      deliver = (data) => {
        const reply = decoded(data);
        if (reply?.kind === "reply") unanswered.delete(reply.id);
        listener(data);
      };
      port.listen((data) => {
        // Decoding a flat packet replaces its links in place: forward the root, never the consumed envelope.
        const message = decodeMessage(data);
        if (!gate.holding) return deliver(message);
        if (decoded(message)?.id === gate.id) gate.heldTarget = true;
        buffered.push(message);
      });
    },
  };
  return {
    port: gated,
    posts,
    unanswered: () => unanswered.size,
    hold: (op: string) =>
      void Object.assign(gate, { target: op, id: null, heldTarget: false, from: posts.length }),
    held: (later?: string) =>
      until(
        () => {
          if (later === undefined) return gate.heldTarget;
          const last = posts.slice(gate.from).findLast((post) => post.op === later);
          return last !== undefined && buffered.some((data) => decoded(data)?.id === last.id);
        },
        `the reply to ${later ?? gate.target} held at the port; posted since: ${posts
          .slice(gate.from)
          .map((post) => post.op)
          .join(", ")}`,
        "host",
      ),
    release: () => {
      Object.assign(gate, { holding: false, target: null });
      for (const data of buffered.splice(0)) deliver(data);
    },
  };
}

async function onWorker(
  entry: URL,
  delivery: ReturnType<typeof delayedDelivery>,
  packageBuilds: Readonly<Record<string, PackageBuild>>,
): Promise<Omit<TopologyBridge, "topology" | "assertTopology">> {
  const worker = new Worker(entry, { workerData: { build: BUILD, packageBuilds } });
  const exited = new Promise<number>((resolve) => worker.once("exit", resolve));
  let messages = 0;
  // A failure takes its place in the same order as the messages: a reply the Worker sent before it ended reaches the
  // client before the loss does. This holds by construction (`onFailure` goes through `delivery.run`); no test
  // asserts it.
  const { port, posts, unanswered, hold, held, release } = gatedPort({
    post: (message) => worker.postMessage(message),
    listen: (listener) =>
      void worker.on("message", (data: unknown) => {
        messages += 1;
        delivery.run(() => listener(data));
      }),
    onFailure: (listener) => {
      const fail = (error: Error) => delivery.run(() => listener(error));
      worker.on("error", fail);
      worker.on("messageerror", fail);
      worker.on("exit", (code) => fail(new Error(`The worker exited with code ${code}.`)));
    },
    terminate: () => void worker.terminate(),
  });
  const bridge = new bridgeModule!.PlayerBridge(await client!.connectBridge(port, BUILD));
  return {
    bridge,
    posts,
    unanswered,
    exited,
    thread: { id: worker.threadId, messages: () => messages },
    lose: () =>
      new Promise<void>((resolve) => {
        bridge.client.onLoss(() => resolve());
        void worker.terminate();
      }),
    hold,
    held,
    release,
  };
}

/** A row's acknowledgement that its body reached its end: `rows` gives each row its own, through `end()`. */
export class RowEnd {
  readonly #row: string;
  constructor(row: string) {
    this.#row = row;
  }
  toString(): string {
    return this.#row;
  }
}

/**
 * A file's rerun registry: `rows` makes one test per listed topology. A row completes once its body returned its `end()`
 * and its cleanup ran; the file's end checks every row completed, unless a name filter ran only some. It covers only
 * registered cases and cannot tell that every assertion ran: a body that returns `end()` early, or skips assertions in
 * a branch, completes its row.
 */
export function rerunRegistry<Id extends string>(cases: Readonly<Record<Id, readonly Topology[]>>) {
  const feasible: Coordinates[] = Object.entries<readonly Topology[]>(cases).flatMap(
    ([id, topologies]) => topologies.map((topology) => ({ case: id, topology })),
  );
  const completed: Coordinates[] = [];
  const registered = new Set<Id>();
  // A test name filter skips rows, so their completion says nothing: the check runs only over the whole file.
  const filtered = [...process.execArgv, ...process.argv].some((arg) =>
    /^--test-(name|skip)-pattern/.test(arg),
  );
  after(() => {
    if (filtered) return;
    assert.deepEqual(
      coverageGaps(feasible, completed, { tuples: true }),
      [],
      "registered rows (a test name filter leaves rows out: run the whole file)",
    );
  });
  return {
    rows(
      id: Id,
      name: string,
      body: (context: TestContext, topology: Topology, end: () => RowEnd) => Promise<RowEnd>,
    ): void {
      // One registration per case: a second would complete the first's coordinates in its place.
      assert.ok(!registered.has(id), `the case ${id} is registered twice`);
      registered.add(id);
      for (const topology of cases[id]) {
        // (a row the type core's list holds does not complete until its issue lands, #5692)
        if (issueOf(import.meta.url, `${name} (${topology})`) !== undefined)
          completed.push({ case: id, topology });
        test(`${name} (${topology})`, async (context) => {
          const token = new RowEnd(`${id} (${topology})`);
          const returned = await body(context, topology, () => token);
          assert.equal(returned, token, "the row's body returned its own end()");
          context.after(() => void completed.push({ case: id, topology }));
        });
      }
    },
  };
}

/** The JSON of the `state` of the save that is the host's checkpoint of `session` (`captureCheckpoint`). */
export async function checkpointStateText(
  bridge: PlayerBridge,
  session: PlayerSession,
): Promise<string> {
  const { checkpointJson } = await bridge.read(session, "captureCheckpoint");
  // EVIDENCE: test: the host's save, its format asserted next.
  const saved = JSON.parse(checkpointJson) as {
    readonly format?: unknown;
    readonly state?: unknown;
  };
  assert.equal(saved.format, "teasescript-save", "a checkpoint is a generated build's save");
  return JSON.stringify(saved.state);
}

/**
 * `session`, kept by its host as the Playroom keeps it (`captureKeep`); the call restores it there as a Continue does
 * (`restoreKept`).
 */
export async function keptForContinue(bridge: PlayerBridge, session: PlayerSession) {
  const keep = await bridge.read(session, "captureKeep", { plan: session.planToken });
  if (keep.kind !== "captured") assert.fail(`The capture gave ${keep.kind}.`);
  const events = bridge.latest(session)!.events.slice(0, keep.eventsThrough);
  return async (): Promise<PlayerSession> => {
    const restored = await bridge.restoreKept(
      session.planToken,
      keep.planJson!,
      keep.snapshotJson,
      events,
      NO_MARKS,
    );
    if (typeof restored !== "object") assert.fail(`The restore gave ${restored}.`);
    return restored;
  };
}
