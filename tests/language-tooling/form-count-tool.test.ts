import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import test from "node:test";

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root and reads its dist/.
const tool = fileURLToPath(new URL("../../../tools/form-count.mjs", import.meta.url));
const FORM = "integer-test-assignment";

interface Hit {
  readonly level: string;
  readonly unit: string;
  readonly place: string;
}

const run = (args: readonly string[]) => {
  const child = spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
};

/** A run's last line, its JSON, after a run that succeeded. */
const resultOf = (args: readonly string[]) => {
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  const last = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
  const hits: readonly Hit[] = last.hits;
  return { ...result, last, hits };
};

/** Each unit's levels, one `unit: level` apiece, sorted. */
const levelsByUnit = (hits: readonly Hit[]) =>
  [...new Set(hits.map(({ level, unit }) => `${unit}: ${level}`))].sort();

const folder = (t: { after(fn: () => void): void }) => {
  const made = mkdtempSync(join(tmpdir(), "form-count-"));
  t.after(() => rmSync(made, { recursive: true, force: true }));
  return made;
};

const write = (path: string, text: string | Uint8Array) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

// #7026's played cases (its first reading, 123430): origin × test × assignment inside it × reader, a test of `none`
// its twin with no test; each test but `is integer` as one case, as its region alone decides. A witness is a type test
// naming `integer` with an assignment; a reader past it all but `say`.
const ORIGINS: Readonly<
  Record<string, { readonly before?: readonly string[]; readonly after?: readonly string[] }>
> = {
  "store-after": { before: ["let level = 3"], after: ["level = 4.5"] },
  "store-after-copy": {
    before: ["let base: integer = 3", "let level = base"],
    after: ["level = 4.5"],
  },
  written: { before: ["let level: number = 3"] },
  host: { before: ["let level = 6", "level = level / hv"] },
  parameter: {},
};
const TESTS: Readonly<Record<string, string | null>> = {
  "is integer": "level is integer",
  "is number": "level is number",
  "== 3": "level == 3",
  none: null,
};
const ASSIGNS: Readonly<Record<string, string | null>> = {
  none: null,
  literal: "level = 5",
  "plus one": "level = level + 1",
  "copy of integer": "level = top",
  "call result": "level = bonus()",
};
const READERS: Readonly<Record<string, readonly string[]>> = {
  "load default": ['let got = load("lvl", default: level)', 'say "${got}", instant'],
  "fromJson default": ["let got = fromJson(t, default: level)", 'say "${got}", instant'],
  "repeat count": ['repeat level { say "x", instant }'],
  index: ["say items[level], instant"],
  "store into integer": ["let k: integer = level", 'say "${k}", instant'],
  say: ['say "${level}", instant'],
};

test("#7026's form hits every played witness at its test, and not its twin with no assignment or another test", (t) => {
  const made = folder(t);
  const cases = [];
  const expected: string[] = [];
  for (const [origin, { before, after }] of Object.entries(ORIGINS))
    for (const [testName, condition] of Object.entries(TESTS))
      for (const [assign, line] of Object.entries(ASSIGNS))
        for (const [reader, lines] of Object.entries(READERS)) {
          const inner = [...(line === null ? [] : [line]), ...lines];
          const block = [
            "let top: integer = 7",
            'let items = ["i0", "i1", "i2", "i3", "i4", "i5", "i6", "i7", "i8", "i9"]',
            ...(condition === null
              ? inner
              : [`if ${condition} {`, ...inner.map((one) => `  ${one}`), "}"]),
          ];
          const body =
            before === undefined
              ? ["function f(level) {", ...block.map((one) => `  ${one}`), "}", "f(3)", "f(2.5)"]
              : [...before, ...block, ...(after ?? [])];
          const source = ["function bonus {", "  return 6", "}", ...body, "exit", ""].join("\n");
          const name = `${origin} | ${testName} | ${assign} | ${reader}`;
          if (
            testName !== "is integer" &&
            !(origin === "written" && assign === "literal" && reader === "repeat count")
          )
            continue;
          cases.push({ name, source });
          if (testName !== "is integer" || line === null) continue;
          const at = source.split("\n").findIndex((one) => one.trimStart().startsWith("if "));
          const place = `main.tease:${at + 1}:${before === undefined ? 3 : 1}`;
          expected.push(`assign ${name} ${place}`, `read ${name} ${place}`);
          if (reader !== "say") expected.push(`reader ${name} ${place}`);
        }
  assert.equal(cases.length, 153);
  write(join(made, "cases.json"), JSON.stringify(cases));
  const { last, hits } = resultOf([FORM, "--cases", join(made, "cases.json"), "--names"]);
  assert.deepEqual(last.counts, { assign: 120, read: 120, reader: 100 });
  assert.deepEqual(
    hits.map(({ level, unit, place }) => `${level} ${unit} ${place}`).sort(),
    expected.sort(),
  );
});

// Each region the form names, a package apiece (`while`'s read starts a `let` with no written type, no reader); `miss`
// holds tests that make none, `deep` a sum deeper than a recursive walk of the tree reaches.
const PACKAGES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  else: {
    "main.tease":
      'let v = 1\nif v is not integer {\n  say "a"\n} else {\n  v = 2\n  repeat v { say "x" }\n}\nexit\n',
  },
  after: {
    "main.tease":
      'let items = ["a", "b", "c"]\nlet v = 1\nif v is not integer {\n  exit\n}\nv = 2\nsay items[v]\nexit\n',
  },
  while: {
    "main.tease":
      "let v = 1\nwhile v < 3 and v is integer {\n  v = v + 1\n  let copy = v\n}\nexit\n",
  },
  switch: {
    "main.tease": "exit\n",
    "scenes/s.tease":
      'let v = 1\nswitch v {\n  case is integer | string {\n    v = 2\n    let k: integer = v\n  }\n  default { say "x" }\n}\n',
  },
  miss: {
    "main.tease":
      'let v = 1\nlet w = 1\nif v is integer {\n  say "${v}"\n  w = 2\n}\nif v is number {\n  v = 3\n}\nif v is not integer {\n  v = 2\n}\nexit\n',
  },
  deep: {
    "main.tease": `let v = 1\nif v is integer {\n  v = 1${" + v".repeat(20_000)}\n}\nexit\n`,
  },
};

test("each region of the form, over a packages folder printed by hash or with --names by name, a deep sum walked", (t) => {
  const made = folder(t);
  for (const [name, files] of Object.entries(PACKAGES))
    for (const [path, source] of Object.entries(files)) write(join(made, name, path), source);
  const named = resultOf([FORM, "--packages", made, "--names"]);
  assert.deepEqual(levelsByUnit(named.hits), [
    "after: assign",
    "after: read",
    "after: reader",
    "deep: assign",
    "else: assign",
    "else: read",
    "else: reader",
    "switch: assign",
    "switch: read",
    "switch: reader",
    "while: assign",
    "while: read",
  ]);
  assert.equal(named.last.units, 6);
  assert.equal(named.last.sources, 7);
  assert.ok(
    named.hits.some(({ unit, place }) => unit === "switch" && place === "scenes/s.tease:3:3"),
  );
  const hashed = resultOf([FORM, "--packages", made]);
  const hash = (name: string) => createHash("sha256").update(name).digest("hex").slice(0, 12);
  assert.deepEqual(
    hashed.hits,
    named.hits.map(({ level, unit, place }) => ({
      level,
      unit: hash(unit),
      place: place.replace("scenes/s.tease", "file 2").replace("main.tease", "file 1"),
    })),
  );
  for (const name of Object.keys(PACKAGES)) assert.ok(!hashed.stdout.includes(` ${name} `), name);
});

test("held rows: a folder of listing shards' files, gzipped or not, by held entry with each row's place; other JSON passed over; a case twice refused", (t) => {
  const made = folder(t);
  const hit = "let v = 1\nif v is integer {\n  v = 2\n}\nexit\n";
  const entry = "#1 tests/a.test.ts › an entry";
  write(
    join(made, "shard-1", "out", "held-cases.json"),
    JSON.stringify([
      { name: `${entry}: row 1 (fails)`, files: [{ path: "main.tease", source: hit }] },
      { name: `${entry}: row 2`, files: [{ path: "main.tease", source: `say "x"\n${hit}` }] },
    ]),
  );
  write(
    join(made, "shard-2", "out", "held-cases.json.gz"),
    gzipSync(
      JSON.stringify([
        {
          name: "#2 tests/b.test.ts › another: row 1 (fails)",
          files: [{ path: "main.tease", source: "exit\n" }],
        },
        { name: "a package", source: hit },
      ]),
    ),
  );
  write(join(made, "shard-2", "meta.json"), JSON.stringify({ id: "1" }));
  write(join(made, "shard-3", "out", "held-cases.json"), "[]");
  const { last, hits, stderr } = resultOf([FORM, "--cases", made]);
  assert.match(stderr, /^form-count: passed over shard-2\/meta\.json: it is no JSON array$/m);
  assert.equal(last.units, 3);
  assert.deepEqual(last.counts, { assign: 2, read: 0, reader: 0 });
  assert.deepEqual(hits, [
    { level: "assign", unit: entry, place: "row 1 (fails) main.tease:2:1" },
    { level: "assign", unit: entry, place: "row 2 main.tease:3:1" },
    {
      level: "assign",
      unit: createHash("sha256").update("a package").digest("hex").slice(0, 12),
      place: "file 1:2:1",
    },
  ]);
  write(
    join(made, "shard-4", "held-cases.json"),
    JSON.stringify([{ name: `${entry}: row 2`, source: hit }]),
  );
  const twice = run([FORM, "--cases", made]);
  assert.equal(twice.status, 2);
  assert.match(twice.stderr, /row 2" is in the set twice/);
  const empty = mkdtempSync(join(made, "empty-"));
  write(join(empty, "meta.json"), "{}");
  const nothing = run([FORM, "--cases", empty]);
  assert.equal(nothing.status, 2);
  assert.match(nothing.stderr, /holds no cases file/);
  // (an entry and a package of one name, and titles holding a row's words: four units, by name or not)
  write(
    join(made, "names.json"),
    JSON.stringify(
      ["#1 t › a: row 1", "#1 t › a", "#3 t › b: row 1: row 2", "#3 t › b: row 2: row 1"].map(
        (name) => ({ name, source: hit }),
      ),
    ),
  );
  for (const names of [[], ["--names"]]) {
    const apart = resultOf([FORM, "--cases", join(made, "names.json"), ...names]);
    assert.deepEqual([apart.last.units, apart.last.counts.assign], [4, 4], names.join());
  }
});

test("a form module given by path: its own levels and hits over the cases with the helpers; each field of its shape, its hits' shape and a missing module refused", (t) => {
  const made = folder(t);
  const cases = join(made, "cases.json");
  write(
    cases,
    JSON.stringify([
      { name: "two", source: "let v = 1\nv = 2\nv = 3\nexit\n" },
      { name: "none", source: "let v = 1\nexit\n" },
      { name: "elsewhere", source: "let w = 1\nlet v = 0\nv = 2\nexit\n" },
    ]),
  );
  // (a valid form: an assignment to v, in a source that begins with v's let, so that `source` is the one passed)
  const valid: Readonly<Record<string, string>> = {
    issue: "1",
    describe: '"an assignment to v"',
    levels: '["assign"]',
    hits:
      "(program, source, { nodes, isName }) => source.startsWith('let v') ? [...nodes(program)]" +
      ".filter(({ node }) => node.kind === 'assignmentStatement' && isName(node.target, 'v'))" +
      ".map(({ node }) => ({ level: 'assign', at: node })) : []",
  };
  let modules = 0;
  const module = (fields: Readonly<Record<string, string>>) => {
    const path = join(made, `form-${(modules += 1)}.mjs`);
    const entries = Object.entries({ ...valid, ...fields }).map(
      ([key, value]) => `${key}: ${value}`,
    );
    write(path, `export default { ${entries.join(", ")} };\n`);
    return path;
  };
  const counted = resultOf([module({}), "--cases", cases, "--names"]);
  assert.deepEqual(counted.last.counts, { assign: 1 });
  assert.deepEqual(levelsByUnit(counted.hits), ["two: assign"]);
  assert.equal(counted.hits.length, 2);
  // (a form that reads one source alone says what it cannot see; one that reads `programs` finds another file's
  // declaration, and that of no other case)
  const ALONE = /^each source read alone: /m;
  assert.match(counted.stdout, ALONE);
  const files = (...sources: readonly string[]) =>
    sources.map((source, index) => ({ path: `${index}.tease`, source }));
  const split = join(made, "split.json");
  write(
    split,
    JSON.stringify([
      { name: "both", files: files("say x\nexit\n", "global x = 1\nexit\n") },
      { name: "read alone", files: files("say x\nexit\n") },
    ]),
  );
  const across = resultOf([
    module({
      hits: "(program, _, { nodes, isName, programs }) => programs.some((one) => [...nodes(one)].some(({ node }) => node.kind === 'globalStatement')) ? [...nodes(program)].filter(({ node, parent }) => isName(node, 'x') && parent.kind === 'sayStatement').map(({ node }) => ({ level: 'assign', at: node })) : []",
    }),
    "--cases",
    split,
    "--names",
  ]);
  assert.deepEqual(
    across.hits.map(({ unit, place }) => `${unit} ${place}`),
    ["both 0.tease:1:5"],
  );
  assert.doesNotMatch(across.stdout, ALONE);
  const shape = /default export needs issue, describe, levels and hits/;
  const refusals: readonly (readonly [string, RegExp])[] = [
    [join(made, "absent.mjs"), /form module .*absent\.mjs does not load/],
    [module({ issue: '"1"' }), shape],
    [module({ describe: "1" }), shape],
    [module({ levels: "[]" }), shape],
    [module({ levels: '[, "assign"]' }), shape],
    [module({ levels: '["assign", 2]' }), shape],
    [module({ hits: "[]" }), shape],
    [module({ hits: "() => 1" }), /its hits gave no iterable of \{ level, at \}/],
    [
      module({ levels: '["1"]', hits: "(program) => [{ level: 1, at: program }]" }),
      /gave the level 1, not one/,
    ],
    [
      module({ hits: "(program) => [{ level: 'elsewhere', at: program }]" }),
      /gave the level "elsewhere", not one/,
    ],
    [
      module({ hits: "() => [{ level: 'assign', at: {} }]" }),
      /a hit's at is not a node with span\.start/,
    ],
  ];
  for (const [path, message] of refusals) {
    const refused = run([path, "--cases", cases]);
    assert.equal(refused.status, 2, `${path}: ${refused.stderr}`);
    assert.match(refused.stderr, message, path);
  }
});
