// Whether GitHub's free runners do a full run in place of check-1 and check-2 (docs/testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md,
// "CI on GitHub"): the script of `.forgejo/workflows/ci.yml`'s job `github`, on the `gather` runner. It asks the driver
// on the same host (the agents' tools, central-queue/github_ci.py), which has the keys this runner has not, and waits.
//
//   node tools/check/ask-github.mjs --path PATH --event EVENT --base SHA --head SHA --branch NAME --pull N
//
// It writes `run=github` to $GITHUB_OUTPUT where GitHub's whole run passed, and `run=here` where our own two jobs must
// run: another path or event, a change whose regression cases the report must read against real history, no driver, no
// first word from it within `ANSWER_MS`, none for `SILENCE_MS` after that (it speaks every few seconds), no verdict
// after `LIMIT_MS`, or the driver's own reason. A test or a check that failed on GitHub fails this job with its log, as
// `ci-failures.mjs` reads one. Nothing else fails it: whatever goes wrong here is a reason for `run=here`.
//
// The driver sees this process end by the connection, which cancels the run on GitHub: a newer push needs no more.
// Each line on the connection is one JSON value: `{ head, base, branch, pull }` from here; from the driver `{ say }`, a
// line for the log, `{ log }`, a text for it as it is, `{}`, still there, and last `{ here }`, `{ passed }` or
// `{ failed }`, each with its reason. `tools/test-runner/main-listing.mjs` asks it `{ listing: true, head }`, and `{ passed }`
// then has `files`, the text by name of what the listing's job left.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { connect } from "node:net";
import { parseArgs } from "node:util";

const ANSWER_MS = 60_000;
const SILENCE_MS = 90_000;
const LIMIT_MS = 25 * 60_000;
const PORT = 8377;

/**
 * The driver's verdict on `request`, `{ here }`, `{ passed }` or `{ failed }`, each line for the log given to `print`;
 * `{ here }` with the reason where it gives none in time.
 */
export function verdictOf(
  request,
  { port = PORT, print, answerMs = ANSWER_MS, silenceMs = SILENCE_MS, limitMs = LIMIT_MS },
) {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    let rest = "";
    let quiet;
    const end = (verdict) => {
      clearTimeout(quiet);
      clearTimeout(limit);
      socket.destroy();
      resolve(verdict);
    };
    const limit = setTimeout(
      () => end({ here: `no verdict after ${limitMs / 60_000} minutes` }),
      limitMs,
    );
    const wait = (ms) => {
      clearTimeout(quiet);
      quiet = setTimeout(() => end({ here: `the driver said nothing for ${ms / 1000} s` }), ms);
    };
    wait(answerMs);
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("error", (error) => end({ here: `no driver: ${error.message}` }));
    socket.on("close", () => end({ here: "the driver ended without a verdict" }));
    socket.setEncoding("utf8").on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        let said;
        try {
          said = JSON.parse(line);
        } catch {
          return end({ here: "the driver said what is no message" });
        }
        if (said.here !== undefined || said.passed !== undefined || said.failed !== undefined)
          return end(said);
        if (said.log !== undefined) print(said.log);
        if (said.say !== undefined) print(`${new Date().toISOString().slice(11, 19)}Z ${said.say}`);
      }
      if (lines.length > 0) wait(silenceMs);
    });
  });
}

/**
 * Whether a changed test file declares a regression case, whose report (`tools/repository-checks/regression-cases.mjs`)
 * needs `main`'s real history. An integration branch's own number names no case, so its report never runs one.
 */
function declaresCases({ base, head, branch }, git) {
  if (branch.startsWith("integration/")) return false;
  git("fetch", "-q", "--depth=1", "--filter=blob:none", "origin", base);
  const changed = git("diff", "--name-only", "-z", "--no-renames", "--diff-filter=d", base, head)
    .split("\0")
    .filter((file) => file.startsWith("tests/") && file.endsWith(".test.ts"));
  return changed.some((file) => git("show", `${head}:${file}`).includes("regressionCase"));
}

/** Why this run is not GitHub's to do, whatever the driver would say, else undefined. */
export function staysHere({ path, event, ...change }, git) {
  if (path !== "full") return `the ${path} path`;
  if (event !== "pull_request") return `a run by ${event}`;
  try {
    return declaresCases(change, git)
      ? "it declares regression cases, whose report reads main's history"
      : undefined;
  } catch (error) {
    return `the change cannot be read: ${error.message.split("\n", 1)[0]}`;
  }
}

if (import.meta.main) {
  const names = ["path", "event", "base", "head", "branch", "pull"];
  const { values } = parseArgs({
    options: Object.fromEntries(names.map((name) => [name, { type: "string", default: "" }])),
  });
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const { base, head, branch, pull } = values;
  const stays = staysHere(values, git);
  const verdict =
    stays === undefined
      ? await verdictOf(
          { base, head, branch, pull },
          { port: Number(process.env.GITHUB_CI_PORT) || PORT, print: (line) => console.log(line) },
        )
      : { here: stays };
  if (verdict.failed !== undefined) {
    console.log(`${verdict.failed}`);
    if (branch.startsWith("integration/"))
      console.log(
        `Whether a change's own path skips one of them: in a built checkout of ${head}, node tools/check/player-tests.mjs ` +
          `--skipped ${base} ${head} FILE, FILE holding {"failed": [those files]}`,
      );
    process.exitCode = 1;
  } else {
    const run = verdict.passed === undefined ? "here" : "github";
    console.log(run === "github" ? verdict.passed : `Our own runners do this run: ${verdict.here}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
  }
}
