// A tree's baseline key (#1541): what its stored runs depend on (`identityOf`), the MANIFEST header that names it
// (`headerOf`, `identityIn`) and the ids by which a comparison names a built tree (`comparedOf`). `baselines.mjs`
// stores the runs under it.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import path from "node:path";

const hash = (text) => createHash("sha256").update(text).digest("hex");

/** A git object's id, as `git hash-object` gives a blob's. */
const gitId = (type, body) =>
  createHash("sha1").update(`${type} ${body.length}\0`).update(body).digest();

/**
 * A folder's git tree id, as a commit holds it (`git rev-parse <commit>:src` for a tree's `src/`): its files, executables
 * and links by their content, in git's order (a folder's name sorts as if it ended in `/`), empty folders left out;
 * `null` for a folder with no file.
 */
function treeId(folder) {
  const entries = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      const id = treeId(file);
      if (id !== null)
        entries.push({ order: `${entry.name}/`, mode: "40000", name: entry.name, id });
    } else {
      const link = entry.isSymbolicLink();
      const mode = link ? "120000" : statSync(file).mode & 0o100 ? "100755" : "100644";
      const body = link ? Buffer.from(readlinkSync(file)) : readFileSync(file);
      entries.push({ order: entry.name, mode, name: entry.name, id: gitId("blob", body) });
    }
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.order), Buffer.from(b.order)));
  const body = entries.flatMap(({ mode, name, id }) => [Buffer.from(`${mode} ${name}\0`), id]);
  return gitId("tree", Buffer.concat(body));
}

/** A file's git blob id, or `none`. */
export const blobId = (file) =>
  existsSync(file) ? gitId("blob", readFileSync(file)).toString("hex") : "none";

/**
 * The oracle library's id: each file of it the runs load (`type-core-oracles.js` and, through `./*.js` imports, the
 * files of its folder those name) by its blob id; `none` where the tree has none.
 */
function oraclesId(helpers) {
  const seen = new Map();
  const pending = ["type-core-oracles.js"];
  while (pending.length > 0) {
    const name = pending.pop();
    const file = path.join(helpers, name);
    if (seen.has(name) || !existsSync(file)) continue;
    seen.set(name, blobId(file));
    for (const [, imported] of readFileSync(file, "utf8").matchAll(/from\s+"\.\/([^"/]+\.js)"/g))
      pending.push(imported);
  }
  if (seen.size === 0) return "none";
  return hash(
    [...seen]
      .sort()
      .map(([name, id]) => `${name} ${id}\n`)
      .join(""),
  );
}

/** A built tree's `dist/`: the checkout's, or the tree itself where it is a `dist/` (the runner loads from it). */
export const distOf = (root) =>
  existsSync(path.join(root, "dist", "tests")) ? path.join(root, "dist") : root;

/**
 * A tree as a comparison of the runner names it (#1564): what the runner executes, read from the build it loads
 * (`distOf`, resolved once), the compiled compiler (`compiled`, its `src/` folder's tree) and the oracle library
 * (`oracles`), for a checkout, its `dist/` and a tree without sources alike; and its `identityOf` (`identity`), by which
 * it is matched against a stored base's MANIFEST.
 */
export function comparedOf(root) {
  const dist = distOf(root);
  const compiled = path.join(dist, "src");
  return {
    compiled: existsSync(compiled) ? (treeId(compiled)?.toString("hex") ?? null) : null,
    oracles: oraclesId(path.join(dist, "tests", "helpers")),
    identity: identityOf(root),
  };
}

/** A built tree's whole folder of test helpers (`dist/tests/helpers/`) by its git tree id, `none` where it has none. */
export function helpersOf(root) {
  const folder = path.join(distOf(root), "tests", "helpers");
  return (existsSync(folder) ? treeId(folder)?.toString("hex") : undefined) ?? "none";
}

/** A pnpm tree's install inputs beside package.json (sx-fill's `PNPM_INPUTS`), with every file under `patches/`. */
const PNPM_INPUTS = [
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
];

/**
 * A tree's lock identity. With `pnpm-lock.yaml`: the sha256 of the sorted lines `<path> <blob id>\n` of its install
 * inputs, a link by its target, as the central queue's `sx-fill` makes it (its pnpm_lock_id), so that the baseline it fills
 * is the one a run accepts. Without: the blob id of its `package-lock.json`, or `none`.
 */
function lockId(tree) {
  const at = (file) => lstatSync(path.join(tree, file), { throwIfNoEntry: false });
  if (at("pnpm-lock.yaml") === undefined) return blobId(path.join(tree, "package-lock.json"));
  // (a `patches` that is a file or a link is one input, by its own blob, as git lists it)
  const patches = !at("patches")?.isDirectory()
    ? ["patches"].filter((file) => at(file) !== undefined)
    : readdirSync(path.join(tree, "patches"), { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) =>
          path.relative(tree, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
        );
  const blob = (file) =>
    gitId(
      "blob",
      at(file).isSymbolicLink()
        ? Buffer.from(readlinkSync(path.join(tree, file)))
        : readFileSync(path.join(tree, file)),
    );
  return hash(
    [...PNPM_INPUTS.filter((file) => at(file) !== undefined), ...patches]
      // (by UTF-8 bytes, as Python's `sorted` orders sx-fill's paths: by code point)
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map((file) => `${file} ${blob(file).toString("hex")}\n`)
      .join(""),
  );
}

/** The list of the files a baseline depends on (`baseline-inputs.mjs` writes it), from a tree's root. */
export const INPUTS_LIST = "tests/families/baseline-inputs.txt";

/**
 * The id of the inputs a list (`INPUTS_LIST`'s text) names, each file's git blob id by `blobOf` (its content as it
 * stands in the tree run, a commit's or a checkout's alike: `tools/compiler-replay`): the first 40 hex digits of the
 * sha256 of their lines `<path> <blob id>\n` in the list's order, its comment line skipped, as `oraclesId` hashes.
 */
export function listedId(list, blobOf) {
  const files = list.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
  return hash(files.map((file) => `${file} ${blobOf(file)}\n`).join("")).slice(0, 40);
}

/**
 * What a tree's stored runs depend on: its listed inputs (`INPUTS_LIST`, version 4), or, in a tree without the list,
 * its whole `src/` tree (version 3); its oracle library, its lock identity and this Node.
 */
export function identityOf(tree) {
  const list = path.join(tree, INPUTS_LIST);
  const listed = existsSync(list) && existsSync(path.join(tree, "src"));
  return {
    version: listed ? 4 : 3,
    src: listed
      ? listedId(readFileSync(list, "utf8"), (file) => {
          // (a listed path the tree lacks is an error: the list is stale, or the tree is not the one it lists)
          if (!existsSync(path.join(tree, file)))
            throw new Error(`${tree} lacks ${file}, which ${INPUTS_LIST} lists`);
          return blobId(path.join(tree, file));
        })
      : existsSync(path.join(tree, "src"))
        ? (treeId(path.join(tree, "src"))?.toString("hex") ?? null)
        : null,
    oracles: oraclesId(path.join(tree, "dist", "tests", "helpers")),
    lock: lockId(tree),
    node: process.version,
  };
}

/**
 * What a baseline's runs depend on, as its MANIFEST's header (`text`) names it, where that header is exactly one
 * `headerOf` (below) renders (its five lines, in order, nothing else in them); else undefined. The gate and the
 * comparison (`storedRuns`) accept a MANIFEST only so (#1542).
 */
export function identityIn(text) {
  const parts = /^baseline ([34])\nsrc (\S+)\noracles (\S+)\nlock (\S+)\nnode (\S+)\n/.exec(text);
  if (parts === null) return undefined;
  const [, version, src, oracles, lock, node] = parts;
  const identity = { version: Number(version), src, oracles, lock, node };
  return isBaselineName(identity.src) && text.startsWith(headerOf(identity)) ? identity : undefined;
}

/** A MANIFEST's header: its version (4 where its `src` is the listed inputs' id, `identityOf`) and what it names. */
export const headerOf = ({ version = 3, src, oracles, lock, node }) =>
  `baseline ${version}\nsrc ${src}\noracles ${oracles}\nlock ${lock}\nnode ${node}\n`;

/**
 * A stored base as a replay's plan and its jobs name it: what its runs depend on but the Node, since stores apart in
 * their oracle library or lock alone share one folder's name.
 */
export const storedName = ({ src, oracles, lock }) => `${src}.${oracles}.${lock}`;

/** A baseline's name, its `src/` tree's id as `identityOf` renders it. */
export const isBaselineName = (name) =>
  /^[0-9a-f]{40}$/.test(name) && Buffer.from(name, "hex").toString("hex") === name;
