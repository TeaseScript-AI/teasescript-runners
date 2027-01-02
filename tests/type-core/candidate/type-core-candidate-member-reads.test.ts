// The candidate route takes a member read that V30 gives every kind its receiver may hold (#3712): a list's and a set's
// `length`, `first`, `last` and `random()` (V30 §16), text's `length` (V30 §9), a dict's `length` (V30 §40), and a date
// or time value's field and a calendar duration's part (V30 §35, #4319). Each row states its answer before the route
// runs.

import assert from "node:assert/strict";
import test from "node:test";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import { calendarDuration, wholeDuration } from "../../../src/duration.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  inBothOrdersAs,
  insideSlice,
  sited,
} from "../../helpers/type-core/type-core-candidate-setup.js";
import { runGlobals } from "../../helpers/type-core-route.js";

const OPTIONS = { globals: ["hostValue", "hostOther"] };
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const set = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "set",
  items,
});

/** The route's answer in both orders, `null` where it refuses the program, and its forward plan. */
function route(source: string) {
  const [result, answer] = inBothOrdersAs(
    () => insideSlice(() => compileSourceWithBackend(`${source}\nexit\n`, OPTIONS, CORE_BACKEND)),
    (r) => (r === null ? null : { plan: r.plan !== null, diagnostics: sited(r) }),
  );
  return { plan: result?.plan ?? null, answer };
}

/** A run of `plan` with the host values: what it said, or `CODE@start:end` where it failed. */
function ran(
  plan: Parameters<typeof runGlobals>[0],
  globals: Record<string, SerializableRuntimeValue>,
) {
  const run = runGlobals(plan, globals);
  return run.status === "halted" ? run.said.map(({ text }) => text) : run.failure;
}

test("a member every kind of its receiver has plans and runs", () => {
  const rows: readonly [string, Record<string, SerializableRuntimeValue>, string[]][] = [
    ["let xs = [1, 2]\nsay xs.length", {}, ["2"]],
    ["let xs = [1, 2]\nsay xs.first", {}, ["1"]],
    // (code points)
    ['let s = "💡a"\nsay s.length', {}, ["2"]],
    [
      "if hostValue is dict {\nsay hostValue.length\n}",
      {
        hostValue: {
          kind: "dict",
          entries: [
            { key: "length", value: "t" },
            { key: "x", value: 1 },
          ],
        },
      },
      ["2"],
    ],
    ["if hostValue is set {\nsay hostValue.length\n}", { hostValue: set(1) }, ["1"]],
  ];
  for (const [source, globals, said] of rows) {
    const { plan } = route(source);
    assert.ok(plan !== null, source);
    assert.deepEqual(ran(plan, globals), said, source);
  }
});

test("a selection of a tested outside list or set compiles without an error, and an empty one stops at the read", () => {
  for (const kind of ["list[integer]", "set"]) {
    const source = `if hostValue is ${kind} {\nsay hostValue.first\n}`;
    const at = source.indexOf("hostValue.first");
    const { plan, answer } = route(source);
    assert.ok(answer?.plan === true, kind);
    assert.deepEqual(
      answer.diagnostics.filter((d) => d.startsWith("error")),
      [],
      kind,
    );
    const of = kind === "set" ? set : list;
    assert.deepEqual(ran(plan!, { hostValue: of(5, 7) }), ["5"], kind);
    assert.equal(
      ran(plan!, { hostValue: of() }),
      `TSR018@${at}:${at + "hostValue.first".length}`,
      kind,
    );
  }
});

test("a member its receiver lacks, a selection of a list proved empty and a member of a possibly null list do not plan", () => {
  for (const source of [
    'let s = "abc"\nsay s.first',
    "let xs = [1, 2]\nsay xs.keys",
    "let e = []\nsay e.first",
    "let xn = [1]\nif hostValue is boolean { xn = null }\nsay xn.length",
  ])
    assert.notEqual(route(source).answer?.plan, true, source);
});

test("a member one of the receiver's kinds lacks plans beside the checker's warning there and stops at the read when it runs (ruling 81957)", () => {
  // (a value of `integer` or `string`, whose `integer` has no `length`: ADR 0021 rule 1.8, checked when it runs)
  const source =
    'let d: dict[string, integer | string] = dict{ a: 1, b: "xy" }\nlet u = d["a"]\nsay u.length';
  const { plan, answer } = route(source);
  assert.ok(plan !== null, source);
  assert.deepEqual(
    answer?.diagnostics.filter((d) => d.startsWith("error")),
    [],
    source,
  );
  const at = source.indexOf("u.length");
  assert.equal(ran(plan, {}), `TSR017@${at}:${at + "u.length".length}`);
});

test("outside data stored into a place that a tested outside value's member read decided is never stored unchecked", () => {
  // (refused, a compile error, or a plan whose run stops at the store)
  for (const [read, guard] of [
    ["hostValue.length", ""],
    ["hostValue.first", ""],
    ["hostValue.length", "hostOther is string"],
    ["hostValue.first", "hostOther is integer"],
  ] as const) {
    const store = guard === "" ? "x = hostOther" : `if ${guard} {\nx = hostOther\n}`;
    const element = read.endsWith("first") && guard !== "" ? "string" : "integer";
    const source = `if hostValue is list[${element}] {\nlet x = ${read}\n${store}\nsay x\n}`;
    const { plan, answer } = route(source);
    if (answer === null || !answer.plan) continue;
    const at = source.indexOf("hostOther", source.indexOf("x = "));
    const first = element === "string" ? "ok" : 1;
    assert.equal(
      ran(plan!, { hostValue: list(first), hostOther: element === "string" ? 2 : "wrong" }),
      `TSR058@${at}:${at + "hostOther".length}`,
      source,
    );
  }
});

/** A value of each kind of V30 §35, made in source and given by the host, with each field or part it has, said. */
const TIME_VALUES: readonly {
  readonly kind: string;
  readonly literal: string;
  readonly host: SerializableRuntimeValue;
  readonly fields: Readonly<Record<string, string>>;
}[] = [
  {
    kind: "date",
    literal: 'toDate("2024-12-30")',
    host: { kind: "date", year: 2024, month: 12, day: 30 },
    // (2024-12-30 is a Monday of week 1 of 2025)
    fields: {
      year: "2024",
      month: "12",
      day: "30",
      weekday: "Monday",
      weekdayNumber: "1",
      weekNumber: "1",
      weekYear: "2025",
    },
  },
  {
    kind: "time",
    literal: 'toTime("14:30:15.250")',
    host: { kind: "time", hour: 14, minute: 30, second: 15, millisecond: 250 },
    fields: { hour: "14", minute: "30", second: "15", millisecond: "250" },
  },
  {
    kind: "datetime",
    literal: 'toDateTime("2021-01-01T18:05")',
    host: {
      kind: "datetime",
      year: 2021,
      month: 1,
      day: 1,
      hour: 18,
      minute: 5,
      second: 0,
      millisecond: 0,
    },
    // (2021-01-01 is a Friday of week 53 of 2020)
    fields: {
      year: "2021",
      month: "1",
      day: "1",
      weekday: "Friday",
      weekdayNumber: "5",
      weekNumber: "53",
      weekYear: "2020",
      hour: "18",
      minute: "5",
      second: "0",
      millisecond: "0",
    },
  },
  {
    kind: "absoluteDateTime",
    literal: 'toAbsoluteDateTime("2026-10-04T12:30:00Z")',
    host: { kind: "absoluteDateTime", epochMilliseconds: Date.UTC(2026, 9, 4, 12, 30) },
    fields: {},
  },
  { kind: "duration", literal: "90 min", host: wholeDuration(5_400_000), fields: {} },
  {
    kind: "calendarDuration",
    literal: "1 calendar year + 10 calendar days + 3 h",
    host: calendarDuration({ months: 12, days: 10, milliseconds: 10_800_000 }),
    // (a calendar year is 12 calendar months)
    fields: { months: "12", days: "10", exactOffset: "3 hours" },
  },
];

/** Each kind's value with each of its fields and parts. */
const TIME_FIELDS = TIME_VALUES.flatMap((value) =>
  Object.entries(value.fields).map(([name, said]) => ({ ...value, name, said })),
);

/** The value of `kind` in `TIME_VALUES`. */
const timeValue = (kind: string) => TIME_VALUES.find((value) => value.kind === kind)!;

test("each field and part V30 §35 gives a kind plans and says its value; another member is a compile error at the read", () => {
  assert.equal(TIME_FIELDS.length, 25);
  for (const { literal, name, said } of TIME_FIELDS) {
    const source = `let v = ${literal}\nsay "\${v.${name}}"`;
    const { plan } = route(source);
    assert.ok(plan !== null, source);
    assert.deepEqual(ran(plan, {}), [said], source);
  }
  // (one a kind, and on a date a list's selection, a method's name and an author's name)
  for (const [kind, name] of [
    ["date", "hour"],
    ["date", "first"],
    ["date", "toISO"],
    ["date", "madeUp"],
    ["time", "year"],
    ["datetime", "months"],
    ["absoluteDateTime", "hour"],
    ["duration", "minutes"],
    ["calendarDuration", "year"],
  ] as const) {
    const source = `let v = ${timeValue(kind).literal}\nsay "\${v.${name}}"`;
    const { answer } = route(source);
    assert.equal(answer?.plan, false, source);
    assert.ok(answer.diagnostics.includes(`error TSV043@${source.indexOf(`v.${name}`)}`), source);
  }
});

test("a field of an outside value is checked when the script runs: its value where the value has it, else a stop at the read", () => {
  const read = (name: string) => {
    const source = `say "\${hostValue.${name}}"`;
    const { plan } = route(source);
    assert.ok(plan !== null, source);
    return { source, plan };
  };
  for (const { kind, host, name, said } of TIME_FIELDS) {
    const { source, plan } = read(name);
    assert.deepEqual(ran(plan, { hostValue: host }), [said], `${source} with a ${kind}`);
  }
  for (const [kind, name] of [
    ["date", "hour"],
    ["date", "first"],
    ["absoluteDateTime", "year"],
    ["duration", "days"],
    ["calendarDuration", "length"],
  ] as const) {
    const { source, plan } = read(name);
    const at = source.indexOf("hostValue.");
    assert.equal(
      ran(plan, { hostValue: timeValue(kind).host }),
      `TSR017@${at}:${at + `hostValue.${name}`.length}`,
      `${source} with a ${kind}`,
    );
  }
});

test("a field's V30 type decides its place, and a tested outside value's field is checked where it is stored", () => {
  const d = 'let d = toDate("2026-10-04")\n';
  const c = "let c = 1 calendar year + 3 h\n";
  for (const source of [
    `${d}let n: integer = d.year + 1`,
    `${d}let n: number = d.day`,
    `${d}let s: string = d.weekday`,
    `${c}let e: duration = c.exactOffset`,
    "let d: date? = null\nif hostValue is date {\nd = hostValue\n}\nif d != null {\nsay d.year\n}",
  ])
    assert.ok(route(source).plan !== null, source);
  for (const [source, read] of [
    [`${d}let s: string = d.year`, "d.year"],
    [`${c}let n: integer = c.exactOffset`, "c.exactOffset"],
    ["if hostValue is date {\nlet s: string = hostValue.year\n}", "hostValue.year"],
  ] as const) {
    const { answer } = route(source);
    assert.equal(answer?.plan, false, source);
    assert.ok(answer.diagnostics.includes(`error TSV041@${source.indexOf(read)}`), source);
  }
  // (ADR 0021 rule 1.1: the field's value decides the local; a later store of another type stops there, one that fits is said)
  const date: SerializableRuntimeValue = { kind: "date", year: 2026, month: 10, day: 4 };
  const stores: readonly [
    string,
    SerializableRuntimeValue,
    string,
    SerializableRuntimeValue,
    string,
  ][] = [
    ["date", date, "year", 7, "7"],
    ["date", date, "weekday", "Monday", "Monday"],
    [
      "calendarDuration",
      calendarDuration({ months: 1, days: 0, milliseconds: 0 }),
      "exactOffset",
      wholeDuration(60_000),
      "1 minute",
    ],
  ];
  for (const [kind, host, field, fits, said] of stores) {
    const source = `if hostValue is ${kind} {\nlet y = hostValue.${field}\ny = hostOther\nsay y\n}`;
    const { plan } = route(source);
    assert.ok(plan !== null, source);
    const at = source.indexOf("hostOther", source.indexOf("y = "));
    const wrong = field === "year" ? "wrong" : 5;
    assert.equal(
      ran(plan, { hostValue: host, hostOther: wrong }),
      `TSR058@${at}:${at + "hostOther".length}`,
      source,
    );
    assert.deepEqual(ran(plan, { hostValue: host, hostOther: fits }), [said], source);
  }
  const tested = "if hostValue is list[date] {\nsay hostValue.first.hour\n}";
  assert.ok(
    route(tested).answer?.diagnostics.includes(
      `error TSV043@${tested.indexOf("hostValue.first.hour")}`,
    ),
  );
});

test("a field of a value a type test through an index, a key or a selection proved never decides a place unchecked (#4429)", () => {
  // (refused, as at the base, or a plan whose run stops at the later store: the contract does not take such a test's
  // narrowing, #4429; generated over the test's form × the projection × the field)
  const object = (name: string, value: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "object",
    properties: [{ name, value }],
  });
  const dict = (key: string, value: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "dict",
    entries: [{ key, value }],
  });
  const projections: readonly [
    string,
    string,
    (v: SerializableRuntimeValue) => SerializableRuntimeValue,
  ][] = [
    ["", "hostValue[0]", (v) => list(v)],
    ["let i = 0\n", "hostValue[i]", (v) => list(v)],
    ["", 'hostValue["at"]', (v) => dict("at", v)],
    ['let key = "at"\n', "hostValue[key]", (v) => dict("at", v)],
    ["", "hostValue[0][0]", (v) => list(list(v))],
    ["", "hostValue.at[0]", (v) => object("at", list(v))],
    ["", "hostValue[0].at", (v) => list(object("at", v))],
    ["", "hostValue.first", (v) => list(v)],
    ["", "hostValue.last", (v) => list(v)],
  ];
  const date: SerializableRuntimeValue = { kind: "date", year: 2020, month: 1, day: 1 };
  const parts = calendarDuration({ months: 1, days: 0, milliseconds: 0 });
  const fields: readonly [string, string, SerializableRuntimeValue, SerializableRuntimeValue][] = [
    ["date", "year", date, "wrong"],
    ["date", "weekday", date, 5],
    ["calendarDuration", "exactOffset", parts, 5],
  ];
  const forms: readonly ((subject: string, kind: string, body: string) => string)[] = [
    (subject, kind, body) => `if ${subject} is ${kind} {\n${body}}`,
    (subject, kind, body) =>
      `switch ${subject} {\ncase is ${kind} {\n${body}}\ndefault {\nsay 0\n}\n}`,
  ];
  const cells = new Set<string>();
  for (const [form, shape] of forms.entries())
    for (const [prelude, subject, host] of projections)
      for (const [kind, field, value, wrong] of fields) {
        const source = `${prelude}${shape(subject, kind, `let x = ${subject}.${field}\nx = hostOther\nsay x\n`)}`;
        cells.add(`${form} ${subject} ${field}`);
        const { plan, answer } = route(source);
        if (answer === null || !answer.plan) continue;
        const at = source.indexOf("hostOther", source.indexOf("x = "));
        assert.equal(
          ran(plan!, { hostValue: host(value), hostOther: wrong }),
          `TSR058@${at}:${at + "hostOther".length}`,
          source,
        );
      }
  assert.equal(cells.size, forms.length * projections.length * fields.length);
  // (such a test refuses no field of a value no test proved)
  const own = 'if hostValue[0] is string {\nsay 1\n}\nlet d = toDate("2020-01-01")\nsay d.year';
  const { plan } = route(own);
  assert.ok(plan !== null, own);
  assert.deepEqual(ran(plan, { hostValue: list("a") }), ["1", "2020"]);
});

test("a missing member of an element that may be absent plans beside the analysis's warning and stops at the read when it runs", () => {
  // (the analysis warns there, where V30 §35 and ADR 0021 rule 1.8 give an error: #4223; ruling 81957 passes the gate
  // beside that warning, and the read's run-time check stops the script; an error elsewhere keeps the plan back)
  const filled = (type: string, literal: string, read: string, body = `say ${read}`) =>
    `let xs: list[${type}] = []\nif randomInteger(1..=2) == 1 {\nxs = [${literal}]\n}\n${body}`;
  for (const [source, read] of [
    [filled("date", 'toDate("2026-10-04")', "xs.first.hour"), "xs.first.hour"],
    [
      filled("date", 'toDate("2026-10-04")', "", "if xs.length > 0 {\nsay xs.first.hour\n}"),
      "xs.first.hour",
    ],
  ] as const) {
    const { plan } = route(source);
    assert.ok(plan !== null, source);
    const at = source.indexOf(read);
    assert.equal(ran(plan, {}), `TSR017@${at}:${at + read.length}`, source);
  }
  const erred = `let d = toDate("2026-10-04")\nsay d.hour\n${filled("date", 'toDate("2026-10-04")', "xs.first.hour")}`;
  const { answer } = route(erred);
  assert.notEqual(answer?.plan, true, erred);
  assert.ok(answer?.diagnostics.includes(`error TSV043@${erred.indexOf("d.hour")}`), erred);
});

test("a duration's missing part names the unit to divide by", () => {
  const source = "let es = [6 h]\nsay es[0].minutes";
  const result = insideSlice(() =>
    compileSourceWithBackend(`${source}\nexit\n`, OPTIONS, CORE_BACKEND),
  );
  assert.match(result?.diagnostics.find((d) => d.code === "TSV043")?.message ?? "", /'1 minute'/);
});
