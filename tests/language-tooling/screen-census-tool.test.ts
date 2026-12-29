import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CHILD_BOUND_MS } from "../helpers/child-bound.js";

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root and reads its dist/.
const tool = fileURLToPath(new URL("../../../tools/screen-census.mjs", import.meta.url));
const checkout = fileURLToPath(new URL("../../../", import.meta.url));

// (from the checkout, a built tree: an empty `--tree=` would read it)
const run = (args: readonly string[]) => {
  const child = spawnSync(process.execPath, [tool, ...args], {
    cwd: checkout,
    encoding: "utf8",
    timeout: CHILD_BOUND_MS,
  });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
};

// (what the driver gives each at this writing: a change that admits a conversion of a formal or an element store in a
// body picks another; `a + a` of a formal called with an integer and a text is a liftable transfer-derived diagnostic)
const PACKAGES: Readonly<Record<string, string>> = {
  broken: "let = 1\n",
  conversion:
    'function secretName(a) {\n  say a + a\n  say toString(a)\n}\nsecretName(3)\nsecretName("x")\nexit\n',
  plain: 'say "hi"\nexit\n',
  syntax: 'function f(a) {\n  global g: integer | string = a\n  say a + a\n}\nf(3)\nf("x")\nexit\n',
  two: 'function f(a) {\n  say a + a\n  say toInteger(a)\n  let xs = [a]\n  let m = say xs\n}\nf(3)\nf("x")\nlet line = say "x", instant\nline.text = 5\nsay line[0]\nexit\n',
};

const packagesIn = (folder: string): string => {
  for (const [name, source] of Object.entries(PACKAGES)) {
    mkdirSync(join(folder, "packages", name), { recursive: true });
    writeFileSync(join(folder, "packages", name, "main.tease"), source);
  }
  return join(folder, "packages");
};

test("the screen census gives each liftable refusal's holder with every reason of its own attempt, and no name", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "screen-census-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const counted = run(["count", "--packages", packagesIn(folder)]);
  assert.equal(counted.status, 0, counted.stderr);
  assert.doesNotMatch(counted.stdout, /secretName/);
  const rows: readonly Record<string, unknown>[] = counted.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const holder = (
    reasons: readonly (readonly [string, string])[],
    outcome: string | null = reasons[0]![0],
  ) => ({ statement: false, outcome, reasons });
  const site = { what: "B", holder: 0 };
  assert.deepEqual(rows, [
    { index: 0, reached: false },
    {
      index: 1,
      syntax: [],
      gates: [],
      end: null,
      sites: [site],
      holders: [holder([["an operation of the family conversion", "toString"]])],
    },
    { index: 2, syntax: [], gates: [], end: null, sites: [], holders: [] },
    {
      index: 3,
      syntax: ["this written type"],
      gates: [],
      end: null,
      sites: [site],
      holders: [holder([], null)],
    },
    {
      index: 4,
      syntax: [],
      gates: ["this use of a message handle (answers)"],
      end: null,
      sites: [site],
      holders: [
        holder([
          ["an operation of the family conversion", "toInteger"],
          ["a store other than a local's initializer", "element into cell"],
        ]),
      ],
    },
  ]);
  const shard = run(["count", "--packages", join(folder, "packages"), "--shard", "1/2"]);
  assert.equal(shard.status, 0, shard.stderr);
  assert.deepEqual(
    shard.stdout
      .trim()
      .split("\n")
      .map((line) => {
        const row: { index: number } = JSON.parse(line);
        return row.index;
      }),
    [1, 3],
  );

  writeFileSync(join(folder, "rows.jsonl"), counted.stdout);
  const summary = run(["summary", join(folder, "rows.jsonl")]);
  assert.equal(summary.status, 0, summary.stderr);
  const lines = summary.stdout.split("\n");
  assert.equal(
    lines[0],
    "packages 5; with function-place sites 3, of which 1 with no other gate or syntax refusal; holders 3; sites with a holder 3; rows without a census 1; censuses the allowance stopped 0",
  );
  assert.equal(
    lines[1],
    "outcomes, the driver's after its check pass: null 1; none of the holder's own reasons 0",
  );
  // (a group covers a holder all of whose direct reasons it holds, whatever its outcome; a holder with none, any group)
  for (const row of [
    "| none |  |  |  | 1 | 1 | 1 |",
    "| U: an operation family the table lacks | 2 | 2 | 2 | 2 | 2 | 2 |",
    "| 3b: a part store | 1 | 1 | 1 | 1 | 1 | 1 |",
    "| 3b | 1 | 1 | 1 |",
    "| every class | 3 | 3 | 3 |",
    "| 2 | 3b: a part store | 3 | 3 | 3 |",
    "| a store other than a local's initializer | element into cell | 3b: a part store | 1 |",
  ])
    assert.ok(lines.includes(row), `${row}\n${summary.stdout}`);
  assert.doesNotMatch(summary.stdout, /clear|answer|last refusal/i);
});

test("the screen census tells an author's method and a profile field by their families alone", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "screen-census-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  mkdirSync(join(folder, "packages", "named"), { recursive: true });
  writeFileSync(
    join(folder, "packages", "named", "main.tease"),
    'function f(a) {\n  say a + a\n  a.packageSourceMarker()\n  say playerProfile.packageFieldMarker + a\n}\nf(3)\nf("x")\nexit\n',
  );
  const counted = run(["count", "--packages", join(folder, "packages")]);
  assert.equal(counted.status, 0, counted.stderr);
  assert.match(counted.stdout, /"a method the language does not name"/);
  assert.match(counted.stdout, /"a profile field"/);
  writeFileSync(join(folder, "rows.jsonl"), counted.stdout);
  const summary = run(["summary", join(folder, "rows.jsonl")]);
  assert.equal(summary.status, 0, summary.stderr);
  for (const output of [counted.stdout, summary.stdout]) assert.doesNotMatch(output, /Marker/);
});

// (a census row `count` can print, each invalid row below one clause of its schema broken)
const CENSUS = '"syntax":[],"gates":[],"end":null,"sites":[{"what":"A","holder":0}]';
const HOLDER = '{"statement":false,"outcome":null,"reasons":[]}';
const INVALID_ROWS: readonly (readonly [clause: string, line: string])[] = [
  ["JSON", "{lineTextMarker"],
  ["an index of 0 or more", `{"index":-1,${CENSUS},"holders":[${HOLDER}]}`],
  ["a whole index", `{"index":"1",${CENSUS},"holders":[${HOLDER}]}`],
  ["reached is false", '{"index":1,"reached":true}'],
  ["reached alone", '{"index":1,"reached":false,"cut":"deadline"}'],
  ["cut of its form", '{"index":1,"cut":"later"}'],
  ["cut's exit a code or signal", '{"index":1,"cut":"exit later"}'],
  ["error a text", '{"index":1,"error":3}'],
  ["no key missing", '{"index":1,"gates":[],"end":null,"sites":[],"holders":[]}'],
  ["no key besides", `{"index":1,${CENSUS},"holders":[${HOLDER}],"cut":"deadline"}`],
  ["syntax texts", `{"index":1,"syntax":[1],"gates":[],"end":null,"sites":[],"holders":[]}`],
  ["end a text or null", '{"index":1,"syntax":[],"gates":[],"end":0,"sites":[],"holders":[]}'],
  [
    "end gate, allowance or null",
    '{"index":1,"syntax":[],"gates":[],"end":"later","sites":[],"holders":[]}',
  ],
  [
    "a gate with its stage",
    '{"index":1,"syntax":[],"gates":["a refusal"],"end":null,"sites":[],"holders":[]}',
  ],
  ["a safe index", `{"index":9007199254740992,${CENSUS},"holders":[${HOLDER}]}`],
  [
    "a site's what",
    `{"index":1,"syntax":[],"gates":[],"end":null,"sites":[{"what":"C","holder":0}],"holders":[${HOLDER}]}`,
  ],
  [
    "a site's keys",
    `{"index":1,"syntax":[],"gates":[],"end":null,"sites":[{"what":"A","holder":0,"x":1}],"holders":[${HOLDER}]}`,
  ],
  [
    "a holder's outcome",
    `{"index":1,${CENSUS},"holders":[{"statement":false,"outcome":1,"reasons":[]}]}`,
  ],
  [
    "a reason of two texts",
    `{"index":1,${CENSUS},"holders":[{"statement":false,"outcome":null,"reasons":[["a","b","c"]]}]}`,
  ],
  ["a site's holder listed", `{"index":1,${CENSUS},"holders":[]}`],
  ["each holder named by a site", `{"index":1,${CENSUS},"holders":[${HOLDER},${HOLDER}]}`],
  [
    "holders numbered as the sites first name them",
    `{"index":1,"syntax":[],"gates":[],"end":null,"sites":[{"what":"A","holder":1},{"what":"A","holder":0}],"holders":[${HOLDER},${HOLDER}]}`,
  ],
  [
    "stopped is allowance",
    `{"index":1,"syntax":[],"gates":[],"end":null,"sites":[],"holders":[],"stopped":"later"}`,
  ],
  [
    "a stopped census has no holder",
    `{"index":1,${CENSUS},"holders":[${HOLDER}],"stopped":"allowance"}`,
  ],
  [
    "a stopped census has sites",
    '{"index":1,"syntax":[],"gates":[],"end":null,"sites":[],"holders":[],"stopped":"allowance"}',
  ],
];

test("the screen census refuses an argument list its header does not admit and a row count does not print, by file and line alone", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "screen-census-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const packages = join(folder, "packages");
  mkdirSync(join(packages, "plain"), { recursive: true });
  writeFileSync(join(packages, "plain", "main.tease"), PACKAGES.plain!);
  const rows = join(folder, "rows.jsonl");
  writeFileSync(rows, '{"index":0,"reached":false}\n');
  const tree = run(["count", "--packages", packages, "--tree", folder]);
  assert.equal(tree.status, 2);
  assert.match(
    tree.stderr,
    /no built tree with the exports compileProjectWithBackend, coreScreenCensus/,
  );
  // (one for each option, one beside them, the terminator, and an empty or unreadable path)
  for (const args of [
    ["count"],
    ["count", "--packages", packages, "--packages", packages],
    ["count", "--packages", packages, "--shard", "0/9/extra"],
    ["count", "--packages", packages, "--shard", "1/1"],
    ["count", "--packages", packages, "--shard", "0/9007199254740993"],
    ["count", "--packages", packages, "--deadline", "1", "--deadline", "nope"],
    ["count", "--packages", packages, "--deadline", "1e3"],
    ["count", "--packages", packages, "--tree"],
    ["count", "--packages", packages, "--bogus"],
    ["count", "--packages", packages, "beside"],
    ["count", "--packages", packages, "--"],
    ["count", "--packages", packages, "--tree="],
    ["count", "--packages="],
    ["count", "--packages", join(folder, "absent")],
    ["count", "--packages", rows],
    ["summary", "--bogus", rows],
    ["summary", rows, "--"],
    ["summary", "--", rows],
    ["summary", ""],
    ["summary", join(folder, "absent.jsonl")],
    ["census"],
  ]) {
    const refused = run(args);
    assert.equal(refused.status, 2, args.join(" "));
    assert.equal(refused.stdout, "", args.join(" "));
    assert.doesNotMatch(refused.stderr, /\n\s+at /, args.join(" "));
  }
  for (const [clause, line] of INVALID_ROWS) {
    writeFileSync(join(folder, "bad.jsonl"), `${line}\n`);
    const refused = run(["summary", join(folder, "bad.jsonl")]);
    assert.equal(refused.status, 2, clause);
    assert.match(refused.stderr, /bad\.jsonl:1: a line that is no row count prints/, clause);
    assert.doesNotMatch(refused.stderr, /lineTextMarker/);
  }
  writeFileSync(
    join(folder, "twice.jsonl"),
    '{"index":1,"reached":false}\n{"index":1,"cut":"deadline"}\n',
  );
  const twice = run(["summary", join(folder, "twice.jsonl")]);
  assert.equal(twice.status, 2);
  assert.match(twice.stderr, /twice\.jsonl:2: an index an earlier line gives/);
  const cut = run(["count", "--packages", packages, "--deadline", "0.001"]);
  assert.equal(cut.status, 0, cut.stderr);
  assert.equal(cut.stdout, '{"index":0,"cut":"deadline"}\n');
});

test("the screen census follows a link to a package's folder and refuses any other link, before any row and by no name", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "screen-census-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const packages = join(folder, "packages");
  mkdirSync(join(packages, "plain"), { recursive: true });
  writeFileSync(join(packages, "plain", "main.tease"), PACKAGES.plain!);
  const linked = join(folder, "linked");
  mkdirSync(linked);
  symlinkSync(join(packages, "plain"), join(linked, "plain"));
  const direct = run(["count", "--packages", packages]);
  assert.equal(direct.status, 0, direct.stderr);
  const through = run(["count", "--packages", linked]);
  assert.equal(through.status, 0, through.stderr);
  assert.equal(through.stdout, direct.stdout);
  assert.match(through.stdout, /"index":0/);
  const refusals: readonly (readonly [string, (at: string) => void, RegExp])[] = [
    [
      "broken",
      (at) => symlinkSync(join(folder, "gone"), join(at, "zq-secret")),
      /a package is a symbolic link to nothing: a package is a folder or a link to one$/m,
    ],
    [
      "file",
      (at) => symlinkSync(join(packages, "plain", "main.tease"), join(at, "zq-secret")),
      /a package is a symbolic link to no folder/,
    ],
    [
      "inside",
      (at) => {
        mkdirSync(join(at, "zq-secret"));
        symlinkSync(join(packages, "plain", "main.tease"), join(at, "zq-secret", "main.tease"));
      },
      /holds a symbolic link: link the package's folder, not a file or folder in it$/m,
    ],
  ];
  for (const [clause, plant, message] of refusals) {
    const at = join(folder, clause);
    mkdirSync(at);
    symlinkSync(join(packages, "plain"), join(at, "plain"));
    plant(at);
    const refused = run(["count", "--packages", at]);
    assert.equal(refused.status, 2, clause);
    assert.equal(refused.stdout, "", clause);
    assert.match(refused.stderr, message, clause);
    assert.doesNotMatch(refused.stderr, /zq-secret/, clause);
  }
});
