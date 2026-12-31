/*
 * The compiler's reading of storage: `save`, `load` and `delete` syntax, its checks, and the syntax cases a run
 * witnesses (where a bounded load ends, quoted load operands inside interpolation). The O4 lead's half of the storage
 * tests; the runtime protocol stays in `runtime/persistence/script-storage.test.ts`.
 */

import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileSource } from "../../src/compiler.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { parse } from "../../src/parser.js";
import { compileValidPlan as plan } from "../helpers/compile-valid-plan.js";
import { playValid } from "../helpers/runtime/emitted-play.js";
import { emittedBuild } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const keyMessage = "Storage key must be a string.";
const loadKeyMessage =
  "Storage key must be a string. To compare the loaded value, write 'let value: string? = load(\"k\", default: null)', then 'value == null'.";

function binding(session: GeneratedRuntimeSession, name: string): SerializableRuntimeValue {
  const found = session.inspectState().chain[0]?.bindings.find((item) => item.name === name);
  assert.ok(found !== undefined, `binding ${name} exists`);
  return found.value;
}

/** The session of a valid `source` that ended without waiting, on generated code; it gives no diagnostic but `warnings`. */
function ended(source: string, warnings: readonly string[] = []): GeneratedRuntimeSession {
  const played = playValid(source, { warnings });
  assert.equal(played.status, "halted");
  return played.session;
}

test("a bounded or grouped load compares the loaded value; a compact comparison gets TSV038 and its hint", () => {
  const result = ended(
    'let absent = load("k" + "", default: null) == null\nlet grouped = (load "k" + "", default: null) == null\nexit',
  );
  assert.equal(binding(result, "absent"), true);
  assert.equal(binding(result, "grouped"), true);
  const invalid = compileSource('let absent = load "k" == null');
  assert.equal(invalid.plan, null);
  // The load without default: leaves the type check its basis, which reports the key and the constant comparison.
  assert.deepEqual(
    invalid.diagnostics.map(({ code }) => code),
    ["TSV020", "TSV046", "TSV038"],
  );
  assert.equal(invalid.diagnostics[2]?.message, loadKeyMessage);
});

test("a bounded load ends at its ')', also with a space before '(' and options on several lines", () => {
  const result = ended(
    [
      'save 2 as "n"',
      'save [10, 20] as "list"',
      'save { name: "Ada" } as "record"',
      'function key(prefix) { return "${prefix}st" }',
      'let total = load ("n", default: 0) + 1',
      'let fallbackSum = load("missing", default: 3) * 2',
      'let second = load(key("li"), default: null)[1]',
      'let name = load("record" + "", default: null).name',
      'let nested = load("missing", default: load("list" + "", default: null))[0]',
      "let multiline = load(",
      '    "missing",',
      '    default: load("n" + "", default: null)',
      ")",
      'let record = { value: load("missing" + "", default: null), default: 1 }',
      'let text = "${load("record", default: { name: "none" }).name}"',
      "exit",
    ].join("\n"),
    ["TSV043", "TSV043", "TSV043", "TSV043", "TSV043", "TSV043"],
  );
  const bound = (name: string) => binding(result, name);
  assert.equal(bound("total"), 3);
  assert.equal(bound("fallbackSum"), 6);
  assert.equal(bound("second"), 20);
  assert.equal(bound("name"), "Ada");
  assert.equal(bound("nested"), 10);
  assert.equal(bound("multiline"), 2);
  // The `default` after `)` is a property of the record, not a fallback.
  assert.deepEqual(bound("record"), {
    kind: "object",
    properties: [
      { name: "value", value: null },
      { name: "default", value: 1 },
    ],
  });
  assert.equal(bound("text"), "Ada");
});

test("a bounded load takes one key and the option 'default:', and names what is wrong", () => {
  const diagnostics = (source: string) =>
    compileSource(`${source}\nlet = 1\nexit`).diagnostics.map(
      (item) => `${item.code} ${item.span.start.line}:${item.span.start.column} ${item.message}`,
    );
  // Each case ends with the error of the next statement, which shows that parsing recovered.
  const next = "TSP013 1:4 Expected a variable identifier after 'let'.";
  for (const [source, error] of [
    [
      "let v = load()",
      "TSP036 0:8 Expected a storage key in 'load(...)', such as 'load(\"name\", default: \"\")'.",
    ],
    [
      "let v = load(default: 1)",
      "TSP036 0:8 Expected a storage key in 'load(...)', such as 'load(\"name\", default: \"\")'.",
    ],
    [
      'let v = load("k", "j")',
      "TSP040 0:18 load(...) takes one unnamed value. Name the others, such as 'default:'.",
    ],
    [
      'let v = load("k", fallback: 1)',
      "TSP040 0:18 Unknown load option 'fallback'. Use 'default:'.",
    ],
    ['let v = load("k", default: 1, default: 2)', "TSP040 0:30 Duplicate load option 'default'."],
    // The earlier grouped-key fallback is now a bounded load followed by a stray option.
    [
      'let v = load ("k"), default: 1',
      "TSP002 0:18 The statement is already complete before ','. Either something is missing there, or ',' does not belong on this line.",
    ],
  ] as const) {
    assert.deepEqual(diagnostics(source), [error, next], source);
  }
});

const NON_STRING_KEYS = [
  "1",
  "1 s",
  "true",
  "null",
  "[]",
  "set[]",
  "{ item: 1 }",
  "1..=2",
  "-1",
  "not true",
  '"a" == "b"',
  '"a" != "b"',
  "1 < 2",
  "1 <= 2",
  "1 > 2",
  "1 >= 2",
  "true and false",
  "true or false",
  "timer async 1 s",
  'playAudio async "a.mp3"',
] as const;

function assertKeyRefused(source: string, message: string): void {
  const compiled = compileSource(source);
  assert.equal(compiled.plan, null, source);
  assert.deepEqual(
    compiled.diagnostics.map(({ code, message: text }) => [code, text]),
    [["TSV038", message]],
    source,
  );
}

test("statically non-string storage keys get TSV038 after unwrapping parentheses", () => {
  for (const key of NON_STRING_KEYS.filter((key) => !key.startsWith("playAudio")))
    assertKeyRefused(`let value = load(((${key})), default: null)\nexit`, loadKeyMessage);
});

test("a non-string key that save or delete takes, or a played media that load takes, gets TSV038", () => {
  // Every row's outcome in one comparison, so that none hides another's.
  const rows = [
    ...NON_STRING_KEYS.flatMap((key) =>
      [`save 0 as ((${key}))`, `delete ((${key}))`].map((source) => [source, keyMessage] as const),
    ),
    ['let value = load(((playAudio async "a.mp3")), default: null)', loadKeyMessage] as const,
  ];
  assert.deepEqual(
    rows.map(([source]) => {
      const compiled = compileSource(source);
      return [
        source,
        compiled.plan === null,
        compiled.diagnostics.map(({ code, message }) => [code, message]),
      ];
    }),
    rows.map(([source, message]) => [source, true, [["TSV038", message]]]),
  );
});

test("a written type shows that a key is no text, whatever a call brings (V30 §13, §25)", () => {
  for (const source of [
    "function f(n: integer) { return load(n, default: 0) }\nlet v = f(1)\nexit",
    "function f(n: integer?) { return load(n, default: 0) }\nlet v = f(1)\nexit",
    "function f(n: integer) {\n  let key = n\n  return load(key, default: 0)\n}\nlet v = f(1)\nexit",
    "function f(l: integer[]) { return load(l[0], default: 0) }\nlet v = f([1])\nexit",
    "function slot: integer { return 5 }\nlet v = load(slot(), default: 0)\nexit",
  ])
    assertKeyRefused(source, loadKeyMessage);
  for (const source of [
    'function f(k: string) { return load(k, default: 0) }\nlet v = f("a")\nexit',
    'function slot: string { return "a" }\nlet v = load(slot(), default: 0)\nexit',
  ])
    ended(source);
});

test("a key that may be text or another kind plays with one warning, and stops where it is no text (V30 §25, #7851)", () => {
  for (const use of [
    "save 1 as hostValue",
    "delete hostValue",
    "let v = load(hostValue, default: 0)",
  ])
    for (const type of ["integer | string", "string | integer | boolean"]) {
      const source = `if hostValue is ${type} { ${use} }\nexit`;
      const { plan: made, diagnostics } = compileSource(source, { globals: ["hostValue"] });
      assert.deepEqual(
        diagnostics.map(({ severity, code, span }) => [severity, code, span.start.offset]),
        [["warning", "TSV078", source.lastIndexOf("hostValue")]],
        source,
      );
      const build = emittedBuild(made!);
      for (const [hostValue, stop] of [
        ["a", undefined],
        [7, "TSR054"],
      ] as const) {
        const session = createFreshGeneratedSession(build, { globals: { hostValue } });
        session.run();
        assert.equal(session.view().failure?.code, stop, `${source} ${hostValue}`);
      }
    }
});

test("a wrong key in a global's start value is told there (V30 §12, §25)", () => {
  for (const start of ["load(5, default: 0)", "[load(5, default: 0)]"])
    assertKeyRefused(`global g = ${start}\nexit`, loadKeyMessage);
});

test("a wrong key in a part of a start value that cannot run leaves no other part unchecked (V30 §12, ADR 0021 rule 1.11)", () => {
  for (const unused of ["false and load(5, default: true)", "true or load(5, default: true)"]) {
    const { plan: made } = compileSource(
      `global prefs: object = {rounds: hostValue, bonus: ${unused}}\nsay prefs.rounds, instant\nprefs.rounds = 7\nexit`,
      { globals: ["hostValue"] },
    );
    if (made === null) continue;
    const session = createFreshGeneratedSession(emittedBuild(made), {
      globals: { hostValue: "wrong" },
    });
    session.run();
    assert.ok(session.view().failure, unused);
  }
});

test("a key that storage may hold as any value or null has the one warning of a value from outside (V30 §13)", () => {
  const { diagnostics } = compileSource(
    'let k = load("which" + "", default: null)\nlet v = load(k, default: 0)\nexit',
  );
  assert.deepEqual(
    diagnostics.map(({ severity, code, span }) => [severity, code, span.start.line]),
    [["warning", "TSV078", 1]],
  );
});

test("compact interactions end at the save 'as', and a grouped load key leaves the fallback to load", () => {
  const compiled = plan(
    [
      'save askText as "bare"',
      'save askText "Your name?" as "name"',
      'save load "nick", default: askText "Nickname?" as "nick"',
      // "nick" is present now: no prompt, and its stored value is saved under the outer key.
      'save load "nick", default: askText "Nickname?" as "nick2"',
      'let pick = load((askChoice first: "a", second: "b"), default: "fallback")',
      "exit",
    ].join("\n"),
  );
  const session = createFreshGeneratedSession(emittedBuild(compiled), {
    scriptStorage: [{ key: "second", value: "stored" }],
  });
  session.run();
  for (const answer of ["Bare", "Ada", "Addy"]) {
    const action = session.view().foregroundAction;
    assert.ok(action?.kind === "interaction" && action.interactionKind === "text", answer);
    session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "text",
      payload: { kind: "submittedText", submittedText: answer },
    });
    session.run();
  }
  const stored = [
    { key: "bare", value: "Bare" },
    { key: "name", value: "Ada" },
    { key: "nick", value: "Addy" },
    { key: "nick2", value: "Addy" },
    { key: "second", value: "stored" },
  ];
  assert.deepEqual(session.inspectState().state.scriptStorage, stored);
  const choice = session.view().foregroundAction;
  assert.ok(choice?.kind === "interaction" && choice.interactionKind === "choice");
  session.completeAction({
    actionId: choice.actionId,
    actionKind: "interaction",
    interactionKind: "choice",
    payload: { kind: "selectedOption", optionIndex: 1 },
  });
  session.run();
  assert.equal(session.view().status, "halted");
  assert.deepEqual(session.inspectState().state.scriptStorage, stored);
  assert.equal(binding(session, "pick"), "stored");

  // Inside a save value, `as` belongs to save; a speaker clause needs parentheses.
  const speakerSource = 'speaker mistress {\n  name: "M"\n}\n';
  assert.notEqual(
    compileSource(`${speakerSource}save (askText as mistress "Name?") as "name"\nexit`).plan,
    null,
  );
  assert.deepEqual(
    compileSource(`${speakerSource}let name = askText "Your name?" as mistress`).diagnostics.map(
      ({ code }) => code,
    ),
    ["TSP032"],
  );
});

test("load takes its fallback as ', default:', and the earlier form names the fix", () => {
  const diagnostics = (source: string) =>
    compileSource(source).diagnostics.map(
      (item) => `${item.code} ${item.span.start.column + 1} ${item.message}`,
    );
  const fix =
    "TSP017 18 Write a fallback for load as 'load key, default: value', with a comma and a colon.";

  assert.deepEqual(diagnostics('let v = load "k" default 1'), [fix]);
  assert.deepEqual(diagnostics('let v = load "k" default: 1'), [fix]);
  assert.deepEqual(diagnostics('let v = load "k", default:'), [
    "TSP012 27 Expected a fallback value after 'default:'.",
  ]);
  // The fix is named after a choice key and inside interpolation too.
  assert.equal(
    diagnostics('let v = load askChoice a: "x", b: "y" default "z"')[0],
    "TSP017 39 Write a fallback for load as 'load key, default: value', with a comma and a colon.",
  );
  assert.equal(
    diagnostics('let v = "${load "k" default "x"}"')[0],
    "TSP017 21 Write a fallback for load as 'load key, default: value', with a comma and a colon.",
  );
  // A missing fallback leaves the next statement intact.
  const missing = parse('let v = load "k", default:\nlet ok = 1');
  assert.deepEqual(
    missing.diagnostics.map((item) => item.code),
    ["TSP012"],
  );
  assert.equal(missing.program.statements.length, 2);
});

test("a ', default:' belongs to the nearest load before it", () => {
  const initializer = (source: string) => {
    const [statement] = parse(source).program.statements;
    assert.ok(statement?.kind === "letStatement");
    return statement.initializer;
  };

  // A compact ask in a load key takes the `default:` for its own; grouping gives it to load.
  const askKey = initializer('let v = load((askText "Key?"), default: "x")');
  assert.ok(askKey.kind === "loadExpression" && askKey.defaultValue !== null);

  const loadDefault = initializer('let v = askText "Name?", prefill: load "name", default: "Ada"');
  assert.ok(loadDefault.kind === "interactionExpression");
  assert.ok(loadDefault.prefill?.kind === "loadExpression");
  assert.equal(loadDefault.prefill.defaultValue?.kind, "stringLiteral");

  const list = initializer('let v = [load "a", default: 1, 2]');
  assert.ok(list.kind === "listLiteral" && list.elements.length === 2);
  assert.ok(list.elements[0]?.kind === "loadExpression" && list.elements[0].defaultValue !== null);

  // Inside delimiters a line break does not end the expression, so a comma on the next line binds the same way; outside
  // them a line may not start with a comma (V30 §2).
  const object = initializer('let v = {first: load "k"\n, default: "x"}');
  assert.ok(object.kind === "objectLiteral" && object.properties.length === 1);
  const grouped = initializer('let v = (load "k"\n, default: 7)');
  assert.ok(grouped.kind === "parenthesizedExpression");
  assert.ok(
    grouped.expression.kind === "loadExpression" && grouped.expression.defaultValue !== null,
  );
  assert.notDeepEqual(parse('let v = load "k"\n, default: 7').diagnostics, []);
  // Every `()` list counts, also function parameters and say presentation options.
  for (const [source, warnings] of [
    ['function f(x = load "k"\n, default: 7) { return x }\nsay f()\nexit', ["TSV078"]],
    ['say bubble(color: load "color"\n, default: "red") "Hi", instant\nexit', []],
  ] as const)
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ severity, code }) => `${severity} ${code}`),
      warnings.map((code) => `warning ${code}`),
      source,
    );

  // By the same rule, a compact choice takes `default:` as its own option label; grouping gives the fallback to load.
  for (const source of [
    'let v = load askChoice a: "x", b: "y", default: "z"',
    'let v = (load askChoice a: "x", b: "y"\n, default: "z")',
  ]) {
    let labelled = initializer(source);
    if (labelled.kind === "parenthesizedExpression") labelled = labelled.expression;
    assert.ok(labelled.kind === "loadExpression" && labelled.defaultValue === null, source);
    assert.ok(labelled.key.kind === "interactionExpression", source);
    assert.equal(labelled.key.options.length, 3, source);
  }
  const choiceKey = initializer('let v = load((askChoice a: "x", b: "y"), default: "z")');
  assert.ok(choiceKey.kind === "loadExpression" && choiceKey.defaultValue !== null);
});

/**
 * The rows of the compact interactions in each storage operand position held under an issue, by what holds them: a
 * number answer as a key, which V30 §25 calls wrong; a handle's `state` (V30 §22, §27), which the route warns may be
 * missing.
 */
const COMPACT_HOLDS = {
  key: {
    issue: 6847,
    title: "a number answer as a storage key is V30's TSV038 error in each compact form",
  },
  handle: {
    issue: 6466,
    title: "a handle's state in each storage operand position compiles with no diagnostic",
  },
} as const;
type CompactHold = keyof typeof COMPACT_HOLDS;

/** Each compact interaction in each storage operand position: its source, V30's codes, and what holds it. */
function compactRows(): { source: string; codes: string[]; hold?: CompactHold }[] {
  const values = [
    "askText",
    'askText "Hint?"',
    "askNumber",
    'askNumber "Age?"',
    'askChoice "a", "b"',
    'askChoice default: "A", other: "B"',
    '(askText as mistress "Hint?")',
    '(askChoice as mistress "a", "b")',
    '"${askText}"',
    "wrap(askNumber)",
    'timer(duration: 1 s, async: true, label: askText as mistress "Label?").state',
    'playAudio(file: askText as mistress "File?", async: true).state',
  ];
  // `true` marks a storage key position, where a number answer is a type error rather than a parse error.
  const positions: readonly (readonly [(value: string) => string, boolean])[] = [
    [(value) => `save ${value} as "k"`, false],
    [(value) => `save [${value}] as "k"`, false],
    // A `, default:` after an ungrouped interaction would be a choice label or an ask's error, so these keys are grouped.
    [(value) => `let v = load((${value}), default: "d")`, true],
    [(value) => `let v = load "k", default: ${value}`, false],
    [(value) => `save load "k", default: ${value} as "k"`, false],
    [(value) => `save load((${value}), default: "d") as "k"`, true],
  ];
  return values.flatMap((value) =>
    positions.map(([position, key]) => {
      const handle = value.endsWith(".state");
      const hold: CompactHold | undefined =
        key && value.startsWith("askNumber") ? "key" : handle ? "handle" : undefined;
      return {
        source: position(value),
        codes: hold === "key" ? ["TSV038"] : [],
        ...(hold === undefined ? {} : { hold }),
      };
    }),
  );
}

/** Checks the rows `hold` (a key of `COMPACT_HOLDS`) holds, or those nothing holds. */
function checkCompact(hold: string | undefined): void {
  const prelude =
    'speaker mistress {\n  name: "M"\n}\nfunction wrap(value) { return "${value}" }\n';
  for (const { source, codes } of compactRows().filter((row) => row.hold === hold))
    assert.deepEqual(
      compileSource(`${prelude}${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.code),
      codes,
      source,
    );
}

test("compact interactions parse in every storage operand position", () => {
  checkCompact(undefined);
});

for (const [hold, { title }] of Object.entries(COMPACT_HOLDS))
  test(title, () => {
    checkCompact(hold);
  });

test("load operands may be quoted strings inside interpolation", () => {
  const result = ended(
    'save "Ada" as "k"\nlet key = "missing"\nlet present = "${load "k" + "", default: null}"\nlet absent = "${load key, default: "fallback"}"\nexit',
    ["TSV042", "TSV042"],
  );
  assert.equal(binding(result, "present"), "Ada");
  assert.equal(binding(result, "absent"), "fallback");
});

test("a member named load or default does not start a nested string in interpolation", () => {
  const diagnostics = (member: string) =>
    compileSource(
      `let obj = { load: "Ada", default: "fallback", name: "Bo" }\nsay "\${obj.${member}"\nlet after = 7\nexit`,
    ).diagnostics.map(({ code }) => code);
  // Recovery from the malformed interpolation matches an ordinary member name; parity alone passes if all three
  // spellings lose `TSL005`.
  const control = diagnostics("name");
  assert.equal(control.filter((code) => code === "TSL005").length, 1, control.join());
  assert.deepEqual(diagnostics("load"), control);
  assert.deepEqual(diagnostics("default"), control);
});

test("the key 'lastVersion', written in quotes, is the language's in a save, a load and a delete", () => {
  for (const [line, ...codes] of [
    ['say load(("lastVersion"), default: "1")', "TSV087"],
    // What such a load would give needs no advice about its default, and the types beside it are still checked.
    [
      'let one = load("lastVersion")\nlet two = load("lastVersion", default: null)\nsave 1 as 2',
      "TSV087",
      "TSV087",
      "TSV038",
    ],
    ['delete "lastVersion"', "TSV087"],
    // The problems of the values beside it are told in the same compile.
    ['save "2.0.0" as "lastVersion"\nsave 1 as 2', "TSV087", "TSV038"],
    ['save 3 as "lastVersion.seen"'],
    ['save 3 as "lastversion"'],
  ] as const) {
    const { diagnostics } = compileSource(`${line}\nexit`);
    assert.deepEqual(
      diagnostics.map(({ code }) => code),
      codes,
      line,
    );
  }
});
