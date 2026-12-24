import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import baseTest from "node:test";

import { connectBridge, type ClientPort } from "../../player/engine-bridge/client.js";
import { decodeMessage } from "../../player/engine-bridge/transport.js";
import type { DebugViewRequest } from "../../player/debug/debug-view.js";
import { isRecord } from "../../src/values/records.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import { type Answer, variableRows, writeVariables } from "../helpers/bridge/frozen-record.js";
import { RECORD_FROZEN, recordAgain, writeOnExit } from "../helpers/frozen-files.js";
import { clockTicket } from "../helpers/clock-ticket.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import { type PrepareResult } from "../../player/engine-bridge/player-ops.js";
import { NO_MARKS } from "../../player/debug/debug-history-marks.js";
import { type IssuedDebugView, PlayerBridge } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import { loadBuildSource } from "../../player/engine-bridge/build-source.js";
import { compileProject } from "../../src/compiler.js";
import { nextOwnerNumber } from "../../src/runtime/chain/variable-previews.js";
import { createInProcessBackend } from "../helpers/bridge/in-process.js";
import {
  VARIABLES_CASES,
  VARIABLES_OWNERSHIP,
} from "../helpers/bridge/generated-variables-cases.js";
import type { VariablesCase } from "../helpers/bridge/generated-variables-cases.js";
import {
  keptEvents,
  KeyNames,
  keptLabel,
  playVariables,
  projected,
  type ProjectedGroup,
  VARIABLES_PAGE,
  VARIABLES_START,
  variablesRequest,
  type VariablesSide,
  type VariablesStop,
} from "../helpers/bridge/generated-variables.js";
import { generatedBuildOf } from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Debug's Variables view of generated code through the bridge (#3027, step 1): at each stop of each case
 * (`generated-variables-cases.ts`), without a value trace, the answer is the case's row, recorded where the interpreter
 * answered alike; and after a keep restored on a fresh connection, where each group but the globals has a key the
 * play never gave (a page asked for before shows the first again). The read changes nothing.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);

const RECORDS = "tests/bridge/expected/player-bridge-generated-variables.json";
/** Each case's stops with their answers: the file's, or in a record run those played so far. */
const ROWS: Record<string, { label: string; answer: Answer }[]> = RECORD_FROZEN
  ? {}
  : variableRows(readFileSync(RECORDS, "utf8"));
if (RECORD_FROZEN) {
  const names = Object.keys(VARIABLES_CASES);
  writeOnExit(
    RECORDS,
    () => {
      const absent = names.filter((name) => !Object.hasOwn(ROWS, name));
      return absent.length > 0 ? `${absent.length} case(s) not played, as ${absent[0]}` : null;
    },
    () =>
      writeVariables(
        RECORDS,
        new Map(Object.entries(ROWS)),
        names,
        "node tools/test-runner/record-frozen.mjs dist/tests/bridge/player-bridge-generated-variables.test.js, after a build",
      ),
  );
}

// Checked at load, so that a name filter cannot skip it: a row for every case and a case for every row, and each block
// owner in each phase shown by some case at a stop it has.
if (!RECORD_FROZEN)
  assert.deepEqual(
    Object.keys(ROWS).sort(),
    Object.keys(VARIABLES_CASES).sort(),
    `rows and cases${recordAgain()}`,
  );
/** Asserts that each stop whose owners case `name` states is among its rows. */
const assertOwnersStops = (name: string) => {
  for (const label of Object.keys(VARIABLES_CASES[name]!.owners ?? {}))
    assert.ok(
      ROWS[name]!.some((row) => row.label === label),
      `${name} has no stop ${label}`,
    );
};
Object.keys(ROWS).forEach(assertOwnersStops);
const shown = new Set(
  Object.values(VARIABLES_CASES).flatMap((source) => Object.values(source.owners ?? {}).flat()),
);
assert.deepEqual(
  VARIABLES_OWNERSHIP.filter((owner) => !shown.has(owner)),
  [],
  "an owner's phase no case shows",
);

const projectOf = (source: VariablesCase) => ({
  files: Object.entries(source.files).map(([path, text]) => ({ path, source: text })),
});

async function preparedPackage(bridge: PlayerBridge): Promise<string> {
  const reply = await bridge.client.request("prepare", { source: { kind: "package", id: "case" } });
  // EVIDENCE: validation: `prepare` replies from the same build with its result.
  const result = reply.result as PrepareResult;
  if (result.kind !== "prepared") assert.fail(`prepare gave ${result.kind}`);
  return result.plan;
}

/** Generated code, in-process or on a Node Worker, its settlement keep its save. */
function generatedSide(worker: boolean): VariablesSide {
  return {
    async open(source) {
      const build = generatedBuildOf(projectOf(source));
      const bridge = worker
        ? new PlayerBridge(
            await connectBridge(nodeWorkerPort(PLAYER_WORKER, BUILD, { case: build }), BUILD),
          )
        : createInProcessBackend(BUILD, { packageBuild: async () => build });
      return {
        bridge,
        plan: await preparedPackage(bridge),
        close: () => bridge.client.terminate(),
      };
    },
    async settled(source, atMs) {
      const build = generatedBuildOf(projectOf(source));
      const { plan } = compileProject(projectOf(source).files);
      const held = await loadBuildSource(plan!, build.table, build.module);
      const runner = held.fresh({ seed: 1 });
      runner.run();
      runner.observeTime(atMs);
      return runner.exportSave();
    },
  };
}

/** `answer` with its keys named by first appearance in it alone, and each group but the globals cut to its first page. */
function firstPages(answer: readonly ProjectedGroup[]): ProjectedGroup[] {
  const names = new KeyNames();
  return answer.map((group) => ({
    ...group,
    key: names.name(group.key.replace("#", ":")),
    variables: group.key === "globals" ? group.variables : group.variables.slice(0, VARIABLES_PAGE),
  }));
}

/** The parts of a view no read without a trace has: each `null`, and no variable with a trace record or rows. */
function assertUntraced(view: IssuedDebugView, session: PlayerSession, where: string): void {
  const { variables, issuer, ...rest } = view;
  assert.equal(issuer, session.lineage, `${where}: the issuer`);
  assert.deepEqual(
    rest,
    {
      revision: session.revision,
      traceId: null,
      status: null,
      messages: null,
      selected: null,
      image: null,
    },
    where,
  );
  for (const group of variables ?? [])
    for (const variable of group.variables) {
      assert.equal(variable.record, null, where);
      assert.equal(variable.rows, null, where);
    }
}

/** A stop a session cannot continue from: its keep restores as `ended`. */
const ended = (status: string) => status === "halted" || status === "failed";

/** Asserts the keep of each stop was captured, a save of a session that ended included. */
function assertCaptured(stops: readonly VariablesStop[], where: string): void {
  for (const stop of stops) assert.equal(stop.keep.kind, "captured", `${where} ${stop.label}`);
}

type OwnerKind = "timer" | "button" | "cue" | "finish";

/** What a generated save holds of block owners (`chain/save.ts`): the creators, the queue and the chain's blocks. */
/** A creator as a generated save writes it into its timer's, button's or media's record: records by number. */
interface SavedCreator {
  readonly activation: number | null;
  readonly captures: readonly number[];
}

interface SavedOwners {
  readonly state: {
    readonly chain: readonly {
      readonly kind: string;
      readonly functionId?: number;
      readonly activation: number;
      readonly slots: readonly { readonly scope?: number }[];
      readonly interruption?: {
        readonly timerId?: number;
        readonly buttonId?: number;
        readonly mediaId?: number;
      };
    }[];
    readonly backgroundActions: readonly {
      readonly timer?: SavedCreator & { readonly timerId: number };
      readonly button?: SavedCreator & { readonly buttonId: number };
      readonly media?: SavedCreator & {
        readonly mediaId: number;
        readonly cues: readonly { readonly functionId: number }[];
        readonly finishFunctionId: number | null;
      };
    }[];
    readonly pendingTimerHandlers: readonly {
      readonly timerId?: number;
      readonly buttonId?: number;
      readonly mediaId?: number;
      readonly handlerFunctionId: number;
    }[];
  };
}

/**
 * Asserts each phase a case names from its stop's save: `live` a creator whose activation and shared records are open,
 * `left` one with either closed, `queued` and `running` a block so, `released` an owner an earlier stop had and this
 * one lacks. Apart, `left` asks the answer for some kept group, not the creator's own: the row asserts which it holds.
 */
function assertPhases(source: VariablesCase, stops: readonly VariablesStop[], where: string): void {
  const saves = stops.map((stop) => {
    if (stop.keep.kind !== "captured") return null;
    // EVIDENCE: fixture: a captured keep's JSON is a generated save, `SavedOwners` its parts read here.
    return (JSON.parse(stop.keep.snapshotJson) as SavedOwners).state;
  });
  const finishes = new Set(
    saves.flatMap(
      (save) => save?.backgroundActions.map((action) => action.media?.finishFunctionId) ?? [],
    ),
  );
  const mediaKind = (functionId: number | undefined): OwnerKind =>
    finishes.has(functionId) ? "finish" : "cue";
  const owners = (save: SavedOwners["state"]) => {
    const openActivations = new Set(
      save.chain.filter((frame) => frame.kind === "root").map((frame) => frame.activation),
    );
    const openScopes = new Set(
      save.chain.flatMap((frame) => frame.slots.map((slot) => slot.scope)),
    );
    const left = ({ activation, captures }: SavedCreator) =>
      (activation !== null && !openActivations.has(activation)) ||
      captures.some((record) => !openScopes.has(record));
    const of = {
      live: new Set<string>(),
      left: new Set<string>(),
      queued: new Set<string>(),
      running: new Set<string>(),
    };
    const created = (id: string, creator: SavedCreator) =>
      (left(creator) ? of.left : of.live).add(id);
    for (const { timer, button, media } of save.backgroundActions) {
      if (timer) created(`timer:${timer.timerId}`, timer);
      if (button) created(`button:${button.buttonId}`, button);
      if (media && media.cues.length > 0) created(`cue:${media.mediaId}`, media);
      if (media && media.finishFunctionId !== null) created(`finish:${media.mediaId}`, media);
    }
    const add = (
      into: Set<string>,
      ids: { timerId?: number; buttonId?: number; mediaId?: number },
      fn?: number,
    ) => {
      if (ids.timerId !== undefined) into.add(`timer:${ids.timerId}`);
      else if (ids.buttonId !== undefined) into.add(`button:${ids.buttonId}`);
      else if (ids.mediaId !== undefined) into.add(`${mediaKind(fn)}:${ids.mediaId}`);
    };
    for (const pending of save.pendingTimerHandlers)
      add(of.queued, pending, pending.handlerFunctionId);
    for (const frame of save.chain)
      if (frame.interruption) add(of.running, frame.interruption, frame.functionId);
    return of;
  };
  const seen = new Set<string>();
  for (const [index, stop] of stops.entries()) {
    const save = saves[index]!;
    const now = owners(save);
    const present = new Set([...now.live, ...now.left, ...now.queued, ...now.running]);
    const kept = (stop.view?.variables ?? []).some((group) => keptLabel(group.label));
    for (const owner of source.owners?.[stop.label] ?? []) {
      // EVIDENCE: invariant: a `VariablesOwnership` is `<kind>:<phase>`.
      const [kind, phase] = owner.split(":") as [OwnerKind, string];
      const has = (set: ReadonlySet<string>) => [...set].some((id) => id.startsWith(`${kind}:`));
      const shown =
        phase === "live"
          ? has(now.live)
          : phase === "left"
            ? has(now.left) && kept
            : phase === "queued"
              ? has(now.queued)
              : phase === "running"
                ? has(now.running)
                : [...seen].some((id) => id.startsWith(`${kind}:`) && !present.has(id));
      assert.ok(shown, `${where} ${stop.label}: ${owner} is not what the stop holds`);
    }
    for (const id of present) seen.add(id);
  }
}

/** Read again from a keep restored on a fresh connection: the cases the task names and those whose subject a restore
 * is. The state the others' restores rebuild is held by the saves of generated code (`tests/runtime/chain/`). */
const RESTORED = new Set(
  ["globalsLocals", "twice", "recursion", "loops", "block", "shared", "settlement"].concat([
    "keptRestoreOrder",
    "pagesAcrossGoto",
    "pagesSequentialCalls",
    "pagesReadBeforeCatchUp",
    "pagesReadAfterFork",
  ]),
);

for (const [name, source] of Object.entries(VARIABLES_CASES))
  for (const worker of source.worker === true ? [false, true] : [false])
    test(`Debug's Variables view of generated code, ${name}: each stop's answer is its row${RESTORED.has(name) ? ", also after a keep restored on a fresh connection" : ""}, and each owner phase it names is its save's, ${worker ? "on a Node Worker" : "in-process"}`, async () => {
      const side = generatedSide(worker);
      const names = new KeyNames();
      const { stops, connection } = await playVariables(side, source, names);
      try {
        // (a record run's first play of a case is its rows, which its play on a Worker must give again)
        if (RECORD_FROZEN && !Object.hasOwn(ROWS, name)) {
          ROWS[name] = stops.map(({ label, view }) => ({
            label,
            answer: view === null ? null : projected(view.variables!, names),
          }));
          assertOwnersStops(name);
        }
        const rows = ROWS[name]!;
        assert.deepEqual(
          stops.map((stop) => stop.label),
          rows.map((row) => row.label),
          `the stops${recordAgain()}`,
        );
        assertCaptured(stops, name);
        assertPhases(source, stops, name);
        for (const [index, stop] of stops.entries()) {
          const { answer } = rows[index]!;
          const where = `${name} ${stop.label}`;
          if (answer === null) {
            assert.equal(stop.view, null, where);
            continue;
          }
          assertUntraced(stop.view!, stop.session, where);
          assert.deepEqual(projected(stop.view!.variables!, names), answer, where + recordAgain());
          // A session that ended restores as `ended` (`player-bridge-generated.test.ts`, the call view's restores).
          if (!RESTORED.has(name) || ended(stop.session.state.status)) continue;
          if (stop.keep.kind !== "captured") continue;
          const fresh = await side.open(source);
          try {
            const planJson = // EVIDENCE: validation: `planText` replies with the held plan's text.
              (await fresh.bridge.client.request("planText", { plan: fresh.plan }))
                .result as string;
            const restored = await fresh.bridge.restoreKept(
              fresh.plan,
              planJson,
              stop.keep.snapshotJson,
              keptEvents(stop),
              NO_MARKS,
            );
            assert.equal(typeof restored, "object", where);
            if (typeof restored !== "object") continue;
            // The request the plain read sent, with its issuer: the restored session's keys may equal the play's.
            const read = source.reads?.[index] || {};
            const view = await fresh.bridge.debugView(
              restored,
              variablesRequest(read, names),
              stop.issuer,
            );
            assertUntraced(view, restored, `${where}, restored`);
            assert.deepEqual(
              projected(view.variables!, new KeyNames()),
              firstPages(answer),
              `${where}, restored`,
            );
          } finally {
            fresh.close();
          }
        }
      } finally {
        connection.close();
      }
    });

test("a read of generated code's variables leaves its keep byte-equal and its publications as a connection's that never read, at a waiting and an ended stop", async () => {
  for (const name of ["block", "fault"]) {
    const source = VARIABLES_CASES[name]!;
    const quiet: VariablesCase = {
      ...source,
      reads: Object.fromEntries(
        Array.from({ length: source.steps.length + 1 }, (_, index) => [index, false]),
      ),
    };
    const reading = await playVariables(generatedSide(false), source, new KeyNames());
    const twin = await playVariables(generatedSide(false), quiet, new KeyNames());
    try {
      assert.ok(reading.stops.every((stop) => stop.view !== null));
      assertCaptured(reading.stops, name);
      const published = (stops: typeof reading.stops) =>
        stops.map(({ session }) => ({
          revision: session.revision,
          state: session.state,
          events: session.events,
          marks: session.marks,
        }));
      assert.deepEqual(published(reading.stops), published(twin.stops), name);
      assert.deepEqual(
        reading.stops.map((stop) => stop.keep),
        twin.stops.map((stop) => stop.keep),
        name,
      );
      const { bridge, plan } = reading.connection;
      const last = reading.stops.at(-1)!.session;
      const before = await bridge.read(last, "captureKeep", { plan });
      assert.equal(before.kind, "captured", name);
      await bridge.debugView(last, variablesRequest({}, new KeyNames()), null);
      assert.deepEqual(await bridge.read(last, "captureKeep", { plan }), before, name);
    } finally {
      reading.connection.close();
      twin.connection.close();
    }
  }
});

test("generated code's view asked for no variables gives none, and nothing of the trace", async () => {
  const source = VARIABLES_CASES.globalsLocals!;
  const { connection, stops } = await playVariables(
    generatedSide(false),
    { ...source, steps: [] },
    new KeyNames(),
  );
  try {
    const answer = await connection.bridge.debugView(
      stops[0]!.session,
      {
        messages: { limit: 5, openNewest: true },
        selected: { sequence: 1, epoch: 0 },
        variables: null,
        image: true,
        trees: {},
      },
      null,
    );
    assertUntraced(answer, stops[0]!.session, "no variables");
    assert.equal(answer.variables, null);
  } finally {
    connection.close();
  }
});

/** The page counts of each `debugView` crossing `port`, in order. */
function watchedPages(port: ClientPort, pages: unknown[]): ClientPort {
  return {
    ...port,
    post: (message) => {
      const sent = decodeMessage(structuredClone(message));
      if (isRecord(sent) && sent["op"] === "debugView" && isRecord(sent["args"])) {
        // EVIDENCE: validation: `debugView`'s arguments as `PlayerBridge.debugView` sends them.
        const request = sent["args"]["request"] as DebugViewRequest;
        pages.push(request.variables?.pages ?? null);
      }
      port.post(message);
    },
  };
}

const lines = (...each: readonly string[]) => each.join("\n");
const PAGED = {
  "main.tease": lines(
    ...Array.from({ length: 25 }, (_, index) => `global g${index} = ${index}`),
    ...Array.from({ length: 25 }, (_, index) => `let first${index} = ${index}`),
    "wait 1 s",
    'goto "side.tease"',
  ),
  "side.tease": lines(
    ...Array.from({ length: 25 }, (_, index) => `let second${index} = ${index}`),
    "wait 5 s",
    "exit",
  ),
};

test("a page count of a group but the globals reaches the host only from the session that gave its key: after a restore on its Worker or on a fresh one with equal keys, from another session of the connection or with no issuer, the group shows its first page", async () => {
  const build = generatedBuildOf({
    files: Object.entries(PAGED).map(([path, source]) => ({ path, source })),
  });
  const sent: unknown[] = [];
  const open = async () => {
    const bridge = new PlayerBridge(
      await connectBridge(
        watchedPages(nodeWorkerPort(PLAYER_WORKER, BUILD, { case: build }), sent),
        BUILD,
      ),
    );
    return { bridge, plan: await preparedPackage(bridge) };
  };
  const shown = (view: IssuedDebugView) =>
    view.variables!.map(({ label, variables }) => `${label}: ${variables.length}`);
  const read = (
    bridge: PlayerBridge,
    session: PlayerSession,
    pages: Record<string, number>,
    issuer: PlayerSession["lineage"] | null,
  ) => {
    const request = variablesRequest({}, new KeyNames());
    return bridge.debugView(session, { ...request, variables: { filter: "", pages } }, issuer);
  };
  const first = await open();
  const again = await open();
  try {
    const started = await first.bridge.start(first.plan, VARIABLES_START, false);
    const before = await read(first.bridge, started, {}, null);
    const mainKey = before.variables!.find(({ label }) => label === "main.tease")!.key;
    const stale = { globals: 2, [mainKey]: 2 };
    assert.deepEqual(shown(await read(first.bridge, started, stale, before.issuer)), [
      "Globals: 25",
      "main.tease: 25",
    ]);
    await first.bridge.request(started, "observeTime", { atMs: 1000, media: [] });
    const left = first.bridge.latest(started)!;
    const keep = await first.bridge.read(left, "captureKeep", { plan: first.plan });
    assert.equal(keep.kind, "captured");
    if (keep.kind !== "captured") return;
    // On the same Worker and on a fresh one, which numbers its owners from 1 again, so that `side.tease` has the key
    // `main.tease` had.
    let issuer: PlayerSession["lineage"] | null = null;
    for (const [where, { bridge, plan }] of [
      ["same", first],
      ["fresh", again],
    ] as const) {
      // EVIDENCE: validation: `planText` replies with the held plan's text.
      const planJson = (await bridge.client.request("planText", { plan })).result as string;
      const restored = await bridge.restoreKept(
        plan,
        planJson,
        keep.snapshotJson,
        left.events.slice(0, keep.eventsThrough),
        NO_MARKS,
      );
      assert.equal(typeof restored, "object");
      if (typeof restored !== "object") return;
      sent.length = 0;
      const view = await read(bridge, restored, stale, before.issuer);
      assert.deepEqual(
        shown(view),
        ["Globals: 25", "side.tease: 20"],
        `restored on the ${where} Worker`,
      );
      assert.deepEqual(sent, [{ globals: 2 }], "the count sent");
      // Its own key, under its own issuer: the next page.
      const sideKey = view.variables!.find(({ label }) => label === "side.tease")!.key;
      assert.deepEqual(shown(await read(bridge, restored, { [sideKey]: 2 }, view.issuer)), [
        "Globals: 20",
        "side.tease: 25",
      ]);
      issuer = view.issuer;
    }
    // Another session of the connection, given a key it gave itself under the other's issuer, or under none.
    const other = await again.bridge.start(again.plan, VARIABLES_START, false);
    const its = await read(again.bridge, other, {}, null);
    const otherKey = its.variables!.find(({ label }) => label === "main.tease")!.key;
    for (const by of [issuer, null]) {
      sent.length = 0;
      assert.deepEqual(shown(await read(again.bridge, other, { [otherKey]: 2 }, by)), [
        "Globals: 20",
        "main.tease: 20",
      ]);
      assert.deepEqual(sent, [{}]);
    }
  } finally {
    first.bridge.client.terminate();
    again.bridge.client.terminate();
  }
});

test("the client refuses debugView sent by request, post, signal or a section without the mark, and the page's sources name sendDebugView only in the bridge and debugView quoted as no call's first argument", async () => {
  const build = generatedBuildOf({ files: [{ path: "main.tease", source: "wait 1 s\nexit" }] });
  const bridge = createInProcessBackend(BUILD, { packageBuild: async () => build });
  try {
    const plan = await preparedPackage(bridge);
    const session = await bridge.start(plan, VARIABLES_START, false);
    const args = { session: session.id, request: variablesRequest({}, new KeyNames()) };
    const raw = untypedClient(bridge.client);
    const refused = /'debugView' goes through the page's bridge/u;
    await assert.rejects(raw.request("debugView", args, { after: session.id }), refused);
    const posted = raw.post("debugView", args);
    assert.equal(posted.posted, false);
    if (!posted.posted) assert.match(posted.error.message, refused);
    await assert.rejects(raw.signal("debugView", args, session.id), refused);
    await assert.rejects(
      raw.section(session.id, clockTicket(), (send) => send("debugView", args, null)),
      refused,
    );
  } finally {
    bridge.client.terminate();
  }
  // Two text checks of the page's sources outside the client, not a proof of where a request comes from: the name
  // `sendDebugView` appears in the bridge alone, and no call's first argument is `debugView` quoted. A name held in a
  // variable, or a mark the code was not given, passes both.
  const root = new URL("../../../player/", import.meta.url);
  const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(ts|vue)$/u.test(file) && file !== "engine-bridge/client.ts")
    .map((file) => ({ file, text: readFileSync(new URL(file, root), "utf8") }));
  const naming = (pattern: RegExp) =>
    sources.flatMap(({ file, text }) => (pattern.test(text) ? [file] : [])).sort();
  assert.deepEqual(naming(/sendDebugView/u), ["runtime/player-bridge.ts"]);
  assert.deepEqual(naming(/[\w$]\(\s*["'`]debugView["'`]/u), []);
});

test("Debug's owner numbers never alias: each is one past the last, and none comes past the largest exact integer", () => {
  assert.equal(nextOwnerNumber(2 ** 20), 2 ** 20 + 1);
  assert.equal(nextOwnerNumber(Number.MAX_SAFE_INTEGER - 1), Number.MAX_SAFE_INTEGER);
  assert.throws(() => nextOwnerNumber(Number.MAX_SAFE_INTEGER), RangeError);
});
