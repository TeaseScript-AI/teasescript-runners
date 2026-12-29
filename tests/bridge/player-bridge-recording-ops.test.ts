import assert from "node:assert/strict";
import baseTest from "node:test";
import { isDeepStrictEqual } from "node:util";

import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { heldRuns, inProcessBridge, introduceNow } from "../helpers/bridge/in-process.js";
import { connectBridge, openBridge, type ClientPort } from "../../player/engine-bridge/client.js";
import {
  closeConnection,
  type PackageBuild,
  playerBridgeOps,
  playerOpsContext,
} from "../../player/engine-bridge/player-ops.js";
import { decodeMessage } from "../../player/engine-bridge/transport.js";
import {
  startBridgeHost,
  type HostPort,
  type HostSessions,
} from "../../player/engine-bridge/worker-host.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  buildLoader,
  buildsOf,
  generatedBuildOf,
  preparedBuild,
} from "../helpers/player/generated-builds.js";
import {
  activePlayerRuntimeInteraction,
  type PlayerSession,
} from "../../player/runtime/runtime-view.js";
import {
  formObligations,
  malformedArguments,
  VALID_VALUES,
  type ArgumentForm,
} from "../helpers/bridge/argument-forms.js";
import { preparedPlan } from "../helpers/prepared-plan.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import { answeringBridge, asMalformed, untypedClient } from "../helpers/bridge/untyped.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The recording and debug-export ops' surfaces (`ops/recording.ts`): each op's argument forms, refused when malformed
 * and otherwise admitted; the halt's stop arguments likewise; and the run's lifecycle outcomes, the same in-process and
 * over a Worker.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const NAME = 'say "Hello", instant\nlet name = askText "Name?"\nexit';
const PLAN = compilePlayerProject(NAME).plan!;
/** `NAME` as the development server builds a package, which each Worker here is given. */
const NAME_BUILD = generatedBuildOf(NAME);

const worker = async () =>
  new PlayerBridge(
    await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, buildsOf(NAME_BUILD)), BUILD),
  );

/** Runs `body` on a Node Worker; terminates the Worker after. */
async function onWorker<T>(body: (bridge: PlayerBridge) => Promise<T>): Promise<T> {
  const remote = await worker();
  try {
    return await body(remote);
  } finally {
    remote.client.terminate();
  }
}

type Answer = { readonly answer: unknown } | { readonly name: string; readonly message: string };

/** What a row compares of a result: plain data. */
type Answered = string | number | boolean | object | null;
/** `value` as plain data; anything else as its text. */
function answered(value: unknown): Answered {
  if (value === null || typeof value === "object") return value;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  return String(value);
}

/** The answer of `request`, its result projected by `project`, or its refusal. */
async function answerOf(
  request: Promise<{ readonly result: unknown }>,
  project: (result: unknown) => Answered = answered,
): Promise<Answer> {
  try {
    return { answer: project((await request).result) };
  } catch (error) {
    assert.ok(error instanceof Error);
    return { name: error.name, message: error.message };
  }
}

const MALFORMED = (op: string): Answer => ({
  name: "BridgeRefusal",
  message: `Malformed arguments for '${op}'.`,
});

/** Each op's argument forms. */
const ARGUMENTS = {
  retireRun: [{ required: { run: "integer" } }],
  commitIncident: [
    { required: { error: "string", run: "integer", stop: "integer", retires: "nullableInteger" } },
  ],
  captureRecording: [{ required: { session: "string" } }],
  captureExport: [{ required: { session: "nullableString", recording: "selector" } }],
  exportPrepare: [{ required: { ticket: "string", replay: "boolean" } }],
  releaseRecording: [{ required: { ticket: "string" } }],
  readRecording: [{ required: { ticket: "nullableString" } }],
} as const satisfies Record<string, readonly ArgumentForm[]>;
type RecordingOp = keyof typeof ARGUMENTS;
// EVIDENCE: invariant: the keys of `ARGUMENTS`, declared literally above.
const OPS = Object.keys(ARGUMENTS) as RecordingOp[];

/** A Playroom error stop's halt arguments. */
const HALT: readonly ArgumentForm[] = [
  { required: { error: "string", run: "integer", stop: "integer", retires: "nullableInteger" } },
];

test("every recording op refuses each malformed argument its forms oblige, and admits every declared valid witness", async () => {
  const played = await onWorker(async (bridge) => {
    const answers: Record<string, Answer> = {};
    for (const op of OPS) {
      for (const { id, args } of malformedArguments(ARGUMENTS[op]))
        answers[`${op} ${id}`] = await answerOf(untypedClient(bridge.client).request(op, args));
      // Each valid value of each field, the other fields at their first: never refused as malformed.
      const [form] = ARGUMENTS[op];
      for (const [field, kind] of Object.entries(form.required))
        for (const [index, value] of VALID_VALUES[kind].entries()) {
          const args = Object.fromEntries(
            Object.entries(form.required).map(([name, of]) => [
              name,
              name === field ? value : VALID_VALUES[of][0],
            ]),
          );
          const answer = await answerOf(untypedClient(bridge.client).request(op, args));
          answers[`${op} ${field} valid ${index + 1}`] = {
            answer:
              JSON.stringify(answer) === JSON.stringify(MALFORMED(op)) ? "malformed" : "admitted",
          };
        }
    }
    return answers;
  });
  for (const op of OPS) {
    const malformed = Object.keys(played)
      .filter((key) => key.startsWith(`${op} `) && !key.includes(" valid "))
      .map((key) => key.slice(op.length + 1));
    assert.deepEqual(malformed, formObligations(ARGUMENTS[op]), `${op}'s malformed forms`);
    for (const id of malformed)
      assert.deepEqual(played[`${op} ${id}`], MALFORMED(op), `${op} ${id}`);
    for (const [key, answer] of Object.entries(played))
      if (key.startsWith(`${op} `) && key.includes(" valid "))
        assert.deepEqual(answer, { answer: "admitted" }, key);
  }
});

test("a halt refuses malformed stop arguments, and a valid stop or none halts", async () => {
  const played = await onWorker(async (bridge) => {
    const plan = await preparedBuild(bridge, NAME_BUILD);
    const answers: Record<string, Answer> = {};
    for (const { id, args } of malformedArguments(HALT).filter(({ id }) => id !== "null")) {
      const session = await bridge.start(plan, { wallClockMs: 0 }, false);
      // Malformed on purpose: the host refuses them.
      answers[id] = await answerOf(bridge.client.signal("halt", asMalformed(args), session.id));
    }
    const stopped = await bridge.start(plan, { wallClockMs: 0 }, false);
    answers["valid"] = await answerOf(
      bridge.client.signal(
        "halt",
        { error: "TypeError", run: 1, stop: 1, retires: null },
        stopped.id,
      ),
      (result) =>
        typeof result === "object" && result !== null
          ? Object.keys(result).sort()
          : answered(result),
    );
    const plain = await bridge.start(plan, { wallClockMs: 0 }, false);
    answers["none"] = await answerOf(bridge.client.signal("halt", null, plain.id), (result) =>
      typeof result === "object" && result !== null ? Object.keys(result).sort() : answered(result),
    );
    return answers;
  });
  // A halt without arguments is a plain stop (`none` below), so `null` is no malformed form of the halt.
  const malformed = Object.keys(played).filter((key) => key !== "valid" && key !== "none");
  assert.deepEqual(
    malformed,
    formObligations(HALT).filter((id) => id !== "null"),
  );
  for (const id of malformed) assert.deepEqual(played[id], MALFORMED("halt"), id);
  // A Playroom error stop's acknowledgement carries its diagnostic identity and incident; a plain one only the call view.
  assert.deepEqual(played["valid"], {
    answer: ["callView", "diagnostic", "facts", "incident", "revision"],
  });
  assert.deepEqual(played["none"], { answer: ["callView", "facts", "revision"] });
});

test("the run's lifecycle ops answer as written, in a Worker", async () => {
  const played = await onWorker(async (bridge) => {
    const plan = await preparedPlan(Promise.resolve(bridge), PLAN);
    const outcomes: Record<string, unknown> = {};
    const kind = (result: unknown) =>
      answered(
        typeof result === "object" && result !== null && "kind" in result ? result.kind : result,
      );
    // The first Start begins run 1.
    const session = await bridge.start(plan, { wallClockMs: 0 }, true, undefined, {
      run: 1,
      retires: null,
    });
    outcomes["commitIncident"] = await answerOf(
      bridge.client.request("commitIncident", {
        error: "TypeError",
        run: 1,
        stop: 7,
        retires: null,
      }),
    );
    outcomes["commitIncident again"] = await answerOf(
      bridge.client.request("commitIncident", {
        error: "RangeError",
        run: 1,
        stop: 8,
        retires: null,
      }),
      kind,
    );
    // The run's session publishes its incident from then on.
    await bridge.request(session, "observeTime", { atMs: 100, media: [] });
    outcomes["publication"] = { answer: bridge.latest(session)!.incident };
    outcomes["commitIncident unbegun run"] = await answerOf(
      bridge.client.request("commitIncident", {
        error: "TypeError",
        run: 9,
        stop: 1,
        retires: null,
      }),
    );
    await bridge.retireRun(1);
    outcomes["commitIncident retired run"] = await answerOf(
      bridge.client.request("commitIncident", {
        error: "TypeError",
        run: 1,
        stop: 9,
        retires: null,
      }),
    );
    // The refusal changed nothing of the live run: its first incident stays.
    outcomes["commitIncident live run after the refusal"] = await answerOf(
      bridge.client.request("commitIncident", {
        error: "RangeError",
        run: 9,
        stop: 2,
        retires: null,
      }),
    );
    return outcomes;
  });
  const incident = { errorName: "TypeError", run: 1, stop: 7, revision: null, eventsThrough: null };
  assert.deepEqual(played, {
    commitIncident: { answer: incident },
    // The first committed incident stays the run's.
    "commitIncident again": { answer: incident },
    publication: { answer: incident },
    // A run the host has not begun, as one whose Start failed in its host, begins with its incident.
    "commitIncident unbegun run": {
      answer: { errorName: "TypeError", run: 9, stop: 1, revision: null, eventsThrough: null },
    },
    // Run 9 began after run 1, which ended then: its incident is refused, before any effect, and never begins it anew.
    "commitIncident retired run": {
      name: "RetiredRunError",
      message: "Diagnostic run 1 has ended.",
    },
    "commitIncident live run after the refusal": {
      answer: { errorName: "TypeError", run: 9, stop: 1, revision: null, eventsThrough: null },
    },
  });
});

/*
 * Retirement at the host is absorbing. A run the Playroom retired before the host saw any carrier of it begins nowhere:
 * every carrier (a Start's, Continue's handoff, an incident's, a halt's) is refused before any effect, with no session,
 * binding or halt; a later run's observation then stays its own across replays of the retired run and a late
 * retirement of it. The in-process introduction is the facade's, so in-process only.
 */
test("a run retired before the host saw it begins through no carrier, and a later run's observation stays its own", async () => {
  const RETIRED = { name: "RetiredRunError", message: "Diagnostic run 1 has ended." };
  const ENDED_HALT = {
    name: "BridgeRefusal",
    message: "The halt names a diagnostic run that ended.",
  };
  const run1 = { run: 1, retires: null };
  const stopOf = (run: number, stop: number) => ({ error: "TypeError", run, stop, retires: null });
  const played = await onWorker(async (bridge) => {
    const plan = await preparedPlan(Promise.resolve(bridge), PLAN);
    const outcomes: Record<string, unknown> = {};
    // The run and stop the session's next publication carries, its run's incident, and whether it still runs (no halt
    // took it).
    let atMs = 0;
    const observe = async (session: PlayerSession) => {
      const runs = await bridge.client
        .request("viewCalls", { on: false }, { session: session.id, basis: null })
        .then(
          () => true,
          () => false,
        );
      atMs += 100;
      await bridge.request(session, "observeTime", { atMs, media: [] });
      const { diagnostic, incident } = bridge.latest(session)!;
      return { identity: { session: session.id, ...diagnostic }, incident, runs };
    };
    await bridge.retireRun(1);
    // A session outside any run, which the replays below name.
    const outside = await bridge.start(plan, { wallClockMs: 0 }, false);
    outcomes["start"] = await answerOf(
      bridge.client.request("start", {
        plan,
        options: { wallClockMs: 0 },
        recording: true,
        run: run1,
      }),
    );
    outcomes["beginRecording"] = await answerOf(
      bridge.request(outside, "beginRecording", run1).then((result) => ({ result })),
    );
    outcomes["commitIncident"] = await answerOf(
      bridge.client.request("commitIncident", stopOf(1, 1)),
    );
    outcomes["halt"] = await answerOf(bridge.client.signal("halt", stopOf(1, 2), outside.id));
    outcomes["outside, after"] = await observe(outside);
    // A real later run, then the retired run's replays and a late retirement of it.
    const later = await bridge.start(plan, { wallClockMs: 0 }, true, undefined, {
      run: 2,
      retires: 1,
    });
    const before = await observe(later);
    outcomes["replayed start"] = await answerOf(
      bridge.client.request("start", {
        plan,
        options: { wallClockMs: 0 },
        recording: true,
        run: run1,
      }),
    );
    outcomes["replayed incident"] = await answerOf(
      bridge.client.request("commitIncident", stopOf(1, 3)),
    );
    outcomes["replayed halt"] = await answerOf(
      bridge.client.signal("halt", stopOf(1, 4), later.id),
    );
    await bridge.retireRun(1);
    outcomes["later, unchanged"] = isDeepStrictEqual(await observe(later), before)
      ? before
      : "changed";
    return outcomes;
  });
  const untouched = {
    identity: { session: "s1", run: null, stop: null },
    incident: null,
    runs: true,
  };
  assert.deepEqual(played, {
    start: RETIRED,
    beginRecording: RETIRED,
    commitIncident: RETIRED,
    halt: ENDED_HALT,
    // Bound to no run, unhalted: the refused carriers changed nothing of it, and the refused Start made no session.
    "outside, after": untouched,
    "replayed start": RETIRED,
    "replayed incident": RETIRED,
    "replayed halt": ENDED_HALT,
    "later, unchanged": {
      identity: { session: "s2", run: 2, stop: null },
      incident: null,
      runs: true,
    },
  });
});

test("an in-process introduction of a retired run makes nothing", async () => {
  const bridge = await inProcessBridge();
  await bridge.retireRun(1);
  let made = 0;
  assert.throws(
    () =>
      introduceNow(
        bridge,
        () => {
          made += 1;
          throw new Error("the factory ran");
        },
        NO_MARKS,
        { run: 1, retires: null },
      ),
    { name: "RetiredRunError" },
  );
  assert.equal(made, 0, "the factory never ran");
  assert.deepEqual(heldRuns(bridge), []);
});

/** A connection of production parts whose port fails the next `count` success posts, or error posts, of one op. */
function failingConnection(packageBuild: (id: string) => Promise<PackageBuild> = servedBuild) {
  const context = playerOpsContext({ packageBuild });
  const opOf = new Map<number, string>();
  let failing: { op: string; ok: boolean; count: number } | null = null;
  let toHost: ((data: unknown) => void) | null = null;
  let toClient: ((data: unknown) => void) | null = null;
  const hostPort: HostPort = {
    post: (message) => {
      const data = decodeMessage(structuredClone(message));
      // EVIDENCE: fixture: this port carries only the messages the host posts, each with these fields where it has them.
      const reply = data as { kind?: string; id?: number; ok?: boolean };
      if (
        failing !== null &&
        reply.kind === "reply" &&
        reply.ok === failing.ok &&
        opOf.get(reply.id!) === failing.op
      ) {
        if (--failing.count === 0) failing = null;
        throw new Error(`injected: the ${reply.ok ? "success" : "error"} post fails`);
      }
      queueMicrotask(() => toClient?.(data));
    },
    listen: (listener) => void (toHost = listener),
  };
  let sessions: HostSessions | null = null;
  const clientPort: ClientPort = {
    post: (message) => {
      // EVIDENCE: fixture: this port carries only the client's requests, each with its ID and op.
      const request = decodeMessage(structuredClone(message)) as { id: number; op: string };
      opOf.set(request.id, request.op);
      toHost?.(request);
    },
    listen: (listener) => void (toClient = listener),
    onFailure: () => {},
    terminate: () => closeConnection(context, sessions!),
  };
  const { client } = openBridge(clientPort, BUILD);
  sessions = startBridgeHost(hostPort, playerBridgeOps(context), BUILD, context.delivery);
  return {
    bridge: new PlayerBridge(client),
    context,
    failPost: (op: string, ok = true, count = 1) => void (failing = { op, ok, count }),
  };
}

test("an answer whose reply failed to post leaves the host ahead: the shown question's answer is stale there, and publishes nothing", async () => {
  const link = failingConnection();
  const { bridge } = link;
  const plan = await preparedPlan(
    Promise.resolve(bridge),
    compilePlayerProject('let first = askText "First?"\nlet second = askText "Second?"\nexit')
      .plan!,
  );
  const session = await bridge.start(plan, { wallClockMs: 0 }, true, undefined, {
    run: 1,
    retires: null,
  });
  link.failPost("submitComposer");
  const answerOf = (text: string) => {
    const shown = bridge.latest(session)!;
    const actionId = activePlayerRuntimeInteraction(shown.state)?.actionId;
    assert.ok(actionId !== undefined, "a question is asked");
    return answeringBridge(bridge).request(session, "submitComposer", {
      actionId,
      text,
      input: null,
    });
  };
  await assert.rejects(answerOf("one"), /injected: the success post fails/u);
  // The engine ran the answer; the page never received its publication.
  const shown = bridge.latest(session)!;
  assert.equal(shown.revision, 1);
  // The page stays at the question it was shown: its answer to it is stale in the host, which publishes nothing it
  // could apply.
  assert.deepEqual(await answerOf("two"), { kind: "staleAction", actionId: 1 });
  assert.equal(bridge.latest(session), shown);
});

test("a Start's recording is the connection's from its first run: kept after a posted error, discarded with one that failed to post; a capture holds it under a ticket until released", async () => {
  // The first run throws only with `debugMode` on.
  const built = generatedBuildOf(
    'if debugMode { say "throw here", instant }\nsay "started", instant\nwait 10 s\nexit',
  );
  const planted = {
    ...built,
    module: built.module.replace('return "throw here";', 'throw new TypeError("first run");'),
  };
  assert.notEqual(planted.module, built.module);
  const link = failingConnection(buildLoader(planted));
  const { bridge } = link;
  const plan = await preparedBuild(bridge, planted);
  const startWith = (debugMode: boolean) =>
    bridge.start(plan, { wallClockMs: 0, debugMode }, false);
  const read = async (ticket: string | null) =>
    (await bridge.client.request("readRecording", { ticket })).result;
  const capture = async (session: string) =>
    (await bridge.client.request("captureRecording", { session })).result;
  const first = await startWith(false);
  const live = await read(null);
  assert.equal(live?.endsBy, "live");
  const captured = await capture(first.id);
  assert.ok(captured.kind === "captured");
  assert.deepEqual([captured.epoch, captured.end, captured.complete], [live.epoch, "live", true]);
  await assert.rejects(startWith(true), { name: "TypeError" });
  const failed = await read(null);
  assert.ok(failed !== null && failed.epoch > live.epoch);
  assert.deepEqual(
    [failed.endsBy, failed.invocations.map(({ kind }) => kind)],
    ["thrown", ["run"]],
  );
  assert.deepEqual(
    await capture(first.id),
    { kind: "stale" },
    "the connection follows the failed Start",
  );
  // Its own error reply fails to cross, and the error reply in its place does.
  link.failPost("start", false, 1);
  await assert.rejects(startWith(true));
  // Its delivery undone, the connection holds no recording, so none is taken for another Start's.
  assert.equal(await read(null), null);
  assert.deepEqual(await capture(first.id), { kind: "none" });
  const replacing = await startWith(false);
  const replaced = await read(null);
  assert.ok(replaced !== null && replaced.epoch > failed.epoch && replaced.endsBy === "live");
  assert.deepEqual(await read(captured.ticket), live, "the ticket holds the capture as it was");
  await bridge.client.request("releaseRecording", { ticket: captured.ticket });
  assert.equal(await read(captured.ticket), null);
  bridge.release(replacing);
  await assert.rejects(capture(replacing.id), { name: "SessionGoneError" });
});
