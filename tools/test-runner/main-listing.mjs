// The listed outcomes of a commit's whole suite, made once and kept, and a head's compared with main's (#6812):
//   node tools/test-runner/main-listing.mjs list COMMIT
//   node tools/test-runner/main-listing.mjs compare (--commit COMMIT | --patch FILE --onto COMMIT) [--main COMMIT]
//     [--matching REGEX]
// Take `--matching` to learn soon whether a change frees or breaks held tests, with a pattern for the forms it touches,
// while you still work on it: it plays only the held files whose text matches at main or at the head
// (`held-matching.mjs`), one job a commit. Take the whole once, before READY: another file's entry can be freed too.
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
// A commit without a patch is first asked of GitHub's free runners, by the driver of a landing's run on this host (`check/
// ask-github.mjs`), which make it in one job of some 7 minutes (#5829); on any refusal or loss, which it says, the queue does it.
// One wait over every job of a request, and one more where the whole suite runs, 50 minutes at most each; then NOT
// ENDED, exit 3: run the command again at once, since jobs no command waits on fall behind the others in the queue, but
// those of `--matching`, which go first there as they are.
// `list` prints the listing's path. `compare` makes or reads both listings (main: `--main`, else `--onto`, else the merge
// base of the commit with `origin/main`), prints each one's entries by kind, and per entry: `added` and `removed` (in
// one list only), `moved` (its issue or kind changed), `freed` (fails at main, passes at head), `other outcomes
// changed`, `passing at main too`, and the head's check: `refused, met no refusal at head`, each with where its test fails
// now, which exits 1, `… at main too`, for the entries main's own check has as well, and `refused, ended by a timeout at
// head`, whose test files are to be run again (a kept listing gives the same), which do not. A tree from before #8248
// names no timeout: it is among the first there. An
// entry's outcome, from its recorded ones (a whole file's, one per top-level test): `fails` where one fails, else
// `passes` where one passes, else `is skipped`, else `no result`. With `--matching REGEX` (JavaScript's, flags `mu`) the
// first line says that it is a part and of how many files, the last lines name each entry its files gave no outcome,
// a commit's kept listing is read where there is one, and none is kept. `SX_JOB` names the queue's command.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verdictOf } from "../check/ask-github.mjs";
import { heldMatching, heldOf } from "./held-matching.mjs";
import { TO_RUN_AGAIN, toRepair } from "./listed-outcomes.mjs";
import { HELD_LISTS, listedEntries } from "./test-shards.mjs";

const OWNER = "listings";
const WAIT_MINUTES = 50;
const ENDED = ["done", "failed", "cancelled"];
/** A shard's exit status in a tree that cannot choose its files. */
const NO_CHOICE = 78;
/**
 * The test files a job of listed tests plays at once. Fixed, since a job that sizes itself by the memory the queue
 * reserved is reserved what it then uses: a shard stayed at 7.3 GiB for 5 files, the other at one file (#8435).
 */
const FILES_AT_ONCE = 2;
/**
 * The shards of a listing's run by its form: `listed`, the files that can hold a listed test, or `whole`, the suite;
 * and the one job of `matching`, the files `compare --matching` chose.
 */
const SHARDS = { listed: 2, whole: 8, matching: 1 };
const JOB = /^[0-9a-z]{6,40}$/u;
const USAGE =
  "usage: node tools/test-runner/main-listing.mjs list COMMIT\n" +
  "       node tools/test-runner/main-listing.mjs compare (--commit COMMIT | --patch FILE --onto COMMIT) [--main COMMIT]\n" +
  "         [--matching REGEX]";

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
const SHARD_NAMES = { listed: "listed", whole: "shard", matching: "matching" };
const shardName = (form, index) => `${SHARD_NAMES[form]}-${index}-of-${SHARDS[form]}`;
const shardCommand = (form, index) => {
  // (the same text for every choice of files, which its input holds, so that the queue knows its memory)
  if (form === "matching")
    return [
      "bash",
      "-c",
      `cd "$SX_CHECKOUT" && mapfile -t files < "$SX_IN/files.txt" && { TEASESCRIPT_LISTED=refusals TEASESCRIPT_LISTED_RECORD="$SX_OUT/record.json" node tools/test-output-filter.mjs --test-concurrency=${FILES_AT_ONCE} "\${files[@]}" < /dev/null > "$SX_OUT/listed.txt" || [ $? = 1 ]; }`,
    ];
  const shard = `${index}/${SHARDS[form]}`;
  const [check, variable, argument] =
    form === "listed"
      ? [
          `{ [ -e tools/test-runner/listed-files.mjs ] || exit ${NO_CHOICE}; } && `,
          `TEST_FILES_AT_ONCE=${FILES_AT_ONCE} TEASESCRIPT_LISTED_SHARD=${shard} `,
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

/** What a listing is of: a commit, with a patch on it or not, whole or of the test files `matching` alone. */
function subjectOf(commit, patch, matching) {
  if (patch !== undefined && !existsSync(patch)) stop(`no patch file ${patch}`);
  const hashOf = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  const hash = patch === undefined ? undefined : hashOf(readFileSync(patch));
  const files = matching === undefined ? undefined : hashOf(matching.join("\n"));
  return {
    commit,
    patch: patch === undefined ? undefined : resolve(patch),
    matching,
    key: `${commit}${hash === undefined ? "" : `-patch-${hash}`}${files === undefined ? "" : `-matching-${files}`}`,
    campaign: `listing-${commit.slice(0, 12)}${hash === undefined ? "" : `-p${hash.slice(0, 8)}`}${files === undefined ? "" : `-m${files.slice(0, 8)}`}`,
    label: hash === undefined ? commit.slice(0, 12) : `${commit.slice(0, 12)} with ${patch}`,
  };
}

/**
 * A shard job's results: its record's outcomes, refusal rows and check (`unrefused`, null from a tree without the
 * check, and `timedOut`) and its held lists' texts, `noChoice` from a tree that cannot choose its files, or why it did not pass.
 */
function shardOf(subject, job) {
  if (job?.state === "failed" && job.exit === NO_CHOICE) return { noChoice: true };
  if (job?.state !== "done" || job.exit !== 0)
    return { why: `${job?.state ?? "not found"}${job?.exit == null ? "" : `, exit ${job.exit}`}` };
  const out = join(homedir(), "jobs/results", OWNER, subject.campaign, job.id, "out");
  return resultsOf((name) =>
    existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8") : "",
  );
}

/** The results in the files a run left, each read by its name: `shardOf`'s. */
function resultsOf(read) {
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
    timedOut: record.timedOut ?? [],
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

/** Per shard of `form`, its command and its job that passed, else one not ended, else none. */
function takenOf(subject, form) {
  const earlier = jobsOf(["--campaign", subject.campaign, "--owner", OWNER]);
  return Array.from({ length: SHARDS[form] }, (_, at) => {
    const command = shardCommand(form, at + 1);
    const same = earlier.filter(
      (job) =>
        job.campaign === subject.campaign &&
        job.name === shardName(form, at + 1) &&
        job.checkouts?.[""] === subject.commit &&
        JSON.stringify(job.command) === JSON.stringify(command),
    );
    const taken =
      same.findLast((job) => shardOf(subject, job).why === undefined) ??
      same.findLast((job) => !ENDED.includes(job.state));
    return { command, taken };
  });
}

/** Under the listing's lock: per shard of `form`, its job (`takenOf`), else a new one; their ids. */
function claim(subject, form) {
  const ids = [];
  for (const [at, { command, taken }] of takenOf(subject, form).entries()) {
    const index = at + 1;
    if (taken !== undefined) {
      ids.push(taken.id);
      continue;
    }
    // (the queue copies its input as it takes the job)
    const inputs = subject.matching && mkdtempSync(join(tmpdir(), "main-listing-"));
    if (inputs) writeFileSync(join(inputs, "files.txt"), `${subject.matching.join("\n")}\n`);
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
      // (an agent stands still for a part, which is short: it goes first, and keeps its place without a wait)
      ...(inputs ? ["--in", join(inputs, "files.txt"), "--for", "review"] : []),
      "--timeout",
      "60m",
      "--",
      ...command,
    ]);
    if (inputs) rmSync(inputs, { recursive: true, force: true });
    const id = (submitted.stdout ?? "").trim().split("\n").at(-1);
    if (submitted.status !== 0 || !JOB.test(id ?? ""))
      stop(`sx-job submit refused shard ${index} of ${subject.label}: ${said(submitted)}`);
    ids.push(id);
  }
  return ids;
}

const pathOf = (subject) => join(store(), `${subject.key}.json`);
const keptOf = (subject) => JSON.parse(readFileSync(pathOf(subject), "utf8"));

/** The listings of `subjects`, each read from the store or made. */
async function listings(subjects) {
  mkdirSync(store(), { recursive: true });
  const asked = subjects.filter(
    (subject) => subject.patch === undefined && !existsSync(pathOf(subject)),
  );
  await Promise.all(asked.map(askedOfGitHub));
  for (const form of ["listed", "whole"]) {
    const due = subjects.filter((subject) => !existsSync(pathOf(subject)));
    if (due.length > 0) make(due, form);
  }
  return subjects.map((subject) => ({ path: pathOf(subject), listing: keptOf(subject) }));
}

/**
 * The listings of `subjects` for the held entries in files whose text matches `pattern` in any of them, and how many
 * held files that is of how many: from a kept listing where there is one, else from one job of those files, which is
 * never kept as a listing.
 */
function matchingListings(subjects, pattern) {
  mkdirSync(store(), { recursive: true });
  const { parts, matched, all } = heldMatching(subjects.map(heldOf), pattern);
  if (matched === 0) stop(`${pattern} matches none of the ${all} held files`);
  const found = parts.map(({ entries, tests }, at) => {
    if (existsSync(pathOf(subjects[at])))
      return { ...keptOf(subjects[at]), entries, path: pathOf(subjects[at]) };
    const { commit, patch } = subjects[at];
    return tests.length === 0
      ? { entries, path: "no entry there", outcomes: [], unrefused: [], timedOut: [] }
      : { entries, due: subjectOf(commit, patch, tests) };
  });
  const due = found.filter((part) => part.due !== undefined);
  if (due.length > 0) {
    const { claims, shards, failed } = run(
      due.map((part) => part.due),
      "matching",
    );
    stopFailed(failed);
    due.forEach((part, at) => Object.assign(part, shards[at][0], { path: `job ${claims[at][0]}` }));
  }
  const listings = found.map(({ entries, path, outcomes, refusals, unrefused, timedOut = [] }) => {
    // (a file that runs can hold other entries too)
    const chosen = new Set(entries.map(entryKey));
    const held = (entry) => chosen.has(entryKey(entry));
    return {
      path,
      listing: {
        entries,
        outcomes,
        refusals,
        unrefused: unrefused?.filter(held) ?? null,
        timedOut: timedOut.filter(held),
      },
    };
  });
  return { listings, matched, all };
}

/** This script's `command` for a subject, as a process that first takes `lock`, for at most `seconds`: `spawn`'s arguments. */
const underLock = (lock, seconds, command, subject, ...rest) => [
  "flock",
  ["-w", String(seconds), lock, process.execPath, SELF, command, JSON.stringify(subject), ...rest],
];

/** Has GitHub make a subject's listing, where no other request has it do so: that one is waited for. It says what went wrong. */
function askedOfGitHub(subject) {
  return new Promise((resolve) => {
    const child = spawn(
      ...underLock(`${pathOf(subject)}.github.lock`, 26 * 60, "github", subject),
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    const end = (why) => {
      if (why)
        process.stderr.write(
          `main-listing: ${subject.label}: GitHub was not asked to the end: ${why}\n`,
        );
      resolve();
    };
    child.on("error", (error) => end(error.message));
    child.on("close", (code, signal) => end(signal ?? (code === 0 ? undefined : `exit ${code}`)));
  });
}

/** The held lists of a commit as its own tree has them, `""` for one it lacks: what GitHub made must be of these. */
function listsAt(commit) {
  const git = (...args) => {
    const ran = spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 26 });
    if (ran.status !== 0) throw new Error(`git ${args[0]}: ${ran.stderr?.trim()}`);
    return ran.stdout;
  };
  return HELD_LISTS.map((path) =>
    git("ls-tree", "--name-only", "--full-tree", commit, path) === ""
      ? ""
      : git("show", `${commit}:${path}`),
  );
}

/**
 * Asks the driver for the listing and keeps it; else its jobs are queued at once, so that they do not wait for another
 * subject's answer. Nothing is asked where the queue has a job of it.
 */
async function github(subject) {
  const has = () =>
    existsSync(pathOf(subject)) ||
    takenOf(subject, "listed").some(({ taken }) => taken !== undefined);
  if (has()) return;
  const say = (text) => process.stderr.write(`main-listing: ${subject.label}: GitHub: ${text}\n`);
  try {
    const lists = listsAt(subject.commit);
    const { passed, here, files } = await verdictOf(
      { listing: true, head: subject.commit },
      { port: Number(process.env.GITHUB_CI_PORT) || undefined, print: say },
    );
    if (passed === undefined) say(`not there: ${here ?? "no verdict on a listing"}`);
    else {
      const result = resultsOf((name) => files?.[name] ?? "");
      const { why } =
        result.why === undefined ? keep(subject, "listed", [], [{ ...result, lists }]) : result;
      say(why === undefined ? passed : `${passed}, but ${why}`);
      if (why === undefined) return;
    }
  } catch (error) {
    say(`not there: ${error.message}`);
  }
  spawnSync(...underLock(`${pathOf(subject)}.lock`, 300, "claim", subject, "listed"), {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/** Runs `form` for `subjects`, with one wait over every job they need: per subject its jobs and their results. */
function run(subjects, form) {
  const claims = subjects.map((subject) => {
    const claimed = spawnSync(
      ...underLock(`${pathOf(subject)}.lock`, 300, "claim", subject, form),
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
      `NOT ENDED: ${form === "matching" ? "the jobs go on without this command" : "without a command that waits on them, the jobs lose their place in the queue"}. Run this again at once, as a background command (timeout ${(WAIT_MINUTES + 10) * 60_000} ms): node ${[SELF, ...process.argv.slice(2)].map(quoted).join(" ")}`,
      3,
    );
  const jobs = jobsOf(ids);
  const failed = [];
  const shards = subjects.map((subject, at) =>
    claims[at].map((id, index) => {
      const shard = shardOf(
        subject,
        jobs.find((job) => job.id === id),
      );
      if (shard.why !== undefined)
        failed.push(`${subject.label}: shard ${index + 1} (job ${id}) did not pass: ${shard.why}`);
      return shard;
    }),
  );
  return { claims, shards, failed };
}

function stopFailed(failed) {
  if (failed.length > 0)
    stop(
      `${failed.join("\n")}\na later request waits on a shard's job not ended and submits a failed one again`,
    );
}

/**
 * Runs `form` for `subjects` and keeps each one's listing, but where `listed` leaves an entry without an outcome or
 * cannot choose its files, which it says.
 */
function make(subjects, form) {
  const { claims, shards: results, failed } = run(subjects, form);
  subjects.forEach((subject, at) => {
    const shards = results[at];
    if (shards.some(({ why }) => why !== undefined)) return;
    const { why } = shards.some(({ noChoice }) => noChoice)
      ? { why: "its tree is from before the choice of files (#7457)" }
      : keep(subject, form, claims[at], shards);
    if (why !== undefined)
      process.stderr.write(`main-listing: ${subject.label}: ${why}, so the whole suite runs\n`);
  });
  stopFailed(failed);
}

/** Keeps the listing of `subject` that `shards` are the results of, or says `why` not: `listed` gave an entry no outcome. */
function keep(subject, form, jobs, shards) {
  const listing = {
    commit: subject.commit,
    key: subject.key,
    jobs,
    entries: shards[0].lists
      .filter((list) => list !== "")
      .flatMap((list) => listedEntries(list, `${subject.label}'s list`))
      .map(({ file, test, issue, kind }) => ({ file, test, issue, kind })),
    outcomes: shards.flatMap(({ outcomes }) => outcomes),
    refusals: shards.flatMap(({ refusals }) => refusals),
    unrefused: shards.some(({ unrefused }) => unrefused === null)
      ? null
      : shards.flatMap(({ unrefused }) => unrefused),
    timedOut: shards.flatMap(({ timedOut }) => timedOut),
  };
  const missing = [...outcomesOf(listing).values()].filter(({ met }) => met.length === 0);
  if (form === "listed" && missing.length > 0)
    return {
      why: `the files that can hold a listed test gave ${missing.length} entries no outcome (the first, ${missing[0].file} › ${missing[0].test})`,
    };
  const temporary = `${pathOf(subject)}.${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(listing, null, 1)}\n`);
  renameSync(temporary, pathOf(subject));
  return {};
}

function entryKey({ file, test }) {
  return JSON.stringify([file, test]);
}

/**
 * Per entry of a listing, by the JSON of its file and test, which a title's tab or ` › ` cannot run together: its issue
 * and outcome (the header's rule).
 */
function outcomesOf({ entries, outcomes }) {
  const found = new Map(
    entries.map((entry) => [entryKey(entry), { kind: "refused", ...entry, met: [] }]),
  );
  for (const given of outcomes) found.get(entryKey(given))?.met.push(given.outcome);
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

/** The head's `unrefused`, those `main` has too apart: the change left them as they were. */
function unrefusedOf(main, head) {
  const atMain = new Set((main.unrefused ?? []).map(entryKey));
  const { true: both = [], false: added = [] } = Object.groupBy(head.unrefused ?? [], (entry) =>
    String(atMain.has(entryKey(entry))),
  );
  return { added, both };
}

/** The comparison's sections, each `NAME COUNT:` and its entries' lines. */
function compared(main, head) {
  const before = outcomesOf(main);
  const after = outcomesOf(head);
  const unrefused = unrefusedOf(main, head);
  // (a tree from before #8248 records an entry's place with its `no refusal` line alone)
  const placeOf = (entry) =>
    entry.line === undefined
      ? head.refusals?.find((row) => row.refusal === 0 && entryKey(row) === entryKey(entry))?.line
      : entry.line;
  const lines = (entries, place = () => "") =>
    entries
      .map((entry) => `listed #${entry.issue} ${entry.file} › ${entry.test}${place(entry)}`)
      .sort();
  const sections = {
    added: [],
    removed: [],
    moved: [],
    freed: [],
    "other outcomes changed": [],
    "passing at main too": [],
    "refused, met no refusal at head": lines(
      unrefused.added,
      (entry) => `: ${toRepair(placeOf(entry))}`,
    ),
    "refused, met no refusal at main too": lines(unrefused.both),
    "refused, ended by a timeout at head": lines(head.timedOut ?? [], () => `: ${TO_RUN_AGAIN}`),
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

/** The entries of a part that its files gave no outcome, which the whole comparison finds; nothing where there is none. */
function unanswered(sides) {
  const lines = Object.entries(sides).flatMap(([side, listing]) =>
    [...outcomesOf(listing).values()]
      .filter(({ met }) => met.length === 0)
      .map(({ issue, file, test }) => `  at ${side}: listed #${issue} ${file} › ${test}\n`),
  );
  return lines.length === 0 ? "" : `no outcome in this part ${lines.length}:\n${lines.join("")}`;
}

/** An argument as a shell takes it. */
function quoted(argument) {
  return /^[\w./:=@%+-]+$/u.test(argument) ? argument : `'${argument.replaceAll("'", `'\\''`)}'`;
}

const SELF = fileURLToPath(import.meta.url);
const [command, ...rest] = process.argv.slice(2);
if (command === "claim") {
  process.stdout.write(`${JSON.stringify(claim(JSON.parse(rest[0]), rest[1]))}\n`);
} else if (command === "github") {
  await github(JSON.parse(rest[0]));
} else if (command === "list" && rest.length === 1) {
  const [{ path }] = await listings([subjectOf(commitOf(rest[0]))]);
  process.stdout.write(`${path}\n`);
} else if (command === "compare") {
  const options = {};
  for (let at = 0; at < rest.length; at += 2) {
    const name = /^--(commit|patch|onto|main|matching)$/u.exec(rest[at])?.[1];
    if (name === undefined || rest[at + 1] === undefined || name in options)
      stop(`${rest[at]} is not an option of compare here\n${USAGE}`);
    options[name] = rest[at + 1];
  }
  if (
    (options.commit === undefined) === (options.patch === undefined) ||
    (options.patch === undefined) !== (options.onto === undefined)
  )
    stop(`compare takes --commit, or --patch with --onto\n${USAGE}`);
  let pattern;
  try {
    pattern = options.matching === undefined ? undefined : new RegExp(options.matching, "mu");
  } catch (error) {
    stop(`--matching: ${error.message}`);
  }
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
  const part = pattern === undefined ? undefined : matchingListings([base, head], pattern);
  const [before, after] = part?.listings ?? (await listings([base, head]));
  if (part !== undefined)
    process.stdout.write(
      `A PART: the entries of ${part.matched} of ${part.all} held files, those whose text matches ${pattern} at main or at the head; whether an entry of another file changed, only compare without --matching says\n`,
    );
  process.stdout.write(
    `main ${base.label} (${before.path}): ${kinds(before.listing)}\nhead ${head.label} (${after.path}): ${kinds(after.listing)}\n${compared(before.listing, after.listing)}\n` +
      (after.listing.unrefused === null
        ? "the head's tree records no check of refused entries\n"
        : before.listing.unrefused === null && after.listing.unrefused.length > 0
          ? "main's tree records no check of refused entries, so those that met no refusal at head may be main's too\n"
          : "") +
      (part === undefined ? "" : unanswered({ main: before.listing, head: after.listing })),
  );
  if (unrefusedOf(before.listing, after.listing).added.length > 0) process.exitCode = 1;
} else stop(USAGE);
