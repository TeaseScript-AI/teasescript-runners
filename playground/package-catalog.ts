import { type PlayNeeds, playNeedsOf } from "../player/runtime/play-needs.js";
import type { PlayerScriptDiagnostic } from "../player/runtime/runtime-adapter.js";
import type { ScriptIdentity } from "../player/runtime/script-identity.js";
import type { ProjectSourceFile } from "../src/compiler.js";
import type { ProjectImageFile } from "../src/image-catalog.js";
import type { UnreadablePackageFile } from "../src/project-paths.js";
import { isSha256Hex } from "../src/text-hash.js";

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

/** The reason of a request `fetchAnswered` ended. */
class UnansweredRequest extends Error {
  override readonly name = "UnansweredRequest";
}

/**
 * `fetch`, ended where the host's answer has not begun within `HOST_ANSWER_WAIT_MS`; a body still arriving is not cut.
 * Chrome sets no such limit of its own: on the Pixel it held an unanswered request open past 5 minutes (#6504).
 */
async function fetchAnswered(url: string | URL, init: RequestInit): Promise<Response> {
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
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The name of package `id`'s latest release (#6334); `null` where the server has no release
 * of it. A failed or unanswered request, or an answer that names no release the host makes, rejects with why.
 */
export async function loadLatestRelease(id: string): Promise<ReleaseName | null> {
  const response = await fetchAnswered(developmentPackageUrl(id, "latest.json"), {
    cache: "no-store",
    redirect: "error",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The package request failed with HTTP ${response.status}.`);
  const value: unknown = await response.json().catch(() => null);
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
  const response = await fetchAnswered(developmentPackageUrl(id, "catalog.json"), {
    cache: "no-store",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The package request failed with HTTP ${response.status}.`);
  const catalog = packageCatalog(await response.json());
  if (catalog === null) throw new Error("The server's package catalog is malformed.");
  return catalog;
}

/**
 * A development package compiled once by the server, at `published.json` (#2708, a temporary proof of concept that a
 * real publication replaces): what the hosted Playroom loads instead of the catalog, so that it compiles nothing. Its
 * catalog and result come from one read of the package's files. `planSha256` names the plan the server compiled of
 * them, which the build must be of.
 */
export interface PublishedScript {
  readonly catalog: PackageCatalog;
  /** The title and author of `main.tease`'s header. */
  readonly identity: ScriptIdentity;
  readonly result:
    | { readonly kind: "prepared"; readonly planSha256: string }
    | { readonly kind: "notCompiled"; readonly diagnostics: readonly PlayerScriptDiagnostic[] };
}

export const PUBLISHED_SCRIPT_FORMAT = "teasescript-published-script-poc";
export const PUBLISHED_SCRIPT_VERSION = 2;

/**
 * Why a published script is not one this Playroom reads: its format has another version, as an older release's after an
 * update (#6334).
 */
export interface OtherPublication {
  readonly incompatible: string;
}
/**
 * The UTF-16 code units a field of a published script that the Playroom shows may have (a title, an author, and a
 * diagnostic's path, code and message): a bound for this proof of concept, far above what the compiler and a header
 * write.
 */
const SHOWN_TEXT_LIMIT = 10_000;

/**
 * The published script of package `id`, one of another version, or `null` when the server sent a malformed one. A
 * missing package rejects with `MissingPackage`, a failed or unanswered request with why. An import reads the
 * publication from the server even when cached; Continue can use cached files unless the server answers that the
 * release is gone (#6334), and a check left unanswered counts as failed.
 */
export async function loadPublishedScript(
  id: string,
  opening: "start" | "continue" | "import" = "start",
): Promise<PublishedScript | OtherPublication | null> {
  const url = developmentPackageUrl(id, "published.json");
  const cache = scriptCache(id);
  const check =
    opening === "continue" && cache === "default"
      ? await fetchAnswered(url, { method: "HEAD", cache: "no-store", redirect: "error" }).catch(
          () => null,
        )
      : null;
  const response =
    check?.status === 404
      ? check
      : await fetchAnswered(url, {
          cache: opening === "import" && cache === "default" ? "reload" : cache,
        });
  if (response.status === 404) throw new MissingPackage(`The server has no package '${id}'.`);
  if (!response.ok) throw new Error(`The package request failed with HTTP ${response.status}.`);
  const text = await response.text();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return publishedScript(value);
}

export class MissingPackage extends Error {
  override readonly name = "MissingPackage";
}

/** What a host's parent page shows in its hallway of a package: its header's title and author, and its errors. */
export interface HallwayFacts {
  readonly identity: ScriptIdentity;
  /** The errors that keep it from starting; none where it compiles. */
  readonly errors: readonly PlayerScriptDiagnostic[];
}

/**
 * Loads what the hallway shows of package `id` from the server's `hallway.json` (#5853), or `null` when it is
 * malformed. A missing package rejects with `MissingPackage`, a failed or unanswered request with a message that says
 * why.
 */
export async function loadHallwayFacts(id: string): Promise<HallwayFacts | null> {
  const response = await fetchAnswered(developmentPackageUrl(id, "hallway.json"), {
    cache: "no-store",
    redirect: "error",
  });
  if (response.status === 404) throw new MissingPackage(`The server has no package '${id}'.`);
  if (!response.ok) throw new Error(`The package request failed with HTTP ${response.status}.`);
  const value: unknown = await response.json().catch(() => null);
  if (!isRecord(value) || Object.keys(value).length !== 2) return null;
  const { identity, errors } = value;
  if (!isRecord(identity) || !Array.isArray(errors)) return null;
  const { title, author } = identity;
  if (!isShownTextOrNull(title) || !isShownTextOrNull(author)) return null;
  const found: PlayerScriptDiagnostic[] = [];
  for (const error of errors) {
    const diagnostic = diagnosticOf(error);
    if (diagnostic?.severity !== "error") return null;
    found.push(diagnostic);
  }
  return { identity: { title, author }, errors: found };
}

/** The published script the server sent, one of another version, or `null` when it does not have the expected shape. */
export function publishedScript(value: unknown): PublishedScript | OtherPublication | null {
  if (!isRecord(value)) return null;
  const { format, version, catalog, identity, result } = value;
  if (format !== PUBLISHED_SCRIPT_FORMAT || !isPosition(version)) return null;
  if (version !== PUBLISHED_SCRIPT_VERSION)
    return {
      incompatible: `This release was published in format ${version}; this Playroom reads format ${PUBLISHED_SCRIPT_VERSION}.`,
    };
  const parsedCatalog = packageCatalog(catalog);
  if (parsedCatalog === null || !isRecord(identity) || !isRecord(result)) return null;
  const { title, author } = identity;
  if (!isShownTextOrNull(title) || !isShownTextOrNull(author)) return null;
  const common = { catalog: parsedCatalog, identity: { title, author } };
  if (result.kind === "prepared") {
    const { planSha256 } = result;
    if (!isSha256Hex(planSha256)) return null;
    return { ...common, result: { kind: "prepared", planSha256 } };
  }
  if (result.kind !== "notCompiled" || !Array.isArray(result.diagnostics)) return null;
  const diagnostics: PlayerScriptDiagnostic[] = [];
  for (const diagnostic of result.diagnostics) {
    const found = diagnosticOf(diagnostic);
    if (found === null) return null;
    diagnostics.push(found);
  }
  return { ...common, result: { kind: "notCompiled", diagnostics } };
}

/** A diagnostic the server sent, or `null` when it does not have the expected shape. */
function diagnosticOf(value: unknown): PlayerScriptDiagnostic | null {
  if (!isRecord(value)) return null;
  const { path, line, column, severity, code, message } = value;
  return isShownText(path) &&
    isPosition(line) &&
    isPosition(column) &&
    (severity === "error" || severity === "warning" || severity === "info") &&
    isShownText(code) &&
    isShownText(message)
    ? { path, line, column, severity, code, message }
    : null;
}

function isShownText(value: unknown): value is string {
  return typeof value === "string" && value.length <= SHOWN_TEXT_LIMIT;
}

function isShownTextOrNull(value: unknown): value is string | null {
  return value === null || isShownText(value);
}

function isPosition(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/** The longest server reason for a missing generated build or debug form that the loader carries, in code points. */
const SERVER_REASON_LIMIT = 200;

/** `text`'s first `SERVER_REASON_LIMIT` code points, so that the cut splits no surrogate pair. */
function cutReason(text: string): string {
  let cut = "";
  let count = 0;
  for (const character of text) {
    if (count === SERVER_REASON_LIMIT) break;
    cut += character;
    count += 1;
  }
  return cut;
}

/**
 * A generated build bundle of a development package (`playground/generated-build.ts`): what the Playroom needs before a
 * play, the generated table as JSON and the module's text, which the engine's host loads itself (`loadGeneratedBuild`)
 * for a Playroom package address. A construction-time form of the development server, never a publication form.
 */
export interface GeneratedBuildBundle {
  /** `null` where the answer has none in today's form, as an older build's. */
  readonly needs: PlayNeeds | null;
  readonly table: string;
  readonly module: string;
  /** A debug form's source debug sidecar, made with its plan (DEBUGGER.md "Source debug sidecar"). */
  readonly sidecar?: string;
}

/**
 * Loads package `id`'s generated build, or with `"debug"` its debug form (#3027), from its endpoint on this realm's
 * origin only (`.` and `..` request nothing; a redirect is not followed). On a 404 the release form rejects with the
 * package's id and the server's reason (`cutReason`, #5269), the debug form is `unavailable` with that reason; any
 * other failure rejects with why, an unanswered request with `fetchAnswered`'s reason.
 */
export async function loadGeneratedBuild(
  id: string,
  form?: "debug",
): Promise<GeneratedBuildBundle | { readonly kind: "unavailable"; readonly reason: string }> {
  const route = form === "debug" ? "generated-debug-build.json" : "generated-build.json";
  // `id` is text a message gave: only `packageSegments`' check puts a release's name in the route.
  const path = `/dev-package/${packageSegments(id)}/${route}`;
  const url = new URL(developmentPackageUrl(id, route), globalThis.location.href);
  if (url.origin !== globalThis.location.origin || url.pathname !== path)
    throw new Error(`The id '${id}' names no package of the server.`);
  const response = await fetchAnswered(url, { cache: scriptCache(id), redirect: "error" }).catch(
    (error: unknown) => {
      if (error instanceof UnansweredRequest) throw error;
      throw new Error(
        `The server redirected the request for the generated build of package '${id}', or it failed.`,
      );
    },
  );
  if (response.status === 404) {
    const reason = cutReason((await response.text().catch(() => "")).trim());
    if (form === "debug")
      return {
        kind: "unavailable",
        reason: reason === "" ? "The server has no debug form of this package." : reason,
      };
    throw new Error(
      reason === ""
        ? `The server has no generated build of package '${id}'.`
        : `Package '${id}': ${reason}`,
    );
  }
  if (!response.ok) throw new Error(`The package request failed with HTTP ${response.status}.`);
  const value: unknown = await response.json().catch(() => null);
  if (!isRecord(value) || typeof value.table !== "string" || typeof value.module !== "string")
    throw new Error("The server's generated build is malformed.");
  return {
    // (an older build's table says that it is one, so its reader is the first to refuse it)
    needs: playNeedsOf(value.needs),
    table: value.table,
    module: value.module,
    ...(form === "debug" && typeof value.sidecar === "string" ? { sidecar: value.sidecar } : {}),
  };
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
