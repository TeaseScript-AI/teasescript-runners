import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "./ci-durations.mjs";
import { fakeForge, FORGE_ENV, output } from "./fake-forge.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const at = (second) => new Date(Date.UTC(2026, 10, 25, 0, 0, second)).toISOString();
/** Tasks 130 down to 30, task N started at second N and updated 60 s later, with `changes` by id. */
const tasksOf = (changes) =>
  Array.from({ length: 101 }, (_, index) => {
    const id = 130 - index;
    return {
      id,
      status: "success",
      run_started_at: at(id),
      updated_at: at(id + 60),
      ...changes[id],
    };
  });

/** The tool run against `forge` with a clock that `sleep` advances; `asked`, each GET's path and the clock then. */
async function durations(argv, forge, onTasks = () => {}) {
  let clock = 0;
  const asked = [];
  const fetch = async (url, options) => {
    const { pathname, search } = new URL(url);
    asked.push([pathname.replace("/api/v1/repos/owner/repo", "") + search, clock]);
    const reply = await forge.fetch(url, options);
    if (pathname.endsWith("/actions/tasks")) onTasks(forge.state);
    return reply;
  };
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv,
    env: FORGE_ENV,
    fetch,
    stdout,
    stderr,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  return { status, stdout: stdout.text, stderr: stderr.text, asked };
}

const job = (name, task_id, attempt = 1, status = "success") => ({
  name,
  task_id,
  attempt,
  status,
});
const ci = (id, commit_sha, index_in_repo, jobs) => ({
  id,
  commit_sha,
  index_in_repo,
  workflow_id: "ci.yml",
  jobs,
});

test("each job of each head's newest ci.yml run is a row, its task read back to the oldest such task, two requests a second", async () => {
  const forge = fakeForge({
    pulls: [{ number: 7, title: "Say a", head: { ref: "tools/a", sha: A } }],
    runs: [
      ci(20, A, 9, [job("check-1", 40)]),
      ci(30, A, 12, [job("check-1", 75), job("check-2", 77)]),
      ci(31, B, 13, [job("check-1", 112, 2), job("check-3", 113), job("check-4", 0, 1, "waiting")]),
      { ...ci(32, A, 14, [job("sync", 125)]), workflow_id: "labels.yml" },
    ],
    tasks: tasksOf({
      75: { updated_at: at(78) },
      77: { status: "running" },
      112: { updated_at: at(339) },
      113: { updated_at: at(118) },
    }),
  });
  const { status, stdout, stderr, asked } = await durations(["#7", B], forge);
  assert.equal(status, 0, stderr);
  assert.equal(
    stdout,
    [
      "requests: at most 25 (1 for pull requests, 4 for runs and jobs, up to 20 pages of tasks)",
      "| job | #7 aaaaaaaaaa, run 12 | bbbbbbbbbb, run 13 |",
      "| --- | --- | --- |",
      "| check-1 | 0:03 success | 3:47 success (attempt 2) |",
      "| check-2 | running | – |",
      "| check-3 | – | 0:05 success |",
      "| check-4 | – | waiting |",
      "",
    ].join("\n"),
  );
  // the second page passes task 75: no third
  const runs = (sha) => `/actions/runs?head_sha=${sha}&workflow_id=ci.yml&page=1&limit=50`;
  assert.deepEqual(asked, [
    ["/pulls/7", 0],
    [runs(A), 500],
    ["/actions/runs/30/jobs", 1000],
    [runs(B), 1500],
    ["/actions/runs/31/jobs", 2000],
    ["/actions/tasks?page=1&limit=50", 2500],
    ["/actions/tasks?page=2&limit=50", 3000],
  ]);
});

test("a head with no ci.yml run, or a task the list did not show, exits 1; a short SHA is refused", async () => {
  const none = await durations(
    [B],
    fakeForge({ runs: [{ ...ci(32, B, 14, [job("sync", 125)]), workflow_id: "labels.yml" }] }),
  );
  assert.equal(none.status, 1, none.stderr);
  assert.match(none.stdout, /^\| job \| bbbbbbbbbb, no ci\.yml run \|$/mu);
  assert.equal(none.asked.length, 1);
  // a task deleted while the list is read moves task 80 onto the first page, already read: it is not read
  const forge = fakeForge({ runs: [ci(30, A, 12, [job("check-1", 80)])], tasks: tasksOf({}) });
  const moved = await durations([A], forge, (state) => {
    if (state.tasks[0].id === 130) state.tasks.shift();
  });
  assert.equal(moved.status, 1, moved.stderr);
  assert.match(
    moved.stdout,
    /\| check-1 \| not read \|\n1 of 1 tasks not read: the tasks list moved/u,
  );
  assert.equal(moved.asked.length, 4);
  const short = await durations(["abc1234"], fakeForge());
  assert.equal(short.status, 2);
  assert.match(short.stderr, /^give one or two REFs, "#N" or a full SHA; not one: "abc1234"$/mu);
  assert.deepEqual(short.asked, []);
});
