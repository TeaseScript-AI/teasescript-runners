import { isSha256Hex } from "../../src/text-hash.js";
import { positiveSafeInteger } from "../../src/session-formats.js";
import { buildIdentityOf, type KeptBuildIdentity } from "../persistence/kept-build-identity.js";
import { type PlayNeeds, playNeedsOf } from "../runtime/play-needs.js";
import type { PlayerScriptDiagnostic } from "../runtime/runtime-adapter.js";
import type { ScriptIdentity } from "../runtime/script-identity.js";

/*
 * A published Tease's manifest, `manifest.json` (docs/runtime/FORMATS.md "A published Tease"): what a page reads before
 * it plays, which names the files of the release's build with their hashes, and Debug's own, `debug-manifest.json`. A
 * field this reader does not know is ignored, in every object of either.
 */

export const MANIFEST_FORMAT = "teasescript-manifest";
/** What a release held before it had a manifest: `published.json`, of version 1 or 2, whose numbers go on here. */
const EARLIER_FORMAT = "teasescript-published-script-poc";
export const MANIFEST_VERSION = 3;

/** A file of the publication, beside its manifest: its name, and what its bytes must be. */
export interface PublishedFile {
  readonly name: string;
  /** In bytes. */
  readonly size: number;
  readonly sha256: string;
}

/** A file of the Tease as its script names it; an object, so that a file can say more of itself later. */
interface TeaseFile {
  readonly path: string;
  /** The path it is stored under, where that is another one: with the lasting IDs of the file and its folders. */
  readonly file?: string;
}

/** A form of the generated build, by the code it is and the files that hold it. */
export interface PublishedBuild {
  /** Which `loadBuildData` holds the table to; its plan's revision is always there, unlike an older keep's. */
  readonly code: KeptBuildIdentity;
  /** What the Playroom needs to know before a play, which no play reads. */
  readonly needs: PlayNeeds;
  readonly table: PublishedFile;
  readonly module: PublishedFile;
  /** The script's text with its colours (`src/runtime/debug/source-sidecar.ts`), one file for both forms. */
  readonly source: PublishedFile;
}

/** The manifest of a Tease that plays. */
export interface PlayableManifest {
  /** The title and author of `main.tease`'s header. */
  readonly identity: ScriptIdentity;
  readonly build: PublishedBuild;
  /** The script's files, its images, and its sound and video. */
  readonly scripts: readonly TeaseFile[];
  readonly images: readonly TeaseFile[];
  readonly media: readonly TeaseFile[];
}

/** What a manifest says: a Tease that plays, the errors that keep it from starting, or why it has no build. */
export type Manifest =
  | ({ readonly kind: "playable" } & PlayableManifest)
  | {
      readonly kind: "errors";
      readonly identity: ScriptIdentity;
      readonly errors: readonly PlayerScriptDiagnostic[];
    }
  | { readonly kind: "unavailable"; readonly identity: ScriptIdentity; readonly reason: string };

/** Why a manifest is not one this Playroom reads: its format has another version, as an older release's. */
export interface OtherPublication {
  readonly incompatible: string;
}

/** Of a debug form's manifest, `debug-manifest.json`: its build, or why the Tease has none. */
export type DebugManifest =
  | { readonly kind: "playable"; readonly build: PublishedBuild }
  | { readonly kind: "unavailable"; readonly reason: string };

/** The most UTF-16 code units a text of a manifest that the Playroom shows may have. */
const SHOWN_TEXT_LIMIT = 10_000;

/** The manifest that `value`, a server's JSON, holds; one of another version; or `null` for any other shape. */
export function manifestOf(value: unknown): Manifest | OtherPublication | null {
  const other = otherPublication(value);
  if (other !== null) return other;
  if (!isManifest(value) || !isRecord(value.identity)) return null;
  const { title, author } = value.identity;
  if (!isShownTextOrNull(title) || !isShownTextOrNull(author)) return null;
  const identity = { title, author };
  const { reason, errors } = value;
  if (reason !== undefined)
    return isShownText(reason) ? { kind: "unavailable", identity, reason } : null;
  if (errors !== undefined) {
    const found = listOf(errors, errorOf);
    return found === null || found.length === 0
      ? null
      : { kind: "errors", identity, errors: found };
  }
  const build = publishedBuildOf(value.build);
  const scripts = listOf(value.scripts, teaseFileOf);
  const images = listOf(value.images, teaseFileOf);
  const media = listOf(value.media, teaseFileOf);
  return build === null || scripts === null || images === null || media === null
    ? null
    : { kind: "playable", identity, build, scripts, images, media };
}

/** The debug form's manifest that `value` holds; one of another version; or `null` for any other shape. */
export function debugManifestOf(value: unknown): DebugManifest | OtherPublication | null {
  const other = otherPublication(value);
  if (other !== null) return other;
  if (!isManifest(value)) return null;
  const { reason } = value;
  if (reason !== undefined) return isShownText(reason) ? { kind: "unavailable", reason } : null;
  const build = publishedBuildOf(value.build);
  return build === null ? null : { kind: "playable", build };
}

function otherPublication(value: unknown): OtherPublication | null {
  if (!isRecord(value)) return null;
  const { format, version } = value;
  return (format === MANIFEST_FORMAT || format === EARLIER_FORMAT) &&
    positiveSafeInteger(version) &&
    version !== MANIFEST_VERSION
    ? {
        incompatible: `This release was published in format ${version}; this Playroom reads format ${MANIFEST_VERSION}.`,
      }
    : null;
}

const isManifest = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && value.format === MANIFEST_FORMAT && value.version === MANIFEST_VERSION;

/** The build that `value`, a manifest or a message's part of one, names; or `null`. */
export function publishedBuildOf(value: unknown): PublishedBuild | null {
  if (!isRecord(value)) return null;
  const code = buildIdentityOf(value.code);
  const needs = playNeedsOf(value.needs);
  const table = publishedFileOf(value.table);
  const module = publishedFileOf(value.module);
  const source = publishedFileOf(value.source);
  return code === null ||
    code.planVersion === null ||
    needs === null ||
    table === null ||
    module === null ||
    source === null
    ? null
    : { code, needs, table, module, source };
}

/** A name of one path segment, so that a file lies beside its manifest. */
function publishedFileOf(value: unknown): PublishedFile | null {
  if (!isRecord(value)) return null;
  const { name, size, sha256 } = value;
  return typeof name === "string" &&
    /^[^/\\]+\.[^/\\]+$/u.test(name) &&
    positiveSafeInteger(size) &&
    isSha256Hex(sha256)
    ? { name, size, sha256 }
    : null;
}

function teaseFileOf(value: unknown): TeaseFile | null {
  if (!isRecord(value) || typeof value.path !== "string") return null;
  const { path, file } = value;
  if (file === undefined) return { path };
  return typeof file === "string" ? { path, file } : null;
}

function errorOf(value: unknown): PlayerScriptDiagnostic | null {
  if (!isRecord(value)) return null;
  const { path, line, column, severity, code, message } = value;
  return isShownText(path) &&
    positiveSafeInteger(line) &&
    positiveSafeInteger(column) &&
    severity === "error" &&
    isShownText(code) &&
    isShownText(message)
    ? { path, line, column, severity, code, message }
    : null;
}

/** The items of `value` as `itemOf` reads each; `null` for no list, or one with an item it does not read. */
function listOf<Item>(value: unknown, itemOf: (item: unknown) => Item | null): Item[] | null {
  if (!Array.isArray(value)) return null;
  const items: Item[] = [];
  for (const each of value) {
    const item = itemOf(each);
    if (item === null) return null;
    items.push(item);
  }
  return items;
}

const isShownText = (value: unknown): value is string =>
  typeof value === "string" && value.length <= SHOWN_TEXT_LIMIT;

const isShownTextOrNull = (value: unknown): value is string | null =>
  value === null || isShownText(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
