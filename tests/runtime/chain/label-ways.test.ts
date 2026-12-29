import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { labelWaySource, labelWayTitle, labelWays } from "../../helpers/label-ways.js";
import { type Build, built, compiled, FRESH } from "./event-holds.cases.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A save after a block's or a function's `goto` of a label (#4438): each way in that runs, on generated code, in the
// release form and the debug form stepped through every statement stop and event hold.

type Command =
  | { readonly k: "run" | "step" }
  | { readonly k: "time"; readonly ms: number }
  | { readonly k: "press"; readonly buttonId: number }
  | { readonly k: "load"; readonly mediaId: number }
  | { readonly k: "answer"; readonly actionId: number };

interface Stop {
  readonly said: readonly string[];
  readonly status: string;
  readonly save: string | Error;
}

const held = (session: GeneratedRuntimeSession): boolean =>
  session.statementStop() !== null || session.eventStop() !== null;

const progress = (session: GeneratedRuntimeSession, ms: number) =>
  session
    .mediaPlaybackProjection()
    .filter((media) => media.state === "running" && media.loaded)
    .map((media) => ({
      mediaId: media.mediaId,
      segment: media.segment,
      progressMs: Math.min(ms, media.terminalProgressMs ?? Infinity),
    }));

function result(session: GeneratedRuntimeSession, command: Command) {
  switch (command.k) {
    case "run":
      return session.run();
    case "step":
      return session.step();
    case "time":
      return session.observeTime(command.ms, progress(session, command.ms));
    case "press":
      return session.pressPermanentButton(command.buttonId);
    case "load":
      return session.reportMediaLoad(command.mediaId, { kind: "loaded", durationMs: 200 });
    case "answer":
      return session.completeAction({
        actionId: command.actionId,
        actionKind: "interaction",
        interactionKind: "text",
        payload: { kind: "submittedText", submittedText: "t" },
      });
  }
}

function saidBy(session: GeneratedRuntimeSession, command: Command): readonly string[] {
  return result(session, command).events.flatMap((event) =>
    event.kind === "say" ? [event.text] : [],
  );
}

/**
 * The host's next command: until the jump, each button pressed once, each medium loaded once, else 100 ms more of
 * scene time up to 3 s; then each ask answered and each wait's deadline observed.
 */
function next(
  session: GeneratedRuntimeSession,
  jumped: boolean,
  done: Set<string>,
): Command | null {
  const view = session.view();
  if (view.status === "halted" || view.status === "failed") return null;
  if (view.status === "ready" || view.status === "running") return { k: "run" };
  const now = view.currentSessionTimeMs;
  if (!jumped) {
    const button = session
      .permanentButtonProjection()
      .find((shown) => !done.has(`b${shown.buttonId}`));
    if (button !== undefined) {
      done.add(`b${button.buttonId}`);
      return { k: "press", buttonId: button.buttonId };
    }
    const media = session
      .mediaPlaybackProjection()
      .find((m) => !m.loaded && !done.has(`m${m.mediaId}`));
    if (media !== undefined) {
      done.add(`m${media.mediaId}`);
      return { k: "load", mediaId: media.mediaId };
    }
    if (now < 3000) return { k: "time", ms: now + 100 };
  }
  const action = view.foregroundAction;
  if (action?.kind === "interaction") return { k: "answer", actionId: action.actionId };
  return { k: "time", ms: action?.kind === "delay" ? action.deadlineMs : now + 1000 };
}

/** The play of `build`: every command and the stop after it; in the debug form Step is armed and pressed at each hold. */
function play(build: Build, debug: boolean) {
  const session = createFreshGeneratedSession(build, FRESH);
  const commands: Command[] = [];
  const stops: Stop[] = [];
  const done = new Set<string>();
  let jumped = false;
  let firstAfterJump: number | null = null;
  const record = (command: Command): void => {
    const said = saidBy(session, command);
    if (said.some((text) => text.startsWith("arrived"))) jumped = true;
    commands.push(command);
    let save: string | Error;
    try {
      save = session.exportSave();
    } catch (error) {
      save = error instanceof Error ? error : new Error(String(error));
    }
    if (jumped && firstAfterJump === null && session.view().status !== "halted")
      firstAfterJump = stops.length;
    stops.push({ said, status: session.view().status, save });
  };
  if (debug) record({ k: "step" });
  for (let count = 0; count < 120; count += 1) {
    if (debug && held(session)) {
      record({ k: "step" });
      continue;
    }
    const command = next(session, jumped, done);
    if (command === null) break;
    record(command);
    const status = session.view().status;
    if (command.k !== "run" && status !== "halted" && status !== "failed" && !held(session))
      record({ k: "run" });
  }
  assert.equal(session.view().status, "halted");
  const first: number | null = firstAfterJump;
  if (!jumped || first === null) assert.fail("no stop after the jump");
  return { commands, stops, firstAfterJump: first };
}

/**
 * Each stop's save from the one before `arrived` on (in debug, the statement stop at `done`) restores, saves again
 * alike, and says and stops after it as the live one did.
 */
function checkStops(
  build: Build,
  debug: boolean,
  title: string,
  { commands, stops, firstAfterJump }: ReturnType<typeof play>,
) {
  stops.forEach((stop, index) => {
    if (index < firstAfterJump - 1 || stop.status === "ready") return;
    const at = `${title}, stop ${index}`;
    const save = stop.save;
    if (typeof save !== "string") assert.fail(`${at}: ${save.message}`);
    const restored = restoreGeneratedSession(build, save);
    assert.equal(restored.exportSave(), save, at);
    if (debug && !held(restored)) restored.step();
    const rest = commands
      .slice(index + 1)
      .map((command) => ({ said: saidBy(restored, command), status: restored.view().status }));
    assert.deepEqual(
      rest,
      stops.slice(index + 1).map(({ said, status }) => ({ said, status })),
      at,
    );
  });
}

const PLAYED = labelWays().filter(
  (row) =>
    ["plain", "twoSites", "chained", "twoEdges", "twoCues", "twoRegions", "deadThenLive"].includes(
      row.variant,
    ) && labelWaySource(row) !== null,
);

test("after a block's or a function's goto of a label every save restores and plays on", async () => {
  assert.equal(PLAYED.length, 64);
  for (const row of PLAYED) {
    const plan = compiled({ "main.tease": labelWaySource(row)! });
    for (const debug of [false, true]) {
      const title = `${labelWayTitle(row)} (${debug ? "debug" : "release"})`;
      const build = await built(plan, debug);
      const played = play(build, debug);
      checkStops(build, debug, title, played);
    }
  }
});
