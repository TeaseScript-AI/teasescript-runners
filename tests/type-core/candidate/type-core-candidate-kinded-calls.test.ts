// `abs`, `mod`, `clamp`, `min`, `max` and the statistics on the candidate route (#3264, #5779): in a shape the core
// reads, their result the kind their arguments decide where the analysis knows them (V30 §13, §16), else unsettled and
// checked as the script runs; a `by:` not written as a text without interpolation refused at its call (#5767). Each
// case's answer is written from V30 and ADR 0021 before the route runs, in the four held modes.

import assert from "node:assert/strict";
import test from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { internalStep } from "../../../src/type-inference/core/projection-steps.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";

/** A run with the host values `globals`: what it says, or the code it stops with on the line holding `on`. */
interface Run {
  readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
  readonly answer:
    { readonly said: readonly string[] } | { readonly fails: string; readonly on: string };
}

interface Case {
  readonly name: string;
  readonly source: string;
  /** A compile error on the line holding `on`, the route's refusal of the call `refused`, or the runs of its plan. */
  readonly answer:
    { readonly error: string; readonly on: string } | { readonly refused: string } | readonly Run[];
}

const HOST = ["hostValue", "hostOther", "hostThird"];
/** The property names the core also uses as its own steps (`internalStep`). */
const STEP_NAMES = ["element", "entry", "index", "iteration"];
const said = (...texts: string[]): Run["answer"] => ({ said: texts });

const CASES: readonly Case[] = [
  {
    // #3928's first witness: `abs` of an integer is an integer (V30 §13), so the later store is checked (TSR058)
    name: "abs of an integer types its variable, and a later store of outside data is checked",
    source: "let a = 3\nlet r = abs(a)\nr = hostValue\nsay r\nexit\n",
    answer: [
      { globals: { hostValue: 4, hostOther: 0 }, answer: said("4") },
      {
        globals: { hostValue: 2.5, hostOther: 0 },
        answer: { fails: "TSR058", on: "r = hostValue" },
      },
    ],
  },
  {
    // #3928's second witness: a number stored after an integer widens the variable (ADR 0021 rule 1.2): no stop
    name: "abs of a number stored after an integer widens the variable",
    source: "let r = 1\nr = abs(-2.5)\nsay r\nexit\n",
    answer: [{ globals: { hostValue: 0, hostOther: 0 }, answer: said("2.5") }],
  },
  {
    // #3928's third witness: `clamp` of a number is a number, and a count takes only a whole number (ADR 0021 rule 2.2)
    name: "a count of clamp of a number is a compile error",
    source: "repeat clamp(3.0, 1, 5) {\n  say 1\n}\nexit\n",
    answer: { error: "TSV011", on: "repeat" },
  },
  {
    // #3264: an outside value may be any number, so `max` of it and 0 is any number
    name: "max of an outside value and a whole number gives the number it runs to",
    source: "say max(hostValue otherwise 1, 0)\nexit\n",
    answer: [
      { globals: { hostValue: 0.5, hostOther: 0 }, answer: said("0.5") },
      { globals: { hostValue: null, hostOther: 0 }, answer: said("1") },
    ],
  },
  {
    // #3264: `min` of a duration and outside text fails as the call runs (V30 §13)
    name: "min of a duration and outside text fails at the call",
    source: "say min(1 s, hostValue)\nexit\n",
    answer: [{ globals: { hostValue: "t", hostOther: 0 }, answer: { fails: "TSR059", on: "say" } }],
  },
  {
    // #3264: an integer place still checks `abs` of outside data
    name: "an integer place checks abs of an outside value",
    source: "let n: integer = abs(hostValue otherwise 1)\nsay n\nexit\n",
    answer: [
      { globals: { hostValue: -3, hostOther: 0 }, answer: said("3") },
      { globals: { hostValue: 0.5, hostOther: 0 }, answer: { fails: "TSR058", on: "let n" } },
    ],
  },
  {
    // `abs` of an outside text fails as the call runs (V30 §13)
    name: "abs of outside text fails at the call",
    source: "let r = abs(hostValue)\nsay r\nexit\n",
    answer: [
      { globals: { hostValue: "x", hostOther: 0 }, answer: { fails: "TSV043", on: "let r" } },
    ],
  },
  {
    name: "mod and clamp of whole numbers are whole numbers",
    source: "let n: integer = mod(7, 3) + clamp(9, 1, 5)\nsay n\nexit\n",
    answer: [{ globals: { hostValue: 0, hostOther: 0 }, answer: said("6") }],
  },
  {
    // a number among the values makes `max` a number (V30 §13), so a later text is checked
    name: "max of a whole number and a number is a number",
    source: "let r = max(1, 2.5)\nr = hostValue\nsay r\nexit\n",
    answer: [
      { globals: { hostValue: 7, hostOther: 0 }, answer: said("7") },
      {
        globals: { hostValue: "x", hostOther: 0 },
        answer: { fails: "TSR058", on: "r = hostValue" },
      },
    ],
  },
  {
    // the one-list form: the largest of whole numbers is a whole number (V30 §16)
    name: "max of a list of whole numbers is a whole number",
    source: "let xs = [3, 1, 2]\nlet m = max(xs)\nsay m\nm = hostValue\nsay m\nexit\n",
    answer: [
      { globals: { hostValue: 5, hostOther: 0 }, answer: said("3", "5") },
      {
        globals: { hostValue: 2.5, hostOther: 0 },
        answer: { fails: "TSR058", on: "m = hostValue" },
      },
    ],
  },
  {
    // #3264: a call that feeds its own result through a cycle
    name: "abs of a function's own result through recursion",
    source:
      "function f(b: boolean) {\n  if b { return 1 }\n  return abs(f(true))\n}\nlet n: integer = f(false)\nsay n\nexit\n",
    answer: [{ globals: { hostValue: 0, hostOther: 0 }, answer: said("1") }],
  },
  {
    name: "abs of a function's own number through recursion is a number",
    source:
      "function f(b: boolean) {\n  if b { return 0.5 }\n  return abs(f(true))\n}\nsay f(false)\nexit\n",
    answer: [{ globals: { hostValue: 0, hostOther: 0 }, answer: said("0.5") }],
  },
  {
    // #3264's first witness family: an argument that may be null, through a cycle
    name: "abs of a recursive result that may be null",
    source:
      "function count(flag: boolean) {\n  if flag { return 1 }\n  return abs(count(true) otherwise null)\n}\nrepeat count(false) {\n  say 1\n}\nexit\n",
    answer: [{ globals: { hostValue: 0, hostOther: 0 }, answer: said("1") }],
  },
  // #3264: a call of outside values alone still returns a number when it succeeds (V30 §13), so the
  // variable is a number and outside text stored later is checked
  ...[
    ["abs", "abs(hostValue)"],
    ["mod", "mod(hostValue, hostValue)"],
    ["clamp", "clamp(hostValue, hostValue, hostValue)"],
  ].map(([name, call]): Case => ({
    name: `${name} of outside values alone is a number`,
    source: `let r = ${call}\nr = hostOther\nsay r\nexit\n`,
    answer: [
      { globals: { hostValue: 2, hostOther: 2.5 }, answer: said("2.5") },
      {
        globals: { hostValue: 2, hostOther: "text" },
        answer: { fails: "TSR058", on: "r = hostOther" },
      },
    ],
  })),
  // #3264: with `by:` the compared property's values decide the result (V30 §16): whole numbers a
  // whole number, whose later outside store is checked; a number widens a whole-number variable (ADR 0021 rule 1.2)
  ...["min", "max"].map((name): Case => ({
    name: `${name} by a property: of whole numbers a whole number, of numbers a number`,
    source: `let n = ${name}([{n: 2}, {n: 5}], by: "n")\nlet w = 1\nw = ${name}([{n: 2.5}, {n: 2.5}], by: "n")\nsay w\nn = hostValue\nsay n\nexit\n`,
    answer: [
      { globals: { hostValue: 3, hostOther: 0 }, answer: said("2.5", "3") },
      {
        globals: { hostValue: 3.5, hostOther: 0 },
        answer: { fails: "TSR058", on: "n = hostValue" },
      },
    ],
  })),
  // #3264: `min` and `max` of outside values alone give one of the compared kinds when they succeed
  // (V30 §13, §16), so a later store of text is checked: of values, of one outside list
  ...["min", "max"].flatMap((name): Case[] => {
    const calls: readonly (readonly [string, Run["globals"]])[] = [
      [`${name}(hostValue, hostOther)`, { hostValue: 2, hostOther: 3 }],
      [`${name}(hostValue)`, { hostValue: { kind: "list", items: [2, 3] }, hostOther: 0 }],
    ];
    return calls.map(([call, globals]): Case => ({
      name: `${call} of outside data alone checks a later store`,
      source: `let r = ${call}\nr = hostThird\nsay r\nexit\n`,
      answer: [
        {
          globals: { ...globals, hostThird: "text" },
          answer: { fails: "TSR058", on: "r = hostThird" },
        },
      ],
    }));
  }),
  ...["min", "max"].map((name): Case => ({
    // a written `by:` over an outside list: its property's values decide, so a typed whole-number place checks them
    name: `${name} by a property of an outside list is checked at a typed place`,
    source: `let r: integer = ${name}(hostValue, by: "n")\nsay r\nexit\n`,
    answer: [2, 2.5].map((n) => ({
      globals: {
        hostValue: {
          kind: "list",
          items: [{ kind: "object", properties: [{ name: "n", value: n }] }],
        },
        hostOther: 0,
      },
      answer: n === 2 ? said("2") : { fails: "TSR058", on: "let r" },
    })),
  })),
  {
    // the valid uses of such a result compile and run (V30 §5, §12): a sum, a comparison, a typed whole-number place
    name: "max of outside values alone serves a sum, a comparison and a typed place",
    source:
      'let r = max(hostValue, hostOther)\nsay r + 1\nif r > 3 { say "big" }\nlet n: integer = r\nsay n\nexit\n',
    answer: [
      { globals: { hostValue: 2, hostOther: 5 }, answer: said("6", "big", "5") },
      { globals: { hostValue: 2.5, hostOther: 1 }, answer: { fails: "TSR058", on: "let n" } },
    ],
  },
  // #3264: a `by:` property named as one of the core's own steps is the property, not that step, so its
  // whole numbers make the result a whole number and a later fraction stops (V30 §16, ADR 0021 rule 1.7)
  ...STEP_NAMES.flatMap((property) =>
    ["min", "max"].map((name): Case => ({
      name: `${name} by a property named ${property} is the property's kind`,
      source: `let r = ${name}([{${property}: 2}, {${property}: 5}], by: "${property}")\nr = hostValue\nsay r\nexit\n`,
      answer: [
        { globals: { hostValue: 4, hostOther: 0 }, answer: said("4") },
        {
          globals: { hostValue: 3.5, hostOther: 0 },
          answer: { fails: "TSR058", on: "r = hostValue" },
        },
      ],
    })),
  ),
  // #3264: a `by:` whose text the compiler does not know gives the call no result rows, so the route refuses the call
  // rather than plan it unchecked: a computed text, a variable, an outside value
  ...[
    ["", '("in" + "dex")'],
    ['let p = "index"\n', "p"],
    ["", "hostValue"],
  ].flatMap(([prelude, by]) =>
    ["min", "max"].map((name): Case => {
      const call = `${name}([{index: 2, entry: 1 s}], by: ${by})`;
      return {
        name: `${name} by ${by} is refused`,
        source: `${prelude}let r = ${call}\nr = hostOther\nsay r\nexit\n`,
        answer: { refused: call },
      };
    }),
  ),
  {
    // #5779's first witness: the average of numbers is a number (V30 §16), so a later store of outside data is checked
    // there (ADR 0021 rules 1.1, 1.7)
    name: "average of whole numbers types its variable, and a later store of outside data is checked",
    source:
      'let result = average([1, 1])\nresult = hostValue\nsay "after the store", instant\nexit\n',
    answer: [
      { globals: { hostValue: 2.5, hostOther: 0 }, answer: said("after the store") },
      {
        globals: { hostValue: "bad", hostOther: 0 },
        answer: { fails: "TSR058", on: "result = hostValue" },
      },
    ],
  },
  // #5779's second witness: a `number` stored into a written `integer` is a compile error (ADR 0021 rule 1.2), and so is
  // the sum of angles, an angle (V30 §16), stored into a written `number`
  ...[
    ["let result: integer = average([1, 1])", "TSV041"],
    ["let result: number = sum([30 deg, 60 deg])", "TSV041"],
  ].map(([line, error]): Case => ({
    name: `${line} is a compile error`,
    source: `${line}\nexit\n`,
    answer: { error: error!, on: line! },
  })),
  {
    name: "the sum of whole numbers is a whole number, and a later fraction is checked",
    source: "let r = sum([1, 2])\nr = hostValue\nsay r\nexit\n",
    answer: [
      { globals: { hostValue: 4, hostOther: 0 }, answer: said("4") },
      {
        globals: { hostValue: 2.5, hostOther: 0 },
        answer: { fails: "TSR058", on: "r = hostValue" },
      },
    ],
  },
  {
    // with `by:`, the property's values decide (V30 §16): the standard deviation of durations is a duration
    name: "stddev by a property of durations is a duration, and a later number is checked",
    source: 'let r = stddev([{t: 1 s}, {t: 3 s}], by: "t")\nr = hostValue\nsay "stored"\nexit\n',
    answer: [
      { globals: { hostValue: 0, hostOther: 0 }, answer: { fails: "TSR058", on: "r = hostValue" } },
    ],
  },
  {
    // a statistic of an outside list gives one of the kinds it reads when it succeeds (V30 §16), so text is checked
    name: "sum of an outside list checks a later store",
    source: "let r = sum(hostValue)\nr = hostOther\nsay r\nexit\n",
    answer: [
      {
        globals: { hostValue: { kind: "list", items: [2, 3] }, hostOther: "text" },
        answer: { fails: "TSR058", on: "r = hostOther" },
      },
    ],
  },
  {
    // a percentage from outside is checked as the call runs: a number from 0 through 100 (V30 §16)
    name: "percentile of an outside percentage is checked at the call",
    source: "say percentile([1, 2, 3], hostValue)\nexit\n",
    answer: [
      { globals: { hostValue: 50, hostOther: 0 }, answer: said("2") },
      { globals: { hostValue: "x", hostOther: 0 }, answer: { fails: "TSV043", on: "say" } },
      { globals: { hostValue: 150, hostOther: 0 }, answer: { fails: "TSR039", on: "say" } },
    ],
  },
];

/** The line of `source` holding `text`, from 1. */
const lineOf = (source: string, text: string): number => {
  const at = source.indexOf(text);
  assert.ok(at >= 0, `no ${JSON.stringify(text)} in the source`);
  return source.slice(0, at).split("\n").length;
};

test("abs, mod, clamp, min, max and the statistics give the kind their arguments decide, in the four held modes (#3264, #5779)", () => {
  assert.ok(STEP_NAMES.every(internalStep));
  const found: string[] = [];
  for (const each of CASES)
    for (const mode of HELD_MODES) {
      const where = `${each.name} [${mode.name}]`;
      const route = mode.run(() =>
        publishedRoute([{ path: "main.tease", source: each.source }], HOST),
      );
      if (route.plan === "outside") {
        const at = route.at;
        if (
          !("refused" in each.answer) ||
          route.outside !== "this call expression" ||
          at === undefined ||
          each.source.slice(at.start, at.end) !== each.answer.refused
        )
          found.push(`${where}: refused: ${route.outside}`);
        continue;
      }
      if ("refused" in each.answer) {
        found.push(`${where}: not refused`);
        continue;
      }
      const errors = route.diagnostics.filter((d) => d.severity === "error");
      if ("error" in each.answer) {
        const { error, on } = each.answer;
        if (
          route.plan !== null ||
          !errors.some(
            (d) => d.code.startsWith(error) && d.span.start.line + 1 === lineOf(each.source, on),
          )
        )
          found.push(
            `${where}: no ${error} error on line ${lineOf(each.source, on)}: ${errors.map((d) => `${d.code}@${d.span.start.line + 1}`).join(", ") || "a plan"}`,
          );
        continue;
      }
      if (route.plan === null) {
        found.push(
          `${where}: no plan: ${errors.map((d) => `${d.code}@${d.span.start.line + 1}`).join(", ")}`,
        );
        continue;
      }
      const plan = route.plan;
      for (const run of each.answer) {
        const ran = runGlobals(plan, run.globals);
        const texts = ran.said.map((entry) => entry.text);
        const ok =
          "said" in run.answer
            ? ran.failure === null && JSON.stringify(texts) === JSON.stringify(run.answer.said)
            : ran.failure !== null &&
              ran.failure.startsWith(`${run.answer.fails}@`) &&
              each.source.slice(0, Number(ran.failure.split("@")[1]!.split(":")[0])).split("\n")
                .length === lineOf(each.source, run.answer.on);
        if (!ok)
          found.push(
            `${where} ${JSON.stringify(run.globals)}: said ${JSON.stringify(texts)}, failed ${ran.failure}`,
          );
      }
    }
  assert.deepEqual(found, []);
});
