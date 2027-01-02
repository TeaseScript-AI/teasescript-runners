import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";

import type { Act } from "../../autoplayer/acts.js";
import { inOlder } from "../../autoplayer/both-sets.js";
import { readEarlier } from "../../autoplayer/earlier.js";
import { loadScript } from "../../autoplayer/engine.js";
import { entryFaults } from "../../autoplayer/enum-data.js";
import { playScript } from "../../autoplayer/play.js";
import { percentWithAll, type Report, reportOf, textOf } from "../../autoplayer/report.js";
import { Rows } from "../../autoplayer/rows.js";
import { Search } from "../../autoplayer/search.js";
import { typed, workedOut } from "../../autoplayer/texts.js";
import { LIMITS, World } from "../../autoplayer/world.js";
import { GeneratedRuntimeSession, playOn } from "../../src/runtime/chain/session.js";
import { writeSave } from "../../src/runtime/snapshot/save-envelope.js";
import { playedIn } from "../helpers/autoplayer/let-through.js";
import { PlayHost } from "../helpers/generated-play/fixtures.js";

// Small examples, among them the planning document's own (docs/planning/AUTOPLAYER.md), each played for a set number of
// steps.

const cache = mkdtempSync(join(tmpdir(), "autoplayer-"));
after(() => rmSync(cache, { recursive: true }));

const { exportSave } = GeneratedRuntimeSession.prototype;
afterEach(() => {
  GeneratedRuntimeSession.prototype.exportSave = exportSave;
});

const play = (name: string, steps: number, off = "") =>
  playScript(`autoplayer/scripts/${name}.tease`, cache, {
    seconds: 30,
    steps,
    seed: 1,
    patience: 20_000,
    off: new Set([off]),
  });

test("comes back on the days a script asks for, and later for what it stored", async () => {
  for (const name of ["new-year", "play-again"])
    assert.equal((await play(name, 5_000)).percent, 100, name);
});

test("finds in the next session what a session stored before it was copied", async () => {
  const path = join(cache, "met.tease");
  const source = `let met = load("met", default: false)
if met { exit }
save true as "met"
let answer = askChoice "Stay", "Leave"
exit
`;
  writeFileSync(path, source);
  const copy = new World(await loadScript(path, cache)).fork();
  assert.equal(copy.stop.kind, "ask");
  copy.do({ do: "again", key: "again", when: { afterMs: 0 } });
  assert.equal(copy.stop.kind, "ended");
});

test("stops when its time is over, also where the wall clock is set back", async (t) => {
  let now = Date.now();
  let cpu = 0;
  t.mock.method(Date, "now", () => (now -= 1_000));
  t.mock.method(process, "cpuUsage", () => ({ user: (cpu += 10_000), system: 0 }));
  const options = { seconds: 0.1, steps: 200, seed: 1, patience: Infinity, off: new Set("") };
  const { stoppedBy, steps } = await playScript(
    "autoplayer/scripts/new-year.tease",
    cache,
    options,
  );
  assert.equal(stoppedBy, "time");
  assert.ok(steps > 0 && steps < options.steps, `${steps} steps`);
});

test("finds the password, and the count below zero that never ends", async () => {
  const { fuel } = LIMITS;
  LIMITS.fuel = 500_000;
  const { percent, findings } = await play("password-door", 60).finally(() => (LIMITS.fuel = fuel));
  assert.equal(percent, 100);
  assert.deepEqual(
    findings.map(({ kind, at, way, replayed }) => [kind, at, way.at(-1), replayed]),
    [["frozen", "main.tease:18", 'type "-1"', true]],
  );
});

test("tells a freeze as one, whenever the time to play it again is over", async (t) => {
  const path = join(cache, "stuck.tease");
  const presses = 'for i in 1..3 {\n  showButton "Go"\n}\nwait 1 s\n';
  writeFileSync(path, `${presses}let count = -1\nwhile count != 0 {\n  count -= 1\n}\nexit\n`);
  const { fuel } = LIMITS;
  LIMITS.fuel = 50_000;
  try {
    const options = { seconds: 30, steps: 6, seed: 1, patience: 20_000, off: new Set("") };
    const search = new Search(await loadScript(path, cache), options);
    search.run();
    let looks = 0;
    t.mock.method(process, "cpuUsage", () => ({ user: looks-- > 0 ? 0 : 91e6, system: 0 }));
    let late = 0;
    const own = World.prototype.do;
    t.mock.method(World.prototype, "do", function (this: World, input: Parameters<typeof own>[0]) {
      if (looks < 0) late += 1;
      return own.call(this, input);
    });
    const said = new Set<string>();
    for (let inTime = 1; inTime < 200; inTime += 1) {
      looks = inTime;
      const report = reportOf(search);
      const [found, ...others] = report.findings;
      assert.deepEqual([found?.kind, others.length], ["frozen", 0], `${inTime} looks in time`);
      const line = /CUT SHORT.*replayed: \d of \d/u.exec(textOf(report))?.[0].slice(-6);
      said.add(`${found!.replayed ? "replayed" : "not"}, ${line ?? "whole"}`);
      if (looks >= 0) break;
    }
    assert.deepEqual([...said], ["not, 1 of 1", "replayed, whole"]);
    assert.equal(late, 0);
  } finally {
    LIMITS.fuel = fuel;
  }
});

test("finds both answers that break a timer, and the session of years", async () => {
  const { findings } = await play("corner-time", 500);
  assert.deepEqual(findings.map(({ kind, way, replayed }) => [kind, ...way, replayed]).sort(), [
    ["crash", 'type "-1"', true],
    ["crash", 'type "999999999999999"', true],
    ["long", 'type "1000000"', true],
  ]);
});

test("makes answers that match a pattern, have a length, or hold a part, also several at once", async () => {
  assert.equal((await play("lost-luggage", 1_000)).percent, 100);
});

test("says which code it did not reach, and calls nothing unreachable that ran", async () => {
  const { unreached, contradictions } = await play("out-of-reach", 500);
  assert.deepEqual(unreached, ["main.tease:4", "main.tease:5"]);
  assert.equal(contradictions, 0);
});

test("says how much code lies behind a crash no session gets past", async () => {
  const report = await play("empty-shelf", 200);
  const { findings, unreached, percent, instructions } = report;
  assert.deepEqual(unreached, ["main.tease:5", "main.tease:6"]);
  assert.deepEqual(
    findings.map(({ kind, at, behind }) => [kind, at, behind > 0]),
    [["crash", "main.tease:4", true]],
  );
  const { reached, reachable, behindCrash } = instructions;
  assert.deepEqual([percent, reached + behindCrash!], [100, reachable]);
  assert.match(
    textOf(report),
    new RegExp(`left out: ${behindCrash} .* it is ${percentWithAll(report)}%`, "u"),
  );
});

test("lists a scene that is not there yet once, behind the crashes, until it is there", async () => {
  const main = `let way = askChoice "bed", "hall", "well", "door"
if way == "bed" { goto (script("\${way}.tease")) }
if way == "well" { say "\${100 / (way.length - 4)}" }
if way == "hall" {
  call (script("\${way}.tease"))
  say "Back from the hall."
}
if hashText(way) == "never" {
  call "attic.tease"
  say "Back from the attic."
}
let door = askChoice ["hall"]
call (script("\${door}.tease"))
say "Back through the door."`;
  /** The report's rows of finds, the first as it stands and the others in one order. Of two calls either can be named. */
  const rowsOf = (report: Report): string[] => {
    const rows = textOf(report).match(/^ {2}(?:FOUND|SCENE|GONE|UNSURE) .*/gmu)!;
    const [first, ...others] = rows.map((row) =>
      row.replace(/ \([^)]*\dx\)/u, "").replace(/tease:(?:5|13):/u, "tease:5 or 13:"),
    );
    return [first!, ...others.sort()];
  };
  const crash =
    "  FOUND crash TSR036 at main.tease:3: Division by zero: 100 / 0 has no result. Check that the divisor is not 0 first.";
  const hall =
    "  SCENE NOT THERE YET at main.tease:5 or 13: Here comes 'hall.tease'. It is not written yet.";
  const bed = "at main.tease:2: Here comes 'bed.tease'. It has nothing to play yet.";
  const empty = { "main.tease": main, "bed.tease": "function rest { return 1 }" };
  const { report } = await playedIn(empty, 120);
  assert.deepEqual(rowsOf(report), [crash, `  SCENE NOT THERE YET ${bed}`, hall]);
  // What comes after a `call` counts for nothing yet: of the one that no play came to, only the `call` itself.
  assert.equal(report.lines.reachable - report.lines.reached, 1);
  const written = { "main.tease": main, "bed.tease": 'let next = askChoice ["Sleep"]\nexit' };
  // As reports of before #9654 say it, one of them of before the file was there.
  const before = report.findings.map((each) => ({ ...each, kind: "crash" as const }));
  const missing = before.map((each) => ({
    ...each,
    message: each.message.replace("It has nothing to play yet.", "It is not written yet."),
  }));
  const earlier = { ...report, findings: [...before, ...missing] };
  const later = await playedIn(written, 120, { earlier });
  assert.deepEqual(rowsOf(later.report), [crash, `  GONE scene TSR073, last seen ${bed}`, hall]);
});

test("leaves out only code that stands behind crashes which ended each session", async () => {
  const crash = 'say "${12 / zero}"\n  say "Never."';
  // No play finds its answer.
  const never = "code.length * code.length * 7919 % 10007 == 4242";
  const ask = 'let zero = 0\nlet answer = askChoice "A", "B"\n';
  const share = 'function share(parts) {\n  say "${12 / parts}"\n}\n';
  const done = '\nsay "On."\nexit';
  const cost =
    'global zero = 0\nfunction cost(price = 12 / zero, tip = 0) {\n  say "${price + tip}"\n}\n';
  // How many lines that did not run still count, whether code is left out, the script, and the file it can call.
  const cases: Record<string, readonly [number, boolean, string, string?]> = {
    // Neither crash alone closes what comes after both.
    "two crashes": [
      0,
      true,
      `${ask}if answer == "A" {\n  ${crash}\n} else {\n  ${crash}\n}${done}`,
    ],
    // `So.`, `On.` and the last `exit` count.
    "another way": [
      3,
      true,
      `${ask}let code = askText "Code?"\nif answer == "A" {\n  ${crash}\n} else if ${never} {\n  say "So."\n} else {\n  exit\n}${done}`,
    ],
    "another call passes": [2, false, `${share}let zero = 0\nshare(3)\nshare(zero)${done}`],
    "another call of the function": [
      0,
      true,
      `${share}let zero = 0\nshare(3)\nshare(12 / zero)${done}`,
    ],
    "another way to the next line": [
      0,
      true,
      `${ask}if answer == "A" {\n  say "So."\n} else if 12 / zero > 1 {\n  say "Never."\n}${done}`,
    ],
    "another round passes": [
      2,
      false,
      `let left = 1\nwhile 12 / left > 1 {\n  left -= 1\n}${done}`,
    ],
    "a computed call": [
      0,
      true,
      `let doors = [script("door.tease")]\nlet n = 1\ncall (doors[n])${done}`,
      'say "Never."\nend',
    ],
    "a block that never starts": [
      0,
      true,
      `let zero = 0\ntimer async hidden (12 / zero) s {\n  say "Never."\n}${done}`,
    ],
    "a value never written": [
      0,
      true,
      `${ask}let isOpen = false\nif answer == "A" {\n  isOpen = 12 / zero > 1\n}\nif isOpen {\n  say "Never."\n}${done}`,
    ],
    "a start value": [0, true, `global doors = [1]\nglobal first = doors[1]${done}`],
    // The first call supplies the default that crashes, so the body runs; the second one does not.
    "a default left out": [0, true, `${cost}cost(price: 4)\ncost(tip: 1)${done}`],
    "a body that crashes": [
      0,
      true,
      `global zero = 0\nfunction cost(price = 1) {\n  say "\${price / zero}"\n}\ncost()${done}`,
    ],
    // The way back and the two lines after the call count.
    "a file with another way back": [
      3,
      true,
      `call "door.tease"${done}`,
      `let code = askText "Code?"\nif ${never} {\n  end\n}\nlet zero = 0\n${crash}\nend`,
    ],
  };
  const got: Record<string, unknown> = {};
  const due: Record<string, unknown> = {};
  for (const [name, [open, isLeft, main, called]] of Object.entries(cases)) {
    const path = join(cache, "behind", name.replaceAll(" ", "-"));
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "main.tease"), `${main}\n`);
    if (called !== undefined) writeFileSync(join(path, "door.tease"), `${called}\n`);
    const options = { seconds: 30, steps: 60, seed: 1, patience: 20_000, off: new Set("") };
    const { instructions, lines, contradictions } = await playScript(path, cache, options);
    const { behindCrash = 0 } = instructions;
    got[name] = [lines.reachable - lines.reached, behindCrash > 0, contradictions];
    due[name] = [open, isLeft, 0];
  }
  assert.deepEqual(got, due);
});

test("gets eleven of twelve guesses right by looking before it answers", async () => {
  assert.equal((await play("quiz", 5_000)).percent, 100);
});

test("gives every choice of a form alike, and takes a while where the script counts seconds", async () => {
  assert.equal((await play("weekend-bag", 2_000)).percent, 100);
  assert.equal((await play("station-walk", 500)).percent, 100);
});

test("goes on in a row or a column where a script looks up each sign of an answer", async () => {
  assert.equal((await play("sea-chart", 2_000)).percent, 100);
});

test("knows no row where a script looks up another sign than the one typed", async (t) => {
  const next = t.mock.method(Rows.prototype, "next");
  const learn = t.mock.method(Rows.prototype, "learn");
  const first = "let first = name.substring(0, 1)";
  const plays = {
    // Its own sign, which the first of a name can be too.
    own: [
      ["Xia"],
      first,
      'let at = "4x5".indexOf("x") otherwise 9',
      'say "${first} ${at}", instant',
    ],
    // Another sign that it makes of each first one.
    made: [
      ["01", "12", "02", "11"],
      `${first}.replace("0", "2").replace("1", "3")`,
      'let at = "0123".indexOf(first) otherwise 9',
      'let second = "1234".indexOf(name.substring(1, 2)) otherwise 9',
      'say "${at} ${second}", instant',
    ],
  } as const;
  for (const [name, [known, ...then]] of Object.entries(plays)) {
    const path = join(cache, `${name}.tease`);
    const isKnown = known.map((each) => `name == "${each}"`).join(" or ");
    const lines = ['let name = askText "Who?"', `if ${isKnown} {`, ...then, "}"];
    writeFileSync(path, `for i in 1..10 {\n${lines.join("\n")}\n}\nexit\n`);
    learn.mock.resetCalls();
    const options = { seconds: 30, steps: 500, seed: 1, patience: 20_000, off: new Set("") };
    await playScript(path, cache, options);
    assert.ok(learn.mock.callCount() > 10, name);
    assert.ok(
      next.mock.calls.every(({ result }) => result === null),
      name,
    );
  }
});

type Look = readonly [call: number, place: number, answer: string, at: number, signs: string];

/** Rows of a script that looked up, each by the call at `call`, the sign `at` of an answer to a question. */
function rowsOf(looks: readonly Look[]): Rows {
  const rows = new Rows();
  for (const [call, place, answer, at, signs] of looks) {
    const whole = typed(place, answer);
    const [piece] = workedOut("substring", answer, [at, at + 1], answer[at], whole);
    rows.learn(call, piece?.[1] ?? whole, answer[at]!, signs);
  }
  return rows;
}

const GRID = 4;
const typedIn = (text: string): Act => ({ act: "type", kind: "text", text });

test("takes a text for the signs of a row only where it shows what comes next", () => {
  const comesAfter = (text: string, rows: Rows) =>
    rows.next({ from: null, act: typedIn(text), place: GRID }, GRID, () => 0);
  /** What comes after `first`, once the script looked up the first sign of that and of `second`, and the second in `digits`. */
  const both = (signs: string, first: string, second: string, call = 1, digits = "123") =>
    comesAfter(
      first,
      rowsOf([
        [1, GRID, first, 0, signs],
        [call, GRID, second, 0, signs],
        [3, GRID, first, 1, digits],
        [3, GRID, second, 1, digits],
      ]),
    );
  assert.equal(both("ABCD", "A1", "c2"), "B1");
  // The call may look the same sign up each time, one of the script's own.
  assert.equal(both("ABCD", "A1", "A2"), null);
  assert.equal(both("ABCD", "A1", "a2"), null);
  assert.equal(both("ABCD", "A1", "C2", 2), null);
  assert.equal(both("4x5", "41", "x2"), null);
  assert.equal(both("A.Z", "A1", "Z2"), null);
  // Of a name only the first sign is looked up.
  assert.equal(both("ABCD", "Al", "Bo", 1, ""), null);
  // In a row one sign stands still while another moves on.
  const letters = rowsOf(["A", "B"].map((text) => [1, GRID, text, 0, "ABCD"]));
  assert.equal(comesAfter("A", letters), null);
});

const [RETRY, OTHER, NAME] = [5, 6, 7];
const press: Act = { act: "press", on: "button", button: { at: 0, text: "OK", nth: 1, of: 1 } };
const leave: Act = { act: "again", leaves: true, afterMs: 0 };

/** What comes at `place` after `acts`, a text for an answer at `asked`, once a script looked cells up at three questions. */
function nextIn(acts: readonly (string | Act)[], place = GRID, asked = GRID): string | null {
  const looks: Look[] = [];
  for (const [question, columns, ...cells] of [
    [GRID, "ABC", "A1", "B2"],
    [RETRY, "ABC", "A1", "B2"],
    [OTHER, "AXY", "A1", "X2"],
  ] as const)
    for (const cell of cells)
      looks.push([1, question, cell, 0, columns], [2, question, cell, 1, "123"]);
  // The script takes the last sign, also of an answer that is too long.
  looks.push([2, RETRY, "A13", 2, "123"], [2, RETRY, "A12", 2, "123"]);
  const rows = rowsOf(looks);
  let way: Parameters<Rows["next"]>[0] = { from: null, act: { act: "start" }, place: -1 };
  for (const each of acts)
    way = { from: way, act: typeof each === "string" ? typedIn(each) : each, place: asked };
  return rows.next(way, place, () => 0);
}

test("goes on in the row or the column of the last two answers, up to the last sign", () => {
  assert.equal(nextIn(["B1", "B2"]), "B3");
  assert.equal(nextIn(["a2", press, "B2"]), "C2");
  assert.equal(nextIn(["A2", "A3"]), null);
  assert.ok(["B1", "A2"].includes(nextIn(["C3", "A1"]) ?? ""));
  assert.equal(nextIn(["C3"]), null);
});

test("goes on by the signs of this question, from an answer to another in this session", () => {
  assert.equal(nextIn(["A1", "A2"], RETRY), "A3");
  assert.equal(nextIn(["A1"], OTHER), "X1");
  assert.equal(nextIn(["A1", "A2"], NAME), null);
  assert.equal(nextIn(["A1", "A2"], GRID, NAME), null);
  assert.equal(nextIn(["A1", "A2", "Bo", "A14"], RETRY), "A3");
  assert.equal(nextIn(["Bo", "A14"]), null);
  assert.equal(nextIn(["A1", "A2", leave]), null);
});

test("knows what a small random range and a key built from it leave closed", async () => {
  const { percent, percentOfAll, contradictions } = await play("three-rooms", 300);
  assert.deepEqual([percent, percentOfAll < 100, contradictions], [100, true, 0]);
});

test("plays the same through playOn as wait by wait, over a resumed sound and a stored file", async () => {
  const played = async (name: string, playOn: boolean) => {
    LIMITS.playOn = playOn;
    const { percent, sessions, ends, findings, longestSessionHours } = await play(name, 300);
    return { percent, sessions, ends, findings, longestSessionHours };
  };
  for (const name of ["resumed-tune", "stored-file"]) {
    const through = await played(name, true);
    assert.deepEqual(through, await played(name, false), name);
    assert.deepEqual([through.findings, through.ends > 0], [[], true], name);
  }
  LIMITS.playOn = true;
});

/** Plays `source` as the script `door`, first what the report `from` found, and gives the report. */
async function playChanged(
  source: string,
  steps: number,
  from?: Report,
  off = "",
): Promise<Report> {
  const folder = mkdtempSync(join(cache, "door-"));
  mkdirSync(join(folder, "earlier"));
  if (from !== undefined) writeFileSync(join(folder, "earlier", "door.json"), JSON.stringify(from));
  writeFileSync(join(folder, "door.tease"), source);
  const options = { seconds: 30, steps, seed: 1, patience: 20_000, off: new Set([off]) };
  return playScript(join(folder, "door.tease"), cache, options, [join(folder, "earlier")]);
}

const corner = `let level = askInteger("Choose a level from 1 to 10.")
say "Stand in the corner."
timer level * 4 min
say "You may sit down."
exit
`;
/** What a report found, with whether only an earlier way led there, and what it holds of earlier finds besides. */
const shown = ({ findings, earlier }: Report) => [
  ...findings.map(({ kind, at, seen, earlier: known }) => [kind, at, known === true && seen === 0]),
  ...earlier.map(({ kind, state }) => [kind, state]),
];

test("meets earlier finds again without a search, where lines moved or a question came or went", async () => {
  const pose = 'let pose = askChoice "Stand", "Kneel"\n';
  const first = await playChanged(pose + corner, 1_000);
  assert.deepEqual(first.findings.map(({ kind }) => kind).sort(), ["crash", "crash", "long"]);
  for (const [changed, line] of [
    [pose + corner, 4],
    [`\n\n${pose}${corner}`, 6],
    [corner, 3],
    [`${pose}let light = askChoice "On", "Off"\n${corner}`, 5],
  ] as const)
    assert.deepEqual(
      shown(await playChanged(changed, 0, first)),
      [
        ["crash", `main.tease:${line}`, true],
        ["crash", `main.tease:${line}`, true],
        ["long", null, true],
      ],
      changed,
    );
});

test("says that a mended find is gone, keeps it, and meets it when it is back", async () => {
  const first = await playChanged(corner, 500);
  const mended = await playChanged(corner.replace("level * 4 min", "4 min"), 500, first);
  assert.deepEqual(shown(mended), [
    ["crash", "gone"],
    ["crash", "gone"],
    ["long", "gone"],
  ]);
  assert.equal(shown(await playChanged(corner, 0, mended)).length, 3);
});

/** Takes `minutes` once the player has paused for days. */
const slowBread = (minutes: number): string => `let mixed = getAbsoluteDateTime()
showButton "It has risen"
if getAbsoluteDateTime() - mixed > 2 days {
  timer ${minutes} min
}
exit
`;
const DAY = 24 * 60;

test("calls a session long by the script's time alone, also when it meets that find again", async () => {
  const first = await playChanged(slowBread(DAY + 1), 500);
  assert.deepEqual(
    first.findings.map(({ kind, way, replayed }) => [kind, way.length, way.at(-1), replayed]),
    [["long", 2, 'press "It has risen"', true]],
  );
  assert.equal(first.longestSessionHours, 24.02);
  // The two days of pausing can hide what the script waited.
  assert.deepEqual(shown(await playChanged(slowBread(DAY - 1), 500, first)), [["long", "unsure"]]);
});

test("knows a session of days again by its own way, which goes on once a day has passed", async () => {
  const press = (each: string): string => `showButton "${each}"\n`;
  const bake = (first: readonly string[], last = [press("Eat"), "timer 5 min\n"]): string =>
    [...first.map(press), `timer ${DAY + 1} min\n`, ...last, "exit\n"].join("");
  const from = await playChanged(bake(["Mix", "Knead"]), 500);
  assert.deepEqual(
    from.findings.map(({ kind, way }) => [kind, way.at(-1)]),
    [["long", 'press "Eat"']],
  );
  // As it was, with a question less, one more, and without the one after that day.
  for (const [changed, older] of [
    [bake(["Mix", "Knead"]), "same"],
    [bake(["Knead"]), "like"],
    [bake(["Mix", "Knead", "Prove"]), "like"],
    [bake(["Mix", "Knead"], []), "like"],
  ] as const) {
    const report = await playChanged(changed, 0, from);
    assert.deepEqual(
      [shown(report), inOlder(from.findings[0]!, report)],
      [[["long", null, true]], older],
    );
  }
});

test("counts no session as long for a pause, and tells a long one without a needless pause", async () => {
  const longs = async (minutes: number) => {
    const path = join(cache, `walk-${minutes}.tease`);
    writeFileSync(path, `showButton "Walk"\ntimer ${minutes} min\nexit\n`);
    const options = { seconds: 30, steps: 500, seed: 11, patience: 20_000, off: new Set("") };
    const search = new Search(await loadScript(path, cache), options);
    search.run();
    return [search.long > 0, reportOf(search).findings.map(({ way }) => way)];
  };
  assert.deepEqual(await longs(DAY), [false, []]);
  assert.deepEqual(await longs(DAY + 1), [true, [['press "Walk"']]]);
});

test("counts of a pause what the script waited by itself, and ends where the runtime does", async (t) => {
  t.after(() => (LIMITS.playOn = true));
  const ASK = 'showButton "Pour", timeout: 30 s\n';
  const NEXT = 'showButton "Drink"\n';
  // After 10 s, a pause of so many seconds: the stop, all seconds of the session, and those of the script.
  const rows: [string, number, string, number, number][] = [
    [ASK + NEXT, 19, "ask", 29, 0],
    [ASK + NEXT, 20, "ask", 30, 20],
    [ASK + NEXT, 120, "ask", 130, 20],
    [ASK, 120, "ended", 130, 20],
    [`${ASK}wait 50 s\n`, 120, "ended", 130, 70],
    [`${ASK}wait 200 s\n`, 120, "ended", 230, 220],
    [`${ASK}wait 5 s\n${ASK}wait 10 s\n${NEXT}`, 120, "ask", 130, 65],
    [`${ASK}wait 5 s\n${ASK}`, 40, "ask", 50, 25],
    // Something runs beside the question.
    [`timer async 15 s { exit }\n${NEXT}`, 120, "ended", 130, 0],
    [`timer async 60 s { say "Hot." }\n${ASK}wait 50 s\n${NEXT}`, 120, "ask", 130, 20],
  ];
  for (const [at, [source, seconds, ...expected]] of rows.entries()) {
    const path = join(cache, `tea-${at}.tease`);
    writeFileSync(path, `${source}exit\n`);
    const script = await loadScript(path, cache);
    for (const isPlayOn of [true, false]) {
      LIMITS.playOn = isPlayOn;
      const world = new World(script);
      const pause = (ms: number) => world.do({ do: "think", key: "think", ms });
      pause(10_000);
      const copy = world.fork();
      pause(seconds * 1_000);
      const got = [world.stop.kind, world.sceneMs / 1_000, world.leastScriptMs / 1_000];
      assert.deepEqual(got, expected, `${source}${seconds}`);
      assert.deepEqual([copy.sceneMs, copy.leastScriptMs], [10_000, 0]);
      let until: number | null = 10_000 + seconds * 1_000;
      playOn(
        copy.session,
        ({ foregroundAction, timedWork }) => {
          const own = timedWork.find(({ actionId }) => actionId === foregroundAction?.actionId);
          const nowMs = until ?? (foregroundAction?.kind === "delay" ? own!.deadlineMs : null);
          until = null;
          return nowMs === null ? null : { kind: "observe", nowMs };
        },
        { capturedMedia: new PlayHost().admission },
      );
      assert.deepEqual(world.session.inspectState(), copy.session.inspectState(), source);
      world.do({ do: "again", key: "again", when: { afterMs: 0 } });
      assert.deepEqual([world.sceneMs, world.leastScriptMs], [0, 0]);
    }
  }
});

const door = `function key(most): integer {
  return randomInteger(1..=most)
}
let go = askChoice "Open", "Leave"
let die = randomInteger(1..=6)
if go == "Leave" {
  let code = askInteger("The code?")
  say "\${code}"
}
if go == "Open" and die == 6 {
  timer (0 - die) * 1 s
}
let bonus = randomInteger(1..=100)
let next = askChoice "On", "Off"
say "\${bonus} \${next}"
exit
`;

test("lists a stop that is the engine's or the compiler's own fault as ours, also when met again", async () => {
  const folder = mkdtempSync(join(cache, "ours-"));
  const path = join(folder, "greeting.tease");
  const source = `speaker dom {
  displayName: "Dom"
}
let go = askChoice "Open", "Leave"
if go == "Open" {
  say as dom "Come in."
}
exit
`;
  writeFileSync(path, source);
  const script = await loadScript(path, cache);
  const { build } = script;
  // The program names a speaker the script does not have, as a wrong compiler would make it.
  const wrong: typeof build = {
    ...build,
    program: (rt) =>
      build.program({
        ...rt,
        say: (constant, ...rest) => rt.say({ ...constant, speaker: "go" }, ...rest),
      }),
  };
  const played = (steps: number, reports: readonly string[]): Report => {
    const search = new Search(
      { ...script, build: wrong },
      {
        seconds: 30,
        steps,
        seed: 1,
        patience: 20_000,
        off: new Set(),
        earlier: readEarlier(reports, script.name, script.wording),
      },
    );
    search.run();
    return reportOf(search);
  };
  const first = played(50, []);
  const found = ({ findings }: Report) =>
    findings.map(({ kind, code: said, at, replayed, earlier }) => [
      kind,
      said,
      at,
      replayed,
      earlier,
    ]);
  assert.deepEqual(found(first), [["ours", "TSR023", "main.tease:6", true, false]]);
  writeFileSync(join(folder, "greeting.json"), JSON.stringify(first));
  assert.deepEqual(found(played(0, [folder])), [["ours", "TSR023", "main.tease:6", true, true]]);
});

test("never calls a find gone while an answer or a draw it does not know can still lead there", async () => {
  const first = await playChanged(door, 2_000);
  assert.deepEqual(shown(first), [["crash", "main.tease:11", false]]);
  const locked = (value: string) =>
    door.replace(/  (timer .*)/u, `  let guess = ${value}\n  if guess == 42 {\n    $1\n  }`);
  /** The script with the line `from` moved before the branch that crashes, which asks for 42 there too. */
  const moved = (from: RegExp, name: string) =>
    door
      .replace(from, "")
      .replace('if go == "Open"', `${from.exec(door)![1]}\nif ${name} == 42 and go == "Open"`);
  for (const changed of [
    locked('askInteger("The code?")'),
    locked("randomInteger(1..=100)"),
    locked("key(100)"),
    // The same line runs before without a crash, and a reworded line stands further on.
    door.replace(
      /  (timer .*)/u,
      `  for turn in 0..=1 {\n    let size = turn * (0 - die)\n    timer size * 1 s\n    let guess = key(100)\n  }`,
    ),
    moved(/(let bonus .*)\n/u, "bonus"),
    moved(/if go == "Leave" \{\n  (let code .*)\n.*\n\}\n/u, "code"),
  ]) {
    // A guess may be right, and then a crash shows, which can be told from the find where the line reads differently now.
    const later = await playChanged(changed, 0, first);
    assert.notEqual(shown(later).length, 0, changed);
    assert.ok(!shown(later).flat().includes("gone"), changed);
  }
});

test("gives the last answer again where a script now asks for it more often", async () => {
  const pin = (times: number, wait = "(0 - pin) * 1 s") => `let pin = 0
repeat ${times} {
  pin = askInteger("Enter 7.")
  if pin != 7 {
    exit
  }
}
timer ${wait}
exit
`;
  const first = await playChanged(pin(1), 500);
  assert.deepEqual(shown(await playChanged(pin(3), 0, first)), [["crash", "main.tease:8", true]]);
  assert.deepEqual(shown(await playChanged(pin(50), 0, first)), [["crash", "unsure"]]);
  assert.deepEqual(shown(await playChanged(pin(3, "1 s"), 0, first)), [["crash", "gone"]]);
});

test("calls a mended find gone though the script goes on, but not for a round that comes again", async () => {
  const menu = `while true {
  let go = askChoice "Open", "Leave"
  if go == "Leave" {
    exit
  }
  let size = randomInteger(0..=1)
  timer (0 - size) * 1 s
}
`;
  const again = /^its last answer is asked for again and again/u;
  const [passed, deleted] = [
    /^the way was played to its end, and by the plan/u,
    /^its line is no/u,
  ];
  for (const [script, answers] of [
    [door, ["gone", passed]],
    [menu, ["unsure", again]],
  ] as const) {
    const first = await playChanged(script, 2_000);
    assert.equal(first.findings.length, 1);
    for (const [index, line] of ["timer 1 s", "// No timer."].entries()) {
      const mended = script
        .replace(/timer .*/u, line)
        .replace("let bonus", "let extra = randomInteger(1..=9)\nlet bonus");
      const later = await playChanged(mended, 0, first);
      const [state, why] = index === 0 ? answers : (["gone", deleted] as const);
      assert.deepEqual(shown(later), [["crash", state]], mended);
      assert.match(later.earlier[0]!.why, why);
    }
  }
  // The words of a wait can read the clock too: here a later round of the same answer leads to it.
  const rate = (limit: number): string => `let limit = ${limit}
while true {
  let go = askChoice "Open", "Leave"
  if go == "Leave" { exit }
  timer 1 s "Rate: \${10 / (limit - getTime().second)}"
}
`;
  const first = await playChanged(rate(0), 1);
  assert.deepEqual(shown(await playChanged(rate(12), 0, first)), [["crash", "main.tease:5", true]]);
  assert.deepEqual(shown(await playChanged(rate(75), 0, first)), [["crash", "unsure"]]);
  const guarded = door.replace(/  (timer .*)/u, "  if die < 6 {\n    $1\n  }");
  const gone = await playChanged(guarded, 0, await playChanged(door, 2_000));
  assert.deepEqual(shown(gone), [["crash", "gone"]]);
});

test("gives an earlier way its luck back, also where the script draws more than it did", async () => {
  const script = (more: string) => `${more}let go = askChoice "Go on", "Leave"
${more}let dice = randomInteger(1..=1000)
if dice == 1000 {
  timer (0 - dice) * 1 s
}
exit
`;
  const first = await playChanged(script(""), 500);
  assert.deepEqual(shown(first), [["crash", "main.tease:4", false]]);
  const drawn = script("let other = randomInteger(1..=50)\n").replace("let other", "let another");
  assert.deepEqual(shown(await playChanged(drawn, 0, first)), [["crash", "main.tease:6", true]]);
});

test("keeps an earlier way's luck where a question among its draws comes or goes", async () => {
  const script = (first: string, last = "") => `let one = randomInteger(1..=6)
${first}let two = randomInteger(1..=6)
let go = askChoice "Go on", "Leave"
${last}let three = randomInteger(1..=6)
if one + two + three == 18 {
  timer (0 - three) * 1 s
}
exit
`;
  const asks = `let ready = askChoice "Ready", "Not yet"\n`;
  const found = (at: number) => [["crash", `main.tease:${at}`, true]];
  const long = await playChanged(script(asks), 6_000);
  assert.deepEqual(shown(long), [["crash", "main.tease:7", false]]);
  assert.deepEqual(shown(await playChanged(script(""), 0, long)), found(6));
  const short = await playChanged(script(""), 0, long);
  assert.deepEqual(shown(await playChanged(script(asks), 0, short)), found(7));
  assert.deepEqual(shown(await playChanged(script("", asks), 0, short)), found(7));
});

test("is unsure of a find whose way now needs an answer it does not know", async () => {
  const first = await playChanged(corner, 500);
  const locked = `let code = askInteger("The code?")
if code * code != 1369 {
  exit
}
${corner}`;
  const reworded = corner.replace("level from", "level, from").replace("level * 4 min", "4 min");
  for (const changed of [locked, reworded])
    assert.deepEqual(shown(await playChanged(changed, 0, first)), [
      ["crash", "unsure"],
      ["crash", "unsure"],
      ["long", "unsure"],
    ]);
});

test("finds the one answer that makes a divisor zero or a list empty, for each call of a function", async () => {
  const { findings, risks } = await play("birthday-cake", 6_000);
  assert.deepEqual(
    findings.map(({ code, at, calledAt, replayed }) => [code, at, calledAt, replayed]).sort(),
    [
      ["TSR018", "main.tease:15", undefined, true],
      ["TSR036", "main.tease:2", "main.tease:6", true],
      ["TSR036", "main.tease:2", "main.tease:8", true],
      ["TSR036", "main.tease:8", undefined, true],
    ],
  );
  // The division by 4 can crash with no value, and so is no place to count.
  assert.deepEqual(
    [risks.places, risks.crashed, risks.tried, risks.never],
    [4, 3, [], ["main.tease:17: a division by zero"]],
  );
});

test("counts a loop or a recursion that crashes as one find, and many calls as five", async () => {
  const share = "function share(parts: number): number {\n  return 100 / parts\n}\n";
  const loop = `${share}function down(left: number): number {
  if left < -2 {
    return 0
  }
  return down(left - 1) + 100 / left
}
let n = askInteger("How many?")
if n > 20 {
  exit
}
for i in 0..5 {
  say "\${share(i - n)}"
}
say "\${down(n)}"
exit
`;
  const calls = [1, 2, 3, 4, 5, 6].map((n) => `if n == ${n} {\n  say "\${share(n - ${n})}"\n}\n`);
  const many = `${share}let n = askInteger("Which?")\n${calls.join("")}exit\n`;
  for (const [source, count] of [
    [loop, 2],
    [many, 5],
  ] as const) {
    const { findings } = await playChanged(source, 2_000);
    assert.deepEqual([findings.length, findings.every(({ replayed }) => replayed)], [count, true]);
  }
});

test("counts each place that a value can break, and none that the plan shows safe", async () => {
  const source = (lines: string) => `let n = askInteger("How many?")
let longest = 6
let top = 6
if hashText("\${n}") == "never" {
  longest = 2
  top = 2.5
}
let cards = ["ace", "king"]
let steady = ["yes", "no"]
let prices: dict[string, number] = dict{ "tea": 2 }
${lines}
exit
`;
  for (const [line, count] of [
    // The function takes an element from the list by another name.
    ['function drop(items) {\n  items.removeFirst()\n}\ndrop(cards)\nsay "${cards.first}"', 2],
    ['say "${cards.removeAt(0)}"', 1],
    ['say "${"abc".substring(n)}"', 1],
    ['prices.remove("tea")', 1],
    ['cards.remove("ace")', 0],
    // What is only tested goes on where nothing is there, also before a key that waits; a use of it stops, as the last.
    [
      'function later(key) {\n  wait 1 ms\n  return key\n}\nif prices["milk"] == 2 or cards[n] != "ace" { say "a" }\nif prices[cards[n]] is number { say "b" }\nif [cards][n][later(5)] == "ace" or 3 == prices[later("milk")] { say "c" }\nswitch cards[n] {\n  case "ace" { say "d" }\n  default { say "e" }\n}\nsay "${prices["milk"]}"',
      1,
    ],
    ['if prices["milk"] > 2 { say "a" }', 1],
    ['if cards[n].length == 3 or prices["old " + cards[n]] == 2 { say "a" }', 1],
    ["wait (4..longest) s", 1],
    ['say "${randomInteger(1..=top)}"', 1],
    ["wait (4..9) s", 0],
    ['say "${steady.first} ${steady[1]} ${prices["tea"]} ${randomInteger(1..=6)} ${100 / 4}"', 0],
  ] as const)
    assert.equal((await playChanged(source(line), 60)).risks.places, count, line);
});

test("knows a crash's call again, and takes no other call for it", async () => {
  const party = (first: string, second: string) => `function share(parts: number): number {
  return 100 / parts
}
let guests = askInteger("How many guests?")
say "${first}"
let helpers = askInteger("How many helpers?")
say "${second}"
exit
`;
  const [guests, mended] = ["${share(guests - 31)}", "${share(max(guests - 31, 1))}"];
  const both = await playChanged(party(guests, "${share(helpers - 58)}"), 3_000);
  const calls = ({ findings }: Report) =>
    findings.map(({ calledAt, earlier, behind }) => [calledAt, earlier, behind]).sort();
  assert.deepEqual(calls(both), [
    ["main.tease:5", false, 0],
    ["main.tease:7", false, 0],
  ]);
  const later = await playChanged(party(mended, "${share(helpers - 58)}"), 0, both);
  assert.deepEqual(calls(later), [["main.tease:7", true, 0]]);
  assert.deepEqual(
    later.earlier.map(({ calledAt }) => calledAt),
    ["main.tease:5"],
  );
  // Of a call that was reworded nothing says that it is the same one.
  const reworded = await playChanged(party("So ${share(guests - 31)}", "Bye"), 0, both);
  assert.deepEqual(calls(reworded), [["main.tease:5", false, 0]]);
  const past = reworded.earlier.find(({ calledAt }) => calledAt === "main.tease:5");
  assert.equal(past!.state, "unsure");
  // One that takes its place is not.
  const other = await playChanged(party("Bye", "${share(helpers)}"), 1_000, both);
  assert.deepEqual(calls(other), [["main.tease:7", false, 0]]);
});

/** What a play was, without what a watch found and what the machine's speed gives. */
const played = ({
  watches: _watches,
  kinds: _kinds,
  names: _names,
  answers: _answers,
  outcomes: _outcomes,
  ...report
}: Report) => ({
  ...report,
  findings: report.findings.filter(({ kind }) => kind !== "save"),
  earlier: report.earlier.filter(({ kind }) => kind !== "save"),
  seconds: 0,
  loadMs: 0,
  stepsPerSecond: 0,
  lastNews: report.lastNews.step,
  replayed: { ...report.replayed, shown: 0, seconds: 0 },
  curve: report.curve.map(({ step, covered }) => [step, covered]),
});

test("plays the same with a watch on as off, finds nothing in a right save, and says which looked", async () => {
  for (const name of ["full-house", "resumed-tune", "stored-file"]) {
    const [on, off] = [await play(name, 300), await play(name, 300, "save")];
    assert.deepEqual(played(on), played(off), name);
    const names = [on, off].map(({ watches }) => watches.map((each) => each.name));
    assert.deepEqual(names, [
      ["save", "kinds", "values", "names"],
      ["kinds", "values", "names"],
    ]);
    assert.ok(on.watches[0]!.looks > 0, name);
    assert.ok(!on.findings.some(({ kind }) => kind === "save" || kind === "value"), name);
    if (name !== "full-house") continue;
    const [noKinds, noValues, noNames] = [
      await play(name, 300, "kinds"),
      await play(name, 300, "values"),
      await play(name, 300, "names"),
    ];
    for (const other of [noKinds, noValues, noNames]) assert.deepEqual(played(on), played(other));
    assert.deepEqual([on.names === undefined, noNames.names === undefined], [false, true]);
    assert.ok(on.watches[1]!.looks > 0 && on.watches[1]!.places!.filled > 0);
    assert.match(textOf(on), /The watch on kinds does not see: /u);
    assert.doesNotMatch(textOf(noKinds), /watch on kinds/u);
  }
});

test("reports each thing an engine forgets to save or refuses to read, and plays its way again", async () => {
  const lamp = (more = "") => `let first = askChoice "On", "Off"
${more}let second = askChoice "Up", "Down"
say "\${first} \${second}"
exit
`;
  /** Both only where the script asks "Up" or "Down". */
  const forgets = function (this: GeneratedRuntimeSession): string {
    const save = exportSave.call(this);
    if (!save.includes('"Up"')) return save;
    const { code, state } = JSON.parse(save);
    return writeSave(code, { ...state, lastSettlement: null, nextActionId: 1 });
  };
  const refuses = function (this: GeneratedRuntimeSession): string {
    const save = exportSave.call(this);
    return save.includes('"Up"') ? `${save} ` : save;
  };
  const saves = ({ findings, earlier }: Report) => [
    ...findings.flatMap(({ kind, part, way, replayed, earlier: known }) =>
      kind === "save" ? [[part!.replace(/:.*/u, ""), way.length, replayed, known]] : [],
    ),
    ...earlier.flatMap(({ kind, state }) => (kind === "save" ? [state] : [])),
  ];
  for (const [engine, parts] of [
    [forgets, ["The save loses state.lastSettlement", "The save loses state.nextActionId"]],
    [refuses, ["The engine refuses the save it wrote"]],
  ] as const) {
    const found = (known: boolean) => parts.map((part) => [part, 1, true, known]);
    GeneratedRuntimeSession.prototype.exportSave = engine;
    const first = await playChanged(lamp(), 200);
    assert.deepEqual(saves(first).sort(), found(false));
    assert.deepEqual(saves(await playChanged(lamp(), 0, first)).sort(), found(true));
    // A question before the wait that showed it: the way says nothing any more.
    const asks = lamp('let between = askChoice "Left", "Right"\n');
    const unsure = parts.map(() => "unsure");
    assert.deepEqual(saves(await playChanged(asks, 0, first)), unsure);
    const [on, off] = [
      await playChanged(lamp(), 40, first),
      await playChanged(lamp(), 40, first, "save"),
    ];
    assert.deepEqual(played(on), played(off));
    assert.deepEqual(saves(off), unsure);
    GeneratedRuntimeSession.prototype.exportSave = exportSave;
    assert.deepEqual(
      saves(await playChanged(lamp(), 0, first)),
      parts.map(() => "gone"),
    );
    const draws = lamp("let dice = randomInteger(1..=6)\n");
    assert.deepEqual(saves(await playChanged(draws, 0, first)), unsure);
  }
});

test("finds a mistake in the data of an enum's entry where no play comes", async () => {
  // (no whole number has the square 2; the compiler does not work the data out)
  const ask = (data: string, use: string) =>
    playedIn(`enum E { a { n: 1 }, bad { n: ${data} }, last { n: [3][4] } }
let x = askInteger("A number?")
if x * x == 2 { let n = ${use} }
exit`);
  const { script, report } = await ask("[1, 2][5]", "E.bad.n");
  const bad = { entry: "E.bad", at: "main.tease:1:38", code: "TSR025" };
  const last = { entry: "E.last", at: "main.tease:1:58", code: "TSR025" };
  const told = ({ enums }: typeof report) =>
    enums?.map(({ entry, at, code }) => ({ entry, at, code }));
  assert.deepEqual([report.findings, told(report)], [[], [bad]]);
  assert.match(textOf(report), /FOUND enum TSR025 at main\.tease:1:38, .* uses E\.bad: Cannot/u);
  const copy = "E.toObject(/* e.g. all of it */)";
  assert.deepEqual(told((await ask("[1, 2][5]", copy)).report), [bad, last]);
  assert.equal((await ask("[1, 2][1]", "E.bad.n")).report.enums, undefined);
  // Never silent: a program that gives the data in no way GOD knows is an error of GOD's own.
  assert.throws(() => entryFaults(script.plan, ["E.bad"], null), /GOD cannot check/u);
});
