// What check-changed's tests share: `isolateGit()`, the fixture repository, the tool's paths, and a temporary folder
// of the run's own (`TMPDIR`), removed when the process exits.
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isolateGit } from "./fixture-git.mjs";
import { awaitFile, runSync } from "./runner-test-support.mjs";
import { CORE_INVENTORY_TESTS } from "./test-runner/core-inventory-tests.mjs";
import { costlyTestSeconds, otherTestSeconds } from "./test-runner/costly-test-files.mjs";
import { queuedLine } from "./test-runner/focused-run-route.mjs";
import { COMPARING_TESTS, SOURCE_READER_TESTS } from "./test-runner/source-reader-tests.mjs";

isolateGit();

/**
 * A repository with a base branch `main` and a branch `feature` off it, each changing `a.mjs` as `edit` says. `core` also
 * changes a file of the type core on `feature` ("added", or "deleted" or "renamed" out of the core, the file being on
 * `main` for those), and `changed` adds that path on `feature`; `mapper` is code the stand-in pin-suite mapper runs after
 * its line. `passing` leaves `a.mjs` as it was and gives every other check a stand-in that passes.
 */
export function repository({
  conflict = false,
  slowOxlint = false,
  core = false,
  changed = null,
  mapper = "",
  // (the stand-in for the mapper's test, which holds the families' rules)
  pinRules = "\n",
  passing = false,
  // (the stand-in knip's code)
  knip = "\n",
  // (an install of its own, for a test that changes it; else node_modules links one the run's repositories share)
  ownInstall = false,
  toolTests = false,
  // (the list and each test file it names, the first naming a `tools/` path: the tool tests select it too)
  coreInventories = false,
  // (the source-reader tests' list and each test file it names)
  sourceReaders = false,
  // (the frozen subset's list, a subset list naming one test file, that file, the instrument's test and its preload)
  frozenSubset = false,
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), "check-changed-repo-"));
  const run = (...args) => runSync("git", args, { cwd: directory, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  run("init", "-q", "-b", "main");
  write("a.mjs", "export const a = 1;\n");
  standInInstall(directory, { passing, knip, toolTests, ownInstall });
  // (the checks the merge runs: oxlint, when asked, marks its start in the file OXLINT_READY names and waits, so a
  // signal meets a running check)
  write(
    "tools/oxlint/run.mjs",
    slowOxlint
      ? 'import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.OXLINT_READY, "");\n' +
          `${awaitFile("release-oxlint", "the test to release oxlint")}\n`
      : "\n",
  );
  write("tools/oxlint/comments/check-comment-limits.mjs", "\n");
  write("tools/oxlint/comments/check-comment-forecasts.mjs", "\n");
  write("tests/families/baseline-inputs.mjs", "\n");
  write("tools/check/player-readers.mjs", "\n");
  // (a stand-in for the pin-suite mapper that says how it was asked)
  write(
    "tools/repository-checks/pin-suites.mjs",
    `console.log(\`listed for \${process.argv.slice(2).join(" ")}\`);\n${mapper}`,
  );
  // (a stand-in for the mapper's test, which holds the families' rules)
  write("tools/repository-checks/pin-suites.test.mjs", pinRules);
  if (core === "deleted" || core === "renamed")
    write("src/type-inference/core/answers.ts", "export const answers = 1;\n");
  if (passing) {
    for (const path of [
      "tools/repository-checks/doc-links.mjs",
      "tools/accepted-record/pointers.mjs",
      "tools/repository-checks/readme-paths.mjs",
      "tools/repository-checks/runtime-only-messages.mjs",
      "tools/repository-checks/tools-readme.mjs",
    ])
      write(path, "\n");
    // (`--quick`'s em-dash and workflows checks, the real ones: they import nothing of the repository)
    for (const check of ["em-dashes.mjs", "workflows.mjs"])
      copyFileSync(
        fileURLToPath(new URL(`./repository-checks/${check}`, import.meta.url)),
        join(directory, "tools/repository-checks", check),
      );
    // (a stand-in for the import check that records each call's arguments, in the file a test names)
    write(
      "tools/repository-checks/imports.mjs",
      'import { appendFileSync } from "node:fs";\nif (process.env.IMPORTS_CALLS) appendFileSync(process.env.IMPORTS_CALLS, `${JSON.stringify(process.argv.slice(2))}\\n`);\n',
    );
  }
  if (toolTests) {
    // (two suite tests, one naming a `tools/` path, a helper naming one, a test of the families runner, and a stand-in
    // build and test filter that record their runs, the filter's arguments too, in the file `TOOL_TESTS_CALLS` names,
    // and a frozen run as such, and print each file's count, but UNCOUNTED's, with the exit FILTER_STATUS; the TypeScript build alone exits BUILD_STATUS, unrecorded)
    write("tests/runs-tool.test.ts", 'const tool = new URL("../tools/x.mjs", import.meta.url);\n');
    write("tests/families-runner/run.test.ts", "\n");
    write("tests/imports-tool.test.ts", 'import { a } from "../tools/a.mjs";\n');
    write("tests/helpers/names-tool.ts", 'export const tool = "tools/x.mjs";\n');
    write(
      "tools/test-output-filter.mjs",
      'import { appendFileSync } from "node:fs";\nconst frozen = process.env.RETAINED_FREEZE === "all" ? " frozen" : "";\n' +
        "appendFileSync(process.env.TOOL_TESTS_CALLS, `${JSON.stringify(process.argv.slice(2))}${frozen}\\n`);\n" +
        "for (const file of process.argv.slice(2)) if (file !== process.env.UNCOUNTED) console.log(`ℹ ${file}: 1 passed`);\n" +
        'process.exitCode = Number(process.env.FILTER_STATUS ?? "0");\n' +
        'if (frozen) process.exitCode = Number(process.env.FROZEN_STATUS ?? "0");\n',
    );
    write(
      "tools/build-typescript.mjs",
      'process.exitCode = Number(process.env.BUILD_STATUS ?? "0");\n',
    );
  }
  if (coreInventories) {
    Object.keys(CORE_INVENTORY_TESTS).forEach((name, i) =>
      write(`tests/${name}`, i === 0 ? 'const tool = "tools/x.mjs";\n' : "\n"),
    );
    write(
      "tools/test-runner/core-inventory-tests.mjs",
      readFileSync(new URL("./test-runner/core-inventory-tests.mjs", import.meta.url), "utf8"),
    );
  }
  if (sourceReaders) {
    for (const name of Object.keys({ ...SOURCE_READER_TESTS, ...COMPARING_TESTS }))
      write(`tests/${name}`, "\n");
    write(
      "tools/test-runner/source-reader-tests.mjs",
      readFileSync(new URL("./test-runner/source-reader-tests.mjs", import.meta.url), "utf8"),
    );
  }
  if (frozenSubset) {
    write(
      "tests/helpers/retained-subset.ts",
      'export const FROZEN_IN_CI = new Map([["type-core-a.test", "1 first"]]);\n',
    );
    write("tests/type-core/x/type-core-a.test.ts", "\n");
    write("tests/type-core/retained-instrument.test.ts", "\n");
    write(
      "tests/helpers/retained-instrument-preload.ts",
      'import "./retained-subset.js";\nimport "./retained-instrument.js";\n',
    );
    write(
      "tools/test-runner/frozen-subset-tests.mjs",
      readFileSync(new URL("./test-runner/frozen-subset-tests.mjs", import.meta.url), "utf8"),
    );
  }
  run("add", ".");
  run("commit", "-q", "-m", "base");
  run("switch", "-q", "-c", "feature");
  if (!passing) write("a.mjs", "export const a = 2;\n");
  if (core === "added") write("src/type-inference/core/answers.ts", "export const answers = 1;\n");
  if (changed !== null) write(changed, "export const changed = 1;\n");
  if (core === "deleted") rmSync(join(directory, "src/type-inference/core/answers.ts"));
  if (core === "renamed")
    run("mv", "src/type-inference/core/answers.ts", "src/type-inference/answers.ts");
  run("add", "-A");
  run("commit", "-q", "-m", "feature");
  if (conflict) {
    run("switch", "-q", "main");
    write("a.mjs", "export const a = 3;\n");
    run("commit", "-q", "-am", "main");
    run("switch", "-q", "feature");
  }
  return { directory, worktrees: () => run("worktree", "list").stdout.trim().split("\n").length };
}

/**
 * Writes in `directory` a `package.json` of stand-in tools, its pnpm settings and a `.gitignore` of the install, and
 * gives it the install: its own (`ownInstall`), or a link to the one the run's fixtures of these options share, with
 * its `pnpm-lock.yaml`. `passing` adds stand-ins that pass for the type check, knip (its code `knip`) and the design
 * lint, and package scripts that pass for the project checks; `toolTests` a stand-in build that records its runs.
 */
export function standInInstall(
  directory,
  { passing = false, knip = "\n", toolTests = false, ownInstall = false } = {},
) {
  const write = (path, text) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  // (its node_modules: pnpm's offline install, with a store of its own, of stand-ins at the version package.json pins,
  // which the tool compares Prettier's with; a stand-in test:lint, which every change but documentation runs, passes;
  // the stand-in tsc waits for a file `release-tsc` when HOLD_TSC is set)
  const standIns = {
    // (a run under `EVENTS` records each rewrite there)
    prettier: [
      "bin/prettier.cjs",
      'if (process.env.EVENTS && process.argv.includes("--write")) require("node:fs").appendFileSync(process.env.EVENTS, "prettier --write\\n");\n',
    ],
    ...(passing
      ? {
          knip: ["bin/knip.js", knip],
          eslint: ["bin/eslint.js", "\n"],
          typescript: [
            "bin/tsc.js",
            `if (process.env.HOLD_TSC) ${awaitFile("release-tsc", "the test to release tsc")}\n`,
          ],
        }
      : {}),
  };
  for (const [name, [bin, code]] of Object.entries(standIns)) {
    const command = name === "typescript" ? "tsc" : name;
    write(
      `stand-ins/${name}/package.json`,
      JSON.stringify({ name, version: "0.0.0", bin: { [command]: bin } }),
    );
    write(`stand-ins/${name}/${bin}`, code);
  }
  write(
    "package.json",
    JSON.stringify({
      devDependencies: Object.fromEntries(Object.keys(standIns).map((name) => [name, "0.0.0"])),
      ...(passing || toolTests
        ? {
            scripts: {
              ...(passing
                ? Object.fromEntries(
                    ["test:lint", "test:families", "typecheck:player", "test:lint:design"].map(
                      (name) => [name, "node -e 0"],
                    ),
                  )
                : {}),
              ...(toolTests
                ? {
                    "build:focused": `node -e "require('fs').appendFileSync(process.env.TOOL_TESTS_CALLS, 'build\\n')"`,
                  }
                : {}),
            },
          }
        : {}),
    }),
  );
  write(
    "pnpm-workspace.yaml",
    "nodeLinker: isolated\npublicHoistPattern: []\nenableGlobalVirtualStore: true\nverifyDepsBeforeRun: error\n" +
      "storeDir: .pnpm-store\n" +
      `overrides:\n${Object.keys(standIns)
        .map((name) => `  ${name}: file:stand-ins/${name}\n`)
        .join("")}`,
  );
  write(".gitignore", "node_modules\n.pnpm-store/\n");
  const inputs = ["package.json", "pnpm-workspace.yaml", "stand-ins"];
  const key = JSON.stringify([passing, knip, toolTests]);
  if (ownInstall) install(directory);
  else {
    if (!installs.has(key)) {
      const shared = mkdtempSync(join(runTmp, "install-"));
      for (const input of inputs)
        cpSync(join(directory, input), join(shared, input), { recursive: true });
      install(shared);
      installs.set(key, shared);
    }
    copyFileSync(join(installs.get(key), "pnpm-lock.yaml"), join(directory, "pnpm-lock.yaml"));
    symlinkSync(join(installs.get(key), "node_modules"), join(directory, "node_modules"));
  }
}

/** pnpm's offline install in `root`. */
function install(root) {
  const result = runSync("pnpm", ["install", "--offline"], {
    cwd: root,
    encoding: "utf8",
    env: environment,
  });
  if (result.status !== 0) throw new Error(`pnpm install: ${result.stdout}${result.stderr}`);
}

/** The run's shared installs, by the stand-ins they hold. */
const installs = new Map();

/** check-changed's command line, which routes a run by its host first (`focused-run-route.mjs`). */
export const cli = fileURLToPath(new URL("./check-changed.mjs", import.meta.url));
// Each run gets a temporary folder of its own (`TMPDIR`), so other runs of the tool on this machine cannot change what
// is left in it. (Without `agent-prettier` on `PATH`, so the stand-in Prettier runs wherever the test does.)
export const runTmp = mkdtempSync(join(tmpdir(), "check-changed-test-"));
process.on("exit", () => rmSync(runTmp, { recursive: true, force: true }));
/** A script that runs check-changed's checks as `cli` does where its route keeps them here, on any host (`runChecks`). */
export const tool = join(runTmp, "check-changed-checks.mjs");
writeFileSync(
  tool,
  `import { runChecks } from ${JSON.stringify(pathToFileURL(cli).href)};\nawait runChecks();\n`,
);
// (pnpm on it through a folder of its own, wherever it is installed)
const pnpm = (process.env.PATH ?? "")
  .split(delimiter)
  .map((folder) => join(folder, "pnpm"))
  .find((file) => existsSync(file));
mkdirSync(join(runTmp, "pnpm-bin"));
if (pnpm !== undefined) symlinkSync(pnpm, join(runTmp, "pnpm-bin", "pnpm"));
// (without the queue's memory marker, `SX_MEM_BOUND`: a fixture's run does not answer for the job running these tests)
const { SX_MEM_BOUND: _marker, ...outside } = process.env;
export const environment = {
  ...outside,
  TMPDIR: runTmp,
  PATH: `${join(runTmp, "pnpm-bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
};
export const leftovers = () =>
  readdirSync(runTmp).filter((name) => name.startsWith("check-changed-merged-"));

/** The command check-changed prints for the compiled test `files` of the fixture at `directory`, as this host runs it. */
export function compiledCommand(directory, files, variables = "") {
  const tests = [`${variables}node tools/test-output-filter.mjs`, ...files].join(" ");
  const onto = runSync("git", ["rev-parse", "main"], { cwd: directory, encoding: "utf8" });
  const queued = queuedLine(tests, onto.stdout.trim(), environment, undefined, {
    mergedWith: "main",
  });
  return queued === tests ? `pnpm run --silent build:focused && ${tests}` : queued;
}

/** The command of `run(option, base)` over the compiled tests `files` as check-changed prints it: in parts of 600 listed s. */
export function partsCommand(directory, files, name, option, run) {
  const base = runSync("git", ["rev-parse", "main"], { cwd: directory, encoding: "utf8" });
  const onto = base.stdout.trim();
  const seconds = files.reduce(
    (sum, file) => sum + (costlyTestSeconds[file.slice("dist/tests/".length)] ?? otherTestSeconds),
    0,
  );
  const parts = Math.ceil(seconds / 600);
  const command = run(onto);
  const line = parts > 1 ? `${command} ${option}` : command;
  const queued = queuedLine(line, onto, environment, undefined, {
    name,
    parts,
    mergedWith: "main",
  });
  return queued === line ? `pnpm run --silent build:focused && ${command}` : queued;
}

/** What `--quick` prints of more than 20 compiled tests, the sorted `files`: `--tests key`. */
export function longTestList(directory, key, files) {
  const run = (onto) => `node tools/check-changed.mjs --quick --tests ${key} --base ${onto}`;
  return `(${files.length} files): ${partsCommand(directory, files, `quick-${key}`, "--part {i1}/{n}", run)}`;
}
