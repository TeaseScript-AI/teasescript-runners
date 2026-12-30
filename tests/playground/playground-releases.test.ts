import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { gzipSync } from "node:zlib";

import { publishRelease } from "../../playground/package-releases.js";
import type { PublishedFile } from "../../player/publication/manifest.js";
import { isReleaseName } from "../../playground/package-catalog.js";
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

type Get = (path: string) => Promise<Response>;
/** The manifest at `folder`, a package's or a release's address. */
const manifestAt = async (get: Get, folder: string) =>
  (await get(`/dev-package/${folder}/manifest.json`)).json();
/** The script's text at `folder`, from the source file its manifest names. */
const said = async (get: Get, folder: string) => {
  const { source } = (await manifestAt(get, folder)).build;
  const { files } = await (await get(`/dev-package/${folder}/${source.name}`)).json();
  return files.map((file: { readonly source: string }) => file.source).join("");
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

  assert.match(await said(get, `tease/releases/${a}`), /say "A"/u);
  assert.match(await said(get, `tease/releases/${b}`), /say "B"/u);
  // Its two manifests and every file they name, each cached for good.
  const names = new Set<string>();
  for (const manifest of ["manifest.json", "debug-manifest.json"]) {
    const stored = await get(`/dev-package/tease/releases/${a}/${manifest}`);
    assert.equal(stored.headers.get("cache-control"), IMMUTABLE);
    const { build, media } = await stored.json();
    if (manifest === "manifest.json")
      assert.deepEqual(media, [{ path: "sounds/clip.wav" }, { path: "sounds/clip b.wav" }]);
    for (const kind of ["table", "module", "source"]) {
      const { name, size }: PublishedFile = build[kind];
      const file = await get(`/dev-package/tease/releases/${a}/${name}`);
      assert.equal(file.headers.get("cache-control"), IMMUTABLE, name);
      assert.equal((await file.arrayBuffer()).byteLength, size, name);
      assert.equal((await get(`/dev-package/tease/releases/${b}/${name}`)).status, 404, name);
      names.add(name);
    }
  }
  assert.equal(names.size, 5, "one source file for both forms");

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

  assert.match(await said(get, "tease"), /say "C"/u);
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
    `/dev-package/tease/releases/${a}/manifest.json`,
    `/dev-package/tease/releases/${a}/debug-manifest.json`,
    `/dev-package/tease/releases/${a}/files/sounds/clip.wav`,
    "/dev-package/tease/releases/.a/manifest.json",
    "/dev-package/tease/releases/a%2Fb/manifest.json",
    "/dev-package/.releases/tease/latest",
  ])
    assert.equal((await get(path)).status, 404, path);
});

test("a release from before the manifest answers with what it stored, whose version its reader refuses; one the server cannot read is a 500 with its cause on stderr, without the request's query", async (context) => {
  const { root } = await packageRoot(context);
  const { get } = await serving(context, root);
  const a = "20261201-120000-0123abcd";
  const folder = join(root, `.releases/tease/${a}`);
  await mkdir(folder, { recursive: true });
  const older = { format: "teasescript-published-script-poc", version: 2 };
  await writeFile(join(folder, "published.json.gz"), gzipSync(JSON.stringify(older)));
  assert.deepEqual(await manifestAt(get, `tease/releases/${a}`), older);
  // An unprivileged process cannot read a file of mode 000; root can, so the case does not arise for it.
  if (process.getuid?.() === 0) return;
  await chmod(join(folder, "published.json.gz"), 0o000);
  const records: string[] = [];
  const stderr = context.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => {
    records.push(String(chunk));
    return true;
  });
  const path = `/dev-package/tease/releases/${a}/manifest.json`;
  const failed = await get(`${path}?access_token=dummy-secret`);
  stderr.mock.restore();
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), {
    error: { code: "internalError", message: "Server error." },
  });
  const record = records.join("");
  assert.ok(record.includes(`GET ${path} failed:`), record);
  assert.ok(record.includes("EACCES"), record);
  assert.ok(!record.includes("dummy-secret"), record);
});

test("each publication gets a new name the host made, and a package with no build or no folder name gets none", async (context) => {
  const { root, write } = await packageRoot(context);
  await write("A", "clip of A");
  const first = await publishRelease(root, "tease");
  const second = await publishRelease(root, "tease");
  assert.notEqual(first, second);
  assert.ok([first, second].every(isReleaseName));
  await writeFile(join(root, "tease/main.tease"), 'say "broken\n');
  await assert.rejects(publishRelease(root, "tease"), /has no generated build/u);
  await assert.rejects(publishRelease(root, ".."), /no package's folder name/u);
  const { get } = await serving(context, root);
  assert.deepEqual(await (await get("/dev-package/tease/latest.json")).json(), { release: second });
});

test("the parent page reads a release's manifests, the tables they name and the latest's name, and nothing else of it", async (context) => {
  const { root, write } = await packageRoot(context);
  const { get, parent } = await serving(context, root);
  await write("A", "clip of A");
  const a = await publishRelease(root, "tease");
  const { table, module, source } = (await manifestAt(get, `tease/releases/${a}`)).build;
  const debug = await (await get(`/dev-package/tease/releases/${a}/debug-manifest.json`)).json();
  for (const route of [
    "latest.json",
    `releases/${a}/manifest.json`,
    `releases/${a}/debug-manifest.json`,
    `releases/${a}/${table.name}`,
    `releases/${a}/${debug.build.table.name}`,
  ])
    assert.equal((await parent(`/dev-package/tease/${route}`)).status, 200, route);
  for (const route of [
    `releases/${a}/files/sounds/clip.wav`,
    `releases/${a}/${module.name}`,
    `releases/${a}/${source.name}`,
    `releases/${a}/${debug.build.module.name}`,
    `releases/${a}/latest.json`,
  ])
    assert.equal((await parent(`/dev-package/tease/${route}`)).status, 404, route);
});

test("a package whose folder has the longest name a file system takes is served and published with every file of both forms", async (context) => {
  const { root } = await packageRoot(context);
  const { get } = await serving(context, root);
  const id = "物".repeat(85);
  await mkdir(join(root, id));
  await writeFile(join(root, id, "main.tease"), 'say "A"\nexit\n');
  const release = await publishRelease(root, id);
  const address = encodeURIComponent(id);
  for (const folder of [address, `${address}/releases/${release}`])
    for (const manifest of ["manifest.json", "debug-manifest.json"]) {
      const { build } = await (await get(`/dev-package/${folder}/${manifest}`)).json();
      for (const kind of ["table", "module", "source"]) {
        const file = await get(`/dev-package/${folder}/${encodeURIComponent(build[kind].name)}`);
        assert.equal((await file.arrayBuffer()).byteLength, build[kind].size, build[kind].name);
      }
    }
});
