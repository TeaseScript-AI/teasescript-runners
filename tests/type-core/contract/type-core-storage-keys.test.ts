import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend, compileSource } from "../../../src/compiler.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import type { Diagnostic } from "../../../src/diagnostics.js";
import type { TypePlan } from "../../../src/plan/model.js";
import { typePlan } from "../../../src/type-plans.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { coreOutcome } from "../../../src/type-inference/core/backend.js";
import {
  declarations,
  SliceIndex,
} from "../../../src/type-inference/core/check-result/slice-index.js";
import { storageKeyDiagnostics } from "../../../src/type-inference/core/check-result/storage.js";
import { Contracts } from "../../../src/type-inference/core/check-result/store-contracts.js";
import { staticTypeOfPlan } from "../../../src/type-inference/core/storage/plan-types.js";
import { VALUE_KIND_NAMES } from "../../../src/values/value-kinds.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

// ADR 0021 rules 6.2 and 6.3 on the core's research route (`coreOutcome(request, "past")`, past the slice's syntax,
// which still refuses a repeated key and a `null` default): each rule's own sentence is a test's criterion, and every
// expectation is read from it, never from a checker. Every source is compared in the four modes.

const RESEARCH = {
  name: "core" as const,
  analyze: (request: Parameters<typeof coreOutcome>[0]) => coreOutcome(request, "past"),
};

/** An error as a test names it: its line, the rule its sentence states, and the earlier load's line it names. */
type Found = readonly [
  line: number,
  rule: "declared" | "agreement" | "null" | "default",
  names?: string,
];

/** The errors of a project's files on the research route, in each mode alike, `main.tease`'s and another file's. */
function errors(files: Readonly<Record<string, string>>): readonly (readonly [string, ...Found])[] {
  const project = Object.entries(files).map(([path, source]) => ({ path, source }));
  const runs = MODES.map((mode) =>
    inMode(mode, () => {
      const result = compileProjectWithBackend(project, { globals: ["hostValue"] }, RESEARCH);
      return result.diagnostics
        .filter((diagnostic) => diagnostic.severity === "error")
        .map((diagnostic): readonly [string, ...Found] => {
          const line = diagnostic.span.start.line + 1;
          const message = diagnostic.message;
          const file = diagnostic.path;
          const names = /on (line \d+(?: of [\w./]+)?)/.exec(message)?.[1];
          if (/is declared as .*, so it cannot be declared as/.test(message))
            return [file, line, "declared", names!];
          if (
            /is loaded (as .*, so it cannot be loaded as|on .* and here with defaults that do not agree)/.test(
              message,
            )
          )
            return [file, line, "agreement", names!];
          if (message.startsWith("default: null needs a declared type"))
            return [file, line, "null"];
          assert.equal(diagnostic.code, "TSV041", message);
          return [file, line, "default"];
        });
    }),
  );
  for (const run of runs.slice(1)) assert.deepEqual(run, runs[0], "the four modes differ");
  return runs[0]!;
}

/** The storage rules' comparisons for `source`, in units charged (`messageWork`). */
function agreementWork(source: string): number {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  const answers = analyseCore(request);
  const index = new SliceIndex(request.files.map((file) => file.program));
  const contracts = new Contracts(answers, index, declarations(answers, index));
  let comparisons = 0;
  const charge = answers.messageWork.bind(answers);
  answers.messageWork = (units: number) => {
    comparisons += units;
    charge(units);
  };
  storageKeyDiagnostics(answers, index, ["main.tease"], (load) => contracts.expected(load));
  return comparisons;
}

/** The errors of one source as `main.tease`, without the file. */
function errorsOf(source: string): readonly Found[] {
  return errors({ "main.tease": source }).map(([, ...found]) => found);
}

test('6.2, "a key written as one string literal without ${...}, also in parentheses": only such a key joins its loads', () => {
  assert.deepEqual(
    errorsOf('let a = load((("k")), default: 0)\nlet b = load("k", default: "t")\nexit\n'),
    [[2, "agreement", "line 1"]],
  );
  // (each key computed at runtime equals "k" when the script runs: rule 6.2 gives its load unknown type)
  for (const computed of [
    'let k = "k"\nlet a = load(k',
    'let s = ""\nlet a = load("k${s}"',
    'let s = ""\nlet a = load("k" + s',
  ])
    assert.deepEqual(
      errorsOf(`${computed}, default: 0)\nlet b = load("k", default: "t")\nexit\n`),
      [],
      computed,
    );
  // (nor does such a key's typed load declare "k": the literal key's `null` default stays without a declared type)
  for (const computed of [
    'let k = "k"\nlet a: integer = load(k',
    'let s = ""\nlet a: integer = load("k${s}"',
  ])
    assert.deepEqual(
      errorsOf(`${computed}, default: 0)\nlet b = load("k", default: null)\nexit\n`),
      [[3, "null"]],
      computed,
    );
});

test('6.2, "the declared type of the variable it starts or is assigned to": a typed let, global and assignment declare, and no place a load only lands in', () => {
  for (const declaring of [
    'let a: integer = load("k", default: 0)',
    'global a: integer = load("k", default: 0)',
    'let a: integer = 0\na = load("k", default: 0)',
    'let a: integer = 0\na = (load("k", default: 0))',
  ])
    assert.deepEqual(
      errorsOf(
        `${declaring}\nlet b = load("k", default: null)\nlet c = load("k", default: 1)\nexit\n`,
      ),
      [],
      declaring,
    );
  // (an argument for a written parameter, a `return` under a written result type and a nested literal's element are
  // places a load lands in, not variables: none declares the key, so the later `null` default is an error, #2923)
  for (const [landing, lines] of [
    ['function f(v: integer) {\n  say v\n}\nf(load("k", default: 0))', 4],
    ['function g: integer {\n  return load("k", default: 0)\n}', 3],
    ['let xs: list[list[integer]] = [[load("k", default: 0)]]', 1],
  ] as const)
    assert.deepEqual(
      errorsOf(`${landing}\nlet b = load("k", default: null)\nexit\n`),
      [[lines + 1, "null"]],
      landing,
    );
});

test('6.2, "or else as the type another load of the key declares, in any file, function, or handler, reachable or not"', () => {
  const declaring = 'let a: integer = load("k", default: 0)';
  const nullLoad = 'let b = load("k", default: null)';
  assert.deepEqual(errorsOf(`${nullLoad}\n${declaring}\nexit\n`), []);
  assert.deepEqual(errorsOf(`${nullLoad}\nexit\nfunction f {\n  ${declaring}\n}\n`), []);
  assert.deepEqual(errorsOf(`${nullLoad}\ntimer async 10 s {\n  ${declaring}\n}\nexit\n`), []);
  assert.deepEqual(
    errors({ "main.tease": `${nullLoad}\nexit\n`, "other.tease": `${declaring}\nexit\n` }),
    [],
  );
  // (the control: without the declaration, the load's `null` default is an error)
  assert.deepEqual(errorsOf(`${nullLoad}\nexit\n`), [[1, "null"]]);
});

test('6.2, "A default that is a variable with a written type gives that written type"', () => {
  assert.deepEqual(
    errorsOf(
      'let d: number = 1\nlet a = load("k", default: d)\nlet b = load("k", default: "x")\nexit\n',
    ),
    [[3, "agreement", "line 2"]],
  );
  const result = compileProjectWithBackend(
    [
      {
        path: "main.tease",
        source:
          'let d: number = 1\nlet a = load("k", default: d)\nlet b = load("k", default: "x")\nexit\n',
      },
    ],
    { globals: ["hostValue"] },
    RESEARCH,
  );
  assert.match(result.diagnostics[0]!.message, /is loaded as a number on line 2/);
});

test('6.2, "two loads that declare different types are an error that names both"', () => {
  assert.deepEqual(
    errorsOf(
      'let a: integer = load("k", default: 0)\nlet b: number = load("k", default: 0)\nexit\n',
    ),
    [[2, "declared", "line 1"]],
  );
  assert.deepEqual(
    errorsOf(
      'let a: integer = load("k", default: 0)\nlet b: integer = load("k", default: 1)\nexit\n',
    ),
    [],
  );
  assert.deepEqual(
    errorsOf(
      'let a: integer | string = load("k", default: 0)\nlet b: string | integer = load("k", default: 1)\nexit\n',
    ),
    [],
  );
});

test('6.2, "without a declared type for the key, `default: null` is an error that names the fix"', () => {
  const result = compileProjectWithBackend(
    [{ path: "main.tease", source: 'let b = load("k", default: null)\nexit\n' }],
    { globals: ["hostValue"] },
    RESEARCH,
  );
  assert.equal(result.plan, null);
  assert.equal(
    result.diagnostics[0]!.message,
    "default: null needs a declared type. Store the load directly in a variable, and put the type before '=' in the declaration, as in ': string?'.",
  );
  assert.deepEqual(errorsOf('let b: integer? = load("k", default: null)\nexit\n'), []);
  // "A default that is a variable with a written type, … gives that written type", whatever value it holds
  assert.deepEqual(errorsOf('let d: string? = null\nlet b = load("k", default: d)\nexit\n'), []);
});

test("1.1, \"The compiler ignores the rejected value, so later uses are checked against the decided type and one mistake gives one error\": a rejected literal `default: null` in the analysis's view gives later uses no `null`, three loads outside that claim keep theirs, and a typeless parse's is its unknown value's", () => {
  type Seen = readonly (readonly [line: number, diagnostic: string])[];
  /**
   * The candidate route's outcome for `seed` and then `uses` (`publishedRoute`), in each mode alike: whether it plans,
   * and each diagnostic's line.
   */
  const outcomeOf = (
    seed: string,
    uses: string,
  ): { readonly planned: boolean; readonly found: Seen } => {
    const files = [{ path: "main.tease", source: `${seed}\n${uses}` }];
    const runs = MODES.map((mode) => inMode(mode, () => publishedRoute(files, ["hostValue"]).text));
    for (const run of runs.slice(1)) assert.equal(run, runs[0], "the four modes differ");
    const route: { readonly plan: unknown; readonly diagnostics: readonly Diagnostic[] } =
      JSON.parse(runs[0]!);
    const { plan, diagnostics } = route;
    return {
      planned: plan !== null,
      found: diagnostics.map(({ severity, code, span, message }) => [
        span.start.line + 1,
        `${severity} ${code} ${span.start.column + 1} ${message}`,
      ]),
    };
  };
  const later = (found: Seen): Seen => found.filter(([line]) => line > 1);
  const rejection =
    "default: null needs a declared type. Store the load directly in a variable, and put the type before '=' in the declaration, as in ': string?'.";
  // (the null check of a copy, and the type a later store is checked against: `seed`'s decided type)
  const copy = "let box = {f: seed}\nif box.f > 0 {\n  repeat box.f {}\n}\nexit\n";
  const host = outcomeOf("let seed = hostValue", copy);
  assert.equal(host.planned, true);
  assert.deepEqual(
    host.found.map(([line, diagnostic]) => `${line} ${diagnostic.split(" ", 2).join(" ")}`),
    ["3 warning TSV043", "4 warning TSV011"],
  );
  const store = 'seed = 2\nseed = "x"\nexit\n';
  // (the host control's later uses, once for each `uses`)
  const hosts = new Map<string, Seen>();
  const hostLater = (uses: string): Seen => {
    const known = hosts.get(uses);
    if (known !== undefined) return known;
    const found = later(outcomeOf("let seed = hostValue", uses).found);
    hosts.set(uses, found);
    return found;
  };
  // (r4-452: the analysis reads an identity call as its argument in parentheses, at the default and at the key alike)
  const identity = `${copy}function passIt(x) { return x }\n`;
  for (const [load, uses] of [
    ['load("k", default: null)', copy],
    ['load("k", default: null)', store],
    ['load("k", default: (null))', copy],
    ['load("k", default: passIt(null))', identity],
    ['load(passIt("k"), default: null)', identity],
  ] as const) {
    const { found } = outcomeOf(`let seed = ${load}`, uses);
    assert.deepEqual(
      found.filter(([line, diagnostic]) => line === 1 && diagnostic.startsWith("error ")),
      [[1, `error TSV041 12 ${rejection}`]],
      load,
    );
    assert.deepEqual(later(found), hostLater(uses), load);
  }
  // (three loads outside the claim keep their default's `null`: a read of a written nullable element, a written nullable
  // variable, a typed load)
  for (const seed of [
    'let xs: list[integer?] = [null]\nlet seed = load("k", default: xs[0])',
    'let d: integer? = null\nlet seed = load("k", default: d)',
    'let seed: integer? = load("k", default: null)',
  ]) {
    const { found } = outcomeOf(seed, copy);
    assert.ok(!found.some(([, diagnostic]) => diagnostic.includes(" TSV041 ")), seed);
    assert.ok(
      found.some(([, diagnostic]) => /^error TSV043 .* must be checked for null/.test(diagnostic)),
      seed,
    );
  }
  // (a typeless parse's literal `default: null` is its unknown value's own: its uses are warned and checked, V30 §13,
  // r4-496)
  const parse = outcomeOf('let seed = fromJson("1", default: null)', copy);
  assert.equal(parse.planned, true);
  assert.ok(!parse.found.some(([, diagnostic]) => diagnostic.startsWith("error ")));
});

test('6.2, "A default of a type the compiler cannot know, without a declared type, gives a value of unknown type"', () => {
  assert.deepEqual(
    errorsOf(
      'let a = load("k", default: hostValue)\nlet b = load("k", default: "x")\nlet c = load("k", default: 0)\nexit\n',
    ),
    [[3, "agreement", "line 2"]],
  );
  // "as does a key computed at runtime": a computed key's typed load declares nothing
  assert.deepEqual(
    errorsOf(
      'let k = "k"\nlet a: integer = load(k, default: 0)\nlet b: string = load("k", default: "t")\nexit\n',
    ),
    [],
  );
});

test('6.3, "of two load types, one accepts every value of the other, as `number` does `integer`, or the later load … is an error"', () => {
  for (const [first, second] of [
    ["0", "1.5"],
    ["1.5", "0"],
    ["[0]", "[1.5]"],
    ["{ n: 0 }", "{ n: 1.5 }"],
    // (a host value's property that only some records have takes any value, also none)
    ['[{ n: "x", note: hostValue }, { n: "y" }]', '[{ n: "x", age: 1 }]'],
  ])
    assert.deepEqual(
      errorsOf(
        `let a = load("k", default: ${first})\nlet b = load("k", default: ${second})\nexit\n`,
      ),
      [],
      `${first}, ${second}`,
    );
  for (const [first, second] of [
    ["0", '"t"'],
    ['"t"', "0"],
    ["[0]", '["t"]'],
    ["[0]", "0"],
    ["{ n: 0 }", '{ n: "t" }'],
    // (V30 §25: a load repairs a value without a property that every record of its default has, whatever its type)
    ["{ left: hostValue }", "{ right: 0 }"],
  ])
    assert.deepEqual(
      errorsOf(
        `let a = load("k", default: ${first})\nlet b = load("k", default: ${second})\nexit\n`,
      ),
      [[2, "agreement", "line 1"]],
      `${first}, ${second}`,
    );
  // the third load conflicts with both accepted readers; its error names one of them, the one the search meets first,
  // the same in every mode: the second, which accepts every value of the first
  assert.deepEqual(
    errorsOf(
      'let a = load("k", default: 0)\nlet b = load("k", default: 1.5)\nlet c = load("k", default: "t")\nexit\n',
    ),
    [[3, "agreement", "line 2"]],
  );
  // (the first two differ only in whether every record has `note`, which decides against the third)
  assert.deepEqual(
    errorsOf(
      'let a = load("k", default: [{ n: "x", note: hostValue }, { n: "y" }])\nlet b = load("k", default: [{ n: "x", note: hostValue }])\nlet c = load("k", default: [{ n: "x", age: 1 }])\nexit\n',
    ),
    [[3, "agreement", "line 2"]],
  );
  // rule 1.1, "The compiler ignores the rejected value, so later uses are checked against the decided type and one
  // mistake gives one error": the second load's type is rejected, and the third agrees with the first
  assert.deepEqual(
    errorsOf(
      'let a = load("k", default: 0)\nlet b = load("k", default: "t")\nlet c = load("k", default: 1)\nexit\n',
    ),
    [[2, "agreement", "line 1"]],
  );
  // (nor does a later type meet the rejected one: `number` accepts every value of the first, so it agrees)
  assert.deepEqual(
    errorsOf(
      'let a = load("k", default: 0)\nlet b = load("k", default: "t")\nlet c = load("k", default: 1.5)\nexit\n',
    ),
    [[2, "agreement", "line 1"]],
  );
});

test("6.3's error names the properties in which two defaults differ, and a declared type where one takes every load of the key", () => {
  const object =
    "To allow both, declare the key's type at one load. Store that load directly in a variable, and put the type before '=' in the declaration, as in ': object'.";
  const list = object.replace("': object'", "': list[object]'");
  const same = "Give both defaults the same properties, with values of the same types.";
  for (const [first, second, differ, fix, third = ""] of [
    [
      "{ n: 0 }",
      '{ n: "t" }',
      "'n' is a whole number (integer) on line 1 but is text (string) here",
      object,
    ],
    [
      "{ n: hostValue, left: 0 }",
      "{ n: 0 }",
      "'left' is only in the default on line 1, and 'n' may be of any type on line 1 but is a whole number (integer) here",
      object,
    ],
    // (an object or `null` on both sides: the property inside it, not `an object or null` twice)
    [
      "[{ pet: null }, { pet: { age: 1 } }]",
      '[{ pet: null }, { pet: { name: "x" } }]',
      "'pet.age' of an element of the list is only in the default on line 1, and 'pet.name' of an element of the list is only in the default here",
      list,
    ],
    [
      'dict { "a": { left: 0 } }',
      'dict { "a": { right: 0 } }',
      "'left' of a value of the dict is only in the default on line 1, and 'right' of a value of the dict is only in the default here",
      object.replace("': object'", "': dict[string, object]'"),
    ],
    // (no one type takes the third load)
    [
      "{ left: 0 }",
      "{ right: 0 }",
      "'left' is only in the default on line 1, and 'right' is only in the default here",
      same,
      'let c = load("k", default: 0)\n',
    ],
  ] as const) {
    const source = `let a = load("k", default: ${first})\nlet b = load("k", default: ${second})\n${third}exit\n`;
    const { diagnostics } = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      { globals: ["hostValue"] },
      RESEARCH,
    );
    assert.equal(
      diagnostics[0]?.message,
      `Storage key "k" is loaded on line 1 and here with defaults that do not agree. In them, ${differ}. ${fix}`,
      source,
    );
  }
});

test("6.3's comparisons grow no faster than L log L in the loads of one key: each new type placed by a binary search among the accepted readers", () => {
  const bound = (n: number) => n * (Math.floor(Math.log2(n)) + 1);
  const shapes: Record<string, (n: number) => string> = {
    // each reader accepts every value of the next: one property more each time, a chain as long as the loads
    chain: (n) =>
      Array.from(
        { length: n },
        (_, i) =>
          `let v${i} = load("k", default: { ${Array.from({ length: i + 1 }, (_, j) => `f${j}: 0`).join(", ")} })`,
      ).join("\n"),
    // each conflicts with the first and is not accepted
    conflicts: (n) =>
      [
        'let v = load("k", default: 0)',
        ...Array.from(
          { length: n },
          (_, i) => `let v${i} = load("k", default: ${"[".repeat(i + 1)}"t"${"]".repeat(i + 1)})`,
        ),
      ].join("\n"),
  };
  for (const [name, shape] of Object.entries(shapes))
    for (const n of [16, 32, 64]) {
      const comparisons = agreementWork(`${shape(n)}\nexit\n`);
      assert.ok(comparisons <= bound(n), `${name} at ${n}: ${comparisons} comparisons`);
      if (name === "chain")
        assert.ok(comparisons >= n - 1, `${name} at ${n}: ${comparisons} comparisons`);
    }
});

test('6.3, "the later load in source order (rule 1.6) is an error that names the earlier one, and its file when that is another one"', () => {
  assert.deepEqual(
    errors({
      "main.tease": 'let a = load("k", default: 0)\nexit\n',
      "other.tease": 'let b = load("k", default: "t")\nexit\n',
    }),
    [["other.tease", 1, "agreement", "line 1 of main.tease"]],
  );
  // (source order, not the order of calls: the function's load is later in the source than the top level's)
  assert.deepEqual(
    errorsOf(
      'f()\nlet b = load("k", default: 0)\nexit\nfunction f {\n  let a = load("k", default: "t")\n  say a\n}\n',
    ),
    [[5, "agreement", "line 2"]],
  );
  // (a load in another load's default: the outer starts first in the source, though the analysis meets the inner first)
  assert.deepEqual(
    errorsOf('let x = load("k", default: [\n  load("k", default: "t")\n])\nexit\n'),
    [[2, "agreement", "line 1"]],
  );
});

test('7.3 with 6.2, "A default or a fallback of another type is a compile error": a default against the key\'s declaration elsewhere', () => {
  const wrong = 'let a: integer = load("k", default: 0)\nlet b = load("k", default: "x")\nexit\n';
  const valid =
    'let a: number = load("k", default: 0)\nlet b = load("k", default: 2)\nsay b\nexit\n';
  for (const mode of MODES) {
    const result = inMode(mode, () => compileSource(wrong));
    assert.equal(result.plan, null);
    const at = wrong.indexOf('"x"');
    assert.deepEqual(
      result.diagnostics.map((d) => [d.severity, d.code, d.span.start.offset, d.span.end.offset]),
      [["error", "TSV041", at, at + 3]],
    );
    assert.match(result.diagnostics[0]!.message, /^The default '"x"' is text/u);
    const { plan, diagnostics } = inMode(mode, () => compileSource(valid));
    assert.deepEqual(diagnostics, []);
    assert.ok(plan);
    for (const [storage, text] of [
      [[], "2"],
      [[{ key: "k", value: 1.5 }], "1.5"],
    ] as const) {
      assert.deepEqual(runGlobals(plan, {}, storage), {
        status: "halted",
        failure: null,
        said: [{ text, at: valid.indexOf("say b") }],
      });
    }
  }
});

test("a load's reader as the type its plan's check passes: the inverse of `typePlan` at every plan kind", () => {
  const plans: TypePlan[] = [
    { kind: "never" },
    { kind: "list", element: null },
    { kind: "set", element: { kind: "string" } },
    { kind: "dict", element: { kind: "list", element: { kind: "integer" } } },
    { kind: "object", properties: [] },
    { kind: "object", properties: [{ name: "n", type: { kind: "number" } }] },
    { kind: "union", members: [{ kind: "string" }, { kind: "integer" }] },
  ];
  for (const kind of VALUE_KIND_NAMES)
    if (kind !== "list" && kind !== "set" && kind !== "dict" && kind !== "object")
      plans.push({ kind });
  for (const plan of plans)
    assert.deepEqual(typePlan(staticTypeOfPlan(plan)), plan, JSON.stringify(plan));
});
