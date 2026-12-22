// The Playroom browser smoke's server (`tools/player-browser-smoke.mjs`): the playground over the test packages.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createPlaygroundServer } from "../../dist/playground/server.js";
import { requestedPackage } from "./extra.mjs";
import { packageFile, withPackageAddresses } from "./package-addresses.mjs";
import { servePageTiming } from "./page-timed/serve.mjs";
import { stalePlayroomBuild } from "./playroom-build.mjs";

// The test packages: house compiles and starts at its main.tease; broken does not compile.
export const FIXTURE_PACKAGES = fileURLToPath(
  new URL("../../tests/fixtures/packages/", import.meta.url),
);
const PLAYER_APP = fileURLToPath(new URL("../../dist/player-app", import.meta.url));

/** Answers `file` as a JavaScript module, its bare imports of dependencies at their addresses; 404 where unread. */
function answerModule(response, file) {
  void readFile(file, "utf8").then(
    (module) => {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      response.end(withPackageAddresses(module));
    },
    () => {
      response.writeHead(404);
      response.end();
    },
  );
}

/**
 * The playground over the test packages or `packagesRoot`, plus `extraPackages`' (`readExtra`); `/smoke/` an empty page,
 * `/smoke/<path>` `dist/player/<path>`, `/src/<path>` `dist/src/<path>`, their packages under `/node_modules/`
 * (`package-addresses.mjs`); with `onPageNote`, the page script at the head of `/player/` and its notes to it
 * (`page-timed/serve.mjs`). Throws where the Playroom build is missing or stale (`stalePlayroomBuild`).
 */
export async function startSmokeServer(
  packagesRoot = FIXTURE_PACKAGES,
  extraPackages = null,
  onPageNote = null,
) {
  const stale = stalePlayroomBuild(fileURLToPath(new URL("../..", import.meta.url)));
  if (stale !== null) throw new Error(stale);
  const server = createPlaygroundServer({ packagesRoot });
  const [handleRequest] = server.listeners("request");
  const [handleExtra] =
    extraPackages === null
      ? []
      : createPlaygroundServer({ packagesRoot: extraPackages.root }).listeners("request");
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    const path = (request.url ?? "").split("?", 1)[0];
    if (onPageNote !== null && servePageTiming(request, response, PLAYER_APP, onPageNote)) return;
    if (path === "/smoke/") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end('<!doctype html><meta charset="utf-8"><title>Smoke probe</title>');
      return;
    }
    const smokeModule = /^\/(smoke|src)\/((?:[a-z0-9-]+\/)*[a-z0-9-]+(?:\.[a-z0-9-]+)*\.js)$/u.exec(
      path,
    );
    if (smokeModule !== null) {
      const tree = smokeModule[1] === "smoke" ? "player" : "src";
      answerModule(response, new URL(`../../dist/${tree}/${smokeModule[2]}`, import.meta.url));
      return;
    }
    if (path.startsWith("/node_modules/")) {
      const file = packageFile(path);
      if (file === null) {
        response.writeHead(404);
        response.end();
      } else answerModule(response, file);
      return;
    }
    if (handleExtra !== undefined && extraPackages.names.has(requestedPackage(request.url))) {
      handleExtra(request, response);
      return;
    }
    handleRequest(request, response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No server address.");
  const origin = `http://127.0.0.1:${address.port}`;
  return { server, address, origin };
}
