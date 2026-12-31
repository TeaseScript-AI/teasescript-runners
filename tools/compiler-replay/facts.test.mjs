import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sourceKey } from "../../tests/families/sources.mjs";
import { CORPUS_CASES } from "./common.mjs";
import { facts } from "./facts.mjs";
import {
  apart,
  areaAttempt,
  jobId,
  mode,
  planJob,
  setAttempt,
  writeLibrary,
} from "./test-fixtures.mjs";

/**
 * A stand-in built tree whose candidate route answers each invented source by `routes` (`compiler.js` text), `d`
 * making a diagnostic; its default compile throws, so that a fact made from it fails the test.
 */
function tree(folder, { routes }, library = null) {
  const src = join(folder, "dist", "src");
  mkdirSync(join(src, "type-inference", "core"), { recursive: true });
  writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
  writeFileSync(
    join(src, "type-inference", "core", "backend.js"),
    "export const CORE_BACKEND = {};\n",
  );
  writeFileSync(
    join(src, "compiler.js"),
    `class CandidateOutsideSlice extends Error {
  constructor(path, site, what, limit) { super(what); this.name = "CandidateOutsideSlice"; Object.assign(this, { path, site, what, limit }); }
}
const d = (code, line) => ({ code, severity: "error", path: "main.tease", span: { start: { line } } });
const route = (files) => { const source = files[0].source; ${routes} };
export const compileProjectWithBackend = (files) => route(files);
export const compileProject = () => { throw new Error("the default compile"); };
`,
  );
  if (library !== null) writeLibrary(folder, library);
  return folder;
}

const HEAD = {
  routes: `if (["plan", "plan apart", "loop on the base"].includes(source)) return { plan: {}, diagnostics: [] };
  if (source === "error") return { plan: null, diagnostics: [d("TSV001", 3), d("TSV002", 5)] };
  if (source === "decline") throw new CandidateOutsideSlice("main.tease", { file: 0, start: 3, end: 9 }, "this assignment", true);
  if (source === "loop") for (;;);
  if (source === "grow") { const kept = []; for (let i = 0; i < 200; i += 1) kept.push(new Array(1e5).fill(source)); return { plan: { p: kept.length }, diagnostics: [] }; }
  throw new TypeError("boom");`,
};
const BASE = {
  routes: `if (source.startsWith("loop")) for (;;);
  throw new CandidateOutsideSlice("main.tease", { file: 0, start: 0, end: 1 }, "this assignment", false);`,
};
// (its publication's parts: `["a", <source>, typeof gc]`, gc given as the runner's child has it; "throw" throws)
const ORACLE = `export const MODES = [false, true].flatMap((reversed) => [false, true].map((unshared) => ({ reversed, unshared })));
export function publicationHashes(files) {
  if (files[0].source === "throw") throw new Error("oracle boom");
  return { parts: ["a", files[0].source, typeof gc], unanswered: 0 };
}
`;
/** The stored hash of `source`'s publication under `ORACLE`, derived apart: the first 16 digits of the sha256 of its parts' JSON. */
const storedOf = (source) =>
  createHash("sha256")
    .update(JSON.stringify(["a", source, "function"]))
    .digest("hex")
    .slice(0, 16);

const differing = (source, fields = {}) => ({
  source,
  mode: "rev-on",
  check: "publication",
  base: storedOf(source),
  head: "f".repeat(16),
  part: 1,
  parts: [2, 2],
  files: [{ path: "main.tease", source }],
  globals: ["hostValue"],
  ...fields,
});

/** As `run`'s base: the step finds the tree itself, as in a queue job. */
const IN_JOB = Symbol("in a job");

/** `facts`' lines for an area attempt of `differences`, with `options`, and how often it asked for the stored base's tree. */
async function run(root, differences, options, base) {
  planJob(root, {
    n: 1,
    set: null,
    rings: [[...new Set(differences.map((d) => placeOf(d.source)))]],
  });
  areaAttempt(root, jobId("a", 0), 0, { n: 1, differences });
  const out = join(root, "facts.jsonl");
  rmSync(out, { force: true });
  const calls = [];
  const status = await facts(
    {
      positional: ["area", join(root, "p-areas", jobId("a", 0), "out", "rings.work.jsonl")],
      options: { head: join(root, "head"), out, ...options },
    },
    base === IN_JOB ? undefined : (commit) => (calls.push(commit), base),
  );
  const lines = existsSync(out)
    ? readFileSync(out, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : null;
  return { status, lines, calls };
}

const placeOf = (source) =>
  JSON.stringify([
    "g",
    source,
    sourceKey({ files: [{ path: "main.tease", source }], globals: ["hostValue"] }),
  ]);

test("facts: each differing source of an area, once, gives the head's route and the stored base's route and check, from the base tree taken once, and compiles no source by the default compile", async () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-facts-"));
  try {
    tree(join(root, "head"), HEAD);
    const base = tree(join(root, "base"), BASE, ORACLE);
    const { status, lines, calls } = await run(
      root,
      [
        differing("plan"),
        differing("plan", { mode: "src-on" }),
        differing("plan apart", { base: "0".repeat(16) }),
        differing("error"),
        differing("decline"),
        differing("throw"),
      ],
      { "base-commit": "c".repeat(40) },
      base,
    );
    assert.deepEqual([status, calls], [0, ["c".repeat(40)]]);
    const declined = {
      declined: {
        what: "this assignment",
        site: { path: "main.tease", file: 0, start: 0, end: 1 },
        limit: false,
      },
    };
    const line = (source, records, route, store) => ({
      part: "rings",
      place: placeOf(source),
      records,
      head: { from: "head run", route },
      base: { from: "base recompile", route: declined },
      store: {
        run: { mode: "rev-on", check: "publication" },
        stored: store.stored ?? storedOf(source),
        ...store,
      },
    });
    const plan = { plan: true, diagnostics: [] };
    const error = {
      plan: false,
      diagnostics: ["TSV001 error main.tease:3", "TSV002 error main.tease:5"],
    };
    assert.deepEqual(lines, [
      line("plan", 2, plan, { result: "agrees" }),
      line("plan apart", 1, plan, {
        stored: "0".repeat(16),
        result: "disagrees",
        got: storedOf("plan apart"),
      }),
      line("error", 1, error, { result: "agrees" }),
      line(
        "decline",
        1,
        {
          declined: {
            what: "this assignment",
            site: { path: "main.tease", file: 0, start: 3, end: 9 },
            limit: true,
          },
        },
        { result: "agrees" },
      ),
      line(
        "throw",
        1,
        { threw: "TypeError: boom" },
        { result: "failed", error: "Error: oracle boom" },
      ),
    ]);
    // (in a queue job, whose command can make no tree: the one the queue made)
    process.env.SX_TREE_base = base;
    const queued = await run(root, [differing("plan")], { "base-commit": "c".repeat(40) }, IN_JOB);
    assert.deepEqual(queued.lines, [line("plan", 1, plan, { result: "agrees" })]);
  } finally {
    delete process.env.SX_TREE_base;
    rmSync(root, { recursive: true, force: true });
  }
});

test("facts: a compile past its child's time or heap is that tree's failure, a base sx-tree cannot give fails each base fact and check, and every line is kept", async () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-facts-"));
  try {
    tree(join(root, "head"), HEAD);
    // (each limit alone: `grow` keeps about 160 MB and then ends, so only the heap can end it; `plan` after it compiles)
    const past = async (sources, limit) =>
      (
        await run(
          root,
          sources.map((source) => differing(source)),
          { "base-commit": "c".repeat(40), ...limit },
          { failed: "sx-tree c: exit 1" },
        )
      ).lines;
    const lines = [
      ...(await past(["loop"], { timeout: "0.5" })),
      ...(await past(["grow", "plan"], { memory: "64" })),
    ];
    const failed = (why) => ({ failed: why });
    const plan = { plan: true, diagnostics: [] };
    assert.deepEqual(
      lines.map((l) => [l.head, l.base.route, l.store.result, l.store.error]),
      [
        [
          { from: "head run", route: failed("time limit of 0.5 s") },
          failed("sx-tree c: exit 1"),
          "failed",
          "sx-tree c: exit 1",
        ],
        [
          { from: "head run", route: failed("heap of 64 MB") },
          failed("sx-tree c: exit 1"),
          "failed",
          "sx-tree c: exit 1",
        ],
        [
          { from: "head run", route: plan },
          failed("sx-tree c: exit 1"),
          "failed",
          "sx-tree c: exit 1",
        ],
      ],
    );
    // (a child that the step's own time ends is no failure, but a source without facts, and so is each after it: neither
    // the base's tree nor its compile starts, #9638; setup may take 2 s)
    const sources = [differing("loop"), differing("plan")];
    const spent = await run(root, sources, { "base-commit": "c".repeat(40), within: "3" });
    const skipped = (source) => ({
      part: "rings",
      place: placeOf(source),
      records: 1,
      skipped: "time",
    });
    assert.deepEqual([spent.calls, spent.lines], [[], [skipped("loop"), skipped("plan")]]);
    // (but a head that its own limit ended stays a failure where the base has no time left)
    tree(join(root, "base"), BASE);
    const own = { base: join(root, "base"), timeout: "2.5", within: "5" };
    const [kept] = (await run(root, [differing("loop")], own)).lines;
    assert.deepEqual(
      [kept.head.route, kept.base.route],
      [failed("time limit of 2.5 s"), failed("no time left within --within")],
    );
    const cut = await run(root, [differing("loop on the base")], {
      base: join(root, "base"),
      within: "3",
    });
    assert.deepEqual(cut.lines, [skipped("loop on the base")]);
    // (past --within, a source is skipped, its line kept)
    const late = await run(
      root,
      [differing("plan")],
      { "base-commit": "c".repeat(40), within: "0" },
      {},
    );
    assert.deepEqual(late.lines, [skipped("plan")]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("facts: a record with no differing source writes nothing and takes no tree; one it cannot read, a set against a stored base, a corpus record without CASES_JSON, or an --out that exists, is refused; a set's differing source is the corpus's unit of its name and key, beside a base tree it was given", async () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-facts-"));
  const was = process.env.CASES_JSON;
  try {
    tree(join(root, "head"), HEAD);
    const base = tree(join(root, "base"), BASE);
    const none = await run(root, [], { "base-commit": "c".repeat(40) }, base);
    assert.deepEqual([none.status, none.lines, none.calls], [0, null, []]);
    const options = { head: root, base, out: join(root, "x.jsonl") };
    await assert.rejects(
      facts({ positional: ["area", join(root, "missing.jsonl")], options }),
      /missing\.jsonl: no file/u,
    );
    const stored = { head: root, "base-commit": "c", out: "x" };
    await assert.rejects(
      facts({ positional: ["set", join(root, "plans.jsonl")], options: stored }),
      /usage/u,
    );
    const files = [{ path: "main.tease", source: "error" }];
    const key = sourceKey({ files, globals: ["hostValue", "hostOther", "hostInit"] });
    process.env.CASES_JSON = join(root, "cases.json");
    writeFileSync(
      process.env.CASES_JSON,
      // (two units of the name n: the record's key picks one)
      JSON.stringify([
        { name: "n", files: [{ path: "main.tease", source: "plan" }] },
        { name: "n", files },
        { name: "m", files: [] },
      ]),
    );
    const row = (name, k, modes) => ({ set: "corpus", name, key: k, runs: 4, differing: 1, modes });
    const records = [
      row("n", key, [mode(0), mode(1, apart("plan")), mode(2, apart("diagnostics"))]),
      row("m", sourceKey({ files: [], globals: ["hostValue", "hostOther", "hostInit"] }), [
        mode(0),
      ]),
    ];
    planJob(root, { sets: 1, set: () => records });
    setAttempt(root, jobId("b", 0), 0, { n: 1, records, header: { cases: "c".repeat(64) } });
    const out = join(root, "set.jsonl");
    const set = join(root, "p-set", jobId("b", 0), "out", "plans.jsonl");
    // (without CASES_JSON a corpus record is refused before anything runs, by the sha256 it read)
    const cases = process.env.CASES_JSON;
    delete process.env.CASES_JSON;
    await assert.rejects(
      facts({ positional: ["set", set], options: { head: join(root, "head"), base, out } }),
      {
        message: `facts: CASES_JSON is unset: set it to the cases file this record read, of sha256 ${"c".repeat(64)}; the corpus's is ${CORPUS_CASES} (tests/families/README.md)`,
      },
    );
    assert.equal(existsSync(out), false);
    // (but not a record of a folder named corpus, which read no corpus)
    setAttempt(root, jobId("c", 0), 0, { n: 1, records: [records[1]] });
    const folder = join(root, "p-set", jobId("c", 0), "out", "plans.jsonl");
    assert.equal(
      await facts({
        positional: ["set", folder],
        options: { head: join(root, "head"), base, out },
      }),
      0,
    );
    process.env.CASES_JSON = cases;
    assert.equal(
      await facts({ positional: ["set", set], options: { head: join(root, "head"), base, out } }),
      0,
    );
    const error = {
      plan: false,
      diagnostics: ["TSV001 error main.tease:3", "TSV002 error main.tease:5"],
    };
    assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), {
      part: "set",
      place: JSON.stringify(["n", key]),
      records: 2,
      head: { from: "head run", route: error },
      base: {
        from: "base recompile",
        route: {
          declined: {
            what: "this assignment",
            site: { path: "main.tease", file: 0, start: 0, end: 1 },
            limit: false,
          },
        },
      },
      store: null,
    });
    // (a second record into that --out is refused, the file kept: one record's facts a file)
    const kept = readFileSync(out, "utf8");
    await assert.rejects(
      facts({ positional: ["set", set], options: { head: join(root, "head"), base, out } }),
      /set\.jsonl exists: give each record its own --out, and collect several with cat/u,
    );
    assert.equal(readFileSync(out, "utf8"), kept);
    // (and one made after that first look, before the file is created: another run's, kept)
    const raced = join(root, "raced.jsonl");
    const pending = facts({
      positional: ["set", set],
      options: { head: join(root, "head"), base, out: raced },
    });
    writeFileSync(raced, "another run's\n");
    await assert.rejects(pending, /raced\.jsonl exists/u);
    assert.equal(readFileSync(raced, "utf8"), "another run's\n");
    // (and so is a link to nothing, its target not made, though the record has no differing source)
    const link = join(root, "link.jsonl");
    symlinkSync(join(root, "nowhere.jsonl"), link);
    const empty = join(root, "p-areas", jobId("a", 0), "out", "rings.work.jsonl");
    await assert.rejects(
      facts({
        positional: ["area", empty],
        options: { head: join(root, "head"), base, out: link },
      }),
      /link\.jsonl exists/u,
    );
    assert.equal(existsSync(join(root, "nowhere.jsonl")), false);
  } finally {
    if (was === undefined) delete process.env.CASES_JSON;
    else process.env.CASES_JSON = was;
    rmSync(root, { recursive: true, force: true });
  }
});
