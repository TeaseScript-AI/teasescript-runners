import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { gitIsolated } from "../fixture-git.mjs";
import { hasRoundsLine, ownFiles, ROUNDS_MISSING, roundsOverLimit } from "./rounds-line.mjs";

const SCRIPT = fileURLToPath(new URL("rounds-line.mjs", import.meta.url));

/** CI's step on `body`, run in `cwd` with `commits` (its base and head) if given: its exit status and output. */
const step = (body, cwd = undefined, commits = [], more = {}) => {
  const run = spawnSync(process.execPath, [SCRIPT, ...commits], {
    cwd,
    env: { ...gitIsolated(process.env), BODY: body, ...more },
    encoding: "utf8",
  });
  return [run.status, run.stdout];
};

test("CI's step passes a body with a line of Rounds:, spacing and a number, and fails any other with its message", () => {
  for (const body of ["## Verification\r\nRounds:\t2 (plan: 1)\r\n", "Rounds:0", "Rounds:\u2002 1"])
    assert.equal(hasRoundsLine(body), true, JSON.stringify(body));
  for (const body of ["Rounds:\n1", "Rounds:\u00a01", " Rounds: 1", "Rounds 1", "rounds: 1", ""])
    assert.equal(hasRoundsLine(body), false, JSON.stringify(body));
  assert.deepEqual(step("Rounds: 1"), [0, ""]);
  assert.deepEqual(step("Rounds 1"), [1, `${ROUNDS_MISSING}\n`]);
});

test("a body's last Rounds line is held to its files' level: documentation 0, a tool 1, a check 2, others free", () => {
  const tool = {
    limit: 1,
    rule: "a tool for agents gets 1 review round (the tooling route; owner, 2026-11-30)",
  };
  const check = {
    limit: 2,
    rule: "a check or shared test helper gets at most 2 review rounds (the tooling route; owner, 2026-11-30)",
  };
  const rows = [
    [["tools/x.mjs"], "Rounds: 1\nRounds: 2", tool],
    [["tools/x.mjs"], "Rounds: 2\nRounds: 1", null],
    [["tools/x.mjs", "docs/x.md"], "Rounds: 2", tool],
    [
      ["docs/x.md"],
      "Rounds: 1",
      {
        limit: 0,
        rule: "documentation gets no review rounds (the minimal route; owner, 2026-11-30)",
      },
    ],
    [["docs/x.md", "README.md"], "Rounds: 0", null],
    [["tools/x.mjs", "tools/check/y.mjs"], "Rounds: 2", null],
    [["tools/player-smoke/driver.mjs"], "Rounds: 2", null],
    [["tools/player-browser-smoke.mjs"], "Rounds: 2", null],
    [["tools/player-gate/drive.mjs"], "Rounds: 2", tool],
    [["tools/generated-comparison/version.mjs"], "Rounds: 2", null],
    [["tools/generated-comparison/version.mjs"], "Rounds: 3", check],
    [["tools/generated-comparison/bytes.mjs"], "Rounds: 2", null],
    [["tools/benchmark-runtime.mjs"], "Rounds: 2", null],
    [["tools/benchmark-runtime.mjs"], "Rounds: 3", check],
    [
      ["tools/compiler-replay/landing.mjs", "tools/compiler-replay/landing.test.mjs"],
      "Rounds: 2",
      null,
    ],
    [["tools/compiler-replay/sizing.mjs"], "Rounds: 2", tool],
    [["tools/x.mjs", "tests/helpers/y.ts"], "Rounds: 3", check],
    [["tools/x.mjs", "src/x.ts", "docs/x.md"], "Rounds: 3", null],
  ];
  for (const [files, body, held] of rows)
    assert.deepEqual(
      roundsOverLimit(body, files),
      held === null ? null : { rounds: Number(body.split(" ").at(-1)), ...held },
      `${files.join(", ")} with ${JSON.stringify(body)}`,
    );
});

test("CI's step reads the files from git's diff of base and head, notes a count over their limit and passes it, and refuses when git cannot list them", () => {
  const folder = mkdtempSync(join(tmpdir(), "rounds-line-"));
  try {
    const git = (...args) =>
      execFileSync("git", args, {
        cwd: folder,
        env: gitIsolated(process.env),
        encoding: "utf8",
      }).trim();
    git("init", "-q", "-b", "main");
    mkdirSync(join(folder, "src"));
    writeFileSync(join(folder, "src/b.ts"), "b\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");
    mkdirSync(join(folder, "tools"));
    writeFileSync(join(folder, "tools/x.mjs"), "x\n");
    git("add", "-A");
    git("commit", "-q", "-m", "a tool");
    assert.deepEqual(step("Rounds: 2", folder, [base, "HEAD"], { NUMBER: "7" }), [
      0,
      "notice: #7: Rounds: 2 is over its files' limit: a tool for agents gets 1 review round (the tooling route; " +
        "owner, 2026-11-30). An after-the-fact report: the landing names it (owner, 2026-12-04).\n",
    ]);
    const tool = git("rev-parse", "HEAD");
    // (no change: no file, not git's empty trailing entry)
    assert.deepEqual(ownFiles(tool, tool, { cwd: folder, env: gitIsolated(process.env) }), []);
    // (an integration pull request's count, the most of its changes', each held to its own files when assembled)
    const batch = { HEAD_REF: "integration/tooling-1" };
    assert.deepEqual(step("Rounds: 2", folder, [base, tool], batch), [0, ""]);
    // (a file moved from src/ counts at both paths, so no level holds it)
    git("switch", "-q", "--detach", base);
    mkdirSync(join(folder, "tools"));
    git("mv", "src/b.ts", "tools/b.mjs");
    git("commit", "-q", "-m", "a move");
    assert.deepEqual(step("Rounds: 2", folder, [base, "HEAD"]), [0, ""]);
    const unknown = step("Rounds: 0", folder, [base, "f".repeat(40)]);
    assert.equal(unknown[0], 1);
    assert.match(
      unknown[1],
      /^The changed files, which the Rounds limit reads, could not be listed: /u,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
