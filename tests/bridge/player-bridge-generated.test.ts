import assert from "node:assert/strict";
import { testPlace } from "../helpers/resume-place.js";
import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import baseTest from "node:test";

import { isRecord } from "../../player/engine-bridge/argument-checks.js";
import {
  BridgeRequestError,
  type BridgeResult,
  connectBridge,
} from "../../player/engine-bridge/client.js";
import { heldMedia } from "../../player/engine-bridge/held-media.js";
import { publicationFacts } from "../../player/engine-bridge/instruction-facts.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import type { OpArgs, OpResult, SessionOp } from "../../player/engine-bridge/op-catalogue.js";
import type { KeepCapture } from "../../player/engine-bridge/ops/persistence.js";
import type {
  CallViewReply,
  Introduction,
  PlayerCriticalState,
  Publication,
} from "../../player/engine-bridge/session-protocol.js";
import {
  ADMITTED_FOR_GENERATED,
  type PackageBuild,
  playerBridgeOps,
  playerOpsContext,
  type PrepareResult,
  type PrepareSource,
} from "../../player/engine-bridge/player-ops.js";
import type {
  BridgeOp,
  HostSession,
  HostSessions,
} from "../../player/engine-bridge/worker-host.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { GeneratedSessionRefused } from "../../player/runtime/generated-session-refused.js";
import { validatedPlanSha256 } from "../../src/runtime/debug/source-sidecar.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type {
  PlayerEvent,
  PlayerFileStoreAnswer,
  PlayerLockAnswer,
  PlayerRuntimeState,
} from "../../player/runtime/runtime-adapter.js";
import {
  activePlayerRuntimeCapture,
  activePlayerRuntimeFileStore,
  activePlayerRuntimeInteraction,
  activePlayerRuntimeLock,
  choiceOptionId,
  type PlayerDebugCall,
  type PlayerDebugSourceLocation,
  type PlayerSession,
  playerRuntimeCalls,
  playerRuntimeTimers,
  playerRuntimeForeground,
  playerRuntimePacingGate,
  playerRuntimePermanentButtons,
  pendingPlayerRuntimeStorageWrite,
} from "../../player/runtime/runtime-view.js";
import { sessionTransferText } from "../../player/persistence/session-transfer.js";
import { INSTRUCTION_PLAN_VERSION, type InstructionPlan } from "../../src/plan/model.js";
import { ADMITTED_KINDS, PARKED_KINDS } from "../../src/runtime/chain/waiting-kinds.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { MediaLoadReport } from "../../src/playback.js";
import { RUNTIME_ABI } from "../../src/runtime/entries/abi.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { createSourcePosition, createSourceSpan } from "../../src/source.js";
import { createInProcessBackend, hatch, inProcessBridge } from "../helpers/bridge/in-process.js";
import {
  REGISTRY_KEY,
  serveBuild,
  servedBuild,
  servedSoFar,
} from "../helpers/player/build-registry.js";
import { buildId, generatedBuildOf } from "../helpers/player/generated-builds.js";
import {
  answeringBridge,
  asMalformed,
  untypedBridge,
  untypedClient,
} from "../helpers/bridge/untyped.js";
import {
  recordFile,
  recordingCases,
  recordOf,
  sharedRecords,
} from "../helpers/bridge/frozen-record.js";
import { RECORD_FROZEN, recordAgain } from "../helpers/frozen-files.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { FIXTURE_COMPILE_OPTIONS, waitingPlan } from "../helpers/generated-waiting/waiting-side.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * A session of generated code behind the Playroom's bridge (#2831): a fixture's generated build that waits (`wait-say`) or
 * asks (`ask-play`, `ask-form-play`) kept, its Worker ended, restored on a fresh one and played to its end, step
 * by step as the record of the interpreter's play of the same `.tease` through the same ops holds it (`RECORDS`), its
 * permanent buttons pressed too; and what it is refused, by name.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const TEMPORAL = DEFAULT_TEMPORAL_CONTEXT;
const FIXTURE = "wait-say";
/** The scene times the play observes after Continue: between the kept time and the deadline, then past it. */
const TICKS_MS = [7_350, 19_999, 20_350];

/** `plan` and the table and module of one generator run of it. */
function oneRun(plan: InstructionPlan) {
  const { table, module } = generateJavaScript(plan);
  return { plan, table, module };
}

/** A generated build, as the development server serves it for a package. */
function packageBuild({ plan, table, module }: ReturnType<typeof oneRun>): PackageBuild {
  return { plan: serializeValidatedRuntimeJson(plan), table: JSON.stringify(table), module };
}

/** The warnings a fixture's compile gives: a media handle's property, known only when the script runs (V30 §22). */
const WARNINGS: Readonly<Record<string, readonly string[]>> = {
  "media-start": ["TSV043", "TSV043"],
};

/**
 * The fixture's plan text; its package's generated build `bundle`, which a host is given where it is constructed
 * (`builds`, by package id); the `prepare` source of that package. Its plan compiles with its `WARNINGS`.
 */
function sources(name = FIXTURE) {
  const fixture = oneRun(waitingPlan(name, WARNINGS[name]));
  const bundle = packageBuild(fixture);
  const build: PrepareSource = { kind: "package", id: name };
  return { fixture, text: bundle.plan, bundle, builds: { [name]: bundle }, build };
}

async function prepared(bridge: PlayerBridge, source: PrepareSource): Promise<string> {
  const reply = await bridge.client.request("prepare", { source });
  // EVIDENCE: validation: `prepare` replies from the same build with its result.
  const result = reply.result as PrepareResult;
  if (result.kind !== "prepared") assert.fail(`prepare gave ${result.kind}`);
  return result.plan;
}

/** A host's loader of the generated builds `builds` gives by package id, as a test constructs the host. */
const loaderOf =
  (builds: Readonly<Record<string, PackageBuild>>) =>
  async (id: string): Promise<PackageBuild> => {
    const build = Object.hasOwn(builds, id) ? builds[id] : undefined;
    if (build === undefined)
      throw new Error(`The server has no generated build of package '${id}'.`);
    return build;
  };
/** The in-process backend, its host given the generated builds `builds`, as a browser's loads them from its server. */
const generatedInProcess = async (builds: Readonly<Record<string, PackageBuild>>) =>
  createInProcessBackend(BUILD, { packageBuild: loaderOf(builds) });
/** The same on a Node Worker, the builds given where the thread is constructed. */
const onWorker = async (builds: Readonly<Record<string, PackageBuild>>) =>
  new PlayerBridge(await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, builds), BUILD));
const backendKey = (backend: "in-process" | "a Node Worker") =>
  backend === "in-process" ? "in-process" : "worker";

/** A Start's host data that every play here shares: the scene's start, at wall-clock time 0. */
const START = { wallClockMs: 0, temporalContext: TEMPORAL };
const SPAN = createSourceSpan(createSourcePosition(0, 1, 1), createSourcePosition(0, 1, 1));

/*
 * A play's steps, recorded (`Recorder`) and compared with the record of the interpreter's play step by step
 * (`replaying`). Each serial step's reply is copied as the client receives it, before the bridge applies it, and the
 * store's session after the step, before the next request. Each step's kind says what its reply and store must be.
 * Record fields and indexed array elements are compared, but for the fields `EXCLUSIONS` and `OMITTED` name.
 */

/** The required keys of `T`, which every value of it carries. */
type Carried<T> = { readonly [K in keyof T as {} extends Pick<T, K> ? never : K]: true };
/** The keys every publication carries: a required key of `Publication` that this table lacks fails type checking. */
const PUBLICATION_KEYS = {
  revision: true,
  state: true,
  from: true,
  eventsThrough: true,
  events: true,
  facts: true,
  callView: true,
  marks: true,
  diagnostic: true,
  incident: true,
  history: true,
} as const satisfies Carried<Publication>;
const INTRODUCTION_KEYS = {
  ...PUBLICATION_KEYS,
  planToken: true,
  metadata: true,
  liveEventSequence: true,
  historyKey: true,
} as const satisfies Carried<Introduction>;
const CALL_VIEW_KEYS = { revision: true, facts: true, callView: true } as const satisfies Record<
  keyof CallViewReply,
  true
>;

/** `value`, which must carry each key of `keys` as its own; a key it carries beyond them stays in the comparison. */
function carrying<T>(value: unknown, keys: Carried<T>, label: string): T {
  assert.ok(isRecord(value), `${label}: a record`);
  for (const key of Object.keys(keys))
    assert.ok(Object.hasOwn(value, key), `${label}: carries ${key}`);
  // EVIDENCE: test: each required key of `T` is the value's own, checked above; the values are compared by `replaying`.
  return value as T;
}

/** The fields a store's session takes from a publication (`SessionStore`). */
const APPLIED = [
  "revision",
  "state",
  "facts",
  "callView",
  "marks",
  "diagnostic",
  "incident",
  "history",
] as const;
/** The fields a store's session takes from a publication, and its events with their live sequence. */
const FROM_PUBLICATION = [...APPLIED, "events", "liveEventSequence"] as const;

/**
 * The store's session `held` as `expected` gives it, one assertion per field, naming it: the fields `only` names, else
 * every field, the two sessions' fields alike. The record leaves the store's `OMITTED` fields out; they are held here.
 */
function sameStore(
  held: Held,
  expected: { readonly [K in keyof Held]?: unknown },
  label: string,
  only?: readonly string[],
): void {
  const own = new Map(Object.entries(held));
  const given = new Map(Object.entries(expected));
  if (only === undefined)
    assert.deepEqual(
      [...own.keys()].sort(),
      [...given.keys()].sort(),
      `${label}: the store's fields`,
    );
  for (const key of only ?? [...given.keys()])
    assert.deepStrictEqual(own.get(key), given.get(key), `${label}: the store's ${key}`);
}

/** The owners a publication's facts name with the call view off: its foreground, suspended and background media's. */
function criticalOwners(state: PlayerCriticalState): readonly string[] {
  const { foregroundAction, interruptions, backgroundActions } = state;
  return [
    foregroundAction,
    ...interruptions.map(({ suspendedAction }) => suspendedAction),
    ...backgroundActions.filter((a) => a.kind === "media"),
  ]
    .flatMap((action) => (action === null ? [] : [action.actionId]))
    .sort((a, b) => a - b)
    .map(String);
}

const CHECKED = "an identity, which `Recorder` checks";

/**
 * The identities and generated code's position the comparison leaves out of a step, by where they stand; the record
 * also lacks today's own fields, which the recorder left out by the base's `EXCLUSIONS`, and the store's `OMITTED`.
 */
const EXCLUSIONS = [
  {
    role: "state",
    field: "place",
    reason: "generated code's position, which today's engine has none of",
  },
  {
    role: "state",
    field: "flowBreaks",
    reason: "how often the flow broke, which today's engine does not count",
  },
  {
    role: "facts",
    field: "steps",
    reason: "Debug's statement steps, which today's engine has none of",
  },
  { role: "introduction", field: "planToken", reason: CHECKED },
  { role: "introduction", field: "historyKey", reason: CHECKED },
  { role: "reply", field: "session", reason: CHECKED },
  { role: "held", field: "id", reason: CHECKED },
  { role: "held", field: "planToken", reason: CHECKED },
  { role: "held", field: "historyKey", reason: CHECKED },
  { role: "held", field: "connection", reason: CHECKED },
  { role: "held", field: "lineage", reason: CHECKED },
  {
    role: "held",
    field: "missingNames",
    reason: "the names Debug found missing, which today's engine does not tell",
  },
] as const;

/** A release build's publication facts, which have no statement steps, without that field the record lacks. */
function releaseFacts<F extends { readonly steps: unknown }>(facts: F, label: string) {
  assert.equal(facts.steps, null, `${label}: a release build's facts have no statement steps`);
  return excluded(facts, "facts");
}

/** `record` without the fields `keys` names. */
const without = <R extends object>(record: R, ...keys: readonly string[]) =>
  Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));

/** `value`, standing in `role` of a step, without the fields `EXCLUSIONS` names for it there. */
const excluded = <R extends object>(value: R, role: (typeof EXCLUSIONS)[number]["role"]) =>
  without(value, ...EXCLUSIONS.flatMap((row) => (row.role === role ? [row.field] : [])));

/**
 * What a store holds of a session, copied: the store appends to the same event and transcript lists. Without the
 * identities `EXCLUSIONS` names for `held`, which `Recorder` checks at each step.
 */
type Held = Omit<PlayerSession, Extract<(typeof EXCLUSIONS)[number], { role: "held" }>["field"]>;

function heldOf(session: PlayerSession): Held {
  // EVIDENCE: test: `Held` is `PlayerSession` without the fields `excluded` leaves out for `held`.
  return structuredClone(excluded(session, "held")) as Held;
}

/**
 * What the Playroom's readers give of a session: its foreground, timers, permanent buttons and, with the
 * call view, calls.
 */
function readers(session: PlayerSession) {
  return structuredClone({
    foreground: playerRuntimeForeground(session),
    // Without `deadlineMs`: the records were certified before the field existed (#7531, ruling 136020).
    timers: playerRuntimeTimers(session.state, session.state.currentSessionTimeMs).map(
      ({ deadlineMs: _deadlineMs, ...timer }) => timer,
    ),
    buttons: playerRuntimePermanentButtons(session.state),
    calls: session.callView === null ? null : playerRuntimeCalls(session),
  });
}

/** What a walk descends into: an array's elements, a map's keys and values, a set's, a plain record's values. */
function members(node: unknown): readonly unknown[] | null {
  if (Array.isArray(node)) return node;
  if (node instanceof Map) return [...node.keys(), ...node.values()];
  if (node instanceof Set) return [...node];
  const plain = isRecord(node) && [Object.prototype, null].includes(Object.getPrototypeOf(node));
  return plain ? Object.values(node) : null;
}

/** Every object reachable from `root` through `members`, `root` included; an array's named properties are not. */
function reachable(root: unknown, into = new Set<object>()): Set<object> {
  if (typeof root !== "object" || root === null || into.has(root)) return into;
  into.add(root);
  for (const member of members(root) ?? []) reachable(member, into);
  return into;
}

/** One step: its op and occurrence, its reply as it arrived, the store's session after it and what the readers give. */
interface Capture {
  readonly label: string;
  readonly op: string;
  readonly reply: BridgeResult;
  /** The reply's publication, and `viewCalls`' result, as the step's kind checked them. */
  readonly view: Publication | null;
  readonly merged: CallViewReply | null;
  /** `null` after a restore that ended, which made no session. */
  readonly held: Held | null;
  readonly read: ReturnType<typeof readers> | null;
}

/**
 * A session a recorder introduced: its lineage, plan token and history key, fixed, and the store's session after its
 * last step.
 */
interface Known {
  readonly lineage: object;
  readonly planToken: string;
  readonly historyKey: string;
  held: Held;
}

/**
 * A play's steps on `bridge`, each sent as the Playroom sends it and recorded in `steps` labelled with `name`, its op
 * and occurrence. Each step's kind is checked as it is taken: a Start or restore (`#introduced`), an op (`request`), the
 * call view turned on (`viewCalls`), a catch-up (`catchUp`).
 */
class Recorder {
  readonly #counts = new Map<string, number>();
  readonly #known = new Map<string, Known>();
  constructor(
    readonly bridge: PlayerBridge,
    readonly name: string,
    readonly steps: Capture[],
  ) {}

  /** Runs `send`, which makes exactly one request of `op`, its reply copied as it arrives, before the bridge's hook. */
  async #replied<T>(op: string, send: () => Promise<T>) {
    const occurrence = (this.#counts.get(op) ?? 0) + 1;
    this.#counts.set(op, occurrence);
    const label = `${this.name} ${op} ${occurrence}`;
    const client = untypedClient(this.bridge.client);
    const { request } = client;
    const replies: BridgeResult[] = [];
    client.request = (sent, args, options = {}) =>
      request.call(
        client,
        sent,
        args,
        sent !== op
          ? options
          : {
              ...options,
              onReply: (result) => {
                replies.push(structuredClone(result));
                options.onReply?.(result);
              },
            },
      );
    let value: T;
    try {
      value = await send();
    } catch (error) {
      throw new Error(`${label}: the step failed`, { cause: error });
    } finally {
      client.request = request;
    }
    assert.equal(replies.length, 1, `${label}: one reply`);
    return { value, reply: replies[0]!, label };
  }

  /**
   * Records `step` with the store's `session` after it. No object `members` reaches in the capture may be one it
   * reaches in that session, nor of a kind it does not see into.
   */
  #record(
    step: Pick<Capture, "label" | "op" | "reply" | "view" | "merged">,
    session: PlayerSession | null,
  ) {
    const held = session === null ? null : heldOf(session);
    let read: ReturnType<typeof readers> | null = null;
    try {
      read = session === null ? null : readers(session);
    } catch (error) {
      throw new Error(`${step.label}: a reader failed`, { cause: error });
    }
    const capture: Capture = { ...step, held, read };
    const live = reachable(session);
    const nodes = [...reachable(capture)];
    assert.ok(
      nodes.every((node) => members(node) !== null),
      `${step.label}: a capture of data a walk sees into`,
    );
    assert.equal(
      nodes.filter((node) => live.has(node)).length,
      0,
      `${step.label}: a copy, sharing no object with the store's session`,
    );
    this.steps.push(capture);
    return held;
  }

  /**
   * The session `latest` shows after a step of `session` replied as `reply`: the store's session ID, connection,
   * lineage, plan token and history key, each as the recorder introduced it.
   */
  #same(
    label: string,
    session: PlayerSession,
    reply: BridgeResult,
    latest: PlayerSession | null,
  ): { held: Held; known: Known } {
    assert.ok(latest !== null, `${label}: the store holds the session`);
    const known = this.#known.get(session.id);
    assert.ok(known !== undefined, `${label}: a session this recorder introduced`);
    assert.deepEqual(
      [reply.session, latest.id, latest.planToken, latest.historyKey],
      [session.id, session.id, known.planToken, known.historyKey],
      `${label}: the reply's and the store's session ID, plan token and history key`,
    );
    assert.ok(
      latest.connection === this.bridge && latest.lineage === known.lineage,
      `${label}: the store's connection and lineage`,
    );
    return { held: known.held, known };
  }

  /**
   * Starts a session of the prepared plan `plan` with the host data `options` and `START`, and the random part
   * `random`, when given.
   */
  async start(
    plan: string,
    options: Readonly<Record<string, unknown>> = {},
    random?: Parameters<PlayerBridge["start"]>[3],
  ) {
    const { value, reply, label } = await this.#replied("start", () =>
      this.bridge.start(plan, { ...options, ...START }, true, random),
    );
    this.#introduced(label, "start", reply, value, plan);
    return value;
  }

  /** Restores `keep` with `events` against the prepared plan `plan`: its session, or `ended`, which makes none. */
  async restore(
    plan: string,
    keep: Extract<KeepCapture, { readonly kind: "captured" }>,
    events: readonly PlayerEvent[],
  ) {
    const { value, reply, label } = await this.#replied("restoreKept", () =>
      this.bridge.restoreKept(plan, keep.planJson!, keep.snapshotJson, events, NO_MARKS),
    );
    if (value === "otherPlan") assert.fail(`${label}: another plan`);
    if (value === "ended") {
      assert.deepEqual(
        [reply.session, reply.revision, reply.eventsThrough, reply.view, reply.result],
        [null, null, null, null, { kind: "ended" }],
        `${label}: ended, no session`,
      );
      this.#record({ label, op: "restoreKept", reply, view: null, merged: null }, null);
      return value;
    }
    this.#introduced(label, "restoreKept", reply, value, plan);
    return value;
  }

  /**
   * A Start or successful restore: an introduction from cursor 0, the call view off, its facts the critical owners
   * alone, held by the store as published. Its identities' origins, the reply's `session`, its history key and
   * `prepare`'s `plan`, which its token must equal, must each be a non-empty string before the store's copies are
   * compared. The lineage is the store's as given, then held to. Not covered: a session no recorder introduced.
   */
  #introduced(
    label: string,
    op: string,
    reply: BridgeResult,
    session: PlayerSession,
    plan: string,
  ): void {
    const view = carrying<Introduction>(reply.view, INTRODUCTION_KEYS, label);
    for (const [name, value] of [
      ["session ID", reply.session],
      ["prepared plan", plan],
      ["history key", view.historyKey],
    ] as const)
      assert.ok(
        typeof value === "string" && value !== "",
        `${label}: its ${name}, a non-empty string`,
      );
    assert.deepEqual(
      [view.from, view.callView, view.facts.next, view.facts.calls, view.events.length],
      [0, null, null, [], view.eventsThrough],
      `${label}: an introduction, the call view off`,
    );
    assert.deepEqual(
      Object.keys(view.facts.owners),
      criticalOwners(view.state),
      `${label}: the critical owners`,
    );
    assert.deepEqual(
      [reply.session, reply.revision, reply.eventsThrough, view.planToken, session.planToken],
      [session.id, view.revision, view.eventsThrough, plan, plan],
      `${label}: the reply's session, revision, cursor and plan`,
    );
    assert.ok(
      session.connection === this.bridge && session.historyKey === view.historyKey,
      `${label}: the session's connection and history key`,
    );
    assert.ok(!this.#known.has(session.id), `${label}: a session ID this recorder has not seen`);
    const held = this.#record({ label, op, reply, view, merged: null }, session)!;
    sameStore(held, view, `${label}: the introduction`, FROM_PUBLICATION);
    this.#known.set(session.id, {
      lineage: session.lineage,
      planToken: plan,
      historyKey: session.historyKey,
      held,
    });
  }

  /**
   * An op of `session`, its reply's publication present (`expect` `"view"`), absent (`"none"`) or either: one continues
   * the store's cursor, which then holds it with exactly its events appended; without one, the store is unchanged.
   */
  request<O extends SessionOp>(
    session: PlayerSession,
    ...call: O extends unknown ? [op: O, args: OpArgs<O>, expect?: "view" | "none"] : never
  ): Promise<OpResult<O>>;
  async request(session: PlayerSession, op: SessionOp, args: unknown, expect?: "view" | "none") {
    const { value, reply, label } = await this.#replied(op, () =>
      untypedBridge(this.bridge).request(session, op, args),
    );
    const latest = this.bridge.latest(session);
    const { held: before, known } = this.#same(label, session, reply, latest);
    const view =
      reply.view === null ? null : carrying<Publication>(reply.view, PUBLICATION_KEYS, label);
    const held = this.#record({ label, op, reply, view, merged: null }, latest)!;
    if (expect !== undefined)
      assert.equal(view === null ? "none" : "view", expect, `${label}: its publication`);
    if (view === null) sameStore(held, before, `${label}: no publication, unchanged`);
    else {
      assert.deepEqual(
        [reply.revision, reply.eventsThrough, view.revision > before.revision, view.from],
        [view.revision, view.eventsThrough, true, before.events.length],
        `${label}: a newer publication from the store's cursor`,
      );
      assert.equal(view.events.length, view.eventsThrough - view.from, `${label}: its events`);
      sameStore(
        held,
        {
          ...view,
          events: [...before.events, ...view.events],
          liveEventSequence: before.liveEventSequence,
        },
        `${label}: applied, its events appended`,
        FROM_PUBLICATION,
      );
    }
    known.held = held;
    return value;
  }

  /** Turns `session`'s call view on: the reply's facts and call view, of the store's revision, merged and nothing else. */
  async viewCalls(session: PlayerSession): Promise<PlayerSession> {
    const { value, reply, label } = await this.#replied("viewCalls", () =>
      this.bridge.viewCalls(session, true),
    );
    const latest = this.bridge.latest(session);
    const { held: before, known } = this.#same(label, session, reply, latest);
    assert.equal(reply.view, null, `${label}: no publication`);
    const result = carrying<CallViewReply>(reply.result, CALL_VIEW_KEYS, label);
    const held = this.#record(
      { label, op: "viewCalls", reply, view: null, merged: result },
      latest,
    )!;
    assert.ok(value !== null && result.callView !== null, `${label}: merged, the call view on`);
    assert.equal(result.revision, before.revision, `${label}: of the store's revision`);
    sameStore(
      held,
      { ...before, facts: result.facts, callView: result.callView },
      `${label}: its call view merged, nothing else`,
    );
    known.held = held;
    return latest!;
  }

  /**
   * The scene time `targetMs` caught up by fork, a step per request, as the Playroom does a late observation: begun
   * (`null`) and stepped without a publication, done, and adopted with one.
   */
  async catchUp(session: PlayerSession, targetMs: number): Promise<void> {
    // Each check names the step just recorded.
    const last = () => this.steps.at(-1)!.label;
    const begun = await this.request(session, "beginCatchUp", { targetMs }, "none");
    assert.equal(begun, null, `${last()}: begun, no result`);
    for (let step = 1; ; step += 1) {
      const result = await this.request(session, "stepCatchUp", { budgetMs: 0 }, "none");
      assert.ok(result === "more" || result === "done", `${last()}: more or done, not ${result}`);
      if (result === "done") break;
      assert.ok(step < 20, `${last()}: done within 20 steps`);
    }
    const adopted = await this.request(session, "adoptCatchUp", null, "view");
    assert.deepEqual(adopted, { adopted: true }, `${last()}: adopted`);
  }
}

/**
 * The fields of the store's session the record leaves out: its events and the fields it takes from a publication,
 * which `Recorder` holds, field by field, to the recorded publication, to the step before, or to a call view's merge.
 */
const OMITTED = ["events", ...APPLIED] as const;

/**
 * `state` without `EXCLUSIONS`, its interruption in the two fields the record has: the interpreter ran one block at a
 * time, as these scripts' blocks do.
 */
function recordedState(state: PlayerCriticalState) {
  const { interruptions, ...fields } = state;
  assert.ok(interruptions.length <= 1, "one running block");
  return {
    ...excluded(fields, "state"),
    suspendedAction: interruptions[0]?.suspendedAction ?? null,
    suspendedAtMs: interruptions[0]?.startedAtMs ?? null,
  };
}

/**
 * `step` as the record holds it: the reply, its publication, the store without `EXCLUSIONS` and `OMITTED`, and the
 * Playroom's readers (foreground, URL request, timers, permanent buttons, calls).
 */
function compared(step: Capture) {
  const { merged, held, view } = step;
  const introduction = step.op === "start" || step.op === "restoreKept";
  return {
    reply: {
      ...excluded(step.reply, "reply"),
      result:
        merged === null
          ? step.reply.result
          : { ...merged, facts: releaseFacts(merged.facts, step.label) },
      view:
        view === null
          ? null
          : {
              ...(introduction ? excluded(view, "introduction") : view),
              state: recordedState(view.state),
              facts: releaseFacts(view.facts, step.label),
            },
    },
    held: held === null ? null : without(held, ...OMITTED),
    read: step.read,
  };
}

/*
 * What the engine did at the commit each file names, kept to notice a change that nobody meant; no longer an answer to
 * what is right. `provenance`: the interpreter's steps; `recorded`: generated code's, recorded again by `recordAgain`'s
 * command, never by hand, once the difference is understood. `corrected`: fields changed by hand before that command.
 */
const RECORDS = "tests/bridge/expected/player-bridge-generated";
const RECORDED_HOW =
  "node tools/test-runner/record-frozen.mjs dist/tests/bridge/player-bridge-generated.test.js, after a build";

/** Every case this file's tests declare, as each is defined. */
const INVENTORY = new Set<string>();

/** A record run's plays (`tools/test-runner/record-frozen.mjs`), which it writes instead of comparing. */
const RECORDING = RECORD_FROZEN
  ? recordingCases(RECORDS, () => [...INVENTORY], OMITTED, RECORDED_HOW)
  : null;
RECORDING?.writeOnExit();

/** The replay case keys `keys`, each declared once in the file. */
function cases<const K extends readonly string[]>(...keys: K): K {
  for (const key of keys) {
    assert.ok(!INVENTORY.has(key), `one test declares ${key}`);
    INVENTORY.add(key);
  }
  return keys;
}

/** `steps` as a record holds them. */
const frozenSteps = (steps: readonly Capture[]) =>
  steps.map((step) => ({ label: step.label, value: compared(step) }));

/**
 * The replay of a test's cases `keys`: `replay(steps, key)` compares a play's steps with the record of case `key`,
 * its labels whole and in order first, then each step; `done()` requires each case compared exactly once.
 */
function replaying(keys: readonly string[]) {
  const done = new Set<string>();
  const replay = (steps: readonly Capture[], key: string): void => {
    assert.ok(
      keys.includes(key) && !done.has(key),
      `${key}: a case this test declares, compared once`,
    );
    done.add(key);
    if (RECORDING !== null) {
      RECORDING.play(key, frozenSteps(steps));
      return;
    }
    const record = recordOf(RECORDS, key, OMITTED);
    assert.deepEqual(
      steps.map((step) => step.label),
      record.map((step) => step.label),
      `${key}: the record's steps${recordAgain()}`,
    );
    steps.forEach((step, index) =>
      assert.deepStrictEqual(
        compared(step),
        record[index]!.value,
        `${key}: ${step.label}${recordAgain()}`,
      ),
    );
  };
  return Object.assign(replay, {
    done: () => assert.deepEqual([...done].sort(), [...keys].sort(), "each declared case replayed"),
  });
}

/**
 * The play on `source`: Start, to its first stop (for `wait-say`, the first `say` and the `wait`); the hidden page's
 * keep; the Worker ended and a fresh one opened; `prepare` again, `restoreKept`, Continue's `beginRecording` and
 * `continue`; scene time observed at `ticksMs` (for `wait-say`, before and past the deadline, the second `say` and
 * `exit`), to the session's end. Its steps, and the keep.
 */
async function play(
  open: () => Promise<PlayerBridge>,
  source: PrepareSource,
  ticksMs: readonly number[] = TICKS_MS,
) {
  const steps: Capture[] = [];
  const first = await open();
  let keep: Extract<KeepCapture, { readonly kind: "captured" }>;
  let events: readonly PlayerEvent[];
  try {
    const plan = await prepared(first, source);
    const started = await new Recorder(first, "first", steps).start(plan);
    assert.equal(started.state.status, "waiting");
    const captured = await first.read(started, "captureKeep", { plan });
    if (captured.kind !== "captured") assert.fail(`the keep gave ${captured.kind}`);
    keep = captured;
    events = first.latest(started)!.events.slice(0, keep.eventsThrough);
  } finally {
    first.client.terminate();
  }
  const second = await open();
  try {
    const recorder = new Recorder(second, "second", steps);
    const restored = await recorder.restore(await prepared(second, source), keep, events);
    if (restored === "ended") assert.fail("the restore gave ended");
    // Continue's run binding, outside the paired steps: it publishes nothing.
    await second.request(restored, "beginRecording", null);
    await recorder.request(restored, "continue", {
      capture: { wallClockMs: 5_000, temporalContext: TEMPORAL },
    });
    // Observed as the Playroom's clock does, at wall-clock times, never exactly the deadline: before it, then past it.
    for (const atMs of ticksMs)
      await recorder.request(restored, "observeTime", { atMs, media: [] }, "view");
    const ended = second.latest(restored)!;
    assert.equal(ended.state.status, "halted");
    return { steps, keep };
  } finally {
    second.client.terminate();
  }
}

for (const [backend, open] of [
  ["in-process", generatedInProcess],
  ["a Node Worker", onWorker],
] as const) {
  const [key] = cases(`kept-restored/${backendKey(backend)}`);
  test(`a session of generated code is kept, restored on a fresh connection and played to its end, ${backend}`, async () => {
    const replay = replaying([key]);
    const { fixture, builds, build } = await sources();
    const generated = await play(() => open(builds), build);
    replay(generated.steps, key);
    replay.done();
    // `wait 20 s` between the two lines: the second shows past 20,000 ms of scene time, and the session ends there.
    assert.deepEqual(
      generated.steps.map(({ label, held }) => [
        label,
        held!.state.status,
        held!.transcriptEntries.map((entry) => entry.text),
      ]),
      [
        ["first start 1", "waiting", ["before"]],
        ["second restoreKept 1", "waiting", ["before"]],
        ["second continue 1", "waiting", ["before"]],
        ["second observeTime 1", "waiting", ["before"]],
        ["second observeTime 2", "waiting", ["before"]],
        ["second observeTime 3", "halted", ["before", "after"]],
      ],
    );
    // The kept session holds the build's identity and its plan's revision in the plan's place, and its save in the
    // snapshot's.
    const { planSha256, generator, runtimeAbi } = fixture.table;
    assert.equal(
      generated.keep.planJson,
      JSON.stringify({
        plan: `sha256:${String(planSha256)}`,
        planVersion: INSTRUCTION_PLAN_VERSION,
        generator,
        runtimeAbi,
      }),
    );
    assert.ok(generated.keep.snapshotJson.startsWith('{"format":'));
    assert.match(generated.keep.snapshotJson, /"code":\{"plan":"sha256:/u);
  });
}

/** How the player answers the action `actionId` of `session`: the op and arguments a control of the Playroom sends. */
type Answer = (
  recorder: Recorder,
  session: PlayerSession,
  actionId: number,
) => Promise<{ readonly kind: string } | null>;

const typed =
  (text: string): Answer =>
  (recorder, session, actionId) =>
    recorder.request(session, "submitComposer", { actionId, text, input: "enter" });

/**
 * `ask-play`'s actions in order, each with the kind it is (an ask's UI, or a reading time) and its answer; the play is
 * kept and reloaded at the choice (`KEPT_AT`).
 */
const ASK_PLAY: readonly (readonly [kind: string, answer: Answer])[] = [
  [
    "chatPacingGate",
    (recorder, session, actionId) => recorder.request(session, "skipPacing", { actionId }),
  ],
  [
    "button",
    (recorder, session, actionId) =>
      recorder.request(session, "activateButton", { actionId, input: "button" }),
  ],
  [
    "button",
    (recorder, session, actionId) =>
      recorder.request(session, "activateButton", { actionId, input: "button" }),
  ],
  [
    "popup",
    (recorder, session, actionId) =>
      recorder.request(session, "closePopup", { actionId, input: "button" }),
  ],
  [
    "popup",
    (recorder, session, actionId) =>
      recorder.request(session, "closePopup", { actionId, input: "button" }),
  ],
  [
    "popup",
    (recorder, session, actionId) =>
      recorder.request(session, "closePopup", { actionId, input: "button" }),
  ],
  ["text", typed("Ada")],
  ["number", typed("7")],
  [
    "choice",
    (recorder, session, actionId) =>
      recorder.request(session, "selectChoice", {
        actionId,
        optionId: choiceOptionId(actionId, 1),
        input: "button",
      }),
  ],
  ["temporal", typed("2026-11-18")],
  ["temporal", typed("14:30")],
  ["temporal", typed("2026-11-18T14:30")],
  ["password", typed("hunter2")],
];
const KEPT_AT = 8;

/** The action `session` waits for: its ask's UI kind or its reading time, and its ID. */
function waitingFor(session: PlayerSession): { readonly kind: string; readonly actionId: number } {
  const ask = activePlayerRuntimeInteraction(session.state);
  if (ask !== null) return { kind: ask.ui.kind, actionId: ask.actionId };
  const gate = playerRuntimePacingGate(session);
  if (gate !== null) return { kind: gate.kind, actionId: gate.actionId };
  assert.fail(`the session waits for no ask or reading time: ${session.state.status}`);
}

/** An op the Playroom sends for the session it plays: its outcome, which the play's witnesses read. */
type Step = (recorder: Recorder, session: PlayerSession) => ReturnType<Answer>;

/**
 * The play on `source`, started with the host data `options`: `before` sent in order; the keep there; the connection
 * ended and a fresh one opened, `prepare` again, `restoreKept`, Continue, a keep again (`rekept`); `after` sent, to the
 * session's end, `ended`. Its steps, each step's outcome of `before` and `after`, the keeps, and the last publication.
 */
async function playSteps(
  open: () => Promise<PlayerBridge>,
  source: PrepareSource,
  options: Record<string, unknown>,
  before: readonly Step[],
  after: readonly Step[],
  ended: "halted" | "failed" = "halted",
) {
  const steps: Capture[] = [];
  const outcomes: Awaited<ReturnType<Step>>[] = [];
  const send = async (recorder: Recorder, session: PlayerSession, sent: readonly Step[]) => {
    for (const step of sent) outcomes.push(await step(recorder, recorder.bridge.latest(session)!));
  };
  const first = await open();
  let keep: Extract<KeepCapture, { readonly kind: "captured" }>;
  let events: readonly PlayerEvent[];
  try {
    const plan = await prepared(first, source);
    const recorder = new Recorder(first, "first", steps);
    const started = await recorder.start(plan, options);
    await send(recorder, started, before);
    const captured = await first.read(first.latest(started)!, "captureKeep", { plan });
    if (captured.kind !== "captured") assert.fail(`the keep gave ${captured.kind}`);
    keep = captured;
    events = first.latest(started)!.events.slice(0, keep.eventsThrough);
  } finally {
    first.client.terminate();
  }
  const second = await open();
  try {
    const plan = await prepared(second, source);
    const recorder = new Recorder(second, "second", steps);
    const restored = await recorder.restore(plan, keep, events);
    if (restored === "ended") assert.fail("the restore gave ended");
    // Continue's run binding, outside the paired steps: it publishes nothing.
    await second.request(restored, "beginRecording", null);
    await recorder.request(restored, "continue", {
      capture: { wallClockMs: 5_000, temporalContext: TEMPORAL },
    });
    const again = await second.read(second.latest(restored)!, "captureKeep", { plan });
    if (again.kind !== "captured") assert.fail(`the second keep gave ${again.kind}`);
    await send(recorder, restored, after);
    assert.equal(second.latest(restored)!.state.status, ended);
    return { steps, outcomes, keep, rekept: again, end: second.latest(restored)! };
  } finally {
    second.client.terminate();
  }
}

/** What the readers gave at each step. */
const shownAt = (steps: readonly Capture[]) => steps.map((step) => step.read!);

/** `answers` as a play's steps, each sent to the action of the kind it answers. */
const askSteps = (answers: typeof ASK_PLAY): Step[] =>
  answers.map(([kind, answer]) => (recorder, session) => {
    const waiting = waitingFor(session);
    assert.equal(waiting.kind, kind);
    return answer(recorder, session, waiting.actionId);
  });

for (const [backend, open] of [
  ["in-process", generatedInProcess],
  ["a Node Worker", onWorker],
] as const) {
  const [key] = cases(`ask-play/${backendKey(backend)}`);
  test(`a session of generated code shows each ask with a static UI and a reading time, takes the Playroom's answers and skip, and is kept and continued at an ask, ${backend}`, async () => {
    const replay = replaying([key]);
    const { builds, build } = await sources("ask-play");
    // Kept at the choice, as at each newly presented ask.
    const generated = await playSteps(
      () => open(builds),
      build,
      {},
      askSteps(ASK_PLAY.slice(0, KEPT_AT)),
      askSteps(ASK_PLAY.slice(KEPT_AT)),
    );
    replay(generated.steps, key);
    replay.done();
    // Each typed ask shows the prompt the source gives it as it is presented.
    assert.deepEqual(
      generated.steps.flatMap(({ read, held }) =>
        read?.foreground?.kind.startsWith("ask-") === true
          ? [[read.foreground.kind, held!.transcriptEntries.at(-1)?.text]]
          : [],
      ),
      [
        ["ask-text", "Name?"],
        ["ask-number", "How many?"],
        ["ask-date", "When?"],
        ["ask-time", "What time?"],
        ["ask-datetime", "When exactly?"],
        ["ask-password", "Secret?"],
      ],
    );
    for (const outcome of generated.outcomes) assert.equal(outcome?.kind, "completed");
    // Each ask reached the Playroom's components, and the two values read back are the answers given.
    assert.deepEqual(
      shownAt(generated.steps).flatMap(({ foreground }) =>
        foreground === null ? [] : [foreground.kind],
      ),
      [
        "show-button",
        "show-button",
        "popup",
        "popup",
        "popup",
        "ask-text",
        "ask-number",
        // Presented, restored, and continued.
        "choose",
        "choose",
        "choose",
        "ask-date",
        "ask-time",
        "ask-datetime",
        "ask-password",
      ],
    );
    assert.deepEqual(
      generated.end.transcriptEntries.slice(-2).map((entry) => entry.text),
      ["Ada", "right"],
    );
  });
}

/** A press on the waiting form's field `fieldId`. */
const stepTo =
  (fieldId: string): Answer =>
  (recorder, session, actionId) =>
    recorder.request(session, "stepFormField", { actionId, fieldId, draft: null });

/** The composer's `text` for the waiting form's field `fieldId`, not committed. */
const draftAt =
  (fieldId: string, text: string): Answer =>
  (recorder, session, actionId) =>
    recorder.request(session, "draftForm", { actionId, fieldId, text });

/** An op on the waiting ask that takes its action's ID alone, or with the control's `input`. */
const onAsk =
  (op: "clearFormField" | "dismissFormField"): Answer =>
  (recorder, session, actionId) =>
    recorder.request(session, op, { actionId });
const pressed =
  (op: "cancelForm" | "skipImage" | "closeExport"): Answer =>
  (recorder, session, actionId) =>
    recorder.request(session, op, { actionId, input: "button" });

/** The image `photo:1` sent as the answer, held by the Playroom when `held`. */
const image =
  (held: boolean): Answer =>
  (recorder, session, actionId) =>
    recorder.request(session, "answerImage", {
      actionId,
      reference: "photo:1",
      held: held ? [{ reference: "photo:1", kind: "image" }] : [],
      input: "button",
    });

/**
 * `ask-form-play`'s actions in order, each answered through the Playroom's own control: the first form's fields stepped,
 * drafted, kept with a draft (`FORM_KEPT_AT`), committed in the composer, cleared, dismissed, and submitted with the
 * open field's text; the second form cancelled; an image refused without held media and taken with it; one skipped; the export closed.
 */
const ASK_FORM_PLAY: readonly (readonly [kind: string, answer: Answer])[] = [
  ["form", stepTo("enabled")],
  ["form", stepTo("level")],
  ["form", stepTo("name")],
  ["form", draftAt("name", "Ad")],
  ["form", typed("Ada")],
  ["form", stepTo("name")],
  ["form", onAsk("clearFormField")],
  ["form", stepTo("name")],
  ["form", onAsk("dismissFormField")],
  ["form", stepTo("name")],
  [
    "form",
    (recorder, session, actionId) =>
      recorder.request(session, "submitForm", { actionId, draft: "Bea", input: "button" }),
  ],
  ["form", pressed("cancelForm")],
  ["image", image(false)],
  ["image", image(true)],
  ["image", pressed("skipImage")],
  ["export", pressed("closeExport")],
];
const FORM_KEPT_AT = 4;

const [FORM_CASE] = cases("ask-form-play/worker");
test("a session of generated code on a Node Worker takes the Playroom's form edits, image answers and skips and an export's close, kept and continued with a form's draft", async () => {
  const replay = replaying([FORM_CASE]);
  const { builds, build } = await sources("ask-form-play");
  const generated = await playSteps(
    () => onWorker(builds),
    build,
    {},
    askSteps(ASK_FORM_PLAY.slice(0, FORM_KEPT_AT)),
    askSteps(ASK_FORM_PLAY.slice(FORM_KEPT_AT)),
  );
  replay(generated.steps, FORM_CASE);
  replay.done();
  // Restored, the form still edits `name` with the draft sent before the keep.
  const restored = generated.steps.find(({ label }) => label === "second restoreKept 1")!.held!;
  const { foregroundAction } = restored.state;
  assert.deepEqual(
    foregroundAction?.kind === "interaction" ? foregroundAction.form?.editor : undefined,
    { fieldId: "name", text: "Ad" },
  );
  // An image the Playroom does not hold is refused; every other control's op is taken.
  const unheld = 12;
  assert.equal(generated.outcomes[unheld]?.kind, "invalidPayload");
  assert.ok(
    generated.outcomes.every(
      (outcome, index) =>
        index === unheld || outcome?.kind === "updated" || outcome?.kind === "completed",
    ),
    JSON.stringify(generated.outcomes.map((outcome) => outcome?.kind)),
  );
  // Submit takes the open field's text, which no edit sent.
  const submitted = generated.outcomes[10];
  assert.ok(submitted && "settlement" in submitted && isRecord(submitted.settlement));
  assert.equal(submitted.settlement.transcriptText, "✓ enabled, level: Low, name: Bea");
});

/** A medium's load report, as the page sends it once its element loaded or failed. */
const loadReport =
  (mediaId: number, report: MediaLoadReport): Step =>
  (recorder, session) =>
    recorder.request(session, "reportMediaLoad", { mediaId, report });

/** An observation at `atMs` with the progress medium `mediaId` played in its first segment. */
const progress =
  (atMs: number, mediaId: number, progressMs: number): Step =>
  async (recorder, session) =>
    await recorder.request(session, "observeTime", {
      atMs,
      media: [{ mediaId, segment: 1, progressMs }],
    });

const [MEDIA_CASE] = cases("media-start");
test("a session of generated code plays audio and video from the Playroom's load reports and progress, and is kept and continued at a blocking play", async () => {
  const replay = replaying([MEDIA_CASE]);
  const { builds, build } = await sources("media-start");
  // Kept while the bell plays; after the restore its load, its progress in two observations, then the videos' loads.
  const generated = await playSteps(
    () => generatedInProcess(builds),
    build,
    {},
    [loadReport(1, { kind: "loaded", durationMs: 5_000 })],
    [
      loadReport(2, { kind: "loaded", durationMs: 1_000 }),
      progress(5_500, 2, 500),
      progress(6_500, 2, 1_500),
      loadReport(4, { kind: "loaded", durationMs: 2_000 }),
      loadReport(5, { kind: "failed" }),
    ],
  );
  replay(generated.steps, MEDIA_CASE);
  replay.done();
  // Start waits for the music (medium 1) to load; once loaded, the blocking bell (medium 2) holds the session until it
  // ends, kept and restored there.
  assert.deepEqual(
    generated.steps.slice(0, 4).map(({ label, held }) => {
      const action = held!.state.foregroundAction;
      return [label, action?.kind === "mediaPlayback" ? [action.mediaId, action.until] : null];
    }),
    [
      ["first start 1", [1, "loaded"]],
      ["first reportMediaLoad 1", [2, "ended"]],
      ["second restoreKept 1", [2, "ended"]],
      ["second continue 1", [2, "ended"]],
    ],
  );
  // The music's state and duration (5,000 ms reported), the empty play's duration, and each video's handle as it
  // reads when printed, stopped, as V30 shows a media handle and a duration.
  assert.deepEqual(
    generated.end.transcriptEntries.map((entry) => entry.text),
    ["running", "5 seconds", "null", '<media "film.mp4", stopped>', '<media "next.mp4", stopped>'],
  );
  // Each report was taken and each observation made; the play's end is `playSteps`' own check.
  assert.deepEqual(
    generated.outcomes.map((outcome) => outcome?.kind),
    ["accepted", "accepted", "observed", "observed", "accepted", "accepted"],
  );
});

/** An outside edit of the stored value `key`; `value` may be one no storage holds, which the engine refuses. */
const edit =
  (key: string, value: unknown): Step =>
  (recorder, session) =>
    recorder.request(session, "applyStorageEdit", { key, value: asMalformed(value) });

/** The field `key` of a kept session's text as JSON, wherever its engine's format puts it: the first found. */
function keptField(json: string, key: string): string | undefined {
  const find = (value: unknown): string | undefined => {
    if (Array.isArray(value)) return value.map(find).find((found) => found !== undefined);
    if (!isRecord(value)) return undefined;
    if (Object.hasOwn(value, key)) return JSON.stringify(value[key]);
    return Object.values(value)
      .map(find)
      .find((found) => found !== undefined);
  };
  return find(JSON.parse(json));
}

const [STORAGE_CASE] = cases("storage-default-waits");
test("a session of generated code starts with stored values, takes outside edits and acknowledges its persistent write, kept and restored at an ask", async () => {
  const replay = replaying([STORAGE_CASE]);
  const { builds, build } = await sources("storage-default-waits");
  // `level` is not stored, so its default asks. `kept` is stored and nothing touches it; `other` is edited at the ask.
  const options = {
    scriptStorage: [
      { key: "kept", value: 3 },
      { key: "other", value: 9 },
    ],
    persistentScriptStorage: true,
  };
  // At the ask: an edit the session takes, and one whose value no storage holds.
  const before = [edit("other", 11), edit("other", { kind: "unknown" })];
  const after: Step[] = [
    (recorder, session) => typed("7")(recorder, session, waitingFor(session).actionId),
    // `save level` waits for the host's write, which an edit does not pass.
    edit("other", 12),
    (recorder, session) =>
      recorder.request(session, "completeStorageWrite", {
        actionId: pendingPlayerRuntimeStorageWrite(session.state)!.actionId,
        stored: true,
      }),
  ];
  const generated = await playSteps(
    () => generatedInProcess(builds),
    build,
    options,
    before,
    after,
  );
  replay(generated.steps, STORAGE_CASE);
  replay.done();
  assert.deepEqual(
    generated.outcomes.map((outcome) => outcome?.kind),
    ["applied", "invalidEdit", "completed", "storageWritePending", "completed"],
  );
  // The kept session holds the stored value the Start gave and the edit, which the restored session reads and keeps
  // again.
  for (const kept of [generated.keep, generated.rekept])
    assert.deepEqual(JSON.parse(keptField(kept.snapshotJson, "scriptStorage") ?? "null"), [
      { key: "kept", value: 3 },
      { key: "other", value: 11 },
    ]);
  assert.deepEqual(
    generated.end.transcriptEntries.slice(-2).map((entry) => entry.text),
    ["7", "11"],
  );
});

/** A capture's answer: the photo `reference`, which the Playroom holds when `held`. */
const photo =
  (reference: string, held: boolean): Step =>
  (recorder, session) =>
    recorder.request(session, "answerCapture", {
      actionId: activePlayerRuntimeCapture(session.state)!.actionId,
      answer: { kind: "captured", reference },
      held: held ? [{ reference, kind: "image" }] : null,
    });

const [CAPTURE_CASE] = cases("capture");
test("a session of generated code that starts with a stored file takes the Playroom's photos, kept and restored at a capture", async () => {
  const replay = replaying([CAPTURE_CASE]);
  const { builds, build } = await sources("capture");
  const options = { storedFiles: ["photo:0"] };
  // A photo the Playroom does not vouch for is refused; held, it is taken. The tagged photo, then the third capture.
  const before = [photo("photo:1", false), photo("photo:1", true), photo("photo:2", true)];
  const after: Step[] = [
    (recorder, session) =>
      recorder.request(session, "answerCapture", {
        actionId: activePlayerRuntimeCapture(session.state)!.actionId,
        answer: { kind: "unavailable", reason: "denied" },
        held: null,
      }),
  ];
  const generated = await playSteps(
    () => generatedInProcess(builds),
    build,
    options,
    before,
    after,
  );
  replay(generated.steps, CAPTURE_CASE);
  replay.done();
  assert.deepEqual(
    generated.outcomes.map((outcome) => outcome?.kind),
    ["invalidPayload", "completed", "completed", "completed"],
  );
  // The kept session holds the stored file, both photos, and the tagged photo as a captured image; restored, it keeps
  // them again. The tags are `takePhoto(tags: ["bedroom", "punishment: 4"])`'s.
  const tags = [
    { name: "bedroom", value: null },
    { name: "punishment", value: 4 },
  ];
  for (const { snapshotJson } of [generated.keep, generated.rekept]) {
    const field = (key: string) => JSON.parse(keptField(snapshotJson, key) ?? "null");
    assert.deepEqual(field("storedFiles"), ["photo:0", "photo:1", "photo:2"]);
    assert.deepEqual(field("capturedImages"), [{ reference: "photo:2", tags }]);
  }
  // `say a` says the first photo taken.
  assert.deepEqual(
    generated.end.transcriptEntries.map((entry) => entry.text),
    ["photo:1"],
  );
});

/** The bytes the Playroom answers a file read with: a PNG's start, standard Base64. */
const PNG = "iVBORw0KGgoAAAANSUhEUg==";

/**
 * The Playroom's answer to the file conversion or lock step waiting, as its services give it: each file it makes a
 * reference no answer used, vouched for unless `held` is false; a dialog submitted; a file it locked opened.
 */
const resource =
  (held = true): Step =>
  (recorder, session) => {
    const vouched = (made: readonly string[]) =>
      held ? heldMedia({ holds: () => true }, made) : null;
    const file = activePlayerRuntimeFileStore(session.state);
    if (file !== null) {
      const { actionId, operation, references } = file;
      const made =
        operation === "store" ? file.files.map((_, index) => `file:${actionId}-${index}`) : [];
      const answer: PlayerFileStoreAnswer =
        operation === "store"
          ? { kind: "stored", references: made }
          : operation === "read"
            ? { kind: "read", files: references.map(() => PNG) }
            : { kind: "hashed", hashes: references.map(() => "0".repeat(64)) };
      return recorder.request(session, "answerFileStore", {
        actionId,
        answer,
        held: vouched(made),
      });
    }
    const lock = activePlayerRuntimeLock(session.state);
    assert.ok(lock !== null, `no file conversion or lock waits: ${session.state.status}`);
    const { actionId, call, phase, value } = lock;
    const made = `file:${actionId}-0`;
    const answer: PlayerLockAnswer =
      phase === "ask"
        ? { kind: "submitted" }
        : call === "encryptText"
          ? { kind: "locked", text: Buffer.from(value).toString("base64") }
          : call === "encryptFile"
            ? { kind: "locked", file: made }
            : { kind: "opened", file: made, type: "image/png" };
    return recorder.request(session, "answerLock", {
      actionId,
      answer,
      held: vouched("file" in answer ? [made] : []),
    });
  };

/** What waits in a kept session's text: its kind, and a file conversion's operation or a lock's call and phase. */
function keptWaiting(json: string): readonly unknown[] {
  const action = JSON.parse(keptField(json, "foregroundAction") ?? "null");
  return [action?.kind, action?.operation ?? action?.call, action?.phase];
}

/**
 * The play of fixture `name`, a record case, with the Playroom's file conversion and lock answers, `before` and `after`
 * its keep, replayed: its outcomes, each kept session's stored files and waiting action, and its last transcript.
 */
async function playResources(name: string, before: readonly Step[], after: readonly Step[]) {
  const replay = replaying([name]);
  const { builds, build } = await sources(name);
  const generated = await playSteps(() => generatedInProcess(builds), build, {}, before, after);
  replay(generated.steps, name);
  replay.done();
  const kept = [generated.keep, generated.rekept].map(({ snapshotJson }) => [
    JSON.parse(keptField(snapshotJson, "storedFiles") ?? "null"),
    keptWaiting(snapshotJson),
  ]);
  return {
    outcomes: generated.outcomes.map((outcome) => outcome?.kind),
    kept,
    transcript: generated.end.transcriptEntries.map((entry) => entry.text),
  };
}

cases("file-roundtrip", "lock-file");
test("a session of generated code converts files, its stores vouched for by the Playroom, kept and restored at a file conversion", async () => {
  // A store the Playroom does not vouch for is refused; vouched for, it is taken. Kept at the hash.
  const played = await playResources(
    "file-roundtrip",
    [resource(false), resource()],
    [resource(), resource(), resource(), resource()],
  );
  assert.deepEqual(played.outcomes, [
    "invalidPayload",
    ...Array.from({ length: 5 }, () => "completed"),
  ]);
  for (const kept of played.kept)
    assert.deepEqual(kept, [["file:1-0"], ["fileStore", "hash", undefined]]);
  // The hash and the read the Playroom gave, and the stores of `toJson`'s and `fromJson`'s files.
  assert.deepEqual(played.transcript, [
    "0".repeat(64),
    PNG,
    `["data:image/png;base64,${PNG}","x","data:image/png;base64,${PNG}"]`,
    '["file:5-0", "file:5-0", 1]',
  ]);
});

test("a session of generated code locks and opens a file and locks text through the Playroom's answers, kept and restored at a lock's dialog", async () => {
  // The first password field submitted, the file it locks not vouched for and refused, then vouched for. Kept at the
  // text's dialog; then the opening's password field, and the file it opens.
  const played = await playResources(
    "lock-file",
    [resource(), resource(), resource(false), resource()],
    [resource(), resource(), resource(), resource()],
  );
  assert.deepEqual(played.outcomes, [
    "completed",
    "completed",
    "invalidPayload",
    ...Array.from({ length: 5 }, () => "completed"),
  ]);
  for (const kept of played.kept)
    assert.deepEqual(kept, [
      ["file:1-0", "file:3-0"],
      ["lock", "encryptText", "ask"],
    ]);
  assert.deepEqual(played.transcript, ["Choose", "Password", "cGljaw==", "file:7-0"]);
});

const [TIMER_CASE] = cases("timer-bridge");
test("a labelled blocking timer over a range is kept, restored and shown", async () => {
  const replay = replaying([TIMER_CASE]);
  const { builds, build } = await sources("timer-bridge");
  // Past the timer's deadline (1 to 3 s), then past the session's end.
  const ticksMs = [3_500, 10_000];
  const generated = await play(() => generatedInProcess(builds), build, ticksMs);
  replay(generated.steps, TIMER_CASE);
  replay.done();
  // `(1..=3) s`: one deadline within the range, kept and restored as it was drawn; past it the session has ended.
  const deadlines = generated.steps.slice(0, 3).map(({ held }) => {
    const action = held!.state.foregroundAction;
    return action?.kind === "delay" ? action.deadlineMs : null;
  });
  assert.ok(
    deadlines.every((ms) => ms === deadlines[0] && ms !== null && ms >= 1_000 && ms <= 3_000),
    JSON.stringify(deadlines),
  );
  assert.equal(generated.steps[3]!.held!.state.status, "halted");
  // Kept, restored and continued at the mystery timer, which shows its label.
  const shown = shownAt(generated.steps).map(({ timers }) =>
    timers.map((timer) => `${timer.kind} ${timer.name ?? ""}`.trim()),
  );
  assert.deepEqual(
    shown,
    [["mystery Hold"], ["mystery Hold"], ["mystery Hold"], [], []],
    "timer-bridge: each step's timers",
  );
});

/**
 * `timer-block-bridge` played, its call view turned on after Start and after each restore when `calls`: Start, which
 * stops inside the 0 s timer's block with nothing parked below it; scene time at 3.5 s (inside the later block, which
 * parks the wait below it) and 6 s (past the end). Each stop inside a block also kept and restored on a second
 * connection. Its steps.
 */
async function playBlock(open: () => Promise<PlayerBridge>, source: PrepareSource, calls: boolean) {
  const steps: Capture[] = [];
  const live = await open();
  const again = await open();
  try {
    const plan = await prepared(live, source);
    const planAgain = await prepared(again, source);
    const recorder = new Recorder(live, "live", steps);
    const restorer = new Recorder(again, "again", steps);
    const kept = async (session: PlayerSession) => {
      const keep = await live.read(session, "captureKeep", { plan });
      if (keep.kind !== "captured") assert.fail(`the keep gave ${keep.kind}`);
      const events = session.events.slice(0, keep.eventsThrough);
      const back = await restorer.restore(planAgain, keep, events);
      if (back === "ended") assert.fail("the restore gave ended");
      if (calls) await restorer.viewCalls(back);
    };
    const session = await recorder.start(plan);
    if (calls) await recorder.viewCalls(session);
    await kept(live.latest(session)!);
    await recorder.request(session, "observeTime", { atMs: 3_500, media: [] }, "view");
    await kept(live.latest(session)!);
    await recorder.request(session, "observeTime", { atMs: 6_000, media: [] }, "view");
    assert.equal(live.latest(session)!.state.status, "halted");
    return steps;
  } finally {
    live.client.terminate();
    again.client.terminate();
  }
}

/** Where a state shows a waiting action: in the foreground, or parked by the running block. */
type WaitingField = "foregroundAction" | "suspendedAction";
const waitingIn = (state: PlayerCriticalState, field: WaitingField) =>
  field === "foregroundAction"
    ? state.foregroundAction
    : (state.interruptions[0]?.suspendedAction ?? null);

/** Each step's label, and its store's calls as their interruptions and the kinds of `fields`' actions of its state. */
const stopsAt = (steps: readonly Capture[], ...fields: readonly WaitingField[]) =>
  steps.map(({ label, held }) => [
    label,
    held!.callView?.calls.map((call) => call.interruption) ?? null,
    ...fields.map((field) => waitingIn(held!.state, field)?.kind ?? null),
  ]);

for (const [backend, open] of [
  ["in-process", generatedInProcess],
  ["a Node Worker", onWorker],
] as const)
  for (const calls of [false, true]) {
    const [key] = cases(`timer-block-bridge/${backendKey(backend)}/calls-${calls ? "on" : "off"}`);
    test(`a timer's block shows the wait it parks, and its call with the call view on, also kept and restored while it runs, ${backend}, the call view ${calls ? "on" : "off"}`, async () => {
      const replay = replaying([key]);
      const { builds, build } = await sources("timer-block-bridge");
      const generated = await playBlock(() => open(builds), build, calls);
      replay(generated, key);
      replay.done();
      // The 0 s block's `wait 1 s` ends at 1 s; main's `wait 3 s` then runs to 4 s, and the 2 s timer's block, started
      // at 3 s, waits to 4 s over it: live and restored alike.
      const deadline = (action: PlayerCriticalState["foregroundAction"]) =>
        action?.kind === "delay" ? action.deadlineMs : null;
      assert.deepEqual(
        generated.flatMap(({ label, held, op }) =>
          op === "viewCalls"
            ? []
            : [
                [
                  label,
                  deadline(held!.state.foregroundAction),
                  deadline(waitingIn(held!.state, "suspendedAction")),
                ],
              ],
        ),
        [
          ["live start 1", 1_000, null],
          ["again restoreKept 1", 1_000, null],
          ["live observeTime 1", 4_000, 4_000],
          ["again restoreKept 2", 4_000, 4_000],
          ["live observeTime 2", null, null],
        ],
      );
      // Inside each block, live and restored: the first over nothing parked, the second over the parked wait; then the
      // end. A Start's and a restore's own publication with the call view off, then the call view turned on.
      assert.deepEqual(
        stopsAt(generated, "suspendedAction"),
        calls
          ? [
              ["live start 1", null, null],
              ["live viewCalls 1", ["timer"], null],
              ["again restoreKept 1", null, null],
              ["again viewCalls 1", ["timer"], null],
              ["live observeTime 1", ["timer"], "delay"],
              ["again restoreKept 2", null, "delay"],
              ["again viewCalls 2", ["timer"], "delay"],
              ["live observeTime 2", [], null],
            ]
          : [
              ["live start 1", null, null],
              ["again restoreKept 1", null, null],
              ["live observeTime 1", null, "delay"],
              ["again restoreKept 2", null, "delay"],
              ["live observeTime 2", null, null],
            ],
        "timer-block-bridge: each step's calls and parked action",
      );
    });
  }

/**
 * `block-write-settled`, its call view turned on after Start: its timer falls due at 1 s while the write waits, and
 * the write's acknowledgement starts the block over nothing parked. Its steps.
 */
async function playSettledWrite(open: () => Promise<PlayerBridge>, source: PrepareSource) {
  const steps: Capture[] = [];
  const bridge = await open();
  try {
    const recorder = new Recorder(bridge, "live", steps);
    const session = await recorder.start(await prepared(bridge, source), {
      persistentScriptStorage: true,
    });
    await recorder.viewCalls(session);
    await recorder.request(session, "observeTime", { atMs: 1_000, media: [] }, "view");
    const write = pendingPlayerRuntimeStorageWrite(bridge.latest(session)!.state);
    assert.ok(write !== null);
    await recorder.request(
      session,
      "completeStorageWrite",
      { actionId: write.actionId, stored: true },
      "view",
    );
    return steps;
  } finally {
    bridge.client.terminate();
  }
}

for (const [backend, open] of [
  ["in-process", generatedInProcess],
  ["a Node Worker", onWorker],
] as const) {
  const [key] = cases(`block-write-settled/${backendKey(backend)}`);
  test(`a block a write's acknowledgement starts shows its call in that publication, the call view on, ${backend}`, async () => {
    const replay = replaying([key]);
    const { builds, build } = await sources("block-write-settled");
    const generated = await playSettledWrite(() => open(builds), build);
    replay(generated, key);
    replay.done();
    // The write waits at Start and once the timer fell due, which queues its block; acknowledged, the block runs its
    // wait over nothing parked.
    assert.deepEqual(
      stopsAt(generated, "foregroundAction", "suspendedAction").map((stop, index) => [
        ...stop,
        generated[index]!.held!.state.queuedBlocks,
      ]),
      [
        ["live start 1", null, "storageWrite", null, 0],
        ["live viewCalls 1", [], "storageWrite", null, 0],
        ["live observeTime 1", [], "storageWrite", null, 1],
        ["live completeStorageWrite 1", ["timer"], "delay", null, 0],
      ],
      "block-write-settled: each step's calls, foreground and parked action, and queued blocks",
    );
  });
}

/*
 * Permanent buttons (#3036): a press reaches the session of generated code through the Playroom's op. In-process, each
 * fixture's steps (`ButtonPlay`) are played plain on one connection, then kept, ended, restored on a fresh one and
 * continued at each of its declared stops (`keptAt`); on a Node Worker, once, after the first accepted press. Each play
 * replays its record case.
 */

/** The scene time `atMs` observed by the clock's op, or with `observeInput` as the Playroom observes an input. */
const observe =
  (atMs: number, op: "observeTime" | "observeInput" = "observeTime"): Step =>
  (recorder, session) =>
    recorder.request(session, op, { atMs, media: [] });
const press =
  (buttonId: number): Step =>
  (recorder, session) =>
    recorder.request(session, "pressPermanentButton", { buttonId });
const reply =
  (text: string): Step =>
  (recorder, session) =>
    typed(text)(recorder, session, waitingFor(session).actionId);
const skipReading: Step = (recorder, session) =>
  recorder.request(session, "skipPacing", { actionId: waitingFor(session).actionId });
const acknowledgeWrite: Step = (recorder, session) =>
  recorder.request(session, "completeStorageWrite", {
    actionId: pendingPlayerRuntimeStorageWrite(session.state)!.actionId,
    stored: true,
  });

/**
 * A fixture's play: its steps, each with what it gives (its outcome's kind and the state's buttons, `*` busy, `-` for
 * none, then the Playroom's reader where it shows otherwise), its end, the transcript's messages then, and whether
 * it also plays on a Node Worker.
 */
interface ButtonPlay {
  readonly fixture: string;
  /** The record cases' name of a second play of the same fixture. */
  readonly id?: string;
  readonly what: string;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly steps: readonly (readonly [Step, string])[];
  readonly ended?: "failed";
  /** The labels the Playroom shows at Start, in order. */
  readonly labels: readonly string[];
  readonly transcript: readonly string[];
  /**
   * Where the in-process play is also kept and restored, by the number of steps before it: Start's stop, then after
   * each accepted press (`pressed`) that leaves the session waiting, as the script and `steps` give it.
   */
  readonly keptAt: readonly number[];
  readonly worker?: true;
}

const STORAGE = { persistentScriptStorage: true };
const BUTTON_PLAYS: readonly ButtonPlay[] = [
  {
    fixture: "button-press",
    labels: ["Add"],
    what: "a press, a press while its block waits, an unknown and two malformed IDs, and a press after the end",
    steps: [
      [observe(500), "observed 1"],
      [press(1), "pressed 1*"],
      [press(1), "busy 1*"],
      [observe(1600), "observed 1"],
      [press(1), "pressed 1*"],
      [press(9), "unknownButton 1*"],
      [press(0), "invalidPayload 1*"],
      [press(1.5), "invalidPayload 1*"],
      [observe(5500), "observed 1"],
      [observe(9000), "observed -"],
      [press(1), "removedButton -"],
    ],
    transcript: ["shown", "click 1", "after wait 1", "click 2", "after wait 2", "n 2", "removed"],
    keptAt: [0, 2, 5],
    worker: true,
  },
  {
    fixture: "button-same-storage",
    labels: ["Same", "Same"],
    what: "two presses behind a pending storage write, both queued, run on its acknowledgement",
    options: STORAGE,
    steps: [
      [observe(100), "observed 1,2"],
      [press(1), "pressed 1*,2"],
      [press(2), "pressed 1*,2*"],
      [acknowledgeWrite, "completed -"],
    ],
    transcript: ["first", "second", "saved"],
    keptAt: [0, 2, 3],
  },
  {
    fixture: "button-paced",
    labels: ["Same", "Same"],
    what: "a press while a block's reading time waits, and a second button's click queued behind it",
    steps: [
      [observe(100), "observed 1,2"],
      [press(1), "pressed 1*,2"],
      [press(1), "busy 1*,2"],
      [press(2), "pressed 1*,2*"],
      [skipReading, "completed 1,2"],
      [observe(1100), "observed -"],
    ],
    transcript: ["first", "second"],
    keptAt: [0, 2, 4],
  },
  {
    fixture: "button-queue",
    labels: ["B", "A"],
    what: "a block that waits removes a button whose click is queued behind it, and its own",
    steps: [
      [observe(500), "observed 1,2"],
      [press(2), "pressed 1,2*"],
      [observe(1000), "observed 1,2*"],
      [press(1), "pressed 1*,2*"],
      [observe(2000), "observed -"],
      [press(1), "removedButton -"],
      [observe(6000), "observed -"],
    ],
    transcript: ["A start", "after remove"],
    keptAt: [0, 2, 4],
  },
  {
    fixture: "button-label",
    labels: ["Keep", "Cancel", "Jump"],
    what: "a block's goto of a label removes the buttons whose clicks are queued and keeps the persistent one",
    steps: [
      [observe(100), "observed 1,2,3"],
      [press(3), "pressed 1,2,3*"],
      [observe(200), "observed 1,2,3*"],
      [press(2), "pressed 1,2*,3*"],
      [press(1), "pressed 1*,2*,3*"],
      [observe(500), "observed 1"],
      [press(3), "removedButton 1"],
      [observe(2000), "observed -"],
    ],
    transcript: ["kept", "arrived"],
    keptAt: [0, 2, 4, 5],
  },
  {
    fixture: "button-files",
    labels: ["main N", "main P", "side S"],
    what: "a persistent button pressed after a file transfer, the others gone with their files",
    steps: [
      [observe(500), "observed 1,2,3"],
      [press(1), "pressed 1,2,3"],
      [observe(1500), "observed 1,2"],
      [press(3), "removedButton 1,2"],
      [observe(2500), "observed 2"],
      [press(2), "pressed 2"],
      [observe(2600), "observed 2"],
      [press(1), "removedButton 2"],
      [observe(20_000), "observed -"],
    ],
    transcript: ["N ran", "back", "next", "P ran"],
    keptAt: [0, 2, 6],
  },
  {
    fixture: "button-timer",
    labels: ["Later"],
    what: "a press while a timer's block waits, its block run after it",
    steps: [
      [observe(1500), "observed 1"],
      [press(1), "pressed 1*"],
      [observe(2500), "observed 1"],
      [observe(5000), "observed -"],
    ],
    transcript: ["timer start", "timer end", "button ran"],
    keptAt: [0, 2],
  },
  {
    fixture: "button-ask",
    labels: ["Ask"],
    what: "a block that asks while main's ask waits, a second press busy, the answers in order",
    steps: [
      [observe(1000), "observed 1"],
      [press(1), "pressed 1*"],
      [press(1), "busy 1*"],
      [reply("blk"), "completed 1"],
      [reply("main"), "completed -"],
    ],
    transcript: ["Main?", "In block?", "blk", "block got blk", "main", "main got main"],
    keptAt: [0, 2],
  },
  {
    fixture: "button-exit",
    labels: ["Quit"],
    what: "an exit in a block, the button gone with the session",
    steps: [
      [observe(1000), "observed 1"],
      [press(1), "pressed -"],
      [press(1), "removedButton -"],
    ],
    transcript: ["bye"],
    keptAt: [0],
  },
  {
    fixture: "button-fault",
    labels: ["Break"],
    what: "a fault in a block, the failed session's button busy and not shown",
    steps: [
      [observe(500), "observed 1"],
      [press(1), "pressed 1* shown -"],
    ],
    ended: "failed",
    transcript: [],
    keptAt: [0],
  },
];

/** Buttons as `ButtonPlay` writes them. */
const buttonsAs = (buttons: readonly { readonly buttonId: number; readonly busy: boolean }[]) =>
  buttons.map(({ buttonId, busy }) => `${buttonId}${busy ? "*" : ""}`).join(",") || "-";

const logged =
  (step: Step, log: string[], statuses: string[]): Step =>
  async (recorder, session) => {
    const outcome = await step(recorder, session);
    const { state } = recorder.bridge.latest(session)!;
    const held = buttonsAs(state.permanentButtons);
    const shown = buttonsAs(playerRuntimePermanentButtons(state));
    log.push(`${outcome?.kind ?? null} ${held}${shown === held ? "" : ` shown ${shown}`}`);
    statuses.push(state.status);
    return outcome;
  };

async function playPlain(
  open: () => Promise<PlayerBridge>,
  source: PrepareSource,
  options: Record<string, unknown>,
  steps: readonly Step[],
) {
  const captures: Capture[] = [];
  const bridge = await open();
  try {
    const recorder = new Recorder(bridge, "first", captures);
    const started = await recorder.start(await prepared(bridge, source), options);
    for (const step of steps) await step(recorder, bridge.latest(started)!);
    return { steps: captures, end: bridge.latest(started)! };
  } finally {
    bridge.client.terminate();
  }
}

for (const play of BUTTON_PLAYS)
  for (const [backend, open] of [
    ["in-process", generatedInProcess],
    ...(play.worker ? ([["a Node Worker", onWorker]] as const) : []),
  ] as const) {
    const expected = play.steps.map(([, gives]) => gives);
    // On a Node Worker, the reply crossing a real thread: one restore, after the first accepted press.
    const keptAt =
      backend === "in-process"
        ? play.keptAt
        : [expected.findIndex((gives) => gives.startsWith("pressed ")) + 1];
    const caseOf = (keepAt: number | null) =>
      `buttons/${play.id ?? play.fixture}/${backendKey(backend)}/${keepAt === null ? "plain" : `kept-${keepAt}`}`;
    const keys = cases(...(backend === "in-process" ? [caseOf(null)] : []), ...keptAt.map(caseOf));
    test(`${play.fixture}, ${play.what}, through the Playroom's ops, ${backend === "in-process" ? "plain and restored at Start and after accepted presses that leave the session waiting" : "kept and restored after its first accepted press"}, ${backend}`, async () => {
      const replay = replaying(keys);
      const { builds, build } = await sources(play.fixture);
      const options = play.options ?? {};
      const ended = play.ended ?? "halted";
      const runs = async (keepAt: number | null) => {
        const log: string[] = [];
        const statuses: string[] = [];
        const steps = play.steps.map(([step]) => logged(step, log, statuses));
        const run =
          keepAt === null
            ? await playPlain(() => open(builds), build, options, steps)
            : await playSteps(
                () => open(builds),
                build,
                options,
                steps.slice(0, keepAt),
                steps.slice(keepAt),
                ended,
              );
        const label = `${play.fixture} ${keepAt === null ? "plain" : `kept after ${keepAt} steps`}`;
        replay(run.steps, caseOf(keepAt));
        // The labels the source gives its buttons, at Start of every run.
        assert.deepEqual(
          run.steps[0]!.read!.buttons.map((button) => button.label),
          play.labels,
          label,
        );
        assert.deepEqual(log, expected, label);
        assert.equal(run.end.state.status, ended, label);
        assert.deepEqual(
          run.end.transcriptEntries.flatMap((entry) =>
            entry.kind === "message" ? [entry.text] : [],
          ),
          play.transcript,
          label,
        );
        return { ...run, log, statuses };
      };
      if (backend === "in-process") {
        const plain = await runs(null);
        // The declared stops are the plain run's: Start's, then after each accepted press that leaves it waiting.
        assert.deepEqual(
          [
            0,
            ...plain.log.flatMap((gave, index) =>
              gave.startsWith("pressed ") && plain.statuses[index] === "waiting" ? [index + 1] : [],
            ),
          ],
          keptAt,
          `${play.fixture}: its declared stops`,
        );
      }
      for (const keepAt of keptAt) await runs(keepAt);
      replay.done();
    });
  }

// A click behind a storage write that holds the scene, after a later observation, is admitted at its time (#3708); the
// session is kept there and continued on a fresh connection, which observes past a timer due after the click before
// the write is acknowledged. Expected from docs/runtime/TIME-AND-MEDIA.md, Permanent buttons; no record of today's.
for (const [backend, open] of [
  ["in-process", generatedInProcess],
  ["a Node Worker", onWorker],
] as const)
  test(`a click admitted behind a storage write is kept, continued and runs at its time, before a timer due after it, ${backend}`, async () => {
    const script = [
      'showPermanentButton "A" {\n  say "a", instant\n}',
      'showPermanentButton "B" {\n  say "b", instant\n}',
      'let t = timer async 102 ms {\n  say "timer", instant\n}',
      'save 1 as "seen"',
      'say "back", instant',
      "wait 1 s",
      "exit",
    ].join("\n");
    const build = generatedBuildOf(script);
    const id = buildId(build);
    const log: string[] = [];
    const statuses: string[] = [];
    const steps = (sent: readonly Step[]) => sent.map((step) => logged(step, log, statuses));
    const run = await playSteps(
      () => open({ [id]: build }),
      { kind: "package", id },
      STORAGE,
      steps([observe(100), press(1), observe(101, "observeInput"), press(2)]),
      steps([observe(103), acknowledgeWrite, observe(2_000)]),
    );
    assert.deepEqual(log, [
      "observed 1,2",
      "pressed 1*,2",
      "observed 1*,2",
      "pressed 1*,2*",
      "observed 1*,2*",
      "completed 1,2",
      "observed -",
    ]);
    assert.deepEqual(
      run.end.transcriptEntries.flatMap((entry) => (entry.kind === "message" ? [entry.text] : [])),
      ["a", "back", "b", "timer"],
    );
  });

/**
 * A stop of a play: its fixture and Start's host data; for one a running block parks (`parked`), whether a reading time
 * is skipped before the scene time is caught up to 1 s, where the block runs, and its own wait as the source writes it.
 */
interface Stop {
  readonly fixture: string;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly parked?: { readonly skip: boolean; readonly wait: string };
}

/** The reading time `session` waits on, skipped. */
async function skipped(recorder: Recorder, session: PlayerSession): Promise<void> {
  const gate = playerRuntimePacingGate(recorder.bridge.latest(session)!);
  assert.ok(gate !== null);
  await recorder.request(session, "skipPacing", { actionId: gate.actionId });
}

/**
 * For each waiting kind, a stop with its action in the foreground; and for a kind a block parks (`PARKED_KINDS`), one
 * with it parked by a running block.
 */
const WAITING_STOPS: Readonly<Record<string, { readonly waits: Stop; readonly parks?: Stop }>> = {
  delay: {
    waits: { fixture: "wait-say" },
    // The reading time skipped, `block-parks`' block parks the wait after it.
    parks: { fixture: "block-parks", parked: { skip: true, wait: "wait 1500 ms" } },
  },
  chatPacingGate: {
    waits: { fixture: "paced-say" },
    parks: { fixture: "block-parks", parked: { skip: false, wait: "wait 1500 ms" } },
  },
  interaction: {
    waits: { fixture: "ask" },
    parks: { fixture: "block-ask", parked: { skip: false, wait: "wait 500 ms" } },
  },
  mediaPlayback: {
    waits: { fixture: "media-start" },
    parks: { fixture: "media-block-timer", parked: { skip: false, wait: "wait 1 s" } },
  },
  storageWrite: {
    waits: { fixture: "block-write-settled", options: { persistentScriptStorage: true } },
  },
  capture: { waits: { fixture: "capture" } },
  fileStore: { waits: { fixture: "file-roundtrip" } },
  lock: {
    waits: { fixture: "lock-text" },
    parks: { fixture: "block-lock", parked: { skip: false, wait: "wait 500 ms" } },
  },
};

/**
 * The instruction of the wait written `text` alone on its line in the timer block of fixture `name`, found from `plan`
 * by that line and the block's instructions, not from any publication.
 */
function blockWait(plan: InstructionPlan, name: string, text: string): number {
  const source = readFileSync(`tests/helpers/generated-waiting/modules/${name}.tease`, "utf8");
  const line = source.split("\n").findIndex((written) => written.trim() === text);
  const blocks = plan.functions.filter(
    ({ handler, bodySpan }) => handler === "timer" && bodySpan.sl <= line && line <= bodySpan.el,
  );
  assert.equal(blocks.length, 1, `one timer block of ${name} holds ${text}`);
  const { entryInstruction, endInstruction } = blocks[0]!;
  const waits = plan.instructions.flatMap((instruction, index) =>
    index >= entryInstruction &&
    index <= endInstruction &&
    instruction.kind === "wait" &&
    instruction.command === "wait" &&
    instruction.span.sl === line
      ? [index]
      : [],
  );
  assert.equal(waits.length, 1, `one wait instruction at ${text}`);
  return waits[0]!;
}

/** What a viewed restore must show of the publication it was kept at. */
const viewOf = ({ state, facts, callView }: Held | Publication) => ({ state, facts, callView });

/**
 * `stop` played on `source` on a Node Worker, where its publication shows `kind` as the state's `field`, the call view
 * on after Start; kept, restored on a fresh Worker, and its save read and reviewed for an import there. A parked stop's
 * adoption is also held to an ordinary observation of a fresh Start and to its keep's viewed restore; with generated
 * code, each at the block's own wait, `place`. Its steps.
 */
async function stopOn(
  stop: Stop,
  field: WaitingField,
  kind: string,
  source: PrepareSource,
  builds: Readonly<Record<string, PackageBuild>>,
  place: number | null,
) {
  const label = `${kind} as the ${field} of ${stop.fixture} (${source.kind})`;
  const steps: Capture[] = [];
  const { parked } = stop;
  const first = await onWorker(builds);
  let keep: Extract<KeepCapture, { readonly kind: "captured" }>;
  let checkpointJson: string;
  let events: readonly PlayerEvent[];
  let adopted: Publication | null = null;
  // The step the stop is reached at: its label, and with a parked stop, the adoption's.
  let reached: string;
  try {
    const plan = await prepared(first, source);
    const recorder = new Recorder(first, "first", steps);
    const started = await recorder.start(plan, stop.options);
    await recorder.viewCalls(started);
    if (parked !== undefined) {
      if (parked.skip) await skipped(recorder, started);
      await recorder.catchUp(started, 1_000);
      adopted = steps.at(-1)!.view;
      assert.ok(adopted !== null);
    }
    reached = `${label}: ${steps.at(-1)!.label}`;
    const at = first.latest(started)!;
    assert.equal(waitingIn(at.state, field)?.kind, kind, reached);
    if (field === "suspendedAction")
      assert.deepEqual(
        at.callView?.calls.map((call) => call.interruption),
        ["timer"],
        `${reached}: its calls`,
      );
    const captured = await first.read(at, "captureKeep", { plan });
    if (captured.kind !== "captured") assert.fail(`the keep of ${label} gave ${captured.kind}`);
    keep = captured;
    if (adopted !== null)
      assert.deepEqual(
        [keep.revision, keep.eventsThrough],
        [adopted.revision, adopted.eventsThrough],
        `${reached}: kept at the adoption`,
      );
    // The events of the last step's store, as copied then.
    events = steps.at(-1)!.held!.events.slice(0, keep.eventsThrough);
    checkpointJson = (await first.read(at, "captureCheckpoint")).checkpointJson;
  } finally {
    first.client.terminate();
  }
  const second = await onWorker(builds);
  try {
    const plan = await prepared(second, source);
    const recorder = new Recorder(second, "second", steps);
    let observed: Publication | null = null;
    let observedAt = "";
    if (adopted !== null) {
      // A fresh Start played the same way and observed at 1 s publishes what the adoption did, events included: checked
      // before the restore, which takes the adoption's events as given.
      const fresh = await recorder.start(plan, stop.options);
      await recorder.viewCalls(fresh);
      if (parked!.skip) await skipped(recorder, fresh);
      await recorder.request(fresh, "observeTime", { atMs: 1_000, media: [] }, "view");
      observed = steps.at(-1)!.view;
      observedAt = `${label}: ${steps.at(-1)!.label}`;
      assert.ok(observed !== null);
      assert.deepStrictEqual(adopted, observed, `${reached}: adopted as ${observedAt} observed`);
    }
    const back = await recorder.restore(plan, keep, events);
    if (back === "ended") assert.fail(`the restore of ${label} gave ended`);
    const restored = parked === undefined ? back : await recorder.viewCalls(back);
    const restoredAt = `${label}: ${steps.at(-1)!.label}`;
    assert.equal(waitingIn(restored.state, field)?.kind, kind, restoredAt);
    if (field === "suspendedAction")
      assert.deepEqual(
        restored.callView?.calls.map((call) => call.interruption),
        ["timer"],
        `${restoredAt}: its calls`,
      );
    if (adopted !== null && observed !== null) {
      // Restored and viewed, the keep shows the adopted state, facts and calls.
      const viewed = steps.at(-1)!.held!;
      assert.deepStrictEqual(
        viewOf(viewed),
        viewOf(adopted),
        `${reached}: restored as adopted at ${restoredAt}`,
      );
      // Generated code stands at the block's own wait, its await's place, in each.
      if (place !== null)
        for (const [shown, state] of [
          [reached, adopted.state],
          [observedAt, observed.state],
          [restoredAt, viewed.state],
        ] as const)
          assert.equal(
            "place" in state ? state.place : undefined,
            place,
            `${shown}: at the block's wait`,
          );
    }
    const scope = `development-package:${stop.fixture}`;
    const text = await sessionTransferText(
      {
        scope,
        release: null,
        name: null,
        session: { checkpointJson, events },
        entries: [],
        media: [],
      },
      false,
    );
    const read = (await second.client.request("readTransfer", { text })).result;
    if (read.kind !== "session") assert.fail(`the read of ${label} gave ${read.kind}`);
    await second.client.request("reviewTransfer", { ticket: read.ticket, scope, plan });
  } finally {
    second.client.terminate();
  }
  return steps;
}

const waitingCase = (kind: string, field: WaitingField) => `waiting/${kind}/${field}`;

async function throughRunner(
  replay: ReturnType<typeof replaying>,
  stop: Stop,
  field: WaitingField,
  kind: string,
) {
  const { fixture, builds, build } = await sources(stop.fixture);
  // The await of the block's own wait, `2i + 1` of its instruction `i`.
  const place =
    stop.parked === undefined
      ? null
      : 2 * blockWait(fixture.plan, stop.fixture, stop.parked.wait) + 1;
  replay(await stopOn(stop, field, kind, build, builds, place), waitingCase(kind, field));
}

/** The stops of `kind`, which the gate needs: a kind the core admits that no row plays fails it. */
function stopsOf(kind: string) {
  const stops = Object.hasOwn(WAITING_STOPS, kind) ? WAITING_STOPS[kind] : undefined;
  assert.ok(
    stops !== undefined,
    `the core admits ${kind}, which no stop here plays through the runner`,
  );
  return stops;
}

const WAITING_CASES = cases(
  ...ADMITTED_KINDS.map((kind) => waitingCase(kind, "foregroundAction")),
  ...PARKED_KINDS.map((kind) => waitingCase(kind, "suspendedAction")),
);
test("every waiting kind the core admits is published, kept, restored and reviewed for an import through the generated Playroom's runner on a Node Worker, in the foreground and, where a block parks it, parked by a running block", async () => {
  const replay = replaying(WAITING_CASES);
  assert.ok(ADMITTED_KINDS.length > 0);
  for (const kind of ADMITTED_KINDS)
    await throughRunner(replay, stopsOf(kind).waits, "foregroundAction", kind);
  assert.ok(PARKED_KINDS.length > 0);
  for (const kind of PARKED_KINDS) {
    const parks = stopsOf(kind).parks;
    assert.ok(
      parks !== undefined,
      `a block parks ${kind}, which no stop here plays parked through the runner`,
    );
    await throughRunner(replay, parks, "suspendedAction", kind);
  }
  replay.done();
});

async function waiting() {
  const sourced = await sources();
  const bridge = await generatedInProcess(sourced.builds);
  const plan = await prepared(bridge, sourced.build);
  const steps: Capture[] = [];
  const session = await new Recorder(bridge, "first", steps).start(plan);
  return { bridge, plan, session, text: sourced.text, steps };
}

test("a kept session of generated code is not restored as kept with today's plan JSON of its script, nor against a build of another plan of its package, made by one edit of its script", async () => {
  const { bridge, plan, session, text, steps } = await waiting();
  const played = "kept-restored/in-process";
  const [start] = RECORDING?.steps(played) ?? recordOf(RECORDS, played, OMITTED);
  assert.deepEqual(
    steps.map(({ label }) => label),
    [start!.label],
  );
  assert.deepStrictEqual(compared(steps[0]!), start!.value);
  const keep = await bridge.read(session, "captureKeep", { plan });
  if (keep.kind !== "captured") assert.fail(keep.kind);
  // Today's plan JSON of the same script is other code than the build's identity.
  assert.equal(
    await bridge.restoreKept(plan, text, keep.snapshotJson, session.events, NO_MARKS),
    "otherPlan",
  );
  const script = readFileSync(`tests/helpers/generated-waiting/modules/${FIXTURE}.tease`, "utf8");
  const edited = script.replace('say "after"', 'say "after, edited"');
  assert.notEqual(edited, script);
  // The edited plan's own build: the restore is refused by the plan's identity before any module runs.
  const after = await generatedInProcess({
    [FIXTURE]: packageBuild(oneRun(compileValidPlan(edited, FIXTURE_COMPILE_OPTIONS))),
  });
  const editedPlan = await prepared(after, { kind: "package", id: FIXTURE });
  assert.equal(
    await after.restoreKept(
      editedPlan,
      keep.planJson!,
      keep.snapshotJson,
      session.events,
      NO_MARKS,
    ),
    "otherPlan",
  );
});

/** Save `text` with its root activation's binding `name` removed; fails when it binds none of that name. */
function withoutRootBinding(text: string, name: string): string {
  const save: unknown = JSON.parse(text);
  const activation =
    isRecord(save) && isRecord(save.state) && Array.isArray(save.state.activations)
      ? save.state.activations[0]
      : undefined;
  if (!isRecord(activation) || !Array.isArray(activation.bindings))
    assert.fail("The save has no root activation with bindings");
  const kept = activation.bindings.filter(
    (binding: unknown) => !(isRecord(binding) && binding.name === name),
  );
  assert.equal(kept.length, activation.bindings.length - 1, `the save binds '${name}'`);
  activation.bindings = kept;
  return JSON.stringify(save);
}

const [MISSING_CASE] = cases("missing-variable");
test("a kept session of generated code missing a variable its continuation reads is refused before generated code runs", async () => {
  const replay = replaying([MISSING_CASE]);
  // `fault-root`: `let xs = [1, 2]`, a wait, then a read of `xs`. Its module counts the calls of its program factory.
  const fixture = oneRun(waitingPlan("fault-root"));
  const text = fixture.module;
  const counted = text.replace(
    "export default function program(rt) {",
    "export default function program(rt) {\n  globalThis.__b2Programs = (globalThis.__b2Programs ?? 0) + 1;",
  );
  assert.notEqual(counted, text);
  const runs = (): number =>
    Number(Object.getOwnPropertyDescriptor(globalThis, "__b2Programs")?.value ?? 0);
  const builds = {
    "fault-root": {
      plan: serializeValidatedRuntimeJson(fixture.plan),
      table: JSON.stringify(fixture.table),
      module: counted,
    },
  };
  /**
   * `source` started and kept; a reload: a fresh connection with it prepared again, where `edited` restores what it
   * will first, then the unedited save restores. Its steps.
   */
  const play = async (
    source: PrepareSource,
    edited: (
      bridge: PlayerBridge,
      plan: string,
      keep: Extract<KeepCapture, { readonly kind: "captured" }>,
      events: readonly PlayerEvent[],
    ) => Promise<void>,
  ) => {
    const steps: Capture[] = [];
    const first = await generatedInProcess(builds);
    const firstPlan = await prepared(first, source);
    const session = await new Recorder(first, "first", steps).start(firstPlan);
    assert.equal(session.state.foregroundAction?.kind, "delay");
    const keep = await first.read(session, "captureKeep", { plan: firstPlan });
    if (keep.kind !== "captured") assert.fail(keep.kind);
    first.client.terminate();
    const second = await generatedInProcess(builds);
    const plan = await prepared(second, source);
    await edited(second, plan, keep, session.events);
    const restored = await new Recorder(second, "second", steps).restore(
      plan,
      keep,
      session.events,
    );
    if (restored === "ended") assert.fail("the restore gave ended");
    assert.equal(restored.state.foregroundAction?.kind, "delay");
    second.client.terminate();
    return steps;
  };
  const generated = await play(
    { kind: "package", id: "fault-root" },
    async (bridge, plan, keep, events) => {
      const before = runs();
      await assert.rejects(
        bridge.restoreKept(
          plan,
          keep.planJson!,
          withoutRootBinding(keep.snapshotJson, "xs"),
          events,
          NO_MARKS,
        ),
        (error: unknown) =>
          error instanceof BridgeRequestError && error.name === "CheckpointError" && !error.ended,
      );
      assert.equal(runs(), before, "no generated code ran for the refused save");
    },
  );
  replay(generated, MISSING_CASE);
  replay.done();
  // The unedited save restores at `wait 1 s`, its deadline as kept.
  const restored = generated.at(-1)!.held!.state.foregroundAction;
  assert.deepEqual(
    [restored?.kind, restored?.kind === "delay" ? restored.deadlineMs : null],
    ["delay", 1_000],
  );
});

test("a press of a generated session after its stepped catch-up is adopted gives one press", async () => {
  const { builds, build } = await sources("button-press");
  const bridge = await generatedInProcess(builds);
  try {
    const generated = await bridge.start(await prepared(bridge, build), START, true);
    const pressed = () =>
      bridge.latest(generated)!.events.filter((event) => event.kind === "permanentButtonPressed");
    await bridge.request(generated, "beginCatchUp", { targetMs: 700 });
    assert.equal(await bridge.request(generated, "stepCatchUp", { budgetMs: 0 }), "more");
    assert.equal(await bridge.request(generated, "stepCatchUp", { budgetMs: 1000 }), "done");
    assert.deepEqual(await bridge.request(generated, "adoptCatchUp", null), { adopted: true });
    const outcome = await answeringBridge(bridge).request(generated, "pressPermanentButton", {
      buttonId: 1,
    });
    assert.equal(outcome.kind, "pressed");
    assert.equal(pressed().length, 1);
  } finally {
    bridge.client.terminate();
  }
});

test("a Start of generated code on a fresh connection whose random intent holds no control plays", async () => {
  const { build, builds } = await sources();
  const bridge = await generatedInProcess(builds);
  const plan = await prepared(bridge, build);
  const intent = { owner: 1, control: null, resetAt: 0, intent: 1 };
  const session = await bridge.start(plan, START, true, { owner: 1, intent });
  assert.equal(session.state.status, "waiting");
});

test("a Start with a malformed stored value or stored file is refused by the Start's checks, naming the value", async () => {
  const { build, builds } = await sources();
  const bridge = await generatedInProcess(builds);
  /** The engine's refusal of a Start of `plan` with `options`, which the bridge's shape check passes. */
  const refusal = async (plan: string, options: Record<string, unknown>) => {
    const error: unknown = await bridge.start(plan, { ...options, wallClockMs: 0 }, true).then(
      () => assert.fail("the Start was not refused"),
      (thrown: unknown) => thrown,
    );
    if (!(error instanceof BridgeRequestError) || error.kind !== "engine" || error.ended)
      assert.fail(String(error));
    return { name: error.name, message: error.message };
  };
  const plan = await prepared(bridge, build);
  // The Start's checks of its host data (`src/runtime/snapshot/snapshot-construction.ts`) and their words.
  for (const [options, message] of [
    [
      { scriptStorage: [{ key: "k", value: { kind: "unknown" } }] },
      "scriptStorage[0].value.kind is unsupported.",
    ],
    [{ storedFiles: [""] }, "storedFiles must be a list of stored file references."],
  ] as const)
    assert.deepEqual(
      await refusal(plan, options),
      { name: "TypeError", message },
      JSON.stringify(options),
    );
});

test("a build whose table belongs to another plan is refused before its module is imported", async () => {
  const { bundle } = await sources();
  const other = JSON.stringify(oneRun(waitingPlan("wait")).table);
  const bridge = await generatedInProcess({
    other: { ...bundle, table: other },
    // A module that would throw at its import never runs: the table is checked first.
    otherThrowing: { ...bundle, table: other, module: 'throw new Error("imported");' },
  });
  for (const id of ["other", "otherThrowing"])
    await assert.rejects(
      bridge.client.request("prepare", { source: { kind: "package", id } }),
      (error: unknown) =>
        error instanceof BridgeRequestError &&
        error.name === "TypeError" &&
        error.message.includes("another plan"),
    );
});

test("no host takes a build from a message, and a host loads only the builds it was given, of the plan the page loaded", async () => {
  const { bundle, builds, fixture } = await sources();
  const bridge = await generatedInProcess(builds);
  try {
    // A build in the message, its module one that would throw at its import: refused by its arguments, unread.
    const carried = {
      source: { kind: "build", ...bundle, module: 'throw new Error("imported");' },
    };
    await assert.rejects(
      // No client of this build sends this form; another page could, so the host must refuse it.
      bridge.client.request("prepare", asMalformed(carried)),
      (error: unknown) =>
        error instanceof BridgeRequestError &&
        error.kind === "bridge" &&
        error.code === "arguments",
    );
    // A plan hash of another form than the engine's is refused by its arguments, before a build is asked for.
    await assert.rejects(
      bridge.client.request("prepare", { source: { kind: "package", id: FIXTURE, plan: "wrong" } }),
      (error: unknown) =>
        error instanceof BridgeRequestError &&
        error.kind === "bridge" &&
        error.code === "arguments",
    );
    // A package the host has no build of is refused with why.
    await assert.rejects(
      bridge.client.request("prepare", { source: { kind: "package", id: "absent" } }),
      (error: unknown) =>
        error instanceof BridgeRequestError &&
        error.message === "The server has no generated build of package 'absent'.",
    );
    // A build of another plan than the one the page loaded with the package's files is refused (#3155).
    await assert.rejects(
      bridge.client.request("prepare", {
        source: { kind: "package", id: FIXTURE, plan: validatedPlanSha256(waitingPlan("wait")) },
      }),
      (error: unknown) =>
        error instanceof BridgeRequestError &&
        error.message ===
          `The server's generated build of package '${FIXTURE}' is of other files than this page loaded.`,
    );
    // The connection goes on: the package it was given prepares, also against its own plan.
    assert.ok(await prepared(bridge, { kind: "package", id: FIXTURE }));
    const plan = validatedPlanSha256(fixture.plan);
    assert.ok(await prepared(bridge, { kind: "package", id: FIXTURE, plan }));
  } finally {
    bridge.client.terminate();
  }
});

test("a host given no generated builds loads none", async () => {
  const bridge = await inProcessBridge();
  await assert.rejects(
    bridge.client.request("prepare", { source: { kind: "package", id: FIXTURE } }),
    (error: unknown) =>
      error instanceof BridgeRequestError && error.name === "GeneratedSessionRefused",
  );
});

test("the builds a test process serves its hosts are its tests' own: a different build under a served id is refused, and no file outside the tests imports or names their registry", async () => {
  const build = generatedBuildOf('say "served", instant\nexit');
  const id = serveBuild(build);
  assert.equal(serveBuild({ ...build }), id, "the same build again is the same package");
  assert.throws(() => serveBuild({ ...build, module: `${build.module}\n` }), {
    message: `A different generated build of package '${id}' is served already.`,
  });
  assert.deepEqual(await servedBuild(id), build, "the first build stays served");
  // The registry keeps its own copy: a caller's object changed after it was served is refused when served again, and a
  // change to a build it handed out reaches no later read.
  const retained = { ...generatedBuildOf('say "retained", instant\nexit') };
  const retainedId = serveBuild(retained);
  const module = retained.module;
  retained.module = `${module}\n`;
  assert.throws(() => serveBuild(retained), {
    message: `A different generated build of package '${retainedId}' is served already.`,
  });
  Reflect.set(await servedBuild(retainedId), "module", `${module}\n`);
  Reflect.set(servedSoFar()[retainedId]!, "module", `${module}\n`);
  assert.equal((await servedBuild(retainedId)).module, module);
  assert.equal(servedSoFar()[retainedId]!.module, module);
  // A host served the registry loads it, and refuses an id not served as a host given no loader refuses one.
  const served = await inProcessBridge(undefined, servedBuild);
  assert.ok(await prepared(served, { kind: "package", id }));
  const refusal = (bridge: PlayerBridge) =>
    bridge.client.request("prepare", { source: { kind: "package", id: "absent" } }).then(
      () => assert.fail("prepared"),
      (error: unknown) =>
        error instanceof BridgeRequestError ? `${error.name}: ${error.message}` : error,
    );
  const unserved =
    "GeneratedSessionRefused: This engine host loads no generated build of a package.";
  assert.equal(await refusal(await inProcessBridge()), unserved);
  assert.equal(await refusal(served), unserved);
  // A guard against accidental use: no `.ts`, `.vue`, `.mjs` or `.js` file of `player/`, `playground/`, `src/` or
  // `tools/` imports the registry's module, through relative, literal value imports as TypeScript reads them (`import
  // type` and `export type` are erased), or names its key literally. A computed URL, a key assembled from parts or
  // another kind of file is outside it.
  const registry = "tests/helpers/player/build-registry.ts";
  assert.ok(readFileSync(registry, "utf8").includes(REGISTRY_KEY));
  const files = new Set(
    ["player", "playground", "src", "tools", "tests"].flatMap((folder) =>
      readdirSync(folder, { recursive: true })
        .map((name) => `${folder}/${String(name)}`)
        .filter((path) => /\.(ts|vue|mjs|js)$/u.test(path) && !path.startsWith("tests/fixtures/")),
    ),
  );
  const specifiers = (path: string): string[] => {
    const text = readFileSync(path, "utf8");
    const code = path.endsWith(".vue")
      ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gu)]
          .map((match) => match[1])
          .join("\n")
      : text;
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier !== undefined &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        if (
          !(ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly === true : node.isTypeOnly)
        )
          found.push(node.moduleSpecifier.text);
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] !== undefined &&
        ts.isStringLiteralLike(node.arguments[0])
      )
        found.push(node.arguments[0].text);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(path, code, ts.ScriptTarget.Latest));
    return found;
  };
  const imports = new Map(
    [...files].map((path) => [
      path,
      specifiers(path)
        .filter((name) => name.startsWith("."))
        .map((name) => posix.normalize(posix.join(posix.dirname(path), name)))
        .map((target) => (files.has(target) ? target : target.replace(/\.js$/u, ".ts"))),
    ]),
  );
  const reaching = new Set([registry]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [path, targets] of imports)
      if (!reaching.has(path) && targets.some((target) => reaching.has(target)))
        grew = reaching.add(path).size > 0;
  }
  assert.ok(
    reaching.has("tests/helpers/player/worker-topology.ts"),
    "the walk follows the tests' own imports",
  );
  const readers = [...files].filter(
    (path) =>
      !path.startsWith("tests/") &&
      (reaching.has(path) || readFileSync(path, "utf8").includes(REGISTRY_KEY)),
  );
  assert.deepEqual(readers, []);
});

test("a malformed table is refused before its module is imported, and a module without a program is refused", async () => {
  const { bundle, fixture } = await sources();
  const refusedAs = (message: RegExp) => (error: unknown) =>
    error instanceof BridgeRequestError &&
    error.name === "TypeError" &&
    message.test(error.message);
  const tables: readonly [string, RegExp][] = [
    ["{", /is JSON/u],
    [
      JSON.stringify({ ...fixture.table, places: [fixture.plan.instructions.length] }),
      /places\[0\] names no instruction/u,
    ],
    [
      JSON.stringify({ ...fixture.table, facts: { ...fixture.table.facts, files: [] } }),
      /facts\.files must have an item/u,
    ],
  ];
  const modules = ["export default 42;", "export const program = () => null;"];
  // A module that would throw at its import never runs: the table is checked first.
  const bridge = await generatedInProcess({
    ...Object.fromEntries(
      tables.map(([table], index) => [
        `table${index}`,
        { ...bundle, table, module: 'throw new Error("imported");' },
      ]),
    ),
    ...Object.fromEntries(
      modules.map((module, index) => [`module${index}`, { ...bundle, module }]),
    ),
    olderInterface: { ...bundle, table: JSON.stringify({ runtimeAbi: 1 }) },
    olderTable: { ...bundle, table: JSON.stringify({ ...fixture.table, version: 3 }) },
  });
  // A table of another engine interface, in whatever format, or of another version is refused for good.
  for (const [id, message] of [
    [
      "olderInterface",
      `The generated table needs engine interface 1; this runtime has ${RUNTIME_ABI}.`,
    ],
    ["olderTable", "The generated table is of version 3; this runtime reads version 4."],
  ] as const) {
    const older = await bridge.client.request("prepare", { source: { kind: "package", id } });
    assert.deepEqual(older.result, { kind: "incompatible", message });
  }
  for (const [index, [, message]] of tables.entries())
    await assert.rejects(
      bridge.client.request("prepare", { source: { kind: "package", id: `table${index}` } }),
      refusedAs(message),
    );
  for (const index of modules.keys())
    await assert.rejects(
      bridge.client.request("prepare", { source: { kind: "package", id: `module${index}` } }),
      refusedAs(/default export is its program, a function/u),
    );
});

/**
 * Fixtures that stand, fail or end inside a function, and where a failed one's error dialog says it failed: its file
 * and line, and its calls, innermost first; `null` for one that halts.
 */
const IN_FUNCTIONS: readonly (readonly [
  string,
  { readonly at: PlayerDebugSourceLocation; readonly calls: readonly PlayerDebugCall[] } | null,
])[] = [
  // A wait in a function.
  ["callee-waits", null],
  // A wait two calls deep, then again after the inner call returned, failing there: in the global function `inner`,
  // declared in `rules.tease`.
  [
    "fault-nested",
    {
      at: { path: "rules.tease", line: 3 },
      calls: [
        { kind: "function", name: "inner", from: { path: "main.tease", line: 3 } },
        { kind: "function", name: "outer", from: { path: "main.tease", line: 5 } },
      ],
    },
  ],
  // An exit two calls deep.
  ["exit-callee", null],
  // Waits in a file `visit` calls, and again after a goto there, failing in the called file's second visit.
  [
    "call-file",
    {
      at: { path: "room.tease", line: 3 },
      calls: [
        { kind: "file", name: "room.tease", from: { path: "main.tease", line: 4 } },
        { kind: "function", name: "visit", from: { path: "main.tease", line: 8 } },
      ],
    },
  ],
];

/**
 * Each fixture's stops, live, as its source places them: the step, where the session stands (file, line and kind of
 * what it waits on or failed at) and its calls, innermost first, each with the file and line it was called from.
 */
const IN_FUNCTION_STOPS: Readonly<
  Record<string, readonly (readonly [string, string | null, string])[]>
> = {
  "callee-waits": [
    ["live viewCalls 1", "main.tease:2 wait", "function pause from main.tease:6"],
    ["live observeTime 1", "main.tease:3 say", "function pause from main.tease:6"],
    ["live observeTime 2", "main.tease:8 wait", ""],
    ["live observeTime 3", null, ""],
  ],
  "fault-nested": [
    [
      "live viewCalls 1",
      "rules.tease:2 wait",
      "function inner from main.tease:2, function outer from main.tease:5",
    ],
    [
      "live observeTime 1",
      "rules.tease:2 wait",
      "function inner from main.tease:3, function outer from main.tease:5",
    ],
    [
      "live observeTime 2",
      "rules.tease:3 returnValue",
      "function inner from main.tease:3, function outer from main.tease:5",
    ],
  ],
  "exit-callee": [
    [
      "live viewCalls 1",
      "main.tease:3 wait",
      "function inner from main.tease:7, function outer from main.tease:13",
    ],
    ["live observeTime 1", null, ""],
  ],
  "call-file": [
    [
      "live viewCalls 1",
      "room.tease:2 wait",
      "file room.tease from main.tease:4, function visit from main.tease:8",
    ],
    // `goto "hall.tease"` replaces the called file; the pending `call`'s return remains (V30, `goto` and `call`).
    [
      "live observeTime 1",
      "hall.tease:4 wait",
      "file hall.tease from main.tease:4, function visit from main.tease:8",
    ],
    ["live observeTime 2", "main.tease:9 wait", ""],
    [
      "live observeTime 3",
      "room.tease:2 wait",
      "file room.tease from main.tease:4, function visit from main.tease:8",
    ],
    [
      "live observeTime 4",
      "room.tease:3 say",
      "file room.tease from main.tease:4, function visit from main.tease:8",
    ],
  ],
};

/**
 * The play on `source`, its call view turned on after Start: each wait and reading time observed at its deadline to the
 * end; at each stop, its keep restored on a second connection and viewed there, or `ended`. Its steps, and the last
 * publication.
 */
async function playInFunctions(open: () => Promise<PlayerBridge>, source: PrepareSource) {
  const steps: Capture[] = [];
  const live = await open();
  const again = await open();
  try {
    const plan = await prepared(live, source);
    const planAgain = await prepared(again, source);
    const recorder = new Recorder(live, "live", steps);
    const restorer = new Recorder(again, "again", steps);
    const session = await recorder.start(plan);
    await recorder.viewCalls(session);
    for (;;) {
      const shown = live.latest(session)!;
      const keep = await live.read(shown, "captureKeep", { plan });
      if (keep.kind !== "captured") assert.fail(`the keep gave ${keep.kind}`);
      const events = shown.events.slice(0, keep.eventsThrough);
      const back = await restorer.restore(planAgain, keep, events);
      if (shown.state.status !== "waiting") {
        assert.equal(back, "ended");
        return { steps, last: shown };
      }
      if (back === "ended") assert.fail("the restore gave ended");
      const viewed = await restorer.viewCalls(back);
      // The kept session stands where the live one does: the same position and calls.
      assert.deepStrictEqual([viewed.facts, viewed.callView], [shown.facts, shown.callView]);
      again.release(viewed);
      const action = shown.state.foregroundAction;
      if (action?.kind !== "delay" && action?.kind !== "chatPacingGate")
        assert.fail(`the play waits on ${action?.kind ?? "nothing"}`);
      await recorder.request(
        session,
        "observeTime",
        { atMs: action.deadlineMs, media: [] },
        "view",
      );
    }
  } finally {
    live.client.terminate();
    again.client.terminate();
  }
}

for (const [backend, open] of [
  ["in-process", generatedInProcess],
  ["a Node Worker", onWorker],
] as const) {
  const caseOf = (name: string) => `in-functions/${backendKey(backend)}/${name}`;
  const keys = cases(...IN_FUNCTIONS.map(([name]) => caseOf(name)));
  test(`a session of generated code that waits, fails or ends inside a function publishes its calls and position, kept and restored at each stop, ${backend}`, async () => {
    const replay = replaying(keys);
    for (const [name, failed] of IN_FUNCTIONS) {
      const { builds, build } = await sources(name);
      const generated = await playInFunctions(() => open(builds), build);
      replay(generated.steps, caseOf(name));
      // Each live stop's position and calls, as the source places them.
      assert.deepEqual(
        generated.steps.flatMap(({ label, held, read }) =>
          label.startsWith("live ") && !label.startsWith("live start")
            ? [
                [
                  label,
                  held!.facts.next === null
                    ? null
                    : `${held!.facts.next.path}:${held!.facts.next.line} ${held!.facts.next.kind}`,
                  (read!.calls ?? [])
                    .map(
                      (call) =>
                        `${call.kind} ${call.name} from ${call.from.path}:${call.from.line}`,
                    )
                    .join(", "),
                ],
              ]
            : [],
        ),
        IN_FUNCTION_STOPS[name],
        `${name}: its stops`,
      );
      // Spelled out: where the error dialog says the session failed, or a halted session's position and calls: none.
      const { state, facts } = generated.last;
      const failure = state.failure;
      assert.deepEqual(
        failed === null
          ? [state.status, facts.next]
          : [state.status, { path: failure?.path, line: (failure?.span.start.line ?? -1) + 1 }],
        failed === null ? ["halted", null] : ["failed", failed.at],
        name,
      );
      assert.deepEqual(playerRuntimeCalls(generated.last), failed?.calls ?? [], name);
    }
    replay.done();
  });
}

test("a session of generated code's action owned by an await, and its frame before or at that await, name the await's instruction in the publication's facts", async () => {
  const { fixture, builds, build } = await sources();
  // `wait-say`'s wait on line 2 is instruction `i`; the instructions beside it are others, which name other facts.
  const { plan } = fixture;
  const i = plan.instructions.findIndex(({ kind, span }) => kind === "wait" && span.sl === 1);
  assert.ok(i > 0);
  for (const beside of [i - 1, i + 1]) {
    const { kind, span } = plan.instructions[beside]!;
    assert.ok(kind !== "wait" || span.sl !== 1, `instruction ${beside} is another`);
  }
  const wait = { path: "main.tease", line: 2, kind: "wait" };
  const bridge = await generatedInProcess(builds);
  try {
    const session = await bridge.start(await prepared(bridge, build), START, true);
    hatch(session, (held) => {
      const { foregroundAction } = held.state;
      assert.ok(foregroundAction !== null && "place" in held.state);
      // The delay owned by the wait's await `2i + 1`; the frame at the boundary `2i`, then at that await.
      const owned = { ...foregroundAction, place: 2 * i + 1 };
      for (const place of [testPlace(2 * i), testPlace(2 * i + 1)]) {
        const placed: PlayerRuntimeState = { ...held.state, place, foregroundAction: owned };
        assert.deepEqual(
          publicationFacts({ ...held, state: placed }, true),
          { owners: { [foregroundAction.actionId]: wait }, next: wait, calls: [], steps: null },
          `place ${place}`,
        );
      }
    });
  } finally {
    bridge.client.terminate();
  }
});

/**
 * The host's ops, run directly on its table, holding a session of generated code of the fixture's build, and the
 * sessions it holds.
 */
async function heldGenerated() {
  const { build, builds } = await sources();
  const context = playerOpsContext({ packageBuild: loaderOf(builds) });
  const ops = playerBridgeOps(context);
  const held = new Map<string, HostSession>();
  let next = 1;
  const sessions: HostSessions = {
    get: (id) => held.get(id),
    add: (session) => {
      const id = `s${next++}`;
      held.set(id, session);
      return id;
    },
    delete: (id) => void held.delete(id),
    clear: () => held.clear(),
  };
  const started = async (source: PrepareSource) => {
    const begun = context.delivery.begin();
    const prepare = await ops.prepare.run({ source });
    if (prepare.result.kind !== "prepared") assert.fail(prepare.result.kind);
    const plan = prepare.result.plan;
    const start = await ops.start.run(
      { plan, options: { wallClockMs: 0 }, recording: true },
      sessions,
    );
    context.delivery.commit(begun);
    const id = start.session!;
    return { plan, id, session: sessions.get(id)! };
  };
  return { ops, sessions, generated: await started(build) };
}

test("every op a session of generated code does not admit refuses by name each request that reaches it, through the op table and the dispatch", async () => {
  const refused = Object.keys(playerBridgeOps(playerOpsContext())).filter(
    (name) => !ADMITTED_FOR_GENERATED.has(name),
  );
  // The ops that refuse every request (`refusedOp`): the rewind ops (`ops/history.ts`), and no other.
  const ALWAYS = new Set([
    "captureStorage",
    "historyRenew",
    "historyClose",
    "historyTimeline",
    "rewindBack",
    "rewindForward",
    "rewindCommit",
    "rewindDrop",
    "rewindReturn",
    "rewindAdopt",
  ]);
  assert.deepEqual([...refused].sort(), [...ALWAYS].sort());
  /**
   * The refusal `run` threw at once (`refusedOp` throws before any effect), or `null`; a promise it returned is let go,
   * whatever it settles to.
   */
  const refusal = (run: () => ReturnType<BridgeOp["run"]>): GeneratedSessionRefused | null => {
    try {
      void Promise.resolve(run()).catch(() => {});
      return null;
    } catch (error) {
      return error instanceof GeneratedSessionRefused ? error : null;
    }
  };
  for (const name of refused) {
    // A connection of its own per op, so that no earlier op's run changes what this one's request names.
    const { ops, sessions, generated } = await heldGenerated();
    const table: Readonly<Record<string, BridgeOp>> = ops;
    const op = table[name]!;
    const existing = op.session === "existing";
    // Its own session; else its `session`, its `plan`, or neither: each refused.
    const requests = existing ? [{}] : [{ session: generated.id }, { plan: generated.plan }, {}];
    for (const args of requests) {
      const target = existing ? { id: generated.id, value: generated.session } : null;
      const given = refusal(() => op.run(args, sessions, target));
      assert.ok(given?.message.includes(`'${name}'`), `${name} ${JSON.stringify(args)}`);
    }
  }
  await alwaysThroughDispatch(ALWAYS);
});

/**
 * Each op of `always` through an in-process host's dispatch, with the fixture's build available, once with a live and
 * an ended session and once with no sessions, by each form its argument check admits (as `player-bridge-op-arguments`
 * lists them) and session kind. Its refusal names it, ended only for a `runnerEnded` op on an ended runner. An
 * `existing` op refuses no or an unknown session as `session`, a `none` op any session.
 */
async function alwaysThroughDispatch(always: ReadonlySet<string>) {
  const { bundle, build } = await sources();
  const module = bundle.module.replace(
    /rt\.say\(K\[\d+\], \d+, \(\) => \{\s*return "after";\s*\}\);/u,
    'throw new Error("fault after wait");',
  );
  assert.notEqual(module, bundle.module);
  const exit = { kind: "exit", sequence: 1, span: SPAN };
  for (const holdsBuild of [true, false]) {
    const bridge = await generatedInProcess({ [FIXTURE]: { ...bundle, module } });
    try {
      const sessions: PlayerSession[] = [];
      let ended: PlayerSession | null = null;
      if (holdsBuild) {
        const plan = await prepared(bridge, build);
        sessions.push(await bridge.start(plan, START, false));
        ended = await bridge.start(plan, START, false);
        await assert.rejects(
          bridge.request(ended, "observeTime", { atMs: 21_000, media: [] }),
          (error: unknown) => error instanceof BridgeRequestError && error.ended,
        );
        sessions.push(ended);
      }
      const names = [...sessions.map((session) => session.id), "missing"];
      const named = (session: string) => ({ session });
      const cases: Readonly<Record<string, readonly unknown[]>> = {
        captureStorage: names.map(named),
        historyRenew: [
          ...[null, ...names].map((session) => ({ intent: 1, owner: 0, session, closes: [] })),
          ...["import", "clear"].map((by) => ({
            intent: 2,
            owner: 1,
            session: null,
            closes: [{ history: 1, by }],
          })),
          {
            intent: 2,
            owner: 1,
            session: null,
            closes: [{ history: 1, by: "debugOff", adoptionSucceeded: true }],
          },
        ],
        historyClose: [
          ...["debugOff", "replacement", "import", "clear", "disposal"].map((by) => ({
            history: 1,
            by,
            owner: 0,
          })),
          ...[true, false].map((adoptionSucceeded) => ({
            history: 1,
            by: "import",
            adoptionSucceeded,
            owner: 1,
          })),
        ],
        historyTimeline: [{ history: 1 }],
        rewindBack: names.flatMap((live) =>
          [[], [exit]].map((events) => ({ history: 1, point: 1, live, events })),
        ),
        rewindForward: [
          { history: 1, events: [] },
          { history: 1, events: [exit] },
        ],
        rewindCommit: [{ history: 1, step: 1 }],
        rewindDrop: [{ history: 1, step: 1 }],
        rewindReturn: [{ history: 1 }],
        rewindAdopt: [
          { history: 1, phase: "begin" },
          { history: 1, phase: "end", succeeded: true },
          { history: 1, phase: "end", succeeded: false },
        ],
      };
      assert.deepEqual(Object.keys(cases).sort(), [...always].sort());
      for (const [op, payloads] of Object.entries(cases))
        for (const [form, args] of payloads.entries())
          for (const session of [null, ...names]) {
            const held = sessions.find((each) => each.id === session) ?? null;
            const refusedEnvelope = session !== null;
            // The envelope is checked before the arguments: one form shows its refusal.
            if (refusedEnvelope && form > 0) continue;
            const latest = held === null ? 0 : bridge.latest(held)!.revision;
            const where = `${op} ${JSON.stringify(args)} ${session} at ${latest}, a build ${holdsBuild}`;
            const envelope = session === null ? {} : { session, basis: latest };
            const answer: unknown = await untypedClient(bridge.client)
              .request(op, args, envelope)
              .then(
                () => "answered",
                (error: unknown) => error,
              );
            assert.ok(answer instanceof BridgeRequestError, where);
            if (refusedEnvelope)
              assert.deepEqual([answer.code, answer.ended], ["session", false], where);
            else {
              assert.equal(answer.name, "GeneratedSessionRefused", where);
              assert.ok(answer.message.includes(`'${op}'`), where);
              assert.equal(answer.ended, false, where);
            }
          }
    } finally {
      bridge.client.terminate();
    }
  }
}

test("the record holds exactly the cases this file's tests declare", () => {
  const shared = new Map<string, string>();
  for (const key of INVENTORY) {
    const twin = key.replace("/worker", "/in-process");
    if (twin !== key && INVENTORY.has(twin)) shared.set(key, twin);
  }
  assert.deepEqual(sharedRecords, shared);
  const physical = [...INVENTORY].filter((key) => !shared.has(key));
  for (const target of shared.values()) assert.ok(physical.includes(target), target);
  // (a record run writes a new case's file as it ends)
  if (RECORDING !== null) return;
  assert.deepEqual(
    readdirSync(RECORDS).sort(),
    physical.map((key) => recordFile(RECORDS, key).slice(RECORDS.length + 1)).sort(),
    `${RECORDS}: not its cases' files; one that no case declares is removed by hand${recordAgain()}`,
  );
});
