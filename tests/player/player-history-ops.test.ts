import assert from "node:assert/strict";
import test from "node:test";

import { BridgeRequestError } from "../../player/engine-bridge/client.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import {
  buildLoader,
  generatedBuildOf,
  preparedBuild,
} from "../helpers/player/generated-builds.js";

/*
 * Debug's rewind ops, whose senders the Playroom's kept Debug presentation has: the host checks their arguments and
 * refuses their requests by name (`ops/history.ts`).
 */

const START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };

test("each history op answers its refusal by name once the host admits the request, for a session and for none", async () => {
  const build = generatedBuildOf('let answer = askText "Ready?"\nexit');
  const bridge = await inProcessBridge(undefined, buildLoader(build));
  const client = untypedClient(bridge.client);
  const session = await bridge.start(await preparedBuild(bridge, build), START, false);
  const named = (op: string) => (error: unknown) =>
    error instanceof BridgeRequestError &&
    error.kind === "engine" &&
    error.name === "GeneratedSessionRefused" &&
    error.message === `A session of generated code has no '${op}' in the Playroom yet.` &&
    !error.ended;
  // Each op is of no session: a request with no session envelope reaches its refusal, not the dispatch's. The three
  // that name a session in their arguments are sent naming the session and naming none held.
  const requests = [
    ...[session.id, "nobody"].flatMap((held) => [
      ["captureStorage", { session: held }] as const,
      ["historyRenew", { intent: 1, owner: 0, session: held, closes: [] }] as const,
      ["rewindBack", { history: 1, point: 1, live: held, events: [] }] as const,
    ]),
    ["historyClose", { history: 1, by: "debugOff", owner: 0 }],
    ["historyTimeline", { history: 1 }],
    ["rewindForward", { history: 1, events: [] }],
    ["rewindCommit", { history: 1, step: 1 }],
    ["rewindDrop", { history: 1, step: 1 }],
    ["rewindReturn", { history: 1 }],
    ["rewindAdopt", { history: 1, phase: "begin" }],
  ] as const;
  for (const [op, args] of requests)
    await assert.rejects(client.request(op, args), named(op), `${op} ${JSON.stringify(args)}`);
  // Nothing changed the session.
  assert.equal(bridge.latest(session)!.state.status, "waiting");
});

test("malformed history arguments are refused", async () => {
  const bridge = await inProcessBridge();
  for (const [name, args] of [
    ["historyRenew", { intent: 0, owner: 0, session: null, closes: [] }],
    ["historyRenew", { intent: 1, owner: 0, session: null, closes: [], more: true }],
    ["historyRenew", { intent: 1, owner: -1, session: null, closes: [] }],
    [
      "historyRenew",
      { intent: 1, owner: 0, session: null, closes: [{ history: 1, by: "disposal" }] },
    ],
    ["historyClose", { history: 1, by: "later", owner: 0 }],
    ["historyClose", { history: 1, by: "debugOff" }],
    ["rewindAdopt", { history: 1, phase: "begin", succeeded: true }],
    ["rewindBack", { history: 1, point: 1, live: 3, events: [] }],
    [
      "rewindBack",
      {
        history: 1,
        point: 1,
        live: "s1",
        events: [{ kind: "unrecognized-event", sequence: "not-a-number" }],
      },
    ],
    ["rewindForward", { history: 1, events: [{ kind: "unrecognized-event", sequence: 1 }] }],
    ["captureStorage", { session: 1 }],
    ["captureStorage", { session: "s1", more: true }],
    ["historyTimeline", { history: "1" }],
    ["rewindCommit", { history: 1 }],
    ["rewindDrop", { history: 1, step: -1 }],
    ["rewindReturn", { history: 1, more: true }],
  ] as const)
    await assert.rejects(
      untypedClient(bridge.client).request(name, args),
      /Malformed arguments/u,
      name,
    );
});
