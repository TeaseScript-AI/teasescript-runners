import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { ProgramFunction } from "../../../src/runtime/chain/build.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { compiled, FRESH } from "./event-holds.cases.js";
import {
  CLEANUPS,
  cell,
  cleanupBuild,
  eventName,
  type HostStep,
  impossible,
  NAMED,
  ORIGINS,
  playAll,
  playStep,
  ROWS,
  type Source,
  TRANSFERS,
} from "./transfer-cleanup-holds.cases.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Step to event at a transfer's destination (#4476): a file `goto`, a label `goto` and a file `end` from each kind of
// frame, crossed with what the cleanup ends and the destination's rows; each hold saved, restored, forked and released
// every way against the release form's play. The tables are the generator's (#4387), less a row where a cell says.

const stepToEvent = (session: GeneratedRuntimeSession) => session.stepToEvent().events;
const runOn = (session: GeneratedRuntimeSession) => session.runOn().events;
/** Step from a stop, else `run` to the next one, Step armed. */
const stepOn = (session: GeneratedRuntimeSession) =>
  session.statementStop() !== null || session.eventStop() !== null
    ? session.step().events
    : session.run().events;

/** Each release of a hold, played on to the end with the host steps left; Step to event saves at each stop it ends at. */
const RELEASES: Readonly<
  Record<string, (session: GeneratedRuntimeSession, next: HostStep[]) => GeneratedEvent[]>
> = {
  "Step to event": (session, next) =>
    playAll(session, next, (s) => {
      const events = stepToEvent(s);
      if (!["halted", "failed"].includes(s.view().status)) s.exportSave();
      return events;
    }),
  Step: (session, next) => playAll(session, next, stepOn),
  Run: (session, next) => playAll(session, next, runOn),
  "Debug off": (session, next) => {
    session.setDebugMode(false);
    return playAll(session, next, runOn);
  },
};

/** Where a session stands, as the source states it. */
function standing(session: GeneratedRuntimeSession) {
  const hold = session.eventStop();
  if (hold !== null) return { hold: hold.role, path: hold.path, line: hold.span.sl + 1 };
  const stop = session.statementStop();
  return stop === null ? null : { statement: stop.path, line: stop.span.sl + 1 };
}

/**
 * `source` played: its release form's play, the reference; statement Step and Run, which hold nowhere; Step to event
 * from the start, each stop's save read back, which holds exactly the stops `expected` names at a transfer's role, in
 * their order; and at each, its save, restore and live fork, each released every way, to the reference.
 */
async function played(name: string, source: Source): Promise<void> {
  const plan = compiled(source.files);
  const build = await cleanupBuild(plan, true, source);
  const fresh = { ...FRESH, ...source.fresh };
  const reference = playAll(
    createFreshGeneratedSession(await cleanupBuild(plan, false), fresh),
    [...source.schedule],
    runOn,
  );
  if (source.names !== undefined) assert.deepEqual(reference.map(eventName), source.names, name);
  for (const absent of source.absent ?? [])
    assert.ok(!reference.map(eventName).includes(absent), `${name}: ${absent}`);
  // Statement Step and Run from the start never hold at an event: they read no transfer's bit.
  for (const [release, command] of [
    ["Step", stepOn],
    ["Run", runOn],
  ] as const) {
    const plain = createFreshGeneratedSession(build, fresh);
    const armed = release === "Step" ? plain.step().events : [];
    const play = playAll(plain, [...source.schedule], (s) => {
      const own = command(s);
      assert.equal(s.eventStop(), null, `${name}: ${release} holds`);
      return own;
    });
    assert.deepEqual([...armed, ...play], reference, `${name}: ${release}'s play`);
  }
  const session = createFreshGeneratedSession(build, fresh);
  const next = [...source.schedule];
  const events: GeneratedEvent[] = [];
  const stops: { readonly at: ReturnType<typeof standing>; readonly events: string[] }[] = [];
  const first = source.expected.find(({ stop }) => stop !== null && "hold" in stop);
  let seen = false;
  const held: {
    readonly save: string;
    readonly view: ReturnType<typeof views>;
    readonly forks: Record<string, GeneratedRuntimeSession>;
    readonly next: HostStep[];
    readonly prefix: GeneratedEvent[];
    readonly at: ReturnType<typeof standing>;
  }[] = [];
  for (
    let turn = 0;
    turn < 200 && !["halted", "failed"].includes(session.view().status);
    turn += 1
  ) {
    const { host, command } = playStep(session, next, stepToEvent);
    events.push(...host, ...command);
    const at = standing(session);
    stops.push({ at, events: command.map(eventName) });
    if (["halted", "failed"].includes(session.view().status)) continue;
    const save = session.exportSave();
    const copy = restoreGeneratedSession(build, save);
    assert.equal(copy.exportSave(), save, `${name}: a stop's save`);
    assert.deepEqual(views(copy), views(session), `${name}: a stop's restore`);
    if (!seen && first !== undefined && isDeep(at, first.stop)) {
      seen = true;
      const view = session.eventStop()!;
      assert.equal(view.blockDue, source.blockDue ?? false, name);
      // The generator wrote the row the cell holds at: its driver-only one, or the first stage's it reuses.
      if (source.row !== undefined)
        assert.equal(
          build.events!.rows[view.row]!.trigger !== undefined,
          source.row === "fourKey",
          name,
        );
    }
    if (isTransferHold(at)) {
      const forks = Object.fromEntries(
        Object.keys(RELEASES).map((release) => [release, session.fork()]),
      );
      held.push({ save, view: views(session), forks, next: [...next], prefix: [...events], at });
    }
  }
  assert.deepEqual(events, reference, `${name}: Step to event's play`);
  const shown = JSON.stringify(stops);
  // The expected stops, in their order; the holds of a transfer's role exactly those it names, each after its command.
  let from = 0;
  for (const { stop, events: own } of source.expected) {
    const found = stops.findIndex(
      (row, index) => index >= from && isDeep(row.at, stop) && isDeep(row.events, own),
    );
    assert.ok(
      found >= 0,
      `${name}: ${JSON.stringify(stop)} after ${JSON.stringify(own)} in ${shown}`,
    );
    from = found + 1;
  }
  assert.deepEqual(
    stops.filter(({ at }) => isTransferHold(at)),
    source.expected
      .filter(({ stop }) => isTransferHold(stop))
      .map(({ stop, events: own }) => ({ at: stop, events: own })),
    `${name}: the holds in ${shown}`,
  );
  // Each hold: its save read back as the live view, which `run` leaves and a later observation changes only in the
  // observed time; each release from it, restored and forked live, each first as the live view, plays as the reference.
  for (const { save, view, forks, next: left, prefix, at } of held) {
    const restored = restoreGeneratedSession(build, save);
    assert.equal(restored.exportSave(), save, name);
    assert.deepEqual(views(restored), view, name);
    assert.deepEqual(restored.run().events, [], name);
    assert.equal(restored.exportSave(), save, `${name}: run at the hold`);
    const before = restored.inspectState();
    const observed = before.state.observedSessionTimeMs + 1_000;
    assert.deepEqual(
      restored.observeTime(observed).events,
      [],
      `${name}: an observation at the hold`,
    );
    const after = restored.inspectState();
    assert.equal(after.state.observedSessionTimeMs, observed, name);
    assert.deepEqual(
      {
        ...after,
        state: { ...after.state, observedSessionTimeMs: before.state.observedSessionTimeMs },
      },
      before,
      `${name}: an observation at the hold changes only the observed time`,
    );
    assert.deepEqual(views(restored), view, name);
    for (const [release, play] of Object.entries(RELEASES))
      for (const [copy, from] of [
        ["restore", restoreGeneratedSession(build, save)],
        ["fork", forks[release]!],
      ] as const) {
        assert.deepEqual(views(from), view, `${name}: ${copy} before ${release}`);
        assert.equal(from.exportSave(), save, `${name}: ${copy} before ${release}`);
        assert.deepEqual(
          [...prefix, ...play(from, [...left])],
          reference,
          `${name}: ${JSON.stringify(at)}, ${release}, ${copy}`,
        );
      }
  }
}

/** A session's full stop views: its statement stop's and its event hold's. */
const views = (session: GeneratedRuntimeSession) => ({
  statement: session.statementStop(),
  event: session.eventStop(),
});

const isTransferHold = (stop: ReturnType<typeof standing> | Source["expected"][number]["stop"]) =>
  stop !== null && "hold" in stop && ["entry", "label", "completedCall"].includes(stop.hold);

function isDeep(left: unknown, right: unknown): boolean {
  try {
    assert.deepEqual(left, right);
    return true;
  } catch {
    return false;
  }
}

test("every transfer, origin, cleanup and destination's rows has a source or a named reason", () => {
  const cells = TRANSFERS.flatMap((transfer) => ROWS.map((rows) => impossible(transfer, rows)));
  const per = ORIGINS.length * CLEANUPS.length;
  assert.equal(cells.filter((reason) => reason === null).length * per, 175);
  assert.equal(cells.filter((reason) => reason !== null).length * per, 50);
});

for (const transfer of TRANSFERS)
  for (const origin of ORIGINS)
    for (const rows of ROWS)
      if (impossible(transfer, rows) === null)
        test(`${transfer} from a ${origin}, ${rows} rows: the hold where its cleanup ends work, saved, restored, forked and released every way`, async () => {
          for (const cleanup of CLEANUPS)
            await played(
              `${transfer} ${origin} ${cleanup} ${rows}`,
              cell(transfer, origin, cleanup, rows),
            );
        });

for (const [name, source] of Object.entries(NAMED))
  test(`${name}: its holds, saved, restored, forked and released every way`, async () => {
    await played(name, source);
  });

test("a region's d.event at a driver-only row is refused by name, and the session ends", async () => {
  const plan = compiled(NAMED.labelWithLiveButtonAndTimer!.files);
  const build = await cleanupBuild(plan, true);
  const row = build.events!.rows.findIndex((candidate) => candidate.trigger !== undefined);
  assert.ok(row >= 0);
  const program: ProgramFunction<GeneratedLibrary> = (rt, d) => {
    const parts = build.program(rt, d);
    const [main, ...rest] = parts.files;
    return {
      ...parts,
      files: [
        (frame) => {
          d!.event(row);
          return main!(frame);
        },
        ...rest,
      ],
    };
  };
  const session = createFreshGeneratedSession({ ...build, program }, FRESH);
  assert.throws(() => session.stepToEvent(), {
    message: `A region asked to hold at event row ${row}, where only the driver holds after a transfer's cleanup.`,
  });
  assert.throws(() => session.view(), /ended when one of its operations threw/);
});
