import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { runNode } from "../../autoplayer/both-sets.js";
import { type Pair, playPair } from "../../autoplayer/equal-plays-job.js";
import {
  areEqual,
  equalityOf,
  failuresOf,
  judged,
  playRounds,
} from "../../autoplayer/equal-plays.js";
import type { Result } from "../../autoplayer/runs.js";
import { OUTCOMES, ROWS } from "./equal-plays-rows.js";

const root = mkdtempSync(join(tmpdir(), "equal-plays-"));
after(() => rmSync(root, { recursive: true }));

const packages = join(root, "packages");
mkdirSync(join(packages, "tease"), { recursive: true });
writeFileSync(
  join(packages, "tease/main.tease"),
  'let name = askText("Who?")\nif name == "Ada" { say "You." }\nwait 1 s\nexit\n',
);

/** A checkout whose autoplayer writes `report`, if any, and then does `last`. */
function checkout(
  name: string,
  report: Readonly<Record<string, unknown>> | null,
  last = "",
): string {
  mkdirSync(join(root, name, "dist/autoplayer"), { recursive: true });
  const write = `const { writeFileSync, mkdirSync } = require("node:fs");
    const out = process.argv[process.argv.indexOf("--out") + 1];
    mkdirSync(out, { recursive: true });
    writeFileSync(out + "/tease.json", ${JSON.stringify(JSON.stringify(report))});`;
  writeFileSync(
    join(root, name, "dist/autoplayer/play.js"),
    `${report === null ? "" : write}\n${last}`,
  );
  return join(root, name);
}
const play = (base: string, head: string, seed = 1): Pair =>
  playPair("tease", seed, packages, mkdtempSync(join(root, "out-")), { base, head }, [
    "--steps",
    "200",
    "--cache",
    join(root, "cache"),
  ]);

const finding = { code: "TSR036", message: "The story's own words." };
const report = { steps: 200, findings: [finding], unreached: ["main.tease:2"] };
/** The two pairs of the package, with the outcomes that came of each. */
const told = (first: readonly Pair[], second: readonly Pair[], full = false) => {
  const came = Object.entries({ "tease-1": first, "tease-2": second }).map(
    ([name, all]) => [name, all.map((outcome) => ({ outcome, job: "1", submitted: 1 }))] as const,
  );
  const pairs = judged(new Map(came));
  return `${areEqual(pairs) ? "equal" : "not"}: ${equalityOf(pairs, full)}`;
};

test("finds two plays of one autoplayer equal, and names the fields and the place of a difference", () => {
  const equal = play(process.cwd(), process.cwd());
  assert.equal(
    told([equal], [equal]),
    "equal: **Of 2 pairs 2 are equal, 0 different, and 0 do not compile.**\n",
  );

  const one = checkout("one", report);
  const findings = [{ ...finding, message: "Other words." }];
  const other = { ...report, findings, unreached: ["main.tease:2", "more"] };
  const planted = play(one, checkout("other", other), 2);
  const heads = `not: **Of 2 pairs 1 are equal, 1 different, and 0 do not compile.**
- fields that differ: \`findings\` in 1 pairs, \`unreached\` in 1 pairs
- \`tease\` seed 2: 1 in \`findings\`, 1 in \`unreached\`; the first at \`findings[0].message\``;
  assert.equal(told([equal], [planted]), `${heads}\n`);
  const third = play(one, checkout("third", { ...other, findings: [] }), 2);
  // Two differences of one pair are one pair that differs; each stands among the values.
  assert.equal(
    told([equal], [planted, third, planted]),
    `${heads}; it was played again and came out otherwise\n`,
  );
  assert.match(
    told([equal], [planted, third], true),
    /result 1, `findings\[0\]\.message`: "The story's own words\." → "Other words\."\n(?: .*\n)+ {2}- result 2, `findings\[0\]`: \{.*\} → undefined\n/u,
  );
});

test("ends a play for the time it computes, and not for the time it waits", () => {
  const [waits, computes] = ["setTimeout(() => {}, 1500)", "for (;;);"].map((script) =>
    runNode(["--eval", script], 1),
  );
  assert.deepEqual([waits!.status, waits!.signal], [0, null]);
  assert.deepEqual([computes!.status, computes!.signal], [null, "SIGXCPU"]);
});

test("leaves the side and the reason of a play during which its job ended", () => {
  const packs = mkdtempSync(join(root, "packs-"));
  execFileSync("tar", ["-cf", join(packs, "tease.tar"), "-C", root, "packages/tease"]);
  writeFileSync(join(root, "jobs.txt"), "tease-1\n");
  const ends = checkout("ends-its-job", null, 'process.kill(process.ppid, "SIGKILL");');
  const left = [ends, checkout("sound", report)].map((base) => {
    const out = mkdtempSync(join(root, "job-"));
    const job = join(process.cwd(), "dist/autoplayer/equal-plays-job.js");
    const given = [job, join(root, "jobs.txt"), packs, "packages", out, base, ends, "9", "0"];
    spawnSync(process.execPath, given);
    // EVIDENCE: the job writes a `Pair` into this file.
    return JSON.parse(readFileSync(join(out, "pairs/tease-1.json"), "utf8")) as Pair;
  });
  const overruns = checkout("overruns", null, 'process.kill(process.pid, "SIGXCPU");');
  const results = [...left, play(overruns, overruns)].map((outcome) => [
    { outcome, job: "1", submitted: 1 },
  ]);
  assert.deepEqual(failuresOf(judged(new Map(results.map((some, at) => [`${at}`, some])))), [
    "`0` (base: its job ended during the play; head: not begun)",
    "`1` (head: its job ended during the play)",
    "`2` (base and head: over 240 s of processor time)",
  ]);
});

for (const { name, had = {}, open, brings, jobs: many = 1, runsOut, queues, tells } of ROWS)
  test(`gives each pair its turn in a call, where no earlier job of one pair is open: ${name}`, () => {
    const names = ["w", "x", "y", "z"] as const;
    const came = new Map<string, Result<Pair>[]>(names.map((pair) => [pair, []]));
    const bring = (pair: string, what: keyof typeof OUTCOMES): boolean => {
      const outcome = OUTCOMES[what];
      if (outcome !== null) came.get(pair)!.push({ outcome, job: "1", submitted: 1 });
      return what !== "none" && what !== "cut";
    };
    for (const pair of names) for (const what of had[pair] ?? []) bring(pair, what);
    const turns = new Map(
      names.map((pair): [string, (keyof typeof OUTCOMES)[]] => [
        pair,
        [...(brings[pair] ?? ["equal" as const])],
      ]),
    );
    const turn = (pair: string): boolean => {
      const left = turns.get(pair)!;
      return bring(pair, left.length > 1 ? left.shift()! : left[0]!);
    };
    const rounds: string[] = [];
    const read = () => judged(came);
    const lacking = read().filter(({ verdict }) => ["failed", "missing"].includes(verdict));
    const playJobs = (jobs: readonly (readonly string[])[] | null): boolean => {
      if (jobs !== null) rounds.push(jobs.map((job) => job.join(" ")).join(" | "));
      for (const job of jobs ?? [open!.split(" ")]) job.every(turn);
      return !runsOut && rounds.length < 9;
    };
    playRounds(lacking, many * 4_000, playJobs, read, open !== undefined);
    assert.equal(rounds.join(" / "), queues);
    const failures = failuresOf(read(), lacking);
    const told = read().flatMap(({ name: pair, verdict }) => {
      if (verdict === "equal") return [];
      if (verdict !== "failed") return [`${pair} ${verdict}`];
      const line = failures.find((each) => each.startsWith(`\`${pair}\``))!;
      const what = (["exit", "over", "cut"] as const).find((each) =>
        line.endsWith(`head: ${OUTCOMES[each]!.failures!.head!.why})`),
      );
      return [`${pair} ${line.includes("nothing new in this call") ? "old " : ""}${what}`];
    });
    assert.equal(told.join(", "), tells);
  });

test("counts a play only where it ended well, and each pair once", () => {
  const good = checkout("good", report);
  const refuses = checkout(
    "refuses",
    null,
    'console.log("does not compile: TSV001 a.tease:1: No.");',
  );
  const ends = {
    failsAfter: checkout("fails-after", report, "process.exit(1);"),
    fails: checkout("fails", null, "process.exit(1);"),
    killedAfter: checkout("killed-after", report, 'process.kill(process.pid, "SIGKILL");'),
    leavesNothing: checkout("leaves-nothing", null),
  };
  const whys = ["exit 1", "exit 1", "SIGKILL", "no report"];
  const failing = Object.entries(ends).map(([name, bad], index) => {
    const pair = play(good, bad);
    assert.deepEqual([pair.base, pair.head], ["played", "failed"], name);
    assert.deepEqual(pair.failures, { head: { kind: "ended", why: whys[index] } }, name);
    return pair;
  });
  assert.equal(play(ends.failsAfter, good).base, "failed");
  const [equal, failed, neither, headOnly] = [
    play(good, good),
    failing[0]!,
    play(refuses, refuses),
    play(refuses, good),
  ];
  const short = (first: readonly Pair[], second: readonly Pair[]): string => {
    const [heads, ...lines] = told(first, second).trimEnd().split("\n");
    const [, ...counts] = heads!.match(/\d+/gu)!;
    return [`${heads!.split(":")[0]} ${counts.join(" ")}`, ...lines].join("; ");
  };
  // equal, different, not compiling
  assert.equal(short([equal], []), "not 1 0 0");
  assert.equal(
    short([equal], [neither]),
    "equal 1 0 1; - does not compile on either side: `tease` seed 2",
  );
  assert.equal(
    short([neither], [neither]),
    "not 0 0 2; - does not compile on either side: `tease`",
  );
  assert.equal(
    short([equal], [headOnly]),
    "not 1 0 1; - does not compile on the base only: `tease` seed 2",
  );
  assert.equal(short([failed], [equal]), "not 1 0 0");
  for (const both of [
    [failed, equal],
    [equal, failed, equal],
  ])
    assert.equal(
      short(both, [equal]),
      "equal 2 0 0; - counted by a sound attempt, though another one failed: `tease` seed 1",
    );
  assert.equal(
    short([equal, headOnly], [equal]),
    "not 1 1 0; - `tease` seed 1: it was played again and came out otherwise",
  );
});
