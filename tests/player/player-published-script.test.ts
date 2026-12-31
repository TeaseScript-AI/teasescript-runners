import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before, type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import type { Ref } from "vue";

import { keptSession } from "../../player/persistence/kept-sessions.js";
import {
  fetchDevelopmentPackage,
  HOST_ANSWER_WAIT_MS,
  loadGeneratedBuild,
  loadHallwayFacts,
  loadLatestRelease,
  loadPublishedScript,
} from "../../playground/package-catalog.js";
import { createPlaygroundServer } from "../../playground/server.js";
import { SAVE_FORMAT } from "../../src/runtime/snapshot/snapshot-format.js";
import { PublishedScripts } from "../../playground/published-script.js";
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
let developmentPackageHost: (id: string) => ScriptHost;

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

/** A server whose package root holds the package `tease` with `source` as its `main.tease`; the page's fetch reaches it. */
async function served(context: TestContext, source: string) {
  const root = await mkdtemp(join(tmpdir(), "teasescript-hosted-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tease"));
  const write = (text: string) => writeFile(join(root, "tease/main.tease"), text);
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

const NEEDS = { stageImages: [], locks: false, encrypts: false, camera: false };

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

test("the loader gives a package's debug form with its sidecar, or why it has none in at most 200 characters, rejects a release form it has none of with that reason, and rejects another failure", async (context) => {
  await served(context, ASKS);
  const debug = await loadGeneratedBuild("tease", "debug");
  assert.ok("table" in debug);
  assert.notEqual(JSON.parse(debug.table).debug, undefined);
  assert.equal(typeof debug.sidecar, "string");
  const release = await loadGeneratedBuild("tease");
  assert.ok("table" in release);
  assert.equal(JSON.parse(release.table).debug, undefined);
  assert.deepEqual(release.needs, debug.needs);
  const routed = pageFetch(context);
  // 300 code points whose 200th is a surrogate pair, which the cut keeps whole.
  routed.route(
    async () => new Response(`${"x".repeat(199)}🎨${"x".repeat(100)}\n`, { status: 404 }),
  );
  assert.deepEqual(await loadGeneratedBuild("tease", "debug"), {
    kind: "unavailable",
    reason: `${"x".repeat(199)}🎨`,
  });
  await assert.rejects(loadGeneratedBuild("tease"), {
    message: `Package 'tease': ${"x".repeat(199)}🎨`,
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
    return Response.json({ needs: NEEDS, table: "b", module: "c" });
  });
  const release = "tease/releases/20261212-120000-deadbeef";
  await loadPublishedScript(release, "continue");
  await loadPublishedScript("tease", "continue");
  await loadGeneratedBuild(release, "debug");
  await loadGeneratedBuild("tease", "debug");
  assert.deepEqual(reads, [
    "HEAD published.json no-store",
    "GET published.json default",
    "GET published.json no-store",
    "GET generated-debug-build.json default",
    "GET generated-debug-build.json no-store",
  ]);
});

test("a latest release that names no release the host makes rejects (#6334)", async (context) => {
  pageFetch(context).route(async () => new Response(JSON.stringify({ release: "A/B" })));
  await assert.rejects(loadLatestRelease("tease"), /latest release is malformed/u);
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

test("a check the host leaves unanswered is given up after the wait and Continue reads on; an unanswered publication, latest pointer, generated build or its debug form, catalog or hallway rejects then with why (#6504, #6547)", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  pageOrigin(context, "http://127.0.0.1");
  const reads: string[] = [];
  let answer = (init?: RequestInit) =>
    init?.method === "HEAD" ? unanswered(init) : Promise.resolve(Response.json({}));
  pageFetch(context).route(async (url, init) => {
    reads.push(`${init?.method ?? "GET"} ${url.split("/").at(-1)} ${init?.cache ?? "default"}`);
    return answer(init);
  });
  const continued = watched(
    loadPublishedScript("tease/releases/20261212-120000-deadbeef", "continue"),
  );
  context.mock.timers.tick(HOST_ANSWER_WAIT_MS - 1);
  assert.equal((await continued()).settled, "no");
  assert.deepEqual(reads, ["HEAD published.json no-store"]);
  context.mock.timers.tick(1);
  assert.equal((await continued()).settled, "resolved");
  assert.deepEqual(reads, ["HEAD published.json no-store", "GET published.json default"]);

  answer = unanswered;
  for (const load of [
    () => loadPublishedScript("tease", "start"),
    () => loadLatestRelease("tease"),
    () => loadGeneratedBuild("tease"),
    () => loadGeneratedBuild("tease", "debug"),
    () => fetchDevelopmentPackage("tease"),
    () => loadHallwayFacts("tease"),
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
  const build = { needs: NEEDS, table: "t", module: "m" };
  const text = JSON.stringify(build);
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
  const loading = loadGeneratedBuild("tease");
  const state = watched(loading);
  assert.equal((await state()).settled, "no");
  context.mock.timers.tick(HOST_ANSWER_WAIT_MS * 2);
  assert.equal((await state()).settled, "no");
  rest();
  assert.deepEqual(await loading, build);
});

test("a published script that is missing, malformed or of an older format, or whose generated build the engine's host refuses, shows that the Tease cannot be opened", async (context) => {
  stubBrowser(context);
  const made: unknown = JSON.parse(
    gunzipSync(
      await new PublishedScripts(1).gzipped("tease", {
        images: [],
        media: [],
        sources: [{ path: "main.tease", source: 'say "Hi"\nexit' }],
        unreadable: [],
      }),
    ).toString(),
  );
  assert.ok(typeof made === "object" && made !== null);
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
      new Response(JSON.stringify(made).slice(0, 40)),
      {
        title: "This Tease can't be opened",
        summary:
          "Something went wrong while loading this Tease. Please reload the page to try again.",
        problems: [{ message: "The server's published Tease is malformed." }],
      },
    ],
    [
      "of another format",
      // The server's published script with only its format changed.
      new Response(JSON.stringify({ ...made, format: "teasescript-plan" })),
      {
        title: "This Tease can't be opened",
        summary:
          "Something went wrong while loading this Tease. Please reload the page to try again.",
        problems: [{ message: "The server's published Tease is malformed." }],
      },
    ],
    [
      "of an older version of its format",
      new Response(JSON.stringify({ ...made, version: 1 })),
      {
        title: "This Tease can't be opened",
        summary:
          "Something went wrong while loading this Tease. Please reload the page to try again.",
        problems: [
          { message: "This release was published in format 1; this Playroom reads format" },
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
  // A build whose table the engine's host refuses: its refusal is the technical detail.
  routed.route(async (url) =>
    url.endsWith("/generated-build.json")
      ? new Response(
          JSON.stringify({ needs: NEEDS, table: "{}", module: "export default () => ({})" }),
        )
      : new Response(JSON.stringify(made)),
  );
  const refused = await open(context, browser());
  assert.deepEqual(refused.prepared.failure.value, {
    title: "This Tease can't be opened",
    summary: "Something went wrong while loading this Tease. Please reload the page to try again.",
    problems: [{ message: "A generated table's format is missing." }],
  });
  assert.equal(refused.host.activation.value, null);
  refused.scope.stop();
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
