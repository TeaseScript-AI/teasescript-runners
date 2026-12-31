import type {
  RuntimeScriptStorageEntrySnapshot,
  SerializableRuntimeValue,
} from "../../src/index.js";
import { admitScriptStorageEntries } from "../../src/runtime/host-data/script-storage.js";
import { plainRow } from "../../src/storage-slots.js";
import {
  MAX_TEXT_LENGTH,
  serializeValidatedRuntimeJson,
  stateTooLarge,
  textLengthLimit,
} from "../../src/canonical-json.js";
import {
  isWellFormedCapturedMediaReference,
  type CapturedMediaStore,
} from "../media/captured-media.js";

import { capturedMediaReferences } from "../media/captured-media-persistence.js";
import { checkImageFile, type ImageDecoder } from "../media/image-file.js";
import {
  base64urlSlices,
  decodeBase64url,
  encodeBase64url,
  gzipSupported,
  isGzip,
  jsonFile,
} from "./transfer-encoding.js";
import type { ScriptStorageProvider } from "./script-storage.js";

/** Saved-data bundle, encoding and import checks: docs/DATA-AND-API.md#saved-data-transfer. */
export interface StorageBundle {
  readonly scripts: readonly StorageBundleScript[];
  /** The original bytes of each saved photo a value references, once per reference. */
  readonly images: readonly StorageTransferImage[];
}

export interface StorageBundleScript {
  /** The trusted host's storage scope; an import writes it into this scope and no other. */
  readonly scope: string;
  /** The script's title when the exporting Playroom knew it. */
  readonly name: string | null;
  /**
   * The references in its values that were its own stored photos, whose bytes are in the bundle's images. Another
   * reference in its values, even one naming another script's photo, is ordinary text and stays unchanged.
   */
  readonly photos: readonly string[];
  readonly entries: readonly RuntimeScriptStorageEntrySnapshot[];
}

export interface StorageTransferImage {
  readonly reference: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/**
 * Why an export or an import cannot go on, in the player's words. A reader of saved data or a session raises it only for
 * its closed list of refusals in a player's terms; `playerRefusal` words every other.
 */
export class StorageTransferError extends Error {
  override readonly name = "StorageTransferError";
}

/**
 * The refusal of a confirmation that imported some Teases and leaves none to confirm again: the import ends with its
 * sentence, and a Tease it did not take is imported by starting Import again (owner, 88496 on #5800).
 */
export class ImportedPartly extends StorageTransferError {}

/**
 * What a player reads, on either mount, for a refusal of the reader of saved data or of a session (84661): a
 * `StorageTransferError` as it is; any other error, whatever function raised it, the export-again sentence of its kind,
 * with that error, whose words are for developers and tests, as its cause.
 */
export function playerRefusal(error: unknown, kind: "savedData" | "session"): StorageTransferError {
  if (error instanceof StorageTransferError) return error;
  return new StorageTransferError(kind === "session" ? SESSION_UNREADABLE : SAVED_DATA_UNREADABLE, {
    cause: error,
  });
}

export const STORAGE_TRANSFER_FORMAT = "teasescript-script-storage";
// 3: each value in the row of its key (`src/storage-slots.ts`); the versions before 3 have it under the key's text. 2:
// several scripts, each with its scope, name, own photos, and values. 1: one script's scope, entries, and images.
const VERSION = 3;
// What a player reads for a refusal of a reader outside its closed list (`playerRefusal`).
const SAVED_DATA_UNREADABLE =
  "This saved data could not be read. Export it again, then try importing the new file or text.";
const SESSION_UNREADABLE =
  "This session could not be read. Export it again, then try importing the new file or text.";
const TEXT_PREFIX = "TSST1.gzip.";

/** A script's saved data as read for an export: its values and the stored photos they reference. */
export interface SavedScript {
  readonly script: StorageBundleScript;
  readonly photos: readonly { readonly reference: string; readonly data: Blob }[];
  /** Captured-media references that resolve to no stored photo; they stay ordinary text in the values. */
  readonly missingPhotos: number;
  /** The size of the values as JSON and of the photos, in bytes. */
  readonly size: number;
}

/**
 * What the provider holds now, read fresh, with the saved photos its values reference; a session's own view and its
 * unsaved photos are not part of it.
 */
export async function collectSavedScript(
  provider: ScriptStorageProvider,
  media: CapturedMediaStore,
  name: string | null,
): Promise<SavedScript> {
  const entries = await provider.load();
  const photos: { reference: string; data: Blob }[] = [];
  const seen = new Set<string>();
  let missingPhotos = 0;
  let size = 0;
  for (const entry of entries) {
    size += new TextEncoder().encode(serializeValidatedRuntimeJson(entry.value)).length;
    for (const reference of capturedMediaReferences(entry.value)) {
      if (seen.has(reference)) continue;
      seen.add(reference);
      const record = await media.readDurable(reference);
      if (record?.kind !== "image") missingPhotos += 1;
      else {
        photos.push({ reference, data: record.data });
        size += record.data.size;
      }
    }
  }
  return {
    script: {
      scope: provider.scope,
      name,
      photos: photos.map((photo) => photo.reference),
      entries,
    },
    photos,
    missingPhotos,
    size,
  };
}

/**
 * The bundle of the given scripts, reading their photos' bytes; a photo several scripts share is included once. Two
 * different photos under one reference cannot share an entry, so that refuses the bundle.
 */
export async function bundleSavedScripts(saved: readonly SavedScript[]): Promise<StorageBundle> {
  const images = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const { photos } of saved)
    for (const photo of photos) {
      const bytes = new Uint8Array(await photo.data.arrayBuffer());
      const known = images.get(photo.reference);
      if (known === undefined) images.set(photo.reference, bytes);
      else if (!sameBytes(known, bytes))
        throw new StorageTransferError(
          "Two of these Teases keep different photos under the same name. Export them separately.",
        );
    }
  return {
    scripts: saved.map(({ script }) => script),
    images: [...images].map(([reference, bytes]) => ({ reference, bytes })),
  };
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

/** The exported file: gzip, or plain JSON without `gzip`. */
export async function storageTransferFile(
  bundle: StorageBundle,
  gzip = gzipSupported(),
): Promise<Blob> {
  return jsonFile(readable(bundle), gzip);
}

/**
 * The exported text: `TSST1.gzip.` plus base64url, or plain JSON without `gzip`. Text longer than a text can be
 * (`MAX_TEXT_LENGTH`) fails with `TSK004` before it is built; the file has no such limit.
 */
export async function storageTransferText(
  bundle: StorageBundle,
  gzip = gzipSupported(),
): Promise<string> {
  return storageTransferTextWithin(bundle, gzip, MAX_TEXT_LENGTH);
}

/** `storageTransferText` with `limit` as the longest text it writes; tests give a small one. */
export function storageTransferTextWithin(
  bundle: StorageBundle,
  gzip: boolean,
  limit: number,
): Promise<string> {
  return transferTextWithin(readable(bundle), gzip, limit);
}

/** The pieces of `bundle`'s document, refused where the document grows longer than its reader takes (`readableBy`). */
function readable(bundle: StorageBundle): Generator<string> {
  return readableBy(pieces(bundle), bundle.scripts.length > 1 ? "teases" : "tease");
}

/**
 * `pieces` of an export of `what`, refused before one would make the document longer than `limit` UTF-16 code units
 * (84933): the import decodes a file or text to one string (`transferFileJson`, `transferTextJson`), which holds
 * `MAX_TEXT_LENGTH` at most, or less inside `withTextLengthLimit` as the call is made. So no export goes out that no
 * Playroom reads (#5967 reads it in pieces).
 */
export function* readableBy(
  pieces: Iterable<string>,
  what: "teases" | "tease" | "session",
  limit = textLengthLimit(),
): Generator<string> {
  let length = 0;
  for (const piece of pieces) {
    length += piece.length;
    if (length > limit)
      throw new StorageTransferError(
        what === "session"
          ? "This session is too large to export."
          : what === "teases"
            ? "This saved data is too large for one export. Untick some Teases and export them separately."
            : "This Tease's saved data is too large to export.",
      );
    yield piece;
  }
}

/**
 * The text of a document the Playroom exports, written from `pieces`: `TSST1.gzip.` plus base64url, or the plain JSON
 * without `gzip`, also for an exported session. Text longer than `limit` fails with `TSK004` before it is built.
 */
export async function transferTextWithin(
  pieces: Iterable<string>,
  gzip: boolean,
  limit: number,
): Promise<string> {
  if (!gzip) {
    const parts = [...pieces];
    let length = 0;
    for (const part of parts) length += part.length;
    if (length > limit) throw stateTooLarge();
    return parts.join("");
  }
  const bytes = new Uint8Array(await (await jsonFile(pieces, true)).arrayBuffer());
  // Unpadded base64url has four characters for every three bytes, and two or three for one or two left over.
  if (TEXT_PREFIX.length + Math.ceil((bytes.length * 4) / 3) > limit) throw stateTooLarge();
  return TEXT_PREFIX + encodeBase64url(bytes);
}

/** The file name for an export: the name, such as the one script's, kept to safe characters. */
export function storageTransferFileName(name: string, gzip = gzipSupported()): string {
  return transferFileName(name, "saved-data.teasestorage", gzip);
}

export function transferFileName(name: string, ending: string, gzip: boolean): string {
  const safe = name
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/gu, "")
    .slice(0, 80);
  return `${safe || "tease"}-${ending}.json${gzip ? ".gz" : ""}`;
}

/** Reads an exported file; its contents decide whether it is gzip or plain JSON, not its name or type. */
export async function readStorageTransferFile(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<StorageBundle> {
  return parseStorageTransfer(await transferFileJson(bytes));
}

/**
 * Reads exported text: `TSST1.gzip.` plus base64url, which may be wrapped across lines, or the plain JSON, for example
 * after editing it by hand.
 */
export async function readStorageTransferText(text: string): Promise<StorageBundle> {
  return parseStorageTransfer(await transferTextJson(text));
}

/** The JSON of a file the Playroom exported, saved data or a session; its contents decide whether it is gzip. */
export async function transferFileJson(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return isGzip(bytes) ? gunzip(bytes) : utf8(bytes);
}

/** The JSON of text the Playroom exported, saved data or a session, as `readStorageTransferText` reads it. */
export async function transferTextJson(text: string): Promise<string> {
  const trimmed = text.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/gu, "");
  if (trimmed.startsWith("{")) return trimmed;
  if (!trimmed.startsWith(TEXT_PREFIX))
    throw new StorageTransferError(
      "This text is not saved data or a session exported from a Playroom.",
    );
  const bytes = decodeBase64url(trimmed.slice(TEXT_PREFIX.length).replace(/[\t\n\f\r ]+/gu, ""));
  if (bytes === null || !isGzip(bytes))
    throw new StorageTransferError("This text is damaged or incomplete. Copy all of it again.");
  return gunzip(bytes);
}

/** Validates the whole document, every script's values and every photo's bytes, before anything uses it. */
export function parseStorageTransfer(json: string): StorageBundle {
  return storageBundle(parseTransferJson(json));
}

/** The document of an export's JSON, a JSON object, whose `format` says what it holds. */
export function parseTransferJson(json: string): Readonly<Record<string, unknown>> {
  let document: unknown;
  try {
    document = JSON.parse(json);
  } catch {
    throw new StorageTransferError(
      "This is not saved data or a session exported from a Playroom: it is not valid JSON.",
    );
  }
  if (!isRecord(document))
    throw new StorageTransferError("This is not saved data or a session exported from a Playroom.");
  return document;
}

export function storageBundle(document: Readonly<Record<string, unknown>>): StorageBundle {
  if (document["format"] !== STORAGE_TRANSFER_FORMAT)
    throw new StorageTransferError("This is not exported saved data.");
  let scripts: StorageBundleScript[];
  if (document["version"] === 1) {
    if (!hasExactly(document, ["format", "version", "scope", "entries", "images"]))
      throw new Error(
        "This saved data must have exactly format, version, scope, entries, and images.",
      );
    // Its one script owns each photo it carries that its values reference; any other is refused below.
    const script = parseScript(
      { scope: document["scope"], name: null, photos: [], entries: document["entries"] },
      new Set(),
      plainRow,
    );
    const used = new Set(
      script.entries.flatMap((entry) => [...capturedMediaReferences(entry.value)]),
    );
    const images = document["images"];
    const carried = Array.isArray(images)
      ? images.flatMap((image) =>
          isRecord(image) && typeof image["reference"] === "string" ? [image["reference"]] : [],
        )
      : [];
    scripts = [
      { ...script, photos: [...new Set(carried)].filter((reference) => used.has(reference)) },
    ];
  } else if (document["version"] === 2 || document["version"] === VERSION) {
    if (!hasExactly(document, ["format", "version", "scripts", "images"]))
      throw new Error("This saved data must have exactly format, version, scripts, and images.");
    const listed = document["scripts"];
    if (!Array.isArray(listed) || listed.length === 0)
      throw new StorageTransferError("This saved data contains no Teases.");
    const scopes = new Set<string>();
    const rowOf = document["version"] === VERSION ? (key: string) => key : plainRow;
    scripts = listed.map((script) => parseScript(script, scopes, rowOf));
  } else
    throw new StorageTransferError(
      "This Playroom can't read this version of the exported saved data.",
    );
  const images = document["images"];
  if (!Array.isArray(images)) throw new Error("The saved photos are not a list.");
  const owned = new Set(scripts.flatMap((script) => script.photos));
  const decoded: StorageTransferImage[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < images.length; index += 1) {
    decoded.push(parseImage(images[index], `Saved photo ${index + 1}`, owned, seen));
  }
  for (const script of scripts)
    for (const reference of script.photos)
      if (!seen.has(reference))
        throw new StorageTransferError(
          `A photo of ${script.name ?? script.scope} is missing from this saved data.`,
        );
  return { scripts, images: decoded };
}

/** One script of a bundle, `rowOf` the row of an entry's key; any invalid value refuses the whole bundle. */
function parseScript(
  script: unknown,
  scopes: Set<string>,
  rowOf: (key: string) => string,
): StorageBundleScript {
  if (!isRecord(script) || !hasExactly(script, ["scope", "name", "photos", "entries"]))
    throw new Error(
      "A Tease of this saved data must have exactly scope, name, photos, and entries.",
    );
  const { scope, name, photos, entries } = script;
  if (typeof scope !== "string") throw new Error("A Tease in this saved data has no scope.");
  if (name !== null && typeof name !== "string")
    throw new Error(`The name of ${scope} is not text.`);
  if (scopes.has(scope)) throw new Error(`${scope} is listed twice.`);
  scopes.add(scope);
  const failure = admitScriptStorageEntries(entries, "entries");
  if (failure !== null) throw new Error(`A saved value of ${name ?? scope} is invalid: ${failure}`);
  // EVIDENCE: validation: admitScriptStorageEntries accepted entries as storable script-storage entries.
  const valid = entries as readonly RuntimeScriptStorageEntrySnapshot[];
  const label = name ?? scope;
  if (!Array.isArray(photos)) throw new Error(`The photos of ${label} are not a list.`);
  const referenced = new Set<string>();
  for (const entry of valid)
    for (const reference of capturedMediaReferences(entry.value)) referenced.add(reference);
  const own = new Set<string>();
  for (const reference of photos) {
    if (typeof reference !== "string" || !referenced.has(reference))
      throw new StorageTransferError(`A photo of ${label} is not used by its saved values.`);
    if (own.has(reference)) throw new StorageTransferError(`A photo of ${label} is listed twice.`);
    own.add(reference);
  }
  const entryRows = valid.map(({ key, value }) => ({ key: rowOf(key), value }));
  return { scope, name, photos: [...own], entries: entryRows };
}

/** A photo of an import, checked like a chosen image: its type read from its bytes, and decoded by the browser. */
export interface CheckedTransferImage {
  readonly reference: string;
  readonly data: Blob;
  readonly width: number;
  readonly height: number;
}

/** Checks every photo of an import, one at a time; rejects with the first that is not a usable image. */
export async function checkStorageTransferImages(
  images: readonly StorageTransferImage[],
  decode: ImageDecoder,
): Promise<readonly CheckedTransferImage[]> {
  const checked: CheckedTransferImage[] = [];
  for (const [index, image] of images.entries()) {
    const result = await checkImageFile(
      new File([image.bytes], "imported-image"),
      { types: null, mime: null },
      decode,
    );
    if (!result.ok)
      throw new StorageTransferError(`Saved photo ${index + 1} is damaged: ${result.message}`);
    checked.push({
      reference: image.reference,
      data: result.data,
      width: result.width,
      height: result.height,
    });
  }
  return checked;
}

/**
 * The value with each captured-media reference `references` maps replaced by its new reference, wherever a reference
 * can be held: as text, a list or set item, an object property name or value, or a dict key or value. Other text, such
 * as a script path, is kept. Iterative, so a deeply nested value cannot exhaust the stack.
 */
export function remapCapturedMediaReferences(
  value: SerializableRuntimeValue,
  references: ReadonlyMap<string, string>,
): SerializableRuntimeValue {
  const swap = (text: string) => references.get(text) ?? text;
  const pending: SerializableRuntimeValue[] = [];
  // A copy of a list, set, object, or dict whose direct text is remapped; its nested containers are copied later.
  const copy = (item: SerializableRuntimeValue): SerializableRuntimeValue => {
    if (typeof item === "string") return swap(item);
    if (item === null || typeof item !== "object") return item;
    let copied: SerializableRuntimeValue;
    if (item.kind === "list" || item.kind === "set")
      copied = { kind: item.kind, items: item.items.slice() };
    else if (item.kind === "object")
      copied = {
        kind: "object",
        properties: item.properties.map((property) => ({
          name: swap(property.name),
          value: property.value,
        })),
      };
    else if (item.kind === "dict")
      copied = {
        kind: "dict",
        entries: item.entries.map((entry) => ({ key: swap(entry.key), value: entry.value })),
      };
    else return item;
    pending.push(copied);
    return copied;
  };
  const root = copy(value);
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (current === null || typeof current !== "object") continue;
    if (current.kind === "list" || current.kind === "set")
      for (let index = 0; index < current.items.length; index += 1)
        current.items[index] = copy(current.items[index]!);
    else if (current.kind === "object")
      for (const property of current.properties) property.value = copy(property.value);
    else if (current.kind === "dict")
      for (const entry of current.entries) entry.value = copy(entry.value);
  }
  return root;
}

function parseImage(
  image: unknown,
  label: string,
  owned: ReadonlySet<string>,
  seen: Set<string>,
): StorageTransferImage {
  if (!isRecord(image) || !hasExactly(image, ["reference", "byteLength", "data"]))
    throw new Error(`${label} must have exactly reference, byteLength, and data.`);
  const { reference, byteLength, data } = image;
  if (typeof reference !== "string" || !isWellFormedCapturedMediaReference(reference))
    throw new Error(`${label} has no valid photo reference.`);
  if (seen.has(reference)) throw new StorageTransferError(`${label} is listed twice.`);
  seen.add(reference);
  if (!owned.has(reference))
    throw new StorageTransferError(`${label} is not a photo of any Tease.`);
  if (typeof byteLength !== "number" || !Number.isSafeInteger(byteLength) || byteLength < 1)
    throw new Error(`${label} has no valid byteLength.`);
  const bytes = typeof data === "string" ? decodeBase64url(data) : null;
  if (bytes === null) throw new Error(`The data of ${label} is not base64url.`);
  if (bytes.length !== byteLength)
    throw new StorageTransferError(
      `${label} is damaged or incomplete: it has ${bytes.length} bytes instead of ${byteLength}.`,
    );
  return { reference, bytes };
}

/** The document in pieces, with one saved value per line; photo data is encoded slice by slice. */
function* pieces(bundle: StorageBundle): Generator<string> {
  yield `{"format":${JSON.stringify(STORAGE_TRANSFER_FORMAT)},"version":${VERSION},\n"scripts":[`;
  for (const [index, script] of bundle.scripts.entries()) {
    yield `${index === 0 ? "\n" : ",\n"}{"scope":${JSON.stringify(script.scope)},"name":${JSON.stringify(script.name)},"photos":${JSON.stringify(script.photos)},"entries":[`;
    // An entry's JSON is a piece of its own, which may be as long as a text can be.
    for (const [entryIndex, entry] of script.entries.entries()) {
      yield entryIndex === 0 ? "\n" : ",\n";
      yield serializeValidatedRuntimeJson({ key: entry.key, value: entry.value });
    }
    yield "\n]}";
  }
  yield `\n],\n"images":[`;
  for (const [index, image] of bundle.images.entries()) {
    yield `${index === 0 ? "\n" : ",\n"}{"reference":${JSON.stringify(image.reference)},"byteLength":${image.bytes.length},"data":"`;
    yield* base64urlSlices(image.bytes);
    yield `"}`;
  }
  yield "\n]}\n";
}

async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!gzipSupported())
    throw new StorageTransferError(
      "This browser can't read this export. Update this browser or try another one.",
    );
  let decompressed: Uint8Array;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    decompressed = new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    throw new StorageTransferError("This file or text is damaged or incomplete.");
  }
  return utf8(decompressed);
}

function utf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new StorageTransferError(
      "This is not saved data or a session exported from a Playroom: it is not UTF-8 text.",
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactly(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return (
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}
