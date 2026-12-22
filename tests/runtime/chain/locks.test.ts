import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";
import baseTest from "node:test";

import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { LockConstant } from "../../../src/runtime/entries/locks.js";
import { expectedTest, playFixture } from "../../helpers/expected-play/expected-play.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { rewrittenSave } from "../../helpers/runtime/rewritten-save.js";
import { type Answers, answering, savesOf } from "./answered-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Locks in a session of generated code: `encryptText`, `decryptText`, `encryptFile` and `decryptFile`, each run again at
// its re-entry with the host's answer, played as their rows state over the `lock-*` fixtures in
// `tests/helpers/generated-waiting/modules/`.

const expected = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

expected(
  "the lock fixtures no answered play covers play as their rows state, restored and forked at every stop",
  async () => {
    const played = await playFixture("lock-file", {
      fresh: FRESH,
      record: { answers: 20 },
      continued: true,
    });
    assert.equal(played.ending, "halted");
  },
);

/** The answer of a host that locks and opens what it is asked to, unless `instead` gives another by index. */
function held(
  instead: (index: number) => Readonly<Record<string, unknown>> | undefined,
): Answers<"lock"> {
  return (action, index, host) => {
    const answer = host.lockAnswer(action);
    assert.ok(answer !== null, `no answer for ${action.call}`);
    return instead(index) ?? answer;
  };
}

/**
 * `lock-text` played against the test's next row, its locks answered by `answers`, saved, restored and forked at every
 * stop: its build, ending and failure code, and the save a session of generated code writes after each operation.
 */
async function lockText(answers: Answers<"lock">) {
  const played = await playFixture("lock-text", {
    fresh: FRESH,
    operations: [{ kind: "run" }],
    more: answering("lock", answers),
    continued: true,
  });
  const fixture = await waitingFixture("lock-text");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const saves = savesOf(
    build,
    FRESH,
    played.operations.map(({ operation }) => operation),
  );
  return { build, ending: played.ending, code: played.failure?.code, saves };
}

expected(
  "a host that cannot lock fails, and the fault's save holds the answer it applied",
  async () => {
    const failed = await lockText(
      held((index) => (index === 0 ? { kind: "failed", reason: "unavailable" } : undefined)),
    );
    assert.deepEqual([failed.ending, failed.code], ["failed", "TSR086"]);
    const state = JSON.parse(failed.saves.at(-1)!).state;
    assert.deepEqual(
      [state.chain[0].place, state.interactionResultHandoff],
      [
        2,
        { actionKind: "lock", actionId: 1, place: 3, result: { kind: "list", items: ["failed"] } },
      ],
    );
  },
);

expected(
  "a lock not opened gives its default, one that asks again waits at its re-entry without the answered step's handoff, and a text edited into a save's handoff plays on as its answer",
  async () => {
    const { build, ending, saves } = await lockText(
      held((index) => (index === 1 ? { kind: "notOpened" } : undefined)),
    );
    assert.equal(ending, "halted");
    // The open without a password: its work step answered `ask`, then its dialog.
    const dialog = saves
      .map((text) => JSON.parse(text).state)
      .find((state) => state.foregroundAction?.phase === "ask");
    assert.deepEqual(
      [
        dialog?.foregroundAction.place,
        dialog?.foregroundAction.actionId,
        dialog?.lastSettlement.outcome,
        dialog?.interactionResultHandoff,
      ],
      [29, 4, "ask", null],
    );
    // A save edited by hand to hold a text its step did not give, written again so that its checksum is right: its
    // re-entry returns that text, which is no lock, so each open gives its default and the run waits in `slow`.
    const settled = rewrittenSave(saves[1]!, (state) => {
      // EVIDENCE: test fixture: this save holds the answered step's handoff.
      (state.interactionResultHandoff as { result: unknown }).result = {
        kind: "list",
        items: ["locked", "!!"],
      };
    });
    const session = restoreGeneratedSession(build, settled);
    session.run();
    assert.equal(session.view().foregroundAction?.kind, "delay");
  },
);

/** A library's lock entry as a caller that may give it any operands sees it. */
interface LooseLock {
  lock(...operands: unknown[]): ReturnType<GeneratedLibrary["lock"]>;
}

/** A program given a library whose lock entry `change` wraps. */
function wrapped(
  change: (rt: GeneratedLibrary) => GeneratedLibrary["lock"],
): (program: ProgramFunction<GeneratedLibrary>) => ProgramFunction<GeneratedLibrary> {
  return (program) => (rt) => program({ ...rt, lock: change(rt) });
}

test("a lock's constant names its own re-entry and its operands match its plan; anything else is a defect that ends the session", async () => {
  const fixture = await waitingFixture("lock-text");
  for (const [change, message] of [
    [
      (rt: GeneratedLibrary): GeneratedLibrary["lock"] =>
        (constant: LockConstant, place, ...operands) =>
          rt.lock({ ...constant, resume: testPlace(13) }, place, ...operands),
      /names the resume place 13, not its own re-entry/,
    ],
    [
      (rt: GeneratedLibrary): GeneratedLibrary["lock"] =>
        (constant, place, value, password, publicKey, key, timeLock) =>
          rt.lock(constant, place, value, password, publicKey, key, timeLock, "hint"),
      /is given a hint: its plan does not write one/,
    ],
    [
      (rt: GeneratedLibrary): GeneratedLibrary["lock"] =>
        (constant, place, value, password, publicKey, key, timeLock) => {
          const loose: LooseLock = rt;
          return loose.lock(constant, place, value, password, publicKey, key, timeLock);
        },
      /is not given its value and five more operands/,
    ],
  ] as const) {
    const build = loadBuild(fixture.plan, fixture.table, wrapped(change)(fixture.program));
    const session = createFreshGeneratedSession(build, FRESH);
    assert.throws(() => session.run(), message);
    assert.throws(() => session.view(), /ended when one of its operations threw/);
  }
});
