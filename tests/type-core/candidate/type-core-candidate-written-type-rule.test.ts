// The candidate route's written types and V30 §13's union rule (#3965): a written type the rule refuses gets its TSV075
// compile error ahead of the screen and the analysis, whose refusals of another construct would hide it; a union of one
// type beside `null` answers as that type's `?` (ADR 0021 rule 3.2). Each row's answer is stated before the route runs.
import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import {
  CORE_BACKEND,
  type CoreGates,
  coreGates,
  coreOutcome,
} from "../../../src/type-inference/core/backend.js";
import {
  type Answer,
  answer,
  candidateAnswer,
  MAIN,
} from "../../helpers/type-core-answer-pairs.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";

/**
 * Sources each with one written type the rule refuses (`bad`), and beside it a construct that the screen or the
 * analysis refuses alone, or nothing: one TSV075 at the whole written type, its suggestion where V30's example n's form
 * has one.
 */
const REFUSED_TYPES: readonly {
  readonly name: string;
  readonly source: string;
  readonly bad: string;
  readonly suggestion?: string;
}[] = [
  {
    name: "a let",
    source: "let v: object | list[string] = 1\nexit\n",
    bad: "object | list[string]",
    suggestion: "list[object | string]",
  },
  {
    name: "after a union the screen refuses",
    source: 'let valid: number | string = "blue"\nlet bad: object | list[string] = 1\nexit\n',
    bad: "object | list[string]",
    suggestion: "list[object | string]",
  },
  {
    name: "before a union the screen refuses",
    source: 'let bad: object | list[string] = 1\nlet valid: number | string = "blue"\nexit\n',
    bad: "object | list[string]",
    suggestion: "list[object | string]",
  },
  {
    name: "beside a label",
    source: "let bad: object | list[string] = 1\nlabel later\nexit\n",
    bad: "object | list[string]",
  },
  {
    name: "with a null-only member",
    source: "let bad: list[null] | object = 1\nexit\n",
    bad: "list[null] | object",
  },
  {
    name: "at a parameter beside a refused one",
    source:
      "function f(next: list[integer | string], bad: object | list[string]) {\n    say 1\n}\nexit\n",
    bad: "object | list[string]",
  },
  {
    name: "at a result beside a refused parameter",
    source:
      "function f(v: list[integer | string]): object | list[string] {\n    return 1\n}\nexit\n",
    bad: "object | list[string]",
  },
  {
    name: "in a test of an identity call",
    source:
      'function identity(v) {\n    return v\n}\nif identity(1) is (object | list[string]) { say "match" }\nexit\n',
    bad: "object | list[string]",
  },
  {
    name: "after a join the analysis declines",
    source:
      "let w: list[integer] = [1]\nlet f = [2.5]\nlet both = w + f\nlet bad: object | list[string] = 1\nsay both\nexit\n",
    bad: "object | list[string]",
  },
  {
    name: "at a global",
    source: 'global bad: object | set[integer] = "blue"\nexit\n',
    bad: "object | set[integer]",
  },
];

test("a written type the union rule refuses gets TSV075 alone, ahead of the screen's and the analysis's refusals", () => {
  for (const { name, source, bad, suggestion } of REFUSED_TYPES) {
    const route = candidateAnswer(source);
    assert.ok(
      !("refused" in route),
      `${name}: refused "${"refused" in route ? route.refused : ""}"`,
    );
    const start = source.indexOf(bad);
    assert.deepEqual(
      route.items.map(({ severity, code, start, end }) => ({ severity, code, start, end })),
      [{ severity: "error", code: "TSV075", start, end: start + bad.length }],
      name,
    );
    assert.equal(route.plan, false, name);
    if (suggestion !== undefined) assert.ok(route.items[0]!.sentence.includes(suggestion), name);
  }
});

test("past the screen, the analysis's outcome and its gates give TSV075 alone ahead of a join it declines", () => {
  const files = [
    {
      path: "main.tease",
      source:
        "let w: list[integer] = [1]\nlet f = [2.5]\nlet both = w + f\nlet bad: object | list[string] = 1\nsay both\nexit\n",
    },
  ];
  let gates: CoreGates | undefined;
  const result = compileProjectWithBackend(
    files,
    { globals: [] },
    {
      name: "core",
      analyze: (request) => {
        gates = coreGates(request);
        return coreOutcome(request);
      },
    },
  );
  assert.deepEqual(
    result.diagnostics.map(({ severity, code }) => [severity, code]),
    [["error", "TSV075"]],
  );
  assert.deepEqual(gates, { gates: [], end: null });
});

/**
 * Each position a type can be written in, by the parser's node and field (the page's members command lists them from
 * `src/ast.ts`; a field of one expression kind, as an assignment's target, is that kind's rows), as a source where `TYPE` is a written type, `TEST` a type test `(hostValue is (TYPE))` and `LET` a
 * statement `let bad: TYPE = hostValue`; `earlier`, an earlier stage's error that a test there gets alone instead.
 */
const POSITIONS: readonly {
  readonly at: string;
  readonly source: string;
  readonly earlier?: string;
}[] = [
  { at: "letStatement.typeAnnotation", source: "let v: TYPE = hostValue" },
  { at: "globalStatement.typeAnnotation", source: "global g: TYPE = null" },
  {
    at: "functionDeclaration.parameters[].typeAnnotation",
    source: "function f(p: TYPE) {\n    say 1\n}",
  },
  {
    at: "functionDeclaration.returnTypeAnnotation",
    source: "function f: TYPE {\n    return hostValue\n}",
  },
  {
    at: "switchStatement.cases[].typeTest.type",
    source: "switch hostValue {\n    case is (TYPE) {\n        say 1\n    }\n}",
  },
  { at: "typeTestExpression.type", source: "let b = hostValue is (TYPE)" },
  { at: "typeTestExpression.value", source: "let b = TEST is boolean" },
  { at: "angleExpression.operand", source: "let a = TEST deg" },
  { at: "assignmentStatement.value", source: "let b = false\nb = TEST" },
  { at: "binaryExpression.left", source: "let b = TEST and true" },
  { at: "binaryExpression.right", source: "let b = true and TEST" },
  { at: "callExpression.arguments[].value", source: "let t = toJson(TEST)" },
  // (a type test as the callee itself is the name pass's TSV019, which stands alone)
  { at: "callExpression.callee", source: "let t = [TEST].contains(true)" },
  { at: "callFileStatement.target.expression", source: "call script(TEST)" },
  { at: "deleteStatement.key", source: "delete TEST" },
  { at: "dictLiteral.entries[].key", source: "let d = dict{[TEST]: 1}" },
  { at: "dictLiteral.entries[].value", source: "let d = dict{a: TEST}" },
  { at: "exportTextStatement.arguments[].value", source: 'exportText(TEST, title: "t")' },
  { at: "forStatement.iterable", source: "for i in TEST {\n    say i\n}" },
  { at: "forStatement.body.statements[]", source: "for i in [1] {\n    LET\n}" },
  {
    at: "functionDeclaration.parameters[].defaultValue",
    source: "function f(p = TEST) {\n    say p\n}\nf()",
  },
  { at: "functionDeclaration.body.statements[]", source: "function f {\n    LET\n}" },
  { at: "globalStatement.initial", source: "global g = TEST" },
  { at: "globalStatement.assignment", source: "global g = TEST, default: false" },
  { at: "gotoStatement.target.expression", source: "goto script(TEST)" },
  { at: "ifStatement.condition", source: "if TEST {\n    say 1\n}" },
  { at: "ifStatement.thenBlock.statements[]", source: "if true {\n    LET\n}" },
  { at: "ifStatement.elseBlock", source: "if false {\n    say 1\n} else if TEST {\n    say 2\n}" },
  {
    at: "ifStatement.elseBlock.statements[]",
    source: "if false {\n    say 1\n} else {\n    LET\n}",
  },
  { at: "importTextExpression.arguments[].value", source: "let t = importText(title: TEST)" },
  { at: "indexExpression.index", source: "let xs = [1]\nlet x = xs[TEST]" },
  { at: "indexExpression.object", source: "let x = TEST[0]" },
  {
    at: "interactionExpression.formArguments[].value",
    source: 'let r = askForm("q", fields: { a: TEST })',
  },
  { at: "interactionExpression.hint", source: 'let r = askText "q", hint: TEST' },
  { at: "interactionExpression.options[].expression", source: "let r = askChoice 1, TEST" },
  { at: "interactionExpression.prefill", source: 'let r = askText "q", prefill: TEST' },
  { at: "interactionExpression.question", source: "let r = askText TEST" },
  { at: "letStatement.initializer", source: "let b = TEST" },
  { at: "listLiteral.elements[]", source: "let xs = [TEST]" },
  { at: "loadExpression.defaultValue", source: 'let n = load "k", default: TEST' },
  { at: "loadExpression.key", source: "let n = load(TEST, default: 1)" },
  { at: "objectLiteral.properties[].value", source: "let o = {n: TEST}" },
  { at: "parenthesizedExpression.expression", source: "let b = (TEST)" },
  { at: "playMediaStatement.file", source: "playAudio(file: TEST)" },
  { at: "playMediaStatement.startAt", source: 'playAudio(file: "a.mp3", startAt: TEST)' },
  { at: "playMediaStatement.endAt", source: 'playAudio(file: "a.mp3", endAt: TEST)' },
  { at: "playMediaStatement.volume", source: 'playAudio(file: "a.mp3", volume: TEST)' },
  { at: "playMediaStatement.repeat.count", source: 'playAudio(file: "a.mp3", repeat: TEST times)' },
  { at: "playMediaStatement.repeat.value", source: 'playAudio(file: "a.mp3", repeat: TEST)' },
  {
    at: "playMediaStatement.handlers.body.statements[]",
    source: 'playAudio(file: "a.mp3") {\n    LET\n}',
  },
  {
    at: "playMediaStatement.handlers.cues[].offset",
    source: 'playAudio(file: "a.mp3") {\n    at TEST {\n        say 1\n    }\n}',
  },
  {
    at: "playMediaStatement.handlers.cues[].body.statements[]",
    source: 'playAudio(file: "a.mp3") {\n    at 1 s {\n        LET\n    }\n}',
  },
  { at: "playMediaExpression.file", source: "let m = playAudio(async: true, file: TEST)" },
  {
    at: "playMediaExpression.startAt",
    source: 'let m = playAudio(async: true, file: "a.mp3", startAt: TEST)',
  },
  {
    at: "playMediaExpression.endAt",
    source: 'let m = playAudio(async: true, file: "a.mp3", endAt: TEST)',
  },
  {
    at: "playMediaExpression.volume",
    source: 'let m = playAudio(async: true, file: "a.mp3", volume: TEST)',
  },
  {
    at: "playMediaExpression.repeat.count",
    source: 'let m = playAudio(async: true, file: "a.mp3", repeat: TEST times)',
  },
  {
    at: "playMediaExpression.repeat.value",
    source: 'let m = playAudio(async: true, file: "a.mp3", repeat: TEST)',
  },
  {
    at: "playMediaExpression.handlers.body.statements[]",
    source: 'let m = playAudio(async: true, file: "a.mp3") {\n    LET\n}',
  },
  {
    at: "playMediaExpression.handlers.cues[].offset",
    source:
      'let m = playAudio(async: true, file: "a.mp3") {\n    at TEST {\n        say 1\n    }\n}',
  },
  {
    at: "playMediaExpression.handlers.cues[].body.statements[]",
    source: 'let m = playAudio(async: true, file: "a.mp3") {\n    at 1 s {\n        LET\n    }\n}',
  },
  { at: "propertyAccessExpression.object", source: "let n = TEST.length" },
  { at: "rangeExpression.start", source: "let r = TEST..3" },
  { at: "rangeExpression.end", source: "let r = 1..TEST" },
  { at: "repeatStatement.count", source: "repeat TEST {\n    say 1\n}" },
  { at: "repeatStatement.body.statements[]", source: "repeat 1 {\n    LET\n}" },
  { at: "returnStatement.value", source: "function f {\n    return TEST\n}\nsay f()" },
  { at: "saveStatement.key", source: "save 1 as TEST" },
  { at: "saveStatement.value", source: 'save TEST as "k"' },
  { at: "sayStatement.value", source: "say TEST" },
  { at: "sayStatement.pacing", source: 'say "a", TEST' },
  { at: "sayExpression.value", source: "let m = say TEST" },
  { at: "sayExpression.pacing", source: 'let m = say "a", TEST' },
  { at: "setLiteral.elements[]", source: "let s = set[TEST]" },
  { at: "showButtonStatement.label", source: 'showButton "a ${TEST}"' },
  { at: "showButtonStatement.background", source: 'showButton "Go", background: TEST' },
  { at: "showButtonStatement.timeout", source: 'showButton "Go", timeout: TEST' },
  { at: "showButtonExpression.label", source: 'let d = showButton "a ${TEST}"' },
  { at: "showButtonExpression.background", source: 'let d = showButton "Go", background: TEST' },
  { at: "showButtonExpression.timeout", source: 'let d = showButton "Go", timeout: TEST' },
  { at: "showImageStatement.image", source: "showImage TEST" },
  { at: "showPermanentButtonStatement.text", source: "showPermanentButton TEST {\n    say 1\n}" },
  {
    at: "showPermanentButtonStatement.background",
    source: 'showPermanentButton "Go", background: TEST {\n    say 1\n}',
  },
  {
    at: "showPermanentButtonStatement.handler.statements[]",
    source: 'showPermanentButton "Add" {\n    LET\n}',
  },
  {
    at: "showPermanentButtonExpression.text",
    source: "let b = showPermanentButton TEST {\n    say 1\n}",
  },
  {
    at: "showPermanentButtonExpression.background",
    source: 'let b = showPermanentButton "Go", background: TEST {\n    say 1\n}',
  },
  {
    at: "showPermanentButtonExpression.handler.statements[]",
    source: 'let b = showPermanentButton "Add" {\n    LET\n}',
  },
  { at: "showPopupStatement.arguments[].value", source: "showPopup TEST" },
  { at: "showPopupExpression.arguments[].value", source: "let d = showPopup(TEST)" },
  {
    at: "speakerDeclaration.properties[].value",
    source: "speaker boss {\n    displayName: TEST\n}",
  },
  { at: "stringLiteral.parts[].expression", source: 'let t = "a ${TEST}"' },
  {
    at: "switchStatement.subject",
    source: "switch TEST {\n    default {\n        say 1\n    }\n}",
  },
  // (a type test as a case value is the name pass's TSV047, which stands alone)
  {
    at: "switchStatement.cases[].values[]",
    source: "switch hostValue {\n    case TEST {\n        say 1\n    }\n}",
    earlier: "TSV047",
  },
  {
    at: "switchStatement.cases[].body.statements[]",
    source: "switch hostValue {\n    case 1 {\n        LET\n    }\n}",
  },
  {
    at: "switchStatement.defaultBlock.statements[]",
    source: "switch hostValue {\n    default {\n        LET\n    }\n}",
  },
  { at: "tagQueryExpression.steps[].bound", source: 'let r = findImages(where: "a" >= TEST)' },
  { at: "tagQueryExpression.steps[].value", source: "let r = findImages(all: TEST)" },
  { at: "timerStatement.duration", source: "timer(duration: TEST, async: true)" },
  { at: "timerStatement.display", source: "timer(duration: 1 s, async: true, display: TEST)" },
  { at: "timerStatement.label", source: "timer(duration: 1 s, async: true, label: TEST)" },
  { at: "timerStatement.handler.statements[]", source: "timer async 1 s {\n    LET\n}" },
  { at: "timerExpression.duration", source: "let t = timer(duration: TEST, async: true)" },
  {
    at: "timerExpression.display",
    source: "let t = timer(duration: 1 s, async: true, display: TEST)",
  },
  { at: "timerExpression.label", source: "let t = timer(duration: 1 s, async: true, label: TEST)" },
  { at: "timerExpression.handler.statements[]", source: "let t = timer async 1 s {\n    LET\n}" },
  { at: "unaryExpression.operand", source: "let b = not TEST" },
  { at: "unitExpression.operand", source: "let d = TEST s" },
  { at: "waitStatement.duration", source: "wait TEST" },
  { at: "whileStatement.condition", source: "while TEST {\n    break\n}" },
  { at: "whileStatement.body.statements[]", source: "while true {\n    LET\n    break\n}" },
];

/** An answer's diagnostics by severity, code and place, or its refusal. */
type Placed =
  | Answer
  | readonly {
      readonly severity: string;
      readonly code: string;
      readonly start: number;
      readonly end: number;
    }[];

/** A position's source with `type` written there, and where that type stands. */
function written(source: string, type: string): { source: string; start: number } {
  const full = `${source.replace("LET", "let bad: TYPE = hostValue").replace("TEST", "(hostValue is (TYPE))")}\nexit\n`;
  return { source: full.replace("TYPE", type), start: full.indexOf("TYPE") };
}

test("in every position a type can be written in, the union rule gives TSV075 alone, and a valid union answers as its ? twin", () => {
  const bad = "object | list[string]";
  const items = (answer: Answer): Placed =>
    "refused" in answer
      ? answer
      : answer.items.map(({ severity, code, start, end }) => ({ severity, code, start, end }));
  const valid = "list[integer] | null";
  const twin = "list[integer]?".padEnd(valid.length);
  const got = POSITIONS.map(({ at, source }) => ({
    at,
    bad: items(candidateAnswer(written(source, bad).source)),
    valid: checkedAnswer(written(source, valid).source),
  }));
  const wanted = POSITIONS.map(({ at, source, earlier }) => {
    const { start } = written(source, bad);
    const test = "(hostValue is (".length;
    return {
      at,
      bad: [
        earlier === undefined
          ? { severity: "error", code: "TSV075", start, end: start + bad.length }
          : { severity: "error", code: earlier, start: start - test, end: start + bad.length + 2 },
      ],
      valid: checkedAnswer(written(source, twin).source),
    };
  });
  assert.deepEqual(got, wanted);
});

/**
 * Each union of one distinct type in a place and spelling, and its twin, that type or its `?`; the source takes the twin padded to the union's length so that both answer at the same offsets: twins
 * the screen takes, and one it refuses (an element union).
 */
const SAME_TYPES: readonly {
  readonly source: string;
  readonly union: string;
  readonly twin: string;
}[] = [
  {
    source: "let l: TYPE = null\nl = [1]\nsay l.length\nexit\n",
    union: "list | null",
    twin: "list?",
  },
  { source: "let l: TYPE = hostValue\nsay l.length\nexit\n", union: "list | null", twin: "list?" },
  { source: "let o: TYPE = {a: 1}\nsay o.a\nexit\n", union: "object | null", twin: "object?" },
  {
    source:
      "function f: TYPE {\n    return null\n}\nlet r = f()\nif r != null { say r.length }\nexit\n",
    union: "list | null",
    twin: "list?",
  },
  {
    source: "let x: TYPE = hostValue\nsay x.length\nexit\n",
    union: "set[integer] | null",
    twin: "set[integer]?",
  },
  {
    source: "let x: TYPE = hostValue\nif x != null { say x.length }\nexit\n",
    union: "list[integer?] | list[integer | null] | null",
    twin: "list[integer?]?",
  },
  {
    source: 'let x: TYPE = hostValue\nif x != null { say "${x[0]}" }\nexit\n',
    union: "list[integer | string] | list[string | integer] | null",
    twin: "list[integer | string]?",
  },
  {
    source: 'let x: TYPE = hostValue\nif x != null { say "${x[0]}" }\nexit\n',
    union: "list[integer | string] | null",
    twin: "list[integer | string]?",
  },
  {
    source:
      "function count(n: TYPE) {\n    if n != null { repeat n { say 1 } }\n}\ncount(null)\nexit\n",
    union: "integer | null",
    twin: "integer?",
  },
  {
    source: "global n: TYPE = null\nn = 2\nif n != null { repeat n { say 1 } }\nexit\n",
    union: "integer | null",
    twin: "integer?",
  },
  {
    source: 'if hostValue is (TYPE) { say "matches" }\nexit\n',
    union: "integer | null",
    twin: "integer?",
  },
  ...[
    ["dict[string, (integer | null) | null]", "dict[string, integer?]"],
    ["dict[string, (null | integer?) | integer]", "dict[string, integer?]"],
    ["dict[string, (integer | null) | (null | integer)]", "dict[string, integer?]"],
    ["dict[string, (integer | null)? | null]", "dict[string, integer?]"],
    [
      "dict[string, (integer | null)? | null] | dict[string, integer?] | null",
      "dict[string, integer?]?",
    ],
    ["(dict[string, integer | integer]) | null", "(dict[string, integer | integer])?"],
    ["(dict[string, integer | integer]) | dict[string, integer] | null", "dict[string, integer]?"],
    ["dict[string, integer] | (dict[string, integer | integer]) | null", "dict[string, integer]?"],
    // (#5684's round 5: a repeat with no `null` beside it is its one type)
    ["dict[string, (integer | integer) | integer]", "dict[string, integer]"],
    [
      "dict[string, integer?] | dict[string, (integer | null)? | null] | null",
      "dict[string, integer?]?",
    ],
  ].map(([union, twin]) => ({
    source: 'let d: TYPE = hostValue\nsay d["a"]\nexit\n',
    union: union!,
    twin: twin!,
  })),
  // (#5684's round 5: in either order)
  ...[
    "(list[integer | integer]) | list[integer] | null",
    "list[integer] | (list[integer | integer]) | null",
  ].map((union) => ({
    source: 'let x: TYPE = hostValue\nif x != null { say "${x[0]}" }\nexit\n',
    union,
    twin: "list[integer]?",
  })),
];

/**
 * `source` on the route in each mode, which must agree, with its plan's checks; the host global `hostValue`. Its
 * diagnostics' sentences, which quote a type as written, are left out.
 */
function checkedAnswer(source: string): Answer {
  const files = [{ path: MAIN, source }];
  const compile = () => compileProjectWithBackend(files, { globals: ["hostValue"] }, CORE_BACKEND);
  const modes = HELD_MODES.map((mode) => mode.run(() => answer(compile, files, true)));
  for (const each of modes) assert.deepEqual(each, modes[0], source);
  const first = modes[0]!;
  return "refused" in first
    ? first
    : { ...first, items: first.items.map((item) => ({ ...item, sentence: "" })) };
}

test("these unions of one distinct type answer and check as their twins", () => {
  for (const { source, union, twin } of SAME_TYPES)
    assert.deepEqual(
      checkedAnswer(source.replace("TYPE", union)),
      checkedAnswer(source.replace("TYPE", twin.padEnd(union.length))),
      union,
    );
});

/**
 * A dict of several value kinds written beside `null` or grouped with another member: its read into an inferred list,
 * set or dict would take any of them with no check of the cell (#5684's final review), so each stays refused at its
 * value union, in each receiver.
 */
const SEVERAL_KINDS: readonly string[] = [
  "(dict[string, integer | string]) | null",
  "dict[string, (integer | string) | string]",
  "dict[string, (integer | string) | null]",
  "dict[string, (integer | string) | boolean]",
];

test("a dict of several value kinds beside null or grouped stays refused at its value union, in each receiver", () => {
  for (const type of SEVERAL_KINDS)
    for (const receiver of [
      '[7, item["slot"]]',
      'set[7, item["slot"]]',
      'dict{a: 7, b: item["slot"]}',
    ]) {
      const source = `let item: ${type} = hostValue\nif item != null {\n    let out = ${receiver}\n    say out\n}\nexit\n`;
      const route = candidateAnswer(source);
      assert.deepEqual(
        "refused" in route ? route.refused : route,
        "this written type",
        `${type}: ${receiver}`,
      );
    }
});

test("a nullable collection's ingress warning suggests the same check in either spelling", () => {
  const sentences = (type: string): readonly string[] => {
    const route = candidateAnswer(`let checked: ${type} = hostValue\nexit\n`);
    return "refused" in route ? [route.refused] : route.items.map(({ sentence }) => sentence);
  };
  for (const [union, twin] of [
    ["list[integer] | (null | list[integer])", "list[integer]?"],
    ["null | set[integer]", "set[integer]?"],
    ["list[list[integer] | null] | null", "list[list[integer] | null]?"],
  ] as const)
    assert.deepEqual(sentences(union), sentences(twin), union);
});
