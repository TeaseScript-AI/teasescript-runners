import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { queueThatRuns, ROOT, tool } from "./test-fixtures.mjs";

/**
 * A built tree's modules, as `packages.mjs` loads them. A word in a package says in what the head's run differs from the
 * base's, where the code below looks for it; both trees decline `both`, whose work differs as that of `work` does. With
 * `DIES` set an analysis ends its process, and with `MORE` it charges what the replay did not.
 */
const modules = (head) => ({
  "src/compiler.js": `export function compileProjectWithBackend(files, options, backend) {
  const { source } = files[0];
  const outcome = backend.analyze({ files });
  outcome.facts();
  if ((${head} && source.includes("refuse")) || source.includes("both")) throw Object.assign(new Error("secretB"), { name: "CandidateOutsideSlice", what: "secretB", site: { file: 0, start: 1, end: 2 } });
  const moved = ${head} && source.includes("plan");
  // (the last key as one that the script works out: a word of the compiler's code, and nowhere in the package)
  const own = { [moved ? "secretB" : "secretA"]: 5678, line: moved ? 1234 : 5678, ...(moved && { workedOut: 9 }) };
  return { plan: { version: ${head ? 2 : 1}, steps: [{ ...own, on: moved, span: { so: moved ? 8 : 7 } }] }, diagnostics: [] };
}
`,
  "src/type-inference/core/budget.js": `export class WorkLedger {
  counts = new Map();
  charge(counter, units = 1) { this.counts.set(counter, (this.counts.get(counter) ?? 0) + units); }
}
`,
  "src/type-inference/core/answers.js": `import { WorkLedger } from "./budget.js";
class Answers {
  constructor(files) { this.source = files[0].source; this.budget = new WorkLedger(); this.diagnostics = []; this.checks = []; }
  at() { return null; }
}
export function analyseCore({ files }) {
  if (process.env.DIES) process.exit(7);
  const answers = new Answers(files);
  if (process.env.MORE) answers.budget.charge("late", 1);
  const has = (word) => ${head} && answers.source.includes(word);
  const names = has("order") ? ["joins", "reads"] : ["reads", "joins"];
  const more = has("work") || has("both") ? 1052 : 1000;
  for (const name of names) answers.budget.charge(name, name === "reads" ? more : 1000);
  if (answers.source.includes("sizes"))
    for (const units of has("sizes") ? [1, 3] : [2, 2]) answers.budget.charge("joins", units);
  if (has("ask")) answers.at();
  return answers;
}
`,
  "src/type-inference/core/backend.js": `import { analyseCore } from "./answers.js";
const of = (request) => { analyseCore(request); return { checked: { outcome: "plan" }, facts: () => null }; };
export const CORE_BACKEND = { name: "core", analyze: of };
export const coreOutcome = of;
`,
  "src/type-inference/core/check-result/check-result.js": `export const checkedResult = ({ source, budget }) => {
  budget.charge("checks", ${head} && source.includes("work") ? 9 : 7);
  return { outcome: "plan" };
};
`,
  "src/type-inference/core/items.js":
    "export const fields = { offset, route, place, obligations, items, occurrences, tag, cert, keptType, target, path, empty, may, def, rule, shown, kinds, value, member, password };\n",
  "tests/helpers/type-core-analysis.js": `export const coreRequest = (files) =>
  ${head} && files[0].source.includes("skip") ? null : { files };
`,
  "tests/helpers/type-core-oracles-answers.js": `export function everyAnswer({ source }) {
  const has = (word) => ${head} && source.includes(word);
  const tagOf = (offset) => (has("tags") ? (offset === 10 ? "may" : "def") : "empty");
  const itemAt = (offset) => ({ tag: tagOf(offset), cert: "may", ...(has("mark") && { keptType: true }), target: has("text") ? "secretB" : "secretA" });
  const at = (offset) => [offset, "secretA", { id: 3, path: ["secretA"] }, [], [itemAt(offset)]];
  // (a mixed diagnostic: its \`shown\` holds property names, a rule's value is a number the script writes)
  const rule = has("rule") ? { shown: { kinds: ["password"] }, value: 1234 } : { shown: { kinds: ["member"] }, value: 5678 };
  const diagnostics = source.includes("rule") ? [{ kinds: ["may"], rule }] : [];
  return JSON.stringify({ outcome: "plan", diagnostics, checks: [], occurrences: [at(10), at(20)] });
}
`,
  "tests/helpers/type-core-held-host.js":
    'export const HELD_MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"].map((name) => ({ name, run: (f) => f() }));\n',
});

const labelOf = (name) => createHash("sha256").update(name).digest("hex").slice(0, 12);
/** What no output may hold: a package's name, and texts, numbers and a property that it writes. */
const PRIVATE = /Rainy|secret|password|workedOut|1234|5678/u;

test("apart-packages makes each package that a replay's evidence has apart again and prints which answers and which counters differ, base beside head, with nothing of the package's text; apart and a campaign without a plan name it (#9506)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-apart-packages-"));
  try {
    const calls = queueThatRuns(home, home);
    const write = (file, text) => {
      mkdirSync(dirname(join(home, file)), { recursive: true });
      writeFileSync(join(home, file), text);
    };
    for (const tree of ["base", "head"]) {
      write(`${tree}/package.json`, '{"type":"module"}\n');
      for (const [file, text] of Object.entries(modules(tree === "head")))
        write(`${tree}/dist/${file}`, text);
      mkdirSync(join(home, tree, "tests"));
      symlinkSync(join(ROOT, "tests/families"), join(home, tree, "tests/families"));
    }
    // (each package's name, and words of its text, in no output)
    const words = "alike mark work order sizes text tags rule plan ask refuse both skip".split(" ");
    const names = words.map((word) => `Rainy ${word}`);
    for (const [k, word] of words.entries())
      write(
        `k/${names[k]}/main.tease`,
        `say "${word} secretA secretB password line so empty items"\n`,
      );
    const env = { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}` };
    const step = (args, more = {}) => {
      const ran = spawnSync(process.execPath, [tool, ...args, "--owner", "o"], {
        encoding: "utf8",
        env: { ...env, ...more },
      });
      // (this test's own folder, whose path can hold any digits: a queue job's number)
      assert.doesNotMatch(ran.stdout.replaceAll(home, ""), PRIVATE);
      return ran;
    };
    const asked = ["--areas", "", "--no-checks", "--two-trees", "--package-shards", "1"];
    const evidence = ["evidence", "HEAD", "HEAD", "--campaign", "r-evidence", ...asked];
    const queued = step([...evidence, "--packages", join(home, "k")]);
    assert.equal(queued.status, 0, queued.stderr);

    const json = join(home, "out.json");
    const { status, stdout, stderr } = step(["apart-packages", "r", "--json", json]);
    assert.equal(status, 1, stderr);
    assert.doesNotMatch(readFileSync(json, "utf8"), PRIVATE);
    const [counted, ...lines] = stdout.trimEnd().split("\n");
    assert.match(counted, /^12 packages of r-evidence, 1 not made again or not shown as recorded/u);
    const of = (word) => {
      const label = labelOf(`Rainy ${word}`);
      const from = lines.findIndex((line) => line.startsWith(`${label}: `));
      const own = lines.slice(from);
      const next = own.findIndex((line) => /^\w/u.test(line) && !line.startsWith(label));
      return own.slice(0, next === -1 ? undefined : next).map((line) => line.replace(label, "P"));
    };
    assert.deepEqual(of("mark"), [
      "P: answered (analysis, all 4 modes, recorded: answers)",
      "  answers: 2 places",
      "    2 × .occurrences[].items[].keptType: none | true, first at .occurrences[0].items[0].keptType",
    ]);
    assert.ok(lines.includes("  answers .occurrences[].items[].keptType: in 1 package, 2 places"));
    // (an analysis's own work as its record has it, before its checked result's; a compile's is all its charges)
    const reads = "    reads: 1,000 | 1,052";
    assert.deepEqual(of("work"), [
      "P: answered (analysis, all 4 modes, recorded: counts)",
      "  work: 2,000 | 2,052 units",
      reads,
      "  all charges: 2,007 | 2,061 units in 3 | 3 charges",
      "P: plan (compile, all 4 modes, recorded: trace)",
      "  all charges: 2,000 | 2,052 units in 2 | 2 charges",
      reads,
    ]);
    assert.match(
      of("order")[1],
      /^ {2}all charges: .* 3 charges, in another order or of other sizes$/u,
    );
    assert.match(
      of("sizes")[1],
      /^ {2}all charges: .* 5 charges, in another order or of other sizes$/u,
    );
    // (a route that both trees refuse is none that the report compares)
    assert.deepEqual(
      of("both").filter((line) => line.startsWith("P")),
      [
        "P: answered (analysis, all 4 modes, recorded: counts)",
        "P: declined (compile, all 4 modes, recorded: trace)",
      ],
    );
    assert.match(of("skip")[0], /^P: base answered \| head unparsed \(analysis, /u);
    assert.match(
      of("text")[2],
      /^ {4}2 × \.occurrences\[\]\.items\[\]\.target: "\[text \d+\]" \| "\[text \d+\]"/u,
    );
    // (two changes at one path of a run are two places; a property's name in a diagnostic is none of the compiler's words)
    assert.ok(lines.includes("  answers .occurrences[].items[].tag: in 1 package, 2 places"));
    assert.ok(of("tags").some((line) => line.includes('.items[].tag: "empty" | "def"')));
    assert.deepEqual(
      of("rule")
        .slice(2)
        .map((line) => line.replace(/,.*/u, "").replace(/\d+\]/gu, "n]")),
      [
        '    1 × .diagnostics[].rule.shown.kinds[]: "[text n]" | "[text n]"',
        '    1 × .diagnostics[].rule.value: "[number n]" | "[number n]"',
      ],
    );
    const [ends, places, ...ways] = of("plan");
    assert.deepEqual(
      [ends, places, ways.length],
      ["P: plan (compile, all 4 modes, recorded: plan)", "  plan: 6 places", 5],
    );
    // (an offset is shown, but no number, boolean or name that can be the script's)
    const shown = ways.map((way) => way.replace(/,.*/u, "").replace(/\d+\]/gu, "n]"));
    assert.deepEqual(shown.toSorted(), [
      '    1 × .steps[].[text]: "[number n]" | "[number n]"',
      '    1 × .steps[].[text]: "[number n]" | none',
      '    1 × .steps[].on: "[boolean n]" | "[boolean n]"',
      "    1 × .steps[].span.so: 7 | 8",
      '    2 × .steps[].[text]: none | "[number n]"',
    ]);
    const unshown =
      "  NOT SHOWN: the replay recorded questions, and nothing of that kind differs here";
    assert.deepEqual(of("ask"), [
      "P: answered (analysis, all 4 modes, recorded: questions)",
      unshown,
      "P: plan (compile, all 4 modes, recorded: questions)",
      unshown,
    ]);
    assert.match(of("refuse")[0], /^P: base plan \| head declined \(compile, all 4 modes, /u);

    // (its jobs read again, for one package alone; one whose process ends; one that is not apart)
    const [, ...waited] = calls().findLast(([first]) => first === "wait");
    const ids = waited.slice(0, waited.indexOf("--max")).join(",");
    const jobs = step(["apart-packages", "r-evidence", "--jobs", ids]);
    assert.equal(jobs.stdout, stdout);
    const one = ["apart-packages", "r-evidence", "--place"];
    const work = step([...one, labelOf("Rainy work")]);
    assert.equal(work.status, 0, work.stderr);
    assert.match(work.stdout, /^1 package of r-evidence, 0 not made/u);
    assert.equal(step([...one, labelOf("Rainy alike")]).status, 1);
    const other = step([...one, labelOf("Rainy work")], { MORE: "1" });
    assert.equal(other.status, 1);
    assert.match(
      other.stdout,
      /^ {2}NOT AS RECORDED: the base's run charges otherwise than the replay's$/mu,
    );
    const died = step([...one, labelOf("Rainy mark")], { DIES: "1" });
    assert.equal(died.status, 1);
    assert.match(
      died.stdout,
      new RegExp(`^${labelOf("Rainy mark")}: not made again: exit 7$`, "mu"),
    );

    // (what sends a reader here: `apart` of the evidence alone, which has no plan)
    const apart = step(["apart", "r-evidence"]);
    assert.equal(apart.status, 2);
    assert.match(
      apart.stderr,
      /no plan job: a campaign `evidence` queued without the set: .*`apart-packages`/u,
    );

    // (a package of other files than the replay read, and then the evidence's records or their summary lost)
    write("k/Rainy mark/main.tease", 'say "text"\n');
    const changed = step([...one, labelOf("Rainy mark")]);
    assert.equal(changed.status, 1);
    assert.match(
      changed.stdout,
      /: not made again: its files are not those that the replay read$/mu,
    );
    const shard = join(home, "jobs/results/o/r-evidence-packages");
    const out = join(shard, readdirSync(shard)[0], "out");
    for (const file of ["packages.jsonl", "packages.log"]) {
      rmSync(join(out, file));
      const lost = step(["apart-packages", "r"]);
      assert.equal(lost.status, 3, file);
      assert.match(lost.stdout, /^no package of r-evidence that was compared differs\nnot read: /u);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
