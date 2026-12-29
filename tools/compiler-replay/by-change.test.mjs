import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sourceKey } from "../../tests/families/sources.mjs";
import { linesByChange, movesOf } from "./by-change.mjs";
import { queueThatRuns, ran, results, tool } from "./test-fixtures.mjs";

/**
 * The oracle modules of the tree of change `n` (the base is 0): what a run publishes moves at the changes that the
 * source's text names, `<part>@<change>`; the plan's version moves at each.
 */
const modules = (n) => {
  const at = `const at = (source, word) => [...source.matchAll(/(\\w+)@(\\d)/g)].filter(([, w, k]) => w === word && k <= ${n}).length;\n`;
  return {
    "type-core-oracles-modes.js":
      "export const MODES = [{ reversed: false, unshared: false }, { reversed: true, unshared: true }];\n",
    "type-core-held-host.js": "export const HELD_MODES = [];\n",
    "type-core-oracles-stops.js": "export const stopSet = () => null;\n",
    "type-core-oracles-publication.js": `${at}export function publishedRoute([{ source }]) {
  if (${n} === 2 && source.includes("exits")) process.exit(3);
  const plan = at(source, "errors") ? null : { version: ${n}, instructions: [{ kind: at(source, "plan") }] };
  const span = { start: { line: 0, column: 4 }, end: { line: 0, column: 5 + at(source, "wider") } };
  const message = "Said " + at(source, "words");
  return { text: JSON.stringify({ plan, diagnostics: [{ severity: "warning", code: "TSV001", path: "main.tease", span, message }] }) };
}
const encoded = (value) => JSON.stringify(JSON.stringify(value));
export const publicationParts = (files) => ({
  answers: encoded(at(files[0].source, "answers")),
  record: encoded([]),
  occurrences: [],
  route: JSON.stringify(publishedRoute(files).text),
  unanswered: ${n} === 3 && files[0].source.includes("unasked") ? 2 : 0,
});
`,
  };
};

test("apart --by-change names the change of a stack at which each differing source moves, and what moves there; one that moves twice, nowhere, or was not made at a change is told apart (Q-749)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-changes-"));
  const calls = queueThatRuns(home, home);
  const commits = [..."01234"].map((digit) => digit.repeat(40));
  for (const [n, commit] of commits.entries()) {
    const helpers = join(home, commit, "dist", "tests", "helpers");
    mkdirSync(helpers, { recursive: true });
    writeFileSync(join(home, commit, "package.json"), '{"type":"module"}\n');
    for (const [file, text] of Object.entries(modules(n))) writeFileSync(join(helpers, file), text);
  }
  // (the stack as git lists it: a title without a number is named by its commit, and one of two with one number by both)
  const titles = [
    "Settle an add (#3706) (#11)",
    "Say it (#12)",
    "A commit of its own",
    "Settle it further (#11)",
  ];
  const log = titles.map((title, k) => `${commits[k + 1]} ${commits[k]}\t${title}`).join("\n");
  writeFileSync(join(home, "log"), `${log}\n`);
  writeFileSync(join(home, "git"), `#!/bin/sh\ncat "${home}/log"\n`, { mode: 0o755 });
  const differing = (source, fields) => ({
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
  const names = [
    "plan@1",
    "words@2",
    "wider@2",
    "answers@1 words@3",
    "answers@1 plan@3",
    "errors@3",
    "still",
    "exits plan@2",
    "unasked words@2",
  ];
  const areas = names.map((name) => differing(name));
  const root = results("p", () => ({ area: { differences: areas } }), { n: 1, sets: 1 });
  const planRecord = join(root, "p-plan", "f0000000000000", "meta.json");
  const of = { base: commits[0], head: commits[4] };
  writeFileSync(planRecord, JSON.stringify({ ...ran("plan"), commits: of }));
  const run = (args, more = {}) =>
    spawnSync(
      process.execPath,
      [tool, "apart", "p", "--owner", "o", "--results", root, "--by-change", ...args],
      {
        encoding: "utf8",
        env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, ...more },
      },
    );
  const place = (d) => `  rings ${JSON.stringify(["g", d.source, sourceKey(d)])}`;
  const [, , , twice, again, , still, exits, unasked] = areas.map(place);
  const [first, third] = ["#11 1111111111", "3333333333"];
  try {
    const all = run(["--part", "rings", "--json", join(home, "out.json")]);
    assert.equal(all.status, 1, all.stderr + all.stdout);
    assert.deepEqual(all.stdout.trimEnd().split("\n"), [
      "9 sources of p at its 4 changes: 5 move at one, 2 at more than one, 1 at none; NOT MADE EVERYWHERE 1: seen to move once 1, more than once 0, not at all 0",
      `${first}: 3 (rings 3): answers 2, plan 1`,
      "#12: 3 (rings 3): errors and warnings 2, diagnostics 1",
      `${third}: 3 (rings 3): errors and warnings 1, plan 1, outcome 1; plan → errors 1`,
      // (a source not made at #12 is laid at it, the next or both)
      `#12 and/or ${third}: 1 (rings 1): plan 1`,
      `MORE THAN ONCE: at ${first}, then ${third}: 2:`,
      twice,
      again,
      "AT NONE: 1:",
      still,
      "NOT MADE in a job that ended: 1 (#12 1):",
      exits,
      `NOT COMPARED WHOLE, nodes unanswered: 1 (${third} 1):`,
      unasked,
    ]);
    const rows = JSON.parse(readFileSync(join(home, "out.json"), "utf8"));
    assert.deepEqual(rows[0].moves, [{ change: first, parts: ["plan"], ends: [] }]);
    // (a job for the base and each change, on that tree alone)
    const jobs = calls().filter(([step]) => step !== "wait");
    assert.deepEqual(
      jobs.map((job) => job[job.indexOf("--commit") + 1]),
      commits.map((commit) => `cut=${commit}`),
    );
    // (a landing's, while another owner's holds the level: it goes on as it is, and says so)
    const held = run(["--part", "rings"], { REPLAY_LEVEL: "landing", HELD: "1" });
    assert.deepEqual([held.status, held.stdout], [1, all.stdout]);
    assert.match(held.stderr, /^not raised to landing: .* is held by another$/mu);
    assert.equal(calls().filter(([step]) => step === "priority").length, 1);
    const ids = /--jobs (\S+)/u.exec(all.stderr)[1];
    assert.match(all.stderr, / --by-change --jobs /u);
    const read = run(["--part", "rings", "--jobs", ids]);
    assert.deepEqual([read.status, read.stdout], [1, all.stdout]);
    const swapped = run(["--part", "rings", "--jobs", ids.split(",").toReversed().join(",")]);
    assert.equal(swapped.status, 2);
    assert.match(swapped.stderr, /ran with the cut 4{40}, not 0{40}/u);
    // (the sources of a file, in the replay's order whatever the file's, with one that does not differ)
    const some = join(home, "some.json");
    writeFileSync(some, JSON.stringify([rows[2], rows[0]]));
    const taken = run(["--sources", some]);
    assert.equal(taken.status, 0, taken.stderr);
    assert.match(taken.stdout, /^2 sources of p at its 4 changes: 2 move at one,/u);
    const of = /--sources \S+ --results \S+ --by-change --jobs (\S+)/u.exec(taken.stderr)[1];
    writeFileSync(some, JSON.stringify([rows[0], rows[2], { part: "rings", place: "gone" }]));
    const absent = run(["--sources", some, "--jobs", of]);
    assert.equal(absent.status, 1, absent.stderr);
    assert.match(absent.stdout, /: 1:\n {2}rings gone\n$/u);
    const lost = run(["--part", "rings"], { LOST: "1" });
    assert.equal(lost.status, 3, lost.stderr);
    assert.match(lost.stdout, /\nNO RESULT of base, #11 1{10}, #12, 3{10}, #11 4{10}: /u);
    // (a stack that does not stand on the replay's base has no such changes)
    writeFileSync(join(home, "log"), `${commits[2]} ${commits[1]}\tSay it (#12)\n`);
    const other = run([]);
    assert.equal(other.status, 2);
    assert.match(other.stderr, /0{40} is not the commit that the changes of 4{40} stand on/u);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("a change without a result leaves no source that moves twice as one that moves once, nor one whose move is not seen as one that moves nowhere (#8787)", () => {
  const changes = ["#1", "#2", "#3"].map((name) => ({ name }));
  const sources = ["twice", "once"].map((place) => ({ part: "rings", place }));
  // (`twice` moves at #1 and #2, `once` at #1)
  const made = [
    [0, 0],
    [1, 1],
    [2, 1],
    [2, 1],
  ].map(
    (plans) =>
      new Map(
        plans.map((plan, i) => [
          JSON.stringify(["rings", sources[i].place]),
          { runs: [{ outcome: "plan", parts: { plan } }] },
        ]),
      ),
  );
  const without = (k, absent) =>
    linesByChange("p", changes, movesOf(changes, sources, made.with(k, undefined)), absent);
  assert.deepEqual(without(1, ["#1"]), [
    "2 sources of p at its 3 changes: 0 move at one, 0 at more than one, 0 at none; NOT MADE EVERYWHERE 2: seen to move once 2, more than once 0, not at all 0",
    "NO RESULT of #1: their jobs have not ended, or not well",
    "#1 and/or #2: 2 (rings 2): plan 2",
  ]);
  assert.deepEqual(without(0, ["base"]), [
    "2 sources of p at its 3 changes: 0 move at one, 0 at more than one, 0 at none; NOT MADE EVERYWHERE 2: seen to move once 1, more than once 0, not at all 1",
    "NO RESULT of base: their jobs have not ended, or not well; without the base, no move is seen up to the first result",
    "#2: 1 (rings 1): plan 1",
  ]);
  assert.deepEqual(movesOf(changes, sources, made.with(0, undefined))[1], {
    ...sources[1],
    moves: [],
    missing: ["base", "#1"],
    unasked: [],
  });
});
