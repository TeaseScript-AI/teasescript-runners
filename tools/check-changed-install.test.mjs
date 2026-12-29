// check-changed's install guard (`tools/pnpm-install.mjs`) before and after its checks, and its refusal to run as a
// lone copy.
import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runSync } from "./runner-test-support.mjs";
import { environment, repository, tool } from "./check-changed-test-support.mjs";

/** The start of check-changed's refusal of a node_modules that is not pnpm's install of pnpm-lock.yaml. */
const REFUSAL = "check-changed: node_modules is not pnpm's install of pnpm-lock.yaml: ";

test("without node_modules it runs no check, says why and how to install, and exits 2", () => {
  const { directory } = repository({ passing: true });
  try {
    rmSync(join(directory, "node_modules"), { recursive: true });
    const result = runSync(process.execPath, [tool, "--base", "main"], {
      cwd: directory,
      encoding: "utf8",
      env: environment,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "check-changed: ran: none; failed: none; not run: every check\n");
    assert.match(
      result.stderr,
      /^check-changed: node_modules is not pnpm's install of pnpm-lock\.yaml: there is no node_modules folder .*: run `install-worktree` .* else `pnpm install --frozen-lockfile`\. /u,
    );
    assert.equal(existsSync(join(directory, "node_modules")), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("run as a lone copy outside its checkout, it says it needs its checkout in one line and exits 2 (#2366)", () => {
  const folder = mkdtempSync(join(tmpdir(), "check-changed-alone-"));
  try {
    const copy = join(folder, "check-changed.mjs");
    writeFileSync(copy, readFileSync(new URL("./check-changed.mjs", import.meta.url)));
    const result = runSync(process.execPath, [copy], { cwd: folder, encoding: "utf8" });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.split("\n").length, 2, result.stderr);
    assert.match(
      result.stderr,
      /^check-changed: run it from its checkout, whose tools\/ holds the modules it imports \(Cannot find (?:module|package) /u,
    );
    assert.ok(
      result.stderr.endsWith(
        "); on a branch that predates it, run main's from your worktree: " +
          "node /opt/teasescript-agents/teasescript-main/current/tools/check-changed.mjs\n",
      ),
      result.stderr,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("with a node_modules that is not pnpm's install of the lock it runs no check, plain or merged, says what differs, and exits 2 (#2087)", () => {
  for (const merged of [false, true]) {
    const { directory } = repository({ passing: true, ownInstall: true });
    try {
      rmSync(join(directory, "node_modules/.pnpm/lock.yaml"));
      const result = runSync(
        process.execPath,
        [tool, ...(merged ? ["--merged"] : []), "--base", "main"],
        { cwd: directory, encoding: "utf8", env: environment },
      );
      const at = merged ? "merged" : "plain";
      assert.equal(result.status, 2, at);
      assert.doesNotMatch(result.stdout, /PASS|FAIL/u, at);
      assert.ok(result.stderr.startsWith(REFUSAL), `${at}: ${result.stderr}`);
      assert.ok(
        result.stderr.includes("node_modules/.pnpm/lock.yaml, is missing"),
        `${at}: ${result.stderr}`,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("an install that changes while the checks run voids their verdicts: exit 2, before the last line (#2087)", () => {
  // (the stand-in knip, a check, removes pnpm's record of the installed graph)
  const { directory } = repository({
    passing: true,
    knip: 'import { rmSync } from "node:fs";\nrmSync("node_modules/.pnpm/lock.yaml");\n',
    ownInstall: true,
  });
  try {
    // (stdout and stderr on one file, so their order is the order of the writes)
    const log = join(tmpdir(), `${directory.split("/").at(-1)}.log`);
    const descriptor = openSync(log, "w");
    const result = runSync(process.execPath, [tool, "--base", "main"], {
      cwd: directory,
      env: environment,
      stdio: ["ignore", descriptor, descriptor],
    });
    closeSync(descriptor);
    const output = readFileSync(log, "utf8");
    rmSync(log);
    assert.equal(result.status, 2, output);
    assert.match(output, /^PASS {2}knip /mu);
    // the refusal, then the last line, last (#2106)
    const [, after] = output.split(
      "check-changed: node_modules changed while the checks ran, so their verdicts do not count: " +
        "node_modules is not pnpm's install of pnpm-lock.yaml: pnpm's record of the installed graph, " +
        "node_modules/.pnpm/lock.yaml, is missing. ",
    );
    assert.ok(after !== undefined, output);
    assert.match(
      after,
      /^[^\n]*\n\ncheck-changed: ran: [^\n]*; failed: none; not run: [^\n]*the compiled test suite \(CI runs it only at the landing\)\n$/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
