import assert from "node:assert/strict";
import test from "node:test";

import { openBridge, type WireJournal } from "../../player/engine-bridge/client.js";
import { BRIDGE_VERSION, type BuildIdentity } from "../../player/engine-bridge/protocol.js";
import { untypedClient } from "../helpers/bridge/untyped.js";

// What Debug's recording hears of the wire (#3040, design report comment 64190): each request admitted to the port in
// the order it was posted, with whether it was, and each reply that settled a posted request, once decoded.
const BUILD: BuildIdentity = { commit: null, dirty: null, mode: null, appVersion: null };

async function wire(journal: WireJournal) {
  let deliver: (data: unknown) => void = () => {};
  const { client, ready } = openBridge(
    {
      post: (message) => {
        // A port that cannot carry a request: as a native clone refuses one.
        if (JSON.stringify(message).includes('"refuse":true')) throw new Error("DataCloneError");
      },
      listen: (listener) => void (deliver = listener),
      onFailure: () => {},
      terminate: () => {},
    },
    BUILD,
    journal,
  );
  deliver({ v: BRIDGE_VERSION, kind: "ready", build: BUILD });
  await ready;
  const answer = (id: number) =>
    deliver({
      v: BRIDGE_VERSION,
      kind: "reply",
      id,
      session: null,
      ok: true,
      revision: null,
      eventsThrough: null,
      result: id,
      view: null,
    });
  return { client: untypedClient(client), answer };
}

test("the journal hears each request in posting order, with whether it was posted, and each reply that settles one", async () => {
  const heard: string[] = [];
  const { client, answer } = await wire({
    requested: (id, message, posted) =>
      heard.push(
        `request ${id} ${posted} ${JSON.stringify(message)?.match(/"op":"(\w+)"/u)?.[1] ?? null}`,
      ),
    received: (reply) => {
      heard.push(`reply ${reply.id}`);
      return null;
    },
  });
  const first = client.request("echo", 1);
  const refused = await client.request("echo", { refuse: true }).catch((error: unknown) => error);
  answer(1);
  // A reply that settles no request is no receipt.
  answer(9);
  assert.equal((await first).result, 1);
  assert.ok(refused instanceof Error);
  assert.deepEqual(heard, ["request 1 true echo", "request 2 false echo", "reply 1"]);
});

test("a journal that throws changes nothing of the request or its reply", async () => {
  const { client, answer } = await wire({
    requested: () => {
      throw new Error("the journal failed");
    },
    received: () => {
      throw new Error("the journal failed");
    },
  });
  const original = console.error;
  console.error = () => {};
  try {
    const sent = client.request("echo", 1);
    answer(1);
    assert.equal((await sent).result, 1);
  } finally {
    console.error = original;
  }
});
