#!/usr/bin/env node
// The number a new entry of the type inference's accepted record takes, and the numbers two pull requests, or a pull
// request and main, each give an entry of their own (#5350):
//
//   node tools/accepted-record/entry-numbers.mjs   (in a checkout whose `origin` is the forge)
//
// It reads the forge's open pull requests (the forge as `tools/issues/forge.mjs` names it), fetches `main` and each
// one's `refs/pull/N/head` from `origin` into refs of this run's own (removed at its end), reads the commits that fetch
// gave, and prints `next: r4-N`, N one above every entry on main and on any open pull request's head. Then one line per
// collision: a number a pull request adds (absent at its merge base with main) that main, or another open pull request
// that also adds it, holds as another entry. Two entries are one where their page and their whole text are equal, as
// after a squash landing; a number at two pull requests' merge base, as in a stack, is no collision. An entry is an
// `r4-N` heading as the citation lint reads it (`entries.mjs`).
//
// The record's pages merge by union (`.gitattributes`), so two pull requests' appended entries join without a conflict;
// that also keeps both sides of two edits of one line, so a change to the README's prose or labels is read again after
// it merges. Two pull requests that take one number before either is pushed join into a doubled heading, or into one
// heading over both entries' lines. The citation lint refuses a doubled heading, and one heading over two entries whose
// Rule, Reason or Source lines begin differently. Two entries whose three opening lines are equal, as one issue's might
// be, can join unrefused; this command names such a pair while both pull requests are open.
//
// It runs git at the checkout's top, from any folder of it.
//
// Exit status: 0 printed; 2 when the forge or git cannot be read, or main holds no entry.

import { spawnSync } from "node:child_process";

import { ForgeError, forgeFromEnvironment, forgeList } from "../issues/forge.mjs";
import { entryHeadings, isRecordPage, RECORD } from "./entries.mjs";

class CannotRun extends Error {}

/** The record's entries in `tree`: each number to its first entry's `{ page, body }`, `page` within the record. */
function entriesIn(git, tree) {
  const entries = new Map();
  const pages = git(["ls-tree", "-r", "--name-only", tree, "--", `${RECORD}/`]).split("\n");
  for (const page of pages.filter(isRecordPage))
    for (const { number, body } of entryHeadings(git(["cat-file", "blob", `${tree}:${page}`])))
      if (!entries.has(number)) entries.set(number, { page: page.slice(RECORD.length + 1), body });
  return entries;
}

/** Prints the next number and the collisions; returns the exit status. */
export async function run({ env = process.env, fetch = globalThis.fetch, stdout, stderr, cwd }) {
  let top = cwd;
  const git = (args) => {
    const done = spawnSync("git", args, { cwd: top, encoding: "utf8", maxBuffer: 1 << 28 });
    if (done.status !== 0) throw new CannotRun(`git ${args.join(" ")}: ${done.stderr.trim()}`);
    return done.stdout;
  };
  try {
    // (`ls-tree` reads a path from the folder it runs in)
    top = git(["rev-parse", "--show-toplevel"]).replace(/\n$/u, "");
    const forge = forgeFromEnvironment(env);
    const open = await forgeList(
      forge,
      fetch,
      "/pulls?state=open",
      (pull) => Number.isSafeInteger(pull?.number) && pull.number > 0,
    );
    const refs = ["refs/heads/main", ...open.map(({ number }) => `refs/pull/${number}/head`)];
    // (so each ref's commit is the one this fetch gave, never one an earlier fetch left in the checkout)
    const space = `refs/entry-numbers/${process.pid}-${Date.now()}`;
    const into = (ref) => `${space}/${ref.slice("refs/".length)}`;
    let fetched;
    try {
      git([
        "fetch",
        "-q",
        "--no-write-fetch-head",
        "origin",
        ...refs.map((ref) => `+${ref}:${into(ref)}`),
      ]);
      fetched = new Map(
        git(["for-each-ref", "--format=%(refname) %(objectname)", `${space}/`])
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split(" ")),
      );
    } finally {
      const made = git(["for-each-ref", "--format=delete %(refname)", `${space}/`]);
      if (made !== "")
        spawnSync("git", ["update-ref", "--stdin"], { cwd: top, input: made, encoding: "utf8" });
    }
    const byTree = new Map();
    const entriesAt = (commit) => {
      const tree = git(["rev-parse", `${commit}^{tree}`]).trim();
      if (!byTree.has(tree)) byTree.set(tree, entriesIn(git, tree));
      return byTree.get(tree);
    };
    const at = (ref) => {
      const sha = fetched.get(into(ref));
      if (sha === undefined) throw new CannotRun(`the fetch gave no ${ref}`);
      return sha;
    };
    const main = at("refs/heads/main");
    const onMain = entriesAt(main);
    if (onMain.size === 0) throw new CannotRun(`main (${main}) holds no ${RECORD} entry`);
    const pulls = open
      .sort((a, b) => a.number - b.number)
      .map(({ number }) => {
        const sha = at(`refs/pull/${number}/head`);
        const own = entriesAt(sha);
        const before = entriesAt(git(["merge-base", sha, main]).trim());
        return { number, sha, own, added: [...own.keys()].filter((n) => !before.has(n)) };
      });
    const numbers = [...onMain.keys(), ...pulls.flatMap(({ own }) => [...own.keys()])].map(Number);
    const lines = [`next: r4-${Math.max(0, ...numbers) + 1}`];
    const same = (a, b) => a.page === b.page && a.body === b.body;
    for (const [index, pull] of pulls.entries())
      for (const n of pull.added) {
        const mine = pull.own.get(n);
        const landed = onMain.get(n);
        if (landed !== undefined && !same(mine, landed))
          lines.push(
            `#${pull.number} adds r4-${n} (${mine.page}), which main holds as another entry (${landed.page})`,
          );
        for (const other of pulls.slice(index + 1)) {
          const theirs = other.own.get(n);
          if (!other.added.includes(n) || same(mine, theirs)) continue;
          if (entriesAt(git(["merge-base", pull.sha, other.sha]).trim()).has(n)) continue;
          lines.push(
            `#${pull.number} and #${other.number} each add r4-${n} (${mine.page}, ${theirs.page})`,
          );
        }
      }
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
