import { loadInstructionPlan, type InstructionPlan } from "../../src/playback.js";
import { ArtifactReference, artifactDigest } from "../engine-bridge/artifact-reference.js";
import { boundControl, installedRandom } from "../engine-bridge/connection-state.js";
import { HeldSession, introduction } from "../engine-bridge/ops/session.js";
import { DrawCodeSource } from "../engine-bridge/ops/source-views.js";
import {
  type DebugForm,
  type DebugFormCell,
  type HeldPlan,
  type PackageBuild,
  type PlayerOpsContext,
  isDevelopmentScenario,
  playerBridgeOps,
  playerOpsContext,
} from "../engine-bridge/player-ops.js";
import {
  type BridgeReply,
  type BridgeRequest,
  type DebugLoadNote,
  readWorkerMessage,
} from "../engine-bridge/protocol.js";
import type { Introduction } from "../engine-bridge/session-protocol.js";
import { REPLAY_CENSUS, type ReplayClass } from "./replay-census.js";
import { decodeMessage, encodeMessage } from "../engine-bridge/transport.js";
import { type HostPort, startBridgeHost } from "../engine-bridge/worker-host.js";
import { loadWorkerPart } from "../engine-bridge/worker-part.js";
import { parseHistoryMarks } from "./debug-history-marks.js";
import {
  alignedReply,
  alignedTrace,
  comparedView,
  Identities,
  OneToOne,
  translatedRequest,
} from "./replay-frames.js";
import { publicationDigest } from "../persistence/debug-recording/publication-witness.js";
import { exactJson, recordedReply } from "../persistence/debug-recording/recording-journal.js";
import {
  type Binding,
  type RecordedReply,
  readRecordedReply,
  Unavailable,
} from "../persistence/debug-recording/recording-facts.js";
import { type ProvedSpan, type SpanStep } from "../persistence/debug-recording/recording-reader.js";
import type { HeldBuild } from "../runtime/generated-runner.js";
import {
  installGeneratedPlayerSession,
  type PlayerRuntimeSession,
  setPlayerRuntimeRandomControl,
} from "../runtime/runtime-adapter.js";

/*
 * Debug's replay in a host of its own (#3040 design round 10): a proved span's anchor installed outside any request, and
 * its recorded requests dispatched, with their original envelopes and IDs, through the real host's admission and ops,
 * each reply compared whole with the recorded one. A candidate comes out only at the witnessed target. No page shows
 * the host, it takes no saves, and it loads only the artifacts the recording names, through `artifacts`.
 */

/** Where the replay reads a package's build: as the host's own loader does (`PlayerOpsContext.packageBuild`). */
export type ArtifactSource = PlayerOpsContext["packageBuild"];

/** The replay at the span's target: its revision and event end, and its session there, every event through it historical. */
export interface ReplayCandidate {
  readonly revision: number;
  readonly eventsThrough: number;
  readonly runner: PlayerRuntimeSession;
}

/** Refuses the replay by `binding` at the span's step `cursor`. */
function fail(binding: Binding, cursor: number | null, message: string): never {
  throw new Unavailable(binding, cursor, message);
}

/**
 * One forward replay of a proved span in a host of its own (design round 12, #3040 comment 74742): the anchor installed
 * once, then the span's steps dispatched one at a time through the host's admission, each reply compared whole with the
 * recorded one, and a candidate checked at any cut the pass has reached. A step's refusal ends the pass; a cut's refusal
 * does not.
 */
export interface ReplayPass {
  /** The steps taken so far, a refused one included: the pass has moved on from any earlier cut. */
  readonly dispatched: number;
  /**
   * Dispatches the span's steps that the host received through target `target`'s serial; rejects with a step's
   * refusal, and once the pass ended, with the first step that handed out events past the target's end where one did,
   * else that refusal. A step that hands out events past the target's end stops it there, and the candidate refuses
   * that cut.
   */
  advance(target: ProvedSpan["target"]): Promise<void>;
  /**
   * The candidate at the cut reached, where it is target `target`'s settlement and its witness saw it there, or
   * `Unavailable`, a step's refusal once the pass ended. A candidate is the host's runner: it holds until the pass advances.
   */
  candidate(target: ProvedSpan["target"]): ReplayCandidate;
  /**
   * Serves the candidate at target `target` (`candidate`) to a page on `port`, as a host of its own whose session is
   * that candidate under the span's session ID; the pass advances no further. Returns that ID and its introduction.
   */
  inspect(
    target: ProvedSpan["target"],
    port: HostPort,
  ): { readonly session: string; readonly introduction: Introduction };
}

/**
 * Installs `span`'s anchor in a host of its own, of the build it was proved for, its artifacts read from `artifacts`:
 * the pass from it, or `Unavailable` with the binding that failed.
 */
export async function startReplay(
  span: ProvedSpan,
  artifacts: ArtifactSource,
): Promise<ReplayPass> {
  const { context: saved } = span.anchor;
  // A failure the replay's own loader met, which an op's error would otherwise hide.
  let refused: Unavailable | null = null;
  // The recorded load outcomes of the step being dispatched, which its op's asks take in order.
  let notes: readonly DebugLoadNote[] = [];
  const context = playerOpsContext({
    random: installedRandom(saved.random),
    packageBuild: async (id, form) => {
      const note = notes[context.loads.pending];
      if (form !== "debug" || note === undefined) {
        refused ??= new Unavailable("artifacts", null, "The replay loaded what no receipt names.");
        throw refused;
      }
      if (note.kind === "unavailable") return { kind: "unavailable", reason: note.reason };
      if (note.kind === "rejected") {
        const error = new Error(note.message);
        error.name = note.class;
        throw error;
      }
      try {
        return await verified(artifacts, id, "debug", note.reference);
      } catch (error) {
        refused ??= asUnavailable(error, "artifacts");
        throw refused;
      }
    },
  });
  const plan = await installPlan(context, artifacts, span);
  const runner = installRunner(plan, span);
  const control =
    saved.random.bound && saved.owner !== null ? boundControl(context.random, saved.owner) : null;
  setPlayerRuntimeRandomControl(runner, control);
  context.trace.align({ on: saved.trace.on, intent: saved.trace.intent });
  const held = new HeldSession(
    runner,
    saved.planToken,
    context,
    parseHistoryMarks(saved.marks),
    saved.owner,
    control,
  );
  if (saved.trace.armed)
    context.trace.restart(held.trace, { on: true, intent: saved.trace.intent });
  held.installedAt(span.anchor.delivered);
  held.viewingCalls = saved.viewingCalls;

  const port = replayPort();
  const first = span.steps.next(-1);
  const sessions = startBridgeHost(
    port.host,
    playerBridgeOps(context),
    span.build,
    context.delivery,
    null,
    context.loads,
    {
      lastId: (first === null ? span.anchor.id + 1 : span.steps.id(first)) - 1,
      serial: span.anchor.serial,
      sessions: [[span.session, held]],
    },
  );
  let cursor = span.anchor.delivered;
  // The steps taken, the place of the next, and the ID and settlement of the last.
  let next = 0;
  let place = first;
  let lastId: number | null = null;
  let serial = span.anchor.serial;
  // A step's refusal, which ends the pass.
  let ended: Unavailable | null = null;
  // The events end of the cut being reached, and the first step that handed out events past it: that cut's refusal.
  // Each step that handed out more events than all before it, by that count, ascending: whatever advance took it, the
  // first past a cut's end is found there.
  let limit = Infinity;
  let excess: Unavailable | null = null;
  const peaks: { readonly through: number; readonly ordinal: number }[] = [];
  /** Step `ordinal`'s refusal of a cut whose end its events passed. */
  const beyond = (ordinal: number) =>
    new Unavailable(
      "eventContents",
      ordinal,
      "The replay handed out events past the target's end.",
    );
  /** The first step that handed out events past `end`, as its cut's refusal, or `null`. */
  const pastEnd = (end: number): Unavailable | null => {
    let low = 0;
    let high = peaks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (peaks[middle]!.through > end) high = middle;
      else low = middle + 1;
    }
    const peak = peaks[low];
    return peak === undefined ? null : beyond(peak.ordinal);
  };
  // The digest of the publication at the cut reached, by the steps dispatched to reach it, once a target asked for it.
  let digested: { readonly dispatched: number; readonly digest: string } | null = null;
  const identities = new Identities();
  const traces = new OneToOne();

  /** Dispatches `step` and compares its reply and the events it handed out with the recorded ones. */
  const dispatch = async (step: SpanStep): Promise<void> => {
    const { envelope, receipt } = step;
    if (lastId !== null && envelope.id <= lastId)
      fail("suffix", step.ordinal, "The span's requests ran in another order than they were sent.");
    lastId = envelope.id;
    admitted(step);
    notes = receipt.evidence?.loads ?? [];
    context.catchUpQuota = envelope.op === "stepCatchUp" ? quotaOf(step) : null;
    const reply = await port.send(translatedRequest(envelope, receipt, identities, step.ordinal));
    context.catchUpQuota = null;
    if (refused !== null) throw refused;
    if (context.random.history.unproved)
      fail("random", step.ordinal, "The replay read counts a save holds only in part.");
    const read = readReply(reply);
    const replayed =
      read === null
        ? read
        : envelope.op === "debugView"
          ? alignedReply(read, receipt, identities, step.ordinal)
          : envelope.op === "debugTracing"
            ? alignedTrace(read, receipt, traces, step.ordinal)
            : read;
    const view = envelope.op === "debugView";
    const expected = exactJson(view ? comparedView(receipt) : receipt).json;
    const { json, exact } = exactJson(
      view && replayed !== null ? comparedView(replayed) : replayed,
    );
    if (!exact || json !== expected) {
      let from = 0;
      while (from < json.length && json[from] === expected[from]) from += 1;
      const near = (text: string) => text.slice(Math.max(0, from - 40), from + 80);
      fail(
        "outcome",
        step.ordinal,
        `Request ${envelope.id} (${envelope.op}) replied otherwise than recorded: ${near(expected)} recorded, ${near(json)} replayed.`,
      );
    }
    // Each viewed reply of the session hands out the lineage's events from the cursor on.
    if (reply.ok && reply.session === span.session && isPublication(reply.view)) {
      const { from, eventsThrough, events } = reply.view;
      if (
        from !== cursor ||
        exactJson(events).json !== exactJson(span.events(from, eventsThrough)).json
      )
        fail("eventContents", step.ordinal, "The replay handed out other events than recorded.");
      if (eventsThrough > (peaks.at(-1)?.through ?? span.anchor.delivered)) {
        peaks.push({ through: eventsThrough, ordinal: step.ordinal });
        // No earlier step passed the cut's end (`advance` asked `pastEnd`), so this one is the first that does.
        if (excess === null && eventsThrough > limit) excess = beyond(step.ordinal);
      }
      cursor = eventsThrough;
    }
  };

  const pass: ReplayPass = {
    get dispatched() {
      return next;
    },
    async advance(target) {
      if (ended !== null) throw pastEnd(target.eventsThrough) ?? ended;
      limit = target.eventsThrough;
      excess = pastEnd(limit);
      while (excess === null && place !== null && span.steps.receivedAt(place) <= target.serial) {
        const step = span.steps.at(place);
        place = span.steps.next(place);
        next += 1;
        try {
          await dispatch(step);
        } catch (error) {
          if (error instanceof Unavailable) ended = error;
          throw error;
        }
        serial = step.receipt.evidence!.serials[1];
      }
    },
    candidate(target) {
      if (ended !== null) throw ended;
      if (excess !== null) throw excess;
      // The candidate: the session at the cut, showing what its witness saw.
      const at = sessions.get(span.session);
      if (!(at instanceof HeldSession) || at.ended || serial !== target.serial)
        fail("candidate", null, "The replay does not reach the witnessed publication.");
      if (digested?.dispatched !== next)
        digested = { dispatched: next, digest: publicationDigest(at.presentation()) };
      const { digest } = digested;
      if (
        at.revision !== target.revision ||
        at.delivered !== target.eventsThrough ||
        digest !== target.publication
      )
        fail("candidate", null, "The replay does not reach the witnessed publication.");
      // A runner whose random history holds a site only in part would choose from those counts at its next draw (#3040
      // comment 73832): no candidate.
      if (context.random.history.partial)
        fail(
          "random",
          null,
          "The replay's random history holds a site only in part at the target.",
        );
      // Every event through the target is historical, whatever the anchor (#3040 comment 73832): a pending link asks for
      // a click, as one a Continue restored does.
      const reached = at.publication;
      const live = reached.engine.runtimeAt(reached).view().nextEventSequence;
      return {
        revision: at.revision,
        eventsThrough: at.delivered,
        runner: Object.freeze({ ...reached, liveEventSequence: live }),
      };
    },
    inspect(target, inspection) {
      const { runner } = pass.candidate(target);
      // EVIDENCE: invariant: `candidate` returned, so the span's session is a `HeldSession` standing at the target.
      const at = sessions.get(span.session) as HeldSession;
      at.keep(runner);
      startBridgeHost(
        inspection,
        playerBridgeOps(context),
        span.build,
        context.delivery,
        null,
        null,
        { lastId: 0, serial, sessions: [[span.session, at]] },
      );
      return { session: span.session, introduction: introduction(at, context, true) };
    },
  };
  return pass;
}

/**
 * Replays `span` in a host of its own, of the build it was proved for, its artifacts read from `artifacts`: the
 * candidate at its target, or `Unavailable` with the binding that failed.
 */
export async function replaySpan(
  span: ProvedSpan,
  artifacts: ArtifactSource,
): Promise<ReplayCandidate> {
  const pass = await startReplay(span, artifacts);
  await pass.advance(span.target);
  return pass.candidate(span.target);
}

/**
 * Checks that `step`'s op replays as its census class says (`REPLAY_CENSUS`): an op the census does not know, or one
 * resting on what a save does not hold, only as a refusal at the bridge's admission; a diagnostic halt likewise.
 */
function admitted({ ordinal, envelope, receipt }: SpanStep): void {
  const { op } = envelope;
  const kind = op === "halt" ? "stop" : CENSUS.get(op);
  const refusedAtAdmission = !receipt.ok && receipt.error.kind === "bridge";
  if (kind === undefined || kind === "unmodelled" || (op === "halt" && envelope.args !== null))
    if (!refusedAtAdmission)
      fail(
        "outcome",
        ordinal,
        `Request ${envelope.id} (${op}) rests on what the save does not hold.`,
      );
}

/** The steps a recorded `stepCatchUp` took and where it returned, from its receipt (#3040 comment 72080). */
function quotaOf({ ordinal, receipt }: SpanStep): PlayerOpsContext["catchUpQuota"] {
  if (!receipt.ok || receipt.progress === undefined) return { steps: 0, boundary: "terminal" };
  const boundary = receipt.evidence?.boundary;
  if (boundary === undefined)
    return fail(
      "catchUp",
      ordinal,
      "The catch-up's step names its steps but not where it returned.",
    );
  return { steps: receipt.progress, boundary };
}

/** The census by op name, for ops read off the wire. */
const CENSUS: ReadonlyMap<string, ReplayClass> = new Map(Object.entries(REPLAY_CENSUS));

/** A reply the replay's host posted, as the journal records it and the reader reads it back. */
function readReply(reply: BridgeReply): RecordedReply | null {
  const { json, exact } = exactJson(recordedReply(reply));
  return exact ? readRecordedReply(JSON.parse(json)) : null;
}

const isPublication = (
  view: unknown,
): view is { readonly from: number; readonly eventsThrough: number; readonly events: unknown[] } =>
  typeof view === "object" &&
  view !== null &&
  "from" in view &&
  typeof view.from === "number" &&
  "eventsThrough" in view &&
  typeof view.eventsThrough === "number" &&
  "events" in view &&
  Array.isArray(view.events);

/** `error` as the replay's refusal: an `Unavailable` as it is, else `binding`'s. */
function asUnavailable(error: unknown, binding: Binding): Unavailable {
  return error instanceof Unavailable
    ? error
    : new Unavailable(binding, null, error instanceof Error ? error.message : String(error));
}

/**
 * The texts of package `id`'s build of form `form`, read from `artifacts` and checked against the recorded reference
 * before any of it runs.
 */
async function verified(
  artifacts: ArtifactSource,
  id: string,
  form: "release" | "debug",
  reference: string,
): Promise<PackageBuild> {
  const source = await artifacts(id, ...(form === "debug" ? (["debug"] as const) : []));
  if (
    !("plan" in source) ||
    artifactDigest(form, source.plan, source.table, source.module, source.sidecar ?? null) !==
      reference
  )
    throw new Unavailable(
      "artifacts",
      null,
      `The ${form} build is not the one the recording names.`,
    );
  return source;
}

/**
 * The held plan the save names, under its recorded token in the replay's context: its release build loaded from the
 * recorded artifact, and its debug form's cell as the save names it, a loaded form from its recorded artifact.
 */
async function installPlan(
  context: PlayerOpsContext,
  artifacts: ArtifactSource,
  span: ProvedSpan,
): Promise<HeldPlan> {
  const { release, form, planToken } = span.anchor.context;
  const { loadBuildSource } = await loadWorkerPart(
    "build-source",
    () => import("../engine-bridge/build-source.js"),
    "loadBuildSource",
  );
  let plan: InstructionPlan;
  let build: HeldBuild;
  let artifact: ArtifactReference;
  let packageId: string | null = null;
  try {
    if (release.origin.kind === "package") {
      packageId = release.origin.id;
      const source = await verified(artifacts, packageId, "release", release.reference);
      const loaded = loadInstructionPlan(source.plan);
      if (loaded.kind !== "valid")
        return fail("artifacts", null, "The recorded plan does not load.");
      plan = loaded.plan;
      build = await loadBuildSource(plan, source.table, source.module);
      artifact = new ArtifactReference(
        release.origin,
        "release",
        source.plan,
        source.table,
        source.module,
        null,
      );
    } else {
      const { developmentScenarioBuild } = await loadWorkerPart(
        "development-scenario-build",
        () => import("../engine-bridge/development-scenario-build.js"),
        "developmentScenarioBuild",
      );
      const { name } = release.origin;
      const built = isDevelopmentScenario(name) ? await developmentScenarioBuild(name) : null;
      if (built?.kind !== "built" || built.artifact.digest !== release.reference)
        return fail("artifacts", null, "The scenario's build is not the one the recording names.");
      ({ plan, build, artifact } = built);
    }
  } catch (error) {
    throw asUnavailable(error, "artifacts");
  }
  let cell: DebugFormCell = { kind: "empty" };
  let current: Promise<DebugForm> | null = null;
  let loaded: HeldBuild | null = null;
  let drawCode: DrawCodeSource | null = null;
  if (form.cell.kind === "unavailable") {
    cell = { kind: "unavailable", reason: form.cell.reason };
    current = Promise.resolve(cell);
  } else if (form.cell.kind === "available") {
    if (packageId === null)
      return fail("artifacts", null, "A scenario has no debug form to install.");
    try {
      const source = await verified(artifacts, packageId, "debug", form.cell.reference);
      const debug = await loadBuildSource(plan, source.table, source.module, "debug");
      if (debug.identity !== build.identity)
        return fail("artifacts", null, "The recorded debug form is of other code.");
      drawCode = source.sidecar === undefined ? null : new DrawCodeSource(source.sidecar, plan);
      const reference = new ArtifactReference(
        { kind: "package", id: packageId },
        "debug",
        source.plan,
        source.table,
        source.module,
        source.sidecar ?? null,
      );
      loaded = debug;
      cell = { kind: "available", artifact: reference };
      current = Promise.resolve({ kind: "available", build: debug, drawCode, artifact: reference });
    } catch (error) {
      throw asUnavailable(error, "artifacts");
    }
  }
  const held: HeldPlan = Object.freeze({
    plan,
    build,
    packageId,
    artifact,
    debugForm: { current, loaded, drawCode, cell },
  });
  const delivery = context.delivery.begin();
  context.plans.set(planToken, held);
  context.delivery.commit(delivery);
  return held;
}

/**
 * The save's runner restored by the form it ran in, with Step armed as it was, installed at the save's revision and
 * earliest accepted basis with the lineage's events through the save's cursor.
 */
function installRunner(plan: HeldPlan, span: ProvedSpan): PlayerRuntimeSession {
  const { context, save, revision, delivered } = span.anchor;
  const build = context.form.debug ? plan.debugForm.loaded : plan.build;
  if (build === null)
    return fail("saveContext", null, "The save ran in a debug form it names no load of.");
  try {
    const runner = build.restore(save, { stepping: context.stepping });
    return installGeneratedPlayerSession(
      runner,
      span.events(0, delivered),
      revision,
      context.lowest,
    );
  } catch (error) {
    throw asUnavailable(error, "saveBytes");
  }
}

/** A port to the replay's host: messages sent one at a time, each answered by its reply. */
function replayPort(): {
  readonly host: HostPort;
  send(envelope: BridgeRequest): Promise<BridgeReply>;
} {
  let listener: ((data: unknown) => void) | null = null;
  let waiting: { readonly id: number; readonly resolve: (reply: BridgeReply) => void } | null =
    null;
  return {
    host: {
      post: (message) => {
        const read = readWorkerMessage(decodeMessage(structuredClone(message)));
        if (read?.kind === "reply" && read.id === waiting?.id) waiting.resolve(read);
      },
      listen: (next) => {
        listener = next;
      },
    },
    send: (envelope) =>
      new Promise((resolve) => {
        waiting = { id: envelope.id, resolve };
        // As a port carries it: an envelope too deep for native clone in its flat form.
        listener!(structuredClone(encodeMessage(envelope)));
      }),
  };
}
