import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { gitIsolated } from "../fixture-git.mjs";
import { assertQueueLine, fakeForge, fakeTurn, FORGE_ENV, output } from "./fake-forge.mjs";
import { quickCheckOf, run } from "./pull-request.mjs";

const BODY = "## Problem\nKeep `$PATH` as it is.\n";

// The quick check's verdicts by default: a pass
const PASSED = {
  status: 0,
  said: "check-changed --quick: 5 ok, 24 skipped, failed: none (3.0 s)\n",
};

/**
 * Runs the tool. The quick check gives `quick` (or `quick(sha, forge, base)`) and is kept in `checked` (each commit
 * with its minutes); the command started now, or `ago` ms before, and its clock moves on `perRequest` ms at each forge
 * request.
 */
async function pullRequest(
  argv,
  {
    forge,
    env = {},
    // (no repository unless a case gives one, so that a wait's mark goes in no git folder)
    cwd = tmpdir(),
    files,
    quick = PASSED,
    ago = 0,
    perRequest = 0,
    signals = new EventEmitter(),
    body = BODY,
  },
) {
  const stdout = output();
  const stderr = output();
  const checked = [];
  let clock = 0;
  const status = await run({
    argv,
    // (the fake forge's own last: an `env` made of this process's holds a CI job's token)
    env: { ...env, ...FORGE_ENV },
    fetch: (...request) => {
      clock += perRequest;
      return forge.fetch(...request);
    },
    stdout,
    stderr,
    readText: () => body,
    cwd,
    // (the files git lists between a pull request's base and head, here `files`, else its fixture's `changed`)
    listFiles: (_base, head) =>
      files ?? forge.state.pulls.find((pull) => pull.head?.sha === head)?.changed ?? [],
    quickCheck: async ({ sha, base, minutes }) => {
      checked.push([sha, minutes]);
      return typeof quick === "function" ? quick(sha, forge, base) : quick;
    },
    now: () => clock,
    started: () => -ago,
    signals,
  });
  return { status, stdout: stdout.text, stderr: stderr.text, checked };
}

test("a pull request opens as a draft with its files' Rounds limit, a new title keeps it one, and one with the prefix makes a ready one a draft", async () => {
  const forge = fakeForge({ pulls: [{ number: 1, title: "Say r" }] });
  const opened = await pullRequest(
    ["open", "--head", "tools/x", "--title", "Say a", "--body-file", "-"],
    { forge, files: ["tools/x.mjs", "tools/check/y.mjs"] },
  );
  assert.deepEqual(
    [opened.status, opened.stderr, opened.stdout],
    [
      0,
      "",
      "#2 draft http://forge.test/owner/repo/pulls/2\nlimit: a check or shared test helper gets at most 2 review " +
        "rounds (the tooling route; owner, 2026-11-30)\n" +
        'note: its body has no "Rounds: N" line, which ready refuses: add it with edit before ready\n',
    ],
  );
  const edits = [
    ["#2", "Say b"],
    ["#1", "[WIP] Say d"],
  ];
  for (const [number, title] of edits) {
    const edited = await pullRequest(["edit", number, "--title", title], { forge });
    assert.equal(edited.status, 0, edited.stderr);
  }
  for (const argv of [
    ["open", "--head", "tools/y", "--title", "WIP: Say e", "--body-file", "-"],
    ["edit", "#1", "--title", "WIP:"],
  ])
    assert.equal((await pullRequest(argv, { forge })).status, 2, argv.join(" "));
  const nulled = await pullRequest(["edit", "#1", "--body-file", "b.md"], {
    forge,
    body: "null\n",
  });
  assert.equal(nulled.status, 2);
  assert.match(nulled.stderr, /^--body-file: the text is only "null"/u);
  assert.deepEqual(forge.state.writes, [
    {
      method: "POST",
      path: "/pulls",
      body: { title: "WIP: Say a", body: BODY, head: "tools/x", base: "main" },
    },
    { method: "PATCH", path: "/pulls/2", body: { title: "WIP: Say b" } },
    { method: "PATCH", path: "/pulls/1", body: { title: "WIP: Say d" } },
  ]);
});

test("ready writes only while the caller holds the CI turn at each write, refused with the command that runs it again where the turn passes on, and then waits for the head's check; a stacked layer it refuses, naming its parent and the two ways on", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env, hold, waits } = fakeTurn(folder);
    const forge = fakeForge({
      pulls: [
        // (a tool's file and a source file: no level holds its two rounds)
        {
          number: 9,
          title: "WIP: [WIP] Say a",
          body: "## Verification\nRounds: 2\n",
          head: { sha: "9".repeat(40) },
          changed: ["tools/b.mjs", "src/b.ts"],
        },
        { number: 10, title: "WIP:" },
        {
          number: 11,
          title: "WIP: Say c",
          body: "## Verification\nRounds:\n",
          head: { sha: "b".repeat(40) },
        },
        {
          number: 12,
          title: "WIP: Say d",
          base: { ref: "feat/parent", repo_id: 1 },
          head: { sha: "c".repeat(40) },
        },
        // (#14, a fork's pull request, heads a branch of the parent's name in another repository)
        { number: 13, title: "WIP: Parent", head: { ref: "feat/parent", repo_id: 1 } },
        { number: 14, title: "WIP: Fork", head: { ref: "feat/parent", repo_id: 2 } },
      ],
    });
    // (the turn passes on while #9 is read, and then while it closes: neither run reopens it)
    const passing = (when) => ({
      state: forge.state,
      fetch: async (url, options) => {
        if (when(url, options)) hold("O4");
        return forge.fetch(url, options);
      },
    });
    const runs = [
      [["O2", passing((url, options) => url.endsWith("/pulls/9") && options.method === "GET")], 0],
      [["O2", passing((_url, options) => options.body?.includes('"closed"'))], 2],
    ];
    for (const [[holder, through], writes] of runs) {
      hold(holder);
      const refused = await pullRequest(["ready", "#9", "--by", "O2"], { forge: through, env });
      assert.equal(refused.status, 2, refused.stderr);
      assertQueueLine(refused.stderr, 9);
      assert.equal(forge.state.writes.length, writes, refused.stderr);
    }
    hold("none");
    const unassigned = await pullRequest(["ready", "#9", "--by", "none"], { forge, env });
    hold("O2");
    const bare = await pullRequest(["ready", "#10", "--by", "O2"], { forge, env });
    // (a body into main without its Rounds line, which CI fails)
    const unscored = await pullRequest(["ready", "#11", "--by", "O2"], { forge, env });
    assert.deepEqual(
      [unassigned.status, bare.status, unscored.status, forge.state.writes.length],
      [2, 2, 2, 2],
    );
    assert.match(unscored.stderr, /no "Rounds: N" line/u);
    const ready = await pullRequest(["ready", "#9", "--by", "O2"], { forge, env });
    assert.equal(ready.status, 0, ready.stderr);
    // (its last line names the wait a builder registers before it ends the turn)
    assert.deepEqual(ready.stdout.trimEnd().split("\n").slice(-2), [
      `ci-wait.py: ${"9".repeat(40)} ended`,
      "#9: after READY, wait with node tools/issues/pull-request.mjs landed '#9' as a background command " +
        "registered to wake you (T3: t3_background_wait); a turn ended without it is not woken",
    ]);
    hold("O2");
    // (a stacked layer stays a draft: its parent and the two ways on are named, and nothing is written)
    const stacked = await pullRequest(["ready", "#12", "--by", "O2"], { forge, env });
    assert.equal(stacked.status, 2, stacked.stderr);
    assert.match(
      stacked.stderr,
      /#12 is stacked on #13 .*after #13 lands.*node tools\/issues\/pull-request\.mjs retarget '#12' --base main.*then ready.*with #13 in .*node tools\/issues\/land-chain\.mjs/u,
    );
    assert.deepEqual(waits(), [`${"9".repeat(40)} 30`]);
    assert.deepEqual(forge.state.writes, [
      { method: "PATCH", path: "/pulls/9", body: { state: "closed" } },
      { method: "PATCH", path: "/pulls/9", body: { title: "Say a" } },
      { method: "PATCH", path: "/pulls/9", body: { state: "open" } },
    ]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("rerun closes and reopens a ready pull request while the caller holds the CI turn and waits for the check of the head it checked, and refuses a draft; a head moved by the close stops it, closed, for a run that checks that head", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env, hold, waits } = fakeTurn(folder);
    const forge = fakeForge({
      pulls: [
        { number: 9, title: "Say a", body: "Rounds: 1", head: { sha: "9".repeat(40) } },
        { number: 10, title: "WIP: Say b", body: "Rounds: 1" },
      ],
    });
    // (a push moves the head while the pull request is closed)
    const moving = {
      state: forge.state,
      fetch: async (url, options) => {
        if (options.body?.includes('"closed"')) forge.state.pulls[0].head.sha = "e".repeat(40);
        return forge.fetch(url, options);
      },
    };
    const rerun = (number) =>
      pullRequest(["rerun", `#${number}`, "--by", "O2"], { forge: moving, env });
    hold("O2");
    const draft = await rerun(10);
    const moved = await rerun(9);
    hold("O2");
    const ready = await rerun(9);
    assert.deepEqual(
      [draft, moved, ready].map(({ status }) => status),
      [2, 3, 0],
    );
    assert.match(
      moved.stderr,
      /^#9 is closed: its head or base moved after the quick check \(9{40} against none, now e{40} /u,
    );
    assert.deepEqual(ready.checked, [["e".repeat(40), 25]]);
    assert.deepEqual(forge.state.writes, [
      { method: "PATCH", path: "/pulls/9", body: { state: "closed" } },
      { method: "PATCH", path: "/pulls/9", body: { state: "open" } },
    ]);
    assert.deepEqual(waits(), [`${"e".repeat(40)} 30`]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a landing that moves the base branch's tip meanwhile does not stop a rerun, which checks against the merge base; a retarget does (#6965)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env, hold } = fakeTurn(folder);
    const forge = fakeForge({
      pulls: [
        {
          number: 9,
          title: "Say a",
          body: "Rounds: 1",
          head: { sha: "9".repeat(40) },
          base: { ref: "main", sha: "1".repeat(40) },
          merge_base: "1".repeat(40),
        },
      ],
    });
    const on = (change) => ({
      state: forge.state,
      fetch: async (url, options) => {
        if (options.body?.includes('"closed"')) change(forge.state.pulls[0]);
        return forge.fetch(url, options);
      },
    });
    const bases = [];
    const rerun = (moving) =>
      pullRequest(["rerun", "#9", "--by", "O2"], {
        forge: moving,
        env,
        quick: (sha, _forge, base) => (bases.push(base), PASSED),
      });
    hold("O2");
    const landed = await rerun(on((pull) => (pull.base.sha = "m".repeat(40))));
    hold("O2");
    const retargeted = await rerun(on((pull) => (pull.base.ref = "next")));
    assert.deepEqual([landed.status, retargeted.status], [0, 3]);
    assert.match(
      retargeted.stderr,
      /moved after the quick check \(9{40} against 1{40}, now 9{40} against 1{40}; base main, now next\)/u,
    );
    assert.deepEqual(bases, ["1".repeat(40), "1".repeat(40)]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("not holding the turn, ready runs the quick check on the head first, within the minutes its command leaves beside the 26 kept for the check, and queues for the turn in them, then goes on holding it; a failing head takes no turn and no place, holding it or not, a check left queued is named, and too few minutes say to run it again in a new command (#6932, #7270, #7677)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env, hold, calls, waits } = fakeTurn(folder);
    const ready = async (options = {}) => {
      const forge = fakeForge({
        pulls: [
          { number: 9, title: "WIP: Say a", body: "Rounds: 1", head: { sha: "9".repeat(40) } },
        ],
      });
      const ran = await pullRequest(["ready", "#9", "--by", "O2"], {
        forge,
        ...options,
        quick:
          typeof options.quick === "function" ? (sha) => options.quick(sha, forge) : options.quick,
        env: { ...env, ...options.env },
      });
      return { ...ran, writes: forge.state.writes.length };
    };
    // a command 15 minutes old: 12 minutes for the quick check, 13 for the turn; a check still running at its bound
    // goes on
    hold("O4");
    const queued = await ready({ ago: 15 * 60_000, env: { CI_WAIT_STATUS: "3" } });
    assert.equal(queued.status, 3, queued.stderr);
    assert.deepEqual(queued.checked, [["9".repeat(40), 12]]);
    assert.match(
      queued.stdout,
      /^#9: O2#9 waits for the CI turn, at most 13 min, then goes on holding it\n#9 closed\n/mu,
    );
    assert.match(
      queued.stdout,
      /\n#9: its check on 9{10} is not done; its run goes on: wait for its end in a new command with \S+\/ci-wait\.py 9{40}\n$/u,
    );
    assert.deepEqual(
      [calls(), waits(), queued.writes],
      [["wait O2#9 13", "release O2#9"], [`${"9".repeat(40)} 30`], 3],
    );
    // a head that fails the check takes no turn, nor a place (Q-421)
    hold("O4");
    const failing = { status: 1, said: "FAIL comments\n  a.mjs:1:1: a comment of 5 lines\n" };
    const failed = await ready({ quick: failing });
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(
      failed.stderr,
      /^FAIL comments\n.*\n#9 unchanged: 9{10} fails the quick check \(above\); it did not queue for the CI turn\n$/u,
    );
    assert.equal(calls().length, 2);
    // one that could not run says why; one that ended without a verdict how it ended, not that a reason is above (#7713)
    const couldNot = async (quick) => (await ready({ quick })).stderr.split("\n").at(-2);
    const unchanged = "#9 unchanged: 9999999999 cannot be checked";
    const again = "run it again in a new command";
    assert.equal(
      await couldNot({ status: 2, said: "this checkout has changes its head lacks" }),
      `${unchanged} (above); it did not queue for the CI turn; once that is put right, ${again}`,
    );
    const route = "check-changed: on this host it runs through focused-run, which says where\n";
    assert.equal(
      await couldNot({ status: 2, said: route, ended: "by the signal SIGTERM" }),
      `${unchanged}: its quick check ended by the signal SIGTERM, without a verdict; what it printed is above; it did not queue for the CI turn; ${again}`,
    );
    assert.match(
      await couldNot({ status: 2, said: "", ended: "with exit 137" }),
      /: its quick check ended with exit 137, without a verdict; it printed nothing; /u,
    );
    assert.equal(calls().length, 2);
    const notEnded = await ready({
      quick: {
        status: 3,
        said: "sx-job wait: NOT ENDED\n",
        standing: "queue job 12182000000abc, pending, 3 of 12 waiting",
      },
    });
    assert.match(
      notEnded.stderr,
      /has no quick check ended in 27 min \(above\); it did not queue for the CI turn; queue job 12182000000abc, pending, 3 of 12 waiting: run it again in a new command, which waits for that job\n$/u,
    );
    // a command 27 minutes old, as a loop's second run, has no minute for the quick check and the turn beside the
    // check's 26; a wait that runs out keeps the place
    const late = await ready({ ago: 27 * 60_000 });
    assert.equal(late.status, 3);
    assert.match(
      late.stderr,
      /: no minute of the command's 55 left for the quick check and the turn beside its check's 26: run it again in a new command\n$/u,
    );
    assert.deepEqual([late.checked, calls().length], [[], 2]);
    // (a turn O2 holds for another pull request is not this one's: it waits for its own place, #7466)
    hold("O2#10");
    const ranOut = await ready({ env: { TURN_RUNS_OUT: "1" } });
    assert.equal(ranOut.status, 3);
    assert.deepEqual(calls().slice(2), ["wait O2#9 28"]);
    assert.match(readFileSync(env.TURN_FILE, "utf8"), /^holder=O2#10 /u);
    assert.match(
      ranOut.stderr,
      /no turn in 28 min \(holder=O2#10 .*\): run it again in a new command, within 15 minutes to keep the place\n$/u,
    );
    // holding it: a failing head releases the turn, and a command with no minute for the quick check beside the
    // check's 30 releases it unused
    hold("O2");
    const held = await ready({ quick: failing });
    const released = readFileSync(env.TURN_FILE, "utf8");
    hold("O2");
    const short = await ready({ ago: 25 * 60_000 });
    assert.deepEqual([held.status, short.status, short.checked], [1, 3, []]);
    assert.match(held.stderr, /fails the quick check \(above\); it gives the CI turn back\n$/u);
    assert.match(released, /^holder=none /u);
    assert.match(
      short.stderr,
      /too few of the command's 55 minutes left for the quick check and the check's 30; the turn released: run it again in a new command/u,
    );
    assert.match(readFileSync(env.TURN_FILE, "utf8"), /^holder=none /u);
    // a push while it checks and queues: the head it passed is not the one it would start, so it stops
    hold("O4");
    const pushedMeanwhile = await ready({
      quick: (sha, forge) => {
        forge.state.pulls[0].head.sha = "b".repeat(40);
        return sha === "9".repeat(40) ? PASSED : failing;
      },
    });
    assert.equal(pushedMeanwhile.status, 3);
    assert.match(
      pushedMeanwhile.stderr,
      /^#9 unchanged: its head or base moved after the quick check \(9{40} against none, now b{40} against none\); the turn released: run it again in a new command, which checks them\n$/u,
    );
    assert.match(readFileSync(env.TURN_FILE, "utf8"), /^holder=none /u);
    // holding it, CI's wait gets what the command has left but a minute to release the turn in, at most 30 (each forge
    // request a minute, or 11, here); with none left the turn is released and the run goes on unwatched
    hold("O2");
    const slow = await ready({ ago: 20 * 60_000, perRequest: 60_000 });
    hold("O2");
    const spent = await ready({ perRequest: 11 * 60_000 });
    assert.deepEqual(
      [slow.status, spent.status, waits().slice(1)],
      [0, 3, [`${"9".repeat(40)} 28`]],
    );
    assert.match(
      spent.stderr,
      /^#9: no minute of the command's 55 left to wait for its check on 9{10}; the turn released; its run goes on: /u,
    );
    assert.match(readFileSync(env.TURN_FILE, "utf8"), /^holder=none /u);
    assert.deepEqual(
      [failed, notEnded, late, ranOut, held, short, pushedMeanwhile].map(({ writes }) => writes),
      [0, 0, 0, 0, 0, 0, 0],
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the quick check runs check-changed --quick against the base in a checkout at the head with no change of its own, a change with a code file as a queue job of its caller's, gives a recorded pass again for that tree without a run (#6932), and waits for a job left queued for that tree, also by a wait that was stopped, instead of queuing another (#7270, #7677)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const gitEnv = gitIsolated(process.env);
    const git = (cwd, ...args) =>
      execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
    const work = join(folder, "work");
    git(folder, "init", "-q", "-b", "main", work);
    git(work, "remote", "add", "origin", ".");
    // (a stand-in check-changed: it runs its checks here with DOCUMENTS alone; it counts its runs with the git
    // configuration they were given, says with LEAVE that focused-run left its job queued, and exits CHECK_STATUS)
    mkdirSync(join(work, "tools"));
    writeFileSync(
      join(work, "tools/check-changed.mjs"),
      'import { appendFileSync } from "node:fs";\nexport const documentsOnlyQuick = async (argv) =>\n  process.env.DOCUMENTS && argv.join(" ").startsWith("--quick --base ") ? {} : null;\n' +
        "if (import.meta.main) {\n" +
        'appendFileSync(process.env.CHECK_RUNS, `${process.argv.slice(2).join(" ")} within ${process.env.FOCUSED_RUN_WITHIN} config ${process.env.GIT_CONFIG_COUNT ?? "none"}\\n`);\n' +
        'if (process.env.LEAVE) console.error("focused-run: queue job 12182000000abc not ended at 540 s, 0.9 of the 600 s tool timeout");\n' +
        'console.log("check-changed --quick: done");\nprocess.exitCode = Number(process.env.CHECK_STATUS ?? 0);\n}\n',
    );
    // (a stand-in sx-job: it keeps its calls but status; its job is JOB_STATE with JOB_EXIT, 3 of 12 waiting, and
    // printed "FAIL comments"; its submit exits SUBMIT_STATUS, its wait WAIT_STATUS, with WAIT_HOLD only once stopped)
    const calls = join(folder, "calls");
    const queue = join(folder, "sx-job");
    writeFileSync(join(folder, "stdout"), "FAIL comments\n");
    writeFileSync(join(folder, "stderr"), "sx-job-run: running the command\n");
    writeFileSync(
      queue,
      "#!/bin/sh\n" +
        `case "$1" in status) printf '[{"state": "%s", "exit": %s, "worker": null, "position": [3, 12], "result_dir": "${folder}"}]\\n' "\${JOB_STATE:-pending}" "\${JOB_EXIT:-null}"; exit ;; esac\n` +
        `printf '%s\\n' "$*" >> '${calls}'\n` +
        'case "$1" in submit) echo 12182000000abc; exit "${SUBMIT_STATUS:-0}" ;; esac\n' +
        '[ -z "$WAIT_HOLD" ] || exec sleep 60\necho "sx-job wait: $2"; exit "${WAIT_STATUS:-0}"\n',
    );
    chmodSync(queue, 0o755);
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "base");
    const base = git(work, "rev-parse", "HEAD");
    git(work, "commit", "-q", "--allow-empty", "-m", "head");
    const head = git(work, "rev-parse", "HEAD");
    const runs = join(folder, "runs");
    const said = [];
    let clock = 0;
    const check = (sha, status = 0, against = base, variables = {}, signal = undefined) =>
      quickCheckOf({
        sha,
        base: against,
        owner: "O2",
        cwd: work,
        env: {
          ...gitEnv,
          CHECK_RUNS: runs,
          CHECK_STATUS: String(status),
          SX_JOB: queue,
          ...variables,
        },
        minutes: 15,
        signal,
        // (its minutes start 30 s before the wait for a job: whole ones are left)
        now: () => (clock += 30_000),
        say: (line) => said.push(line),
      });
    // another commit than HEAD, or changes HEAD lacks, cannot be checked here
    const other = await check(base);
    writeFileSync(join(work, "scratch.txt"), "x\n");
    const dirty = await check(head);
    rmSync(join(work, "scratch.txt"));
    assert.deepEqual([other.status, dirty.status], [2, 2]);
    assert.match(other.said, /^this checkout's HEAD is [0-9a-f]{10}, not [0-9a-f]{10}: /u);
    assert.match(dirty.said, /changes its head lacks/u);
    // a failure is not recorded; a pass is, and is given again without a run for that tree, a new message keeping it,
    // and that base alone; no run gets the git configuration of its command (turn.sh's push option, which focused-run
    // refuses)
    const failed = await check(head, 1, base, { DOCUMENTS: "1" });
    const broken = await check(head, 7, base, { DOCUMENTS: "1" });
    assert.deepEqual([broken.status, broken.ended], [2, "with exit 7"]);
    const passed = await check(head, 0, base, { DOCUMENTS: "1" });
    const retargeted = await check(head, 1, head, { DOCUMENTS: "1" });
    git(work, "commit", "-q", "--amend", "--allow-empty", "-m", "head, reworded");
    const reworded = await check(git(work, "rev-parse", "HEAD"), 1);
    assert.deepEqual([failed.status, passed.status, retargeted.status], [1, 0, 1]);
    assert.match(reworded.said, /^passed on [0-9a-f]{10}'s tree against [0-9a-f]{10} before /u);
    // a code change's job not ended in time is named and recorded; a rerun for that tree waits for that job, raising
    // it, until it passes; a wait stopped by a signal stops no job; a cancelled one is queued anew, though stopped with
    // its worker's exit
    writeFileSync(join(work, "a.txt"), "a\n");
    git(work, "add", "a.txt");
    git(work, "commit", "-q", "-m", "a");
    const changed = git(work, "rev-parse", "HEAD");
    const left = await check(changed, 1, base, { WAIT_STATUS: "3" });
    const waiting = await check(changed, 1, base, { WAIT_STATUS: "3" });
    const stop = new AbortController();
    const waits = () => readFileSync(calls, "utf8").match(/^wait /gmu).length;
    const stopping = check(changed, 1, base, { WAIT_HOLD: "1" }, stop.signal);
    while (waits() < 3) await new Promise((resolve) => setTimeout(resolve, 10));
    stop.abort("SIGTERM");
    const stopped = await stopping;
    const red = await check(changed, 1, base, { WAIT_STATUS: "1", JOB_EXIT: "1" });
    assert.match(red.said, /:\nFAIL comments\nsx-job wait: 12182000000abc\n$/u);
    const cancelled = await check(changed, 3, base, {
      JOB_STATE: "cancelled",
      JOB_EXIT: "1",
      WAIT_STATUS: "1",
    });
    const ended = await check(changed, 1);
    assert.equal(cancelled.ended, "as queue job 12182000000abc, cancelled, exit 1");
    const recorded = await check(changed, 1, base, { WAIT_STATUS: "1" });
    // a head of the passed tree on another parent, as a push replacing the forge's head, is checked anew: its diff
    // from the base's merge base differs
    writeFileSync(join(work, "x.txt"), "x\n");
    git(work, "add", "x.txt");
    git(work, "commit", "-q", "-m", "x");
    const parent = git(work, "rev-parse", "HEAD");
    writeFileSync(join(work, "y.txt"), "y\n");
    git(work, "add", "y.txt");
    git(work, "commit", "-q", "-m", "y");
    const child = git(work, "rev-parse", "HEAD");
    // (the queue refuses its job: check-changed's own route, whose job focused-run leaves queued, is waited for too)
    const onParent = await check(child, 3, parent, { SUBMIT_STATUS: "1", LEAVE: "1" });
    git(work, "reset", "-q", "--soft", changed);
    git(work, "commit", "-q", "-m", "x and y");
    const both = git(work, "rev-parse", "HEAD");
    const replaced = await check(both, 1, parent, { WAIT_STATUS: "1" });
    // that tree with no history in common with the base, as after a shallow fetch, is refused as the check refuses it
    // (checkout --orphan keeps the index, which switch --orphan empties)
    git(work, "checkout", "-q", "--orphan", "lone");
    git(work, "commit", "-q", "-m", "x and y, alone");
    const lone = await check(git(work, "rev-parse", "HEAD"), 0, parent);
    assert.match(lone.said, /has no merge base with the base's [0-9a-f]{10} here: /u);
    assert.deepEqual(
      [
        reworded.status,
        left.status,
        waiting.status,
        stopped.status,
        red.status,
        cancelled.status,
        ended.status,
        recorded.status,
        onParent.status,
        replaced.status,
        lone.status,
      ],
      [0, 3, 3, 2, 1, 2, 0, 0, 0, 1, 2],
    );
    for (const { standing } of [left, waiting, stopped])
      assert.equal(standing, "queue job 12182000000abc, pending, 3 of 12 waiting");
    assert.deepEqual(readFileSync(runs, "utf8").trimEnd().split("\n"), [
      `--quick --base ${base} within 900 config none`,
      `--quick --base ${base} within 900 config none`,
      `--quick --base ${base} within 900 config none`,
      `--quick --base ${head} within 900 config none`,
      `--quick --base ${parent} within 900 config none`,
    ]);
    const submit = (sha, from) =>
      `submit --owner O2 --name quick-check-${sha.slice(0, 10)} --checkout ${from} --patch-from-commit ${sha} ` +
      "--no-build check-changed --quick reads no dist/ -- bash -c " +
      `cd "$SX_CHECKOUT" && node tools/check-changed.mjs --quick --base ${from}`;
    const wait = "wait 12182000000abc --max 14m";
    assert.deepEqual(readFileSync(calls, "utf8").trimEnd().split("\n"), [
      submit(changed, base),
      wait,
      wait,
      wait,
      wait,
      submit(changed, base),
      wait,
      wait,
      submit(child, parent),
      wait,
      submit(both, changed),
      wait,
    ]);
    assert.equal(
      said[0],
      "waits for its quick check, queue job 12182000000abc, pending, 3 of 12 waiting, at most 14 min",
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a merge head's quick check runs as a queue job of NAME's on the forge's commit, its pass recorded, and push refuses one the forge has not, naming the draft, push and ready that check it (#6971)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const gitEnv = gitIsolated(process.env);
    const git = (...args) =>
      execFileSync("git", args, {
        cwd: join(folder, "work"),
        env: gitEnv,
        encoding: "utf8",
      }).trim();
    execFileSync("git", ["init", "-q", "-b", "main", join(folder, "work")], { env: gitEnv });
    git("remote", "add", "origin", ".");
    const commit = (message) => (
      git("commit", "-q", "--allow-empty", "-m", message),
      git("rev-parse", "HEAD")
    );
    // (the approved head, then main's next commit merged into it, as a landing step does)
    const branched = commit("main");
    git("switch", "-q", "-c", "topic");
    const approved = commit("approved");
    git("switch", "-q", "main");
    const main = commit("main moved");
    git("switch", "-q", "topic");
    git("merge", "-q", "--no-edit", "main");
    const merged = git("rev-parse", "HEAD");
    // (a stand-in sx-job: it keeps its arguments, a line a call, and exits SUBMIT_STATUS or WAIT_STATUS; its submit's
    // estimate comes on standard error after the id, as sx-job's may; its status has a job stopped by hand)
    const calls = join(folder, "calls");
    const queue = join(folder, "sx-job");
    writeFileSync(
      queue,
      `#!/bin/sh\n[ "$1" != status ] || { echo '[{"state": "failed", "exit": 1}]'; exit; }\nprintf '%s\\n' "$*" >> '${calls}'\n` +
        'case "$1" in submit) echo 12161700000aaa; sleep 0.1; echo "sx-job submit: about 3 min" >&2; exit "${SUBMIT_STATUS:-0}" ;;\n' +
        '*) echo "sx-job wait: ended"; exit "${WAIT_STATUS:-0}" ;; esac\n',
    );
    chmodSync(queue, 0o755);
    const check = (variables = {}) =>
      quickCheckOf({
        sha: merged,
        base: main,
        owner: "O2",
        cwd: join(folder, "work"),
        env: { ...gitEnv, SX_JOB: queue, ...variables },
        minutes: 15,
        now: () => 0,
      });
    const refused = await check({ SUBMIT_STATUS: "1" });
    const failed = await check({ WAIT_STATUS: "1" });
    const passed = await check();
    const again = await check({ WAIT_STATUS: "1" });
    assert.deepEqual([refused.status, failed.status, passed.status, again.status], [2, 1, 0, 0]);
    assert.match(refused.said, /sx-job submit refused \(above\)\n$/u);
    const submit =
      `submit --owner O2 --name quick-check-${merged.slice(0, 10)} --checkout ${merged} -- bash -c ` +
      `cd "$SX_CHECKOUT" && node tools/check-changed.mjs --quick --base ${main}`;
    const wait = "wait 12161700000aaa --max 15m";
    assert.deepEqual(readFileSync(calls, "utf8").trimEnd().split("\n"), [
      submit,
      submit,
      wait,
      submit,
      wait,
    ]);
    // push of that head to a ready pull request whose head is the approved one: refused before any check or turn
    const forge = fakeForge({
      pulls: [
        { number: 9, title: "Say a", head: { ref: "topic", sha: approved }, merge_base: branched },
      ],
    });
    const { env } = fakeTurn(folder);
    const pushed = await pullRequest(["push", "#9", "--by", "O2", "--force-with-lease"], {
      forge,
      env,
      cwd: join(folder, "work"),
    });
    assert.equal(pushed.status, 2);
    assert.deepEqual(pushed.checked, []);
    assert.match(
      pushed.stderr,
      /: make #9 a draft, push, then ready:\n {2}node tools\/issues\/pull-request\.mjs edit '#9' --title 'WIP: Say a'\n {2}node tools\/issues\/pull-request\.mjs push '#9' --by O2 --force-with-lease\n {2}node tools\/issues\/pull-request\.mjs ready '#9' --by O2\n$/u,
    );
    assert.deepEqual(forge.state.writes, []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a wait exits with ci-wait.py's status where it released the turn, else 1 saying the turn is still held, and one that cannot run refuses before any write", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env, hold, waits } = fakeTurn(folder);
    hold("O2");
    const forge = fakeForge({
      pulls: [{ number: 9, title: "Say a", body: "Rounds: 1", head: { sha: "9".repeat(40) } }],
    });
    const rerun = (status, variables = {}) =>
      pullRequest(["rerun", "#9", "--by", "O2"], {
        forge,
        env: { ...env, CI_WAIT_STATUS: String(status), ...variables },
      });
    const running = await rerun(3);
    assert.equal(running.status, 3, running.stderr);
    assert.doesNotMatch(running.stdout, /what failed/u);
    hold("O2");
    const red = await rerun(1);
    assert.equal(red.status, 1, red.stderr);
    assert.equal(red.stderr + running.stderr, "");
    assert.match(red.stdout, /\nwhat failed: node tools\/issues\/ci-failures\.mjs '#9'\n$/u);
    hold("O2");
    const failed = await rerun(4);
    hold("O2");
    const kept = await rerun(0, { TURN_STUCK: "1" });
    assert.deepEqual([failed.status, kept.status], [1, 1]);
    assert.match(failed.stderr, /^ci-wait\.py exited 4: the turn stays O2's; .* release O2\n$/u);
    assert.match(
      kept.stderr,
      /^ci-wait\.py ended \(0\) and turn\.sh did not release the turn \(turn\.sh: cannot read main's sha; nothing written\): the turn stays O2's/u,
    );
    assert.doesNotMatch(failed.stdout + kept.stdout, /what failed/u);
    // (cancelled, exit 5, by a newer head)
    hold("O4");
    const before = waits().length;
    const cancelled = await rerun(5);
    assert.equal(cancelled.status, 1);
    assert.match(
      cancelled.stderr,
      /^ci-wait\.py exited 5: the turn stays O2#9's; .* release 'O2#9'\n$/u,
    );
    assert.equal(waits().length, before + 1);
    assert.match(readFileSync(env.TURN_FILE, "utf8"), /^holder=O2#9 /u);
    hold("O4");
    chmodSync(join(folder, "ci-wait.py"), 0o644);
    const writes = forge.state.writes.length;
    const refused = await rerun(0);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /cannot wait for its check: .*ci-wait\.py: EACCES/u);
    assert.equal(forge.state.writes.length, writes);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("ready and rerun read a pull request's own files from git, from its merge base, a move by both paths, note a count over their limit and go on, and leave an integration pull request's count to its changes", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const gitEnv = gitIsolated(process.env);
    const git = (cwd, ...args) =>
      execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
    const work = join(folder, "work");
    git(folder, "init", "-q", "--bare", "-b", "main", join(folder, "forge.git"));
    git(folder, "init", "-q", "-b", "main", work);
    git(work, "remote", "add", "origin", join(folder, "forge.git"));
    const put = (path, from) => {
      if (from !== undefined) git(work, "mv", from, path);
      else {
        mkdirSync(join(work, path, ".."), { recursive: true });
        writeFileSync(join(work, path), `${path}\n`);
        git(work, "add", path);
      }
      git(work, "commit", "-q", "-m", path);
      return git(work, "rev-parse", "HEAD");
    };
    const start = put("src/a.ts");
    const tool = put("tools/x.mjs");
    git(work, "switch", "-q", "--detach", start);
    mkdirSync(join(work, "tools"));
    const moved = put("tools/a.mjs", "src/a.ts");
    // (main moves on with a source change of its own; an integration branch is built on its tip)
    git(work, "switch", "-q", "-C", "main", start);
    const main = put("src/b.ts");
    const batch = put("docs/x.md");
    git(
      work,
      "push",
      "-q",
      "origin",
      `${main}:refs/heads/main`,
      `${tool}:refs/heads/a`,
      `${moved}:refs/heads/b`,
    );
    git(work, "push", "-q", "origin", `${batch}:refs/heads/integration/tooling-9`);
    const checkout = join(folder, "checkout");
    git(folder, "clone", "-q", join(folder, "forge.git"), checkout);
    const pull = (number, title, ref, sha, body) => ({
      number,
      title,
      body,
      base: { ref: "main", sha: main },
      head: { ref, sha },
    });
    const forge = fakeForge({
      pulls: [
        pull(20, "WIP: A tool", "a", tool, "Rounds: 2"),
        pull(21, "WIP: A move", "b", moved, "Rounds: 2"),
        pull(22, "Land a batch", "integration/tooling-9", batch, "Rounds: 3"),
      ],
    });
    const { env, hold } = fakeTurn(folder);
    hold("O2");
    const command = async (...argv) => {
      const stdout = output();
      const stderr = output();
      const status = await run({
        argv: [...argv, "--by", "O2"],
        env: { ...gitEnv, ...FORGE_ENV, ...env },
        fetch: forge.fetch,
        stdout,
        stderr,
        readText: () => BODY,
        cwd: checkout,
        quickCheck: async () => PASSED,
        started: () => Date.now(),
      });
      const notice = stdout.text.split("\n").find((line) => line.startsWith("notice: ")) ?? "";
      return [status, stderr.text.split("\n")[0], notice];
    };
    assert.deepEqual(await command("ready", "#20"), [
      0,
      "",
      "notice: #20: Rounds: 2 is over its files' limit: a tool for agents gets 1 review round (the tooling route; " +
        "owner, 2026-11-30). An after-the-fact report: the landing names it (owner, 2026-12-04).",
    ]);
    hold("O2");
    assert.deepEqual(await command("ready", "#21"), [0, "", ""]);
    hold("O2");
    assert.deepEqual(await command("rerun", "#22"), [0, "", ""]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("retarget changes a ready pull request's base to a branch the forge has, in one write, without the CI turn", async () => {
  const forge = fakeForge({
    pulls: [
      { number: 9, title: "Say a", base: { ref: "feat/parent" } },
      { number: 10, title: "WIP: Say b", base: { ref: "feat/parent" } },
    ],
    branches: ["main", "feat/parent"],
  });
  // (a read of the turn would fail: there is no turn.sh there)
  const env = { FORGEJO_TURN: "/nonexistent/turn.sh" };
  const retarget = (number, ...rest) =>
    pullRequest(["retarget", `#${number}`, "--base", ...rest], { forge, env });
  const refused = [
    await retarget(9, "feat/parent"),
    await retarget(10, "gone"),
    await retarget(9, "main", "--by", "O2"),
  ];
  assert.deepEqual(
    refused.map(({ status }) => status),
    [2, 2, 2],
  );
  assert.match(refused[1].stderr, /no branch gone/u);
  assert.match(refused[2].stderr, /retarget takes no --by/u);
  assert.deepEqual(forge.state.writes, []);
  const moved = await retarget(9, "main");
  assert.equal(moved.status, 0, moved.stderr);
  assert.deepEqual(forge.state.writes, [
    { method: "PATCH", path: "/pulls/9", body: { base: "main" } },
  ]);
});

test("push says how many items of the reading list have no answer, where to read them, and refuses nothing; an older pull request's are not counted (#9676)", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const work = join(folder, "work");
  const env = gitIsolated(process.env);
  const git = (...args) => execFileSync("git", args, { cwd: work, env, encoding: "utf8" }).trim();
  mkdirSync(join(work, "tools"), { recursive: true });
  git("init", "-q", "-b", "tools/a");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const forge = fakeForge({
    pulls: [
      [9, "main"],
      [1_000_000, "main"],
      [1_000_001, "tools/lower"],
    ].map(([number, ref]) => ({
      number,
      title: "WIP: Say a",
      base: { ref },
      head: { ref: "tools/a", sha: git("rev-parse", "HEAD") },
    })),
  });
  const push = async (number) => {
    const args = ["push", `#${number}`, "--by", "O2"];
    const options = { forge, cwd: work, env: { ...process.env, FORGE_GIT: "true" } };
    const { status, stdout } = await pullRequest(args, options);
    assert.equal(status, 0);
    return stdout;
  };
  const done = "#1000000 pushed to tools/a\n";
  const list = "node tools/review-list.mjs --base origin";
  assert.equal(
    await push(1_000_000),
    `reading list: not counted; for the reason: ${list}/main\n${done}`,
  );
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  assert.equal(await push(1_000_000), done);
  writeFileSync(join(work, "tools/a.mjs"), `function f(a) {\n${"  if (a) a();\n".repeat(19)}}\n`);
  git("add", "-A");
  git("commit", "-q", "-m", "grow");
  assert.equal(await push(1_000_000), `reading list: 1 without an answer: ${list}/main\n${done}`);
  // (stacked on a branch that holds that function, and both with a later commit of main: none is its own)
  env.GIT_COMMITTER_DATE = "2099-01-01T00:00:00Z";
  const main = git("commit-tree", "-p", "HEAD~1", "-m", "main", "HEAD~1^{tree}");
  const lower = git("commit-tree", "-p", "HEAD", "-p", main, "-m", "lower", "HEAD^{tree}");
  git("update-ref", "refs/remotes/origin/main", main);
  git("update-ref", "refs/remotes/origin/tools/lower", lower);
  git("merge", "-q", "--no-edit", main);
  assert.equal(await push(1_000_001), "#1000001 pushed to tools/a\n");
  assert.equal(await push(9), "#9 pushed to tools/a\n");
});

test("push sends HEAD to a ready pull request's branch only while the caller holds the CI turn and waits for its check, and to a draft's at any time", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env, hold, waits, calls } = fakeTurn(folder);
    const gitEnv = gitIsolated(process.env);
    const work = join(folder, "work");
    execFileSync("git", ["init", "-q", work], { env: gitEnv });
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: work, env: gitEnv });
    const pushed = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: work,
      encoding: "utf8",
    }).trim();
    // (a stand-in forge-git that keeps its arguments, one push a line)
    const pushes = join(folder, "pushes");
    const forgeGit = join(folder, "forge-git");
    writeFileSync(forgeGit, `#!/bin/sh\necho "$*" >> '${pushes}'\n`);
    chmodSync(forgeGit, 0o755);
    writeFileSync(pushes, "");
    // (the forge's head moves with each push to the branch)
    const head = (ref) => ({
      ref,
      get sha() {
        return readFileSync(pushes, "utf8").includes(`:refs/heads/${ref}\n`)
          ? pushed
          : "a".repeat(40);
      },
    });
    const forge = fakeForge({
      pulls: [
        { number: 9, title: "Say a", head: head("tools/a") },
        { number: 10, title: "WIP: Say b", head: head("tools/b") },
        { number: 11, title: "Say c", head: head("refs/pull/11/head") },
      ],
    });
    const push = (number, ...rest) => pushWith({}, number, ...rest);
    const pushWith = (options, number, ...rest) =>
      pullRequest(["push", `#${number}`, "--by", "O2", ...rest], {
        forge,
        env: { ...env, FORGE_GIT: forgeGit },
        cwd: work,
        ...options,
      });
    const onBranch = (name) =>
      execFileSync("git", ["branch", "-M", name], { cwd: work, env: gitEnv });
    onBranch("tools/a");
    hold("O4");
    // (not holding the turn: it checks HEAD, queues for the turn and goes on holding it)
    const notHeld = await push(9, "--force-with-lease");
    assert.deepEqual(
      [notHeld.checked, calls()],
      [[[pushed, 27]], ["wait O2#9 28", "release O2#9"]],
    );
    // (it says that it waits, and for how long at most, before it does)
    assert.ok(
      notHeld.stdout.startsWith(
        `#9 is ready, so this push waits: for the CI turn, then for the check on ${pushed.slice(0, 10)}, at most 55 min in all; run it in the background\n`,
      ),
      notHeld.stdout,
    );
    // a retarget while it checks and queues: HEAD passed against another base, so it pushes nothing
    hold("O4");
    const retargeted = await pushWith(
      {
        quick: () => {
          forge.state.pulls[0].base = { ref: "next", sha: "f".repeat(40) };
          return PASSED;
        },
      },
      9,
    );
    delete forge.state.pulls[0].base;
    assert.equal(retargeted.status, 3);
    assert.match(
      retargeted.stderr,
      /#9 unchanged: its head or base moved after the quick check \([0-9a-f]{40} against none, now [0-9a-f]{40} against f{40}; base main, now next\)/u,
    );
    hold("O4");
    onBranch("tools/b");
    const draft = await push(10);
    hold("O2");
    const gone = await push(11);
    onBranch("tools/a");
    const ready = await push(9, "--force-with-lease");
    assert.deepEqual(
      [notHeld, draft, gone, ready].map(({ status }) => status),
      [0, 0, 2, 0],
    );
    assert.deepEqual(readFileSync(pushes, "utf8").trimEnd().split("\n"), [
      `push -o turn=O2#9 --force-with-lease=refs/heads/tools/a:${"a".repeat(40)} origin ${pushed}:refs/heads/tools/a`,
      `push -o turn=O2 origin ${pushed}:refs/heads/tools/b`,
      `push -o turn=O2 --force-with-lease=refs/heads/tools/a:${pushed} origin ${pushed}:refs/heads/tools/a`,
    ]);
    assert.deepEqual(waits(), [`${pushed} 30`, `${pushed} 30`]);
    assert.doesNotMatch(draft.stdout, /waits/u);
    assert.deepEqual(forge.state.writes, []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("push of a rebased head names the accepted record's lines that the rebase brought back, and none once they are out (Q-773)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env } = fakeTurn(folder);
    const gitEnv = gitIsolated(process.env);
    const work = join(folder, "work");
    const record = "docs/specifications/type-inference-accepted-record";
    mkdirSync(join(work, record), { recursive: true });
    const git = (...args) =>
      execFileSync("git", args, { cwd: work, env: gitEnv, encoding: "utf8" }).trim();
    const commit = (...rows) => {
      writeFileSync(join(work, record, "README.md"), `| r4-7 |\n${rows.join("\n")}\n`);
      git("add", ".");
      git("commit", "-q", "-m", `Rows: ${rows.join()}`);
      return git("rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    writeFileSync(join(work, ".gitattributes"), `${record}/*.md merge=union\n`);
    const base = commit();
    git("switch", "-q", "-c", "feat/a");
    commit("| r4-9 old |");
    const old = commit("| r4-9 new |");
    git("switch", "-q", "main");
    commit("| r4-8 |");
    git("switch", "-q", "feat/a");
    git("rebase", "-q", "main");
    const pull = { number: 9, title: "WIP: Say a", head: { ref: "feat/a", sha: old } };
    const push = () =>
      pullRequest(["push", "#9", "--by", "O2", "--force-with-lease"], {
        forge: fakeForge({ pulls: [{ ...pull, merge_base: base }] }),
        env: { ...env, FORGE_GIT: "true" },
        cwd: work,
      });
    const rebased = await push();
    assert.equal(rebased.status, 0, rebased.stderr);
    assert.match(
      rebased.stdout,
      /^#9: the accepted record holds lines again that commits up to [0-9a-f]{10} had taken out: .+\n {2}\S+\/README\.md:3 \| r4-9 old \|\n#9 pushed/mu,
    );
    commit("| r4-8 |", "| r4-9 new |");
    assert.equal((await push()).stdout, "#9 pushed to feat/a\n");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("push refuses a HEAD on another branch than the pull request's, or a detached one that lacks its head or holds another open pull request's, naming both and the option that means it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env } = fakeTurn(folder);
    const gitEnv = gitIsolated(process.env);
    const work = join(folder, "work");
    execFileSync("git", ["init", "-q", "-b", "main", work], { env: gitEnv });
    const git = (...args) =>
      execFileSync("git", args, { cwd: work, env: gitEnv, encoding: "utf8" }).trim();
    const commit = (message) => (
      git("commit", "-q", "--allow-empty", "-m", message),
      git("rev-parse", "HEAD")
    );
    // (feat/b is stacked on feat/a: its head goes onto feat/a without force)
    const main = commit("main");
    git("switch", "-q", "-c", "feat/a");
    const a = commit("a");
    git("switch", "-q", "-c", "feat/b");
    const b = commit("b");
    const own = join(folder, "own");
    git("worktree", "add", "-q", own, "feat/a");
    const pushes = join(folder, "pushes");
    const forgeGit = join(folder, "forge-git");
    writeFileSync(forgeGit, `#!/bin/sh\nfor each; do :; done\necho "$each" >> '${pushes}'\n`);
    chmodSync(forgeGit, 0o755);
    const forge = fakeForge({
      pulls: [
        { number: 9, title: "WIP: Say a", head: { ref: "feat/a", sha: a } },
        { number: 10, title: "WIP: Say b", head: { ref: "feat/b", sha: b } },
      ],
    });
    const pushIn = async (variables, cwd, ...rest) => {
      writeFileSync(pushes, "");
      const { status, stderr } = await pullRequest(["push", "#9", "--by", "O2", ...rest], {
        forge,
        env: { ...env, FORGE_GIT: forgeGit, ...variables },
        cwd,
      });
      return [status, stderr, readFileSync(pushes, "utf8")];
    };
    const push = (...args) => pushIn({}, ...args);
    const refused = (why, given = "") => [
      2,
      `#9 unchanged: ${why}. Push from feat/a's checkout (${own}); where this HEAD is meant for #9:\n` +
        `  node tools/issues/pull-request.mjs push '#9' --by O2${given} --other-branch\n`,
      "",
    ];
    const pushed = (sha) => [0, "", `${sha}:refs/heads/feat/a\n`];
    assert.deepEqual(await push(work), refused("HEAD is on branch feat/b, not on feat/a"));
    assert.deepEqual(await push(work, "--other-branch"), pushed(b));
    // (another branch at feat/a's own head: the push changes nothing)
    git("switch", "-q", "-c", "same", a);
    assert.deepEqual(await push(work), pushed(a));
    git("switch", "-q", "feat/b");
    // (detached: the stacked change with a commit more, a repair on feat/a's head, and feat/a rebased)
    git("switch", "-q", "--detach");
    const more = commit("more");
    const detached = `HEAD ${more.slice(0, 10)} is detached and`;
    assert.deepEqual(await push(work), refused(`${detached} holds the head of #10, feat/b`));
    git("switch", "-q", "--detach", a);
    const repair = commit("repair");
    assert.deepEqual(await push(work), pushed(repair));
    git("switch", "-q", "--detach", main);
    const rebased = commit("a, rebased");
    assert.deepEqual(
      await push(work, "--force-with-lease"),
      refused(
        `HEAD ${rebased.slice(0, 10)} is detached and does not hold feat/a's head ${a.slice(0, 10)}`,
        " --force-with-lease",
      ),
    );
    assert.deepEqual(await push(work, "--force-with-lease", "--other-branch"), pushed(rebased));
    // (its own branch, whatever its history)
    execFileSync("git", ["reset", "-q", "--hard", rebased], { cwd: own, env: gitEnv });
    assert.deepEqual(await push(own, "--force-with-lease"), pushed(rebased));
    // (a shared checkout that another agent takes to feat/b's head once its branch is read)
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const bin = join(folder, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\n'${real}' "$@"; s=$?\n[ "$1" != symbolic-ref ] || '${real}' switch -q --detach ${b}\nexit $s\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const switching = { PATH: `${bin}:${process.env.PATH}` };
    assert.deepEqual(await pushIn(switching, own, "--force-with-lease"), pushed(rebased));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a push beside the caller's own running wait says which check it stands behind, goes up only once that wait has released the turn, and then waits for its own check; a head that fails the quick check leaves that wait its turn (#7713)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pull-request-"));
  try {
    const { env, hold, waits, calls } = fakeTurn(folder);
    const gitEnv = gitIsolated(process.env);
    const work = join(folder, "work");
    execFileSync("git", ["init", "-q", "-b", "tools/a", work], { env: gitEnv });
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "x"], { cwd: work, env: gitEnv });
    const next = execFileSync("git", ["rev-parse", "HEAD"], { cwd: work, encoding: "utf8" }).trim();
    const pushes = join(folder, "pushes");
    const forgeGit = join(folder, "forge-git");
    writeFileSync(forgeGit, `#!/bin/sh\necho "$*" >> '${pushes}'\n`);
    chmodSync(forgeGit, 0o755);
    const old = "a".repeat(40);
    // (the forge's head moves with the push)
    const head = {
      ref: "tools/a",
      get sha() {
        return existsSync(pushes) ? next : old;
      },
    };
    const forge = fakeForge({ pulls: [{ number: 9, title: "Say a", body: "Rounds: 1", head }] });
    const ended = join(folder, "ended");
    const run = (command, options = {}) =>
      pullRequest([command, "#9", "--by", "O2"], {
        forge,
        cwd: work,
        ...options,
        env: { ...env, FORGE_GIT: forgeGit, CI_WAIT_UNTIL: ended },
      });
    const until = async (done) => {
      for (let tries = 0; !done(); tries += 1) {
        assert.ok(tries < 1000, `not reached; turn.sh calls: ${calls().join(", ")}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    const holder = () => /^holder=(\S+) /u.exec(readFileSync(env.TURN_FILE, "utf8"))[1];
    // (a turn another command holds as NAME alone, this one not run by turn.sh, is neither used nor given back)
    for (const key of Object.keys(env)) if (key.startsWith("GIT_CONFIG_")) delete env[key];
    hold("O2");
    const beside = await run("push", { quick: { status: 1, said: "FAIL comments\n" } });
    assert.deepEqual([beside.status, calls(), holder()], [1, [], "O2"]);
    hold("O4");
    const wait = run("rerun");
    await until(() => waits().length === 1);
    const failing = await run("push", { quick: { status: 1, said: "FAIL comments\n" } });
    assert.equal(failing.status, 1, failing.stderr);
    assert.deepEqual([calls(), holder()], [["wait O2#9 28"], "O2#9"]);
    const push = run("push");
    await until(() => calls().length === 2);
    assert.deepEqual(
      [existsSync(pushes), calls().at(-1), holder()],
      [false, "wait O2#9 28", "O2#9"],
    );
    writeFileSync(ended, "");
    assert.equal((await wait).status, 0);
    const { status, stdout, stderr } = await push;
    assert.equal(status, 0, stderr);
    assert.ok(
      stdout.startsWith(
        `#9 is ready, so this push waits: for the check on aaaaaaaaaa, which your own running command waits for (O2#9 ` +
          `holds the CI turn), then for the check on ${next.slice(0, 10)}, at most 55 min in all; run it in the background\n`,
      ),
      stdout,
    );
    assert.equal(
      readFileSync(pushes, "utf8"),
      `push -o turn=O2#9 origin ${next}:refs/heads/tools/a\n`,
    );
    assert.deepEqual(waits(), [`${old} 30`, `${next} 30`]);
    assert.deepEqual([calls().slice(2), holder()], [["release O2#9", "release O2#9"], "none"]);
    hold("O2");
    assert.equal((await run("push")).status, 0);
    assert.deepEqual(calls().slice(4), ["wait O2#9 28", "release O2#9"]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the comment list gives each comment and review of the pull request by its number, oldest first", async () => {
  const user = { login: "wqaed401" };
  const forge = fakeForge({
    pulls: [{ number: 9, title: "WIP: Say a" }],
    comments: [
      {
        id: 31,
        on: 9,
        user,
        created_at: "2026-11-24T10:00:00Z",
        body: "Review round 1: approve\nmore",
      },
      { id: 32, on: 8, user, created_at: "2026-11-24T10:01:00Z", body: "elsewhere" },
      { id: 33, on: 9, user, created_at: "2026-11-24T12:00:00Z", body: "READY" },
    ],
    reviews: [
      { id: 5, on: 9, user, state: "APPROVED", submitted_at: "2026-11-24T11:00:00Z", body: "" },
      {
        id: 6,
        on: 9,
        user,
        state: "COMMENT",
        comments_count: 2,
        submitted_at: "2026-11-24T13:00:00Z",
        body: "x".repeat(120),
      },
    ],
    cap: 1,
  });
  const listed = await pullRequest(["comments", "9"], { forge });
  assert.equal(listed.status, 0, listed.stderr);
  const lines = listed.stdout.split("\n");
  const long = "review 6 COMMENT (2 inline) 2026-11-24T13:00:00Z wqaed401: ";
  assert.ok(lines[4].startsWith(`${long}xxx`) && lines[4].length < long.length + 120, lines[4]);
  assert.equal(
    [...lines.slice(0, 4), ...lines.slice(5)].join("\n"),
    [
      "#9 open: WIP: Say a",
      "comment 31 2026-11-24T10:00:00Z wqaed401: Review round 1: approve",
      "review 5 APPROVED 2026-11-24T11:00:00Z wqaed401: ",
      "comment 33 2026-11-24T12:00:00Z wqaed401: READY",
      `read one whole: node tools/issues/read-issue.mjs '#9' --id ID (a comment's number, or C in a review's "at #issuecomment-C")`,
      "",
    ].join("\n"),
  );
  assert.deepEqual(forge.state.writes, []);
});

/** A checkout whose origin holds, per `pulls` entry, a head that adds `files` and, with `from`, moves that file: the forge's pull requests of them. */
function touchable(t, pulls) {
  const root = mkdtempSync(join(tmpdir(), "touching-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [origin, work] = [join(root, "origin"), join(root, "work")];
  mkdirSync(origin);
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, env: gitIsolated(process.env), encoding: "utf8" }).trim();
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  const write = (path) => {
    mkdirSync(dirname(join(origin, path)), { recursive: true });
    writeFileSync(join(origin, path), `${path}\n`);
  };
  write("tools/old.mjs");
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "base");
  const base = git(origin, "rev-parse", "HEAD");
  // (before the heads are made, which it so lacks)
  git(root, "clone", "-q", origin, work);
  return {
    cwd: work,
    refs: () => git(work, "for-each-ref"),
    pulls: pulls.map(({ files, from, ref, ...pull }) => {
      git(origin, "checkout", "-q", "--detach", base);
      if (from !== undefined) {
        mkdirSync(dirname(join(origin, files[0])), { recursive: true });
        git(origin, "mv", from, files[0]);
      } else files.forEach(write);
      git(origin, "add", ".");
      git(origin, "commit", "-q", "--allow-empty", "-m", pull.title);
      const sha = git(origin, "rev-parse", "HEAD");
      git(origin, "update-ref", `refs/pull/${pull.number}/head`, sha);
      return { ...pull, merge_base: base, head: { ref, sha } };
    }),
  };
}

test("touching lists the open pull requests that change a listed file, under either name, or a file under a listed folder, or none; it fetches their heads into no ref (Q-795)", async (t) => {
  const { cwd, pulls, refs } = touchable(t, [
    { number: 8, title: "Say c", ref: "tools/c", files: ["tools/x.mjs", "tools/y/a\nb"] },
    {
      number: 5,
      title: "Say a",
      ref: "tools/a",
      files: ["docs/a.md", "tools/x.mjs", "tools/y/z.mjs"],
    },
    { number: 6, title: "Say b", ref: "tools/b", files: [] },
    { number: 7, title: "Say d", ref: "tools/d", files: ["tools/x.mjs"], state: "closed" },
    { number: 9, title: "Say e", ref: "tools/e", files: ["player/new.mjs"], from: "tools/old.mjs" },
  ]);
  const forge = fakeForge({ pulls, cap: 1 });
  const before = refs();
  const env = gitIsolated(process.env);
  for (const [paths, said] of [
    [
      ["tools/x.mjs", "tools/y/"],
      '#5 tools/a "Say a": tools/x.mjs, tools/y/z.mjs\n#8 tools/c "Say c": tools/x.mjs, tools/y/a\\nb\n',
    ],
    // (a folder written without its closing slash is the folder, #5057; a name that only begins a file's is not)
    [["tools/y"], '#5 tools/a "Say a": tools/y/z.mjs\n#8 tools/c "Say c": tools/y/a\\nb\n'],
    [["tools/old.mjs"], '#9 tools/e "Say e": tools/old.mjs\n'],
    [["player/"], '#9 tools/e "Say e": player/new.mjs\n'],
    [["docs/b.md", "tools/x"], "none\n"],
  ]) {
    const { status, stdout, stderr } = await pullRequest(["touching", ...paths], {
      forge,
      cwd,
      env,
    });
    assert.deepEqual([status, stderr, stdout], [0, "", said]);
  }
  assert.equal(refs(), before);
  assert.deepEqual(forge.state.writes, []);
  const { status, stdout } = await pullRequest(["touching", "tools"], {
    forge: fakeForge({ pulls: [] }),
    cwd,
    env,
  });
  assert.deepEqual([status, stdout], [0, "none\n"]);
});

test("touching exits 2 on a path that is not from the repository's root, and naming the request or git command that failed or the item it could not read", async (t) => {
  const { cwd, pulls } = touchable(t, [
    { number: 5, title: "Say a", ref: "tools/a", files: ["tools/x.mjs"] },
  ]);
  const env = gitIsolated(process.env);
  const answering = (status, data) => ({
    fetch: async () => new Response(JSON.stringify(data), { status }),
  });
  const absent = { ...pulls[0], head: { ref: "tools/a", sha: "a".repeat(40) } };
  for (const [forge, said] of [
    [
      answering(500, { message: "broken" }),
      /^GET \/pulls\?state=open&limit=10&page=\d: 500 broken\n$/u,
    ],
    // (Forgejo lists a pull request it fails to read as null)
    [
      answering(200, [null]),
      /^GET \/pulls\?state=open&limit=10&page=1: item 1 is malformed: null\n$/u,
    ],
    [fakeForge({ pulls: [absent] }), /^git fetch: .*a{40}/su],
  ]) {
    const { status, stdout, stderr } = await pullRequest(["touching", "tools/x.mjs"], {
      forge,
      cwd,
      env,
    });
    assert.deepEqual([status, stdout], [2, ""]);
    assert.match(stderr, said);
  }
  const refused = await pullRequest(["touching", "./tools/x.mjs"], { forge: fakeForge() });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /got "\.\/tools\/x\.mjs"/u);
});

/**
 * landed on `forge`, its clock moved by each sleep, `during(slept)` run before each; slept is the clock at the end.
 * `clock.at` may also be moved by a fetch of the test's own.
 */
async function landed(argv, forge, during = () => {}, clock = { at: 0 }) {
  const sleeps = [];
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv: ["landed", ...argv],
    env: FORGE_ENV,
    fetch: forge.fetch,
    stdout,
    stderr,
    readText: () => BODY,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.at += ms;
      during(clock.at);
    },
    now: () => clock.at,
  });
  return { status, stdout: stdout.text, stderr: stderr.text, sleeps, slept: clock.at };
}

test("landed waits until a pull request merges, or lands in an integration, or closes without landing", async () => {
  const merging = fakeForge({ pulls: [{ number: 1, title: "Say a" }] });
  const merged = await landed(["#1"], merging, (slept) => {
    if (slept >= 60_000)
      Object.assign(merging.state.pulls[0], {
        state: "closed",
        merged: true,
        merge_commit_sha: "c".repeat(40),
      });
  });
  assert.deepEqual(
    [merged.status, merged.stdout, merged.sleeps],
    [0, `#1 merged as ${"c".repeat(40)}\n`, [30_000, 30_000]],
  );

  const integrated = fakeForge({
    pulls: [
      { number: 2, title: "Say b", state: "closed" },
      { number: 9, title: "Integration", state: "closed", merged: true, commits: ["a".repeat(40)] },
      { number: 10, title: "Not merged", state: "closed", commits: ["b".repeat(40)] },
    ],
    comments: [
      // (with the paragraph land adds for a count over its files' limit)
      {
        id: 20000,
        on: 2,
        body: `Landed in #9 as ${"a".repeat(40)}\n\nRounds 2 over its files' limit 1: …`,
      },
      { id: 20001, on: 2, body: "A later remark" },
      { id: 20002, on: 2, body: `Landed in #9 as ${"f".repeat(40)}` },
    ],
  });
  const viaIntegration = await landed(["2"], integrated);
  assert.deepEqual(
    [viaIntegration.status, viaIntegration.stdout, viaIntegration.sleeps],
    [0, `#2 landed in #9 as ${"a".repeat(40)}\n`, []],
  );

  // (a "Landed in" comment counts only for a merged integration pull request that holds its commit)
  const closed = fakeForge({
    pulls: [
      { number: 3, title: "Say c", state: "closed" },
      { number: 10, title: "Not merged", state: "closed", commits: ["b".repeat(40)] },
      { number: 11, title: "Merged", state: "closed", merged: true, commits: ["d".repeat(40)] },
    ],
    comments: [
      { id: 20000, on: 3, body: `Landed in #10 as ${"b".repeat(40)}` },
      { id: 20001, on: 3, body: `Landed in #11 as ${"e".repeat(40)}` },
      { id: 20002, on: 3, body: `Landed in #12 as ${"e".repeat(40)}` },
    ],
  });
  const unlanded = await landed(["#3"], closed);
  assert.deepEqual(
    [unlanded.status, unlanded.stdout, unlanded.sleeps],
    [1, "#3 closed without landing\n", [30_000]],
  );

  // (ready and rerun close and reopen it: a close the next read finds reopened does not end the wait)
  const reopening = fakeForge({ pulls: [{ number: 4, title: "Say d", state: "closed" }] });
  const reopened = await landed(["#4"], reopening, (slept) => {
    if (slept >= 60_000)
      Object.assign(reopening.state.pulls[0], { merged: true, merge_commit_sha: "c".repeat(40) });
    else reopening.state.pulls[0].state = "open";
  });
  assert.deepEqual(
    [reopened.status, reopened.stdout, reopened.sleeps],
    [0, `#4 merged as ${"c".repeat(40)}\n`, [30_000, 30_000]],
  );
  // (a close its last read before --minutes found, with no read after it)
  const closing = fakeForge({ pulls: [{ number: 5, title: "Say e" }] });
  const closedLast = await landed(["#5", "--minutes", "1"], closing, () => {
    closing.state.pulls[0].state = "closed";
  });
  assert.deepEqual(
    [closedLast.status, closedLast.stdout, closedLast.sleeps],
    [1, "#5 closed without landing\n", [30_000, 30_000]],
  );
  // (the second closed answer ends it by count, not by the clock, which may be set back once between them)
  const clockBack = { at: 0 };
  let setBackOnce = true;
  const setBack = await landed(
    ["#3"],
    closed,
    () => {
      if (setBackOnce) clockBack.at = 0;
      setBackOnce = false;
    },
    clockBack,
  );
  assert.deepEqual([setBack.status, setBack.sleeps], [1, [30_000]]);
  // (an open read clears a pending close: a later close needs its own second read)
  const flapping = fakeForge({ pulls: [{ number: 6, title: "Say f", state: "closed" }] });
  const flapped = await landed(["#6"], flapping, (slept) => {
    flapping.state.pulls[0].state = slept === 30_000 ? "open" : "closed";
  });
  assert.deepEqual(
    [flapped.status, flapped.stdout, flapped.sleeps],
    [1, "#6 closed without landing\n", [30_000, 30_000, 30_000]],
  );
  // (at --minutes it exits by its last answer: open, then a closed read whose comments failed, is still open)
  const halfRead = fakeForge({ pulls: [{ number: 8, title: "Say h" }] });
  const halfClosed = await landed(
    ["#8", "--minutes", "1"],
    {
      ...halfRead,
      fetch: async (url, init) =>
        String(url).endsWith("/issues/8/comments")
          ? new Response("{}", { status: 502 })
          : halfRead.fetch(url, init),
    },
    () => {
      halfRead.state.pulls[0].state = "closed";
    },
  );
  assert.deepEqual(
    [halfClosed.status, halfClosed.stdout],
    [3, "#8 still open after 1 min: run the same command again\n"],
  );
  // (a failed read keeps it: close, a failed read at 30 s, close again; and with --minutes 1, close, a failed read)
  const failingAt = (forge, clock, at) => ({
    ...forge,
    fetch: async (url, init) =>
      clock.at === at ? new Response("{}", { status: 502 }) : forge.fetch(url, init),
  });
  for (const argv of [[], ["--minutes", "1"]]) {
    const clock = { at: 0 };
    const forge = fakeForge({ pulls: [{ number: 7, title: "Say g", state: "closed" }] });
    const kept = await landed(["#7", ...argv], failingAt(forge, clock, 30_000), () => {}, clock);
    assert.deepEqual(
      [kept.status, kept.stdout, kept.sleeps],
      [1, "#7 closed without landing\n", [30_000, 30_000]],
      argv.join(" "),
    );
  }
});

test("landed waits at most 55 minutes, by default too, and no --minutes makes it wait longer", async () => {
  const forge = fakeForge({ pulls: [{ number: 1, title: "Say a" }] });
  const step = await landed(["#1"], forge);
  assert.deepEqual(
    [step.status, step.stdout, step.slept],
    [3, "#1 still open after 55 min: run the same command again\n", 55 * 60_000],
  );
  assert.equal((await landed(["#1", "--minutes", "2"], forge)).slept, 2 * 60_000);
  for (const minutes of ["56", "0", "1.5", "-1", "55m"]) {
    const refused = await landed(["#1", `--minutes=${minutes}`], forge);
    assert.deepEqual([refused.status, refused.slept], [2, 0], minutes);
    assert.match(refused.stderr, /--minutes is a whole number from 1 to 55/u, minutes);
  }
});

test("landed rides out a forge that fails for under 5 minutes, and stops with 4 after 5", async () => {
  const forge = fakeForge({ pulls: [{ number: 1, title: "Say a" }] });
  let failing = true;
  const flaky = {
    ...forge,
    fetch: async (...args) =>
      failing ? new Response("{}", { status: 502 }) : forge.fetch(...args),
  };
  const recovered = await landed(["#1", "--minutes", "10"], flaky, (slept) => {
    if (slept >= 4 * 60_000) failing = false;
  });
  assert.equal(recovered.status, 3, recovered.stderr);
  failing = true;
  const down = await landed(["#1"], {
    ...forge,
    fetch: async () => new Response("{}", { status: 502 }),
  });
  assert.deepEqual([down.status, down.slept], [4, 5 * 60_000]);
  assert.match(down.stderr, /could not be read for 5 minutes/u);

  // the 5 minutes count from the start of the first failed read, however long it took
  const clock = { at: 0 };
  let first = true;
  const slowFirst = await landed(
    ["#1"],
    {
      ...forge,
      fetch: async () => {
        if (first) clock.at += 2 * 60_000;
        first = false;
        return new Response("{}", { status: 502 });
      },
    },
    () => {},
    clock,
  );
  assert.deepEqual([slowFirst.status, slowFirst.slept], [4, 5 * 60_000]);

  // a failed read of a closed pull request's comments is retried, not taken for a close without landing
  const closing = fakeForge({ pulls: [{ number: 4, title: "Say d", state: "closed" }] });
  let commentsFail = true;
  const retried = await landed(["#4"], {
    ...closing,
    fetch: async (url, init) =>
      commentsFail && String(url).endsWith("/issues/4/comments")
        ? ((commentsFail = false), new Response("{}", { status: 502 }))
        : closing.fetch(url, init),
  });
  // (then a close counts at the second read that finds it)
  assert.deepEqual([retried.status, retried.sleeps], [1, [30_000, 30_000]]);
});

test("landed cuts a read the forge is slow to answer at its bound, so it never waits past 55 minutes, and reads none at the bound itself", async () => {
  const forge = fakeForge({ pulls: [{ number: 1, title: "Say a" }] });
  const clock = { at: 0 };
  const began = performance.now();
  // (open at once; then, 100 ms before the bound, a forge that answers only when the read is cut off)
  const step = await landed(
    ["#1", "--minutes", "1"],
    {
      ...forge,
      fetch: (url, init) =>
        clock.at === 0
          ? forge.fetch(url, init)
          : new Promise((_, reject) =>
              // (cut off at the bound, so the clock stands there when the read fails)
              init.signal.addEventListener("abort", () => {
                clock.at = 60_000;
                reject(init.signal.reason);
              }),
            ),
    },
    (slept) => {
      if (slept === 30_000) clock.at = 60_000 - 100;
    },
    clock,
  );
  // (its first read answered: still open, not a forge fault)
  assert.deepEqual([step.status, step.slept], [3, 60_000]);
  assert.match(step.stdout, /#1 still open after 1 min/u);
  assert.ok(performance.now() - began < 5_000);

  // A read at the bound would have no time left to answer, as a real read is cut off there: none is made.
  const atBound = { at: 0 };
  const late = await landed(
    ["#1", "--minutes", "1"],
    {
      ...forge,
      fetch: (url, init) =>
        atBound.at >= 60_000
          ? Promise.reject(new DOMException("cut off at the bound", "TimeoutError"))
          : forge.fetch(url, init),
    },
    () => {},
    atBound,
  );
  assert.deepEqual(
    [late.status, late.stdout],
    [3, "#1 still open after 1 min: run the same command again\n"],
  );

  // A forge that never answers within the bound, under 5 minutes: 4.
  const never = await landed(["#1", "--minutes", "2"], {
    ...forge,
    fetch: async () => new Response("{}", { status: 502 }),
  });
  assert.deepEqual([never.status, never.slept], [4, 2 * 60_000]);
  assert.match(never.stderr, /could not be read to an answer in the 2 min/u);

  // Unread for its last 5 minutes: 4, not "still open", at the bound too.
  const lateClock = { at: 0 };
  const lateDown = await landed(
    ["#1"],
    {
      ...forge,
      fetch: async (url, init) =>
        lateClock.at >= 50 * 60_000 ? new Response("{}", { status: 502 }) : forge.fetch(url, init),
    },
    () => {},
    lateClock,
  );
  assert.deepEqual([lateDown.status, lateDown.slept], [4, 55 * 60_000]);
  assert.match(lateDown.stderr, /could not be read for 5 minutes/u);

  // A reply that is no pull request is no answer that it is open.
  const empty = await landed(["#1", "--minutes", "2"], {
    ...forge,
    fetch: async () => new Response("null", { status: 200 }),
  });
  assert.deepEqual([empty.status, empty.slept], [4, 2 * 60_000]);
  assert.match(empty.stderr, /did not answer with a pull request/u);
});
