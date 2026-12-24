import assert from "node:assert/strict";

import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import type { PlanRegion } from "../../src/plan/resume-rows.js";
import { type MediaCore, mediaTerminalProgressMs } from "../../src/runtime/background/media.js";
import type { GeneratedBuild } from "../../src/runtime/chain/build.js";
import type { FrameView } from "../../src/runtime/chain/chain.js";
import {
  createFreshGeneratedSession,
  type GeneratedRunResult,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../src/runtime/entries/library.js";
import type { MediaProgressReport } from "../../src/runtime/operations/observe-time.js";
import { loadPlay } from "../helpers/expected-play/trace.js";

// The stops of a play on generated code, each saved and continued from its save (`restoreGeneratedSession`, which reads
// the chain against the build's rows, so a false refusal throws), with each frame's region, place and what stands above
// it read from the session's chain.

/** A frame of the chain at a stop, bottom first. */
export interface StopFrame {
  readonly kind: FrameView["kind"];
  readonly region: PlanRegion;
  readonly place: number;
  /** What stands above it: a callee, a called file's root, a block, or nothing for the top frame. */
  readonly above: FrameView["kind"] | null;
  readonly slots: FrameView["slots"];
}

/** A stop: the session continued from its save, the save's text, and its frames. */
export interface Stop {
  readonly session: GeneratedRuntimeSession;
  readonly save: string;
  readonly frames: readonly StopFrame[];
}

/** How a play ended: `halted`, `failed`, at an action the host does not answer, at the bound, or as `visit` asked. */
export type Ending = "halted" | "failed" | `unanswered ${string}` | "the bound" | "visited";

/** The plan of `files`, which compiles with no error, and its build of generated code. */
export async function generatedBuild(
  files: Readonly<Record<string, string>>,
): Promise<{ readonly plan: InstructionPlan; readonly build: GeneratedBuild<GeneratedLibrary> }> {
  const compiled = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { images: [] },
  );
  assert.deepEqual(
    compiled.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  const plan = compiled.plan!;
  return { plan, build: await loadPlay(plan, generateJavaScript(plan)) };
}

/** The frames of `session`'s chain, each with its region and what stands above it. */
function framesOf(plan: InstructionPlan, session: GeneratedRuntimeSession): StopFrame[] {
  const chain = session.inspectState().chain;
  return chain.map((frame, index) => {
    const at = Math.floor(frame.place / 2);
    const region: PlanRegion =
      frame.kind === "root"
        ? {
            kind: "root",
            file: plan.files.findIndex(
              (file) => at >= file.startInstruction && at < file.rootEndInstruction,
            ),
          }
        : { kind: "function", functionId: frame.functionId! };
    return {
      kind: frame.kind,
      region,
      place: frame.place,
      above: chain[index + 1]?.kind ?? null,
      slots: frame.slots,
    };
  });
}

/**
 * The play of `build` from a fresh session (seed 7), each stop saved, restored and given to `visit`, which may end it
 * (`true`), or on from `from.session`, its stops saved only; each operation's events go in `from.events`. Its host
 * loads each medium (5 s), plays it from first sight, observes each wait at its deadline, picks a choice's first
 * option, answers `1` to a text or number, activates any other interaction, stores each write and answers nothing else.
 */
export function playStops(
  plan: InstructionPlan,
  build: GeneratedBuild<GeneratedLibrary>,
  visit: (stop: Stop) => boolean | undefined = () => false,
  maxOperations = 200,
  from: {
    readonly session?: GeneratedRuntimeSession;
    readonly events?: GeneratedRunResult["events"][number][];
  } = {},
): { readonly stops: number; readonly ending: Ending; readonly waitingFor: string | null } {
  let session = from.session ?? createFreshGeneratedSession(build, { seed: 7 });
  /** Keeps an operation's events where `from` asks for them. */
  const kept = (result: GeneratedRunResult): void => {
    from.events?.push(...result.events);
  };
  let stops = 0;
  const loaded = new Set<number>();
  // When the host first saw each medium's segment running, loaded, by its id and segment.
  const starts = new Map<string, number>();
  /** Saves the stop; from a fresh session also continues from its save, and whether `visit` ends the play (`true`). */
  const stop = (): boolean => {
    if (from.session !== undefined) {
      session.exportSave();
      return false;
    }
    const save = session.exportSave();
    session = restoreGeneratedSession(build, save);
    assert.equal(session.exportSave(), save, "a restored session saves as its save");
    stops += 1;
    return visit({ session, save, frames: framesOf(plan, session) }) === true;
  };
  const visited = { stops: 0, ending: "visited", waitingFor: null } as const;
  /** The progress of each medium the host plays, at `nowMs`. */
  const progress = (media: readonly MediaCore[], nowMs: number): MediaProgressReport[] =>
    media.flatMap((medium) => {
      const start = starts.get(`${medium.mediaId}/${medium.segment}`);
      if (medium.state !== "running" || !medium.loaded || start === undefined) return [];
      const end = mediaTerminalProgressMs(medium) ?? Infinity;
      return [
        {
          mediaId: medium.mediaId,
          segment: medium.segment,
          progressMs: Math.min(nowMs - start, end),
        },
      ];
    });
  if (from.session === undefined) {
    kept(session.run());
    if (stop()) return { ...visited, stops };
  }
  for (let operations = 1; operations < maxOperations; operations += 1) {
    const view = session.view();
    if (view.status === "halted" || view.status === "failed")
      return { stops, ending: view.status, waitingFor: null };
    const { state } = session.inspectState();
    const media = state.backgroundActions.flatMap((action) =>
      action.kind === "media" ? [action.media] : [],
    );
    for (const medium of media)
      if (medium.state === "running" && medium.loaded)
        starts.set(
          `${medium.mediaId}/${medium.segment}`,
          starts.get(`${medium.mediaId}/${medium.segment}`) ?? state.currentSessionTimeMs,
        );
    const unloaded = media.find((medium) => !medium.loaded && !loaded.has(medium.mediaId));
    const action = view.foregroundAction;
    if (unloaded !== undefined) {
      loaded.add(unloaded.mediaId);
      kept(session.reportMediaLoad(unloaded.mediaId, { kind: "loaded", durationMs: 5000 }));
    } else if (action === null) kept(session.run());
    else if (action.kind === "delay" || action.kind === "chatPacingGate")
      kept(session.observeTime(action.deadlineMs, progress(media, action.deadlineMs)));
    else if (action.kind === "mediaPlayback") {
      const medium = media.find((each) => each.mediaId === action.mediaId);
      const start = medium && starts.get(`${medium.mediaId}/${medium.segment}`);
      const end = medium && mediaTerminalProgressMs(medium);
      if (start === undefined || end === undefined || end === null)
        return { stops, ending: "unanswered mediaPlayback", waitingFor: null };
      kept(session.observeTime(start + end, progress(media, start + end)));
    } else if (action.kind === "storageWrite")
      kept(
        session.completeAction({
          actionId: action.actionId,
          actionKind: "storageWrite",
          payload: { kind: "stored" },
        }),
      );
    else if (action.kind === "interaction") {
      const { ui } = action;
      const payload =
        ui.kind === "choice"
          ? { kind: "selectedOption", optionIndex: 0 }
          : ui.kind === "text" || ui.kind === "number"
            ? { kind: "submittedText", submittedText: "1" }
            : { kind: "activate" };
      kept(
        session.completeAction({
          actionId: action.actionId,
          actionKind: "interaction",
          interactionKind: action.interactionKind,
          payload,
        }),
      );
    } else return { stops, ending: `unanswered ${action.kind}`, waitingFor: null };
    kept(session.run());
    if (stop()) return { ...visited, stops };
  }
  return { stops, ending: "the bound", waitingFor: session.view().foregroundAction?.kind ?? null };
}
