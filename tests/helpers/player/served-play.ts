import assert from "node:assert/strict";

import type { PlayerEvent } from "../../../player/runtime/runtime-adapter.js";
import type { GeneratedPlayerRunner, HeldBuild } from "../../../player/runtime/generated-runner.js";
import type { ProjectSourceFile } from "../../../src/index.js";
import { runtimeTimedWork } from "../../../src/runtime/operations/timed-work.js";
import type { FreshRuntimeOptions } from "../../../src/playback.js";
import { generatedBuildOf, heldBuildOf, saveOf } from "./generated-builds.js";

/** Spacing of the served Playroom's media progress observations. */
const MEDIA_OBSERVATION_STEP_MS = 250;

/** Most turns of the play's loop, runs and host steps alike, before it counts as stuck. */
const STEP_GUARD = 10_000;

export interface ServedPlayOptions extends Pick<
  FreshRuntimeOptions,
  "seed" | "playerProfile" | "scriptStorage" | "initialSessionTimeMs"
> {
  /** How it must end; `halted` by default. */
  readonly ending?: "halted" | "failed";
  /** The length every medium reports once it loads; a play that meets media needs one. */
  readonly mediaDurationMs?: number;
  /**
   * At each wait, first: the permanent button to press, decided from the runner and every event so far, or `null` to
   * load a medium or observe time instead.
   */
  readonly press?: (runner: GeneratedPlayerRunner, events: readonly PlayerEvent[]) => number | null;
}

export interface ServedPlay {
  readonly held: HeldBuild;
  /** The runner where it ended. */
  readonly runner: GeneratedPlayerRunner;
  readonly events: readonly PlayerEvent[];
  /** Its save where it ended. */
  readonly save: string;
}

/**
 * `script` played on its generated build to its end, as the Playroom serves a session nobody answers: at each wait, a
 * permanent button `press` gives, else a load report for a medium not yet loaded, else an observation at the next
 * deadline, with each playing medium sampled at normal speed every 250 ms. Reading times are immediate. Work the
 * session can run is run first; each wait that needs a host step then goes through the session's save.
 */
export async function servedPlay(
  script: string | readonly ProjectSourceFile[],
  options: ServedPlayOptions = {},
): Promise<ServedPlay> {
  const { ending = "halted", mediaDurationMs, press, ...fresh } = options;
  const held = await heldBuildOf(
    generatedBuildOf(typeof script === "string" ? script : { files: script }),
  );
  let runner = held.fresh({ ...fresh, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 });
  const events: PlayerEvent[] = [...runner.run().events];
  // A step leaves the session running until it runs; a wait with a block due is runnable too.
  for (let steps = 0; ; steps += 1) {
    assert.ok(steps < STEP_GUARD, "the served play keeps waiting");
    const { status, runnable } = runner.view();
    if (status === "running" || (status === "waiting" && runnable)) {
      events.push(...runner.run().events);
      continue;
    }
    if (status !== "waiting") break;
    const save = saveOf(runner);
    runner = held.restore(save);
    assert.equal(saveOf(runner), save, "a restored wait writes the save it was restored from");
    events.push(...served(runner, events, mediaDurationMs, press));
  }
  assert.equal(runner.view().status, ending, JSON.stringify(runner.view().failure));
  return { held, runner, events, save: saveOf(runner) };
}

function served(
  runner: GeneratedPlayerRunner,
  events: readonly PlayerEvent[],
  mediaDurationMs: number | undefined,
  press: ServedPlayOptions["press"],
): readonly PlayerEvent[] {
  const buttonId = press?.(runner, events) ?? null;
  if (buttonId !== null) {
    const pressed = runner.pressPermanentButton(buttonId);
    assert.equal(pressed.outcome.kind, "pressed");
    return pressed.events;
  }
  const view = runner.view();
  const media = view.backgroundActions.flatMap((action) =>
    action.kind === "media" ? [action.media] : [],
  );
  const unloaded = media.find((medium) => !medium.loaded);
  if (unloaded !== undefined) {
    assert.ok(mediaDurationMs !== undefined, "a play that meets media needs mediaDurationMs");
    const loaded = runner.reportMediaLoad(unloaded.mediaId, {
      kind: "loaded",
      durationMs: mediaDurationMs,
    });
    assert.equal(loaded.outcome.kind, "accepted");
    return loaded.events;
  }
  const playing = media.filter((medium) => medium.state === "running");
  const deadlines = runtimeTimedWork(view).flatMap((work) =>
    work.kind === "media" ? [] : [work.deadlineMs],
  );
  if (playing.length > 0) deadlines.push(view.observedSessionTimeMs + MEDIA_OBSERVATION_STEP_MS);
  assert.ok(deadlines.length > 0, "only time, media and permanent buttons serve a wait");
  const nowMs = Math.min(...deadlines);
  const reports = playing.flatMap((medium) => {
    const last = medium.points.at(-1)!;
    return nowMs > last.atMs
      ? [
          {
            mediaId: medium.mediaId,
            segment: medium.segment,
            progressMs: last.progressMs + (nowMs - last.atMs),
          },
        ]
      : [];
  });
  const observed = runner.observeTime(nowMs, reports);
  assert.equal(observed.outcome.kind, "observed");
  return observed.events;
}
