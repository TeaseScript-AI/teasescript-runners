import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { RuntimeForegroundActionSnapshot } from "../../../src/runtime/actions/model.js";
import { mediaPlaybackProjection } from "../../../src/runtime/background/media-projection.js";
import {
  createFreshGeneratedSession,
  type GeneratedRunResult,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { PARKED_KINDS } from "../../../src/runtime/chain/waiting-kinds.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { expectedTest, fieldOf, play } from "../../helpers/expected-play/expected-play.js";
import {
  admitted,
  type OperationTrace,
  type PlayOperation,
  type PlayStep,
} from "../../helpers/expected-play/trace.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { PlayHost } from "../../helpers/generated-play/fixtures.js";
import { built } from "./event-holds.cases.js";
import {
  BLOCK_SOURCES,
  CASES,
  type Case,
  FORMS,
  FRESH,
  IMPOSSIBLE,
  type Input,
  TRANSFER,
} from "./reentry-blocks.cases.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A file conversion or a lock beside a block (#3021), on generated code: the family of `reentry-blocks.cases.ts`
// played as its rows state, the interpreter's, and the saves it reaches as the reader takes or refuses them.

const expected = expectedTest(import.meta.url);
const run: PlayOperation = { kind: "run" };

/** The host's answer to `action` in the foreground: a lock or a file conversion as `play.ts` answers, an ask's text. */
function answerOf(action: unknown, host: PlayHost) {
  // EVIDENCE: invariant: a projected action is the session's, in today's snapshot shape.
  const known = action as RuntimeForegroundActionSnapshot;
  switch (known.kind) {
    case "lock": {
      const answer = host.lockAnswer(known);
      assert.ok(answer !== null, `no answer for ${known.call}`);
      return answer;
    }
    case "fileStore":
      return known.operation === "store"
        ? { kind: "stored", references: known.files.map(() => host.freshReference("file")) }
        : known.operation === "read"
          ? { kind: "read", files: known.references.map((name) => host.fileBytes(name)) }
          : { kind: "hashed", hashes: known.references.map((name) => host.fileHash(name)) };
    case "interaction":
      return {
        kind: "submittedText",
        submittedText: known.interactionKind === "password" ? "pw" : "Ada",
      };
    default:
      throw new Error(`no answer for ${known.kind}`);
  }
}

/** The completion of `action` with `payload`, an ask's naming its kind. */
function completion(action: PlainData, payload: Readonly<Record<string, unknown>>): PlayOperation {
  const kind = fieldOf(action, "kind");
  const interactionKind = fieldOf(action, "interactionKind");
  return {
    kind: "completeAction",
    request: {
      actionId: fieldOf(action, "actionId"),
      actionKind: kind,
      ...(kind === "interaction" ? { interactionKind } : {}),
      payload,
    },
  };
}

/** The scene time `nowMs` observed, with each running, loaded medium's progress up to it for `media`. */
function observed(before: readonly OperationTrace[], nowMs: number, media: boolean): PlayOperation {
  const backgroundActions: unknown = fieldOf(before.at(-1)!.state, "backgroundActions");
  const reports = media
    ? mediaPlaybackProjection({
        // EVIDENCE: invariant: a projected state's background actions are the session's, which the projection reads.
        backgroundActions: backgroundActions as Parameters<
          typeof mediaPlaybackProjection
        >[0]["backgroundActions"],
      })
        .filter((item) => item.state === "running" && item.loaded)
        .map((item) => ({
          mediaId: item.mediaId,
          segment: item.segment,
          progressMs: Math.min(nowMs, item.terminalProgressMs ?? Infinity),
        }))
    : [];
  return { kind: "observeTime", nowMs, reports };
}

/** The operation `input` makes from the play so far. */
function operationOf(
  input: Input,
  before: readonly OperationTrace[],
  host: PlayHost,
): PlayOperation {
  const last = before.at(-1)!;
  if (input === "answer" || input === "answerSuspended") {
    const action =
      input === "answer"
        ? fieldOf(last.state, "foregroundAction")
        : fieldOf(last.interrupt, "action");
    assert.ok(action !== undefined && action !== null, `${input}: no action`);
    return completion(action, answerOf(action, host));
  }
  switch (input[0]) {
    case "answerAs":
      return completion(fieldOf(last.state, "foregroundAction")!, input[1]);
    case "time":
      return observed(before, input[1], input[2] === "media");
    case "press":
      return { kind: "pressPermanentButton", buttonId: input[1] };
    case "load":
      return {
        kind: "reportMediaLoad",
        mediaId: input[1],
        report: { kind: "loaded", durationMs: input[2] },
      };
  }
}

/**
 * `row`'s play: a run, then each input with a run after it; then on to the end as a host plays, a delay's deadline
 * observed, a lock, a file conversion or an ask answered, else the time past every wait. Each operation is made once
 * per place, with one `PlayHost`, so the play's replays meet the same answers.
 */
function stepsOf(row: Case) {
  const host = new PlayHost();
  const made = new Map<number, PlayOperation>();
  const once =
    (make: (before: readonly OperationTrace[]) => PlayOperation) =>
    (before: readonly OperationTrace[]): PlayOperation => {
      if (!made.has(before.length))
        try {
          made.set(before.length, make(before));
        } catch (error) {
          throw new Error(`${row.id}, operation ${before.length}: ${String(error)}`);
        }
      return made.get(before.length)!;
    };
  const operations: PlayStep[] = [
    run,
    ...row.inputs.flatMap((input) => [once((before) => operationOf(input, before, host)), run]),
  ];
  const more = (before: readonly OperationTrace[]): PlayOperation | null => {
    const last = before.at(-1)!;
    const status = fieldOf(last.state, "status");
    if (status === "halted" || status === "failed") return null;
    if (last.operation.kind !== "run") return run;
    const action = fieldOf(last.state, "foregroundAction");
    const kind = fieldOf(action, "kind");
    return once(() => {
      if (kind === "delay") return observed(before, Number(fieldOf(action, "deadlineMs")), false);
      if (kind === "lock" || kind === "fileStore" || kind === "interaction")
        return completion(action!, answerOf(action!, host));
      return observed(before, Number(fieldOf(last.state, "currentSessionTimeMs")) + 6000, true);
    })(before);
  };
  return { operations, more };
}

/** `row` played against the test's next row, generated code's release form; with `continued`, at every stop too. */
async function played(row: Case, continued: boolean) {
  const plan = compileValidPlan(row.source, {}, row.warnings);
  const { module, table } = generateJavaScript(plan);
  return play({
    plan,
    source: row.source,
    program: { module, table },
    fresh: FRESH,
    ...stepsOf(row),
    ...(continued ? { continued: true } : {}),
  });
}

/** A decryption with no password, which asks for one after its work: the form the type checker refuses. */
const refused = (row: Case) => row.form.endsWith(":work-then-dialog");

expected(
  "each file conversion and lock beside a block plays as today's, saved, restored and forked at every stop",
  async () => {
    for (const row of CASES.filter((each) => !refused(each)))
      assert.equal((await played(row, true)).ending, "halted", row.id);
  },
);

expected(
  "each decryption with no password beside a block plays as today's, saved, restored and forked at every stop",
  async () => {
    for (const row of CASES.filter(refused))
      assert.equal((await played(row, true)).ending, "halted", row.id);
  },
);

test("every action form meets a block in each relation, or the relation is named impossible with its reason", () => {
  const relations = ["inside", "interrupts", "suspended", "queued"] as const;
  const held = new Set(CASES.map((row) => `${row.form} ${row.relation}`));
  for (const [form, first] of FORMS)
    for (const relation of relations)
      assert.ok(
        held.has(`${form} ${relation}`) !== Object.hasOwn(IMPOSSIBLE, `${first} ${relation}`),
        `${form} ${relation}`,
      );
  // A block's own file conversion and lock over each kind a block parks, and over none.
  for (const form of ["hashFile:work", "encryptText:dialog"])
    for (const parked of [...PARKED_KINDS, "none"])
      assert.ok(
        CASES.some(
          (row) => row.form === form && row.relation === "inside" && row.parked === parked,
        ),
        `${form} inside over ${parked}`,
      );
  for (const [block, held] of Object.entries(BLOCK_SOURCES))
    assert.deepEqual(
      CASES.filter((row) => row.block === block).map((row) => `${row.form} ${row.relation}`),
      held,
      block,
    );
});

expected(
  "a block's goto out of a lock's unfinished let plays to halted as today's, restored and forked at every stop before",
  async () => {
    // Its halted session's save is #4438's known difference: the play is continued at no stop, then up to the last.
    const whole = await played(TRANSFER, false);
    assert.equal(whole.ending, "halted");
    const plan = compileValidPlan(TRANSFER.source);
    const { module, table } = generateJavaScript(plan);
    const before = whole.operations.slice(0, -1).map(({ operation }) => operation);
    const continued = await play({
      plan,
      source: TRANSFER.source,
      program: { module, table },
      fresh: FRESH,
      operations: before,
      continued: true,
    });
    assert.equal(continued.ending, "given");
  },
);

/** A session of `source`'s release build after `operate`, saved: the save's text and its build. */
async function savedAt(source: string, operate: (session: GeneratedRuntimeSession) => void) {
  const build = await built(compileValidPlan(source), false);
  const session = createFreshGeneratedSession(build, FRESH);
  operate(session);
  return { build, text: session.exportSave() };
}

/** `session` run, its time observed at `nowMs`, and run. */
const runTo = (nowMs: number) => (session: GeneratedRuntimeSession) => {
  session.run();
  session.observeTime(nowMs);
  session.run();
};

test("a save of a block above a lock's re-entry, its ask parked, is restored as it was", async () => {
  const parked = CASES.find((row) => row.id === "encryptText:dialog under a block that waits")!;
  const { build, text } = await savedAt(parked.source, runTo(200));
  assert.equal(restoreGeneratedSession(build, text).exportSave(), text);
});

/** A run's events and where it stopped, as plain text to compare. */
function shown(session: GeneratedRuntimeSession, results: readonly GeneratedRunResult[]): string {
  const view = session.view();
  return JSON.stringify({
    events: results.flatMap((result) => result.events),
    status: view.status,
    action: view.foregroundAction,
    parked: view.interruptions[0]?.suspendedAction ?? null,
  });
}

/** `operation` applied to `session`. */
function applied(session: GeneratedRuntimeSession, operation: PlayOperation): void {
  switch (operation.kind) {
    case "run":
      session.run();
      break;
    case "observeTime":
      session.observeTime(operation.nowMs, operation.reports);
      break;
    case "completeAction":
      session.completeAction(operation.request, admitted(operation.admission, new PlayHost()));
      break;
    case "reportMediaLoad":
      session.reportMediaLoad(operation.mediaId, operation.report);
      break;
    case "pressPermanentButton":
      session.pressPermanentButton(operation.buttonId);
      break;
    default:
      throw new Error(`no ${operation.kind} in these plays`);
  }
}

expected(
  "in a debug build, one case per relation plays as today's, and at each stop Step and Step to event give Run's events and stop, each held place's save restoring",
  async () => {
    for (const id of [
      "encryptText:dialog inside over delay",
      "encryptText:dialog under a block that waits",
      "hashFile:work queued",
      "decryptText:work-then-dialog due at work, starting over its dialog",
    ]) {
      const row = CASES.find((each) => each.id === id)!;
      const plan = compileValidPlan(row.source);
      const { module, table } = generateJavaScript(plan, { form: "debug" });
      const trace = await play({
        plan,
        source: row.source,
        program: { module, table },
        fresh: FRESH,
        ...stepsOf(row),
      });
      const build = await built(plan);
      const session = createFreshGeneratedSession(build, FRESH);
      for (const [at, { operation }] of trace.operations.entries()) {
        const ran = session.fork();
        const target = shown(ran, [ran.run()]);
        for (const press of ["step", "stepToEvent"] as const) {
          const fork = session.fork();
          const results = [fork.step(), fork.run()];
          for (
            let held = 0;
            fork.statementStop() !== null || fork.eventStop() !== null;
            held += 1
          ) {
            assert.ok(held < 400, `${id}: ${press} ends`);
            const text = fork.exportSave();
            assert.equal(restoreGeneratedSession(build, text).exportSave(), text, `${id}: held`);
            results.push(press === "step" ? fork.step() : fork.stepToEvent());
          }
          assert.equal(shown(fork, results), target, `${id} at ${at}: ${press}`);
        }
        const runOn = session.fork();
        assert.equal(shown(runOn, [runOn.runOn()]), target, `${id} at ${at}: Run`);
        applied(session, operation);
      }
    }
  },
);
