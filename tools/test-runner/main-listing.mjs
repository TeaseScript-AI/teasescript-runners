// The listed outcomes of a commit's whole suite, made once and kept, and a head's compared with main's (#6812):
//   node tools/test-runner/main-listing.mjs list COMMIT
//   node tools/test-runner/main-listing.mjs compare (--commit COMMIT | --patch FILE --onto COMMIT) [--main COMMIT]
// A listing is the outcomes, refusal rows and the check's `unrefused` that `TEASESCRIPT_LISTED=refusals node
// tools/test-output-filter.mjs --shard=I/8` records (`TEASESCRIPT_LISTED_RECORD`, `listed-outcomes.mjs`; #7288) over
// the eight shards, as eight queue jobs (owner `listings`,
// campaign `listing-<commit's 12 characters>`, `-p<the patch's hash>` for a patch), with the held lists they ran
// (`HELD_LISTS`, the Playroom's where the tree has it), each entry with its kind. It is kept
// in `~/work/listings/<commit>.json` (`<commit>-patch-<hash>.json`) from the first request that sees every shard
// pass, and read from there after (one kept without refusal rows is made again); until then each request takes a
// shard's job that passed or has not ended, under a
// lock, and submits only the rest, so one request waits on another's jobs. A shard passes when its job did (an
// unexpected file that ended without its results fails it, exit 83) and its record is complete; a failed one is named
// and submitted again by the next request.
// One wait over every job of a request, 50 minutes at most; its NOT ENDED exits 3: run the command again.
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
const SHARDS = 8;
const WAIT_MINUTES = 50;
const ENDED = ["done", "failed", "cancelled"];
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
const store = () => join(homedir(), "work/listings");
const shardName = (index) => `shard-${index}-of-${SHARDS}`;
const shardCommand = (index) => [
  "bash",
  "-c",
  // (the filter exits 1 for the listed tests that fail; so the queue still fails a job that loses a test file, 83)
  `cd "$SX_CHECKOUT" && cp ${HELD_LISTS[0]} "$SX_OUT/list.ts" && { [ ! -e ${HELD_LISTS[1]} ] || cp ${HELD_LISTS[1]} "$SX_OUT/player-list.ts"; } && { TEASESCRIPT_LISTED=refusals TEASESCRIPT_LISTED_RECORD="$SX_OUT/record.json" node tools/test-output-filter.mjs --shard=${index}/${SHARDS} < /dev/null > "$SX_OUT/listed.txt" || [ $? = 1 ]; }`,
];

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
 * check) and its held lists' texts, or why it did not pass.
 */
function shardOf(subject, job) {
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

/** Under the listing's lock: per shard, its job that passed, else one not ended, else a new one; their ids. */
function claim(subject) {
  const earlier = jobsOf(["--campaign", subject.campaign, "--owner", OWNER]);
  const ids = [];
  for (let index = 1; index <= SHARDS; index += 1) {
    const command = shardCommand(index);
    const same = earlier.filter(
      (job) =>
        job.campaign === subject.campaign &&
        job.name === shardName(index) &&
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
      shardName(index),
      "--checkout",
      subject.commit,
      ...(subject.patch === undefined ? [] : ["--patch", subject.patch]),
      "--timeout",
      "30m",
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

/** The listings of `subjects`, each read from the store or made: one wait over every job they need. */
function listings(subjects) {
  mkdirSync(store(), { recursive: true });
  const pathOf = (subject) => join(store(), `${subject.key}.json`);
  const made = subjects.map((subject) => {
    const kept = existsSync(pathOf(subject))
      ? JSON.parse(readFileSync(pathOf(subject), "utf8"))
      : undefined;
    return Array.isArray(kept?.refusals) ? kept : undefined;
  });
  const claims = subjects.map((subject, at) => {
    if (made[at] !== undefined) return [];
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
  if (ids.length > 0) {
    const waited = queue(
      ["wait", ...ids, "--max", `${WAIT_MINUTES}m`],
      (WAIT_MINUTES + 6) * 60_000,
    );
    if (waited.status === 3)
      stop(
        `the listing's jobs have not ended; run the same command again to wait on them: ${said(waited)}`,
        3,
      );
  }
  const jobs = ids.length > 0 ? jobsOf(ids) : [];
  const failed = [];
  subjects.forEach((subject, at) => {
    if (made[at] !== undefined) return;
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
    const temporary = `${pathOf(subject)}.${process.pid}`;
    writeFileSync(temporary, `${JSON.stringify(listing, null, 1)}\n`);
    renameSync(temporary, pathOf(subject));
    made[at] = listing;
  });
  if (failed.length > 0)
    stop(
      `${failed.join("\n")}\na later request waits on a shard's job not ended and submits a failed one again`,
    );
  return subjects.map((subject, at) => ({ path: pathOf(subject), listing: made[at] }));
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
  process.stdout.write(`${JSON.stringify(claim(JSON.parse(rest[0])))}\n`);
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
