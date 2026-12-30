import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";

import type { Act, Drawn } from "../../autoplayer/acts.js";
import { inOlder } from "../../autoplayer/both-sets.js";
import { readEarlier } from "../../autoplayer/earlier.js";
import { loadScript, type Script } from "../../autoplayer/engine.js";
import { type Report, reportOf } from "../../autoplayer/report.js";
import { Search } from "../../autoplayer/search.js";
import { GeneratedRuntimeSession } from "../../src/runtime/chain/session.js";
import { writeSave } from "../../src/runtime/snapshot/save-envelope.js";
import { told } from "../../autoplayer/ways.js";
import { LIMITS, World } from "../../autoplayer/world.js";
import { wrongWays } from "../helpers/autoplayer/ways.js";

// Each script leads a way that is shortened, or played again in a changed script, to another question or another draw
// than the one it was found with (#9256).

const root = mkdtempSync(join(tmpdir(), "autoplayer-ways-"));
after(() => rmSync(root, { recursive: true }));

const { exportSave } = GeneratedRuntimeSession.prototype;
afterEach(() => {
  GeneratedRuntimeSession.prototype.exportSave = exportSave;
});

/** Makes the engine forget something in each save that holds 424242. */
function breakSaves(): void {
  GeneratedRuntimeSession.prototype.exportSave = function (): string {
    const save = exportSave.call(this);
    if (!save.includes("424242")) return save;
    const { code, state } = JSON.parse(save);
    return writeSave(code, { ...state, nextActionId: 1 });
  };
}

/** Plays `lines`, first what the report `from` found; gives the script, the report and what is wrong with its ways. */
async function played(
  lines: readonly string[] | Readonly<Record<string, readonly string[]>>,
  steps: number,
  { from, seed = 1 }: { from?: Report; seed?: number } = {},
): Promise<{ script: Script; report: Report; wrong: string[] }> {
  const folder = mkdtempSync(join(root, "play-"));
  const file = join(folder, Array.isArray(lines) ? "main.tease" : "main");
  if (Array.isArray(lines)) writeFileSync(file, `${lines.join("\n")}\n`);
  else {
    mkdirSync(file);
    for (const [name, some] of Object.entries(lines))
      writeFileSync(join(file, name), `${some.join("\n")}\n`);
  }
  const script = await loadScript(file, join(root, "cache"));
  if (from !== undefined) writeFileSync(join(folder, `${script.name}.json`), JSON.stringify(from));
  const search = new Search(script, {
    seconds: 30,
    steps,
    seed,
    patience: 20_000,
    off: new Set(),
    earlier: readEarlier([folder], script.name, script.wording),
  });
  search.run();
  const report = reportOf(search);
  return { script, report, wrong: wrongWays(report, script) };
}

const ASK = 'let answer = askChoice "A", "B"';
const CRASH = ["let guests = 0", 'say "${10 / guests}"', "exit"];
const LOST = ["n = 424242", "wait 1 s", "n = 1"];

test("tells a shortened way as the questions it now meets name its answers", async () => {
  const cases: Readonly<Record<string, readonly string[]>> = {
    "another question": [ASK, 'if answer == "A" {', '  let other = askChoice "C", "D"', "}"],
    "a form with other fields": [
      'let first = askForm "One", fields: { shy: false, age: 5 }',
      "if first.shy {",
      '  let second = askForm "Two", fields: { tall: false, age: 5 }',
      "}",
    ],
    "another draw": [
      ASK,
      'if answer == "A" {',
      '  let other = askChoice "C", "D"',
      "  let long = randomInteger(10..=20)",
      "} else {",
      "  let short = randomInteger(1..=6)",
      "}",
    ],
    // What a script compares the hour with, and one more, are tried: 24 is no hour.
    "an hour that never comes": [
      'let times: integer = load("times", default: 0)',
      'save times + 1 as "times"',
      "if getDateTime().hour == 23 {",
      '  say "Late"',
      "}",
      "if times == 0 {",
      `  ${ASK}`,
      "  exit",
      "}",
    ],
    // A return is a minute later than the script's own times, and here only that minute crashes.
    "a return at one minute": [
      'let times: integer = load("times", default: 0)',
      'save times + 1 as "times"',
      "if times == 0 or getDateTime().minute != 1 {",
      "  exit",
      "}",
    ],
  };
  for (const [name, lines] of Object.entries(cases))
    for (const seed of [1, 2, 3, 4, 5]) {
      const { report, wrong } = await played([...lines, ...CRASH], 30, { seed });
      const found = report.findings.map(({ kind, replayed }) => [kind, replayed]);
      assert.deepEqual([found, wrong], [[["crash", true]], []], `${name}, seed ${seed}`);
    }
});

test("names the line where the way it tells shows a lost save, of the several that show it", async () => {
  breakSaves();
  const inside = [ASK, 'if answer == "A" {', '  let other = askChoice "C", "D"', ...LOST, "}"];
  for (const seed of [1, 2, 3, 4, 5]) {
    const lines = ["let n = 1", ...inside, ...LOST, "exit"];
    const { report, wrong } = await played(lines, 30, { seed });
    const found = report.findings.map(({ at, way, replayed }) => [at, way.length, replayed]);
    // "A", then "C" cannot be shortened: either answer alone leads to the second question.
    const at = found[0]?.[1] === 2 ? ["main.tease:6", 2, true] : ["main.tease:10", 1, true];
    assert.deepEqual([found, wrong], [[at], []], `seed ${seed}`);
  }
});

test("tells every visit of the way to a session of days", async () => {
  const lines = [
    'let times: integer = load("times", default: 0)',
    'save times + 1 as "times"',
    "if times == 0 {",
    '  showButton "Open"',
    "  exit",
    "}",
    "wait 25 h",
    "exit",
  ];
  const { report, wrong } = await played(lines, 20);
  const found = report.findings.map(({ kind, way }) => [kind, ...way]);
  assert.deepEqual([found, wrong], [[["long", 'press "Open"', "play again 1 minute later"]], []]);
});

test("tells an earlier find's way as the changed script plays it, up to where the find shows", async () => {
  breakSaves();
  const form = (field: string) => `let shape = askForm "One", fields: { ${field}: false, age: 5 }`;
  const both = (first: string, second: string) => [
    `let shape = askForm "One", fields: { ${first}: false, ${second}: false }`,
    "if not shape.shy or not shape.tall {",
    "  exit",
    "}",
  ];
  const die = (range: string) => `let die = randomInteger(${range})`;
  const cases: Readonly<Record<string, readonly [before: string[], now: string[]]>> = {
    "crash, a button": [
      ['showButton "Old"', ...CRASH],
      ['showButton "New"', ...CRASH],
    ],
    "crash, a form": [
      [form("shy"), ...CRASH],
      [form("tall"), ...CRASH],
    ],
    "crash, a form in another order": [
      [...both("shy", "tall"), ...CRASH],
      [...both("tall", "shy"), ...CRASH],
    ],
    "save, a choice": [
      ["let n = 1", ASK, ...LOST],
      ["let n = 1", 'let answer = askChoice "C", "D"', ...LOST],
    ],
    "save, a die": [
      ["let n = 1", ASK, ...LOST, die("10..=20")],
      ["let n = 1", ASK, ...LOST, die("1..=6")],
    ],
    "save, now before a question": [
      ["let n = 1", ASK, 'let other = askChoice "C", "D"', ...LOST],
      ["let n = 1", ASK, ...LOST, 'let other = askChoice "C", "D"'],
    ],
    "save, now before another question": [
      ["let n = 1", ASK, 'let other = askChoice "C", "D"', ...LOST],
      ["let n = 1", ASK, ...LOST, 'let other = askText "Name?"'],
    ],
  };
  for (const [name, [before, now]] of Object.entries(cases)) {
    const { report: from } = await played([...before, "exit"], 30);
    const { report, wrong } = await played([...now, "exit"], 0, { from });
    const found = report.findings.map(({ kind, way, replayed, earlier }) => [
      kind,
      way.length,
      replayed,
      earlier,
    ]);
    assert.deepEqual([found, wrong], [[[name.split(",")[0], 1, true, true]], []], name);
    assert.deepEqual(report.earlier, [], name);
  }
});

test("tells the way to a place of several kinds by the names its questions have now", async () => {
  breakSaves();
  // The way of a lost save goes on past the button, and what it meets there has no way of its own.
  const lines = (button: string, more: readonly string[]) => [
    `showButton "${button}"`,
    ASK,
    'if answer == "B" {',
    "  exit",
    "}",
    'let parts = fromJson("[1, 2.5, \\"a\\"]", default: [])',
    "for part in parts { say toJson(part) }",
    ...more,
  ];
  for (const more of [CRASH, ["let n = 1", ...LOST, "exit"]]) {
    const { report: from } = await played(lines("Old", more), 30);
    const { report } = await played(lines("New", more), 40, { from });
    const ways = report.kinds.flatMap(({ seen }) => seen.flatMap(({ way }) => way ?? []));
    assert.deepEqual(new Set(ways), new Set(['press "New"', 'choose "A"']), more.join("\n"));
    assert.equal(ways.length % 2, 0);
  }
});

test("calls no find gone where a question of its way no longer takes the answer", async () => {
  const button = (caption: string, guests: number) => [
    `let caption = "${caption}"`,
    'showButton "${caption}"',
    `let guests = ${guests}`,
    'say "${10 / guests}"',
    "exit",
  ];
  const form = (shy: string) => [
    `let shy = ${shy}`,
    'let shape = askForm "One", fields: { shy: shy }',
    'if toJson(shape.shy) == "true" {',
    ...CRASH,
    "}",
    "exit",
  ];
  const chosen = (first: string, second: string, guests: number) => [
    `let first = "${first}"`,
    `let second = "${second}"`,
    'let answer = askChoice "${first}", "${second}"',
    'if answer == "A" {',
    `  let guests = ${guests}`,
    '  say "${10 / guests}"',
    "}",
    "exit",
  ];
  const rounds = (count: number) => [
    `for turn in 1..=${count} {`,
    '  let caption = "Enter"',
    '  let other = "Leave"',
    "  if turn == 2 {",
    '    caption = "Leave"',
    '    other = "Continue"',
    "  }",
    '  let answer = askChoice "${caption}", "${other}"',
    '  if answer == "Leave" {',
    "    exit",
    "  }",
    "}",
    ...CRASH,
  ];
  const more = rounds(2);
  for (const [before, now, states] of [
    [button("Old", 0), button("New", 1), ["unsure"]],
    [button("Old", 0), button("Old", 1), ["gone"]],
    [form("false"), form("5"), ["unsure"]],
    // The same answer at another place, and none of that name.
    [chosen("A", "B", 0), chosen("B", "A", 1), ["gone"]],
    [chosen("A", "B", 0), chosen("C", "B", 1), ["unsure"]],
    [rounds(1), more, ["unsure"]],
  ] as const) {
    const { report: from } = await played(before, 30);
    const { script, report, wrong } = await played(now, 0, { from });
    assert.deepEqual([report.findings, wrong], [[], []]);
    assert.deepEqual([...new Set(report.earlier.map(({ state }) => state))], states);
    // The checker sees it too.
    const gone = report.earlier.map((past) => ({ ...past, state: "gone" as const }));
    const seen = wrongWays({ ...report, earlier: gone }, script);
    // It ends where the way does, so it cannot tell of a round more.
    if (now !== more) assert.equal(seen.length > 0, states[0] === "unsure", seen.join("\n"));
  }
});

test("calls no find gone where its way came back at another moment", async () => {
  const visits = (hours: number, guests = 0) => [
    'let times: integer = load("times", default: 0)',
    'save times + 1 as "times"',
    "let now = getDateTime()",
    "if now.hour == 23 and now.minute == 1 and times == 1 {",
    `  let guests = ${guests}`,
    '  say "${10 / guests}"',
    "}",
    `wait ${hours} h`,
    "exit",
  ];
  const { report: from } = await played(visits(11), 120, { seed: 15 });
  assert.deepEqual(from.findings[0]!.way, ["play again at 2026-10-02T23:01:00.000Z"]);
  for (const [hours, guests, found, states] of [
    [11, 0, 1, []],
    [11, 1, 0, ["gone"]],
    // The moment is still to come when the visit before it is shorter, and has passed when it is longer.
    [10, 0, 1, []],
    [10, 1, 0, ["gone"]],
    [12, 0, 0, ["unsure"]],
  ] as const) {
    const { script, report, wrong } = await played(visits(hours, guests), 0, { from });
    const past = report.earlier.map(({ state }) => state);
    assert.deepEqual([report.findings.length, past, wrong], [found, states, []], `${hours} h`);
    const earlier = report.earlier.map((each) => ({ ...each, state: "gone" as const }));
    const seen = wrongWays({ ...report, findings: [], earlier }, script);
    assert.equal(seen.length, states[0] === "unsure" ? 1 : 0, seen.join("\n"));
  }
});

test("knows an answer and a card again where they moved, and takes no look-alike for them", async () => {
  const list = (name: string, each: readonly (readonly [value: string, text: string])[]) =>
    `let ${name} = [${each.map(([value, text]) => `{ value: "${value}", text: "${text}" }`).join(", ")}]`;
  const doors = (...each: (readonly [string, string])[]) => [
    list("doors", each),
    "let door = askChoice doors",
  ];
  const buttons = (...each: (readonly [string, string])[]) => [
    'let pressed = ""',
    ...each.flatMap(([value, text]) => [
      `let ${value} = "${text}"`,
      `showPermanentButton "\${${value}}" {`,
      `  pressed = "${value}"`,
      "}",
    ]),
    'showButton "Go"',
  ];
  const levels = (...each: (readonly [string, string])[]) => [
    list("levels", each),
    'let form = askForm "One", fields: { level: { options: levels }, tall: false }',
  ];
  const toys = (names: string) => [
    `let names = [${names}]`,
    'let picks = askBooleans "Which?", texts: names, prefill: [false, false]',
    'let toy = ""',
    "if picks[0] and not picks[1] {",
    "  toy = names[0]",
    "}",
    "if picks[1] and not picks[0] {",
    "  toy = names[1]",
    "}",
  ];
  const start = (ready: boolean) => [
    `let start = ${ready}`,
    'let form = askForm "One", fields: { ready: { value: start } }',
  ];
  const cards = (names: string) => [`let cards = [${names}]`, "cards.shuffle()"];
  const rolls = (count: number) => [
    "let last = 0",
    `for turn in 1..=${count} {`,
    "  last = randomInteger(1..=6)",
    "}",
  ];
  /** Two on one line, of which play takes one. */
  const either = (left: boolean) => [
    `let left = ${left}`,
    "let sure = false",
    'if left { sure = askBoolean("By train?") } else { sure = askBoolean("By bus?") }',
  ];
  const sent = (caption: string) => [
    `let caption = "${caption}"`,
    'let form = askForm "One", fields: { ready: false }, submit: caption',
  ];
  const called = [
    "function sure: boolean {",
    '  return askBoolean("Sure?")',
    "}",
    "let far = sure()",
  ];
  const [shut, open, twin] = [
    ["win", "Shut"],
    ["lose", "Open"],
    ["win", "Open"],
  ] as const;
  for (const [name, before, now, crashes, state] of [
    ["a choice that moved", doors(shut, open), doors(open, shut), 'door == "lose"', "gone"],
    ["the second of two", doors(twin, open), doors(twin, open), 'door == "lose"', "gone"],
    ["a second one now", doors(shut, open), doors(twin, shut, open), 'door == "lose"', "unsure"],
    ["two that changed places", doors(twin, open), doors(open, twin), 'door == "lose"', "unsure"],
    [
      "the second of two buttons",
      buttons(twin, open),
      buttons(twin, open),
      'pressed == "lose"',
      "gone",
    ],
    ["a button that moved", buttons(shut, open), buttons(open, shut), 'pressed == "lose"', "gone"],
    [
      "a second button now",
      buttons(shut, open),
      buttons(twin, open),
      'pressed == "lose"',
      "unsure",
    ],
    ["a state that moved", levels(shut, open), levels(open, shut), 'form.level == "lose"', "gone"],
    [
      "a state renamed",
      levels(shut, open),
      levels(shut, ["lose", "Ajar"]),
      'form.level == "lose"',
      "unsure",
    ],
    ["a toggle that moved", toys('"Rope", "Gag"'), toys('"Gag", "Rope"'), 'toy == "Gag"', "gone"],
    ["a form sent as it stands", start(true), start(false), "form.ready", "unsure"],
    [
      "cards in another order",
      cards('"A", "B", "C"'),
      cards('"B", "A", "C"'),
      'cards[0] == "B"',
      "gone",
    ],
    ["a card renamed", cards('"A", "B", "C"'), cards('"A", "D", "C"'), 'cards[0] == "B"', "unsure"],
    ["one roll less", rolls(2), rolls(1), "last == 5", "unsure"],
    [
      "one roll less before a question",
      [...rolls(2), ASK],
      [...rolls(1), ASK],
      "last == 5",
      "unsure",
    ],
    ["a question of a call that moved", called, ['say "Hi"', ...called], "far", "gone"],
    ["another question of its line", either(true), either(false), "sure", "unsure"],
    ["the button that sends a form", sent("Next"), sent("Stop"), "form.ready", "unsure"],
  ] as const) {
    const lines = (ask: readonly string[], guests: number) => [
      ...ask,
      `if ${crashes} {`,
      `  let guests = ${guests}`,
      '  say "${10 / guests}"',
      "}",
      "exit",
    ];
    // With this seed the form that is sent as it stands is not changed and changed back.
    const { report: from, wrong } = await played(lines(before, 0), 60);
    assert.deepEqual([from.findings.map(({ replayed }) => replayed), wrong], [[true], []], name);
    const still = await played(lines(now, 0), 0, { from });
    assert.deepEqual(
      [still.report.earlier.map((past) => past.state).includes("gone"), still.wrong],
      [false, []],
      name,
    );
    if (state === "gone") assert.equal(still.report.findings.length, 1, name);
    const mended = await played(lines(now, 1), 0, { from });
    assert.deepEqual(
      [mended.report.earlier.map((past) => past.state), mended.wrong],
      [[state], []],
      name,
    );
    const earlier = mended.report.earlier.map((past) => ({ ...past, state: "gone" as const }));
    const seen = wrongWays({ ...mended.report, earlier }, mended.script);
    assert.equal(seen.length, state === "gone" ? 0 : 1, `${name}: ${seen.join("\n")}`);
    const unplayed = earlier.map((past) => ({ ...past, replayed: false }));
    assert.equal(wrongWays({ ...mended.report, earlier: unplayed }, mended.script).length, 1, name);
  }
});

test("takes no look-alike for a find, and proves nothing where a called file asks or draws", async () => {
  const mended = ["let guests = 1", ...CRASH.slice(1)];
  const hold = ["repeat 10 {", '  showButton "Next"', "}", "exit"];
  const reworded = [CRASH[0]!, 'say "Each pays ${10 / guests} euro"'];
  const loops = (left: boolean) => [
    `let left = ${left}`,
    "let n = 1",
    "if left {",
    "  while n > 0 { n += 1 }",
    "} else {",
    "  while n > 0 { n += 2 }",
    "}",
    "exit",
  ];
  const visit = (left: boolean, asks: readonly string[], end: readonly string[]) => ({
    "main.tease": [
      `let left = ${left}`,
      "if left {",
      '  call "door.tease"',
      "} else {",
      '  call "door.tease"',
      "}",
      ...end,
    ],
    "door.tease": ['goto "hall.tease"'],
    "hall.tease": [...asks, "end"],
  });
  const enter = (left: boolean, end: readonly string[]) => ({
    "main.tease": [
      `let left = ${left}`,
      'if left { call "door.tease" } else { goto "door.tease" }',
      "exit",
    ],
    "door.tease": end,
  });
  const { fuel } = LIMITS;
  LIMITS.fuel = 20_000;
  try {
    for (const [name, before, now, reason] of [
      ["reworded", [ASK, ...CRASH], [ASK, ...reworded, ...hold], /^it now ends in failed/u],
      ["another loop without end", loops(true), loops(false), /^it now ends in frozen/u],
      [
        "a file no longer called",
        enter(true, CRASH),
        enter(false, CRASH),
        /^it now ends in failed/u,
      ],
      ["a file now called", enter(false, CRASH), enter(true, CRASH), /^it now ends in failed/u],
      ...[ASK, "let die = randomInteger(1..=6)"].map(
        (asks) =>
          [
            asks,
            visit(true, [asks], CRASH),
            visit(false, [asks], mended),
            /^which call led to a part of its way is not known/u,
          ] as const,
      ),
    ] as const) {
      const first = await played(before, 10);
      const later = await played(now, 0, { from: first.report });
      const [found] = first.report.findings;
      assert.deepEqual([found!.replayed, first.wrong], [true, []], name);
      assert.equal(found!.evidence === undefined, reason.source.startsWith("^which"), name);
      assert.ok(!later.report.findings.some(({ earlier }) => earlier), name);
      const [past] = later.report.earlier;
      assert.deepEqual([past!.state, later.wrong], ["unsure", []], name);
      assert.match(past!.why, reason, name);
      assert.notEqual(inOlder(found!, later.report), "same", name);
    }
  } finally {
    LIMITS.fuel = fuel;
  }
});

test("calls a find gone only where play was the same and came past it", async () => {
  const mended = ["let guests = 1", ...CRASH.slice(1)];
  const wall = (tables: number) => [`let tables = ${tables}`, 'say "${20 / tables}"'];
  // No answer leads past the question.
  const elsewhere = [
    ASK,
    'let word = askText "Word?"',
    'if hashText(word) != "never" {',
    "  exit",
    "}",
    "let guests = 0",
    "let each = 10 / guests",
    "exit",
  ];
  const roll = ["function roll: integer {", "  return randomInteger(1..=6)", "}"];
  const [far, die] = ["let far = chance(50)", "let die = randomInteger(1..=6)"];
  const timed = (seconds: number, guests: number) => [
    ASK,
    `let limit = ${seconds} s`,
    "timer async hidden limit {",
    `  let guests = ${guests}`,
    '  say "${10 / guests}"',
    "}",
    "wait 5 s",
    'showButton "On"',
    "exit",
  ];
  /** The find comes with the press `bad` of a button that stays. */
  const bell = (bad: number, guests: number) => [
    "let rung = 0",
    `let bad = ${bad}`,
    'showPermanentButton "Bell" {',
    "  rung += 1",
    "  if rung == bad {",
    `    let guests = ${guests}`,
    '    say "${10 / guests}"',
    "  }",
    "}",
    'showButton "Go"',
    'showButton "On"',
    "exit",
  ];
  /** The find comes after a press of the button, which can be pressed at each question. */
  const beside = (question: readonly string[], guests: number) => [
    "let rung = false",
    'showPermanentButton "Bell" {',
    "  rung = true",
    "}",
    ...question,
    'showButton "On"',
    "if rung {",
    `  let guests = ${guests}`,
    '  say "${10 / guests}"',
    "}",
    "exit",
  ];
  const DIE = "let die = randomInteger(1..=6)";
  const hold = ["repeat 10 {", '  showButton "Next"', "}"];
  const soon = (lines: readonly string[]) => ["timer async hidden 1 s {", ...lines, "}"];
  const rest = [...soon(['say "Break"']), "wait 2 s"];
  /** The find comes with the press `last` of a button whose block alone keeps the count. */
  const kept = (last: number, end: readonly string[]) => [
    "function install {",
    "  let hit = 0",
    '  showPermanentButton "Bell" {',
    "    hit += 1",
    `    if hit == ${last} {`,
    ...end,
    "    }",
    "  }",
    "}",
    "install()",
    'showButton "Go"',
    "exit",
  ];
  const spent = (seconds: number) => [
    `wait ${seconds} s`,
    "while true {",
    `  ${ASK}`,
    '  if answer == "B" { exit }',
    "  timer 3000000000000 s",
    "}",
  ];
  const clocked = (minutes: number, guests: number) => [
    "let began = getAbsoluteDateTime()",
    `let guests = ${guests}`,
    `let limit = ${minutes} min`,
    "while true {",
    `  ${ASK}`,
    '  if answer == "B" { exit }',
    "  timer 1 min",
    '  if getAbsoluteDateTime() - began >= limit { say "${10 / guests}" }',
    "}",
  ];
  const late = (limit: number, delay: number, end: readonly string[]) => [
    `let limit = ${limit} s`,
    `let delay = ${delay} s`,
    "timer async hidden delay { exit }",
    'let took = showButton "Go", timeout: limit',
    "if took < 10 s { exit }",
    ...end,
  ];
  const stops = (order: readonly boolean[], end: readonly string[]) => [
    "let wrong = false",
    'function add(flag: boolean) { showPermanentButton "Stop" { wrong = flag } }',
    ...order.map((flag) => `add(${flag})`),
    'showButton "Go"',
    "if not wrong { exit }",
    ...end,
  ];
  /** The player takes 10 s, in which the timer runs or does not. */
  const slow = (delay: number, end: readonly string[]) => [
    `let delay = ${delay} s`,
    "let seen = false",
    "timer async hidden delay { seen = true }",
    'let took = showButton "Go"',
    "if took < 10 s or not seen { exit }",
    ...end,
  ];
  const again = (lines: readonly string[]) => [
    "while true {",
    `  ${ASK}`,
    '  if answer == "B" { exit }',
    ...lines,
    "}",
  ];
  const twins = (order: readonly boolean[], end: readonly string[]) => [
    "let wrong = false",
    ...order.flatMap((flag) => ['showPermanentButton "Stop" {', `  wrong = ${flag}`, "}"]),
    'showButton "Go"',
    "if not wrong { exit }",
    ...end,
  ];
  const toss = ["function toss {", `  ${DIE}`, "}"];
  // Each division has several places in the generated table.
  const seats = [
    "let seats = 4",
    ...["a", "b", "c", "d"].map((each) => `let ${each} = 12 / seats`),
  ];
  const list = (each: string) => ["let other = [", `  ${each}`, "]"];
  const pair = (left: boolean, guests: number) => [
    ASK,
    `let left = ${left}`,
    `let guests = ${guests}`,
    'if left { say "${10 / guests}" } else { say "${10 / guests}" }',
    "exit",
  ];
  const fork = (left: boolean) => [
    ASK,
    `let left = ${left}`,
    "if left {",
    ...CRASH,
    "} else {",
    ...CRASH,
    "}",
  ];
  for (const [name, before, now, state] of [
    ["another crash hides it", [ASK, ...CRASH], [ASK, ...wall(0), ...CRASH], "unsure"],
    ["and no more", [ASK, ...CRASH], [ASK, ...wall(1), ...CRASH], "shown"],
    ["its expression is on another line", [ASK, ...CRASH], elsewhere, "unsure"],
    ["two draws change places", [far, die, ...CRASH], [die, far, ...mended], "unsure"],
    [
      "two calls that draw change places",
      [...roll, "let far = roll()", "let near = roll()", ...CRASH],
      [...roll, "let near = roll()", "let far = roll()", ...mended],
      "unsure",
    ],
    ["its timer still runs", timed(3, 0), timed(60, 1), "unsure"],
    ["its timer has run", timed(3, 0), timed(3, 1), "gone"],
    ["its button can be pressed again", bell(1, 0), bell(2, 1), "unsure"],
    [
      "its button was pressed at a question that is gone",
      beside(['showButton "Go"'], 0),
      beside([], 1),
      "unsure",
    ],
    [
      "it comes after more questions",
      [ASK, ...CRASH],
      [ASK, ...rest, ...hold, ...mended],
      "unsure",
    ],
    [
      "it stood before more questions",
      [ASK, ...CRASH],
      [ASK, ...mended.slice(0, 2), ...hold, "exit"],
      "gone",
    ],
    ["a block holds it up", [ASK, ...CRASH], [ASK, ...soon(hold), "wait 2 s", ...mended], "unsure"],
    [
      "it is in a block that waits its turn",
      [ASK, ...soon(CRASH.slice(0, 2)), "wait 2 s", "exit"],
      [ASK, ...soon(hold), ...soon(mended.slice(0, 2)), "wait 2 s", "exit"],
      "unsure",
    ],
    [
      "a call goes on to it after a draw",
      [ASK, ...CRASH],
      ["function toss {", `  ${DIE}`, "}", ASK, "toss()", ...hold, ...mended],
      "unsure",
    ],
    [
      "its expression stands on several lines now",
      [ASK, ...CRASH],
      [ASK, ...hold, "let guests = 1", "let each = [", "  10 /", "    guests", "]", "exit"],
      "unsure",
    ],
    [
      "only a block keeps the count to it",
      kept(1, CRASH.slice(0, 2)),
      kept(3, mended.slice(0, 2)),
      "unsure",
    ],
    ["scene time runs out", spent(7_000_000_000_000), spent(1_000_000_000_000), "shown"],
    ["the clock in its round goes on to it", clocked(1, 0), clocked(90, 1), "unsure"],
    ["another thing ends the wait", late(10, 15, CRASH), late(20, 10, mended), "unsure"],
    ["a timer runs out later than the player waits", slow(3, CRASH), slow(20, mended), "unsure"],
    [
      "a timer beside its rounds goes on to it",
      [ASK, ...CRASH],
      ["timer async hidden 3600 s {", ...mended.slice(0, 2), "}", ...again(["  timer 5 s"])],
      "unsure",
    ],
    [
      "its answer comes again without its draw",
      [ASK, DIE, ...CRASH],
      ["for turn in 1..=2 {", `  ${ASK}`, "  if turn == 1 {", DIE, "  }", "}", ...mended],
      "unsure",
    ],
    [
      "two calls that show a button change places",
      stops([true, false], CRASH),
      stops([false, true], mended),
      "unsure",
    ],
    ["the other of two in its line crashes", pair(true, 0), pair(false, 0), "unsure"],
    [
      "another expression crashes while its own stands elsewhere",
      [ASK, ...CRASH],
      [ASK, "let guests = 0", 'say "${20 / guests}"', "let each = 10 / guests", "exit"],
      "unsure",
    ],
    [
      "two buttons whose lines read the same change places",
      twins([true, false], CRASH),
      twins([false, true], mended),
      "unsure",
    ],
    [
      "lines are added above a call that led to its draw",
      [...roll, "let far = roll()", ...CRASH],
      [...seats, ...roll, "let far = roll()", ...mended],
      "gone",
    ],
    [
      "a draw comes while a timer goes on to it",
      [ASK, ...CRASH],
      ["timer async hidden 60 s {", ...mended.slice(0, 2), "}", ASK, DIE, ...hold, "exit"],
      "unsure",
    ],
    [
      "a draw comes in a block that holds it up",
      [ASK, ...CRASH],
      [...toss, ASK, "timer async hidden 0 s { toss() }", ...hold, ...mended],
      "unsure",
    ],
    [
      "its expression is new in a line of a statement that is not",
      [ASK, ...list("1"), ...CRASH],
      [ASK, ...hold, "let guests = 1", ...list("10 / guests"), "exit"],
      "unsure",
    ],
    [
      "a file that a value names goes on to it",
      [ASK, ...CRASH],
      [
        'let past: boolean = load("past", default: false)',
        "if past {",
        ...mended,
        "}",
        ASK,
        'save true as "past"',
        ...hold,
        'let next = script("main.tease")',
        "goto (next)",
      ],
      "unsure",
    ],
    ["the other of two lines that read the same crashes", fork(true), fork(false), "unsure"],
  ] as const) {
    // With this seed the player thinks where a way needs that.
    const { report: from } = await played(before, 60, { seed: 7 });
    // A script that takes days is a find of its own.
    const isIt = ({ kind }: { readonly kind: string }): boolean => kind !== "long";
    assert.equal(from.findings.filter(isIt).length, 1, name);
    const { report, wrong } = await played(now, 0, { from });
    const shown = report.findings.some((each) => isIt(each) && each.earlier) ? ["shown"] : [];
    const states = [...shown, ...report.earlier.filter(isIt).map((past) => past.state)];
    assert.deepEqual([[...new Set(states)], wrong], [[state], []], name);
  }
  // The second look at the wait shows it, and a script that comes there once does not come so far.
  breakSaves();
  const turns = (count: number) => [
    "let n = 1",
    `for turn in 1..=${count} {`,
    "  if turn == 2 {",
    "    n = 424242",
    "  }",
    "  wait 1 s",
    "}",
    "exit",
  ];
  // Another wait on its line is not that wait, nor is the second look before the answer that it came after.
  const waits = (left: boolean) => [
    `let left = ${left}`,
    "let n = 1",
    "if not left { n = 424242 }",
    "if left { wait 1 s } else { wait 2 s }",
    "exit",
  ];
  const asks = (count: number) => [
    "let n = 1",
    `for turn in 1..=${count} {`,
    `  if turn == ${count} {`,
    `    ${ASK}`,
    "    n = 424242",
    "  }",
    "  wait 1 s",
    "}",
    "exit",
  ];
  const porch = (left: boolean) => ({
    "main.tease": [
      `let left = ${left}`,
      'if left { call "door.tease" } else { call "door.tease" }',
      "exit",
    ],
    "door.tease": [...LOST, "end"].with(0, "let n = 424242"),
  });
  const lost = [
    ["once", turns(2), turns(1), "unsure"],
    ["twice", turns(2), turns(2), "gone"],
    ["the other wait", waits(false), waits(true), "unsure"],
    ["before its answer", asks(2), asks(3), "unsure"],
    ["in a file that another line calls", porch(true), porch(false), "unsure"],
  ] as const;
  const found = [];
  for (const [, before] of lost) found.push((await played(before, 5)).report);
  GeneratedRuntimeSession.prototype.exportSave = exportSave;
  for (const [at, [name, , now, state]] of lost.entries()) {
    const { report } = await played(now, 0, { from: found[at]! });
    assert.deepEqual(
      report.earlier.map((past) => past.state),
      [state],
      name,
    );
  }
  // It is one fault of the engine wherever it shows, but nothing says that the same way led to it.
  breakSaves();
  const shown = await played(porch(false), 0, { from: found.at(-1)! });
  assert.equal(shown.report.findings[0]!.earlier, true);
  assert.equal(inOlder(found.at(-1)!.findings[0]!, shown.report), "like");
});

test("plays the way to a lost save again with its cards, and trusts no way that was not played again", async () => {
  breakSaves();
  const deck = (names: string) => [
    "let n = 1",
    `let cards = [${names}]`,
    "cards.shuffle()",
    'if cards[0] == "B" {',
    ...LOST,
    "}",
    "exit",
  ];
  const { report: from } = await played(deck('"A", "B", "C"'), 60);
  assert.deepEqual(
    from.findings.map(({ kind, replayed }) => [kind, replayed]),
    [["save", true]],
  );
  const moved = deck('"B", "A", "C"');
  const { report, wrong } = await played(moved, 0, { from });
  assert.deepEqual([report.findings.length, report.earlier, wrong], [1, [], []]);
  GeneratedRuntimeSession.prototype.exportSave = exportSave;
  for (const [replayed, state] of [
    [true, "gone"],
    [false, "unsure"],
  ] as const) {
    const findings = from.findings.map((found) => ({ ...found, replayed }));
    const mended = await played(moved, 0, { from: { ...from, findings } });
    assert.deepEqual(
      mended.report.earlier.map((past) => past.state),
      [state],
    );
  }
});

test("plays the ways of a report that did not tell all, and proves nothing by them", async () => {
  const ask = 'let word = askPassword("Which?")';
  // Such a report knew a password by its hash alone, and named no version of what it told.
  const olderOf = (report: Report): Report => ({
    ...report,
    findings: report.findings.map(({ evidence: _evidence, steps, ...found }) => ({
      ...found,
      steps: steps.map(({ input, draws, line }) => ({
        input:
          input.do === "answer" ? { do: input.do, key: input.key, payload: input.payload } : input,
        draws,
        line: line!,
      })),
    })),
  });
  const from = olderOf((await played([ask, ...CRASH], 30)).report);
  const still = await played([ask, ...CRASH], 0, { from });
  const [known] = still.report.findings;
  assert.deepEqual([known!.earlier, known!.replayed, still.wrong], [true, false, []]);
  const mended = await played([ask, "let guests = 1", ...CRASH.slice(1)], 0, { from });
  assert.deepEqual(
    mended.report.earlier.map(({ state }) => state),
    ["unsure"],
  );
  // The search may then find a way that can be told, and that one is kept.
  const searched = await played([ask, ...CRASH], 60, { from });
  assert.equal(searched.report.findings[0]!.replayed, true);
  // Nor does a play of the older set by an autoplayer that told something else.
  const { report: again } = await played([ask, ...CRASH], 0, { from: searched.report });
  const sets = [again, { ...again, evidence: 0 }];
  assert.deepEqual(
    sets.map((older) => inOlder(searched.report.findings[0]!, older)),
    ["same", "like"],
  );
  const { fuel } = LIMITS;
  LIMITS.fuel = 20_000;
  try {
    const count = [ask, "let n = 1", "while n < 30000 {", "  n += 1", "}", "exit"];
    const { report: slow } = await played(count, 30);
    const { report: later } = await played(count, 0, { from: olderOf(slow) });
    const states = [slow, later].map(({ findings: [each] }) => [each!.kind, each!.replayed]);
    assert.deepEqual(states, [
      ["slow", true],
      ["slow", false],
    ]);
  } finally {
    LIMITS.fuel = fuel;
  }
  // Nor did it say which call led to a crash, but for that line: no crash in a function is known by it.
  const share = (call: string | null) => [
    CRASH[0]!,
    ...(call === null ? [CRASH[1]!] : ["function share {", `  ${CRASH[1]}`, "}", call]),
    "exit",
  ];
  const { report: inside } = await played(share("share()"), 0);
  const before = olderOf(inside);
  const calls = before.findings.map(({ caller, ...found }) => ({
    ...found,
    calledBy: caller?.line,
  }));
  for (const now of ["share()", "if true { share() }", null]) {
    const { report } = await played(share(now), 0, { from: { ...before, findings: calls } });
    const states = [report.findings[0]!.earlier, ...report.earlier.map(({ state }) => state)];
    assert.deepEqual(states, [false, "unsure"], now ?? "in place");
    const { report: next } = await played(share(now), 0, { from: report });
    assert.equal(next.findings[0]!.earlier, true, now ?? "in place");
  }
  // Nothing in a way says whether nothing was done or nothing was told.
  const { report: first } = await played(CRASH, 0);
  const [empty] = first.findings;
  assert.deepEqual([empty!.replayed, empty!.steps], [true, []]);
  for (const [evidence, state] of [
    [empty!.evidence, "gone"],
    [undefined, "unsure"],
  ] as const) {
    const { evidence: _evidence, ...bare } = empty!;
    const findings = [evidence === undefined ? bare : { ...bare, evidence }];
    const later = await played(["let guests = 1", ...CRASH.slice(1)], 0, {
      from: { ...first, findings },
    });
    assert.deepEqual(
      later.report.earlier.map((past) => past.state),
      [state],
    );
  }
});

test("tells what a refused form kept, whatever the player did next", async () => {
  const form = (more: string) => `let form = askForm "One", fields: { ready: false, age: ${more}`;
  for (const [name, lines] of Object.entries({
    again: [form('{ type: "integer" } }')],
    "its time ran out": [form('{ value: 5, max: 9 } }, timeout: 20 s, onTimeout: "submit"')],
    "a button": [
      'showPermanentButton "Bell" {',
      '  say "Rung"',
      "}",
      form('{ type: "integer" } }'),
    ],
  })) {
    let kept = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const source = [...lines, "if form.ready {", ...CRASH, "}", "exit"];
      const { report: from, wrong } = await played(source, 4, { seed });
      const [found] = from.findings;
      if (found === undefined) continue;
      assert.deepEqual([found.replayed, wrong], [true, []], `${name}, seed ${seed}`);
      if (!found.steps.some(({ input }) => input.before !== undefined)) continue;
      kept += 1;
      const { report } = await played(source, 0, { from });
      assert.deepEqual([report.findings.length, report.earlier], [1, []], `${name}, seed ${seed}`);
    }
    assert.ok(kept > 0, name);
  }
  // A copy of a world that stands at a refused form keeps them as well.
  const timed = [form('{ value: 5, max: 9 } }, timeout: 20 s, onTimeout: "submit"')];
  const { script } = await played([...timed, "if form.ready {", ...CRASH, "}", "exit"], 0);
  const world = new World(script);
  const edits = [
    { kind: "select", fieldId: "ready", optionIndex: 1 },
    { kind: "edit", fieldId: "age" },
    { kind: "draft", fieldId: "age", text: "10" },
  ];
  assert.equal(world.do({ do: "form", key: "", edits }), false);
  const copy = world.fork();
  assert.ok(copy.do({ do: "wait", key: "" }));
  assert.deepEqual([copy.stop.kind, copy.way.before], ["failed", edits]);
});

test("the checker refuses a way that tells something else than its play", async () => {
  const lines = [
    'let times: integer = load("times", default: 0)',
    'save times + 1 as "times"',
    "if times == 0 {",
    "  exit",
    "}",
    ASK,
    "let die = randomInteger(1..=6)",
    ...CRASH,
  ];
  const { script, report, wrong } = await played(lines, 30);
  const [found] = report.findings;
  assert.deepEqual([wrong, found!.way.length, found!.steps.length], [[], 2, 2]);
  const [first, second] = found!.steps;
  const drawn = second!.draws[0]!;
  const { act: chose } = second!;
  assert.ok(chose?.act === "choose");
  const step = (at: 0 | 1, act: Act) => ({
    steps: found!.steps.with(at, { ...found!.steps[at]!, act }),
  });
  const option = { at: 1, text: "B", value: '"B"', nth: 1, of: 1 };
  const draws = (each: Drawn | null) => ({ steps: [first!, { ...second!, draws: [each] }] });
  const wrongs: Readonly<Record<string, Partial<typeof found>>> = {
    words: { way: [found!.way[0]!, 'choose "C"'] },
    "an answer of another name": step(1, { act: "choose", option: { ...option, text: "C" } }),
    "a twin that is not there": step(1, { act: "choose", option: { ...option, nth: 2, of: 2 } }),
    "an answer at another place": step(1, { ...chose, option: { ...chose.option, at: 5 } }),
    time: step(0, { act: "again", leaves: false, afterMs: 120_000 }),
    leaving: step(0, { act: "again", leaves: true, afterMs: 60_000 }),
    "no act": {
      steps: [first!, { input: second!.input, draws: second!.draws, line: second!.line! }],
    },
    "no draw": draws(null),
    "a draw that is not made": { steps: [{ ...first!, draws: [drawn] }, second!] },
    "a draw out of range": draws({ ...drawn, kind: "number", value: 7 }),
    "a draw of another line": draws({ ...drawn, line: "main.tease: exit" }),
    "a step less": { steps: [first!], way: [found!.way[0]!] },
    line: { at: "main.tease:1" },
    "another place in its line": { column: found!.column! + 1 },
    "another place in its statement": { within: found!.within! + 1 },
    "what it did not say": { message: "The script ran out of apples" },
  };
  for (const [name, change] of Object.entries(wrongs)) {
    const changed = { ...report, findings: [{ ...found!, ...change }] };
    assert.equal(wrongWays(changed, script).length, 1, name);
  }
  // Another crash hides what comes behind it.
  const { report: from } = await played([ASK, ...CRASH], 30);
  const wall = [ASK, "let tables = 0", 'say "${20 / tables}"', ...CRASH];
  const hidden = await played(wall, 0, { from });
  const earlier = hidden.report.earlier.map((past) => ({ ...past, state: "gone" as const }));
  assert.deepEqual([hidden.wrong, earlier.length], [[], 1]);
  assert.equal(wrongWays({ ...hidden.report, earlier }, hidden.script).length, 1);
  // Which calls led to a step is told to the letter, or that it is not known.
  const die = "let die = randomInteger(1..=6)";
  const mended = ["let guests = 1", ...CRASH.slice(1)];
  const sure = (left: boolean, end = CRASH) => [
    "function sure {",
    `  ${ASK}`,
    "}",
    `let left = ${left}`,
    "if left { sure() } else { sure() }",
    ...end,
  ];
  const called = (end = CRASH) => ({
    "main.tease": ['call "door.tease"', ...end],
    "door.tease": [ASK, "end"],
  });
  const tossed = (left: boolean, end = CRASH) => [
    "function toss {",
    `  ${die}`,
    "}",
    `let left = ${left}`,
    "if left { toss() } else { toss() }",
    ...end,
  ];
  const elsewhere = [{ line: "main.tease: exit", column: 1 }];
  const form = ['let form = askForm "One", fields: { ready: false }', ...CRASH];
  type Step = NonNullable<typeof first>;
  for (const [name, source, change] of [
    [
      "a draw",
      [die, ...CRASH],
      (step: Step) => ({ draws: [{ ...step.draws[0]!, by: elsewhere }] }),
    ],
    ["a function", sure(true), () => ({ by: elsewhere })],
    ["a function that is not told", sure(true), () => ({ by: null })],
    ["a file that is not told", called(), () => ({ by: [] })],
  ] as const) {
    const { script: own, report: right, wrong: none } = await played(source, 10);
    const [crash] = right.findings;
    const steps = crash!.steps.map((step, at) =>
      at === crash!.steps.length - 1 ? { ...step, ...change(step) } : step,
    );
    const told = wrongWays({ ...right, findings: [{ ...crash!, steps }] }, own);
    assert.deepEqual([none, told.length], [[], 1], name);
  }
  // Nor can a find be gone by another call, or by one that nobody knows.
  for (const [name, before, now] of [
    ["another call", sure(true), sure(false, mended)],
    ["another call that draws", tossed(true), tossed(false, mended)],
    ["a file", called(), called(mended)],
  ] as const) {
    const past = (await played(before, 10)).report.findings[0]!;
    const later = await played(now, 0);
    const gone = { ...past, state: "gone" as const, why: "", added: [] };
    const [told] = wrongWays({ ...later.report, findings: [], earlier: [gone] }, later.script);
    assert.match(told ?? "", /calls led /u, name);
  }
  const { script: own, report: filled } = await played(form, 10);
  const [sent] = filled.findings;
  for (const words of ["fill the form (ready: on)", "fill the form (invented: on, as it is)"]) {
    const findings = [{ ...sent!, way: [words] }];
    assert.equal(wrongWays({ ...filled, findings }, own).length, 1, words);
  }
});

test("takes the text of an option, typed where a number was asked before, for that option", async () => {
  const end = ['if "${answer}" == "7" {', ...CRASH.map((line) => `  ${line}`), "}", "exit"];
  const before = await played(["let answer = askNumber", ...end], 200);
  const [crash] = before.report.findings;
  assert.deepEqual(crash?.way, ['type "7"']);
  const { report, wrong } = await played(['let answer = askChoice "7", "8"', ...end], 200, {
    from: before.report,
  });
  assert.deepEqual(
    [report.findings.map(({ way, replayed }) => [way, replayed]), wrong],
    [[[['choose "7"'], true]], []],
  );
});

test("calls a session of days gone only where all its time, the pauses too, is a day at most", async () => {
  const TIMER = 'timer async 1 h { say "Almost there." }';
  const ferry = (seconds: number, ...end: string[]) => [
    'showButton "Depart", timeout: 30 s',
    `wait ${seconds} s`,
    ...end,
    "exit",
  ];
  for (const end of [[], ['showButton "Arrive"']]) {
    const { script, report } = await played(ferry(86_385, ...end), 500);
    const world = new World(script);
    world.do({ do: "think", key: "think", ms: 120_000 });
    const found = { ...report.findings[0]!, ...world.site, steps: told(script, world.way) };
    const cases: [string, readonly string[]][] = [
      ["long", ferry(86_385, ...end)],
      ["gone", ferry(86_000, ...end)],
      // The script waits as long as before, but the timer beside the question hides it.
      ["unsure", [TIMER, ...ferry(86_385, ...end)]],
    ];
    for (const [expected, lines] of cases) {
      const now = await played(lines, 0, { from: { ...report, findings: [found] } });
      const { findings, earlier } = now.report;
      const all = [...findings.map(({ kind }) => kind), ...earlier.map(({ state }) => state)];
      assert.deepEqual([all, now.wrong], [[expected], []], lines.join("\n"));
    }
  }
});
