import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { before, type TestContext } from "node:test";
import type { Ref } from "vue";

import { keptSession } from "../../player/persistence/kept-sessions.js";
import { MANIFEST_VERSION, manifestOf } from "../../player/publication/manifest.js";
import { publishedFile } from "../../player/publication/publish-build.js";
import {
  buildNamed,
  fetchDevelopmentPackage,
  HOST_ANSWER_WAIT_MS,
  loadGeneratedBuild,
  loadLatestRelease,
  loadManifest,
  loadPublishedFile,
} from "../../playground/package-catalog.js";
import { createPlaygroundServer } from "../../playground/server.js";
import { SAVE_FORMAT } from "../../src/runtime/snapshot/snapshot-format.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import {
  browser,
  mount,
  SCOPE,
  stubBrowser,
  until,
  type KeepHost,
} from "../helpers/player/keep-host.js";
import { withinHostTime } from "../helpers/player/worker-topology.js";
import { buildOfPlan, generatedBuildOf, manifestFor } from "../helpers/player/generated-builds.js";
import { compileProject } from "../../src/compiler.js";
import { createSourceDebugSidecar } from "../../src/source-debug-sidecar.js";

// The hosted Playroom with `?package=<id>` (#2708, a proof of concept), as the development preview: the package as the
// server published it, played by the generated build of its files (#1695), through the real server, loaders,
// preparation and session host, over an in-process engine.

interface Failure {
  readonly title: string;
  readonly summary: string;
  readonly problems: readonly { readonly message: string; readonly code?: string }[];
}
interface ScriptHost {
  readonly storageScope: string;
  load(): Promise<object>;
}
let prepareHostedScript: (
  player: KeepHost,
  host: ScriptHost,
) => {
  readonly failure: Readonly<Ref<Failure | null>>;
  readonly identity: Readonly<Ref<{ title: string | null; author: string | null }>>;
};
let developmentPackageHost: (
  id: string,
) => ScriptHost & { resolveAsset(path: string): string | null };

before(async () => {
  const hosted = await loadPlayerModule("player/vue/src/hostedScript.ts");
  const packages = await loadPlayerModule("player/vue/src/packageHost.ts");
  assert.equal(typeof hosted.prepareHostedScript, "function");
  assert.equal(typeof packages.developmentPackageHost, "function");
  // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its tested API.
  prepareHostedScript = hosted.prepareHostedScript as typeof prepareHostedScript;
  // EVIDENCE: validation: as above.
  developmentPackageHost = packages.developmentPackageHost as typeof developmentPackageHost;
});

const header = '---\ntitle: "Two questions"\nauthor: "A creator"\n---\n';
const ASKS = `${header}let first = askText("First")\nlet second = askText("Second")\nexit\n`;
const CHANGED = `${header}let first = askText("First, changed")\nlet second = askText("Second")\nexit\n`;

/** Routes the page's `fetch` for the rest of the test: the URLs the page asks for, relative ones included, reach `route`. */
function pageFetch(context: TestContext) {
  const original = globalThis.fetch;
  let route = (url: string, init?: RequestInit): Promise<Response> => original(url, init);
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) =>
    route(String(input), init);
  context.after(() => {
    globalThis.fetch = original;
  });
  return {
    original,
    route(next: (url: string, init?: RequestInit) => Promise<Response>) {
      route = next;
    },
  };
}

/**
 * A server whose package root holds the package `tease` with `source` as its `main`, `main.tease` but for a lasting ID,
 * and the other `files`, each holding its own text; the page's fetch reaches it.
 */
async function served(
  context: TestContext,
  source: string,
  main = "main.tease",
  files: Readonly<Record<string, string>> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "teasescript-hosted-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tease"));
  const write = (text: string) => writeFile(join(root, "tease", main), text);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, "tease", path)), { recursive: true });
    await writeFile(join(root, "tease", path), text);
  }
  await write(source);
  const server: Server = createPlaygroundServer({ packagesRoot: root }).unref();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a port.");
  const origin = `http://127.0.0.1:${address.port}`;
  const routed = pageFetch(context);
  routed.route((url, init) => routed.original(new URL(url, `${origin}/`), init));
  pageOrigin(context, origin);
  return { write };
}

/** Gives the page `origin`, which the generated build's loader asks the build of (`loadGeneratedBuild`). */
function pageOrigin(context: TestContext, origin: string) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: new URL(origin) });
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, "location", previous);
    else Reflect.deleteProperty(globalThis, "location");
  });
}

/** The format of the state `at` keeps, once it keeps one. */
async function keptFormat(at: ReturnType<typeof browser>) {
  await keptIn(at);
  return JSON.parse(keptSession((await at.kept.session(SCOPE))!)!.snapshotJson).format;
}

/** What a server's `manifest.json` says of a Tease whose files the test answers itself. */
const MADE = manifestFor(generatedBuildOf('say "Hi"\nexit'));

/** Waits until `at` keeps a session. */
async function keptIn(at: ReturnType<typeof browser>) {
  const within = withinHostTime();
  while ((await at.kept.session(SCOPE)) === null) {
    assert.ok(within(), "the session was not kept");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A page of the browser `at` that prepares the package by its generated build, and what it offers. */
async function open(context: TestContext, at: ReturnType<typeof browser>) {
  const { host, scope } = await mount(context, at, undefined, undefined, loadGeneratedBuild);
  const prepared = prepareHostedScript(host, developmentPackageHost("tease"));
  await until(
    () => host.activation.value !== null || prepared.failure.value !== null,
    "the page offered nothing",
  );
  return { host, scope, prepared };
}

const said = (host: KeepHost) =>
  host.session.value?.transcriptEntries.map((entry) => entry.text) ?? [];

test("a package address plays the generated build of its files and continues it after a reload; after the files change it offers Start, which plays the new files", async (context) => {
  stubBrowser(context);
  const { write } = await served(context, ASKS);
  const at = browser();
  const first = await open(context, at);
  assert.equal(first.prepared.failure.value, null);
  assert.deepEqual(first.prepared.identity.value, { title: "Two questions", author: "A creator" });
  assert.equal(first.host.activation.value, "start");
  await first.host.activate();
  await until(() => said(first.host).includes("First"), "the session did not ask");
  assert.equal(await keptFormat(at), SAVE_FORMAT);
  first.scope.stop();

  // A reload continues the kept session.
  const reloaded = await open(context, at);
  assert.equal(reloaded.host.activation.value, "continue");
  await reloaded.host.activate();
  await until(() => said(reloaded.host).includes("First"), "Continue showed nothing");
  reloaded.scope.stop();

  // After the files change, the kept session is of another plan: Start.
  await write(CHANGED);
  const changed = await open(context, at);
  assert.equal(changed.host.activation.value, "start");
  await changed.host.activate();
  await until(() => said(changed.host).includes("First, changed"), "Start played the old files");
});

test("the loader gives a package's debug form with its sidecar, or why it has none, and rejects a failure", async (context) => {
  await served(context, ASKS);
  const debug = await loadGeneratedBuild("tease", "debug");
  assert.ok("table" in debug);
  assert.notEqual(JSON.parse(debug.table).debug, undefined);
  assert.equal(typeof debug.sidecar, "string");
  const release = await loadGeneratedBuild("tease");
  assert.ok("table" in release);
  assert.equal(JSON.parse(release.table).debug, undefined);
  assert.deepEqual(
    [release.named.needs, release.named.source],
    [debug.named.needs, debug.named.source],
  );
  const routed = pageFetch(context);
  // A release from before the debug manifest.
  routed.route(async () => new Response("Not found.\n", { status: 404 }));
  assert.deepEqual(await loadGeneratedBuild("tease", "debug"), {
    kind: "unavailable",
    reason: "The server has no debug form of this package.",
  });
  routed.route(async () => new Response("", { status: 500 }));
  await assert.rejects(loadGeneratedBuild("tease", "debug"), /failed with HTTP 500/);
});

test("Continue still reads the release after a 503 check, and only release files use the cache", async (context) => {
  pageOrigin(context, "https://player.test");
  const reads: string[] = [];
  pageFetch(context).route(async (url, init) => {
    const file = url.split("/").at(-1);
    reads.push(`${init?.method ?? "GET"} ${file} ${init?.cache ?? "default"}`);
    if (init?.method === "HEAD") return new Response(null, { status: 503 });
    return Response.json({});
  });
  const release = "tease/releases/20261212-120000-deadbeef";
  await loadManifest(release, "continue");
  await loadManifest("tease", "continue");
  await assert.rejects(loadGeneratedBuild(release, "debug"), /debug form is malformed/u);
  await assert.rejects(loadGeneratedBuild("tease", "debug"), /debug form is malformed/u);
  assert.deepEqual(reads, [
    "HEAD manifest.json no-store",
    "GET manifest.json default",
    "GET manifest.json no-store",
    "GET debug-manifest.json default",
    "GET debug-manifest.json no-store",
  ]);
});

test("a picture and a start file with lasting IDs are found by the names a script calls them", async (context) => {
  const picture = "rooms~h2v7d/hall~9c2ex.svg";
  const source = `${header}showImage "rooms/hall.svg"\nexit\n`;
  await served(context, source, "main~k3x9m.tease", { [picture]: "<svg/>" });
  const host = developmentPackageHost("tease");
  const loaded = await host.load();
  assert.partialDeepStrictEqual(loaded, { generated: { identity: { title: "Two questions" } } });
  assert.equal(await (await fetch(host.resolveAsset("rooms/hall.svg")!)).text(), "<svg/>");
  assert.equal(host.resolveAsset(picture), null);
});

test("a manifest from before lasting IDs in paths gives each picture by the path it has", async (context) => {
  pageOrigin(context, "http://127.0.0.1");
  const manifest = { ...MADE, images: [{ path: "sunset~beach.jpg" }] };
  pageFetch(context).route(async () => Response.json(manifest));
  const host = developmentPackageHost("tease");
  await host.load();
  assert.match(host.resolveAsset("sunset~beach.jpg")!, /\/sunset~beach\.jpg$/u);
});

test("a latest release that names no release the host makes rejects (#6334)", async (context) => {
  pageOrigin(context, "http://127.0.0.1");
  pageFetch(context).route(async () => new Response(JSON.stringify({ release: "A/B" })));
  await assert.rejects(loadLatestRelease("tease"), /latest release is malformed/u);
});

test("a stop's line of code comes only from a source file of the plan and the scripts that the manifest names", async (context) => {
  pageOrigin(context, "http://127.0.0.1");
  const files = [
    { path: "main.tease", source: 'call "hall.tease"\nexit' },
    { path: "hall.tease", source: 'say "In the hall."\nend' },
  ];
  const { plan } = compileProject(files);
  assert.ok(plan !== null);
  const made = manifestFor(buildOfPlan(plan));
  const right = JSON.parse(createSourceDebugSidecar(files, plan));
  const routed = pageFetch(context);
  const lineFrom = async (said: Record<string, unknown>) => {
    const text = JSON.stringify(said);
    const source = publishedFile("tease", "source.json", text);
    const manifest = {
      ...made,
      build: { ...made.build, source },
      scripts: plan.files.map(({ path }) => ({ path })),
    };
    routed.route(async (url) =>
      url.endsWith("/manifest.json") ? Response.json(manifest) : new Response(text),
    );
    const loaded = await developmentPackageHost("tease").load();
    // EVIDENCE: fixture: the manifest is of a Tease that plays.
    const { generated } = loaded as { generated: { source(path: string): Promise<string | null> } };
    return generated.source("hall.tease");
  };
  assert.equal(await lineFrom(right), files[1]!.source);
  for (const [what, said] of Object.entries({
    "another plan": { ...right, planSha256: "0".repeat(64) },
    "other scripts": { ...right, files: right.files.slice(1) },
    "another layout": { files: right.files },
  }))
    assert.equal(await lineFrom(said), null, what);
});

/** A reply the host has not begun, which ends as the browser's fetch does when the request's signal aborts. */
function unanswered(init?: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
  });
}

/** Whether `promise` has settled, and how, read after the event loop's pending turns. */
function watched<T>(promise: Promise<T>) {
  const state: { settled: "no" | "resolved" | "rejected"; reason?: unknown } = { settled: "no" };
  promise.then(
    () => (state.settled = "resolved"),
    (reason: unknown) => Object.assign(state, { settled: "rejected", reason }),
  );
  return async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    return state;
  };
}

test("a check the host leaves unanswered is given up after the wait and Continue reads on; an unanswered manifest, latest pointer, file of a build, debug form or catalog rejects then with why (#6504, #6547)", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  pageOrigin(context, "http://127.0.0.1");
  const reads: string[] = [];
  let answer = (init?: RequestInit) =>
    init?.method === "HEAD" ? unanswered(init) : Promise.resolve(Response.json({}));
  pageFetch(context).route(async (url, init) => {
    reads.push(`${init?.method ?? "GET"} ${url.split("/").at(-1)} ${init?.cache ?? "default"}`);
    return answer(init);
  });
  const continued = watched(loadManifest("tease/releases/20261212-120000-deadbeef", "continue"));
  context.mock.timers.tick(HOST_ANSWER_WAIT_MS - 1);
  assert.equal((await continued()).settled, "no");
  assert.deepEqual(reads, ["HEAD manifest.json no-store"]);
  context.mock.timers.tick(1);
  assert.equal((await continued()).settled, "resolved");
  assert.deepEqual(reads, ["HEAD manifest.json no-store", "GET manifest.json default"]);

  answer = unanswered;
  for (const load of [
    () => loadManifest("tease", "start"),
    () => loadLatestRelease("tease"),
    () => loadPublishedFile("tease", { name: "a.mjs", size: 1, sha256: "0".repeat(64) }),
    () => loadGeneratedBuild("tease", "debug"),
    () => fetchDevelopmentPackage("tease"),
  ]) {
    const loading = watched<unknown>(load());
    context.mock.timers.tick(HOST_ANSWER_WAIT_MS - 1);
    assert.equal((await loading()).settled, "no");
    context.mock.timers.tick(1);
    const { settled, reason } = await loading();
    assert.equal(settled, "rejected");
    assert.match(String(reason), /no answer within 10 seconds/u);
  }
});

test("an answer the host begins within the wait loads though its body ends after it (#6504, #6547)", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  pageOrigin(context, "http://127.0.0.1");
  const text = JSON.stringify(MADE);
  let rest = (): void => assert.fail("no body was asked for");
  pageFetch(context).route(async (_url, init) => {
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason), {
          once: true,
        });
        stream.enqueue(new TextEncoder().encode(text.slice(0, 5)));
        rest = () => {
          stream.enqueue(new TextEncoder().encode(text.slice(5)));
          stream.close();
        };
      },
    });
    return new Response(body, { headers: { "content-type": "application/json" } });
  });
  const loading = loadManifest("tease");
  const state = watched(loading);
  assert.equal((await state()).settled, "no");
  context.mock.timers.tick(HOST_ANSWER_WAIT_MS * 2);
  assert.equal((await state()).settled, "no");
  rest();
  const loaded = await loading;
  assert.ok(loaded !== null && "kind" in loaded && loaded.kind === "playable");
  assert.deepEqual(loaded.build, MADE.build);
});

test("an answer that breaks off is a failed request, which the next ask makes again; the same bytes arriving whole, or a JSON null, are malformed, and only a 404 is an absent one", async (context) => {
  pageOrigin(context, "http://127.0.0.1");
  const routed = pageFetch(context);
  const BROKE_OFF = "The server's answer broke off. Reload the page to try again.";
  const json = (value: unknown) => () => Response.json(value);
  const outcome = <T>(load: () => Promise<T>) =>
    load().catch((error: unknown) => (error instanceof Error ? error.message : "no Error"));
  /** Asks `load` again after each answer: `read` is what it gives of `right`. */
  const reads = async <T>(
    load: () => Promise<T>,
    right: () => Response,
    read: T,
    { malformed, absent }: { malformed: T | string; absent: T | string },
  ) => {
    const cut = `{"format":`;
    for (const [answer, expected] of [
      [() => brokenOff(cut), BROKE_OFF],
      [() => new Response(cut), malformed],
      [() => Response.json(null), malformed],
      [() => new Response("", { status: 404 }), absent],
      [right, read],
    ] as const) {
      routed.route(async () => answer());
      assert.deepEqual(await outcome(load), expected);
    }
  };
  const release = "20261212-120000-deadbeef";
  await reads<string | null>(() => loadLatestRelease("tease"), json({ release }), release, {
    malformed: "The server's latest release is malformed.",
    absent: null,
  });
  const catalog = { images: [], media: [], sources: [], unreadable: [] };
  await reads<object | null>(() => fetchDevelopmentPackage("tease"), json(catalog), catalog, {
    malformed: "The server's package catalog is malformed.",
    absent: null,
  });
  await reads(() => loadManifest("tease"), json(MADE), manifestOf(MADE), {
    malformed: null,
    absent: "The server has no package 'tease'.",
  });
  await reads(() => buildNamed("tease", "debug"), json(MADE), MADE.build, {
    malformed: "The server's debug form is malformed.",
    absent: { reason: "The server has no debug form of this package." },
  });
  routed.route(async () => brokenOff("export"));
  assert.equal(await outcome(() => loadPublishedFile("tease", MADE.build.module)), BROKE_OFF);
});

/** An answer whose body fails after `start`, as where the connection is lost. */
function brokenOff(start: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start: (stream) => stream.enqueue(new TextEncoder().encode(start)),
    pull: (stream) => stream.error(new TypeError("network error")),
  });
  return new Response(body);
}

test("a manifest that is missing, malformed or of an older format, a file that is not the one it names, or one that is gone, shows that the Tease cannot be opened", async (context) => {
  stubBrowser(context);
  const cases: readonly (readonly [string, Response, Failure])[] = [
    [
      "missing",
      new Response("Not found.\n", { status: 404 }),
      {
        title: "This Tease can't be opened",
        summary: "This Tease could not be found. It doesn't exist or has been removed.",
        problems: [{ message: "The server has no package 'tease'." }],
      },
    ],
    [
      "truncated",
      new Response(JSON.stringify(MADE).slice(0, 40)),
      {
        title: "This Tease can't be opened",
        summary:
          "Something went wrong while loading this Tease. Please reload the page to try again.",
        problems: [{ message: "The server's published Tease is malformed." }],
      },
    ],
    [
      "of another format",
      Response.json({ ...MADE, format: "teasescript-plan" }),
      {
        title: "This Tease can't be opened",
        summary:
          "Something went wrong while loading this Tease. Please reload the page to try again.",
        problems: [{ message: "The server's published Tease is malformed." }],
      },
    ],
    [
      "of an older version of its format",
      // What a release stored before it had a manifest.
      Response.json({ format: "teasescript-published-script-poc", version: 2 }),
      {
        title: "This Tease can't be opened",
        summary:
          "Something went wrong while loading this Tease. Please reload the page to try again.",
        problems: [
          {
            message: `This release was published in format 2; this Playroom reads format ${MANIFEST_VERSION}.`,
          },
        ],
      },
    ],
    [
      "failed",
      new Response("", { status: 500 }),
      {
        title: "This Tease can't be opened",
        summary:
          "Something went wrong while loading this Tease. Please reload the page to try again.",
        problems: [{ message: "The package request failed with HTTP 500." }],
      },
    ],
  ];
  const routed = pageFetch(context);
  pageOrigin(context, "http://127.0.0.1:9");
  for (const [name, response, expected] of cases) {
    routed.route(async () => response);
    const page = await open(context, browser());
    const failure = page.prepared.failure.value;
    assert.ok(failure !== null, name);
    assert.equal(failure.title, expected.title, name);
    assert.equal(failure.summary, expected.summary, name);
    assert.equal(failure.problems.length, expected.problems.length, name);
    for (const [index, problem] of expected.problems.entries())
      assert.ok(failure.problems[index]!.message.startsWith(problem.message), name);
    assert.equal(page.host.activation.value, null, `${name}: no Start`);
    page.scope.stop();
  }
  // The page has the manifest, and its files are other ones or, as after a change of the package, gone.
  for (const [answer, message] of [
    [() => new Response("{}"), `'${MADE.build.table.name}' is not the file its manifest names.`],
    [
      () => new Response("Not found.\n", { status: 404 }),
      "The server's generated build of package 'tease' is of other files than this page loaded.",
    ],
  ] as const) {
    routed.route(async (url) => (url.endsWith("/manifest.json") ? Response.json(MADE) : answer()));
    const refused = await open(context, browser());
    assert.deepEqual(refused.prepared.failure.value, {
      title: "This Tease can't be opened",
      summary:
        "Something went wrong while loading this Tease. Please reload the page to try again.",
      problems: [{ message }],
    });
    assert.equal(refused.host.activation.value, null);
    refused.scope.stop();
  }
});

test("a Tease nested past the generated module's bound cannot start, and names TSC013 at the if past it (#5262)", async (context) => {
  stubBrowser(context);
  // 33 nested `if`s: past the bound of 64 levels, where an `if` counts two; the 33rd `if`'s condition is on line 34.
  await served(context, `let x = 1\n${"if x > 0 {\n".repeat(33)}${"}\n".repeat(33)}exit\n`);
  const page = await open(context, browser());
  assert.deepEqual(page.prepared.failure.value, {
    title: "This Tease can't start",
    summary:
      "This Tease contains an error, so the Tease can't start. The creator of this Tease needs to fix the error.",
    problems: [
      {
        code: "TSC013",
        severity: "error",
        path: "main.tease",
        line: 34,
        column: 4,
        message:
          "This script nests code too deeply to play: at most 64 levels, and each `if` counts as two. Reduce the nesting here.",
      },
    ],
  });
  assert.equal(page.host.activation.value, null);
  page.scope.stop();
});
