import assert from "node:assert/strict";
import test from "node:test";

import type { InterpreterEvent } from "../../../src/runtime/events.js";
import { type SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playGenerated } from "../../helpers/generated-play/generated-play.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";
import {
  directRows,
  flowRows,
  guardRows,
  jointRows,
  repairRows,
  type Row as FamilyRow,
  storeRows,
} from "../../helpers/type-core/direct-requirements.js";
import { toValue } from "../../helpers/type-core/per-call-route.js";
import { regionRows } from "../../helpers/type-core/region-family.js";
import { relayRows } from "../../helpers/type-core/relay-requirements.js";
import {
  candidate,
  insideSlice,
  runWith,
} from "../../helpers/type-core/type-core-candidate-setup.js";

// #2768, V30 "Valid code": where a function's answers per call cannot be published, the route plans with the answer
// over all calls. A parameter without a written type owes no check at its argument (ADR 0021 rule 1.5): the use that
// requires the value checks it, only where it runs. Each row's answer is V30's: a plan, and per host value the run's
// `say`s, or its failure's code at `at`, the first `at` in the first `in` of the source.

interface Failure {
  readonly code: string;
  readonly in: string;
  readonly at: string;
  /** What the run says before it stops, where a row asserts it. */
  readonly says?: readonly string[];
}

interface Row {
  readonly name: string;
  readonly source: string;
  /**
   * `"held"` where the route still refuses rather than drop a check: a literal cell's own under the transfer, which
   * cannot be placed yet (#2768 look 76911), or a returned value's whose error drops it from what callers read.
   */
  readonly runs:
    readonly (readonly [SerializableRuntimeValue, readonly string[] | Failure])[] | "held";
}

const fails = (code: string, within: string, at: string, says?: readonly string[]): Failure => ({
  code,
  in: within,
  at,
  ...(says === undefined ? {} : { says }),
});

const LOAD_VAL =
  "function loadVal(key, fallback) {\n  let ret = load key, default: null\n  return ret otherwise fallback\n}\n";

const ROWS: readonly Row[] = [
  {
    name: "a use under a flag stops no run where it does not run",
    source:
      'function f(a, go) {\n  if go {\n    let n: integer = a\n    say "${n}"\n  }\n}\nf(1, true)\nf(hostValue, false)\nexit\n',
    runs: [["s", ["1"]]],
  },
  {
    name: "a use that takes any value stops no run",
    source: 'function f(a) {\n  say "${a}"\n}\nf(1)\nf(hostValue)\nexit\n',
    runs: [["s", ["1", "s"]]],
  },
  {
    // (the publication table's sort cell, `function-places.ts`: each call sorts its own list, V30 §5)
    name: "a sort of each call's list",
    source:
      'function f(v) {\n  v.sort()\n  for item in v {\n    say "${item}"\n  }\n}\nf([2, 1])\nf(["b", "a"])\nexit\n',
    runs: [[0, ["1", "2", "a", "b"]]],
  },
  {
    // (the region family's widening group, its non-whole call live: the whole-number place checks it, V30 §12)
    name: "a live call of outside data into a whole-number place",
    source:
      'function f(p, count) {\n  let copy = p\n  say copy + copy\n  let whole: integer = count\n  say whole\n}\nf("a", 1)\nf(2, count: 2)\nf(3, count: hostValue)\nexit\n',
    runs: [
      [2, ["aa", "1", "4", "2", "6", "2"]],
      [0.5, fails("TSR058", "let whole: integer = count", "count")],
    ],
  },
  {
    name: "a count from a default of outside data (#2768 comment 56773)",
    source:
      'function f(x = hostValue) {\n  repeat x {\n    say "pass"\n  }\n}\nf()\nsay "done"\nexit\n',
    runs: [
      [2, ["pass", "pass", "done"]],
      ["a", fails("TSR043", "repeat x", "x")],
    ],
  },
  ...[
    'function f(x) {\n  say "entered"\n}\nf([1, hostValue])\nexit\n',
    'function sink(y) {\n  say "entered"\n}\nfunction f(x) {\n  sink([1, x])\n}\nf(2)\nf(hostValue)\nexit\n',
  ].map((source): Row => ({ name: `a literal cell's own check: ${source}`, source, runs: "held" })),
  // (a `return` into a result without a written type, in a function with a parameter without one, follows each call,
  // V30 §§11, 17: no check of the whole result at the return; each caller checks the value where it uses it)
  {
    name: "a caller's written place checks the result of a call of outside data",
    source:
      'function r(v) {\n  if v is string {\n    return v + "!"\n  }\n  return v\n}\nlet n: integer = r(hostValue)\nsay "${n}"\nexit\n',
    runs: [
      [3, ["3"]],
      ["a", fails("TSR058", "let n: integer = r(hostValue)", "r(hostValue)")],
    ],
  },
  {
    name: "a written result keeps its check at the return",
    source: 'function f(v): integer {\n  return v\n}\nsay "${f(hostValue)}"\nexit\n',
    runs: [
      [3, ["3"]],
      ["s", fails("TSR058", "return v", "v")],
    ],
  },
  {
    // (the importer's form: the `otherwise`'s parameter is the value a call returns)
    name: "a return's `otherwise` gives a load's value or the parameter",
    source: `${LOAD_VAL}let a = loadVal("k.a", false)\nsay "\${a}"\nsay loadVal("k.c", "x")\nexit\n`,
    runs: [[0, ["false", "x"]]],
  },
  {
    name: "a written place checks the other kind an `otherwise` returns",
    source: `${LOAD_VAL}say "\${loadVal("k.a", false)}"\nlet flag: boolean = loadVal("k.d", "x")\nsay "\${flag}"\nexit\n`,
    runs: [[0, fails("TSR058", 'let flag: boolean = loadVal("k.d", "x")', 'loadVal("k.d", "x")')]],
  },
  // (a part check of a returned literal is its cells' own, #2768 decision 76930, also through an `otherwise` (round 1,
  // 84207): `[1, "s"]` would be built unchecked)
  ...["[1, w]", "(choice otherwise [1, w])"].map((returned): Row => ({
    name: `a returned literal's cell: ${returned}`,
    source: `function r(v, w, choice) {\n  if v is boolean {\n    return [v]\n  }\n  return ${returned}\n}\nsay "\${r(true, 0, null)[0]}"\nsay "\${r(2, 3, null)[1]}"\nsay "\${r(2, "s", null)[1]}"\nexit\n`,
    runs: "held",
  })),
  {
    // (the answer over all calls types the result as text and drops the `3` its error rejects: a caller's `string`
    // place would take it unchecked)
    name: "a return whose value the answer over all calls rejects",
    source:
      'function byType(v) {\n  if v is string {\n    return "yes"\n  }\n  return 3\n}\nlet s: string = byType(true)\nsay s\nexit\n',
    runs: "held",
  },
];

test("a function's places plan with the answer over all calls, each use checking its value where it runs (#2768)", () => {
  for (const row of ROWS) {
    const result = insideSlice(() => candidate(row.source));
    if (row.runs === "held") {
      assert.equal(result, null, row.name);
      continue;
    }
    assert.notEqual(result, null, row.name);
    assert.notEqual(result!.plan, null, row.name);
    for (const [value, expected] of row.runs) {
      const ran = runWith(result!.plan!, value);
      const label = `${row.name} with ${JSON.stringify(value)}`;
      if (!("code" in expected)) {
        assert.deepEqual(ran.says, expected, label);
        continue;
      }
      const start = row.source.indexOf(expected.in) + expected.in.indexOf(expected.at);
      assert.equal(ran.failure?.replace(/:\d+$/u, ""), `${expected.code}@${start}`, label);
      if (expected.says !== undefined) assert.deepEqual(ran.says, expected.says, label);
    }
  }
});

// (the next cut's risks, page 83946) A `return` that follows each call owes no check of its whole result at the return
// (V30 §17): each caller place checks the other return's kind where it uses it. Each return form gives `"a!"` for text
// and the argument's own value otherwise; a valid call runs to its end, and a call of the other kind never runs past its
// place.
interface ReturnForm {
  readonly name: string;
  readonly defs: string;
  readonly call: (argument: string) => string;
  /** What a call gives, as the place says it; `null` where the form stops on that argument. */
  readonly gives: (argument: string) => string | null;
}

const RETURN_FORMS: readonly ReturnForm[] = [
  ["a type test", "  return v\n"],
  ["an operation", "  return v * 2\n"],
  ["an `otherwise`", "  return found otherwise v\n"],
].map(([name, tail]) => ({
  name: name!,
  defs: `function r(v) {\n  let found = hostValue\n  if v is string {\n    return v + "!"\n  }\n${tail}}\n`,
  call: (argument) => `r(${argument})`,
  gives: (argument) =>
    argument.startsWith('"')
      ? `${argument.slice(1, -1)}!`
      : name === "an operation"
        ? argument === "2"
          ? "4"
          : null
        : argument,
}));

const FORMS: readonly ReturnForm[] = [
  ...RETURN_FORMS,
  {
    name: "a relay",
    defs: `${RETURN_FORMS[0]!.defs}function relay(v) {\n  return r(v)\n}\n`,
    call: (argument) => `relay(${argument})`,
    gives: RETURN_FORMS[0]!.gives,
  },
  {
    name: "a recursive call",
    defs: 'function r(v, depth) {\n  if depth > 0 {\n    return r(v, depth - 1)\n  }\n  if v is string {\n    return v + "!"\n  }\n  return v\n}\n',
    call: (argument) => `r(${argument}, 1)`,
    gives: RETURN_FORMS[0]!.gives,
  },
];

interface CallerPlace {
  readonly name: string;
  /** The place, `CALL` its call; it says the value it took, or `yes`. */
  readonly place: string;
  readonly valid: string;
  readonly other: string;
  readonly says: (value: string) => string;
  /** The other kind is one the place takes too: an interpolation shows either. */
  readonly takesBoth?: true;
}

const PLACES: readonly CallerPlace[] = [
  ["a written place", 'let n: integer = CALL\nsay "${n}"'],
  ["a decided `let`", 'let n = 0\nn = CALL\nsay "${n}"'],
  ["an element", 'let xs = [0]\nxs[0] = CALL\nsay "${xs[0]}"'],
  ["a written parameter's argument", 'function take(n: integer) {\n  say "${n}"\n}\ntake(CALL)'],
].map(([name, place]): CallerPlace => ({
  name: name!,
  place: place!,
  valid: "2",
  other: '"a"',
  says: (v) => v,
}));

const ALL_PLACES: readonly CallerPlace[] = [
  ...PLACES,
  {
    name: "an operator",
    place: 'say "${CALL - 1}"',
    valid: "2",
    other: '"a"',
    says: (v) => String(Number(v) - 1),
  },
  {
    name: "a member",
    place: 'say "${CALL.length}"',
    valid: '"a"',
    other: "2",
    says: (v) => String(v.length),
  },
  {
    name: "an interpolation",
    place: 'say "${CALL}"',
    valid: "2",
    other: '"a"',
    says: (v) => v,
    takesBoth: true,
  },
  {
    name: "a condition",
    place: 'if CALL {\n  say "yes"\n}',
    valid: "true",
    other: '"a"',
    says: () => "yes",
  },
];

test("each caller place checks the other kind of a return that follows each call where it uses it (#2768)", () => {
  let played = 0;
  for (const form of FORMS)
    for (const at of ALL_PLACES) {
      // (the anchor's call first, then the place, which starts where the anchor's line ends)
      const prefix = (anchor: string): string => `${form.defs}say "\${${form.call(anchor)}}"\n`;
      const program = (argument: string, anchor: string): string =>
        `${prefix(anchor)}${at.place.replace("CALL", form.call(argument))}\nexit\n`;
      const given = form.gives(at.valid);
      const other = form.gives(at.other);
      if (given === null || other === null) continue;
      played++;
      const valid = program(at.valid, at.other);
      const planned = insideSlice(() => candidate(valid));
      assert.notEqual(planned?.plan ?? null, null, `${form.name} × ${at.name}`);
      assert.deepEqual(
        runWith(planned!.plan!, null).says,
        [other, at.says(given)],
        `${form.name} × ${at.name}`,
      );
      const source = program(at.other, at.valid);
      const placeStart = prefix(at.valid).length;
      const name = `${form.name} × ${at.name}, the other kind`;
      const result = insideSlice(() => candidate(source));
      assert.notEqual(result, null, name);
      // (the place's consumer of the call: a span that holds the call and starts within the place)
      const call = form.call(at.other);
      const callStart = source.indexOf(call, placeStart);
      const atConsumer = (start: number, end: number): boolean =>
        start >= placeStart && start <= callStart && end >= callStart + call.length;
      if (result!.plan === null) {
        // (V30's compile error, which a later checker gives: at the place)
        assert.ok(
          result!.diagnostics.some(
            (d) => d.severity === "error" && atConsumer(d.span.start.offset, d.span.end.offset),
          ),
          name,
        );
        continue;
      }
      const ran = runWith(result!.plan!, null);
      if (at.takesBoth === true) assert.deepEqual(ran.says, [given, at.says(other)], name);
      else {
        assert.deepEqual(ran.says, [given], `${name}: ${ran.failure}`);
        const [, start, end] = /@(\d+):(\d+)/u.exec(ran.failure ?? "") ?? [];
        assert.ok(atConsumer(Number(start ?? -1), Number(end ?? -1)), `${name}: ${ran.failure}`);
      }
    }
  // (each pair both ways, but an operation's under a condition: `true * 2` stops inside the function; a row plays a
  // comparison's)
  assert.equal(played, FORMS.length * ALL_PLACES.length - 1);
});

// (risk 1 of the page, 76839: a use that would rely on the check the transfer no longer makes) Each use of a parameter
// without a written type, crossed with each way outside data arrives there: a valid value runs as V30 says; a value of a
// kind the use does not take stops at that use, after the call before it ran.
interface Use {
  readonly name: string;
  readonly prefix: string;
  readonly body: string;
  readonly valid: SerializableRuntimeValue;
  readonly ok: SerializableRuntimeValue;
  readonly bad: SerializableRuntimeValue;
  readonly says: (value: SerializableRuntimeValue) => readonly string[];
  /** The use's text, which the failure starts inside; where `code` pins it, a store's, at its stored value after `= `. */
  readonly at: string;
  readonly code?: string;
}

const line = (value: SerializableRuntimeValue): readonly string[] => [String(value)];

const USES: readonly Use[] = [
  {
    name: "a written local",
    prefix: "",
    body: 'let n: integer = v\n  say "${n}"',
    valid: 1,
    ok: 3,
    bad: "s",
    says: line,
    at: "integer = v",
    code: "TSR058",
  },
  {
    name: "a local an earlier value decided",
    prefix: "",
    body: 'let y = 1\n  y = v\n  say "${y}"',
    valid: 2,
    ok: 3,
    bad: "s",
    says: line,
    at: "y = v",
    code: "TSR058",
  },
  {
    name: "a copy into a written local",
    prefix: "",
    body: 'let b = v\n  let n: integer = b\n  say "${n}"',
    valid: 1,
    ok: 3,
    bad: "s",
    says: line,
    at: "integer = b",
    code: "TSR058",
  },
  {
    name: "a property into a written local",
    prefix: "",
    body: 'let o = {n: v}\n  let n: integer = o.n\n  say "${n}"',
    valid: 1,
    ok: 3,
    bad: "s",
    says: line,
    at: "integer = o.n",
    code: "TSR058",
  },
  {
    name: "a written parameter",
    prefix: 'function w(x: integer) {\n  say "${x}"\n}\n',
    body: "w(v)",
    valid: 1,
    ok: 3,
    bad: "s",
    says: line,
    at: "w(v)",
  },
  {
    name: "a count",
    prefix: "",
    body: 'repeat v {\n    say "r"\n  }',
    valid: 1,
    ok: 2,
    bad: "s",
    says: (n) => (typeof n === "number" ? Array<string>(n).fill("r") : []),
    at: "repeat v",
  },
  {
    name: "an operator",
    prefix: "",
    body: 'let r: integer = v + 1\n  say "${r}"',
    valid: 1,
    ok: 3,
    bad: "s",
    says: (n) => (typeof n === "number" ? [String(n + 1)] : []),
    at: "v + 1",
  },
  {
    name: "a member",
    prefix: "",
    body: 'let r: integer = v.length\n  say "${r}"',
    valid: "ab",
    ok: "abc",
    bad: 5,
    says: (t) => (typeof t === "string" ? [String(t.length)] : []),
    at: "v.length",
  },
  {
    name: "a condition",
    prefix: "",
    body: 'if v {\n    say "y"\n  }',
    valid: true,
    ok: false,
    bad: "s",
    says: (c) => (c === true ? ["y"] : []),
    at: "if v",
  },
  {
    name: "a list index",
    prefix: "",
    body: 'let xs = [10, 20]\n  say "${xs[v]}"',
    valid: 0,
    ok: 1,
    bad: "s",
    says: (i) => (typeof i === "number" ? [String([10, 20][i])] : []),
    at: "xs[v]",
  },
  {
    name: "${…}",
    prefix: "",
    body: 'say "${v}"',
    valid: 1,
    ok: "s",
    bad: { kind: "dict", entries: [{ key: "k", value: 1 }] },
    says: line,
    at: "${v}",
  },
];

const literal = (value: SerializableRuntimeValue): string =>
  typeof value === "string" ? JSON.stringify(value) : String(value);

const ARRIVALS: readonly {
  readonly name: string;
  readonly head: string;
  readonly extra: string;
  readonly calls: (valid: string) => string;
}[] = [
  {
    name: "an argument",
    head: "function f(v) {",
    extra: "",
    calls: (v) => `f(${v})\nf(hostValue)`,
  },
  {
    name: "a default",
    head: "function f(v = hostValue) {",
    extra: "",
    calls: (v) => `f(${v})\nf()`,
  },
  {
    name: "a relay",
    head: "function f(v) {",
    extra: "function relay(p) {\n  f(p)\n}\n",
    calls: (v) => `relay(${v})\nrelay(hostValue)`,
  },
  {
    name: "a returned value of outside data",
    head: "function f(v) {",
    extra: "function src(k) {\n  return hostValue\n}\n",
    calls: (v) => `f(${v})\nf(src(0))`,
  },
];

test("each use of a parameter without a written type checks outside data where it runs, however it arrives (#2768)", () => {
  let played = 0;
  for (const arrival of ARRIVALS)
    for (const use of USES) {
      const source = `${use.prefix}${arrival.extra}${arrival.head}\n  ${use.body}\n}\n${arrival.calls(literal(use.valid))}\nexit\n`;
      const name = `${arrival.name} × ${use.name}`;
      const result = insideSlice(() => candidate(source));
      assert.notEqual(result?.plan ?? null, null, name);
      assert.deepEqual(
        runWith(result!.plan!, use.ok).says,
        [...use.says(use.valid), ...use.says(use.ok)],
        name,
      );
      const bad = runWith(result!.plan!, use.bad);
      assert.deepEqual(bad.says, use.says(use.valid), `${name}, a wrong kind`);
      const start = Number(/@(\d+)/u.exec(bad.failure ?? "")?.[1] ?? -1);
      const at = source.indexOf(use.at, source.indexOf(arrival.head));
      assert.ok(at >= 0 && start >= at && start < at + use.at.length, `${name}: ${bad.failure}`);
      if (use.code !== undefined)
        assert.equal(
          bad.failure?.replace(/:\d+$/u, ""),
          `${use.code}@${at + use.at.indexOf("= ") + 2}`,
          name,
        );
      played++;
    }
  assert.equal(played, ARRIVALS.length * USES.length);
});

// (risk 2: an error over all calls that a call does not deserve) Calls of different kinds, each valid by V30: a plan.
test("calls of different kinds, each valid, get no compile error over all calls (#2768)", () => {
  for (const source of [
    'function f(v) {\n  let xs = [v, v]\n  say "${xs}"\n}\nf(1)\nf("x")\nexit\n',
    'function f(a, b) {\n  if a < b {\n    say "lt"\n  }\n}\nf(1, 2)\nf("a", "b")\nexit\n',
    'function f(a, b) {\n  let xs = [a] + [b]\n  say "${xs}"\n}\nf(1, 2)\nf("x", "y")\nexit\n',
    'function f(a, b) {\n  let s = a + b\n  say "done"\n}\nf(1, 2)\nf("x", "y")\nexit\n',
    'function f(a) {\n  let d = dict{ k: a, j: a }\n  let x = d.get("k", default: a)\n  say "done"\n}\nf(1)\nf("x")\nexit\n',
    'function f(a, b) {\n  let y = a\n  y = b\n  say "${y}"\n}\nf(1, 2)\nf("x", "y")\nexit\n',
    'function f(v) {\n  let n = v.length\n  say "done"\n}\nf("ab")\nf([1, 2])\nexit\n',
  ]) {
    const result = insideSlice(() => candidate(source));
    assert.notEqual(result?.plan ?? null, null, source);
  }
  // (a type test of the parameter chooses each call's return, V30 §17: no error, whether held or planned)
  const chosen =
    'function byType(v) {\n  if v is string {\n    return "yes"\n  }\n  return 3\n}\nlet word: string = byType("abc")\nlet count: integer = byType(true)\nsay "${word}"\nsay "${count}"\nexit\n';
  const result = insideSlice(() => candidate(chosen));
  assert.ok(
    result === null || result.plan !== null,
    String(result?.diagnostics.map((d) => d.code)),
  );
});

// (ruling 76851: one warning) Outside data passed to a parameter without a written type gets TSV078 at the argument,
// beside a use's own warning that does not name its call; where uses' warnings name that call, they alone, each with
// the record at its own site. Each warning as its code, its text, the calls it names and its record.
test("outside data passed to an untyped parameter gets one warning (#2768)", () => {
  const typed = 'function f(a) {\n  let n: integer = a\n  say "${n}"\n}\n';
  for (const [name, source, expected] of [
    [
      "a use that names no call",
      'function f(a) {\n  say "${a}"\n}\nf(1)\nf(hostValue)\nexit\n',
      ["TSV042 a - -", "TSV078 hostValue - creator can act"],
    ],
    [
      "a typed use that names the call",
      `${typed}f(1)\nf(hostValue)\nexit\n`,
      ["TSV041 a line 6 creator can act"],
    ],
    [
      "a wrapped typed use",
      'function f(a) {\n  let n: integer = (a)\n  say "${n}"\n}\nf(1)\nf(hostValue)\nexit\n',
      ["TSV041 (a) line 6 creator can act"],
    ],
    [
      "two uses naming one call",
      'function f(a) {\n  let n: integer = a\n  repeat a {\n    say "${n}"\n  }\n}\nf(1)\nf(hostValue)\nexit\n',
      ["TSV041 a line 8 creator can act", "TSV011 a line 8 creator can act"],
    ],
    [
      "a positional relay",
      `${typed}function relay(p) {\n  f(p)\n}\nrelay(1)\nrelay(hostValue)\nexit\n`,
      ["TSV041 a line 6 -", "TSV078 hostValue - creator can act"],
    ],
    [
      "a named relay",
      `${typed}function relay(p) {\n  f(a: p)\n}\nrelay(p: 1)\nrelay(p: hostValue)\nexit\n`,
      ["TSV041 a line 6 -", "TSV078 hostValue - creator can act"],
    ],
    // (the naming warning in code that never runs is not shown, so it names nothing; its live twin does)
    [
      "a naming use that never runs",
      'function f(a) {\n  if false {\n    let n: integer = a\n  }\n  say "${a}"\n}\nf(1)\nf(hostValue)\nexit\n',
      ["TSV042 a - -", "TSV078 hostValue - creator can act"],
    ],
    [
      "a naming use that runs",
      'function f(a) {\n  if true {\n    let n: integer = a\n  }\n  say "${a}"\n}\nf(1)\nf(hostValue)\nexit\n',
      ["TSV041 a line 8 creator can act", "TSV042 a - -"],
    ],
  ] as const) {
    const result = insideSlice(() => candidate(source));
    assert.notEqual(result?.plan ?? null, null, name);
    const warnings = result!.diagnostics
      .filter((d) => d.severity === "warning" && d.code !== "TSV065")
      .map((d) => {
        const calls = / The calls on (.+) are checked here when the script runs\.$/u.exec(
          d.message,
        );
        const text = source.slice(d.span.start.offset, d.span.end.offset);
        return `${d.code} ${text} ${calls?.[1] ?? "-"} ${d.runCheck?.kind ?? "-"}`;
      });
    assert.deepEqual(warnings, expected, name);
  }
});

// (ruling 80707 on #5817) Per-call groups planning with the answer over all calls: a valid row plays to its end, an
// error row its fitting call, then stops at the bad call's use (`code@offset`, `code@file:offset`); `widening`'s error
// rows call after `exit` and end, its live call stops in `ROWS`. Each row's first host value; families hold the rest.
// A receiving group's error row is `null`: its call's environment gives the compile error (#2768 step 3a).
const GROUP_PLAYS: readonly (readonly [
  family: "direct" | "relays" | "region",
  valid: string,
  validSays: readonly string[],
  invalid: string | null,
  invalidSays: readonly string[],
  fault: string | null,
])[] = [
  [
    "direct",
    "condition/alone/positional/default-none/fit/fit/live",
    ["in", "y", "in", "y"],
    "condition/alone/positional/default-none/fit/bad/live",
    ["in", "y", "in"],
    "TSR026@32",
  ],
  [
    "direct",
    "count/alone/positional/default-none/fit/fit/live",
    ["in", "y", "y", "in", "y", "y"],
    "count/alone/positional/default-none/fit/bad/live",
    ["in", "y", "y", "in"],
    "TSR043@36",
  ],
  [
    "direct",
    "subtract/alone/positional/default-none/fit/fit/live",
    ["in", "2", "in", "2"],
    "subtract/alone/positional/default-none/fit/bad/live",
    ["in", "2", "in"],
    "TSR027@33",
  ],
  [
    "direct",
    "written-local/alone/positional/default-none/fit/fit/live",
    ["in", "3", "in", "3"],
    "written-local/alone/positional/default-none/fit/bad/live",
    ["in", "3", "in"],
    "TSR058@46",
  ],
  [
    "direct",
    "written-result/alone/positional/default-none/fit/fit/live",
    ["in", "3", "in", "3"],
    "written-result/alone/positional/default-none/fit/bad/live",
    ["in", "3", "in"],
    "TSR058@45",
  ],
  [
    "direct",
    "joint/+/1,1/2,3/live",
    ["in", "2", "in", "5"],
    'joint/+/1,1/1,"y"/live',
    ["in", "2", "in"],
    "TSR009@36",
  ],
  [
    "direct",
    "guard/type test/3/3/live",
    ["in", "2", "in", "2"],
    "guard/type test else/3/null/live",
    ["in", "2", "in"],
    "TSR027@75",
  ],
  [
    "direct",
    "stores/operator/assignment, same kind/before the use",
    ["4"],
    "stores/count/compound, non-whole/after the use in a two-round repeat",
    ["r", "r"],
    "TSR043@40",
  ],
  ["direct", "peer/+/right/integer", ["1"], "actual/literal non-whole", ["r", "r"], "TSR043@25"],
  [
    "direct",
    "flow/inside/if-else type test",
    ["2", "x!"],
    "flow/answered/unconditional",
    ["2"],
    "TSR027@25",
  ],
  [
    "relays",
    "condition/one/positional/default-none/fit/fit/live",
    ["in", "y", "in", "y"],
    "condition/one/positional/default-none/fit/bad/live",
    ["in", "y", "in"],
    "TSR026@32",
  ],
  [
    "relays",
    "count/one/positional/default-none/fit/fit/live",
    ["in", "y", "y", "in", "y", "y"],
    "count/one/positional/default-none/fit/bad/live",
    ["in", "y", "y", "in"],
    "TSR043@36",
  ],
  [
    "relays",
    "subtract/one/positional/default-none/fit/fit/live",
    ["in", "2", "in", "2"],
    "subtract/one/positional/default-none/fit/bad/live",
    ["in", "2", "in"],
    "TSR027@33",
  ],
  [
    "relays",
    "written-local/one/positional/default-none/fit/fit/live",
    ["in", "3", "in", "3"],
    "written-local/one/positional/default-none/fit/bad/live",
    ["in", "3", "in"],
    "TSR058@46",
  ],
  [
    "relays",
    "written-result/one/positional/default-none/fit/fit/live",
    ["in", "3", "in", "3"],
    "written-result/one/positional/default-none/fit/bad/live",
    ["in", "3", "in"],
    "TSR058@45",
  ],
  [
    "relays",
    "written-argument/one/positional/default-none/fit/fit/live",
    ["in", "3", "in", "3"],
    "written-argument/one/positional/default-none/fit/bad/live",
    ["in", "3", "in"],
    "TSR058@66",
  ],
  [
    "region",
    "statements, positional, integer then text",
    ["6", "xx"],
    "statements, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "a say's value, positional, integer then text",
    ["6", "xx", "2", "done"],
    "a say's value, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "a button's label, positional, integer then text",
    ["6", "xx"],
    "a button's label, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "an ask's prompt, positional, integer then text",
    ["6", "xx", "q 2"],
    "an ask's prompt, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "list, positional, integer then text",
    ["6", "xx", "done"],
    "list, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "dict values, positional, integer then text",
    ["6", "xx", "done"],
    "dict values, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "object fields, positional, integer then text",
    ["6", "xx", "done"],
    "object fields, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "operands, positional, integer then text",
    ["6", "xx", "done"],
    "operands, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "interpolation, positional, integer then text",
    ["6", "xx", "done"],
    "interpolation, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "another call's arguments, positional, integer then text",
    ["6", "xx", "2"],
    "another call's arguments, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "branch, positional, integer then text",
    ["6", "xx", "done"],
    "branch, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "another function's default, positional, integer then text",
    ["6", "xx", "2"],
    "another function's default, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "a loop's head, positional, integer then text",
    ["6", "xx", "body", "body"],
    "a loop's head, positional, text then boolean",
    ["xx"],
    "TSR027@47",
  ],
  [
    "region",
    "a written slot before",
    ["6", "1", "xx", "2"],
    "an explicit null",
    ["6"],
    "TSR027@42",
  ],
  [
    "region",
    "a live non-whole call",
    ["6", "xx", "1"],
    "a non-whole call after exit, into a whole-number place",
    ["aa", "1", "4", "2"],
    null,
  ],
  [
    "region",
    "a computed actual at the root",
    ["6", "xxx"],
    "an invocation whose vector errs",
    ["6", "5"],
    "TSR009@31",
  ],
  [
    "region",
    "a statement call, integer then other integer",
    ["6", "n", "8", "n"],
    "a statement call, text then boolean",
    ["xx", "n"],
    "TSR027@66",
  ],
  [
    "region",
    "a callee's result, integer then other integer",
    ["2", "6", "2", "8"],
    "a callee's result, text then boolean",
    ["2", "xx", "2"],
    "TSR027@78",
  ],
  [
    "region",
    "a forwarded formal's result, integer then other integer",
    ["6", "8"],
    "a forwarded formal's result, text then boolean",
    ["xx"],
    "TSR027@29",
  ],
  [
    "region",
    "a forwarded formal said, integer then other integer",
    ["6", "8"],
    "a forwarded formal said, text then boolean",
    ["xx"],
    "TSR027@25",
  ],
  [
    "region",
    "two levels, integer then other integer",
    ["6", "8"],
    "two levels, text then boolean",
    ["xx"],
    "TSR027@29",
  ],
  [
    "region",
    "a callee's written local, integer then other integer",
    ["1", "6", "1", "8"],
    "a callee's written local, text then boolean",
    ["1", "xx", "1"],
    "TSR027@82",
  ],
  [
    "region",
    "two callees, integer then other integer",
    ["n", "6", "n", "8"],
    "two callees, text then boolean",
    ["n", "xx", "n"],
    "TSR027@29",
  ],
  [
    "region",
    "another file, integer then other integer",
    ["6", "8"],
    "another file, text then boolean",
    ["xx"],
    "TSR027@library.tease:36",
  ],
  ["region", "receiving: a written let, text", ["ab", "3"], null, [], null],
  ["region", "receiving: an assignment, text", ["ab", "3"], null, [], null],
  ["region", "receiving: a written argument, text", ["ab", "3"], null, [], null],
  ["region", "receiving: an operand, text", ["abc", "3"], null, [], null],
  ["region", "receiving: an unwritten argument, text", ["abc", "3"], null, [], null],
  [
    "region",
    "receiving: a callee also called at the top",
    ["6", "5", "xx", "5", "ss"],
    "receiving: demanded vectors no one formal tells apart",
    ["3"],
    "TSR009@31",
  ],
];

test("each per-call group that now plans runs a valid row to its end and a V30 error row to its fault at the use", async () => {
  const rows = new Map<string, FamilyRow>([
    ...[directRows, jointRows, guardRows, storeRows, repairRows, flowRows].flatMap((rows) =>
      rows().map((row) => [`direct ${row.name}`, row] as const),
    ),
    ...relayRows().map((row) => [`relays ${row.name}`, row] as const),
    ...regionRows().map(({ row }) => [`region ${row.name}`, row] as const),
  ]);
  const play = async (family: string, name: string) => {
    const row = rows.get(`${family} ${name}`);
    assert.ok(row !== undefined, name);
    const { plan } = publishedRoute(row.files, ["hostValue"]);
    assert.ok(plan !== null && plan !== "outside", name);
    const events: InterpreterEvent[] = [];
    const { ended } = await playGenerated({
      plan,
      fresh: { seed: 7, globals: { hostValue: toValue(row.hosts[0]!) } },
      events,
    });
    const fault = events.find((event) => event.kind === "runtimeFailure");
    return [
      events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      ended,
      fault?.kind === "runtimeFailure"
        ? `${fault.code}@${fault.path === "main.tease" ? "" : `${fault.path}:`}${fault.span.start.offset}`
        : null,
    ];
  };
  for (const [family, valid, validSays, invalid, invalidSays, fault] of GROUP_PLAYS) {
    assert.deepEqual(await play(family, valid), [validSays, "halted", null], valid);
    if (invalid === null) continue;
    assert.deepEqual(
      await play(family, invalid),
      [invalidSays, fault === null ? "halted" : "failed", fault],
      invalid,
    );
  }
});
