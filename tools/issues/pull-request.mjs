import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  hasRoundsLine,
  overLimitNotice,
  ownFiles,
  roundsLimit,
  roundsOverLimit,
} from "../check/rounds-line.mjs";
import {
  commentsAndReviews,
  DRAFT_PREFIX,
  forgeFromEnvironment,
  forgeList,
  forgeRequest,
  ForgeError,
  LANDED_COMMENT,
  openPulls,
  redactingOutput,
  withoutToken,
} from "./forge.mjs";
import { linesBack } from "../accepted-record/lines-back.mjs";
import { pullEvents } from "./forge-events.mjs";
import { textRefusal } from "./issue-text.mjs";
import { heldBase } from "./stacks.mjs";
import {
  BUDGET_MINUTES,
  CHECK_MINUTES,
  CHECK_RESERVE,
  ciWait,
  ciWaitRefusal,
  ciWaitScript,
  commandStart,
  isHolderName,
  minutesLeft,
  NEW_COMMAND,
  quote,
  releaseAfterCheck,
  releaseTurn,
  runsInTurnOf,
  turnHolder,
  turnName,
  turnOf,
  turnRefusal,
  turnScript,
  waitMinutes,
} from "./turn.mjs";

// The one way an agent opens a pull request, always as a draft, and makes it ready, reruns its check, or pushes to a
// ready one, only in the CI turn; it also changes the base, edits the title and body and lists the comments, reviews,
// and open pull requests that change given paths. `ready`, `rerun` and `push` read the turn before each write that
// needs it; a turn passed on in the milliseconds between such a read and its write is not seen.
const EXCERPT = 100;
const RUN = "node tools/issues/pull-request.mjs";
// landed's bound, its default and its most (owner, 2026-11-30: a builder waiting to land waits in steps of at most 55
// minutes, so that it never goes cold); how often it reads the pull request; how long reads may fail in a row
const LANDED_MINUTES = 55;
const LANDED_POLL_MS = 30_000;
// A read though the forge told of nothing: it sends each delivery once, and one can be lost.
const LANDED_LOOK_MS = 10 * 60_000;
const LANDED_UNREAD_MS = 5 * 60_000;
const USAGE = `usage:
  ${RUN} open --head BRANCH --title TITLE --body-file FILE|- [--base BRANCH]
  ${RUN} ready '#N' --by NAME
  ${RUN} rerun '#N' --by NAME
  ${RUN} retarget '#N' --base BRANCH
  ${RUN} push '#N' --by NAME [--force-with-lease] [--other-branch]
  ${RUN} edit '#N' [--title TITLE] [--body-file FILE|-]
  ${RUN} comments '#N'
  ${RUN} landed '#N' [--minutes M]
  ${RUN} touching PATH [PATH …]

open      open a pull request from the pushed BRANCH into --base (main unless given) as a draft: its title begins
          "WIP: ", so CI runs no check for it; then print "limit: " and the review rounds its own files' level allows
          (tools/check/rounds-line.mjs; its files from git as for ready), so that no round starts above it unseen,
          and "note: " when a body into main has no "Rounds: N" line, which ready would refuse
ready     take a draft out of draft (new commits go up with push, draft or ready): close it, remove the draft
          prefix, and reopen it, which starts its check. A change that lands through a list needs none of its own
          (docs/DEVELOPMENT-WORKFLOW.md#merge, point 3). It does so only while NAME holds the CI turn
          (turn.sh, FORGEJO_TURN, default /opt/apps/forgejo/turn.sh), read again before the first write and before
          the reopen. It waits for and holds the turn as NAME#N, so that NAME's waits for two pull requests each keep a
          place in the line, and only the command that took NAME#N counts as holding it (#7466). A turn held as NAME
          alone is a command's own only where turn.sh runs it (turn.sh take|wait NAME -- …); any other queues behind
          it, so release one that a coordinator's set gave NAME first (turn.sh release NAME).
          Not holding it, it runs the quick check on the head (below) first, so that a head the check
          refuses keeps no place, which first in line would hold a freed turn, and then queues for the turn
          (turn.sh wait NAME#N MINUTES, which takes over the place an earlier run's wait kept) for the
          minutes the command it runs in has left of its 55 (from its session leader's start, so that a loop
          around it in one command gets no further wait, #6932) beside the ${CHECK_RESERVE} kept for the check, and goes on holding it; with
          none left, or without the turn by then, it exits 3: run it again in a new command, within 15 minutes to
          keep the place.
          The quick check: node tools/check-changed.mjs --quick --base <the base's commit> in this checkout, which
          must be at the head with no change of its own, within the minutes left beside the check's ${CHECK_RESERVE} and two
          for the turn, so at most ${BUDGET_MINUTES - CHECK_RESERVE - 2}: it waits on for its own queue job until then, naming it and its place
          (#7677); a head that fails it takes no turn (exit 1; 2 where it cannot run,
          3 where it did not end in time or no minute is left for it). It runs as a queue job of NAME's (sx-job
          submit, SX_JOB) on the merge base with the head as its patch, or, for a head with a merge commit after its
          merge base, as an approved head merged with main, on the forge's commit (#6971). The job's id is recorded
          before the wait, and ending the wait, by a signal or a tool's limit too, leaves the job queued (#7677). A
          change whose checks check-changed runs here at once (documents alone) queues none; one whose job the queue
          refuses goes through check-changed's own route, where a signal stops its job.
          A pass is recorded in the checkout's git folder (pull-request-quick-checks) and not run again for that
          commit's tree and its merge base with the base, the check's own: a head of the same files on the same
          parent, a new message or a landing on its base branch meanwhile, takes it. A check not ended in time stays
          on the queue: the exit names its job, the job's state and place,
          and is recorded (pull-request-quick-jobs), and a rerun for that tree and base waits for that job, raising
          it to now (sx-job wait, never --passive), instead of queuing another; a job cancelled, or ended other than
          passed or failed, is queued anew, as is one whose failure a run has reported. Holding the turn already, it
          runs the check unless recorded, for at most the
          ${BUDGET_MINUTES - CHECK_MINUTES} minutes the command has beside the check's ${CHECK_MINUTES}, releasing the turn when the head fails it or the check does
          not end in them. Then
          it waits for the check on the head the forge gave, with ci-wait.py SHA MINUTES (beside the
          turn script; MINUTES ${CHECK_MINUTES}, or what the command has left but a minute for the release, if less), and
          releases the turn when the check ends, when no check starts within its bound, or still running at its bound
          (exit 3: its run goes on,
          and ci-wait.py SHA in a new command waits for its end). It prints the result in one
          line, which names
          CI's path where a test job was skipped (short or player); run it as a
          background command and wait for it. Before its first write and before the reopen, and in the close's
          answer, it reads the pull request again: a head or base other than the ones checked releases the turn
          and exits 3 (run it again, which checks them; a push does so for the head it pushes). On
          success its last line names the landed wait to register after READY; when ci-wait.py reports it red or no
          check started, it names ci-failures.mjs, which prints what failed. A ready that stopped leaves the pull
          request closed: run ready again, which reopens it the same way. Refused
          into main for a body without the "Rounds: N" line CI requires, or when its own files (from git in this
          checkout: the diff from its merge base) cannot be listed; more rounds than its files' level allows
          (tools/check/rounds-line.mjs) print a notice, an after-the-fact report the landing names (owner,
          2026-12-04). An integration/ head is exempt, as its changes were held when assembled.
          Refused, by name, for a base other than main: a stacked layer stays a draft, as the run that counts is the
          integration pull request's, on what lands (docs/DEVELOPMENT-WORKFLOW.md#merge, point 3); the refusal names
          the parent, whose branch is the base, and the two ways on: retarget after it lands, then ready, or land
          both in one list with tools/issues/land-chain.mjs, which takes the draft as it is
rerun     close and reopen a ready one, which runs its check again, as ready does, Rounds line, turn and wait alike
retarget  change its base to BRANCH, a branch on the forge, as a stacked pull request's after its parent lands, at
          any time: the forge starts no check for a new base. The next push runs it against BRANCH; with no push due,
          rerun runs it, or ready for a draft
push      push this checkout's HEAD to its branch, and for a ready pull request wait: for the CI turn and then for its
          check, up to ${BUDGET_MINUTES} minutes in all, so run it as a background command with a limit of 2 hours, never in the
          foreground (#7713). It pushes with forge-git (FORGE_GIT, default /opt/apps/forgejo/forge-git), as
          origin: a push to a ready pull request starts its check, so it pushes only while NAME holds the CI turn,
          read after the pull request, with the push option turn=<the name that holds it>, without which the forge
          refuses it, and then waits for the check on HEAD as ready does; not holding it, it checks HEAD and queues as
          ready does. While a ready, rerun or push of NAME's still waits for the pull request's check, push says so
          and queues behind it: it pushes once that check has ended and the turn is its own (#7713). A draft
          or a closed one takes a push at any time, without a wait. --force-with-lease replaces only
          the head the forge gives, as after a rebase, and names the lines of the accepted record that the replaced
          head's commits had taken out and this one holds again, as its pages merge by union without a conflict (Q-773).
          A merge head not yet on the forge is refused for a ready one,
          as its quick check runs from the forge: make it a draft (edit --title 'WIP: …'), push, then ready.
          Where items of the change's reading list have no answer yet, it says how many.
          HEAD is pushed from the pull request's own branch, or detached on top of its head, as a repair for somebody
          else is, with no other open pull request's head in between; any other is refused, naming both branches,
          unless --other-branch says it is meant
edit      replace its title, keeping a draft a draft, or making a ready one a draft with a title that begins "WIP:"
          (CI then fails its check at once, and push needs no turn; ready makes it ready again), or its whole body,
          or both
comments  list its comments and reviews, oldest first, each with its number, author and first line, then, when there
          is any, a last line naming how to read one whole: node tools/issues/read-issue.mjs '#N' --id ID, ID a
          comment's number or the C of a review's "at #issuecomment-C"
landed    wait until it is merged or closed, asleep until the forge tells of it (where nothing does, reading it every
          30 s), for at most --minutes (by default and at most
          ${LANDED_MINUTES}); then print one line and exit 0 landed (merged itself, or closed with integration.mjs's
          "Landed in #M as <commit>"), 1 closed without landing, at the second answer in a row that finds it so
          (ready and rerun close and reopen it), or 4 when its reads failed for 5 minutes in a row (an answer ends
          the row). At --minutes, unless its reads failed that long, it exits by its last answer: 1 closed without
          landing, 3 still open (run it again for the next step), or 4 when none came. A forge error that stops it
          exits 1 with the forge's message. Run it as a background command and wait for it; give the command itself a
          longer time limit (${LANDED_MINUTES}m: ${(LANDED_MINUTES + 5) * 60_000} ms)
touching  list each open pull request that changes a PATH (from the repository's root; a folder, with or without its
          closing "/", takes every file under it; a renamed file under either name), as its number, head branch,
          "title" and the files it shares, with line breaks shown as \\n, or one line "none" where none does. The
          forge gives the pull requests, git in this checkout their files, fetching a head that is not here into no
          ref; exits 2 naming the request or git command that failed or the item it could not read

#N is the pull request, as "#N" (quoted, or the shell reads a comment) or "N". A title is given without "WIP:" or
"[WIP]", but for edit's draft. A long body goes through a quoted heredoc, so that the shell leaves backticks and $
alone:
  … --body-file - <<'EOF'
  ## Problem
  EOF
Comment on or close a pull request with tools/issues/write-issue.mjs; reopen a closed one with ready.
NAME is the caller's own, never none: a builder's is its queue owner name (sx-job --owner); a coordinator's (O2, O4,
tooling) is for that coordinator's own landings. turn.sh refuses a second waiter of one NAME#N.

The forge is FORGEJO_SERVER_URL and FORGEJO_REPOSITORY (by default the temporary Forgejo's repository). Prints one
line per write or item; on a refusal every reason and exit status 2; on a forge error what was written before it and
exit status 1, but 2 for touching, which writes nothing. A wait for a check exits with ci-wait.py's status where it
released the turn: 0 green, 1 red or no check started, 3 still running; any other end exits 1, saying the turn is still
held.
`;

const OPTIONS = {
  head: { type: "string" },
  base: { type: "string" },
  title: { type: "string" },
  "body-file": { type: "string" },
  by: { type: "string" },
  "force-with-lease": { type: "boolean" },
  "other-branch": { type: "boolean" },
  minutes: { type: "string" },
  help: { type: "boolean", default: false },
};
// The options each command takes, the first list the ones it requires, and the function that runs it.
const COMMANDS = {
  open: [["head", "title", "body-file"], ["base"], runOpen],
  ready: [["by"], [], runReady],
  rerun: [["by"], [], runReady],
  retarget: [["base"], [], runRetarget],
  push: [["by"], ["force-with-lease", "other-branch"], runPush],
  edit: [[], ["title", "body-file"], runEdit],
  comments: [[], [], runComments],
  landed: [[], ["minutes"], runLanded],
  touching: [[], [], runTouching],
};

/** `title` without every draft prefix it begins with. */
function readyTitle(title) {
  let rest = title;
  while (DRAFT_PREFIX.test(rest)) rest = rest.replace(DRAFT_PREFIX, "");
  return rest;
}

/** The first non-blank line of `text`, cut to EXCERPT characters. */
const firstLine = (text) => {
  const line = (text ?? "").trim().split("\n")[0].trim();
  return line.length > EXCERPT ? `${line.slice(0, EXCERPT - 1)}…` : line;
};

/** Whether `path` is "/"-separated names, none empty, "." or "..", a folder's with or without a final "/". */
const isRepositoryPath = (path) =>
  path
    .replace(/\/$/u, "")
    .split("/")
    .every((name) => name !== "" && name !== "." && name !== "..");

/**
 * The commit a pull request's quick check is against: the forge's merge base, which stays while its base branch moves
 * on (`base.sha` is that branch's tip: a landing meanwhile moved it, and every queued ready stopped, 2026-12-16).
 */
const baseOf = (pull) => pull?.merge_base ?? pull?.base?.sha ?? "";

/** How many merge commits `sha` has after its merge base with `base`, by `git(...args)` in a checkout of both. */
export function mergesAfter(git, sha, base) {
  const from = git("merge-base", sha, base).stdout.trim();
  return from === ""
    ? 0
    : Number(git("rev-list", "--merges", "--count", `${from}..${sha}`).stdout.trim());
}

/**
 * Why the commit `head` of the branch `on` (empty: a detached HEAD's) is not pull request `pull`'s, by `git(...args)`;
 * undefined where it is. One on a branch is that branch's, by name. A detached one tells by its history: it holds the
 * pull request's head, and after it no head of another open one (`openPulls()`), as a change stacked on it would.
 */
async function foreignHead(git, pull, { on, head }, openPulls) {
  const { ref, sha } = pull.head;
  if (head === sha) return undefined;
  if (on !== "") return on === ref ? undefined : `HEAD is on branch ${on}, not on ${ref}`;
  const detached = `HEAD ${head.slice(0, 10)} is detached and`;
  if (git("merge-base", "--is-ancestor", sha, head).status !== 0)
    return `${detached} does not hold ${ref}'s head ${sha?.slice(0, 10)}`;
  const added = new Set(git("rev-list", `${sha}..${head}`).stdout.split("\n"));
  const other = (await openPulls()).find(
    (each) => each.number !== pull.number && added.has(each.head?.sha),
  );
  return other && `${detached} holds the head of #${other.number}, ${other.head.ref}`;
}

const JOB = /^[0-9a-z]{6,40}$/u;
// (in place of a job's id in pull-request-quick-jobs: its red verdict was given)
const TOLD = "-";
// (focused-run's last line for a queue job it leaves queued at its bound)
const LEFT_QUEUED = /^focused-run: queue job ([0-9a-z]{6,40}) not ended /mu;
// (its line every 3 minutes while it waits for the job)
const STILL_WAITS = /^focused-run: waited \d+ s; (waiting for queue job [^;\n]*)/gmu;

/** Runs SX_JOB (default sx-job) with `args`, stopped by `signal`: `{ status, out, said }`, said both streams. */
const queue = (env, args, signal, cwd) =>
  new Promise((settle) => {
    let said = "";
    let out = "";
    const child = spawn(env.SX_JOB || "sx-job", args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      signal,
    });
    child.stdout.setEncoding("utf8").on("data", (text) => {
      out += text;
      said += text;
    });
    child.stderr.setEncoding("utf8").on("data", (text) => (said += text));
    child.on("error", (error) => settle({ status: -1, said: `${said}${error.message}\n` }));
    child.on("close", (status) => settle({ status, out, said }));
  });

/** Queue job `job`'s `{ state, exit, worker, position, result_dir }`, or undefined where the queue gives none. */
function jobOf(env, job) {
  const ran = spawnSync(
    env.SX_JOB || "sx-job",
    ["status", job, "--json", "--fields", "state,exit,worker,position,result_dir"],
    { env, encoding: "utf8" },
  );
  try {
    const [found] = JSON.parse(ran.stdout);
    return typeof found?.state === "string" ? found : undefined;
  } catch {
    return undefined;
  }
}

/** Where queue job `job` stands, as its exit 3 names it: "queue job ID, pending, 3 of 12 waiting". */
function standing(env, job) {
  const found = jobOf(env, job);
  if (found === undefined) return `queue job ${job}, its state not read`;
  const { state, worker, position } = found;
  const place = Array.isArray(position) ? `, ${position[0]} of ${position[1]} waiting` : "";
  return `queue job ${job}, ${state}${worker ? ` on ${worker}` : ""}${place}`;
}

/**
 * Queues the quick check of `sha` as a job of `owner`'s: on its merge base `from` with `sha`, a commit of `cwd`'s, as
 * the patch, or, where `merges`, which no patch carries, on the forge's `sha` against `base` (#6971). `{ said, job }`,
 * or status 2 where the queue refuses it, as for a merge head not on the forge.
 */
async function queuedCheck({ sha, base, from, merges, owner, cwd, env, signal }) {
  const command = `cd "$SX_CHECKOUT" && node tools/check-changed.mjs --quick --base ${merges ? base : from}`;
  const name = `quick-check-${sha.slice(0, 10)}`;
  const tree = merges
    ? ["--checkout", sha]
    : [
        "--checkout",
        from,
        "--patch-from-commit",
        sha,
        "--no-build",
        "check-changed --quick reads no dist/",
      ];
  const submitted = await queue(
    env,
    ["submit", "--owner", owner, "--name", name, ...tree, "--", "bash", "-c", command],
    signal,
    cwd,
  );
  // (the id is the last line of its standard output; its estimate on standard error may come after it)
  const job = submitted.out?.trim().split("\n").at(-1) ?? "";
  if (submitted.status !== 0 || !JOB.test(job)) {
    const why =
      submitted.said.trim() === "" ? `, exit ${submitted.status}, and gave no reason` : " (above)";
    return {
      status: 2,
      said:
        submitted.said +
        (merges
          ? `a merge head's quick check runs on the queue from the forge's ${sha.slice(0, 10)}, which sx-job submit refused${why}\n`
          : `sx-job submit refused the quick check's job${why}\n`),
    };
  }
  return { said: submitted.said, job };
}

/** What the command of ended queue job `found` (`jobOf`) printed, without the runner's own lines. */
function outputOf(found) {
  const read = (file) => {
    try {
      return readFileSync(resolve(found.result_dir, file), "utf8");
    } catch {
      return "";
    }
  };
  return `${read("stdout")}${read("stderr").replace(/^sx-job-run: .*\n?/gmu, "")}`;
}

/** Whether `top`'s check-changed runs the quick checks of its HEAD against `base` here at once: documents alone. */
function checkedHere(top, env, base) {
  const asks =
    'const { documentsOnlyQuick } = await import("./tools/check-changed.mjs");\n' +
    `process.exitCode = (await documentsOnlyQuick(["--quick", "--base", "${base}"])) ? 0 : 1;`;
  const args = ["--input-type=module", "-e", asks];
  return spawnSync(process.execPath, args, { cwd: top, env, stdio: "ignore" }).status === 0;
}

/**
 * The quick check of commit `sha` against `base` (USAGE, ready): `{ status, said }`, check-changed's exit status (3: not
 * ended in `minutes`, with `standing`, its queue job's place; 2: no verdict, with how it `ended` here) and what to print.
 * A pass, recorded in the git folder for `sha`'s tree and `base`, is given again without a run; a job left queued is
 * waited for again, named by `say(line)`. `signal` stops the check; `now()` is its minutes' clock, setup included.
 */
export async function quickCheckOf({
  sha,
  base,
  owner,
  cwd,
  env,
  minutes,
  signal,
  say = () => {},
  now = Date.now,
}) {
  const end = now() + minutes * 60_000;
  const git = (...args) => spawnSync("git", args, { cwd, env, encoding: "utf8" });
  const gitPath = (name) => resolve(cwd, git("rev-parse", "--git-path", name).stdout.trim());
  const lines = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n") : []);
  const record = gitPath("pull-request-quick-checks");
  const jobs = gitPath("pull-request-quick-jobs");
  // (the check reads the head's files and their difference from its merge base with `base`, check-changed's own, as
  // landing-steps.mjs's reuse of a landing's quick check by commit tree: a head of that tree on another parent, as a
  // push replacing the forge's head, or a retargeted one may differ)
  const tree = git("rev-parse", "--verify", "-q", `${sha}^{tree}`).stdout.trim() || sha;
  if (git("cat-file", "-e", `${base}^{commit}`).status !== 0)
    git("fetch", "-q", "--no-tags", "origin", base);
  // (with no merge base, as after a shallow fetch, the check itself refuses; neither lookup may stand in for it)
  const from = git("merge-base", sha, base).stdout.trim();
  if (from === "")
    return {
      status: 2,
      said: `${sha.slice(0, 10)} has no merge base with the base's ${base.slice(0, 10)} here: fetch both histories whole (a shallow or missing commit: git fetch --unshallow origin) and run it from a checkout at that head`,
    };
  const key = `${tree} ${from}`;
  if (lines(record).includes(key))
    return {
      status: 0,
      said: `passed on ${sha.slice(0, 10)}'s tree against ${base.slice(0, 10)} before (${record})`,
    };
  const pending = lines(jobs)
    .findLast((line) => line.startsWith(`${key} `))
    ?.slice(key.length + 1);
  // Waits for `job` for the whole minutes left, naming it first; `said`: what was printed before. (A job that ended
  // without check-changed's own verdict, as one stopped or not set up, says nothing of the head: 2.)
  const waitFor = async (job, said) => {
    const left = Math.floor((end - now()) / 60_000);
    if (left < 1) return { status: 3, said, standing: standing(env, job) };
    say(`waits for its quick check, ${standing(env, job)}, at most ${left} min`);
    const waited = await queue(env, ["wait", job, "--max", `${left}m`], signal);
    if (waited.status === 0) appendFileSync(record, `${key}\n`);
    const after = waited.status === 1 ? jobOf(env, job) : undefined;
    const judged =
      after === undefined ||
      (after.state !== "cancelled" && [1, null].includes(after.exit ?? null));
    const status = [0, 1, 3].includes(waited.status) && judged ? waited.status : 2;
    // (a red verdict is told once: the next run for this tree queues a new job, for a check that failed by chance)
    if (status === 1) appendFileSync(jobs, `${key} ${TOLD}\n`);
    const exit = after?.exit == null ? "" : `, exit ${after.exit}`;
    return {
      status,
      said: `${said}${after === undefined ? "" : outputOf(after)}${waited.said}`,
      ...(status === 3 || signal?.aborted ? { standing: standing(env, job) } : {}),
      ...(status === 2 ? { ended: `as queue job ${job}, ${after?.state ?? "unread"}${exit}` } : {}),
    };
  };
  const found = JOB.test(pending ?? "") ? jobOf(env, pending) : undefined;
  // (a job stopped after its start keeps its worker's exit, so a cancelled one counts as none)
  const ended = found !== undefined && ["done", "failed"].includes(found.state);
  if (found !== undefined && found.state !== "cancelled" && (!ended || [0, 1].includes(found.exit)))
    return waitFor(
      pending,
      `the quick check queued before for this tree and base, queue job ${pending}:\n`,
    );
  const head = git("rev-parse", "HEAD").stdout.trim();
  if (head !== sha)
    return {
      status: 2,
      said: `this checkout's HEAD is ${head.slice(0, 10) || "none"}, not ${sha.slice(0, 10)}: run it from a checkout of that head`,
    };
  if (git("status", "--porcelain").stdout.trim() !== "")
    return {
      status: 2,
      said: "this checkout has changes its head lacks (git status): commit them or set them aside",
    };
  git("fetch", "-q", "--no-tags", "origin", base);
  if (git("cat-file", "-e", `${base}^{commit}`).status !== 0)
    return {
      status: 2,
      said: `the base's commit ${base.slice(0, 10)} cannot be fetched from origin`,
    };
  // (recorded before it is waited for, so that a rerun after a stopped wait finds it too)
  const recorded = (job) => appendFileSync(jobs, `${key} ${job}\n`);
  const top = git("rev-parse", "--show-toplevel").stdout.trim();
  const merges = mergesAfter(git, sha, base) > 0;
  if (merges || !checkedHere(top, env, base)) {
    const submitted = await queuedCheck({ sha, base, from, merges, owner, cwd: top, env, signal });
    if (submitted.job !== undefined) {
      recorded(submitted.job);
      return waitFor(submitted.job, submitted.said);
    }
    if (merges || signal?.aborted) return submitted;
    say(`${firstLine(submitted.said)}: its quick check goes through check-changed's own route`);
  }
  const ran = await new Promise((settle) => {
    let said = "";
    // (without git's per-command configuration: turn.sh gives its command push.pushOption turn=NAME that way, and
    // focused-run refuses a run with a variable a queue job does not inherit, #6936's follow-up)
    const own = Object.entries(env).filter(
      ([name]) => !/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/u.test(name),
    );
    const child = spawn(process.execPath, ["tools/check-changed.mjs", "--quick", "--base", base], {
      cwd: top,
      env: { ...Object.fromEntries(own), FOCUSED_RUN_WITHIN: String(minutes * 60) },
      stdio: ["ignore", "pipe", "pipe"],
      signal,
    });
    child.stdout.setEncoding("utf8").on("data", (text) => (said += text));
    child.stderr.setEncoding("utf8").on("data", (text) => {
      said += text;
      for (const [, waits] of text.matchAll(STILL_WAITS)) say(`its quick check: ${waits}`);
    });
    child.on("error", (error) => settle({ status: 2, said: `${said}${error.message}\n` }));
    child.on("close", (status, killedBy) => {
      if (status === 0) appendFileSync(record, `${key}\n`);
      const judged = [0, 1, 3].includes(status);
      settle({
        status: judged ? status : 2,
        said,
        job: LEFT_QUEUED.exec(said)?.[1],
        ...(judged
          ? {}
          : { ended: killedBy === null ? `with exit ${status}` : `by the signal ${killedBy}` }),
      });
    });
  });
  if (ran.status !== 3 || ran.job === undefined) return ran;
  recorded(ran.job);
  // (focused-run leaves its job at 0.9 of its minutes: the rest is waited for here, #7677)
  return waitFor(ran.job, ran.said);
}

/**
 * Each of the forge's `pulls` with the `files` it changes, both names of a renamed one: git's, from the pull request's
 * merge base, in one run of it for all. The forge's own list took two requests or more for each, 17 s for 73.
 */
function changedByEach(pulls, { cwd, env }) {
  const git = (args, input = "") => {
    try {
      return execFileSync("git", args, {
        cwd,
        env,
        input,
        encoding: "utf8",
        maxBuffer: 1 << 30,
        stdio: "pipe",
      });
    } catch (error) {
      throw new ForgeError(`git ${args[0]}: ${String(error.stderr || error.message).trim()}`);
    }
  };
  const commits = [...new Set(pulls.flatMap((pull) => [pull.merge_base, pull.head.sha]))];
  const treesHere = () => {
    const names = commits.map((commit) => `${commit}^{tree}\n`).join("");
    const said = git(["cat-file", "--batch-check=%(objectname)"], names).split("\n");
    return new Map(commits.map((commit, at) => [commit, said[at]]));
  };
  let trees = treesHere();
  const missing = commits.filter((commit) => trees.get(commit).endsWith(" missing"));
  if (missing.length > 0) {
    git(["fetch", "-q", "--no-tags", "--no-write-fetch-head", "origin", ...missing]);
    trees = treesHere();
  }
  const pairOf = (pull) => `${trees.get(pull.merge_base)} ${trees.get(pull.head.sha)}`;
  const files = new Map(pulls.map((pull) => [pairOf(pull), []]));
  // (for each pair a line that names it, then its files' names, each ended by a NUL)
  let of;
  const pairs = [...files.keys()].map((pair) => `${pair}\n`).join("");
  for (let field of git(["diff-tree", "-r", "-z", "--name-only", "--stdin"], pairs).split("\0")) {
    for (let named; (named = /^([0-9a-f]+ [0-9a-f]+)\n/u.exec(field)) !== null;) {
      of = files.get(named[1]);
      field = field.slice(named[0].length);
    }
    if (field !== "") of.push(field);
  }
  return pulls.map((pull) => ({ pull, files: files.get(pairOf(pull)) }));
}

/** The line that `head`, just pushed to `pull`, has items on its reading list without an answer, or nothing. */
async function withoutAnswer(pull, head, { cwd, env, forge, fetch }, spawn) {
  try {
    const { answersOf, BEFORE, gitIn } = await import("../reading-list.mjs");
    if (pull.number <= BEFORE) return "";
    const command = `node tools/review-list.mjs --base origin/${pull.base.ref}\n`;
    const { base, refusal } = heldBase({ spawn }, `origin/${pull.base.ref}`);
    if (refusal !== undefined) return `reading list: not counted; for the reason: ${command}`;
    const change = { git: gitIn(cwd, env), base, head, number: pull.number };
    const { missing } = await answersOf({ ...change, forge, fetch });
    return missing === 0 ? "" : `reading list: ${missing} without an answer: ${command}`;
  } catch (error) {
    return `reading list: not counted: ${error.message.trim().split("\n")[0]}\n`;
  }
}

/** Calls `stop` with the name of a SIGTERM or SIGINT on `signals`, until the function it returns is called. */
function onStop(signals, stop) {
  const handlers = ["SIGTERM", "SIGINT"].map((name) => [name, () => stop(name)]);
  for (const [name, handler] of handlers) signals.on(name, handler);
  return () => {
    for (const [name, handler] of handlers) signals.off(name, handler);
  };
}

/**
 * What `ready`, `rerun` and `push` share: the quick check of a head, the CI turn it then needs, and the wait for the
 * head's check. Whether this command holds the turn, and under which name, is known here alone.
 */
function ciTurn(call) {
  const { number, values, sameCommand, env, cwd, request, stdout, stderr } = call;
  const { since, now, quickCheck, signals } = call;
  // (the name this command holds the turn under: NAME alone where turn.sh runs it so, turnName's once it took it)
  let turnAs = values.by;
  const turnRefusalNow = () => turnRefusal(env, number, values.by, turnAs, sameCommand);
  let holding = false;
  /** Reads whether this command holds the turn as it starts; throws when the turn cannot be read. */
  const readHeld = () => {
    holding = turnRefusalNow() === undefined && runsInTurnOf(env, values.by);
  };
  const heldAs = () => turnAs;
  // (the turn may have passed on while the forge was read)
  const turnLost = (when) => {
    let lost;
    try {
      lost = turnRefusalNow();
    } catch (error) {
      lost = `${error.message}\n`;
    }
    if (lost !== undefined) stderr.write(`#${number} ${when}\n${lost}`);
    return lost !== undefined;
  };
  // (a red check's next step, and a check still running's; CI's minutes: `waitMinutes`)
  const waitWithHint = async (head) => {
    const minutes = waitMinutes(CHECK_MINUTES, minutesLeft(since, now()));
    const goesOn =
      `its run goes on: wait for its end in a new command with ` +
      `${quote(ciWaitScript(env))} ${head}`;
    if (minutes < 1) {
      release();
      stderr.write(
        `#${number}: no minute of the command's ${BUDGET_MINUTES} left to wait for its check on ${head.slice(0, 10)}; the turn released; ${goesOn}\n`,
      );
      return 3;
    }
    const ended = await ciWait(env, [head, String(minutes)], stdout, stderr);
    const status = releaseAfterCheck(env, turnAs, ended, stderr);
    if (ended.status === 1)
      stdout.write(`what failed: node tools/issues/ci-failures.mjs '#${number}'\n`);
    if (status === 3)
      stdout.write(`#${number}: its check on ${head.slice(0, 10)} is not done; ${goesOn}\n`);
    return status;
  };
  function release() {
    releaseTurn(env, turnAs);
  }
  /** Who has the turn, for the line of a command that got none; nothing where it cannot be read. */
  function heldBy() {
    try {
      return ` (${turnOf(env).line})`;
    } catch {
      return "";
    }
  }
  /**
   * Whether the pull request's head or base differs from `seen`'s, the ones its quick check passed (`fresh`: the
   * pull request as the forge just gave it, else read now); a move releases the turn and says so (USAGE, ready).
   */
  const moved = async (seen, when, fresh) => {
    const pull = fresh ?? (await request("GET", `/pulls/${number}`));
    const pair = (item) => `${item?.head?.sha ?? "none"} against ${baseOf(item) || "none"}`;
    const branch = (item) => item?.base?.ref ?? "none";
    if (pair(pull) === pair(seen) && branch(pull) === branch(seen)) return false;
    release();
    stderr.write(
      `#${number} ${when}: its head or base moved after the quick check (${pair(seen)}, now ${pair(pull)}` +
        `${branch(pull) === branch(seen) ? "" : `; base ${branch(seen)}, now ${branch(pull)}`}); the turn released: ` +
        `${NEW_COMMAND}, which checks them\n`,
    );
    return true;
  };
  // The quick check of `sha` within `minutes`, its output printed where it fails: its exit status, 0 where it passed.
  const checked = async (sha, base, minutes) => {
    const stop = new AbortController();
    const unhear = onStop(signals, (name) => stop.abort(name));
    let result;
    try {
      result = await quickCheck({
        sha,
        base,
        owner: values.by,
        cwd,
        env,
        minutes,
        signal: stop.signal,
        say: (line) => stdout.write(`#${number}: ${line}\n`),
      });
    } finally {
      unhear();
    }
    if (stop.signal.aborted) {
      stderr.write(
        `#${number} unchanged: stopped by ${stop.signal.reason} during the quick check` +
          `${result.standing === undefined ? "" : `; ${result.standing}, goes on: this command again takes it up`}\n`,
      );
      return stop.signal.reason === "SIGINT" ? 130 : 143;
    }
    if (result.status === 0) {
      stdout.write(
        `#${number}: quick check on ${sha.slice(0, 10)}: ${firstLine(result.said.trim().split("\n").at(-1) ?? "")}\n`,
      );
      return 0;
    }
    const what =
      { 1: "fails the quick check", 3: `has no quick check ended in ${minutes} min` }[
        result.status
      ] ?? "cannot be checked";
    // (a check that `ended` without a verdict printed progress at least, which is no reason, #7713)
    const printed = result.said.trim() === "" ? "it printed nothing" : "what it printed is above";
    const reason =
      result.ended === undefined
        ? " (above)"
        : `: its quick check ended ${result.ended}, without a verdict; ${printed}`;
    // (a rerun for that tree and base waits for the job left queued, quickCheckOf)
    const rerun =
      result.standing === undefined
        ? NEW_COMMAND
        : `${result.standing}: ${NEW_COMMAND}, which waits for that job`;
    const next = {
      1: "",
      2: `; ${result.ended === undefined ? "once that is put right, " : ""}${rerun}`,
    };
    stderr.write(
      `${result.said.trimEnd()}\n#${number} unchanged: ${sha.slice(0, 10)} ${what}${reason}; ` +
        `${holding ? "it gives the CI turn back" : "it did not queue for the CI turn"}` +
        `${next[result.status] ?? `; ${rerun}`}\n`,
    );
    return result.status;
  };
  /**
   * Before the first write that needs the turn, for commit `sha` against `base`: undefined to go on holding the turn;
   * else the exit status (USAGE, ready). The quick check gets what the command's minutes leave beside the check's: all
   * CHECK_MINUTES of them while the turn is held, so that no one waits longer behind it than they must.
   */
  const gate = async (sha, base) => {
    const quickMinutes = (kept) => Math.floor(minutesLeft(since, now()) - kept);
    if (holding) {
      const minutes = quickMinutes(CHECK_MINUTES);
      if (minutes >= 1) {
        const status = await checked(sha, base, minutes);
        if (status !== 0) {
          release();
          return status;
        }
        if (minutesLeft(since, now()) >= CHECK_RESERVE) return undefined;
      }
      release();
      stderr.write(
        `#${number} unchanged: too few of the command's ${BUDGET_MINUTES} minutes left for the quick check and the check's ${CHECK_MINUTES}; the turn ` +
          `released: ${NEW_COMMAND}, as ${RUN} ${sameCommand} alone, which waits for the turn within them\n`,
      );
      return 3;
    }
    // (a minute each for the quick check and the turn, and one for the steps between)
    const quick = quickMinutes(CHECK_RESERVE + 2);
    if (quick < 1) {
      stderr.write(
        `#${number} unchanged: no minute of the command's ${BUDGET_MINUTES} left for the quick check and the turn beside its check's ${CHECK_RESERVE}: ${NEW_COMMAND}\n`,
      );
      return 3;
    }
    // (the check first: a place kept first in line would hold a freed turn while a head it refuses is checked, Q-421)
    const status = await checked(sha, base, quick);
    if (status !== 0) return status;
    const free = minutesLeft(since, now());
    const minutes = Math.floor(free - CHECK_RESERVE - 1);
    if (minutes < 1) {
      stderr.write(
        `#${number} unchanged: no minute left for the turn after the command's ${Math.ceil(BUDGET_MINUTES - free)} ` +
          `and its check's ${CHECK_RESERVE} of ${BUDGET_MINUTES}: ${NEW_COMMAND}\n`,
      );
      return 3;
    }
    const place = turnName(values.by, number);
    stdout.write(
      `#${number}: ${place} waits for the CI turn, at most ${minutes} min, then goes on holding it\n`,
    );
    const waited = await new Promise((settle) => {
      let said = "";
      // (no command after it: the turn is this process's, which turn.sh gives back once it ends)
      const child = spawn(turnScript(env), ["wait", place, String(minutes)], {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const unhear = onStop(signals, (name) => child.kill(name));
      child.stdout.setEncoding("utf8").on("data", (text) => stdout.write(text));
      child.stderr.setEncoding("utf8").on("data", (text) => {
        said += text;
        stderr.write(text);
      });
      const end = (status) => {
        unhear();
        // (turn.sh's end at its minutes, which keeps the place)
        if (status === 3 && said.includes(`${place} keeps its place`))
          stderr.write(
            `#${number} unchanged: no turn in ${minutes} min${heldBy()}: ${NEW_COMMAND}, within 15 minutes to keep the place\n`,
          );
        settle(status);
      };
      child.on("error", (error) => {
        stderr.write(`${turnScript(env)} wait: ${error.message}\n`);
        end(2);
      });
      child.on("close", (status, signal) => end(status ?? (signal === "SIGINT" ? 130 : 143)));
    });
    if (waited !== 0) return waited;
    holding = true;
    turnAs = place;
    return undefined;
  };
  return { readHeld, heldAs, turnLost, waitWithHint, moved, gate };
}

/** What a command that `error` ended says of it. */
const errorText = (error) => (error instanceof ForgeError ? error.message : error.stack);

/** Opens a draft (USAGE, open). */
async function runOpen({ values, body, request, listFiles, stdout }) {
  const pull = await request("POST", "/pulls", {
    title: `WIP: ${values.title.trim()}`,
    body,
    head: values.head,
    base: values.base ?? "main",
  });
  stdout.write(`#${pull.number} draft ${pull.html_url ?? ""}`.trim() + "\n");
  let limit;
  try {
    const held = roundsLimit(listFiles(pull.base?.sha, pull.head?.sha));
    limit =
      held?.rule ??
      "none from its files: tools/check/rounds-line.mjs gives them no level, so its route's rounds apply";
  } catch (error) {
    limit = `its files could not be listed: ${String(error.stderr || error.message).trim()}`;
  }
  stdout.write(`limit: ${limit}\n`);
  // (ready refuses such a body, before it waits for the turn: #6255 lost a turn, #6226 a CI run)
  if ((values.base ?? "main") === "main" && !hasRoundsLine(body))
    stdout.write(
      'note: its body has no "Rounds: N" line, which ready refuses: add it with edit before ready\n',
    );
  return 0;
}

/**
 * Why `pull`, whose base is not main, is not made ready: a stacked layer stays a draft, as the run that counts is the
 * integration pull request's, on what lands (docs/DEVELOPMENT-WORKFLOW.md#merge, point 3). It names its parent, an open
 * pull request heading the base branch in the base's repository (a fork's may head one of that name), and the two ways on.
 */
async function stackedRefusal(pull, { number, forge, fetch }) {
  const base = pull.base?.ref;
  const parents = (await openPulls(forge, fetch))
    .filter((each) => each.head?.ref === base && each.head?.repo_id === pull.base?.repo_id)
    .map((each) => `#${each.number}`);
  const retarget = `${RUN} retarget '#${number}' --base main`;
  if (parents.length === 0)
    return `#${number}'s base is ${base}, not main, nor an open pull request's branch: ${retarget}, then ready`;
  const parent = parents.join(", ");
  return (
    `#${number} is stacked on ${parent} (its base is ${base}): a stacked layer spends no CI of its own, as the ` +
    "run that counts is the integration pull request's, on what lands, so it stays a draft. Either, after " +
    `${parent} lands, ${retarget}, then ready; or land it with ${parent} in one list with ` +
    "node tools/issues/land-chain.mjs, which takes it as a draft"
  );
}

/** Makes a draft ready, or closes and reopens a ready one, and waits for its check (USAGE, ready and rerun). */
async function runReady(call) {
  const { command, number, values, request, listFiles, stdout, stderr } = call;
  const { gate, moved, turnLost, waitWithHint } = call.turn;
  const pull = await request("GET", `/pulls/${number}`);
  const draft = DRAFT_PREFIX.exec(pull.title)?.[0];
  // (a rerun refuses a draft, so its title stays)
  const title = readyTitle(pull.title);
  const refusal =
    (pull.merged
      ? `#${number} is merged: ${pull.title}`
      : command === "ready" && pull.state === "open" && draft === undefined
        ? `#${number} is no draft: ${pull.title}; new commits go up with push, a new check with rerun`
        : command === "rerun" && draft !== undefined
          ? `#${number} is a draft: ready makes it ready, which runs its check`
          : title.trim() === ""
            ? `#${number}'s title is only a draft prefix: give it one with edit first`
            : !/^[0-9a-f]{40}$/u.test(pull.head?.sha ?? "")
              ? `#${number}: the forge gives no head commit whose check to wait for`
              : pull.base?.ref === "main" && !hasRoundsLine(pull.body)
                ? `#${number}'s body has no "Rounds: N" line, which CI requires of a pull request into main ` +
                  "(tools/check/rounds-line.mjs): add it with edit first"
                : undefined) ??
    (command === "ready" && pull.base?.ref !== "main"
      ? await stackedRefusal(pull, call)
      : undefined);
  // (from git: the forge's file list names a moved file by its new path alone; an integration pull request's count
  // is the most of its changes', each held to its own files when assembled, as in CI's step)
  let unlisted;
  let over = null;
  if (
    refusal === undefined &&
    pull.base?.ref === "main" &&
    !(pull.head?.ref ?? "").startsWith("integration/")
  )
    try {
      over = roundsOverLimit(pull.body, listFiles(pull.base.sha, pull.head?.sha));
    } catch (error) {
      unlisted = `#${number}: its files could not be listed for the Rounds limit: ${String(error.stderr || error.message).trim()}.`;
    }
  if (refusal !== undefined || unlisted !== undefined) {
    stderr.write(`${refusal ?? unlisted}\n`);
    return 2;
  }
  if (over !== null) stdout.write(`${overLimitNotice(`#${number}`, over)}\n`);
  const gated = await gate(pull.head.sha, baseOf(pull));
  if (gated !== undefined) return gated;
  if (turnLost(`unchanged: the turn is not ${values.by}'s before the first write`)) return 2;
  if (await moved(pull, "unchanged")) return 3;
  // CI starts no run for an edited title, so the reopen starts the check. Closed first, a ready that stops
  // before its reopen leaves a closed pull request, which a ready run again reopens.
  if (pull.state === "open") {
    const closed = await request("PATCH", `/pulls/${number}`, { state: "closed" });
    stdout.write(`#${number} closed\n`);
    if (await moved(pull, "is closed", closed)) return 3;
  }
  try {
    if (title !== pull.title) {
      await request("PATCH", `/pulls/${number}`, { title });
      stdout.write(`#${number} title: ${title}\n`);
    }
    if (turnLost(`stays closed: the turn is not ${values.by}'s before its reopen`)) return 2;
    if (await moved(pull, "stays closed")) return 3;
    const reopened = await request("PATCH", `/pulls/${number}`, { state: "open" });
    // (the head the reopen ran its check on: a push to the closed pull request may have moved it)
    const head = /^[0-9a-f]{40}$/u.test(reopened?.head?.sha ?? "")
      ? reopened.head.sha
      : pull.head.sha;
    stdout.write(`#${number} reopened: its check runs; waiting for it on ${head}\n`);
    const checked = await waitWithHint(head);
    // (the step a builder misses at this moment: a turn ended without a registered wait is not woken)
    if (checked === 0 && command === "ready")
      stdout.write(
        `#${number}: after READY, wait with node tools/issues/pull-request.mjs landed '#${number}' as a background ` +
          "command registered to wake you (T3: t3_background_wait); a turn ended without it is not woken\n",
      );
    return checked;
  } catch (error) {
    stderr.write(`${errorText(error)}\n#${number} is closed: run ${command} again\n`);
    return 1;
  }
}

/** Changes the base (USAGE, retarget). */
async function runRetarget({ number, values, request, stdout, stderr }) {
  const pull = await request("GET", `/pulls/${number}`);
  const draft = DRAFT_PREFIX.exec(pull.title)?.[0];
  const from = pull.base?.ref;
  const refusal = pull.merged
    ? `#${number} is merged: ${pull.title}`
    : from === values.base
      ? `#${number}'s base is already ${from}`
      : undefined;
  if (refusal !== undefined) {
    stderr.write(`${refusal}\n`);
    return 2;
  }
  try {
    await request("GET", `/branches/${encodeURIComponent(values.base)}`);
  } catch (error) {
    if (!(error instanceof ForgeError && error.status === 404)) throw error;
    stderr.write(`#${number} unchanged: the forge has no branch ${values.base}\n`);
    return 2;
  }
  await request("PATCH", `/pulls/${number}`, { base: values.base });
  stdout.write(
    `#${number} base: ${from} to ${values.base}; no check runs for it: ` +
      `${draft === undefined ? `push, or rerun #${number}` : "a draft runs none until ready"}\n`,
  );
  return 0;
}

/** Pushes HEAD, for a ready pull request in the CI turn and with a wait for its check (USAGE, push). */
async function runPush(call) {
  const {
    number,
    values,
    sameCommand,
    env,
    cwd,
    forge,
    fetch,
    request,
    stdout,
    stderr,
    since,
    now,
  } = call;
  const { gate, moved, turnLost, waitWithHint, readHeld, heldAs } = call.turn;
  const pull = await request("GET", `/pulls/${number}`);
  const draft = DRAFT_PREFIX.exec(pull.title)?.[0];
  const branch = pull.head?.ref ?? "";
  const refusal = pull.merged
    ? `#${number} is merged: ${pull.title}`
    : branch === "" || /^refs\/pull\/\d+\/head$/u.test(branch)
      ? `#${number}'s branch is gone from the forge (its head is ${branch || "not named"})`
      : values["force-with-lease"] && !/^[0-9a-f]{40}$/u.test(pull.head?.sha ?? "")
        ? `#${number}: the forge gives no head commit to lease`
        : undefined;
  if (refusal !== undefined) {
    stderr.write(`${refusal}\n`);
    return 2;
  }
  // (a draft's check fails at once, and a closed pull request runs none)
  const ready = pull.state === "open" && draft === undefined;
  const git = (...args) => spawnSync("git", args, { cwd, env, encoding: "utf8" });
  // (pushed by its SHA, so that the push and the wait name one commit; read from the branch HEAD is on, as another
  // agent may switch a shared checkout in between)
  const onRef = git("symbolic-ref", "-q", "HEAD").stdout.trim();
  const on = onRef.replace(/^refs\/heads\//u, "");
  const found = git("rev-parse", "--verify", `${onRef || "HEAD"}^{commit}`);
  if (found.status !== 0) {
    stderr.write(`#${number} unchanged: no HEAD here: ${found.stderr.trim()}\n`);
    return 2;
  }
  const head = found.stdout.trim();
  const foreign = values["other-branch"]
    ? undefined
    : await foreignHead(git, pull, { on, head }, () => openPulls(forge, fetch));
  if (foreign !== undefined) {
    const folder = git("for-each-ref", "--format=%(worktreepath)", `refs/heads/${branch}`);
    const place = folder.stdout.trim();
    stderr.write(
      `#${number} unchanged: ${foreign}. Push from ${branch}'s checkout${place && ` (${place})`}; where this ` +
        `HEAD is meant for #${number}:\n  ${RUN} ${sameCommand} --other-branch\n`,
    );
    return 2;
  }
  if (ready) {
    const refusal = ciWaitRefusal(env);
    if (refusal !== undefined) {
      stderr.write(`#${number} unchanged: ${refusal}\n`);
      return 2;
    }
    // (a merge head's quick check runs from the forge, where only this push would put it: #6971)
    if (git("cat-file", "-e", `${baseOf(pull)}^{commit}`).status !== 0)
      git("fetch", "-q", "--no-tags", "origin", baseOf(pull));
    if (head !== pull.head.sha && mergesAfter(git, head, baseOf(pull)) > 0) {
      stderr.write(
        `#${number} unchanged: HEAD ${head.slice(0, 10)} has a merge commit after its merge base, so its quick ` +
          `check runs on the queue from the forge, where only this push would put it: make #${number} a draft, ` +
          `push, then ready:\n  ${RUN} edit '#${number}' --title ${quote(`WIP: ${pull.title}`)}\n` +
          `  ${RUN} ${sameCommand}\n  ${RUN} ready '#${number}' --by ${values.by}\n`,
      );
      return 2;
    }
    const place = turnName(values.by, number);
    let behind;
    try {
      readHeld();
      behind = turnHolder(env) === place;
    } catch (error) {
      stderr.write(`#${number} unchanged: ${error.message}\n`);
      return 2;
    }
    stdout.write(
      `#${number} is ready, so this push waits: for ` +
        `${behind ? `the check on ${pull.head.sha.slice(0, 10)}, which your own running command waits for (${place} holds the CI turn)` : "the CI turn"}` +
        `, then for the check on ${head.slice(0, 10)}, at most ${Math.floor(minutesLeft(since, now()))} min in ` +
        "all; run it in the background\n",
    );
    const gated = await gate(head, baseOf(pull));
    if (gated !== undefined) return gated;
    if (await moved(pull, "unchanged")) return 3;
  }
  if (ready && turnLost(`unchanged: the turn is not ${values.by}'s before the push`)) return 2;
  const lease = values["force-with-lease"]
    ? [`--force-with-lease=refs/heads/${branch}:${pull.head.sha}`]
    : [];
  const pushed = spawnSync(
    env.FORGE_GIT || "/opt/apps/forgejo/forge-git",
    ["push", "-o", `turn=${heldAs()}`, ...lease, "origin", `${head}:refs/heads/${branch}`],
    { cwd, encoding: "utf8", env },
  );
  stderr.write(`${pushed.stdout ?? ""}${pushed.stderr ?? ""}`);
  if (pushed.status !== 0) {
    stderr.write(
      `#${number}: the push failed: ${pushed.error?.message ?? `exit ${pushed.status}`}\n`,
    );
    return 1;
  }
  if (values["force-with-lease"] && head !== pull.head.sha) {
    const base = baseOf(pull);
    for (const sha of [base, pull.head.sha])
      if (sha !== "" && git("cat-file", "-e", `${sha}^{commit}`).status !== 0)
        git("fetch", "-q", "--no-tags", "origin", sha);
    const again = base === "" ? [] : linesBack({ cwd, env }, { base, old: pull.head.sha, head });
    if (again.length > 0)
      stdout.write(
        `#${number}: the accepted record holds lines again that commits up to ${pull.head.sha.slice(0, 10)} had ` +
          "taken out: its pages merge by union, which brings them back in a rebase commit by commit. Read the " +
          "entries around them, and take them out where they are this change's (each place they stand):\n" +
          again.map(({ page, line, text }) => `  ${page}:${line} ${text.slice(0, 100)}\n`).join(""),
      );
  }
  stdout.write(await withoutAnswer(pull, head, { cwd, env, forge, fetch }, (args) => git(...args)));
  if (!ready) {
    stdout.write(`#${number} pushed to ${branch}\n`);
    return 0;
  }
  stdout.write(`#${number} pushed to ${branch}: its check runs; waiting for it on ${head}\n`);
  return await waitWithHint(head);
}

/** Replaces the title, the body or both (USAGE, edit). */
async function runEdit({ number, values, body, request, stdout }) {
  const pull = await request("GET", `/pulls/${number}`);
  const draft = DRAFT_PREFIX.exec(pull.title)?.[0];
  const change = {};
  if (values.title !== undefined) {
    const prefix = draft ?? (DRAFT_PREFIX.test(values.title) ? "WIP: " : "");
    change.title = `${prefix}${readyTitle(values.title).trim()}`;
  }
  if (body !== undefined) change.body = body;
  await request("PATCH", `/pulls/${number}`, change);
  if (change.title !== undefined) stdout.write(`#${number} title: ${change.title}\n`);
  if (change.body !== undefined) stdout.write(`#${number} body replaced\n`);
  return 0;
}

/** Lists the comments and reviews (USAGE, comments). */
async function runComments({ number, forge, fetch, request, stdout }) {
  const pull = await request("GET", `/pulls/${number}`);
  // Forgejo lists an issue's comments in one reply, without pages.
  const comments = await request("GET", `/issues/${number}/comments`);
  if (!Array.isArray(comments))
    throw new ForgeError(`GET /issues/${number}/comments: the forge did not answer with a list`);
  const items = await commentsAndReviews(forge, fetch, number, comments, true);
  stdout.write(`#${number} ${pull.state}: ${pull.title}\n`);
  for (const { head, at, user, body: text } of items)
    stdout.write(
      `${head} ${at} ${user?.login ?? "?"}: ${firstLine(withoutToken(forge, text ?? ""))}\n`,
    );
  if (items.length > 0)
    stdout.write(
      `read one whole: node tools/issues/read-issue.mjs '#${number}' --id ID (a comment's number, or C in a review's "at #issuecomment-C")\n`,
    );
  return 0;
}

/** Waits until the pull request has landed or is closed (USAGE, landed). */
async function runLanded({ number, minutes, env, forge, fetch, stdout, stderr, now, sleep }) {
  const bound = now() + minutes * 60_000;
  // (each read is cut off at the bound, so a forge slow to answer does not take the wait past it)
  const boundedFetch = (url, init) =>
    fetch(url, { ...init, signal: AbortSignal.timeout(Math.max(1, bound - now())) });
  const read = async (path) => (await forgeRequest(forge, boundedFetch, "GET", path)).data;
  // Whether integration pull request `integration` merged holding commit `sha`, as integration.mjs lands it.
  const holds = async (integration, sha) => {
    try {
      if (!(await read(`/pulls/${integration}`))?.merged) return false;
      const commits = await forgeList(forge, boundedFetch, `/pulls/${integration}/commits`);
      return commits.some((commit) => commit?.sha === sha);
    } catch (error) {
      if (error instanceof ForgeError && error.status === 404) return false;
      throw error;
    }
  };
  // What became of it: "open", "closed" without landing, or the landed line (a "Landed in #M as <commit>" comment
  // naming a merged integration pull request that holds it). `last`: the last answer; a failed read is none. Ready
  // and rerun close and reopen it, so a close ends the wait at the second closed answer in a row (`closedAnswers`),
  // or at the bound after one unless reads failed for 5 minutes.
  let last = null;
  let closedAnswers = 0;
  const outcome = async () => {
    const pull = await read(`/pulls/${number}`);
    if (pull?.merged) return `merged as ${pull.merge_commit_sha}`;
    if (pull?.state === "open") return "open";
    if (pull?.state !== "closed")
      throw new ForgeError(`GET /pulls/${number}: the forge did not answer with a pull request`);
    const comments = await read(`/issues/${number}/comments`);
    if (!Array.isArray(comments))
      throw new ForgeError(`GET /issues/${number}/comments: the forge did not answer with a list`);
    for (const comment of comments.toReversed()) {
      const [, integration, sha] = LANDED_COMMENT.exec((comment?.body ?? "").trim()) ?? [];
      if (integration !== undefined && (await holds(integration, sha)))
        return `landed in #${integration} as ${sha}`;
    }
    return "closed";
  };
  let unreadSince = null;
  let unreadError = "";
  const events = pullEvents(env, number);
  try {
    for (;;) {
      const started = now();
      let found;
      try {
        found = await outcome();
        unreadSince = null;
      } catch (error) {
        if (!(error instanceof ForgeError) || error.status === 404) throw error;
        unreadSince ??= started;
        unreadError = error.message;
      }
      const unread = () => unreadSince !== null && now() - unreadSince >= LANDED_UNREAD_MS;
      if (unread()) {
        stderr.write(`#${number}: the forge could not be read for 5 minutes: ${unreadError}\n`);
        return 4;
      }
      if (found === "closed") {
        closedAnswers = last === "closed" ? closedAnswers + 1 : 1;
        last = found;
        if (closedAnswers >= 2) {
          stdout.write(`#${number} closed without landing\n`);
          return 1;
        }
      } else if (found === "open") last = found;
      else if (found !== undefined) {
        stdout.write(`#${number} ${found}\n`);
        return 0;
      }
      if (now() < bound) {
        const unreadLeft = unreadSince === null ? Infinity : unreadSince + LANDED_UNREAD_MS - now();
        // (a closed answer and a failed read are read again soon, whatever the forge tells)
        if (events?.listens() && last === "open" && unreadSince === null)
          await events.told(Math.max(0, Math.min(LANDED_LOOK_MS, bound - now())));
        else await sleep(Math.max(0, Math.min(LANDED_POLL_MS, bound - now(), unreadLeft)));
      }
      // (no read at the bound itself, which would be cut off before the forge could answer)
      if (now() >= bound) {
        if (unread() || last === null) {
          stderr.write(
            `#${number}: the forge could not be read ${unread() ? "for 5 minutes" : `to an answer in the ${minutes} min`}: ${unreadError}\n`,
          );
          return 4;
        }
        if (last === "closed") {
          stdout.write(`#${number} closed without landing\n`);
          return 1;
        }
        stdout.write(`#${number} still open after ${minutes} min: run the same command again\n`);
        return 3;
      }
    }
  } finally {
    events?.close();
  }
}

/** Lists the open pull requests that change one of `paths` (USAGE, touching). */
async function runTouching({ paths, env, cwd, forge, fetch, stdout }) {
  const listed = (file) =>
    paths.some((path) => file === path || file.startsWith(path.endsWith("/") ? path : `${path}/`));
  const shown = (text) => String(text).replace(/\r|\n/gu, (end) => (end === "\n" ? "\\n" : "\\r"));
  const lines = [];
  for (const { pull, files } of changedByEach(await openPulls(forge, fetch), { cwd, env })) {
    const shared = files.filter(listed);
    if (shared.length > 0)
      lines.push(
        `#${pull.number} ${shown(pull.head.ref)} "${shown(pull.title)}": ${shared.map(shown).join(", ")}\n`,
      );
  }
  stdout.write(lines.length === 0 ? "none\n" : lines.join(""));
  return 0;
}

/**
 * Runs the tool; returns its exit status. `readText(path)` reads a text file ("-": stdin); `listFiles(base, head)` a
 * pull request's own files, from git in `cwd`; `sleep(ms)`, `now()` and `started()` (`commandStart`) are the clocks;
 * `quickCheck` runs the quick check (`quickCheckOf`); SIGTERM or SIGINT on `signals` stops a check or a wait for the
 * turn.
 */
export async function run({
  argv,
  env,
  fetch,
  stdout: out,
  stderr: errors,
  readText,
  cwd = process.cwd(),
  listFiles = (base, head) => {
    execFileSync("git", ["fetch", "-q", "--no-tags", "origin", base, head], {
      cwd,
      env,
      stdio: "pipe",
    });
    return ownFiles(base, head, { cwd, env });
  },
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  started = commandStart,
  quickCheck = quickCheckOf,
  signals = process,
}) {
  const stdout = redactingOutput(out, env);
  const stderr = redactingOutput(errors, env);
  const since = started() ?? now();
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    }));
  } catch (error) {
    stderr.write(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    stdout.write(USAGE);
    return 0;
  }

  const [command, ...rest] = positionals;
  if (!Object.hasOwn(COMMANDS, command ?? "")) {
    stderr.write(`give a command: ${Object.keys(COMMANDS).join(", ")}\n${USAGE}`);
    return 2;
  }
  const refusals = [];
  const [required, optional, runs] = COMMANDS[command];
  const given = Object.keys(values).filter((name) => name !== "help");
  for (const name of required)
    if (values[name] === undefined) refusals.push(`${command} needs --${name}`);
  for (const name of given)
    if (!required.includes(name) && !optional.includes(name))
      refusals.push(`${command} takes no --${name}`);
  if (command === "edit" && given.length === 0) refusals.push("edit needs --title or --body-file");
  let number;
  if (command === "touching") {
    if (rest.length === 0) refusals.push("touching needs a PATH");
    for (const path of rest)
      if (!isRepositoryPath(path))
        refusals.push(`a PATH is a file or a folder from the repository's root; got "${path}"`);
  } else if (command === "open") {
    if (rest.length > 0) refusals.push(`open takes no number; got ${rest.join(" ")}`);
  } else {
    number = rest.length === 1 ? /^#?([1-9]\d*)$/u.exec(rest[0])?.[1] : undefined;
    if (number === undefined)
      refusals.push(
        `give one number as "#N" or "N"; got ${rest.map((p) => `"${p}"`).join(", ") || "none"}`,
      );
  }
  if (values.by !== undefined && !isHolderName(values.by))
    refusals.push(
      `--by is the caller's own name, a builder's its queue owner name, never none; got "${values.by}"`,
    );
  const minutes = values.minutes === undefined ? LANDED_MINUTES : Number(values.minutes);
  if (!/^[1-9]\d*$/u.test(values.minutes ?? "1") || minutes > LANDED_MINUTES)
    refusals.push(
      `--minutes is a whole number from 1 to ${LANDED_MINUTES}: a wait never passes ${LANDED_MINUTES} minutes; got "${values.minutes}"`,
    );
  if (values.title !== undefined) {
    if (command === "open" && DRAFT_PREFIX.test(values.title))
      refusals.push("give --title without WIP: or [WIP]: open makes a draft, ready removes it");
    else if (readyTitle(values.title).trim() === "" || /[\r\n]/u.test(values.title))
      refusals.push("--title is one non-empty line");
  }
  let body;
  if (values["body-file"] !== undefined) {
    try {
      body = readText(values["body-file"]);
      const refusal = textRefusal(body);
      if (refusal !== undefined) refusals.push(`--body-file: ${refusal}`);
    } catch (error) {
      refusals.push(`--body-file: ${error.message}`);
    }
  }
  if (refusals.length > 0) {
    stderr.write(`${refusals.join("\n")}\n`);
    return 2;
  }

  // (the line that queues for the turn runs this command again)
  const pushOptions = ["force-with-lease", "other-branch"].filter((name) => values[name]);
  const sameCommand = [`${command} '#${number}' --by ${values.by}`, ...pushOptions].join(" --");
  let forge;
  const request = async (method, path, data) =>
    (await forgeRequest(forge, fetch, method, path, data)).data;
  const call = {
    command,
    number,
    paths: rest,
    values,
    body,
    minutes,
    sameCommand,
    env,
    cwd,
    fetch,
    request,
    listFiles,
    stdout,
    stderr,
    since,
    now,
    sleep,
    quickCheck,
    signals,
  };
  const turn = ciTurn(call);
  // (here and not in runReady: a turn that cannot be read is said before a token that is missing)
  if (command === "ready" || command === "rerun") {
    try {
      turn.readHeld();
    } catch (error) {
      stderr.write(`${error.message}\n`);
      return 2;
    }
    const refusal = ciWaitRefusal(env);
    if (refusal !== undefined) {
      stderr.write(refusal);
      return 2;
    }
  }

  try {
    forge = forgeFromEnvironment(env);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  try {
    return await runs({ ...call, forge, turn });
  } catch (error) {
    stderr.write(`${errorText(error)}\n`);
    return command === "touching" ? 2 : 1;
  }
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    fetch: globalThis.fetch,
    stdout: process.stdout,
    stderr: process.stderr,
    readText: (path) => readFileSync(path === "-" ? 0 : path, "utf8"),
  });
