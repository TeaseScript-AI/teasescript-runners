// #3790 (V30 §18, ADR 0021 rules 1.2, 2.1, 7): every pair of a left's type and a fallback literal's kind on the
// candidate route. A left with a written type takes a fallback of that type by type (a whole number fits a number, a
// fraction no whole number); an unwritten left takes its family, as its own store would widen it.

import assert from "node:assert/strict";
import test from "node:test";

import {
  READ_FORMS,
  type ReadForm,
} from "../../../src/type-inference/core/consumers/operations/fallback-source.js";
import { analyseCore, type Answers } from "../../../src/type-inference/core/answers.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { contentOf, summary } from "../../helpers/type-core/type-core-discharge-runtime-setup.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";

/** Each scalar written type with a literal of its kind, and that literal. */
const SCALARS: Readonly<Record<string, string>> = {
  integer: "3",
  number: "2.5",
  string: '"s"',
  boolean: "true",
  duration: "5 s",
  angle: "90 deg",
  regex: "/a/",
};

/** A fallback literal of each kind that has one, by kind. */
const FALLBACKS: Readonly<Record<string, string>> = {
  ...SCALARS,
  list: "[1]",
  set: "set[1]",
  dict: "dict{ a: 1 }",
  null: "null",
};

/** The collection written types, by the kind of their value. */
const COLLECTIONS: Readonly<Record<string, string>> = {
  list: "list[integer]",
  set: "set[integer]",
  dict: "dict[string, integer]",
};

/** The left forms, each a source whose last line is `let r = <left> otherwise <fallback>`. */
const WRITTEN_FORMS: Readonly<Record<string, (type: string) => string>> = {
  binding: (type) => `let n: ${type}? = left\nlet r = n otherwise`,
  element: (type) =>
    `let xs: list[${type}?] = [null]\nif gate {\n  xs = [null, null]\n}\nlet r = xs[0] otherwise`,
  result: (type) => `function pick: ${type}? {\n  return left\n}\nlet r = pick() otherwise`,
};

const family = (kind: string): string => (kind === "integer" ? "number" : kind);

/** Whether V30 takes a fallback of kind `fallback` after a left of kind `left`. */
function takes(left: string, fallback: string, written: boolean): boolean {
  if (fallback === "null" || fallback === left) return true;
  return written ? fallback === "integer" && left === "number" : family(fallback) === family(left);
}

interface Pair {
  readonly form: string;
  readonly left: string;
  readonly fallback: string;
  readonly source: string;
  readonly takes: boolean;
}

function pairs(): Pair[] {
  const found: Pair[] = [];
  const add = (form: string, left: string, head: string, written: boolean): void => {
    for (const [fallback, literal] of Object.entries(FALLBACKS))
      found.push({
        form,
        left,
        fallback,
        source: `${head} ${literal}\nexit\n`,
        takes: takes(left, fallback, written),
      });
  };
  for (const [form, head] of Object.entries(WRITTEN_FORMS))
    for (const left of Object.keys(SCALARS)) add(form, left, head(left), true);
  for (const [left, type] of Object.entries(COLLECTIONS))
    add("binding", left, WRITTEN_FORMS.binding!(type), true);
  for (const [left, literal] of Object.entries(SCALARS))
    add("unwritten", left, `let xs = [${literal}, null]\nlet r = xs[1] otherwise`, false);
  return found;
}

test("every pair of a left's type and a fallback's kind is taken by type after a written left and by family after an unwritten one (#3790)", (t) => {
  const wrong: string[] = [];
  const outcomes = new Map<string, string[]>();
  const all = pairs();
  for (const pair of all) {
    const route = publishedRoute([{ path: "main.tease", source: pair.source }], ["left", "gate"]);
    const errors =
      route.plan === "outside" ? [] : route.diagnostics.filter((d) => d.severity === "error");
    const outcome =
      route.plan === "outside"
        ? `refused (${route.outside})`
        : route.plan !== null
          ? "takes"
          : errors.length === 1 && errors[0]!.code === "TSV041"
            ? "refuses"
            : `errors ${errors.map((d) => d.code).join(", ")}`;
    const key = `${pair.form} ${pair.left}`;
    outcomes.set(key, [...(outcomes.get(key) ?? []), `${pair.fallback}: ${outcome}`]);
    // (no pair is refused by the route today: a refusal fails as a wrong answer does)
    if (outcome !== (pair.takes ? "takes" : "refuses"))
      wrong.push(
        `${key} otherwise ${pair.fallback}: ${outcome}, V30 ${pair.takes ? "takes" : "refuses"}`,
      );
  }
  for (const [key, each] of outcomes) t.diagnostic(`${key}: ${each.join("; ")}`);
  // Every pair of each axis is played: forms by left kinds by fallback kinds.
  const kinds = Object.keys(FALLBACKS).length;
  const scalars = Object.keys(SCALARS).length;
  assert.equal(
    all.length,
    kinds *
      (Object.keys(WRITTEN_FORMS).length * scalars + Object.keys(COLLECTIONS).length + scalars),
  );
  assert.deepEqual(wrong, []);
});

const IDENTITY = "function copy(x) { return x }\n";
const LIST = "let xs: list[integer?] = [inlet]\n";
const NAMED = "let n: integer? = inlet\n";

/**
 * One fallback of each way its source is read, its resolution's forms (`READ_FORMS`, operand first) and whether its
 * value has a written `integer?` type (`written`). `expression` selects with fallback `F`; `source` places it where the
 * row is not `let r = …`; `root`, the source's state said after `r`; `cell`, a literal's cell the host `null` stops at
 * first, checked against the kind its peers decide (V30 §12, r4-509).
 */
interface Form {
  readonly forms: readonly ReadForm[];
  readonly written: boolean;
  readonly before: string;
  readonly expression: string;
  readonly source?: (expression: string) => string;
  readonly root?: readonly [text: string, said: string];
  readonly cell?: string;
}

const NULL_N = ["${n}", "null"] as const;
const LIST_KEPT = ["${xs.length} ${xs[0]}", "1 null"] as const;

const FORMS: readonly Form[] = [
  { forms: ["binding"], written: true, before: NAMED, expression: "n otherwise F", root: NULL_N },
  {
    forms: ["parentheses", "binding"],
    written: true,
    before: NAMED,
    expression: "(n) otherwise F",
    root: NULL_N,
  },
  {
    forms: ["result"],
    written: true,
    before: "function pick: integer? {\n  return inlet\n}\n",
    expression: "pick() otherwise F",
  },
  {
    forms: ["binding"],
    written: true,
    before: "",
    expression: "n otherwise F",
    source: (expression) =>
      `function f(n: integer?) {\n  let r = ${expression}\n  say "\${r}"\n}\nf(inlet)\nexit\n`,
  },
  {
    forms: ["get", "binding"],
    written: true,
    before: LIST,
    expression: "xs.get(5, default: null) otherwise F",
    root: LIST_KEPT,
  },
  {
    forms: ["binding"],
    written: true,
    before: LIST,
    expression: "xs.get(5, default: F)",
    root: LIST_KEPT,
  },
  {
    forms: ["removal", "binding"],
    written: true,
    before: LIST,
    expression: "xs.removeFirst() otherwise F",
    // (the removal's own change, no more)
    root: ["${xs.length}", "0"],
  },
  {
    forms: ["projection", "binding"],
    written: true,
    before: LIST,
    expression: "xs[0] otherwise F",
    root: LIST_KEPT,
  },
  {
    forms: ["projection", "binding"],
    written: true,
    before: LIST,
    expression: "xs.first otherwise F",
    root: LIST_KEPT,
  },
  // (a loop variable is an unwritten binding a copy of each element stores, r4-472)
  {
    forms: ["binding"],
    written: false,
    before: LIST,
    expression: "x otherwise F",
    source: (expression) =>
      `${LIST}for x in xs {\n  let r = ${expression}\n  say "\${r}"\n}\nexit\n`,
  },
  {
    forms: ["load"],
    written: true,
    before: 'let seed: integer? = load("slot", default: null)\n',
    expression: 'load(("slot"), default: (null)) otherwise F',
  },
  // an identity call beside the read, at the root, and under its owner's edge (r4-452: per call); an unwritten copy
  {
    forms: ["binding"],
    written: true,
    before: `${IDENTITY}let marker = copy("marker")\n${NAMED}`,
    expression: "n otherwise F",
    root: NULL_N,
  },
  {
    forms: ["identity"],
    written: false,
    before: `${IDENTITY}${NAMED}`,
    expression: "copy(n) otherwise F",
    root: NULL_N,
  },
  {
    forms: ["projection", "identity"],
    written: false,
    before: `${IDENTITY}${LIST}`,
    expression: "copy(xs)[0] otherwise F",
    root: LIST_KEPT,
  },
  {
    forms: ["binding"],
    written: false,
    before: `${NAMED}let m = n\n`,
    expression: "m otherwise F",
    root: ["${m} ${n}", "null null"],
  },
  {
    forms: ["projection", "other"],
    written: false,
    before: "",
    expression: "[7, inlet][1] otherwise F",
    cell: "inlet",
  },
];

const sourceOf = (form: Form, fallback: string): string => {
  const expression = form.expression.replace(/\bF\b/, fallback);
  const root = form.root === undefined ? "" : `say "${form.root[0]}"\n`;
  return (
    form.source?.(expression) ?? `${form.before}let r = ${expression}\nsay "\${r}"\n${root}exit\n`
  );
};

test("each read form of a fallback's source is the dispatch's, and gives its written type or its family, known and from the host (#3790)", (t) => {
  const wrong: string[] = [];
  const globals = ["inlet", "replacement"];
  for (const form of FORMS) {
    const name = form.expression;
    // a whole number always; a fraction by type after a written source, by family after an inferred one
    for (const [fallback, takes] of [
      ["3", true],
      ["2.5", !form.written],
    ] as const) {
      const route = publishedRoute(
        [{ path: "main.tease", source: sourceOf(form, fallback) }],
        globals,
      );
      const outcome =
        route.plan === "outside"
          ? `refused (${route.outside})`
          : route.plan !== null
            ? "takes"
            : route.diagnostics
                .filter((d) => d.severity === "error")
                .map((d) => d.code)
                .join(", ");
      if (outcome !== (takes ? "takes" : "TSV041")) wrong.push(`${name}, ${fallback}: ${outcome}`);
    }
    // from the host, where the left is `null`: the forms the resolution took and the check the plan emits, both at this
    // operation, and the runs, which leave the source as it was
    const source = sourceOf(form, "replacement");
    const at = source.indexOf("replacement");
    const operation = form.expression.replace(/\bF\b/, "replacement");
    const start = source.indexOf(operation);
    const request = coreRequest([{ path: "main.tease", source }], globals);
    const forms = request === null ? [] : fallbackForms(analyseCore(request), at);
    t.diagnostic(`${forms.join(" > ")}: ${name}`);
    if (JSON.stringify(forms) !== JSON.stringify([form.forms]))
      wrong.push(`${name}: forms ${JSON.stringify(forms)}`);
    const route = publishedRoute([{ path: "main.tease", source }], globals);
    if (route.plan === "outside" || route.plan === null) {
      wrong.push(`${name}, host: ${route.plan === null ? "no plan" : route.outside}`);
      continue;
    }
    const guard = form.written ? "integer" : "integer|number";
    const check = `fallbackCheck ${operation.includes(" otherwise ") ? "binary" : "call"}@${start}:${start + operation.length} ${guard}`;
    if (!contentOf(route.plan).includes(check))
      wrong.push(`${name}, host: checks ${JSON.stringify(contentOf(route.plan))}`);
    // (a fraction after an inferred source passes its family and stops at the unwritten `r`'s store, whose whole number
    // it widens no further, ADR 0021 rule 1.2)
    const cell = form.cell === undefined ? null : source.indexOf(form.cell);
    for (const [value, said, failure] of (
      [
        [3, ["3", ...(form.root === undefined ? [] : [form.root[1]])], null],
        ["s", [], `TSR058@${at}:${at + "replacement".length}`],
        [
          2.5,
          [],
          form.written
            ? `TSR058@${at}:${at + "replacement".length}`
            : `TSR058@${start}:${at + "replacement".length}`,
        ],
      ] as const
    ).flatMap(([value, said, failure], index) =>
      cell === null
        ? [[value, said, failure] as const]
        : // (the cell stops before `replacement` is read: one run says it)
          index === 0
          ? [[value, [], `TSR058@${cell}:${cell + form.cell!.length}`] as const]
          : [],
    )) {
      const result = firstStop(route.plan, { globals: { inlet: null, replacement: value } });
      const ran = summary(result.events, result.status);
      if (JSON.stringify(ran.said) !== JSON.stringify(said) || (ran.failure ?? null) !== failure)
        wrong.push(
          `${name}, host ${value}: said ${JSON.stringify(ran.said)}, failed ${ran.failure}`,
        );
    }
  }
  // every form the dispatch names is taken by some row
  assert.deepEqual(new Set(FORMS.flatMap((form) => form.forms)), new Set(READ_FORMS));
  assert.deepEqual(wrong, []);
});

/** The read forms each fallback rule of the analysis names at the fallback that starts at `at`, one list per rule. */
function fallbackForms(answers: Answers, at: number): (readonly string[])[] {
  const found = new Map<string, readonly string[]>();
  for (const diagnostic of answers.diagnostics)
    if ("rule" in diagnostic && diagnostic.rule.rule === "fallback" && diagnostic.site.start === at)
      found.set(JSON.stringify(diagnostic.rule.forms), diagnostic.rule.forms);
  return [...found.values()];
}
