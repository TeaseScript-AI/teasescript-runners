import assert from "node:assert/strict";
import baseTest from "node:test";

import { CapturedMediaStore } from "../../player/media/captured-media.js";
import { loadAge, loadTlock } from "../../player/encryption/content-lock.js";
import { LockService } from "../../player/encryption/lock-service.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { CaptureService } from "../../player/media/session-camera.js";
import { FileStoreService, type FileStoreMedia } from "../../player/media/stored-files.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { servedBuild } from "../helpers/player/build-registry.js";
import { preparedSource } from "../helpers/prepared-plan.js";
import { serviceSection } from "../helpers/service-section.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A service's turn belongs to the session it began for (#4377): once the Playroom retires that session, as a lost
// connection or the player's Stop does before Start again or Continue, the next session's turn does not wait behind the
// retired session's work, and the retired turn's end neither sends its answer nor ends the next session's turn.

const urls = { create: () => "blob:", revoke: () => {} };
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const NOW_MS = Date.UTC(2026, 0, 1);
const png = () => new Blob([PNG_BYTES], { type: "image/png" });
const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function until(done: () => boolean, milliseconds: number): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (!done()) {
    if (Date.now() > deadline) return false;
    await pause(5);
  }
  return true;
}

const SERVICES = {
  capture: { op: "answerCapture", source: () => "let made = takePhoto()\nexit" },
  file: {
    op: "answerFileStore",
    source: (file: string) => `let photo = "${file}"\nlet made = fileToBase64(photo)\nexit`,
  },
  lock: {
    op: "answerLock",
    source: (file: string) =>
      `let photo = "${file}"\nlet made = encryptFile(photo, password: "p", publicKey: false, timeLock: false)\nexit`,
  },
} as const;

for (const kind of ["capture", "file", "lock"] as const)
  test(`${kind}: the next session's turn neither waits for a retired session's work nor ends with it`, async () => {
    const bridge = await inProcessBridge(undefined, servedBuild);
    const store = new CapturedMediaStore(null, urls, "unpublished");
    const file = store.add("image", png()).reference;
    const begin = async () =>
      bridge.start(
        await preparedSource(bridge, SERVICES[kind].source(file)),
        { wallClockMs: NOW_MS, storedFiles: [file] },
        false,
      );
    const state: { session: PlayerSession | null; generation: number } = {
      session: await begin(),
      generation: 1,
    };
    const opens: (() => void)[] = [];
    const gates = [0, 1].map(() => new Promise<void>((resolve) => opens.push(resolve)));
    let works = 0;
    const work = () => gates[works++]!;
    const sent: number[] = [];
    // A service reads the session only once its slot is free for a turn; `later` tasks run so far.
    let sessionReads = 0;
    let ran = 0;
    let service!: CaptureService | FileStoreService | LockService;
    const host = {
      session: () => (sessionReads++, state.session),
      generation: () => state.generation,
      section: serviceSection(
        bridge,
        () => state.session,
        (next) => {
          state.session = next;
          service.request();
        },
        (op) => {
          if (op === SERVICES[kind].op) sent.push(state.generation);
        },
      ),
      diagnostic: (diagnostic: { message: string }) => assert.fail(diagnostic.message),
      later: (task: () => void) =>
        setImmediate(() => {
          task();
          ran++;
        }),
    };
    const media: FileStoreMedia = {
      add: (...args) => store.add(...args),
      holds: (reference, holder) => store.holds(reference, holder),
      discard: (reference) => store.discard(reference),
      read: async (reference) => (await work(), store.read(reference)),
    };
    service =
      kind === "capture"
        ? new CaptureService(
            async () => (
              await work(),
              { kind: "captured", reference: store.add("image", png()).reference }
            ),
            { ...host, capturedMedia: store },
          )
        : kind === "file"
          ? new FileStoreService({ ...host, media })
          : new LockService({
              ...host,
              media,
              dialog: () => {},
              after: () => () => {},
              subtle: globalThis.crypto.subtle,
              crypto: {
                tlock: loadTlock,
                age: loadAge,
                fetch: async () => new Response("", { status: 500 }),
                nowMs: () => NOW_MS,
              },
            });
    try {
      service.request();
      assert.ok(await until(() => works === 1, 5_000), "the first session's work did not begin");
      // The Playroom retires the first session, then shows the next one under a new generation.
      service.reset();
      state.session = await begin();
      state.generation = 2;
      service.request();
      assert.ok(
        await until(() => works === 2, 5_000),
        "the next session's work waited behind the retired session's work",
      );
      opens[0]!();
      // The retired turn's end asks for a service, which finds the next session's turn under way.
      const [reads, tasks] = [sessionReads, ran];
      assert.ok(
        await until(() => ran > tasks, 5_000),
        "the retired turn's end asked for no service",
      );
      assert.equal(
        sessionReads,
        reads,
        "the retired turn's end let a second turn of the next session begin",
      );
      opens[1]!();
      assert.ok(
        await until(() => state.session!.state.status === "halted", 5_000),
        `the next session's answer was not taken (${state.session!.state.status})`,
      );
      assert.deepEqual(sent, [2], "only the next session's answer is sent");
    } finally {
      opens.forEach((open) => open());
      service.stop();
    }
  });
