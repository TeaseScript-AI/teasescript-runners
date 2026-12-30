import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { queueThatRuns, tool } from "./test-fixtures.mjs";

/**
 * A built tree's modules, whose compile says what the script's text asks for with `##<word>`: a message on the head or the
 * base alone, or on both. A `##uses <name>` whose name is no global stops it before any other, as an unknown name does.
 */
const modules = (head) => ({
  "type-core-oracles-modes.js": "export const MODES = [];\n",
  "type-core-held-host.js":
    'export const HELD_MODES = [{ name: "forward", run: (make) => make() }];\n',
  "type-core-oracles-stops.js": "export const stopSet = () => null;\n",
  "type-core-oracles-publication.js": `export function publishedRoute([{ path, source }], globals) {
  const asks = (word) => source.includes("##" + word);
  if (asks("exits")) process.exit(3);
  if (asks("throws")) throw new RangeError("too much");
  const at = (line, code, message, more = {}) => ({ severity: "warning", code, path, message,
    span: { start: { line, column: 0, offset: 0 }, end: { line, column: 1, offset: 1 } }, ...more });
  const used = /##uses (\\w+)/.exec(source);
  if (used !== null && !globals.includes(used[1])) {
    const offset = used.index + 7;
    const span = { start: { line: 0, column: 0, offset }, end: { line: 0, column: 1, offset: offset + used[1].length } };
    const message = "'" + used[1] + "' is not known" + (${head} && asks("rewords the unknown") ? " here." : ".");
    return { text: JSON.stringify({ plan: null, diagnostics: [{ severity: "error", code: "TSV002", path, message, span }] }) };
  }
  const name = /##name (\\w+)/.exec(source)?.[1];
  const diagnostics = [
    ...(${head} && asks("gains") ? [at(3, "TSV041", "'" + name + "' may be text in " + source.length + " places.\\nCheck it.")] : []),
    ...(${!head} && asks("loses") ? [at(4, "TSV078", "Lost.")] : []),
    ...(asks("rewords a warning") ? [at(5, "TSV001", ${head} ? "Now." : "Then.")] : []),
    ...(asks("mixes") ? (${head} ? [at(7, "TSV078", "New.")] : [at(7, "TSV041", "Gone."), at(7, "TSV078", "Old.")]) : []),
    ...(asks("moves its end") ? [at(6, "TSV001", "Same.", { fix: ${head} })] : []),
  ];
  const plan = { kind: ${head} && asks("replans") ? "ask" : "say" };
  return { text: JSON.stringify({ plan: ${head} && asks("refuses") ? null : plan, diagnostics }) };
}
`,
});

test("messages compiles every script of the corpus and the checkout on both trees and prints each message that differs whole, by kind; a script not made or without messages is counted, and an unknown name hides nothing (Q-739)", () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-messages-"));
  try {
    const calls = queueThatRuns(home, home);
    for (const tree of ["base", "head"]) {
      const helpers = join(home, tree, "dist", "tests", "helpers");
      mkdirSync(helpers, { recursive: true });
      writeFileSync(join(home, tree, "package.json"), '{"type":"module"}\n');
      for (const [file, text] of Object.entries(modules(tree === "head")))
        writeFileSync(join(helpers, file), text);
    }
    const more = [];
    let trees = ["HEAD", "HEAD"];
    const run = (texts, ...args) => {
      const cases = [...Object.entries(texts), ...more].map(([name, source]) => ({
        name,
        files: [{ path: "main.tease", source }],
      }));
      writeFileSync(join(home, "cases.json"), JSON.stringify(cases));
      return spawnSync(process.execPath, [tool, "messages", ...trees, "--owner", "o", ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: home,
          PATH: `${home}:${process.env.PATH}`,
          CASES_JSON: join(home, "cases.json"),
        },
      });
    };
    const alike = run({ plain: "say" });
    const submissions = () => calls().filter(([step]) => step !== "wait");
    const unnamed = submissions();
    assert.ok(unnamed.every((job) => !job.includes("--for")));
    const count = Number(/\n(\d+) of \1 scripts compared, 0 differ\n$/u.exec(alike.stdout)?.[1]);
    // (one of them is the corpus's, the rest the checkout's own)
    assert.ok(count > 5000, alike.stdout + alike.stderr);
    assert.equal(alike.status, 0);

    const json = join(home, "out.json");
    const texts = {
      first: "##gains ##name colour",
      second: "##gains ##name size, twice as long",
      "behind a name": "##uses mood ##gains ##name mood",
      "a name's own message": "##uses mood ##rewords the unknown",
      gone: "##loses",
      reworded: "##rewords a warning",
      "another end": "##moves its end",
      "another plan": "##replans",
      refused: "##refuses",
      "two at one start": "##mixes",
      throws: "##throws",
    };
    // (another script of a name that is there, and one that is there under another name)
    more.push(["first", "##loses, a second of its name"], ["a copy", texts.first]);
    const all = run(texts, "--json", json, "--for", "review");
    assert.equal(all.status, 1, all.stderr);
    const named = submissions().slice(unnamed.length);
    assert.ok(named.length > 1 && named.every((job) => job.join(" ").startsWith("--for review ")));
    const [compared, ...lines] = all.stdout.trimEnd().split("\n");
    const [, sha] = /^base ([0-9a-f]{40}) \| head \1$/u.exec(compared);
    assert.deepEqual(lines, [
      `${count + 11} of ${count + 11} scripts compared, 11 differ`,
      "no messages on either tree: 1 threw",
      "gained: 3 in 3 scripts: corpus first, corpus second, corpus behind a name",
      `  + warning TSV041 main.tease:4:1 'colour' may be text in ${texts.first.length} places.`,
      "Check it.",
      "lost: 2 in 2 scripts: corpus gone, corpus first#2",
      "  - warning TSV078 main.tease:5:1 Lost.",
      "reworded: 1 in 1 scripts: corpus a name's own message",
      "  - error TSV002 main.tease:1:1 'mood' is not known.",
      "  + error TSV002 main.tease:1:1 'mood' is not known here.",
      "reworded: 1 in 1 scripts: corpus reworded",
      "  - warning TSV001 main.tease:6:1 Then.",
      "  + warning TSV001 main.tease:6:1 Now.",
      // (the one of the same code is the reworded one, though another stood first at that start)
      "reworded: 1 in 1 scripts: corpus two at one start",
      "  - warning TSV078 main.tease:8:1 Old.",
      "  + warning TSV078 main.tease:8:1 New.",
      "lost: 1 in 1 scripts: corpus two at one start",
      "  - warning TSV041 main.tease:8:1 Gone.",
      "ends otherwise, base plan | head errors: 1: corpus refused",
      "another plan, the same messages: 1: corpus another plan",
      "the same messages, another span, fix or order: 1: corpus another end",
    ]);
    const written = JSON.parse(readFileSync(json, "utf8"));
    assert.deepEqual([written.kinds.length, written.differing.length], [6, 11]);
    // (its jobs read again without a new submission)
    const submitted = () => submissions().length;
    const before = submitted();
    const again = run(texts, "--jobs", /--jobs (\S+)/u.exec(all.stderr)[1]);
    assert.deepEqual([again.status, again.stdout, submitted()], [1, all.stdout, before]);
    // (jobs of other scripts or of another base are not read as these)
    const jobs = ["--jobs", /--jobs (\S+)/u.exec(all.stderr)[1]];
    const changed = run({ ...texts, first: "say" }, ...jobs);
    assert.deepEqual([changed.status, changed.stdout], [2, ""]);
    assert.match(
      changed.stderr,
      /job \d+ ran with another sources\.jsonl than this checkout and the corpus give now/u,
    );
    // (a patch on a commit as the head: named in the output, the file kept and the queue's records, and never the
    // commit's own nor another patch's, Q-786)
    const patch = join(home, "a.patch");
    writeFileSync(patch, "a prototype\n");
    trees = ["--patch", patch, "--onto", "HEAD", "--for", "ready"];
    const patched = run(texts, "--json", json);
    assert.equal(patched.status, 1, patched.stderr);
    const [names, ...rest] = patched.stdout.trimEnd().split("\n");
    const sha256 = createHash("sha256").update("a prototype\n").digest("hex");
    assert.equal(
      names,
      `base ${sha} | head ${sha} WITH THE PATCH ${patch} (sha256 ${sha256.slice(0, 16)}), not the commit's own`,
    );
    assert.deepEqual(rest, lines);
    const { base, head, onto, patch: kept } = JSON.parse(readFileSync(json, "utf8"));
    assert.deepEqual([base, head, onto, kept], [sha, undefined, sha, { file: patch, sha256 }]);
    const [, reading, ids] = / messages (.*) --owner .* --jobs (\S+)\n/u.exec(patched.stderr);
    assert.equal(reading, `${sha} --patch '${patch}' --onto ${sha}`);
    const submission = submissions().at(-1);
    const given = (option) => submission[submission.indexOf(option) + 1];
    assert.deepEqual(["--campaign", "--commit", "--checkout", "--patch", "--for"].map(given), [
      `messages-${sha.slice(0, 10)}-p${sha256.slice(0, 8)}`,
      `base=${sha}`,
      `head=${sha}`,
      `head=${patch}`,
      "ready",
    ]);
    // (the queue refuses a READY run of a checkout without it)
    assert.ok(submission.includes("--unmerged"));
    assert.equal(run(texts, "--jobs", ids).stdout, patched.stdout);
    writeFileSync(patch, "another\n");
    const other = run(texts, "--jobs", ids);
    assert.deepEqual([other.status, other.stdout], [2, ""]);
    const was = `--jobs: they ran as messages-${sha.slice(0, 10)}-p${sha256.slice(0, 8)}, not as messages-${sha.slice(0, 10)}`;
    assert.ok(other.stderr.includes(`${was}-p`), other.stderr);
    trees = ["HEAD", "HEAD"];
    const at = join(
      home,
      "jobs/results/o",
      readdirSync(join(home, "jobs/results/o"))[0],
      jobs[1].split(",")[0],
      "meta.json",
    );
    const record = JSON.parse(readFileSync(at, "utf8"));
    record.commits.base = "b".repeat(40);
    writeFileSync(at, JSON.stringify(record));
    const based = run(texts, ...jobs);
    assert.deepEqual([based.status, based.stdout], [2, ""]);
    assert.match(based.stderr, /job \d+ ran with the base b{40}, not [0-9a-f]{40}/u);
    more.length = 0;

    // (one that ends the process it shares: named, and the others of that process are made all the same)
    const short = run({ first: texts.first, ends: "##exits", gone: texts.gone });
    assert.equal(short.status, 3);
    assert.match(
      short.stdout,
      /scripts compared, 2 differ\nnot made: exit 3: : 1: corpus ends\ngained: 1 /u,
    );
    assert.match(short.stdout, /\nlost: 1 in 1 scripts: corpus gone\n/u);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
