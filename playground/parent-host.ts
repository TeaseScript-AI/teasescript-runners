import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";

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

/** The origin of `port` under the name `request` was sent to, as a URL normalizes it. */
function originAt(request: IncomingMessage, scheme: string, port: number): string {
  const url = new URL(`${scheme}://${request.headers.host ?? "localhost"}`);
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

/** The Playroom's listener with `/player/hosting.json`, which names the parent page allowed to hold its data. */
export function framedListener(listener: RequestListener, ports: HostingPorts): RequestListener {
  return (request, response) => {
    if (request.url?.split("?", 1)[0] === "/player/hosting.json")
      return sendJson(response, { parentOrigin: originAt(request, ports.scheme, ports.parent) });
    return listener(request, response);
  };
}

/**
 * The package data the parent page reads: a package's generated build and its debug form, and what its hallway shows of
 * it (title, author, errors), each also of a release (#6334), and the name of its latest release; nothing else of it.
 */
const BUILD_ROUTE =
  /^\/dev-package\/[^/]+\/(?:latest|(?:releases\/[^/]+\/)?(?:generated(?:-debug)?-build|hallway))\.json$/u;

/**
 * The parent page's listener: the page at `/`, the host's launch at `/launch.json`, and through `listener` the built
 * app's assets, a package's generated builds, its hallway's facts and its latest release's name, which the parent reads
 * as data; nothing else, so that no package file runs on the parent's origin. `launch` is the launch's Debug field,
 * which a test may change or leave out.
 */
export function parentListener(
  listener: RequestListener,
  ports: HostingPorts,
  // The playground's package address offers Debug to everyone (DEBUGGER.md "Offered today"), and so does its host.
  launch: { readonly debug?: boolean } = { debug: true },
): RequestListener {
  return (request, response) => {
    const url = request.url ?? "/";
    const at = url.indexOf("?");
    const [path, query] = at < 0 ? [url, ""] : [url.slice(0, at), url.slice(at)];
    if (path === "/launch.json")
      return sendJson(response, {
        frameOrigin: originAt(request, ports.scheme, ports.frame),
        player: PLAYER,
        devices: DEVICES,
        ...launch,
      });
    if (path === "/") request.url = `/player/parent.html${query}`;
    else if (!path.startsWith("/player/assets/") && !BUILD_ROUTE.test(path)) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found.\n");
      return;
    }
    return listener(request, response);
  };
}
