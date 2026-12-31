import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { closeAfter, get, listening, writableCopy } from "./http-fixture.js";
import {
  loadGeneratedBuild,
  PUBLISHED_SCRIPT_FORMAT,
  PUBLISHED_SCRIPT_VERSION,
  publishedScript,
  type PackageCatalog,
} from "../../playground/package-catalog.js";
import { PublishedScripts } from "../../playground/published-script.js";
import { createPlaygroundServer } from "../../playground/server.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { loadSourceDebugSidecar } from "../../src/playback.js";
import { validatedPlanSha256 } from "../../src/plan/plan-hash.js";
import { playNeeds } from "../../player/runtime/plan-metadata.js";

// The playground server's published scripts (#2708, a temporary proof of concept): a package compiled once by the
// server, which the hosted Playroom loads instead of compiling, and the page's check of what the server sent.

// house: two files, an image, and a sound; broken: does not compile; porch: two files the generator writes whole.
const packages = fileURLToPath(new URL("../../../tests/fixtures/packages/", import.meta.url));

test("the server publishes a package compiled from one read of its files, and compiles it again after they change", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-published-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writableCopy(packages, root);
  const server = await listening(createPlaygroundServer({ packagesRoot: root }));
  closeAfter(context, server);
  const published = async (id: string) => {
    const response = await get(server, `/dev-package/${id}/published.json`, {
      "accept-encoding": "gzip, deflate, br",
    });
    assert.equal(response.status, 200);
    assert.equal(response.encoding, "gzip");
    return JSON.parse(gunzipSync(response.body).toString("utf8"));
  };
  const compiled = (catalog: PackageCatalog) =>
    compilePlayerProject({
      files: catalog.sources,
      images: catalog.images,
      unreadableFiles: catalog.unreadable,
    });

  const house = await published("house");
  const catalog: PackageCatalog = JSON.parse(
    (await get(server, "/dev-package/house/catalog.json")).body.toString("utf8"),
  );
  assert.equal(house.format, PUBLISHED_SCRIPT_FORMAT);
  assert.equal(house.version, PUBLISHED_SCRIPT_VERSION);
  assert.deepEqual(house.catalog, catalog);
  assert.deepEqual(house.identity, { title: "The house", author: null });
  assert.deepEqual(house.result, {
    kind: "prepared",
    planSha256: validatedPlanSha256(compiled(catalog).plan!),
  });
  assert.notEqual(publishedScript(house), null, "the page's check admits it");
  // A client that does not accept gzip gets the same JSON uncompressed.
  const plain = await get(server, "/dev-package/house/published.json", {
    "accept-encoding": "gzip;q=0, identity",
  });
  assert.equal(plain.encoding, undefined);
  assert.deepEqual(JSON.parse(plain.body.toString("utf8")), house);

  // A package that does not compile is published with its diagnostics, as compiling it in the Playroom reports them.
  const broken = await published("broken");
  assert.deepEqual(broken.result, {
    kind: "notCompiled",
    diagnostics: compiled(broken.catalog).diagnostics,
  });
  assert.equal(broken.result.diagnostics[0].code, "TSV002");

  // After a file changes, the next request gets the hash of the plan of the files as they are now.
  const changed = (await readFile(join(root, "house/main.tease"), "utf8")).replace(
    '"Leave"',
    '"Go"',
  );
  await writeFile(join(root, "house/main.tease"), changed);
  const after = await published("house");
  assert.equal(after.catalog.sources[1].source, changed);
  assert.equal(after.result.planSha256, validatedPlanSha256(compiled(after.catalog).plan!));
  assert.notEqual(after.result.planSha256, house.result.planSha256);

  assert.equal((await get(server, "/dev-package/absent/published.json")).status, 404);
  assert.equal((await get(server, "/dev-package/.hidden/published.json")).status, 404);
});

test("the server gives a package's generated build made from its own files, a written one as written, a 404 naming the first error of one that does not compile, and a 500 with its cause on stderr for one it cannot read", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-generated-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writableCopy(packages, root);
  const server = await listening(createPlaygroundServer({ packagesRoot: root }));
  closeAfter(context, server);
  const build = async (id: string) => {
    const response = await get(server, `/dev-package/${id}/generated-build.json`, {
      "accept-encoding": "gzip",
    });
    assert.equal(response.status, 200);
    return JSON.parse(
      (response.encoding === "gzip" ? gunzipSync(response.body) : response.body).toString("utf8"),
    );
  };
  // The generator's own output for the package's compilation, again after a file of it changed.
  const generated = async () => {
    const catalog: PackageCatalog = JSON.parse(
      (await get(server, "/dev-package/porch/catalog.json")).body.toString("utf8"),
    );
    const { plan } = compilePlayerProject({
      files: catalog.sources,
      images: catalog.images,
      unreadableFiles: catalog.unreadable,
    });
    const program = generateJavaScript(plan!);
    return {
      needs: playNeeds(plan!),
      table: JSON.stringify(program.table),
      module: program.module,
    };
  };
  const first = await build("porch");
  assert.deepEqual(first, await generated());
  const main = join(root, "porch", "main.tease");
  await writeFile(main, (await readFile(main, "utf8")).replace("Goodbye.", "Farewell."));
  const second = await build("porch");
  assert.notEqual(second.module, first.module);
  assert.deepEqual(second, await generated());
  // A bundle written into the package is served as written.
  const written = { needs: first.needs, table: "t", module: "m" };
  await writeFile(join(root, "porch", "generated-build.json"), JSON.stringify(written));
  assert.deepEqual(await build("porch"), written);
  // broken does not compile: the answer names the first error's code.
  const compiled = async (id: string) => {
    const catalog: PackageCatalog = JSON.parse(
      (await get(server, `/dev-package/${id}/catalog.json`)).body.toString("utf8"),
    );
    return compilePlayerProject({
      files: catalog.sources,
      images: catalog.images,
      unreadableFiles: catalog.unreadable,
    });
  };
  const error = (await compiled("broken")).diagnostics.find((d) => d.severity === "error")!;
  const broken = await get(server, "/dev-package/broken/generated-build.json");
  assert.equal(broken.status, 404);
  assert.ok(broken.body.toString("utf8").includes(`(${error.code})`));
  // The written bundle made unreadable is the server's own failure: the cause goes to stderr, without the request's
  // query. An unprivileged process cannot read a file of mode 000; root can, so the case does not arise for it.
  if (process.getuid?.() === 0) return;
  await chmod(join(root, "porch", "generated-build.json"), 0o000);
  const records: string[] = [];
  const stderr = context.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => {
    records.push(String(chunk));
    return true;
  });
  const failed = await get(
    server,
    "/dev-package/porch/generated-build.json?access_token=dummy-secret",
  );
  stderr.mock.restore();
  assert.equal(failed.status, 500);
  assert.deepEqual(JSON.parse(failed.body.toString("utf8")), {
    error: { code: "internalError", message: "Server error." },
  });
  const record = records.join("");
  assert.ok(record.includes("GET /dev-package/porch/generated-build.json failed:"), record);
  assert.ok(record.includes("EACCES"), record);
  assert.ok(!record.includes("dummy-secret"), record);
});

test("the server gives a package's debug form at its own route, from its own files, with their source debug sidecar, apart from its release build in either order, none for a written bundle, and a 404 for one that does not compile", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-debug-form-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "porch"));
  await writeFile(join(root, "porch", "main.tease"), 'say "a", instant\nexit');
  const bundle = (response: Awaited<ReturnType<typeof get>>) => {
    assert.equal(response.status, 200);
    return JSON.parse(
      (response.encoding === "gzip" ? gunzipSync(response.body) : response.body).toString("utf8"),
    );
  };
  const route = (form: "release" | "debug") =>
    `/dev-package/porch/${form === "debug" ? "generated-debug-build.json" : "generated-build.json"}`;
  // Each order on a fresh server, both requests made at once: each form's cache keeps its own entry.
  for (const order of [
    ["debug", "release"],
    ["release", "debug"],
  ] as const) {
    const server = await listening(createPlaygroundServer({ packagesRoot: root }));
    closeAfter(context, server);
    const [first, second] = await Promise.all(
      order.map((form) => get(server, route(form), { "accept-encoding": "gzip" })),
    );
    const made = Object.fromEntries([
      [order[0], bundle(first!)],
      [order[1], bundle(second!)],
    ]);
    const [debug, release] = [JSON.parse(made.debug.table), JSON.parse(made.release.table)];
    assert.notEqual(debug.debug, undefined, order.join(", "));
    assert.equal(release.debug, undefined, order.join(", "));
    assert.deepEqual(made.debug.needs, made.release.needs);
    assert.equal(debug.planSha256, release.planSha256);
    assert.equal(
      loadSourceDebugSidecar(made.debug.sidecar, `sha256:${debug.planSha256}`, ["main.tease"]).kind,
      "valid",
    );
    assert.equal("sidecar" in made.release, false, "normal play gets no sidecar");
    for (const form of order) assert.deepEqual(bundle(await get(server, route(form))), made[form]);
  }
  const server = await listening(createPlaygroundServer({ packagesRoot: root }));
  closeAfter(context, server);
  await writeFile(
    join(root, "porch", "generated-build.json"),
    JSON.stringify({ needs: {}, table: "t", module: "m" }),
  );
  const written = await get(server, route("debug"));
  assert.equal(written.status, 404);
  assert.match(
    written.body.toString("utf8"),
    /The prebuilt version of this Tease has no stepping support/,
  );
  // A package nested past the generated module's bound does not compile (TSC013), so it has no debug form either.
  const depth = 33;
  await mkdir(join(root, "deep"));
  await writeFile(
    join(root, "deep", "main.tease"),
    `let x = 1\n${"if x > 0 {\n".repeat(depth)}say "x", instant\n${"}\n".repeat(depth)}exit`,
  );
  const refused = await get(server, "/dev-package/deep/generated-debug-build.json");
  assert.equal(refused.status, 404);
  assert.match(
    refused.body.toString("utf8"),
    /^No generated build: the package does not compile \(TSC013\)/,
  );
});

test("the server keeps a bounded number of published scripts, compiles one once for requests that come meanwhile, and keeps no failure", async () => {
  const catalog = (source: string): PackageCatalog => ({
    images: [],
    media: [],
    sources: [{ path: "main.tease", source }],
    unreadable: [],
  });
  const one = catalog('say "One"\nexit');
  const two = catalog('say "Two"\nexit');
  const kept = new PublishedScripts(1);
  const first = kept.gzipped("one", one);
  assert.equal(
    kept.gzipped("one", catalog('say "One"\nexit')),
    first,
    "the same files, one compile",
  );
  const edited = kept.gzipped("one", catalog('say "Edited"\nexit'));
  assert.equal(kept.gzipped("one", one), first, "the files again while an edit of them is made");
  // Another package asked while the first is made, beyond the bound, does not end the first one's sharing.
  const other = kept.gzipped("two", two);
  assert.equal(kept.gzipped("one", one), first, "shared while it is made, whatever else is asked");
  assert.equal(kept.gzipped("two", two), other);
  await Promise.all([first, other, edited]);
  // Once made, a package beyond the bound replaces the ones made before it.
  const three = catalog('say "Three"\nexit');
  const third = kept.gzipped("three", three);
  await third;
  assert.equal(kept.gzipped("three", three), third, "kept once made");
  assert.notEqual(kept.gzipped("one", one), first, "no longer kept");
  // Changed files are compiled again.
  const changed = kept.gzipped("one", catalog('say "Changed"\nexit'));
  const text = JSON.parse(gunzipSync(await changed).toString("utf8"));
  assert.deepEqual(text.catalog.sources, [{ path: "main.tease", source: 'say "Changed"\nexit' }]);
  // A catalog that cannot be compiled (no sources at all, as no scan makes it) fails, and the next request tries again.
  const malformed = (): PackageCatalog =>
    JSON.parse('{"images": [], "media": [], "sources": null, "unreadable": []}');
  const failing = kept.gzipped("bad", malformed());
  await assert.rejects(failing);
  assert.notEqual(kept.gzipped("bad", malformed()), failing);
});

test("the page admits a published script only with the expected shape, and shown text of bounded size", () => {
  const valid = {
    format: PUBLISHED_SCRIPT_FORMAT,
    version: PUBLISHED_SCRIPT_VERSION,
    catalog: {
      images: [],
      media: [],
      sources: [{ path: "main.tease", source: "exit" }],
      unreadable: [],
    },
    identity: { title: "A title", author: null },
    result: {
      kind: "notCompiled",
      diagnostics: [
        { path: "main.tease", line: 1, column: 2, severity: "error", code: "TSV002", message: "M" },
      ],
    },
  };
  assert.deepEqual(publishedScript(valid), {
    catalog: valid.catalog,
    identity: valid.identity,
    result: valid.result,
  });
  const prepared = { ...valid, result: { kind: "prepared", planSha256: "0".repeat(64) } };
  assert.deepEqual(publishedScript(prepared), {
    catalog: valid.catalog,
    identity: valid.identity,
    result: prepared.result,
  });
  // One of another version, as an older release's (#6334), is not taken for a malformed one.
  assert.deepEqual(publishedScript({ format: PUBLISHED_SCRIPT_FORMAT, version: 1 }), {
    incompatible: `This release was published in format 1; this Playroom reads format ${PUBLISHED_SCRIPT_VERSION}.`,
  });
  const long = "x".repeat(10_001);
  const diagnostic = valid.result.diagnostics[0]!;
  const withDiagnostic = (changes: Partial<Record<keyof typeof diagnostic, unknown>>) => ({
    ...valid,
    result: { kind: "notCompiled", diagnostics: [{ ...diagnostic, ...changes }] },
  });
  for (const [name, value] of [
    ["no object", "{}"],
    ["another format", { ...valid, format: "teasescript-plan" }],
    ["no version", { ...valid, version: undefined }],
    ["no catalog", { ...valid, catalog: null }],
    ["a malformed catalog", { ...valid, catalog: { ...valid.catalog, sources: [{ path: 1 }] } }],
    ["a title that is no text", { ...valid, identity: { title: 1, author: null } }],
    ["a title too long", { ...valid, identity: { title: long, author: null } }],
    ["an author too long", { ...valid, identity: { title: null, author: long } }],
    ["no result", { ...valid, result: null }],
    ["another result", { ...valid, result: { kind: "invalid" } }],
    ["no plan's hash", { ...valid, result: { kind: "prepared" } }],
    [
      "diagnostics that are no list",
      { ...valid, result: { kind: "notCompiled", diagnostics: {} } },
    ],
    ["a diagnostic message too long", withDiagnostic({ message: long })],
    ["a diagnostic path too long", withDiagnostic({ path: long })],
    ["a diagnostic code that is no text", withDiagnostic({ code: 2 })],
    ["another severity", withDiagnostic({ severity: "fatal" })],
    ["line 0", withDiagnostic({ line: 0 })],
    ["a fractional column", withDiagnostic({ column: 1.5 })],
  ] as const)
    assert.equal(publishedScript(value), null, name);
  assert.notEqual(publishedScript(withDiagnostic({ message: long.slice(1) })), null);
});

test("a generated build is requested only from its package's own endpoint on the realm's origin, with the cache mode no-store, and no redirect is followed", async (context) => {
  const build = {
    needs: { stageImages: [], locks: false, encrypts: false, camera: false },
    table: "t",
    module: "m",
  };
  let answer = JSON.stringify(build);
  const requests: {
    readonly url: string;
    readonly redirect: string | null;
    readonly cache: string | null;
  }[] = [];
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
      requests.push({
        url: String(input),
        redirect: init?.redirect ?? null,
        cache: init?.cache ?? null,
      });
      return new Response(answer);
    },
  };
  for (const [name, value] of Object.entries(stand)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  // An id whose address resolves outside its package's endpoint names no package: nothing is requested.
  for (const id of [".", ".."])
    await assert.rejects(loadGeneratedBuild(id), {
      message: `The id '${id}' names no package of the server.`,
    });
  assert.deepEqual(requests, []);
  assert.deepEqual(await loadGeneratedBuild("wait-say"), build);
  assert.deepEqual(requests, [
    {
      url: "http://host.test/dev-package/wait-say/generated-build.json",
      redirect: "error",
      cache: "no-store",
    },
  ]);
  // A build from before the needs, or with malformed ones, is left to its table's reader, which knows an older one.
  for (const needs of [undefined, { ...build.needs, stageImages: [1] }]) {
    answer = JSON.stringify({ ...build, needs });
    assert.deepEqual(await loadGeneratedBuild("wait-say"), { ...build, needs: null });
  }
});
