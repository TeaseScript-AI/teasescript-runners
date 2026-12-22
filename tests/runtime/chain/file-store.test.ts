import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";
import baseTest from "node:test";

import type { RuntimeFileStoreActionSnapshot } from "../../../src/runtime/actions/model.js";
import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { FileStoreConstant } from "../../../src/runtime/entries/file-store.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { isPlainRecord } from "../../../src/runtime/values/plain-data.js";
import { PlayHost } from "../../helpers/generated-play/fixtures.js";
import { expectedTest, playFixture } from "../../helpers/expected-play/expected-play.js";
import {
  generatedFixture,
  waitingCorePlan,
  waitingFixture,
  waitingPlan,
} from "../../helpers/generated-waiting/waiting-side.js";
import { type Answers, answering, savesOf } from "./answered-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// File conversions in a session of generated code: `fileFromBase64`, `fileToBase64`, `hashFile`, and `toJson` and
// `fromJson` with files, each run again at its re-entry with the host's answer, played as their rows state over the
// listed `file-*` fixtures in `tests/helpers/generated-waiting/modules/`, with the host's answers stored, read, hashed
// or failed.

const expected = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

/** The fixtures compiled with the candidate type core, which reads a `fromJson` as its default's type. */
const CORE_COMPILED = new Set(["file-json-typed"]);

/** The answer a host that holds every file gives: stored under fresh references, read, or hashed. */
function held(action: RuntimeFileStoreActionSnapshot, host: PlayHost) {
  if (action.operation === "store")
    return { kind: "stored", references: action.files.map(() => host.freshReference("file")) };
  return action.operation === "read"
    ? { kind: "read", files: action.references.map((reference) => host.fileBytes(reference)) }
    : { kind: "hashed", hashes: action.references.map((reference) => host.fileHash(reference)) };
}

/**
 * Fixture `name` played against the test's next row, its file stores answered by `answers`, saved, restored and forked
 * at every stop: its ending and failure code, and `saved()`, its build and the save a session of generated code writes
 * after each of its operations.
 */
async function play(name: string, answers: Answers<"fileStore">) {
  const plan = CORE_COMPILED.has(name) ? waitingCorePlan(name) : waitingPlan(name);
  const played = await playFixture(name, {
    fresh: FRESH,
    operations: [{ kind: "run" }],
    more: answering("fileStore", answers),
    continued: true,
    plan,
  });
  const saved = async () => {
    const fixture = await generatedFixture(plan);
    const build = loadBuild(fixture.plan, fixture.table, fixture.program);
    const operations = played.operations.map(({ operation }) => operation);
    return { build, saves: savesOf(build, FRESH, operations) };
  };
  return { ending: played.ending, code: played.failure?.code, saved };
}

expected(
  "a host that cannot keep a file gives its default, warning, or fault, and a typed fromJson reads as its type",
  async () => {
    // A store that fails owes its default (`TSW019`); the default text is no stored file, so hashing it fails at once.
    const store = await play("file-roundtrip", (action, index, host) =>
      index === 0 ? { kind: "failed" } : held(action, host),
    );
    assert.deepEqual([store.ending, store.code], ["failed", "TSR059"]);
    assert.equal(
      JSON.parse((await store.saved()).saves.at(-1)!).state.interactionResultHandoff,
      null,
    );
    // The defaults' stores fail too: each default runs, a waiting one included.
    const defaults = await play("file-json-defaults", (action, _index, host) =>
      action.operation === "store" ? { kind: "failed" } : held(action, host),
    );
    assert.equal(defaults.ending, "halted");
    // `fromJson` read as an object type, its default repairing by it.
    const typedPlay = await play("file-json-typed", (action, _index, host) => held(action, host));
    assert.equal(typedPlay.ending, "halted");
  },
);

/** `value`, a record of a save's plain data. */
function record(value: unknown): Record<string, unknown> {
  assert.ok(isPlainRecord(value));
  return value;
}

/** The bottom frame of a save's chain. */
function bottomFrame(state: Record<string, unknown>): Record<string, unknown> {
  assert.ok(Array.isArray(state.chain));
  return record(state.chain[0]);
}

expected("a save holds a file store waiting and settled at its re-entry", async () => {
  // The hash fails, a fault of its re-entry; the stops before: the store waiting and settled, the hash waiting, settled.
  const { ending, code, saved } = await play("file-roundtrip", (action, index, host) =>
    index === 1 ? { kind: "failed" } : held(action, host),
  );
  const { saves } = await saved();
  const [waiting, settled] = saves;
  assert.deepEqual(JSON.parse(waiting!).state.foregroundAction, {
    kind: "fileStore",
    actionId: 1,
    place: 1,
    createdAtMs: 0,
    requestEventSequence: 1,
    operation: "store",
    files: [{ type: "image/png", base64: "iVBORw0KGgoAAAANSUhEUg==" }],
    references: [],
  });
  assert.deepEqual(JSON.parse(settled!).state.interactionResultHandoff, {
    actionKind: "fileStore",
    actionId: 1,
    place: 1,
    result: { kind: "list", items: ["test-file-1"] },
  });
  assert.deepEqual(JSON.parse(settled!).state.storedFiles, ["test-file-1"]);
  // The failed session holds the answer its fault was applying, its frame at `2i`.
  assert.deepEqual([ending, code], ["failed", "TSR085"]);
  const failed = saves.at(-1)!;
  assert.deepEqual(
    [
      bottomFrame(JSON.parse(failed).state).place,
      JSON.parse(failed).state.interactionResultHandoff,
    ],
    [14, { actionKind: "fileStore", actionId: 2, place: 15, result: null }],
  );
});

test("a completion is checked against its request: an unvouched file changes nothing, a replay reports it already settled, an older action's is stale", async () => {
  const fixture = await waitingFixture("file-roundtrip");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const session = createFreshGeneratedSession(build, FRESH);
  session.run();
  const before = session.exportSave();
  const request = (references: readonly string[]) => ({
    actionId: 1,
    actionKind: "fileStore",
    payload: { kind: "stored", references },
  });
  const host = new PlayHost();
  const options = { capturedMedia: host.admission };
  assert.equal(
    session.completeAction(request(["elsewhere-1"]), options).outcome.kind,
    "invalidPayload",
  );
  assert.equal(session.exportSave(), before);
  assert.equal(session.completeAction(request(["test-file-1"]), options).outcome.kind, "completed");
  const settled = session.exportSave();
  assert.equal(
    session.completeAction(request(["test-file-1"]), options).outcome.kind,
    "alreadySettled",
  );
  assert.equal(session.exportSave(), settled);
  session.run();
  // The next request is the hash's; the store's ID is an older one's now.
  session.completeAction(
    { actionId: 2, actionKind: "fileStore", payload: { kind: "hashed", hashes: ["0".repeat(64)] } },
    options,
  );
  assert.equal(
    session.completeAction(request(["test-file-1"]), options).outcome.kind,
    "staleAction",
  );
});

/** A program given a library whose file store entry `change` wraps. */
function wrapped(
  change: (rt: GeneratedLibrary) => GeneratedLibrary["fileStore"],
): (program: ProgramFunction<GeneratedLibrary>) => ProgramFunction<GeneratedLibrary> {
  return (program) => (rt) => program({ ...rt, fileStore: change(rt) });
}

test("a file store's constant names its own re-entry and its operands match its plan; anything else is a defect that ends the session", async () => {
  const fixture = await waitingFixture("file-roundtrip");
  for (const [change, message] of [
    [
      (rt: GeneratedLibrary): GeneratedLibrary["fileStore"] =>
        (constant: FileStoreConstant, place, value, files) =>
          rt.fileStore({ ...constant, resume: testPlace(15) }, place, value, files),
      /names the resume place 15, not its own re-entry/,
    ],
    [
      (rt: GeneratedLibrary): GeneratedLibrary["fileStore"] =>
        (constant, place, value) =>
          rt.fileStore(constant, place, value, true),
      /is given a files: its plan does not write/,
    ],
  ] as const) {
    const build = loadBuild(fixture.plan, fixture.table, wrapped(change)(fixture.program));
    const session = createFreshGeneratedSession(build, FRESH);
    assert.throws(() => session.run(), message);
    assert.throws(() => session.view(), /ended when one of its operations threw/);
  }
});
