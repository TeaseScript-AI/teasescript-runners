import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { isolateGit } from "../fixture-git.mjs";
import { parsedRecord, RENEW, versionFailures } from "./version.mjs";

isolateGit();

const tool = fileURLToPath(new URL("./version.mjs", import.meta.url));
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const A = "aaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbb";
const C = "cccccccccccccccc";
const record = (version, ...rows) =>
  `generator ${version}\n${rows.map((row) => `${row}\n`).join("")}`;
const failures = (base, head, options) =>
  versionFailures(parsedRecord(base, "base"), parsedRecord(head, "head"), options).length;

test("other output for an unchanged plan passes only above the base's version; no program with a plan leaves, no version goes back", () => {
  const base = record(78, `${A} ${A} ${A} ${A}`, `${B} ${B} ${B} ${B}`);
  const refused = record(78, `${A} ${A} error:${C} ${A}`);
  const planless = record(78, `${A} ${A} error:${C} error:${C}`, `${B} none none none`);
  // Each row: [head record, failures expected, base record].
  const cases = [
    [record(78, `${A} ${A} ${B} ${A}`, `${B} ${B} ${B} ${B}`), 1], // release moved, version kept
    [record(78, `${A} ${A} ${A} error:${C}`, `${B} ${B} ${B} ${B}`), 1], // debug moved, version kept
    [record(79, `${A} ${A} ${B} ${A}`, `${B} ${B} ${B} ${B}`), 0], // moved with the version
    [record(78, `${A} ${C} ${B} ${B}`, `${B} ${B} ${B} ${B}`), 0], // the plan changed: not compared
    [record(78, `${A} ${A} ${A} ${A}`, `${B} ${B} ${B} ${B}`, `${C} ${C} ${C} ${C}`), 0], // a program added
    [record(79, `${A} ${A} ${A} ${A}`, `${B} ${B} ${B} ${B}`), 0], // the version alone moved
    [record(77, `${A} ${A} ${A} ${A}`, `${B} ${B} ${B} ${B}`), 1], // the version went back
    [record(79, `${A} ${A} ${B} ${A}`), 1], // a program left the set, moved with the version too
    [record(78, `${A} ${A} ${B} ${A}`), 0, refused], // the release form starts to generate (#4829)
    [record(78, `${A} ${A} error:${C} ${B}`), 1, refused], // beside a refusal, the debug form moved
    [record(78, `${A} ${A} error:${C} error:${C}`), 0, planless], // the program without a plan left (#8385)
    [record(79, `${B} none none none`), 1, planless], // the one with a plan left, though both its forms are refused
  ];
  assert.deepEqual(
    cases.map(([head, , from = base]) => failures(from, head)),
    cases.map(([, expected]) => expected),
  );
});

test("--same-release refuses other release output, a refusal's included, also where the version moved", () => {
  const base = record(78, `${A} ${A} ${A} ${A}`, `${B} ${B} error:${B} ${B}`);
  // Each row: [head record, failures expected].
  const cases = [
    [record(79, `${A} ${A} ${A} ${B}`, `${B} ${B} error:${B} ${A}`), 0], // the debug form alone moved
    [record(78, `${A} ${A} ${A} ${A}`, `${B} ${B} ${C} ${B}`), 1], // a refused release form generates
    [record(79, `${A} ${C} ${C} ${A}`, `${B} ${B} error:${B} ${B}`), 1], // with its plan
  ];
  assert.deepEqual(
    cases.map(([head]) => failures(base, head, { sameRelease: true })),
    cases.map(([, expected]) => expected),
  );
});

test("--base compares the record with the commit's, also with --same-release, passes without one there, and cannot run on a malformed one here, whether the commit has one or not, or on an unknown option", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "generator-version-"));
  folders.push(folder);
  const git = (...args) => execFileSync("git", args, { cwd: folder, encoding: "utf8" }).trim();
  const outputs = path.join(folder, "tests/fixtures/generator-version/outputs.txt");
  const run = (...options) =>
    spawnSync(process.execPath, [tool, "--base", "HEAD", ...options], {
      cwd: folder,
      encoding: "utf8",
    }).status;
  git("init", "-q");
  writeFileSync(path.join(folder, "README"), "x\n");
  git("add", ".");
  git("commit", "-qm", "base without a record");
  mkdirSync(path.dirname(outputs), { recursive: true });
  writeFileSync(outputs, `generator 78\n${A} ${A}\n`);
  const statuses = [run()];
  writeFileSync(outputs, record(78, `${A} ${A} ${A} ${A}`));
  statuses.push(run());
  git("add", ".");
  git("commit", "-qm", "base with a record");
  writeFileSync(outputs, record(78, `${A} ${A} ${B} ${A}`));
  statuses.push(run());
  writeFileSync(outputs, record(79, `${A} ${A} ${B} ${B}`));
  statuses.push(run(), run("--same-release"), run("--same"));
  writeFileSync(outputs, `generator 78\n${A} ${A}\n`);
  statuses.push(run());
  writeFileSync(outputs, record("9".repeat(20), `${A} ${A} ${B} ${A}`));
  statuses.push(run());
  assert.deepEqual(statuses, [2, 0, 1, 0, 1, 2, 2, 2]);
});

test("write names how many rows have no plan and each program new against the record it replaces that got none", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "generator-version-write-"));
  folders.push(folder);
  const at = (file, text) => {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), text);
  };
  const key = (line) => createHash("sha256").update(line).digest("hex").slice(0, 16);
  const program = (name) => JSON.stringify({ files: [], options: { name } });
  const [planned, refused, added] = [
    program("planned"),
    program("refused"),
    program("refused new"),
  ];
  // Each program's row; the two refused ones get no plan, as programs that do not compile.
  const rows = {
    [planned]: `${key(planned)} ${A} ${A} ${A}`,
    [refused]: `${key(refused)} none none none`,
    [added]: `${key(added)} none none none`,
  };
  // A stand-in build that gives those rows in the order of the programs it is given.
  at("dist/src/compiler/javascript/model.js", "export const GENERATOR_VERSION = 78;\n");
  at(
    "dist/tests/helpers/generated-play/generator-outputs.js",
    `const rows = ${JSON.stringify(rows)};\nexport const outputsText = (version, programs) =>\n  \`generator \${version}\\n\${programs.split("\\n").filter((line) => line !== "").map((line) => rows[line]).join("\\n")}\\n\`;\n`,
  );
  at("tests/fixtures/generator-version/programs.jsonl", `${planned}\n${refused}\n${added}\n`);
  at("tests/fixtures/generator-version/outputs.txt", record(78, rows[planned], rows[refused]));
  const { status, stdout } = spawnSync(process.execPath, [tool, "write"], {
    cwd: folder,
    encoding: "utf8",
    // (as in a queue job, on the agents' host too)
    env: { ...process.env, SX_JOB: "1" },
  });
  const line =
    [planned, refused, added].sort((a, b) => (key(a) < key(b) ? -1 : 1)).indexOf(added) + 1;
  assert.deepEqual(
    [status, stdout.split("\n").slice(1, -1)],
    [
      0,
      [
        "version: 2 rows have no plan",
        `version: new program ${key(added)} (tests/fixtures/generator-version/programs.jsonl line ${line}) has no plan`,
      ],
    ],
  );
});

test("on the agents' host write starts nothing, inside its focused-run neither, and gives the header's queue command; in a job and elsewhere it runs (#8250)", () => {
  const header = readFileSync(tool, "utf8").replaceAll(/^\/\/ {3}/gmu, "");
  assert.ok(header.includes(`\n${RENEW}\n`), RENEW);
  // (a folder without a build: a write that starts fails on its first import)
  const folder = mkdtempSync(path.join(tmpdir(), "generator-version-host-"));
  folders.push(folder);
  const write = (variables) =>
    spawnSync(process.execPath, [tool, "write"], {
      cwd: folder,
      encoding: "utf8",
      env: { PATH: process.env.PATH, FOCUSED_RUN_COMMAND: tool, ...variables },
    });
  for (const variables of [{}, { FOCUSED_RUN_INSIDE: "1" }]) {
    const refused = write(variables);
    assert.equal(refused.status, 2, refused.stderr);
    assert.ok(refused.stderr.endsWith(`:\n${RENEW}\n`), refused.stderr);
  }
  for (const variables of [{ SX_JOB: "1" }, { FOCUSED_RUN_COMMAND: path.join(folder, "none") }]) {
    const started = write(variables);
    assert.equal(started.status, 1, started.stderr);
    assert.match(started.stderr, /ERR_MODULE_NOT_FOUND/u);
  }
});
