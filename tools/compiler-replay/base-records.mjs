// The records a replay's set and packages shards read their base from (#7779), so that they run the head alone: the
// queue's own results, `~/jobs/results/<owner>/<prefix>-set|-packages/<job>`, any owner's, a landing's included. For
// each shard the finished job, of the same base commit before one of its baseline key, then the newest, whose record
// (`tests/families/base-record.mjs`) names this head's runner, this input and these limits, with every source run to its
// end. This is only the choice: the job holds the record's whole key to its built base before it reads it, and runs both
// trees where it does not fit. A shard gets its record as `--in-result record=<job>`; without one it runs both trees.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { INPUTS_LIST } from "../../tests/families/baseline-key.mjs";
import { SET_LIMITS, keyFileOf, runnerIdOf } from "../../tests/families/base-record.mjs";
import { ROOT, Usage, baselineNameOf, git, idsIn, inTemporaryFolder, quoted } from "./common.mjs";
import { ranOut } from "./results.mjs";

/** The oldest record chosen, in hours from its job's end: the queue removes a result two days after it. */
const HOURS = 40;
/** The bytes of a set record its header line is within: the header names no source. */
const HEADER_BYTES = 1 << 16;

const listed = (folder) => (existsSync(folder) ? readdirSync(folder) : []);

function firstLine(file) {
  const fd = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(HEADER_BYTES);
    return bytes.toString("utf8", 0, readSync(fd, bytes, 0, HEADER_BYTES, 0)).split("\n", 1)[0];
  } finally {
    closeSync(fd);
  }
}

/** Each part's record in a job's `out`: the runner and trees it names, and whether it is `want`'s shard, limits and input. */
const RECORDS = {
  set(out, { cases, shard }) {
    const { set } = JSON.parse(firstLine(path.join(out, "plans.jsonl")));
    const { stalled, uncharged } = lastJson(path.join(out, "plans.log"));
    return {
      runner: set.run?.runner,
      trees: set.trees,
      fits:
        set.cases === cases &&
        set.shard === shard &&
        Object.entries(SET_LIMITS).every(([name, value]) => set[name] === value) &&
        set.only === null &&
        set.limit === null &&
        !set.stops &&
        set.demands.length === 0 &&
        stalled + uncharged === 0,
    };
  },
  packages(out, { roots, timeout, memory, shard }) {
    const file = keyFileOf(path.join(out, "packages.jsonl"));
    const { key, trees, roots: read } = JSON.parse(readFileSync(file, "utf8"));
    return {
      runner: key.runner,
      trees,
      fits:
        JSON.stringify([read, key.shard, key.timeout, key.memory]) ===
          JSON.stringify([roots, shard, timeout, memory]) &&
        lastJson(path.join(out, "packages.log")).incomplete === 0,
    };
  },
};

const lastJson = (file) =>
  JSON.parse(
    readFileSync(file, "utf8")
      .split("\n")
      .findLast((line) => line.startsWith("{")),
  );

/** The runner's id at the commit `head`, as its jobs' `runnerId` gives it. */
const runnerAt = (head) =>
  runnerIdOf(
    git("ls-tree", head, "tests/families/")
      .split("\n")
      .map((line) => /^\d+ blob (\S+)\t(.+)$/u.exec(line))
      .filter((entry) => entry !== null)
      .map(([, blob, file]) => [path.basename(file), blob]),
  );

/**
 * The record each shard `<part>-<i>of<shards>` reads its base from, by that name: `{ id, campaign }`. `want` is the
 * replay: its commits `base` and `head`, and its input, `cases` (the corpus's file) or `roots`, `timeout` and `memory`.
 */
export function baseRecords(part, shards, { base, head, ...input }) {
  const results = path.join(homedir(), "jobs", "results");
  const want = {
    ...input,
    ...(input.cases === undefined
      ? {}
      : {
          cases: existsSync(input.cases)
            ? createHash("sha256").update(readFileSync(input.cases)).digest("hex")
            : null,
        }),
  };
  const [src, runner, since] = [baselineNameOf(base), runnerAt(head), Date.now() - HOURS * 3600e3];
  const found = new Map();
  for (const owner of listed(results))
    for (const campaign of listed(path.join(results, owner)).filter((c) => c.endsWith(`-${part}`)))
      for (const folder of listed(path.join(results, owner, campaign))) {
        const at = path.join(results, owner, campaign, folder);
        let candidate;
        try {
          const meta = JSON.parse(readFileSync(path.join(at, "meta.json"), "utf8"));
          const ended = Date.parse(meta.ended);
          if (meta.id !== folder || !ranOut(meta, [0]) || !(ended > since)) continue;
          const slot = new RegExp(`^${part}-(\\d+)of${shards}$`, "u").exec(meta.name)?.[1];
          if (slot === undefined) continue;
          const record = RECORDS[part](path.join(at, "out"), {
            ...want,
            shard: `${slot}/${shards}`,
          });
          if (!record.fits || record.runner !== runner) continue;
          if (!record.trees.some((tree) => tree.identity.src === src)) continue;
          const own = Object.values(meta.commits).includes(base) ? 1 : 0;
          candidate = { name: meta.name, id: meta.id, campaign, own, ended };
        } catch {
          // (a job without a whole record is no candidate)
          continue;
        }
        const held = found.get(candidate.name);
        if (
          held === undefined ||
          candidate.own > held.own ||
          (candidate.own === held.own && candidate.ended > held.ended)
        )
          found.set(candidate.name, candidate);
      }
  return found;
}

/** What a replay says of the records its `part`'s shards are given (`baseRecords`), which each job still checks. */
export function recordsLine(part, shards, found) {
  if (found.size === 0)
    return `running both trees for the ${part}: no earlier run of the base fits\n`;
  const campaigns = [...new Set([...found.values()].map(({ campaign }) => campaign))].sort();
  const rest = found.size === shards ? "" : `; the other ${shards - found.size} run both trees`;
  return `the base's ${part}: ${found.size} of ${shards} shards read an earlier run where the job finds it fits (${campaigns.join(", ")})${rest}; --two-trees runs both trees\n`;
}

const nameOf = (args) => args[args.indexOf("--name") + 1];

/** The option by which a job's script names the record it was given, before its `--out`. */
export const BASE_RECORD = / --base-record "\$SX_IN\/record\/out\/\w+\.jsonl"/u;
const OUT = / --out "\$SX_OUT\/(\w+\.jsonl)"/u;

/** The `script` of a set or packages shard with the option by which it reads its base from its record; any other as it is. */
export const readingRecord = (script) =>
  script.replace(OUT, (out, file) => ` --base-record "$SX_IN/record/out/${file}"${out}`);

/** The submission `args` with its shard's record of `found`, if any, as its input `record` and in its script. */
export function withRecord(args, found = new Map()) {
  const record = found.get(nameOf(args));
  if (record === undefined) return args;
  const at = args.indexOf("--");
  return [
    ...args.slice(0, at),
    "--in-result",
    `record=${record.id}`,
    ...args.slice(at, -1),
    readingRecord(args.at(-1)),
  ];
}

const readsJob = (args, id) => args.includes(`record=${id}`);
const withoutRecord = (args) =>
  args
    .toSpliced(args.findIndex((arg) => arg.startsWith("record=")) - 1, 2)
    .with(-1, args.at(-1).replace(BASE_RECORD, ""));

/**
 * `sx-job submit-batch` of `shards`, each one job's submission: their ids. The queue would take the lines before one it
 * refuses, so its own check goes first, which queues nothing. Where either refuses one because the queue has removed the
 * job whose record that shard was to read, the lines left are submitted again, the shard on both trees, which `say`
 * tells; any other refusal is this one's.
 */
export function queueBatch(shards, say) {
  return inTemporaryFolder((folder) => {
    const file = path.join(folder, "batch.txt");
    const ids = [];
    const sxJob = (...flags) =>
      spawnSync("sx-job", ["submit-batch", ...flags, file], { encoding: "utf8" });
    let left = shards;
    for (;;) {
      writeFileSync(file, left.map((args) => `${args.map(quoted).join(" ")}\n`).join(""));
      const check = sxJob("--check");
      const run = check.status === 0 ? sxJob() : check;
      // (the check lists what it refuses on its standard output)
      const said = (run === check && run.stdout) || run.stderr;
      const queued = idsIn(run.stdout ?? "");
      ids.push(...queued);
      if (run.status === 0) return ids;
      left = left.slice(queued.length);
      const gone = /\bno job ([0-9a-f]{14})\b/u.exec(said)?.[1];
      const readers = left.filter((args) => readsJob(args, gone));
      if (readers.length === 0)
        throw new Usage(
          `sx-job submit-batch failed${ids.length === 0 ? "" : `, ${ids.length} jobs queued before it (${ids.join(" ")})`}: ${said?.trim() || run.error?.message}`,
        );
      say(
        `running both trees in ${readers.map(nameOf).join(", ")}: the queue no longer holds job ${gone}, whose record it was to read\n`,
      );
      left = left.map((args) => (readsJob(args, gone) ? withoutRecord(args) : args));
    }
  });
}

/**
 * Why the baseline key of `commit` may name another build's runs, else undefined: it is no commit of `main`, where CI
 * holds the list the key is made from (`INPUTS_LIST`), and its own list is not the one its files give, by the check CI
 * runs, on a copy of the commit.
 */
export function staleList(commit) {
  const refs = [process.env.REPLAY_MAIN ?? ["forgejo/main", "origin/main"]].flat();
  const inGit = (...args) => spawnSync("git", args, { cwd: ROOT }).status === 0;
  if (refs.some((ref) => inGit("merge-base", "--is-ancestor", commit, ref))) return undefined;
  if (!inGit("cat-file", "-e", `${commit}:${INPUTS_LIST}`)) return undefined;
  return inTemporaryFolder((folder) => {
    git("archive", "--format=tar", "-o", path.join(folder, "commit.tar"), commit);
    const tar = spawnSync("tar", ["-xf", "commit.tar"], { cwd: folder, encoding: "utf8" });
    symlinkSync(path.join(ROOT, "node_modules"), path.join(folder, "node_modules"));
    const check = spawnSync(process.execPath, ["tests/families/baseline-inputs.mjs", "--check"], {
      cwd: folder,
      encoding: "utf8",
    });
    if (tar.status === 0 && check.status === 0) return undefined;
    const why = `${tar.stderr}${check.stderr}`.trim().split("\n")[0];
    return `${commit.slice(0, 10)} is no commit of main and its ${INPUTS_LIST} is stale, so its key may name another build: ${why}`;
  });
}
