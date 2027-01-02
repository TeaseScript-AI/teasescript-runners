import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";
import { runGlobals } from "../helpers/type-core-route.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { coreMessage, messageSource } from "../../src/type-inference/core/messages.js";
import { CoreProgram } from "../../src/type-inference/core/program.js";
import { compactAnalysis, coreRequest } from "../helpers/type-core-analysis.js";
import { inMode, MODES } from "../helpers/type-core-oracles.js";

// #2289, decision B's B1: a literal's type is the one all its elements fit, in any order (ADR 0021 1.3, V30 §12); a
// copied element brings its declared type without its strictness (#4262), the answer's `strict` saying it was copied.

const DECLARED =
  "let lives: integer = 3\nlet price: number = 1.5\nlet u: integer | string = 1\nlet v: number | string = 1.5\n" +
  "let w: boolean | string = true\nlet o: integer? = 1\nlet un: integer | string | null = 1\n";

/** A binding's place by its name. */
function bindingOf(source: string, name: string): number {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  return new CoreProgram(request).places.find(
    (place) => place.kind.kind === "binding" && place.kind.name === name,
  )!.id;
}

/** In four modes: the place's admitted type at a path (`kinds`, sorted, and whether it is strict) and the errors' sites. */
function answered(source: string, name: string, path: readonly string[]): string[] {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  const place = bindingOf(source, name);
  return MODES.map((mode) =>
    inMode(mode, () => {
      const admitted = analyseCore(request).place(place, path).admitted;
      const errors = compactAnalysis(request)
        .diagnostics.filter((d) => d.class === "compile-error")
        .map((d) => `error @${d.site.offset}`);
      const type =
        admitted.by === "decided"
          ? `${admitted.inherited ? "strict" : "inferred"} ${[...admitted.kinds].sort().join("|")}`
          : admitted.by;
      return [type, ...errors].join(", ");
    }),
  ).filter((each, index, all) => all.indexOf(each) === index);
}

test("a literal's type is the one all its elements fit, in either order (#2289, decision B's rows)", () => {
  // (each row's two elements, and the list's element type, `null` where no type fits them: an error at the later one;
  // the elements' type is a written union of two kinds in #4700's rows, which go with that issue)
  const rows: readonly (readonly [string, string, string | null])[] = [
    ["lives", "2.5", "inferred number"],
    ["lives", "price", "strict number"],
    ["o", "2.5", "inferred null|number"],
    ["w", "u", null],
    ["lives", "2", "strict integer"],
    ["lives", "lives", "strict integer"],
    ["null", "lives", "strict integer|null"],
    ["1", "2", "inferred integer"],
  ];
  for (const [a, b, type] of rows)
    for (const [first, later] of [
      [a, b],
      [b, a],
    ] as const) {
      const source = `${DECLARED}let xs = [${first}, ${later}]\nexit\n`;
      const at = source.lastIndexOf(later);
      const got = answered(source, "xs", ["element"]);
      if (type !== null) assert.deepEqual(got, [type], source);
      else {
        assert.equal(got.length, 1, `${source}: one answer in every mode`);
        assert.match(got[0]!, new RegExp(`, error @${at}$`, "u"), source);
      }
    }
  // (a dict's values by the same rule)
  assert.deepEqual(answered(`${DECLARED}let d = dict{p: 2, q: lives}\nexit\n`, "d", ["element"]), [
    "strict integer",
  ]);
});

test("a literal of constants answers as the same elements named do, for every ordered pair and representative triples (#2289, the short route)", () => {
  // (a literal of no named element is compared by its elements' definite kinds through `fitOf`, asked only where one
  // does not fit the earliest's; the same constants bound to names take the cell query; both give the same admitted
  // type and each diagnostic at the same element with the same sentence. The site is the innermost offending expression
  // in the literal (A6): a constant's own, a named element's reference)
  const constants = [
    "1",
    "2.5",
    '"s"',
    "true",
    "null",
    "{a: 1}",
    '{a: "s"}',
    "{a: 2.5}",
    "[1]",
    '["s"]',
  ];
  const rows: string[][] = [];
  for (const a of constants) for (const b of constants) rows.push([a, b]);
  // (the pairs hold every two scalar kinds; the triples a late widening, a narrower third accepted, a late and a
  // repeated misfit, two numbers that both misfit an earliest string, and `null` at each place)
  rows.push(
    ["1", "1", "2.5"],
    ["1", "2.5", "1"],
    ["2.5", "1", "1"],
    ["1", "2.5", '"s"'],
    ["1", '"s"', "2.5"],
    ["1", '"s"', "true"],
    ["1", '"s"', '"s"'],
    ["null", "1", "2.5"],
    ["1", "null", "2.5"],
    ["1", "2.5", "null"],
    ["1", "2.5", "2.5"],
    ['"s"', "1", "2.5"],
    ["{a: 1}", "{a: 2.5}", '{a: "s"}'],
    ['{a: "s"}', "{a: 1}", "{a: 2.5}"],
    ["[1]", '["s"]', "[2.5]"],
  );
  /** The list's admitted element type, and each diagnostic by the element it is in, with its sentence. */
  const outcome = (elements: readonly string[], named: boolean): string[] => {
    const lets = named ? elements.map((each, i) => `let e${i} = ${each}\n`).join("") : "";
    const texts = named ? elements.map((_, i) => `e${i}`) : elements;
    const written = `[${texts.join(", ")}]`;
    const source = `${lets}let xs = ${written}\nexit\n`;
    // (each element's span in the literal)
    const spans: (readonly [number, number])[] = [];
    let at = source.indexOf(written) + 1;
    for (const text of texts) {
      spans.push([at, at + text.length]);
      at += text.length + 2;
    }
    const reference = (offset: number): string => {
      const i = spans.findIndex(([start, end]) => offset >= start && offset < end);
      return i >= 0 ? `element ${i}` : `@${offset}`;
    };
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, source);
    const xs = bindingOf(source, "xs");
    return MODES.flatMap((mode) =>
      inMode(mode, () => {
        const answers = analyseCore(request);
        const shown = messageSource([source], answers.diagnostics);
        const admitted = answers.place(xs, ["element"]).admitted;
        return [
          admitted.by === "decided"
            ? `${admitted.inherited ? "strict" : "inferred"} ${[...admitted.kinds].sort().join("|")}`
            : admitted.by,
          ...answers.diagnostics.map(
            // (a fix quotes the literal as written, its names or its constants)
            (d) =>
              `${d.code} ${reference(d.site.start)}: ${coreMessage(d, shown).replaceAll(written, "[…]")}`,
          ),
        ];
      }),
    );
  };
  for (const row of rows)
    assert.deepEqual(outcome(row, false), outcome(row, true), `[${row.join(", ")}]`);
});

test("a store into a literal's place meets the type its elements fit, not its earliest's (#2289)", () => {
  // (`[lives, 2.5]` holds numbers in either order, so a fraction fits and text does not; `[lives, 2]` holds the
  // declared integer in either order, without its strictness, so a fraction widens it: V30 §12, #4262)
  const cases: readonly (readonly [string, string, string | null])[] = [
    ["[lives, 2.5]", "xs.add(1.5)", "[3, 2.5, 1.5]"],
    ["[2.5, lives]", "xs[0] = 1.5", "[1.5, 3]"],
    ["[lives, 2.5]", 'xs.add("s")', null],
    ["[2, lives]", "xs.add(1.5)", "[2, 3, 1.5]"],
    ["[lives, 2]", "xs[0] = 1.5", "[1.5, 2]"],
  ];
  for (const [literal, store, expected] of cases) {
    const source = `${DECLARED}let xs = ${literal}\n${store}\nsay xs\nexit\n`;
    for (const mode of MODES) {
      const { diagnostics, plan } = inMode(mode, () => compileSource(source));
      if (expected === null) {
        assert.equal(plan, null);
        assert.deepEqual(
          diagnostics.map((d) => [d.severity, d.code, d.span.start.offset]),
          [["error", "TSV041", source.indexOf('"s"')]],
          source,
        );
        continue;
      }
      assert.deepEqual(diagnostics, [], source);
      assert.ok(plan, source);
      const run = runGlobals(plan, {});
      assert.deepEqual([run.status, run.said.map((s) => s.text)], ["halted", [expected]], source);
    }
  }
});

test("a nested literal's cell reads a projection's elements, its read counted to the decision that asks (#2289)", () => {
  const source =
    'let w: integer = 1\nlet q = dict{a: w}\nlet xs = [q.values, [w]]\nlet n = xs[0][0]\nsay "${n}"\nexit\n';
  assert.deepEqual(answered(source, "n", []), ["strict integer"]);
});

test("a choice's selected value is decided by its declared option, and nothing an author sees changes (#2289)", () => {
  // (`p0` is declared, so the options' selected values are its type, strict, by rule 5; no message or check reads the
  // decider)
  const source =
    'let p0: object = {f0: 1}\nlet p1 = {f1: 1}\nlet p2 = {f2: 1}\np0 = hostValue\nlet options = [{text: "0", value: p0}, {text: "1", value: p1}, {text: "2", value: p2}]\nlet picked = askChoice options\nrepeat picked.f0 {}\nrepeat picked.f1 {}\nrepeat picked.f2 {}\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const options = bindingOf(source, "options");
  const decider = source.indexOf("p0}");
  for (const mode of MODES)
    inMode(mode, () => {
      const admitted = analyseCore(request).place(options, ["element", "#value"]).admitted;
      assert.ok(admitted.by === "decided", JSON.stringify(mode));
      assert.deepEqual(
        [admitted.kinds, admitted.decider?.start],
        [["object"], decider],
        JSON.stringify(mode),
      );
    });
});

test("a declared element that does not fit is named by its written type, at today's site (#2289 rule 3)", () => {
  // (`n` holds a whole number, but it is compared as the number it is declared: the sentence names that; the error
  // sits where main puts a misfit, the element, as `n` holds no kind that misfits)
  const declared = "let a: integer = 1\nlet n: number = 1\nlet u: integer | string = 1\n";
  const cases: readonly (readonly [string, string, string])[] = [
    [
      '[a, n, "s"]',
      "n",
      "This list mixes a whole number (integer) and a number. A list holds one type. To allow both, put the type before '=' in the declaration, as in ': list[number]'.",
    ],
    [
      '[{p: a}, {p: n}, {p: "s"}]',
      "{p: n}",
      "This list mixes objects whose property 'p' holds a whole number (integer) in one and a number in another. A list holds one type. Give 'p' one type in every element.",
    ],
    // (`u` holds a whole number, compared as its written union, which a number does not fit: the fix holds both)
    [
      "[2.5, u]",
      "u",
      "This list mixes a number and a whole number (integer) or text (string). A list holds one type. To allow both, put the type before '=' in the declaration, as in ': list[number | string]'.",
    ],
  ];
  for (const [literal, at, sentence] of cases) {
    const source = `${declared}let xs = ${literal}\nexit\n`;
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, source);
    for (const mode of MODES)
      inMode(mode, () => {
        const { diagnostics } = analyseCore(request);
        const shown = messageSource([source], diagnostics);
        const site = source.indexOf(at, source.indexOf("let xs"));
        assert.deepEqual(
          diagnostics
            .filter((d) => d.site.start === site)
            .map((d) => [d.code, d.site.end, coreMessage(d, shown)]),
          [["TSV044", site + at.length, sentence]],
          `${JSON.stringify(mode)}: ${source}`,
        );
      });
  }
});

test("equal unions spelled with and without the whole number give one type in either order (#2289 rule 2)", () => {
  const source =
    "let a: number | string = 1.5\nlet b: integer | number | string = 1\nlet xs = [a, b]\nlet ys = [b, a]\nexit\n";
  assert.deepEqual(answered(source, "xs", ["element"]), ["strict number|string"]);
  assert.deepEqual(answered(source, "ys", ["element"]), ["strict number|string"]);
});

test("each copy of a misfitting element errs, the later ones its literal's body leaves out included (#2289 rule 3)", () => {
  // (the second `s` copies the first at one snapshot, so the literal's body describes the first only; the cell's
  // misfits carry it to the second, which errs as the first does, not checked when the script runs; `xs` still holds
  // whole numbers, so the count gives nothing)
  const source =
    'let s: string = "x"\nlet n: integer = 1\nlet xs = [n, s, s]\nlet ys = [s, n, n]\nrepeat xs[0] {}\nexit\n';
  const xs = source.indexOf("[n, s, s]");
  const ys = source.indexOf("[s, n, n]");
  const sites = [xs + 4, xs + 7, ys + 4, ys + 7];
  for (const mode of MODES) {
    const { diagnostics, plan } = inMode(mode, () => compileSource(source));
    assert.equal(plan, null);
    assert.deepEqual(
      diagnostics.map((d) => [d.severity, d.code, d.span.start.offset, d.span.end.offset]),
      sites.map((at) => ["error", "TSV044", at, at + 1]),
      source,
    );
    const valid = source
      .replace("[n, s, s]", "[n, n, n]")
      .replace("[s, n, n]", "[s, s, s]")
      .replace("exit", "say xs[2]\nsay ys[2]\nexit");
    const twin = inMode(mode, () => compileSource(valid));
    assert.ok(twin.plan);
    const run = runGlobals(twin.plan, {});
    assert.deepEqual([run.status, run.said.map((s) => s.text)], ["halted", ["1", "x"]]);
  }
});
