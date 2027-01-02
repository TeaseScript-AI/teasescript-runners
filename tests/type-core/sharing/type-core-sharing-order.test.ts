// What a program publishes stands in one order in the four modes: its answers and a composed list's kinds (#1398).

import assert from "node:assert/strict";
import test from "node:test";

import { analyseCore, type Answers } from "../../../src/type-inference/core/answers.js";
import { type CoreAnalysisRequest, CoreProgram } from "../../../src/type-inference/core/program.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { inMode, MODES, publication } from "../../helpers/type-core-oracles.js";
import {
  type Program,
  one,
  GLOBALS,
  prepared,
} from "../../helpers/type-core/type-core-sharing-setup.js";

/**
 * #1398, #1299: a value's kinds stand in their fixed order (`mergeItems`), so what a program publishes, every
 * occurrence's answer with the order of its items included, is the same in the four modes. On `main` before, each
 * source here published another order in one mode: a copy ring whose cut a reversed walk meets elsewhere (#1398's
 * reduction of G5's `cut/s49`), its suggested test's kinds with it, and a list whose elements are added under a
 * condition, whose element read's `empty` the sharing placed first or last (#1299); two kind pairs each.
 */
const ORDER_WITNESSES: readonly Program[] = [
  ...[
    ['"x"', "integer", "1"],
    ["true", "string", '"y"'],
  ].map(([value, type, initial]) =>
    one(
      `a copy ring of ${value} and a written ${type}`,
      [
        `let bad = {p0: ${value}, p1: ${value}}`,
        "let host = hostValue",
        `let wint: ${type} = ${initial}`,
        `let wnull: ${type}? = null`,
        "let written = {p0: wint, p1: wnull}",
        "let a5 = bad",
        "let a4 = a5",
        "let a3 = a4",
        "let a2 = a3",
        "let a0 = written",
        "if a2 != null {",
        "  a3 = a2",
        "}",
        "a4 = a3",
        "a5 = a4",
        "a0 = a5",
        "a2 = a4",
        "a4 = a0",
        'say "${a2.p0}"',
        "a3 = host",
        "exit",
      ].join("\n"),
    ),
  ),
  ...[
    ["1", "2"],
    ["true", "1"],
  ].map(([first, second]) =>
    one(
      `elements ${first} and ${second} added under a condition`,
      [
        'let flag = askChoice "go"',
        "let xs = []",
        "if flag {",
        `  xs.add(${first})`,
        `  xs.add(${second})`,
        "}",
        "say xs[0]",
        "exit",
      ].join("\n"),
    ),
  ),
];

test("what a program publishes, its answers' orders included, is the same in the four modes (#1398, #1299)", () => {
  const differing = ORDER_WITNESSES.flatMap(({ name, files }) => {
    const [first, ...others] = MODES.map((mode) => publication(files, mode, GLOBALS));
    return others.every((other) => other === first) ? [] : [name];
  });
  assert.deepEqual(differing, []);
  // (the suggested test names the kinds in the kinds' table order, whichever the source or the walk meets first)
  const { request } = prepared(ORDER_WITNESSES[0]!);
  for (const mode of MODES)
    assert.deepEqual(
      inMode(mode, () => analyseCore(request)).diagnostics.flatMap((diagnostic) =>
        diagnostic.code === "TSV042" && "fits" in diagnostic ? [diagnostic.fits] : [],
      ),
      [["integer", "string"]],
      JSON.stringify(mode),
    );
});

// (each diagnostic of a rule, a budget stop set aside)
const ruled = (answers: Answers) =>
  answers.diagnostics.flatMap((diagnostic) => ("rule" in diagnostic ? [diagnostic] : []));
const warnings = (answers: Answers) =>
  ruled(answers).flatMap((diagnostic) =>
    diagnostic.class === "warning-runtime-check" ? [diagnostic] : [],
  );
const receivers = (answers: Answers) =>
  warnings(answers).flatMap((warning) =>
    warning.provenance.detail.receiver === null ? [] : [warning.provenance.detail.receiver.kinds],
  );
const sort = "let values: list[string | integer] = hostValue\nvalues.sort()\nexit\n";
const fallback =
  'let direct: string | integer = "s"\nif hostValue == 1 { direct = 1 }\n' +
  "let value: string | integer | duration = direct otherwise hostOther\nsay value\nexit\n";
const fallbacks = (answers: Answers) =>
  warnings(answers).flatMap((warning) => (warning.rule.rule === "fallback" ? [warning] : []));
// (the items of the last `text` after `before` in `source`, or of its `step`)
const readOf =
  (source: string, before: string, text: string, step?: "element") =>
  (answers: Answers): readonly (readonly string[])[] => {
    const start = source.lastIndexOf(before + text) + before.length;
    const node = answers.graph.nodes.find(
      (found) =>
        found.span?.start.offset === start && found.span.end.offset === start + text.length,
    );
    if (node === undefined) return [];
    const items =
      step === undefined ? (answers.at(node)?.items ?? []) : answers.project(node, step);
    return [items.map((item) => item.tag)];
  };
// (a written type's admitted kinds at a path of a binding)
const written =
  (name: string, path: readonly string[]) =>
  (answers: Answers, request: CoreAnalysisRequest): readonly (readonly string[])[] => {
    const place = new CoreProgram(request).places.find(
      ({ kind }) => kind.kind === "binding" && kind.name === name,
    )!.id;
    const { admitted } = answers.place(place, path);
    return admitted.by === "written" ? [admitted.kinds] : [];
  };
const elements = (answers: Answers) =>
  warnings(answers).flatMap((warning) =>
    warning.rule.rule === "elements" ? [{ warning, families: warning.rule.families }] : [],
  );
const parse = "let xs: list[string | integer] = fromJson(hostValue)\nxs.sort()\nexit\n";
const load = 'let xs: list[string | integer] = load("k", default: [1])\nxs.sort()\nexit\n';
const w = "let w: string | integer = fromJson(hostValue)\n";
const optional = "let w: string | integer | null = fromJson(hostValue)\n";
const narrowed =
  "let x = hostValue\nif x is string | integer {\n  let y = x\n  let a = [y, 1]\n  a.sort()\n}\nexit\n";

/**
 * #1398 (#1558): a list of a value's kinds takes its one order where it is completed (`inItsOrder`): a written
 * spelling's where exactly one spelling covers every kind but `null`, `unknown` and `empty`, else the table's then
 * `unknown`; a warning's `fits` is a fixed table of what fits, the one list the rule leaves to the table's order (D3).
 * A written type's spelling keeps its own, and the sort's offending kind is the one its elements' order picks.
 */
const COMPOSED_ORDER_ROWS: readonly {
  readonly name: string;
  readonly source: string;
  readonly lists: (
    answers: Answers,
    request: CoreAnalysisRequest,
  ) => readonly (readonly string[])[];
  readonly expected: readonly string[];
}[] = [
  {
    name: "a receiver beside its contract's reference kinds",
    source: "let alias: speaker? = null\nsay alias.uppercase()\nexit\n",
    lists: receivers,
    expected: ["speaker", "null"],
  },
  {
    name: "a host receiver beside its contract's reference kinds",
    source: "let alias: speaker? = hostValue\nsay alias.uppercase()\nexit\n",
    lists: receivers,
    expected: ["speaker", "unknown"],
  },
  {
    name: "a condition's other kinds at its site",
    // (its other kinds stored by handlers: a run the compiler does not prove, the warning, never the route rule's error,
    // AD-1 and X7)
    source:
      "let value: integer | string | duration | boolean = true\ntimer async 1 s { value = 1 }\n" +
      'timer async 2 s { value = "s" }\ntimer async 3 s { value = 1 s }\nif value {}\nexit\n',
    lists: (answers) =>
      warnings(answers).flatMap((warning) =>
        warning.kinds[0] === "integer" && warning.besides.length > 0 ? [warning.besides] : [],
      ),
    expected: ["string", "duration"],
  },
  {
    name: "a sort's fits where a domain stands in for host data",
    source: sort,
    lists: (answers) =>
      warnings(answers).flatMap((warning) =>
        warning.rule.rule === "elements" ? [warning.fits] : [],
      ),
    expected: ["integer", "string"],
  },
  {
    name: "a sort's families, in its elements' order",
    source: sort,
    lists: (answers) =>
      ruled(answers).flatMap((diagnostic) =>
        diagnostic.rule.rule === "elements" && diagnostic.rule.families.length > 0
          ? [diagnostic.rule.families]
          : [],
      ),
    expected: ["string", "number"],
  },
  {
    name: "a sort's offending kind, by its elements' own order",
    source: sort,
    lists: (answers) =>
      warnings(answers).flatMap((warning) =>
        warning.rule.rule === "elements" ? [warning.kinds] : [],
      ),
    expected: ["integer"],
  },
  {
    name: "toJson's fits where a domain stands in for host data",
    source: "let values: list[string | regex | integer] = hostValue\nsay toJson(values)\nexit\n",
    lists: (answers) =>
      warnings(answers).flatMap((warning) => (warning.rule.rule === "json" ? [warning.fits] : [])),
    expected: ["integer", "string"],
  },
  {
    name: "a fallback after a written union beside its receiving union",
    source: fallback,
    lists: (answers) =>
      fallbacks(answers).flatMap((warning) =>
        warning.rule.rule === "fallback"
          ? [
              warning.rule.type,
              warning.obligation.against,
              warning.obligation.on.split(" against ")[1]!.split("|"),
            ]
          : [],
      ),
    expected: ["integer", "string", "duration"],
  },
  {
    name: "a fallback after a written union alone",
    source:
      'let direct: string | integer = "s"\nif hostValue == 1 { direct = 1 }\n' +
      "let value = direct otherwise hostOther\nsay value\nexit\n",
    lists: (answers) =>
      fallbacks(answers).flatMap((warning) =>
        warning.rule.rule === "fallback" ? [warning.rule.type, warning.obligation.against] : [],
      ),
    expected: ["string", "integer"],
  },
  {
    name: "what two reads take together",
    source:
      'let value = [] + "s"\nlet first: number = value\nlet second = value + 1\nsay second\nexit\n',
    lists: (answers) =>
      ruled(answers).flatMap((diagnostic) =>
        diagnostic.class === "compile-error" && diagnostic.expects?.takes
          ? [diagnostic.expects.takes]
          : [],
      ),
    expected: ["integer", "number"],
  },
  {
    name: "a shown set's elements",
    source:
      'let values: set[string | integer | object] = set["s"]\nif hostValue == 1 { values = set[1] }\n' +
      'say "${values}"\nexit\n',
    lists: (answers) =>
      ruled(answers).flatMap((diagnostic) =>
        diagnostic.rule.rule === "shown" && diagnostic.rule.elements.length > 0
          ? [diagnostic.rule.elements]
          : [],
      ),
    expected: ["string", "integer", "object"],
  },
  {
    name: "a written type a fallback's receiving type repeats",
    source: 'let value: string | integer = load("key", default: false)\nsay value\nexit\n',
    lists: (answers) =>
      ruled(answers).flatMap((diagnostic) =>
        diagnostic.rule.rule === "fallback" ? [diagnostic.rule.type] : [],
      ),
    expected: ["string", "integer"],
  },
  ...[
    ["parse", parse],
    ["load", load],
  ].flatMap(([how, source]) => [
    {
      name: `a written ${how}'s elements, read`,
      source: source!,
      lists: readOf(source!, "\n", "xs", "element"),
      expected: ["string", "integer", "empty"],
    },
    {
      name: `a written ${how}'s admitted elements`,
      source: source!,
      lists: written("xs", ["element"]),
      expected: ["string", "integer"],
    },
    {
      name: `a written ${how}'s sorted elements' offending kind`,
      source: source!,
      lists: (answers: Answers) => elements(answers).map(({ warning }) => warning.kinds),
      expected: ["integer"],
    },
    {
      name: `a written ${how}'s sorted elements' families`,
      source: source!,
      lists: (answers: Answers) => elements(answers).map(({ families }) => families),
      expected: ["string", "number"],
    },
  ]),
  {
    name: "a written value beside an inferred kind it spells",
    source: `${w}let xs = [1]\nxs.add(w)\nsay xs[0]\nexit\n`,
    lists: readOf(`${w}let xs = [1]\nxs.add(w)\nsay xs[0]\nexit\n`, "say ", "xs[0]"),
    expected: ["string", "integer"],
  },
  {
    name: "a written value beside a kind it does not spell",
    // (a written optional, so that the fallback may run, #3976)
    source: `${optional}let x = w otherwise true\nsay x\nexit\n`,
    lists: readOf(`${optional}let x = w otherwise true\nsay x\nexit\n`, "say ", "x"),
    expected: ["integer", "string", "boolean"],
  },
  {
    name: "two spellings of one union joined",
    source: `${w}let v: integer | string = fromJson(hostOther)\nlet xs = [w]\nxs.add(v)\nsay xs[0]\nexit\n`,
    lists: readOf(
      `${w}let v: integer | string = fromJson(hostOther)\nlet xs = [w]\nxs.add(v)\nsay xs[0]\nexit\n`,
      "say ",
      "xs[0]",
    ),
    expected: ["integer", "string"],
  },
  {
    name: "one spelling read from two written places",
    source: `${w}let u: string | integer = fromJson(hostOther)\nlet xs = [w]\nxs.add(u)\nsay xs[0]\nexit\n`,
    lists: readOf(
      `${w}let u: string | integer = fromJson(hostOther)\nlet xs = [w]\nxs.add(u)\nsay xs[0]\nexit\n`,
      "say ",
      "xs[0]",
    ),
    expected: ["string", "integer"],
  },
  {
    name: "a written value in a literal's cell",
    source: `${w}let xs = [w]\nsay xs[0]\nexit\n`,
    lists: readOf(`${w}let xs = [w]\nsay xs[0]\nexit\n`, "say ", "xs[0]"),
    expected: ["string", "integer"],
  },
  {
    name: "a stored read a written type test narrows",
    source: narrowed,
    lists: readOf(narrowed, "[", "y"),
    expected: ["string", "integer"],
  },
  {
    name: "a sort of a stored read a written type test narrows, its families",
    source: narrowed,
    lists: (answers) => elements(answers).map(({ families }) => families),
    expected: ["string", "number"],
  },
  {
    name: "a sort of a stored read a written type test narrows, its offending kind",
    source: narrowed,
    lists: (answers) => elements(answers).map(({ warning }) => warning.kinds),
    expected: ["integer"],
  },
];

test("a list composed of a value's kinds stands in their fixed order where it is completed, in the four modes (#1398)", () => {
  const wrong: string[] = [];
  for (const row of COMPOSED_ORDER_ROWS) {
    const request = coreRequest(
      [{ path: "main.tease", source: row.source }],
      [...GLOBALS, "hostOther"],
    );
    assert.ok(request !== null, row.name);
    for (const mode of MODES) {
      const lists = row.lists(
        inMode(mode, () => analyseCore(request)),
        request,
      );
      if (lists.length === 0) wrong.push(`${row.name} ${JSON.stringify(mode)}: none published`);
      for (const list of lists)
        if (JSON.stringify(list) !== JSON.stringify(row.expected))
          wrong.push(`${row.name} ${JSON.stringify(mode)}: ${list.join(",")}`);
    }
  }
  assert.deepEqual(wrong, []);
});
