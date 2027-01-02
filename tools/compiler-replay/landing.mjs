// The landing replay of an integration list (`docs/DEVELOPMENT-WORKFLOW.md`, "Merge") for the landing builder: its
// submission, its reading against the changes' own replays, and the cleanup after the landing, or of a voided replay
// before it. Synopses in `tools/compiler-replay.mjs`; the folder (`--out`) keeps `landing-replay.json`, the record of
// each submission. Whether a change here keeps what `landing-read` says: `landing-compare`.
//
// `landing-submit`: `integration.mjs assemble LIST --local` builds the batch on main's tip, LIST's changes approved or not
// yet, as a builder's replay comes before the approval, and at the level campaign then, not landing, with the command
// that raises it once the landing is ordered printed last; refused (2) unless `sx-fill
// baseline-status <main> --capped` says complete (a store of either kind, #5829), or when the remote already has the
// prefix's branch: that replay is not voided. `submit --baseline` reads its checkout's
// `tests/families/`, which must be the batch's: where this checkout's is not (`familiesDiffer`), it makes a checkout of
// the batch beside this one, `replay-<prefix>`, installs it and submits from there, `--dry` too (#7079, #7451); one
// that is there with other files than the batch's is refused (2) and left as it is. The
// prefix is LIST's branch without `integration/` and main's first 10 digits, then `.2`, `.3` … where a voided replay on
// the same main had it (`usedBy`), so that every part of this one has a name of its own (a glob `<prefix>-*` holds none
// of `<prefix>.2-*`); a `--campaign` that was used is refused, as is any name while the queue is unread (2, nothing
// pushed). It pushes the batch as `replay/<prefix>`, a branch it creates, then queues `submit <main> <batch> --baseline
// --store --capped --github` (capped: up to 256, none of copies' heap shards nor of the runs
// `tests/families/daily-runs.json` names; the daily full run on main runs the rest, `docs/testing/`; `--github`: the
// areas on GitHub's runners where `sx-fill` takes them, which it prints) under the prefix and, with `--packages`,
// `evidence <main> <batch> --areas ""` under
// `<prefix>-evidence`, every job of both at the queue's level landing (#7818), as `--dry` shows (`printDry`). Its first
// line, before it builds the batch, names those folders and says whether the current set of the converted Teases is
// among them (`current-set.mjs`, #9671); a folder that is missing or holds no package is refused there (2). A step
// that fails while `sx-job status` lists no job of `<prefix>-*`
// records nothing: the branch it created is deleted again (logged as `landing-cleanup` logs), so the prefix can be
// submitted again; one that fails with a job queued, or the queue unread, stays recorded. The last line names what was
// not queued and how to begin again; of a whole submission, who makes the head's side of the areas, as `submit` says.
// LIST gets "adopt" `<prefix>-*` and its last change "replayed" `<batch>`; every other field stays. It waits for
// nothing: it prints the `sx-job wait` to run in the background, bound by `--max 55m`, the queue's most for one wait,
// which a landing replay can take whole (#7079); on NOT ENDED (exit 3) the same wait runs again in a new background
// command, since one command's waits share those 55 minutes. Run it as a background command itself: with the packages
// it can take over ten minutes, a foreground command's limit (#8680). `--dry`: submit's and evidence's `--dry`, nothing
// pushed or recorded.
//
// `landing-read`: refused (3) while a job of the last submission has not ended. Collects it, and each `--ledger` (a
// change's own replay, collected again, or its saved `collect --json`) and `--packages-ledger` (`evidence-report`'s)
// the same way, into the folder, and writes `reading.txt`, which it prints, and `reading.json`, the files of another
// replay's earlier reading moved to a folder of its prefix there; its second line names a
// capped replay's cap, the shards it ran none of and how many runs the daily comparison on main owes it (`cappedText`),
// then a line for each of those runs' rows, by generator, size and check (`dailyLines`, #7282), and a line where a
// change raises the plan's version, which no comparison counts (`planVersionText`, #8593). Then stand the submission's
// line of its package folders, dated, with the current set where that is another one now (`packagesSaid`), and how many
// packages gave no plan on both trees, by why (`planless`): a set gone blind shows there and in no difference (#9671).
// A change given a
// `--ledger` of `<owner>/<prefix>` and no `--packages-ledger` has its packages read from that prefix too (#5291);
// one given a `--packages-ledger` of `<owner>/<prefix>` and no `--ledger` has its set read from that prefix as a ledger
// for the set alone, as the `evidence` command queues both there (#7801): only where that run's evidence report finds
// its set whole (`setNotRun`). Where the other part cannot be read, or the one given is a saved file, the first line says
// which part no ledger was read for, and why.
// Where the batch changes the replay's tools and this checkout has them otherwise, the next line says so and names the
// batch's checkout to read from: this one's may call records of the batch's form malformed (`otherTools`, #8672).
// Without `CASES_JSON` it reads the cases file the submission recorded, checked by its digest. The remainder comes
// first: what no ledger can hold (a changed cases digest, a failed job, a part run short, a run's exceptions,
// unanswered, uncompared or uncharged sources, sources cut by memory on both sides (#5561), each unparsed one but those
// this checkout's generators of its area name (`meantUnparsed`, a note), stalls, unread records or facts, a source a tree threw on or failed or skipped in its
// facts, or whose base tree was not made, an aside row apart, packages evidence not whole), each differing source no ledger
// names, by part, class and what differs, one a ledger names under another class, a set source with a part apart in a
// mode where no ledger has that part apart (`unrecorded`: a plan where each has the questions), each package line no
// packages ledger names, and, where the batch differs in anything, held or not, each change given no ledger (one with
// `--notes` alone too: no step reads that file); where it differs in nothing, no ledger is owed, and the reading says of
// such a change that none was found, and in what (#9851). A change named with `--no-difference '#N'` is expected to
// change nothing, so it has none (#9656; refused beside a ledger of its own). Where every such difference is held, the
// reading says of it that none was found, and in what; else it names what no ledger holds, and that this change expected
// none. A source is its part and place (`rowPlace`): identities only,
// never source text. What differs is the set's `setDifference`, an area's first differing part (`apartIn`); where an
// answer no ledger holds does, or a base tree was not made, or the facts step's time was up before a source (which the
// remainder counts apart from those that failed, and says which `apart` leaves out, #9638), it prints the `apart` command, which shows both trees' (#8680), and with
// `--by-change` the change where each moves; where a package line stands, the `apart-packages` command (#9506). Below the remainder stand the errors and warnings that the packages' report
// counts, the file of their places and the command that tells the changes apart (`told.mjs`, Q-833). Of several
// ledgers, a class names the first in LIST's order whose replay has each source apart at all ("first apart at"): the
// layer to look at, not a claim that it holds this difference; a source in no ledger has no layer on record. A
// source `<name>@<n>` no ledger names is held, as a note, by one whose largest size under n of the same generator and
// name, in its part, is in the same class: a builder's replay runs sizes up to 256 unless `--full-sizes`, a landing
// replay before #5829 every size (#5429). A ledger's area place recorded before its generator was renamed is read under its id, as
// `tests/families/renamed.json` maps it (`verifiedRenames`; a map that is no closed set is refused, exit 2; #5556).
// A job that failed is in the remainder unless another attempt of its shard stands (`rerun-shard`, read by `collect`),
// which a note names. A shard whose standing attempt failed, or with none standing, gets one `rerun-shard` command, of
// that attempt or else its last, so that `collect` can read the shard once that rerun stands. The safety net that
// leaves a landing shard's source uncharged on a loaded worker, twice where the runner ran it once more (#5429), cannot
// be widened there (`run.mjs --store` runs at the runner's defaults) nor its shard moved (the base baseline's PLAN
// shards it), so the rerun is the way (#5291). The cases the replay's plan leaves out of a store (`leftOut`), which
// its head ran none of, are named apart as not compared by this landing (#5561).
// Exit 0 with no remainder, 1 with one.
//
// `landing-cleanup`: once main holds the commit the last change's "Landed in #M as <commit>" names, deletes on the
// forge each recorded replay branch at its batch with no open pull request on it, after bundling what main lacks into
// LANDING_SALVAGE (~/work/salvage), and removes the checkout `landing-submit` made for it, where it holds the batch's
// files alone;
// and in the clone `integration.mjs cleanup` names (LANDING_CLONE) each change's
// branch it leaves, at the landed head, while refs/pull/N/head holds that head and no worktree is on it. Deletions are
// logged as `integration.mjs` logs its own. Each item is done, already, left (why) or failed; then the landed commit
// and its `sx-fill key`. With `--voided <prefix>`, each a recorded replay that is voided (its list assembled again on a
// newer main) or whose submit failed, it needs no landing and does the replay's own steps for those replays alone,
// and nothing for the other replays or the clone, and first cancels those replays' jobs that have not started;
// without it, before the landing, it refuses. Exit 1 when an item
// failed. `--dry`: what it would do. It needs no `CASES_JSON`.
//
// Exit 2: a usage error or a refusal.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DRY_COUNTS, ENDED, ROOT, Usage, casesFile, usage } from "./common.mjs";
import { cappedText, dailyLines } from "./collect.mjs";
import { currentSet, packageFolders, packagesLine, packagesSaid } from "./current-set.mjs";
import { PACKAGES_LACK, foldedModes, planless } from "./evidence-report.mjs";
import { manifestPath } from "./evidence-inputs.mjs";
import { jobsOf, resultsOf } from "./results.mjs";
import { familiesDiffer } from "./submit.mjs";
import { toldLines } from "./told.mjs";
import {
  generatorFolders,
  generatorsOf,
  placeOf,
  renamedPlace,
  verifiedRenames,
} from "../../tests/families/sources.mjs";
import { LANDED_COMMENT, forgeFromEnvironment, forgeRequest, openPulls } from "../issues/forge.mjs";
import { cleanupPlaces, logDeleted, sxFill, worktreesOf } from "../issues/landing-steps.mjs";

const REPLAY = path.join(ROOT, "tools", "compiler-replay.mjs");
const INTEGRATION = path.join(ROOT, "tools", "issues", "integration.mjs");
const RECORD = "landing-replay.json";
/** The printed wait's bound, the queue's most for one wait (`sx-job --help`, `sx-job wait`). */
const WAIT_MAX = "55m";
/**
 * The wait for a landing replay's jobs, to their last (Q-778): a comparison job that finds a difference ends 1, and
 * without `--remaining 0` the wait ends some minutes after the first. One that broke does not end it either: a job of
 * several shards ends 1 for that as well, and `landing-read` names it, with its rerun, once all have ended.
 */
const waitFor = (owner, { prefix, level }) =>
  `sx-job wait --owner ${owner} --campaign '${prefix}-*'${level === "campaign" ? "" : " --passive"} --remaining 0 --max ${WAIT_MAX}`;
/** A group of the reading that `some` lists names this many identities at most, and its count; unparsed ones all. */
const SHOWN = 12;

/** The processes, forge and output a step uses: tests replace them. */
function context(env = process.env) {
  return {
    env,
    cwd: process.cwd(),
    root: ROOT,
    families: path.join(ROOT, "tests", "families"),
    out: process.stdout,
    fetch: globalThis.fetch,
    run: (command, args, runEnv = env) =>
      spawnSync(command, args, { env: runEnv, encoding: "utf8", maxBuffer: 1 << 28 }),
  };
}

const node = (ctx, script, args) => ctx.run(process.execPath, [script, ...args], ctx.env);

function git(ctx, args) {
  const ran = ctx.run("git", ["-C", ctx.cwd, ...args]);
  if (ran.status !== 0)
    throw new Error(`git ${args[0]}: ${(ran.stderr || ran.error?.message || "").trim()}`);
  return ran.stdout.trim();
}

const ancestor = (ctx, commit, of) =>
  ctx.run("git", ["-C", ctx.cwd, "merge-base", "--is-ancestor", commit, of]).status === 0;

/** What the worktree `checkout` holds beside the files of `batch`, as "has …" or "is …", or undefined. */
function otherThan(ctx, checkout, batch) {
  const at = { ...ctx, cwd: checkout };
  if (git(at, ["status", "--porcelain"]) !== "") return "has changed or new files";
  const [here, tree] = ["HEAD", batch].map((of) => git(at, ["rev-parse", `${of}^{tree}`]));
  return here === tree ? undefined : `is at other files than the batch ${batch}`;
}

/** The SHA `ref` has on `remote`, or undefined. */
const remoteAt = (ctx, remote, ref) =>
  git(ctx, ["ls-remote", remote, ref])
    .split("\n")
    .find((line) => line.endsWith(`\t${ref}`))
    ?.split("\t")[0];

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Usage(`${what} ${file}: ${error.message}`);
  }
}

function readList(file) {
  const list = readJson(file, "LIST");
  if (typeof list?.branch !== "string" || !Array.isArray(list.changes) || list.changes.length === 0)
    throw new Usage(`LIST ${file}: no "branch" or no "changes"`);
  return list;
}

const recordFile = (folder) => path.join(folder, RECORD);

function readRecord(folder) {
  const record = readJson(recordFile(folder), "no landing replay recorded:");
  if (!Array.isArray(record.replays) || record.replays.length === 0)
    throw new Usage(`${recordFile(folder)} records no replay`);
  return record;
}

const digestOf = (file) => {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch (error) {
    throw new Usage(`CASES_JSON ${file}: ${error.message}`);
  }
};

const lastLines = (text, n = 3) => text.trim().split("\n").slice(-n).join("\n");

/** `submit`'s line that says who makes the head's side of the areas, GitHub or our workers, and why, in one or none. */
const areasIn = (said) =>
  (said.match(/^areas: .*(?:\n {4}.*)*/mu) ?? []).map((text) => text.replace(/\n +/gu, "; "));

/** A step's last lines, below its lines of the areas and of a dry run's job counts where they leave them out. */
function toldBy(said) {
  const last = lastLines(said).split("\n");
  const counts = said.split("\n").filter((line) => line.startsWith(DRY_COUNTS));
  const told = [...areasIn(said), ...counts].filter((line) => !last.includes(line));
  return [...told, ...last].join("\n");
}

function forgeOf(env) {
  try {
    return forgeFromEnvironment(env);
  } catch (error) {
    throw new Usage(error.message);
  }
}

/** How many jobs of `<prefix>-*` `sx-job status` lists, ended ones too: a `Usage` where its list cannot be read. */
function jobsNamed(ctx, prefix) {
  const status = ctx.run(ctx.env.SX_JOB || "sx-job", [
    "status",
    "--campaign",
    `${prefix}-*`,
    "--json",
    "--fields",
    "id",
  ]);
  try {
    const jobs = JSON.parse(status.stdout);
    if (Array.isArray(jobs)) return jobs.length;
  } catch {
    // (no list: below)
  }
  const why =
    status.error?.message ?? (lastLines(status.stderr ?? "") || `exit ${status.status}, no list`);
  throw new Usage(`the queue's jobs of ${prefix}-* cannot be read, nothing done: ${why}`);
}

/** Whether `sx-job status` lists no job of `<prefix>-*`: false where its list cannot be read. */
function queuedNone(ctx, prefix) {
  try {
    return jobsNamed(ctx, prefix) === 0;
  } catch {
    return false;
  }
}

/**
 * What of an earlier replay holds the name `prefix`, its branch aside: undefined where nothing does. It stops where the
 * queue cannot be read, before anything is pushed.
 */
function usedBy(ctx, record, file, prefix) {
  const evidence = manifestPath(`${prefix}-evidence`);
  if (record.replays.some((replay) => replay.prefix === prefix)) return file;
  if (existsSync(evidence)) return evidence;
  return jobsNamed(ctx, prefix) > 0 ? "the queue" : undefined;
}

/** `branch sha` added to the deletion log `log`: undefined, or why it was not. */
function unlogged(log, branch, sha) {
  try {
    logDeleted(log, branch, sha);
    return undefined;
  } catch (error) {
    return `${branch} ${sha} not logged in ${log}: ${error.message}`;
  }
}

/** `branch` deleted on `remote` while its tip is `tip`, throwing where git refuses, then logged: `unlogged`'s answer. */
function deleteBranch(ctx, remote, branch, tip, log) {
  git(ctx, [
    "push",
    "-q",
    `--force-with-lease=refs/heads/${branch}:${tip}`,
    remote,
    `:refs/heads/${branch}`,
  ]);
  return unlogged(log, branch, tip);
}

export function landingSubmit({ positional: [list], options }, ctx = context()) {
  if (list === undefined || options.owner === undefined || options.out === undefined)
    throw usage("landing-submit");
  const cases = casesFile(ctx.env);
  const digest = digestOf(cases);
  const listed = readList(list);
  const remote = options.remote ?? "origin";
  const dry = options.dry === true;
  const file = recordFile(options.out);
  const record = existsSync(file)
    ? readRecord(options.out)
    : { list: path.resolve(list), owner: options.owner, remote, replays: [] };
  if (record.list !== path.resolve(list) || record.owner !== options.owner)
    throw new Usage(
      `${file} records list ${record.list} under owner ${record.owner}: use another --out`,
    );
  const packages = packageFolders("landing-submit", options.packages, ctx.env);
  const said = packagesLine(packages, ctx.env);
  const { folder: current = null } = currentSet(ctx.env);
  ctx.out.write(`${said}\n`);

  const assembled = node(ctx, INTEGRATION, ["assemble", list, "--local", "--remote", remote]);
  const built = /^([0-9a-f]{40}) on main ([0-9a-f]{40}),/u.exec(assembled.stdout ?? "");
  if (assembled.status !== 0 || built === null) {
    ctx.out.write(`${assembled.stdout ?? ""}${assembled.stderr ?? ""}`);
    ctx.out.write("stopped: assemble --local built no batch\n");
    return assembled.status === 2 ? 2 : 1;
  }
  const [, batch, main] = built;
  ctx.out.write(`batch ${batch} on main ${main}\n`);
  const stored = sxFill(ctx.env, ["baseline-status", main, "--capped"]);
  if (stored.status !== 0 || !/: complete\b/u.test(stored.said.split("\n").at(-1))) {
    ctx.out.write(
      `refused: main's stored baseline is not complete:\n    ${stored.said}\n` +
        `wait for it with this one command, then run landing-submit again: sx-fill wait ${main} --capped\n`,
    );
    return 2;
  }
  const first = `${listed.branch.replace(/^integration\//u, "").replaceAll("/", "-")}-${main.slice(0, 10)}`;
  // (a failed step deletes only a branch this run created)
  const tipOf = (name) => remoteAt(ctx, remote, `refs/heads/replay/${name}`);
  const voided = (name) =>
    tipOf(name) === undefined && usedBy(ctx, record, file, name) !== undefined;
  let prefix = options.campaign ?? first;
  for (let run = 2; options.campaign === undefined && voided(prefix); run += 1) {
    ctx.out.write(`${prefix} was a voided replay's\n`);
    prefix = `${first}.${run}`;
  }
  const there = tipOf(prefix);
  // (a glob `<prefix>-*` would take the jobs of a name that begins with it)
  const other = `another --campaign that does not begin with ${prefix}-`;
  if (there !== undefined) {
    ctx.out.write(
      `refused: ${remote} already has replay/${prefix} at ${there}: void that replay with landing-cleanup ` +
        `<the folder that recorded it> --voided ${prefix} and run this again, or name ${other}\n`,
    );
    return 2;
  }
  const used = usedBy(ctx, record, file, prefix);
  if (used !== undefined) {
    ctx.out.write(
      `refused: ${used} holds a replay ${prefix} already: leave --campaign out for a free name, or name ${other}\n`,
    );
    return 2;
  }
  for (const beside of record.replays)
    if (beside.main === main && tipOf(beside.prefix) !== undefined)
      ctx.out.write(
        `NOTE: ${beside.prefix}, on this main too, is not voided and goes on beside this one; to end it: ` +
          `landing-cleanup ${options.out} --voided ${beside.prefix}\n`,
      );
  const differs = familiesDiffer(batch, ctx.root);
  let tool = REPLAY;
  let checkout;
  if (differs !== undefined) {
    checkout = path.join(path.dirname(path.resolve(ctx.root)), `replay-${prefix}`);
    ctx.out.write(
      `this checkout's tests/families/ is not the batch's (${differs}): submitting from ${checkout}, a checkout of ` +
        "the batch, which landing-cleanup removes\n",
    );
    if (!existsSync(checkout)) git(ctx, ["worktree", "add", "-q", "--detach", checkout, batch]);
    const holds = otherThan(ctx, checkout, batch);
    if (holds !== undefined) {
      ctx.out.write(
        `refused: ${checkout} ${holds}, nothing pushed: keep what you need of it, remove it with git worktree ` +
          `remove ${checkout}, and run this again\n`,
      );
      return 2;
    }
    const installed = ctx.run("install-worktree", [checkout]);
    if (installed.status !== 0) {
      const why = installed.error?.message ?? lastLines(`${installed.stdout}${installed.stderr}`);
      ctx.out.write(`stopped: install-worktree ${checkout} failed, nothing pushed:\n${why}\n`);
      return 1;
    }
    tool = path.join(checkout, "tools", "compiler-replay.mjs");
  }
  // (a replay before an approval leaves the queue's level landing, one owner's at a time, to those that land)
  const level = listed.changes.every(({ approval }) => approval !== undefined)
    ? "landing"
    : "campaign";
  const replay = {
    main,
    batch,
    prefix,
    level,
    evidence: packages.length === 0 ? null : `${prefix}-evidence`,
    packages: { folders: packages, said, current },
    branch: `replay/${prefix}`,
    cases,
    digest,
    at: new Date().toISOString(),
    ...(checkout === undefined ? {} : { checkout }),
  };
  // (the log of a branch a failed step deletes again; `assemble` above needs the forge's settings too)
  const log = dry ? undefined : cleanupPlaces(ctx.env, forgeOf(ctx.env).repository).log;
  if (dry) ctx.out.write(`would push ${replay.branch} at ${batch}\n`);
  else {
    git(ctx, [
      "push",
      "-q",
      `--force-with-lease=refs/heads/${replay.branch}:`,
      remote,
      `${batch}:refs/heads/${replay.branch}`,
    ]);
    record.replays.push(replay);
    mkdirSync(options.out, { recursive: true });
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
    ctx.out.write(`pushed ${replay.branch}; recorded in ${file}\n`);
  }
  const queue = [
    [
      "submit",
      [
        "submit",
        main,
        batch,
        "--owner",
        options.owner,
        "--campaign",
        prefix,
        "--baseline",
        "--store",
        "--capped",
        "--github",
        "--priority",
        level,
      ],
    ],
    ...(replay.evidence === null
      ? []
      : [
          [
            "evidence",
            [
              "evidence",
              main,
              batch,
              "--owner",
              options.owner,
              "--campaign",
              replay.evidence,
              "--areas",
              "",
              "--two-trees",
              "--priority",
              level,
              ...packages.flatMap((folder) => ["--packages", folder]),
            ],
          ],
        ]),
  ];
  let areas = [];
  for (const [at, [step, args]] of queue.entries()) {
    const ran = node(ctx, tool, [...args, ...(dry ? ["--dry"] : [])]);
    const said = `${ran.stdout ?? ""}${ran.stderr ?? ""}`;
    if (!dry) writeFileSync(path.join(options.out, `${prefix}-${step}.txt`), said);
    ctx.out.write(`${step} exit ${ran.status}:\n${toldBy(said)}\n`);
    if (step === "submit") areas = areasIn(said);
    if (ran.status !== 0) {
      const stays = !dry && !unrecord(ctx, { remote, file, record, replay, log });
      const lacking = queue.slice(at).map(([name]) => name);
      const again = options.campaign === undefined ? "" : " without --campaign";
      ctx.out.write(
        `FAILED at ${step} (exit ${ran.status}, above): ${lacking.join(" and ")} not queued whole, LIST unchanged` +
          `${stays ? `; to begin again: landing-cleanup ${options.out} --voided ${prefix}, then landing-submit${again}` : ""}\n`,
      );
      return ran.status === 2 ? 2 : 1;
    }
  }
  if (dry) {
    ctx.out.write(
      `would set LIST's "adopt" to ${prefix}-* and its last change's "replayed" to ${batch}\n`,
    );
    return 0;
  }
  // (read again, so that a field another tool added meanwhile stays)
  const raw = readList(list);
  raw.adopt = `${prefix}-*`;
  raw.changes.at(-1).replayed = batch;
  writeFileSync(list, `${JSON.stringify(raw, null, 2)}\n`);
  ctx.out.write(
    `LIST: "adopt" ${raw.adopt}, #${raw.changes.at(-1).pull}'s "replayed" ${batch}\n` +
      `wait, as a background command with a timeout over an hour: ${waitFor(options.owner, replay)}\n` +
      `  (on NOT ENDED, exit 3: start the same wait as a new background command)\n` +
      (level === "landing"
        ? "the landing's other runs (the smoke, the frozen survey) go before others only when raised: sx-job priority " +
          `now --for landing --owner ${options.owner} --campaign <each one's>\n`
        : "it waits at the level campaign; once the landing is ordered: sx-job priority landing " +
          `--owner ${options.owner} --campaign '${prefix}-*'\n`) +
      areas.map((line) => `${line}\n`).join(""),
  );
  return 0;
}

/**
 * A failed submission's undoing, where the queue holds none of its jobs: its branch deleted, then its record. Whether it
 * was undone.
 */
function unrecord(ctx, { remote, file, record, replay, log }) {
  if (!queuedNone(ctx, replay.prefix)) {
    ctx.out.write(
      `${replay.prefix} stays recorded: the queue lists jobs of ${replay.prefix}-* or cannot be read\n`,
    );
    return false;
  }
  let missed;
  try {
    missed = deleteBranch(ctx, remote, replay.branch, replay.batch, log);
  } catch (error) {
    ctx.out.write(
      `${replay.prefix} stays recorded: ${replay.branch} not deleted: ${error.message}\n`,
    );
    return false;
  }
  record.replays = record.replays.filter((r) => r !== replay);
  if (record.replays.length === 0) rmSync(file);
  else writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  ctx.out.write(
    `nothing queued: ${replay.branch} deleted on the forge, nothing recorded; ${replay.prefix} can be submitted again\n`,
  );
  if (missed !== undefined) ctx.out.write(`failed: ${missed}\n`);
  return true;
}

/** `'#N'=VALUE` options as a map from N; a number not in `changes` is a usage error. */
function byChange(values = [], option, changes) {
  const map = new Map();
  for (const value of values) {
    const match = /^#?([1-9]\d*)=(.+)$/u.exec(value);
    if (match === null) throw new Usage(`--${option} takes '#N'=VALUE, not ${value}`);
    const pull = Number(match[1]);
    if (!changes.includes(pull)) throw new Usage(`--${option} #${pull}: LIST holds no such change`);
    map.set(pull, match[2]);
  }
  return map;
}

/** The changes that `--no-difference '#N'` names; one not in `changes`, or with a ledger in `given`, is a usage error. */
function unchanging(values = [], changes, given) {
  return values.map((value) => {
    const pull = Number(/^#?([1-9]\d*)$/u.exec(value)?.[1] ?? Number.NaN);
    if (Number.isNaN(pull)) throw new Usage(`--no-difference takes '#N', not ${value}`);
    if (!changes.includes(pull))
      throw new Usage(`--no-difference #${pull}: LIST holds no such change`);
    if (given.some((map) => map.has(pull)))
      throw new Usage(`--no-difference #${pull}: it has a ledger, which says what it changes`);
    return pull;
  });
}

/**
 * A report read from a saved JSON file, or collected again by `step` from `<owner>/<prefix>` into `into`: only a report
 * that run wrote, ending 0, 1 or 3 (a report's own exits), never one an earlier run left there.
 */
function reportOf(ctx, step, source, into) {
  if (source.endsWith(".json")) return readJson(source, "the report");
  const match = /^([^/]+)\/(.+)$/u.exec(source);
  if (match === null) throw new Usage(`${source}: give <owner>/<prefix> or a .json report`);
  rmSync(into, { force: true });
  const ran = node(ctx, REPLAY, [step, match[2], "--owner", match[1], "--json", into]);
  if (![0, 1, 3].includes(ran.status) || !existsSync(into))
    throw new Usage(
      `${step} ${source} exit ${ran.status}, ${existsSync(into) ? "" : "no report; "}` +
        lastLines(`${ran.stdout ?? ""}${ran.stderr ?? ""}`),
    );
  return readJson(into, "the report");
}

/** Moves the files of an earlier reading of another replay than `prefix` from `folder` to a folder of its prefix there. */
function keepEarlier(folder, prefix) {
  const at = (name, ...into) => path.join(folder, ...into, name);
  if (!existsSync(at("reading.txt"))) return;
  const earlier = /^Landing replay (\S+):/u.exec(readFileSync(at("reading.txt"), "utf8"))?.[1];
  if (earlier === undefined || earlier === prefix) return;
  let into = earlier;
  for (let n = 2; existsSync(path.join(folder, into)); n += 1) into = `${earlier}-${n}`;
  mkdirSync(path.join(folder, into));
  for (const name of [
    "collect.json",
    "evidence-report.json",
    "evidence-report.messages.txt",
    "reading.json",
    "reading.txt",
  ])
    if (existsSync(at(name))) renameSync(at(name), at(name, into));
}

export async function landingRead({ positional: [folder], options }, given = context()) {
  if (folder === undefined) throw usage("landing-read");
  const record = readRecord(folder);
  const replay = record.replays.at(-1);
  // (the cases file the submission recorded, where none is given: its digest is checked below all the same)
  const ctx = given.env.CASES_JSON
    ? given
    : { ...given, env: { ...given.env, CASES_JSON: replay.cases } };
  const changes = readList(record.list).changes.map(({ pull }) => pull);
  const ledgers = byChange(options.ledger, "ledger", changes);
  const packageLedgers = byChange(options["packages-ledger"], "packages-ledger", changes);
  const notes = byChange(options.notes, "notes", changes);
  const same = unchanging(options["no-difference"], changes, [ledgers, packageLedgers]);
  const digest = digestOf(casesFile(ctx.env));
  let renamed;
  try {
    renamed = await verifiedRenames(ctx.families ?? path.join(ROOT, "tests", "families"));
  } catch (error) {
    throw new Usage(error.message);
  }

  const status = ctx.run(ctx.env.SX_JOB || "sx-job", [
    "status",
    "--owner",
    record.owner,
    "--campaign",
    `${replay.prefix}-*`,
    "--json",
    "--fields",
    "id,state,campaign,name,exit,outcome",
  ]);
  let jobs;
  try {
    jobs = JSON.parse(status.stdout);
  } catch {
    throw new Usage(
      `sx-job status --owner ${record.owner} --campaign '${replay.prefix}-*': ${(status.stderr ?? "").trim()}`,
    );
  }
  const running = jobs.filter(({ state }) => !ENDED.includes(state));
  if (running.length > 0) {
    ctx.out.write(
      `${running.length} of ${jobs.length} jobs have not ended: run ${waitFor(record.owner, replay)} ` +
        `as a background command with a timeout over an hour, then this again\n`,
    );
    return 3;
  }
  const other = otherTools(ctx, replay, folder);
  keepEarlier(folder, replay.prefix);
  // (a failed job of several shards, `bundles.mjs`, as those: each that failed is then named, and rerun alone)
  const areas = `${replay.prefix}-areas`;
  const shards = jobsOf(resultsOf(replay.prefix, { owner: record.owner }), areas);
  jobs = jobs.flatMap((job) => {
    const own = shards.filter(({ id }) => id.startsWith(`${job.id}/`));
    if (job.state === "done" || own.length === 0) return [job];
    return own.map(({ id, name, record: { exit, outcome } }) => {
      return { id, name, campaign: areas, state: exit === 0 ? "done" : "failed", exit, outcome };
    });
  });
  const own = (...step) => {
    try {
      return reportOf(ctx, ...step);
    } catch (error) {
      if (!(error instanceof Usage) || other === undefined) throw error;
      throw new Usage(`${error.message}\n${other}`);
    }
  };
  const batch = own(
    "collect",
    `${record.owner}/${replay.prefix}`,
    path.join(folder, "collect.json"),
  );
  const evidence =
    replay.evidence === null
      ? null
      : own(
          "evidence-report",
          `${record.owner}/${replay.evidence}`,
          path.join(folder, "evidence-report.json"),
        );
  const read = (map, step, name) =>
    new Map(
      [...map].map(([pull, source]) => [
        pull,
        reportOf(ctx, step, source, path.join(folder, `${name}-${pull}.json`)),
      ]),
    );
  const ledgersRead = read(ledgers, "collect", "ledger");
  const packagesRead = read(packageLedgers, "evidence-report", "packages-ledger");
  // (each part from the other's prefix, where that alone is named: its reports added to `into`, their sources, and
  // why the rest have none)
  const beside = (
    named,
    other,
    given,
    { step, name, into, lacks, before = () => undefined, read: part = (r) => r },
  ) => {
    const sources = new Map(named);
    const unread = [];
    for (const pull of changes) {
      if (named.has(pull) || !other.has(pull)) continue;
      const source = other.get(pull);
      if (source.endsWith(".json")) {
        unread.push(`#${pull} (its ${given} is a saved file)`);
        continue;
      }
      try {
        let report;
        let lack = before(pull);
        if (lack === undefined) {
          report = reportOf(ctx, step, source, path.join(folder, `${name}-${pull}.json`));
          lack = lacks(report);
        }
        if (lack !== undefined) {
          unread.push(`#${pull} (${source}: ${lack})`);
          continue;
        }
        into.set(pull, part(report));
        sources.set(pull, `${source} (its ${given}'s)`);
      } catch (error) {
        if (!(error instanceof Usage)) throw error;
        unread.push(`#${pull} (${source}: ${error.message.split("\n")[0]})`);
      }
    }
    return { sources, unread };
  };
  // (a report of checks alone, or of an unread manifest, holds no packages to read)
  const packages = beside(packageLedgers, ledgers, "ledger", {
    step: "evidence-report",
    name: "packages-ledger",
    into: packagesRead,
    lacks: (r) =>
      r.parts?.packages === undefined ? "its evidence report holds no packages" : undefined,
  });
  // (a set its own evidence report does not find whole is no ledger: `collect` alone would read a record of another
  // corpus, #8049)
  const setLacks = (pull) => {
    const report = packagesRead.get(pull);
    if (report.manifest !== null && !report.manifest.set)
      return "its evidence run asked for no set";
    const [first, ...more] = report.setNotRun;
    return first === undefined
      ? undefined
      : `its set is not whole: ${first}${more.length === 0 ? "" : ` (+${more.length} more)`}`;
  };
  const set = beside(ledgers, packageLedgers, "packages ledger", {
    step: "collect",
    name: "ledger",
    into: ledgersRead,
    before: setLacks,
    lacks: () => undefined,
    read: ({ set: own, classed }) => ({ set: own, classed: { set: classed?.set } }),
  });
  const reading = readOut({
    replay,
    owner: record.owner,
    changes,
    digest,
    jobs,
    batch,
    evidence,
    ledgers: ledgersRead,
    same,
    packageLedgers: packagesRead,
    renamed,
    sources: { ledger: set.sources, packages: packages.sources, notes },
    unread: { set: set.unread, packages: packages.unread },
    meant: Object.values(batch.areas ?? {}).some((counts) => counts.unparsed > 0)
      ? await meantUnparsed(ROOT)
      : new Set(),
    folders: replay.packages && packagesSaid(replay.packages, ctx.env),
  });
  if (other !== undefined) reading.lines.splice(1, 0, other);
  writeFileSync(path.join(folder, "reading.json"), `${JSON.stringify(reading, null, 1)}\n`);
  const text = `${reading.lines.join("\n")}\n`;
  writeFileSync(path.join(folder, "reading.txt"), text);
  ctx.out.write(text);
  return reading.remainder > 0 ? 1 : 0;
}

/** The files that read a replay's records: the replay's tools, and what decodes its frames, plans and packages. */
const RECORD_TOOLS = [
  "tools/compiler-replay.mjs",
  "tools/compiler-replay",
  ":!*.test.mjs",
  ":!*test-fixtures.mjs",
  ...["frames", "frame-forms", "coverage", "packages"].map((name) => `tests/families/${name}.mjs`),
];

/**
 * The line that says which files of the replay's tools the batch of `replay` changes and this checkout has otherwise,
 * with the command that reads `folder` by the batch's own; undefined where there is none, or git cannot tell.
 */
function otherTools(ctx, replay, folder) {
  const root = ctx.root ?? ROOT;
  const names = (...commits) => {
    const at = ["-C", root, "diff", "--name-only", ...commits, "--", ...RECORD_TOOLS];
    const ran = ctx.run("git", at);
    return ran.status === 0 ? ran.stdout.split("\n").filter(Boolean) : [];
  };
  const here = new Set(names(replay.batch));
  const files = names(replay.main, replay.batch).filter((file) => here.has(file));
  if (files.length === 0) return undefined;
  const made = replay.checkout !== undefined && existsSync(replay.checkout);
  const checkout = made
    ? replay.checkout
    : path.join(path.dirname(root), `replay-${replay.prefix}`);
  return (
    `READ WITH OTHER TOOLS than the batch's, which may call its records malformed: it changes ` +
    `${files.map((file) => path.basename(file)).join(", ")}. Run this again, with the same options, by the batch's: ` +
    (made ? "" : `git -C ${root} worktree add --detach ${checkout} ${replay.batch} && `) +
    `node ${checkout}/tools/compiler-replay.mjs landing-read ${path.resolve(folder)}`
  );
}

const key = (part, place) => `${part}\t${place}`;

/**
 * The cases the generators of `root`'s `tests/families` name meant not to parse or resolve, each by its area and place
 * (`key`, `placeOf`); not the corpus fixture's, which needs a build to load.
 */
async function meantUnparsed(root) {
  const places = new Set();
  for (const folder of generatorFolders(path.join(root, "tests", "families")))
    for (const { name, sources, meant } of await generatorsOf(folder))
      for (const source of sources)
        if (Object.hasOwn(meant, source.name))
          places.add(key(path.basename(folder), placeOf(name, source)));
  return places;
}

/**
 * Each differing source of a collect report, once, by `key`: `{ part, place, classes, what, modes }`, classes null without
 * facts, `what` what differs over its modes (a set source's `setDifference`, an area's `apartIn`); an area's place under
 * its generator's id by `renamed` (`renamedPlace`), its classes those of the place the report holds; `modes` a set
 * source's differences by mode.
 */
function placesOf(r, renamed = new Map()) {
  const places = new Map();
  const add = (part, held, what, d) => {
    const place = renamedPlace(renamed, part, held);
    // (a report collected before #5759 names today's outcome last, which no class holds now)
    const classes = r.classed?.[part]?.[held]?.replace(/ \| today .*$/u, "") ?? null;
    const of = places.get(key(part, place)) ?? { part, place, classes, what: [], modes: new Map() };
    if (what !== undefined && !of.what.includes(what)) of.what = [...of.what, what].sort();
    if (d !== undefined) of.modes.set(d.mode, d);
    places.set(key(part, place), of);
  };
  for (const d of r.differences ?? []) add(d.area, d.place, apartIn(d));
  for (const d of r.set?.differences ?? []) add("set", d.place, d.what, d);
  return places;
}

/**
 * What an area difference differs in: a publication's first differing part (`publicationHashes`' order), any other
 * check by its name, a publication one side refused whole; undefined in a report that gives no part.
 */
function apartIn(d) {
  if (d.check !== undefined && d.check !== "publication") return d.check;
  if (d.refused !== undefined) return "refused";
  if (d.routeOnly || d.part === "route") return "route alone";
  if (typeof d.part !== "number") return undefined;
  return `${["answers", "record"][d.part] ?? "occurrences"}${d.route === "apart" ? " and route" : ""}`;
}

/**
 * What of set source `p`'s differences none of `holders`, its places in the ledgers, has apart in the same mode, as
 * `<mode> <parts>`: several changes' together may hold a batch's. A saved report from before #7801 names no parts:
 * beside one, a mode is on record where its word (`setDifference`) is the same.
 */
const unrecorded = (p, holders) =>
  [...p.modes].flatMap(([mode, d]) => {
    const theirs = holders.flatMap((own) => own.modes.get(mode) ?? []);
    if (theirs.some((own) => (own.fields && d.fields ? false : own.what === d.what))) return [];
    const held = new Set(theirs.flatMap((own) => own.fields ?? []));
    const left = (d.fields ?? [d.what]).filter((field) => !held.has(field));
    return left.length === 0 ? [] : [`${mode} ${left.join(", ")}`];
  });

/** A place's identity as printed on one line: its parts, a SHA-256 cut to 12 digits. */
const identity = (place) => {
  try {
    return JSON.parse(place)
      .map((part) => (/^[0-9a-f]{64}$/u.test(part) ? part.slice(0, 12) : part))
      .join(" ")
      .replace(/\s+/gu, " ");
  } catch {
    return place;
  }
};

const classText = (classes) => classes ?? "without facts";

/** A place's generator and source name without its size (`<name>@<n>`, `sources.mjs`), as JSON, and n; else null. */
function sizedOf(place) {
  try {
    const [generator, name] = JSON.parse(place);
    const [, stem, n] = /^(.*)@(\d+)$/u.exec(name) ?? [];
    return stem === undefined ? null : { stem: JSON.stringify([generator, stem]), size: Number(n) };
  } catch {
    return null;
  }
}

/** A report's differing sized sources (`sizedOf`), by `key` of their part and stem: each `{ size, classes }`. */
function sizesOf(places) {
  const sizes = new Map();
  for (const p of places.values()) {
    const sized = sizedOf(p.place);
    if (sized === null) continue;
    const at = key(p.part, sized.stem);
    sizes.set(at, [...(sizes.get(at) ?? []), { size: sized.size, classes: p.classes }]);
  }
  return sizes;
}

/**
 * The first ledger of `sized` (`sizesOf` of each) whose largest size of `p`'s source under `p`'s is in `p`'s class:
 * `{ pull, size }`, else undefined.
 */
function smallerSizeOf(p, sized) {
  const of = sizedOf(p.place);
  if (of === null || p.classes === null) return undefined;
  for (const [pull, sizes] of sized) {
    const smaller = (sizes.get(key(p.part, of.stem)) ?? []).filter(({ size }) => size < of.size);
    const largest = smaller.reduce((a, b) => (b.size > a.size ? b : a), smaller[0]);
    if (largest !== undefined && sameClass(largest.classes, p.classes))
      return { pull, size: largest.size };
  }
  return undefined;
}
/** A source's group in the reading: its part, class and what differs. */
const groupOf = (p) =>
  `${p.part}: ${classText(p.classes)}${p.what.length === 0 ? "" : ` (${p.what.join(", ")})`}`;
/** A class in which a tree threw, failed, or the facts step skipped the source. */
const BROKEN = /(?:^|\| )(?:base|head) (?:threw |failed \()/u;
/** The class of a source that the facts step did not come to in its time. */
const SKIPPED = /^skipped \(/u;
/** A reason of the packages' report that is a difference (`evidenceReport`). */
const DIFFERS = /^\w+: (?:moved|differs|questions alone): /u;
const isIdle = (each) => each === "work" || each === "questions";
/** Whether a source differs in its work or questions alone, which are no answer: `apart` leaves such a one out. */
const differsIdly = ({ what }) => what.length > 0 && what.every(isIdle);
/** A class in which the base's tree could not be made (`collect.mjs`, `unmadeOf`), as a report saved before Q-806 too. */
const UNMADE = /^base (?:tree not made \(|failed \(sx-tree )/u;
/** Whether a source's classes in two reports can be one: the head's alone where a report's base tree was not made. */
const sameClass = (a, b) => {
  if (a === b || a === null || b === null || ![a, b].some((c) => UNMADE.test(c))) return a === b;
  const [headA, headB] = [a, b].map((c) => c.split(" | head ").at(-1));
  return headA === headB;
};
const AREA_FAULTS = ["exceptions", "unanswered", "uncompared", "uncharged"];

/** An evidence report's lines a packages ledger can hold: each part's moved and differing cells, and work alone. */
const packageLines = (r) => [
  ...Object.entries(r?.parts ?? {}).flatMap(([part, p]) => [
    ...(p.moved ?? []).map((line) => `${part}: moved: ${line}`),
    // (a report from before #7843 holds what differs in the questions alone among its differences, in the same words)
    ...[...(p.differences ?? []), ...(p.asked ?? [])].map((line) => `${part}: ${line}`),
  ]),
  ...(r?.work ?? []),
];
/** A package line's package, and the line without it, which groups it. */
const PACKAGE = /package ([0-9a-f]+): /u;

/**
 * A line of report `r` with its package by its input (`labelInputs`), where `r` gives that input, else undefined: a
 * saved report's label can hash its root's position among the run's folders too, as every label did before Q-806 (#5520).
 */
const byInput = (r, line) => {
  const label = PACKAGE.exec(line)?.[1];
  const input =
    label === undefined ? undefined : r?.parts?.packages?.labelInputs?.[`package ${label}`];
  return input === undefined ? undefined : line.replace(PACKAGE, `input ${input}: `);
};

/** The groups of `items` by `of`, largest first: `[group, items]`. */
const grouped = (items, of) =>
  [
    ...items.reduce((groups, item) => {
      const group = of(item);
      groups.set(group, [...(groups.get(group) ?? []), item]);
      return groups;
    }, new Map()),
  ].sort(([a, m], [b, n]) => n.length - m.length || (a < b ? -1 : 1));

const some = (names) =>
  `${names.slice(0, SHOWN).join("; ")}${names.length > SHOWN ? `; +${names.length - SHOWN} more` : ""}`;

const casesFaults = (replay, digest) =>
  digest === replay.digest
    ? []
    : [
        `the cases file ${replay.cases} differs from the one submitted (${replay.digest.slice(0, 12)})`,
      ];

/**
 * What the jobs that are not done leave: `{ faults, reruns, notes }`, by a shard's attempts as `collect` read them. A
 * failed attempt another stands in place of is a note; a shard with none standing, or whose standing attempt failed,
 * gets one rerun, of its standing attempt or else its last, so that `collect` can read the shard again.
 */
function readJobs({ replay, owner, jobs, batch }) {
  const shardOf = new Map((batch.attempts ?? []).flatMap((s) => s.attempts.map((a) => [a.id, s])));
  const standing = new Map();
  const failed = [];
  const targets = new Map();
  const shards = new Set([`${replay.prefix}-areas`, `${replay.prefix}-set`]);
  for (const job of jobs.filter(({ state }) => state !== "done")) {
    const s = shardOf.get(job.id);
    const stands = s?.attempts.find((a) => a.stands);
    if (stands !== undefined && stands.id !== job.id) {
      const others = s.attempts.filter((a) => !a.stands).map((a) => a.id);
      standing.set(s.shard, `${s.shard}: ${stands.id} stands; not ${others.join(", ")}`);
      continue;
    }
    failed.push(job);
    if (shards.has(job.campaign) && job.id !== undefined)
      targets.set(`${job.campaign}\t${job.name}`, {
        name: job.name,
        id:
          stands?.id ??
          (s === undefined
            ? job.id
            : s.attempts
                .map((a) => a.id)
                .sort()
                .at(-1)),
      });
  }
  const faults = grouped(
    failed,
    (job) => `${job.campaign} ${job.state}: ${job.outcome ?? `exit ${job.exit}`}`,
  ).map(
    ([group, members]) =>
      `jobs ${group}: ${members.length}: ${some(members.map(({ name }) => name))}`,
  );
  const reruns = [...targets.values()].map(
    ({ name, id }) =>
      `${name}: CASES_JSON=${replay.cases} node tools/compiler-replay.mjs rerun-shard ${replay.prefix} ` +
      `${replay.main} ${replay.batch} ${id} --owner ${owner} --baseline`,
  );
  return { faults, reruns, notes: [...standing.values()] };
}

const shortFaults = (batch) =>
  batch.status === 3 ? batch.reasons.map((reason) => `short: ${reason}`) : [];

/** The sources each area ran and did not compare: `{ faults, notes }`, a note for the unparsed ones `meant` names. */
function readAreas(batch, meant) {
  const faults = [];
  const notes = [];
  for (const [area, counts] of Object.entries(batch.areas ?? {})) {
    for (const fault of AREA_FAULTS)
      if (counts[fault] > 0) faults.push(`${area}: ${counts[fault]} ${fault}`);
    if (counts.memoryCut > 0)
      faults.push(`${area}: ${counts.memoryCut} sources cut by memory on both sides, not compared`);
    // (a source counts as named only by its place in the batch's coverage, its text's key included)
    const unparsed = (batch.coverage?.[area]?.unresolved ?? []).filter((u) => u.why === "unparsed");
    const named = unparsed.filter(({ place }) => meant.has(key(area, place))).length;
    const unnamed = unparsed
      .filter(({ place }) => !meant.has(key(area, place)))
      .map((u) => identity(u.place));
    if (counts.unparsed - named > 0)
      faults.push(
        `${area}: ${counts.unparsed - named} unparsed${unnamed.length === 0 ? "" : `: ${unnamed.join("; ")}`}`,
      );
    if (named > 0) notes.push(`${area}: ${named} unparsed sources their generators name meant so`);
  }
  return { faults, notes };
}

/** The set's sources that were not compared. */
function setFaults(batch) {
  const faults = [];
  if (batch.set?.stalled + batch.set?.uncharged > 0)
    faults.push(`set: ${batch.set.stalled} stalled, ${batch.set.uncharged} uncharged`);
  // (a source of the set that both trees threw at alike is no difference, and nothing of it was compared)
  const threw = (batch.coverage?.set?.unresolved ?? []).filter(
    ({ why }) => why !== "stalled" && why !== "uncharged",
  );
  if (threw.length > 0)
    faults.push(
      `set: ${threw.length} sources without a usable comparison (${[...new Set(threw.map(({ why }) => why))].join(", ")}): ${some(threw.map(({ place }) => identity(place)))}`,
    );
  return faults;
}

function stallFaults(batch) {
  const stalls = batch.stalls ?? {};
  return [
    ...(stalls.unread == null ? [] : [`stalls not judged: ${stalls.unread}`]),
    ...["stalled", "candidate", "unknown", "unavailable"]
      .filter((kind) => stalls[kind] > 0)
      .map((kind) => `stalls: ${stalls[kind]} ${kind}`),
  ];
}

const recordFaults = ({ unread }) =>
  (unread ?? []).length === 0 ? [] : [`${unread.length} records whose differences are unread`];

/** The differing sources, of the batch's `places`, that the facts step gave no class that says what each tree did. */
function factsFaults(batch, places) {
  const faults = [];
  for (const [part, of] of Object.entries(batch.facts ?? {})) {
    if (of.without > 0) faults.push(`${part}: ${of.without} differing sources without facts`);
    if (of.unread > 0) faults.push(`${part}: ${of.unread} fact lines unread`);
    for (const [classes, n] of Object.entries(of.classes))
      if (UNMADE.test(classes))
        faults.push(`${part}: ${n} sources ${classes}: \`apart\` below makes it and compiles them`);
      else if (SKIPPED.test(classes)) {
        const alone = [...places.values()].filter(
          (p) => p.part === part && p.classes === classes && differsIdly(p),
        ).length;
        for (const [count, how] of [
          [n - alone, "`apart` below says what differs in each"],
          [alone, "apart in their work or questions alone, as this folder's collect.json has them"],
        ])
          if (count > 0)
            faults.push(
              `${part}: ${count} sources without a class, as the time to name them was up (${classes}): ${how}`,
            );
      } else if (BROKEN.test(classes)) faults.push(`${part}: ${n} sources ${classes}`);
  }
  return faults;
}

/** The rows compared aside that differ, which no ledger can hold. */
const asideFaults = (batch) =>
  (batch.aside ?? [])
    .filter((a) => !a.planEqual || !a.asideEqual)
    .map((a) => `aside ${a.part} ${identity(a.place)} ${a.mode} apart`);

function packageFaults(evidence) {
  if (evidence === null) return [];
  // (of a report that is whole, what differs is held against the ledgers, and any other reason by none)
  const open = (evidence.reasons ?? []).filter(
    (each) => evidence.status === 3 || !DIFFERS.test(each),
  );
  return [
    ...foldedModes(open).map((reason) => `packages: ${reason}`),
    ...(evidence.notRun ?? []).map((run) => `packages not run: ${JSON.stringify(run)}`),
    ...Object.entries(evidence.parts ?? {}).flatMap(([part, p]) =>
      ["malformed", "unavailable"]
        .filter((kind) => (p[kind] ?? []).length > 0)
        .map((kind) => `${part}: ${p[kind].length} ${kind}`),
    ),
  ];
}

/**
 * Which ledger of `theirs` (each change's `placesOf`, in LIST's order) holds each source of `places`: those in none
 * (`unheld`, or `bySize` at a smaller size), under another class (`reclassed`) or with more apart than theirs
 * (`beyond`), and the first change each is apart at (`firstAt`).
 */
function matchSources(places, theirs) {
  const sized = new Map([...theirs].map(([pull, own]) => [pull, sizesOf(own)]));
  const unheld = [];
  const bySize = [];
  const reclassed = [];
  const beyond = [];
  const firstAt = new Map();
  for (const p of places.values()) {
    const holders = [...theirs].filter(([, own]) => own.has(key(p.part, p.place)));
    if (holders.length > 0) firstAt.set(p, holders[0][0]);
    if (holders.length === 0) {
      const smaller = smallerSizeOf(p, sized);
      if (smaller === undefined) unheld.push(p);
      else bySize.push({ ...p, ...smaller });
    }
    for (const [pull, own] of holders) {
      const there = own.get(key(p.part, p.place)).classes;
      if (p.classes !== null && !sameClass(there, p.classes))
        reclassed.push(`${p.part}: ${p.classes} (#${pull}: ${classText(there)})`);
    }
    if (p.part !== "set" || holders.length === 0) continue;
    const left = unrecorded(
      p,
      holders.map(([, own]) => own.get(key(p.part, p.place))),
    );
    if (left.length > 0)
      beyond.push({
        group: `${groupOf(p)}, not in ${holders.map(([pull]) => `#${pull}`).join(", ")}: ${left.join("; ")}`,
        place: p.place,
      });
  }
  return { unheld, bySize, reclassed, beyond, firstAt };
}

/** The remainder's items of the sources that `matchSources` found no ledger to hold. */
const sourceItems = ({ unheld, reclassed, beyond }) => [
  ...grouped(unheld, groupOf).map(
    ([group, members]) =>
      `in no ledger: ${group}: ${members.length}: ${some(members.map((p) => identity(p.place)))}`,
  ),
  ...grouped(reclassed, (text) => text).map(
    ([group, members]) => `another class in its ledger: ${group}: ${members.length}`,
  ),
  ...grouped(beyond, (b) => b.group).map(
    ([group, members]) =>
      `another difference in its ledger: ${group}: ${members.length}: ${some(members.map((b) => identity(b.place)))}`,
  ),
];

/** Which of `evidence`'s package `lines` no packages ledger has: by the package's input where both give one, else as is. */
function packagesInNoLedger(lines, evidence, packageLedgers) {
  const packaged = new Set(
    [...packageLedgers.values()].flatMap((r) =>
      packageLines(r).flatMap((line) => {
        const input = byInput(r, line);
        return [`any\t${line}`, input === undefined ? `line\t${line}` : `input\t${input}`];
      }),
    ),
  );
  return lines.filter((line) => {
    const input = byInput(evidence, line);
    return input === undefined
      ? !packaged.has(`any\t${line}`)
      : !packaged.has(`input\t${input}`) && !packaged.has(`line\t${line}`);
  });
}

const packageItems = (unheld) =>
  grouped(foldedModes(unheld), (line) => line.replace(PACKAGE, "")).map(
    ([group, members]) =>
      `in no packages ledger: ${group}: ${members.length}: ${some(members.map((line) => PACKAGE.exec(line)?.[1] ?? line))}`,
  );

/**
 * What is said of the changes without a ledger, expected to change nothing (`same`) or given none: `{ items, lines }`,
 * by what differs (`places`, `asides`, `packages`), what of it no ledger holds (`matched`, `packagesUnheld`) and
 * whether the remainder has no other item (`whole`).
 */
function withoutLedger({
  changes,
  given,
  same,
  places,
  asides,
  packages,
  matched: { unheld, reclassed, beyond },
  packagesUnheld,
  whole,
  batch,
  evidence,
}) {
  const named = (pulls) => pulls.map((pull) => `#${pull}`).join(", ");
  // (a ledger by hand would be read for a difference that another change's ledger holds too)
  const differs = places.size > 0 || asides.length > 0 || packages.length > 0;
  const differsUnheld = [unheld, reclassed, beyond, asides, packagesUnheld].some(
    (of) => of.length > 0,
  );
  const unledgered = changes.filter(
    (pull) => !given.some((ledgers) => ledgers.has(pull)) && !same.includes(pull),
  );
  const items =
    differs && unledgered.length > 0
      ? [`given no ledger: ${named(unledgered)}: read their ledgers by hand`]
      : [];
  const read = [...Object.keys(batch.coverage ?? {}), ...(evidence === null ? [] : ["packages"])];
  // (a fault or a ledger still to be read is no difference: it stands in the remainder, and leaves this open)
  const where =
    `found ${whole && items.length === 0 ? "" : "where it could be read "}in ${read.join(", ")}` +
    (evidence === null ? "; no packages were read" : "");
  const lines = [];
  if (same.length > 0)
    lines.push(
      `${named(same)}: no difference expected, ` +
        (differsUnheld ? "but the remainder names some that no ledger holds" : `none ${where}`),
    );
  if (!differs && unledgered.length > 0)
    lines.push(`${named(unledgered)}: given no ledger, and no difference ${where}`);
  return { items, lines };
}

/** The lines above the remainder: which replay this is, and how much of the cases and packages it ran. */
function headLines({ replay, batch, evidence, folders, unread }) {
  const compiles = evidence?.parts?.packages?.compiles ?? {};
  const compiled = Object.keys(compiles).length;
  const blind = planless(compiles).map(([kind, labels]) => `${labels.length} ${kind}`);
  return [
    `Landing replay ${replay.prefix}: batch ${replay.batch} on main ${replay.main}` +
      ["set", "packages"]
        .filter((part) => unread[part].length > 0)
        .map((part) => `; no ${part} ledger read for ${unread[part].join(", ")}`)
        .join(""),
    ...(batch.capped == null ? [] : [cappedText(batch.capped), ...dailyLines(batch.capped)]),
    ...(batch.planVersion == null ? [] : [batch.planVersion]),
    ...(folders === undefined ? [] : [folders]),
    ...(compiled === 0
      ? []
      : [
          `packages without a plan on both trees in at least one mode: ${blind.join(", ") || "none"}, ` +
            `of ${compiled} (one can count under two reasons)`,
        ]),
    ...(evidence === null || evidence.parts?.packages?.uncompiled === 0 ? [] : [PACKAGES_LACK]),
  ];
}

function messageLines(evidence) {
  const messages = evidence?.parts?.packages?.messages;
  return messages === undefined ? [] : toldLines(messages);
}

/** The `apart` command, where it shows an answer no ledger holds or compiles a source whose class is not known. */
function apartCommand({ replay, owner, places, matched: { unheld, beyond } }) {
  const unmade = [...places.values()].some(
    (p) => UNMADE.test(p.classes ?? "") || (SKIPPED.test(p.classes ?? "") && !differsIdly(p)),
  );
  return unheld.some(({ what }) => !what.every(isIdle)) || beyond.length > 0 || unmade
    ? [
        `CASES_JSON=${replay.cases} node tools/compiler-replay.mjs apart ${replay.prefix} --owner ${owner}`,
      ]
    : [];
}

const apartPackagesCommand = ({ replay, owner, packagesUnheld }) =>
  packagesUnheld.length === 0
    ? []
    : [`node tools/compiler-replay.mjs apart-packages ${replay.evidence} --owner ${owner}`];

const leftOutLines = (batch) =>
  Object.entries(batch.leftOut ?? {}).flatMap(([area, cases]) =>
    cases.map(({ generator, name, why }) => `${area} ${generator} ${name}: ${why}`),
  );

/** What each change was read against, by `sources`. */
const ledgerLines = ({ changes, same, sources }) =>
  changes.map(
    (pull) =>
      `#${pull}: ` +
      (same.includes(pull)
        ? "no difference expected; "
        : `replay ${sources.ledger.get(pull) ?? "none"}; packages ${sources.packages.get(pull) ?? "none"}; `) +
      `markdown ledger ${sources.notes.get(pull) ?? "not named"}`,
  );

/** The batch's sources by class, each class with every ledger's share and the changes its sources are first apart at. */
function classLines(places, theirs, firstAt) {
  const groups = new Map(
    [...theirs].map(([pull, own]) => [
      pull,
      new Map(
        grouped([...own.values()], groupOf).map(([group, members]) => [group, members.length]),
      ),
    ]),
  );
  return grouped([...places.values()], groupOf).map(([group, members]) => {
    const shares = [...theirs].flatMap(([pull, own]) => {
      const held = members.filter((p) => own.has(key(p.part, p.place))).length;
      const its = groups.get(pull).get(group) ?? 0;
      return held + its === 0 ? [] : [`#${pull} ${held}/${its}`];
    });
    const firsts = [...theirs.keys()].flatMap((pull) => {
      const first = members.filter((p) => firstAt.get(p) === pull);
      return first.length === 0 ? [] : [`#${pull} ${first.length}`];
    });
    return (
      `${group}: ${members.length}${shares.length === 0 ? "" : `; ${shares.join(", ")}`}` +
      (theirs.size < 2 || firsts.length === 0 ? "" : `; first apart at ${firsts.join(", ")}`)
    );
  });
}

const bySizeNotes = ({ bySize }) =>
  grouped(bySize, (p) => `#${p.pull}: ${groupOf(p)}`).map(
    ([group, members]) =>
      `held at a smaller size in its class: ${group}: ${members.length}: ${some(members.map((p) => `${identity(p.place)} (@${p.size})`))}`,
  );

/** The sources that differ in a change's own replay and not in the batch's. */
const goneNotes = (places, theirs) =>
  [...theirs].flatMap(([pull, own]) =>
    grouped(
      [...own.values()].filter((p) => !places.has(key(p.part, p.place))),
      (p) => p.part,
    ).map(
      ([part, members]) => `#${pull}: ${members.length} ${part} sources differ in its replay alone`,
    ),
  );

const newlyNotes = (batch) =>
  Object.entries(batch.newly ?? {})
    .filter(([, of]) => of.sources > 0)
    .map(([part, of]) => `${part}: ${of.sources} sources newly answered`);

/** A part of the reading under its title, after an empty line; nothing where it has no lines. */
const section = (title, lines) => (lines.length === 0 ? [] : ["", title, ...lines]);

/**
 * The reading of a batch's reports against the changes' own: `{ lines, remainder, … }`, `remainder` the count of the
 * remainder's items (`landing-read`'s header); `meant` the sources named meant not to parse, by `key`; `folders` the
 * line of the package folders (`packagesSaid`), or none for a replay recorded before #9671.
 */
export function readOut({
  replay,
  owner = "<owner>",
  changes,
  digest,
  jobs,
  batch,
  evidence,
  ledgers,
  packageLedgers,
  same = [],
  renamed = new Map(),
  sources,
  unread = { set: [], packages: [] },
  meant = new Set(),
  folders,
}) {
  const places = placesOf(batch);
  // (in LIST's order, so that a source's first ledger is the first layer it differs at)
  const theirs = new Map(
    changes
      .filter((pull) => ledgers.has(pull))
      .map((pull) => [pull, placesOf(ledgers.get(pull), renamed)]),
  );
  const asides = asideFaults(batch);
  const packages = packageLines(evidence);
  const ran = readJobs({ replay, owner, jobs, batch });
  const areas = readAreas(batch, meant);
  const matched = matchSources(places, theirs);
  const packagesUnheld = packagesInNoLedger(packages, evidence, packageLedgers);

  const faults = [
    ...casesFaults(replay, digest),
    ...ran.faults,
    ...shortFaults(batch),
    ...areas.faults,
    ...setFaults(batch),
    ...stallFaults(batch),
    ...recordFaults(batch),
    ...factsFaults(batch, places),
    ...asides,
    ...packageFaults(evidence),
  ];
  const open = [
    ...faults.map((text) => `no ledger can hold: ${text}`),
    ...sourceItems(matched),
    ...packageItems(packagesUnheld),
  ];
  const without = withoutLedger({
    changes,
    given: [ledgers, packageLedgers],
    same,
    places,
    asides,
    packages,
    matched,
    packagesUnheld,
    whole: open.length === 0,
    batch,
    evidence,
  });
  const items = [...open, ...without.items];

  const lines = [
    ...headLines({ replay, batch, evidence, folders, unread }),
    ...section("Remainder:", items.length === 0 ? ["none"] : items.map((text) => `- ${text}`)),
    ...(without.lines.length === 0 ? [] : ["", ...without.lines]),
    ...section("Packages, the base against the batch:", messageLines(evidence)),
    ...section("Reruns (each failed shard alone, then landing-read again):", ran.reruns),
    ...section(
      "What differs in each source, base beside head; the same with --by-change, at which change of the list each moves (background commands, which queue jobs and wait for them):",
      apartCommand({ replay, owner, places, matched }),
    ),
    ...section(
      "What differs in each package, base beside head, with no text of it (a background command, which queues jobs and waits for them):",
      apartPackagesCommand({ replay, owner, packagesUnheld }),
    ),
    ...section(
      "Left out by name, not compared by this landing (its head ran none of them):",
      leftOutLines(batch),
    ),
    "",
    "Ledgers:",
    ...ledgerLines({ changes, same, sources }),
    "",
    "Classes (batch's sources; each ledger's of them / its own in the class, where it has any; the first change whose replay has each apart, in whatever it differs):",
    ...classLines(places, theirs, matched.firstAt),
    ...section("Notes:", [
      ...areas.notes,
      ...bySizeNotes(matched),
      ...goneNotes(places, theirs),
      ...newlyNotes(batch),
      ...ran.notes,
    ]),
  ];
  return { lines, remainder: items.length, items };
}

export async function landingCleanup({ positional: [folder], options }, ctx = context()) {
  if (folder === undefined) throw usage("landing-cleanup");
  const record = readRecord(folder);
  const list = readList(record.list);
  const remote = options.remote ?? record.remote;
  const dry = options.dry === true;
  const voided = options.voided ?? [];
  const unknown = voided.filter((prefix) => !record.replays.some((r) => r.prefix === prefix));
  if (unknown.length > 0)
    throw new Usage(`${recordFile(folder)} holds no replay ${unknown.join(", ")}`);
  const forge = forgeOf(ctx.env);
  let landed;
  if (voided.length === 0) {
    const top = list.changes.at(-1);
    const { data: comments } = await forgeRequest(
      forge,
      ctx.fetch,
      "GET",
      `/issues/${top.pull}/comments`,
    );
    landed = (comments ?? [])
      .map(({ body }) => LANDED_COMMENT.exec((body ?? "").trim()))
      .findLast((match) => match !== null)?.[2];
    if (landed === undefined)
      throw new Usage(
        `#${top.pull} has no "Landed in #M as <commit>": nothing landed; a voided replay, or one whose ` +
          "submit failed, goes with --voided <prefix>",
      );
  }
  const main = remoteAt(ctx, remote, "refs/heads/main");
  git(ctx, ["fetch", "-q", remote, `+refs/heads/main:refs/remotes/${remote}/main`]);
  if (landed !== undefined && !ancestor(ctx, landed, main))
    throw new Usage(`main ${main} does not hold the landed ${landed}`);

  let failed = 0;
  const say = (kind, text) => {
    if (kind === "failed") failed += 1;
    ctx.out.write(`${kind}: ${text}\n`);
  };
  const step = (text, act) => {
    if (dry) return say("would", text);
    try {
      const missed = act();
      say("done", text);
      if (missed !== undefined) say("failed", missed);
    } catch (error) {
      say("failed", `${text}: ${error.message}`);
    }
  };
  const places = cleanupPlaces(ctx.env, forge.repository);
  const salvage = ctx.env.LANDING_SALVAGE || path.join(homedir(), "work", "salvage");
  const day = new Date().toISOString().slice(0, 10);
  const open = await openPulls(forge, ctx.fetch);
  const replays =
    voided.length === 0 ? record.replays : record.replays.filter((r) => voided.includes(r.prefix));

  // (its jobs that have not started, so that sx-fill ends the fill on GitHub that they wait for)
  for (const { prefix } of voided.length === 0 ? [] : replays) {
    if (queuedNone(ctx, prefix)) continue;
    step(`jobs of ${prefix}-* that had not started cancelled`, () => {
      const ended = ctx.run(ctx.env.SX_JOB || "sx-job", [
        "cancel",
        "--owner",
        record.owner,
        "--campaign",
        `${prefix}-*`,
      ]);
      if (ended.status !== 0)
        throw new Error(ended.error?.message ?? lastLines(`${ended.stdout}${ended.stderr}`));
    });
  }
  for (const { branch, batch } of new Map(replays.map((r) => [r.branch, r])).values()) {
    const tip = remoteAt(ctx, remote, `refs/heads/${branch}`);
    const on = open.filter((p) => p.base?.ref === branch || p.head?.ref === branch);
    if (tip === undefined) say("already", `replay branch ${branch} is not on the forge`);
    else if (tip !== batch)
      say("left", `replay branch ${branch}: its tip ${tip} is not the replayed ${batch}`);
    else if (on.length > 0)
      say(
        "left",
        `replay branch ${branch}: open pull request ${on.map((p) => `#${p.number}`).join(", ")} on it`,
      );
    else
      step(`replay branch ${branch} deleted on the forge`, () => {
        if (!ancestor(ctx, batch, main)) {
          const ref = `refs/remotes/${remote}/${branch}`;
          const bundle = path.join(
            salvage,
            `${forge.repository.split("/").at(-1)}-${branch.replaceAll("/", "-")}-${day}.bundle`,
          );
          git(ctx, ["fetch", "-q", remote, `+refs/heads/${branch}:${ref}`]);
          mkdirSync(salvage, { recursive: true });
          git(ctx, ["bundle", "create", "-q", bundle, ref, `^${main}`]);
          git(ctx, ["bundle", "verify", "-q", bundle]);
        }
        return deleteBranch(ctx, remote, branch, tip, places.log);
      });
  }
  for (const { checkout, batch } of replays) {
    if (checkout === undefined || !existsSync(checkout)) continue;
    const holds = otherThan(ctx, checkout, batch);
    if (holds !== undefined) say("left", `checkout ${checkout} ${holds}`);
    else
      step(`checkout ${checkout} removed`, () => {
        git(ctx, ["worktree", "remove", checkout]);
      });
  }
  if (landed === undefined) return failed > 0 ? 1 : 0;

  for (const change of list.changes) {
    const { data: pull } = await forgeRequest(forge, ctx.fetch, "GET", `/pulls/${change.pull}`);
    const name = pull?.head?.ref;
    if (typeof name !== "string" || name === "") {
      say("left", `#${change.pull}: the forge names no branch`);
      continue;
    }
    const at = ctx.run("git", [
      "-C",
      places.clone,
      "rev-parse",
      "--verify",
      "-q",
      `refs/heads/${name}`,
    ]);
    const local = (at.stdout ?? "").trim();
    if (local === "") {
      say("already", `#${change.pull}: no branch ${name} in the clone`);
      continue;
    }
    const kept = remoteAt(ctx, remote, `refs/pull/${change.pull}/head`);
    const tree = worktreesOf(places.clone, ctx.env).find((t) => t.branch === name);
    if (local !== change.head)
      say("left", `clone branch ${name}: its tip ${local} is not the landed ${change.head}`);
    else if (kept !== change.head)
      say(
        "left",
        `clone branch ${name}: refs/pull/${change.pull}/head is ${kept ?? "absent"}, not ${change.head}`,
      );
    else if (tree !== undefined)
      say("left", `clone branch ${name}: the worktree ${tree.path} is on it`);
    else
      step(`clone branch ${name} deleted`, () => {
        const deleted = ctx.run("git", [
          "-C",
          places.clone,
          "update-ref",
          "-d",
          `refs/heads/${name}`,
          local,
        ]);
        if (deleted.status !== 0) throw new Error((deleted.stderr ?? "").trim());
        return unlogged(places.log, name, local);
      });
  }
  const key = sxFill(ctx.env, ["key", landed]);
  ctx.out.write(
    `landed ${landed}; baseline key ${key.status === 0 ? key.said : `unread (${key.said})`}\n`,
  );
  return failed > 0 ? 1 : 0;
}
