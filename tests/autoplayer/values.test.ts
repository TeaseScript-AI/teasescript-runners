import assert from "node:assert/strict";
import test from "node:test";

import { inOlder } from "../../autoplayer/both-sets.js";
import { type Report, textOf } from "../../autoplayer/report.js";
import { GeneratedRuntimeSession } from "../../src/runtime/chain/session.js";
import { writeSave } from "../../src/runtime/snapshot/save-envelope.js";
import { played, playedIn } from "../helpers/autoplayer/let-through.js";
import { wrongWays } from "../helpers/autoplayer/ways.js";

/** Each expression that left a value the compiler had ruled out, by its line. */
const told = ({ findings }: Report): string[] =>
  findings
    .flatMap(({ kind, at, part, message }) => {
      const [, words] = /`([^`]*)` is /u.exec(message) ?? [];
      const what = part!.includes(": ") ? ` at ${part}` : `: ${part}`;
      return kind === "value" ? [`${at!.replace(/^.*:/u, "")} ${words}${what}`] : [];
    })
    .sort();
const watch = ({ watches }: Report) => watches.find(({ name }) => name === "values");

test("names each expression that leaves a value of a kind the compiler ruled out", async () => {
  const cases = [
    // Where no check of the run's own stops it: a comparison, a text, a lasting button, a loop.
    ['let n = 4242\nif n == 1 { say "one" }\nexit', "2 n: string"],
    ['let n = 4242\nif n != 1 { say "more" }\nexit', "2 n: string"],
    ['let n = 4242\nif n is integer { say "whole" }\nexit', "2 n: string"],
    ['let n = 4242\nsay "You have ${n} left"\nexit', "2 n: string"],
    [
      'let n = 4242\nshowPermanentButton "Press ${n}" { say "pressed" }\nwait 1 s\nexit',
      "2 n: string",
    ],
    ["for each in [4242] { say each }\nexit", "1 [4242] at []: string", "1 each: string"],
    // Two reads in one line, and a value that decides a chain at its start.
    ['let n = 4242\nsay "${n} and ${n}"\nexit', "2 n: string", "2 n: string"],
    [
      "let n: integer? = 4242\nlet m = n otherwise 2 otherwise 3\nsay m\nexit",
      "2 n otherwise 2 otherwise 3: string",
      "2 n otherwise 2: string",
      "2 n: string",
      "3 m: string",
    ],
    [
      'let either: integer | string = 4242 otherwise 2 otherwise "x"\nsay either\nexit',
      "1 4242 otherwise 2: string",
    ],
    // By its own line, also where that is not the one its statement begins on.
    [
      "let rows = [\n  1,\n  size()\n]\nfunction size { return 4242 }\nsay rows.length\nexit",
      "1 [ 1, size() ] at []: string",
      "3 size(): string",
      "6 rows at []: string",
    ],
    // One call in two instructions is one find, and two reads in two statements of a line are two.
    [
      "function size { return 4242 }\nlet n = size()\nif n != 1 { say n }\nexit",
      "2 size(): string",
      "3 n: string",
      "3 n: string",
    ],
    // The second round of an argument that is looked at twice in each: it is kept while the next one is worked out.
    [
      "function one { return 1 }\nfunction tell(first, second) { return second }\nfor each in [1, 4242] {\n  tell(each, one())\n}\nexit",
      "3 [1, 4242] at []: string",
      "4 each: string",
    ],
    // Two that begin alike are two, however long they are.
    [
      `function size(word) { return 4242 }\nlet n = size("${"a".repeat(90)}") otherwise 1\nexit`,
      `2 size("${"a".repeat(74)}...: string`,
      `2 size("${"a".repeat(74)}...: string`,
    ],
    // What a function gives back, and a part of a value, deep in it too.
    ["function size { return 4242 }\nsay size()\nexit", "2 size(): string"],
    [
      "let shops = [{ price: 1 }, { price: 4242 }]\nlet copy = shops\nsay copy.length\nexit",
      "1 [{ price: 1 }, { price: 4242 }] at [].price: string",
      "1 { price: 4242 } at .price: string",
      "2 shops at [].price: string",
      "3 copy at [].price: string",
    ],
    [
      "let ages = dict{ ann: 4242 }\nlet copy = ages\nsay copy.length\nexit",
      "1 dict{ ann: 4242 } at []: string",
      "2 ages at []: string",
      "3 copy at []: string",
    ],
  ] as const;
  const found = [];
  for (const [source] of cases) {
    const report = await played(source);
    // Each comes before the player's first step.
    assert.deepEqual(
      report.findings.flatMap(({ way }) => way),
      [],
      source,
    );
    found.push([source, ...told(report)]);
  }
  assert.deepEqual(found, cases);
  const files = {
    "main.tease": 'global names = ["a"]\ngoto "other.tease"',
    "other.tease": "global ages = [4242]\nsay ages.length\nexit",
  };
  assert.deepEqual(told(await played(files)), ["1 [4242] at []: string", "2 ages at []: string"]);
});

test("says nothing where the compiler knows no kind, allows several, or made the value itself", async () => {
  for (const source of [
    'let either: integer | string = 1\neither = "a"\nif either == "a" { say either }\nexit',
    'let word: string? = null\nword = "a"\nsay word otherwise "none"\nexit',
    'let n = 1\nsay prose """\n  Two  spaces, ${n} number\n  and a new line.\n  """\nsay prose "One line"\nexit',
    'let kept: integer | string = load("kept", default: 1)\nsave "text" as "kept"\nsay "${kept}"\nexit',
    'let data = fromJson("{\\"a\\": [1, null, \\"b\\"]}", default: dict{})\nfor key, value in data { say toJson(value) }\nexit',
    'function kept(key, other) { return load(key, default: other) }\nsave "text" as "a"\nsay "${kept("a", 1)}"\nexit',
    'function same(value) { return value }\nsay same(1)\nsay same("one")\nsay same([1, 2]).length\nexit',
    'let total = 0\nfor each in [1, 2.5] { total += each }\nlet text = ""\ntext += "a"\nsay "${total} ${text}"\nexit',
    'let answer = askChoice "Which?", "One", "Two"\nsay "${answer}"\nexit',
    'let o = dict{ a: dict{ b: 2 } }\nfunction later(key) {\n  wait 1 ms\n  return key\n}\nif o["a"][later("b")] is integer { say "yes" }\nif o["x"][later("b")] is not integer { say "no" }\nexit',
  ])
    assert.deepEqual(told(await played(source, 100)), [], source);
  // Two lists at the same offsets of their files, which run in the first file.
  const files = {
    "main.tease": 'global ages = [123]\ngoto "other.tease"',
    "other.tease": 'global tags = ["a"]\nsay "${ages.length} ${tags.length}"\nexit',
  };
  assert.deepEqual(told(await played(files)), []);
  // Only whether the first steps lead somewhere is the compiler's own there: what the whole test gives is the script's.
  const waits =
    'let o = dict{ a: dict{ b: 2 } }\nfunction later(key) {\n  wait 1 ms\n  return key\n}\nlet ok = o["b"][later("c")] is integer\nsay "${ok}"\nexit';
  const { looks, alone } = (await playedIn(waits)).script.expected;
  const kept = looks.flatMap(({ kind, span }, look) =>
    kind === "temporary" && span.sl === 5 ? [[span.eo - span.so, alone[look]]] : [],
  );
  assert.deepEqual(kept, [
    ['o["b"]'.length, "made"],
    ['later("c")'.length, null],
    ['o["b"][later("c")] is integer'.length, null],
  ]);
});

test("plays the way of a wrong value again, and finds one that only another value from outside leads to", async () => {
  const script = (n: string) =>
    `let answer = askChoice "One", "Two"\nlet n = 1\nif answer == "Two" { n = ${n} }\nsay "\${n}"\nexit`;
  const first = await played(script("4242"));
  const [found] = first.findings;
  assert.deepEqual(
    [found!.at, found!.way, found!.replayed],
    ["main.tease:4", ['choose "Two"'], true],
  );
  assert.equal(
    found!.message,
    "`n` is text (string) here, where the compiler concluded a whole number (integer).",
  );
  assert.match(textOf(first), /The watch on values does not see: /u);
  // The checker does not follow what a player chose.
  assert.deepEqual(watch(first)!.expressions, { held: 3, made: 0, unknown: 2 });
  const states = ({ findings, earlier }: Report) => [
    ...findings.map(({ earlier: known }) => known),
    ...earlier.map(({ state }) => state),
  ];
  assert.deepEqual(states(await played(script("4242"), 0, { earlier: first })), [true]);
  assert.deepEqual(states(await played(script("2"), 0, { earlier: first })), ["gone"]);
  const off = await played(script("4242"), 60, { earlier: first, off: "values" });
  assert.deepEqual(
    [states(off), watch(off), inOlder(found!, off)],
    [["unsure"], undefined, "unclear"],
  );
  // Nor can a report say that it was asked for nothing.
  const { script: right, report } = await playedIn(script("2"), 0, { earlier: first });
  const replayed = { ...report.replayed, finds: 0 };
  const silent = { ...report, replayed, earlier: [], answers: {}, outcomes: [] };
  assert.notEqual(wrongWays(silent, right, [first]).length, 0);

  const outside = await played(
    `let data = fromJson("[1]", default: [])
let n = 1
if data[0] is boolean {
  let door = askChoice "Enter"
  let die = randomInteger(1..=6)
  n = 4242
} else {
  let answer = askChoice "One", "Two"
  let copy = data
  say "\${copy.length}"
}
say "\${n}"
exit`,
  );
  assert.deepEqual(
    outside.findings.map(({ at, changed, replayed, way }) => [at, changed, replayed, way]),
    [
      [
        "main.tease:12",
        { at: "main.tease:1", part: "[]", kind: "boolean", value: "true" },
        false,
        ['choose "Enter"'],
      ],
    ],
  );
  assert.match(
    textOf(outside),
    /FOUND value .*, after GOD put true into `\[\]` of what main\.tease:1 reads/u,
  );
  const [step] = outside.findings[0]!.steps;
  assert.equal(step!.line, 'main.tease: let door = askChoice "Enter"');
  assert.deepEqual(
    step!.draws.map((drawn) => [drawn!.kind, drawn!.line]),
    [["number", "main.tease: let die = randomInteger(1..=6)"]],
  );

  // A find that needs a value which GOD put in does not take the place of one that a player came to, nor its way.
  const either = (when: string) =>
    `let data = fromJson("[1]", default: [])\nlet n = 1\nlet answer = askChoice "One", "Another"\nif ${when} { n = 4242 }\nlet copy = data\nsay "\${n}"\nexit`;
  const players = await played(either('answer == "Another"'));
  const now = await played(either("data[0] is boolean"), 60, { earlier: players });
  assert.deepEqual(
    [now.findings.map(({ changed, earlier }) => [changed?.kind, earlier]), states(now).slice(1)],
    [[["boolean", false]], ["gone"]],
  );
  // Both are asked again apart: the one of GOD's value until such a play shows it, which no other can.
  const [again, mended] = [
    await played(either("data[0] is boolean"), 60, { earlier: now }),
    await played(either('answer == "Nobody"'), 60, { earlier: now }),
  ];
  assert.deepEqual(
    [again.findings[0]!.changed?.kind, states(again), states(mended).sort()],
    ["boolean", [true, "gone"], ["gone", "unsure"]],
  );
  const open = mended.earlier.find(({ state }) => state === "unsure")!;
  assert.match(open.why, /takes a value from outside that GOD had put in/u);
  const both = await played(either('answer == "Another" or data[0] is boolean'));
  assert.deepEqual(
    both.findings.map(({ changed, replayed, way }) => [changed, replayed, way]),
    [[undefined, true, ['choose "Another"']]],
  );
  // Nor does the checker let one stand for what a player comes to.
  const plain = await playedIn(either('answer == "Another"'), 0, { earlier: players });
  const changed = { at: "main.tease:1", part: "[]", kind: "boolean", value: "true" } as const;
  const findings = plain.report.findings.map((found) => ({ ...found, changed }));
  const wrongs = wrongWays({ ...plain.report, findings }, plain.script, [players]);
  assert.ok(wrongs.some((each) => /is wrong too, and not found/u.test(each)));
});

test("tells of a value from outside which part GOD had changed, so that a player finds the same by hand", async () => {
  const lines = (reads: string, when: string): string =>
    `${reads}\nlet n = 1\nlet go = askChoice "Go"\nif ${when} == "red" { n = 4242 }\nlet copy = data\nsay "\${n}"\nexit`;
  const json = (data: string): string =>
    `let data = fromJson(${JSON.stringify(data)}, default: [])`;
  const stored =
    'function kept(key) { return load(key, default: [[[1]]]) }\nlet data = kept("data")';
  for (const [when, part, data] of [
    ["data[0]", "[]", '["red"]'],
    ["data[0][0]", "[][]", '[["red"]]'],
  ] as const)
    for (const [reads, byHand] of [
      [json("[[[1]]]"), json(data)],
      [stored, `save ${data} as "data"\n${stored}`],
    ] as const) {
      const { script, report, plays } = await playedIn(lines(reads, when));
      const [found] = report.findings;
      const changed = { at: "main.tease:1", part, kind: "string", value: '"red"' };
      assert.deepEqual([report.findings.length, found!.changed], [1, changed], reads);
      const own = await played(lines(byHand, when));
      assert.deepEqual(
        own.findings.map(({ line, message, way }) => [line, message, way]),
        [[found!.line, found!.message, found!.way]],
        byHand,
      );
      // The checker holds that against what the script read, and the words of a way that was not played again too.
      for (const [name, change] of Object.entries({
        "another line": { changed: { ...changed, at: "main.tease:2" } },
        "another part": { changed: { ...changed, part: "" } },
        "another kind": { changed: { ...changed, kind: "number" } },
        "another value": { changed: { ...changed, value: '"blue"' } },
        "an answer that is not there": { way: ['choose "Never"'] },
        "a proof": { evidence: 2 },
      })) {
        const findings = [{ ...found!, ...change }];
        assert.equal(wrongWays({ ...report, findings }, script, [], plays).length, 1, name);
      }
    }
});

test("knows which of the lines that read alike left a wrong value", async () => {
  const script = (first: string, second: string, more = "") =>
    `let answer = askChoice "One", "Two"\nlet n = ${first}\nsay "\${n}"\nn = ${second}\nsay "\${n}"\n${more}exit`;
  const both = await played(script("4242", "4242"));
  const lines = ({ findings }: Report) =>
    findings.map(({ at, earlier }) => `${at} ${earlier ? "known" : "new"}`).sort();
  assert.deepEqual(lines(both), ["main.tease:3 new", "main.tease:5 new"]);
  const again = await played(script("4242", "4242"), 0, { earlier: both });
  assert.deepEqual(lines(again), ["main.tease:3 known", "main.tease:5 known"]);
  // Two that begin at one place, and two at others.
  const twice = 'let n: integer? = 4242\nsay "${n otherwise 2} and ${n}"\nexit';
  const known = Array.from({ length: 3 }, () => "main.tease:2 known");
  assert.deepEqual(lines(await played(twice, 0, { earlier: await played(twice) })), known);
  // Such a replay is no play of the search, so the watch on kinds counts nothing of it.
  const without = await played(script("4242", "4242"), 0, { earlier: both, off: "values" });
  assert.deepEqual(again.watches[1], without.watches[1]);
  const mended = await played(script("1", "4242"), 0, { earlier: both });
  assert.deepEqual(
    [lines(mended), mended.earlier.map(({ state }) => state)],
    [["main.tease:5 known"], ["gone"]],
  );
  assert.deepEqual(both.findings.map((found) => inOlder(found, mended)).sort(), ["gone", "same"]);
  // With another number of them, which of them it was is not known; what its way shows now is a find of its own.
  const third = await played(script("1", "4242", 'say "${n}"\n'), 0, { earlier: both });
  assert.deepEqual(
    [
      lines(third),
      third.earlier.map(({ state }) => state),
      both.findings.map((found) => inOlder(found, third)),
    ],
    [
      ["main.tease:5 new", "main.tease:6 new"],
      ["unsure", "unsure"],
      ["like", "like"],
    ],
  );
});

test("knows a wrong value again wherever its way now shows it, and calls it gone or the same only at that very look", async () => {
  const [ask, more] = ['let first = askChoice "One"', 'let second = askChoice "Two"'];
  const read = ["let n = 4242", 'say "${n}"'];
  const all = (...lines: string[]) => [...lines, "exit"].join("\n");
  const tell = (...lines: string[]) =>
    all('function tell(count) { say "${count}" }', ask, ...lines);
  const door = (how: "call" | "goto", n: string) => ({
    "main.tease": all(ask, `${how} "door.tease"`),
    "door.tease": [`let n = ${n}`, 'say "${n}"', how === "call" ? "end" : "exit"].join("\n"),
  });
  /** A call over three lines, of which only the first says where it is. */
  const got = (gives: string, word = "door", ...others: string[]) =>
    all(
      "function pick(word) {",
      '  let data = fromJson("[1]", default: [])',
      "  let one = data[0]",
      `  return ${gives}`,
      "}",
      ask,
      ...others,
      "let got = pick(",
      `  "${word}"`,
      ")",
    );
  const long = "The upstairs bedroom, whose key is hidden inside the largest flower pot, near the ";
  const data = 'let data = fromJson("[1]", default: [])';
  const bell = all(
    "let rung = false",
    'function hang(who) { showPermanentButton "Bell" { rung = true } }',
    "hang(1)",
    'showButton "Go"',
    "if not rung { exit }",
    ...read,
  );
  for (const [name, before, now, states, sets] of [
    [
      "it comes before the last answer",
      all(ask, more, ...read),
      all(ask, ...read, more),
      ["known", "unsure"],
      "like",
    ],
    [
      "the last answer no longer fits",
      all(ask, more, ...read),
      all(ask, ...read, 'let second = askChoice "Three"'),
      ["known", "unsure"],
      "like",
    ],
    ["nothing changed", tell("tell(4242)"), tell("tell(4242)"), ["known"], "same"],
    ["the block of a button from a function comes before it", bell, bell, ["known"], "same"],
    [
      "another call comes first",
      tell("tell(4242)"),
      tell("tell(1)", more, "tell(4242)"),
      ["unsure"],
      "unsure",
    ],
    [
      "another call shows it",
      tell("tell(4242)"),
      tell("tell(1)", "tell(4242)"),
      ["known", "unsure"],
      "like",
    ],
    [
      "the call left a right value",
      tell("let n = 4242", "tell(n)"),
      tell("let n = 1", "tell(n)"),
      ["gone"],
      "gone",
    ],
    [
      "its kind is not known any more",
      all(ask, ...read),
      all(data, ask, "let n = data[0]", read[1]!),
      ["unsure"],
      "unsure",
    ],
    ["it is of another wrong kind", got("4242"), got("4243"), ["new", "unsure"], "like"],
    [
      "it says other words, far on",
      got("4242", `${long}door`),
      got("1", `${long}gate`),
      ["unsure"],
      "unsure",
    ],
    [
      "it says the same with another blank",
      got("4242", "red door"),
      got("1", "red  door"),
      ["unsure"],
      "unsure",
    ],
    ["it is right now", got("{ a: 4242, b: 2 }"), got("{ a: 1, b: 2 }"), ["gone"], "gone"],
    [
      "it comes from outside now",
      got("4242"),
      got('load "${word}", default: 1'),
      ["unsure"],
      "unsure",
    ],
    [
      "another part is wrong now",
      got("{ a: 4242, b: 2 }"),
      got("{ a: 1, b: 4242 }"),
      ["new", "new", "unsure"],
      "like",
    ],
    [
      "a part is not known any more",
      got("{ a: 4242, b: 2 }"),
      got("{ a: 1, b: one }"),
      ["unsure"],
      "unsure",
    ],
    [
      "another wrong value comes before it",
      got("4242"),
      got("4242", "door", "let n = 4242", "let copy = n"),
      ["known", "new"],
      "same",
    ],
    [
      "its file is called now",
      door("goto", "4242"),
      door("call", "4242"),
      ["known", "unsure"],
      "like",
    ],
    [
      "its file is called now, and right",
      door("goto", "4242"),
      door("call", "1"),
      ["unsure"],
      "unsure",
    ],
    ["its file was called", door("call", "4242"), door("goto", "1"), ["unsure"], "unsure"],
    [
      "it has more parts than are looked at",
      got("[4242]"),
      got(`[${Array.from({ length: 600 }, (_, at) => at).join(", ")}]`),
      ["unsure"],
      "unsure",
    ],
  ] as const) {
    const from = await played(before);
    const findings = from.findings.filter(({ line }) => /say|got/u.test(line!));
    assert.equal(findings.length, 1, name);
    const earlier = { ...from, findings };
    const { script, report } = await playedIn(now, 0, { earlier });
    const [found] = findings;
    /** Whether the checker lets the report say so. */
    const passes = (state: "same" | "gone"): boolean =>
      wrongWays(
        { ...report, findings: [], earlier: [{ ...found!, state, why: "", added: [] }] },
        script,
      ).length === 0;
    assert.deepEqual(
      [
        [
          ...report.findings.map((each) => (each.earlier === true ? "known" : "new")),
          ...report.earlier.map((past) => past.state),
        ].sort(),
        inOlder(found!, report),
        passes("gone"),
        passes("same"),
      ],
      [states, sets, sets === "gone", sets === "same"],
      name,
    );
  }
});

test("asks a lost save and a wrong value on one way each of its own watch", async (context) => {
  const { exportSave } = GeneratedRuntimeSession.prototype;
  context.mock.method(
    GeneratedRuntimeSession.prototype,
    "exportSave",
    function (this: GeneratedRuntimeSession): string {
      const save = exportSave.call(this);
      if (!save.includes("535353")) return save;
      const { code, state } = JSON.parse(save);
      return writeSave(code, { ...state, nextActionId: 1 });
    },
  );
  const lines =
    'let first = askChoice "One"\nlet n = 4242\nlet kept = 535353\nsay "${n}"\nwait 1 s\nexit';
  const from = await played(lines, 5);
  assert.deepEqual([...new Set(from.findings.map(({ kind }) => kind))].sort(), ["save", "value"]);
  const again = await played(lines, 0, { earlier: from });
  assert.deepEqual(new Set(from.findings.map((found) => inOlder(found, again))), new Set(["same"]));
});

test("the checker refuses a wrong value that was not left there, then, by those calls or of that kind", async () => {
  const lines = [
    'function tell(count) { say "${count}" }',
    'let first = askChoice "One"',
    "tell(1)",
    "tell(4242)",
    "exit",
  ];
  const { script, report } = await playedIn(lines.join("\n"));
  const [found] = report.findings.filter(({ line }) => /say/u.test(line!));
  const { look } = found!;
  const [caller] = look!.by!;
  assert.deepEqual([look!.step, look!.nth, look!.by!.length], [1, 2, 1]);
  const column = found!.column! + 1;
  for (const [name, change] of Object.entries({
    "its line": { at: "main.tease:2" },
    "its place in the line": { column },
    "its place in the line, both times": { column, look: { ...look!, column } },
    "which of two lines": { twin: "1 of 2" },
    "its kind": { part: "number" },
    "its words": { look: { ...look!, of: "0123456789ab" } },
    "its step": { look: { ...look!, step: 2 } },
    "how many came before it": { look: { ...look!, nth: 1 } },
    "its call": { look: { ...look!, by: [{ ...caller!, line: "main.tease: tell(1)" }] } },
    "that its call is not known": { look: { ...look!, by: null } },
  }))
    assert.equal(
      wrongWays({ ...report, findings: [{ ...found!, ...change }] }, script).length,
      1,
      name,
    );
});

test("shortens the ways of the first 12 wrong values, and of every other find", async () => {
  const lines = [
    'let answer = askChoice "Old A", "Old B"',
    'if answer == "Old A" { let other = askChoice "New A", "New B" }',
    "let n = 4242",
    `say "${"${n} ".repeat(12)}"`,
    // The ways to those end here, so that none of them shows the next one by a shorter way.
    'showButton "On"',
    "let last = 4242",
    'say "${last}"',
    "let divisor = 0",
    'say "${10 / divisor}"',
    "exit",
  ];
  const { findings } = await played(lines.join("\n"), 3);
  const lengths = findings.map(({ kind, way }) => `${kind} ${way.length}`);
  assert.deepEqual(lengths, [...Array.from({ length: 12 }, () => "value 1"), "value 3", "crash 2"]);
});

test("says of a script that does not compile what the compiler says", async () => {
  await assert.rejects(played('let n: integer = "a"\nexit'), /^Error: TS/u);
});
