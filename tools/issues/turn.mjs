import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// Whose turn it is at CI, as the temporary Forgejo's `turn.sh` keeps it (one pull request in CI at a time), for the
// issue tools that start a check: the line that queues for the turn is printed to run as it stands, and the wait for
// the check started, `ci-wait.py` beside `turn.sh`, ends in the turn's release where it is given `--release`.

// turn.sh's holder for an unassigned turn.
const NO_HOLDER = "none";

/**
 * No agent waits idle past 55 minutes in one command (owner, 2026-11-22): land-chain and pull-request.mjs's waits
 * share them from the command's start (`commandStart`), so that a loop around them in one command gets no further wait
 * (#6932).
 */
export const BUDGET_MINUTES = 55;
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
 * Waits with `ci-wait.py SHA MINUTES --release BY` for `sha`'s check to end and returns its exit status where the turn
 * is read afterwards as no longer `by`'s: 0 green, 1 red or no run within its bound, 3 still running at its bound; at
 * that 1 it calls `onRed()` first. Otherwise it says the turn is still held and returns 1.
 */
export async function waitForCheck(env, sha, minutes, by, stdout, stderr, onRed = () => {}) {
  const { status, why } = await ciWait(
    env,
    [sha, String(minutes), "--release", by],
    stdout,
    stderr,
  );
  let held = `ci-wait.py ${why}`;
  if ([0, 1, 3].includes(status))
    try {
      if (turnOf(env).holder !== by) {
        if (status === 1) onRed();
        return status;
      }
      held = `ci-wait.py ended (${status}) without releasing the turn`;
    } catch (error) {
      held = `ci-wait.py ended (${status}); ${error.message}`;
    }
  stderr.write(
    `${held}: the turn stays ${by}'s; once the check has ended: ` +
      `${quote(turnScript(env))} release ${by}\n`,
  );
  return 1;
}

/** The turn's line as `turn.sh` prints it first, and its holder; throws when it cannot be read. */
function turnOf(env) {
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

/**
 * Why `by` may not start #`number`'s check now, ending in the line that runs `pull-request.mjs` with `then` (by default
 * `ready`) again, which queues for the turn; undefined while `by` holds the turn. Throws when the turn cannot be read.
 */
export function turnRefusal(env, number, by, then = `ready '#${number}' --by ${by}`) {
  const turn = turnOf(env);
  if (turn.holder === by) return undefined;
  const override = env.FORGEJO_TURN ? `FORGEJO_TURN=${quote(turn.script)} ` : "";
  return (
    `#${number}: ${by} does not hold the CI turn (${turn.line}); run this again, which queues for it:\n` +
    `  ${override}node tools/issues/pull-request.mjs ${then}\n`
  );
}
