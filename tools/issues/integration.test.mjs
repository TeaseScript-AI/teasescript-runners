import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { environment, leftovers, standInInstall, tool } from "../check-changed-test-support.mjs";
import { pretestSteps } from "../check/run-check.mjs";
import { inputKey } from "../player-pictures/approved.mjs";
import { pixelHash, writePng } from "../player-pictures/png.mjs";
import { gitIn, landedSince } from "../player-pictures/screens.mjs";
import { fakeForge, FORGE_ENV, output } from "./fake-forge.mjs";
import { closes, run } from "./integration.mjs";
import { LINE_LISTS } from "./stacks.mjs";

// The file's case folders go in one folder that is removed when the file ends, failed cases too.
const TEMP = mkdtempSync(join(tmpdir(), "integration-"));
after(() => rmSync(TEMP, { recursive: true, force: true }));
// A stand-in sx-job ending a job at once (done, exit 0, or QUICK_TOOL's run in `--checkout`, the patch staged), but
// pending with QUEUE_NEVER, running with QUEUE_RUNNING, which QUEUE_ENDS's wait ends; QUEUE_SPENT's wait ends on a
// spent budget, QUEUE_WAIT_FAILS's fails (exit 2); QUEUE_LOST's status loses each job. Calls: "$SX_JOB.queue".
// With QUEUE_PICTURES, a folder, a landing's pictures job is pending until a wait ends it with that folder as its out/.
const FAKE_QUEUE = join(TEMP, "fake-sx-job.mjs");
writeFileSync(
  FAKE_QUEUE,
  `import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [command, ...rest] = process.argv.slice(2);
const env = process.env;
appendFileSync(env.SX_JOB + ".queue", JSON.stringify([command, ...rest]) + "\\n");
const jobs = env.SX_JOB + ".jobs";
mkdirSync(jobs, { recursive: true });
const stateOf = (id) => JSON.parse(readFileSync(join(jobs, id, "state.json"), "utf8"));
const write = (id, state) =>
  writeFileSync(join(jobs, id, "state.json"), JSON.stringify({ ...stateOf(id), ...state }));
const open = (id) => !["done", "failed", "cancelled"].includes(stateOf(id).state);
const takesPictures = (id) => env.QUEUE_PICTURES && stateOf(id).campaign.startsWith("landing-screens-");
const git = (cwd, ...args) => spawnSync("git", args, { cwd, env, encoding: "utf8" });
if (command === "submit") {
  const value = (name) => rest[rest.indexOf(name) + 1];
  const id = "fake" + String(readdirSync(jobs).length + 1).padStart(4, "0");
  const folder = join(jobs, id);
  mkdirSync(folder);
  writeFileSync(join(folder, "state.json"), JSON.stringify({
    id,
    owner: env.FAKE_OWNER || value("--owner"),
    campaign: value("--campaign"),
    name: value("--name"),
    submitted: readdirSync(jobs).length,
    checkouts: { "": value("--checkout") },
    patch_from_commit: { "": value("--patch-from-commit") },
    command: rest.slice(rest.indexOf("--") + 1),
    // (as the real queue, until the job has ended)
    result_dir: null,
  }));
  if (env.QUEUE_NEVER || takesPictures(id)) write(id, { state: "pending" });
  else if (env.QUEUE_RUNNING) write(id, { state: "running" });
  else if (!env.QUICK_TOOL) write(id, { state: "done", exit: 0, result_dir: folder });
  else {
    const tree = join(folder, "checkout");
    git(process.cwd(), "clone", "-q", "--shared", "--no-checkout", process.cwd(), tree);
    git(tree, "checkout", "-q", "--detach", value("--checkout"));
    const patch = git(tree, "diff", "--binary", value("--checkout"), value("--patch-from-commit")).stdout;
    spawnSync("git", ["apply", "--index"], { cwd: tree, env, input: patch });
    if (existsSync(join(process.cwd(), "node_modules")))
      symlinkSync(join(process.cwd(), "node_modules"), join(tree, "node_modules"));
    const script = rest.at(-1).replace("tools/check-changed.mjs", JSON.stringify(env.QUICK_TOOL));
    const ran = spawnSync("bash", ["-c", script], { env: { ...env, SX_CHECKOUT: tree }, encoding: "utf8" });
    writeFileSync(join(folder, "stdout"), ran.stdout);
    writeFileSync(join(folder, "stderr"), "sx-job-run: 10:00:00Z running the command\\n" + ran.stderr);
    rmSync(tree, { recursive: true, force: true });
    write(id, { state: ran.status === 0 ? "done" : "failed", exit: ran.status, result_dir: folder });
  }
  console.log(id);
} else if (command === "wait") {
  const ids = rest.slice(0, rest.indexOf("--max"));
  for (const id of ids.filter((each) => open(each) && takesPictures(each))) {
    cpSync(env.QUEUE_PICTURES, join(jobs, id, "out"), { recursive: true });
    write(id, { state: "done", exit: 0, result_dir: join(jobs, id) });
  }
  if (env.QUEUE_ENDS)
    for (const id of ids.filter(open)) write(id, { state: "done", exit: 0, result_dir: join(jobs, id) });
  const left = ids.filter(open);
  if (env.QUEUE_WAIT_FAILS) {
    console.error("sx-job wait: the dispatcher did not answer");
    process.exitCode = 2;
  } else if (left.length > 0) {
    const by = env.QUEUE_SPENT
      ? "this command's 55 minutes of waits (its waits share them)"
      : \`the \${rest[rest.indexOf("--max") + 1]} bound\`;
    console.log(
      \`sx-job wait: NOT ENDED: \${by} ended this wait, not the jobs: \${left.length} of \${ids.length} still run; \` +
        \`no estimate of the time left; to wait on: sx-job wait \${ids.join(" ")} --max 50m, as one background \` +
        "command with timeout 3300000 ms",
    );
    process.exitCode = 3;
  }
} else if (command === "status" && env.QUEUE_LOST) {
  console.log("[]");
  process.exitCode = 1;
} else if (command === "status" && rest[0] === "--campaign") {
  const owner = rest.includes("--owner") ? rest[rest.indexOf("--owner") + 1] : undefined;
  // the real queue lists by state, not by age (#7589): oldest first with QUEUE_OLDEST_FIRST, else newest first
  const ids = readdirSync(jobs).sort();
  const listed = (env.QUEUE_OLDEST_FIRST ? ids : ids.toReversed())
    .map(stateOf)
    .filter((job) => job.campaign === rest[1] && (owner === undefined || job.owner === owner));
  if (listed.length === 0) {
    console.error(\`sx-job status: no job matches --campaign \${rest[1]}\`);
    process.exitCode = 1;
  }
  console.log(JSON.stringify(listed));
} else if (command === "status")
  // (one that names no job first, as cleanup asks an adopt campaign's, fails: that queue cannot be read)
  console.log(JSON.stringify(rest.slice(0, Math.max(1, rest.indexOf("--json"))).map(stateOf)));
else if (command === "stop") write(rest[0], { ...stateOf(rest[0]), state: "cancelled" });
`,
);

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Builder",
  GIT_AUTHOR_EMAIL: "builder@test",
  GIT_COMMITTER_NAME: "Coordinator",
  GIT_COMMITTER_EMAIL: "coordinator@test",
};
const A_BODY =
  "## Scope\n\nCloses #90\nSays a, closes #93, as this closes #90 too.\nThis does not close #94; the next closes #91.\n> Closes #95\n\n## Verification\n\nRounds: 2";
const BODY =
  "## Problem\n\nb is long.\n\n## Change\n\nMove it, before the next pull request, which closes #92.\n\n## Scope\n\nCloses #91\n\n## Verification\n\nRead.\n\nRounds: 1\n";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

/** What check says before it waits for the quick checks of #101 and #102. */
const WAITS =
  "check waits at most 15 min for its queue jobs: fake0001 (quick-101), fake0002 (quick-102)\n";

/** Where a case's cleanup keeps and finds things, all in its folder: no case reaches the home's. */
const placesOf = (repo) => ({
  LANDING_CLONE: join(repo.root, "clone"),
  LANDING_LOG_DIR: join(repo.root, "state"),
  SX_FILL: join(repo.root, "sx-fill"),
  SX_JOB: join(repo.root, "sx-job"),
  SCREENS_STORE: join(repo.root, "screens"),
  SCREENS_URL: "http://pictures.test",
});

/**
 * A forge's repository with `main`, #101 (fix/a, a.txt, closes #90, approved in comment 500) and #102 (move/b, b.txt,
 * closes #91, approved in 501); a checkout; the list of both, ordered in 600. `stacked`: #102 on fix/a, based on it,
 * changing a.txt too, and #100 (more/a) on move/b. `extra`: a second commit's files on move/b; `inputs`: main's
 * baseline inputs; `start`: main's first commit's other files. The forge's merge makes a merge commit on main.
 */
function setup({
  second = "b.txt",
  stacked = false,
  body = "",
  extra,
  // (the same of #101: files beside its a.txt)
  extraFirst,
  inputs,
  start = {},
  // (a stand-in install on main, linked from the checkout, on which check-changed's project checks pass)
  quick = false,
} = {}) {
  const root = mkdtempSync(join(TEMP, "case-"));
  writeFileSync(
    join(root, "sx-job"),
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE_QUEUE}" "$@"\n`,
  );
  chmodSync(join(root, "sx-job"), 0o755);
  const bare = join(root, "forge.git");
  const work = join(root, "work");
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  git(root, "init", "-q", "-b", "main", work);
  git(work, "remote", "add", "origin", bare);
  const commit = (file, text, message) => {
    writeFileSync(join(work, file), text);
    git(work, "add", file);
    writeFileSync(join(root, "message"), message);
    git(work, "commit", "-q", "-F", join(root, "message"));
    return git(work, "rev-parse", "HEAD");
  };
  for (const file of ["a.txt", "b.txt"]) writeFileSync(join(work, file), `${file}\n`);
  for (const [path, content] of Object.entries(start)) {
    mkdirSync(join(work, path, ".."), { recursive: true });
    writeFileSync(join(work, path), content);
  }
  if (inputs !== undefined) {
    mkdirSync(join(work, "tests/families"), { recursive: true });
    writeFileSync(
      join(work, "tests/families/baseline-inputs.txt"),
      `# generated\n${inputs.join("\n")}\n`,
    );
  }
  if (quick) standInInstall(work, { passing: true });
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "Start");
  git(work, "push", "-q", "origin", "main");
  const started = git(work, "rev-parse", "HEAD");
  const change = (branch, file, text, from = "main", more = undefined) => {
    git(work, "switch", "-q", "-c", branch, from);
    if (stacked && from !== "main") {
      // ("restoring": #102 sets a.txt back to main's)
      const text = stacked === "restoring" && branch === "move/b" ? "a.txt\n" : `a, ${branch}\n`;
      commit("a.txt", text, `Change a.txt on ${branch}`);
    }
    let sha = commit(file, text, `Change ${file}\n\nBecause ${branch} needs it.${body}`);
    const first = sha;
    if (more !== undefined) {
      for (const [path, content] of Object.entries(more)) {
        mkdirSync(join(work, path, ".."), { recursive: true });
        writeFileSync(join(work, path), content);
      }
      git(work, "add", ".");
      git(work, "commit", "-q", "-m", "Add more");
      sha = git(work, "rev-parse", "HEAD");
    }
    git(work, "push", "-q", "origin", branch);
    git(work, "switch", "-q", "main");
    return [sha, first];
  };
  const [a] = change("fix/a", "a.txt", "a, said\n", "main", extraFirst);
  git(work, "push", "-q", "origin", `${a}:refs/pull/101/head`);
  const [b, bFirst] = change("move/b", second, "b, moved\n", stacked ? "fix/a" : "main", extra);
  git(work, "push", "-q", "origin", `${b}:refs/pull/102/head`);
  const [c] = stacked ? change("more/a", "b.txt", "b, moved again\n", "move/b") : [];
  if (stacked) git(work, "push", "-q", "origin", `${c}:refs/pull/100/head`);
  const checkout = join(root, "checkout");
  git(root, "clone", "-q", bare, checkout);
  if (quick) symlinkSync(realpathSync(join(work, "node_modules")), join(checkout, "node_modules"));
  const approval = (number, id) =>
    `http://forge.test/owner/repo/pulls/${number}#issuecomment-${id}`;
  const list = {
    branch: "integration/o4-1",
    title: "Land two approved changes together",
    by: "Test model",
    order: approval(101, 600),
    changes: [
      { pull: 101, head: a, approval: approval(101, 500) },
      { pull: 102, head: b, approval: approval(102, 501) },
      ...(stacked ? [{ pull: 100, head: c, approval: approval(100, 502) }] : []),
    ],
  };
  const pull = (number, title, branch, head, text, base = "main") => ({
    number,
    title,
    body: text,
    base: { ref: base },
    merge_base: started,
    head: { ref: branch, sha: head },
    labels: [],
  });
  const forge = {
    issues: [
      { number: 90, labels: [{ id: 7, name: "in progress" }] },
      { number: 91, labels: [] },
    ],
    pulls: [
      pull(101, "Say a", "fix/a", a, A_BODY),
      pull(102, "Move b", "move/b", b, BODY, stacked ? "fix/a" : "main"),
      ...(stacked ? [pull(100, "More a", "more/a", c, BODY, "move/b")] : []),
    ],
    comments: [
      { id: 500, on: 101, body: `Review round 1 (Sol, ${a.slice(0, 8)}): approve` },
      { id: 501, on: 102, body: `Approved at ${b}` },
      ...(stacked ? [{ id: 502, on: 100, body: `Approved at ${c}` }] : []),
      {
        id: 600,
        on: 101,
        created_at: "2026-12-02T10:00:00Z",
        body: `Land #101 at ${a}, #102 at ${b}${stacked ? `, #100 at ${c}` : ""}.`,
      },
    ],
    headOf: (branch) => git(bare, "rev-parse", `refs/heads/${branch}`),
    mergeOf: (merged) => {
      const main = git(bare, "rev-parse", "refs/heads/main");
      const message = `Merge pull request '${merged.title}' (#${merged.number}) from ${merged.head.ref} into main`;
      const sha = git(
        bare,
        "commit-tree",
        `${merged.head.sha}^{tree}`,
        "-p",
        main,
        "-p",
        merged.head.sha,
        "-m",
        message,
      );
      git(bare, "update-ref", "refs/heads/main", sha);
      return sha;
    },
  };
  const advanceMain = () => {
    commit("c.txt", "c\n", "Elsewhere");
    git(work, "push", "-q", "origin", "main");
  };
  // the landing order, comment 600, written again for the list's heads now
  const reorder = () =>
    (forge.comments.find((comment) => comment.id === 600).body = list.changes
      .map((change) => `#${change.pull} at ${change.head}`)
      .join(", "));
  return { root, bare, work, checkout, list, forge, started, a, b, bFirst, advanceMain, reorder };
}

async function integration(repo, forge, argv, env = {}) {
  const listFile = join(repo.root, "list.json");
  if (argv[1] === "LIST") writeFileSync(listFile, JSON.stringify(repo.list));
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv: argv.map((arg) => (arg === "LIST" ? listFile : arg)),
    env: { ...GIT_ENV, ...FORGE_ENV, ...placesOf(repo), ...env },
    fetch: forge.fetch,
    stdout,
    stderr,
    cwd: repo.checkout,
    readFile: (path) => readFileSync(path, "utf8"),
    writeFile: writeFileSync,
    pause: () => (repo.pauses = (repo.pauses ?? 0) + 1),
  });
  return { status, stdout: stdout.text, stderr: stderr.text };
}

/** The branch's commits on the forge, oldest first, as "subject <author>". */
const commitsOn = (repo, branch) =>
  git(repo.bare, "log", "--reverse", "--format=%s <%an>", `main..refs/heads/${branch}`).split("\n");
const branchExists = (repo, branch) =>
  git(repo.bare, "for-each-ref", `refs/heads/${branch}`) !== "";
const writes = (forge) => forge.state.writes.map(({ method, path }) => `${method} ${path}`);

async function assembled(options = {}, setupOptions = {}, prepare = () => {}) {
  const repo = setup(setupOptions);
  prepare(repo);
  const forge = fakeForge({ ...repo.forge, ...options });
  const result = await integration(repo, forge, ["assemble", "LIST"]);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  return { repo, forge, result };
}

test("a landing commit keeps a body larger than one argument may hold (#3238)", async () => {
  const body =
    "\n\nprovenance: tests/families/example.test.ts from tests/old/example.test.ts".repeat(2000);
  const { repo } = await assembled({}, { body });
  const kept = git(repo.bare, "log", "-1", "--format=%b", "integration/o4-1~1");
  assert.ok(Buffer.byteLength(body) > 131072);
  assert.equal(kept, `Because fix/a needs it.${body}`);
});

test("a pull request's title lands without its WIP prefix, so it need not run CI of its own (#3248)", async () => {
  const repo = setup();
  repo.forge.pulls[0].title = "[wip] Say a";
  const forge = fakeForge(repo.forge);
  const result = await integration(repo, forge, ["assemble", "LIST"]);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.equal(commitsOn(repo, "integration/o4-1")[0], "Say a (#101) <Builder>");
});

test("assemble squashes each change onto main in order and opens the pull request", async () => {
  const { repo, forge, result } = await assembled();
  assert.deepEqual(commitsOn(repo, "integration/o4-1"), [
    "Say a (#101) <Builder>",
    "Move b (#102) <Builder>",
  ]);
  assert.equal(git(repo.bare, "show", "integration/o4-1:a.txt"), "a, said");
  // each landing commit keeps its change's commit body under the subject (#3204)
  assert.equal(
    git(repo.bare, "log", "-1", "--format=%b", "integration/o4-1~1"),
    "Because fix/a needs it.",
  );
  assert.equal(git(repo.bare, "show", "integration/o4-1:b.txt"), "b, moved");
  assert.deepEqual(writes(forge), ["POST /pulls"]);
  const { body, title, head, base } = forge.state.writes[0].body;
  assert.deepEqual([title, head, base], [repo.list.title, "integration/o4-1", "main"]);
  const [first, second] = git(repo.bare, "rev-list", "--reverse", "main..integration/o4-1").split(
    "\n",
  );
  for (const [index, number, sha, change, id] of [
    [1, 101, first, repo.a, 500],
    [2, 102, second, repo.b, 501],
  ])
    assert.match(
      body,
      new RegExp(
        `${index}\\. \\*\\*#${number}\\*\\* "[^"]+": commit \`${sha}\`, head \`${change}\`, approved in \\S+#issuecomment-${id}`,
      ),
    );
  // (one that only mentions a closing closes nothing, as #102's prose about the next pull request: #5380)
  assert.match(body, /## Scope\n\n.*"Landed in" this one\.\n\nCloses #90\nCloses #91\n(?!Closes)/u);
  // its own count, the most of its changes' (2 and 1), as the body's last Rounds line
  assert.equal([...body.matchAll(/^Rounds: (\d+)/gmu)].at(-1)[1], "2");
  assert.match(body, /by Test model\.\n$/u);
  assert.match(result.stdout, /#103 http:\/\/forge\.test\/owner\/repo\/pulls\/103\n$/u);
});

// (the minimal route's approval is a reviewer's review of the diff, whose address the forge answers with no comment)
test("an approval at a review's address is that review, as the minimal route gives it", async () => {
  const repo = setup();
  asReview()(repo);
  const forge = fakeForge(repo.forge);
  const result = await integration(repo, forge, ["assemble", "LIST"]);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.match(
    forge.state.writes[0].body.body,
    /\*\*#101\*\* .*approved in \S+\/pulls\/101#issuecomment-500/u,
  );
});

test("assemble --dry-run prints the commits and the body and writes nothing", async () => {
  const repo = setup();
  const forge = fakeForge(repo.forge);
  const result = await integration(repo, forge, ["assemble", "LIST", "--dry-run"]);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.match(result.stdout, /Say a \(#101\)\n.*Move b \(#102\)\nwould open "Land two/su);
  assert.deepEqual([writes(forge), branchExists(repo, "integration/o4-1")], [[], false]);
});

test("assemble --dry-run says of a path two changes touch whether they conflict there, and an order to stack them in, also where the forge has another head (#8711)", async () => {
  const repo = setup({ second: "a.txt" });
  repo.forge.pulls[1].head.sha = "f".repeat(40);
  const dry = await integration(repo, fakeForge(repo.forge), ["assemble", "LIST", "--dry-run"]);
  assert.equal(dry.status, 2);
  assert.match(dry.stderr, /^#101 and #102 both touch a\.txt and conflict there$/mu);
  assert.match(dry.stderr, /^#102's head is f{40}, not the listed /mu);
  assert.match(
    dry.stdout,
    /^an order to stack them in, .*:\n {2}#101 #102\n {4}#102 conflicts with #101 in a\.txt\n$/u,
  );
});

test("assemble --dry-run names a change without its approval beside every other refusal, a conflict of the merge too, and assemble itself takes none (Q-776)", async () => {
  const unapproved = '#102: no "approval" listed yet\n';
  const run = async (repo, ...more) => {
    delete repo.list.changes[1].approval;
    writeFileSync(join(repo.root, "list.json"), JSON.stringify(repo.list));
    const forge = fakeForge(repo.forge);
    const result = await integration(repo, forge, ["assemble", "LIST", ...more]);
    assert.equal(result.status, 2);
    assert.deepEqual([writes(forge), branchExists(repo, "integration/o4-1")], [[], false]);
    return result.stderr;
  };
  assert.equal(await run(setup(), "--dry-run"), unapproved);
  assert.equal(
    await run(setup({ second: "a.txt" }), "--dry-run"),
    `${unapproved}#101 and #102 both touch a.txt and conflict there\n`,
  );
  // (one that assemble finds as it merges: main has changed the file since)
  const behind = setup();
  git(behind.work, "switch", "-q", "main");
  writeFileSync(join(behind.work, "b.txt"), "main's b\n");
  git(behind.work, "commit", "-q", "-am", "Main's b");
  git(behind.work, "push", "-q", "origin", "main");
  assert.match(await run(behind, "--dry-run"), /^#102: no "approval" listed yet\n#102 .*b\.txt/u);
  assert.equal(await run(setup()), 'change 2: "approval" is not one non-empty line\n');
});

const RECORD = "docs/specifications/type-inference-accepted-record";
const POINTERS = join(import.meta.dirname, "../accepted-record/pointers.mjs");

/**
 * `assemble LIST ...more` of #102, and of #101 where it has `a`, over pages of the accepted record by name: `start`'s,
 * and those that #101 (`a`), #102 (`b`, on #101 where `stacked`) and then `main` write. `repaired(steps)` merges each
 * step's first branch into its second, repairs the pointers there, and gives what `assemble` then says.
 */
async function landRecord({ start, a, b, main, stacked = false }, ...more) {
  const paths = (pages) =>
    Object.fromEntries(Object.entries(pages).map(([name, text]) => [`${RECORD}/${name}`, text]));
  const repo = setup({
    start: { ".gitattributes": `${RECORD}/*.md merge=union\n`, ...paths(start) },
    extra: paths(b),
  });
  const { work, list, forge } = repo;
  const write = (branch, pages) => {
    git(work, "switch", "-q", branch);
    for (const [path, text] of Object.entries(paths(pages))) writeFileSync(join(work, path), text);
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "Edit the record");
    moved(branch);
  };
  /** The forge and the list on `branch`'s head now. */
  const moved = (branch) => {
    git(work, "push", "-q", "--force", "origin", branch);
    const at = forge.pulls.findIndex((pull) => pull.head.ref === branch);
    if (at === -1) return;
    const { number, head } = forge.pulls[at];
    head.sha = git(work, "rev-parse", branch);
    forge.comments[at].body = `Approved at ${head.sha}`;
    list.changes.find(({ pull }) => pull === number).head = head.sha;
    git(work, "push", "-q", "--force", "origin", `${branch}:refs/pull/${number}/head`);
  };
  if (a !== undefined) write("fix/a", a);
  if (stacked) {
    git(work, "switch", "-q", "-C", "move/b", "fix/a");
    write("move/b", b);
  }
  if (a === undefined) list.changes.shift();
  if (main !== undefined) write("main", main);
  if (more.includes("--dry-run")) delete list.changes[0].approval;
  const fake = fakeForge(forge);
  const { status, stderr } = await integration(repo, fake, ["assemble", "LIST", ...more]);
  const repaired = async (steps) => {
    for (const [from, into] of steps) {
      git(work, "switch", "-q", into);
      git(work, "merge", "-q", "--no-edit", from);
      execFileSync(process.execPath, [POINTERS, "--write"], { cwd: work });
      git(work, "commit", "-q", "--allow-empty", "-am", "Repair the pointers");
      moved(into);
    }
    const again = await integration(repo, fakeForge(forge), ["assemble", "LIST", "--local"]);
    return [again.status, again.stderr];
  };
  return { status, stderr, writes: writes(fake), repaired };
}

test("assemble refuses two entries of one accepted-record number, which its union merge joins without a conflict, and names who holds them, in a dry run beside a missing approval; not one that main or an edit holds alone (Q-782)", async () => {
  const entry = (number, what, rule = what) =>
    `\n### r4-${number}\n\n**${what}**\n\n**Rule.** ${rule}\n\n**Reason.** Why ${what}.\n`;
  const start = `# A page\n${entry(1, "one")}`;
  // (the index has the rows of the entries that land beforehand)
  const index = `## Index\n\n| [r4-2](a.md#r4-2) | a | a's |\n| [r4-3](b.md#r4-3) | b | b's |\n`;
  const lands = ({ a, b, main, other, extra = "a.md" }, ...more) =>
    landRecord(
      {
        start: { "a.md": start, "README.md": index },
        ...(a === undefined ? {} : { a: { "a.md": `${start}${a}` } }),
        b: { [extra]: `${extra === "a.md" ? start : "# B\n"}${b}` },
        ...(main === undefined ? {} : { main: { "a.md": other ?? `${start}${main}` } }),
      },
      ...more,
    );
  const refusal = (first, second, places) =>
    `${first} and ${second} each give r4-2 to an entry of their own (${places}), which the accepted record's union ` +
    `merge joins without a conflict: give ${second}'s the number node tools/accepted-record/entry-numbers.mjs prints, ` +
    "there and where it is cited\n";
  // (a change and main, on one page, where the merge puts one heading over both entries' lines)
  const mains = { b: entry(2, "b's"), main: entry(2, "main's") };
  const real = await lands(mains);
  assert.deepEqual([real.status, real.writes], [2, []]);
  assert.equal(real.stderr, refusal("main", "#102", "a.md:11 and a.md:11"));
  assert.equal(
    (await lands(mains, "--dry-run")).stderr,
    `#102: no "approval" listed yet\n${real.stderr}`,
  );
  // (one entry in two versions keeps its number)
  assert.equal(
    (await lands({ b: entry(2, "one", "old"), main: entry(2, "one", "new") }, "--local")).stderr,
    "main and #102 hold two versions of the entry r4-2 (a.md:11 and a.md:11), which the accepted record's union merge " +
      "joins without a conflict: merge main into #102 and keep one version there\n",
  );
  // (two changes, on two pages)
  const two = { a: entry(2, "a's"), b: entry(2, "b's"), extra: "b.md" };
  assert.equal((await lands(two, "--local")).stderr, refusal("#101", "#102", "a.md:11 and b.md:3"));
  // (another number; and a number that main itself doubles, which the change beside it does not hold)
  assert.equal((await lands({ ...two, b: entry(3, "b's") }, "--local")).status, 0);
  const doubled = `${start}${entry(2, "x")}${entry(2, "y")}`;
  assert.equal(
    (
      await lands(
        { ...two, a: undefined, b: entry(3, "b's"), main: "x", other: doubled },
        "--local",
      )
    ).status,
    0,
  );
});

test("assemble refuses a pointer or index row of the accepted record that is wrong once merged, naming the changes that hold its lines and the repair; not one that main has wrong, nor beside a doubled number (Q-794)", async () => {
  const row = (number, page, title) =>
    `| [r4-${number}](${page}.md#r4-${number}) | ${page} | ${title} |\n`;
  const index = (...rows) => `## Index\n\n${rows.join("")}`;
  const entry = (number, title, more = "", rule = title) =>
    `### r4-${number}\n\n**${title}**\n\n**Rule.** ${rule}\n${more}`;
  // (main's row of r4-1 is wrong all along)
  const first = row(1, "a", "Wrong.");
  const start = { "a.md": `# A\n\n${entry(1, "One.")}`, "README.md": index(first) };
  const pointer = (number, page, words) =>
    `\n**Changed by [r4-${number}](${page}.md#r4-${number})** for its rule: ${words}.\n`;
  const old = (more, rule = "One.") => ({ "a.md": `# A\n\n${entry(1, "One.", more, rule)}` });
  const newer = (number, page, words) => ({
    [`${page}.md`]: `# New\n\n${entry(number, "New.", `\n**Changes [r4-1](a.md#r4-1)** for its rule: ${words}.\n`)}`,
  });
  /** A change that adds entry `number`, which changes r4-1, on a page of its own. */
  const adds = (number, page) => ({
    ...old(pointer(number, page, "new")),
    ...newer(number, page, "new"),
    "README.md": index(first, row(number, page, "New.")),
  });
  const refusal = (named, merges, findings) =>
    `${named}: the accepted record as merged holds a wrong pointer or index row: ${findings}. Merge ${merges} run node ` +
    "tools/accepted-record/pointers.mjs --write there, do by hand what it asks, and commit\n";
  const alone = await landRecord({ start, b: adds(2, "b") }, "--local");
  assert.deepEqual([alone.status, alone.stderr], [0, ""]);
  const mains = await landRecord({ start, b: adds(3, "c"), main: adds(2, "b") }, "--dry-run");
  const joined =
    "a.md:10: r4-1 has text right under the pointer to r4-2, without an empty line between them";
  assert.equal(
    mains.stderr,
    `#102: no "approval" listed yet\n${refusal("#102", "main into #102, then", joined)}`,
  );
  // (a stack beside main's: its upper change alone is named, and the repair goes through the lower one)
  const upper = await landRecord(
    { start, a: { "z.md": "# Z\n" }, b: adds(3, "c"), main: adds(2, "b"), stacked: true },
    "--local",
  );
  const chain = "main into #101, then #101 into #102, and after each merge";
  assert.equal(upper.stderr, refusal("#102", chain, joined));
  assert.deepEqual(
    await upper.repaired([
      ["main", "fix/a"],
      ["fix/a", "move/b"],
    ]),
    [0, ""],
  );
  const doubled = await landRecord({ start, b: adds(2, "c"), main: adds(2, "b") }, "--local");
  assert.match(doubled.stderr, /^main and #102 hold two versions of the entry r4-2 [^\n]*\n$/u);
  // (#101 rewords the newer entry's paragraph; #102 the pointer too, or only the older entry's rule)
  const paired = { ...start, ...adds(2, "b") };
  const words = "a.md:9: r4-1 says in other words than r4-2 what that changed";
  const a = newer(2, "b", "reworded");
  const both = await landRecord(
    { start: paired, a, b: old(pointer(2, "b", "otherwise")) },
    "--local",
  );
  assert.equal(both.stderr, refusal("#101 and #102", chain, words));
  const one = await landRecord(
    { start: paired, a, b: old(pointer(2, "b", "new"), "Other.") },
    "--local",
  );
  assert.equal(one.stderr, refusal("#101", "main into #101, then", words));
});

test("a number that two changes, or a change and main, set the same is named, as a merge keeps it once, also above a conflict (Q-764)", async () => {
  const lines = (count, words) => `rows\n${count},\n${words}\n`;
  const repo = setup({
    start: { "count.txt": lines(23, "words"), "copied.txt": "7,\n" },
    extra: { "count.txt": lines(24, "words of b"), "b.txt": "b 2\n" },
  });
  const { work, list, forge } = repo;
  // (as #8482 and #8533: the words beside the count conflict, the count does not)
  const set = (branch, file, text) => {
    git(work, "switch", "-q", branch);
    writeFileSync(join(work, file), text);
    git(work, "commit", "-q", "-am", "Count");
    git(work, "push", "-q", "origin", branch);
  };
  set("fix/a", "count.txt", lines(24, "words of a"));
  // (and one that #102 copied from #101)
  set("fix/a", "copied.txt", "8,\n");
  git(work, "switch", "-q", "move/b");
  git(work, "cherry-pick", "fix/a");
  for (const [index, branch] of ["fix/a", "move/b"].entries()) {
    const head = git(work, "rev-parse", branch);
    git(work, "push", "-q", "origin", `${head}:refs/pull/${101 + index}/head`);
    list.changes[index].head = head;
    forge.pulls[index].head.sha = head;
  }
  const dry = await integration(repo, fakeForge(forge), ["assemble", "LIST", "--dry-run"]);
  assert.match(
    dry.stderr,
    /^#101 and #102 both touch count\.txt and conflict there; both set count\.txt:2 \(23 → 24\), which a merge keeps once: a count that both raise must count both$/mu,
  );
  assert.match(dry.stderr, /^#101 and #102 both touch copied\.txt, which merges$/mu);
  // #102 alone, which main has met since: the same words too, so that nothing conflicts
  set("main", "count.txt", lines(24, "words of b"));
  list.changes = [list.changes[1]];
  const met = await integration(repo, fakeForge(forge), ["check", "LIST"]);
  assert.match(
    met.stdout,
    /^set the same twice, .+: #102 and "Count": count\.txt:2 \(23 → 24\)$/mu,
  );
});

test("assemble --local builds here, as one chain on main, the commits assemble lands, also before an approval and the order, and writes nothing", async () => {
  const repo = setup();
  const forge = fakeForge(repo.forge);
  const { approval, ...unapproved } = repo.list.changes[1];
  const { order } = repo.list;
  const listed = (change) => {
    repo.list.changes[1] = change;
    writeFileSync(join(repo.root, "list.json"), JSON.stringify(repo.list));
  };
  delete repo.list.order;
  listed(unapproved);
  const local = await integration(repo, forge, ["assemble", "LIST", "--local"]);
  repo.list.order = order;
  listed({ ...unapproved, approval });
  assert.deepEqual([local.status, local.stderr], [0, ""]);
  assert.match(local.stdout, /^#102: no "approval" listed yet$/mu);
  assert.deepEqual([writes(forge), branchExists(repo, "integration/o4-1")], [[], false]);
  const [, head, main] = /^(\w{40}) on main (\w{40}),/u.exec(local.stdout);
  assert.equal(main, git(repo.bare, "rev-parse", "main"));
  // each commit's one parent is the one before, the first's main: no merge commit
  const parents = git(repo.checkout, "log", "--reverse", "--format=%H %P", `${main}..${head}`);
  const chain = parents.split("\n").map((line) => line.split(" "));
  assert.deepEqual(chain, [
    [chain[0][0], main],
    [head, chain[0][0]],
  ]);

  const landed = await integration(repo, forge, ["assemble", "LIST"]);
  assert.deepEqual([landed.status, landed.stderr], [0, ""]);
  const commits = (tip) =>
    git(repo.checkout, "log", "--reverse", "--format=%T %s", `${tip}~2..${tip}`);
  assert.equal(commits(head), commits(git(repo.bare, "rev-parse", "integration/o4-1")));
});

/** An edit moving #101's approval, comment 500, into a review of its head at that address, with `fields`. */
const asReview =
  (fields = {}) =>
  (repo) => {
    const [approval] = repo.forge.comments.splice(0, 1);
    repo.forge.reviews = [
      {
        on: 101,
        id: 7,
        state: "COMMENT",
        dismissed: false,
        commit_id: repo.a,
        body: approval.body,
        html_url: "http://forge.test/owner/repo/pulls/101#issuecomment-500",
        ...fields,
      },
    ];
  };

/** Two files that hold the numbers of a snapshot, a save and a browser store. */
const FORMATS_AT = (snapshot, save, database, note = "") => ({
  "src/format.ts": `export const SNAPSHOT_FORMAT = "s";\nexport const SNAPSHOT_VERSION = ${snapshot};${note}\nexport const SAVE_VERSION = ${save};\n`,
  "player/kept.ts": `const DATABASE_VERSION = ${database};\n`,
});

/** The file that holds the engine's interface level and the oldest it runs, with what `raised` and `moved` add. */
const INTERFACE_AT = (level, oldest, raised = "", moved = "") => ({
  "src/runtime/entries/abi.ts": `export const RUNTIME_ABI = ${level};${raised}\nexport const OLDEST_RUNTIME_ABI = ${oldest};${moved}\n`,
});

const REFUSALS = [
  [
    "a change whose body has no Rounds line",
    {},
    (repo) => (repo.forge.pulls[0].body = "## Scope\n\nCloses #90"),
    /^#101: its body has no "Rounds: N" line$/mu,
  ],
  [
    "two changes touching one path",
    { second: "a.txt" },
    () => {},
    /#101 and #102 both touch a\.txt/u,
  ],
  [
    "a change that moves the engine interface number to one main took since its base (#6019)",
    {
      start: { "src/runtime/entries/abi.ts": "export const RUNTIME_ABI = 16;\n" },
      extra: { "src/runtime/entries/abi.ts": "export const RUNTIME_ABI = 17;\n" },
    },
    (repo) => {
      writeFileSync(
        join(repo.work, "src/runtime/entries/abi.ts"),
        "export const RUNTIME_ABI = 17;\n",
      );
      git(repo.work, "commit", "-q", "-am", "Another contract");
      git(repo.work, "push", "-q", "origin", "main");
    },
    /^#102 moves RUNTIME_ABI from 16 to 17, but main has 17 and it builds on 16: write "= 18; \/\/ #102", or, if it changes no format itself, merge main and keep main's line \(src\/runtime\/entries\/abi\.ts\)$/mu,
  ],
  [
    "a stacked change that moves the engine interface number back below the one it builds on (#6019)",
    {
      stacked: true,
      start: { "src/runtime/entries/abi.ts": "export const RUNTIME_ABI = 16; // #90\n" },
      extra: { "src/runtime/entries/abi.ts": "export const RUNTIME_ABI = 17;\n" },
    },
    (repo) => {
      git(repo.work, "switch", "-q", "more/a");
      writeFileSync(
        join(repo.work, "src/runtime/entries/abi.ts"),
        "export const RUNTIME_ABI = 16; // #90\n",
      );
      git(repo.work, "commit", "-q", "-am", "Back to main's number");
      const head = git(repo.work, "rev-parse", "HEAD");
      git(repo.work, "push", "-q", "origin", "more/a", `${head}:refs/pull/100/head`);
      git(repo.work, "switch", "-q", "main");
      const before = repo.list.changes[2].head;
      repo.list.changes[2].head = head;
      repo.forge.pulls[2].head.sha = head;
      for (const comment of repo.forge.comments)
        comment.body = comment.body.replaceAll(before, head);
    },
    /^#100 moves RUNTIME_ABI from 17 to 16, but main has 16 and it builds on 17: write "= 18; \/\/ #100", or, if it changes no format itself, merge main and keep main's line \(src\/runtime\/entries\/abi\.ts\)$/mu,
  ],
  [
    "a change that takes an entry out and leaves the oldest interface level at that of the change below, which added one (#9492)",
    {
      stacked: true,
      start: INTERFACE_AT(8, 8),
      extraFirst: INTERFACE_AT(9, 8, " // #101"),
      extra: INTERFACE_AT(10, 9, " // #102", " // #102"),
    },
    () => {},
    /^#102: OLDEST_RUNTIME_ABI becomes 9 while RUNTIME_ABI is 10: a change that moves the oldest level leaves it at the new one: set it to 10 \(src\/runtime\/entries\/abi\.ts\)$/mu,
  ],
  [
    "a change that moves two of a file's formats and a store's own number to those main took since its base (#8139)",
    { start: FORMATS_AT(99, 9, 2), extra: FORMATS_AT(100, 10, 3) },
    (repo) => {
      for (const [path, text] of Object.entries(FORMATS_AT(100, 10, 3)))
        writeFileSync(join(repo.work, path), text);
      git(repo.work, "commit", "-q", "-am", "Another contract");
      git(repo.work, "push", "-q", "origin", "main");
      // (settings that change what `git grep` prints)
      for (const [setting, value] of [
        ["grep.lineNumber", "true"],
        ["grep.column", "true"],
        ["color.ui", "always"],
      ])
        git(repo.work, "config", setting, value);
    },
    new RegExp(
      '^#102 moves DATABASE_VERSION from 2 to 3, but main has 3 and it builds on 2: write "= 4; // #102", .* \\(player/kept\\.ts\\)\\n' +
        '#102 moves SNAPSHOT_VERSION from 99 to 100, .*: write "= 101; // #102", .* \\(src/format\\.ts\\)\\n' +
        '#102 moves SAVE_VERSION from 9 to 10, .*: write "= 11; // #102", .* \\(src/format\\.ts\\)$',
      "mu",
    ),
  ],
  ...[
    ["no pull request behind it", "", ""],
    ["the one of the number before behind it", " // #90", " // #90"],
  ].map(([what, before, after]) => [
    `a change that raises a format's number with ${what} (#9721)`,
    { start: FORMATS_AT(118, 9, 2, before), extra: FORMATS_AT(119, 9, 2, after) },
    () => {},
    /^#102 moves SNAPSHOT_VERSION from 118 to 119 without its own pull request or issue behind it: write "= 119; \/\/ #102" \(src\/format\.ts\)$/mu,
  ]),
  [
    "a change that kept its own line where main has another's of the same number (#9721)",
    { start: FORMATS_AT(119, 9, 2, " // #90"), extra: FORMATS_AT(119, 9, 2, " // #102") },
    () => {},
    /^#102 moves SNAPSHOT_VERSION from 119 to 119, but main has 119 and it builds on 119: write "= 120; \/\/ #102", or/mu,
  ],
  [
    "an approval that names another head",
    {},
    (repo) => (repo.forge.comments[0].body = "Approved at deadbeefdeadbeef."),
    /#101: the approval does not name the head/u,
  ],
  [
    "an approval on another pull request",
    {},
    (repo) => (repo.forge.comments[0].on = 100),
    /#101: the approval is a comment on \S+\/pulls\/100, not on #101/u,
  ],
  [
    "an approval at the address of a review that requests changes",
    {},
    asReview({ state: "REQUEST_CHANGES" }),
    /#101: the approval \S+#issuecomment-500 is a review in state REQUEST_CHANGES, not COMMENT or APPROVED/u,
  ],
  [
    "an approval at the address of a pending review",
    {},
    asReview({ state: "PENDING" }),
    /#101: the approval \S+#issuecomment-500 is a review in state PENDING/u,
  ],
  [
    "an approval at the address of a dismissed review",
    {},
    asReview({ state: "APPROVED", dismissed: true }),
    /#101: the approval \S+#issuecomment-500 is a dismissed review/u,
  ],
  [
    "an approval at the address of a review of an earlier commit that names the head",
    {},
    asReview({ commit_id: "0".repeat(40) }),
    /#101: the approval \S+#issuecomment-500 is a review of 0{40}, not of the head \w+/u,
  ],
  [
    "a pull request based on a branch no change listed before it has",
    {},
    (repo) => (repo.forge.pulls[1].base.ref = "fix/x"),
    /#102's base is fix\/x, neither main nor the branch of a pull request listed before it/u,
  ],
  [
    "a pull request whose head moved past the listed one",
    {},
    (repo) => (repo.forge.pulls[0].head.sha = repo.b),
    /#101's head is \w+, not the listed/u,
  ],
  [
    "a head already in main",
    {},
    (repo) => {
      const main = git(repo.bare, "rev-parse", "main");
      repo.list.changes[1].head = main;
      repo.forge.pulls[1].head.sha = main;
      repo.forge.comments[1].body = `Approved at ${main}`;
    },
    /#102: the head \w+ is already in main/u,
  ],
  [
    "a branch that exists",
    {},
    (repo) => git(repo.bare, "branch", "integration/o4-1", "main"),
    /integration\/o4-1 already exists on the forge/u,
  ],
  [
    "a branch name not of integration/<owner>-<n>",
    {},
    (repo) => (repo.list.branch = "integration/batch"),
    /"branch" is not integration\/<owner>-<n>/u,
  ],
];

for (const [name, options, edit, message] of REFUSALS)
  test(`assemble refuses ${name} and writes nothing`, async () => {
    const repo = setup(options);
    edit(repo);
    const existed = branchExists(repo, "integration/o4-1");
    const forge = fakeForge(repo.forge);
    const result = await integration(repo, forge, ["assemble", "LIST"]);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, message);
    assert.deepEqual([writes(forge), branchExists(repo, "integration/o4-1")], [[], existed]);
  });

test("a change that was stacked on one that raised a format's number and has landed is assembled as it stands (#9721)", async () => {
  const landed = FORMATS_AT(119, 9, 2, " // #90");
  await assembled({}, { start: FORMATS_AT(118, 9, 2), extra: landed }, (repo) => {
    for (const [path, text] of Object.entries(landed)) writeFileSync(join(repo.work, path), text);
    git(repo.work, "commit", "-q", "-am", "The change below (#90)");
    git(repo.work, "push", "-q", "origin", "main");
  });
});

test("a change that exports a format's number and does not raise it is assembled (#9721)", async () => {
  const number = "const DATABASE_VERSION = 2;\n";
  await assembled(
    {},
    { start: { "player/kept.ts": number }, extra: { "player/kept.ts": `export ${number}` } },
  );
});

// (first alone, as an added entry does, then with the oldest level, as one taken out does: #9492)
test("changes that move the engine interface number past main's are assembled (#6019)", async () => {
  await assembled(
    {},
    {
      stacked: true,
      start: INTERFACE_AT(16, 16),
      extraFirst: INTERFACE_AT(17, 16, " // #101"),
      extra: INTERFACE_AT(18, 18, " // #102", " // #102"),
    },
  );
});

test("drop rebuilds the branch without the change, pushes it once and rewrites the body and the list", async () => {
  const { repo, forge } = await assembled();
  const listFile = join(repo.root, "list.json");
  const result = await integration(repo, forge, ["drop", listFile, "#101"]);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.deepEqual(commitsOn(repo, "integration/o4-1"), ["Move b (#102) <Builder>"]);
  assert.deepEqual(writes(forge), ["POST /pulls", "PATCH /pulls/103"]);
  assert.doesNotMatch(forge.state.writes[1].body.body, /#101/u);
  assert.deepEqual(
    JSON.parse(readFileSync(listFile, "utf8")).changes.map((change) => change.pull),
    [102],
  );
});

/** Two changes that each add their line to `tools/README.md`, #102's after line `at` and #101's after the first. */
const lineEach = (at) => {
  const lines = Array.from({ length: 12 }, (_, line) => `- \`${line}.mjs\`: a tool\n`);
  const page = (after, name) => ({
    "tools/README.md": lines.with(after, `${lines[after]}- \`${name}.mjs\`: new\n`).join(""),
  });
  return {
    start: { "tools/README.md": lines.join("") },
    extraFirst: page(0, "one"),
    extra: page(at, "two"),
  };
};

test("two changes that Git joins in one of LINE_LISTS land together, also when the list is assembled again and one is dropped; where it finds a conflict they are refused as before (#9595)", async () => {
  for (const change of [undefined, "#101"]) {
    const { repo, forge, env, listFile } = await landable(lineEach(9));
    const page = git(repo.bare, "show", "integration/o4-1:tools/README.md");
    assert.match(page, /`one\.mjs`[^]*`two\.mjs`/u);
    const ran = async (argv) => {
      const result = await integration(repo, forge, argv, env);
      assert.deepEqual([result.status, result.stderr], [0, ""], argv[0]);
    };
    await ran(["assemble", listFile]);
    const head = git(repo.bare, "rev-parse", "integration/o4-1");
    forge.state.statuses[head] = [{ context: "CI / check (pull_request)", status: "success" }];
    await ran(change === undefined ? LAND(listFile) : ["drop", listFile, change]);
  }
  const dry = async (options) => {
    const repo = setup(options);
    return integration(repo, fakeForge(repo.forge), ["assemble", "LIST", "--dry-run"]);
  };
  const far = await dry(lineEach(9));
  assert.deepEqual([far.status, far.stderr], [0, ""]);
  assert.doesNotMatch(far.stdout, /an order to stack them in/u);
  const near = await dry(lineEach(0));
  assert.equal(near.status, 2);
  assert.equal(near.stderr, "#102 does not merge onto main cleanly: tools/README.md\n");
  assert.match(near.stdout, /^ {4}#102 conflicts with #101 in tools\/README\.md$/mu);
});

test("each of LINE_LISTS has a check that the checks before the tests run (#9595)", () => {
  const scripts = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const steps = pretestSteps(scripts, (file) =>
    readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"),
  );
  for (const [path, check] of Object.entries(LINE_LISTS)) {
    assert.ok(existsSync(new URL(`../../${path}`, import.meta.url)), path);
    assert.ok([...steps].includes(check), check);
  }
});

test("drop --dry-run and drop of an unknown change write nothing", async () => {
  const { repo, forge } = await assembled();
  const listFile = join(repo.root, "list.json");
  const before = git(repo.bare, "rev-parse", "integration/o4-1");
  const dry = await integration(repo, forge, ["drop", listFile, "102", "--dry-run"]);
  assert.deepEqual([dry.status, dry.stderr], [0, ""]);
  assert.match(dry.stdout, /Say a \(#101\)\nwould rewrite #103's body/u);
  const unknown = await integration(repo, forge, ["drop", listFile, "#7"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /no change #7; the changes: #101, #102/u);
  assert.deepEqual(
    [writes(forge), git(repo.bare, "rev-parse", "integration/o4-1")],
    [["POST /pulls"], before],
  );
  assert.equal(JSON.parse(readFileSync(listFile, "utf8")).changes.length, 2);
});

/** An assembled pull request #103 whose head passed the check, and a stand-in turn.sh. */
async function landable(setupOptions = {}, prepare = undefined) {
  const { repo, forge } = await assembled({}, setupOptions, prepare);
  const head = git(repo.bare, "rev-parse", "integration/o4-1");
  forge.state.statuses[head] = [{ context: "CI / check (pull_request)", status: "success" }];
  const turn = join(repo.root, "turn.sh");
  writeFileSync(turn, '#!/bin/sh\necho "$@" > "$TURN_OUT"\necho "holder=$2"\n');
  chmodSync(turn, 0o755);
  const env = { FORGEJO_TURN: turn, TURN_OUT: join(repo.root, "turn.out") };
  return { repo, forge, head, env, listFile: join(repo.root, "list.json") };
}

const LAND = (listFile, ...more) => [
  "land",
  listFile,
  "--holder",
  "O2",
  "--by",
  "tooling",
  ...more,
];

test("land merges with a merge commit, closes each included pull request, naming a count over its files' limit, and names the next holder", async () => {
  const { repo, forge, head, env, listFile } = await landable({
    start: { "tools/b.mjs": "b\n" },
    second: "tools/b.mjs",
  });
  // (two rounds for a tool's change, which gets one: no refusal, and the landing names it)
  forge.state.pulls.find((pull) => pull.number === 102).body = BODY.replace(
    "Rounds: 1",
    "Rounds: 2",
  );
  const first = git(repo.bare, "rev-parse", `${head}~1`);
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  const report = "Rounds 2 over its files' limit 1: an after-the-fact report (owner, 2026-12-04).";
  assert.deepEqual(forge.state.writes.slice(1, 6), [
    { method: "POST", path: "/pulls/103/merge", body: { Do: "merge", head_commit_id: head } },
    { method: "POST", path: "/issues/101/comments", body: { body: `Landed in #103 as ${first}` } },
    { method: "PATCH", path: "/pulls/101", body: { state: "closed" } },
    {
      method: "POST",
      path: "/issues/102/comments",
      body: { body: `Landed in #103 as ${head}\n\n${report}` },
    },
    { method: "PATCH", path: "/pulls/102", body: { state: "closed" } },
  ]);
  assert.equal(readFileSync(env.TURN_OUT, "utf8"), "set O2 tooling\n");
  assert.ok(
    result.stdout.includes(`#102 closed: landed as ${head}\n#102: ${report}\nholder=O2\n`),
    result.stdout,
  );
  assert.match(result.stdout, /\ncleanup of #103: /u);
});

test("a stack of three changes touching one file assembles as each one's own commits and lands", async () => {
  const { repo, forge, env, listFile } = await landable({ stacked: true });
  assert.deepEqual(commitsOn(repo, "integration/o4-1"), [
    "Say a (#101) <Builder>",
    "Move b (#102) <Builder>",
    "More a (#100) <Builder>",
  ]);
  const [first, second, third] = git(
    repo.bare,
    "rev-list",
    "--reverse",
    "main..integration/o4-1",
  ).split("\n");
  const changed = (sha) => git(repo.bare, "diff", "--name-only", `${sha}^`, sha).split("\n");
  assert.deepEqual(
    [changed(first), changed(second), changed(third)],
    [["a.txt"], ["a.txt", "b.txt"], ["a.txt", "b.txt"]],
  );
  // on the main they were built on, each landing tree matches its head's tree
  const trees = (shas) => shas.map((sha) => git(repo.bare, "rev-parse", `${sha}^{tree}`));
  assert.deepEqual(
    trees([first, second, third]),
    trees(repo.list.changes.map((change) => change.head)),
  );
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
});

/**
 * `setup`'s repository with m.txt and tools/d.mjs, and #103 (more/d, Rounds: 1) on move/b, listed: `steps` builds the
 * history in the work tree with `run` (git, a second later each time) and `commit`, then each change's branch is pushed
 * as its head.
 */
function stackWith(steps) {
  const repo = setup({ start: { "m.txt": "m\n", "tools/d.mjs": "d\n" } });
  let second = 10;
  const run = (...args) => {
    const date = `2030-01-01T00:00:${second++}Z`;
    const env = { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    return execFileSync("git", args, { cwd: repo.work, env, encoding: "utf8" }).trim();
  };
  const commit = (file, text, message) => {
    writeFileSync(join(repo.work, file), text);
    run("add", file);
    run("commit", "-q", "-m", message);
  };
  steps({ run, commit });
  repo.list.changes.push({
    pull: 103,
    approval: "http://forge.test/owner/repo/pulls/103#issuecomment-503",
  });
  repo.forge.pulls.push({
    number: 103,
    title: "Say d",
    body: "## Verification\n\nRounds: 1\n",
    base: { ref: "move/b" },
    head: { ref: "more/d" },
    labels: [],
  });
  repo.forge.comments.push({ id: 503, on: 103 });
  run("push", "-q", "origin", "main");
  for (const [index, change] of repo.list.changes.entries()) {
    const branch = repo.forge.pulls[index].head.ref;
    const sha = run("rev-parse", branch);
    run("push", "-q", "-f", "origin", branch, `${sha}:refs/pull/${change.pull}/head`);
    change.head = repo.forge.pulls[index].head.sha = sha;
    const id = Number(change.approval.split("-").at(-1));
    repo.forge.comments.find((comment) => comment.id === id).body = `Approved at ${sha}`;
  }
  repo.reorder();
  return repo;
}

/** #103 with main's change of m.txt merged in, then `own` as its m.txt if given; then main changes m.txt again. */
const mergedMain = (own) =>
  stackWith(({ run, commit }) => {
    commit("m.txt", "m, 1\n", "Change m\n\nBecause main needs it.");
    run("switch", "-q", "-c", "more/d", "move/b");
    commit("tools/d.mjs", "d, said\n", "Say d\n\nBecause more/d needs it.");
    run("merge", "-q", "--no-edit", "main");
    if (own !== undefined) commit("m.txt", own, "Change m on more/d");
    run("switch", "-q", "main");
    commit("m.txt", "m, 2\n", "Change m again");
  });

/** `assemble --local`'s commit for #103 and its output, and in `top` the files it changes and its `file`. */
async function topCommit(repo, file) {
  const result = await integration(repo, fakeForge(repo.forge), ["assemble", "LIST", "--local"]);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  // (at the start of the output, before any notice, as compiler-replay landing-submit reads it)
  const [, head] = /^(\w{40}) on main /u.exec(result.stdout);
  const at = (...args) => git(repo.checkout, ...args);
  return {
    head,
    stdout: result.stdout,
    top: {
      changed: at("diff", "--name-only", `${head}^`, head),
      [file]: at("show", `${head}:${file}`),
    },
  };
}

test("a stacked change whose head merged main squashes as what it adds beyond the head below and that main, held to its own files' Rounds limit (#5199)", async () => {
  const repo = mergedMain();
  repo.forge.pulls[2].body = "## Verification\n\nRounds: 2\n";
  const { head, stdout, top } = await topCommit(repo, "m.txt");
  assert.deepEqual(top, { changed: "tools/d.mjs", "m.txt": "m, 2" });
  assert.equal(git(repo.checkout, "log", "-1", "--format=%b", head), "Because more/d needs it.");
  assert.match(
    stdout,
    /^notice: #103: Rounds: 2 is over its files' limit: a tool for agents gets 1 review round .*\(owner, 2026-12-04\)\.$/mu,
  );
});

test("a stacked change whose head merged a main with landing merges after the head below's base squashes as its own (#5214)", async () => {
  // main lands a branch with a merge commit after move/b was cut; #103 then merges that main once
  const repo = stackWith(({ run, commit }) => {
    run("switch", "-q", "-c", "landed", "main");
    commit("l.txt", "l\n", "Add l");
    run("switch", "-q", "main");
    run("merge", "-q", "--no-ff", "--no-edit", "landed");
    run("switch", "-q", "-c", "more/d", "move/b");
    commit("tools/d.mjs", "d, said\n", "Say d\n\nBecause more/d needs it.");
    run("merge", "-q", "--no-edit", "main");
    run("switch", "-q", "main");
  });
  const { top } = await topCommit(repo, "tools/d.mjs");
  assert.deepEqual(top, { changed: "tools/d.mjs", "tools/d.mjs": "d, said" });
});

test("a stacked change's squash leaves out the main its head holds where one of two merge bases is held by the head below (#5210)", async () => {
  // move/b and, later, main merge one side commit; #103 merged main's m.txt change, which main then reverts
  const repo = stackWith(({ run, commit }) => {
    commit("m.txt", "m, 1\n", "Change m");
    run("switch", "-q", "-c", "side", "main^");
    commit("side.txt", "side\n", "Add side");
    run("switch", "-q", "move/b");
    run("merge", "-q", "--no-edit", "side");
    run("switch", "-q", "-c", "more/d", "move/b");
    commit("tools/d.mjs", "d, said\n", "Say d");
    run("merge", "-q", "--no-edit", "main");
    run("switch", "-q", "main");
    run("merge", "-q", "--no-edit", "side");
    commit("m.txt", "m\n", "Change m back");
    assert.equal(run("merge-base", "--all", "main", "more/d").split("\n").length, 2);
  });
  const { top } = await topCommit(repo, "m.txt");
  assert.deepEqual(top, { changed: "tools/d.mjs", "m.txt": "m" });
});

// A history whose stack base the tool cannot establish is refused, with its reason and paths (#5214).
const UNESTABLISHED = [
  [
    "two merge bases with main the head below does not hold, which edit one line",
    ({ run, commit }) => {
      commit("m.txt", "from x\n", "Change m");
      run("switch", "-q", "-c", "side", "main^");
      commit("m.txt", "from side\n", "Change m aside");
      run("switch", "-q", "-c", "more/d", "move/b");
      commit("tools/d.mjs", "d, said\n", "Say d");
      run("merge", "-q", "--no-edit", "main");
      run("merge", "-q", "--no-edit", "-X", "ours", "side");
      run("switch", "-q", "main");
      run("merge", "-q", "--no-edit", "-X", "ours", "side");
      commit("m.txt", "m, later\n", "Change m again");
    },
    /^#103: its head holds 2 merge bases with main that the head below does not \(\w+, \w+\), which conflict on: m\.txt \(#5214\)$/mu,
  ],
  [
    "a deletion below that the head's merge of main kept, carried through a later merge",
    ({ run, commit }) => {
      run("switch", "-q", "move/b");
      run("rm", "-q", "m.txt");
      run("commit", "-q", "-m", "Delete m");
      run("switch", "-q", "main");
      commit("m.txt", "from x\n", "Change m");
      run("switch", "-q", "-c", "side", "main^");
      commit("y.txt", "y\n", "Add y");
      run("switch", "-q", "-c", "more/d", "move/b");
      commit("tools/d.mjs", "d, said\n", "Say d");
      assert.throws(() => run("merge", "-q", "--no-edit", "main"), { status: 1 });
      run("add", "m.txt");
      run("commit", "-q", "--no-edit");
      run("merge", "-q", "--no-edit", "side");
      run("switch", "-q", "main");
      run("merge", "-q", "--no-edit", "side");
      commit("m.txt", "m\n", "Change m back");
    },
    /^#103: its head holds 2 merge bases with main that the head below does not \(\w+, \w+\), which conflict on: m\.txt \(#5214\)$/mu,
  ],
  [
    "a merge of main the head resolved to the head below's version, under a tool's Rounds limit",
    ({ run, commit }) => {
      commit("b.txt", "b, on main\n", "Change b");
      run("switch", "-q", "-c", "more/d", "move/b");
      commit("tools/d.mjs", "d, said\n", "Say d");
      run("merge", "-q", "--no-edit", "-X", "ours", "main");
      run("switch", "-q", "main");
      commit("b.txt", "b.txt\n", "Change b back");
    },
    /^#103: the main its head holds, \w+, conflicts with the head below: b\.txt \(#5214\)$/mu,
    2,
  ],
  [
    "two clean merges of main, between which main takes back a file the head below adds too, under a tool's Rounds limit",
    ({ run, commit }) => {
      run("switch", "-q", "move/b");
      commit("kept.txt", "kept\n", "Add kept");
      run("switch", "-q", "main");
      commit("kept.txt", "kept\n", "Add kept on main");
      run("switch", "-q", "-c", "more/d", "move/b");
      commit("tools/d.mjs", "d, said\n", "Say d");
      run("merge", "-q", "--no-edit", "main");
      run("switch", "-q", "main");
      run("revert", "--no-edit", "HEAD");
      run("switch", "-q", "more/d");
      run("merge", "-q", "--no-edit", "main");
      run("switch", "-q", "main");
      commit("later.txt", "later\n", "Add later");
    },
    /^#103: its own commits hold 2 merges of main \(\w+, \w+\), where one is supported \(#5214\)$/mu,
    2,
  ],
];

for (const [name, steps, message, rounds = 1] of UNESTABLISHED)
  test(`assemble refuses a stacked change with ${name} (#5210)`, async () => {
    const repo = stackWith(steps);
    repo.forge.pulls[2].body = `## Verification\n\nRounds: ${rounds}\n`;
    const result = await integration(repo, fakeForge(repo.forge), ["assemble", "LIST", "--local"]);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, message);
  });

test("a stacked change whose head merged main is refused where its own change conflicts with main's later one (#5199)", async () => {
  const repo = mergedMain("m, d\n");
  const result = await integration(repo, fakeForge(repo.forge), ["assemble", "LIST", "--local"]);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /^#103 does not merge onto main cleanly: m\.txt$/mu);
});

const LAND_REFUSALS = [
  [
    "a check that has not passed",
    ({ forge, head }) =>
      (forge.state.statuses[head] = [{ context: "CI / check (pull_request)", status: "pending" }]),
    /CI \/ check \(pull_request\) is pending on the head/u,
  ],
  ["a head without main's tip", ({ repo }) => repo.advanceMain(), /does not contain main's tip/u],
  [
    "an owner hold on an included pull request",
    ({ forge }) => forge.state.pulls[0].labels.push({ name: "owner: blocking" }),
    /#101 has "owner: blocking"/u,
  ],
  [
    "an owner hold on an issue it closes",
    ({ forge }) => forge.state.issues[0].labels.push("owner: blocking"),
    /#90 has "owner: blocking"/u,
  ],
  [
    "a branch whose commits are not the list",
    ({ repo }) => repo.list.changes.reverse(),
    /#103's commits are not the list's changes in order/u,
  ],
  [
    "an approval edited since the assembly to name another head",
    ({ forge, repo }) => (forge.state.comments[0].body = `Approved at ${repo.b}.`),
    /#101: the approval does not name the head/u,
  ],
  [
    "a landing order that does not name a change's head",
    ({ forge, repo }) => (forge.state.comments.at(-1).body = `Land #101 at ${repo.a}.`),
    /^the order does not name #102's head \w+$/mu,
  ],
  [
    "a landing order on a pull request outside the list",
    ({ forge }) => (forge.state.comments.at(-1).on = 120),
    /^the order is a comment on \S+\/pulls\/120, not on a pull request of the list$/mu,
  ],
  [
    "a landing order at a review's address, as the order is a comment",
    ({ forge }) => {
      const order = forge.state.comments.pop();
      forge.state.reviews.push({
        on: order.on,
        id: 8,
        state: "COMMENT",
        body: order.body,
        html_url: `http://forge.test/owner/repo/pulls/${order.on}#issuecomment-${order.id}`,
      });
    },
    /^the order \S+#issuecomment-600 is no comment \(a review's address\?\)/mu,
  ],
  [
    "a commit changed after the assembly under its subject and parent",
    ({ forge, repo }) => {
      git(repo.checkout, "fetch", "-q", "origin", "integration/o4-1");
      git(repo.checkout, "switch", "-q", "-c", "altered", "FETCH_HEAD~1");
      writeFileSync(join(repo.checkout, "a.txt"), "a, altered\n");
      git(repo.checkout, "commit", "-q", "-a", "--amend", "--no-edit");
      git(repo.checkout, "cherry-pick", "FETCH_HEAD");
      git(repo.checkout, "push", "-q", "-f", "origin", "HEAD:integration/o4-1");
      const head = git(repo.checkout, "rev-parse", "HEAD");
      forge.state.pulls.find((pull) => pull.number === 103).head.sha = head;
      forge.state.statuses[head] = [{ context: "CI / check (pull_request)", status: "success" }];
    },
    /#101's commit is not its approved head \w+ squashed onto the one before/u,
  ],
  [
    "a commit whose second parent is a newer main",
    ({ forge, repo }) => {
      repo.advanceMain();
      git(repo.checkout, "fetch", "-q", "origin", "main");
      const main = git(repo.checkout, "rev-parse", "FETCH_HEAD");
      git(repo.checkout, "fetch", "-q", "origin", "integration/o4-1");
      const last = git(repo.checkout, "rev-parse", "FETCH_HEAD");
      const subject = git(repo.checkout, "log", "-1", "--format=%s", last);
      const head = git(
        repo.checkout,
        "commit-tree",
        `${last}^{tree}`,
        "-p",
        `${last}^`,
        "-p",
        main,
        "-m",
        subject,
      );
      git(repo.checkout, "push", "-q", "-f", "origin", `${head}:refs/heads/integration/o4-1`);
      forge.state.pulls.find((pull) => pull.number === 103).head.sha = head;
      forge.state.statuses[head] = [{ context: "CI / check (pull_request)", status: "success" }];
    },
    /#103's commits are not one chain of single-parent commits on main's tip/u,
  ],
];

for (const [name, edit, message] of LAND_REFUSALS)
  test(`land refuses ${name} and writes nothing`, async () => {
    const setupResult = await landable();
    edit(setupResult);
    const { repo, forge, env, listFile } = setupResult;
    writeFileSync(listFile, JSON.stringify(repo.list));
    const result = await integration(repo, forge, LAND(listFile), env);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, message);
    assert.deepEqual(writes(forge), ["POST /pulls"]);
  });

test("land refuses an unknown holder, and a list without the landing order, before the forge", async () => {
  const list = {
    branch: "integration/o4-1",
    title: "Land the approved change",
    by: "Test model",
    order: "http://forge.test/owner/repo/pulls/101#issuecomment-500",
    changes: [
      {
        pull: 101,
        head: "a".repeat(40),
        approval: "http://forge.test/owner/repo/pulls/101#issuecomment-500",
      },
    ],
  };
  const forge = fakeForge({ pulls: [{ number: 102, head: { ref: list.branch } }] });
  const land = async (holder, fetch = forge.fetch) => {
    const stderr = output();
    const status = await run({
      argv: ["land", "LIST", "--holder", holder, "--by", "tooling"],
      env: FORGE_ENV,
      fetch,
      cwd: tmpdir(),
      stdout: output(),
      stderr,
      readFile: () => JSON.stringify(list),
    });
    return [status, stderr.text];
  };
  const [status, said] = await land("O3");
  assert.equal(status, 2, said);
  assert.match(said, /^--holder is one of [^\n]+\n$/u);
  assert.deepEqual(writes(forge), []);
  delete list.order;
  assert.deepEqual(await land("none", () => assert.fail("the forge was asked")), [
    2,
    '"order" is not one non-empty line\n',
  ]);
});

test("a change listed by its branch is refused before git or the forge, as land could not close it", async () => {
  const list = {
    branch: "integration/o4-1",
    title: "Land a branch",
    by: "Test model",
    changes: [{ branch: "move/b", head: "b".repeat(40), title: "Move b" }],
  };
  const stderr = output();
  const status = await run({
    argv: ["assemble", "LIST"],
    env: FORGE_ENV,
    fetch: () => assert.fail("the forge was asked"),
    cwd: tmpdir(),
    stdout: output(),
    stderr,
    readFile: () => JSON.stringify(list),
  });
  assert.equal(status, 2);
  assert.equal(
    stderr.text,
    'change 1: a change is listed by its pull request ("pull"), which land closes; open one for move/b\n',
  );
});

test("land --dry-run prints the merge and the closing comments and writes nothing", async () => {
  const { repo, forge, env, listFile } = await landable();
  const result = await integration(repo, forge, LAND(listFile, "--dry-run"), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.match(
    result.stdout,
    /would merge #103 at \w+ with a merge commit, then:\n {2}#101: "Landed in #103 as \w+", closed\n/u,
  );
  assert.deepEqual(writes(forge), ["POST /pulls"]);
  assert.equal(existsSync(env.TURN_OUT), false, "the dry run invoked the turn script");
});

test("land --holder none gives the turn back with turn.sh release NAME, which leaves a turn NAME no longer holds as it is", async () => {
  const { repo, forge, env, listFile } = await landable();
  writeFileSync(
    env.FORGEJO_TURN,
    '#!/bin/sh\necho "$@" > "$TURN_OUT"\necho "holder=b2 main=m written=1 by=b2"\nexit 3\n',
  );
  const result = await integration(
    repo,
    forge,
    ["land", listFile, "--holder", "none", "--by", "b1"],
    env,
  );
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.equal(readFileSync(env.TURN_OUT, "utf8"), "release b1\n");
  assert.match(
    result.stdout,
    /#102 closed: landed as \w+\nholder=b2 main=m written=1 by=b2\nturn: b1 does not hold it; left as it is\n/u,
  );
});

test("a turn script's output reaches the caller only through the token's redaction", async () => {
  const { repo, forge, env, listFile } = await landable();
  writeFileSync(
    env.FORGEJO_TURN,
    '#!/bin/sh\necho "$FORGEJO_TOKEN"\necho "$FORGEJO_TOKEN" >&2\nexit 1\n',
  );
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /merged, but not done; do these by hand:\n.*turn\.sh set O2 tooling: <token>\n$/u,
  );
  assert.equal(result.stdout.includes(FORGE_ENV.FORGEJO_TOKEN), false);
  assert.match(result.stdout, /^<token>$/mu);
});

const SCREEN = "tools/player-pictures/approved/start-page.tsv";
/** A 1 × 1 picture of grey `value`, and its pixel hash. */
const grey = (value) => {
  const picture = { width: 1, height: 1, rgba: Buffer.from([value, value, value, 255]) };
  return { bytes: writePng(picture), hash: pixelHash(picture) };
};

/**
 * A list whose #102 changes the Playroom (`player/x.css`), main's approved set one state with grey 10 at the phone size;
 * #102 records the greys `recorded` for it and `added` for a new state. `pictured(value)` keeps what the list lands as
 * a whole set in the store, the first state's picture a grey (null: not pictured), before the assembly with `before`;
 * `line(repo)`: a comment on #102 there before it (700).
 */
async function screened({ recorded, added, before, line, start = {}, second, files } = {}) {
  let pictured;
  const row = (value) => `360x667\t${grey(value).hash}\thttp://forge.test/owner/repo/pulls/102\n`;
  const landed = await landable(
    {
      start: {
        "player/x.css": "x\n",
        [SCREEN]: `360x667\t${grey(10).hash}\thttp://approved/1\n`,
        ...start,
      },
      second: second ?? "player/x.css",
      extra:
        recorded === undefined && added === undefined
          ? undefined
          : {
              ...(recorded === undefined ? {} : { [SCREEN]: row(recorded) }),
              ...files,
              ...(added === undefined
                ? {}
                : { [SCREEN.replace("start-page", "new-page")]: row(added) }),
            },
    },
    (repo) => {
      // (what lands: #101 and #102 together on main, whatever their commits)
      const lands = execFileSync("git", ["merge-tree", "--write-tree", repo.a, repo.b], {
        cwd: repo.work,
        encoding: "utf8",
      }).split("\n")[0];
      const inputs = inputKey(gitIn(repo.work), lands);
      pictured = (value) => {
        const folder = join(repo.root, "screens");
        mkdirSync(join(folder, "results"), { recursive: true });
        mkdirSync(join(folder, "pictures"), { recursive: true });
        for (const kept of [10, value ?? 10, added ?? 10])
          writeFileSync(join(folder, "pictures", `${grey(kept).hash}.png`), grey(kept).bytes);
        writeFileSync(
          join(folder, "results", `${inputs}.json`),
          JSON.stringify({
            job: "job1",
            inputs,
            // (a reused run, compared with an earlier main: #102's head, whose set may already hold the new picture)
            main: repo.b,
            page: "http://pictures.test/runs/job1/",
            pictures: {
              "start-page-360x667": value === null ? null : grey(value).hash,
              ...(added === undefined ? {} : { "new-page-360x667": grey(added).hash }),
            },
            missing: [],
          }),
        );
      };
      if (before !== undefined) pictured(before);
      if (line !== undefined) repo.forge.comments.push({ id: 700, on: 102, body: line(repo) });
    },
  );
  return { ...landed, pictured };
}

test("a change that may alter a picture lands only once what lands is pictured, each picture its approved row's", async () => {
  const { repo, forge, env, listFile, pictured } = await screened({ before: 10 });
  const refused = async (why) => {
    const result = await integration(repo, forge, LAND(listFile), env);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, why);
    assert.deepEqual(writes(forge), ["POST /pulls"]);
  };
  rmSync(join(repo.root, "screens"), { recursive: true });
  await refused(
    /^what lands has no pictures \(picture inputs \w{12}\): integration\.mjs check LIST asks them/mu,
  );
  pictured(99);
  await refused(
    /^what lands: 1 pictures differ from its approved rows \(start-page-360x667\): http:\/\/pictures\.test\/pairs\/\w{32}\/; /mu,
  );
  pictured(null);
  await refused(/^what lands: 1 states not pictured \(start-page-360x667\)/mu);
  pictured(10);
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.deepEqual(forge.state.writes[4].body, {
    body: `Landed in #103 as ${git(repo.bare, "rev-parse", "main^2")}`,
  });
});

test("a change to approved screens lands only once its pull request carries a line naming its head, no longer the one for a small change, and the landing names the page and records a repair's pairs once", async () => {
  const { repo, forge, env, listFile } = await screened({
    recorded: 20,
    before: 20,
    line: (repo) => `Screens: visibly broken on main, repaired at ${repo.b.slice(0, 12)}`,
  });
  const line = forge.state.comments.find((comment) => comment.id === 700);
  // a line naming an earlier head is none
  line.body = `Screens: visibly broken on main, repaired at ${repo.bFirst}`;
  const check = await integration(repo, forge, ["check", listFile], env);
  assert.equal(check.status, 2, check.stdout);
  assert.match(
    blockOf(check.stdout, "#102"),
    /^ {2}screens: 1 approved picture change \(start-page-360x667\); it lands once #102 carries the line that fits\. "Owner decision: screens approved at \w{40}": .* "Screens: visibly broken on main, repaired at \w{40}", the coordinator's: .* repairs only that\. "Screens: script text only, by <address of the owner's decision>, at \w{40}", the coordinator's: .* for the language\.$/mu,
  );
  assert.match(blockOf(check.stdout, "#101"), /^ {2}screens: no approved row changes$/mu);
  assert.match(
    check.stdout,
    /^screens of what lands: pictured by queue job job1, against main \w+: http:\/\/pictures\.test\/pairs\/\w{32}\/$/mu,
  );
  line.body = `Screens: small, pairs after landing at ${repo.b.slice(0, 12)}`;
  const refused = await integration(repo, forge, LAND(listFile), env);
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(
    refused.stderr,
    /^#102: 1 approved picture change.* Its line "Screens: small, …" no longer counts \(owner, 2026-12-23\)\.$/mu,
  );
  line.body = `Screens: visibly broken on main, repaired at ${repo.b.slice(0, 12)}`;
  // the page the owner gets shows main's approved picture beside what lands: refused while the store lacks it, landed
  // once it is kept again
  const mainPicture = join(repo.root, "screens", "pictures", `${grey(10).hash}.png`);
  rmSync(mainPicture);
  const unshown = await integration(repo, forge, LAND(listFile), env);
  assert.match(
    unshown.stderr,
    /^what lands: the page lacks main's approved pictures of start-page-360x667, not kept on this host/mu,
  );
  writeFileSync(mainPicture, grey(10).bytes);
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  const landed = forge.state.writes.find(
    (write) => write.path === "/issues/102/comments" && write.method === "POST",
  );
  const [, page] =
    /^Landed in #103 as \w+\n\nScreens: its approved pictures changed \(a visible break on main, repaired: the pairs go to the owner now\): http:\/\/pictures\.test\/(pairs\/\w{32})\/$/u.exec(
      landed.body.body,
    ) ?? [];
  assert.ok(page, landed.body.body);
  const shown = readFileSync(join(repo.root, "screens", page, "index.html"), "utf8");
  for (const kept of [10, 20]) assert.ok(shown.includes(`pictures/${grey(kept).hash}.png`));
  assert.doesNotMatch(shown, /not kept on this host/u);
  const store = { folder: join(repo.root, "screens") };
  const stamp = join(repo.root, "stamp");
  assert.match(index(store), /#102<\/a> landed as/u);
  const [pairs, ...more] = landedSince(store, stamp);
  assert.deepEqual(more, []);
  assert.match(
    pairs,
    new RegExp(
      `^\\S+Z #102 landed as \\w{40} before the owner saw it: its pairs http://pictures\\.test/${page}/$`,
      "u",
    ),
  );
  assert.deepEqual(landedSince(store, stamp), []);
});

/** `journeys.mjs` with this script of a fixture, on a line of its own where it is long, and these sizes. */
const journeys = (script, sizes = '["360x667"]') =>
  `export const SIZES = ${sizes};\nexport const FIXTURES = {\n  short: "exit\\n",\n` +
  `  "long-outcomes":${script.length > 36 ? "\n    " : " "}'${script}',\n};\n`;

test("a change of nothing but a pictured script's spelling lands by the coordinator's line that names the owner's decision, and is shown to nobody; with another file or another line of the journeys it needs the owner's look (#9644)", async () => {
  const decision = "http://forge.test/owner/repo/issues/9#issuecomment-8";
  const was = 'let pick = ["\\\'", "x"].random\\n';
  const spelled = journeys(was.replace("random", "random()"));
  const change = async (files, by = decision) => {
    const landable = await screened({
      recorded: 20,
      before: 20,
      line: (repo) => `Owner decision: screens approved at ${repo.b}`,
      start: {
        "tools/player-pictures/journeys.mjs": journeys(was),
        "package.json": "{}\n",
        "tests/fixtures/packages/debug-random/main.tease": "exit\n",
      },
      // (null: its rows alone, as where the engine draws the screen otherwise)
      second: files === null ? "src.txt" : "tests/fixtures/packages/debug-random/main.tease",
      files: files === null ? {} : { "tools/player-pictures/journeys.mjs": spelled, ...files },
    });
    const said = landable.forge.state.comments.find((comment) => comment.id === 700);
    said.body = `Screens: script text only, by ${by}, at ${landable.repo.b.slice(0, 12)}`;
    return landable;
  };
  const { repo, forge, env, listFile } = await change({});
  const landed = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([landed.status, landed.stderr], [0, ""]);
  const said = forge.state.writes.find((write) => write.path === "/issues/102/comments");
  assert.match(
    said.body.body,
    /\n\nScreens: its approved pictures changed \(only the pictured script's spelling, by the owner's decision http:\/\/forge\.test\/owner\/repo\/issues\/9#issuecomment-8\): http:\/\/pictures\.test\//u,
  );
  const store = { folder: join(repo.root, "screens") };
  assert.deepEqual(landedSince(store, join(repo.root, "stamp")), []);
  const elsewhere = "http://other.test/owner/repo/issues/9";
  for (const [files, by, why] of [
    [
      { "player/x.css": "y\n" },
      decision,
      /changes more than pictured scripts \(player\/x\.css\), so it needs/u,
    ],
    [
      { "package.json": "{ }\n" },
      decision,
      /changes more than pictured scripts \(package\.json\), so it needs/u,
    ],
    [
      { "tools/player-pictures/journeys.mjs": journeys(was, '["1280x600"]') },
      decision,
      /changes more than pictured scripts \(tools\/player-pictures\/journeys\.mjs\), so it needs/u,
    ],
    [{}, elsewhere, /it lands once #102 carries the line that fits\. [^]* for the language\.$/mu],
    [null, decision, /the change changes no pictured script, so it needs/u],
  ]) {
    const other = await change(files, by);
    const refused = await integration(other.repo, other.forge, LAND(other.listFile), other.env);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, why);
  }
});

test("a change that only adds pictures lands without a line, recorded for the owner; one that alters an approved picture too needs the line", async () => {
  const { repo, forge, env, listFile } = await screened({ added: 30, before: 10 });
  const check = await integration(repo, forge, ["check", listFile], env);
  assert.match(
    blockOf(check.stdout, "#102"),
    /^ {2}screens: 1 new picture, no approved one changed: a new design needs the owner's look at its prototype, which this does not check$/mu,
  );
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  const said = forge.state.writes.find((write) => write.path === "/issues/102/comments");
  assert.match(
    said.body.body,
    /\n\nScreens: 1 new picture, no approved one changed; the owner sees them now: http:\/\/pictures\.test\/pairs\/\w{32}\/$/u,
  );
  const store = { folder: join(repo.root, "screens") };
  assert.equal(landedSince(store, join(repo.root, "stamp")).length, 1);

  const both = await screened({
    recorded: 20,
    added: 30,
    before: 20,
    line: (repo) => `Screens: visibly broken on main, repaired at ${repo.b}`,
  });
  both.forge.state.comments.find((comment) => comment.id === 700).body = "Read.";
  const refused = await integration(both.repo, both.forge, LAND(both.listFile), both.env);
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(
    refused.stderr,
    /^#102: 1 approved picture change \(start-page-360x667\), 1 new picture; it lands once #102 carries the line/mu,
  );
});

/** A folder a pictures job leaves as its out/: the one state's picture, main's approved one, with this `outcome`. */
function taken(repo, outcome) {
  const folder = join(repo.root, `taken-${outcome}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "start-page-360x667.png"), grey(10).bytes);
  writeFileSync(
    join(folder, "pictures.json"),
    JSON.stringify({
      expected: ["start-page-360x667"],
      whole: true,
      outcomes: [{ state: "start-page", size: "360x667", outcome, error: "timeout" }],
    }),
  );
  return folder;
}

test("check asks the queue once for the pictures of what lands, again where a state was not pictured, and waits for them beside its quick checks, naming the job, before it judges them (#7677); a job not ended by then is refused", async () => {
  const screen = await screened({ before: 10 });
  const { repo, forge, listFile } = screen;
  rmSync(join(repo.root, "screens"), { recursive: true });
  const check = (env) => integration(repo, forge, ["check", listFile], { ...screen.env, ...env });
  const waiting = await check({ QUEUE_NEVER: "1" });
  const [, first] =
    /refused: what lands: its pictures, queue job (fake\d+), have not ended: check again once they have/u.exec(
      waiting.stdout,
    ) ?? [];
  assert.ok(first, waiting.stdout);
  assert.equal(waiting.status, 3);
  assert.match(
    waiting.stderr,
    new RegExp(
      `^check waits at most 15 min for its queue jobs: .+, ${first} \\(pictures\\)$`,
      "mu",
    ),
  );
  const failed = await check({ QUEUE_ENDS: "1", QUEUE_PICTURES: taken(repo, "failed") });
  const [, second] =
    new RegExp(
      `queue job ${first} did not picture start-page-360x667; queue job (fake\\d+) takes them; check again once`,
      "u",
    ).exec(failed.stdout) ?? [];
  assert.ok(second, failed.stdout);
  assert.equal(failed.status, 3);
  // the newest job decides, whichever order the queue lists them in (#7589): the second job is put back to running
  // before each order
  const state = join(`${placesOf(repo).SX_JOB}.jobs`, second, "state.json");
  const running = readFileSync(state, "utf8");
  for (const order of [{ QUEUE_OLDEST_FIRST: "1" }, {}]) {
    writeFileSync(state, running);
    rmSync(join(repo.root, "screens"), { recursive: true, force: true });
    const judged = await check({
      ...order,
      QUEUE_ENDS: "1",
      QUEUE_PICTURES: taken(repo, "pictured"),
    });
    assert.match(
      judged.stdout,
      new RegExp(`^screens of what lands: pictured by queue job ${second}, `, "mu"),
    );
    assert.doesNotMatch(judged.stdout, /refused: what lands/u);
  }
  const submits = readFileSync(`${placesOf(repo).SX_JOB}.queue`, "utf8")
    .split("\n")
    .filter((line) => line.includes('"submit"') && line.includes("landing-screens-"));
  assert.equal(submits.length, 2);
});

test("check judges the newest whole set of pictures where a newer job of the same inputs pictured fewer (a timeout), and asks the queue for none (#7589)", async () => {
  const { repo, forge, env, listFile } = await screened({ before: 10 });
  rmSync(join(repo.root, "screens"), { recursive: true });
  const first = await integration(repo, forge, ["check", listFile], {
    ...env,
    QUEUE_PICTURES: taken(repo, "pictured"),
  });
  const [, whole] = /pictured by queue job (fake\d+), /u.exec(first.stdout) ?? [];
  assert.ok(whole, first.stdout);
  rmSync(join(repo.root, "screens", "results"), { recursive: true });
  const jobs = placesOf(repo).SX_JOB + ".jobs";
  // a later job of the same name and inputs that timed out
  const later = "fake9999";
  cpSync(join(jobs, whole), join(jobs, later), { recursive: true });
  const state = JSON.parse(readFileSync(join(jobs, later, "state.json"), "utf8"));
  writeFileSync(
    join(jobs, later, "state.json"),
    JSON.stringify({
      ...state,
      id: later,
      submitted: 9999,
      state: "failed",
      result_dir: join(jobs, later),
    }),
  );
  cpSync(taken(repo, "failed"), join(jobs, later, "out"), { recursive: true });
  const second = await integration(repo, forge, ["check", listFile], env);
  assert.match(
    second.stdout,
    new RegExp(`^screens of what lands: pictured by queue job ${whole}, `, "mu"),
  );
  const submits = readFileSync(`${placesOf(repo).SX_JOB}.queue`, "utf8")
    .split("\n")
    .filter((line) => line.includes('"submit"') && line.includes("landing-screens-"));
  assert.equal(submits.length, 1);
});

test("check takes no pictures for a landing that changes no Playroom file, such as a compiler change, though main has an approved set (the owner, 2026-12-21)", async () => {
  for (const second of ["src/x.ts", "player/README.md"]) {
    const { repo, forge, env, listFile } = await landable({
      start: { [second]: "x\n", [SCREEN]: `360x667\t${grey(10).hash}\thttp://approved/1\n` },
      second,
    });
    const check = await integration(repo, forge, ["check", listFile], env);
    assert.match(
      check.stdout,
      /^screens: no Playroom file changes, so no pictures \(the owner, 2026-12-21\)$/mu,
    );
    assert.doesNotMatch(check.stdout, /screens of what lands|takes them/u);
    const queue = `${placesOf(repo).SX_JOB}.queue`;
    const submits = existsSync(queue)
      ? readFileSync(queue, "utf8")
          .split("\n")
          .filter((line) => line.includes('"submit"') && line.includes("landing-screens-"))
      : [];
    assert.equal(submits.length, 0);
  }
});

test("a landing that changes a dependency file wants pictures (a Vue or Tailwind update may change a screen)", async () => {
  const repo = setup({
    start: { "package.json": "{}\n", [SCREEN]: `360x667\t${grey(10).hash}\thttp://approved/1\n` },
    second: "package.json",
  });
  const result = await integration(repo, fakeForge(repo.forge), ["assemble", "LIST"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^the pictures of what lands, queue job fake0001, have not ended/mu);
});

test("assemble pushes where main moved since check and what lands has no pictures yet: it asks the queue for them once and names the job, whose pictures land judges; pictures that differ still refuse before the push", async () => {
  const { repo, forge, listFile, ...screen } = await screened({ before: 10 });
  const run = (argv, env) => integration(repo, forge, argv, { ...screen.env, ...env });
  const head = () => git(repo.bare, "rev-parse", "integration/o4-1");
  const pushed = head();
  screen.pictured(99);
  const differs = await run(["assemble", listFile]);
  assert.equal(differs.status, 2);
  assert.match(differs.stderr, /^what lands: 1 pictures differ from its approved rows/mu);
  assert.equal(head(), pushed);
  // (also where the set lacks another state, which the queue takes again)
  const results = join(repo.root, "screens", "results");
  const [stored] = readdirSync(results);
  const partial = JSON.parse(readFileSync(join(results, stored), "utf8"));
  partial.pictures["start-page-720x1280"] = null;
  writeFileSync(join(results, stored), JSON.stringify(partial));
  const lacks = await run(["assemble", listFile], { QUEUE_NEVER: "1" });
  assert.equal(lacks.status, 2, lacks.stdout);
  assert.match(lacks.stderr, /^what lands: 1 pictures differ .+\(start-page-360x667\)/mu);
  assert.equal(head(), pushed);
  rmSync(join(repo.root, "screens"), { recursive: true });
  const queued = { QUEUE_NEVER: "1" };
  for (const time of ["asked", "taken over"]) {
    const built = await run(["assemble", listFile], queued);
    assert.equal(built.status, 0, `${time}: ${built.stderr}`);
    assert.match(
      built.stdout,
      /\nthe pictures of what lands, queue job fake0001, have not ended: land judges them\n$/u,
    );
  }
  forge.state.statuses[head()] = [{ context: "CI / check (pull_request)", status: "success" }];
  const early = await run(LAND(listFile), queued);
  assert.equal(early.status, 2);
  assert.match(early.stderr, /^what lands: its pictures, queue job fake0001, have not ended/mu);
  const queue = placesOf(repo);
  execFileSync(queue.SX_JOB, ["wait", "fake0001", "--max", "1m"], {
    env: { ...process.env, SX_JOB: queue.SX_JOB, QUEUE_PICTURES: taken(repo, "pictured") },
  });
  const landed = await run(LAND(listFile));
  assert.equal(landed.status, 0, landed.stderr);
  assert.ok(writes(forge).includes("POST /pulls/103/merge"));
});

// (the owner, 2026-12-21: the comparison belongs to the review; main may move after it by a change no picture shows)
test("check takes the pictures of the review of the list's one Playroom change where each is an approved row of what lands, and asks the queue where one is not", async () => {
  // #102's review pictured its head on an earlier main
  const reviewed = (repo, value) => {
    const folder = join(repo.root, "screens");
    mkdirSync(join(folder, "runs", "review1"), { recursive: true });
    mkdirSync(join(folder, "heads"), { recursive: true });
    mkdirSync(join(folder, "pictures"), { recursive: true });
    for (const kept of [10, value])
      writeFileSync(join(folder, "pictures", `${grey(kept).hash}.png`), grey(kept).bytes);
    writeFileSync(
      join(folder, "runs", "review1", "result.json"),
      JSON.stringify({
        job: "review1",
        inputs: "reviewed-tree",
        main: repo.a,
        head: repo.b,
        page: "http://pictures.test/runs/review1/",
        pictures: { "start-page-360x667": grey(value).hash },
        missing: [],
      }),
    );
    writeFileSync(
      join(folder, "heads", `${inputKey(gitIn(repo.work), repo.b)}.json`),
      JSON.stringify({ job: "review1" }),
    );
  };
  const { repo, forge, env, listFile } = await landable(
    {
      start: { "player/x.css": "x\n", [SCREEN]: `360x667\t${grey(10).hash}\thttp://approved/1\n` },
      second: "player/x.css",
    },
    (repo) => reviewed(repo, 10),
  );
  const check = await integration(repo, forge, ["check", listFile], env);
  assert.match(
    check.stdout,
    /^screens of what lands: the pictures of #102's review at \w+, taken by queue job review1, against main \w+: http:\/\/pictures\.test\/pairs\/\w{32}\/$/mu,
  );
  assert.doesNotMatch(check.stdout, /takes them|refused: what lands/u);
  reviewed(repo, 99);
  const again = await integration(repo, forge, ["check", listFile], env);
  assert.match(again.stdout, /queue job fake\d+ takes them/u);
});

const index = (store) => readFileSync(join(store.folder, "index.html"), "utf8");

const short = (sha) => sha.slice(0, 10);

/** A ci.yml run `seconds` long on `sha`, of pull request `pull` titled `title` into `base`, or a manual one. */
const ciRun = (id, sha, seconds, { pull = 1, base = "main", title = "A change", event } = {}) => ({
  id,
  index_in_repo: id,
  commit_sha: sha,
  workflow_id: "ci.yml",
  event: event ?? "pull_request",
  status: title.startsWith("WIP:") ? "failure" : "success",
  started: new Date(Date.UTC(2026, 10, 28, 12)).toISOString(),
  stopped: new Date(Date.UTC(2026, 10, 28, 12, 0, seconds)).toISOString(),
  event_payload: JSON.stringify(
    event === undefined ? { pull_request: { number: pull, title, base: { ref: base } } } : {},
  ),
  jobs: [],
});
// Main's passed runs, median 7:00, and one into another base that does not count.
const MAIN_RUNS = [
  ciRun(1, "c".repeat(40), 400),
  ciRun(2, "d".repeat(40), 420),
  ciRun(3, "e".repeat(40), 900, { base: "other" }),
  ciRun(5, "0".repeat(40), 440),
];
/** The lines `check` prints for change `key`, up to the next change's. */
const blockOf = (stdout, key) =>
  stdout.split(/^(?=#\d+ )/mu).find((block) => block.startsWith(`${key} `));

test("check prints each change's checklist items and the other pull requests on its files, and writes nothing", async () => {
  const repo = setup();
  repo.list.changes[0].reviewed = repo.a;
  // #102 rebased onto a newer main after its review: the same content
  repo.advanceMain();
  git(repo.work, "switch", "-q", "move/b");
  git(repo.work, "rebase", "-q", "main");
  const rebased = git(repo.work, "rev-parse", "HEAD");
  git(repo.work, "push", "-q", "-f", "origin", "move/b", `${rebased}:refs/pull/102/head`);
  Object.assign(repo.list.changes[1], { head: rebased, reviewed: repo.b });
  repo.forge.pulls[1].head.sha = rebased;
  repo.forge.comments[1].body = `Approved at ${rebased}`;
  repo.reorder();
  const head = { ref: "other/b", sha: repo.b };
  const other = { number: 120, title: "Elsewhere", merge_base: repo.started, head };
  // #101's own run, and a later manual run on its head that is not its check
  const runs = [
    ...MAIN_RUNS,
    ciRun(6, repo.a, 601, { pull: 101 }),
    ciRun(7, rebased, 450, { pull: 102 }),
    ciRun(9, repo.a, 120, { event: "workflow_dispatch" }),
  ];
  const forge = fakeForge({ ...repo.forge, pulls: [...repo.forge.pulls, other], runs });
  // a fetch whoever lands holds to merge stays where it was
  git(repo.checkout, "fetch", "-q", "origin", "refs/pull/101/head");
  const held = readFileSync(join(repo.checkout, ".git/FETCH_HEAD"), "utf8");
  const result = await integration(repo, forge, ["check", "LIST"]);
  assert.deepEqual([result.status, result.stderr], [0, WAITS]);
  assert.equal(readFileSync(join(repo.checkout, ".git/FETCH_HEAD"), "utf8"), held);
  const main = git(repo.bare, "rev-parse", "main");
  const before = git(repo.bare, "rev-parse", "main~1");
  for (const line of [
    `#101 "Say a": head ${short(repo.a)} into main, from main ${short(before)} (1 commit behind main's tip)`,
    "  diff --check: clean",
    "  scan: none",
    "  baseline inputs: neither main nor the head has tests/families/baseline-inputs.txt",
    "  over 2000 lines: none grown",
    "  since reviewed: none, the head is the reviewed head",
    "  body: Scope, Verification (not Problem, Change, Scope, Verification); Rounds: 2",
    // (each issue a closing keyword names inside a line alone, once: meant, denied or quoted, for whoever lands to judge)
    ...[
      [93, "Says a, closes #93"],
      [94, "This does not close #94"],
      [95, "> Closes #95"],
    ].map(
      ([issue, words]) =>
        `  leaves #${issue} open, as its closing keyword begins no line or sentence (right where it is only mentioned): "${words}"`,
    ),
    `#102 "Move b": head ${short(rebased)} into main, from main ${short(main)} (main's tip)`,
    `  since reviewed ${short(repo.b)}: the same content`,
    "  body: Problem, Change, Scope, Verification; Rounds: 1",
    '  leaves #92 open, as its closing keyword begins no line or sentence (right where it is only mentioned): "Move it, before the next pull request, which closes #92"',
    'other open pull requests on these files: \n  #120 other/b "Elsewhere": b.txt',
  ])
    assert.ok(result.stdout.includes(`${line}\n`), `${line}\nnot in:\n${result.stdout}`);
  // (an issue that a line of this body, or of another change of the list, closes is not named for a mention of it)
  assert.equal([...result.stdout.matchAll(/^ {2}leaves #/gmu)].length, 4);
  for (const [key, line] of [
    ["#101", "  CI: 10:01 success (run 6), 43.1% over main's median: a clear rise, over 40%"],
    ["#102", "  CI: 7:30 success (run 7), 7.2% over main's median"],
  ])
    assert.ok(
      blockOf(result.stdout, key).includes(`${line}\n`),
      `${key}: ${line}\n${result.stdout}`,
    );
  assert.ok(
    result.stdout.includes(
      "CI on main: median 7:00 of the latest 3 passed runs into main (6:40 to 7:20); a run over 40% above it is marked\n",
    ),
  );
  assert.match(result.stdout, /^order: \S+#issuecomment-600$/mu);
  assert.match(
    result.stdout,
    /^left to whoever lands, as the merge checklist assigns each: whether each approval approves its head and the order is the coordinator's; .*; the evidence manifest of #101, #102 where its route has evidence beyond CI$/mu,
  );
  assert.deepEqual([writes(forge), branchExists(repo, "integration/o4-1")], [[], false]);
});

test("check verifies each listed evidence folder's manifest, and fails a file missing or differing and a folder without one", async () => {
  const repo = setup();
  const folder = (name, files) => {
    const path = join(repo.root, name);
    mkdirSync(path);
    for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
    execFileSync("sh", ["-c", "sha256sum -- * > SHA256SUMS"], { cwd: path });
    return path;
  };
  const good = folder("good", { "a.txt": "a\n", "b.txt": "b\n" });
  // (a log of commands no manifest lists may grow)
  writeFileSync(join(good, "commands.md"), "- one\n");
  const bad = folder("bad", { "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" });
  writeFileSync(join(bad, "a.txt"), "a, changed\n");
  rmSync(join(bad, "b.txt"));
  repo.list.changes[0].evidence = good;
  repo.list.changes[1].evidence = bad;
  const forge = fakeForge(repo.forge);
  const result = await integration(repo, forge, ["check", "LIST"]);
  assert.equal(result.status, 2, result.stderr);
  assert.ok(
    blockOf(result.stdout, "#101").includes(`  evidence: ${good}: 2 files verify\n`),
    result.stdout,
  );
  assert.ok(
    blockOf(result.stdout, "#102").includes(
      `  evidence: ${bad}: fails: a.txt: FAILED; b.txt: FAILED open or read; sha256sum: b.txt: No such file or directory\n`,
    ),
    result.stdout,
  );
  // every change lists its folder: nothing of the manifest is left to whoever lands
  assert.match(
    result.stdout,
    /^left to whoever lands, .*\(what came since the order is listed above\)$/mu,
  );
  rmSync(join(good, "SHA256SUMS"));
  repo.list.changes[1].evidence = join(repo.root, "none");
  const missing = await integration(repo, forge, ["check", "LIST"]);
  assert.equal(missing.status, 2, missing.stderr);
  for (const [key, line] of [
    ["#101", `  evidence: ${good}: fails: sha256sum: SHA256SUMS: No such file or directory\n`],
    ["#102", `  evidence: ${join(repo.root, "none")}: no such folder\n`],
  ])
    assert.ok(blockOf(missing.stdout, key).includes(line), missing.stdout);
  assert.deepEqual(writes(forge), []);
});

test("check leaves a manifest's rows of the list itself and of commands.md, which change until the landing, out of the count, and names them; another file of the list's name counts (#7523, Q-874)", async () => {
  const repo = setup();
  const evidence = join(repo.root, "evidence");
  mkdirSync(join(evidence, "landing"), { recursive: true });
  mkdirSync(join(evidence, "old"));
  const listFile = join(evidence, "landing/list.json");
  repo.list.changes[0].evidence = evidence;
  const write = (name, text) => writeFileSync(join(evidence, name), text);
  for (const name of ["a.txt", "commands.md", "landing/list.json", "old/list.json"])
    write(name, "1\n");
  execFileSync(
    "sh",
    ["-c", "sha256sum a.txt ./commands.md landing/list.json old/list.json > SHA256SUMS"],
    { cwd: evidence },
  );
  write("commands.md", "2\n");
  writeFileSync(listFile, JSON.stringify(repo.list));
  const checked = async () => {
    const result = await integration(repo, fakeForge(repo.forge), ["check", listFile]);
    return [result.status, /^ {2}evidence: (.*)$/mu.exec(result.stdout)?.[1]];
  };
  const left = "; not counted, as changed until the landing: ./commands.md, landing/list.json";
  assert.deepEqual(await checked(), [0, `${evidence}: 2 files verify${left}`]);
  write("old/list.json", "2\n");
  assert.deepEqual(await checked(), [
    2,
    `${evidence}: fails: old/list.json: FAILED; sha256sum: WARNING: 1 computed checksum did NOT match${left}`,
  ]);
});

test("check names a missing landing order beside the rest, all changes approved; assemble refuses it before it pushes (Q-872)", async () => {
  const repo = setup();
  delete repo.list.order;
  const forge = fakeForge(repo.forge);
  const checked = await integration(repo, forge, ["check", "LIST"]);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.match(checked.stdout, /^#102 [^]*^order: none listed yet$/mu);
  for (const more of [["--dry-run"], []]) {
    const refused = await integration(repo, forge, ["assemble", "LIST", ...more]);
    assert.deepEqual([refused.status, refused.stderr], [2, 'no "order" listed yet\n']);
  }
  assert.deepEqual(writes(forge), []);
});

test("check names a refusal, a failed diff --check, the scan's lines, baseline inputs, a long file, the change since review and that no other pull request shares its files", async () => {
  const token = `ghp_${"a".repeat(30)}`;
  const lines = Array.from({ length: 20 }, (_, at) => `line ${at + 1}`);
  const changed = lines.map((line, at) =>
    // line 2 reads like a record of Git's, which Git then copies
    at === 1 ? " \tline 2:1: trailing whitespace." : at === 17 ? "console.log(1);  " : line,
  );
  const repo = setup({
    inputs: ["b.txt"],
    start: { "src/debug.mjs": `${lines.join("\n")}\n` },
    extra: {
      "big.txt": "x\n".repeat(2001),
      "src/debug.mjs": `${changed.join("\n")}\n`,
      // a path that begins with "+", as Git's copy of a source line does
      "+key.mjs": `const k = '${token}';  \n`,
    },
  });
  repo.list.changes[1].reviewed = repo.bFirst;
  repo.forge.comments[0].body = "Approved.";
  const forge = fakeForge(repo.forge);
  const result = await integration(repo, forge, ["check", "LIST"]);
  assert.equal(result.status, 2, result.stderr);
  for (const line of [
    `refused: #101: the approval does not name the head ${repo.a}`,
    "  diff --check: fails at +key.mjs:1 (trailing whitespace), src/debug.mjs:2 (space before tab in indent), " +
      "src/debug.mjs:18 (trailing whitespace)",
    "  scan: 2, read each: +key.mjs:1 a GitHub token | src/debug.mjs:18 console.log(1);",
    "  baseline inputs: 1 of 4 files: b.txt",
    "  over 2000 lines: big.txt 2001 (new)",
    `  since reviewed ${short(repo.bFirst)}: 3 files changed, 2004 insertions(+), 2 deletions(-): +key.mjs, big.txt, src/debug.mjs`,
    'adoption: the landing moves main\'s baseline key and LIST names no "adopt" campaign; cleanup will leave the adoption',
    "other open pull requests on these files: none",
  ])
    assert.ok(result.stdout.includes(`${line}\n`), `${line}\nnot in:\n${result.stdout}`);
  assert.equal(result.stdout.includes(token), false, "the scan printed a secret");
  // without the refusal, the failed diff --check alone gives exit 2
  forge.state.comments[0].body = `Approved at ${repo.a}`;
  const approved = await integration(repo, forge, ["check", "LIST"]);
  assert.deepEqual([approved.status, /^refused: /mu.test(approved.stdout)], [2, false]);
  assert.deepEqual(writes(forge), []);
});

/**
 * A stand-in sx-fill: baseline-status says complete once adopt or carry has run (carry refuses a commit without a store,
 * `carries: false`), a capped store (`capped`) only with --capped,
 * as sx-fill does; each call's words in `<script>.calls`. `replayed`: adopt fails, and stored this commit's key alone,
 * from which alone carry then works; `isStored`: that commit's store was complete before.
 */
function fakeSxFill(repo, { capped = false, carries = true, replayed, isStored = false } = {}) {
  const script = placesOf(repo).SX_FILL;
  const complete = capped
    ? '[ "$3" = --capped ] && { echo "complete, capped at 256"; exit 0; }; echo "its capped store only"; exit 1'
    : "echo complete; exit 0";
  writeFileSync(
    script,
    '#!/bin/sh\necho "$*" >> "$0.calls"\ncase "$1" in\n' +
      `  baseline-status) ${replayed === undefined ? "" : `[ "$2" = ${replayed} ] && ${isStored ? "" : '[ -e "$0.replay" ] && '}exit 0; `}` +
      `[ -e "$0.adopted" ] && { ${complete}; }; echo "not complete"; exit 1 ;;\n` +
      (replayed === undefined
        ? '  adopt) touch "$0.adopted"; echo adopted; exit 0 ;;\n'
        : `  adopt) touch "$0.replay"; echo "one job refused"; exit 1 ;;\n  carry) [ "$2" = ${replayed} ] || { echo "no store"; exit 1; } ;;\nesac\ncase "$1" in\n`) +
      `  carry) ${carries ? 'touch "$0.adopted"; echo carried; exit 0' : "echo no store; exit 1"} ;;\nesac\nexit 2\n`,
  );
  chmodSync(script, 0o755);
  return () => readFileSync(`${script}.calls`, "utf8").trim().split("\n");
}

test("check holds a stacked change's Rounds line to its own files, from the change it is stacked on, and notes a count over their limit without refusing it", async () => {
  const repo = setup({ start: { "tools/c.mjs": "c\n" } });
  // #103 on move/b changes only a tool, though the change below it changes b.txt
  git(repo.work, "switch", "-q", "-c", "tools/c", "move/b");
  writeFileSync(join(repo.work, "tools/c.mjs"), "c, said\n");
  git(repo.work, "commit", "-q", "-am", "Say c");
  const c = git(repo.work, "rev-parse", "HEAD");
  git(repo.work, "push", "-q", "origin", "tools/c", `${c}:refs/pull/103/head`);
  repo.list.changes.push({
    pull: 103,
    head: c,
    approval: "http://forge.test/owner/repo/pulls/103#issuecomment-503",
  });
  repo.forge.pulls.push({
    number: 103,
    title: "Say c",
    body: "## Verification\n\nRounds: 2\n",
    base: { ref: "move/b" },
    head: { ref: "tools/c", sha: c },
    labels: [],
  });
  repo.forge.comments.push({ id: 503, on: 103, body: `Approved at ${c}` });
  repo.reorder();
  const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST"]);
  assert.match(
    result.stdout,
    /^notice: #103: Rounds: 2 is over its files' limit: a tool for agents gets 1 review round /mu,
  );
  assert.doesNotMatch(result.stdout, /^refused: /mu);
});

test("check refuses a change while the builder or the reviewer has not answered an item of its reading list, its own alone where it is stacked, and asks none opened before the list (#9676)", async () => {
  const repo = setup({ start: { "tools/c.mjs": "" } });
  const grown = (name) => `export function ${name}(a) {\n${"  if (a) a();\n".repeat(21)}}\n`;
  const NEW = 1_000_000;
  const heads = [
    [103, "tools/c", "move/b", { "tools/c.mjs": grown("below") }],
    [NEW, "tools/d", "tools/c", { "tools/d.mjs": grown("above") }],
  ].map(([number, branch, on, files]) => {
    git(repo.work, "switch", "-q", "-c", branch, on);
    for (const [path, text] of Object.entries(files)) writeFileSync(join(repo.work, path), text);
    git(repo.work, "add", "-A");
    git(repo.work, "commit", "-q", "-m", branch);
    const sha = git(repo.work, "rev-parse", "HEAD");
    git(repo.work, "push", "-q", "origin", branch, `${sha}:refs/pull/${number}/head`);
    const approval = `http://forge.test/owner/repo/pulls/${number}#issuecomment-${number + 400}`;
    repo.list.changes.push({ pull: number, head: sha, approval });
    repo.forge.pulls.push({
      number,
      title: branch,
      body: "## Verification\n\nRounds: 1\n",
      base: { ref: on },
      head: { ref: branch, sha },
      merge_base: repo.started,
      labels: [],
    });
    repo.forge.comments.push({ id: number + 400, on: number, body: `Approved at ${sha}` });
    return sha;
  });
  repo.reorder();
  const check = async (...bodies) => {
    const comments = bodies.map((body, at) => ({ id: 2 * NEW + at, on: NEW, body }));
    const forge = fakeForge({ ...repo.forge, comments: [...repo.forge.comments, ...comments] });
    const { status, stdout } = await integration(repo, forge, ["check", "LIST"]);
    assert.ok(
      blockOf(stdout, "#103").includes("\n  reading list: 1 item, not asked: opened before it\n"),
      stdout,
    );
    return { status, said: blockOf(stdout, `#${NEW}`) };
  };
  const asked = (by) =>
    `  Reading list ${short(heads[1])} on ${short(heads[0])}: 1 item, answered by the ${by}\n` +
    "  1. above (tools/d.mjs:1): 22 branches, new or under another name\n     -> \n";

  const none = await check();
  assert.equal(none.status, 2);
  assert.match(
    none.said,
    /^ {2}refused: reading list: 1 item, 1 without the builder's answer, 1 without the reviewer's answer\. /mu,
  );
  assert.ok(none.said.includes(asked("builder") + asked("reviewer")), none.said);
  // (as the refusal prints it, its indent included)
  const answer = (by) => asked(by).replace("-> ", "-> stays: one flat list");
  const one = await check(answer("builder"));
  assert.equal(one.status, 2);
  assert.ok(!one.said.includes(asked("builder")) && one.said.includes(asked("reviewer")), one.said);
  const both = await check(answer("builder"), answer("reviewer"));
  assert.equal(both.status, 0, both.said);
  assert.match(both.said, /^ {2}reading list: 1 item, answered by the builder and the reviewer$/mu);
  // (a read that fails fails the item, and the rest of the report still comes)
  const forge = fakeForge(repo.forge);
  const fetch = (url, ...rest) =>
    String(url).includes(`/issues/${NEW}/comments`)
      ? Promise.resolve(new Response("{}", { status: 404 }))
      : forge.fetch(url, ...rest);
  const unread = await integration(repo, { ...forge, fetch }, ["check", "LIST"]);
  assert.equal(unread.status, 2);
  assert.match(blockOf(unread.stdout, `#${NEW}`), /^ {2}reading list: not read: [^]*^ {2}body: /mu);
});

test("check says when a head has no run of its pull request, or only a draft's, also for a change that does not merge", async () => {
  const repo = setup({ second: "a.txt", inputs: ["a.txt"] });
  const runs = [
    ...MAIN_RUNS,
    ciRun(6, repo.a, 601, { event: "workflow_dispatch" }),
    ciRun(8, repo.b, 2, { pull: 102, title: "WIP: Move b" }),
  ];
  const result = await integration(repo, fakeForge({ ...repo.forge, runs }), ["check", "LIST"]);
  assert.ok(
    blockOf(result.stdout, "#101").includes("  CI: no run of #101 on the head\n"),
    result.stdout,
  );
  const refused = blockOf(result.stdout, "#102");
  assert.match(refused, /^ {2}(?:merges: no|not judged)/mu);
  assert.ok(
    refused.includes("  CI: no run of #102 on the head but a draft's, which runs no check\n"),
    result.stdout,
  );
  // #101 alone moves the key: no adoption is judged for a list that does not build (#5182)
  assert.match(result.stdout, /^adoption: not judged: LIST does not build \(above\)$/mu);
});

test("check runs each landing commit's quick checks as a queue job on main's tip, a later change's naming only its own files, fails a squash that fails a check its branch passed, and says why the checks cannot start; the next check runs those again, but takes findings as they stand", async () => {
  // a stand-in doc-link check: each path links.txt names is in the tree
  const docLinks =
    'import { existsSync, readFileSync } from "node:fs";\nconst gone = existsSync("links.txt") ? ' +
    'readFileSync("links.txt", "utf8").split("\\n").filter((path) => path !== "" && !existsSync(path)) : [];\n' +
    "for (const path of gone) console.log(`links.txt: no ${path}`);\nprocess.exitCode = gone.length;\n";
  const repo = setup({
    quick: true,
    start: {
      "gone.txt": "g\n",
      "tools/repository-checks/doc-links.mjs": docLinks,
      "tools/repository-checks/em-dashes.mjs": readFileSync(
        new URL("../repository-checks/em-dashes.mjs", import.meta.url),
        "utf8",
      ),
      "tools/repository-checks/readme-paths.mjs": "\n",
      "tests/families/baseline-inputs.mjs": "\n",
      "tools/check/player-readers.mjs": "\n",
      "tools/oxlint/comments/check-comment-forecasts.mjs": "\n",
    },
    extra: { "links.txt": "gone.txt\n" },
  });
  const forge = fakeForge(repo.forge);
  const check = () =>
    integration(repo, forge, ["check", "LIST"], {
      QUICK_TOOL: tool,
      TMPDIR: environment.TMPDIR,
      PATH: environment.PATH,
    });
  // main removes the file #102 links to, which its branch still holds
  git(repo.work, "rm", "-q", "gone.txt");
  git(repo.work, "commit", "-q", "-m", "Remove gone.txt");
  git(repo.work, "push", "-q", "origin", "main");
  // (without an install the checks cannot run, which is no answer)
  const install = realpathSync(join(repo.checkout, "node_modules"));
  rmSync(join(repo.checkout, "node_modules"));
  const unable = await check();
  assert.equal(unable.status, 2, unable.stderr);
  assert.match(
    blockOf(unable.stdout, "#102"),
    /^ {2}quick checks: could not run \(queue job fake0002\): check-changed: node_modules is not pnpm's install of pnpm-lock\.yaml: there is no node_modules folder/mu,
  );
  symlinkSync(install, join(repo.checkout, "node_modules"));
  rmSync(`${placesOf(repo).SX_JOB}.queue`);
  const failed = await check();
  assert.equal(failed.status, 2, failed.stderr);
  const main = git(repo.bare, "rev-parse", "main");
  const calls = readFileSync(`${placesOf(repo).SX_JOB}.queue`, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const submits = calls.filter(([command]) => command === "submit");
  // the landing commits check built: #101's on main, #102's on #101's
  const landing = submits.map((words) => words[words.indexOf("--patch-from-commit") + 1]);
  // (unbuilt: a build of an earlier change's tree must not fail a later change's file checks)
  assert.ok(submits.every((words) => words.includes("--no-build")));
  assert.equal(git(repo.checkout, "rev-parse", `${landing[1]}^`), landing[0]);
  assert.equal(git(repo.checkout, "rev-parse", `${landing[0]}^`), main);
  const run = `cd "$SX_CHECKOUT" && node tools/check-changed.mjs --quick --base ${main}`;
  assert.deepEqual(
    submits.map((words) => [words[words.indexOf("--checkout") + 1], words.at(-1)]),
    [
      [main, run],
      [main, `${run} './b.txt' './links.txt'`],
    ],
  );
  assert.deepEqual(
    calls.filter(([command]) => command === "wait"),
    [["wait", "fake0003", "fake0004", "--max", "15m"]],
  );
  assert.ok(blockOf(failed.stdout, "#101").includes("  quick checks: clean\n"), failed.stdout);
  const findings =
    ": doc links\n    FAIL doc links\n      links.txt: no gone.txt\n  since reviewed: no reviewed head given\n";
  assert.ok(
    blockOf(failed.stdout, "#102").includes(
      `  quick checks: failed (queue job fake0004)${findings}`,
    ),
    failed.stdout,
  );
  // each job answers for its rebuilt commit of the same content
  const again = await check();
  assert.equal(again.status, 2, again.stderr);
  assert.ok(blockOf(again.stdout, "#101").includes("  quick checks: clean\n"), again.stdout);
  assert.ok(
    blockOf(again.stdout, "#102").includes(
      `  quick checks: failed (queue job fake0004, an earlier check's: sx-job again fake0004 runs it afresh)${findings}`,
    ),
    again.stdout,
  );
  assert.equal(
    readFileSync(`${placesOf(repo).SX_JOB}.queue`, "utf8").match(/^\["submit"/gmu).length,
    2,
  );
  assert.deepEqual(
    [git(repo.checkout, "worktree", "list").split("\n").length, leftovers(), writes(forge)],
    [1, [], []],
  );
});

test("a closing keyword closes its issue where it begins a line or a sentence or follows on a reference, not in prose about another change (#5380)", () => {
  for (const [text, issues] of [
    ["- Closes #1, closes #2", [1, 2]],
    ["Part of #9 (step 5, 169232); closes #1; stacked on #8.", [1]],
    ["Refs #9 (its rows stay open). Closes #1, closes #2, closes #3.", [1, 2, 3]],
    ["Refs #9, closes #1. Every operation", [1]],
    ["The next pull request, #9, closes #1.", []],
    ["The next pull request (#9) closes #1, which closes #2.", []],
    ['It prints "Says a. Closes #1" and `Refs #9; closes #2`.', []],
    ["> Read. Closes #1", []],
  ])
    assert.deepEqual(closes(text), issues, text);
});

test("check runs a stack's quick checks at its top over the whole stack, which it asks for first and alone waits for, a lower change's on its files that differ from main, and shows a lower change's findings without counting them", async () => {
  const repo = setup({ stacked: "restoring" });
  // a stand-in check-changed that records each base it is given and fails a commit whose a.txt says "said"
  const standIn = join(repo.root, "quick-said.mjs");
  writeFileSync(
    standIn,
    'import { appendFileSync, readFileSync } from "node:fs";\n' +
      "const [, base, ...files] = process.argv.slice(3);\n" +
      'appendFileSync(process.env.QUICK_CALLS, `${[base, ...files].join(" ")}\\n`);\n' +
      'if (readFileSync("a.txt", "utf8").includes("said")) {\n  console.log("FAIL em dashes\\n  a.txt:1: said");\n' +
      "  process.exitCode = 1;\n}\n",
  );
  const calls = join(repo.root, "quick-calls");
  const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST"], {
    QUICK_TOOL: standIn,
    QUICK_CALLS: calls,
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.ok(
    blockOf(result.stdout, "#101").includes(
      "  quick checks: failed (queue job fake0002): em dashes\n    FAIL em dashes\n      a.txt:1: said\n" +
        "    not counted: #100 above it is checked over its stack\n",
    ),
    result.stdout,
  );
  assert.ok(
    blockOf(result.stdout, "#100").includes("  quick checks over its stack from #101: clean\n"),
    result.stdout,
  );
  assert.ok(
    result.stdout.includes(
      "\nnot counted, as the top of its stack is checked over it: the quick checks of #101 (em dashes)\n",
    ),
    result.stdout,
  );
  assert.match(result.stderr, /for its queue jobs: fake0001 \(quick-100\)$/mu);
  const [top, , middle] = readFileSync(calls, "utf8").trim().split("\n");
  // #102 restores a.txt to main's, which check-changed would refuse to be named
  assert.equal(middle.split(" ").slice(1).join(" "), "./b.txt");
  assert.equal(git(repo.checkout, "rev-parse", top), git(repo.bare, "rev-parse", "main"));
  // (a lower change's that has not ended fails nothing; the top's holds the landing back)
  const slow = setup({ stacked: "restoring" });
  const never = await integration(slow, fakeForge(slow.forge), ["check", "LIST"], {
    QUEUE_NEVER: "1",
  });
  assert.equal(never.status, 3, never.stdout);
  assert.ok(
    blockOf(never.stdout, "#101").includes(
      "  quick checks: not needed: #100 above it is checked over its stack\n",
    ),
    never.stdout,
  );
  await integration(slow, fakeForge(slow.forge), ["check", "LIST"], { QUEUE_ENDS: "1" });
  const passed = await integration(slow, fakeForge(slow.forge), ["check", "LIST"]);
  assert.equal(passed.status, 0, passed.stdout);
  assert.doesNotMatch(passed.stdout, /not counted|could not run/u);
});

test("after main or a change below moved, check takes the pass of a change that is the same and has one job judge all that lands, but runs a change of type-core tests, one main touched and a failed one again", async () => {
  const lines = Array.from({ length: 20 }, (_, line) => `${line}\n`);
  const start = { "d.txt": lines.join("") };
  const repo = setup({ start, extra: { "d.txt": ["said\n", ...lines.slice(1)].join("") } });
  // a stand-in check-changed: fails what \`fails\` says of the tree and of whether files are named
  const standIn = join(repo.root, "quick.mjs");
  const fails = (condition) =>
    writeFileSync(
      standIn,
      'import { existsSync } from "node:fs";\nconst named = process.argv.length > 5;\n' +
        `if (${condition}) {\n  console.log("FAIL imports\\n  m.mjs: gone");\n  process.exitCode = 1;\n}\n`,
    );
  const check = async () => {
    const calls = `${placesOf(repo).SX_JOB}.queue`;
    rmSync(calls, { force: true });
    const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST"], {
      QUICK_TOOL: standIn,
    });
    const submits = readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter(([command]) => command === "submit");
    return { ...result, ran: submits.map((words) => words[words.indexOf("--name") + 1]) };
  };
  const move = (file, text) => {
    mkdirSync(join(repo.work, file, ".."), { recursive: true });
    writeFileSync(join(repo.work, file), text);
    git(repo.work, "add", ".");
    git(repo.work, "commit", "-q", "-m", `Move main in ${file}`);
    git(repo.work, "push", "-q", "origin", "main");
  };
  fails("named");
  assert.deepEqual((await check()).ran, ["quick-101", "quick-102"]);
  const before = git(repo.bare, "rev-parse", "main").slice(0, 10);
  fails("false");
  move("e.txt", "e\n");
  const moved = await check();
  assert.deepEqual([moved.status, moved.ran], [0, ["quick-102", "quick-list"]], moved.stdout);
  assert.ok(
    blockOf(moved.stdout, "#101").includes(
      `  quick checks: clean on main ${before}, its change the same since\n`,
    ),
    moved.stdout,
  );
  const whole = "quick checks of the whole list: ";
  assert.ok(moved.stdout.includes(`\n${whole}clean\n`), moved.stdout);
  // (what main brought fails only over all that lands)
  fails('existsSync("m.mjs") && !named');
  move("m.mjs", "m\n");
  const broken = await check();
  assert.deepEqual([broken.status, broken.ran], [2, ["quick-list"]], broken.stdout);
  assert.match(
    broken.stdout,
    /^quick checks of the whole list: failed \(queue job \w+\): imports$/mu,
  );
  // (main changes another line of a file that #102 changes)
  fails("false");
  move("d.txt", [...lines.slice(0, -1), "main\n"].join(""));
  assert.deepEqual((await check()).ran, ["quick-102", "quick-list"]);
  // (a job that ended without a finding, as in a crash, is no answer)
  move("f.txt", "f\n");
  writeFileSync(standIn, "process.exit(1);\n");
  assert.deepEqual((await check()).ran, ["quick-list"]);
  assert.deepEqual((await check()).ran, ["quick-list"]);
  // (another head of #101 below it, on the same main)
  const other = setup();
  await integration(other, fakeForge(other.forge), ["check", "LIST"]);
  git(other.work, "switch", "-q", "fix/a");
  git(other.work, "rm", "-q", "a.txt");
  git(other.work, "commit", "-q", "-m", "Remove a.txt");
  other.list.changes[0].head = git(other.work, "rev-parse", "HEAD");
  git(other.work, "push", "-q", "origin", "fix/a:refs/pull/101/head");
  await integration(other, fakeForge(other.forge), ["check", "LIST"]);
  const asked = readFileSync(`${placesOf(other).SX_JOB}.queue`, "utf8").match(/quick-\w+/gu);
  assert.deepEqual(asked, ["quick-101", "quick-102", "quick-101", "quick-list"]);
  // (a change of a type-core test, which the job over all may leave out)
  const typed = setup({ extra: { "tests/type-core/x.test.ts": "\n" } });
  const forge = fakeForge(typed.forge);
  await integration(typed, forge, ["check", "LIST"]);
  typed.advanceMain();
  await integration(typed, forge, ["check", "LIST"]);
  const names = readFileSync(`${placesOf(typed).SX_JOB}.queue`, "utf8").match(/quick-\w+/gu);
  assert.deepEqual(names, ["quick-101", "quick-102", "quick-102", "quick-list"]);
});

test("check leaves a quick-checks job the queue has not ended in time queued, and ends 3, naming it and the wait's own reason; the next check waits on it; a failed wait is not the deadline, and a lost job fails the item", async () => {
  const repo = setup();
  repo.list.changes = [repo.list.changes[0]];
  const quick = async (env, options = [], status = 3) => {
    const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST", ...options], {
      QUEUE_NEVER: "1",
      ...env,
    });
    assert.equal(result.status, status, `${result.stdout}${result.stderr}`);
    assert.match(
      result.stderr,
      /^check waits at most \d+ min for its queue jobs: fake\d{4} \(quick-101\)$/mu,
    );
    return blockOf(result.stdout, "#101").match(/^ {2}quick checks: .*$/mu)?.[0];
  };
  const kept =
    "1 of 1 still run; no estimate of the time left (pending); left queued for the next check to take";
  assert.equal(
    await quick({}),
    `  quick checks: could not run: queue job fake0001 not ended: the 15m bound ended this wait, not the jobs: ${kept}`,
  );
  // (land-chain gives it what its command has left, #7677; a wait past the 55 minutes any command has is refused)
  assert.equal(
    await quick({}, ["--wait", "28"]),
    `  quick checks: could not run: queue job fake0001 not ended: the 28m bound ended this wait, not the jobs: ${kept}`,
  );
  for (const argv of [
    ["check", "LIST", "--wait", "56"],
    ["assemble", "LIST", "--wait", "5"],
  ]) {
    const refused = await integration(repo, fakeForge(repo.forge), argv);
    assert.equal(refused.status, 2);
    assert.match(
      refused.stderr,
      /^--wait goes with check, a whole number of minutes from 1 to 55\n/u,
    );
  }
  // (a loop of checks in one command shares sx-job's 55 minutes of waits)
  assert.equal(
    await quick({ QUEUE_SPENT: "1" }),
    "  quick checks: could not run: queue job fake0001 not ended: this command's 55 minutes of waits (its waits " +
      `share them) ended this wait, not the jobs: ${kept}`,
  );
  assert.equal(
    await quick({ QUEUE_WAIT_FAILS: "1" }),
    "  quick checks: could not run: queue job fake0001 not ended, its wait failed (exit 2): " +
      "sx-job wait: the dispatcher did not answer (pending); left queued for the next check to take",
  );
  const calls = readFileSync(`${placesOf(repo).SX_JOB}.queue`, "utf8");
  assert.deepEqual([calls.match(/^\["submit"/gmu).length, calls.includes('["stop"')], [1, false]);
  assert.equal(
    await quick({ QUEUE_LOST: "1" }, [], 2),
    "  quick checks: could not run: queue job fake0002's status could not be read: []",
  );
});

test("check takes the quick-checks job an earlier check left for the same main tip and content: waits on a running one, takes a passed one as passed, and stops one of an earlier main tip, of the same content too", async () => {
  const repo = setup();
  repo.list.changes = [repo.list.changes[0]];
  const forge = fakeForge(repo.forge);
  // each check builds its landing commit at another time: the same content under a new SHA
  let runs = 0;
  const quick = async (env) => {
    runs += 1;
    const result = await integration(repo, forge, ["check", "LIST"], {
      ...env,
      GIT_COMMITTER_DATE: `@${1_800_000_000 + runs} +0000`,
    });
    return blockOf(result.stdout, "#101").match(/^ {2}quick checks: .*$/mu)?.[0];
  };
  const calls = (command) =>
    readFileSync(`${placesOf(repo).SX_JOB}.queue`, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter(([each]) => each === command)
      .map(([, first]) => first);
  await quick({ QUEUE_RUNNING: "1" });
  assert.equal(await quick({ QUEUE_ENDS: "1" }), "  quick checks: clean");
  assert.equal(await quick({}), "  quick checks: clean");
  assert.deepEqual([calls("submit").length, calls("wait")], [1, ["fake0001", "fake0001"]]);
  git(repo.work, "commit", "-q", "--allow-empty", "-m", "Move main, its tree kept");
  git(repo.work, "push", "-q", "origin", "main");
  await quick({ QUEUE_NEVER: "1" });
  writeFileSync(join(repo.work, "m.txt"), "m\n");
  git(repo.work, "add", "m.txt");
  git(repo.work, "commit", "-q", "-m", "Add m.txt");
  git(repo.work, "push", "-q", "origin", "main");
  await quick({ QUEUE_NEVER: "1" });
  assert.deepEqual([calls("submit").length, calls("stop")], [3, ["fake0002"]]);
});

test("check takes no quick-checks job of another queue owner in its campaign: it neither waits on, takes nor stops one", async () => {
  const repo = setup();
  repo.list.changes = [repo.list.changes[0]];
  const forge = fakeForge(repo.forge);
  const quick = async (env) => {
    const result = await integration(repo, forge, ["check", "LIST"], env);
    return blockOf(result.stdout, "#101").match(/^ {2}quick checks: .*$/mu)?.[0];
  };
  const calls = (command) =>
    readFileSync(`${placesOf(repo).SX_JOB}.queue`, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter(([each]) => each === command);
  // (a running job of the same campaign, name, main and content, under another owner)
  await quick({ FAKE_OWNER: "other", QUEUE_RUNNING: "1" });
  assert.equal(await quick({ QUEUE_ENDS: "1" }), "  quick checks: clean");
  assert.deepEqual([calls("submit").length, calls("stop").length], [2, 0]);
});

test("check fails a change of which the accepted record's union merge would keep a line it takes out, not for one main adds (Q-773)", async () => {
  const page = "docs/specifications/type-inference-accepted-record/a.md";
  const repo = setup({
    start: { ".gitattributes": `${page} merge=union\n`, [page]: "one\ntwo\nthree\nfour\n" },
    extra: { [page]: "one\ntwo, short\n" },
  });
  repo.list.changes = [repo.list.changes[1]];
  const landOn = async (text) => {
    writeFileSync(join(repo.work, page), text);
    git(repo.work, "commit", "-q", "-am", "Edit the record");
    git(repo.work, "push", "-q", "origin", "main");
    const { stdout } = await integration(repo, fakeForge(repo.forge), ["check", "LIST"]);
    return stdout.match(/^ {2}accepted record: .*$/mu)?.[0];
  };
  // (a line of main's own that reads as one the change takes out)
  assert.equal(await landOn("three\none\ntwo\nthree\nfour\n"), undefined);
  assert.match(
    await landOn("one\ntwo, longer\nthree\nfour\n"),
    /would keep lines that the change takes out, .+: \S+\/a\.md:3 "three", \S+\/a\.md:4 "four"; rebase/u,
  );
});

test("check merges a change with main's own attributes, as its record's merge=union, not with the checkout's", async () => {
  const repo = setup({ start: { ".gitattributes": "a.txt merge=union\n" } });
  repo.list.changes = [repo.list.changes[0]];
  // main adds a line where #101 changes a.txt; the checkout's files lack the attributes
  writeFileSync(join(repo.work, "a.txt"), "a.txt, kept\n");
  git(repo.work, "commit", "-q", "-am", "Keep a");
  git(repo.work, "push", "-q", "origin", "main");
  rmSync(join(repo.checkout, ".gitattributes"));
  const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST"]);
  assert.match(
    blockOf(result.stdout, "#101"),
    /^ {2}merges: as [0-9a-f]{10} on main's tip$/mu,
    result.stdout,
  );
});

test("check leaves the quick checks of a landing commit that changes its dependencies, or is above one that does, to CI, and does not fail it", async () => {
  const repo = setup({ second: "package.json" });
  repo.list.changes = [repo.list.changes[1], repo.list.changes[0]];
  repo.reorder();
  const fails = join(repo.root, "quick-fails.mjs");
  writeFileSync(fails, 'console.log("FAIL knip\\n  Unused files (1)");\nprocess.exitCode = 1;\n');
  const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST"], {
    QUICK_TOOL: fails,
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.ok(
    blockOf(result.stdout, "#102").includes(
      "  quick checks not run: the change alters its dependencies; CI runs them\n  since reviewed",
    ),
    result.stdout,
  );
  // #101's patch onto main holds #102's package.json, which the worker's install (main's) does not match
  assert.ok(
    blockOf(result.stdout, "#101").includes(
      "  quick checks not run: a change below it alters its dependencies; CI runs them\n",
    ),
    result.stdout,
  );
  // (below such a change in a stack: its own, not waited for, are no less CI's)
  const stack = setup({ stacked: true, second: "package.json" });
  const below = await integration(stack, fakeForge(stack.forge), ["check", "LIST"], {
    QUEUE_NEVER: "1",
  });
  assert.equal(below.status, 0, below.stdout);
  assert.ok(
    blockOf(below.stdout, "#101").includes("  quick checks: left to CI, as for #100 above it\n"),
    below.stdout,
  );
});

test("a failed fetch is tried again after a pause, and one that keeps failing gives git's status and error; a ref the forge lacks is not tried again", async () => {
  const repo = setup();
  const forge = fakeForge(repo.forge);
  // a stand-in upload-pack for the checkout's fetches: while $0.down counts above 0 it fails and counts down
  const uploadPack = join(repo.root, "upload-pack");
  writeFileSync(
    uploadPack,
    '#!/bin/sh\nn=$(cat "$0.down" 2>/dev/null || echo 0)\nif [ "$n" -gt 0 ]; then\n  echo $((n - 1)) > "$0.down"\n' +
      '  echo "fatal: the forge is busy" >&2\n  exit 1\nfi\nexec git upload-pack "$@"\n',
  );
  chmodSync(uploadPack, 0o755);
  git(repo.checkout, "config", "remote.origin.uploadpack", uploadPack);
  writeFileSync(`${uploadPack}.down`, "1");
  const once = await integration(repo, forge, ["check", "LIST"]);
  assert.deepEqual([once.status, once.stderr, repo.pauses], [0, WAITS, 1]);
  writeFileSync(`${uploadPack}.down`, "99");
  const down = await integration(repo, forge, ["check", "LIST"]);
  assert.equal(down.status, 1);
  assert.match(
    down.stderr,
    /^cannot fetch refs\/heads\/main from origin: git fetch failed 3 times; the last: exit \d+: fatal: the forge is busy$/mu,
  );
  assert.equal(repo.pauses, 3);
  const empty = join(repo.root, "empty.git");
  git(repo.root, "init", "-q", "--bare", empty);
  git(repo.checkout, "remote", "add", "empty", empty);
  const missing = await integration(repo, forge, ["check", "LIST", "--remote", "empty"]);
  assert.deepEqual([missing.status, missing.stderr, repo.pauses], [1, "empty has no main\n", 3]);
});

/** The shared clone of a case, with fix/a and a builder's worktree on move/b, both at their heads. */
function sharedClone(repo) {
  const clone = placesOf(repo).LANDING_CLONE;
  git(repo.root, "clone", "-q", repo.bare, clone);
  git(clone, "branch", "-q", "fix/a", "origin/fix/a");
  const tree = join(repo.root, "builder");
  git(clone, "worktree", "add", "-q", "-b", "move/b", tree, "origin/move/b");
  return { clone, tree };
}

const day = () => new Date().toISOString().slice(0, 10);

test("land's cleanup deletes and logs the landed branches, leaves a clean worktree at the landed head that it does not run in, names the clone's branches, takes the label off, adopts for a key the oracle library alone moved (#5182) and queues the landing's counters, past an earlier pull request of the branch closed unmerged; run again past others' landings, it finds all done", async () => {
  const wrap = "tests/helpers/type-core-oracles-wrap.ts";
  const { repo, forge, head, env, listFile } = await landable({
    inputs: ["c.txt"],
    start: {
      "c.txt": "c\n",
      "tests/helpers/type-core-oracles.ts": 'export * from "./type-core-oracles-wrap.js";\n',
      [wrap]: "export const wrap = 1;\n",
    },
    extra: { [wrap]: "export const wrap = 2;\n" },
  });
  repo.list.adopt = "replay-1";
  writeFileSync(listFile, JSON.stringify(repo.list));
  const integrationPull = forge.state.pulls.find((pull) => pull.number === 103);
  const earlier = (number, more) => ({
    number,
    state: "closed",
    labels: [],
    base: { ref: "main" },
    head: { ref: "integration/o4-1", sha: repo.a },
    ...more,
  });
  forge.state.pulls.push(earlier(99, { merged: false }));
  const calls = fakeSxFill(repo);
  const { clone, tree } = sharedClone(repo);
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  const merge = git(repo.bare, "rev-parse", "main");
  const branches = (at) => git(at, "for-each-ref", "--format=%(refname)", "refs/heads/");
  assert.deepEqual(
    [branches(repo.bare), branches(clone)],
    ["refs/heads/main", "refs/heads/fix/a\nrefs/heads/main\nrefs/heads/move/b"],
  );
  assert.equal(git(tree, "status", "--porcelain"), "");
  assert.ok(
    result.stdout.includes(
      `left: worktree ${tree} on move/b (worktrees are their owners', not the landing's)\n`,
    ),
    result.stdout,
  );
  for (const [branch, sha] of [
    ["fix/a", repo.a],
    ["move/b", repo.b],
  ])
    assert.ok(
      result.stdout.includes(
        `left: branch ${branch} in the clone at ${short(sha)} (no open pull request on it): delete it once no ` +
          "builder works in the clone\n",
      ),
      result.stdout,
    );
  const log = join(placesOf(repo).LANDING_LOG_DIR, `deleted-branches-repo-${day()}.txt`);
  assert.equal(
    readFileSync(log, "utf8"),
    `fix/a ${repo.a}\nmove/b ${repo.b}\nintegration/o4-1 ${head}\n`,
  );
  assert.deepEqual(forge.state.issues[0].labels, []);
  assert.match(result.stdout, /^done: #90: "in progress" removed$/mu);
  assert.deepEqual(calls(), [
    `baseline-status ${merge} --capped`,
    "adopt --campaign replay-1",
    `baseline-status ${merge} --capped`,
  ]);
  assert.match(
    result.stdout,
    /^adoption: \S+\/sx-fill adopt --campaign replay-1 starts at \S+\nadoption: ended at \S+, exit 0:/mu,
  );
  assert.ok(
    result.stdout.includes(
      `done: the landing moves main's baseline key (1 file); adopted: the baseline of ${short(merge)} is complete\n`,
    ),
    result.stdout,
  );
  const counters =
    "the landing's counters are queue job fake0001: sx-job wait fake0001 --max 50m && " +
    "jq -c 'del(.sites)' ~/jobs/results/landing-check/landing-integration-o4-1/fake0001/stdout\n";
  assert.ok(
    result.stdout.endsWith(`\ndone: ${counters}cleanup of #103: 6 done, 1 already, 3 left\n`),
    result.stdout,
  );
  const submits = () =>
    readFileSync(`${placesOf(repo).SX_JOB}.queue`, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter(([command]) => command === "submit");
  const before = git(repo.bare, "rev-parse", `${merge}^1`);
  const script = `cd "$SX_CHECKOUT" && node tools/counters.mjs --json --base ${before}`;
  assert.deepEqual(
    submits().map((words) => words.slice(words.indexOf("--checkout"))),
    [["--checkout", merge, "--", "bash", "-c", script]],
  );

  const writesBefore = forge.state.writes.length;
  // as Forgejo names a merged pull request's head once its branch is deleted
  Object.assign(integrationPull.head, {
    label: integrationPull.head.ref,
    ref: "refs/pull/103/head",
  });
  const recorded = integrationPull.body;
  const extra = `3. **#7** "x": commit \`${merge}\`, head \`${head}\`, approved in x\n`;
  forge.state.pulls.push(
    // newer: another list's landing at that merge, holding this list's changes and one more
    earlier(120, {
      merged: true,
      merge_commit_sha: merge,
      head: { ref: "integration/o4-1", sha: head },
      body: `${recorded}${extra}`,
    }),
    // newer: recording this list, merged as a commit on main that merges no head
    earlier(121, {
      merged: true,
      merge_commit_sha: git(repo.bare, "rev-parse", `${merge}^`),
      body: recorded,
    }),
  );
  const again = await integration(repo, forge, ["cleanup", listFile]);
  assert.deepEqual([again.status, again.stderr], [0, ""]);
  assert.doesNotMatch(again.stdout, /^(done|failed): /mu);
  assert.match(again.stdout, /^cleanup of #103: \d+ already, 3 left\n$/mu);
  assert.ok(again.stdout.includes(`\nalready: ${counters}`), again.stdout);
  assert.equal(submits().length, 1);
  assert.equal(forge.state.writes.length, writesBefore);

  // with no landing recording exactly the list, none is the list's
  integrationPull.body = `${recorded}${extra}`;
  const more = await integration(repo, forge, ["cleanup", listFile]);
  assert.equal(more.status, 2);
  assert.match(
    more.stderr,
    /body does not record exactly the list's changes, in order, with their heads$/mu,
  );
  integrationPull.body = recorded;

  // a list edited after the landing names no other head than the one it recorded, even one of the same tree
  const same = git(
    repo.checkout,
    "commit-tree",
    `${repo.a}^{tree}`,
    "-p",
    repo.a,
    "-m",
    "Same tree",
  );
  writeFileSync(
    listFile,
    JSON.stringify({
      ...repo.list,
      changes: [{ ...repo.list.changes[0], head: same }, repo.list.changes[1]],
    }),
  );
  const edited = await integration(repo, forge, ["cleanup", listFile]);
  assert.equal(edited.status, 2);
  assert.match(
    edited.stderr,
    new RegExp(`^#101: the listed head ${same} is not the one #103 landed, ${repo.a}$`, "mu"),
  );
});

test("after a capped landing replay, cleanup adopts its capped store and calls it done (#5857)", async () => {
  const { repo, forge, env, listFile } = await landable({ inputs: ["a.txt"] });
  repo.list.adopt = "replay-capped";
  writeFileSync(listFile, JSON.stringify(repo.list));
  const calls = fakeSxFill(repo, { capped: true });
  sharedClone(repo);
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  const merge = git(repo.bare, "rev-parse", "main");
  assert.match(
    result.stdout,
    /^done: the landing moves main's baseline key \(1 file\); adopted: the baseline of \S+ is complete, capped at 256$/mu,
  );
  assert.deepEqual(calls(), [
    `baseline-status ${merge} --capped`,
    "adopt --campaign replay-capped",
    `baseline-status ${merge} --capped`,
  ]);
});

test("cleanup keeps, and says why, a branch whose tip moved, one a pull request is based on, an issue left open and an adoption without a campaign", async () => {
  const { repo, forge, head, env, listFile } = await landable({ inputs: ["a.txt"] });
  fakeSxFill(repo);
  const { clone } = sharedClone(repo);
  const onBased = join(repo.root, "on fix-a");
  git(clone, "worktree", "add", "-q", onBased, "fix/a");
  git(repo.work, "switch", "-q", "move/b");
  writeFileSync(join(repo.work, "b.txt"), "b, moved later\n");
  git(repo.work, "commit", "-q", "-am", "Later");
  git(repo.work, "push", "-q", "origin", "move/b");
  const moved = git(repo.work, "rev-parse", "HEAD");
  forge.state.pulls.push({
    number: 130,
    state: "open",
    base: { ref: "fix/a" },
    head: { ref: "on-a" },
  });
  forge.state.pulls.push({
    number: 131,
    state: "open",
    base: { ref: "main" },
    head: { ref: "fix/a" },
  });
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  const merge = git(repo.bare, "rev-parse", "main");
  for (const line of [
    `left: the landing moves main's baseline key (1 file), and LIST names no "adopt" campaign: sx-fill want ${merge} fills its baseline, or after a landing replay sx-fill adopt --campaign '<the replay's>'`,
    "left: branch fix/a (open on it: #130, based on it; #131, whose branch it is)",
    `left: worktree ${onBased} on fix/a (worktrees are their owners', not the landing's)`,
    `left: branch fix/a in the clone at ${short(repo.a)} (open on it: #130, based on it; #131, whose branch it is): delete it once no builder works in the clone`,
    `left: branch move/b on the forge (its tip ${short(moved)} is not the landed ${short(repo.b)}; no open pull request on it)`,
    `left: branch move/b in the clone at ${short(repo.b)} (no open pull request on it): delete it once no builder works in the clone`,
  ])
    assert.ok(result.stdout.includes(`${line}\n`), `${line}\nnot in:\n${result.stdout}`);
  assert.equal(git(repo.bare, "rev-parse", "fix/a", "move/b"), `${repo.a}\n${moved}`);
  assert.equal(git(clone, "rev-parse", "fix/a", "move/b"), `${repo.a}\n${repo.b}`);
  assert.equal(git(repo.bare, "for-each-ref", "refs/heads/integration/"), "", `${head} deleted`);

  Object.assign(forge.state.issues[1], { state: "open", labels: [{ id: 7, name: "in progress" }] });
  const again = await integration(repo, forge, ["cleanup", listFile]);
  assert.deepEqual([again.status, again.stderr], [0, ""]);
  assert.match(again.stdout, /^left: #91 is still open: #103 did not close it$/mu);
  assert.deepEqual(forge.state.issues[1].labels, [{ id: 7, name: "in progress" }]);
});

test("cleanup of a list that has not landed refuses and touches nothing", async () => {
  const { repo, forge } = await assembled();
  const result = await integration(repo, forge, ["cleanup", "LIST"]);
  assert.equal(result.status, 2);
  assert.equal(result.stderr, "#103 from integration/o4-1 is not merged\n");
  const dry = await integration(repo, forge, ["cleanup", "LIST", "--dry-run"]);
  assert.equal(dry.status, 2);
  assert.match(dry.stderr, /^cleanup takes no --dry-run: check is the preview/u);
  assert.deepEqual(writes(forge), ["POST /pulls"]);
  assert.equal(
    git(repo.bare, "for-each-ref", "--format=%(refname)", "refs/heads/").split("\n").length,
    4,
  );
});

test("assemble takes over no open pull request of the branch holding more than the list's earlier commits", async () => {
  const { repo, forge } = await assembled();
  const fewerFile = join(repo.root, "fewer.json");
  writeFileSync(fewerFile, JSON.stringify({ ...repo.list, changes: [repo.list.changes[0]] }));
  const fewer = await integration(repo, forge, ["assemble", fewerFile]);
  const tip = git(repo.bare, "rev-parse", "integration/o4-1");
  const [first, second] = git(repo.bare, "rev-list", "--reverse", `main..${tip}`).split("\n");
  const pull = forge.state.pulls.at(-1);
  const body = pull.body;
  const tryTip = (sha, recorded = body) => {
    git(repo.bare, "update-ref", "refs/heads/integration/o4-1", sha);
    pull.body = recorded;
    return integration(repo, forge, ["assemble", "LIST"]);
  };
  const tree = `${second}^{tree}`;
  const more = await tryTip(git(repo.bare, "commit-tree", tree, "-p", tip, "-m", "By hand"));
  // in #102's place, which the body records: a merge, whose second parent the rebuild would drop
  const side = git(repo.bare, "commit-tree", `${first}^{tree}`, "-p", "main", "-m", "Side");
  const merge = git(repo.bare, "commit-tree", tree, "-p", first, "-p", side, "-m", "Move b (#102)");
  const merged = await tryTip(merge, body.replace(second, merge));
  // in #102's place, not recorded: its commit, but for two spaces at its message's end
  writeFileSync(
    join(repo.root, "message"),
    `${git(repo.bare, "log", "-1", "--format=%B", second)}  \n`,
  );
  const reworded = git(
    repo.bare,
    "commit-tree",
    tree,
    "-p",
    first,
    "-F",
    join(repo.root, "message"),
  );
  const other = await tryTip(reworded);
  assert.equal(fewer.status, 2, fewer.stderr);
  assert.match(
    fewer.stderr,
    /^integration\/o4-1 already exists on the forge, and #103 holds #102, which LIST does not:/u,
  );
  for (const result of [more, merged, other]) {
    assert.equal(result.status, 2, result.stderr);
    assert.match(
      result.stderr,
      /^integration\/o4-1 already exists on the forge, and its commits beyond main are neither the ones #103's body records nor the ones LIST builds:/u,
    );
  }
  assert.deepEqual(
    [writes(forge), git(repo.bare, "rev-parse", "integration/o4-1")],
    [["POST /pulls"], reworded],
  );
});

test("a rerun whose push went through but whose body rewrite failed has its body rewritten by the next, with no push", async () => {
  const { repo, forge } = await assembled();
  repo.advanceMain();
  let failing = true;
  const flaky = {
    fetch: async (url, options = {}) => {
      if (!failing || options.method !== "PATCH") return forge.fetch(url, options);
      failing = false;
      return new Response(JSON.stringify({ message: "unavailable" }), { status: 503 });
    },
  };
  const failed = await integration(repo, flaky, ["assemble", "LIST"]);
  assert.equal(failed.status, 1, failed.stderr);
  const tip = git(repo.bare, "rev-parse", "integration/o4-1");
  const again = await integration(repo, flaky, ["assemble", "LIST"]);
  assert.deepEqual([again.status, again.stderr], [0, ""]);
  assert.deepEqual(
    [writes(forge), git(repo.bare, "rev-parse", "integration/o4-1")],
    [["POST /pulls", "PATCH /pulls/103"], tip],
  );
  const recorded = [...forge.state.writes[1].body.body.matchAll(/: commit `(\w+)`/gu)];
  assert.deepEqual(
    recorded.map((match) => match[1]),
    git(repo.bare, "rev-list", "--reverse", "main..integration/o4-1").split("\n"),
  );
});

test("cleanup keeps a change's branch that its pull request's ref no longer holds, and logs no deletion it did not make", async () => {
  const { repo, forge, head, env, listFile } = await landable();
  const other = git(repo.bare, "rev-parse", "main");
  git(repo.checkout, "push", "-q", "-f", "origin", `${other}:refs/pull/101/head`);
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.ok(
    result.stdout.includes(
      `left: branch fix/a on the forge (refs/pull/101/head is ${short(other)}, not the landed ${short(repo.a)}, ` +
        "so no ref would keep it; no open pull request on it)\n",
    ),
    result.stdout,
  );
  assert.equal(git(repo.bare, "rev-parse", "fix/a"), repo.a);
  const log = join(placesOf(repo).LANDING_LOG_DIR, `deleted-branches-repo-${day()}.txt`);
  assert.equal(readFileSync(log, "utf8"), `move/b ${repo.b}\nintegration/o4-1 ${head}\n`);
});

test("a cleanup step that fails is said, and the steps after it run", async () => {
  const { repo, forge, head, env, listFile } = await landable();
  const refusing = {
    fetch: (url, options = {}) =>
      options.method === "DELETE" && String(url).includes("/labels/")
        ? new Response(JSON.stringify({ message: "forbidden" }), { status: 403 })
        : forge.fetch(url, options),
  };
  const result = await integration(repo, refusing, LAND(listFile), env);
  assert.match(result.stdout, /^failed: #90: "in progress" removed: /mu);
  const log = join(placesOf(repo).LANDING_LOG_DIR, `deleted-branches-repo-${day()}.txt`);
  assert.equal(
    readFileSync(log, "utf8"),
    `fix/a ${repo.a}\nmove/b ${repo.b}\nintegration/o4-1 ${head}\n`,
  );
});

/** A replay's area job that writes a head store and has not ended, as `compiler-replay submit --baseline` queues it. */
const PENDING_STORE = {
  state: "pending",
  command: ["bash", "-c", 'node run.mjs copies --store "$SX_OUT/head-store"'],
};

test("check counts the adopt campaign's head stores where the landing moves main's baseline key, and warns where none holds one and none will, a campaign no job matches too (#5240)", async () => {
  const wrap = "tests/helpers/type-core-oracles-wrap.ts";
  const repo = setup({
    start: {
      "tests/helpers/type-core-oracles.ts": 'export * from "./type-core-oracles-wrap.js";\n',
      [wrap]: "export const wrap = 1;\n",
    },
    extra: { [wrap]: "export const wrap = 2;\n" },
  });
  repo.list.adopt = "replay-1-*";
  const stored = join(repo.root, "job-1");
  mkdirSync(join(stored, "out", "head-store"), { recursive: true });
  const plain = join(repo.root, "job-2");
  mkdirSync(join(plain, "out"), { recursive: true });
  const queue = placesOf(repo).SX_JOB;
  const cases = {
    state: "pending",
    command: ["bash", "-c", "export CASES_JSON='/w/head-store-x/c.json'; node p"],
  };
  writeFileSync(queue, `#!/bin/sh\necho '${JSON.stringify([cases, { result_dir: plain }])}'\n`);
  chmodSync(queue, 0o755);
  const forge = fakeForge(repo.forge);
  writeFileSync(
    queue,
    // (the campaign's status for the adoption line; the quick checks' jobs as every case's)
    `#!/bin/sh\n[ "$2" = --json ] || exec "${process.execPath}" "${FAKE_QUEUE}" "$@"\necho "$*" >> "$0.calls"\n` +
      `echo '${JSON.stringify([{ result_dir: stored }, {}, PENDING_STORE])}'\n`,
  );
  const held = await integration(repo, forge, ["check", "LIST"]);
  assert.ok(
    held.stdout.includes(
      "head stores: 1 of the 3 jobs of replay-1-*; 1 of the 3 jobs of replay-1-* write one and have not ended\n",
    ),
    held.stdout,
  );
  assert.equal(readFileSync(`${queue}.calls`, "utf8"), "status --json --campaign replay-1-*\n");
  writeFileSync(queue, `#!/bin/sh\necho '${JSON.stringify([cases, { result_dir: plain }])}'\n`);
  const none = await integration(repo, forge, ["check", "LIST"]);
  assert.ok(
    none.stdout.includes(
      "no head store: the baseline will be filled, not adopted (none of the 2 jobs of replay-1-* holds out/head-store/)\n",
    ),
    none.stdout,
  );
  writeFileSync(
    queue,
    `#!/bin/sh\necho '${JSON.stringify([PENDING_STORE, { result_dir: plain }])}'\n`,
  );
  const coming = await integration(repo, forge, ["check", "LIST"]);
  assert.ok(
    coming.stdout.includes(
      "head stores: none yet; 1 of the 2 jobs of replay-1-* write one and have not ended\n",
    ),
    coming.stdout,
  );
  writeFileSync(
    queue,
    "#!/bin/sh\necho 'sx-job status: no job matches --campaign replay-1-*' >&2\necho '[]'\nexit 1\n",
  );
  const unmatched = await integration(repo, forge, ["check", "LIST"]);
  assert.ok(
    unmatched.stdout.includes(
      "no head store: the baseline will be filled, not adopted (no job matches replay-1-*)\n",
    ),
    unmatched.stdout,
  );
  // (the replayed head's store is complete already, and comments alone part the two)
  git(repo.work, "branch", "replay", "move/b");
  const replayed = commitOn(repo, "replay", { [wrap]: "// a comment\nexport const wrap = 2;\n" });
  git(repo.checkout, "fetch", "-q", "origin", "replay");
  repo.list.changes.at(-1).replayed = replayed;
  fakeSxFill(repo, { replayed, isStored: true });
  const carried = await integration(repo, forge, ["check", "LIST"]);
  for (const line of [
    "adoption: none: the landing moves main's baseline key; where the landed baseline is incomplete, cleanup " +
      `carries the store of the replayed ${short(replayed)} over (sx-fill carry)\n`,
    "head stores: none to adopt: the replayed head's store is complete\n",
  ])
    assert.ok(carried.stdout.includes(line), carried.stdout);
});

test("assemble and land refuse a landing that moves the baseline key where no job of the adopt campaign holds or will write a head store, but with --fill-after or with a store (#5958)", async () => {
  const wrap = "tests/helpers/type-core-oracles-wrap.ts";
  const moving = {
    start: {
      "tests/helpers/type-core-oracles.ts": 'export * from "./type-core-oracles-wrap.js";\n',
      [wrap]: "export const wrap = 1;\n",
    },
    extra: { [wrap]: "export const wrap = 2;\n" },
  };
  const plain = { result_dir: "/nonexistent/job-plain" };
  const queueOf = (repo) => {
    const queue = placesOf(repo).SX_JOB;
    const jobs = (list) => {
      writeFileSync(
        queue,
        `#!/bin/sh\n[ "$2" = --json ] || exec "${process.execPath}" "${FAKE_QUEUE}" "$@"\n` +
          `echo '${JSON.stringify(list)}'\n`,
      );
      chmodSync(queue, 0o755);
    };
    return jobs;
  };
  const refusal =
    /^the landing moves main's baseline key and no job of replay-1-\* holds or will write a head store: cleanup cannot adopt one/mu;
  // assemble: refused before it pushes, but --local (the landing replay's own head) and --fill-after
  const fresh = setup(moving);
  fresh.list.adopt = "replay-1-*";
  queueOf(fresh)([plain]);
  const freshForge = fakeForge(fresh.forge);
  const assembled = await integration(fresh, freshForge, ["assemble", "LIST", "--dry-run"]);
  assert.deepEqual([assembled.status, assembled.stderr.match(refusal) !== null], [2, true]);
  const local = await integration(fresh, freshForge, ["assemble", "LIST", "--local"]);
  assert.deepEqual([local.status, local.stderr], [0, ""]);
  const filled = await integration(fresh, freshForge, [
    "assemble",
    "LIST",
    "--dry-run",
    "--fill-after",
  ]);
  assert.deepEqual([filled.status, filled.stderr], [0, ""]);
  // land, and assemble again over its pull request (the body-only rerun): refused, but with --fill-after or where a
  // job holds a head store or will write one
  const { repo, forge, env } = await landable(moving);
  repo.list.adopt = "replay-1-*";
  const jobs = queueOf(repo);
  jobs([plain]);
  for (const argv of [LAND("LIST", "--dry-run"), ["assemble", "LIST", "--dry-run"]]) {
    const refused = await integration(repo, forge, argv, env);
    assert.deepEqual([refused.status, refused.stderr.match(refusal) !== null], [2, true], argv[0]);
  }
  // (a body that records none of its commits, as after a push whose body rewrite failed: the body-only rerun)
  const landing = forge.state.pulls.find((pull) => pull.number === 103);
  const recorded = landing.body;
  landing.body = "";
  const bodyOnly = await integration(repo, forge, ["assemble", "LIST", "--dry-run"]);
  assert.deepEqual([bodyOnly.status, bodyOnly.stderr.match(refusal) !== null], [2, true]);
  landing.body = recorded;
  const fillAfter = await integration(repo, forge, LAND("LIST", "--dry-run", "--fill-after"), env);
  assert.deepEqual([fillAfter.status, fillAfter.stderr], [0, ""]);
  const stored = join(repo.root, "job-stored");
  mkdirSync(join(stored, "out", "head-store"), { recursive: true });
  for (const list of [[{ result_dir: stored }], [PENDING_STORE]]) {
    jobs(list);
    const adoptable = await integration(repo, forge, LAND("LIST", "--dry-run"), env);
    assert.deepEqual([adoptable.status, adoptable.stderr], [0, ""], JSON.stringify(list));
  }
  // (or where the store of the head that was replayed is there already, made on GitHub, under the key that lands)
  jobs([plain]);
  writeFileSync(placesOf(repo).SX_FILL, "#!/bin/sh\necho complete\n");
  chmodSync(placesOf(repo).SX_FILL, 0o755);
  const unnamed = await integration(repo, forge, LAND("LIST", "--dry-run"), env);
  assert.deepEqual([unnamed.status, unnamed.stderr.match(refusal) !== null], [2, true]);
  // (whichever change names that head: one that keeps the key may come after it)
  for (const change of repo.list.changes) {
    change.replayed = landing.head.sha;
    const there = await integration(repo, forge, LAND("LIST", "--dry-run"), env);
    assert.deepEqual([there.status, there.stderr], [0, ""], `#${change.pull}`);
    delete change.replayed;
  }
  // (also where comments alone part the replayed head's key from it: cleanup carries that store over)
  git(repo.work, "branch", "replay", "move/b");
  repo.list.changes.at(-1).replayed = commitOn(repo, "replay", {
    [wrap]: "// a comment\nexport const wrap = 2;\n",
  });
  git(repo.checkout, "fetch", "-q", "origin", "replay");
  const commented = await integration(repo, forge, LAND("LIST", "--dry-run"), env);
  assert.deepEqual([commented.status, commented.stderr], [0, ""]);
  // (not where that head's store is incomplete, or its key and the one that lands hold other code)
  writeFileSync(placesOf(repo).SX_FILL, "#!/bin/sh\necho incomplete; exit 1\n");
  const unfinished = await integration(repo, forge, LAND("LIST", "--dry-run"), env);
  assert.deepEqual([unfinished.status, unfinished.stderr.match(refusal) !== null], [2, true]);
  writeFileSync(placesOf(repo).SX_FILL, "#!/bin/sh\necho complete\n");
  repo.list.changes.at(-1).replayed = git(repo.bare, "rev-parse", "main");
  const another = await integration(repo, forge, LAND("LIST", "--dry-run"), env);
  assert.deepEqual([another.status, another.stderr.match(refusal) !== null], [2, true]);
  const misplaced = await integration(repo, forge, ["cleanup", "LIST", "--fill-after"]);
  assert.equal(misplaced.status, 2);
  assert.match(misplaced.stderr, /^--fill-after goes with check, assemble and land$/mu);
  // a landing that keeps the key: nothing to adopt, so a campaign without a store refuses nothing
  const kept = await landable();
  kept.repo.list.adopt = "replay-1-*";
  queueOf(kept.repo)([plain]);
  for (const argv of [["assemble", "LIST", "--dry-run"], LAND("LIST", "--dry-run")]) {
    const result = await integration(kept.repo, kept.forge, argv, kept.env);
    assert.deepEqual([result.status, result.stderr], [0, ""], argv[0]);
  }
});

test("check says nothing of head stores where the landing keeps main's baseline key, as cleanup then adopts nothing (#5240)", async () => {
  const repo = setup();
  repo.list.adopt = "replay-1-*";
  const queue = placesOf(repo).SX_JOB;
  writeFileSync(
    queue,
    `#!/bin/sh\n[ "$2" = --json ] || exec "${process.execPath}" "${FAKE_QUEUE}" "$@"\necho "$*" >> "$0.calls"\necho '[]'\n`,
  );
  chmodSync(queue, 0o755);
  const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST"]);
  assert.doesNotMatch(result.stdout, /head store|^adoption:/mu, result.stdout);
  assert.equal(existsSync(`${queue}.calls`), false, "the campaign's status was asked");
});

test("a landing that moves the baseline key in spacing and plain comments only needs no replay and no adopt campaign: check passes, and land carries main's stored baseline over; where that leaves none, its last line gives the command (#8119)", async () => {
  const wrap = "tests/helpers/type-core-oracles-wrap.ts";
  const { repo, forge, env, listFile } = await landable({
    start: {
      "tests/helpers/type-core-oracles.ts": 'export * from "./type-core-oracles-wrap.js";\n',
      [wrap]: "// one\nexport const wrap = 1;\n",
    },
    extra: { [wrap]: "// two\nexport const wrap = 1;\n" },
  });
  sharedClone(repo);
  // a campaign without a head store, as the landing would otherwise be refused for (#5958)
  repo.list.adopt = "replay-1";
  writeFileSync(listFile, JSON.stringify(repo.list));
  const checked = await integration(repo, forge, ["check", listFile], env);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  for (const line of [
    "  baseline key: moves from main's in spacing and plain comments only (1 file): no landing replay is due",
    "adoption: none: the landing moves main's baseline key in spacing and plain comments only; cleanup carries main's " +
      "stored baseline over (sx-fill carry)",
  ])
    assert.ok(checked.stdout.includes(`${line}\n`), checked.stdout);
  assert.doesNotMatch(checked.stdout, /head store/u);

  const before = git(repo.bare, "rev-parse", "main");
  const calls = fakeSxFill(repo, { carries: false });
  const without = await integration(repo, forge, LAND(listFile), env);
  const merge = git(repo.bare, "rev-parse", "main");
  const carry = `carry ${before} ${merge}`;
  assert.equal(without.status, 1, without.stdout + without.stderr);
  assert.ok(
    without.stdout.includes(
      `; no complete baseline of the landed main ${merge}: run ${placesOf(repo).SX_FILL} ${carry}\n`,
    ),
    without.stdout,
  );
  fakeSxFill(repo);
  const carried = await integration(repo, forge, ["cleanup", listFile], env);
  assert.deepEqual([carried.status, carried.stderr], [0, ""], carried.stdout);
  assert.ok(
    carried.stdout.includes(
      "done: the landing moves main's baseline key (1 file, in spacing and plain comments only); carried over: the " +
        `baseline of ${short(merge)} is complete\n`,
    ),
    carried.stdout,
  );
  const status = `baseline-status ${merge} --capped`;
  assert.deepEqual(calls(), [status, carry, status, status, carry, status]);
});

/** Commits `files` (`null` deletes one) on `branch` of `repo`'s work and pushes it; its new head. */
function commitOn(repo, branch, files) {
  git(repo.work, "switch", "-q", branch);
  for (const [path, content] of Object.entries(files))
    if (content === null) git(repo.work, "rm", "-q", path);
    else {
      mkdirSync(join(repo.work, path, ".."), { recursive: true });
      writeFileSync(join(repo.work, path), content);
    }
  git(repo.work, "add", ".");
  git(repo.work, "commit", "-q", "-m", `Change ${Object.keys(files).join(", ")}`);
  git(repo.work, "push", "-q", "origin", branch);
  const head = git(repo.work, "rev-parse", "HEAD");
  git(repo.work, "switch", "-q", "main");
  return head;
}

test("cleanup carries the store of the replayed commit over where comments alone part its key from the merge's, adopting first only where it is not complete yet, and fails where code parts them (at #7976's and #9616's landings)", async () => {
  const wrap = "tests/helpers/type-core-oracles-wrap.ts";
  for (const [replayedCode, carries, isStored] of [
    [2, true, false],
    [2, true, true],
    [3, false, false],
    [3, false, true],
    [null, false, false],
  ]) {
    const { repo, forge, env, listFile } = await landable({
      start: {
        "tests/helpers/type-core-oracles.ts": 'export * from "./type-core-oracles-wrap.js";\n',
        [wrap]: "// one\nexport const wrap = 1;\n",
      },
      extra: { [wrap]: "// two\nexport const wrap = 2;\n" },
    });
    sharedClone(repo);
    git(repo.work, "branch", "replay", "move/b");
    // (null: a commit neither here nor on the forge any more)
    const replay = (comment) =>
      commitOn(repo, "replay", { [wrap]: `// ${comment}\nexport const wrap = ${replayedCode};\n` });
    const storeless = replayedCode === null ? undefined : replay("a replay without a store");
    const replayed = replayedCode === null ? "0".repeat(40) : replay("the one adopted");
    repo.list.adopt = "replay-1";
    repo.list.changes[0].replayed = storeless;
    repo.list.changes[1].replayed = replayed;
    writeFileSync(listFile, JSON.stringify(repo.list));
    const calls = fakeSxFill(repo, { replayed, isStored });
    const result = await integration(repo, forge, LAND(listFile), env);
    const merge = git(repo.bare, "rev-parse", "main");
    const status = `baseline-status ${merge} --capped`;
    const adopt = "adopt --campaign replay-1";
    assert.equal(result.status, carries ? 0 : 1, result.stdout + result.stderr);
    const carry = [`carry ${replayed} ${merge}`, status];
    assert.deepEqual(
      calls().filter((call) => !call.startsWith("baseline-status") || call === status),
      carries && isStored ? [status, ...carry] : [status, adopt, status, ...(carries ? carry : [])],
    );
    assert.equal(/, exit 1:$/mu.test(result.stdout), !(carries && isStored), result.stdout);
    assert.ok(
      result.stdout.includes(
        carries
          ? `; carried over from the replayed ${short(replayed)}: the baseline of ${short(merge)} is complete\n`
          : `; no complete baseline of the landed main ${merge}: run ${placesOf(repo).SX_FILL} ${adopt}\n`,
      ),
      result.stdout,
    );
    const lost = `; the replayed ${short(replayed)} is not here: whether its store carries over is not judged\n`;
    assert.equal(result.stdout.includes(lost), replayedCode === null, result.stdout);
  }
});

test("check counts the inputs listed at main or at the head, naming one the change adds or deletes (#4770)", async () => {
  const repo = setup({ inputs: ["b.txt", "old.mjs"], start: { "old.mjs": "export {};\n" } });
  const head = commitOn(repo, "move/b", {
    "old.mjs": null,
    "new.mjs": "export {};\n",
    "tests/families/baseline-inputs.txt": "# generated\nb.txt\nnew.mjs\n",
  });
  git(repo.work, "push", "-q", "origin", `${head}:refs/pull/102/head`);
  Object.assign(repo.list.changes[1], { head, replayed: head });
  repo.forge.pulls[1].head.sha = head;
  repo.forge.comments[1].body = `Approved at ${head}`;
  repo.reorder();
  const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(
    blockOf(result.stdout, "#102").includes(
      "  baseline inputs: 3 of 4 files: b.txt, new.mjs (added), old.mjs (deleted)\n",
    ),
    result.stdout,
  );
});

test("check says whether the landing replay stands for the commit it builds, afresh after main moves (#4841)", async () => {
  const program = "export const x = 1;\n";
  const repo = setup({ inputs: ["b.txt", "x.mjs"], start: { "x.mjs": program } });
  // (the replay's head: #102 merged with main, here its own head, which holds main's tip)
  repo.list.changes[1].replayed = repo.b;
  const forge = fakeForge(repo.forge);
  const verdict = async () => {
    const result = await integration(repo, forge, ["check", "LIST"]);
    const block = blockOf(result.stdout, "#102");
    return [result.status, block.slice(block.indexOf("  landing replay")).split("\n  diff")[0]];
  };
  const [status, said] = await verdict();
  assert.equal(status, 0, said);
  assert.match(
    said,
    /^ {2}landing replay on \w{10} for \w{10}: stands, its baseline inputs differ in spacing/u,
  );
  commitOn(repo, "main", { "x.mjs": "export const x = 2;\n" });
  const [moved, again] = await verdict();
  assert.equal(moved, 2);
  assert.match(
    again,
    /: run it again\n {4}DIFFERS x\.mjs\n {4}1 changed files in the baseline keys of /u,
  );
  repo.list.changes[1].replayed = "0".repeat(40);
  assert.match((await verdict())[1], /landing replay: the replayed head 0{40} is not here/u);
  repo.list.changes[1].replayed = [repo.b];
  const listed = await integration(repo, forge, ["check", "LIST"]);
  assert.deepEqual(
    [listed.status, listed.stderr.trim()],
    [2, 'change 2: "replayed" is not a full lowercase commit SHA'],
  );
});

test("check fails a change that moves main's baseline key, here through the oracle library, unless a landing replay LIST names stands for it, and names the adoption (#5178, #5182)", async () => {
  const wrap = "tests/helpers/type-core-oracles-wrap.ts";
  const repo = setup({
    start: {
      "tests/helpers/type-core-oracles.ts": 'export * from "./type-core-oracles-wrap.js";\n',
      [wrap]: "export const wrap = 1;\n",
    },
    extra: { [wrap]: "export const wrap = 2;\n" },
  });
  const forge = fakeForge(repo.forge);
  const verdict = async () => {
    const result = await integration(repo, forge, ["check", "LIST"]);
    const key = (pull) =>
      blockOf(result.stdout, pull).match(/^ {2}baseline key: .*(?:\n {4}.*)*/mu)?.[0];
    return [result.status, key("#101"), key("#102"), result.stdout];
  };
  const [status, kept, moved, stdout] = await verdict();
  assert.deepEqual([status, kept], [2, "  baseline key: main's"], stdout);
  assert.match(
    stdout,
    /^adoption: the landing moves main's baseline key and LIST names no "adopt"/mu,
  );
  assert.ok(
    moved.startsWith(
      '  baseline key: moves from main\'s, and no "replayed" of LIST stands for it or a commit above it: run the ' +
        `landing replay, or name the head it ran on as "replayed"\n    DIFFERS ${wrap}\n`,
    ),
    moved,
  );
  repo.list.changes[1].replayed = repo.b;
  const [replayed, , stands] = await verdict();
  assert.deepEqual(
    [replayed, stands],
    [0, `  baseline key: moves from main's; the landing replay on ${short(repo.b)} stands for it`],
  );
});

test("check takes a stack's one landing replay at its top for each change below it that moves the key (#5178)", async () => {
  const repo = setup({ stacked: true, inputs: ["a.txt", "b.txt"] });
  const top = repo.list.changes[2];
  top.replayed = top.head;
  const result = await integration(repo, fakeForge(repo.forge), ["check", "LIST"]);
  assert.equal(result.status, 0, result.stdout);
  for (const key of ["#101", "#102"])
    assert.ok(
      blockOf(result.stdout, key).includes(
        `  baseline key: moves from main's; the landing replay on ${short(top.head)} stands for #100's landing commit above it\n`,
      ),
      result.stdout,
    );
});

test("check lists each comment and review on each change written or edited since the landing order, for an owner's hold, and judges none", async () => {
  const repo = setup();
  const by = { login: "wqaed401" };
  const before = { on: 101, created_at: "2026-12-02T09:00:00Z", user: by };
  repo.forge.comments.push(
    { ...before, id: 498, body: "Before the order" },
    { ...before, id: 499, updated_at: "2026-12-02T10:01:00Z", body: "Owner: hold this change" },
    {
      id: 601,
      on: 101,
      created_at: "2026-12-02T10:05:00Z",
      user: by,
      body: "\nHold this, please\nmore",
    },
  );
  const review = { on: 102, id: 9, state: "COMMENT", body: "Looks fine", user: by };
  const forge = fakeForge({
    ...repo.forge,
    reviews: [{ ...review, submitted_at: "2026-12-02T10:10:00Z" }],
  });
  const result = await integration(repo, forge, ["check", "LIST"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const [key, lines] of [
    [
      "#101",
      "  since the order: 2, read each for an owner's hold:\n" +
        "    2026-12-02T09:00:00Z (edited 2026-12-02T10:01:00Z) wqaed401 comment 499: Owner: hold this change\n" +
        "    2026-12-02T10:05:00Z wqaed401 comment 601: Hold this, please\n",
    ],
    [
      "#102",
      "  since the order: 1, read each for an owner's hold:\n    2026-12-02T10:10:00Z wqaed401 review 9 COMMENT: Looks fine\n",
    ],
  ])
    assert.ok(blockOf(result.stdout, key).includes(lines), result.stdout);
});
test("where the queue does not take the landing's counters, cleanup leaves them with the whole command; a later one submits them, and again where that job failed", async () => {
  const { repo, forge, env, listFile } = await landable();
  const queue = placesOf(repo).SX_JOB;
  const working = readFileSync(queue, "utf8");
  writeFileSync(queue, "#!/bin/sh\necho 'sx-job submit: no dispatcher' >&2\nexit 2\n");
  const result = await integration(repo, forge, LAND(listFile), env);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  const [before, merge] = git(repo.bare, "rev-parse", "main^1", "main").split("\n");
  assert.ok(
    result.stdout.includes(
      "left: the landing's counters: sx-job submit refused (exit 2): sx-job submit: no dispatcher; to submit them: " +
        "sx-job submit --owner landing-check --campaign landing-integration-o4-1 --name counters --class light " +
        `--timeout 10m --checkout ${merge} -- bash -c ` +
        `'cd "$SX_CHECKOUT" && node tools/counters.mjs --json --base ${before}'\n`,
    ),
    result.stdout,
  );
  writeFileSync(queue, working);
  const later = await integration(repo, forge, ["cleanup", listFile]);
  assert.match(later.stdout, /^done: the landing's counters are queue job fake0001: /mu);
  const state = join(`${queue}.jobs`, "fake0001", "state.json");
  const failed = { ...JSON.parse(readFileSync(state, "utf8")), state: "failed", exit: 1 };
  writeFileSync(state, JSON.stringify(failed));
  const again = await integration(repo, forge, ["cleanup", listFile]);
  assert.match(again.stdout, /^done: the landing's counters are queue job fake0002: /mu);
});
