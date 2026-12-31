// A run of a comparing command: what it asked for, what its jobs brought, and whether that is all of it. All three
// commands read it here, after their wait and with `--read` alike. The queue removes each job with its results a day or
// two after it ended, so what a call sees is kept in the run's folder, and the verdict asks nothing of the queue.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** What one owner asks with one command; `folder` holds a folder for each run of it, and names the last in `current`. */
type Question = Readonly<Record<"owner" | "name" | "folder", string>>;
/**
 * `mark` is its campaign on the queue, `folder` what was seen of it and what it told, and `by` the commit of the command
 * that played it, where that is not the one that reads it.
 */
export type Run = Readonly<Record<"owner" | "mark" | "folder", string>> & {
  readonly by: string | null;
};

/** `asked` is all that a result depends on but the command's own commit, so that a run answers nothing else. */
export function questionOf(
  folder: string,
  owner: string,
  command: string,
  asked: Readonly<Record<string, unknown>>,
): Question {
  if (!/^\w[\w.-]*$/u.test(owner)) throw new Error(`The queue takes no owner "${owner}".`);
  const hash = createHash("sha256").update(JSON.stringify(asked)).digest("hex").slice(0, 12);
  const name = `${command}-${hash}`;
  return { owner, name, folder: join(folder, "reports", owner, name) };
}

/** The last run of a question, whichever commit's command played it; `tool` is the one that asks. */
export function lastRun({ owner, folder }: Question, tool: string): Run | null {
  const mark = tried(() => readFileSync(join(folder, "current"), "utf8"));
  const by = tried(() => readFileSync(join(folder, mark!, "tool"), "utf8"));
  if (mark === undefined || by === undefined) return null;
  return { owner, mark, folder: join(folder, mark), by: by === tool ? null : by };
}

/** A run by the command of the commit `tool` that nothing was seen of yet, and the last one from now on. */
export function newRun({ owner, name, folder }: Question, tool: string): Run {
  const mark = `${name}-${randomUUID().slice(0, 8)}`;
  mkdirSync(join(folder, mark), { recursive: true });
  writeFileSync(join(folder, mark, "tool"), tool);
  replace(join(folder, "current"), mark);
  return { owner, mark, folder: join(folder, mark), by: null };
}

/**
 * Queues `play` in so many jobs and gives their ids; `play` finds the checkouts by their names, and the file `pairs` as
 * `$SX_IN/pairs`. With `background` the jobs come behind all others.
 */
export function submit(
  { owner, mark }: Run,
  checkouts: Readonly<Record<string, string>>,
  data: string,
  jobs: number,
  play: string,
  { background = false, pairs }: { readonly background?: boolean; readonly pairs?: string } = {},
): string[] {
  // prettier-ignore
  const ids = execFileSync("sx-job", [
    "submit", "--owner", owner, "--campaign", mark, "--class", "light", "--timeout", "10m", "--mem", "3G",
    ...(background ? ["--priority", "background"] : []),
    ...(pairs === undefined ? [] : ["--in", `pairs=${pairs}`]),
    ...Object.entries(checkouts).flatMap(([name, commit]) => ["--checkout", `${name}=${commit}`]), "--data", data,
    "--shards", String(jobs), "--", "bash", "-c", play,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  return ids.trim().split(/\s+/u);
}

/** Waits for these jobs, which come before those of others meanwhile, unless `passive`. How they end decides nothing. */
export function waitFor(ids: readonly string[], passive = false): void {
  const wait = ["wait", ...ids, "--max", "50m", ...(passive ? ["--passive"] : [])];
  spawnSync("sx-job", wait, { stdio: ["ignore", "ignore", "inherit"] });
}

/** The jobs of a run that still wait or run, so that nothing is asked twice; null where the queue does not say. */
export function openJobs({ owner, mark }: Run): string[] | null {
  const asked = ["status", "--owner", owner, "--campaign", mark, "--json", "--fields", "id,state"];
  // Where it knows no job it prints an empty list, and fails.
  const { stdout } = spawnSync("sx-job", asked, { encoding: "utf8", maxBuffer: 2 ** 28 });
  const jobs: unknown = tried(() => JSON.parse(stdout));
  if (!Array.isArray(jobs)) return null;
  // EVIDENCE: `sx-job status --json --fields` prints a list with these fields of each job.
  return (jobs as Readonly<Record<"id" | "state", string>>[])
    .filter(({ state }) => !["done", "failed", "cancelled"].includes(state))
    .map(({ id }) => id);
}

/** What one try of a job brought for one item. */
export interface Result<T> {
  readonly outcome: T;
  readonly job: string;
  readonly submitted: number;
}
/** For each item that was asked for all that was seen, the latest last. */
export type Came<T> = ReadonlyMap<string, readonly Result<T>[]>;

/** What `read` gives, if anything: what the queue publishes can go at any moment, and what cannot be read shows nothing. */
function tried<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
const namesIn = (folder: string): string[] => tried(() => readdirSync(folder)) ?? [];

/** Writes a file whole or not at all, whenever it is stopped and whoever reads or writes it too. */
function replace(path: string, text: string): void {
  const writing = `${path}.${process.pid}`;
  writeFileSync(writing, text);
  renameSync(writing, path);
}

/** Writes what came of `item` into `folder` of a job's results. */
export function publish(out: string, folder: string, item: string, outcome: unknown): void {
  mkdirSync(join(out, folder), { recursive: true });
  replace(join(out, folder, `${item}.json`), JSON.stringify(outcome));
}

/**
 * The try of a job whose results lie in `root/folder`, as NAME+ATTEMPT+SUBMITTED: NAME is the job's id, with ".attempt1"
 * and so on for a try before its last. Null for a folder that the queue has not published, or not whole.
 */
function tryIn(
  root: string,
  folder: string,
): { readonly of: string; readonly isBack: boolean } | null {
  const [, name, id, aside] = /^((\w+)(?:\.attempt\d+)?)(\.superseded\d+)?$/u.exec(folder) ?? [];
  const meta = tried(() => JSON.parse(readFileSync(join(root, folder, "meta.json"), "utf8")));
  if (name === undefined || meta?.id !== id) return null;
  if (name !== id && name !== `${id}.attempt${meta.attempt}`) return null;
  // Without the sums it is what arrived of results that could not be collected.
  if (!existsSync(join(root, folder, "SHA256SUMS"))) return null;
  if (existsSync(join(root, folder, "collect-failed.txt"))) return null;
  return { of: `${name}+${meta.attempt}+${meta.submitted}`, isBack: aside !== undefined };
}

/**
 * Keeps in `seen` the `files` that the queue has published of a run, under their try. No file here ever changes, so
 * calls at the same time do each other no harm.
 */
function see({ owner, mark }: Run, seen: string, folder: string, files: ReadonlySet<string>): void {
  const root = join(homedir(), "jobs/results", owner, mark);
  for (const published of namesIn(root)) {
    const each = tryIn(root, published);
    if (each === null) continue;
    const to = join(seen, each.of);
    // The queue took this try back.
    if (each.isBack) rmSync(to, { recursive: true, force: true });
    else mkdirSync(to, { recursive: true });
    const from = join(root, published, "out", folder);
    for (const file of each.isBack ? [] : namesIn(from)) {
      if (!files.has(file) || existsSync(join(to, file))) continue;
      const text = tried(() => readFileSync(join(from, file), "utf8"));
      if (text !== undefined) replace(join(to, file), text);
    }
  }
}

/** All that was ever seen of a run for the `items` it asked for, by the names that `publish` gave them in `folder`. */
export function collect<T>(run: Run | null, folder: string, items: readonly string[]): Came<T> {
  const came = new Map(items.map((item): [string, Result<T>[]] => [item, []]));
  if (run === null) return came;
  const seen = join(run.folder, "seen");
  see(run, seen, folder, new Set(items.map((item) => `${item}.json`)));
  const tries = namesIn(seen)
    .map((path) => {
      const [name, attempt, submitted] = path.split("+");
      return { path, name: name!, attempt: Number(attempt), submitted: Number(submitted) };
    })
    .sort((a, b) => a.submitted - b.submitted || a.attempt - b.attempt);
  // Another try under the same name took the place of the one before, with all that that one had.
  const last = new Map(tries.map((each) => [each.name, each]));
  for (const { path, name, submitted } of tries.filter((each) => last.get(each.name) === each))
    for (const file of namesIn(join(seen, path))) {
      // Undefined for what is no JSON, and for what another call is writing or takes back at this moment.
      const outcome = tried(() => {
        const text = readFileSync(join(seen, path, file), "utf8");
        // EVIDENCE: `publish` alone writes these files, and each command names the type that its own job publishes.
        return JSON.parse(text) as T;
      });
      const [job] = name.split(".");
      if (outcome !== undefined)
        came.get(file.replace(/\.json$/u, ""))?.push({ outcome, job: job!, submitted });
    }
  return came;
}

/** The last outcome of each item, for a command whose repeats measure anew; none where two jobs were queued at once. */
export const newest = <T>(came: Came<T>): Map<string, T> =>
  new Map(
    [...came].flatMap(([item, results]): [string, T][] => {
      const last = results.at(-1);
      const isLast = ({ job, submitted }: Result<T>): boolean =>
        job === last!.job || submitted < last!.submitted;
      return last !== undefined && results.every(isLast) ? [[item, last.outcome]] : [];
    }),
  );

/** Whether each of the `asked` items has a sound outcome, and the lines that say so, first in all that a command tells. */
export function standOf(
  run: Run | null,
  what: string,
  asked: number,
  failed: readonly string[],
  missing: readonly string[],
): { readonly text: string; readonly isWhole: boolean } {
  const isWhole = failed.length + missing.length === 0;
  const lines = [
    isWhole
      ? `Complete: each of the ${asked} ${what} has a sound result.`
      : `**Incomplete**: of ${asked} ${what} ${failed.length} failed and ${missing.length} have no result.`,
  ];
  if (failed.length > 0) lines.push(`- Failed: ${failed.join(", ")}`);
  if (missing.length > 0)
    lines.push(
      `- Without a result: ${missing.length === asked ? "all" : missing.map((item) => `\`${item}\``).join(", ")}`,
    );
  if (run === null)
    lines.push(
      "- There is no saved request for this comparison. One is found by its owner, sets, packages, commits and options: name the commits where this checkout stands at another.",
    );
  else if (!isWhole)
    lines.push(
      `- Its jobs, for as long as the queue keeps them: \`sx-job status --owner ${run.owner} --campaign ${run.mark}\`; \`sx-job again ID\` runs one again.`,
      `- To go on with it where jobs still wait or run: \`sx-job wait --owner ${run.owner} --campaign ${run.mark}\`, and then this command with \`--read\`.`,
    );
  if (run !== null && run.by !== null)
    lines.push(
      `- Played by this command as it stands at ${run.by}, and told by this checkout's: where the two differ in what they keep of a play, read it from that commit.`,
    );
  return { text: `${lines.join("\n")}\n`, isWhole };
}

/** Prints `text` and keeps the `files` of a run; the command fails unless `isGood`. */
export function tellRun(
  run: Run | null,
  text: string,
  files: Readonly<Record<string, string>>,
  isGood: boolean,
): void {
  if (run !== null)
    for (const [name, content] of Object.entries(files)) replace(join(run.folder, name), content);
  const kept = run === null ? "" : `\nIn ${run.folder}: ${Object.keys(files).join(" and ")}.`;
  console.log(`${text}${kept}`);
  if (!isGood) process.exitCode = 1;
}
