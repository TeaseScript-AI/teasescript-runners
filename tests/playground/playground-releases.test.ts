import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { publishRelease } from "../../playground/package-releases.js";
import { isReleaseName, publishedScript } from "../../playground/package-catalog.js";
import { parentListener } from "../../playground/parent-host.js";
import { createPlaygroundServer } from "../../playground/server.js";

// The releases of a package (#6334): each serves what it stored when it was published, whatever the package's folder
// becomes, and the package's own addresses keep serving its folder.

const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * A package root with the package `tease`, whose `main.tease` says `word` and whose clips hold `clip`: one of them named
 * with a line separator, which a package path may hold.
 */
async function packageRoot(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "teasescript-releases-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "tease");
  await mkdir(join(folder, "sounds"), { recursive: true });
  const write = async (word: string, clip: string) => {
    await writeFile(join(folder, "main.tease"), `say "${word}"\nexit\n`);
    await writeFile(join(folder, "sounds/clip.wav"), clip);
    await writeFile(join(folder, "sounds/clip b.wav"), clip);
  };
  return { root, folder, write };
}

/** A server over `root`, and over it the parent page's listener; each answers `fetch` by path. */
async function serving(context: TestContext, root: string) {
  const playground = createPlaygroundServer({ packagesRoot: root }).unref();
  const parent = createServer(
    parentListener((request, response) => playground.emit("request", request, response), {
      scheme: "http",
      frame: 0,
      parent: 0,
    }),
  ).unref();
  const origins = await Promise.all(
    [playground, parent].map(async (server: Server) => {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      context.after(() => {
        server.closeAllConnections();
        return new Promise<void>((resolve) => server.close(() => resolve()));
      });
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("Expected a port.");
      return `http://127.0.0.1:${address.port}`;
    }),
  );
  return {
    get: (path: string, headers: Record<string, string> = {}) =>
      fetch(`${origins[0]}${path}`, { headers }),
    parent: (path: string) => fetch(`${origins[1]}${path}`),
  };
}

const said = async (response: Response) => {
  const published = publishedScript(await response.json());
  assert.ok(published !== null && "catalog" in published, "a published script");
  return published.catalog.sources.map((file) => file.source).join("");
};

test("a release serves what it stored when it was published, whatever its folder becomes, the latest names the last one published, and the package's own addresses serve its folder", async (context) => {
  const { root, write } = await packageRoot(context);
  const { get } = await serving(context, root);
  await write("A", "clip of A");
  const a = await publishRelease(root, "tease");
  await write("B", "clip of B, longer");
  const b = await publishRelease(root, "tease");
  await write("C", "clip of C");

  const latest = await get("/dev-package/tease/latest.json");
  assert.deepEqual(await latest.json(), { release: b });
  assert.equal(latest.headers.get("cache-control"), "no-store");

  const published = await get(`/dev-package/tease/releases/${a}/published.json`);
  assert.equal(published.headers.get("cache-control"), IMMUTABLE);
  assert.match(await said(published), /say "A"/u);
  assert.match(
    await said(await get(`/dev-package/tease/releases/${b}/published.json`)),
    /say "B"/u,
  );
  const frozen: unknown = await (await get(`/dev-package/tease/releases/${a}/catalog.json`)).json();
  assert.deepEqual(frozen, {
    images: [],
    media: ["sounds/clip.wav", "sounds/clip b.wav"],
    sources: [{ path: "main.tease", source: 'say "A"\nexit\n' }],
    unreadable: [],
  });
  const builds = await Promise.all(
    [a, b].map(async (name) => {
      const build = await get(`/dev-package/tease/releases/${name}/generated-build.json`);
      assert.equal(build.status, 200, name);
      assert.equal(build.headers.get("cache-control"), IMMUTABLE, name);
      return build.text();
    }),
  );
  assert.notEqual(builds[0], builds[1]);
  const debug = await get(`/dev-package/tease/releases/${a}/generated-debug-build.json`);
  assert.equal(debug.status, 200);
  assert.match(await debug.text(), /"sidecar":"/u);
  const hallway = await get(`/dev-package/tease/releases/${a}/hallway.json`);
  assert.deepEqual(await hallway.json(), { identity: { title: null, author: null }, errors: [] });

  const clip = await get(`/dev-package/tease/releases/${a}/files/sounds/clip.wav`);
  assert.equal(await clip.text(), "clip of A");
  assert.equal(clip.headers.get("cache-control"), IMMUTABLE);
  const clipB = `/dev-package/tease/releases/${b}/files/sounds/clip.wav`;
  const range = await get(clipB, { Range: "bytes=5-6" });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "of");
  const tag = range.headers.get("etag");
  assert.ok(tag);
  assert.match(tag, /^"[^"]+"$/u);
  const matching = await get(clipB, { Range: "bytes=5-6", "If-Range": tag });
  assert.equal(matching.status, 206);
  assert.equal(await matching.text(), "of");
  const tagA = clip.headers.get("etag");
  assert.ok(tagA);
  for (const other of [tagA, `W/${tag}`]) {
    const whole = await get(clipB, { Range: "bytes=5-6", "If-Range": other });
    assert.equal(whole.status, 200);
    assert.equal(await whole.text(), "clip of B, longer");
  }
  const separated = await get(`/dev-package/tease/releases/${a}/files/sounds/clip%E2%80%A8b.wav`);
  assert.equal(await separated.text(), "clip of A");

  assert.match(await said(await get("/dev-package/tease/published.json")), /say "C"/u);
  const catalog: unknown = await (await get("/dev-package/tease/catalog.json")).json();
  assert.deepEqual(catalog, {
    images: [],
    media: ["sounds/clip.wav", "sounds/clip b.wav"],
    sources: [{ path: "main.tease", source: 'say "C"\nexit\n' }],
    unreadable: [],
  });
  const own = await get("/dev-package/tease/files/sounds/clip.wav");
  assert.equal(await own.text(), "clip of C");
  assert.equal(own.headers.get("cache-control"), "no-store");
});

test("a removed release, its pointer, a name the host did not make and a package never published answer 404", async (context) => {
  const { root, write } = await packageRoot(context);
  const { get } = await serving(context, root);
  assert.equal((await get("/dev-package/tease/latest.json")).status, 404);
  await write("A", "clip of A");
  const a = await publishRelease(root, "tease");
  await rm(join(root, `.releases/tease/${a}`), { recursive: true });
  for (const path of [
    "/dev-package/tease/latest.json",
    `/dev-package/tease/releases/${a}/published.json`,
    `/dev-package/tease/releases/${a}/files/sounds/clip.wav`,
    "/dev-package/tease/releases/.a/published.json",
    "/dev-package/tease/releases/a%2Fb/published.json",
    "/dev-package/.releases/tease/latest",
  ])
    assert.equal((await get(path)).status, 404, path);
  const debug = await get(`/dev-package/tease/releases/${a}/generated-debug-build.json`);
  assert.equal(await debug.text(), "Not found.\n");
});

test("each publication gets a new name the host made and stores the build its package serves, and a package with no build or no folder name gets none", async (context) => {
  const { root, write } = await packageRoot(context);
  await write("A", "clip of A");
  const first = await publishRelease(root, "tease");
  const second = await publishRelease(root, "tease");
  assert.notEqual(first, second);
  assert.ok([first, second].every(isReleaseName));
  const written = JSON.stringify({ plan: "p", table: "t", module: "m" });
  await writeFile(join(root, "tease/generated-build.json"), written);
  const third = await publishRelease(root, "tease");
  await rm(join(root, "tease/generated-build.json"));
  await writeFile(join(root, "tease/main.tease"), 'say "broken\n');
  await assert.rejects(publishRelease(root, "tease"), /has no generated build/u);
  await assert.rejects(publishRelease(root, ".."), /no package's folder name/u);
  const { get } = await serving(context, root);
  assert.deepEqual(await (await get("/dev-package/tease/latest.json")).json(), { release: third });
  const build = await get(`/dev-package/tease/releases/${third}/generated-build.json`);
  assert.equal(await build.text(), written);
  const debug = await get(`/dev-package/tease/releases/${third}/generated-debug-build.json`);
  assert.equal(debug.status, 404);
  assert.equal(await debug.text(), "The prebuilt version of this Tease has no stepping support.\n");
  const published = await get(`/dev-package/tease/releases/${first}/published.json`, {
    "Accept-Encoding": "identity",
  });
  assert.match(await said(published), /say "A"/u);
});

test("the parent page reads a release's build, its debug form and hallway, and the latest's name, and nothing else of it", async (context) => {
  const { root, write } = await packageRoot(context);
  const { parent } = await serving(context, root);
  await write("A", "clip of A");
  const a = await publishRelease(root, "tease");
  for (const route of [
    "latest.json",
    `releases/${a}/generated-build.json`,
    `releases/${a}/generated-debug-build.json`,
    `releases/${a}/hallway.json`,
  ])
    assert.equal((await parent(`/dev-package/tease/${route}`)).status, 200, route);
  for (const route of [
    `releases/${a}/files/sounds/clip.wav`,
    `releases/${a}/published.json`,
    `releases/${a}/catalog.json`,
  ])
    assert.equal((await parent(`/dev-package/tease/${route}`)).status, 404, route);
});
