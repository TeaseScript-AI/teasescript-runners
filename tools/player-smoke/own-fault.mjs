// A fault of the engine's own for the browser smoke and plays by hand (#8962), which no script reaches: the package
// `own-fault`'s program is served saying a line as a speaker its plan does not have, as a wrong generator would, with the
// hash of that program in its manifest.
import { createHash } from "node:crypto";
import { startSmokeServer } from "./server.mjs";

const MANIFEST = /\/own-fault\/(?:debug-)?manifest\.json$/u;
const MODULE = /\/own-fault\/[^/]+\.mjs$/u;
/** The header of this module's own request for what the server makes. */
const UNCHANGED = "x-own-fault-unchanged";

/**
 * Answers `request` for the package `own-fault`'s program, in the form it asks, with one that says Vera's line as Nobody,
 * and for its manifest with that program's hash; false where it asks for something else. Its answer is a fault of the
 * engine's own, `TSR023`, at that line.
 */
export async function serveOwnFault(request, response) {
  const [path] = (request.url ?? "").split("?", 1);
  const manifest = MANIFEST.test(path);
  if ((!manifest && !MODULE.test(path)) || request.headers[UNCHANGED] !== undefined) return false;
  const made = async (url) =>
    fetch(new URL(url, `http://${request.headers.host}${path}`), { headers: { [UNCHANGED]: "1" } });
  const reply = await made(path);
  if (!reply.ok) return false;
  const text = await reply.text();
  if (!manifest) {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    response.end(faulty(text));
    return true;
  }
  const said = JSON.parse(text);
  const { module } = said.build;
  const program = Buffer.from(faulty(await (await made(module.name)).text()));
  module.size = program.length;
  module.sha256 = createHash("sha256").update(program).digest("hex");
  response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(said));
  return true;
}

/** The program `text` with Vera's line said as Nobody. */
function faulty(text) {
  const said = String.raw`\"speaker\":\"Vera\"`;
  if (text.split(said).length !== 2)
    throw new Error("The program of own-fault does not say one line as Vera");
  return text.replace(said, String.raw`\"speaker\":\"Nobody\"`);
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
