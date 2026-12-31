// Which requests for a package's Playroom are sent to the hallway (playground/parent-host.ts), and which port the hallway
// has (#8243).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, get, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { startPlaygroundServer } from "../../playground/server.js";
import { closeAfter } from "./http-fixture.js";

const DOCUMENT = { "sec-fetch-dest": "document" };
const ROOM = "/player/";
// (a folder's name may hold a question mark, and an address may leave it as it is)
const LINK = `${ROOM}?package=my%20tease?`;
const PAGES = { index: "the Playroom's own page", parent: "the hallway" };

test("every link to a package's Playroom opens its hallway in a tab, on the port after the playground's", async (context) => {
  const start = await playground(context, undefined);
  const port = await onFreePort(async (free) => {
    await start(free);
    return free;
  });

  for (const link of [
    LINK,
    `${ROOM.slice(0, -1)}?package=my+tease%3F`,
    `${ROOM}index.html?package=my%20tease?`,
  ]) {
    const sent = await answer(port, link, DOCUMENT);
    assert.equal(sent.status, 302, link);
    const hallway = new URL(sent.headers.location ?? "");
    assert.equal(hallway.origin, `http://tease.test:${port + 1}`);
    assert.equal(hallway.searchParams.get("package"), "my tease?");
    // The navigation ends there.
    const page = await answer(port + 1, `${hallway.pathname}${hallway.search}`, DOCUMENT);
    assert.deepEqual([page.status, page.body], [200, PAGES.parent]);
  }
  // The hallway's own frame, the addresses that ask for the page without it, one that names no package, and plain HTTP on
  // another machine, to which a browser names no destination: the hallway would not open there.
  const own: Array<[string, Record<string, string>]> = [
    [LINK, { "sec-fetch-dest": "iframe" }],
    ...["direct", "dev", "room=debug"].map((field): [string, typeof DOCUMENT] => [
      `${LINK}&${field}`,
      DOCUMENT,
    ]),
    [ROOM, DOCUMENT],
    [LINK, { accept: "text/html" }],
  ];
  for (const [link, headers] of own) {
    const page = await answer(port, link, headers);
    assert.deepEqual([page.status, page.body], [200, PAGES.index], link);
  }
  // What each side is told of the other, also under a name no URL can hold.
  const parentOrigin = async (headers: Record<string, string>) =>
    JSON.parse((await answer(port, `${ROOM}hosting.json`, headers)).body).parentOrigin;
  assert.equal(await parentOrigin({}), `http://tease.test:${port + 1}`);
  assert.equal(await parentOrigin({ host: "bad:port" }), `http://localhost:${port + 1}`);
  const launch = JSON.parse((await answer(port + 1, "/launch.json")).body);
  assert.equal(launch.frameOrigin, `http://tease.test:${port}`);
});

test("PARENT_PORT names the hallway's port, and a playground whose hallway cannot open does not start", async (context) => {
  await onFreePort(async (port) => {
    const taken = createServer();
    const parent = await listening(taken, 0);
    closeAfter(context, taken);
    const start = await playground(context, String(parent));
    await assert.rejects(start(port), (error: Error) => {
      // (the playground's own port, which another process took: a fresh one is tried)
      if (error.cause === undefined) throw error;
      assert.match(error.message, new RegExp(`port ${parent}; .*PARENT_PORT`, "u"));
      return true;
    });
    // It let its own port go, so that it starts there once the hallway's port is free.
    await new Promise((resolve) => taken.close(resolve));
    await start(port);
    const sent = await answer(port, LINK, DOCUMENT);
    assert.equal(new URL(sent.headers.location ?? "").origin, `http://tease.test:${parent}`);
  });
});

/** Starts a playground of packages at a port, over a build whose two pages say which they are, under `PARENT_PORT`. */
async function playground(context: TestContext, parentPort: string | undefined) {
  const projectRoot = await mkdtemp(join(tmpdir(), "teasescript-hallway-"));
  context.after(() => rm(projectRoot, { recursive: true, force: true }));
  const app = join(projectRoot, "dist/player-app");
  await mkdir(app, { recursive: true });
  for (const [name, text] of Object.entries(PAGES))
    await writeFile(join(app, `${name}.html`), text);
  const { PARENT_PORT: before } = process.env;
  const set = (value: string | undefined) => {
    if (value === undefined) delete process.env.PARENT_PORT;
    else process.env.PARENT_PORT = value;
  };
  set(parentPort);
  context.after(() => set(before));
  return async (port: number) => {
    const options = { host: "127.0.0.1", port, projectRoot, packagesRoot: projectRoot };
    closeAfter(context, await startPlaygroundServer(options));
  };
}

/** `use` with a port that was free, again with another where a process took it, or the one after it, meanwhile. */
async function onFreePort<T>(use: (port: number) => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    const probe = createServer();
    const port = await listening(probe, 0);
    await new Promise((resolve) => probe.close(resolve));
    try {
      return await use(port);
    } catch (error) {
      const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
      const inUse = cause instanceof Error && "code" in cause && cause.code === "EADDRINUSE";
      if (!inUse || tries === 5) throw error;
    }
  }
}

function listening(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject).listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address !== null) resolve(address.port);
      else reject(new Error("No port."));
    });
  });
}

/** The answer of the server at `port` to a request sent to the name `tease.test`, which `fetch` cannot name. */
function answer(port: number, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const host = `tease.test:${port}`;
      get({ host: "127.0.0.1", port, path, headers: { host, ...headers } }, (response) => {
        let body = "";
        response.setEncoding("utf8").on("data", (part: string) => (body += part));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
        );
      }).on("error", reject);
    },
  );
}
