import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { PLAYGROUND_EXAMPLES } from "../../playground/examples.js";
import { createPlaygroundServer } from "../../playground/server.js";

// (unreferenced, as every server here: a failed cleanup hook never leaves a listener running the file, #1844)
const server = createPlaygroundServer().unref();
const projectRoot = fileURLToPath(new URL("../../..", import.meta.url));
let port = 0;

before(async () => {
  port = await listenAt(server, "127.0.0.1");
});

after(async () => close(server));

test("serves the root playground page", async () => {
  const response = await get("/");

  assert.equal(response.status, 200);
  assert.match(response.contentType, /^text\/html/u);
  assert.equal(response.body, await projectFile("playground/index.html"));
});

test("serves only the explicit colour and regex modules needed by unbundled playground imports", async () => {
  const response = await get("/vendor/color.js");
  assert.equal(response.status, 200);
  assert.match(response.contentType, /^text\/javascript/u);
  assert.equal(response.body, await projectFile("node_modules/colorjs.io/dist/color.js"));
  const regex = await get("/vendor/re2js.js");
  assert.equal(regex.status, 200);
  assert.match(regex.contentType, /^text\/javascript/u);
  assert.equal(regex.body, await projectFile("node_modules/re2js/build/index.js"));
  assert.equal((await get("/vendor/package.json")).status, 404);
  assert.equal((await get("/node_modules/colorjs.io/package.json")).status, 404);
  assert.equal((await get("/node_modules/re2js/package.json")).status, 404);
});

test("serves the Playroom build at its maintained route", async () => {
  const html = await get("/player/");

  assert.equal(html.status, 200);
  assert.match(html.contentType, /^text\/html/u);
  assert.equal(html.body, await projectFile("dist/player-app/index.html"));
  const assetPath = html.body.match(/<script\b[^>]*\bsrc="([^"]+)"/u)?.[1] ?? "";
  assert.ok(assetPath.startsWith("/player/assets/"), assetPath);
  const javascript = await get(assetPath);
  assert.equal(javascript.status, 200);
  assert.match(javascript.contentType, /^text\/javascript/u);
  assert.equal(
    javascript.body,
    await projectFile(`dist/player-app/${assetPath.slice("/player/".length)}`),
  );
});

test("sends a built script compressed where the client takes it and lets the browser keep it, but not the page or a source map", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-playground-"));
  context.after(async () => rm(root, { recursive: true, force: true }));
  const built = join(root, "dist/player-app");
  await mkdir(join(built, "assets"), { recursive: true });
  const script = "export const line = 1;\n".repeat(200);
  await writeFile(join(built, "index.html"), "<!doctype html>");
  await writeFile(join(built, "assets/index-Cze_mUie.js"), script);
  // A source map is named after its script's bytes, so its own can change under one name.
  await writeFile(join(built, "assets/index-Cze_mUie.js.map"), "{}");
  const isolatedServer = createPlaygroundServer({ projectRoot: root });
  const isolatedPort = await listenAt(isolatedServer, "127.0.0.1");
  context.after(async () => close(isolatedServer));
  const sent = async (path: string, accepted: string) => {
    const response = await fetch(`http://127.0.0.1:${isolatedPort}/player/${path}`, {
      headers: { "Accept-Encoding": accepted },
    });
    const header = (name: string) => response.headers.get(name);
    return {
      body: await response.text(),
      facts: [header("content-encoding"), header("cache-control"), header("vary")],
    };
  };
  const kept = "public, max-age=31536000, immutable";

  for (const [accepted, encoding] of [
    ["gzip", "gzip"],
    ["identity", null],
  ] as const)
    assert.deepEqual(await sent("assets/index-Cze_mUie.js", accepted), {
      body: script,
      facts: [encoding, kept, "Accept-Encoding"],
    });
  for (const path of ["", "assets/index-Cze_mUie.js.map"])
    assert.deepEqual((await sent(path, "gzip")).facts, [null, "no-store", null], path);
});

test("serves required JavaScript and CSS assets", async () => {
  const [javascript, css] = await Promise.all([
    get("/dist/playground/browser.js"),
    get("/playground.css"),
  ]);

  assert.equal(javascript.status, 200);
  assert.match(javascript.contentType, /^text\/javascript/u);
  assert.equal(javascript.body, await projectFile("dist/playground/browser.js"));
  assert.equal(css.status, 200);
  assert.match(css.contentType, /^text\/css/u);
  assert.equal(css.body, await projectFile("playground/playground.css"));
});

test("serves every fixed repository playground example", async () => {
  for (const { file } of Object.values(PLAYGROUND_EXAMPLES)) {
    const response = await get(`/examples/playground/${file}`);
    assert.equal(response.status, 200, file);
    assert.match(response.contentType, /^text\/plain/u);
  }
});

// Chromium seeks in a media file only where its server answers byte ranges (#6016).
test("answers one byte range of a file with 206, a range past its end with 416, and any other with the whole file", async () => {
  const whole = await readFile(join(projectRoot, "playground/playground.css"));
  const size = whole.length;
  const middle = await ranged("/playground.css", "bytes=10-19");
  assert.deepEqual(
    [middle.status, middle.contentRange, middle.acceptRanges, middle.body],
    [206, `bytes 10-19/${size}`, "bytes", whole.slice(10, 20)],
  );
  assert.equal(
    (await ranged("/playground.css", "Bytes=10-19")).status,
    206,
    "the unit in any case",
  );
  const open = await ranged("/playground.css", `bytes=${size - 3}-`);
  assert.deepEqual([open.status, open.body], [206, whole.slice(size - 3)]);
  const suffix = await ranged("/playground.css", "bytes=-4");
  assert.deepEqual(
    [suffix.status, suffix.contentRange, suffix.body],
    [206, `bytes ${size - 4}-${size - 1}/${size}`, whole.slice(size - 4)],
  );
  const past = await ranged("/playground.css", `bytes=${size}-`);
  assert.deepEqual([past.status, past.contentRange], [416, `bytes */${size}`]);
  for (const [other, ifRange] of [
    ["bytes=0-1,4-5"],
    ["bytes=5-2"],
    [`bytes=${size + 10}-${size + 5}`],
    ["items=0-1"],
    ["bytes=-"],
    ["bytes=10-19", '"previous-version"'],
  ] as const) {
    const response = await ranged("/playground.css", other, "GET", ifRange);
    assert.deepEqual(
      [response.status, response.acceptRanges, response.body.length],
      [200, "bytes", size],
      `${other} ${ifRange ?? ""}`,
    );
  }
  const head = await ranged("/playground.css", "bytes=10-19", "HEAD");
  assert.deepEqual(
    [head.status, head.headers.get("content-length")],
    [200, String(size)],
    "HEAD describes the whole file",
  );
});

test("returns 404 for missing or unexposed paths", async () => {
  assert.equal((await get("/missing.txt")).status, 404);
  assert.equal((await get("/package.json")).status, 404);
  assert.equal((await get("/examples/playground/not-allowed.tease")).status, 404);
  assert.equal((await get("/examples/other.tease")).status, 404);
});

test("rejects encoded path traversal", async () => {
  const response = await get("/dist/%2e%2e/package.json");

  assert.equal(response.status, 400);
  assert.ok(!response.body.includes(await projectFile("package.json")));
});

test("query and encoded example-path manipulation cannot select a file", async () => {
  assert.equal((await get("/examples/playground/not-allowed.tease?name=main")).status, 404);
  assert.equal((await get("/examples/playground/%2e%2e/main.tease")).status, 400);
});

test("rejects symlinks that escape an exposed static root", async (context) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "teasescript-playground-"));
  context.after(async () => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(join(projectRoot, "playground"), { recursive: true });
  await mkdir(join(projectRoot, "player"), { recursive: true });
  await mkdir(join(projectRoot, "dist"), { recursive: true });
  await mkdir(join(projectRoot, "examples", "playground"), { recursive: true });
  await writeFile(join(projectRoot, "secret.txt"), "not public", "utf8");
  await symlink(
    join(projectRoot, "secret.txt"),
    join(projectRoot, "examples", "playground", "main.tease"),
  );

  const isolatedServer = createPlaygroundServer({ projectRoot });
  const isolatedPort = await listenAt(isolatedServer, "127.0.0.1");
  context.after(async () => close(isolatedServer));
  const response = await get("/examples/playground/main.tease", isolatedPort);

  assert.equal(response.status, 400);
  assert.ok(!response.body.includes("not public"));
});

test("workspace automation stores revisions and returns compile results", async (context) => {
  const isolatedServer = createPlaygroundServer();
  const isolatedPort = await listenAt(isolatedServer, "127.0.0.1");
  context.after(async () => close(isolatedServer));
  const view = (response: HttpResult) => {
    // EVIDENCE: integration fixture: every workspace route returns this JSON shape; the test asserts each field it reads.
    return JSON.parse(response.body) as {
      source?: string;
      sourceRevision: number;
      resultRevision: number | null;
      stale: boolean;
      result: { plan: unknown } | null;
    };
  };
  const call = (method: string, path: string, body?: string) =>
    api(
      method,
      path,
      body,
      body === undefined ? undefined : "text/plain; charset=utf-8",
      isolatedPort,
    );

  const initial = await call("GET", "/api/workspace");
  assert.equal(initial.status, 200);
  const initialRevision = view(initial).sourceRevision;

  const uploaded = await call("PUT", "/api/workspace/source", 'say "automation"\nexit');
  assert.equal(uploaded.status, 200);
  const workspace = view(uploaded);
  assert.equal(workspace.source, 'say "automation"\nexit');
  assert.equal(workspace.sourceRevision, initialRevision + 1);
  assert.equal(workspace.stale, true);
  const compiled = await call("POST", "/api/workspace/compile");
  assert.equal(compiled.status, 200);
  assert.notEqual(view(compiled).result?.plan ?? null, null);
  assert.equal(view(compiled).resultRevision, initialRevision + 1);
  const result = await call("GET", "/api/workspace/result");
  assert.equal(result.status, 200);
  assert.equal(view(result).stale, false);
  assert.equal(view(result).resultRevision, initialRevision + 1);
  assert.notEqual(view(result).result?.plan ?? null, null);

  const edited = await call("PUT", "/api/workspace/source", 'say "edited"\nexit');
  assert.equal(edited.status, 200);
  assert.equal(view(edited).sourceRevision, initialRevision + 2);
  const staleResult = view(await call("GET", "/api/workspace/result"));
  assert.equal(staleResult.stale, true);
  assert.equal(staleResult.result, null);

  const recompiled = view(await call("POST", "/api/workspace/compile"));
  assert.notEqual(recompiled.result?.plan ?? null, null);
  assert.equal(recompiled.resultRevision, initialRevision + 2);
  assert.equal(view(await call("GET", "/api/workspace/result")).stale, false);
});

test("workspace automation accepts source beyond the former local byte limit", async () => {
  const source = `${"// padding\n".repeat(10_000)}say "large upload"`;
  const uploaded = await api("PUT", "/api/workspace/source", source, "text/plain; charset=utf-8");

  assert.equal(uploaded.status, 200);
  // EVIDENCE: integration fixture: a successful source upload echoes its stored source.
  assert.equal((JSON.parse(uploaded.body) as { source: string }).source, source);
});

test("workspace automation rejects malformed UTF-8 source", async () => {
  const uploaded = await api(
    "PUT",
    "/api/workspace/source",
    Buffer.from([0xc3, 0x28]),
    "text/plain; charset=utf-8",
  );

  assert.equal(uploaded.status, 400);
  // EVIDENCE: integration fixture: malformed UTF-8 responses carry the asserted structured error code.
  assert.equal(
    (JSON.parse(uploaded.body) as { error: { code: string } }).error.code,
    "malformedUtf8",
  );
});

test("workspace automation rejects unsafe methods, content, and non-empty operation bodies", async () => {
  assert.equal((await api("DELETE", "/api/workspace")).status, 405);
  assert.equal((await api("PUT", "/api/workspace/source", "x")).status, 415);
  assert.equal((await api("PUT", "/api/workspace/source", "x", "application/json")).status, 415);
  assert.equal((await api("POST", "/api/workspace/compile", "{}", "application/json")).status, 400);
  assert.equal((await api("POST", "/api/workspace/compile", "{}", undefined, port)).status, 400);
  // Sent in chunks without a length: any body is refused, whitespace included, and an empty one is none.
  assert.equal(
    (await api("POST", "/api/workspace/compile", "{}", undefined, port, true)).status,
    400,
  );
  assert.equal(
    (await api("POST", "/api/workspace/compile", " \n", undefined, port, true)).status,
    400,
  );
  assert.equal(
    (await api("POST", "/api/workspace/compile", "", undefined, port, true)).status,
    200,
  );
});

test("workspace automation rejects clients outside the permitted loopback address", async (context) => {
  const isolatedServer = createPlaygroundServer();
  const isolatedPort = await listenAt(isolatedServer, "0.0.0.0");
  context.after(async () => close(isolatedServer));
  const response = await api(
    "GET",
    "/api/workspace",
    undefined,
    undefined,
    isolatedPort,
    false,
    "127.0.0.2",
  );
  assert.equal(response.status, 403);
});

function projectFile(path: string): Promise<string> {
  return readFile(join(projectRoot, path), "utf8");
}

/**
 * `method` (GET) `path` with the header `Range: <range>`, and `If-Range: <ifRange>` where given: its status,
 * `Content-Range`, `Accept-Ranges` and body.
 */
async function ranged(path: string, range: string, method = "GET", ifRange?: string) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { Range: range, ...(ifRange !== undefined && { "If-Range": ifRange }) },
  });
  return {
    status: response.status,
    headers: response.headers,
    contentRange: response.headers.get("content-range"),
    acceptRanges: response.headers.get("accept-ranges"),
    body: Buffer.from(await response.arrayBuffer()),
  };
}

interface HttpResult {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

function get(path: string, requestPort = port): Promise<HttpResult> {
  return api("GET", path, undefined, undefined, requestPort);
}

function api(
  method: string,
  path: string,
  body?: string | Buffer,
  contentType?: string,
  requestPort = port,
  chunked = false,
  localAddress?: string,
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: "127.0.0.1",
        port: requestPort,
        method,
        path,
        localAddress,
        headers:
          body === undefined
            ? undefined
            : {
                ...(contentType === undefined ? {} : { "Content-Type": contentType }),
                ...(chunked
                  ? { "Transfer-Encoding": "chunked" }
                  : { "Content-Length": Buffer.byteLength(body) }),
              },
      },
      (incoming) => {
        incoming.setEncoding("utf8");
        let body = "";
        incoming.on("data", (chunk: string) => {
          body += chunk;
        });
        incoming.on("end", () => {
          resolve({
            status: incoming.statusCode ?? 0,
            contentType: String(incoming.headers["content-type"] ?? ""),
            body,
          });
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

function listenAt(target: typeof server, host: string): Promise<number> {
  target.unref();
  return new Promise((resolve, reject) => {
    target.once("error", reject);
    target.listen(0, host, () => {
      target.off("error", reject);
      const address = target.address();
      if (address === null || typeof address === "string") {
        reject(new Error("Expected an IP server address."));
        return;
      }
      resolve(address.port);
    });
  });
}

/**
 * A server closed on a bounded wait: its connections ended, then at most 5 s (#1844). Every server here is unreferenced
 * once it listens, so a failed cleanup hook before this one ends the file rather than leaving it running.
 */
function close(target: typeof server): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 5_000);
    timer.unref();
    target.closeAllConnections();
    target.close((error) => {
      clearTimeout(timer);
      if (error === undefined) resolve();
      else reject(error);
    });
  });
}
