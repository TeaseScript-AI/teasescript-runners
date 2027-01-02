import assert from "node:assert/strict";
import baseTest, { after, before } from "node:test";

import { playerRuntimeStageImages } from "../../player/runtime/plan-metadata.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { photoSwatches, type PhotoSwatches } from "../../player/theme/node-vibrant/swatches.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

interface PreparedPhoto {
  readonly shown: Promise<string>;
  readonly swatches: Promise<PhotoSwatches | null>;
  release(): void;
}
let prepareStagePhoto: (source: string) => PreparedPhoto;
let preloadStagePhotos: (sources: readonly string[]) => () => void;
let stagePhotoCacheReadsOnly: (held: () => boolean) => () => void;

// The page this module runs in: downloads, Cache Storage, object URLs, images that decode, a canvas whose pixels are one
// green, and a worker that answers each photo with `page.worker`; by default it cannot measure it, as for SVG, so the
// page does, after the answers it owes.
type WorkerAnswer = (swatches: PhotoSwatches | null, pixels?: number) => void;
type WorkerRequest = { readonly data: ArrayBuffer };
const cannotMeasure = (_request: WorkerRequest, answer: WorkerAnswer): void => {
  page.answers++;
  setTimeout(() => {
    page.answers--;
    answer(null);
  });
};
/** A JPEG whose first byte `measuring` reads as its colour. */
const jpeg = (colour: number) =>
  new Blob([new Uint8Array([colour, 0, 0, 0])], { type: "image/jpeg" });
/** The swatches of a photo of one colour, told apart by `colour`. */
const swatch = (colour: number) =>
  photoSwatches(
    new Uint8ClampedArray(64 * 4).map((_, i) => [colour * 60, 200 - colour * 40, 90, 255][i % 4]!),
  );
/** A worker that measures a JPEG: its first byte as its colour, and its pixel count from `pixels`, else 100. */
const measuring =
  (pixels: ReadonlyMap<number, number> = new Map()) =>
  (request: WorkerRequest, answer: WorkerAnswer): void => {
    const colour = new Uint8Array(request.data)[0]!;
    page.answers++;
    setTimeout(() => {
      page.answers--;
      answer(swatch(colour), pixels.get(colour) ?? 100);
    });
  };
const BASE = "https://player.example/";
const absolute = (url: string) => new URL(url, BASE).href;
// A download or cached file whose content reads as a promise reaction, where Node's own response reads it over later
// turns of the event loop.
const fileResponse = (file: Blob) => Object.assign(new Response(null), { blob: async () => file });
// A write that is still going on after its download, as a large file's can, until `until` settles.
let heldWrite: { readonly url: string; readonly until: Promise<unknown> } | null = null;
// A download that is still going on, until `until` settles.
let heldDownload: { readonly url: string; readonly until: Promise<unknown> } | null = null;
class PageCache {
  readonly files = new Map<string, Blob>();
  async match(request: string) {
    const file = this.files.get(absolute(request));
    return file && fileResponse(file);
  }
  async put(request: string, response: Response) {
    const file = await response.blob();
    if (heldWrite?.url === absolute(request)) await heldWrite.until;
    this.files.set(absolute(request), file);
  }
  async keys() {
    return [...this.files.keys()].map((url) => new Request(url));
  }
  async delete(request: Request | string) {
    return this.files.delete(typeof request === "string" ? absolute(request) : request.url);
  }
}
const cacheStorage = new Map<string, PageCache>();
const caches = {
  async open(name: string) {
    let cache = cacheStorage.get(name);
    if (cache === undefined) cacheStorage.set(name, (cache = new PageCache()));
    return cache;
  },
  async delete(name: string) {
    return cacheStorage.delete(name);
  },
};
const photoCache = () => cacheStorage.get("teasescript-stage-photos");
const page = {
  draws: 0,
  downloads: new Array<string>(),
  created: new Set<string>(),
  revoked: new Set<string>(),
  offline: false,
  worker: cannotMeasure,
  /** The worker answers that `cannotMeasure` still owes. */
  answers: 0,
  /** The files downloads give, by address; any other is a small PNG. */
  files: new Map<string, Blob>(),
  decodes: 0,
  measures: 0,
};
/** While set, every decode waits for it. */
let decoding: Promise<unknown> | null = null;
const downloadsOf = (source: string) => page.downloads.filter((url) => url === source).length;
/**
 * Waits until the photos have done what they can, such as the preloader's downloads and measuring: turns of the event
 * loop until no worker answer is due. Every other step of the page is a promise reaction, done within its turn however
 * slowly the process runs; a write `heldWrite` holds stays held.
 */
const preloaded = async () => {
  do await new Promise((resolve) => setImmediate(resolve));
  while (page.answers > 0);
};
const saved = {
  fetch: globalThis.fetch,
  createObjectURL: URL.createObjectURL,
  revokeObjectURL: URL.revokeObjectURL,
};
before(async () => {
  globalThis.fetch = async (input) => {
    if (String(input).includes("unreachable") || page.offline)
      throw new TypeError("Failed to fetch");
    page.downloads.push(String(input));
    if (heldDownload?.url === String(input)) await heldDownload.until;
    return fileResponse(
      page.files.get(String(input)) ?? new Blob([new Uint8Array(16)], { type: "image/png" }),
    );
  };
  // A file left from an earlier visit, which the Playroom's first use of its cache removes.
  await (
    await caches.open("teasescript-stage-photos")
  ).put("/files/earlier.jpg", fileResponse(new Blob([new Uint8Array(4)])));
  URL.createObjectURL = (blob) => {
    const url = saved.createObjectURL(blob);
    page.created.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    page.revoked.add(url);
    saved.revokeObjectURL(url);
  };
  Object.assign(globalThis, {
    caches,
    ImageDecoder: class {},
    OffscreenCanvas: class {},
    Worker: class {
      #listener: (event: { data: unknown }) => void = () => {};
      addEventListener(kind: string, listener: (event: { data: unknown }) => void) {
        if (kind === "message") this.#listener = listener;
      }
      postMessage(request: WorkerRequest & { readonly id: number }) {
        page.measures++;
        page.worker(request, (swatches, pixels = 0) =>
          this.#listener({ data: { id: request.id, pixels, swatches } }),
        );
      }
    },
    Image: class {
      src = "";
      naturalWidth = 4;
      naturalHeight = 2;
      decode = async () => {
        page.decodes++;
        await decoding;
      };
    },
    document: {
      baseURI: BASE,
      createElement: () => ({
        getContext: () => ({
          drawImage: () => page.draws++,
          getImageData: (_x: number, _y: number, width: number, height: number) => ({
            data: new Uint8ClampedArray(width * height * 4).map(
              (_, i) => [40, 160, 60, 255][i % 4]!,
            ),
          }),
        }),
      }),
    },
  });
  const module = await loadPlayerModule("player/vue/src/stage/stagePhotos.ts");
  assert.equal(typeof module.prepareStagePhoto, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export was checked callable just above.
  prepareStagePhoto = module.prepareStagePhoto as typeof prepareStagePhoto;
  // EVIDENCE: validation: the same checked module exports the preloader beside it.
  preloadStagePhotos = module.preloadStagePhotos as typeof preloadStagePhotos;
  assert.equal(typeof preloadStagePhotos, "function");
  // EVIDENCE: validation: the same checked module exports the cache's read-only switch beside it.
  stagePhotoCacheReadsOnly = module.stagePhotoCacheReadsOnly as typeof stagePhotoCacheReadsOnly;
  assert.equal(typeof stagePhotoCacheReadsOnly, "function");
});
after(() => {
  globalThis.fetch = saved.fetch;
  for (const name of ["caches", "ImageDecoder", "OffscreenCanvas", "Worker", "Image", "document"])
    Reflect.deleteProperty(globalThis, name);
  URL.createObjectURL = saved.createObjectURL;
  URL.revokeObjectURL = saved.revokeObjectURL;
});

test("a photo shows by an object URL of its download, which goes when the last hold on it goes", async () => {
  const shown = prepareStagePhoto("/files/forest.jpg");
  const again = prepareStagePhoto("/files/forest.jpg");
  const url = await shown.shown;
  assert.equal(await again.shown, url, "both holds share the photo");
  assert.equal(page.created.has(url), true);
  assert.notEqual((await shown.swatches)?.Vibrant, null, "the photo is measured");
  shown.release();
  assert.equal(page.revoked.has(url), false, "the photo is still held");
  again.release();
  assert.equal(page.revoked.has(url), true);
});

test("a photo shown again is not measured again, and a photo in the page's memory shows as it is", async () => {
  const first = prepareStagePhoto("data:image/png;base64,AAAA");
  assert.equal(await first.shown, "data:image/png;base64,AAAA");
  const swatches = await first.swatches;
  first.release();
  const draws = page.draws;
  const again = prepareStagePhoto("data:image/png;base64,AAAA");
  assert.equal(await again.swatches, swatches);
  await again.shown;
  assert.equal(page.draws, draws);
  again.release();
});

test("a photo that cannot be downloaded shows from its source for the Stage to load, without a colour", async () => {
  const photo = prepareStagePhoto("https://unreachable.example/sea.jpg");
  assert.equal(await photo.shown, "https://unreachable.example/sea.jpg");
  assert.equal(await photo.swatches, null);
  photo.release();
});

test("a preloaded photo is downloaded once into the cache, and its file is in memory only while the Stage holds it", async () => {
  const release = preloadStagePhotos(["/files/garden.jpg"]);
  await preloaded();
  assert.equal(downloadsOf("/files/garden.jpg"), 1);
  assert.equal(photoCache()!.files.has(absolute("/files/garden.jpg")), true);
  assert.equal(
    photoCache()!.files.has(absolute("/files/earlier.jpg")),
    false,
    "the file of an earlier visit was removed",
  );
  const draws = page.draws;
  const first = prepareStagePhoto("/files/garden.jpg");
  const url = await first.shown;
  const swatches = await first.swatches;
  assert.notEqual(swatches?.Vibrant, null, "the preloader measured the photo");
  first.release();
  assert.equal(page.revoked.has(url), true, "the file is not kept once the Stage lets it go");
  const again = prepareStagePhoto("/files/garden.jpg");
  assert.equal(page.created.has(await again.shown), true);
  assert.equal(await again.swatches, swatches);
  assert.equal(page.draws, draws, "the photo is not measured again");
  assert.equal(downloadsOf("/files/garden.jpg"), 1, "the Stage reads the file from the cache");
  again.release();
  release();
});

test("a photo shown while the preloader downloads it shares that download", async () => {
  const release = preloadStagePhotos(["/files/hill.jpg"]);
  const shown = prepareStagePhoto("/files/hill.jpg");
  shown.release();
  const again = prepareStagePhoto("/files/hill.jpg");
  await again.shown;
  assert.equal(downloadsOf("/files/hill.jpg"), 1);
  again.release();
  release();
});

test("without Cache Storage, a photo the preloader measured is downloaded and measured again when it shows", async () => {
  Reflect.deleteProperty(globalThis, "caches");
  page.worker = measuring();
  try {
    page.files.set("/files/pond.jpg", jpeg(1));
    const release = preloadStagePhotos(["/files/pond.jpg"]);
    await preloaded();
    page.files.set("/files/pond.jpg", jpeg(2));
    const shown = prepareStagePhoto("/files/pond.jpg");
    assert.equal(page.created.has(await shown.shown), true);
    assert.deepEqual(
      await shown.swatches,
      swatch(2),
      "its colours are those of the file downloaded to show it",
    );
    assert.equal(downloadsOf("/files/pond.jpg"), 2);
    shown.release();
    release();
  } finally {
    Object.assign(globalThis, { caches });
    page.worker = cannotMeasure;
  }
});

test("a new script's preload leaves only the files of the photos it names in the cache, also one still being written", async () => {
  let written!: (value?: unknown) => void;
  heldWrite = {
    url: absolute("/files/vault.jpg"),
    until: new Promise((resolve) => (written = resolve)),
  };
  const first = preloadStagePhotos(["/files/cellar.jpg", "/files/attic.jpg", "/files/vault.jpg"]);
  await preloaded();
  const second = preloadStagePhotos(["/files/attic.jpg", "/files/tower.jpg"]);
  first();
  written();
  heldWrite = null;
  await preloaded();
  assert.deepEqual([...photoCache()!.files.keys()].sort(), [
    absolute("/files/attic.jpg"),
    absolute("/files/tower.jpg"),
  ]);
  assert.equal(
    downloadsOf("/files/attic.jpg"),
    1,
    "a photo both scripts name is not downloaded again",
  );
  second();
});

test("a photo the new script shows while the earlier script's file of it is still being written stays in the cache", async () => {
  let written!: (value?: unknown) => void;
  heldWrite = {
    url: absolute("/files/well.jpg"),
    until: new Promise((resolve) => (written = resolve)),
  };
  const first = preloadStagePhotos(["/files/well.jpg"]);
  await preloaded();
  const second = preloadStagePhotos([]);
  first();
  // As from an image path the new script computes.
  const shown = prepareStagePhoto("/files/well.jpg");
  written();
  heldWrite = null;
  await shown.shown;
  await preloaded();
  assert.equal(downloadsOf("/files/well.jpg"), 1);
  assert.equal(photoCache()!.files.has(absolute("/files/well.jpg")), true);
  shown.release();
  second();
});

test("while the cache only reads, a photo it lacks shows without being kept, a kept one shows from it, and nothing is removed", async () => {
  const live = preloadStagePhotos(["/files/lantern.jpg"]);
  await preloaded();
  const before = [...photoCache()!.files.keys()].sort();
  assert.equal(before.includes(absolute("/files/lantern.jpg")), true);
  const end = stagePhotoCacheReadsOnly(() => true);
  try {
    const missed = prepareStagePhoto("/files/candle.jpg");
    assert.equal(page.created.has(await missed.shown), true, "the photo the cache lacks shows");
    const kept = prepareStagePhoto("/files/lantern.jpg");
    assert.equal(page.created.has(await kept.shown), true);
    const other = preloadStagePhotos(["/files/candle.jpg"]);
    await preloaded();
    assert.deepEqual([...photoCache()!.files.keys()].sort(), before, "the cache is as it was");
    assert.equal(downloadsOf("/files/lantern.jpg"), 1, "the kept photo comes from the cache");
    other();
    missed.release();
    kept.release();
  } finally {
    end();
  }
  // Once it writes again, the photo it lacked is kept when it shows.
  const shown = prepareStagePhoto("/files/candle.jpg");
  await shown.shown;
  await preloaded();
  assert.equal(photoCache()!.files.has(absolute("/files/candle.jpg")), true);
  shown.release();
  live();
});

test("a read begun before the cache only reads keeps its photo when its download ends after, as it would have", async () => {
  let delivered!: (value?: unknown) => void;
  heldDownload = { url: "/files/lamp.jpg", until: new Promise((resolve) => (delivered = resolve)) };
  const shown = prepareStagePhoto("/files/lamp.jpg");
  await preloaded();
  assert.equal(downloadsOf("/files/lamp.jpg"), 1, "the download is under way");
  const end = stagePhotoCacheReadsOnly(() => true);
  try {
    delivered();
    assert.equal(page.created.has(await shown.shown), true, "the photo shows");
    await preloaded();
    assert.equal(
      photoCache()!.files.has(absolute("/files/lamp.jpg")),
      true,
      "the live read's write settles",
    );
  } finally {
    end();
    heldDownload = null;
    shown.release();
  }
});

test("a removal that comes due while the cache only reads is not begun", async () => {
  let written!: (value?: unknown) => void;
  heldWrite = {
    url: absolute("/files/barn.jpg"),
    until: new Promise((resolve) => (written = resolve)),
  };
  const first = preloadStagePhotos(["/files/barn.jpg"]);
  await preloaded();
  // A new script's preload removes the barn's file once its write ends.
  const second = preloadStagePhotos(["/files/loft.jpg"]);
  await preloaded();
  const end = stagePhotoCacheReadsOnly(() => true);
  try {
    written();
    await preloaded();
    assert.equal(photoCache()!.files.has(absolute("/files/barn.jpg")), true, "no removal begun");
  } finally {
    end();
    heldWrite = null;
    first();
    second();
  }
});

test("a preloaded photo whose download failed is downloaded again when it shows", async () => {
  page.offline = true;
  const release = preloadStagePhotos(["/files/meadow.jpg"]);
  const missed = prepareStagePhoto("/files/meadow.jpg");
  assert.equal(await missed.shown, "/files/meadow.jpg", "the Stage loads it itself");
  assert.equal(await missed.swatches, null);
  missed.release();
  page.offline = false;
  const shown = prepareStagePhoto("/files/meadow.jpg");
  assert.equal(page.created.has(await shown.shown), true);
  assert.notEqual(await shown.swatches, null);
  shown.release();
  release();
});

test("a photo given up while the worker tries it gets no object URL", async () => {
  let answer!: () => void;
  const asked = new Promise<void>((resolve) => {
    page.worker = (_request, reply) => {
      answer = () => reply(null);
      resolve();
    };
  });
  const created = page.created.size;
  const release = preloadStagePhotos(["/files/given-up.svg"]);
  await asked;
  release();
  answer();
  await preloaded();
  page.worker = cannotMeasure;
  assert.equal(page.created.size, created);
});

test("the next photo the script names is decoded ahead, and the ones shown before stay decoded, two within 16 MiB", async () => {
  page.worker = measuring(new Map([[3, 5_000_000]]));
  for (const [colour, name] of ["a", "b", "c", "d"].entries())
    page.files.set(`/files/next-${name}.jpg`, jpeg(colour + 1));
  const release = preloadStagePhotos([
    "/files/next-a.jpg",
    "/files/next-b.jpg",
    "/files/next-c.jpg",
    "/files/next-d.jpg",
  ]);
  await preloaded();
  const a = prepareStagePhoto("/files/next-a.jpg");
  await a.shown;
  await preloaded();
  let before = new Set(page.created);
  const decodes = page.decodes;
  const b = prepareStagePhoto("/files/next-b.jpg");
  const kept = await b.shown;
  assert.equal(before.has(kept), true, "the photo after it was decoded before it was asked for");
  assert.equal(
    page.decodes,
    decodes + 1,
    "and is decoded again, as the browser may have let that decode go",
  );
  a.release();
  await preloaded();
  before = new Set(page.created);
  const again = prepareStagePhoto("/files/next-a.jpg");
  assert.equal(before.has(await again.shown), true, "the photo shown before is still decoded");
  assert.deepEqual(await again.swatches, swatch(1));
  b.release();
  const c = prepareStagePhoto("/files/next-c.jpg");
  assert.equal(before.has(await c.shown), false, "a photo of 20 MB decoded is not decoded ahead");
  await preloaded();
  again.release();
  assert.equal(
    page.revoked.has(kept),
    true,
    "the oldest of the photos kept goes when a third would stay",
  );
  c.release();
  release();
  page.worker = cannotMeasure;
});

test("decoding ahead waits until the photo the Stage waits for is decoded", async () => {
  page.worker = measuring();
  for (const [colour, name] of ["d", "e", "f"].entries())
    page.files.set(`/files/wait-${name}.jpg`, jpeg(colour + 1));
  const release = preloadStagePhotos([
    "/files/wait-d.jpg",
    "/files/wait-e.jpg",
    "/files/wait-f.jpg",
  ]);
  await preloaded();
  let decoded!: () => void;
  decoding = new Promise<void>((resolve) => (decoded = resolve));
  const e = prepareStagePhoto("/files/wait-e.jpg");
  try {
    await preloaded();
    const created = page.created.size;
    decoding = null;
    decoded();
    await e.shown;
    await preloaded();
    assert.equal(page.created.size, created + 1, "the photo after it is decoded ahead only then");
  } finally {
    decoding = null;
    decoded();
    e.release();
    release();
    page.worker = cannotMeasure;
  }
});

test("a decode ahead does not start while the Stage waits for another photo", async () => {
  page.worker = measuring();
  for (const [colour, name] of ["j", "k", "l"].entries())
    page.files.set(`/files/race-${name}.jpg`, jpeg(colour + 1));
  let read!: () => void;
  heldDownload = {
    url: "/files/race-k.jpg",
    until: new Promise<void>((resolve) => (read = resolve)),
  };
  const release = preloadStagePhotos([
    "/files/race-j.jpg",
    "/files/race-k.jpg",
    "/files/race-l.jpg",
  ]);
  const j = prepareStagePhoto("/files/race-j.jpg");
  let decoded!: () => void;
  let l: PreparedPhoto | undefined;
  try {
    await j.shown;
    // The photo after it is read ahead, slowly; meanwhile the Stage asks for another, whose decode is slow.
    await preloaded();
    decoding = new Promise<void>((resolve) => (decoded = resolve));
    l = prepareStagePhoto("/files/race-l.jpg");
    await preloaded();
    const created = page.created.size;
    heldDownload = null;
    read();
    await preloaded();
    assert.equal(
      page.created.size,
      created,
      "the photo read ahead is not decoded while the Stage waits",
    );
  } finally {
    decoding = null;
    decoded?.();
    heldDownload = null;
    read();
    j.release();
    l?.release();
    release();
    page.worker = cannotMeasure;
  }
});

test("photos kept decoded fit within 16 MiB together", async () => {
  page.worker = measuring(
    new Map([
      [1, 2_300_000],
      [2, 2_300_000],
      [3, 2_300_000],
    ]),
  );
  for (const [colour, name] of ["g", "h", "i"].entries())
    page.files.set(`/files/sum-${name}.jpg`, jpeg(colour + 1));
  const release = preloadStagePhotos(["/files/sum-g.jpg", "/files/sum-h.jpg", "/files/sum-i.jpg"]);
  await preloaded();
  const before = new Set(page.created);
  const g = prepareStagePhoto("/files/sum-g.jpg");
  await g.shown;
  await preloaded();
  const ahead = [...page.created].filter((url) => !before.has(url));
  assert.equal(ahead.length, 1, "the next photo is decoded ahead");
  const i = prepareStagePhoto("/files/sum-i.jpg");
  await i.shown;
  g.release();
  await preloaded();
  assert.equal(
    page.revoked.has(ahead[0]!),
    true,
    "two photos of 9.2 MB decoded are not kept together",
  );
  i.release();
  release();
  page.worker = cannotMeasure;
});

test("a photo of a script that names more than 32 is not measured again when it shows", async () => {
  page.worker = measuring();
  const sources = Array.from({ length: 34 }, (_, n) => `/files/long-${n}.jpg`);
  for (const source of sources) page.files.set(source, jpeg(1));
  const release = preloadStagePhotos(sources);
  await preloaded();
  const measures = page.measures;
  // The 32 measurements kept by address are those of the last photos read; the second's is no longer among them.
  const shown = prepareStagePhoto(sources[1]!);
  assert.deepEqual(await shown.swatches, swatch(1));
  assert.equal(page.measures, measures);
  shown.release();
  release();
  page.worker = cannotMeasure;
});

test("a file another script leaves out of the cache is not kept decoded, also while the Stage shows it", async () => {
  page.worker = measuring();
  page.files.set("/files/dune.jpg", jpeg(1));
  let release = preloadStagePhotos(["/files/dune.jpg"]);
  await preloaded();
  const shown = prepareStagePhoto("/files/dune.jpg");
  assert.deepEqual(await shown.swatches, swatch(1));
  const other = preloadStagePhotos([]);
  release();
  await preloaded();
  page.files.set("/files/dune.jpg", jpeg(2));
  release = preloadStagePhotos(["/files/dune.jpg"]);
  other();
  await preloaded();
  shown.release();
  const again = prepareStagePhoto("/files/dune.jpg");
  assert.deepEqual(await again.swatches, swatch(2));
  again.release();
  release();
  page.worker = cannotMeasure;
});

test("a photo's colours are its file's: a file the cache gets anew is measured anew", async () => {
  page.worker = measuring();
  page.files.set("/files/lake.jpg", jpeg(1));
  const release = preloadStagePhotos(["/files/lake.jpg"]);
  await preloaded();
  const first = prepareStagePhoto("/files/lake.jpg");
  assert.deepEqual(await first.swatches, swatch(1));
  first.release();
  release();
  // Another script leaves it out of the cache, and the file at its address changes.
  preloadStagePhotos([])();
  await preloaded();
  page.files.set("/files/lake.jpg", jpeg(2));
  const again = prepareStagePhoto("/files/lake.jpg");
  assert.deepEqual(await again.swatches, swatch(2));
  again.release();
  // The browser removes it from the cache, and the file at its address changes again.
  photoCache()!.files.delete(absolute("/files/lake.jpg"));
  page.files.set("/files/lake.jpg", jpeg(3));
  const third = prepareStagePhoto("/files/lake.jpg");
  assert.deepEqual(await third.swatches, swatch(3));
  third.release();
  page.worker = cannotMeasure;
});

test("the Stage images to load ahead are the script's image paths and its tag queries' candidates", () => {
  const { plan } = compilePlayerProject({
    files: [
      {
        path: "main.tease",
        source: [
          'showImage "images/hall.jpg"',
          'showImage tagged "bedroom~q4r8s", "punishment" > 3',
          'let name = "images/" + "attic.jpg"',
          "showImage name",
          'showImage "images/hall.jpg"',
          "hideImage",
          "exit",
        ].join("\n"),
      },
    ],
    images: [
      { path: "images/attic.jpg", keywords: [] },
      { path: "images/bedroom-soft.jpg", keywords: ["boudoir~q4r8s", "punishment: 1"] },
      { path: "images/garden.jpg", keywords: ["outdoor"] },
      { path: "images/hall.jpg", keywords: ["hall"] },
    ],
  });
  // The comparison is read when the script runs, so the soft bedroom, which has the tag under another name, may be the
  // pick; the computed attic is not known.
  assert.deepEqual(playerRuntimeStageImages(plan!), ["images/hall.jpg", "images/bedroom-soft.jpg"]);
});
