// The kept base of `count-run.mjs`'s `run` (#7285): a base's rows counted once, reused by a later run over the same base,
// packages and options, so that its shards count the head alone.
//
// The key is the tool, the base's full SHA, the digest of every folder's path and every file's path and content below
// the packages' folder, and the count's options (`keptKey`). The entry's manifest names the rest of what decides a
// base row, as each shard saw it: its Node version, that packages' digest of its own copy, the digest of its head's
// install (`shardInputs`: which module an import resolves to), and every file the base's count loaded in each of
// its processes (`recorderEnv`, `loadsManifest`), but the base tree's (its commit is in the key) and Node's own
// modules, each with its SHA-256. `report` keeps the base's rows of a run in `~/work/count-run-kept/<tool>/<key>/
// <entry>/`, written whole or not at all, only where every shard's results are there and each counted the base, of the
// packages the key names, with the same inputs, and every row came out whole (`keptReport`): a row that a crash or a
// deadline cut short (the tool's `cutShort`) is no answer, and the next run counts the base again (Q-791). `run` offers
// the newest entry of its key with whole rows alone, as one kept before that can hold a cut one; a shard reuses
// it, counting the head alone, only where all of its own inputs are the manifest's (`manifestDiffers`), else counts the
// base itself; the merge takes a reusing shard's base rows from the entry, by the names of the head's rows. `run`
// removes entries unused for `KEPT_DAYS` days (`keptEntry`). The count reads nothing of its own tree but the modules it
// loads, and no variable of the environment. Not seen: an install changed without its install files or the lock file
// pnpm records (a link edited by hand).
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** How many days a kept base's entry stays unused before `run` removes it; a partial one stays one day. */
const KEPT_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const FULL_SHA = /^[0-9a-f]{40}$/u;
/**
 * What each process of a base's count loads first, through `NODE_OPTIONS`, which its children inherit: it appends the
 * URL of each module the process loads, once, after its pid, to the file `COUNT_RUN_LOADS` names.
 */
const RECORDER = `import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
const log = process.env.COUNT_RUN_LOADS;
const seen = new Set();
registerHooks({
  load(url, context, nextLoad) {
    if (!seen.has(url)) {
      seen.add(url);
      appendFileSync(log, process.pid + " " + url + "\\n");
    }
    return nextLoad(url, context);
  },
});
`;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** A file's SHA-256, read in blocks. */
function fileDigest(file) {
  const hash = createHash("sha256");
  const fd = openSync(file, "r");
  try {
    const block = Buffer.alloc(1 << 20);
    for (let read = readSync(fd, block); read > 0; read = readSync(fd, block))
      hash.update(block.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * The digest of every folder's path and every file's path and content below the folder `folder` (an empty package is
 * one too), or `null` where it holds an entry that is no file and no folder (a link, which the queue's `--data` refuses).
 */
export function packagesDigest(folder) {
  const lines = [];
  const walk = (dir, prefix) =>
    readdirSync(dir, { withFileTypes: true }).every((entry) => {
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        lines.push(JSON.stringify(`${name}/`));
        return walk(path.join(dir, entry.name), `${name}/`);
      }
      if (!entry.isFile()) return false;
      lines.push(`${JSON.stringify(name)} ${fileDigest(path.join(dir, entry.name))}`);
      return true;
    });
  return walk(folder, "") ? sha256(lines.sort().join("\n")) : null;
}

/**
 * The files that decide a tree's install, as the queue keys one (its dependency key, `sx-job-run`), and the lock file
 * pnpm records of the install the tree has, which a patched checkout takes from its commit unchanged: which module an
 * import there resolves to, which the loaded files alone do not say.
 */
const INSTALL_FILES = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
  "node_modules/.pnpm/lock.yaml",
];

/**
 * What a shard runs with that decides a base's rows besides the base and the files its count loads: the Node version,
 * the digest of the packages' folder `packages` here, and of the head's tree `headRoot`'s install files, patches and
 * installed lock file.
 */
export function shardInputs(headRoot, packages) {
  const read = (name) =>
    existsSync(path.join(headRoot, name)) ? fileDigest(path.join(headRoot, name)) : null;
  const patches = path.join(headRoot, "patches");
  return {
    node: process.version,
    packages: packagesDigest(packages),
    install: sha256(
      JSON.stringify([
        INSTALL_FILES.map((name) => [name, read(name)]),
        existsSync(patches) ? packagesDigest(patches) : null,
      ]),
    ),
  };
}

/** The store of the tool's kept bases (`tool.name`, its name). */
export const keptStore = (tool) => path.join(homedir(), "work", "count-run-kept", tool.name);

/**
 * The key of a run's base rows: of the tool, `base` (its commit), the packages' folder `packages` and the count's
 * options `counted`; `{ key, packages }` (the packages' digest), or `{ why }` the run keeps none.
 */
export function keptKey(tool, { base, packages, counted }) {
  if (!FULL_SHA.test(base)) return { why: "--base is no full commit SHA" };
  if (!existsSync(packages)) return { why: "the packages' folder is not here" };
  const digest = packagesDigest(packages);
  if (digest === null)
    return { why: "the packages' folder holds an entry that is no file or folder" };
  return {
    key: sha256(JSON.stringify({ tool: tool.name, base, packages: digest, counted })),
    packages: digest,
  };
}

/**
 * What `cutShort` (a tool's: a row's parts without an answer, each with how its count ended) gives for the rows of the
 * text `rows`: a list for each row that did not come out whole.
 */
const cutRows = (rows, cutShort) =>
  rows
    .split("\n")
    .slice(0, -1)
    .map((line) => cutShort(JSON.parse(line)))
    .filter((parts) => parts.length > 0);

/**
 * The newest entry of `key` in `store` whose rows are all whole by `cutShort` (`{ name, folder, kept }`, `kept` its last
 * use's time), or `null`; entries of any key unused for `KEPT_DAYS` days, and partial ones a day old, are removed first.
 */
export function keptEntry(store, key, cutShort, now = Date.now()) {
  let newest = null;
  const whole = (folder) =>
    cutRows(readFileSync(path.join(folder, "rows.jsonl"), "utf8"), cutShort).length === 0;
  for (const keyName of existsSync(store) ? readdirSync(store) : []) {
    const keyFolder = path.join(store, keyName);
    for (const name of readdirSync(keyFolder)) {
      const folder = path.join(keyFolder, name);
      const kept = statSync(folder).mtimeMs;
      if (now - kept > (name.startsWith(".") ? 1 : KEPT_DAYS) * DAY_MS)
        rmSync(folder, { recursive: true, force: true });
      else if (
        keyName === key &&
        !name.startsWith(".") &&
        (newest === null || kept > newest.kept) &&
        whole(folder)
      )
        newest = { name, folder, kept };
    }
    if (readdirSync(keyFolder).length === 0) rmSync(keyFolder, { recursive: true, force: true });
  }
  return newest;
}

/** `rows`, the base's rows, kept with `manifest` as an entry of `key` in `store`, written whole or not at all: its name. */
function keep(store, key, manifest, rows) {
  const text = `${JSON.stringify(manifest)}\n`;
  const name = sha256(`${text}${sha256(rows)}`).slice(0, 16);
  const target = path.join(store, key, name);
  mkdirSync(path.dirname(target), { recursive: true });
  if (existsSync(target)) {
    const now = new Date();
    utimesSync(target, now, now);
    return name;
  }
  const partial = mkdtempSync(path.join(path.dirname(target), ".partial-"));
  writeFileSync(path.join(partial, "manifest.json"), text);
  writeFileSync(path.join(partial, "rows.jsonl"), rows);
  try {
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    // (another run kept the same entry meanwhile)
    if (!existsSync(target)) throw error;
  }
  return name;
}

/** The variables a base's count runs with so that each of its processes records its loads in the file `log`. */
export const recorderEnv = (log) => ({
  COUNT_RUN_LOADS: log,
  NODE_OPTIONS:
    `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript,${encodeURIComponent(RECORDER)}`.trim(),
});

/**
 * The manifest of what a base's count loaded, from the recorder's log `text`: each file below the head's tree
 * `headRoot` by its path there (`head`), each other file but the base tree's (`baseRoot`) by its real path (`file`),
 * each other URL but Node's own modules (the version names them) by itself (`url`), each with its SHA-256; and how
 * many processes recorded.
 */
export function loadsManifest(text, headRoot, baseRoot) {
  const [head, base] = [headRoot, baseRoot].map((root) => `${realpathSync(root)}${path.sep}`);
  const processes = new Set();
  const urls = new Set();
  for (const line of text.split("\n").filter(Boolean)) {
    const at = line.indexOf(" ");
    processes.add(line.slice(0, at));
    urls.add(line.slice(at + 1));
  }
  const files = new Map();
  for (const url of urls) {
    if (url.startsWith("node:")) continue;
    if (!url.startsWith("file:")) {
      files.set(url, ["url", url, sha256(url)]);
      continue;
    }
    const file = realpathSync(fileURLToPath(url));
    if (file.startsWith(head)) files.set(file, ["head", file.slice(head.length), fileDigest(file)]);
    else if (!file.startsWith(base)) files.set(file, ["file", file, fileDigest(file)]);
  }
  return { processes: processes.size, files: sortedFiles(files.values()) };
}

/** A manifest's files in its order, by kind and name. */
const sortedFiles = (files) =>
  [...files].sort((a, b) => (`${a[0]} ${a[1]}` < `${b[0]} ${b[1]}` ? -1 : 1));

/**
 * Why this shard's inputs `now` (`shardInputs`), or the files `manifest` names at the head's tree `headRoot`, are not
 * the kept base's, or `null`.
 */
export function manifestDiffers(manifest, headRoot, now) {
  if (manifest.node !== now.node)
    return `the kept base was counted on Node ${manifest.node}, this shard runs ${now.node}`;
  if (manifest.packages !== now.packages)
    return "the packages here differ from those the kept base counted";
  if (manifest.install !== now.install)
    return "the head's install (its install files, patches or installed lock file) differs from the kept base's";
  for (const [where, name, digest] of manifest.files) {
    if (where === "url") continue;
    let now = null;
    try {
      now = fileDigest(where === "head" ? path.join(headRoot, name) : name);
    } catch {}
    if (now !== digest) return `${name}, which the kept base's count loaded, differs here`;
  }
  return null;
}

/**
 * The base's rows of a compared run, from its merge's `merged` (its `key`, `packages` and the `entry` offered), its
 * `shards` (each `{ folder, record }`, its results' folder and `shard.json`, by shard) and how many it `expected`, in
 * the store `store`: an entry a shard reused marked used, or the rows every shard counted kept, where each counted the
 * packages the key names with the same inputs and every row is whole by `cutShort`. What it did, as a line for stderr.
 */
export function keptReport(store, { merged, shards, expected }, cutShort) {
  if (shards.length !== expected || shards.some((shard) => shard.record === null))
    return "count-run: the base: not kept: a shard's results are gone or lack its record\n";
  const by = (base) => shards.filter((shard) => shard.record.base === base);
  const numbers = (list) => list.map((shard) => shard.record.shard).join(", ");
  const reused = by("kept");
  const counted = by("counted");
  const why = counted.find((shard) => shard.record.why !== undefined)?.record.why;
  if (reused.length > 0) {
    const folder = path.join(store, merged.key, merged.entry);
    if (existsSync(folder)) utimesSync(folder, new Date(), new Date());
    const rest =
      counted.length === 0
        ? "every shard"
        : `shards ${numbers(reused)}; counted by shards ${numbers(counted)} (${why})`;
    return `count-run: the base: reused from the kept entry ${merged.entry} by ${rest}\n`;
  }
  if (counted.length !== shards.length)
    return "count-run: the base: not kept: a shard says neither that it counted the base nor that it reused it\n";
  const prefix = `count-run: the base: counted by every shard${why === undefined ? "" : ` (${why})`}`;
  if ((merged.key ?? null) === null)
    return `${prefix}; not kept: the run has no key (\`run\` said why)\n`;
  const files = new Map();
  let inputs;
  for (const shard of counted) {
    const loads = JSON.parse(readFileSync(path.join(shard.folder, "out", "loads.json"), "utf8"));
    // (each package is counted in a process of its own: fewer recorded is a process that did not record)
    if (loads.processes <= shard.record.rows.base)
      return `${prefix}; not kept: shard ${shard.record.shard} recorded the loads of fewer processes than it ran\n`;
    if (loads.packages !== merged.packages)
      return `${prefix}; not kept: shard ${shard.record.shard} counted other packages than the run's key names\n`;
    inputs ??= { node: loads.node, packages: loads.packages, install: loads.install };
    if (loads.node !== inputs.node || loads.install !== inputs.install)
      return `${prefix}; not kept: the shards ran on several Node versions or installs\n`;
    for (const file of loads.files) {
      const same = files.get(`${file[0]} ${file[1]}`);
      if (same !== undefined && same[2] !== file[2])
        return `${prefix}; not kept: ${file[1]} differs between the shards\n`;
      files.set(`${file[0]} ${file[1]}`, file);
    }
  }
  const rows = counted
    .map((shard) => readFileSync(path.join(shard.folder, "out", "base.jsonl"), "utf8"))
    .join("");
  const cut = cutRows(rows, cutShort);
  if (cut.length > 0)
    return `${prefix}; not kept: a crash or a deadline cut ${cut.length} of its rows short (${[...new Set(cut.flat())].join(", ")}); the next run counts the base again\n`;
  const name = keep(store, merged.key, { ...inputs, files: sortedFiles(files.values()) }, rows);
  return `${prefix}; kept as entry ${name}\n`;
}
