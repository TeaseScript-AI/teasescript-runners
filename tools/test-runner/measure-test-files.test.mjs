import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

// The tool and the helpers it imports, run in a checkout of their own, with `gh` faked on the `PATH`.
const TOOLS = [
  "measure-test-files.mjs",
  "test-shards.mjs",
  "costly-test-files.mjs",
  "../issues/forge.mjs",
];

// The suite: a top-level file and one of the same name in a folder, a type-core file in a folder, and a folder whose name
// starts like a type-core file's.
const SUITE = ["a", "sub/a", "sub/type-core-z", "type-core-dir/plain"];

/**
 * The environment of every tool process the test starts, in checkout `root`, built from the test's own environment:
 * `HOME` the checkout's, `gh` faked first on the `PATH`, and the tool's temporary folders inside the checkout, which the
 * test removes.
 */
function boundary(root) {
  return {
    ...process.env,
    HOME: join(root, "home"),
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    TMPDIR: root,
  };
}

/** A checkout with the suite's sources, the tools, and a fake of `gh`; its path. */
function checkout() {
  const root = mkdtempSync(join(tmpdir(), "measure-test-files-"));
  // (a setup that fails removes the checkout, as the test's own cleanup has not started yet)
  try {
    fill(root);
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function fill(root) {
  const write = (path, text, mode) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    if (mode) chmodSync(join(root, path), mode);
  };
  for (const tool of TOOLS) {
    mkdirSync(dirname(join(root, "tools", "test-runner", tool)), { recursive: true });
    copyFileSync(new URL(`./${tool}`, import.meta.url), join(root, "tools", "test-runner", tool));
  }
  write("package.json", '{ "type": "module" }\n');
  for (const name of SUITE) write(`tests/${name}.test.ts`, "");
  // `gh` answers the four requests the tool makes from `gh.json` (CI's newest passed runs as `list`, each run's pre-test
  // step seconds and test jobs' file seconds), in the real shapes, and fails any other.
  write(
    "bin/gh",
    `#!${process.execPath}
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const runs = JSON.parse(readFileSync(${JSON.stringify(join(root, "gh.json"))}, "utf8"));
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(root, "gh.log"))}, args.join(" ") + "\\n");
const where = /^repos\\/\\{owner\\}\\/\\{repo\\}\\/actions\\/runs\\/(\\d+)(\\/jobs)?$/.exec(args[1] ?? "");
const start = Date.parse("2026-11-01T00:00:00Z");
// (a run's \`conclusion\` defaults to success; \`failed\` is a test job that failed, \`unstarted\` one that never started;
// \`short\` a run of CI's short path, whose last job skips its shard and runs the document tests, or "player" its player
// path's, which runs the player path's tests)
const steps = (run, n) => n === run.unstarted ? [] : run.short ? (n === run.jobs.length - 1 ? [
  { name: "Build and run tests, shard " + (n + 1) + " of " + run.jobs.length, conclusion: "skipped" },
  { name: run.short === "player" ? "Build and run the player path's tests" : "Build and run the tests that read documents",
    conclusion: "success" },
] : []) : [
  ...(n === run.jobs.length - 1
    ? [{ name: "Check source before the tests", conclusion: "success",
         started_at: new Date(start).toISOString(),
         completed_at: new Date(start + run.pretest * 1000).toISOString() }]
    : []),
  { name: "Build and run tests, shard " + (n + 1) + " of " + run.jobs.length,
    conclusion: n === run.failed ? "failure" : "success" },
];
if (args.join(" ") === "run download " + args[2] + " --pattern test-file-seconds-* --dir " + args[6] && runs[args[2]])
  runs[args[2]].jobs.forEach((seconds, n) => {
    const folder = args[6] + "/test-file-seconds-" + n;
    mkdirSync(folder, { recursive: true });
    writeFileSync(folder + "/test-file-seconds.json", JSON.stringify({ filesAtOnce: 3, seconds }));
  });
else if (args.join(" ") === "api repos/{owner}/{repo}/actions/workflows/ci.yml/runs?event=pull_request&status=success&per_page=100 -q [.workflow_runs[] | {id, bases: [.pull_requests[].base.ref]}]" && (runs.list || "listText" in runs || runs.listFails)) {
  // (\`listText\` answers as given; \`listFails\` fails as gh does)
  if (runs.listFails) { process.stderr.write("HTTP 502: Bad Gateway\\n"); process.exit(1); }
  process.stdout.write(runs.listText ?? JSON.stringify(runs.list.map((run) => ({ id: run.id, bases: run.pull_requests.map((pull) => pull.base.ref) }))));
}
else if (args[0] === "api" && where && runs[where[1]] && args.length === 2 && !where[2])
  process.stdout.write(JSON.stringify({ head_sha: where[1].repeat(40).slice(0, 40), conclusion: runs[where[1]].conclusion ?? "success" }));
else if (args[0] === "api" && where && runs[where[1]] && where[2]) {
  const jobs = runs[where[1]].jobs.map((_, n) => ({ steps: steps(runs[where[1]], n) }));
  const query = args.slice(2).join(" ");
  if (query !== "" && query !== "-q .jobs") process.exit(1);
  process.stdout.write(JSON.stringify(query === "" ? { total_count: jobs.length, jobs } : jobs));
} else {
  process.stderr.write("gh fake: unknown request: " + args.join(" ") + "\\n");
  process.exit(1);
}
`,
    0o755,
  );
  mkdirSync(join(root, "home"), { recursive: true });
}

/** The tool run with `args` in `root`: its exit status, its output (also by stream), and the module it wrote. */
function measure(root, args) {
  const result = spawnSync(
    process.execPath,
    ["tools/test-runner/measure-test-files.mjs", "--write", ...args],
    { cwd: root, encoding: "utf8", env: boundary(root) },
  );
  return {
    status: result.status,
    out: result.stdout + result.stderr,
    stdout: result.stdout,
    stderr: result.stderr,
    module: readFileSync(join(root, "tools/test-runner/costly-test-files.mjs"), "utf8"),
  };
}

const costly = (module) =>
  /export const costlyTestSeconds = \{\n([^}]*)\};/u
    .exec(module)?.[1]
    .trim()
    .split("\n")
    .map((line) => line.trim());

test(
  "--from-ci takes each file's median over the runs, folders' files included, counts a run by its test jobs, selects runs by a pull request's base, and refuses a file no run measured",
  { timeout: 60_000 },
  () => {
    const root = checkout();
    // Three runs of two test jobs each, the last job's pre-test step 100, 120 and 140 s; the type-core file's 0.25 s
    // is listed as 1, the least a listed file weighs.
    const runs = (missing) =>
      Object.fromEntries(
        [
          // (run 11 lacks `sub/a.test.js`, so its median is that of an even count, 30 and 14)
          [11, 100, [null, 1, 0.25, 3]],
          [12, 120, [30, 2, 0.25, 4]],
          [13, 140, [14, 3, 0.25, 5]],
        ].map(([id, pretest, [subA, a, typeCore, plain]]) => [
          id,
          {
            pretest,
            jobs: [
              { ...(subA === null ? {} : { "sub/a.test.js": subA }), "a.test.js": a },
              Object.fromEntries(
                [
                  ["sub/type-core-z.test.js", typeCore],
                  ["type-core-dir/plain.test.js", plain],
                ].filter(([file]) => file !== missing),
              ),
            ],
          },
        ]),
      );
    try {
      writeFileSync(join(root, "gh.json"), JSON.stringify(runs(null)));
      const { status, out, module } = measure(root, ["--from-ci", "11", "12", "13"]);
      assert.equal(status, 0, out);
      assert.match(module, /--write --from-ci 11 12 13/u);
      // (listed: the file of 10 s or more and the type-core file; the others' mean is that of 2 and 4)
      assert.deepEqual(costly(module), [`"sub/a.test.js": 22,`, `"sub/type-core-z.test.js": 1,`]);
      assert.match(module, /their mean \(2 files\)\. \*\/\nexport const otherTestSeconds = 3\.0;/u);
      assert.match(module, /export const pretestSeconds = 120;/u);
      assert.match(module, /export const testFilesAtOnce = 3;/u);

      writeFileSync(join(root, "gh.json"), JSON.stringify(runs("type-core-dir/plain.test.js")));
      const before = readFileSync(join(root, "tools/test-runner/costly-test-files.mjs"), "utf8");
      const refused = measure(root, ["--from-ci", "11", "12", "13"]);
      assert.equal(refused.status, 1, refused.out);
      assert.match(refused.out, /no CI run measured type-core-dir\/plain\.test\.js/u);
      assert.equal(refused.module, before);

      // A run counts by its test jobs, whatever its own conclusion, and is refused when one failed or never started.
      const counted = runs(null);
      counted[12].conclusion = "cancelled";
      writeFileSync(join(root, "gh.json"), JSON.stringify(counted));
      const cancelled = measure(root, ["--from-ci", "11", "12", "13"]);
      assert.equal(cancelled.status, 0, cancelled.out);
      assert.match(cancelled.out, /run 12 ended cancelled, but its 2 test steps passed: counted/u);
      assert.deepEqual(costly(cancelled.module), costly(module));
      for (const [field, value] of [
        ["failed", 1],
        ["unstarted", 0],
      ]) {
        const broken = runs(null);
        Object.assign(broken[13], { conclusion: "failure", [field]: value });
        writeFileSync(join(root, "gh.json"), JSON.stringify(broken));
        const one = measure(root, ["--from-ci", "11", "12", "13"]);
        assert.equal(one.status, 1, `${field}: ${one.out}`);
        assert.match(one.out, /run 13's test steps did not all pass \(run failure\)/u, field);
      }

      // --base-branch takes the newest three runs that passed for an open pull request into the branch, matched whole
      // against any of a run's pull requests, names them on standard error, and the module records them; fewer than
      // three are refused.
      const into = (...refs) => refs.map((ref) => ({ base: { ref } }));
      const list = [
        { id: 16, pull_requests: into("mainline") },
        { id: 14, pull_requests: into("other") },
        { id: 13, pull_requests: into("other", "main") },
        { id: 15, pull_requests: [] },
        { id: 12, pull_requests: into("main") },
        { id: 11, pull_requests: into("main") },
        { id: 10, pull_requests: into("main") },
      ];
      writeFileSync(join(root, "gh.json"), JSON.stringify({ ...runs(null), list }));
      const chosen = measure(root, ["--from-ci", "--base-branch", "main"]);
      assert.equal(chosen.status, 0, chosen.out);
      assert.match(
        chosen.stderr,
        /runs 13, 12, 11, the newest passed for a pull request into main/u,
      );
      assert.doesNotMatch(chosen.stdout, /the newest passed/u);
      assert.match(chosen.module, /--write --from-ci 13 12 11/u);
      assert.deepEqual(costly(chosen.module), costly(module));
      // A run of CI's player path ran no shard: --base-branch passes over it, named; given by its id, it is refused.
      const withShort = { ...runs(null), list: [{ id: 17, pull_requests: into("main") }, ...list] };
      withShort[17] = { ...withShort[11], short: "player" };
      writeFileSync(join(root, "gh.json"), JSON.stringify(withShort));
      const passedOver = measure(root, ["--from-ci", "--base-branch", "main"]);
      assert.equal(passedOver.status, 0, passedOver.out);
      assert.match(
        passedOver.stderr,
        /run 17 took CI's player path, which runs no shard: passed over/u,
      );
      assert.match(passedOver.module, /--write --from-ci 13 12 11/u);
      const given = measure(root, ["--from-ci", "17", "12", "13"]);
      assert.equal(given.status, 1, given.out);
      assert.match(
        given.out,
        /run 17 took CI's player path, which runs no shard: give another run/u,
      );
      assert.equal(given.module, passedOver.module);
      writeFileSync(join(root, "gh.json"), JSON.stringify({ ...runs(null), list }));
      const few = measure(root, ["--from-ci", "--base-branch", "other"]);
      assert.equal(few.status, 1, few.out);
      assert.match(
        few.out,
        /2 of CI's newest passed runs are for an open pull request into other, not 3/u,
      );
      // (with how to find runs to give instead)
      assert.match(
        few.stderr,
        /find runs with `gh run list --workflow ci\.yml .*`, then give them: --from-ci RUN/u,
      );
      assert.equal(few.module, chosen.module);

      // Refused, the module unchanged: --base-branch with runs or without a branch, before any gh request; and a
      // run list that gh fails to give or that does not read as runs with their bases.
      writeFileSync(join(root, "gh.log"), "");
      for (const args of [
        [],
        ["--from-ci", "11", "12", "13", "--base-branch", "main"],
        ["--from-ci", "11", "--base-branch", "main"],
        ["--from-ci", "--base-branch", "main", "11"],
        ["--from-ci", "--base-branch"],
        ["--from-ci", "--base-branch", ""],
        ["--from-ci", "--base-branch", "--raw"],
        ["--base-branch", "main"],
        ["--from-ci", "11", "12", "13", "--base-branch=main"],
        ["--from-ci", "--base-branch=main", "11", "12", "13"],
        ["--from-ci", "11", "12", "13", "--raw", "x"],
        ["--from-ci", "11", "12", "0x0d"],
      ]) {
        const refused = measure(root, args);
        assert.equal(refused.status, 1, `${args.join(" ")}: ${refused.out}`);
        assert.match(
          refused.stderr,
          /^Usage: .*\n\(--from-ci and --from-forgejo take three distinct run ids or more, or --base-branch/u,
        );
        assert.equal(refused.module, chosen.module, args.join(" "));
      }
      assert.equal(readFileSync(join(root, "gh.log"), "utf8"), "", "no gh request");
      for (const [label, answer, message] of [
        [
          "gh failing",
          { listFails: true },
          /cannot read CI's passed pull-request runs \(Command failed: gh api .*\): give the runs/u,
        ],
        [
          "no output",
          { listText: "" },
          /cannot read CI's passed pull-request runs \(.*JSON.*\): give the runs/u,
        ],
        [
          "not JSON",
          { listText: "<html>" },
          /cannot read CI's passed pull-request runs \(.*JSON.*\): give the runs/u,
        ],
        [
          "an object",
          { listText: "{}" },
          /did not read as a list of ids and base branches: give the runs/u,
        ],
        ["a null run", { listText: "[null]" }, /did not read as a list/u],
        [
          "bases as text",
          { listText: JSON.stringify([13, 12, 11].map((id) => ({ id, bases: "mainland" }))) },
          /did not read as a list/u,
        ],
        [
          "an id as text",
          { listText: JSON.stringify(["13", "12", "11"].map((id) => ({ id, bases: ["main"] }))) },
          /did not read as a list/u,
        ],
      ]) {
        writeFileSync(join(root, "gh.json"), JSON.stringify({ ...runs(null), ...answer }));
        const refused = measure(root, ["--from-ci", "--base-branch", "main"]);
        assert.equal(refused.status, 1, `${label}: ${refused.out}`);
        assert.match(refused.stderr, message, label);
        assert.equal(refused.module, chosen.module, label);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "--from-forgejo reads each test job's seconds from the line its log prints, keeps only the jobs at the runs' largest files-at-once value, and selects runs by a pull request's base",
  { timeout: 60_000 },
  async () => {
    const root = checkout();
    // Forgejo runs 10 to 18 in its API's shapes: a classify job, then two test jobs as `.forgejo/workflows/ci.yml` names
    // them, the last with a pre-test step of 80 to 240 s; each `Keep` step's log prints its line at 3 files at once. Run
    // 13 predates that line; the first job of runs 14 and 18 and run 15's second ran 2 at once; run 16 took the short path.
    const token = "forge-token";
    const kept = [
      { "sub/a.test.js": 30, "a.test.js": 2 },
      { "sub/type-core-z.test.js": 0.25, "type-core-dir/plain.test.js": 4 },
    ];
    // (the passed pull-request runs, newest first, each with its base)
    const list = [16, 15, 17, 14, 18, 11, 10, 12].map((id) => ({
      id,
      event_payload: JSON.stringify({
        pull_request: { base: { ref: id === 17 || id === 18 ? "other" : "main" } },
      }),
    }));
    const atOnce = (run, job) =>
      ((run === 14 || run === 18) && job === 1) || (run === 15 && job === 2) ? 2 : 3;
    const steps = (run, job) =>
      run === 16
        ? job === 2
          ? [
              { name: "Build and run tests, shard 2 of 2", number: 0, status: "skipped" },
              { name: "Build and run the tests that read documents", number: 1, status: "success" },
            ]
          : []
        : [
            ...(job === 2 ? ["Check source before the tests"] : []),
            `Build and run tests, shard ${job} of 2`,
            "Keep each test file's seconds",
          ].map((name, number) => ({
            name,
            number,
            status: "success",
            ...(number === 0 && job === 2
              ? {
                  started: "2026-11-20T23:17:00Z",
                  stopped: new Date(
                    Date.parse("2026-11-20T23:17:00Z") + (80 + 20 * (run - 10)) * 1000,
                  ).toISOString(),
                }
              : {}),
          }));
    const requests = [];
    const times = [];
    const server = createServer((request, reply) => {
      requests.push(request.url);
      times.push(Date.now());
      const answer = (body) => reply.end(typeof body === "string" ? body : JSON.stringify(body));
      if (request.headers.authorization !== `token ${token}`) {
        reply.statusCode = 401;
        return answer({ message: "token is required" });
      }
      const page =
        /^\/api\/v1\/repos\/o\/r\/actions\/runs\?event=pull_request&status=success&workflow_id=ci\.yml&limit=50&page=(\d+)$/u.exec(
          request.url,
        )?.[1];
      if (page !== undefined) return answer({ workflow_runs: page === "1" ? list : [] });
      const path =
        /^\/api\/v1\/repos\/o\/r\/actions\/(runs|jobs)\/(\d+)(\/jobs|\/logs\?step=(\d+))?$/u.exec(
          request.url,
        );
      const id = Number(path?.[2]);
      if (path?.[1] === "runs" && !path[3])
        return answer({ id, commit_sha: String(id).repeat(20), status: "success" });
      if (path?.[1] === "runs" && path[3] === "/jobs")
        return answer([0, 1, 2].map((job) => ({ id: id * 10 + job })));
      // (job `id * 10 + n` is run `id`'s job n; classify, job 0, runs no test step)
      const [run, job] = [Math.floor(id / 10), id % 10];
      if (path?.[1] === "jobs" && !path[3])
        return answer({
          id,
          steps: job === 0 ? [{ name: "Classify", number: 0, status: "success" }] : steps(run, job),
        });
      if (path?.[1] === "jobs" && path[4] === String(job === 2 ? 2 : 1))
        return answer(
          run === 13
            ? "2026-11-20T23:23:39.9867440Z With the provided path, there will be 1 file uploaded\n"
            : `2026-11-20T23:23:39.9867440Z test-file-seconds ${JSON.stringify({ filesAtOnce: atOnce(run, job), seconds: kept[job - 1] })}\n`,
        );
      reply.statusCode = 404;
      answer({ message: "not found" });
    });
    await promisify(server.listen.bind(server))(0, "127.0.0.1");
    const forge = (args, gap = "0") =>
      promisify(execFile)(
        process.execPath,
        ["tools/test-runner/measure-test-files.mjs", "--write", "--from-forgejo", ...args],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...boundary(root),
            FORGEJO_TOKEN: token,
            FORGEJO_SERVER_URL: `http://127.0.0.1:${server.address().port}`,
            FORGEJO_REPOSITORY: "o/r",
            MEASURE_TEST_FILES_GAP_MS: gap,
          },
        },
      ).then(
        ({ stdout, stderr }) => ({ status: 0, out: stdout + stderr }),
        (error) => ({ status: error.code, out: `${error.stdout}${error.stderr}` }),
      );
    const module = () =>
      readFileSync(join(root, "tools/test-runner/costly-test-files.mjs"), "utf8");
    try {
      // Runs 14 and 15 each leave one job out, named, so each file keeps three jobs' seconds, and the pre-test seconds
      // come from the kept jobs only: 80, 100 and run 14's 160, not run 15's 180.
      const read = await forge(["11", "10", "14", "15"]);
      assert.equal(read.status, 0, read.out);
      assert.match(
        module(),
        /--write --from-forgejo 11 10 14 15` from\n\/\/ Forgejo's CI runs 11 \(111111111\)/u,
      );
      assert.deepEqual(costly(module()), [`"sub/a.test.js": 30,`, `"sub/type-core-z.test.js": 1,`]);
      assert.match(module(), /export const otherTestSeconds = 3\.0;/u);
      assert.match(module(), /export const pretestSeconds = 100;/u);
      assert.match(module(), /export const testFilesAtOnce = 3;/u);
      assert.match(module(), /their 6 test jobs that ran the most files at once;/u);
      assert.deepEqual(
        read.out.split("\n").filter((line) => line.includes("left out")),
        [
          "measure-test-files: run 14: left out job 141 (2 files at once, not 3)",
          "measure-test-files: run 15: left out job 152 (2 files at once, not 3)",
        ],
      );
      // (only the kept step's log is read, never a whole job's)
      assert.ok(
        requests.every((url) => !url.endsWith("/logs")),
        requests.join("\n"),
      );

      // Without run 15, the first job's files have two kept jobs' seconds: each keeps its previous weight, named, the
      // listed file its seconds and the other no part in the others' mean, now plain's 4.
      const few = await forge(["10", "11", "14"]);
      assert.equal(few.status, 0, few.out);
      assert.deepEqual(
        few.out.split("\n").filter((line) => line.includes("kept test jobs, not 3")),
        [
          ["a.test.js", "the other files' mean"],
          ["sub/a.test.js", "its listed 30 s"],
        ].map(
          ([file, weight]) =>
            `measure-test-files: ${file}: measured by 2 kept test jobs, not 3, so it keeps ${weight}; about 2 runs more would likely give them`,
        ),
      );
      assert.deepEqual(costly(module()), [`"sub/a.test.js": 30,`, `"sub/type-core-z.test.js": 1,`]);
      assert.match(module(), /export const otherTestSeconds = 4\.0;/u);
      assert.match(module(), /\(2 files that fewer of them measured kept their previous weight\)/u);

      const written = module();
      const older = await forge(["11", "12", "13"]);
      assert.equal(older.status, 1, older.out);
      assert.match(older.out, /run 13's job 131 printed no test files' seconds in its log/u);
      assert.equal(module(), written);

      // --base-branch reads the runs into the branch, newest first, until each file has three kept jobs' seconds: run 16
      // passed over, 17 into another branch, and none after run 10; the requests the gap apart.
      requests.length = 0;
      times.length = 0;
      const chosen = await forge(["--base-branch", "main"], "20");
      assert.equal(chosen.status, 0, chosen.out);
      assert.match(chosen.out, /run 16 took CI's short path, which runs no shard: passed over/u);
      assert.match(
        chosen.out,
        /runs 15, 14, 11, 10, the newest passed for a pull request into main/u,
      );
      assert.match(module(), /--write --from-forgejo 15 14 11 10` from/u);
      assert.deepEqual(
        [...new Set(requests.flatMap((url) => /\/runs\/(\d+)\/jobs$/u.exec(url)?.[1] ?? []))],
        ["16", "15", "14", "11", "10"],
      );
      // Each request is sent 20 ms after the one before, so the last arrives at least 20 ms × the requests between later
      // than each. The times are the server's: a request a loaded runner delays shortens only the spans that start at
      // it, so a few may fall short; a request sent without the pacing shortens the spans from every request before it.
      const short = times.filter(
        (time, index) => times.at(-1) - time < (times.length - 1 - index) * 20 - 10,
      );
      assert.ok(short.length <= 3, times.join(" "));
      // Where the runs run out first, every file keeps its previous weight, the others' mean included, and the runs
      // taken end at the newest that measure as many files three times as all: run 18, read, adds none.
      requests.length = 0;
      const other = await forge(["--base-branch", "other"]);
      assert.equal(other.status, 0, other.out);
      assert.ok(
        requests.some((url) => url.endsWith("/runs/18/jobs")),
        requests.join("\n"),
      );
      assert.match(other.out, /runs 17, the newest passed for a pull request into other/u);
      assert.match(module(), /--write --from-forgejo 17` from/u);
      assert.match(module(), /export const otherTestSeconds = 3\.0;/u);
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
