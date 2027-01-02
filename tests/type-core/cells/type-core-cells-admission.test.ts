// Admission in the cells: a range's list, an opaque chain, start values and fallbacks, written copies through carriers,
// arguments beside defaults.

import assert from "node:assert/strict";
import test from "node:test";
import { compileSource } from "../../../src/compiler.js";
import { MODES, inMode } from "../../helpers/type-core-oracles-modes.js";
import { NOT_WHOLE, runGlobals } from "../../helpers/type-core-route.js";
import { withConsumerOrder } from "../../../src/type-inference/core/consumers.js";
import { withSolverSeam } from "../../../src/type-inference/core/solver.js";
import { compactAnalysis, coreRequest } from "../../helpers/type-core-analysis.js";
import { type CompactRecord } from "../../helpers/type-core-records.js";
import { summary } from "../../helpers/type-core/type-core-cells-setup.js";

/**
 * V30 §6, F10, F27 (#1028): a range's list holds the range's whole numbers, as the category layer declares a range's
 * elements, and maybe none, as its bounds decide (`3..1` holds none, and its list's `first` fails at runtime with
 * TSR018).
 */
test("a range's list holds its whole numbers, maybe none", () => {
  const programs: readonly (readonly [string, string, readonly string[]])[] = [
    [
      "counted",
      "let xs = (1..3).toList()\nrepeat xs.first {}\nexit",
      [
        "empty-check xs [list] @32",
        "member-read warning-runtime-check @32",
        "warning-runtime-check",
      ],
    ],
    [
      "into a written integer",
      "let n: integer = (1..3).toList().first\nexit",
      [
        "empty-check (1..3).toList() [list] @17",
        "member-read warning-runtime-check @17",
        "warning-runtime-check",
      ],
    ],
    ["visited by a loop", "for x in (1..3).toList() { repeat x {} }\nexit", ["valid"]],
    [
      "through a function's result",
      'function make(f) {\nif f { return (1..3).toList() }\nreturn (2..4).toList()\n}\nrepeat make(askChoice "f").first {}\nexit',
      [
        "empty-check make.result [list] @83",
        "member-read warning-runtime-check @83",
        "warning-runtime-check",
      ],
    ],
    [
      "an empty range's first",
      "let xs = (3..1).toList()\nrepeat xs.first {}\nexit",
      // (beside V30 §6's ordinary warning at the written range that holds no number)
      [
        "empty-check xs [list] @32",
        "member-read warning-runtime-check @32",
        "static warning @9",
        "warning-runtime-check",
      ],
    ],
    [
      "an empty range's removal",
      "let xs = (3..1).toList()\nrepeat xs.removeFirst() {}\nexit",
      // (beside V30 §6's ordinary warning at the written range that holds no number)
      [
        "empty-check xs [list] @32",
        "member-read warning-runtime-check @32",
        "static warning @9",
        "warning-runtime-check",
      ],
    ],
    [
      "into a written text",
      "let s: string = (1..3).toList().first\nexit",
      [
        "compile-error",
        "empty-check (1..3).toList() [list] @16",
        "member-read warning-runtime-check @16",
        "written-target compile-error @16",
      ],
    ],
  ];
  const differing: string[] = [];
  for (const [name, source, expected] of programs) {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, `${name}: its source parses and resolves`);
    for (const reversed of [false, true]) {
      const run = (): CompactRecord =>
        withSolverSeam({ reverseWorklist: reversed }, () => compactAnalysis(request));
      const got = summary(reversed ? withConsumerOrder((list) => [...list].reverse(), run) : run());
      if (JSON.stringify(got) !== JSON.stringify(expected))
        differing.push(`${name}${reversed ? " reversed" : ""}: ${got.join("; ")}`);
    }
  }
  assert.deepEqual(differing, []);
});

const f =
  'function f(flag: boolean): string | boolean {\n  if flag { return "bad" }\n  return false\n}\n';
const nest = (depth: number, value: string): string =>
  `${"[".repeat(depth)}${value}${"]".repeat(depth)}`;
type Program = readonly [string, string, (at: (text: string) => number) => string[]];
const programs: readonly Program[] = [
  [
    "a start value after an earlier store in a function",
    'function change { n = "bad" }\nlet n = 1\nrepeat n {}\nexit',
    (at) => ["compile-error", `written-target compile-error @${at('"bad"')}`],
  ],
  [
    "a literal element copying a written union",
    'let original: integer | string = 1\nlet xs = [original, "ok"]\nsay xs\nexit',
    () => ["valid"],
  ],
  [
    "a dict value copying a written union",
    'let original: integer | string = 1\nlet d = dict{a: original, b: "ok"}\nsay d\nexit',
    () => ["valid"],
  ],
  [
    "a shared field copying a written union",
    'let original: integer | string = 1\nlet rows = [{n: original}, {n: "ok"}]\nsay rows\nexit',
    () => ["valid"],
  ],
  [
    "no kind fitting a decided field",
    `${f}let box = {n: 1}\nbox.n = f(true)\nsay box.n\nexit`,
    (at) => ["compile-error", `written-target compile-error @${at("f(true)")}`],
  ],
  [
    "no kind fitting a decided element or entry",
    `${f}let xs = [1]\nxs.add(f(true))\nlet d = dict{k: 1}\nd["k"] = f(true)\nexit`,
    (at) => [
      "compile-error",
      `written-target compile-error @${at("f(true))")}`,
      `written-target compile-error @${at("f(true)\nexit")}`,
    ],
  ],
  [
    "a null into a copy of a written binding",
    "let n: integer = 1\nlet copy = n\ncopy = null\nrepeat copy {}\nexit",
    // (the null widens the copy to optional, V30 §12; the count it then holds is the use's error)
    (at) => ["compile-error", `integer-use compile-error @${at("copy {}")}`],
  ],
  [
    "a literal's element of another type",
    'let xs = [1, "bad"]\nlet r: integer = xs.first\nexit',
    (at) => ["compile-error", `written-target compile-error @${at('"bad"')}`],
  ],
  [
    "a literal's nested element of another type",
    'let xs = [{n: 1}, {n: "bad"}]\nexit',
    (at) => ["compile-error", `written-target compile-error @${at('"bad"')}`],
  ],
  [
    "an unknown fallback landing in a written union",
    "let r: integer | string = [1, null][1] otherwise hostValue\nexit",
    (at) => [
      "warning-runtime-check",
      `written-target warning-runtime-check @${at("[1, null]")}`,
      `written-target warning-runtime-check @${at("hostValue")}`,
      `copy-type r [integer, string] @${at("[1, null]")}`,
      `copy-type hostValue [integer, number, string] @${at("hostValue")}`,
      `copy-type hostValue [unknown] boundary @${at("hostValue")}`,
    ],
  ],
  [
    "a fallback of two other kinds",
    `${f}let x = [1, null][1] otherwise f(true)\nexit`,
    (at) => [
      "warning-runtime-check",
      `written-target warning-runtime-check @${at("f(true)")}`,
      `written-target warning-runtime-check @${at("f(true)")}`,
      `copy-type f.result [integer, number] @${at("f(true)")}`,
      `copy-type f.result [integer, number] @${at("f(true)")}`,
    ],
  ],
  [
    "a written integer copied beside a whole number",
    "let n: integer = 1\nlet xs = [n, 2]\nrepeat xs[0] {}\nlet rows = [{n: n}, {n: 2}]\nexit",
    () => ["valid"],
  ],
  [
    // (#2289: whole numbers beside a number are numbers, whatever is declared)
    "a written integer copied beside a fraction",
    "let n: integer = 1\nlet xs = [n, 2.5]\nexit",
    () => ["valid"],
  ],
  [
    "a written union copied beside a whole number",
    'let n: integer | string = "a"\nlet d = dict{first: n, second: 2}\nexit',
    () => ["valid"],
  ],
  [
    "no possible kind fitting a decided field",
    `${f}let box = {n: 1}\nbox.n = f(true)\nrepeat box.n {}\nexit`,
    (at) => ["compile-error", `written-target compile-error @${at("f(true)")}`],
  ],
  // (the decision of `xs` grows with the literal's depth, never its square, so it stays within its allowance, #1438)
  [
    "a deep literal's element of another type",
    `let xs = [${nest(300, "1")}, ${nest(300, '"bad"')}]\nexit`,
    (at) => ["compile-error", `written-target compile-error @${at('"bad"')}`],
  ],
  [
    "a deep literal's element copying a written union",
    `let typed: integer | string = 1\nlet xs = [${nest(300, "typed")}, ${nest(300, '"ok"')}]\nexit`,
    () => ["valid"],
  ],
  [
    "a default's other kind beside the receiving union",
    'function alternate(flag: boolean): string | integer {\n  if flag { return "allowed" }\n  return 2\n}\nlet r: boolean | string = toBoolean("bad", default: alternate(true))\nexit',
    (at) => [
      "warning-runtime-check",
      `written-target warning-runtime-check @${at("toBoolean")}`,
      `written-target warning-runtime-check @${at("alternate(true)")}`,
      `copy-type r [boolean, string] @${at("toBoolean")}`,
      `copy-type alternate.result [string, boolean] @${at("alternate(true)")}`,
    ],
  ],
  [
    "a lazy file default of another kind",
    'let r = fileFromBase64("!", default: false)\nexit',
    (at) => ["compile-error", `written-target compile-error @${at("false")}`],
  ],
  [
    "a lazy decryption default of external data",
    'let r = decryptText("!", password: "p", default: hostValue)\nexit',
    (at) => [
      "warning-runtime-check",
      `written-target warning-runtime-check @${at("hostValue")}`,
      `copy-type hostValue [string] @${at("hostValue")}`,
      `copy-type hostValue [unknown] boundary @${at("hostValue")}`,
    ],
  ],
  [
    "a lazy decryption default landing in a written union",
    'let r: string | boolean = decryptFile("!", password: "p", default: false)\nexit',
    () => ["valid"],
  ],
  [
    "a lazy file default of null",
    'let r = fileFromBase64("!", default: null)\nexit',
    () => ["valid"],
  ],
  [
    "a copy of a written list stored a list of another kind, its elements unread",
    'let typed: list[integer] = [1]\nlet copy = typed\nlet other = ["bad"]\ncopy = other\nexit',
    (at) => ["compile-error", `written-target compile-error @${at("other\nexit")}`],
  ],
  [
    "a copy of a written integer stored a possible null, then external data",
    "let typed: integer = 1\nlet copy = typed\ncopy = [1, null][1]\ncopy = hostValue\nexit",
    // (the possible null widens the copy to optional, V30 §12)
    (at) => [
      "warning-runtime-check",
      `written-target warning-runtime-check @${at("hostValue")}`,
      `copy-type copy [integer, null] @${at("hostValue")}`,
      `copy-type copy [integer, null] boundary @${at("hostValue")}`,
    ],
  ],
  // the earliest deciding element decides a literal's path, a written copy only where it comes first; a `null` or an
  // unknown before it decides nothing
  [
    "a fraction before a copy of a written integer",
    "let whole: integer = 1\nlet xs = [2.5, whole]\nxs = [3.5]\nexit",
    () => ["valid"],
  ],
  [
    "a fraction before a copy of a written integer, in dict values and shared fields",
    "let whole: integer = 1\nlet d = dict{a: 2.5, b: whole}\nd = dict{c: 3.5}\nlet rows = [{n: 2.5}, {n: whole}]\nrows = [{n: 3.5}]\nexit",
    () => ["valid"],
  ],
  [
    "a whole number before a copy of a written text",
    'let s: string = "a"\nlet xs = [1, s]\nexit',
    (at) => ["compile-error", `written-target compile-error @${at("s]")}`],
  ],
  [
    // (`[whole, 2.5]` holds numbers, ADR 0021 rule 1.3; `ys` the declared integer its one deciding element has, which
    // `3.5` widens, V30 §12)
    "a copy of a written integer first, a null and external data before it",
    "let whole: integer = 1\nlet xs = [whole, 2.5]\nlet ys = [null, hostValue, whole]\nys = [3.5]\nexit",
    (at) => [
      "warning-runtime-check",
      // (the null element keeps the element optional, ADR 0021 1.3; the external one owes its check and boundary, which
      // take the `null` too, #8245)
      `written-target warning-runtime-check @${at("hostValue")}`,
      `copy-type ys.element [number, null] @${at("hostValue")}`,
      `copy-type ys.element [number, null] boundary @${at("hostValue")}`,
    ],
  ],
  // a return's literal decides the result's paths as a store's does: a later return of another element kind errs
  // (ADR 0021 1.5, A8)
  [
    "two returns' lists of different element kinds",
    'function g(flag: boolean) {\n  if flag { return [1] }\n  return ["x"]\n}\nlet r = g(true)\nexit',
    (at) => ["compile-error", `written-target compile-error @${at('"x"')}`],
  ],
  // a return of another kind is rejected, so the result's readers see the first return's kind (A6, F23);
  // a written result's alike
  [
    "a return of another element kind, its result read",
    'function f(flag: boolean) {\n  if flag { return [3] }\n  return ["bad"]\n}\nlet n: integer = f(true).first\nexit',
    (at) => ["compile-error", `written-target compile-error @${at('"bad"')}`],
  ],
  [
    "a return of another kind, its result read",
    'function f(flag: boolean) {\n  if flag { return 3 }\n  return "bad"\n}\nlet n: integer = f(true)\nexit',
    (at) => ["compile-error", `written-target compile-error @${at('"bad"')}`],
  ],
  // a literal's `null` element beside the copy makes the element optional (ADR 0021 1.3, A8), its type strict
  [
    "a list whose first element copies a written integer, a later one possibly null, then external data",
    "let typed: integer = 1\nlet xs = [typed, [1, null][1], hostValue]\nexit",
    (at) => [
      "warning-runtime-check",
      `written-target warning-runtime-check @${at("hostValue")}`,
      `copy-type xs.element [integer, null] @${at("hostValue")}`,
      `copy-type xs.element [integer, null] boundary @${at("hostValue")}`,
    ],
  ],
  // (a possible misfit warns at the store's value, the literal; an error would sit at its innermost expression)
  [
    // (a number beside the written integer makes the set's elements numbers, ADR 0021 rule 1.3: nothing to check)
    "a set whose first element copies a written integer, a later one possibly a fraction",
    "let typed: integer = 1\nlet xs = set[typed, [1, 2.5][1]]\nexit",
    () => ["valid"],
  ],
  [
    "a default whose written contract fits",
    "let fallback: integer = hostValue\nlet result = [1].get(2, default: fallback)\nexit",
    (at) => [
      "warning-runtime-check",
      `written-target warning-runtime-check @${at("hostValue")}`,
      `copy-type fallback [integer] @${at("hostValue")}`,
      `copy-type fallback [integer] boundary @${at("hostValue")}`,
    ],
  ],
  // G3 2c: the earliest decider read through the carriers' transfers (`admission/transfers/transferred-decider.ts`)
  [
    "nested selections' element of another type",
    'let seed = "s"\nlet xs = [[[[seed, "o"][0], "o"][0], "o"][0], 1]\nexit',
    (at) => ["compile-error", `written-target compile-error @${at("1]")}`],
  ],
  [
    "a choice object's selected value read below the choice",
    'let out = askChoice [{text: "a", value: {n: 1}}, {text: "b", value: {n: "x"}}]\nsay "${out.n}"\nexit',
    // (each object as a button's value is TSV029's error too, V30 §19)
    (at) => [
      "compile-error",
      `operator compile-error @${at("{n: 1}")}`,
      `operator compile-error @${at('{n: "x"}')}`,
      `written-target compile-error @${at('"x"')}`,
    ],
  ],
  [
    "the choice objects in the other order",
    'let out = askChoice [{text: "b", value: {n: "x"}}, {text: "a", value: {n: 1}}]\nsay "${out.n}"\nexit',
    (at) => [
      "compile-error",
      `operator compile-error @${at('{n: "x"}')}`,
      `operator compile-error @${at("{n: 1}")}`,
      `written-target compile-error @${at("1}")}`,
    ],
  ],
  [
    "nested selections of a nullable written source",
    'let typed: string? = hostValue\nlet xs = [[[typed, "o"][0], "o"][0], 1]\nexit',
    (at) => [
      "compile-error",
      `copy-type typed [string, null] @${at("hostValue")}`,
      `copy-type typed [string, null] boundary @${at("hostValue")}`,
      `written-target compile-error @${at("1]")}`,
      `written-target warning-runtime-check @${at("hostValue")}`,
    ],
  ],
  [
    "nested selections before a fallback",
    'let seed = "s"\nlet xs = [([[seed, "o"][0], "o"][0] otherwise 2), 1]\nexit',
    (at) => [
      "compile-error",
      // (#1072, V30 §18: the selection is never null, so its fallback never runs and brings `xs` no element to check,
      // #3976; the fallback stays checked)
      `static warning @${at("otherwise 2")}`,
      `written-target compile-error @${at("2)")}`,
      `written-target compile-error @${at("1]")}`,
    ],
  ],
  [
    "nested selections as a default",
    'let seed = ["s"]\nlet xs = [seed.get(0, default: [["d", "o"][0], "o"][0]), 1]\nexit',
    (at) => ["compile-error", `written-target compile-error @${at("1]")}`],
  ],
  [
    "a place decided below nested selections of objects",
    'let seed = {p: "s"}\nlet box = [[seed, {p: "o"}][0], {p: "o"}][0]\nbox = {p: 2}\nsay box.p\nexit',
    (at) => ["compile-error", `written-target compile-error @${at("2}")}`],
  ],
];

/**
 * long-comment -- the admission rule each row holds, cited to ADR 0021, which the sources cannot show
 * Admission's rules over stores, literals and fallbacks that the set leaves untested, each in both
 * orders with its record, sites written as the text they start at: a declaration's start value decides before an
 * earlier store in a function (ADR 0021 1.6); a literal's element that copies a written binding keeps its written type
 * (A4, ADR 0021 1.3); a value none of whose kinds fits a field's, an element's or an entry's decided type errs (C1, ADR
 * 0021 1.7); a definite misfit is rejected, so a later use sees the decided type (A6), a null into a copy of a written
 * binding and a literal's element of another type included; C10's unknown fallback may fit the receiving written union,
 * and each offending kind of a fallback owes its own check; a fallback whose contract fits asks nothing. A
 * copied written type checks a literal's other elements by their own kinds (a whole number fits a written
 * integer, a fraction does not); a store none of whose possible kinds fits is rejected too; literals are checked at
 * any depth; a concrete misfit of a fallback is checked against the receiving union too; the lazy defaults of
 * `fileFromBase64`, `decryptText` and `decryptFile` follow C10 (ADR 0021 7.2). A copy of a written type is
 * decided at every path of that type, read or not, and admits `null` only where its type, an earlier store or a null
 * element of the literal it stands in does. Returns, parameter defaults and single-site arguments decide the
 * result's and the parameter's paths as stores do. G3 2c: an element's earliest decider read through its carriers'
 * transfers, below nested selections (of a nullable written source too, and before a fallback or as a default) and
 * below a choice of choice objects, in both orders of the objects.
 */
test("admission decides from the start value, keeps written copies, rejects every definite misfit, and checks fallbacks per kind", () => {
  const differing: string[] = [];
  for (const [name, source, expect] of programs) {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, `${name}: its source parses and resolves`);
    for (const reversed of [false, true]) {
      const expected = expect((text) => source.indexOf(text)).sort();
      const run = (): CompactRecord =>
        withSolverSeam({ reverseWorklist: reversed }, () => compactAnalysis(request));
      const record = reversed ? withConsumerOrder((list) => [...list].reverse(), run) : run();
      const got = summary(record);
      if (JSON.stringify(got) !== JSON.stringify(expected))
        differing.push(`${name}${reversed ? " reversed" : ""}: ${got.join("; ")}`);
    }
  }
  assert.deepEqual(differing, []);
});

/**
 * A4 at every carrier of a definition: a copy of a written binding that a store, a literal's element, an add,
 * an `addAll`, a single-site argument, a parameter's default or a return brings decides its destination by the written
 * type, read or not, so a later text there is an error, a scalar's and a collection's element's alike (a fraction would
 * widen it, V30 §12), and external data carried beside the copy owes its boundary against `integer` (C9). Both orders.
 */
test("a copy of a written type keeps it through every carrier", () => {
  // per carrier: the program around the copy `COPY` and the later value `LATER`, and the stored value the later one's
  // error sits at (an `addAll`'s list's)
  const carriers: readonly (readonly [string, string, string])[] = [
    ["a store", "let d = COPY\nd = LATER\nexit", "LATER"],
    ["an add", "let d = []\nd.add(COPY)\nd.add(LATER)\nexit", "LATER"],
    ["an addAll", "let d = []\nd.addAll([COPY])\nd.addAll([LATER])\nexit", "[LATER]"],
    ["a single-site argument", "function use(p) {\n  p = LATER\n}\nuse(COPY)\nexit", "LATER"],
    ["a parameter's default", "function use(p = COPY) {\n  p = LATER\n}\nuse()\nexit", "LATER"],
    [
      "a return",
      'function give {\n  if askChoice "first?" { return COPY }\n  return LATER\n}\nlet r = give()\nexit',
      "LATER",
    ],
  ];
  const kinds: readonly (readonly [string, string, string])[] = [
    ["a scalar", "let typed: integer = 1\n", '"s"'],
    ["a list's element", "let typed: list[integer] = [1]\n", '["s"]'],
  ];
  // per carrier of a literal: the program around the literal `HELD` that holds the copy beside external data
  const ingresses: readonly (readonly [string, string])[] = [
    ["a store", "let d = HELD\nexit"],
    ["a single-site argument", 'function use(p) {\n  say "inside"\n}\nuse(HELD)\nexit'],
    ["a return", "function give {\n  return HELD\n}\nlet r = give()\nexit"],
  ];
  const programs: (readonly [string, string, string, boolean])[] = [];
  for (const [carrier, shape, site] of carriers)
    for (const [kind, declaration, later] of kinds)
      programs.push([
        `${kind} through ${carrier}`,
        declaration + shape.replace("COPY", "typed").replace("LATER", later),
        site.replace("LATER", later),
        false,
      ]);
  for (const [carrier, shape] of ingresses)
    programs.push([
      `external data beside a copy through ${carrier}`,
      `let typed: integer = 1\n${shape.replace("HELD", "[typed, hostValue]")}`,
      "hostValue",
      true,
    ]);
  const differing: string[] = [];
  for (const [name, source, offending, boundary] of programs) {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, `${name}: its source parses and resolves`);
    const at = source.lastIndexOf(offending);
    for (const reversed of [false, true]) {
      const run = (): CompactRecord =>
        withSolverSeam({ reverseWorklist: reversed }, () => compactAnalysis(request));
      const record = reversed ? withConsumerOrder((list) => [...list].reverse(), run) : run();
      // the later value's error at its innermost text, and the boundary for external data against the written kind
      const met = boundary
        ? record.outcome === "warning-runtime-check" &&
          record.checks.some(
            (check) =>
              check.kind === "copy-type" &&
              check.boundary &&
              check.site.offset === at &&
              JSON.stringify(check.against) === '["integer"]',
          )
        : record.outcome === "compile-error" &&
          record.diagnostics.some(
            (d) =>
              d.class === "compile-error" &&
              d.site.offset >= at &&
              d.site.offset < at + offending.length,
          );
      if (!met)
        differing.push(`${name}${reversed ? " reversed" : ""}: ${summary(record).join("; ")}`);
    }
  }
  assert.deepEqual(differing, []);
});

/**
 * F21, ADR 0021 1.5: each call types an unannotated parameter from its argument, and its default is the start value the
 * function is checked against once, so a supplied argument and the default never constrain each other: the argument
 * decides nothing and is no candidate, a store of another kind in the body errs against the default whether calls
 * supply the argument or omit it, and a written parameter checks its argument.
 */
test("a supplied argument and a parameter's default never constrain each other", () => {
  const kinds: readonly (readonly [string, string, string, string | null])[] = [
    ["a scalar", "3", '"hello"', "integer"],
    ["a list", "[3]", '["hello"]', "list[integer]"],
    ["a record", "{n: 3}", '{n: "hello"}', null],
    ["a dict", "dict{a: 3}", 'dict{a: "hello"}', null],
  ];
  const programs: (readonly [string, string, boolean])[] = [];
  const body = (statement: string): string => `{\n  ${statement}\n}`;
  for (const [kind, given, other, written] of kinds) {
    const show = (parameter: string, statement: string): string =>
      `function show(${parameter}) ${body(statement)}\n`;
    const plain = `value = ${given}`;
    programs.push(
      [`${kind}, supplied`, `${show(plain, 'say "shown"')}show(${other})\nexit`, false],
      [
        `${kind}, supplied by name`,
        `${show(plain, 'say "shown"')}show(value: ${other})\nexit`,
        false,
      ],
      [
        `${kind}, supplied at two calls`,
        `${show(plain, 'say "shown"')}show(${other})\nshow(${other})\nexit`,
        false,
      ],
      [
        `${kind}, supplied, another kind stored in the body`,
        `${show(plain, `value = ${other}`)}show(${other})\nexit`,
        true,
      ],
      [
        `${kind}, omitted, another kind stored in the body`,
        `${show(plain, `value = ${other}`)}show()\nexit`,
        true,
      ],
    );
    if (written !== null)
      programs.push([
        `${kind}, written`,
        `${show(`value: ${written} = ${given}`, 'say "shown"')}show(${other})\nexit`,
        true,
      ]);
  }
  const differing: string[] = [];
  for (const [name, source, errs] of programs) {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, `${name}: its source parses and resolves`);
    const expected = errs
      ? ["compile-error", `written-target compile-error @${source.indexOf('"hello"')}`]
      : ["valid"];
    for (const reversed of [false, true]) {
      const run = (): CompactRecord =>
        withSolverSeam({ reverseWorklist: reversed }, () => compactAnalysis(request));
      const got = summary(reversed ? withConsumerOrder((list) => [...list].reverse(), run) : run());
      if (JSON.stringify(got) !== JSON.stringify(expected.sort()))
        differing.push(`${name}${reversed ? " reversed" : ""}: ${got.join("; ")}`);
    }
  }
  assert.deepEqual(differing, []);
});

/**
 * F12: the word is the read's first failing condition; an element read fails X3 (`member`)
 * where the contract answers it, several element-contributing sources or a literal of several elements meeting at the
 * read's element step, before a later condition's word (`branch`) and the result's own (`call`); a single exact
 * contribution keeps the read's word. A call's result with two returns and with one, a variable's literal of two
 * elements, a list stored in a branch beside another list and beside an empty one; both orders.
 */
test("an element read the contract answers is X3's member, before a later condition's word", () => {
  const programs: readonly (readonly [string, string, string])[] = [
    [
      "a call's result of two returns",
      "function f(flag: boolean) {\n  if flag { return [1] }\n  return [1.5]\n}\nrepeat f(true).first {}\nexit",
      "member",
    ],
    [
      "a call's result of one return",
      "function f {\n  return [[1, 2.5][0]]\n}\nrepeat f().first {}\nexit",
      "call",
    ],
    [
      "a variable's literal of two elements",
      "let xs = [1, 1.5]\nrepeat xs.first {}\nexit",
      "member",
    ],
    [
      "a list stored in a branch beside another",
      'let xs = [1]\nif askChoice("b") { xs = [1.5] }\nrepeat xs.first {}\nexit',
      "member",
    ],
    [
      "a list stored in a branch beside an empty one",
      'let xs = [1.5]\nif askChoice("b") { xs = [] }\nrepeat xs.first {}\nexit',
      "branch",
    ],
  ];
  const differing: string[] = [];
  for (const [name, source, word] of programs) {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, `${name}: its source parses and resolves`);
    for (const reversed of [false, true]) {
      const run = (): CompactRecord =>
        withSolverSeam({ reverseWorklist: reversed }, () => compactAnalysis(request));
      const record = reversed ? withConsumerOrder((list) => [...list].reverse(), run) : run();
      const words = record.diagnostics
        .filter((diagnostic) => diagnostic.kind === "integer-use")
        .map((diagnostic) => `${diagnostic.class} ${diagnostic.context}`);
      if (JSON.stringify(words) !== JSON.stringify([`warning-runtime-check ${word}`]))
        differing.push(`${name}${reversed ? " reversed" : ""}: ${words.join("; ")}`);
    }
  }
  assert.deepEqual(differing, []);
});

/**
 * C9, F18 beside F21 and ADR 0021 1.5: external data an argument brings into an unannotated parameter with a default is
 * checked against the argument's own kinds at the boundary's path, never the default's decision: a parsed text against
 * its expected text, host data against `unknown`; a record that carries a parsed text or host data against its record,
 * at the first ingress (C9); a list's element against the element's kinds; a written parameter's boundary is its type.
 */
test("an argument beside a default meets its own boundary, never the default's", () => {
  const parsed = 'fromJson("\\"hello\\"", default: "hello", files: false)';
  const show = (parameter: string, statement: string): string =>
    `function show(${parameter}) {\n  ${statement}\n}\n`;
  // per program its outcome and its boundary checks, as target and kinds
  const programs: readonly (readonly [string, string, string, readonly string[]])[] = [
    [
      "a parsed text",
      `${show("value = [3]", "say value")}show(${parsed})\nexit`,
      "valid",
      ["show.value [string]"],
    ],
    [
      "a parsed text at two calls",
      `${show("value = [3]", "say value")}show(${parsed})\nshow(${parsed})\nexit`,
      "valid",
      ["show.value [string]", "show.value [string]"],
    ],
    [
      "host data",
      `${show("value = [3]", "say value.length")}show(hostValue)\nexit`,
      "warning-runtime-check",
      ["show.value [unknown]"],
    ],
    [
      "host data by name",
      `${show("value = [3]", "say value.length")}show(value: hostValue)\nexit`,
      "warning-runtime-check",
      ["show.value [unknown]"],
    ],
    [
      "a record carrying a parsed text",
      `${show('value = {text: ""}', "say value.text")}show({text: ${parsed}})\nexit`,
      "valid",
      ["show.value [object]"],
    ],
    [
      "a record carrying a parsed text and a parsed number",
      `${show('value = {text: ""}', "say value.text")}show({text: ${parsed}, count: fromJson("1", default: 1, files: false)})\nexit`,
      "valid",
      ["show.value [object]"],
    ],
    [
      "a record carrying host data and a parsed text",
      `${show('value = {text: ""}', "say value.text")}show({extra: hostValue, text: ${parsed}})\nexit`,
      "valid",
      ["show.value [object]"],
    ],
    [
      "a list carrying a parsed text",
      `${show('value = [""]', "say value")}show([${parsed}])\nexit`,
      "valid",
      ["show.value.element [string]"],
    ],
    [
      "a parsed text bound first",
      `${show("value = [3]", "say value")}let text = ${parsed}\nshow(text)\nexit`,
      "valid",
      ["text [string]"],
    ],
    [
      "a parsed text forwarded through another function",
      `${show("value = [3]", "say value")}function pass(given) {\n  show(given)\n}\npass(${parsed})\nexit`,
      "valid",
      ["pass.given [string]"],
    ],
    [
      "a parsed text into a written list",
      `${show("value: list[integer] = [3]", "say value")}show(${parsed})\nexit`,
      "compile-error",
      ["show.value [list]"],
    ],
  ];
  const differing: string[] = [];
  for (const [name, source, outcome, expected] of programs) {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, `${name}: its source parses and resolves`);
    for (const reversed of [false, true]) {
      const run = (): CompactRecord =>
        withSolverSeam({ reverseWorklist: reversed }, () => compactAnalysis(request));
      const record = reversed ? withConsumerOrder((list) => [...list].reverse(), run) : run();
      const boundaries = record.checks
        .filter((check) => check.boundary)
        .map((check) => `${check.target} [${check.against.join(", ")}]`)
        .sort();
      if (
        record.outcome !== outcome ||
        JSON.stringify(boundaries) !== JSON.stringify([...expected].sort())
      )
        differing.push(
          `${name}${reversed ? " reversed" : ""}: ${record.outcome}; ${boundaries.join("; ")}`,
        );
    }
  }
  assert.deepEqual(differing, []);
});

test("a written expected type holds a default to its own kinds at every depth, known or possible (C10, the owner's F3)", () => {
  const integer = (call: string): string => `let n: integer = ${call}\nrepeat n {}\nexit`;
  const integers = (call: string): string =>
    `let xs: list[integer] = ${call}\nrepeat xs[0] {}\nexit`;
  // A diagnostic's marked expression, and the value a fitting default gives the script.
  const programs: readonly [string, "error" | "warning" | null, string, string | null][] = [
    [integer('fromJson("bad", default: 1.5)'), "error", "1.5", null],
    [integer('fromJson("bad", default: 2)'), null, "", "2"],
    [integer('load("k", default: 1.5)'), "error", "1.5", null],
    [integer('load("k", default: 2)'), null, "", "2"],
    [integer('fromJson("bad", default: [1, 2.5][0])'), "warning", "[1, 2.5][0]", "1"],
    [integer('fromJson("bad", default: hostValue)'), "warning", "hostValue", "2"],
    ['let n: number = fromJson("bad", default: 1.5)\nexit', null, "", "1.5"],
    ['let n: number = fromJson("bad", default: 2)\nexit', null, "", "2"],
    ['let n: integer | string = fromJson("1", default: 1.5)\nexit', "error", "1.5", null],
    ['let n: integer | string = fromJson("1", default: "x")\nexit', null, "", "1"],
    [integers('fromJson("bad", default: [1.5])'), "error", "1.5", null],
    [integers('fromJson("bad", default: [2])'), null, "", "[2]"],
    [integers('load("k", default: [1, 2.5])'), "error", "2.5", null],
    [
      'let xs: list[list[integer]] = fromJson("[]", default: [[1], [2.5]])\nexit',
      "error",
      "2.5",
      null,
    ],
    [integers('fromJson("[]", default: [[1], [2.5]][0])'), "warning", "[[1], [2.5]][0]", null],
    ["let xs = [1]\nlet y = xs.get(0, default: 1.5)\nexit", null, "", "1"],
  ];
  for (const [body, severity, site, text] of programs) {
    const variable = body.includes("let y") ? "y" : body.startsWith("let xs") ? "xs" : "n";
    const source = body.replace("exit", `say ${variable}\nexit`);
    const at = source.indexOf(site);
    for (const mode of MODES) {
      const { diagnostics, plan } = inMode(mode, () =>
        compileSource(source, { globals: ["hostValue"] }),
      );
      assert.deepEqual(
        diagnostics.map((d) => [d.severity, d.code, d.span.start.offset, d.span.end.offset]),
        severity ? [[severity, "TSV041", at, at + site.length]] : [],
        source,
      );
      if (severity === "error") {
        assert.equal(plan, null);
        continue;
      }
      assert.ok(plan, source);
      const run = runGlobals(plan, { hostValue: 2 });
      if (text === null) {
        // The JSON is an empty list. Its default never runs and the repeat indexes past its end.
        assert.match(run.failure ?? "", /^TSR025@/u, source);
        assert.deepEqual(run.said, []);
      } else {
        assert.deepEqual(
          run,
          { status: "halted", failure: null, said: [{ text, at: source.indexOf("say ") }] },
          source,
        );
      }
      if (site === "hostValue")
        for (const hostValue of NOT_WHOLE) {
          const { failure, ...rest } = runGlobals(plan, { hostValue });
          const shown = `${source} with ${JSON.stringify(hostValue)}: ${failure}`;
          assert.deepEqual(rest, { status: "failed", said: [] }, shown);
          // (whether a `null` default stops at itself or at the whole call is undecided, #2536)
          const places = hostValue === null ? [site, `fromJson("bad", default: ${site})`] : [site];
          assert.ok(
            places.some((text) => {
              const start = source.indexOf(text);
              return failure === `TSR058@${start}:${start + text.length}`;
            }),
            shown,
          );
        }
    }
  }
});
