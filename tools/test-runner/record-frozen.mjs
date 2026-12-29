// The recorder of the frozen test files (#5396, ruling 68990): the one command that records them again from the
// repository, so that no selection of the runner's reaches a record run. Its contract:
// 1. `node tools/test-runner/record-frozen.mjs <compiled test file>…` runs each file named as `node --test <file>` and
//    nothing else: its own argument list, no argument of the caller's passed to the runner, `NODE_OPTIONS` removed from
//    the child's environment, `TEASESCRIPT_RECORD_FROZEN=1` set. It refuses an argument that is not an existing
//    compiled test file (a `.test.js` file) named literally: an option, or a name the runner reads as a glob.
// 2. The rest of the caller's environment passes through, so `TEASESCRIPT_SWEEP=full` stays the caller's to set.
// 3. It exits non-zero when any file's run does; it writes no frozen file itself.
// 4. The gate in `tests/helpers/frozen-files.ts` writes a frozen file, after a zero exit with exactly its keys recorded.
//    A held test is skipped here and its rows kept, but in an expected file those that it plays before what stops it,
//    a refusal, and the run says which (`keepHeldRows`); a trace case with none yet keeps its file unwritten.
// 5. Each frozen file's `how` names this recorder; nothing else documents a record run. Not claimed: a person who sets
//    `TEASESCRIPT_RECORD_FROZEN=1` by hand with a command of their own.
// 6. It runs in the builder's checkout through `focused-run`, after a build.
// 7. It reads the commit once, with git in the checkout it runs in, and hands it to each run as
//    `TEASESCRIPT_RECORD_COMMIT`; the gate and the helpers ask git nowhere, and refuse a record run handed no commit.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";

const USAGE = [
  "usage: node tools/test-runner/record-frozen.mjs <compiled test file>…",
  "Records each file's frozen files again: runs it whole as `node --test <file>`, with TEASESCRIPT_RECORD_FROZEN=1,",
  "the checkout's commit and no NODE_OPTIONS; a file is written only when its run passes with every entry recorded.",
  "Each file is named literally (letters, digits, _ . / -), never an option or a glob. Run it after a build.",
].join("\n");
const files = process.argv.slice(2);
const refused = files.filter(
  (file) =>
    file.startsWith("-") ||
    // (Node's runner reads every path as a glob: only these characters name just the file itself)
    !/^[\w./-]+$/u.test(file) ||
    !file.endsWith(".test.js") ||
    !statSync(file, { throwIfNoEntry: false })?.isFile(),
);
if (files.length === 0 || refused.length > 0) {
  if (refused.length > 0)
    console.error(`record-frozen: not a compiled test file: ${refused.join(", ")}`);
  console.error(USAGE);
  process.exit(2);
}
const { NODE_OPTIONS: _options, ...environment } = process.env;
const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
if (head.status !== 0) {
  console.error(`record-frozen: no commit to record, git rev-parse HEAD: ${head.stderr.trim()}`);
  process.exit(2);
}
let failed = 0;
for (const file of files) {
  const run = spawnSync(process.execPath, ["--test", file], {
    env: {
      ...environment,
      TEASESCRIPT_RECORD_FROZEN: "1",
      TEASESCRIPT_RECORD_COMMIT: head.stdout.trim(),
    },
    stdio: "inherit",
  });
  if (run.status !== 0) {
    failed += 1;
    console.error(`record-frozen: ${file} ended with ${run.status ?? run.signal}`);
  }
}
process.exit(failed > 0 ? 1 : 0);
