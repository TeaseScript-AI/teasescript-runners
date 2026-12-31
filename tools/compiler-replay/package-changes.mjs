// `evidence-report <prefix> --owner <owner> --by-change [--jobs <id,id,…>] [--dry] …` (Q-833): at which change of a list,
// or commit of a branch, the errors and warnings of the packages move. The replay ran its base and its head alone, so
// this queues jobs of `changes-<prefix>` that compile the packages that differ on every commit between that touches
// `src/` too, as no other moves a compile (`package-messages.mjs`, the head's), raises them with the landing they are
// for, waits for them, and gives the report their lines. The trees are built for this alone: a list can hold forty
// changes, and in the replay each of its workers would have built every one, one that does not build ending them all.
//
// It also makes the packages that the replay could not tell, as where its job had no time left (`package-messages.mjs`):
// those alone, on base and head, where no two changes touch `src/`.
//
// `apart --by-change` makes sources of the areas and the set, and keeps a hash of each part: it does not fit messages.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { endedOf } from "./apart.mjs";
import { queueBatch } from "./base-records.mjs";
import { changesOf } from "./by-change.mjs";
import {
  FACTS_MARGIN,
  FIRST_RUN_MEM,
  Usage,
  git,
  inTemporaryFolder,
  printDry,
  quoted,
  raiseReading,
} from "./common.mjs";

/** The memory of the jobs that make a package again which needed a larger heap: three quarters of it hold `--memory`. */
const LARGE = "9G";

/** The compiles of one job, at about 4 seconds each, and the most jobs: each builds every tree on its worker. */
const [PER_JOB, MOST_JOBS] = [200, 8];

/** The changes between `base` and `head` that touch `src/`, each `{ name, commit }` (`changesOf`). */
export function movers({ base, head }) {
  const changes = changesOf({ base, head });
  const [before, ...after] = [base, ...changes.map(({ commit }) => commit)].map((commit) =>
    git("rev-parse", `${commit}:src`),
  );
  return changes.filter((_, k) => after[k] !== (k === 0 ? before : after[k - 1]));
}

/** `movers` of a landing's list, in which each change is one commit with a number of its own; none of any other run. */
export function listed(commits) {
  try {
    const changes = movers(commits);
    return changes.every(({ name }) => /^#\d+$/u.test(name)) ? changes : [];
  } catch (error) {
    if (error instanceof Usage) return [];
    throw error;
  }
}

/**
 * The step a job runs over `records`, a shell word, with its `trees` by name: the packages' lines to `messages.jsonl`. It
 * stops itself `FACTS_MARGIN` seconds before the job's limit (`SX_TIMEOUT`; bash's `SECONDS`, what the job has used).
 */
export const messagesCommand = (records, folders, trees, { timeout, memory }) =>
  `node "$SX_TREE_head/tools/compiler-replay.mjs" package-messages ${records} ` +
  `${folders.map((folder) => `--root ${quoted(folder)}`).join(" ")} ` +
  `${trees.map(([name, tree]) => `--tree "${name}=$SX_TREE_${tree}"`).join(" ")} ` +
  `--timeout ${timeout} --memory ${memory} --within "$((\${SX_TIMEOUT:-18000} - ${FACTS_MARGIN} - SECONDS))" ` +
  `> "$SX_OUT/messages.jsonl" 2> "$SX_OUT/messages.err" < /dev/null`;

/** Queues `records`, the packages' lines, on the trees of `changes`: the jobs' ids, or null where `dry` prints them. */
function queued(
  campaign,
  { owner, dry, memory = FIRST_RUN_MEM.packages },
  { base, head, packages: folders, bound },
  records,
  changes,
) {
  const between = changes.slice(0, -1);
  const trees = [
    ["base", "base"],
    ...between.map(({ name }, k) => [name, `change${k + 1}`]),
    [changes.at(-1)?.name ?? "head", "head"],
  ];
  const commits = [
    `base=${base}`,
    ...between.map(({ commit }, k) => `change${k + 1}=${commit}`),
    `head=${head}`,
  ];
  const count = Math.min(
    MOST_JOBS,
    records.length,
    Math.ceil((records.length * trees.length) / PER_JOB),
  );
  return inTemporaryFolder((folder) => {
    const jobs = Array.from({ length: count }, (_, i) => {
      const file = path.join(folder, `packages-${i}.jsonl`);
      writeFileSync(file, records.filter((_line, k) => k % count === i).join(""));
      const flags = ["--name", `changes-${i}of${count}`, "--owner", owner, "--campaign", campaign];
      const inputs = ["--in", file, "--mem", memory, "--timeout", "5h"];
      const own = `"$SX_IN/${path.basename(file)}"`;
      return [
        ...flags,
        ...commits.flatMap((commit) => ["--commit", commit]),
        ...folders.flatMap((data) => ["--data", data]),
        ...inputs,
        "--",
        "bash",
        "-c",
        messagesCommand(own, folders, trees, bound),
      ];
    });
    if (dry) {
      printDry(jobs);
      return null;
    }
    return queueBatch(jobs, (said) => process.stderr.write(said));
  });
}

/**
 * The packages that `wants(name, root)` says, of the shards' result folders `outs`, compiled at each of `changes`
 * (`movers`), in jobs of more memory where one was `large`: `{ outs, partial }`, the folders of the jobs that ended well
 * and the lines that name the others (`endedOf`); null for `--dry`.
 */
export function madeByChange(prefix, manifest, changes, outs, { wants, large }, options) {
  const records = outs
    .flatMap((out) => readFileSync(path.join(out, "packages.jsonl"), "utf8").split("\n"))
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line))
    .filter(({ name, root }) => wants(name, root))
    .map(({ name, root, modes }) => {
      const hash = ({ compile }) => ({ compile: { diagnostics: compile.diagnostics } });
      const own = modes.map(({ mode, base, head }) => ({
        mode,
        base: hash(base),
        head: hash(head),
      }));
      return `${JSON.stringify({ name, root, modes: own })}\n`;
    });
  const campaign = `changes-${prefix}`;
  const asked = { ...options, memory: large ? LARGE : undefined };
  const ids = options.jobs?.split(",") ?? queued(campaign, asked, manifest, records, changes);
  if (ids === null) return null;
  // (a landing's evidence run is named after its replay, whose plan job tells the level)
  if (options.jobs === undefined)
    raiseReading(prefix.replace(/-evidence$/u, ""), options.owner, ids);
  const again = `${byChangeCommand(prefix, options)} --jobs ${ids.join(",")}`;
  const { ended, partial } = endedOf(campaign, options.owner, ids, records, again);
  return { outs: ended.filter(Boolean).map(({ out }) => out), partial };
}

/** The command that asks this of the run `prefix`, with the caller's own files. */
export const byChangeCommand = (prefix, { owner = "<owner>", ...options }) =>
  [
    `node tools/compiler-replay.mjs evidence-report ${prefix} --owner ${owner} --by-change`,
    ...["results", "manifest", "json"].flatMap((name) =>
      options[name] === undefined ? [] : [`--${name} ${quoted(path.resolve(options[name]))}`],
    ),
  ].join(" ");
