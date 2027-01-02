import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../../src/compiler.js";
import type { ExpressionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import type {
  GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { compileValidPlan as plan } from "../../helpers/compile-valid-plan.js";
import { freshPlay, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Storage keys written as string literals (ADR 0021 §6, V30 §25): every load has a default and reads the stored value
 * as the declared type of the variable that receives it, or as its default's type; loads of one key agree, saves fit
 * every load, and a stored value of another type is ignored with a warning.
 */

function errors(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((item) => [
    item.code,
    item.message,
    source.slice(item.span.start.offset, item.span.end.offset),
  ]);
}

function codes(source: string): string[] {
  return compileSource(source).diagnostics.map((item) => item.code);
}

function binding(session: GeneratedRuntimeSession, name: string): SerializableRuntimeValue {
  const found = session.inspectState().chain[0]?.bindings.find((item) => item.name === name);
  assert.ok(found !== undefined, `binding ${name} exists`);
  return found.value;
}

const scriptStorage = (session: GeneratedRuntimeSession) =>
  session.inspectState().state.scriptStorage;

/** `lines` with a wait of 1 ms before their exit, run with `stored` to that wait: the bindings stand there. */
function toLastWait(
  lines: readonly string[],
  stored: { key: string; value: SerializableRuntimeValue }[],
) {
  const played = playValid([...lines, "wait 1 ms", "exit"].join("\n"), { scriptStorage: stored });
  assert.equal(played.session.view().foregroundAction?.kind, "delay");
  return played;
}

function warnings(events: readonly GeneratedEvent[]): [string, string][] {
  const found: [string, string][] = [];
  for (const event of events)
    if (event.kind === "developerWarning") found.push([event.code, event.message]);
  return found;
}

test("every load needs a default, and null says the value may be missing", () => {
  assert.deepEqual(errors('let visits = load("visits")\nexit'), [
    [
      "TSV020",
      `'load("visits", default: value)' needs a 'default:' for a key that has not been saved. Add one, such as 'default: 0', or 'default: null' to check for a missing value with '!= null'.`,
      'load("visits")',
    ],
  ]);
  assert.equal(
    errors('let prefix = "a"\nlet value = load prefix + "b"\nexit')[0]?.[1],
    "'load(key, default: value)' needs a 'default:' for a key that has not been saved. Add one, such as 'default: 0', or 'default: null' to check for a missing value with '!= null'.",
  );
  // With a declared type, a default of null makes the value optional, and a use needs a check.
  assert.deepEqual(
    errors('let visits: integer? = load("visits", default: null)\nsay visits + 1\nexit'),
    [
      [
        "TSV043",
        "'visits' must be checked for null before it is used here: its type is 'integer?' (line 1). Check it first: if visits != null { ... }, or give a fallback: visits otherwise 0",
        "visits",
      ],
    ],
  );
  assert.deepEqual(
    codes(
      'let visits: integer? = load("visits", default: null)\nif visits != null { say visits + 1 }\nexit',
    ),
    [],
  );
  // A declared type that takes no null does not take a default of null either.
  assert.deepEqual(codes('let visits: integer = load("visits", default: null)\nexit'), ["TSV041"]);
  // A default of null needs a type that a load of the key declares, here or elsewhere.
  assert.deepEqual(errors('let name = load("name", default: null)\nexit'), [
    [
      "TSV041",
      "default: null needs a declared type. Store the load directly in a variable, and put the type before '=' in the declaration, as in ': string?'.",
      'load("name", default: null)',
    ],
  ]);
  assert.deepEqual(
    errors(
      'let name = load("name", default: null)\nsay name + "!"\nlet given: string = load("name", default: "")\nexit',
    ),
    [
      [
        "TSV043",
        `'name' must be checked for null before it is used here. Check it first: if name != null { ... }, or give a fallback: name otherwise ""`,
        "name",
      ],
    ],
  );
});

test("a default that cannot be saved is a compile error", () => {
  const unsaveable =
    "Speakers, camera views, permanent buttons, and timer, media, or message handles cannot be saved.";
  assert.deepEqual(errors('let t = timer async 10 s\nlet x = load("k", default: t)\nexit'), [
    [
      "TSV043",
      `A load's default must be a value that can be saved, because 'load' gives the default in place of a saved value. This default holds a timer handle. ${unsaveable} Give a default such as a number, a text, or a list of numbers or texts.`,
      "t",
    ],
  ]);
  // Also inside a list, or as a button.
  for (const source of [
    'let t = timer async 10 s\nlet x = load "k", default: [t]\nexit',
    'let x = load "k", default: (showPermanentButton "Stop" { exit })\nexit',
  ])
    assert.deepEqual(codes(source), ["TSV043"], source);
  // A list of plain values, such as the options of a button, can be saved.
  assert.deepEqual(codes('let options = load "options", default: ["Yes", "No"]\nexit'), []);
});

test("a message handle as a load's default is a compile error that names its text", () => {
  // A message handle gets the text to use instead, named after the variable that holds it.
  assert.match(
    errors('let greeting = say "Hi"\nlet x = load "k", default: greeting\nexit')[0]?.[1] ?? "",
    /cannot be saved\. Use the message's text instead, as in 'default: greeting\.text'\.$/u,
  );
  for (const source of [
    'let greeting = say "Hi"\nlet x = load "k", default: [greeting]\nexit',
    'let greeting = say "Hi"\nlet greetings = [greeting]\nlet x = load "k", default: greetings\nexit',
  ])
    assert.match(
      errors(source)[0]?.[1] ?? "",
      /cannot be saved\. Use the message's text instead\.$/u,
      source,
    );
});

test("a load reads the declared type of its variable, or else its default's type", () => {
  assert.deepEqual(
    codes(
      [
        'let level: integer | string = load("level", default: "1")',
        "if level is integer { say level + 1 }",
        'let visits = load("visits", default: 0)',
        "say visits + 1",
        "let assigned: number = 0",
        'assigned = load("score", default: 0)',
        'global start = load("start", default: [1])',
        "start.add(2)",
        "exit",
      ].join("\n"),
    ),
    [],
  );
  // The default's type gives the variable its type.
  assert.deepEqual(codes('let visits = load("visits", default: 0)\nvisits = "many"\nexit'), [
    "TSV041",
  ]);
  // Without a declared type, a default of a type the compiler cannot know gives a value it cannot know.
  assert.deepEqual(
    codes(
      [
        "function keep(given) {",
        '  let loaded = load("kept", default: given)',
        "  say loaded + 1",
        "}",
        "exit",
      ].join("\n"),
    ),
    [],
  );
});

test("loads of one key agree on its type, across files", () => {
  const project = compileProject([
    { path: "main.tease", source: 'let level = load("level", default: 1)\nshow()\nexit' },
    {
      path: "b.tease",
      source: 'global function show {\n  let shown = load("level", default: "high")\n}',
    },
  ]);
  assert.deepEqual(
    project.diagnostics.map((item) => [item.path, item.code, item.message]),
    [
      [
        "b.tease",
        "TSV041",
        `Storage key "level" is loaded as a whole number (integer) on line 1 of main.tease, so it cannot be loaded as text (string) here. To allow both, declare its type at one load. Store that load directly in a variable, and put the type before '=' in the declaration, as in ': integer | string'.`,
      ],
    ],
  );
  // A type declared at one load is every load's type, also in another file; its defaults must fit it. The sentence
  // drops the key's name and the load that declares it (#6410).
  const withDeclared =
    'global function show {\n  let shown: integer | string = load("level", default: "high")\n  let flag = load("level", default: true)\n}';
  const declared = compileProject([
    { path: "main.tease", source: 'let level = load("level", default: 1)\nshow()\nexit' },
    { path: "b.tease", source: withDeclared },
  ]);
  assert.deepEqual(
    declared.diagnostics.map((item) => [
      item.path,
      item.severity,
      item.code,
      item.message,
      withDeclared.slice(item.span.start.offset, item.span.end.offset),
    ]),
    [
      [
        "b.tease",
        "error",
        "TSV041",
        "The default 'true' is true or false (boolean), but the value it stands in for is a whole number (integer) or text (string). Use null or a value of that type instead.",
        "true",
      ],
    ],
  );
  assert.deepEqual(
    errors(
      'let level: integer | string = load("level", default: 1)\nlet strict: integer = load("level", default: 0)\nexit',
    ),
    [
      [
        "TSV041",
        'Storage key "level" is declared as a whole number (integer) or text (string) on line 1, so it cannot be declared as a whole number (integer) here. Declare its type at one load only. The other loads use that type.',
        'load("level", default: 0)',
      ],
    ],
  );
  // Without a declared type, a type that accepts every value of the other agrees with it.
  assert.deepEqual(
    codes(
      [
        'let whole = load("score", default: 0)',
        'let any: number = load("score", default: 0)',
        'let mixed = load("mixed", default: [1])',
        'let numbers = load("mixed", default: [1.5])',
        "exit",
      ].join("\n"),
    ),
    [],
  );
});

test("a save fits every load of its key, and a key that is never loaded is not checked", () => {
  assert.deepEqual(errors('let level = load("level", default: 1)\nsave "high" as "level"\nexit'), [
    [
      "TSV041",
      `Storage key "level" is loaded as a whole number (integer) on line 1, so it cannot be saved as text (string) here. To allow it, declare a type that includes it at the load. Store the load directly in a variable, and put the type before '=' in the declaration, as in ': integer | string'.`,
      '"high"',
    ],
  ]);
  // A declared type decides; without one, the narrowest load does: a number does not fit a load of a whole number.
  assert.deepEqual(
    errors('let any: number = load("score", default: 0)\nsave "high" as "score"\nexit')[0]?.[1],
    `Storage key "score" is declared as a number on line 1, so it cannot be saved as text (string) here. To allow it, declare a type that includes it at the load. Store the load directly in a variable, and put the type before '=' in the declaration, as in ': number | string'.`,
  );
  assert.deepEqual(
    errors(
      'let any = load("score", default: 0.5)\nlet whole = load("score", default: 0)\nsave 2.5 as "score"\nexit',
    )[0]?.[1],
    `Storage key "score" is loaded as a whole number (integer) on line 2, so it cannot be saved as a number here. To allow it, declare a type that includes it at the load. Store the load directly in a variable, and put the type before '=' in the declaration, as in ': number'.`,
  );
  // A save checked before the load in checking order is checked too, and a list literal element by element.
  assert.deepEqual(
    errors('save [1, "x"] as "items"\nlet items = load("items", default: [0])\nexit')[0]?.[2],
    '"x"',
  );
  assert.deepEqual(
    codes(
      [
        'let level: integer | string = load("level", default: "1")',
        'save 5 as "level"',
        'save "expert" as "level"',
        'save null as "level"',
        'save "anything" as "never-loaded"',
        'save 5 as "never-loaded"',
        "exit",
      ].join("\n"),
    ),
    [],
  );
});

test("a key type that only a later check settles still decides the saves and the plan", () => {
  // "copy" takes the type of its default, a load of "total", whose type another load declares; "steps" a list of a
  // variable that a later assignment makes a number. A check that does not know those yet reads other types.
  const source = (saved: string) =>
    [
      'let total: number = load("total", default: 0)',
      'let copy = load("copy", default: load("total", default: 1))',
      `save ${saved} as "copy"`,
      "let step = 1",
      "step = step + 0.5",
      'let steps = load("steps", default: [step])',
      'save [2.5] as "steps"',
      "exit",
    ].join("\n");
  assert.deepEqual(plan(source("0.5")).storageTypes, [
    { key: "copy", type: { kind: "number" } },
    { key: "steps", type: { kind: "list", element: { kind: "number" } } },
    { key: "total", type: { kind: "number" } },
  ]);
  assert.deepEqual(errors(source('"half"')), [
    [
      "TSV041",
      `Storage key "copy" is loaded as a number on line 2, so it cannot be saved as text (string) here. To allow it, declare a type that includes it at the load. Store the load directly in a variable, and put the type before '=' in the declaration, as in ': number | string'.`,
      '"half"',
    ],
  ]);
  // A message names the first load in source order, here the function body's (V30 §25).
  assert.deepEqual(
    errors(
      'function later {\n    let late = load("level", default: 1)\n}\nlet level = load("level", default: 2)\nlater()\nsave "high" as "level"\nexit',
    )[0]?.[1],
    `Storage key "level" is loaded as a whole number (integer) on line 2, so it cannot be saved as text (string) here. To allow it, declare a type that includes it at the load. Store the load directly in a variable, and put the type before '=' in the declaration, as in ': integer | string'.`,
  );
});

test("nothing that a check decides from another declared type of a key than the first one stays", () => {
  // The function body declares the key first in the source, so its declaration decides and the file's is the error;
  // the later loads and reads follow the body's type (V30 §12, §25).
  const later = (declared: string, value: string) =>
    `function later {\n    let other: ${declared} = load("k", default: ${value})\n}\n`;
  const declared = `${later("string", '""')}let declared: number = load("k", default: 0)\nlet xs = []\nsay xs[0]\nxs.add(load("k", default: 0))\nlet n: number = xs[0]\nexit`;
  assert.deepEqual(
    compileSource(declared).diagnostics.map((item) => [
      item.severity,
      item.code,
      declared.slice(item.span.start.offset, item.span.end.offset),
    ]),
    [
      ["error", "TSV041", 'load("k", default: 0)'],
      ["error", "TSV041", "0"],
      ["error", "TSV041", "xs[0]"],
    ],
  );
  // 'b' takes a load of the key the body declares a number, so it is a number, and a number index is an error (V30 §12).
  const whole = `${later("number", "0")}let whole: integer = load("k", default: 0)\nlet b = 0\nb = load("k", default: 0)\nsay [1][b]\nexit`;
  const found = compileSource(whole).diagnostics;
  assert.deepEqual(
    found.map((item) => [
      item.severity,
      item.code,
      whole.slice(item.span.start.offset, item.span.end.offset),
    ]),
    [
      ["error", "TSV041", 'load("k", default: 0)'],
      ["error", "TSV043", "b"],
    ],
  );
  assert.equal(
    found[0]?.message,
    'Storage key "k" is declared as a number on line 2, so it cannot be declared as a whole number (integer) here. Declare its type at one load only. The other loads use that type.',
  );
  // A load assigned to a variable reads that variable's declared type, here with its members in their written order.
  const numberOrText = { kind: "union", members: [{ kind: "number" }, { kind: "string" }] };
  assert.deepEqual(
    plan(
      'function first {\n    let receiver: number | string = 0\n    receiver = load("k", default: 0)\n    let xs = []\n    say xs[0]\n    xs.add(load("k", default: 0))\n    let copy = load("copy", default: xs)\n}\nfunction other {\n    let receiver: string | number = ""\n}\nfirst()\nexit',
    ).storageTypes,
    [
      { key: "copy", type: { kind: "list", element: numberOrText } },
      { key: "k", type: numberOrText },
    ],
  );
});

test("a key computed at runtime has no type", () => {
  assert.deepEqual(
    codes(
      [
        'let level = load("level", default: 1)',
        'let id = "a"',
        'let owned = load("toys.${id}", default: false)',
        'save "x" as "lev" + "el"',
        'let other = load("lev" + "el", default: "text")',
        "exit",
      ].join("\n"),
    ),
    [],
  );
  const compiled = plan(
    'let id = "a"\nlet owned = load("toys.${id}", default: false)\nlet count = load("count", default: 0)\nexit',
  );
  assert.deepEqual(compiled.storageTypes, [{ key: "count", type: { kind: "integer" } }]);
});

test("a load into a variable that held only null gives it the loaded value's type (#859)", () => {
  // The default null decides nothing; the declared key decides an integer, and a computed key a value of unknown type.
  const source = (load: string, use: string) =>
    `let level: integer? = load("level", default: null)\nlet n = "vel"\nlet x = null\nx = ${load}\nif x != null {\n    ${use}\n}\nexit`;
  // (V30 §12: the computed key's value is of a type known only when the script runs, so its use has the warning)
  for (const [load, warnings] of [
    ['load "level", default: null', []],
    ['load "le${n}", default: null', ["warning TSV043"]],
  ] as const)
    assert.deepEqual(
      compileSource(source(load, 'say "${x + 1}"')).diagnostics.map(
        ({ severity, code }) => `${severity} ${code}`,
      ),
      warnings,
      load,
    );
  assert.deepEqual(errors(source('load "level", default: null', 'say x + "!"')), [
    [
      "TSV043",
      "'+' joins text only with other text, not with a whole number (integer). Put the value in the text as '${x}' instead.",
      'x + "!"',
    ],
  ]);
});

test("a store of a load checks the type that another load of its key declares", () => {
  // That type may take values that the store's default does not, such as text where the default is a number: the store
  // is checked as a store of the loaded value, as an argument or a returned load is.
  const declared = 'let d: (integer | string)? = load("key", default: null)\n';
  assert.deepEqual(
    errors(
      `function hide(value) {\n    return value\n}\n${declared}let xs: list[integer?] | list[string?] = hide(["a", null])\nxs[1] = load("key", default: null)\nexit`,
    ),
    [
      [
        "TSV041",
        "'xs' holds integer? values (list[integer?]), so it cannot contain a whole number (integer) or text (string) or null. Keep it in a variable and check it first, as in: if value is integer? { ... }",
        'load("key", default: null)',
      ],
    ],
  );
  for (const store of [
    'let ys: list[integer?] = [1]\nys[0] = load("key", default: null)',
    'let counts = dict{ a: 1 }\ncounts["a"] = load("key", default: 0)',
    'let hero = { level: 1 }\nhero.level = load("key", default: 0)',
    'let level = 1\nlevel = load("key", default: 0)',
  ])
    assert.deepEqual(codes(`${declared}${store}\nexit`), ["TSV041"], store);
  // A place that no value decided yet takes the declared type, also one that a read saw before the load, which a first
  // check that does not know the key's type yet must not decide by the default.
  const decided = `${declared}let o = { v: null }\nlet seen = o.v\no.v = load("key", default: 0)\nlet xs = []\nif xs.length > 0 {\n    say "\${xs[0]}"\n}\nxs.add(load("key", default: 0))\nlet ys: list[(integer | string)?] = [null]\nys[0] = load("key", default: null)\n`;
  const result = playValid(`${decided}say "\${o.v} \${xs[0]} \${ys[0]}"\nexit`, {
    scriptStorage: [{ key: "key", value: "a" }],
  });
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["a a a"]);
  assert.deepEqual(errors(`${decided}let level: integer = o.v otherwise 0\nexit`), [
    [
      "TSV041",
      "'level' is declared as integer, so it cannot start as a whole number (integer) or text (string). Keep it in a variable and check it first, as in: if value is integer { ... }",
      "o.v otherwise 0",
    ],
  ]);
});

test("the plan gives each load its type and each key the type its saves fit", () => {
  const compiled = plan(
    [
      'let any: number = load("score", default: 0)',
      'let whole = load("score", default: 0)',
      'let names: list[string] = load("names", default: [])',
      'let maybe: boolean? = load("maybe", default: null)',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(compiled.storageTypes, [
    { key: "maybe", type: { kind: "boolean" } },
    { key: "names", type: { kind: "list", element: { kind: "string" } } },
    { key: "score", type: { kind: "number" } },
  ]);
  const loads: (ExpressionPlan & { kind: "storageLoad" })[] = [];
  for (const instruction of compiled.instructions)
    if (instruction.kind === "declareBinding" && instruction.value.kind === "storageLoad")
      loads.push(instruction.value);
  assert.deepEqual(
    loads.map((load) => load.type),
    [
      { kind: "number" },
      { kind: "number" },
      { kind: "list", element: { kind: "string" } },
      // A load reads as the declared type of the variable it starts (V30 §25).
      { kind: "union", members: [{ kind: "boolean" }, { kind: "null" }] },
    ],
  );
});

test("a stored value of another type is ignored with a warning, kept, and replaced only by a save", () => {
  const result = toLastWait(
    [
      'let level = load("level", default: 1)',
      'let raw: integer? = load("level", default: null)',
      'let untyped = load("le" + "vel", default: 2)',
      'save 4 as "level"',
      'let saved = load("level", default: 1)',
    ],
    [{ key: "level", value: "high" }],
  );
  const warning =
    'Storage key "level" is loaded as a whole number (integer) here, but the saved value is text (string) "high". This load uses its default, and the saved value is kept.';
  // Each warning names its load's type, `integer?` for `raw` (V30 §25); a load through a computed key has no type, so it
  // returns the stored value as it is.
  assert.deepEqual(warnings(result.events), [
    ["TSW016", warning],
    [
      "TSW016",
      'Storage key "level" is loaded as a whole number (integer) or null here, but the saved value is text (string) "high". This load uses its default, and the saved value is kept.',
    ],
  ]);
  assert.equal(binding(result.session, "level"), 1);
  assert.equal(binding(result.session, "raw"), null);
  assert.equal(binding(result.session, "untyped"), "high");
  assert.equal(binding(result.session, "saved"), 4);
  assert.deepEqual(scriptStorage(result.session), [{ key: "level", value: 4 }]);

  // A global's start value is read the same way, before the story runs.
  const startValue = toLastWait(
    ['global level = load("level", default: 1)'],
    [{ key: "level", value: "high" }],
  );
  assert.deepEqual(warnings(startValue.events), [["TSW016", warning]]);
  assert.equal(
    startValue.session.inspectState().globals.find((global) => global.name === "level")?.value,
    1,
  );

  // Without a save, the stored value stays as it was; a nested mismatch names its place, and a union takes both.
  const kept = toLastWait(
    [
      'let scores = load("scores", default: [0])',
      'let level: integer | string = load("mixed", default: 0)',
    ],
    [
      { key: "mixed", value: "expert" },
      { key: "scores", value: { kind: "list", items: [1, "two"] } },
    ],
  );
  assert.deepEqual(warnings(kept.events), [
    [
      "TSW016",
      'Storage key "scores" is loaded as a list (list[integer]) here, but the saved value has text (string) "two" at [1]. This load uses its default, and the saved value is kept.',
    ],
  ]);
  assert.deepEqual(binding(kept.session, "scores"), { kind: "list", items: [0] });
  assert.equal(binding(kept.session, "level"), "expert");
  assert.deepEqual(scriptStorage(kept.session), [
    { key: "mixed", value: "expert" },
    { key: "scores", value: { kind: "list", items: [1, "two"] } },
  ]);
});

test("an ignored stored value runs a waiting default after its warning, also restored at that wait", async () => {
  const { session, restore } = await freshPlay(
    [
      "let calls = 0",
      "function backup {",
      "  calls = calls + 1",
      "  wait 1 ms",
      '  return "Ada"',
      "}",
      'let name: string = load("name", default: backup())',
      'save "Bea" as "other"',
      "wait 1 ms",
      "exit",
    ].join("\n"),
    { scriptStorage: [{ key: "name", value: 3 }] },
  );
  const events = [...session.run().events];
  assert.equal(session.view().foregroundAction?.kind, "delay");
  // The warning comes before the default's wait.
  const warning = events.findIndex(
    (event) => event.kind === "developerWarning" && event.code === "TSW016",
  );
  const request = events.findIndex(
    (event) => event.kind === "actionRequested" && event.action.kind === "delay",
  );
  assert.ok(warning !== -1, "the ignored stored value is warned");
  assert.ok(request !== -1, "the default waits");
  assert.ok(warning < request, "the warning comes before the default's wait");
  const restored = restore(session.exportSave());
  const [direct, resumed] = [session, restored].map((played) => [
    ...played.observeTime(1, []).events,
    ...played.run().events,
  ]);
  assert.deepEqual(resumed, direct);
  assert.deepEqual(restored.inspectState(), session.inspectState());
  assert.equal(binding(session, "name"), "Ada");
  assert.equal(binding(session, "calls"), 1);
  assert.deepEqual(scriptStorage(session), [
    { key: "name", value: 3 },
    { key: "other", value: "Bea" },
  ]);
});

test("a saved value the compiler cannot know is checked against its key's type when it runs", () => {
  const failureOf = (
    source: string,
    storage: { key: string; value: SerializableRuntimeValue }[] = [],
  ) => {
    const { failure } = playValid(source, { scriptStorage: storage });
    return [failure?.code, failure?.message];
  };
  const misfit = [
    "TSR058",
    'Storage key "level" holds a whole number (integer), so it cannot take text (string) "x".',
  ];
  // A value of unknown type, also under a computed key that equals a key a load gives a type.
  assert.deepEqual(
    failureOf(
      'let level = load("level", default: 1)\nsave load("sou" + "rce", default: null) as "level"\nexit',
      [{ key: "source", value: "x" }],
    ),
    misfit,
  );
  assert.deepEqual(
    failureOf('let level = load("level", default: 1)\nsave "x" as "le" + "vel"\nexit'),
    misfit,
  );
});

test("a debugging edit of another type is ignored by the next load and kept", async () => {
  const { session } = await freshPlay(
    'wait 1 s\nlet count = load("count", default: 0)\nwait 1 ms\nexit',
  );
  session.run();
  assert.equal(session.view().status, "waiting");
  const edited = session.applyExternalStorageEdit({ key: "count", value: "many" });
  assert.equal(edited.outcome.kind, "applied");
  const events = [...session.observeTime(1_000, []).events, ...session.run().events];
  assert.equal(binding(session, "count"), 0);
  assert.deepEqual(
    warnings(events).map(([code]) => code),
    ["TSW016"],
  );
  assert.deepEqual(scriptStorage(session), [{ key: "count", value: "many" }]);
});

test("plan validation rejects malformed storage types and load types", () => {
  const compiled = plan(
    'let b = load("b", default: 1)\nlet a = load("a", default: 2)\nlet waited: integer = load("a", default: f())\nexit\nfunction f { wait 1 ms\nreturn 1 }',
  );
  assert.equal(validateInstructionPlan(compiled).valid, true);
  const errorsOf = (changed: unknown) =>
    validateInstructionPlan(changed).errors.map((error) => [error.code, error.path]);
  const [first, second] = compiled.storageTypes;
  assert.deepEqual(errorsOf({ ...compiled, storageTypes: [second, first] }), [
    ["TSC002", "$.storageTypes[1].key"],
  ]);
  assert.deepEqual(errorsOf({ ...compiled, storageTypes: [first, first] }), [
    ["TSC002", "$.storageTypes[1].key"],
  ]);
  assert.deepEqual(
    errorsOf({ ...compiled, storageTypes: [{ key: "a", type: { kind: "whole" } }] })[0]?.[0],
    "TSC002",
  );
  assert.deepEqual(errorsOf({ ...compiled, storageTypes: [{ key: "a" }] }), [
    ["TSC002", "$.storageTypes[0]"],
  ]);
  const { storageTypes: _omitted, ...withoutTypes } = compiled;
  assert.deepEqual(errorsOf(withoutTypes), [["TSC002", "$.storageTypes"]]);
  // A load's type is a valid type or null, and the load has exactly its fields.
  const text = JSON.stringify(compiled);
  const malformed: unknown = JSON.parse(
    text.replace('"type":{"kind":"integer"}', '"type":{"kind":"whole"}'),
  );
  assert.deepEqual(errorsOf(malformed)[0]?.[0], "TSC002");
  const withoutType: unknown = JSON.parse(text.replace(',"type":{"kind":"integer"}', ""));
  assert.deepEqual(errorsOf(withoutType)[0]?.[0], "TSC002");
});

test("loaded parts that no type decided stay checked where they are used", () => {
  // Regression (#690): a value added to a loaded empty list decided the type of the stored elements too.
  // (one warning, at the load, whose check stops the text before the read, #8512)
  for (const [fallback, element] of [
    ["[]", "a[0]"],
    ["set[]", "a.toList()[0]"],
  ] as const) {
    const stored = fallback === "[]" ? "list" : "set";
    const result = playValid(
      `let a = load("k", default: ${fallback})\na.add(1)\nlet n: integer = ${element}\nexit`,
      {
        scriptStorage: [{ key: "k", value: { kind: stored, items: ["bad"] } }],
        warnings: ["TSV041"],
      },
    );
    assert.equal(result.failure?.code, "TSR058", fallback);
  }
});

test("a default the compiler cannot know takes the key's declared type and is checked", async () => {
  // Regression (#690): an unknown default, the host's, dropped the type another load declares.
  const source =
    'function f(raw) {\n  let x = load("k", default: raw)\n  save x as "seen"\n}\nf(given)\nlet declared: integer = load("k", default: 0)\nexit';
  const result = playValid(source, { globals: { given: "bad" }, warnings: ["TSV041"] });
  assert.deepEqual(
    [result.failure?.code, result.failure?.message],
    [
      "TSR058",
      'Storage key "k" holds a whole number (integer) or null, so it cannot take text (string) "bad".',
    ],
  );
  assert.deepEqual(scriptStorage(result.session), []);
  assert.deepEqual(
    codes(
      'function f(raw) {\n  let x = load("k", default: raw)\n  x = true\n}\nlet declared: integer = load("k", default: 0)\nexit',
    ),
    ["TSV041"],
  );
  // The same check covers a default that waits.
  const { session: waiting } = await freshPlay(
    'function slow(raw) {\n  wait 1 ms\n  return raw\n}\nfunction f(raw) {\n  let x = load("k", default: slow(raw))\n}\nf(given)\nlet declared: integer = load("k", default: 0)\nexit',
    { globals: { given: "bad" }, warnings: ["TSV041"] },
  );
  waiting.run();
  waiting.observeTime(10, []);
  waiting.run();
  assert.equal(waiting.view().failure?.code, "TSR058");
});

test("every pair of loads without a declared type agrees, not only each with the narrowest", () => {
  // Regression (#690): a narrower first load hid two unions that do not accept each other.
  assert.deepEqual(
    errors(
      'let base = load("k", default: 0)\nfunction f(raw: integer | string) {\n  let a = load("k", default: raw)\n}\nfunction g(raw: integer | boolean) {\n  let b = load("k", default: raw)\n}\nexit',
    ).map(([code, message]) => [code, message]),
    [
      [
        "TSV041",
        `Storage key "k" is loaded as a whole number (integer) or text (string) on line 3, so it cannot be loaded as a whole number (integer) or true or false (boolean) here. To allow both, declare its type at one load. Store that load directly in a variable, and put the type before '=' in the declaration, as in ': integer | string | boolean'.`,
      ],
    ],
  );
  // A load agrees with the loads before it, also when one of them takes its default from a key that a later load
  // declares, which changes that load's type after the first check.
  assert.deepEqual(
    errors(
      'let a = load("d", default: 1)\nlet u1 = load("u", default: 1)\nlet u2 = load("u", default: a)\nlet u3 = load("u", default: "x")\nlet s: number = load("d", default: 0.5)\nexit',
    ).map(([code, , text]) => [code, text]),
    [["TSV041", 'load("u", default: "x")']],
  );
});
