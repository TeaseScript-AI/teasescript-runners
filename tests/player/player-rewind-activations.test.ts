/*
 * Activations on the rewind tests' shared host, with no rewind mounted: each activation's run, and its completions'
 * lifetime.
 */

import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { effectScope } from "vue";
import {
  playerRuntimeKeptStateJson,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import { coverageGaps, product, type Coordinates } from "../helpers/family-coverage.js";
import { onHost, hostRestoredBuild, loadHostFacade } from "../helpers/player/host-sessions.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { preparedSource } from "../helpers/prepared-plan.js";
import {
  RewindHost,
  usePlayerSession,
  heldRuns,
  memoryStorage,
  createHost,
  settle,
  script,
  start,
  choose,
  reportsInto,
  untilShown,
} from "../helpers/player/rewind-host.js";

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

// `hostRestoredBuild` registers sessions through the facade of the bundle the composable runs in.
/** The token of the plan the host holds for a session its page shows, a host's session `RewindHost` types as the adapter's. */
const tokenOf = (session: PlayerRuntimeSession): string => {
  assert.ok("planToken" in session && typeof session.planToken === "string", "a host's session");
  return session.planToken;
};
before(loadHostFacade);

/**
 * The incident the host committed for each run, by run, as it replies: to `commitIncident`, and in a Playroom error
 * stop's halt acknowledgement; a run's first incident is the one it keeps.
 */
function hostIncidents(context: TestContext, bridge: PlayerBridge): Map<number, string> {
  const incidents = new Map<number, string>();
  type Incident = { readonly run: number; readonly errorName: string } | null;
  const note = (result: unknown) => {
    // A plain halt's acknowledgement carries no incident (`HeldSession.atStop`).
    // EVIDENCE: validation: `commitIncident` replies with an incident or `null`; an error stop's halt, as `incident`.
    const replied = result as Incident | { readonly incident?: Incident };
    const incident = replied !== null && "incident" in replied ? replied.incident : replied;
    if (incident != null && "run" in incident && !incidents.has(incident.run))
      incidents.set(incident.run, incident.errorName);
  };
  const request = bridge.client.request.bind(bridge.client);
  context.mock.method(bridge.client, "request", async (...args: Parameters<typeof request>) => {
    const reply = await request(...args);
    if (args[0] === "commitIncident") note(reply.result);
    return reply;
  });
  const signal = bridge.client.signal.bind(bridge.client);
  context.mock.method(bridge.client, "signal", (...args: Parameters<typeof signal>) => {
    const acknowledged = signal(...args);
    void acknowledged.then(
      (reply) => note(reply.result),
      () => {},
    );
    return acknowledged;
  });
  return incidents;
}

test("a Start that fails before it reaches the host commits its incident in its own run", async (context) => {
  const made = createHost(context, memoryStorage().provider);
  const { host } = made;
  await host.loadScriptStorage();
  const bridge = await host.bridge;
  const committed = hostIncidents(context, bridge);
  const plan = await preparedSource(bridge, script);
  // A fresh Playroom whose first Start's options throw.
  const reported: unknown[] = [];
  reportsInto(context, reported);
  host.prepare({
    plan,
    issuer: await host.bridge,
    options: () => {
      throw new TypeError("The options could not be read.");
    },
  });
  host.activate();
  await settle(context);
  assert.equal(host.hostError.value, "TypeError");
  assert.deepEqual([...committed], [[1, "TypeError"]]);
  // Its run, the connection's first, with no older one; no session.
  assert.deepEqual(heldRuns(bridge), [1]);
  // A later Start whose options throw another error: its own run, so its own incident.
  host.prepare({
    plan,
    issuer: await host.bridge,
    options: () => {
      throw new RangeError("The options are out of range.");
    },
  });
  host.activate();
  await settle(context);
  assert.equal(host.hostError.value, "RangeError");
  endCapture();
  assert.deepEqual(
    reported.map((error) => (error instanceof Error ? error.message : String(error))),
    ["The options could not be read.", "The options are out of range."],
  );
  assert.deepEqual(
    [...committed],
    [
      [1, "TypeError"],
      [2, "RangeError"],
    ],
  );
  made.scope.stop();
  await settle(context);
  assert.deepEqual(heldRuns(bridge), []);
});

/*
 * The diagnostic run's lifetime: each activation's run reaches the host once, on its first host request, or on its
 * incident's commit when it failed before one; either way it ends the run before it. So the host holds the latest
 * activation's run only, across successes and failures, and none once the Playroom is disposed of.
 */
test("the host holds only the latest activation's run, whether activations succeed or fail before the host", async (context) => {
  const made = createHost(context, memoryStorage().provider, { lossy: true });
  const { host } = made;
  const bridge = await host.bridge;
  await host.loadScriptStorage();
  const plan = await preparedSource(bridge, script);
  const failing = () => {
    host.prepare({
      plan,
      issuer: bridge,
      options: () => {
        throw new TypeError("The options could not be read.");
      },
    });
    host.activate();
    return settle(context);
  };
  const held: number[][] = [];
  const reported: unknown[] = [];
  reportsInto(context, reported);
  await start(context, host);
  held.push(heldRuns(bridge));
  await failing();
  held.push(heldRuns(bridge));
  await failing();
  held.push(heldRuns(bridge));
  await start(context, host);
  held.push(heldRuns(bridge));
  await failing();
  held.push(heldRuns(bridge));
  made.scope.stop();
  await settle(context);
  held.push(heldRuns(bridge));
  assert.deepEqual(held, [[1], [2], [3], [4], [5], []]);
  endCapture();
  assert.deepEqual(
    reported.map((error) => (error instanceof Error ? error.message : String(error))),
    Array(3).fill("The options could not be read."),
  );
});

/*
 * Every host message that names an activation's run carries its begin, and the host begins the run the first time it
 * sees it (`ensureRun` in `player/engine-bridge/recording/export-observation.ts`), whatever the message: a Start's,
 * Continue's handoff, a halt's or an incident's stop arguments. Generated over the activation × where it fails × how
 * its Playroom error reaches the host; each case then Starts anew and disposes of the Playroom. The host holds the latest
 * activation's run only, and none after the disposal.
 */
const RUN_AXES = {
  activation: ["heldStart", "continue"],
  failure: ["none", "beforeHost", "afterHost"],
  path: ["none", "commitIncident", "halt"],
} as const;
type RunCase = { readonly [A in keyof typeof RUN_AXES]: (typeof RUN_AXES)[A][number] };

/** A case's coordinates as the case they name. */
function asRunCase(coordinates: Coordinates): RunCase {
  // EVIDENCE: invariant: `product` gives the declared axes' values.
  return coordinates as RunCase;
}

/** Why a combination is no case, or `null` for a feasible one. */
function runInfeasible({ activation, failure, path }: RunCase): string | null {
  if ((failure === "none") !== (path === "none"))
    return "an error reaches the host exactly when one happens";
  if (activation === "continue" && path === "commitIncident")
    return "a Continue has its restored session, which its error stops";
  if (activation !== "continue" && failure === "beforeHost" && path === "halt")
    return "a Start that failed before the host has no session to halt";
  return null;
}

test("each activation's run reaches the host once, however the activation ends, and ends the run before it", async (context) => {
  const cases = product({ ...RUN_AXES }).filter(
    (coordinates) => runInfeasible(asRunCase(coordinates)) === null,
  );
  const observed: Coordinates[] = [];
  for (const coordinates of cases) {
    const c = asRunCase(coordinates);
    await context.test(`${c.activation} ${c.failure} ${c.path}`, async (subtest) => {
      const made = createHost(subtest, memoryStorage().provider, { lossy: true });
      const { host } = made;
      const bridge = await host.bridge;
      const incidents = hostIncidents(subtest, bridge);
      const reported: unknown[] = [];
      reportsInto(subtest, reported);
      await start(subtest, host);
      const held = [heldRuns(bridge)];
      const failed = new TypeError("The activation failed.");
      if (c.activation === "continue") {
        const first = host.session.value!;
        host.prepareRestore(
          hostRestoredBuild(
            bridge,
            tokenOf(first),
            onHost(playerRuntimeKeptStateJson)(first),
            first.events,
          ),
        );
        if (c.failure === "beforeHost") {
          // Its handoff fails before it is posted: the host never sees the run but through the halt.
          const request = bridge.client.request.bind(bridge.client);
          let pending = true;
          subtest.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
            if (args[0] !== "beginRecording" || !pending) return request(...args);
            pending = false;
            return Promise.reject(failed);
          });
        }
        host.activate();
      } else {
        const plan = await preparedSource(bridge, script);
        host.prepare({
          // A plan the host does not hold fails the Start in the host, after its run began there.
          plan: c.failure === "afterHost" && c.path === "commitIncident" ? "p0" : plan,
          issuer: await host.bridge,
          options: () => {
            if (c.failure === "beforeHost") throw failed;
            return host.scriptStorageOptions();
          },
        });
      }
      if (c.activation !== "continue") host.activate();
      await settle(subtest);
      // A Playroom error after the activation reached the host and made its session.
      if (c.failure === "afterHost" && c.path === "halt") {
        host.reportHostError(failed);
        await settle(subtest);
      }
      if (c.failure !== "none")
        assert.notEqual(host.hostError.value, null, "the activation failed");
      held.push(heldRuns(bridge));
      await start(subtest, host);
      held.push(heldRuns(bridge));
      made.scope.stop();
      await settle(subtest);
      held.push(heldRuns(bridge));
      assert.deepEqual(held, [[1], [2], [3], []]);
      // A held Start of a plan the host does not hold fails there, with the host's `Error`.
      const own =
        c.failure === "none"
          ? null
          : c.activation === "heldStart" && c.path === "commitIncident" && c.failure === "afterHost"
            ? "Error"
            : "TypeError";
      // The host committed the failed run's own error as its incident, and none for the successful run after it.
      assert.deepEqual([...incidents], own === null ? [] : [[2, own]]);
      // The activation's own error, the host's `Error` for a plan it does not hold, and no other.
      endCapture();
      assert.deepEqual(
        reported.map((error) => (error instanceof Error ? error.name : String(error))),
        own === null ? [] : [own],
      );
    });
    observed.push(coordinates);
  }
  assert.deepEqual(
    coverageGaps(
      product({ ...RUN_AXES }).filter(
        (coordinates) => runInfeasible(asRunCase(coordinates)) === null,
      ),
      observed,
      { tuples: true },
    ),
    [],
  );
});

/*
 * long-comment -- The generated domain, its expectations and what it excludes with where each is decided.
 * Activation ownership: an activation's completions act only while the activation lives, but for their cleanup
 * (`useActivationRun`), and the host refuses a diagnostic begin, stop request or stop commit of a run that ended
 * (`ExportObservation.retiredThrough`). Generated over where a completion is in transit when its Playroom error is
 * reported × how the activation retires × its successor × when the held replies arrive. The host's actual replies are
 * held in transit, in order, as an ordered channel holds them; requests still reach the host. The coordinates determine
 * the host's runs, diagnostic posts after retirement, and the live Playroom's shown session, run and error after held
 * replies settle. Excluded, with where it is decided: a lost connection, which serves no request, so no completion of
 * it reaches a host (`player-bridge-loss.test.ts`); the full composable over a Worker, whose boundaries
 * `tests/bridge/player-worker-boundaries.test.ts` checks.
 */
const LIFETIME_AXES = {
  boundary: ["startReply", "continueReply", "haltAck"],
  retirement: ["none", "replacement", "disposal"],
  successor: ["absent", "samePlayer", "newPlayer"],
  order: ["beforeRetirement", "afterRetirement", "afterSuccessor"],
} as const;
type LifetimeCase = {
  readonly [A in keyof typeof LIFETIME_AXES]: (typeof LIFETIME_AXES)[A][number];
};

/** A case's coordinates as the case they name. */
function asLifetimeCase(coordinates: Coordinates): LifetimeCase {
  // EVIDENCE: invariant: `product` gives the declared axes' values.
  return coordinates as LifetimeCase;
}

/** Why a combination is no case, or `null` for a feasible one. */
function lifetimeInfeasible(c: LifetimeCase): string | null {
  if (c.retirement === "none" && (c.successor !== "absent" || c.order !== "beforeRetirement"))
    return "nothing retires the activation: its replies arrive, and no successor begins";
  if ((c.successor === "samePlayer") !== (c.retirement === "replacement"))
    return "a successor in the same Playroom is the replacement that retires the activation";
  if (c.successor === "newPlayer" && c.retirement !== "disposal")
    return "a new Playroom claims the connection only once the first gave it up";
  if (c.successor === "absent" && c.order === "afterSuccessor") return "no successor begins";
  if (c.retirement === "replacement" && c.order === "afterRetirement")
    return "the successor's begin is the retirement: nothing comes between them";
  if (
    c.retirement === "replacement" &&
    c.order === "afterSuccessor" &&
    (c.boundary === "startReply" || c.boundary === "continueReply")
  )
    return "a later activation begins only once the one in flight settled (`begunInFlight`)";
  return null;
}

/** The host's replies held in transit, in order: the in-process transport delivers each in a microtask of its own. */
function holdTransport(context: TestContext) {
  const deliveries: (() => void)[] = [];
  const real = globalThis.queueMicrotask;
  const scheduling = context.mock.method(
    globalThis,
    "queueMicrotask",
    (callback: () => void) => void deliveries.push(callback),
  );
  return {
    release() {
      scheduling.mock.restore();
      for (const deliver of deliveries.splice(0)) real(deliver);
    },
  };
}

/** What the page posts over `bridge`, in order, with the retirement count it was posted after. */
function postsOf(context: TestContext, bridge: PlayerBridge) {
  const posts: {
    readonly op: string;
    readonly args: unknown;
    readonly phase: number;
    /** A request's reply, as the page receives it; none for a post or a signal. */
    readonly reply?: Promise<unknown>;
  }[] = [];
  const state = { phase: 0 };
  const request = bridge.client.request.bind(bridge.client);
  context.mock.method(bridge.client, "request", (...args: Parameters<typeof request>) => {
    const reply = request(...args);
    posts.push({ op: args[0], args: args[1], phase: state.phase, reply });
    return reply;
  });
  const post = bridge.client.post.bind(bridge.client);
  context.mock.method(bridge.client, "post", (...args: Parameters<typeof post>) => {
    posts.push({ op: args[0], args: args[1], phase: state.phase });
    return post(...args);
  });
  const signal = bridge.client.signal.bind(bridge.client);
  context.mock.method(bridge.client, "signal", (...args: Parameters<typeof signal>) => {
    posts.push({ op: args[0], args: args[1], phase: state.phase });
    return signal(...args);
  });
  return {
    posts,
    /** Marks the retirement: what is posted from now on is after it. */
    retired: () => void (state.phase = 1),
    /** The page's diagnostic work after the retirement: error halts, incidents, failure captures; plain halts apart. */
    afterRetirement() {
      const after = posts.filter((post) => post.phase === 1);
      return {
        diagnosticHalts: after.filter((post) => post.op === "halt" && post.args !== null).length,
        incidents: after.filter((post) => post.op === "commitIncident").length,
        captures: after.filter((post) => post.op === "captureRecording").length,
        plainHalts: after.filter((post) => post.op === "halt" && post.args === null).length,
      };
    },
  };
}

/** The diagnostic run a Playroom session belongs to, as its publication carries it. */
function runOfShown(host: RewindHost): number | null {
  // EVIDENCE: fixture: a host session's publication carries its diagnostic identity (`Publication.diagnostic`).
  const shown = host.session.value as {
    readonly diagnostic?: { readonly run: number | null };
  } | null;
  return shown?.diagnostic?.run ?? null;
}

/** The host's ID of the session the Playroom shows, or `null` before one shows. */
function shownId(host: RewindHost): string | null {
  // EVIDENCE: fixture: a host session's publication carries its host ID (`PlayerSession.id`).
  const shown = host.session.value as { readonly id?: string } | null;
  return shown?.id ?? null;
}

/** Starts `host` on `plan`, prepared before any hold: under a held transport (`held`) its show waits for the release. */
async function startOn(context: TestContext, host: RewindHost, plan: string, held: boolean) {
  await host.loadScriptStorage();
  host.prepare({
    plan,
    issuer: await host.bridge,
    options: () => ({ ...host.scriptStorageOptions() }),
  });
  host.activate();
  if (held) await settle(context);
  else await untilShown(context, host);
}

/** A further Playroom on `bridge`, as a page that claims the connection after another gave it up. */
async function playerOn(context: TestContext, bridge: PlayerBridge) {
  const scope = effectScope();
  const host = scope.run(() =>
    usePlayerSession({ bridge: Promise.resolve(bridge), scriptStorage: memoryStorage().provider }),
  )!;
  const stop = () => scope.stop();
  context.after(stop);
  await host.bridge;
  return { host, stop };
}

/** What a lifetime case observes. */
interface LifetimeObserved {
  readonly carrier: { readonly run: number; readonly retires: number | null } | null;
  readonly runsWhileLive: readonly number[];
  readonly afterRetirement: ReturnType<ReturnType<typeof postsOf>["afterRetirement"]> | null;
  readonly successorUntouched: boolean | null;
  readonly pageError: string | null;
  readonly shownRun: number | null;
  readonly finalRuns: readonly number[];
}

/** What each lifetime case must give, from its coordinates alone. */
function lifetimeExpected(c: LifetimeCase): LifetimeObserved {
  // The first Start is run 1; Continue's activation is run 2 after it.
  const own = c.boundary === "continueReply" ? 2 : 1;
  const successor = c.successor !== "absent";
  const retired = c.retirement !== "none";
  return {
    carrier: { run: own, retires: own === 1 ? null : own - 1 },
    runsWhileLive: retired ? (successor ? [own + 1] : []) : [own],
    afterRetirement: retired
      ? {
          diagnosticHalts: 0,
          incidents: 0,
          captures: 0,
          // A Start's late session of a retired activation is only stopped.
          plainHalts:
            c.boundary === "startReply" &&
            c.retirement === "disposal" &&
            c.order !== "beforeRetirement"
              ? 1
              : 0,
        }
      : null,
    successorUntouched: c.order === "afterSuccessor" ? true : null,
    pageError: retired ? null : "TypeError",
    // The live Playroom shows its own run's session: the successor's, or the activation's own when nothing retired it.
    shownRun: retired ? (successor ? own + 1 : null) : own,
    finalRuns: [],
  };
}

test("an activation's completions act only while it lives, whichever reply is in transit when it retires", async (context) => {
  const cases = product({ ...LIFETIME_AXES }).filter(
    (coordinates) => lifetimeInfeasible(asLifetimeCase(coordinates)) === null,
  );
  const observed: Coordinates[] = [];
  for (const coordinates of cases) {
    const c = asLifetimeCase(coordinates);
    await context.test(Object.values(c).join(" "), async (subtest) => {
      const made = createHost(subtest, memoryStorage().provider, { lossy: true });
      const first = { host: made.host, stop: () => made.scope.stop() };
      const bridge = await first.host.bridge;
      await first.host.loadScriptStorage();
      // The successor's plan, prepared before any hold: a prepare behind held replies would wait for them.
      const successorPlan = await preparedSource(bridge, script);
      const traffic = postsOf(subtest, bridge);
      const failed = new TypeError("The activation failed.");
      let transport: ReturnType<typeof holdTransport>;
      // Where the activation under test begins in the traffic: a Continue's comes after its Start's own `start` post.
      let carrierFrom = 0;
      if (c.boundary === "startReply") {
        const plan = await preparedSource(bridge, script);
        transport = holdTransport(subtest);
        first.host.prepare({
          plan,
          issuer: await first.host.bridge,
          options: () => first.host.scriptStorageOptions(),
        });
        first.host.activate();
        await settle(subtest);
        assert.equal(first.host.session.value, null, "the Start's reply waits in transit");
      } else if (c.boundary === "continueReply") {
        await start(subtest, first.host);
        const shown = first.host.session.value!;
        first.host.prepareRestore(
          hostRestoredBuild(
            bridge,
            tokenOf(shown),
            onHost(playerRuntimeKeptStateJson)(shown),
            shown.events,
          ),
        );
        transport = holdTransport(subtest);
        carrierFrom = traffic.posts.length;
        first.host.activate();
        await settle(subtest);
      } else {
        await start(subtest, first.host);
        await choose(subtest, first.host, "One");
        transport = holdTransport(subtest);
      }
      const reported: unknown[] = [];
      reportsInto(subtest, reported);
      first.host.reportHostError(failed);
      await settle(subtest);
      const carrierPost = traffic.posts
        .slice(carrierFrom)
        .find(
          (post) =>
            (post.op === "halt" && post.args !== null) ||
            post.op === "commitIncident" ||
            post.op === "start" ||
            post.op === "beginRecording",
        );
      const startRun = (args: unknown) => {
        // EVIDENCE: fixture: a Start's arguments carry its run's begin.
        const { run } = args as {
          readonly run: { readonly run: number; readonly retires: number | null };
        };
        return run;
      };
      const carrierArgs =
        carrierPost === undefined
          ? null
          : carrierPost.op === "start"
            ? startRun(carrierPost.args)
            : carrierPost.args;
      // EVIDENCE: fixture: the carriers this file's activations post hold a run's begin.
      const begin = carrierArgs as { readonly run: number; readonly retires: number | null } | null;
      let live = c.retirement === "none" ? first : null;
      const later: { player: Awaited<ReturnType<typeof playerOn>> | null } = { player: null };
      let untouched: boolean | null = null;
      const retire = async () => {
        traffic.retired();
        if (c.retirement === "disposal") first.stop();
        else {
          await startOn(subtest, first.host, successorPlan, c.order === "afterSuccessor");
          live = first;
        }
        await settle(subtest);
      };
      const begin2 = async () => {
        if (c.successor === "newPlayer") {
          later.player = await playerOn(subtest, bridge);
          await startOn(subtest, later.player.host, successorPlan, c.order === "afterSuccessor");
          live = later.player;
        }
      };
      if (c.order === "beforeRetirement") {
        transport.release();
        await settle(subtest);
      }
      if (c.retirement !== "none") await retire();
      if (c.order !== "afterSuccessor") {
        transport.release();
        await settle(subtest);
      }
      await begin2();
      if (c.order === "afterSuccessor") {
        // The successor's own replies, its Start's too, wait behind the stale ones and then show: stale work that acted
        // would show another session, another run or the page's error in place of the successor's own.
        const successorStart = traffic.posts.findLast((post) => post.op === "start")!;
        const successorRun = startRun(successorStart.args).run;
        transport.release();
        for (let round = 0; round < 20 && runOfShown(live!.host) !== successorRun; round += 1)
          await settle(subtest);
        // EVIDENCE: fixture: a `start` reply names the session it began.
        const { session: successorSession } = (await successorStart.reply) as {
          readonly session: string;
        };
        untouched = isDeepStrictEqual(
          {
            session: shownId(live!.host),
            run: runOfShown(live!.host),
            error: live!.host.hostError.value,
          },
          { session: successorSession, run: successorRun, error: null },
        );
      }
      const runsWhileLive = heldRuns(bridge);
      let shownRun: number | null = null;
      if (live !== null) {
        const player: { host: RewindHost } = live;
        if (c.retirement !== "none") await choose(subtest, player.host, "One");
        shownRun = runOfShown(player.host);
      }
      const pageError = live === null ? null : live.host.hostError.value;
      first.stop();
      later.player?.stop();
      await settle(subtest);
      assert.deepEqual(
        {
          carrier: begin === null ? null : { run: begin.run, retires: begin.retires },
          runsWhileLive,
          afterRetirement: c.retirement === "none" ? null : traffic.afterRetirement(),
          successorUntouched: untouched,
          pageError,
          shownRun,
          finalRuns: heldRuns(bridge),
        },
        lifetimeExpected(c),
      );
      endCapture();
      assert.deepEqual(reported, [failed], "only the activation's own error is reported");
    });
    observed.push(coordinates);
  }
  assert.deepEqual(
    coverageGaps(
      product({ ...LIFETIME_AXES }).filter(
        (coordinates) => lifetimeInfeasible(asLifetimeCase(coordinates)) === null,
      ),
      observed,
      { tuples: true },
    ),
    [],
  );
});
