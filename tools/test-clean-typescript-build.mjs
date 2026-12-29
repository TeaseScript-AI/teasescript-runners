import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";

const repositoryRoot = process.cwd();
const fixtureRoot = mkdtempSync(resolve(tmpdir(), "clean-typescript-build-"));
const sourceBeforeRename = resolve(fixtureRoot, "tests/obsolete.test.ts");
const sourceAfterRename = resolve(fixtureRoot, "tests/renamed.test.ts");
const outputBeforeRename = resolve(fixtureRoot, "dist/tests/obsolete.test.js");
const outputAfterRename = resolve(fixtureRoot, "dist/tests/renamed.test.js");
const unchangedOutput = resolve(fixtureRoot, "dist/tests/required.test.js");
const playerArtifact = resolve(fixtureRoot, "dist/player-app/required.txt");
const playerTestModulesArtifact = resolve(fixtureRoot, "dist/player-test-modules/required.txt");

const repositoryPackage = JSON.parse(readFileSync(resolve(repositoryRoot, "package.json"), "utf8"));

function buildTypeScript() {
  const env = {
    ...process.env,
    PATH: `${resolve(repositoryRoot, "node_modules/.bin")}${delimiter}${process.env.PATH ?? ""}`,
  };
  delete env.CI;
  delete env.SX_JOB;
  const result = spawnSync("pnpm", ["run", "build:typescript"], {
    cwd: fixtureRoot,
    encoding: "utf8",
    env,
    shell: process.platform === "win32",
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
}

try {
  mkdirSync(resolve(fixtureRoot, ".git"));
  mkdirSync(resolve(fixtureRoot, "tools/test-runner"), { recursive: true });
  mkdirSync(resolve(fixtureRoot, "tests"));
  mkdirSync(resolve(fixtureRoot, "dist/player-app"), { recursive: true });
  mkdirSync(resolve(fixtureRoot, "dist/player-test-modules"), { recursive: true });
  for (const tool of [
    "build-typescript.mjs",
    "clean-compiled-tests.mjs",
    "test-runner/stale-compiled-tests.mjs",
  ]) {
    cpSync(resolve(repositoryRoot, "tools", tool), resolve(fixtureRoot, "tools", tool));
  }
  writeFileSync(
    resolve(fixtureRoot, "package.json"),
    `${JSON.stringify({
      private: true,
      scripts: { "build:typescript": repositoryPackage.scripts["build:typescript"] },
      type: "module",
    })}\n`,
  );
  writeFileSync(
    resolve(fixtureRoot, "tsconfig.json"),
    `${JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        moduleResolution: "NodeNext",
        outDir: "dist",
        rootDir: ".",
      },
      include: ["tests/**/*.ts"],
    })}\n`,
  );
  writeFileSync(resolve(fixtureRoot, "tests/required.test.ts"), "export {};\n");
  // (one test, as a focused run fails a file that runs none; node:test by a name typed as any, as the fixture has no
  // Node types)
  writeFileSync(
    sourceBeforeRename,
    'const runner: string = "node:test";\nvoid import(runner).then(({ test }) => test("focused", () => {}));\n',
  );
  writeFileSync(playerArtifact, "required Playroom artifact\n");
  writeFileSync(playerTestModulesArtifact, "required Playroom test modules artifact\n");

  buildTypeScript();
  assert.equal(existsSync(outputBeforeRename), true);
  const focusedResult = spawnSync(
    process.execPath,
    [resolve(repositoryRoot, "tools/test-output-filter.mjs"), outputBeforeRename],
    { cwd: fixtureRoot, encoding: "utf8" },
  );
  assert.equal(focusedResult.status, 0, `${focusedResult.stdout}${focusedResult.stderr}`);

  const unchangedTime = new Date("2000-01-01T00:00:00Z");
  utimesSync(unchangedOutput, unchangedTime, unchangedTime);
  renameSync(sourceBeforeRename, sourceAfterRename);
  buildTypeScript();
  assert.equal(existsSync(outputBeforeRename), false);
  assert.equal(existsSync(outputAfterRename), true);
  assert.equal(statSync(unchangedOutput).mtimeMs, unchangedTime.getTime());

  assert.equal(existsSync(playerArtifact), true);
  assert.equal(existsSync(playerTestModulesArtifact), true);

  // An output edited by hand after the build, as a planted mutant, is written again.
  const built = readFileSync(unchangedOutput, "utf8");
  writeFileSync(unchangedOutput, `${built}throw new Error("planted");\n`);
  const later = new Date(
    statSync(resolve(fixtureRoot, "dist/typescript.tsbuildinfo")).mtimeMs + 1000,
  );
  utimesSync(unchangedOutput, later, later);
  buildTypeScript();
  assert.equal(readFileSync(unchangedOutput, "utf8"), built);
} finally {
  rmSync(fixtureRoot, { force: true, recursive: true });
}
