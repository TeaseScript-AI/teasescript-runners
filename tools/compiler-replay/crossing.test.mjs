import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isReviewed } from "./crossing.mjs";
import { play } from "./crossing-play.mjs";
import { queueThatRuns, tool } from "./test-fixtures.mjs";

/** A built tree's parser: each capital letter that its `tells` names is an error at that letter, or where it says. */
const parser = (tells) => `const tells = ${JSON.stringify(tells)};
export const parse = (source) => ({ diagnostics: [...source].flatMap((letter, offset) =>
  (tells[letter] ?? []).map(([message, at = offset]) => ({ severity: "error", code: "TSP0" + letter, message,
    span: { start: { offset: at, line: source.slice(0, at).split("\\n").length - 1, column: 0 } } }))) });
`;
const both = { R: [["Right."]], X: [["Wrong."]] };
const BASE = { ...both, L: [["Lost."]], N: [["Alone."]], W: [["Then."]], F: [["One."], ["Two."]] };
const HEAD = {
  ...both,
  G: [["Gained."]],
  N: [["Alone."], ["Another.", 0]],
  W: [["Now."]],
  F: [["One."]],
};

const CROSSING = `export default function* (mistake) {
  const told = (letter) => ({ code, at }) => code === "TSP0" + letter && at === 0;
  const one = (group, letter) => ({
    group, name: letter, script: "say\\n" + mistake({ right: "ok", wrong: letter, told: told(letter) }),
  });
  for (const letter of "RGWF") yield one("better", letter);
  for (const letter of "LN") yield one("worse", letter);
  yield { group: "untold", name: "learned", script: "say " + mistake({ right: "", wrong: "G" }) };
  yield { group: "untold", name: "left out", script: "X " + mistake({ right: "", wrong: "R" }) };
  yield { group: "constructor", name: "as it is", script: "say" };
  yield { group: "constructor", name: "not told", script: "say " + mistake({ right: "", wrong: "R", told: () => false }) };
  const any = (wrong) => mistake({ right: "", wrong, told: () => true });
  const [late, early] = [any("R"), mistake({ right: "", wrong: "R", told: ({ at }) => at === 0 })];
  yield { group: "shared", name: "each its own", script: early + " and " + late };
  yield { group: "shared", name: "one for two", script: "say and say " + any("F") + any("o") };
  const only = (letter, wrong = letter) => mistake({ right: "", wrong, told: ({ code }) => code === "TSP0" + letter });
  yield { group: "shared", name: "one lost, one gained", script: "say and say " + only("F") + only("F", "o") + only("G") };
}
`;

test("crossing plays right scripts with mistakes on two trees and says of each whether the head tells exactly the errors of its mistakes, and what it does otherwise than the base (#9086)", async () => {
  const home = mkdtempSync(join(tmpdir(), "compiler-replay-crossing-"));
  try {
    const calls = queueThatRuns(home, home);
    for (const [tree, tells] of [
      ["base", BASE],
      ["head", HEAD],
    ]) {
      mkdirSync(join(home, tree, "dist/src"), { recursive: true });
      writeFileSync(join(home, tree, "package.json"), '{"type":"module"}\n');
      writeFileSync(join(home, tree, "dist/src/parser.js"), parser(tells));
    }
    const file = join(home, "small.mjs");
    const cross = (crossing, ...args) =>
      spawnSync(
        process.execPath,
        [tool, "crossing", crossing, ...(args.includes("--patch") ? [] : ["HEAD", "HEAD"])].concat(
          ["--owner", "o"],
          args,
        ),
        {
          encoding: "utf8",
          env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}` },
        },
      );
    const run = (text, ...args) => {
      writeFileSync(file, text);
      return cross(file, ...args);
    };
    const json = join(home, "out.json");
    const played = run(CROSSING, "--json", json);
    assert.equal(played.status, 1, played.stderr);
    const [trees, ...lines] = played.stdout.trimEnd().split("\n");
    assert.match(trees, /^base ([0-9a-f]{40}) \| head \1$/u);
    const shown = (letter, base, head) =>
      `    say\n    ${letter}\n  other mistakes: none\n  base: ${base}\n  head: ${head}`.split(
        "\n",
      );
    const lost = shown("L", "TSP0L 2:1 Lost.", "no error");
    const alone = "TSP0N 2:1 Alone.";
    const gained = shown("N", alone, `${alone} · TSP0N 1:1 Another.`);
    assert.deepEqual(lines, [
      `13 of 13 scripts of ${file}`,
      "better: 4 scripts | right 4, on the base 2 | told 4, on the base 3 | worse 0, lost 0, new 0, more 1, fewer 1 | same 1, other words 1",
      "worse: 2 scripts | right 0, on the base 2 | told 1, on the base 2 | worse 2, lost 1, new 1, more 1, fewer 1 | same 0, other words 0",
      "untold: 1 scripts, 1 left out | right 1, on the base 0 | told 0, on the base 0 | worse 0, lost 0, new 0, more 1, fewer 0 | same 0, other words 0",
      "constructor: 2 scripts | right 1, on the base 1 | told 0, on the base 0 | worse 0, lost 0, new 0, more 0, fewer 0 | same 2, other words 0",
      "shared: 3 scripts | right 1, on the base 2 | told 1, on the base 2 | worse 1, lost 2, new 0, more 0, fewer 1 | same 1, other words 0",
      "worse: worse: L",
      ...lost,
      "worse: worse: N",
      ...gained,
      "lost: worse: L",
      ...lost,
      "lost: shared: one for two",
      "    say and say Fo",
      "  other mistakes: none",
      "  base: TSP0F 1:13 One. · TSP0F 1:13 Two.",
      "  head: TSP0F 1:13 One.",
      "new: worse: N",
      ...gained,
      "more: better: G",
      ...shown("G", "no error", "TSP0G 2:1 Gained."),
      "more: worse: N",
      ...gained,
    ]);
    const { rows } = JSON.parse(readFileSync(json, "utf8"));
    assert.deepEqual(
      rows.map(({ name, kinds, wanted }) => [name, kinds, wanted]),
      [
        ["G", ["more"], []],
        ["W", ["words"], []],
        ["F", ["fewer"], []],
        ["L", ["not right", "worse", "lost", "fewer"], []],
        ["N", ["not right", "worse", "new", "more"], []],
        ["learned", ["more"], ["TSP0G 1:5"]],
        ["not told", ["not right", "same"], []],
        ["one for two", ["not right", "worse", "lost", "fewer"], []],
        ["one lost, one gained", ["not right", "lost"], []],
      ],
    );

    // (the same with the head as a patch on a commit)
    const patch = join(home, "a.patch");
    writeFileSync(patch, "a prototype\n");
    const patched = run(CROSSING, "--patch", patch, "--onto", "HEAD");
    assert.deepEqual(patched.stdout.trimEnd().split("\n").slice(1), lines, patched.stderr);

    // (its jobs read again without a new submission, and not as those of another crossing)
    const submitted = () => calls().filter(([step]) => step !== "wait").length;
    const before = submitted();
    const jobs = ["--jobs", /--jobs (\S+)/u.exec(played.stderr)[1]];
    const again = run(CROSSING, ...jobs);
    assert.deepEqual([again.status, again.stdout], [1, played.stdout]);
    const other = run(CROSSING.replace("RGWF", "R"), ...jobs);
    assert.deepEqual([other.status, other.stdout], [2, ""]);
    assert.match(other.stderr, /ran with another small\.mjs than this checkout/u);

    // Refused before anything is queued: a mistake that the script does not hold, that changes nothing, or that stands
    // beside another without a word of what its error is.
    for (const [text, said] of [
      [
        CROSSING.replace('"say " +', 'mistake({ right: "", wrong: "R" }) && "say " +'),
        "untold, learned: a mistake that is not in the script",
      ],
      [
        CROSSING.replace('any("F") + any("o")', 'mistake({ right: "", wrong: "F" }) + any("o")'),
        "shared, one for two: a mistake beside another needs its `told`",
      ],
      [CROSSING.replace('right: "ok"', "right: letter"), 'a mistake that changes nothing: "R"'],
      ["export default function* () {}\n", "it yields no script"],
    ]) {
      const refused = run(text);
      assert.deepEqual([refused.status, refused.stdout], [2, ""]);
      assert.ok(refused.stderr.includes(said), refused.stderr);
    }
    assert.equal(submitted(), before);

    // Any module but the five reviewed ones runs as one job, one beside them too.
    const beside = (name) => fileURLToPath(new URL(`crossings/${name}.mjs`, import.meta.url));
    assert.deepEqual([isReviewed(beside("clauses")), isReviewed(beside("sixth"))], [true, false]);
    const many = `export default function* () { for (let i = 0; i < 10002; i++) yield { group: "all", name: "", script: "say" }; }`;
    const lone = /--jobs (\S+)/u.exec(run(many).stderr)[1];
    assert.equal(submitted(), before + 1);
    const parted = run(many, "--jobs", `${lone},${lone}`);
    assert.deepEqual([parted.status, parted.stdout], [2, ""]);
    assert.match(parted.stderr, /runs as one job: only the five reviewed crossings/u);

    // One of two parts twice, with as many scripts as both; a part that left no counts; a part of another judge.
    const halves = beside("clauses");
    const [even, odd] = /--jobs (\S+)/u.exec(cross(halves).stderr)[1].split(",");
    const twice = cross(halves, "--jobs", `${even},${even}`);
    assert.deepEqual([twice.status, twice.stdout], [2, ""]);
    assert.match(twice.stderr, /not the parts of one run, each once: 0\/2, 0\/2/u);
    const campaigns = join(home, "jobs/results/o");
    const part = join(
      campaigns,
      readdirSync(campaigns).find((name) => name.includes("clauses")),
      odd,
    );
    writeFileSync(join(part, "out/counts.jsonl"), "");
    const half = cross(halves, "--jobs", `${even},${odd}`);
    assert.equal(half.status, 3, half.stderr);
    assert.match(half.stdout, /\n8856 of 17712 scripts of /u);
    const record = JSON.parse(readFileSync(join(part, "meta.json"), "utf8"));
    record.inputs["crossing-play.mjs"] = "another";
    writeFileSync(join(part, "meta.json"), JSON.stringify(record));
    const mixed = cross(halves, "--jobs", `${even},${odd}`);
    assert.deepEqual([mixed.status, mixed.stdout], [2, ""]);
    assert.match(mixed.stderr, /ran with another crossing-play\.mjs than this checkout/u);

    // In those modules a mistake's own error, learned from the head, stands further on behind a longer mistake.
    const head = await import(pathToFileURL(join(home, "head/dist/src/parser.js")).href);
    const behind = function* (mistake) {
      const long = mistake({ right: "", wrong: "long R", told: ({ at }) => at === 5 });
      yield {
        group: "two",
        name: "",
        script: `say ${long} and ${mistake({ right: "", wrong: "G" })}`,
      };
    };
    assert.equal(play({ default: behind }, [head, head], [0, 1], () => {}).two.right, 1);

    const right = run(
      CROSSING.replace("RGWF", "RW")
        .replace('of "LN"', 'of "F"')
        .replace('any("F")', 'any("R")')
        .replace('only("F") + only("F", "o") + only("G")', 'only("R")')
        .replace('wrong: "G"', 'wrong: "R"'),
    );
    assert.equal(right.status, 0, right.stdout);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
