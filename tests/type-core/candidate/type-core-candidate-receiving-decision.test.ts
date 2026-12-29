// #4007, #3986, #4029 on the candidate route in the four held modes: a place's receiving decision, taken in source order
// on the evaluated copy edge (design report 53475), rejects a store of another kind where it stands and checks each
// store of outside data where a copy or a record literal's named cell lands it, read or not, through composed copies
// (design report 56032). Each answer was stated from V30 §12 before either compiler ran.

import assert from "node:assert/strict";
import test from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { planCheckList } from "../../helpers/plan-checks.js";

type Globals = Readonly<Record<string, SerializableRuntimeValue>>;

interface Case {
  readonly name: string;
  readonly source: string;
  readonly globals: readonly string[];
  /** A refusal's error at a line (`TSV041@L`), or each run's globals and end (`TSR058@L` or `said:X`). */
  readonly answer: string | readonly (readonly [Globals, string])[];
}

type Plain = string | number | { readonly [name: string]: Plain };
const host = (value: Plain): SerializableRuntimeValue =>
  typeof value === "object"
    ? {
        kind: "object",
        properties: Object.entries(value).map(([name, field]) => ({ name, value: host(field) })),
      }
    : value;
const objects = (globals: Record<string, Plain>): Globals =>
  Object.fromEntries(Object.entries(globals).map(([name, value]) => [name, host(value)]));

const CASES: readonly Case[] = [
  {
    name: "#4007: a copy decided by its source's test refuses a later store of another kind",
    source: "let a = w\nif a.q is string {\nlet b = a\nlet c = b.q\nc = 2\nsay c\n}",
    globals: ["w"],
    answer: "TSV041@5",
  },
  {
    name: "#3986: a copy a later test decides owes its check where it was first stored",
    source:
      "let seed = {f0: w, f1: w}\nlet c1 = seed\nif seed.f1 is string { c1 = seed }\nlet z = c1\nz.f1 = v\nsay z.f1",
    globals: ["v", "w"],
    answer: [
      [{ w: 3, v: "fit" }, "TSR058@2"],
      [{ w: "a", v: "fit" }, "said:fit"],
    ],
  },
  ...[
    ['say "done"', "read or not"],
    ["say b.p", "not at a later read"],
  ].map(([end, how]) => ({
    name: `#4029: a store of another proved kind errs where it stands, ${how}`,
    source: `let a = w\nif a.p is string {\nlet b = a\nif u.p is number { b = u }\n${end}\n}`,
    globals: ["u", "w"],
    answer: "TSV041@4",
  })),
  {
    name: "#4029: a record literal's named cell lands the tested part, its other proved kind refused, read or not",
    source:
      'let a = w\nif a.p is string {\nlet b = {cell: a}\nif u.p is number { b.cell = u }\nsay "done"\n}',
    globals: ["u", "w"],
    answer: "TSV041@4",
  },
  {
    name: "#4029: a copy of a property path of a nested cell's place lands the tested part there",
    source:
      'let a = w\nif a.p is string {\nlet b = {o: {cell: a}}\nlet c = b.o\nc.cell = {p: 2}\nsay "done"\n}',
    globals: ["w"],
    answer: "TSV041@5",
  },
  {
    name: "#3986: outside data a record literal stores, copied by a property path, is checked where it lands",
    source:
      "let a = w\nlet b = {o: {cell: u}}\nlet c = b.o\nif a.p is string { c.cell = a }\nsay c.cell.p",
    globals: ["u", "w"],
    answer: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "a" }] },
          u: { kind: "object", properties: [{ name: "p", value: 2 }] },
        },
        "TSR058@3",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "a" }] },
          u: { kind: "object", properties: [{ name: "p", value: "fit" }] },
        },
        "said:a",
      ],
    ],
  },
  {
    name: "#3986: outside data stored over a record literal's tested cell is checked where it lands",
    source: "let a = w\nif a.p is string {\nlet b = {cell: a}\nb.cell = u\nsay b.cell.p\n}",
    globals: ["u", "w"],
    answer: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "a" }] },
          u: { kind: "object", properties: [{ name: "p", value: 2 }] },
        },
        "TSR058@4",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "a" }] },
          u: { kind: "object", properties: [{ name: "p", value: "fit" }] },
        },
        "said:fit",
      ],
    ],
  },
  // (composed copies, report 56032: a whole copy then a property path's copy, a property store then a whole copy,
  // both arms of a join landing the tested cell, and the control whose test a later store kills)
  {
    name: "a whole copy, then a copy of its property path, lands the tested part: outside data checked there",
    source:
      "let a = w\nif a.p is string {\nlet b = {o: {cell: a}}\nlet c = b\nlet d = c.o\nd.cell = v\nsay d.cell.p\n}",
    globals: ["v", "w"],
    answer: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          v: { kind: "object", properties: [{ name: "p", value: 2 }] },
        },
        "TSR058@6",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          v: { kind: "object", properties: [{ name: "p", value: "fit" }] },
        },
        "said:fit",
      ],
    ],
  },
  ...(
    [
      [
        "a property store, then a whole copy,",
        "let b = {o: u}\nb.o = a\nlet c = b\nc.o = {p: 2}",
        ["u", "w"],
        "TSV041@6",
      ],
      [
        "both arms of a join",
        "let b = {layer: u}\nif flag { b.layer = {cell: a} } else { b.layer = {cell: a} }\nlet c = b\nlet d = c.layer\nd.cell = {p: 2}",
        ["flag", "u", "w"],
        "TSV041@7",
      ],
    ] as const
  ).map(([how, lines, globals, answer]) => ({
    name: `${how} land the tested part: a later literal of another kind refused`,
    source: `let a = w\nif a.p is string {\n${lines}\nsay "done"\n}`,
    globals,
    answer,
  })),
  {
    name: "a store that replaces the tested value ends its landing: the copies decide nothing",
    source:
      "let a = w\nif a.p is string {\na = u\nlet b = {cell: a}\nlet c = b\nlet d = c.cell\nd = v\nsay d.p\n}",
    globals: ["u", "v", "w"],
    answer: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: "u" }] },
          v: { kind: "object", properties: [{ name: "p", value: 2 }] },
        },
        "said:2",
      ],
    ],
  },
  {
    name: "a selected cell answers for itself, not for its literal's other cells",
    source:
      "let seed = {f0: w, f1: w}\nlet c0 = {f0: w, f1: sibling}\nlet c1 = seed\nif seed.f1 is string { c1 = seed }\nlet xs = [c0, c1]\nlet z = xs[0]\nz.f1 = v\nsay z.f1",
    globals: ["sibling", "v", "w"],
    answer: [
      [{ w: "ok", sibling: 7, v: 2 }, "said:2"],
      [{ w: 3, sibling: "other", v: "fit" }, "TSR058@3"],
    ],
  },
  {
    name: "#3986: a projection beside a sibling projection of its source lands the tested part, its earlier store checked",
    source:
      "let root = {box: {f1: w}, other: {f1: w}}\nlet side = root.other\nlet c1 = root.box\nif root.box.f1 is string { c1 = root.box }\nlet z = c1\nz.f1 = u\nsay z.f1",
    globals: ["u", "w"],
    answer: [
      [{ w: 3, u: "fit" }, "TSR058@3"],
      [{ w: "ok", u: 2 }, "TSR058@6"],
      [{ w: "ok", u: "fit" }, "said:fit"],
    ],
  },
  {
    // (round 3 finding 1: a copy back to the source of a disjoint selector is no path-growing cycle)
    name: "a copy back to the tested binding of a disjoint path keeps a later outside store's check",
    source:
      'let a = w\nlet b = {back: u, wrap: null}\nif a.p is string {\nb.wrap = a\nlet c = b.wrap\nc = v\n}\na = b.back\nsay "finish"',
    globals: ["u", "v", "w"],
    answer: [
      [objects({ w: { p: "seed" }, u: { p: "new" }, v: { p: 3 } }), "TSR058@6"],
      [objects({ w: { p: "seed" }, u: { p: "new" }, v: { p: "fit" } }), "said:finish"],
    ],
  },
  {
    name: "a copy back to the tested binding of a disjoint path keeps an earlier outside store's check",
    source:
      'let a = w\nlet b = {back: u, wrap: null}\nlet c = v\nif a.p is string {\nb.wrap = a\nc = b.wrap\n}\na = b.back\nsay "finish"',
    globals: ["u", "v", "w"],
    answer: [[objects({ w: { p: "seed" }, u: { p: "new" }, v: { p: 3 } }), "TSR058@3"]],
  },
];

/**
 * No store that owes a refusal is left unmarked (decision 56624): a copy settles the tested part as text, its source
 * (or the tested part) is replaced and tested as an integer, and a second copy then owes `TSV041` at its store, read
 * or not: a whole copy, a named cell's prefix, a projection.
 */
const CONFLICTS: readonly Case[] = (["whole", "prefix", "projection"] as const).flatMap((shape) =>
  (["root", "leaf"] as const).flatMap((change) =>
    [false, true].map((read) => {
      const tested = shape === "projection" ? "a.box.p" : "a.p";
      const operand = shape === "projection" ? "a.box" : "a";
      const target = shape === "prefix" ? "b.box" : "b";
      const lines = [
        "let a = w",
        `if ${tested} is not string { exit }`,
        `let b = ${shape === "prefix" ? "{box: a}" : operand}`,
        change === "root" ? "a = u" : `${tested} = u.${shape === "projection" ? "box.p" : "p"}`,
        `if ${tested} is not integer { exit }`,
        `${target} = ${operand}`,
        read ? `say ${target}.p` : 'say "done"',
      ];
      return {
        name: `the source's ${change} replaced and proved another kind refuses a ${shape} copy (${read ? "read" : "no read"})`,
        source: lines.join("\n"),
        globals: ["w", "u"],
        answer: "TSV041@6",
      };
    }),
  ),
);

/**
 * A copy back into a deeper property of the tested binding lands the tested part there, and a copy of that property
 * carries it on (round 4, ruling 57057): an earlier outside store into the last copy owes the text check, through a
 * dotted store of a scalar leaf, a named cell, a projection into a cell or a dotted store, and a deferred alias.
 */
const DEEPER: readonly Case[] = [
  {
    name: "a copy back into a deeper property, through a dotted store of a scalar leaf, carries the tested part on",
    source: 'let a = w\nlet c = v\nif a.p is string {\na.wrap.p = a.p\nc = a.wrap\n}\nsay "finish"',
    globals: ["v", "w"],
    answer: [
      [objects({ w: { p: "seed", wrap: { p: "old" } }, v: { p: 3 } }), "TSR058@2"],
      [objects({ w: { p: "seed", wrap: { p: "old" } }, v: { p: "fit" } }), "said:finish"],
    ],
  },
  ...[
    ["a named cell", "a.wrap = {p: a.p}"],
    ["a projection into a cell", "let b = a.p\na.wrap = {p: b}"],
    ["a projection into a dotted store", "let b = a.p\na.wrap.p = b"],
    ["a deferred alias", "let b = a.p\nlet alias = b\na.wrap = {p: alias}"],
  ].map(([form, store]) => ({
    name: `a copy back into a deeper property, through ${form}, carries the tested part on`,
    source: `let a = w\nlet c = v\nif a.p.x is string {\n${store}\nc = a.wrap.p\n}\nsay "finish"`,
    globals: ["v", "w"],
    answer: [
      [objects({ w: { p: { x: "seed" }, wrap: { p: { x: "old" } } }, v: { x: 3 } }), "TSR058@2"],
      [
        objects({ w: { p: { x: "seed" }, wrap: { p: { x: "old" } } }, v: { x: "fit" } }),
        "said:finish",
      ],
    ] as const,
  })),
];

/**
 * A named selection written on a record literal reads the literal's evaluated cell (report 56032 clause 1, decision
 * 57378): an earlier outside store owes the text check and a known number is refused, inline, nested inline and inline
 * inside a named cell.
 */
const INLINE: readonly Case[] = (
  [
    ["inline", "b = ({box: a}).box", (x: Plain) => ({ p: x }), "b = {p: 3}"],
    ["nested inline", "b = ({outer: {box: a}}).outer.box", (x: Plain) => ({ p: x }), "b = {p: 3}"],
    [
      "inline in a named cell",
      "b = {cell: ({outer: a}).outer}",
      (x: Plain) => ({ cell: { p: x } }),
      "b.cell = {p: 3}",
    ],
  ] as const
).flatMap(([form, copy, value, conflict]) => [
  {
    name: `a selection written on a record literal reads its cell: ${form}`,
    source: `let a = w\nlet b = unknown\nif a.p is string {\n${copy}\n}\nsay "done"`,
    globals: ["w", "unknown"],
    answer: [
      [objects({ w: { p: "seed" }, unknown: value(3) }), "TSR058@2"],
      [objects({ w: { p: "seed" }, unknown: value("fit") }), "said:done"],
    ] as const,
  },
  {
    name: `a selection written on a record literal reads its cell: ${form}, then a known number`,
    source: `let a = w\nlet b = null\nif a.p is string {\n${copy}\n${conflict}\n}\nsay "done"`,
    globals: ["w"],
    answer: "TSV041@5",
  },
]);

/**
 * A selected cell that is itself a record literal lands through its own cells, and a field whose name a step also
 * spells (`element`) is found as the literal's fields key it; a later outside store owes the text check.
 */
const SELECTED: readonly Case[] = (
  [
    [
      "a selected cell that is a record",
      "b = ({slot: {inner: a}}).slot",
      "say b.inner.p",
      (x: Plain) => ({ inner: { p: x } }),
    ],
    ["a field named `element`", "b = ({element: a}).element", "say b.p", (x: Plain) => ({ p: x })],
  ] as const
).map(([form, copy, read, value]) => ({
  name: `a selection written on a record literal reads its cell: ${form}, then a later outside store`,
  source: `let a = w\nlet b = null\nif a.p is string {\n${copy}\nb = u\n${read}\n}\nsay "done"`,
  globals: ["w", "u"],
  answer: [
    [objects({ w: { p: "seed" }, u: value(3) }), "TSR058@5"],
    [objects({ w: { p: "seed" }, u: value("fit") }), "said:fit,done"],
  ] as const,
}));

/**
 * A property path after the selected cell whose step a collection step also spells (`entry`, `index`, `iteration`) is
 * proved by its names (ruling 57737): an earlier or later outside store owes the text check.
 */
const SUFFIX: readonly Case[] = (["entry", "index", "iteration"] as const).flatMap((name) => {
  const seed = (x: Plain) => objects({ w: { [name]: "seed" }, u: x });
  const copy = `b = ({slot: a}).slot.${name}`;
  return [
    {
      name: `a selection written on a record literal reads its cell: then \`.${name}\`, an earlier outside store`,
      source: `let a = w\nlet b = u\nif a.${name} is string {\n${copy}\n}\nsay "done"`,
      globals: ["w", "u"],
      answer: [
        [seed(3), "TSR058@2"],
        [seed("fit"), "said:done"],
      ] as const,
    },
    {
      name: `a selection written on a record literal reads its cell: then \`.${name}\`, a later outside store`,
      source: `let a = w\nlet b = null\nif a.${name} is string {\n${copy}\nb = u\n}\nsay "done"`,
      globals: ["w", "u"],
      answer: [
        [seed(3), "TSR058@5"],
        [seed("fit"), "said:done"],
      ] as const,
    },
  ];
});

for (const row of [...CASES, ...CONFLICTS, ...DEEPER, ...INLINE, ...SELECTED, ...SUFFIX])
  test(`a receiving decision in source order: ${row.name}`, () => {
    const files = [{ path: "main.tease", source: `${row.source}\nexit\n` }];
    const routes = HELD_MODES.map((mode) => mode.run(() => publishedRoute(files, row.globals)));
    for (const [index, mode] of HELD_MODES.entries())
      assert.equal(
        routes[index]!.text,
        routes[0]!.text,
        `${mode.name} differs from ${HELD_MODES[0]!.name}`,
      );
    const { plan, diagnostics } = routes[0]!;
    if (typeof row.answer === "string") {
      const errors = diagnostics.filter((d) => d.severity === "error");
      assert.deepEqual(
        errors.map((d) => `${d.code}@${d.span.start.line + 1}`),
        [row.answer],
      );
      assert.equal(plan, null);
      return;
    }
    assert.ok(plan !== null && plan !== "outside", JSON.stringify(diagnostics));
    for (const [globals, end] of row.answer) {
      const ran = firstStop(plan, { globals });
      const failure = ran.events.find((event) => event.kind === "runtimeFailure");
      const said = ran.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
      const actual =
        failure === undefined
          ? `said:${said.join(",")}`
          : `${failure.code}@${failure.span.start.line + 1}`;
      assert.equal(actual, end, JSON.stringify(globals));
    }
  });

/**
 * A copy whose operand a test proves to fit the place's decided kind brings nothing that owes it a check or a warning,
 * nor does a store no run reaches change what a live one owes (round 3 findings 2 and 3); a copy of the source after a
 * store replaced it still owes both. Each row: the lines of its copies, and those of them owing a check and `TSV041`.
 */
test("a copy proved to fit, or a store no run reaches, owes no check and no warning; a copy of a replaced source does", () => {
  const rows = [
    [
      "let a = w\nif a.p0 is string {\nlet cap = a\nlet b = cap\nb = cap\nb.p0 = v\nsay b.p0\n}",
      [3, 4, 5],
      [],
    ],
    [
      "let a = w\nif a.p0 is string {\nlet cap = a\nlet b = cap\ncap = other\nb = cap\nb.p0 = v\nsay b.p0\n}",
      [3, 4, 6],
      [6],
    ],
    [
      'let a = w\nif a.p is string {\nlet cap = a\nlet b = cap\nif false { b = cap }\nsay "done"\n}',
      [3, 4],
      [],
    ],
  ] as const;
  for (const [source, copies, owing] of rows)
    for (const mode of HELD_MODES) {
      const { plan, diagnostics } = mode.run(() =>
        publishedRoute([{ path: "main.tease", source: `${source}\nexit\n` }], ["other", "v", "w"]),
      );
      assert.ok(plan !== null && plan !== "outside", JSON.stringify(diagnostics));
      const checked = new Set(planCheckList(plan).map((check) => check.line));
      const warned = new Set(
        diagnostics.filter((d) => d.code === "TSV041").map((d) => d.span.start.line + 1),
      );
      assert.deepEqual(
        copies.filter((line) => checked.has(line) || warned.has(line)),
        owing,
        `${mode.name}: ${source}`,
      );
      assert.deepEqual(
        owing.filter((line) => !(checked.has(line) && warned.has(line))),
        [],
        `${mode.name}: ${source}`,
      );
    }
});

// (ruling 57057, decision 57378 point 4: along one walk from a seed, discovery declines by name where the same steps are
// put before the path at the same place on two turns in a row; a test that seeds the intermediate path starts a walk
// that never sees the first addition, so that source plans with the check)
test("the cut declines by name where one walk adds the same steps twice in a row, and a seeded intermediate path plans", () => {
  const twice =
    "let a = w\nlet c = v\nif a.p.x is string {\na.q.p = a.p\na.q.q.p = a.q.p\nc = a.q.q.p\n}\n";
  const sources = {
    hypothesis:
      'let a = w\nlet c = v\nif a.p.x is string {\na.q = {p: a.p}\na.q = {q: {p: a.q.p}}\nc = a.q.q.p\n}\nsay "finish"\nexit\n',
    adjacent: `${twice}say "finish"\nexit\n`,
    seeded: `${twice}if a.q.p.x is string { say "checked" }\nsay "finish"\nexit\n`,
  };
  const w = { p: { x: "seed" }, q: { p: { x: "old" }, q: { p: { x: "old" } } } };
  for (const [name, source] of Object.entries(sources))
    for (const mode of HELD_MODES) {
      const route = mode.run(() => publishedRoute([{ path: "main.tease", source }], ["v", "w"]));
      if (name !== "seeded") {
        assert.equal(route.plan, "outside", `${name} ${mode.name}`);
        assert.match(
          route.outside ?? "",
          /a copy cycle that puts a tested part ever deeper/,
          `${name} ${mode.name}`,
        );
        continue;
      }
      assert.ok(route.plan !== null && route.plan !== "outside", JSON.stringify(route.diagnostics));
      for (const x of [3, "fit"] as const) {
        const globals = objects({ w, v: { x } });
        const ran = firstStop(route.plan, { globals });
        const failure = ran.events.find((event) => event.kind === "runtimeFailure");
        const said = ran.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
        assert.equal(
          failure === undefined
            ? `said:${said.join(",")}`
            : `${failure.code}@${failure.span.start.line + 1}`,
          x === 3 ? "TSR058@2" : "said:checked,finish",
          `${name} ${mode.name}`,
        );
      }
    }
});
