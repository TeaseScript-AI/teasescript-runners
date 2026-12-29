// A recording thinned at its budget (#3040 comment 81737), made through the bridge: every point still seeks to its exact
// witness, the rolling digest and a cut's units hold over the stubs, and where the log alone reaches the budget the
// recording stops once and keeps what it wrote.

import assert from "node:assert/strict";
import test from "node:test";

import { SeekRead } from "../../player/debug/seek.js";
import {
  verifyThrough,
  type HeldRecording,
} from "../../player/persistence/debug-recording/recording-database.js";
import { RecordingFacts } from "../../player/persistence/debug-recording/recording-facts.js";
import type { WireRow } from "../../player/persistence/debug-recording/recording-journal.js";
import {
  activePlayerRuntimeInteraction,
  playerRuntimeForeground,
} from "../../player/runtime/runtime-view.js";
import { textSha256 } from "../../src/text-hash.js";
import { BUILD, type Play, opOf, record, served } from "../helpers/bridge/debug-recordings.js";
import { answeringBridge } from "../helpers/bridge/untyped.js";

const BOUNDED = { timeout: 60_000 };

// Each answer adds 50 strings to the state, so the saves grow with the session and take most of the recording.
const SCRIPT = `let xs = []
let n = 0
while n < 40 {
    let answer = askChoice "Next", "Again"
    for i in 1..=50 {
        xs.add("xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")
    }
    n = n + 1
}
exit`;

const build = served(SCRIPT);

/** Answers every choice with its first option, witnessing each publication as the page shows it. */
async function answerAll({ live, started, shown, latest }: Play): Promise<void> {
  for (;;) {
    const at = latest();
    const foreground = playerRuntimeForeground(at);
    if (foreground?.kind !== "choose") return;
    await answeringBridge(live).request(started, "selectChoice", {
      actionId: activePlayerRuntimeInteraction(at.state)!.actionId,
      optionId: foreground.options[0]!.id,
      input: "button",
    });
    shown();
  }
}

const recorded = (budget: number) =>
  record(SCRIPT, answerAll, {
    everySave: true,
    loader: build.loader,
    release: build.release,
    budget,
  });

/** The seek of each witness in `rows`, from one read. */
async function sought(
  rows: readonly WireRow[],
  snapshot: Awaited<ReturnType<typeof recorded>>["snapshot"],
) {
  const start = rows.find((row) => opOf(row) === "start");
  assert.ok(start?.kind === "request");
  const read = new SeekRead(snapshot, { connection: "c1", id: start.id }, BUILD, build.loader);
  const kinds: string[] = [];
  for (const row of rows)
    if (row.kind === "witness") kinds.push((await read.seek(row.ordinal)).kind);
  return kinds;
}

test(
  "a recording thinned to a third of its size keeps every point, its first save and its digest",
  BOUNDED,
  async () => {
    const whole = await recorded(Infinity);
    const budget = Math.floor(whole.mostHeld / 3);
    const thin = await recorded(budget);
    const payloads = thin.rows.filter((row) => row.kind === "savePayload");
    const stubs = thin.rows.filter((row) => row.kind === "thinned");

    assert.equal(thin.stops, 0);
    assert.ok(thin.mostHeld <= budget, `${thin.mostHeld} > ${budget}`);
    assert.ok(stubs.length > 0);
    // The first save is whole, and every row of the whole recording is there, in the same order.
    assert.equal(thin.rows[thin.saves[0]!]?.kind, "savePayload");
    assert.equal(thin.rows.length, whole.rows.length);
    assert.equal(payloads.length + stubs.length, thin.saves.length);
    // The reader takes a save as an anchor only while it is whole.
    const facts = new RecordingFacts(thin.snapshot, BUILD);
    assert.equal(facts.fault, null);
    assert.deepEqual(
      facts.saves,
      thin.saves.filter((descriptor) => thin.rows[descriptor]?.kind === "savePayload"),
    );
    // Every point the whole recording finds is still found, at its exact witness: each of the 40 asks, not the end.
    const kinds = await sought(whole.rows, whole.snapshot);
    assert.deepEqual(kinds.slice(0, 40), Array(40).fill("found"));
    assert.deepEqual(await sought(thin.rows, thin.snapshot), kinds);
    // A cut through the last row gives the journal's digest and units over the stubs.
    const source: HeldRecording = {
      name: "recording",
      uuid: "u",
      head: { ordinal: thin.rows.length, ...thin.end, stopped: false },
      seed: textSha256(JSON.stringify(thin.snapshot.head)),
      rows: (from, through) => Promise.resolve(thin.snapshot.rows.slice(from - 1, through)),
      add: () => Promise.resolve(),
      release: () => Promise.resolve(),
      discard: () => Promise.resolve("released"),
    };
    const cut = { uuid: "u", ordinal: thin.rows.length, ...thin.end };
    assert.equal(await verifyThrough(source, cut), true);
    // A stub outside the digest that names another descriptor than the row before it is refused.
    const first = thin.rows.findIndex((row) => row.kind === "thinned");
    const altered = thin.rows.map((row, index) =>
      index === first && row.kind === "thinned" ? { ...row, descriptor: row.descriptor - 2 } : row,
    );
    const misnamed = {
      ...source,
      rows: (from: number, through: number) => Promise.resolve(altered.slice(from - 1, through)),
    };
    assert.equal(await verifyThrough(misnamed, cut), false);
  },
);

test(
  "where the log alone reaches the budget, the recording stops once and what it wrote stays readable",
  BOUNDED,
  async () => {
    const whole = await recorded(Infinity);
    const budget = Math.floor(whole.mostHeld / 20);
    const stopped = await recorded(budget);

    assert.equal(stopped.stops, 1);
    assert.ok(stopped.rows.length < whole.rows.length);
    assert.ok(stopped.mostHeld <= budget);
    assert.equal(new RecordingFacts(stopped.snapshot, BUILD).fault, null);
    // Every point it recorded is found, as in the whole recording.
    const kinds = await sought(stopped.rows, stopped.snapshot);
    assert.ok(kinds.length > 0);
    assert.deepEqual(kinds, (await sought(whole.rows, whole.snapshot)).slice(0, kinds.length));
  },
);
