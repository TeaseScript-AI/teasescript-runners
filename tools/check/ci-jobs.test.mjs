import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Both CI workflows' required `check` against every result its needed jobs can give: it passes exactly on the chosen
// path's jobs (classify, its path, on Forgejo whether GitHub's free runners did the run, check-1, check-2), and each
// test job runs on the paths that need it, on Forgejo only where GitHub did not do the run.

const RESULTS = ["success", "failure", "cancelled", "skipped"];
const PATHS = ["full", "short", "player", "tools", ""];
/** Each workflow: the values its required check reads and the tuples of them it accepts, written out. */
const WORKFLOWS = [
  {
    file: ".github/workflows/ci.yml",
    reads: ["classify.result", "classify.outputs.path", "check-1.result", "check-2.result"],
    values: [RESULTS, PATHS, RESULTS, RESULTS],
    accepted: [
      "success full success success",
      "success short skipped success",
      "success player skipped success",
    ],
    condition: (paths) => paths,
  },
  {
    file: ".forgejo/workflows/ci.yml",
    reads: [
      "classify.result",
      "classify.outputs.path",
      "github.result",
      "github.outputs.run",
      "check-1.result",
      "check-2.result",
    ],
    values: [RESULTS, PATHS, RESULTS, ["github", "here", "other", ""], RESULTS, RESULTS],
    accepted: [
      "success full success github skipped skipped",
      "success full success here success success",
      "success short success here skipped success",
      "success player success here skipped success",
    ],
    condition: (paths) =>
      `needs.github.outputs.run == 'here' && ${paths.includes("||") ? `(${paths})` : paths}`,
  },
];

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
  for (const { file: workflow, reads, values, accepted, condition: here } of WORKFLOWS) {
    const text = readFileSync(new URL(`../../${workflow}`, import.meta.url), "utf8");
    const check = jobLines(text, "check");
    const given = /RESULTS: >-\n((?:\s+\$\{\{.*\n)+)/u.exec(check.join("\n"))?.[1] ?? "";
    assert.deepEqual(
      given.trim().split(/\s+(?=\$)/u),
      reads.map((name) => `\${{ needs.${name} }}`),
      workflow,
    );
    for (const [job, paths] of [
      ["check-1", ["full"]],
      ["check-2", ["full", "short", "player"]],
    ]) {
      const condition = jobLines(text, job).find((line) => line.startsWith("    if: "));
      assert.equal(
        condition,
        `    if: \${{ ${here(paths.map((path) => `needs.classify.outputs.path == '${path}'`).join(" || "))} }}`,
        `${workflow}: ${job} runs on ${paths.join(", ")}`,
      );
    }
    const choose = runOf(jobLines(text, "classify"), "Choose the path");
    assert.match(choose, /^case "\$path" in short \| player\) ;; \*\) path=full ;; esac$/mu);
    const tuples = values.reduce(
      (before, each) => before.flatMap((start) => each.map((value) => [...start, value])),
      [[]],
    );
    const script = runOf(check, "Require the chosen path's jobs");
    // (one shell judges every tuple: the step's script as a function, whose `exit 1` to refuse is its last command)
    const run = spawnSync(
      "bash",
      [
        "-c",
        `exit() { return "$1"; }; judge() { ${script}\n}
while IFS= read -r RESULTS; do if judge >/dev/null; then printf '%s\\n' "$RESULTS"; fi; done`,
      ],
      { input: `${tuples.map((tuple) => tuple.join(" ")).join("\n")}\n`, encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(new Set(run.stdout.split("\n").filter(Boolean)), new Set(accepted));
  }
});
