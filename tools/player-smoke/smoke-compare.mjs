/**
 * Named scenarios of the browser smoke, or one whole part of it, played many times on two commits, and the table of
 * both sides (#9416): the jobs' commands, what each job left, and the comparison. `queue-smoke.mjs --compare` queues
 * them and holds the contract.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { partOption, splitNames } from "./smoke-parts.mjs";

/** The most plays of one scenario in a job: each is a fresh browser and server, one after another. */
const PLAYS_A_JOB = 8;

const inCheckout = (play) => [
  "bash",
  "-c",
  `cd "$SX_CHECKOUT" && ${play} node tools/player-browser-smoke.mjs`,
];

/**
 * The queue jobs of one side, `sx-job submit`'s `{ name, shards, command }` for each: per scenario of `only` its
 * `times` plays, divided over jobs, or of `part` (`i/n`) a job for each play.
 */
export function playJobs({ only, part, times }) {
  if (part !== undefined)
    return [
      {
        name: `part-${part.replace("/", "-of-")}-{i1}`,
        shards: times,
        command: inCheckout(`echo play {i1}/{n} && PLAYER_SMOKE_PART=${part}`),
      },
    ];
  const shards = Math.ceil(times / PLAYS_A_JOB);
  return only.map((scenario) => ({
    name: `${scenario}-{i1}`,
    shards,
    // (whole numbers, which add up to `times` over the jobs)
    command: inCheckout(
      `PLAYER_SMOKE_ONLY=${scenario} PLAYER_SMOKE_TIMES=$(( (${times} + {n} - {i1}) / {n} ))`,
    ),
  }));
}

/**
 * What the job in `folder` played: `job`'s commit (`readJob`), the `scenario` it was asked for unless a part, per
 * scenario its plays and how many passed, what threw in each failed one, and in `lacks` why its plays are not all
 * there, or null.
 */
export function readPlays(folder, job) {
  const command = job.command?.[2] ?? "";
  const [, scenario] = /PLAYER_SMOKE_ONLY=(\w+) PLAYER_SMOKE_TIMES=/u.exec(command) ?? [];
  const threw = stops(join(folder, "out"));
  const plays = scenario === undefined ? partPlays(job) : timedPlays(folder, scenario);
  const lacks =
    job.command === null
      ? "left no results"
      : job.commit === null
        ? "played no pushed commit as it stands"
        : (plays.lacks ?? (plays.counts.size === 0 ? "played nothing" : null));
  return { commit: job.commit, scenario, counts: plays.counts, threw, lacks };
}

/**
 * The one play of a part, by its record, which a part that broke off leaves too (`lacks`); a scenario it left out was
 * not played.
 */
function partPlays({ command, record }) {
  if (record === null) return { counts: new Map(), lacks: "left no record of what it played" };
  const asked = partOption(/PLAYER_SMOKE_PART=(\S+) /u.exec(command?.[2] ?? "")?.[1]);
  if (asked === null) return { counts: new Map(), lacks: "is no job of a comparison" };
  const missing = splitNames(record.all, asked.parts)[asked.part - 1].filter(
    (name) => !record.ran.includes(name),
  );
  const played = record.ran.filter((name) => !record.leftOut.includes(name));
  const counts = played.map((name) => [
    name,
    { plays: 1, passed: record.failed.includes(name) ? 0 : 1 },
  ]);
  return {
    counts: new Map(counts),
    lacks: missing.length > 0 ? `did not play ${missing.join(", ")}` : null,
  };
}

/** The plays of `PLAYER_SMOKE_TIMES`, by the counts it prints: after each play, and at the end. */
function timedPlays(folder, scenario) {
  const path = join(folder, "stdout");
  const said = existsSync(path) ? readFileSync(path, "utf8") : "";
  const [, failed, all] =
    / failed (\d+) of (\d+) plays, each in a fresh browser$/mu.exec(said) ?? [];
  if (all !== undefined)
    return {
      counts: new Map([[scenario, { plays: Number(all), passed: Number(all) - Number(failed) }]]),
      lacks: null,
    };
  const [, passed, plays, of] =
    [...said.matchAll(/: (\d+) of (\d+) plays passed so far, of (\d+)$/gmu)].at(-1) ?? [];
  return {
    counts: new Map(
      plays === undefined ? [] : [[scenario, { plays: Number(plays), passed: Number(passed) }]],
    ),
    lacks: `ended after ${plays === undefined ? "no play" : `${plays} of its ${of} plays`}`,
  };
}

/** Each failed scenario's error in the records a job kept (`stop-record.mjs`): its first line, and where it threw. */
function stops(out) {
  if (!existsSync(out)) return [];
  return readdirSync(out, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(out, entry.name, "stop.json")))
    .flatMap(
      ({ name }) => JSON.parse(readFileSync(join(out, name, "stop.json"), "utf8")).failed ?? [],
    )
    .map(({ scenario, error }) => ({ scenario, line: `${error.split("\n")[0]}${threwAt(error)}` }));
}

/** The scenario's own line in a stack, below the driver's; the first of the smoke's where it has none. */
function threwAt(stack) {
  const [, line] =
    /\/tools\/player-smoke\/(scenarios\/[\w-]+\.mjs:\d+)/u.exec(stack) ??
    /\/tools\/player-smoke\/([\w/-]+\.mjs:\d+)/u.exec(stack) ??
    [];
  return line === undefined ? "" : ` (${line})`;
}

/**
 * The two sides of `played` (`readPlays`, a job each, its results in `folders`) beside each other, the first job's
 * commit first, as `lines`: the table, a row for each scenario asked for, or of a part for each that failed, if any,
 * and then the summary. `whole` is false where a job's plays are not all there, the reasons first, or the jobs are not
 * of two commits, which gives no table.
 */
export function compared(played, folders) {
  const reasons = played.flatMap(({ lacks }, index) =>
    lacks === null ? [] : [`a job ${lacks}: ${folders[index]}`],
  );
  const commits = [
    ...new Set(played.map(({ commit }) => commit).filter((commit) => commit !== null)),
  ];
  if (commits.length !== 2)
    return {
      whole: false,
      lines: [
        ...reasons,
        `INCOMPLETE: the jobs played ${commits.length} commits, not two: ${commits.join(", ")}`,
      ],
    };
  const sides = commits.map((commit) => played.filter((each) => each.commit === commit));
  const count = (side, scenario) => {
    const counts = side.flatMap((job) => job.counts.get(scenario) ?? []);
    const sum = (key) => counts.reduce((total, each) => total + each[key], 0);
    return { plays: sum("plays"), passed: sum("passed") };
  };
  const named = [...new Set(played.flatMap(({ scenario }) => scenario ?? []))];
  const all = [...new Set([...named, ...played.flatMap(({ counts }) => [...counts.keys()])])];
  const failed = all.filter((name) =>
    sides.some((side) => count(side, name).passed < count(side, name).plays),
  );
  const rows = [...new Set([...named, ...failed])];
  const cell = ({ plays, passed }) => `${passed} of ${plays}`;
  const table = [
    ["scenario", ...commits.map((commit) => `passed at ${commit.slice(0, 10)}`), "what threw"],
    ["---", ...commits.map(() => "---"), "---"],
    ...rows.map((name) => [
      name,
      ...sides.map((side) => cell(count(side, name))),
      sides.flatMap((side, index) => threwIn(side, name, commits[index])).join("<br>"),
    ]),
  ].map((cells) => `| ${cells.join(" | ")} |`);
  const whole = reasons.length === 0;
  const plays = sides.map((side) => side.reduce((sum, { counts }) => sum + most(counts), 0));
  return {
    whole,
    lines: [
      ...reasons,
      ...(rows.length > 0 ? table : []),
      `${whole ? "COMPARED" : "INCOMPLETE, as said above:"} ${plays.join(" and ")} plays of ${all.length} scenarios, ${failed.length} of which failed in a play`,
    ],
  };
}

const most = (counts) => Math.max(0, ...[...counts.values()].map(({ plays }) => plays));

/** What threw in `scenario`'s failed plays on `side`, each once with how often. */
function threwIn(side, scenario, commit) {
  const often = new Map();
  for (const { counts, threw } of side)
    if (counts.has(scenario))
      for (const { scenario: failed, line } of threw)
        // (a play of a scenario that needs another can fail in that one)
        if (failed === scenario || counts.size === 1) often.set(line, (often.get(line) ?? 0) + 1);
  return [...often].map(
    ([line, times]) => `${commit.slice(0, 10)}, ${times}×: ${line.replaceAll("|", "\\|")}`,
  );
}
