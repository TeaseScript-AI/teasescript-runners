import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import files, { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import {
  MANIFEST_FORMAT,
  MANIFEST_VERSION,
  manifestOf,
  type PublishedBuild,
  type PublishedFile,
} from "../../player/publication/manifest.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { playNeeds } from "../../player/runtime/plan-metadata.js";
import {
  fetchDevelopmentPackage,
  loadGeneratedBuild,
  loadLatestRelease,
  loadManifest,
  loadPublishedFile,
  type PackageCatalog,
} from "../../playground/package-catalog.js";
import { type Publication, PublishedTeases } from "../../playground/published-script.js";
import { createPlaygroundServer } from "../../playground/server.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { loadSourceDebugSidecar } from "../../src/playback.js";
import { closeAfter, get, listening, writableCopy } from "./http-fixture.js";

// The playground server's published Teases (#2708, a temporary proof of concept): a package compiled once by the server,
// which gives a manifest and the files that names, and the page's check of what the server sent.

// house: two files, an image, and a sound; broken: does not compile; porch: two files the generator writes whole.
const packages = fileURLToPath(new URL("../../../tests/fixtures/packages/", import.meta.url));

/** A server over a copy of the fixture packages: its answers' JSON or text by route, checked as a page asks them. */
async function serving(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "teasescript-published-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writableCopy(packages, root);
  const server = await listening(createPlaygroundServer({ packagesRoot: root }));
  closeAfter(context, server);
  const text = async (route: string) => {
    const response = await get(server, `/dev-package/${route}`, {
      "accept-encoding": "gzip, deflate, br",
    });
    assert.equal(response.status, 200, route);
    assert.equal(response.encoding, "gzip", route);
    return gunzipSync(response.body).toString("utf8");
  };
  const json = async (route: string) => JSON.parse(await text(route));
  /** The text of `file` of package `id`, whose size and hash are the manifest's, under a name that holds the hash. */
  const file = async (id: string, { name, size, sha256 }: PublishedFile) => {
    const found = await text(`${id}/${name}`);
    assert.equal(createHash("sha256").update(found).digest("hex"), sha256);
    assert.equal(Buffer.byteLength(found), size);
    assert.ok(name.startsWith(`${id}-${sha256.slice(0, 12)}.`), name);
    return found;
  };
  const status = async (route: string) => (await get(server, `/dev-package/${route}`)).status;
  const compiled = async (id: string) => {
    const catalog: PackageCatalog = JSON.parse(
      (await get(server, `/dev-package/${id}/catalog.json`)).body.toString("utf8"),
    );
    const { images, sources, unreadable } = catalog;
    return compilePlayerProject({ files: sources, images, unreadableFiles: unreadable });
  };
  return { root, server, json, file, status, compiled };
}

test("the server publishes a package by a manifest and the files it names, made from one read of its files, and makes them again after they change", async (context) => {
  const { root, server, json, file, status, compiled } = await serving(context);
  const house = await json("house/manifest.json");
  const { build, ...rest } = house;
  assert.deepEqual(rest, {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    identity: { title: "The house", author: null },
    scripts: [{ path: "main.tease" }, { path: "helpers.tease" }],
    images: [{ path: "images/hall.svg" }],
    media: [{ path: "sounds/chime.wav" }],
  });
  const plan = (await compiled("house")).plan!;
  const program = generateJavaScript(plan);
  const { planSha256, planVersion, generator, runtimeAbi } = program.table;
  assert.deepEqual(build.code, {
    plan: `sha256:${planSha256}`,
    planVersion,
    generator,
    runtimeAbi,
  });
  assert.deepEqual(build.needs, playNeeds(plan));
  const files: PublishedBuild = build;
  assert.equal(await file("house", files.table), JSON.stringify(program.table));
  assert.equal(await file("house", files.module), program.module);
  assert.equal(
    loadSourceDebugSidecar(
      await file("house", files.source),
      build.code.plan,
      rest.scripts.map(({ path }: { path: string }) => path),
    ).kind,
    "valid",
  );
  assert.partialDeepStrictEqual(manifestOf(house), { kind: "playable" });
  // A client that does not accept gzip gets the same JSON uncompressed.
  const plain = await get(server, "/dev-package/house/manifest.json", {
    "accept-encoding": "gzip;q=0, identity",
  });
  assert.equal(plain.encoding, undefined);
  assert.deepEqual(JSON.parse(plain.body.toString("utf8")), house);

  // A package that does not compile is published with its errors, as compiling it in the Playroom reports them, and has
  // no file.
  const broken = await json("broken/manifest.json");
  const errors = (await compiled("broken")).diagnostics.filter(
    ({ severity }) => severity === "error",
  );
  assert.equal(errors[0]!.code, "TSV002");
  assert.deepEqual(broken, {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    identity: broken.identity,
    errors,
  });
  assert.partialDeepStrictEqual(manifestOf(broken), { kind: "errors" });

  // After a file changes, the next request gets the files as they are now, and the names of before are gone.
  const main = join(root, "house/main.tease");
  await writeFile(main, (await readFile(main, "utf8")).replace('"Leave"', '"Go"'));
  const after: PublishedBuild = (await json("house/manifest.json")).build;
  assert.match(await file("house", after.source), /\\"Go\\"/u);
  assert.notEqual(after.code.plan, files.code.plan);
  for (const { name } of [files.table, files.module, files.source])
    assert.equal(await status(`house/${name}`), 404, name);
  for (const route of ["absent/manifest.json", ".hidden/manifest.json", "house/table.json"])
    assert.equal(await status(route), 404, route);
});

test("each manifest's answer begins before the package is read and compiled", async (context) => {
  const { server, json } = await serving(context);
  const read = files.readFile;
  let begun = Promise.withResolvers<string>();
  const reading = context.mock.method(
    files,
    "readFile",
    async (...asked: Parameters<typeof read>) => {
      // (the wait ends without an answer only where the test fails)
      const unanswered = setTimeout(() => begun.resolve("no answer"), 5_000);
      await begun.promise;
      clearTimeout(unanswered);
      return read(...asked);
    },
  );
  syncBuiltinESMExports();
  context.after(() => {
    reading.mock.restore();
    syncBuiltinESMExports();
  });
  for (const [route, coding] of [
    ["house/manifest.json", "gzip"],
    ["house/debug-manifest.json", "identity"],
  ] as const) {
    begun = Promise.withResolvers();
    const headers = { "accept-encoding": coding };
    // Firefox's `fetch` waits for the body's first byte too.
    const { status, body } = await get(server, `/dev-package/${route}`, headers, () =>
      begun.resolve("an answer"),
    );
    assert.equal(await begun.promise, "an answer", route);
    assert.equal(status, 200);
    const manifest = coding === "gzip" ? gunzipSync(body) : body;
    assert.deepEqual(JSON.parse(manifest.toString()), await json(route));
  }
});

test("the server gives a package's debug form by its own manifest, of the same code and source file, whichever form is asked for first, and why one that does not compile has none", async (context) => {
  const { json, file } = await serving(context);
  // Of `porch` the debug form first, of `house` the release.
  for (const [id, names] of [
    ["porch", ["debug-manifest.json", "manifest.json"]],
    ["house", ["manifest.json", "debug-manifest.json"]],
  ] as const) {
    const builds: Record<string, PublishedBuild> = {};
    for (const name of names) builds[name] = (await json(`${id}/${name}`)).build;
    const release = builds["manifest.json"]!;
    const debug = builds["debug-manifest.json"]!;
    assert.deepEqual(
      [debug.code, debug.needs, debug.source],
      [release.code, release.needs, release.source],
    );
    assert.match(debug.table.name, /\.debug\.table\.json$/u);
    assert.match(debug.module.name, /\.debug\.mjs$/u);
    assert.notEqual(JSON.parse(await file(id, debug.table)).debug, undefined);
    assert.equal(JSON.parse(await file(id, release.table)).debug, undefined);
    assert.notEqual(await file(id, debug.module), await file(id, release.module));
    assert.match(await file(id, debug.source), /main\.tease/u);
  }
  assert.deepEqual(await json("broken/debug-manifest.json"), {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    reason: "No generated build: the package does not compile (TSV002).",
  });
});

/** The text of a publication's source file. */
const sourceOf = ({ files }: Publication) =>
  gunzipSync([...files].find(([name]) => name.endsWith(".source.json"))![1]).toString("utf8");

test("the server keeps a bounded number of publications, compiles one once for requests that come meanwhile, and keeps no failure", async () => {
  const catalog = (source: string): PackageCatalog => ({
    images: [],
    media: [],
    sources: [{ path: "main.tease", source }],
    unreadable: [],
  });
  const one = catalog('say "One"\nexit');
  const two = catalog('say "Two"\nexit');
  const kept = new PublishedTeases(1);
  const first = kept.of("one", one)("release");
  assert.equal(
    kept.of("one", catalog('say "One"\nexit'))("release"),
    first,
    "the same files, one compile",
  );
  const edited = kept.of("one", catalog('say "Edited"\nexit'))("release");
  assert.equal(
    kept.of("one", one)("release"),
    first,
    "the files again while an edit of them is made",
  );
  // Another package asked while the first is made, beyond the bound, does not end the first one's sharing.
  const other = kept.of("two", two)("release");
  assert.equal(
    kept.of("one", one)("release"),
    first,
    "shared while it is made, whatever else is asked",
  );
  assert.equal(kept.of("two", two)("release"), other);
  await Promise.all([first, other, edited]);
  assert.match(sourceOf(await edited), /say \\"Edited\\"/u, "changed files are compiled again");
  // Once made, a package beyond the bound replaces the ones made before it.
  const three = catalog('say "Three"\nexit');
  const third = kept.of("three", three)("release");
  await third;
  assert.equal(kept.of("three", three)("release"), third, "kept once made");
  assert.notEqual(kept.of("one", one)("release"), first, "no longer kept");
  // A catalog that cannot be compiled (no sources at all, as no scan makes it) fails, and the next request tries again.
  const malformed = (): PackageCatalog =>
    JSON.parse('{"images": [], "media": [], "sources": null, "unreadable": []}');
  const failing = kept.of("bad", malformed())("release");
  await assert.rejects(failing);
  assert.notEqual(kept.of("bad", malformed())("release"), failing);
});

const FILE = { name: "a-0123456789ab.table.json", size: 3, sha256: "0".repeat(64) };
const BUILD: PublishedBuild = {
  code: { plan: `sha256:${"1".repeat(64)}`, planVersion: 1, generator: 2, runtimeAbi: 3 },
  needs: { stageImages: [], locks: false, encrypts: false, camera: false },
  table: FILE,
  module: FILE,
  source: FILE,
};

test("the page admits a manifest only with the expected shape and shown text of bounded size, passes over a field it does not know, and tells another version from a malformed one", () => {
  const head = { format: MANIFEST_FORMAT, version: MANIFEST_VERSION };
  const identity = { title: "A title", author: null };
  const playable = {
    identity,
    build: BUILD,
    scripts: [{ path: "main.tease" }],
    images: [],
    media: [],
  };
  // A field of a later writer, in the manifest or in an entry of it.
  assert.deepEqual(
    manifestOf({
      ...head,
      ...playable,
      release: "2.0.0",
      build: { ...BUILD, table: { ...FILE, later: 1 } },
      scripts: [{ path: "main.tease", id: "h2v7d" }],
    }),
    { kind: "playable", ...playable },
  );
  const error = {
    path: "main.tease",
    line: 1,
    column: 2,
    severity: "error",
    code: "TSV002",
    message: "M",
  } as const;
  const broken = { ...head, identity, errors: [error] };
  assert.deepEqual(manifestOf(broken), { kind: "errors", identity, errors: [error] });
  const refused = { ...head, identity, reason: "Why" };
  assert.deepEqual(manifestOf(refused), { kind: "unavailable", identity, reason: "Why" });
  // An older release's `published.json`, or a manifest of another version (#6334).
  for (const [format, version] of [
    ["teasescript-published-script-poc", 2],
    [MANIFEST_FORMAT, MANIFEST_VERSION + 1],
  ] as const)
    assert.deepEqual(manifestOf({ format, version }), {
      incompatible: `This release was published in format ${version}; this Playroom reads format ${MANIFEST_VERSION}.`,
    });
  const long = "x".repeat(10_001);
  const withBuild = (changes: Record<string, unknown>) => ({
    ...head,
    ...playable,
    build: { ...BUILD, ...changes },
  });
  const withError = (changes: Record<string, unknown>) => ({
    ...broken,
    errors: [{ ...error, ...changes }],
  });
  for (const [name, value] of [
    ["no object", "{}"],
    ["another format", { ...head, ...playable, format: "teasescript-plan" }],
    ["no version", { ...head, ...playable, version: undefined }],
    ["version 0", { ...head, ...playable, version: 0 }],
    ["no build", { ...head, identity }],
    ["a title that is no text", { ...head, ...playable, identity: { title: 1, author: null } }],
    ["an author too long", { ...head, ...playable, identity: { title: null, author: long } }],
    ["a list of paths that are no files", { ...head, ...playable, images: ["a.jpg"] }],
    ["no plan's hash", withBuild({ code: { ...BUILD.code, plan: "1".repeat(64) } })],
    ["no plan's revision", withBuild({ code: { ...BUILD.code, planVersion: undefined } })],
    ["a plan's revision of null", withBuild({ code: { ...BUILD.code, planVersion: null } })],
    ["no needs", withBuild({ needs: null })],
    ["a file without a hash", withBuild({ table: { ...FILE, sha256: "0" } })],
    ["a file without a size", withBuild({ module: { ...FILE, size: 0 } })],
    ["a file in another folder", withBuild({ source: { ...FILE, name: "../a.source.json" } })],
    ["errors that are no list", { ...broken, errors: {} }],
    ["no error", { ...broken, errors: [] }],
    ["an error message too long", withError({ message: long })],
    ["another severity", withError({ severity: "warning" })],
    ["line 0", withError({ line: 0 })],
  ] as const)
    assert.equal(manifestOf(value), null, name);
});

test("everything of a package is requested at its own addresses on the realm's origin, no redirect is followed, and a file that is not the one its manifest names is refused, with the browser's hash and without it", async (context) => {
  const texts: Record<string, string> = {
    table: "{}",
    module: "export {}; // \ufffd",
    source: '{"files":[]}',
  };
  const named = (kind: string): PublishedFile => ({
    name: `wait-0123456789ab.${kind}.json`,
    size: Buffer.byteLength(texts[kind]!),
    sha256: createHash("sha256").update(texts[kind]!).digest("hex"),
  });
  const build = {
    ...BUILD,
    table: named("table"),
    module: named("module"),
    source: named("source"),
  };
  const requests: (readonly [string, string | null, string | null])[] = [];
  let change = (_kind: string, bytes: Buffer) => bytes;
  const stand = {
    // The engine Worker's realm: its own location.
    location: {
      href: "http://host.test/player/assets/engine.worker.js",
      origin: "http://host.test",
    },
    fetch: async (
      input: string | URL,
      init?: { readonly redirect?: string; readonly cache?: string },
    ) => {
      const url = String(input);
      requests.push([url, init?.redirect ?? null, init?.cache ?? null]);
      if (url.endsWith("debug-manifest.json"))
        return Response.json({ format: MANIFEST_FORMAT, version: MANIFEST_VERSION, build });
      const kind = /\.(\w+)\.json$/u.exec(url)![1]!;
      return new Response(new Uint8Array(change(kind, Buffer.from(texts[kind]!))));
    },
  };
  const realm = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  for (const [name, value] of Object.entries(stand)) realm(name, value);
  // An id whose address leads elsewhere names no package: nothing is requested. Every request this module makes.
  const asks = (id: string) => [
    loadLatestRelease(id),
    fetchDevelopmentPackage(id),
    loadManifest(id),
    loadManifest(id, "continue"),
    loadManifest(id, "import"),
    loadGeneratedBuild(id, "debug"),
    ...[build.table, build.module, build.source].map((file) => loadPublishedFile(id, file)),
  ];
  const RELEASED = "releases/20261201-120000-0123abcd";
  for (const id of [".", "..", `../${RELEASED}`]) await Promise.allSettled(asks(id));
  assert.equal(requests.length, 0);
  for (const id of ["wait", `wait/${RELEASED}`]) await Promise.allSettled(asks(id));
  assert.equal(new Set(requests.map(([url]) => url)).size, 14);
  for (const [url, redirect] of requests.splice(0)) {
    assert.ok(url.startsWith("http://host.test/dev-package/wait/"), url);
    assert.equal(redirect, "error", url);
  }
  const release = await loadGeneratedBuild("wait", "release", build);
  assert.ok("named" in release);
  assert.deepEqual([release.table, release.module], [texts.table, texts.module]);
  assert.equal(release.sidecar, undefined, "normal play gets no sidecar");
  const debug = await loadGeneratedBuild("wait", "debug");
  assert.ok("named" in debug);
  assert.equal(debug.sidecar, texts.source);
  const at = (name: string) => `http://host.test/dev-package/wait/${name}`;
  assert.deepEqual(requests, [
    [at(build.table.name), "error", null],
    [at(build.module.name), "error", null],
    [at("debug-manifest.json"), "error", "no-store"],
    [at(build.table.name), "error", null],
    [at(build.module.name), "error", null],
    [at(build.source.name), "error", null],
  ]);
  const longer = (bytes: Buffer) => Buffer.concat([bytes, Buffer.from(" ")]);
  const other = (bytes: Buffer) => Buffer.from(bytes.toString("utf8").replace(/[{}]/u, "("));
  // As long, and read as the same text where what is no UTF-8 is replaced.
  const malformed = (bytes: Buffer) =>
    Buffer.concat([bytes.subarray(0, -3), Buffer.from([0xf0, 0x9f, 0x98])]);
  const refuses = async (kind: string, wrong: (bytes: Buffer) => Buffer) => {
    change = (asked, bytes) => (asked === kind ? wrong(bytes) : bytes);
    await assert.rejects(loadGeneratedBuild("wait", "debug"), {
      message: `'wait-0123456789ab.${kind}.json' is not the file its manifest names.`,
    });
    change = (_kind, bytes) => bytes;
  };
  for (const kind of ["table", "module", "source"])
    for (const wrong of [longer, other]) await refuses(kind, wrong);
  await refuses("module", malformed);
  // A page over plain HTTP, which works the hash out itself.
  realm("crypto", {});
  await refuses("table", other);
  await refuses("module", malformed);
  assert.ok("named" in (await loadGeneratedBuild("wait", "debug")));
  await assert.rejects(loadPublishedFile("wait", { ...build.table, size: build.table.size + 1 }), {
    message: `'${build.table.name}' is not the file its manifest names.`,
  });
});
