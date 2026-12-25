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

/** A walk that answers otherwise about an expression, by its text and the path asked of it. */
const FAULTY = `
import { momentsOf as made } from ${real(`${CORE}/moments/moments.js`)};
const known = (...kinds) => ({ answer: "known", kinds, outside: false, unsettled: false, unasked: false, unmet: false });
const FAULTS = {
  '"lost" ': { answer: "not known" },
  '"wrong" ': known("integer"),
  '"wider" ': known("null", "string"),
  '{ index: "aside" } \\'index': known("integer"),
};
export const momentsOf = (program, definitions) => {
  const moments = made(program, definitions);
  const now = moments.now.bind(moments);
  moments.now = (place, path = []) => {
    const { site } = program.place(place);
    const asked = \`\${site === null ? "" : program.textAt(site)} \${path.join(".")}\`;
    return asked in FAULTS ? { when: "now", ...FAULTS[asked] } : now(place, path);
  };
  return moments;
};`;
/** A queue that answers at once: on this build, or on the faulty one where the patch says so. */
const QUEUE = `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const { copyFileSync, mkdtempSync, readFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const words = process.argv.slice(2);
while (words.length > 0) {
  const end = words.indexOf("and");
  const question = words.splice(0, end < 0 ? words.length : end + 1).filter((word) => word !== "and");
  const [files, args] = [question.slice(1, question.indexOf("--on")), question.slice(question.indexOf("--") + 1)];
  const patch = question[question.indexOf("--patch") + 1];
  const faulty = patch !== "none" && readFileSync(patch, "utf8").includes("+// faulty");
  const [cwd, out] = ["asked-", "out-"].map((name) => mkdtempSync(join(process.env.QUEUE, name)));
  for (const file of files) copyFileSync(file, join(cwd, basename(file)));
  const env = { ...process.env, SX_TREE: faulty ? join(process.env.QUEUE, "faulty") : ${JSON.stringify(root)}, OUT: out };
  const ran = spawnSync(process.execPath, [basename(files[0]), ...args], { cwd, env, stdio: "inherit" });
  if (ran.status !== 0) process.exit(5);
  console.log(\`Files in \${out} (kept 2 days): rows.json\`);
}
`;

test("each version's answer to a question stands beside what the run brought, and an answer that is lost or that the run contradicts fails", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "moment-table-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  write("faulty/package.json", '{ "type": "module" }');
  for (const path of [
    "src/compiler.js",
    "src/expression-children.js",
    "src/runtime/chain/session.js",
    "src/runtime/native/values/codec.js",
    "src/runtime/operations/timed-work.js",
    "src/values/value-kinds.js",
    `${CORE}/backend.js`,
    `${CORE}/definitions.js`,
    `${CORE}/program.js`,
    `${CORE}/projection-steps.js`,
    `${HELPERS}/emitted-build.js`,
  ])
    write(`faulty/dist/${path}`, `export * from ${real(path)};`);
  write(`faulty/dist/${CORE}/moments/moments.js`, FAULTY);
  mkdirSync(join(folder, "bin"));
  writeFileSync(join(folder, "bin/sx-ask"), QUEUE, { mode: 0o755 });

  // (the repository: its walk, then a commit that changes how a plan is loaded, which needs a build of its own)
  const git = (...args: readonly string[]) => {
    const who = ["-c", "user.name=test", "-c", "user.email=test@localhost"];
    const ran = spawnSync("git", [...who, ...args], {
      cwd: join(folder, "repo"),
      encoding: "utf8",
    });
    assert.equal(ran.status, 0, ran.stderr);
    return ran.stdout;
  };
  write(`repo/${CORE}/moments/moments.ts`, "// the walk\n");
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "--message=one");
  write(`repo/${CORE}/moments/moments.ts`, "// faulty\n");
  write("faulty.patch", git("diff"));
  git("checkout", "--quiet", ".");
  write(`repo/${HELPERS}/emitted-build.ts`, "// loads a plan\n");
  git("add", ".");
  git("commit", "--quiet", "--message=two");
  write("walk/moments.ts", "// faulty\n");
  write(
    "cases.mjs",
    `export const HOST = { gift: "tea" };
export const cases = [
  {
    name: "cards",
    script: 'let first = "lost"\\nlet second = "wrong"\\nlet third = "wider"\\nlet fourth = { index: "aside" }\\nlet fifth: string = gift\\nexit',
    ask: [["now", "first", "", "string"], ["now", "second"], ["now", "third"], ["ever", "fifth", "", "string|null / string|unasked"], ["ever", "fourth", "index", "integer"], ["now", "sixth"]],
  },
  { name: "no script", script: "let = 1", ask: [["now", "first"]] },
];`,
  );
  write(
    "cases.json",
    JSON.stringify([
      {
        name: "calls",
        source:
          "function same(x) { return x }\nfunction other(x) { return x }\nlet got = same(given)\nexit",
        // (a second host value gives the places of that compile other numbers)
        inputs: [{ globals: { given: 1 } }, { globals: { given: "a", second: 2 } }],
        ask: [
          ["result", "same"],
          ["ever", "x"],
        ],
      },
    ]),
  );
  write(
    "misspelt.json",
    '[{ "name": "misspelt", "source": "let a = 1", "ask": [["now", "a", "", "integr"]] }]',
  );
  const ask = (cases: string, ...versions: readonly string[]) =>
    spawnSync(
      process.execPath,
      [
        join(tools, "ask.mjs"),
        "--cases",
        join(folder, cases),
        ...versions.flatMap((version) => ["--version", version]),
      ],
      {
        cwd: join(folder, "repo"),
        encoding: "utf8",
        env: {
          ...process.env,
          QUEUE: folder,
          PATH: `${join(folder, "bin")}${delimiter}${process.env.PATH}`,
        },
      },
    );

  const [one, two] = ["HEAD~1", "HEAD"].map((name) => git("rev-parse", name).slice(0, 10));
  const patch = `patch=HEAD~1+${join(folder, "faulty.patch")}`;
  const walk = `folder=${join(folder, "walk")}`;
  const whole = ask("cases.mjs", "base=HEAD~1", patch, walk, "watch=HEAD");
  assert.equal(
    whole.stdout,
    `base: on ${one}
patch: on ${one} with a change laid on it
folder: on ${one} with a change laid on it
watch: on ${two}
2 scripts, 7 questions
base: 1 WRONG, 1 NO SUCH VALUE, 4 known, 1 open, 1 of 2 scripts played
patch: 2 WRONG, 1 LOST, 1 NO SUCH VALUE, 1 OTHER, 1 known, 1 open, 1 WRONG at places not asked, 1 of 2 scripts played
folder: 2 WRONG, 1 LOST, 1 NO SUCH VALUE, 1 OTHER, 1 known, 1 open, 1 WRONG at places not asked, 1 of 2 scripts played
watch: 1 WRONG, 1 NO SUCH VALUE, 4 known, 1 open, 1 of 2 scripts played
WRONG in patch, folder | cards: now main.tease:4:14, 'index: the run brings string, not integer
NO TABLE in base, patch, folder, watch | no script: TSP013
WRONG in patch, folder | cards: now second | run string | base: string | patch: integer | folder: integer | watch: string
WRONG in base, patch, folder, watch | cards: ever fourth.index | run string, expected integer | base: string | patch: string | folder: string | watch: string
LOST in patch, folder | cards: now first | run string | base: string | patch: not known | folder: not known | watch: string
NO SUCH VALUE in base, patch, folder, watch | cards: now sixth | no run shows it | base: no such value | patch: no such value | folder: no such value | watch: no such value
OTHER in patch, folder | cards: now third | run string | base: string | patch: null|string | folder: null|string | watch: string
cards: ever fifth | run string, expected string|null / string|unasked | base: string | patch: string | folder: string | watch: string
no script: now first | no run shows it | base: no table | patch: no table | folder: no table | watch: no table
`,
    whole.stderr,
  );
  assert.equal(whole.status, 1);

  const right = ask("cases.json", "HEAD");
  assert.equal(
    right.stdout,
    `HEAD: on ${two}
1 script, 2 questions
HEAD: 2 known, 1 of 1 script played
calls: result same | run integer|string | HEAD: null|outside
calls: ever x (the first of 2, main.tease:1:15) | run integer|string | HEAD: null|outside
`,
    right.stderr,
  );
  assert.equal(right.status, 0);

  const misspelt = ask("misspelt.json", "HEAD");
  assert.deepEqual([misspelt.status, misspelt.stdout], [2, ""]);
  assert.match(misspelt.stderr, /misspelt: integr is no kind of value/u);

  write("bin/sx-ask", "#!/bin/sh\n");
  const cut = ask("cases.json", "HEAD");
  assert.deepEqual([cut.status, cut.stdout], [3, ""]);
});
