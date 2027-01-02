import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { play } from "./crossing-play.mjs";
import { queueThatRuns, tool } from "./test-fixtures.mjs";

/** A built tree's parser: each capital letter that its `tells` names is an error at that letter, or where it says. */
const parser = (tells) => `const tells = ${JSON.stringify(tells)};
export const parse = (source) => ({ diagnostics: [...source].flatMap((letter, offset) =>
  (tells[letter] ?? []).map(([message, at = offset]) => ({ severity: "error", code: "TSP0" + letter, message,
    span: { start: { offset: at, line: source.slice(0, at).split("\\n").length - 1, column: 0 }, end: { offset: at + 1 } } }))) });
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
  yield { group: "untold", name: "learned", script: "say // " + mistake({ right: "", wrong: "G" }) };
  yield { group: "untold", name: "left out", script: "X " + mistake({ right: "", wrong: "R" }) };
  yield { group: "untold", name: "unclear", script: "say " + mistake({ right: "", wrong: "R" })
    + mistake({ right: "", wrong: "o", told: () => false }) };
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

test("crossing plays right scripts with mistakes on two trees and says of each whether the head tells exactly the errors of its mistakes, and what it does otherwise than the base (#9086)", () => {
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
        [
          tool,
          "crossing",
          crossing,
          args.includes("--patch") ? [] : ["HEAD", "HEAD"],
          "--owner",
          "o",
          args,
        ].flat(),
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
      `14 of 14 scripts of ${file}`,
      "better: 4 scripts | right 4, on the base 2 | told 4, on the base 3 | worse 0, lost 0, new 0, more 1, fewer 1 | same 1, other words 1",
      "worse: 2 scripts | right 0, on the base 2 | told 1, on the base 2 | worse 2, lost 1, new 1, more 1, fewer 1 | same 0, other words 0",
      "untold: 1 scripts, 1 left out, 1 unclear | right 1, on the base 0 | told 0, on the base 0 | worse 0, lost 0, new 0, more 1, fewer 0 | same 0, other words 0",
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
      "unclear: untold: unclear",
      "    say Ro",
      "  other mistakes: TSP0R 1:5",
      "  base: TSP0R 1:5 Right.",
      "  head: TSP0R 1:5 Right.",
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
        ["learned", ["more"], ["TSP0G 1:8"]],
        ["unclear", ["unclear"], ["TSP0R 1:5"]],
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

    // Refused before anything is queued: a mistake that the script does not hold, that changes nothing, or that is no
    // text, whose length would not tell where the next one stands.
    for (const [text, said] of [
      [
        CROSSING.replace('"say // " +', 'mistake({ right: "", wrong: "R" }) && "say " +'),
        "untold, learned: a mistake that is not in the script",
      ],
      [CROSSING.replace('right: "ok"', "right: letter"), 'a mistake that changes nothing: "R"'],
      [CROSSING.replace('right: "ok"', "right: 1"), 'a mistake that is not two texts: [1,"R"]'],
    ]) {
      const refused = run(text);
      assert.deepEqual([refused.status, refused.stdout], [2, ""]);
      assert.ok(refused.stderr.includes(said), refused.stderr);
    }
    assert.equal(submitted(), before);

    // A module of one's own runs in parts, but one whose jobs write their lists in another order is refused.
    const pairs = (order) => `export default function* (mistake) {
      for (let i = 0; i < 5001; i++) for (const isWrong of ${order}) yield { group: "all", name: i + " " + isWrong,
        script: "say" + (isWrong ? mistake({ right: "", wrong: "R", told: () => false }) : "") }; }`;
    const shuffled = run(pairs("Math.random() < 0.5 ? [true, false] : [false, true]"));
    assert.deepEqual([shuffled.status, shuffled.stdout], [2, ""]);
    assert.match(shuffled.stderr, /part 0\/2, 1\/2 wrote another list of scripts than this/u);
    const halves = pairs("[true, false]");
    const whole = run(halves, "--for", "review");
    assert.match(
      whole.stdout,
      /\n10002 of 10002 scripts of .*\nall: 10002 scripts \| right 5001,/u,
    );
    const parts = calls().filter(([step]) => step !== "wait");
    assert.deepEqual(
      parts.slice(-2).map((job) => job.slice(0, 4)),
      [0, 1].map((i) => ["--for", "review", "--name", `small-${i}of2`]),
    );

    // One of two parts twice, with as many scripts as both; a part that left no counts; a part of another judge.
    const [even, odd] = /--jobs (\S+)/u.exec(whole.stderr)[1].split(",");
    const twice = run(halves, "--jobs", `${even},${even}`);
    assert.deepEqual([twice.status, twice.stdout], [2, ""]);
    assert.match(twice.stderr, /not the parts of one run, each once: 0\/2, 0\/2/u);
    const campaigns = join(home, "jobs/results/o");
    const part = join(campaigns, readdirSync(campaigns)[0], odd);
    writeFileSync(join(part, "out/counts.jsonl"), "");
    const half = run(halves, "--jobs", `${even},${odd}`);
    assert.equal(half.status, 3, half.stderr);
    assert.match(half.stdout, /\n5001 \(partial\) of 10002 scripts of /u);
    const record = JSON.parse(readFileSync(join(part, "meta.json"), "utf8"));
    record.inputs["crossing-play.mjs"] = "another";
    writeFileSync(join(part, "meta.json"), JSON.stringify(record));
    const mixed = run(halves, "--jobs", `${even},${odd}`);
    assert.deepEqual([mixed.status, mixed.stdout], [2, ""]);
    assert.match(mixed.stderr, /ran with another crossing-play\.mjs than this checkout/u);

    const right = run(
      CROSSING.replace("RGWF", "RW")
        .replace('of "LN"', 'of "F"')
        .replace('any("F")', 'any("R")')
        .replace('only("F") + only("F", "o") + only("G")', 'only("R")')
        .replace('wrong: "G"', 'wrong: "R"'),
    );
    assert.equal(right.status, 0, right.stdout);

    // Several files: one wait for the jobs of all, the lines each has alone, and the counts of all together.
    const second = join(home, "second.mjs");
    writeFileSync(
      second,
      'export default function* () { yield { group: "as it is", name: "", script: "say" }; }\n',
    );
    writeFileSync(file, CROSSING);
    const start = calls().length;
    const two = cross([file, second], "--json", json);
    assert.equal(two.status, 1, two.stderr);
    assert.deepEqual(
      calls()
        .slice(start)
        .map(([step, name]) => (step === "wait" ? step : name)),
      ["small-0of1", "second-0of1", "wait"],
    );
    assert.deepEqual(two.stdout.trimEnd().split("\n").slice(1), [
      ...lines,
      `1 of 1 scripts of ${second}`,
      "as it is: 1 scripts | right 1, on the base 1 | told 0, on the base 0 | worse 0, lost 0, new 0, more 0, fewer 0 | same 1, other words 0",
      "15 of 15 scripts of 2 files",
      "all: 13 scripts, 1 left out, 1 unclear | right 8, on the base 8 | told 6, on the base 7 | worse 3, lost 3, new 1, more 3, fewer 3 | same 5, other words 1",
    ]);
    const kept = JSON.parse(readFileSync(json, "utf8"));
    assert.deepEqual(
      [Object.keys(kept), kept[file].rows, kept[second].rows],
      [[file, second], rows, []],
    );

    // (read again with the ids it prints, in their order, and with a job of theirs that ended badly)
    const ids = /--jobs (\S+)/u.exec(two.stderr)[1];
    assert.equal(cross([file, second], "--jobs", ids).stdout, two.stdout);
    const [ofFile, ofSecond] = ids.split(",");
    for (const [given, said] of [
      [ofFile, /--jobs: 1 jobs, where a run of this has 2/u],
      [`${ofSecond},${ofFile}`, /ran with another small\.mjs than this checkout/u],
    ]) {
      const refused = cross([file, second], "--jobs", given);
      assert.deepEqual([refused.status, refused.stdout], [2, ""]);
      assert.match(refused.stderr, said);
    }
    const campaign = readdirSync(campaigns).find((name) => name.includes("small-second"));
    const meta = join(campaigns, campaign, ofSecond, "meta.json");
    const failed = { ...JSON.parse(readFileSync(meta, "utf8")), exit: 1, outcome: "exit 1" };
    writeFileSync(meta, JSON.stringify(failed));
    const short = cross([file, second], "--jobs", ids);
    assert.equal(short.status, 3, short.stderr);
    assert.match(
      short.stdout,
      /\n0 \(partial\) of 1 scripts of .*\n14 \(partial\) of 15 scripts of 2 files\nall: 12 \(partial\) scripts/u,
    );
    // (what it prints begins with that it is partial, and what to do about it goes by the queue's state: one cancelled
    // before it started has no record, #9657)
    rmSync(meta);
    for (const [state, count, then] of [
      [
        "cancelled",
        "1 ended badly",
        `ended badly: ${ofSecond}: run the step again without --jobs, `,
      ],
      ["running", "1 not ended", "once they have ended, this waits for them and reads all: node "],
      [
        "unknown",
        "1 of which the queue gives no state",
        `no state: ${ofSecond}: ask sx-job status `,
      ],
    ]) {
      process.env.STATES = JSON.stringify({ [ofSecond]: state });
      const [partial, next] = cross([file, second], "--jobs", ids).stdout.split("\n");
      assert.equal(partial, `PARTIAL: 1 of 2 jobs read, ${count}; what follows leaves theirs out`);
      assert.ok(next.startsWith(then), next);
    }
    delete process.env.STATES;

    // Refused before anything is queued: two of one name, whose jobs could be taken for each other's, and a wrong one.
    const queued = submitted();
    writeFileSync(second, "export default function* () {}\n");
    for (const [other, said] of [
      [join(home, "base/small.mjs"), "two files are named small.mjs"],
      [second, "it yields no script"],
    ]) {
      const refused = cross([file, other]);
      assert.deepEqual([refused.status, refused.stdout, submitted()], [2, "", queued]);
      assert.ok(refused.stderr.includes(said), refused.stderr);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

/** What the parser tells of the scripts below, by code: a point where something is missing, or a text without its end. */
const TOLD = {
  DURATION: /(?<=wait)(?=\n)/gu,
  COMMA: /(?<=\d +)(?=\d)/gu,
  BRACKET: /(?<=\["[^"\n]*"[^\]\n]*)(?=\n)/gu,
  QUOTE: /(?<=^[^"\n]*(?:"[^"\n]*"[^"\n]*)*)"[^"\n]*(?=\n)/gmu,
};
const parse = (text) => ({
  diagnostics: Object.entries(TOLD).flatMap(([code, form]) =>
    [...text.matchAll(form)].map(({ 0: { length }, index }) => ({
      severity: "error",
      code,
      message: "",
      span: { start: { offset: index, line: 0, column: 0 }, end: { offset: index + length } },
    })),
  ),
});

/** What becomes of each of `cases`, of which `render` writes the script with `mistake`. */
const verdictsOf = (cases, render) => {
  const crossed = {
    *default(mistake) {
      for (const [group, one] of Object.entries(cases))
        yield { group, name: "", script: render(one, mistake) };
    },
  };
  const { groups } = play(crossed, [{ parse }, { parse }], [0, 1], () => {});
  return Object.values(groups).map(({ unclear, scripts: counted, right }) => {
    assert.equal(unclear + counted, 1);
    return unclear ? "unclear" : right ? "right" : "not right";
  });
};

test("crossing counts a script with a second mistake that has no told only where the place of its error is certain (#9186)", () => {
  const LIST = "\nlet b = [3 4]";
  // Each with the mistake whose error is learned, `own`, and another beside it.
  const scripts = {
    "text put in at the place of the error": (own, other) =>
      `wait${own(" 1 s", "")}${other("", LIST)}\nexit\n`,
    "the error in replaced text": (own, other) =>
      `let a = [1${own(",", "")}${other(" 2]\nlet b = [3, 4]", `  2]${LIST}`)}\n`,
    "the same text put in there": (own, other) =>
      `wait${own(" 1 s", "")}${other("", "\nwait")}\nexit\n`,
    "a comment between": (own, other) =>
      `let a = ["abc"${own("]", "")} /* one\n two */ ${other("", LIST)}\nexit\n`,
    "a comment between, the other first": (own, other) =>
      `exit${other("", LIST)} /* one\n two */\n${own("wait 1 s", "wait")}\nexit\n`,
    "a comment between, `//` in a text": (own, other) =>
      `let a = ["https://a"${own("]", "")} /* one\n two */ ${other("", LIST)}\nexit\n`,
    "a stretch that the other changes": (own, other) =>
      `let a = ["abc${own('"', "")}, 2${other(",", "")} 3]\n`,
    "blanks between": (own, other) => `wait${own(" 1 s", "")}\n\n${other("", `${LIST}\n`)}exit\n`,
    "blanks between, the other first": (own, other) =>
      `exit${other("", LIST)}\n${own("wait 1 s", "wait")}\nexit\n`,
    "`//` in a text on the line": (own, other) =>
      `let a = ["https://a", "b"${own("]", "")}\nexit${other("", LIST)}\n`,
    "a `#` on the line": (own, other) =>
      `exit${other("", LIST)} # one\n${own("wait 1 s", "wait")}\nexit\n`,
    "a word between": (own, other) => `wait${own(" 1 s", "")}\nexit${other("", LIST)}\n`,
    "a word between, the other first": (own, other) =>
      `let b = [3${other(",", "")} 4]\nwait${own(" 1 s", "")}\nexit\n`,
  };
  const verdicts = verdictsOf(scripts, (script, mistake) =>
    script(
      (right, wrong) => mistake({ right, wrong }),
      (right, wrong) => mistake({ right, wrong, told: { code: "COMMA" } }),
    ),
  );
  assert.deepEqual(verdicts, [...Array(11).fill("unclear"), "right", "right"]);
});

test("a mistake of several errors names each in a list, by what it has or a function, and by what stands behind it (#9313)", () => {
  const duration = { code: "DURATION", rest: "\nlet b = [3 4]\nexit\n" };
  const comma = ({ code, rest }) => code === "COMMA" && rest === "4]\nexit\n";
  const lists = {
    "each error": [duration, comma],
    "one of two": [duration],
    "one elsewhere": [{ ...duration, at: 0 }, comma],
    "one error twice": [duration, duration],
    "one too many": [duration, comma, comma],
  };
  const verdicts = verdictsOf(
    lists,
    (told, mistake) => `${mistake({ right: "exit", wrong: "wait\nlet b = [3 4]", told })}\nexit\n`,
  );
  assert.deepEqual(verdicts, ["right", ...Array(4).fill("not right")]);
});
