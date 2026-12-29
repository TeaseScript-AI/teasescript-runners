import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { playContinued } from "../../helpers/runtime/emitted-play.js";
import { opened } from "./timer-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const FRESH = { seed: 7 };
/** A deadline within a block's length of the largest safe integer. */
const FAR_MS = 9007199254740990;

/** `text` with its one `from` replaced by `to`. */
function replaceOnce(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, from);
  return text.replace(from, to);
}

// Each: the waiting fixture, its length in its source, the scene time it is asked for at, the failure's code and
// message, the line it names, and the scene time it fails at: the interrupted block's return.
const ROWS = [
  [
    "timer-block-bridge",
    "wait 3 s",
    1000,
    "TSR050",
    "This wait is too long for scene time to reach. Use a shorter duration.",
    6,
    4000,
  ],
  [
    "block-paced-say",
    ", 2 s",
    0,
    "TSR050",
    "This say pacing is too long for scene time to reach. Use a shorter pause.",
    1,
    1400,
  ],
  [
    "block-prepared-button",
    "timeout: 2 s",
    0,
    "TSR050",
    "This showButton timeout is too long for scene time to reach. Use a shorter timeout, or remove the timeout to wait without a time limit.",
    1,
    1400,
  ],
  [
    "block-prepared-form",
    "timeout: 2 s",
    0,
    "TSR052",
    "This askForm timeout is too long for scene time to reach. Use a shorter timeout, or remove 'timeout:' and 'onTimeout:' to wait without a time limit.",
    1,
    1400,
  ],
] as const;

for (const [name, length, askedAtMs, code, message, line, failedAtMs] of ROWS)
  test(`${name}: the parked action fails at the block's return with its request's fault, also restored and forked at every stop`, async () => {
    const source = readFileSync(`tests/helpers/generated-waiting/modules/${name}.tease`, "utf8");
    const far = replaceOnce(source, length, length.replace(/\d+ m?s$/, `${FAR_MS - askedAtMs} ms`));
    const { failure, session } = await playContinued(far, { ...FRESH, ending: "failed" });
    assert.deepEqual(
      [
        failure?.code,
        failure?.message,
        failure?.span.start.line,
        session.inspectState().state.currentSessionTimeMs,
      ],
      [code, message, line, failedAtMs],
    );
    // The fixture as written ends.
    await playContinued(source, FRESH);
  });

/** `session` run, then observed and run at each of `atMs`. */
function played(
  session: GeneratedRuntimeSession,
  atMs: readonly number[],
): GeneratedRuntimeSession {
  session.run();
  for (const at of atMs) {
    session.observeTime(at, []);
    session.run();
  }
  return session;
}

test("a blocking timer a block interrupted fails at the block's return with its own request's message", async () => {
  const { session } = await opened(
    `timer async 100 ms { wait 200 ms }\ntimer ${FAR_MS} ms\nexit`,
    FRESH,
  );
  const { failure } = played(session, [100, 300]).view();
  assert.deepEqual(
    [failure?.code, failure?.message, failure?.span.start.line],
    ["TSR050", "This timer is too long for scene time to reach. Use a shorter duration.", 1],
  );
});

test("the check judges the deadline the resumption publishes: one that rounds past the limit fails, one exactly at the limit waits there", async () => {
  const MAX = Number.MAX_SAFE_INTEGER;
  // Lengths are whole (#4130), so the fraction is measured: a block's popup answered half a millisecond after it was
  // shown. `MAX + 0.5` is no safe integer and rounds up past the limit; `(MAX - 1) + 1` is the limit itself.
  const answered = played(
    (await opened(`timer async 1 ms { showPopup "Go" }\nwait ${MAX} ms\nexit`, FRESH)).session,
    [1],
  );
  answered.observeTime(1.5, []);
  answered.completeAction({
    actionId: answered.view().foregroundAction!.actionId,
    actionKind: "interaction",
    interactionKind: "popup",
    payload: { kind: "activate" },
  });
  answered.run();
  const past = answered.view();
  assert.deepEqual(
    [past.status, past.failure?.code, past.failure?.message],
    ["failed", "TSR050", "This wait is too long for scene time to reach. Use a shorter duration."],
  );
  const at = played(
    (await opened(`timer async 1 ms { wait 1 ms }\nwait ${MAX - 1} ms\nexit`, FRESH)).session,
    [1, 2],
  );
  const waiting = at.view();
  assert.deepEqual(
    [
      waiting.status,
      waiting.foregroundAction?.kind === "delay" && waiting.foregroundAction.deadlineMs,
    ],
    ["waiting", MAX],
  );
  at.observeTime(MAX, []);
  at.run();
  assert.equal(at.view().status, "halted");
});

test("a resumed action's failure names its own file where its block is in another", async () => {
  const result = compileProject([
    { path: "main.tease", source: 'timer async 3 ms { wait 11 ms }\ncall "room.tease"\nexit' },
    { path: "room.tease", source: `\nwait ${FAR_MS - 2} ms\nend` },
  ]);
  assert.deepEqual(result.diagnostics, []);
  const build = await loadPlay(result.plan!, generateJavaScript(result.plan!));
  const { failure } = played(createFreshGeneratedSession(build, FRESH), [3, 14]).view();
  assert.deepEqual(
    [failure?.code, failure?.path, failure?.span.start.line],
    ["TSR050", "room.tease", 1],
  );
});
