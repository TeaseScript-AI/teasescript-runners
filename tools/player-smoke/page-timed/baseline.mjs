// The fixed Pixel 4a baseline against creeping slowdown (owner, 15 December: 111514 on #5473; #6757): the page-timed
// pass (`pass.mjs`: no debugger, real touches) of a built tree against `baseline.json`. The runner's interface is
// 111722 on #6757.
//
//   flock -n -o ~/opt/phone-bench/phone.lock node tools/player-smoke/page-timed/baseline.mjs compare TREE BASELINE OUT
//     measures TREE and prints one JSON object, its verdict's exit status: 0 within, 3 above, 4 browser-changed, 5 failed.
//   flock -o ~/opt/phone-bench/phone.lock node tools/player-smoke/page-timed/baseline.mjs measure TREE OUT
//     one measurement, a sitting of a new baseline: prints it as JSON; 0 when it played, 5 when it failed.
//   node tools/player-smoke/page-timed/baseline.mjs baseline TREE SITTING...
//     prints a baseline file of TREE from its sittings (each a `measure` OUT/1 or `side-by-side.mjs` OUT/page folder);
//     at least three. The baseline changes only by a pull request with its numbers, and only downward (111514).
//   node tools/player-smoke/page-timed/baseline.mjs hash TREE
//     prints `loaded`, what a player's browser loads, hashed; no phone.
//
// Run from any checkout holding this tool; it serves TREE's build, never its own. TREE is a built Git checkout: `pnpm
// install --frozen-lockfile` and `pnpm run build:tree` ran in it (it has `dist/playground/server.js`, and
// `stalePlayroomBuild` finds its Playroom build current). The lock
// is the caller's. A measurement is one `phone-run.mjs` run of `pass.mjs` into OUT/<n> (at most 10 minutes), so the bench's
// rules hold as in every phone run; OUT must not exist yet. `compare` measures once, and once more where a figure is
// above its limit (`compare.mjs`), and writes its JSON to OUT/result.json as well. Exit status 2 for a usage error (the
// arguments, TREE, BASELINE, OUT), 1 for the tool's own fault, with nothing on standard output.
// `loaded` and a measurement are `measurement.mjs`'s.
//
// A figure's margin in the baseline file is its spread between the sittings' medians, and at least half a 60 Hz frame
// (8.3 ms; 111977 on #6757): a slowdown of one frame, the step this baseline is for, then lies above the limit with
// room, while a figure whose sittings differ by a frame carries that spread as its margin. The first baseline's spreads
// were 1.9 to 7.5 ms, so each of its margins is the half frame.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { stalePlayroomBuild } from "../playroom-build.mjs";
import { STATUS, compare, malformedBaseline } from "./compare.mjs";
import { spread } from "./figures.mjs";
import { loadedHash, measure, readMeasurement } from "./measurement.mjs";

const USAGE =
  "usage: node tools/player-smoke/page-timed/baseline.mjs compare TREE BASELINE OUT\n" +
  "       node tools/player-smoke/page-timed/baseline.mjs measure TREE OUT\n" +
  "       node tools/player-smoke/page-timed/baseline.mjs baseline TREE SITTING...\n" +
  "       node tools/player-smoke/page-timed/baseline.mjs hash TREE\n";
const HALF_FRAME = Math.round((1000 / 120) * 10) / 10;

/** A usage error: its message, exit 2. */
class Usage extends Error {}

/** TREE's HEAD, after checking that TREE is a built Git checkout: its playground server and a current Playroom build. */
function treeCommit(tree) {
  const head = spawnSync("git", ["-C", tree, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (head.status !== 0) throw new Usage(`${tree} is not a Git checkout`);
  if (!existsSync(join(tree, "dist/playground/server.js")))
    throw new Usage(`${tree} has no dist/playground/server.js: run \`pnpm run build:tree\``);
  const stale = stalePlayroomBuild(tree);
  if (stale !== null) throw new Usage(`${tree}: ${stale}`);
  return head.stdout.trim();
}

/** A baseline file's content from the sittings of TREE at `commit`, the `measure` folders `dirs`, named as given. */
async function baselineOf(tree, commit, dirs) {
  const sittings = dirs.map((dir) => ({ dir, ...readMeasurement(resolve(dir), 0) }));
  const failed = sittings.find((sitting) => sitting.failure !== null);
  if (failed !== undefined)
    throw new Usage(`the sitting ${failed.dir} failed: ${failed.failure.reason}`);
  const browsers = new Set(sittings.map((sitting) => sitting.browser));
  if (browsers.size !== 1)
    throw new Usage(`the sittings ran on different browsers: ${[...browsers].join(", ")}`);
  const figures = {};
  for (const kind of Object.keys(sittings[0].kinds)) {
    figures[kind] = {};
    for (const figure of ["reaction", "effect"]) {
      const medians = sittings.map((sitting) => sitting.kinds[kind][figure].median);
      const { median, min, max } = spread(medians);
      const between = Math.round((max - min) * 10) / 10;
      figures[kind][figure] = { median, spread: between, margin: Math.max(between, HALF_FRAME) };
    }
  }
  return {
    commit,
    loaded: await loadedHash(tree, commit),
    browser: [...browsers][0],
    margin: `each figure's spread between the sittings' medians, at least half a 60 Hz frame (${HALF_FRAME} ms), so that a one-frame slowdown lies above the limit`,
    figures,
    sittings: sittings.map(({ dir, browser, battery, kinds }) => ({
      dir,
      browser,
      battery,
      kinds,
    })),
  };
}

function freshOut(out) {
  if (existsSync(out)) throw new Usage(`${out} exists already`);
  return out;
}

async function main(args) {
  const [mode, ...rest] = args;
  const arity = { compare: 3, measure: 2, hash: 1 }[mode];
  if (!(rest.length === arity || (mode === "baseline" && rest.length >= 4))) throw new Usage("");
  const tree = resolve(rest[0]);
  const commit = treeCommit(tree);
  if (mode === "baseline") {
    const baseline = await baselineOf(tree, commit, rest.slice(1));
    const malformed = malformedBaseline(baseline);
    if (malformed !== null) throw new Usage(`the sittings give no baseline: ${malformed}`);
    process.stdout.write(`${JSON.stringify(baseline, null, 2)}\n`);
    return 0;
  }
  if (mode === "hash") {
    process.stdout.write(`${await loadedHash(tree, commit)}\n`);
    return 0;
  }
  if (mode === "measure") {
    const measurement = measure(tree, join(freshOut(resolve(rest[1])), "1"));
    process.stdout.write(`${JSON.stringify(measurement)}\n`);
    return measurement.failure === null ? 0 : STATUS.failed;
  }
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(rest[1], "utf8"));
  } catch (error) {
    throw new Usage(`BASELINE ${rest[1]}: ${error.message}`);
  }
  const malformed = malformedBaseline(baseline);
  if (malformed !== null) throw new Usage(`BASELINE ${rest[1]}: ${malformed}`);
  const out = freshOut(resolve(rest[2]));
  const loaded = await loadedHash(tree, commit);
  const result = await compare(baseline, (n) => measure(tree, join(out, String(n))));
  const { verdict, failure, browser, measurements } = result;
  const text = JSON.stringify({
    verdict,
    failure,
    commit,
    loaded,
    browser,
    baseline: { commit: baseline.commit, loaded: baseline.loaded, browser: baseline.browser },
    measurements,
  });
  writeFileSync(join(out, "result.json"), `${text}\n`);
  process.stdout.write(`${text}\n`);
  return STATUS[verdict];
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof Usage)) throw error;
  process.stderr.write(error.message ? `${error.message}\n` : USAGE);
  process.exitCode = 2;
}
