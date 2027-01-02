import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend, compileSourceWithBackend } from "../../../src/compiler.js";
import {
  createSerializableList,
  createSerializableObject,
} from "../../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  CandidateOutsideSlice,
  CORE_BACKEND,
  coreOutcome,
} from "../../../src/type-inference/core/backend.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { plannedContent } from "../../helpers/type-core-route.js";
import {
  everyStopResumed,
  firstStop,
  unstartedResumed,
} from "../../helpers/type-core/emitted-build.js";
import type { GeneratedEvent } from "../../../src/runtime/chain/session.js";

// Loads on the candidate route, compiled and run: what a load reads its stored value as (ADR 0021 rule 6.2) and what the
// run says with and without a stored value (V30 §25). Every source in the four modes.

const STORED = [2.5, 7, undefined] as const;

type Runs = readonly (readonly string[])[] | "refused";

/**
 * What runs of `source` on the candidate route say, warn and fail with, one per `stored` value of `k` (`undefined`:
 * absent), with `hostValue` 7, in each mode; `refused` where the compile leaves the slice by name.
 */
function runsByMode(
  source: string,
  stored: readonly (SerializableRuntimeValue | undefined)[] = STORED,
): readonly Runs[] {
  return MODES.map((mode) =>
    inMode(mode, () => {
      let result;
      try {
        result = compileProjectWithBackend(
          [{ path: "main.tease", source }],
          { globals: ["hostValue"] },
          CORE_BACKEND,
        );
      } catch (error) {
        if (error instanceof CandidateOutsideSlice) return "refused" as const;
        throw error;
      }
      const plan = result.plan;
      assert.ok(plan !== null, result.diagnostics.map((d) => d.message).join("\n"));
      return stored.map((value) => {
        const ran = firstStop(plan, {
          globals: { hostValue: 7 },
          scriptStorage: value === undefined ? [] : [{ key: "k", value }],
        });
        const failure =
          ran.status === "failed" ? [ran.session.view().failure?.code ?? "failed"] : [];
        if (failure.length === 0) assert.equal(ran.status, "halted");
        return [
          ...ran.events.flatMap((event) =>
            event.kind === "say"
              ? [event.text]
              : event.kind === "developerWarning"
                ? [event.code]
                : [],
          ),
          ...failure,
        ];
      });
    }),
  );
}

/** `runsByMode`'s runs, alike in the four modes. */
function runs(source: string, stored?: readonly (SerializableRuntimeValue | undefined)[]): Runs {
  const outcomes = runsByMode(source, stored);
  for (const each of outcomes.slice(1))
    assert.deepEqual(each, outcomes[0], "the four modes differ");
  return outcomes[0]!;
}

// an argument, a `return` and a nested literal's element: places a load lands in that declare nothing (#2923)
const LANDINGS = [
  'let values: list[number] = [load("k", default: 0)]\nlet first = values[0]\nsay first\nexit\n',
  'function show(value: number) {\n  say value\n}\nshow(load("k", default: 0))\nexit\n',
  'function read: number {\n  return load("k", default: 0)\n}\nsay read()\nexit\n',
  'let xs: list[list[number]] = [[load("k", default: 0)]]\nsay xs[0][0]\nexit\n',
];

test("6.2, \"the declared type of the variable it starts or is assigned to … or else as its default's type\": a load that only lands in a written place reads its default's type (#2923)", () => {
  // V30 §25: "A stored value that does not fit the load's type … is not returned. `load` reports developer warning
  // `TSW016` … and evaluates and returns the default"; `2.5` is no whole number
  for (const source of LANDINGS)
    assert.deepEqual(runs(source), [["TSW016", "0"], ["7"], ["0"]], source);
  // the variable a load starts declares the key's type: `2.5` is a number
  assert.deepEqual(runs('let value: number = load("k", default: 0)\nsay value\nexit\n'), [
    ["2.5"],
    ["7"],
    ["0"],
  ]);
});

test("6.2: a load's default from outside the script is unknown when compiled: a stored value reaches an integer parameter's check", () => {
  // (a stored `2.5` fails the parameter's check, TSR058; a stored `7` and an absent key, whose default is `hostValue`,
  // say 7)
  assert.deepEqual(
    runs('function f(v: integer) {\n  say v\n}\nf(load("k", default: hostValue))\nexit\n'),
    [["TSR058"], ["7"], ["7"]],
  );
});

test("6.2: a load's default in a written place it only lands in is checked against the default's own type: the store into the place is the one error", () => {
  for (const mode of MODES)
    inMode(mode, () => {
      const { plan, diagnostics } = compileProjectWithBackend(
        [
          {
            path: "main.tease",
            source:
              'let xs: list[list[integer]] = [[load("k", default: 1.5)]]\nsay xs[0][0]\nexit\n',
          },
        ],
        {},
        CORE_BACKEND,
      );
      assert.equal(plan, null);
      // ADR 0021 rule 1.1, "one mistake gives one error": the element store of a number, not the default
      assert.deepEqual(
        diagnostics.map((d) => [d.code, d.severity, d.message.includes("'xs'")]),
        [["TSV041", "error", true]],
      );
    });
});

test("6.2: a load whose default's records differ reads a field one record lacks and an empty collection's element; a stored value its default's type does not fit takes the default with TSW016, also resumed at every statement stop (#1460)", () => {
  // (what the load reads its stored value as, in the plan)
  const readers = (source: string): string[] => {
    const { plan } = compileSourceWithBackend(source, { globals: [] }, CORE_BACKEND);
    assert.ok(plan !== null, source);
    return plannedContent(plan, source)
      .filter((line) => /^(load|expected) /u.test(line))
      .map((line) => line.replace(/ repair=\w+$/u, ""));
  };
  assert.deepEqual(readers('let seed = load("seed", default: [{n: 1}, {m: 2}])\nexit\n'), [
    "load 11:50 list<{n: integer, m: integer}>",
  ]);
  assert.deepEqual(readers('let seed = load("seed", default: [[], [1]])\nexit\n'), [
    "load 11:43 list<list<integer>>",
  ]);
  const object = (n: SerializableRuntimeValue) =>
    createSerializableObject([{ name: "n", value: n }]);
  for (const [source, stored] of [
    // a field one record of the default lacks
    [
      'let seed = load("seed", default: [{n: 1}, {m: 2}])\nsay "BEFORE"\nsay seed[0].n\nsay "AFTER"\nexit\n',
      (n: SerializableRuntimeValue) => createSerializableList([object(n)]),
    ],
    // an element of an empty collection of the default
    [
      'let seed = load("seed", default: [[], [1]])\nsay "BEFORE"\nsay seed[1][0]\nsay "AFTER"\nexit\n',
      (n: SerializableRuntimeValue) =>
        createSerializableList([createSerializableList([]), createSerializableList([n])]),
    ],
    // an element beside a `null` element of the default
    [
      'let seed = load("seed", default: [null, [1]])\nlet inner = seed[1] otherwise [0]\nsay "BEFORE"\nsay inner[0]\nsay "AFTER"\nexit\n',
      (n: SerializableRuntimeValue) => createSerializableList([null, createSerializableList([n])]),
    ],
  ] as const) {
    const load = source.indexOf("load(");
    const end = source.indexOf(")\n") + 1;
    for (const mode of MODES)
      inMode(mode, () => {
        const where = `${source} (${JSON.stringify(mode)})`;
        const { plan } = compileSourceWithBackend(source, { globals: [] }, CORE_BACKEND);
        assert.ok(plan !== null, where);
        const loaded = (value: SerializableRuntimeValue) => {
          const fresh = { scriptStorage: [{ key: "seed", value }] };
          const shown = (events: readonly GeneratedEvent[]) => ({
            said: events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
            warned: events.flatMap((event) =>
              event.kind === "developerWarning"
                ? [`${event.code}@${event.span.start.offset}:${event.span.end.offset}`]
                : [],
            ),
          });
          // (saved before the run starts, and resumed at every statement stop)
          const started = shown(unstartedResumed(plan, fresh).events);
          assert.deepEqual(shown(everyStopResumed(plan, fresh).events), started, where);
          return started;
        };
        assert.deepEqual(loaded(stored(5)), { said: ["BEFORE", "5", "AFTER"], warned: [] }, where);
        assert.deepEqual(
          loaded(stored("wrong")),
          { said: ["BEFORE", "1", "AFTER"], warned: [`TSW016@${load}:${end}`] },
          where,
        );
      });
  }
});

/** The plan's `storageTypes` for `source` on the candidate route, alike in the four modes. */
function storageTypes(source: string, globals: readonly string[] = []): readonly unknown[] {
  const each = MODES.map((mode) =>
    inMode(mode, () => {
      const { plan, diagnostics } = compileSourceWithBackend(source, { globals }, CORE_BACKEND);
      assert.ok(plan !== null, diagnostics.map((d) => d.message).join("\n"));
      return plan.storageTypes;
    }),
  );
  for (const other of each.slice(1)) assert.deepEqual(other, each[0], "the four modes differ");
  return each[0]!;
}

test("6.2 with V30 §13: a load whose default converts outside data reads the conversion's result type, which no later store or landing widens, and its key stores that type (#4189)", () => {
  const load = 'load("k", default: toInteger("8", default: hostValue))';
  // V30 §25: a stored `2.5` does not fit `integer`: TSW016 and the default; a whole number is returned
  assert.deepEqual(runs(`let m = ${load}\nsay m\nexit\n`), [["TSW016", "8"], ["7"], ["8"]]);
  // (in a wider landing too, an operand, a later `number` store, a `number` parameter: the fraction is not returned)
  for (const source of [
    `say ${load}\nexit\n`,
    `let m = ${load}\nsay m\nm = 4.5\nexit\n`,
    `function show(value: number) {\n  say value\n}\nshow(${load})\nexit\n`,
  ])
    assert.deepEqual(runs(source, [2.5]), [["TSW016", "8"]], source);
  assert.deepEqual(storageTypes(`let m = ${load}\nsay m\nexit\n`, ["hostValue"]), [
    { key: "k", type: { kind: "integer" } },
  ]);
  // rule 6.4: a known text saved under the key is the save's error
  for (const mode of MODES)
    inMode(mode, () => {
      const { plan, diagnostics } = compileSourceWithBackend(
        `let m = ${load}\nsave "different" as "k"\nexit\n`,
        { globals: ["hostValue"] },
        CORE_BACKEND,
      );
      assert.equal(plan, null);
      assert.deepEqual(
        diagnostics.map((d) => [d.code, d.severity, d.span.start.line]),
        // (the outside default, checked where the conversion takes it, V30 §13)
        [
          ["TSV078", "warning", 0],
          ["TSV041", "error", 1],
        ],
      );
    });
});

test('6.2, "or else as the type another load of the key declares": a load without its own declaration reads the stored value as that type, without its `null`; 6.5: a declared key\'s type is its declared type without top-level `null`', () => {
  // (V30 §25: a stored value is never `null`, so a load of a key declared `number?`, or `(number?)?`, with a default of
  // `1` gives a number: `b + 1` needs no null check)
  for (const declared of ["number?", "(number?)?"]) {
    const optional = `let a: ${declared} = load("k", default: null)\nlet b = load("k", default: 1)\nsay b + 1\nexit\n`;
    assert.deepEqual(runs(optional), [["3.5"], ["8"], ["2"]], declared);
    // 6.5, "the type every load of its key accepts": the declared type, without `null`
    assert.deepEqual(storageTypes(optional), [{ key: "k", type: { kind: "number" } }], declared);
  }
  // (the declaring load alone: its reader is `number?`, the key's type `number`)
  assert.deepEqual(
    storageTypes('let a: number? = load("k", default: null)\nsay "complete"\nexit\n'),
    [{ key: "k", type: { kind: "number" } }],
  );
  // (the declared type, also where the load reads its default's field below a written `object`, which is its repair)
  assert.deepEqual(
    storageTypes(
      'let seed: list[object] = load("seed", default: [{n: 1}])\nsay "complete"\nexit\n',
    ),
    [{ key: "seed", type: { kind: "list", element: { kind: "object", properties: [] } } }],
  );
});

test('V30 §25, "`object` reads the stored object the same way: the properties the object default names are checked, and every other property is kept": loads of a declared key whose defaults name other properties each read their own', () => {
  const record = (entries: Readonly<Record<string, SerializableRuntimeValue>>) =>
    createSerializableObject(Object.entries(entries).map(([name, value]) => ({ name, value })));
  assert.deepEqual(
    runs(
      'let a = load("k", default: { points: 1 })\nlet b: object = load("k", default: { name: "x" })\nsay "${a.points}"\nsay b.name\nexit\n',
      [record({ points: 7 }), record({ name: "Al" }), 5],
    ),
    [
      ["TSW016", "7", "x"],
      ["TSW016", "1", "Al"],
      ["TSW016", "TSW016", "1", "x"],
    ],
  );
  // (one property of two types)
  assert.deepEqual(
    runs(
      'let a: object = load("k", default: { points: 1 })\nlet b: object = load("k", default: { points: "none" })\nsay "${a.points} ${b.points}"\nexit\n',
      [undefined, record({ points: 7 })],
    ),
    [["1 none"], ["TSW016", "7 none"]],
  );
});

test("6.3 and 6.5: loads of a key without a declared type that agree each read their own type, and the key's type is the one every load accepts", () => {
  // (`integer` and `number`: `number` accepts every value of `integer`; a stored `2.5` fits only the second)
  const source =
    'let a = load("k", default: 1)\nlet b = load("k", default: 1.5)\nsay a\nsay b\nexit\n';
  assert.deepEqual(runs(source), [
    ["TSW016", "1", "2.5"],
    ["7", "7"],
    ["1", "1.5"],
  ]);
  assert.deepEqual(storageTypes(source), [{ key: "k", type: { kind: "integer" } }]);
  // (a default read from a list literal's selection: its element's type, #2709)
  assert.deepEqual(storageTypes('repeat load("count", default: [1, 2].last) {}\nexit\n'), [
    { key: "count", type: { kind: "integer" } },
  ]);
});

test('V30 §25, "a default whose type is known to hold a speaker, camera view, permanent button, or timer, media, or message handle is a compile error (TSV043)": at the default, also in a list or an object\'s field', () => {
  // (the research route, past the candidate route's syntax, which does not take a `say` as a value yet)
  const research = {
    name: "core" as const,
    analyze: (request: Parameters<typeof coreOutcome>[0]) => coreOutcome(request, "past"),
  };
  const codes = (source: string) =>
    compileSourceWithBackend(source, { globals: ["hostKey"] }, research).diagnostics.map(
      (d) => [d.code, d.span?.start.offset] as const,
    );
  // (`fallback`: an object's field the analysis knows, through a variable)
  for (const value of ["m", "[m]", "{h: m}", "fallback"]) {
    const source = `let m = say "hi"\nlet fallback = {h: m}\nlet v = load("k", default: ${value})\nexit\n`;
    assert.deepEqual(
      codes(source),
      [["TSV043", source.indexOf(value, source.indexOf("default"))]],
      source,
    );
  }
  // (a written type the value does not show: ADR 0021 6.2, "A default that is a variable with a written type, … gives
  // that written type, whatever value the variable holds at that line")
  const written =
    "let fallback: list[messageHandle] = []\nlet v = load(hostKey, default: fallback)\nexit\n";
  assert.deepEqual(codes(written), [
    ["TSV043", written.indexOf("fallback", written.indexOf("default"))],
  ]);
  // (V30 §13, "An assignment narrows the variable to the assigned value's type": a written optional holding `null` in a
  // default's field holds no handle)
  const narrowed =
    "let fallback: messageHandle? = null\nlet v = load(hostKey, default: {h: fallback})\nexit\n";
  assert.deepEqual(codes(narrowed), []);
});

test('6.2, "A default that is a variable with a written type gives that written type, whatever value the variable holds at that line", where that type says nothing about a level (an unwritten element, an `object` in an element): a stored value that fits it is returned as stored, without a warning, but for an `object` element\'s field its template has (V30 §25, #4923, #5087)', () => {
  const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
    kind: "list",
    items,
  });
  const object = (fields: Record<string, SerializableRuntimeValue>): SerializableRuntimeValue => ({
    kind: "object",
    properties: Object.entries(fields).map(([name, value]) => ({ name, value })),
  });
  const five = object({ amount: "five" });
  const rows: readonly (readonly [string, readonly SerializableRuntimeValue[], Runs])[] = [
    // an unwritten element takes every value; a stored value of another kind is not returned
    [
      'let fallback: list = [1]\nlet n = load("k", default: fallback)[0]\nsay n\nexit\n',
      [list("a"), "x"],
      [["a"], ["TSW016", "1"]],
    ],
    [
      'global fallback: list = [1]\nlet n = load("k", default: fallback)[0]\nsay n\nexit\n',
      [list("a")],
      [["a"]],
    ],
    [
      'function f(p: list) {\n  let n = load("k", default: p)[0]\n  say n\n}\nf([1])\nexit\n',
      [list("a")],
      [["a"]],
    ],
    [
      'let fallback: set = set[1]\nlet n = load("k", default: fallback).length\nsay n\nexit\n',
      [{ kind: "set", items: ["a", "b"] }],
      [["2"]],
    ],
    [
      'let fallback: dict = dict{"a": 1}\nlet n = load("k", default: fallback)["a"]\nsay n\nexit\n',
      [{ kind: "dict", entries: [{ key: "a", value: "x" }] }],
      [["x"]],
    ],
    [
      'let fallback: list[list] = [[1]]\nlet n = load("k", default: fallback)[0][0]\nsay n\nexit\n',
      [list(list("a"))],
      [["a"]],
    ],
    // an `object` in an element keeps its stored fields; one it lacks that the default's first element has is that
    // element's (ADR 0021 rule 6.5, #5087)
    [
      'let fallback: list[object] = [{amount: 3}]\nlet n = load("k", default: fallback)[0].amount\nsay n\nexit\n',
      [list(five), list(object({ other: 1 }))],
      [["five"], ["TSW016", "3"]],
    ],
    [
      'let fallback: dict[string, object] = dict{"a": {amount: 3}}\nlet n = load("k", default: fallback)["a"].amount\nsay n\nexit\n',
      [{ kind: "dict", entries: [{ key: "a", value: five }] }],
      [["five"]],
    ],
    [
      'let fallback: list[list[object]] = [[{amount: 3}]]\nlet n = load("k", default: fallback)[0][0].amount\nsay n\nexit\n',
      [list(list(five))],
      [["five"]],
    ],
    // levels the written type does say something about: the root `object` takes a misfitting field from the default,
    // a written element type is checked
    [
      'let fallback: object = {amount: 3}\nlet n = load("k", default: fallback).amount\nsay n\nexit\n',
      [five],
      [["TSW016", "3"]],
    ],
    [
      'let fallback: list[number] = [1]\nlet n = load("k", default: fallback)[0]\nsay n\nexit\n',
      [list("x"), list(2.5)],
      [["TSW016", "1"], ["2.5"]],
    ],
  ];
  assert.deepEqual(
    rows.map(([source, stored]) => [source, runs(source, stored)]),
    rows.map(([source, , expected]) => [source, expected]),
  );
  // V30 §13: `fromJson` reads its text by the same written type, where an unwritten element takes every value and a
  // field the default's object names, also in an element, takes the default's type
  const parsed: readonly (readonly [string, string, readonly string[]])[] = [
    ["list = [1]", '"[\\"new\\"]"', ["[0]", "new"]],
    ['dict = dict{"a": 1}', '"{\\"a\\": \\"new\\"}"', ['["a"]', "new"]],
    ["list[list] = [[1]]", '"[[\\"new\\"]]"', ["[0][0]", "new"]],
    [
      "list[object] = [{amount: 3}]",
      '"[{\\"amount\\": \\"new\\"}]"',
      ["[0].amount", "TSW020", "3"],
    ],
    [
      'dict[string, object] = dict{"a": {amount: 3}}',
      '"{\\"a\\": {\\"amount\\": \\"new\\"}}"',
      ['["a"].amount', "TSW020", "3"],
    ],
  ];
  assert.deepEqual(
    parsed.map(([written, text, [read]]) =>
      runs(
        `let fallback: ${written}\nlet n = fromJson(${text}, default: fallback)${read}\nsay n\nexit\n`,
        [7],
      ),
    ),
    parsed.map(([, , [, ...said]]) => [said]),
  );
});

test("6.2 and V30 §11: a load of a declared key into a copy of a written type of the kinds the key declares, at every level, reads them and plays as V30 says (#6048)", () => {
  // (the key's type is the one `saved`'s load declares, `integer?`; each call types `percent` from its own argument, so
  // both give `integer?`, and `>` checks `percent` for null when the script runs, V30 §18: the load's call runs first,
  // so a stored `2.5` gives its TSW016 and its default `null` fails at `>`, TSR009, as an absent key does)
  const source =
    'function popup(percent) {\n  return percent > 50\n}\nif popup(load("k", default: null)) {\n  say "loaded"\n}\nlet saved: integer? = load "k", default: null\nif popup(saved) {\n  say "saved"\n}\nexit\n';
  assert.deepEqual(runs(source, [80, 2.5, undefined]), [
    ["loaded", "saved"],
    ["TSW016", "TSR009"],
    ["TSR009"],
  ]);
  // (the stored `2.5`'s warning stands at the load in the call, line 4, and the failure at `percent`, line 2)
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: [] },
    CORE_BACKEND,
  );
  const ran = firstStop(plan!, { globals: {}, scriptStorage: [{ key: "k", value: 2.5 }] });
  assert.deepEqual(
    ran.events.flatMap((event) =>
      event.kind === "developerWarning" || event.kind === "runtimeFailure"
        ? [`${event.code}@${event.span.start.line + 1}:${event.span.start.column + 1}`]
        : [],
    ),
    ["TSW016@4:10", "TSR009@2:10"],
  );
  // (below the root: `b` copies `a`'s `list[integer]`, the type `declared` gives the key; a stored `[2.5]` fits neither
  // load, TSW016 at each, and `b`'s load gives its default)
  assert.deepEqual(
    runs(
      'let declared: list[integer] = load "k", default: []\nlet a: list[integer] = [0]\nlet b = a\nb = load("k", default: [1])\nsay "${b[0]}"\nexit\n',
      [createSerializableList([7]), createSerializableList([2.5])],
    ),
    [["7"], ["TSW016", "TSW016", "1"]],
  );
});

test("6.2 and 6.5 with V30 §16: an add whose argument is one load reads it by its reader, and the list's element check takes the loaded value, also under a computed key (#6048)", () => {
  // (`texts`' element is `string`; the literal key's load reads text by its default, so a stored `2` gives TSW016 and
  // the default; the computed key's load gives a value of unknown type (V30 §25), which the element check stops, TSR058)
  for (const [key, ran] of [
    ['"k"', [["x"], ["TSW016", "fallback"], ["fallback"]]],
    ["key", [["x"], ["TSR058"], ["fallback"]]],
  ] as const) {
    const source = `let key = "k"\nlet texts: list[string] = []\ntexts.add(load(${key}, default: "fallback"))\nsay texts[0]\nexit\n`;
    assert.deepEqual(runs(source, ["x", 2, undefined]), ran, key);
  }
});

test("V30 §12 and §13: a load whose default leaves a part open reads any value there, and the place that takes it checks it (#6048)", () => {
  const list = createSerializableList;
  // (nothing saved, whole numbers, a text among them: the text stops at the `let`, before a use reads it)
  for (const use of ["xs.add(1)", "xs = xs + [1]", "if xs.length > 0 {\n  xs[0] = 1\n}"]) {
    const added = use.startsWith("if") ? 0 : 1;
    const source = `let xs = load("k", default: [])\n${use}\nsay "${"$"}{xs.length}"\nexit\n`;
    assert.deepEqual(
      runs(source, [undefined, list([4]), list([4, "a"])]),
      [[`${added}`], [`${1 + added}`], ["TSR058"]],
      use,
    );
  }
});

test("V30 §11 and §12: a list loaded over `[]` takes no value of another kind in silence where several calls or stores type it, at any depth (#6048, #2768)", () => {
  const text = createSerializableList(["x"]);
  const inObject = createSerializableList([createSerializableObject([{ name: "a", value: text }])]);
  for (const [source, stored] of [
    [
      'function log(item) {\n  let items = load("k", default: [])\n  items = items + [item]\n  say "kept"\n}\nlog(1)\nlog("a")\nexit\n',
      text,
    ],
    [
      'let xs = load("k", default: [])\nfunction one {\n  xs = xs + [[1]]\n}\nfunction two {\n  xs = xs + [["a"]]\n}\none()\ntwo()\nsay "kept"\nexit\n',
      createSerializableList([text]),
    ],
    [
      'let xs = load("k", default: [])\nif xs.length > 1 {\n  xs[1] = { a: [] }\n}\nfunction one {\n  xs[0].a = xs[0].a + [1]\n}\nfunction two {\n  xs[0].a = xs[0].a + ["a"]\n}\none()\ntwo()\nsay "kept"\nexit\n',
      inObject,
    ],
  ] as const)
    for (const ran of runsByMode(source, [stored]))
      assert.ok(ran === "refused" || !ran[0]!.includes("kept"), source);
  // (calls that agree: V30 §13 asks a warning where the load's check may stop the script)
  const agreeing =
    'function log(item) {\n  let items = load("k", default: [])\n  items = items + [item]\n  say "kept"\n}\nlog(1)\nlog(2)\nexit\n';
  try {
    const { diagnostics } = compileSourceWithBackend(agreeing, { globals: [] }, CORE_BACKEND);
    assert.ok(diagnostics.some(({ code, span }) => code === "TSV041" && span.start.line === 1));
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
  }
});
