import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { parse } from "../../../src/parser.js";
import type {
  GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { freshPlay, playValid } from "../../helpers/runtime/emitted-play.js";
import { everyStopResumed, firstStop } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `a otherwise b` (V30 §18, #850) gives `a`, or `b` when `a` is null, and evaluates `b` only then.

/** A script's own identity function, whose result the compiler types by each call's argument (V30 §11). */
const HIDE = "function hide(value) {\n    return value\n}\n";

function said(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

/** What `source` says, played with `scriptStorage` as its stored values, which compiles with only `warnings`. */
function sayTexts(
  source: string,
  scriptStorage: { key: string; value: SerializableRuntimeValue }[] = [],
  warnings: readonly string[] = [],
): string[] {
  const result = playValid(source, { scriptStorage, warnings });
  assert.equal(result.failure, null, JSON.stringify(result.failure));
  return result.said;
}

function diagnostics(source: string): [string, string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.severity,
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

test("otherwise gives the value unless it is null, and runs the fallback only then", () => {
  // `missing` and `found` are loaded, so the compiler cannot know which is null and warns of no fallback (V30 §18).
  assert.deepEqual(
    sayTexts(
      `let calls = 0
function bump {
    calls += 1
    return 9
}
let missing: integer? = load("missing", default: null)
let found: integer? = load("found", default: null)
say (null otherwise 1) == 1
say (found otherwise 1) == 4
say missing otherwise bump()
// The jump past the unused fallback lands on the save's write.
save found otherwise bump() as "kept"
say load("kept" + "", default: null)
say calls
// A fallback evaluated in place, which would fail here, as one that runs as instructions.
let marks = load("marks", default: [0])
say found otherwise marks[9]
say missing otherwise marks[0]
exit`,
      [
        { key: "found", value: 4 },
        { key: "marks", value: { kind: "list", items: [7] } },
      ],
    ),
    ["true", "true", "9", "4", "1", "4", "7"],
  );
});

test("a fallback that is not null makes the result not null", () => {
  // An integer? with a fallback is an integer, without a check; with a null fallback it stays optional.
  assert.deepEqual(
    sayTexts(
      `${HIDE}let lives: integer? = hide(null)
let left: integer = lives otherwise 3
say left + 1
say (lives otherwise 0) * 2
exit`,
    ),
    ["4", "0"],
  );
  assert.deepEqual(
    diagnostics(
      `${HIDE}let name: string? = hide(null)\nlet shown = name otherwise null\nsay shown + "!"\nexit`,
    ),
    [["error", "TSV043", "'+' needs text (string), but 'shown' is null.", "shown"]],
  );
  // A fallback of another type is a compile error (V30 §18).
  assert.deepEqual(
    diagnostics(
      `${HIDE}let name: string? = hide(null)\nlet shown = name otherwise 0\nsay shown + 1\nexit`,
    )[0]?.slice(1, 3),
    [
      "TSV041",
      "The fallback '0' is a whole number (integer), but the value it stands in for is text (string). Use null or a value of that type instead.",
    ],
  );
});

function outcome(
  source: string,
  storage: { key: string; value: SerializableRuntimeValue }[] = [],
  warnings: readonly string[] = [],
): [string[], [string, string] | null] {
  const { said: texts, failure } = playValid(source, { scriptStorage: storage, warnings });
  return [texts, failure === null ? null : [failure.code, failure.message]];
}

test("after a value of unknown type, otherwise and every null check compile as the if form does (#859)", () => {
  // Three sources of 'x' after 'let x = null': a load of a computed key, of unknown type; and an identity function's
  // result and a copy of a list element it added, which r4-452 reads as its argument (their answers: #6833).
  const sources: ((
    value: number | string | null,
  ) => [string, { key: string; value: SerializableRuntimeValue }[]])[] = [
    (value) => [
      'let n = "a"\nlet x = null\nx = load "k.${n}", default: null',
      value === null ? [] : [{ key: "k.a", value }],
    ],
    (value) => [`${HIDE}let x = null\nx = hide(${JSON.stringify(value)})`, []],
    (value) => [
      `${HIDE}let items = []\nitems.add(hide(${JSON.stringify(value)}))\nlet x = items[0]`,
      [],
    ],
  ];
  const use = (value: string) => `say "\${${value} - 1}"`;
  // Each form with what it says for 5 and for null, and whether a store of its own decides 'x': the load's store is then
  // checked when it runs, with the warning there (V30 §12, V30 §13).
  const forms: [string, string[], string[], boolean?][] = [
    [`if x == null { x = 0 }\n${use("x")}`, ["4"], ["-1"], true],
    [use("(x otherwise 0)"), ["4"], ["-1"]],
    [`let y = x otherwise 0\n${use("y")}`, ["4"], ["-1"]],
    [`x = x otherwise 0\n${use("x")}`, ["4"], ["-1"], true],
    [`let y = x otherwise null otherwise 0\n${use("y")}`, ["4"], ["-1"]],
    [`if x != null {\n    ${use("x")}\n}`, ["4"], []],
    [`if x == null {\n    say "none"\n} else {\n    ${use("x")}\n}`, ["4"], ["none"]],
    ['if x == null or x - 1 > 0 {\n    say "yes"\n}', ["yes"], ["yes"]],
    ['if x != null and x - 1 > 0 {\n    say "yes"\n}', ["yes"], []],
    [`if x == null {\n    exit\n}\n${use("x")}`, ["4"], []],
  ];
  for (const [index, source] of sources.entries())
    for (const [form, five, none, decides] of forms) {
      const warnings = index === 0 && decides === true ? ["TSV041"] : [];
      const script = (
        value: number | string | null,
        check = form,
      ): [string, { key: string; value: SerializableRuntimeValue }[]] => {
        const [start, storage] = source(value);
        return [`${start}\n${check}\nexit`, storage];
      };
      const label = script(5)[0];
      const typed = form.replace(
        /say "\$\{(\w+|\(x otherwise 0\)) - 1\}"/,
        "let count: integer = $1\nsay count",
      );
      if (warnings.length > 0)
        for (const check of [form, typed])
          assert.deepEqual(
            diagnostics(script(5, check)[0]).map(([severity, code, , text]) => [
              severity,
              code,
              text,
            ]),
            [["warning", "TSV041", 'load "k.${n}", default: null']],
            check,
          );
      assert.deepEqual(outcome(...script(5), warnings), [five, null], label);
      assert.deepEqual(outcome(...script(null), warnings), [none, null], label);
      const text = outcome(...script("t"), warnings);
      // (where a store decides 'x', text fails at the load's check, the same for the fallback and the if form)
      if (index === 0 && decides === true)
        assert.deepEqual(
          text,
          [
            [],
            [
              "TSR058",
              `'x' holds a whole number (integer) or null, so it cannot take text (string) "t".`,
            ],
          ],
          label,
        );
      else assert.match(text[1]?.[0] ?? "", /^TSR0(27|58)$/, label);
      // A typed place gets no value that nothing checked: text fails before it is kept there.
      if (typed !== form)
        assert.equal(outcome(...script("t", typed), warnings)[1]?.[0], "TSR058", typed);
    }
  // A parameter without a type, and a get with a null default from a list.
  assert.deepEqual(
    sayTexts(
      `${HIDE}function less(value) {\n    let known = value otherwise 0\n    return known - 1\n}\nlet items = []\nitems.add(hide(5))\nlet first = items.get(0, default: null) otherwise 0\nsay less(null)\nsay less(5)\nsay first - 1\nexit`,
    ),
    ["-1", "4", "4"],
  );
});

test("x = x otherwise d keeps what x held where it was not null, also in parentheses (#859)", () => {
  // The call in the fallback may run 'reset', which ends what is known about 'x', but 'x' was read before it.
  assert.deepEqual(
    sayTexts(
      `${HIDE}let x: integer | string | null = hide(null)\nfunction reset {\n    x = "a"\n}\nfunction chooseZero {\n    return 0\n}\nif x is integer? {\n    x = x otherwise chooseZero()\n    let z: integer = x\n    say z\n}\nexit`,
    ),
    ["0"],
  );
  assert.deepEqual(
    outcome(
      'let n = "a"\nlet x = null\nx = load "k.${n}", default: null\nx = (x otherwise null) otherwise 0\nlet z: integer = x\nsay z\nexit',
      [{ key: "k.a", value: 4 }],
    ),
    [["4"], null],
  );
});

test("a fallback holds a place that held only null to the fallback's type, and checks the outside value a later store brings (ruling 63965)", () => {
  // After the initial null, the only store to 'x' brings an untyped host value, so the fallback types 'y' as a whole
  // number and the run checks 'x' (ruling 63965 on #4217, r4-506).
  const source =
    "let x = null\nrepeat 2 {\n    let y = x otherwise 0\n    say y\n    x = items\n}\nexit";
  assert.deepEqual(
    compileSource(source, { globals: ["items"] }).diagnostics.map(({ severity, code, span }) => [
      severity,
      code,
      source.slice(span.start.offset, span.end.offset),
    ]),
    [["warning", "TSV041", "x"]],
  );
  const run = (items: SerializableRuntimeValue) => {
    const { said, failure } = playValid(source, { globals: { items }, warnings: ["TSV041"] });
    return [said, failure === null ? null : [failure.code, failure.message]];
  };
  assert.deepEqual(run({ kind: "list", items: [1] }), [
    ["0"],
    ["TSR058", "'y' holds a whole number (integer), so it cannot take a list."],
  ]);
  assert.deepEqual(run(1), [["0", "1"], null]);
});

test("a copy of a value of unknown type from a list or dict is of unknown type wherever it goes (#859)", () => {
  // The importer's reduction of a helper that fills a list from a parameter without a type and stores elements back.
  assert.deepEqual(
    diagnostics(`function sexscriptLegacyRandom(limit) {
  return 0
}
function shuffle(deck, ndeck) {
  let newdeckValue = []
  let i = 0
  while i < ndeck {
    if i < newdeckValue.length {
      newdeckValue.add(deck[i])
    }
    let j = sexscriptLegacyRandom(ndeck)
    let temp = newdeckValue[i]
    if j < newdeckValue.length {
      newdeckValue[j] = temp
      newdeckValue.add(temp)
    }
  }
  return newdeckValue
}
let imp: string[] = ["a", "b"]
imp = shuffle(imp, 2)
exit`),
    [],
  );
  /** What a script that compiles without errors says, and the code of its failure. */
  const ran = (source: string): [string[], string | null] => {
    const compiled = compileSource(source);
    const errors = compiled.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    assert.deepEqual(errors, [], source);
    const result = firstStop(compiled.plan!);
    return [said(result.events), result.session.view().failure?.code ?? null];
  };
  // A copy of an element goes back twice, through a list literal, through a branch that may replace it, through a list
  // that text decides, and after a null check. Whole numbers type the call's list, so its result cannot go into `imp`,
  // nor text into its whole numbers (V30 §11, §12); a typed place checks null when the script runs, unless the null
  // check replaced it.
  const holders = [
    {
      start: "let out = []\n    out.add(deck[0])\n    out.add(deck[1])",
      at: (index: number) => `out[${index}]`,
      result: "out",
    },
    {
      start: 'let out = dict{}\n    out["a"] = deck[0]\n    out["b"] = deck[1]',
      at: (index: number) => `out["${"ab"[index]}"]`,
      result: '[out["a"], out["b"]]',
    },
  ];
  const forms: [(at: (index: number) => string) => string, [string[], string | null], string[]][] =
    [
      [(at) => `let temp = ${at(0)}\n    ${at(1)} = temp\n    ${at(0)} = temp`, [[], "TSR058"], []],
      [
        (at) =>
          `let temp = ${at(0)}\n    let pair = [temp, temp]\n    ${at(1)} = pair[0]\n    ${at(0)} = pair[1]`,
        [[], "TSR058"],
        [],
      ],
      [
        (at) =>
          `let temp = ${at(0)}\n    if deck.length > 5 {\n        temp = ${at(1)}\n    }\n    ${at(1)} = temp\n    ${at(0)} = temp`,
        [[], "TSR058"],
        [],
      ],
      [
        (at) =>
          `let temp = ${at(0)}\n    let other = []\n    other.add(temp)\n    other.add("x")\n    ${at(1)} = other[0]\n    ${at(0)} = other[0]`,
        [[], "TSR058"],
        ['"x"'],
      ],
      [
        (at) =>
          `let temp = ${at(0)}\n    if temp == null {\n        temp = "z"\n    }\n    ${at(1)} = temp\n    ${at(0)} = temp`,
        [["zz"], null],
        ['"z"'],
      ],
    ];
  for (const holder of holders)
    for (const [form, none, stores] of forms) {
      const script = (deck: string) =>
        `function helper(deck) {\n    ${holder.start}\n    ${form(holder.at)}\n    return ${holder.result}\n}\nlet imp: string[] = ["p", "q"]\nimp = helper(${deck})\nsay imp[0] + imp[1]\nexit`;
      const label = script('["a", "b"]');
      assert.deepEqual(ran(label), [["aa"], null], label);
      const integers = script("[1, 2]");
      const errors = diagnostics(integers).flatMap(([severity, code, , text]) =>
        severity === "error" ? [`${code} ${text}`] : [],
      );
      for (const text of ["helper([1, 2])", ...stores])
        assert.ok(errors.includes(`TSV041 ${text}`), `${integers}\n${errors.join("\n")}`);
      assert.deepEqual(ran(script("[null, null]")), none, label);
    }
  // A copy that the function returns, and copies that a known value replaces on one path only.
  const first = (deck: string) =>
    `function first(deck) {\n    let out = []\n    out.add(deck[0])\n    let temp = out[0]\n    return temp\n}\nlet name: string = first(${deck})\nsay name\nexit`;
  assert.deepEqual(ran(first('["a"]')), [["a"], null]);
  assert.deepEqual(ran(first("[null]")), [[], "TSR058"]);
  const named = (names: string) =>
    `function pick(names) {\n    let chosen = []\n    chosen.add(names[0])\n    let name = chosen[0]\n    if name == "" {\n        name = "anonymous"\n    }\n    return name\n}\nlet picked: string = pick(${names})\nsay picked\nexit`;
  assert.deepEqual(ran(named('["ann"]')), [["ann"], null]);
  assert.deepEqual(ran(named('[""]')), [["anonymous"], null]);
  assert.deepEqual(ran(named("[null]")), [[], "TSR058"]);
  const grown = (lists: string) =>
    `function grow(lists) {\n    let held = []\n    held.add(lists[0])\n    let items = held[0]\n    if items == null {\n        items = []\n    }\n    items.add(1)\n    return items.length\n}\nsay "\${grow(${lists})}"\nexit`;
  assert.deepEqual(ran(grown("[[5]]")), [["2"], null]);
  assert.deepEqual(ran(grown("[null]")), [["1"], null]);
});

/** A load with a computed key: its value comes from storage, so its type is known only when the script runs. */
const LOADED = 'load("v" + "", default: null)';
/** The storage that gives `LOADED` the value `value` (`null`: none, so the default). */
const stored = (value: SerializableRuntimeValue | null) =>
  value === null ? [] : [{ key: "v", value }];

test("a read of a place that held only loaded values is of unknown type after an assignment", () => {
  // As after 'let x = items[0]' (#859): the variable is of unknown type, so a null check or a fallback replaces null
  // and a use checks what is left when the script runs.
  const start = `let items = []\nitems.add(${LOADED})\nlet holder = { p: null }\nholder.p = ${LOADED}\n`;
  const reads = [
    (check: string) => `let x = null\nx = items[0]\n${check}\nsay "\${x - 1}"`,
    (check: string) => `let x = null\nx = items.get(0, default: null)\n${check}\nsay "\${x - 1}"`,
    (check: string) => `let x = null\nx = holder.p\n${check}\nsay "\${x - 1}"`,
    (check: string) =>
      `function less(x) {\n    x = items[0]\n    ${check}\n    say "\${x - 1}"\n}\nless(1)`,
  ];
  for (const read of reads)
    for (const check of ["if x == null { x = 0 }", "x = x otherwise 0"]) {
      const script = `${start}${read(check)}\nexit`;
      // (V30 §13: the check excludes null, not another type, so the subtraction warns and is checked when it runs)
      assert.deepEqual(outcome(script, stored(5), ["TSV043"]), [["4"], null], script);
      assert.deepEqual(outcome(script, stored(null), ["TSV043"]), [["-1"], null], script);
      assert.equal(outcome(script, stored("t"), ["TSV043"])[1]?.[0], "TSR027", script);
    }
  // An element that a method removes, where another element took null, is such a value too: a typed place or parameter
  // checks it when the script runs.
  const removed: [string, string][] = [
    [
      `let items = []\nitems.add(${LOADED})\nitems.add(null)\nlet kept: integer = items.removeFirst()\nsay kept\nexit`,
      "5",
    ],
    [
      `function twice(n: integer) {\n    return n * 2\n}\nlet items = []\nitems.add(${LOADED})\nitems.add(null)\nsay twice(items.removeFirst())\nexit`,
      "10",
    ],
    [
      `let d = dict{}\nd["a"] = ${LOADED}\nd["b"] = null\nlet kept: integer = d.remove("a")\nsay kept\nexit`,
      "5",
    ],
  ];
  for (const [script, said] of removed) {
    // (the integer place or parameter takes a value of unknown type: the store's warning and its check)
    assert.deepEqual(outcome(script, stored(5), ["TSV041"]), [[said], null], script);
    assert.equal(outcome(script, stored("t"), ["TSV041"])[1]?.[0], "TSR058", script);
  }
  // A store that decides the elements later still decides them for the loop, which checks them when they are added.
  assert.deepEqual(
    diagnostics(
      `${HIDE}let bets = []\nfunction fill {\n    bets.add(hide(5))\n    for e in bets {\n        if e == null {\n            say "none"\n        }\n    }\n}\nfunction reset {\n    bets = [5, 10]\n}\nfill()\nreset()\nexit`,
    ).map(([, code, , text]) => [code, text]),
    [["TSV046", "e == null"]],
  );
});

test("a loop variable over loaded values is of unknown type, so a null check of it is no constant test", () => {
  const loops = [
    `let items = []\nitems.add(${LOADED})\nfor x in items {\n    if x == null { x = 0 }\n    say "\${x - 1}"\n}\nexit`,
    `let d = dict{}\nd["a"] = ${LOADED}\nfor k, x in d {\n    if x == null { x = 0 }\n    say "\${x - 1}"\n}\nexit`,
  ];
  for (const loop of loops) {
    // (the subtraction's warning, and no TSV046 at the null check)
    assert.deepEqual(
      diagnostics(loop).map(([severity, code]) => `${severity} ${code}`),
      ["warning TSV043"],
      loop,
    );
    assert.deepEqual(outcome(loop, stored(5), ["TSV043"]), [["4"], null], loop);
    assert.deepEqual(outcome(loop, stored(null), ["TSV043"]), [["-1"], null], loop);
  }
});

test("a null check removes the null of a copy of a place that took null first", () => {
  // A copy, also of an element that a method gives, keeps that null as a value of its own, so after the check it holds
  // the text that replaced it, also where the list or dict it goes into was read before its first value, which a first
  // check decides for the next.
  const targets = [
    ["let other = []\nif other.length > 0 {\n    say other[0]\n}", "other.add(x)", "other[0]"],
    [
      'let other = dict{}\nif other.contains("a") {\n    say other["a"]\n}',
      'other["a"] = x',
      'other["a"]',
    ],
  ];
  for (const [target, store, read] of targets)
    for (const copy of [
      ...["out[0]", "out.get(0, default: null)", "out.removeLast()"].map(
        (value) => `let x = ${value}\nif x == null {\n    x = "z"\n}\n${target}\n${store}`,
      ),
      `${target}\nfor x in out {\n    if x == null {\n        x = "z"\n    }\n    ${store}\n}`,
    ]) {
      const source = `let out = []\nout.add(null)\n${copy}\nlet kept: string = ${read}\nsay kept\nexit`;
      // The warning that the checked copy may still be null is #6411's (V30 §13).
      assert.deepEqual(sayTexts(source, [], ["TSV041"]), ["z"], source);
    }
  // Without the check, the copy may still be null.
  assert.deepEqual(
    diagnostics(
      'let out = []\nout.add(null)\nout.add("q")\nlet x = out[0]\nlet kept: string = x\nexit',
    ).map(([, code, , text]) => [code, text]),
    [["TSV041", "x"]],
  );
});

test("a variable of unknown type holds null after a copy of a place that held only null", () => {
  // As after 'let x = out[0]': a null check or a fallback replaces the null, also where a method, a member, a dict, an
  // object, or a function gives the copy, and in a parameter without a type.
  const reads: [string, string][] = [
    ["let out = [null]", "out[0]"],
    ["let out = [null]", "out.get(0, default: null)"],
    ["let out = [null]", "out.removeLast()"],
    ["let out = [null]", "out.last"],
    ["let d = dict{ a: null }", 'd["a"]'],
    ["let p = { v: null }", "p.v"],
    ["let out = [null]\nfunction first {\n    return out[0]\n}", "first()"],
  ];
  for (const check of ['if x == null {\n    x = "z"\n}', 'x = x otherwise "z"']) {
    const sources = [
      ...reads.map(
        ([start, read]) =>
          `${HIDE}${start}\nlet x = hide(null)\nx = ${read}\n${check}\nsay x + "!"\nexit`,
      ),
      `let out = [null]\nfunction shout(x) {\n    x = out[0]\n    ${check}\n    return x + "!"\n}\nsay shout(1)\nexit`,
    ];
    for (const source of sources) assert.deepEqual(sayTexts(source), ["z!"], source);
  }
  // Without a check it is null, and a later store that decides the place decides what the copy holds.
  const start = `${HIDE}let out = [null]\nlet x = hide(null)\nx = out[0]\n`;
  for (const [source, message] of [
    [
      `${start}say x + "!"\nexit`,
      `'+' joins text only with other text, not with null. Put the value in the text instead, as in "\${x}!".`,
    ],
    [
      `${start}if x == null {\n    x = "z"\n}\nsay x + "!"\nout.add(5)\nexit`,
      "'x' may be a whole number (integer). Check it first: if x is string { ... }",
    ],
  ] as const)
    assert.deepEqual(
      diagnostics(source).map(([, code, text]) => [code, text]),
      [["TSV043", message]],
      source,
    );
  // Where the next check cannot start with what decided the place, here a list with an element of unknown type, the
  // variable keeps the copy, so a use that needs a number is still checked.
  const loop = (use: string) =>
    `${HIDE}let items = []\nitems.add(hide(1))\nlet x = null\nlet y = hide(null)\nrepeat 2 {\n    y = x\n    if y == null {\n        y = 0\n    }\n${use}\n    x = items\n}\nexit`;
  assert.deepEqual(
    diagnostics(loop("    say y + 1")).map(([, code, , text]) => [code, text]),
    [["TSV043", "y"]],
  );
  assert.deepEqual(
    sayTexts(
      loop('    if y is integer {\n        say "integer"\n    } else {\n        say "list"\n    }'),
    ),
    ["integer", "list"],
  );
});

test("a sum after a fallback that may run, and after one that never runs, where the fallback may change the narrowed value", () => {
  const source = (value: string) =>
    `${HIDE}let count: integer? = hide(1)
let other: integer? = hide(null)
function reset {
    count = null
    return 0
}
if count != null {
    let result = ${value} otherwise reset()
    say count + 1
}
exit`;
  const sum = [
    "warning",
    "TSV043",
    "'+' needs a number, but 'count' may be null here. If it is, the Tease stops with an error at this line. Check 'count' first, as in 'if count != null { say count + 1 }', or give a fallback, as in '(count otherwise 0)'. 'count' may be changed by a function or a file the script calls before this line.",
    "count",
  ];
  // A fallback that may run ends the narrowing.
  assert.deepEqual(diagnostics(source("other")), [sum]);
  // #6669: today a fallback that never runs ends it too, so the sum warns beside the fallback's own warning.
  assert.deepEqual(diagnostics(source("count")), [
    [
      "warning",
      "TSV062",
      "'count' is never null here, so the fallback after 'otherwise' is never used. Remove 'otherwise reset()'.",
      "otherwise reset()",
    ],
    sum,
  ]);
});

test("a chain gives the first value that is not null, from left to right", () => {
  const source = (nickname: string, saved: string) =>
    `${HIDE}let tried = []
function note(given, step) {
    tried.add(step)
    return given
}
let nickname: string? = hide(${nickname})
let saved: string? = hide(${saved})
let name = note(nickname, 1) otherwise note(saved, 2) otherwise note("pet", 3)
say "\${name} \${tried.join("")}"
exit`;
  assert.deepEqual(sayTexts(source('"Bo"', '"Al"'), [], ["TSV078"]), ["Bo 1"]);
  assert.deepEqual(sayTexts(source("null", '"Al"'), [], ["TSV078"]), ["Al 12"]);
  assert.deepEqual(sayTexts(source("null", "null"), [], ["TSV078"]), ["pet 123"]);
});

test("a chosen fallback and a found value are read when they are evaluated, also in a chain (V30 §5, §18)", () => {
  // Loaded values: `none` may be null and is, `x` never is, so a fallback after it is never used (TSV062, V30 §18).
  const cases = [
    ["(none otherwise x) + [x.removeFirst()]", "[7, 8, 7]", []],
    ["(none otherwise none otherwise x) + [x.removeFirst()]", "[7, 8, 7]", []],
    ["(none otherwise (x otherwise [0])) + [x.removeFirst()]", "[7, 8, 7]", ["TSV062"]],
    ["(x otherwise [0]) + [x.removeFirst()]", "[7, 8, 7]", ["TSV062"]],
    ["(x otherwise [0])[x.removeFirst() - 6]", "8", ["TSV062"]],
    // A changing method on the chosen value changes the copy, which its calculated receiver is.
    ["{ a: (none otherwise x).removeFirst(), b: x }", "{ a: 7, b: [7, 8] }", []],
  ] as const;
  for (const [expression, expected, warnings] of cases)
    assert.deepEqual(
      sayTexts(
        `let none: integer[]? = load("none", default: null)
let x = load("x", default: [0])
say ${expression}
exit`,
        [{ key: "x", value: { kind: "list", items: [7, 8] } }],
        warnings,
      ),
      [expected],
      expression,
    );
  assert.deepEqual(
    sayTexts(
      `let none: integer dict? = load("none", default: null)
let d = load("d", default: dict { a: 0 })
say (none otherwise d)[["a"][d.remove("a") - 7]]
exit`,
      [
        {
          key: "d",
          value: {
            kind: "dict",
            entries: [
              { key: "a", value: 7 },
              { key: "b", value: 8 },
            ],
          },
        },
      ],
    ),
    ["7"],
  );
});

test("otherwise beside any other operator needs parentheses, and one error names both readings, each of which compiles", () => {
  const cases: [string, string, string, string, string][] = [];
  for (const operator of ["+", "-", "*", "/", "%"])
    cases.push(
      [
        `a otherwise 3 ${operator} 2`,
        `(a otherwise 3) ${operator} 2`,
        `a otherwise (3 ${operator} 2)`,
        "uses 3 when 'a' is null",
        `uses '3 ${operator} 2' when 'a' is null`,
      ],
      [
        `3 ${operator} a otherwise 2`,
        `3 ${operator} (a otherwise 2)`,
        `(3 ${operator} a) otherwise 2`,
        "uses 2 when 'a' is null",
        `uses 2 when '3 ${operator} a' is null`,
      ],
    );
  cases.push(
    [
      "-a otherwise 2",
      "-(a otherwise 2)",
      "(-a) otherwise 2",
      "uses 2 when 'a' is null",
      "uses 2 when '-a' is null",
    ],
    [
      "+a otherwise 2",
      "+(a otherwise 2)",
      "(+a) otherwise 2",
      "uses 2 when 'a' is null",
      "uses 2 when '+a' is null",
    ],
    [
      "a otherwise 1..=3",
      "(a otherwise 1)..=3",
      "a otherwise (1..=3)",
      "uses 1 when 'a' is null",
      "uses '1..=3' when 'a' is null",
    ],
    [
      "1..a otherwise 3",
      "1..(a otherwise 3)",
      "(1..a) otherwise 3",
      "uses 3 when 'a' is null",
      "uses 3 when '1..a' is null",
    ],
    // The operators that bind more loosely: a comparison on either side, a type test, `not`, `and`, and `or`.
    [
      "a otherwise 3 == 2",
      "(a otherwise 3) == 2",
      "a otherwise (3 == 2)",
      "uses 3 when 'a' is null",
      "uses '3 == 2' when 'a' is null",
    ],
    [
      "3 <= a otherwise 2",
      "3 <= (a otherwise 2)",
      "(3 <= a) otherwise 2",
      "uses 2 when 'a' is null",
      "uses 2 when '3 <= a' is null",
    ],
    [
      "a otherwise 3 is integer",
      "(a otherwise 3) is integer",
      "a otherwise (3 is integer)",
      "uses 3 when 'a' is null",
      "uses '3 is integer' when 'a' is null",
    ],
    [
      "not c otherwise true",
      "not (c otherwise true)",
      "(not c) otherwise true",
      "uses true when 'c' is null",
      "uses true when 'not c' is null",
    ],
    [
      "c otherwise false and true",
      "(c otherwise false) and true",
      "c otherwise (false and true)",
      "uses false when 'c' is null",
      "uses 'false and true' when 'c' is null",
    ],
    [
      "true or c otherwise false",
      "true or (c otherwise false)",
      "(true or c) otherwise false",
      "uses false when 'c' is null",
      "uses false when 'true or c' is null",
    ],
    [
      "true and c otherwise false",
      "true and (c otherwise false)",
      "(true and c) otherwise false",
      "uses false when 'c' is null",
      "uses false when 'true and c' is null",
    ],
    [
      '"${a otherwise 3 != 2}"',
      "(a otherwise 3) != 2",
      "a otherwise (3 != 2)",
      "uses 3 when 'a' is null",
      "uses '3 != 2' when 'a' is null",
    ],
    // Inside a larger expression, each reading is one of all of it, so that it needs no more parentheses.
    [
      "a otherwise 0 == 0 and true",
      "(a otherwise 0) == 0 and true",
      "a otherwise (0 == 0 and true)",
      "uses 0 when 'a' is null",
      "uses '0 == 0 and true' when 'a' is null",
    ],
    [
      "true or a otherwise 0 > 2",
      "true or (a otherwise 0) > 2",
      "(true or a) otherwise (0 > 2)",
      "uses 0 when 'a' is null",
      "uses '0 > 2' when 'true or a' is null",
    ],
    [
      "not a otherwise 0 == 0",
      "not (a otherwise 0) == 0",
      "(not a) otherwise (0 == 0)",
      "uses 0 when 'a' is null",
      "uses '0 == 0' when 'not a' is null",
    ],
    [
      "a otherwise b + 3 == 5",
      "(a otherwise b) + 3 == 5",
      "a otherwise (b + 3 == 5)",
      "uses 'b' when 'a' is null",
      "uses 'b + 3 == 5' when 'a' is null",
    ],
    // Both sides, a chain, and the issue's own example: the error quotes what was written.
    [
      "2 * a otherwise 3 + 1",
      "2 * (a otherwise 3) + 1",
      "(2 * a) otherwise (3 + 1)",
      "uses 3 when 'a' is null",
      "uses '3 + 1' when '2 * a' is null",
    ],
    [
      "a otherwise b otherwise 3 + 1",
      "(a otherwise b otherwise 3) + 1",
      "a otherwise b otherwise (3 + 1)",
      "uses 3 when 'a otherwise b' is null",
      "uses '3 + 1' when 'a otherwise b' is null",
    ],
    [
      "a otherwise b otherwise 3 > 1",
      "(a otherwise b otherwise 3) > 1",
      "a otherwise b otherwise (3 > 1)",
      "uses 3 when 'a otherwise b' is null",
      "uses '3 > 1' when 'a otherwise b' is null",
    ],
    [
      "1 == a otherwise b otherwise 3",
      "1 == (a otherwise b otherwise 3)",
      "(1 == a) otherwise b otherwise 3",
      "uses 3 when 'a otherwise b' is null",
      "uses 3 when '(1 == a) otherwise b' is null",
    ],
    [
      'path.lastIndexOf("/") otherwise -1 + 1',
      '(path.lastIndexOf("/") otherwise -1) + 1',
      'path.lastIndexOf("/") otherwise (-1 + 1)',
      "uses -1 when 'path.lastIndexOf(\"/\")' is null",
      "uses '-1 + 1' when 'path.lastIndexOf(\"/\")' is null",
    ],
  );
  const source = (said: string) =>
    `${HIDE}let a: integer? = hide(null)\nlet b: integer? = hide(null)\nlet c: boolean? = hide(null)\nlet path = "a/b"\nsay ${said}\nexit`;
  for (const [written, nearest, all, nearestMeaning, allMeaning] of cases) {
    assert.deepEqual(
      diagnostics(source(written)),
      [
        [
          "error",
          "TSP041",
          `It is unclear what 'otherwise' belongs to. Put parentheses around what to work out first. '${nearest}' ${nearestMeaning}. '${all}' ${allMeaning}.`,
          "otherwise",
        ],
      ],
      written,
    );
    // Pasted where it was written, a reading may still be of the wrong type, but it needs no more parentheses.
    for (const reading of [nearest, all]) {
      const pasted = written.startsWith('"') ? `"\${${reading}}"` : reading;
      assert.deepEqual(
        diagnostics(source(pasted)).filter(([, code]) => code.startsWith("TSP")),
        [],
        pasted,
      );
    }
  }
  // A reading too long to quote, or of an expression with another error, gets only the explanation and instruction.
  assert.deepEqual(
    diagnostics(
      'let a: string? = null\nlet b: string? = null\nsay a otherwise "a fallback long enough to need a generic text" + "!"\n' +
        'say a otherwise "x" == "y" and b otherwise "x" == "y"\nsay a otherwise b + "!" otherwise "x"\nexit',
    ).map((diagnostic) => diagnostic[2]),
    Array(4).fill(
      "It is unclear what 'otherwise' belongs to. Put parentheses around what to work out first.",
    ),
  );
});

test("every reading TSP041 quotes parses without an error where it is pasted, wherever the expression stands", () => {
  // Expressions with an unclear `otherwise` beside every operator, in chains and groups, across lines, and beside other
  // errors, each in every place an expression stands, also where a leading '(' would change a command's form.
  const expressions = new Set([
    "a otherwise b + c",
    "a otherwise b == c and ready",
    "ready or a otherwise b > c",
    "not a otherwise b == c",
    "a otherwise b otherwise c > d",
    "1 == a otherwise b otherwise c",
    "a + b otherwise c otherwise d",
    "a otherwise -b otherwise c > d",
    "-a otherwise b",
    "--a otherwise b",
    "a otherwise b is integer",
    "ready and a otherwise b is integer",
    "a is integer or b otherwise c == d",
    "a otherwise (b otherwise c + d)",
    "a otherwise f(b otherwise c + d)",
    "(a otherwise b + c) + d",
    "f(a otherwise b + c) otherwise d",
    "a otherwise b + c otherwise d",
    "a otherwise b > c and d otherwise 0 > 2",
    "a otherwise b == not c",
    "a otherwise\n b + c",
    "not\n a otherwise b == c",
    'a otherwise "\\q" + "x"',
  ]);
  for (const left of ["+", "*", ".."])
    for (const right of ["-", "/", "..="]) expressions.add(`a ${left} b otherwise c ${right} d`);
  for (const operator of ["==", "<=", "and", "or"])
    expressions.add(`a otherwise b ${operator} c`).add(`a ${operator} b otherwise c`);
  const places: readonly (readonly [string, (expression: string) => string])[] = [
    ["let", (x) => `let result = ${x}`],
    ["if", (x) => `if ${x} {\n  say "yes"\n}`],
    ["say", (x) => `say ${x}`],
    ["pacing", (x) => `say "hi", ${x}`],
    ["bounded say", (x) => `say (${x}, instant)`],
    ["say value", (x) => `let result = say ${x}, instant`],
    ["say value alone", (x) => `let result = say ${x}`],
    ["lexer error after", (x) => `let result = ${x}@`],
    ["interpolation", (x) => `say "answer: \${${x}}"`],
    ["argument", (x) => `say f(${x})`],
    ["list", (x) => `let result = [${x}]`],
    ["compact load", (x) => `let result = load ${x}, default: 0`],
    ["popup", (x) => `showPopup ${x}`],
    ["wait", (x) => `wait ${x}`],
    // Inside a block: a statement of a function, and the head of a media cue, which is no statement on its own.
    ["function", (x) => `function g {\n  return ${x}\n}`],
    ["cue", (x) => `playAudio "a.mp3" {\n  beforeEnd ${x} {\n    say "cue"\n  }\n}`],
  ];
  const before =
    "function f(value) {\n  return value\n}\nlet a = f(null)\nlet b = f(null)\nlet c = f(null)\nlet d = f(null)\nlet ready = true\n";
  // The part of `expression` that a reading is of: its text, also over lines, without the parentheses a reading adds.
  const bare = (text: string) => text.replace(/\n\s*/gu, " ").replace(/[()]/gu, "");
  const paste = (expression: string, reading: string) => {
    for (let length = bare(reading).length; length <= expression.length; length += 1)
      for (let start = 0; start + length <= expression.length; start += 1) {
        const part = expression.slice(start, start + length);
        if (bare(part) === bare(reading))
          return `${expression.slice(0, start)}${reading}${expression.slice(start + length)}`;
      }
    assert.fail(`'${reading}' is no reading of '${expression}'`);
  };
  const UNCLEAR =
    "It is unclear what 'otherwise' belongs to. Put parentheses around what to work out first.";
  const quoted = new Set<string>();
  for (const expression of expressions)
    for (const [place, wrap] of places)
      for (const { code, message } of parse(`${before}${wrap(expression)}\nexit\n`).diagnostics) {
        if (code !== "TSP041") continue;
        const readings = message
          .slice(UNCLEAR.length)
          .matchAll(/ '(.+?)' uses .*? when '.+?' is null\./gu);
        for (const [, reading] of readings) {
          const pasted = `${before}${wrap(paste(expression, reading!))}\nexit\n`;
          assert.deepEqual(
            parse(pasted).diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
            [],
            `${place}: ${pasted}`,
          );
          quoted.add(`${place}: ${expression}`);
        }
      }
  // Readings are shown where they hold, and words where a '(' would change the command or the value has another error.
  for (const place of [
    "let",
    "if",
    "say",
    "pacing",
    "bounded say",
    "interpolation",
    "argument",
    "list",
    "wait",
    "function",
    "cue",
  ])
    assert.ok(quoted.has(`${place}: a otherwise b + c`), place);
  for (const shown of [
    "say value: a otherwise b + c",
    "say value alone: a otherwise b + c",
    "lexer error after: a otherwise b + c",
    "compact load: a otherwise b + c",
    "popup: a otherwise b + c",
    'let: a otherwise "\\q" + "x"',
    "let: a .. b otherwise c ..= d",
  ])
    assert.ok(!quoted.has(shown), shown);
});

test("both readings of a type test with a grouped type keep its ')', and a boolean fallback for an integer is an error", () => {
  const header = `${HIDE}let a: integer? = hide(null)\nlet b: integer? = hide(null)\n`;
  for (const test of ["is (integer)", "is (integer | string)", "is not (integer | string)"]) {
    const [message] = diagnostics(`${header}say a otherwise b ${test}\nexit`).map(
      (diagnostic) => diagnostic[2],
    );
    const readings = [...(message ?? "").matchAll(/'([^']*)' uses /gu)].map((match) => match[1]);
    assert.deepEqual(readings, [`(a otherwise b) ${test}`, `a otherwise (b ${test})`], test);
    // The first reading compiles; the second's fallback is a boolean standing in for an integer (V30 §18).
    const errors = readings.map((reading) =>
      diagnostics(`${header}say ${reading}\nexit`).filter(([severity]) => severity === "error"),
    );
    assert.deepEqual(
      errors,
      [
        [],
        [
          [
            "error",
            "TSV041",
            `The fallback 'b ${test}' is true or false (boolean), but the value it stands in for is a whole number (integer). Use null or a value of that type instead.`,
            `b ${test}`,
          ],
        ],
      ],
      test,
    );
  }
});

test("otherwise needs no parentheses in a chain, in an interpolation, and before a sign or a unit", () => {
  assert.deepEqual(
    sayTexts(
      `${HIDE}let path = "a/b/c"
let count: integer? = hide(null)
let nickname: string? = hide(null)
let delay: duration? = hide(null)
say path.lastIndexOf("/") otherwise -1
say "abc".lastIndexOf("/") otherwise -1
say (delay otherwise 5 s) == 5 s
say nickname otherwise count otherwise "you"
say "\${nickname otherwise "you"} \${count otherwise 0}"
exit`,
    ),
    ["3", "-1", "true", "you", "you 0"],
  );
});

test("with parentheses, either reading compiles and runs as written", () => {
  // The warnings that a fallback after a value of 'hide' is never used are #5717's (V30 §18).
  assert.deepEqual(
    sayTexts(
      `${HIDE}let five: number? = hide(5)
let known = hide(4)
let none = hide(null)
say (five otherwise 3) + 2
say five otherwise (3 + 2)
say (five otherwise 3) / 2
say five otherwise (3 / 2)
say 2 * (known otherwise 5)
say (2 * known) otherwise 5
say -(none otherwise 1)
say (-known) otherwise 1
let off: boolean? = hide(false)
say (off otherwise true) == false
say off otherwise (true == false)
let total = 0
for step in (none otherwise 1)..=3 {
    total += step
}
for step in none otherwise (1..=2) {
    total += step * 10
}
say total
exit`,
      [],
      ["TSV062", "TSV062", "TSV062", "TSV062", "TSV062", "TSV062", "TSV062", "TSV062", "TSV062"],
    ),
    ["7", "5", "2.5", "5", "8", "8", "-1", "-4", "true", "false", "36"],
  );
});

// (a value that may be null comes from storage, `load` with its key declared by the place: V30 §11 types an identity
// function's result by each call's argument, so `hide(null)` would be null itself)
test("a null check also names a fallback of the value's type, but not for a value that is changed", () => {
  const messages = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.message);
  const cause = (name: string, line = 1) =>
    `'${name}' must be checked for null before it is used here: 'load' on line ${line} can give null.`;
  for (const [declared, use, check] of [
    [
      "integer",
      "say n + 1",
      "Check 'n' first, as in 'if n != null { say n + 1 }', or give a fallback, as in '(n otherwise 0)'.",
    ],
    [
      "number",
      "say n * 2",
      "Check 'n' first, as in 'if n != null { say n * 2 }', or give a fallback, as in '(n otherwise 0)'.",
    ],
    [
      "string",
      'say n + "!"',
      `Check 'n' first, as in 'if n != null { say n + "!" }', or give a fallback, as in '(n otherwise "")'.`,
    ],
    // Text reverse() gives a new text, so unlike a list's, it changes nothing.
    ["string", "say n.reverse()", "Check 'n' first, as in 'if n != null { say n.reverse() }'."],
    [
      "boolean",
      "if n {\n    say 1\n}",
      "Check that 'n' is not null first, or give a fallback, as in 'n otherwise false'.",
    ],
  ] as const)
    assert.deepEqual(
      messages(`let n: ${declared}? = load("n", default: null)\n${use}`),
      [`${cause("n")} ${check}`],
      use,
    );
  // A value that is not a variable, and a store into a narrower place.
  assert.deepEqual(messages('say "a/b".lastIndexOf("/") + 1'), [
    `'"a/b".lastIndexOf("/")' must be checked for null before it is used here: 'lastIndexOf' on line 1 can give null. Keep '"a/b".lastIndexOf("/")' in a new variable, as in 'let value = "a/b".lastIndexOf("/")', and check it, as in 'if value != null { say value + 1 }', or give a fallback, as in '("a/b".lastIndexOf("/") otherwise 0)'.`,
  ]);
  assert.deepEqual(messages('let n: integer? = load("n", default: null)\nlet m: integer = n'), [
    `${cause("n")} Check that 'n' is not null first, or give a fallback, as in 'n otherwise 0'.`,
  ]);
  // A fallback would be a copy, so a value that an assignment or a method changes gets only the check.
  for (const [source, name, check] of [
    [
      'let p: object? = load("p", default: { name: "a" })\np.name = "b"',
      "p",
      `Check 'p' first, as in 'if p != null { p.name = "b" }'.`,
    ],
    [
      'let n: integer[]? = load("n", default: [1])\nn[0] = 2',
      "n",
      "Check 'n' first, as in 'if n != null { n[0] = 2 }'.",
    ],
    ['let n: integer? = load("n", default: 1)\nn += 1', "n", "Check that 'n' is not null first."],
    [
      'let n: integer[]? = load("n", default: [1])\nn.add(2)',
      "n",
      "Check 'n' first, as in 'if n != null { n.add(2) }'.",
    ],
    [
      'let n: integer[]? = load("n", default: [1])\nn.sort()',
      "n",
      "Check 'n' first, as in 'if n != null { n.sort() }'.",
    ],
    [
      'let n: integer[]? = load("n", default: [1])\nn.reverse()',
      "n",
      "Check 'n' first, as in 'if n != null { n.reverse() }'.",
    ],
    // Also a value that the changed place is part of.
    [
      'let n: object? = load("n", default: { toy: { name: "a" } })\nn.toy.name = "b"',
      "n",
      `Check 'n' first, as in 'if n != null { n.toy.name = "b" }'.`,
    ],
    [
      'let n: integer[][]? = load("n", default: [[1]])\nn[0][0] = 3',
      "n",
      "Check 'n' first, as in 'if n != null { n[0][0] = 3 }'.",
    ],
  ] as const)
    assert.deepEqual(messages(source), [`${cause(name)} ${check}`], source);
  // So does a handle, for which no fallback can be written.
  assert.deepEqual(
    messages('let n = null\nlet x = true\nif x {\n    n = playAudio async "a.mp3"\n}\nn.stop()'),
    [
      "'n' must be checked for null before it is used here: it is set to null on line 1. Check 'n' first, as in 'if n != null { n.stop() }'.",
    ],
  );
  // A read still gets a fallback, also the index of an element that is set.
  assert.deepEqual(
    messages(
      'let n: object? = load("n", default: { toys: [1] })\nsay n.toys\nlet i: integer? = load("i", default: 0)\nlet toys = [1]\ntoys[i] = 2',
    ),
    [
      `${cause("n")} Check 'n' first, as in 'if n != null { say n.toys }', or give a fallback of the same type with 'otherwise'.`,
      `${cause("i", 3)} Check 'i' first, as in 'if i != null { toys[i] = 2 }', or give a fallback, as in 'i otherwise 0'.`,
    ],
  );
});

// (each refused where the null check would stand: a wait's operand, a list's count(), an add into a loaded object's list)
const loadedNull = (source: string) =>
  compileSource(`${source}\nexit`).diagnostics.map(({ severity, message }) => [severity, message]);
const loadedCause =
  "'n' must be checked for null before it is used here: 'load' on line 1 can give null.";

test("a null check of a loaded duration at a wait names its fallback", () => {
  assert.deepEqual(loadedNull('let n: duration? = load("n", default: null)\nwait n'), [
    [
      "error",
      `${loadedCause} Check 'n' first, as in 'if n != null { wait n }', or give a fallback of the same type with 'otherwise'.`,
    ],
  ]);
});

test("a null check of a loaded list names its fallback at count() and only the check at an add into its object's list", () => {
  for (const [source, check] of [
    [
      'let n: integer[]? = load("n", default: null)\nsay n.count()',
      "Check 'n' first, as in 'if n != null { say n.count() }', or give a fallback of the same type with 'otherwise'.",
    ],
    [
      'let n: object? = load("n", default: { toys: [1] })\nn.toys.add(2)',
      "Check 'n' first, as in 'if n != null { n.toys.add(2) }'.",
    ],
    [
      'let n: object? = load("n", default: { toys: [1] })\n(n).toys.add(2)',
      "Check 'n' first, as in 'if n != null { (n).toys.add(2) }'.",
    ],
  ] as const)
    assert.deepEqual(loadedNull(source), [["error", `${loadedCause} ${check}`]], source);
});

test("a fallback that asks waits only for a null value, also across a save and restore", async () => {
  const source = `let nickname: string? = load("nickname", default: null)
let name = nickname otherwise askText "Name?"
say "Hi \${name}"
exit`;
  assert.deepEqual(sayTexts(source, [{ key: "nickname", value: "Bo" }]), ["Hi Bo"]);

  const { session: asking, restore } = await freshPlay(source);
  const answer = (session: GeneratedRuntimeSession) => {
    const action = session.view().foregroundAction;
    assert.ok(action?.kind === "interaction");
    const completed = session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: action.interactionKind,
      payload: { kind: "submittedText", submittedText: "Alex" },
    });
    assert.equal(completed.outcome.kind, "completed");
    const finished = session.run();
    assert.equal(session.view().status, "halted");
    return [...completed.events, ...finished.events];
  };
  const asked = asking.run().events;
  assert.equal(asking.view().foregroundAction?.kind, "interaction");
  const save = asking.exportSave();
  const restored = restore(save);
  assert.equal(restored.exportSave(), save);
  const uninterrupted = answer(asking);
  const resumed = answer(restored);
  assert.deepEqual(resumed, uninterrupted);
  assert.deepEqual(said([...asked, ...resumed]), ["Name?", "Hi Alex"]);
});

test("a fallback that runs as instructions resumes at every statement stop", () => {
  const plan = compileValidPlan(`function twice(n) {
    return n * 2
}
let count: integer? = load("count", default: null)
let result = count otherwise twice(4)
say result
exit`);
  for (const [stored, expected] of [
    [[], "8"],
    [[{ key: "count", value: 2 }], "2"],
  ] as const) {
    const { status, events, stops } = everyStopResumed(plan, { scriptStorage: [...stored] });
    assert.equal(status, "halted", expected);
    assert.deepEqual(said(events), [expected], expected);
    assert.ok(stops >= 4, `${expected}: ${stops} stops`);
  }
});

test("&&, ||, !, and ?? each give one error that names the word, and parsing goes on with the word", () => {
  const spaced = (word: string, written: string, example: string) => [
    "error",
    "TSP037",
    `TeaseScript writes '${word}' with a space on each side instead of '${written}': ${example}`,
    written,
  ];
  const and = spaced("and", "&&", 'if a and b { say "both" }');
  const or = spaced("or", "||", 'if a or b { say "one or both" }');
  const not = [
    "error",
    "TSP037",
    `TeaseScript writes 'not' with a space on each side instead of '!': if not a { say "not a" }`,
    "!",
  ];
  const otherwise = spaced("otherwise", "??", 'let name = nickname otherwise "pet"');
  for (const [source, expected] of [
    ['let a = true\nlet b = false\nif a && b { say "x" }\nexit', [and]],
    ['let a = true\nif a || false { say "x" }\nexit', [or]],
    ['let a = true\nif !a { say "x" }\nexit', [not]],
    [`${HIDE}let a: integer? = hide(null)\nlet b = a ?? 0\nexit`, [otherwise]],
    // Beside arithmetic, a sign, or a range, `??` needs parentheses too, which its one error leaves for later.
    [
      `${HIDE}let a: integer? = hide(null)\nsay a ?? 0 + 1\nsay -a ?? 0\nsay a ?? 1..=3\nsay a ??\n    0 * 2\nexit`,
      [otherwise, otherwise, otherwise, otherwise],
    ],
    // In an interpolation, a quote after the symbol starts a string, as after the word.
    [
      `${HIDE}let a: string? = hide(null)\nsay "\${a ?? "pet"} \${a || "x"} \${a && "y"} \${!a}"\nexit`,
      [otherwise, or, and, not],
    ],
    // `!=` stays the comparison, and `?` stays the optional type next to `??`.
    [
      `${HIDE}let a: string? = hide(null)\nlet b: string? = a ?? "x"\nsay a != b\nexit`,
      [otherwise],
    ],
    // Wherever the word may stand: a command's operand, a negated type test, and a line continued after the symbol.
    ["let answer = askText !true\nsay !answer\nexit", [not, not]],
    ['let value = 1\nif value is !string { say "whole" }\nexit', [not]],
    [
      'let value: integer | string = 1\nswitch value {\n    case is !string { say "whole" }\n    default { say "text" }\n}\nexit',
      [not],
    ],
    [
      'playAudio "song.mp3" {\n    at null ??\n        1 s { say "cue" }\n    at 1 s &&\n        2 s { say "cue" }\n}\nexit',
      [otherwise, and],
    ],
  ] as const)
    assert.deepEqual(diagnostics(source), expected, source);
});

test("a value the compiler knows is never null gets TSV062, which names the fallback to remove", () => {
  const unused = (subject: string, fix: string, plural = false) =>
    `${subject} is never null here, so ${plural ? "the fallbacks after 'otherwise' are" : "the fallback after 'otherwise' is"} never used. ${fix}`;
  assert.deepEqual(diagnostics("let count = 5\nsay count otherwise 0\nexit"), [
    ["warning", "TSV062", unused("'count'", "Remove 'otherwise 0'."), "otherwise 0"],
  ]);
  // A value narrowed by a check counts as not null.
  assert.deepEqual(
    diagnostics(
      'let pos = "a/b".lastIndexOf("/")\nif pos != null {\n    say pos otherwise 0\n}\nexit',
    ),
    [["warning", "TSV062", unused("'pos'", "Remove 'otherwise 0'."), "otherwise 0"]],
  );
  // In a chain, the first 'otherwise' whose left side can no longer be null, with every fallback after it.
  assert.deepEqual(
    diagnostics(
      `${HIDE}let nickname: string? = hide(null)\nsay nickname otherwise "pet" otherwise "x" otherwise false\nexit`,
    ),
    [
      [
        "warning",
        "TSV062",
        unused(`'nickname otherwise "pet"'`, `Remove 'otherwise "x" otherwise false'.`, true),
        'otherwise "x" otherwise false',
      ],
      // A fallback of another type is a compile error (V30 §18).
      [
        "error",
        "TSV041",
        "The fallback 'false' is true or false (boolean), but the value it stands in for is text (string). Use null or a value of that type instead.",
        "false",
      ],
    ],
  );
  // A fallback that the message cannot quote is named by its place.
  assert.deepEqual(
    diagnostics('let count = 5\nsay count otherwise "${count} is not a fallback"\nexit')[0]?.[2],
    unused("'count'", "Remove 'otherwise' and the fallback after it."),
  );
  // An element read by index fails instead of giving null, so the warning names get with a default.
  assert.deepEqual(
    diagnostics(
      'let items = [1, 2]\nlet toys = dict{ a: "rope" }\nlet key = "b"\nsay items[5] otherwise 0\nsay toys[key] otherwise "none"\nexit',
    ).map((diagnostic) => diagnostic[2]),
    [
      unused(
        "'items[5]'",
        "Reading a position the list does not have is an error, not null. For a fallback there, write 'items.get(5, default: 0)'.",
      ),
      unused(
        "'toys[key]'",
        `Reading a key the dict does not have is an error, not null. For a fallback there, write 'toys.get(key, default: "none")'.`,
      ),
    ],
  );
});

test("a value that may be null, or whose type the compiler cannot know, gets no TSV062", () => {
  for (const source of [
    `${HIDE}let count: integer? = hide(null)\nsay count otherwise 0`,
    // A parameter without a type, a loaded value without one, and an undecided element.
    "function shown(value) {\n    return value otherwise 0\n}\nsay shown(null)",
    'let key = "lvl"\nsay load(key, default: 1) otherwise 0',
    "let empty = []\nsay empty[0] otherwise 0",
    // A list whose elements may be null.
    "let marks: (integer?)[] = [1, null]\nsay marks[1] otherwise 0",
  ])
    assert.deepEqual(diagnostics(`${source}\nexit`), [], source);
});

test("otherwise is a keyword that cannot name a variable but still names a property", () => {
  assert.deepEqual(
    diagnostics("let otherwise = 1\nexit").map((diagnostic) => diagnostic[1]),
    ["TSV001"],
  );
  assert.deepEqual(sayTexts("let choice = { otherwise: 2 }\nsay choice.otherwise\nexit"), ["2"]);
});
