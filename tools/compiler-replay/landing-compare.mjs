// Whether the landing read-out (`landing.mjs`) says the same at two commits: what a change to it shows that is to
// change none (#9875). Synopsis in `tools/compiler-replay.mjs`; `<base>` and `<head>` are commits, `git stash create`'s
// for changes not committed yet. It reads, by each commit's own files:
//   - every recorded landing replay under `--recorded` (`~/work/evidence`): each folder that holds `landing-read`'s
//     `landing-replay.json`, `reading.json` and `collect.json`, read with the options its reading names;
//   - reports made up by a fixed seed (`landing-reports.mjs`), for what no recorded replay holds.
// It compares the printed text, `reading.json`, the exit status, a refusal's words and which reports are asked for (the
// step, its words and options, as each commit's own `parse` reads them), the folder each is read into apart.
//
// A recorded replay is not collected again: both commits get the `collect` and `evidence-report` that its folder keeps,
// so a change to those two steps does not show here.
//
// It names by its first line apart, base and head, each recorded replay that differs, and of each seed's reports how
// many differ and the first; `--out` keeps both read-outs whole of each recorded replay that differs. A replay that
// neither commit reads, for the same reason, as where its LIST is gone or its jobs still run, is named with it and not
// counted as the same. It takes under a minute, on four threads here.
//
// Exit 0: the same everywhere. 1: a difference, no recorded replay read, or a kind of line that no made-up report got
// (`SAID`). 2: a usage error, no recorded replay under `--recorded` or a folder there it cannot search included.
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { ROOT, Usage, git, usage } from "./common.mjs";
import { SAID } from "./landing-reports.mjs";

const THREADS = 4;
const SEEDS = [1, 2, 3, 4];
/** A seed's reports: the rarest kinds of line come about once in 700. */
const REPORTS = 2000;

/** The files of `commit` in the new folder `into`, which it returns. */
function treeOf(commit, into) {
  const sha = git("rev-parse", "--verify", `${commit}^{commit}`);
  mkdirSync(into);
  const tar = `${into}.tar`;
  git("archive", `--output=${tar}`, sha);
  const ran = spawnSync("tar", ["-xf", tar, "-C", into], { encoding: "utf8" });
  if (ran.status !== 0) throw new Usage(`tar -xf ${tar}: ${ran.stderr.trim()}`);
  rmSync(tar);
  return into;
}

function recordedUnder(root) {
  // (a folder another agent removes meanwhile is no error)
  const args = [root, "-ignore_readdir_race", "-name", "landing-replay.json", "-print0"];
  const ran = spawnSync("find", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  if (ran.status !== 0)
    throw new Usage(`--recorded ${root}: ${ran.error?.message ?? ran.stderr.trim()}`);
  const folders = ran.stdout
    .split("\0")
    .filter(Boolean)
    .map((file) => path.dirname(file))
    .filter((folder) =>
      ["reading.json", "collect.json"].every((name) => existsSync(path.join(folder, name))),
    )
    .sort();
  if (folders.length === 0) throw new Usage(`--recorded ${root}: no landing replay read there`);
  return folders;
}

/** The answer of `landing-compare-part.mjs` to each of `tasks`, in their order. */
async function answersOf(tasks, workerData) {
  const answers = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(THREADS, tasks.length) }, async () => {
      const worker = new Worker(new URL("./landing-compare-part.mjs", import.meta.url), {
        workerData,
      });
      try {
        while (next < tasks.length) {
          const n = next;
          next += 1;
          worker.postMessage(tasks[n]);
          [answers[n]] = await once(worker, "message");
        }
      } finally {
        await worker.terminate();
      }
    }),
  );
  return answers;
}

const apartLines = (name, { at, base, head }) => [
  `DIFFERS ${name}: first at ${at}:`,
  `  base: ${base ?? "(no such line)"}`,
  `  head: ${head ?? "(no such line)"}`,
];

/** The comparison of the trees `base` and `head`: `{ lines, exit }`; `into` a folder for what it writes meanwhile. */
export async function compareTrees({ base, head, recorded, into, out, env }) {
  const folders = recordedUnder(recorded);
  const answers = await answersOf(
    [
      ...folders.map((folder, n) => ({ folder, into: path.join(into, String(n)) })),
      ...SEEDS.map((seed) => ({ seed, count: REPORTS })),
    ],
    { base, head, root: ROOT, env },
  );
  const read = answers.slice(0, folders.length);
  const made = answers.slice(folders.length);
  const lines = [];
  for (const [n, { apart, refused, texts }] of read.entries()) {
    if (refused !== undefined) lines.push(`NOT READ by either ${folders[n]}: ${refused}`);
    if (apart === undefined) continue;
    lines.push(...apartLines(folders[n], apart));
    if (out === undefined) continue;
    mkdirSync(out, { recursive: true });
    for (const tree of ["base", "head"]) {
      const file = path.join(out, `${n}-${tree}.txt`);
      writeFileSync(file, texts[tree]);
      lines.push(`  whole: ${file}`);
    }
  }
  for (const [n, { apart, differ }] of made.entries())
    if (apart !== undefined)
      lines.push(...apartLines(`${differ} made-up reports of seed ${SEEDS[n]}`, apart));
  const same = read.filter((r) => r.apart === undefined && r.refused === undefined).length;
  const differ = made.reduce((sum, r) => sum + r.differ, 0);
  const unsaid = SAID.filter((words) => !made.some(({ said }) => said.includes(words)));
  if (unsaid.length > 0)
    lines.push(
      `NOT COMPARED, as no made-up report got it: ${unsaid.map((words) => JSON.stringify(words)).join(", ")} (SAID, tools/compiler-replay/landing-reports.mjs)`,
    );
  lines.push(
    `recorded landing replays: ${same} of ${folders.length} the same`,
    `made-up reports: ${REPORTS * SEEDS.length - differ} of ${REPORTS * SEEDS.length} the same`,
  );
  const failed = same === 0 || unsaid.length > 0 || answers.some((r) => r.apart !== undefined);
  return { lines, exit: failed ? 1 : 0 };
}

export async function landingCompare({ positional: [base, head], options }) {
  if (head === undefined) throw usage("landing-compare");
  const into = mkdtempSync(path.join(tmpdir(), "landing-compare-"));
  try {
    const { lines, exit } = await compareTrees({
      base: treeOf(base, path.join(into, "base")),
      head: treeOf(head, path.join(into, "head")),
      recorded: path.resolve(options.recorded ?? path.join(homedir(), "work", "evidence")),
      into,
      out: options.out,
      env: process.env,
    });
    process.stdout.write(`${lines.join("\n")}\n`);
    return exit;
  } finally {
    rmSync(into, { recursive: true, force: true });
  }
}
