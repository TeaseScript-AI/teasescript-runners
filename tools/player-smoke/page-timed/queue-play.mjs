// One dry play of the page-timed fixture on the agents' queue (#6879), its figures the queue's headless Chromium's, not
// the phone's:
//
//   node tools/player-smoke/page-timed/queue-play.mjs --owner O --campaign C [--browser-trace] [--tools SHA] [--check] TREE
//
// submits `pass.mjs TREE --dry` with these tools taken from the commit `--tools` names (`main` by default) and prints
// what `sx-job submit` prints, the job's id last; `sx-job wait ID` waits for it, and the job's results folder holds the
// play (`pass.mjs`' files) and, traced, the window figures (`trace-figures.mjs window`) in `frames-summary.txt`. TREE is
// a commit the queue can fetch (pushed). Both run on the laptop worker, which has a browser. Plain: `--frames`, a
// DevTools session attached for the touches, no tracing. Traced (`--browser-trace`, tracing attached): the worker held
// alone (`sx-job --alone`), as a busy worker spoils the figures (`worker.mjs`); the figures are read only from a pass
// that played, and the job fails where the pass, the reader or the compression of the trace fails. `--check` asks the
// queue whether it would take the job, and queues nothing. Exit status: `sx-job`'s; 2 for a usage error.
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { submitArgs } from "./worker.mjs";

function main(argv) {
  const usage =
    "usage: node tools/player-smoke/page-timed/queue-play.mjs --owner O --campaign C [--browser-trace] [--tools SHA] [--check] TREE\n";
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        owner: { type: "string" },
        campaign: { type: "string" },
        tools: { type: "string", default: "main" },
        "browser-trace": { type: "boolean", default: false },
        check: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    process.stderr.write(`${error.message}\n${usage}`);
    return 2;
  }
  const { positionals, values } = parsed;
  if (positionals.length !== 1 || !values.owner || !values.campaign) {
    process.stderr.write(usage);
    return 2;
  }
  const args = submitArgs({
    owner: values.owner,
    campaign: values.campaign,
    tree: positionals[0],
    tools: values.tools,
    trace: values["browser-trace"],
    check: values.check,
  });
  return spawnSync("sx-job", args, { stdio: "inherit" }).status ?? 1;
}

process.exitCode = main(process.argv.slice(2));
