// `messages (<base> <head> | [<base>] --patch <file> --onto <commit>) --owner <owner> [--json <file>] [--jobs <id,id,…>]
// [--dry]` (Q-739): every published error and warning, whole, of every script there is, base beside head: the corpus's
// (`CASES_JSON`, or its own place; another list of that shape is compared in its stead) and the checkout's own
// (`repositoryScripts`: the type-core cells, the examples and the scripts written out in tests).
//
// With `--patch` the head is `--onto`'s tree with the patch on it, built in the jobs, for a change not pushed or a
// prototype (Q-786); the base is `--onto` itself where none is given. Its first line, its `--json` (`onto` and `patch` in
// place of `head`), its campaign and its `--jobs` command then name the patch, and `--jobs` refuses jobs of the commit
// alone or of another patch.
//
// It queues jobs of `messages-<head>`, each with both built trees, that compile each script forward (`apart-compile.mjs`),
// waits for them and prints the messages that differ by kind: one kind is one message whatever names and numbers stand
// in it. A script that uses names nothing gives it is compiled twice, as it is and with those names the host's, since an
// unknown name ends the compile before the checker. Run it as a background command, as `apart`; cut off, the `--jobs`
// command it prints first reads its jobs.
//
// It prints the base and the head, how many scripts were compared, how many differ and how many gave no messages on
// either tree, as the route declined them (one with an unknown name: with that name given); then per kind `gained`,
// `lost` or `reworded` (one lost and one gained at one start), how often and in how many scripts, one of them whole, and
// the first scripts; the scripts that end otherwise, by how; those whose plan differs beside the same messages, and those
// whose messages differ in another field alone (a span's end, a fix, the order). `--json` holds every kind with all its
// scripts, and the row of each script that differs. `--jobs` reads only jobs of the same two trees and the same scripts.
//
// No package is read: `refusal-count.mjs run` counts their warnings by kind, and `evidence --packages` compares them.
//
// Exit 0 when nothing differs, 1 when something does, 2 on a usage error or a refused submit, 3 where a job did not end,
// or not well, or a script was not made.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { repositoryScripts } from "../armed-test/repository.mjs";
import { queued, rowsOf } from "./apart.mjs";
import { CORPUS_CASES, ROOT, Usage, casesFile, git, jsonWriter, quoted, usage } from "./common.mjs";

/** The scripts of one job, and of one of its processes. */
const [PER_JOB, AT_ONCE] = [3000, 100];
/** How many scripts a line names, and how many kinds are printed. */
const [NAMED, KINDS] = [4, 40];
const GLOBALS = ["hostValue", "hostOther", "hostInit"];

/** Every script once, as `apart-compile.mjs` takes a source, its place its name (a second of that name with `#2`). */
function scripts() {
  const file = casesFile({ CASES_JSON: process.env.CASES_JSON ?? CORPUS_CASES });
  let corpus;
  try {
    corpus = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Usage(`messages: the corpus's cases: ${error.message}`);
  }
  const [found, names] = [new Map(), new Map()];
  for (const [part, list] of [
    ["corpus", corpus],
    ["repository", repositoryScripts(ROOT)],
  ])
    for (const { name, files } of list) {
      const key = JSON.stringify(files.map(({ path, source }) => [path, source]));
      if (found.has(key)) continue;
      const named = `${part} ${name}`;
      const count = (names.get(named) ?? 0) + 1;
      names.set(named, count);
      found.set(key, {
        part,
        place: count === 1 ? name : `${name}#${count}`,
        files,
        globals: GLOBALS,
        unknown: true,
        runs: [{ mode: "forward", check: null }],
      });
    }
  return [...found.values()];
}

/** A message as `apart-compile.mjs` tells it: where it starts, its code, and its kind. */
function read(text) {
  const [, severity, code, start, said] = /^(\S+) (\S+) (.*?:\d+:\d+) (.*)$/su.exec(text);
  const kind = said.replace(/'[^'\n]*'/gu, "'…'").replace(/\d+/gu, "N");
  return { text, code, start, kind: `${severity} ${code} ${kind}` };
}

/** A script's messages that differ, each once whichever of its runs show it: `[lost, gained]`, one of them or both. */
function changesOf({ runs }) {
  const changes = new Map();
  for (const { apart } of runs) {
    const { lost = [], gained = [] } = apart["errors and warnings"] ?? {};
    const [gone, left] = [lost.map(read), gained.map(read)];
    const add = (was, is) => changes.set(JSON.stringify([was?.text, is?.text]), [was, is]);
    // (one of the same code before any other at that start)
    for (const alike of [(was, is) => is.code === was.code, () => true])
      for (const was of gone.slice()) {
        const is = left.find((each) => each.start === was.start && alike(was, each));
        if (is === undefined) continue;
        gone.splice(gone.indexOf(was), 1);
        left.splice(left.indexOf(is), 1);
        add(was, is);
      }
    for (const was of gone) add(was, undefined);
    for (const is of left) add(undefined, is);
  }
  return [...changes.values()];
}

const nameOf = ({ part, place }) => `${part} ${place}`;

/** The kinds of the messages that differ, the most frequent first. */
function kindsOf(rows) {
  const kinds = new Map();
  for (const row of rows)
    for (const [was, is] of changesOf(row)) {
      const change = was === undefined ? "gained" : is === undefined ? "lost" : "reworded";
      const key = JSON.stringify([was?.kind, is?.kind]);
      if (!kinds.has(key))
        kinds.set(key, { change, count: 0, lost: was?.text, gained: is?.text, scripts: [] });
      const kind = kinds.get(key);
      kind.count += 1;
      if (kind.scripts.at(-1) !== nameOf(row)) kind.scripts.push(nameOf(row));
    }
  return [...kinds.values()].sort((a, b) => b.count - a.count);
}

const some = (names) =>
  `${names.slice(0, NAMED).join(", ")}${names.length > NAMED ? `, and ${names.length - NAMED} more` : ""}`;

/** `rows` by the text `of` gives each, as `<text>: <count>: <the first names>`; those it gives none are left out. */
function linesBy(rows, of) {
  const by = new Map();
  for (const row of rows)
    for (const text of new Set([of(row)].flat()))
      if (text !== undefined) by.set(text, [...(by.get(text) ?? []), nameOf(row)]);
  return [...by].map(([text, names]) => `${text}: ${names.length}: ${some(names)}`);
}

/** The patch of `--patch`: its file, and the sha256 the queue records of it. */
function patchOf(option) {
  const file = path.resolve(option);
  try {
    return { file, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
  } catch (error) {
    throw new Usage(`--patch: ${error.message}`);
  }
}

export function messages({ positional: [from, to, ...rest], options }) {
  const { owner, onto } = options;
  const patched = options.patch !== undefined;
  if (
    patched !== (onto !== undefined) ||
    patched !== (to === undefined) ||
    rest.length > 0 ||
    owner === undefined
  )
    throw usage("messages");
  const [base, head] = [from ?? onto, to ?? onto].map((ref) =>
    git("rev-parse", "--verify", `${ref}^{commit}`),
  );
  const patch = patched ? patchOf(options.patch) : undefined;
  const commits = { base, head, ...(patched && { patch }) };
  const json = jsonWriter(options.json);
  const sources = scripts();
  const campaign = `messages-${head.slice(0, 10)}${patched ? `-p${patch.sha256.slice(0, 8)}` : ""}`;
  const ids =
    options.jobs?.split(",") ??
    queued(campaign, owner, commits, sources, {
      dry: options.dry,
      perJob: PER_JOB,
      atOnce: AT_ONCE,
    });
  if (ids === null) return 0;
  const cases = process.env.CASES_JSON;
  const trees = patched
    ? `${base} --patch ${quoted(patch.file)} --onto ${head}`
    : `${base} ${head}`;
  const again = `${cases === undefined ? "" : `CASES_JSON=${quoted(cases)} `}node tools/compiler-replay.mjs messages ${trees} --owner ${owner} ${options.json === undefined ? "" : `--json ${quoted(options.json)} `}--jobs ${ids.join(",")}`;
  const { rows, short } = rowsOf(campaign, owner, ids, sources, {
    again,
    given: options.jobs !== undefined,
    // (a patched head is no commit of the job's record: the campaign names it, `endedOf`)
    commits: patched ? { base } : { base, head },
  });
  const made = rows.filter(({ failed }) => failed === undefined);
  const differs = ({ base: was, head: is, apart }) => was !== is || Object.keys(apart).length > 0;
  const differing = made.filter(({ runs }) => runs.some(differs));
  const kinds = kindsOf(differing);
  const has = (row, ...parts) =>
    row.runs.some(({ apart }) => parts.some((part) => Object.hasOwn(apart, part)));
  const alike = differing.filter((row) => !has(row, "errors and warnings"));
  const silent = new Map();
  for (const { runs } of made) {
    const { base: was } = runs.at(-1);
    if (runs.some(differs) || /^(?:plan|errors)$/u.test(was)) continue;
    const [how] = was.split(":", 1);
    silent.set(how, (silent.get(how) ?? 0) + 1);
  }
  const lines = [
    `base ${base} | head ${head}${patched ? ` WITH THE PATCH ${patch.file} (sha256 ${patch.sha256.slice(0, 16)}), not the commit's own` : ""}`,
    `${made.length} of ${rows.length} scripts compared, ${differing.length} differ`,
    ...linesBy(
      rows.filter(({ failed }) => failed !== undefined),
      ({ failed }) => `not made: ${failed}`,
    ),
    // (alike without having been compared: what the route declines, or an error of the compiler, has no messages)
    ...(silent.size > 0
      ? [`no messages on either tree: ${[...silent].map(([how, n]) => `${n} ${how}`).join(", ")}`]
      : []),
    ...kinds
      .slice(0, KINDS)
      .flatMap(({ change, count, lost, gained, scripts: names }) => [
        `${change}: ${count} in ${names.length} scripts: ${some(names)}`,
        ...(lost === undefined ? [] : [`  - ${lost}`]),
        ...(gained === undefined ? [] : [`  + ${gained}`]),
      ]),
    ...(kinds.length > KINDS ? [`and ${kinds.length - KINDS} more kinds (--json)`] : []),
    ...linesBy(differing, ({ runs }) =>
      runs.flatMap(({ base: was, head: is }) =>
        was === is ? [] : [`ends otherwise, base ${was} | head ${is}`],
      ),
    ),
    ...linesBy(alike, (row) =>
      has(row, "plan", "checks") ? "another plan, the same messages" : undefined,
    ),
    ...linesBy(alike, (row) =>
      has(row, "diagnostics") ? "the same messages, another span, fix or order" : undefined,
    ),
  ];
  process.stdout.write(lines.map((line) => `${line}\n`).join(""));
  json({
    base,
    ...(patched ? { onto: head, patch } : { head }),
    compared: made.length,
    kinds,
    differing,
  });
  if (short.length > 0 || made.length < rows.length) return 3;
  return differing.length === 0 ? 0 : 1;
}
