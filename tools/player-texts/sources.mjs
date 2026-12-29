import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const gitOptions = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };

export function sourceReader(root, ref, paths) {
  if (!ref) {
    function* files(path) {
      const metadata = statSync(join(root, path), { throwIfNoEntry: false });
      if (metadata?.isFile()) {
        yield path;
        return;
      }
      if (!metadata?.isDirectory()) return;
      for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
        const name = `${path}/${entry.name}`;
        if (entry.isDirectory() && entry.name !== "node_modules") yield* files(name);
        else if (entry.isFile()) yield name;
      }
    }
    return {
      files: (filter, roots = paths) =>
        roots.flatMap((path) => [...files(path)].filter(filter)).sort(),
      has: (path) => statSync(join(root, path), { throwIfNoEntry: false })?.isFile() ?? false,
      read: (path) =>
        existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined,
    };
  }

  const git = (...args) => execFileSync("git", args, { ...gitOptions, cwd: root });
  const commit = git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
  const tree = git("ls-tree", "-r", "-z", "--name-only", commit, "--", ...paths)
    .split("\0")
    .filter(Boolean);
  const names = new Set(tree);
  return {
    files: (filter) => tree.filter(filter),
    has: (path) => names.has(path),
    previouslyRegistered: (path) =>
      git("log", "-1", "--format=%H", commit, "--", path).trim() !== "",
    commit,
    read(path) {
      const result = spawnSync("git", ["show", `${commit}:${path}`], {
        ...gitOptions,
        cwd: root,
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (result.error) throw result.error;
      return result.status === 0 ? result.stdout : undefined;
    },
    readFiles(files) {
      if (files.length === 0) return [];
      const buffer = execFileSync("git", ["cat-file", "--batch"], {
        cwd: root,
        maxBuffer: gitOptions.maxBuffer,
        input: files.map((path) => `${commit}:${path}\n`).join(""),
      });
      let start = 0;
      return files.map((path) => {
        const end = buffer.indexOf(10, start);
        const header = /^\w+ blob (\d+)$/u.exec(buffer.toString("utf8", start, end));
        if (!header) throw new Error(`Cannot read ${path} at ${ref}`);
        const contentEnd = end + 1 + Number(header[1]);
        const value = buffer.toString("utf8", end + 1, contentEnd);
        start = contentEnd + 1;
        return value;
      });
    },
  };
}
