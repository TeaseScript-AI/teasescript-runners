import type { InstructionPlan, FreshRuntimeOptions } from "../../../src/playback.js";
import {
  ensureRun,
  RetiredRunError,
  type RunBegin,
} from "../../../player/engine-bridge/recording/export-observation.js";
import {
  createGeneratedPlayerSession,
  type PlayerRuntimeSession,
} from "../../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../../player/runtime/runtime-view.js";
import { PlayerBridge } from "../../../player/runtime/player-bridge.js";
import {
  openBridge,
  type ClientPort,
  type WireJournal,
} from "../../../player/engine-bridge/client.js";
import {
  closeConnection,
  playerBridgeOps,
  playerOpsContext,
  type PlayerOpsContext,
} from "../../../player/engine-bridge/player-ops.js";
import type { BuildIdentity } from "../../../player/engine-bridge/protocol.js";
import {
  HeldSession,
  introduction,
  type StartOptions,
} from "../../../player/engine-bridge/ops/session.js";
import type { HeldBuild } from "../../../player/runtime/generated-runner.js";
import type { SaveSpacing } from "../../../player/engine-bridge/save-spacing.js";
import { decodeMessage } from "../../../player/engine-bridge/transport.js";
import {
  NO_MARKS,
  parseHistoryMarks,
  type HistoryMarks,
} from "../../../player/debug/debug-history-marks.js";
import {
  startBridgeHost,
  type HostPort,
  type HostSessions,
} from "../../../player/engine-bridge/worker-host.js";

/*
 * The engine's backend in the caller's realm, for tests: the same host and ops as the engine's Worker, over a port pair
 * that passes every message through `structuredClone`. A session op runs when posted; replies arrive later, on a
 * microtask or after `delayMs`, except that the facade, and a stop unless `stopAsWorker`, first deliver the replies in
 * transit of the session they reach. The **facade** below reaches the host's sessions synchronously.
 */

interface Backend {
  readonly bridge: PlayerBridge;
  readonly context: PlayerOpsContext;
  readonly sessions: HostSessions;
  /** Delivers the replies of `session` still in transit, in order, before anything else of it happens. */
  flush(session: string): void;
}

const backends = new WeakMap<PlayerBridge, Backend>();

/** The in-process backend of a connection, or a programming error for any other connection. */
function backendOf(connection: PlayerBridge): Backend {
  const backend = backends.get(connection);
  if (backend === undefined)
    throw new Error("This Playroom session belongs to no in-process backend.");
  return backend;
}

function heldOf(backend: Backend, session: PlayerSession): HeldSession {
  backend.flush(session.id);
  const held = backend.sessions.get(session.id);
  if (held === undefined) throw new Error("The host holds no such session.");
  // EVIDENCE: validation: every session the Playroom's ops and this facade add is a HeldSession.
  return held as HeldSession;
}

/**
 * Starts the in-process backend: the Playroom's ops served on a port pair in this realm. With `delayMs`, replies arrive
 * after that delay. A stop delivers the session's replies in transit and its acknowledgement at once, which no Worker
 * does (#2862), unless `stopAsWorker`. `wrapPort` wraps the client's port; `journal` hears its wire; `saves` spaces
 * the sessions' saves. The other options are `playerOpsContext`'s.
 */
export function createInProcessBackend(
  build: BuildIdentity,
  options: {
    readonly delayMs?: number;
    readonly stopAsWorker?: boolean;
    readonly wrapPort?: (port: ClientPort) => ClientPort;
    readonly journal?: WireJournal;
    readonly saves?: SaveSpacing;
  } & NonNullable<Parameters<typeof playerOpsContext>[0]> = {},
): PlayerBridge {
  let toHost: ((data: unknown) => void) | null = null;
  let toClient: ((data: unknown) => void) | null = null;
  const transit: { readonly session: string | null; readonly data: unknown }[] = [];
  const deliverOne = () => {
    const next = transit.shift();
    if (next !== undefined) toClient?.(next.data);
  };
  const schedule = () =>
    options.delayMs === undefined
      ? queueMicrotask(deliverOne)
      : setTimeout(deliverOne, options.delayMs);
  const hostPort: HostPort = {
    post: (message) => {
      // Decoded on receipt, so `flush` reads the session of a reply that crossed as a flat form.
      const data = decodeMessage(structuredClone(message));
      const session =
        typeof data === "object" &&
        data !== null &&
        "session" in data &&
        typeof data.session === "string"
          ? data.session
          : null;
      transit.push({ session, data });
      schedule();
    },
    listen: (listener) => void (toHost = listener),
  };
  const clientPort: ClientPort = {
    post: (message) => toHost?.(structuredClone(message)),
    listen: (listener) => void (toClient = listener),
    onFailure: () => {},
    // The client ends, by a loss or `terminate()`, and terminates its port first (`client.ts`), so the host here, which
    // outlives it, closes the connection directly: nothing goes through the ended client.
    terminate: () => {
      toHost = null;
      toClient = null;
      transit.length = 0;
      closeConnection(context, sessions);
    },
  };
  const { client } = openBridge(
    options.wrapPort?.(clientPort) ?? clientPort,
    build,
    options.journal,
  );
  const context = playerOpsContext(options);
  const sessions = startBridgeHost(
    hostPort,
    playerBridgeOps(context),
    build,
    context.delivery,
    options.saves ?? null,
    // A host that takes saves records its debug form loads too, as the Worker's does.
    options.saves === undefined ? null : context.loads,
  );
  const bridge = new PlayerBridge(client);
  const flush = (session: string) => {
    for (let index = 0; index < transit.length;) {
      if (transit[index]!.session !== session) index += 1;
      else toClient?.(transit.splice(index, 1)[0]!.data);
    }
  };
  if (options.stopAsWorker !== true) {
    const halt = bridge.halt.bind(bridge);
    bridge.halt = (session, stop) => {
      const acknowledged = halt(session, stop);
      flush(session.id);
      return acknowledged;
    };
  }
  backends.set(bridge, { bridge, context, sessions, flush });
  return bridge;
}

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };

/**
 * The tests' in-process backend, of no build; with `delayMs`, its replies arrive that much later; with `packageBuild`,
 * it loads generated builds there.
 */
export function inProcessBridge(
  delayMs?: number,
  packageBuild?: PlayerOpsContext["packageBuild"],
): Promise<PlayerBridge> {
  return Promise.resolve(
    createInProcessBackend(BUILD, {
      ...(delayMs === undefined ? {} : { delayMs }),
      ...(packageBuild === undefined ? {} : { packageBuild }),
    }),
  );
}

/** `session`, a session of generated code a test made of a build the host holds, as a session the host now holds. */
export function introduced(bridge: PlayerBridge, session: PlayerRuntimeSession): PlayerSession {
  return introduceNow(bridge, () => session, NO_MARKS);
}

/**
 * A fresh session of the generated build the host holds under `token` (`preparedBuild`), with `options`, as a session the
 * in-process host now holds: what `introduced` does for an adapter session a test made, for a build's.
 */
export function introducedBuild(
  bridge: PlayerBridge,
  token: string,
  options: FreshRuntimeOptions = {},
): PlayerSession {
  return introduceNow(
    bridge,
    (host) => createGeneratedPlayerSession(host.build(token).fresh(options)),
    NO_MARKS,
  );
}

/** A result of an adapter function with each of its sessions replaced by the main side's. */
export type Hatched<R> = R extends PlayerRuntimeSession
  ? PlayerSession
  : R extends { readonly session: PlayerRuntimeSession }
    ? Omit<R, "session"> & { readonly session: PlayerSession }
    : R;

const isAdapterSession = (value: unknown): value is PlayerRuntimeSession =>
  typeof value === "object" && value !== null && "engine" in value && "plan" in value;

/**
 * **Facade.** Runs `op`, an adapter function, on the host's latest publication of `session`, synchronously. The
 * session's replies still in transit reach its store first; `op`'s new publication, if any, is applied after them.
 * Returns `op`'s result with each adapter session replaced by the store's session; other values pass through.
 */
export function hatch<R>(
  session: PlayerSession,
  op: (session: PlayerRuntimeSession) => R,
): Hatched<R> {
  const backend = backendOf(session.connection);
  const held = heldOf(backend, session);
  const store = backend.bridge.store(session)!;
  const adopt = (next: PlayerRuntimeSession): PlayerSession => {
    if (next === held.sessionForOperation()) return store.session;
    // A session of the same revision is kept: nothing is published.
    if (next.revision === held.revision) held.keep(next);
    else {
      held.endCatchUp();
      store.apply(held.publish(next));
    }
    return store.session;
  };
  const result = op(held.sessionForOperation());
  if (isAdapterSession(result)) {
    // EVIDENCE: validation: `isAdapterSession` checked the result, which `Hatched` maps to the store's session.
    return adopt(result) as Hatched<R>;
  }
  if (
    typeof result === "object" &&
    result !== null &&
    "session" in result &&
    isAdapterSession(result.session)
  )
    // EVIDENCE: validation: the result's `session` was checked to be an adapter session, which `Hatched` maps.
    return { ...result, session: adopt(result.session) } as Hatched<R>;
  // EVIDENCE: validation: a result with no adapter session is what `Hatched` leaves as it is.
  return result as Hatched<R>;
}

/** What a transitional session factory receives from the host. */
export interface HostFactoryInput {
  /** The plan the host holds under `token`. */
  plan(token: string): InstructionPlan;
  /** The generated build the host holds under `token`, as a package's `prepare` gave it; a token it does not hold throws. */
  build(token: string): HeldBuild;
}

/**
 * **Facade.** Registers in the host the session a factory `make` creates or `{ plan, options }` starts; a session of a
 * plan the host does not hold is refused first. Its own delivery owns them until the bridge took
 * it: a fault undoes them. While an op is awaited it is refused, and a request its factory begins fails as an `engine`
 * error.
 */
export function introduceNow(
  bridge: PlayerBridge,
  make:
    | ((host: HostFactoryInput) => PlayerRuntimeSession)
    | { readonly plan: string; readonly options: StartOptions; readonly recording: boolean },
  /** The session's marks: a restore's, as it was kept or exported; `NO_MARKS` for a Start. */
  marks: HistoryMarks,
  /** A Start's run, which begins before its session; none for a session restored outside the host. */
  run?: RunBegin,
): PlayerSession {
  const backend = backendOf(bridge);
  const { context } = backend;
  // A Start of a run that ended makes nothing.
  if (run !== undefined && !ensureRun(context.exportObservation, run))
    throw new RetiredRunError(run.run);
  const delivery = context.delivery.begin();
  try {
    const opened = introduceIn(backend, make, marks);
    context.delivery.commit(delivery);
    return opened;
  } catch (error) {
    context.delivery.rollback(delivery);
    throw error;
  }
}

/** `introduceNow`'s body, inside its delivery, the open one. */
function introduceIn(
  backend: Backend,
  make: Parameters<typeof introduceNow>[1],
  marks: HistoryMarks,
): PlayerSession {
  const { bridge, context } = backend;
  const plan = (token: string): InstructionPlan => {
    const held = context.plans.get(token);
    if (held === undefined) throw new Error(`No plan '${token}' is held.`);
    return held.plan;
  };
  const build = (token: string): HeldBuild => {
    const held = context.plans.get(token);
    if (held === undefined) throw new Error(`No build '${token}' is held.`);
    return held.build;
  };
  const created =
    typeof make === "function"
      ? make({ plan, build })
      : createGeneratedPlayerSession(build(make.plan).fresh(make.options));
  // The host holds the session's plan: the plan object is checked by identity.
  const token = [...context.plans].find(([, held]) => held.plan === created.plan)?.[0];
  if (token === undefined) throw new Error("The host holds no build of the session's plan.");
  const held = new HeldSession(created, token, context, parseHistoryMarks(marks));
  const id = backend.sessions.add(held);
  return bridge.open(id, introduction(held, context, false));
}

/** **Facade.** The plan the host holds under `token`, for code that still needs the graph. */
export function heldPlan(bridge: PlayerBridge, token: string): InstructionPlan {
  const plan = backendOf(bridge).context.plans.get(token)?.plan;
  if (plan === undefined) throw new Error(`No plan '${token}' is held.`);
  return plan;
}

/** **Facade, for tests.** The diagnostic runs the connection holds for its debug exports (`ExportObservation`), in order. */
export function heldRuns(bridge: PlayerBridge): number[] {
  return [...backendOf(bridge).context.exportObservation.runs.keys()].sort((a, b) => a - b);
}

/**
 * **Facade, for tests.** The diagnostic run the host's session of `session` is bound to now (`HeldSession.run`), read
 * without delivering its replies in transit.
 */
export function heldRun(session: PlayerSession): number | null {
  // EVIDENCE: validation: every session the Playroom's ops and this facade add is a HeldSession.
  return (
    (backendOf(session.connection).sessions.get(session.id) as HeldSession | undefined)?.run ?? null
  );
}
