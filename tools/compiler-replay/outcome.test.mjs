import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CLASS,
  CLASSES,
  EXCLUSIONS,
  KIND,
  KINDS,
  ROLES,
  compareCell,
  compareSource,
  observationText,
  observe,
  operationOf,
  structural,
} from "./outcome.mjs";

// Everything a test expects here is written out from the comparison design accepted for #2811, apart from
// `outcome.mjs`: the kinds, the classes they count toward, each role's recorded parts and the pair matrices.
const ORDER = ["P", "D", "N", "S", "R", "B", "T", "U", "I", "G", "H", "F", "X"];
const CLASS_OF = {
  P: "completed",
  D: "completed",
  N: "unanalysed",
  S: "slice",
  R: "limit",
  B: "limit",
  T: "threw",
  U: "uncompared",
  I: "incomplete",
  G: "uncompared",
  H: "uncompared",
  F: "uncompared",
  X: "uncompared",
};
const IDENTITY = { S: "stopped", R: "stopped", B: "stopped", T: "place" };
const PARTS = {
  set: ["plan", "error", "diagnostics", "trace", "questions"],
  analysis: [
    "error",
    "answers",
    "diagnostics",
    "checks",
    "checked",
    "codes",
    "stopped",
    "counts",
    "trace",
    "questions",
  ],
  compile: [
    "error",
    "text",
    "refused",
    "analysed",
    "plan",
    "diagnostics",
    "checked",
    "facts",
    "codes",
    "trace",
    "questions",
  ],
  route: [
    "error",
    "outside",
    "plan",
    "diagnostics",
    "checked",
    "facts",
    "codes",
    "stopped",
    "trace",
    "questions",
  ],
};
// Each role's expected cell for (base row, head column) on witnesses alike but for their kinds: = equal, m moved by
// the ordered kinds, q uncompared, x malformed, t equal with the primary throw listed, s, r and e a route excluded as
// refused by the route alike, refused at the limit alike and threw alike.
const PRIMARY = [
  //P D N S R B T U I G H F X
  "=mmmmmmqqqqqx", // P
  "m=mmmmmqqqqqx", // D
  "mm=mmmmqqqqqx", // N
  "mmm=mmmqqqqqx", // S
  "mmmm=mmqqqqqx", // R
  "mmmmm=mqqqqqx", // B
  "mmmmmmtqqqqqx", // T
  "qqqqqqqqqqqqx", // U
  "qqqqqqqqqqqqx", // I
  "qqqqqqqqqqqqx", // G
  "qqqqqqqqqqqqx", // H
  "qqqqqqqqqqqqx", // F
  "xxxxxxxxxxxxx", // X
];
const ROUTE = [
  //P D N S R B T U I G H F X
  "=mmmmmmqqqqqx", // P
  "m=mmmmmqqqqqx", // D
  "mm=mmmmqqqqqx", // N
  "mmmsmmmqqqqqx", // S
  "mmmmrmmqqqqqx", // R
  "mmmmm=mqqqqqx", // B
  "mmmmmmeqqqqqx", // T
  "qqqqqqqqqqqqx", // U
  "qqqqqqqqqqqqx", // I
  "qqqqqqqqqqqqx", // G
  "qqqqqqqqqqqqx", // H
  "qqqqqqqqqqqqx", // F
  "xxxxxxxxxxxxx", // X
];
// (a creator's compile that threw alike is equal by what it says, not by its place alone, #7360)
const COMPILE = PRIMARY.map((row) => row.replace("t", "="));
const MATRIX = { set: PRIMARY, analysis: PRIMARY, compile: COMPILE, route: ROUTE };
const CODE = {
  "=": { verdict: "equal" },
  q: { verdict: "uncompared" },
  x: { verdict: "malformed" },
  t: { verdict: "equal", note: "matched-primary-throw" },
  s: { verdict: "uncompared", exclusion: "matched-route-slice-refusal" },
  r: { verdict: "uncompared", exclusion: "matched-route-limit-refusal" },
  e: { verdict: "uncompared", exclusion: "matched-route-throw" },
};

/** A run's facts: a completed compile with a result, `fields` over it. */
const facts = (fields = {}) => ({
  stopped: null,
  refusal: null,
  place: null,
  analysed: true,
  result: true,
  ...fields,
});
// One witness of every kind: a run's facts where a tree's run gives the kind, else a structural observation.
const WITNESS = {
  P: facts(),
  D: facts({ result: false }),
  N: facts({ analysed: false, result: false }),
  S: facts({ refusal: "slice", result: false }),
  R: facts({ refusal: "limit", stopped: "work", result: false }),
  B: facts({ stopped: "work" }),
  T: facts({ place: "TypeError at f (a.js)", result: false }),
  U: facts({ stopped: undefined }),
  X: facts({ refusal: "other" }),
};
const witness = (kind) => (WITNESS[kind] === undefined ? structural(kind) : observe(WITNESS[kind]));
/** The parts of a cell a test asserts. */
const shown = ({ verdict, move, exclusion, note, part }) =>
  Object.fromEntries(
    Object.entries({ verdict, move, exclusion, note, part }).filter(([, v]) => v !== undefined),
  );

test("outcome: the kinds, their classes and identities, the roles' parts and every row and column of the table are the design's", () => {
  assert.deepEqual(KINDS, ORDER);
  assert.deepEqual(Object.fromEntries(KINDS.map((k) => [k, KIND[k].class])), CLASS_OF);
  assert.deepEqual(
    Object.fromEntries(KINDS.filter((k) => KIND[k].identity).map((k) => [k, KIND[k].identity])),
    IDENTITY,
  );
  assert.deepEqual(ROLES, PARTS);
  for (const k of KINDS) assert.ok(CLASSES.includes(KIND[k].class));
  // (every pair names an operation, and nothing outside the kinds does)
  for (const b of ORDER)
    for (const h of ORDER) assert.notEqual(operationOf(b, h), undefined, `${b}/${h}`);
  for (const [b, h] of [
    ["Z", "P"],
    ["P", "Z"],
    [undefined, "P"],
  ])
    assert.equal(operationOf(b, h), undefined);
  for (const k of Object.keys(WITNESS)) assert.equal(witness(k).kind, k);
  assert.deepEqual(Object.keys(EXCLUSIONS).sort(), [
    "matched-route-limit-refusal",
    "matched-route-slice-refusal",
    "matched-route-throw",
  ]);
  assert.equal(CLASS.limit.name, "stopped or refused at the limit");
});

test("outcome: each of the 676 cells, every pair of kinds in each role, is the design's matrix's", () => {
  let cells = 0;
  for (const role of Object.keys(MATRIX))
    ORDER.forEach((b, row) =>
      ORDER.forEach((h, column) => {
        const code = MATRIX[role][row][column];
        const want = code === "m" ? { verdict: "moved", move: `${b}→${h}` } : CODE[code];
        assert.deepEqual(
          shown(compareCell(role, witness(b), witness(h), null)),
          want,
          `${role} ${b}/${h}`,
        );
        cells += 1;
      }),
    );
  assert.equal(cells, 676);
});

test("outcome: within a diagonal, each identity apart moves by its name, either way; each recorded part apart differs where the payload is compared", () => {
  const MOVES = { S: "slice-stop", R: "refusal-limit", B: "stop-limit", T: "throw-place" };
  const other = { stopped: "read-depth", place: "RangeError at g (b.js)" };
  for (const role of Object.keys(PARTS))
    for (const [kind, field] of Object.entries(IDENTITY)) {
      const a = witness(kind);
      const b = observe({ ...WITNESS[kind], [field]: other[field] });
      assert.equal(b.kind, kind);
      for (const [x, y] of [
        [a, b],
        [b, a],
      ])
        assert.deepEqual(
          shown(compareCell(role, x, y, null)),
          { verdict: "moved", move: MOVES[kind] },
          `${role} ${kind}`,
        );
    }
  // (the payload: compared on P, D, N, S, R and B for each role but a route, on P, D, N and B for that one, and on T for
  // a creator's compile)
  const payload = { set: "PDNSRB", analysis: "PDNSRB", compile: "PDNSRBT", route: "PDNB" };
  for (const role of Object.keys(PARTS))
    for (const kind of ORDER.slice(0, 7)) {
      const o = witness(kind);
      for (const part of PARTS[role]) {
        const cell = shown(compareCell(role, o, o, part));
        const without = shown(compareCell(role, o, o, null));
        if (payload[role].includes(kind)) {
          assert.deepEqual(without, { verdict: "equal" });
          assert.deepEqual(cell, { verdict: "differs", part }, `${role} ${kind} ${part}`);
        } else
          assert.deepEqual(cell, without, `${role} ${kind} ${part}: a part apart is not compared`);
      }
      // (a part the role does not record is malformed where the payload is compared)
      const foreign = compareCell(role, o, o, "nothing");
      assert.equal(
        foreign.verdict,
        payload[role].includes(kind) ? "malformed" : shown(compareCell(role, o, o, null)).verdict,
      );
    }
  // (off the diagonal and on unavailable or malformed pairs, neither a part nor an identity is compared)
  const u = witness("U");
  const uOther = observe({ ...WITNESS.U, place: "TypeError at f (a.js)", result: false });
  assert.equal(uOther.kind, "U");
  assert.deepEqual(shown(compareCell("set", u, uOther, "plan")), { verdict: "uncompared" });
  const x = observe(facts({ refusal: "other", stopped: "read-depth" }));
  assert.deepEqual(shown(compareCell("set", witness("X"), x, "plan")), { verdict: "malformed" });
  assert.deepEqual(shown(compareCell("set", witness("P"), witness("D"), "plan")), {
    verdict: "moved",
    move: "P→D",
  });
});

test("outcome: an unknown role, kind or observation is malformed, never equal", () => {
  const p = witness("P");
  for (const [role, b, h] of [
    ["areas", p, p],
    // (a name every object inherits is no role and no kind)
    ...["constructor", "toString", "__proto__", "hasOwnProperty"].flatMap((name) => [
      [name, p, p],
      ["set", { kind: name }, p],
      ["set", p, { kind: name }],
    ]),
    ["set", { kind: "Z" }, p],
    ["set", p, undefined],
    ["route", null, null],
  ])
    assert.equal(compareCell(role, b, h, null).verdict, "malformed");
});

// The facts' domains, each with values outside it a record could hold.
const DOMAINS = {
  stopped: [undefined, null, "work", "read-depth", "", 0],
  refusal: [null, "limit", "slice", "other"],
  place: [null, "TypeError at f (a.js)", "RangeError at g (b.js)", "", 3],
  analysed: [undefined, true, false, "yes"],
  result: [false, true, null],
};
const ALL = Object.keys(DOMAINS).reduce(
  (combos, fact) => combos.flatMap((c) => DOMAINS[fact].map((v) => ({ ...c, [fact]: v }))),
  [{}],
);
const isName = (v) => v === null || (typeof v === "string" && v.length > 0);
// The header's order, written out apart from `outcome.mjs`.
const expectedKind = (f) => {
  const inDomain =
    (f.stopped === undefined || isName(f.stopped)) &&
    [null, "limit", "slice"].includes(f.refusal) &&
    isName(f.place) &&
    [undefined, true, false].includes(f.analysed) &&
    typeof f.result === "boolean";
  if (!inDomain) return "X";
  if (f.place !== null && f.refusal !== null) return "X";
  if ((f.place !== null || f.refusal !== null) && f.result) return "X";
  if (f.analysed === false && ((f.stopped ?? null) !== null || f.refusal !== null || f.result))
    return "X";
  if (f.stopped === undefined || f.analysed === undefined) return "U";
  if (f.place !== null) return "T";
  if (f.refusal === "limit") return "R";
  if (f.refusal === "slice") return "S";
  if (f.stopped !== null) return "B";
  if (f.analysed === false) return "N";
  return f.result ? "P" : "D";
};

test("outcome: every combination of facts, in and outside their domains, is observed as one kind by the header's order", () => {
  assert.equal(ALL.length, 1440);
  const seen = new Set();
  for (const f of ALL) {
    const o = observe(f);
    assert.equal(o.kind, expectedKind(f), JSON.stringify(f));
    if (IDENTITY[o.kind] === "place") assert.equal(o.place, f.place);
    if (IDENTITY[o.kind] === "stopped") assert.equal(o.stopped, f.stopped);
    seen.add(o.kind);
  }
  for (const v of [null, undefined, "facts", 3]) assert.equal(observe(v).kind, "X");
  // (every kind a tree's run can give is reached; I, G, H and F are a record's, never a run's)
  assert.deepEqual([...seen].sort(), ["B", "D", "N", "P", "R", "S", "T", "U", "X"]);
  assert.equal(observationText(observe(facts({ stopped: "work" }))), "stopped at the limit work");
  assert.equal(observationText({ kind: "Z" }), 'kind "Z"');
});

/** A package's mode: its analysis's observations and apart, its route's beside it. */
const mode = (name, [base, head, apart = null], route) => ({
  mode: name,
  base: witness(base),
  head: witness(head),
  apart,
  ...(route === undefined
    ? {}
    : {
        beside: {
          route: { base: witness(route[0]), head: witness(route[1]), apart: route[2] ?? null },
        },
      }),
});
const events = (source) => source.cells.map((c) => [c.mode, c.role, ...Object.values(shown(c))]);

test("outcome: a package's analysis and route are each compared, and every cell's event kept beside its siblings'", () => {
  // (an analysis threw alike, its completed route's plan changed; a completed control beside it)
  const threw = compareSource("analysis", [
    mode("forward", ["T", "T", "answers"], ["P", "P", "plan"]),
    mode("reversed", ["P", "P"], ["S", "S"]),
  ]);
  assert.deepEqual(events(threw), [
    ["forward", "analysis", "equal", "matched-primary-throw"],
    ["forward", "route", "differs", "plan"],
    ["reversed", "analysis", "equal"],
    ["reversed", "route", "uncompared", "matched-route-slice-refusal"],
  ]);
  assert.deepEqual([threw.base, threw.head], ["threw", "threw"]);
  // (the analysis moved and the route differs: both kept)
  assert.deepEqual(
    events(compareSource("analysis", [mode("forward", ["P", "D"], ["P", "P", "diagnostics"])])),
    [
      ["forward", "analysis", "moved", "P→D"],
      ["forward", "route", "differs", "diagnostics"],
    ],
  );
  // (no analysis on both trees, the route's diagnostics changed; a route stopped alike with its plan changed)
  const unanalysed = compareSource("analysis", [
    mode("forward", ["N", "N"], ["N", "N", "diagnostics"]),
    mode("reversed", ["P", "P"], ["B", "B", "plan"]),
  ]);
  assert.deepEqual(events(unanalysed), [
    ["forward", "analysis", "equal"],
    ["forward", "route", "differs", "diagnostics"],
    ["reversed", "analysis", "equal"],
    ["reversed", "route", "differs", "plan"],
  ]);
  assert.deepEqual([unanalysed.base, unanalysed.head], ["unanalysed", "unanalysed"]);
  // (a completed analysis beside a route from before #2796: the route is unavailable, its tree uncompared)
  const legacy = compareSource("analysis", [
    mode("forward", ["P", "P"], ["U", "U"]),
    mode("reversed", ["P", "P"], ["P", "P"]),
  ]);
  assert.deepEqual(events(legacy).slice(0, 2), [
    ["forward", "analysis", "equal"],
    ["forward", "route", "uncompared"],
  ]);
  assert.deepEqual([legacy.base, legacy.head], ["uncompared", "uncompared"]);
  // (a throw in one mode cancels no other mode's difference or move)
  assert.deepEqual(
    events(
      compareSource("set", [
        mode("forward", ["T", "T"]),
        mode("reversed", ["P", "P", "plan"]),
        mode("forward, unshared", ["P", "N"]),
      ]),
    ),
    [
      ["forward", "set", "equal", "matched-primary-throw"],
      ["reversed", "set", "differs", "plan"],
      ["forward, unshared", "set", "moved", "P→N"],
    ],
  );
});

test("outcome: a source's class on each tree is the first of its modes' by the order incomplete, uncompared, threw, limit, slice, no analysis, completed", () => {
  const classes = (pairs, route) =>
    compareSource(
      route === undefined ? "set" : "analysis",
      pairs.map(([b, h], at) => mode(`m${at}`, [b, h], route?.[at])),
    );
  const cases = [
    [
      [
        ["P", "P"],
        ["T", "P"],
      ],
      undefined,
      ["threw", "completed"],
    ],
    [
      [
        ["P", "S"],
        ["N", "P"],
      ],
      undefined,
      ["unanalysed", "slice"],
    ],
    [
      [
        ["B", "S"],
        ["R", "D"],
      ],
      undefined,
      ["limit", "slice"],
    ],
    [
      [
        ["B", "T"],
        ["P", "R"],
      ],
      undefined,
      ["limit", "threw"],
    ],
    [[["I", "I"]], undefined, ["incomplete", "incomplete"]],
    [
      [
        ["G", "G"],
        ["T", "T"],
      ],
      undefined,
      ["uncompared", "uncompared"],
    ],
    [
      [
        ["X", "P"],
        ["T", "T"],
      ],
      undefined,
      ["uncompared", "threw"],
    ],
    [[["P", "P"]], [["X", "T"]], ["uncompared", "completed"]],
    [[["P", "P"]], [["T", "S"]], ["completed", "completed"]],
  ];
  for (const [pairs, route, want] of cases) {
    const s = classes(pairs, route);
    assert.deepEqual([s.base, s.head], want, JSON.stringify([pairs, route]));
  }
  assert.deepEqual(compareSource("set", []), { base: "uncompared", head: "uncompared", cells: [] });
  for (const c of CLASSES) assert.equal(typeof CLASS[c].name, "string");
});
