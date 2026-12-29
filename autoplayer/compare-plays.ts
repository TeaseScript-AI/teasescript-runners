// long-comment -- an invariant: what each figure counts, and when two may be compared
// The owner's four figures of a watch, or of a change that should make the autoplayer faster, through the job queue:
//   node autoplayer/compare-plays.ts SET --owner NAME (--watch NAME | --base COMMIT) [--head COMMIT]
//     [--hard | --only HASH,...] [--seconds 30] [--rounds 1] [--size | --read] [--passive] [--right ID,...]
//     [--wrong ID,...]
// The head is a pushed commit, this checkout's if none is named. With --watch, the base is the head without that watch.
// --passive: the jobs wait their turn in the queue, for a run over a whole set that others should not wait for.
// A unit is one package with one seed: the base, the head and the base again, side by side on one worker, each for a
// tenth of a second in turn. One after another, the worker's load made a play differ by 9 % from itself, so by 3 %.
//
// 1. Slower: the processor time of the head over the mean of the base's two plays, up to the last step that all three
//    came to. Each package counts once, however long it plays; one that plays under MIN_SECONDS is not timed. Where the
//    two sides play differently, it compares different work.
// 2. Reach: the share of the reachable code that ran within the asked seconds of processor time, as each side played.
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
// Beside figures 1 to 3 stands their noise: the same figure for the base again against the base. That is one sample
// and no bound: where a difference is not well above it, add rounds or say that none was seen.
// Two runs may be compared where set, packages, seeds, seconds and measured units are the same, and then only by the
// differences: the seconds and the reach of a play hang on the worker. Seconds matter to a watch too, since one that
// looks ever less often costs a short play more. `finds.md` names the measured units of each package.
// Both commits must mark their steps (#9158), or a play cannot be timed. This checkout's head, a pushed commit too,
// plays them, so that both sides and every commit get the same turns and clocks.
//
// It runs without a build. What it prints holds no text of a Tease; `finds.md` does.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parseArgs } from "node:util";
import type { Play, Side, Unit } from "./compare-plays-job.js";

// Node runs this file as it stands, and then the module beside it is a `.ts` too.
const beside = `./new-teases${extname(import.meta.url)}`;
// EVIDENCE: `beside` is that module, by the ending it has here.
const {
  commitOf,
  filesFrom,
  hashOf,
  layOut,
  onQueue,
  packagesOf,
  RUNS,
  SEEDS,
  SET_ASIDE,
  SETS,
  watchesOf,
} = (await import(beside)) as typeof import("./new-teases.js");

/** The yardstick of #9137: the six Teases that the autoplayer reaches least of. */
const HARD = [
  "827e33568641",
  "ac128be9a2ba",
  "b5e2319c0367",
  "7c6c0234c61e",
  "388113510975",
  "4a6df5f8edf2",
];
/** So much play in a job that it stays under the ten minutes of a light one, also where plays overrun. */
const JOB_SECONDS = 180;
/** For the base's two plays together, over all units of a package. */
const MIN_SECONDS = 2;
/** How many packages the list tells one by one. */
const TOLD = 12;

export interface Asked {
  readonly packages: number;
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

/** Between two marks a play is taken as even. */
function secondsAt({ curve }: Play, step: number): number {
  const next = curve.findIndex((mark) => mark.step >= step);
  const to = curve.at(next)!;
  const from = curve[next - 1] ?? to;
  const part = to.step === from.step ? 1 : (step - from.step) / (to.step - from.step);
  return from.seconds + part * (to.seconds - from.seconds);
}

const coveredAt = ({ curve }: Play, seconds: number): number =>
  curve.findLast((mark) => mark.seconds <= seconds)?.covered ?? 0;

const lastStep = (plays: Complete["plays"]): number =>
  Math.min(...Object.values(plays).map(({ curve }) => curve.at(-1)!.step));

interface Row {
  readonly hash: string;
  /** The time over the base's, or `null` for a play too short to time. */
  readonly head: number | null;
  readonly again: number | null;
  readonly percent: Readonly<Record<Side, number>>;
  /** The seed and the round of each unit. */
  readonly units: readonly string[];
}

/** The time of the head over the base's, and of the base again; `null` where the plays are too short. */
function ratiosOf(units: readonly Complete[]): Record<"head" | "again", number> | null {
  const seconds = (side: Side): number =>
    sum(units.map(({ plays }) => secondsAt(plays[side], lastStep(plays))));
  const [base, again] = [seconds("base"), seconds("again")];
  if (base + again < MIN_SECONDS) return null;
  return { head: (2 * seconds("head")) / (base + again), again: again / base };
}

function rowOf(hash: string, units: readonly Complete[], limit: number): Row {
  const percent = (side: Side): number =>
    mean(
      units.map(({ plays: { [side]: play } }) => (100 * coveredAt(play, limit)) / play.reachable),
    );
  return {
    hash,
    ...(ratiosOf(units) ?? { head: null, again: null }),
    percent: { base: percent("base"), head: percent("head"), again: percent("again") },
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

function tableOf(rows: readonly Row[]): string[] {
  const line = ({ hash, head, again, percent, units }: Row): string => {
    return `| \`${hash}\` | ${slower(head)} (${slower(again)}) | ${percent.base.toFixed(1)}, ${percent.head.toFixed(1)}, ${percent.again.toFixed(1)} | ${units.join(", ")} |`;
  };
  return [
    "| Package | Time (noise) | Percent reached: base, head, base again | Units: seed.round |",
    "| --- | --- | --- | --- |",
    ...rows.toSorted((a, b) => (b.head ?? 0) - (a.head ?? 0)).map(line),
  ];
}

/** `full` adds what holds names and text of the Teases. */
function tell(
  { id, hash, kind, code, at: place, replayed, message, way }: Find,
  full: boolean,
): string[] {
  const where = place === null ? "" : ` at ${full ? place : `line ${place.split(":").at(-1)}`}`;
  return [
    `- ${id}: \`${hash}\` ${kind} ${code}${where}, ${way.length} inputs${replayed ? "" : ", NOT REPLAYED"}`,
    ...(full ? [`  - ${message}`, `  - way: ${way.join(" > ") || "start"}`] : []),
  ];
}

/** The four figures over `units`, by hash; `full` gives every package and the finds with their text. */
export function figuresOf(units: readonly Unit[], asked: Asked, full = false): string {
  const { seconds, rounds, watch } = asked;
  const [right, wrong] = [new Set(asked.right), new Set(asked.wrong)];
  const twice = [...right].filter((id) => wrong.has(id));
  if (twice.length > 0) throw new Error(`Judged both right and wrong: ${twice.join(", ")}.`);
  const complete = units.filter(isComplete);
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
  const expected = asked.packages * SEEDS.length * rounds * 3;
  const count = (wanted: string): number => outcomes.filter(({ play }) => play === wanted).length;
  const [refused, failed] = [count("refused") + count("unplayed"), count("failed")];
  const names = (some: readonly string[]): string =>
    some.map((hash) => `\`${hash}\``).join(", ") || "none";
  const out = [
    `Base: ${asked.base}. Head: ${asked.head}.`,
    `${asked.packages} packages, seeds ${SEEDS.join(" and ")}, at most ${seconds} seconds of processor time a play, ${rounds} rounds of base, head and base again. Compare with a run of the same set, packages, seeds, seconds and measured units only, and then the differences and not the seconds or the percent of a play.`,
    `**${outcomes.length - refused - failed} of ${expected} plays completed;** ${refused} not played, since the package does not compile on one side or both, ${failed} failed, ${expected - outcomes.length} still to come. The figures are from the ${complete.length} units, of ${expected / 3}, whose three plays all completed; the table names them.`,
    ...(failed > 0 ? [`- Failed: ${names(hashes("failed"))}`] : []),
    ...(["base", "head"] as const).flatMap((side) => {
      const some = hashes("unplayed", side);
      return some.length > 0 ? [`- Compile on the ${side} only: ${names(some)}`] : [];
    }),
  ];
  if (complete.length === 0) return `${out.join("\n")}\n`;
  const rows = [...Map.groupBy(complete, ({ hash }) => hash)].map(([hash, some]) =>
    rowOf(hash, some, seconds),
  );
  const [head, noise] = [costOf(rows, "head"), costOf(rows, "again")];
  const percent = (side: Side): string => mean(rows.map((row) => row.percent[side])).toFixed(2);
  const [base, found, again] = (["base", "head", "again"] as const).map((side) =>
    findsOf(complete, side),
  );
  const without = (some: Map<string, Find>, ...others: Map<string, Find>[]): Find[] =>
    [...some.values()].filter(({ id }) => others.every((other) => !other.has(id)));
  const gained = without(found!, base!, again!);
  const lost = without(base!, found!).filter(({ id }) => again!.has(id));
  const unknown = [...right, ...wrong].filter((id) => !gained.some((find) => find.id === id));
  if (unknown.length > 0)
    throw new Error(`Judged, but no find that only the head gave: ${unknown.join(", ")}.`);
  const open = gained.filter(({ id }) => !right.has(id) && !wrong.has(id));
  out.push(
    "",
    `**1. How much slower,** in processor time for the same steps: ${head.time}.`,
    `- Noise, the base against itself: ${noise.time}.`,
    `**2. How much it reaches in the same time:** ${percent("head")} % of the reachable code, the base ${percent("base")} %: ${head.reach}.`,
    `- Noise, the base against itself: ${noise.reach}.`,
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

/** What the jobs brought; of a unit that was played twice, the later one, unless only the earlier one completed. */
function unitsFrom(owner: string, campaign: string): Unit[] {
  const units = new Map<string, Unit>();
  for (const file of filesFrom(owner, campaign, "units")) {
    // EVIDENCE: `compare-plays-job.ts` alone writes these files, each from a `Unit`.
    const unit = JSON.parse(readFileSync(file, "utf8")) as Unit;
    const key = `${unit.hash} ${unit.seed} ${unit.round}`;
    const known = units.get(key);
    if (known === undefined || !isComplete(known) || isComplete(unit)) units.set(key, unit);
  }
  return [...units.values()];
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
  const head = commitOf(values.head);
  const base = values.base === undefined ? head : commitOf(values.base);
  const marks = ["grep", "-q", "const MARKS = ", head, "--", "autoplayer/search.ts"];
  for (const commit of [head, base])
    if (spawnSync("git", marks.with(3, commit)).status !== 0)
      throw new Error(`${commit} marks no steps to be timed by (#9158): merge main into it first.`);
  const tool = commitOf("HEAD");
  const all = packagesOf(join(SETS, set), readFileSync(SET_ASIDE, "utf8"));
  const list = (text: string): string[] => text.split(",").filter((each) => each !== "");
  const only = values.hard ? HARD : values.only === undefined ? [...all.keys()] : list(values.only);
  const lacking = only.filter((hash) => !all.has(hash));
  if (lacking.length > 0) throw new Error(`Not in ${set}, or set aside: ${lacking.join(", ")}.`);
  const hashes = [...new Set(only)].sort();
  const units = hashes.length * SEEDS.length * rounds;
  const jobs = Math.ceil(units / perJob);
  console.log(
    `${hashes.length} packages of ${set}: ${units * 3} plays, at most ${Math.ceil((units * 3 * seconds) / 60)} minutes of play in ${jobs} jobs.`,
  );
  if (values.size) return;
  const short = `plays-${set.replace(/^converted-/u, "")}-${hashOf(JSON.stringify([set, hashes]))}`;
  const run = join(RUNS, short);
  const campaign = `${short}-${head.slice(0, 8)}-${watch ?? base.slice(0, 8)}-${seconds}s-${rounds}r-by-${tool.slice(0, 8)}`;
  if (!values.read) {
    layOut(run, hashes, { plays: all });
    const play = `node "$SX_CHECKOUT_tool/dist/autoplayer/compare-plays-job.js" ${run}/set/plays "$SX_OUT" "$SX_CHECKOUT_base" "$SX_CHECKOUT_head" ${watch ?? "-"} ${seconds} ${rounds} ${perJob} {i}`;
    onQueue(
      { owner, campaign },
      { base, head, tool },
      join(run, "set"),
      jobs,
      play,
      values.passive,
    );
  }
  const played = unitsFrom(owner, campaign);
  if (played.length === 0) throw new Error(`There are no results of ${campaign}.`);
  const asked: Asked = {
    packages: hashes.length,
    seconds,
    rounds,
    base: watch === null ? `${set} on ${base}` : `${set} on ${head} without the watch \`${watch}\``,
    head: watch === null ? `the same on ${head}` : "the same with it",
    watch,
    right: list(values.right),
    wrong: list(values.wrong),
  };
  const lists = join(run, campaign);
  const figures = figuresOf(played, asked);
  mkdirSync(lists, { recursive: true });
  writeFileSync(join(lists, "figures.md"), figures);
  writeFileSync(join(lists, "finds.md"), figuresOf(played, asked, true));
  console.log(
    `${figures}\nIn ${lists}: figures.md, and finds.md with every package and the finds' text and ways. While jobs still run, the same command with --read tells what has come; with --right and --wrong it counts what you judged.`,
  );
}

if (import.meta.main) command();
