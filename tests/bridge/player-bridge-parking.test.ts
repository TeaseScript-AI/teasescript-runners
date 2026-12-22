// Debug's rewind's parking of the live connection (`BridgeClient.park`, `PARKED_OPS`; #3040 ruling 83880): what it
// refuses is refused as it is asked, unsent, and posts again once the parking is released.

import assert from "node:assert/strict";
import test from "node:test";

import {
  BridgeRequestError,
  openBridge,
  type ClientPort,
} from "../../player/engine-bridge/client.js";
import type { BuildIdentity } from "../../player/engine-bridge/protocol.js";
import { decodeMessage } from "../../player/engine-bridge/transport.js";
import { clockTicket } from "../helpers/clock-ticket.js";
import { untypedClient } from "../helpers/bridge/untyped.js";

const BUILD: BuildIdentity = { commit: "c0ffee", dirty: false, mode: "test", appVersion: "1" };

/** A port that records the op of each message the client posts, and answers none. */
function recordingPort() {
  const posted: string[] = [];
  const port: ClientPort = {
    post: (message) => {
      // EVIDENCE: fixture: the client posts encoded requests, each with an op.
      posted.push((decodeMessage(structuredClone(message)) as { readonly op: string }).op);
    },
    listen: () => {},
    onFailure: () => {},
    terminate: () => {},
  };
  return { port, posted };
}

/** The code `request` was refused with, or "sent" where it is still waiting for a reply the port never gives. */
async function refusal(request: Promise<unknown>): Promise<string | null> {
  const error: unknown = await Promise.race([
    request.then(
      () => assert.fail("The request succeeded."),
      (reason: unknown) => reason,
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve("sent"), 100)),
  ]);
  if (error === "sent") return error;
  assert.ok(error instanceof BridgeRequestError);
  return error.code;
}

test("a parked client refuses a request PARKED_OPS refuses and any section, unsent, until its release", async () => {
  const { port, posted } = recordingPort();
  const { client } = openBridge(port, BUILD);
  const raw = untypedClient(client);
  const parking = client.park();
  const choice = () => raw.request("selectChoice", { actionId: 1, optionId: 1 }, { session: "s1" });
  assert.equal(await refusal(choice()), "parked");
  assert.equal(await refusal(client.section("s1", clockTicket(), async () => null)), "parked");
  void raw.request("dropCatchUp", {}, { session: "s2" }).catch(() => {});
  assert.deepEqual(posted, ["dropCatchUp"], "only what the list lets through");
  parking.release();
  void choice().catch(() => {});
  await Promise.resolve();
  assert.deepEqual(posted, ["dropCatchUp", "selectChoice"]);
  client.terminate();
});

test("a closed parking refuses every op but a resource release, and settles once nothing posted waits", async () => {
  const { port, posted } = recordingPort();
  const { client } = openBridge(port, BUILD);
  const raw = untypedClient(client);
  const parking = client.park();
  void raw.request("planMetadata", { plan: "p1" }).catch(() => {});
  assert.equal(client.idle(), false, "a read waits for its reply");
  let closed = false;
  void parking.close().then(() => (closed = true));
  assert.equal(await refusal(raw.request("planMetadata", { plan: "p1" })), "parked");
  void raw.request("release", { session: "s1" }).catch(() => {});
  assert.deepEqual(posted, ["planMetadata", "release"], "a resource release still posts");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(closed, false, "the read posted before has no reply yet");
  // The port answers nothing: the Worker's end settles what waits.
  client.terminate();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(closed, true);
});
