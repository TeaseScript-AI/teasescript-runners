import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// Whose turn it is at CI, as the forge's `turn.sh` keeps it (one pull request at a time), for the tools that start a
// check; the wait for a check is `ci-wait.py` beside it. A tool waits for, holds and releases the turn as `turnName`,
// its caller's name with the pull request, so that a caller's waits for two pull requests each keep a place and
// neither takes the other's turn for its own (#7466).

// turn.sh's holder for an unassigned turn.
const NO_HOLDER = "none";

/**
 * No agent waits idle past 55 minutes in one command (owner, 2026-11-22): land-chain and pull-request.mjs's waits
 * share them from the command's start (`commandStart`), so that a loop around them in one command gets no further wait
 * (#6932).
 */
export const BUDGET_MINUTES = 55;
/** The most minutes of them a check is waited for. */
export const CHECK_MINUTES = 30;
/**
 * The minutes kept for the check while a command still waits for its quick checks or the turn: CI's 219 whole runs of
 * 19 to 21 December 2026 took under 23 each, `ci-wait.py`'s reads stop 2 before its bound, and RELEASE_MINUTES come
 * off it; the rest of CHECK_MINUTES goes to those waits (#7677).
 */
export const CHECK_RESERVE = 26;
/** The minutes of them left after a check's wait, to release the turn in: `turn.sh` reads main for up to 30 s. */
const RELEASE_MINUTES = 1;
/** What a tool says when the command it runs in has no minute left for it. */
export const NEW_COMMAND = "run it again in a new command";

/**
 * When the command `pid` runs in started, in ms since the epoch: the start of its session's leader, the shell a harness
 * runs one command in (Claude Code and Codex start each in a session of its own; Claude Code's shell gives each command
 * in it a process group of its own), read from `/proc`; undefined where it cannot be read (no `/proc`, or the leader
 * has ended), for the caller to count from its own start.
 */
export function commandStart(pid = process.pid, read = (path) => readFileSync(path, "utf8")) {
  try {
    // (fields after the command's name, which may hold spaces and parentheses: 3 state, 6 session, 22 starttime)
    const fields = (text) => text.slice(text.lastIndexOf(")") + 2).split(" ");
    const leader = fields(read(`/proc/${pid}/stat`))[3];
    const ticks = Number(fields(read(`/proc/${leader}/stat`))[19]);
    const boot = Number(/^btime (\d+)$/mu.exec(read("/proc/stat"))?.[1]);
    const perSecond = Number(spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout);
    const start = (boot + ticks / perSecond) * 1000;
    return Number.isFinite(start) && perSecond > 0 ? start : undefined;
  } catch {
    return undefined;
  }
}

/** The minutes left of the command's 55 at `now` for a command started at `start` (both in ms). */
export const minutesLeft = (start, now) => BUDGET_MINUTES - (now - start) / 60_000;

/** `ci-wait.py`'s MINUTES, at most `most`, for a command with `left` minutes, its release of the turn included. */
export const waitMinutes = (most, left) => Math.min(most, Math.floor(left - RELEASE_MINUTES));

/**
 * `turn.sh join NAME MINUTES`: keeps NAME's place in the line, or takes one last, while the caller runs its checks
 * before `turn.sh wait NAME`, which takes it over. Returns `{ kept, line }`, `line` turn.sh's or why no place is kept
 * (a NAME that waits in another command; a turn.sh from before #6932, which has no join). Throws when turn.sh cannot
 * run.
 */
export function joinLine(env, name, minutes) {
  const joined = spawnSync(turnScript(env), ["join", name, String(minutes)], {
    encoding: "utf8",
    env,
  });
  if (joined.error !== undefined)
    throw new Error(`${turnScript(env)} join: ${joined.error.message}`);
  if (joined.status === 0) return { kept: true, line: joined.stdout.trim() };
  const why = (joined.stderr || `exit ${joined.status}`).trim();
  return {
    kept: false,
    line: `no place kept before the wait for the turn: ${/^usage:/mu.test(why) ? "this turn.sh has no join" : why}`,
  };
}

/** `turn.sh leave NAME`: drops the place `joinLine` kept, for a caller whose checks failed; best effort. */
export function leaveLine(env, name) {
  spawnSync(turnScript(env), ["leave", name], { encoding: "utf8", env });
}

/** Whether `name` can hold the turn: a name such as O2 or tooling, never the unassigned `none`. */
export const isHolderName = (name) =>
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(name) && name !== NO_HOLDER;

/** The name `by` waits for and holds the turn under for #`number`: its own place in the line (#7466). */
export const turnName = (by, number) => `${by}#${number}`;

/**
 * Whether this command runs under `turn.sh take|wait NAME -- …`, by the push option that gives its command: only there
 * is a turn held as NAME alone its own, and not another command's of the same name (#7466).
 */
export const runsInTurnOf = (env, name) =>
  Array.from({ length: Number(env.GIT_CONFIG_COUNT) || 0 }).some(
    (_, at) =>
      env[`GIT_CONFIG_KEY_${at}`] === "push.pushOption" &&
      env[`GIT_CONFIG_VALUE_${at}`] === `turn=${name}`,
  );

/** The script that keeps whose turn it is at CI: FORGEJO_TURN, by default the temporary Forgejo's `turn.sh`. */
export const turnScript = (env) => env.FORGEJO_TURN || "/opt/apps/forgejo/turn.sh";

/** The forge's wait for a check, `ci-wait.py` beside the turn script; with `--release` it releases through that script. */
export const ciWaitScript = (env) => resolve(dirname(turnScript(env)), "ci-wait.py");

/** Why the check cannot be waited for, or undefined when `ci-wait.py` can run. */
export function ciWaitRefusal(env) {
  try {
    accessSync(ciWaitScript(env), constants.X_OK);
    return undefined;
  } catch (error) {
    return `cannot wait for its check: ${ciWaitScript(env)}: ${error.code ?? error.message}`;
  }
}

/**
 * Runs `ci-wait.py ARGS…`, passing its lines on; resolves `{ status, why }`: its exit status (undefined where it did not
 * run or a signal ended it) and how it ended. An abort of `signal` stops it with SIGTERM.
 */
export function ciWait(env, args, stdout, stderr, signal) {
  return new Promise((settle) => {
    let ended = false;
    const waiting = spawn(ciWaitScript(env), args, { env, stdio: ["ignore", "pipe", "pipe"] });
    const stop = () => waiting.kill("SIGTERM");
    signal?.addEventListener("abort", stop);
    const end = (status, why) => {
      if (ended) return;
      ended = true;
      signal?.removeEventListener("abort", stop);
      settle({ status: status ?? undefined, why });
    };
    waiting.stdout.setEncoding("utf8").on("data", (text) => stdout.write(text));
    waiting.stderr.setEncoding("utf8").on("data", (text) => stderr.write(text));
    waiting.on("error", (error) => end(undefined, `did not run (${error.message})`));
    waiting.on("close", (status, stopped) =>
      end(status, stopped === null ? `exited ${status}` : `stopped by ${stopped}`),
    );
  });
}

/**
 * Releases `name`'s turn after a `ciWait` that ended `{ status, why }`, and returns that status where turn.sh released
 * it: 0 green, 1 red or no run within its bound, 3 still running at its bound. At any other end, or where the turn is
 * still held, it says so and returns 1.
 */
export function releaseAfterCheck(env, name, { status, why }, stderr) {
  let held = `ci-wait.py ${why}`;
  if ([0, 1, 3].includes(status)) {
    // (by its exit status, judged under turn.sh's lock, 3 where the turn was no longer `name`'s: read afterwards, the
    // turn can be `name`'s again, taken by its next command in the line)
    const released = releaseTurn(env, name);
    if (released.status === 0 || released.status === 3) return status;
    const said = (released.stderr || released.error?.message || "").trim();
    held = `ci-wait.py ended (${status}) and turn.sh did not release the turn (${said})`;
  }
  stderr.write(
    `${held}: the turn stays ${name}'s; once the check has ended: ` +
      `${quote(turnScript(env))} release ${quote(name)}\n`,
  );
  return 1;
}

/** `turn.sh release NAME`, which writes only while NAME holds the turn: how it ended; best effort. */
export function releaseTurn(env, name) {
  return spawnSync(turnScript(env), ["release", name], { encoding: "utf8", env });
}

/** The turn's line as `turn.sh` prints it first, and its holder; throws when it cannot be read. */
export function turnOf(env) {
  const script = turnScript(env);
  const shown = spawnSync(script, [], { encoding: "utf8", env });
  const line = shown.stdout?.split("\n")[0] ?? "";
  const holder = /^holder=(\S+) /u.exec(line)?.[1];
  if (shown.status !== 0 || holder === undefined)
    throw new Error(
      `${script}: cannot read the turn: ${(shown.stderr || shown.error?.message || line).trim()}`,
    );
  return { script, line, holder };
}

/** `word` as one shell word. */
export const quote = (word) =>
  /^[\w./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** Who holds the turn now; throws when it cannot be read. */
export const turnHolder = (env) => turnOf(env).holder;

/**
 * Why `by` may not start #`number`'s check now, ending in the line that runs `pull-request.mjs` with `then` (by default
 * `ready`) again, which queues for the turn; undefined while the turn is held as `name`. Throws when the turn cannot be
 * read.
 */
export function turnRefusal(env, number, by, name, then = `ready '#${number}' --by ${by}`) {
  const turn = turnOf(env);
  if (turn.holder === name) return undefined;
  const override = env.FORGEJO_TURN ? `FORGEJO_TURN=${quote(turn.script)} ` : "";
  return (
    `#${number}: ${by} does not hold the CI turn for it (${turn.line}); run this again, which queues for it:\n` +
    `  ${override}node tools/issues/pull-request.mjs ${then}\n`
  );
}
