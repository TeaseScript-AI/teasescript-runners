import assert from "node:assert/strict";
import baseTest from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import { calendarDuration, wholeDuration } from "../../src/duration.js";
import { CapturedMediaStore } from "../../player/media/captured-media.js";
import { CheckpointError } from "../../src/playback.js";
import { withTextLengthLimit } from "../../src/runtime/values/text-length.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint.js";
import {
  checkStorageTransferImages,
  bundleSavedScripts,
  collectSavedScript,
  remapCapturedMediaReferences,
  parseStorageTransfer,
  readStorageTransferFile,
  readStorageTransferText,
  storageBundle,
  storageTransferFile,
  storageTransferFileName,
  storageTransferText,
  storageTransferTextWithin,
  StorageTransferError,
  type StorageBundle,
} from "../../player/persistence/storage-transfer.js";
import { readPlayerTransferText } from "../../player/persistence/session-transfer-read.js";
import type { PlayerTransfer } from "../../player/persistence/session-transfer.js";
import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../src/index.js";
import { FakeMediaRepository } from "../helpers/player/media/fake-media-repository.js";
import { generatedStart } from "../helpers/player/generated-builds.js";
import { savedScriptStorage } from "../helpers/player/state-values.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);
// A refusal outside the saved-data reader's closed list reads this one sentence (`playerRefusal`).
const UNREADABLE =
  /^This saved data could not be read\. Export it again, then try importing the new file or text\.$/;

const photo = "captured-media:11111111-1111-4111-8111-111111111111:1";
const second = "captured-media:22222222-2222-4222-8222-222222222222:7";
const pngBytes = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 250, 251, 255,
]);

const entries: RuntimeScriptStorageEntrySnapshot[] = [
  { key: "player.score", value: 3 },
  { key: "unicode ✓ \u{1f600} lone \udfff", value: "ünïcødé \u{1f600} lone \ud800" },
  { key: "", value: "an empty key" },
  { key: "__proto__", value: { kind: "object", properties: [{ name: "__proto__", value: true }] } },
  {
    key: "player.flags",
    value: {
      kind: "dict",
      entries: [
        { key: "done", value: true },
        { key: photo, value: "a photo as a dict key" },
      ],
    },
  },
  { key: "album", value: { kind: "list", items: [photo, photo, second, null, 2.5] } },
  { key: "set", value: { kind: "set", items: ["a", 1] } },
  { key: "range", value: { kind: "range", start: 1, end: 5, inclusive: false } },
  { key: "duration", value: wholeDuration(1_500) },
  { key: "angle", value: { kind: "angle", degrees: 57.29577951308232 } },
  { key: "calendarDuration", value: calendarDuration({ months: 1, days: 2, milliseconds: 1_500 }) },
  { key: "date", value: { kind: "date", year: 2026, month: 10, day: 6 } },
  { key: "time", value: { kind: "time", hour: 23, minute: 59, second: 59, millisecond: 999 } },
  {
    key: "datetime",
    value: {
      kind: "datetime",
      year: 2026,
      month: 1,
      day: 2,
      hour: 3,
      minute: 4,
      second: 5,
      millisecond: 6,
    },
  },
  {
    key: "absoluteDateTime",
    value: { kind: "absoluteDateTime", epochMilliseconds: 1_790_000_000_000 },
  },
  { key: "script", value: { kind: "script", path: "rooms/cellar.tease" } },
  { key: "unresolved", value: "captured-media:33333333-3333-4333-8333-333333333333:1" },
];

const transfer: StorageBundle = {
  scripts: [
    { scope: "development-package:Example", name: "Example", photos: [photo, second], entries },
  ],
  images: [
    { reference: photo, bytes: pngBytes },
    // Large enough to span several encoding slices, with every byte value.
    {
      reference: second,
      bytes: Uint8Array.from({ length: 100_003 }, (_, index) => (index * 7) % 256),
    },
  ],
};

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

async function rejects(
  read: Promise<StorageBundle | PlayerTransfer> | (() => StorageBundle),
  message: RegExp,
) {
  await assert.rejects(
    async () => {
      await (typeof read === "function" ? read() : read);
    },
    (error: unknown) => error instanceof StorageTransferError && message.test(error.message),
  );
}

test("a file round trips every stored value type, shared photos, and their exact bytes", async () => {
  for (const gzip of [true, false]) {
    const file = await storageTransferFile(transfer, gzip);
    const bytes = await bytesOf(file);
    assert.equal(file.type, gzip ? "application/gzip" : "application/json;charset=utf-8");
    assert.equal(bytes[0] === 0x1f && bytes[1] === 0x8b, gzip, "gzip magic only when compressed");
    assert.deepEqual(await readStorageTransferFile(bytes), transfer);
  }
  // Independently decompressed, the file is the plain document.
  const gzipped = await bytesOf(await storageTransferFile(transfer, true));
  assert.equal(
    gunzipSync(gzipped).toString("utf8"),
    await (await storageTransferFile(transfer, false)).text(),
  );
});

test("text round trips compressed and as plain JSON, also when wrapped across lines", async () => {
  const compressed = await storageTransferText(transfer, true);
  assert.match(compressed, /^TSST1\.gzip\.[A-Za-z0-9_-]+$/u);
  assert.deepEqual(await readStorageTransferText(compressed), transfer);
  const wrapped = `\n  ${compressed.match(/.{1,76}/gu)!.join("\r\n")}\t\n`;
  assert.deepEqual(await readStorageTransferText(wrapped), transfer);

  const plain = await storageTransferText(transfer, false);
  assert.ok(plain.startsWith("{"));
  assert.deepEqual(await readStorageTransferText(` ${plain}\n`), transfer);
  // The text decodes with an independent base64url decoder to the same gzip document.
  const independent = Buffer.from(compressed.slice("TSST1.gzip.".length), "base64url");
  assert.equal(gunzipSync(independent).toString("utf8"), plain);
});

test("an export whose document is longer than the import's reader takes goes out neither as a file nor as text, and the player reads what to do", async () => {
  const several: StorageBundle = {
    scripts: [
      ...transfer.scripts,
      { scope: "development-package:Other", name: "Other", photos: [], entries: [] },
    ],
    images: transfer.images,
  };
  for (const [bundle, words] of [
    [transfer, "This Tease's saved data is too large to export."],
    [
      several,
      "This saved data is too large for one export. Untick some Teases and export them separately.",
    ],
  ] as const) {
    // The document's length in UTF-16 code units, as the reader decodes it to one string.
    const length = (await (await storageTransferFile(bundle, false)).text()).length;
    for (const gzip of [true, false]) {
      // A reader that takes exactly the document reads it back; one shorter refuses the hand-over, File and Text.
      const file = await withTextLengthLimit(length, () => storageTransferFile(bundle, gzip));
      assert.deepEqual(await readStorageTransferFile(await bytesOf(file)), bundle);
      const writes: (() => Promise<Blob | string>)[] = [
        () => storageTransferFile(bundle, gzip),
        () => storageTransferText(bundle, gzip),
      ];
      for (const write of writes)
        await assert.rejects(withTextLengthLimit(length - 1, write), {
          name: "StorageTransferError",
          message: words,
        });
    }
  }
});

test("text longer than a text can be fails with TSK004 before it is built, compressed and as plain JSON", async () => {
  const tooLarge = (error: unknown) =>
    error instanceof CheckpointError && error.info.code === "TSK004";
  for (const gzip of [true, false]) {
    const text = await storageTransferText(transfer, gzip);
    // The guard counts exactly: the text fits a limit of its own length, and not one shorter.
    assert.equal(await storageTransferTextWithin(transfer, gzip, text.length), text);
    await assert.rejects(storageTransferTextWithin(transfer, gzip, text.length - 1), tooLarge);
  }
});

test("the plain document keeps stored values readable, one saved value per line", async () => {
  const plain = await storageTransferText({ ...transfer, images: [] }, false);
  assert.ok(plain.includes(`\n{"key":"player.score","value":3}`));
  const document: unknown = JSON.parse(plain);
  assert.deepEqual(document, {
    format: "teasescript-script-storage",
    version: 3,
    scripts: [
      { scope: "development-package:Example", name: "Example", photos: [photo, second], entries },
    ],
    images: [],
  });
});

test("values edited by hand and a replaced photo are accepted, without any signature", async () => {
  const replacement = Uint8Array.from([0xff, 0xd8, 0xff, 1, 2, 3]);
  const edited = {
    format: "teasescript-script-storage",
    version: 2,
    scripts: [
      {
        scope: "development-package:Example",
        name: null,
        photos: [photo],
        entries: [
          { key: "player.score", value: 99 },
          { key: "album", value: { kind: "list", items: [photo] } },
        ],
      },
    ],
    images: [
      {
        reference: photo,
        byteLength: replacement.length,
        data: Buffer.from(replacement).toString("base64url"),
      },
    ],
  };
  const read = await readStorageTransferText(JSON.stringify(edited));
  assert.deepEqual(read.scripts, edited.scripts);
  assert.deepEqual(read.images, [{ reference: photo, bytes: replacement }]);
  // The same edit, compressed by another tool, reads as a file.
  assert.deepEqual(await readStorageTransferFile(gzipSync(JSON.stringify(edited))), read);
});

test("a file from before version 3 has each value under its key's text, which goes to the row of that key", async () => {
  const entries = [
    { key: "a", value: 1 },
    { key: "x~k3x9m", value: 2 },
  ];
  const keysOf = async (version: number) => {
    const script = { scope: "s", entries };
    const held = version === 1 ? script : { scripts: [{ ...script, name: null, photos: [] }] };
    return (
      await readStorageTransferText(
        JSON.stringify({ format: "teasescript-script-storage", version, ...held, images: [] }),
      )
    ).scripts[0]!.entries.map(({ key }) => key);
  };
  for (const version of [1, 2]) assert.deepEqual(await keysOf(version), ["a", "x~k3x9m~"]);
  assert.deepEqual(await keysOf(3), ["a", "x~k3x9m"]);
});

test("values saved before durations were whole are imported whole, of set members that become equal the first kept (#4130)", async () => {
  const fraction = (milliseconds: number) => ({ kind: "duration", milliseconds });
  const document = (items: unknown[]) => ({
    format: "teasescript-script-storage",
    version: 2,
    scripts: [
      {
        scope: "development-package:Example",
        name: null,
        photos: [],
        entries: [{ key: "pauses", value: { kind: "set", items } }],
      },
    ],
    images: [],
  });
  const read = await readStorageTransferText(
    JSON.stringify(document([fraction(0.6), fraction(2), fraction(1)])),
  );
  assert.deepEqual(read.scripts[0]!.entries, [
    { key: "pauses", value: { kind: "set", items: [wholeDuration(1), wholeDuration(2)] } },
  ]);
});

test("damaged files and text are refused with a message", async () => {
  const gzipped = await bytesOf(await storageTransferFile(transfer, true));
  await rejects(
    readStorageTransferFile(gzipped.slice(0, gzipped.length - 9)),
    /damaged or incomplete/,
  );
  await rejects(readStorageTransferFile(gzipped.slice(0, 40)), /damaged or incomplete/);
  // A flipped byte in the stored checksum, and one in the compressed data.
  for (const offset of [gzipped.length - 6, Math.floor(gzipped.length / 2)]) {
    const corrupt = gzipped.slice();
    corrupt[offset]! ^= 0x55;
    await rejects(readStorageTransferFile(corrupt), /damaged|not/);
  }
  // Bytes after the compressed document.
  await rejects(
    readStorageTransferFile(Uint8Array.from([...gzipped, 0x41])),
    /damaged or incomplete/,
  );
  await rejects(readStorageTransferFile(Uint8Array.from([0x7b, 0xff, 0x7d])), /not UTF-8/);
  await rejects(readStorageTransferFile(new TextEncoder().encode("not json")), /not valid JSON/);

  const text = await storageTransferText(transfer, true);
  await rejects(readStorageTransferText(text.slice(0, -10)), /damaged or incomplete/);
  await rejects(readStorageTransferText(`${text}==`), /damaged or incomplete/);
  await rejects(readStorageTransferText(`TSST1.gzip.+${text.slice(12)}`), /damaged or incomplete/);
  await rejects(readStorageTransferText("TSST1.gzip.AAAA"), /damaged or incomplete/);
  await rejects(readStorageTransferText("TSST2.gzip.AAAA"), /not saved data or a session exported/);
  await rejects(readStorageTransferText("hello"), /not saved data or a session exported/);
  await rejects(readStorageTransferText(""), /not saved data or a session exported/);
});

test("a document that is not valid saved data is refused in the player's terms, or with the export-again sentence", async () => {
  // A version 1 document of one script; its scope, values, and photos are checked as each script's in version 2.
  const base = {
    format: "teasescript-script-storage",
    version: 1,
    scope: "development-package:Example",
    entries,
    images: [],
  };
  const image = (fields: Record<string, unknown>) => ({
    ...base,
    images: [
      {
        reference: photo,
        byteLength: pngBytes.length,
        data: Buffer.from(pngBytes).toString("base64url"),
        ...fields,
      },
    ],
    entries: [{ key: "album", value: photo }],
  });
  const cases: [unknown, RegExp][] = [
    [[], /not saved data or a session exported/],
    [null, /not saved data or a session exported/],
    [{ ...base, format: "teasescript-checkpoint" }, /not saved data or a session exported/],
    [{ ...base, version: 4 }, /can't read this version of the exported saved data/],
    [{ ...base, version: "1" }, /can't read this version of the exported saved data/],
    [{ ...base, extra: true }, UNREADABLE],
    [{ format: base["format"], version: 1, scope: "s", entries: [] }, UNREADABLE],
    [{ ...base, scope: 7 }, UNREADABLE],
    [{ ...base, entries: {} }, UNREADABLE],
    [{ ...base, entries: [{ key: 1, value: 1 }] }, UNREADABLE],
    [{ ...base, entries: [{ key: "a", value: null }] }, UNREADABLE],
    [
      {
        ...base,
        entries: [
          { key: "a", value: 1 },
          { key: "a", value: 2 },
        ],
      },
      UNREADABLE,
    ],
    [{ ...base, entries: [{ key: "a", value: { kind: "timerHandle", timerId: 1 } }] }, UNREADABLE],
    [{ ...base, entries: [{ key: "a", value: { kind: "list" } }] }, UNREADABLE],
    [{ ...base, entries: [{ key: "a", value: 1, extra: 2 }] }, UNREADABLE],
    [{ ...base, images: {} }, UNREADABLE],
    [image({ extra: 1 }), UNREADABLE],
    [image({ reference: "captured-media:not-a-reference" }), UNREADABLE],
    [image({ reference: "images/room.png" }), UNREADABLE],
    [{ ...image({}), images: [...image({}).images, ...image({}).images] }, /listed twice/],
    [
      { ...image({}), entries: [{ key: "album", value: "no photo" }] },
      /Saved photo 1 is not a photo of any Tease/,
    ],
    [image({ byteLength: 0 }), UNREADABLE],
    [image({ byteLength: 1.5 }), UNREADABLE],
    [image({ byteLength: pngBytes.length + 1 }), /damaged or incomplete.*14 bytes instead of 15/],
    [image({ data: Buffer.from(pngBytes).toString("base64") + "==" }), UNREADABLE],
    [
      image({
        data:
          Buffer.from(pngBytes).toString("base64").replace(/=+$/u, "").replaceAll("/", "+") + "+",
      }),
      UNREADABLE,
    ],
    [image({ data: 42 }), UNREADABLE],
    // Stray bits after the last byte: "AB" decodes to one byte only when its low bits are zero.
    [image({ byteLength: 1, data: "AB" }), UNREADABLE],
  ];
  for (const [document, message] of cases) {
    await rejects(readPlayerTransferText(JSON.stringify(document)), message);
  }
  // The canonical single byte is accepted.
  const single = parseStorageTransfer(JSON.stringify(image({ byteLength: 1, data: "AA" })));
  assert.deepEqual(single.images, [{ reference: photo, bytes: Uint8Array.of(0) }]);
});

test("a refusal outside the saved-data reader's closed list reads the export-again sentence, the reader's own words its cause", async () => {
  const scripts = [{ scope: "a", name: "A", photos: [], entries: [{ key: "k", value: null }] }];
  const document = { format: "teasescript-script-storage", version: 2, scripts, images: [] };
  // The saved-value validator's refusal, which the reader does not word.
  assert.throws(() => storageBundle(document), {
    name: "Error",
    message: /^A saved value of A is invalid: entries\[0\]\.value must not be null\./,
  });
  await assert.rejects(
    readPlayerTransferText(JSON.stringify(document)),
    (error: unknown) =>
      error instanceof StorageTransferError &&
      UNREADABLE.test(error.message) &&
      error.cause instanceof Error &&
      error.cause.message.startsWith("A saved value of A is invalid:"),
  );
});

test("an export file name keeps only safe characters", () => {
  assert.equal(
    storageTransferFileName("development-package:My Script/../x", true),
    "development-package-My-Script-..-x-saved-data.teasestorage.json.gz",
  );
  assert.equal(storageTransferFileName("../", false), "tease-saved-data.teasestorage.json");
  assert.equal(storageTransferFileName("", true), "tease-saved-data.teasestorage.json.gz");
});

test("an export reads the saved values fresh with each stored photo once, never unsaved or foreign media", async () => {
  const urls = { create: () => "blob:", revoke: () => {} };
  const repository = new FakeMediaRepository();
  // An earlier run saved this photo, so it is stored durably in the script's namespace.
  const earlier = new CapturedMediaStore(repository, urls, "script");
  const saved = earlier.add("image", new Blob([pngBytes], { type: "image/png" })).reference;
  await earlier.promote([saved]);
  const foreignStore = new CapturedMediaStore(repository, urls, "another script");
  const foreign = foreignStore.add("image", new Blob([pngBytes], { type: "image/png" })).reference;
  await foreignStore.promote([foreign]);
  // This run took a photo that no save stored.
  const media = new CapturedMediaStore(repository, urls, "script");
  const unsaved = media.add("image", new Blob(["unsaved"], { type: "image/png" })).reference;
  const values = new Map<string, RuntimeScriptStorageEntrySnapshot["value"]>([
    ["album", { kind: "list", items: [saved, saved, unsaved] }],
    ["named", { kind: "dict", entries: [{ key: saved, value: foreign }] }],
    ["forged", "captured-media:not a reference"],
  ]);
  const provider = {
    scope: "script",
    load: async () => [...values].map(([key, value]) => ({ key, value })),
    write: async () => {},
    replace: async () => {},
    clear: async () => {},
  };
  const collected = await collectSavedScript(provider, media, "Script");
  assert.deepEqual(collected.script, {
    scope: "script",
    name: "Script",
    // Only the references that resolved to this script's stored photos are its photos.
    photos: [saved],
    entries: await provider.load(),
  });
  assert.deepEqual(
    collected.photos.map((photo) => photo.reference),
    [saved],
  );
  assert.equal(collected.missingPhotos, 3, "the unsaved, foreign, and forged references");
  assert.ok(collected.size > pngBytes.length, "the values and the photo");
  // A later save is part of the next export, not of this one.
  values.set("later", 1);
  assert.equal((await collectSavedScript(provider, media, null)).script.entries.length, 4);
  // The collected data is a valid export.
  const bundle = await bundleSavedScripts([collected]);
  assert.deepEqual(bundle.images, [{ reference: saved, bytes: pngBytes }]);
  assert.deepEqual(
    await readStorageTransferFile(await bytesOf(await storageTransferFile(bundle))),
    bundle,
  );
});

test("an import remaps a photo reference wherever a value can hold one, and nothing else", () => {
  const fresh = "captured-media:99999999-9999-4999-8999-999999999999:1";
  const references = new Map([[photo, fresh]]);
  const value: SerializableRuntimeValue = {
    kind: "object",
    properties: [
      { name: photo, value: photo },
      {
        name: "items",
        value: { kind: "list", items: [photo, { kind: "set", items: [photo, second] }] },
      },
      {
        name: "named",
        value: { kind: "dict", entries: [{ key: photo, value: { kind: "list", items: [photo] } }] },
      },
      { name: "script", value: { kind: "script", path: photo } },
    ],
  };
  const original = structuredClone(value);
  assert.deepEqual(remapCapturedMediaReferences(value, references), {
    kind: "object",
    properties: [
      { name: fresh, value: fresh },
      {
        name: "items",
        value: { kind: "list", items: [fresh, { kind: "set", items: [fresh, second] }] },
      },
      {
        name: "named",
        value: { kind: "dict", entries: [{ key: fresh, value: { kind: "list", items: [fresh] } }] },
      },
      // A script path is no place for a photo reference.
      { name: "script", value: { kind: "script", path: photo } },
    ],
  });
  assert.deepEqual(value, original, "the imported value is not changed in place");
  assert.equal(remapCapturedMediaReferences(photo, references), fresh);
  assert.equal(remapCapturedMediaReferences(second, references), second);
  assert.equal(remapCapturedMediaReferences(3, references), 3);

  // Nesting deeper than a recursive copy could go.
  let deep: SerializableRuntimeValue = photo;
  for (let depth = 0; depth < 200_000; depth += 1) deep = { kind: "list", items: [deep] };
  let remapped = remapCapturedMediaReferences(deep, references);
  for (let depth = 0; depth < 200_000; depth += 1) {
    assert.ok(remapped !== null && typeof remapped === "object" && remapped.kind === "list");
    remapped = remapped.items[0]!;
  }
  assert.equal(remapped, fresh);
});

test("an import's photos are checked by their bytes and decoded, one damaged photo refusing all", async () => {
  const decode = async (data: Blob) => {
    assert.equal(data.type, "image/png", "the type comes from the bytes");
    return { width: 3, height: 2 };
  };
  const [checked, ...rest] = await checkStorageTransferImages(transfer.images.slice(0, 1), decode);
  assert.equal(rest.length, 0);
  assert.equal(checked?.reference, photo);
  assert.deepEqual([checked?.width, checked?.height], [3, 2]);
  assert.deepEqual(new Uint8Array(await checked!.data.arrayBuffer()), pngBytes);
  // The second photo's bytes are no image.
  await rejects(
    checkStorageTransferImages(transfer.images, decode).then(() => transfer),
    /Saved photo 2 is damaged/,
  );
  // An image the browser cannot decode.
  await rejects(
    checkStorageTransferImages(transfer.images.slice(0, 1), async () => {
      throw new Error("cannot decode");
    }).then(() => transfer),
    /Saved photo 1 is damaged/,
  );
});

test("a deeply nested value a script saved moves as a file and as text", async () => {
  const depth = 5_000;
  let source: SerializableRuntimeValue = 1;
  for (let level = 0; level < depth; level += 1) source = { kind: "list", items: [source] };
  // The value comes from outside the script: a literal this deep is past the analysis limit (TSC012, V30 §13).
  const { session } = await generatedStart(
    'let nested = load("source" + "", default: 0)\nsave nested as "deep"\nexit',
    { scriptStorage: [{ key: "source", value: source }] },
  );
  assert.equal(session.state.status, "halted");
  const entries = savedScriptStorage(session).filter(({ key }) => key === "deep");
  assert.equal(entries.length, 1);
  let value: unknown = entries[0]!.value;
  for (let level = 0; level < depth; level += 1) {
    assert.ok(
      typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        value.kind === "list" &&
        "items" in value &&
        Array.isArray(value.items) &&
        value.items.length === 1,
      `level ${level}`,
    );
    value = value.items[0];
  }
  assert.equal(value, 1);
  const deep: StorageBundle = {
    scripts: [{ scope: "script", name: null, photos: [], entries }],
    images: [],
  };
  // Compared as JSON text written without recursion, since a recursive comparison cannot reach the bottom.
  const json = (data: StorageBundle) => serializeValidatedRuntimeJson(data);
  const expected = json(deep);
  for (const gzip of [true, false]) {
    const fromFile = await readStorageTransferFile(
      await bytesOf(await storageTransferFile(deep, gzip)),
    );
    assert.equal(json(fromFile), expected);
    assert.equal(
      json(await readStorageTransferText(await storageTransferText(deep, gzip))),
      expected,
    );
  }
});

test("several scripts move in one bundle, a shared photo once, and an older single-script file reads as one", async () => {
  const shared = { reference: photo, bytes: pngBytes };
  const bundle: StorageBundle = {
    scripts: [
      {
        scope: "development-package:first",
        name: "First",
        photos: [photo],
        entries: [{ key: "photo", value: photo }],
      },
      {
        scope: "development-package:second",
        name: null,
        photos: [photo],
        entries: [
          { key: "album", value: { kind: "list", items: [photo] } },
          { key: "score", value: 3 },
        ],
      },
    ],
    images: [shared],
  };
  for (const gzip of [true, false]) {
    assert.deepEqual(
      await readStorageTransferFile(await bytesOf(await storageTransferFile(bundle, gzip))),
      bundle,
    );
    assert.deepEqual(
      await readStorageTransferText(await storageTransferText(bundle, gzip)),
      bundle,
    );
  }
  // Collected scripts that share a photo carry it once.
  const blob = new Blob([pngBytes], { type: "image/png" });
  const collected = await bundleSavedScripts(
    bundle.scripts.map((script) => ({
      script,
      photos: [{ reference: photo, data: blob }],
      missingPhotos: 0,
      size: 1,
    })),
  );
  assert.deepEqual(collected.images, [shared]);
  // Two different photos under one reference cannot share it.
  await rejects(
    bundleSavedScripts([
      {
        script: bundle.scripts[0]!,
        photos: [{ reference: photo, data: blob }],
        missingPhotos: 0,
        size: 1,
      },
      {
        script: bundle.scripts[1]!,
        photos: [{ reference: photo, data: new Blob([Uint8Array.of(1, 2)]) }],
        missingPhotos: 0,
        size: 1,
      },
    ]),
    /different photos under the same name\. Export them separately\./,
  );
  // A version 1 file of one script.
  const older = {
    format: "teasescript-script-storage",
    version: 1,
    scope: "development-package:first",
    entries: [{ key: "photo", value: photo }],
    images: [
      {
        reference: photo,
        byteLength: pngBytes.length,
        data: Buffer.from(pngBytes).toString("base64url"),
      },
    ],
  };
  assert.deepEqual(await readStorageTransferFile(gzipSync(JSON.stringify(older))), {
    scripts: [
      { scope: "development-package:first", name: null, photos: [photo], entries: older.entries },
    ],
    images: [shared],
  });
  // Any invalid script refuses the whole bundle.
  const image = {
    reference: photo,
    byteLength: pngBytes.length,
    data: Buffer.from(pngBytes).toString("base64url"),
  };
  const document = (scripts: unknown, images: unknown[] = []) =>
    JSON.stringify({ format: "teasescript-script-storage", version: 2, scripts, images });
  const good = { scope: "a", name: "A", photos: [], entries: [{ key: "k", value: 1 }] };
  const holding = (photos: unknown) => ({
    scope: "b",
    name: "Bee",
    photos,
    entries: [{ key: "k", value: photo }],
  });
  for (const [scripts, images, message] of [
    [[], [], /contains no Teases/],
    [{}, [], /contains no Teases/],
    [[good, { ...good }], [], UNREADABLE],
    [[good, { scope: "b", name: 7, photos: [], entries: [] }], [], UNREADABLE],
    [[good, { scope: "b", name: null, entries: [] }], [], UNREADABLE],
    [
      [good, { scope: "b", name: "Bee", photos: [], entries: [{ key: "k", value: null }] }],
      [],
      UNREADABLE,
    ],
    [[good, holding({})], [image], UNREADABLE],
    [[good, holding([photo, photo])], [image], /A photo of Bee is listed twice/],
    [[good, holding([7])], [image], /A photo of Bee is not used by its saved values/],
    [[{ ...good, photos: [photo] }], [image], /A photo of A is not used by its saved values/],
    [[good, holding([photo])], [], /A photo of Bee is missing from this saved data/],
    // A photo no script owns, though a value holds its reference as text.
    [[good, holding([])], [image], /Saved photo 1 is not a photo of any Tease/],
  ] as const)
    await rejects(readPlayerTransferText(document(scripts, [...images])), message);
});

test("a reference a script holds without having the photo stays its text beside a script that has it", async () => {
  const blob = new Blob([pngBytes], { type: "image/png" });
  const owner = {
    script: { scope: "a", name: "A", photos: [photo], entries: [{ key: "photo", value: photo }] },
    photos: [{ reference: photo, data: blob }],
    missingPhotos: 0,
    size: 1,
  };
  const holder = {
    script: { scope: "b", name: "B", photos: [], entries: [{ key: "note", value: photo }] },
    photos: [],
    missingPhotos: 1,
    size: 1,
  };
  const bundle = await bundleSavedScripts([owner, holder]);
  const read = await readStorageTransferFile(await bytesOf(await storageTransferFile(bundle)));
  assert.deepEqual(
    read.scripts.map((script) => [script.scope, script.photos]),
    [
      ["a", [photo]],
      ["b", []],
    ],
  );
  assert.deepEqual(read.images, [{ reference: photo, bytes: pngBytes }]);
});
