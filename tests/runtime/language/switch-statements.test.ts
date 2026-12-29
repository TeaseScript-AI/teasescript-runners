import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { freshPlay, playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function says(source: string, warnings: readonly string[] = []): string[] {
  return playValid(source, { warnings }).said;
}

function diagnostics(source: string): string[] {
  const result = compileSource(source);
  assert.equal(result.plan, null);
  return result.diagnostics.map(
    (item) => `${item.code} ${item.span.start.line + 1}:${item.span.start.column + 1}`,
  );
}

test("runs the first case with a matching value, or default", () => {
  const source = [
    "function react(action) {",
    "  switch action {",
    '    case "open", "unlock" { say "door" }',
    '    case "leave" { say "bye" }',
    '    default { say "nothing" }',
    "  }",
    "}",
    'for action in ["open", "unlock", "leave", "dance"] { react(action) }',
    "switch (3) {",
    '  case 1 { say "never" }',
    "}",
    'say "after"',
    "exit",
  ].join("\n");

  // `case 1` on 3 never runs (TSV065).
  assert.deepEqual(says(source, ["TSV065"]), ["door", "door", "bye", "nothing", "after"]);
});

test("matches literal kinds by == and declared speakers by identity", () => {
  const source = [
    "speaker vera {}",
    "speaker guest {}",
    "let who = guest",
    'switch who { case vera { say "vera" } case guest { say "guest" } }',
    "let pause = 5 s",
    'switch pause { case 5000 ms { say "five seconds" } }',
    'switch -1 s { case -1000 ms { say "minus one second" } }',
    // A function result hides the null, which assignment narrowing would otherwise know.
    "function noReply: string? { return null }",
    "let reply: string? = noReply()",
    'switch reply { case null { say "no reply" } case "yes" { say "yes" } }',
    'switch 2.0 { case 2 { say "two" } }',
    'switch true { case false { say "off" } case true { say "on" } }',
    "exit",
  ].join("\n");

  // `case vera` on `guest` and `case false` on `true` never run (TSV065).
  assert.deepEqual(says(source, ["TSV065", "TSV065"]), [
    "guest",
    "five seconds",
    "minus one second",
    "no reply",
    "two",
    "on",
  ]);
});

test("matches a number range by its bounds, including numbers that are not whole", () => {
  const source = [
    "for score in [-1, 0, 3.5, 4, 7.99, 8, 10, 10.5] {",
    "  switch score {",
    '    case -3..0 { say "negative" }',
    '    case 0..4 { say "low" }',
    '    case 4..8 { say "medium" }',
    '    case 8..=10 { say "high" }',
    '    default { say "out" }',
    "  }",
    "}",
    "exit",
  ].join("\n");

  assert.deepEqual(says(source), [
    "negative",
    "low",
    "low",
    "medium",
    "medium",
    "high",
    "high",
    "out",
  ]);
});

test("a range case never matches a value that is not a number, whatever the case order", () => {
  const source = [
    "function none: number? { return null }",
    "let missing: number? = none()",
    'switch missing { case 0..4 { say "low" } case null { say "none" } }',
    "function describe(value) {",
    "  switch value {",
    '    case 0..=4 { say "low" }',
    '    case "four" { say "word" }',
    '    default { say "other" }',
    "  }",
    "}",
    'describe("four")',
    "describe(true)",
    "describe(4 s)",
    "exit",
  ].join("\n");

  assert.deepEqual(says(source, ["TSV078", "TSV078"]), ["none", "word", "other", "other"]);
});

test("evaluates the switched expression once and never falls through", () => {
  const source = [
    "let calls = 0",
    "function next {",
    "  calls += 1",
    "  return calls",
    "}",
    "switch next() {",
    '  case 0 { say "zero" }',
    '  case 2 { say "two" }',
    "  case 1 {",
    "    calls = 2",
    '    say "one"',
    "  }",
    '  default { say "other" }',
    "}",
    "say calls",
    "exit",
  ].join("\n");

  assert.deepEqual(says(source), ["one", "2"]);
});

test("case blocks resume from a save and keep return, break, and continue semantics", async () => {
  const scenarios = [
    {
      source: [
        "function grade(score) {",
        "  switch score {",
        '    case 0..5 { return "low" }',
        "    case 5..=10 {",
        "      wait 1 s",
        '      return "high"',
        "    }",
        "  }",
        '  return "out of range"',
        "}",
        "say grade(3)",
        "say grade(10)",
        "say grade(11)",
        "exit",
      ].join("\n"),
      expected: ["low", "high", "out of range"],
      warnings: ["TSV078", "TSV078"],
    },
    {
      source: [
        "for n in 1..=5 {",
        "  switch n {",
        "    case 2 { continue }",
        "    case 4 { break }",
        "    default { wait 1 s }",
        "  }",
        "  say n",
        "}",
        'say "done"',
        "exit",
      ].join("\n"),
      expected: ["1", "3", "done"],
      warnings: [],
    },
  ];
  for (const { source, expected, warnings } of scenarios) {
    const { events } = await playContinued(source, { seed: 3, warnings });
    assert.deepEqual(
      events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      expected,
    );
    assert.equal(events.at(-1)?.kind, "exit");
  }
});

test("a switch on a pending compact interaction resumes from a save", async () => {
  const scenarios = [
    {
      source: [
        'switch askChoice "Stay", "Leave" {',
        '  case "Stay" { say "staying" }',
        '  case "Leave" { say "leaving" }',
        "}",
        "exit",
      ],
      interactionKind: "choice",
      payload: { kind: "selectedOption", optionIndex: 1 },
      expected: ["leaving"],
    },
    {
      source: [
        "switch askNumber {",
        '  case 0..3 { say "few" }',
        '  default { say "many" }',
        "}",
        "exit",
      ],
      interactionKind: "number",
      payload: { kind: "submittedText", submittedText: "2.5" },
      expected: ["few"],
    },
  ] as const;
  for (const { source, interactionKind, payload, expected } of scenarios) {
    const { session, restore } = await freshPlay(source.join("\n"));
    session.run();
    const restored = restore(session.exportSave());
    const action = restored.view().foregroundAction;
    assert.ok(action?.kind === "interaction");
    const answered = restored.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind,
      payload,
    });
    const events = [...answered.events, ...restored.run().events];
    assert.equal(restored.view().status, "halted");
    assert.deepEqual(
      events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      expected,
    );
  }
});

test("a range test in an external plan is refused unless its right operand is a range", () => {
  const plan = compileValidPlan('switch 2 { case 1..3 { say "in" } }\nexit');
  const conditional = plan.instructions.find((instruction) => instruction.kind === "jumpIfFalse");
  assert.ok(
    conditional?.kind === "jumpIfFalse" &&
      conditional.condition.kind === "binary" &&
      conditional.condition.operator === "in",
  );
  assert.equal(validateInstructionPlan(plan).valid, true);
  const malformed = structuredClone(plan);
  const malformedConditional = malformed.instructions[plan.instructions.indexOf(conditional)];
  assert.ok(
    malformedConditional?.kind === "jumpIfFalse" &&
      malformedConditional.condition.kind === "binary",
  );
  // EVIDENCE: fixture: the guard above exposes the readonly operand of this deep clone for malformed-plan input.
  (malformedConditional.condition as { right: unknown }).right = {
    kind: "literal",
    value: 3,
    span: malformedConditional.condition.span,
  };
  assert.deepEqual(
    validateInstructionPlan(malformed).errors.map(({ message }) => message),
    ["The right operand of 'in' is a range."],
  );
});

test("the block after a switch subject or cue position ends only an ungrouped compact interaction", () => {
  for (const source of [
    'switch askNumber "How many?" { case 1 {} }\nexit',
    'switch (askNumber { hint: "Number" }.hint) { case 1 {} }\nexit',
    'playAudio "a" {\n  at (askNumber { hint: "Number" }.hint) * 1 s {}\n}\nexit',
  ]) {
    assert.deepEqual(compileSource(source).diagnostics, [], source);
  }
});

test("reports malformed switch structure", () => {
  assert.deepEqual(diagnostics("switch 1 {\n  default {}\n  case 1 {}\n}"), ["TSP038 3:3"]);
  assert.deepEqual(diagnostics("switch 1 {\n  case 1 {}\n  default {}\n  default {}\n}"), [
    "TSP038 4:3",
  ]);
  assert.deepEqual(diagnostics('switch 1 {\n  say "hi"\n  case 1 {}\n}'), ["TSP038 2:3"]);
  assert.deepEqual(diagnostics("switch {\n  case 1 {}\n}"), ["TSP012 1:8"]);
  assert.deepEqual(diagnostics("switch 1 {\n  case {}\n  case 2 {}\n}"), ["TSP012 2:8"]);
  // A missing `{` or clause block keeps the rest of the switch and its enclosing block intact.
  assert.deepEqual(diagnostics('if true {\n  switch 1\n    case 1 {}\n  }\n  say "inside"\n}'), [
    "TSP018 2:11",
  ]);
  assert.deepEqual(
    diagnostics('if true {\n  switch 1 {\n    case 1\n    case 2 {}\n  }\n  say "inside"\n}'),
    ["TSP018 4:5"],
  );
});

test("a function ends at a switch only when a default and every case return", () => {
  const resultType = (cases: string) =>
    compileSource(
      [
        "function grade(score) {",
        "  switch score {",
        "    case 0..5 { return 1 }",
        cases,
        "  }",
        "}",
        "let text: string = grade(3)",
        "exit",
      ].join("\n"),
    ).diagnostics.map((item) => item.message);

  // The mismatch message names the function's result type, which is nullable only when it may end without `return`.
  assert.match(resultType("    default { return 2 }").join(), /a whole number \(integer\)\. /);
  assert.match(
    resultType("    case 5..=10 { return 2 }").join(),
    /a whole number \(integer\) or null\./,
  );
});

test("rejects case values that are not literals, speakers, or number ranges", () => {
  const source = [
    "let limit = 3",
    "switch limit {",
    "  case limit {}",
    "  case limit + 1 {}",
    "  case 1..limit {}",
    "  case 5..5 {}",
    "  case 6..1 {}",
    "}",
    'switch "a" {',
    '  case "${limit}" {}',
    "}",
  ].join("\n");

  assert.deepEqual(diagnostics(source), [
    "TSV047 3:8",
    "TSV047 4:8",
    "TSV047 5:8",
    "TSV047 6:8",
    "TSV047 7:8",
    "TSV047 10:8",
  ]);
  const messages = compileSource(source).diagnostics.map((item) => item.message);
  assert.equal(
    messages[3],
    "The range 5..5 excludes its end, so it contains no numbers. Write case 5, or 5..=5 to include the end.",
  );
  assert.equal(
    messages[4],
    "The range 6..1 contains no numbers: a range never counts down. Put the lower bound first, as in 1..6 or 1..=6.",
  );
});

test("rejects repeated and overlapping case values on the later value", () => {
  const source = [
    "speaker vera {}",
    "function check(value) {",
    "  switch value {",
    '    case "a", "b" {}',
    '    case "a" {}',
    "    case 1..5 {}",
    "    case 4 {}",
    "    case 2.0, 2 {}",
    "    case 0..=1 {}",
    "    case 5..8 {}",
    "    case 7..=9 {}",
    "    case vera, vera {}",
    "    case -1 s, -1000 ms {}",
    "  }",
    "}",
  ].join("\n");

  assert.deepEqual(diagnostics(source), [
    "TSV048 5:10",
    "TSV048 7:10",
    "TSV048 8:10",
    "TSV048 8:15",
    "TSV048 9:10",
    "TSV048 11:10",
    "TSV048 12:16",
    "TSV048 13:16",
  ]);
  const message = compileSource(source).diagnostics.find((item) => item.span.start.line === 6);
  assert.equal(
    message?.message,
    "The case value 4 overlaps 1..5 on line 6. Each value may match only one case. Change or remove one of them.",
  );
});

test("a speaker case is a speaker even in a function called before the speaker is declared", () => {
  const source = [
    "speaker vera {}",
    "function greet {",
    "  switch vera {",
    '    case guest { say "guest" }',
    '    default { say "vera" }',
    "  }",
    "}",
    "if false { greet() }",
    "speaker guest {}",
    "greet()",
    "exit",
  ].join("\n");

  // The call in `if false` is checked before the speaker is declared, though it never runs, and `case guest` on `vera`
  // never runs (TSV065).
  assert.deepEqual(says(source, ["TSV065", "TSV065"]), ["vera"]);
  // A speaker case on a number is only a warning (V30 §32); the diagnostics table names TSV049 (#6416).
  compileValidPlan("speaker vera {}\nswitch 1 { case vera {} }\nexit", {}, ["TSV078"]);
});

test("rejects case values whose type can never match the switched value's known type", () => {
  const source = [
    "speaker vera {}",
    "let count = 3",
    'let mood = "calm"',
    "switch count {",
    '  case "3" {}',
    "  case null {}",
    "  case vera {}",
    "  case 3.0 {}",
    "}",
    "switch mood {",
    "  case 1..5 {}",
    "  case true {}",
    "}",
    "exit",
  ].join("\n");

  assert.deepEqual(diagnostics(source), [
    "TSV049 5:8",
    "TSV049 6:8",
    "TSV049 7:8",
    "TSV049 11:8",
    "TSV049 12:8",
  ]);
  assert.equal(
    compileSource(source).diagnostics[0]?.message,
    "This case can never match: 'count' is a whole number (integer), but \"3\" is text (string). " +
      "Use a case value of the same type.",
  );
});

test("type cases test the switched value's type and narrow the switched variable", () => {
  const source = [
    "function describe(answer: integer | string?) {",
    "  switch answer {",
    '    case null { say "none" }',
    '    case is integer { say "number ${answer + 1}" }',
    '    default { say "text ${answer.length}" }',
    "  }",
    "}",
    "function kind(value) {",
    "  switch value {",
    '    case is not integer | string { say "other" }',
    '    case is integer { say "integer" }',
    '    default { say "string" }',
    "  }",
    "}",
    "describe(null)",
    "describe(4)",
    'describe("abc")',
    "kind(true)",
    "kind(2)",
    'kind("x")',
    "kind(2.5)",
    "exit",
  ].join("\n");

  assert.deepEqual(says(source), [
    "none",
    "number 5",
    "text 3",
    "other",
    "integer",
    "string",
    "other",
  ]);
  // `default` knows only what the cases above did not take: here text, so `+ 1` is a type error.
  const leftover = compileSource(
    "function f(x: integer | string) {\n  switch x {\n    case is integer { }\n    default { say x + 1 }\n  }\n}\nexit",
  );
  assert.deepEqual(
    leftover.diagnostics.map((item) => item.code),
    ["TSV043"],
  );
});

test("a case that can never match is a warning that does not block the script", () => {
  const warnings = (source: string) => {
    const result = compileSource(source);
    assert.notEqual(result.plan, null, source);
    return result.diagnostics.map(
      (item) =>
        `${item.severity} ${item.code} ${item.span.start.line + 1}:${item.span.start.column + 1}`,
    );
  };
  const inFunction = (subject: string, cases: string) =>
    `function f(x: ${subject}) {\n  switch x {\n${cases}\n  }\n}\nexit`;

  assert.deepEqual(warnings(inFunction("integer", "    case is string { }")), [
    "warning TSV046 3:10",
  ]);
  assert.deepEqual(warnings(inFunction("integer", "    case is not integer { }")), [
    "warning TSV046 3:10",
  ]);
  assert.deepEqual(
    warnings(inFunction("integer | string", "    case is integer { }\n    case is integer { }")),
    ["warning TSV046 4:10"],
  );
  assert.deepEqual(
    warnings(inFunction("integer | string", "    case is integer { }\n    case 5 { }")),
    ["warning TSV046 4:10"],
  );
});

test("a type case names its fix when it is not one type", () => {
  assert.deepEqual(diagnostics('switch 5 {\n  case is "open" { }\n}'), ["TSP021 2:11"]);
  assert.deepEqual(diagnostics('switch 5 {\n  case is integer, "x" { }\n}'), ["TSP038 2:18"]);
});

test("a type case block resumes from a save", async () => {
  const { events } = await playContinued(
    [
      "function f(value) {",
      "  switch value {",
      "    case is integer {",
      "      wait 1 s",
      "      say value + 1",
      "    }",
      '    default { say "other" }',
      "  }",
      "}",
      "f(3)",
      'f("x")',
      "exit",
    ].join("\n"),
    { seed: 3 },
  );

  assert.deepEqual(
    events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["4", "other"],
  );
  assert.equal(events.at(-1)?.kind, "exit");
});

test("value cases keep the narrowing of the cases above, and a never-matching case does not continue", () => {
  // The value case and the code after the switch know `x` is text once the integer case returned.
  const narrowed = [
    "function f(x: integer | string) {",
    "  switch x {",
    "    case is integer { return }",
    '    case "a" { say x.length }',
    "  }",
    "  say x.length",
    "}",
    'f("a")',
    "exit",
  ].join("\n");
  // The warning after the switch is #6412's: only text reaches it (V30 §32, §13).
  assert.deepEqual(says(narrowed, ["TSV043"]), ["1", "1"]);

  // A case value of the wrong type is only that warning (V30 §32); the diagnostics table names TSV049 (#6416).
  compileValidPlan(
    'function f(x: integer): integer {\n  switch x {\n    case is integer { return 1 }\n    case "a" { }\n  }\n}\nexit',
    {},
    ["TSV078"],
  );

  // Like `x is T`, a type case may continue on the next line.
  assert.deepEqual(
    says(
      'switch 1 {\n  case is\n    integer { say 1 }\n}\nswitch "a" {\n  case is not\n    integer { say 2 }\n}\nexit',
    ),
    ["1", "2"],
  );
});

test("a type case that takes every value ends the function with its value, and a case after it never matches", () => {
  // `case 5` never matches after `case is integer`, so the function cannot end without a value.
  const ended = compileSource(
    "function f(x: integer): integer {\n  switch x {\n    case is integer { return 1 }\n    case 5 { }\n  }\n}\nsay f(5)\nexit",
  );
  assert.deepEqual(
    ended.diagnostics.map((item) => `${item.severity} ${item.code}`),
    ["warning TSV046"],
  );
  assert.notEqual(ended.plan, null);
});

test("a case that lists null with other values takes null away from the cases after it", () => {
  const source = [
    "function punish(count: integer?) {",
    "  switch count {",
    "    case null, 0 { return }",
    "    default {",
    "      let strokes: integer = count * 2",
    '      say "${strokes} strokes."',
    "    }",
    "  }",
    "}",
    "punish(null)",
    "punish(0)",
    "punish(3)",
    "exit",
  ].join("\n");

  assert.deepEqual(says(source), ["6 strokes."]);
});

test("a range case that no choice value falls in is a never-matching warning", () => {
  const result = compileSource(
    [
      'let pick = askChoice 0: "Toilet", 1: "Sleep", 2: "Break"',
      "switch pick {",
      '  case 0 { say "a" }',
      '  case 1..=2 { say "b" }',
      '  case 3..=5 { say "never" }',
      "}",
      "exit",
    ].join("\n"),
  );
  assert.notEqual(result.plan, null);
  assert.deepEqual(
    result.diagnostics.map((item) => [
      item.severity,
      item.code,
      item.span.start.line + 1,
      item.message,
    ]),
    [["warning", "TSV046", 5, "'pick' is always 0, 1 or 2 here, so this case never matches."]],
  );
});

test("a literal case that an earlier type case already takes warns, whatever the switched value's type", () => {
  const warnings = (source: string) =>
    compileSource(source).diagnostics.map((item) => [
      item.severity,
      item.code,
      source.slice(item.span.start.offset, item.span.end.offset),
      item.message,
    ]);
  const switchOn = (parameter: string) =>
    `function f(${parameter}) {\n  switch x {\n    case is integer { }\n    case 5, 2.5 { }\n    case 7.0 { }\n    case "a" { }\n  }\n}\nexit`;
  const taken = (literal: string) => [
    "warning",
    "TSV046",
    literal,
    `'case is integer' on line 3 already takes ${literal}, so this case never matches.`,
  ];

  // An untyped value or a number can still be 2.5 or text, but never a whole number after `case is integer`.
  assert.deepEqual(warnings(switchOn("x")), [taken("5"), taken("7.0")]);
  assert.deepEqual(warnings(switchOn("x: number | string")), [taken("5"), taken("7.0")]);
  // A calendar duration has no exact length, but it is a duration, so the loop below cannot end through 'break'.
  assert.deepEqual(
    warnings(
      "function f(x): integer {\n  while true {\n    switch x {\n      case is duration { return 1 }\n      case 1 d { break }\n      default { return 2 }\n    }\n  }\n}\nexit",
    ),
    [
      [
        "warning",
        "TSV046",
        "1 d",
        "'case is duration' on line 4 already takes 1 d, so this case never matches.",
      ],
    ],
  );
  assert.deepEqual(
    warnings(
      'function f(x) {\n  switch x {\n    case is not string { }\n    case "a", 1 { }\n  }\n}\nexit',
    ),
    [
      [
        "warning",
        "TSV046",
        "1",
        "'case is not string' on line 3 already takes 1, so this case never matches.",
      ],
    ],
  );
});
