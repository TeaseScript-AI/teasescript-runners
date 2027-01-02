import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { gitIsolated } from "../fixture-git.mjs";
import { FORGE_ENV, fakeForge, output } from "../issues/fake-forge.mjs";
import { ROOT, Usage, quoted } from "./common.mjs";
import { PACKAGES_LACK } from "./evidence-report.mjs";

/** A cases file of the corpus's shape, one case: `casesFile` refuses an empty or another's (#5319). */
const CORPUS = '[{"name":"one","files":[{"path":"main.tease","source":"exit\\n"}]}]\n';
import { landingCleanup, landingRead, landingSubmit, readOut } from "./landing.mjs";
import { RUN_SHARDS } from "./results.mjs";

const ENV = gitIsolated(process.env);

function git(cwd, ...args) {
  const ran = spawnSync("git", ["-C", cwd, ...args], { env: ENV, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  return ran.stdout.trim();
}

/**
 * A stand-in `sx-fill` at `file`: `key` prints the commit's key, `baseline-status <commit> --capped` a baseline that is
 * `fill`, and without `--capped` a capped store, which a need for the full store never takes (#5829).
 */
function standInFill(file, fill) {
  writeFileSync(
    file,
    `#!/bin/sh\nif [ "$1" = key ]; then echo "key-of-$2"; elif [ "$3" = --capped ]; then echo "baseline src 1: ${fill}"; else echo "baseline src 1: capped at 256, not the full store"; fi\n`,
  );
  chmodSync(file, 0o755);
}

/**
 * A folder with a bare remote, a repository cloned from it with one commit on main, which holds an area's file
 * (`landing-submit` compares the checkout's `tests/families/`), a stand-in `sx-fill` and a queue that lists no job.
 */
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "landing-")));
  git(root, "init", "-q", "--bare", "-b", "main", "remote.git");
  git(root, "clone", "-q", join(root, "remote.git"), "work");
  const work = join(root, "work");
  mkdirSync(join(work, "tests", "families"), { recursive: true });
  writeFileSync(join(work, "tests", "families", "a.mjs"), "main\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "main");
  git(work, "push", "-q", "origin", "HEAD:refs/heads/main");
  standInFill(join(root, "sx-fill"), "complete");
  writeFileSync(join(root, "cases.json"), CORPUS);
  const packages = [join(root, "p")];
  mkdirSync(join(packages[0], "one"), { recursive: true });
  return {
    root,
    work,
    packages,
    env: {
      ...ENV,
      SX_FILL: join(root, "sx-fill"),
      SX_JOB: standInQueue(join(root, "sx-job-none"), []),
      CASES_JSON: join(root, "cases.json"),
    },
  };
}

const commit = (cwd, message) => {
  git(cwd, "commit", "-q", "--allow-empty", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
};

/** A context whose node tools are stand-ins answering `answer(script, args)`; git runs for real. */
function contextOf(env, cwd, answer) {
  const calls = [];
  const ran = [];
  const out = output();
  return {
    calls,
    ran,
    out,
    ctx: {
      env,
      cwd,
      root: cwd,
      out,
      fetch: undefined,
      run: (command, args) => {
        if (command !== process.execPath)
          return spawnSync(command, args, { env, encoding: "utf8" });
        const script = args[0].split("/").at(-1);
        calls.push([script, ...args.slice(1)]);
        ran.push(args[0]);
        return { status: 0, stdout: "", stderr: "", ...answer(script, args.slice(1)) };
      },
    },
  };
}

/** A stand-in `sx-job` at `file` whose `status` lists `jobs`, and exits 1 where they are none, as `sx-job` does. */
function standInQueue(file, jobs) {
  writeFileSync(
    file,
    `#!/bin/sh\necho '${JSON.stringify(jobs)}'\nexit ${jobs.length === 0 ? 1 : 0}\n`,
  );
  chmodSync(file, 0o755);
  return file;
}

test("landing-submit pushes the batch, queues its replay, records it and sets only LIST's adopt and replayed; it refuses an incomplete main store and a prefix again; a step that fails with nothing queued records nothing and deletes the branch it pushed, and one that queued jobs stays recorded", () => {
  const { root, work, packages, env: fixtureEnv } = fixture();
  const env = { ...fixtureEnv, ...FORGE_ENV, LANDING_LOG_DIR: join(root, "log") };
  try {
    const main = git(work, "rev-parse", "HEAD");
    const batch = commit(work, "batch");
    git(work, "checkout", "-q", "--detach", main);
    const list = join(root, "list.json");
    const listed = {
      branch: "integration/o4-9",
      order: "a field another tool adds",
      changes: [
        { pull: 1, head: "a".repeat(40), approval: "x" },
        { pull: 2, head: batch, approval: "y", evidence: "kept" },
      ],
    };
    writeFileSync(list, JSON.stringify(listed));
    const out = join(root, "landing");
    const assembled = { stdout: `${batch} on main ${main}, built here and not pushed:\n` };
    const run = (options, fill = env, steps = {}) => {
      const made = contextOf(fill, work, (script, args) =>
        script === "integration.mjs" ? assembled : (steps[args[0]] ?? {}),
      );
      const status = landingSubmit(
        { positional: [list], options: { owner: "o4-9", out, ...options } },
        made.ctx,
      );
      return { status, ...made };
    };
    const prefix = `o4-9-${main.slice(0, 10)}`;

    standInFill(join(root, "sx-fill-incomplete"), "incomplete");
    const refused = run({}, { ...env, SX_FILL: join(root, "sx-fill-incomplete") });
    assert.equal(refused.status, 2);
    assert.match(refused.out.text, new RegExp(`: sx-fill wait ${main} --capped\n$`, "u"));
    assert.deepEqual(
      refused.calls.map(([script]) => script),
      ["integration.mjs"],
    );

    const record = join(out, "landing-replay.json");
    const refusedSubmit = run({}, env, {
      submit: { status: 2, stdout: "refused: nothing queued\n" },
    });
    assert.equal(refusedSubmit.status, 2, refusedSubmit.out.text);
    assert.equal(existsSync(record), false);
    assert.equal(git(work, "ls-remote", "origin", `refs/heads/replay/${prefix}`), "");
    const [log] = readdirSync(join(root, "log"));
    assert.equal(readFileSync(join(root, "log", log), "utf8"), `replay/${prefix} ${batch}\n`);
    assert.deepEqual(JSON.parse(readFileSync(list, "utf8")), listed);

    const counted = (jobs) =>
      `jobs: 9 in one batch\ndry, nothing queued: ${jobs}\nthe last of them: sx-job submit x\neach job's arguments, one a line: f\n`;
    const dry = run({ dry: true, packages }, env, {
      submit: { stdout: `${counted("p-set 9 at landing")}campaigns: p-plan, p-set, p-areas\n` },
      evidence: { stdout: counted("p-packages 9 at landing") },
    });
    assert.equal(dry.status, 0);
    assert.deepEqual(
      dry.out.text.split("\n").filter((line) => /^(?:\w+ exit|dry,)/u.test(line)),
      [
        "submit exit 0:",
        "dry, nothing queued: p-set 9 at landing",
        "evidence exit 0:",
        "dry, nothing queued: p-packages 9 at landing",
      ],
    );
    assert.deepEqual(
      dry.calls.slice(1).map((call) => call.at(-1)),
      ["--dry", "--dry"],
    );
    assert.equal(existsSync(record), false);
    assert.equal(git(work, "ls-remote", "origin", `refs/heads/replay/${prefix}`), "");
    assert.deepEqual(JSON.parse(readFileSync(list, "utf8")), listed);

    // (who makes the areas stands far above a step's last lines, and closes the whole)
    const areas = "areas: run on our workers: landing 11111111111111: 3; its reason's second line";
    const done = run({ packages }, env, {
      submit: {
        stdout: `${areas.replace("; ", "\n    ")}\nplan: 1\njobs: 2\n3\ncampaigns: p-plan\n`,
      },
    });
    assert.equal(done.status, 0, done.out.text);
    assert.ok(done.out.text.includes(`submit exit 0:\n${areas}\njobs: 2\n`), done.out.text);
    assert.equal(done.out.text.trim().split("\n").at(-1), areas);
    assert.deepEqual(done.calls.slice(1), [
      [
        "compiler-replay.mjs",
        "submit",
        main,
        batch,
        "--owner",
        "o4-9",
        "--campaign",
        prefix,
        "--baseline",
        "--store",
        "--capped",
        "--github",
        "--priority",
        "landing",
      ],
      [
        "compiler-replay.mjs",
        "evidence",
        main,
        batch,
        "--owner",
        "o4-9",
        "--campaign",
        `${prefix}-evidence`,
        "--areas",
        "",
        "--two-trees",
        "--priority",
        "landing",
        "--packages",
        ...packages,
      ],
    ]);
    assert.equal(
      git(work, "ls-remote", "origin", `refs/heads/replay/${prefix}`).split("\t")[0],
      batch,
    );
    listed.adopt = `${prefix}-*`;
    listed.changes[1].replayed = batch;
    assert.deepEqual(JSON.parse(readFileSync(list, "utf8")), listed);
    const { replays } = JSON.parse(readFileSync(record, "utf8"));
    assert.deepEqual(
      replays.map(({ main: m, batch: b, prefix: p, evidence, branch }) => [
        m,
        b,
        p,
        evidence,
        branch,
      ]),
      [[main, batch, prefix, `${prefix}-evidence`, `replay/${prefix}`]],
    );
    assert.match(
      done.out.text,
      new RegExp(
        `sx-job wait --owner o4-9 --campaign '${prefix}-\\*' --passive --remaining 0 --max 55m\n`,
        "u",
      ),
    );

    const again = run({});
    assert.equal(again.status, 2);
    assert.equal(again.calls.length, 1);

    // (a builder's, before an approval: it keeps no landing from the queue's level landing, one owner's at a time)
    const { approval, ...unapproved } = listed.changes[1];
    writeFileSync(
      list,
      JSON.stringify({ ...listed, changes: [listed.changes[0], { ...unapproved, pull: 2 }] }),
    );
    const early = run({ campaign: "early", packages });
    assert.equal(early.status, 0, early.out.text);
    for (const call of early.calls.slice(1))
      assert.equal(call[call.indexOf("--priority") + 1], "campaign");
    assert.match(early.out.text, /--campaign 'early-\*' --remaining 0 /u);
    assert.match(
      early.out.text,
      /once the landing is ordered: sx-job priority landing --owner o4-9 --campaign 'early-\*'\n/u,
    );
    writeFileSync(
      list,
      JSON.stringify({ ...listed, changes: [listed.changes[0], { ...unapproved, approval }] }),
    );

    const queued = { ...env, SX_JOB: standInQueue(join(root, "sx-job-some"), []) };
    writeFileSync(
      join(root, "sx-job-unread"),
      "#!/bin/sh\necho 'cannot reach the queue' >&2\nexit 1\n",
    );
    chmodSync(join(root, "sx-job-unread"), 0o755);
    const unread = { ...env, SX_JOB: join(root, "sx-job-unread") };
    // (unread before the submission: it stops with the reason and has pushed nothing)
    assert.throws(
      () => run({ campaign: "u" }, unread),
      (error) =>
        error instanceof Usage && /^the queue's jobs of u-\* .*: cannot reach/u.test(error.message),
    );
    assert.equal(git(work, "ls-remote", "origin", "refs/heads/replay/u"), "");
    const some = join(root, "sx-job-some");
    for (const [campaign, after] of [
      ["q", () => standInQueue(some, [{ id: "0".repeat(14) }])],
      ["u", () => writeFileSync(some, "#!/bin/sh\nexit 1\n")],
    ]) {
      standInQueue(some, []);
      const failed = run({ campaign }, queued, {
        get submit() {
          after();
          return { status: 1 };
        },
      });
      assert.equal(failed.status, 1, failed.out.text);
      assert.equal(
        git(work, "ls-remote", "origin", `refs/heads/replay/${campaign}`).split("\t")[0],
        batch,
      );
    }
    assert.deepEqual(
      JSON.parse(readFileSync(record, "utf8")).replays.map(({ prefix: p }) => p),
      [prefix, "early", "q", "u"],
    );

    // (a branch already on the remote, at an older tip, is refused before the queue and kept)
    git(work, "push", "-q", "origin", `${main}:refs/heads/replay/e`);
    const there = run({ campaign: "e" }, env, { submit: { status: 2 } });
    assert.equal(there.status, 2, there.out.text);
    assert.equal(there.calls.length, 1);
    assert.equal(git(work, "ls-remote", "origin", "refs/heads/replay/e").split("\t")[0], main);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("landing-submit after a voided replay on the same main queues every part under a name that is free, refuses beside one not voided, and its last line names a step that failed (Q-818)", () => {
  const { root, work, packages, env: fixtureEnv } = fixture();
  const home = process.env.HOME;
  try {
    // (where `evidence` keeps the names it used)
    process.env.HOME = root;
    const queue = (jobs) => ({
      ...fixtureEnv,
      ...FORGE_ENV,
      LANDING_LOG_DIR: join(root, "log"),
      SX_JOB: standInQueue(join(root, "sx-job"), jobs),
    });
    const main = git(work, "rev-parse", "HEAD");
    const batch = commit(work, "batch");
    git(work, "checkout", "-q", "--detach", main);
    const list = join(root, "list.json");
    const changes = [{ pull: 1, head: batch, approval: "x" }];
    writeFileSync(list, JSON.stringify({ branch: "integration/o4-9", changes }));
    const run = (out, { env = queue([]), steps = {}, ...options } = {}) => {
      const made = contextOf(env, work, (script, args) =>
        script === "integration.mjs"
          ? { stdout: `${batch} on main ${main}, built here and not pushed:\n` }
          : (steps[args[0]] ?? {}),
      );
      const status = landingSubmit(
        {
          positional: [list],
          options: { owner: "o4-9", out: join(root, out), packages, ...options },
        },
        made.ctx,
      );
      const names = made.calls.slice(1).map((call) => call[call.indexOf("--campaign") + 1]);
      return { status, names, text: made.out.text, last: made.out.text.trim().split("\n").at(-1) };
    };
    const remove = (prefix) => git(work, "push", "-q", "origin", `:refs/heads/replay/${prefix}`);
    const first = `o4-9-${main.slice(0, 10)}`;
    const parts = (prefix) => [prefix, `${prefix}-evidence`];

    assert.deepEqual(run("a").names, parts(first));
    const beside = run("a");
    assert.deepEqual([beside.status, beside.names], [2, []]);
    assert.match(beside.text, /^refused: origin already has replay\/.* --voided /mu);

    // (voided, as `landing-cleanup` leaves it: the branch gone, its record and its evidence's name kept)
    remove(first);
    const second = run("a");
    assert.deepEqual([second.status, second.names], [0, parts(`${first}.2`)], second.text);
    assert.equal(JSON.parse(readFileSync(list, "utf8")).adopt, `${first}.2-*`);
    remove(`${first}.2`);
    mkdirSync(join(root, "work", "replay-evidence"), { recursive: true });
    writeFileSync(join(root, "work", "replay-evidence", `${first}-evidence.json`), "{}");
    assert.deepEqual(run("b").names, parts(`${first}.2`));
    remove(`${first}.2`);
    const named = run("b", { campaign: first });
    assert.deepEqual([named.status, named.names], [2, []]);
    assert.match(named.last, /-evidence\.json holds a replay .* already: leave --campaign out /u);
    const queued = run("b", { campaign: "g", env: queue([{ id: "0".repeat(14) }]) });
    assert.deepEqual([queued.status, queued.names], [2, []]);
    assert.match(queued.last, /^refused: the queue holds a replay g already/u);

    // (the evidence refused while the areas run on)
    const failed = run("c", {
      campaign: "e",
      steps: {
        get evidence() {
          queue([{ id: "0".repeat(14) }]);
          return { status: 2 };
        },
      },
    });
    assert.equal(failed.status, 2);
    assert.match(
      failed.last,
      /^FAILED at evidence \(exit 2, above\): evidence not queued whole, LIST unchanged; to begin again: landing-cleanup .*c --voided e, then landing-submit without --campaign$/u,
    );
    // (another name beside one that is not voided)
    assert.match(run("c").text, /^NOTE: e, on this main too, is not voided .* --voided e$/mu);
  } finally {
    process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
});

test("landing-submit says before it builds the batch whether its package folders hold the current set, takes that set as `current`, and refuses a folder that holds no package; landing-read says the same of the recorded folders (#9671)", async () => {
  const { root, work, packages, env: fixtureEnv } = fixture();
  const home = process.env.HOME;
  try {
    process.env.HOME = root;
    const named = join(root, "converted-set");
    const log = { LANDING_LOG_DIR: join(root, "log") };
    const env = { ...fixtureEnv, ...FORGE_ENV, ...log, SX_ASK_SET: named };
    const [old] = packages;
    const current = join(root, "sets", "converted-2");
    mkdirSync(join(current, "one"), { recursive: true });
    mkdirSync(join(root, "bare"));
    symlinkSync(current, join(root, "link"));
    const list = join(root, "list.json");
    const changes = [{ pull: 1, head: "a".repeat(40) }];
    writeFileSync(list, JSON.stringify({ branch: "integration/o4-9", changes }));
    const [main, out] = [git(work, "rev-parse", "HEAD"), join(root, "landing")];
    const step = (given, options = {}) => {
      const made = contextOf(env, work, (script) =>
        script === "integration.mjs" ? { stdout: `${main} on main ${main}, built here\n` } : {},
      );
      const asked = { owner: "o4-9", out, packages: given, dry: true, ...options };
      const status = landingSubmit({ positional: [list], options: asked }, made.ctx);
      const taken = made.calls.at(-1).filter((_, at, all) => all[at - 1] === "--packages");
      return [status, made.out.text.split("\n")[0], taken];
    };
    const is = "converted-2 is the current set of the converted Teases";
    const not = `NOT THE CURRENT SET of the converted Teases, which is ${current} (${named}): --packages current takes it`;

    const unknown = "whether that is the current set of the converted Teases is not known: ";
    assert.ok(step([old])[1].startsWith(`packages: ${old}; ${unknown}ENOENT`));
    for (const [text, why] of [
      ["\n", "nothing"],
      [`${list}\n`, `${list}, which is no folder`],
    ]) {
      writeFileSync(named, text);
      assert.deepEqual(step([old])[1], `packages: ${old}; ${unknown}${named} names ${why}`);
    }
    assert.throws(() => step(["current"]), /--packages current: the current set is not known: /u);
    writeFileSync(named, `${current}\n`);
    for (const [given, taken, said] of [
      [["current"], [current], is],
      [[join(root, "link")], [current], is],
      [[old, current], [old, current], is],
      [[old], [old], not],
    ])
      assert.deepEqual(step(given), [0, `packages: ${taken.join(", ")}; ${said}`, taken]);
    for (const [name, why] of [
      ["converted-9", "no such folder"],
      ["bare", "no package in it"],
      ["cases.json", "ENOTDIR"],
    ])
      assert.throws(
        () => step([current, join(root, name)]),
        (error) => error instanceof Usage && error.message.includes(`${join(root, name)}: ${why}`),
      );

    // (at the reading, as the submission said it, whatever its folder's name holds by now)
    const reads = async () => {
      const read = output();
      const run = (command, args) => {
        if (command === "sx-job") return { status: 0, stdout: "[]" };
        if (command !== "git") writeFileSync(args.at(-1), JSON.stringify(collectOf([], {})));
        return { status: 0, stdout: "", stderr: "" };
      };
      const ctx = { env: { ...env, SX_JOB: "sx-job" }, families: root, run, out: read };
      await landingRead({ positional: [out], options: {} }, ctx);
      return read.text.split("\n").find((line) => /^packages(?: at the submission)?: /u.test(line));
    };
    assert.equal(step([current], { dry: false })[0], 0);
    const then = `packages at the submission: ${current}; ${is}`;
    assert.equal(await reads(), then);
    renameSync(current, `${current}-moved`);
    const gone = `${named} names ${current}, which is no folder`;
    assert.equal(await reads(), `${then}; the current set is not known now: ${gone}`);
    writeFileSync(named, `${current}-moved\n`);
    assert.equal(await reads(), `${then}; the current set is ${current}-moved now`);
    assert.equal(step([old], { dry: false, campaign: "old" })[0], 0);
    rmSync(old, { recursive: true });
    renameSync(`${current}-moved`, old);
    writeFileSync(named, `${old}\n`);
    const other = `packages at the submission: ${old}; ${not.replace(current, `${current}-moved`)}`;
    assert.equal(await reads(), `${other}; the current set is ${old} now`);
    const none = "packages: none, so no converted Tease is compiled";
    assert.deepEqual(step(undefined, { dry: false, campaign: "bare" }), [0, none, []]);
    assert.equal(await reads(), none);
  } finally {
    process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
});

test("landing-submit submits from a checkout of the batch it makes where this one's tests/families/ is not the batch's, stops before it pushes where that cannot be installed, and submits from here at any commit of the batch's tree (#7079, #7451)", () => {
  const { root, work, env: fixtureEnv } = fixture();
  const env = { ...fixtureEnv, PATH: `${root}:${process.env.PATH}` };
  const installs = (status) => {
    writeFileSync(
      join(root, "install-worktree"),
      `#!/bin/sh\necho "installs $1"\nexit ${status}\n`,
    );
    chmodSync(join(root, "install-worktree"), 0o755);
  };
  try {
    const main = git(work, "rev-parse", "HEAD");
    writeFileSync(join(work, "tests", "families", "a.mjs"), "batch\n");
    git(work, "add", ".");
    const batch = commit(work, "batch");
    git(work, "checkout", "-q", "--detach", main);
    const list = join(root, "list.json");
    writeFileSync(
      list,
      JSON.stringify({ branch: "integration/o4-9", changes: [{ pull: 2, head: batch }] }),
    );
    const run = () => {
      const made = contextOf(env, work, (script) =>
        script === "integration.mjs"
          ? { stdout: `${batch} on main ${main}, built here and not pushed:\n` }
          : {},
      );
      const options = { owner: "o4-9", out: join(root, "landing"), dry: true };
      return { status: landingSubmit({ positional: [list], options }, made.ctx), ...made };
    };

    const there = join(root, `replay-o4-9-${main.slice(0, 10)}`);
    installs(1);
    const stopped = run();
    assert.equal(stopped.status, 1);
    assert.equal(stopped.calls.length, 1);
    assert.match(
      stopped.out.text,
      new RegExp(
        `^stopped: install-worktree ${there} failed, nothing pushed:\ninstalls ${there}$`,
        "mu",
      ),
    );
    // (the checkout the stopped run left is taken again)
    installs(0);
    const made = run();
    assert.equal(made.status, 0, made.out.text);
    assert.ok(made.out.text.includes("(tests/families/a.mjs differs): submitting from"));
    assert.equal(git(there, "rev-parse", "HEAD"), batch);
    assert.equal(made.ran[1], join(there, "tools", "compiler-replay.mjs"));

    // (another commit of the batch's tree, as a later assemble on the same main builds)
    // (a checkout that holds another's work is neither submitted from nor changed)
    writeFileSync(join(there, "tests", "families", "a.mjs"), "someone's\n");
    const taken = run();
    assert.equal(taken.status, 2);
    assert.equal(taken.calls.length, 1);
    assert.ok(
      taken.out.text.includes(`refused: ${there} has changed or new files, nothing pushed`),
    );
    assert.equal(readFileSync(join(there, "tests", "families", "a.mjs"), "utf8"), "someone's\n");
    git(
      work,
      "checkout",
      "-q",
      "--detach",
      git(work, "commit-tree", `${batch}^{tree}`, "-p", main, "-m", "again"),
    );
    const passed = run();
    assert.equal(passed.status, 0, passed.out.text);
    assert.equal(passed.calls[1][1], "submit");
    assert.notEqual(passed.ran[1], made.ran[1]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const place = (...parts) => JSON.stringify(parts);
const A = place("g.mjs", "a", "1".repeat(64));
const B = place("g.mjs", "b", "2".repeat(64));
const C = place("g.mjs", "c", "3".repeat(64));
const S = place("all:s", "4".repeat(64));
// (a case `messages`' #1268 generator names meant not to parse, by its place)
const GUARD = place(
  "incompatible-stores-and-placeholder-guard-fixes.mjs",
  "pasted guard with ellipsis",
  "a2936031a11d5671d8a422c353d5357c31bbe1d9a9e0a6c2e66856979634fefe",
);
const clean = { exceptions: 0, unanswered: 0, uncompared: 0, unparsed: 0, uncharged: 0 };
const replay = { prefix: "p", batch: "b", main: "m", cases: "/c", digest: "d" };
const collectOf = (places, classed, extra = {}) => ({
  status: 1,
  reasons: [],
  areas: { copies: clean },
  set: {
    stalled: 0,
    uncharged: 0,
    differences: places
      .filter(([part]) => part === "set")
      .flatMap(([, p]) => [
        { place: p, what: "work" },
        { place: p, what: "work" },
      ]),
  },
  stalls: { unread: null, stalled: 0, candidate: 0, unknown: 0, unavailable: 0 },
  unread: [],
  facts: {},
  aside: [],
  newly: {},
  differences: places.filter(([part]) => part !== "set").map(([area, p]) => ({ area, place: p })),
  classed,
  ...extra,
});

test("readOut puts first what no ledger holds: faults, sources in no ledger or under another class there, package lines and changes without a ledger", () => {
  // (unparsed: A named in copies; A's name with another text, A in joins and 13 others are not)
  const edited = place("g.mjs", "a", "5".repeat(64));
  const others = Array.from({ length: 13 }, (_, n) => place("g.mjs", `u${n}`, "6".repeat(64)));
  const unparsed = (places) => ({ unresolved: places.map((p) => ({ place: p, why: "unparsed" })) });
  const batch = collectOf(
    [
      ["copies", A],
      ["copies", B],
      ["copies", C],
      ["set", S],
    ],
    { copies: { [A]: "k1", [B]: "k2", [C]: "k1" } },
    {
      areas: {
        copies: { ...clean, uncompared: 4, unparsed: 15 },
        joins: { ...clean, unparsed: 1 },
      },
      coverage: { copies: unparsed([A, edited, ...others]), joins: unparsed([A]) },
      facts: {
        copies: {
          sources: 3,
          without: 0,
          unread: 0,
          classes: { "base plan | head threw RangeError": 1 },
        },
      },
      // (two attempts of one shard, neither standing: one rerun, of the last)
      attempts: [
        {
          shard: "copies-1of4",
          attempts: [
            { id: "j0", stands: false },
            { id: "j1", stands: false },
          ],
        },
      ],
      capped: {
        size: 256,
        apart: { copies: { first: 36, last: 63, of: 64 } },
        daily: {
          copies: [{ generator: "g.mjs", size: 256, check: "publication", sources: 2, runs: 8 }],
        },
      },
      planVersion: "the plan's version moved",
    },
  );
  const own = collectOf(
    [
      ["copies", A],
      ["copies", B],
      ["copies", C],
      ["copies", "elsewhere"],
    ],
    // (a ledger collected before #5759 names today's outcome last, which no class holds now)
    { copies: { [A]: "k1 | today plan = route's", [B]: "k3 | today compile error" } },
  );
  const evidence = {
    status: 1,
    // (what differs is held against the ledgers, that nothing was compared by none)
    reasons: [
      "set: nothing completed on both trees",
      "packages: differs: package 1: forward: answers",
    ],
    notRun: [],
    parts: {
      packages: {
        moved: [],
        malformed: [],
        unavailable: [],
        differences: ["package 1: forward: answers", "package 2: forward: answers"],
        asked: ["package 3: forward: questions", "package 4: forward: questions"],
      },
    },
    work: [],
  };
  const reading = readOut({
    replay,
    owner: "o",
    changes: [1, 2],
    digest: "changed",
    jobs: [
      {
        id: "j0",
        campaign: "p-areas",
        name: "copies-1of4",
        state: "failed",
        exit: 1,
        outcome: null,
      },
      {
        id: "j1",
        campaign: "p-areas",
        name: "copies-1of4",
        state: "failed",
        exit: 1,
        outcome: null,
      },
    ],
    batch,
    evidence,
    ledgers: new Map([[1, own]]),
    packageLedgers: new Map([
      // (a ledger from before #7843, its questions among its differences)
      [
        1,
        {
          parts: {
            packages: {
              differences: ["package 1: forward: answers", "package 3: forward: questions"],
            },
          },
        },
      ],
    ]),
    sources: {
      ledger: new Map([[1, "o/own"]]),
      packages: new Map(),
      notes: new Map([[1, "/l.md"]]),
    },
    meant: new Set([`copies\t${A}`]),
  });
  assert.deepEqual(reading.items, [
    "no ledger can hold: the cases file /c differs from the one submitted (d)",
    "no ledger can hold: jobs p-areas failed: exit 1: 2: copies-1of4; copies-1of4",
    "no ledger can hold: copies: 4 uncompared",
    `no ledger can hold: copies: 14 unparsed: g.mjs a 555555555555; ${others.map((_, n) => `g.mjs u${n} 666666666666`).join("; ")}`,
    "no ledger can hold: joins: 1 unparsed: g.mjs a 111111111111",
    "no ledger can hold: copies: 1 sources base plan | head threw RangeError",
    "no ledger can hold: packages: set: nothing completed on both trees",
    "in no ledger: set: without facts (work): 1: all:s 444444444444",
    "another class in its ledger: copies: k1 (#1: without facts): 1",
    "another class in its ledger: copies: k2 (#1: k3): 1",
    "in no packages ledger: packages: forward: answers: 1: 2",
    "in no packages ledger: packages: forward: questions: 1: 4",
    "given no ledger: #2: read their ledgers by hand",
  ]);
  // (work alone in no ledger is no answer that differs)
  assert.ok(!reading.lines.some((line) => line.includes(" apart p ")));
  assert.ok(reading.lines.includes("copies: k1: 2; #1 2/1"));
  assert.deepEqual(reading.lines.slice(1, 5), [
    "capped at 256: no size above 256 run, nor copies' shards 36-63 of 64 (its heap cases), nor 8 runs the daily comparison on main owes it",
    "- copies g.mjs @256 publication: 2 sources, 8 runs",
    "the plan's version moved",
    PACKAGES_LACK,
  ]);
  assert.ok(reading.lines.includes("#1: replay o/own; packages none; markdown ledger /l.md"));
  assert.ok(reading.lines.includes("#1: 1 copies sources differ in its replay alone"));
  assert.ok(reading.lines.includes("copies: 1 unparsed sources their generators name meant so"));
  assert.deepEqual(
    reading.lines.filter((line) => line.includes("rerun-shard")),
    [
      "copies-1of4: CASES_JSON=/c node tools/compiler-replay.mjs rerun-shard p m b j1 --owner o --baseline",
    ],
  );

  const both = ([base, head]) => ({ forward: [base, head], reversed: [base, head] });
  // (a failed shard whose rerun stands is a note, no longer the remainder; sources cut by memory on both sides are in
  // it, #5561; a case left out of the store is named as not compared where its area was replayed)
  const held = readOut({
    replay,
    changes: [1],
    digest: "d",
    jobs: [
      { id: "j1", campaign: "p-areas", name: "copies-1of4", state: "failed", exit: 1 },
      { id: "j2", campaign: "p-areas", name: "copies-1of4", state: "done", exit: 0 },
    ],
    batch: collectOf(
      [["copies", A]],
      { copies: { [A]: "k1" } },
      {
        areas: { copies: { ...clean, memoryCut: 2 } },
        leftOut: { copies: [{ generator: "g.mjs", name: "big@1024", why: "needs 6,144 MB (#1)" }] },
        attempts: [
          {
            shard: "copies-1of4",
            attempts: [
              { id: "j1", stands: false },
              { id: "j2", stands: true },
            ],
          },
        ],
      },
    ),
    // (packages without a plan on both trees are counted by why, one that a tree gives a plan is a difference, #9671)
    evidence: {
      status: 0,
      parts: {
        packages: {
          uncompiled: 0,
          compiles: { a: both("PP"), b: both("SS"), c: both("SS"), d: both("DD"), e: both("PS") },
        },
      },
    },
    ledgers: new Map([[1, collectOf([["copies", A]], { copies: { [A]: "k1" } })]]),
    packageLedgers: new Map(),
    sources: { ledger: new Map(), packages: new Map(), notes: new Map() },
  });
  assert.equal(held.remainder, 1);
  assert.deepEqual(held.lines.slice(1, 5), [
    "packages without a plan on both trees in at least one mode: 1 completed without a result, 2 refused by the route, of 5 (one can count under two reasons)",
    "",
    "Remainder:",
    "- no ledger can hold: copies: 2 sources cut by memory on both sides, not compared",
  ]);
  assert.ok(held.lines.includes("copies-1of4: j2 stands; not j1"));
  const left = held.lines.indexOf(
    "Left out by name, not compared by this landing (its head ran none of them):",
  );
  assert.equal(held.lines[left + 1], "copies g.mjs big@1024: needs 6,144 MB (#1)");
});

test("readOut puts each part of the reports that was not read in the remainder, and newly answered sources in a note", () => {
  const { items, lines } = readOut({
    replay,
    changes: [],
    digest: "d",
    jobs: [],
    batch: collectOf(
      [],
      {},
      {
        status: 3,
        reasons: ["copies: 1 of 64 shards"],
        set: { stalled: 1, uncharged: 2, differences: [] },
        stalls: { unread: "no file", stalled: 1, candidate: 2, unknown: 3, unavailable: 4 },
        unread: ["r1", "r2"],
        facts: { copies: { without: 1, unread: 2, classes: {} } },
        newly: { copies: { sources: 3 }, joins: { sources: 0 } },
      },
    ),
    evidence: {
      status: 3,
      notRun: ["set: owed 16 of 17 listed"],
      parts: { packages: { malformed: ["m"], unavailable: ["u", "v"] } },
    },
    ledgers: new Map(),
    packageLedgers: new Map(),
    sources: { ledger: new Map(), packages: new Map(), notes: new Map() },
  });
  assert.deepEqual(
    items,
    [
      "short: copies: 1 of 64 shards",
      "set: 1 stalled, 2 uncharged",
      "stalls not judged: no file",
      "stalls: 1 stalled",
      "stalls: 2 candidate",
      "stalls: 3 unknown",
      "stalls: 4 unavailable",
      "2 records whose differences are unread",
      "copies: 1 differing sources without facts",
      "copies: 2 fact lines unread",
      'packages not run: "set: owed 16 of 17 listed"',
      "packages: 1 malformed",
      "packages: 2 unavailable",
    ].map((text) => `no ledger can hold: ${text}`),
  );
  assert.deepEqual(lines.slice(lines.indexOf("Notes:") + 1), ["copies: 3 sources newly answered"]);
});

test("readOut holds a source at a size no ledger names by a ledger's largest smaller size of it in the same class, as a note, and lists one in another class (#5429)", () => {
  const at = (size, digit) => place("g.mjs", `grow@${size}`, digit.repeat(64));
  const ledger = collectOf(
    [
      ["copies", at(64, "5")],
      ["copies", at(256, "6")],
    ],
    { copies: { [at(64, "5")]: "k2", [at(256, "6")]: "k1" } },
  );
  // (@512 in the class of a smaller size the ledger holds, but not of its largest: listed)
  const reading = readOut({
    replay,
    changes: [1],
    digest: "d",
    jobs: [],
    batch: collectOf(
      [
        ["copies", at(512, "7")],
        ["copies", at(1024, "8")],
      ],
      { copies: { [at(512, "7")]: "k2", [at(1024, "8")]: "k1" } },
    ),
    evidence: null,
    ledgers: new Map([[1, ledger]]),
    packageLedgers: new Map(),
    sources: { ledger: new Map(), packages: new Map(), notes: new Map() },
  });
  assert.deepEqual(reading.items, ["in no ledger: copies: k2: 1: g.mjs grow@512 777777777777"]);
  assert.ok(
    reading.lines.includes(
      "held at a smaller size in its class: #1: copies: k1: 1: g.mjs grow@1024 888888888888 (@256)",
    ),
    reading.lines.join("\n"),
  );
});

test("landing-read reads a ledger's place under the id the renames beside the areas map its old generator to, only where that generator alone in its area has the renamed one's sources: an entry naming another generator, with a source of that name and key or with every source alike, leaves the place in no ledger, at a smaller size too (#5556)", async () => {
  const root = mkdtempSync(join(tmpdir(), "landing-"));
  try {
    const { generatorsOf, sourceKey, sourcesKey } =
      await import("../../tests/families/sources.mjs");
    writeFileSync(join(root, "cases.json"), CORPUS);
    const list = join(root, "list.json");
    writeFileSync(list, JSON.stringify({ branch: "integration/x", changes: [{ pull: 1 }] }));
    const digest = createHash("sha256").update(CORPUS).digest("hex");
    const replays = [{ ...replay, evidence: null, digest, cases: join(root, "cases.json") }];
    writeFileSync(join(root, "landing-replay.json"), JSON.stringify({ list, owner: "o", replays }));
    // (`old.mjs` was renamed `g.mjs`, beside another generator `h.mjs`; the ledger ran before the rename, and `at`
    // gives its place and the batch's from each generator's sources)
    let made = 0;
    const read = async ({ g, h }, id, at) => {
      const families = join(root, `families-${(made += 1)}`);
      mkdirSync(join(families, "copies"), { recursive: true });
      writeFileSync(join(families, "copies", "g.mjs"), g);
      writeFileSync(join(families, "copies", "h.mjs"), h);
      const sources = new Map(
        (await generatorsOf(join(families, "copies"))).map((one) => [one.name, one.sources]),
      );
      const renames = { copies: { "old.mjs": { id, sources: sourcesKey(sources.get("g.mjs")) } } };
      writeFileSync(join(families, "renamed.json"), JSON.stringify(renames));
      const [ledger, batch] = at(sources.get("g.mjs"));
      const run = (command, args) => {
        if (command === "sx-job") return { status: 0, stdout: JSON.stringify([{ state: "done" }]) };
        if (command === "git") return { status: 128 };
        const held = args[2] === "p" ? batch : ledger;
        writeFileSync(
          args.at(-1),
          JSON.stringify(collectOf([["copies", held]], { copies: { [held]: "k1" } })),
        );
        return { status: 1, stdout: "", stderr: "" };
      };
      const ctx = { env: { SX_JOB: "sx-job" }, families, out: output(), run };
      await landingRead({ positional: [root], options: { ledger: ["#1=o1/own"] } }, ctx);
      return JSON.parse(readFileSync(join(root, "reading.json"), "utf8")).items;
    };
    const two = 'export const cases = [["a", "exit\\n"], ["b", "exit\\n"]];\n';
    const one = 'export const cases = [["a", "exit\\n"]];\n';
    const exact =
      (to) =>
      ([a]) => [place("old.mjs", "a", sourceKey(a)), place(to, "a", sourceKey(a))];
    const unheld = /^in no ledger: copies: k1: 1: h\.mjs /u;
    assert.deepEqual(await read({ g: two, h: one }, "g.mjs", exact("g.mjs")), []);
    // (another replay's reading before this one stays, in a folder of its prefix, #7451)
    writeFileSync(join(root, "reading.txt"), "Landing replay earlier: batch b on main m\n");
    assert.match((await read({ g: two, h: one }, "h.mjs", exact("h.mjs"))).join("\n"), unheld);
    assert.deepEqual(readdirSync(join(root, "earlier")).sort(), [
      "collect.json",
      "reading.json",
      "reading.txt",
    ]);
    assert.match((await read({ g: two, h: two }, "h.mjs", exact("h.mjs"))).join("\n"), unheld);
    // (the ledger's `grow@4` beside the batch's `grow@8` in one class: held at a smaller size, were the entry read)
    const grow = 'export const shapes = { grow: (n) => "let x = " + n + "\\nexit\\n" };\n';
    const sized = ([at4, at8]) => [
      place("old.mjs", at4.name, sourceKey(at4)),
      place("h.mjs", at8.name, sourceKey(at8)),
    ];
    assert.match((await read({ g: grow, h: grow }, "h.mjs", sized)).join("\n"), unheld);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A landing's folder in `root`: the cases file, a list of `pulls` and the record of its replay `p`; the cases file. */
function recorded(root, pulls) {
  const cases = join(root, "cases.json");
  const list = join(root, "list.json");
  writeFileSync(cases, CORPUS);
  writeFileSync(
    list,
    JSON.stringify({ branch: "integration/x", changes: pulls.map((pull) => ({ pull })) }),
  );
  const digest = createHash("sha256").update(CORPUS).digest("hex");
  const replays = [{ ...replay, evidence: null, digest, cases }];
  writeFileSync(join(root, "landing-replay.json"), JSON.stringify({ list, owner: "o", replays }));
  return cases;
}

test("readOut says of a source whose base tree was not made that nothing ran on it, and of one the time to name them did not reach that it has no class, and gives the command that compiles it on both; a ledger without that tree is held to its head alone", () => {
  const classes = "base tree not made (exit 1: no room) | head plan";
  const report = (of) =>
    collectOf(
      [["copies", A]],
      { copies: { [A]: of } },
      { facts: { copies: { sources: 1, without: 0, unread: 0, classes: { [of]: 1 } } } },
    );
  const read = (batch, ledger) =>
    readOut({
      replay,
      changes: [1],
      digest: "d",
      jobs: [],
      batch,
      evidence: null,
      ledgers: new Map([[1, ledger]]),
      packageLedgers: new Map(),
      sources: { ledger: new Map(), packages: new Map(), notes: new Map() },
    });
  const reading = read(report(classes), collectOf([], {}));
  assert.equal(
    reading.items[0],
    `no ledger can hold: copies: 1 sources ${classes}: \`apart\` below makes it and compiles them`,
  );
  assert.ok(reading.lines.some((line) => line.includes(" apart p ")));
  // (nor is one that the time to name them did not reach called one that failed, #9638)
  const late = read(report("skipped (time)"), collectOf([], {}));
  assert.equal(
    late.items[0],
    "no ledger can hold: copies: 1 sources without a class, as the time to name them was up (skipped (time)): `apart` below says what differs in each",
  );
  assert.ok(late.lines.some((line) => line.includes(" apart p ")));
  // (one apart in its work alone is none that `apart` shows)
  const facts = { set: { without: 0, unread: 0, classes: { "skipped (time)": 1 } } };
  const idle = collectOf([["set", S]], { set: { [S]: "skipped (time)" } }, { facts });
  const unshown = read(idle, collectOf([], {}));
  assert.match(
    unshown.items[0],
    /: apart in their work or questions alone, as this folder's collect/u,
  );
  assert.ok(!unshown.lines.some((line) => line.includes(" apart p ")));
  // (the second as a report saved before Q-806 has it)
  for (const theirs of [classes, "base failed (sx-tree c) | head plan"]) {
    assert.deepEqual(read(report("base plan | head plan"), report(theirs)).items, []);
    assert.equal(read(report("base plan | head compile error"), report(theirs)).items.length, 1);
  }
});

test("readOut holds a set source only where the ledgers' own differences of it have each part apart in the same mode, together; of a stack it names the first change that has each source apart, and an area's differing part (#7801, #7843)", () => {
  const [PLAN, BOTH, TRACE, MODE] = [1, 2, 3, 4].map((n) => place(`all:s${n}`, `${n}`.repeat(64)));
  /** Set differences `[place, what, fields, mode]`, `fields` left out as in a report from before they were recorded. */
  const report = (rows, extra) => ({
    ...collectOf([], {}, extra),
    set: {
      stalled: 0,
      uncharged: 0,
      differences: rows.map(([p, what, fields, mode = "forward"]) => ({
        place: p,
        what,
        mode,
        ...(fields === undefined ? {} : { fields }),
      })),
    },
  });
  const read = (batch, ledgers) =>
    readOut({
      replay,
      changes: [1, 2],
      digest: "d",
      jobs: [],
      batch,
      evidence: null,
      ledgers,
      packageLedgers: new Map(),
      sources: { ledger: new Map(), packages: new Map(), notes: new Map() },
    });
  const publication = { check: "publication", area: "copies" };
  const batch = report(
    [
      [PLAN, "plan", ["plan", "questions", "trace"]],
      [BOTH, "diagnostics and work", ["diagnostics", "trace"]],
      [TRACE, "work", ["trace"]],
      [MODE, "plan", ["plan"], "reversed"],
    ],
    {
      differences: [
        { ...publication, place: A, part: 0, route: "apart" },
        { ...publication, place: B, part: "route" },
        { ...publication, place: C, refused: { base: null, head: "x" } },
      ],
    },
  );
  // (given in another order than LIST's; each part of BOTH in another change's)
  const reading = read(
    batch,
    new Map([
      [
        2,
        report([
          [PLAN, "questions", ["questions", "trace"]],
          [BOTH, "work", ["trace"]],
        ]),
      ],
      [
        1,
        report([
          [BOTH, "diagnostics only", ["diagnostics"]],
          [TRACE, "questions", ["questions"]],
          [MODE, "plan", ["plan"]],
        ]),
      ],
    ]),
  );
  const unheld = [
    "in no ledger: copies: without facts (answers and route): 1: g.mjs a 111111111111",
    "in no ledger: copies: without facts (refused): 1: g.mjs c 333333333333",
    "in no ledger: copies: without facts (route alone): 1: g.mjs b 222222222222",
  ];
  const another = "another difference in its ledger: set: without facts";
  assert.deepEqual(reading.items, [
    ...unheld,
    `${another} (plan), not in #1: reversed plan: 1: all:s4 444444444444`,
    `${another} (plan), not in #2: forward plan: 1: all:s1 111111111111`,
    `${another} (work), not in #1: forward trace: 1: all:s3 333333333333`,
  ]);
  // (a source whose answer differs: the command that shows how, #8680)
  const command = /^CASES_JSON=\S+ node tools\/compiler-replay\.mjs apart p --owner <owner>$/u;
  assert.equal(
    reading.lines.filter((line) => command.test(line)).length,
    1,
    reading.lines.join("\n"),
  );
  assert.deepEqual(
    reading.lines.filter((line) => line.startsWith("set: ")),
    [
      "set: without facts (plan): 2; #1 1/1, #2 1/0; first apart at #1 1, #2 1",
      "set: without facts (diagnostics and work): 1; #1 1/0, #2 1/0; first apart at #1 1",
      "set: without facts (work): 1; #1 1/0, #2 0/1; first apart at #1 1",
    ],
  );
  // (a saved report that names no fields holds a mode of the same word alone)
  const now = report([
    [PLAN, "plan", ["plan"]],
    [TRACE, "work", ["trace"]],
  ]);
  const saved = report([
    [PLAN, "questions"],
    [TRACE, "work"],
  ]);
  const beside = new Map([
    [1, saved],
    [2, report([])],
  ]);
  assert.deepEqual(read(now, beside).items, [
    `${another} (plan), not in #1: forward plan: 1: all:s1 111111111111`,
  ]);
});

test("landing-read reads the set of a change given a packages ledger alone from that ledger's prefix, and no area; a saved one, one whose run asked for no set or whose set its report does not find whole is named in the first line (#7801)", async () => {
  const root = mkdtempSync(join(tmpdir(), "landing-"));
  try {
    recorded(root, [1, 2, 3, 4, 5]);
    writeFileSync(join(root, "saved.json"), JSON.stringify({ parts: { packages: {} } }));
    const evidenceOf = (set, setNotRun = []) => ({
      manifest: { set },
      setNotRun,
      parts: { packages: {} },
    });
    const reports = {
      own: evidenceOf(true),
      bare: evidenceOf(false),
      short: evidenceOf(true, ["set-1of2: not received", "set: missing"]),
      cut: { ...evidenceOf(true, ["manifest: cut short"]), manifest: null },
    };
    const run = (command, args) => {
      if (command === "sx-job") return { status: 0, stdout: JSON.stringify([{ state: "done" }]) };
      if (command === "git") return { status: 128 };
      const apart = collectOf([
        ["set", S],
        ["copies", A],
        ...(args[2] === "p" ? [["set", T]] : []),
      ]);
      const report = args[1] === "collect" ? apart : reports[args[2]];
      writeFileSync(args.at(-1), JSON.stringify(report));
      return { status: 3, stdout: "", stderr: "" };
    };
    const T = place("all:t", "5".repeat(64));
    const options = {
      "packages-ledger": [
        "#1=o1/own",
        `#2=${join(root, "saved.json")}`,
        "#3=o3/bare",
        "#4=o4/short",
        "#5=o5/cut",
      ],
    };
    const ctx = { env: { SX_JOB: "sx-job" }, families: root, out: output(), run };
    assert.equal(await landingRead({ positional: [root], options }, ctx), 1);
    const { items, lines } = JSON.parse(readFileSync(join(root, "reading.json"), "utf8"));
    assert.deepEqual(items, [
      "in no ledger: copies: without facts: 1: g.mjs a 111111111111",
      "in no ledger: set: without facts (work): 1: all:t 555555555555",
    ]);
    assert.ok(
      lines[0].endsWith(
        "main m; no set ledger read for #2 (its packages ledger is a saved file), " +
          "#3 (o3/bare: its evidence run asked for no set), " +
          "#4 (o4/short: its set is not whole: set-1of2: not received (+1 more)), " +
          "#5 (o5/cut: its set is not whole: manifest: cut short)",
      ),
      lines[0],
    );
    const own =
      "#1: replay o1/own (its packages ledger's); packages o1/own; markdown ledger not named";
    assert.ok(lines.includes(own));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("landing-read waits for every job of the last replay, then collects it and each ledger and writes the reading", async () => {
  const root = mkdtempSync(join(tmpdir(), "landing-"));
  const home = process.env.HOME;
  try {
    const cases = recorded(root, [1, 2]);
    let states = ["done", "running"];
    // (a job of two shards in the results of the replay's owner)
    process.env.HOME = root;
    const several = "e0000000000001";
    const folder = join(root, "jobs", "results", "o", "p-areas", several);
    const shards = ["copies-0of64", "copies-1of64"];
    for (const [k, shard] of shards.entries()) {
      mkdirSync(join(folder, "out", "shards", shard), { recursive: true });
      const ended = JSON.stringify({ exit: k * 2 });
      writeFileSync(join(folder, "out", "shards", shard, "ended.json"), `${ended}\n`);
    }
    const given = shards.flatMap((shard) => [shard, "run"]).map(quoted);
    const command = ["bash", "-c", RUN_SHARDS + given.join(" ")];
    writeFileSync(join(folder, "meta.json"), JSON.stringify({ exit: 1, command }));
    let crash = false;
    // (the replay's tools the batch changes, and those this checkout has otherwise)
    let [changed, otherwise] = [["forms.mjs"], []];
    const calls = [];
    const out = output();
    // (no CASES_JSON: the recorded cases file is given to each child)
    const ctx = {
      env: { SX_JOB: "sx-job" },
      // (no renames beside these areas)
      families: root,
      out,
      run: (command, args, env) => {
        if (command === "sx-job")
          return {
            status: 0,
            stdout: JSON.stringify(
              states.map((state) => ({
                id: state === "done" ? "e0000000000000" : several,
                name: "areas-0of8",
                campaign: "p-areas",
                state,
              })),
            ),
          };
        if (command === "git") {
          const files = args.includes("m") ? changed : otherwise;
          return { status: 0, stdout: files.map((f) => `tools/compiler-replay/${f}\n`).join("") };
        }
        calls.push([...args.slice(1, 5), env.CASES_JSON]);
        if (crash) return { status: 1, stdout: "", stderr: "SyntaxError: cut short" };
        // (#1's evidence report holds no packages; #2's cannot be read)
        if (args[1] === "evidence-report" && args[2] === "gone")
          return { status: 2, stdout: "", stderr: "no such campaign" };
        writeFileSync(
          args.at(-1),
          JSON.stringify(
            collectOf(
              [["copies", A]],
              { copies: { [A]: "k1" } },
              {
                areas: {
                  copies: clean,
                  messages: { ...clean, unparsed: 1 },
                  joins: { ...clean, unparsed: 1 },
                },
                coverage: {
                  messages: { unresolved: [{ place: GUARD, why: "unparsed" }] },
                  joins: { unresolved: [{ place: GUARD, why: "unparsed" }] },
                },
              },
            ),
          ),
        );
        return { status: 1, stdout: "", stderr: "" };
      },
    };
    const step = { positional: [root], options: { ledger: ["#1=o1/own", "#2=o2/gone"] } };
    assert.equal(await landingRead(step, ctx), 3);
    assert.deepEqual(calls, []);
    states = ["done", "failed"];
    assert.equal(await landingRead(step, ctx), 1);
    assert.deepEqual(calls, [
      ["collect", "p", "--owner", "o", cases],
      ["collect", "own", "--owner", "o1", cases],
      ["collect", "gone", "--owner", "o2", cases],
      ["evidence-report", "own", "--owner", "o1", cases],
      ["evidence-report", "gone", "--owner", "o2", cases],
    ]);
    const reading = readFileSync(join(root, "reading.txt"), "utf8");
    assert.equal(reading, out.text.slice(out.text.indexOf("Landing")));
    // (of a failed job of several shards, the one that failed is named, and rerun alone)
    assert.ok(
      reading.includes("- no ledger can hold: jobs p-areas failed: exit 2: 1: copies-1of64\n"),
    );
    const reruns = reading.split("\n").filter((line) => line.includes(" rerun-shard "));
    assert.equal(reruns.length, 1, reading);
    assert.ok(
      reruns[0].startsWith("copies-1of64: ") && reruns[0].includes(` ${several}/copies-1of64 `),
    );
    // (the checkout's generators name GUARD in messages alone)
    assert.ok(reading.includes("\nmessages: 1 unparsed sources their generators name meant so\n"));
    assert.ok(!reading.includes("messages: 1 unparsed:"));
    assert.ok(
      reading.includes(
        "- no ledger can hold: joins: 1 unparsed: incompatible-stores-and-placeholder-guard-fixes.mjs pasted guard with ellipsis a2936031a11d\n",
      ),
    );
    // (a packages report without packages, or that cannot be read, is named in the first line)
    assert.match(
      reading.split("\n")[0],
      /; no packages ledger read for #1 \(o1\/own: its evidence report holds no packages\), #2 \(o2\/gone: evidence-report o2\/gone exit 2, no report; no such campaign\)$/u,
    );
    // (tools this checkout has as the batch, or has otherwise where the batch leaves them, are no reason to read it
    // elsewhere; those the batch changes are named first, with the checkout to read it from)
    assert.ok(!reading.includes("READ WITH OTHER TOOLS"), reading);
    [changed, otherwise] = [
      ["forms.mjs", "records.mjs"],
      ["records.mjs", "submit.mjs"],
    ];
    assert.equal(await landingRead(step, ctx), 1);
    const beside = join(dirname(ROOT), "replay-p");
    assert.equal(
      readFileSync(join(root, "reading.txt"), "utf8").split("\n")[1],
      "READ WITH OTHER TOOLS than the batch's, which may call its records malformed: it changes records.mjs. " +
        "Run this again, with the same options, by the batch's: " +
        `git -C ${ROOT} worktree add --detach ${beside} b && ` +
        `node ${beside}/tools/compiler-replay.mjs landing-read ${root}`,
    );
    await assert.rejects(
      () => landingRead({ positional: [root], options: { ledger: ["#7=o/x"] } }, ctx),
      Usage,
    );
    // (a collection that fails leaves no report, and the one an earlier run wrote is not read)
    crash = true;
    await assert.rejects(
      () => landingRead(step, ctx),
      /collect o\/p exit 1, no report; SyntaxError.*\nREAD WITH OTHER TOOLS than the batch's/u,
    );
  } finally {
    process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
});

/** Runs `use` with `read`, which reads out a replay of #1 and #2 that differs in `places`: its exit status and remainder. */
async function withReadings(use) {
  const root = mkdtempSync(join(tmpdir(), "landing-"));
  const home = process.env.HOME;
  try {
    recorded(root, [1, 2]);
    process.env.HOME = root;
    let report;
    const ctx = {
      env: { SX_JOB: "sx-job" },
      families: root,
      run: (command, args) => {
        if (command === "sx-job") return { status: 0, stdout: "[]" };
        if (command !== "git") writeFileSync(args.at(-1), JSON.stringify(report));
        return { status: 0, stdout: "", stderr: "" };
      },
    };
    const read = async (places, options, extra = {}) => {
      const coverage = { copies: {}, set: {} };
      report = collectOf(places, { copies: { [A]: "k1" } }, { coverage, ...extra });
      const out = output();
      const status = await landingRead({ positional: [root], options }, { ...ctx, out });
      const lines = out.text.split("\n");
      return [
        status,
        ...lines.slice(lines.indexOf("Remainder:") + 1, lines.indexOf("Ledgers:") - 1),
      ];
    };
    await use(read);
  } finally {
    process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
}

test("landing-read told that a change is to change nothing ends 0 where the replay shows no difference, and says in what it read none; one that shows any names it and ends 1 (#9656)", () =>
  withReadings(async (read) => {
    const both = { "no-difference": ["#1", "2"] };
    assert.deepEqual(await read([], both), [
      0,
      "none",
      "",
      "#1, #2: no difference expected, none found in copies, set; no packages were read",
    ]);
    const [status, first, , said] = await read([["copies", A]], both);
    assert.deepEqual(
      [status, first, said],
      [
        1,
        "- in no ledger: copies: k1: 1: g.mjs a 111111111111",
        "#1, #2: no difference expected, but the remainder names some that no ledger holds",
      ],
    );
    // (a part that did not run whole is no difference, and leaves open whether there is one)
    const cut = { areas: { copies: { ...clean, uncompared: 1 } } };
    assert.deepEqual((await read([], both, cut)).slice(0, 4), [
      1,
      "- no ledger can hold: copies: 1 uncompared",
      "",
      "#1, #2: no difference expected, none found where it could be read in copies, set; no packages were read",
    ]);
    // (a source of the set that both trees threw at alike differs in nothing, and was not compared)
    const thrown = { unresolved: [{ place: S, why: "thrown" }] };
    assert.deepEqual(
      (await read([], both, { coverage: { copies: {}, set: thrown } })).slice(0, 4),
      [
        1,
        "- no ledger can hold: set: 1 sources without a usable comparison (thrown): all:s 444444444444",
        "",
        "#1, #2: no difference expected, none found where it could be read in copies, set; no packages were read",
      ],
    );
    // (a row compared aside that differs is a difference that no ledger can hold, and a ledger is owed for it alone)
    const aside = { part: "copies", place: A, mode: "src-on", planEqual: false, asideEqual: true };
    const one = { "no-difference": ["#1"], notes: ["#2=/m.md"] };
    assert.deepEqual((await read([], one, { aside: [aside] })).slice(0, 5), [
      1,
      "- no ledger can hold: aside copies g.mjs a 111111111111 src-on apart",
      "- given no ledger: #2: read their ledgers by hand",
      "",
      "#1: no difference expected, but the remainder names some that no ledger holds",
    ]);
    for (const [options, why] of [
      [{ "no-difference": ["#7"] }, /#7: LIST holds no such change/u],
      [{ "no-difference": ["#1=x"] }, /takes '#N', not #1=x/u],
      [{ ...both, ledger: ["#1=o/x"] }, /#1: it has a ledger/u],
    ])
      await assert.rejects(() => read([], options), why);
  }));

test("landing-read of a replay that shows no difference ends 0, whether its changes are given notes, --no-difference, a ledger or nothing, and says in what it read none (#9851)", () =>
  withReadings(async (read) => {
    const without = (pulls) =>
      `${pulls}: given no ledger, and no difference found in copies, set; no packages were read`;
    for (const [options, ...said] of [
      [{ notes: ["#1=/l.md", "#2=/m.md"] }, "", without("#1, #2")],
      [{}, "", without("#1, #2")],
      [
        { notes: ["#2=/m.md"], "no-difference": ["#1"] },
        "",
        "#1: no difference expected, none found in copies, set; no packages were read",
        without("#2"),
      ],
      [{ notes: ["#2=/m.md"], ledger: ["#1=o/x"] }, "", without("#2")],
    ])
      assert.deepEqual(await read([], options), [0, "none", ...said]);
  }));

test("landing-read of a replay that shows a difference ends 1 for a change given notes alone, also where another change's ledger holds it (#9851)", () =>
  withReadings(async (read) => {
    const unread = (pulls) => `- given no ledger: ${pulls}: read their ledgers by hand`;
    assert.deepEqual(
      (await read([["copies", A]], { notes: ["#1=/l.md", "#2=/m.md"] })).slice(0, 3),
      [1, "- in no ledger: copies: k1: 1: g.mjs a 111111111111", unread("#1, #2")],
    );
    const held = { ledger: ["#1=o/x"], notes: ["#2=/m.md"] };
    assert.deepEqual((await read([["copies", A]], held)).slice(0, 2), [1, unread("#2")]);
  }));

test("landing-cleanup, once main holds the landing, deletes the replay branch it bundled and each clone branch at its landed head, and leaves the rest; before it, only the replays named voided, and none unnamed", async () => {
  const { root, work, env } = fixture();
  try {
    const remote = join(root, "remote.git");
    const main = git(work, "rev-parse", "HEAD");
    const heads = [1, 2, 3, 4].map((n) => {
      git(work, "checkout", "-q", "--detach", main);
      const head = commit(work, `change ${n}`);
      git(
        work,
        "push",
        "-q",
        "origin",
        `${head}:refs/${n === 4 ? "heads/four" : `pull/${n}/head`}`,
      );
      return head;
    });
    git(work, "checkout", "-q", "--detach", main);
    const batch = commit(work, "batch");
    git(work, "push", "-q", "origin", ...[1, 2, 3].map((n) => `${batch}:refs/heads/replay/x-${n}`));
    git(work, "checkout", "-q", "--detach", heads[2]);
    const landed = commit(work, "landed");
    git(work, "push", "-q", "origin", `${landed}:refs/heads/main`);

    const checkout = join(root, "replay-x-1");
    git(work, "worktree", "add", "-q", "--detach", checkout, batch);
    // (one with a commit of its own stays)
    const worked = join(root, "replay-x-3");
    git(work, "worktree", "add", "-q", "--detach", worked, main);
    writeFileSync(join(worked, "own.txt"), "own\n");
    git(worked, "add", ".");
    commit(worked, "own");
    git(root, "clone", "-q", remote, "clone");
    const clone = join(root, "clone");
    git(clone, "branch", "one", heads[0]);
    git(clone, "branch", "two", heads[1]);
    git(clone, "worktree", "add", "-q", join(root, "tree"), "two");
    git(clone, "branch", "three", main);
    git(clone, "branch", "four", heads[3]);

    const list = join(root, "list.json");
    writeFileSync(
      list,
      JSON.stringify({
        branch: "integration/x",
        changes: heads.map((head, i) => ({ pull: i + 1, head })),
      }),
    );
    const folder = join(root, "landing");
    mkdirSync(folder);
    const record = {
      list,
      owner: "o",
      remote: "origin",
      replays: [
        { prefix: "x-1", branch: "replay/x-1", batch, checkout },
        { prefix: "x-2", branch: "replay/x-2", batch },
        { prefix: "x-3", branch: "replay/x-3", batch: main, checkout: worked },
      ],
    };
    writeFileSync(join(folder, "landing-replay.json"), JSON.stringify(record));
    const forge = fakeForge({
      pulls: [
        ...["one", "two", "three", "four"].map((ref, i) => ({
          number: i + 1,
          head: { ref, sha: heads[i] },
        })),
        { number: 5, head: { ref: "other" }, base: { ref: "replay/x-2" } },
      ],
      comments: [{ on: 4, body: `Landed in #9 as ${landed}` }],
    });
    const cleanupEnv = {
      ...env,
      SX_JOB: standInQueue(join(root, "sx-job"), [{ id: "0".repeat(14) }]),
      ...FORGE_ENV,
      LANDING_CLONE: clone,
      LANDING_LOG_DIR: join(root, "log"),
      LANDING_SALVAGE: join(root, "salvage"),
    };
    const out = output();
    const ctx = {
      env: cleanupEnv,
      cwd: work,
      out,
      fetch: forge.fetch,
      run: (command, args) => spawnSync(command, args, { env: cleanupEnv, encoding: "utf8" }),
    };
    assert.equal(await landingCleanup({ positional: [folder], options: {} }, ctx), 0, out.text);
    const lines = out.text.trim().split("\n");
    assert.deepEqual(lines.slice(0, 3), [
      "done: replay branch replay/x-1 deleted on the forge",
      "left: replay branch replay/x-2: open pull request #5 on it",
      `left: replay branch replay/x-3: its tip ${batch} is not the replayed ${main}`,
    ]);
    assert.equal(lines[3], `done: checkout ${checkout} removed`);
    assert.equal(existsSync(checkout), false);
    assert.equal(lines[4], `left: checkout ${worked} is at other files than the batch ${main}`);
    assert.deepEqual(lines.slice(5, 9), [
      "done: clone branch one deleted",
      `left: clone branch two: the worktree ${join(root, "tree")} is on it`,
      `left: clone branch three: its tip ${main} is not the landed ${heads[2]}`,
      `left: clone branch four: refs/pull/4/head is absent, not ${heads[3]}`,
    ]);
    assert.equal(lines.at(-1), `landed ${landed}; baseline key key-of-${landed}`);
    assert.deepEqual(
      git(work, "ls-remote", "origin", "refs/heads/replay/*")
        .split("\n")
        .map((line) => line.split("\t")[1]),
      ["refs/heads/replay/x-2", "refs/heads/replay/x-3"],
    );
    assert.deepEqual(git(clone, "branch", "--format=%(refname:short)").split("\n").sort(), [
      "four",
      "main",
      "three",
      "two",
    ]);
    const [bundle] = readdirSync(join(root, "salvage"));
    git(work, "bundle", "verify", "-q", join(root, "salvage", bundle));
    const [log] = readdirSync(join(root, "log"));
    assert.deepEqual(
      readFileSync(join(root, "log", log), "utf8")
        .trim()
        .split("\n"),
      [`replay/x-1 ${batch}`, `one ${heads[0]}`],
    );

    forge.state.comments.length = 0;
    git(work, "push", "-q", "origin", ...[1, 4].map((n) => `${batch}:refs/heads/replay/x-${n}`));
    record.replays.push({ prefix: "x-4", branch: "replay/x-4", batch });
    writeFileSync(join(folder, "landing-replay.json"), JSON.stringify(record));
    const replayBranches = () =>
      git(work, "ls-remote", "origin", "refs/heads/replay/*")
        .split("\n")
        .map((line) => line.split("\t")[1].slice("refs/heads/replay/".length));
    await assert.rejects(
      landingCleanup({ positional: [folder], options: {} }, ctx),
      (error) =>
        error instanceof Usage && /has no "Landed in.*--voided <prefix>/u.test(error.message),
    );
    await assert.rejects(
      landingCleanup({ positional: [folder], options: { voided: ["x-4", "x-6"] } }, ctx),
      (error) => error instanceof Usage && error.message.endsWith("holds no replay x-6"),
    );
    assert.deepEqual(replayBranches(), ["x-1", "x-2", "x-3", "x-4"]);

    const voided = output();
    assert.equal(
      await landingCleanup(
        { positional: [folder], options: { voided: ["x-4", "x-2"] } },
        { ...ctx, out: voided },
      ),
      0,
      voided.text,
    );
    assert.deepEqual(voided.text.trim().split("\n"), [
      "done: jobs of x-2-* that had not started cancelled",
      "done: jobs of x-4-* that had not started cancelled",
      "left: replay branch replay/x-2: open pull request #5 on it",
      "done: replay branch replay/x-4 deleted on the forge",
    ]);
    assert.deepEqual(replayBranches(), ["x-1", "x-2", "x-3"]);
    assert.equal(
      readFileSync(join(root, "log", log), "utf8")
        .trim()
        .split("\n")
        .at(-1),
      `replay/x-4 ${batch}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readOut finds a package in a packages ledger by its input whatever its label, or as it is where a report gives no input, and lists those no ledger holds (#5520)", () => {
  // (i1 labelled aaa in the batch and ccc in ledger #1, its root at another position; bbb's i2 in no ledger; eee's i3
  // labelled eee in #1 too, but of i4; ddd's line as it is in #2, a ledger saved before inputs)
  const packages = (labelInputs, labels) => ({
    parts: {
      packages: { labelInputs, differences: labels.map((l) => `package ${l}: forward: answers`) },
    },
  });
  const reading = readOut({
    replay,
    changes: [1, 2],
    digest: "d",
    jobs: [],
    batch: collectOf([], {}),
    evidence: packages(
      { "package aaa": "i1", "package bbb": "i2", "package ddd": "i5", "package eee": "i3" },
      ["aaa", "bbb", "ddd", "eee"],
    ),
    ledgers: new Map(),
    packageLedgers: new Map([
      [1, packages({ "package ccc": "i1", "package eee": "i4" }, ["ccc", "eee"])],
      [2, packages(undefined, ["ddd"])],
    ]),
    sources: { ledger: new Map(), packages: new Map(), notes: new Map() },
  });
  assert.deepEqual(reading.items, [
    "in no packages ledger: packages: forward: answers: 2: bbb; eee",
  ]);
  // (a package apart alike in several modes is one item, in evidence not whole too, and a ledger is owed for it alone;
  // the messages that its report counts stand below the remainder)
  const modes = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
  const at = [{ change: null, new: { "warning T": 2 }, gone: {}, reworded: {}, ended: [] }];
  const messages = {
    changes: [],
    packages: [{ package: "package aaa", at }],
    missing: {},
    notByChange: {},
    unlike: [],
  };
  const { items, lines } = readOut({
    replay: { ...replay, evidence: "p-evidence" },
    changes: [1],
    digest: "d",
    jobs: [],
    batch: collectOf([], {}),
    evidence: {
      status: 3,
      reasons: modes.map((mode) => `packages: differs: package aaa: ${mode}: answers`),
      parts: {
        packages: {
          differences: [
            ...modes.map((mode) => `package aaa: ${mode} compile: diagnostics`),
            ...modes.slice(0, 2).map((mode) => `package bbb: ${mode}: answers`),
          ],
          messages,
        },
      },
    },
    ledgers: new Map(),
    packageLedgers: new Map(),
    sources: { ledger: new Map(), packages: new Map(), notes: new Map() },
  });
  assert.deepEqual(items, [
    "no ledger can hold: packages: packages: differs: package aaa: all 4 modes: answers",
    "in no packages ledger: packages: all 4 modes compile: diagnostics: 1: aaa",
    "in no packages ledger: packages: forward and reversed: answers: 1: bbb",
    "given no ledger: #1: read their ledgers by hand",
  ]);
  const command = "node tools/compiler-replay.mjs apart-packages p-evidence --owner <owner>";
  assert.ok(lines.includes(command));
  assert.deepEqual(
    lines.slice(lines.indexOf("Packages, the base against the batch:") + 1)[1],
    "errors and warnings of package aaa: new warning T 2",
  );
});
