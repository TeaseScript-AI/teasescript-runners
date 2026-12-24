import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sourceKey } from "../../tests/families/sources.mjs";
import { apart, mode, ran, results, tool } from "./test-fixtures.mjs";

/**
 * A built tree's modules a run is made with, which publish what the source's text says: `declines` and `throws`, a plan
 * otherwise, whose parts are the head's own where the text names them, each encoded as the oracle library encodes it.
 */
const modules = (head) => {
  const own = (word) => `(${head} && source.includes("${word}"))`;
  return {
    "type-core-oracles-modes.js":
      "export const MODES = [{ reversed: false, unshared: false }, { reversed: true, unshared: true }];\n",
    "type-core-held-host.js":
      'export const HELD_MODES = [{ name: "forward", run: (make) => make() }, { name: "reversed", run: (make) => make() }];\n',
    "type-core-oracles-stops.js":
      "export const stopSet = ([{ source }]) => ({ passes: " +
      `${own("passes")} ? 2 : 1, stops: [], record: JSON.stringify({ checks: ${own("passes")} ? [3, 4] : [1, 2] }) });\n`,
    "type-core-oracles-publication.js": `export function publishedRoute([{ source }]) {
  if (source.includes("exits")) process.exit(3);
  if (${own("breaks")}) throw new RangeError("only here");
  if (${own("limits")}) throw Object.assign(new Error("too deep"), { name: "TypeAnalysisRefused", stack: "TypeAnalysisRefused: too deep" });
  if (source.includes("throws")) throw new RangeError("deep\\nin the text");
  if (source.includes("declines") || ${own("refused")}) return { text: JSON.stringify({ outside: "a form" }) };
  const said = ${own("words")} ? "Write it so." : "Write it thus.";
  const plan = {
    instructions: [
      ...(${own("inserts")} ? [{ kind: "stop" }] : []),
      { kind: ${own("kind")} ? "ask" : "say" },
      { kind: "store", ...(${own("checked")} || (${!head} && source.includes("unchecks")) ? { typeCheck: { place: "a" } } : {}) },
    ],
  };
  const span = { start: { line: 0, column: 4 }, end: { line: 0, column: ${own("wider")} ? 9 : 5 } };
  const warning = { severity: "warning", code: "TSV001", path: "main.tease", span };
  const diagnostics = [
    ...(${own("gains")} ? [{ ...warning, message: "Another." }] : []),
    { ...warning, message: said },
  ];
  if (source.includes("swaps")) diagnostics[${head} ? "unshift" : "push"]({ ...warning, message: "Second." });
  return { text: JSON.stringify({ plan: source.includes("wrong") ? null : plan, diagnostics }) };
}
const encoded = (value) => JSON.stringify(JSON.stringify(value));
export function publicationParts([{ source }], mode, globals) {
  if (source.includes("unparsed")) return null;
  // (a head that differs otherwise in each mode)
  const own = !source.includes("by mode") ? source : mode.unshared ? "kind" : "words";
  const long = "x".repeat(300);
  const items = !source.includes("items") ? [] : ${head} ? ["new", long + "b"] : [long + "a"];
  const order = !source.includes("ordered") ? {} : { of: ${head} ? { b: 2, a: 1, constructor: 1 } : { a: 1, b: 2 } };
  const type = ${own("typed")} ? "text" : ${own("long")} ? long + "b" : source.includes("long") ? long + "a" : "integer";
  return {
    answers: encoded({ types: [type, ...items], ...order }),
    record: encoded({ record: [], serialized: [${own("recorded")} ? 2 : 1] }),
    occurrences: ["1", ${own("occurs")} ? "3" : "2", ...(${own("more")} ? ["4"] : [])],
    route: JSON.stringify(publishedRoute([{ source: own }], globals).text),
    ...(source.includes("unasked") ? { unanswered: 2, unansweredBy: { by: "room" } } : { unanswered: 0 }),
  };
}
`,
  };
};

/**
 * A stand-in `sx-job` in \`bin\` that runs a submitted job's command at once, as the queue does, on the two trees of
 * \`home\`, and keeps its result under \`home\`; \`wait\` ends at once. Its calls, one a line, in \`calls\`.
 */
function queueThatRuns(bin, home) {
  writeFileSync(
    join(bin, "sx-job"),
    `#!${process.execPath}
const { spawnSync } = require("child_process");
const fs = require("fs");
const words = (line) => spawnSync("bash", ["-c", "printf '%s\\\\0' " + line], { encoding: "utf8" }).stdout.split("\\0").slice(0, -1);
const [step, ...rest] = process.argv.slice(2);
const batch = step === "submit-batch" ? fs.readFileSync(rest[0], "utf8").trim().split("\\n").map(words) : [];
for (const args of step === "submit-batch" ? batch : [[step, ...rest]]) {
  fs.appendFileSync("${bin}/calls", JSON.stringify(args) + "\\n");
  if (step !== "submit-batch") continue;
  const id = String(fs.readFileSync("${bin}/calls", "utf8").split("\\n").length).padStart(14, "0");
  const of = (name) => args.flatMap((arg, at) => (args[at - 1] === name ? [arg] : []));
  const at = "${home}/jobs/results/" + of("--owner")[0] + "/" + of("--campaign")[0] + "/" + id;
  fs.mkdirSync(at + "/in", { recursive: true });
  fs.mkdirSync(at + "/out");
  for (const file of of("--in")) fs.copyFileSync(file, at + "/in/" + file.split("/").at(-1));
  const env = { ...process.env, SX_IN: at + "/in", SX_OUT: at + "/out" };
  for (const tree of ["base", "head"]) env["SX_TREE_" + tree] = "${home}/" + tree;
  const { status } = spawnSync("bash", ["-c", args.at(-1)], { env, stdio: "ignore" });
  const record = { ...${JSON.stringify(ran("apart"))}, name: of("--name")[0], id, exit: status };
  fs.writeFileSync(at + "/meta.json", JSON.stringify(process.env.LOST ? { ...record, exit: 1, outcome: "exit 1" } : record));
  // (an attempt before the job's last, which the queue keeps beside it)
  if (process.env.RETRIED) {
    fs.mkdirSync(at + ".attempt1");
    fs.writeFileSync(at + ".attempt1/meta.json", JSON.stringify({ ...record, exit: 1, outcome: "lost" }));
  }
  console.log(id);
}
`,
    { mode: 0o755 },
  );
  return () =>
    readFileSync(join(bin, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
}

test("apart makes each differing source of a replay again on both trees and prints what differs by part, base beside head; one alike now, or not made, is named and never passed over (#8680)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-apart-"));
  const calls = queueThatRuns(home, home);
  for (const tree of ["base", "head"]) {
    const helpers = join(home, tree, "dist", "tests", "helpers");
    mkdirSync(helpers, { recursive: true });
    writeFileSync(join(home, tree, "package.json"), '{"type":"module"}\n');
    for (const [file, text] of Object.entries(modules(tree === "head")))
      writeFileSync(join(helpers, file), text);
  }
  const differing = (source, fields = {}) => ({
    source,
    mode: "src-on",
    check: "publication",
    base: "a".repeat(16),
    head: "b".repeat(16),
    part: 4,
    parts: [5, 5],
    files: [{ path: "main.tease", source }],
    globals: ["hostValue"],
    ...fields,
  });
  // (each source's name is its text, which says what differs)
  const areas = [
    differing("words"),
    differing("words", { mode: "rev-off" }),
    differing("by mode"),
    differing("by mode", { mode: "rev-off", head: "c".repeat(16) }),
    differing("gains and wider"),
    differing("inserts and unchecks"),
    differing("recorded", { part: 1 }),
    differing("long", { part: 0 }),
    differing("typed but unasked", { part: 0 }),
    differing("words and wider"),
    differing("ordered", { part: 0 }),
    differing("items", { part: 0 }),
    differing("more", { part: 4, parts: [5, 6] }),
    differing("occurs, its second", { part: 3 }),
    differing("occurs, not its first", { part: 2 }),
    differing("kind, not its answers", { part: 0 }),
    differing("words and swaps"),
    differing("breaks"),
    ...["limits", "kind, not its refusal"].map((source) =>
      differing(source, {
        part: undefined,
        parts: undefined,
        refused: { base: null, head: "TypeAnalysisRefused: too deep" },
      }),
    ),
    differing("kind, not its parse", { part: undefined, parts: undefined }),
    // (no differing source: what threw is not compared)
    ...[{ head: "e" }, { base: "e", head: "e" }].map((thrown) => ({
      source: `threw on ${Object.keys(thrown).length}`,
      mode: "src-on",
      check: "publication",
      thrown,
      files: [{ path: "main.tease", source: `threw on ${Object.keys(thrown).length}` }],
      globals: ["hostValue"],
    })),
    differing("typed and occurs", { part: 0 }),
    differing("kind and checked"),
    differing("wider"),
    differing("refused"),
    differing("passes", { check: "stops natural", part: undefined, parts: undefined }),
    differing("alike", { part: 0 }),
    differing("throws"),
    differing("exits"),
  ];
  const corpus = [
    "words in the set",
    "work alone",
    "kind, not its text",
    "words, not its plan",
  ].map((source) => ({ name: source, files: [{ path: "main.tease", source }] }));
  const bytes = JSON.stringify(corpus);
  const globals = ["hostValue", "hostOther", "hostInit"];
  const setRow = ({ name, files }, ...fields) => ({
    set: "corpus",
    name,
    key: sourceKey({ files, globals }),
    runs: 4,
    differing: 1,
    modes: [mode(0), mode(1, apart(...fields))],
  });
  const records = [
    setRow(corpus[0], "diagnostics"),
    setRow(corpus[1], "trace"),
    setRow(corpus[2], "diagnostics"),
    setRow(corpus[3], "plan"),
  ];
  const cases = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(home, "cases.json"), bytes);
  const root = results(
    "p",
    () => ({ area: { differences: areas }, set: { records, header: { cases } } }),
    { n: 1, sets: 1 },
  );
  const commits = { base: "b".repeat(40), head: "e".repeat(40) };
  const planRecord = join(root, "p-plan", "f0000000000000", "meta.json");
  writeFileSync(planRecord, JSON.stringify({ ...ran("plan"), commits }));
  const env = { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}` };
  const run = (args, more = {}) =>
    spawnSync(process.execPath, [tool, "apart", "p", "--owner", "o", "--results", root, ...args], {
      encoding: "utf8",
      env: { ...env, CASES_JSON: join(home, "cases.json"), ...more },
    });
  const place = (d) => JSON.stringify(["g", d.source, sourceKey(d)]);
  try {
    const all = run(["--json", join(home, "out.json")]);
    assert.equal(all.status, 1, all.stderr + all.stdout);
    const [head, ...lines] = all.stdout.trimEnd().split("\n");
    assert.equal(head, "30 sources of p, 11 without the difference recorded, or not shown whole");
    assert.equal(
      lines[0],
      "sources by part that differs: errors and warnings 10, plan 7, diagnostics 7, checks 2, record 1, answers 5, occurrences 4, stops 1",
    );
    const blockOf = (source) => {
      const at = lines.findIndex((line) => line.includes(`"${source}"`));
      const end = lines.findIndex((line, i) => i > at && !line.startsWith(" "));
      return lines
        .slice(at, end === -1 ? undefined : end)
        .map((line, i) => (i === 0 ? line.replace(/^.*\]: /u, "") : line));
    };
    const warned = (said) => `warning TSV001 main.tease:1:5 ${said}`;
    const wording = [
      "  errors and warnings:",
      `    - ${warned("Write it thus.")}`,
      `    + ${warned("Write it so.")}`,
    ];
    const kind = ["  plan:", '    .instructions[0].kind: "say" | "ask"'];
    const unended = [
      ...wording.slice(0, 2),
      "  diagnostics:",
      '    main.tease:1:5 TSV001: {"span":{"start":{"line":0,"column":4},"end":{"line":0,"column":5}}} | none',
    ];
    const notShown = (part) =>
      `  NOT SHOWN: the replay recorded ${part}, and what differs here is no part of that`;
    for (const [source, block] of [
      // (one run stands for the modes whose hashes are alike, and names them; each of two that differ is made)
      ["words", ["plan (src-on and rev-off publication, recorded: route)", ...wording]],
      ["by mode", ["plan (src-on publication, recorded: route)", ...wording]],
      // (another field of a diagnostic that both trees give, beside one gained)
      [
        "gains and wider",
        [
          "plan (src-on publication, recorded: route)",
          "  errors and warnings:",
          `    + ${warned("Another.")}`,
          "  diagnostics:",
          "    [0].span.end.column: 5 | 9",
          '    main.tease:1:5 TSV001: none | {"span":{"start":{"line":0,"column":4},"end":{"line":0,"column":9}}}',
        ],
      ],
      // (another field of a diagnostic that is also worded otherwise)
      [
        "words and wider",
        [
          "plan (src-on publication, recorded: route)",
          ...wording,
          "  diagnostics:",
          "    main.tease:1:5 TSV001 .span.end.column: 5 | 9",
        ],
      ],
      // (the same members in another order, which the replay's text of them tells apart)
      [
        "ordered",
        [
          "plan (src-on publication, recorded: answers)",
          "  answers:",
          "    .of.constructor: none | 1",
          '    .of (key order): ["a","b"] | ["b","a"]',
        ],
      ],
      // (two long items that begin alike, each shown where they part)
      [
        "items",
        [
          "plan (src-on publication, recorded: answers)",
          "  answers:",
          "    .types.length: 2 | 3",
          `    .types[1]: …${"x".repeat(60)}a" | none`,
          '    .types[1]: none | "new"',
          `    .types[2]: none | …${"x".repeat(60)}b"`,
        ],
      ],
      // (the one reworded also stands elsewhere now)
      [
        "words and swaps",
        [
          "plan (src-on publication, recorded: route)",
          ...wording,
          "  diagnostics:",
          `    (order): ["${warned("Write it so.")}","${warned("Second.")}"] | ["${warned("Second.")}","${warned("Write it so.")}"]`,
        ],
      ],
      // (each recorded part by its own rule: a throw that the replay did not have, or another part, is not it)
      [
        "breaks",
        [
          "base plan | head threw: RangeError: only here (src-on publication, recorded: route)",
          notShown("route"),
          ...unended,
        ],
      ],
      [
        "limits",
        [
          "base plan | head threw: TypeAnalysisRefused: too deep (src-on publication, recorded: a refusal at a limit)",
          ...unended,
        ],
      ],
      [
        "kind, not its refusal",
        [
          "plan (src-on publication, recorded: a refusal at a limit)",
          notShown("a refusal at a limit"),
          ...kind,
        ],
      ],
      [
        "kind, not its parse",
        [
          "plan (src-on publication, recorded: whether it parses)",
          notShown("whether it parses"),
          ...kind,
        ],
      ],
      [
        "kind, not its text",
        ["plan (reversed, recorded: diagnostics only)", notShown("diagnostics only"), ...kind],
      ],
      ["words, not its plan", ["plan (reversed, recorded: plan)", notShown("plan"), ...wording]],
      [
        "more",
        [
          "plan (src-on publication, recorded: occurrence 3 or route)",
          "  occurrences:",
          "    .length: 2 | 3",
          "    [2]: none | 4",
        ],
      ],
      [
        "occurs, its second",
        ["plan (src-on publication, recorded: occurrence 2)", "  occurrences:", "    [1]: 2 | 3"],
      ],
      [
        "occurs, not its first",
        [
          "plan (src-on publication, recorded: occurrence 1)",
          notShown("occurrence 1"),
          "  occurrences:",
          "    [1]: 2 | 3",
        ],
      ],
      [
        "kind, not its answers",
        ["plan (src-on publication, recorded: answers)", notShown("answers"), ...kind],
      ],
      // (lists of two lengths, each item compared: the check lost past the instruction gained)
      [
        "inserts and unchecks",
        [
          "plan (src-on publication, recorded: route)",
          "  checks:",
          '    - {"place":"a"}',
          "  plan:",
          "    .instructions.length: 2 | 3",
          '    .instructions[0]: none | {"kind":"stop"}',
          '    .instructions[1]: {"kind":"store","typeCheck":{"place":"a"}} | none',
          '    .instructions[2]: none | {"kind":"store"}',
        ],
      ],
      [
        "recorded",
        ["plan (src-on publication, recorded: record)", "  record:", "    .serialized[0]: 1 | 2"],
      ],
      [
        "long",
        [
          "plan (src-on publication, recorded: answers)",
          "  answers:",
          `    .types[0]: …${"x".repeat(60)}a" | …${"x".repeat(60)}b"`,
        ],
      ],
      [
        "typed but unasked",
        [
          "plan (src-on publication, recorded: answers)",
          '  NOT COMPARED WHOLE: base 2 nodes unanswered ({"by":"room"}) | head 2 nodes unanswered ({"by":"room"})',
          "  answers:",
          '    .types[0]: "integer" | "text"',
        ],
      ],
      [
        "typed and occurs",
        [
          "plan (src-on publication, recorded: answers)",
          "  answers:",
          '    .types[0]: "integer" | "text"',
          "  occurrences:",
          "    [1]: 2 | 3",
        ],
      ],
      [
        "kind and checked",
        [
          "plan (src-on publication, recorded: route)",
          "  checks:",
          '    + {"place":"a"}',
          "  plan:",
          '    .instructions[0].kind: "say" | "ask"',
          '    .instructions[1].typeCheck: none | {"place":"a"}',
        ],
      ],
      [
        "wider",
        [
          "plan (src-on publication, recorded: route)",
          "  diagnostics:",
          "    [0].span.end.column: 5 | 9",
        ],
      ],
      [
        "refused",
        ["base plan | head declined: a form (src-on publication, recorded: route)", ...unended],
      ],
      [
        "passes",
        [
          "stops (src-on stops natural, recorded: stops natural)",
          "  stops:",
          "    .passes: 1 | 2",
          "    .record.checks[0]: 1 | 3",
          "    .record.checks[1]: 2 | 4",
        ],
      ],
      [
        "alike",
        [
          "plan (src-on publication, recorded: answers)",
          "  ALIKE when made again: the difference the replay recorded is not shown",
        ],
      ],
      [
        "throws",
        [
          "threw: RangeError: deep (src-on publication, recorded: route)",
          "  ALIKE when made again: the difference the replay recorded is not shown",
        ],
      ],
      ["exits", ["not made again: exit 3: "]],
      ["words in the set", ["plan (reversed, recorded: diagnostics only)", ...wording]],
    ])
      assert.deepEqual(blockOf(source), block, source);
    assert.ok(
      lines.includes(
        "rings: sources not compared: threw on the head alone 1, threw on both trees 1",
      ),
      all.stdout,
    );
    assert.ok(
      lines.some((line) => /^rings \["g","threw on 1",.*: threw on the head alone$/u.test(line)),
      all.stdout,
    );
    assert.ok(lines.includes("set: 1 sources apart in their work or questions alone"), all.stdout);
    assert.ok(
      all.stdout.includes(
        '["g","by mode","KEY"]: plan (rev-off publication, recorded: route)\n  plan:\n    .instructions[0].kind: "say" | "ask"\n'.replace(
          "KEY",
          sourceKey(areas[2]),
        ),
      ),
      all.stdout,
    );
    assert.equal(JSON.parse(readFileSync(join(home, "out.json"), "utf8")).length, 30);
    // (its jobs run on the trees of the replay's plan job, in a campaign apart from the replay's)
    const [submitted, waited] = calls();
    for (const words of [
      ["--campaign", "apart-p"],
      ["--commit", `base=${commits.base}`],
      ["--commit", `head=${commits.head}`],
    ])
      assert.ok(submitted.join("\t").includes(words.join("\t")), words.join(" "));
    assert.deepEqual(waited, ["wait", "00000000000002", "--max", "55m"]);
    // (the jobs read again, cut off or not, without a new submission)
    const jobs = /--jobs (\S+)/u.exec(all.stderr)[1];
    const read = run(["--jobs", jobs]);
    assert.deepEqual([read.status, read.stdout], [1, all.stdout]);
    assert.equal(calls().filter(([step]) => step !== "wait").length, 1);
    // (a job that did not end beside them: its sources named, the others' shown)
    const beside = run(["--jobs", `${jobs},ffffffffffffff`]);
    assert.deepEqual([beside.status, beside.stdout], [3, all.stdout]);
    assert.match(beside.stderr, /not ended well: f{14} /u);
    // (jobs that can have run for another selection: no source is laid at one of them)
    const other = run(["--jobs", "ffffffffffffff", "--place", place(areas[0])]);
    assert.equal(other.status, 3);
    assert.match(other.stdout, /: not made again: in no job of these that ended well\n/u);

    const one = run(["--part", "rings", "--place", place(areas[0])]);
    assert.deepEqual([one.status, one.stdout.split("\n").length], [0, 7], one.stdout);
    // (asked by its place, a source apart in its work alone is made again too, and says that no answer differs)
    const [, alone] = records;
    const work = run(["--part", "set", "--place", JSON.stringify([alone.name, alone.key])]);
    assert.equal(work.status, 1);
    assert.match(work.stdout, /plan \(reversed, recorded: work\)\n {2}ALIKE when made again/u);
    const lost = run([], { LOST: "1" });
    assert.equal(lost.status, 3);
    assert.equal(lost.stdout.match(/not made again: job \d{14} not ended well/gu).length, 30);
    assert.match(lost.stderr, /not ended well: \d{14} .*--jobs \d{14}\n/u);
    // (a job that the queue ran again after a lost attempt is read by its last)
    const retried = run(["--part", "rings", "--place", place(areas[0])], { RETRIED: "1" });
    assert.equal(retried.status, 0, retried.stderr);
    for (const [args, why] of [
      [["--part", "none"], /no part none; the replay's parts: rings, set/u],
      [["--class", "k", "--place", "p"], /usage: /u],
    ]) {
      const refused = run(args);
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, why);
    }
    const none = run(["--class", "no such class"]);
    assert.deepEqual(
      [none.status, none.stdout],
      [
        1,
        [
          "no differing source of p of class no such class",
          "rings: sources not compared: threw on the head alone 1, threw on both trees 1",
          `rings ${place(areas.find(({ source }) => source === "threw on 1"))}: threw on the head alone`,
          "rings: 27 sources without facts, so of no class",
          "set: 4 sources without facts, so of no class\n",
        ].join("\n"),
      ],
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
