// The requirement index (`function-requirements/`, ADR 0021 rule 1.5) records each use of a parameter's value at the
// site the script enforces it, checked against a run of the published plan with seven host value kinds: a kind the use
// does not take fails inside the site, one it takes runs past it, and a use requiring nothing fails for none. A use not
// reduced to one site is a residual record, never an unenforced requirement.

import assert from "node:assert/strict";
import baseTest from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileSource } from "../../../src/compiler.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { functionRequirements } from "../../../src/type-inference/core/function-requirements/derive.js";
import {
  type FormalRequirements,
  FORMS,
  UNRESTRICTED,
  USES,
} from "../../../src/type-inference/core/function-requirements/model.js";
import { BudgetExhausted, withTestAllowance } from "../../../src/type-inference/core/budget.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import { OPTIONS, runWith } from "../../helpers/type-core/type-core-discharge-runtime-setup.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The published plan of `source`, which must have one. */
function planOf(source: string) {
  const { plan } = compileSource(source, OPTIONS);
  assert.ok(plan !== null, source);
  return plan;
}

const HOSTS: Readonly<Record<string, SerializableRuntimeValue>> = {
  integer: 2,
  number: 2.5,
  string: "word",
  boolean: true,
  null: null,
  list: { kind: "list", items: [1] },
  object: { kind: "object", properties: [{ name: "a", value: 1 }] },
};
const KINDS = Object.keys(HOSTS);

/** The functions a row's use calls. */
const HELPERS = [
  "function typed(x: integer) {",
  "    say x",
  "}",
  "function untyped(x) {",
  "    say x - 1",
  "}",
  "function boxed(x) {",
  "    return [x]",
  "}",
  "function kept(x): list {",
  "    return [x]",
  "}",
].join("\n");

interface Row {
  readonly name: string;
  /** The record's form, and its detail where the form has one. */
  readonly form: string;
  readonly detail?: string;
  /** Lines before the use, in the body; `@` is the dependent value. */
  readonly before?: readonly string[];
  readonly use: string;
  /** The text of the record's site in `use`, before `@` is replaced. */
  readonly site: string;
  /** The kinds the use takes; every other kind fails inside the site. `null`: it requires nothing. */
  readonly takes: readonly string[] | null;
  /** The function's own written result. */
  readonly result?: string;
}

const ROWS: readonly Row[] = [
  { name: "say", form: "none", detail: "said", use: "say @", site: "@", takes: null },
  {
    name: "a say expression's value",
    form: "none",
    detail: "said",
    use: "let m = say(@)",
    site: "say(@)",
    takes: null,
  },
  { name: "==", form: "none", detail: "equality", use: "say @ == 1", site: "@ == 1", takes: null },
  { name: "!=", form: "none", detail: "equality", use: "say @ != 1", site: "@ != 1", takes: null },
  {
    name: "a switch case",
    form: "none",
    detail: "equality",
    use: "switch @ {\n        case 1 {\n            say 1\n        }\n    }",
    site: "1",
    takes: null,
  },
  {
    name: "is",
    form: "none",
    detail: "type test",
    use: "say @ is integer",
    site: "@ is integer",
    takes: null,
  },
  {
    name: "a discarded result",
    form: "none",
    detail: "discarded",
    use: "boxed(@)",
    site: "boxed(@)",
    takes: null,
  },
  { name: "a returned value", form: "result", use: "return @", site: "@", takes: null },
  ...(["-", "*", "/", "%", "+", "<", ">="] as const).map((operator): Row => ({
    name: `an operand of ${operator}`,
    form: "operation",
    detail: "0",
    use: `say @ ${operator} 1`,
    site: `@ ${operator} 1`,
    takes: ["integer", "number"],
  })),
  {
    name: "a negation",
    form: "operation",
    detail: "0",
    use: "say -@",
    site: "-@",
    takes: ["integer", "number"],
  },
  {
    name: "and",
    form: "operation",
    detail: "0",
    use: "say @ and true",
    site: "@ and true",
    takes: ["boolean"],
  },
  {
    name: "not",
    form: "operation",
    detail: "0",
    use: "say not @",
    site: "not @",
    takes: ["boolean"],
  },
  {
    name: "an interpolation",
    form: "operation",
    detail: "0",
    use: 'say "${@}"',
    site: "@",
    takes: ["integer", "number", "string", "boolean", "null", "list"],
  },
  {
    name: "a method's receiver",
    form: "operation",
    detail: "receiver",
    use: 'say @.contains("a")',
    site: '@.contains("a")',
    takes: ["string", "list"],
  },
  {
    name: "a property",
    form: "access",
    detail: "property",
    use: "say @.length",
    site: "@.length",
    takes: ["string", "list"],
  },
  {
    name: "an element",
    form: "access",
    detail: "index",
    use: "say @[0]",
    site: "@[0]",
    takes: ["list"],
  },
  {
    name: "an element written through it",
    form: "access",
    detail: "index",
    use: "@[0] = 1",
    site: "@[0]",
    takes: ["list"],
  },
  {
    name: "an iteration",
    form: "access",
    detail: "iteration",
    use: "for x in @ {\n    }",
    site: "@",
    takes: ["list"],
  },
  {
    name: "a count",
    form: "use",
    detail: "count",
    use: "repeat @ {\n    }",
    site: "@",
    takes: ["integer"],
  },
  {
    name: "a condition",
    form: "use",
    detail: "condition",
    use: "if @ {\n    }",
    site: "@",
    takes: ["boolean"],
  },
  {
    name: "an index",
    form: "use",
    detail: "index",
    before: ["let items = [1, 2, 3]"],
    use: "say items[@]",
    site: "@",
    takes: ["integer"],
  },
  {
    name: "a dict literal's key",
    form: "use",
    detail: "key",
    use: "let d = dict{[@]: 1}",
    site: "@",
    takes: ["string"],
  },
  { name: "a wait", form: "command", detail: "duration", use: "wait @", site: "@", takes: [] },
  {
    name: "a written variable",
    form: "fixed-store",
    use: "let n: integer = @",
    site: "@",
    takes: ["integer"],
  },
  {
    name: "a written list's element",
    form: "fixed-store",
    before: ["let l: list[integer] = []"],
    use: "l.add(@)",
    site: "@",
    takes: ["integer"],
  },
  {
    name: "a speaker field with a domain",
    form: "fixed-store",
    use: "player.defaultSaySkippable = @",
    site: "player.defaultSaySkippable = @",
    takes: ["boolean"],
  },
  {
    name: "a value an operator makes from it",
    form: "fixed-store",
    use: "let n: integer = @ - 1",
    site: "@ - 1",
    takes: ["integer"],
  },
  {
    name: "a written parameter",
    form: "fixed-argument",
    use: "typed(@)",
    site: "@",
    takes: ["integer"],
  },
  {
    name: "a written result",
    form: "fixed-return",
    use: "return @",
    site: "@",
    takes: ["integer"],
    result: "integer",
  },
];

/**
 * How the use reaches the parameter's value: the parameter, a copy of it, an element of a list holding it, through a
 * written type that leaves the element open (a variable's, a call's result).
 */
const REACHES = [
  { name: "the parameter", before: [], value: "p" },
  { name: "a copy", before: ["let v = p"], value: "v" },
  { name: "a list's element", before: ["let v = [p]"], value: "v[0]" },
  { name: "a written list's element", before: ["let v: list = [p]"], value: "v[0]" },
  { name: "a written result's element", before: [], value: "kept(p)[0]" },
] as const;

interface Case {
  readonly source: string;
  /** The record's site, as `start:end`. */
  readonly site: string;
}

function caseOf(row: Row, reach: (typeof REACHES)[number]): Case {
  const fill = (line: string) => line.replaceAll("@", reach.value);
  const head = `${HELPERS}\nfunction f(p)${row.result === undefined ? "" : `: ${row.result}`} {\n`;
  const body = [...reach.before, ...(row.before ?? []).map(fill)]
    .map((line) => `    ${line}\n`)
    .join("");
  const use = `    ${fill(row.use)}\n`;
  const source = `${head}${body}${use}}\nf(hostValue)\nexit\n`;
  // (the site's place in the written use, where `@` may stand for a longer value)
  const at =
    head.length + body.length + 4 + fill(row.use.slice(0, row.use.indexOf(row.site))).length;
  return { source, site: `${at}:${at + fill(row.site).length}` };
}

function requirementsOf(source: string): {
  formals: FormalRequirements[];
  label: (id: number) => string;
} {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  // (as the analysis binds the speakers' fields a store reaches)
  const program = analyseCore(request).program();
  return { formals: functionRequirements(program), label: (id) => program.place(id).label };
}

const span = (site: { readonly start: number; readonly end: number }) =>
  `${site.start}:${site.end}`;
const inside = (failure: string, site: string): boolean => {
  const [start, end] = failure.split("@")[1]!.split(":").map(Number);
  const [from, to] = site.split(":").map(Number);
  return from! <= start! && end! <= to!;
};
function detailOf(record: FormalRequirements["records"][number]): string | undefined {
  switch (record.form) {
    case "none":
      return record.why;
    case "use":
      return record.what;
    case "command":
      return record.rule.takes.join("|");
    case "operation":
      return String(record.operand);
    case "access":
      return STRUCTURAL.has(record.step.op) ? record.step.op : "property";
    default:
      return undefined;
  }
}

for (const row of ROWS)
  for (const reach of REACHES)
    test(`${row.name}, through ${reach.name}: its record is where the script enforces it`, () => {
      const { source, site } = caseOf(row, reach);
      const { formals, label } = requirementsOf(source);
      const records = formals.find((formal) => label(formal.formal) === "f.p")!.records;
      // every use in the body has a row: none falls outside the table
      assert.deepEqual(
        records
          .filter((record) => record.form === "unsupported")
          .map((record) => span(record.site)),
        [],
        source,
      );
      const found = records.filter(
        (record) =>
          span(record.site) === site && record.form === row.form && detailOf(record) === row.detail,
      );
      assert.equal(
        found.length,
        1,
        `${source}\n${JSON.stringify(records.map((r) => [r.form, span(r.site)]))}`,
      );
      const plan = planOf(source);
      for (const kind of KINDS) {
        const ran = runWith(plan, HOSTS[kind]!);
        if (row.takes === null || row.takes.includes(kind))
          assert.equal(ran.failure, null, `${source} with ${kind}`);
        else {
          assert.ok(ran.failure !== null, `${source} with ${kind}: no failure`);
          assert.ok(
            inside(ran.failure, site),
            `${source} with ${kind}: ${ran.failure} outside ${site}`,
          );
        }
      }
    });

test("an argument of a parameter without a written type forwards to that parameter's own records", () => {
  for (const reach of REACHES) {
    const { source, site } = caseOf(
      { name: "", form: "", use: "untyped(@)", site: "@", takes: [] },
      reach,
    );
    const { formals, label } = requirementsOf(source);
    const own = formals.find((formal) => label(formal.formal) === "f.p")!.records;
    const forwarded = own.filter(
      (record) => record.form === "forwarded" && span(record.site) === site,
    );
    assert.equal(forwarded.length, 1, source);
    const parameter = forwarded[0]!.form === "forwarded" ? forwarded[0]!.parameter : -1;
    const callee = formals.find((formal) => formal.formal === parameter)!.records;
    const operations = callee
      .filter((record) => record.form === "operation")
      .map((record) => span(record.site));
    assert.equal(operations.length, 1, source);
    const plan = planOf(source);
    for (const kind of KINDS) {
      const ran = runWith(plan, HOSTS[kind]!);
      if (kind === "integer" || kind === "number")
        assert.equal(ran.failure, null, `${source} with ${kind}`);
      else
        assert.ok(
          ran.failure !== null && inside(ran.failure, operations[0]!),
          `${source} with ${kind}`,
        );
    }
  }
});

test("every row of the table has a runtime witness", () => {
  // (a forwarded argument's witness is its own test above: the check runs in the callee's body)
  const witnessed = new Set([
    ...ROWS.map((row) => `${row.form} ${row.detail ?? ""}`),
    "forwarded ",
  ]);
  for (const [form, kind] of Object.entries(FORMS)) {
    if (kind === "residual") continue;
    const details: readonly string[] =
      form === "none" ? UNRESTRICTED : form === "use" ? USES : [""];
    for (const detail of details)
      assert.ok(
        [...witnessed].some(
          (row) => row === `${form} ${detail}` || (detail === "" && row.startsWith(`${form} `)),
        ),
        `${form} ${detail}`,
      );
  }
});

/** The forms of a use the index does not reduce to a requirement at one site. */
const RESIDUAL = new Set(
  Object.entries(FORMS).flatMap(([form, kind]) => (kind === "residual" ? [form] : [])),
);

/** `f.p`'s records' forms for a body. */
function formsOf(body: string, declared = ""): string[] {
  const { formals, label } = requirementsOf(
    `${declared}function f(p) {\n${body}\n}\nf(hostValue)\nexit\n`,
  );
  return formals
    .find((formal) => label(formal.formal) === "f.p")!
    .records.map((record) => record.form);
}

test("a use whose check needs what the index does not hold is a residual: a save, a say's pacing", () => {
  const rows: readonly Row[] = [
    // (the save checks the value against its key's type, which every load and save of the key decides)
    {
      name: "a save",
      form: "",
      before: ['let old: integer = load("k", default: 0)'],
      use: 'save @ as "k"',
      site: "@",
      takes: ["integer"],
    },
    {
      name: "a say's pacing",
      form: "",
      use: 'let m = say("x", @)',
      site: 'say("x", @)',
      takes: [],
    },
  ];
  for (const row of rows)
    for (const reach of REACHES) {
      const { source, site } = caseOf(row, reach);
      const { formals, label } = requirementsOf(source);
      const at = formals
        .find((formal) => label(formal.formal) === "f.p")!
        .records.filter((record) => span(record.site) === site);
      // (beside an access that reads the value out of its carrier, which checks the carrier)
      assert.ok(
        at.some((record) => RESIDUAL.has(record.form)) &&
          at.every((record) => RESIDUAL.has(record.form) || record.form === "access"),
        source,
      );
      // (the runtime does check it there: a text fails inside the site)
      const ran = runWith(planOf(source), HOSTS.string!);
      assert.ok(ran.failure !== null && inside(ran.failure, site), `${source}: ${ran.failure}`);
    }
});

test("a store through a dependent owner relates what it stores to what the owner holds", () => {
  for (const body of [
    "    let xs = [p]\n    xs.add(1)",
    "    let xs = [p]\n    xs[0] = 1",
    "    let o = {a: p}\n    o.a = 1",
    '    p.add("word")',
  ])
    assert.ok(formsOf(body).includes("relational"), body);
});

test("a value stored where the index does not follow it is a residual, never a requirement the store alone decides", () => {
  for (const body of [
    // (`addAll` checks the list, then each element)
    "    let xs: list = []\n    xs.addAll(p)",
    "    let xs: list[integer] = []\n    xs.addAll(p)",
    // (an open written part: later reads see the stored value, which the index does not follow through the owner)
    "    let o: object = {a: 1}\n    o.a = p",
    "    let box: list[list] = [[]]\n    box[0] = p",
    // (a written type that is no one scalar kind, however it is nested)
    "    let xs: list[integer | null] = []\n    xs.add(p)",
    "    let xs: list[(integer | null) | null] = []\n    xs[0] = p",
  ]) {
    const forms = formsOf(body);
    assert.ok(
      forms.length > 0 && forms.every((form) => RESIDUAL.has(form)),
      `${body}: ${forms.join(", ")}`,
    );
  }
  // (a global's later reads are other code's)
  for (const declared of ["global g: list = []\n", "global g: (list | null) | null = null\n"]) {
    const forms = formsOf("    g = p", declared);
    assert.ok(
      forms.length > 0 && forms.every((form) => RESIDUAL.has(form)),
      `${declared}: ${forms.join(", ")}`,
    );
  }
});

test("a variable two stores decide relates the parameter to the other store: no requirement at either alone", () => {
  // `local` takes the first call's integer and the second call's text, so neither a fixed integer nor a fixed text is
  // what the body requires of `second`
  const source = [
    "function replaceValue(first, second) {",
    "    let local = first",
    "    local = second",
    "    say local",
    "}",
    "replaceValue(3, hostValue)",
    'replaceValue("word", "word")',
    "exit",
  ].join("\n");
  const { formals, label } = requirementsOf(source);
  for (const name of ["replaceValue.first", "replaceValue.second"]) {
    const records = formals.find((formal) => label(formal.formal) === name)!.records;
    assert.deepEqual(
      records.map((record) => record.form),
      ["relational"],
      name,
    );
  }
});

test("a read in a block that runs later is captured, not followed: the block runs after the call", () => {
  const { formals, label } = requirementsOf(
    "function f(p) {\n    timer async 1 s {\n        say p - 1\n    }\n}\nf(hostValue)\nexit\n",
  );
  const records = formals.find((formal) => label(formal.formal) === "f.p")!.records;
  assert.deepEqual(
    records.map((record) => record.form),
    ["captured"],
  );
});

test("the index charges its steps to the program's allowance, each use of a parameter's value included", () => {
  // the same body twice, its 50 uses reading the parameter in one and a constant variable in the other
  const body = (read: string) =>
    `function f(p) {\n    let q = 1\n${`    say ${read} - 1\n`.repeat(50)}}\nf(hostValue)\nexit\n`;
  const indexed = (source: string) => {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null);
    const program = new CoreProgram(request);
    program.index();
    const before = program.work.total;
    functionRequirements(program);
    return { request, before, units: program.work.total - before };
  };
  const reading = indexed(body("p"));
  // (each of the 50 uses of `p` visits at least its read, its operation and the operation's result)
  assert.ok(reading.units - indexed(body("q")).units >= 150, String(reading.units));
  const limited = withTestAllowance(reading.before + reading.units - 1, () => {
    const again = new CoreProgram(reading.request);
    again.index();
    return again;
  });
  assert.throws(() => functionRequirements(limited), BudgetExhausted);
});

test("an assignment to a parameter is recorded: the parameter's later reads are not its argument's alone", () => {
  const { formals, label } = requirementsOf(
    "function f(p) {\n    p = 3\n    say p - 1\n}\nf(hostValue)\nexit\n",
  );
  const records = formals.find((formal) => label(formal.formal) === "f.p")!.records;
  assert.deepEqual(records.map((record) => record.form).sort(), [
    "none",
    "operation",
    "parameter-store",
  ]);
});

/** The steps an access names as they are; every other step is a property's read. */
const STRUCTURAL: ReadonlySet<string> = new Set(["element", "entry", "index", "iteration"]);
