import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";

import { checkedDebugPlace } from "../../../src/plan/instruction-places.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type BuildTable,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import type {
  GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { DebugEventRow } from "../../../src/runtime/debug/event-holds.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { Build } from "./event-holds.cases.js";

// The family of #4476's holds at a transfer's destination: each transfer that cleans up, from each kind of frame,
// crossed with what its cleanup ends and the destination's rows; the named rows beside it; and the plays the tests
// make of them.

type Transfer = "fileGoto" | "labelGoto" | "end";
type Origin = "root" | "function" | "timerBlock" | "buttonBlock" | "mediaBlock";
type Cleanup = "timer" | "button" | "both" | "nothing" | "onlyQueued";
type Rows = "fourKey" | "reused" | "none";

export const TRANSFERS: readonly Transfer[] = ["fileGoto", "labelGoto", "end"];
export const ORIGINS: readonly Origin[] = [
  "root",
  "function",
  "timerBlock",
  "buttonBlock",
  "mediaBlock",
];
export const CLEANUPS: readonly Cleanup[] = ["timer", "button", "both", "nothing", "onlyQueued"];
export const ROWS: readonly Rows[] = ["fourKey", "reused", "none"];

/** The combinations no source holds, each with its reason (#4476's plan and its plan round 1). */
export function impossible(transfer: Transfer, rows: Rows): string | null {
  return rows === "reused" && transfer !== "fileGoto"
    ? "no generated first-stage row stands at a label or a file call's continuation"
    : null;
}

/** A host operation the play makes when the session waits; past the list, an observation 1 s later. */
export type HostStep =
  | { readonly press: string }
  | { readonly load: number }
  | { readonly observe: number; readonly progress?: number };

/** Where Step to event stands after the command that ran the transfer. */
type Stop =
  | { readonly hold: DebugEventRow["role"]; readonly path: string; readonly line: number }
  | { readonly statement: string; readonly line: number }
  | null;

/** A stop Step to event reaches and the events of the command that ends there, by name. */
interface Expected {
  readonly stop: Stop;
  readonly events: readonly string[];
}

export interface Source extends TableChange {
  readonly files: Readonly<Record<string, string>>;
  readonly schedule: readonly HostStep[];
  /** Stops Step to event reaches, in their order, each after its command; its holds of a transfer's role are all it has. */
  readonly expected: readonly Expected[];
  /** Whether a block may start at the first hold `expected` names. */
  readonly blockDue?: boolean;
  /** At the first hold, whether its row is the generator's driver-only one (`fourKey`) or a first-stage one. */
  readonly row?: "fourKey" | "reused";
  /** The whole play's events by name, where the source states them. */
  readonly names?: readonly string[];
  /** Events no play gives: a queued block the transfer dropped. */
  readonly absent?: readonly string[];
  readonly fresh?: { readonly maxCallDepth?: number };
}

const lines = (...each: readonly string[]) => each.join("\n");
const indent = (text: string, by: string) =>
  text
    .split("\n")
    .map((line) => by + line)
    .join("\n");
/** The 1-based line of `text`'s first line equal to `wanted`, trimmed. */
function lineOf(text: string, wanted: string): number {
  const index = text.split("\n").findIndex((line) => line.trim() === wanted);
  assert.ok(index >= 0, wanted);
  return index + 1;
}

const STATEMENT: Readonly<Record<Transfer, string>> = {
  fileGoto: 'goto "room.tease"',
  labelGoto: "goto visit",
  end: "end",
};
const ROLE: Readonly<Record<Transfer, DebugEventRow["role"]>> = {
  fileGoto: "entry",
  labelGoto: "label",
  end: "completedCall",
};

/** The left activation's work: what the cleanup ends, by the cell's `Cleanup`. */
function work(cleanup: Cleanup): { readonly before: string; readonly inOrigin: string } {
  const timer = "let t = timer async 9 s";
  const button = lines('showPermanentButton "B" {', '  say "B", instant', "}");
  switch (cleanup) {
    case "timer":
      return { before: timer, inOrigin: "" };
    case "button":
      return { before: button, inOrigin: "" };
    case "both":
      return { before: lines(button, timer), inOrigin: "" };
    case "nothing":
      return {
        before: lines(
          'showPermanentButton "P", persist: true {',
          '  say "P", instant',
          "}",
          "timer(duration: 9 s, async: true, persist: true)",
        ),
        inOrigin: "",
      };
    case "onlyQueued":
      // A finished timer's block, queued while a block runs; the transfer drops it, committing nothing.
      return {
        before: "",
        inOrigin: lines("timer async 1 ms {", '  say "dropped", instant', "}", "wait 2 ms"),
      };
  }
}
const CLEANED: Readonly<Record<Cleanup, readonly string[]>> = {
  timer: ["done:timer:stopped"],
  button: ["done:permanentButton:removed"],
  both: ["done:timer:stopped", "done:permanentButton:removed"],
  nothing: [],
  onlyQueued: [],
};
/**
 * A computed `goto` whose operand can emit, which gives `room.tease`'s entry a first-stage row (#4382); with a button
 * from a root, the design's case of a reused ordinary entry.
 */
const REUSED = lines(
  'if load "branch", default: false {',
  '  goto script(load "path", default: "room.tease")',
  "}",
);
const AFTER = lines('say "not left", instant', "exit");

/** The file the transfer stands in: its work, its origin around the transfer, and the host's steps. */
function hostFile(
  transfer: Transfer,
  origin: Origin,
  cleanup: Cleanup,
  rows: Rows,
): { readonly text: string; readonly schedule: readonly HostStep[] } {
  const { before, inOrigin } = work(cleanup);
  const body = lines(...[inOrigin, STATEMENT[transfer]].filter((part) => part !== ""));
  const prefix = [rows === "reused" ? REUSED : "", before].filter((part) => part !== "");
  const tail = transfer === "labelGoto" ? [] : [AFTER];
  switch (origin) {
    case "root":
      return { text: lines(...prefix, body, ...tail), schedule: [] };
    case "function":
      return {
        text: lines("function go {", indent(body, "  "), "}", ...prefix, "go()", AFTER),
        schedule: [],
      };
    case "timerBlock":
      return {
        text: lines(
          ...prefix,
          "timer(duration: 1 ms, async: true, persist: true) {",
          indent(body, "  "),
          "}",
          "wait 5 s",
          AFTER,
        ),
        schedule: [],
      };
    case "buttonBlock":
      return {
        text: lines(
          ...prefix,
          'showPermanentButton "Go", persist: true {',
          indent(body, "  "),
          "}",
          "wait 5 s",
          AFTER,
        ),
        schedule: [{ press: "Go" }],
      };
    case "mediaBlock":
      return {
        text: lines(
          ...prefix,
          'playAudio async "m.mp3" {',
          "  finish {",
          indent(body, "    "),
          "  }",
          "}",
          "wait 5 s",
          AFTER,
        ),
        // Loaded at its load wait, then at the root's wait its progress past its end, which queues `finish`.
        schedule: [{ load: 10 }, { observe: 20, progress: 20 }],
      };
  }
}

const ROOM = lines('say "room", instant', "exit");
const VISIT = lines('say "skipped", instant', "label visit", 'say "visit", instant', "exit");

/**
 * The cell's source and what it must give, written from the plan's table: a hold of the transfer's role where the
 * cleanup ends a timer or a button and a row stands there, at the destination's line (after an `end`, the file call's
 * own); with no row, a statement stop at the destination's first statement; else no stop there.
 */
export function cell(transfer: Transfer, origin: Origin, cleanup: Cleanup, rows: Rows): Source {
  // From a root or a function, queued work needs a running block below: a persistent button's block calls the file.
  const underBlock = cleanup === "onlyQueued" && (origin === "root" || origin === "function");
  const host = hostFile(transfer, origin, cleanup, rows);
  const caller = underBlock
    ? lines(
        'showPermanentButton "Call", persist: true {',
        '  call "child.tease"',
        '  say "back", instant',
        "}",
        "wait 5 s",
        "exit",
      )
    : lines('call "child.tease"', 'say "back", instant', "exit");
  const schedule = underBlock ? [{ press: "Call" }, ...host.schedule] : host.schedule;
  const own = transfer === "labelGoto" ? lines(host.text, VISIT) : host.text;
  const files: Record<string, string> =
    transfer === "end" || underBlock
      ? { "main.tease": caller, "child.tease": own }
      : { "main.tease": own };
  if (transfer === "fileGoto") files["room.tease"] = ROOM;
  const at = transfer === "end" || underBlock ? "child.tease" : "main.tease";
  const destination =
    transfer === "fileGoto"
      ? { path: "room.tease", line: 1 }
      : transfer === "labelGoto"
        ? { path: at, line: lineOf(files[at]!, 'say "visit", instant') }
        : { path: "main.tease", line: lineOf(caller, 'call "child.tease"') };
  const committed = CLEANED[cleanup].length > 0;
  const stop: Stop = !committed
    ? null
    : rows === "none"
      ? {
          statement: destination.path,
          line: transfer === "end" ? lineOf(caller, 'say "back", instant') : destination.line,
        }
      : { hold: ROLE[transfer], ...destination };
  return {
    files,
    schedule,
    expected: stop === null ? [] : [{ stop, events: CLEANED[cleanup] }],
    ...(cleanup === "onlyQueued" ? { absent: ["say:dropped"] } : {}),
    ...(rows === "none" ? { without: ROLE[transfer] } : {}),
    ...(stop !== null && "hold" in stop && rows !== "none" ? { row: rows } : {}),
  };
}

/** How a build's table differs from the generator's, the debug form's. */
interface TableChange {
  /** The driver-only rows of this role go: `none`'s. */
  readonly without?: DebugEventRow["role"];
  /** Rows added by hand, from the plan. */
  readonly extra?: (plan: InstructionPlan) => readonly DebugEventRow[];
  /** The first stage's table: `{ marks, events }` without the capability or its rows. */
  readonly firstStage?: boolean;
}

/** `plan`'s build: the release form, or the debug form with the generator's table changed as `change` says. */
export async function cleanupBuild(
  plan: InstructionPlan,
  debug: boolean,
  change: TableChange = {},
): Promise<Build> {
  const generated = generateJavaScript(plan, debug ? { form: "debug" } : {});
  const own = generated.table.debug;
  const kept = [
    ...(own?.events ?? []).filter(
      (row) => !("trigger" in row) || (row.role !== change.without && change.firstStage !== true),
    ),
    ...(change.extra?.(plan) ?? []),
  ];
  const table =
    own === undefined
      ? generated.table
      : {
          ...generated.table,
          debug:
            change.firstStage === true
              ? { marks: own.marks, events: kept }
              : { marks: own.marks, events: kept, transferCleanup: true },
        };
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(generated.module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  return loadBuild<GeneratedLibrary>(
    plan,
    // EVIDENCE: test-only: the generator's table, with rows the load checks as outside data.
    table as BuildTable,
    // EVIDENCE: the generator writes `program(rt)`, or in the debug form `program(rt, d)`, as the default export.
    imported.default as ProgramFunction<GeneratedLibrary>,
  );
}

export const eventName = (event: GeneratedEvent): string => {
  switch (event.kind) {
    case "say":
      return `say:${event.text}`;
    case "actionRequested":
      return `req:${event.action.kind}`;
    case "actionCompleted":
      return `done:${event.settlement.actionKind}:${event.settlement.settlementKind}`;
    case "developerWarning":
      return `warn:${event.code}`;
    case "runtimeFailure":
      return `fault:${event.code}`;
    default:
      return event.kind;
  }
};

/**
 * Where the session waits, the next host step of `next` (else an observation 1 s later), its events `host`; then, or
 * else, `command`, its events `command`. The host's steps are the same on every form, made where the session waits.
 */
export function playStep(
  session: GeneratedRuntimeSession,
  next: HostStep[],
  command: (session: GeneratedRuntimeSession) => readonly GeneratedEvent[],
): { readonly host: readonly GeneratedEvent[]; readonly command: readonly GeneratedEvent[] } {
  if (session.view().status !== "waiting") return { host: [], command: command(session) };
  const step = next.shift();
  const observed = session.inspectState().state.observedSessionTimeMs;
  let host: readonly GeneratedEvent[];
  if (step === undefined) host = session.observeTime(observed + 1_000).events;
  else if ("press" in step) {
    const button = session.permanentButtonProjection().find((b) => b.text === step.press)!;
    const pressed = session.pressPermanentButton(button.buttonId);
    assert.equal(pressed.outcome.kind, "pressed", step.press);
    host = pressed.events;
  } else if ("load" in step) {
    const loaded = session.reportMediaLoad(1, { kind: "loaded", durationMs: step.load });
    assert.equal(loaded.outcome.kind, "accepted");
    host = loaded.events;
  } else {
    const progress =
      step.progress === undefined ? [] : [{ mediaId: 1, segment: 1, progressMs: step.progress }];
    host = session.observeTime(step.observe, progress).events;
  }
  return { host, command: command(session) };
}

/** The whole play by `command`, from `next`'s host steps, its events. */
export function playAll(
  session: GeneratedRuntimeSession,
  next: HostStep[],
  command: (session: GeneratedRuntimeSession) => readonly GeneratedEvent[],
): GeneratedEvent[] {
  const events: GeneratedEvent[] = [];
  for (let turn = 0; turn < 200; turn += 1) {
    const { status } = session.view();
    if (status === "halted" || status === "failed") return events;
    const { host, command: own } = playStep(session, next, command);
    events.push(...host, ...own);
  }
  throw new Error("A play did not end in 200 steps.");
}

const removed = "done:permanentButton:removed";
const stopped = "done:timer:stopped";
const hold = (
  role: DebugEventRow["role"],
  path: string,
  line: number,
  events: readonly string[],
) => ({ stop: { hold: role, path, line }, events });
const HALL = { "hall.tease": lines('say "hall", instant', "exit") };
/** A called file whose `end` removes its button. */
const CHILD = { "child.tease": lines('showPermanentButton "child" { exit }', "end") };

/**
 * The named rows beside the cells: the design report's cases (#4387's design round 1) no cell or other test holds,
 * as it states them, a hold after an `end` on the file call's line (#4476 comment 44200); a file call ending each
 * construct; the plan round's two view cases; the three pairs of roles at one resume; the bit across two commands; and
 * a hand-written three-key row at a file call's continuation.
 */
export const NAMED: Readonly<Record<string, Source>> = {
  stoppedEarlier: {
    files: {
      "main.tease": lines("let t = timer async 9 s", "t.stop()", 'goto "hall.tease"'),
      ...HALL,
    },
    schedule: [],
    expected: [],
    names: ["req:timer", stopped, "say:hall", "exit"],
  },
  unreachableTransferAndStart: {
    files: {
      "main.tease": lines(
        'call "end-session.tease"',
        'showPermanentButton "unused" { exit }',
        'goto "hall.tease"',
      ),
      "end-session.tease": lines('say "ending", instant', "exit"),
      ...HALL,
    },
    schedule: [],
    expected: [],
    names: ["say:ending", "exit"],
  },
  computedCallWithTwoReturns: {
    files: {
      "main.tease": lines(
        'let first = script("first.tease")',
        "call (first)",
        'say "first back", instant',
        'call "last.tease"',
        'say "last back", instant',
        "exit",
      ),
      "first.tease": 'goto "last.tease"',
      "last.tease": lines('showPermanentButton "owned" { exit }', "end"),
    },
    schedule: [],
    expected: [
      hold("completedCall", "main.tease", 2, [removed]),
      hold("completedCall", "main.tease", 4, [removed]),
    ],
    names: [
      "req:permanentButton",
      removed,
      "say:first back",
      "req:permanentButton",
      removed,
      "say:last back",
      "exit",
    ],
  },
  depthWithLiveCallerWork: {
    files: {
      "main.tease": lines(
        'function visit {\n  call "leaf.tease"\n}',
        "timer async 9 s",
        "visit()",
        'say "unreached", instant',
        "exit",
      ),
      "leaf.tease": lines('showPermanentButton "unreached" { exit }', "end"),
    },
    schedule: [],
    expected: [],
    names: ["req:timer", "fault:TSR047"],
    fresh: { maxCallDepth: 1 },
  },
  labelWithLiveButtonAndTimer: {
    files: {
      "main.tease": lines(
        "let memory = 7",
        'showPermanentButton "live" { exit }',
        "timer async 9 s",
        "goto there",
        "label there",
        'say "label ${memory}", instant',
        "exit",
      ),
    },
    schedule: [],
    expected: [hold("label", "main.tease", 6, [stopped, removed])],
    names: ["req:permanentButton", "req:timer", stopped, removed, "say:label 7", "exit"],
  },
  // The design's case picked between two files by the seed; one file here, so the destination is the source's.
  functionWithPickedFile: {
    files: {
      "main.tease": lines(
        'function jump {\n  goto "picked/*.tease"\n}',
        'showPermanentButton "live" { exit }',
        "jump()",
        'say "unreached", instant',
        "exit",
      ),
      "picked/a.tease": lines('say "picked", instant', "exit"),
    },
    schedule: [],
    expected: [hold("entry", "picked/a.tease", 1, [removed])],
    names: ["req:permanentButton", removed, "say:picked", "exit"],
  },
  timerBlockAbandonsOtherFile: {
    files: {
      "main.tease": lines(
        'timer async 2 ms {\n  goto script("hall.tease")\n}',
        'call "child.tease"',
        'say "back", instant',
        "exit",
      ),
      "child.tease": lines(
        'showPermanentButton "child" { exit }',
        "wait 9 s",
        'say "abandoned", instant',
        "end",
      ),
      "hall.tease": lines('say "hall", instant', "end"),
    },
    schedule: [{ observe: 2 }],
    expected: [hold("entry", "hall.tease", 1, [removed])],
    names: [
      "req:timer",
      "req:permanentButton",
      "req:delay",
      "done:timer:finished",
      removed,
      "say:hall",
      "say:back",
      "exit",
    ],
  },
  endReturnsIntoParkedTimerBlock: {
    files: {
      "main.tease": lines(
        'timer async 2 ms {\n  call "child.tease"\n  say "block back", instant\n}',
        "wait 5 ms",
        'say "root back", instant',
        "exit",
      ),
      "child.tease": lines("timer async 9 s", "end"),
    },
    schedule: [{ observe: 2 }, { observe: 5 }],
    expected: [hold("completedCall", "main.tease", 2, [stopped])],
    names: [
      "req:timer",
      "req:delay",
      "done:timer:finished",
      "req:timer",
      stopped,
      "say:block back",
      "done:delay:completed",
      "say:root back",
      "exit",
    ],
  },
  timerBlockRevivesItsCreator: {
    files: {
      "main.tease": lines(
        "let memory = 4",
        "timer(duration: 2 ms, async: true, persist: true) {\n  goto back\n}",
        'goto "child.tease"',
        "label back",
        'say "revived ${memory}", instant',
        "exit",
      ),
      "child.tease": lines('showPermanentButton "child" { exit }', "wait 9 s", "exit"),
    },
    schedule: [{ observe: 2 }],
    expected: [hold("label", "main.tease", 7, [removed])],
    names: [
      "req:timer",
      "req:permanentButton",
      "req:delay",
      "done:timer:finished",
      removed,
      "say:revived 4",
      "exit",
    ],
  },
  unrelatedWarningOnQuietGoto: {
    files: {
      "main.tease": lines(
        "let items = [1]",
        'goto script("${items.remove(99) otherwise "hall"}.tease")',
      ),
      ...HALL,
    },
    schedule: [],
    expected: [],
    names: ["warn:TSW002", "say:hall", "exit"],
  },
  unresolvedTargetBeforeCleanup: {
    files: {
      "main.tease": lines(
        'showPermanentButton "live" { exit }',
        'let name = "absent"',
        'goto script("${name}.tease")',
      ),
      ...HALL,
    },
    schedule: [],
    expected: [],
    names: ["req:permanentButton", "fault:TSR069"],
  },
  // A file call ending each construct: the hold stands on the call's line (#4476 comment 44200), not the construct's.
  callEndsIfArm: {
    files: {
      "main.tease": lines(
        'if load "go", default: true {',
        '  call "child.tease"',
        "}",
        'say "after", instant',
        "exit",
      ),
      ...CHILD,
    },
    schedule: [],
    expected: [hold("completedCall", "main.tease", 2, [removed])],
  },
  callEndsArmBeforeElse: {
    files: {
      "main.tease": lines(
        'if load "go", default: true {',
        '  call "child.tease"',
        "} else {",
        '  say "else", instant',
        "}",
        'say "after", instant',
        "exit",
      ),
      ...CHILD,
    },
    schedule: [],
    expected: [hold("completedCall", "main.tease", 2, [removed])],
  },
  callEndsLoopBody: {
    files: {
      "main.tease": lines(
        "repeat 2 {",
        '  call "child.tease"',
        "}",
        'say "after", instant',
        "exit",
      ),
      ...CHILD,
    },
    schedule: [],
    expected: [
      hold("completedCall", "main.tease", 2, [removed]),
      hold("completedCall", "main.tease", 2, [removed]),
    ],
  },
  callEndsFunction: {
    files: {
      "main.tease": lines(
        "function f {",
        '  call "child.tease"',
        "}",
        "f()",
        'say "after", instant',
        "exit",
      ),
      ...CHILD,
    },
    schedule: [],
    expected: [hold("completedCall", "main.tease", 2, [removed])],
  },
  callEndsBlock: {
    files: {
      "main.tease": lines(
        "timer async 1 ms {",
        '  call "child.tease"',
        "}",
        "wait 5 s",
        'say "after", instant',
        "exit",
      ),
      ...CHILD,
    },
    schedule: [],
    expected: [hold("completedCall", "main.tease", 2, [removed])],
  },
  // An `end` from a button block with a persistent button's click queued behind it: a block is due at the hold, and
  // the release runs it before the caller goes on (#4476's plan round 1).
  endWithDueBlock: {
    files: {
      "main.tease": lines('call "child.tease"', 'say "back", instant', "exit"),
      "child.tease": lines(
        'showPermanentButton "Return" {',
        "  wait 1 ms",
        "  end",
        "}",
        'showPermanentButton "Due", persist: true {',
        '  say "queued", instant',
        "}",
        "wait 5 ms",
        "end",
      ),
    },
    schedule: [{ press: "Return" }, { press: "Due" }],
    expected: [hold("completedCall", "main.tease", 1, [removed])],
    blockDue: true,
    names: [
      "req:permanentButton",
      "req:permanentButton",
      "req:delay",
      "permanentButtonPressed",
      "req:delay",
      "permanentButtonPressed",
      "done:delay:completed",
      removed,
      "say:queued",
      "say:back",
      "exit",
    ],
  },
  // The three pairs of roles at one resume (#4387 comment 43798): each cleanup hold of a pair in one source.
  entryAndLabel: {
    files: {
      "main.tease": lines("global n = 0", 'showPermanentButton "M" { exit }', 'goto "room.tease"'),
      "room.tease": lines(
        "label top",
        "n += 1",
        'showPermanentButton "R" { exit }',
        "if n < 2 {",
        "  goto top",
        "}",
        "exit",
      ),
    },
    schedule: [],
    expected: [
      hold("entry", "room.tease", 2, [removed]),
      hold("label", "room.tease", 2, [removed]),
    ],
  },
  completedCallAndLabel: {
    files: {
      "main.tease": lines(
        "let n = 0",
        'call "child.tease"',
        "label back",
        "n += 1",
        'showPermanentButton "R" { exit }',
        "if n < 2 {",
        "  goto back",
        "}",
        "exit",
      ),
      ...CHILD,
    },
    schedule: [],
    expected: [
      hold("completedCall", "main.tease", 2, [removed]),
      hold("label", "main.tease", 4, [removed]),
    ],
  },
  // From #4476's plan round 1: resuming a stopped timer warns, the ordinary hold at the boundary the label stands at; the label
  // `goto` stops the timer the `if` started.
  boundaryAndLabel: {
    files: {
      "main.tease": lines(
        "let visits = 0",
        "let t = timer async 8 s {",
        "  exit",
        "}",
        "t.stop()",
        "t.resume()",
        "label here",
        "visits += 1",
        "if visits == 1 {",
        "  timer async 8 s",
        "  goto here",
        "}",
        "exit",
      ),
    },
    schedule: [],
    expected: [
      hold("boundary", "main.tease", 6, [stopped]),
      hold("boundary", "main.tease", 8, ["warn:TSW010"]),
      hold("label", "main.tease", 8, [stopped]),
    ],
  },
  // The bit lives one turn: the label `goto`'s cleanup holds nowhere, its row removed, so the command stops at the
  // label's statement; the next command's quiet file `goto` reaches a row and holds nothing.
  bitAcrossCommands: {
    files: {
      "main.tease": lines(
        'showPermanentButton "B" { exit }',
        "goto visit",
        "label visit",
        'goto "hall.tease"',
      ),
      ...HALL,
    },
    schedule: [],
    expected: [{ stop: { statement: "main.tease", line: 4 }, events: [removed] }],
    without: "label",
  },
  // Today's three-key rule admits a `completedCall` row at a file call's continuation (#4476's plan round 1): the cleanup holds
  // there as at its driver-only row.
  threeKeyCompletedCall: {
    files: { "main.tease": lines('call "child.tease"', 'say "back", instant', "exit"), ...CHILD },
    schedule: [],
    expected: [hold("completedCall", "main.tease", 1, [removed])],
    without: "completedCall",
    extra: (plan) => {
      const call = plan.instructions.findIndex((i) => i.kind === "transfer" && i.mode === "call");
      return [
        {
          role: "completedCall",
          resume: testPlace(2 * (call + 1)),
          place: checkedDebugPlace(-1_000_000)!,
        },
      ];
    },
  },
};
