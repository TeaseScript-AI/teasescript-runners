import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { isolateGit } from "../fixture-git.mjs";
import { heldBase, stackOrder } from "./stacks.mjs";

isolateGit();

const TEMP = mkdtempSync(join(tmpdir(), "stacks-"));
after(() => rmSync(TEMP, { recursive: true, force: true }));

const LINES = Array.from({ length: 30 }, (_, line) => `line ${line}`);
/** A file's text with these of its lines written anew. */
const withLines = (changed) => LINES.map((line, at) => `${changed[at] ?? line}\n`).join("");

/**
 * A repository whose main holds x.txt and y.txt: `change(from, { file: lines }, …merged)` commits those files on `from`,
 * the commits `merged` merged in, and gives the commit; `said(changes)` what `stackOrder` says of them, by their names.
 */
function repository() {
  const cwd = mkdtempSync(join(TEMP, "case-"));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const change = (from, files, ...merged) => {
    if (from !== undefined) git("checkout", "-q", "--detach", from);
    for (const commit of merged) git("merge", "-q", "--no-edit", commit);
    for (const [file, lines] of Object.entries(files))
      writeFileSync(join(cwd, file), withLines(lines));
    git("add", ".");
    git("commit", "-q", "--allow-empty", "-m", "A change");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const main = change(undefined, { "x.txt": {}, "y.txt": {}, "z.txt": {} });
  const move = (from, file, to, lines) => {
    git("checkout", "-q", "--detach", from);
    git("mv", file, to);
    return change(undefined, { [to]: lines });
  };
  const spawn = (args) => spawnSync("git", args, { cwd, encoding: "utf8" });
  const said = (changes, onto = main) =>
    stackOrder(
      { spawn, git: (args) => git(...args), histories: new Map() },
      Object.entries(changes).map(([key, head]) => ({ key, head })),
      onto,
    );
  return { main, change, said, move, git, spawn };
}

const HEADING =
  "an order to stack them in, with the fewest conflicts (two that share a path land only with one standing on the other):";

test("an order for changes that share paths keeps a stack's own, meets the fewest conflicts and names each with its two changes and path; pairs that merge are told from them (#8711)", () => {
  const { main, change, said } = repository();
  const low = change(main, { "x.txt": { 2: "low" } });
  const changes = {
    // (its two lines conflict with one of each of the next two: last, it meets both at once)
    "#1": change(main, { "x.txt": { 10: "one", 20: "one" } }),
    "#2": change(main, { "x.txt": { 10: "two" } }),
    "#3": change(main, { "x.txt": { 20: "three" } }),
    // (a stack, listed with its top first, that merges with each of those)
    "#5": change(low, { "x.txt": { 2: "low", 5: "top" } }),
    "#4": low,
    "#6": change(main, { "y.txt": { 1: "alone" } }),
    // (already on main, or not here)
    "#7": main,
    "#8": "f".repeat(40),
  };
  const { lines, atPath } = said(changes);
  assert.deepEqual(lines, [
    HEADING,
    "  #2 #3 #1 #4 #5",
    "    #1 conflicts with #2 in x.txt",
    "    #1 conflicts with #3 in x.txt",
    "  side by side: #6",
  ]);
  assert.deepEqual(
    [
      ["#1", "#2"],
      ["#3", "#1"],
      ["#2", "#3"],
      ["#1", "#6"],
    ].map(([a, b]) => atPath(a, b, "x.txt")),
    [" and conflict there", " and conflict there", ", which merges", ""],
  );
  // (stacked so, or sharing no path, there is nothing to say)
  const stacked = change(changes["#2"], {}, changes["#3"]);
  assert.deepEqual(said({ "#2": changes["#2"], "#3": stacked, "#6": changes["#6"] }).lines, []);
});

test("a conflict that a stacked change only inherits is named below it, one of its own in the same file too; what conflicts with main is said to be unknown (#8711)", () => {
  const { main, change, said } = repository();
  const low = change(main, { "x.txt": { 2: "low" } });
  const changes = {
    "#1": low,
    "#2": change(low, { "x.txt": { 2: "low", 20: "top" } }),
    "#3": change(main, { "x.txt": { 2: "other" }, "y.txt": { 1: "other" } }),
  };
  const inherited = [HEADING, "  #1 #2 #3", "    #3 conflicts with #1 in x.txt"];
  const { lines, atPath } = said(changes);
  assert.deepEqual(lines, inherited);
  assert.equal(atPath("#2", "#3", "x.txt"), " and conflict there");
  // (one more conflict with the top alone: last, the third meets both at once)
  const both = change(main, { "x.txt": { 2: "other", 20: "other" } });
  assert.deepEqual(said({ "#1": low, "#3": both, "#2": changes["#2"] }).lines, [
    ...inherited,
    "    #3 conflicts with #2 in x.txt",
  ]);
  const moved = change(main, { "y.txt": { 1: "main" } });
  const onMoved = said(changes, moved);
  assert.deepEqual(onMoved.lines, [
    "#3 conflicts with main in y.txt: whether it conflicts with another there is not known",
    ...inherited,
  ]);
  assert.match(
    said({ ...changes, "#4": both }, change(main, { "x.txt": { 2: "main" } })).atPath(
      "#3",
      "#4",
      "x.txt",
    ),
    /not known/u,
  );
  // (a head that merged the main of now)
  const newer = change(changes["#2"], { "z.txt": { 1: "newer" } }, moved);
  assert.deepEqual(said({ ...changes, "#2": newer }, moved).lines, onMoved.lines);
});

test("two changes on one lower change are compared from it; of two orders with as many conflicting files the one with fewer changes to resolve is taken; a moved file's conflict is named where it is (#8711)", () => {
  const { main, change, said, move } = repository();
  const low = { 5: "low", 6: "low", 7: "low" };
  const on = change(main, { "x.txt": low });
  const beside = {
    "#1": on,
    "#2": change(on, { "x.txt": { ...low, 4: "two" } }),
    "#3": change(on, { "x.txt": { ...low, 8: "three" } }),
  };
  assert.deepEqual(said(beside).lines, [HEADING, "  #1 #2 #3"]);
  const first = {
    "#1": change(main, { "x.txt": { 1: "one" }, "y.txt": { 1: "one" } }),
    "#2": change(main, { "x.txt": { 1: "two" } }),
    "#3": change(main, { "y.txt": { 1: "three" } }),
  };
  assert.equal(said(first).lines[1], "  #2 #3 #1");
  const moves = { "#1": move(main, "x.txt", "moved.txt", { 1: "one" }), "#2": first["#2"] };
  const { lines, atPath } = said(moves);
  assert.equal(lines.at(-1), "    #2 conflicts with #1 in moved.txt");
  assert.equal(atPath("#1", "#2", "x.txt"), " and conflict in moved.txt");
});

test("a change that another one's branch merged with an earlier listed one is to be listed at that merge (#8711)", () => {
  const { main, change, said } = repository();
  const first = change(main, { "x.txt": { 2: "first" } });
  const second = change(main, { "y.txt": { 2: "second" } });
  const merge = change(first, {}, second);
  const top = change(merge, { "y.txt": { 2: "second", 3: "top" } });
  const changes = { "#1": first, "#2": second, "#3": top };
  assert.match(
    said(changes).lines[0],
    /^#2: list it at [0-9a-f]{40}, where it is merged with #1, not at its own head [0-9a-f]{40}$/u,
  );
  const at = said(changes).lines[0].split(" ")[4].slice(0, 40);
  assert.deepEqual(said({ ...changes, "#2": at }).lines, []);
  // (a merge above work of its own is no head for the second)
  const own = change(first, { "z.txt": { 2: "third" } });
  const later = change(change(own, {}, second), { "z.txt": { 2: "third", 9: "third" } });
  const { lines } = said({ ...changes, "#3": later });
  assert.match(lines[0], /^#2: merge #1 into it and list that merge: /u);
  assert.equal(lines.length, 1);
});

test("a change stacked on a branch is compared with all that HEAD holds of that branch and of main, however either took main in or moved on (#9691)", () => {
  for (const [name, ...steps] of [
    ["nothing moved"],
    ["the lower branch has new commits", ["lower"]],
    ["the lower branch took main in", ["main"], ["lower", "main"]],
    ["the upper branch took main in", ["main"], ["upper", "main"]],
    ["both took the same main in", ["main"], ["lower", "main"], ["upper", "main"]],
    ["the upper a newer main", ["main"], ["lower", "main"], ["main"], ["upper", "main"]],
    ["the lower a newer main", ["main"], ["upper", "main"], ["main"], ["lower", "main"]],
    [
      "the upper took the lower in again, with its main",
      ["main"],
      ["lower", "main"],
      ["upper", "lower"],
    ],
    [
      "and then a newer main",
      ["main"],
      ["lower", "main"],
      ["upper", "lower"],
      ["main"],
      ["upper", "main"],
    ],
    [
      "both took main in, then the lower has new commits",
      ["main"],
      ["lower", "main"],
      ["lower"],
      ["upper", "main"],
    ],
  ]) {
    const cwd = mkdtempSync(join(TEMP, "held-"));
    let steppedAt = 1_700_000_000;
    // (each commit a minute later than the one before: which common commit Git names first goes by their times)
    const git = (...args) => {
      const date = `${steppedAt} +0000`;
      const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
    };
    const step = (branch, from) => {
      steppedAt += 60;
      git("switch", "-q", branch);
      if (from !== undefined) return git("merge", "-q", "--no-edit", from);
      writeFileSync(join(cwd, `${branch}-${steppedAt}`), "");
      git("add", ".");
      return git("commit", "-q", "-m", branch);
    };
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "start");
    for (const branch of ["lower", "upper"]) {
      git("switch", "-q", "-c", branch);
      step(branch);
    }
    for (const [branch, from] of steps) step(branch, from);
    git("switch", "-q", "upper");
    const spawn = (args) => spawnSync("git", args, { cwd, encoding: "utf8" });
    const { base, refusal } = heldBase({ spawn }, "lower", "main");
    assert.equal(refusal, undefined, name);
    assert.match(git("diff", "--name-only", base, "HEAD"), /^upper-\d+$/u, name);
    // (a base on main is HEAD's merge base with it, as before)
    assert.equal(heldBase({ spawn }, "main", "main").base, git("merge-base", "HEAD", "main"), name);
  }
});

test("a base branch rewritten since HEAD took it in is refused, and its head from before is not (#9691)", () => {
  const { main, change, git, spawn } = repository();
  const old = change(main, { "x.txt": { 2: "lower" } });
  const upper = change(old, { "y.txt": { 2: "upper" } });
  const newer = change(main, { "z.txt": { 2: "main" } });
  git("checkout", "-q", "--detach", newer);
  git("cherry-pick", old);
  const rebased = git("rev-parse", "HEAD");
  git("checkout", "-q", "--detach", upper);
  assert.equal(
    heldBase({ spawn }, rebased, newer).refusal,
    `HEAD holds other copies of commits of ${rebased}, as after a rebase: rebase onto it, or give its head from before as --base`,
  );
  assert.equal(heldBase({ spawn }, old, newer).base, old);
});
