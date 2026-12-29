// A fault of the engine's own for the browser smoke and plays by hand (#8962), which no script reaches: the package
// `own-fault`'s program is served saying a line as a speaker its plan does not have, as a wrong generator would.
import { startSmokeServer } from "./server.mjs";

const BUILD = /\/own-fault\/generated-(?:debug-)?build\.json$/u;
/** The header of this module's own request for the build the server makes. */
const UNCHANGED = "x-own-fault-unchanged";

/**
 * Answers `request` with the package `own-fault`'s build, in the form it asks, whose program says Vera's line as Nobody;
 * false where it asks for something else. Its answer is a fault of the engine's own, `TSR023`, at that line.
 */
export async function serveOwnFault(request, response) {
  const [path] = (request.url ?? "").split("?", 1);
  if (!BUILD.test(path) || request.headers[UNCHANGED] !== undefined) return false;
  const reply = await fetch(`http://${request.headers.host}${request.url}`, {
    headers: { [UNCHANGED]: "1" },
  });
  if (!reply.ok) return false;
  const build = await reply.json();
  const said = String.raw`\"speaker\":\"Vera\"`;
  if (build.module.split(said).length !== 2)
    throw new Error("The program of own-fault does not say one line as Vera");
  const module = build.module.replace(said, String.raw`\"speaker\":\"Nobody\"`);
  response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({ ...build, module }));
  return true;
}

/** Runs `run` with the origin of a smoke server of its own over the test packages, `own-fault` as above. */
export async function withOwnFault(run) {
  const { server, origin } = await startSmokeServer();
  const [handle] = server.listeners("request");
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    serveOwnFault(request, response).then(
      (served) => served || handle(request, response),
      (error) => response.writeHead(500).end(String(error)),
    );
  });
  try {
    await run(origin);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
