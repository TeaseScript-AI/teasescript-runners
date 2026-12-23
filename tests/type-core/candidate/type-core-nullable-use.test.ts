// A possibly null value used where its non-null type is required, on the candidate route (#2888): the route rule's
// error where a place's written type lets a `null` in and no check stands on some route to the use (ADR 0021 rules 1.9
// and 5.6), the warning with its check where a check stands on every route that the compiler cannot keep (rule 5.6) or
// a written parameter is used in code no run reaches (rule 1.8), and no error where a check of the value narrows it or
// a test of the same value elsewhere leaves the compiler without its proof (rule 1.10).

import assert from "node:assert/strict";
import test from "node:test";

import type { CompilationResult } from "../../../src/compiler.js";
import { DiagnosticSeverity } from "../../../src/diagnostics.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { PARKED_SENTENCE } from "../../../src/type-inference/core/check-result/parked-faults.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { candidate } from "../../helpers/type-core/type-core-candidate-setup.js";
import { answers, routed, sitedIn } from "../../helpers/type-core/one-answer.js";
import { narrowingPass } from "../../helpers/type-core/type-core-narrowing.js";

/** Where the written type lets the null in: the code before the use, the use's own indent, the calls after it. */
interface Form {
  readonly name: string;
  /** Whether the read is a parameter's (in a function's body), which rule 1.8's cases and no outside write reach. */
  readonly parameter: boolean;
  readonly before: string;
  readonly after: string;
}

const FORMS: readonly Form[] = [
  {
    name: "a host value's let",
    parameter: false,
    before: "let n: integer? = hostValue\n",
    after: "",
  },
  {
    name: "a host value's assignment",
    parameter: false,
    before: "let n: integer? = 4\nn = hostValue\n",
    after: "",
  },
  {
    name: "a host value's property",
    parameter: false,
    before: "let n: integer? = hostValue.count\n",
    after: "",
  },
  {
    name: "a parameter called narrower",
    parameter: true,
    before: "function f(n: integer?) {\n",
    after: "}\nf(4)\n",
  },
  {
    name: "a parameter with a default",
    parameter: true,
    before: "function f(n: integer? = 2) {\n",
    after: "}\nf()\n",
  },
  {
    name: "a parameter's copy",
    parameter: true,
    before: "function f(v: integer?) {\nlet n = v\n",
    after: "}\nf(4)\n",
  },
];

/** A use that takes no null: its code, the read's text in it, its code when it errs. */
const USES = [
  { name: "a repeat count", code: "repeat n {}\n", errs: "TSV011" },
  { name: "a list index", code: "let xs = [1, 2]\nsay xs[n]\n", errs: "TSV043" },
  { name: "a written store", code: "let m: integer = n\nsay m\n", errs: "TSV041" },
] as const;

/** The use's outcome: the error, a warning there (a check when it runs), or no error there with a plan. */
type Expected = "error" | "warning" | "no error";

/** What stands around the use: none, a check, a check a function in between may undo, no run, a run after `exit`. */
const STATES: readonly {
  readonly name: string;
  readonly applies: (form: Form) => boolean;
  readonly source: (form: Form, use: string) => string;
  readonly expected: Expected;
}[] = [
  {
    name: "no check",
    applies: () => true,
    source: (form, use) => `${form.before}${use}${form.after}exit\n`,
    expected: "error",
  },
  {
    name: "a check",
    applies: () => true,
    // (a host value's use still owes its check of the value's type when it runs, rule 1.7)
    source: (form, use) => `${form.before}if n != null {\n${use}}\n${form.after}exit\n`,
    expected: "no error",
  },
  {
    // (rule 5.6: a function that may store into the variable between the check and the use)
    name: "a check a call may undo",
    applies: (form) => !form.parameter,
    source: (form, use) =>
      `${form.before}function touch {\nn = null\n}\nif n != null {\ntouch()\n${use}}\n${form.after}exit\n`,
    expected: "warning",
  },
  {
    // (rule 1.8: a written parameter in code no run reaches)
    name: "an uncalled function",
    applies: (form) => form.parameter,
    source: (form, use) => `${form.before}${use}}\nexit\n`,
    expected: "warning",
  },
  {
    name: "a call only after exit",
    applies: (form) => form.parameter,
    source: (form, use) => `${form.before}${use}${form.after.replace("}\n", "}\nexit\n")}`,
    expected: "warning",
  },
];

const ROWS = FORMS.flatMap((form) =>
  USES.flatMap((use) =>
    STATES.filter((state) => state.applies(form)).map((state) => ({
      name: `${form.name} / ${use.name} / ${state.name}`,
      source: state.source(form, use.code),
      code: use.errs,
      expected: state.expected,
    })),
  ),
);

/** The diagnostics at the read whose text is `n` in the use. */
function atUse(result: CompilationResult, source: string, code: string) {
  const use = source.lastIndexOf(
    code === "TSV011" ? "repeat n" : code === "TSV043" ? "xs[n]" : "integer = n",
  );
  const start =
    use + (code === "TSV011" ? "repeat ".length : code === "TSV043" ? 3 : "integer = ".length);
  return result.diagnostics.filter((d) => d.span.start.offset === start && d.code === code);
}

function outcome(result: CompilationResult, source: string, code: string): Expected | "none" {
  const here = atUse(result, source, code);
  if (here.some((d) => d.severity === DiagnosticSeverity.Error)) return "error";
  return here.length > 0 ? "warning" : "none";
}

test("a written type's null without a check on some route is the route rule's error; a kept or unreached check warns", () => {
  for (const row of ROWS)
    for (const mode of MODES)
      inMode(mode, () => {
        const where = `${row.name} (${JSON.stringify(mode)})\n${row.source}`;
        const result = candidate(row.source);
        const got = outcome(result, row.source, row.code);
        if (row.expected === "no error") assert.notEqual(got, "error", where);
        else assert.equal(got, row.expected, where);
        if (row.expected === "error") assert.equal(result.plan, null, where);
        else assert.notEqual(result.plan, null, where);
        // (no other error: the row's use is its only problem)
        assert.ok(
          result.diagnostics.every(
            (d) =>
              d.severity !== DiagnosticSeverity.Error ||
              atUse(result, row.source, row.code).includes(d),
          ),
          where,
        );
      });
});

test("in code that cannot run, the variable's own store of a null before the use on a straight run is the route rule's fault, a warning (ADR 0021 rule 1.11)", () => {
  const parked = (source: string) => {
    const result = candidate(source);
    return atUse(result, source, "TSV011").some(
      (d) => d.severity === DiagnosticSeverity.Warning && d.message.endsWith(PARKED_SENTENCE),
    )
      ? "parked"
      : outcome(result, source, "TSV011");
  };
  for (const [source, expected] of [
    ["exit\nlet n: integer? = hostValue\nrepeat n {}\n", "parked"],
    ["exit\nlet n: integer? = null\nrepeat n {}\n", "parked"],
    ["function run {\nlet n: integer? = 4\nn = hostValue.count\nrepeat n {}\n}\nexit\n", "parked"],
    // (code no run reaches keeps no test's facts, AD-3, so a checked use there keeps its warning)
    [
      "function run {\nlet n: integer? = hostValue\nif n != null {\nrepeat n {}\n}\n}\nexit\n",
      "warning",
    ],
  ] as const)
    for (const mode of MODES) inMode(mode, () => assert.equal(parked(source), expected, source));
});

test("the error names the written type that lets the null in, the check around the statement and a fallback", () => {
  const message = (source: string) =>
    candidate(source).diagnostics.find((d) => d.severity === DiagnosticSeverity.Error)?.message;
  const fix =
    "Check 'n' first, as in 'if n != null { repeat n {} }', or give a fallback, as in 'n otherwise 0'.";
  assert.equal(
    message("let n: integer? = hostValue\nrepeat n {}\nexit\n"),
    `'n' must be checked for null before it is used here: its type is 'integer?' (line 1). ${fix}`,
  );
  assert.equal(
    message("let x = 1\nfunction f(n: integer?) {\nrepeat n {}\n}\nf(4)\nexit\n"),
    `'n' must be checked for null before it is used here: its type is 'integer?' (line 2). ${fix}`,
  );
  // (a copy names its source, as the route rule's error does)
  assert.equal(
    message("function f(v: integer?) {\nlet n = v\nrepeat n {}\n}\nf(4)\nexit\n"),
    "'n' must be checked for null before it is used here: it is a copy of 'v' (line 2), which can hold null. " +
      fix,
  );
  // (a member's fallback takes the written type's other kind)
  assert.equal(
    message("let t: string? = hostValue\nsay t.length\nexit\n"),
    "'t' must be checked for null before it is used here: its type is 'string?' (line 1). Check 't' first, as in " +
      "'if t != null { say t.length }', or give a fallback, as in '(t otherwise \"\")'.",
  );
});

test("a parameter's written type certifies its null from its own binding, so a later default that checks it keeps the warning", () => {
  // (#2919: a later parameter's default runs after the binding; a check there, through a call the
  // run ends at, is a test of the same value under another name, rule 1.10)
  const check = "function check(v: integer?): integer {\nif v == null { exit }\nreturn 1\n}\n";
  const cases: readonly (readonly [string, string, Expected])[] = [
    [
      "function f(n: integer?, c: integer = check(n)) {\nrepeat n {}\n}\nf(hostValue)\n",
      "TSV011",
      "warning",
    ],
    [
      "function f(n: integer?, c: integer = check(n)) {\nlet m: integer = n\nsay m\n}\nf(hostValue)\n",
      "TSV041",
      "warning",
    ],
    [
      "function f(n: integer? = hostValue, c: integer = check(n)) {\nrepeat n {}\n}\nf()\n",
      "TSV011",
      "warning",
    ],
    [
      "function f(a: integer?, n: integer?, c: integer = check(n)) {\nrepeat n {}\n}\nf(1, hostValue)\n",
      "TSV011",
      "warning",
    ],
    // (some calls take the default: the choice is a branch)
    [
      "function f(n: integer?, c: integer = check(n)) {\nrepeat n {}\n}\nf(hostValue)\nf(hostValue, 1)\n",
      "TSV011",
      "warning",
    ],
    // (every call supplies the argument, so the default never runs; later defaults without a check; a check before
    // the parameter exists, of another value)
    [
      "function f(n: integer?, c: integer = check(n)) {\nrepeat n {}\n}\nf(hostValue, 1)\n",
      "TSV011",
      "error",
    ],
    [
      "function f(n: integer?, a: integer = 1, b: integer = 2) {\nrepeat n {}\n}\nf(hostValue)\n",
      "TSV011",
      "error",
    ],
    [
      "function f(c: integer = check(hostValue), n: integer? = hostValue) {\nrepeat n {}\n}\nf()\n",
      "TSV011",
      "error",
    ],
  ];
  for (const [body, code, expected] of cases) {
    const source = `${check}${body}exit\n`;
    for (const mode of MODES)
      inMode(mode, () => {
        const where = `${JSON.stringify(mode)}\n${source}`;
        const result = candidate(source);
        assert.equal(outcome(result, source, code), expected, where);
        if (expected === "error") assert.equal(result.plan, null, where);
        else assert.notEqual(result.plan, null, where);
      });
  }
  // (a copy of the parameter after the checking default)
  const copy = `${check}function f(n: integer?, c: integer = check(n)) {\nlet h = n\nrepeat h {}\n}\nf(hostValue)\nexit\n`;
  for (const mode of MODES)
    inMode(mode, () => {
      const result = candidate(copy);
      assert.notEqual(result.plan, null, JSON.stringify(mode));
      assert.ok(result.diagnostics.every((d) => d.severity !== DiagnosticSeverity.Error));
    });
});

test("no error where a check narrows the value, a test of it elsewhere or a block between leaves no proof, or none is owed", () => {
  for (const source of [
    // (a test of the host value before its store: the route keeps the warning)
    "if hostValue != null {\nlet n: integer? = hostValue\nrepeat n {}\n}\nexit\n",
    "if hostValue == null {\nexit\n}\nlet n: integer? = hostValue\nrepeat n {}\nexit\n",
    "let h = hostValue\nif h != null {\nlet n: integer? = h\nrepeat n {}\n}\nexit\n",
    // (a copy of a host value its own test checked before the copy: the copy's binding is untested)
    "let h = hostValue\nif h == null {\nexit\n}\nlet g = h\nlet n: integer? = g\nrepeat n {}\nexit\n",
    // (#2888: a test of the same value under another name, before the store or of a copy after it)
    "let h = hostValue\nif h != null {\nlet n: integer? = hostValue\nrepeat n {}\n}\nexit\n",
    "let c = hostValue.count\nif c != null {\nlet n: integer? = hostValue.count\nrepeat n {}\n}\nexit\n",
    "let n: integer? = hostValue\nlet h = n\nif h != null {\nrepeat n {}\n}\nexit\n",
    "function f(n: integer?) {\nlet h = n\nif h != null {\nrepeat n {}\n}\n}\nf(hostValue)\nexit\n",
    // (a test of a value made from it, in a literal, a fallback, a comparison stored, a function, a loop)
    "let n: integer? = hostValue\nlet box = {value: n}\nif box.value != null {\nrepeat n {}\n}\nexit\n",
    "let n: integer? = hostValue\nlet h = n otherwise null\nif h != null {\nrepeat n {}\n}\nexit\n",
    "let n: integer? = hostValue\nlet ok = n != null\nif ok {\nrepeat n {}\n}\nexit\n",
    "function valid(x) {\nreturn x != null\n}\nlet n: integer? = hostValue\nif valid(n) {\nrepeat n {}\n}\nexit\n",
    "let n: integer? = hostValue\nfor h in [n] {\nif h != null {\nrepeat n {}\n}\n}\nexit\n",
    "function f(n: integer?) {\nlet box = {value: n}\nif box.value != null {\nrepeat n {}\n}\n}\nf(hostValue)\nexit\n",
    // (a loop that repairs the null and leaves by a break)
    "let n: integer? = hostValue\nwhile n == null {\nn = 2\nbreak\n}\nrepeat n {}\nexit\n",
    "function f(n: integer? = 2) {\nwhile n == null {\nn = 2\nbreak\n}\nrepeat n {}\n}\nf(2)\nf()\nf(null)\nexit\n",
    // (a fallback stored, a known value stored after, a test of the needed form, a loop that fills it)
    "let n: integer? = hostValue otherwise 0\nrepeat n {}\nexit\n",
    "let n: integer? = hostValue\nn = 4\nrepeat n {}\nexit\n",
    "let n: integer? = hostValue\nn = n otherwise 0\nrepeat n {}\nexit\n",
    "let n: integer? = hostValue\nif n is integer {\nrepeat n {}\n}\nexit\n",
    "let n: integer? = hostValue\nif n == null {\nexit\n}\nrepeat n {}\nexit\n",
    "let n: integer? = hostValue\nif n == null {\nn = 1\n}\nrepeat n {}\nexit\n",
    "let n: integer? = hostValue\nwhile n == null {\nn = 3\n}\nrepeat n {}\nexit\n",
    // (a switch's arms and the code after one whose `null` case exits; the reads its narrowing guards)
    "let n: integer? = hostValue\nswitch n {\ncase null {\nexit\n}\ndefault {\nlet w: integer = n\n}\n}\nexit\n",
    "let n: integer? = hostValue\nswitch n {\ncase null {\nexit\n}\n}\nrepeat n {}\nexit\n",
    // (a parameter's own body: a return on null, a fallback or a known value stored, a written type without null)
    "function f(v: integer?) {\nif v == null {\nreturn\n}\nrepeat v {}\n}\nf(1)\nexit\n",
    "function f(v: integer?) {\nv = v otherwise 0\nrepeat v {}\n}\nf(1)\nexit\n",
    "function f(v: integer?) {\nv = 5\nrepeat v {}\n}\nf(1)\nexit\n",
    "function f(v: integer) {\nrepeat v {}\n}\nf(1)\nexit\n",
    // (no written type: host data decides nothing, rule 1.7)
    "let n = hostValue\nrepeat n {}\nexit\n",
    "let n: integer = hostValue\nrepeat n {}\nexit\n",
    // (a place that takes null itself; a fallback's left operand, whose null the fallback takes for its written target;
    // a copy into a place its store decides, which takes the null, the element check of its value aside)
    "let base: integer[]? = hostValue\nlet copy = base\nexit\n",
    // (a written container type that takes null, whose elements' check is the one owed)
    'let n: integer[]? = hostValue\nlet target: integer[]? = n\nsay "AFTER", instant\nexit\n',
    "let a: integer? = hostValue\nlet r: integer = a otherwise 5\nsay r\nexit\n",
    "let n: integer? = hostValue\nlet m: integer? = n\nexit\n",
  ])
    for (const mode of MODES)
      inMode(mode, () => {
        const result = candidate(source);
        const where = `${JSON.stringify(mode)}\n${source}`;
        assert.notEqual(result.plan, null, where);
        assert.ok(
          result.diagnostics.every((d) => d.severity !== DiagnosticSeverity.Error),
          where,
        );
      });
});

test("a list, dict or line that may be null is the route rule's error where a built-in function reads it", () => {
  // (V30 §4, §13, §16, #6431: each contract's own kind, `LIST_FUNCTION_CONTRACTS`, `randomWeighted`'s by its `weight:`)
  for (const [start, type, use] of [
    ["[1, 2]", "integer[]?", "sum(«v»)"],
    ["[{ n: 1 }]", "object[]?", 'max(«v», by: "n")'],
    ["[1, 2, 3]", "integer[]?", "linearRegression(«v»).slope"],
    ["linearRegression([1, 2])", "object?", "predict(«v», 5)"],
    ['dict{ "a": 1 }', "integer dict?", "randomWeighted(«v»)"],
    ["[{ n: 1 }]", "object[]?", 'randomWeighted(«v», weight: "n").n'],
  ] as const) {
    const call = use.replace(/[«»]/gu, "");
    const head = `let v: ${type} = ${start}\nif askBoolean "Clear?" { v = null }\n`;
    const untested = `${head}let r = ${call}\nsay "\${r}"\nexit\n`;
    answers(untested, { plan: false, diagnostics: sitedIn(untested, `error TSV043 ${use}`) });
    answers(`${head}if v != null { say "\${${call}}" }\nexit\n`, { plan: true, diagnostics: [] });
  }
  // (a test the button may undo during the wait: the warning)
  const undone =
    'let v: integer[]? = [1, 2]\nshowPermanentButton "Clear" { v = null }\nif v != null {\n  wait 1 s\n  say "${sum(v)}"\n}\nexit\n';
  answers(undone, { plan: true, diagnostics: sitedIn(undone, "warning TSV043 sum(«v»)") });
  // (a right script stays quiet at the call: a host list behind its own test)
  const host = 'let v: integer[]? = hostValue\nif v != null { say "${sum(v)}" }\nexit\n';
  const tested = routed(host).answer;
  assert.ok("plan" in tested && tested.plan);
  assert.deepEqual([...new Set(tested.diagnostics)], sitedIn(host, "warning TSV041 hostValue"));
  // (`min` of values reads no list: a `null` among them keeps the values' own error)
  const values = 'say "${min(null, 3)}"\nexit\n';
  answers(values, { plan: false, diagnostics: sitedIn(values, "error TSV043 null") });
});

test("external data where a null is taken, or a block or a jump may keep it from the use, keeps no error (the core's analysis: these are outside the slice)", () => {
  for (const source of [
    // (an argument that takes null; a fallback's value, whose null the next link takes)
    "let xs: integer?[] = [1]\nlet n: integer? = hostValue\nxs.add(n)\nexit\n",
    "let a: integer? = hostValue\nlet b: string? = hostValue\nlet result = a otherwise b otherwise true\nsay result\nexit\n",
    // (a store into a place no written type declares, which takes null by widening: no written target's null)
    "let n: integer? = hostValue\nlet m = 1\nm = n\nsay m\nexit\n",
    "let n: integer? = hostValue\nlet xs = [1, 2]\nxs[0] = n\nsay xs[0]\nexit\n",
    // (a fallback's value in a list whose element type its stores decide, which takes the null: no written target)
    'let c: integer[][]? = hostValue\nlet xs = [(c otherwise null)] + [[["x"]]]\nexit\n',
    // (a timer's block that ends the script on null before the use; a jump past the use on null)
    "let n: integer? = hostValue\ntimer async 1 s {\nif hostValue == null {\nexit\n}\n}\nwait 2 s\nrepeat n {}\nexit\n",
    "let n: integer? = hostValue\nif hostValue == null {\ngoto skip\n}\nrepeat n {}\nlabel skip\nexit\n",
    // (a timer's block that tests a copy of the parameter at a `wait` before the use, and ends the script)
    "global g: integer? = 2\nfunction f(n: integer?) {\ng = n\nwait 2 s\nrepeat n {}\n}\ntimer async 1 s {\nif g == null {\nexit\n}\n}\nf(hostValue)\nexit\n",
    "global g: integer? = 2\nfunction f(n: integer?) {\ng = n\nwait 2 s\nlet h = n\nrepeat h {}\n}\ntimer async 1 s {\nif g == null {\nexit\n}\n}\nf(hostValue)\nexit\n",
    "global g: integer? = 2\nfunction f(n: integer?) {\ng = n\nwait 2 s\nlet h: integer = n\nsay h, instant\n}\ntimer async 1 s {\nif g == null {\nexit\n}\n}\nf(hostValue)\nexit\n",
    "global valid = true\nfunction f(n: integer?) {\nvalid = n != null\nwait 2 s\nrepeat n {}\n}\ntimer async 1 s {\nif not valid {\nexit\n}\n}\nf(hostValue)\nexit\n",
    // (a nullable container into a written nullable parameter, a dict entry and a global)
    'function f(t: integer[]?) {\nsay "in"\n}\nlet n: integer[]? = hostValue\nf(n)\nexit\n',
    'let n: integer[]? = hostValue\nlet target: integer[]? dict = dict{}\ntarget["a"] = n\nexit\n',
    "global target: integer[]? = [1]\nlet n: integer[]? = hostValue\ntarget = n\nexit\n",
    // (in code no run reaches, a block registered before the store that may store at the `wait`)
    "exit\nlet n: integer? = 1\ntimer async 1 s {\nn = 2\n}\nn = null\nwait 2 s\nrepeat n {}\n",
    // (another function's parameter copied into a global the use reads: only the use's own function's parameters)
    "global g: integer? = 1\nfunction f(v: integer?) {\ng = v\n}\nfunction h(x: integer) {\nrepeat g {}\n}\nf(1)\nh(1)\nexit\n",
  ]) {
    const request = coreRequest([{ path: "main.tease", source }], ["hostValue"]);
    assert.ok(request !== null, source);
    assert.deepEqual(
      analyseCore(request).diagnostics.filter((d) => d.class === "compile-error"),
      [],
      source,
    );
  }
});

test("a written type's null added to a written collection that takes none is the route rule's error (the core's analysis: these are outside the slice)", () => {
  // (#2888: an add lands one step below its receiver, an `addAll`'s operand takes no null)
  for (const [source, read] of [
    [
      'let n: integer? = hostValue\nlet xs: integer[] = []\nxs.add(n)\nsay "AFTER", instant\nexit\n',
      "add(n",
    ],
    ["let n: integer? = hostValue\nlet xs: integer set = set[]\nxs.add(n)\nexit\n", "add(n"],
    ["let n: integer[]? = hostValue\nlet xs: integer[] = []\nxs.addAll(n)\nexit\n", "addAll(n"],
  ] as const) {
    const request = coreRequest([{ path: "main.tease", source }], ["hostValue"]);
    assert.ok(request !== null, source);
    const at = source.indexOf(read) + read.length - 1;
    assert.ok(
      analyseCore(request).diagnostics.some(
        (d) => d.class === "compile-error" && d.site.start === at,
      ),
      source,
    );
  }
});

test("a value has one store, the constraint that consumes it, so a store's landing walks one definition", () => {
  const source =
    "function f(a: integer, b: integer = 2): integer {\nreturn a\n}\nlet n = 1\nlet m = n\n" +
    'm = n\nm += n\nlet xs = [n]\nlet d = dict{"k": n}\nlet o = {value: n}\nxs[0] = n\no.value = n\n' +
    'd["k"] = n\nxs.add(n)\nlet ys = [1]\nys.addAll(xs)\nsay f(n, b: n)\nfor v in xs {\nsay v\n}\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }], []);
  assert.ok(request !== null);
  // (a value stored every way: a store, a literal's cell, an add, an argument, a default, a return, a loop variable)
  for (const [value, stores] of narrowingPass(request).definitions.byValue)
    assert.equal(stores.length, 1, `value ${value}: ${stores.map((d) => d.how).join(", ")}`);
});
