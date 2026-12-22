import assert from "node:assert/strict";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { mediaPlaybackProjection } from "../../../src/runtime/background/media-projection.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { MediaProgressReport } from "../../../src/runtime/operations/observe-time.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import type { ComparedSession } from "../../helpers/generated-play/generated-side.js";
import { type PlainData, projectEvents } from "../../helpers/generated-play/record.js";
import { waitingSide } from "../../helpers/generated-waiting/waiting-side.js";

// Sources played on generated code alone, plainly and restored at every stop, against results stated from the
// specification before the module runs.

/** A source and its stated play. */
export interface StatedPlay {
  /** `main.tease`'s source, or each file's by path. */
  readonly files: string | Readonly<Record<string, string>>;
  readonly says: readonly string[];
  /** `halted`, or the fault's code, file and one-based line. */
  readonly ending: string;
  /** Each global by name, a speaker's as `{ kind: "speakerReference", identifier }`: its ID is the session's own. */
  readonly globals?: Readonly<Record<string, unknown>>;
  /** The buttons pressed at the play's first stop. */
  readonly presses?: readonly number[];
  /** Each media's duration, reported when it is first seen not loaded; 5,000 ms by default. */
  readonly mediaMs?: number;
  /**
   * A delay met at its deadline without media progress, then each running media's progress at the deadline reported
   * stamped this many ms earlier: progress that finished a media before the time, not yet committed.
   */
  readonly late?: number;
  /** The play's says, warnings and stored writes, each `"<scene ms> <say text | code | stored>"`. */
  readonly timeline?: readonly string[];
  /** The session's fresh options beside its seed 7. */
  readonly fresh?: Omit<FreshRuntimeOptions, "seed">;
}

/** One source line a string, joined. */
export const lines = (...source: readonly string[]): string => source.join("\n");

/** How a side continues at each stop (`waitingSide`): plainly, restored, on a fork of the restored session, forked. */
export interface Ways {
  readonly restoreAtStops: boolean;
  readonly forkRestored: boolean;
  readonly forkAtStops: boolean;
}

/**
 * A fresh session of the build of `program` for `plan` (`loadPlay`, layer one), with the host's functions of `options`,
 * as a side that continues at each stop as `ways` says (`waitingSide`).
 */
export async function statedSide(
  program: { readonly module: string; readonly table: unknown },
  plan: InstructionPlan,
  fresh: FreshRuntimeOptions,
  options: {
    readonly capabilities?: {
      readonly builtins?: Parameters<typeof createFreshGeneratedSession>[2];
    };
  },
  ways: Ways,
): Promise<ComparedSession> {
  const build = await loadPlay(plan, program);
  const builtins = options.capabilities?.builtins;
  return waitingSide(createFreshGeneratedSession(build, fresh, builtins), build, {
    builtins,
    ...ways,
  });
}

/** The row's files compiled, with its fresh host globals' names. */
function compiled({ files, fresh }: StatedPlay): InstructionPlan {
  const given = typeof files === "string" ? { "main.tease": files } : files;
  const result = compileProject(
    Object.entries(given).map(([path, source]) => ({ path, source })),
    { globals: Object.keys(fresh?.globals ?? {}) },
  );
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

/**
 * The says, timeline, ending and globals of a play: delays met at their deadlines (`late`: see `StatedPlay`), a text
 * ask answered `A1` and a number ask `0`, a storage write stored, each media loaded with `mediaMs` at the stop that first
 * sees it, a media wait met at its segment's end, and every observation reporting each running loaded media's progress
 * since the stop that first saw its segment run.
 */
export function played(
  side: ComparedSession,
  row: Pick<StatedPlay, "presses" | "mediaMs" | "late">,
) {
  const events: PlainData[] = [];
  const timeline: string[] = [];
  const snapshot = () => side.state().snapshot;
  // Each operation's events, its say texts, warning codes and stored writes stamped with the scene time after it.
  const take = (done: { readonly events: readonly unknown[] }): void => {
    const at = snapshot().currentSessionTimeMs;
    for (const event of projectEvents(done.events)) {
      events.push(event);
      if (typeof event !== "object" || event === null || Array.isArray(event)) continue;
      const settlement = event.settlement;
      if (event.kind === "say") timeline.push(`${at} ${String(event.text)}`);
      else if (event.kind === "developerWarning") timeline.push(`${at} ${String(event.code)}`);
      else if (
        event.kind === "actionCompleted" &&
        typeof settlement === "object" &&
        settlement !== null &&
        !Array.isArray(settlement) &&
        settlement.actionKind === "storageWrite"
      )
        timeline.push(`${at} stored`);
    }
  };
  const starts = new Map<string, number>();
  const media = () => mediaPlaybackProjection(snapshot());
  const key = (item: ReturnType<typeof media>[number]): string => `${item.mediaId}/${item.segment}`;
  const observe = (progressAtMs: number, stampMs = progressAtMs): void => {
    const reports: MediaProgressReport[] = [];
    for (const item of media()) {
      const start = starts.get(key(item));
      if (item.state !== "running" || !item.loaded || start === undefined) continue;
      const reached = Math.max(0, progressAtMs - start);
      const progressMs = Math.min(reached, item.terminalProgressMs ?? Infinity);
      reports.push({ mediaId: item.mediaId, segment: item.segment, progressMs });
    }
    take(side.observeTime(stampMs, reports));
  };
  take(side.run());
  for (let stop = 0; stop < 40 && snapshot().status === "waiting"; stop += 1) {
    if (stop === 0) for (const id of row.presses ?? []) take(side.pressPermanentButton(id));
    for (const item of media())
      if (!item.loaded)
        take(
          side.reportMediaLoad(item.mediaId, { kind: "loaded", durationMs: row.mediaMs ?? 5000 }),
        );
    for (const item of media())
      if (item.state === "running" && item.loaded && !starts.has(key(item)))
        starts.set(key(item), snapshot().currentSessionTimeMs);
    const action = snapshot().foregroundAction;
    if (action === null) take(side.run());
    else if (action.kind === "delay" && row.late !== undefined) {
      take(side.observeTime(action.deadlineMs, []));
      observe(action.deadlineMs, action.deadlineMs - row.late);
    } else if (action.kind === "delay") observe(action.deadlineMs);
    else if (action.kind === "mediaPlayback") {
      const item = media().find((shown) => shown.mediaId === action.mediaId);
      const start = item === undefined ? undefined : starts.get(key(item));
      if (item?.terminalProgressMs === null || item === undefined || start === undefined) break;
      observe(start + item.terminalProgressMs);
    } else if (action.kind === "storageWrite")
      take(
        side.completeAction(
          { actionId: action.actionId, actionKind: "storageWrite", payload: { kind: "stored" } },
          {},
        ),
      );
    else if (
      action.kind === "interaction" &&
      (action.interactionKind === "text" || action.interactionKind === "number")
    )
      take(
        side.completeAction(
          {
            actionId: action.actionId,
            actionKind: "interaction",
            interactionKind: action.interactionKind,
            payload: {
              kind: "submittedText",
              submittedText: action.interactionKind === "text" ? "A1" : "0",
            },
          },
          {},
        ),
      );
    else break;
    take(side.run());
  }
  const { status, failure, globals } = snapshot();
  return {
    timeline,
    says: events.flatMap((event) =>
      typeof event === "object" && event !== null && !Array.isArray(event) && event.kind === "say"
        ? [event.text]
        : [],
    ),
    ending:
      failure === null
        ? status
        : `${failure.code} at ${failure.path}:${String(failure.span.start.line + 1)}`,
    globals: Object.fromEntries(
      globals.map(({ name, value }) => [
        name,
        typeof value === "object" && value !== null && value.kind === "speakerReference"
          ? { kind: value.kind, identifier: value.identifier }
          : value,
      ]),
    ),
  };
}

/** The ways of a play by their labels' suffix: plainly and restored at every stop. */
const RESTORED = {
  "": { restoreAtStops: false, forkRestored: false, forkAtStops: false },
  ", restored": { restoreAtStops: true, forkRestored: false, forkAtStops: false },
} as const;
/** Those, and forked with the fork's save restored, also at every stop. */
export const FORKED = {
  ...RESTORED,
  ", forked": { restoreAtStops: true, forkRestored: true, forkAtStops: false },
  ", forked at each stop": { restoreAtStops: true, forkRestored: true, forkAtStops: true },
} as const;

/** Each row played on generated code in each of `ways` gives its stated says, ending and globals. */
export async function assertStatedPlays(
  rows: Readonly<Record<string, StatedPlay>>,
  ways: Readonly<Record<string, Ways>> = RESTORED,
): Promise<void> {
  for (const [name, row] of Object.entries(rows)) {
    const plan = compiled(row);
    const program = generateJavaScript(plan);
    for (const [suffix, way] of Object.entries(ways)) {
      const side = await statedSide(program, plan, { ...row.fresh, seed: 7 }, {}, way);
      const play = played(side, row);
      const label = `${name}${suffix}`;
      assert.deepEqual(play.says, row.says, label);
      assert.equal(play.ending, row.ending, label);
      assert.deepEqual(play.globals, row.globals ?? {}, label);
      if (row.timeline !== undefined) assert.deepEqual(play.timeline, row.timeline, label);
    }
  }
}
