import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { comparedOf, storedName } from "../../tests/families/baseline-key.mjs";
import { planText } from "../../tests/families/coverage.mjs";
import { decode } from "../../tests/families/frames.mjs";
import { sourceKey } from "../../tests/families/sources.mjs";
import { declarations, setAside } from "./aside.mjs";
import { areaAttempt, jobId, planJob, standInQueue, tool } from "./test-fixtures.mjs";

test("aside: a declared pattern sets aside its own text only, and a declaration without a reason is refused", () => {
  const declared = declarations(
    JSON.stringify([{ pattern: " \\d+ checks? runs? while it plays instead\\.", reason: "#2081" }]),
  );
  const [base, head] = [
    "Too large. 60 checks run while it plays instead. Most",
    "Too large. 1 check runs while it plays instead. Most",
  ];
  assert.equal(setAside(base, declared), setAside(head, declared));
  assert.notEqual(setAside(`${base} x`, declared), setAside(`${head} y`, declared));
  for (const text of ["[]", '[{"pattern": "a"}]', '[{"pattern": "a", "reason": " "}]', "{}"])
    assert.throws(() => declarations(text), /declaration/u, text);
  const file = join(mkdtempSync(join(tmpdir(), "compiler-replay-declare-")), "declare.json");
  try {
    writeFileSync(file, '[{"pattern": "a"}]');
    const run = spawnSync(
      process.execPath,
      [tool, "aside", "p", "b", "h", "--owner", "o", "--declare", file],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 2);
    assert.match(run.stderr, /each declaration has a `pattern` and a `reason`/u);
  } finally {
    rmSync(dirname(file), { recursive: true, force: true });
  }
});

test("aside's job compares each row's plan byte for byte and its route with the declared text set aside, on two built trees, into a record of the plan, a set row's unit by its name and key; trees or a corpus not the plan's, a stored base of another identity, files not of their place's key or a corpus it cannot read are refused, exit 2 (#3304)", () => {
  // (two stand-in built trees: the base's route says "60 checks", the head's "1 check"; the row `plan` differs in its plan,
  // every other in its plan's version alone, #8593)
  const trees = mkdtempSync(join(tmpdir(), "compiler-replay-trees-"));
  const tree = (name, count) => {
    const helpers = join(trees, name, "dist", "tests", "helpers");
    mkdirSync(helpers, { recursive: true });
    writeFileSync(
      join(helpers, "type-core-oracles.js"),
      `export const inMode = (mode, run) => run();\nexport const jsonText = (value) => JSON.stringify(value);\n` +
        `export const publishedRoute = (files) => ({ plan: { version: "${name}", typeCheck: files[0].source === "plan" ? "${name}" : "t" }, ` +
        `text: "Too large. ${count} while it plays instead. Most" });\n`,
    );
    writeFileSync(
      join(helpers, "plan-checks.js"),
      "export const planChecks = ({ version, ...plan }) => Object.keys(plan).length;\n",
    );
    return join(trees, name);
  };
  const [base, head] = [tree("base", "60 checks run"), tree("head", "1 check runs")];
  const at = (name) => join(trees, name);
  const globals = ["hostValue", "hostOther", "hostInit"];
  const cases = [
    { name: "plan", files: [{ path: "main.tease", source: "other" }] },
    { name: "plan", files: [{ path: "main.tease", source: "plan" }] },
  ];
  writeFileSync(at("cases.json"), JSON.stringify(cases));
  const digest = createHash("sha256")
    .update(readFileSync(at("cases.json")))
    .digest("hex");
  const text = { files: [{ path: "main.tease", source: "text" }], globals: [] };
  const textPlace = JSON.stringify(["g", "text", sourceKey(text)]);
  const setPlace = JSON.stringify(["plan", sourceKey({ ...cases[1], globals })]);
  const compared = { base: comparedOf(base), head: comparedOf(head) };
  const part = (name, places, fields = {}) => ({
    part: name,
    comparison: name === "set" ? { cases: digest } : {},
    trees: compared,
    places,
    assignment: { by: "index", shards: 1 },
    slots: [{ slot: "0/1", places: [0] }],
    scope: null,
    ...fields,
  });
  const plan = (fields = {}, rings = {}) => {
    const written = planText({
      plan: 1,
      parts: [part("rings", [textPlace], rings), part("set", [setPlace], fields)],
    });
    writeFileSync(at("plan.json"), written.text);
    return written.digest;
  };
  const rows = (...list) =>
    writeFileSync(at("rows.jsonl"), list.map((row) => JSON.stringify(row)).join("\n"));
  const textRow = { part: "rings", place: textPlace, mode: "rev-on", ...text };
  const declare = at("declare.json");
  writeFileSync(
    declare,
    JSON.stringify([{ pattern: " \\d+ checks? runs? while it plays instead\\.", reason: "#2081" }]),
  );
  let n = 0;
  const run = (stored = []) => {
    n += 1;
    const out = at(`aside-${n}.jsonl`);
    writeFileSync(at("stored.json"), JSON.stringify(stored));
    const ran = spawnSync(
      process.execPath,
      [
        tool,
        "aside-run",
        base,
        head,
        at("rows.jsonl"),
        declare,
        at("plan.json"),
        at("stored.json"),
        out,
      ],
      { encoding: "utf8", env: { ...process.env, CASES_JSON: at("cases.json") } },
    );
    return { ...ran, out };
  };
  try {
    const digestOfPlan = plan(
      {},
      { trees: { ...compared, base: { stored: storedName(compared.base.identity) } } },
    );
    rows(textRow, { part: "set", place: setPlace });
    const whole = run([["rings", compared.base.identity]]);
    assert.equal(whole.status, 0, whole.stderr);
    const read = decode(whole.out, "aside");
    assert.deepEqual(
      [read.header.plan, read.header.cases, read.closing],
      [{ digest: digestOfPlan }, digest, { rows: 5, agreed: 1 }],
    );
    assert.deepEqual(
      read.rows.map(({ part, mode, planEqual, textEqual, asideEqual, checks }) => [
        part,
        mode,
        planEqual,
        textEqual,
        asideEqual,
        checks,
      ]),
      [
        ["rings", "rev-on", true, false, true, [1, 1]],
        ...["src-on", "rev-on", "src-off", "rev-off"].map((mode) => [
          "set",
          mode,
          false,
          false,
          true,
          [1, 1],
        ]),
      ],
    );
    const refusals = [
      [() => rows({ part: "set", place: JSON.stringify(["plan", "0".repeat(64)]) }), /holds no/u],
      [
        () => rows({ ...textRow, files: [{ path: "main.tease", source: "other" }] }),
        /not of its place/u,
      ],
      [
        () => rows(textRow),
        /the base tree is not the plan's rings's/u,
        [["rings", { ...compared.base.identity, oracles: "x" }]],
      ],
      [
        () => {
          rows(textRow, { part: "set", place: setPlace });
          plan({ comparison: { cases: "0".repeat(64) } });
        },
        /the corpus is not the plan's/u,
      ],
      [() => writeFileSync(at("cases.json"), "["), /the corpus cannot be read/u],
      [
        () => {
          plan();
          rows();
          const oracles = join(head, "dist", "tests", "helpers", "type-core-oracles.js");
          writeFileSync(oracles, "export const other = 1;\n", { flag: "a" });
        },
        /the head tree is not the plan's rings's/u,
      ],
    ];
    for (const [make, why, recorded] of refusals) {
      make();
      const refused = run(recorded);
      assert.deepEqual([refused.status, existsSync(refused.out)], [2, false], refused.stderr);
      assert.match(refused.stderr, why);
    }
  } finally {
    rmSync(trees, { recursive: true, force: true });
  }
});

test("a declaration file the tool cannot read or parse is a usage error, exit 2", () => {
  const folder = mkdtempSync(join(tmpdir(), "compiler-replay-declare-"));
  writeFileSync(join(folder, "bad.json"), "not json");
  try {
    for (const file of [join(folder, "missing.json"), join(folder, "bad.json")]) {
      const run = spawnSync(
        process.execPath,
        [tool, "aside", "p", "b", "h", "--owner", "o", "--declare", file],
        { encoding: "utf8" },
      );
      assert.equal(run.status, 2, file);
      assert.match(run.stderr, /the declaration file/u);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("aside reads its campaign with --replace's pairs, as collect does (a repair of #3418)", () => {
  const root = mkdtempSync(join(tmpdir(), "compiler-replay-results-"));
  const bin = mkdtempSync(join(tmpdir(), "compiler-replay-bin-"));
  const [first, second] = [jobId("a", 0), jobId("c", 0)];
  try {
    planJob(root, { n: 1, set: null });
    for (const id of [first, second]) areaAttempt(root, id, 0, { n: 1 });
    const calls = standInQueue(bin);
    writeFileSync(join(bin, "declare.json"), '[{"pattern": "a", "reason": "a stand-in"}]');
    const aside = (...more) =>
      spawnSync(
        process.execPath,
        [
          tool,
          "aside",
          "p",
          "b",
          "h",
          "--owner",
          "o",
          "--declare",
          join(bin, "declare.json"),
        ].concat(["--results", root, ...more]),
        {
          encoding: "utf8",
          env: {
            ...process.env,
            CASES_JSON: join(bin, "cases.json"),
            PATH: `${bin}:${process.env.PATH}`,
          },
        },
      );
    const both = aside();
    assert.equal(both.status, 2);
    assert.match(both.stderr, /rings-0of1: .* --replace/u);
    const replaced = aside("--replace", `${first}=${second}`);
    assert.equal(replaced.status, 0, replaced.stderr);
    assert.equal(calls().length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});
