import assert from "node:assert/strict";
import test from "node:test";

import { BridgeRequestError } from "../../player/engine-bridge/client.js";
import { isRecord } from "../../player/engine-bridge/argument-checks.js";
import type { PackageBuild, PlayerOpsContext } from "../../player/engine-bridge/player-ops.js";
import { SaveSpacing } from "../../player/engine-bridge/save-spacing.js";
import { saveDigest } from "../../player/engine-bridge/save-digest.js";
import { GROUP_KEY_KINDS } from "../../player/debug/debug-variables.js";
import { alignedReply, Identities, translatedRequest } from "../../player/debug/replay-frames.js";
import { BRIDGE_VERSION } from "../../player/engine-bridge/protocol.js";
import { connectionJournal } from "../../player/persistence/debug-recording/page-recorder.js";
import { PublicationWitnesses } from "../../player/persistence/debug-recording/publication-witness.js";
import { recordingHead } from "../../player/persistence/debug-recording/recording-database.js";
import {
  RecordingJournal,
  type WireRow,
} from "../../player/persistence/debug-recording/recording-journal.js";
import {
  type Binding,
  type RecordedReply,
  type RecordingSnapshot,
  Unavailable,
} from "../../player/persistence/debug-recording/recording-facts.js";
import {
  proveSpan,
  type ProvedSpan,
} from "../../player/persistence/debug-recording/recording-reader.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { createInProcessBackend } from "../helpers/bridge/in-process.js";
import type { ArtifactSource } from "../../player/debug/replay-host.js";
import {
  buildId,
  generatedBuildOf,
  preparedBuild,
  withFile,
} from "../helpers/player/generated-builds.js";
import {
  BUILD,
  START,
  SCRIPT,
  served,
  type Play,
  record,
  ordinals,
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

// Debug's replay (#3040 design round 10): a span proved from one recording, one save and one witness, replayed in a host
// of its own to that witness. Each case's expected answer comes from the script and the design report; the live
// session's witness is the independent check.
const OTHER = 'say "a", instant\nwait 10 s\nsay "c", instant\nexit';

/** Every step of `span`, each read once. */
function stepsOf(span: ProvedSpan) {
  const steps = [];
  for (let place = span.steps.next(-1); place !== null; place = span.steps.next(place))
    steps.push(span.steps.at(place));
  return steps;
}

/** The descriptor of row `descriptor` in `rows` given the digest of its payload, after the payload's edit. */
function redigested(rows: Record<string, unknown>[], descriptor: number): void {
  const save = rows[descriptor - 1]!;
  const payload = rows[descriptor]!;
  save.digest = saveDigest({
    id: Number(at(save, "receipt").id),
    session: String(save.session),
    revision: Number(save.revision),
    delivered: Number(save.delivered),
    context: payload.context,
    save: String(payload.save),
  });
}

/** Start, then a viewless `viewCalls`, a malformed `captureKeep`, and a catch-up to 10.5 s, adopted and witnessed. */
async function caughtUp({ live, started, shown }: Play): Promise<void> {
  await live.viewCalls(started, false);
  // EVIDENCE: fixture: malformed on purpose, as a page bug would send it.
  await assert.rejects(
    live.client.request("captureKeep", { session: started.id } as never),
    (error) => error instanceof BridgeRequestError && error.code === "arguments",
  );
  await live.request(started, "beginCatchUp", { targetMs: 10_500 });
  assert.equal(await live.request(started, "stepCatchUp", { budgetMs: 60_000 }), "done");
  await live.request(started, "adoptCatchUp", null);
  shown();
}

/** A Start under Choose outcomes with no site set, which runs the debug form. */
async function chosenStart(live: PlayerBridge, plan: string): Promise<PlayerSession> {
  const owner = live.claim(PLAYROOM);
  return live.start(plan, START, false, { owner, intent: intentOf(live, owner, []) });
}

test("each binding of the closed table refuses its own altered recording, and gives no candidate", async () => {
  const fixture = served(SCRIPT);
  const recorded = await record(SCRIPT, caughtUp, fixture);
  const { snapshot } = recorded;
  const save = recorded.saves[0]!;
  const target = recorded.witnesses.at(-1)!;
  type Rows = Record<string, unknown>[];
  const request = (rows: Rows, op: string) =>
    rows.find((row) => row.ordinal === requestOf(recorded.rows, op).ordinal)!;
  const reply = (rows: Rows, op: string) =>
    rows.find((row) => row.kind === "reply" && row.id === requestOf(recorded.rows, op).id)!;
  const payload = (rows: Rows) => rows[save]!;
  const eventsRow = recorded.rows.find((row) => row.kind === "events" && row.events.length > 0)!;
  /** The serials of the reply to `op`'s request, which it may change. */
  const serials = (rows: Rows, op: string): number[] => {
    const pair = at(reply(rows, op), "reply", "evidence").serials;
    assert.ok(Array.isArray(pair));
    return pair;
  };
  /** Start's request made `op`'s, with `args`: the save then follows that op's reply. */
  const savedAt = (op: string, args: Record<string, number>) =>
    altered(snapshot, (rows) => Object.assign(at(request(rows, "start"), "message"), { op, args }));
  // Each altered recording with its binding, and `"replay"` where the replay refuses it: the reader refuses the rest alone.
  const cases: readonly (readonly [Binding, RecordingSnapshot, "replay"?])[] = [
    [
      "recording",
      { head: recordingHead("script", { ...BUILD, dirty: true }), rows: snapshot.rows },
    ],
    // Written by another revision of the page's code.
    [
      "recording",
      { head: recordingHead("script", { ...BUILD, commit: "0000000" }), rows: snapshot.rows },
    ],
    ["rowBounds", { head: snapshot.head, rows: snapshot.rows.slice(0, target - 1) }],
    [
      "rowBounds",
      {
        head: snapshot.head,
        rows: snapshot.rows.map((row, index) => (index === 2 ? { ...at(row), ordinal: 99 } : row)),
      },
    ],
    // A row of a kind the reader does not know, among the rows the span reads.
    ["rowBounds", altered(snapshot, (rows) => void (rows[eventsRow.ordinal - 1]!.kind = "note"))],
    [
      "immutableWire",
      altered(snapshot, (rows) => void (request(rows, "beginCatchUp").inexact = true)),
    ],
    [
      "immutableWire",
      // NaN where the row's JSON, and so every digest over it, says null.
      {
        head: snapshot.head,
        rows: snapshot.rows.map((row) =>
          at(row).ordinal === requestOf(recorded.rows, "beginCatchUp").ordinal
            ? { ...at(row), message: { ...at(row, "message"), args: { targetMs: Number.NaN } } }
            : row,
        ),
      },
    ],
    [
      "postedDisposition",
      altered(snapshot, (rows) => {
        // The receipt's row holds a row of another lineage instead.
        const row = reply(rows, "viewCalls");
        for (const key of Object.keys(row)) if (key !== "ordinal") delete row[key];
        Object.assign(row, { kind: "events", lineage: "other", from: 0, through: 0, events: [] });
      }),
    ],
    [
      "receipt",
      altered(
        snapshot,
        (rows) => void (request(rows, "captureKeep").id = request(rows, "viewCalls").id),
      ),
    ],
    [
      "receipt",
      // A reply to no request the connection posted.
      altered(snapshot, (rows) => {
        const row = reply(rows, "captureKeep");
        row.id = 999;
        at(row, "reply").id = 999;
      }),
    ],
    [
      "accountedPrefix",
      {
        head: snapshot.head,
        rows: snapshot.rows.map((row, index) =>
          index === target - 2 ? { ...at(row), lineage: "damaged" } : row,
        ),
      },
    ],
    ["descriptorPayload", altered(snapshot, (rows) => void (payload(rows).descriptor = 1))],
    [
      "saveRequest",
      altered(snapshot, (rows) => void delete at(request(rows, "start"), "message").saves),
    ],
    // A save after a catch-up's begin on the release build, or after a step that left its copy running.
    ["settledCapture", savedAt("beginCatchUp", { targetMs: 0 })],
    ["settledCapture", savedAt("stepCatchUp", { budgetMs: 0 })],
    [
      "saveContext",
      altered(snapshot, (rows) => {
        at(payload(rows), "context").version = 2;
        redigested(rows, save);
      }),
    ],
    [
      "saveDigest",
      altered(snapshot, (rows) => void (payload(rows).save = `${String(payload(rows).save)} `)),
    ],
    [
      "saveBytes",
      altered(snapshot, (rows) => {
        payload(rows).save = "{}";
        redigested(rows, save);
      }),
      // The save's own validation at install.
      "replay",
    ],
    [
      "saveRevision",
      altered(snapshot, (rows) => {
        rows[save - 1]!.revision = Number(rows[save - 1]!.revision) + 1;
        redigested(rows, save);
      }),
    ],
    [
      "saveEventCursor",
      altered(snapshot, (rows) => {
        rows[save - 1]!.delivered = Number(rows[save - 1]!.delivered) + 1;
        redigested(rows, save);
      }),
    ],
    [
      "saveLineage",
      altered(snapshot, (rows) => void (at(reply(rows, "adoptCatchUp"), "reply").session = "s9")),
    ],
    ["saveWitness", altered(snapshot, (rows) => void (rows[save - 1]!.witness = target))],
    [
      "eventContents",
      altered(snapshot, (rows) => {
        const row = rows[eventsRow.ordinal - 1]!;
        Object.assign(row, { from: 1, through: Number(row.through) + 1 });
      }),
    ],
    [
      "eventContents",
      // The lineage's last events row holds none: its events end before the target's.
      altered(snapshot, (rows) => {
        const last = rows.filter((row) => row.kind === "events").at(-1)!;
        Object.assign(last, { events: [], through: last.from });
      }),
    ],
    [
      "eventContents",
      // A delta of the same shape that the replay hands out otherwise.
      altered(snapshot, (rows) => {
        const events = rows.filter((row) => row.kind === "events").at(-1)!.events;
        assert.ok(Array.isArray(events));
        const last: unknown = events.at(-1);
        assert.ok(isRecord(last));
        last.text = "not b";
      }),
      "replay",
    ],
    [
      "artifacts",
      altered(snapshot, (rows) => {
        at(payload(rows), "context").release = null;
        redigested(rows, save);
      }),
    ],
    ["target", altered(snapshot, (rows) => void (rows[target - 1]!.revision = 99))],
    [
      "suffix",
      altered(snapshot, (rows) => void delete at(reply(rows, "viewCalls"), "reply").evidence),
    ],
    [
      "suffix",
      // The step began before the begin settled, by the serials: the same serials, settled in order, at once.
      altered(snapshot, (rows) => {
        const [begun, ended] = serials(rows, "beginCatchUp");
        const [stepped, settled] = serials(rows, "stepCatchUp");
        assert.equal(stepped, ended! + 1);
        at(reply(rows, "beginCatchUp"), "reply", "evidence").serials = [begun, stepped];
        at(reply(rows, "stepCatchUp"), "reply", "evidence").serials = [ended, settled];
      }),
    ],
    [
      "suffix",
      // The begin's reply recorded first, though by the serials it settled after the step's.
      altered(snapshot, (rows) => {
        const begun = serials(rows, "beginCatchUp");
        at(reply(rows, "beginCatchUp"), "reply", "evidence").serials = serials(rows, "stepCatchUp");
        at(reply(rows, "stepCatchUp"), "reply", "evidence").serials = begun;
      }),
    ],
    [
      "suffix",
      // The begin's reply row after the step's, its serials as the host gave them: the step's settled after it.
      altered(snapshot, (rows) => {
        const [begun] = rows.splice(rows.indexOf(reply(rows, "beginCatchUp")), 1);
        rows.splice(rows.indexOf(reply(rows, "stepCatchUp")) + 1, 0, begun!);
        renumbered(rows);
      }),
    ],
    [
      "outcome",
      altered(
        snapshot,
        (rows) => void (at(reply(rows, "captureKeep"), "reply", "error").message = "other"),
      ),
      "replay",
    ],
    [
      "candidate",
      altered(snapshot, (rows) => void (rows[target - 1]!.publication = "0".repeat(64))),
      "replay",
    ],
  ];
  for (const [binding, changed, by] of cases)
    await refusedBy(binding, async () =>
      by === "replay"
        ? replayTo(changed, save, target, fixture.loader)
        : proveSpan(changed, save, target, BUILD),
    );
  // The proved span holds its own copy of what it checked: a later change to the recording changes none of it.
  const proved = proveSpan(snapshot, save, target, BUILD);
  const checked = structuredClone(proved.anchor.context);
  at(snapshot.rows[save], "context", "random").changed = true;
  assert.deepEqual(proved.anchor.context, checked);
});

test("a save after its session's halt is refused: the host takes no save of a halted session", async () => {
  const recorded = await record(SCRIPT, async ({ live, started }) => live.halt(started));
  const start = requestOf(recorded.rows, "start");
  const halt = requestOf(recorded.rows, "halt");
  // The halt's rows moved before Start's, each row renumbered: as if the save followed a halted session's reply.
  let moved = (ordinal: number) => ordinal;
  const changed = altered(recorded.snapshot, (rows) => {
    const replyOf = (id: number) => rows.find((row) => row.kind === "reply" && row.id === id)!;
    // Start ran from serial `from` to `from + 1`, and the halt from `from + 2` to `from + 3`: the halt now first.
    const started = at(replyOf(start.id), "reply", "evidence");
    const halted = at(replyOf(halt.id), "reply", "evidence");
    assert.ok(Array.isArray(started.serials) && Array.isArray(halted.serials));
    const from = Number(started.serials[0]);
    assert.deepEqual(halted.serials, [from + 2, from + 3]);
    started.serials = [from + 2, from + 3];
    halted.serials = [from, from + 1];
    const halting = [rows.find((row) => row.ordinal === halt.ordinal)!, replyOf(halt.id)];
    const rest = rows.filter((row) => !halting.includes(row));
    rest.splice(
      rest.findIndex((row) => row.ordinal === start.ordinal),
      0,
      ...halting,
    );
    rows.splice(0, rows.length, ...rest);
    moved = renumbered(rows);
  });
  await refusedBy("settledCapture", () =>
    replayTo(changed, moved(recorded.saves[0]!), moved(recorded.witnesses[0]!)),
  );
});

test("a halt that reached the host while an awaited request ran is a fence the span refuses; halts out of their order are refused", async () => {
  const { loader } = served(SCRIPT);
  const loading = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const gated: PlayerOpsContext["packageBuild"] = async (id, form) => {
    if (form === "debug") {
      loading.resolve();
      await gate.promise;
    }
    return loader(id, form);
  };
  const recorded = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      const other = await live.start(plan, START, false);
      const stepping = live.request(started, "debugStep", null);
      await loading.promise;
      const stopped = live.halt(other);
      gate.resolve();
      await Promise.all([stepping, stopped]);
      await observe(live, started, 10_500);
      shown();
    },
    { loader: gated, everySave: true },
  );
  await refusedBy("fence", () =>
    replayTo(recorded.snapshot, recorded.saves[0]!, recorded.witnesses.at(-1)!),
  );
  // A fence after the target refuses no span to it, also where Start's witness was written after the fence.
  let moved = (ordinal: number) => ordinal;
  const shownLate = altered(recorded.snapshot, (rows) => {
    const [witness] = rows.splice(recorded.witnesses[0]! - 1, 1);
    // After both replies: the stepped request's, which the halt reached while it ran, and the halt's.
    const after = Math.max(
      ...["halt", "debugStep"].map((op) =>
        rows.findIndex((row) => row.kind === "reply" && row.id === requestOf(recorded.rows, op).id),
      ),
    );
    rows.splice(after + 1, 0, witness!);
    moved = renumbered(rows);
  });
  await replayTo(shownLate, moved(recorded.saves[0]!), moved(recorded.witnesses[0]!));
  // A fence before the save refuses it too; the halt's receipt written at the step's own serial, it is one recorded twice.
  const later = saveAfter(recorded, "observeTime");
  const target = recorded.witnesses.at(-1)!;
  await refusedBy("fence", () => replayTo(recorded.snapshot, later, target));
  const twice = altered(recorded.snapshot, (rows) => {
    const replyOf = (op: string) =>
      at(
        rows.find((row) => row.kind === "reply" && row.id === requestOf(recorded.rows, op).id)!,
        "reply",
        "evidence",
      );
    const halted = replyOf("halt").serials;
    const stepped = replyOf("debugStep").serials;
    assert.ok(Array.isArray(halted) && Array.isArray(stepped));
    halted[0] = stepped[0];
  });
  await refusedBy("suffix", () => replayTo(twice, later, target));
  // A halt posted before the target's reply whose acknowledgement the recording lacks may have taken effect.
  const halt = requestOf(recorded.rows, "halt");
  await refusedBy("postedDisposition", () =>
    replayTo(
      altered(recorded.snapshot, (rows) => {
        const acknowledgement = rows.find((row) => row.kind === "reply" && row.id === halt.id)!;
        for (const key of Object.keys(acknowledgement))
          if (key !== "ordinal") delete acknowledgement[key];
        Object.assign(acknowledgement, {
          kind: "events",
          lineage: "other",
          from: 0,
          through: 0,
          events: [],
        });
      }),
      recorded.saves[0]!,
      recorded.witnesses.at(-1)!,
    ),
  );
  // Two halts with a request between, the second halt's receipt recorded before the first's; every reply still
  // settles in its row's order, each within its own interval.
  const halting = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      const first = await live.start(plan, START, false);
      const second = await live.start(plan, START, false);
      await live.halt(first);
      await observe(live, started, 5_000);
      await live.halt(second);
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true },
  );
  const swapped = altered(halting.snapshot, (rows) => {
    const evidence = [
      ["halt", 0],
      ["observeTime", 0],
      ["halt", 1],
    ].map(([op, nth]) => {
      const { id } = requestOf(halting.rows, String(op), Number(nth));
      return at(
        rows.find((row) => row.kind === "reply" && row.id === id),
        "reply",
        "evidence",
      );
    });
    const [first, between, second] = evidence;
    const started = first!.serials;
    assert.ok(Array.isArray(started));
    const from = Number(started[0]);
    assert.deepEqual(
      evidence.map(({ serials }) => serials),
      [
        [from, from + 1],
        [from + 2, from + 3],
        [from + 4, from + 5],
      ],
    );
    second!.serials = [from, from + 5];
    first!.serials = [from + 1, from + 2];
    between!.serials = [from + 3, from + 4];
  });
  await refusedBy("suffix", async () =>
    proveSpan(swapped, halting.saves[0]!, halting.witnesses.at(-1)!, BUILD),
  );
});

/** Debug's view of a session: its messages and live variables, no selection, image or tree. */
const VIEW = {
  messages: { limit: 20, openNewest: true },
  selected: null,
  variables: { filter: "", pages: {} },
  image: false,
  trees: {},
};

test("each census class replays through the host's admission: reads, a fork before a read, refusals, and what a save does not hold", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      // A read of the session, untraced; a generated session's refusal; a malformed request of what no save holds.
      await live.debugView(live.latest(started) ?? started, VIEW, null);
      await assert.rejects(live.client.request("historyTimeline", { history: 1 }));
      // EVIDENCE: fixture: malformed on purpose, as a page bug would send it.
      await assert.rejects(
        live.client.request("prepare", { source: null } as never),
        (error) => error instanceof BridgeRequestError && error.code === "arguments",
      );
      // Choose outcomes on: the next op forks the release session into its loaded debug form, then a read.
      await live.client.request("loadDebugForm", { plan });
      const owner = live.claim(PLAYROOM);
      await live.client.request(
        "randomControl",
        { intent: intentOf(live, owner, []) },
        { after: started.id },
      );
      await live.viewCalls(started, true);
      await observe(live, started, 10_500);
      shown();
      // A plan prepared again: an op whose effect rests on what no save holds.
      await preparedBuild(live, generatedBuildOf(SCRIPT));
      await observe(live, started, 15_000);
      shown();
    },
    // A Start its Playroom holds, whose random control reaches it once Choose outcomes is on.
    { begin: (live, plan) => live.start(plan, START, false, { owner: live.claim(PLAYROOM) }) },
  );
  const [, admitted, preparedAgain] = recorded.witnesses;
  const { span, candidate } = await replayTo(recorded.snapshot, recorded.saves[0]!, admitted!);
  assert.deepEqual(
    stepsOf(span).map(({ envelope }) => envelope.op),
    [
      "debugView",
      "historyTimeline",
      "prepare",
      "loadDebugForm",
      "randomControl",
      "viewCalls",
      "observeTime",
    ],
  );
  assert.equal(
    candidate.runner.engine.runtimeAt(candidate.runner).debug,
    true,
    "the replay forked as the live session did",
  );
  await refusedBy("outcome", () => replayTo(recorded.snapshot, recorded.saves[0]!, preparedAgain!));
  // The debug form that the recording loaded after its save, with another module.
  const { loader } = served(SCRIPT);
  await refusedBy("artifacts", () =>
    replayTo(recorded.snapshot, recorded.saves[0]!, admitted!, async (id, form) => {
      const build = await loader(id, form);
      return "table" in build && form === "debug"
        ? withFile(build, "module", `${build.module}\n`)
        : build;
    }),
  );
});

test("a save with a trace armed to restart replays", async () => {
  const tracing = (live: PlayerBridge, on: boolean) => ({ on, intent: live.nextHistoryIntent() });
  const restarted = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      await live.client.request("loadDebugForm", { plan });
      await live.client.request("debugTracing", tracing(live, true));
      await live.request(started, "restartTrace", { tracing: tracing(live, true) });
      await live.debugView(live.latest(started) ?? started, VIEW, null);
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true },
  );
  const armed = saveAfter(restarted, "restartTrace");
  assert.deepEqual(at(restarted.rows[armed]!, "context", "trace"), {
    on: true,
    intent: 2,
    armed: true,
  });
  await replayTo(restarted.snapshot, armed, restarted.witnesses.at(-1)!);
});

test("a view compares the live variables, not what shows the trace: a trace begun before the save replays", async () => {
  const script =
    'let n = 1\nsay "a ${n}", instant\nwait 10 s\nn = 2\nsay "b ${n}", instant\nwait 10 s\nexit';
  const { loader } = served(script);
  const traced = await record(
    script,
    async ({ live, plan, started, shown }) => {
      await live.client.request("loadDebugForm", { plan });
      await live.client.request("debugTracing", { on: true, intent: live.nextHistoryIntent() });
      await observe(live, started, 10_500);
      await live.debugView(live.latest(started) ?? started, { ...VIEW, image: true }, null);
      await observe(live, started, 15_000);
      shown();
    },
    { everySave: true, loader },
  );
  const save = saveAfter(traced, "observeTime");
  const target = traced.witnesses.at(-1)!;
  // The live trace holds the records before the save, `n`'s first version among them; the replay's begins at the save.
  await replayTo(traced.snapshot, save, target, loader);
  const { id } = requestOf(traced.rows, "debugView");
  type Edit = (
    view: Record<string, unknown>,
    group: Record<string, unknown>,
    n: Record<string, unknown>,
  ) => void;
  const changed = (edit: Edit) =>
    altered(traced.snapshot, (rows) => {
      const view = at(
        rows.find((row) => row.kind === "reply" && row.id === id)!,
        "reply",
        "result",
      );
      const group: unknown = Array.isArray(view.variables) ? view.variables[0] : null;
      assert.ok(isRecord(group) && Array.isArray(group.variables));
      const n: unknown = group.variables.find(
        (each: unknown) => isRecord(each) && each.name === "n",
      );
      assert.ok(isRecord(n));
      edit(view, group, n);
    });
  // The closed list of 73342: each field changed, the view still replays.
  const leftOut: [string, Edit][] = [
    ["trace", (view) => void (view.traceId = 99)],
    ["status", (view) => void (view.status = null)],
    ["selection", (view) => void (view.selected = { origin: { kind: "none" }, rows: null })],
    ["messages", (view) => void (view.messages = null)],
    ["image", (view) => void (view.image = null)],
    ["record", (_, __, n) => void (n.record = 99)],
    ["rows", (_, __, n) => void (n.rows = [])],
  ];
  for (const [field, edit] of leftOut) {
    await replayTo(changed(edit), save, target, loader).catch((error: unknown) => {
      assert.fail(`${field}: ${String(error)}`);
    });
  }
  // Every other field, one the reply does not have among them, is compared.
  const compared: [string, Edit][] = [
    ["revision", (view) => void (view.revision = Number(view.revision) + 1)],
    ["label", (_, group) => void (group.label = "other")],
    ["total", (_, group) => void (group.total = 9)],
    ["name", (_, __, n) => void (n.name = "m")],
    ["value", (_, __, n) => void (n.value = "3")],
    ["truncation", (_, __, n) => void (n.truncated = true)],
    ["another field", (view) => void (view.later = 1)],
  ];
  for (const [field, edit] of compared) {
    await refusedBy("outcome", () => replayTo(changed(edit), save, target, loader)).catch(
      (error: unknown) => assert.fail(`${field}: ${String(error)}`),
    );
  }
});

test("a trace's ID replays as the trace it names, one to one over the span", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      const tracing = (on: boolean) =>
        live.client.request("debugTracing", { on, intent: live.nextHistoryIntent() });
      await live.client.request("loadDebugForm", { plan });
      await tracing(true);
      await tracing(false);
      await observe(live, started, 5_000);
      // Traces 2 and 3 live; the replay, whose save holds no count of traces, numbers them 1 and 2.
      await tracing(true);
      await tracing(false);
      await tracing(true);
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true },
  );
  const anchor = saveAfter(recorded, "observeTime");
  const target = recorded.witnesses.at(-1)!;
  const ids = recorded.rows.flatMap((row) => {
    const result = row.kind === "reply" ? at(row, "reply").result : null;
    return isRecord(result) && "traceId" in result ? [result.traceId] : [];
  });
  assert.deepEqual(ids, [1, null, 2, null, 3]);
  await replayTo(recorded.snapshot, anchor, target);
  // Recorded trace 3 given the number of trace 2: two replayed traces for one recorded.
  const twice = altered(recorded.snapshot, (rows) => {
    const replies = rows.filter((row) => isRecord(row.reply) && isRecord(row.reply.result));
    const last = replies.findLast((row) => at(row, "reply", "result").traceId === 3)!;
    at(last, "reply", "result").traceId = 2;
  });
  await assert.rejects(
    replayTo(twice, anchor, target),
    (error) =>
      error instanceof Unavailable &&
      error.binding === "outcome" &&
      /paired with others/u.test(error.message),
  );
});

test("a site whose history the save holds in part gives no candidate until a reset: no read of its counts, no runner at the target, also where a reset follows the read", async () => {
  // 1,150 draws by 11.5 s, past the 1,000 outcomes a save counts; 50 more after.
  const draws =
    "repeat 1200 {\n  let n = randomInteger(1..=1000000)\n  wait 10 ms\n}\nwait 10 s\nexit";
  for (const reset of ["none", "first", "after"] as const) {
    const recorded = await record(
      draws,
      async ({ live, plan, started, shown }) => {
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
        await observe(live, started, 11_500);
        await control("untried", reset === "first" ? 1 : 0);
        await observe(live, started, 12_000);
        // The untried draws read the partial counts; the reset after them does not undo that.
        if (reset === "after") {
          await control("untried", 1);
          await observe(live, started, 12_500);
        }
        shown();
      },
      {
        everySave: true,
        loader: served(draws).loader,
        // Started with the site on Random, so that its draws go on by themselves and enter its history.
        begin: async (live, plan) => {
          const owner = live.claim(PLAYROOM);
          const intent = intentOf(live, owner, [[await siteOf(live, plan), "random"]]);
          return live.start(plan, START, false, { owner, intent });
        },
      },
    );
    const anchor = saveAfter(recorded, "observeTime");
    const sites = at(recorded.rows[anchor]!, "context", "random", "history").sites;
    assert.ok(Array.isArray(sites));
    const [site]: unknown[] = sites;
    assert.ok(isRecord(site));
    assert.equal(site.complete, false, "the site took more outcomes than a save counts");
    const replay = (from: number) => () =>
      replayTo(recorded.snapshot, from, recorded.witnesses.at(-1)!, served(draws).loader);
    // The exact anchor of the target: no count is read, and the runner would read them at its next draw.
    const exact = saveAfter(recorded, "observeTime", 1);
    if (reset === "first") {
      await replay(anchor)();
      await replay(exact)();
    } else if (reset === "none") {
      await refusedBy("random", replay(anchor));
      await refusedBy("random", replay(exact));
    } else await refusedBy("random", replay(anchor));
  }
});

test("the span after a Start save replays to the adopted catch-up: the malformed read refused again, then b", async () => {
  const recorded = await record(SCRIPT, caughtUp);
  const { span, candidate } = await replayTo(
    recorded.snapshot,
    recorded.saves[0]!,
    recorded.witnesses[1]!,
  );
  assert.deepEqual(
    stepsOf(span).map(({ envelope }) => envelope.op),
    ["viewCalls", "captureKeep", "beginCatchUp", "stepCatchUp", "adoptCatchUp"],
  );
  assert.deepEqual(says(candidate.runner.events), ["a", "b"]);
});

test("a viewed reply's save names the witness before it or its own, as they arrived; either anchors its target, as an earlier save does; rows against that order are refused", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, started, shown }) => {
      await live.viewCalls(started, false);
      await observe(live, started, 5_000);
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true },
  );
  // Here the save arrived before the page showed the reply, its events and then its witness: it names Start's witness.
  const save = saveAfter(recorded, "observeTime", 1);
  const [first, target] = recorded.witnesses;
  assert.deepEqual(
    [
      at(recorded.rows[save - 1]).witness,
      ...recorded.rows.slice(save, save + 3).map(({ kind }) => kind),
    ],
    [first, "savePayload", "events", "witness"],
  );
  // The page that showed the reply first wrote its events and witness before the save, which names that witness.
  const shownFirst = altered(recorded.snapshot, (rows) => {
    const [descriptor, payload, events, witness] = rows.splice(save - 1, 4);
    rows.splice(save - 1, 0, events!, witness!, descriptor!, payload!);
    rows.forEach((row, index) => (row.ordinal = index + 1));
    Object.assign(descriptor!, { witness: save + 1 });
    Object.assign(payload!, { descriptor: save + 2 });
  });
  const exact = await replayTo(recorded.snapshot, save, target!);
  const reordered = await replayTo(shownFirst, save + 2, save + 1);
  // The Start save is an earlier anchor of the same target: two steps to the same revision, events and state.
  const earlier = await replayTo(recorded.snapshot, recorded.saves[0]!, target!);
  assert.deepEqual(
    [exact, reordered, earlier].map(({ span }) => stepsOf(span).length),
    [0, 0, 3],
  );
  for (const { candidate } of [exact, reordered, earlier]) {
    assert.equal(candidate.revision, exact.candidate.revision);
    assert.deepEqual(says(candidate.runner.events), ["a", "b"]);
    assert.deepEqual(candidate.runner.state, exact.candidate.runner.state);
  }
  // The witness written before the save, changed after: only the descriptor's prefix names it.
  const shownChanged = {
    head: shownFirst.head,
    rows: shownFirst.rows.map((row, index) =>
      index === save ? { ...at(row), publication: "0".repeat(64) } : row,
    ),
  };
  await refusedBy("accountedPrefix", async () =>
    proveSpan(shownChanged, save + 2, save + 1, BUILD),
  );
  // Start's witness of the target's lineage, its receipt named on another connection.
  const joined = altered(
    recorded.snapshot,
    (rows) => void (at(rows[first! - 1], "receipt").connection = "c2"),
  );
  await refusedBy("saveLineage", async () => proveSpan(joined, recorded.saves[0]!, target!, BUILD));
  // The viewless save after `viewCalls` naming a witness of its own reply, written after that reply.
  const viewless = saveAfter(recorded, "viewCalls");
  const { id: callsId } = requestOf(recorded.rows, "viewCalls");
  const calls = recorded.rows.find((row) => row.kind === "reply" && row.id === callsId)!;
  let moved = (ordinal: number) => ordinal;
  const ownWitness = altered(recorded.snapshot, (rows) => {
    // Ordinal 0 is no row's: `renumbered` gives the witness its place after the reply.
    const own = { ...structuredClone(rows[first! - 1]!), ordinal: 0 };
    Object.assign(at(own, "receipt"), { id: callsId, ordinal: calls.ordinal });
    const descriptor = rows[viewless - 1]!;
    rows.splice(calls.ordinal, 0, own);
    moved = renumbered(rows);
    descriptor.witness = own.ordinal;
  });
  await refusedBy("saveWitness", async () =>
    proveSpan(ownWitness, moved(viewless), moved(target!), BUILD),
  );
});

test("a later save names no earlier target: the target is refused", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, started }) => void (await observe(live, started, 5_000)),
    { everySave: true },
  );
  await refusedBy("target", () =>
    replayTo(recorded.snapshot, saveAfter(recorded, "observeTime"), recorded.witnesses[0]!),
  );
});

test("a request posted before the save's reply that ran after it is in the span, and the replay runs it", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      // Posted before the observation's reply arrives, run after it in the host's order.
      await Promise.all([
        observe(live, started, 5_000),
        live.client.request("planMetadata", { plan }),
      ]);
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true },
  );
  const anchor = saveAfter(recorded, "observeTime");
  const crossed = requestOf(recorded.rows, "planMetadata");
  const anchorReply = recorded.rows.find(
    (row) => row.kind === "reply" && row.id === requestOf(recorded.rows, "observeTime").id,
  )!;
  assert.ok(crossed.ordinal < anchorReply.ordinal, "the crossing request is recorded first");
  const { span, candidate } = await replayTo(recorded.snapshot, anchor, recorded.witnesses.at(-1)!);
  assert.deepEqual(
    stepsOf(span).map(({ envelope }) => envelope.op),
    ["planMetadata", "observeTime"],
  );
  assert.deepEqual(says(candidate.runner.events), ["a", "b"]);
});

test("a witness of another connection's session with the same IDs is no target of the save", async () => {
  const head = recordingHead("script", BUILD);
  const journal = new RecordingJournal(Infinity, () => {}, head);
  const rows: WireRow[] = [];
  journal.bind({ add: (batch) => Promise.resolve(void rows.push(...batch)) });
  const witnesses = new PublicationWitnesses(
    (() => {
      let lineage = 0;
      return () => `l${(lineage += 1)}`;
    })(),
  );
  for (const connection of ["c1", "c2"]) {
    const live = createInProcessBackend(BUILD, {
      packageBuild: served(SCRIPT).loader,
      journal: connectionJournal(
        connection,
        () => journal,
        (on, from, session) => witnesses.latest(on, from, session),
      ),
      saves: new SaveSpacing(() => 0),
    });
    witnesses.witness(
      await live.start(await preparedBuild(live, generatedBuildOf(SCRIPT)), START, false),
    );
  }
  await journal.settled();
  const snapshot = { head, rows: JSON.parse(JSON.stringify(rows)) };
  const [c1Save] = ordinals(rows, "save");
  const [, c2Witness] = ordinals(rows, "witness");
  await refusedBy("target", () => replayTo(snapshot, c1Save!, c2Witness!));
});

test("a catch-up's steps replay by their recorded quota: none to copy, more, done, done again, and dropped by input", async () => {
  const recorded = await record(SCRIPT, async ({ live, started, shown }) => {
    const step = (budgetMs: number) => live.request(started, "stepCatchUp", { budgetMs });
    await step(60_000);
    await live.request(started, "beginCatchUp", { targetMs: 15_000 });
    await step(0);
    await step(60_000);
    await step(60_000);
    await observe(live, started, 2_000);
    // The observation ended the copy: no copy to step.
    await step(60_000);
    await live.request(started, "beginCatchUp", { targetMs: 10_500 });
    await step(60_000);
    await live.request(started, "adoptCatchUp", null);
    shown();
  });
  const { span, candidate } = await replayTo(
    recorded.snapshot,
    recorded.saves[0]!,
    recorded.witnesses.at(-1)!,
  );
  assert.deepEqual(
    stepsOf(span).flatMap(({ envelope, receipt }) =>
      envelope.op === "stepCatchUp" && receipt.ok
        ? [[receipt.result, receipt.progress ?? null]]
        : [],
    ),
    [
      ["dropped", null],
      ["more", 1],
      ["done", 1],
      ["done", 0],
      ["dropped", null],
      ["done", 2],
    ],
  );
  assert.deepEqual(says(candidate.runner.events), ["a", "b"]);
  // A slice status recorded otherwise is the replay's outcome, not the recording's.
  const more = requestOf(recorded.rows, "stepCatchUp", 1);
  await refusedBy("outcome", () =>
    replayTo(
      altered(recorded.snapshot, (rows) => {
        const reply = rows.find((row) => row.kind === "reply" && row.id === more.id)!;
        at(reply, "reply").result = "done";
      }),
      recorded.saves[0]!,
      recorded.witnesses.at(-1)!,
    ),
  );
  // A step that names its steps but not where it returned gives no quota.
  await refusedBy("catchUp", () =>
    replayTo(
      altered(recorded.snapshot, (rows) => {
        const reply = rows.find((row) => row.kind === "reply" && row.id === more.id)!;
        delete at(reply, "reply", "evidence").boundary;
      }),
      recorded.saves[0]!,
      recorded.witnesses.at(-1)!,
    ),
  );
  // The step replays by its quota, whatever time budget its request named.
  await replayTo(
    altered(recorded.snapshot, (rows) => {
      at(
        rows.find((row) => row.ordinal === more.ordinal)!,
        "message",
        "args",
      ).budgetMs = 60_000;
    }),
    recorded.saves[0]!,
    recorded.witnesses.at(-1)!,
  );
});

test("an op older than the latest publication replays from the earliest basis the save names, and a request of no session from none", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      await observe(live, started, 5_000);
      const basis = live.latest(started)!.revision;
      // A completion of no action the session holds changes nothing: earlier publications stay usable.
      await live.request(started, "completeStorageWrite", { actionId: 999, stored: true });
      await live.client.request("planMetadata", { plan });
      await live.request(started, "observeTime", { atMs: 10_500, media: [] }, { basis });
      shown();
    },
    { everySave: true },
  );
  const anchor = saveAfter(recorded, "completeStorageWrite");
  const payload = recorded.rows[anchor]!;
  assert.ok(payload.kind === "savePayload");
  const { lowest } = payload.context;
  const descriptor = recorded.rows[anchor - 1]!;
  assert.ok(descriptor.kind === "save");
  assert.ok(
    typeof lowest === "number" && lowest < descriptor.revision,
    "the save keeps an older basis",
  );
  const { candidate } = await replayTo(recorded.snapshot, anchor, recorded.witnesses.at(-1)!);
  assert.deepEqual(says(candidate.runner.events), ["a", "b"]);
});

test("a debug form's load replays as recorded: cached unavailable, and a rejected load retried", async () => {
  // The server has no debug form: the load's unavailability is cached in the save's context.
  const none = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      await live.client.request("loadDebugForm", { plan });
      await observe(live, started, 10_500);
      shown();
    },
    { loader: served(SCRIPT, { reason: "No debug form here." }).loader, begin: chosenStart },
  );
  const cell = at(none.rows[none.saves[0]!]!, "context", "form", "cell");
  assert.deepEqual(cell, { kind: "unavailable", reason: "No debug form here." });
  await replayTo(
    none.snapshot,
    none.saves[0]!,
    none.witnesses.at(-1)!,
    served(SCRIPT, { reason: "No debug form here." }).loader,
  );

  // The first load rejects, uncached; the next one loads.
  const { loader } = served(SCRIPT);
  let rejected = false;
  const flaky: PlayerOpsContext["packageBuild"] = (id, form) => {
    if (form === "debug" && !rejected) {
      rejected = true;
      return Promise.reject(new Error("The server did not answer."));
    }
    return loader(id, form);
  };
  const retried = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      await assert.rejects(live.client.request("loadDebugForm", { plan }));
      await live.client.request("loadDebugForm", { plan });
      await observe(live, started, 10_500);
      shown();
    },
    { loader: flaky },
  );
  const { candidate } = await replayTo(
    retried.snapshot,
    retried.saves[0]!,
    retried.witnesses.at(-1)!,
  );
  assert.deepEqual(says(candidate.runner.events), ["a", "b"]);
});

test("Step armed while waiting is in the save's context, and the replay stops where the live session stopped", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, started, shown }) => {
      await live.request(started, "debugStep", null);
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true, begin: chosenStart },
  );
  const anchor = saveAfter(recorded, "debugStep");
  assert.equal(at(recorded.rows[anchor]!, "context").stepping, true);
  const { candidate } = await replayTo(recorded.snapshot, anchor, recorded.witnesses.at(-1)!);
  assert.equal(candidate.revision, at(recorded.rows[recorded.witnesses.at(-1)! - 1]!).revision);
});

test("Choose outcomes bound before the save holds the replay's draw, and forks a release session into its debug form after another Playroom's claim", async () => {
  const roll =
    'say "a", instant\nwait 10 s\nlet n = randomInteger(1..=6)\nsay "rolled ${n}", instant\nexit';
  const recorded = await record(
    roll,
    async ({ live, started, shown }) => {
      await observe(live, started, 5_000);
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true, begin: chosenStart, loader: served(roll).loader },
  );
  const anchor = saveAfter(recorded, "observeTime");
  assert.equal(at(recorded.rows[anchor]!, "context", "random").bound, true);
  const { candidate } = await replayTo(
    recorded.snapshot,
    anchor,
    recorded.witnesses.at(-1)!,
    served(roll).loader,
  );
  assert.deepEqual(says(candidate.runner.events), ["a"]);
  // Bound to a release session, deciding nothing; the next owner's control is off, and its op forks into the loaded form.
  const first = Symbol("first Playroom");
  const handedOver = await record(
    SCRIPT,
    async ({ live, plan, started, shown }) => {
      const owner = live.claim(first);
      await live.client.request(
        "randomControl",
        { intent: intentOf(live, owner, []) },
        { after: started.id },
      );
      await observe(live, started, 2_000);
      live.unclaim(first);
      const next = live.claim(PLAYROOM);
      await live.client.request(
        "randomControl",
        { intent: intentOf(live, next, null) },
        { after: started.id },
      );
      await live.client.request("loadDebugForm", { plan });
      await observe(live, started, 10_500);
      shown();
    },
    {
      everySave: true,
      begin: (live, plan) => live.start(plan, START, false, { owner: live.claim(first) }),
    },
  );
  const bound = saveAfter(handedOver, "observeTime");
  assert.deepEqual(at(handedOver.rows[bound]!, "context", "form").debug, false);
  await replayTo(handedOver.snapshot, bound, handedOver.witnesses.at(-1)!);
});

test("the call view the page opened before the save is in its context, and the replayed replies show it", async () => {
  const recorded = await record(
    SCRIPT,
    async ({ live, started, shown }) => {
      await live.viewCalls(started, true);
      await observe(live, started, 5_000);
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true },
  );
  const anchor = saveAfter(recorded, "observeTime");
  assert.equal(at(recorded.rows[anchor]!, "context").viewingCalls, true);
  const { span } = await replayTo(recorded.snapshot, anchor, recorded.witnesses.at(-1)!);
  assert.equal(stepsOf(span).length, 1);
});

test("a build of either form of which one file, or what it needs, is not as recorded is refused at its artifacts", async () => {
  const fixture = served(SCRIPT, withFile(generatedBuildOf(SCRIPT, "debug"), "source", "[]"));
  const { loader } = fixture;
  const recorded = await record(
    SCRIPT,
    async ({ live, started, shown }) => {
      await observe(live, started, 10_500);
      shown();
    },
    { begin: chosenStart, ...fixture },
  );
  const replay = (artifacts: ArtifactSource) =>
    replayTo(recorded.snapshot, recorded.saves[0]!, recorded.witnesses.at(-1)!, artifacts);
  await replay(loader);
  const changes: Record<string, (build: PackageBuild) => PackageBuild> = {
    table: (build) => withFile(build, "table", `${build.table} `),
    module: (build) => withFile(build, "module", `${build.module}\n`),
    source: (build) => withFile(build, "source", "[ ]"),
    needs: ({ named, ...build }) => ({
      ...build,
      named: { ...named, needs: { ...named.needs, camera: !named.needs.camera } },
    }),
  };
  for (const changed of ["release", "debug"])
    for (const [what, change] of Object.entries(changes))
      await assert.rejects(
        replay(async (id, form = "release") => {
          const build = await loader(id, form);
          return "table" in build && form === changed ? change(build) : build;
        }),
        { message: new RegExp(`The ${changed} build is not the one the recording names`, "u") },
        `${changed}: ${what}`,
      );
  // Another build of the package altogether.
  const other = served(OTHER);
  await refusedBy("artifacts", () =>
    replayTo(recorded.snapshot, recorded.saves[0]!, recorded.witnesses.at(-1)!, (_id, form) =>
      other.loader(buildId(other.release), form),
    ),
  );
});

test("a Start save is its own witnessed target, also after a later row is damaged: the restored session says a and waits", async () => {
  const recorded = await record(SCRIPT, caughtUp);
  const damaged = [...recorded.snapshot.rows.slice(0, -1), { damaged: true }];
  const { span, candidate } = await replayTo(
    { head: recorded.snapshot.head, rows: damaged },
    recorded.saves[0]!,
    recorded.witnesses[0]!,
  );
  assert.equal(stepsOf(span).length, 0);
  assert.equal(candidate.revision, span.target.revision);
  assert.deepEqual(says(candidate.runner.events), ["a"]);
});

test("a view's frames replay as the frames they name, one to one over the span, and its page keys name the replay's frames", async () => {
  const lets = Array.from({ length: 25 }, (_, index) => `let v${index + 1} = ${index + 1}`);
  const framed = [
    ...lets,
    "let n = 0",
    "while n < 4 {",
    "    let inner = n",
    '    say "loop ${n}", instant',
    "    wait 2 s",
    "    n = n + 1",
    "}",
    "exit",
  ].join("\n");
  const { loader } = served(framed);
  const recorded = await record(
    framed,
    async ({ live, started, latest, shown }) => {
      await observe(live, started, 1_000);
      const first = await live.debugView(latest(), VIEW, null);
      const key = first.variables![0]!.key;
      // A second page of the top level's group, by its key.
      const paged = { ...VIEW, variables: { filter: "", pages: { [key]: 2 } } };
      // Asked by the session's own lineage, as the page asks: its page keys go to the host.
      await live.debugView(latest(), paged, latest().lineage);
      await observe(live, started, 2_500);
      await live.debugView(latest(), paged, latest().lineage);
      // A key of the same frame in another numeral form names no group: the replay sends it as it is.
      const other = { ...VIEW, variables: { filter: "", pages: { [key.replace(":", ":0")]: 2 } } };
      await live.debugView(latest(), other, latest().lineage);
      await observe(live, started, 4_500);
      shown();
    },
    { everySave: true, loader },
  );
  const before = saveAfter(recorded, "observeTime");
  const between = saveAfter(recorded, "observeTime", 1);
  const target = recorded.witnesses.at(-1)!;
  // The second view shows the group's second page in both hosts: its key was sent as the replay's frame.
  await replayTo(recorded.snapshot, before, target, loader);
  // A span whose first view already asks a page of a frame the recording's reply names, but the replay has not met.
  await assert.rejects(
    replayTo(recorded.snapshot, between, target, loader),
    (error) =>
      error instanceof Unavailable && error.binding === "outcome" && /not met/u.test(error.message),
  );
  // A view's reply, its frames given other partners.
  const alteredView = (nth: number, edit: (groups: Record<string, unknown>[]) => void) =>
    altered(recorded.snapshot, (rows) => {
      const view = requestOf(recorded.rows, "debugView", nth);
      const groups = at(
        rows.find((row) => row.kind === "reply" && row.id === view.id)!,
        "reply",
        "result",
      ).variables;
      assert.ok(Array.isArray(groups));
      edit(groups.filter(isRecord));
    });
  const variable = (groups: Record<string, unknown>[], name: string) => {
    const listed = groups[0]!.variables;
    assert.ok(Array.isArray(listed));
    const found: unknown = listed.find((each: unknown) => isRecord(each) && each.name === name);
    assert.ok(isRecord(found), name);
    return found;
  };
  const paired = (error: unknown) =>
    error instanceof Unavailable &&
    error.binding === "outcome" &&
    /paired with others/u.test(error.message);
  // Two recorded frames, one replayed frame: `v2` named in another frame than `v1`, which the replay keeps together.
  await assert.rejects(
    replayTo(
      alteredView(0, (groups) => {
        const v2 = variable(groups, "v2");
        v2.scope = Number(v2.scope) + 1000;
      }),
      before,
      target,
      loader,
    ),
    paired,
  );
  // One recorded frame, two replayed frames: the loop's `inner`, on the second page, named in the top level's frame.
  await assert.rejects(
    replayTo(
      alteredView(
        1,
        (groups) => void (variable(groups, "inner").scope = variable(groups, "v1").scope),
      ),
      before,
      target,
      loader,
    ),
    paired,
  );
});

test("each kind of Variables group key is sent as what its number names, or as written; a waiting call's group replays", async () => {
  for (const [kind, identity] of Object.entries(GROUP_KEY_KINDS)) {
    const key = identity === null ? kind : `${kind}:7`;
    const identities = new Identities();
    if (identity !== null) assert.ok(identities.pair(identity, 7, 9));
    const sent = translatedRequest(
      {
        v: BRIDGE_VERSION,
        kind: "request",
        id: 1,
        session: "s1",
        basis: 1,
        op: "debugView",
        args: { request: { ...VIEW, variables: { filter: "", pages: { [key]: 2 } } } },
      },
      {
        v: BRIDGE_VERSION,
        kind: "reply",
        ok: true,
        id: 1,
        session: "s1",
        result: { variables: [] },
        revision: 1,
        eventsThrough: null,
        view: null,
      },
      identities,
      1,
    );
    assert.deepEqual(
      Object.keys(at(sent, "args", "request", "variables", "pages")),
      [identity === null ? key : `${kind}:9`],
      kind,
    );
  }
  // The producer numbers scopes and calls from one counter: a number names one kind in each host.
  const shared = new Identities();
  assert.ok(shared.pair("scope", 3, 5));
  assert.deepEqual([shared.pair("call", 3, 6), shared.pair("call", 4, 5)], [false, false]);
  // A number past the safe integers pairs with none: the reply keeps its own key, for the comparison to refuse.
  const reply = (key: string): RecordedReply => ({
    v: BRIDGE_VERSION,
    kind: "reply",
    ok: true,
    id: 1,
    session: "s1",
    result: { variables: [{ key, variables: [] }] },
    revision: 1,
    eventsThrough: null,
    view: null,
  });
  const aligned = alignedReply(
    reply("call:2"),
    reply("call:9007199254740993"),
    new Identities(),
    1,
  );
  const groups = at(aligned, "result").variables;
  assert.ok(Array.isArray(groups));
  assert.equal(at(groups[0]).key, "call:2");
  const script = [
    "function drill(n) {",
    '  say "in", instant',
    "  wait 10 s",
    '  say "out ${n}", instant',
    "  wait 10 s",
    "}",
    "drill(1)",
    "exit",
  ].join("\n");
  const { loader } = served(script);
  const recorded = await record(
    script,
    async ({ live, started, latest, shown }) => {
      await observe(live, started, 1_000);
      await live.debugView(latest(), VIEW, null);
      await observe(live, started, 2_000);
      const view = await live.debugView(latest(), VIEW, null);
      assert.ok(view.variables!.some((group) => group.key.startsWith("call:")));
      await observe(live, started, 10_500);
      shown();
    },
    { everySave: true, loader },
  );
  await replayTo(
    recorded.snapshot,
    saveAfter(recorded, "observeTime"),
    recorded.witnesses.at(-1)!,
    loader,
  );
});

test("a witness whose receipt names a reply after the span is not the span's: as its target, or of its lineage", async () => {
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
  const [start, first] = recorded.witnesses;
  const second = requestOf(recorded.rows, "observeTime", 1);
  const later = recorded.rows.find((row) => row.kind === "reply" && row.id === second.id)!;
  // The first observation's reply moved after its witness, which names it there.
  const observation = requestOf(recorded.rows, "observeTime");
  const reply = recorded.rows.find((row) => row.kind === "reply" && row.id === observation.id)!;
  let moved = (ordinal: number) => ordinal;
  const late = altered(recorded.snapshot, (rows) => {
    const held = rows.splice(reply.ordinal - 1, 1);
    rows.splice(rows.findIndex((row) => row.ordinal === first) + 1, 0, ...held);
    moved = renumbered(rows);
  });
  await refusedBy("target", async () =>
    proveSpan(late, moved(recorded.saves[0]!), moved(first!), BUILD),
  );
  // Start's witness naming the second observation's reply, which comes after the first observation's witness.
  const joined = altered(recorded.snapshot, (rows) => {
    Object.assign(at(rows[start! - 1], "receipt"), { id: second.id, ordinal: later.ordinal });
  });
  await refusedBy("saveLineage", async () => proveSpan(joined, recorded.saves[0]!, first!, BUILD));
  // A late save naming a witness whose reply comes after the save: that witness is not one the span knows.
  const once = await record(SCRIPT, async ({ live, started, shown }) => {
    await observe(live, started, 5_000);
    shown();
  });
  const [save] = once.saves;
  const [shownStart, shownObservation] = once.witnesses;
  const answered = once.rows.find(
    (row) => row.kind === "reply" && row.id === requestOf(once.rows, "observeTime").id,
  )!;
  let held = (ordinal: number) => ordinal;
  const unknown = altered(once.snapshot, (rows) => {
    const descriptor = rows.splice(save! - 1, 2);
    const reply = rows.splice(
      rows.findIndex((row) => row.ordinal === answered.ordinal),
      1,
    );
    rows.push(...descriptor, ...reply);
    held = renumbered(rows);
    rows[held(save!) - 1]!.witness = held(shownObservation!);
  });
  await refusedBy("saveWitness", async () =>
    proveSpan(unknown, held(save!), held(shownStart!), BUILD),
  );
});
