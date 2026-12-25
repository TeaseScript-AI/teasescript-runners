#!/usr/bin/env node
// The number a new entry of the type inference's accepted record takes, and the numbers two pull requests, or a pull
// request and main, each give an entry of their own (#5350):
//
//   node tools/accepted-record/entry-numbers.mjs   (in a checkout whose `origin` is the forge)
//
// It lists the forge's open pull requests (the forge as `tools/issues/forge.mjs` names it), asks `origin` for the heads
// of `main` and of each one's `refs/pull/N/head`, fetches those that are not here, into no ref, and prints
// `next: r4-N`, N one above every entry on main and on any open pull request's head. Then one line per
// collision: a number a pull request adds (absent at its merge base with main) that main, or another open pull request
// that also adds it, holds as another entry. Two entries are one where their page and their whole text are equal, as
// after a squash landing; a number at two pull requests' merge base, as in a stack, is no collision. An entry is an
// `r4-N` heading as the citation lint reads it (`entries.mjs`).
//
// Reading the pages' Markdown is most of the work, so `entry-numbers.json` in the repository's Git folder, which its
// worktrees share, keeps what each page of the last run held, by the page's blob and by what read it (`readerOf`).
//
// The record's pages merge by union (`.gitattributes`), so two pull requests' appended entries join without a conflict;
// that also keeps both sides of two edits of one line, so a change to the README's prose or labels is read again after
// it merges. Two pull requests that take one number before either is pushed join into a doubled heading, or into one
// heading over both entries' lines. The citation lint refuses a doubled heading, and one heading over two entries of
// which any of the lines that begin a part (`PARTS`) differs. Two entries whose opening lines are all equal, as one
// issue's might be, can join unrefused; this command names such a pair while both pull requests are open.
//
// It runs git at the checkout's top, from any folder of it.
//
// Exit status: 0 printed; 2 when the forge or git cannot be read, or main holds no entry.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ForgeError, forgeFromEnvironment, forgeRequest, PAGE } from "../issues/forge.mjs";
import { entryHeadings, isRecordPage, RECORD } from "./entries.mjs";

/** How many Git processes, and how many of the list's pages, are asked for at once. */
const AT_ONCE = 8;
const PAGES_AT_ONCE = 4;
/** How often it reads a list that changes under it. */
const TRIES = 3;
/** The empty tree, which every repository has: against it `diff-tree` lists a tree whole. */
const EMPTY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

class CannotRun extends Error {}

const digest = (...parts) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex");
};

/** What decides how a page is read: the two modules that do, and the installed parser's versions. */
function readerOf() {
  const read = (path) => readFileSync(new URL(path, import.meta.url));
  return digest(
    read("entries.mjs"),
    read("../repository-checks/markdown.mjs"),
    read("../../pnpm-lock.yaml"),
  );
}

/** Git at `cwd`: what it prints for `args`, given `input`. */
const gitIn = (cwd) => (args, input) =>
  new Promise((done, failed) => {
    const child = execFile(
      "git",
      args,
      { cwd, encoding: "utf8", maxBuffer: 1 << 28 },
      (error, stdout, stderr) => {
        if (error === null) done(stdout);
        else
          failed(
            new CannotRun(`git ${args.slice(0, 9).join(" ")}: ${stderr.trim() || error.message}`),
          );
      },
    );
    // (a Git that ends before it has read its input says why by its status)
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

/** `give` of each of `items`, in order, AT_ONCE at a time. */
async function each(items, give) {
  const results = [];
  const waiting = items.entries();
  const work = async () => {
    for (const [at, item] of waiting) results[at] = await give(item);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return results;
}

/**
 * The open pull requests' numbers, ascending: the first pages at once, since the forge takes seconds for each. One that
 * closes between two pages' answers moves another off both: then the counts differ, and it reads the list again.
 */
async function openPulls(forge, fetch, tries = TRIES) {
  const pulls = new Set();
  const totals = new Set();
  for (let first = 1, total = Infinity; (first - 1) * PAGE < total; first += PAGES_AT_ONCE) {
    const pages = Array.from({ length: PAGES_AT_ONCE }, (_, at) => first + at);
    const replies = await Promise.all(
      pages.map(async (page) => {
        const path = `/issues?type=pulls&state=open&limit=${PAGE}&page=${page}`;
        const reply = await forgeRequest(forge, fetch, "GET", path);
        const valid = (pull) => Number.isSafeInteger(pull?.number) && pull.number > 0;
        if (!Array.isArray(reply.data) || !reply.data.every(valid) || reply.total === null)
          throw new ForgeError(
            `GET ${path}: the forge did not answer with a counted list of pulls`,
          );
        return reply;
      }),
    );
    for (const reply of replies) {
      totals.add(reply.total);
      for (const { number } of reply.data) pulls.add(number);
    }
    total = Math.max(...totals);
  }
  if (totals.size === 1 && totals.has(pulls.size)) return [...pulls].sort((a, b) => a - b);
  if (tries > 1) return openPulls(forge, fetch, tries - 1);
  throw new ForgeError(`the list of open pull requests changed at each of ${TRIES} readings`);
}

/**
 * Reads the record's entries at commits: `entriesAt(commits)` gives for each a map of number to its first entry's
 * `{ page, body }`, `page` within the record and `body` its text's digest. `keep` writes what it read for the next run.
 */
async function recordReader(git) {
  const folder = (await git(["rev-parse", "--path-format=absolute", "--git-common-dir"])).trimEnd();
  const path = join(folder, "entry-numbers.json");
  const reader = readerOf();
  let known = {};
  try {
    const kept = JSON.parse(readFileSync(path, "utf8"));
    if (kept.reader === reader) known = kept.pages;
  } catch {
    // (none yet, or not whole: every page is read)
  }
  const used = {};
  let parsed = 0;
  const byTree = new Map();
  async function entriesAt(commits) {
    const names = commits.map((commit) => `${commit}:${RECORD}\n`).join("");
    // (a commit without the record has no tree there)
    const trees = (await git(["cat-file", "--batch-check=%(objectname)"], names))
      .trimEnd()
      .split("\n")
      .map((line) => (/^[0-9a-f]+$/u.test(line) ? line : undefined));
    const fresh = [...new Set(trees)].filter((tree) => tree !== undefined && !byTree.has(tree));
    const listed = await git(
      ["diff-tree", "-r", "-z", "--stdin"],
      fresh.map((tree) => `${EMPTY} ${tree}\n`).join(""),
    );
    // (a line `<empty> <tree>`, then for each file its modes, blobs and status, and its path)
    const files = new Map(fresh.map((tree) => [tree, []]));
    const fields = listed.split("\0");
    let of;
    for (let at = 0; at < fields.length - 1;) {
      const started = /^[0-9a-f]+ ([0-9a-f]+)\n/u.exec(fields[at]);
      if (started !== null) {
        of = files.get(started[1]);
        fields[at] = fields[at].slice(started[0].length);
      }
      const page = fields[at + 1];
      if (isRecordPage(`${RECORD}/${page}`)) of.push({ page, blob: fields[at].split(" ")[3] });
      at += 2;
    }
    for (const [tree, pages] of files) {
      const entries = new Map();
      for (const { page, blob } of pages) {
        used[blob] ??= known[blob];
        if (used[blob] === undefined) {
          parsed += 1;
          used[blob] = entryHeadings(await git(["cat-file", "blob", blob])).map(
            ({ number, body }) => [number, digest(body)],
          );
        }
        for (const [number, body] of used[blob])
          if (!entries.has(number)) entries.set(number, { page, body });
      }
      byTree.set(tree, entries);
    }
    return trees.map((tree) => byTree.get(tree) ?? new Map());
  }
  function keep() {
    if (parsed === 0) return;
    try {
      const written = `${path}.${process.pid}`;
      writeFileSync(written, JSON.stringify({ reader, pages: used }));
      renameSync(written, path);
    } catch {
      // (a Git folder it cannot write in: the next run reads them again)
    }
  }
  return { entriesAt, keep };
}

/** Prints the next number and the collisions; returns the exit status. */
export async function run({ env = process.env, fetch = globalThis.fetch, stdout, stderr, cwd }) {
  try {
    // (a commit's path is read from the checkout's top)
    const top = (await gitIn(cwd)(["rev-parse", "--show-toplevel"])).replace(/\n$/u, "");
    const git = gitIn(top);
    const open = await openPulls(forgeFromEnvironment(env), fetch);
    const refs = ["refs/heads/main", "refs/pull/*/head"];
    const heads = new Map(
      (await git(["ls-remote", "origin", ...refs]))
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t").toReversed()),
    );
    const at = (ref) => {
      const sha = heads.get(ref);
      if (sha === undefined) throw new CannotRun(`origin has no ${ref}`);
      return sha;
    };
    const main = at("refs/heads/main");
    const pulls = open.map((number) => ({ number, sha: at(`refs/pull/${number}/head`) }));
    const shas = [...new Set([main, ...pulls.map(({ sha }) => sha)])];
    const here = await git(["cat-file", "--batch-check"], `${shas.join("\n")}\n`);
    const missing = shas.filter((sha) => !here.includes(`${sha} commit `));
    if (missing.length > 0)
      await git(["fetch", "-q", "--no-tags", "--no-write-fetch-head", "origin", ...missing]);
    const { entriesAt, keep } = await recordReader(git);
    const [onMain, ...owns] = await entriesAt([main, ...pulls.map(({ sha }) => sha)]);
    if (onMain.size === 0) throw new CannotRun(`main (${main}) holds no ${RECORD} entry`);
    const numbers = [onMain, ...owns].flatMap((entries) => [...entries.keys()]).map(Number);
    const lines = [`next: r4-${Math.max(0, ...numbers) + 1}`];
    const same = (a, b) => a.page === b.page && a.body === b.body;
    // (only a number held as two entries can collide: only its holders' merge bases are asked for)
    const first = new Map();
    const disputed = new Set();
    for (const entries of [onMain, ...owns])
      for (const [n, entry] of entries)
        if (!first.has(n)) first.set(n, entry);
        else if (!same(first.get(n), entry)) disputed.add(n);
    const mergeBase = async (a, b) => (await git(["merge-base", a, b])).trim();
    const holders = pulls
      .map((pull, index) => ({ ...pull, own: owns[index] }))
      .filter(({ own }) => [...own.keys()].some((n) => disputed.has(n)));
    const befores = await entriesAt(await each(holders, ({ sha }) => mergeBase(sha, main)));
    for (const [index, holder] of holders.entries())
      holder.added = [...holder.own.keys()].filter(
        (n) => disputed.has(n) && !befores[index].has(n),
      );
    const pairs = [];
    for (const [index, pull] of holders.entries())
      for (const n of pull.added)
        for (const other of holders.slice(index + 1))
          if (other.added.includes(n) && !same(pull.own.get(n), other.own.get(n)))
            pairs.push({ pull, other, n });
    const between = [...new Set(pairs.map(({ pull, other }) => `${pull.sha} ${other.sha}`))];
    const shared = await entriesAt(await each(between, (two) => mergeBase(...two.split(" "))));
    const atBase = new Map(between.map((two, index) => [two, shared[index]]));
    for (const pull of holders)
      for (const n of pull.added) {
        const { page } = pull.own.get(n);
        const landed = onMain.get(n);
        if (landed !== undefined && !same(pull.own.get(n), landed))
          lines.push(
            `#${pull.number} adds r4-${n} (${page}), which main holds as another entry (${landed.page})`,
          );
        for (const pair of pairs)
          if (pair.pull === pull && pair.n === n)
            if (!atBase.get(`${pull.sha} ${pair.other.sha}`).has(n))
              lines.push(
                `#${pull.number} and #${pair.other.number} each add r4-${n} (${page}, ${pair.other.own.get(n).page})`,
              );
      }
    keep();
    stdout.write(`${lines.join("\n")}\n`);
    return 0;
  } catch (error) {
    stderr.write(
      `${error instanceof CannotRun || error instanceof ForgeError ? error.message : error.stack}\n`,
    );
    return 2;
  }
}

if (import.meta.main)
  process.exitCode = await run({
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
  });
