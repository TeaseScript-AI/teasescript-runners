import assert from "node:assert/strict";
import test from "node:test";

import {
  BridgeRequestError,
  openBridge,
  type BridgeResult,
  type ClientPort,
} from "../../player/engine-bridge/client.js";
import { DeliveryRefusedError } from "../../player/engine-bridge/delivery.js";
import {
  createInProcessBackend,
  hatch,
  heldPlan,
  introducedBuild,
} from "../helpers/bridge/in-process.js";
import {
  closeConnection,
  playerBridgeOps,
  playerOpsContext,
  type PlayerOpsContext,
} from "../../player/engine-bridge/player-ops.js";
import { decodeMessage } from "../../player/engine-bridge/transport.js";
import {
  type BridgeOp,
  type BridgeOps,
  type HostPort,
  type HostSessions,
  type OpOutcome,
  startBridgeHost,
} from "../../player/engine-bridge/worker-host.js";
import { createPlayerRuntimeRestorePoint } from "../../player/runtime/runtime-adapter.js";
import { HeldSession } from "../../player/engine-bridge/ops/session.js";
import type { SessionTrace } from "../../player/engine-bridge/trace-ownership.js";
import { sessionTransferText } from "../../player/persistence/session-transfer.js";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { coverageGaps, product, type Coordinates } from "../helpers/family-coverage.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import { withinHostTime } from "../helpers/player/worker-topology.js";
import {
  buildId,
  buildLoader,
  generatedBuildOf,
  generatedSessionOf,
  preparedBuild,
} from "../helpers/player/generated-builds.js";

/*
 * Who owns what the host allocates, and when a delivery is live: `delivery.ts` (#2006). This file: the host and
 * facade lifecycle, over allocation class × what happens to a delivery or its owner, on the real host, client and
 * in-process backend; the owner's decisions and the construction checks are `player-bridge-delivery-owner` and
 * `player-bridge-delivery-census`.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };
const SCRIPT = ["let n = randomInteger(1..=6)", 'say "rolled ${n}"', "exit"].join("\n");
/** `SCRIPT` as the development server builds a package, which each host here is given. */
const SCRIPT_BUILD = generatedBuildOf(SCRIPT);
const SCRIPT_ID = buildId(SCRIPT_BUILD);
const TRANSFER_TEXT = await sessionTransferText(
  {
    scope: "development-package:delivery",
    release: null,
    name: "Delivery",
    session: createPlayerRuntimeRestorePoint(await generatedSessionOf(SCRIPT_BUILD)),
    entries: [],
    media: [],
  },
  false,
);

// ---------------------------------------------------------------------------------------------------------------------
// The family: what the host retains, over allocation class × what happens to its delivery or owner.

/**
 * What happens to the delivery of the case's request, injected into its op or its port: `holdOpen` keeps its real op's
 * outcome back, with its allocation made and its delivery open, until released.
 */
type Injection =
  "holdOpen" | "throwBeforeOutcome" | "throwInAnswer" | "failedEncoding" | "failedPost";

/** A connection assembled from production parts: the client, the host and the Playroom's ops, over a test port. */
interface Connection {
  readonly context: PlayerOpsContext;
  readonly sessions: HostSessions;
  request(op: string, args: unknown, session?: string): Promise<BridgeResult>;
  /** Makes `injection` happen to the next request of `op`, and to it alone. */
  arm(op: string, injection: Injection): void;
  /** Lets an op `holdOpen` kept back go on to its reply. */
  releaseHeld(): void;
  /** Fails the client's port, as a lost Worker does: the client loses the connection. */
  lose(): void;
  /** How often the client reported its loss to a listener. */
  losses(): number;
  /** Replies posted and not yet delivered to the client. */
  readonly transit: unknown[];
  deliver(): void;
  /** How many success replies were posted for requests of `op`. */
  successPosts(op: string): number;
}

/** A value nested past what crosses as it is, holding a function: its encoding clones it and fails. */
type Unencodable = { readonly run: () => number } | { readonly value: Unencodable };
function unencodable(): Unencodable {
  let value: Unencodable = { run: () => 0 };
  for (let level = 0; level < 300; level += 1) value = { value };
  return value;
}

function assembled(
  packageBuild: PlayerOpsContext["packageBuild"] = buildLoader(SCRIPT_BUILD),
): Connection {
  const context = playerOpsContext({ packageBuild });
  const opOf = new Map<number, string>();
  const successes = new Map<string, number>();
  const transit: unknown[] = [];
  let armed: { readonly op: string; readonly injection: Injection } | null = null;
  let releaseHeld = () => {};
  const held = new Promise<void>((resolve) => (releaseHeld = resolve));
  let fail: (reason: unknown) => void = () => {};
  /** The armed injection for a request of `op`, used up. */
  const take = (op: string, kinds: readonly Injection[]): Injection | null => {
    if (armed === null || armed.op !== op || !kinds.includes(armed.injection)) return null;
    const { injection } = armed;
    armed = null;
    return injection;
  };
  let toHost: ((data: unknown) => void) | null = null;
  let toClient: ((data: unknown) => void) | null = null;
  const hostPort: HostPort = {
    post: (message) => {
      const data = decodeMessage(structuredClone(message));
      // EVIDENCE: fixture: this port carries only the messages the host posts, each with these fields where it has them.
      const reply = data as { kind?: string; id?: number; ok?: boolean };
      if (reply.kind === "reply" && reply.ok === true) {
        const op = opOf.get(reply.id!)!;
        if (take(op, ["failedPost"]) !== null) throw new Error("injected: the success post fails");
        successes.set(op, (successes.get(op) ?? 0) + 1);
      }
      transit.push(data);
    },
    listen: (listener) => void (toHost = listener),
  };
  const clientPort: ClientPort = {
    post: (message) => {
      // EVIDENCE: fixture: this port carries only the client's requests, each with its ID and op.
      const request = decodeMessage(structuredClone(message)) as { id: number; op: string };
      opOf.set(request.id, request.op);
      toHost?.(request);
    },
    listen: (listener) => void (toClient = listener),
    onFailure: (listener) => void (fail = listener),
    // As the in-process backend's: the client ends its port first, which closes the connection directly.
    terminate: () => closeConnection(context, sessions),
  };
  // The host's table, each op of its own arguments (`BridgeOps`), as the host holds it: wrapped and indexed by name.
  const ops: BridgeOps = playerBridgeOps(context);
  // Each op runs as it is, but for an armed injection into the outcome of its next request.
  const wrapped: BridgeOps = Object.fromEntries(
    Object.entries(ops).map(([name, op]) => [
      name,
      {
        ...op,
        run: (...args: Parameters<BridgeOp["run"]>) => {
          const injection = take(name, [
            "holdOpen",
            "throwBeforeOutcome",
            "throwInAnswer",
            "failedEncoding",
          ]);
          if (injection === null) return op.run(...args);
          if (injection === "holdOpen")
            return Promise.resolve(op.run(...args)).then(async (outcome) => {
              await held;
              return outcome;
            });
          return Promise.resolve(op.run(...args)).then((outcome): OpOutcome => {
            if (injection === "throwBeforeOutcome")
              throw new Error("injected: after the allocation");
            if (injection === "throwInAnswer")
              return {
                ...outcome,
                get view(): never {
                  throw new Error("injected: building the answer");
                },
              };
            return { ...outcome, result: { result: outcome.result, unencodable: unencodable() } };
          });
        },
      } satisfies BridgeOp,
    ]),
  );
  const { client } = openBridge(clientPort, BUILD);
  const sessions = startBridgeHost(hostPort, wrapped, BUILD, context.delivery);
  let losses = 0;
  client.onLoss(() => (losses += 1));
  const connection: Connection = {
    context,
    sessions,
    // Any op the test names, as its transport carries it.
    request: (op, args, session) =>
      untypedClient(client).request(op, args, session === undefined ? {} : { session }),
    arm: (op, injection) => void (armed = { op, injection }),
    releaseHeld: () => releaseHeld(),
    lose: () => fail(new Error("injected: the Worker failed")),
    losses: () => losses,
    transit,
    deliver: () => {
      for (const data of transit.splice(0)) toClient?.(data);
    },
    successPosts: (op) => successes.get(op) ?? 0,
  };
  connection.deliver();
  return connection;
}

/*
 * The waits below turn the event loop until what they wait for holds. An op may first load a module (the compiler, the
 * debug draw code), real I/O that a loaded runner stretches, so each gives up after the host's time, not a turn count.
 */

/** Delivers replies until `pending` settles. */
async function settled<T>(
  connection: Connection,
  pending: Promise<T>,
): Promise<PromiseSettledResult<T>> {
  let result: PromiseSettledResult<T> | null = null;
  void pending.then(
    (value) => (result = { status: "fulfilled", value }),
    (reason: unknown) => (result = { status: "rejected", reason }),
  );
  for (const within = withinHostTime(); result === null;) {
    assert.ok(within(), "the request settles");
    connection.deliver();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return result;
}

/** Waits, without delivering, until a reply is in transit. */
async function inTransit(connection: Connection): Promise<void> {
  for (const within = withinHostTime(); connection.transit.length === 0;) {
    assert.ok(within(), "a reply is posted");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** What the host retains, by registry and identity. Sessions are found by their IDs, which the host gives in order. */
function retained({ context, sessions }: Connection): string[] {
  return [
    ...[...context.plans.keys()].map((token) => `plan ${token}`),
    ...[...context.transfers.keys()].map((ticket) => `transfer ${ticket}`),
    ...Array.from({ length: 20 }, (_, index) => `s${index + 1}`)
      .filter((id) => sessions.get(id) !== undefined)
      .map((id) => `session ${id}`),
  ].sort();
}

/** The allocation classes, each through the real op that makes it, and whether that op awaits before it allocates. */
const CLASSES = {
  plan: { op: "prepare", async: true },
  session: { op: "start", async: false },
  transfer: { op: "readTransfer", async: true },
} as const;
type AllocationClass = keyof typeof CLASSES;
/** The classes whose op awaits before it allocates. */
const AWAITING = new Set(
  Object.entries(CLASSES)
    .filter(([, each]) => each.async)
    .map(([name]) => name),
);

/**
 * What happens to the delivery or its owner: its whole life (`lifecycle`: open, posted, received, retired), a reusable
 * teardown after receipt, an injection (`Injection`), or the connection closed while the op runs, with its reply in
 * transit, or after receipt.
 */
const FAMILY_AXES = {
  allocation: ["plan", "session", "transfer"] satisfies readonly AllocationClass[],
  event: [
    "lifecycle",
    "teardown",
    "throwBeforeOutcome",
    "throwInAnswer",
    "failedEncoding",
    "failedPost",
    "closeWhileRunning",
    "closeInTransit",
    "closeAfterReceipt",
  ],
} as const;
type FamilyEvent = (typeof FAMILY_AXES.event)[number];
type FamilyCase = { readonly allocation: AllocationClass; readonly event: FamilyEvent };

/**
 * Why a combination is no case: an op with no await (production `start`) allocates and replies in one step, so nothing
 * happens while it runs. (Encoding cannot fail after the reply was posted, and a failed post is not that reply
 * delivered: each is its own event, before the post. An ID-based release needs the ID received, so it is the
 * lifecycle's last point.)
 */
const familyInfeasible = ({ allocation, event }: Coordinates) =>
  event === "closeWhileRunning" && !AWAITING.has(allocation!);

function familyCases(): FamilyCase[] {
  const feasible = product(FAMILY_AXES).filter((each) => !familyInfeasible(each));
  // EVIDENCE: fixture: `product` gives each axis one value of its declared domain.
  return feasible as FamilyCase[];
}

/** What every allocation class owes, declared on its own: the events of an op that allocates at once, or after an await. */
const AT_ONCE: readonly FamilyEvent[] = [
  "lifecycle",
  "teardown",
  "throwBeforeOutcome",
  "throwInAnswer",
  "failedEncoding",
  "failedPost",
  "closeInTransit",
  "closeAfterReceipt",
];
const AFTER_AWAIT: readonly FamilyEvent[] = [...AT_ONCE, "closeWhileRunning"];
const OBLIGATIONS: Readonly<Record<AllocationClass, readonly FamilyEvent[]>> = {
  plan: AFTER_AWAIT,
  session: AT_ONCE,
  transfer: AFTER_AWAIT,
};

/** What each class's op adds to the controls, exactly. */
const ADDED: Readonly<Record<AllocationClass, readonly string[]>> = {
  plan: ["plan p4"],
  session: ["session s2"],
  transfer: ["transfer transfer-2"],
};

/**
 * How the owner of what each class's op added lets go of it once received: an op of its own, with its arguments and
 * session; `null` where the connection owns it until it closes (plans).
 */
const RETIRE: Readonly<
  Record<
    AllocationClass,
    { readonly op: string; readonly args: unknown; readonly session?: string } | null
  >
> = {
  plan: null,
  session: { op: "release", args: null, session: "s2" },
  transfer: { op: "releaseTransfer", args: { ticket: "transfer-2" } },
};

/**
 * The controls, which exist before the case's request and which no failure of it may undo: a plan `p1`, a session
 * `s1` on it, a transfer, a second plan `p2` and a third, `p3`, each `SCRIPT`'s build.
 */
async function withControls(connection: Connection): Promise<void> {
  const send = async (op: string, args: unknown) =>
    assert.equal((await settled(connection, connection.request(op, args))).status, "fulfilled");
  await send("prepare", PLAN_REQUEST);
  await send("start", { plan: "p1", options: START, recording: false });
  await send("readTransfer", { text: TRANSFER_TEXT });
  await send("prepare", PLAN_REQUEST);
  await send("prepare", PLAN_REQUEST);
}

/** The arguments of `allocation`'s op on a connection with the controls. */
function argumentsOf(allocation: AllocationClass) {
  switch (allocation) {
    case "plan":
      return PLAN_REQUEST;
    case "session":
      return { plan: "p1", options: START, recording: false };
    case "transfer":
      return { text: TRANSFER_TEXT };
  }
}

const PLAN_REQUEST = { source: { kind: "package", id: SCRIPT_ID, plan: SCRIPT_ID } };

/** Waits, delivering nothing, until `ready` holds. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (const within = withinHostTime(); !ready();) {
    assert.ok(within(), what);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

for (const each of familyCases())
  test(`a host allocation: ${each.allocation}, ${each.event}`, async () => {
    const { op } = CLASSES[each.allocation];
    const connection = assembled();
    await withControls(connection);
    const args = argumentsOf(each.allocation);
    const controls = retained(connection);
    const withAdded = [...controls, ...ADDED[each.allocation]].sort();
    const postsBefore = connection.successPosts(op);
    if (each.event === "lifecycle") connection.arm(op, "holdOpen");
    if (
      each.event === "throwBeforeOutcome" ||
      each.event === "throwInAnswer" ||
      each.event === "failedEncoding" ||
      each.event === "failedPost"
    )
      connection.arm(op, each.event);
    const pending = connection.request(op, args);
    if (each.event === "closeWhileRunning")
      closeConnection(connection.context, connection.sessions);
    if (each.event === "closeInTransit") {
      await inTransit(connection);
      closeConnection(connection.context, connection.sessions);
    }
    if (each.event === "lifecycle") {
      // Open: the allocation made, its delivery not posted. The delivery owns it.
      await until(() => retained(connection).length === withAdded.length, "the op allocated");
      assert.deepEqual(
        retained(connection),
        withAdded,
        "open: the controls and exactly what it added",
      );
      assert.equal(connection.transit.length, 0, "open: nothing posted");
      // Posted: its reply in transit, not yet received; the connection owns it.
      connection.releaseHeld();
      await inTransit(connection);
      assert.deepEqual(retained(connection), withAdded, "posted");
    }
    const result = await settled(connection, pending);
    switch (each.event) {
      case "lifecycle": {
        assert.equal(result.status, "fulfilled");
        assert.deepEqual(retained(connection), withAdded, "received");
        const retire = RETIRE[each.allocation];
        if (retire !== null) {
          const released = await settled(
            connection,
            connection.request(retire.op, retire.args, retire.session),
          );
          assert.equal(released.status, "fulfilled");
          assert.deepEqual(retained(connection), controls, "retired: that allocation alone gone");
        }
        break;
      }
      case "teardown":
        assert.equal(result.status, "fulfilled");
        await settled(connection, connection.request("teardown", null));
        assert.deepEqual(retained(connection), [], "the teardown let go of everything");
        // The connection stays open: a later op allocates as before.
        await settled(connection, connection.request("prepare", PLAN_REQUEST));
        // Tokens go on from wherever the connection's count stood.
        assert.deepEqual(
          retained(connection).map((one) => one.replace(/\d+$/u, "N")),
          ["plan pN"],
        );
        break;
      case "throwBeforeOutcome":
      case "throwInAnswer":
      case "failedEncoding":
      case "failedPost":
        assert.equal(result.status, "rejected", "the request fails");
        assert.deepEqual(
          retained(connection),
          controls,
          "that allocation undone, the controls kept",
        );
        assert.equal(connection.successPosts(op), postsBefore, "no success reply reached the port");
        break;
      case "closeWhileRunning":
      case "closeInTransit":
      case "closeAfterReceipt":
        if (each.event === "closeAfterReceipt") {
          assert.equal(result.status, "fulfilled");
          closeConnection(connection.context, connection.sessions);
        }
        assert.deepEqual(retained(connection), [], "the closed connection holds nothing");
        // Work completing late found it closed; nothing is admitted any more.
        assert.equal(
          (await settled(connection, connection.request("prepare", PLAN_REQUEST))).status,
          "rejected",
        );
        assert.deepEqual(retained(connection), []);
        break;
    }
  });

test("the host allocation cases are every obligation declared for each class, and no other", () => {
  const owed = Object.entries(OBLIGATIONS).flatMap(([allocation, events]) =>
    events.map((event) => ({ allocation, event })),
  );
  assert.deepEqual(coverageGaps(owed, familyCases(), { tuples: true }), []);
});

// A Start while Debug traces takes the trace's epoch once its first run anchors it; its delivery owns that, so a Start
// whose reply is not posted leaves the epoch with the session that had it (#3027 step 7, design round 1).
for (const injection of ["throwBeforeOutcome", "failedPost"] as const)
  test(`a Start under the trace whose delivery fails (${injection}) leaves the epoch with its owner`, async () => {
    const plan = compileProject([{ path: "main.tease", source: SCRIPT }]).plan!;
    const { table, module } = generateJavaScript(plan, { form: "debug" });
    const debug = { plan: SCRIPT_BUILD.plan, table: JSON.stringify(table), module };
    assert.equal(debug.plan, serializeValidatedRuntimeJson(plan));
    const connection = assembled(async (_id, form) => (form === "debug" ? debug : SCRIPT_BUILD));
    const send = async (op: string, args: unknown) =>
      (await settled(connection, connection.request(op, args))).status;
    assert.equal(await send("prepare", PLAN_REQUEST), "fulfilled");
    assert.equal(await send("debugTracing", { on: true, intent: 1 }), "fulfilled");
    const owner = () =>
      ["s1", "s2"].filter((id) => {
        const held = connection.sessions.get(id);
        return held instanceof HeldSession && connection.context.trace.ownedBy(held.trace) !== null;
      });
    const start = { plan: "p1", options: START, recording: false };
    assert.equal(await send("start", start), "fulfilled");
    assert.deepEqual(owner(), ["s1"]);
    connection.arm("start", injection);
    assert.equal(await send("start", start), "rejected");
    assert.deepEqual([retained(connection), owner()], [["plan p1", "session s1"], ["s1"]]);
    if (injection === "failedPost") {
      // Released, the owner takes its epoch with it.
      const held = connection.sessions.get("s1");
      assert.ok(held instanceof HeldSession);
      assert.equal(
        (await settled(connection, connection.request("release", null, "s1"))).status,
        "fulfilled",
      );
      assert.equal(connection.context.trace.ownedBy(held.trace), null);
    }
  });

test("a Start under the trace whose debug form loads after the connection closed installs no epoch", async () => {
  const plan = compileProject([{ path: "main.tease", source: SCRIPT }]).plan!;
  const { table, module } = generateJavaScript(plan, { form: "debug" });
  const debug = { plan: SCRIPT_BUILD.plan, table: JSON.stringify(table), module };
  const loading = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<void>();
  const connection = assembled(async (_id, form) => {
    if (form !== "debug") return SCRIPT_BUILD;
    loading.resolve();
    await loaded.promise;
    return debug;
  });
  // The Start's trace identity, allocated once its form loaded, which `ownedBy` reads.
  const { trace } = connection.context;
  const identities: SessionTrace[] = [];
  const session = trace.session.bind(trace);
  trace.session = () => {
    const identity = session();
    identities.push(identity);
    return identity;
  };
  assert.equal(
    (await settled(connection, connection.request("prepare", PLAN_REQUEST))).status,
    "fulfilled",
  );
  await settled(connection, connection.request("debugTracing", { on: true, intent: 1 }));
  const pending = connection.request("start", { plan: "p1", options: START, recording: false });
  await loading.promise;
  closeConnection(connection.context, connection.sessions);
  loaded.resolve();
  assert.equal((await settled(connection, pending)).status, "rejected");
  assert.equal(identities.length, 1);
  assert.deepEqual([retained(connection), trace.ownedBy(identities[0]!)], [[], null]);
});

test("closing twice, and closing with an undo that throws, leaves nothing; the client's loss still completes", async (context) => {
  const errors = context.mock.method(console, "error", () => {});
  const connection = assembled();
  await withControls(connection);
  assert.ok(retained(connection).length > 0);
  // An allocation of a delivery still open, whose undo throws.
  const open = connection.context.delivery.begin();
  connection.context.delivery.own(open, () => {
    throw new Error("injected: the undo fails");
  });
  const pending = connection.request("readTransfer", { text: TRANSFER_TEXT });
  connection.lose();
  const result = await settled(connection, pending);
  assert.equal(result.status, "rejected", "the pending request was rejected");
  assert.equal(connection.losses(), 1, "the loss listener ran");
  assert.deepEqual(retained(connection), [], "everything committed was released all the same");
  assert.equal(errors.mock.callCount(), 1, "the failed undo was reported once");
  closeConnection(connection.context, connection.sessions);
  assert.deepEqual(retained(connection), []);
  assert.equal(errors.mock.callCount(), 1, "a second close undoes nothing more");
});

// ---------------------------------------------------------------------------------------------------------------------
// The real in-process backend: its termination closes the connection, and the facade has deliveries of its own.

test("terminating the in-process backend's client closes its connection: plans and sessions are gone, and stay so", async () => {
  const bridge = createInProcessBackend(BUILD, { packageBuild: buildLoader(SCRIPT_BUILD) });
  const plan = await preparedBuild(bridge, SCRIPT_BUILD);
  const session = introducedBuild(bridge, plan);
  assert.equal(heldPlan(bridge, plan), heldPlan(bridge, plan));
  bridge.client.terminate();
  assert.throws(() => heldPlan(bridge, plan), /No plan 'p1' is held/);
  assert.throws(() => hatch(session, (held) => held), /The host holds no such session/);
  // A facade call after the close is refused before it allocates.
  assert.throws(() => introducedBuild(bridge, plan), DeliveryRefusedError);
});

test("a facade call whose handoff fails undoes what it allocated, and keeps what existed before", async () => {
  const otherBuild = generatedBuildOf('say "other"\nexit');
  const bridge = createInProcessBackend(BUILD, {
    packageBuild: buildLoader(SCRIPT_BUILD, otherBuild),
  });
  const before = await preparedBuild(bridge, SCRIPT_BUILD);
  const second = await preparedBuild(bridge, otherBuild);
  const open = bridge.open.bind(bridge);
  bridge.open = () => {
    throw new Error("injected: the handoff fails");
  };
  // A session of the second plan, which the facade allocates before its handoff.
  assert.throws(() => introducedBuild(bridge, second), /handoff fails/);
  bridge.open = open;
  assert.ok(heldPlan(bridge, before), "the plan held before stays");
  assert.ok(heldPlan(bridge, second), "the second plan held before stays");
  // The session it added, `s1`, is gone: the host refuses to release a session it does not hold.
  await assert.rejects(
    bridge.client.request("release", null, { session: "s1" }),
    (error: unknown) =>
      error instanceof BridgeRequestError && error.kind === "bridge" && error.code === "session",
  );
});
