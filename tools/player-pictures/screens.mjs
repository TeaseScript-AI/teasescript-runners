// Approved Playroom screens (#7503): pictures of a tree against the approved set (`approved.mjs`), a page of each pair
// that differs for whoever approves, and the rows that record them.
//
//   node tools/player-pictures/screens.mjs run (--pull N | --head SHA) --owner O [--main SHA]
//   node tools/player-pictures/screens.mjs compare --job ID [--pull N] [--approved REV]
//   node tools/player-pictures/screens.mjs record --pull N
//   node tools/player-pictures/screens.mjs set --job ID --approval ADDRESS
//   node tools/player-pictures/screens.mjs steady [--into DIR] DIR DIR…
//   node tools/player-pictures/screens.mjs landed --since FILE
//
// run: pictures the head merged with main (main's tip, or SHA) as one queue job on the desktop worker (the merge as
//   the patch of main's checkout, `pictures.mjs` there at both sizes), waits for it, then compares as below. Exit 0
//   when every picture is the head's approved row's, 1 when one is not or a state was not pictured, 2 when it cannot
//   run, 3 when the job has not ended within the wait: no failure, and its last line is the command that goes on.
// compare: a job of that kind already run, `pictures.mjs` on its checkout or on its --patch-from-commit, which the
//   queue names: those are what it pictured, so nothing else is taken on trust (it takes no --head or --main, and
//   refuses a job with another patch or merge). It refuses a run that is not a whole
//   set (`pictures.mjs`' `whole`). Each picture is kept in the store by its pixel hash; the job's page, `runs/<job>/`,
//   shows each picture that differs from the approved set of the job's main (or of REV, a stand-in): approved, new,
//   differences, and is written once. The result, kept as the latest of the pictured tree's picture inputs
//   (`results/<inputKey>.json`) and, for a run, of its head's (`heads/<inputKey>.json`), holds the pictures, not a
//   verdict: whoever reads it compares them with the rows of the tree it judges (`outstanding`). With --pull and a
//   changed picture, the pull request gets a comment with the page.
// record: in a checkout of the head run pictured (committed; its rows may have changed since), writes each picture
//   that differs from the rows of the head merged with that run's main into the approved folder, the row's approval
//   the pull request's address, and removes the row of each state no longer pictured; every other row stays. It
//   refuses where that merge's picture inputs are not those pictured (another head with the same inputs of its own).
//   Its whole result is a change to that folder, to commit; integration.mjs then wants a line on the pull request.
// set: the approved folder anew from a job's whole set of pictures of main, every row's approval ADDRESS (the starting
//   set, or the set after a browser update changed every picture).
// steady: whether the same states pictured in several runs (`pictures.mjs` output folders, whole or not) give the same
//   pixels or differ within rendering noise (`png.mjs`' `alike`); with --into, the differences of each picture that
//   does not agree, as PNG files.
// landed: each pair page landed before the owner saw it, since the stamp in FILE (integration.mjs land records them in
//   the store's `landed.tsv`, and the store's index page lists them, newest first), one line each, printed once: FILE
//   then holds the count of lines printed. A FILE that does not exist yet stands for none printed.
//   A landing's page (`landingPage`, `pairs/<key>/`) compares what lands with the approved set of the main it lands
//   on, written once per pictures and set, whichever main a reused run was compared with.
//
// Two pictures are the same screen when they are within rendering noise (`png.mjs`' `alike`), or by hash alone where
// the store has not kept the approved one. Rendering noise is any number of pixels at most 4 off in a channel, which
// nobody sees, and at most 64 that are further off, each at most 8 (`png.mjs`' `UNSEEN` and `NOISE`, over a measured 30
// at 7): a real change that small, such as a faint one-pixel line under 64 pixels long, passes as the same screen. The
// store is SCREENS_STORE (default ~/work/player-pictures), served at SCREENS_URL (default
// http://agents.home.arpa:8791), where the owner's machine opens the pages. Git runs in this checkout's repository.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { forgeFromEnvironment, forgeRequest, repositoryUrl } from "../issues/forge.mjs";
import { quote } from "../issues/turn.mjs";
import {
  APPROVED,
  compareToList,
  inputKey,
  listAt,
  parseRows,
  rowsText,
  splitName,
} from "./approved.mjs";
import { SIZES } from "./journeys.mjs";
import { landedPage, pairPage } from "./pair-page.mjs";
import { alike, differences, pixelHash, readPng, writePng } from "./png.mjs";

const root = resolve(import.meta.dirname, "../..");
const SHA = /^[0-9a-f]{40}$/u;
const LANDED = "landed.tsv";
/** The command a pictures job runs, in its checkout. */
export const PICTURES_COMMAND = [
  "bash",
  "-c",
  'cd "$SX_CHECKOUT" && node tools/player-pictures/pictures.mjs',
];

export const storeOf = (env = process.env) => ({
  folder: env.SCREENS_STORE || join(homedir(), "work/player-pictures"),
  url: (env.SCREENS_URL || "http://agents.home.arpa:8791").replace(/\/+$/u, ""),
});

/** git in `cwd`, its output trimmed; throws with git's error. */
export function gitIn(cwd) {
  return (args, input) => {
    const ran = spawnSync("git", args, { cwd, encoding: "utf8", input, maxBuffer: 1 << 28 });
    if (ran.status !== 0)
      throw new Error(`git ${args.join(" ")}: ${(ran.stderr || ran.error?.message || "").trim()}`);
    return ran.stdout.trimEnd();
  };
}

const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined);
const writeJson = (path, value) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(`${path}.new`, `${JSON.stringify(value, null, 1)}\n`);
  renameSync(`${path}.new`, path);
};

/** The latest result of a picturing of a tree whose picture inputs are `inputs` (`inputKey`), or undefined. */
export const readResult = (store, inputs) =>
  readJson(join(store.folder, "results", `${inputs}.json`));

/** The tree of `head` merged with `main`, or throws naming the conflict. */
export function mergedTree(git, main, head) {
  try {
    return git(["merge-tree", "--write-tree", "--no-messages", main, head]).split("\n")[0];
  } catch {
    throw new Error(`${head} does not merge with main ${main} without a conflict: rebase it first`);
  }
}

/** Keeps `bytes`, a picture, in the store under its pixel hash; its hash and pixels. */
function keep(store, bytes) {
  const picture = readPng(bytes);
  const hash = pixelHash(picture);
  const path = join(store.folder, "pictures", `${hash}.png`);
  if (!existsSync(path)) {
    mkdirSync(join(store.folder, "pictures"), { recursive: true });
    writeFileSync(`${path}.new`, bytes);
    renameSync(`${path}.new`, path);
  }
  return { hash, picture };
}

/**
 * Whether two pictures the store keeps under the hashes `was` and `now` show the same screen: equal hashes, or both
 * kept and within rendering noise.
 */
export function alikeIn(store) {
  const cache = new Map();
  const read = (hash) => {
    if (!cache.has(hash)) {
      const path = join(store.folder, "pictures", `${hash}.png`);
      cache.set(hash, existsSync(path) ? readPng(readFileSync(path)) : null);
    }
    return cache.get(hash);
  };
  return (was, now) => {
    if (was === now) return true;
    const [before, after] = [read(was), read(now)];
    return before !== null && after !== null && alike(before, after);
  };
}

/**
 * The pictures of a `pictures.mjs` output folder: a Map of `<state>-<size>` to its file, or null, with its error, the
 * names taken before the page stopped changing, and the browser. Unless `partial`, it refuses a folder that is not a
 * whole set: every journey at the default sizes, each played to its end or its failure.
 */
export function picturesIn(out, { partial = false } = {}) {
  const pictured = readJson(join(out, "pictures.json"));
  if (pictured === undefined) throw new Error(`${out} holds no pictures.json`);
  const { outcomes, browser, records = {}, expected = [], whole, retried = [] } = pictured;
  const files = new Map();
  const errors = {};
  for (const { state, size, outcome, error } of outcomes) {
    const name = `${state}-${size}`;
    files.set(name, outcome === "pictured" ? join(out, `${name}.png`) : null);
    if (outcome !== "pictured") errors[name] = `${outcome}: ${error}`;
  }
  const lacking = expected.filter((name) => !files.has(name));
  if (!partial && (whole !== true || lacking.length > 0))
    throw new Error(
      `${out} is no whole set of pictures` +
        (lacking.length > 0
          ? `: no outcome for ${lacking.join(", ")}`
          : " (cut short, or a part of the journeys or sizes)"),
    );
  const unsettled = Object.keys(records)
    .filter((name) => records[name].unsettled)
    .sort();
  return { files, errors, browser: browser ?? null, unsettled, retried };
}

/**
 * Where a result's pictures part from the approved set `list` (the rows of the tree judged): `{ names, failed }`,
 * `names` those to record (differing beyond noise, new, or gone), `failed` the states not pictured.
 */
export function outstanding(store, result, list) {
  const { differ, added, gone, failed } = compareToList(
    new Map(Object.entries(result.pictures)),
    list,
    alikeIn(store),
  );
  return { names: [...differ, ...added, ...gone].sort(), failed };
}

/**
 * Writes in `folder` the page of the pictures `taken` (a Map of name to hash, null: not pictured) against the approved
 * set `reference`: `lead`, then what they were compared with (`against`), then each pair; `{ changed, missing }`,
 * `missing` the pairs whose approved picture the store never kept (as one recorded on another host), shown without it.
 */
function writePairs(
  store,
  folder,
  { title, lead, against, taken, reference, errors, unsettled, retried = [] },
) {
  const changed = compareToList(taken, reference, alikeIn(store));
  const kept = (hash) => existsSync(join(store.folder, "pictures", `${hash}.png`));
  const missing = [...changed.differ, ...changed.gone].filter(
    (name) => !kept(reference.get(name).hash),
  );
  mkdirSync(join(folder, "diff"), { recursive: true });
  const picture = (hash) => `../../pictures/${hash}.png`;
  const pairs = changed.differ.map((name) => {
    const was = reference.get(name).hash;
    const now = readPng(readFileSync(join(store.folder, "pictures", `${taken.get(name)}.png`)));
    const diff = kept(was)
      ? differences(readPng(readFileSync(join(store.folder, "pictures", `${was}.png`))), now)
      : { picture: now, count: null, box: null };
    writeFileSync(join(folder, "diff", `${name}.png`), writePng(diff.picture));
    return {
      name,
      approved: picture(was),
      now: picture(taken.get(name)),
      diff: `diff/${name}.png`,
      count: diff.count,
      box: diff.box,
    };
  });
  const differ = changed.differ.length + changed.added.length + changed.gone.length;
  const facts = [
    ...lead,
    `Compared with the approved set of ${against}: ${differ} of ${taken.size} pictures differ.`,
    ...(missing.length === 0
      ? []
      : [
          `The approved pictures of ${missing.join(", ")} are not kept on this host: no pair shows them.`,
        ]),
    ...(unsettled.length === 0
      ? []
      : [
          `Taken while the page still changed, so they may differ by chance: ${unsettled.join(", ")}.`,
        ]),
    ...retried.map(
      ({ journey, size, state, error }) =>
        `Played a second time after a timeout: ${journey} at ${size}, at ${state} (${error}).`,
    ),
  ];
  writeFileSync(
    join(folder, "index.html"),
    pairPage(
      { title, facts, same: taken.size - differ - changed.failed.length },
      {
        pairs,
        added: changed.added.map((name) => ({ name, now: picture(taken.get(name)) })),
        gone: changed.gone.map((name) => ({ name, approved: picture(reference.get(name).hash) })),
        failed: changed.failed.map((name) => ({ name, error: errors[name] })),
      },
    ),
  );
  return { changed, missing };
}

/**
 * Compares the pictures in `out`, a job's whole set of the tree `commit`, with the approved set of `approved` (main,
 * or a stand-in), keeps them, writes the job's page once and the result; returns the result.
 */
export function compareRun({ git, store, out, job, main, commit, head, pull, approved }) {
  const folder = join(store.folder, "runs", job);
  const existing = readJson(join(folder, "result.json"));
  if (existing !== undefined) return existing;
  const { files, errors, browser, unsettled, retried } = picturesIn(out);
  const taken = new Map();
  for (const [name, file] of files)
    taken.set(name, file === null ? null : keep(store, readFileSync(file)).hash);
  const { changed, missing } = writePairs(store, folder, {
    title: `Screens ${pull === undefined ? "" : `of #${pull} `}at ${(head ?? commit).slice(0, 12)}`,
    lead: [
      `${head === undefined ? `Commit ${commit}` : `Head ${head}${pull === undefined ? "" : ` of #${pull}`}, merged with main ${main}`}, pictured by queue job ${job}${browser ? ` in ${browser}` : ""}.`,
    ],
    against: approved === undefined ? `main ${main}` : `${approved} (a stand-in)`,
    taken,
    reference: listAt(git, approved ?? main),
    errors,
    unsettled,
    retried,
  });
  const inputs = inputKey(git, commit);
  const result = {
    job,
    commit,
    inputs,
    main,
    ...(head === undefined ? {} : { head }),
    ...(pull === undefined ? {} : { pull }),
    ...(approved === undefined ? {} : { approved }),
    browser,
    at: new Date().toISOString(),
    pictures: Object.fromEntries(taken),
    errors,
    unsettled,
    retried,
    changed,
    missing,
    page: `${store.url}/runs/${job}/`,
  };
  writeJson(join(folder, "result.json"), result);
  writeJson(join(store.folder, "results", `${inputs}.json`), result);
  if (head !== undefined)
    writeJson(join(store.folder, "heads", `${inputKey(git, head)}.json`), { job });
  return result;
}

/**
 * The page that shows the owner what a landing on `main` changes: the pictures of `result` (what lands) against
 * `before`, main's approved set, whichever main the run was compared with; at `pairs/<key>/`, per run and set, kept
 * once it shows every approved picture of its pairs and while the store keeps them. `{ page, missing }`, `missing` as
 * `writePairs` gives it.
 */
export function landingPage(store, result, before, main) {
  const rows = [...(before ?? [])].map(([name, row]) => [name, row.hash]).sort();
  const key = createHash("sha256")
    .update(JSON.stringify([result.job, result.pictures, rows]))
    .digest("hex")
    .slice(0, 32);
  const folder = join(store.folder, "pairs", key);
  const page = `${store.url}/pairs/${key}/`;
  const written = readJson(join(folder, "page.json"));
  const kept = (hash) => existsSync(join(store.folder, "pictures", `${hash}.png`));
  if (written?.approved.every(kept)) return { page, missing: [] };
  const { changed, missing } = writePairs(store, folder, {
    title: `Screens of what lands on main ${main.slice(0, 12)}`,
    lead: [
      `What lands (picture inputs ${result.inputs.slice(0, 12)}), pictured by queue job ${result.job}${result.browser ? ` in ${result.browser}` : ""}.`,
    ],
    against: `main ${main}`,
    taken: new Map(Object.entries(result.pictures)),
    reference: before,
    errors: result.errors ?? {},
    unsettled: result.unsettled ?? [],
    retried: result.retried ?? [],
  });
  const approved = [...changed.differ, ...changed.gone].map((name) => before.get(name).hash);
  if (missing.length === 0) writeJson(join(folder, "page.json"), { page, approved });
  else rmSync(join(folder, "page.json"), { force: true });
  return { page, missing };
}

/** The result of the latest run of `head` (or of a commit with the same picture inputs), or undefined. */
export function headRun(git, store, head) {
  const pointer = readJson(join(store.folder, "heads", `${inputKey(git, head)}.json`));
  return pointer && readJson(join(store.folder, "runs", pointer.job, "result.json"));
}

/**
 * The run whose pictures `head` records, `{ result, merged }`, `merged` the rows of `head` merged with the run's main;
 * refuses where that merge's picture inputs are not those the run pictured (another head with the same inputs).
 */
export function runToRecord(git, store, head) {
  const result = headRun(git, store, head);
  if (result === undefined)
    throw new Error(`no run of ${head} (or of a commit with the same picture inputs): run first`);
  const tree = mergedTree(git, result.main, head);
  if (inputKey(git, tree) !== result.inputs)
    throw new Error(
      `run ${result.job} pictured ${result.head} on main ${result.main}, whose merge's picture inputs are not ` +
        `those of ${head} merged with it: run ${head} first`,
    );
  return { result, merged: listAt(git, tree) };
}

/** The lines that tell `result`, and what the tree `list` is the rows of has still to record. */
export function resultLines(store, result, list) {
  const { changed } = result;
  const { names } = outstanding(store, result, list);
  const listed = (label, items) => (items.length ? [`  ${label}: ${items.join(", ")}`] : []);
  return [
    `screens of ${(result.head ?? result.commit).slice(0, 12)} on main ${result.main.slice(0, 12)}: ` +
      `${changed.differ.length} differ, ${changed.added.length} new, ${changed.gone.length} gone, ` +
      `${changed.failed.length} not pictured, of ${Object.keys(result.pictures).length}: ${result.page}`,
    ...listed("differ", changed.differ),
    ...listed("new", changed.added),
    ...listed("gone", changed.gone),
    ...changed.failed.map((name) => `  not pictured ${name}: ${result.errors[name]}`),
    names.length === 0
      ? "  recorded: every picture is its approved row's"
      : `  to record (screens.mjs record): ${names.join(", ")}`,
  ];
}

/**
 * Writes into the approved folder under `at` (a checkout's root) the row of each name in `names` (`outstanding`'s):
 * its picture in `pictures`, approval `approval`, or no row where it is not pictured; every other row as `merged`
 * (the set of the head merged with its main) has it. Returns the states written.
 */
export function recordRows(at, names, pictures, merged, approval) {
  const states = new Set(names.map((name) => splitName(name).state));
  for (const state of states) {
    const rows = new Map();
    for (const [name, row] of merged ?? [])
      if (splitName(name).state === state) rows.set(name, { ...row, size: splitName(name).size });
    for (const name of names.filter((each) => splitName(each).state === state)) {
      if (pictures[name] === undefined) rows.delete(name);
      else rows.set(name, { size: splitName(name).size, hash: pictures[name], approval });
    }
    const path = join(at, APPROVED, `${state}.tsv`);
    if (rows.size === 0) rmSync(path, { force: true });
    else {
      mkdirSync(join(at, APPROVED), { recursive: true });
      writeFileSync(path, rowsText(rows.values(), SIZES));
    }
  }
  return [...states].sort();
}

/**
 * The approved folder under `at` anew from `files` (`picturesIn`'s, a whole set), each row's approval `approval`,
 * each picture kept in `store`; the number of states.
 */
export function setRows(at, files, approval, store) {
  const failed = [...files].filter(([, file]) => file === null).map(([name]) => name);
  if (failed.length > 0) throw new Error(`not pictured: ${failed.join(", ")}: no set made`);
  const byState = new Map();
  for (const [name, file] of files) {
    const { state, size } = splitName(name);
    const { hash } = keep(store, readFileSync(file));
    byState.set(state, [...(byState.get(state) ?? []), { size, hash, approval }]);
  }
  rmSync(join(at, APPROVED), { recursive: true, force: true });
  mkdirSync(join(at, APPROVED), { recursive: true });
  for (const [state, rows] of byState) {
    parseRows(state, rowsText(rows, SIZES));
    writeFileSync(join(at, APPROVED, `${state}.tsv`), rowsText(rows, SIZES));
  }
  return byState.size;
}

/**
 * Per picture of several runs' output folders, whether all show the same pixels (`same`), the same screen within
 * rendering noise (`noise`, each `{ name, why }`), or not (`differ`).
 */
export function steadiness(folders, into) {
  const runs = folders.map((folder) => picturesIn(folder, { partial: true }).files);
  const names = [...new Set(runs.flatMap((files) => [...files.keys()]))].sort();
  const differ = [];
  const noise = [];
  let same = 0;
  for (const name of names) {
    const pictures = runs.map((files) => {
      const file = files.get(name);
      return file ? readPng(readFileSync(file)) : null;
    });
    if (pictures.some((picture) => picture === null)) {
      differ.push({ name, why: "not pictured in every run" });
      continue;
    }
    const hashes = pictures.map(pixelHash);
    if (hashes.every((hash) => hash === hashes[0])) {
      same += 1;
      continue;
    }
    const at = hashes.findIndex((hash) => hash !== hashes[0]);
    const { picture, count, box, largest } = differences(pictures[0], pictures[at]);
    if (into) {
      mkdirSync(into, { recursive: true });
      writeFileSync(join(into, `${name}.png`), writePng(picture));
    }
    (pictures.every((each) => alike(pictures[0], each)) ? noise : differ).push({
      name,
      why: `run ${at + 1} differs from run 1 in ${count} pixels, by ${largest} at most, from ${box.left},${box.top} to ${box.right},${box.bottom}`,
    });
  }
  return { same, noise, differ, total: names.length };
}

/**
 * Records in the store the pair pages that landed before the owner saw them, `{ at, pull, address, commit, page }`
 * each, and writes the store's index page of all of them, newest first.
 */
export function recordLanded(store, landed) {
  mkdirSync(store.folder, { recursive: true });
  const path = join(store.folder, LANDED);
  for (const { at, pull, address, commit, page } of landed)
    appendFileSync(path, `${at}\t${pull}\t${address}\t${commit}\t${page}\n`);
  const rows = landedRows(store);
  writeFileSync(join(store.folder, "index.html.new"), landedPage(rows.toReversed()));
  renameSync(join(store.folder, "index.html.new"), join(store.folder, "index.html"));
}

/** The landed pairs the store records, oldest first. */
function landedRows(store) {
  const path = join(store.folder, LANDED);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [at, pull, address, commit, page] = line.split("\t");
      return { at, pull: Number(pull), address, commit, page };
    });
}

/** The lines of the pairs landed since the count in `stamp` (none where it does not exist); writes the new count. */
export function landedSince(store, stamp) {
  const rows = landedRows(store);
  const seen = existsSync(stamp) ? Number(readFileSync(stamp, "utf8").trim()) : 0;
  if (!Number.isInteger(seen) || seen < 0 || seen > rows.length)
    throw new Error(`${stamp}: holds no count of the ${rows.length} landed pairs recorded`);
  writeFileSync(`${stamp}.new`, `${rows.length}\n`);
  renameSync(`${stamp}.new`, stamp);
  return rows
    .slice(seen)
    .map(
      ({ at, pull, commit, page }) =>
        `${at} #${pull} landed as ${commit} before the owner saw it: its pairs ${page}`,
    );
}

function queue(args, env, cwd = root, fine = [0, 1]) {
  const ran = spawnSync(env.SX_JOB || "sx-job", args, { encoding: "utf8", env, cwd });
  if (!fine.includes(ran.status))
    throw new Error(
      `sx-job ${args[0]}: exit ${ran.status}: ${`${ran.stderr ?? ""}${ran.stdout ?? ""}`.trim().split("\n").at(-1)}`,
    );
  return ran;
}

/**
 * The queue job `id` as a pictures job: its state, its output folder, the main it checked out and the commit it
 * pictured (its --patch-from-commit, else that checkout); refuses another command, and a job that pictured more than
 * one commit: a patch of its own, a merge with another tree (--merged-with) or a worktree's changes (--worktree-onto).
 */
export function jobOf(id, env, cwd = root) {
  const [job] = JSON.parse(
    queue(
      [
        "status",
        id,
        "--json",
        "--fields",
        "id,state,exit,result_dir,checkouts,patch_from_commit,patches,merged_with,worktree_onto,command",
      ],
      env,
      cwd,
    ).stdout,
  );
  if (job?.id !== id) throw new Error(`no queue job ${id}`);
  if (JSON.stringify(job.command) !== JSON.stringify(PICTURES_COMMAND))
    throw new Error(
      `queue job ${id} runs ${JSON.stringify(job.command)}, not the pictures command`,
    );
  const main = job.checkouts?.[""];
  if (!SHA.test(main ?? "")) throw new Error(`queue job ${id} has no checkout of one commit`);
  const patched = Object.keys(job.patches ?? {}).filter(
    (tree) => job.patch_from_commit?.[tree] === undefined,
  );
  if (patched.length > 0 || Object.keys(job.merged_with ?? {}).length > 0 || job.worktree_onto)
    throw new Error(
      `queue job ${id} pictured a patch, a merge or a worktree's changes (--worktree-onto), not one commit: only run's jobs (or one commit's) compare`,
    );
  return {
    id,
    state: job.state,
    // (null until the job has ended)
    out: job.result_dir ? join(job.result_dir, "out") : undefined,
    main,
    commit: job.patch_from_commit?.[""] ?? main,
  };
}

/**
 * Submits the pictures job of `commit`, a commit here that descends from `main`, on the desktop worker; its id. It goes
 * first in the queue (`--for review`): a reviewer, the owner or a landing waits for the pictures.
 */
export function submitPictures(env, { owner, campaign, name, main, commit }, cwd = root) {
  const submitted = queue(
    [
      "submit",
      "--host",
      "desktop",
      "--owner",
      owner,
      "--campaign",
      campaign,
      "--name",
      name,
      "--timeout",
      "45m",
      "--for",
      "review",
      "--checkout",
      main,
      ...(commit === main ? [] : ["--patch-from-commit", commit]),
      "--",
      ...PICTURES_COMMAND,
    ],
    env,
    cwd,
  );
  const id = submitted.stdout.trim().split("\n").at(-1);
  if (submitted.status !== 0 || !/^\S+$/u.test(id ?? ""))
    throw new Error(`sx-job submit refused: ${`${submitted.stderr}${submitted.stdout}`.trim()}`);
  return id;
}

const USAGE = `usage: node tools/player-pictures/screens.mjs run|compare|record|set|steady|landed … (this file's header)\n`;

async function main(argv, env) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      pull: { type: "string" },
      head: { type: "string" },
      main: { type: "string" },
      owner: { type: "string" },
      job: { type: "string" },
      approved: { type: "string" },
      approval: { type: "string" },
      into: { type: "string" },
      since: { type: "string" },
    },
  });
  const [command, ...rest] = positionals;
  const store = storeOf(env);
  const git = gitIn(root);
  const pull = values.pull === undefined ? undefined : Number(values.pull);
  if (pull !== undefined && !(Number.isInteger(pull) && pull > 0))
    throw new Error(`--pull takes a pull request's number, not ${values.pull}`);
  const forge = () => forgeFromEnvironment(env);

  if (command === "landed") {
    if (!values.since) throw new Error("landed takes --since FILE");
    for (const line of landedSince(store, values.since)) console.log(line);
    return 0;
  }
  if (command === "steady") {
    if (rest.length < 2) throw new Error("steady takes two output folders or more");
    const { same, noise, differ, total } = steadiness(rest, values.into);
    for (const { name, why } of noise) console.log(`${name}: within noise: ${why}`);
    for (const { name, why } of differ) console.log(`${name}: DIFFERS: ${why}`);
    console.log(
      `steady: ${same} of ${total} pictures the same in all ${rest.length} runs, ${noise.length} within rendering noise, ${differ.length} differ`,
    );
    return differ.length === 0 ? 0 : 1;
  }
  if (command === "set") {
    if (!values.job || !values.approval) throw new Error("set takes --job and --approval");
    const job = jobOf(values.job, env);
    if (job.commit !== job.main) throw new Error(`queue job ${job.id} pictured a patch, not main`);
    const states = setRows(root, picturesIn(job.out).files, values.approval, store);
    console.log(`${APPROVED}: ${states} states written from job ${job.id} of ${job.main}`);
    return 0;
  }
  if (command === "record") {
    if (pull === undefined) throw new Error("record takes --pull");
    if (git(["status", "--porcelain", "--", ":(top)", `:(top,exclude)${APPROVED}`]) !== "")
      throw new Error("record reads the pictures of HEAD: commit or set aside the changes first");
    const { result, merged } = runToRecord(git, store, git(["rev-parse", "HEAD"]));
    const { names, failed } = outstanding(store, result, merged);
    if (failed.length > 0) throw new Error(`not pictured: ${failed.join(", ")}: nothing recorded`);
    const address = `${repositoryUrl(forge())}/pulls/${pull}`;
    const states = recordRows(root, names, result.pictures, merged, address);
    console.log(
      states.length === 0
        ? "nothing to record"
        : `recorded ${names.join(", ")} in ${APPROVED}: commit them`,
    );
    return 0;
  }
  if (command !== "run" && command !== "compare") throw new Error(USAGE);

  let job;
  let head = values.head;
  if (command === "run") {
    if (!values.owner) throw new Error("run takes --owner, the queue owner");
    if (pull !== undefined && head === undefined) {
      const { data } = await forgeRequest(forge(), fetch, "GET", `/pulls/${pull}`);
      head = data.head.sha;
      git(["fetch", "-q", "--no-tags", "origin", `refs/pull/${pull}/head`]);
    }
    if (!SHA.test(head ?? "")) throw new Error("--head (or --pull) names the commit to picture");
    let mainSha = values.main;
    if (mainSha === undefined) {
      git(["fetch", "-q", "--no-tags", "origin", "refs/heads/main"]);
      mainSha = git(["rev-parse", "FETCH_HEAD"]);
    }
    const tree = mergedTree(git, mainSha, head);
    const commit = git([
      "commit-tree",
      tree,
      "-p",
      mainSha,
      "-m",
      `Pictures of ${head} on ${mainSha}`,
    ]);
    const name = `screens-${head.slice(0, 12)}`;
    const id = submitPictures(env, {
      owner: values.owner,
      // (each head's own, so that a stop or a wait by campaign meets no other builder's pictures)
      campaign: name,
      name,
      main: mainSha,
      commit,
    });
    console.log(`pictures of ${head} on main ${mainSha}: queue job ${id}`);
    // (exit 3: not ended within the bound)
    queue(["wait", id, "--max", "55m"], env, root, [0, 1, 3]);
    job = jobOf(id, env);
  } else {
    if (!values.job) throw new Error("compare takes --job");
    if (values.head !== undefined || values.main !== undefined)
      throw new Error(
        "compare reads the head and main from the queue job: it takes no --head or --main",
      );
    job = jobOf(values.job, env);
    if (head === undefined && job.commit !== job.main) {
      // (a run's merge commit names its head)
      head = /^Pictures of ([0-9a-f]{40}) on /u.exec(
        git(["log", "-1", "--format=%s", job.commit]),
      )?.[1];
    }
  }
  if (!["done", "failed", "cancelled"].includes(job.state)) {
    const own = [
      ["--pull", pull],
      ["--approved", values.approved],
    ].filter(([, given]) => given);
    console.log(
      `queue job ${job.id} has not ended (${job.state}). That is no failure, and it stays queued: do not submit it ` +
        `again. To go on, as one background command (timeout 3300000 ms):\n` +
        `sx-job wait ${job.id} --max 50m; node tools/player-pictures/screens.mjs compare --job ${job.id}` +
        own.map(([option, given]) => ` ${option} ${quote(String(given))}`).join(""),
    );
    return 3;
  }
  if (job.out === undefined || !existsSync(join(job.out, "pictures.json")))
    throw new Error(`queue job ${job.id} (${job.state}) left no pictures`);
  const result = compareRun({
    git,
    store,
    out: job.out,
    job: job.id,
    main: job.main,
    commit: job.commit,
    head,
    pull,
    approved: values.approved,
  });
  const rows = listAt(git, job.commit);
  for (const line of resultLines(store, result, rows)) console.log(line);
  const { differ, added, gone } = result.changed;
  if (pull !== undefined && differ.length + added.length + gone.length > 0) {
    await forgeRequest(forge(), fetch, "POST", `/issues/${pull}/comments`, {
      body:
        `Screens at ${head ?? job.commit}: ${differ.length} differ, ${added.length} new, ${gone.length} gone ` +
        `against the approved set: ${result.page}`,
    });
    console.log(`#${pull}: the page is linked in a comment`);
  }
  const { names, failed } = outstanding(store, result, rows);
  return names.length === 0 && failed.length === 0 ? 0 : 1;
}

if (import.meta.main)
  main(process.argv.slice(2), process.env).then(
    (status) => process.exit(status),
    (error) => {
      process.stderr.write(`screens: ${error.message}\n`);
      process.exit(2);
    },
  );
