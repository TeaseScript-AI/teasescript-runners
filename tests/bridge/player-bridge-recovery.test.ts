// Recovery from one read of a recording (#3040 part 5a-1): the newest point a save's replay proves for the activation
// the page pins, the attempts after it, and the presentation shown for display only. Each case's expected answer comes
// from the script and the design reports.

import assert from "node:assert/strict";
import test from "node:test";

import { BridgeRequestError } from "../../player/engine-bridge/client.js";
import { isRecord } from "../../player/engine-bridge/argument-checks.js";
import { type SaveCapture, SaveSpacing } from "../../player/engine-bridge/save-spacing.js";
import type { HostSession } from "../../player/engine-bridge/worker-host.js";
import {
  replaySpan,
  startReplay,
  type ArtifactSource,
  type ReplayCandidate,
} from "../../player/debug/replay-host.js";
import { recover } from "../../player/debug/recovery.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { connectionJournal } from "../../player/persistence/debug-recording/page-recorder.js";
import {
  canonicalJson,
  PublicationWitnesses,
} from "../../player/persistence/debug-recording/publication-witness.js";
import { recordingHead } from "../../player/persistence/debug-recording/recording-database.js";
import {
  RecordingJournal,
  type WireRow,
} from "../../player/persistence/debug-recording/recording-journal.js";
import {
  type RecordingSnapshot,
  Unavailable,
} from "../../player/persistence/debug-recording/recording-facts.js";
import {
  type Activation,
  proveSpan,
  RecordingRead,
} from "../../player/persistence/debug-recording/recording-reader.js";
import { playerRuntimeUrlRequest } from "../../player/runtime/runtime-view.js";
import { textSha256 } from "../../src/text-hash.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { createInProcessBackend } from "../helpers/bridge/in-process.js";
import { generatedBuildOf, preparedBuild } from "../helpers/player/generated-builds.js";
import {
  BUILD,
  START,
  SCRIPT,
  served,
  EverySave,
  record,
  ordinals,
  opOf,
  requestOf,
  saveAfter,
  replayTo,
  refusedBy,
  at,
  altered,
  renumbered,
  says,
  observe,
  intentOf,
  PLAYROOM,
  siteOf,
} from "../helpers/bridge/debug-recordings.js";

/** The latest Start or Continue of `snapshot`, as the page pins it: its first request, a `start` or a `restoreKept`. */
function activationOf(snapshot: RecordingSnapshot): Activation {
  const first = snapshot.rows.findLast(
    (row) =>
      isRecord(row) &&
      row.kind === "request" &&
      isRecord(row.message) &&
      (row.message.op === "start" || row.message.op === "restoreKept"),
  );
  assert.ok(
    isRecord(first) && typeof first.connection === "string" && typeof first.id === "number",
  );
  return { connection: first.connection, id: first.id };
}

/**
 * The pairs the pair loop tries, read from the rows without the reader's selection: every witness and every save of
 * the activation's session whose receipt is in its segment, by ordinal.
 */
function segmentPairs(
  snapshot: RecordingSnapshot,
  activation: Activation,
): { readonly witnesses: number[]; readonly saves: number[] } {
  const rows = snapshot.rows.filter(isRecord);
  const { connection, id } = activation;
  const first = rows.find(
    (row) => row.kind === "request" && row.connection === connection && row.id === id,
  );
  // The activation's segment: receipts on its connection after its request and before the connection's next Start or
  // Continue.
  const next = rows.find(
    (row) =>
      row.kind === "request" &&
      row.connection === connection &&
      Number(row.ordinal) > Number(first?.ordinal) &&
      isRecord(row.message) &&
      (row.message.op === "start" || row.message.op === "restoreKept"),
  );
  const on = (row: Record<string, unknown>) =>
    isRecord(row.receipt) &&
    row.receipt.connection === connection &&
    Number(row.receipt.ordinal) > Number(first?.ordinal) &&
    Number(row.receipt.ordinal) < Number(next?.ordinal ?? Infinity);
  const answer = rows.find(
    (row) =>
      row.kind === "reply" &&
      row.connection === connection &&
      row.id === id &&
      Number(row.ordinal) > Number(first?.ordinal),
  );
  const session = isRecord(answer?.reply) ? answer.reply.session : undefined;
  const after = (row: Record<string, unknown>) => Number(row.ordinal) > Number(first?.ordinal);
  const witnesses = rows.filter((row) => row.kind === "witness" && on(row) && after(row));
  const saves = rows.filter(
    (row) => row.kind === "save" && on(row) && after(row) && row.session === session,
  );
  return {
    witnesses: witnesses.map(({ ordinal }) => Number(ordinal)),
    saves: saves.map(({ ordinal }) => Number(ordinal)),
  };
}

/**
 * The pair loop the forward search replaces (design round 12, #3040 comment 74742): each pair `segmentPairs` gives,
 * proved and replayed alone; the newest witness replayed, from the save whose reply settled last.
 */
async function pairLoop(
  snapshot: RecordingSnapshot,
  activation: Activation,
  artifacts: ArtifactSource,
): Promise<{ witness: number; anchor: number; candidate: ReplayCandidate } | null> {
  const rows = snapshot.rows.filter(isRecord);
  const { witnesses, saves } = segmentPairs(snapshot, activation);
  /** The serial at which save `save`'s reply settled. */
  const settled = (save: number) => {
    const { receipt } = rows.find((row) => row.ordinal === save) ?? {};
    const reply = rows.find((row) => isRecord(receipt) && row.ordinal === receipt.ordinal);
    const evidence = isRecord(reply?.reply) ? reply.reply.evidence : undefined;
    return isRecord(evidence) && Array.isArray(evidence.serials) ? Number(evidence.serials[1]) : -1;
  };
  let best: { witness: number; anchor: number; serial: number; candidate: ReplayCandidate } | null =
    null;
  for (const w of witnesses)
    for (const s of saves) {
      try {
        const candidate = await replaySpan(proveSpan(snapshot, s, w, BUILD), artifacts);
        const serial = settled(s);
        if (
          best === null ||
          w > best.witness ||
          (w === best.witness &&
            (serial > best.serial || (serial === best.serial && s > best.anchor)))
        )
          best = { witness: w, anchor: s, serial, candidate };
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
      }
    }
  return best;
}

/** What a candidate hands out: its cut, the runner's next live event, its events, its pending link and its state. */
const boundary = ({ revision, eventsThrough, runner }: ReplayCandidate) => ({
  revision,
  eventsThrough,
  live: runner.liveEventSequence,
  events: runner.events,
  link: playerRuntimeUrlRequest(runner)?.atOnce ?? null,
  state: runner.state,
});

/**
 * Recovery of `activation`, the latest Start or Continue by default, from `snapshot`, for `BUILD`, checked against the
 * pair loop at the same artifacts: the same witness, from the same save, with the same runner.
 */
async function recovered(
  snapshot: RecordingSnapshot,
  artifacts: ArtifactSource,
  activation = activationOf(snapshot),
) {
  const found = await recover(snapshot, activation, BUILD, artifacts);
  const alone = await pairLoop(snapshot, activation, artifacts);
  assert.deepEqual(
    [found.point?.witness, found.point?.anchor],
    [alone?.witness, alone?.anchor],
    "The forward search and the pair loop recover different points.",
  );
  if (found.point !== null)
    assert.deepEqual(boundary(found.point.candidate), boundary(alone!.candidate));
  return found;
}

// Part 5's prototype (#3040): recovery after a lost Worker, from what the recording holds at the loss.
test("recovery takes the newest proved point and lists the inputs without a reply after it", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, started, shown }) => {
      await observe(live, started, 5_000);
      shown();
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true },
  );
  const { loader } = served(SCRIPT);
  const cut = (through: number) => ({
    head: recorded.snapshot.head,
    rows: recorded.snapshot.rows.slice(0, through),
  });
  const replyOf = (op: string, nth = 0) =>
    recorded.rows.find(
      (row) => row.kind === "reply" && row.id === requestOf(recorded.rows, op, nth).id,
    )!.ordinal;
  // All rows: the newest witness, both says, nothing unanswered.
  const whole = await recovered(recorded.snapshot, loader);
  assert.equal(whole.point?.witness, recorded.witnesses.at(-1));
  assert.deepEqual(says(whole.point!.candidate.runner.events), ["a", "b"]);
  assert.deepEqual([whole.shown, whole.attempts], [null, []]);
  // Lost before the second observation's reply: the point before it stands, and the observation is an attempt.
  const unanswered = await recovered(cut(replyOf("observeTime", 1) - 1), loader);
  assert.deepEqual(says(unanswered.point!.candidate.runner.events), ["a"]);
  assert.deepEqual(
    unanswered.attempts.map(({ op }) => op),
    ["observeTime"],
  );
  // The first observation's reply missing from whole rows: an attempt whatever the point.
  const first = requestOf(recorded.rows, "observeTime");
  const gap = altered(recorded.snapshot, (rows) => {
    rows.splice(
      rows.findIndex((row) => row.kind === "reply" && row.id === first.id),
      1,
    );
    renumbered(rows);
  });
  assert.deepEqual(
    (await recovered(gap, loader)).attempts.map(({ id, posted }) => [id, posted]),
    [[first.id, true]],
  );
  // Lost before Start's reply: no point, and Start is an attempt.
  const lostStart = await recovered(cut(replyOf("start") - 1), loader);
  assert.equal(lostStart.point, null);
  assert.deepEqual(
    lostStart.attempts.map(({ op }) => op),
    ["start"],
  );
  // Lost before Start was posted: no point, and Start an attempt known unposted, which keeps no op.
  const start = requestOf(recorded.rows, "start");
  const unposted = altered(cut(start.ordinal), (rows) =>
    Object.assign(rows[start.ordinal - 1]!, { posted: false, message: null }),
  );
  assert.deepEqual(
    (await recovered(unposted, loader, { connection: "c1", id: start.id })).attempts.map(
      ({ posted, op }) => [posted, op],
    ),
    [[false, null]],
  );
});

test("recovery shows a terminal Start, or the first presentation where no save proves a point, for display only", async () => {
  const said = (shown: { readonly events: readonly unknown[] } | null) =>
    (shown?.events ?? []).flatMap((event) =>
      isRecord(event) && event.kind === "say" ? [event.text] : [],
    );
  // A Start that ends: one terminal cut with its text, and no running session to resume.
  const ended = 'say "Finished during Start", instant\nexit';
  const finished = await record(ended);
  const terminal = await recovered(finished.snapshot, served(ended).loader);
  assert.equal(terminal.point, null);
  assert.equal(terminal.shown?.witness, finished.witnesses.at(-1));
  assert.deepEqual(said(terminal.shown), ["Finished during Start"]);
  assert.equal(at(terminal.shown?.presentation, "state").status, "halted");
  assert.deepEqual(terminal.attempts, []);
  // Start's save missing: the newer view gives no cut, and Start's first presentation is shown.
  const recorded = await record(SCRIPT, async ({ live, started, shown }) => {
    await observe(live, started, 5_000);
    shown();
  });
  let moved = (ordinal: number) => ordinal;
  const unsaved = altered(recorded.snapshot, (rows) => {
    rows.splice(recorded.saves[0]! - 1, 2);
    moved = renumbered(rows);
  });
  const first = await recovered(unsaved, served(SCRIPT).loader);
  assert.equal(first.point, null);
  assert.equal(first.shown?.witness, moved(recorded.witnesses[0]!));
  assert.deepEqual(said(first.shown), ["a"]);
  assert.deepEqual(first.attempts, []);
  // Recorded in memory, as a page without a database records: no save and no settlement, so no point, and the same
  // presentations, for display only.
  const memory = await record(ended, undefined, { keepsSaves: false });
  const running = await record(
    SCRIPT,
    async ({ live, started, shown }) => {
      await observe(live, started, 5_000);
      shown();
    },
    { keepsSaves: false },
  );
  for (const [kept, script, witness] of [
    [memory, ended, memory.witnesses.at(-1)],
    [running, SCRIPT, running.witnesses[0]],
  ] as const) {
    assert.deepEqual(kept.saves, []);
    const found = await recovered(kept.snapshot, served(script).loader);
    assert.deepEqual([found.point, found.shown?.witness], [null, witness]);
  }
});

// The look at part 5's plan (#3040 comment 74538): its cases, each with its expected answer from design report 64190
// ("For recovery": the newest verified reachable publication in the requested lineage) and the reader's contract,
// written before the design round's construction.

/** A recording that goes on in a Continue of a keep of `script`'s Start, in its own recording or in one of its own. */
async function continued(linked: boolean, keepsSaves = true) {
  const script =
    'say "Before Continue", instant\nwait 10 s\nsay "After Continue", instant\nwait 10 s\nexit';
  const { release, loader } = served(script);
  const recording = () => {
    const head = recordingHead("script", BUILD);
    const journal = new RecordingJournal(Infinity, () => {}, head);
    const rows: WireRow[] = [];
    journal.bind({ add: (batch) => Promise.resolve(void rows.push(...batch)) });
    const snapshot = (): RecordingSnapshot => ({ head, rows: structuredClone(rows) });
    return { journal, rows, snapshot };
  };
  const witnesses = new PublicationWitnesses(() => `l${(lineages += 1)}`);
  let lineages = 0;
  const kept = recording();
  const old = createInProcessBackend(BUILD, {
    packageBuild: loader,
    journal: connectionJournal(
      "c1",
      () => kept.journal,
      (...at) => witnesses.latest(...at),
      keepsSaves,
    ),
    saves: new EverySave(),
  });
  const oldPlan = await preparedBuild(old, release);
  const started = await old.start(oldPlan, START, false);
  witnesses.witness(old.latest(started) ?? started);
  const keep = await old.read(started, "captureKeep", { plan: oldPlan });
  assert.ok(keep.kind === "captured" && keep.planJson !== null);
  const { snapshotJson, planJson, eventsThrough } = keep;
  await kept.journal.settled();
  const at = linked ? kept : recording();
  let opened = false;
  let saving = false;
  const early: ((journal: RecordingJournal) => void)[] = [];
  const next = createInProcessBackend(BUILD, {
    packageBuild: loader,
    journal: connectionJournal(
      "c2",
      () => (opened ? at.journal : null),
      (...at) => witnesses.latest(...at),
      keepsSaves,
      (write) => early.push(write),
    ),
    saves: new (class extends SaveSpacing {
      override settled(_id: string, session: HostSession): SaveCapture | null {
        return saving ? (session.capture?.() ?? null) : null;
      }
    })(),
  });
  const events = (old.latest(started) ?? started).events.slice(0, eventsThrough);
  const restored = await next.restoreKept(
    await preparedBuild(next, release),
    planJson,
    snapshotJson,
    events,
    NO_MARKS,
  );
  assert.ok(typeof restored === "object");
  // The keep's cut: the end of the recording its capture's reply went to.
  const cut = { ordinal: kept.rows.length, prefix: kept.journal.prefix, units: kept.journal.units };
  const marker = at.journal.noted(() =>
    linked
      ? { kind: "continue", from: { uuid: "u1", ...cut }, save: null }
      : { kind: "continue", from: null, save: snapshotJson },
  )!;
  opened = true;
  for (const write of early) write(at.journal);
  await next.request(restored, "continue", { capture: START });
  witnesses.witness(next.latest(restored) ?? restored);
  await at.journal.settled();
  const unsaved = at.snapshot();
  const unsavedRows = structuredClone(at.rows);
  saving = true;
  await observe(next, restored, 10_500);
  witnesses.witness(next.latest(restored) ?? restored);
  await at.journal.settled();
  const oldSave = ordinals(at.rows, "save")[0]!;
  return {
    loader,
    marker,
    unsaved,
    unsavedRows,
    saved: at.snapshot(),
    savedRows: at.rows,
    oldSave,
  };
}

test("recovery after a Continue returns no point of the session before it: an attempted Continue, its first presentation, then its own point", async (t) => {
  for (const linked of [true, false])
    await t.test(linked ? "in the keep's recording" : "in a recording of its own", async (t) => {
      const {
        loader,
        marker,
        unsaved,
        unsavedRows: rows,
        saved,
        savedRows,
        oldSave,
      } = await continued(linked);
      const request = rows.find((row) => opOf(row) === "continue")!;
      await t.test("lost before the Continue's reply", async () => {
        // Lost before the Continue's reply: the Continue an attempt; no point and no presentation of its session yet.
        const lost = await recovered(
          { head: unsaved.head, rows: rows.slice(0, request.ordinal) },
          loader,
        );
        assert.deepEqual([lost.point?.witness ?? null, lost.shown?.witness ?? null], [null, null]);
        assert.deepEqual(
          lost.attempts.map(({ op }) => op),
          ["continue"],
        );
      });
      await t.test("lost after the Continue's reply, before its first witness", async () => {
        // No point and no presentation, and no attempt.
        const first = rows.findLast((row) => row.kind === "witness")!;
        assert.ok(first.ordinal > marker);
        const cut = { head: unsaved.head, rows: unsaved.rows.slice(0, first.ordinal - 1) };
        const found = await recovered(cut, loader);
        assert.deepEqual([found.point, found.shown, found.attempts], [null, null, []]);
      });
      await t.test("lost after its first publication, before its first save", async () => {
        // Lost after its first publication, before any save of its own: that presentation for display only.
        const first = await recovered(unsaved, loader);
        assert.equal(first.point?.witness ?? null, null);
        assert.equal(first.shown?.witness, ordinals(rows, "witness").at(-1));
        assert.ok(first.shown!.witness > marker);
      });
      await t.test("recorded in memory: no point, and its first presentation", async () => {
        // A page without a database keeps no save, and its replies give no settlement.
        const memory = await continued(linked, false);
        const found = await recovered(memory.unsaved, loader);
        assert.deepEqual(
          [found.point, found.shown?.witness],
          [null, ordinals(memory.unsavedRows, "witness").at(-1)],
        );
      });
      await t.test("lost after its own save", async () => {
        // A save after it: its own point, from that save, and both texts.
        const witness = ordinals(savedRows, "witness").at(-1)!;
        const own = await recovered(saved, loader);
        assert.equal(own.point?.witness, witness);
        assert.ok(own.point!.anchor > marker);
        assert.deepEqual(says(own.point!.candidate.runner.events), [
          "Before Continue",
          "After Continue",
        ]);
        if (linked)
          await refusedBy("rowBounds", async () => proveSpan(saved, oldSave, witness, BUILD));
      });
    });
});

test("a witness the nearest save's replay refuses is recovered from an earlier save that reaches it", async () => {
  // More draws of one site than a save keeps the counts of: the save after them holds a part of the site's history and
  // gives no candidate (`random`); Start's save precedes every draw and reaches the target.
  const script =
    "wait 10 ms\nrepeat 1050 {\n  let n = randomInteger(1..=1000000)\n  wait 10 ms\n}\nwait 10 s\nexit";
  const recorded = await record(
    script,
    async ({ live, started, shown }) => {
      await observe(live, started, 10_600);
      shown();
    },
    {
      everySave: true,
      begin: async (live, plan) => {
        const owner = live.claim(PLAYROOM);
        const site = await siteOf(live, plan);
        return live.start(plan, START, false, {
          owner,
          intent: intentOf(live, owner, [[site, "random"]]),
        });
      },
    },
  );
  const { loader } = served(script);
  const target = recorded.witnesses.at(-1)!;
  await refusedBy("random", () =>
    replayTo(recorded.snapshot, recorded.saves.at(-1)!, target, loader),
  );
  const found = await recovered(recorded.snapshot, loader);
  assert.deepEqual([found.point?.witness, found.point?.anchor], [target, recorded.saves[0]]);
});

test("recovery shows only what checked rows give: a witness's own receipt, replies paired by ID, an attempt's op, and the cut before an unreadable row", async (t) => {
  const { loader } = served(SCRIPT);
  await t.test("a terminal witness's receipt", async () => {
    // A terminal witness whose receipt names a row that is no reply of its request: no presentation.
    const ended = 'say "Ended", instant\nexit';
    const finished = await record(ended);
    const moved = altered(finished.snapshot, (rows) => {
      const witness = rows[finished.witnesses.at(-1)! - 1]!;
      at(witness, "receipt").ordinal = Number(witness.ordinal) - 1;
    });
    assert.equal((await recovered(moved, served(ended).loader)).shown, null);
  });
  // A reply whose ID is no wire ID answers no request: the observation stays an attempt.
  const recorded = await record(SCRIPT, async ({ live, started, shown }) => {
    await observe(live, started, 10_500);
    shown();
  });
  await t.test("a reply's ID", async () => {
    const request = requestOf(recorded.rows, "observeTime");
    const reply = recorded.rows.find((row) => row.kind === "reply" && row.id === request.id)!;
    const unanswered = altered(
      { head: recorded.snapshot.head, rows: recorded.snapshot.rows.slice(0, reply.ordinal) },
      (rows) => void (rows[reply.ordinal - 1]!.id = String(request.id)),
    );
    assert.deepEqual(
      (await recovered(unanswered, loader)).attempts.map(({ id }) => id),
      [request.id],
    );
  });
  await t.test("an encoded request's op", async () => {
    // A posted request too deep for the wire's plain form: its op decoded from its encoding.
    const deep = await record(SCRIPT, async ({ live, started }) => {
      let value: SerializableRuntimeValue = 0;
      for (let depth = 0; depth < 135; depth += 1) value = { kind: "list", items: [value] };
      await live.request(started, "applyStorageEdit", { key: "value", value, expected: null });
    });
    const edit = deep.rows.findLast((row) => row.kind === "request")!;
    const posted = { head: deep.snapshot.head, rows: deep.snapshot.rows.slice(0, edit.ordinal) };
    assert.deepEqual(
      (await recovered(posted, loader)).attempts.map(({ op, posted }) => [op, posted]),
      [["applyStorageEdit", true]],
    );
  });
  await t.test("an unreadable row", async () => {
    // A row JSON cannot write, after an earlier witness's save and rows: that witness is the point.
    const later = recorded.witnesses.at(-1)!;
    const unreadable = {
      head: recorded.snapshot.head,
      rows: recorded.snapshot.rows.map((row, index) =>
        index === later - 1 && isRecord(row) ? { ...row, extra: 1n } : row,
      ),
    };
    assert.equal((await recovered(unreadable, loader)).point?.witness, recorded.witnesses[0]);
  });
});

// Design round 11's cases (#3040 comment 74569, as the decision 74587 lists them), each expected answer from the report.

test("a save whose descriptor came after its target's witness anchors that target: the save is taken by its reply's settlement", async () => {
  const recorded = await record(SCRIPT);
  const [save] = recorded.saves;
  const [witness] = recorded.witnesses;
  let moved = (ordinal: number) => ordinal;
  const late = altered(recorded.snapshot, (rows) => {
    // The save's descriptor and payload held until Start's witness was written, which the descriptor then names.
    const held = rows.splice(save! - 1, 2);
    rows.splice(rows.findIndex((row) => row.ordinal === witness) + 1, 0, ...held);
    moved = renumbered(rows);
    rows[moved(save!) - 1]!.witness = moved(witness!);
  });
  assert.ok(moved(save!) > moved(witness!));
  const found = await recovered(late, served(SCRIPT).loader);
  assert.deepEqual([found.point?.witness, found.point?.anchor], [moved(witness!), moved(save!)]);
  assert.deepEqual(says(found.point!.candidate.runner.events), ["a"]);
});

test("a reply recorded after a proof's bound answers no request for it: the earlier proof finds the request unanswered", async () => {
  const recorded = await record(SCRIPT);
  const prepare = requestOf(recorded.rows, "prepare");
  const reply = recorded.rows.find((row) => row.kind === "reply" && row.id === prepare.id)!;
  let moved = (ordinal: number) => ordinal;
  const later = altered(recorded.snapshot, (rows) => {
    rows.push(...rows.splice(reply.ordinal - 1, 1));
    moved = renumbered(rows);
  });
  await refusedBy("postedDisposition", async () =>
    proveSpan(later, moved(recorded.saves[0]!), moved(recorded.witnesses[0]!), BUILD),
  );
  // The attempts read every row: that reply answers its request there.
  const found = await recovered(later, served(SCRIPT).loader);
  assert.deepEqual([found.point, found.attempts], [null, []]);
});

/**
 * Two Starts of `SCRIPT` recorded in one recording, on connections `c1` and `c2`, each its own lineage as the page's
 * are: equal session and request IDs.
 */
async function twoStarts() {
  const { release, loader } = served(SCRIPT);
  const head = recordingHead("script", BUILD);
  const journal = new RecordingJournal(Infinity, () => {}, head);
  const rows: WireRow[] = [];
  journal.bind({ add: (batch) => Promise.resolve(void rows.push(...batch)) });
  let lineages = 0;
  const witnesses = new PublicationWitnesses(() => `l${(lineages += 1)}`);
  const sessions: string[] = [];
  for (const connection of ["c1", "c2"]) {
    const live = createInProcessBackend(BUILD, {
      packageBuild: loader,
      journal: connectionJournal(
        connection,
        () => journal,
        (...at) => witnesses.latest(...at),
      ),
      saves: new SaveSpacing(() => 0),
    });
    const started = await live.start(await preparedBuild(live, release), START, false);
    witnesses.witness(live.latest(started) ?? started);
    sessions.push(started.id);
  }
  await journal.settled();
  return { loader, sessions, snapshot: { head, rows: structuredClone(rows) }, rows };
}

test("a session of the same ID on another connection is not the activation's: no point of it, and the activation's own", async () => {
  const { loader, sessions, snapshot, rows } = await twoStarts();
  assert.equal(sessions[0], sessions[1]);
  const start = rows.findLast((row) => opOf(row) === "start")!;
  assert.ok(start.kind === "request");
  const activation = { connection: "c2", id: start.id };
  assert.equal(requestOf(rows, "start").id, start.id);
  // Lost before the second Start's reply: the first Start's witness, of the same session and IDs, is not offered.
  const lost = await recovered(
    { head: snapshot.head, rows: snapshot.rows.slice(0, start.ordinal) },
    loader,
    activation,
  );
  assert.deepEqual([lost.point, lost.shown], [null, null]);
  assert.deepEqual(
    lost.attempts.map(({ connection, op }) => [connection, op]),
    [["c2", "start"]],
  );
  const own = await recovered(snapshot, loader, activation);
  assert.equal(own.point?.witness, ordinals(rows, "witness").at(-1));
  assert.ok(own.point!.anchor > start.ordinal);
});

test("a save refused for its own reason is installed for no witness", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, started, shown }) => {
      await observe(live, started, 5_000);
      shown();
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true },
  );
  // Every save's descriptor names another digest than its payload gives.
  const unsaved = altered(recorded.snapshot, (rows) => {
    for (const save of recorded.saves) rows[save - 1]!.digest = "0".repeat(64);
  });
  const found = await recovered(unsaved, served(SCRIPT).loader);
  assert.deepEqual(
    [found.point, found.work.passes, found.refused.map(({ binding }) => binding)],
    [null, 0, recorded.witnesses.map(() => "saveDigest")],
  );
});

// Design round 12's cases (#3040 comment 74742, "Unverified until built"): one forward pass from each save, every
// witness it passes checked at its own cut. Each expected witness and save is the report's, and `recovered` checks each
// against the pair loop.

/** Start, its witness, and an observation at 5 s and one at 10.5 s, each witnessed: Start's save only. */
const observed = () =>
  record(SCRIPT, async ({ live, started, shown }) => {
    await observe(live, started, 5_000);
    shown();
    await observe(live, started, 10_500);
    shown();
  });

test("one pass from Start's save: the newest witness, the runner handed over where the pass stands", async () => {
  const recorded = await observed();
  const found = await recovered(recorded.snapshot, served(SCRIPT).loader);
  assert.deepEqual(
    [found.point?.witness, found.point?.anchor],
    [recorded.witnesses.at(-1), recorded.saves[0]],
  );
  assert.deepEqual([found.work.passes, found.work.dispatches, found.work.replays], [1, 2, 0]);
});

test("two witnesses of one reply: the later row is the point", async () => {
  const recorded = await observed();
  const last = recorded.witnesses.at(-1)!;
  const twice = altered(recorded.snapshot, (rows) => {
    rows.splice(last, 0, { ...structuredClone(rows[last - 1]!), ordinal: 0 });
    renumbered(rows);
  });
  const found = await recovered(twice, served(SCRIPT).loader);
  assert.deepEqual([found.point?.witness, found.point?.anchor], [last + 1, recorded.saves[0]]);
});

test("witnesses written in another order than their replies settled: the later row is the point, else the later settlement past its cut", async () => {
  const recorded = await observed();
  const [, earlier, later] = recorded.witnesses;
  let moved = (ordinal: number) => ordinal;
  // The first observation's witness written after the second's.
  const reordered = altered(recorded.snapshot, (rows) => {
    const held = rows.splice(earlier! - 1, 1);
    rows.splice(rows.findIndex((row) => row.ordinal === later) + 1, 0, ...held);
    moved = renumbered(rows);
  });
  const found = await recovered(reordered, served(SCRIPT).loader);
  assert.deepEqual(
    [found.point?.witness, found.point?.anchor],
    [moved(earlier!), recorded.saves[0]],
  );
  // That witness's publication misnamed: the pass goes on past its cut to the second's.
  const misnamed = altered(reordered, (rows) => {
    rows[moved(earlier!) - 1]!.publication = "0".repeat(64);
  });
  const past = await recovered(misnamed, served(SCRIPT).loader);
  assert.deepEqual([past.point?.witness, past.point?.anchor], [moved(later!), recorded.saves[0]]);
});

test("a fault recorded after an earlier witness refuses only the later pairs: the earlier witness is the point", async () => {
  const recorded = await observed();
  const [, earlier, later] = recorded.witnesses;
  // A request recorded twice, after the first observation's witness and before the second's.
  const faulted = altered(recorded.snapshot, (rows) => {
    const { ordinal } = requestOf(recorded.rows, "observeTime");
    const request = rows[ordinal - 1]!;
    rows.splice(earlier!, 0, { ...structuredClone(request), ordinal: 0 });
    renumbered(rows);
  });
  const found = await recovered(faulted, served(SCRIPT).loader);
  assert.deepEqual([found.point?.witness, found.point?.anchor], [earlier, recorded.saves[0]]);
  assert.deepEqual(found.refused, [{ witness: later! + 1, binding: "receipt" }]);
});

test("a witness refused at its cut before a later one is reached on the same pass: the later is the point", async () => {
  const recorded = await observed();
  const [, earlier, later] = recorded.witnesses;
  const misnamed = altered(recorded.snapshot, (rows) => {
    rows[earlier! - 1]!.publication = "0".repeat(64);
  });
  const found = await recovered(misnamed, served(SCRIPT).loader);
  assert.deepEqual([found.point?.witness, found.point?.anchor], [later, recorded.saves[0]]);
  assert.deepEqual([found.work.passes, found.work.replays], [1, 0]);
});

test("a step refused after a witness was reached: that witness is the point, its span replayed once more", async () => {
  const recorded = await record(SCRIPT, async ({ live, started, shown }) => {
    await observe(live, started, 5_000);
    shown();
    await live.viewCalls(started, false);
    await observe(live, started, 10_500);
    shown();
  });
  const [, reached] = recorded.witnesses;
  const { id } = requestOf(recorded.rows, "viewCalls");
  const calls = recorded.rows.find((row) => row.kind === "reply" && row.id === id)!;
  // The call view's reply recorded otherwise than the host gives it.
  const otherwise = altered(recorded.snapshot, (rows) => {
    const reply = at(rows[calls.ordinal - 1], "reply");
    reply.revision = Number(reply.revision) + 100;
  });
  const found = await recovered(otherwise, served(SCRIPT).loader);
  assert.deepEqual([found.point?.witness, found.point?.anchor], [reached, recorded.saves[0]]);
  assert.deepEqual(says(found.point!.candidate.runner.events), ["a"]);
  assert.deepEqual([found.work.passes, found.work.replays], [1, 1]);
  assert.deepEqual(found.refused, [{ witness: recorded.witnesses.at(-1), binding: "outcome" }]);
});

test("a save between a modelled-out request and 1,050 draws reaches the target that neither the first nor the nearest save reaches", async () => {
  const script =
    "wait 10 ms\nrepeat 1050 {\n  let n = randomInteger(1..=1000000)\n  wait 10 ms\n}\nwait 10 s\nexit";
  const { loader } = served(script);
  const recorded = await record(
    script,
    async ({ live, started, shown }) => {
      // A plan prepared again, which no save holds: a replay from Start's save stops at it.
      await preparedBuild(live, generatedBuildOf(script));
      await observe(live, started, 5);
      await observe(live, started, 10_600);
      shown();
    },
    {
      everySave: true,
      loader,
      begin: async (live, plan) => {
        const owner = live.claim(PLAYROOM);
        const site = await siteOf(live, plan);
        return live.start(plan, START, false, {
          owner,
          intent: intentOf(live, owner, [[site, "random"]]),
        });
      },
    },
  );
  const target = recorded.witnesses.at(-1)!;
  const interior = saveAfter(recorded, "observeTime");
  await refusedBy("outcome", () => replayTo(recorded.snapshot, recorded.saves[0]!, target, loader));
  await refusedBy("random", () =>
    replayTo(recorded.snapshot, recorded.saves.at(-1)!, target, loader),
  );
  const found = await recovered(recorded.snapshot, loader);
  assert.deepEqual([found.point?.witness, found.point?.anchor], [target, interior]);
});

test("a site's partial history: refused at a cut, then whole after a recorded reset on the same pass; a read of its counts ends that pass and not another save's", async () => {
  // 1,150 draws by 11.5 s, past the 1,000 outcomes a save counts; 50 more after.
  const draws =
    "repeat 1200 {\n  let n = randomInteger(1..=1000000)\n  wait 10 ms\n}\nwait 10 s\nexit";
  const { loader } = served(draws);
  for (const reset of ["first", "after"] as const) {
    let saving = true;
    const spacing = new (class extends SaveSpacing {
      override settled(_id: string, session: HostSession): SaveCapture | null {
        return saving ? (session.capture?.() ?? null) : null;
      }
    })();
    const recorded = await record(
      draws,
      async ({ live, plan, started, shown }) => {
        saving = false;
        const owner = live.claim(PLAYROOM);
        const site = await siteOf(live, plan);
        const control = async (next: "random" | "untried", resetAt = 0) => {
          const intent = intentOf(live, owner, [[site, next]]);
          await live.client.request(
            "randomControl",
            { intent: { ...intent, resetAt: resetAt === 0 ? 0 : intent.intent } },
            { after: started.id },
          );
        };
        // The one save past Start's: its site's history is partial.
        saving = true;
        await observe(live, started, 11_500);
        saving = false;
        shown();
        await control("untried", reset === "first" ? 1 : 0);
        await observe(live, started, 12_000);
        shown();
        if (reset === "after") {
          await control("untried", 1);
          await observe(live, started, 12_500);
          shown();
        }
      },
      {
        spacing,
        loader,
        begin: async (live, plan) => {
          const owner = live.claim(PLAYROOM);
          const intent = intentOf(live, owner, [[await siteOf(live, plan), "random"]]);
          return live.start(plan, START, false, { owner, intent });
        },
      },
    );
    const [start, partial] = recorded.saves;
    const target = recorded.witnesses.at(-1)!;
    const found = await recovered(recorded.snapshot, loader);
    if (reset === "first")
      // The partial save's own cut is refused, and the reset makes the next one whole: that save is the anchor.
      assert.deepEqual([found.point?.witness, found.point?.anchor], [target, partial]);
    // The untried draws read the partial counts: that save's pass ends there, and Start's save reaches the target.
    else assert.deepEqual([found.point?.witness, found.point?.anchor], [target, start]);
  }
});

// What a recording cannot establish gives no point and no display; a pass reads only the steps and events it reaches.

test("a receipt joins only an earlier reply of its connection's request, and an activation only its Start", async () => {
  const recorded = await record(SCRIPT);
  const { loader } = served(SCRIPT);
  const [save] = recorded.saves;
  const [witness] = recorded.witnesses;
  const start = requestOf(recorded.rows, "start");
  const isStartReply = (row: { readonly kind?: unknown; readonly id?: unknown }) =>
    row.kind === "reply" && row.id === start.id;
  // Start's witness and its events written before Start's reply, which it names.
  let moved = (ordinal: number) => ordinal;
  const early = altered(recorded.snapshot, (rows) => {
    const shown = rows.splice(witness! - 1, 1)[0]!;
    const events = rows.splice(
      rows.findIndex((row) => row.kind === "events"),
      1,
    )[0]!;
    rows.splice(rows.findIndex(isStartReply), 0, events, shown);
    moved = renumbered(rows);
    rows[moved(save!) - 1]!.witness = moved(witness!);
  });
  assert.equal(
    new RecordingRead(early, BUILD).cuts(moved(save!), [moved(witness!)])[0]!.target,
    undefined,
  );
  // Start's reply written after the save it anchors.
  const late = altered(recorded.snapshot, (rows) => {
    const reply = rows.splice(rows.findIndex(isStartReply), 1)[0]!;
    rows.splice(rows.findIndex((row) => row.ordinal === save! + 1) + 1, 0, reply);
    moved = renumbered(rows);
  });
  await refusedBy("saveRequest", async () => proveSpan(late, moved(save!), moved(witness!), BUILD));
  assert.equal((await recovered(late, loader)).point, null);
  // Start's ID posted again with a reply of its own: no answer for the second request.
  const reply = recorded.rows.find(isStartReply)!;
  const again = altered(recorded.snapshot, (rows) => {
    rows.push({ ...structuredClone(start), ordinal: rows.length + 1 });
    rows.push({ ...structuredClone(reply), ordinal: rows.length + 1 });
  });
  assert.deepEqual(
    new RecordingRead(again, BUILD).attempts().map(({ ordinal }) => ordinal),
    [again.rows.length - 1],
  );
  // The activation's request of another op; a first row of no kind, not marked inexact; a zero-step target's view
  // starting at no cursor or past its events.
  const others = [
    altered(
      recorded.snapshot,
      (rows) => void (at(rows[start.ordinal - 1], "message").op = "planMetadata"),
    ),
    altered(recorded.snapshot, (rows) => {
      rows.unshift({ ordinal: 0, kind: "unknown-row", inexact: false });
      renumbered(rows);
    }),
    ...[null, 100].map((from) =>
      altered(recorded.snapshot, (rows) => {
        at(rows[reply.ordinal - 1], "reply", "view").from = from;
      }),
    ),
  ];
  for (const snapshot of others)
    assert.equal(
      (await recover(snapshot, activationOf(recorded.snapshot), BUILD, loader)).point,
      null,
    );
});

test("a display is the pinned connection's, of typed fields and ordered events, and the caller's own copy", async () => {
  const ended = 'say "Ended", instant\nexit';
  const { loader } = served(ended);
  const a = await record(ended);
  // The recording's rows again on connection `c2`, of the same session and lineage IDs, without its events.
  const offset = a.snapshot.rows.length;
  const { rows: rowsB } = altered(a.snapshot, (rows) => {
    for (const row of rows) {
      row.ordinal = Number(row.ordinal) + offset;
      if ("connection" in row) row.connection = "c2";
      if (isRecord(row.receipt))
        Object.assign(row.receipt, {
          connection: "c2",
          ordinal: Number(row.receipt.ordinal) + offset,
        });
      if (row.kind === "savePayload") row.descriptor = Number(row.descriptor) + offset;
      if (row.kind === "save" && row.witness !== null) row.witness = Number(row.witness) + offset;
    }
  });
  const joined = altered(
    {
      head: a.snapshot.head,
      rows: [...a.snapshot.rows, ...rowsB.filter((row) => row.kind !== "events")],
    },
    renumbered,
  );
  const activation = { connection: "c1", id: requestOf(a.rows, "start").id };
  assert.equal((await recover(joined, activation, BUILD, loader)).shown?.witness, a.witnesses[0]);
  // Nor does the selection hold the other connection's witness.
  assert.deepEqual(
    new RecordingRead(joined, BUILD).targets(activation).witnesses.map(({ ordinal }) => ordinal),
    [a.witnesses[0]],
  );
  // The other way round: the lineage `c2`'s witness names begun on `c1`.
  assert.equal(
    (await recover(joined, { ...activation, connection: "c2" }, BUILD, loader)).shown,
    null,
  );
  // A Continue between Start's reply and its witness.
  const fenced = altered(a.snapshot, (rows) => {
    rows.splice(Number(at(rows[a.witnesses[0]! - 1], "receipt").ordinal), 0, {
      ordinal: 0,
      kind: "continue",
      from: null,
      save: null,
    });
    renumbered(rows);
  });
  assert.equal((await recover(fenced, activation, BUILD, loader)).shown, null);
  // Two Starts on one connection, the second's reply naming the first's session. The first's witness written last is
  // not the second's; naming the second's reply, nor the first's; nor is a copy naming that reply, of a lineage the
  // first began, the second's.
  const twice = await record(
    ended,
    async ({ live, plan }) => void (await live.start(plan, START, false)),
  );
  const [one, two] = [requestOf(twice.rows, "start"), requestOf(twice.rows, "start", 1)];
  const sharing = (variant: "late" | "named" | "copy") =>
    altered(twice.snapshot, (rows) => {
      const reply = (id: number) => rows.find((row) => row.kind === "reply" && row.id === id)!;
      at(reply(two.id), "reply").session = at(reply(one.id), "reply").session;
      const witness =
        variant === "copy"
          ? { ...structuredClone(rows[twice.witnesses[0]! - 1]!), ordinal: 0 }
          : rows.splice(twice.witnesses[0]! - 1, 1)[0]!;
      if (variant !== "late")
        Object.assign(at(witness, "receipt"), { id: two.id, ordinal: reply(two.id).ordinal });
      rows.push(witness);
      renumbered(rows);
    });
  for (const [variant, { id }] of [
    ["late", two],
    ["named", one],
    ["copy", two],
  ] as const)
    assert.equal(
      (await recover(sharing(variant), { connection: "c1", id }, BUILD, loader)).shown,
      null,
    );
  // Nor does the copy show, asked for directly, for either Start.
  const copied = sharing("copy");
  for (const { id } of [one, two])
    assert.equal(
      new RecordingRead(copied, BUILD).presentation(copied.rows.length, { connection: "c1", id }),
      null,
    );
  // Fields of no projection, under their own digest.
  const malformed = altered(a.snapshot, (rows) => {
    const row = rows[a.witnesses[0]! - 1]!;
    row.presentation = {
      state: { status: "no-such-status" },
      facts: 1,
      callView: 2,
      marks: 3,
      incident: 4,
    };
    row.publication = textSha256(canonicalJson(row.presentation));
  });
  assert.equal((await recover(malformed, activationOf(malformed), BUILD, loader)).shown, null);
  // Two events rows, each in order, the second's sequences repeating the first's last.
  const recorded = await record(SCRIPT, async ({ live, started, shown }) => {
    await observe(live, started, 21_000);
    shown();
  });
  const repeated = altered(recorded.snapshot, (rows) => {
    const [first, last] = rows.filter((row) => row.kind === "events");
    const end: unknown = Array.isArray(first?.events) ? first.events.at(-1) : undefined;
    assert.ok(isRecord(end) && Array.isArray(last?.events));
    for (const [index, event] of last.events.entries())
      if (isRecord(event)) event.sequence = Number(end.sequence) + index;
  });
  const read = new RecordingRead(repeated, BUILD);
  const started = activationOf(recorded.snapshot);
  assert.equal(read.presentation(recorded.witnesses.at(-1)!, started), null);
  // A witness of the lineage on another connection, before its terminal one.
  let moved = (ordinal: number) => ordinal;
  const crossed = altered(recorded.snapshot, (rows) => {
    const copy = { ...structuredClone(rows[recorded.witnesses[0]! - 1]!), ordinal: 0 };
    at(copy, "receipt").connection = "c2";
    rows.splice(recorded.witnesses.at(-1)! - 1, 0, copy);
    moved = renumbered(rows);
  });
  const terminal = moved(recorded.witnesses.at(-1)!);
  assert.equal(new RecordingRead(crossed, BUILD).presentation(terminal, started), null);
  // A display changed by its caller changes no proof of the same read.
  const own = new RecordingRead(recorded.snapshot, BUILD);
  const shown = own.presentation(recorded.witnesses[0]!, started)!;
  Object.assign(
    shown.events.find(({ kind }) => kind === "say")!,
    { text: "Changed" },
  );
  const span = own.prove(recorded.saves[0]!, recorded.witnesses[0]!);
  assert.deepEqual(says(span.events(0, span.target.eventsThrough)), ["a"]);
});

test("a pass keeps every event its rows hold, replays a request too deep for native clone, and checks a cut's settlement", async () => {
  const { loader } = served(SCRIPT);
  // The newest witness and its reply naming Start's event end: the earlier observation's cut still reads its event.
  const marked = await record(SCRIPT, async ({ live, started, shown }) => {
    await observe(live, started, 10_500);
    shown();
    await observe(live, started, 12_000);
    shown();
  });
  const [first, earlier, latest] = marked.witnesses;
  const shorter = altered(marked.snapshot, (rows) => {
    const later = rows[latest! - 1]!;
    const cursor = rows[first! - 1]!.events;
    later.events = cursor;
    const reply = at(rows[Number(at(later, "receipt").ordinal) - 1], "reply");
    Object.assign(reply, { eventsThrough: cursor });
    at(reply, "view").from = cursor;
  });
  // The newest cut refused at the step past its end, though the earlier cut's advance took that step.
  const found = await recovered(shorter, loader);
  assert.deepEqual(
    [found.point?.witness, found.refused.map(({ witness, binding }) => [witness, binding])],
    [earlier, [[latest, "eventContents"]]],
  );
  // Alone, the newest cut is refused at the first step that handed out events past its end.
  await assert.rejects(
    replaySpan(proveSpan(shorter, marked.saves[0]!, latest!, BUILD), loader),
    (error) =>
      error instanceof Unavailable &&
      error.binding === "eventContents" &&
      error.cursor === requestOf(marked.rows, "observeTime").ordinal,
  );
  // The earlier observation's events and witness written after the newest: still read whole at its own cut.
  let moved = (ordinal: number) => ordinal;
  const crossed = altered(shorter, (rows) => {
    const held = rows.splice(earlier! - 1, 1)[0]!;
    const events = rows.splice(
      rows.findLastIndex((row) => row.kind === "events"),
      1,
    )[0]!;
    rows.push(events, held);
    moved = renumbered(rows);
  });
  assert.equal((await recovered(crossed, loader)).point?.witness, moved(earlier!));
  // A request refused for an argument nested 8,000 deep, posted in its flat form, before a witnessed observation.
  const deep = await record(SCRIPT, async ({ live, started, shown }) => {
    interface Nested {
      readonly next: Nested | 0;
    }
    let nested: Nested | 0 = 0;
    for (let depth = 0; depth < 8_000; depth += 1) nested = { next: nested };
    // EVIDENCE: fixture: malformed on purpose, as a page bug would send it.
    const malformed = { malformed: nested } as never;
    await assert.rejects(
      live.client.request("observeTime", malformed, { session: started.id }),
      BridgeRequestError,
    );
    await observe(live, started, 10_500);
    shown();
  });
  assert.equal((await recovered(deep.snapshot, loader)).point?.witness, deep.witnesses.at(-1));
  // A pass at the first observation's cut, asked for it at the second's settlement.
  const [save] = marked.saves;
  const read = new RecordingRead(marked.snapshot, BUILD);
  const [early, later] = read.cuts(save!, [earlier!, latest!]);
  const pass = await startReplay(read.prove(save!, latest!), loader);
  await pass.advance(early!.target!);
  assert.ok(pass.candidate(early!.target!));
  assert.throws(
    () => pass.candidate({ ...early!.target!, serial: later!.target!.serial }),
    (error) => error instanceof Unavailable && error.binding === "candidate",
  );
});
