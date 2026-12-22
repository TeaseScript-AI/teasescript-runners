// Writes `pure-move-check.mjs`'s `--declare` file for a move: each line the check lists as unadmitted, declared with
// the reason given for its file.
//
//   node tools/moves/pure-move-declare.mjs BASE OUT [--declare KEPT] FILE=REASON…
//
// It runs the check on the committed change from `git merge-base BASE HEAD` to `HEAD`, as `pure-move-check.mjs BASE
// [--declare KEPT]` does, and writes OUT, a JSON array: KEPT's entries as they are, then `{ "file", "side", "text",
// "reason" }` for each line still unadmitted, in the check's order: the line's text as the check read it from that
// side's blob, its file as the check names it on that side (a removed line of a renamed file by its old path). FILE
// ends at the first `=`, so a path holding `=` cannot be named. Read the lines first (`pure-move-check.mjs BASE` lists
// them): a reason states why that file's lines changed, and this tool does not judge it. Refused imports, bindings and
// whole files are not written: declare those by hand in KEPT, and after each new commit the same call writes OUT again.
//
// Cannot run, leaving OUT as it was (exit 2): usage; KEPT the file OUT names; BASE no commit; a FILE given twice, or one
// with an empty reason or a line break in it; a file with an unadmitted line and no reason, or a reason for a file with
// none (each named); the check cannot run (KEPT malformed among them); OUT cannot be written. On success it prints each
// file with its count of lines, `K kept: KEPT` with KEPT, then `N declarations: OUT`.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { MovedLinesUnreadable } from "./moved-lines.mjs";
import { CannotRun, declarationsOf } from "./pure-move-declarations.mjs";
import { checkMove } from "./pure-move-check.mjs";

const USAGE =
  "usage: node tools/moves/pure-move-declare.mjs BASE OUT [--declare KEPT] FILE=REASON…";

/**
 * The file `name` is read through, links and `..` followed as the system does (Node's own `realpathSync` takes `..`
 * first, as written), or `name` resolved where none is.
 */
function realOf(name) {
  try {
    return realpathSync.native(name);
  } catch {
    return path.resolve(name);
  }
}

/** The declarations for `unadmitted` (the check's lines), with `reasons` (FILE to REASON); throws `CannotRun`. */
function declarationsFor(unadmitted, reasons) {
  const files = new Set(unadmitted.map((line) => line.file));
  const unexplained = [...files].filter((file) => !reasons.has(file));
  const unused = [...reasons.keys()].filter((file) => !files.has(file));
  if (unexplained.length > 0 || unused.length > 0)
    throw new CannotRun(
      [
        ...unexplained.map((file) => `${file}: unadmitted lines and no reason`),
        ...unused.map((file) => `${file}: a reason, but no unadmitted line`),
      ].join("\n"),
    );
  return unadmitted.map(({ file, side, text }) => ({
    file,
    side,
    text,
    reason: reasons.get(file),
  }));
}

/** Runs the tool with `argv`; returns the exit status. */
function main(argv) {
  const args = [...argv];
  const at = args.indexOf("--declare");
  const kept = at === -1 ? null : args[at + 1];
  if (at !== -1) args.splice(at, 2);
  const [base, out, ...pairs] = args;
  try {
    if (
      base === undefined ||
      out === undefined ||
      kept === undefined ||
      args.some((arg) => arg.startsWith("-"))
    )
      throw new CannotRun(USAGE);
    // (the rename replaces OUT's own entry in its folder, links in the folder's path followed)
    if (kept !== null && realOf(kept) === path.join(realOf(path.dirname(out)), path.basename(out)))
      throw new CannotRun(
        `${out}: OUT is KEPT, whose entries it would then keep as written by hand`,
      );
    const reasons = new Map();
    for (const pair of pairs) {
      const at = pair.indexOf("=");
      const [file, reason] = [pair.slice(0, at), pair.slice(at + 1)];
      if (at <= 0) throw new CannotRun(`${pair}: not FILE=REASON\n${USAGE}`);
      if (reasons.has(file)) throw new CannotRun(`${file}: given twice`);
      if (reason.trim() === "" || /[\r\n\u2028\u2029]/u.test(reason))
        throw new CannotRun(`${file}: a reason is one clause on one line`);
      reasons.set(file, reason);
    }
    try {
      execFileSync("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], {
        stdio: "ignore",
      });
    } catch {
      throw new CannotRun(`${base}: not a commit`);
    }
    const keeping = kept === null ? [] : declarationsOf(kept);
    const written = declarationsFor(checkMove(base, { declare: kept }).unadmitted, reasons);
    const entries = [...keeping, ...written];
    // (written to a new file beside OUT and renamed over it, so a failed write leaves OUT as it was)
    const temporary = `${out}.${randomUUID()}.tmp`;
    let created = false;
    try {
      const fd = openSync(temporary, "wx");
      created = true;
      try {
        writeFileSync(fd, `${JSON.stringify(entries, null, 2)}\n`);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, out);
    } catch (error) {
      if (created) rmSync(temporary, { force: true });
      throw new CannotRun(`cannot write ${out}: ${error.message}`);
    }
    for (const file of reasons.keys())
      console.log(`${file}: ${written.filter((entry) => entry.file === file).length} lines`);
    if (kept !== null) console.log(`${keeping.length} kept: ${kept}`);
    console.log(`${entries.length} declarations: ${out}`);
    return 0;
  } catch (error) {
    if (!(error instanceof CannotRun || error instanceof MovedLinesUnreadable)) throw error;
    console.error(`pure-move-declare: ${error.message}`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
