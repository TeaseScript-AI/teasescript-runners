// The declaration of the place a store writes: a compound assignment's or a `global`'s (#2816), a checked store into a
// `for` loop's variable or into a place that no declaration holds (#3874), and a block's store into its function's
// parameter (#6997).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { coreOutcome } from "../../../src/type-inference/core/backend.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { SWEEP } from "../../helpers/sweep.js";
import { script } from "../../helpers/type-core/row-guard-records.js";
import {
  candidate,
  inBothOrders,
  runWith,
} from "../../helpers/type-core/type-core-candidate-setup.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { MODES, inMode } from "../../helpers/type-core-oracles-modes.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/**
 * The route past the slice's syntax and answers (`coreOutcome(request, "past")`), as the research measurements run it:
 * the real route still refuses both forms by their syntax (steps 2c and 2e). A compound assignment's place is its
 * store's (`storePlace`), and a store into a `global` resolves to the `global` statement: each source gives a plan in
 * every mode. A `global`'s check is today's plan's (`"checks"`), but for a part's label, which differs from today's for a
 * `let`'s part alike (`"types"`); what a compound assignment's check holds is step 2c's to settle (here it differs from
 * today's plan), so it is not compared (`null`).
 */
const ROWS: readonly (readonly [string, string, "checks" | "types" | null])[] = [
  ["a compound assignment", "let n = 0\nn += hostValue\nsay n\nexit\n", null],
  [
    "a compound assignment in a function",
    "function f {\n  let n = 0\n  n += hostValue\n  say n\n}\nf()\nexit\n",
    null,
  ],
  [
    "a top-level `let`'s compound assignment in a function",
    "let n = 0\nfunction f {\n  n += hostValue\n}\nf()\nsay n\nexit\n",
    null,
  ],
  ["an indexed compound assignment", "let xs = [1]\nxs[0] += hostValue\nsay xs\nexit\n", null],
  ["a store into a `global`", "global g = 0\ng = hostValue\nsay g\nexit\n", "checks"],
  [
    "a store into a `global` in a function",
    "global g = 0\nfunction f {\n  g = hostValue\n}\nf()\nsay g\nexit\n",
    "checks",
  ],
  // (a receiver in parentheses, at the root and below it)
  [
    "a store into a `global`'s property through parentheses",
    "global g = {n: 0}\n(g).n = hostValue\nsay g\nexit\n",
    "types",
  ],
  [
    "a store into a `global`'s element through parentheses below the root",
    "global g = {xs: [1]}\n(g.xs)[0] = hostValue\nsay g\nexit\n",
    "types",
  ],
  [
    "a compound assignment of a `global`'s property through parentheses",
    "global g = {n: 0}\n(g).n += hostValue\nsay g\nexit\n",
    null,
  ],
];

for (const [name, source, compared] of ROWS)
  test(`a store's declaration resolves on the research route: ${name}`, () => {
    const files = [{ path: "main.tease", source }];
    const options = { globals: ["hostValue"] };
    const today = compileProject(files, options);
    assert.ok(today.plan !== null, name);
    for (const mode of MODES) {
      const compiled = inMode(mode, () =>
        compileProjectWithBackend(files, options, {
          name: "core",
          analyze: (request) => coreOutcome(request, "past"),
        }),
      );
      const where = `${name} in ${JSON.stringify(mode)}`;
      assert.ok(compiled.plan !== null, where);
      const checks = (plan: NonNullable<typeof today.plan>) =>
        planCheckList(plan).map((check) =>
          compared === "types" ? { ...check, place: undefined } : check,
        );
      if (compared !== null) assert.deepEqual(checks(compiled.plan), checks(today.plan), where);
    }
  });

/*
 * A checked store, never thrown in any held mode: through a loop's variable (#3874, #3762, #1616) answered; into a
 * host global's part refused by `NO_DECLARATION` (#4027); else its stated plan or errors. CI compiles a sample covering
 * every axis (`covering`).
 */
const NO_DECLARATION = "a store into a place that no declaration of the slice holds";
/** #2727's refusal of a store of outside data the gate records as unproved (`unprovedOutsideStores`). */
const OUTSIDE_DATA = "a store of outside data that the analysis cannot show fits its place";

/** The refusal of a check a loop's store into its variable owes (`runtimeChecks`, `iterates`). */
const LOOP_CHECK = "a check of a loop variable";
type Expect =
  | "refused"
  | "loop check"
  | "outside refused"
  | "answered"
  | "plan"
  | "errors"
  | "TSV004"
  | "TSV012"
  | "TSV041";
/** The sentence of each refusal a row expects. */
const REFUSALS: Partial<Record<Expect, string>> = {
  refused: NO_DECLARATION,
  "loop check": LOOP_CHECK,
};
/** What an `answered` row may give, closed: a plan, compile errors, or a refusal by one of these sentences. */
const ANSWERED: ReadonlySet<string> = new Set([OUTSIDE_DATA]);

/** A loop's form around elements of a text: the lines before it, the lines that open it and those that close it. */
const FORMS: Readonly<
  Record<string, (element: string) => readonly [string[], string[], string[]]>
> = {
  "over a list": (element) => [[`let xs = [${element}]`], ["for x in xs {"], ["}"]],
  "over a range": () => [[], ["for x in 0..2 {"], ["}"]],
  "two variables over a list": (element) => [
    [`let xs = [${element}]`],
    ["for i, x in xs {"],
    ["}"],
  ],
};
const indent = (lines: readonly string[], by = "  "): string[] => lines.map((line) => by + line);
const NESTS: Readonly<Record<string, (body: readonly string[]) => readonly string[]>> = {
  directly: (body) => body,
  "in a switch's case": (body) => [
    "switch hostValue {",
    "  case 1 {",
    ...indent(body, "    "),
    "  }",
    "}",
  ],
  "in a switch's default": (body) => [
    "switch hostValue {",
    "  case 1 {",
    "  }",
    "  default {",
    ...indent(body, "    "),
    "  }",
    "}",
  ],
  "in a while": (body) => ["while true {", ...indent(body), "  break", "}"],
  "in an if": (body) => ["if hostValue != null {", ...indent(body), "}"],
  "in an else": (body) => ["if hostValue == null {", "} else {", ...indent(body), "}"],
  "in an else if": (body) => [
    "if hostValue == null {",
    "} else if hostValue != 1 {",
    ...indent(body),
    "}",
  ],
  "in a repeat": (body) => ["repeat 1 {", ...indent(body), "}"],
  "in an inner loop": (body) => ["for y in [1] {", ...indent(body), "}"],
};
/** What is stored into: the loop's element, and the target that reaches its integer. */
const TARGETS: Readonly<Record<string, readonly [string, string]>> = {
  "the variable": ["1", "x"],
  "its property": ["{n: 1}", "x.n"],
  "its element": ["[1]", "x[0]"],
  "a deeper path": ["{n: [1]}", "x.n[0]"],
};
const STORES: Readonly<Record<string, string>> = { plain: "=", adding: "+=", subtracting: "-=" };
const VALUES: Readonly<Record<string, readonly [string[], string]>> = {
  "known and fitting": [[], "2"],
  "known, of another kind": [[], '"a"'],
  "from outside": [[], "hostValue"],
  "typed, with a fallback": [["let t: integer? = hostValue"], "t otherwise 3"],
};

/**
 * A loop row's expectation, from its form and value: over a list's two variables TSV012 (V30 §23), but a store of
 * outside data may be refused by #2727's sentence first.
 */
function loopExpect(form: string, value: string): Expect {
  if (form === "two variables over a list")
    return value === "from outside" ? "outside refused" : "TSV012";
  if (value === "from outside") return "answered";
  return value === "known, of another kind" ? "errors" : "plan";
}

interface PlaceRow {
  readonly name: string;
  readonly source: string;
  readonly expect: Expect;
  /** Where a `TSV041` row's error stands: the fallback's element of another type, the fallback where only a `null` is. */
  readonly fallbackAt?: string;
  /** The row's value on each axis of its family, which the CI sample covers. */
  readonly axes?: Readonly<Record<string, string>>;
}

const LOOP_ROWS: readonly PlaceRow[] = Object.entries(FORMS).flatMap(([form, around]) =>
  Object.entries(NESTS).flatMap(([nest, nested]) =>
    Object.entries(TARGETS)
      .filter(([target]) => form !== "over a range" || target === "the variable")
      .flatMap(([target, [element, place]]) =>
        Object.entries(STORES).flatMap(([store, operator]) =>
          Object.entries(VALUES).flatMap(([value, [before, text]]): PlaceRow[] => {
            const expect = loopExpect(form, value);
            const [lines, open, close] = around(element);
            const body = nested([`${place} ${operator} ${text}`]);
            return [
              {
                name: `a ${store} store of a value ${value} into ${target} of a loop ${form}, ${nest}`,
                source: [
                  ...before,
                  ...lines,
                  ...open,
                  ...indent([...body, `say ${place}`]),
                  ...close,
                  "",
                ].join("\n"),
                expect,
                axes: { form, nest, target, store, value },
              },
            ];
          }),
        ),
      ),
  ),
);

/** #4027: a written list type with a list fallback stored into a host global's part, directly or through a temporary. */
const HOST_TARGETS: readonly (readonly [string, Expect])[] = [
  ["hostValue[0]", "refused"],
  ["hostValue.p", "refused"],
  ["hostValue.p[0]", "refused"],
  ["hostValue[0].p", "refused"],
  ["hostValue[hostValue]", "refused"],
  ["(hostValue).p", "refused"],
  ["(hostValue[0]).p", "refused"],
  ["hostValue", "TSV004"],
];
const SEEDS: readonly (readonly [string, string])[] = [
  ["list[boolean]", "[true]"],
  ["list[boolean]", "[]"],
  ["list[integer]", "[1]"],
  ["list[string]", '["a"]'],
  ["list[list[boolean]]", "[[true]]"],
  ["list[boolean]", "hostValue"],
  ["list[integer]", "hostValue"],
  ["list[string]", "hostValue"],
  ["list[list[boolean]]", "hostValue"],
  ["list[boolean]?", "hostValue"],
];
const HOST_ROWS: readonly PlaceRow[] = HOST_TARGETS.flatMap(([place, expect]) =>
  SEEDS.flatMap(([type, seed]) =>
    ["[null]", "[1]", "[[null]]"].flatMap((fallback) =>
      [false, true].map((temporary): PlaceRow => ({
        name: `a ${type} from ${seed} with the fallback ${fallback} into ${place}${temporary ? ", through a temporary" : ""}`,
        source: [
          `let seed: ${type} = ${seed}`,
          ...(temporary
            ? [`let y = seed otherwise ${fallback}`, `${place} = y`]
            : [`${place} = seed otherwise ${fallback}`]),
          "",
        ].join("\n"),
        // (a fallback of the written type owes no check, as #4027's controls; a `.p` store checks that the host object
        // has `p`, V30 §15. A literal seed is never `null`, so the store owes no check (#3976): a fallback of another
        // type is V30 §18's error, a `null` where the written element takes none included (ADR 0021 rule 1.3,
        // r4-484), after an empty list too, #5008)
        expect:
          expect !== "refused"
            ? expect
            : type === "list[integer]" && fallback === "[1]"
              ? "plan"
              : fallback === "[null]" || (type === "list[list[boolean]]" && fallback === "[[null]]")
                ? "TSV041"
                : seed === "hostValue"
                  ? "refused"
                  : "TSV041",
        fallbackAt:
          fallback === "[1]"
            ? "1"
            : type === "list[list[boolean]]" && fallback === "[[null]]"
              ? fallback
              : "[null]",
        axes: { place, seed: `${type} ${seed}`, fallback, way: String(temporary) },
      })),
    ),
  ),
);
/** #4027's controls, which plan on both engines. */
const HOST_CONTROLS: readonly PlaceRow[] = ["hostValue[0]", "hostValue.p"].flatMap((place) =>
  [
    ["the typed list alone", "let seed: list[boolean] = [true]", "seed"],
    ["a null fallback", "let seed: list[boolean] = [true]", "seed otherwise null"],
    ["an untyped list", "let seed = [true]", "seed otherwise [null]"],
    ["a literal with a list fallback", "", "[true] otherwise [null]"],
  ].map(([what, line, value]): PlaceRow => ({
    name: `${what} into ${place}`,
    source: `${line}\n${place} = ${value}\n`,
    expect: "plan",
  })),
);

/** The issues' and the plan rounds' sources whose form the generated rows do not hold. */
const WITNESS_ROWS: readonly PlaceRow[] = [
  {
    name: "a store into a loop's variable after a save of it",
    source: 'for x in [1] {\n  save x as "value"\n  x = hostValue\n  say x\n}\n',
    expect: "answered",
  },
  {
    name: "#3874: an element store four blocks deep in a loop over a written typed list",
    source:
      "let rows: list[list[integer]] = [[1]]\nlet k = 1\nlet c = true\nfor row in rows {\n  switch k {\n    case 1 {\n      while true {\n        if c {\n          repeat 1 {\n            row[0] = hostValue\n          }\n        }\n        break\n      }\n    }\n  }\n  say row.join()\n}\n",
    expect: "answered",
  },
  {
    name: "#3874: two stores into a tested dict's value variable",
    source:
      "let d = hostValue\nif d is dict {\n  for k, row in d {\n    row = 2\n    row = hostValue\n  }\n}\n",
    expect: "loop check",
  },
  {
    name: "#3874: a store of a read through the loop's variable into it",
    source:
      'for o in [{n: 1, inner: {inner: {n: "bad"}}}] {\n  repeat 2 {\n    o = o.inner\n  }\n  say o.n\n}\n',
    expect: "answered",
  },
  {
    name: "#1616: a store into a property of a loop's variable over a list read through copies",
    source:
      'let a={f: [{r: [1]}]}\nlet w={q: a}\nlet b=w\n\nfor x in b.q.f { x.r=hostValue }\n\nsay "AFTER"\n',
    expect: "answered",
  },
];

/** The candidate route's answer to a source in one held mode: what it threw, the refusal's sentence, or its plan and errors. */
interface RouteAnswer {
  readonly threw?: string;
  readonly outside?: string;
  readonly plan?: boolean;
  readonly errors?: readonly string[];
  /** Each error as `code «its span's text»`. */
  readonly sites?: readonly string[];
}

function routeAnswer(source: string): RouteAnswer {
  try {
    const route = publishedRoute([{ path: "main.tease", source }], ["hostValue"]);
    // EVIDENCE: invariant: `publishedRoute` writes a plan with the compiler's diagnostics, or the construct it rejects.
    const text = JSON.parse(route.text) as {
      outside?: string;
      diagnostics?: readonly {
        severity: string;
        code: string;
        span: { start: { offset: number }; end: { offset: number } };
      }[];
    };
    if (route.plan === "outside") return { outside: text.outside! };
    const errors = (text.diagnostics ?? []).filter((each) => each.severity === "error");
    return {
      plan: route.plan !== null,
      errors: errors.map((each) => each.code),
      sites: errors.map(
        (each) => `${each.code} «${source.slice(each.span.start.offset, each.span.end.offset)}»`,
      ),
    };
  } catch (error) {
    return { threw: String(error) };
  }
}

/**
 * A sweep's CI sample: in its order, each row that brings a value of an axis or an expectation the rows before it lack,
 * so that every value of every axis and every expectation is compiled; the whole sweep where `SWEEP` holds.
 */
function covering(rows: readonly PlaceRow[]): readonly PlaceRow[] {
  if (SWEEP) return rows;
  const seen = new Set<string>();
  return rows.filter((row) => {
    const marks = [
      `expect ${row.expect}`,
      ...Object.entries(row.axes ?? {}).map(([axis, value]) => `${axis} ${value}`),
    ];
    const fresh = marks.some((mark) => !seen.has(mark));
    for (const mark of marks) seen.add(mark);
    return fresh;
  });
}

/** The failures of one row in the held modes. */
function placeFailures(row: PlaceRow): string[] {
  return HELD_MODES.flatMap((mode): string[] => {
    const answer = mode.run(() => routeAnswer(script(row.source)));
    const at = `${row.name} [${mode.name}]`;
    if (answer.threw !== undefined) return [`${at}: threw ${answer.threw}`];
    if (row.expect === "answered")
      return answer.outside === undefined
        ? answer.plan === true || (answer.errors ?? []).length > 0
          ? []
          : [`${at}: no plan and no error`]
        : ANSWERED.has(answer.outside)
          ? []
          : [`${at}: refused: ${answer.outside}`];
    if (row.expect === "outside refused")
      return answer.outside === OUTSIDE_DATA ||
        (answer.outside === undefined && (answer.errors ?? []).includes("TSV012"))
        ? []
        : [
            `${at}: neither TSV012 nor refused for its outside data: ${
              answer.outside ??
              (answer.errors?.length ? `errors ${answer.errors.join(", ")}` : "a plan")
            }`,
          ];
    const refusal = REFUSALS[row.expect];
    if (refusal !== undefined)
      return answer.outside === refusal
        ? []
        : [`${at}: not refused by "${refusal}": ${answer.outside ?? "answered"}`];
    if (answer.outside === NO_DECLARATION) return [`${at}: refused by its sentence`];
    if (answer.outside !== undefined) return [`${at}: refused: ${answer.outside}`];
    const errors = answer.errors ?? [];
    const fallbackError = (answer.sites ?? []).includes(`TSV041 «${row.fallbackAt}»`);
    const fits =
      row.expect === "plan"
        ? answer.plan === true && errors.length === 0
        : answer.plan === false &&
          errors.length > 0 &&
          (row.expect === "errors" || errors.includes(row.expect)) &&
          (row.expect !== "TSV041" || fallbackError);
    return fits
      ? []
      : [
          `${at}: ${answer.plan ? "a plan" : `errors ${(answer.sites ?? []).join(", ")}`}, not ${row.expect}`,
        ];
  });
}

test("a checked store into a loop's variable is answered or refused by name, and one into a place no declaration holds is refused by name, in every held mode, never thrown", () => {
  const rows = [...LOOP_ROWS, ...HOST_ROWS, ...HOST_CONTROLS, ...WITNESS_ROWS];
  // (every combination once: 2 forms by 4 targets, and the range by its variable, by the nests, stores and values; the
  // host targets by the seeds, fallbacks and ways)
  assert.equal(LOOP_ROWS.length, (2 * 4 + 1) * 9 * 3 * 4);
  assert.equal(HOST_ROWS.length, 8 * 10 * 3 * 2);
  assert.equal(new Set(rows.map((row) => row.name)).size, rows.length);
  assert.equal(new Set(rows.map((row) => row.source)).size, rows.length);
  const run = [...covering(LOOP_ROWS), ...covering(HOST_ROWS), ...HOST_CONTROLS, ...WITNESS_ROWS];
  const failures = run.flatMap(placeFailures);
  assert.deepEqual(failures, [], failures.join("\n"));
});

test("a store into a dict loop's value variable plans with its check, the loop changing a copy (V30 §23, ADR 0021 rule 1.7, #5024)", () => {
  const loop =
    'for key, row in rows {\n  row[0] = hostValue\n  say row[0]\n}\nsay rows["a"][0]\nexit\n';
  const calls = 'function f(p) {\n  let local = p\n  say local + local\n}\nf(2)\nf("x")\n';
  for (const lines of [
    "let rows: dict[string, list[integer]] = dict{a: [1]}\n",
    "let rows = dict{a: [1]}\n",
  ]) {
    const source = `${lines}${loop}`;
    const { plan } = inBothOrders(() => candidate(source));
    assert.ok(plan !== null, source);
    assert.deepEqual(
      planCheckList(plan).map(({ type, place }) => ({ type, place })),
      [{ type: "integer", place: "an element of 'row'" }],
      source,
    );
    const ran = (hostValue: number | string) => {
      const { status, says, failure } = runWith(plan, hostValue);
      return { status, says, failure: failure?.split("@")[0] ?? null };
    };
    assert.deepEqual(ran(2), { status: "halted", says: ["2", "1"], failure: null }, source);
    assert.deepEqual(ran("x"), { status: "failed", says: [], failure: "TSR058" }, source);
  }
  // (after a function whose calls the route proves together, the store keeps its place and the program its plan)
  const after = `${calls}let rows: dict[string, list[integer]] = dict{a: [1]}\n${loop}`;
  assert.ok(inBothOrders(() => candidate(after)).plan !== null, after);
});

/** A function `f(x, y)` whose store `x = y` stands in `block`, a block's opening line, or in its body where it is null. */
const blockStore = (block: string | null, parameter = "x", calls = "f(1, hostValue)"): string =>
  block === null
    ? `function f(${parameter}, y) {\n  wait 2 ms\n  x = y\n  say x, instant\n}\n${calls}\nexit\n`
    : `function f(${parameter}, y) {\n  ${block} {\n    x = y\n    say x, instant\n  }\n}\n${calls}\nwait 9 ms\nexit\n`;

/** Each block's store and its twin in the body, which V30 §14 and ADR 0024 make one store into one call's parameter. */
const BLOCK_TWINS: readonly (readonly [name: string, block: string, twin: string])[] = [
  [
    "a written parameter in a timer's block",
    blockStore("timer async 2 ms", "x: integer"),
    blockStore(null, "x: integer"),
  ],
  ["an unwritten parameter in a timer's block", blockStore("timer async 2 ms"), blockStore(null)],
  [
    "two calls of one kind",
    blockStore("timer async 2 ms", "x", "f(1, hostValue)\nf(2, hostValue)"),
    blockStore(null, "x", "f(1, hostValue)\nf(2, hostValue)"),
  ],
  [
    "two calls the parameter's value tells apart",
    blockStore("timer async 2 ms", "x", 'f(1, hostValue)\nf("none", hostValue)'),
    blockStore(null, "x", 'f(1, hostValue)\nf("none", hostValue)'),
  ],
  ["a permanent button's block", blockStore('showPermanentButton "Apply"'), blockStore(null)],
  ["a media's block", blockStore('playAudio async "chime.mp3"'), blockStore(null)],
  [
    "a block inside a block",
    blockStore("timer async 2 ms {\n    timer async 2 ms").replace("  }\n}", "  }\n  }\n}"),
    blockStore(null),
  ],
  // (calls that owe unlike checks: refused alike, #6305)
  [
    "a call of outside data beside a literal's",
    blockStore("timer async 2 ms", "x", "f(previous, hostValue)\nf(1, hostValue)"),
    blockStore(null, "x", "f(previous, hostValue)\nf(1, hostValue)"),
  ],
];

/** The route's answer to a source in the current mode: its refusal's sentence, or its checks and diagnostics' codes. */
function twinAnswer(source: string): string {
  const route = publishedRoute([{ path: "main.tease", source }], ["hostValue", "previous"]);
  if (route.plan === "outside") return `refused: ${route.outside}`;
  const checks =
    route.plan === null
      ? []
      : planCheckList(route.plan).map((check) => `${check.field} ${check.type} ${check.place}`);
  return JSON.stringify({
    checks,
    diagnostics: route.diagnostics.map((each) => `${each.severity} ${each.code}`),
  });
}

test("a store in a block into its function's parameter answers as the same store in the body does, in every held mode (V30 §14, ADR 0024, #6997)", () => {
  const apart = MODES.flatMap((mode) =>
    inMode(mode, () => {
      // (one compile per source and mode: several rows share a twin)
      const answers = new Map<string, string>();
      const answer = (source: string): string => {
        const known = answers.get(source) ?? twinAnswer(source);
        answers.set(source, known);
        return known;
      };
      return BLOCK_TWINS.flatMap(([name, block, twin]) => {
        const [blocked, plain] = [answer(block), answer(twin)];
        return blocked === plain ? [] : [`${name} ${JSON.stringify(mode)}: ${blocked} / ${plain}`];
      });
    }),
  );
  assert.deepEqual(apart, []);
});
