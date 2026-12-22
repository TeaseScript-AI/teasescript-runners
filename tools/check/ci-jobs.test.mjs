import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Both CI workflows' required `check` against every result its needed jobs can give: it passes exactly on the chosen
// path's jobs (classify, its path, check-1, check-2, check-3), and each test job runs on the paths that need it.

const WORKFLOWS = [".forgejo/workflows/ci.yml", ".github/workflows/ci.yml"];
const RESULTS = ["success", "failure", "cancelled", "skipped"];
const PATHS = ["full", "short", "player", "tools", ""];
/** The tuples the required check accepts, written out. */
const ACCEPTED = new Set([
  "success full success success success",
  "success short skipped skipped success",
  "success player skipped skipped success",
]);

/** The lines of `job`'s block in `text`: from its two-space header to the next one. */
function jobLines(text, job) {
  const lines = text.split("\n");
  const start = lines.indexOf(`  ${job}:`);
  assert.ok(start >= 0, `no job ${job}`);
  const end = lines.findIndex((line, index) => index > start && /^ {2}[\w-]+:/u.test(line));
  return lines.slice(start, end === -1 ? undefined : end);
}

/** The `run:` block of the step named `name` among `lines`, unindented. */
function runOf(lines, name) {
  const at = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.ok(at >= 0, `no step ${name}`);
  const run = lines.findIndex((line, index) => index > at && line.trim() === "run: |");
  const indent = /^ */u.exec(lines[run + 1])[0];
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line !== "" && !line.startsWith(indent)) break;
    body.push(line.slice(indent.length));
  }
  return body.join("\n");
}

test("both workflows' required check passes exactly on the chosen path's jobs, which run on the paths that need them", () => {
  // (each distinct script of the required check meets every tuple once)
  const scripts = new Set();
  for (const workflow of WORKFLOWS) {
    const text = readFileSync(new URL(`../../${workflow}`, import.meta.url), "utf8");
    const check = jobLines(text, "check");
    assert.match(
      check.join("\n"),
      /RESULTS: >-\n\s+\$\{\{ needs\.classify\.result \}\} \$\{\{ needs\.classify\.outputs\.path \}\} \$\{\{ needs\.check-1\.result \}\}\n\s+\$\{\{ needs\.check-2\.result \}\} \$\{\{ needs\.check-3\.result \}\}\n/u,
      workflow,
    );
    scripts.add(runOf(check, "Require the chosen path's jobs"));
    for (const [job, paths] of [
      ["check-1", ["full"]],
      ["check-2", ["full"]],
      ["check-3", ["full", "short", "player"]],
    ]) {
      const condition = jobLines(text, job).find((line) => line.startsWith("    if: "));
      assert.equal(
        condition,
        `    if: \${{ ${paths.map((path) => `needs.classify.outputs.path == '${path}'`).join(" || ")} }}`,
        `${workflow}: ${job} runs on ${paths.join(", ")}`,
      );
    }
    const choose = runOf(jobLines(text, "classify"), "Choose the path");
    assert.match(choose, /^case "\$path" in short \| player\) ;; \*\) path=full ;; esac$/mu);
  }
  const tuples = [];
  for (const classify of RESULTS)
    for (const path of PATHS)
      for (const one of RESULTS)
        for (const two of RESULTS)
          for (const three of RESULTS) tuples.push(`${classify} ${path} ${one} ${two} ${three}`);
  for (const script of scripts) {
    // (each tuple in its own subshell of one shell: the step's script, which exits 1 to refuse)
    const run = spawnSync(
      "bash",
      [
        "-c",
        `while IFS= read -r RESULTS; do if (${script}\n) >/dev/null; then printf '%s\\n' "$RESULTS"; fi; done`,
      ],
      { input: `${tuples.join("\n")}\n`, encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(new Set(run.stdout.split("\n").filter(Boolean)), ACCEPTED);
  }
});
