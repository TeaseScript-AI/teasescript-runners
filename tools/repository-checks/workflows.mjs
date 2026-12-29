#!/usr/bin/env node
// Checks the CI workflows' actions as the archived check did (`tools/local-agent/test-create-source-bundle.sh` at the
// tag `archive/chatgpt-project-agent-2026-11-29`, #482), and also in `.forgejo/workflows/`: every `uses:` names a
// commit SHA or a local `./.github/workflows/` file, and every job that runs `actions/checkout` can read the
// repository's contents.
//
//   node tools/repository-checks/workflows.mjs   (in the repository's top folder; `pnpm run check:workflows`)
//
// It runs in `check:pretest`, and in `tools/check-changed.mjs` when a workflow or this check changes. It reads each
// `*.yml` and `*.yaml` file directly in `.github/workflows/` and `.forgejo/workflows/` (a missing folder holds none),
// with CRLF or CR line ends read as LF, line by line, not as YAML: a `uses:` is found as a block entry or inside a
// one-line flow mapping (`- {uses: …}`), and a job's header must be a plain two-space `name:` line, or the file is
// refused, so that no job escapes the checkout rule. A job's own `permissions:` replace the workflow's; with neither,
// the token can read contents. A commented-out entry grants nothing, and a `permissions:` that names no `contents:`
// (`read-all`, `{}`) counts as no read. Known limits, the archived check's too (#4778, comment 51788): it does not see
// a quoted `'uses':` key, a flow-style `steps: [ {…} ]` list, a `jobs:` body indented deeper, a quoted or spaced
// `permissions` key, or a `permissions: {}` on a last line without a line end, and it misreads `uses:` text inside a
// `run:` string and a quoted `contents: 'read'`.
//
// Exit status: 0 when every workflow passes; 1 when one does not, with a line `file:line: what` or `file: what` for
// each; 2 when it cannot run (a folder or file cannot be read, or no workflow uses an action).

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FOLDERS = [".github/workflows", ".forgejo/workflows"];

const USES = /^[ \t]*(?:-[ \t]+)?uses[ \t]*:[ \t]*(?<value>.*)$/u;
const FLOW_MAPPING = /^[ \t]*(?:-[ \t]+)?\{(?<body>.*)\}[ \t]*(?:#.*)?$/u;
const FLOW_USES = /(?:^|,)[ \t]*uses[ \t]*:([^,]*)/gu;
const PINNED_REF = /^[^@\s'"]+@[0-9a-f]{40}$/u;
const LOCAL_WORKFLOW_REF = /^\.\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/u;
const JOB_HEADER = /^ {2}([A-Za-z0-9_-]+):[ \t]*(?:#.*)?$/u;

/** Why the check cannot run: exit 2. */
class CannotRun extends Error {}

/** Each `uses:` value of `text`, unquoted, with the line it stands on, from 1. */
export function actionRefs(text) {
  const refs = [];
  text.split("\n").forEach((line, index) => {
    const values = [];
    const block = USES.exec(line);
    if (block) values.push(block.groups.value.replace(/[ \t]+#.*$/u, ""));
    const flow = FLOW_MAPPING.exec(line);
    if (flow) for (const [, value] of flow.groups.body.matchAll(FLOW_USES)) values.push(value);
    for (let value of values) {
      value = value.trim();
      if (value.length >= 2 && value[0] === value.at(-1) && `'"`.includes(value[0]))
        value = value.slice(1, -1);
      refs.push({ ref: value, line: index + 1 });
    }
  });
  return refs;
}

/** The lines of `text` whose `uses:` is neither pinned to a commit SHA nor a local workflow: `line: what`. */
export function mutableRefs(text) {
  return actionRefs(text)
    .filter(({ ref }) => !PINNED_REF.test(ref) && !LOCAL_WORKFLOW_REF.test(ref))
    .map(({ ref, line }) => `${line}: ${ref} is not pinned to a commit SHA`);
}

/** `text`'s jobs by name, each its body, and a finding for each two-space line under `jobs:` that is no job header. */
function workflowJobs(text) {
  const start = /^jobs:[ \t]*(?:#.*)?\n/mu.exec(text);
  if (start === null) return { jobs: new Map(), findings: ["no jobs: section"] };
  let section = text.slice(start.index + start[0].length);
  const end = /^[^\s#]/mu.exec(section);
  if (end !== null) section = section.slice(0, end.index);
  const findings = [];
  const jobs = new Map();
  let name = null;
  // (each line keeps its own line end: a job's last line at the end of the file has none, as the archived check read it)
  for (const line of section.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
    const bare = line.replace(/\n$/u, "");
    const header = line.endsWith("\n") ? JOB_HEADER.exec(bare) : null;
    if (header) {
      name = header[1];
      jobs.set(name, "");
    } else if (/^ {2}[^\s#]/u.test(bare) && !JOB_HEADER.test(bare))
      findings.push(`unsupported job header: ${bare}`);
    else if (name !== null) jobs.set(name, `${jobs.get(name)}${line}`);
  }
  return { jobs, findings };
}

/** Whether the `permissions:` at `indent` in `text` grant contents, or null without one. */
function grantsContents(text, indent) {
  const match = new RegExp(`^${indent}permissions:(.*)\\n((?:${indent}  .*\\n)*)`, "mu").exec(text);
  if (match === null) return null;
  const entries = `${match[1]}\n${match[2]}`.replace(/#.*$/gmu, "");
  return /\bcontents:[ \t]*(?:read|write)\b/u.test(entries);
}

/** The findings of `text`'s jobs: a header the check cannot read, or a checkout job that cannot read contents. */
export function checkoutFindings(text) {
  const workflowAccess = grantsContents(text, "");
  const { jobs, findings } = workflowJobs(text);
  for (const [name, job] of jobs) {
    if (!actionRefs(job).some(({ ref }) => ref.startsWith("actions/checkout@"))) continue;
    const access = grantsContents(job, "    ") ?? workflowAccess !== false;
    if (!access) findings.push(`checkout job ${name} cannot read contents`);
  }
  return findings;
}

/** The report's lines for the workflow folders under `root`; throws `CannotRun` for status 2. */
export function report(root = ".") {
  const lines = [];
  let refs = 0;
  for (const folder of FOLDERS) {
    let names;
    try {
      names = readdirSync(join(root, folder)).filter((name) => /\.ya?ml$/u.test(name));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw new CannotRun(`cannot read ${folder}: ${error.message}`);
    }
    for (const name of names.sort()) {
      const path = `${folder}/${name}`;
      let text;
      try {
        text = readFileSync(join(root, path), "utf8").replace(/\r\n?/gu, "\n");
      } catch (error) {
        throw new CannotRun(`cannot read ${path}: ${error.message}`);
      }
      refs += actionRefs(text).length;
      for (const finding of mutableRefs(text)) lines.push(`${path}:${finding}`);
      for (const finding of checkoutFindings(text)) lines.push(`${path}: ${finding}`);
    }
  }
  // (guards the reader itself: the workflows do use actions)
  if (refs === 0) throw new CannotRun("no workflow uses an action");
  return lines;
}

function main() {
  try {
    const lines = report();
    if (lines.length > 0) console.log(lines.join("\n"));
    process.exitCode = lines.length > 0 ? 1 : 0;
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    console.error(`workflows: ${error.message}`);
    process.exitCode = 2;
  }
}

if (import.meta.main) main();
