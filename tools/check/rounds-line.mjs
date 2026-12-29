import { execFileSync } from "node:child_process";

// The Rounds rules of CI's `classify` job, `pull-request.mjs ready` and `integration.mjs check`: a line `Rounds:`,
// spacing and a number (IMPLEMENTATION-AND-REVIEW.md, "Score"); a count over its files' level is a notice (owner,
// 2026-12-04). `BODY=<body> [NUMBER=<n>] node tools/check/rounds-line.mjs [<base> <head>]` prints a refusal and exits
// 1, or the notice and exits 0. Node's own modules only: the job checks out only `tools/check/`.

/** Why CI fails a pull request into `main` whose body has no `Rounds:` line. */
export const ROUNDS_MISSING =
  "The pull request's description has no 'Rounds: N' line (docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md, " +
  '"Score"; 0 for a change merged without review). Add it, then close and reopen the pull request.';

/**
 * A line that begins `Rounds:`, spacing and a digit, as the step this file replaced took it with GNU grep 3.11 in
 * C.UTF-8 (every code point asked): `[[:space:]]` also takes Unicode spaces. In en_US.UTF-8 its `[0-9]` also took 1040
 * other digits and fractions (such as superscript two), which this refuses.
 */
const ROUNDS =
  /^Rounds:[\t\v\f\r \u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]*([0-9]+)/u;

/** Whether a line of `body`, split at each line feed, has the `Rounds:` line. */
export const hasRoundsLine = (body) => roundsOf(body) !== undefined;

/** The count of `body`'s last `Rounds:` line, which the worker monitor's Counters tab reads, or undefined. */
export function roundsOf(body) {
  const counts = (body ?? "").split("\n").flatMap((line) => ROUNDS.exec(line)?.[1] ?? []);
  return counts.length === 0 ? undefined : Number(counts.at(-1));
}

// The tooling route's levels (owner, 2026-11-30), by path as git names it: documentation, a check or shared test helper,
// and a tool for agents, which is any other file under `tools/`. A change with a file outside all three keeps its route's.
/** Documentation, which takes the minimal route: no review rounds. */
const DOCUMENTATION = /\.md$/u;
/** A check or shared test helper: what decides what may land or what a test proves, each with its tests. */
const CHECKS_AND_SHARED_TEST_HELPERS = [
  // CI: its workflows, its own steps, and what they run (the builds, the type check, the test runner and its shards)
  /^\.forgejo\/workflows\//u,
  /^\.github\/workflows\//u,
  /^tools\/check\//u,
  /^tools\/check-changed(?:-[a-z-]+)?(?:\.test)?\.mjs$/u,
  /^tools\/(?:build-typescript|test-clean-typescript-build|test-output-filter|reading-route-size)(?:\.test)?\.mjs$/u,
  /^tools\/vue-typecheck\.cjs$/u,
  /^tools\/test-runner\//u,
  // the generated-code comparison, whose verdict carries a READY's "unchanged generated code" (orchestrator 2's start
  // 94543 on #6201, #6219)
  /^tools\/generated-comparison\//u,
  // the runtime benchmark, whose `--compare` is the runtime's level-3 comparison (RUN-CHECKS-AND-RECORD-EVIDENCE.md;
  // #6231, orchestrator 2's ruling 94933)
  /^tools\/benchmark-runtime(?:\.test)?\.mjs$/u,
  /^tests\/families\/baseline-inputs\.mjs$/u,
  // lint rules and their configuration
  /^tools\/oxlint\//u,
  /^tools\/design-lint\//u,
  /^\.oxlintrc\.json$/u,
  /^eslint\.design\.config\.mjs$/u,
  /^tools\/repository-checks\//u,
  // the landing tools
  /^tools\/issues\/(?:integration|land-chain|landing-steps)(?:\.test)?\.mjs$/u,
  // (the compiler replay's landing steps: its submit, read and cleanup decide a landing; the rest of the tool is a
  // tool for agents)
  /^tools\/compiler-replay\/landing(?:\.test)?\.mjs$/u,
  // shared test helpers
  /^tests\/helpers\//u,
  /^tools\/(?:fixture-git|runner-test-support)\.mjs$/u,
  /^tools\/issues\/fake-forge\.mjs$/u,
  // the Playroom's browser smoke, whose whole run a READY of a change to `player/` holds (docs/ui/PLAYROOM-UI.md)
  /^tools\/player-smoke\//u,
  /^tools\/player-browser-smoke\.mjs$/u,
];
/** A tool for agents: any other file under `tools/`, also a check the list above misses, the stricter side. */
const TOOLS_FOR_AGENTS = /^tools\//u;

/**
 * The files of the change from `base` to `head`, as CI's step reads them: git's two-tree diff without renames, so a
 * moved file counts at both its paths. Throws git's error.
 */
export const changedFiles = (base, head, options = {}) =>
  execFileSync(
    "git",
    [
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--no-relative",
      `${base}^{commit}`,
      `${head}^{commit}`,
      "--",
    ],
    { encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "pipe"], ...options },
  ).split("\0");

/**
 * A pull request's own files: `changedFiles` from the merge base of `base` and `head`. Throws git's error.
 */
export function ownFiles(base, head, options = {}) {
  const from = execFileSync("git", ["merge-base", `${base}^{commit}`, `${head}^{commit}`], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
  return changedFiles(from, head, options).filter((file) => file !== "");
}

/**
 * The most review rounds a change of `files` (both sides of a rename) may name, and the rule that sets it, or null when
 * it has a file no level names. Documentation beside a tool's files is the tool's.
 */
export function roundsLimit(files) {
  const named = files.filter((file) => file !== "");
  if (named.length === 0) return null;
  const code = named.filter((file) => !DOCUMENTATION.test(file));
  if (code.length === 0)
    return {
      limit: 0,
      rule: "documentation gets no review rounds (the minimal route; owner, 2026-11-30)",
    };
  const check = (file) => CHECKS_AND_SHARED_TEST_HELPERS.some((path) => path.test(file));
  if (!code.every((file) => check(file) || TOOLS_FOR_AGENTS.test(file))) return null;
  return code.some(check)
    ? {
        limit: 2,
        rule: "a check or shared test helper gets at most 2 review rounds (the tooling route; owner, 2026-11-30)",
      }
    : {
        limit: 1,
        rule: "a tool for agents gets 1 review round (the tooling route; owner, 2026-11-30)",
      };
}

/** A body's `Rounds: N` over the limit of a change of `files`, as `{ rounds, limit, rule }`, or null. */
export function roundsOverLimit(body, files) {
  const rounds = roundsOf(body);
  const held = roundsLimit(files);
  if (rounds === undefined || held === null || rounds <= held.limit) return null;
  return { rounds, ...held };
}

/** The one-line notice for `over` (`roundsOverLimit`) on change `key`, such as "#5492". */
export const overLimitNotice = (key, over) =>
  `notice: ${key}: Rounds: ${over.rounds} is over its files' limit: ${over.rule}. An after-the-fact report: the ` +
  "landing names it (owner, 2026-12-04).";

/** The paragraph the landing adds for `over` (`roundsOverLimit`) to the change's "Landed in" comment. */
export const overLimitReport = (over) =>
  `Rounds ${over.rounds} over its files' limit ${over.limit}: an after-the-fact report (owner, 2026-12-04).`;

if (import.meta.main) {
  const commits = process.argv.slice(2);
  if (
    ![0, 2].includes(commits.length) ||
    commits.some((commit) => commit === "" || commit.startsWith("-"))
  ) {
    process.stderr.write("usage: BODY=<body> node tools/check/rounds-line.mjs [<base> <head>]\n");
    process.exit(2);
  }
  const body = process.env.BODY;
  let refusal = hasRoundsLine(body) ? null : ROUNDS_MISSING;
  let notice = null;
  // (an integration pull request's count is the most of its changes', each held to its own files when assembled)
  if (
    refusal === null &&
    commits.length === 2 &&
    !(process.env.HEAD_REF ?? "").startsWith("integration/")
  ) {
    try {
      const over = roundsOverLimit(body, changedFiles(...commits));
      const key = process.env.NUMBER ? `#${process.env.NUMBER}` : "this pull request";
      if (over !== null) notice = overLimitNotice(key, over);
    } catch (error) {
      refusal = `The changed files, which the Rounds limit reads, could not be listed: ${String(error.stderr || error.message).trim()}`;
    }
  }
  if (refusal !== null) {
    process.stdout.write(`${refusal}\n`);
    process.exitCode = 1;
  } else if (notice !== null) process.stdout.write(`${notice}\n`);
}
