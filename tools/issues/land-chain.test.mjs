import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { after, test } from "node:test";

import { inputKey } from "../player-pictures/approved.mjs";
import { pixelHash, writePng } from "../player-pictures/png.mjs";
import { BOUND_SECONDS, waitFor } from "../runner-test-support.mjs";
import { fakeCiWait, fakeForge, FORGE_ENV, output } from "./fake-forge.mjs";
import { run } from "./land-chain.mjs";

const TEMP = mkdtempSync(join(tmpdir(), "land-chain-"));
after(() => rmSync(TEMP, { recursive: true, force: true }));
// A stand-in queue: integration.mjs check's quick-checks job, job0001, ends at once with QUICK_EXIT (default 0) and
// QUICK_OUTPUT as its output; the wait for a landing's pictures job, pics0001, runs the script PICTURES_COME.
const QUEUE = join(TEMP, "sx-job");
writeFileSync(
  QUEUE,
  '#!/bin/sh\nd="$0.out"\ncase "$*" in\n  submit*" landing-screens-"*) echo pics0001 ;;\n' +
    '  submit*) mkdir -p "$d"; printf %s "$QUICK_OUTPUT" > "$d/stdout"; echo job0001 ;;\n' +
    '  "wait pics0001 "*) echo "$*" >> "$PICTURES_COME.waits"; exec sh "$PICTURES_COME" ;;\n' +
    '  status*) printf \'[{"id": "job0001", "state": "%s", "exit": %s, "result_dir": "%s"}]\\n\' "${QUICK_STATE:-done}" "${QUICK_EXIT:-0}" "$d" ;;\nesac\n',
);
chmodSync(QUEUE, 0o755);
const QUICK_FAILS = {
  QUICK_EXIT: "1",
  QUICK_OUTPUT: "FAIL comments\n  a.txt:1:1: a comment of 5 lines\n",
};

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Builder",
  GIT_AUTHOR_EMAIL: "builder@test",
  GIT_COMMITTER_NAME: "Coordinator",
  GIT_COMMITTER_EMAIL: "coordinator@test",
};
// A stand-in turn.sh: the turn's line in $TURN_FILE, its waiters in $TURN_FILE.waiting (one a line), each call's
// words in $TURN_FILE.calls; `wait` refuses a name that waits, as turn.sh does, once with $TURN_FILE.refuse whatever
// the waiters, with TURN_HOLD never takes the turn, with TURN_RUNS_OUT runs out of minutes (exit 3), and with
// TURN_MEANWHILE, a script, runs it before it takes the turn.
const FAKE_TURN = `#!/bin/sh
echo "$*" >> "$TURN_FILE.calls"
case "$1" in
  join) if grep -qx "$2" "$TURN_FILE.waiting" 2>/dev/null; then echo "turn.sh: $2 already waits" >&2; exit 2; fi
        echo "turn.sh: $2's place is kept until 00:00Z; turn.sh wait $2 takes it" ;;
  leave) ;;
  wait) if grep -qx "$2" "$TURN_FILE.waiting" 2>/dev/null || rm "$TURN_FILE.refuse" 2>/dev/null; then
          echo "turn.sh: $2 already waits" >&2; exit 2
        fi
        [ -z "$TURN_HOLD" ] || exec sleep 30
        [ -z "$TURN_RUNS_OUT" ] || { echo "turn.sh: after $3 min, still held" >&2; cat "$TURN_FILE"; exit 3; }
        [ -z "$TURN_MEANWHILE" ] || sh "$TURN_MEANWHILE" >&2
        echo "holder=$2 main=m written=1 by=$2" > "$TURN_FILE"; cat "$TURN_FILE" ;;
  set) echo "holder=$2 main=m written=2 by=$3" > "$TURN_FILE"; cat "$TURN_FILE" ;;
  release) grep -q "^holder=$2 " "$TURN_FILE" || exit 3
        echo "holder=none main=m written=2 by=$2" > "$TURN_FILE"; cat "$TURN_FILE" ;;
  *) cat "$TURN_FILE"
     [ ! -s "$TURN_FILE.waiting" ] || echo "waiting: $(paste -sd, "$TURN_FILE.waiting")" ;;
esac
`;
const CHECK = "CI / check (pull_request)";
const BRANCH = "integration/o4-1";
// The name the chain waits for and holds the turn under: its caller's, with the number BRANCH ends in (#7466).
const PLACE = "owner-assistant#1";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

/**
 * A forge with main and #101 (approved), a checkout, a one-change list of #101, a free turn and a stand-in ci-wait.py
 * beside turn.sh. `keyed`: main's baseline inputs list a.txt, which #101 changes. `start`: main's other files; `file`,
 * the one #101 changes.
 */
function setup({ keyed = false, start = {}, file = "a.txt" } = {}) {
  const root = mkdtempSync(join(TEMP, "case-"));
  const bare = join(root, "forge.git");
  const work = join(root, "work");
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  git(root, "init", "-q", "-b", "main", work);
  writeFileSync(join(work, "a.txt"), "a\n");
  for (const [path, text] of Object.entries(start)) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  }
  if (keyed) {
    mkdirSync(join(work, "tests/families"), { recursive: true });
    writeFileSync(join(work, "tests/families/baseline-inputs.txt"), "a.txt\n");
  }
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "Start");
  git(work, "push", "-q", bare, "main");
  const started = git(work, "rev-parse", "HEAD");
  git(work, "switch", "-q", "-c", "fix/a");
  writeFileSync(join(work, file), "a, said\n");
  git(work, "commit", "-q", "-am", "Say a");
  const change = git(work, "rev-parse", "HEAD");
  git(work, "push", "-q", bare, `${change}:refs/pull/101/head`);
  const checkout = join(root, "checkout");
  git(root, "clone", "-q", bare, checkout);
  const list = join(root, "list.json");
  const approval = "http://forge.test/owner/repo/pulls/101#issuecomment-500";
  writeFileSync(
    list,
    JSON.stringify({
      branch: BRANCH,
      title: "Land a",
      by: "Test model",
      // the coordinator's approval and landing order in one comment
      order: approval,
      changes: [{ pull: 101, head: change, approval }],
    }),
  );
  const turnFile = join(root, "TURN");
  writeFileSync(turnFile, "holder=none main=m written=0 by=O2\n");
  const turn = join(root, "turn.sh");
  writeFileSync(turn, FAKE_TURN);
  chmodSync(turn, 0o755);
  const waits = fakeCiWait(root);
  const forge = fakeForge({
    pulls: [
      {
        number: 101,
        title: "Say a",
        body: "Rounds: 1",
        merge_base: started,
        head: { ref: "fix/a", sha: change },
      },
    ],
    comments: [{ id: 500, on: 101, body: `Approved at ${change}` }],
    // the check land reads, green on every head: the stand-in ci-wait.py's exit says how the run ended
    statuses: new Proxy({}, { get: () => [{ context: CHECK, status: "success" }] }),
    headOf: (branch) => git(bare, "rev-parse", `refs/heads/${branch}`),
    mergeOf: (pull) => {
      const main = git(bare, "rev-parse", "refs/heads/main");
      const sha = git(
        bare,
        "commit-tree",
        `${pull.head.sha}^{tree}`,
        "-p",
        main,
        "-p",
        pull.head.sha,
        "-m",
        "Merge",
      );
      git(bare, "update-ref", "refs/heads/main", sha);
      return sha;
    },
  });
  const head = () => git(bare, "rev-parse", `refs/heads/${BRANCH}`);
  // the run of the head assemble pushes, with these jobs (no head before it)
  const runOfHead = (jobs) =>
    forge.state.runs.push({
      id: 7,
      get commit_sha() {
        return git(bare, "for-each-ref", "--format=%(objectname)", `refs/heads/${BRANCH}`);
      },
      jobs,
    });
  // #101 corrected after a red run: a new head, approved and listed
  const correct = () => {
    writeFileSync(join(work, "a.txt"), "a, said right\n");
    git(work, "commit", "-q", "-am", "Say a right");
    const sha = git(work, "rev-parse", "HEAD");
    git(work, "push", "-q", bare, `${sha}:refs/pull/101/head`);
    forge.state.pulls[0].head.sha = sha;
    forge.state.comments[0].body = `Approved at ${sha}`;
    const listed = JSON.parse(readFileSync(list, "utf8"));
    listed.changes[0].head = sha;
    writeFileSync(list, JSON.stringify(listed));
    return sha;
  };
  return { root, bare, checkout, list, turn, turnFile, waits, forge, head, runOfHead, correct };
}

/**
 * Runs the chain as owner-assistant; each poll for the turn moves the clock on and calls `onSleep`, and each read of
 * the clock moves it on by `tick` ms.
 */
async function chain(
  repo,
  {
    argv = [],
    env = {},
    signals = new EventEmitter(),
    onSleep,
    tick = 0,
    toolsCheckout = repo.checkout,
    // (the case's checkout has no install; pnpm-install.test.mjs tests the check itself)
    installCheck = () => null,
    install,
    // (when the command started, on the clock, which starts at 0)
    startedAt = 0,
    pid,
    pause = () => {},
  } = {},
) {
  let clock = 0;
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv: [repo.list, "--by", "owner-assistant", ...argv],
    env: {
      ...GIT_ENV,
      ...FORGE_ENV,
      FORGEJO_TURN: repo.turn,
      TURN_FILE: repo.turnFile,
      // the cleanup's places, in the case's folder; no clone there
      LANDING_CLONE: join(repo.root, "clone"),
      LANDING_LOG_DIR: join(repo.root, "state"),
      SX_JOB: QUEUE,
      ...env,
    },
    fetch: repo.forge.fetch,
    stdout,
    stderr,
    cwd: repo.checkout,
    readFile: (path) => readFileSync(path, "utf8"),
    writeFile: writeFileSync,
    signals,
    toolsCheckout,
    installCheck,
    install,
    pid,
    pause,
    now: () => (clock += tick),
    started: () => startedAt,
    sleep: async (ms) => {
      clock += ms;
      await onSleep?.();
    },
  });
  const calls = existsSync(`${repo.turnFile}.calls`)
    ? readFileSync(`${repo.turnFile}.calls`, "utf8").split("\n").filter(Boolean)
    : [];
  const last = stdout.text.trimEnd().split("\n").at(-1);
  return { status, stdout: stdout.text, stderr: stderr.text, calls, last };
}

const writes = (forge) => forge.state.writes.map(({ method, path }) => `${method} ${path}`);
const RELEASED = `turn: holder=none main=m written=2 by=${PLACE}`;
const COUNTERS =
  "the landing's counters are queue job job0001: sx-job wait job0001 --max 50m && " +
  `jq -c 'del(.sites)' ~/jobs/results/landing-check/landing-${BRANCH.replace("/", "-")}/job0001/stdout`;

test("a green check, a job whose runner was lost run again, lands the list under the turn, also after a first fetch of main that failed (#9680), land gives the turn back, and the last line names what the cleanup left", async () => {
  const repo = setup();
  // (a stand-in upload-pack that fails the first fetch)
  const uploadPack = join(repo.root, "upload-pack");
  writeFileSync(
    uploadPack,
    '#!/bin/sh\nif mkdir "$0.failed" 2>/dev/null; then exit 1; fi\nexec git upload-pack "$@"\n',
    { mode: 0o755 },
  );
  git(repo.checkout, "config", "remote.origin.uploadpack", uploadPack);
  let pauses = 0;
  // worktrees of land-chain runs, named though this checkout's tools/ are main's: one of a run that was killed (its
  // number no process has), one such whose land-chain still works in the folder, one someone locked, and one not locked
  const left = join(repo.root, ".land-chain-left");
  const [used, someones, unlocked] = [`${left}-used`, `${left}-someones`, `${left}-unlocked`];
  const locked = ["--lock", "--reason", "land-chain 99999999"];
  git(repo.checkout, "worktree", "add", "-q", ...locked, "--detach", left);
  git(repo.checkout, "worktree", "add", "-q", ...locked, "--detach", used);
  git(repo.checkout, "worktree", "add", "-q", "--lock", "--detach", someones);
  git(repo.checkout, "worktree", "add", "-q", "--detach", unlocked);
  const worker = spawn("sleep", ["600"], { cwd: used, stdio: "ignore" });
  // a busy turn, and another command waiting under the chain's name, whose wait ends at the chain's first poll
  writeFileSync(repo.turnFile, "holder=O4 main=m written=0 by=O4\n");
  const waiting = `${repo.turnFile}.waiting`;
  // (O2's line, and one of the chain's caller for another pull request, which is no wait of the chain's)
  writeFileSync(waiting, `O2\nowner-assistant#7\n${PLACE}\n`);
  const rerun =
    "ci-wait.py: CI / check-3 (pull_request) lost its runner (its runner was stopped): run again (1 of 2)";
  const result = await chain(repo, {
    env: { CI_WAIT_SAYS: rerun },
    pause: () => (pauses += 1),
    onSleep: () => rmSync(waiting, { force: true }),
  }).finally(() => worker.kill());
  for (const line of [
    `${left}: left by a killed run: git worktree unlock ${left} && git worktree remove ${left}\n`,
    `${used}: running (process ${worker.pid})\n`,
    `${someones}: locked by someone, left to them\n`,
    `${unlocked}: not locked, so kept by a failed install or an older land-chain's: once no run uses it, git worktree remove ${unlocked}\n`,
  ])
    assert.ok(
      result.stderr.includes(`land-chain: worktree of a land-chain run ${line}`),
      result.stderr,
    );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(pauses, 1);
  assert.match(
    result.stdout.split("\n")[0],
    /^land-chain: runs from .+\/checkout: its tools\/ are origin's main's \([0-9a-f]{10}\)$/u,
  );
  // (no place kept beside the other command's wait, which turn.sh refuses)
  assert.deepEqual(result.stdout.split("\n").slice(1, 3), [
    `land-chain: no place kept before the wait for the turn: turn.sh: ${PLACE} already waits`,
    `land-chain: ${PLACE} waits for the CI turn, at most 29 min: held by O4; waiting first: O2, owner-assistant#7; ` +
      `${PLACE} already waits in another command: it queues once that wait ends`,
  ]);
  assert.deepEqual(writes(repo.forge), [
    "POST /pulls",
    "POST /pulls/102/merge",
    "POST /issues/101/comments",
    "PATCH /pulls/101",
  ]);
  // one wait, after the other ended, in the whole minutes left; land's own release, and the chain's finds the line
  // changed and writes nothing
  assert.deepEqual(result.calls, [`join ${PLACE} 32`, `wait ${PLACE} 28`, `release ${PLACE}`]);
  const {
    merged,
    merge_commit_sha: merge,
    head,
  } = repo.forge.state.pulls.find((pull) => pull.number === 102);
  assert.equal(merged, true);
  // ci-wait.py on the pushed head within --ci-minutes, which leaves the turn to land-chain: no --release
  assert.deepEqual(repo.waits(), [`${head.sha} 30`]);
  assert.ok(result.stdout.includes(`${rerun}\n`), result.stdout);
  assert.equal(git(repo.bare, "for-each-ref", `refs/heads/${BRANCH}`), "", "cleaned up");
  const clone = join(repo.root, "clone");
  assert.equal(
    result.last,
    `land-chain: landed #102 at ${head.sha} as ${merge}; 1 left: no clone at ${clone} (LANDING_CLONE): ` +
      `its branches and worktrees not looked at; ${COUNTERS}; ${RELEASED}`,
  );
});

test("an adoption whose tree build outlasts sx-fill's limit ends 1, and the last line names the landed main without a complete baseline and the command that adopts it, also when the forge fails the reads after the merge (#5325)", async (t) => {
  const repo = setup({ keyed: true });
  const listed = JSON.parse(readFileSync(repo.list, "utf8"));
  listed.adopt = "replay-1-*";
  // (the campaign's job holds a head store, so the landing is one to adopt, #5958; the stand-in queue's one job)
  const store = join(`${QUEUE}.out`, "out", "head-store");
  mkdirSync(store, { recursive: true });
  t.after(() => rmSync(join(`${QUEUE}.out`, "out"), { recursive: true, force: true }));
  listed.changes[0].replayed = listed.changes[0].head;
  writeFileSync(repo.list, JSON.stringify(listed));
  // sx-fill as at #5318's landing: the adopt's tree build ran out of time, and the baseline stays incomplete
  const sxFill = join(repo.root, "sx-fill");
  writeFileSync(
    sxFill,
    '#!/bin/sh\ncase "$1" in\n  baseline-status|adopt) exit 1 ;;\nesac\nexit 2\n',
  );
  chmodSync(sxFill, 0o755);
  // after the merge, the forge answers neither cleanup's list of open pull requests nor land-chain's read of #102
  const { fetch } = repo.forge;
  let merged = false;
  repo.forge.fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (merged && (searchParams.get("state") === "open" || pathname.endsWith("/pulls/102")))
      return new Response("unavailable", { status: 503 });
    const response = await fetch(url, init);
    merged ||= pathname.endsWith("/pulls/102/merge");
    return response;
  };
  const result = await chain(repo, { env: { SX_FILL: sxFill } });
  const { merge_commit_sha: merge, head } = repo.forge.state.pulls.find(
    (pull) => pull.number === 102,
  );
  const absent = `no complete baseline of the landed main ${merge}: run ${sxFill} adopt --campaign 'replay-1-*'`;
  assert.equal(result.status, 1, result.stderr);
  assert.ok(
    result.stdout.includes(
      `failed: the landing moves main's baseline key (1 file); the adoption left the baseline of ${merge.slice(0, 10)} incomplete`,
    ),
    result.stdout,
  );
  assert.ok(result.stdout.includes(`, 2 failed; ${absent}\n`), result.stdout);
  assert.equal(
    result.last,
    `land-chain: failed (above) at #102 at ${head.sha}; ${absent}; ${RELEASED}`,
  );
});

test("a test's real failure releases the turn and prints the failed job's log up to its failed step", async () => {
  const repo = setup();
  const log = [
    "2026-11-22T13:01:58.8070324Z ✖ failing tests:",
    "2026-11-22T13:01:58.8070601Z   AssertionError [ERR_ASSERTION]: forward",
    "2026-11-22T13:01:58.8338467Z ⚙️ [runner]: RUN exit status 1",
    "2026-11-22T13:01:59.0000000Z ⭐ Run Post Check out repository",
  ].join("\n");
  repo.runOfHead([
    { id: 70, name: "classify", status: "success", log: "" },
    { id: 72, name: "check-2", status: "failure", log },
    { id: 74, name: "check", status: "failure", log: "" },
  ]);
  const result = await chain(repo, { env: { CI_WAIT_STATUS: "1" } });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(writes(repo.forge), ["POST /pulls"]);
  assert.deepEqual(result.calls.at(-1), `release ${PLACE}`);
  assert.match(
    result.stdout,
    /job check-2 \(72\) failed:\n✖ failing tests:\n {2}AssertionError \[ERR_ASSERTION\]: forward\n⚙️ \[runner\]: RUN exit status 1\nland-chain: /u,
  );
  assert.equal(result.last, `land-chain: ${CHECK} failed on #102 at ${repo.head()}; ${RELEASED}`);
});

test("after a red run, cancelled, the list run again with its change corrected runs CI through the same pull request and lands", async () => {
  const repo = setup();
  // a fork's open pull request from a branch of the list's name, older: never the list's
  repo.forge.state.pulls.push({
    number: 99,
    state: "open",
    labels: [],
    base: { ref: "main", repo_id: 1 },
    merge_base: repo.forge.state.pulls[0].merge_base,
    head: { ref: BRANCH, sha: repo.forge.state.pulls[0].head.sha, repo_id: 2 },
  });
  // (ci-wait.py's exit 5: every check that did not pass was cancelled)
  const red = await chain(repo, { env: { CI_WAIT_STATUS: "5" } });
  assert.equal(red.status, 1, red.stderr);
  assert.equal(red.last, `land-chain: ${CHECK} failed on #102 at ${repo.head()}; ${RELEASED}`);
  const corrected = repo.correct();
  // main moves on meanwhile
  writeFileSync(join(repo.checkout, "c.txt"), "c\n");
  git(repo.checkout, "add", "c.txt");
  git(repo.checkout, "commit", "-q", "-m", "Elsewhere");
  git(repo.checkout, "push", "-q", "origin", "main");
  const green = await chain(repo);
  assert.equal(green.status, 0, green.stderr);
  assert.deepEqual(writes(repo.forge), [
    "POST /pulls",
    "PATCH /pulls/102",
    "POST /pulls/102/merge",
    "POST /issues/101/comments",
    "PATCH /pulls/101",
  ]);
  assert.match(repo.forge.state.writes[1].body.body, new RegExp(`, head \`${corrected}\`, `, "u"));
  assert.deepEqual(
    ["a.txt", "c.txt"].map((file) => git(repo.bare, "show", `main:${file}`)),
    ["a, said right", "c"],
  );
});

test("--fill-after lands a list that moves the baseline key without a landing replay, which is refused without it, names the command that fills the baseline, and does not go with an adopt campaign", async () => {
  const repo = setup({ keyed: true });
  const sxFill = join(repo.root, "sx-fill");
  writeFileSync(sxFill, "#!/bin/sh\nexit 1\n");
  chmodSync(sxFill, 0o755);
  const env = { SX_FILL: sxFill };
  const refused = await chain(repo, { env });
  assert.equal(refused.status, 2);
  assert.match(refused.stdout, /^ {2}baseline key: moves from main's, and no "replayed" of LIST/mu);
  const listed = JSON.parse(readFileSync(repo.list, "utf8"));
  writeFileSync(repo.list, JSON.stringify({ ...listed, adopt: "replay-1-*" }));
  const both = await chain(repo, { env, argv: ["--fill-after"] });
  assert.equal(both.status, 2);
  assert.match(both.stderr, /^--fill-after is for a landing without a landing replay/mu);
  writeFileSync(repo.list, JSON.stringify(listed));
  const landed = await chain(repo, { env, argv: ["--fill-after"] });
  assert.equal(landed.status, 0, `${landed.stdout}${landed.stderr}`);
  const merge = repo.forge.state.pulls.find(({ number }) => number === 102).merge_commit_sha;
  assert.ok(landed.last.includes(`sx-fill want ${merge} fills its baseline`), landed.last);
});

test("a list refused before the turn leaves the turn alone, and one its check fails drops the place it kept meanwhile", async () => {
  const repo = setup();
  repo.forge.state.comments[0].body = "Approved";
  const result = await chain(repo);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /#101: the approval does not name the head/u);
  assert.deepEqual([writes(repo.forge), result.calls], [[], []]);
  assert.match(
    result.last,
    /^land-chain: refused \(above\) before taking the turn; turn: holder=none /u,
  );
  // approved, a change whose landing commit fails a quick check is refused there too, with check's lines
  repo.forge.state.comments[0].body = `Approved at ${repo.forge.state.pulls[0].head.sha}`;
  const failed = await chain(repo, { env: QUICK_FAILS });
  assert.equal(failed.status, 2, failed.stderr);
  assert.ok(
    failed.stdout.includes(
      "  quick checks: failed (queue job job0001): comments\n    FAIL comments\n" +
        "      a.txt:1:1: a comment of 5 lines\n",
    ),
    failed.stdout,
  );
  assert.deepEqual(
    [writes(repo.forge), failed.calls],
    [[], [`join ${PLACE} 32`, `leave ${PLACE}`]],
  );
  assert.match(
    failed.last,
    /^land-chain: refused \(above\) before taking the turn; turn: holder=none /u,
  );
  // where only its queue job has not ended, the place is kept for the run that goes on from there
  const waits = await chain(repo, { env: { QUICK_STATE: "running", QUICK_EXIT: "null" } });
  assert.deepEqual(
    [waits.status, waits.calls.slice(failed.calls.length)],
    [3, [`join ${PLACE} 32`]],
  );
  assert.match(
    waits.last,
    /^land-chain: check's queue jobs have not all ended \(above\), and nothing else fails: run it again in a new command, with the same LIST, .+; turn: holder=none /u,
  );
});

const SCREEN = "tools/player-pictures/approved/start-page.tsv";

/**
 * A case whose #101 changes the Playroom, its pictures taken as main stands. Main moves in the Playroom while the chain
 * waits for the turn (`env`), so that what lands has none; `comes` gives the script the wait for the queue's job runs,
 * in which `takes` puts the pictures there. `waits()`: each such wait's words.
 */
function unpictured(comes) {
  const picture = { width: 1, height: 1, rgba: Buffer.from([10, 10, 10, 255]) };
  const hash = pixelHash(picture);
  const repo = setup({
    start: { "player/x.css": "x\n", [SCREEN]: `360x667\t${hash}\thttp://approved/1\n` },
    file: "player/x.css",
  });
  const store = join(repo.root, "screens");
  const coming = join(repo.root, "coming");
  for (const folder of [coming, join(store, "results"), join(store, "pictures")])
    mkdirSync(folder, { recursive: true });
  writeFileSync(join(store, "pictures", `${hash}.png`), writePng(picture));
  const work = join(repo.root, "work");
  const taken = (folder, rev) => {
    const inputs = inputKey(
      (args) => execFileSync("git", args, { cwd: work, encoding: "utf8" }),
      rev,
    );
    const main = git(work, "rev-parse", "main");
    const pictures = { "start-page-360x667": hash };
    const page = "http://pictures.test/runs/job1/";
    writeFileSync(
      join(folder, `${inputs}.json`),
      JSON.stringify({ job: "job1", inputs, main, page, pictures, missing: [] }),
    );
  };
  taken(join(store, "results"), "fix/a");
  git(work, "switch", "-q", "main");
  writeFileSync(join(work, "player/y.css"), "y\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "Move main in the Playroom");
  taken(coming, git(work, "merge-tree", "--write-tree", "main", "fix/a"));
  const moves = join(repo.root, "moves.sh");
  writeFileSync(moves, `git -C '${work}' push -q '${repo.bare}' main\n`);
  const script = join(repo.root, "comes.sh");
  writeFileSync(script, comes({ takes: `cp '${coming}'/*.json '${store}/results'`, script }));
  return {
    ...repo,
    script,
    waits: () => readFileSync(`${script}.waits`, "utf8").split("\n").filter(Boolean),
    ciWaits: repo.waits,
    env: {
      SCREENS_STORE: store,
      SCREENS_URL: "http://pictures.test",
      TURN_MEANWHILE: moves,
      PICTURES_COME: script,
    },
  };
}

test("main moved in the Playroom between check and the turn: the landing keeps its turn, waits for the pictures beside CI and lands", async () => {
  const repo = unpictured(({ takes }) => `${takes}\n`);
  const result = await chain(repo, { env: repo.env });
  assert.equal(result.status, 0, result.stderr);
  // (the command's 55 minutes less one for the turn's release: more than CI's 30)
  assert.deepEqual(repo.waits(), ["wait pics0001 --max 54m"]);
  assert.equal(repo.ciWaits().length, 1);
  assert.deepEqual(result.calls, [`join ${PLACE} 32`, `wait ${PLACE} 29`, `release ${PLACE}`]);
  assert.ok(writes(repo.forge).includes("POST /pulls/102/merge"));
});

test("pictures that do not end in the command's minutes after a green CI end as a CI not done in time: exit 3, the turn given back", async () => {
  const repo = unpictured(() => "echo 'pics0001 NOT ENDED after 54 min'\nexit 3\n");
  const result = await chain(repo, { env: repo.env });
  assert.equal(result.status, 3, result.stderr);
  assert.deepEqual(writes(repo.forge), ["POST /pulls"]);
  assert.equal(result.calls.at(-1), `release ${PLACE}`);
  assert.equal(
    result.last,
    `land-chain: ${CHECK} passed on #102 at ${repo.head()}, but the pictures of what lands did not end in the ` +
      "command's minutes; queue job pics0001 goes on: sx-job wait pics0001 in a new command, then land-chain again with " +
      `the same LIST; ${RELEASED}`,
  );
});

test("a red CI does not wait for the pictures", { timeout: BOUND_SECONDS * 1000 }, async () => {
  const repo = unpictured(
    ({ script }) =>
      `trap 'kill $!; echo stopped >> "${script}.waits"; exit 143' TERM\nsleep ${BOUND_SECONDS} > /dev/null 2>&1 &\n` +
      `: > '${script}.started'\nwait\n`,
  );
  const result = await chain(repo, {
    env: { ...repo.env, CI_WAIT_STATUS: "1", CI_WAIT_UNTIL: `${repo.script}.started` },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.last, `land-chain: ${CHECK} failed on #102 at ${repo.head()}; ${RELEASED}`);
  await waitFor("the pictures' wait to be stopped", () => repo.waits().at(-1) === "stopped");
});

// main's land-chain, a stand-in: prints where it runs, at which commit and with what, then ends with STUB_EXIT (0);
// with STUB_WAIT it writes that file and waits for SIGTERM, which ends it with 143.
const STUB = `import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
console.log("stub " + JSON.stringify({ cwd: process.cwd(), head, argv: process.argv.slice(2),
  fromMain: process.env.LAND_CHAIN_FROM_MAIN }));
if (process.env.STUB_WAIT) {
  process.on("SIGTERM", () => { console.log("land-chain: stub stopped by SIGTERM"); process.exit(143); });
  setInterval(() => {}, 1000);
  writeFileSync(process.env.STUB_WAIT, "");
} else {
  console.log("land-chain: stub landed");
  process.exitCode = Number(process.env.STUB_EXIT ?? 0);
}
`;

test("a checkout whose tools/ differs from main's lands from a fresh worktree of main's tip, removed at the end; a rerun after main moved lands from main's new tip", async () => {
  const repo = setup();
  // main moves on from another clone with its own land-chain; the checkout's branch changes tools/ too
  const other = join(repo.root, "other");
  git(repo.root, "clone", "-q", repo.bare, other);
  const moveMain = (text) => {
    mkdirSync(join(other, "tools/issues"), { recursive: true });
    writeFileSync(join(other, "tools/issues/land-chain.mjs"), `${STUB}// ${text}\n`);
    git(other, "add", ".");
    git(other, "commit", "-q", "-m", text);
    git(other, "push", "-q", "origin", "HEAD:main");
    return git(other, "rev-parse", "HEAD");
  };
  const first = moveMain("main's land-chain");
  mkdirSync(join(repo.checkout, "tools"), { recursive: true });
  writeFileSync(join(repo.checkout, "tools/mine.mjs"), "// the branch's\n");
  git(repo.checkout, "add", ".");
  git(repo.checkout, "commit", "-q", "-m", "Change a tool");
  const fresh = (dir) => dir.startsWith(join(repo.root, ".land-chain-"));
  const folders = () => readdirSync(repo.root).filter((entry) => entry.startsWith(".land-chain-"));
  const installs = [];
  const install = (where) => (installs.push(where), { status: 0, said: "" });
  const stub = (result) =>
    JSON.parse(
      result.stdout
        .split("\n")
        .find((line) => line.startsWith("stub "))
        .slice(5),
    );
  const trees = () =>
    git(repo.checkout, "worktree", "list", "--porcelain").match(/^worktree /gmu).length;
  const named = (result, dir, state) =>
    result.stderr.includes(`land-chain: worktree of a land-chain run ${dir}: ${state}`);
  const leftAsItIs = (result, dir) => result.stderr.includes(`land-chain: ${dir} left as it is:`);
  const folderOf = (result) => result.stdout.split("\n")[0].match(/ in (\S+)$/u)[1];
  const locks = () => git(repo.checkout, "worktree", "list", "--porcelain").match(/^locked.*$/gmu);

  const landed = await chain(repo, { install });
  assert.equal(landed.status, 0, landed.stderr);
  const dir = stub(landed).cwd;
  assert.equal(
    landed.stdout.split("\n")[0],
    `land-chain: runs from ${repo.checkout}, whose tools/ differs from origin's main: lands from a worktree of main ` +
      `${first.slice(0, 10)} in ${dir}`,
  );
  assert.ok(fresh(dir), dir);
  assert.deepEqual(stub(landed), {
    cwd: dir,
    head: first,
    argv: [repo.list, "--by", "owner-assistant", "--ci-minutes", "30", "--remote", "origin"],
    fromMain: "1",
  });
  assert.equal(landed.last, "land-chain: stub landed");
  assert.deepEqual([installs, writes(repo.forge), landed.calls], [[dir], [], []]);
  assert.deepEqual([folders(), trees()], [[], 1]);

  // an offline install that fails is refused, naming what to do, and keeps the worktree for it
  const failing = await chain(repo, {
    install: () => ({ status: 1, said: "ERR_PNPM_NO_OFFLINE_TARBALL\n" }),
  });
  assert.equal(failing.status, 2, failing.stderr);
  const kept = folderOf(failing);
  assert.ok(
    failing.last.startsWith(
      `land-chain: refused before taking the turn: pnpm install --offline in ${kept} failed: ` +
        "ERR_PNPM_NO_OFFLINE_TARBALL; where it names a package pnpm's store lacks, run pnpm install " +
        "--frozen-lockfile there with the network, which fills the store, then land-chain again; " +
        `${kept} is kept: remove it then with git worktree remove ${kept}; turn: `,
    ),
    failing.last,
  );
  assert.equal(locks(), null);
  // (as is the one whose install cannot start)
  const unstarted = await chain(repo, {
    install: () => {
      throw new Error("no pnpm");
    },
  });
  assert.deepEqual([unstarted.status, locks()], [1, null], unstarted.stderr);
  // and the one a post-checkout hook fails, after Git made it
  const hook = join(repo.checkout, ".git/hooks/post-checkout");
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\nexit 1\n");
  chmodSync(hook, 0o755);
  const hooked = await chain(repo, { install });
  rmSync(hook);
  assert.deepEqual([hooked.status, locks()], [1, null], hooked.stderr);
  for (const made of folders().filter((name) => name !== basename(kept)))
    git(repo.checkout, "worktree", "remove", join(repo.root, made));

  // main moves: the rerun, LIST given relative to the checkout, lands from a fresh worktree of main's new tip, and
  // names the kept one, which no run removes
  const second = moveMain("main's land-chain, moved");
  const rerun = await chain(
    { ...repo, list: relative(repo.checkout, repo.list) },
    { install, argv: ["--ci-minutes", "20", "--fill-after"] },
  );
  assert.equal(rerun.status, 0, rerun.stderr);
  const again = stub(rerun);
  assert.deepEqual(
    [fresh(again.cwd), again.cwd !== kept, again.head, again.argv],
    [
      true,
      true,
      second,
      [
        repo.list,
        "--by",
        "owner-assistant",
        "--fill-after",
        "--ci-minutes",
        "20",
        "--remote",
        "origin",
      ],
    ],
  );
  assert.deepEqual(
    [named(rerun, kept, "not locked"), existsSync(kept), existsSync(again.cwd)],
    [true, true, false],
  );
  git(repo.checkout, "worktree", "remove", kept);

  // while one run waits, a second lands from a fresh worktree of its own and names the first; the first, switched to a
  // branch during its run, is left at its end, and said
  const started = join(repo.root, "started");
  const signals = new EventEmitter();
  const stopping = chain(repo, { install, signals, env: { STUB_WAIT: started } });
  const ended = stopping.then(() => true);
  while (!existsSync(started))
    assert.ok(
      !(await Promise.race([ended, new Promise((done) => setTimeout(done, 20, false))])),
      "the waiting stand-in ended before it started",
    );
  const waiting = join(repo.root, folders()[0]);
  let red;
  try {
    // (a process of its own, as a second land-chain is)
    red = await chain(repo, { install, env: { STUB_EXIT: "1" }, pid: process.ppid });
    // (in use, it is refused to whoever takes it for a leftover)
    const taken = spawnSync("git", ["worktree", "remove", "--force", waiting], {
      cwd: repo.checkout,
      encoding: "utf8",
    });
    assert.notEqual(taken.status, 0);
    assert.match(taken.stderr, /lock reason: land-chain \d+/u);
    git(waiting, "switch", "-q", "-c", "live");
    writeFileSync(join(waiting, "live.txt"), "live\n");
  } finally {
    signals.emit("SIGTERM");
  }
  const stopped = await stopping;
  assert.deepEqual(
    [
      red.status,
      fresh(stub(red).cwd),
      stub(red).cwd !== waiting,
      named(red, waiting, `running (process ${process.pid})\n`),
      existsSync(stub(red).cwd),
    ],
    [1, true, true, true, false],
  );
  assert.deepEqual(
    [
      stopped.status,
      stopped.last,
      leftAsItIs(stopped, waiting),
      readFileSync(join(waiting, "live.txt"), "utf8"),
    ],
    [143, "land-chain: stub stopped by SIGTERM", true, "live\n"],
  );

  // SIGTERM during the install: main's land-chain is not started, and the worktree goes; the one on a branch is named
  // as someone's work, with no command that removes it
  const early = new EventEmitter();
  const interrupted = await chain(repo, {
    signals: early,
    install: () => (early.emit("SIGTERM"), { status: 0, said: "" }),
  });
  assert.deepEqual(
    [interrupted.status, interrupted.stdout.includes("stub "), folders(), trees()],
    [143, false, [basename(waiting)], 2],
  );
  assert.ok(
    interrupted.stderr.includes(
      `land-chain: worktree of a land-chain run ${waiting}: switched to a branch, someone's work, left to them\n`,
    ),
    interrupted.stderr,
  );
  git(repo.checkout, "worktree", "remove", "--force", waiting);
  assert.match(
    interrupted.last,
    /^land-chain: stopped by SIGTERM before main's land-chain started; turn: /u,
  );
  // its folder moved away and a link put in its place before main's land-chain starts: left as it is
  const linked = await chain(repo, {
    install: (where) => (
      renameSync(where, `${where}-moved`),
      symlinkSync(`${where}-moved`, where),
      { status: 0 }
    ),
  });
  const moved = `${folderOf(linked)}-moved`;
  assert.equal(linked.status, 1, linked.stderr);
  assert.match(
    linked.last,
    /is no longer a detached worktree at that path: left as it is; turn: /u,
  );
  assert.deepEqual(
    [linked.stdout.includes("stub "), existsSync(join(moved, "tools/issues/land-chain.mjs"))],
    [false, true],
  );

  // a land-chain already in main's worktree whose tools/ differs: main moved meanwhile
  const movedMain = await chain(repo, { install, env: { LAND_CHAIN_FROM_MAIN: "1" } });
  assert.equal(movedMain.status, 2, movedMain.stderr);
  assert.match(
    movedMain.last,
    /^land-chain: refused before taking the turn: origin's main moved while land-chain started from it: run land-chain again; turn: /u,
  );
  // the remote cannot be fetched: refused, naming what to do
  let pauses = 0;
  const offline = await chain(repo, {
    install,
    argv: ["--remote", "nowhere"],
    pause: () => (pauses += 1),
  });
  assert.deepEqual([offline.status, pauses], [1, 2], offline.stderr);
  assert.match(
    offline.last,
    /^land-chain: failed before taking the turn: cannot fetch main from nowhere: .+: the landing runs main's tools, so run it again once git fetch nowhere works; turn: /su,
  );
  // the other clone is main's, but this checkout's git would land with that clone's tools/ running
  const refs = () => git(repo.bare, "for-each-ref");
  const before = refs();
  const elsewhere = await chain(repo, { toolsCheckout: join(other, "tools/issues") });
  assert.equal(elsewhere.status, 2, elsewhere.stderr);
  assert.deepEqual([writes(repo.forge), elsewhere.calls, refs()], [[], [], before]);
  assert.match(
    elsewhere.last,
    /^land-chain: refused before taking the turn: this land-chain is .+\/other's, not this checkout's: run node tools\/issues\/land-chain\.mjs here; turn: holder=none /u,
  );
});

test("a checkout whose node_modules is not the lock's install is refused before the turn, in the install check's words", async () => {
  const repo = setup();
  const refs = () => git(repo.bare, "for-each-ref");
  const before = refs();
  const asked = [];
  const stale = await chain(repo, {
    installCheck: (root) => {
      asked.push(root);
      return "node_modules is not pnpm's install of pnpm-lock.yaml: …";
    },
  });
  assert.equal(stale.status, 2, stale.stderr);
  assert.deepEqual(
    [writes(repo.forge), stale.calls, refs(), asked],
    [[], [], before, [repo.checkout]],
  );
  assert.match(
    stale.last,
    /^land-chain: refused before taking the turn: node_modules is not pnpm's install of pnpm-lock\.yaml: …; turn: holder=none /u,
  );
});

test("a ci-wait.py that cannot run is refused before the turn", async () => {
  const repo = setup();
  rmSync(join(repo.root, "ci-wait.py"));
  const result = await chain(repo);
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual([writes(repo.forge), result.calls], [[], []]);
  assert.match(
    result.last,
    /^land-chain: refused before taking the turn: cannot wait for its check: .+\/ci-wait\.py: ENOENT; turn: holder=none /u,
  );
});

test("land's refusal after a green check releases the turn", async () => {
  const repo = setup();
  // the hold comes after check, once assemble has opened the pull request
  const { fetch } = repo.forge;
  repo.forge.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (init?.method === "POST" && new URL(url).pathname.endsWith("/pulls"))
      repo.forge.state.pulls[0].labels.push({ name: "owner: blocking" });
    return response;
  };
  const result = await chain(repo);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /#101 has "owner: blocking"/u);
  assert.deepEqual(writes(repo.forge), ["POST /pulls"]);
  assert.equal(result.calls.at(-1), `release ${PLACE}`);
  assert.equal(result.last, `land-chain: refused (above) at #102 at ${repo.head()}; ${RELEASED}`);
});

test("a check that does not end within --ci-minutes releases the turn", async () => {
  const repo = setup();
  const result = await chain(repo, { argv: ["--ci-minutes", "2"], env: { CI_WAIT_STATUS: "3" } });
  assert.equal(result.status, 3);
  assert.deepEqual(repo.waits(), [`${repo.head()} 2`]);
  // the checks' wait and the turn's get what the CI wait leaves of 55 minutes
  assert.deepEqual(result.calls, [`join ${PLACE} 55`, `wait ${PLACE} 52`, `release ${PLACE}`]);
  assert.equal(
    result.last,
    `land-chain: ${CHECK} did not end on #102 at ${repo.head()} in 2 min; its run goes on: wait for its end in a ` +
      `new command with ci-wait.py ${repo.head()} (beside turn.sh); ${RELEASED}`,
  );
});

test(
  "SIGTERM during the wait for the check stops ci-wait.py and releases the turn",
  { timeout: BOUND_SECONDS * 1000 },
  async (t) => {
    const repo = setup();
    const signals = new EventEmitter();
    const waiting = setInterval(() => {
      if (repo.waits().length === 0) return;
      clearInterval(waiting);
      signals.emit("SIGTERM");
    }, 20);
    t.after(() => clearInterval(waiting));
    const result = await chain(repo, { signals, env: { CI_WAIT_HOLD: "60" } });
    assert.equal(result.status, 143);
    assert.deepEqual(repo.waits(), [`${repo.head()} 30`, "stopped"]);
    assert.equal(result.calls.at(-1), `release ${PLACE}`);
    assert.equal(
      result.last,
      `land-chain: stopped by SIGTERM; #102 at ${repo.head()} stays open; ${RELEASED}`,
    );
  },
);

test(
  "SIGINT during the wait for the turn ends it and leaves the turn another chain of the name holds",
  // (a bound for a hang only: on a loaded worker the test went past 20 s, job 120712123186f5)
  { timeout: BOUND_SECONDS * 1000 },
  async (t) => {
    const repo = setup();
    const held = `holder=${PLACE} main=m written=0 by=${PLACE}`;
    writeFileSync(repo.turnFile, `${held}\n`);
    const signals = new EventEmitter();
    // The signal once turn.sh waits, not after a fixed time: the dry run before it can take seconds on a loaded host.
    const waiting = setInterval(() => {
      const calls = existsSync(`${repo.turnFile}.calls`)
        ? readFileSync(`${repo.turnFile}.calls`, "utf8")
        : "";
      if (!/^wait /mu.test(calls)) return;
      clearInterval(waiting);
      signals.emit("SIGINT");
    }, 20);
    t.after(() => clearInterval(waiting)); // (also when the test fails or times out)
    const result = await chain(repo, { signals, env: { TURN_HOLD: "1" } });
    assert.equal(result.status, 130);
    assert.deepEqual(writes(repo.forge), []);
    assert.deepEqual(result.calls, [`join ${PLACE} 32`, `wait ${PLACE} 29`]);
    assert.equal(result.last, `land-chain: stopped by SIGINT; turn: ${held}`);
  },
);

test("a refusal of its wait as a duplicate, with no waiter of its name left when read again, is polled, not an error", async () => {
  const repo = setup();
  writeFileSync(`${repo.turnFile}.refuse`, "");
  const result = await chain(repo);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, [
    `join ${PLACE} 32`,
    `wait ${PLACE} 29`,
    `wait ${PLACE} 28`,
    `release ${PLACE}`,
  ]);
});

test("the command's time since its start comes off the turn's wait, rounded down to its last whole minute; without check's 15 minutes, CI's 26 and one for the turn left the checks do not run, and with none left after them the turn is not waited for, the place kept (#6932, #7677)", async () => {
  // (a command 1 ms old, each read of the clock 45 s on: 53.5 minutes left when check starts, 26.75 for the turn after
  // it, whatever CI may take beyond its 26; --ci-minutes 38, the most that fits)
  const repo = setup();
  const result = await chain(repo, { argv: ["--ci-minutes", "38"], tick: 45_000, startedAt: -1 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.slice(0, 2), [`join ${PLACE} 30`, `wait ${PLACE} 26`]);
  // a command 13.5 minutes old, as a loop's second run: under check's 15, CI's 26 and a minute, so no check, no place
  const late = await chain(setup(), { startedAt: -13.5 * 60_000 });
  assert.deepEqual([late.status, late.calls], [3, []]);
  // (and a --ci-minutes no command could fit is refused)
  const over = await chain(setup(), { argv: ["--ci-minutes", "39"] });
  assert.match(over.stderr, /--ci-minutes a whole number up to 38\n/u);
  assert.equal(over.status, 2);
  // CI's wait gets what the turn's wait and assemble leave of the command's minutes, less one to release the turn in,
  // not all 30 (each read 8 minutes on)
  const squeezed = setup();
  const short = await chain(squeezed, { tick: 8 * 60_000 });
  assert.deepEqual(
    [short.status, short.calls[1], squeezed.waits().map((wait) => wait.split(" ")[1])],
    [0, `wait ${PLACE} 5`, ["14"]],
  );
  // with no minute left for CI once the turn is taken (each read 14 minutes on), its run goes on unwatched
  const unwatched = setup();
  const none = await chain(unwatched, { argv: ["--ci-minutes", "2"], tick: 14 * 60_000 });
  assert.deepEqual(
    [none.status, none.calls.at(-1), unwatched.waits()],
    [3, `release ${PLACE}`, []],
  );
  assert.match(
    none.last,
    /^land-chain: .+ did not end on #102 at [0-9a-f]{40} in 0 min; its run goes on: wait for its end in a new command with ci-wait\.py /u,
  );
  assert.match(
    late.last,
    /^land-chain: too few of the command's 55 minutes left for check's 15, CI's 26 and a minute for the turn: run it again in a new command; turn: /u,
  );
  // checks that take their time and more (each read 18 minutes on): the place stays kept for the run in a new command
  const spent = await chain(setup(), { argv: ["--ci-minutes", "2"], tick: 18 * 60_000 });
  assert.deepEqual([spent.status, spent.calls], [3, [`join ${PLACE} 20`]]);
  assert.match(
    spent.stdout,
    /^land-chain: no minute left for the turn after the command's 54 and CI's 3 of 55$/mu,
  );
  assert.match(
    spent.last,
    /^land-chain: the turn was not taken \(above\): run it again in a new command, with the same LIST; turn: /u,
  );
  const ranOut = await chain(setup(), { env: { TURN_RUNS_OUT: "1" } });
  assert.deepEqual([ranOut.status, ranOut.calls], [3, [`join ${PLACE} 32`, `wait ${PLACE} 29`]]);
  assert.match(
    ranOut.last,
    /^land-chain: the wait for the turn ran out \(above\): run it again in a new command, with the same LIST; turn\.sh keeps its place in the queue if the new run starts within 15 minutes, by \d\d:\d\dZ; turn: /u,
  );
});
