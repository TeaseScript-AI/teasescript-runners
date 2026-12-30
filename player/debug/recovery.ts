/**
 * Recovery after a lost Worker (#3040 part 5a; design rounds 11 and 12, comments 74569 and 74742): from one read of the
 * recording, the newest point of the activation's lineage that a save proves and a host of its own replays, its first
 * or terminal presentation newer than that point for display only, and the requests the recording holds no reply to.
 */
import type { BuildIdentity } from "../engine-bridge/protocol.js";
import type { DebugFormUnavailable, PackageBuild } from "../engine-bridge/player-ops.js";
import {
  type Binding,
  type RecordingSnapshot,
  Unavailable,
} from "../persistence/debug-recording/recording-facts.js";
import {
  type Activation,
  type Attempt,
  type Cut,
  RecordingRead,
  type ShownPresentation,
} from "../persistence/debug-recording/recording-reader.js";
import {
  type ArtifactSource,
  type ReplayCandidate,
  type ReplayPass,
  replaySpan,
  startReplay,
} from "./replay-host.js";

/** A recovered point: its witness's row, the save it was replayed from, and the replay's candidate there. */
export interface RecoveredPoint {
  readonly witness: number;
  readonly anchor: number;
  readonly candidate: ReplayCandidate;
}

/**
 * What a recovery did: cuts the reader checked, passes begun, steps the passes took (a refused one too), and final
 * replays begun.
 */
export interface RecoveryWork {
  checks: number;
  passes: number;
  dispatches: number;
  replays: number;
}

/**
 * What recovery found: the newest point, or none; a newer presentation for display only, or none; each newer replay
 * target with the binding that refused it last, from the farthest save that tried it, or `target` where no save did;
 * the attempts, whatever the point; why the recording could not be read at all, or `null`; and the work it did.
 */
export interface Recovery {
  readonly point: RecoveredPoint | null;
  readonly shown: ShownPresentation | null;
  readonly refused: readonly { readonly witness: number; readonly binding: Binding }[];
  readonly attempts: readonly Attempt[];
  readonly unread: Binding | null;
  readonly work: RecoveryWork;
}

/** The fields of artifact `result`, read once into a frozen object of their own. */
function captured(
  result: PackageBuild | DebugFormUnavailable,
): PackageBuild | DebugFormUnavailable {
  if ("kind" in result) return Object.freeze({ kind: result.kind, reason: result.reason });
  const { named, table, module, sidecar } = result;
  const captured = { named, table, module };
  return Object.freeze(sidecar === undefined ? captured : { ...captured, sidecar });
}

/**
 * Recovers activation `activation` from `snapshot` for build `build`, each artifact read once from `artifacts`: each save
 * from the nearest, installed at most once and replayed through the furthest witness that may still improve the point,
 * each witness passed checked at its own cut. The newest witness reached is the point, from the nearest save reaching
 * it, its runner from the pass standing there or from its span replayed once more.
 */
export async function recover(
  snapshot: RecordingSnapshot,
  activation: Activation,
  build: BuildIdentity,
  artifacts: ArtifactSource,
): Promise<Recovery> {
  const work: RecoveryWork = { checks: 0, passes: 0, dispatches: 0, replays: 0 };
  let read: RecordingRead;
  try {
    read = new RecordingRead(snapshot, build);
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error;
    return { point: null, shown: null, refused: [], attempts: [], unread: error.binding, work };
  }
  // The same bytes for every pass and for the replay again: each result's fields read once, as the loader gave them.
  const loads = new Map<string, ReturnType<ArtifactSource>>();
  const loaded: ArtifactSource = (...load) => {
    const key = JSON.stringify(load);
    let found = loads.get(key);
    if (found === undefined) loads.set(key, (found = artifacts(...load).then(captured)));
    return found;
  };
  const attempts = read.attempts();
  const { session, witnesses, saves, owned } = read.targets(activation);
  // Each witness's last refusal, from the farthest save that tried it.
  const refusals = new Map<number, Binding>();
  const refuse = (cuts: readonly Cut[], binding: Binding) => {
    for (const { witness } of cuts) refusals.set(witness, binding);
  };
  let best: {
    readonly witness: number;
    readonly anchor: number;
    candidate: ReplayCandidate | null;
    readonly at: number;
  } | null = null;
  for (const save of saves) {
    const open = witnesses.filter(
      ({ ordinal, serial }) => serial >= save.serial && ordinal > (best?.witness ?? 0),
    );
    if (open.length === 0) continue;
    work.checks += open.length;
    const passing: (Cut & { readonly target: NonNullable<Cut["target"]> })[] = [];
    for (const cut of read.cuts(
      save.ordinal,
      open.map(({ ordinal }) => ordinal),
    ))
      if (cut.target === undefined) refusals.set(cut.witness, cut.refusal.binding);
      else passing.push(cut);
    if (passing.length === 0) continue;
    passing.sort(
      (left, right) => left.target.serial - right.target.serial || left.witness - right.witness,
    );
    // The newest witness among each cut and those after it: the pass goes on while one may still improve the point.
    const ahead = passing.map(({ witness }) => witness);
    for (let index = ahead.length - 2; index >= 0; index -= 1)
      ahead[index] = Math.max(ahead[index]!, ahead[index + 1]!);
    // One host at a time: a new pass lets go of the one a candidate stands in.
    if (best !== null) best.candidate = null;
    let pass: ReplayPass;
    try {
      work.passes += 1;
      // To the furthest settlement, with the events of the rows before the latest witness: each cut reads its own.
      pass = await startReplay(read.prove(save.ordinal, passing.at(-1)!.witness, ahead[0]), loaded);
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      refuse(passing, error.binding);
      continue;
    }
    for (const [index, cut] of passing.entries()) {
      if (best !== null && cut.witness <= best.witness) continue;
      try {
        await pass.advance(cut.target);
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        // Each later cut asks the ended pass for its own refusal.
        refusals.set(cut.witness, error.binding);
        continue;
      }
      try {
        best = {
          witness: cut.witness,
          anchor: save.ordinal,
          candidate: pass.candidate(cut.target),
          at: pass.dispatched,
        };
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        refusals.set(cut.witness, error.binding);
      }
      if ((ahead[index + 1] ?? 0) <= (best?.witness ?? 0)) break;
    }
    work.dispatches += pass.dispatched;
    // A candidate holds only while its pass stands at its cut.
    if (best?.anchor === save.ordinal && best.at !== pass.dispatched) best.candidate = null;
  }

  let point: RecoveredPoint | null = null;
  if (best !== null) {
    let { candidate } = best;
    if (candidate === null)
      try {
        work.replays += 1;
        candidate = await replaySpan(read.prove(best.anchor, best.witness), loaded);
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        refusals.set(best.witness, error.binding);
      }
    if (candidate !== null) point = { witness: best.witness, anchor: best.anchor, candidate };
  }
  const newer = witnesses.filter(({ ordinal }) => ordinal > (point?.witness ?? 0));
  const refused = newer.map(({ ordinal }) => ({
    witness: ordinal,
    binding: refusals.get(ordinal) ?? "target",
  }));
  let shown: ShownPresentation | null = null;
  for (const ordinal of owned) {
    if (ordinal <= (point?.witness ?? 0)) break;
    if (session === null || shown !== null) break;
    shown = read.presentation(ordinal, activation);
  }
  return { point, shown, refused, attempts, unread: null, work };
}
