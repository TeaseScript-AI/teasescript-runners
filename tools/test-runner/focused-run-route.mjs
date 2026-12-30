import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { constants } from "node:os";
import { resolve } from "node:path";

// Which runs go through the agent environment's `focused-run`, which chooses between its queue and a lane of the LXC
// (/opt/teasescript-agents/teasescript-main/MAINTAINER.md, "focused-run"), or its queue alone, and their environment.
// Accepted residual (#4787): pnpm's exact hook at the end of NODE_OPTIONS goes, whoever put it there.

/** focused-run on the LXC; for the test filter, check-changed and version.mjs's `write`, FOCUSED_RUN_COMMAND replaces it. */
const FOCUSED_RUN = "/opt/teasescript-agents/teasescript-main/focused-run";
/** focused-run's FAST_FILES, over which named test files make its heavy lane; here it bounds the paths a run resolves to. */
const FAST_FILES = 5;

/** Whether `value` asks for something, as focused-run reads FOCUSED_RUN_LOCAL: set, and neither empty nor "0". */
export const asks = (value) => value !== undefined && value !== "" && value !== "0";

/**
 * The focused-run a run of the suite (`whole`) or of test `paths` goes through, or undefined to stay here: at most
 * FAST_FILES files and no folder, in a queue job (SX_JOB), CI, inside focused-run (FOCUSED_RUN_INSIDE), or off the LXC.
 * Nothing a caller asks keeps a larger run here (owner, 2026-12-02: no heavy test runs plainly on the LXC).
 */
export function focusedRunFor(env, { whole, paths }) {
  const folder = () =>
    paths.some((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory());
  if (!whole && paths.length <= FAST_FILES && !folder()) return undefined;
  if (asks(env.SX_JOB) || asks(env.FOCUSED_RUN_INSIDE)) return undefined;
  if (asks(env.CI) && env.CI !== "false") return undefined;
  const command = resolve(env.FOCUSED_RUN_COMMAND || FOCUSED_RUN);
  return existsSync(command) ? command : undefined;
}

/** Whether `cgroup` (`/proc/self/cgroup`'s text) lies under a unit `unit` (a pattern) names. */
const under = (cgroup, unit) => new RegExp(`^0::/(?:[^/\\n]+/)*${unit}(?:/|$)`, "mu").test(cgroup);

/** This process's `/proc/self/cgroup`, empty where it cannot be read. */
function ownCgroup() {
  try {
    return readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return "";
  }
}

/**
 * Where a check-changed run of `argv` runs: `{ usage }` here where any argument is `--help` or `-h`; `{ handOff }`
 * through `command` (focused-run), `--quick` too; `{}` here without `command`, for a lone `--print-base`, or on the
 * LXC in focused-run's or CI's run, by its `cgroup`; `{ refusal }` for FOCUSED_RUN_INSIDE outside `focused.slice`,
 * where a hand-off could wait on its caller's own lane.
 */
export function checkChangedRoute(env, argv, command = FOCUSED_RUN, cgroup = ownCgroup()) {
  if (argv.some((argument) => argument === "--help" || argument === "-h")) return { usage: true };
  if ((argv.length === 1 && argv[0] === "--print-base") || !existsSync(command)) return {};
  if (asks(env.FOCUSED_RUN_INSIDE)) {
    if (under(cgroup, "focused\\.slice")) return {};
    const own = /^0::(.*)$/mu.exec(cgroup)?.[1] ?? "unreadable";
    return {
      refusal:
        `check-changed: FOCUSED_RUN_INSIDE is set, but this process's cgroup (${own}) is not under focused-run's ` +
        "focused.slice; not run, nor handed to focused-run again, whose lane its caller may hold",
    };
  }
  const ci = asks(env.CI) && env.CI !== "false";
  return ci && under(cgroup, "forgejo-runner-[^/\\n]+\\.service") ? {} : { handOff: command };
}

/**
 * focused-run, for a tool too heavy for the LXC that an agent started there directly; undefined where it runs here: in
 * focused-run's run, a queue job or CI's, by its `cgroup`, and off the LXC.
 */
export function heavyToolRoute(env, command = FOCUSED_RUN, cgroup = ownCgroup()) {
  if (!existsSync(command) || asks(env.FOCUSED_RUN_INSIDE) || asks(env.SX_JOB)) return undefined;
  const ci = asks(env.CI) && env.CI !== "false";
  return ci && under(cgroup, "forgejo-runner-[^/\\n]+\\.service") ? undefined : command;
}

/** Hands this process's run of `script` over where `heavyToolRoute` says so, and sets its exit status; else false. */
export async function throughFocusedRun(script) {
  const command = heavyToolRoute(process.env);
  if (command === undefined) return false;
  const argv = process.argv.slice(2);
  process.exitCode = await handOff(command, script, argv, process.env, process.cwd());
  return true;
}

/**
 * Why the browser smoke does not start on this host (where `command`, its focused-run, exists, and no queue job runs):
 * the commands that queue it; undefined elsewhere.
 */
export function smokeRefusal(command = FOCUSED_RUN) {
  if (!existsSync(command)) return undefined;
  return (
    "player-browser-smoke: on this host it runs only as a queue job: sx-job submit --name player-smoke " +
    '--worktree-onto <a pushed commit HEAD descends from> -- bash -c \'cd "$SX_CHECKOUT" && node ' +
    "tools/player-browser-smoke.mjs', any PLAYER_SMOKE_* set inside the quotes (central-queue/README.md); the whole " +
    "smoke of a pushed commit in parts: node tools/player-smoke/queue-smoke.mjs --owner O --campaign C COMMIT"
  );
}

/**
 * `line`, a check that focused-run neither runs on the LXC nor queues itself, as an agent there runs it: a queue job
 * over the worktree on the pushed commit `onto`, in `parts` jobs of the campaign `name` where there are more, whose line
 * holds {i1} and {n}; elsewhere `line` alone. A queue job's output (SX_JOB) is read there. `as` gives the options that
 * say whose job it is, for a caller that waits itself.
 */
export const queuedLine = (
  line,
  onto,
  env = process.env,
  command = FOCUSED_RUN,
  { name, parts = 1, mergedWith, as } = {},
) => {
  if (!asks(env.SX_JOB) && !existsSync(command)) return line;
  // (on the merge with the base branch `mergedWith`, as CI and a READY's tests run, the change starts at the merged base:
  // from `onto` a tool would count what the branch gained since as changed, #8720)
  const run =
    mergedWith === undefined ? line : line.replace(`--base ${onto}`, '--base "$SX_MERGED_BASE"');
  return [
    `sx-job submit ${as ?? `--owner <you>${parts > 1 ? ` --campaign ${name}` : ""}`}`,
    ...(parts > 1 ? [`--shards ${parts}`] : []),
    ...(as === undefined ? ["--wait"] : []),
    `--worktree-onto ${onto}`,
    ...(mergedWith === undefined ? [] : [`--merged-with ${mergedWith}`]),
    `-- bash -c 'cd "$SX_CHECKOUT" && ${run.replaceAll("'", "'\\''")}'`,
  ].join(" ");
};

/**
 * How long focused-run may wait for a run handed to it, as its options: the time a `timeout` around this process leaves
 * (`left`, in seconds, null without one), or however long (`--wait`); none where the caller gives FOCUSED_RUN_WITHIN. A
 * job not ended by then stays queued, and focused-run's last line names it, once the queue has given it an id; without
 * the bound the `timeout` would end focused-run, which then stops its job (#8111).
 */
export function waitOptions(env, left = timeoutLeft()) {
  if (env.FOCUSED_RUN_WITHIN) return [];
  return left === null ? ["--wait"] : ["--within", String(left)];
}

/**
 * A GNU `timeout` command line, its options passed over (`-k` and `-s` alone or last in a cluster, and their long forms
 * without `=`, take the next word): the amount and the unit of its DURATION.
 */
const TIMEOUT =
  /^(?:\S*\/)?timeout(?: (?:-[fpv]*[ks]|--[ks][a-z-]*) \S+| -\S+)* ([\d.]+(?:e[+-]?\d+)?)([smhd]?) /iu;

/**
 * The whole seconds, at least 1, until the first `timeout DURATION COMMAND` above process `pid` ends, by `ps`; null
 * without one or where `ps` cannot say. One whose signal does not reach `pid`, in a session of its own, counts too:
 * with it ends the command that the run answers to.
 */
export function timeoutLeft(pid = process.pid) {
  const listed = spawnSync("ps", ["-ww", "-eo", "pid=,ppid=,etimes=,args="], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  const processes = new Map();
  for (const line of (listed.stdout ?? "").split("\n")) {
    const [, id, parent, ran, words] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/u.exec(line) ?? [];
    if (id !== undefined) processes.set(id, { parent, ran: Number(ran), words });
  }
  let first = Infinity;
  for (let at = processes.get(String(pid)); at !== undefined; at = processes.get(at.parent)) {
    const [, amount, unit] = TIMEOUT.exec(at.words) ?? [];
    // (a duration of 0 is no limit)
    if (Number(amount) > 0)
      first = Math.min(first, Number(amount) * SECONDS_OF[(unit || "s").toLowerCase()] - at.ran);
  }
  // (focused-run takes at most six digits)
  return first === Infinity ? null : Math.min(Math.max(Math.floor(first), 1), 999_999);
}
const SECONDS_OF = { s: 1, m: 60, h: 3600, d: 86400 };

/**
 * Runs `node script ...argv` in `cwd` through focused-run `command` and resolves to its exit status, 128 + N for an end
 * by signal N, or 2 where it cannot start; SIGINT, SIGTERM and SIGHUP pass on to it. Its environment is
 * `focusedRunEnvironment`'s, or `env` where pnpm says nothing of its additions (focused-run then keeps the run on this
 * host's lanes); it waits as `waits` says, by default `waitOptions`, asked last, as pnpm's answer takes its time.
 */
export function handOff(command, script, argv, env, cwd, waits) {
  const given = focusedRunEnvironment(env, cwd);
  // (the handlers come before the spawn, so no signal between the two ends this process instead of the child; a
  // handler runs only after this synchronous code, so `child` is set by then)
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  let child;
  const pass = (signal) => child.kill(signal);
  const release = () => {
    for (const signal of signals) process.off(signal, pass);
  };
  for (const signal of signals) process.on(signal, pass);
  try {
    child = spawn(command, [...(waits ?? waitOptions(env)), process.execPath, script, ...argv], {
      cwd,
      env: given.env ?? env,
      stdio: "inherit",
    });
  } catch (error) {
    release();
    throw error;
  }
  return new Promise((done) => {
    const end = (status) => {
      release();
      done(status);
    };
    child.on("error", (error) => {
      process.stderr.write(`Unable to start ${command}: ${error.message}\n`);
      end(2);
    });
    child.on("close", (code, signal) => end(code ?? 128 + constants.signals[signal]));
  });
}

// (what the probe prints: what pnpm's run of a command finds in NODE_OPTIONS and NODE_PATH, null for unset, tagged)
const SHOW =
  "const e = process.env; process.stdout.write(JSON.stringify(['pnpm-additions', e.NODE_OPTIONS ?? null, e.NODE_PATH ?? null]))";

/**
 * What the pnpm that started this run (`npm_config_user_agent` pnpm's) adds to NODE_OPTIONS and NODE_PATH in `cwd`,
 * read from that pnpm itself, `npm_execpath`, with both unset: `{}` for a run pnpm did not start, `{ problem }` where
 * pnpm gives no answer.
 */
function pnpmAdditions(env, cwd) {
  if (!(env.npm_config_user_agent ?? "").startsWith("pnpm/")) return {};
  const pnpm = env.npm_execpath ?? "";
  if (pnpm === "") return { problem: "pnpm started this run, but npm_execpath does not name it" };
  const { NODE_OPTIONS: _options, NODE_PATH: _path, ...rest } = env;
  // (a JavaScript file runs with Node, as npm and pnpm name their own entry; anything else runs itself)
  const [command, ...first] = /\.[cm]?js$/u.test(pnpm) ? [process.execPath, pnpm] : [pnpm];
  const shown = spawnSync(command, [...first, "exec", "node", "-e", SHOW], {
    cwd,
    env: rest,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  try {
    if (shown.status === 0) {
      const [tag, options, nodePath, ...more] = JSON.parse(shown.stdout.trim().split("\n").at(-1));
      const value = (text) => text === null || typeof text === "string";
      if (tag === "pnpm-additions" && value(options) && value(nodePath) && more.length === 0)
        return { options: options ?? undefined, nodePath: nodePath ?? undefined };
    }
  } catch {
    // (an answer that is no JSON is none)
  }
  const why =
    shown.error?.message ?? (shown.status === 0 ? "no answer it reads" : `exit ${shown.status}`);
  return { problem: `pnpm exec did not say what pnpm adds to NODE_OPTIONS and NODE_PATH (${why})` };
}

/**
 * `{ env }`: `env` for focused-run, without what would keep its run on this host as variables a queue job does not
 * inherit: those a pnpm or npm script or `pnpm exec` sets (`npm_*` and `pnpm_*` in either case, INIT_CWD, NODE, and
 * exactly what pnpm adds to NODE_OPTIONS and NODE_PATH) and TEST_FULL_OUTPUT, passed on as --full-output. `{ problem }`
 * where pnpm started the run and says nothing of what it adds.
 */
export function focusedRunEnvironment(env, cwd) {
  const added = pnpmAdditions(env, cwd);
  if (added.problem !== undefined) return { problem: added.problem };
  const kept = {};
  for (const [name, value] of Object.entries(env))
    if (!/^p?npm_/iu.test(name) && !["INIT_CWD", "NODE", "TEST_FULL_OUTPUT"].includes(name))
      kept[name] = value;
  // Where pnpm adds its options, it appends them to a caller's after a space (a nested pnpm finds them there and adds
  // none), and it replaces NODE_PATH (pnpm 12.11.2, 2026-11-29).
  if (added.options !== undefined && added.options !== "") {
    if (kept.NODE_OPTIONS === added.options) delete kept.NODE_OPTIONS;
    else if (kept.NODE_OPTIONS?.endsWith(` ${added.options}`))
      kept.NODE_OPTIONS = kept.NODE_OPTIONS.slice(0, -added.options.length - 1);
  }
  if (added.nodePath !== undefined && kept.NODE_PATH === added.nodePath) delete kept.NODE_PATH;
  return { env: kept };
}
