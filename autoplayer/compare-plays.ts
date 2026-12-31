// long-comment -- an invariant: what each figure counts, and when two may be compared
// The owner's four figures of a watch, or of a change that should make the autoplayer faster, through the job queue:
//   node autoplayer/compare-plays.ts SET --owner NAME (--watch NAME | --base COMMIT) [--head COMMIT]
//     [--hard | --only HASH,...] [--seeds 1,2] [--seconds 30] [--rounds 1] [--size | --read] [--passive]
//     [--right ID,...] [--wrong ID,...]
// The head is a pushed commit, this checkout's if none is named. With --watch, the base is the head without that watch.
// --passive: the jobs wait their turn in the queue, for a run over a whole set that others should not wait for.
// A unit is one package with one seed: the base, the head and the base again, side by side on one worker, each for a
// tenth of a second in turn. One after another, the worker's load made a play differ by 9 % from itself, so by 3 %.
//
// 1. Slower: the processor time of the head over the mean of the base's two plays, up to the last step that all three
//    came to. Each package counts once, however long it plays; one that plays under MIN_SECONDS is not timed. Where the
//    two sides play differently, it compares different work. A play notes its time only now and then, and one step can
//    take seconds: `secondsOf` says how a play without a note at that step is timed. That is an estimate, and the table
//    gives the least and the most that the notes allow, wherever they leave room.
// 2. Reach: the share of the reachable code that ran within the asked seconds of processor time, as each side played.
//    It also counts code that stands only behind a crash no session got past, which `Report.percent` leaves out: else a
//    side that finds one more crash would seem to reach more.
//    What a side would lose by being slower is not estimated from figure 1.
// 3. Found: a fault counts once for a package. The head's plays stand against the base's first ones, one a unit. A
//    place that held several kinds is one too, but not where it only takes what comes from outside: those are counted
//    apart. The plays after the search, with other values from outside, are not in figure 1.
// 4. Wrong: how many of the finds that no play of the base gave a person judged wrong. The tool cannot tell.
//
// The clocks of a play are changed here, on both sides alike: its processor time leaves out the kernel's, and
// performance.now(), by which a watch or the shortening of a find keeps to a time limit, gives the time of the play's own
// thread and not the time that passes. So a watch can look more or less often than in a play outside this tool.
//
// Beside figures 1 to 3 stands their noise: the same figure for the base again against the base, with the same seeds.
// That is one sample and no bound: where a difference is not well above it, add rounds or say that none was seen.
// It hides the luck of the seed: a change that makes GOD play otherwise at all gives each package another draw, which
// can reach ten points more or less without being better or worse. So the table marks a package whose seeds all say the
// same, each seed counted once, over all its rounds, and the base by the mean of its two plays:
// - Reach: every seed of the head reached more than all the base's seeds did, or every one less.
// - Time: every seed was slower, or every one faster, and by more than the base's two plays differ with any.
// A mark says that and no more. What chance alone would mark stands beside it by a simple model, which holds only
// roughly: the two sides share their seeds, and plays that come out equal are never marked.
// Two runs may be compared where set, packages, seeds, seconds and measured units are the same, and then only by the
// differences: the seconds and the reach of a play hang on the worker. Seconds matter to a watch too, since one that
// looks ever less often costs a short play more. `finds.md` names the measured units of each package.
// Both commits must mark their steps (#9158), or a play cannot be timed. This checkout's head, a pushed commit too,
// plays them, so that both sides and every commit get the same turns and clocks.
//
// Whether a change alters anything that the autoplayer finds, `equal-plays.ts` tells.
//
// It fails where a play failed or a unit lacks (README.md, "What a run says of itself").
//
// It runs without a build. What it prints holds no text of a Tease; `finds.md` does.
import { spawnSync } from "node:child_process";
import { extname, join } from "node:path";
import { parseArgs } from "node:util";
import type { Play, Side, Unit } from "./compare-plays-job.js";
import type { Came, Run } from "./runs.js";

// Node runs this file as it stands, and then the modules beside it are `.ts` too.
const [beside, runs, timed] = ["./new-teases", "./runs", "./timed-units"].map(
  (name) => name + extname(import.meta.url),
);
// EVIDENCE: `beside` is that module, by the ending it has here.
const { chosenFrom, commitOf, hashOf, layOut, listed, SEEDS, watchesOf } = (await import(
  beside!
)) as typeof import("./new-teases.js");
// EVIDENCE: likewise.
const { collect, lastRun, newest, newRun, questionOf, standOf, submit, tellRun, waitFor } =
  (await import(runs!)) as typeof import("./runs.js");
// EVIDENCE: likewise.
const { nameOf, unitsOf } = (await import(timed!)) as typeof import("./timed-units.js");

/** So much play in a job that it stays under the ten minutes of a light one, also where plays overrun. */
const JOB_SECONDS = 180;
/** For the base's two plays together, over all units of a package. */
const MIN_SECONDS = 2;
/** How many packages the list tells one by one. */
const TOLD = 12;

export interface Asked {
  readonly packages: number;
  readonly seeds: readonly number[];
  readonly seconds: number;
  readonly rounds: number;
  /** What the two sides are, in words. */
  readonly base: string;
  readonly head: string;
  readonly watch: string | null;
  readonly right: readonly string[];
  readonly wrong: readonly string[];
}

interface Complete extends Unit {
  readonly plays: Readonly<Record<Side, Play>>;
}

const isComplete = (unit: Unit): unit is Complete =>
  Object.values(unit.plays).every((play) => typeof play !== "string");

const sum = (numbers: readonly number[]): number => numbers.reduce((a, b) => a + b, 0);
const mean = (numbers: readonly number[]): number => sum(numbers) / Math.max(1, numbers.length);

/** What `part` of the numbers do not exceed; between two of them it is taken as even. */
function at(part: number, numbers: readonly number[]): number {
  const sorted = numbers.toSorted((a, b) => a - b);
  const place = part * (sorted.length - 1);
  const [below, above] = [sorted[Math.floor(place)]!, sorted[Math.ceil(place)]!];
  return below + (place % 1) * (above - below);
}

const coveredAt = ({ curve }: Play, seconds: number): number =>
  curve.findLast((mark) => mark.seconds <= seconds)?.covered ?? 0;

const SIDES = ["base", "head", "again"] as const;

type Bounded = Readonly<Record<"told" | "least" | "most", number>>;

/**
 * The time of each play up to the last step that all three came to. One that went on may have no note there. Its notes
 * before and after that step then give the `least` and the `most`. `told` is the estimate between them: since the last
 * step at which all three noted their time, it took as long as those that stopped there, on average.
 */
function secondsOf(plays: Complete["plays"]): Record<Side, Bounded> {
  const curves = SIDES.map((side) => plays[side].curve);
  const last = Math.min(...curves.map((curve) => curve.at(-1)!.step));
  const noted = curves.map((curve) => new Set(curve.map(({ step }) => step)));
  const shared = Math.max(...noted[0]!.intersection(noted[1]!).intersection(noted[2]!));
  const times = curves.map((curve) => {
    const index = curve.findLastIndex(({ step }) => step <= last);
    const before = curve[index]!;
    return {
      least: before.seconds,
      most: before.step === last ? before.seconds : curve[index + 1]!.seconds,
      shared: curve.findLast(({ step }) => step === shared)!.seconds,
      isLast: index === curve.length - 1,
    };
  });
  const stopped = times.filter(({ isLast }) => isLast);
  const since = mean(stopped.map((time) => time.least - time.shared));
  const [base, head, again] = times.map(({ least, most, shared: before }) => {
    return { least, most, told: Math.min(most, Math.max(least, before + since)) };
  });
  return { base: base!, head: head!, again: again! };
}

interface Row {
  readonly hash: string;
  /** The time over the base's, or `null` for a play too short to time. */
  readonly head: number | null;
  readonly again: number | null;
  /** The least and the most that `head` can be by the notes. */
  readonly allowed: readonly [number, number];
  readonly percent: Readonly<Record<Side, number>>;
  /** The least and the most that a seed of the base reached. */
  readonly spread: readonly [number, number];
  /** What the head reached more than the base, by the same means of each seed as `spread` and `apart`. */
  readonly more: number;
  readonly seeds: number;
  /** Whether there are several seeds and all say the same, as the head of this file tells it. */
  readonly apart: Readonly<Record<"time" | "reach", boolean>>;
  /** The seed and the round of each unit. */
  readonly units: readonly string[];
}

/** The time of the head over the mean of the base's, and of the base again over the first; `both` is in seconds. */
function ratiosOf(
  units: readonly Complete[],
): Record<"both" | "head" | "again" | "least" | "most", number> {
  const seconds = units.map(({ plays }) => secondsOf(plays));
  const of = (side: Side, key: keyof Bounded): number =>
    sum(seconds.map((each) => each[side][key]));
  const both = (key: keyof Bounded): number => of("base", key) + of("again", key);
  return {
    both: both("told"),
    head: (2 * of("head", "told")) / both("told"),
    again: of("again", "told") / of("base", "told"),
    least: (2 * of("head", "least")) / both("most"),
    most: (2 * of("head", "most")) / both("least"),
  };
}

/** Whether all of `ours` lie above all of `theirs`, or all below. */
const areApart = (ours: readonly number[], theirs: readonly number[]): boolean =>
  Math.min(...ours) > Math.max(...theirs) || Math.max(...ours) < Math.min(...theirs);

/** How often chance sets so many seeds apart: of reach where all are independent draws, of time where each is a fair coin. */
const CHANCE = {
  reach: (seeds: number): number =>
    Array.from({ length: seeds }, (_, index) => (index + 1) / (seeds + index + 1)).reduce(
      (a, b) => a * b,
      2,
    ),
  time: (seeds: number): number => 2 ** (1 - seeds),
};

function rowOf(hash: string, units: readonly Complete[], limit: number): Row {
  const percentOf = (some: readonly Complete[], side: Side): number =>
    mean(
      some.map(({ plays: { [side]: play } }) => (100 * coveredAt(play, limit)) / play.reachable),
    );
  const percent = (side: Side): number => percentOf(units, side);
  const seeds = [...Map.groupBy(units, ({ seed }) => seed).values()];
  const reached = seeds.map((some) => mean([percentOf(some, "base"), percentOf(some, "again")]));
  const own = seeds.map((some) => percentOf(some, "head"));
  const times = seeds.map(ratiosOf);
  const ratios = ratiosOf(units);
  const isTimed = ratios.both >= MIN_SECONDS;
  const noise = Math.max(...times.map(({ again }) => Math.abs(Math.log(again))));
  const slowed = times.map(({ head }) => Math.log(head));
  const isMany = seeds.length > 1;
  return {
    hash,
    head: isTimed ? ratios.head : null,
    again: isTimed ? ratios.again : null,
    allowed: [ratios.least, ratios.most],
    percent: { base: percent("base"), head: percent("head"), again: percent("again") },
    spread: [Math.min(...reached), Math.max(...reached)],
    more: mean(own) - mean(reached),
    seeds: seeds.length,
    apart: {
      time: isMany && isTimed && areApart(slowed, [-noise, noise]),
      reach: isMany && areApart(own, reached),
    },
    units: units.map(({ seed, round }) => `${seed}.${round}`).sort(),
  };
}

type Find = Play["finds"][number] & { readonly hash: string; readonly id: string };

/** What the plays of one side gave, each fault of a package once. */
function findsOf(units: readonly Complete[], side: Side): Map<string, Find> {
  const finds = units.flatMap(({ hash, plays }) =>
    plays[side].finds.map((find) => {
      const id = hashOf(`${hash} ${find.fault}`).slice(0, 8);
      return [id, { ...find, hash, id }] as const;
    }),
  );
  return new Map(finds);
}

const signed = (value: number, digits = 1): string => {
  const text = value.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : value > 0 ? `+${text}` : text;
};
const slower = (ratio: number | null): string =>
  ratio === null ? "too short" : `${signed((ratio - 1) * 100)} %`;

/** The first two figures as the head has them, or as the base again has them: the noise. */
function costOf(rows: readonly Row[], side: "head" | "again"): Record<"time" | "reach", string> {
  const timed = rows.flatMap(({ hash, [side]: ratio }) =>
    ratio === null ? [] : [{ hash, ratio }],
  );
  const ratios = timed.map(({ ratio }) => ratio);
  const most = timed.find(({ ratio }) => ratio === Math.max(...ratios));
  const points = rows.map(({ hash, percent }) => ({ hash, more: percent[side] - percent.base }));
  const worst = points.toSorted((a, b) => a.more - b.more)[0]!;
  return {
    time:
      most === undefined
        ? "no play was long enough to time"
        : `${slower(at(0.5, ratios))} in the middle package, half of them from ${slower(at(0.25, ratios))} to ${slower(at(0.75, ratios))}, the most ${slower(most.ratio)} (\`${most.hash}\`)`,
    reach: `${signed(mean(points.map(({ more }) => more)), 2)} points, the least ${signed(worst.more, 2)} (\`${worst.hash}\`), ${points.filter(({ more }) => more < -1).length} packages more than a point less`,
  };
}

/** How the packages stand beside the luck of the seed, in time and in reach, what lost most first. */
function luckOf(rows: readonly Row[]): Record<"time" | "reach", string[]> {
  const several = rows.filter(({ seeds }) => seeds > 1);
  const told = (figure: "time" | "reach", some: readonly Row[], of: (row: Row) => string) => {
    const marked = some.filter(({ apart }) => apart[figure]);
    const names = marked.slice(0, TOLD).map((row) => `\`${row.hash}\` ${of(row)}`);
    if (marked.length > TOLD)
      names.push(`and ${marked.length - TOLD} more, marked in the table of \`finds.md\``);
    const chance = sum(some.map(({ seeds }) => CHANCE[figure](seeds)));
    return {
      marked: [`${marked.length} of ${some.length} packages`, ...names].join(", "),
      // Rounded up, so that a little is no zero, but for what the arithmetic adds.
      byChance: (Math.ceil(chance * 10 - 1e-6) / 10).toFixed(1),
    };
  };
  if (several.length === 0) {
    const none = "- Luck of the seed: one seed says nothing of it; name more with `--seeds`.";
    return { time: [none], reach: [none] };
  }
  const time = told(
    "time",
    several.filter(({ head }) => head !== null).toSorted((a, b) => b.head! - a.head!),
    ({ head }) => slower(head),
  );
  const reach = told(
    "reach",
    several.toSorted((a, b) => a.more - b.more),
    ({ more }) => signed(more, 2),
  );
  const spreads = several.map(({ hash, spread: [least, most] }) => ({ hash, wide: most - least }));
  const widest = spreads.toSorted((a, b) => b.wide - a.wide)[0]!;
  const wides = spreads.map(({ wide }) => wide);
  return {
    time: [
      `- Slower with every seed, or faster with every seed, by more than the base's two plays differ with any: ${time.marked}. Were each seed as likely slower as faster, chance would do that to at most ${time.byChance} of them.`,
    ],
    reach: [
      `- Luck of the seed, the base's seeds against each other: ${at(0.5, wides).toFixed(2)} points apart in the middle package, at most ${widest.wide.toFixed(2)} (\`${widest.hash}\`), more than a point in ${wides.filter((wide) => wide > 1).length} of ${several.length} packages.`,
      `- Every seed of the head above all of the base's, or below all, by the mean of the base's two plays: ${reach.marked}. Were all seeds independent draws, chance would do that to at most ${reach.byChance} of them.`,
    ],
  };
}

function tableOf(rows: readonly Row[]): string[] {
  const line = ({ hash, head, again, allowed, percent, spread, apart, units }: Row): string => {
    const marks = (["time", "reach"] as const).filter((figure) => apart[figure]);
    const [least, most] = allowed.map(slower);
    const room = head === null || least === most ? "" : `${least} to ${most}`;
    return `| \`${hash}\` | ${slower(head)} (${slower(again)}) | ${room} | ${percent.base.toFixed(1)}, ${percent.head.toFixed(1)}, ${percent.again.toFixed(1)} | ${spread.map((each) => each.toFixed(1)).join(" to ")} | ${marks.join(", ")} | ${units.join(", ")} |`;
  };
  return [
    "| Package | Time (noise) | Time that the notes allow | Percent reached: base, head, base again | The base's seeds | Every seed apart | Units: seed.round |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.toSorted((a, b) => (b.head ?? 0) - (a.head ?? 0)).map(line),
  ];
}

/** `full` adds what holds names and text of the Teases. */
function tell(
  { id, hash, kind, code, at: place, replayed, after, message, way }: Find,
  full: boolean,
): string[] {
  const where = place === null ? "" : ` at ${full ? place : `line ${place.split(":").at(-1)}`}`;
  return [
    `- ${id}: \`${hash}\` ${kind} ${code}${where}, ${way.length} inputs${replayed ? "" : ", NOT REPLAYED"}${after === undefined ? "" : ", only after GOD put in another value from outside"}`,
    ...(full ? [`  - ${message}`, `  - way: ${way.join(" > ") || "start"}`] : []),
    ...(full && after !== undefined ? [`  - after ${after}`] : []),
  ];
}

/** What was asked for, and how many of the plays completed or were left out. */
function playsOf(units: readonly Unit[], asked: Asked): string[] {
  const { seeds, seconds, rounds } = asked;
  const outcomes = units.flatMap(({ hash, plays }) =>
    Object.entries(plays).map(([side, play]) => ({ hash, side, play })),
  );
  const hashes = (wanted: string, side?: Side): string[] => [
    ...new Set(
      outcomes
        .filter((each) => each.play === wanted && (side === undefined || each.side === side))
        .map(({ hash }) => hash),
    ),
  ];
  const expected = asked.packages * seeds.length * rounds * 3;
  const completed = outcomes.filter(({ play }) => typeof play !== "string").length;
  const refused = outcomes.filter(({ play }) => play === "refused" || play === "unplayed").length;
  const complete = units.filter(isComplete);
  const names = (some: readonly string[]): string =>
    some.map((hash) => `\`${hash}\``).join(", ") || "none";
  return [
    `Base: ${asked.base}. Head: ${asked.head}.`,
    `${asked.packages} packages, seeds ${seeds.join(", ")}, at most ${seconds} seconds of processor time a play, ${rounds} rounds of base, head and base again. Compare with a run of the same set, packages, seeds, seconds and measured units only, and then the differences and not the seconds or the percent of a play.`,
    `**${completed} of ${expected} plays completed;** ${refused} not played, since the package does not compile on one side or both. The figures are from the ${complete.length} units, of ${expected / 3}, whose three plays all completed; the table names them.`,
    ...(["base", "head"] as const).flatMap((side) => {
      const some = hashes("unplayed", side);
      return some.length > 0 ? [`- Compile on the ${side} only: ${names(some)}`] : [];
    }),
  ];
}

/** The finds that no play of the base gave. */
function gainedIn(units: readonly Complete[]): Find[] {
  const [base, head, again] = SIDES.map((side) => findsOf(units, side));
  return [...head!.values()].filter(({ id }) => !base!.has(id) && !again!.has(id));
}

/** What is wrong with the judgments that were given, if anything: each must fit a find that a person can judge. */
export function misjudged(units: readonly Unit[], { right, wrong }: Asked): string | null {
  const twice = right.filter((id) => wrong.includes(id));
  if (twice.length > 0) return `Judged both right and wrong: ${twice.join(", ")}.`;
  const gained = gainedIn(units.filter(isComplete));
  const unknown = [...right, ...wrong].filter((id) => !gained.some((find) => find.id === id));
  if (unknown.length === 0) return null;
  return `Judged, but no find that only the head gave: ${unknown.join(", ")}.`;
}

/** The four figures over `units`, by hash; `full` gives every package and the finds with their text. */
export function figuresOf(units: readonly Unit[], asked: Asked, full = false): string {
  const { seconds, watch } = asked;
  const [right, wrong] = [new Set(asked.right), new Set(asked.wrong)];
  const complete = units.filter(isComplete);
  const out = playsOf(units, asked);
  if (complete.length === 0) return `${out.join("\n")}\n`;
  const rows = [...Map.groupBy(complete, ({ hash }) => hash)].map(([hash, some]) =>
    rowOf(hash, some, seconds),
  );
  const [head, noise] = [costOf(rows, "head"), costOf(rows, "again")];
  const luck = luckOf(rows);
  const percent = (side: Side): string => mean(rows.map((row) => row.percent[side])).toFixed(2);
  const [base, found, again] = SIDES.map((side) => findsOf(complete, side));
  const without = (some: Map<string, Find>, ...others: Map<string, Find>[]): Find[] =>
    [...some.values()].filter(({ id }) => others.every((other) => !other.has(id)));
  const gained = gainedIn(complete);
  const lost = without(base!, found!).filter(({ id }) => again!.has(id));
  const open = gained.filter(({ id }) => !right.has(id) && !wrong.has(id));
  out.push(
    "",
    `**1. How much slower,** in processor time for the same steps: ${head.time}.`,
    `- Noise, the base against itself: ${noise.time}.`,
    ...luck.time,
    `**2. How much it reaches in the same time:** ${percent("head")} % of the reachable code, the base ${percent("base")} %: ${head.reach}. This also counts code that stands only behind a crash no session got past, which the percentage of a report leaves out since #9339. A default that no call leaves out does not count as reachable since then, so a side from before it counts a little more.`,
    `- Noise, the base against itself: ${noise.reach}.`,
    ...luck.reach,
    `**3. What it found:** ${found!.size} faults, ${without(found!, base!).length} of them not among the ${base!.size} of the base's first plays; it missed ${without(base!, found!).length} of those.`,
    `- Noise, the base against itself: ${again!.size} faults, ${without(again!, base!).length} of them not among those, and ${without(base!, again!).length} missed.`,
    `- No play of the base gave ${gained.length} of the head's, and both gave ${lost.length} that the head did not.`,
  );
  if (watch !== null) {
    const watches = complete.flatMap(({ plays }) =>
      plays.head.watches.filter(({ name }) => name === watch),
    );
    out.push(...watchesOf(watches).map((line) => `- ${line}`));
  }
  const outside = complete.flatMap(({ hash, plays }) =>
    plays.head.outside.map((id) => ({ hash, id: `${hash} ${id}` })),
  );
  if (outside.length > 0)
    out.push(
      `- Not among the faults: ${new Set(outside.map(({ id }) => id)).size} places in ${new Set(outside.map(({ hash }) => hash)).size} packages take whatever comes from outside.`,
    );
  out.push(
    `**4. How often it was wrong:** ${
      gained.length === 0
        ? "never, since it found nothing that the base did not."
        : `${wrong.size} of the ${gained.length} finds that no play of the base gave were judged wrong, ${right.size} right, ${open.length} not judged yet.`
    }`,
  );
  for (const [title, some] of [
    ["Only the head gave", gained],
    ["Both plays of the base gave, and the head did not", lost],
  ] as const)
    if (some.length > 0) out.push("", `${title}:`, "", ...some.flatMap((find) => tell(find, full)));
  const told = full ? rows : rows.toSorted((a, b) => (b.head ?? 0) - (a.head ?? 0)).slice(0, TOLD);
  out.push(
    "",
    ...(told.length < rows.length ? [`The ${TOLD} packages it slows most:`, ""] : []),
    ...tableOf(told),
  );
  return `${out.join("\n")}\n`;
}

/** The units with a play that failed, each with the sides on which one did. */
const failedOf = (units: ReadonlyMap<string, Unit>): string[] =>
  [...units].flatMap(([name, { plays }]) => {
    const sides = Object.entries(plays).flatMap(([side, play]) => (play === "failed" ? side : []));
    const when = Object.values(plays).includes("skipped") ? ", before the clock ran" : "";
    return sides.length === 0 ? [] : [`\`${name}\` (${sides.join(" and ")}${when})`];
  });

/** Tells and keeps the figures of what came; `size` says how much was asked for. */
export function tellWhatCame(run: Run | null, came: Came<Unit>, asked: Asked, size: string): void {
  const played = newest(came);
  const missing = [...came.keys()].filter((name) => !played.has(name));
  const { text, isWhole } = standOf(run, "timed units", came.size, failedOf(played), missing);
  const units = [...played.values()];
  const problem = misjudged(units, asked);
  // The figures stand without judgments that do not fit.
  const judged = problem === null ? asked : { ...asked, right: [], wrong: [] };
  const about = problem === null ? size : `**${problem}**\n${size}`;
  const [figures, finds] = [false, true].map(
    (full) => `${text}\n${about}\n${figuresOf(units, judged, full)}`,
  );
  const files = { "figures.md": figures!, "finds.md": finds! };
  tellRun(run, figures!, files, isWhole && problem === null);
}

/** The seeds as they were named, each another one to a play, which keeps 32 bits of it and takes 0 for 1 (`Search`). */
export function seedsOf(text: string): number[] {
  const seeds = [...new Set(listed(text).map(Number))].sort((a, b) => a - b);
  const isSeed = (seed: number): boolean => Number.isInteger(seed) && seed >= 1 && seed < 2 ** 32;
  if (seeds.length === 0 || !seeds.every(isSeed))
    throw new Error("--seeds takes whole numbers from 1 to 4294967295, as 3,4,5.");
  return seeds;
}

function command(): void {
  const { values, positionals } = parseArgs({
    options: {
      owner: { type: "string" },
      watch: { type: "string" },
      base: { type: "string" },
      head: { type: "string", default: "HEAD" },
      hard: { type: "boolean", default: false },
      only: { type: "string" },
      seeds: { type: "string", default: SEEDS.join() },
      seconds: { type: "string", default: "30" },
      rounds: { type: "string", default: "1" },
      size: { type: "boolean", default: false },
      read: { type: "boolean", default: false },
      passive: { type: "boolean", default: false },
      right: { type: "string", default: "" },
      wrong: { type: "string", default: "" },
    },
    allowPositionals: true,
  });
  const { owner, watch = null } = values;
  const [set] = positionals;
  if (
    set === undefined ||
    positionals.length > 1 ||
    owner === undefined ||
    (watch === null) === (values.base === undefined)
  )
    throw new Error(
      "Name one set, --owner, and either --watch or --base; the head of this file says how.",
    );
  const [seconds, rounds] = [Number(values.seconds), Number(values.rounds)];
  const perJob = Math.floor(JOB_SECONDS / (3 * seconds));
  if (!(seconds > 0) || perJob < 1 || !Number.isInteger(rounds) || rounds < 1)
    throw new Error(`--seconds is at most ${JOB_SECONDS / 3}, and --rounds a whole number from 1.`);
  const seeds = seedsOf(values.seeds);
  const head = commitOf(values.head);
  const base = values.base === undefined ? head : commitOf(values.base);
  const marks = ["grep", "-q", "const MARKS = ", head, "--", "autoplayer/search.ts"];
  for (const commit of [head, base])
    if (spawnSync("git", marks.with(3, commit)).status !== 0)
      throw new Error(`${commit} marks no steps to be timed by (#9158): merge main into it first.`);
  const { packages, hashes, folder } = chosenFrom(set, values);
  const units = unitsOf(hashes, seeds, rounds);
  const jobs = Math.ceil(units.length / perJob);
  const size = `${hashes.length} packages of ${set}: ${units.length * 3} plays, at most ${Math.ceil((units.length * 3 * seconds) / 60)} minutes of play in ${jobs} jobs.`;
  if (values.size) {
    console.log(size);
    return;
  }
  const commits = { base, head, tool: commitOf("HEAD") };
  const all = { set, base, head, hashes, watch, seeds, seconds, rounds };
  const question = questionOf(folder, owner, "compare-plays", all);
  const run = values.read ? lastRun(question, commits.tool) : newRun(question, commits.tool);
  if (run !== null && !values.read) {
    layOut(folder, hashes, { plays: packages });
    const play = `node "$SX_CHECKOUT_tool/dist/autoplayer/compare-plays-job.js" ${folder}/set/plays "$SX_OUT" "$SX_CHECKOUT_base" "$SX_CHECKOUT_head" ${watch ?? "-"} ${seeds.join()} ${seconds} ${rounds} ${perJob} {i}`;
    waitFor(submit(run, commits, join(folder, "set"), jobs, play), values.passive);
  }
  const asked: Asked = {
    packages: hashes.length,
    seeds,
    seconds,
    rounds,
    base: watch === null ? `${set} on ${base}` : `${set} on ${head} without the watch \`${watch}\``,
    head: watch === null ? `the same on ${head}` : "the same with it",
    watch,
    right: listed(values.right),
    wrong: listed(values.wrong),
  };
  tellWhatCame(run, collect<Unit>(run, "units", units.map(nameOf)), asked, size);
}

if (import.meta.main) command();
