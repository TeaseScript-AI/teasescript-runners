import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sourceKey } from "../../tests/families/sources.mjs";
import { apart, jobId, mode, results, tool } from "./test-fixtures.mjs";

test("sources prints the differing sources of one class or place from the campaign's own records, the set's from the corpus of the sha256 they name; none of either is 1, a corpus of other bytes or a part not run whole 2", () => {
  const differing = (source, text) => ({
    source,
    mode: "rev-on",
    check: "publication",
    base: "a".repeat(16),
    head: "b".repeat(16),
    part: 1,
    parts: [2, 2],
    files: [{ path: "main.tease", source: text }],
    globals: ["hostValue"],
  });
  const [declined, plain] = [differing("s0.0", "say 1"), differing("s0.1", "say 2")];
  const placeOf = (d) => JSON.stringify(["g", d.source, sourceKey(d)]);
  const corpus = [{ name: "n", files: [{ path: "main.tease", source: "say 3" }] }];
  const unit = { files: corpus[0].files, globals: ["hostValue", "hostOther", "hostInit"] };
  const bytes = JSON.stringify(corpus);
  const cases = createHash("sha256").update(bytes).digest("hex");
  const records = [
    {
      set: "corpus",
      name: "n",
      key: sourceKey(unit),
      runs: 4,
      differing: 1,
      modes: [mode(0), mode(1, apart("plan"))],
    },
  ];
  const root = results(
    "p",
    () => ({
      area: { differences: [declined, { ...declined, mode: "src-on" }, plain] },
      set: { records, header: { cases } },
    }),
    { n: 1, sets: 1 },
  );
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [tool, "sources", "p", "--results", root, ...args], {
      encoding: "utf8",
      env: { ...process.env, CASES_JSON: "", ...env },
    });
  try {
    const fact = {
      part: "rings",
      place: placeOf(declined),
      records: 2,
      head: { from: "head run", route: { plan: true } },
      base: {
        from: "base recompile",
        route: { declined: { what: "this assignment", site: {}, limit: false } },
      },
    };
    writeFileSync(
      join(root, "p-areas", jobId("a", 0), "out", "facts.jsonl"),
      `${JSON.stringify(fact)}\n`,
    );
    const classes = "base declined: this assignment | head plan";
    const byClass = run(["--part", "rings", "--class", classes]);
    assert.deepEqual(
      [byClass.status, byClass.stdout],
      [
        0,
        `1 differing sources of rings of class ${classes}\nrings ${placeOf(declined)}: ${classes}\nglobals: ["hostValue"]\n--- main.tease\nsay 1\n`,
      ],
    );
    const byPlace = run(["--part", "rings", "--place", placeOf(plain)]);
    assert.deepEqual(
      [byPlace.status, byPlace.stdout.split("\n")[1]],
      [0, `rings ${placeOf(plain)}: without facts`],
    );
    // (a query that matches nothing writes its empty list over an earlier query's)
    const listed = join(root, "listed.json");
    writeFileSync(listed, "[1]\n");
    const none = run(["--part", "rings", "--class", "base plan", "--json", listed]);
    assert.deepEqual(
      [none.status, none.stdout.split("\n").slice(1, 3).sort(), readFileSync(listed, "utf8")],
      [1, [`1: ${classes}`, "1: without facts"], "[]\n"],
    );
    const file = join(root, "cases.json");
    writeFileSync(file, bytes);
    // (unset, the refusal names the sha256 the records read and the corpus's cases file under the caller's home)
    const unset = run(["--part", "set", "--place", JSON.stringify(["n", sourceKey(unit)])], {
      HOME: "/h",
    });
    assert.equal(unset.status, 2);
    assert.match(
      unset.stderr,
      new RegExp(
        `of sha256 ${cases}; the corpus's is /h/work/evidence/replay-corpus/cases\\.json `,
        "u",
      ),
    );
    const set = run(["--part", "set", "--place", JSON.stringify(["n", sourceKey(unit)])], {
      CASES_JSON: file,
    });
    assert.deepEqual(
      [set.status, set.stdout.split("\n").slice(2, 5)],
      [0, [`globals: ${JSON.stringify(unit.globals)}`, "--- main.tease", "say 3"]],
    );
    writeFileSync(file, `${bytes} `);
    const other = run(["--part", "set", "--place", JSON.stringify(["n", sourceKey(unit)])], {
      CASES_JSON: file,
    });
    assert.equal(other.status, 2);
    assert.match(other.stderr, new RegExp(`the set's records read ${cases}`, "u"));
    // (a record's differences lost: its slot refused, the part not whole, never an empty class)
    rmSync(join(root, "p-areas", jobId("a", 0), "out", "rings.differences.jsonl"));
    const lost = run(["--part", "rings", "--place", placeOf(plain)]);
    assert.deepEqual([lost.status, lost.stdout], [2, ""]);
    assert.match(lost.stderr, /^compiler-replay: sources: rings: /u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
