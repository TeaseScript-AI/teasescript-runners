import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  PLAYER_BROWSER_SMOKE,
  PLAYER_PREVIEW,
  PROJECTS,
  UNKNOWN_TO_COSTLY,
  checksOf,
  projectsFor,
  removeTemporaryWorktree,
  unknownToCostly,
} from "./check-changed.mjs";
import { BOUND_SECONDS, bounded, runSync, slowReader, waitFor } from "./runner-test-support.mjs";
import {
  cli,
  compiledCommand,
  environment,
  leftovers,
  repository,
  runTmp,
  tool,
} from "./check-changed-test-support.mjs";
import { pretestSteps } from "./check/run-check.mjs";

// A representative changed path for each project, and the projects it alone claims; every path but a document also
// needs `oxlint-rules`, whose `test:lint` runs for every such change (#2431).
const REPRESENTATIVES = {
  typescript: ["src/compiler.ts", ["typescript"]],
  "player-vue": ["player/vue/src/shell/PlayerApp.vue", ["player-vue"]],
  "oxlint-rules": ["tools/oxlint/run.mjs", ["oxlint-rules"]],
  tools: ["tools/test-runner/test-shards.mjs", ["tools"]],
  "check runners": ["tools/check/run-check.mjs", ["tools"]],
  "move tools": ["tools/moves/split-write.mjs", ["tools"]],
  "repository checks": ["tools/repository-checks/regression-cases.mjs", ["tools"]],
  families: [
    "tests/families/copies/copy-admission/named-and-nested-composite-admission.mjs",
    ["families"],
  ],
  fixtures: ["tests/fixtures/type-core/cells.jsonl", ["typescript"]],
  documentation: ["docs/TESTING.md", []],
  // (other documents: only the projects that claim them, #6862)
  "brief's start fields": ["docs/agents/start-fields.json", ["tools"]],
  "brand image": ["docs/brand/favicon.svg", []],
  "code in the documentation folder": ["docs/probe.mjs", Object.keys(PROJECTS)],
  // root configuration files, each needing the projects whose checks read it
  "root tsconfig": ["tsconfig.json", ["typescript", "oxlint-rules", "design-lint"]],
  "Playroom tsconfig": ["player/vue/tsconfig.json", ["player-vue", "design-lint"]],
  "knip config": ["knip.ts", ["tools"]],
  formatting: [".prettierrc.json", ["formatting"]],
  "Prettier ignore file": [".prettierignore", ["formatting"]],
  "design-lint": ["eslint.design.config.mjs", ["design-lint"]],
  // (which test:lint reads: turning a rule off there fails its rule tests, #2434)
  "oxlint config": [".oxlintrc.json", []],
  // (which test:lint runs its rule tests through, #2402)
  "test:lint's output filter": ["tools/test-output-filter.mjs", ["tools"]],
  unknown: [".github/workflows/ci.yml", Object.keys(PROJECTS)],
  "package manifest": ["package.json", Object.keys(PROJECTS)],
};
const DOCUMENT_KINDS = new Set(["documentation", "brief's start fields", "brand image"]);

test("each changed path needs its project's checks and, but for a document, test:lint's; an unknown path every project's", () => {
  // Every project has a representative, so a new project cannot go unchecked here.
  for (const name of Object.keys(PROJECTS))
    assert.ok(name in REPRESENTATIVES, `${name} has a representative`);
  const kinds = Object.entries(REPRESENTATIVES).map(([kind, [path, claimed]]) => [
    kind,
    [path, DOCUMENT_KINDS.has(kind) ? claimed : [...new Set([...claimed, "oxlint-rules"])]],
  ]);
  for (const [kind, [path, expected]] of kinds)
    assert.deepEqual([...projectsFor([path])].sort(), [...expected].sort(), kind);
  // Each pair of kinds needs the union of what each needs alone.
  for (const [first, [firstPath, firstExpected]] of kinds)
    for (const [second, [secondPath, secondExpected]] of kinds)
      assert.deepEqual(
        [...projectsFor([firstPath, secondPath])].sort(),
        [...new Set([...firstExpected, ...secondExpected])].sort(),
        `${first} with ${second}`,
      );
  assert.deepEqual([...projectsFor([])], []);
  // `player/` outside `player/vue/` belongs to the TypeScript project, and `player/vue/` only to the Playroom's.
  assert.deepEqual(
    [...projectsFor(["player/runtime/runtime-adapter.ts"])],
    ["typescript", "oxlint-rules"],
  );
  assert.deepEqual(
    [...projectsFor(["player/vue/src/session/usePlayerSession.ts"])],
    ["player-vue", "oxlint-rules"],
  );
  // documentation alone needs nothing, and beside a path that needs test:lint changes nothing
  assert.deepEqual([...projectsFor(["docs/TESTING.md", "README.md"])], []);
  // A check that several projects name runs once: `lint:design` is the Playroom's and the design lint's.
  const everyCheck = checksOf(projectsFor([".github/workflows/ci.yml"]));
  assert.deepEqual(everyCheck, [
    ...new Set(Object.values(PROJECTS).flatMap(({ checks }) => checks)),
  ]);
  assert.equal(everyCheck.filter((check) => check === "lint:design").length, 1);
});

test("--merged checks the merge in a temporary worktree and removes it", () => {
  const { directory, worktrees } = repository();
  const before = leftovers();
  try {
    const result = runSync(process.execPath, [tool, "--merged", "--base", "main"], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
    assert.match(result.stdout, /the merge of HEAD \(\w+\) into main/u, result.stderr);
    assert.match(result.stdout, /1 changed files/u);
    assert.equal(worktrees(), 1, "only the repository's own worktree is left");
    assert.deepEqual(leftovers(), before);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("--quick --commit checks that commit, not HEAD, in a temporary worktree and removes it", () => {
  const { directory, worktrees } = repository({ passing: true, changed: "b.txt" });
  const before = leftovers();
  const quick = (...args) =>
    runSync(process.execPath, [tool, "--quick", ...args], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
  try {
    runSync("git", ["-C", directory, "switch", "-q", "main"]);
    const result = quick("--commit", "feature", "--base", "main");
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^ok em dashes /mu);
    assert.match(
      result.stdout,
      /^run the commands below in a checkout of [\da-f]{40}, not in this one\nnot run /mu,
    );
    assert.equal(worktrees(), 1, "only the repository's own worktree is left");
    assert.deepEqual(leftovers(), before);
    for (const args of [
      ["--commit", "feature"],
      ["--fix", "--commit", "feature", "--base", "main"],
    ])
      assert.match(quick(...args).stderr, /usage: .* --quick --commit <commit> --base <ref>/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("--merged names a conflict, exits 2 and leaves no worktree", () => {
  const { directory, worktrees } = repository({ conflict: true });
  try {
    const result = runSync(process.execPath, [tool, "--merged", "--base", "main"], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /does not merge into main .*a\.mjs/u);
    assert.doesNotMatch(result.stdout, /PASS|FAIL/u);
    assert.equal(worktrees(), 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a signal during --merged stops the checks and removes the worktree; more during that cleanup change nothing (#2106)", async (t) => {
  // (a git whose worktree removal marks its start and waits for the test's release, so the signals land during it)
  const slowGit = mkdtempSync(join(tmpdir(), "check-changed-slow-git-"));
  const git = runSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(
    join(slowGit, "git"),
    `#!/bin/sh\ncase "$*" in *"worktree remove"*) : > "${slowGit}/removing"; i=0; ` +
      `while [ ! -e "${slowGit}/release" ]; do i=$((i + 1)); [ "$i" -gt ${BOUND_SECONDS * 50} ] && exit 1; ` +
      `sleep 0.02; done;; esac\nexec ${git} "$@"\n`,
  );
  chmodSync(join(slowGit, "git"), 0o755);
  try {
    for (const more of [false, true]) {
      const { directory, worktrees } = repository({ slowOxlint: true });
      rmSync(join(slowGit, "removing"), { force: true });
      rmSync(join(slowGit, "release"), { force: true });
      rmSync(join(slowGit, "oxlint-ready"), { force: true });
      try {
        const child = spawn(process.execPath, [tool, "--merged", "--base", "main"], {
          cwd: directory,
          env: {
            ...environment,
            PATH: `${slowGit}:${environment.PATH}`,
            OXLINT_READY: join(slowGit, "oxlint-ready"),
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        t.after(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
        });
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        const closed = new Promise((done) => child.on("close", done));
        // (once oxlint runs, the worktree exists and the checks have started)
        await waitFor("oxlint to start", () => existsSync(join(slowGit, "oxlint-ready")), child);
        child.kill("SIGTERM");
        await waitFor(
          "the worktree's removal to start",
          () => existsSync(join(slowGit, "removing")),
          child,
        );
        // (three more while the removal waits: a process that stopped handling them would die of one)
        if (more)
          for (let index = 0; index < 3; index += 1) {
            child.kill("SIGTERM");
            await new Promise((wait) => setTimeout(wait, 20));
          }
        writeFileSync(join(slowGit, "release"), "");
        assert.equal(await bounded(closed, "check-changed to end"), 143, output);
        // (its last line still says what ran: oxlint, which waits, was stopped, so it did not run: #2106)
        const last = output.trimEnd().split("\n").at(-1);
        assert.match(
          last,
          /^check-changed: ran: [^;]*; failed: [^;]*; not run: (?:[^;]+, )?oxlint, (?:[^;]+, )?the compiled test suite \(CI runs it only at the landing\)$/u,
          `${more ? "more signals" : "one signal"}: ${output}`,
        );
        assert.equal(output.split(last).length, 2, output);
        assert.doesNotMatch(last.split("; not run:")[0], /oxlint/u);
        assert.equal(worktrees(), 1);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(slowGit, { recursive: true, force: true });
  }
});

test("only a registered temporary worktree of check-changed is ever removed", () => {
  const { directory } = repository();
  const elsewhere = mkdtempSync(join(tmpdir(), "not-check-changed-"));
  const unregistered = mkdtempSync(join(tmpdir(), "check-changed-merged-"));
  try {
    for (const path of [elsewhere, unregistered, `${unregistered}/../${basename(elsewhere)}`]) {
      assert.match(removeTemporaryWorktree(path, directory), /is not a/u, path);
      assert.ok(existsSync(path), `${path} was left`);
    }
  } finally {
    for (const path of [directory, elsewhere, unregistered])
      rmSync(path, { recursive: true, force: true });
  }
});

test("a change to the type core, plain and merged, a deletion and a move out of it too, or to a .ts file under tests/ prints the pin-suite mapper's list, and another change does not run it", () => {
  for (const merged of [false, true])
    for (const [core, changed] of [
      ["added", null],
      ["deleted", null],
      ["renamed", null],
      ...(merged ? [] : [[false, "tests/helpers/held.ts"]]),
      [false, null],
    ]) {
      const { directory } = repository({ core, changed });
      try {
        const result = runSync(
          process.execPath,
          [tool, ...(merged ? ["--merged"] : []), "--base", "main"],
          { cwd: directory, encoding: "utf8", env: environment },
        );
        const base = runSync("git", ["merge-base", "HEAD", "main"], {
          cwd: directory,
          encoding: "utf8",
        }).stdout.trim();
        const at = `${merged ? "merged" : "plain"}, ${core || changed || "no core change"}`;
        if (core || changed) {
          assert.match(
            result.stdout,
            /^PASS {2}pin suites +\d+\.\ds$/mu,
            `${at}: ${result.stderr}`,
          );
          assert.match(
            result.stdout,
            new RegExp(`--- pin suites ---\\nlisted for --base ${base}\\n`, "u"),
            at,
          );
        } else assert.doesNotMatch(result.stdout, /pin suites/u, at);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
});

test("a deleted path and both sides of a move select their projects as a changed one does, plain and merged; documentation still none (#2431)", () => {
  const tool_ = "tools/test-runner/test-file-counts.mjs";
  const move = ["player/vue/b.ts", "src/b.ts"];
  // (named as they are: Git's other output quotes two of them, `"docs/\303\251.md"`, which is no documentation path)
  const documents = ["docs/c.md", "docs/é.md", 'docs/a"quote.md'];
  // (under --merged the documents alone, whose misread name or empty list shows, and the others at once, each project
  // but test:lint's selected by one path only, so that a path left out shows)
  for (const [name, merged, deleted, [source, destination] = [], projects] of [
    ["a deleted tool", false, [tool_], undefined, "oxlint-rules, tools"],
    ["a deleted source", false, ["src/a.ts"], undefined, "typescript, oxlint-rules"],
    ["a move out of the Playroom", false, [], move, "typescript, player-vue, oxlint-rules"],
    ["deleted documentation", false, documents, undefined, "none"],
    ["deleted documentation", true, documents, undefined, "none"],
    [
      "the others at once",
      true,
      [tool_, "src/a.ts"],
      ["player/vue/b.ts", "tests/families/b.mjs"],
      "typescript, families, player-vue, oxlint-rules, tools",
    ],
  ]) {
    const { directory } = repository({ passing: true });
    const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
    try {
      const paths = [...deleted, ...(source ? [source, destination] : [])];
      for (const path of paths) mkdirSync(dirname(join(directory, path)), { recursive: true });
      for (const path of paths)
        if (path !== destination) writeFileSync(join(directory, path), "export {};\n");
      git("add", ".");
      git("commit", "-q", "-m", "the path the change deletes or moves");
      git("branch", "-q", "base");
      if (deleted.length > 0) git("rm", "-q", ...deleted);
      if (source) {
        mkdirSync(dirname(join(directory, destination)), { recursive: true });
        git("mv", source, destination);
      }
      git("commit", "-q", "-m", name);
      const result = runSync(
        process.execPath,
        [tool, ...(merged ? ["--merged"] : []), "--base", "base"],
        { cwd: directory, encoding: "utf8", env: environment },
      );
      assert.match(
        result.stdout,
        new RegExp(
          `^check-changed: ${paths.length} changed files since base \\([0-9a-f]{9}\\); projects: ${projects}$`,
          "mu",
        ),
        `${merged ? "merged" : "plain"}, ${name}: ${result.stdout}${result.stderr}`,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("an untracked path is read as it is named: a quoted or non-ASCII name selects as its path does (#2431)", () => {
  const cases = { 'docs/a"quote é.md': "none", 'tools/a"quote é.mjs': "oxlint-rules, tools" };
  for (const [path, projects] of Object.entries(cases)) {
    const { directory } = repository({ passing: true });
    try {
      mkdirSync(dirname(join(directory, path)), { recursive: true });
      writeFileSync(join(directory, path), "export {};\n");
      const result = runSync(process.execPath, [tool, "--base", "HEAD"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      });
      assert.match(
        result.stdout,
        new RegExp(
          `^check-changed: 1 changed files since HEAD \\([0-9a-f]{9}\\); projects: ${projects}$`,
          "mu",
        ),
        `${path}: ${result.stdout}${result.stderr}`,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("a changed type-core test file that costly-test-files does not list prints one line, and fails nothing (#2088)", () => {
  assert.equal(
    UNKNOWN_TO_COSTLY,
    "unknown to costly-test-files: run in full; the entry lands from CI at merge",
  );
  // (only a type-core test file the table lacks is unknown: the table lists every one, and another file only at 10 s
  // or more)
  assert.deepEqual(
    unknownToCostly([
      "tests/type-core-unlisted.test.ts",
      "tests/type-core/written/type-core-written-decider.test.ts",
      "tests/unlisted-other.test.ts",
      "tests/helpers/type-core-unlisted.ts",
      "src/type-inference/core/type-core-unlisted.test.ts",
    ]),
    ["tests/type-core-unlisted.test.ts"],
  );
  for (const file of [
    "tests/type-core-unlisted.test.ts",
    "tests/type-core/written/type-core-written-decider.test.ts",
  ]) {
    const { directory } = repository({ passing: true });
    try {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      writeFileSync(join(directory, file), "\n");
      const result = runSync(process.execPath, [tool, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const lines = result.stdout.split("\n").filter((line) => line.includes(UNKNOWN_TO_COSTLY));
      assert.deepEqual(
        lines,
        file.includes("unlisted") ? [`${file}: ${UNKNOWN_TO_COSTLY}`] : [],
        result.stdout + result.stderr,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("its last line names what ran, what failed, and what it did not run: the checks no changed path needs and the compiled suite (#2106); the import check runs once plain and once with the merge base", () => {
  for (const fails of [false, true]) {
    const { directory } = repository({
      core: "added",
      passing: true,
      mapper: fails ? 'console.error("no merge-base"); process.exitCode = 2;\n' : "",
    });
    const calls = join(directory, "..", `${basename(directory)}-imports-calls`);
    try {
      const result = runSync(process.execPath, [tool, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: { ...environment, IMPORTS_CALLS: calls },
      });
      assert.equal(result.status, fails ? 1 : 0, result.stdout + result.stderr);
      const base = runSync("git", ["merge-base", "HEAD", "main"], {
        cwd: directory,
        encoding: "utf8",
      }).stdout.trim();
      assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n").sort(), [
        JSON.stringify(["--base", base]),
        JSON.stringify([]),
      ]);
      assert.deepEqual(
        result.stdout.match(/^FAIL {2}\S.*$/gmu)?.map((line) => line.split(/ {2,}/u)[1]) ?? [],
        fails ? ["pin suites"] : [],
      );
      // (its stdout and stderr arrive in either order)
      if (fails) assert.match(result.stdout, /--- pin suites ---\n[^]*no merge-base\n/u);
      assert.equal(
        result.stdout.trimEnd().split("\n").at(-1),
        "check-changed: ran: diff --check, merge commits, format, oxlint, comments, imports list, knip, doc links, imports, readme paths, baseline inputs, player readers, pin suites, pin-suite rules, tsc, test:lint; " +
          `failed: ${fails ? "pin suites" : "none"}; ` +
          "not run: test:families, typecheck:player, lint:design, test:verification, format:check, " +
          "test:lint:design, the compiled test suite (CI runs it only at the landing)",
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
      rmSync(calls, { force: true });
    }
  }
});

test("the last line names the browser checks a changed path owes as not run, and its verdict stays (#2484, #9582)", () => {
  const lastLine = (changed) => {
    const { directory } = repository({ passing: true, changed });
    try {
      const result = runSync(process.execPath, [tool, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout.trimEnd().split("\n").at(-1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
  for (const [changed, preview] of [
    ["player/presentation/notices.ts", true],
    ["player/runtime-adapter.ts", false],
    ["tests/fixtures/packages/garden/main.tease", false],
  ]) {
    const line = lastLine(changed);
    assert.equal(line.includes(`, ${PLAYER_PREVIEW} (`), preview, changed);
    assert.ok(line.endsWith(`, ${PLAYER_BROWSER_SMOKE}`), changed);
  }
});

test(
  "a signal while the last line waits for a slow reader changes neither the verdict nor the last line, which comes once (#2106)",
  { skip: process.platform === "win32" },
  async (t) => {
    const { directory } = repository({
      core: "added",
      passing: true,
      mapper: "process.exitCode = 1;\n",
    });
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    // (the FIFO's and the preload's own files are no change)
    writeFileSync(
      join(directory, ".git", "info", "exclude"),
      "stdout.fifo\nmark-last-line.mjs\nlast-line\n",
    );
    const result = await slowReader(t, {
      cwd: directory,
      args: [tool, "--base", "main"],
      env: environment,
      signalsBefore: false,
    });
    const last =
      "check-changed: ran: diff --check, merge commits, format, oxlint, comments, imports list, knip, doc links, imports, readme paths, baseline inputs, player readers, pin suites, pin-suite rules, tsc, test:lint; " +
      "failed: pin suites; not run: test:families, typecheck:player, lint:design, test:verification, " +
      "format:check, test:lint:design, the compiled test suite (CI runs it only at the landing)";
    const at = result.stdout + result.stderr;
    assert.deepEqual([result.code, result.signal], [1, null], at);
    assert.ok(result.stdout.endsWith(`\n${last}\n`), at);
    assert.equal(result.stdout.split(last).length, 2, at);
  },
);

test("--quick's baseline-inputs line says the list is current and which changed files it names, or none", () => {
  const { directory } = repository({ passing: true, changed: "tools/b.mjs" });
  try {
    mkdirSync(join(directory, "tests", "families"), { recursive: true });
    const list = join(directory, "tests", "families", "baseline-inputs.txt");
    const line = () =>
      runSync(process.execPath, [tool, "--quick", "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      })
        .stdout.split("\n")
        .find((one) => one.startsWith("ok baseline inputs "));
    writeFileSync(
      list,
      "# generated by tests/families/baseline-inputs.mjs\nsrc/x.ts\ntools/b.mjs\n",
    );
    assert.match(
      line() ?? "",
      /^ok baseline inputs \d+\.\ds: the list is current; the change touches 1 of its files: tools\/b\.mjs$/u,
    );
    writeFileSync(list, "# generated by tests/families/baseline-inputs.mjs\nsrc/x.ts\n");
    assert.match(line() ?? "", /: the list is current; the change touches none of its files$/u);
    // (an input the change deletes is gone from the regenerated list but in the base's, which the landing reads)
    const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
    git("switch", "-q", "main");
    writeFileSync(join(directory, "tools", "gone.mjs"), "\n");
    writeFileSync(
      list,
      "# generated by tests/families/baseline-inputs.mjs\nsrc/x.ts\ntools/gone.mjs\n",
    );
    git("add", "-A");
    git("commit", "-q", "-m", "an input");
    git("switch", "-q", "feature");
    git("rebase", "-q", "main");
    git("rm", "-q", "tools/gone.mjs");
    git("commit", "-q", "-m", "its deletion");
    writeFileSync(list, "# generated by tests/families/baseline-inputs.mjs\nsrc/x.ts\n");
    assert.match(line() ?? "", /; the change touches 1 of its files: tools\/gone\.mjs$/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("--quick starts its checks in order, no more at once than the shared step gate allows; a cap it cannot read is a run that cannot run, before any check or --fix (#7280)", () => {
  // (the fixtures' environment leaves out the marker of a queue job that runs these tests)
  const seen = runSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { environment } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "check-changed-test-support.mjs")).href)}); process.stdout.write(String(environment.SX_MEM_BOUND));`,
    ],
    { encoding: "utf8", env: { ...process.env, SX_MEM_BOUND: join(runTmp, "job-marker") } },
  );
  assert.equal(seen.stdout, "undefined", seen.stderr);
  const { directory } = repository({ passing: true, changed: "tools/b.mjs" });
  try {
    // (doc links waits up to a second for readme paths, the check after it, to start beside it, and names the queue's
    // memory marker where it sees one)
    const record = 'import { appendFileSync, existsSync, writeFileSync } from "node:fs";\n';
    writeFileSync(
      join(directory, "tools/repository-checks/doc-links.mjs"),
      `${record}appendFileSync(process.env.EVENTS, "doc-links-start\\n");\n` +
        'if (process.env.SX_MEM_BOUND) appendFileSync(process.env.EVENTS, "doc-links sees SX_MEM_BOUND\\n");\n' +
        "const until = performance.now() + 1000;\n" +
        "while (!existsSync(process.env.EVENTS + '.readme') && performance.now() < until)\n" +
        "  await new Promise((resolve) => setTimeout(resolve, 10));\n" +
        'appendFileSync(process.env.EVENTS, "doc-links-end\\n");\n',
    );
    writeFileSync(
      join(directory, "tools/repository-checks/readme-paths.mjs"),
      `${record}writeFileSync(process.env.EVENTS + '.readme', "");\n` +
        'appendFileSync(process.env.EVENTS, "readme-paths-start\\n");\n',
    );
    const events = join(mkdtempSync(join(runTmp, "gate-")), "events");
    const run = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...environment,
        VERIFY_SERIAL: "0",
        VERIFY_AT_ONCE: "1",
        EVENTS: events,
        SX_MEM_BOUND: `${events}.marker`,
      },
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(readFileSync(events, "utf8").trim().split("\n"), [
      "doc-links-start",
      "doc-links-end",
      "readme-paths-start",
    ]);
    rmSync(events);
    for (const args of [["--quick", "--fix"], []]) {
      const refused = runSync(process.execPath, [tool, ...args, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: { ...environment, VERIFY_SERIAL: "0", VERIFY_AT_ONCE: "0", EVENTS: events },
      });
      assert.equal(refused.status, 2, refused.stdout + refused.stderr);
      assert.match(refused.stderr, /check-changed: VERIFY_AT_ONCE is not a positive whole number/u);
      // (the last line of a run that started no check)
      assert.match(
        refused.stdout.trimEnd().split("\n").at(-1),
        args.length > 0
          ? /^check-changed --quick: not finished: 0 ok, failed: none; 0 skipped \([\d.]+ s\)$/u
          : /^check-changed: ran: none; failed: none; not run: every check$/u,
      );
      assert.equal(existsSync(events), false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("--quick prints a line per check, skipped ones with why, and a summary; a failure in an uncommitted file or a --text file prints its own diagnostic and exits 1, one that cannot run 2; named files narrow the change; knip runs for any change but documentation; the project checks under a minute, the baseline inputs, workflows and pin-suite checks run as the full run selects them, and each check CI runs before the tests has its line, one that names it with its command included", () => {
  const { directory } = repository({
    passing: true,
    changed: "tools/b.mjs",
    // (a stand-in knip that finds `orphan.mjs`, once the test writes it)
    knip: 'if (require("node:fs").existsSync("orphan.mjs")) {\n  console.log("Unused files (1)\\norphan.mjs");\n  process.exitCode = 1;\n}\n',
  });
  const body = join(directory, "..", `${basename(directory)}-body.md`);
  const quick = (...args) =>
    runSync(process.execPath, [tool, "--quick", "--base", "main", ...args], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
  try {
    const passing = quick();
    assert.equal(passing.status, 0, passing.stdout + passing.stderr);
    const lines = passing.stdout.trimEnd().split("\n");
    // (a line per check, then one per check it leaves to the full run, with its command)
    const notRun = lines.filter((line) => line.startsWith("not run "));
    const details = lines.slice(0, lines.indexOf(notRun[0]));
    const count = (kind) => details.filter((line) => line.startsWith(`${kind} `)).length;
    assert.equal(count("ok") + count("skipped"), details.length, passing.stdout);
    assert.deepEqual(notRun.slice(0, 3), [
      "not run test:lint: pnpm run test:lint",
      "not run test:verification: pnpm run test:verification",
      "not run test:build:typescript: pnpm run test:build:typescript",
    ]);
    assert.equal(
      notRun[3],
      `not run the compiled test suite (CI runs it only at the landing): ${compiledCommand(directory, [])}`,
    );
    assert.equal(notRun.length, 4, passing.stdout);
    assert.ok(
      details.some((line) => line.startsWith("ok tools readme ")),
      passing.stdout,
    );
    assert.ok(
      details.some((line) => line.startsWith("ok baseline inputs ")),
      passing.stdout,
    );
    assert.ok(lines.includes("skipped design lint (no Playroom source changed)"), passing.stdout);
    assert.ok(lines.includes("skipped tsc (no changed path needs it)"), passing.stdout);
    assert.match(
      lines.at(-1),
      new RegExp(
        `^check-changed --quick: ${count("ok")} ok, failed: none; STILL NEEDED for this change, not run: test:verification; ${count("skipped")} skipped \\([^)]*\\bdesign lint\\b[^)]*\\); left by every quick run: test:lint, test:build:typescript, the compiled test suite \\(CI runs it only at the landing\\) \\(`,
        "u",
      ),
    );
    // Each step of `check:pretest` has its `--quick` line, which runs it where a change needs it or names it with its
    // command (a project check this change selects, and the build's own check, which only CI runs).
    const quickLines = {
      "format:check": "format",
      lint: "oxlint",
      "lint:design": "design lint",
      "test:lint:design": "test:lint:design",
      "test:lint": "test:lint",
      knip: "knip",
      "check:doc-links": "doc links",
      "check:em-dashes": "em dashes",
      "check:history-lines": "history lines",
      "check:imports": "imports",
      "check:baseline-inputs": "baseline inputs",
      "check:player-readers": "player readers",
      "check:workflows": "workflows",
      "test:build:typescript": "test:build:typescript",
      "test:verification": "test:verification",
      "test:families": "test:families",
      "check:readme-paths": "readme paths",
      "check:entries-readme": "entries readme",
      "check:player-texts": "player texts",
      "check:tools-readme": "tools readme",
    };
    const root = new URL("../", import.meta.url);
    const steps = pretestSteps(
      JSON.parse(readFileSync(new URL("package.json", root), "utf8")),
      (file) => readFileSync(new URL(file, root), "utf8"),
    );
    assert.deepEqual(Object.keys(quickLines).sort(), [...steps].sort());
    for (const name of Object.values(quickLines))
      assert.match(
        passing.stdout,
        new RegExp(`^(?:ok ${name} [\\d.]+s|skipped ${name} \\(|not run ${name}: )`, "mu"),
        name,
      );

    // (an untracked file of the uncommitted edit batch, and a pull request's body outside the repository)
    writeFileSync(join(directory, "tools/c.mjs"), "// a \u2014 c \nexport const c = 1;\n");
    writeFileSync(body, "A body \u2014 with a dash.\n");
    const failing = quick("--text", body);
    assert.equal(failing.status, 1, failing.stdout + failing.stderr);
    assert.match(
      failing.stdout,
      /^FAIL diff --check\n {2}tools\/c\.mjs:1: trailing whitespace\./mu,
    );
    assert.match(
      failing.stdout,
      /^FAIL em dashes\n {2}tools\/c\.mjs:1: No em dashes\.[^\n]*\n {2}[^\n]*-body\.md:1: No em dashes\./mu,
    );
    // Named files narrow the change; any entry under `src/values/` runs the import check, whose rule B4 refuses one of
    // another kind (#3400).
    mkdirSync(join(directory, "src/values"), { recursive: true });
    writeFileSync(join(directory, "src/values/review-probe.json"), "{}\n");
    const narrowed = quick("src/values/review-probe.json");
    assert.equal(narrowed.status, 0, narrowed.stdout + narrowed.stderr);
    assert.match(narrowed.stdout, /^ok imports /mu);
    // A change to Prettier's configuration alone formats every file; a check that cannot run exits 2, one whose script
    // is missing without starting.
    writeFileSync(join(directory, ".prettierrc.json"), "{}\n");
    writeFileSync(
      join(directory, "tools/repository-checks/readme-paths.mjs"),
      "process.exitCode = 2;\n",
    );
    rmSync(join(directory, "tools/repository-checks/doc-links.mjs"));
    const unable = quick(".prettierrc.json");
    assert.equal(unable.status, 2, unable.stdout + unable.stderr);
    assert.match(unable.stdout, /^ok format /mu);
    assert.match(
      unable.stdout,
      /^skipped imports \(no code file or entry of src\/values\/ changed\)$/mu,
    );
    assert.match(unable.stdout, /^FAIL readme paths \(could not run: exit 2\)$/mu);
    assert.match(
      unable.stdout,
      /^FAIL doc links \(could not run: no tools\/repository-checks\/doc-links\.mjs\)$/mu,
    );

    // A change to the type core runs the type core's own lint checks that read it, and a linted file's the comment
    // declarations and waiting lists, and prints their findings; the type check and the pin-suite mapper, whose list it
    // prints; one to the runtime the expression kinds; one to the families their project check, run as the full run runs
    // it; and one to a workflow, the workflows check.
    writeFileSync(join(directory, "tools/repository-checks/readme-paths.mjs"), "\n");
    writeFileSync(join(directory, "tools/repository-checks/doc-links.mjs"), "\n");
    writeFileSync(
      join(directory, "tools/oxlint/run.mjs"),
      'if (process.argv[2] !== "--files") {\n  console.error(process.argv.slice(3).sort().join(" "));\n  process.exitCode = 1;\n}\n',
    );
    mkdirSync(join(directory, "src/type-inference/core"), { recursive: true });
    writeFileSync(join(directory, "src/type-inference/core/answers.ts"), "export const a = 1;\n");
    mkdirSync(join(directory, "src/runtime"), { recursive: true });
    writeFileSync(join(directory, "src/runtime/read.ts"), "export const r = 1;\n");
    writeFileSync(join(directory, "orphan.mjs"), "export const o = 1;\n");
    mkdirSync(join(directory, "tests/families"), { recursive: true });
    writeFileSync(join(directory, "tests/families/probe.mjs"), "export const p = 1;\n");
    mkdirSync(join(directory, ".github/workflows"), { recursive: true });
    writeFileSync(
      join(directory, ".github/workflows/ci.yml"),
      "jobs:\n  job:\n    steps:\n      - uses: actions/checkout@v6\n",
    );
    const core = quick(
      "src/type-inference/core/answers.ts",
      "src/runtime/read.ts",
      "tests/families/probe.mjs",
      ".github/workflows/ci.yml",
    );
    assert.equal(core.status, 1, core.stdout + core.stderr);
    assert.match(
      core.stdout,
      /^FAIL type core\n {2}charged-iteration message-words obligation-inventory recursion retained-state site-keys written-constants$/mu,
    );
    assert.match(
      core.stdout,
      /^FAIL own lint checks\n {2}comment-declarations expression-kinds waiting-overrides$/mu,
    );
    assert.match(core.stdout, /^ok tsc /mu);
    assert.match(core.stdout, /^ok test:families /mu);
    assert.match(core.stdout, /^ok pin suites [\d.]+s\nlisted for --base [\da-f]{40}$/mu);
    assert.match(core.stdout, /^FAIL workflows\n {2}.*actions\/checkout@v6/mu);
    // Knip reads the whole tree, beyond the named files; a change to documentation alone skips it.
    assert.match(core.stdout, /^FAIL knip\n {2}Unused files \(1\)\n {2}orphan\.mjs$/mu);
    writeFileSync(join(directory, "notes.md"), "Notes.\n");
    const documentation = quick("notes.md");
    assert.equal(documentation.status, 0, documentation.stdout + documentation.stderr);
    assert.match(documentation.stdout, /^skipped knip \(only documentation changed\)$/mu);
    assert.match(
      documentation.stdout,
      /^skipped baseline inputs \(only documentation changed\)$/mu,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(body, { force: true });
  }
});

test("--quick checks shared Playroom text sources and refuses deletion of the registered tool", (t) => {
  const { directory } = repository({ passing: true });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const run = (command, ...args) =>
    runSync(command, args, { cwd: directory, encoding: "utf8", env: environment });
  const write = (file, content) => {
    const path = join(directory, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  write(
    "tools/player-texts.mjs",
    `import ${JSON.stringify(new URL("./player-texts.mjs", import.meta.url).href)};\n`,
  );
  write(
    "player/text-slots.json",
    JSON.stringify({
      attributes: ["title"],
      props: [],
      tagAttributes: {},
      exclude: [],
      debug: [],
      calls: {},
    }),
  );
  const component = "player/vue/src/Room.vue";
  const shared = "src/caption.ts";
  write(
    component,
    '<script setup lang="ts">import { caption } from "../../../src/caption.js";</script>\n' +
      '<template><p :title="caption">Ready</p></template>',
  );
  write(shared, 'export const caption = "Known";\n');
  for (const args of [
    ["add", "."],
    ["commit", "-qm", "text check baseline"],
  ]) {
    const result = run("git", ...args);
    assert.equal(result.status, 0, result.stderr);
  }
  write(shared, "export const caption = unknownCaption();\n");

  const failed = run(process.execPath, tool, "--quick", "--base", "HEAD", shared);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /^FAIL player texts$/mu);
  assert.match(
    failed.stdout,
    /player\/vue\/src\/Room.vue:2 p @title: caption has unrecognised text source unknownCaption\(\)/u,
  );
  const full = run(process.execPath, tool, "--base", "HEAD");
  assert.equal(full.status, 1, full.stdout + full.stderr);
  assert.match(full.stdout, /^FAIL\s+player texts\s+[\d.]+s$/mu);
  assert.match(full.stdout, /unrecognised text source unknownCaption\(\)/u);

  write(shared, 'export const caption = "Known again";\n');
  const passed = run(process.execPath, tool, "--quick", "--base", "HEAD", shared);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /^ok player texts /mu);
  const moved = run("git", "mv", shared, "tools/caption.ts");
  assert.equal(moved.status, 0, moved.stderr);
  const renamed = run(process.execPath, tool, "--quick", "--base", "HEAD");
  assert.equal(renamed.status, 1, renamed.stdout + renamed.stderr);
  assert.match(
    renamed.stdout,
    /cannot resolve Playroom text input \.\.\/\.\.\/\.\.\/src\/caption.js/u,
  );
  const restored = run("git", "mv", "tools/caption.ts", shared);
  assert.equal(restored.status, 0, restored.stderr);
  write("notes.md", "A documentation-only change.");
  const docs = run(process.execPath, tool, "--quick", "--base", "HEAD", "notes.md");
  assert.equal(docs.status, 0, docs.stdout + docs.stderr);
  assert.match(docs.stdout, /^skipped player texts \(no Playroom text input changed\)$/mu);
  const removed = run("git", "rm", "tools/player-texts.mjs");
  assert.equal(removed.status, 0, removed.stderr);
  const deleted = run(
    process.execPath,
    tool,
    "--quick",
    "--base",
    "HEAD",
    "tools/player-texts.mjs",
  );
  assert.equal(deleted.status, 2, deleted.stdout + deleted.stderr);
  assert.match(
    deleted.stdout,
    /^FAIL player texts \(could not run: no tools\/player-texts.mjs\)$/mu,
  );
});

test("--quick on a head with no change skips each check and exits 0", () => {
  const { directory } = repository({ passing: true });
  try {
    const run = runSync(process.execPath, [tool, "--quick", "--base", "main"], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(run.stdout.includes("skipped diff --check (no file changed)\n"), run.stdout);
    assert.match(run.stdout, /^check-changed --quick: .*failed: none/mu);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("--quick names the whole citation check only where a heading or a label leaves the accepted record's pages, or what reads them changes", (t) => {
  const { directory } = repository({ passing: true });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const page = join(directory, "docs/specifications/type-inference-accepted-record/page.md");
  const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
  mkdirSync(dirname(page), { recursive: true });
  writeFileSync(page, "### r4-1: a rule\n\nText.\n");
  git("add", ".");
  git("commit", "-q", "-m", "a page");
  git("branch", "-f", "main");
  const named = (file) => {
    const { stdout } = runSync(process.execPath, [tool, "--quick", "--base", "main", file], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
    return /^not run other files' citations of the accepted record: .*--checks comment-forecasts'?$/mu.test(
      stdout,
    );
  };
  writeFileSync(page, "### r4-1: a rule\n\nText.\n\n### r4-2: another\n");
  assert.equal(named(page), false);
  writeFileSync(page, "### r4-1: a rule reworded\n\nText.\n");
  assert.equal(named(page), true);
  const reader = join(directory, "tools/accepted-record/pointers.mjs");
  writeFileSync(reader, "// changed\n");
  assert.equal(named(reader), true);
});

test("--quick keeps a change of documents alone off the queue and runs only the document checks it selected, a file saved since too; a code file, a document another quick check reads, --commit, a missing --text or a document check that cannot start goes to focused-run (#6862)", (t) => {
  const { directory } = repository({ passing: true });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // (the route's decision, or with LATE, its run, after a code file is saved)
  const script = join(runTmp, "documents-only-quick.mjs");
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";\n` +
      `import { documentsOnlyQuick, runChecks } from ${JSON.stringify(pathToFileURL(cli).href)};\n` +
      "const approved = await documentsOnlyQuick(process.argv.slice(2));\n" +
      "if (!process.env.LATE) process.stdout.write(String(approved !== null));\n" +
      'else {\n  writeFileSync("tools/late.mjs", "export const late = 1;\\n");\n  await runChecks(approved);\n}\n',
  );
  const quick = (env, ...files) =>
    runSync(process.execPath, [script, "--quick", "--base", "main", ...files], {
      cwd: directory,
      encoding: "utf8",
      env: { ...environment, ...env },
    });
  const write = (...paths) => {
    for (const path of paths) {
      mkdirSync(dirname(join(directory, path)), { recursive: true });
      writeFileSync(join(directory, path), "text\n");
    }
  };
  const documents = [
    "notes.md",
    "docs/agents/start-fields.json",
    "docs/brand/mark.svg",
    "docs/specifications/type-inference-accepted-record/page.md",
  ];
  write(...documents);
  const run = quick({ LATE: "1" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(
    [...run.stdout.matchAll(/^ok (.+?) [\d.]+s$/gmu)].map(([, name]) => name),
    ["diff --check", "citations", "em dashes", "doc links", "readme paths", "accepted record"],
  );
  // (the brief's start fields need its tests, which the full run runs)
  assert.match(run.stdout, /^not run test:verification: pnpm run test:verification$/mu);
  write("docs/RESOURCE-LIMITS.md");
  // (the type core's recursion check reads the limits' page; `--commit` checks a commit in a worktree of its own)
  for (const [files, here] of [
    [documents, "true"],
    [["docs/RESOURCE-LIMITS.md"], "false"],
    [["notes.md", "tools/late.mjs"], "false"],
    [["--commit", "HEAD", ...documents], "false"],
    [["--text", join(directory, "absent.md"), ...documents], "false"],
  ]) {
    const routed = quick({}, ...files);
    assert.equal(routed.status, 0, routed.stderr);
    assert.equal(routed.stdout, here, files.join(" "));
  }
  // (a document check that cannot start, here moved away while the named file narrows the move out: focused-run's)
  const docLinks = join(directory, "tools/repository-checks/doc-links.mjs");
  renameSync(docLinks, `${docLinks}.moved`);
  const moved = quick({}, "notes.md");
  assert.equal(moved.status, 0, moved.stderr);
  assert.equal(moved.stdout, "false");
});

test("--quick runs a code change's light checks before the queue: one that fails ends the run with its finding; with none, or one that cannot run, it goes on and prints nothing (Q-793)", (t) => {
  const { directory } = repository({ passing: true, changed: "tests/a.test.ts" });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // (`main`'s way on a host with focused-run, up to the hand-over)
  const script = join(runTmp, "light-quick.mjs");
  writeFileSync(
    script,
    `import { quickHere, runChecks } from ${JSON.stringify(pathToFileURL(cli).href)};\n` +
      "const here = await quickHere(process.argv.slice(2));\n" +
      'if (here?.light) await runChecks(here);\nif (process.exitCode === undefined) process.stdout.write("goes on");\n',
  );
  const quick = (...more) =>
    runSync(process.execPath, [script, "--quick", "--base", "main", ...more], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
  const readers = join(directory, "tools/check/player-readers.mjs");
  const goesOn = (...more) => {
    const { status, stdout, stderr } = quick(...more);
    assert.deepEqual([status, stdout], [0, "goes on"], stderr);
  };
  goesOn();
  writeFileSync(readers, "process.exitCode = 2;\n");
  goesOn();
  writeFileSync(join(directory, "tests/families/baseline-inputs.mjs"), "process.exitCode = 2;\n");
  writeFileSync(readers, 'console.log("no row for tests/a.test.ts");\nprocess.exitCode = 1;\n');
  goesOn("--tests", "selected");
  goesOn("--fix");
  const { status, stdout } = quick();
  assert.equal(status, 1, stdout);
  assert.match(
    stdout,
    /^FAIL player readers\n {2}no row for tests\/a\.test\.ts\ncheck-changed --quick: failed: player readers; [1-9]\d* other light checks ok, could not run here: baseline inputs; nothing queued, /u,
  );
  // (a message that only the run gives was first told by a red landing, #8887)
  mkdirSync(join(directory, "src"), { recursive: true });
  writeFileSync(join(directory, "src/late.ts"), "export const lateMessage = 1;\n");
  writeFileSync(
    join(directory, "tools/repository-checks/runtime-only-messages.mjs"),
    'console.log("lateMessage is not on the list");\nprocess.exitCode = 1;\n',
  );
  assert.match(
    quick().stdout,
    /^FAIL runtime-only messages\n {2}lateMessage is not on the list$/mu,
  );
  // (a test missing from a list was told by the queue run alone in 8 of 34 failed runs, Q-892)
  mkdirSync(join(directory, "tools/test-runner"), { recursive: true });
  writeFileSync(
    join(directory, "tools/test-runner/test-uses.test.mjs"),
    'console.log("tests/a.test.ts is unlisted");\nprocess.exitCode = 1;\n',
  );
  assert.match(quick().stdout, /^FAIL test lists\n {2}tests\/a\.test\.ts is unlisted$/mu);
});

/** Writes `text` as the program `name` in a new folder, which it gives. */
function program(name, text) {
  const folder = mkdtempSync(join(runTmp, "program-"));
  writeFileSync(join(folder, name), text);
  chmodSync(join(folder, name), 0o755);
  return folder;
}

test("--quick tells focused-run when it began, which then starts it no second time for its light checks, and keeps the time focused-run gave it (#9511)", (t) => {
  const { directory } = repository({ passing: true, changed: "tests/a.test.ts" });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const folder = program("focused-run", '#!/bin/sh\necho "began ${FOCUSED_RUN_LIGHT:-unsaid}"\n');
  const quick = (more, ...args) =>
    runSync(process.execPath, [cli, "--quick", "--base", "main", ...args], {
      cwd: directory,
      encoding: "utf8",
      env: { ...environment, ...more, FOCUSED_RUN_COMMAND: join(folder, "focused-run") },
    }).stdout;
  const before = Math.floor(Date.now() / 1000);
  for (const args of [[], ["--tests", "selected"]]) {
    const began = Number(/^began (\d+)\n$/u.exec(quick({}, ...args))?.[1]);
    assert.ok(began >= before && began <= Date.now() / 1000, `${args.join(" ")}: ${began}`);
  }
  assert.equal(quick({ FOCUSED_RUN_LIGHT: "7" }), "began 7\n");
});

/**
 * A run of `--quick` in `directory` beside a stand-in queue, whose job of the name FAILS fails, whose job named OPEN does
 * not end, and which refuses the name REFUSED: the run, `said` without its seconds, and what the queue was `asked`.
 */
function withQueue(directory) {
  const folder = program(
    "sx-job",
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\n' +
      'name() { case "$1" in job0000001) echo test:verification;; job0000003) echo quick-checks;; *) echo selected;; esac; }\n' +
      'state() { case "$(name "$1")" in "$FAILS") echo failed;; "$OPEN") echo running;; *) echo done;; esac; }\n' +
      'case "$1 $*" in\n' +
      '  submit*"--name $REFUSED "*) echo "sx-job submit: refused" >&2; exit 2;;\n' +
      "  submit*test:verification*) echo job0000001;;\n  submit*quick-checks*) echo job0000003;;\n  submit*) echo job0000002;;\n" +
      '  wait*) shift; for id; do case "$id" in job*) echo "$id  $(name "$id")  $(state "$id")  9s  its last words";; esac; done\n' +
      '    if [ -n "$OPEN" ]; then echo "sx-job wait: NOT ENDED: 1 of 2 still run"; exit 3; fi\n' +
      '    echo "sx-job wait: all 2 ended"; [ "$FAILS" = none ]; exit $?;;\n' +
      '  status*) shift; sep=; printf "["; for id; do case "$id" in job*)\n' +
      '    printf \'%s{"id":"%s","state":"%s"}\' "$sep" "$id" "$(state "$id")"; sep=,;; esac; done; echo "]";;\nesac\n',
  );
  const calls = join(folder, "calls");
  return (more, ...args) => {
    writeFileSync(calls, "");
    const run = runSync(process.execPath, [tool, "--quick", "--base", "main", ...args], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...environment,
        PATH: `${folder}:${environment.PATH}`,
        SX_JOB: "1",
        CALLS: calls,
        FAILS: "none",
        REFUSED: "none",
        TOOL_TESTS_CALLS: join(folder, "runs"),
        ...more,
      },
    });
    const said = run.stdout.replace(/ \([\d.]+ s\)\n$/u, "\n");
    return { ...run, said, asked: readFileSync(calls, "utf8").trimEnd().split("\n") };
  };
}

test("--needed queues each check --quick names as still needed and --quick itself, once, waits for all of it, and ends with what passed, failed or still runs (#9511)", (t) => {
  const { directory } = repository({ passing: true, toolTests: true, changed: "tools/x.mjs" });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const check = withQueue(directory);
  const quick = check({}).stdout.trimEnd().split("\n");
  assert.equal(
    quick.at(-2),
    "all still needed, as one background command (timeout 3300000 ms): node tools/check-changed.mjs --quick --needed --base main",
  );
  assert.match(
    quick.at(-1),
    /; STILL NEEDED for this change, not run: test:verification, tool tests \(/u,
  );

  const last = "check-changed --quick --needed:";
  const passing = check({}, "--needed");
  assert.equal(
    passing.said,
    `${last} passed: quick checks, test:verification, tool tests; FAILED: none\n`,
  );
  assert.equal(passing.status, 0, passing.stderr);
  const submits = passing.asked.filter((line) => line.startsWith("submit "));
  const job = `--owner focused-run --campaign needed-${basename(directory)} --name`;
  assert.equal(submits.length, 3, submits.join("\n"));
  for (const [name, command] of [
    ["quick-checks", 'node tools/check-changed.mjs --quick --base "$SX_MERGED_BASE"'],
    ["test:verification", "pnpm run test:verification"],
    ["selected", "node tools/test-output-filter.mjs dist/tests/runs-tool.test.js"],
  ])
    assert.ok(
      submits.some(
        (line) => line.includes(`${job} ${name} --for ready `) && line.includes(command),
      ),
      submits.join("\n"),
    );
  assert.ok(passing.asked.some((line) => /^wait job\d+ job\d+ job\d+ --max 50m$/u.test(line)));
  // (a type error, which ends a job before its command, would hide what else the quick checks find)
  assert.deepEqual(
    submits.map((line) => line.includes(" --no-typecheck ")),
    submits.map((line) => line.includes("--name quick-checks ")),
  );

  const failing = check({ FAILS: "test:verification" }, "--needed");
  assert.equal(
    failing.said,
    "job0000001  test:verification  failed  9s  its last words\n" +
      `${last} passed: tool tests, quick checks (before, on this state); FAILED: test:verification (sx-job log job0000001)\n`,
  );
  assert.equal(failing.status, 1);
  const open = check({ OPEN: "selected" }, "--needed");
  assert.match(open.said, /^sx-job wait: NOT ENDED: /mu);
  assert.match(
    open.said,
    /passed: test:verification, quick checks [^;]*; FAILED: none; NOT ENDED: tool tests \(sx-job wait job0000002\)\n$/u,
  );
  assert.equal(open.status, 3);
  const refused = check({ REFUSED: "selected" }, "--needed");
  assert.match(refused.said, /^tool tests was not queued: sx-job submit: refused$/mu);
  assert.match(
    refused.said,
    /passed: test:verification, quick checks [^;]*; FAILED: tool tests \(not queued, above\)\n$/u,
  );
  assert.equal(refused.status, 1);

  // (what plays a commit needs a pushed one, and is asked before anything is queued)
  mkdirSync(join(directory, "src"), { recursive: true });
  writeFileSync(join(directory, "src/late.ts"), "export const late = 1;\n");
  const unpushed = check({}, "--needed");
  assert.equal(unpushed.status, 2, unpushed.stdout);
  assert.match(
    unpushed.stderr,
    /nothing queued: held tests the change frees or alters need a pushed commit/u,
  );
  assert.deepEqual(unpushed.asked, [""]);
  // (their comparison passes with changes a builder must read)
  mkdirSync(join(directory, "tools/test-runner"), { recursive: true });
  writeFileSync(
    join(directory, "tools/test-runner/main-listing.mjs"),
    'console.log("other outcomes changed 1:");\n',
  );
  const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
  git("add", "-A");
  git("commit", "-q", "-m", "late");
  git("update-ref", "refs/remotes/origin/feature", "HEAD");
  const pushed = check({}, "--needed");
  assert.match(pushed.said, /^other outcomes changed 1:$/mu, pushed.stderr);
  assert.match(
    pushed.said,
    / passed: .*held tests the change frees or alters \(above\).*; FAILED: none\n$/u,
  );
  assert.equal(pushed.status, 0);
  // (a change to a module of the preview checks owes them, with the command that queues them)
  writeFileSync(join(directory, "tools/failure-artifacts.mjs"), "export {};\n");
  const { stdout } = check({});
  assert.match(
    stdout,
    new RegExp(`^not run ${PLAYER_PREVIEW}: .*node tools/player-preview-`, "mu"),
  );
  assert.match(stdout, new RegExp(`; STILL NEEDED for this change, .*${PLAYER_PREVIEW}`, "u"));
});

test("--needed queues nothing and names the pin-suite mapper when that fails (#9683)", (t) => {
  const { directory } = repository({
    core: "added",
    passing: true,
    mapper: 'console.error("no merge-base"); process.exitCode = 2;\n',
  });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // (pushed, so that nothing else keeps the queue from being asked)
  runSync("git", ["update-ref", "refs/remotes/origin/feature", "HEAD"], { cwd: directory });
  const { status, stdout, stderr, asked } = withQueue(directory)({}, "--needed");
  assert.equal(status, 2, stdout + stderr);
  assert.match(
    stdout,
    /^FAIL pin suites \(could not run: exit 2\)\n(?: {2}.*\n)* {2}no merge-base$/mu,
  );
  assert.match(stderr, /nothing queued: pin suites failed \(above\)$/mu);
  assert.match(stdout, /, failed: pin suites/u);
  assert.deepEqual(asked, [""]);
});

test("--needed counts --quick as passed only where the whole of it passed on the same files and base, and else runs it (#9597)", (t) => {
  const { directory } = repository({ passing: true, toolTests: true, changed: "tools/x.mjs" });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const check = withQueue(directory);
  const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
  const write = (text) => writeFileSync(join(directory, "tools/x.mjs"), text);
  // (a run on the queue that ends as STATUS says, a file saved during it where SAVED names one)
  const folder = program(
    "focused-run",
    '#!/bin/sh\nif [ -n "$SAVED" ]; then echo "export {};" > "$SAVED"; fi\nexit $STATUS\n',
  );
  const quick = (more, ...args) => {
    const run = runSync(process.execPath, [cli, "--quick", "--base", "main", ...args], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...environment,
        STATUS: "0",
        ...more,
        FOCUSED_RUN_COMMAND: join(folder, "focused-run"),
      },
    });
    assert.equal(run.status, Number(more.STATUS ?? 0), run.stdout + run.stderr);
  };
  const counted = () => {
    const { status, said, asked } = check({ FAILS: "quick-checks" }, "--needed");
    const ran = asked.some((line) => line.includes("--name quick-checks "));
    const verdict = ran
      ? /; FAILED: quick checks \(sx-job log job0000003\)\n$/u
      : /, quick checks \(before, on this state\); FAILED: none\n$/u;
    assert.match(said, verdict);
    assert.equal(status, ran ? 1 : 0);
    return !ran;
  };
  assert.equal(counted(), false, "never run");
  for (const STATUS of ["1", "3"]) {
    quick({ STATUS });
    assert.equal(counted(), false, `exit ${STATUS}`);
  }
  quick({}, "tools/x.mjs");
  assert.equal(counted(), false, "named files");
  quick({ SAVED: "tools/during.mjs" });
  assert.equal(counted(), false, "a file saved during the run");
  quick({});
  assert.equal(counted(), true);
  write("export const changed = 2;\n");
  assert.equal(counted(), false, "a changed file");
  write("export const changed = 1;\n");
  assert.equal(counted(), true, "the same files again");
  git("add", "-A");
  git("commit", "-q", "-m", "more");
  assert.equal(counted(), true, "the same files, committed");
  git("branch", "-f", "main", "HEAD~1");
  assert.equal(counted(), false, "another base");
});

test("check-changed runs the pin-suite rules for a change to a family or any test module, in both modes, and skips them for one to neither (#5602)", () => {
  for (const [changed, runs, full] of [
    ["tests/helpers/type-core/families/output-bound.ts", true, true],
    ["tools/repository-checks/pin-suites.test.mjs", true, false],
    // (a module the mapper finds the suite's test files through)
    ["tools/test-runner/test-shards.mjs", true, true],
    ["docs/a.md", false, false],
  ]) {
    const { directory } = repository({ passing: true, changed });
    // (a failing stand-in for the rules, on main as well, so that only `changed` selects them)
    const git = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
    git("switch", "-q", "main");
    writeFileSync(
      join(directory, "tools/repository-checks/pin-suites.test.mjs"),
      'console.log("an object spread in a family");\nprocess.exitCode = 1;\n',
    );
    git("add", ".");
    git("commit", "-q", "-m", "rules");
    git("switch", "-q", "feature");
    git("merge", "-q", "--no-edit", "main");
    if (changed.endsWith(".mjs")) {
      writeFileSync(
        join(directory, changed),
        'console.log("an object spread in a family");\nprocess.exitCode = 1;\n// changed\n',
      );
      git("commit", "-qam", "change the rules");
    }
    const check = (...args) =>
      runSync(process.execPath, [tool, ...args, "--base", "main"], {
        cwd: directory,
        encoding: "utf8",
        env: environment,
      });
    try {
      const quick = check("--quick");
      if (runs) {
        assert.equal(quick.status, 1, `${changed}: ${quick.stdout}${quick.stderr}`);
        assert.match(
          quick.stdout,
          /^FAIL pin-suite rules\n {2}an object spread in a family$/mu,
          changed,
        );
        if (full) {
          const result = check();
          assert.equal(result.status, 1, `${changed}: ${result.stdout}${result.stderr}`);
          assert.match(result.stdout, /^--- pin-suite rules ---\nan object spread in a family$/mu);
        }
      } else {
        assert.equal(quick.status, 0, `${changed}: ${quick.stdout}${quick.stderr}`);
        assert.match(
          quick.stdout,
          /^skipped pin-suite rules \(no file the pin-suite rules read changed\)$/mu,
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});
