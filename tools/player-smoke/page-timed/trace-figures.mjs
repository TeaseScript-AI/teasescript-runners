// A traced play's figures (`pass.mjs --browser-trace`, #5473): every figure is "tracing attached", a debugger having
// recorded the play. Per photo turn (`Near`, `Far`), over the 500 ms after its release; the page's clock is set against
// the trace's by each turn's release mark (`turn-release-N`: the mark's trace `ts` against its `startTime`); the page's
// renderer is the process of those marks, its main thread the marks' thread. An event counts where it begins.
//
//   node tools/player-smoke/page-timed/trace-figures.mjs window PLAYDIR [--frames FILE] [--json FILE]
//     one line of medians (least–greatest) over the turns: on the main thread, style recalculation (`UpdateLayoutTree`:
//     ms, recalculations, the elements recalculated by `elementCount` summed and the largest one), layout (`Layout`),
//     paint (`PrePaint`, `Paint`, `Layerize`) and commit (`Commit`); in the renderer's process, raster (`RasterTask`)
//     and image decode (`Decode Image`, `ImageDecodeTask`); the frames its compositor reports (`PipelineReporter`, by
//     its begin), one per frame sequence (vsync), in the first of these states its reporters give: dropped; presented
//     partially (without the main thread's update, which a later frame carries); presented in full; no update wanted;
//     the page's missed callback slots (`slots.mjs`) and the photo's effect (release to the frame callback after the
//     new photo). --frames: per commit, the main thread's work since the last; --json: the figures per turn.
//   node tools/player-smoke/page-timed/trace-figures.mjs split PLAYDIR [--medians]
//     per turn, the same window split at the photo's frame (the callback that first saw the new photo, held within the
//     window: a later one splits, and is shown, at +500 ms): before and after it, style (ms, elements), paint, raster,
//     decode, the main thread's garbage collection, and the frames by state. --medians: instead, two lines, before and
//     after, each figure's median over the turns, labelled by PLAYDIR's name (#5473's `attr-split.js`).
//   node tools/player-smoke/page-timed/trace-figures.mjs threads PLAYDIR [EVENT...]
//     each thread's busy time in the windows, every process: its outermost top-level tasks (`RunTask`,
//     `ThreadPool_RunTask`, `ThreadControllerImpl::RunTask`) summed per turn, median (least–greatest), the 20 busiest
//     of those busy for at least 1 ms in some turn; with EVENT names, those events instead, nested ones included.
//
// PLAYDIR holds `page-timing.jsonl` and `browser-trace.json` (or `.json.gz`). A play whose `pass.json` names a failure
// (a dry play spoiled by a busy worker among them, `worker.mjs`) gives no figures: the failure goes to standard error
// and the exit status is 1, unless `--anyway`. Exit status 2 for a usage error.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import {
  loadTrace,
  photoTurns,
  splitLines,
  splitMedians,
  threadLines,
  windowFigures,
} from "./trace-windows.mjs";

async function main(argv) {
  const usage =
    "usage: node tools/player-smoke/page-timed/trace-figures.mjs window|split|threads PLAYDIR [--frames FILE] [--json FILE] [--medians] [--anyway] [EVENT...]\n";
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        frames: { type: "string" },
        json: { type: "string" },
        medians: { type: "boolean" },
        anyway: { type: "boolean" },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    process.stderr.write(`${error.message}\n${usage}`);
    return 2;
  }
  const [command, dir, ...names] = parsed.positionals;
  const { values } = parsed;
  if (
    !["window", "split", "threads"].includes(command) ||
    dir === undefined ||
    (command !== "threads" && names.length > 0) ||
    (command !== "window" && (values.frames || values.json)) ||
    (command !== "split" && values.medians)
  ) {
    process.stderr.write(usage);
    return 2;
  }
  const passFile = join(dir, "pass.json");
  const failure = existsSync(passFile) ? JSON.parse(readFileSync(passFile, "utf8")).failure : null;
  if (failure && !values.anyway) {
    process.stderr.write(`no figures: the play failed, ${failure.reason}: ${failure.detail}\n`);
    return 1;
  }
  const events = await loadTrace(dir);
  const turns = photoTurns(dir);
  if (command === "split") {
    const lines = values.medians
      ? splitMedians(events, turns, basename(dir))
      : splitLines(events, turns);
    process.stdout.write(`${lines.join("\n")}\n`);
  } else if (command === "threads")
    process.stdout.write(`${threadLines(events, turns, names).join("\n")}\n`);
  else {
    const { summary, frameLines, results } = windowFigures(events, turns);
    process.stdout.write(`${summary}\n`);
    if (values.frames) writeFileSync(values.frames, `${frameLines.join("\n")}\n`);
    if (values.json) writeFileSync(values.json, `${JSON.stringify(results, null, 1)}\n`);
  }
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
