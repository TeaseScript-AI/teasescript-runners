// A base's runs of the set or the packages read from an earlier run's record, whichever tree of it the base was, so that
// a replay runs its head alone (#7779). A record that is not of this very tree, runner, shard, limits and input
// (`baseOf`) is refused whole, with why, and the run runs both trees. The tree and the runner are named by whole folders
// (`treeOf`, `runnerId`), as a list of what they load could miss a module.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { blobId, comparedOf, helpersOf } from "./baseline-key.mjs";
import { decode } from "./frames.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The limits the set's runner takes where it is given none, as a replay's jobs run it. */
export const SET_LIMITS = { units: 4, timeout: 1800, memory: 2048 };

/** The runner's id by its modules' names and git blob ids, `[name, blob]` each: the files', or a commit's. */
export const runnerIdOf = (modules) =>
  sha(
    modules
      .filter(([name]) => name.endsWith(".mjs"))
      .map(([name, blob]) => `${name} ${blob}\n`)
      .sort()
      .join(""),
  );

export const runnerId = (folder = import.meta.dirname) =>
  runnerIdOf(
    readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ name }) => [name, blobId(path.join(folder, name))]),
  );

/** A built tree as a record's key names it. */
export const treeOf = (root) => ({ ...comparedOf(root), helpers: helpersOf(root) });

/** The packages record's key file, beside its `file`: written last, so that a run cut short leaves none. */
export const keyFileOf = (file) => file.replace(/(?:\.jsonl)?$/u, ".key.json");

/**
 * The base's half of the record `read` (`{ key, trees, rows }`, each row `{ place, modes }`, `modes` undefined where the
 * source did not run to its end) for the run `want` (`{ key, tree, places, modes }`, the last the base's mode names):
 * `{ side, rows }`, each row its modes' runs by name, in `places`' order; else `{ why }`.
 */
function baseOf(read, want) {
  const apart = Object.keys({ ...read.key, ...want.key }).filter(
    (name) => !same(read.key[name], want.key[name]),
  );
  if (apart.length > 0) return { why: `of another ${apart.join(", ")}` };
  const at = read.trees.findIndex((tree) => same(tree, want.tree));
  if (at === -1) return { why: "of other trees than the base" };
  if (read.rows.some(({ modes }) => !Array.isArray(modes)))
    return { why: "with a source that did not run to its end" };
  if (
    !same(
      read.rows.map(({ place }) => place),
      want.places,
    )
  )
    return { why: "of other sources, or in other bytes" };
  const names = want.modes.toSorted();
  if (read.rows.some(({ modes }) => !same(modes.map(({ mode }) => mode).toSorted(), names)))
    return { why: "of other modes than the base's" };
  const side = ["base", "head"][at];
  return {
    side,
    rows: read.rows.map(({ modes }) =>
      Object.fromEntries(
        want.modes.map((name) => [name, modes.find(({ mode }) => mode === name)[side]]),
      ),
    ),
  };
}

/** What of a set record's `header` its runs follow from, beside the runner and the trees. */
const SET_KEY = [
  "set",
  "shard",
  "only",
  "limit",
  "selection",
  "units",
  "demands",
  "stops",
  "timeout",
  "memory",
  "cases",
];
export const setKey = (header) => ({
  ...Object.fromEntries(SET_KEY.map((name) => [name, header[name]])),
  runner: header.run.runner,
});

/** The set record `file` as `baseOf` reads one, else `{ why }`. */
function setRecord(file) {
  const read = decode(file, "set");
  if (read.fault !== undefined) return { why: `not whole (${read.why})` };
  // (a header vouches for the trees of the rows its own run wrote, not for those a later run added)
  if (read.closing.began !== true) return { why: "that another run began" };
  const { trees, run } = read.header;
  if (run === undefined) return { why: "that names no runner" };
  return {
    key: setKey(read.header),
    trees: trees.map((tree, at) => ({ ...tree, helpers: run.helpers[at] })),
    rows: read.rows.map((row) => ({ place: [row.name, row.key], modes: row.modes })),
  };
}

/** The packages record `file` with its key file as `baseOf` reads one, else `{ why }`. */
function packagesRecord(file) {
  let text;
  let read;
  try {
    text = readFileSync(file, "utf8");
    read = JSON.parse(readFileSync(keyFileOf(file), "utf8"));
  } catch (error) {
    return { why: `not whole (${error.message})` };
  }
  if (read.digest !== sha(text)) return { why: "whose bytes are not those its key file names" };
  return {
    key: read.key,
    trees: read.trees,
    rows: text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line))
      .map((row) => ({ place: [row.root, row.name, row.input], modes: row.modes })),
  };
}

/**
 * The text of a packages record's key file: the run's `key` and `trees`, the folders it read (`roots`, by which a record
 * is looked for, never what makes it fit), the digest of the record's `text`, and what the run read (`readBase`).
 */
export const keyText = ({ key, trees, roots, read }, text) =>
  `${JSON.stringify({ key, trees, roots, digest: sha(text), read })}\n`;

/**
 * What a run reads of the record `file` of `kind` (`set` or `packages`), `want()` its own (`baseOf`): `{ rows, read }`,
 * `rows` null where the run is to run both trees; `read` for its own record: null where there is no such file, `{
 * job, side }`, the job of the queue the record is (null: none beside it) and the half read, or `{ refused }`, why not.
 */
export async function readBase(kind, file, want) {
  if (file === undefined || !existsSync(file)) return { rows: null, read: null };
  let job = null;
  try {
    job = JSON.parse(readFileSync(path.join(path.dirname(file), "..", "meta.json"), "utf8")).id;
  } catch {
    // (a record that no job of the queue holds)
  }
  const record = kind === "set" ? setRecord(file) : packagesRecord(file);
  const found = record.why === undefined ? baseOf(record, await want()) : record;
  return found.why === undefined
    ? { rows: found.rows, read: { job: job ?? null, side: found.side } }
    : { rows: null, read: { refused: `the record of ${job ?? file} is one ${found.why}` } };
}

/** What a run says of the base it read (`read`), in its log's last line. */
export const readText = (read) =>
  read === null
    ? {}
    : { base: read.refused ?? `read from ${read.job ?? "a record"}, its ${read.side}` };
