// The queue worker around a dry play (`pass.mjs --dry`, #6879), so that a play a busy worker spoiled is not read as a
// result: the worker's CPUs and load averages before and after the play, the share of all its CPUs' time that was busy
// over the play (`/proc/stat`, this play's own browser included), the verdict on the play's photo effect, and the
// queue job that asks for a worker held alone for a traced play.
//
// The verdict: a dry play whose photo turns' median effect (`figures.mjs`) lies above `SPOILED_EFFECT` is spoiled. Four
// traced dry plays on a worker held alone (`main`, the build without the photo fade and the fade's prototype twice,
// 115623 on #6860) gave medians of 88 to 96 ms and no turn above 117 ms; the same builds on a worker busy with other
// jobs gave 168, 201 and 537 ms. A build truly that much slower stays above it when played again alone.
import { existsSync, readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";

/** The photo effect, in ms, above which a dry play's median makes it spoiled. */
export const SPOILED_EFFECT = 150;

/** `/proc/stat`'s first line's busy and total time of all CPUs, in its ticks (idle and I/O wait are not busy). */
export function cpuTimes(stat) {
  const fields = stat.split("\n")[0].trim().split(/\s+/u).slice(1, 9).map(Number);
  const total = fields.reduce((sum, ticks) => sum + ticks, 0);
  return { busy: total - fields[3] - fields[4], total };
}

/** The worker now: the time, its load averages over 1, 5 and 15 minutes, and its CPU times where `/proc` has them. */
export function workerReading() {
  return {
    at: Date.now(),
    load: loadavg().map((value) => Math.round(value * 100) / 100),
    cpu: existsSync("/proc/stat") ? cpuTimes(readFileSync("/proc/stat", "utf8")) : null,
  };
}

/** The record of a play between two readings: `busy`, the share of all CPUs' time that was busy, null without `/proc`. */
export function workerRecord(before, after, cpuCount = cpus().length) {
  const total = before.cpu && after.cpu ? after.cpu.total - before.cpu.total : 0;
  return {
    cpus: cpuCount,
    seconds: Math.round((after.at - before.at) / 1000),
    loadBefore: before.load,
    loadAfter: after.load,
    busy: total > 0 ? Math.round(((after.cpu.busy - before.cpu.busy) / total) * 1000) / 1000 : null,
  };
}

/** The failure a dry play spoiled by its worker gets in `pass.json`, from its `kinds` (`figures.mjs`' `byKind`), or null. */
export function spoiled(kinds) {
  const median = kinds?.photo?.effect?.median ?? null;
  return median !== null && median > SPOILED_EFFECT
    ? {
        reason: "spoiled",
        detail: `the photo turns' median effect is ${median} ms, above ${SPOILED_EFFECT} ms: play again on a worker held alone (sx-job --alone)`,
      }
    : null;
}

const DIR = "tools/player-smoke/page-timed";

/** `sx-job submit`'s arguments for one dry play (`queue-play.mjs`): a traced one on a worker held alone. */
export function submitArgs({
  owner,
  campaign,
  tree,
  tools = "main",
  trace = false,
  check = false,
}) {
  const play = `node "$SX_TREE_tools/${DIR}/pass.mjs" "$SX_TREE_tree" --dry ${trace ? "--browser-trace" : "--frames"}`;
  // The figures are read only from a pass that played; a reader's or the compression's failure fails the job then too.
  const read = [
    `status=$?`,
    `if [ "$status" = 0 ]; then node "$SX_TREE_tools/${DIR}/trace-figures.mjs" window "$SX_OUT" --frames "$SX_OUT/frames.txt" --json "$SX_OUT/turns.json" > "$SX_OUT/frames-summary.txt" || status=$?; fi`,
    `if [ -f "$SX_OUT/browser-trace.json" ]; then gzip -2 "$SX_OUT/browser-trace.json" || { [ "$status" = 0 ] && status=1; }; fi`,
    `exit $status`,
  ].join("; ");
  return [
    "submit",
    ...(check ? ["--check"] : []),
    "--owner",
    owner,
    "--campaign",
    campaign,
    "--name",
    trace ? "page-timed-traced" : "page-timed-plain",
    "--timeout",
    "30m",
    "--host",
    "laptop",
    ...(trace
      ? [
          "--alone",
          "a traced page-timed play: a busy worker spoils its timings",
          "--start-limit",
          "60m",
        ]
      : []),
    "--commit",
    `tools=${tools}`,
    "--commit",
    `tree=${tree}`,
    "--",
    "bash",
    "-c",
    trace ? `${play}; ${read}` : play,
  ];
}
