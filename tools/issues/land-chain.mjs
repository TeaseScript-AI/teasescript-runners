import { spawn, spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { forgeFromEnvironment, forgeRequest, redactingOutput } from "./forge.mjs";
import { installMismatch } from "../pnpm-install.mjs";
import {
  BUDGET_MINUTES,
  CHECK_RESERVE,
  ciWait,
  ciWaitRefusal,
  commandStart,
  joinLine,
  leaveLine,
  minutesLeft,
  waitMinutes,
  NEW_COMMAND,
  turnName,
  turnScript,
} from "./turn.mjs";
import {
  askedPictures,
  CHECK,
  run as integration,
  openPull,
  TOLD,
  tried,
  TWICE,
} from "./integration.mjs";
import { QUICK_MINUTES } from "./landing-steps.mjs";

const POLL_MS = 30_000;
const EXCERPT = 30;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const LANDS = /^integration\/[A-Za-z0-9]+-([1-9]\d*)$/u;
// Set for the land-chain this one runs in a worktree of main: there tools/ must be main's, or main moved meanwhile.
const FROM_MAIN = "LAND_CHAIN_FROM_MAIN";
const USAGE = `usage:
  node tools/issues/land-chain.mjs LIST --by NAME [--ci-minutes M] [--remote R] [--fill-after]

Lands LIST (the list file of tools/issues/integration.mjs, one change or more) unattended, as one background command
in the repository integration.mjs runs in, holding the turn as NAME: whoever lands, a builder under its queue owner
name, a coordinator as O2, O4 or tooling for its own landing. It waits for and holds the turn as NAME#N, N the number
LIST's branch ends in, so that NAME's wait for another pull request keeps a place of its own (#7466):
  0. its first line names the checkout it runs from. The landing runs main's landing tools: where this checkout's
     tools/ differs from main's on the remote (a change of the pull request's included, or a checkout behind main), it
     makes a detached worktree of main's tip in a new folder beside the checkout (.land-chain-XXXXXX), installs it with
     pnpm install --offline (the landing check reads the dependencies), runs that worktree's land-chain with the same
     arguments, which says the rest, and removes the worktree at its end while it is still a detached worktree at that
     path (else it is left, and said). The worktree is locked while the run uses it, so that git worktree remove
     refuses it. It never removes another worktree: each run, whatever its tools/, names the repository's worktrees of
     land-chain runs: a locked one as running, with its process, or as left by a killed run, with the command that
     removes it; one on a branch without a command. It refuses when the remote cannot be fetched, when the
     offline install fails (the worktree is kept, for an install with the network there), when it is not this
     checkout's own land-chain, or when its node_modules is not pnpm's install of its pnpm-lock.yaml (2026-12-05: a
     TypeScript 7 in a landing clone's node_modules failed the key's check with a message that named no install), or
     when ci-wait.py beside turn.sh cannot run (step 4);
  1. integration.mjs assemble LIST --dry-run; then turn.sh join NAME#N (FORGEJO_TURN, default
     /opt/apps/forgejo/turn.sh), which keeps its place in the line, an earlier run's kept place included, 5 minutes
     longer than check LIST may wait; a refusal or a failed item ends here, the turn untouched and the place dropped
     (turn.sh leave), with check's output. check waits for the queue jobs it asks for, naming them: its quick checks',
     and, where the landing changes what a Playroom picture shows and the store has no pictures of it, the pictures'
     (#7503). It waits as long as the command's 55 minutes allow beside the ${CHECK_RESERVE} kept for CI and the turn's release
     (M and one, where that is less) and two for the turn, and at least ${QUICK_MINUTES} (#7677). Where nothing fails but some of
     those jobs have not ended by then, it exits 3 with the place in the line kept: run it again in a new command, which
     takes what has ended, also where main moved meanwhile, as check says. What a lower change of a stack fails alone,
     which does not count, it says on one line, and on another each number that a change and main set the same;
     With --fill-after a landing that moves main's baseline key without a landing replay passes check, only where LIST
     names no "adopt": the last line then names the command that fills main's baseline (sx-fill want);
     With less of the command's 55 minutes left (step 2) than ${QUICK_MINUTES}, those kept for CI
     and a minute for the turn, it exits 3 before them: run it again in a new command;
  2. turn.sh wait NAME#N, which takes the kept place over: first come first, at most the 55 minutes less those kept for
     CI (step 1) and the time since
     the command it runs in started (its session's leader, the shell a harness runs one command in), rounded
     down to whole minutes, so that a command's waits stay within the 55 minutes an agent may wait, a loop around
     land-chain in one command included (#6932); without the turn by then, or with no minute left for it, it exits 3:
     run it again in a new command. Its first line says whom it waits behind. While another command already waits
     as NAME#N
     (turn.sh takes one wait per name), it polls every ${POLL_MS / 1000} s until that wait ends, then queues;
  3. integration.mjs assemble LIST: push the branch, open the pull request (after a red run: take it over); where main
     moved since check, so that what lands has no pictures yet, it asks the queue for them and names the job;
  4. ci-wait.py HEAD M: wait for the pushed head's run to end, at most M minutes (default 30, at most
     ${BUDGET_MINUTES - QUICK_MINUTES - 2}, step 1; fewer where the command has fewer left after the turn's wait and
     assemble, a minute for the turn's release kept back), its last reads included; a job whose runner was lost runs
     again within them, as ci-wait.py says (2026-12-11, #6353: a lost runner failed two landings); a run not ended by
     then goes on, and ci-wait.py HEAD in a new command waits for its end;
     beside it, sx-job wait (SX_JOB) for the pictures' job of step 3, which goes on after a green run for the command's
     minutes less the turn's release; a job not ended by then goes on in the queue, and land-chain exits 3;
  5. on green, integration.mjs land LIST --holder none --by NAME#N, with all its checks and its cleanup; on red,
     release the turn and print the first failed job's error from the run's log; ci-wait.py's exit 5 (cancelled) is red.
After a red run, correct the change, have its new head approved and ordered, and run land-chain again with the same
LIST (its head, approval and order updated): assemble rebuilds the branch under the same pull request, which runs CI
again.
Run it again too when land refuses a head main has moved past: assemble rebuilds it on main's tip.
Once it holds the turn it releases it however it ends: landed, red, refused, timed out, an error, SIGTERM or SIGINT.
A signal stops it at its next step; one during land lets land finish, merge included. It, and land after the merge,
set the turn to none only with turn.sh release NAME#N, which writes only while that holds it, and it only while TURN
shows the line it took. Only a SIGKILL may leave the turn held, or, during the wait, leave turn.sh waiting to take
it; a turn.sh that cannot write leaves it held, and the last line says NOT released. land reads no comment for an
owner's hold: check for one before starting.

The last line says what happened, the landed main whose baseline the cleanup's adoption left incomplete with the
command that adopts it, each item the cleanup left (kept, with why), the queue job of the landing's counters with the
command that waits for it and prints its report, and the turn's line after it. Exit status: 0
landed; 1 red, an error, landed with steps left to do by hand, or the turn NOT released (above); 2 refused;
3 check's jobs, CI or the pictures not done in time, or the turn not taken; 130 SIGINT, 143 SIGTERM, when the signal stopped it.
`;

const OPTIONS = {
  by: { type: "string" },
  "ci-minutes": { type: "string", default: "30" },
  remote: { type: "string", default: "origin" },
  "fill-after": { type: "boolean", default: false },
  help: { type: "boolean", default: false },
};

/** The first failed job of `head`'s run, and the lines of its log up to its first failed step. */
async function firstError(ctx, head) {
  const { forge, fetch } = ctx;
  const { data } = await forgeRequest(forge, fetch, "GET", "/actions/runs?limit=50");
  const run = (data?.workflow_runs ?? [])
    .filter((each) => each.commit_sha === head)
    .sort((a, b) => b.id - a.id)[0];
  if (run === undefined) return `no run of ${head} among the forge's last 50`;
  const jobs = (await forgeRequest(forge, fetch, "GET", `/actions/runs/${run.id}/jobs`)).data;
  const job = (jobs ?? []).find((each) => each.status === "failure");
  if (job === undefined) return `no failed job in run ${run.html_url ?? run.id}`;
  const log = (await forgeRequest(forge, fetch, "GET", `/actions/jobs/${job.id}/logs`)).data;
  const lines = String(log ?? "")
    .split("\n")
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /u, ""));
  // The runner marks a failed step only by this line, as later steps still run (job-log.sh).
  const failed = lines.findIndex((line) => /RUN exit status [1-9]/u.test(line));
  const end = failed === -1 ? lines.length : failed + 1;
  const excerpt = lines.slice(Math.max(0, end - EXCERPT), end).join("\n");
  return `job ${job.name} (${job.html_url ?? job.id}) failed:\n${excerpt}`;
}

/**
 * Waits with `ci-wait.py HEAD MINUTES`, which leaves the turn alone, for `head`'s run to end: success, failure, timeout,
 * stopped (a signal) or error (it said why).
 */
async function waitForCheck(ctx, head, minutes) {
  if (ctx.signal.aborted) return "stopped";
  const { status, why } = await ciWait(
    ctx.env,
    [head, String(minutes)],
    ctx.out,
    ctx.errors,
    ctx.signal,
  );
  if (ctx.signal.aborted) return "stopped";
  const outcome = { 0: "success", 1: "failure", 3: "timeout", 5: "failure" }[status];
  if (outcome === undefined) ctx.errors.write(`ci-wait.py ${why}\n`);
  return outcome ?? "error";
}

/**
 * Waits with `sx-job wait` for the pictures' queue job `job` to end, at most `minutes`; an abort of `signal` ends the
 * wait, not the job. Returns whether it ended: a wait that failed counts as ended, since land reads the job itself.
 */
function waitForPictures(ctx, job, minutes, signal) {
  return new Promise((settle) => {
    let said = "";
    const waiting = spawn(ctx.env.SX_JOB || "sx-job", ["wait", job, "--max", `${minutes}m`], {
      env: ctx.env,
      signal,
      stdio: ["ignore", "pipe", "ignore"],
    });
    waiting.stdout.setEncoding("utf8").on("data", (text) => (said += text));
    waiting.on("error", (error) => {
      if (!signal.aborted) ctx.errors.write(`sx-job wait ${job}: ${error.message}\n`);
      settle(true);
    });
    // (exit 3 can be the job's own: the wait's bound says NOT ENDED)
    waiting.on("close", () => settle(!/NOT ENDED/u.test(said)));
  });
}

/** The turn as `turn.sh` prints it: its line first, then "held N min" and "waiting: A,B" when they apply. */
function turnState(ctx) {
  const shown = spawnSync(ctx.turn, [], { encoding: "utf8", env: ctx.env });
  if (shown.status !== 0)
    throw new Error(`${ctx.turn}: ${(shown.stderr || shown.error?.message || "").trim()}`);
  const [line, ...rest] = shown.stdout.split("\n");
  const waiting = rest.find((each) => each.startsWith("waiting: "));
  return {
    line,
    holder: /^holder=(\S+) /u.exec(line)?.[1],
    held: rest.find((each) => each.startsWith("held ")),
    waiting: waiting === undefined ? [] : waiting.slice("waiting: ".length).split(","),
  };
}

/** The turn's line now, as `turn.sh` prints it first. */
const turnLine = (ctx) => turnState(ctx).line;

/** The first line of the wait: NAME waits, behind whom, or takes a free turn. */
function waitLine(state, name, minutes) {
  const ahead = [];
  if (state.holder !== "none")
    ahead.push(`held by ${state.holder}${state.held ? ` (${state.held})` : ""}`);
  const first = state.waiting.filter((each) => each !== name);
  if (first.length > 0) ahead.push(`waiting first: ${first.join(", ")}`);
  if (state.waiting.includes(name))
    ahead.push(`${name} already waits in another command: it queues once that wait ends`);
  return ahead.length === 0
    ? `${name} takes the CI turn: free, and no one waits`
    : `${name} waits for the CI turn, at most ${minutes} min: ${ahead.join("; ")}`;
}

/**
 * Queues for the turn as NAME within `minutes`, never beside another wait under NAME; returns the line `turn.sh` wrote
 * when it took the turn, or why it did not.
 */
async function takeTurn(ctx, name, minutes) {
  const end = ctx.now() + minutes * 60_000;
  let state = turnState(ctx);
  ctx.last(waitLine(state, name, minutes));
  // (turn.sh refuses a second wait under a name that waits; a refusal the read before it missed is polled as well)
  // The first wait takes all `minutes`; after a poll, the whole minutes left, never past the end (turn.sh takes no
  // fraction).
  for (let duplicate = false, left = minutes; ;) {
    while (duplicate || state.waiting.includes(name)) {
      if (ctx.now() >= end) return { outcome: "no turn" };
      await ctx.sleep(POLL_MS, ctx.signal);
      if (ctx.signal.aborted) return { outcome: "stopped" };
      state = turnState(ctx);
      duplicate = false;
      left = Math.floor((end - ctx.now()) / 60_000);
    }
    if (left < 1) return { outcome: "no turn" };
    const waited = await waitOnce(ctx, name, left, state.line);
    if (!waited.duplicate) return waited.result;
    duplicate = true;
  }
}

/**
 * Runs `turn.sh wait NAME MINUTES`: `{ duplicate: true }` when it refuses NAME as already waiting, else `{ result }`,
 * the line it wrote when it took the turn, or why it did not.
 */
async function waitOnce(ctx, name, minutes, before) {
  const child = spawn(ctx.turn, ["wait", name, String(minutes)], {
    env: ctx.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let printed = "";
  let said = "";
  child.stdout.on("data", (chunk) => {
    printed += chunk;
    ctx.out.write(chunk);
  });
  child.stderr.on("data", (chunk) => {
    said += chunk;
    ctx.errors.write(chunk);
  });
  const stop = () => child.kill("SIGTERM");
  ctx.signal.addEventListener("abort", stop);
  const status = await new Promise((done) => {
    child.on("error", (error) => done(error));
    child.on("close", (code) => done(code));
  });
  ctx.signal.removeEventListener("abort", stop);
  // On exit 3 turn.sh prints the line it found, someone else's.
  const taken = printed.split("\n").find((line) => line.startsWith(`holder=${name} `));
  if (taken !== undefined && (status === 0 || ctx.signal.aborted)) return { result: { taken } };
  if (ctx.signal.aborted) {
    // Cut off between writing the turn and printing it: a new line that names NAME as holder and writer.
    const line = turnLine(ctx);
    return {
      result:
        line !== before && line.startsWith(`holder=${name} `) && line.endsWith(` by=${name}`)
          ? { taken: line }
          : { outcome: "stopped" },
    };
  }
  // (exit 3: its minutes ran out, and turn.sh keeps NAME's place for 15 minutes)
  if (status === 3)
    return {
      result: {
        outcome: "wait ran out",
        keptUntil: new Date(ctx.now() + 15 * 60_000).toISOString().slice(11, 16),
      },
    };
  if (status === 2 && said.includes(`turn.sh: ${name} already waits`)) return { duplicate: true };
  throw new Error(
    `${ctx.turn} wait ${name}: ${status instanceof Error ? status.message : `exit ${status}`}`,
  );
}

/** The turn's line now, or why it cannot be read. */
function turnNow(ctx) {
  try {
    return turnLine(ctx);
  } catch (error) {
    return `unknown: ${error.message}`;
  }
}

/** Releases the turn when a read shows `taken` and NAME still holds it under turn.sh's lock; returns its line after. */
function release(ctx, taken, name) {
  try {
    if (turnLine(ctx) === taken) {
      const freed = spawnSync(ctx.turn, ["release", name], { encoding: "utf8", env: ctx.env });
      // exit 3: another holds it since the read
      if (freed.status !== 0 && freed.status !== 3)
        return `NOT released: ${(freed.stderr || freed.error?.message || `exit ${freed.status}`).trim()}`;
    }
  } catch (error) {
    return `unknown: ${error.message}`;
  }
  return turnNow(ctx);
}

/**
 * Where tools/ stands against main's: `{ root, tip, differs }`, the checkout's folder, main's tip on the remote and
 * whether this checkout's tools/ differs from it; or `{ refused: [status, why] }`: 2 when this script is not the
 * checkout's own, 1 when git cannot fetch or compare (2026-12-04: a branch checkout behind main ran a quick check here
 * that main's landing tools queue, and focused-run refused it).
 */
function toolsAgainstMain(ctx) {
  const git = (...args) => gitIn(ctx, ctx.io.cwd, ...args);
  const root = git("rev-parse", "--show-toplevel");
  const own = gitIn(ctx, ctx.toolsCheckout, "rev-parse", "--show-toplevel");
  if (root.status !== 0 || own.status !== 0)
    return { refused: [1, `cannot find the checkout: ${oneLine(root.stderr || own.stderr)}`] };
  if (root.stdout.trim() !== own.stdout.trim())
    return {
      refused: [
        2,
        `this land-chain is ${own.stdout.trim()}'s, not this checkout's: run node tools/issues/land-chain.mjs here`,
      ],
    };
  if (!ctx.env[FROM_MAIN]) sayLeftovers(ctx, root.stdout.trim());
  const main = `refs/remotes/${ctx.remote}/main`;
  // (another agent's fetch in a shared clone can move the same ref meanwhile, #9680)
  const refspec = `+refs/heads/main:${main}`;
  const fetched = tried(
    () => git("fetch", "-q", "--no-tags", "--no-write-fetch-head", ctx.remote, refspec),
    ctx.io.pause,
  );
  if (fetched.status !== 0)
    return {
      refused: [
        1,
        // (git's lines joined: the refusal is the last line)
        `cannot fetch main from ${ctx.remote}: ${oneLine(fetched.stderr || fetched.error?.message)}: the ` +
          `landing runs main's tools, so run it again once git fetch ${ctx.remote} works`,
      ],
    };
  const tip = git("rev-parse", main).stdout.trim();
  const diff = git("diff", "--quiet", main, "--", ":/tools");
  if (diff.status === 0 || diff.status === 1)
    return { root: root.stdout.trim(), tip, differs: diff.status === 1 };
  return {
    refused: [
      1,
      `cannot compare tools/ with ${ctx.remote}'s main: ${oneLine(diff.stderr || diff.error?.message)}`,
    ],
  };
}

/** Git's records of the worktrees of `root`'s repository: each its `path`, whether `detached`, and its lock's reason. */
function worktreesOf(ctx, root) {
  const listed = gitIn(ctx, root, "worktree", "list", "--porcelain", "-z");
  // (-z: each field NUL-ended, a path as it is; an empty field ends a worktree's record)
  return String(listed.stdout)
    .split("\0\0")
    .map((record) => record.split("\0"))
    .filter(([first]) => first.startsWith("worktree "))
    .map(([first, ...fields]) => ({
      path: first.slice("worktree ".length),
      detached: fields.includes("detached"),
      locked: fields.find((field) => /^locked(?: |$)/u.test(field))?.slice("locked ".length),
    }));
}

/** Git's record of `dir`, at exactly that path, or undefined. */
const recordOf = (ctx, root, dir) => worktreesOf(ctx, root).find(({ path }) => path === dir);

/** Whether `dir` is still this run's: a folder there, not a link, that Git records as a detached worktree. */
const ours = (ctx, root, dir) =>
  lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true &&
  recordOf(ctx, root, dir)?.detached === true;

/** Removes this run's worktree `dir` with Git while it is still this run's; else leaves it, and says so. */
function removeWorktree(ctx, root, dir) {
  if (!ours(ctx, root, dir)) {
    ctx.errors.write(
      `land-chain: ${dir} left as it is: no longer a detached worktree at that path (a branch, a move or a link)\n`,
    );
    return;
  }
  unlock(ctx, root);
  const removed = gitIn(ctx, root, "worktree", "remove", "--force", dir);
  if (removed.status !== 0)
    ctx.errors.write(`land-chain: ${dir} not removed: ${oneLine(removed.stderr)}\n`);
}

/** The lock's reason on the worktree of the run that is process `pid`. */
const lockedBy = (pid) => `land-chain ${pid}`;

/** Takes this run's lock, by its reason, off the worktree that has it, also one moved meanwhile. */
function unlock(ctx, root) {
  for (const { path, locked } of worktreesOf(ctx, root))
    if (locked === lockedBy(ctx.pid)) gitIn(ctx, root, "worktree", "unlock", path);
}

/**
 * The process that still uses the worktree `dir` of the run that was process `run`, or undefined: that run, or, where
 * it was killed, one that works in the folder, as the land-chain it started there does. Read from Linux's `/proc`.
 */
function userOf(dir, run) {
  const read = (get) => {
    try {
      return get();
    } catch {
      return undefined; // (a process that ended, or another user's)
    }
  };
  // (a number can be another process's by now: the run's command line names land-chain)
  if (read(() => readFileSync(`/proc/${run}/cmdline`, "utf8"))?.includes("land-chain")) return run;
  return readdirSync("/proc")
    .filter((entry) => /^\d+$/u.test(entry))
    .find((pid) => `${read(() => readlinkSync(`/proc/${pid}/cwd`)) ?? ""}/`.startsWith(`${dir}/`));
}

/**
 * Names the repository's worktrees of land-chain runs (.land-chain-*): the detached ones, a locked one as running or as
 * left by a killed run, with the command that removes it, and those on a branch, someone's work, without one.
 */
function sayLeftovers(ctx, root) {
  for (const { path, detached, locked } of worktreesOf(ctx, root)) {
    if (!basename(path).startsWith(".land-chain-")) continue;
    const [, run] = /^land-chain ([1-9]\d*)$/u.exec(locked ?? "") ?? [];
    const user = run === undefined ? undefined : userOf(path, run);
    // (no -f -f, which would delete someone's changes there too)
    let state = `left by a killed run: git worktree unlock ${quoted(path)} && git worktree remove ${quoted(path)}`;
    if (!detached) state = "switched to a branch, someone's work, left to them";
    else if (user !== undefined) state = `running (process ${user})`;
    else if (locked === undefined)
      state = `not locked, so kept by a failed install or an older land-chain's: once no run uses it, git worktree remove ${quoted(path)}`;
    else if (run === undefined) state = "locked by someone, left to them";
    ctx.errors.write(`land-chain: worktree of a land-chain run ${path}: ${state}\n`);
  }
}

/** `word` as one shell word: as it is where it needs no quoting, else in single quotes. */
const quoted = (word) =>
  /^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** `pnpm install --offline --frozen-lockfile` in `dir`, ended by `signal`: its status, and what it said. */
function installOffline(dir, env, signal) {
  return new Promise((done) => {
    let said = "";
    const ran = spawn("pnpm", ["install", "--offline", "--frozen-lockfile"], {
      cwd: dir,
      env,
      signal,
      stdio: ["ignore", "pipe", "pipe"],
    });
    ran.stdout.on("data", (chunk) => (said += chunk));
    ran.stderr.on("data", (chunk) => (said += chunk));
    // (an error once pnpm started, its stop included, is followed by its exit: the result waits for it)
    ran.on("error", (error) => {
      said += error.message;
      if (ran.pid === undefined) done({ status: 1, said });
    });
    ran.on("close", (code) => done({ status: code ?? 1, said }));
  });
}

/**
 * Lands LIST from a fresh worktree of main's tip in a new folder beside the checkout, as USAGE step 0 says: runs that
 * worktree's land-chain with its output passed on and SIGTERM and SIGINT handed to it, removes the worktree while it
 * is still this run's, and returns the exit status; a signal before that land-chain starts ends the run there.
 */
async function fromMain(ctx, where, listPath, name, minutes, fill, signals, install) {
  if (ctx.env[FROM_MAIN])
    return [2, `${ctx.remote}'s main moved while land-chain started from it: run land-chain again`];
  const parent = dirname(realpathSync(where.root));
  const stopper = new AbortController();
  let child;
  const handlers = ["SIGTERM", "SIGINT"].map((signal) => [
    signal,
    () => {
      if (!stopper.signal.aborted) stopper.abort(signal);
      child?.kill(signal);
    },
  ]);
  for (const [signal, handler] of handlers) signals.on(signal, handler);
  try {
    const dir = mkdtempSync(join(parent, ".land-chain-"));
    ctx.last(
      `runs from ${where.root}, whose tools/ differs from ${ctx.remote}'s main: lands from a worktree of main ` +
        `${where.tip.slice(0, 10)} in ${dir}`,
    );
    const lock = ["--lock", "--reason", lockedBy(ctx.pid)];
    const made = gitIn(
      ctx,
      where.root,
      "worktree",
      "add",
      "-q",
      ...lock,
      "--detach",
      dir,
      where.tip,
    );
    if (made.status !== 0) {
      const why = `git worktree add ${dir}: ${oneLine(made.stderr || made.error?.message)}`;
      if (recordOf(ctx, where.root, dir) !== undefined)
        return [1, `${why}; Git records it, so it is left as it is`];
      try {
        rmdirSync(dir);
      } catch (error) {
        return [1, `${why}; ${dir} is left as it is (${error.code})`];
      }
      return [1, why];
    }
    const installed = await install(dir, ctx.env, stopper.signal);
    // (a signal during the steps that block is handled here)
    await delay(0);
    if (stopper.signal.aborted) {
      removeWorktree(ctx, where.root, dir);
      const signal = stopper.signal.reason;
      ctx.last(`stopped by ${signal} before main's land-chain started; turn: ${turnNow(ctx)}`);
      return 128 + constants.signals[signal];
    }
    if (installed.status !== 0)
      return [
        2,
        `pnpm install --offline in ${dir} failed: ${oneLine(installed.said.trim().split("\n").slice(-3).join("\n"))}; ` +
          "where it names a package pnpm's store lacks, run pnpm install --frozen-lockfile there with the network, " +
          `which fills the store, then land-chain again; ${dir} is kept: remove it then with git worktree remove ` +
          quoted(dir),
      ];
    if (!ours(ctx, where.root, dir))
      return [1, `${dir} is no longer a detached worktree at that path: left as it is`];
    child = spawn(
      process.execPath,
      [
        join(dir, "tools/issues/land-chain.mjs"),
        resolve(ctx.io.cwd, listPath),
        "--by",
        name,
        ...fill,
        "--ci-minutes",
        String(minutes),
        "--remote",
        ctx.remote,
      ],
      { cwd: dir, env: { ...ctx.env, [FROM_MAIN]: "1" }, stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk) => ctx.out.write(chunk));
    child.stderr.on("data", (chunk) => ctx.errors.write(chunk));
    const status = await new Promise((done) => {
      child.on("error", (error) => {
        ctx.errors.write(`land-chain: ${error.message}\n`);
        done(1);
      });
      child.on("close", (code, signal) => done(code ?? 128 + (constants.signals[signal] ?? 0)));
    });
    removeWorktree(ctx, where.root, dir);
    return status;
  } catch (error) {
    return [1, error.message];
  } finally {
    unlock(ctx, where.root);
    for (const [signal, handler] of handlers) signals.off(signal, handler);
  }
}

const gitIn = (ctx, cwd, ...args) =>
  spawnSync("git", args, { cwd, env: ctx.env, encoding: "utf8" });

/** `text`'s lines as one. */
const oneLine = (text) =>
  String(text ?? "")
    .trim()
    .replace(/\s*\n\s*/gu, " ");

/**
 * From the turn, held as `place`, to the end: assemble, wait for the check within CI's `minutes` and what is left of the
 * command's at `started`, land. Returns the outcome and what it names.
 */
async function chain(ctx, listPath, place, minutes, started) {
  const step = (argv, stdout = ctx.io.stdout) =>
    integration({ ...ctx.io, stdout, argv: [...argv, "--remote", ctx.remote] });
  let built = "";
  const assembled = await step(["assemble", listPath], {
    write: (chunk) => {
      built += chunk;
      return ctx.io.stdout.write(chunk);
    },
  });
  if (assembled !== 0) return { outcome: assembled === 2 ? "refused" : "error" };
  const { branch } = JSON.parse(ctx.io.readFile(listPath));
  const remote = spawnSync(
    "git",
    ["ls-remote", "--exit-code", ctx.remote, `refs/heads/${branch}`],
    { cwd: ctx.io.cwd, env: ctx.env, encoding: "utf8" },
  );
  if (remote.status !== 0) throw new Error(`git ls-remote ${branch}: ${remote.stderr.trim()}`);
  const head = remote.stdout.split("\t")[0];
  const number = (await openPull(ctx, branch))?.number;
  const at = `#${number} at ${head}`;
  const waited = waitMinutes(minutes, minutesLeft(started, ctx.now()));
  if (waited < 1) return { outcome: "timeout", at, head, waited: 0 };
  const job = askedPictures(built);
  const red = new AbortController();
  const free = waitMinutes(BUDGET_MINUTES, minutesLeft(started, ctx.now()));
  const pictures =
    job === undefined || waitForPictures(ctx, job, free, AbortSignal.any([red.signal, ctx.signal]));
  const check = await waitForCheck(ctx, head, waited);
  if (check !== "success") {
    red.abort();
    return { outcome: check, at, head, waited };
  }
  const pictured = await pictures;
  if (ctx.signal.aborted) return { outcome: "stopped", at };
  if (!pictured) return { outcome: "no pictures", at, job };
  let said = "";
  const landed = await step(["land", listPath, "--holder", "none", "--by", place], {
    write: (chunk) => {
      said += chunk;
      return ctx.io.stdout.write(chunk);
    },
  });
  const left = [...said.matchAll(/^left: (.+)$/gmu)].map((match) => match[1]);
  const counters = said.match(/^(?:done|already): (the landing's counters are .+)$/mu)?.[1];
  // (the cleanup's last line, as integration.mjs cleanup ends it)
  const absent = said.match(/^cleanup of #\d+: [^;\n]*(; no complete baseline .+)$/mu)?.[1] ?? "";
  let result;
  try {
    const pull = (await forgeRequest(ctx.forge, ctx.fetch, "GET", `/pulls/${number}`)).data;
    result = pull?.merged
      ? {
          outcome: landed === 0 ? "landed" : "landed, not done",
          at,
          merge: pull.merge_commit_sha,
          left,
          counters,
        }
      : { outcome: landed === 2 ? "refused" : "error", at };
  } catch (error) {
    ctx.errors.write(`${error.message}\n`);
    result = { outcome: "error", at };
  }
  return { ...result, absent };
}

const leftOf = (r) =>
  (r.left.length === 0 ? "" : `; ${r.left.length} left: ${r.left.join("; ")}`) +
  (r.counters === undefined ? "" : `; ${r.counters}`);
const SUMMARY = {
  landed: [0, (r) => `landed ${r.at} as ${r.merge}${leftOf(r)}`],
  "landed, not done": [
    1,
    (r) => `landed ${r.at} as ${r.merge}${leftOf(r)}; land left steps to do by hand (above)`,
  ],
  failure: [1, (r) => `${CHECK} failed on ${r.at}`],
  refused: [2, (r) => `refused (above)${r.at ? ` at ${r.at}` : ""}`],
  timeout: [
    3,
    (r) =>
      `${CHECK} did not end on ${r.at} in ${r.waited} min; its run goes on: wait for its end in a new command ` +
      `with ci-wait.py ${r.head} (beside turn.sh)`,
  ],
  "no pictures": [
    3,
    (r) =>
      `${CHECK} passed on ${r.at}, but the pictures of what lands did not end in the command's minutes; queue job ` +
      `${r.job} goes on: sx-job wait ${r.job} in a new command, then land-chain again with the same LIST`,
  ],
  "no turn": [3, () => `the turn was not taken (above): ${NEW_COMMAND}, with the same LIST`],
  "wait ran out": [
    3,
    (r) =>
      `the wait for the turn ran out (above): ${NEW_COMMAND}, with the same LIST; turn.sh keeps its place in the ` +
      `queue if the new run starts within 15 minutes, by ${r.keptUntil}Z`,
  ],
  error: [1, (r) => `failed (above)${r.at ? ` at ${r.at}` : ""}`],
};

/** The minutes of the command's kept for CI, given at most `minutes`, and its turn's release while it still waits. */
const keptForCi = (minutes) => Math.min(minutes + 1, CHECK_RESERVE);

/**
 * Takes the turn as `place` within what is left of the command's minutes at `started`, runs the chain, releases the
 * turn it took and says what happened; returns the exit status.
 */
async function landHolding(ctx, listPath, place, minutes, started) {
  let result;
  let taken;
  let keptUntil;
  try {
    // (the command's minutes so far, check's wait for its quick checks' queue jobs mostly, come off the turn's: USAGE,
    // step 2)
    const free = minutesLeft(started, ctx.now());
    const left = Math.floor(free - keptForCi(minutes));
    if (left < 1) {
      ctx.last(
        `no minute left for the turn after the command's ${Math.ceil(BUDGET_MINUTES - free)} ` +
          `and CI's ${keptForCi(minutes)} of ${BUDGET_MINUTES}`,
      );
      result = "no turn";
    } else ({ taken, outcome: result, keptUntil } = await takeTurn(ctx, place, left));
    if (ctx.signal.aborted) result = "stopped";
    result =
      result === undefined
        ? await chain(ctx, listPath, place, minutes, started)
        : { outcome: result, keptUntil };
  } catch (error) {
    ctx.errors.write(`${error.message}\n`);
    result = { outcome: "error" };
  }
  const state = taken === undefined ? turnNow(ctx) : release(ctx, taken, place);
  if (result.outcome === "failure")
    try {
      ctx.out.write(`${await firstError(ctx, result.head)}\n`);
    } catch (error) {
      ctx.out.write(`the run's log could not be read: ${error.message}\n`);
    }
  if (result.outcome === "stopped") {
    const signal = ctx.signal.reason;
    ctx.last(`stopped by ${signal}${result.at ? `; ${result.at} stays open` : ""}; turn: ${state}`);
    return signal === "SIGINT" ? 130 : 143;
  }
  const [status, describe] = SUMMARY[result.outcome];
  ctx.last(`${describe({ ...result, minutes })}${result.absent ?? ""}; turn: ${state}`);
  return status === 0 && state.startsWith("NOT released") ? 1 : status;
}

/** LIST as it reads; undefined where it cannot be read, which is integration.mjs's to refuse, in its words. */
function listOf(readFile, listPath) {
  try {
    return JSON.parse(readFile(listPath));
  } catch {
    return undefined;
  }
}

/** The name this landing holds the turn under: `name`'s for the pull request LIST's branch names, else `name` alone. */
function placeOf(readFile, listPath, name) {
  const number = LANDS.exec(listOf(readFile, listPath)?.branch)?.[1];
  return number === undefined ? name : turnName(name, number);
}

/**
 * Runs the chain; returns its exit status. `signals` delivers SIGTERM and SIGINT; `toolsCheckout` is a folder of the
 * checkout whose tools/ runs: this script's. `install(dir, env)` installs main's worktree offline: `{ status, said }`.
 * `started()` gives the command's start on `now`'s clock, else this run's. The worktree's lock names `pid`. `pause` is
 * `integration.mjs`'s.
 */
export async function run({
  argv,
  env,
  fetch,
  stdout,
  stderr,
  cwd,
  readFile,
  writeFile,
  signals,
  toolsCheckout = fileURLToPath(new URL(".", import.meta.url)),
  installCheck = installMismatch,
  install = installOffline,
  sleep = (ms, signal) => delay(ms, undefined, { signal }).catch(() => {}),
  now = Date.now,
  started = commandStart,
  pid = process.pid,
  pause,
}) {
  const out = redactingOutput(stdout, env);
  const errors = redactingOutput(stderr, env);
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }));
  } catch (error) {
    errors.write(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    out.write(USAGE);
    return 0;
  }
  const minutes = Number(values["ci-minutes"]);
  // (step 1: check's wait, a minute for the turn and one for the steps between come off the 55 beside CI's)
  const most = BUDGET_MINUTES - QUICK_MINUTES - 2;
  if (
    positionals.length !== 1 ||
    !NAME.test(values.by ?? "") ||
    !(Number.isInteger(minutes) && minutes > 0 && minutes <= most)
  ) {
    errors.write(
      `one LIST, --by a name of letters, digits, ".", "_" or "-", --ci-minutes a whole number up to ${most}\n${USAGE}`,
    );
    return 2;
  }
  const [listPath] = positionals;
  const name = values.by;
  if (values["fill-after"] && listOf(readFile, listPath)?.adopt !== undefined) {
    errors.write(
      '--fill-after is for a landing without a landing replay, and LIST names an "adopt" campaign: leave out one\n',
    );
    return 2;
  }
  const fill = values["fill-after"] ? ["--fill-after"] : [];
  let forge;
  try {
    forge = forgeFromEnvironment(env);
  } catch (error) {
    errors.write(`${error.message}\n`);
    return 2;
  }
  const io = { env, fetch, stdout, stderr, cwd, readFile, writeFile, pause };
  const turn = turnScript(env);
  const ctx = {
    io,
    env,
    fetch,
    forge,
    out,
    errors,
    turn,
    remote: values.remote,
    sleep,
    now,
    toolsCheckout,
    pid,
  };
  ctx.last = (line) => out.write(`land-chain: ${line}\n`);

  const since = started() ?? now();
  const mismatch = () => {
    const why = installCheck(cwd);
    return why === null ? null : [2, why];
  };
  const noWait = () => {
    const why = ciWaitRefusal(env);
    return why === undefined ? null : [2, why];
  };
  const where = toolsAgainstMain(ctx);
  if (where.differs) {
    const ended = await fromMain(ctx, where, listPath, name, minutes, fill, signals, install);
    if (typeof ended === "number") return ended;
    where.refused = ended;
  } else if (!where.refused)
    ctx.last(
      `runs from ${where.root}: its tools/ are ${ctx.remote}'s main's (${where.tip.slice(0, 10)})`,
    );
  const notMain = where.refused ?? mismatch() ?? noWait();
  if (notMain !== null) {
    const [status, why] = notMain;
    ctx.last(
      `${status === 2 ? "refused" : "failed"} before taking the turn: ${why}; turn: ${turnNow(ctx)}`,
    );
    return status;
  }
  // (the checks' wait, what is kept for CI and a minute for the turn must fit in what the command has left)
  const kept = keptForCi(minutes);
  const free = minutesLeft(since, now());
  if (free < QUICK_MINUTES + kept + 1) {
    ctx.last(
      `too few of the command's ${BUDGET_MINUTES} minutes left for check's ${QUICK_MINUTES}, CI's ${kept} and ` +
        `a minute for the turn: ${NEW_COMMAND}; turn: ${turnNow(ctx)}`,
    );
    return 3;
  }
  const place = placeOf(readFile, listPath, name);
  let joined = { kept: false };
  for (const step of [
    ["assemble", listPath, "--dry-run"],
    ["check", listPath, ...fill],
  ]) {
    if (step[0] === "check") {
      // (a minute each for the turn and the steps between)
      const left = Math.floor(minutesLeft(since, now()) - kept - 2);
      const checkMinutes = Math.max(QUICK_MINUTES, left);
      step.push("--wait", String(checkMinutes));
      try {
        joined = joinLine(env, place, checkMinutes + 5);
      } catch (error) {
        joined = { kept: false, line: error.message };
      }
      if (joined.kept) out.write(`${joined.line}\n`);
      else ctx.last(joined.line);
    }
    let said = "";
    const checked = await integration({
      ...io,
      stdout: { write: (chunk) => ((said += chunk), true) },
      argv: [...step, "--remote", ctx.remote],
    });
    if (checked !== 0) {
      const waits = step[0] === "check" && checked === 3;
      if (joined.kept && !waits) leaveLine(env, place);
      out.write(said);
      ctx.last(
        waits
          ? `check's queue jobs have not all ended (above), and nothing else fails: ${NEW_COMMAND}, with the same ` +
              `LIST, which goes on from what has ended; turn: ${turnNow(ctx)}`
          : `${checked === 2 ? "refused" : "failed"} (above) before taking the turn; turn: ${turnNow(ctx)}`,
      );
      return checked;
    }
    for (const line of said.split("\n"))
      if (line.startsWith(TOLD) || line.startsWith(TWICE)) out.write(`${line}\n`);
  }

  // Held until the end, so that a signal while the turn is released or the log read cannot end the process.
  const controller = new AbortController();
  ctx.signal = controller.signal;
  const handlers = ["SIGTERM", "SIGINT"].map((signal) => [signal, () => controller.abort(signal)]);
  for (const [signal, handler] of handlers) signals.on(signal, handler);
  try {
    return await landHolding(ctx, listPath, place, minutes, since);
  } finally {
    for (const [signal, handler] of handlers) signals.off(signal, handler);
  }
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    fetch: globalThis.fetch,
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
    readFile: (path) => readFileSync(path, "utf8"),
    writeFile: (path, text) => writeFileSync(path, text),
    signals: process,
  });
