import assert from "node:assert/strict";
import baseTest from "node:test";

import { wholeDuration } from "../../src/duration.js";
import { withTextLengthLimit } from "../../src/runtime/values/text-length.js";
import {
  createGeneratedPlayerSession,
  createPlayerRuntimeRestorePoint,
  playerRuntimeKeptStateJson,
  type PlayerRuntimeSession,
  submitPlayerRuntimeComposer,
} from "../../player/runtime/runtime-adapter.js";
import { playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import {
  readPlayerTransferFile,
  readPlayerTransferText,
  restoreSessionTransfer,
} from "../../player/persistence/session-transfer-read.js";
import {
  sessionMediumRecord,
  sessionTransferFile,
  sessionTransferFileName,
  sessionTransferText,
  type SessionTransfer,
  type SessionTransferMedium,
} from "../../player/persistence/session-transfer.js";
import {
  storageTransferFile,
  StorageTransferError,
} from "../../player/persistence/storage-transfer.js";
import type { PlainData } from "../helpers/generated-play/record.js";
import { generatedBuildOf, heldBuildOf } from "../helpers/player/generated-builds.js";
import { loadBuild, type ProgramFunction } from "../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../src/runtime/entries/library.js";
import { loadInstructionPlan } from "../../src/plan/load.js";
import { generatedTransferCases, SCOPE } from "../helpers/player/generated-transfer-cases.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const scope = "development-package:story";
const photo = "captured-media:11111111-1111-4111-8111-111111111111:1";
const held = "captured-media:22222222-2222-4222-8222-222222222222:3";
const locked = "captured-media:33333333-3333-4333-8333-333333333333:2";
const source = `let picture = "${held}"\nsay "Hello", instant\nlet name = askText "Your name?"\nsay "Hi \${name}", instant\nexit`;
const build = await heldBuildOf(generatedBuildOf(source));

const media: SessionTransferMedium[] = [
  {
    reference: photo,
    kind: "image",
    type: "image/png",
    width: 2,
    height: 3,
    durationMs: null,
    bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2]),
  },
  {
    reference: held,
    kind: "audio",
    type: "audio/webm",
    width: null,
    height: null,
    durationMs: 1_250,
    bytes: Uint8Array.from([1, 2, 3]),
  },
  {
    reference: locked,
    kind: "file",
    type: "application/octet-stream",
    width: null,
    height: null,
    durationMs: null,
    bytes: new Uint8Array(0),
  },
];

const ENTRIES: SessionTransfer["entries"] = [
  { key: "photo", value: photo },
  { key: "vault", value: { kind: "list", items: [locked, 3] } },
];
/** The session at its question, with saved values that hold a photo and a locked file. */
function transferAt(session: PlayerRuntimeSession): SessionTransfer {
  return {
    scope,
    release: null,
    name: "Story ✓",
    session: createPlayerRuntimeRestorePoint(session),
    entries: ENTRIES,
    media,
  };
}

async function bytesOf(blob: Blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

function refused(message: RegExp) {
  return (error: unknown) => error instanceof StorageTransferError && message.test(error.message);
}

test("an exported session reads back as it was, as a file or text, and restores at the same state", async () => {
  const session = createGeneratedPlayerSession(build.fresh({ scriptStorage: ENTRIES }));
  const transfer = transferAt(session);
  for (const gzip of [true, false]) {
    const fromFile = await readPlayerTransferFile(
      await bytesOf(await sessionTransferFile(transfer, gzip)),
    );
    const fromText = await readPlayerTransferText(await sessionTransferText(transfer, gzip));
    for (const read of [fromFile, fromText]) {
      assert.equal(read.kind, "session");
      if (read.kind !== "session") continue;
      assert.deepEqual(read.session, transfer);
      const restored = await restoreSessionTransfer(read.session, scope, async () => build);
      assert.equal(playerRuntimeKeptStateJson(restored), playerRuntimeKeptStateJson(session));
      assert.deepEqual(restored.transcriptEntries, session.transcriptEntries);
      assert.equal(playerRuntimeForeground(restored)?.kind, "ask-text");
    }
  }
  // A document longer than the import's reader takes goes out neither as a file nor as text (84933).
  const length = (await (await sessionTransferFile(transfer, false)).text()).length;
  for (const gzip of [true, false]) {
    const writes: (() => Promise<Blob | string>)[] = [
      () => sessionTransferFile(transfer, gzip),
      () => sessionTransferText(transfer, gzip),
    ];
    for (const write of writes)
      await assert.rejects(withTextLengthLimit(length - 1, write), {
        name: "StorageTransferError",
        message: "This session is too large to export.",
      });
  }
  // Each medium becomes the record it was, of the importing script's scope.
  const record = sessionMediumRecord(media[1]!, scope);
  assert.deepEqual(
    { ...record, data: await bytesOf(record.data) },
    {
      namespace: scope,
      reference: held,
      kind: "audio",
      mimeType: "audio/webm",
      size: 3,
      durationMs: 1_250,
      data: Uint8Array.from([1, 2, 3]),
    },
  );
  assert.equal(sessionTransferFileName("Story ✓", true), "Story-session.teasesession.json.gz");
  // A session as an earlier Playroom exported it names no release.
  // EVIDENCE: fixture: a session transfer's plain text is a JSON document with its saved values in `entries`.
  const { release: _release, ...earlier } = JSON.parse(
    await sessionTransferText(transfer, false),
  ) as { release: unknown; version: number; entries: PlainData[] };
  earlier.version = 1;
  const readEarlier = await readPlayerTransferText(JSON.stringify(earlier));
  assert.equal(readEarlier.kind === "session" && readEarlier.session.release, null);
  // Values its save does not hold are refused: its Continue would not play with them (155917 on #8059).
  const others = { ...transfer, entries: [...ENTRIES, { key: "wait", value: 1 }] };
  await assert.rejects(
    restoreSessionTransfer(others, scope, async () => build),
    refused(/damaged/),
  );
  // The same import reads saved data, which keeps its own format; a value from before durations were whole is read
  // whole (#4130).
  const data = {
    scripts: [{ scope, name: null, photos: [], entries: [{ key: "a", value: wholeDuration(1) }] }],
    images: [],
  };
  const text = await (await storageTransferFile(data, false)).text();
  const saved = await readPlayerTransferText(
    text.replace('"milliseconds":1', '"milliseconds":0.6'),
  );
  assert.deepEqual(saved.kind === "savedData" && saved.bundle, data);
  await assert.rejects(
    readPlayerTransferText('{"format":"teasescript-checkpoint"}'),
    refused(/not saved data or a session/),
  );
});

test("a session whose text holds half of a surrogate pair goes through a session file with its save unchanged", async () => {
  const half = await heldBuildOf(
    generatedBuildOf('let name = askText "Your name?"\nlet again = askText "Again?"\nexit'),
  );
  const answered = submitPlayerRuntimeComposer(
    createGeneratedPlayerSession(half.fresh({})),
    "\ud83d",
  )!;
  assert.equal(answered.outcome.kind, "completed");
  const transfer = { ...transferAt(answered.session), entries: [], media: [] };
  const save = transfer.session.checkpointJson;
  assert.ok(save.includes(String.raw`"\ud83d"`), save);
  const read = await readPlayerTransferFile(
    await bytesOf(await sessionTransferFile(transfer, false)),
  );
  assert.ok(read.kind === "session");
  assert.equal(read.session.session.checkpointJson, save);
  const restored = await restoreSessionTransfer(read.session, scope, async () => half);
  assert.equal(playerRuntimeKeptStateJson(restored), playerRuntimeKeptStateJson(answered.session));
});

test("a session file paused at a random draw is admitted at import, and as a kept session's save, still paused", async () => {
  // A host under `mayPause` paused this session at its timer's next round (#3027 step 6).
  const paused = generatedBuildOf(
    "let t = timer(duration: (1..=3) s, async: true, repeat: true)\nwait 5 s\nexit",
  );
  const loaded = loadInstructionPlan(paused.plan);
  assert.ok(loaded.kind === "valid");
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(paused.module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: `PROGRAM_HEAD` writes `program(rt)` as the module's default export.
  const program = imported.default as ProgramFunction<GeneratedLibrary>;
  const host = createFreshGeneratedSession(
    loadBuild(loaded.plan, JSON.parse(paused.table), program),
    { wallClockMs: 0 },
    undefined,
    { randomControl: { mayPause: true, filter: { kinds: ["timerRepeat"] } } },
  );
  host.run();
  host.observeTime(1000);
  const draw = host.view().randomDraw;
  assert.notEqual(draw, null);
  const save = host.exportSave();
  const held = await heldBuildOf(paused);
  held.readSave(save);
  const file = await sessionTransferText(
    {
      scope,
      release: null,
      name: null,
      session: { checkpointJson: save, events: [] },
      entries: [],
      media: [],
    },
    false,
  );
  const read = await readPlayerTransferText(file);
  if (read.kind !== "session") assert.fail(read.kind);
  const restored = await restoreSessionTransfer(read.session, scope, async () => held);
  assert.deepEqual(restored.state.randomDraw, draw);
});

test("a session of generated code's transfer restores with its build at its wait, and a save the reader refuses runs none of its program", async () => {
  // `wait-say` waits after its first line; its module counts the calls of its program factory, which a restore makes.
  const counted = (module: string): string => {
    const text = module.replace(
      "export default function program(rt) {",
      "export default function program(rt) {\n  globalThis.__transferPrograms = (globalThis.__transferPrograms ?? 0) + 1;",
    );
    assert.notEqual(text, module, "the count's anchor");
    return text;
  };
  const runs = (): number =>
    Number(Object.getOwnPropertyDescriptor(globalThis, "__transferPrograms")?.value ?? 0);
  const { build, text, kept, cases } = await generatedTransferCases(counted);
  const read = async (from: string) => {
    const result = await readPlayerTransferText(from);
    if (result.kind !== "session") assert.fail(result.kind);
    return result.session;
  };
  // The transfer carries the save the kept session holds, no second format.
  assert.equal(JSON.parse(text).checkpoint.format, "teasescript-save");
  const session = await read(text);
  assert.equal(session.session.checkpointJson, kept);
  const beforeRestore = runs();
  const restored = await restoreSessionTransfer(session, SCOPE, async () => build);
  // The restore runs the program factory once.
  assert.equal(runs(), beforeRestore + 1);
  assert.equal(restored.state.status, "waiting");
  assert.deepEqual(
    restored.transcriptEntries.map((entry) => entry.text),
    ["before"],
  );
  assert.equal(playerRuntimeKeptStateJson(restored), kept);
  // Each refusal's answer is the Worker table's (`player-bridge-transfer.test.ts`).
  for (const { name, stage, text: changed } of cases) {
    if (stage !== "review") continue;
    const refused = await read(changed);
    const before = runs();
    await assert.rejects(
      restoreSessionTransfer(refused, SCOPE, async () => build),
      name,
    );
    // A save the reader refuses runs no generated code; an ended one is restored, then refused.
    assert.equal(runs(), before + (name === "an ended session" ? 1 : 0), name);
  }
  // A reader failure no class names: damage in its sentence alone, the failure its cause (84933).
  const planted = new TypeError("A planted reader failure.");
  const failing = {
    ...build,
    restore: () => {
      throw planted;
    },
  };
  await assert.rejects(
    restoreSessionTransfer(session, SCOPE, async () => failing),
    (error) =>
      error instanceof StorageTransferError &&
      error.message ===
        "This session is damaged, so it can't continue. Export it again in the browser where it was played." &&
      error.cause === planted,
  );
  // Saved values other than the ones its save holds.
  const other = { ...session, entries: [{ key: "other", value: 1 }] };
  await assert.rejects(
    restoreSessionTransfer(other, SCOPE, async () => build),
    /^StorageTransferError: This session is damaged/u,
  );
});
