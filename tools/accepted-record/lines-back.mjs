// The lines that a merge left in, or brought back into, the type inference's accepted record. Its pages merge by union
// (`.gitattributes`), which keeps both sides of two edits of one place without a conflict: a line that a change takes
// out can stay where `main` edited the line beside it, and in a rebase commit by commit a line that one commit adds and
// a later one takes out can come back (Q-773, #8712).

import { spawnSync } from "node:child_process";

/** The accepted record's folder of pages. */
export const RECORD = "docs/specifications/type-inference-accepted-record";

/**
 * The lines of the record's pages that a commit of `base`..`old` took out, that `old` does not hold (so often) and `head`,
 * the same change moved or squashed, does: each `{ page, line, text }`, in the pages' order. What `onto`, the commit it
 * was put on, if given, holds more of than `base` is not the change's. None where Git cannot read them.
 */
export function linesBack({ cwd, env }, { base, old, head, onto = base }) {
  const git = (...args) =>
    spawnSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: 1 << 28 }).stdout ?? "";
  const linesOf = (rev, page) => git("show", `${rev}:${page}`).split("\n");
  const removed = new Map();
  let page;
  const diff = [
    "-p",
    "-U0",
    "--format=",
    "--no-renames",
    "--no-ext-diff",
    "--no-color",
    "--src-prefix=a/",
  ];
  for (const line of git("log", ...diff, `${base}..${old}`, "--", RECORD).split("\n"))
    if (line.startsWith("--- ")) page = line.slice("--- a/".length);
    else if (line.startsWith("-") && line.slice(1).trim() !== "") {
      if (!removed.has(page)) removed.set(page, new Set());
      removed.get(page).add(line.slice(1));
    }
  const count = (lines, text) => lines.filter((each) => each === text).length;
  return [...removed].flatMap(([page, texts]) => {
    const [had, has, before, below] = [old, head, base, onto].map((rev) => linesOf(rev, page));
    const others = (text) => Math.max(0, count(below, text) - count(before, text));
    return has.flatMap((text, at) =>
      texts.has(text) && count(has, text) > count(had, text) + others(text)
        ? [{ page, line: at + 1, text }]
        : [],
    );
  });
}
