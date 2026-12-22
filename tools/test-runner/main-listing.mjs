// The listed outcomes of a commit's whole suite, made once and kept, and a head's compared with main's (#6812):
//   node tools/test-runner/main-listing.mjs list COMMIT
//   node tools/test-runner/main-listing.mjs compare (--commit COMMIT | --patch FILE --onto COMMIT) [--main COMMIT]
// A listing is the outcomes, refusal rows and the check's `unrefused` that `TEASESCRIPT_LISTED=refusals node
// tools/test-output-filter.mjs` records (`TEASESCRIPT_LISTED_RECORD`, `listed-outcomes.mjs`; #7288), with the held
// lists it ran (`HELD_LISTS`, the Playroom's where the tree has it), each entry with its kind. It runs only the test
// files that can hold a listed test (`listed-files.mjs`, #7457), as the listed tree itself tells them, in `SHARDS`
// queue jobs (owner `listings`, campaign `listing-<commit's 12 characters>`, `-p<the patch's hash>` for a patch).
// Where they give an entry no outcome, so that a file they leave out may hold it, or the tree is from before
// that choice, the whole suite runs instead: every kept listing has each entry's outcome, or shows that the suite has
// none. It is kept in `~/work/listings/listed-files/<commit>.json` (`<commit>-patch-<hash>.json`; one directly in
// `~/work/listings/` is an earlier tool's and is not read) from the first request that sees every shard pass, and read
// from there after; until then each request takes a shard's job that passed or has not ended, under a lock, and submits
// only the rest, so one request waits on another's jobs. A shard passes when its job did (an unexpected file that ended
// without its results fails it, exit 83) and its record is complete; a failed one is named and submitted again by the
// next request. So where a shard timed out (60 minutes, exit 124), run the command again: it repeats that shard alone.
// A shard of `listed` takes 5 to 11 minutes, and took 23 on a loaded worker, 20 of them in one test file, which no
// further sharding shortens (2026-12-22).
// One wait over every job of a request, and one more where the whole suite runs, 50 minutes at most each; its NOT ENDED
// exits 3: run the command again.
// `list` prints the listing's path. `compare` makes or reads both listings (main: `--main`, else `--onto`, else the merge
// base of the commit with `origin/main`), prints each one's entries by kind, and per entry: `added` and `removed` (in
// one list only), `moved` (its issue or kind changed), `freed` (fails at main, passes at head), `other outcomes
// changed`, `passing at main too`, and `refused, met no refusal at head`, the head's check, which exits 1. An
// entry's outcome, from its recorded ones (a whole file's, one per top-level test): `fails` where one fails, else
// `passes` where one passes, else `is skipped`, else `no result`. `SX_JOB` names the queue's command.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HELD_LISTS, listedEntries } from "./test-shards.mjs";

const OWNER = "listings";
const WAIT_MINUTES = 50;
const ENDED = ["done", "failed", "cancelled"];
/** A shard's exit status in a tree that cannot choose its files. */
const NO_CHOICE = 78;
/** The shards of a listing's run by its form: `listed`, the files that can hold a listed test, or `whole`, the suite. */
const SHARDS = { listed: 2, whole: 8 };
const JOB = /^[0-9a-z]{6,40}$/u;
const USAGE =
  "usage: node tools/test-runner/main-listing.mjs list COMMIT\n" +
  "       node tools/test-runner/main-listing.mjs compare (--commit COMMIT | --patch FILE --onto COMMIT) [--main COMMIT]";

const stop = (message, status = 1) => {
  process.stderr.write(`main-listing: ${message}\n`);
  process.exit(status);
};
const queue = (args, timeout) =>
  spawnSync(process.env.SX_JOB || "sx-job", args, {
    encoding: "utf8",
    maxBuffer: 1 << 26,
    timeout,
  });
const said = (ran) =>
  `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim().split("\n").slice(-3).join(" / ") ||
  ran.error?.message ||
  "no output";
const store = () => join(homedir(), "work/listings/listed-files");
const shardName = (form, index) =>
  `${form === "listed" ? "listed" : "shard"}-${index}-of-${SHARDS[form]}`;
const shardCommand = (form, index) => {
  const shard = `${index}/${SHARDS[form]}`;
  const [check, variable, argument] =
    form === "listed"
      ? [
          `{ [ -e tools/test-runner/listed-files.mjs ] || exit ${NO_CHOICE}; } && `,
          `TEASESCRIPT_LISTED_SHARD=${shard} `,
          "",
        ]
      : ["", "", ` --shard=${shard}`];
  return [
    "bash",
    "-c",
    // (the filter exits 1 for the listed tests that fail; so the queue still fails a job that loses a test file, 83)
    `cd "$SX_CHECKOUT" && ${check}cp ${HELD_LISTS[0]} "$SX_OUT/list.ts" && { [ ! -e ${HELD_LISTS[1]} ] || cp ${HELD_LISTS[1]} "$SX_OUT/player-list.ts"; } && { ${variable}TEASESCRIPT_LISTED=refusals TEASESCRIPT_LISTED_RECORD="$SX_OUT/record.json" node tools/test-output-filter.mjs${argument} < /dev/null > "$SX_OUT/listed.txt" || [ $? = 1 ]; }`,
  ];
};

/** The full name of a commit given by name, as the checkout's Git resolves it. */
function commitOf(name) {
  if (/^[0-9a-f]{40}$/u.test(name)) return name;
  const resolved = spawnSync("git", ["rev-parse", "--verify", "-q", `${name}^{commit}`], {
    encoding: "utf8",
  });
  if (resolved.status !== 0) stop(`${name} names no commit in this checkout`);
  return resolved.stdout.trim();
}

/** What a listing is of: a commit, with a patch on it or not. */
function subjectOf(commit, patch) {
  if (patch !== undefined && !existsSync(patch)) stop(`no patch file ${patch}`);
  const hash =
    patch === undefined
      ? undefined
      : createHash("sha256").update(readFileSync(patch)).digest("hex").slice(0, 16);
  return {
    commit,
    patch: patch === undefined ? undefined : resolve(patch),
    key: hash === undefined ? commit : `${commit}-patch-${hash}`,
    campaign: `listing-${commit.slice(0, 12)}${hash === undefined ? "" : `-p${hash.slice(0, 8)}`}`,
    label: hash === undefined ? commit.slice(0, 12) : `${commit.slice(0, 12)} with ${patch}`,
  };
}

/**
 * A shard job's results: its record's outcomes, refusal rows and check (`unrefused`, null from a tree without the
 * check) and its held lists' texts, `noChoice` from a tree that cannot choose its files, or why it did not pass.
 */
function shardOf(subject, job) {
  if (job?.state === "failed" && job.exit === NO_CHOICE) return { noChoice: true };
  if (job?.state !== "done" || job.exit !== 0)
    return { why: `${job?.state ?? "not found"}${job?.exit == null ? "" : `, exit ${job.exit}`}` };
  const out = join(homedir(), "jobs/results", OWNER, subject.campaign, job.id, "out");
  const read = (name) => (existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8") : "");
  // (none after a refusal before the run, as of a malformed list, which also exits 1)
  let record;
  try {
    record = JSON.parse(read("record.json"));
  } catch {
    return { why: "its run wrote no record" };
  }
  if (record?.complete !== true || !Array.isArray(record.outcomes))
    return { why: "its run was incomplete (its stdout and stderr say why)" };
  return {
    outcomes: record.outcomes,
    refusals: record.refusals ?? [],
    unrefused: record.unrefused ?? null,
    lists: [read("list.ts"), read("player-list.ts")],
  };
}

/** The queue's jobs of a campaign, or of ids. */
function jobsOf(selection) {
  const listed = queue([
    "status",
    ...selection,
    "--json",
    "--fields",
    "id,campaign,name,state,exit,checkouts,command",
  ]);
  // (a campaign with no job yet: `[]`, and exit 1)
  try {
    const jobs = JSON.parse(listed.stdout);
    if (Array.isArray(jobs)) return jobs.filter((job) => JOB.test(job?.id ?? ""));
  } catch {}
  return stop(`sx-job status gave no job list: ${said(listed)}`);
}

/** Under the listing's lock: per shard of `form`, its job that passed, else one not ended, else a new one; their ids. */
function claim(subject, form) {
  const earlier = jobsOf(["--campaign", subject.campaign, "--owner", OWNER]);
  const ids = [];
  for (let index = 1; index <= SHARDS[form]; index += 1) {
    const command = shardCommand(form, index);
    const same = earlier.filter(
      (job) =>
        job.campaign === subject.campaign &&
        job.name === shardName(form, index) &&
        job.checkouts?.[""] === subject.commit &&
        JSON.stringify(job.command) === JSON.stringify(command),
    );
    const taken =
      same.findLast((job) => shardOf(subject, job).why === undefined) ??
      same.findLast((job) => !ENDED.includes(job.state));
    if (taken !== undefined) {
      ids.push(taken.id);
      continue;
    }
    const submitted = queue([
      "submit",
      "--owner",
      OWNER,
      "--campaign",
      subject.campaign,
      "--name",
      shardName(form, index),
      "--checkout",
      subject.commit,
      ...(subject.patch === undefined ? [] : ["--patch", subject.patch]),
      "--timeout",
      "60m",
      "--",
      ...command,
    ]);
    const id = (submitted.stdout ?? "").trim().split("\n").at(-1);
    if (submitted.status !== 0 || !JOB.test(id ?? ""))
      stop(`sx-job submit refused shard ${index} of ${subject.label}: ${said(submitted)}`);
    ids.push(id);
  }
  return ids;
}

const pathOf = (subject) => join(store(), `${subject.key}.json`);

/** The listings of `subjects`, each read from the store or made. */
function listings(subjects) {
  mkdirSync(store(), { recursive: true });
  for (const form of ["listed", "whole"]) {
    const due = subjects.filter((subject) => !existsSync(pathOf(subject)));
    if (due.length > 0) make(due, form);
  }
  return subjects.map((subject) => ({
    path: pathOf(subject),
    listing: JSON.parse(readFileSync(pathOf(subject), "utf8")),
  }));
}

/**
 * Runs `form` for `subjects`, with one wait over every job they need, and keeps each one's listing, but where `listed`
 * leaves an entry without an outcome or cannot choose its files, which it says.
 */
function make(subjects, form) {
  const claims = subjects.map((subject) => {
    const claimed = spawnSync(
      "flock",
      [
        "-w",
        "300",
        `${pathOf(subject)}.lock`,
        process.execPath,
        SELF,
        "claim",
        JSON.stringify(subject),
        form,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    );
    if (claimed.status !== 0) process.exit(claimed.status ?? 1);
    const ids = JSON.parse(claimed.stdout);
    process.stderr.write(
      `main-listing: ${subject.label}: jobs ${ids.join(" ")} (owner ${OWNER}, campaign ${subject.campaign})\n`,
    );
    return ids;
  });
  const ids = claims.flat();
  const waited = queue(["wait", ...ids, "--max", `${WAIT_MINUTES}m`], (WAIT_MINUTES + 6) * 60_000);
  if (waited.status === 3)
    stop(
      `the listing's jobs have not ended; run the same command again to wait on them: ${said(waited)}`,
      3,
    );
  const jobs = jobsOf(ids);
  const failed = [];
  subjects.forEach((subject, at) => {
    const shards = claims[at].map((id) =>
      shardOf(
        subject,
        jobs.find((job) => job.id === id),
      ),
    );
    shards.forEach(({ why }, index) => {
      if (why !== undefined)
        failed.push(
          `${subject.label}: shard ${index + 1} (job ${claims[at][index]}) did not pass: ${why}`,
        );
    });
    if (shards.some(({ why }) => why !== undefined)) return;
    const wholeInstead = (reason) =>
      process.stderr.write(`main-listing: ${subject.label}: ${reason}, so the whole suite runs\n`);
    if (shards.some(({ noChoice }) => noChoice)) {
      wholeInstead("its tree is from before the choice of files (#7457)");
      return;
    }
    const listing = {
      commit: subject.commit,
      key: subject.key,
      jobs: claims[at],
      entries: shards[0].lists
        .filter((list) => list !== "")
        .flatMap((list) => listedEntries(list, `${subject.label}'s list`))
        .map(({ file, test, issue, kind }) => ({ file, test, issue, kind })),
      outcomes: shards.flatMap(({ outcomes }) => outcomes),
      refusals: shards.flatMap(({ refusals }) => refusals),
      unrefused: shards.some(({ unrefused }) => unrefused === null)
        ? null
        : shards.flatMap(({ unrefused }) => unrefused),
    };
    const missing = [...outcomesOf(listing).values()].filter(({ met }) => met.length === 0);
    if (form === "listed" && missing.length > 0) {
      wholeInstead(
        `the files that can hold a listed test gave ${missing.length} entries no outcome (the first, ${missing[0].file} › ${missing[0].test})`,
      );
      return;
    }
    const temporary = `${pathOf(subject)}.${process.pid}`;
    writeFileSync(temporary, `${JSON.stringify(listing, null, 1)}\n`);
    renameSync(temporary, pathOf(subject));
  });
  if (failed.length > 0)
    stop(
      `${failed.join("\n")}\na later request waits on a shard's job not ended and submits a failed one again`,
    );
}

/**
 * Per entry of a listing, by the JSON of its file and test, which a title's tab or ` › ` cannot run together: its issue
 * and outcome (the header's rule).
 */
function outcomesOf({ entries, outcomes }) {
  const found = new Map(
    entries.map((entry) => [
      JSON.stringify([entry.file, entry.test]),
      { kind: "refused", ...entry, met: [] },
    ]),
  );
  for (const { file, test, outcome } of outcomes)
    found.get(JSON.stringify([file, test]))?.met.push(outcome);
  for (const entry of found.values())
    entry.outcome = entry.met.some((outcome) => outcome.startsWith("fails"))
      ? "fails"
      : entry.met.includes("passes")
        ? "passes"
        : entry.met.includes("is skipped")
          ? "is skipped"
          : "no result";
  return found;
}

/** A listing's entries by kind, as `compare` prints them. */
function kinds(listing) {
  const all = [...outcomesOf(listing).values()];
  const differs = all.filter(({ kind }) => kind === "differs").length;
  return `${all.length} entries, ${all.length - differs} refused, ${differs} differs`;
}

/** The comparison's sections, each `NAME COUNT:` and its entries' lines. */
function compared(main, head) {
  const before = outcomesOf(main);
  const after = outcomesOf(head);
  const sections = {
    added: [],
    removed: [],
    moved: [],
    freed: [],
    "other outcomes changed": [],
    "passing at main too": [],
    "refused, met no refusal at head": (head.unrefused ?? [])
      .map(({ issue, file, test }) => `listed #${issue} ${file} › ${test}`)
      .sort(),
  };
  for (const [key, entry] of after) {
    const was = before.get(key);
    const at = `${entry.file} › ${entry.test}`;
    if (was === undefined) {
      sections.added.push(`listed #${entry.issue} ${at}: ${entry.outcome} at head`);
      continue;
    }
    if (was.issue !== entry.issue || was.kind !== entry.kind)
      sections.moved.push(
        `${at}: #${was.issue} ${was.kind} at main, #${entry.issue} ${entry.kind} at head`,
      );
    const line = `listed #${entry.issue} ${at}`;
    if (was.outcome === "fails" && entry.outcome === "passes") sections.freed.push(line);
    else if (was.outcome !== entry.outcome)
      sections["other outcomes changed"].push(
        `${line}: ${was.outcome} at main, ${entry.outcome} at head`,
      );
    else if (entry.outcome === "passes") sections["passing at main too"].push(line);
  }
  for (const [key, was] of before)
    if (!after.has(key))
      sections.removed.push(
        `listed #${was.issue} ${was.file} › ${was.test}: ${was.outcome} at main`,
      );
  return Object.entries(sections)
    .map(([name, lines]) =>
      [`${name} ${lines.length}:`, ...lines.map((line) => `  ${line}`)].join("\n"),
    )
    .join("\n");
}

const SELF = fileURLToPath(import.meta.url);
const [command, ...rest] = process.argv.slice(2);
if (command === "claim") {
  process.stdout.write(`${JSON.stringify(claim(JSON.parse(rest[0]), rest[1]))}\n`);
} else if (command === "list" && rest.length === 1) {
  const [{ path }] = listings([subjectOf(commitOf(rest[0]))]);
  process.stdout.write(`${path}\n`);
} else if (command === "compare") {
  const options = {};
  for (let at = 0; at < rest.length; at += 2) {
    const name = /^--(commit|patch|onto|main)$/u.exec(rest[at])?.[1];
    if (name === undefined || rest[at + 1] === undefined || name in options)
      stop(`${rest[at]} is not an option of compare here\n${USAGE}`);
    options[name] = rest[at + 1];
  }
  if (
    (options.commit === undefined) === (options.patch === undefined) ||
    (options.patch === undefined) !== (options.onto === undefined)
  )
    stop(`compare takes --commit, or --patch with --onto\n${USAGE}`);
  const head =
    options.commit === undefined
      ? subjectOf(commitOf(options.onto), options.patch)
      : subjectOf(commitOf(options.commit));
  let main = options.main ?? options.onto;
  if (main === undefined) {
    const merged = spawnSync("git", ["merge-base", head.commit, "origin/main"], {
      encoding: "utf8",
    });
    if (merged.status !== 0) stop(`no merge base of ${head.label} with origin/main: give --main`);
    main = merged.stdout.trim();
  }
  const base = subjectOf(commitOf(main));
  const [before, after] = listings([base, head]);
  process.stdout.write(
    `main ${base.label} (${before.path}): ${kinds(before.listing)}\nhead ${head.label} (${after.path}): ${kinds(after.listing)}\n${compared(before.listing, after.listing)}\n` +
      (after.listing.unrefused === null
        ? "the head's tree records no check of refused entries\n"
        : ""),
  );
  if ((after.listing.unrefused ?? []).length > 0) process.exitCode = 1;
} else stop(USAGE);
