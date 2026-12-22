import assert from "node:assert/strict";
import test from "node:test";

import type { RecordingCaptureReply } from "../../player/engine-bridge/session-protocol.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { useFailureRecording } from "../../player/vue/src/session/activation/useFailureRecording.js";
import { coverageGaps, product, type Coordinates } from "../helpers/family-coverage.js";

/*
 * The failure recording family of the debug export from the host (`session/activation/useFailureRecording.ts`): the recording up to a Playroom error, captured
 * under a ticket as the stop is sent. The domain: the capture's settlement × what comes before it settles. Each case
 * checks, apart: the first-error rule (a later stop captures nothing more), the ticket the export selects, and that every
 * ticket a retired or later capture got is released.
 */

const SETTLEMENTS = ["captured", "stale", "rejected", "lost"] as const;
const BEFORE = ["nothing", "secondStop", "start", "disposal"] as const;
type Settlement = (typeof SETTLEMENTS)[number];
type Before = (typeof BEFORE)[number];

/** A bridge whose `captureRecording` reads wait until the case settles them, and which records its releases. */
function fakeBridge() {
  const reads: { readonly settle: (reply: RecordingCaptureReply | Error) => void }[] = [];
  const released: string[] = [];
  const bridge = {
    read: (_session: PlayerSession, op: string) => {
      assert.equal(op, "captureRecording");
      return new Promise<RecordingCaptureReply>((resolve, reject) =>
        reads.push({
          settle: (reply) => (reply instanceof Error ? reject(reply) : resolve(reply)),
        }),
      );
    },
    releaseRecording: async (ticket: string) => void released.push(ticket),
  };
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- EVIDENCE: fixture: the owner calls only `read` and `releaseRecording` of a bridge, which this fake has.
  const typed = bridge as unknown as PlayerBridge;
  return { bridge: typed, reads, released };
}

/** The reply each settlement gives the capture with ticket `ticket`. */
function replyOf(settlement: Settlement, ticket: string): RecordingCaptureReply | Error {
  switch (settlement) {
    case "captured":
      return { kind: "captured", ticket, epoch: 1, end: "live", complete: true };
    case "stale":
      return { kind: "stale" };
    case "rejected":
      return new Error("The host holds no such session.");
    case "lost":
      return Object.assign(new Error("The engine Worker failed."), { name: "BridgeLostError" });
  }
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

interface Outcome {
  readonly captures: number;
  readonly ticket: string | null;
  readonly released: readonly string[];
}

async function runCase(settlement: Settlement, before: Before): Promise<Outcome> {
  const { bridge, reads, released } = fakeBridge();
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- EVIDENCE: fixture: the owner reads only a stopped session's `connection`.
  const stopped = { connection: bridge } as unknown as PlayerSession;
  const owner = useFailureRecording();
  owner.stopped(stopped);
  if (before === "secondStop") owner.stopped(stopped);
  else if (before === "start" || before === "disposal") owner.retire();
  reads[0]!.settle(replyOf(settlement, "r1"));
  await turn();
  return { captures: reads.length, ticket: await ticketOf(owner), released: [...released] };
}

/** The ticket a debug export of the activation selects (`selection`), or `null`. */
async function ticketOf(owner: ReturnType<typeof useFailureRecording>): Promise<string | null> {
  const selected = await owner.selection();
  return typeof selected === "object" ? selected.ticket : null;
}

/** What each case must give, from its coordinates alone. */
function expected(settlement: Settlement, before: Before): Outcome {
  const retired = before === "start" || before === "disposal";
  const captured = settlement === "captured";
  return {
    // The first stop's capture is the only one: a second stop captures nothing more.
    captures: 1,
    // A retired activation keeps nothing; its late success is released as it arrives.
    ticket: captured && !retired ? "r1" : null,
    released: captured && retired ? ["r1"] : [],
  };
}

test("the failure recording latches its first capture, and a late or retired one is released", async () => {
  const cases = product({ settlement: [...SETTLEMENTS], before: [...BEFORE] });
  const observed: Coordinates[] = [];
  for (const coordinates of cases) {
    // EVIDENCE: invariant: `product` gives the declared domains' values.
    const settlement = coordinates.settlement as Settlement;
    // EVIDENCE: invariant: as above.
    const before = coordinates.before as Before;
    assert.deepEqual(
      await runCase(settlement, before),
      expected(settlement, before),
      `${settlement} before ${before}`,
    );
    observed.push(coordinates);
  }
  assert.deepEqual(coverageGaps(cases, observed, { tuples: true }), []);
});

test("a retired activation's ticket is released, it captures nothing more, and the next activation's captures anew", async () => {
  const { bridge, reads, released } = fakeBridge();
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- EVIDENCE: fixture: the owner reads only a stopped session's `connection`.
  const stopped = { connection: bridge } as unknown as PlayerSession;
  const owner = useFailureRecording();
  owner.stopped(stopped);
  reads[0]!.settle(replyOf("captured", "r1"));
  await turn();
  assert.equal(await ticketOf(owner), "r1");
  owner.retire();
  assert.deepEqual(released, ["r1"]);
  assert.equal(await ticketOf(owner), null);
  // Retirement is terminal: a later stop of the retired activation captures nothing.
  owner.stopped(stopped);
  assert.equal(reads.length, 1);
  const next = useFailureRecording();
  next.stopped(stopped);
  reads[1]!.settle(replyOf("captured", "r2"));
  await turn();
  assert.equal(await ticketOf(next), "r2");
  assert.equal(await ticketOf(owner), null);
});
