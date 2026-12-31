// Whether a change alters anything the autoplayer does; README.md, "Whether a change alters nothing", says how:
//   node autoplayer/equal-plays.ts SET --owner NAME --base COMMIT --steps 2000 [--head COMMIT]
//     [--hard | --only HASH,...] [--size | --read] [--background]
// Both are pushed commits. What it prints holds no text of a Tease; `differences.md` does.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parseArgs } from "node:util";
import type { Pair } from "./equal-plays-job.js";
import type { Came, Run } from "./runs.js";

// Node runs this file as it stands, and then the modules beside it are `.ts` too.
const [beside, runs] = ["./new-teases", "./runs"].map((name) => name + extname(import.meta.url));
// EVIDENCE: `beside` is that module, by the ending it has here.
const { chosenFrom, commitOf, layOut, SEEDS } = (await import(
  beside!
)) as typeof import("./new-teases.js");
// EVIDENCE: likewise.
const { collect, lastRun, newRun, openJobs, questionOf, standOf, submit, tellRun, waitFor } =
  (await import(runs!)) as typeof import("./runs.js");

/** So many steps in a job, over all its plays, that it stays under the ten minutes of a light one. */
const JOB_STEPS = 32_000;
const jobsFor = (pairs: number, steps: number): number =>
  Math.min(pairs, Math.ceil((pairs * 2 * steps) / JOB_STEPS));

interface Judged {
  /** `HASH-SEED`. */
  readonly name: string;
  readonly verdict: "equal" | "different" | "neither" | "one side" | "failed" | "missing";
  /** The results without a failed play that are not alike; more than one where it was played again and came out otherwise. */
  readonly sound: readonly Pair[];
  /** The sides on which a play of it failed. */
  readonly failed: readonly ("base" | "head")[];
}

function judge(name: string, results: readonly Pair[]): Judged {
  const failed = (["base", "head"] as const).filter((side) =>
    results.some((pair) => pair[side] === "failed"),
  );
  const good = results.filter(({ base, head }) => base !== "failed" && head !== "failed");
  const sound = [...new Map(good.map((pair) => [JSON.stringify(pair), pair])).values()];
  const [pair] = sound;
  const verdictOf = (): Judged["verdict"] => {
    if (pair === undefined) return results.length === 0 ? "missing" : "failed";
    if (sound.length > 1 || pair.first.length > 0) return "different";
    if (pair.base !== pair.head) return "one side";
    return pair.base === "played" ? "equal" : "neither";
  };
  return { name, verdict: verdictOf(), sound, failed };
}

/** What came for each pair that was asked for. */
export const judged = (came: Came<Pair>): Judged[] =>
  [...came].map(([name, results]) =>
    judge(
      name,
      results.map(({ outcome }) => outcome),
    ),
  );

const having = (pairs: readonly Judged[], ...wanted: Judged["verdict"][]): Judged[] =>
  pairs.filter(({ verdict }) => wanted.includes(verdict));

/** Whether at least one pair is equal, and every other one too or its package compiles on neither side. */
export const areEqual = (pairs: readonly Judged[]): boolean =>
  having(pairs, "equal").length > 0 && having(pairs, "equal", "neither").length === pairs.length;

/** The pairs by their packages, with the seed where it is one of them only. */
const named = (pairs: readonly Judged[]): string =>
  [...Map.groupBy(pairs, ({ name }) => name.split("-")[0]!)]
    .map(([hash, some]) =>
      some.length === SEEDS.length
        ? `\`${hash}\``
        : `\`${hash}\` seed ${some[0]!.name.split("-")[1]}`,
    )
    .join(", ");

/** How the two sides of one pair differ; `full` adds the values. */
function differenceOf(pair: Judged, full: boolean): string[] {
  const attempts = pair.sound.filter(({ first }) => first.length > 0);
  const parts = attempts.slice(0, 1).map(({ fields, first }) => {
    const all = Object.entries(fields).map(([field, many]) => `${many} in \`${field}\``);
    return `${all.join(", ")}; the first at \`${first[0]!.path}\``;
  });
  if (pair.sound.length > 1) parts.push("it was played again and came out otherwise");
  const out = [`- ${named([pair])}: ${parts.join("; ")}`];
  if (full)
    for (const [index, { first }] of attempts.entries())
      for (const { path, base, head } of first)
        out.push(
          `  - ${attempts.length > 1 ? `result ${index + 1}, ` : ""}\`${path}\`: ${base} → ${head}`,
        );
  return out;
}

/** What the sound pairs say, each counted once. `full` adds the values that differ, which hold text of the Teases. */
export function equalityOf(pairs: readonly Judged[], full = false): string {
  const count = (...wanted: Judged["verdict"][]): number => having(pairs, ...wanted).length;
  const out = [
    `**Of ${pairs.length} pairs ${count("equal")} are equal, ${count("different")} different, and ${count("neither", "one side")} do not compile.**`,
  ];
  const oneSide = (side: "base" | "head"): Judged[] =>
    having(pairs, "one side").filter(({ sound }) => sound[0]![side] === "refused");
  for (const [title, some] of [
    ["does not compile on either side", having(pairs, "neither")],
    ["does not compile on the base only", oneSide("base")],
    ["does not compile on the head only", oneSide("head")],
    [
      "counted by a sound attempt, though another one failed",
      pairs.filter(({ sound, failed }) => sound.length > 0 && failed.length > 0),
    ],
  ] as const)
    if (some.length > 0) out.push(`- ${title}: ${named(some)}`);
  const different = having(pairs, "different");
  const fields = Map.groupBy(
    different.flatMap(({ sound }) => [
      ...new Set(sound.flatMap((pair) => Object.keys(pair.fields))),
    ]),
    (field) => field,
  );
  if (fields.size > 0)
    out.push(
      `- fields that differ: ${[...fields].map(([field, all]) => `\`${field}\` in ${all.length} pairs`).join(", ")}`,
    );
  for (const each of different) out.push(...differenceOf(each, full));
  return `${out.join("\n")}\n`;
}

/** What the command line asks for. */
function askedFor() {
  const { values, positionals } = parseArgs({
    options: {
      owner: { type: "string" },
      base: { type: "string" },
      head: { type: "string", default: "HEAD" },
      steps: { type: "string" },
      hard: { type: "boolean", default: false },
      only: { type: "string" },
      size: { type: "boolean", default: false },
      read: { type: "boolean", default: false },
      background: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });
  const { owner, base } = values;
  const [set] = positionals;
  const steps = Number(values.steps);
  if (
    set === undefined ||
    positionals.length > 1 ||
    owner === undefined ||
    base === undefined ||
    !Number.isInteger(steps) ||
    steps < 1
  )
    throw new Error(
      "Name one set, --owner, --base and --steps, a whole number from 1; the head of this file says how.",
    );
  const checkouts = { base: commitOf(base), head: commitOf(values.head), tool: commitOf("HEAD") };
  return { ...values, set, owner, steps, checkouts };
}

/** Tells and keeps how the pairs came out; `about` says what was asked for. */
function tellWhatCame(run: Run | null, pairs: readonly Judged[], about: string): void {
  const failed = having(pairs, "failed").map(
    (pair) => `\`${pair.name}\` (${pair.failed.join(" and ")})`,
  );
  const missing = having(pairs, "missing").map(({ name }) => name);
  const { text, isWhole } = standOf(run, "pairs", pairs.length, failed, missing);
  const reports =
    run === null || having(pairs, "different").length === 0
      ? ""
      : `The whole reports of a pair that differs lie in out/plays of its job, under ~/jobs/results/${run.owner}/${run.mark}, for as long as the queue keeps them.\n`;
  const [told, full] = [false, true].map(
    (each) => `${text}\n${about}\n${equalityOf(pairs, each)}${reports}`,
  );
  tellRun(run, told!, { "differences.md": full! }, isWhole && areEqual(pairs));
}

/** How many of the pairs had a sound outcome when the last input of a run was prepared, which holds the others. */
function answeredBefore(run: Run | null, asked: number): number {
  if (run === null) return 0;
  const inputs = readdirSync(run.folder).filter((name) => name.startsWith("pairs-"));
  const last = inputs.sort().at(-1);
  if (last === undefined) return 0;
  return asked - readFileSync(join(run.folder, last), "utf8").trim().split("\n").length;
}

/** Plays the pairs that `lack` a sound outcome, or waits for the `open` jobs of before, which still do. */
function playWhatLacks(
  run: Run,
  open: readonly string[],
  lack: readonly string[],
  { checkouts, steps, background }: ReturnType<typeof askedFor>,
  folder: string,
): void {
  if (open.length > 0) waitFor(open, true);
  else {
    // A file for each time: `sx-job again` reads that of its own job.
    const pairs = join(run.folder, `pairs-${Date.now()}.txt`);
    writeFileSync(pairs, `${lack.join("\n")}\n`, { flag: "wx" });
    const play = `node "$SX_CHECKOUT_tool/dist/autoplayer/equal-plays-job.js" "$SX_IN/pairs" ${folder}/set/plays "$SX_OUT" "$SX_CHECKOUT_base" "$SX_CHECKOUT_head" ${steps} {i} {n}`;
    const jobs = jobsFor(lack.length, steps);
    waitFor(submit(run, checkouts, join(folder, "set"), jobs, play, { background, pairs }), true);
  }
}

function command(): void {
  const asked = askedFor();
  const { set, owner, steps, checkouts } = asked;
  const { base, head, tool } = checkouts;
  const { hashes, packages, folder } = chosenFrom(set, asked);
  const names = hashes.flatMap((hash) => SEEDS.map((seed) => `${hash}-${seed}`));
  const question = questionOf(folder, owner, "equal-plays", { set, base, head, hashes, steps });
  let run = lastRun(question, tool);
  // What another commit's command judged can be read, and does not count for this one's.
  if (!asked.read && run !== null && run.by !== null) run = null;
  // Asked before the results are read, so that what ends in between is not played again.
  const open = run === null || asked.read || asked.size ? [] : openJobs(run);
  let pairs = judged(collect<Pair>(run, "pairs", names));
  const lacking = having(pairs, "failed", "missing").map(({ name }) => name);
  const size = `${hashes.length} packages of ${set}: ${names.length} pairs of plays, each asked for ${steps} steps.`;
  if (asked.size) {
    console.log(
      `${size} ${names.length - lacking.length} have a sound result; the others take ${jobsFor(lacking.length, steps)} jobs.`,
    );
    return;
  }
  if (!asked.read && lacking.length > 0) {
    run ??= newRun(question, tool);
    layOut(folder, hashes, { plays: packages });
    if (open !== null) playWhatLacks(run, open, lacking, asked, folder);
    pairs = judged(collect<Pair>(run, "pairs", names));
  }
  const reused =
    asked.read || lacking.length > 0
      ? `${answeredBefore(run, names.length)} pairs already had a sound result when the last input was prepared.`
      : `All ${names.length} pairs had a sound result before this call, which queued nothing.`;
  const unasked =
    open === null && lacking.length > 0
      ? "\nThe queue does not say whether jobs of this run are open, so none was queued."
      : "";
  const about = `${size} ${reused}${unasked}
Base: ${set} on ${base}. Head: the same on ${head}. Every field of a pair's two reports is compared, with a clock that stands still: this says nothing of time.
`;
  tellWhatCame(run, pairs, about);
}

if (import.meta.main) command();
