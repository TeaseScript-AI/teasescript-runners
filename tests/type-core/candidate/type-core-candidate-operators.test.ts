// Host operands on the left and typed reads on the right of each operator, and each unary and compound one (#2488, #2688).
// The independent evaluator gets the written destinations directly from the examples.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import { syntaxOf, type DerivedStore } from "../../helpers/type-core/derived/type-core-derived.js";
import { evaluateProject } from "../../helpers/type-core/derived/derived-transfers.js";
import { DOMAIN } from "../../helpers/type-core/row-guard-records.js";
import { OPTIONS } from "../../helpers/type-core/type-core-candidate-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const ARITHMETIC = ["+", "-", "*", "/", "%"] as const;
const COMPARISONS = ["<", "<=", ">", ">=", "==", "!="] as const;

/** The host values of the runs: the domain's, a zero divisor, a list, and a number at the largest safe whole number. */
const HOSTS: readonly SerializableRuntimeValue[] = [
  ...DOMAIN,
  0,
  { kind: "list", items: [2] },
  Number.MAX_SAFE_INTEGER,
];

/**
 * Each operand position of each operator, with the host global there and with a read of a typed place, and each
 * operation's value stored, said or tested: every one of them the route publishes.
 */
const SOURCES: readonly string[] = [
  ...[...ARITHMETIC, ...COMPARISONS].flatMap((operator) => [
    `let x = hostValue ${operator} 2\nsay "x"`,
    `let a: number = hostValue\nlet x = 3 ${operator} a\nsay "x"`,
  ]),
  'let t: string = hostValue\nlet u = t + "b"\nsay u',
  "let x: integer = hostValue * 2 - 1",
  "let x: number = (hostValue + 1) / 2",
  'let b = hostValue < 3\nif b {\n  say "small"\n}',
  'let a: integer = hostValue\nif a > 1 {\n  say "big"\n} else {\n  say "small"\n}',
  "let x = -hostValue",
  "let x = +hostValue",
  "let x: integer = -hostValue",
  "let a: number = hostValue\nlet x = -a",
  "let b = not hostValue",
  "let a: boolean = hostValue\nlet b = not a",
  'if hostValue {\n  say "y"\n} else {\n  say "n"\n}',
  'if not (hostValue == 2) {\n  say "not two"\n}',
  // `and` and `or`: a right side that would fail is skipped where the left decides
  "let b = hostValue == null or hostValue > 1",
  "let b = hostValue != null and hostValue > 1",
  'let b = hostValue is integer and hostValue * 2 > 3\nsay "x"',
  'if hostValue == 2 or hostValue == "text" {\n  say "known"\n}',
  "let a: boolean = hostValue\nlet b = a and not a\nlet c = a or b",
  "let b = false and hostValue\nlet c = true or hostValue",
  "let n: integer? = hostValue\nlet b = n != null and n > 1",
  // compound stores, `+=` and `-=`, into a variable and a property
  "let x: number = 1\nx -= hostValue\nsay x",
  "let xs = [1]\nxs += hostValue",
  "let o = {a: 0.5}\no.a += hostValue\nsay o.a",
];

// Only the typed lets and the three compound assignments in SOURCES restrict their results.
// A compound assignment checks its operator's result against the receiver.
function expectedStores(source: string): DerivedStore[] {
  const stores: DerivedStore[] = [];
  for (const match of source.matchAll(
    /^let (\w+): (integer\??|string|number|boolean) = (.+)$/gmu,
  )) {
    const [line, target, written, value] = match;
    const end = match.index + line.length;
    const kinds = written === "integer?" ? ["integer", "null"] : [written!];
    stores.push({
      target: target!,
      so: match.index,
      eo: end,
      valueSo: end - value!.length,
      valueEo: end,
      type: { kind: "kinds", kinds },
    });
  }
  for (const match of source.matchAll(/^(x|xs|o\.a) [+-]= hostValue$/gmu)) {
    const target = match[1]!;
    const end = match.index + match[0].length;
    stores.push({
      target,
      so: match.index,
      eo: end,
      valueSo: end - "hostValue".length,
      valueEo: end,
      type:
        target === "xs"
          ? { kind: "list", element: { kind: "kinds", kinds: ["integer"] } }
          : { kind: "kinds", kinds: ["number"] },
    });
  }
  return stores;
}

test("each operand of each operator plays as predicted from the written destinations", () => {
  const failures: string[] = [];
  const failed = new Set<string>();
  for (const body of SOURCES) {
    const files = [{ path: "main.tease", source: `${body}\nexit\n` }];
    const project = files.map(({ path, source }) => ({
      path,
      syntax: syntaxOf(source),
      stores: expectedStores(source),
    }));
    for (const mode of HELD_MODES) {
      const where = `${body} [${mode.name}]`;
      const route = mode.run(() => compileProject(files, OPTIONS));
      if (route.plan === null) {
        failures.push(`${where}: no plan`);
        continue;
      }
      for (const hostValue of HOSTS) {
        const ran = runGlobals(route.plan, { hostValue });
        const label = `${where} with ${JSON.stringify(hostValue)}`;
        const derived = evaluateProject(project, { hostValue }).run;
        if (JSON.stringify(ran) !== JSON.stringify(derived))
          failures.push(
            `${label}: route ${JSON.stringify(ran)}, derived ${JSON.stringify(derived)}`,
          );
        if (ran.failure !== null) failed.add(ran.failure.split("@")[0]!);
      }
    }
  }
  assert.deepEqual(failures, []);
  // (the family reaches each of the operators' own failures and a typed place's check)
  assert.deepEqual([...failed].sort(), ["TSR009", "TSR026", "TSR027", "TSR036", "TSR058"]);
});

test("a typed place stores no operation none of whose possible types fits it: ADR 0021 rule 1.7's error", () => {
  // (`x / 4` of an unknown `x` may be a number, a duration, a calendar duration or an angle, none an integer)
  const files = [{ path: "main.tease", source: "let n: integer = hostValue / 2\nexit\n" }];
  for (const mode of HELD_MODES) {
    const route = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
    assert.equal(route.plan, null, mode.name);
    assert.deepEqual(
      route.diagnostics.filter((d) => d.severity === "error").map(({ code }) => code),
      ["TSV041"],
      mode.name,
    );
  }
});

test("an operation on host data that may not fit a place a store of the program decides is checked at the store", () => {
  // (each may give a `number` to an `integer` place: the place stays `integer` and the store owes its check, ADR 0021
  // rules 1.1 and 1.7, admission's rule since #2727: a whole number runs, a fraction stops at the store, a text at the
  // operator)
  const rows: readonly (readonly [source: string, fraction: string, text: string])[] = [
    ["let n = 1\nn = n - hostValue\nsay n", "TSR058 «n - hostValue»", "TSR027 «hostValue»"],
    [
      "let o = {a: 1}\no.a = o.a + hostValue\nsay o.a",
      "TSR058 «o.a + hostValue»",
      "TSR009 «o.a + hostValue»",
    ],
    [
      "let n = 1\nif hostValue > 0 {\n  n = n - hostValue\n}\nsay n",
      "TSR058 «n - hostValue»",
      "TSR009 «hostValue > 0»",
    ],
    ["let n = 1\nn -= hostValue\nsay n", "TSR058 «n -= hostValue»", "TSR027 «hostValue»"],
    [
      "let o = {a: 1}\no.a += hostValue\nsay o.a",
      "TSR058 «o.a += hostValue»",
      "TSR009 «o.a += hostValue»",
    ],
    // (and where no store of the program settles another kind, or its own stores admit the operation's kinds)
    ["let n = null\nn = 1 - hostValue\nsay n", "runs", "TSR027 «hostValue»"],
  ];
  for (const [body, fraction, text] of rows) {
    const source = `${body}\nexit\n`;
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() =>
        compileProjectWithBackend([{ path: "main.tease", source }], OPTIONS, CORE_BACKEND),
      );
      assert.ok(plan !== null, `${source} [${mode.name}]`);
      const ends = [2, 2.5, "text"].map((hostValue) => {
        const { failure } = runGlobals(plan, { hostValue });
        if (failure === null) return "runs";
        const [code, start, end] = failure.split(/[@:]/u);
        return `${code} «${source.slice(Number(start), Number(end))}»`;
      });
      assert.deepEqual(ends, ["runs", fraction, text], `${source} [${mode.name}]`);
    }
  }
});

/**
 * Stores of outside data that the analysis cannot show to fit their place, which the operators reach: the route refuses
 * each by name at its stored value, R (#2727's refusal; the reach it closes is #2977), where today's checker plans.
 */
test("a store of outside data the analysis cannot show fits its place is refused by name, R (#2977)", () => {
  for (const [source, value] of [
    ['let t = "a" + hostValue\nsay t', '"a" + hostValue'],
    ["let xs = [1] + hostValue", "[1] + hostValue"],
    ['let s = "a"\ns += hostValue\nsay s', "hostValue"],
    ["let xs = [1]\nxs = [1, 1 - hostValue]\nsay xs[0]", "[1, 1 - hostValue]"],
    ["let n = 1\nlet k = n - hostValue\nn = k\nsay n", "k"],
    ["let x = 0.5\nx = x - hostValue\nsay x", "x - hostValue"],
    ['let s = "a"\ns = s + hostValue\nsay s', "s + hostValue"],
    // (a whole object stored with the operation inside it)
    ["let o = {a: 1}\no = {a: o.a - hostValue}\nsay o.a", "{a: o.a - hostValue}"],
    // (a join of a list of objects with host data)
    ["let result = [{n: 3}] + hostValue", "[{n: 3}] + hostValue"],
  ] as const) {
    const files = [{ path: "main.tease", source: `${source}\nexit\n` }];
    assert.ok(compileProject(files, OPTIONS).plan !== null, source);
    const start = files[0]!.source.lastIndexOf(value);
    for (const mode of HELD_MODES) {
      let refused: CandidateOutsideSlice | null = null;
      try {
        mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        refused = error;
      }
      assert.deepEqual(
        { what: refused?.what, site: refused?.site },
        {
          what: "a store of outside data that the analysis cannot show fits its place",
          site: { file: 0, start, end: start + value.length },
        },
        `${source} [${mode.name}]`,
      );
    }
  }
});

test("an `and` whose left side is no literal may run its right side: its operand's check is kept, with TSV043", () => {
  // P7 decides a side only by a literal. The run skips the operand the compiler checks.
  const source = "let f = false\nlet b = f and hostValue > 1\nexit\n";
  const files = [{ path: "main.tease", source }];
  const today = compileProject(files, OPTIONS);
  assert.ok(today.plan !== null);
  const expected = [["warning", "TSV043", source.indexOf("hostValue")]];
  assert.deepEqual(
    today.diagnostics.map(({ severity, code, span }) => [severity, code, span.start.offset]),
    expected,
  );
  for (const mode of HELD_MODES) {
    const route = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
    assert.ok(route.plan !== null, mode.name);
    assert.deepEqual(
      route.diagnostics.map(({ severity, code, span }) => [severity, code, span.start.offset]),
      expected,
      mode.name,
    );
    for (const hostValue of ["text"])
      assert.deepEqual(
        runGlobals(route.plan, { hostValue }),
        runGlobals(today.plan, { hostValue }),
        `${mode.name} with ${hostValue}`,
      );
  }
});

test("a join no run reaches plans: it never runs, and a join it holds that is certainly wrong is its fault, a warning while it cannot run (#6048, ADR 0021 rule 1.11)", () => {
  const repeat =
    "global function repeatList(items) {\n  let result = []\n  result += items\n  return result\n}\n";
  // (no call reaches the function: V30 §11 checks the body against what it needs, and nothing of it runs)
  for (const source of [
    `${repeat}say "start"\nexit\n`,
    'function more(opts) {\n  return [{ lbl: "Back", act: null }] + opts\n}\nsay "start"\nexit\n',
  ])
    for (const mode of HELD_MODES) {
      const { plan, diagnostics } = mode.run(() =>
        compileProjectWithBackend([{ path: "main.tease", source }], OPTIONS, CORE_BACKEND),
      );
      assert.deepEqual(diagnostics, [], `${source} [${mode.name}]`);
      assert.deepEqual(
        runGlobals(plan!, {}).said.map((said) => said.text),
        ["start"],
        `${source} [${mode.name}]`,
      );
    }
  // (ADR 0021 rule 1.4: the shared property `n` is an integer from the earlier element; rule 1.11: `mixed` cannot run)
  const conflict =
    'function mixed {\n  let c = [{ n: 3 }] + [{ n: "a" }]\n  say "${c.length}"\n}\nsay "start"\nexit\n';
  for (const mode of HELD_MODES) {
    const { plan, diagnostics } = mode.run(() =>
      compileProjectWithBackend([{ path: "main.tease", source: conflict }], OPTIONS, CORE_BACKEND),
    );
    assert.notEqual(plan, null, mode.name);
    assert.deepEqual(
      diagnostics.map((d) => [d.code, d.severity]),
      [["TSV044", "warning"]],
      mode.name,
    );
  }
});

test("a join of lists that may hold an object is refused until the core compares objects' properties there (#2924)", () => {
  // (the witnesses: a shared property of another type passes the join unchecked, #2924)
  for (const [source, join] of [
    ['let left = [{n: 3}]\nlet right = [{n: "a"}]\nlet result = left + right', "left + right"],
    [
      'let result = [{p: {q: 1}}] + ([{p: {q: "bad"}}] + [])',
      '[{p: {q: 1}}] + ([{p: {q: "bad"}}] + [])',
    ],
    ['let xs = [{n: 3}]\nlet ys = [{n: "a"}]\nxs += ys', "xs += ys"],
    ['let o = {items: [{n: 3}]}\nlet ys = [{n: "a"}]\no.items += ys', "o.items += ys"],
    ['let left = [[{n: 3}]]\nlet right = [[{n: "a"}]]\nlet result = left + right', "left + right"],
    // (an object beside anything but an unknown or empty side, in either order)
    ["let left = [{n: 3}]\nlet right = [null]\nlet result = left + right", "left + right"],
    ["let left = [{n: 3}]\nlet right = [null]\nlet result = right + left", "right + left"],
    ["let xs = [{n: 3}]\nxs += [null]", "xs += [null]"],
    ["let left = [[{n: 3}]]\nlet right = [[1]]\nlet result = right + left", "right + left"],
  ] as const) {
    const files = [{ path: "main.tease", source: `${source}\nexit\n` }];
    for (const mode of HELD_MODES) {
      let refused: CandidateOutsideSlice | null = null;
      try {
        mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        refused = error;
      }
      const start = files[0]!.source.indexOf(join);
      assert.deepEqual(
        { what: refused?.what, site: refused?.site },
        {
          what: "this join of lists of objects",
          site: { file: 0, start, end: start + join.length },
        },
        `${source} [${mode.name}]`,
      );
    }
  }
  // (an unknown side is checked where the joined list is stored, ADR 0021 rule 1.7, where today's plan lets it through:
  // a wrong object fails there and a fitting one runs on; a join without objects meets none)
  const object = (n: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "object",
    properties: [{ name: "n", value: n }],
  });
  const list = (item: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "list",
    items: [item],
  });
  for (const [source, join, wrong, fitting] of [
    ["let result = [{n: 3}] + [hostValue]", "[{n: 3}] + [hostValue]", object("a"), object(4)],
    ["let xs = [{n: 3}]\nxs += hostValue", "xs += hostValue", list(object("a")), list(object(4))],
    ["let xs = [1]\nlet result = xs + [hostValue]", "xs + [hostValue]", "a", 2],
  ] as const) {
    const files = [{ path: "main.tease", source: `${source}\nsay "after"\nexit\n` }];
    const start = files[0]!.source.indexOf(join);
    const said = [{ text: "after", at: files[0]!.source.indexOf('say "after"') }];
    for (const mode of HELD_MODES) {
      const route = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      assert.ok(route.plan !== null, `${source} [${mode.name}]`);
      assert.deepEqual(
        [
          runGlobals(route.plan, { hostValue: wrong }),
          runGlobals(route.plan, { hostValue: fitting }),
        ],
        [
          { status: "failed", failure: `TSR058@${start}:${start + join.length}`, said: [] },
          { status: "halted", failure: null, said },
        ],
        `${source} [${mode.name}]`,
      );
    }
  }
});
