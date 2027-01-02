import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";

import type { Act, Drawn } from "../../autoplayer/acts.js";
import { inOlder } from "../../autoplayer/both-sets.js";
import { CallChains } from "../../autoplayer/call-chains.js";
import { type Found, readEarlier } from "../../autoplayer/earlier.js";
import { loadScript, type Script } from "../../autoplayer/engine.js";
import { type Report, reportOf, textOf } from "../../autoplayer/report.js";
import { Search } from "../../autoplayer/search.js";
import { GeneratedRuntimeSession } from "../../src/runtime/chain/session.js";
import { writeSave } from "../../src/runtime/snapshot/save-envelope.js";
import { told } from "../../autoplayer/ways.js";
import { LIMITS, World } from "../../autoplayer/world.js";
import { type Play, playsOf } from "../helpers/autoplayer/looks.js";
import { wrongWays } from "../helpers/autoplayer/ways.js";

// Each script leads a way that is shortened, or played again in a changed script, to another question or another draw
// than the one it was found with (#9256).

const root = mkdtempSync(join(tmpdir(), "autoplayer-ways-"));
after(() => rmSync(root, { recursive: true }));

const { exportSave } = GeneratedRuntimeSession.prototype;
afterEach(() => {
  GeneratedRuntimeSession.prototype.exportSave = exportSave;
});

/** Makes the engine forget one thing in each save that holds 424242, and another in one with 434343. */
function breakSaves(): void {
  GeneratedRuntimeSession.prototype.exportSave = function (): string {
    const save = exportSave.call(this);
    const { code, state } = JSON.parse(save);
    if (save.includes("424242")) return writeSave(code, { ...state, nextActionId: 1 });
    if (!save.includes("434343")) return save;
    return writeSave(code, { ...state, currentSessionTimeMs: state.currentSessionTimeMs + 1 });
  };
}

type Lines = readonly string[] | Readonly<Record<string, readonly string[]>>;
/**
 * Plays `lines`, first what the reports `from` found; gives the script, the report, what is wrong with its ways, and what
 * its watches told of meanwhile. `isOnce`: from the report's own plays on, the engine keeps all in a save.
 */
async function played(
  lines: Lines,
  steps: number,
  {
    from = [],
    seed = 1,
    isOnce = false,
  }: { from?: Report | readonly Report[]; seed?: number; isOnce?: boolean } = {},
): Promise<{ script: Script; report: Report; wrong: string[]; plays: readonly Play[] }> {
  const folder = mkdtempSync(join(root, "play-"));
  const file = join(folder, Array.isArray(lines) ? "main.tease" : "main");
  if (Array.isArray(lines)) writeFileSync(file, `${lines.join("\n")}\n`);
  else {
    mkdirSync(file);
    for (const [name, some] of Object.entries(lines))
      writeFileSync(join(file, name), `${some.join("\n")}\n`);
  }
  const script = await loadScript(file, join(root, "cache"));
  const sources = "findings" in from ? [from] : from;
  const folders = sources.map((source) => {
    const earlier = mkdtempSync(join(root, "earlier-"));
    writeFileSync(join(earlier, `${script.name}.json`), JSON.stringify(source));
    return earlier;
  });
  const search = new Search(script, {
    seconds: 30,
    steps,
    seed,
    patience: 20_000,
    off: new Set(),
    earlier: readEarlier(folders, script.name, script.wording),
  });
  const { result: report, plays } = playsOf(script, () => {
    search.run();
    if (isOnce) GeneratedRuntimeSession.prototype.exportSave = exportSave;
    return reportOf(search);
  });
  return { script, report, wrong: wrongWays(report, script, sources, plays), plays };
}

test("a file with a lasting ID in its name is read by the name a script calls it", async () => {
  const folder = mkdtempSync(join(root, "named-"));
  writeFileSync(join(folder, "main.tease"), 'call "corner.tease"\nexit\n');
  writeFileSync(join(folder, "corner~9c2ex.tease"), 'say "In the corner."\nend\n');
  const { wording } = await loadScript(folder, join(root, "cache"));
  assert.equal(wording.part("corner.tease", 4, 20), '"In the corner."');
  // A second file of that name is an error, also one that cannot be read.
  writeFileSync(join(folder, "corner.tease"), new Uint8Array([0xff]));
  await assert.rejects(loadScript(folder, join(root, "cache")), /TSC009 corner\.tease/u);
});

/**
 * The report of the first play of `lines` that finds something: a watch looks only now and then, so luck decides. The
 * checker accepts it.
 */
async function foundIn(lines: Lines, steps: number): Promise<Report> {
  for (let seed = 1; seed <= 40; seed += 1) {
    const { report, wrong } = await played(lines, steps, { seed });
    if (report.findings.length === 0) continue;
    assert.deepEqual(wrong, []);
    return report;
  }
  return assert.fail("40 plays found nothing");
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
    // A save is lost there still, but nothing says of these that it is the very look of then.
    const states = report.earlier.map(({ state }) => state);
    assert.deepEqual(states, name.startsWith("save") ? ["unsure"] : [], name);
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
    'let picks = askChoices names, message: "Which?"',
    'let toy = ""',
    "if picks.length == 1 {",
    "  toy = picks[0]",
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
    'if left { sure = askChoice("By train?") } else { sure = askChoice("By bus?") }',
  ];
  const sent = (caption: string) => [
    `let caption = "${caption}"`,
    'let form = askForm "One", fields: { ready: false }, submit: caption',
  ];
  const called = [
    "function sure: boolean {",
    '  return askChoice("Sure?")',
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
  const hall = (how: "call" | "goto") => ({
    "main.tease": [`${how} "door.tease"`, "exit"],
    "door.tease": ["let n = 424242", ...LOST.slice(1), how === "call" ? "end" : "exit"],
  });
  const lost = [
    ["once", turns(2), turns(1), "unsure"],
    ["twice", turns(2), turns(2), "gone"],
    ["the other wait", waits(false), waits(true), "unsure"],
    ["before its answer", asks(2), asks(3), "unsure"],
    ["in a file that another line calls", porch(true), porch(false), "unsure"],
    ["in a file that is called now", hall("goto"), hall("call"), "unsure"],
    ["in a file that was called", hall("call"), hall("goto"), "unsure"],
  ] as const;
  const found = [];
  for (const [, before] of lost) found.push(await foundIn(before, 5));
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
  for (const [at, [name, , now]] of lost.slice(-3).entries()) {
    const from: Report = found[lost.length - 3 + at]!;
    const { report } = await played(now, 0, { from });
    assert.equal(report.findings[0]!.earlier, true, name);
    assert.equal(inOlder(from.findings[0]!, report), "like", name);
  }
});

/** Two rounds that each hold `n` over a wait in a function; `isWide`: the call is written over several lines. */
const holds = (first: number, second: number, word = "red", isWide = false) => [
  "function hold(given, word) {",
  "  wait 1 s",
  "}",
  ASK,
  "let n = 1",
  "for turn in 1..=2 {",
  `  if turn == 1 { n = ${first} } else { n = ${second} }`,
  ...(isWide ? ["  hold(", "    n,", `    "${word}"`, "  )"] : [`  hold(n, "${word}")`]),
  "  n = 1",
  "}",
  "exit",
];
/** A question in a function whose call goes on over more lines, and a loss after it. */
const asks = (word: string, n: number) => [
  "function pick(word) {",
  `  ${ASK}`,
  "}",
  "pick(",
  `  "${word}"`,
  ")",
  `let n = ${n}`,
  "wait 1 s",
  "exit",
];
/** A file that is called or gone to, and loses something where `n` is held. */
const door = (how: "call" | "goto", n: number) => ({
  "main.tease": [ASK, `${how} "door.tease"`, "exit"],
  "door.tease": [`let n = ${n}`, "wait 1 s", "n = 1", how === "call" ? "end" : "exit"],
});

test("answers each lost save of each earlier report by its own look, in whatever order they come", async () => {
  breakSaves();
  // Few steps: on a slow machine the watch stops for a while once it looked often.
  const find = (lines: Lines): Promise<Report> => foundIn(lines, 5);
  const [first, second] = [await find(holds(424242, 1)), await find(holds(1, 424242))];
  const other = await find(holds(1, 434343));
  const [red, blue] = [
    await find(holds(1, 424242, "red", true)),
    await find(holds(1, 424242, "blue", true)),
  ];
  const [went, called] = [await find(door("goto", 424242)), await find(door("call", 424242))];
  assert.deepEqual(
    [went, called].map(({ findings }) => findings[0]!.evidence),
    [2, undefined],
  );
  // Such a report has no `watchEvidence`; 1 is as far from today's.
  const old = { ...second, watchEvidence: 1 };
  const [one, two] = [await find(asks("one", 424242)), await find(asks("two", 424242))];
  for (const [name, from, now, answers] of [
    ["one of two rounds", [first, second], holds(1, 424242), ["like", "same"]],
    ["both rounds", [first, second], holds(424242, 424242), ["same", "same"]],
    ["neither round", [first, second], holds(1, 1), ["gone", "gone"]],
    ["another loss at that look", [second, other], holds(1, 434343), ["like", "same"]],
    [
      "an argument below the call's first line",
      [red, blue],
      holds(1, 1, "red", true),
      ["gone", "unsure"],
    ],
    ["and lost still", [red, blue], holds(1, 424242, "red", true), ["same", "like"]],
    ["the same of a call that led to a question", [one, two], asks("one", 1), ["gone", "unsure"]],
    ["a file that one goes to and one calls", [went, called], door("goto", 1), ["gone", "unsure"]],
    ["and lost still", [went, called], door("goto", 424242), ["same", "like"]],
    ["gone to, and called now", [went], door("call", 1), ["unsure"]],
    ["called, and gone to now", [called], door("goto", 1), ["unsure"]],
    ["called, then and now", [called], door("call", 1), ["unsure"]],
    ["a report of before", [old, first], holds(1, 1), ["unsure", "gone"]],
  ] as const)
    for (const isTurned of [false, true]) {
      const sources = isTurned ? [...from].reverse() : from;
      const { script, report, wrong } = await played(now, 0, { from: sources });
      const said = (of: Report) =>
        from.map((source) => {
          const found = source.findings[0]!;
          return inOlder(source === old ? { ...found, evidence: 1 } : found, of);
        });
      assert.deepEqual([said(report), wrong], [answers, []], name);
      // A play of before knows no such answer, whatever it says.
      const before = { ...report, watchEvidence: 1 };
      assert.ok(!said(before).some((each) => each === "same" || each === "gone"), name);
      // The next play has only this report, and answers the same.
      const third = await played(now, 0, { from: report });
      assert.deepEqual([third.report.answers, third.wrong], [report.answers, []], name);
      assert.equal(script.name, third.script.name);
    }
  const mixed = await played(holds(1, 424242), 0, { from: [first, second] });
  assert.match(
    textOf(mixed.report),
    /known.*\n.*\n +it shows, but of 1 earlier finds of it nothing is known/u,
  );
});

test("answers four ways to one look, says what is open, and hands on three of them", async () => {
  breakSaves();
  const door = (last: string, losing: string) => [
    `let caption = "${last}"`,
    'let door = askChoice "A", "B", "C", "${caption}"',
    "let n = 1",
    `if door == "${losing}" { n = 424242 }`,
    "wait 1 s",
    "exit",
  ];
  const from: Report[] = [];
  for (const each of ["A", "B", "C", "D"]) from.push(await foundIn(door("D", each), 60));
  for (const sources of [from, [...from].reverse()]) {
    const { report, wrong } = await played(door("E", "none"), 0, { from: sources });
    assert.deepEqual(
      [from.map((each) => inOlder(each.findings[0]!, report)), wrong],
      [["gone", "gone", "gone", "unsure"], []],
    );
    // What a person reads, now and after the next play, does not hide the fourth.
    const third = await played(door("E", "none"), 0, { from: report });
    for (const { report: each } of [{ report }, third]) {
      assert.match(textOf(each), /0 shown again, 0 gone, 1 unsure.*\n +UNSURE save/u);
      assert.deepEqual(
        each.earlier.map(({ state, way }) => [state, ...way]),
        [
          ["unsure", 'choose "D"'],
          ["gone", 'choose "A"'],
          ["gone", 'choose "B"'],
        ],
      );
    }
    assert.deepEqual(third.wrong, []);
  }
  // Of four that are open it says four, though it hands on three.
  const asked = door("D", "none").toSpliced(1, 0, 'showButton "On"');
  const { report: open } = await played(asked, 0, { from });
  assert.deepEqual([open.outcomes.map((each) => each.open), open.earlier.length], [[4], 3]);
});

test("plays each way that differs only in the place of its option, and knows what another report found", async () => {
  breakSaves();
  const door = (first: string, second: string, ...losing: (readonly [string, number])[]) => [
    `let first = "${first}"`,
    `let second = "${second}"`,
    'let door = askChoice "${first}", "${second}"',
    "let n = 1",
    ...losing.map(([name, n]) => `if door == "${name}" { n = ${n} }`),
    "wait 1 s",
    "exit",
  ];
  const [front, back, other] = [
    await foundIn(door("A", "B", ["A", 424242]), 60),
    await foundIn(door("B", "A", ["A", 424242]), 60),
    await foundIn(door("A", "B", ["B", 434343]), 60),
  ];
  const now = door("X", "Y", ["X", 434343], ["Y", 424242]);
  for (const from of [
    [front, back],
    [back, front],
  ]) {
    const { report, wrong } = await played(now, 0, { from });
    const lost = report.findings.map(({ part, earlier }) => [part, earlier]).sort();
    assert.deepEqual(
      [lost, wrong],
      [
        [
          ["The save loses state.currentSessionTimeMs", false],
          ["The save loses state.nextActionId", true],
        ],
        [],
      ],
    );
  }
  // The other's find is gone where it was, and shows on this way.
  const mixed = await played(door("A", "B", ["A", 434343]), 0, { from: [front, other] });
  assert.deepEqual(
    [
      mixed.report.findings.map(({ earlier }) => earlier),
      inOlder(other.findings[0]!, mixed.report),
    ],
    [[true], "gone"],
  );
  assert.deepEqual(mixed.wrong, []);
});

test("tells a crash as an older autoplayer compares it, and only a lost save with prints of its calls", async () => {
  breakSaves();
  const visit = (...last: string[]) => [
    'function visit(who) { showPermanentButton "Bell" { let rung = true } }',
    "function wander(who) {",
    `  ${ASK}`,
    "  let die = randomInteger(1..=6)",
    "}",
    "visit(1)",
    "wander(1)",
    'showButton "Go"',
    ...last,
    "exit",
  ];
  for (const [kind, lines] of [
    ["crash", visit(...CRASH.slice(0, 2))],
    ["long", visit("wait 25 h")],
    ["save", visit("let n = 424242", "wait 1 s")],
  ] as const) {
    const { report, wrong } = await played(lines, 60);
    const found = report.findings.find((each) => each.kind === kind)!;
    assert.deepEqual(wrong, []);
    assert.match(JSON.stringify(found.steps), /"by":\[\{/u, kind);
    assert.equal(/"print":/u.test(JSON.stringify(found)), kind === "save", kind);
  }
});

test("tells a lost save that does not come back with the look and the way of one play", async () => {
  // Two of many answers lose it, each at its own line, so a later play finds it there by a shorter way.
  const names = ["A", "B", "C", "D", "E", "F", "G", "H"];
  const lines = [
    `let answer = askChoice ${names.map((name) => `"${name}"`).join(", ")}`,
    "let n = 1",
    'if answer == "D" or answer == "G" { n = 424242 }',
    'if answer == "D" { wait 1 s } else { wait 2 s }',
    // So one of the two waits has a namesake, and the other has not.
    "n = 1",
    "wait 1 s",
    "exit",
  ];
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    breakSaves();
    const { report, wrong } = await played(lines, 200, { seed, isOnce: true });
    assert.deepEqual([report.findings.map(({ replayed }) => replayed), wrong], [[false], []]);
  }
  // A shorter way that comes later takes the place of the first whole, where only the first one's wait has a namesake.
  const routes = (long: number, short: number) => [
    'let answer = askChoice "Long", "Short"',
    "let n = 1",
    'if answer == "Long" {',
    '  showButton "On"',
    `  n = ${long}`,
    "  wait 1 s",
    "  n = 1",
    "  wait 1 s",
    "} else {",
    `  n = ${short}`,
    "  wait 2 s",
    "}",
    "exit",
  ];
  breakSaves();
  const from = [await foundIn(routes(434343, 1), 20), await foundIn(routes(1, 424242), 20)];
  const { report: both } = await played(routes(424242, 424242), 0, { from, isOnce: true });
  assert.deepEqual(
    both.findings.map(({ way, twin, look }) => [way, twin, look!.line]),
    [[['choose "Short"'], undefined, "main.tease: wait 2 s"]],
  );
});

test("marks an earlier find that shows again, and counts apart a crash that another way led to", async () => {
  breakSaves();
  const lines = (does: Readonly<Record<string, readonly string[]>>) => [
    'let answer = askChoice "A", "B"',
    "let n = 1",
    "let guests = 1",
    ...Object.entries(does).flatMap(([name, some]) => [`if answer == "${name}" {`, ...some, "}"]),
    "wait 1 s",
    "n = 1",
    'say "${10 / guests}"',
    "exit",
  ];
  const [LOSS, FAILS] = ["n = 424242", "guests = 0"];
  const [lost, failed] = [
    await foundIn(lines({ A: [LOSS] }), 5),
    await foundIn(lines({ A: [FAILS] }), 5),
  ];
  const [lostByB, failedByB] = [
    await foundIn(lines({ B: [LOSS] }), 5),
    await foundIn(lines({ B: [FAILS] }), 5),
  ];
  const elsewhere = [LOSS, "wait 2 s", "n = 1", FAILS];
  for (const [name, from, does, steps, known] of [
    ["a lost save on the way of a crash", [lost, failedByB], elsewhere, 0, [true, true]],
    ["a crash on the way of a lost save", [failed, lostByB], [LOSS, FAILS], 0, [true, false]],
    ["a crash that the search alone met", [failed], [FAILS], 60, [undefined, false]],
  ] as const) {
    const { report, wrong } = await played(lines({ B: does }), steps, { from });
    const shown = known.filter((each) => each === true).length;
    const met = from.length === shown ? "" : "1 met another way, ";
    const count = `: ${shown} shown again, ${met}0 gone, 0 unsure`;
    assert.ok(textOf(report).includes(count), name);
    assert.equal(report.replayed.shown, shown, name);
    const marks = ["save", "crash"].map(
      (kind) => report.findings.find((each) => each.kind === kind)?.earlier,
    );
    assert.deepEqual([marks, wrong], [known, []], name);
  }
});

test("tells what the report's own plays see lost, also on a shorter way that it does not take", async () => {
  breakSaves();
  const lines = (skips: readonly string[]) => [
    'let answer = askChoice "Keep", "Skip"',
    "let n = 1",
    'if answer == "Keep" {',
    '  let action = askChoice "Stop", "Go"',
    '  if action == "Stop" { exit }',
    "} else {",
    ...skips,
    "}",
    "n = 424242",
    "wait 1 s",
    "exit",
  ];
  const { report: from } = await played(lines(["  exit"]), 30);
  assert.deepEqual(
    from.findings.map(({ way }) => way),
    [['choose "Keep"', 'choose "Go"']],
  );
  const beside = ["  n = 434343", "  wait 3 s", "  n = 1"];
  for (const [skips, way] of [
    [beside, ['choose "Skip"']],
    [
      [...beside, "  exit"],
      ['choose "Keep"', 'choose "Go"'],
    ],
  ] as const) {
    const { report, wrong } = await played(lines(skips), 0, { from });
    assert.deepEqual(
      [report.findings.map((each) => [each.part, each.way, each.evidence]), wrong],
      [
        [
          ["The save loses state.nextActionId", way, 2],
          ["The save loses state.currentSessionTimeMs", ['choose "Skip"'], 2],
        ],
        [],
      ],
    );
    // The way of then is answered, whichever one is told now.
    assert.equal(inOlder(from.findings[0]!, report), "same");
  }
});

test("takes no way for proof where its second play saw the same lost at another look", async () => {
  GeneratedRuntimeSession.prototype.exportSave = function (): string {
    const save = exportSave.call(this);
    if (!save.includes(LIMITS.playOn ? "424242" : "434343")) return save;
    const { code, state } = JSON.parse(save);
    return writeSave(code, { ...state, nextActionId: 1 });
  };
  const { report, wrong } = await played(holds(424242, 434343), 5);
  assert.deepEqual(
    [report.findings.map(({ look, replayed, evidence }) => [look?.nth, replayed, evidence]), wrong],
    [[[1, true, undefined]], []],
  );
});

test("the checker works out by itself which look it was, what called it and what was lost", async () => {
  breakSaves();
  const die = "let die = randomInteger(1..=6)";
  const [from, first] = [await foundIn(holds(1, 424242), 5), await foundIn(holds(424242, 1), 5)];
  const { script, report, plays } = await played(holds(1, 424242), 5, { from: [from, first] });
  const [found] = report.findings;
  const { look } = found!;
  const [call] = look!.by!;
  for (const [name, change] of Object.entries({
    "its line": { at: "main.tease:4" },
    "its place in the line": { column: found!.column! + 1 },
    "what was lost": { part: "The save loses state.currentSessionTimeMs" },
    "its step": { look: { ...look!, step: 2 } },
    "how many came before it": { look: { ...look!, nth: 1 } },
    "its call": { look: { ...look!, by: [{ ...call!, print: call!.print!.slice(0, 1) }] } },
    "that its call is not known": { look: { ...look!, by: null } },
  }))
    assert.equal(
      wrongWays({ ...report, findings: [{ ...found!, ...change }], earlier: [] }, script).length,
      1,
      name,
    );
  // The answers of two finds changed places, and one that the way shows is left out.
  const [one, two] = Object.keys(report.answers);
  const { answers } = report;
  const swapped = { ...report, answers: { [one!]: answers[two!]!, [two!]: answers[one!]! } };
  assert.equal(wrongWays(swapped, script, [from, first]).length, 2);
  assert.ok(wrongWays({ ...report, findings: [] }, script, [from, first]).length > 0);
  // Nor may a report tell of a find that no play came to, or leave out one of a way that no longer fits.
  const { evidence: _proof, ...unproven } = found!;
  const nowhere = { ...unproven, replayed: false, at: "missing", steps: [], way: [] };
  assert.equal(
    wrongWays({ ...report, findings: [nowhere], earlier: [] }, script, [], plays).length,
    1,
  );
  const other = await played(holds(1, 434343).with(3, ASK.replace('"A", "B"', '"C", "D"')), 0, {
    from,
  });
  const without = { ...other.report, findings: [] };
  assert.deepEqual(other.wrong, []);
  assert.equal(wrongWays(without, other.script, [from], other.plays).length, 1);
  // A report of before a watch's evidence proves nothing, whatever its row says now.
  const old = { ...from, watchEvidence: 1 };
  const mended = await played(holds(1, 1), 0, { from: old });
  const [row] = mended.report.earlier;
  assert.deepEqual(mended.wrong, []);
  for (const earlier of [[], [{ ...row!, state: "gone" as const }], [{ ...row!, evidence: 2 }]])
    assert.ok(wrongWays({ ...mended.report, earlier }, mended.script, [old]).length > 0);
  // A find that did not come back is still one that a play came to, with the draws of the start, at that place.
  const start = await played([die, "let n = 424242", "wait 1 s", "exit"], 5);
  const { evidence: _evidence, ...told } = start.report.findings[0]!;
  const open = { ...told, replayed: false };
  const wrongOf = (change: Partial<Found>): number =>
    wrongWays(
      { ...start.report, findings: [{ ...open, ...change }] },
      start.script,
      [],
      start.plays,
    ).length;
  assert.deepEqual(
    [{}, { steps: [], way: [] }, { at: "missing" }, { twin: "1 of 2" }, { earlier: true }].map(
      wrongOf,
    ),
    [0, 1, 1, 1, 1],
  );
  // Another report's find, carried by a GOD that keeps no look, stays unsure beside one that proves the same.
  const menu = (one: string, two: string, n: number) => [
    `let one = "${one}"`,
    `let two = "${two}"`,
    'let answer = askChoice "${one}", "${two}"',
    "let n = 1",
    `if answer == "A" { n = ${n} }`,
    "wait 1 s",
    "exit",
  ];
  const [fresh, turned] = [
    await foundIn(menu("A", "B", 424242), 5),
    await foundIn(menu("B", "A", 424242), 5),
  ];
  const carried: Report = {
    ...turned,
    watchEvidence: 1,
    findings: [],
    earlier: [{ ...turned.findings[0]!, state: "gone", why: "", added: [] }],
  };
  const beside = await played(menu("A", "B", 1), 0, { from: [fresh, carried] });
  assert.deepEqual(
    [beside.wrong, beside.report.earlier.map(({ state }) => state)],
    [[], ["gone", "unsure"]],
  );
  // Which files are called it does not take from GOD.
  const went = await foundIn(door("goto", 424242), 5);
  const gone = [{ ...went.findings[0]!, state: "gone" as const, why: "", added: [] }];
  const moved = await played(door("call", 1), 0, { from: went });
  const forgets = { ...moved.script, calledFiles: new Set<string>() };
  assert.equal(wrongWays({ ...moved.report, earlier: gone }, forgets).length, 1);
  // A draw more or less makes it another way, also behind the last look.
  for (const [then, now] of [
    [holds(1, 424242), holds(1, 1).toSpliced(4, 0, die)],
    [holds(1, 424242).toSpliced(4, 0, die), holds(1, 1)],
    [holds(1, 424242), holds(1, 1).toSpliced(-1, 0, die)],
    [holds(1, 424242).toSpliced(0, 0, die), holds(1, 1)],
  ] as const) {
    const before = await foundIn(then, 5);
    const mended = await played(now, 0, { from: before });
    const planted = { ...before.findings[0]!, state: "gone" as const, why: "", added: [] };
    assert.deepEqual([mended.report.earlier[0]!.state, mended.wrong], ["unsure", []]);
    assert.equal(wrongWays({ ...mended.report, earlier: [planted] }, mended.script).length, 1);
  }
  // What GOD takes for the calls is wrong everywhere: no call is told.
  const { callsOf } = CallChains.prototype;
  CallChains.prototype.callsOf = () => [];
  try {
    assert.ok((await played(holds(1, 424242), 5)).wrong.length > 0);
  } finally {
    CallChains.prototype.callsOf = callsOf;
  }
});

test("knows the calls to a lost save through a function that calls itself, a timer whose starter returned, and a second play", async () => {
  breakSaves();
  // Where a block of another function is over, play stands again where it was.
  const bell = await foundIn(
    [
      "let rung = false",
      "function hang(who) {",
      '  showPermanentButton "Bell" { rung = true }',
      "}",
      "hang(1)",
      'showButton "Go"',
      "if not rung { exit }",
      "let n = 424242",
      "wait 1 s",
      "exit",
    ],
    60,
  );
  assert.deepEqual(bell.findings[0]!.way, ['press the permanent button "Bell"', 'press "Go"']);
  for (const lines of [
    [
      "function down(left: integer, n) {",
      "  if left > 0 {",
      "    down(left - 1, n)",
      "  } else {",
      "    wait 1 s",
      "  }",
      "}",
      ASK,
      "down(3, 424242)",
      "exit",
    ],
    [
      "function later(n) {",
      "  timer async hidden 2 s {",
      "    wait 1 s",
      "    say toJson(n)",
      "  }",
      "}",
      ASK,
      "later(424242)",
      "wait 9 s",
      "exit",
    ],
    [
      'let n: integer = load("n", default: 1)',
      'save 424242 as "n"',
      ASK,
      "function hold(given) {",
      "  wait 1 s",
      "}",
      "hold(n)",
      "exit",
    ],
  ]) {
    const { report: from, wrong } = await played(lines, 10);
    assert.deepEqual([from.findings.map(({ evidence }) => evidence), wrong], [[2], []]);
    const again = await played(lines, 0, { from });
    assert.deepEqual([inOlder(from.findings[0]!, again.report), again.wrong], ["same", []]);
  }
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
  const from = await foundIn(deck('"A", "B", "C"'), 60);
  assert.deepEqual(
    from.findings.map(({ kind, replayed }) => [kind, replayed]),
    [["save", true]],
  );
  const moved = deck('"B", "A", "C"');
  const { report, wrong } = await played(moved, 0, { from });
  // The card has another place now, which a later script can go by.
  const states = report.earlier.map(({ state }) => state);
  assert.deepEqual([report.findings.length, states, wrong], [1, ["same"], []]);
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
