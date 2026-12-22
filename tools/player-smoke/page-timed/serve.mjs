// What a server adds to the Playroom it serves so that the page times its own turns: the page script
// (`page-script.mjs`) at the head of `/player/`, and `POST /page-timing`, which hands each note to the caller. Nothing
// under `player/` takes part: a player's Playroom never loads the script.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PAGE_SCRIPT } from "./page-script.mjs";

// The page-timed fixture packages (`tests/fixtures/packages`), and the package the pass plays.
export const FIXTURES = resolve(import.meta.dirname, "../../../tests/fixtures/packages");
export const PACKAGE = "page-timed";

/**
 * The package a pass plays: the fixture's own, or the one in `dir` (`--package`), with the Playroom address that opens
 * it; throws for a `dir` without one.
 */
export function playedPackage(dir) {
  if (dir === undefined) return played(FIXTURES, PACKAGE);
  const path = resolve(dir);
  if (!existsSync(join(path, "main.tease"))) throw new Error(`--package: no main.tease in ${path}`);
  return played(dirname(path), basename(path));
}

function played(root, name) {
  return { root, name, address: `/player/?${new URLSearchParams({ package: name })}` };
}

/**
 * Answers `request` where it is the page script's: `/player/` (TREE's `index.html` from `playerApp`, the script first in
 * its head: `script`, the page script's text, `PAGE_SCRIPT` unless given) or `POST /page-timing` (its body, parsed, to
 * `onNote` with `received`, the server's `Date.now()`; a body that is no JSON object is dropped). Returns whether it
 * answered.
 */
export function servePageTiming(request, response, playerApp, onNote, script = PAGE_SCRIPT) {
  const path = (request.url ?? "").split("?", 1)[0];
  if (path === "/page-timing" && request.method === "POST") {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      let note = null;
      try {
        note = JSON.parse(body);
      } catch {
        // Dropped below.
      }
      if (note !== null && typeof note === "object" && !Array.isArray(note))
        onNote({ ...note, received: Date.now() });
      response.writeHead(204);
      response.end();
    });
    return true;
  }
  if ((path === "/player/" || path === "/player") && request.method === "GET") {
    void readFile(join(playerApp, "index.html"), "utf8").then(
      (page) => {
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(page.replace("<head>", `<head>\n<script>${script}</script>`));
      },
      () => {
        response.writeHead(404);
        response.end();
      },
    );
    return true;
  }
  return false;
}

/**
 * The playground server's module of TREE, which must be a built checkout with its `node_modules`; throws where a module
 * is missing, naming it and the command that lays such a tree.
 */
export async function treeServer(tree) {
  try {
    return await import(pathToFileURL(join(resolve(tree), "dist/playground/server.js")).href);
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw new Error(
      `${tree} cannot be played: ${error.message}. A tree is a built checkout with its node_modules, as \`sx-job lay COMMIT DIR\` makes one.`,
      { cause: error },
    );
  }
}

/**
 * TREE's playground server over `packagesRoot` (the fixtures by default), with the page script and `onNote` as
 * `servePageTiming` says (`script` as there), listening on a free port of 127.0.0.1. TREE is as `treeServer` says; its
 * own server and build are served, whatever checkout this module is in.
 */
export async function startPageTimedServer(
  tree,
  onNote,
  packagesRoot = FIXTURES,
  script = PAGE_SCRIPT,
) {
  const root = resolve(tree);
  const { createPlaygroundServer } = await treeServer(root);
  const server = createPlaygroundServer({ projectRoot: root, packagesRoot });
  const [playground] = server.listeners("request");
  server.removeAllListeners("request");
  const playerApp = join(root, "dist/player-app");
  server.on("request", (request, response) => {
    if (!servePageTiming(request, response, playerApp, onNote, script))
      playground(request, response);
  });
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  return server;
}
