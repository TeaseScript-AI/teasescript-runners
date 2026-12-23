// The area shards that only compare two finished stores (`run.mjs --computed`), several to a queue job. Each takes
// seconds, and as jobs of their own a landing's 148 took a third of the queue's starts for an hour (2026-12-23, #5829).
// `bundled` packs them, and `run-shards` runs them in the job, each script as its own job would run it, in an `$SX_OUT`
// of its own (`<the job's>/shards/<shard>`), its exit kept in `ended.json` there. The job's command holds every shard's
// name and script, by which `results.mjs` (`shardsIn`) reads the job as that many: `collect`, `landing-read` and
// `rerun-shard` see shards alone.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FACTS_MARGIN, Usage, quoted } from "./common.mjs";
import { ENDED, RUN_SHARDS, shardFolder } from "./results.mjs";

/** The most jobs the shards are packed into. */
const JOBS = 8;
/** The seconds of a job's limit no facts step gets: for the job's end, and for each shard still to come (13 s on a
 * crowded day), so that every shard is compared, however many sources differ in the ones before it. */
const CLOSING = 60;
const PER_SHARD = 15;

/**
 * The submissions `shards`, alike but in name and script, dealt out in turn over at most `JOBS`. A landing's, capped,
 * take four minutes and 1.1 GB: light jobs, which the queue places on a full worker up to 1.5 GB, so one shard at a
 * time. The daily run's, with a day's differences and their facts, keep the time a shard's own job has.
 */
export function bundled(shards) {
  const count = Math.min(JOBS, shards.length);
  return Array.from({ length: count }, (_, i) => {
    const own = shards.filter((_, k) => k % count === i);
    const options = own[0].slice(0, own[0].indexOf("--"));
    const light = options.includes("--capped");
    const given = { "--name": `areas-${i}of${count}`, ...(light ? { "--timeout": "10m" } : {}) };
    return [
      ...options.map((value, k) => given[options[k - 1]] ?? value),
      ...(light ? ["--class", "light"] : []),
      "--",
      "bash",
      "-c",
      RUN_SHARDS +
        own
          .flatMap((args) => [args[args.indexOf("--name") + 1], args.at(-1)])
          .map(quoted)
          .join(" "),
    ];
  });
}

/** `run-shards <shard> <script>…`, a bundle's command, one after another: 0 where every shard ended 0, else 1. */
export function runShards({ positional }) {
  const { SX_OUT: out, SX_TIMEOUT: limit } = process.env;
  if (out === undefined || limit === undefined || positional.length % 2 !== 0)
    throw new Usage("run-shards runs in the queue's jobs that submit makes");
  let status = 0;
  for (let k = 0; k < positional.length; k += 2) {
    const [name, script] = positional.slice(k, k + 2);
    const folder = shardFolder(out, name);
    mkdirSync(folder, { recursive: true });
    const began = performance.now() / 1000;
    // (the shard's facts step takes `FACTS_MARGIN` off its job's limit: here it gets what is left of this job's)
    const kept = CLOSING + PER_SHARD * (positional.length / 2 - k / 2 - 1);
    const within = Math.floor(Number(limit) - began) - kept + FACTS_MARGIN;
    const run = spawnSync("bash", ["-c", script], {
      env: { ...process.env, SX_OUT: folder, SX_TIMEOUT: String(within) },
      stdio: ["ignore", "inherit", "inherit"],
    });
    const exit = run.status ?? run.signal ?? run.error.code;
    writeFileSync(path.join(folder, ENDED), `${JSON.stringify({ exit })}\n`);
    const seconds = (performance.now() / 1000 - began).toFixed(1);
    process.stdout.write(`${name}: exit ${exit}, ${seconds} s\n`);
    if (exit !== 0) status = 1;
  }
  return status;
}
