// Whether two built trees are byte-identical: a move's build output at its base and at its head, the owner's evidence
// for a move beside `pure-move-check.mjs`'s declarations.
//
//   node tools/moves/build-compare.mjs [--rename OLD=NEW]... BASE_DIR HEAD_DIR
//
// Each folder is resolved once, through any link in its own path, and each regular file under it, at any depth, is
// compared by its path below the folder and its bytes; folders themselves are not compared, so an empty one counts for
// nothing. It prints `differs: PATH`, `only in head: PATH` and
// `only in base: PATH` for each file so, sorted, then one last line: `same: N files` when every file is in both and
// equal, otherwise `files: base N, head N; identical N, differ N, only in head N, only in base N`.
//
// `--rename OLD=NEW` compares a base file at OLD with the head file at NEW: two different paths below the folders,
// spelled as the listing names files (no empty, `.` or `..` segment), each a file or each a folder ending in `/`,
// whose files are paired by the rest of their path (a move that renames
// `src/runtime/evaluation/`: `--rename runtime/evaluation/=runtime/expression-rules/` on `dist/src`). A file renamed so
// that differs prints `differs: NEW (base OLD)`, and the last line of a same tree adds `, R renamed`. An OLD that names
// no base file, a base file two OLDs name, two base files given one name, or a pair spelled otherwise cannot run.
//
// The tool builds nothing: the caller builds both trees, the same way. For TypeScript's output, compare `dist/src` and
// `dist/tests` each (`dist/` also holds the Playroom's bundles and the incremental build's state):
//   - locally, `focused-run --within SECONDS pnpm run build:typescript` in each checkout;
//   - or as a queue job, whose `--commit` trees come built (pushed commits; the tool goes as an input):
//       sx-job submit --owner <owner> --campaign <tag> --commit base=<base SHA> --commit head=<head SHA> \
//         --in tools/moves/build-compare.mjs -- bash -c 'for sub in src tests; do node "$SX_IN/build-compare.mjs" \
//         "$SX_TREE_base/dist/$sub" "$SX_TREE_head/dist/$sub" > "$SX_OUT/$sub.txt"; echo "$sub: exit $?"; done'
//
// Exit status: 0 when the trees are the same, 1 when a file differs or is in one tree only, 2 when it cannot run
// (usage, a folder or file it cannot read, an entry that is no regular file or folder, such as a link, a name that is
// not UTF-8 or holds a control character or line break, or no file in either).
import { readdirSync, readFileSync, realpathSync } from "node:fs";

const USAGE = "usage: node tools/moves/build-compare.mjs [--rename OLD=NEW]... BASE_DIR HEAD_DIR";

class CannotRun extends Error {}

// (ignoreBOM: a name's leading U+FEFF is part of it; dropped, a file named U+FEFF then `a.js` and `a.js` were one
// name)
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The regular files under the folder `given`, by their path below it with `/` between folders, each with the path it
 * is read by: the folder is resolved once (`realpath`), so what is listed is what is read.
 */
function filesOf(given) {
  let root;
  try {
    // (the system's realpath: Node's own drops `..` before it follows links, so `link/../x` would name another x)
    root = realpathSync.native(given);
  } catch (error) {
    throw new CannotRun(`cannot read ${given}: ${error.message}`);
  }
  const files = new Map();
  const folders = [[Buffer.from(root), ""]];
  while (folders.length > 0) {
    const [folder, below] = folders.pop();
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true, encoding: "buffer" });
    } catch (error) {
      throw new CannotRun(`cannot read ${folder}: ${error.message}`);
    }
    for (const entry of entries) {
      const full = Buffer.concat([folder, Buffer.from("/"), entry.name]);
      let name;
      try {
        name = below + UTF8.decode(entry.name);
      } catch {
        throw new CannotRun(`${JSON.stringify(String(full))}: a name that is not UTF-8`);
      }
      if (/[\p{Cc}\u2028\u2029]/u.test(name))
        throw new CannotRun(
          `${JSON.stringify(String(full))}: a name with a control character or line break`,
        );
      if (entry.isFile()) files.set(name, full);
      else if (entry.isDirectory()) folders.push([full, `${name}/`]);
      else throw new CannotRun(`${String(full)}: not a regular file or folder`);
    }
  }
  return files;
}

/**
 * The base files `files` under the head's names that `renames` (`[[old, new]]`) give, and how many it renamed: each
 * keyed by its head name, with its base name.
 */
function renamed(files, renames) {
  const used = new Set();
  const out = new Map();
  let count = 0;
  for (const [name, full] of files) {
    const hits = renames.filter(([from]) =>
      from.endsWith("/") ? name.startsWith(from) : name === from,
    );
    if (hits.length > 1)
      throw new CannotRun(
        `${name}: named by two --rename (${hits.map(([from]) => from).join(", ")})`,
      );
    const [hit] = hits;
    const to = hit === undefined ? name : hit[1] + name.slice(hit[0].length);
    if (hit !== undefined) {
      used.add(hit[0]);
      count += 1;
    }
    if (out.has(to))
      throw new CannotRun(`${to}: the name of two base files (${out.get(to).name}, ${name})`);
    out.set(to, { name, full });
  }
  const unused = renames.find(([from]) => !used.has(from));
  if (unused !== undefined) throw new CannotRun(`--rename ${unused[0]}: names no base file`);
  return { files: out, count };
}

/** The comparison of the trees at `base` and `head`: each path that differs, or is in one only, sorted. */
function compareTrees(base, head, renames = []) {
  const { files: before, count } = renamed(filesOf(base), renames);
  const after = filesOf(head);
  if (before.size === 0 && after.size === 0)
    throw new CannotRun(`no file in ${base} or ${head}: nothing compared`);
  const read = (full) => {
    try {
      return readFileSync(full);
    } catch (error) {
      throw new CannotRun(`cannot read ${String(full)}: ${error.message}`);
    }
  };
  const differ = [];
  for (const [name, { name: was, full }] of before)
    if (after.has(name) && !read(full).equals(read(after.get(name))))
      differ.push(was === name ? name : `${name} (base ${was})`);
  const onlyHead = [...after.keys()].filter((name) => !before.has(name)).sort();
  const onlyBase = [...before]
    .filter(([name]) => !after.has(name))
    .map(([, { name }]) => name)
    .sort();
  return {
    base: before.size,
    head: after.size,
    differ: differ.sort(),
    onlyHead,
    onlyBase,
    renamed: count,
  };
}

/** `argv`'s `--rename OLD=NEW` pairs and its other words. */
function argumentsOf(argv) {
  const renames = [];
  const rest = [];
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at] !== "--rename") {
      rest.push(argv[at]);
      continue;
    }
    const pair = argv[(at += 1)] ?? "";
    const [from, to, extra] = pair.split("=");
    // (each path as the listing spells one: segments that are not empty, `.` or `..`, no control character)
    const spelled = (path) =>
      !/[\p{Cc}\u2028\u2029]/u.test(path) &&
      path
        .replace(/\/$/u, "")
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== "..");
    if (
      extra !== undefined ||
      !from ||
      !to ||
      from === to ||
      from.endsWith("/") !== to.endsWith("/") ||
      ![from, to].every(spelled)
    )
      throw new CannotRun(
        `--rename takes OLD=NEW, two different paths below the folders as the listing spells them (no empty, "." ` +
          `or ".." segment), both files or both folders ending in "/"\n${USAGE}`,
      );
    renames.push([from, to]);
  }
  return { renames, rest };
}

/** Runs the tool with `argv`; returns the exit status. */
function main(argv) {
  try {
    const { renames, rest } = argumentsOf(argv);
    if (rest.length !== 2 || rest.some((arg) => arg.startsWith("-"))) throw new CannotRun(USAGE);
    const result = compareTrees(rest[0], rest[1], renames);
    for (const [label, names] of [
      ["differs", result.differ],
      ["only in head", result.onlyHead],
      ["only in base", result.onlyBase],
    ])
      for (const name of names) console.log(`${label}: ${name}`);
    const { base, head, differ, onlyHead, onlyBase } = result;
    const apart = differ.length + onlyHead.length + onlyBase.length;
    const identical = base - differ.length - onlyBase.length;
    console.log(
      apart === 0
        ? `same: ${base} files${result.renamed > 0 ? `, ${result.renamed} renamed` : ""}`
        : `files: base ${base}, head ${head}; identical ${identical}, differ ${differ.length}, ` +
            `only in head ${onlyHead.length}, only in base ${onlyBase.length}`,
    );
    return apart === 0 ? 0 : 1;
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    console.error(`build-compare: ${error.message}`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
