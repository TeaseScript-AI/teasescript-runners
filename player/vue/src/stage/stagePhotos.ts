import { onScopeDispose, watch } from "vue";
import type { BridgeClient } from "../../../engine-bridge/client.js";
import { photoSwatches, type PhotoSwatches } from "../../../theme/node-vibrant/swatches.js";
import type { StagePhotoRequest, StagePhotoResponse } from "./stagePhotoWorker";

// Stage photos (docs/ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md "Stage and media presentation"), kept per source. Each is
// downloaded once into the Playroom's Cache Storage, from which a later read comes without a new download; one read
// serves both the Stage, as an object URL, and the measuring of its colours. Its file stays in memory while the Stage
// shows it or waits for it, or while it is kept decoded (`reserve`).

/** The photo is measured at this longest side: enough pixels for six swatches, few enough to stay cheap. */
const MEASURE_SIDE = 128;
/** The measurements of this many recent files are kept, so a photo shown again is not measured again. */
const CACHE_SIZE = 32;
/** A file's swatches, and its pixel count as the worker gives it (`StagePhotoResponse`), 0 where it gives none. */
interface Measurement {
  readonly swatches: PhotoSwatches | null;
  readonly pixels: number;
}
/**
 * Recent measurements: of a cached file by its address, forgotten when the page writes that address anew, and of a file
 * in the page's memory by its URL, whose content never changes. A download without the cache is measured each time.
 */
const measured = new Map<string, Measurement>();

/** The Playroom's Cache Storage of Stage photo files. */
const PHOTO_CACHE = "teasescript-stage-photos";
let photoCache: Promise<Cache | null> | undefined;
// Whether the cache only reads now, while Debug's rewind holds the session (`stagePhotoCacheReadsOnly`).
let readsOnly: () => boolean = () => false;

/**
 * Makes the cache only read while `held`, as while Debug's rewind holds the session (DEBUGGER.md "Rewind"): no write is
 * begun then (the first emptying, a mark of use, keeping a photo the cache lacks, which shows from its source, or a
 * removal); one the live session began before settles as it would have. Returns the function that ends it.
 */
export function stagePhotoCacheReadsOnly(held: () => boolean): () => void {
  readsOnly = held;
  return () => {
    if (readsOnly === held) readsOnly = () => false;
  };
}

/**
 * The Playroom's cache of Stage photo files, emptied when the page first uses it, so that a later visit downloads files
 * that changed meanwhile; `null` where the browser offers no Cache Storage, as outside a secure context, or refuses it.
 * Pages empty and open it one after another, so each page has a cache of its own: a page keeps using its cache after a
 * later page removed it by name, while two pages that opened it at the same moment would share one that either trims.
 */
function openPhotoCache(): Promise<Cache | null> | null {
  if (typeof caches === "undefined") return null;
  // A first opening empties the cache: none while it only reads.
  if (photoCache === undefined && readsOnly()) return null;
  const reset = async () => {
    await caches.delete(PHOTO_CACHE);
    return caches.open(PHOTO_CACHE);
  };
  const resetInTurn = async () =>
    "locks" in navigator ? await navigator.locks.request(PHOTO_CACHE, reset) : reset();
  photoCache ??= resetInTurn().catch(() => null);
  return photoCache;
}

/** Whether a source is a web address that Cache Storage keeps, unlike a file in the page's memory. */
function cacheable(source: string): boolean {
  return /^https?:$/u.test(new URL(source, document.baseURI).protocol);
}

/** A source's web address, by which Cache Storage keeps its file. */
function address(source: string): string {
  return new URL(source, document.baseURI).href;
}

// The photos being written into the cache, so a read of one waits for it instead of downloading it again.
const writing = new Map<string, Promise<unknown>>();
// The addresses of the photos the current script uses, whose files the cache keeps: those its preload names and those
// it read since, such as from an image path it computes; `null` before the first preload.
let used: Set<string> | null = null;

/** A photo's file as read: whether it is the cache's, and found there, and the key its measurement is kept by, if any. */
interface PhotoFile {
  readonly blob: Blob;
  readonly cached: boolean;
  readonly found: boolean;
  readonly key: string | null;
}

/**
 * Reads a photo's file: from the Playroom's cache, downloading it into the cache when it is not there yet, so the file
 * read is the cache's copy on disk rather than one in memory; `null` when it cannot be fetched. Without the cache, or
 * when the cache cannot take the file, each read downloads it again. While the cache only reads, a read takes the cache's
 * copy where there is one and otherwise downloads the file without keeping it, and marks nothing used.
 */
async function read(
  source: string,
  signal: AbortSignal,
  priority: RequestPriority,
): Promise<PhotoFile | null> {
  try {
    const keeps = !readsOnly();
    const cacheableSource = cacheable(source);
    if (cacheableSource && keeps) used?.add(address(source));
    const cache = cacheableSource ? await openPhotoCache() : null;
    if (cache) {
      await writing.get(source);
      const kept = await cache.match(source);
      if (kept) return { blob: await kept.blob(), cached: true, found: true, key: address(source) };
    }
    if (cache && keeps && !readsOnly()) {
      const response = await fetch(source, { signal, priority });
      if (!response.ok) return null;
      measured.delete(address(source));
      const written = cache.put(source, response).then(
        () => true,
        () => false,
      );
      writing.set(source, written);
      const stored = await written;
      if (writing.get(source) === written) writing.delete(source);
      const copy = stored ? await cache.match(source) : undefined;
      if (copy)
        return { blob: await copy.blob(), cached: true, found: false, key: address(source) };
    }
    const response = await fetch(source, { signal, priority });
    if (!response.ok) return null;
    const blob = await response.blob();
    return { blob, cached: false, found: false, key: cacheableSource ? null : source };
  } catch {
    return null;
  }
}

/** A photo the Stage is about to show, held until `release`. */
export interface PreparedPhoto {
  /**
   * The URL for the Stage, once the photo is decoded and shows at once: an object URL of its file, or the source itself
   * when it is in the page's memory or could not be downloaded; the Stage then loads it and reports what it gets.
   */
  readonly shown: Promise<string>;
  /** The photo's swatches, `null` when its pixels cannot be read. */
  readonly swatches: Promise<PhotoSwatches | null>;
  /** Gives up this hold; when no hold is left, the download stops or its object URL is revoked. */
  release(): void;
}

interface Entry {
  /** The Stage's and the preloader's holds on the photo, and how many of them are the Stage's. */
  holds: number;
  shows: number;
  readonly download: AbortController;
  /**
   * The photo's file while it is read, the Stage holds it or it is kept decoded (`spare`), `null` otherwise; it resolves
   * to `null` when the file could not be fetched.
   */
  bytes: Promise<Blob | null> | null;
  /** Whether the file is being read, so that another hold takes this read instead of downloading it again. */
  reading: boolean;
  /** Whether the read failed, so that the Stage tries it again when it shows the photo. */
  failed: boolean;
  /** Whether the file read last is the cache's and the page has not removed it since, so that it may be kept decoded. */
  cached: boolean;
  /** The estimate the spares are bounded by, in bytes: the file and 4 per pixel; 0 where its pixel count is not known. */
  cost: number;
  /** The measurement of the cached file read last, taken again while a read finds that file in the cache. */
  measurement: Measurement | null;
  /** The photo's swatches once measuring started, `null` before; they are `null` when its file could not be read. */
  swatches: Promise<PhotoSwatches | null> | null;
  /** The object URL of the file, while there is one. */
  url: string | null;
  /** The photo decoded for the Stage while it needs it or it is kept decoded, or for measuring on the page's canvas. */
  image: { readonly element: HTMLImageElement; readonly decoded: Promise<void> } | null;
}
const entries = new Map<string, Entry>();

function hold(source: string): Entry {
  let entry = entries.get(source);
  if (entry === undefined) {
    entry = {
      holds: 0,
      shows: 0,
      download: new AbortController(),
      bytes: null,
      reading: false,
      failed: false,
      cached: false,
      cost: 0,
      measurement: null,
      swatches: null,
      url: null,
      image: null,
    };
    entries.set(source, entry);
  }
  entry.holds++;
  return entry;
}

/** Lets the photo's decoded image and its object URL go. */
function forgetImage(source: string, entry: Entry) {
  entry.image = null;
  if (entry.url !== null && entry.url !== source) URL.revokeObjectURL(entry.url);
  entry.url = null;
}

/** Lets go the photo's file, once it is read, and its decoded image, and no longer keeps it as a spare. */
function forget(source: string, entry: Entry) {
  spare.delete(source);
  if (!entry.reading) entry.bytes = null;
  forgetImage(source, entry);
}

function drop(source: string, entry: Entry) {
  if (--entry.holds > 0) return;
  entries.delete(source);
  entry.download.abort();
  forget(source, entry);
}

/**
 * Starts the read of a photo's file and the measuring of its colours, or the taking of a measurement kept for that file,
 * unless they have started or succeeded.
 */
function load(source: string, entry: Entry, priority: RequestPriority) {
  if (entry.bytes === null || entry.failed) {
    entry.failed = false;
    entry.reading = true;
    const previous = entry.cached ? entry.measurement : null;
    // A failed download, such as from another origin that does not share the image, leaves the Stage to load the source.
    const file = read(source, entry.download.signal, priority).then((file) => {
      entry.reading = false;
      if (entry.download.signal.aborted) return null;
      entry.failed = file === null;
      entry.cached = file?.cached ?? false;
      // A file the preloader read stays for `preloadNext` to keep decoded or let go; the Stage's, while the Stage holds it.
      if (priority === "high" && entry.shows === 0) entry.bytes = null;
      return file;
    });
    const bytes = file.then((read) => read?.blob ?? null);
    entry.bytes = bytes;
    entry.swatches = file.then((read) => swatchesOf(source, entry, bytes, read, previous));
  }
}

/** Measures the photo's swatches from its file, or takes a measurement kept for it (`Entry.measurement`, `measured`). */
async function swatchesOf(
  source: string,
  entry: Entry,
  bytes: Promise<Blob | null>,
  file: PhotoFile | null,
  previous: Measurement | null,
): Promise<PhotoSwatches | null> {
  if (file === null || entry.bytes !== bytes) return null;
  const known =
    (file.found ? previous : null) ?? (file.key === null ? null : measured.get(file.key));
  if (known) {
    entry.cost = cost(known, file.blob);
    entry.measurement = file.cached ? known : null;
    return known.swatches;
  }
  let result: Measurement;
  try {
    const answer = await measureInWorker(file.blob);
    result = { swatches: answer?.swatches ?? null, pixels: answer?.pixels ?? 0 };
    entry.cost = cost(result, file.blob);
    if (result.swatches === null) {
      // A photo let go while the worker tried it is not decoded for the page's canvas, and its measurement is not kept.
      if (entry.bytes !== bytes || entry.download.signal.aborted) return null;
      const { element, decoded } = decode(source, entry, file.blob);
      await decoded;
      result = { swatches: measure(element), pixels: result.pixels };
      if (entry.bytes === bytes && entry.shows === 0) forgetImage(source, entry);
    }
  } catch {
    result = { swatches: null, pixels: 0 };
  }
  entry.measurement = file.cached ? result : null;
  if (file.key !== null) {
    measured.set(file.key, result);
    if (measured.size > CACHE_SIZE) measured.delete(measured.keys().next().value!);
  }
  return result.swatches;
}

function cost({ pixels }: Measurement, blob: Blob): number {
  return pixels > 0 ? pixels * 4 + blob.size : 0;
}

/** The photo's image of its URL, decoding: a source in the page's memory, such as a captured photo, as it is. */
function decode(source: string, entry: Entry, blob: Blob) {
  entry.url ??= /^(blob|data):/u.test(source) ? source : URL.createObjectURL(blob);
  if (entry.image === null) {
    const element = new Image();
    element.src = entry.url;
    // Decoded now, so the Stage's image of this URL shows at once; one that does not decode is the Stage's to report.
    entry.image = { element, decoded: element.decode().catch(() => undefined) };
  }
  return entry.image;
}

// Decoding ahead: of the photos the script names, in the order it first names them (`playerRuntimeStageImages`), the one
// after the photo the Stage shows is decoded ahead. It and photos the Stage let go stay decoded as spares while the
// script names them, at most `SPARES` within `SPARE_BYTES`, the oldest let go first.
type Candidate = { readonly source: string; readonly entry: Entry };
const queue: Candidate[] = [];
const spare = new Map<string, Entry>();
const SPARES = 2;
const SPARE_BYTES = 16 * 1024 * 1024;
/** Each photo the current script names, with the one after it. */
let plan = new Map<string, Candidate | undefined>();
/** The photo the Stage asked for last outside Debug's hold, whether it showed or not. */
let current: string | undefined;
/** The photo to decode ahead next. */
let ahead: Candidate | undefined;

/** Keeps the photo's file and decoded image as a spare, letting the oldest go to make room; whether it may be kept. */
function reserve(source: string, entry: Entry) {
  if (readsOnly() || !plan.has(source) || !spareable(entry)) return false;
  let total = entry.cost;
  for (const other of spare.values()) total += other.cost;
  for (const [key, other] of spare) {
    if (spare.size < SPARES && total <= SPARE_BYTES) break;
    total -= other.cost;
    forget(key, other);
  }
  spare.set(source, entry);
  return true;
}

/** Whether the photo's file is the cache's, and its estimated decoded size is known and fits. */
function spareable(entry: Entry): boolean {
  return entry.cached && entry.cost > 0 && entry.cost <= SPARE_BYTES;
}

let preloading = false;
/** How many photos the Stage waits for: meanwhile no background read or decode starts; one under way can continue. */
let waiting = 0;

function preloadNext() {
  while (!preloading && waiting === 0 && (ahead || queue.length > 0)) {
    const warm = ahead !== undefined;
    const { source, entry } = ahead ?? queue.shift()!;
    ahead = undefined;
    if (entries.get(source) !== entry || entry.bytes !== null || (!warm && entry.swatches !== null))
      continue;
    if (warm && entry.swatches && !spareable(entry)) continue;
    load(source, entry, "low");
    preloading = true;
    const bytes = entry.bytes;
    void Promise.all([bytes, entry.swatches]).then(async ([blob]) => {
      if (entry.bytes === bytes && entry.shows === 0 && !entry.download.signal.aborted) {
        if (warm && blob && waiting === 0 && reserve(source, entry))
          await decode(source, entry, blob).decoded;
        else forget(source, entry);
      }
      preloading = false;
      preloadNext();
    });
  }
}

/** Prepares the photo of `source` for the Stage, or holds it once more while it is prepared or shown. */
export function prepareStagePhoto(source: string): PreparedPhoto {
  const entry = hold(source);
  entry.shows++;
  spare.delete(source);
  if (!readsOnly()) {
    current = source;
    ahead = plan.get(source);
  }
  load(source, entry, "high");
  let held = true;
  let waited = true;
  waiting++;
  const done = () => {
    if (!waited) return;
    waited = false;
    waiting--;
    preloadNext();
  };
  const shown = entry.bytes!.then(async (blob) => {
    if (blob === null || !held) return source;
    const kept = entry.image !== null;
    const { element, decoded } = decode(source, entry, blob);
    await decoded;
    // Chrome may have let a decode made ahead go; it then decoded the photo after the frame that showed it (#6749's traces).
    if (kept) await element.decode().catch(() => undefined);
    return entry.url ?? source;
  });
  // A new background read or decode, one ahead included, starts only once the photo the Stage waits for is decoded.
  void Promise.all([shown, entry.swatches]).then(done);
  return {
    shown,
    swatches: entry.swatches!,
    release() {
      if (!held) return;
      held = false;
      done();
      if (--entry.shows === 0 && !(entry.image && reserve(source, entry))) forget(source, entry);
      drop(source, entry);
    },
  };
}

/**
 * Downloads and measures these photos into the cache in the background, one at a time and after any photo the Stage
 * waits for, and decodes ahead the one after the shown photo in this order (`reserve`). From then on the cache keeps only
 * the files of the photos this script uses: these and those it reads later. Returns a function that gives the photos up
 * again. While the cache only reads, it removes nothing.
 */
export function preloadStagePhotos(sources: readonly string[]): () => void {
  if (!readsOnly()) void keepOnly(sources).catch(() => {});
  const held = sources.map((source) => ({ source, entry: hold(source) }));
  const next = new Map(held.map(({ source }, i) => [source, held[i + 1]] as const));
  plan = next;
  ahead = current && next.has(current) ? next.get(current) : held[0];
  for (const [key, other] of spare) if (!next.has(key)) forget(key, other);
  queue.push(...held);
  preloadNext();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (plan === next) {
      plan.clear();
      ahead = undefined;
    }
    for (const { source, entry } of held) drop(source, entry);
  };
}

/**
 * Removes the files of photos a new script does not use from the Playroom's cache, such as those of an earlier script; one
 * still being written, whose download may have ended before the write, goes once it is written. Each removal asks what
 * the current script uses then, which may have grown by a photo it read meanwhile.
 */
async function keepOnly(sources: readonly string[]) {
  used = new Set(sources.map(address));
  // A file it removes is no longer kept as a spare, also one the Stage shows now.
  for (const [source, entry] of entries)
    if (cacheable(source) && !used.has(address(source))) entry.cached = false;
  const cache = await openPhotoCache();
  if (!cache) return;
  const remove = (source: string) => {
    // A removal that comes due while the cache only reads waits for the next preload.
    if (!readsOnly() && !used?.has(address(source))) void cache.delete(source);
  };
  for (const [source, written] of writing) void written.then(() => remove(source));
  for (const request of await cache.keys()) remove(request.url);
}

/**
 * The swatches of a decoded photo, measured on a canvas of the page, where the worker's image decoder cannot measure it:
 * for SVG, in older browsers, and for a file the image decoder does not take as its type says.
 */
function measure(image: HTMLImageElement): PhotoSwatches | null {
  if (image.naturalWidth === 0 || image.naturalHeight === 0) return null;
  const scale = Math.min(1, MEASURE_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return photoSwatches(context.getImageData(0, 0, canvas.width, canvas.height).data);
}

// One worker measures every photo, started with the first; `null` once it cannot run.
let worker: Worker | null | undefined;
let nextRequest = 0;
const requests = new Map<number, (answer: StagePhotoResponse | null) => void>();

async function measureInWorker(blob: Blob): Promise<StagePhotoResponse | null> {
  if (
    worker === undefined &&
    (typeof ImageDecoder === "undefined" || typeof OffscreenCanvas === "undefined")
  )
    worker = null;
  if (worker === undefined) {
    try {
      worker = new Worker(new URL("./stagePhotoWorker.ts", import.meta.url), { type: "module" });
      worker.addEventListener("message", ({ data }: MessageEvent<StagePhotoResponse>) => {
        requests.get(data.id)?.(data);
        requests.delete(data.id);
      });
      // A worker that cannot start or run leaves every photo to the page's canvas.
      worker.addEventListener("error", () => {
        worker?.terminate();
        worker = null;
        for (const resolve of requests.values()) resolve(null);
        requests.clear();
      });
    } catch {
      worker = null;
    }
  }
  if (worker === null) return null;
  // The worker gets the file's bytes, not the file: a file it held would stay in memory until its next garbage
  // collection, while the bytes count towards it.
  const data = await blob.arrayBuffer();
  if (worker === null) return null;
  const id = nextRequest++;
  const answer = new Promise<StagePhotoResponse | null>((resolve) => requests.set(id, resolve));
  worker.postMessage({ id, type: blob.type, data } satisfies StagePhotoRequest, [data]);
  return answer;
}

/**
 * What the preload reads of the shown session: the plan's token, the connection whose host holds that plan, and whether
 * the session has ended.
 */
export interface PlanPhotoSource {
  readonly connection: { readonly client: Pick<BridgeClient, "request"> };
  readonly planToken: string;
  readonly state: { readonly status: string };
}

/** Whether the session has ended, with `exit` or a script error, so that none of its photos is needed ahead any more. */
function ended(source: PlanPhotoSource | null): boolean {
  const status = source?.state.status;
  return status === "halted" || status === "failed";
}

/**
 * Preloads the Stage images of the shown session's plan while it plays. A plan token is unique only within its bridge
 * connection, so a reply preloads only while its connection and token are still the shown ones, the session has not
 * ended and the scope lives.
 */
export function usePlanPhotoPreload(
  shown: () => PlanPhotoSource | null,
  resolveAsset: (path: string) => string | null,
  preload: (sources: readonly string[]) => () => void,
): void {
  let release = () => {};
  /** Set when the scope ends; it then preloads nothing more. */
  let disposed = false;
  watch(
    [() => shown()?.connection ?? null, () => shown()?.planToken ?? null, () => ended(shown())],
    ([connection, plan, over]) => {
      if (connection === null || plan === null || over) {
        release();
        release = () => {};
        current = undefined;
        return;
      }
      connection.client.request("planMetadata", { plan }).then(
        (reply) => {
          const metadata = reply.result;
          // The one acceptance: the reply is still for what shows now, read here from the live source, whatever the
          // order of this reply and the watcher's next run. Nothing is awaited between it and the preload.
          const now = shown();
          if (disposed || now?.connection !== connection || now.planToken !== plan || ended(now))
            return;
          if (metadata === null) return;
          const previous = release;
          release = preload(metadata.stageImages.flatMap((path) => resolveAsset(path) ?? []));
          previous();
        },
        // A Worker that is lost or ended preloads nothing.
        () => {},
      );
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    disposed = true;
    release();
  });
}
