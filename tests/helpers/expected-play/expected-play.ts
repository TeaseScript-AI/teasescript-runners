import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import baseNodeTest, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  heldUnfrozen,
  RECORD_COMMIT,
  RECORD_FROZEN,
  recordAgainAs,
  recordingCommit,
  writeOnExit,
} from "../frozen-files.js";
import { canonicalText, compareStructures, renderPath } from "../runtime-state-comparison.js";
import { createHash } from "node:crypto";
import { PlayHost } from "../generated-play/fixtures.js";
import {
  type HostOperation,
  Play,
  type PlayClock,
  type PlayEnding,
  type PlayPolicy,
  type ScheduledPress,
} from "../generated-play/play.js";
import type { PlainData } from "../generated-play/record.js";
import { waitingPlan, waitingSide } from "../generated-waiting/waiting-side.js";
import {
  apply,
  loadPlay,
  type OperationTrace,
  type PlayOperation,
  type PlayProgram,
  type PlayStep,
  type PlayTrace,
  playTrace,
} from "./trace.js";
import { heldIssue, issueOf, skipping, skippedListed, type SkippedRun } from "../core-refusals.js";

const nodeTest = skipping(baseNodeTest, import.meta.url);

// Layer two: each play checked against its row in `expected/<stem>.json`: operations, then per operation events,
// outcome, interrupt and calls. A row that holds state also gives the state changes and the root's variables, and the
// whole state after each operation must be `recorded.start` with the changes so far. Rows are frozen: a behaviour change
// or a new row records its file again, as its header says, reviewed as its difference; a shape change, a stated rule.

/** A value over this many UTF-8 bytes of `canonicalText` is stored, and compared, as its digest. */
const DIGEST_ABOVE = 4_096;

/**
 * The waiting fixtures' default plays, one row per entry of `FIXTURE_PLAYS` (`tests/runtime/chain/fixture-plays.ts`),
 * whose operations the row gives, shared by every test that plays a fixture so; recorded by the test file that plays
 * each entry (`recordsFixtures`).
 */
export const FIXTURES = "tests/runtime/chain/expected/fixtures.json";

/** A record run's play's bounds where its test gives none (`Play`'s), as the first recorder's were. */
const ANSWERS = 2_000;
const SCENE_TIME_MS = 6 * 60 * 60 * 1000;
const PRESSES_PER_BLOCK = 10;

/** A digest that stands for a large value. */
type Digest = { readonly $digest: string; readonly bytes: number };

/** A projected state, or a row's changes of one: its top-level fields. */
type Fields = { readonly [field: string]: PlainData };

export interface ExpectedOperation {
  readonly operation: PlayOperation;
  readonly events: readonly PlainData[];
  readonly outcome: PlainData;
  readonly interrupt: PlainData;
  /** The call stack after the operation, given where it differs from the one before (`[]` before the first). */
  readonly calls?: PlainData;
  /** The projected state's fields that differ from the state before the operation, each whole. */
  readonly changed: Fields;
}

export interface ExpectedRow {
  readonly source: string;
  readonly fresh: PlainData;
  readonly ending: string;
  readonly operations: readonly ExpectedOperation[];
  readonly variables: PlainData;
}

/**
 * A row of each operation's whole record but its state (`PlayInput.holds`): the operation, its events, outcome and
 * interrupt, and the call stack after it. The state after each is not frozen; the test states what it needs of it.
 */
interface RecordsRow {
  readonly source: string;
  readonly fresh: PlainData;
  readonly ending: string;
  readonly holds: "records-without-state";
  readonly operations: readonly {
    readonly operation: PlayOperation;
    readonly events: readonly PlainData[];
    readonly outcome: PlainData;
    readonly interrupt: PlainData;
    readonly calls: PlainData;
  }[];
}

/** A row as a test's data file holds it. */
export type PlayedRow = ExpectedRow | RecordsRow;

export interface ExpectedData {
  /** How the file is recorded again, from which commit, and the base state of its rows' first changes. */
  readonly recorded: { readonly how: string; readonly commit: string; readonly start: PlainData };
  readonly tests: Readonly<Record<string, readonly PlayedRow[]>>;
}

/**
 * How a record run chooses a play's host operations where its test gives none: `Play`, by these, on a session of its
 * own; each default is the first recorder's (`"first"`, `"deadlines"`, no presses, `ANSWERS`, `SCENE_TIME_MS`).
 */
export interface RecordPlay {
  readonly policy?: PlayPolicy;
  readonly clock?: PlayClock;
  readonly presses?: readonly ScheduledPress[] | "shown";
  readonly answers?: number;
  readonly sceneTimeMs?: number;
}

/** A play's input: its plan and program, the source it is compiled from, its fresh options and host functions. */
export interface PlayInput {
  readonly plan: InstructionPlan;
  readonly source: string;
  readonly program: PlayProgram;
  readonly fresh: FreshRuntimeOptions;
  /**
   * Called once for the play and once for each continuation, whose sessions share them; in a record run, also for the
   * session that records it and, where the test gives no operations, the one that chooses them.
   */
  readonly host?: () => RuntimeCapabilities["builtins"];
  /** Also continued at every stop on the restored session, on a fork of it and on a fork: the same trace each time. */
  readonly continued?: true;
  /**
   * The play's own operations, where a test gives them: these steps, then `more` until it gives `null` (`playTrace`).
   * The row states the operations they resolve to, and a play fails at the first one that is not the row's.
   */
  readonly operations?: readonly PlayStep[];
  readonly more?: (before: readonly OperationTrace[]) => PlayOperation | null;
  /** The row holds each operation's whole record but its state (`RecordsRow`). */
  readonly holds?: "records-without-state";
  /** Read in a record run only: how its play is chosen, where the test gives no operations. */
  readonly record?: RecordPlay;
}

/** A play's trace, with the identity of the play that gave it and its row's ending. */
export interface ExpectedTrace extends Omit<PlayTrace, "ending"> {
  readonly source: string;
  readonly fresh: FreshRuntimeOptions;
  /**
   * The row's ending of the play (`halted`, `failed`, `bound`, `unanswered: …`; `given`, a test's own play stopped
   * before the session ended), which the trace's agrees with.
   */
  readonly ending: string;
}

interface Running {
  readonly data: string;
  readonly title: string;
  next: number;
}

const running = new AsyncLocalStorage<Running>();
const loaded = new Map<string, ExpectedData | null>();
/** The titles of each expected file's tests, as its test file declares them. */
const declared = new Map<string, Set<string>>();

/** A record run's recording of one expected file. */
export interface Recording {
  /** The titles its test file declares, and those whose test ran to its end. */
  readonly titles: Set<string>;
  readonly finished: Set<string>;
  /** Its base state, its first play's or the frozen file's (`frozenStart`), and its rows by title, as first played. */
  start: PlainData | null;
  readonly tests: Map<string, readonly PlayedRow[]>;
}

/** A record run's expected files. */
const recordings = new Map<string, Recording>();
/**
 * A record run's first failed play or title declaration in this process, also one its test caught: it keeps every file
 * the process would write, as check mode may then refuse what the others recorded. One in the body of a test the list
 * of #5692 holds is that test's (`heldIssue`): `keepHeldRows` says which rows it gives, and it fails where it passes.
 */
const failed: { failure: string | null } = { failure: null };

/** An empty recording. */
export function newRecording(): Recording {
  return { titles: new Set(), finished: new Set(), start: null, tests: new Map() };
}

/** Declares `title`'s test; a title declared twice is refused, as both tests' rows would be one title's. */
export function declareTitle(recording: Recording, title: string): void {
  if (recording.titles.has(title))
    throw new Error(`'${title}' is declared twice: a record run would give it both tests' rows.`);
  recording.titles.add(title);
}

/** `run`'s result; a throw, also one its test catches, is noted in `state` first, then thrown as it was. */
export function attempt<T>(state: { failure: string | null }, run: () => T): T {
  try {
    return run();
  } catch (error) {
    noteFailure(state, error);
    throw error;
  }
}

/** `attempt` of an asynchronous `run`, whose rejection is noted. */
export async function attempting<T>(
  state: { failure: string | null },
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    noteFailure(state, error);
    throw error;
  }
}

/** Notes `error` as `state`'s failure unless one is noted, whatever value was thrown. */
function noteFailure(state: { failure: string | null }, error: unknown): void {
  if (state.failure !== null || heldIssue() !== undefined) return;
  state.failure = "failed";
  try {
    if (error instanceof Error) state.failure = `failed: ${String(error.message).split("\n")[0]}`;
  } catch {
    // A value that refuses to be read is noted without its message; the caller rethrows it as it was.
  }
}

/** What keeps `recording` from its file: `failure` (`failed`'s), a title whose test did not end, or no play at all. */
export function unwritten(recording: Recording, failure: string | null): string | null {
  if (failure !== null) return failure;
  const absent = [...recording.titles].filter((title) => !recording.finished.has(title));
  if (absent.length > 0) return `${absent.length} not recorded, as '${absent[0]}'`;
  return recording.start === null ? "no play recorded" : null;
}

/**
 * Puts in `recording` the `heldRows` of each title that `held` gives a skipped run of, with a line to `say`; `frozen()`
 * gives the checked-in file. A reason keeps the file where the run's start differs from its recorded one, which its rows'
 * first changes read against, or there is no file yet (#5978), or a held test may have been renamed.
 */
export function keepHeldRows(
  recording: Recording,
  held: (title: string) => SkippedRun | undefined,
  frozen: () => ExpectedData | null,
  say: (line: string) => void,
): string | null {
  const titles = [...recording.titles].filter((title) => held(title) !== undefined);
  if (titles.length === 0) return null;
  const data = frozen();
  if (data === null) return heldUnfrozen(titles);
  const named = titles.map((title) => `'${title}'`).join(", ");
  if (
    recording.start !== null &&
    canonicalText(recording.start) !== canonicalText(data.recorded.start)
  )
    return `the recorded start differs from the frozen one, which the rows of held ${named} read against`;
  const bare = titles.filter((title) => data.tests[title] === undefined);
  const orphans = Object.keys(data.tests).filter((title) => !recording.titles.has(title));
  if (bare.length > 0 && orphans.length > 0) {
    const list = (each: readonly string[]) => each.map((title) => `'${title}'`).join(", ");
    return `the file has no rows of held ${list(bare)}, and rows of ${list(orphans)}, which no test declares: give the rows of a renamed test its new title in the file, take out those of a removed one, then record again`;
  }
  recording.start ??= data.recorded.start;
  for (const title of titles) {
    const played = recording.tests.get(title) ?? [];
    const { rows, line } = heldRows(title, held(title)!, played, data.tests[title] ?? []);
    say(line);
    if (rows.length > 0) recording.tests.set(title, rows);
    else recording.tests.delete(title);
    recording.finished.add(title);
  }
  return null;
}

/** How much of what stopped a held test its line shows. */
const STOP_SHOWN = 200;

/**
 * The rows a record run gives held `title`, whose test `run` skipped, and the line that says so: the
 * `played` ones up to what stopped it, each a play of its `frozen` row's source and options, then the frozen ones. Else
 * the frozen ones: a `differs` entry's plays may be the wrong answer it waits on, and other plays do not say which row
 * is theirs. Not seen: a play put before one of the same source and options, which only the file's diff shows.
 */
function heldRows(
  title: string,
  { entry, stop }: SkippedRun,
  played: readonly PlayedRow[],
  frozen: readonly PlayedRow[],
): { readonly rows: readonly PlayedRow[]; readonly line: string } {
  const held = `held '${title}' (#${entry.issue})`;
  const byHand = "a text in them that the change alters is changed by hand";
  const keep = (line: string) => ({ rows: frozen, line: `${held}: ${line}` });
  if (frozen.length === 0)
    return keep(
      "no rows in the file; nothing to do if it plays none, else write them by hand, as V30 gives them",
    );
  if (entry.kind === "differs")
    return keep(
      `its rows are kept as frozen, as its plays may be the wrong answer that it waits on; ${byHand}`,
    );
  if (stop === null)
    return keep(
      "its rows are kept as frozen, as its test runs to its end now: where it passes without the recorder, take its entry off the list and record again",
    );
  const input = (row: PlayedRow | undefined) => canonicalText([row?.source, row?.fresh]);
  if (played.some((row, at) => input(row) !== input(frozen[at])))
    return keep(
      "its rows are kept as frozen, as it plays other sources or options than theirs: write the rows of the added or changed plays by hand",
    );
  const left = frozen.slice(played.length);
  const kept = left.length === 0 ? "" : `, the last ${left.length} kept as frozen; ${byHand}`;
  return {
    rows: [...played, ...left],
    line:
      `${held}: ${played.length} of ${frozen.length} rows recorded again${kept}. Its test then stops, which is right for a ` +
      `refusal; for anything else, check the recorded rows first: ${stop.replaceAll(/\s+/gu, " ").slice(0, STOP_SHOWN)}`,
  };
}

/**
 * The start a record run's file takes from `frozen`, the checked-in file: its recorded start where its first title is
 * `listed`, as that title's play gave it and no play of a record run gives it again (a listed test is held there); else
 * none, the run's first play giving it, which `keepHeldRows` compares. So in such a file, a real change to the start
 * shows only as differences in the recorded rows' first operations, in the reviewed diff (#5978).
 */
export function frozenStart(
  frozen: ExpectedData | null,
  listed: (title: string) => boolean,
): PlainData | null {
  const [first] = Object.keys(frozen?.tests ?? {});
  return frozen !== null && first !== undefined && listed(first) ? frozen.recorded.start : null;
}

/** The expected file a record run writes of `recording`: its titles in their declaration order. */
export function recordedData(
  recording: Recording,
  provenance: { readonly how: string; readonly commit: string },
): ExpectedData {
  return {
    recorded: { ...provenance, start: recording.start },
    tests: Object.fromEntries(
      [...recording.titles].flatMap((title) => {
        const rows = recording.tests.get(title);
        return rows === undefined ? [] : [[title, rows]];
      }),
    ),
  };
}

/** A record run's play: its trace, how it ended, and its source. */
export interface RecordedPlay {
  readonly trace: PlayTrace;
  readonly ended: string;
  readonly source: string;
}

/** A record run's fixture plays, by title, in the process of their file's writer (`recordsFixtures`) only. */
const fixtureRecordings = new Map<string, RecordedPlay>();
let fixturesOwned = false;

/**
 * `node:test`'s `test` for a test file whose plays are checked: `file` is its `import.meta.url`. A test must play each of
 * its rows, in order; one it does not reach fails it. After the file's tests, a title of the expected file that none of
 * them declares fails the run, also where the run selects some of them. In a record run, each play gives its row and the
 * file is written as `writeOnExit` says, once every title's test ran to its end and no play failed (`unwritten`).
 */
export function expectedTest(
  file: string,
): (title: string, body: () => Promise<void> | void) => void {
  const data = dataPath(file);
  const titles = declared.get(data) ?? new Set<string>();
  if (!declared.has(data)) {
    declared.set(data, titles);
    if (RECORD_FROZEN) recordsFile(file, data);
    else
      after(() => {
        noOrphans(data, titles);
      });
  }
  return (title, body) => {
    if (RECORD_FROZEN) attempt(failed, () => declareTitle(recordings.get(data)!, title));
    titles.add(title);
    void nodeTest(title, () => {
      const state: Running = { data, title, next: 0 };
      return running.run(state, async () => {
        await body();
        if (RECORD_FROZEN) recordings.get(data)!.finished.add(title);
        else allPlayed(title, data, state.next, rowsOf(data, title).length);
      });
    });
  };
}

/** `data`, the expected file of `file`, written at a record run's exit unless `keepHeldRows` or `unwritten` says why not. */
function recordsFile(file: string, data: string): void {
  const provenance = { how: howOf(file), commit: recordingCommit(data, RECORD_COMMIT) };
  const recording = newRecording();
  recording.start = frozenStart(
    dataOf(data),
    (title) => issueOf(import.meta.url, title) !== undefined,
  );
  recordings.set(data, recording);
  writeOnExit(
    data,
    () =>
      failed.failure ??
      keepHeldRows(
        recording,
        (title) => skippedListed(import.meta.url, title),
        () => dataOf(data),
        (line) => console.error(`${data}: ${line}`),
      ) ??
      unwritten(recording, null),
    () => writeFileSync(data, expectedText(recordedData(recording, provenance))),
  );
}

/**
 * The running test's next play: `input` played with the operations of its next row, and its trace checked against
 * that row. Throws naming the test, the row, the operation and the first differing path. In a record run, the row is
 * the play's own (`recordedPlay`), the first play of the file giving its base state, kept once the play passed it; a
 * failure anywhere in it is noted (`failed`).
 */
export function play(input: PlayInput): Promise<ExpectedTrace> {
  return RECORD_FROZEN ? attempting(failed, () => playNext(input)) : playNext(input);
}

async function playNext(input: PlayInput): Promise<ExpectedTrace> {
  const state = running.getStore();
  if (state === undefined) throw new Error("A play runs inside a test made by expectedTest.");
  const build = await loadPlay(input.plan, input.program);
  const position = state.next;
  state.next += 1;
  if (RECORD_FROZEN) {
    const recording = recordings.get(state.data)!;
    const { trace, ended } = recordedPlay(input, build);
    const start = recording.start ?? trace.start;
    const row = rowOf(trace, input.source, input.fresh, start, ended, input.holds);
    const played = playRow(input, build, row, start, where(state.title, position, input));
    recording.start = start;
    recording.tests.set(state.title, [...(recording.tests.get(state.title) ?? []), row]);
    return played;
  }
  const row = expectedRow(state.title, state.data, rowsOf(state.data, state.title), position);
  return playRow(
    input,
    build,
    row,
    dataOf(state.data)!.recorded.start,
    where(state.title, position, input),
    dataOf(state.data)!.recorded.how,
  );
}

/** An entry of `FIXTURE_PLAYS`: a waiting fixture's name, an answer count, its fresh options; together its row's title. */
export type FixtureEntry = readonly [string, number, FreshRuntimeOptions];

/** The title of `entry`'s row in the shared fixtures file. */
export function fixtureTitle([name, answers, fresh]: FixtureEntry): string {
  return `${name} ${answers} ${canonicalText(fresh)}`;
}

/** `value`'s field `key` when it is an object, else `undefined`: a read of a play's projected data. */
export function fieldOf(value: PlainData | undefined, key: string): PlainData | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value[key]
    : undefined;
}

/** The events of `trace`'s operations in order, each as the trace projects it. */
export function playedEvents(trace: ExpectedTrace): readonly PlainData[] {
  return trace.operations.flatMap(({ events }) => (Array.isArray(events) ? events : []));
}

/** The failure in `trace`'s state after its last operation: its code, message and line (zero-based), or `null`. */
export function lastFailure(
  trace: ExpectedTrace,
): { readonly code: PlainData; readonly message: PlainData; readonly line: PlainData } | null {
  const failure = fieldOf(trace.operations.at(-1)?.state, "failure");
  if (failure === undefined || failure === null) return null;
  return {
    code: fieldOf(failure, "code") ?? null,
    message: fieldOf(failure, "message") ?? null,
    line: fieldOf(fieldOf(fieldOf(failure, "span"), "start"), "line") ?? null,
  };
}

/**
 * `play` of the generator's output for waiting fixture `name` against the test's next row: for its plan as the fixtures
 * compile it with `warnings` (`waitingPlan`), or `plan`, its source compiled otherwise. In a record run, a failure in it
 * is noted (`failed`).
 */
export function playFixture(
  name: string,
  {
    plan: given,
    warnings,
    ...input
  }: Omit<PlayInput, "plan" | "source" | "program"> & {
    readonly plan?: InstructionPlan;
    readonly warnings?: readonly string[];
  },
): Promise<ExpectedTrace> {
  const run = async () => {
    if (given !== undefined && warnings !== undefined)
      throw new Error(
        "A fixture's play takes its plan or the warnings its compile gives, not both.",
      );
    const plan = given ?? waitingPlan(name, warnings);
    return play({ ...input, plan, source: `fixture:${name}`, program: generateJavaScript(plan) });
  };
  return RECORD_FROZEN ? attempting(failed, run) : run();
}

/**
 * The default play of `entry` on a fresh session of generated code, checked against its row in the shared fixtures
 * file; with `continued`, also restored and forked at every stop. Any test may play any entry, any number of times;
 * `tests/runtime/chain/fixture-plays.test.ts` plays every row, and its record run alone records them; in any record
 * run, a failure in it is noted (`failed`).
 */
export function fixturePlay(
  entry: FixtureEntry,
  options: { readonly continued?: true } = {},
): Promise<ExpectedTrace> {
  return RECORD_FROZEN
    ? attempting(failed, () => playFixtureEntry(entry, options))
    : playFixtureEntry(entry, options);
}

async function playFixtureEntry(
  entry: FixtureEntry,
  options: { readonly continued?: true },
): Promise<ExpectedTrace> {
  const [name, answers, fresh] = entry;
  const plan = waitingPlan(name);
  const title = fixtureTitle(entry);
  const input: PlayInput = {
    plan,
    source: `fixture:${name}`,
    program: generateJavaScript(plan),
    fresh,
    record: { answers },
    ...options,
  };
  const build = await loadPlay(input.plan, input.program);
  const where = `fixture '${title}'`;
  if (RECORD_FROZEN && fixturesOwned) {
    const recorded = { ...recordedPlay(input, build), source: input.source };
    const own = ({ trace, ended, source }: RecordedPlay) =>
      canonicalText(rowOf(trace, source, trace.fresh, trace.start, ended));
    const before = fixtureRecordings.get(title);
    if (before !== undefined && own(before) !== own(recorded))
      throw new Error(`${where} is recorded otherwise by two plays.`);
    const { trace, ended } = recorded;
    const row = rowOf(trace, input.source, fresh, trace.start, ended);
    const played = playRow(input, build, row, trace.start, where);
    fixtureRecordings.set(title, recorded);
    return played;
  }
  const row = expectedRow(title, FIXTURES, rowsOf(FIXTURES, title), 0);
  const { start, how } = dataOf(FIXTURES)!.recorded;
  return playRow(input, build, row, start, where, how);
}

/**
 * In a record run, makes the test file `file` (its `import.meta.url`), which plays each of `entries`, the writer of the
 * shared fixtures file: written as `writeOnExit` says, with exactly `entries`' rows (`fixturesData`), unless a failure
 * was noted in the process (`failed`). Another test file's record run checks its fixture plays against the file.
 */
export function recordsFixtures(file: string, entries: readonly FixtureEntry[]): void {
  if (!RECORD_FROZEN) return;
  const provenance = { how: howOf(file), commit: recordingCommit(FIXTURES, RECORD_COMMIT) };
  const titles = entries.map(fixtureTitle);
  fixturesOwned = true;
  writeOnExit(
    FIXTURES,
    () => failed.failure ?? unrecordedFixtures(titles, fixtureRecordings),
    () =>
      writeFileSync(FIXTURES, expectedText(fixturesData(provenance, titles, fixtureRecordings))),
  );
}

/** What keeps the fixture plays `plays` from the shared file of `titles`: a title not recorded, or one of no entry. */
function unrecordedFixtures(
  titles: readonly string[],
  plays: ReadonlyMap<string, RecordedPlay>,
): string | null {
  const absent = titles.filter((title) => !plays.has(title));
  if (absent.length > 0) return `${absent.length} not recorded, as '${absent[0]}'`;
  const extra = [...plays.keys()].filter((title) => !titles.includes(title));
  return extra.length > 0 ? `${extra.length} of no entry, as '${extra[0]}'` : null;
}

/**
 * The shared fixtures file of `plays`, exactly one per title of `titles`, refused otherwise: its titles in sorted order,
 * its base state that of the first title's play, each row's first changes against it.
 */
export function fixturesData(
  provenance: { readonly how: string; readonly commit: string },
  titles: readonly string[],
  plays: ReadonlyMap<string, RecordedPlay>,
): ExpectedData {
  if (new Set(titles).size !== titles.length)
    throw new Error(`${FIXTURES}: not written, an entry given twice.`);
  const missing = unrecordedFixtures(titles, plays);
  if (missing !== null) throw new Error(`${FIXTURES}: not written, ${missing}.`);
  const sorted = [...titles].sort();
  const start = plays.get(sorted[0]!)!.trace.start;
  const tests = Object.fromEntries(
    sorted.map((title): [string, readonly PlayedRow[]] => {
      const { trace, ended, source } = plays.get(title)!;
      return [title, [rowOf(trace, source, trace.fresh, start, ended)]];
    }),
  );
  return { recorded: { ...provenance, start }, tests };
}

/**
 * A record run's play of `input` on `build`: the test's own operations, its ending `given` where they stop before the
 * session ends, or else the host operations `Play` chooses (`input.record`) on a session of its own, its ending
 * `Play`'s. Play's bounds end it.
 */
function recordedPlay(
  input: PlayInput,
  build: Awaited<ReturnType<typeof loadPlay>>,
): { readonly trace: PlayTrace; readonly ended: string } {
  if (input.operations !== undefined || input.more !== undefined) {
    const trace = playTrace({
      build,
      fresh: input.fresh,
      operations: input.operations ?? [],
      ...(input.more === undefined ? {} : { more: input.more }),
      ...hostOf(input),
    });
    return { trace, ended: trace.ending === "running" ? "given" : trace.ending };
  }
  const builtins = input.host?.();
  const side = waitingSide(createFreshGeneratedSession(build, input.fresh, builtins), build, {
    builtins,
  });
  const host = new PlayHost();
  const chosen = input.record ?? {};
  const driver = new Play(
    side,
    host,
    chosen.policy ?? "first",
    {
      answers: chosen.answers ?? ANSWERS,
      sceneTimeMs: chosen.sceneTimeMs ?? SCENE_TIME_MS,
      pressesPerBlock: PRESSES_PER_BLOCK,
    },
    chosen.clock,
    chosen.presses,
  );
  const operations: PlayOperation[] = [];
  let next: HostOperation | PlayEnding = driver.first();
  while (typeof next !== "string") {
    const operation = playOperation(next);
    operations.push(operation);
    const result = apply(side, operation, host);
    // EVIDENCE: invariant: a generated session's events are today's events' shape (`GeneratedEvent`).
    next = driver.next(next, result.outcome, result.events as readonly InterpreterEvent[]);
  }
  return {
    trace: playTrace({ build, fresh: input.fresh, operations, ...hostOf(input) }),
    ended: next,
  };
}

/** `Play`'s operation as a play applies it: an observation without the wait it answers, which no session is given. */
function playOperation(operation: HostOperation): PlayOperation {
  if (operation.kind !== "observeTime") return operation;
  return { kind: "observeTime", nowMs: operation.nowMs, reports: operation.reports };
}

/** The command that records the expected file of the compiled test `file` again. */
function howOf(file: string): string {
  const path = relative(resolve("."), fileURLToPath(file)).split("\\").join("/");
  return `node tools/test-runner/record-frozen.mjs ${path}, after a build`;
}

/**
 * `data` as the expected files lay it out: one event and one changed field per line, unindented, so that a reviewer
 * reads a row by its title and a diff shows the values that moved; `canonicalText` keeps a negative zero.
 */
export function expectedText(data: ExpectedData): string {
  const c = canonicalText;
  const lines = ["{", `"recorded": ${c(data.recorded)},`, `"tests": {`];
  const titles = Object.entries(data.tests);
  titles.forEach(([title, rows], titleIndex) => {
    lines.push(`${c(title)}: [`);
    rows.forEach((row, rowIndex) => {
      const rowEnd = rowIndex < rows.length - 1 ? "," : "";
      const holds = "holds" in row;
      lines.push(
        `{"source": ${c(row.source)}, "fresh": ${c(row.fresh)}, "ending": ${c(row.ending)},${holds ? ` "holds": "records-without-state",` : ""} "operations": [`,
      );
      row.operations.forEach((operation, operationIndex) => {
        const operationEnd = operationIndex < row.operations.length - 1 ? "," : "";
        lines.push(
          `{"operation": ${c(operation.operation)}, "outcome": ${c(operation.outcome)}, "interrupt": ${c(operation.interrupt)},${operation.calls === undefined ? "" : ` "calls": ${c(operation.calls)},`} "events": [`,
        );
        operation.events.forEach((event, eventIndex) =>
          lines.push(`${c(event)}${eventIndex < operation.events.length - 1 ? "," : ""}`),
        );
        if (!("changed" in operation)) {
          lines.push(`]}${operationEnd}`);
          return;
        }
        lines.push(`], "changed": {`);
        const fields = Object.entries(operation.changed);
        fields.forEach(([field, value], fieldIndex) =>
          lines.push(`${c(field)}: ${c(value)}${fieldIndex < fields.length - 1 ? "," : ""}`),
        );
        lines.push(`}}${operationEnd}`);
      });
      lines.push(holds ? `]}${rowEnd}` : `], "variables": ${c(row.variables)}}${rowEnd}`);
    });
    lines.push(`]${titleIndex < titles.length - 1 ? "," : ""}`);
  });
  lines.push("}", "}");
  return `${lines.join("\n")}\n`;
}

/** The title of each row of the shared fixtures file, once per row. */
export function fixtureTitles(): readonly string[] {
  return Object.entries(dataOf(FIXTURES)?.tests ?? {}).flatMap(([title, rows]) =>
    rows.map(() => title),
  );
}

/**
 * `inputs` played in order against `rows`, of the base state `start`, as a test made by `expectedTest` plays its title's
 * rows: for the helper's own tests, over rows given in memory.
 */
export async function playRows(
  inputs: readonly PlayInput[],
  rows: readonly ExpectedRow[],
  start: PlainData,
): Promise<ExpectedTrace[]> {
  const title = "rows in memory";
  const traces: ExpectedTrace[] = [];
  for (const [position, input] of inputs.entries()) {
    const row = expectedRow(title, "memory", rows, position);
    const build = await loadPlay(input.plan, input.program);
    traces.push(playRow(input, build, row, start, where(title, position, input)));
  }
  allPlayed(title, "memory", inputs.length, rows.length);
  return traces;
}

/**
 * `row`, `title`'s at `position`, played by its own operations on the generator's output of `plan` and checked, with its
 * file's base state `start` and no host functions: for a row whose own test does not get to it.
 */
export async function playFrozenRow(
  plan: InstructionPlan,
  title: string,
  position: number,
  row: PlayedRow,
  start: PlainData,
): Promise<void> {
  const program = generateJavaScript(plan);
  const { source } = row;
  // EVIDENCE: fixture: an expected file holds the fresh options its play was given (`playRow` compares them).
  const fresh = row.fresh as FreshRuntimeOptions;
  const holds = "holds" in row ? { holds: row.holds } : {};
  const input: PlayInput = { plan, source, program, fresh, ...holds };
  playRow(input, await loadPlay(plan, program), row, start, where(title, position, input));
}

/** The row at `position` of `title`'s `rows` in `data`; a missing one fails. */
function expectedRow(
  title: string,
  data: string,
  rows: readonly PlayedRow[],
  position: number,
): PlayedRow {
  const found = rows[position];
  if (found === undefined)
    throw new Error(
      `No expected row ${position} for '${title}' in ${data}: a new row is recorded as the file's header says.`,
    );
  return found;
}

/** Fails unless the test `title` played each of its `count` rows in `data`. */
function allPlayed(title: string, data: string, played: number, count: number): void {
  if (played !== count)
    throw new Error(
      `The test '${title}' played ${played} of its ${count} expected rows in ${data}.`,
    );
}

/** Fails where `data` has rows of a title none of its file's tests (`titles`) declares. */
function noOrphans(data: string, titles: ReadonlySet<string>): void {
  const orphaned = Object.keys(dataOf(data)?.tests ?? {}).filter((title) => !titles.has(title));
  if (orphaned.length > 0)
    throw new Error(
      `${data} has rows of no test of its file: ${orphaned.map((title) => `'${title}'`).join(", ")}.`,
    );
}

function where(title: string, position: number, input: PlayInput): string {
  return `'${title}', row ${position} (${JSON.stringify(input.source).slice(0, 80)})`;
}

/**
 * `input` played on `build` with `row`'s operations and checked against it, and its continued plays when asked; `how`
 * its file is recorded again, for a row of a file.
 */
function playRow(
  input: PlayInput,
  build: Awaited<ReturnType<typeof loadPlay>>,
  row: PlayedRow,
  start: PlainData,
  where: string,
  how?: string,
): ExpectedTrace {
  const again =
    how === undefined
      ? ""
      : `${recordAgainAs(how)}; a field added to every state or a raised number moves by one stated rule instead (docs/runtime/FORMATS.md)`;
  if (row.source !== input.source || !sameValue(row.fresh, plain(input.fresh)))
    throw new Error(`${where}: the row is of another play (its source or fresh options differ).`);
  if (("holds" in row ? row.holds : undefined) !== input.holds)
    throw new Error(
      `${where}: the row holds ${"holds" in row ? row.holds : "the whole play"}, its test asks otherwise.`,
    );
  const trace = playTrace({
    build,
    fresh: input.fresh,
    ...(input.operations === undefined && input.more === undefined
      ? { operations: row.operations.map((each) => each.operation) }
      : given(input, row, where, again)),
    ...hostOf(input),
  });
  checkRow(where, row, trace, start, again);
  const operations = trace.operations.map((each) => each.operation);
  if (input.continued === true)
    for (const continued of [
      { restoreAtStops: true },
      { restoreAtStops: true, forkRestored: true },
      { forkAtStops: true },
    ] as const) {
      const continuedTrace = playTrace({
        build,
        fresh: input.fresh,
        operations,
        continued,
        ...hostOf(input),
      });
      const compared = compareStructures(
        trace.operations.map((each) => ({ ...each })),
        continuedTrace.operations.map((each) => ({ ...each })),
      );
      if (!compared.equal)
        throw new Error(
          `${where}: continued ${JSON.stringify(continued)} differs at ${renderPath(compared.mismatches[0]!.path)}.`,
        );
    }
  return { ...trace, source: input.source, fresh: input.fresh, ending: row.ending };
}

/**
 * `input`'s own steps and driver, each operation they resolve to required to be `row`'s at its place before it is
 * applied: the row states the operations beforehand, and a step or a driver that gives another fails there.
 */
function given(
  input: PlayInput,
  row: PlayedRow,
  where: string,
  again: string,
): Pick<Parameters<typeof playTrace>[0], "operations" | "more"> {
  const stated = (index: number, operation: PlayOperation): PlayOperation => {
    const expected = row.operations[index]?.operation;
    if (expected === undefined || canonicalText(expected) !== canonicalText(operation))
      throw new Error(
        `${where}, operation ${index}: the play gives ${JSON.stringify(operation)?.slice(0, 300)}, its row ${JSON.stringify(expected)?.slice(0, 300) ?? "none"}${again}.`,
      );
    return operation;
  };
  const operations = (input.operations ?? []).map(
    (step, index): PlayStep =>
      (before) =>
        stated(index, typeof step === "function" ? step(before) : step),
  );
  const { more } = input;
  if (more === undefined) return { operations };
  return {
    operations,
    more: (before) => {
      const operation = more(before);
      return operation === null ? null : stated(before.length, operation);
    },
  };
}

/**
 * A negative play: `input`, a deliberately wrong program, played with the operations of `twin`, a right play of the same
 * source and fresh options; whether it differs from `twin` at `path` (a dotted path into the trace, such as
 * `operations.0.state.rng`). It is checked against no row.
 */
export async function differs(
  input: PlayInput,
  twin: ExpectedTrace,
  path: string,
): Promise<boolean> {
  if (twin.source !== input.source || !sameValue(plain(twin.fresh), plain(input.fresh)))
    throw new Error("A negative play's twin must be of the same source and fresh options.");
  const trace = playTrace({
    build: await loadPlay(input.plan, input.program),
    fresh: input.fresh,
    operations: twin.operations.map((each) => each.operation),
    ...hostOf(input),
  });
  const [mine, its] = [at(trace, path), at(twin, path)];
  if (mine === undefined || its === undefined)
    throw new Error(`A negative's path names a value of both plays: ${path}.`);
  return canonicalText(mine) !== canonicalText(its);
}

/** A play of `input`'s `run` alone, checked against no row: for a defect the session refuses as it runs. */
export async function runOnce(input: PlayInput): Promise<PlayTrace> {
  return playTrace({
    build: await loadPlay(input.plan, input.program),
    fresh: input.fresh,
    operations: [{ kind: "run" }],
    ...hostOf(input),
  });
}

/**
 * The row of `trace`, a play of `source` with `fresh` that ends as `ended`, its first changes against
 * `start`: a play's row as `expected/<stem>.json` holds it. With `holds` `"records-without-state"`, the row of its
 * records without their states.
 */
export function rowOf(
  trace: PlayTrace,
  source: string,
  fresh: FreshRuntimeOptions,
  start: PlainData,
  ended: string,
): ExpectedRow;
export function rowOf(
  trace: PlayTrace,
  source: string,
  fresh: FreshRuntimeOptions,
  start: PlainData,
  ended: string,
  holds: "records-without-state" | undefined,
): PlayedRow;
export function rowOf(
  trace: PlayTrace,
  source: string,
  fresh: FreshRuntimeOptions,
  start: PlainData,
  ended: string,
  holds?: "records-without-state",
): PlayedRow {
  if (holds === "records-without-state") return recordsRowOf(trace, source, fresh, ended);
  if (!endsAs(trace.ending, ended))
    throw new Error(`A play whose row ends as '${ended}' ends '${trace.ending}'.`);
  let before = start;
  let calls: PlainData = [];
  const operations = trace.operations.map((each): ExpectedOperation => {
    const changed = changes(before, each.state);
    before = each.state;
    const callsChanged = canonicalText(each.calls) !== canonicalText(calls);
    calls = each.calls;
    return {
      operation: each.operation,
      events: listOf(each.events).map(digested),
      outcome: digested(each.outcome),
      interrupt: digested(each.interrupt),
      ...(callsChanged ? { calls: digested(each.calls) } : {}),
      changed,
    };
  });
  return {
    source,
    fresh: digested(plain(fresh)),
    ending: ended,
    operations,
    variables: digested(trace.variables),
  };
}

/** `rowOf`, holding each operation's record without its state (`PlayInput.holds`). */
function recordsRowOf(
  trace: PlayTrace,
  source: string,
  fresh: FreshRuntimeOptions,
  ended: string,
): RecordsRow {
  if (!endsAs(trace.ending, ended))
    throw new Error(`A play whose row ends as '${ended}' ends '${trace.ending}'.`);
  return {
    source,
    fresh: digested(plain(fresh)),
    ending: ended,
    holds: "records-without-state",
    operations: trace.operations.map((each) => ({
      operation: each.operation,
      events: listOf(each.events).map(digested),
      outcome: digested(each.outcome),
      interrupt: digested(each.interrupt),
      calls: digested(each.calls),
    })),
  };
}

/** Whether a trace's ending agrees with its row's: the same, or `running` where the row's play stopped first. */
function endsAs(ending: PlayTrace["ending"], ended: string): boolean {
  return ending === "running" ? ended !== "halted" && ended !== "failed" : ending === ended;
}

/** Checks `trace` against `row`, and for a row that holds state the whole projected state after each operation. */
function checkRow(
  where: string,
  row: PlayedRow,
  trace: PlayTrace,
  start: PlainData,
  again: string,
): void {
  const fail = (
    operation: number | null,
    path: string,
    expected: unknown,
    actual: unknown,
  ): never => {
    const show = (value: unknown) => JSON.stringify(value)?.slice(0, 600);
    throw new Error(
      `${where}${operation === null ? "" : `, operation ${operation}`}: ${path} differs from its expected row${again}.\nexpected: ${show(expected)}\nactual:   ${show(actual)}`,
    );
  };
  const same = (operation: number | null, path: string, expected: PlainData, actual: PlainData) => {
    if (!sameValue(expected, digested(actual))) fail(operation, path, expected, actual);
  };
  if (!endsAs(trace.ending, row.ending)) fail(null, "ending", row.ending, trace.ending);
  if (trace.operations.length !== row.operations.length)
    fail(null, "operations", row.operations.length, trace.operations.length);
  if ("holds" in row) {
    // Each operation's record but its state, which is not frozen.
    row.operations.forEach((stated, index) => {
      const actual = trace.operations[index]!;
      if (canonicalText(stated.operation) !== canonicalText(actual.operation))
        fail(index, "operation", stated.operation, actual.operation);
      const events = listOf(actual.events);
      if (events.length !== stated.events.length)
        fail(index, "events (their number)", stated.events, actual.events);
      // Of the same number, checked above.
      stated.events.forEach((event, at) => same(index, `events[${at}]`, event, events[at]!));
      same(index, "outcome", stated.outcome, actual.outcome);
      same(index, "interrupt", stated.interrupt, actual.interrupt);
      same(index, "calls", stated.calls, actual.calls);
    });
    return;
  }
  let expected: Fields = fieldsOf(start);
  let calls: PlainData = [];
  row.operations.forEach((stated, index) => {
    const actual = trace.operations[index]!;
    const events = listOf(actual.events);
    if (events.length !== stated.events.length)
      fail(index, "events (their number)", stated.events, actual.events);
    // Of the same number, checked above.
    stated.events.forEach((event, at) => same(index, `events[${at}]`, event, events[at]!));
    same(index, "outcome", stated.outcome, actual.outcome);
    same(index, "interrupt", stated.interrupt, actual.interrupt);
    if (stated.calls !== undefined) calls = stated.calls;
    same(index, "calls", calls, actual.calls);
    expected = { ...expected, ...stated.changed };
    const state = fieldsOf(actual.state);
    // The comparison counts the fields' order (`compareStructures`), so the row does too.
    same(index, "state (its fields, in order)", Object.keys(expected), Object.keys(state));
    // The same fields, checked above.
    for (const key of Object.keys(expected))
      same(index, `state.${key}`, expected[key]!, state[key]!);
  });
  same(null, "variables", row.variables, trace.variables);
}

/** The fields of `after` whose value differs from `before`'s, each whole and digested where large. */
function changes(before: PlainData, after: PlainData): Fields {
  const from = fieldsOf(before);
  const changed: Record<string, PlainData> = {};
  for (const [key, value] of Object.entries(fieldsOf(after)))
    if (!Object.hasOwn(from, key) || !sameValue(from[key]!, value)) changed[key] = digested(value);
  return changed;
}

/** `value`'s top-level fields: a projected state, or its base, is a plain object. */
function fieldsOf(value: PlainData): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("A projected state is a plain object of its fields.");
  return value;
}

/** `value` as plain data, as the rows hold it: its canonical text read back. */
function plain(value: unknown): PlainData {
  const read: PlainData = JSON.parse(canonicalText(value));
  return read;
}

/** `value`, or its digest when its canonical text exceeds `DIGEST_ABOVE` bytes. */
function digested(value: PlainData): PlainData {
  if (isDigest(value)) return value;
  const text = canonicalText(value);
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= DIGEST_ABOVE) return value;
  const digest: Digest = { $digest: createHash("sha256").update(text).digest("hex"), bytes };
  return digest;
}

function isDigest(value: PlainData): value is Digest {
  return typeof value === "object" && value !== null && Object.hasOwn(value, "$digest");
}

/** Whether `expected` and `actual` are one value: equal canonical text, a large one by its digest. */
function sameValue(expected: PlainData, actual: PlainData): boolean {
  return canonicalText(digested(expected)) === canonicalText(digested(actual));
}

function listOf(value: PlainData): readonly PlainData[] {
  if (!Array.isArray(value)) throw new TypeError("A trace's events are a list.");
  return value;
}

/**
 * The value at `path` in `trace`: `operations.<n>.<part>` (`events`, `outcome`, `interrupt`, `calls`, `state`) and then
 * dotted property names and indexes into it; `undefined` where it holds none.
 */
function at(trace: PlayTrace | ExpectedTrace, path: string): PlainData | undefined {
  const [head, index, part, ...rest] = path.split(".");
  const operation = trace.operations[Number(index)];
  if (head !== "operations" || operation === undefined)
    throw new Error(`A negative's path names an operation of its twin: ${path}.`);
  const parts: Readonly<Record<string, PlainData>> = {
    events: operation.events,
    outcome: operation.outcome,
    interrupt: operation.interrupt,
    calls: operation.calls,
    state: operation.state,
  };
  let value: PlainData | undefined = part === undefined ? undefined : parts[part];
  for (const step of rest)
    value =
      typeof value === "object" && value !== null
        ? Array.isArray(value)
          ? value[Number(step)]
          : value[step]
        : undefined;
  return value;
}

function hostOf(input: PlayInput): { readonly host?: () => RuntimeCapabilities["builtins"] } {
  return input.host === undefined ? {} : { host: input.host };
}

/** The expected file of the compiled test `file`: `tests/<dir>/expected/<stem>.json`, from the working directory. */
function dataPath(file: string): string {
  const path = relative(resolve("dist"), fileURLToPath(file));
  const match = /^(tests\/.+)\/([^/]+)\.test\.js$/u.exec(path.split("\\").join("/"));
  if (match === null)
    throw new Error(`An expected test file is a compiled test under dist/tests/: ${file}.`);
  return `${match[1]}/expected/${match[2]}.json`;
}

function dataOf(data: string): ExpectedData | null {
  if (!loaded.has(data)) {
    const path = resolve(data);
    // EVIDENCE: fixture: the repository's expected file, checked in, in `ExpectedData`'s form.
    loaded.set(
      data,
      existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ExpectedData) : null,
    );
  }
  return loaded.get(data) ?? null;
}

/** `title`'s rows in `data`: an own property only, so that a title named like an object's property has none. */
function rowsOf(data: string, title: string): readonly PlayedRow[] {
  const tests = dataOf(data)?.tests;
  return tests !== undefined && Object.hasOwn(tests, title) ? tests[title]! : [];
}
