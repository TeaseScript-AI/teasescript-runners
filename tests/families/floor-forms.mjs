// node tests/families/floor-forms.mjs --members [--tree <dir>]
// #4006, #4007: the members of the proof transport and of the receiving decision
// (`tests/helpers/type-core/floor-forms-members.ts`, from this checkout's build):
// one JSON line per member, its tags; with `--tree`, each member compiled and run on that tree's build in the four
// held modes (`differential.mjs`), with the candidate's answers (each run's end, or the compile errors) and its checks
// by line. Exit 0 once every line is written, 2 for a refused usage or a build that lacks the helper.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const at = args.indexOf("--tree");
const tree = at < 0 ? null : args[at + 1];
if (!args.includes("--members") || (at >= 0 && tree === undefined)) {
  console.error("usage: node tests/families/floor-forms.mjs --members [--tree <dir>]");
  process.exit(2);
}
const helper = join(here, "../../dist/tests/helpers/type-core/floor-forms-members.js");
let members;
try {
  ({ members } = await import(pathToFileURL(helper).href));
} catch (error) {
  console.error(
    `floor-forms: no built helper at ${helper} (${error.message}): build this checkout first`,
  );
  process.exit(2);
}
const list = members();
if (tree === null) {
  for (const member of list) console.log(JSON.stringify({ name: member.name, ...member.tags }));
  process.exit(0);
}
const work = mkdtempSync(join(tmpdir(), "floor-forms-"));
try {
  const cases = join(work, "cases.jsonl");
  const out = join(work, "records.jsonl");
  writeFileSync(
    cases,
    list
      .map((m) =>
        JSON.stringify({ name: m.name, source: m.source, globals: m.globals, runs: m.runs }),
      )
      .join("\n") + "\n",
  );
  const ran = spawnSync(
    process.execPath,
    [join(here, "differential.mjs"), resolve(tree), cases, "--out", out],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  if (ran.status !== 0) process.exit(ran.status ?? 2);
  const byName = new Map(list.map((m) => [m.name, m]));
  for (const line of readFileSync(out, "utf8").split("\n")) {
    if (line === "") continue;
    const record = JSON.parse(line);
    const answers = record.candidate.modes.map((mode) =>
      answerOf(mode, record.case.files[0].source),
    );
    const texts = new Set(answers.map((answer) => JSON.stringify(answer)));
    console.log(
      JSON.stringify({
        name: record.name,
        ...byName.get(record.name).tags,
        modes: texts.size === 1 ? "agree" : "differ",
        ...answers[0],
      }),
    );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

/** A mode's answer: its compile errors, or each run's end (a failure's code at its line) and the plan's checks by line. */
function answerOf(mode, source) {
  if ("threw" in mode) return { threw: true };
  const line = (offset) => source.slice(0, offset).split("\n").length;
  const errors = (mode.diagnostics ?? []).filter((d) => d.severity === "error");
  if (errors.length > 0 || mode.plan === null)
    return { errors: errors.map((d) => `${d.code}@${d.line}`) };
  const checks = [...new Set(mode.plan.checks.map((c) => `${c.line}:${c.type ?? c.field}`))].sort();
  const ends = (mode.runs ?? []).map((run) => {
    if ("threw" in run) return "threw";
    if (!run.failure) return `said:${(run.said ?? []).map((s) => s.text).join(",")}`;
    const [code, rest = ""] = run.failure.split("@");
    const offset = rest.split(":")[0];
    return /^\d+$/u.test(offset) ? `${code}@${line(Number(offset))}` : code;
  });
  return { checks, ends };
}
