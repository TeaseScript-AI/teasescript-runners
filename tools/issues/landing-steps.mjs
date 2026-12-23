import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// The parts of integration.mjs's check and cleanup that judge one commit or clean up one branch: the merge checklist's
// mechanical items (docs/DEVELOPMENT-WORKFLOW.md#merge), and the coordinators' cleanup after a landing.

const INPUTS = "tests/families/baseline-inputs.txt";
// The structure check's question (docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md, "Code structure").
const LONG_FILE = 2000;
// The Merge section's pattern scan: generated files by name, debug code and secrets on added lines.
const GENERATED = /(^|\/)(dist|coverage)\/|\.(map|log|tgz)$/u;
const DEBUG = /debugger;|console\.(log|debug)\(|\.only\(/u;
const SECRETS = [
  ["a private key", /PRIVATE KEY/u],
  ["a GitHub token", /gh[pousr]_[A-Za-z0-9]{20,}/u],
  ["an AWS key", /AKIA[0-9A-Z]{16}/u],
];
const SHOWN = 10;
/** The head side of a stored replay's area job, as `tools/compiler-replay/submit.mjs` writes it. */
const STORES_HEAD = '--store "$SX_OUT/head-store"';
// `git diff --check`'s messages (Git's ws.c, whose kinds it joins with ", ", and diff.c); after a ws.c one Git prints
// the line itself (seen with Git 2.47).
const KIND = "(?:trailing whitespace|space before tab in indent|indent with spaces|tab in indent)";
const WHITESPACE = new RegExp(
  `^(.+:\\d+): (${KIND}(?:, ${KIND})*|new blank line at EOF|leftover conflict marker)\\.?$`,
  "u",
);

/** `names` joined by `by`, the first ten, and how many more. */
export const some = (names, by = ", ") =>
  names.length <= SHOWN
    ? names.join(by)
    : `${names.slice(0, SHOWN).join(by)} +${names.length - SHOWN} more`;

/** The baseline inputs `tests/families/baseline-inputs.txt` lists at `commit`, or null without that file. */
export function baselineInputs(ctx, commit) {
  const shown = ctx.spawn(["show", `${commit}:${INPUTS}`]);
  if (shown.status !== 0) return null;
  return new Set(shown.stdout.split("\n").filter((line) => line !== "" && !line.startsWith("#")));
}

/** The added lines of `parent..commit`, each with its file and line number. */
function addedLines(ctx, parent, commit) {
  const diff = ctx.git([
    "-c",
    "core.quotePath=false",
    "diff",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    parent,
    commit,
  ]);
  const added = [];
  let file;
  let line;
  let header = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) header = true;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(text);
    if (header) {
      if (text.startsWith("+++ "))
        file = text === "+++ /dev/null" ? undefined : text.slice(4).replace(/^"?b\/|"$/gu, "");
      if (hunk) [header, line] = [false, Number(hunk[1])];
    } else if (hunk) {
      line = Number(hunk[1]);
    } else if (text.startsWith("+") && file !== undefined) {
      added.push({ file, line, text: text.slice(1) });
      line += 1;
    }
  }
  return added;
}

/** Lines of each text file of `paths` at `commit` that has any, as Git counts them. */
function lineCounts(ctx, commit, paths) {
  const counted = new Map();
  if (paths.length === 0) return counted;
  const grep = ctx.spawn([
    "--literal-pathspecs",
    "grep",
    "-I",
    "-z",
    "-c",
    "",
    commit,
    "--",
    ...paths,
  ]);
  if (grep.status > 1) throw new Error(`git grep -c at ${commit}: ${grep.stderr.trim()}`);
  for (const entry of grep.stdout.split("\n")) {
    const [name, count] = entry.split("\0");
    if (count !== undefined) counted.set(name.slice(commit.length + 1), Number(count));
  }
  return counted;
}

/**
 * The merge checklist's items of the commit `commit` on `parent`, as lines, and whether one failed: `git diff --check`,
 * the pattern scan, the baseline inputs it changes (of `inputs`, null when no list is there; one it adds or deletes
 * named so) and the files it grows past or beyond 2,000 lines.
 */
export function commitItems(ctx, parent, commit, inputs) {
  // Each entry is the status letter, NUL, the path, NUL.
  const [statuses, files] = [new Map(), []];
  const listed = ctx
    .git(["diff", "--name-status", "--no-renames", "-z", parent, commit])
    .split("\0");
  for (let at = 0; at + 1 < listed.length; at += 2) {
    statuses.set(listed[at + 1], listed[at]);
    files.push(listed[at + 1]);
  }
  const lines = [];
  // its messages are matched in English
  const checked = ctx.spawn(["diff", "--check", parent, commit], { LC_ALL: "C" });
  const problems = [];
  let echoed = false;
  for (const line of checked.stdout.split("\n")) {
    const problem = !echoed && WHITESPACE.exec(line);
    echoed = Boolean(problem) && new RegExp(`^${KIND}`, "u").test(problem[2]);
    if (problem) problems.push(`${problem[1]} (${problem[2]})`);
  }
  lines.push(`diff --check: ${checked.status === 0 ? "clean" : `fails at ${some(problems)}`}`);
  const flags = files.filter((file) => GENERATED.test(file)).map((file) => `${file} (by name)`);
  for (const { file, line, text } of addedLines(ctx, parent, commit)) {
    const secret = SECRETS.find(([, pattern]) => pattern.test(text));
    if (secret !== undefined) flags.push(`${file}:${line} ${secret[0]}`);
    else if (DEBUG.test(text)) flags.push(`${file}:${line} ${text.trim().slice(0, 100)}`);
  }
  // a flagged line's text may hold commas
  lines.push(
    `scan: ${flags.length === 0 ? "none" : `${flags.length}, read each: ${some(flags, " | ")}`}`,
  );
  if (inputs === null) lines.push(`baseline inputs: neither main nor the head has ${INPUTS}`);
  else {
    const how = { A: " (added)", D: " (deleted)" };
    const changed = files
      .filter((file) => inputs.has(file))
      .map((file) => `${file}${how[statuses.get(file)] ?? ""}`);
    lines.push(
      `baseline inputs: ${changed.length === 0 ? "none" : `${changed.length} of ${files.length} files: ${some(changed)}`}`,
    );
  }
  const now = lineCounts(ctx, commit, files);
  const long = [...now].filter(([, count]) => count > LONG_FILE).map(([file]) => file);
  const before = lineCounts(ctx, parent, long);
  const grown = long.flatMap((file) => {
    const was = before.get(file);
    if (was !== undefined && was > LONG_FILE && now.get(file) <= was) return [];
    const how = was === undefined ? "new" : was > LONG_FILE ? `grew from ${was}` : `from ${was}`;
    return [`${file} ${now.get(file)} (${how})`];
  });
  lines.push(`over ${LONG_FILE} lines: ${grown.length === 0 ? "none grown" : some(grown)}`);
  return { lines, failed: checked.status !== 0, files };
}

/** A body's `##` headings outside fenced code; a fence ends at a line of at least its opening's backticks or tildes. */
export function headingsOf(text) {
  let fence = null;
  const headings = [];
  for (const line of (text ?? "").split("\n")) {
    const marks = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marks !== undefined && fence === null) fence = marks;
    else if (
      marks !== undefined &&
      marks[0] === fence[0] &&
      marks.length >= fence.length &&
      line.trim() === marks
    )
      fence = null;
    const heading = fence === null && marks === undefined && /^##\s+(.+?)\s*$/u.exec(line);
    if (heading) headings.push(heading[1]);
  }
  return headings;
}

/** Where the cleanup finds the clone and logs deletions: LANDING_CLONE and LANDING_LOG_DIR, by default in the home. */
export function cleanupPlaces(env, repository) {
  const home = homedir();
  const name = repository.split("/").at(-1);
  const day = new Date().toISOString().slice(0, 10);
  return {
    clone: env.LANDING_CLONE || join(home, "src/wqaed401/teasescript-platform"),
    log: join(
      env.LANDING_LOG_DIR || join(home, ".local/state"),
      `deleted-branches-${name}-${day}.txt`,
    ),
  };
}

/** Appends `branch sha` to the log of deleted branches, once. */
export function logDeleted(log, branch, sha) {
  const line = `${branch} ${sha}`;
  if (existsSync(log) && readFileSync(log, "utf8").split("\n").includes(line)) return;
  mkdirSync(dirname(log), { recursive: true });
  appendFileSync(log, `${line}\n`);
}

/** The worktrees of the repository at `clone`: path and branch (none when detached), the main one first. */
export function worktreesOf(clone, env) {
  const listed = spawnSync("git", ["-C", clone, "worktree", "list", "--porcelain", "-z"], {
    env,
    encoding: "utf8",
  });
  if (listed.status !== 0)
    throw new Error(`git worktree list in ${clone}: ${listed.stderr.trim()}`);
  const trees = [];
  for (const field of listed.stdout.split("\0")) {
    if (field.startsWith("worktree ")) trees.push({ path: field.slice(9) });
    else if (field.startsWith("branch refs/heads/")) trees.at(-1).branch = field.slice(18);
  }
  return trees;
}

/**
 * Of the jobs of `campaign` (a name or a pattern, as `sx-job status --campaign` takes it; SX_JOB, default `sx-job`),
 * how many there are (`jobs`), how many hold a head store, `out/head-store/`, as `sx-fill adopt` takes it (`held`), and
 * how many have not ended but write one (`coming`: their command stores into it, as `compiler-replay submit
 * --baseline` writes it); or why they could not be read (`error`). A campaign no job matches has none.
 */
export function headStores(env, campaign) {
  const ran = spawnSync(env.SX_JOB || "sx-job", ["status", "--json", "--campaign", campaign], {
    env,
    encoding: "utf8",
    // (a campaign's records run to megabytes)
    maxBuffer: 1 << 28,
  });
  // (the queue's answer to a selection that matches nothing: exit 1, `[]`, and its line)
  const unmatched = ran.status === 1 && /^sx-job status: no job matches /mu.test(ran.stderr ?? "");
  if (ran.error || (ran.status !== 0 && !unmatched))
    return { error: ran.error?.message ?? (ran.stderr.trim() || `exit ${ran.status}`) };
  let jobs;
  try {
    jobs = JSON.parse(ran.stdout || "[]");
  } catch {
    return { error: "its status is not JSON" };
  }
  if (!Array.isArray(jobs)) return { error: "its status is no list of jobs" };
  const held = jobs.filter(({ result_dir: folder }) =>
    typeof folder === "string" ? existsSync(join(folder, "out", "head-store")) : false,
  ).length;
  const coming = jobs.filter(
    (job) =>
      !["done", "failed", "cancelled"].includes(job.state) &&
      [job.command ?? []].flat().some((part) => String(part).includes(STORES_HEAD)),
  ).length;
  return { jobs: jobs.length, held, coming };
}

/** Runs SX_FILL (default `sx-fill`) with `args`: its status and its last lines. */
export function sxFill(env, args) {
  const ran = spawnSync(env.SX_FILL || "sx-fill", args, { env, encoding: "utf8" });
  const said = `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim().split("\n").slice(-5).join("\n    ");
  return { status: ran.error ? -1 : ran.status, said: ran.error ? ran.error.message : said };
}

/** How long check waits for its queue jobs, all at once, unless told otherwise; land-chain gives it no less. */
export const QUICK_MINUTES = 15;
const ENDED = ["done", "failed", "cancelled"];
const JOB = /^[0-9a-z]{6,40}$/u;
const SHA = /^[0-9a-f]{40,64}$/u;
// (the runner's own lines in a job's stderr)
const RUNNER_LINE = /^sx-job-run: /u;
// (the wait's NOT ENDED line up to the wait command it names: here a rerun of check waits on instead)
const NOT_ENDED = /^sx-job wait: NOT ENDED: (.+?)(?:; to wait on: .*)?$/mu;
const quote = (word) => `'${word.replaceAll("'", "'\\''")}'`;

/** Runs `ctx`'s queue (SX_JOB, default `sx-job`) with `args`. */
const queueOf = (ctx) => (args, timeout) =>
  spawnSync(ctx.env.SX_JOB || "sx-job", args, {
    cwd: ctx.cwd,
    env: ctx.env,
    encoding: "utf8",
    maxBuffer: 1 << 26,
    timeout,
  });
const lastLine = (ran) =>
  `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim().split("\n").at(-1) ||
  ran.error?.message ||
  "no output";
/** The campaign of the queue jobs a landing from `branch` asks for. */
export const landingCampaign = (branch) => `landing-${branch.replaceAll("/", "-")}`;

/** This tool's own jobs of `campaign`; none where the list cannot be read, so that each request is submitted anew. */
function earlierJobs(queue, campaign) {
  const listed = queue([
    "status",
    "--campaign",
    campaign,
    // (the campaign selector spans owners: only this tool's own jobs are taken or stopped)
    "--owner",
    "landing-check",
    "--json",
    "--fields",
    "id,campaign,name,state,exit,checkouts,patch_from_commit,command",
  ]);
  let earlier;
  try {
    earlier = listed.status === 0 ? JSON.parse(listed.stdout) : [];
  } catch {
    earlier = [];
  }
  return (Array.isArray(earlier) ? earlier : []).filter(
    (job) => job?.campaign === campaign && typeof job.id === "string" && JOB.test(job.id),
  );
}

/** Submits a job with `args`: its id, or why the queue did not take it (`unable`). */
function submitJob(queue, args) {
  const submitted = queue(["submit", ...args]);
  const job = (submitted.stdout ?? "").trim().split("\n").at(-1);
  return submitted.status === 0 && JOB.test(job)
    ? { job }
    : { unable: `sx-job submit refused (exit ${submitted.status}): ${lastLine(submitted)}` };
}

/**
 * The queue job of `campaign` that runs tools/counters.mjs on `landed` against `before`, main before the landing: one
 * that passed or has not ended (`earlier`), else a new one, with the command that prints its report but the long list
 * of sites (`read`); or why the queue took none (`unable`) and the words of the command that submits it.
 */
export function queueCounters(ctx, campaign, before, landed) {
  const queue = queueOf(ctx);
  const command = [
    "bash",
    "-c",
    `cd "$SX_CHECKOUT" && node tools/counters.mjs --json --base ${before}`,
  ];
  const read = (job) =>
    `sx-job wait ${job} --max 50m && jq -c 'del(.sites)' ~/jobs/results/landing-check/${campaign}/${job}/stdout`;
  const taken = earlierJobs(queue, campaign).findLast(
    (job) =>
      job.name === "counters" &&
      job.checkouts?.[""] === landed &&
      JSON.stringify(job.command) === JSON.stringify(command) &&
      (!ENDED.includes(job.state) || (job.state === "done" && job.exit === 0)),
  );
  if (taken !== undefined) return { job: taken.id, earlier: true, read: read(taken.id) };
  const args = [
    "--owner",
    "landing-check",
    "--campaign",
    campaign,
    "--name",
    "counters",
    "--class",
    "light",
    "--timeout",
    "10m",
    "--checkout",
    landed,
    "--",
    ...command,
  ];
  const { job, unable } = submitJob(queue, args);
  return unable === undefined
    ? { job, read: read(job) }
    : { unable, command: ["sx-job", "submit", ...args] };
}

/**
 * Per `{ name, commit, files }`, the campaign's job of its name, main, command and commit tree that passed, else one
 * not ended, or a new job of `check-changed --quick` on `main`; others of the name get a stop request. One wait of at
 * most `minutes`, for these and `beside` (`{ job, name }`), each named on `ctx.errors`; a job not ended stays queued.
 * Per request `{ job, status, stdout, said }` or `{ unable }`.
 */
export function queueQuickChecks(ctx, main, campaign, requests, { minutes, beside }) {
  const queue = queueOf(ctx);
  const treeOf = (commit) => {
    const tree =
      SHA.test(commit ?? "") && ctx.spawn(["rev-parse", "--verify", "-q", `${commit}^{tree}`]);
    return tree?.status === 0 ? tree.stdout.trim() : undefined;
  };
  const earlier = earlierJobs(queue, campaign);
  const jobs = requests.map(({ name, commit, files }) => {
    const named =
      files === undefined ? "" : ` ${files.map((file) => quote(`./${file}`)).join(" ")}`;
    const command = [
      "bash",
      "-c",
      `cd "$SX_CHECKOUT" && node tools/check-changed.mjs --quick --base ${main}${named}`,
    ];
    const tree = treeOf(commit);
    const same = (job) =>
      job.checkouts?.[""] === main &&
      JSON.stringify(job.command) === JSON.stringify(command) &&
      tree !== undefined &&
      treeOf(job.patch_from_commit?.[""]) === tree;
    const ofName = earlier.filter((job) => job.name === name);
    const open = ofName.filter((job) => !ENDED.includes(job.state));
    const taken =
      ofName.findLast((job) => job.state === "done" && job.exit === 0 && same(job)) ??
      open.findLast(same);
    for (const job of open) if (job !== taken) queue(["stop", job.id]);
    if (taken !== undefined) return { job: taken.id, passed: taken.state === "done" };
    return submitJob(queue, [
      "--owner",
      "landing-check",
      "--campaign",
      campaign,
      "--name",
      name,
      "--checkout",
      main,
      "--patch-from-commit",
      commit,
      "--no-build",
      "check-changed --quick reads no dist/",
      "--",
      ...command,
    ]);
  });
  const waiting = [
    ...jobs
      .map(({ job, passed }, at) => ({ job, passed, name: requests[at].name }))
      .filter(({ job, passed }) => job !== undefined && !passed),
    ...beside,
  ];
  if (waiting.length > 0)
    ctx.errors.write(
      `check waits at most ${minutes} min for its queue jobs: ${waiting.map(({ job, name }) => `${job} (${name})`).join(", ")}\n`,
    );
  const waited =
    waiting.length > 0
      ? queue(
          ["wait", ...waiting.map(({ job }) => job), "--max", `${minutes}m`],
          (minutes + 5) * 60_000,
        )
      : undefined;
  // (only the queue's NOT ENDED, exit 3, is the deadline, with its reason: the bound, the cap or the command's spent
  // budget; any other failure of the wait is its own reason)
  const late =
    waited?.status === 3
      ? `not ended: ${NOT_ENDED.exec(waited.stdout ?? "")?.[1] ?? lastLine(waited)}`
      : `not ended, its wait failed (exit ${waited?.status}): ${waited && lastLine(waited)}`;
  return jobs.map(({ job, unable }) => {
    if (job === undefined) return { unable };
    const read = queue(["status", job, "--json", "--fields", "state,exit,result_dir"]);
    let state;
    try {
      state = read.status === 0 ? JSON.parse(read.stdout)[0] : undefined;
    } catch {
      state = undefined;
    }
    if (typeof state?.state !== "string")
      return { job, unable: `queue job ${job}'s status could not be read: ${lastLine(read)}` };
    if (!ENDED.includes(state?.state)) {
      return {
        job,
        unable: `queue job ${job} ${late} (${state.state}); left queued for the next check to take`,
      };
    }
    const folder = typeof state.result_dir === "string" ? state.result_dir : "";
    const text = (file) => {
      try {
        return readFileSync(join(folder, file), "utf8");
      } catch {
        return "";
      }
    };
    let setup;
    try {
      setup = JSON.parse(text("setup.json"));
    } catch {
      setup = {};
    }
    const outcome =
      typeof setup.outcome === "string"
        ? `queue job ${job}: ${setup.outcome}${setup.detail ? `: ${setup.detail}` : ""}`
        : undefined;
    const lines = text("stderr")
      .split("\n")
      .filter((line) => line.trim() !== "");
    let said = lines.filter((line) => !RUNNER_LINE.test(line));
    // (a failed job with neither, nor output, gives the runner's last line, as a patch that did not apply)
    if (
      outcome === undefined &&
      said.length === 0 &&
      state.exit !== 0 &&
      text("stdout").trim() === ""
    )
      said = lines.slice(-1).map((line) => line.replace(RUNNER_LINE, ""));
    const status = Number.isInteger(state.exit) ? state.exit : null;
    if (status === null && outcome === undefined)
      return { job, unable: `queue job ${job} ended ${state.state} with no result of its command` };
    return {
      job,
      status,
      stdout: text("stdout"),
      said: outcome === undefined ? said : [outcome, ...said],
    };
  });
}
