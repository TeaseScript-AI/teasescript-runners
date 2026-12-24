import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { framedRecord, framedText } from "../helpers/families-runner/families-runner-stand-ins.js";

// A replay's shard that reads its base's runs from an earlier run's record and runs its head alone (#7779,
// `tests/families/base-record.mjs`): the set's runner and the packages', on toy trees that log each tree that compiles.

const MODES = ["forward", "reversed"];
/**
 * A built tree both runners load, `at` its place: it appends `at` to the file `COMPILED` names at each compile, and its
 * plans hold the heap they were made in; `apart` compiles otherwise on `head`, `ends` ends the process of `head`, and
 * `one` works past its limit under `ONE=works` and ends its process under `ONE=ends`.
 */
const modules = (at: string): Record<string, string> => ({
  "src/type-inference/core/budget.js": `export class WorkLedger {
  allowance = 1000;
  stopped = null;
  charge() {}
  stop() {}
}
export const ledger = () => new WorkLedger();
export const withTestAllowance = (_allowance, run) => run();
export const withTestDemandAllowance = (_demand, run) => run();
`,
  "src/compiler.js": `import { appendFileSync } from "node:fs";
import { getHeapStatistics } from "node:v8";
import { ledger } from "./type-inference/core/budget.js";
export function compileProjectWithBackend(files, options, backend) {
  const text = files[0].source.trim();
  appendFileSync(process.env.COMPILED, "${at}\\n");
  const one = text === "one" ? process.env.ONE : undefined;
  if (one === "ends" || (text === "ends" && "${at}" === "head")) process.exit(3);
  ledger().charge("frames", one === "works" ? 5000 : 300);
  backend.analyze({ files });
  const apart = text === "apart" && "${at}" === "head";
  const heap = getHeapStatistics().heap_size_limit;
  return { plan: { instructions: [], text, mode: globalThis.mode, apart, heap }, diagnostics: [] };
}
`,
  "src/type-inference/core/backend.js": `export const coreOutcome = () => ({ checked: { diagnostics: [] }, facts: () => [] });
export const CORE_BACKEND = { analyze: coreOutcome };
`,
  "src/type-inference/core/answers.js": `class Answers {
  diagnostics = [];
  checks = [];
  budget = { counts: new Map() };
  at() {}
}
export const analyseCore = () => new Answers();
`,
  "src/type-inference/core/check-result/check-result.js":
    "export const checkedResult = () => ({ checks: [] });\n",
  "tests/helpers/type-core-analysis.js": "export const coreRequest = (files) => ({ files });\n",
  "tests/helpers/type-core-oracles-answers.js": 'export const everyAnswer = () => "answers";\n',
  "tests/helpers/type-core-held-host.js": `export const HELD_MODES = ${JSON.stringify(MODES)}.map((name) => ({
  name,
  run: (f) => {
    globalThis.mode = name;
    try {
      return f();
    } finally {
      globalThis.mode = undefined;
    }
  },
}));
`,
});

function tree(folder: string, at: string): string {
  const root = join(folder, at);
  for (const [file, text] of Object.entries(modules(at))) {
    mkdirSync(join(root, "dist", file, ".."), { recursive: true });
    writeFileSync(join(root, "dist", file), text);
  }
  writeFileSync(join(root, "package.json"), '{ "type": "module" }\n');
  return root;
}

interface Summary {
  readonly base?: string;
}
interface Ran {
  readonly status: number;
  /** Each tree that compiled, once. */
  readonly compiled: readonly string[];
  readonly summary: Summary;
  readonly record: string;
}
type Input = Readonly<Record<string, string>>;
/** What the test changes of a set record: its header's runner and trees, and its rows (`frame-forms.mjs`). */
interface RanBy {
  readonly runner: string;
  readonly helpers: readonly string[];
}
interface SetHeader {
  readonly run: RanBy | undefined;
  readonly trees: readonly { readonly compiled: string | null }[];
  readonly cases: string;
}
interface SetRow {
  readonly name: string;
  readonly key: string;
  readonly modes: readonly unknown[];
  readonly stalled?: unknown;
}

/** A run of `script` as a queue job of the id `job`: its record in the job's `out/`, `meta.json` beside it. */
async function job(
  folder: string,
  id: string,
  script: string,
  args: (record: string) => readonly string[],
  env: Input = {},
): Promise<Ran> {
  const out = join(folder, id, "out");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(folder, id, "meta.json"), JSON.stringify({ id }));
  const log = join(folder, id, "compiled");
  writeFileSync(log, "");
  const record = join(out, "record.jsonl");
  const { status, stdout } = await new Promise<{ status: number; stdout: string }>((done) => {
    const child = execFile(
      process.execPath,
      [resolve(script), ...args(record)],
      { encoding: "utf8", env: { ...process.env, ...env, COMPILED: log } },
      (_error, text, stderr) => done({ status: child.exitCode ?? -1, stdout: `${text}${stderr}` }),
    );
  });
  const last = stdout.split("\n").findLast((line) => line.startsWith("{"));
  assert.ok(last !== undefined, stdout);
  const summary: Summary = JSON.parse(last);
  const compiled = [...new Set(readFileSync(log, "utf8").split("\n"))].filter((at) => at !== "");
  return { status, compiled: compiled.sort(), summary, record };
}

const scratch = (t: TestContext): string => {
  const folder = mkdtempSync(join(tmpdir(), "families-base-record-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};

/** A copy of the finished job `from` as the job `id`, its record's text changed by `edit`: the record's path. */
function altered(folder: string, from: string, id: string, edit: (record: string) => void): string {
  cpSync(join(folder, from), join(folder, id), { recursive: true });
  writeFileSync(join(folder, id, "meta.json"), JSON.stringify({ id }));
  const record = join(folder, id, "out", "record.jsonl");
  edit(record);
  return record;
}

test("a set shard given an earlier run's record of its base compiles the head alone and writes the rows of a run of both trees, whichever tree of that run the base was; a head that ends stalls it", async (t) => {
  const folder = scratch(t);
  const [base, head] = [tree(folder, "base"), tree(folder, "head")];
  const cases = join(folder, "cases.json");
  const env = { CASES_JSON: cases };
  const source = (name: string) => ({ name, files: [{ path: "main.tease", source: name }] });
  const corpus = (...names: string[]) => `${JSON.stringify(names.map(source))}\n`;
  writeFileSync(cases, corpus("one", "apart", "two"));
  const run = (id: string, trees: readonly string[], read?: string, more: Input = {}) =>
    job(
      folder,
      id,
      "tests/families/plans.mjs",
      (out) => [
        ...trees,
        "corpus",
        "--shard",
        "0/1",
        "--out",
        out,
        ...(read === undefined ? [] : ["--base-record", read]),
      ],
      { ...env, ...more },
    );
  const [both, turned, none] = await Promise.all([
    run("both", [base, head]),
    run("turned", [head, base]),
    // (a record that is not there, in a job of another cap: the heap is the one the header names all the same)
    run("none", [base, head], join(folder, "no-such.jsonl"), {
      NODE_OPTIONS: "--max-old-space-size=300",
    }),
  ]);
  assert.deepEqual(
    [both.status, both.compiled, both.summary.base],
    [1, ["base", "head"], undefined],
  );
  assert.deepEqual([none.compiled, none.summary.base], [["base", "head"], undefined]);
  const { rows } = framedRecord(both.record, "set");
  assert.equal(rows.length, 3);
  assert.deepEqual(framedRecord(none.record, "set").rows, rows);
  const reads = async (id: string, record: string, more: Input = {}) => {
    const ran = await run(id, [base, head], record, more);
    return { ...ran, read: framedRecord(ran.record, "set") };
  };
  const [first, second] = await Promise.all([
    reads("first", both.record),
    reads("second", turned.record),
  ]);
  for (const [ran, id, side] of [
    [first, "both", "base"],
    [second, "turned", "head"],
  ] as const) {
    assert.deepEqual([ran.status, ran.compiled], [1, ["head"]]);
    assert.equal(ran.summary.base, `read from ${id}, its ${side}`);
    assert.deepEqual(ran.read.header.read, { job: id, side });
    assert.deepEqual(ran.read.rows, rows);
  }
  // (a run that read its base is itself read)
  assert.deepEqual((await reads("third", first.record)).compiled, ["head"]);

  // each record that does not fit is refused whole, with why, and the run is one of both trees
  const reframed = (id: string, header: Partial<SetHeader>, edit = (row: SetRow): SetRow => row) =>
    altered(folder, "both", id, (record) => {
      const read = framedRecord(record, "set");
      writeFileSync(
        record,
        framedText("set", { ...read.header, ...header }, read.rows.map(edit), { began: true }),
      );
    });
  const { run: ranBy, trees }: Pick<SetHeader, "trees"> & { run: RanBy } = framedRecord(
    both.record,
    "set",
  ).header;
  const stalled = await run("stalled", [base, head], undefined, { ONE: "works" });
  // (a header kept from another run, though no row was)
  altered(folder, "both", "resumed", (record) =>
    writeFileSync(record, `${readFileSync(record, "utf8").split("\n")[0]!}\n`),
  );
  const resumed = await run("resumed", [base, head]);
  const refusals = [
    [reframed("runner", { run: { ...ranBy, runner: "0".repeat(64) } }), "of another runner"],
    [reframed("cases", { cases: "0".repeat(64) }), "of another cases"],
    [
      // (another build under one baseline key)
      reframed("build", { trees: trees.map((of) => ({ ...of, compiled: "0".repeat(40) })) }),
      "of other trees than the base",
    ],
    [
      reframed("helpers", { run: { ...ranBy, helpers: ["0", "0"] } }),
      "of other trees than the base",
    ],
    [reframed("nameless", { run: undefined }), "that names no runner"],
    [
      reframed("modes", {}, (row) => ({ ...row, modes: row.modes.slice(1) })),
      "of other modes than the base's",
    ],
    [reframed("keys", {}, (row) => ({ ...row, key: "0".repeat(64) })), "of other sources"],
    [
      altered(folder, "both", "cut", (record) =>
        writeFileSync(record, readFileSync(record, "utf8").split("\n").slice(0, -2).join("\n")),
      ),
      "not whole",
    ],
    [stalled.record, "with a source that did not run to its end"],
    [resumed.record, "that another run began"],
  ] as const;
  await Promise.all(
    refusals.map(async ([record, why]) => {
      const id = record.split("/").at(-3)!;
      const ran = await reads(`with-${id}`, record);
      assert.deepEqual([ran.status, ran.compiled], [1, ["base", "head"]], id);
      assert.ok(
        ran.summary.base?.startsWith(`the record of ${id} is one ${why}`),
        ran.summary.base,
      );
      assert.deepEqual(ran.read.header.read, { refused: ran.summary.base });
      assert.deepEqual(ran.read.rows, rows, id);
    }),
  );

  // a head that ends its process stalls its source, as beside a base that ran; the others are compared
  writeFileSync(cases, corpus("one", "ends", "two"));
  // (the head's build, which that source ends, is no base of a run: its record is made on the base twice)
  cpSync(base, join(folder, "copy"), { recursive: true });
  appendFileSync(join(folder, "copy", "dist", "src", "compiler.js"), "// another build\n");
  const alone = await run("alone", [base, join(folder, "copy")]);
  assert.equal(alone.status, 0);
  const ended = await reads("ended", alone.record);
  assert.deepEqual([ended.status, ended.compiled], [1, ["head"]]);
  const endedRows: SetRow[] = ended.read.rows;
  assert.deepEqual(
    endedRows.map((row) => [row.name, row.stalled !== undefined]),
    [
      ["one", false],
      ["ends", true],
      ["two", false],
    ],
  );
});

test("a packages shard given an earlier run's record of its base compiles the head alone and writes that run's record, whichever tree of that run the base was; a head that ends leaves its package incomplete", async (t) => {
  const folder = scratch(t);
  const [base, head] = [tree(folder, "base"), tree(folder, "head")];
  const root = join(folder, "packages");
  const pack = (name: string, text: string) => {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "main.tease"), `${text}\n`);
  };
  pack("a", "one");
  pack("b", "apart");
  const run = (id: string, trees: readonly string[], read?: string, more: Input = {}) =>
    job(
      folder,
      id,
      "tests/families/packages.mjs",
      (out) => [
        ...trees,
        "--root",
        root,
        "--out",
        out,
        ...(read === undefined ? [] : ["--base-record", read]),
      ],
      more,
    );
  const text = (ran: Ran) => readFileSync(ran.record, "utf8");
  const [both, turned, none, broken] = await Promise.all([
    run("both", [base, head]),
    run("turned", [head, base]),
    run("none", [base, head], join(folder, "no-such.jsonl")),
    run("broken", [base, head], undefined, { ONE: "ends" }),
  ]);
  assert.deepEqual(
    [both.status, both.compiled, both.summary.base],
    [1, ["base", "head"], undefined],
  );
  assert.deepEqual([none.compiled, none.summary.base], [["base", "head"], undefined]);
  for (const [earlier, id, side] of [
    [both, "both", "base"],
    [turned, "turned", "head"],
  ] as const) {
    const ran = await run(`reads-${id}`, [base, head], earlier.record);
    assert.deepEqual([ran.status, ran.compiled], [1, ["head"]]);
    assert.equal(ran.summary.base, `read from ${id}, its ${side}`);
    assert.equal(text(ran), text(both));
  }
  // (a run that read its base is itself read)
  const again = await run("again", [base, head], join(folder, "reads-both", "out", "record.jsonl"));
  assert.deepEqual(again.compiled, ["head"]);

  const keyOf = (record: string) => join(dirname(record), "record.key.json");
  type Key = { key: object; trees: { compiled: string | null; helpers: string }[] };
  const rekeyed = (id: string, edit: (read: Key) => Key) =>
    altered(folder, "both", id, (record) => {
      const read: Key = JSON.parse(readFileSync(keyOf(record), "utf8"));
      writeFileSync(keyOf(record), JSON.stringify(edit(read)));
    });
  const refusals = [
    [
      rekeyed("runner", (read) => ({ ...read, key: { ...read.key, runner: "0" } })),
      "of another runner",
    ],
    [
      rekeyed("memory", (read) => ({ ...read, key: { ...read.key, memory: 1 } })),
      "of another memory",
    ],
    [
      rekeyed("build", (read) => ({
        ...read,
        trees: read.trees.map((of) => ({ ...of, compiled: "0" })),
      })),
      "of other trees than the base",
    ],
    [
      altered(folder, "both", "cut", (record) =>
        writeFileSync(record, `${readFileSync(record, "utf8").split("\n")[0]!}\n`),
      ),
      "whose bytes are not those its key file names",
    ],
    [altered(folder, "both", "keyless", (record) => rmSync(keyOf(record))), "not whole"],
    [broken.record, "with a source that did not run to its end"],
  ] as const;
  await Promise.all(
    refusals.map(async ([record, why]) => {
      const id = record.split("/").at(-3)!;
      const ran = await run(`with-${id}`, [base, head], record);
      assert.deepEqual([ran.status, ran.compiled], [1, ["base", "head"]], id);
      assert.ok(
        ran.summary.base?.startsWith(`the record of ${id} is one ${why}`),
        ran.summary.base,
      );
      assert.equal(text(ran), text(both), id);
    }),
  );

  // a package with a changed file, and one whose head ends its process: never the run before it
  pack("b", "ends");
  const changed = await run("changed", [base, head], both.record);
  assert.deepEqual(changed.compiled, ["base", "head"]);
  assert.match(changed.summary.base ?? "", /is one of other sources, or in other bytes$/u);
  cpSync(base, join(folder, "copy"), { recursive: true });
  appendFileSync(join(folder, "copy", "dist", "src", "compiler.js"), "// another build\n");
  const alone = await run("alone", [base, join(folder, "copy")]);
  assert.equal(alone.status, 0);
  const ended = await run("ended", [base, head], alone.record);
  assert.deepEqual([ended.status, ended.compiled], [1, ["head"]]);
  assert.match(text(ended).split("\n")[1]!, /"name":"b".*"incomplete":"exit 3"/u);
  assert.ok(existsSync(keyOf(ended.record)));
  // (the base's test helpers changed since, its compiler as it was)
  appendFileSync(join(base, "dist", "tests", "helpers", "type-core-analysis.js"), "// changed\n");
  const helped = await run("helped", [base, head], alone.record);
  assert.deepEqual(helped.compiled, ["base", "head"]);
  assert.match(helped.summary.base ?? "", /is one of other trees than the base$/u);
});
