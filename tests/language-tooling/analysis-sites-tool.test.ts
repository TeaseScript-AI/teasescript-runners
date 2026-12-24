import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { refusedExpression } from "../helpers/type-core/refused-marker.js";

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root and reads its dist/.
const tool = fileURLToPath(new URL("../../../tools/analysis-sites.mjs", import.meta.url));
const checkout = fileURLToPath(new URL("../../..", import.meta.url));

const run = (args: readonly string[]) => {
  const child = spawnSync(process.execPath, [tool, ...args], {
    encoding: "utf8",
    timeout: 300_000,
  });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
};

/** The evidence report's label of a package of the first root (`packageLabels`). */
const label = (name: string) =>
  `package ${createHash("sha256")
    .update(JSON.stringify([0, name]))
    .digest("hex")
    .slice(0, 12)}`;

/** A tree that forwards this checkout's built modules, `own` (a module's path in dist/ to its added source) replacing them. */
function fakeTree(folder: string, own: Readonly<Record<string, string>>): string {
  for (const file of [
    "src/compiler.js",
    "src/type-inference/backend.js",
    "src/type-inference/core/backend.js",
    "src/type-inference/core/answers.js",
    "src/type-inference/core/check-result/check-result.js",
    "tests/helpers/type-core-analysis.js",
    "tests/helpers/type-core-oracles-answers.js",
    "tests/helpers/type-core-held-host.js",
  ]) {
    const built = JSON.stringify(new URL(`../../${file}`, import.meta.url).href);
    mkdirSync(join(folder, "dist", file, ".."), { recursive: true });
    writeFileSync(
      join(folder, "dist", file),
      `export * from ${built};\n${(own[file] ?? "").replaceAll("BUILT", built)}`,
    );
  }
  return folder;
}

test("count lists the analysis's errors behind a refusal by site, compare prints the sites one tree alone has, by hash or name, and names a package it does not compare", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "analysis-sites-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const packages = join(folder, "packages");
  const sources: Readonly<Record<string, string>> = {
    // (refused by the route; a known value's error, a load's error and a step without a result stand behind it, and the
    // checks before the analysis give the last load's)
    behind: `let s = ${refusedExpression()}\nlet x = toInteger("a")\nlet d = load "k", default: null\nsay d.length\nsay 1 / 0\nlet l = load "record"\nexit\n`,
    broken: "let = 1\n",
    // (an error of a check after the analysis, which has none; one read from syntax alone, beside one that stands in
    // the analysis's answers alone; and one that both give)
    ended: "end\nexit\n",
    shaped: "say sqrt()\nsay 1 / 0\nexit\n",
    twice: "say 1 / 0\nexit\n",
  };
  for (const [name, source] of Object.entries(sources)) {
    mkdirSync(join(packages, name), { recursive: true });
    writeFileSync(join(packages, name, "main.tease"), source);
  }
  // (a head whose analysis no longer gives the load's error)
  const head = fakeTree(join(folder, "head"), {
    "src/type-inference/core/check-result/check-result.js":
      "import { checkedResult as own } from BUILT;\n" +
      "export function checkedResult(answers, request) {\n" +
      "  const result = own(answers, request);\n" +
      '  return { ...result, diagnostics: result.diagnostics.filter((d) => d.code !== "TSV041") };\n' +
      "}\n",
  });
  const rows = (name: string, text: string) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  };
  const counted = run(["count", "--packages", packages]);
  assert.equal(counted.status, 0, counted.stderr);
  const base = rows("base.jsonl", counted.stdout);
  const [behind, broken, ...compiled] = counted.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(behind.route, "refused");
  assert.deepEqual(
    behind.errors.map((error: { code: string }) => error.code),
    ["TSV043", "TSV041", "TSV050", "TSV020"],
  );
  assert.equal(broken.route, "not reached");
  assert.equal(broken.errors[0].code, "TSP013");
  assert.deepEqual(
    compiled.map(({ name, route, errors }) => [
      name,
      route,
      errors.map((error: { code: string }) => error.code),
    ]),
    [
      ["ended", "errors", ["TSV070"]],
      ["shaped", "errors", ["TSV020", "TSV050"]],
      ["twice", "errors", ["TSV050"]],
    ],
  );
  const headCount = run(["count", "--packages", packages, "--tree", head]);
  assert.equal(headCount.status, 0, headCount.stderr);
  const headRows = rows("head.jsonl", headCount.stdout);
  // (a tree's own class named as a built-in one is no built-in)
  const named = fakeTree(join(folder, "named"), {
    "src/type-inference/core/check-result/check-result.js":
      "export function checkedResult() {\n" +
      "  throw new (class TypeError extends Error {})();\n" +
      "}\n",
  });
  const namedCount = run(["count", "--packages", packages, "--tree", named]);
  assert.match(namedCount.stdout, /^\{"name":"behind",.*"analysis":"threw \(another class\)"\}$/m);

  const lost = behind.errors[1];
  const compared = run(["compare", base, headRows]);
  assert.equal(compared.status, 0, compared.stderr);
  assert.ok(compared.stdout.includes("sites of the 5 packages compared: base 9, head 8\n"));
  assert.ok(
    compared.stdout.includes(
      `base only: 1\n  ${label("behind")}|file 0|${lost.start}-${lost.end}|TSV041\nhead only: 0\n`,
    ),
  );
  assert.doesNotMatch(compared.stdout, /behind|broken|main\.tease/);
  const withNames = run(["compare", "--names", base, headRows]);
  assert.ok(withNames.stdout.includes(`  behind|main.tease|${lost.start}-${lost.end}|TSV041\n`));

  // (a head cut off in one package, beside a gathered folder of shards: that package is not compared, exit 1)
  mkdirSync(join(folder, "gathered", "shard-0"), { recursive: true });
  writeFileSync(
    join(folder, "gathered", "shard-0", "rows.jsonl"),
    `${JSON.stringify({ name: "behind", cut: "deadline" })}\n${headCount.stdout.split("\n").slice(1).join("\n")}`,
  );
  const cut = run(["compare", base, join(folder, "gathered")]);
  assert.equal(cut.status, 1, cut.stderr);
  assert.ok(
    cut.stdout.includes(
      `base only: 0\nhead only: 0\nnot compared: 1\n  ${label("behind")}: base 4 site(s), head cut off (deadline)\n`,
    ),
  );
  assert.equal(run(["compare", base, rows("malformed.jsonl", '{"name":"behind"}\n')]).status, 2);
});

test("fields prints each held mode's differing answer leaves by path, an index as # and a key not of the field form as *", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "analysis-sites-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const packages = join(folder, "packages");
  mkdirSync(join(packages, "one"), { recursive: true });
  writeFileSync(join(packages, "one", "main.tease"), "let x = 1\nsay x\nexit\n");
  // (a head whose answers lose every item's certainty and gain a key of package text)
  const head = fakeTree(join(folder, "head"), {
    "tests/helpers/type-core-oracles-answers.js":
      "import { everyAnswer as own } from BUILT;\n" +
      "export function everyAnswer(answers) {\n" +
      "  const value = JSON.parse(own(answers));\n" +
      "  for (const occurrence of value.occurrences) for (const item of occurrence[4]) delete item.cert;\n" +
      '  return JSON.stringify({ ...value, "my key": 1 });\n' +
      "}\n",
  });
  const fields = (...args: string[]) =>
    run(["fields", "--packages", packages, "--base", checkout, "--head", head, ...args]);
  const byHash = fields("--package", label("one").slice("package ".length));
  assert.equal(byHash.status, 0, byHash.stderr);
  const lines = byHash.stdout.split("\n");
  assert.equal(lines[0], `${label("one")}: answers' fields by held mode, base to head`);
  const modes = lines.filter((line) => /^\S.*: 2 path\(s\) differ$/.test(line));
  assert.equal(modes.length, 4, byHash.stdout);
  assert.match(byHash.stdout, /^ +\d+ {2}occurrences\.#\.#\.#\.cert \(base only\)$/m);
  assert.match(byHash.stdout, /^ +1 {2}\* \(head only\)$/m);
  assert.doesNotMatch(byHash.stdout, /my key/);
  assert.ok(fields("--package", "one", "--names").stdout.startsWith("one: "));
});

/** A rows file in a new temporary folder: `write(name, ...rows)` gives its path. */
function rowsFolder(t: { after: (done: () => void) => void }) {
  const folder = mkdtempSync(join(tmpdir(), "analysis-sites-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const write = (name: string, ...values: object[]) => {
    const file = join(folder, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, values.map((value) => `${JSON.stringify(value)}\n`).join(""));
    return file;
  };
  return { folder, write };
}
const site = (path: string) => ({ path, start: 4, end: 4, code: "TSP013" });
const row = (name: string, paths: string[], errors: object[]) => ({
  name,
  paths,
  route: "not reached",
  errors,
});

test("compare matches sites by package, path, offsets and code, each as often as a side has it, and labels only what it prints", (t) => {
  const { write } = rowsFolder(t);
  const only = (base: string, head: string) =>
    run(["compare", base, head]).stdout.match(/^(base|head) only: \d+$/gm);
  const base = write("base.jsonl", row("p", ["main.tease", "z.tease"], [site("z.tease")]));
  // (a file added before the one in error moves its index, not the site)
  const added = write(
    "added.jsonl",
    row("p", ["a.tease", "main.tease", "z.tease"], [site("z.tease")]),
  );
  assert.deepEqual(only(base, added), ["base only: 0", "head only: 0"]);
  // (a file in error renamed at the same index is a site lost and one gained)
  const renamed = write("renamed.jsonl", row("p", ["main.tease", "y.tease"], [site("y.tease")]));
  assert.deepEqual(only(base, renamed), ["base only: 1", "head only: 1"]);
  // (a site twice on the base and once on the head is one site lost)
  const twice = write(
    "twice.jsonl",
    row("p", ["main.tease", "z.tease"], [site("z.tease"), site("z.tease")]),
  );
  assert.deepEqual(only(twice, base), ["base only: 1", "head only: 0"]);
  // (names and paths that would print alike with `|` stay apart, and print as JSON)
  const piped = run([
    "compare",
    "--names",
    write(
      "pipe-base.jsonl",
      row("p", ["q|r.tease"], [site("q|r.tease")]),
      row("p|q", ["r.tease"], []),
    ),
    write(
      "pipe-head.jsonl",
      row("p", ["q|r.tease"], []),
      row("p|q", ["r.tease"], [site("r.tease")]),
    ),
  ]).stdout;
  assert.ok(
    piped.includes(
      'base only: 1\n  p|"q|r.tease"|4-4|TSP013\nhead only: 1\n  "p|q"|r.tease|4-4|TSP013\n',
    ),
    piped,
  );
});

test("compare refuses a row of another form or with a field outside its form, naming a rows file by its index alone", (t) => {
  const { folder, write } = rowsFolder(t);
  const base = write("base.jsonl", row("p", ["main.tease"], []));
  for (const value of [
    { ...row("p", ["main.tease"], []), route: "Title" },
    { name: "p", cut: "deadline", errors: [] },
    row("p", ["main.tease"], [{ ...site("main.tease"), code: "Title" }]),
    // (a class or a signal of another name, and a field of another type that its form would match as text)
    { name: "p", paths: ["main.tease"], route: "refused", analysis: "threw SyntheticTitle" },
    // (a name that is no error constructor here)
    { name: "p", paths: ["main.tease"], route: "refused", analysis: "threw InternalError" },
    { name: "p", cut: "exit SIGSYNTHETICTITLE" },
    { name: 42, cut: ["deadline"] },
    row("p", ["main.tease"], [{ ...site("main.tease"), code: ["TSP013"] }]),
  ]) {
    const refused = run(["compare", base, write("other.jsonl", value)]);
    assert.equal(refused.status, 2, refused.stdout);
    assert.doesNotMatch(refused.stdout + refused.stderr, /Title/);
  }
  write("gathered/a.jsonl", row("p", ["main.tease"], []));
  writeFileSync(join(folder, "gathered", "zTitle.jsonl"), "{\n");
  const shard = run(["compare", base, join(folder, "gathered")]);
  assert.equal(shard.status, 2);
  assert.match(shard.stderr, /the head's rows, file 1 of 2, line 1, is no row/);
  assert.doesNotMatch(shard.stderr, /Title/);
});

test("count refuses a --shard not of integers", () => {
  const fraction = run(["count", "--packages", tmpdir(), "--shard", "0.5/1"]);
  assert.equal(fraction.status, 2);
  assert.match(fraction.stderr, /--shard is I\/N, integers/);
});
