import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { framedRecord, framedText } from "../helpers/families-runner/families-runner-stand-ins.js";

// What the evidence command (`tools/compiler-replay/evidence.mjs`, #2796) reads a source's class from: the set's record
// of the limit a ledger stopped at, the largest allowance a compile charged, and a candidate-route refusal's kind, with
// its owed list; and the converted packages' runner through the research route (`tests/families/packages.mjs`).

const plansTool = resolve("tests/families/plans.mjs");
const packagesTool = resolve("tests/families/packages.mjs");
const NAMES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];

/** A ledger whose `stop` records the limit, as the core's `WorkLedger` does, its allowance 1,000 unless given. */
const LEDGER = `export class WorkLedger {
  #stopped = null;
  constructor(allowance = 1000) {
    this.allowance = allowance;
  }
  charge() {}
  stop(limit) {
    this.#stopped ??= limit;
  }
  get stopped() {
    return this.#stopped;
  }
}
export const ledger = () => new WorkLedger();
export const withTestAllowance = (_allowance, run) => run();
export const withTestDemandAllowance = (_demand, run) => run();
`;
const HELD = `export const HELD_MODES = ${JSON.stringify(NAMES)}.map((name) => ({ name, run: (f) => f() }));\n`;
/** A refusal of the candidate route, named and flagged as the core's `CandidateOutsideSlice` is. */
const OUTSIDE = `class Outside extends Error {
  constructor(limit) {
    super("outside");
    this.name = "CandidateOutsideSlice";
    this.limit = limit;
  }
}
`;

function tree(folder: string, modules: Record<string, string>): string {
  for (const [file, text] of Object.entries(modules)) {
    mkdirSync(join(folder, "dist", file, ".."), { recursive: true });
    writeFileSync(join(folder, "dist", file), text);
  }
  writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
  return folder;
}

/** The fields of a compile record the evidence command reads its class from. */
interface Classed {
  readonly allowance: number;
  readonly stopped: string | null;
  readonly outside: string | null;
  readonly thrown: string | null;
  readonly analysed: boolean;
}
/** An owed list's lines, as `tools/compiler-replay/owed.mjs` reads them. */
interface OwedLine<Entry> {
  readonly owed?: {
    readonly part: string;
    readonly listed: number;
    readonly modes: readonly string[];
    readonly sources: readonly Entry[];
  };
  readonly shard?: { readonly at: string; readonly sources: readonly string[] };
  readonly end?: { readonly shards: number; readonly sources: number };
}
/** An owed list's shape: its part, count, modes, how many sources, each shard's sources' indexes, its end. */
function owedShape<Entry>(text: string, idOf: (entry: Entry) => string) {
  const lines = jsonLines<OwedLine<Entry>>(text);
  const head = lines[0]!.owed!;
  const ids = head.sources.map(idOf);
  return {
    part: head.part,
    listed: head.listed,
    modes: head.modes,
    sources: ids.length,
    shards: lines
      .slice(1, -1)
      .map((l) => [l.shard!.at, l.shard!.sources.map((id) => ids.indexOf(id))]),
    end: lines.at(-1)!.end,
  };
}
interface PlansRecord {
  readonly name: string;
  readonly modes: { base: Classed; head: Classed }[];
}
interface PackageRun {
  readonly analysis: {
    readonly error: string | null;
    readonly codes: Readonly<Record<string, number>>;
    readonly stopped: string | null;
    readonly units: number;
    readonly allowance: number;
  };
  readonly compile: CompileRun & { readonly text: string | null; readonly analysed: boolean };
  readonly route?: CompileRun;
}
interface CompileRun {
  readonly outside: string | null;
  readonly error: string | null;
  readonly plan: string | null;
}
interface PackageRecord {
  readonly name: string;
  readonly root: number;
  readonly input?: string | null;
  readonly files?: number;
  readonly differing?: number;
  readonly incomplete?: string;
  readonly modes: readonly {
    readonly mode: string;
    readonly same: boolean;
    readonly base: PackageRun;
  }[];
}

/** A project file, as the packages' runner lists one (`filesOf`). */
interface ProjectFile {
  readonly path: string;
  readonly source: string;
}
/** The packages' runner's input digest, which `evidence` records when it submits. */
interface PackagesRunner {
  inputOf(files: readonly ProjectFile[]): string;
  filesOf(folder: string): readonly ProjectFile[];
}

/** Each JSON line of a runner's output, as the record `T` that runner writes. */
const jsonLines = <T>(text: string): T[] =>
  text
    .trim()
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line): T => JSON.parse(line));

test("the plans comparison records each compile's allowance, the limit a ledger stopped at and a refusal's kind, which its summary reads (#2796)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-evidence-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const modules = {
    "src/type-inference/core/budget.js": LEDGER,
    "src/compiler.js": `import { ledger } from "./type-inference/core/budget.js";
${OUTSIDE}
export function compileProjectWithBackend(files, options, backend) {
  const source = files[0].source;
  if (source === "unparsed") return { plan: null, diagnostics: [{ code: "TSV001" }] };
  backend.analyze({ files });
  const work = ledger();
  work.charge("frames", 300);
  if (source === "stops") work.stop("work");
  if (source === "limit" || source === "slice") throw new Outside(source === "limit");
  if (source === "throws") throw new Error("thrown");
  return { plan: { instructions: [] }, diagnostics: [] };
}
export const compileSourceWithBackend = (source, options, backend) =>
  compileProjectWithBackend([{ source }], options, backend);
`,
    "src/type-inference/core/backend.js":
      'export const CORE_BACKEND = { name: "core", analyze: () => ({}) };\n',
    "src/type-inference/core/answers.js":
      "class Answers {}\nexport const analyseCore = () => new Answers();\n",
    "tests/helpers/type-core-analysis.js": "export const coreRequest = (files) => ({ files });\n",
    "tests/helpers/type-core-held-host.js": HELD,
  };
  const trees = ["base", "head"].map((name) => {
    const root = tree(join(folder, name), modules);
    mkdirSync(join(root, "tests", "families", "area"), { recursive: true });
    cpSync(resolve("tests/families/sources.mjs"), join(root, "tests/families/sources.mjs"));
    writeFileSync(
      join(root, "tests/families/area/cases.mjs"),
      `export const cases = ${JSON.stringify(["fine", "stops", "limit", "slice", "throws", "unparsed"].map((s) => [s, s]))};\n`,
    );
    return root;
  });
  const out = join(folder, "plans.jsonl");
  const ran = spawnSync(process.execPath, [plansTool, ...trees, "area", "--out", out], {
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, ran.stderr);
  const rows: PlansRecord[] = framedRecord(out, "set").rows;
  const records = new Map(rows.map((r) => [r.name.replace("cases.mjs/", ""), r]));
  const fields = (name: string) =>
    records
      .get(name)!
      .modes.map(({ base, head }) =>
        [base, head].map(({ allowance, stopped, outside }) => ({ allowance, stopped, outside })),
      );
  const each = (one: Omit<Classed, "thrown" | "analysed">) => Array(4).fill([one, one]);
  assert.deepEqual(fields("fine"), each({ allowance: 1000, stopped: null, outside: null }));
  assert.deepEqual(fields("stops"), each({ allowance: 1000, stopped: "work", outside: null }));
  assert.deepEqual(fields("limit"), each({ allowance: 1000, stopped: null, outside: "limit" }));
  assert.deepEqual(fields("slice"), each({ allowance: 1000, stopped: null, outside: "slice" }));
  assert.deepEqual(fields("throws"), each({ allowance: 1000, stopped: null, outside: null }));
  // (whether the checker saw the compile: not where errors before it gave the core no request)
  const analysed = (name: string) =>
    records.get(name)!.modes.flatMap(({ base, head }) => [base.analysed, head.analysed]);
  assert.deepEqual(
    [analysed("fine"), analysed("unparsed")],
    [Array(8).fill(true), Array(8).fill(false)],
  );
  // (a throw by its class and the function and file it is thrown from, no message; a refusal is no throw)
  const thrown = (name: string) => records.get(name)!.modes[0]!.base.thrown;
  assert.deepEqual(
    [thrown("throws"), thrown("limit"), thrown("fine")],
    ["Error at compileProjectWithBackend (src/compiler.js)", null, null],
  );
  // (`--owed` runs nothing: the corpus's sources as its cases file lists them, a name given twice once each, the head's
  // held modes, each shard's sources by the selection a run makes, the count read from the file as plain JSON)
  const cases = join(folder, "cases.json");
  writeFileSync(
    cases,
    JSON.stringify(
      ["a", "b", "a"].map((name, i) => ({ name, files: [{ path: "main.tease", source: `${i}` }] })),
    ),
  );
  const owed = spawnSync(
    process.execPath,
    [plansTool, ...trees, "corpus", "--shard", "0/2", "--owed"],
    { encoding: "utf8", env: { ...process.env, CASES_JSON: cases } },
  );
  assert.equal(owed.status, 0, owed.stderr);
  assert.deepEqual(
    owedShape<string>(owed.stdout, (id) => id),
    {
      part: "set",
      listed: 3,
      modes: NAMES,
      sources: 3,
      shards: [
        ["0/2", [0, 2]],
        ["1/2", [1]],
      ],
      end: { shards: 2, sources: 3 },
    },
  );
  // (written whole to a pipe whose reader lags, as to a file: an exit never drops what is still queued)
  const large = join(folder, "large.json");
  writeFileSync(
    large,
    JSON.stringify(
      Array.from({ length: 4000 }, (_, i) => ({
        name: `case-${i}`,
        files: [{ path: "main.tease", source: `${i}` }],
      })),
    ),
  );
  const command = [process.execPath, plansTool, ...trees, "corpus", "--shard", "0/16", "--owed"]
    .map((arg) => `'${arg}'`)
    .join(" ");
  const env = { ...process.env, CASES_JSON: large };
  const filed = join(folder, "owed.jsonl");
  // (no socket for stdin: with one, a `bash -c` at shell level 1 reads `~/.bashrc`, which can change the environment or
  // write to stdout)
  const toFile = spawnSync("bash", ["-c", `${command} > '${filed}'`], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(toFile.status, 0, toFile.stderr);
  const bytes = readFileSync(filed).length;
  assert.ok(bytes > 1 << 17, `${bytes} bytes: more than a pipe holds`);
  const piped = spawnSync("bash", ["-c", `${command} | (sleep 1; wc -c)`], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(Number(piped.stdout.trim()), bytes, piped.stderr);
  // (the summary proves each line's form, the three fields among them)
  const summary = spawnSync(process.execPath, [plansTool, "summary", out], { encoding: "utf8" });
  assert.equal(summary.status, 0, summary.stderr);
  const forged = join(folder, "forged.jsonl");
  const [first]: PlansRecord[] = framedRecord(out, "set").rows;
  const forgedMode = {
    ...first!.modes[0]!,
    base: { ...first!.modes[0]!.base, outside: "elsewhere" },
  };
  writeFileSync(
    forged,
    framedText(
      "set",
      { set: "area" },
      [{ ...first, modes: [forgedMode, ...first!.modes.slice(1)] }],
      {},
    ),
  );
  const refused = spawnSync(process.execPath, [plansTool, "summary", forged], { encoding: "utf8" });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr + refused.stdout, /base\.outside: of none of its 3 forms/);
});

/**
 * A built tree for the packages' runner: its analysis stops for a package whose main file says `stops`, exits with 3
 * for `exits`, never ends for `hang`; its files give no request for `unparsed`; an answer throws when first asked for
 * `lazy`; its route refuses outside its slice for `refused` and at a limit for `limited`; the head's answers differ for
 * `apart`. Each answer names the mode it ran in, so modes paired by position would differ.
 */
const packageModules = (head: boolean): Record<string, string> => ({
  "src/type-inference/core/budget.js": LEDGER,
  "src/compiler.js": `export function compileProjectWithBackend(files, options, backend) {
  const outcome = backend.analyze({ files });
  // (the head's plans of a raised version, which no row counts, #8593)
  return { plan: { version: ${head ? 2 : 1}, instructions: [] }, diagnostics: outcome.checked.diagnostics };
}
`,
  "src/type-inference/core/backend.js": `${OUTSIDE}
export function coreOutcome(request, answers) {
  if (answers !== "past") {
    gated(request);
  }
  return { checked: { diagnostics: [] }, facts: () => ({ types: new Map([["a", 1]]) }) };
}
const gated = (request) => {
  const { source } = request.files[0];
  if (source.includes("limited")) throw new Outside(true);
  if (source.includes("refused")) throw new Outside(false);
};
export const CORE_BACKEND = {
  name: "core",
  analyze(request) {
    try {
      return coreOutcome(request, "refused");
    } catch (error) {
      if (error.proved === undefined) throw error;
      return { checked: error.proved, facts: () => null };
    }
  },
};
`,
  "src/type-inference/core/answers.js": `import { WorkLedger } from "./budget.js";
class Answers {
  constructor(request, budget) {
    this.request = request;
    this.budget = budget;
    this.diagnostics = [{ code: "TSV043" }];
    this.checks = [];
  }
  place() {
    if (this.request.files[0].source.includes("lazy")) throw new TypeError("asked late");
    return globalThis.mode;
  }
}
export function analyseCore(request) {
  const budget = new WorkLedger(2000);
  budget.charge("frames", 500);
  budget.counts = new Map([["frames", 500]]);
  const source = request.files[0]?.source ?? "";
  if (source.includes("stops")) budget.stop("work");
  if (source.includes("exits")) process.exit(3);
  if (source.includes("hang")) for (;;);
  return new Answers(request, budget);
}
`,
  "tests/helpers/type-core-analysis.js":
    'export const coreRequest = (files) => (files[0].source.includes("unparsed") ? null : { files });\n',
  "tests/helpers/type-core-held-host.js": `export const HELD_MODES = ${JSON.stringify(head ? [...NAMES].reverse() : NAMES)}.map((name) => ({
  name,
  run: (f) => { globalThis.mode = name; try { return f(); } finally { globalThis.mode = undefined; } },
}));
`,
  "tests/helpers/type-core-oracles-answers.js": `export const everyAnswer = (answers) =>
  answers.place() + (${head} && answers.request.files[0].source.includes("apart") ? " apart" : "");
`,
  "src/type-inference/core/check-result/check-result.js":
    "export const checkedResult = () => ({ checks: [] });\n",
});

test("the packages' runner compares each package's analysis, its compile as a creator gets it and, where that is refused, its research route per mode by name, one process a package, and records hashes, counts and names alone (#2796, #7360)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-evidence-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const [base, head] = [false, true].map((isHead) =>
    tree(join(folder, isHead ? "head" : "base"), packageModules(isHead)),
  );
  const pack = (root: string, name: string, main: string) => {
    mkdirSync(join(root, name, "sub"), { recursive: true });
    writeFileSync(join(root, name, "main.tease"), `${main}\n`);
    writeFileSync(join(root, name, "sub", "a.tease"), "say secret text\n");
    writeFileSync(join(root, name, "notes.txt"), "not a file of the project\n");
  };
  const run = (root: string, out: string, timeout: string) =>
    spawnSync(
      process.execPath,
      [
        packagesTool,
        base!,
        head!,
        "--root",
        root,
        "--out",
        out,
        "--timeout",
        timeout,
        "--memory",
        "256",
      ],
      { encoding: "utf8" },
    );
  const summary = (stdout: string) =>
    jsonLines<Readonly<Record<string, string | number>>>(stdout).at(-1);
  // (60 s of headroom under load for every package but `hang`, whose endless loop alone meets 5 s, #6739)
  const root = join(folder, "packages");
  pack(root, "fine one", "plain");
  pack(root, "stops", "stops");
  pack(root, "refused", "refused");
  pack(root, "limited", "limited");
  pack(root, "apart", "apart");
  pack(root, "unparsed", "unparsed");
  pack(root, "lazy", "lazy");
  pack(root, "exits", "exits");
  const hung = join(folder, "hung");
  pack(hung, "hang", "hang");
  const [out, hungOut] = [join(folder, "packages.jsonl"), join(folder, "hung.jsonl")];
  // (an earlier run's record in the file: a run starts `--out` empty, #5110)
  writeFileSync(out, `${JSON.stringify({ name: "an earlier run" })}\n`);
  const ran = run(root, out, "60");
  assert.equal(ran.status, 1, ran.stderr);
  assert.deepEqual(summary(ran.stdout), {
    packages: "0/1",
    sources: 8,
    differing: 1,
    incomplete: 1,
    timeout: 60,
    memory: 256,
  });
  const ranHung = run(hung, hungOut, "5");
  assert.equal(ranHung.status, 1, ranHung.stderr);
  assert.deepEqual(summary(ranHung.stdout), {
    packages: "0/1",
    sources: 1,
    differing: 0,
    incomplete: 1,
    timeout: 5,
    memory: 256,
  });
  const text = `${readFileSync(out, "utf8")}\n${readFileSync(hungOut, "utf8")}`;
  // (nothing of a package's text leaves its process)
  assert.doesNotMatch(text, /secret|plain/);
  const lines = jsonLines<PackageRecord>(text);
  assert.equal(lines.length, 9);
  const records = new Map(lines.map((r) => [r.name, r]));
  // (a failed package's own record, and the packages after it in the sorted run still compared)
  assert.deepEqual(records.get("exits"), {
    name: "exits",
    root: 0,
    input: records.get("exits")!.input,
    incomplete: "exit 3",
  });
  assert.deepEqual(records.get("hang"), {
    name: "hang",
    root: 0,
    input: records.get("hang")!.input,
    incomplete: "safety net 5 s",
  });
  // (each record names the digest of the files it compiled: two packages with other files, other digests)
  assert.match(String(records.get("hang")!.input), /^[0-9a-f]{16}$/);
  assert.notEqual(records.get("fine one")!.input, records.get("stops")!.input);
  const fine = records.get("fine one")!;
  assert.deepEqual([fine.files, fine.differing], [2, 0]);
  // (each base mode paired with the head's of its name, though their orders differ)
  assert.deepEqual(
    fine.modes.map((m) => [m.mode, m.same]),
    NAMES.map((name) => [name, true]),
  );
  const { analysis, compile, route } = fine.modes[0]!.base;
  assert.deepEqual(
    [
      analysis.error,
      analysis.codes,
      analysis.stopped,
      analysis.units,
      analysis.allowance,
      [compile.outside, compile.error, compile.text, compile.analysed],
      route,
    ],
    [null, { TSV043: 1 }, null, 500, 2000, [null, null, null, true], undefined],
  );
  assert.equal(records.get("stops")!.modes[0]!.base.analysis.stopped, "work");
  // (what a refusal hides, compiled past it)
  for (const [name, outside] of [
    ["refused", "slice"],
    ["limited", "limit"],
  ] as const) {
    const ran = records.get(name)!.modes[0]!.base;
    assert.deepEqual(
      [ran.compile.outside, ran.compile.error, ran.compile.plan],
      [outside, "CandidateOutsideSlice at gated (src/type-inference/core/backend.js)", null],
    );
    assert.match(ran.compile.text!, /^[0-9a-f]{16}$/);
    assert.deepEqual([ran.route?.outside, ran.route?.plan], [null, compile.plan]);
  }
  // (no request: nothing analysed, the compile still compared)
  const unparsed = records.get("unparsed")!.modes[0]!.base;
  assert.deepEqual(
    [unparsed.analysis, unparsed.compile.error],
    [{ analysed: false, error: null, stopped: null, units: 0, allowance: 0 }, null],
  );
  // (an answer that throws when its digest asks it is the analysis's throw, never a digest)
  assert.equal(
    records.get("lazy")!.modes[0]!.base.analysis.error,
    "TypeError at Answers.place (src/type-inference/core/answers.js)",
  );
  const apart = records.get("apart")!;
  assert.deepEqual([apart.differing, apart.modes.every((m) => !m.same)], [4, true]);
});

/**
 * The evidence report's status and lines for two packages, `fine` and `broken` (files that do not parse), run through
 * the packages' runner on trees of `modules(isHead)` and read back through the command.
 */
async function reportOf(
  folder: string,
  modules: (isHead: boolean) => Record<string, string>,
): Promise<{
  runner: number | null;
  status: number | null;
  stderr: string;
  stdout: string;
  lines: string[];
}> {
  const runner: PackagesRunner = await import(pathToFileURL(packagesTool).href);
  const [base, head] = [false, true].map((isHead) =>
    tree(join(folder, isHead ? "head" : "base"), modules(isHead)),
  );
  const root = join(folder, "packages");
  for (const [name, main] of [
    ["fine", "plain"],
    ["broken", "unparsed"],
  ]) {
    mkdirSync(join(root, name!), { recursive: true });
    writeFileSync(join(root, name!, "main.tease"), `${main}\n`);
  }
  const results = join(folder, "results");
  const [baseSha, headSha] = ["b", "e"].map((c) => c.repeat(40));
  const jobs: { id: string; name: string; part: string }[] = [];
  const job = (part: string, name: string, files: Record<string, string>) => {
    const id = `c000000000000${jobs.length}`;
    jobs.push({ id, name, part });
    const at = join(results, `p-${part}`, id);
    mkdirSync(join(at, "out"), { recursive: true });
    const record = {
      id,
      name,
      campaign: `p-${part}`,
      exit: 0,
      outcome: "done",
      oom: [],
      timed_out: false,
      lost_test_files: null,
      commits: part === "checks" ? {} : { base: baseSha, head: headSha },
      data: part === "checks" ? null : { [root]: "1".repeat(16) },
    };
    writeFileSync(join(at, "meta.json"), `${JSON.stringify(record)}\n`);
    for (const [file, text] of Object.entries(files)) writeFileSync(join(at, "out", file), text);
    return join(at, "out");
  };
  const out = job("packages", "packages-0of1", {});
  const ran = spawnSync(
    process.execPath,
    [
      packagesTool,
      base!,
      head!,
      "--root",
      root,
      "--out",
      join(out, "packages.jsonl"),
      "--timeout",
      "60",
      "--memory",
      "256",
    ],
    { encoding: "utf8" },
  );
  writeFileSync(join(out, "packages.log"), ran.stdout);
  job("checks", "checks", {
    "checks.jsonl": `${JSON.stringify({ observed: { head: headSha, base: baseSha } })}\n${JSON.stringify({ step: "check-changed", status: 0 })}\n${JSON.stringify({ step: "pin-suites", status: 0 })}\n`,
  });
  const ids = ["broken", "fine"].map((name) => JSON.stringify([0, name]));
  const manifest = join(folder, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      prefix: "p",
      base: baseSha,
      head: headSha,
      set: false,
      packages: [root],
      owed: [
        { owed: { part: "packages", listed: 2, modes: NAMES, sources: ids } },
        { shard: { at: "0/1", sources: ids } },
        { end: { shards: 1, sources: 2 } },
      ],
      packageShards: 1,
      bound: { timeout: 60, memory: 256 },
      tests: [],
      jobs,
      inputs: {
        corpus: null,
        packages: Object.fromEntries(
          ["broken", "fine"].map((name) => [
            JSON.stringify([0, name]),
            runner.inputOf(runner.filesOf(join(root, name))),
          ]),
        ),
      },
    }),
  );
  const report = spawnSync(
    process.execPath,
    [
      resolve("tools/compiler-replay.mjs"),
      "evidence-report",
      "p",
      "--results",
      results,
      "--manifest",
      manifest,
    ],
    { encoding: "utf8" },
  );
  return { ...report, runner: ran.status, lines: report.stdout.trim().split("\n") };
}

/** `packageModules(false)` with a compiler that gives a package whose files do not parse no plan and `code`. */
const unparsedGets = (code: string): Record<string, string> => ({
  ...packageModules(false),
  "src/compiler.js": `export function compileProjectWithBackend(files, options, backend) {
  if (files[0].source.includes("unparsed")) return { plan: null, diagnostics: [{ code: "${code}" }] };
  const outcome = backend.analyze({ files });
  return { plan: { instructions: [] }, diagnostics: outcome.checked.diagnostics };
}
`,
});

test("a package's returned parse diagnostic changed on the head, through the packages' runner and the evidence report, is apart (#2796)", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-evidence-report-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (the trees differ only in the diagnostic a package whose files do not parse gets back)
  const report = await reportOf(folder, (isHead) => unparsedGets(isHead ? "TSP002" : "TSP001"));
  assert.deepEqual([report.runner, report.status], [1, 1], report.stderr + report.stdout);
  const { lines } = report;
  // (`broken`, as the report shows it: `packageLabels`)
  assert.deepEqual(
    lines.filter((line) => line.startsWith("packages: differs:")),
    NAMES.map((mode) => `packages: differs: package 367bf7cece12: ${mode} compile: diagnostics`),
  );
  // (the control completed on both trees, nothing else apart or missing)
  assert.ok(
    lines.includes(
      "packages: 1 completed on both trees; 1 apart in a result; 0 in the questions asked alone; 0 in their work alone; 0 moved; 0 threw alike",
    ),
    report.stdout,
  );
  assert.deepEqual(
    [lines.filter((line) => line.startsWith("not run:")), lines[0]],
    [
      [],
      "apart: sources moved 0, apart in a result 1, in the questions asked alone 0, in their work alone 0",
    ],
  );
});

test("a package whose analysis charges more on the head, its answers equal, is equal but for work through the packages' runner and the evidence report (#4792)", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-evidence-report-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (the trees differ only in the work the analysis charges: its trace and its ledger's counters)
  const charged = `budget.charge("frames", 500);\n  budget.counts = new Map([["frames", 500]]);`;
  const report = await reportOf(folder, (isHead) => {
    const modules = unparsedGets("TSP001");
    const answers = modules["src/type-inference/core/answers.js"]!;
    if (!answers.includes(charged))
      throw new Error("the fixture's analysis no longer charges as this test expects");
    return isHead
      ? {
          ...modules,
          "src/type-inference/core/answers.js": answers.replace(
            charged,
            charged.replaceAll("500", "600"),
          ),
        }
      : modules;
  });
  assert.equal(report.status, 0, report.stderr + report.stdout);
  assert.equal(
    report.lines[0],
    "equal but for work: the results equal; sources apart in their work alone (counts, trace) 1",
  );
  assert.deepEqual(
    report.lines.filter((line) => line.startsWith("work differs: ")),
    NAMES.map((mode) => `work differs: packages: package c39d03b0c0d5: ${mode}: counts`),
  );
});

test("a gate's answer changed on the head, a refusal on the head alone, another sentence or span of one both give, or what one hides, is apart through the packages' runner and the evidence report, and quotes nothing (#7360)", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-evidence-report-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (the trees differ only in what this gate, which the research route passes, answers)
  const gate = "gated(request);";
  // (a refusal's fields, an ordinary error's message, or a gate that passes)
  const gated = (
    name: string,
    answer: (isHead: boolean) => object | string | null,
    facts = false,
  ) =>
    reportOf(join(folder, name), (isHead) => {
      const modules = unparsedGets("TSP001");
      const backend = modules["src/type-inference/core/backend.js"]!;
      if (!backend.includes(gate))
        throw new Error("the fixture's route no longer has the gate this test changes");
      const refusal = answer(isHead);
      const said = JSON.stringify(refusal);
      const thrown =
        typeof refusal === "string"
          ? `throw new Error(${said});`
          : `throw Object.assign(new Outside(false), ${said});`;
      const gates = backend.replace(gate, refusal === null ? "" : thrown);
      return {
        ...modules,
        "src/type-inference/core/backend.js":
          facts && isHead ? gates.replace('["a", 1]', '["a", 2]') : gates,
      };
    });
  const fine = "package c39d03b0c0d5";
  const refusal = { message: "refused", what: "a form", site: { file: 0, start: 3, end: 4 } };
  const alone = await gated("alone", (isHead) => (isHead ? refusal : null));
  assert.equal(alone.status, 1, alone.stderr + alone.stdout);
  assert.equal(
    alone.lines[0],
    "apart: sources moved 1, apart in a result 0, in the questions asked alone 0, in their work alone 0",
  );
  assert.deepEqual(
    alone.lines.filter((line) => line.startsWith("packages: moved: ")),
    NAMES.map(
      (mode) =>
        `packages: moved: ${fine}: ${mode} compile: completed with a result → refused by the route`,
    ),
  );
  assert.ok(
    alone.lines.includes(
      "packages, each mode compiled as a creator compiles: base 4 completed with a result, 4 no analysis; head 4 no analysis, 4 refused by the route",
    ),
    alone.stdout,
  );
  const differing = (report: { lines: string[] }) =>
    report.lines.filter((line) => line.startsWith("packages: differs: "));
  for (const [name, head] of [
    ["message", { ...refusal, message: "refused otherwise" }],
    // (the span's end, which no message holds)
    ["span", { ...refusal, site: { ...refusal.site, end: 5 } }],
  ] as const) {
    const report = await gated(name, (isHead) => (isHead ? head : refusal));
    assert.equal(report.status, 1, report.stderr + report.stdout);
    assert.deepEqual(
      differing(report),
      NAMES.map((mode) => `packages: differs: ${fine}: ${mode} compile: text`),
    );
  }
  // (a gate that answers alike leaves nothing apart, but what it hides, compared past it)
  const alike = await gated("alike", () => refusal);
  assert.deepEqual([alike.status, alike.lines[0]], [0, "equal"], alike.stdout);
  const hidden = await gated("hidden", () => refusal, true);
  assert.deepEqual(
    [hidden.status, differing(hidden)],
    [1, NAMES.map((mode) => `packages: differs: ${fine}: ${mode} route: facts`)],
  );
  // (a message that quotes a source in a line that reads as a stack's frame)
  const quoting = "stopped\n    at PRIVATE_TEXT (private.tease:1:2)";
  const quoted = await gated("quoting", (isHead) => (isHead ? quoting : null));
  assert.equal(quoted.status, 1);
  assert.doesNotMatch(
    quoted.stdout +
      readFileSync(
        join(folder, "quoting", "results", "p-packages", "c0000000000000", "out", "packages.jsonl"),
        "utf8",
      ),
    /PRIVATE_TEXT|private\.tease/u,
  );
});

test("a compile without a plan is read and compared by all it gives: a limit's error, another error at one place, a refusal that errors are told in place of, a checker reached without a core request, or one reached on one tree alone (#7360)", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "families-evidence-report-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const BACKEND = "src/type-inference/core/backend.js";
  // (the compiler, as `compile` writes its body, and the gate, which the research route passes, as `gate` does)
  const report = (
    name: string,
    compile: (isHead: boolean) => string,
    gate: (isHead: boolean) => string,
  ) =>
    reportOf(join(folder, name), (isHead) => {
      const modules = packageModules(false);
      const backend = modules[BACKEND]!;
      if (!backend.includes("gated(request);"))
        throw new Error("the fixture's route no longer has the gate this test changes");
      return {
        ...modules,
        [BACKEND]: backend.replace("gated(request);", gate(isHead)),
        "src/compiler.js": `export function compileProjectWithBackend(files, options, backend) {
  ${compile(isHead)}
}
`,
      };
    });
  const parsed = `if (files[0].source.includes("unparsed")) return { plan: null, diagnostics: [] };`;
  const analysed = `const { checked } = backend.analyze({ files });
  return { plan: checked.errors ? null : { instructions: [] }, diagnostics: checked.diagnostics };`;
  const differing = ({ lines }: { lines: string[] }) =>
    lines.filter((line) => line.startsWith("packages: differs: "));
  const inEach = (what: string) =>
    NAMES.map((mode) => `packages: differs: package c39d03b0c0d5: ${mode} ${what}`);
  const refusal = (what: string, more = "") =>
    `throw Object.assign(new Outside(false), { what: "${what}"${more} });`;

  // (a limit: the compiler tells its own error, and the checker gave nothing)
  const limited = (code: string) => `${parsed}
  try {
    ${analysed}
  } catch {
    return { plan: null, diagnostics: [{ code: "${code}" }] };
  }`;
  const nested = () => `throw new Error("a limit");`;
  const limit = await report("limit", () => limited("TSC012"), nested);
  assert.deepEqual([limit.status, limit.lines[0]], [0, "equal"], limit.stdout);
  const limits = await report("limits", (isHead) => limited(isHead ? "TSC013" : "TSC012"), nested);
  assert.deepEqual([limits.status, differing(limits)], [1, inEach("compile: diagnostics")]);
  // (a limit met only when the facts are made, after the checked result)
  const late = await report(
    "late",
    () => limited("TSC012"),
    () => `return { checked: { diagnostics: [] }, facts() { throw new Error("a limit"); } };`,
  );
  assert.deepEqual([late.status, late.lines[0]], [0, "equal"], late.stdout);

  // (an error of one class from one place)
  const compiled = () => `${parsed}\n  ${analysed}`;
  const said = await report(
    "said",
    compiled,
    (isHead) => `throw new Error("${isHead ? "head" : "base"} says this");`,
  );
  assert.deepEqual([said.status, differing(said)], [1, inEach("compile: text")], said.stdout);

  // (the refusal itself never leaves the backend: the errors it proved do)
  const proved = ", proved: { errors: true, diagnostics: [{ code: 'TSV043' }] }";
  const same = await report("same", compiled, () => refusal("a form", proved));
  assert.deepEqual([same.status, same.lines[0]], [0, "equal"], same.stdout);
  const told = await report("told", compiled, (isHead) =>
    refusal(isHead ? "another form" : "a form", proved),
  );
  assert.deepEqual([told.status, differing(told)], [1, inEach("compile: refused")], told.stdout);

  // (`broken`, for which the test helper gives no request, reaches the checker, which refuses it)
  const unrequested = await report(
    "unrequested",
    () => analysed,
    () => refusal("a form"),
  );
  assert.deepEqual([unrequested.status, unrequested.lines[0]], [0, "equal"], unrequested.stdout);

  // (one error from one place, before the checker on the base and after it on the head)
  const reached = await report(
    "reached",
    (isHead) => `${parsed}
  ${isHead ? "backend.analyze({ files });" : ""}
  throw new Error("stopped");`,
    () => "",
  );
  assert.equal(reached.status, 1, reached.stdout);
  assert.ok(
    differing(reached).every((line) => line.endsWith(" compile: analysed")),
    reached.stdout,
  );
  assert.equal(differing(reached).length, NAMES.length);

  // (two plans that the runner cannot hash: its own failure, never the compile's throw alike on both trees)
  const deep = await report(
    "deep",
    (isHead) => `${parsed}
  backend.analyze({ files });
  return { plan: { of: ${isHead}, unwritable: 1n }, diagnostics: [] };`,
    () => "",
  );
  const unhashed = /package c39d03b0c0d5.*a value could not be hashed/u;
  assert.equal(deep.status, 3, deep.stdout);
  assert.ok(
    deep.lines.some((line) => unhashed.test(line)),
    deep.stdout,
  );
  // (nor the analysis's, where the tree's own text of the answers overflows; another `RangeError` is the tree's throw)
  for (const [message, status] of [
    ["Maximum call stack size exceeded", 3],
    ["Invalid string length", 3],
    // (threw alike, so nothing completed)
    ["a range of the compiler's", 1],
  ] as const) {
    const answers = await reportOf(join(folder, `answers ${message.length}`), () => ({
      ...unparsedGets("TSP001"),
      "tests/helpers/type-core-oracles-answers.js": `export function everyAnswer() {
  throw new RangeError(${JSON.stringify(message)});
}
`,
    }));
    assert.equal(answers.status, status, answers.stdout);
    assert.equal(
      answers.lines.some((line) => unhashed.test(line)),
      status === 3,
      answers.stdout,
    );
  }
});

test("a throw's place quotes nothing of what was thrown: a value that is no error, and an error whose message its stack does not hold, give the class alone (#7360)", async () => {
  const { throwPlace }: { throwPlace(thrown: unknown): string } = await import(
    pathToFileURL(resolve("tests/families/thrown.mjs")).href
  );
  const quoting = "PRIVATE\n    at PRIVATE_TEXT (private.tease:1:2)";
  // (its stack read, so made, before its message changes)
  const changed = new RangeError(quoting);
  assert.match(changed.stack!, /PRIVATE_TEXT/u);
  changed.message = "another";
  assert.deepEqual(
    ["PRIVATE: text", quoting, null, { message: quoting }, changed].map(throwPlace),
    ["thrown", "thrown", "thrown", "thrown", "RangeError"],
  );
  assert.match(throwPlace(new TypeError(quoting)), /^TypeError at .*families-evidence-records/u);
});
