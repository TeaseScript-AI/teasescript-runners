#!/usr/bin/env node
// Says for each pull request whether its change is still the one its last review read (USAGE). A pull request's change
// is what its head adds to its base. The head the review read is in the first line of the last comment or review that
// begins `Review round <n> (<reviewer>, <head>): <outcome>` (docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md).
//
// Today's base is what the head shares with its base branch's tip and with `main`. The base of the read head is found
// from the forge's record: the branches the pull request was against until the review was posted, and each head those
// branches' own pull requests had by then. When the reviewer read is not on record, so the nearest of those bases counts:
// it leaves the least as read. Where that says `DIFFERS` and the base in force when the review was posted says `same`,
// the line says `cannot tell`, as it does where the record has a gap.
//
// The forge does not say that a change against `main` stands on a list not landed yet. So the nearest commit under a head
// that is another pull request's head is its base too (`unlanded`): today an open one's, and for the read head one that
// had that head by the review. Of today's, each head it had by then counts for the read head as well. Where more than
// one fits, it takes none, and a line that is not `same` names `--on`, which overrules what it finds.
//
// `same` needs both ways: the read change put on today's base gives today's head, and today's change put on the old base
// gives the read head, as Git merges them (alone, the first misses a change of which a part went into the base).

import { execFile, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  commentsAndReviews,
  forgeFromEnvironment,
  forgeList,
  forgeRequest,
  PAGE,
} from "./forge.mjs";

const USAGE = `usage: node tools/issues/reviewed-change.mjs [--on BASE] '#N'...

Prints for each pull request, and for each open one it is stacked on, one line: whether its change is still the one
its last review read.

  same         nothing of the change differs; "but for" names files where only spacing or plain comments do
  DIFFERS      the files that do, and the command that shows how; of many, spacing and comments may count too
  cannot tell  why: no \`Review round\` comment or review names a head, a base is not known for certain, or the two do
               not merge

  --on BASE    what each '#N' stands on beside its base branch, where that has not landed: a pull request ('#M'), a
               branch or a commit. Needed only where a line asks for it: an open pull request's head it finds itself

A moved base alone is no difference. Exit 0: all the same; 1: one differs; 2: one cannot be told, or it could not run.`;

const SAME_CODE = fileURLToPath(new URL("../same-code.mjs", import.meta.url));
const ROUND =
  /^Review round (?<round>\d+)[^(\n]*\((?<reviewer>[^)\n]*)\)(?:: *(?<outcome>[^\n]*))?/u;
const SHOWN = 6;
/** The files `same-code.mjs` reads in one run: each takes three Git processes, and one that differs settles it. */
const READ_AT_ONCE = 20;

/** Why one pull request cannot be told: its line's text. */
class CannotTell extends Error {}

const short = (sha) => sha.slice(0, 10);
const files = (paths) =>
  paths.slice(0, SHOWN).join(", ") +
  (paths.length > SHOWN ? ` and ${paths.length - SHOWN} more` : "");

/** Git in `cwd`, as the functions below ask it. */
function gitIn(cwd) {
  const run = (...args) => spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  const lines = (...args) => {
    const ran = run(...args);
    return ran.status === 0 ? ran.stdout.split("\n").filter(Boolean) : [];
  };
  const has = (sha) => run("cat-file", "-e", `${sha}^{commit}`).status === 0;
  return {
    /** Fetches `branch`'s tip as `origin/<branch>`: false where the remote has none. */
    branch: (branch) =>
      run(
        "fetch",
        "-q",
        "--no-tags",
        "origin",
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      ).status === 0,
    /** What two commits share: the commits none of which holds another. */
    shared: (a, b) => lines("merge-base", "--all", a, b),
    independent: (commits) =>
      commits.length < 2 ? commits : lines("merge-base", "--independent", ...commits),
    contains: (commit, ancestor) =>
      run("merge-base", "--is-ancestor", ancestor, commit).status === 0,
    /** What `main` was at `time`. */
    mainAt: (time) =>
      lines(
        "rev-list",
        "-1",
        "--first-parent",
        ...(time === Infinity ? [] : [`--before=${new Date(time).toISOString()}`]),
        "origin/main",
      )[0],
    /** The commits `head` adds to `bases`, each before those it stands on. */
    added: (head, bases) =>
      lines("rev-list", "--topo-order", head, ...bases.map((base) => `^${base}`)),
    /** Origin's branches and pull requests' heads, each `[sha, ref]`. */
    refs: () =>
      lines("ls-remote", "origin", "refs/heads/*", "refs/pull/*/head").map((line) =>
        line.split("\t"),
      ),
    parent: (commit) => lines("rev-parse", "--verify", "-q", `${commit}^`)[0],
    /** Whether each of `shas` is here, fetched where it was not. */
    present(shas) {
      const missing = shas.filter((sha) => !has(sha));
      for (const sha of missing) run("fetch", "-q", "--no-tags", "origin", sha);
      return missing.every(has);
    },
    /** The tree of `change`'s difference from `from` put on `onto`, and the files in which the two conflict. */
    put(from, onto, change) {
      const ran = run(
        "merge-tree",
        "--write-tree",
        "-z",
        "--name-only",
        `--merge-base=${from}`,
        onto,
        change,
      );
      if (ran.status !== 0 && ran.status !== 1)
        throw new CannotTell(`Git could not merge: ${ran.stderr.trim()}`);
      const [tree, ...rest] = ran.stdout.split("\0");
      return { tree, conflicts: ran.status === 0 ? [] : rest.slice(0, rest.indexOf("")) };
    },
    differing(a, b) {
      const ran = run("diff", "--name-only", "--no-renames", "-z", a, b);
      if (ran.status !== 0) throw new CannotTell(`Git could not compare: ${ran.stderr.trim()}`);
      return ran.stdout.split("\0").filter(Boolean);
    },
    /** A commit of `tree`, for a tool that takes only commits. */
    commitOf: (tree) =>
      lines("-c", "user.name=x", "-c", "user.email=x@x", "commit-tree", "-m", "x", tree)[0],
  };
}

/** What the forge knows of pull requests, each read once. */
function forgeReader(forge, fetch) {
  const ask = (path) => forgeRequest(forge, fetch, "GET", path);
  const get = async (path) => (await ask(path)).data;
  const kept = new Map();
  const once = (key, read) => {
    if (!kept.has(key)) kept.set(key, read());
    return kept.get(key);
  };
  const pull = (number) => once(`pull ${number}`, () => get(`/pulls/${number}`));
  /** The commit a review's short `head` names, also one a later push replaced. */
  const commit = async (head) => {
    try {
      return (await get(`/git/commits/${head}?stat=false&files=false&verification=false`)).sha;
    } catch (error) {
      if (error.status === 404 || error.status === 422) return undefined;
      throw error;
    }
  };
  /** When it was against which branch, oldest first, and each head it had, with when that came. */
  const history = (number) =>
    once(`history ${number}`, async () => {
      const events = [];
      // (past its last page the forge answers null; its count is the page's own)
      for (let page = 1, items; page === 1 || items.length > 0; page += 1) {
        items = (await get(`/issues/${number}/timeline?limit=${PAGE}&page=${page}`)) ?? [];
        events.push(...items);
      }
      const { base, head, created_at: created, state } = await pull(number);
      const of = (type) =>
        events
          .filter((event) => event?.type === type)
          .map((event) => ({ ...event, at: Date.parse(event.created_at) }))
          .toSorted((a, b) => a.at - b.at);
      const moves = of("change_target_branch");
      const branches = [...moves.map((move) => move.old_ref), base.ref].map((branch, at) => ({
        branch,
        from: at === 0 ? Date.parse(created) : moves[at - 1].at,
      }));
      // (a push's commits are those it added, the new head last; a forced one's, the old head and the new)
      const pushes = of("pull_push").map(({ at, body }) => ({ at, ...JSON.parse(body) }));
      const first = pushes[0];
      const heads = [
        {
          at: Date.parse(created),
          sha: first?.commit_ids[0] ?? head.sha,
          before: first !== undefined && !first.is_force_push,
        },
        ...pushes.map(({ at, commit_ids: shas }) => ({ at, sha: shas.at(-1) })),
      ];
      if (state === "open" && heads.at(-1).sha !== head.sha)
        throw new CannotTell(`the forge's record of #${number}'s pushes does not end at its head`);
      return { branches, heads };
    });
  /** Its review rounds, oldest first: each its number, reviewer, outcome, the head it read and when it was posted. */
  const reviews = (number) =>
    once(`reviews ${number}`, async () => {
      // (the forge gives an issue's comments whole, whatever page is asked for)
      const { data: comments, total } = await ask(`/issues/${number}/comments`);
      if (!Array.isArray(comments) || (total !== null && total !== comments.length))
        throw new Error(
          `the forge gave ${comments?.length ?? 0} of #${number}'s ${total} comments`,
        );
      const rounds = [];
      for (const { body, at } of await commentsAndReviews(forge, fetch, number, comments, true)) {
        const { round, reviewer, outcome = "" } = ROUND.exec(body)?.groups ?? {};
        if (round === undefined) continue;
        // (`Astra, f161b8775a and 36bcb322c6`: the last is the head the round ended on)
        const head = reviewer.match(/\b[0-9a-f]{7,40}\b/gu)?.at(-1);
        rounds.push({
          round,
          reviewer: reviewer.split(",")[0].trim(),
          outcome: outcome.trim(),
          at: Date.parse(at),
          sha: head === undefined ? undefined : await commit(head),
          head,
        });
      }
      return rounds;
    });
  /** Every pull request of `branch`, closed ones too. */
  const ofBranch = (branch) =>
    once(`branch ${branch}`, async () => {
      const path = `/pulls?state=all&head=${encodeURIComponent(branch)}`;
      const found = await forgeList(forge, fetch, path);
      return found.filter(({ head, base }) => head.repo_id === base.repo_id);
    });
  return { pull, commit, history, reviews, ofBranch };
}

/**
 * What `head`'s change stands on where its bases are at `tips`, each `{ tip, name }`: the `commits` it shares with them
 * and with `main`, and `on`, how a line names them; `own` where one of them is a tip's and not `main`'s.
 */
function baseOn({ git, head, main, tips }) {
  const names = new Map();
  for (const { tip, name } of [...tips, { tip: main }])
    for (const sha of git.shared(head, tip)) if (!names.has(sha)) names.set(sha, name);
  const commits = git.independent([...names.keys()]);
  const own = commits.find((sha) => !git.contains(main, sha));
  if (tips.length === 0) return { commits, own, on: "main" };
  const at = own ?? commits[0] ?? tips[0].tip;
  const on = `${names.get(at) ?? tips[0].name} at ${short(at)}`;
  return { commits, own, on: commits.length > 1 ? `${on} with main` : on };
}

/** A base's one tree: a commit, or where it is two, as after `main` was merged into the child alone, their merge. */
function treeOf(git, { commits, on }) {
  if (commits.length === 1) return commits[0];
  const merged =
    commits.length === 2 ? git.put(git.shared(...commits)[0], ...commits) : { conflicts: [on] };
  if (merged.conflicts.length > 0)
    throw new CannotTell(`its base is not one commit (${on}: ${commits.map(short).join(", ")})`);
  return merged.tree;
}

/** The caller's `given` base: its `tip`, its `name` in a line and, of a pull request, its `number`. */
async function namedBase({ git, forge, given }) {
  const number = /^#?([1-9]\d{0,5})$/u.exec(given)?.[1];
  if (number !== undefined) {
    const { head } = await forge.pull(number);
    if (git.present([head.sha])) return { tip: head.sha, name: `#${number}`, number };
  } else if (git.branch(given)) return { tip: `origin/${given}`, name: given };
  else if (/^[0-9a-f]{7,40}$/u.test(given)) {
    const tip = await forge.commit(given);
    if (tip !== undefined && git.present([tip])) return { tip, name: "the commit named" };
  }
  throw new Error(`${given}: origin has no such pull request, branch or commit`);
}

/** The base today: what `head` shares with its base branch as it is now, and with the caller's base, `named`. */
async function baseToday({ git, forge, head, branch, named }) {
  const main = git.mainAt(Infinity);
  const tips = [];
  if (branch !== "main") {
    const above = (await forge.ofBranch(branch)).find(({ state }) => state === "open");
    if (!git.branch(branch)) throw new CannotTell(`its base branch, ${branch}, is gone`);
    tips.push({ tip: `origin/${branch}`, name: above === undefined ? branch : `#${above.number}` });
  }
  if (named !== undefined) tips.push(named);
  const base = baseOn({ git, head, main, tips });
  if (base.own === undefined && tips.some(({ tip }) => !git.contains(main, tip)))
    throw new CannotTell(
      `${short(head)} holds nothing of ${tips.map(({ name }) => name).join(" or ")} as that is now: not rebased yet`,
    );
  return base;
}

/** The heads that the pull requests `numbers` had by `time`, oldest first, each `{ tip, name }`. */
async function headsThen({ git, forge, numbers, time }) {
  const heads = [];
  for (const number of numbers)
    for (const { at, sha, before } of (await forge.history(number)).heads) {
      if (at > time) continue;
      if (!git.present([sha]))
        throw new CannotTell(`${short(sha)}, a head #${number} had, cannot be fetched from origin`);
      const tip = before ? git.parent(sha) : sha;
      if (tip !== undefined) heads.push({ at, tip, name: `#${number}` });
    }
  return heads.toSorted((a, b) => a.at - b.at);
}

/**
 * The bases `head` can have been read on by `time`: the `nearest`, and the one `inForce` then (header). The heads that
 * the pull request `named` had by then count, and `found`, what `unlanded` gave for `head`.
 */
async function basesThen({ git, forge, number, head, time, named, found }) {
  const main = git.mainAt(time);
  if (main === undefined) throw new CannotTell("main has no commit from before its last review");
  const bases = [];
  const { branches } = await forge.history(number);
  for (const { branch, from } of branches.filter((each) => each.from <= time)) {
    if (branch === "main") {
      bases.push(baseOn({ git, head, main, tips: [] }));
      continue;
    }
    const pulls = (await forge.ofBranch(branch)).filter(
      ({ created_at: created, closed_at: closed }) =>
        Date.parse(created) <= time && !(closed && Date.parse(closed) < from),
    );
    if (pulls.length === 0)
      throw new CannotTell(`${branch}, its base, had no pull request to tell its head by then`);
    const numbers = pulls.map((above) => above.number);
    for (const tip of await headsThen({ git, forge, numbers, time }))
      bases.push(baseOn({ git, head, main, tips: [tip] }));
  }
  // (of `named`, not its present head: one that came after the review can hold a part of what was read as the change's)
  const numbers = named?.number === undefined ? [] : [named.number];
  const tips = await headsThen({ git, forge, numbers, time });
  if (found !== undefined) tips.push(found);
  bases.push(
    ...tips
      .map((tip) => baseOn({ git, head, main, tips: [tip] }))
      .filter(({ own }) => own !== undefined),
  );
  const holds = (a, b) => b.commits.every((sha) => a.commits.some((it) => git.contains(it, sha)));
  const inForce = bases.at(-1);
  const nearest = bases.findLast((base) => bases.every((other) => holds(base, other)));
  if (nearest === undefined)
    throw new CannotTell(`${short(head)} stands on two heads of its base, neither on the other`);
  if (nearest.own === undefined && inForce.on !== "main")
    throw new CannotTell(`${short(head)} holds no head that its parent is known to have had`);
  return { nearest, inForce };
}

/**
 * The `paths` that differ between the tree `from` and `head` in more than spacing and plain comments. It reads
 * READ_AT_ONCE at a time, and once some do, the paths after those stand in the answer unread.
 */
async function changedCode({ git, cwd, env }, from, head, paths) {
  const trees = [git.commitOf(from), head];
  for (let at = 0; at < paths.length; at += READ_AT_ONCE) {
    const some = paths.slice(at, at + READ_AT_ONCE);
    const args = [SAME_CODE, "--trees", ...trees, ...some];
    const ran = await new Promise((resolve) =>
      execFile(process.execPath, args, { cwd, env, maxBuffer: 1 << 28 }, (error, stdout, stderr) =>
        resolve({ status: error === null ? 0 : error.code, stdout, stderr }),
      ),
    );
    if (ran.status === 0) continue;
    // (1: one differs; 2: one was not compared)
    if (ran.status !== 1 && ran.status !== 2)
      throw new CannotTell(`same-code.mjs could not compare: ${ran.stderr.trim().split("\n")[0]}`);
    const named = ran.stdout.matchAll(
      /^(?:DIFFERS|added|deleted|not compared)(?: \(.*?\))? (.+)$/gmu,
    );
    const found = [...named].map(([, path]) => path).filter((path) => some.includes(path));
    return [...(found.length === 0 ? some : found), ...paths.slice(at + READ_AT_ONCE)];
  }
  return [];
}

/** Whether what `read` adds to `old` is what `now` adds to `today`: `{ verdict, text }`. */
async function compared(how, { old, today, read, now }) {
  const { git } = how;
  const [from, onto] = [treeOf(git, old), treeOf(git, today)];
  for (const [head, base, on] of [
    [read, from, old.on],
    [now, onto, today.on],
  ])
    if (git.differing(base, head).length === 0)
      throw new CannotTell(`${short(head)} changes nothing on ${on}: no change to compare`);
  const { tree, conflicts } = git.put(from, onto, read);
  const show = `git diff ${short(tree)} ${short(now)}`;
  const differing = git.differing(tree, now).filter((path) => !conflicts.includes(path));
  const changed = differing.length === 0 ? [] : await changedCode(how, tree, now, differing);
  if (changed.length > 0) return { verdict: "DIFFERS", text: `${files(changed)}; ${show}` };
  if (conflicts.length > 0)
    throw new CannotTell(
      `what it read does not merge into today's base in ${files(conflicts)}; ${show}`,
    );
  const back = git.put(onto, from, now);
  const less = git.differing(back.tree, read).filter((path) => !differing.includes(path));
  if (less.length === 0)
    return {
      verdict: "same",
      text: differing.length === 0 ? "" : `but for spacing or comments in ${files(differing)}`,
    };
  const showBack = `git diff ${short(back.tree)} ${short(read)}`;
  if (back.conflicts.length > 0)
    throw new CannotTell(
      `today's change does not merge into the base it was read on in ${files(back.conflicts)}; ${showBack}`,
    );
  return {
    verdict: "DIFFERS",
    text: `only less than it read: its base has the rest of ${files(less)}; ${showBack}`,
  };
}

/**
 * What `head` stands on that `base` leaves out and `main` has not: `found`, the pull request open at `time` (else
 * today) that had the nearest commit under it as its head by then; and `asks`, the names to choose from where that is
 * not certain: two that fit, a record with a gap, or a branch without a pull request.
 */
async function unlanded({ git, forge, refs }, { subject, head, base, main, time = Infinity }) {
  const at = new Map();
  for (const [sha, ref] of refs()) at.set(sha, [...(at.get(sha) ?? []), ref]);
  const fits = async (number, sha) => {
    const { closed_at: closed } = await forge.pull(number);
    if (closed && Date.parse(closed) <= time) return false;
    const heads = await headsThen({ git, forge, numbers: [number], time });
    return heads.some(({ tip }) => tip === sha);
  };
  const under = [main, ...base.commits];
  const asks = [];
  let found;
  // (after each that fits, only a commit that it does not hold can be another base)
  let left = null;
  for (const sha of git.added(head, under).slice(1)) {
    if (left !== null && !left.has(sha)) continue;
    const names = at.get(sha) ?? [];
    const pulls = names.map((ref) => /^refs\/pull\/(\d+)\/head$/u.exec(ref)?.[1]).filter(Boolean);
    // (its own head, which can have gone back to a commit of the one read)
    if (pulls.includes(String(subject.number))) continue;
    if (pulls.length === 0 && names.length > 0) asks.push(names[0].slice("refs/heads/".length));
    for (const number of pulls)
      try {
        if (!(await fits(number, sha))) continue;
        asks.push(`#${number}`);
        found ??= { tip: sha, name: `#${number}`, number };
        under.push(sha);
        left = new Set(git.added(head, under));
      } catch (error) {
        if (!(error instanceof CannotTell)) throw error;
        asks.push(`#${number}`);
      }
  }
  const alone = found !== undefined && asks.length === 1;
  if (alone && (base.own === undefined || git.contains(found.tip, base.own)))
    return { found, asks: [] };
  return { found: undefined, asks };
}

/** One pull request's `{ verdict, text }`; `named` is the caller's base. */
async function judge(how, { number, named }) {
  const { git, forge } = how;
  const review = (await forge.reviews(number)).at(-1);
  if (review === undefined) throw new CannotTell("no `Review round` comment or review");
  const round = `round ${review.round}, ${review.reviewer}${review.outcome === "" ? "" : `: ${review.outcome}`}`;
  if (review.sha === undefined)
    throw new CannotTell(
      review.head === undefined
        ? `its last review names no head (${round})`
        : `the forge has no commit ${review.head}, the head its last review read (${round})`,
    );
  const pull = await forge.pull(number);
  const [read, now] = [review.sha, pull.head.sha];
  if (!git.present([read, now]))
    throw new CannotTell(`${short(read)} or ${short(now)} cannot be fetched from origin`);
  const branch = pull.base.ref;
  let today = await baseToday({ git, forge, head: now, branch, named });
  let stands = "";
  let list = named;
  if (named === undefined) {
    const main = git.mainAt(Infinity);
    const { found, asks } = await unlanded(how, { subject: pull, head: now, base: today, main });
    if (found !== undefined) {
      list = found;
      today = await baseToday({ git, forge, head: now, branch, named: found });
      stands = `; stands on ${found.name}, not landed`;
    } else if (asks.length > 0)
      stands = `; may stand on ${files(asks)}, not landed: name which with --on '${asks[0]}'`;
  }
  const reading = { git, forge, number, head: read, time: review.at, named: list };
  let then = await basesThen(reading);
  const { found } = await unlanded(how, {
    subject: pull,
    head: read,
    base: then.nearest,
    main: git.mainAt(review.at),
    time: review.at,
  });
  if (found !== undefined) then = await basesThen({ ...reading, found });
  let told;
  try {
    told = await compared(how, { old: then.nearest, today, read, now });
    if (
      told.verdict === "DIFFERS" &&
      then.inForce.commits.join() !== then.nearest.commits.join() &&
      (await compared(how, { old: then.inForce, today, read, now })).verdict === "same"
    )
      throw new CannotTell(
        `its base moved before the review was posted: the same if read on ${then.inForce.on}, not if on ${then.nearest.on}`,
      );
  } catch (error) {
    if (error instanceof CannotTell) error.message += stands;
    throw error;
  }
  const heads =
    read === now ? `${short(now)} is the head it read` : `read ${short(read)}, now ${short(now)}`;
  const bases =
    then.nearest.on === today.on
      ? `on ${today.on}`
      : `then on ${then.nearest.on}, now on ${today.on}`;
  return {
    verdict: told.verdict,
    text: `${told.text === "" ? "" : `${told.text}; `}${heads}, ${bases} (${round})${told.verdict === "same" && list === undefined ? "" : stands}`,
  };
}

/** Runs the tool on `argv` and gives its exit status (USAGE). */
export async function run(
  argv,
  { env = process.env, fetch = globalThis.fetch, cwd, stdout, stderr },
) {
  if (argv.includes("--help") || argv.includes("-h")) {
    stdout.write(`${USAGE}\n`);
    return 0;
  }
  let on;
  const words = [];
  for (let at = 0; at < argv.length; at += 1)
    if (argv[at] === "--on") on = argv[(at += 1)] ?? "";
    else words.push(argv[at]);
  const numbers = words.map((word) => /^#?([1-9]\d*)$/u.exec(word)?.[1]);
  if (numbers.length === 0 || numbers.includes(undefined) || on === "") {
    stderr.write(`${USAGE}\n`);
    return 2;
  }
  const git = gitIn(cwd);
  if (!git.branch("main")) {
    stderr.write("reviewed-change: origin's main cannot be fetched\n");
    return 2;
  }
  const forge = forgeReader(forgeFromEnvironment(env), fetch);
  const named = on === undefined ? undefined : await namedBase({ git, forge, given: on });
  let read;
  const refs = () => (read ??= git.refs());
  // (a parent's line stands before its child's)
  const chosen = new Set();
  const add = async (number) => {
    const { base } = await forge.pull(number);
    const above = base.ref === "main" ? [] : await forge.ofBranch(base.ref);
    const parent = above.find(({ state }) => state === "open")?.number;
    if (parent !== undefined && !chosen.has(parent) && parent !== number) await add(parent);
    chosen.add(number);
  };
  for (const number of numbers) await add(Number(number));
  let status = 0;
  const told = async (number) => {
    try {
      // (the caller's base is what the pull requests given stand on, not a parent added here, nor itself)
      const own = numbers.includes(String(number)) && named?.number !== String(number);
      return await judge(
        { git, forge, refs, env, cwd },
        { number, named: own ? named : undefined },
      );
    } catch (error) {
      if (!(error instanceof CannotTell)) throw error;
      return { verdict: "cannot tell", text: error.message };
    }
  };
  // (four at once: each may start same-code.mjs, which loads TypeScript)
  const waiting = [...chosen];
  while (waiting.length > 0) {
    const some = waiting.splice(0, 4);
    for (const [at, { verdict, text }] of (await Promise.all(some.map(told))).entries()) {
      status = Math.max(status, { same: 0, DIFFERS: 1, "cannot tell": 2 }[verdict]);
      stdout.write(`#${some[at]} ${verdict}: ${text}\n`);
    }
  }
  return status;
}

if (import.meta.main)
  try {
    const { stdout, stderr } = process;
    process.exitCode = await run(process.argv.slice(2), { cwd: process.cwd(), stdout, stderr });
  } catch (error) {
    process.stderr.write(`reviewed-change: ${error.message}\n`);
    process.exitCode = 2;
  }
