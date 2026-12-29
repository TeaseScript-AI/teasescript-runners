import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { PLAYGROUND_EXAMPLES } from "./examples.js";
import {
  isPackageId,
  PACKAGE_IMAGE_TYPES,
  PACKAGE_MEDIA_TYPES,
  PackageFolder,
  PackageRoot,
} from "./package-folder.js";
import { gzipped, Kept, NO_STEPPING, PublishedScripts } from "./published-script.js";
import {
  isReleaseRoute,
  latestRelease,
  RELEASE_ROUTES,
  releaseFolder,
} from "./package-releases.js";
import { framedListener, parentListener } from "./parent-host.js";
import { compileWorkspaceSource, type WorkspaceResult } from "./workspace/controller.js";
import { playgroundCertificate, playgroundCertificateNames } from "./tls.js";

export interface PlaygroundServerOptions {
  readonly projectRoot?: string;
  /**
   * A development package folder (#572), offered under `/dev-package/` (`serveRequest`): `catalog.json` (its media
   * with their XMP tags and its `.tease` files), `files/<path>`, `published.json`, `generated-build.json`, its debug
   * form `generated-debug-build.json`, and `hallway.json`, what a parent page's hallway shows. Without it, these
   * routes are absent.
   */
  readonly packageRoot?: string;
  /**
   * A folder of development packages (#570), each a direct subfolder, offered as `packageRoot` is but at
   * `/dev-package/<id>/<route>`, where `<id>` is the subfolder's name, with their releases (`package-releases.ts`). It
   * cannot be combined with `packageRoot`.
   */
  readonly packagesRoot?: string;
}

export interface StartPlaygroundServerOptions extends PlaygroundServerOptions {
  readonly host?: string;
  readonly port?: number;
  /**
   * Serve HTTPS with a self-signed development certificate (`--https`), so that a browser on another machine of the
   * local network has the secure context the Playroom's camera needs.
   */
  readonly https?: boolean;
  /**
   * A port for the host's parent page of the hosted Playroom (`PARENT_PORT`, `parent-host.ts`): at `/?package=<id>` it
   * frames that package's Playroom of this server and keeps its data, and a tab that opens the Playroom's own address
   * for a package is sent there. A root of packages has one at the port after `port` when none is named; without such a
   * root there is none unless it is named.
   */
  readonly parentPort?: number;
}

export function createPlaygroundServer(options: PlaygroundServerOptions = {}): Server {
  return createServer(playgroundRequestListener(options));
}

function playgroundRequestListener(options: PlaygroundServerOptions): RequestListener {
  const projectRoot = resolve(options.projectRoot ?? defaultProjectRoot());
  const playgroundRoot = resolve(projectRoot, "playground");
  const distRoot = resolve(projectRoot, "dist");
  const examplesRoot = resolve(projectRoot, "examples");
  if (options.packageRoot !== undefined && options.packagesRoot !== undefined) {
    throw new TypeError("A playground serves either one package folder or a root of packages.");
  }
  const packageFolder =
    options.packageRoot === undefined ? null : new PackageFolder(resolve(options.packageRoot));
  const packageRoot =
    options.packagesRoot === undefined ? null : new PackageRoot(resolve(options.packagesRoot));
  const workspace: AutomationWorkspace = {
    source: "",
    sourceRevision: 0,
    lastCompileResult: null,
    resultRevision: null,
  };
  const publishedScripts = new PublishedScripts();
  const assets = new Kept<Buffer>(KEPT_ASSETS);

  return (request, response) => {
    void serveRequest(
      request,
      { projectRoot, playgroundRoot, distRoot, examplesRoot, packageFolder, packageRoot },
      workspace,
      publishedScripts,
      assets,
      response,
    ).catch((error: unknown) => {
      const cause = error instanceof Error ? (error.stack ?? error.message) : String(error);
      // The path without its query, which may carry a credential.
      const path = request.url?.split("?", 1)[0] ?? "?";
      process.stderr.write(`${request.method ?? "?"} ${path} failed: ${cause}\n`);
      if (!response.headersSent)
        sendJson(response, 500, { error: { code: "internalError", message: "Server error." } });
      else response.destroy();
    });
  };
}

export async function startPlaygroundServer(
  options: StartPlaygroundServerOptions = {},
): Promise<Server | HttpsServer> {
  const host = options.host ?? process.env.HOST ?? "127.0.0.1";
  const port = options.port ?? environmentPort(process.env.PORT) ?? 4173;
  if (host.length === 0) throw new TypeError("HOST must not be empty.");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new RangeError("PORT must be an integer from 1 through 65535.");
  }
  const packageRoot = nonEmpty(options.packageRoot ?? process.env.PLAYGROUND_PACKAGE);
  const packagesRoot = nonEmpty(options.packagesRoot ?? process.env.PLAYGROUND_PACKAGES);
  if (packageRoot !== undefined && packagesRoot !== undefined) {
    throw new TypeError("Set PLAYGROUND_PACKAGE or PLAYGROUND_PACKAGES, not both.");
  }
  const playroom = playgroundRequestListener({
    ...options,
    ...(packageRoot === undefined ? {} : { packageRoot }),
    ...(packagesRoot === undefined ? {} : { packagesRoot }),
  });
  const https = options.https ?? process.argv.includes("--https");
  const parentPort =
    options.parentPort ??
    environmentPort(process.env.PARENT_PORT) ??
    (packagesRoot === undefined ? undefined : port + 1);
  // An origin names its port, so the parent's may not be one the system picks (PORT's own check refuses 0).
  if (
    parentPort !== undefined &&
    (!Number.isInteger(parentPort) || parentPort <= 0 || parentPort > 65535 || parentPort === port)
  )
    throw new RangeError("PARENT_PORT must be an integer from 1 through 65535 other than PORT.");
  const ports = { scheme: https ? "https" : "http", frame: port, parent: parentPort ?? 0 } as const;
  const certificate = https
    ? await playgroundCertificate(
        resolve(options.projectRoot ?? defaultProjectRoot()),
        playgroundCertificateNames(host, process.env.PLAYGROUND_TLS_NAMES),
      )
    : null;
  const serve = (listener: RequestListener) =>
    certificate === null ? createServer(listener) : createHttpsServer(certificate, listener);
  const listen = (server: Server | HttpsServer, at: number) =>
    new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(at, host, () => {
        server.off("error", reject);
        resolveListen();
      });
    });
  const server = serve(parentPort === undefined ? playroom : framedListener(playroom, ports));
  await listen(server, port);
  if (parentPort !== undefined) {
    const parent = serve(parentListener(playroom, ports));
    // A parent that cannot listen leaves no playground listening.
    await listen(parent, parentPort).catch((error: unknown) => {
      server.close();
      throw new Error(`The hallway cannot use port ${parentPort}; name another with PARENT_PORT.`, {
        cause: error,
      });
    });
    server.once("close", () => parent.close());
  }
  const printableHost = host.includes(":") ? `[${host}]` : host;
  process.stdout.write(
    `TeaseScript playground: ${https ? "https" : "http"}://${printableHost}:${port}/\n`,
  );
  if (parentPort !== undefined)
    process.stdout.write(
      `Hosted Playroom: ${https ? "https" : "http"}://${printableHost}:${parentPort}/?package=<folder name>\n`,
    );
  if (https)
    process.stdout.write(
      "Self-signed certificate: the browser warns once; accept it to continue (development only).\n",
    );
  if (packageRoot !== undefined) {
    process.stdout.write(`Development package: ${resolve(packageRoot)}\n`);
  }
  if (packagesRoot !== undefined) {
    process.stdout.write(
      `Development packages: ${resolve(packagesRoot)} (open one with /player/?package=<folder name>)\n`,
    );
  }
  return server;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}

interface StaticRoots {
  readonly projectRoot: string;
  readonly playgroundRoot: string;
  readonly distRoot: string;
  readonly examplesRoot: string;
  readonly packageFolder: PackageFolder | null;
  readonly packageRoot: PackageRoot | null;
}

interface AutomationWorkspace {
  source: string;
  sourceRevision: number;
  lastCompileResult: WorkspaceResult | null;
  resultRevision: number | null;
}

async function serveRequest(
  request: IncomingMessage,
  roots: StaticRoots,
  workspace: AutomationWorkspace,
  publishedScripts: PublishedScripts,
  assets: Kept<Buffer>,
  response: ServerResponse,
): Promise<void> {
  const method = request.method ?? "GET";
  const requestUrl = request.url ?? "/";
  const rawPath = requestUrl.split("?", 1)[0] ?? "/";
  if (rawPath.startsWith("/api/workspace")) {
    await serveWorkspaceApi(request, rawPath, workspace, response);
    return;
  }
  if (method !== "GET" && method !== "HEAD") {
    sendText(response, 405, "Method not allowed.\n", method === "HEAD");
    return;
  }

  let pathname: string;
  try {
    const rawPath = requestUrl.split("?", 1)[0] ?? "/";
    pathname = decodeURIComponent(rawPath);
  } catch {
    sendText(response, 400, "Malformed request path.\n", method === "HEAD");
    return;
  }
  if (unsafePath(pathname)) {
    sendText(response, 400, "Rejected unsafe request path.\n", method === "HEAD");
    return;
  }
  const packagePath = developmentPackagePath(pathname, roots);
  // A package's releases (#6334, `package-releases.ts`): the name of its latest, and what each release stored when it
  // was published, which never changes; its files are served below.
  if (packagePath?.kind === "root" && packagePath.route === "latest.json") {
    const latest = await latestRelease(packagePath.root.root, packagePath.id);
    if (latest === null) sendText(response, 404, "Not found.\n", method === "HEAD");
    else sendJson(response, 200, { release: latest });
    return;
  }
  const release = packagePath?.kind === "root" ? releaseOf(packagePath) : null;
  if (release !== null && isReleaseRoute(release.route)) {
    const stored =
      release.folder === null
        ? null
        : await readFile(join(release.folder, RELEASE_ROUTES[release.route])).catch(
            (error: unknown) => {
              if (isNodeError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR"))
                return null;
              throw error;
            },
          );
    // A release that is present but has no debug form says why; a removed one is not found.
    const present =
      stored === null && release.route === "generated-debug-build.json" && release.folder !== null
        ? (await lstat(release.folder).catch(() => null))?.isDirectory() === true
        : false;
    if (stored === null)
      sendText(response, 404, present ? `${NO_STEPPING}\n` : "Not found.\n", method === "HEAD");
    else if (RELEASE_ROUTES[release.route].endsWith(".gz"))
      sendGzippedJson(request, response, stored, method === "HEAD", IMMUTABLE);
    else {
      response.statusCode = 200;
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.setHeader("Content-Length", stored.length);
      response.setHeader("Cache-Control", IMMUTABLE);
      response.end(method === "HEAD" ? undefined : stored);
    }
    return;
  }
  // For the Playroom's package address `?package=<id>`: its build in either form (`PublishedScripts.packageBuild`),
  // else a 404 that says why.
  if (
    packagePath?.route === "generated-build.json" ||
    packagePath?.route === "generated-debug-build.json"
  ) {
    const form = packagePath.route === "generated-build.json" ? "release" : "debug";
    const folder =
      packagePath.kind === "folder"
        ? packagePath.folder
        : await packagePath.root.package(packagePath.id);
    if (folder === null) sendText(response, 404, "Not found.\n", method === "HEAD");
    else {
      const id = packagePath.kind === "folder" ? "" : packagePath.id;
      const build = await publishedScripts.packageBuild(id, folder.root, () => folder.scan(), form);
      if (build.kind === "written") {
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.setHeader("Content-Length", build.bytes.length);
        response.setHeader("Cache-Control", "no-store");
        response.end(method === "HEAD" ? undefined : build.bytes);
      } else if (build.kind === "build")
        sendGzippedJson(request, response, build.gzipped, method === "HEAD");
      else sendText(response, 404, `${build.reason}\n`, method === "HEAD");
    }
    return;
  }
  // Its title, author and errors, for a host's parent page before any room opens (#5853).
  if (packagePath?.route === "hallway.json") {
    const folder =
      packagePath.kind === "folder"
        ? packagePath.folder
        : await packagePath.root.package(packagePath.id);
    if (folder === null) sendText(response, 404, "Not found.\n", method === "HEAD");
    else sendJson(response, 200, publishedScripts.hallway(await folder.scan()));
    return;
  }
  // A published script is compiled by the server (#2708, `published-script.ts`).
  if (packagePath?.route === "catalog.json" || packagePath?.route === "published.json") {
    const folder =
      packagePath.kind === "folder"
        ? packagePath.folder
        : await packagePath.root.package(packagePath.id);
    if (folder === null) sendText(response, 404, "Not found.\n", method === "HEAD");
    else if (packagePath.route === "catalog.json") sendJson(response, 200, await folder.scan());
    else {
      const id = packagePath.kind === "folder" ? "" : packagePath.id;
      const body = await publishedScripts.gzipped(id, await folder.scan());
      sendGzippedJson(request, response, body, method === "HEAD");
    }
    return;
  }

  const target = resolveTarget(pathname, roots);
  if (target === null) {
    sendText(response, 404, "Not found.\n", method === "HEAD");
    return;
  }
  try {
    const [canonicalRoot, canonicalPath] = await Promise.all([
      realpath(target.root),
      realpath(target.path),
    ]);
    if (!isInside(canonicalRoot, canonicalPath)) {
      sendText(response, 400, "Rejected unsafe request path.\n", method === "HEAD");
      return;
    }
    // The package file route serves exactly what the catalog lists, which leaves out links.
    if (
      target.linksAllowed === false &&
      canonicalPath !== resolve(canonicalRoot, relative(target.root, target.path))
    ) {
      sendText(response, 404, "Not found.\n", method === "HEAD");
      return;
    }
    const information = await stat(canonicalPath);
    if (!information.isFile()) {
      sendText(response, 404, "Not found.\n", method === "HEAD");
      return;
    }
    if (target.gzipped === true && request.headers.range === undefined) {
      const body = await assets.get(
        canonicalPath,
        `${information.size}:${information.mtimeMs}`,
        async () => gzipped(await readFile(canonicalPath)),
      );
      sendGzipped(request, response, contentType(target.path), body, method === "HEAD", IMMUTABLE);
      return;
    }
    // A release path names one immutable byte sequence (#6334). Hashing the path keeps the strong tag short
    // without reading the whole file for a range.
    const tag = target.immutable
      ? `"${createHash("sha256").update(pathname).digest("base64url")}"`
      : undefined;
    if (tag !== undefined) response.setHeader("ETag", tag);
    if (target.gzipped === true) response.setHeader("Vary", "Accept-Encoding");
    // Chromium seeks with single ranges (#6016). A mismatched If-Range gets the whole file (RFC 9110, If-Range).
    const ifRange = request.headers["if-range"];
    const range =
      method === "GET" && (ifRange === undefined || ifRange === tag)
        ? byteRange(request.headers.range, information.size)
        : null;
    if (range === "unsatisfiable") {
      response.statusCode = 416;
      response.setHeader("Content-Range", `bytes */${information.size}`);
      response.end();
      return;
    }
    response.statusCode = range === null ? 200 : 206;
    response.setHeader("Content-Type", contentType(target.path));
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader(
      "Content-Length",
      range === null ? information.size : range.end - range.start + 1,
    );
    if (range !== null)
      response.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${information.size}`);
    response.setHeader("Cache-Control", target.immutable === true ? IMMUTABLE : "no-store");
    if (method === "HEAD") {
      response.end();
      return;
    }
    const stream = createReadStream(canonicalPath, range ?? {});
    stream.on("error", () => {
      if (!response.headersSent) sendText(response, 500, "Unable to read file.\n", false);
      else response.destroy();
    });
    stream.pipe(response);
  } catch (error) {
    const code = isNodeError(error) ? error.code : "";
    sendText(
      response,
      code === "ENOENT" || code === "ENOTDIR" ? 404 : 500,
      code === "ENOENT" || code === "ENOTDIR" ? "Not found.\n" : "Server error.\n",
      method === "HEAD",
    );
  }
}

async function serveWorkspaceApi(
  request: IncomingMessage,
  pathname: string,
  workspace: AutomationWorkspace,
  response: ServerResponse,
): Promise<void> {
  if (!isLoopback(request.socket.remoteAddress)) {
    sendJson(response, 403, {
      error: {
        code: "loopbackOnly",
        message: "Workspace automation is available only to loopback clients.",
      },
    });
    return;
  }
  const method = request.method ?? "GET";
  if (pathname === "/api/workspace" && method === "GET") {
    sendJson(response, 200, workspaceView(workspace));
    return;
  }
  if (pathname === "/api/workspace/result" && method === "GET") {
    sendJson(response, 200, {
      sourceRevision: workspace.sourceRevision,
      resultRevision: workspace.resultRevision,
      stale: workspace.resultRevision !== workspace.sourceRevision,
      result: workspace.lastCompileResult,
    });
    return;
  }
  if (pathname === "/api/workspace/source" && method === "PUT") {
    if (!isUtf8Text(request.headers["content-type"])) {
      sendJson(response, 415, {
        error: {
          code: "unsupportedContentType",
          message: "Source uploads require Content-Type: text/plain; charset=utf-8.",
        },
      });
      return;
    }
    const body = await readUtf8Body(request);
    if (!body.ok) {
      sendJson(response, body.status, { error: body.error });
      return;
    }
    workspace.source = body.text;
    workspace.sourceRevision += 1;
    workspace.lastCompileResult = null;
    workspace.resultRevision = null;
    sendJson(response, 200, workspaceView(workspace));
    return;
  }
  if (pathname === "/api/workspace/compile" && method === "POST") {
    if (await hasUnexpectedBody(request)) {
      sendJson(response, 400, {
        error: {
          code: "unexpectedBody",
          message: "This operation does not accept a request body.",
        },
      });
      return;
    }
    const result = compileWorkspaceSource(workspace.source);
    workspace.lastCompileResult = result;
    workspace.resultRevision = workspace.sourceRevision;
    sendJson(response, 200, {
      sourceRevision: workspace.sourceRevision,
      resultRevision: workspace.resultRevision,
      stale: false,
      result,
    });
    return;
  }
  sendJson(response, 405, {
    error: { code: "methodNotAllowed", message: "Unsupported workspace route or method." },
  });
}

function workspaceView(workspace: AutomationWorkspace) {
  return {
    source: workspace.source,
    sourceRevision: workspace.sourceRevision,
    resultRevision: workspace.resultRevision,
    stale: workspace.resultRevision !== workspace.sourceRevision,
    result: workspace.lastCompileResult,
  };
}

function isLoopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function isUtf8Text(value: string | string[] | undefined): boolean {
  if (typeof value !== "string") return false;
  return /^text\/plain(?:\s*;\s*charset=utf-8)?\s*$/iu.test(value);
}

async function readUtf8Body(
  request: IncomingMessage,
): Promise<
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: { readonly code: string; readonly message: string };
    }
> {
  const chunks: Buffer[] = [];
  for await (const chunk of request)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  try {
    return {
      ok: true,
      text: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    };
  } catch {
    return {
      ok: false,
      status: 400,
      error: { code: "malformedUtf8", message: "Source must be valid UTF-8 text." },
    };
  }
}

async function hasUnexpectedBody(request: IncomingMessage): Promise<boolean> {
  const length = request.headers["content-length"];
  if (length !== undefined && (!/^\d+$/u.test(length) || Number(length) !== 0)) {
    request.resume();
    return true;
  }
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (buffer.length !== 0) {
      request.resume();
      return true;
    }
  }
  return false;
}

interface StaticTarget {
  readonly root: string;
  readonly path: string;
  /** Whether the path may pass through a link, as long as it stays inside the root. */
  readonly linksAllowed?: false;
  /**
   * Whether the path only ever names these bytes, as a release's does and as a built asset's, whose name holds a hash
   * (`player/vue/vite.config.ts`): the browser may keep the file.
   */
  readonly immutable?: true;
  /** Whether it is text worth compressing, sent whole. */
  readonly gzipped?: true;
}

function resolveTarget(pathname: string, roots: StaticRoots): StaticTarget | null {
  if (pathname === "/vendor/color.js") {
    const root = resolve(roots.projectRoot, "node_modules/colorjs.io/dist");
    return { root, path: resolve(root, "color.js") };
  }
  if (pathname === "/vendor/re2js.js") {
    const root = resolve(roots.projectRoot, "node_modules/re2js/build");
    return { root, path: resolve(root, "index.js") };
  }
  if (pathname === "/") {
    return { root: roots.playgroundRoot, path: resolve(roots.playgroundRoot, "index.html") };
  }
  if (pathname === "/playground.css") {
    return { root: roots.playgroundRoot, path: resolve(roots.playgroundRoot, "playground.css") };
  }
  if (pathname === "/player" || pathname === "/player/") {
    const playerBuildRoot = resolve(roots.distRoot, "player-app");
    return { root: playerBuildRoot, path: resolve(playerBuildRoot, "index.html") };
  }
  if (pathname.startsWith("/player/")) {
    const relativePath = pathname.slice("/player/".length);
    const playerBuildRoot = resolve(roots.distRoot, "player-app");
    const target = resolveInside(playerBuildRoot, relativePath);
    // A source map is named after its script's bytes, not its own.
    const hashed = relativePath.startsWith("assets/") && !relativePath.endsWith(".map");
    if (target === null || !hashed) return target;
    return {
      ...target,
      immutable: true,
      ...(/\.(?:js|css)$/u.test(relativePath) ? { gzipped: true } : {}),
    };
  }
  if (pathname.startsWith("/dist/")) {
    return resolveInside(roots.distRoot, pathname.slice("/dist/".length));
  }
  const packagePath = developmentPackagePath(pathname, roots);
  if (packagePath !== null) {
    const release = packagePath.kind === "root" ? releaseOf(packagePath) : null;
    if (release !== null) {
      if (!release.route.startsWith("files/") || release.folder === null) return null;
      const relativePath = release.route.slice("files/".length);
      if (
        !servedExtension(extname(relativePath).toLowerCase()) ||
        relativePath.split("/").some((segment) => segment.startsWith("."))
      )
        return null;
      const target = resolveInside(join(release.folder, "files"), relativePath);
      return target === null ? null : { ...target, linksAllowed: false, immutable: true };
    }
    if (!packagePath.route.startsWith("files/")) return null;
    const relativePath = packagePath.route.slice("files/".length);
    if (
      !servedExtension(extname(relativePath).toLowerCase()) ||
      relativePath.split("/").some((segment) => segment.startsWith("."))
    )
      return null;
    // A package of a root is served from the root, so a link as its folder is refused like any other link.
    const target =
      packagePath.kind === "folder"
        ? resolveInside(packagePath.folder.root, relativePath)
        : resolveInside(packagePath.root.root, `${packagePath.id}/${relativePath}`);
    return target === null ? null : { ...target, linksAllowed: false };
  }
  if (pathname.startsWith("/examples/")) {
    const relativePath = pathname.slice("/examples/".length);
    const allowed = Object.values(PLAYGROUND_EXAMPLES).some(
      (example) => relativePath === `playground/${example.file}`,
    );
    return allowed ? resolveInside(roots.examplesRoot, relativePath) : null;
  }
  return null;
}

/**
 * The package and the rest of a `/dev-package/` path: the single package folder, or the package of a root named by
 * the first segment. `null` when the path names no package the server could offer.
 */
function developmentPackagePath(
  pathname: string,
  roots: StaticRoots,
):
  | { readonly kind: "folder"; readonly folder: PackageFolder; readonly route: string }
  | {
      readonly kind: "root";
      readonly root: PackageRoot;
      readonly id: string;
      readonly route: string;
    }
  | null {
  if (!pathname.startsWith("/dev-package/")) return null;
  const rest = pathname.slice("/dev-package/".length);
  if (roots.packageFolder !== null)
    return { kind: "folder", folder: roots.packageFolder, route: rest };
  if (roots.packageRoot === null) return null;
  const separator = rest.indexOf("/");
  const id = rest.slice(0, separator);
  return separator > 0 && isPackageId(id)
    ? { kind: "root", root: roots.packageRoot, id, route: rest.slice(separator + 1) }
    : null;
}

/** How a route that never changes is cached: a release's (#6334). */
const IMMUTABLE = "public, max-age=31536000, immutable";

/** How many of the built Playroom's scripts and styles are kept compressed: more than one build has, a few MB. */
const KEPT_ASSETS = 64;

/**
 * The release a package path of a root names, `releases/<name>/<route>`, with its folder (`null` for a name that is no
 * folder name); `null` for a path of the package itself.
 */
function releaseOf(path: {
  readonly root: PackageRoot;
  readonly id: string;
  readonly route: string;
}): { readonly folder: string | null; readonly route: string } | null {
  // `s`: a file's path may hold a line or paragraph separator, which the package path check admits.
  const found = /^releases\/([^/]+)\/(.+)$/su.exec(path.route);
  return found === null
    ? null
    : { folder: releaseFolder(path.root.root, path.id, found[1]!), route: found[2]! };
}

/**
 * The one byte range `header` asks of a file of `size` bytes, inclusive; `null` for none, several, or a malformed or
 * reversed one, which get the whole file; `"unsatisfiable"` for a valid range that starts past the end. The unit is
 * read without regard to case.
 */
function byteRange(
  header: string | undefined,
  size: number,
): { readonly start: number; readonly end: number } | null | "unsatisfiable" {
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(header ?? "");
  if (match === null || (match[1] === "" && match[2] === "")) return null;
  const [first, last] = [match[1]!, match[2]!];
  // A suffix range, `bytes=-N`: the last N bytes.
  if (first === "") {
    const length = Math.min(Number(last), size);
    return length === 0 ? "unsatisfiable" : { start: size - length, end: size - 1 };
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: last === "" ? size - 1 : Math.min(Number(last), size - 1) };
}

function servedExtension(extension: string): boolean {
  return PACKAGE_IMAGE_TYPES.has(extension) || PACKAGE_MEDIA_TYPES.has(extension);
}

function resolveInside(root: string, relativePath: string): StaticTarget | null {
  if (relativePath.length === 0) return null;
  const target = resolve(root, relativePath);
  return isInside(root, target) ? { root, path: target } : null;
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`);
}

function unsafePath(pathname: string): boolean {
  return (
    pathname.includes("\\") ||
    pathname.includes("\0") ||
    pathname.split("/").some((segment) => segment === ".." || segment === ".")
  );
}

function contentType(path: string): string {
  const extension = extname(path).toLowerCase();
  const packageType = PACKAGE_IMAGE_TYPES.get(extension) ?? PACKAGE_MEDIA_TYPES.get(extension);
  if (packageType !== undefined) return packageType;
  switch (extension) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".ttf":
      return "font/ttf";
    case ".json":
    case ".map":
      return "application/json; charset=utf-8";
    case ".tease":
    case ".txt":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function sendText(
  response: import("node:http").ServerResponse,
  status: number,
  body: string,
  headOnly: boolean,
): void {
  response.statusCode = status;
  response.setHeader("Content-Type", "text/plain; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(body));
  response.end(headOnly ? undefined : body);
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(text));
  response.setHeader("Cache-Control", "no-store");
  response.end(text);
}

function sendGzippedJson(
  request: IncomingMessage,
  response: ServerResponse,
  compressed: Buffer,
  headOnly: boolean,
  cache = "no-store",
): void {
  sendGzipped(request, response, "application/json; charset=utf-8", compressed, headOnly, cache);
}

function sendGzipped(
  request: IncomingMessage,
  response: ServerResponse,
  type: string,
  compressed: Buffer,
  headOnly: boolean,
  cache: string,
): void {
  const body = acceptsGzip(request.headers["accept-encoding"]) ? compressed : null;
  const sent = body ?? gunzipSync(compressed);
  response.statusCode = 200;
  response.setHeader("Content-Type", type);
  if (body !== null) response.setHeader("Content-Encoding", "gzip");
  response.setHeader("Vary", "Accept-Encoding");
  response.setHeader("Content-Length", sent.length);
  response.setHeader("Cache-Control", cache);
  response.end(headOnly ? undefined : sent);
}

/** Whether an `Accept-Encoding` header accepts gzip: by its name, else by `*`, with a quality above 0. */
function acceptsGzip(header: string | undefined): boolean {
  const qualities = new Map<string, number>();
  for (const item of header?.split(",") ?? []) {
    const [coding = "", ...parameters] = item.split(";").map((part) => part.trim().toLowerCase());
    const quality = parameters.find((parameter) => parameter.startsWith("q="));
    qualities.set(coding, quality === undefined ? 1 : Number(quality.slice(2)));
  }
  return (qualities.get("gzip") ?? qualities.get("*") ?? 0) > 0;
}

function environmentPort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/u.test(value)) throw new RangeError("PORT must be a decimal integer.");
  return Number(value);
}

function defaultProjectRoot(): string {
  return resolve(fileURLToPath(new URL("../..", import.meta.url)));
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  await startPlaygroundServer();
}
