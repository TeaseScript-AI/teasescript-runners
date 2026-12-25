// Under `TEASESCRIPT_LISTED=plain` (#5802), per test a named entry of a held list lists (`tests/helpers/core-refusals.ts`
// or `player-refusals.ts`, `HELD_LISTS`), per top-level test of a whole-file entry, and per such file failing outside
// its tests: `listed #N passes|fails|fails in a hook|fails by a timeout|is skipped: FILE › NAME[: its error's first
// non-blank line, or its first failing child's]`, from Node's result (a timeout: the test's own limit, or its child
// process's where the error says ETIMEDOUT),
// FILE the entry's in the list; in `run-test-files.mjs`, and as a reporter for named files (`test-output-filter.mjs`).
// A named entry is matched by its test file's source, or by the entry record the list's wrapper writes for a test
// registered outside a test file, as `expected-play.ts` registers its plays (`write` in `core-refusals.ts`).
// Under `TEASESCRIPT_LISTED=refusals` (#6550), the same, and below the line of each named entry that fails, each
// refusal of the candidate route (`CORE_BACKEND.analyze`) its body met, with the hooks the body registers and its
// subtests, listed ones too, in their order: `listed #N refusal I/K (screen|answers): FILE › NAME: SENTENCE [PLACE],
// PATH START-END: TEXT`, the stage the syntax screen's or any past it; PLACE at the screen `in KIND`, the kind of the
// node the refused form stands in (a written type's `letStatement` or `functionParameter`, the type it is part of, or
// `program` for a statement of the file's own), past it `at FORM; held because REASON`, FORM the refused node's kind,
// with an operand's owner and position (`sayStatement pacing`), REASON the reason of the route's held gate at the
// site, or `(none named)`, `(no held gate at its site)` or `(no gates listed: ERROR)`, both as
// `tools/refusal-count.mjs` counts them (`refusalPlaces`); the offsets in the project file PATH,
// TEXT the construct's first 80 characters; or with none `listed #N no refusal: FILE › NAME: LINE: TEXT`, its
// failure's first stack frame under `dist/tests/` (`(no line under dist/tests/)` without one) and that line's text. A
// hook its file or a parent registers is not watched: one that fails says so in the outcome (`fails in a hook`). A
// passing or skipped entry gets no line but its outcome's. The test processes' output also shows each record.
// The table of first refusals: `rg -o '^listed #N (refusal 1/\d+ \(\w+\)|no refusal)' | sort | uniq -c`, with the
// sentence after `NAME: ` in each `refusal 1/` line.
// Options beside either mode (#6730), each unset by default, where the lines above stay as they are:
// - `TEASESCRIPT_LISTED_FAILURES=1`: below each failing entry's lines, its failed assertion as `listed #N failure 1/1:
//   FILE › NAME: LINE: TEXT`, its failing line as for `no refusal`, then each line of the error's message, actual
//   against expected in Node's diff, as `listed #N   LINE`.
// - `TEASESCRIPT_LISTED_SINCE=REV`: lines only for the entries the list has at the head and REV's has not with the same
//   issue (added or moved), and at the end `listed since REV: K added or moved`, then `listed #N not run: FILE › NAME`
//   for each of them no result came for.
// - `TEASESCRIPT_LISTED_CASES=PATH`, a pass for rows that gives no outcome (no line above but `not run`): run the mode
//   without it for outcomes, then with it for rows. A listed body runs past each failed assertion of
//   `node:assert/strict`, a named import's too (not one called as `assert(value)`, in an unlisted subtest, or in a hook
//   or callback that runs after the body; `recordCases` in the list's wrapper), so its test's result may differ from
//   the mode's. Each failed one is printed as above, `I/K` each, and PATH, written at the end, holds the probe cases
//   (`tools/probe.mjs --route --cases`) of each entry's rows from its first failing one on: a row the body's compiles
//   up to the next assertion, failing where an assertion failed before the next compile (a child process's compiles
//   only through `records` of `tests/helpers/type-core/row-guard-records.ts`, a batch of them one row); a case per
//   compile, named `#N FILE › NAME: row R[, compile C]`, failing ones `(fails)`, with the host globals it declared
//   (`globals`), their values as `inputs` where `records` gives them, else from a domain file; a compile the same as an
//   earlier case of the entry (as a row compiled in each mode) is that case, `(fails)` where either fails. Then the
//   lines `listed cases: K written to PATH` and `listed cases: no outcomes in this run; …`. PATH is
//   the runner's; in a queue job, one under `$SX_OUT`. The spec reporter prints the records as they come, so a long
//   one can end where a listed line begins: read these lines from `listed #` on, not from a line's start.
// - `TEASESCRIPT_LISTED_RECORD=PATH`: at the end, PATH holds `{ complete, outcomes }`, per outcome line `{ issue, file,
//   test, outcome }` with its entry's own file and test (`*` for a whole file's), which a line's text cannot always tell
//   apart; `complete` is false where a result came without its test file, or a file did not run all its tests
//   (`run-test-files.mjs`). For `main-listing.mjs`. Under `refusals` also `refusals`, per refusal line and `no refusal`
//   line `{ issue, file, test, refusal, of, stage, sentence, in, form, because, path, start, end, text, line }` with its
//   entry's own file and test: `refusal` and `of` its I and K, 0 for `no refusal`, whose failing line is `line`; a field
//   the line has not, null. For TSV: `jq -r '.refusals[] | [.file, .test, .text] | @tsv'` (#6957).
// - `TEASESCRIPT_LISTED_SHARD=I/N`: the full suite's run runs only the files that can hold a listed test, shard I of N of
//   them (`listed-files.mjs`, #7457); a run of named files does not read it. For `main-listing.mjs`.
// The check of `refusals` (#7288): an entry the list holds as refused (no `kind: "differs"`) that fails having met no
// refusal gets `listed #N refused, met no refusal: FILE › NAME` (`(the whole file)` for a whole file's), where it fails
// now and what to do (`toRepair`), and the end `listed check: K entries held as refused met no refusal`, which fails the
// run; the record's `unrefused` holds them, each `{ issue, file, test, line }`, `line` null outside `dist/tests/`. One
// that a timeout ended before any refusal shows nothing of it, as load alone can do that (#8248): it gets `listed #N
// refused, ended by a timeout: …` and an end line of its own, is in the record's `timedOut`, and fails nothing. A named entry meets the refusals its body met, each child process's first too, and
// where it fails in a hook also its file's outside a listed test (of which the list's wrapper records the first alone,
// `recordRefusals` in `core-refusals.ts`); a whole file's, any its file met.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { HELD_LISTS, listedEntries, refusalEntries } from "./test-shards.mjs";

/** The Node options, by name with `_` read as `-`, that choose the test isolation, and those that read a configuration. */
const ISOLATION = /^--(?:experimental-)?test-isolation$/u;
const CONFIGURATION =
  /^--(?:config-file|experimental-config-file|experimental-default-config-file)$/u;
/** The modes `TEASESCRIPT_LISTED` takes. */
const MODES = ["plain", "refusals"];
/** The records the list's wrapper writes on a test process's output (`write` in `tests/helpers/core-refusals.ts`). */
const RECORD_ENTRY = "listed entry ";
const RECORD_REFUSAL = "listed refusal ";
const RECORDS = /^listed (?:entry|refusal|compile|assertion) /u;
/** A row's fields in the record's `refusals` after its entry and place (the header). */
const FIELDS = [
  "stage",
  "sentence",
  "in",
  "form",
  "because",
  "path",
  "start",
  "end",
  "text",
  "line",
];
/** A failure's text that a timeout gives: the limit of the test, a subtest or a hook, or `spawnSync`'s or `nodeChild`'s. */
const TIMED_OUT = /\bETIMEDOUT\b|^test timed out after \d+ms/u;
/**
 * Where an entry held as refused that met no refusal fails now, at `line` (null outside `dist/tests/`, undefined where a
 * record lacks it), and what to do: it may still be refused.
 */
export const toRepair = (line) =>
  `keep the row while its test fails, and correct the test where it fails now (a recorded answer with tools/test-runner/record-frozen.mjs), or the row's kind or issue; it fails at ${line ?? (line === null ? "a line outside dist/tests/" : "a place its record lacks")}`;
/** What to do about an entry held as refused that a timeout ended. */
export const TO_RUN_AGAIN =
  "this says nothing of its refusal; run its test file again with TEASESCRIPT_LISTED=refusals";
/** A map key of `parts`, each of which may hold any character, a title's tab too: their JSON. */
const keyOf = (...parts) => JSON.stringify(parts);

/**
 * The options beside the mode `env` asks for (the header): `{ failures, since, cases, record }`, `false` or `null` where unset;
 * throws for one, or `_SHARD`, set without `TEASESCRIPT_LISTED`, `TEASESCRIPT_LISTED_FAILURES` other than `1`, or an
 * empty one but `_SHARD`, whose value the suite's runner checks.
 */
export function listedOptions(env = process.env) {
  const { TEASESCRIPT_LISTED_FAILURES: failures, TEASESCRIPT_LISTED_SINCE: since } = env;
  const cases = env.TEASESCRIPT_LISTED_CASES;
  const record = env.TEASESCRIPT_LISTED_RECORD;
  const shard = env.TEASESCRIPT_LISTED_SHARD;
  if ([failures, since, cases, record, shard].every((value) => value === undefined))
    return { failures: false, since: null, cases: null, record: null };
  if (env.TEASESCRIPT_LISTED === undefined)
    throw new Error(
      "TEASESCRIPT_LISTED_FAILURES, _SINCE, _CASES, _RECORD and _SHARD go with TEASESCRIPT_LISTED=plain or refusals",
    );
  if (failures !== undefined && failures !== "1")
    throw new Error(`TEASESCRIPT_LISTED_FAILURES is 1 or unset, not ${JSON.stringify(failures)}`);
  for (const [name, value] of [
    ["SINCE", since],
    ["CASES", cases],
    ["RECORD", record],
  ])
    if (value === "") throw new Error(`TEASESCRIPT_LISTED_${name} is empty`);
  return {
    failures: failures === "1",
    since: since ?? null,
    cases: cases ?? null,
    record: record ?? null,
  };
}

/**
 * The mode of listed tests `env` asks for (`MODES`), or `false`, for a run of Node options `args` beside its
 * `NODE_OPTIONS`: throws for another value, for the switch with `CI` set, and for an isolation other than `process` or
 * a configuration file, which can set one: there a result can come without its test file.
 */
export function listedSwitch(env = process.env, args = []) {
  const value = env.TEASESCRIPT_LISTED;
  if (value === undefined) {
    listedOptions(env);
    return false;
  }
  if (!MODES.includes(value))
    throw new Error(
      `TEASESCRIPT_LISTED is "plain", "refusals" or unset, not ${JSON.stringify(value)}`,
    );
  if (env.CI !== undefined)
    throw new Error(
      "TEASESCRIPT_LISTED does not run in CI, where the list's own rule is the check",
    );
  listedOptions(env);
  // (`NODE_OPTIONS` as Node reads it, every `"` and `\` removed, as `test-output-filter.mjs` reads its selection)
  const options = [...args, ...(env.NODE_OPTIONS ?? "").replaceAll(/["\\]/gu, "").split(/\s+/u)];
  for (const [at, option] of options.entries()) {
    const joined = option.indexOf("=");
    const name = (joined < 0 ? option : option.slice(0, joined)).replaceAll("_", "-");
    if (CONFIGURATION.test(name))
      throw new Error(
        `TEASESCRIPT_LISTED takes no configuration file (${name}), which can set another isolation`,
      );
    if (
      ISOLATION.test(name) &&
      (joined < 0 ? options[at + 1] : option.slice(joined + 1)) !== "process"
    )
      throw new Error(
        "TEASESCRIPT_LISTED runs each test file in its own process only (`--test-isolation=process`), where each result names its file",
      );
  }
  return value;
}

const firstLine = (text) =>
  String(text)
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

/** The first stack frame of `error` in a compiled test file under `root`, as `PATH:LINE: TEXT`, or `null`. */
function failingLine(error, root) {
  const tests = join(root, "dist", "tests") + sep;
  for (const [, place, line] of String(error?.stack ?? "").matchAll(
    /((?:file:\/\/)?[^\s()]+\.js):(\d+):\d+/gu,
  )) {
    const path = place.startsWith("file://") ? fileURLToPath(place) : place;
    if (!path.startsWith(tests)) continue;
    let text = "";
    try {
      text = readFileSync(path, "utf8").split("\n")[Number(line) - 1]?.trim() ?? "";
    } catch {
      // (a file the run's tree no longer holds: its place alone)
    }
    return `${relative(root, path).replaceAll("\\", "/")}:${line}: ${text}`;
  }
  return null;
}

/**
 * The entries of the held lists at the head that REV's lists have not with the same issue, by `keyOf(FILE, NAME)`, with
 * their issue; the Playroom's list, where REV lacks it, has no entry there.
 */
function changedSince(root, rev) {
  const before = new Set(
    HELD_LISTS.flatMap((path, at) => {
      const shown = spawnSync("git", ["show", `${rev}:${path}`], { cwd: root, encoding: "utf8" });
      if (shown.status !== 0 && at === 0)
        throw new Error(`git show ${rev}:${path}: ${shown.stderr}`);
      return shown.status === 0 ? listedEntries(shown.stdout, `${rev}:${path}`) : [];
    }).map(({ file, test, issue }) => keyOf(file, test, issue)),
  );
  return new Map(
    (refusalEntries(join(root, "tests")) ?? [])
      .filter(({ file, test, issue }) => !before.has(keyOf(file, test, issue)))
      .map(({ file, test, issue }) => [keyOf(file, test), issue]),
  );
}

/** The lines of a failed assertion `I/K` of a listed test at `at`: its failing line, then its message's lines. */
function failureLines(issue, at, error, index, count, root) {
  const lines = String(error?.message ?? "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => `listed #${issue}   ${line}\n`);
  return [
    `listed #${issue} failure ${index}/${count}: ${at}: ${failingLine(error, root) ?? "(no line under dist/tests/)"}\n`,
    ...lines,
  ].join("");
}

/** Whether `record`, parsed after `kind`'s prefix, has the fields its reader takes (`write` in the list's wrapper). */
function recordOf(kind, record) {
  if (typeof record !== "object" || record === null) return false;
  if (kind === RECORD_ENTRY) return typeof record.name === "string";
  if (kind === RECORD_REFUSAL) return Array.isArray(record.ids);
  if (!Number.isInteger(record.id)) return false;
  if (kind === "listed compile ")
    return (
      Array.isArray(record.files) &&
      Array.isArray(record.globals) &&
      (record.inputs === undefined || Array.isArray(record.inputs))
    );
  // (an assertion: `failed`, and a failed one's message and stack, as the wrapper always writes them)
  return (
    record.failed === false ||
    (record.failed === true &&
      typeof record.message === "string" &&
      typeof record.stack === "string")
  );
}

/**
 * A listed test's probe cases (the header, `TEASESCRIPT_LISTED_CASES`) from its records `events` in order: a
 * row is the compiles up to the next assertion, failing where one failed before the next compile.
 */
function casesOf(issue, at, events) {
  const rows = [];
  for (const event of events)
    if (event.kind === "compile") {
      if (rows.length === 0 || rows.at(-1).closed)
        rows.push({ compiles: [], failing: false, closed: false });
      rows.at(-1).compiles.push(event);
    } else if (rows.length > 0) {
      rows.at(-1).closed = true;
      if (event.failed) rows.at(-1).failing = true;
    }
  const first = rows.findIndex((row) => row.failing);
  if (first < 0) return [];
  const cases = new Map();
  rows.slice(first).forEach((row, index) =>
    row.compiles.forEach(({ files, globals, inputs }, compile) => {
      const key = JSON.stringify([files, globals, inputs]);
      const earlier = cases.get(key);
      if (earlier !== undefined) {
        if (row.failing && !earlier.name.endsWith(" (fails)")) earlier.name += " (fails)";
        return;
      }
      cases.set(key, {
        name: `#${issue} ${at}: row ${first + index + 1}${row.compiles.length > 1 ? `, compile ${compile + 1}` : ""}${row.failing ? " (fails)" : ""}`,
        files,
        ...(globals.length > 0 ? { globals } : {}),
        ...(inputs === undefined ? {} : { inputs }),
      });
    }),
  );
  return [...cases.values()];
}

/**
 * Follows a run's events, as `on(type, listener)` registers them, and writes each listed test's line, with `refusals`
 * its refusals' lines, and with `options` (`listedOptions`) theirs. `root` is the checkout whose
 * held lists (`HELD_LISTS`) and `dist/tests/` the run reads. Returns `finish(unfinished)`, which writes the lines
 * and the files due at the run's end; `unfinished`, the count of files that did not run all their tests.
 */
export function trackListed(
  on,
  {
    root = process.cwd(),
    write = (line) => process.stdout.write(line),
    refusals = false,
    options = listedOptions(),
  } = {},
) {
  const named = new Map();
  const whole = new Map();
  for (const { file, test, issue, kind } of refusalEntries(join(root, "tests")) ?? [])
    if (test === "*") whole.set(file, { issue, kind });
    else named.set(keyOf(file, test), { issue, kind });
  const since = options.since === null ? null : changedSince(root, options.since);
  const reported = new Set();
  const cases = [];
  const recorded = [];
  // (under `refusals`: per refusal line and `no refusal` line, its row in the record)
  const rows = [];
  // (under `refusals`, by their source: the test files that met a refusal, those that met one outside a listed test,
  // the whole files that failed; and the entries held as refused that met no refusal, the header's check)
  const metIn = new Set();
  const outside = new Set();
  const wholeFailing = new Map();
  const unrefused = [];
  const timedOut = [];
  const sourceOf = (file) => {
    const compiled = /^dist[\\/](tests[\\/].*)\.js$/u.exec(relative(root, file))?.[1];
    return compiled === undefined ? undefined : `${compiled.replaceAll("\\", "/")}.ts`;
  };
  // per test file, by depth, the message of the first failure below a test still running there
  const failures = new Map();
  // the wrapper's records (`RECORDS`), per test file: its entries by nesting and name, in registration order, per
  // entry's id the refusals it met, and its compiles and assertions in order (`TEASESCRIPT_LISTED_CASES`)
  const entries = new Map();
  const met = new Map();
  const checked = new Map();
  // per test file, its output past its last line end (`test:stdout` comes in chunks, which may end inside a record)
  const partial = new Map();
  let unattributed = false;
  // (the line of an entry held as refused that met no refusal, kept for the check and the record)
  const unmet = ({ line, ...entry }, at, timeout) => {
    if (timeout) timedOut.push(entry);
    else unrefused.push({ ...entry, line });
    return `listed #${entry.issue} refused, ${timeout ? `ended by a timeout: ${at}: ${TO_RUN_AGAIN}` : `met no refusal: ${at}: ${toRepair(line)}`}\n`;
  };
  const listener = (passed) => (data) => {
    // (a result without its test file, as under an isolation the switch could not see: the run fails, once said)
    const fileEntry =
      data.nesting === 0 && data.file !== undefined && resolve(data.name) === data.file;
    if (data.entryFile === undefined && !fileEntry) {
      if (!unattributed)
        write(
          "listed run: a test's result came without its test file, so the listed outcomes are incomplete; the run fails\n",
        );
      unattributed = true;
      process.exitCode = 1;
      return;
    }
    const file = data.entryFile ?? data.file;
    if (file === undefined) return;
    const source = sourceOf(file);
    const below = failures.get(file) ?? [];
    failures.set(file, below);
    const child = below[data.nesting + 1];
    below.length = data.nesting + 1;
    const error = data.details?.error;
    const failure =
      error?.failureType === "subtestsFailed" && child !== undefined
        ? child
        : {
            message: firstLine(error?.cause?.message ?? error?.message ?? ""),
            error: error?.cause ?? error,
            timeout: TIMED_OUT.test(error?.cause?.message ?? error?.message ?? ""),
          };
    if (!passed) below[data.nesting] ??= failure;
    const ownEntry = data.entryFile === undefined;
    const entry = ownEntry ? undefined : entries.get(keyOf(file, data.nesting, data.name))?.shift();
    const listedName = ownEntry ? undefined : named.get(keyOf(source, data.name));
    // (an entry a helper registers is named by its own file, `write` in the list's wrapper)
    const helped =
      entry === undefined
        ? undefined
        : (named.get(keyOf(entry.file, entry.name)) ?? { issue: entry.issue, kind: "refused" });
    const held = ownEntry
      ? data.nesting === 0 && !passed
        ? whole.get(source)
        : undefined
      : (listedName ?? helped ?? (data.nesting === 0 ? whole.get(source) : undefined));
    const issue = held?.issue;
    const found = entry === undefined ? [] : (met.get(keyOf(file, entry.id)) ?? []);
    const events = entry === undefined ? [] : (checked.get(keyOf(file, entry.id)) ?? []);
    if (entry !== undefined) {
      met.delete(keyOf(file, entry.id));
      checked.delete(keyOf(file, entry.id));
    }
    if (issue === undefined || data.details?.type === "suite") return;
    const key =
      listedName !== undefined
        ? keyOf(source, data.name)
        : entry !== undefined
          ? keyOf(entry.file, entry.name)
          : keyOf(source, "*");
    if (since !== null && !since.has(key)) return;
    reported.add(key);
    const name = ownEntry ? "(the file, outside its tests)" : data.name;
    const at = `${listedName === undefined && entry !== undefined ? entry.file : source} › ${name}`;
    if (options.cases !== null) {
      // (a pass for rows alone, which claims no outcome: its failed assertions and its cases from them)
      const asserted = events.filter((event) => event.kind === "assertion" && event.failed);
      write(
        asserted
          .map((event, index) => failureLines(issue, at, event, index + 1, asserted.length, root))
          .join(""),
      );
      cases.push(...casesOf(issue, at, events));
      return;
    }
    const outcome =
      data.skip !== undefined || data.todo !== undefined
        ? "is skipped"
        : passed
          ? "passes"
          : error?.failureType === "hookFailed"
            ? "fails in a hook"
            : failure.timeout
              ? "fails by a timeout"
              : "fails";
    let lines = `listed #${issue} ${outcome}: ${at}${passed ? "" : `: ${failure.message}`}\n`;
    const [recordFile, recordTest] = JSON.parse(key);
    recorded.push({ issue, file: recordFile, test: recordTest, outcome });
    const failing = !passed && outcome !== "is skipped";
    const wholeFile = listedName === undefined && entry === undefined;
    const line = failing ? failingLine(failure.error, root) : null;
    // (of a whole file, its first failure that is no timeout, else a timeout)
    if (refusals && failing && wholeFile && (wholeFailing.get(source)?.timeout ?? true))
      wholeFailing.set(source, {
        issue,
        kind: held.kind,
        file: recordFile,
        line,
        timeout: failure.timeout,
      });
    if (refusals && entry !== undefined && failing) {
      const own = { issue, file: recordFile, test: recordTest };
      lines +=
        found.length === 0
          ? `listed #${issue} no refusal: ${at}: ${line ?? "(no line under dist/tests/)"}\n`
          : found
              .map(
                ({ stage, what, path, start, end, text, ...place }, index) =>
                  `listed #${issue} refusal ${index + 1}/${found.length} (${stage}): ${at}: ${what} [${stage === "screen" ? `in ${place.in}` : `at ${place.form}; held because ${place.because}`}], ${path} ${start}-${end}: ${text}\n`,
              )
              .join("");
      const row = (refusal, fields) => ({
        ...own,
        refusal,
        of: found.length,
        ...Object.fromEntries(FIELDS.map((field) => [field, fields[field] ?? null])),
      });
      if (found.length === 0) rows.push(row(0, { line }));
      // (a record has `in` at the screen, `form` and `because` past it: `Refusal` in the list's wrapper)
      for (const [index, { what, ...fields }] of found.entries())
        rows.push(row(index + 1, { ...fields, sentence: what }));
    }
    // (a named entry whose test registers without the list's wrapper, so with no record of what it met, met none)
    const metOne = found.length > 0 || (outcome === "fails in a hook" && outside.has(source));
    if (refusals && failing && !wholeFile && held.kind === "refused" && !metOne) {
      lines += unmet({ issue, file: recordFile, test: recordTest, line }, at, failure.timeout);
    }
    if (failing && options.failures) lines += failureLines(issue, at, failure.error, 1, 1, root);
    write(lines);
  };
  on("test:pass", listener(true));
  on("test:fail", listener(false));
  // (the records come before the results they belong to: an entry at its registration, a refusal as it is thrown, a
  // compile as it starts, an assertion as it ends)
  on("test:stdout", (data) => {
    const file = data.entryFile ?? data.file;
    const lines = `${partial.get(file) ?? ""}${data.message ?? ""}`.split("\n");
    partial.set(file, lines.pop());
    for (const line of lines) {
      const [kind] = RECORDS.exec(line) ?? [];
      // (`compile` and `assertion` only under `TEASESCRIPT_LISTED_CASES`, which alone writes them)
      if (
        kind === undefined ||
        (kind !== RECORD_ENTRY && kind !== RECORD_REFUSAL && options.cases === null)
      )
        continue;
      let record;
      try {
        record = JSON.parse(line.slice(kind.length));
      } catch {
        continue;
      }
      // (a test's own output that starts as a record does, not one)
      if (!recordOf(kind, record)) continue;
      if (kind === RECORD_ENTRY) {
        const key = keyOf(file, record.nesting, record.name);
        entries.set(key, [...(entries.get(key) ?? []), record]);
      } else if (kind === RECORD_REFUSAL) {
        metIn.add(sourceOf(file));
        if (record.ids.length === 0) outside.add(sourceOf(file));
        for (const id of record.ids) {
          const key = keyOf(file, id);
          met.set(key, [...(met.get(key) ?? []), record]);
        }
      } else {
        const key = keyOf(file, record.id);
        checked.set(key, [...(checked.get(key) ?? []), { kind: kind.slice(7, -1), ...record }]);
      }
    }
  });
  return (unfinished = 0) => {
    let lines = "";
    for (const [source, { issue, kind, file, line, timeout }] of wholeFailing)
      if (kind === "refused" && !metIn.has(source))
        lines += unmet({ issue, file, test: "*", line }, `${file} › (the whole file)`, timeout);
    if (unrefused.length > 0) {
      lines += `listed check: ${unrefused.length} entries held as refused met no refusal\n`;
      process.exitCode = 1;
    }
    if (timedOut.length > 0)
      lines += `listed check: ${timedOut.length} entries held as refused ended by a timeout before any refusal\n`;
    if (options.record !== null)
      writeFileSync(
        options.record,
        `${JSON.stringify({
          complete: !unattributed && unfinished === 0,
          outcomes: recorded,
          ...(refusals ? { refusals: rows, unrefused, timedOut } : {}),
        })}\n`,
      );
    if (since !== null) {
      lines += `listed since ${options.since}: ${since.size} added or moved\n`;
      for (const [key, issue] of since)
        if (!reported.has(key)) {
          const [file, test] = JSON.parse(key);
          lines += `listed #${issue} not run: ${file} › ${test === "*" ? "(the whole file)" : test}\n`;
        }
    }
    if (options.cases !== null) {
      writeFileSync(options.cases, `${JSON.stringify(cases, null, 1)}\n`);
      // (a case's own `inputs` give its values)
      const globals = [
        ...new Set(
          cases.flatMap((each) => (each.inputs === undefined ? (each.globals ?? []) : [])),
        ),
      ].sort();
      lines += `listed cases: ${cases.length} written to ${options.cases}${globals.length > 0 ? `; host globals declared, whose values a domain file gives: ${globals.join(", ")}` : ""}\n`;
      lines += `listed cases: no outcomes in this run; a run without TEASESCRIPT_LISTED_CASES gives them\n`;
    }
    if (lines !== "") write(lines);
  };
}

/** As a reporter (`--test-reporter`): the lines alone, nothing else of the run. */
export default async function* listedOutcomes(source) {
  const lines = [];
  const listeners = new Map();
  const finish = trackListed((type, listener) => listeners.set(type, listener), {
    write: (line) => lines.push(line),
    refusals: process.env.TEASESCRIPT_LISTED === "refusals",
  });
  for await (const event of source) {
    listeners.get(event.type)?.(event.data);
    yield* lines.splice(0);
  }
  finish();
  yield* lines.splice(0);
}
