import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root.
const root = fileURLToPath(new URL("../../..", import.meta.url));
const tools = join(root, "tools/moment-table");

const CORE = "src/type-inference/core";
const HELPERS = "tests/helpers/type-core";
const real = (path: string) => JSON.stringify(pathToFileURL(join(root, "dist", path)).href);
/** What a script's first variable is called where the head's walk goes wrong in it, and what goes wrong. */
const FAULTS = `{
  planted: ({ found: { took } }, [first, second, third]) => {
    took.set(first, took.get(second));
    if (third === undefined) return;
    took.set(third, { ...took.get(third), text: "secret" });
    process.stdout.write("secret");
    process.stderr.write("secret");
  },
  thrower: (moments) => { moments.mayHold = () => { throw new Error("secret"); }; },
  longer: ({ found: { seen } }) => {
    const [[place], [, value]] = [...seen].filter(([, { length }]) => length > 0);
    seen.set(place, value);
  },
  partly: (moments) => {
    const ask = moments.mayHold.bind(moments);
    moments.mayHold = (place, path) => ask(place, path[0] === "points" ? ["none"] : path);
  },
  further: ({ found: { took } }, [first]) => took.set(first, { ...took.get(first), further: undefined }),
  dearer: (moments, places, work) => work.charge("momentSteps"),
  endless: (moments, places, work) => { try { work.charge("momentSteps"); } catch {} },
}`;
/** The head's modules that differ from this build's: a walk with the faults, an audit that finds one, and few rows. */
const HEAD = {
  [`${CORE}/moments/moments.js`]: `
import { momentsOf as made } from ${real(`${CORE}/moments/moments.js`)};
export const momentsOf = (program, definitions) => {
  const moments = made(program, definitions);
  const variables = program.places.filter(({ kind }) => kind.kind === "binding" && kind.declared === "let");
  (${FAULTS})[variables[0]?.kind.name]?.(moments, variables.map(({ id }) => id), program.work);
  return moments;
};`,
  [`${HELPERS}/moment-audit.js`]: `
import { audit as made } from ${real(`${HELPERS}/moment-audit.js`)};
export { auditedWalk } from ${real(`${HELPERS}/moment-audit.js`)};
export const audit = (...asked) => {
  const { found, compared } = made(...asked);
  return { found: [...found, "stop: secret at 0:1", "late: secret at a block"], compared: { ...compared, stop: 7, late: 1 } };
};`,
  [`${HELPERS}/moment-rows.js`]: `
export const ROW_HOST_VALUES = {};
export const MOMENT_ROWS = [{ script: \`say "x"
let planted = { kinds: 1, lost: "a", narrower: 1.5, wider: 1 }
let other = { kinds: true, gained: "a", narrower: 1, wider: 1.5 }\` }];`,
  [`${HELPERS}/type-core-flow-programs.js`]: "export const FLOW_PROGRAMS = [], HOST_GLOBALS = [];",
  ...Object.fromEntries(
    Object.entries({
      "work-gates": "WORK_FAMILIES",
      narrowing: "NARROWING_FAMILIES",
      admission: "ADMISSION_FAMILIES = [], JOIN_REACH_FAMILIES",
      candidates: "HOT_CANDIDATE_FAMILIES",
      inherited: "INHERITED_FIELD_FAMILIES",
    }).map(([file, names]) => [`${HELPERS}/families/${file}.js`, `export const ${names} = [];`]),
  ),
};

test("a planted difference in one place of the walk's table is reported with its script, its place and what became of each answer, a package's without a word of it", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "moment-table-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  write("head/package.json", '{ "type": "module" }');
  for (const path of [
    "src/compiler.js",
    `${CORE}/program.js`,
    `${CORE}/definitions.js`,
    `${CORE}/moments/values.js`,
    `${HELPERS}/type-core-flow-oracle.js`,
  ])
    write(`head/dist/${path}`, `export * from ${real(path)};`);
  for (const [path, text] of Object.entries(HEAD)) write(`head/dist/${path}`, text);
  write("set/A title/main.tease", 'call "part.tease"\nexit\n');
  write(
    "set/A title/part.tease",
    'let planted = [{ secret: 1 }]\nlet other = [{ secret: "x" }]\nlet kept = 1\n',
  );
  write("set/B title/main.tease", "let thrower = 1\nexit\n");
  const script = (name: string, source: string) => ({
    name,
    files: [{ path: "main.tease", source }],
    options: {},
  });
  write(
    "asked.json",
    JSON.stringify({
      run: "one",
      title: "this build and a head with faults",
      packages: join(folder, "set"),
      scripts: [
        script("the whole answer", "let planted = 1\nlet other = true"),
        script("a longer list", "let longer = [1]\nlet other = [1, 1]"),
        script("an answer about a part alone", "let partly = { points: 1 }"),
        script("a field that only the head has", "let further = 1"),
        script("costs more", "let dearer = 1\nsay dearer"),
        script("does not stop", "let endless = 1\nsay endless"),
        script("does not compile", "let = 1"),
      ],
    }),
  );
  // (the queue's results, as its jobs leave them)
  const [first, second, foreign] = ["0".repeat(14), "1".repeat(14), "2".repeat(14)];
  const leave = (id: string, rows: string) => {
    write(`jobs/results/me/campaign/${id}/meta.json`, '{ "outcome": "done", "exit": 0 }');
    write(`jobs/results/me/campaign/${id}/out/rows.jsonl`, rows);
  };
  for (const [shard, id] of [first, second].entries()) {
    const ran = spawnSync(
      process.execPath,
      [
        join(tools, "compare.mjs"),
        root,
        join(folder, "head"),
        join(folder, "asked.json"),
        `${shard}/2`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(ran.status, 0, ran.stderr);
    assert.doesNotMatch(ran.stdout + ran.stderr, /secret|[AB] title/u);
    leave(id, ran.stdout);
    // (the same shard of a run that asked for the same)
    leave(foreign, ran.stdout.replace('"run":"one"', '"run":"another"'));
  }
  mkdirSync(join(folder, "bin"));
  writeFileSync(join(folder, "bin/sx-job"), "#!/bin/sh\n", { mode: 0o755 });
  const report = (jobs: readonly string[]) =>
    spawnSync(
      process.execPath,
      [join(tools, "run.mjs"), "--owner", "me", "--jobs", jobs.join(",")],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: folder,
          PATH: `${join(folder, "bin")}${delimiter}${process.env.PATH}`,
        },
      },
    );

  const whole = report([first, second]);
  const [hash, thrower] = ["A title", "B title"].map((name) =>
    createHash("sha256").update(name).digest("hex").slice(0, 12),
  );
  // (how many places and steps the walk makes of these scripts is not what is tested)
  assert.equal(
    whole.stdout.replaceAll(/\d+(?= places)|(?<= of )\d+(?=,|$)|\d+ to \d+/gmu, "N"),
    `this build and a head with faults
the same table: 3 scripts (N places)
no table on either tree (no program): 1 script
NOT COMPARED, as it throws: 1 package
  ${thrower}: threw Error
ANOTHER TABLE, base | head: 5 scripts (N places) and 1 package (N places)
 LOST, now not known: 2 answers in 2 scripts
  row 0: 1 answer
    ever main.tease:2:1, property lost: string | not known
  an answer about a part alone: 1 answer
    ever main.tease:1:1, property points: integer | not known
 OTHER KINDS, some more and some less: 3 answers in 2 scripts and 1 package
  row 0: 1 answer
    ever main.tease:2:1, property kinds: integer | boolean
  the whole answer: 1 answer
    ever main.tease:1:1: integer | boolean
  ${hash}: 1 answer
    ever file 2:1:1, element, a property: integer | string
 NARROWER, less may arrive: 1 answer in 1 script
  row 0: 1 answer
    ever main.tease:2:1, property narrower: number | integer
 WIDER, more may arrive: 1 answer in 1 script
  row 0: 1 answer
    ever main.tease:2:1, property wider: integer | number
 GAINED, was not known: 1 answer in 1 script
  row 0: 1 answer
    ever main.tease:2:1, property gained: not known | string
 no other answer, another value inside: N places in 2 scripts and 1 package
  a longer list: 1 place
    now main.tease:1:14, cells 1, there: none | some (list)
  a field that only the head has: 1 place
    ever main.tease:1:1, further: none | some (integer)
  ${hash}: 1 place
    ever file 2:3:1, text: none | some (integer)
MORE steps: 2 scripts
  costs more: N
  does not stop: N
with the fewer steps as the limit: 1 of 2 as they must
WRONG at that limit, base | head: 1 script
  does not stop: its table | its table, not stopped at work
the audit of the head, 1 package: FINDINGS in 1 package; by rule, of the values it compared: left 0 of N, anew 0 of N, stop 1 of N, late 1 of N, back 0 of N, ever 0 of N, again 0 of N
  ${hash}: 2 findings
    stop file 1:2
    late a block
`,
    whole.stderr,
  );
  assert.equal(whole.status, 1);
  for (const jobs of [[first], [first, foreign]]) {
    const refused = report(jobs);
    assert.deepEqual([refused.status, refused.stdout], [3, ""]);
  }
});
