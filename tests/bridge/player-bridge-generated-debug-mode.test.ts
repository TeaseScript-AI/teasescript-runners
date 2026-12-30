import assert from "node:assert/strict";
import baseTest from "node:test";

import { connectBridge } from "../../player/engine-bridge/client.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import type { PrepareResult } from "../../player/engine-bridge/player-ops.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { createInProcessBackend } from "../helpers/bridge/in-process.js";
import { VARIABLES_START } from "../helpers/bridge/generated-variables.js";
import { generatedBuildOf } from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Debug's switch on a session of generated code (#3027, step 2): `setDebugMode` through the bridge, and the script's
 * `debugMode` read where it runs, from source through the generated module. Each answer is stated by hand, as the
 * interpreter gave it at the same stops (the plan's deciding cases, probed on the interpreter before #1695 removed it).
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);

type Files = Readonly<Record<string, string>>;

/** What a play does: observe a scene time, set the switch, or keep and go on from the keep on a fresh connection. */
type Step = { readonly observe: number } | { readonly set: boolean } | "restore";

/** A generated connection over `files`, in-process or on a Node Worker, with the package's plan prepared. */
async function opened(files: Files, worker: boolean) {
  const build = generatedBuildOf({
    files: Object.entries(files).map(([path, source]) => ({ path, source })),
  });
  const bridge = worker
    ? new PlayerBridge(
        await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, { case: build }), BUILD),
      )
    : createInProcessBackend(BUILD, { packageBuild: async () => build });
  const reply = await bridge.client.request("prepare", { source: { kind: "package", id: "case" } });
  // EVIDENCE: validation: `prepare` replies from the same build with its result.
  const result = reply.result as PrepareResult;
  if (result.kind !== "prepared") assert.fail(`prepare gave ${result.kind}`);
  return { bridge, plan: result.plan };
}

/** The texts `session`'s messages say, in order. */
const said = (session: PlayerSession) =>
  session.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));

/**
 * Plays `files` started with `debugMode` from its Start through `steps`; a restore keeps the session and goes on from
 * the keep on a fresh connection of the same kind. Gives what the session said at the end.
 */
async function played(files: Files, steps: readonly Step[], debugMode = false, worker = false) {
  let { bridge, plan } = await opened(files, worker);
  const opens = [bridge];
  try {
    let session = await bridge.start(plan, { ...VARIABLES_START, debugMode }, false);
    for (const step of steps) {
      if (step === "restore") {
        const keep = await bridge.read(session, "captureKeep", { plan });
        if (keep.kind !== "captured") assert.fail(`the keep is ${keep.kind}`);
        ({ bridge, plan } = await opened(files, worker));
        opens.push(bridge);
        const planJson = (await bridge.client.request("planText", { plan })).result;
        const restored = await bridge.restoreKept(
          plan,
          // EVIDENCE: validation: `planText` replies with the held plan's text.
          planJson as string,
          keep.snapshotJson,
          session.events.slice(0, keep.eventsThrough),
          NO_MARKS,
        );
        if (typeof restored === "string") assert.fail(`the keep restored as ${restored}`);
        session = restored;
      } else if ("set" in step) {
        const outcome = await bridge.request(session, "setDebugMode", { on: step.set });
        assert.deepEqual(outcome, { kind: "set", enabled: step.set });
      } else await bridge.request(session, "observeTime", { atMs: step.observe, media: [] });
      session = bridge.latest(session)!;
    }
    return said(session);
  } finally {
    for (const open of opens) open.client.terminate();
  }
}

const main = (...lines: string[]): Files => ({ "main.tease": lines.join("\n") });
const LATER = ["function later {", "  wait 1 s", "  return debugMode", "}"];
const WITNESS = main(
  "let before = debugMode",
  "wait 1 s",
  'say "${before} ${debugMode}", instant',
  "exit",
);
const PAIR = main(
  ...LATER,
  "let pair = [debugMode, later()]",
  'say "${pair[0]} ${pair[1]}", instant',
  "exit",
);
const BLOCK_WAITS = main(
  "timer async 1 s {",
  '  say "block before ${debugMode}", instant',
  "  wait 1 s",
  '  say "block after ${debugMode}", instant',
  "}",
  "wait 3 s",
  'say "outer ${debugMode}", instant',
  "exit",
);

/** Each row: its files, its steps, the Start's `debugMode`, and what it says. */
const PLAYS: Readonly<
  Record<string, readonly [Files, readonly Step[], boolean, readonly string[]]>
> = {
  "a Start in Debug reads true, then what the switch set": [
    main(
      'say "start ${debugMode}", instant',
      "wait 1 s",
      'say "then ${debugMode}", instant',
      "exit",
    ),
    [{ set: false }, { observe: 1000 }],
    true,
    ["start true", "then false"],
  ],
  "a value read before the wait stays as read; a read after it gives the switch's": [
    WITNESS,
    [{ set: true }, { observe: 1000 }],
    false,
    ["false true"],
  ],
  "a timer's block reads the flag when it runs": [
    main(
      "timer async 1 s {",
      '  say "block ${debugMode}", instant',
      "}",
      "wait 2 s",
      'say "after ${debugMode}", instant',
      "exit",
    ),
    [{ set: true }, { observe: 1000 }, { observe: 2000 }],
    false,
    ["block true", "after true"],
  ],
  "a called file reads the flag, and its caller's value read before the call stays": [
    {
      "main.tease": [
        "let before = debugMode",
        'call "side.tease"',
        'say "caller ${before} ${debugMode}", instant',
        "exit",
      ].join("\n"),
      "side.tease": ["wait 1 s", 'say "callee ${debugMode}", instant', "end"].join("\n"),
    },
    [{ set: true }, { observe: 1000 }],
    false,
    ["callee true", "caller false true"],
  ],
};

for (const [name, [files, steps, debugMode, says]] of Object.entries(PLAYS))
  test(`debugMode on generated code: ${name}`, async () => {
    assert.deepEqual(await played(files, steps, debugMode), says);
  });

test("debugMode on generated code: the flag, and a value read before a wait, cross a keep restored on a fresh connection, in-process and on a Node Worker, mid-call and mid-block on the Worker", async () => {
  for (const worker of [false, true]) {
    const where = worker ? "on a Node Worker" : "in-process";
    assert.deepEqual(
      await played(WITNESS, [{ set: true }, "restore", { observe: 1000 }], false, worker),
      ["false true"],
      where,
    );
    // Kept during the waiting call, with the operand read before it, and in a running block that parked its caller:
    // on the Worker only, the plain keep above crossing both.
    if (!worker) continue;
    assert.deepEqual(
      await played(PAIR, [{ set: true }, "restore", { observe: 1000 }], false, worker),
      ["false true"],
      where,
    );
    assert.deepEqual(
      await played(
        BLOCK_WAITS,
        [
          { observe: 1000 },
          { set: true },
          "restore",
          { observe: 2000 },
          { observe: 3000 },
          { observe: 4000 },
        ],
        false,
        worker,
      ),
      ["block before false", "block after true", "outer true"],
      where,
    );
  }
});

test("the switch on generated code: the same value is set again, which changes no state, event or save but publishes", async () => {
  const { bridge, plan } = await opened(main("wait 1 s", "exit"), false);
  try {
    const session = await bridge.start(plan, VARIABLES_START, false);
    const kept = await bridge.read(session, "captureKeep", { plan });
    assert.deepEqual(await bridge.request(session, "setDebugMode", { on: false }), {
      kind: "set",
      enabled: false,
    });
    const after = bridge.latest(session)!;
    // As the interpreter's did: an outcome `set` publishes.
    assert.equal(after.revision, session.revision + 1);
    assert.deepEqual(after.state, session.state);
    assert.deepEqual(after.events, session.events);
    assert.deepEqual(await bridge.read(after, "captureKeep", { plan }), {
      ...kept,
      revision: after.revision,
    });
  } finally {
    bridge.client.terminate();
  }
});

test("the switch on generated code and a catch-up: set after the adoption, the caught-up block read the old value; set before it, the catch-up is dropped and the block reads the new", async () => {
  const files = main(
    "timer async 1 s {",
    '  say "block ${debugMode}", instant',
    "}",
    "wait 2 s",
    'say "after ${debugMode}", instant',
    "exit",
  );
  for (const adoptFirst of [true, false]) {
    const { bridge, plan } = await opened(files, false);
    try {
      const session = await bridge.start(plan, VARIABLES_START, false);
      await bridge.request(session, "beginCatchUp", { targetMs: 1000 });
      assert.equal(await bridge.request(session, "stepCatchUp", { budgetMs: 10_000 }), "done");
      if (!adoptFirst) await bridge.request(session, "setDebugMode", { on: true });
      assert.deepEqual(await bridge.request(bridge.latest(session)!, "adoptCatchUp", null), {
        adopted: adoptFirst,
      });
      if (adoptFirst) await bridge.request(bridge.latest(session)!, "setDebugMode", { on: true });
      await bridge.request(bridge.latest(session)!, "observeTime", { atMs: 2000, media: [] });
      assert.deepEqual(said(bridge.latest(session)!), [
        adoptFirst ? "block false" : "block true",
        "after true",
      ]);
    } finally {
      bridge.client.terminate();
    }
  }
});

test("the names a play in Debug found missing reach the page once each, in order, also those a catch-up found; none without Debug", async () => {
  const files = main(
    String.raw`let game = fromJson("{\"mood\": \"calm\"}", default: dict{})`,
    "timer async 1 s {",
    '  say "${game.contains("feeling")}", instant',
    "}",
    'say "${game["moood"] is string}", instant',
    "wait 2 s",
    'say game.get("level", default: "none"), instant',
    "exit",
  );
  for (const debugMode of [true, false]) {
    const { bridge, plan } = await opened(files, false);
    try {
      const session = await bridge.start(plan, { ...VARIABLES_START, debugMode }, false);
      const names = () =>
        bridge.latest(session)!.missingNames.map(({ line, name, near }) => [line, name, near]);
      const told = [
        [5, "moood", "mood"],
        [3, "feeling", null],
        [7, "level", null],
      ];
      assert.deepEqual(names(), debugMode ? told.slice(0, 1) : []);
      await bridge.request(session, "beginCatchUp", { targetMs: 1000 });
      assert.equal(await bridge.request(session, "stepCatchUp", { budgetMs: 10_000 }), "done");
      assert.deepEqual(await bridge.request(session, "adoptCatchUp", null), { adopted: true });
      assert.deepEqual(names(), debugMode ? told.slice(0, 2) : []);
      await bridge.request(bridge.latest(session)!, "observeTime", { atMs: 2000, media: [] });
      assert.deepEqual(names(), debugMode ? told : []);
    } finally {
      bridge.client.terminate();
    }
  }
});
