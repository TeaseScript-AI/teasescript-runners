import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { fileEnding, MANIFEST_NAME } from "../player/publication/file-names.js";

/*
 * The hosted Playroom on the playground (docs/DATA-AND-API.md "The parent's port"): a second listener serves the host's
 * parent page, which frames the Playroom of the first listener's origin and keeps its Tease's data. Each origin is the
 * name the browser asked for with the other listener's port, so that both stay reachable under any name of this host.
 */

/** The player whose data the playground's parent keeps: one local profile. */
const PLAYER = "local";
/** The devices the playground grants a package's Playroom, as its direct address grants itself the camera (#3038). */
const DEVICES = ["camera"];

export interface HostingPorts {
  readonly scheme: "http" | "https";
  readonly frame: number;
  readonly parent: number;
}

/**
 * The origin of `port` under the name `request` was sent to, as a URL normalizes it: `localhost` where it has no `Host`
 * header, or one that no URL can be made from.
 */
function originAt(request: IncomingMessage, scheme: string, port: number): string {
  const named = `${scheme}://${request.headers.host ?? "localhost"}`;
  const url = new URL(URL.canParse(named) ? named : `${scheme}://localhost`);
  url.port = String(port);
  return url.origin;
}

function sendJson(response: ServerResponse, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  response.end(text);
}

/** The request's path and its query from the first question mark on: a package's name may hold another. */
function pathAndQuery(request: IncomingMessage): [path: string, query: string] {
  const url = request.url ?? "/";
  const at = url.indexOf("?");
  return at < 0 ? [url, ""] : [url.slice(0, at), url.slice(at)];
}

/**
 * The query fields that keep the Playroom's own page in a tab: `direct` asks for it, `dev` is the development preview,
 * and `room` a room of that page.
 */
const OWN_PAGE = ["direct", "dev", "room"];

/**
 * The parent page's address where a tab asks for a package's Playroom (`/player/`, `/player` or `/player/index.html`), so
 * that every link opens the same Playroom (#8243); null for any other request, such as the parent's own frame. To plain
 * HTTP on another machine a browser names no destination, and the parent page, which needs a secure context, does not
 * open there: that link keeps the Playroom's own page.
 */
function hallwayOf(request: IncomingMessage, ports: HostingPorts): string | null {
  if (request.headers["sec-fetch-dest"] !== "document") return null;
  const [path, query] = pathAndQuery(request);
  const asked = new URLSearchParams(query);
  const id = asked.get("package");
  if (!/^\/player(?:\/(?:index\.html)?)?$/u.test(path) || id === null) return null;
  if (OWN_PAGE.some((field) => asked.has(field))) return null;
  return `${originAt(request, ports.scheme, ports.parent)}/?package=${encodeURIComponent(id)}`;
}

/**
 * The Playroom's listener with `/player/hosting.json`, which names the parent page allowed to hold its data, and with a
 * tab that opens a package's Playroom sent to that parent page.
 */
export function framedListener(listener: RequestListener, ports: HostingPorts): RequestListener {
  return (request, response) => {
    if (request.url?.split("?", 1)[0] === "/player/hosting.json")
      return sendJson(response, { parentOrigin: originAt(request, ports.scheme, ports.parent) });
    const hallway = hallwayOf(request, ports);
    if (hallway !== null) {
      response.writeHead(302, { location: hallway, "cache-control": "no-store" });
      response.end();
      return;
    }
    return listener(request, response);
  };
}

/**
 * Whether `path` is package data that the parent page reads: a package's manifest and its debug form's, and the
 * generated table each names, also of a release (#6334), and the name of its latest release; nothing else of it, no
 * module among it.
 */
function isParentData(path: string): boolean {
  const [, release, name = ""] =
    /^\/dev-package\/[^/]+\/(releases\/[^/]+\/)?([^/]+)$/u.exec(path) ?? [];
  if (name === "latest.json") return release === undefined;
  if (name === MANIFEST_NAME.release || name === MANIFEST_NAME.debug) return true;
  const ending = fileEnding(name);
  return ending === "table.json" || ending === "debug.table.json";
}

/**
 * The parent page's listener: the page at `/`, the host's launch at `/launch.json`, and through `listener` the built
 * app's assets, a package's manifests and generated tables and its latest release's name, which the parent reads as
 * data; nothing else, so that no package file runs on the parent's origin. `launch` is the launch's Debug field,
 * which a test may change or leave out.
 */
export function parentListener(
  listener: RequestListener,
  ports: HostingPorts,
  // The playground's package address offers Debug to everyone (DEBUGGER.md "Offered today"), and so does its host.
  launch: { readonly debug?: boolean } = { debug: true },
): RequestListener {
  return (request, response) => {
    const [path, query] = pathAndQuery(request);
    if (path === "/launch.json")
      return sendJson(response, {
        frameOrigin: originAt(request, ports.scheme, ports.frame),
        player: PLAYER,
        devices: DEVICES,
        ...launch,
      });
    if (path === "/") request.url = `/player/parent.html${query}`;
    else if (!path.startsWith("/player/assets/") && !isParentData(path)) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found.\n");
      return;
    }
    return listener(request, response);
  };
}
