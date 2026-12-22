import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

import {
  BridgeLostError,
  BridgeRequestError,
  BridgeStartupError,
  connectBridge,
  openBridge,
  type BridgeResult,
  type ClientPort,
} from "../../player/engine-bridge/client.js";
import { openEngineWorker } from "../../player/engine-bridge/browser-client.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import { playerBuildIdentity } from "../../player/build-identity.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PackageBuild, PrepareResult } from "../../player/engine-bridge/player-ops.js";
import { BRIDGE_VERSION, type BuildIdentity } from "../../player/engine-bridge/protocol.js";
import { decodeMessage } from "../../player/engine-bridge/transport.js";
import { type BridgeOps, startBridgeHost } from "../../player/engine-bridge/worker-host.js";
import { loadWorkerPart } from "../../player/engine-bridge/worker-part.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { listRandomSites, validateInstructionPlan } from "../../src/index.js";
import { clockTicket } from "../helpers/clock-ticket.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import type { UntypedClient } from "../helpers/bridge/untyped.js";
import { buildId, buildsOf, generatedBuildOf } from "../helpers/player/generated-builds.js";

/*
 * The engine bridge over a real worker thread (a separate realm; messages are structured clones): the Worker's
 * readiness and build, `prepare` of a package's build, and the bridge's rules (version, envelope, op,
 * arguments, order, sessions, basis, release, errors, loss) on a fixture counter session.
 */

const BUILD: BuildIdentity = { commit: "c0ffee", dirty: false, mode: "test", appVersion: "1" };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const FIXTURE_WORKER = new URL("../helpers/bridge-fixture-worker.js", import.meta.url);

/**
 * A client of `entry`, untyped: the fixture Worker serves ops of its own (`add`, `slow`, ...), and the Playroom Worker's
 * tests send malformed arguments on purpose, neither of which the catalogue's types admit.
 */
async function connectUntyped(
  entry: URL,
  builds: readonly PackageBuild[] = [],
): Promise<UntypedClient> {
  return untypedClient(
    await connectBridge(nodeWorkerPort(entry, BUILD, buildsOf(...builds)), BUILD),
  );
}

/** `body` with a client of `entry`, whose host is given `builds`. */
async function withClient<T>(
  entry: URL,
  body: (client: UntypedClient) => Promise<T>,
  builds: readonly PackageBuild[] = [],
): Promise<T> {
  const client = await connectUntyped(entry, builds);
  try {
    return await body(client);
  } finally {
    client.terminate();
  }
}

/** Every key anywhere in `value`, to show that no plan graph crossed. */
function keys(value: unknown, found = new Set<string>()): Set<string> {
  const pending = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current !== "object" || current === null) continue;
    for (const [key, item] of Object.entries(current)) {
      found.add(key);
      pending.push(item);
    }
  }
  return found;
}

/** The result of a `prepare` reply. */
function prepared(reply: BridgeResult): PrepareResult {
  // EVIDENCE: fixture: `prepare` returns a PrepareResult (player-ops.ts), from the same build.
  return reply.result as PrepareResult;
}

const prepare = async (client: UntypedClient, args: unknown) =>
  prepared(await client.request("prepare", args));

const SOURCE = [
  "---",
  'title: "Bridge"',
  'author: "Lane 3"',
  "---",
  'showImage "a.png"',
  "let n = randomInteger(1..3)",
  'say "n is ${n}"',
  "exit",
].join("\n");

test("a Worker of another build does not start; one of the same build is ready", async () => {
  await assert.rejects(
    connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD), { ...BUILD, commit: "other" }),
    BridgeStartupError,
  );
  await withClient(PLAYER_WORKER, async () => {});
});

/** `build`'s `prepare` request, by its package id. */
const packageOf = (build: PackageBuild) => ({ source: { kind: "package", id: buildId(build) } });

const SOURCE_BUILD = generatedBuildOf(SOURCE);
/** A photo-capture instruction only in a function of a second file. */
const PHOTO_BUILD = generatedBuildOf({
  files: [
    { path: "main.tease", source: "snap()\nexit" },
    { path: "helpers.tease", source: "global function snap {\n    takePhoto()\n}" },
  ],
});
const VIEW_BUILD = generatedBuildOf("showCamera\nexit");

test("prepare holds a package's build in the Worker and returns its token and metadata, never the plan", async () => {
  await withClient(
    PLAYER_WORKER,
    async (client) => {
      const reply = await client.request("prepare", packageOf(SOURCE_BUILD));
      const result = prepared(reply);
      assert.equal(result.kind, "prepared");
      if (result.kind !== "prepared") return;
      assert.equal(result.plan, "p1");
      // A package's title and author are its published script's, which the page reads (`player-published-script`).
      assert.equal(result.identity, null);
      assert.deepEqual(result.metadata.files, ["main.tease"]);
      assert.deepEqual(result.metadata.stageImages, ["a.png"]);
      // The main realm's own reading of the same plan, which the Worker reports instead of sending the plan.
      assert.deepEqual(
        result.metadata.randomSites,
        listRandomSites(compilePlayerProject(SOURCE).plan!),
      );
      assert.deepEqual(
        [result.metadata.locks, result.metadata.encrypts, result.metadata.camera],
        [false, false, false],
      );
      // A photo-capture instruction only in a function of a second file is the plan's too.
      const photo = prepared(await client.request("prepare", packageOf(PHOTO_BUILD)));
      assert.equal(photo.kind === "prepared" && photo.metadata.camera, true);
      // A camera-view instruction alone too.
      const view = prepared(await client.request("prepare", packageOf(VIEW_BUILD)));
      assert.equal(view.kind === "prepared" && view.metadata.camera, true);
      for (const key of ["instructions", "functions", "storageTypes"])
        assert.ok(!keys(reply).has(key), key);
    },
    [SOURCE_BUILD, PHOTO_BUILD, VIEW_BUILD],
  );
});

test("prepare loads a build's plan through the owned loader, with the complete diagnostics of an invalid plan", async () => {
  const plan = compilePlayerProject(SOURCE).plan!;
  const broken = JSON.stringify({ ...plan, version: -1, extra: true });
  // Builds whose plan is invalid, or no JSON: the host reads the plan before the build's table and module.
  const invalidBuild = { ...SOURCE_BUILD, plan: broken };
  const unreadableBuild = { ...SOURCE_BUILD, plan: "{" };
  await withClient(
    PLAYER_WORKER,
    async (client) => {
      // EVIDENCE: fixture: prepare's result is a PrepareResult (player-ops.ts).
      const invalid = await prepare(client, packageOf(invalidBuild));
      assert.deepEqual(invalid, {
        kind: "invalid",
        errors: validateInstructionPlan(JSON.parse(broken)).errors,
      });
      // EVIDENCE: fixture: prepare's result is a PrepareResult (player-ops.ts).
      const unreadable = await prepare(client, packageOf(unreadableBuild));
      assert.equal(unreadable.kind, "unreadable");
      assert.equal((await client.request("teardown", null)).result, null);
    },
    [invalidBuild, unreadableBuild],
  );
});

/** A refusal's code, from a request that must fail. */
async function refused(request: Promise<unknown>): Promise<string | null> {
  try {
    await request;
  } catch (error) {
    assert.ok(error instanceof BridgeRequestError);
    assert.equal(error.kind, "bridge");
    return error.code;
  }
  assert.fail("The request succeeded.");
}

test("a session op runs only from a revision the session accepts; release ends the session", async () => {
  await withClient(FIXTURE_WORKER, async (client) => {
    const started = await client.request("start", null);
    const session = started.session!;
    assert.equal(started.revision, 0);
    const add = (by: number, basis: number | null) =>
      client.request("add", { by }, { session, basis });
    assert.deepEqual(
      [(await add(1, 0)).result, await add(1, 0).catch(() => "refused")],
      [1, "refused"],
    );
    assert.equal(await refused(add(1, 0)), "basis");
    // An op that changes nothing publishes a revision but keeps earlier ones of the same state usable.
    assert.equal((await add(0, 1)).revision, 2);
    assert.equal((await add(2, 1)).result, 3);
    assert.equal(await refused(add(1, 99)), "basis");
    assert.equal(
      await refused(client.request("add", { by: "x" }, { session, basis: 3 })),
      "arguments",
    );
    assert.equal(await refused(client.request("start", null, { session })), "session");
    assert.equal(await refused(client.request("nothing", null)), "unknownOp");
    await client.request("release", null, { session, basis: null });
    assert.equal(await refused(add(1, 3)), "session");
  });
});

test("an op's error keeps its class, code, details and whether the session ended", async () => {
  await withClient(FIXTURE_WORKER, async (client) => {
    const session = (await client.request("start", null)).session!;
    const error = await client
      .request("fail", null, { session, basis: 0 })
      .catch((e: unknown) => e);
    assert.ok(error instanceof BridgeRequestError);
    assert.deepEqual(
      [error.name, error.kind, error.code, error.info, error.ended],
      ["RangeError", "engine", "TSX001", { path: "$.count" }, true],
    );
    assert.equal(await refused(client.request("add", { by: 1 }, { session, basis: 0 })), "session");
    const checkpoint = await client.request("checkpoint", null).catch((e: unknown) => e);
    assert.ok(checkpoint instanceof BridgeRequestError);
    assert.deepEqual(
      [checkpoint.name, checkpoint.code, checkpoint.info, checkpoint.ended],
      [
        "CheckpointError",
        "TSK001",
        { code: "TSK001", message: "Checkpoint snapshot is invalid.", path: "$.snapshot" },
        false,
      ],
    );
    const clone = await client.request("clone", null).catch((e: unknown) => e);
    assert.ok(clone instanceof BridgeRequestError);
    assert.deepEqual([clone.name, clone.kind], ["DataCloneError", "engine"]);
  });
});

test("a part of the Worker that fails to load, or loads without a function it needs, is a `worker` error, which no op's own throw is, whatever its name", async () => {
  const missing = new URL("./no-such-part.js", import.meta.url).href;
  const none = (args: unknown): args is null => args === null;
  const ops: BridgeOps = {
    part: {
      session: "none",
      checkArguments: none,
      run: () =>
        loadWorkerPart("part", (): Promise<{ run: () => void }> => import(missing), "run").then(
          () => ({ result: null }),
        ),
    },
    // As a stale or wrong asset served for the part: a module, without the function.
    bare: {
      session: "none",
      checkArguments: none,
      run: () =>
        loadWorkerPart("bare", async (): Promise<{ run?: () => void }> => ({}), "run").then(() => ({
          result: null,
        })),
    },
    // As a part whose evaluation throws a value with no text.
    opaque: {
      session: "none",
      checkArguments: none,
      run: () =>
        loadWorkerPart(
          "opaque",
          (): Promise<{ run: () => void }> => {
            throw Object.create(null);
          },
          "run",
        ).then(() => ({ result: null })),
    },
    // As a part whose evaluation throws an error whose message cannot be read, or whose details cannot cross.
    unreadable: {
      session: "none",
      checkArguments: none,
      run: () =>
        loadWorkerPart(
          "unreadable",
          async (): Promise<{ run: () => void }> => {
            throw Object.defineProperty(new Error("hidden"), "message", {
              get: () => {
                throw new Error("read");
              },
            });
          },
          "run",
        ).then(() => ({ result: null })),
    },
    uncloneable: {
      session: "none",
      checkArguments: none,
      run: () =>
        loadWorkerPart(
          "uncloneable",
          async (): Promise<{ run: () => void }> => {
            throw Object.assign(new Error("details"), { info: { detail() {} } });
          },
          "run",
        ).then(() => ({ result: null })),
    },
    // As a generated module's own throw, named as the Worker's failure is.
    named: {
      session: "none",
      checkArguments: none,
      run: () => {
        throw Object.assign(new Error("named"), { name: "WorkerPartFailure" });
      },
    },
    // As a generated module's own import, which fails after the part that loads it loaded.
    after: {
      session: "none",
      checkArguments: none,
      run: () =>
        loadWorkerPart("after", async () => ({ run: () => import(missing) }), "run")
          .then(({ run }) => run())
          .then(() => ({ result: null })),
    },
  };
  let toClient: (data: unknown) => void = () => {};
  let toHost: (data: unknown) => void = () => {};
  const clientPort: ClientPort = {
    post: (message) => queueMicrotask(() => toHost(structuredClone(message))),
    listen: (listener) => void (toClient = listener),
    onFailure: () => {},
    terminate: () => {},
  };
  const client = untypedClient(openBridge(clientPort, BUILD).client);
  startBridgeHost(
    {
      post: (message) => queueMicrotask(() => toClient(structuredClone(message))),
      listen: (listener) => void (toHost = listener),
    },
    ops,
    BUILD,
  );
  const failed = async (op: string) => {
    const error = await client.request(op, null).catch((e: unknown) => e);
    assert.ok(error instanceof BridgeRequestError, op);
    return [error.kind, error.name, error.message.replace(/\S*no-such-part\.js\S*/u, "<missing>")];
  };
  const expected = [
    ["part", "worker", "Error", /<missing>/u],
    ["bare", "worker", "TypeError", /^The Worker's part 'bare' has no function 'run'\.$/u],
    ["opaque", "worker", "Error", /^$/u],
    ["unreadable", "worker", "Error", /^$/u],
    ["uncloneable", "worker", "Error", /^details$/u],
    ["named", "engine", "WorkerPartFailure", /^named$/u],
    ["after", "engine", "Error", /<missing>/u],
  ] as const;
  for (const [op, kind, name, message] of expected) {
    const [shownKind, shownName, shownMessage] = await failed(op);
    assert.deepEqual([shownKind, shownName], [kind, name], op);
    assert.match(String(shownMessage), message, op);
  }
});

test("each `import()` written in the engine bridge's folder is the loader a `loadWorkerPart` call is given, but the entry's top-level `import(\"./engine-host.js\").catch(…)` and the `data:` template of `loadBuildSource`'s module parameter", () => {
  const folder = fileURLToPath(new URL("../../../player/engine-bridge/", import.meta.url));
  // The only `import()`s outside `loadWorkerPart` (#4984), each once, matched by syntax: the entry's top-level statement
  // with one `.catch` handler (the handler's body is not read), and a template in `loadBuildSource` of
  // `encodeURIComponent` of a name spelled as its third parameter (a shadowing binding is not resolved).
  const exempt: Readonly<Record<string, (call: ts.CallExpression) => boolean>> = {
    "engine.worker.ts": (call) => {
      const [argument] = call.arguments;
      const access = call.parent;
      const caught = access.parent;
      return (
        argument !== undefined &&
        ts.isStringLiteral(argument) &&
        argument.text === "./engine-host.js" &&
        ts.isPropertyAccessExpression(access) &&
        access.expression === call &&
        access.name.text === "catch" &&
        ts.isCallExpression(caught) &&
        caught.expression === access &&
        caught.arguments.length === 1 &&
        ts.isExpressionStatement(caught.parent) &&
        ts.isSourceFile(caught.parent.parent)
      );
    },
    "build-source.ts": (call) => {
      // The nearest function around the import is `loadBuildSource`, whose third parameter's spelling the template uses.
      let owner: ts.Node = call;
      while (!ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
      if (!ts.isFunctionDeclaration(owner) || owner.name?.text !== "loadBuildSource") return false;
      const [argument] = call.arguments;
      const text = owner.parameters[2]?.name;
      if (argument === undefined || !ts.isTemplateExpression(argument)) return false;
      if (text === undefined || !ts.isIdentifier(text)) return false;
      const [span, ...more] = argument.templateSpans;
      const encoded = span?.expression;
      const [encodedText] =
        encoded !== undefined && ts.isCallExpression(encoded) ? encoded.arguments : [];
      return (
        more.length === 0 &&
        argument.head.text.startsWith("data:text/javascript") &&
        encoded !== undefined &&
        ts.isCallExpression(encoded) &&
        ts.isIdentifier(encoded.expression) &&
        encoded.expression.text === "encodeURIComponent" &&
        encoded.arguments.length === 1 &&
        encodedText !== undefined &&
        ts.isIdentifier(encodedText) &&
        encodedText.text === text.text
      );
    },
  };
  const refused: string[] = [];
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(
    (name) => /\.[cm]?[jt]sx?$/u.test(name) && !/\.d\.[cm]?ts$/u.test(name),
  );
  for (const name of files) {
    const source = ts.createSourceFile(
      name,
      readFileSync(join(folder, name), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const at = (node: ts.Node) =>
      `${name}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    // The helper's name as this file imports it by a relative path from the folder's `worker-part.ts`; any other
    // declaration of that name is refused.
    let helper: string | null = null;
    for (const statement of source.statements)
      if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text.startsWith(".") &&
        posix.join(posix.dirname(name.replaceAll("\\", "/")), statement.moduleSpecifier.text) ===
          "worker-part.js" &&
        statement.importClause?.namedBindings !== undefined &&
        ts.isNamedImports(statement.importClause.namedBindings)
      )
        for (const element of statement.importClause.namedBindings.elements)
          if ((element.propertyName ?? element.name).text === "loadWorkerPart")
            helper = element.name.text;
    let exempted = false;
    const visit = (node: ts.Node): void => {
      const { parent } = node;
      if (
        helper !== null &&
        ts.isIdentifier(node) &&
        node.text === helper &&
        (ts.isVariableDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isBindingElement(parent) ||
          ts.isFunctionDeclaration(parent) ||
          ts.isFunctionExpression(parent) ||
          ts.isClassDeclaration(parent)) &&
        parent.name === node
      )
        refused.push(`${at(node)} declares ${helper}`);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const loader = node.parent;
        const call = loader.parent;
        const loaded =
          helper !== null &&
          ts.isArrowFunction(loader) &&
          loader.body === node &&
          ts.isCallExpression(call) &&
          ts.isIdentifier(call.expression) &&
          call.expression.text === helper &&
          call.arguments[1] === loader;
        const role = Object.hasOwn(exempt, name) ? exempt[name] : undefined;
        if (!loaded) {
          if (!exempted && role !== undefined && role(node)) exempted = true;
          else refused.push(at(node));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.ok(
    files.includes("player-ops.ts") && files.includes("ops/debug-form.ts"),
    "the walk reads the folder",
  );
  assert.deepEqual(refused, []);
});

test("requests for one session go one at a time, and a section holds its session for its whole chain", async () => {
  await withClient(FIXTURE_WORKER, async (client) => {
    const order: string[] = [];
    const slow = client.request("slow", 40).then(() => order.push("slow"));
    const quick = client.request("slow", 1).then(() => order.push("quick"));
    await Promise.all([slow, quick]);
    assert.deepEqual(order, ["slow", "quick"]);

    const session = (await client.request("start", null)).session!;
    const seen: unknown[] = [];
    const section = client.section(session, clockTicket(), async (send) => {
      seen.push((await send("add", { by: 1 }, 0)).result);
      await new Promise((resolve) => setTimeout(resolve, 20));
      seen.push((await send("add", { by: 1 }, 1)).result);
    });
    const later = client
      .request("add", { by: 10 }, { session, basis: 2 })
      .then((reply) => seen.push(reply.result));
    await Promise.all([section, later]);
    assert.deepEqual(seen, [1, 2, 12]);
  });
});

/** A port that keeps what the client posts, decoded, and answers nothing until the test replies. */
function heldPort() {
  const posted: { readonly id: number; readonly op: string }[] = [];
  let toClient: ((data: unknown) => void) | null = null;
  const port: ClientPort = {
    post: (message) => {
      // EVIDENCE: fixture: the client posts encoded requests, each with an ID and an op.
      const data = decodeMessage(structuredClone(message)) as {
        readonly id: number;
        readonly op: string;
      };
      posted.push({ id: data.id, op: data.op });
    },
    listen: (listener) => void (toClient = listener),
    onFailure: () => {},
    terminate: () => {},
  };
  const reply = (id: number) =>
    toClient?.({
      v: 1,
      kind: "reply",
      id,
      session: null,
      ok: true,
      revision: null,
      eventsThrough: null,
      result: null,
      view: null,
    });
  return { port, posted, reply };
}

test("post says before it returns that it did not post, on a lost client or with arguments that cannot cross", () => {
  const { port, posted } = heldPort();
  const { client } = openBridge(port, BUILD);
  const unclonable = untypedClient(client).post("historyTimeline", { history: () => 1 });
  assert.equal(unclonable.posted, false, "arguments that cannot cross");
  assert.deepEqual(posted, []);
  client.terminate();
  const lost = client.post("historyTimeline", { history: 1 });
  assert.equal(lost.posted, false);
  assert.ok(!lost.posted && lost.error instanceof BridgeLostError);
});

test("requests of no session are posted in the order made, none behind a reply; a session's wait for its replies", () => {
  const { port, posted, reply } = heldPort();
  const { client } = openBridge(port, BUILD);
  const raw = untypedClient(client);
  for (const each of [
    raw.request("planMetadata", { plan: "p1" }),
    raw.request("stepTime", { targetMs: 1 }, { session: "s1", basis: 0 }),
    raw.request("stepTime", { targetMs: 2 }, { session: "s1", basis: 0 }),
    raw.request("planMetadata", { plan: "p1" }),
    raw.request("captureKeep", { session: "s1", plan: null }, { after: "s1" }),
  ])
    void each.catch(() => {});
  // Consecutive posts, and posts and requests mixed, all while every earlier reply is withheld.
  for (const sent of [
    client.post("historyClose", { history: 1, by: "debugOff", owner: 0 }),
    client.post("historyTimeline", { history: 1 }),
  ])
    if (sent.posted) void sent.reply.catch(() => {});
  void raw.request("planMetadata", { plan: "p1" }).catch(() => {});
  const last = client.post("historyTimeline", { history: 2 });
  if (last.posted) void last.reply.catch(() => {});
  assert.deepEqual(
    posted.map((each) => each.op),
    [
      "planMetadata",
      "stepTime",
      "planMetadata",
      "historyClose",
      "historyTimeline",
      "planMetadata",
      "historyTimeline",
    ],
  );
  assert.deepEqual(
    posted.map((each) => each.id),
    posted.map((each) => each.id).toSorted((a, b) => a - b),
    "in the order made",
  );
  reply(posted[1]!.id);
  return new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
    assert.deepEqual(
      posted.slice(7).map((each) => each.op),
      ["stepTime"],
      "the session's next request, once its first has its reply",
    );
    client.terminate();
  });
});

/** Raw messages to and from a fixture worker, below the client, for envelopes a client never sends. */
async function rawExchange(messages: unknown[]): Promise<unknown[]> {
  const port = nodeWorkerPort(FIXTURE_WORKER, BUILD);
  const received: unknown[] = [];
  try {
    await new Promise<void>((resolve) => {
      port.listen((data) => {
        received.push(data);
        // The last message is always a well-formed request, so its reply ends the exchange.
        if (typeof data === "object" && data !== null && "id" in data && data.id === 99) resolve();
      });
      for (const message of messages) port.post(message);
    });
  } finally {
    port.terminate();
  }
  return received.slice(1);
}

test("the Worker refuses a wrong version, a malformed envelope and an old ID, and ignores a message without an ID or a malformed flat form", async () => {
  const request = (id: number, extra: Readonly<Record<string, unknown>> = {}) => ({
    v: BRIDGE_VERSION,
    kind: "request",
    id,
    session: null,
    basis: null,
    op: "slow",
    args: 0,
    ...extra,
  });
  const replies = await rawExchange([
    request(5, { v: 2 }),
    request(6, { extra: true }),
    { v: BRIDGE_VERSION, kind: "request" },
    request(10),
    request(10),
    // A flat form (`transport.ts`) is decoded first; a malformed one has no readable ID, so it is ignored.
    { v: BRIDGE_VERSION, kind: "nested", nodes: [request(11)], links: [] },
    { v: BRIDGE_VERSION, kind: "nested", nodes: [request(12)], links: [0, "id", 5] },
    request(99),
  ]);
  const codes = replies.map((reply) => {
    // EVIDENCE: fixture: every message after `ready` is a reply envelope (protocol.ts).
    const { id, ok, error } = reply as { id: number; ok: boolean; error?: { code: string } };
    return ok ? `${id} ok` : `${id} ${error!.code}`;
  });
  assert.deepEqual(codes, ["5 version", "6 envelope", "10 ok", "10 order", "11 ok", "99 ok"]);
});

test("a lost Worker fails its pending requests and every later one; nothing is retried", async () => {
  // The real Worker, the client's posts to it counted by op.
  const connect = async () => {
    const worker = nodeWorkerPort(FIXTURE_WORKER, BUILD);
    const posted: unknown[] = [];
    const port: ClientPort = {
      ...worker,
      post: (message) => {
        posted.push(message);
        worker.post(message);
      },
    };
    const client = untypedClient(await connectBridge(port, BUILD));
    const losses: BridgeLostError[] = [];
    client.onLoss((error) => losses.push(error));
    const ops = () =>
      posted.map((message) =>
        typeof message === "object" && message !== null && "op" in message ? message.op : message,
      );
    return { client, losses, ops };
  };
  // The only post is the first `exit`.
  const { client, losses, ops } = await connect();
  await assert.rejects(client.request("exit", null), BridgeLostError);
  await assert.rejects(client.request("slow", 0), BridgeLostError);
  // Every later request by each route: a session's, a section's, a read after a session, and a halt.
  await assert.rejects(
    client.request("add", { by: 1 }, { session: "s", basis: 0 }),
    BridgeLostError,
  );
  await assert.rejects(
    client.section("s", clockTicket(), (send) => send("add", { by: 1 }, 0)),
    BridgeLostError,
  );
  await assert.rejects(client.request("slow", 0, { after: "s" }), BridgeLostError);
  await assert.rejects(client.signal("halt", null, "s"), BridgeLostError);
  assert.equal(losses.length, 1);
  assert.deepEqual(ops(), ["exit"]);
  // A real session's `add`, pending beside `exit` at the loss, fails too and is posted once.
  const second = await connect();
  const session = (await second.client.request("start", null)).session!;
  const exit = second.client.request("exit", null);
  const add = second.client.request("add", { by: 1 }, { session, basis: 0 });
  await assert.rejects(exit, BridgeLostError);
  await assert.rejects(add, BridgeLostError);
  assert.equal(second.losses.length, 1);
  assert.deepEqual(second.ops(), ["start", "exit", "add"]);
});

test("an intentional terminate fails pending and later requests but reports no loss", async () => {
  const client = await connectUntyped(FIXTURE_WORKER);
  const losses: BridgeLostError[] = [];
  client.onLoss((error) => losses.push(error));
  const pending = client.request("slow", 0);
  client.terminate();
  await assert.rejects(pending, BridgeLostError);
  await assert.rejects(client.request("slow", 0), BridgeLostError);
  client.onLoss((error) => losses.push(error));
  assert.equal(losses.length, 0);
});

test("the client names its oldest posted request without a reply, the next once that is answered, and none once the Worker ended", async (context) => {
  // A port the test answers by hand, in any order.
  const posted: { readonly id: number; readonly op: string }[] = [];
  let deliver: (data: unknown) => void = () => {};
  const port: ClientPort = {
    post: (message) => {
      // EVIDENCE: fixture: the client posts its request envelopes unflattened at this depth.
      posted.push(message as { readonly id: number; readonly op: string });
    },
    listen: (listener) => void (deliver = listener),
    onFailure: () => {},
    terminate: () => {},
  };
  const { client: typed, ready } = openBridge(port, BUILD);
  deliver({ v: BRIDGE_VERSION, kind: "ready", build: BUILD });
  await ready;
  const client = untypedClient(typed);
  const reply = (op: string) => {
    const { id } = posted.find((request) => request.op === op)!;
    deliver({
      v: BRIDGE_VERSION,
      kind: "reply",
      id,
      session: null,
      ok: true,
      revision: null,
      eventsThrough: null,
      result: null,
      view: null,
    });
  };
  const seen: (string | null)[] = [];
  typed.watchUnanswered((oldest) =>
    seen.push(oldest === null ? null : `${oldest.op}:${oldest.session ?? "-"}`),
  );
  // An observer that throws at every change is reported, and no reply or loss waits on it.
  const reported: unknown[] = [];
  const log = console.error;
  console.error = (...args: unknown[]) => void reported.push(args[0]);
  context.after(() => void (console.error = log));
  let calls = 0;
  typed.watchUnanswered(() => {
    if (calls++ > 0) throw new Error("observer fault");
  });
  const first = client.request("first", null);
  const second = client.request("second", null, { session: "s1" });
  // A halt is answered on receipt, ahead of the request before it.
  const halt = typed.signal("halt", null, "s1");
  reply("halt");
  await halt;
  reply("first");
  await first;
  const third = client.request("third", null);
  reply("second");
  await second;
  typed.terminate();
  await assert.rejects(third, BridgeLostError);
  assert.deepEqual(seen, [null, "first:-", "second:s1", "third:-", null]);
  assert.equal(reported.length, 4);
});

test("a lost Worker's error names the request unanswered since it became the oldest, the last reply of any kind, and the last that published a session", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: 0 });
  const posted: { readonly id: number; readonly op: string }[] = [];
  let deliver: (data: unknown) => void = () => {};
  let failWorker: (reason: unknown) => void = () => {};
  const port: ClientPort = {
    post: (message) => {
      // EVIDENCE: fixture: the client posts its request envelopes unflattened at this depth.
      posted.push(message as { readonly id: number; readonly op: string });
    },
    listen: (listener) => void (deliver = listener),
    onFailure: (listener) => void (failWorker = listener),
    terminate: () => {},
  };
  const { client: typed, ready } = openBridge(port, BUILD);
  deliver({ v: BRIDGE_VERSION, kind: "ready", build: BUILD });
  await ready;
  const client = untypedClient(typed);
  const id = (op: string) => posted.find((request) => request.op === op)!.id;
  const at = (ms: number) => context.mock.timers.setTime(ms);
  at(1000);
  const published = client.request("published", null, { session: "s1" });
  at(2000);
  deliver({
    v: BRIDGE_VERSION,
    kind: "reply",
    id: id("published"),
    session: "s1",
    ok: true,
    revision: 7,
    eventsThrough: null,
    result: null,
    view: null,
  });
  await published;
  at(2500);
  const refused = client.request("refused", null);
  at(3000);
  const stuck = client.request("stuck", null);
  at(3500);
  deliver({
    v: BRIDGE_VERSION,
    kind: "reply",
    id: id("refused"),
    session: null,
    ok: false,
    error: { kind: "bridge", class: "Error", code: null, message: "refused", ended: false },
  });
  await assert.rejects(refused);
  // An answer of no session is an answer, and publishes nothing.
  at(3600);
  const plain = client.request("plain", null);
  at(3700);
  deliver({
    v: BRIDGE_VERSION,
    kind: "reply",
    id: id("plain"),
    session: null,
    ok: true,
    revision: null,
    eventsThrough: null,
    result: null,
    view: null,
  });
  await plain;
  at(4000);
  const later = client.request("later", null);
  at(8000);
  failWorker(new Error("gone"));
  await assert.rejects(later, BridgeLostError);
  const lost = await stuck.then(
    () => assert.fail("the stuck request was answered"),
    (error: unknown) => error,
  );
  assert.ok(lost instanceof BridgeLostError);
  assert.deepEqual(lost.facts, {
    at: 8000,
    unanswered: { op: "stuck", since: 3500 },
    lastAnswer: 3700,
    lastPublication: { session: "s1", revision: 7, at: 2000 },
  });
});

/**
 * Runs `before`, loads the browser Worker's host in a child as a dedicated Worker's global scope, runs `after`, and gives
 * what the child wrote.
 */
function hostChild(before: readonly string[], after: readonly string[]): string {
  const url = new URL("../../player/engine-bridge/engine-host.js", import.meta.url).href;
  const script = [
    ...before,
    "globalThis.postMessage = () => {};",
    "globalThis.addEventListener = () => {};",
    `await import(${JSON.stringify(url)});`,
    ...after,
  ].join("\n");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    cwd: fileURLToPath(new URL(".", import.meta.url)),
  });
  assert.equal(child.status, 0, child.stderr);
  return child.stdout;
}

test("the browser Worker's host loads no compiler or language-tooling module until a source is prepared", () => {
  const written = hostChild(
    [
      'import { registerHooks } from "node:module";',
      "const loaded = new Set();",
      "registerHooks({ resolve(specifier, context, next) { const result = next(specifier, context); loaded.add(result.url); return result; } });",
    ],
    ["process.stdout.write(JSON.stringify([...loaded]));"],
  );
  // EVIDENCE: fixture: the child script writes the JSON of a list of URLs.
  const loaded = JSON.parse(written) as string[];
  assert.ok(loaded.some((module) => module.endsWith("/dist/src/plan/load.js")));
  // The adapter runs the sessions there, on the playback entry: no compiler comes with it.
  assert.ok(loaded.some((module) => module.endsWith("/dist/player/runtime/runtime-adapter.js")));
  const authoring =
    /\/dist\/src\/(index|compiler|parser|lexer|semantic|type-checker|language-tooling|source-debug-sidecar|static-types|ast-validation)(\.js$|\/)|\/dist\/src\/(type-inference|editor)\/|\/dist\/player\/runtime\/(compile-project|script-identity)\.js$/;
  assert.deepEqual(
    loaded.filter((module) => authoring.test(module)),
    [],
  );
});

test("the browser Worker's host deletes at its start the rewind history databases pages left, and no other", () => {
  const leftover = "teasescript-debug-history-12345678-1234-1234-1234-123456789abc";
  const names = [leftover, "teasescript-debug-history-other", "unrelated"];
  const written = hostChild(
    [
      "const deleted = [];",
      "globalThis.indexedDB = {",
      `  databases: async () => ${JSON.stringify(names.map((name) => ({ name })))},`,
      "  deleteDatabase(name) { deleted.push(name); const request = {}; queueMicrotask(() => request.onsuccess()); return request; },",
      "};",
    ],
    [
      "await new Promise((resolve) => setImmediate(resolve));",
      "process.stdout.write(JSON.stringify(deleted));",
    ],
  );
  assert.deepEqual(JSON.parse(written), [leftover]);
});

/** An event a fake Worker dispatches: a message's data, or an error's message. */
interface WorkerEvent {
  readonly data?: unknown;
  readonly message?: string;
}

/**
 * A browser `Worker` for `browser-client.ts`, installed as the global for one test: it records how it was constructed,
 * what was posted and whether it was terminated, and dispatches the events a test gives it. `fail` makes its
 * constructor throw, as a browser does for a blocked or opaque-origin script.
 */
function fakeWorkers(context: import("node:test").TestContext, fail: Error | null = null) {
  const made: {
    url: URL;
    options: unknown;
    terminated: boolean;
    emit(type: "message" | "error" | "messageerror", event: WorkerEvent): void;
  }[] = [];
  class FakeWorker {
    readonly #listeners = new Map<string, ((event: WorkerEvent) => void)[]>();
    readonly #made: (typeof made)[number];
    constructor(url: URL, options: unknown) {
      if (fail !== null) throw fail;
      this.#made = {
        url,
        options,
        terminated: false,
        emit: (type, event) => {
          for (const listener of this.#listeners.get(type) ?? []) listener(event);
        },
      };
      made.push(this.#made);
    }
    postMessage() {}
    addEventListener(type: string, listener: (event: WorkerEvent) => void) {
      this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
    }
    terminate() {
      this.#made.terminated = true;
    }
  }
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: FakeWorker });
  context.after(() => Reflect.deleteProperty(globalThis, "Worker"));
  return made;
}

const ready = (build: BuildIdentity = playerBuildIdentity) => ({
  data: { v: BRIDGE_VERSION, kind: "ready", build },
});

test("the page starts the engine's module Worker and has its bridge once a ready of this build arrives", async (context) => {
  const made = fakeWorkers(context);
  const opening = openEngineWorker();
  assert.equal(made.length, 1);
  assert.ok(
    made[0]!.url.href.endsWith("/player/engine-bridge/engine.worker.ts"),
    made[0]!.url.href,
  );
  assert.deepEqual(made[0]!.options, { type: "module" });
  made[0]!.emit("message", ready());
  assert.ok((await opening) instanceof PlayerBridge);
  assert.equal(made[0]!.terminated, false);
});

test("a Worker that cannot start is the page's startup failure, with the browser's message", async (context) => {
  const failure = (message: string) => ({
    name: "BridgeStartupError",
    message: `The engine Worker failed: ${message}`,
  });
  // The constructor throws.
  fakeWorkers(context, new Error("Failed to construct 'Worker': access denied"));
  await assert.rejects(openEngineWorker(), (error: unknown) => {
    assert.ok(error instanceof BridgeStartupError);
    assert.deepEqual(
      { name: error.name, message: error.message },
      failure("Failed to construct 'Worker': access denied"),
    );
    return true;
  });
  // Its events before `ready`: an error with the browser's message, one without (a script that did not load), a message
  // it could not receive, and a ready of another build. Each ends the Worker.
  const cases: readonly [
    type: "error" | "messageerror" | "message",
    event: WorkerEvent,
    message: string,
  ][] = [
    [
      "error",
      { message: "Uncaught SyntaxError: Unexpected token" },
      "The engine Worker failed: Uncaught SyntaxError: Unexpected token",
    ],
    ["error", {}, "The engine Worker failed: its script could not be loaded or run"],
    ["messageerror", {}, "The engine Worker failed: it sent a message the page cannot receive"],
    [
      "message",
      ready({ ...playerBuildIdentity, commit: "another" }),
      "The engine Worker belongs to another build of the Playroom.",
    ],
  ];
  for (const [type, event, message] of cases) {
    const made = fakeWorkers(context);
    const opening = openEngineWorker();
    made[0]!.emit(type, event);
    await assert.rejects(opening, (error: unknown) => {
      assert.ok(error instanceof BridgeStartupError, `${type}: ${String(error)}`);
      assert.equal(error.message, message);
      return true;
    });
    assert.equal(made[0]!.terminated, true, type);
  }
});

test("after ready, the Worker's error is the bridge's loss", async (context) => {
  const made = fakeWorkers(context);
  const opening = openEngineWorker();
  made[0]!.emit("message", ready());
  const bridge = await opening;
  const lost = new Promise<BridgeLostError>((resolve) => bridge.client.onLoss(resolve));
  made[0]!.emit("error", { message: "Uncaught RangeError: Maximum call stack size exceeded" });
  const error = await lost;
  assert.ok(error instanceof BridgeLostError);
  assert.match(error.message, /Maximum call stack size exceeded/u);
  assert.equal(made[0]!.terminated, true);
});
