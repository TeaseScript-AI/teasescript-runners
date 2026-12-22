import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

import { GAP_MS, headRunsPage, pacedGet } from "./ci-durations.mjs";
import { forgeFromEnvironment, ForgeError, redactingOutput, withoutToken } from "./forge.mjs";

// What failed in a pull request's newest ci.yml run, or a named one, without its whole job logs. The runner's host-mode
// log marks no step (#3645): a failed step's lines are those stamped within its start and stop seconds
// (`GET /actions/jobs/ID`) after the last failed step's "RUN exit status" line, up to its own; a passed step's
// lines of its start second may show at its start.
const RUN = "node tools/issues/ci-failures.mjs";
const LINE_CHARS = 240;
const TEST_LINES = 12;
const JOB_LINES = 80;
const TAIL_LINES = 15;
const USAGE = `usage: ${RUN} '#N'
       ${RUN} --run R

Prints what failed in the newest ci.yml run on pull request #N's head ("#N", quoted, or "N"): first how many requests
it sends, then "#N head SHA, run R: STATUS", with "; no job failed" when none did; or, with --run, in run R, the number
that line and the run's web address give (…/actions/runs/R), such as the run of a head a push has replaced (#7713). For
each failed job, each failed
step as "JOB failed at step "STEP"", and below it the step's failures:
- node:test's spec reporter's "✖ failing tests:" block: each failing test's "test at FILE:L:C", its "✖ NAME" line,
  its message, the lines its diff marks "+" or "-", its first stack line and its "actual:" and "expected:" lines, at
  most ${TEST_LINES} lines a test;
- run-parallel.mjs's "[NAME] FAIL (Ns)", as check:pretest prints it: "check NAME failed:", then that check's failing
  tests as above, or its last ${TAIL_LINES} lines;
- otherwise the step's last ${TAIL_LINES} lines before its exit.
Lines are cut at ${LINE_CHARS} characters, and at most ${JOB_LINES} print for a job, then one line with how many more and
the job's web address, whose log holds the rest; the API serves it at GET .../actions/jobs/JOB_ID/logs.
Reads GET /pulls/N, the head's newest run (GET /actions/runs?head_sha=SHA&workflow_id=ci.yml), or run R (GET
/actions/runs?run_number=R) alone, its jobs (GET
/actions/runs/ID/jobs), and for each failed job its steps (GET /actions/jobs/ID) and log (GET
/actions/jobs/ID/logs), at least ${GAP_MS} ms apart.

Exit status: 0 the report printed; 1 the head has no ci.yml run, or the forge no ci.yml run R; 2 a refused argument or
a failed request.
`;

const PULL = /^#?([1-9]\d{0,8})$/u;
const RUN_NUMBER = /^([1-9]\d{0,8})$/u;
const SHA = /^[0-9a-f]{40}$/u;
// a log line: its time to the second, the fraction, and the text after one space
const STAMPED = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z ?(.*)$/u;
const EXIT = /\[runner\]: RUN exit status [1-9]\d*$/u;
// run-parallel.mjs's line before each step's output, and the summary after the last
const CHECK = /^\[(\S+)\] (PASS|FAIL|ABORTED) \(\d+(?:\.\d+)?s\)$/u;
const CHECKS_RAN = /^ran: /u;
const FAILING_TESTS = /^✖ failing tests:$/u;
const TEST_AT = /^\s*test at \S/u;
// a record's title in that block: a failure, a todo or a skip (node:test's spec reporter's symbols)
const TITLE = /^(\s*)(✖|⚠|﹣) \S/u;
const FRAME = /^\s+at /u;
// the fields node:assert's AssertionError prints after its stack
const FIELD = /^\s+(?:generatedMessage|code|actual|expected|operator|diff): /u;
// node:assert's diff: its header, and the lines it marks as actual or expected
const DIFF = /^\s*\+ actual - expected$/u;
const CHANGED = /^\s*[+-]\s/u;
const ACTUAL_EXPECTED = /^\s+(?:actual|expected): /u;

/** `text` cut to LINE_CHARS characters. */
const cut = (text) => (text.length > LINE_CHARS ? `${text.slice(0, LINE_CHARS - 1)}…` : text);

/** The log's lines as `{ second, text }`, `second` in ms since the epoch; a line without a stamp takes the last one's. */
function logLines(log) {
  let second = NaN;
  return log.split(/\r?\n/u).map((raw) => {
    const line = stripVTControlCharacters(raw);
    const stamped = STAMPED.exec(line);
    if (stamped === null) return { second, text: line };
    second = Date.parse(`${stamped[1]}Z`);
    return { second, text: stamped[2] };
  });
}

/**
 * Each of the failed `steps`' texts, in the job's order: its lines stamped within its start and stop seconds, after the
 * exit line the step before took and after its "⭐ Run Main STEP" line where the log has one (the first step's alone),
 * up to its first exit line.
 */
function stepsTexts(lines, steps) {
  let after = 0;
  return steps.map((step) => {
    const from = Date.parse(step.started);
    const to = Date.parse(step.stopped);
    const window = [];
    for (let index = after; index < lines.length; index++)
      if (lines[index].second >= from && lines[index].second <= to) window.push(index);
    const start = window.findIndex((index) => lines[index].text === `⭐ Run Main ${step.name}`) + 1;
    const exit = window.findIndex((index, at) => at >= start && EXIT.test(lines[index].text));
    if (exit !== -1) after = window[exit] + 1;
    return window
      .slice(start, exit === -1 ? window.length : exit)
      .map((index) => lines[index].text);
  });
}

/** The last TAIL_LINES of `texts` that are not blank, blank ones between them kept. */
function tail(texts) {
  let end = texts.length;
  while (end > 0 && texts[end - 1].trim() === "") end--;
  return texts.slice(Math.max(0, end - TAIL_LINES), end);
}

/**
 * The lines of each failing test of each spec reporter's "✖ failing tests:" block in `texts`: its "test at" line, its
 * "✖" line, its message with the lines its diff marks, its first stack line, and its actual and expected lines; a todo
 * or skip record there is passed over.
 */
function failingTests(texts) {
  const tests = [];
  for (let start = texts.findIndex((text) => FAILING_TESTS.test(text)); start !== -1;) {
    let index = start + 1;
    for (;;) {
      while (index < texts.length && texts[index].trim() === "") index++;
      const at = TEST_AT.test(texts[index] ?? "") ? texts[index++] : undefined;
      const title = TITLE.exec(texts[index] ?? "");
      if (title === null) break;
      const lines = at === undefined ? [] : [at];
      lines.push(texts[index++]);
      const indent = title[1].length;
      const body = [];
      while (
        index < texts.length &&
        texts[index] !== "" &&
        (texts[index].trim() === "" || /^\s*/u.exec(texts[index])[0].length > indent)
      )
        body.push(texts[index++]);
      if (title[2] !== "✖") continue;
      const frame = body.findIndex((text) => FRAME.test(text));
      const field = body.findIndex((text, line) => line > 0 && FIELD.test(text));
      const end = [frame, field, body.length]
        .filter((line) => line !== -1)
        .sort((a, b) => a - b)[0];
      const message = body.slice(0, end).filter((text) => text.trim() !== "");
      const diff = message.findIndex((text) => DIFF.test(text));
      lines.push(
        ...(diff === -1
          ? message
          : [
              ...message.slice(0, diff + 1),
              ...message.slice(diff + 1).filter((text) => CHANGED.test(text)),
            ]),
      );
      if (frame !== -1) lines.push(body[frame]);
      lines.push(...body.slice(end).filter((text) => ACTUAL_EXPECTED.test(text)));
      tests.push(
        lines.length > TEST_LINES
          ? [...lines.slice(0, TEST_LINES), `  … ${lines.length - TEST_LINES} more lines`]
          : lines,
      );
    }
    const next = texts.slice(index).findIndex((text) => FAILING_TESTS.test(text));
    start = next === -1 ? -1 : index + next;
  }
  return tests.flat();
}

/** A step's or a check's failure: its failing tests, or its last lines. */
const failures = (texts) => {
  const tests = failingTests(texts);
  return tests.length > 0 ? tests : tail(texts);
};

/** The lines to print below a failed step whose lines are `texts`. */
function stepReport(texts) {
  const checks = [];
  texts.forEach((text, index) => {
    const check = CHECK.exec(text);
    if (check?.[2] !== "FAIL") return;
    let end = index + 1;
    while (end < texts.length && !CHECK.test(texts[end]) && !CHECKS_RAN.test(texts[end])) end++;
    checks.push([`check ${check[1]} failed:`, ...failures(texts.slice(index + 1, end))]);
  });
  return checks.length > 0 ? checks.flat() : failures(texts);
}

/** Runs the tool; returns its exit status. `now()` and `sleep(ms)` pace the requests. */
export async function run({
  argv,
  env,
  fetch,
  stdout: out,
  stderr: errors,
  now = Date.now,
  sleep = delay,
}) {
  const stdout = redactingOutput(out, env);
  const stderr = redactingOutput(errors, env);
  if (argv.includes("--help")) {
    stdout.write(USAGE);
    return 0;
  }
  const number = argv.length === 1 ? PULL.exec(argv[0])?.[1] : undefined;
  const named =
    argv.length === 2 && argv[0] === "--run" ? RUN_NUMBER.exec(argv[1])?.[1] : undefined;
  if (number === undefined && named === undefined) {
    stderr.write(`give one pull request, "#N", or one run alone, --run R\n${USAGE}`);
    return 2;
  }
  let forge;
  try {
    forge = forgeFromEnvironment(env);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  stdout.write(`requests: ${named === undefined ? 3 : 2}, then 2 for each failed job\n`);
  const get = pacedGet(forge, fetch, now, sleep);
  try {
    let ci;
    let head;
    if (named === undefined) {
      const sha = (await get(`/pulls/${number}`))?.head?.sha;
      if (!SHA.test(sha ?? ""))
        throw new ForgeError(`GET /pulls/${number}: the forge gave no head SHA`);
      head = `#${number} head ${sha.slice(0, 10)}`;
      ci = (await headRunsPage(get, sha, 1)).runs[0];
    } else {
      const runs = (await get(`/actions/runs?run_number=${named}`))?.workflow_runs;
      if (!Array.isArray(runs))
        throw new ForgeError(`GET /actions/runs: the forge did not answer with a list of runs`);
      ci = runs.find((run) => String(run.index_in_repo) === named && run.workflow_id === "ci.yml");
      head =
        ci === undefined ? `run ${named}` : `${ci.prettyref} head ${ci.commit_sha.slice(0, 10)}`;
    }
    if (ci === undefined) {
      stdout.write(`${head}: no ci.yml run\n`);
      return 1;
    }
    const jobs = await get(`/actions/runs/${ci.id}/jobs`);
    if (!Array.isArray(jobs))
      throw new ForgeError(`GET /actions/runs/${ci.id}/jobs: the forge did not answer with a list`);
    const failed = jobs.filter((job) => job.status === "failure");
    stdout.write(
      `${head}, run ${ci.index_in_repo}: ${ci.status}${failed.length === 0 ? "; no job failed" : ""}\n`,
    );
    for (const job of failed) {
      const steps = (await get(`/actions/jobs/${job.id}`))?.steps;
      if (!Array.isArray(steps))
        throw new ForgeError(`GET /actions/jobs/${job.id}: the forge gave no steps`);
      const log = await get(`/actions/jobs/${job.id}/logs`);
      if (log !== null && typeof log !== "string")
        throw new ForgeError(`GET /actions/jobs/${job.id}/logs: the forge gave no text`);
      const lines = logLines(log ?? "");
      // Forgejo's own last step fails with any other; it is shown only when it failed alone
      const stepsFailed = steps.filter((step) => step.status === "failure");
      const own = stepsFailed.filter((step) => step.name !== "Complete job");
      const report = [];
      const shownSteps = own.length > 0 ? own : stepsFailed;
      const texts = stepsTexts(lines, shownSteps);
      shownSteps.forEach((step, index) => {
        report.push(`${job.name} failed at step "${step.name}"`);
        report.push(...stepReport(texts[index]).map((text) => `  ${text}`));
      });
      if (stepsFailed.length === 0)
        report.push(
          `${job.name} failed, no step of it`,
          ...tail(lines.map(({ text }) => text)).map((text) => `  ${text}`),
        );
      // (the token is replaced before a cut, which would leave a part of it that redactingOutput does not find)
      const shown = report.slice(0, JOB_LINES).map((text) => cut(withoutToken(forge, text)));
      if (report.length > JOB_LINES)
        shown.push(`… ${report.length - JOB_LINES} more lines; the whole log: ${job.html_url}`);
      stdout.write(`${shown.join("\n")}\n`);
    }
    return 0;
  } catch (error) {
    stderr.write(`${error instanceof ForgeError ? error.message : error.stack}\n`);
    return 2;
  }
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    fetch: globalThis.fetch,
    stdout: process.stdout,
    stderr: process.stderr,
  });
