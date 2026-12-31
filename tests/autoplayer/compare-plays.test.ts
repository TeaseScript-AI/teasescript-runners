import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { type Play, playUnit, type Unit } from "../../autoplayer/compare-plays-job.js";
import {
  type Asked,
  figuresOf,
  misjudged,
  seedsOf,
  tellWhatCame,
} from "../../autoplayer/compare-plays.js";
import { hashOf } from "../../autoplayer/new-teases.js";

const root = mkdtempSync(join(tmpdir(), "compare-plays-"));
after(() => rmSync(root, { recursive: true }));

const asked: Asked = {
  packages: 3,
  seeds: [1, 2],
  seconds: 20,
  rounds: 1,
  base: "the base",
  head: "the head",
  watch: null,
  right: [],
  wrong: [],
};

const find = (fault: string): Play["finds"][number] => ({
  fault,
  kind: "crash",
  code: "TSR036",
  at: "a story/main.tease:7",
  message: "The story's own words.",
  way: ["yes"],
  replayed: true,
});

/** A play that takes `each` seconds for a hundred steps and stops at the limit of 20; at every hundred steps new code ran. */
function playOf(each: number, faults: readonly string[] = []): Play {
  const curve = [];
  for (let mark = 0; mark * each <= 20; mark += 1)
    curve.push({ step: mark * 100, seconds: mark * each, covered: mark });
  const steps = curve.at(-1)!.step;
  return { steps, curve, reachable: 100, watches: [], finds: faults.map(find), outside: ["a"] };
}

const lineOf = (text: string, start: string): string =>
  text.split("\n").find((line) => line.startsWith(start)) ?? `no line ${start}`;

test("gives the four figures over the units that completed, three with their noise", () => {
  const unit = (hash: string, seed: number, plays: Unit["plays"]): Unit => {
    return { hash, seed, round: 1, plays };
  };
  const base = playOf(1, ["old", "seldom", "once"]);
  const units = [
    // The head takes a quarter more time: it stands at 16 where the base stood at 20.
    ...[1, 2].map((seed) =>
      unit("slow", seed, {
        base,
        head: playOf(1.25, ["new", "seldom"]),
        again: playOf(1, ["old"]),
      }),
    ),
    // The head takes half the time.
    unit("fast", 1, { base, head: playOf(0.5, ["old"]), again: base }),
    unit("fast", 2, { base: "failed", head: "skipped", again: "skipped" }),
    unit("refused", 1, { base: "unplayed", head: "refused", again: "unplayed" }),
  ];
  const text = figuresOf(units, asked);
  assert.match(text, /\*\*9 of 18 plays completed;\*\* 3 not played, /u);
  assert.match(text, /from the 3 units, of 6,/u);
  assert.equal(lineOf(text, "- Compile"), "- Compile on the base only: `refused`");
  assert.match(
    lineOf(text, "**1."),
    /-12\.5 % in the middle package,.* the most \+25\.0 % \(`slow`\)/u,
  );
  assert.match(
    lineOf(text, "**2."),
    / 28\.00 % .* the base 20\.00 %: \+8\.00 points, the least -4\.00 \(`slow`\), 1 packages more than a point less/u,
  );
  assert.match(
    lineOf(text, "**3."),
    / 3 faults, 1 of them not among the 6 of the base's first plays; it missed 4 of those/u,
  );
  assert.match(text, /itself: 4 faults, 0 of them not among those, and 2 missed\.$/mu);
  assert.match(lineOf(text, "- No play"), / gave 1 of the head's, and both gave 3 that/u);
  assert.match(lineOf(text, "- Not among"), / 2 places in 2 packages take whatever comes/u);
  const id = hashOf("slow new").slice(0, 8);
  assert.match(lineOf(text, "**4."), /0 of the 1 finds .* 1 not judged yet/u);
  assert.match(
    lineOf(figuresOf(units, { ...asked, wrong: [id, id] }), "**4."),
    /1 of the 1 finds .* 0 right, 0 not judged yet/u,
  );
  assert.equal(misjudged(units, { ...asked, wrong: [id, id] }), null);
  assert.match(misjudged(units, { ...asked, right: [id], wrong: [id] })!, /both right and/u);
  // A judgment is not passed over where nothing was measured.
  assert.match(misjudged(units.slice(3), { ...asked, wrong: [id] })!, /that only the head gave/u);
  assert.equal(lineOf(text, `- ${id}`), `- ${id}: \`slow\` crash TSR036 at line 7, 1 inputs`);
  assert.doesNotMatch(text, /story/u);
  assert.match(figuresOf(units, asked, true), /The story's own words/u);
  // What GOD had put in stands beside such a find, for the forge without the part's name.
  const head = playOf(1.25);
  const own = { ...head, finds: [{ ...find("new"), after: "GOD put a string into `.story`" }] };
  const [one] = units;
  const changed = [{ ...one!, plays: { ...one!.plays, head: own } }];
  assert.match(
    figuresOf(changed, asked),
    /1 inputs, only after GOD put in another value from outside$/mu,
  );
  assert.doesNotMatch(figuresOf(changed, asked), /story/u);
  assert.match(figuresOf(changed, asked, true), /- after GOD put a string into `\.story`$/mu);
});

/** A play with these notes, each `STEP:SECONDS`. */
const noted = (notes: string): Play => {
  const curve = notes.split(" ").map((note) => {
    const [step, seconds] = note.split(":").map(Number);
    return { step: step!, seconds: seconds!, covered: 0 };
  });
  return { ...playOf(1), steps: curve.at(-1)!.step, curve };
};

test("times a play that has no note at the last step by what its notes allow", () => {
  const rowOf = (base: string, head: string, again = base): string[] => {
    const plays = { base: noted(base), head: noted(head), again: noted(again) };
    const text = figuresOf([{ hash: "tease", seed: 1, round: 1, plays }], asked);
    return lineOf(text, "| `tease`").split(" | ").slice(1, 3);
  };
  // A step of ten seconds, right behind which the head stops: it is a tenth slower before it, and took a second longer.
  assert.deepEqual(rowOf("0:0 100:10 110:20.8 200:29", "0:0 100:11 102:21.5"), [
    "+4.9 % (0.0 %)",
    "+3.4 % to +115.0 %",
  ]);
  assert.deepEqual(rowOf("0:0 100:10", "0:0 100:11"), ["+10.0 % (0.0 %)", ""]);
  const slower = (...plays: Parameters<typeof rowOf>): string => rowOf(...plays)[0]!.split(" ")[0]!;
  // One step takes one side twenty seconds more, which the last note that both have does not show.
  assert.equal(slower("0:0 100:10 110:10.5 200:29", "0:0 100:10 102:30"), "+185.7");
  assert.equal(slower("0:0 100:10 102:30", "0:0 100:10 110:10.5 200:29"), "-65.0");
  assert.equal(slower("0:0 100:10 101:20 200:29", "0:0 100:10 102:10.5"), "-47.5");
  // Both plays of the base stop there, and neither decides alone.
  const [one, other] = ["0:0 100:10 102:30.1", "0:0 100:10 102:32.1"];
  assert.equal(slower(one, "0:0 100:10 110:32.5", other), "0.0");
});

test("marks a package whose seeds all say the same, and says what chance would mark", () => {
  const [seeds, reached] = [
    [1, 2, 3],
    [60, 70, 80],
  ];
  const play = (each: number, covered: number): Play => {
    const { curve, ...rest } = playOf(each);
    return { ...rest, curve: curve.map((mark) => ({ ...mark, covered })) };
  };
  const unitsOf = (
    hash: string,
    base: number[],
    head: number[],
    times: number[],
    again = { each: 1, more: 0 },
  ): Unit[] =>
    seeds!.map((seed, index) => {
      const own = play(1, base[index]!);
      const other = play(again.each, base[index]! + again.more);
      const plays = { base: own, head: play(times[index]!, head[index]!), again: other };
      return { hash, seed, round: 1, plays };
    });
  const units = [
    // Slower than the mean of the base's two plays with every seed, and by less than those differ.
    ...unitsOf("lost", reached!, [40, 45, 50], [1, 1, 1], { each: 0.9, more: 0 }),
    // Ten points less and slower on average, but not with every seed.
    ...unitsOf("luck", reached!, [50, 60, 70], [1.5, 0.8, 1.5]),
    ...unitsOf("slow", [70, 70, 70], [70, 70, 70], [1.1, 1.2, 1.3]),
    // More than the base's first play with every seed, and less than the mean of its two.
    ...unitsOf("between", [60, 60, 60], [62, 62, 62], [1, 1, 1], { each: 1, more: 8 }),
  ];
  const text = figuresOf(units, { ...asked, packages: 4, seeds: seeds! });
  assert.match(text, /4 packages, seeds 1, 2, 3, [^]*\*\*36 of 36 plays/u);
  assert.match(
    lineOf(text, "- Slower with every seed"),
    /: 1 of 4 packages, `slow` \+\d+\.\d %\. .* at most 1\.0 of them\.$/u,
  );
  assert.match(
    lineOf(text, "- Luck of the seed, "),
    /: 10\.00 points apart in the middle package, at most 20\.00 \(`lost`\), more than a point in 2 of 4 /u,
  );
  assert.match(
    lineOf(text, "- Every seed of the head"),
    /: 2 of 4 packages, `lost` -25\.00, `between` -2\.00\. .* at most 0\.4 of them\.$/u,
  );
  const marksIn = (some: string, hash: string): string[] =>
    lineOf(some, `| \`${hash}\``).split(" | ").slice(4, 6);
  assert.deepEqual(
    ["lost", "luck", "slow", "between"].map((hash) => marksIn(text, hash)),
    [
      ["60.0 to 80.0", "reach"],
      ["60.0 to 80.0", ""],
      ["70.0 to 70.0", "time"],
      ["64.0 to 64.0", "reach"],
    ],
  );
  // More rounds of a seed are no more seeds, and one seed earns no mark.
  const rounds = [units[0]!, units[6]!].flatMap((unit) => [unit, { ...unit, round: 2 }]);
  const one = figuresOf(rounds, { ...asked, seeds: [1], rounds: 2 });
  assert.match(lineOf(one, "- Luck of the seed: "), /one seed says nothing of it/u);
  assert.deepEqual([marksIn(one, "lost")[1], marksIn(one, "slow")[1]], ["", ""]);
  // With many seeds a little is left to chance, and no zero.
  const many = [1, 2, 3, 4, 5, 6].map((seed) => ({ ...units[0]!, seed }));
  assert.match(lineOf(figuresOf(many, asked), "- Slower with every seed"), / at most 0\.1 of /u);
  assert.deepEqual(seedsOf("5,3,3"), [3, 5]);
  for (const wrong of ["", "0", "1.5", "one", "4294967296"])
    assert.throws(() => seedsOf(wrong), /from 1 to/u);
});

test("keeps the verdict and the figures where a judgment fits no find, and names the side that failed", (t) => {
  const log = t.mock.method(console, "log", () => undefined);
  const { exitCode } = process;
  const play = playOf(1);
  const unit = (seed: number, plays: Unit["plays"]): Unit => ({
    hash: "tease",
    seed,
    round: 1,
    plays,
  });
  const came = new Map(
    [
      unit(1, { base: play, head: play, again: play }),
      unit(2, { base: "failed", head: "skipped", again: "skipped" }),
    ].map((outcome) => [`tease-${outcome.seed}-1`, [{ outcome, job: "1", submitted: 1 }]] as const),
  );
  tellWhatCame(null, came, { ...asked, right: ["other"] }, "Much.");
  assert.equal(process.exitCode, 1);
  process.exitCode = exitCode;
  const text = String(log.mock.calls[0]!.arguments[0]);
  assert.match(
    text,
    /^\*\*Incomplete\*\*: of 2 timed units 1 failed .*\n- Failed: `tease-2-1` \(base, before the clock ran\)\n/u,
  );
  assert.match(
    text,
    /\*\*Judged, but no find that only the head gave: other\.\*\*\nMuch\.\n[^]*\n\*\*4\. /u,
  );
});

test("reads the reach at the asked time, and not what a play still did past it", () => {
  const base = playOf(1);
  const past = { step: base.steps + 100, seconds: 20.03, covered: 50 };
  const head = { ...base, curve: [...base.curve, past] };
  const unit = { hash: "tease", seed: 1, round: 1, plays: { base, head, again: base } };
  assert.match(
    lineOf(figuresOf([unit], asked), "**2."),
    / 20\.00 % .* the base 20\.00 %: 0\.00 points/u,
  );
});

test("plays a unit with the watch off, on and off, and says what does not compile", async () => {
  const packages = join(root, "packages");
  for (const [hash, text] of Object.entries({
    plays:
      'let a = { n: 1, inner: { inner: { n: "deep" } } }\nrepeat 2 { a = a.inner }\nlet name = askText("Who?")\nsay "Hello {name}"\nwait 1 s\nexit\n',
    refused: "let let = 1\n",
  })) {
    mkdirSync(join(packages, hash), { recursive: true });
    writeFileSync(join(packages, hash, "main.tease"), text);
  }
  const checkouts = { base: process.cwd(), head: process.cwd() };
  const options = ["--steps", "600", "--patience", "100000", "--cache", join(root, "cache")];
  const play = (hash: string, watch: string | null, sides = checkouts): Promise<Unit> =>
    playUnit(
      { hash, seed: 1, round: 1 },
      packages,
      mkdtempSync(join(root, "out-")),
      sides,
      watch,
      options,
    );
  const plays = Object.values((await play("plays", "save")).plays);
  assert.deepEqual(
    plays.map((each) => typeof each !== "string" && each.watches.map(({ name }) => name)),
    [
      ["kinds", "values"],
      ["save", "kinds", "values"],
      ["kinds", "values"],
    ],
  );
  const kinds = Object.values((await play("plays", "kinds")).plays);
  assert.deepEqual(
    kinds.map((each) => typeof each !== "string" && each.finds.map(({ message }) => message)),
    [[], ["a.n: number main.tease:1, string main.tease:2"], []],
  );
  // The three can be timed over the same steps, up to the last.
  for (const each of plays) {
    assert.ok(typeof each !== "string");
    assert.ok(each.curve.some(({ step }) => step === 500));
    assert.equal(each.curve.at(-1)!.step, each.steps);
  }
  const refused = { base: "refused", head: "refused", again: "refused" };
  assert.deepEqual((await play("refused", "save")).plays, refused);
  const checkout = (name: string, script: string): string => {
    mkdirSync(join(root, name, "dist/autoplayer"), { recursive: true });
    writeFileSync(join(root, name, "dist/autoplayer/play.js"), script);
    return join(root, name);
  };
  const refuses = 'console.log("does not compile: TSV001 main.tease:1: No.");';
  const head = checkout("refuses", refuses);
  // Fails only before the clock runs, which the timed plays alone would not show.
  const fails = checkout("fails", 'if (process.argv.includes("--steps")) process.exit(1);');
  for (const [base, side, wanted] of [
    [process.cwd(), head, ["unplayed", "refused", "unplayed"]],
    [fails, head, ["failed", "refused", "skipped"]],
    [fails, process.cwd(), ["failed", "skipped", "skipped"]],
    [process.cwd(), fails, ["skipped", "failed", "skipped"]],
  ] as const) {
    const { plays: some } = await play("plays", null, { base, head: side });
    assert.deepEqual([some.base, some.head, some.again], wanted);
  }
  // Refuses only where the other plays' turns passed without its clock; before the clock runs it plays well.
  const report = { steps: 1, curve: [], watches: [], instructions: { reachable: 1 }, findings: [] };
  const waits = checkout(
    "waits",
    `const [clock, wall] = [performance.now(), Date.now()];
    const { mkdirSync, writeFileSync } = require("node:fs");
    if (process.argv.includes("--steps")) {
      const out = process.argv[process.argv.indexOf("--out") + 1];
      mkdirSync(out, { recursive: true });
      writeFileSync(out + "/plays.json", ${JSON.stringify(JSON.stringify(report))});
    }
    while (performance.now() - clock < 300);
    if (!process.argv.includes("--steps") && Date.now() - wall > 500) ${refuses}`,
  );
  const sides = { base: waits, head: waits };
  const wait = playUnit({ hash: "plays", seed: 1, round: 1 }, packages, root, sides, null, []);
  assert.deepEqual((await wait).plays, refused);
  await assert.rejects(play("plays", "other"), /The head has no watch "other"/u);
});
