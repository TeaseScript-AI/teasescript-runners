// Recordings for the tests of Debug's replay and recovery: a script played through the bridge with its recording, and
// the recording's rows read, altered and renumbered.

import assert from "node:assert/strict";
import { isRecord } from "../../../player/engine-bridge/argument-checks.js";
import type { PackageBuild, PlayerOpsContext } from "../../../player/engine-bridge/player-ops.js";
import { type SaveCapture, SaveSpacing } from "../../../player/engine-bridge/save-spacing.js";
import type { HostSession } from "../../../player/engine-bridge/worker-host.js";
import { replaySpan, type ArtifactSource } from "../../../player/debug/replay-host.js";
import { connectionJournal } from "../../../player/persistence/debug-recording/page-recorder.js";
import { PublicationWitnesses } from "../../../player/persistence/debug-recording/publication-witness.js";
import { recordingHead } from "../../../player/persistence/debug-recording/recording-database.js";
import {
  chained,
  RecordingJournal,
  type WireRow,
} from "../../../player/persistence/debug-recording/recording-journal.js";
import {
  type Binding,
  type RecordingSnapshot,
  Unavailable,
} from "../../../player/persistence/debug-recording/recording-facts.js";
import { proveSpan } from "../../../player/persistence/debug-recording/recording-reader.js";
import type { PlayerBridge } from "../../../player/runtime/player-bridge.js";
import type { PlayerEvent } from "../../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../../player/runtime/runtime-view.js";
import { textSha256 } from "../../../src/text-hash.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../../src/temporal.js";
import { createInProcessBackend } from "./in-process.js";
import { buildId, generatedBuildOf, preparedBuild } from "../player/generated-builds.js";

export const BUILD = { commit: "4cf1a2b", dirty: false, mode: null, appVersion: null };
export const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };
export const SCRIPT = 'say "a", instant\nwait 10 s\nsay "b", instant\nwait 10 s\nexit';

/** A package's release build and its debug form, served under the release build's ID, as the development server does. */
export function served(
  script: string,
  debug: PackageBuild | { readonly reason: string } | null = null,
) {
  const release = generatedBuildOf(script);
  const debugForm = debug ?? generatedBuildOf(script, "debug");
  const loader: PlayerOpsContext["packageBuild"] = (id, form) => {
    if (id !== buildId(release)) return Promise.reject(new Error(`No package '${id}'.`));
    if (form !== "debug") return Promise.resolve(release);
    return Promise.resolve(
      "reason" in debugForm ? { kind: "unavailable", ...debugForm } : debugForm,
    );
  };
  return { release, loader };
}

/**
 * A spacing that takes a save after every success reply that gives one, as a recording whose bound each reply reaches,
 * with the work since the session's save before it and that of its last request, measured as `SaveSpacing` measures
 * them.
 */
export class EverySave extends SaveSpacing {
  readonly #work = new Map<string, { since: number; work: number; closing: number }>();

  override settled(
    id: string,
    session: HostSession,
    dispatchedMs: number,
    introduced: boolean,
  ): SaveCapture | null {
    const work = (!introduced && this.#work.get(id)) || { since: 0, work: 0, closing: 0 };
    const sample = introduced ? 0 : this.now() - dispatchedMs;
    work.since += sample;
    this.#work.set(id, work);
    const capture = session.capture?.() ?? null;
    if (capture !== null) [work.work, work.closing, work.since] = [work.since, sample, 0];
    return capture;
  }

  override work(id: string): { readonly work: number; readonly closing: number } {
    const { work = 0, closing = 0 } = this.#work.get(id) ?? {};
    return { work, closing };
  }
}

/** What a recorded session's play gets: its live host, its plan, its Start, and the page's witness of what it shows. */
export interface Play {
  readonly live: PlayerBridge;
  readonly plan: string;
  readonly started: PlayerSession;
  /** Witnesses what the page shows now of `session`, its latest by default. */
  shown(session?: PlayerSession): void;
  /** The latest publication of `session`, Start's by default. */
  latest(session?: PlayerSession): PlayerSession;
}

/** A recorded session: its snapshot, its rows, and the ordinals of its saves' descriptors and its witnesses. */
interface Recorded {
  readonly snapshot: RecordingSnapshot;
  readonly rows: readonly WireRow[];
  readonly saves: readonly number[];
  readonly witnesses: readonly number[];
  /** How many times the journal said it stopped, and the most text it held after any admitted row. */
  readonly stops: number;
  readonly mostHeld: number;
  /** The journal's rolling digest and chained units through its last row. */
  readonly end: { readonly prefix: string; readonly units: number };
}

/**
 * `play` run on a live session of `script`, recorded on connection `c1`, with a save after every reply where
 * `everySave` (else Start's only, or as `spacing` takes them), its plan prepared from `release`, its builds loaded
 * through `loader` and Start made by `begin`; its journal holds at most `budget` units, thinning past it.
 */
export async function record(
  script: string,
  play: (at: Play) => Promise<void> = async () => {},
  {
    everySave = false,
    spacing = everySave ? new EverySave() : new SaveSpacing(() => 0),
    loader = served(script).loader,
    release = generatedBuildOf(script),
    begin = (live: PlayerBridge, plan: string) => live.start(plan, START, false),
    keepsSaves = true,
    budget = Infinity,
  }: {
    readonly everySave?: boolean;
    readonly spacing?: SaveSpacing;
    readonly loader?: PlayerOpsContext["packageBuild"];
    readonly release?: PackageBuild;
    readonly begin?: (live: PlayerBridge, plan: string) => Promise<PlayerSession>;
    /** Without, as a page that records in memory: no save, and replies without their settlement. */
    readonly keepsSaves?: boolean;
    readonly budget?: number;
  } = {},
): Promise<Recorded> {
  const head = recordingHead("script", BUILD);
  const witnesses = new PublicationWitnesses(() => "l1");
  let stops = 0;
  let mostHeld = 0;
  const journal = new RecordingJournal(budget, () => void (stops += 1), head);
  const rows: WireRow[] = [];
  journal.bind({
    add: (batch, _end, thinned = []) => {
      rows.push(...batch);
      for (const stub of thinned) rows[stub.ordinal - 1] = stub;
      mostHeld = Math.max(mostHeld, journal.held);
      return Promise.resolve();
    },
  });
  const live = createInProcessBackend(BUILD, {
    packageBuild: loader,
    journal: connectionJournal(
      "c1",
      () => journal,
      (at, from, session) => witnesses.latest(at, from, session),
      keepsSaves,
    ),
    saves: spacing,
  });
  const plan = await preparedBuild(live, release);
  const started = await begin(live, plan);
  const latest = (session = started) => live.latest(session) ?? session;
  const shown = (session = started) => witnesses.witness(latest(session));
  shown();
  await play({ live, plan, started, shown, latest });
  await journal.settled();
  return {
    snapshot: { head, rows: JSON.parse(JSON.stringify(rows)) },
    rows,
    saves: ordinals(rows, "save"),
    witnesses: ordinals(rows, "witness"),
    stops,
    mostHeld,
    end: { prefix: journal.prefix, units: journal.units },
  };
}

export const ordinals = (rows: readonly WireRow[], kind: WireRow["kind"]) =>
  rows.filter((row) => row.kind === kind).map((row) => row.ordinal);

/** The op of request row `row`'s message, or `null`. */
export const opOf = (row: WireRow): string | null =>
  row.kind === "request" && isRecord(row.message) && typeof row.message.op === "string"
    ? row.message.op
    : null;

/** The `nth` request row of op `op`. */
export function requestOf(rows: readonly WireRow[], op: string, nth = 0) {
  const row = rows.filter((each) => opOf(each) === op)[nth];
  assert.ok(row?.kind === "request", `no request ${op} #${nth}`);
  return row;
}

/** The descriptor of the save that follows the reply to the `nth` request of op `op`. */
export function saveAfter(recorded: Recorded, op: string, nth = 0): number {
  const { id } = requestOf(recorded.rows, op, nth);
  const save = recorded.rows.find((row) => row.kind === "save" && row.receipt.id === id);
  assert.ok(save !== undefined, `no save after ${op} #${nth}`);
  return save.ordinal;
}

/** The span from the save of row `save` to the witness of row `target` in `snapshot`, replayed. */
export async function replayTo(
  snapshot: RecordingSnapshot,
  save: number,
  target: number,
  artifacts: ArtifactSource = served(SCRIPT).loader,
) {
  const span = proveSpan(snapshot, save, target, BUILD);
  return { span, candidate: await replaySpan(span, artifacts) };
}

/** Rejects with `binding`'s `Unavailable`, which gives no candidate. */
export async function refusedBy(binding: Binding, replay: () => Promise<object>): Promise<void> {
  await assert.rejects(
    replay,
    (error) => {
      assert.ok(error instanceof Unavailable, String(error));
      assert.equal(error.binding, binding, error.message);
      return true;
    },
    `no refusal by ${binding}`,
  );
}

/** The object at `path` under `value`, a record at each step. */
export function at(value: unknown, ...path: (string | number)[]): Record<string, unknown> {
  let node = value;
  for (const key of path) {
    assert.ok(isRecord(node), `no record before ${key}`);
    node = node[key];
  }
  assert.ok(isRecord(node), `no record at ${path.join(".")}`);
  return node;
}

/**
 * `snapshot` with `edit` applied to a copy of its rows, and each descriptor's and witness's prefix chained again over
 * the edited rows: what a writer that recorded the edited rows would have written, so that only the edit is refused.
 */
export function altered(
  snapshot: RecordingSnapshot,
  edit: (rows: Record<string, unknown>[]) => void,
) {
  // EVIDENCE: fixture: the snapshot's rows are the journal's rows, each a record.
  const rows = structuredClone(snapshot.rows) as Record<string, unknown>[];
  edit(rows);
  let prefix = textSha256(JSON.stringify(snapshot.head));
  for (const row of rows) {
    if (row.kind === "save" || row.kind === "witness") row.prefix = prefix;
    prefix = chained(prefix, row.kind, JSON.stringify(row));
  }
  return { head: snapshot.head, rows };
}

/** Renumbers `rows`, put in a new order, and every ordinal a row names; gives each old ordinal's new one. */
export function renumbered(rows: Record<string, unknown>[]): (ordinal: number) => number {
  const numbers = new Map(rows.map((row, index) => [Number(row.ordinal), index + 1]));
  const moved = (ordinal: number) => numbers.get(ordinal)!;
  for (const row of rows) {
    row.ordinal = moved(Number(row.ordinal));
    if (isRecord(row.receipt)) row.receipt.ordinal = moved(Number(row.receipt.ordinal));
    if (row.kind === "savePayload") row.descriptor = moved(Number(row.descriptor));
    if (row.kind === "save" && row.witness !== null) row.witness = moved(Number(row.witness));
  }
  return moved;
}

export const says = (events: readonly PlayerEvent[]) =>
  events.flatMap((event) => (event.kind === "say" ? [event.text] : []));

export const observe = (live: PlayerBridge, session: PlayerSession, atMs: number) =>
  live.request(session, "observeTime", { atMs, media: [] });

/** The random intent `owner` sends: Choose outcomes with `sites`, or off with `null`, with its reset serial. */
export const intentOf = (
  live: PlayerBridge,
  owner: number,
  sites: readonly (readonly [string, "random" | "untried"])[] | null,
  resetAt = 0,
) => {
  const intent = live.nextRandomIntent();
  return { owner, control: sites === null ? null : { sites }, resetAt: resetAt || 0, intent };
};

/** The Playroom of every host here, which claims its connection's random control. */
export const PLAYROOM = Symbol("Playroom");

/** The ID of the first random site of `plan`, as its metadata names it. */
export async function siteOf(live: PlayerBridge, plan: string): Promise<string> {
  const { result } = await live.client.request("planMetadata", { plan });
  assert.ok(result !== null);
  return result.randomSites[0]!.id;
}
