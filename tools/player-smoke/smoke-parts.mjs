/**
 * The browser smoke in parts, one a queue job (#7840): the smoke splits its own list (`PLAYER_SMOKE_PART=i/n`), each
 * part records what it played (`PART_RECORD`), and `partsVerdict` judges the whole by those records and by what the
 * queue says of each job, so that a part that never ran, ran without a browser or was another run is no pass.
 */

/** The record a part leaves in its queue job's results: what it played, each scenario's seconds in `seconds`. */
export const PART_RECORD = "smoke-part.json";

/** Each scenario that needs what another left in the browser's profile, and that one, which plays before it. */
export const NEEDS = new Map([
  // It imports that one's file.
  ["savedDataImport", "savedDataExport"],
]);

/**
 * The scenarios far longer than the others, in times an average one's (#7840, the medians of 23 whole runs). A wrong
 * figure makes the parts uneven, nothing else.
 */
const LONG = new Map([
  ["releaseKeepsSession", 17],
  ["transcriptMoves", 17],
  ["debugRecordingStorage", 8],
  ["recordingSpace", 7],
]);

/** `PLAYER_SMOKE_PART`: `i/n`, part `i` of `n`, from 1; null where it is unset or empty. */
export function partOption(value = "") {
  if (value === "") return null;
  const [, part, parts] = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(value) ?? [];
  if (part === undefined || Number(part) > Number(parts))
    throw new Error(
      `PLAYER_SMOKE_PART takes i/n, part i of n from 1, not ${JSON.stringify(value)}`,
    );
  return { part: Number(part), parts: Number(parts) };
}

/**
 * `names` in `parts` parts, each name in one of them and in `names`' order there: the longest first, each to the
 * lightest part so far, a scenario and the one it `NEEDS` together. Throws where a part would be empty.
 */
export function splitNames(names, parts) {
  const groups = new Map();
  for (const name of names) {
    const need = NEEDS.get(name);
    const head = need !== undefined && names.includes(need) ? need : name;
    groups.set(head, [...(groups.get(head) ?? []), name]);
  }
  if (parts > groups.size)
    throw new Error(`${groups.size} scenarios cannot be split over ${parts} parts`);
  const weigh = (group) => group.reduce((sum, name) => sum + (LONG.get(name) ?? 1), 0);
  const split = Array.from({ length: parts }, () => ({ weight: 0, names: new Set() }));
  for (const group of [...groups.values()].sort((a, b) => weigh(b) - weigh(a))) {
    const lightest = split.reduce((least, each) => (each.weight < least.weight ? each : least));
    lightest.weight += weigh(group);
    for (const name of group) lightest.names.add(name);
  }
  return split.map((each) => names.filter((name) => each.names.has(name)));
}

/** The command of the queue job that plays part `part` of `parts` of the whole smoke, in its checkout. */
export const partCommand = (part, parts) => [
  "bash",
  "-c",
  `cd "$SX_CHECKOUT" && PLAYER_SMOKE_PART=${part}/${parts} node tools/player-browser-smoke.mjs`,
];

/**
 * The verdict on the whole smoke's `jobs` (`readJob`), in part order: `lines`, the reasons and then the summary, and
 * `faulty`, the indexes of the jobs with a reason of their own. It passes only where every job ran its own part's
 * command on one commit, played that part whole and ended without an error; a scenario of `core-refusals.mjs` is left
 * out. `again` (`lastRuns`) is named in the summary.
 */
export function partsVerdict(jobs, again = []) {
  const reasons = [];
  const faulty = new Set();
  const { commit } = jobs[0];
  const all = jobs.map(({ record }) => record?.all ?? []).find((names) => names.length > 0) ?? [];
  let split = null;
  try {
    split = splitNames(all, jobs.length);
  } catch (error) {
    reasons.push(error.message);
  }
  const leftOut = [];
  for (const [index, job] of jobs.entries()) {
    const [part, parts, before] = [index + 1, jobs.length, reasons.length];
    const say = (reason) => reasons.push(`part ${part}/${parts} ${reason}`);
    const { failed = [], ran = [] } = job.record ?? {};
    const missing = split?.[index].filter((name) => !ran.includes(name)) ?? [];
    if (job.command?.join("\n") !== partCommand(part, parts).join("\n"))
      say("is not the job of that part of the whole smoke");
    if (!job.commit) say("played no pushed commit as it stands");
    else if (job.commit !== commit) say(`played ${job.commit}, the first part ${commit}`);
    if (job.record === null) say("left no record of what it played");
    if (missing.length > 0) say(`did not play ${missing.join(", ")}`);
    if (failed.length > 0) say(`failed ${failed.join(", ")}`);
    if (job.exit !== 0 && reasons.length === before) say(`ended with exit status ${job.exit}`);
    if (reasons.length > before) faulty.add(index);
    leftOut.push(...(job.record?.leftOut ?? []));
  }
  const passed = reasons.length === 0;
  const summary = passed
    ? `PASS ${all.length - leftOut.length} of ${all.length} scenarios passed in ${jobs.length} parts at ${commit.slice(0, 10)}`
    : `FAIL the whole smoke did not pass: ${reasons.length} ${reasons.length === 1 ? "reason" : "reasons"} above`;
  const note =
    leftOut.length > 0
      ? `; left out, as listed in tools/player-smoke/core-refusals.mjs: ${leftOut.join(", ")}`
      : "";
  const rerun = again.map((run) => `; ${run}`).join("");
  return { passed, faulty, lines: [...reasons, summary + note + rerun] };
}

/**
 * `jobs` (`readJob`) with only the last given run of each part, in part order, and in `again` what each run before it
 * came to. Where a job is not of a part of one whole, the list stays as given, for `partsVerdict` to refuse.
 */
export function lastRuns(jobs) {
  const places = jobs.map(({ command }) =>
    /PLAYER_SMOKE_PART=([1-9]\d*)\/([1-9]\d*) /u
      .exec(command?.[2] ?? "")
      ?.slice(1)
      .map(Number),
  );
  const parts = places[0]?.[1];
  const last = Array.from({ length: Math.min(parts ?? 0, jobs.length) });
  if (parts === undefined || places.some((place) => place?.[1] !== parts || place[0] > last.length))
    return { last: jobs, again: [] };
  const again = [];
  for (const [index, [part]] of places.entries()) {
    const before = last[part - 1];
    if (before !== undefined) {
      const failed = before.record?.failed ?? [];
      again.push(
        `part ${part}/${parts} ran again after a run that ${failed.length > 0 ? `failed ${failed.join(", ")}` : `ended with exit status ${before.exit}`}`,
      );
    }
    last[part - 1] = jobs[index];
  }
  return last.includes(undefined) ? { last: jobs, again: [] } : { last, again };
}
