// A row of per-call checking's families (#2686) on the candidate route, against its recorded answer: the same in every
// held mode, its refusal by sentence, and for a plan its plays on generated code and V30's warning at the use. A run V30
// states is checked against V30; one it does not state, against its frozen play (`frozenPlays`).
// The rows whose letters a head moved, listed for the builder to accept one by one: `LETTER_DIFFERENCES` (#5861).

import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";

import type { ProjectDiagnostic } from "../../../src/compiler.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import { createSerializableObject } from "../../../src/runtime/values/serializable-values.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playGenerated } from "../generated-play/generated-play.js";
import type { PlainData } from "../generated-play/record.js";
import { canonicalDigest } from "../runtime-state-comparison.js";
import {
  RECORD_COMMIT,
  RECORD_FROZEN,
  recordAgain,
  recordingCommit,
  writeOnExit,
} from "../frozen-files.js";
import { SWEEP } from "../sweep.js";
import type { Host, Row, Run } from "./direct-requirements.js";
import { HELD_MODES } from "../type-core-held-host.js";
import { publishedRoute } from "../type-core-oracles.js";

const GLOBALS = ["hostValue"];
const LETTERS: Readonly<Record<string, string>> = {
  "a check or a diagnostic at a function's parameter or result without a written type": "A",
  "a diagnostic that depends on an answer taken from a function's transfers": "B",
};

type Published = ReturnType<typeof publishedRoute>;

/** A published answer's letter: `p` a plan, `e` errors, `A`, `B` the function-place refusals, `s` another. */
const letterOf = ({ plan, outside }: Published): string =>
  plan === "outside" ? (LETTERS[outside!] ?? "s") : plan === null ? "e" : "p";

/** A row's host value as the run takes it. */
export const toValue = (host: Host): SerializableRuntimeValue =>
  host !== null && typeof host === "object"
    ? createSerializableObject([{ name: "name", value: host.name }])
    : host;

/**
 * A play V30 does not state, as frozen (the file's `recorded`): how it ended, the digest of each operation's record
 * (`playGenerated`'s `records`), and each operation's events, readable. First frozen where generated code and the
 * interpreter agreed on the same play; recorded again by the recorder (`frozenPlays`, `RECORDED_HOW`), then reviewed as
 * the change's difference, never accepted wholesale.
 */
export interface FrozenPlay {
  readonly ended: string;
  readonly records: readonly string[];
  readonly events: readonly PlainData[];
}

export interface FrozenPlays {
  readonly file: string;
  readonly plays: Record<string, FrozenPlay>;
  /** The plays the file holds, by key: each host the route plans (`p`) whose run V30 leaves unstated. */
  readonly keys: ReadonlySet<string>;
  /** The names of the rows given, and of those whose `check` has passed. */
  readonly rows: ReadonlySet<string>;
  readonly checked: Set<string>;
  /** The file's header (`recorded`), and whether `check` records each play into the file instead of comparing it. */
  readonly recorded: Readonly<Record<string, unknown>>;
  readonly record: boolean;
}

// (a sampled run visits some rows only, so a file it recorded would lose the others' plays)
assert.ok(
  !RECORD_FROZEN || SWEEP,
  "TEASESCRIPT_RECORD_FROZEN=1 records under TEASESCRIPT_SWEEP=full only",
);

/**
 * A letter scan, `TEASESCRIPT_SWEEP=full TEASESCRIPT_LETTER_DIFFERENCES=<new file> node tools/test-output-filter.mjs
 * <test files>`: each row's letter alone (first held mode); one not its table's is appended to the file (`<test file> |
 * <row> | table X | head Y`) and its test file exits 1. No table is written: the builder edits each row in, read against
 * its V30 expectation. A recording call (`frozen.record`) keeps its own checks.
 */
const LETTER_DIFFERENCES = process.env["TEASESCRIPT_LETTER_DIFFERENCES"];
// (a sampled run would name some rows' differences only; the recorder, `TEASESCRIPT_RECORD_FROZEN`, needs every play)
assert.ok(
  LETTER_DIFFERENCES === undefined || (SWEEP && !RECORD_FROZEN),
  "TEASESCRIPT_LETTER_DIFFERENCES runs under TEASESCRIPT_SWEEP=full only, and records nothing",
);
let differing = 0;
if (LETTER_DIFFERENCES !== undefined)
  process.on("exit", () => {
    if (differing > 0) process.exitCode = 1;
  });

const keyOf = (row: Row, host: Host): string => `${row.name} | hostValue ${JSON.stringify(host)}`;

/** The `how` of each per-call file a record run writes. */
const RECORDED_HOW =
  "each play of a row whose run V30 does not state, on generated code (playGenerated with its records), first recorded where compareGenerated matched today's engine on the same play; recorded again with TEASESCRIPT_SWEEP=full node tools/test-runner/record-frozen.mjs on the test file (tests/helpers/type-core/per-call-route.ts, frozenPlays), a play recorded again reviewed as the change's difference, never accepted wholesale";

/**
 * long-comment -- the record mode's contract, a closed list of when a record run may replace a frozen file
 * `file`'s frozen plays for `rows` with their recorded answers. The loader accepts a file only when its plays' keys are
 * exactly the keys it must hold (`keys`: each host the route plans whose run V30 leaves unstated), the empty set
 * included. With `record` (the recorder's run under `TEASESCRIPT_SWEEP=full`) each check records its plays
 * instead, and a record run replaces the file (`writeFrozen`, through `writeOnExit`) only when the process exits with
 * code 0, every row given here passed its `check`, and the recorded keys are exactly the keys the file must hold, the
 * empty set included. `focused-run` runs a record run in the builder's checkout, as a queue job does not inherit these
 * variables; the rewritten file reaches the branch as a commit and is reviewed as the change's difference.
 */
export function frozenPlays(
  file: string,
  rows: readonly (readonly [Row, string])[],
  record = RECORD_FROZEN,
  writeAfter = record,
  commit = RECORD_COMMIT,
): FrozenPlays {
  const data: {
    readonly recorded: Readonly<Record<string, unknown>>;
    readonly plays: Readonly<Record<string, FrozenPlay | string>>;
  } = JSON.parse(readFileSync(file, "utf8"));
  const names = new Set(rows.map(([row]) => row.name));
  const keys = new Set(
    rows.flatMap(([row, recorded]) => {
      const { v30: plan } = row;
      if (recorded !== "p" || plan.outcome !== "plan") return [];
      return row.hosts.flatMap((host, i) =>
        plan.runs?.[i] === undefined ? [keyOf(row, host)] : [],
      );
    }),
  );
  if (record) {
    const recorded = { ...data.recorded, how: RECORDED_HOW, commit: recordingCommit(file, commit) };
    const frozen = {
      file,
      plays: {},
      keys,
      rows: names,
      checked: new Set<string>(),
      recorded,
      record,
    };
    if (writeAfter)
      writeOnExit(
        file,
        () => missing(frozen),
        () => writeFrozen(frozen),
      );
    return frozen;
  }
  const plays = expanded(file, data.plays);
  assert.deepEqual(
    byKey(plays),
    [...keys].sort(),
    `${file}: not the plays of its planned unstated hosts${AGAIN}`,
  );
  return { file, plays, keys, rows: names, checked: new Set(), recorded: data.recorded, record };
}

/** How a failed check says to record its file again: a run without the full sweep plays only a part of the rows. */
const AGAIN = recordAgain("TEASESCRIPT_SWEEP=full ");

const byKey = (plays: Readonly<Record<string, FrozenPlay>>): string[] => Object.keys(plays).sort();

/** A file's plays by key; a play stored as another key's name is that key's stored play (`writeFrozen`). */
function expanded(
  file: string,
  stored: Readonly<Record<string, FrozenPlay | string>>,
): Record<string, FrozenPlay> {
  return Object.fromEntries(
    Object.entries(stored).map(([key, play]) => {
      const held =
        typeof play !== "string" ? play : Object.hasOwn(stored, play) ? stored[play] : null;
      assert.ok(typeof held === "object" && held !== null, `${file}: ${key} names no stored play`);
      return [key, held];
    }),
  );
}

export const readPlays = (file: string): Record<string, FrozenPlay> =>
  expanded(file, JSON.parse(readFileSync(file, "utf8")).plays);

/**
 * What keeps a recording from its file: a row not checked or a play not recorded (a run filtered by name, or stopped
 * early), or a play of no key the file holds (a row checked that was not given).
 */
function missing(frozen: FrozenPlays): string | null {
  const rows = [...frozen.rows].filter((name) => !frozen.checked.has(name));
  if (rows.length > 0) return `${rows.length} row(s) not checked, as ${rows[0]}`;
  const plays = [...frozen.keys].filter((key) => !(key in frozen.plays));
  if (plays.length > 0) return `${plays.length} play(s) not recorded, as ${plays[0]}`;
  const extra = Object.keys(frozen.plays).filter((key) => !frozen.keys.has(key));
  return extra.length > 0
    ? `${extra.length} play(s) of no key the file holds, as ${extra[0]}`
    : null;
}

/**
 * Replaces `frozen`'s file with the plays its run recorded, by key, once every row passed its check; a play equal in its
 * JSON text to one of an earlier key is stored as that key's name.
 */
export function writeFrozen(frozen: FrozenPlays): void {
  assert.equal(missing(frozen), null, `${frozen.file}: not written`);
  const first = new Map<string, string>();
  const plays = Object.fromEntries(
    byKey(frozen.plays).map((key) => {
      const text = JSON.stringify(frozen.plays[key]);
      const same = first.get(text);
      if (same === undefined) first.set(text, key);
      return [key, same ?? frozen.plays[key]];
    }),
  );
  writeFileSync(frozen.file, `${JSON.stringify({ recorded: frozen.recorded, plays }, null, 2)}\n`);
}

async function played(plan: InstructionPlan, hostValue: SerializableRuntimeValue, frozen: boolean) {
  const events: InterpreterEvent[] = [];
  const records: NonNullable<Parameters<typeof playGenerated>[0]["records"]> = [];
  const { ended } = await playGenerated({
    plan,
    fresh: { seed: 7, globals: { hostValue } },
    events,
    ...(frozen ? { records } : {}),
  });
  return {
    events,
    ended,
    frozen: {
      ended,
      records: records.map((record) => canonicalDigest(record).slice(0, 16)),
      events: records.map((record) => record.events),
    } satisfies FrozenPlay,
  };
}

/** Each input `events` request of the player, in order: its kind, and a button's label (`button go 2`). */
function inputs(events: readonly InterpreterEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "actionRequested" && event.action.kind === "interaction"
      ? [
          event.action.ui.kind === "button"
            ? `button ${event.action.ui.buttonLabel}`
            : event.action.ui.kind,
        ]
      : [],
  );
}

/** A plan's plays are V30's runs, or their frozen plays where V30 states none, and its warning at the use is V30's. */
async function planned(
  row: Row,
  result: { readonly plan: InstructionPlan; readonly diagnostics: readonly ProjectDiagnostic[] },
  frozen: FrozenPlays,
): Promise<void> {
  const { v30 } = row;
  assert.ok(v30.outcome === "plan");
  const { plan } = result;
  assert.deepEqual(
    result.diagnostics.filter((d) => d.severity === "error"),
    [],
    row.name,
  );
  for (const [i, host] of row.hosts.entries()) {
    const label = keyOf(row, host);
    const want: Run | undefined = v30.runs?.[i];
    const play = await played(plan, toValue(host), want === undefined);
    if (want === undefined) {
      if (frozen.record) {
        frozen.plays[label] = play.frozen;
        continue;
      }
      const held = frozen.plays[label];
      assert.ok(held !== undefined, `${frozen.file} holds no play of ${label}`);
      assert.deepEqual(play.frozen, held, label + AGAIN);
      continue;
    }
    const said = play.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
    assert.deepEqual([said, play.ended], [want.said, want.failed ? "failed" : "halted"], label);
    const fault = play.events.find((event) => event.kind === "runtimeFailure");
    if (want.failed) assert.ok(fault?.kind === "runtimeFailure", `${label}: no runtime fault`);
    if (want.code !== null && fault?.kind === "runtimeFailure")
      assert.ok(fault.code.startsWith(want.code), `${label}: ${fault.code}`);
    assert.deepEqual(inputs(play.events), want.inputs ?? [], label);
  }
  const atUse = result.diagnostics.filter(
    (d) =>
      d.severity === "warning" &&
      d.path === (v30.file ?? "main.tease") &&
      v30.reads.some(([start, end]) => d.span.start.offset === start && d.span.end.offset === end),
  );
  if (v30.warning === "none") assert.deepEqual(atUse, [], row.name);
  // (one warning at the use, naming exactly its own calls; answered over all calls, a warning at each read it cannot
  // type, naming no calls, #2768)
  const names = (warnings: readonly ProjectDiagnostic[], lines: readonly (number | string)[]) => {
    const calls = lines
      .map((line) => (typeof line === "number" ? `line ${line}` : line))
      .join(", ");
    if (
      !warnings.some((w) =>
        / The calls on .+ are checked here when the script runs\.$/u.test(w.message),
      )
    ) {
      assert.ok(warnings.length > 0, `${row.name}: no warning at the use`);
      return;
    }
    assert.equal(warnings.length, 1, row.name);
    assert.ok(
      warnings[0]!.message.endsWith(
        ` The calls on ${calls} are checked here when the script runs.`,
      ),
      `${row.name}: ${warnings[0]!.message}`,
    );
  };
  if (v30.warning === "required") names(atUse, v30.unknownLines);
  for (const { read, unknownLines } of v30.others ?? [])
    names(
      result.diagnostics.filter(
        (d) =>
          d.severity === "warning" &&
          d.path === (v30.file ?? "main.tease") &&
          d.span.start.offset === read[0] &&
          d.span.end.offset === read[1],
      ),
      unknownLines,
    );
}

/**
 * The row's answer in every held mode is `recorded`, at the site it states. A V30 error row errs, or plans with the
 * answer over all calls (its error #2720's or #4367's), its plays unheld, as V30 states none; a refusal of a row V30
 * plans is a form or a use outside the closed lists, refused by name. `frozen` holds the test file's unstated plays.
 * Under the letter scan (`LETTER_DIFFERENCES`) it checks the letter alone.
 */
export async function check(row: Row, recorded: string, frozen: FrozenPlays): Promise<void> {
  if (LETTER_DIFFERENCES !== undefined && !frozen.record) {
    const letter = letterOf(HELD_MODES[0]!.run(() => publishedRoute(row.files, GLOBALS)));
    if (letter !== recorded) {
      differing += 1;
      appendFileSync(
        LETTER_DIFFERENCES,
        `${relative(process.cwd(), process.argv[1] ?? "")} | ${row.name} | table ${recorded} | head ${letter}\n`,
      );
    }
    frozen.checked.add(row.name);
    return;
  }
  const [first, ...others] = HELD_MODES.map((mode) =>
    mode.run(() => publishedRoute(row.files, GLOBALS)),
  );
  for (const other of others) assert.equal(other!.text, first!.text, row.name);
  const { plan, diagnostics } = first!;
  assert.equal(letterOf(first!), recorded, row.name);
  // (a refusal's text names its sentence only, so each mode's site is held apart)
  if (row.refusedAt !== undefined)
    for (const { at } of [first!, ...others])
      assert.deepEqual([at?.file, at?.start, at?.end], [0, ...row.refusedAt], row.name);
  if (row.v30.outcome === "plan" && plan !== "outside" && plan !== null)
    await planned(row, { plan, diagnostics }, frozen);
  frozen.checked.add(row.name);
}

/**
 * The rows a run visits: every row where `TEASESCRIPT_SWEEP=full`, else one of each group `key` names, a later one in
 * each next group, so that the other axes turn.
 */
export function visited(rows: readonly Row[], key: (row: Row) => string): Row[] {
  if (SWEEP) return [...rows];
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group === undefined) groups.set(key(row), [row]);
    else group.push(row);
  }
  return [...groups.values()].map((group, i) => group[i % group.length]!);
}
