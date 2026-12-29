import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { OXLINT_OPTIONS, repositoryRoot } from "./files.mjs";

// (the runner runs here, on the LXC too: `throughFocusedRun`)
process.env.FOCUSED_RUN_INSIDE = "1";

const runner = fileURLToPath(new URL("./run.mjs", import.meta.url));

test("the lint runner refuses an argument, before linting anything, and names oxlint's command for files", () => {
  for (const argument of ["tools/oxlint/run.mjs", "--fix"]) {
    const result = spawnSync(process.execPath, [runner, argument], {
      cwd: repositoryRoot,
      encoding: "utf8",
      // a refusal that linted first would take minutes
      timeout: 30_000,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(
      result.stderr,
      "oxlint/run.mjs takes no arguments: it lints the whole repository, its own checks and then oxlint over every file, " +
        "as `pnpm run lint` does, which takes minutes.\n" +
        `oxlint alone on named files, without the repository's own checks: node node_modules/oxlint/bin/oxlint ${OXLINT_OPTIONS.join(" ")} <files>\n`,
    );
  }
});

const LAST = "the other own checks did not run (pnpm run lint, check-changed)";

test("a type-core check's module run by itself checks nothing, so it exits 2 and names the command that runs it (#6076)", () => {
  const folder = fileURLToPath(new URL("./type-core/", import.meta.url));
  const modules = readdirSync(folder).filter(
    (file) => /^check-.+\.mjs$/.test(file) && !/\.(test|fixture)\.mjs$/.test(file),
  );
  assert.ok(modules.length > 0, "the type core's checks are found");
  for (const module of modules) {
    const name = module.slice("check-".length, -".mjs".length);
    const result = spawnSync(process.execPath, [join(folder, module)], {
      cwd: repositoryRoot,
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(result.status, 2, `${name}: ${result.stderr}`);
    assert.equal(result.stdout, "", name);
    assert.match(
      result.stderr,
      new RegExp(`^[^\\n]*node tools/oxlint/run\\.mjs --type-core ${name}\\n$`),
    );
  }
});
const ONE_FILE = "oxlint and the own checks of comments only (evidence, forecasts, declarations)";

test("--files lints named files only, a comment that forecasts or names nothing declared refused too, and says so on its last line, clean or failing, naming the type core's checks for a file of the core; no file, a missing or an uncovered one cannot run (#2583, #6862)", (t) => {
  const lint = (cwd, ...files) =>
    spawnSync(process.execPath, ["tools/oxlint/run.mjs", "--files", ...files], {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
    });
  const clean = lint(
    repositoryRoot,
    "tools/oxlint/files.mjs",
    "src/type-inference/core/sharing.ts",
  );
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.equal(
    clean.stdout.trimEnd().split("\n").at(-1),
    `lint --files: 2 named files, ${ONE_FILE}; ${LAST}; the type core's: node tools/oxlint/run.mjs --type-core charged-iteration message-words obligation-inventory recursion retained-state site-keys written-constants`,
  );
  for (const [files, message] of [
    [[], "names no file"],
    [["tools/oxlint/no-such-file.mjs"], "tools/oxlint/no-such-file.mjs does not exist"],
    [["README-FIRST.md"], "README-FIRST.md is outside what the lint covers"],
  ]) {
    const refused = lint(repositoryRoot, ...files);
    assert.equal(refused.status, 2, message);
    assert.equal(refused.stdout, "", message);
    assert.match(refused.stderr, new RegExp(message.replaceAll(".", "\\."), "u"));
  }
  // a failing file, in a copy of what the runner reads, so no other lint of this tree sees it
  const copy = mkdtempSync(join(tmpdir(), "oxlint-run-files-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  for (const file of [".oxlintrc.json", "tsconfig.json", "package.json"])
    cpSync(join(repositoryRoot, file), join(copy, file));
  cpSync(join(repositoryRoot, "tools"), join(copy, "tools"), { recursive: true });
  symlinkSync(join(repositoryRoot, "node_modules"), join(copy, "node_modules"));
  // (the citations' check asks Git for the record's pages)
  spawnSync("git", ["init", "-q"], { cwd: copy });
  writeFileSync(join(copy, "tools/probe.mjs"), "debugger;\n");
  const failing = lint(copy, "tools/probe.mjs");
  assert.notEqual(failing.status, 0, failing.stdout + failing.stderr);
  assert.notEqual(failing.status, 2, failing.stdout + failing.stderr);
  assert.match(failing.stdout + failing.stderr, /no-debugger/u);
  assert.equal(
    failing.stdout.trimEnd().split("\n").at(-1),
    `lint --files: 1 named files, ${ONE_FILE}; ${LAST}`,
  );
  // (a rule that needs Node's types, which the whole lint has from the files beside this one)
  writeFileSync(
    join(copy, "tools/server.mjs"),
    'import { createServer } from "node:http";\n\ncreateServer(async () => {\n  await 1;\n});\n',
  );
  assert.match(lint(copy, "tools/server.mjs").stdout, /no-misused-promises/u);
  // a forecast comment, which only the comment forecasts' rules refuse (check-changed --quick's oxlint line)
  writeFileSync(
    join(copy, "tools/forecast.mjs"),
    "// Kept until #1234 lands.\nexport const kept = 1;\n",
  );
  const forecast = lint(copy, "tools/forecast.mjs");
  assert.equal(forecast.status, 1, forecast.stdout + forecast.stderr);
  assert.match(
    forecast.stderr,
    /^tools\/forecast\.mjs:1:1: a comment forecasts later work \("until #1234", form "until #N"\)/mu,
  );
  // a comment that names nothing declared, which only the queue's run told (#9240); a name another file declares passes
  const nowhere = ["nowhere", "Declared"].join("");
  writeFileSync(
    join(copy, "tools/named.mjs"),
    `// Reads \`${nowhere}\`, as \`checkedFiles\` does.\nexport const named = 1;\n`,
  );
  const undeclared = lint(copy, "tools/named.mjs");
  assert.equal(undeclared.status, 1, undeclared.stdout + undeclared.stderr);
  assert.equal(
    undeclared.stderr,
    `tools/named.mjs:1:1: \`${nowhere}\` names nothing the repository declares or reads\n`,
  );
  // a citation counted against the lint's list, which only the merge checklist found (#8909)
  writeFileSync(
    join(copy, "tools/cited.mjs"),
    '// A `NO TABLE` row has none.\nexport const row = "NO TABLE";\n',
  );
  assert.match(
    lint(copy, "tools/cited.mjs").stderr,
    /^tools\/cited\.mjs:1:1: "other TABLE" occurs 1 times in comments, more than the 0 /mu,
  );
});

test("--checks prints every finding of a check that finds 200,000 and exits 1, listing no lint files for it", () => {
  const folder = mkdtempSync(join(tmpdir(), "lint-runner-"));
  try {
    const at = join(folder, "oxlint");
    cpSync(runner, join(at, "run.mjs"));
    cpSync(
      join(repositoryRoot, "tools/test-runner/focused-run-route.mjs"),
      join(folder, "test-runner/focused-run-route.mjs"),
    );
    // (stand-ins: the lint's file list refuses to be read; the declarations check finds one per line of a file)
    writeFileSync(
      join(at, "files.mjs"),
      'export const lintFiles = () => { throw new Error("listed"); };\nexport const OXLINT_OPTIONS = [];\nexport const repositoryRoot = ".";\n',
    );
    mkdirSync(join(at, "comments"));
    writeFileSync(
      join(at, "comments", "check-comment-declarations.mjs"),
      'export const checkCommentDeclarations = () => Array.from({ length: 200_000 }, (_, at) => ({ fileName: "a.ts", line: at + 1, column: 1, message: "m" }));\n',
    );
    const result = spawnSync(
      process.execPath,
      [join(at, "run.mjs"), "--checks", "comment-declarations"],
      { encoding: "utf8", maxBuffer: 1 << 26, timeout: 30_000 },
    );
    assert.equal(result.status, 1, result.stderr.slice(-500));
    const lines = result.stderr.trimEnd().split("\n");
    assert.equal(lines.length, 200_001);
    assert.equal(lines.at(-1), "lint --checks: 200000 findings of comment-declarations");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
