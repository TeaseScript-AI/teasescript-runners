// The pure-move check's test fixture, shared by `pure-move-check.test.mjs` and `pure-move-check-bindings.test.mjs`:
// a repository committed before and after a change, the check run there, and the split both files use.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MovedLinesUnreadable } from "./moved-lines.mjs";
import { checkMove, reportOf } from "./pure-move-check.mjs";
import { CannotRun } from "./pure-move-declarations.mjs";

const tool = fileURLToPath(new URL("./pure-move-check.mjs", import.meta.url));

/** A function long enough that Git marks it moved: each body line well over its 20-character block threshold. */
export const helper = (name, change = "") =>
  [
    `function ${name}(values: readonly number[]): number {`,
    "  let total = 0;",
    "  for (const value of values) total += value * value;",
    `  return total + values.length${change};`,
    "}",
  ].join("\n");

/**
 * A repository at `before`, then committed at `after` (a file's text, `null` to remove it, `{ executable: text }`,
 * `{ symlink: target }`, or `{ gitlink: commit }`, a submodule entry with no checkout); `run(args)` runs the check there
 * in this process, `command(args)` as a command of its own.
 */
export function moveOf(before, after) {
  const root = mkdtempSync(join(tmpdir(), "pure-move-check-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const write = (files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      // a symbolic link replaced by a file is unlinked first: writing would go through it to its target
      if (lstatSync(join(root, path), { throwIfNoEntry: false })?.isSymbolicLink())
        rmSync(join(root, path));
      if (text === null || text.gitlink !== undefined) rmSync(join(root, path), { force: true });
      else if (text.symlink !== undefined) {
        rmSync(join(root, path), { force: true });
        symlinkSync(text.symlink, join(root, path));
      } else if (text.executable !== undefined) {
        writeFileSync(join(root, path), text.executable);
        chmodSync(join(root, path), 0o755);
      } else writeFileSync(join(root, path), text);
    }
  };
  // a gitlink has no file to add: its entry goes into the index as it is
  const gitlinks = (files) => {
    for (const [path, text] of Object.entries(files))
      if (text?.gitlink !== undefined)
        git("update-index", "--add", "--cacheinfo", `160000,${text.gitlink},${path}`);
  };
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  write(before);
  git("add", "-A");
  gitlinks(before);
  git("commit", "-qm", "before");
  const base = git("rev-parse", "HEAD");
  write(after);
  git("add", "-A");
  gitlinks(after);
  git("commit", "-qm", "after");
  const command = (...args) => {
    const result = spawnSync(process.execPath, [tool, base, ...args], {
      cwd: root,
      encoding: "utf8",
    });
    return { status: result.status, out: result.stdout + result.stderr };
  };
  // `command`'s result without its process, which would load TypeScript again for each run
  const run = (...args) => {
    const options = { cwd: root, paths: [] };
    for (let at = 0; at < args.length; at += 1)
      if (args[at] === "--declare" || args[at] === "--renames")
        options[args[at].slice(2)] = args[(at += 1)];
      else options.paths.push(args[at]);
    try {
      const { lines, status } = reportOf(base, checkMove(base, options));
      return { status, out: `${lines.join("\n")}\n` };
    } catch (error) {
      if (!(error instanceof CannotRun || error instanceof MovedLinesUnreadable)) throw error;
      return { status: 2, out: `${error.message}\n` };
    }
  };
  // (inside the fixture, so `done` removes it; untracked, so the check, which reads committed trees, never sees it)
  const declare = (entries) => {
    const path = join(root, "declare.json");
    writeFileSync(path, JSON.stringify(entries));
    return path;
  };
  const renames = (map) => {
    const path = join(root, "renames.json");
    writeFileSync(path, JSON.stringify({ renames: map }));
    return path;
  };
  return {
    root,
    run,
    command,
    declare,
    renames,
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** The check of a move from `before` to `after` (`moveOf`) with `args`, a function of the move given its value. */
export function runMove(before, after, ...args) {
  const move = moveOf(before, after);
  try {
    return move.run(...args.map((arg) => (typeof arg === "function" ? arg(move) : arg)));
  } finally {
    move.done();
  }
}

export const main = `${helper("sumOfSquares")}\n\n${helper("weighted")}\n\nexport const used = sumOfSquares([1]) + weighted([2]);\n`;
/** The split's family: `a.ts` keeps one function, `b.ts` takes the other. */
export const splitFamily = { "a.ts": ["a.ts", "b.ts"] };
export const split = {
  "a.ts": `import { weighted } from "./b.js";\n\n${helper("sumOfSquares")}\n\nexport const used = sumOfSquares([1]) + weighted([2]);\n`,
  "b.ts": `export ${helper("weighted")}\n`,
};
