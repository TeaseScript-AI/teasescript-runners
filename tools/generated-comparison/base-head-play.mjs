#!/usr/bin/env node
// Plays a case file's scripts at a change's base and at its head as generated code and prints, per case, what differs
// and what misses its answer (#6482), so that a review compares two trees with this tool, not a harness of its own:
//
//   node tools/generated-comparison/base-head-play.mjs check CASES [--tree DIR]
//   node tools/generated-comparison/base-head-play.mjs submit CASES --owner O --campaign C --base SHA --head SHA
//     [--head-patch FILE] [--tree DIR]
//   node tools/generated-comparison/base-head-play.mjs play CASES --base DIR --head DIR [--out FILE]
//
// CASES is a `.json` file of a list of cases, or a module (`.mjs`) that exports it as `CASES` and imports no file of
// its own (`submit` copies it alone). A case is `{ name, source, want }` with at most `wantFailure`, `answers`,
// `control`, `delays`, `globals` and `count`; a name is given once, and any other field or form refuses the file.
// `want` is the texts the script says, in order, written before any run, or `null` where the base's play is the
// answer; `wantFailure` the failure code the play ends on (`"any"`: some failure; left out: none); `answers` the option
// indexes its choice asks take, in order; `control: "last"` has the host's random control take each draw's last
// candidate, `"pause-last"` has each draw pause (`mayPause`, the debug form) and resumes it so; `delays: true` gives a
// reading time of 1 s; `globals` the host's globals by name, each a canonical runtime value; `count: true` counts the
// member-index work.
//
// `check` builds each case with DIR's built `dist/` (this checkout's without `--tree`): compiled, generated and loaded
// as a page loads it, and a fresh session made of it with its globals. It prints each case that does not build with
// its errors' messages, or the refusal of the generator, the load or the session (globals the runtime does not admit),
// then `N of M cases build`. `submit` runs `check` and queues nothing while a case does not build;
// else it queues one job (`sx-job submit`, 30 minutes) that runs `play` on the built trees of the pushed commits BASE
// and HEAD (`--commit`), or with `--head-patch` on HEAD's checkout with FILE applied and built, and prints the job's id
// and, on stderr, the `sx-job wait` for it and where `play`'s output lands: `~/jobs/results/O/C/ID/`, its `stdout`
// (`sx-job wait` prints only the last line) and the plays' JSON, `out/plays.json`.
//
// `play` builds each case at both trees and plays each build three ways, each to its end: plainly, restored from its
// save after every operation that leaves it stopped, and forked there; seed 7, no reading time but `delays`'. A play
// serves its stops in order: a paused draw, a due time (media apart), a choice ask with the case's next answer. It
// ends where the script ends or fails, at a stop it does not serve (another action, no answer left), or after 200
// stops. Of each play it keeps the texts said, the developer warnings' codes, the status and the failure's code and
// message, where it ended early, each answered ask's `ui`, with `control` each draw the host's control is offered (its
// kind, natural and support; without `control` no draw is offered), in a counted case the member-index finds and adds
// with each key (its length, digest and start) and the `NativeSet.has` calls, and the final save; `--out` writes them,
// per tree, case and way, as JSON.
//
// It prints a line per failure, then per other finding, `"<case>" [<ways>]: <what>`, the ways that give it joined by
// ` / ` (no ways for building); then each counted case's member-index work, base → head; then `N of M cases differ or
// miss their answer, K fail`. A case fails where the head does not build it (the base's build aside); where a play of
// the head misses `want` or `wantFailure`, threw, or ended early; where the head's restored or forked play differs from
// its plain one (the save and member-index work apart: a restore may rebuild what a save holds); and, in a case whose
// `want` is `null`, at any difference from the base's play. Listed, not failing: a case only the head builds; each
// diagnostic lost or added between two builds (severity, code, place and message); a play of the base that misses the
// answer, threw or ended early; and each field of the plays that differs between the trees: of a list its first
// differing entry, of the save its first differing character. Not compared: timing; the browser; and, where the change
// moves the generator's number, that number in a save and the checksum taken over it, which one first line says.
//
// Exit status: 0 when no case fails (`check`: every case builds; `submit`: queued); 1 when one fails (`check`,
// `submit`: one does not build, and nothing is queued); 2 a usage error, a case file of another form, a tree whose
// `dist/` does not load, or a refused submit.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { comparePlays, notBuilt } from "./base-head-play-compare.mjs";
import { NotBuilt, treeAt, WAYS } from "./base-head-play-tree.mjs";

const USAGE = `usage: node tools/generated-comparison/base-head-play.mjs check CASES [--tree DIR]
       node tools/generated-comparison/base-head-play.mjs submit CASES --owner O --campaign C --base SHA --head SHA [--head-patch FILE] [--tree DIR]
       node tools/generated-comparison/base-head-play.mjs play CASES --base DIR --head DIR [--out FILE]`;
/** The files a job runs, copied to it (`--in`). */
const MODULES = [
  "base-head-play.mjs",
  "base-head-play-tree.mjs",
  "base-head-play-compare.mjs",
  "load-build.mjs",
];
const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));

class Usage extends Error {}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const optional = (test) => (value) => value === undefined || test(value);
/** Each field a case may hold, with the form it takes. */
const CASE_FIELDS = new Map([
  ["name", [(v) => typeof v === "string" && v !== "", "a text"]],
  ["source", [(v) => typeof v === "string", "a text"]],
  [
    "want",
    [
      (v) => v === null || (Array.isArray(v) && v.every((t) => typeof t === "string")),
      "a list of texts or null",
    ],
  ],
  ["wantFailure", [optional((v) => v === null || typeof v === "string"), 'a code, "any" or null']],
  [
    "answers",
    [
      optional((v) => Array.isArray(v) && v.every((n) => Number.isSafeInteger(n) && n >= 0)),
      "a list of option indexes",
    ],
  ],
  ["control", [optional((v) => v === "last" || v === "pause-last"), '"last" or "pause-last"']],
  ["delays", [optional((v) => typeof v === "boolean"), "true or false"]],
  ["globals", [optional(isRecord), "an object of globals by name"]],
  ["count", [optional((v) => typeof v === "boolean"), "true or false"]],
]);

/** The case file's cases, each of the form the header gives; throws `Usage` where one is not. */
async function casesOf(file) {
  if (![".json", ".mjs"].includes(path.extname(file)))
    throw new Usage(`${file}: not a case file (.json or .mjs)`);
  let cases;
  try {
    cases = file.endsWith(".json")
      ? JSON.parse(readFileSync(file, "utf8"))
      : (await import(pathToFileURL(path.resolve(file)).href)).CASES;
  } catch (error) {
    throw new Usage(`${file}: ${error.message}`);
  }
  if (!Array.isArray(cases) || cases.length === 0)
    throw new Usage(`${file}: no list of cases (a JSON list, or a module's CASES)`);
  const names = new Set();
  for (const [index, c] of cases.entries()) {
    const at = `${file}, case ${index + 1}`;
    if (!isRecord(c)) throw new Usage(`${at}: not an object`);
    for (const field of Object.keys(c))
      if (!CASE_FIELDS.has(field))
        throw new Usage(`${at}: a field ${field} this tool does not read`);
    for (const [field, [holds, form]] of CASE_FIELDS)
      if (!holds(c[field])) throw new Usage(`${at}: ${field} is not ${form}`);
    if (names.has(c.name))
      throw new Usage(`${at}: the name ${JSON.stringify(c.name)} a second time`);
    names.add(c.name);
  }
  return cases;
}

/** `check`'s lines and whether a case does not build. */
async function check(cases, root) {
  const tree = await treeAt(root);
  const lines = [];
  for (const c of cases) {
    const record = await tree.build(c);
    if (record.built === null)
      lines.push(`${JSON.stringify(c.name)}: does not build: ${notBuilt(record)}`);
  }
  lines.push(`${cases.length - lines.length} of ${cases.length} cases build`);
  return { lines, failed: lines.length > 1 };
}

/** Each case's record at the tree at `root`, by name: its build, and each way's play of a case that builds. */
async function recordsAt(root, cases) {
  const tree = await treeAt(root);
  const records = new Map();
  for (const c of cases) {
    const { diagnostics, built, refusal } = await tree.build(c);
    let ways = null;
    if (built !== null) {
      ways = {};
      for (const way of WAYS) ways[way] = await tree.play(built, c, way);
    }
    records.set(c.name, { diagnostics, built: built !== null, refusal, ways });
  }
  return records;
}

/** Queues `play`'s job for `file`'s cases; returns the exit status. */
async function submit(file, { owner, campaign, base, head, "head-patch": patch }) {
  const { queuedIds, treesOf } = await import("../count-run.mjs");
  const { trees, headTree } = treesOf(
    { base, head, "head-patch": patch },
    "a change played by base-head-play.mjs",
  );
  const cases = `cases${path.extname(file)}`;
  const submitted = spawnSync(
    "sx-job",
    [
      "submit",
      "--owner",
      owner,
      "--campaign",
      campaign,
      "--name",
      "base-head-play",
      "--timeout",
      "30m",
      ...trees,
      ...MODULES.flatMap((name) => ["--in", fileURLToPath(new URL(name, import.meta.url))]),
      "--in",
      `${cases}=${path.resolve(file)}`,
      "--",
      "bash",
      "-c",
      `node "$SX_IN/${MODULES[0]}" play "$SX_IN/${cases}" --base "$SX_TREE_base" --head ${headTree} --out "$SX_OUT/plays.json"`,
    ],
    { encoding: "utf8" },
  );
  const ids = queuedIds(submitted, 1);
  if (ids === null) return 2;
  console.log(ids[0]);
  console.error(`sx-job wait ${ids[0]}; then ~/jobs/results/${owner}/${campaign}/${ids[0]}/stdout`);
  return 0;
}

async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: Object.fromEntries(
      ["tree", "owner", "campaign", "base", "head", "head-patch", "out"].map((name) => [
        name,
        { type: "string" },
      ]),
    ),
  });
  const [mode, file, ...rest] = positionals;
  const modes = {
    check: ["tree"],
    submit: ["tree", "owner", "campaign", "base", "head", "head-patch"],
    play: ["base", "head", "out"],
  };
  const allowed = Object.hasOwn(modes, mode) ? modes[mode] : undefined;
  const required = {
    check: [],
    submit: ["owner", "campaign", "base", "head"],
    play: ["base", "head"],
  }[mode];
  if (allowed === undefined || file === undefined || rest.length > 0) throw new Usage(USAGE);
  for (const name of Object.keys(values))
    if (!allowed.includes(name)) throw new Usage(`--${name} is no option of ${mode}\n${USAGE}`);
  for (const name of required)
    if (!values[name]) throw new Usage(`${mode} needs --${name}\n${USAGE}`);
  const cases = await casesOf(file);
  if (mode === "play") {
    const base = await recordsAt(values.base, cases);
    const head = await recordsAt(values.head, cases);
    if (values.out !== undefined)
      writeFileSync(
        values.out,
        `${JSON.stringify({ base: Object.fromEntries(base), head: Object.fromEntries(head) }, null, 1)}\n`,
      );
    const { lines, failed } = comparePlays(cases, base, head);
    console.log(lines.join("\n"));
    return failed ? 1 : 0;
  }
  const { lines, failed } = await check(cases, values.tree ?? CHECKOUT);
  console.log(lines.join("\n"));
  if (failed) return 1;
  return mode === "submit" ? submit(file, values) : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (!(
    error instanceof Usage ||
    error instanceof NotBuilt ||
    String(error?.code).startsWith("ERR_PARSE_ARGS")
  ))
    throw error;
  console.error(error.message);
  process.exitCode = 2;
}
