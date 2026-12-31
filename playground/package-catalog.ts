import type { DebugFormUnavailable, PackageBuild } from "../player/engine-bridge/player-ops.js";
import { MANIFEST_NAME } from "../player/publication/file-names.js";
import {
  debugManifestOf,
  type Manifest,
  manifestOf,
  type OtherPublication,
  type PublishedBuild,
  type PublishedFile,
} from "../player/publication/manifest.js";
import type { ProjectSourceFile } from "../src/compiler.js";
import type { ProjectImageFile } from "../src/image-catalog.js";
import type { UnreadablePackageFile } from "../src/project-paths.js";
import { textSha256 } from "../src/text-hash.js";

/**
 * What the playground server lists of a development package: its images, its audio and video files, its `.tease`
 * files, and what it skipped. Compiling with them reports what it skipped and the images whose tags it could not read.
 */
export interface PackageCatalog {
  readonly images: readonly ProjectImageFile[];
  /** Every audio and video file, by its path. */
  readonly media: readonly string[];
  /** Every `.tease` file; `compileProject` reports a path that is not a package path. */
  readonly sources: readonly ProjectSourceFile[];
  /** The files and folders that could not be read. */
  readonly unreadable: readonly UnreadablePackageFile[];
}

/**
 * The URL of a development package route, `catalog.json` or `files/<path>`: of the package `id` of the server's
 * package root, or of its single package folder when `id` is `null`. `id` may be a release's path (`releasePackagePath`).
 */
function developmentPackageUrl(id: string | null, route: string): string {
  return `/dev-package/${id === null ? "" : `${packageSegments(id)}/`}${route}`;
}

/**
 * The route segments of `path`, a package's id or a release's path: a release's name goes in only where it is one the
 * host makes (`isReleaseName`), else the whole path is one segment, as an id is.
 */
function packageSegments(path: string): string {
  const segments = path.split("/");
  const [id = "", releases, name = ""] = segments;
  return segments.length === 3 && releases === "releases" && isReleaseName(name)
    ? `${encodeURIComponent(id)}/releases/${name}`
    : encodeURIComponent(path);
}

/** Only a validated release path has separate segments. The package folder can change between requests. */
function scriptCache(id: string): RequestCache {
  return packageSegments(id).includes("/") ? "default" : "no-store";
}

/**
 * What the routes of package `id`'s release `release` take in place of its id (#6334): `id` itself for `null`, a
 * package without releases. An id with a `/`, which names no package, or a name the host does not make, gets none.
 */
export function releasePackagePath(id: string, release: ReleaseName | null): string {
  if (release === null) return id;
  if (id.includes("/") || !isReleaseName(release))
    throw new RangeError(`'${release}' names no release of package '${id}'.`);
  return `${id}/releases/${release}`;
}

/** The URL of file `path` of package `id`'s release `release` (`releasePackagePath`), or of the single package folder. */
export function developmentPackageFileUrl(
  id: string | null,
  release: ReleaseName | null,
  path: string,
): string {
  return developmentPackageUrl(
    id === null ? null : releasePackagePath(id, release),
    `files/${path.split("/").map(encodeURIComponent).join("/")}`,
  );
}

/**
 * Whether `name` is a release's name as the host makes it when it publishes one (#6334): the publication's UTC second
 * and 32 random bits, `YYYYMMDD-HHMMSS-hhhhhhhh`. A release still kept refuses a second publication under its name.
 */
export function isReleaseName(name: string): name is ReleaseName {
  return /^\d{8}-\d{6}-[0-9a-f]{8}$/u.test(name);
}

/** A release's name that passed `isReleaseName`, of which `releasePackagePath` builds a release's routes (#6334). */
export type ReleaseName = string & { readonly releaseName: true };

/** How long each read of this module waits for the host's answer to begin (#6504, #6547). */
export const HOST_ANSWER_WAIT_MS = 10_000;

/** The reason of a request that `answered` ended. */
class UnansweredRequest extends Error {
  override readonly name = "UnansweredRequest";
}

/**
 * The host's answer for `route` of package `id`; `null` for a 404 or an id whose address leads elsewhere, as `..`, which
 * requests nothing. Every request goes through here, and none is redirected. Rejects with why, also where no answer
 * begins within `HOST_ANSWER_WAIT_MS`: Chrome held one open past 5 minutes (#6504). A body still arriving is not cut.
 */
async function answered(
  id: string | null,
  route: string,
  init: { readonly method?: "HEAD"; readonly cache?: RequestCache },
): Promise<Response | null> {
  const path = developmentPackageUrl(id, encodeURIComponent(route));
  const url = new URL(path, globalThis.location.href);
  if (url.origin !== globalThis.location.origin || url.pathname !== path) return null;
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new UnansweredRequest(
          `The package request got no answer within ${HOST_ANSWER_WAIT_MS / 1_000} seconds.`,
        ),
      ),
    HOST_ANSWER_WAIT_MS,
  );
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "error", signal: controller.signal });
  } catch (error) {
    if (error instanceof UnansweredRequest) throw error;
    throw new Error(`The server redirected the request for '${route}', or it failed.`, {
      cause: error,
    });
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The package request failed with HTTP ${response.status}.`);
  return response;
}

/** The whole body that `read` gives of an answer; one that breaks off rejects as a failed request does, with why. */
async function wholeBody<Body>(read: Promise<Body>): Promise<Body> {
  try {
    return await read;
  } catch (error) {
    throw new Error("The server's answer broke off. Reload the page to try again.", {
      cause: error,
    });
  }
}

/**
 * The JSON the host answers for `route` of package `id`, as `value`, `null` for text that is none; without one, `null` as
 * `answered` gives it. Every JSON answer is read here, whole before it is parsed: one that broke off says nothing of
 * what the server has.
 */
async function jsonAnswer(
  id: string | null,
  route: string,
  cache: RequestCache,
): Promise<{ readonly value: unknown } | null> {
  const response = await answered(id, route, { cache });
  if (response === null) return null;
  const text = await wholeBody(response.text());
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { value: null };
  }
}

/**
 * The name of package `id`'s latest release (#6334); `null` where the server has no release
 * of it. A failed or unanswered request, or an answer that names no release the host makes, rejects with why.
 */
export async function loadLatestRelease(id: string): Promise<ReleaseName | null> {
  const answer = await jsonAnswer(id, "latest.json", "no-store");
  if (answer === null) return null;
  const { value } = answer;
  if (!isRecord(value) || Object.keys(value).length !== 1 || typeof value.release !== "string")
    throw new Error("The server's latest release is malformed.");
  if (!isReleaseName(value.release)) throw new Error("The server's latest release is malformed.");
  return value.release;
}

/**
 * Loads the catalog of a development package, or `null` when the server offers no such package. Other failures reject
 * with a message that says why.
 */
export async function fetchDevelopmentPackage(id: string | null): Promise<PackageCatalog | null> {
  const answer = await jsonAnswer(id, "catalog.json", "no-store");
  if (answer === null) return null;
  const catalog = packageCatalog(answer.value);
  if (catalog === null) throw new Error("The server's package catalog is malformed.");
  return catalog;
}

/**
 * The manifest of package `id`, one of another version, or `null` when the server sent a malformed one. A missing
 * package rejects with `MissingPackage`, a failed or unanswered request with why. An import reads the manifest from the
 * server even when cached; Continue can use cached files unless the server answers that the release is gone (#6334), and
 * a check left unanswered counts as failed.
 */
export async function loadManifest(
  id: string,
  opening: "start" | "continue" | "import" = "start",
): Promise<Manifest | OtherPublication | null> {
  const cache = scriptCache(id);
  const gone =
    opening === "continue" &&
    cache === "default" &&
    (await answered(id, MANIFEST_NAME.release, { method: "HEAD", cache: "no-store" }).then(
      (check) => check === null,
      () => false,
    ));
  const answer = gone
    ? null
    : await jsonAnswer(
        id,
        MANIFEST_NAME.release,
        opening === "import" && cache === "default" ? "reload" : cache,
      );
  if (answer === null) throw new MissingPackage(`The server has no package '${id}'.`);
  return manifestOf(answer.value);
}

export class MissingPackage extends Error {
  override readonly name = "MissingPackage";
}

/**
 * The text of `file` of package `id`, only where its bytes are the ones its manifest names: the one way a table, a
 * module or a source file reaches the Playroom. Rejects with why it is not.
 */
export async function loadPublishedFile(id: string, file: PublishedFile): Promise<string> {
  const response = await answered(id, file.name, {});
  if (response === null)
    throw new Error(
      `The server's generated build of package '${id}' is of other files than this page loaded.`,
    );
  const bytes = await wholeBody(response.arrayBuffer());
  const text = utf8Text(bytes);
  if (
    text === null ||
    bytes.byteLength !== file.size ||
    (await sha256Of(bytes, text)) !== file.sha256
  )
    throw new Error(`'${file.name}' is not the file its manifest names.`);
  return text;
}

/** The text whose UTF-8 is exactly `bytes`; `null` where they are not UTF-8. */
function utf8Text(bytes: ArrayBuffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The SHA-256 of `bytes`, whose text is `text`: a page over plain HTTP has no `crypto.subtle`, and works it out. */
async function sha256Of(bytes: ArrayBuffer, text: string): Promise<string> {
  const subtle: SubtleCrypto | undefined = globalThis.crypto.subtle;
  return subtle === undefined
    ? textSha256(text)
    : Array.from(new Uint8Array(await subtle.digest("SHA-256", bytes)), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
}

/** The build of package `id` in `form` as its manifest names it, or why it has none. */
export async function buildNamed(
  id: string,
  form: "release" | "debug",
): Promise<PublishedBuild | { readonly reason: string }> {
  if (form === "release") {
    const manifest = await loadManifest(id);
    if (manifest === null) throw new Error("The server's published Tease is malformed.");
    if ("incompatible" in manifest) return { reason: manifest.incompatible };
    if (manifest.kind === "errors") return { reason: "The Tease does not compile." };
    return manifest.kind === "playable" ? manifest.build : manifest;
  }
  const answer = await jsonAnswer(id, MANIFEST_NAME.debug, scriptCache(id));
  if (answer === null) return { reason: "The server has no debug form of this package." };
  const manifest = debugManifestOf(answer.value);
  if (manifest === null) throw new Error("The server's debug form is malformed.");
  if ("incompatible" in manifest) return { reason: manifest.incompatible };
  return manifest.kind === "playable" ? manifest.build : manifest;
}

/**
 * Package `id`'s generated build as `named` says, a manifest's part, or with `"debug"` its debug form (#3027): each file
 * checked against its hash. Without `named` that form's manifest is read first; a form the package has not is
 * `unavailable`, with the server's reason.
 */
export async function loadGeneratedBuild(
  id: string,
  form: "release" | "debug" = "release",
  named: PublishedBuild | null = null,
): Promise<PackageBuild | DebugFormUnavailable> {
  const found = named ?? (await buildNamed(id, form));
  if ("reason" in found) return { kind: "unavailable", reason: found.reason };
  const [table, module, sidecar] = await Promise.all([
    loadPublishedFile(id, found.table),
    loadPublishedFile(id, found.module),
    form === "debug" ? loadPublishedFile(id, found.source) : undefined,
  ]);
  return { named: found, table, module, ...(sidecar === undefined ? {} : { sidecar }) };
}

/** Loads the catalog of the package `id` of the server's package root; a missing package rejects too. */
export async function loadDevelopmentPackage(id: string): Promise<PackageCatalog> {
  const catalog = await fetchDevelopmentPackage(id);
  if (catalog === null) throw new Error(`The server has no package '${id}'.`);
  return catalog;
}

/** The catalog the server sent, or `null` when it does not have the expected shape. */
function packageCatalog(value: unknown): PackageCatalog | null {
  if (!isRecord(value)) return null;
  const { images, media, sources, unreadable } = value;
  if (
    !Array.isArray(images) ||
    !Array.isArray(media) ||
    !Array.isArray(sources) ||
    !Array.isArray(unreadable)
  )
    return null;
  if (!media.every((path) => typeof path === "string")) return null;
  const parsedImages: ProjectImageFile[] = [];
  for (const image of images) {
    if (!isRecord(image)) return null;
    const { path, keywords, tagsProblem } = image;
    if (typeof path !== "string" || !Array.isArray(keywords)) return null;
    if (!keywords.every((keyword) => typeof keyword === "string")) return null;
    if (tagsProblem !== undefined && typeof tagsProblem !== "string") return null;
    parsedImages.push({ path, keywords, ...(tagsProblem === undefined ? {} : { tagsProblem }) });
  }
  const parsedSources: ProjectSourceFile[] = [];
  for (const file of sources) {
    if (!isRecord(file)) return null;
    const { path, source } = file;
    if (typeof path !== "string" || typeof source !== "string") return null;
    parsedSources.push({ path, source });
  }
  const parsedUnreadable: UnreadablePackageFile[] = [];
  for (const file of unreadable) {
    if (!isRecord(file)) return null;
    const { path, folder, reason } = file;
    if (typeof path !== "string" || typeof reason !== "string") return null;
    if (folder !== undefined && typeof folder !== "boolean") return null;
    parsedUnreadable.push({ path, reason, ...(folder === true ? { folder } : {}) });
  }
  return {
    images: parsedImages,
    media: [...media],
    sources: parsedSources,
    unreadable: parsedUnreadable,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
