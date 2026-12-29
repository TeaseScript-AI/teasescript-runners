import assert from "node:assert/strict";
import baseTest from "node:test";

import type { SayExpression } from "../../src/ast.js";
import { parse } from "../../src/parser.js";
import { syntaxNodes } from "../../src/parser/syntax-nodes.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// V30 §37: a mode word is an ordinary name where the complete `say` value parses without a modifier, and `instant` is
// the pacing where it fills that place. What stands behind the message changes neither.

function firstSay(source: string): SayExpression {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, [], source);
  const say = [...syntaxNodes(program)].find((node) => node.kind === "sayExpression");
  assert.ok(say, source);
  // EVIDENCE: invariant: `sayExpression` is the `kind` of `SayExpression` alone.
  return say as SayExpression;
}

test("a message ends the same way before everything that may stand behind it", () => {
  const places: readonly ((say: string) => string)[] = [
    (say) => `let r = ${say}`,
    (say) => `if go { let r = ${say} }`,
    (say) => `let r = (${say})`,
    (say) => `let r = [${say}]`,
    (say) => `let r = [${say}, b]`,
    (say) => `let r = f(${say}, b)`,
    (say) => `let r = f(one: ${say}, two: b)`,
    (say) => `let r = { line: ${say} }`,
    (say) => `let r = { line: ${say}, size: 4 }`,
    (say) => `say """\${first == ${say}}"""`,
    (say) => `if first == ${say} { exit }`,
    (say) => `while first != ${say} {\n    exit\n}`,
    (say) => `save ${say} as "line"`,
    // Before the block of a command, a label or `times`, whatever follows the command (V30 §22, §27, §28).
    (say) => `let r = [showPermanentButton first == ${say} { exit }]`,
    (say) => `let r = [showPermanentButton first == ${say} { exit }, b]`,
    (say) => `let r = [timer async showButton first == ${say} { exit }]`,
    (say) => `let r = [timer async showButton first == ${say} "Count"]`,
    (say) => `let r = [playAudio async askText first == ${say} { finish { exit } }]`,
    (say) => `playAudio(file: "a.mp3", repeat: askInteger first == ${say} times)`,
  ];
  for (const place of places) {
    const paced = firstSay(place("say prose -score, 1 s"));
    assert.equal(paced.presentation, null, place("…"));
    assert.equal(paced.value.kind, "binaryExpression", place("…"));
    assert.equal(firstSay(place('say "Hi", instant')).pacing, "instant", place("…"));
  }
  // With a text behind it, the word is still the mode, also where that text is taken from a list (V30 §16) or is a
  // pattern with a `,` or a name in it (V30 §8).
  const texts = [
    '"Hi"',
    "[]",
    '["Hi", "Bo"][0]',
    '[\n    "Hi",\n    "Bo"\n][0]',
    "/one, two, three/",
    "/hello, agent: (.*)/i",
    "/please (say hello, agent: Eve)/i",
  ];
  for (const text of texts)
    assert.notEqual(firstSay(`let r = [say prose ${text}, instant, b]`).presentation, null, text);
  for (const text of [...texts, "/one] b/i"]) {
    const [statement] = parse(`say prose ${text}, instant`).program.statements;
    assert.ok(statement?.kind === "sayStatement", text);
    assert.notEqual(statement.presentation, null, text);
  }
  assert.equal(firstSay("let r = [say prose / 2\n    , 1 s, b]").presentation, null);
  assert.equal(firstSay("if first == say prose { exit }").presentation, null);
});

test("a wrapped message in a list says and waits what it does alone", () => {
  const plan = compileValidPlan(
    [
      "let prose = 10",
      "let score = 2",
      "let instant = 4 s",
      "let lines = [say prose",
      "    -score",
      "    , instant",
      '    , say("Next", 1 s)]',
      "exit",
    ].join("\n"),
  );
  const result = firstStop(plan, { seed: 1 });
  // The first wait is the one behind the second message.
  assert.equal(result.status, "waiting");
  assert.deepEqual(saidTexts(result.events), ["8", "Next"]);
  const first = result.events.find((event) => event.kind === "say");
  assert.ok(first?.kind === "say");
  assert.equal(first.presentation.kind, "bubble");
});

test("a value behind a message's comma is its pacing, also one that a command gives", () => {
  for (const place of [
    (say: string) => `let r = later(${say})`,
    (say: string) => `let r = [showPermanentButton first == ${say} { exit }, b]`,
  ])
    for (const comma of [", ", ",\n    ", "\n    , ", "\n    ,\n    "]) {
      const source = place(`say "Hi"${comma}askInteger("Seconds?") * 1 s`);
      const { pacing } = firstSay(source);
      assert.ok(pacing !== null && pacing !== "instant", source);
      assert.equal(pacing.kind, "binaryExpression", source);
    }
});

test("a trailing comma behind a message misses its pacing, also where the text starts with a mode or skip word", () => {
  for (const source of [
    'let r = [say prose + "!",]',
    'let r = [say prose\n    + "!",]',
    "let r = [say prose\n    ,]",
    'let r = f(say skippable\n    + "!",)',
    'let r = { line: say prose\n    + "!",\n}',
    'let r = dict{ "line": say prose\n    + "!"\n    , }',
  ])
    assert.deepEqual(
      parse(`${source}\nexit`).diagnostics.map(({ code, message }) => [code, message]),
      [["TSP012", "Expected a pacing value after ','."]],
      source,
    );
});

test("a named part behind a message without pacing gets one error, which says how to end the message", () => {
  const object = (say: string) => `let r = { line: ${say}, size: 4 }`;
  const places: readonly ((say: string) => string)[] = [
    object,
    (say) => `let r = {\n    line: ${say}\n    , size: 4\n}`,
    (say) => `let r = {\n    line: ${say},\n    size: 4\n}`,
    (say) => `let r = dict{ "line": ${say}, "size": 4 }`,
    (say) => `let r = dict{ "line": ${say}, [key]: 4 }`,
    (say) => `let r = dict{ "line": ${say}, "lap \${lap("a")}": 4 }`,
    (say) => `let r = f(one: ${say}, two: 5)`,
    // The options of a command that stands in the brackets, and those of a media call (V30 §19, §20, §21, §22, §28).
    (say) => `let r = [showButton first == ${say}, timeout: 1 s]`,
    (say) => `let r = [showPermanentButton first == ${say}, persist: true { exit }]`,
    (say) => `let r = (askInteger first == ${say}, hint: "seconds")`,
    (say) => `let r = (askChoice a: first == ${say}, b: "Other")`,
    (say) => `let r = (askChoice 1: first == ${say}, 2: "Other")`,
    (say) => `playAudio(file: "door.mp3", repeat: first == ${say}, async: true)`,
    // A message further in changes nothing about the reading around it, which has an index (V30 §16).
    (say) => `let r = [say prose[f(a: ${say}, b: 1)], instant, c]`,
    (say) => `let r = [say prose[0], f(a: ${say}, b: 2)]`,
  ];
  for (const [place, message, example, bounded] of [
    ...places.map((place) => [place, 'say "Hi"', 'say("Hi")', 'say("Hi")'] as const),
    [object, "say prose", 'say("Hi")', "say(prose)"],
    [object, 'say prose[0] == say "Hi"', 'say("Hi")', 'say(prose[0] == say "Hi")'],
    // One comma, and the outer message is the one to end before it.
    [object, 'say prose a == say "Hi"', 'say prose() ("Hi")', 'say prose() (a == say "Hi")'],
    // The words before the text stay in front of the parentheses, a mode with its own (V30 §37).
    [object, 'say bubble "Hi"', 'say bubble() ("Hi")', 'say bubble() ("Hi")'],
    [
      object,
      'say prose skippable "Hi"',
      'say prose() skippable ("Hi")',
      'say prose() skippable ("Hi")',
    ],
    [object, 'say unskippable "Hi"', 'say unskippable ("Hi")', 'say unskippable ("Hi")'],
  ] as const) {
    const source = place(message);
    const { diagnostics } = parse(`${source}\nlet next = 1`);
    assert.deepEqual(
      diagnostics.map(({ code, message, span }) => [code, message, span.start.offset]),
      [
        [
          "TSP012",
          `The comma after the text of a 'say' starts its pacing. To end the message before the comma, put the text in parentheses, as in '${example}'.`,
          source.indexOf(",", source.indexOf(message)),
        ],
      ],
      source,
    );
    assert.deepEqual(parse(place(bounded)).diagnostics, [], place(bounded));
  }
  // The parts behind it are read, and their errors reported.
  for (const [source, codes] of [
    ['let r = { line: say "Hi", size: 4, weight = 5 }', ["TSP012", "TSP005"]],
    ['let r = { line: say "Hi", size = 4 }', ["TSP012", "TSP005"]],
    ['let r = f(say "Hi", two = 5)', ["TSP012", "TSP005"]],
    ['let r = (askText first == say "Hi", hnit: "x")', ["TSP012", "TSP032"]],
    // An error in front of it keeps its own answer.
    ['if a = f(b: g(c: say "Hi", two: 5)) { exit }', ["TSP018", "TSP012"]],
    ['Say f(a: say "Hi", two: 5)', ["TSP001", "TSP012"]],
    // Outside brackets the next line is a statement (V30 §1).
    ['say "Hi",\nshowBox "x"', ["TSP012", "TSP001"]],
  ] as const)
    assert.deepEqual(
      parse(source).diagnostics.map((diagnostic) => diagnostic.code),
      codes,
      source,
    );
});

test("parentheses around the text are not advised where the part behind the comma would not fit after them", () => {
  for (const source of [
    'let r = [say "Hi", size: 4]',
    'let r = f((say "Hi", delay: 4 s))',
    'let r = f(rows[say "Hi", delay: 4 s])',
    'let r = say(say "Hi", delay: 4 s)',
    // Only a dict takes such a key (V30 §40), and only a choice a number.
    'let r = f(say "Hi", "delay": 4 s)',
    'let r = f(say "Hi", ["delay"]: 4 s)',
    'let r = { line: say "Hi", "delay": 4 s }',
    'let r = dict{ line: say "Hi", 2: 4 s }',
  ])
    assert.equal(
      parse(source).diagnostics[0]?.message,
      "The comma after the text of a 'say' starts its pacing: a duration, as in '2 s', or 'instant'.",
      source,
    );
  // The button's own option, for which it has an error of its own.
  const [first] = parse('let r = { line: say showButton "Go", timeout = 5 s }').diagnostics;
  assert.ok(first);
  assert.match(first.message, /^In the options of a button, ':' stands between a name/u);
});
