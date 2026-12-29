import assert from "node:assert/strict";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { DebugEventRow } from "../../../src/runtime/debug/event-holds.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";

// The family of #4388's event holds: each role of `debug.events` crossed with the states a held place can have, a
// source for each combination, and the plays the tests make of it.

export type Build = GeneratedBuild<GeneratedLibrary>;
export type Role = DebugEventRow["role"];
export type HoldState = "plain" | "blockReady" | "parked" | "inBlock" | "handoff";

export const ROLES: readonly Role[] = ["boundary", "await", "entry", "completedCall"];
export const STATES: readonly HoldState[] = ["plain", "blockReady", "parked", "inBlock", "handoff"];

export const FRESH = { seed: 7, globals: {} } as const;

/** One combination's source: the role and state of the hold it reaches, and the host's operations around it. */
export interface HoldCase {
  readonly role: Role;
  readonly state: HoldState;
  readonly files: Readonly<Record<string, string>>;
  /** Before the first command; by default an observation far past every wait, so each wait settles in a command. */
  readonly prelude?: (session: GeneratedRuntimeSession) => void;
  /** Before each command up to the hold, with its events; by default nothing. */
  readonly between?: (
    session: GeneratedRuntimeSession,
    command: number,
  ) => readonly GeneratedEvent[];
  /** At the hold, before its save, fork and release, with its events; by default nothing. */
  readonly atHold?: (session: GeneratedRuntimeSession) => readonly GeneratedEvent[];
  /** Whether a block may start there once `atHold` ran (`eventStop().blockDue`). */
  readonly blockDue: boolean;
  /**
   * With `between` or `atHold`, the same host schedule played on a fresh session of the release form to its end, with
   * its events: the reference each release of the hold plays to.
   */
  readonly reference?: (session: GeneratedRuntimeSession) => readonly GeneratedEvent[];
}

const main = (source: string) => ({ "main.tease": source });
const lines = (...each: readonly string[]) => each.join("\n");

/** A timer that never expires in the play, so that a property store of a timer's is a boundary (`blockStartAfter`). */
const LATER = lines("let later = timer async 9 s {", '  say "later", instant', "}");
const G = lines("function g(v) {", '  say "g ${v}", instant', "}");
const H = lines("function h(u) {", "  return u.stop()", "}");

/** Media `m`, whose `finish` block runs `body`: its failure report or its end queues the block (#4388, plan round 1). */
const FINISH = (body: readonly string[]) =>
  lines(
    'let m = playAudio async "m.mp3" {',
    "  finish {",
    ...body.map((l) => `    ${l}`),
    "  }",
    "}",
  );
/** Before command 1, at the media's load wait: its load, 10 ms, and an observation of 20 ms. */
const loadedAt20 = (
  session: GeneratedRuntimeSession,
  command: number,
): readonly GeneratedEvent[] => {
  if (command !== 1) return [];
  const loaded = session.reportMediaLoad(1, { kind: "loaded", durationMs: 10 });
  assert.equal(loaded.outcome.kind, "accepted");
  return [...loaded.events, ...session.observeTime(20).events];
};
/**
 * At the load wait: the media's load, 10 ms, and an observation of 20 ms, which the next command's `wait 20 ms` settles;
 * at that wait's hold, its progress past its end, which a `pause()` then commits, finishing it and queueing its
 * `finish` block (`blocksItMayStart`).
 */
const reachedEnd = (
  session: GeneratedRuntimeSession,
  command: number,
): readonly GeneratedEvent[] =>
  command === 1
    ? loadedAt20(session, command)
    : command === 2
      ? session.observeTime(20, [{ mediaId: 1, segment: 1, progressMs: 20 }]).events
      : [];
/**
 * At the hold: the media's progress to 20 ms, then its failure, which queues its `finish` block; then an observation far
 * ahead, which the hold records and spends nothing of, so that the release settles the block's waits and re-enters the
 * held await after them.
 */
const failedAt20 = (session: GeneratedRuntimeSession): readonly GeneratedEvent[] => {
  const progress = session.observeTime(20, [{ mediaId: 1, segment: 1, progressMs: 20 }]);
  const failed = session.reportMediaLoad(1, { kind: "failed" });
  assert.equal(failed.outcome.kind, "accepted");
  const later = session.observeTime(60_000);
  assert.deepEqual(later.events, []);
  return [...progress.events, ...failed.events];
};

/** At each wait: a block runs from 1 ms, the media, 10 ms long, loads at 2 ms and ends under it, and the block ends. */
const loadedUnderABlock = (session: GeneratedRuntimeSession): readonly GeneratedEvent[] => {
  const { status, observedSessionTimeMs: now } = session.inspectState().state;
  if (status !== "waiting") return [];
  if (now < 2) return session.observeTime(2).events;
  if (!session.mediaPlaybackProjection().every(({ loaded }) => loaded))
    return session.reportMediaLoad(1, { kind: "loaded", durationMs: 10 }).events;
  return session.observeTime(now + 18, now < 20 ? [{ mediaId: 1, segment: 1, progressMs: 18 }] : [])
    .events;
};

/**
 * The schedule of `loadedAt20`, then the media's progress to 20 ms and, where `failed`, `failedAt20`'s report and
 * observation, played on the release form without stopping, then run on to its end.
 */
const scheduled =
  (failed: boolean) =>
  (session: GeneratedRuntimeSession): readonly GeneratedEvent[] => {
    const events = [...session.run().events];
    const loaded = session.reportMediaLoad(1, { kind: "loaded", durationMs: 10 });
    assert.equal(loaded.outcome.kind, "accepted");
    events.push(...loaded.events, ...session.run().events, ...session.observeTime(20).events);
    events.push(...session.observeTime(20, [{ mediaId: 1, segment: 1, progressMs: 20 }]).events);
    if (failed) {
      const report = session.reportMediaLoad(1, { kind: "failed" });
      assert.equal(report.outcome.kind, "accepted");
      events.push(...report.events, ...session.observeTime(60_000).events);
    }
    for (
      let turn = 0;
      turn < 80 && !["halted", "failed"].includes(session.view().status);
      turn += 1
    )
      events.push(...session.runOn().events);
    return events;
  };

/** The family's sources, at least one per combination the reasons below do not name. */
export const CASES: Readonly<Record<string, HoldCase>> = {
  // The video's own place after its play, before its store: its queued block starts only past the store (#8388).
  boundaryBeforeItsStore: {
    role: "boundary",
    state: "plain",
    files: main(
      lines(
        "timer async 1 ms {",
        "  wait 30 ms",
        '  say "busy", instant',
        "}",
        'let m = playVideo async "m.mp4" {',
        "  finish {",
        '    say "finish ${m.state}", instant',
        "  }",
        "}",
        'say "after", instant',
        "exit",
      ),
    ),
    prelude: () => {},
    between: loadedUnderABlock,
    atHold: () => [],
    blockDue: false,
    reference: (session) => drain(session, (s) => [...loadedUnderABlock(s), ...s.runOn().events]),
  },
  boundaryPlain: {
    role: "boundary",
    state: "plain",
    files: main(
      lines(LATER, "let t = timer async 1 s", "t.remaining = 0 ms", 'say "after", instant', "exit"),
    ),
    blockDue: false,
  },
  boundaryBlockReady: {
    role: "boundary",
    state: "blockReady",
    files: main(
      lines(
        "let t = timer async 1 s {",
        '  say "block", instant',
        "}",
        "t.remaining = 0 ms",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: true,
  },
  boundaryInBlock: {
    role: "boundary",
    state: "inBlock",
    files: main(
      lines(
        LATER,
        "let z = timer async 0 ms {",
        "  let t = timer async 1 s",
        "  t.remaining = 0 ms",
        '  say "in", instant',
        "}",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
  boundaryParked: {
    role: "boundary",
    state: "parked",
    files: main(
      lines(
        LATER,
        "let z = timer async 1 s {",
        "  let t = timer async 1 s",
        "  t.remaining = 0 ms",
        '  say "in", instant',
        "  let done = true",
        "}",
        "wait 5 s",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
  awaitPlain: {
    role: "await",
    state: "plain",
    files: main(lines('say "a", instant', "wait 2 s", 'say "b", instant', "exit")),
    blockDue: false,
  },
  awaitBlockReady: {
    role: "await",
    state: "blockReady",
    files: main(
      lines(
        FINISH(['say "finish", instant', "wait 2 ms", 'say "done", instant']),
        "wait 20 ms",
        'say "after", instant',
        "exit",
      ),
    ),
    prelude: () => {},
    between: loadedAt20,
    atHold: failedAt20,
    blockDue: true,
    reference: scheduled(true),
  },
  awaitInBlock: {
    role: "await",
    state: "inBlock",
    files: main(
      lines(
        "let z = timer async 0 ms {",
        "  wait 2 s",
        '  say "in", instant',
        "}",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
  awaitParked: {
    role: "await",
    state: "parked",
    files: main(
      lines(
        "let z = timer async 1 s {",
        "  wait 2 s",
        '  say "in", instant',
        "  let done = true",
        "}",
        "wait 5 s",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
  awaitHandoff: {
    role: "await",
    state: "handoff",
    files: main(
      lines(
        'let got = showButton "Continue", timeout: 20 ms',
        'say "after ${got}", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
  awaitHandoffQueued: {
    role: "await",
    state: "handoff",
    files: main(
      lines(
        "global got = 0 ms",
        FINISH(['say "finish sees ${got}", instant']),
        'got = showButton "Continue", timeout: 20 ms',
        'say "after ${got}", instant',
        "exit",
      ),
    ),
    prelude: () => {},
    between: loadedAt20,
    atHold: failedAt20,
    blockDue: false,
    reference: scheduled(true),
  },
  entryPlain: {
    role: "entry",
    state: "plain",
    files: main(lines(G, "let t = timer async 10 s", "g(t.stop())", "exit")),
    blockDue: false,
  },
  entryBlockReady: {
    role: "entry",
    state: "blockReady",
    files: main(lines(G, FINISH(['say "finish", instant']), "wait 20 ms", "g(m.pause())", "exit")),
    prelude: () => {},
    between: reachedEnd,
    blockDue: true,
    reference: scheduled(false),
  },
  entryInBlock: {
    role: "entry",
    state: "inBlock",
    files: main(
      lines(
        G,
        "let z = timer async 0 ms {",
        "  let t = timer async 10 s",
        "  g(t.stop())",
        "}",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
  entryParked: {
    role: "entry",
    state: "parked",
    files: main(
      lines(
        G,
        "let z = timer async 1 s {",
        "  let t = timer async 10 s",
        "  g(t.stop())",
        "  let done = true",
        "}",
        "wait 5 s",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
  completedCallPlain: {
    role: "completedCall",
    state: "plain",
    files: main(lines(H, 'say "h ${h(timer async 10 s)}", instant', "exit")),
    blockDue: false,
  },
  completedCallBlockReady: {
    role: "completedCall",
    state: "blockReady",
    files: main(
      lines(
        "function h(v) {",
        "  return v.pause()",
        "}",
        FINISH(['say "finish", instant']),
        "wait 20 ms",
        'say "h ${h(m)}", instant',
        "exit",
      ),
    ),
    prelude: () => {},
    between: reachedEnd,
    blockDue: true,
    reference: scheduled(false),
  },
  completedCallInBlock: {
    role: "completedCall",
    state: "inBlock",
    files: main(
      lines(
        H,
        "let z = timer async 0 ms {",
        '  say "h ${h(timer async 10 s)}", instant',
        "}",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
  completedCallParked: {
    role: "completedCall",
    state: "parked",
    files: main(
      lines(
        H,
        "let z = timer async 1 s {",
        '  say "h ${h(timer async 10 s)}", instant',
        "  let done = true",
        "}",
        "wait 5 s",
        'say "after", instant',
        "exit",
      ),
    ),
    blockDue: false,
  },
};

/**
 * The combinations no source holds, each with its reason: an answer's handoff stands only between an ask's settlement
 * and its consumer, the next instruction, a store (`consumerReleases`), so at no destination and no boundary row
 * (#4382 counts none at a consumer); and a hold there would not be holdable.
 */
export const IMPOSSIBLE: Readonly<Partial<Record<`${Role} ${HoldState}`, string>>> = {
  "boundary handoff": "no boundary row at an answer's consumer; holdable refuses a handoff there",
  "entry handoff":
    "no call between an answer's settlement and its consumer; holdable refuses a handoff there",
  "completedCall handoff":
    "no return between an answer's settlement and its consumer; holdable refuses a handoff there",
};

export function compiled(files: Readonly<Record<string, string>>): InstructionPlan {
  const result = compileProject(Object.entries(files).map(([path, source]) => ({ path, source })));
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    JSON.stringify(files),
  );
  return result.plan!;
}

export async function built(plan: InstructionPlan, debug = true): Promise<Build> {
  const { module, table } = generateJavaScript(plan, debug ? { form: "debug" } : {});
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the generator writes `program(rt)`, or in the debug form `program(rt, d)`, as the default export.
  return loadBuild<GeneratedLibrary>(
    plan,
    table,
    imported.default as ProgramFunction<GeneratedLibrary>,
  );
}

/** Whether the session stands at a statement stop or an event hold. */
function held(session: GeneratedRuntimeSession): boolean {
  return session.statementStop() !== null || session.eventStop() !== null;
}

/**
 * `operate`'s events, called until the session ended or `operate` committed nothing where nothing holds it: a wait
 * that its observations do not settle.
 */
export function drain(
  session: GeneratedRuntimeSession,
  operate: (session: GeneratedRuntimeSession) => readonly GeneratedEvent[],
): GeneratedEvent[] {
  const events: GeneratedEvent[] = [];
  for (let turn = 0; turn < 200; turn += 1) {
    const status = session.view().status;
    if (status === "halted" || status === "failed") return events;
    const next = operate(session);
    events.push(...next);
    if (next.length === 0 && !held(session)) return events;
  }
  throw new Error("A play did not end in 200 operations.");
}

/** The state a hold's session stands in, read from its save and its view. */
export function holdState(session: GeneratedRuntimeSession): HoldState {
  // EVIDENCE: test-only: an `exportSave()` text, whose state has its chain and its answer's handoff.
  const { state } = JSON.parse(session.exportSave()) as {
    state: {
      interactionResultHandoff: unknown;
      chain: { kind: string; interruption?: { suspendedAction: unknown } }[];
    };
  };
  const block = state.chain.find((frame) => frame.kind === "block");
  if (state.interactionResultHandoff !== null) return "handoff";
  if (block !== undefined)
    return block.interruption!.suspendedAction !== null ? "parked" : "inBlock";
  return session.eventStop()!.blockDue ? "blockReady" : "plain";
}

/** A fresh session of `row`'s source, its prelude run. */
export function freshOf(build: Build, row: HoldCase): GeneratedRuntimeSession {
  const session = createFreshGeneratedSession(build, FRESH);
  (row.prelude ?? ((s) => void s.observeTime(60_000)))(session);
  return session;
}

/**
 * `row`'s session stepped by Step to event to the first hold in its role and state (its `between` run before each
 * command), and the events of those commands; then `atHold`'s, which the prefix includes.
 */
export function heldAt(
  build: Build,
  row: HoldCase,
): { readonly session: GeneratedRuntimeSession; readonly prefix: GeneratedEvent[] } {
  const session = freshOf(build, row);
  const prefix: GeneratedEvent[] = [];
  for (let command = 0; command < 60; command += 1) {
    prefix.push(...(row.between?.(session, command) ?? []));
    prefix.push(...session.stepToEvent().events);
    const stop = session.eventStop();
    if (stop?.role === row.role && (row.atHold !== undefined || holdState(session) === row.state)) {
      prefix.push(...(row.atHold?.(session) ?? []));
      return { session, prefix };
    }
    const status = session.view().status;
    assert.ok(
      status !== "halted" && status !== "failed",
      `no ${row.role} hold in state ${row.state}`,
    );
  }
  throw new Error(`no ${row.role} hold in state ${row.state} in 60 commands`);
}
