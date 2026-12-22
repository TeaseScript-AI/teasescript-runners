import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "./ci-failures.mjs";
import { fakeForge, FORGE_ENV, output } from "./fake-forge.mjs";

const A = "a".repeat(40);
const time = (second) =>
  `2026-12-04T10:${String(Math.floor(second / 60)).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}`;
/** A log of `[second, text]` lines, each stamped as the runner stamps them. */
const log = (lines) => lines.map(([second, text]) => `${time(second)}.1234567Z ${text}`).join("\n");
const step = (name, status, started, stopped) => ({
  name,
  status,
  started: `${time(started)}Z`,
  stopped: `${time(stopped)}Z`,
});
const job = (id, name, status, steps = [], lines = []) => ({
  id,
  name,
  status,
  html_url: `http://forge.test/owner/repo/actions/runs/12/jobs/${id}/attempt/1`,
  steps,
  log: log(lines),
});

/** The tool's run for '#7', head A, whose newest ci.yml run holds `jobs`, or with `argv`. */
async function failures(
  jobs,
  runs = [
    { id: 30, commit_sha: A, index_in_repo: 12, workflow_id: "ci.yml", status: "failure", jobs },
  ],
  argv = ["#7"],
) {
  const forge = fakeForge({
    pulls: [{ number: 7, title: "Say a", head: { ref: "tools/a", sha: A } }],
    runs,
  });
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv,
    env: FORGE_ENV,
    fetch: forge.fetch,
    stdout,
    stderr,
    sleep: async () => {},
  });
  return { status, stdout: stdout.text, stderr: stderr.text };
}

const EXIT = "⚙️ [runner]: RUN exit status 1";

test("each failed job's failed step prints its failing tests, a failed check's within it, and no passing test", async () => {
  const shard = job(
    2,
    "check-2",
    "failure",
    [
      step("Set up job", "success", 0, 1),
      step("Install dependencies", "success", 1, 5),
      step("Build and run tests, shard 2 of 3", "failure", 5, 20),
      step("Keep each test file's seconds", "skipped", 20, 20),
      step("Complete job", "failure", 20, 21),
    ],
    [
      [0, "Runner 643a (version:v13.2.1) received task 12978 of job check-2"],
      [3, "Done in 4.6s using pnpm v12.11.2"],
      [6, "[build:player] PASS (3.67s)"],
      [9, "✔ a passing test (12.5ms)"],
      [10, "✖ a session is kept (243.1ms)"],
      [10, "✖ a timer's block shows the wait (17.5ms)"],
      [11, "ℹ tests 3"],
      [11, "ℹ fail 2"],
      [11, ""],
      [11, "✖ failing tests:"],
      [11, ""],
      [11, "test at dist/tests/bridge/kept.test.js:525:5"],
      // (coloured, as a terminal reporter writes it: printed without the codes)
      [11, "\u001b[31m✖ a session is kept (243.1ms)\u001b[39m"],
      [11, "  AssertionError [ERR_ASSERTION]: kept: first start 1"],
      [11, "  + actual - expected"],
      [11, "  ... Skipped lines"],
      [11, "  "],
      [11, "    {"],
      [11, "  +   receipt: null,"],
      [11, "      result: null,"],
      [11, "  "],
      [11, "      at replay (file:///runner/dist/tests/bridge/kept.test.js:468:15)"],
      [11, "      at async Test.run (node:internal/test_runner/test:1409:7) {"],
      [11, "    generatedMessage: false,"],
      [11, "    code: 'ERR_ASSERTION',"],
      [11, "    actual: { receipt: null, result: null }"],
      [11, "    expected: { result: null }"],
      [11, "    operator: 'deepStrictEqual',"],
      [11, "  }"],
      [11, ""],
      [11, "test at dist/tests/todo.test.js:4:1"],
      [11, "⚠ a todo that throws (0.1ms) # TODO"],
      [11, "  Error: not yet"],
      [11, "      at TestContext.<anonymous> (file:///runner/dist/tests/todo.test.js:4:48)"],
      [11, ""],
      [11, "test at dist/tests/skip.test.js:5:1"],
      [11, "﹣ a skip that throws (0.1ms) # SKIP"],
      [11, "  Error: after skip"],
      [11, ""],
      [11, "test at dist/tests/timer.test.js:40:1"],
      [11, "✖ a timer's block shows the wait (17.5ms)"],
      [11, "  TypeError: wait is not a function"],
      [11, "      at TestContext.<anonymous> (file:///runner/dist/tests/timer.test.js:44:3)"],
      [11, "      at Test.run (node:internal/test_runner/test:1402:25)"],
      [11, ""],
      [11, "test at dist/tests/mixed.test.js:6:1"],
      [11, "✖ a stackless assertion (0.2ms)"],
      [11, "  [AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:"],
      [11, "  "],
      [11, "  3 !== 4"],
      [11, "  ] {"],
      [11, "    generatedMessage: true,"],
      [11, "    actual: 3,"],
      [11, "    expected: 4,"],
      [11, "  }"],
      [12, "[ELIFECYCLE] Test failed. See above for more details."],
      [20, EXIT],
      [20, "Skipping step 'Keep each test file's seconds' due to 'success()'"],
      [21, "🏁  Job failed"],
    ],
  );
  const pretest = job(
    3,
    "check-3",
    "failure",
    [
      step("Check source before the tests", "failure", 0, 30),
      step("Comment limits", "success", 31, 32),
      step("Complete job", "failure", 33, 33),
    ],
    [
      [0, "⭐ Run Main Check source before the tests"],
      [10, ""],
      [10, "[test:verification] FAIL (9.00s)"],
      [10, "$ node tools/test-output-filter.mjs tests/verification"],
      [10, "✔ a passing verification (1.2ms)"],
      [10, "✖ failing tests:"],
      [10, ""],
      [10, "test at tools/compiler-replay/frames.test.mjs:58:1"],
      [10, "✖ the scanned files are a closed list (5.0ms)"],
      [10, "  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:"],
      [10, "  + actual - expected"],
      [10, "  +   'tools/compiler-replay/campaign-records.mjs',"],
      [10, "      'tools/compiler-replay/collect.mjs',"],
      [
        10,
        "      at TestContext.<anonymous> (file:///runner/tools/compiler-replay/frames.test.mjs:70:10)",
      ],
      [10, "[ELIFECYCLE] Command failed with exit code 1."],
      [10, "test:verification: exit 1"],
      [29, ""],
      [29, "[lint] PASS (28.00s)"],
      [29, "$ node tools/oxlint/run.mjs"],
      [29, "Found 0 warnings and 0 errors."],
      [30, "ran: lint, test:verification; failed: test:verification; not run: "],
      [30, EXIT],
      [32, "check-comment-limits: 43 comments read; 0 refused"],
    ],
  );
  const { status, stdout, stderr } = await failures([job(1, "check-1", "success"), shard, pretest]);
  assert.equal(status, 0, stderr);
  assert.equal(
    stdout,
    [
      "requests: 3, then 2 for each failed job",
      "#7 head aaaaaaaaaa, run 12: failure",
      'check-2 failed at step "Build and run tests, shard 2 of 3"',
      "  test at dist/tests/bridge/kept.test.js:525:5",
      "  ✖ a session is kept (243.1ms)",
      "    AssertionError [ERR_ASSERTION]: kept: first start 1",
      "    + actual - expected",
      "    +   receipt: null,",
      "        at replay (file:///runner/dist/tests/bridge/kept.test.js:468:15)",
      "      actual: { receipt: null, result: null }",
      "      expected: { result: null }",
      "  test at dist/tests/timer.test.js:40:1",
      "  ✖ a timer's block shows the wait (17.5ms)",
      "    TypeError: wait is not a function",
      "        at TestContext.<anonymous> (file:///runner/dist/tests/timer.test.js:44:3)",
      "  test at dist/tests/mixed.test.js:6:1",
      "  ✖ a stackless assertion (0.2ms)",
      "    [AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
      "    3 !== 4",
      "    ] {",
      "      actual: 3,",
      "      expected: 4,",
      'check-3 failed at step "Check source before the tests"',
      "  check test:verification failed:",
      "  test at tools/compiler-replay/frames.test.mjs:58:1",
      "  ✖ the scanned files are a closed list (5.0ms)",
      "    AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:",
      "    + actual - expected",
      "    +   'tools/compiler-replay/campaign-records.mjs',",
      "        at TestContext.<anonymous> (file:///runner/tools/compiler-replay/frames.test.mjs:70:10)",
      "",
    ].join("\n"),
  );
});

test("a job's report stops at 80 lines, then names how many more and the job's address", async () => {
  const lines = [[1, "✖ failing tests:"]];
  for (let index = 1; index <= 12; index++)
    lines.push(
      [1, ""],
      [1, `test at dist/tests/many.test.js:${index}:1`],
      [1, `✖ case ${index} (1ms)`],
      ...Array.from({ length: 12 }, (_, line) => [1, `  - line ${line}`]),
    );
  const many = job(
    4,
    "check-1",
    "failure",
    [step("Build and run tests, shard 1 of 3", "failure", 0, 2)],
    [...lines, [2, EXIT]],
  );
  const { status, stdout, stderr } = await failures([many]);
  assert.equal(status, 0, stderr);
  const printed = stdout.trimEnd().split("\n");
  // a step line, then for each test its two lines, its first ten "-" lines and the cut's line: 1 + 12 * 13
  assert.equal(printed.length, 2 + 80 + 1);
  assert.equal(printed[4], "  ✖ case 1 (1ms)");
  assert.equal(printed[15], "    … 2 more lines");
  assert.equal(
    printed.at(-1),
    "… 77 more lines; the whole log: http://forge.test/owner/repo/actions/runs/12/jobs/4/attempt/1",
  );
});

test("negative: each step that fails with no test is named, with its last 15 lines and none of another step's, also in a second they share", async () => {
  // (the token, replaced before the line is cut at 240 characters)
  const long = `${"no path fits ".padEnd(235, ".")}${FORGE_ENV.FORGEJO_TOKEN}`;
  const classify = job(
    5,
    "classify",
    "failure",
    [
      step("Set up job", "success", 0, 1),
      step("Require the Rounds line", "failure", 1, 3),
      step("Choose the path", "failure", 3, 3),
      step("Keep each test file's seconds", "failure", 4, 5),
      step("Complete job", "failure", 6, 6),
    ],
    [
      [0, "Runner 643a (version:v13.2.1) received task 13538 of job classify"],
      [1, "workflow prepared"],
      [1, "⭐ Run Main Require the Rounds line"],
      [3, 'the body has no "Rounds: N" line'],
      [3, EXIT],
      ...Array.from({ length: 17 }, (_, line) => [3, `path line ${line + 1}`]),
      [3, long],
      [3, EXIT],
      [4, "context deadline exceeded: signal: killed"],
      [6, "skipping post step for 'Check out repository'"],
      [6, "🏁  Job failed"],
    ],
  );
  const { status, stdout, stderr } = await failures([classify]);
  assert.equal(status, 0, stderr);
  assert.equal(
    stdout,
    [
      "requests: 3, then 2 for each failed job",
      "#7 head aaaaaaaaaa, run 12: failure",
      'classify failed at step "Require the Rounds line"',
      '  the body has no "Rounds: N" line',
      'classify failed at step "Choose the path"',
      ...Array.from({ length: 14 }, (_, line) => `  path line ${line + 4}`),
      `  ${long.slice(0, 235)}<t…`,
      `classify failed at step "Keep each test file's seconds"`,
      "  context deadline exceeded: signal: killed",
      "",
    ].join("\n"),
  );
});

test("a run where nothing failed is one line; a head with no ci.yml run exits 1", async () => {
  const passed = await failures(
    [],
    [
      {
        id: 30,
        commit_sha: A,
        index_in_repo: 12,
        workflow_id: "ci.yml",
        status: "success",
        jobs: [job(1, "check-1", "success")],
      },
    ],
  );
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(
    passed.stdout,
    "requests: 3, then 2 for each failed job\n#7 head aaaaaaaaaa, run 12: success; no job failed\n",
  );
  const none = await failures([], []);
  assert.equal(none.status, 1, none.stderr);
  assert.equal(
    none.stdout,
    "requests: 3, then 2 for each failed job\n#7 head aaaaaaaaaa: no ci.yml run\n",
  );
});

test("--run reads the run of that number, such as one whose head a push has replaced; no such ci.yml run exits 1, and a pull request beside it is refused (#7713)", async () => {
  const run = (number, sha, workflow = "ci.yml", jobs = []) => ({
    id: number + 90,
    commit_sha: sha,
    index_in_repo: number,
    workflow_id: workflow,
    prettyref: "#7",
    status: jobs.length === 0 ? "success" : "failure",
    jobs,
  });
  const failed = job(
    1,
    "check-1",
    "failure",
    [step("Build", "failure", 1, 3)],
    [
      [2, "it broke"],
      [3, EXIT],
    ],
  );
  const runs = [run(11, "b".repeat(40), "ci.yml", [failed]), run(12, A), run(13, A, "labels.yml")];
  const named = await failures([], runs, ["--run", "11"]);
  assert.equal(named.status, 0, named.stderr);
  assert.equal(
    named.stdout,
    "requests: 2, then 2 for each failed job\n#7 head bbbbbbbbbb, run 11: failure\n" +
      'check-1 failed at step "Build"\n  it broke\n',
  );
  for (const number of ["13", "14"]) {
    const none = await failures([], runs, ["--run", number]);
    assert.equal(none.status, 1, none.stderr);
    assert.match(none.stdout, new RegExp(`\\nrun ${number}: no ci\\.yml run\\n$`, "u"));
  }
  for (const argv of [["#7", "--run", "11"], ["--run"], ["--run", "#7"]]) {
    const refused = await failures([], runs, argv);
    assert.deepEqual([refused.status, refused.stdout], [2, ""]);
    assert.match(refused.stderr, /^give one pull request, "#N", or one run alone, --run R\n/u);
  }
});
