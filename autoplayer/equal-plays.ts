// Whether a change alters anything the autoplayer does; README.md, "Whether a change alters nothing", says how:
//   node autoplayer/equal-plays.ts SET --owner NAME --base COMMIT --steps 2000 [--head COMMIT]
//     [--hard | --only HASH,...] [--size | --read] [--background]
// Both are pushed commits. What it prints holds no text of a Tease; `differences.md` does.
import { writeFileSync } from "node:fs";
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

interface Judged {
  /** `HASH-SEED`. */
  readonly name: string;
  readonly verdict: "equal" | "different" | "neither" | "one side" | "failed" | "missing";
  /** The results without a failed play that are not alike; more than one where it was played again and came out otherwise. */
  readonly sound: readonly Pair[];
  /** The results with a failed play, the latest last. */
  readonly failed: readonly Pair[];
}

const SIDES = ["base", "head"] as const;
const failedIn = (pair: Pair) => SIDES.filter((side) => pair[side] === "failed");
/** Whether the last result of a pair failed in one of these ways on a side. */
const lastOne = ({ failed }: Judged, ...kinds: readonly string[]): boolean =>
  SIDES.some((side) => kinds.includes(failed.at(-1)?.failures?.[side]?.kind ?? ""));

function judge(name: string, results: readonly Pair[]): Judged {
  const failed = results.filter((pair) => failedIn(pair).length > 0);
  const good = results.filter((pair) => failedIn(pair).length === 0);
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

/**
 * The names of the `lacking` pairs for each job to play them. One whose play did not end has a job of its own, as it can
 * take the time of all that stand behind it. The pairs of a package stand together, so that a job mostly compiles it once.
 */
function jobsOf(lacking: readonly Judged[], steps: number): string[][] {
  const [alone, others] = [true, false].map((long) =>
    lacking.filter((pair) => lastOne(pair, "overran", "cut") === long).map(({ name }) => name),
  );
  const many = others!.length;
  const jobs = Math.min(many, Math.ceil((many * SIDES.length * steps) / JOB_STEPS));
  const from = (part: number): number => Math.floor((part * many) / jobs);
  return [
    ...alone!.map((name) => [name]),
    ...Array.from({ length: jobs }, (_, part) => others!.slice(from(part), from(part + 1))),
  ];
}

/** Tells of a pair whether nothing new came of it since it was one of the `lacking` ones. */
const unchangedSince = (lacking: readonly Judged[]): ((pair: Judged) => boolean) => {
  const had = new Map(lacking.map(({ name, failed }) => [name, failed.length]));
  return ({ name, sound, failed }) => sound.length === 0 && failed.length === had.get(name);
};

/**
 * Gives each of the `lacking` pairs its turn: a new result that is no cut, or a job of its own that this call queued. What a
 * pair had before counts for nothing but to put one whose play did not end in a job of its own. It ends early where a round
 * brought nothing new. `play` queues jobs, or with `null` waits for those of an earlier call, and says whether all have ended.
 */
export function playRounds(
  lacking: readonly Judged[],
  steps: number,
  play: (jobs: readonly (readonly string[])[] | null) => boolean,
  read: () => readonly Judged[],
  areOpen = false,
): void {
  const hadItsOwn = new Set<string>();
  let left = lacking;
  for (let isWaiting = areOpen; left.length > 0; isWaiting = false) {
    const jobs = isWaiting ? null : jobsOf(left, steps);
    for (const names of jobs ?? []) if (names.length === 1) hadItsOwn.add(names[0]!);
    if (!play(jobs)) return;
    const isOld = unchangedSince(left);
    const now = read().filter(({ name }) => left.some((pair) => pair.name === name));
    if (!isWaiting && now.every(isOld)) return;
    left = now.filter(
      (pair) =>
        !hadItsOwn.has(pair.name) &&
        (isOld(pair) || (pair.sound.length === 0 && lastOne(pair, "cut"))),
    );
  }
}

/** Each pair that failed, with the side and the reason of its last result, one from before a call that had it `lacking` as such. */
export const failuresOf = (pairs: readonly Judged[], lacking: readonly Judged[] = []): string[] =>
  having(pairs, "failed").map((each) => {
    const pair = each.failed.at(-1)!;
    const old = unchangedSince(lacking)(each) ? "nothing new in this call; before it, " : "";
    const reasons = Map.groupBy(
      failedIn(pair),
      (side) => pair.failures?.[side]?.why ?? "no reason kept",
    );
    const told = [...reasons].map(([why, some]) => `${some.join(" and ")}: ${why}`);
    return `\`${each.name}\` (${old}${told.join("; ")})`;
  });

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
function tellWhatCame(
  run: Run | null,
  pairs: readonly Judged[],
  lacking: readonly Judged[],
  about: string,
): void {
  const missing = having(pairs, "missing").map(({ name }) => name);
  const { text, isWhole } = standOf(
    run,
    "pairs",
    pairs.length,
    failuresOf(pairs, lacking),
    missing,
  );
  const reports =
    run === null || having(pairs, "different").length === 0
      ? ""
      : `The whole reports of a pair that differs lie in out/plays of its job, under ~/jobs/results/${run.owner}/${run.mark}, for as long as the queue keeps them.\n`;
  const [told, full] = [false, true].map(
    (each) => `${text}\n${about}\n${equalityOf(pairs, each)}${reports}`,
  );
  tellRun(run, told!, { "differences.md": full! }, isWhole && areEqual(pairs));
}

/** Plays the pairs that `lack` a sound outcome, after the `open` jobs of an earlier call, if any. */
function playWhatLacks(
  run: Run,
  open: readonly string[],
  lack: readonly Judged[],
  { checkouts, set, steps, background }: ReturnType<typeof askedFor>,
  packs: string,
  read: () => readonly Judged[],
): void {
  const queue = (jobs: readonly (readonly string[])[]): string[] => {
    // A file for each time: `sx-job again` reads that of its own job.
    const pairs = join(run.folder, `pairs-${Date.now()}.txt`);
    writeFileSync(pairs, `${jobs.map((names) => names.join(" ")).join("\n")}\n`, { flag: "wx" });
    const play = `node "$SX_CHECKOUT_tool/dist/autoplayer/equal-plays-job.js" "$SX_IN/pairs" ${packs} ${set} "$SX_OUT" "$SX_CHECKOUT_base" "$SX_CHECKOUT_head" ${steps} {i}`;
    return submit(run, checkouts, packs, jobs.length, play, { background, pairs });
  };
  const play = (jobs: readonly (readonly string[])[] | null): boolean => {
    waitFor(jobs === null ? open : queue(jobs), true);
    return openJobs(run)?.length === 0;
  };
  playRounds(lack, steps, play, read, open.length > 0);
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
  const read = (): Judged[] => judged(collect<Pair>(run, "pairs", names));
  let pairs = read();
  const lacking = having(pairs, "failed", "missing");
  const sound = names.length - lacking.length;
  const size = `${hashes.length} packages of ${set}: ${names.length} pairs of plays, each asked for ${steps} steps.`;
  if (asked.size) {
    console.log(
      `${size} ${sound} have a sound result; the others take ${jobsOf(lacking, steps).length} jobs, and what those leave unplayed some more.`,
    );
    return;
  }
  if (!asked.read && lacking.length > 0) {
    run ??= newRun(question, tool);
    const packs = layOut(folder, hashes, { [set]: packages });
    if (open !== null) playWhatLacks(run, open, lacking, asked, packs, read);
    pairs = read();
  }
  const reused = asked.read
    ? ""
    : ` ${sound} of them had a sound result before this call${lacking.length === 0 ? ", which queued nothing" : ""}.`;
  const unasked =
    open === null && lacking.length > 0
      ? "\nThe queue does not say whether jobs of this run are open, so none was queued."
      : "";
  const about = `${size}${reused}${unasked}
Base: ${set} on ${base}. Head: the same on ${head}. Every field of a pair's two reports is compared, with a clock that stands still: this says nothing of time.
`;
  tellWhatCame(run, pairs, asked.read ? [] : lacking, about);
}

if (import.meta.main) command();
