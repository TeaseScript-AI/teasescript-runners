import assert from "node:assert/strict";
import test from "node:test";

import type { TypeCheckResult } from "../../src/type-inference/backend.js";
import { CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { compactAnalysis, coreRequest } from "../helpers/type-core-analysis.js";
import { MODES, inMode } from "../helpers/type-core-oracles.js";
import type { WorkFamily } from "../helpers/type-core/families/builders.js";
import { steepCounters } from "../helpers/type-core/type-core-work.js";

// #1072, V30 §18: the fallbacks of `otherwise` from its first link whose left side is never `null` never
// run (TSV062).

const GLOBALS = ["hostValue"];

/** A source's TSV062 warnings in `mode`, each its severity, span and message, and its `otherwise` ways. */
function analysed(source: string, mode: (typeof MODES)[number]) {
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS);
  assert.ok(request !== null, source);
  const warnings = (checked: TypeCheckResult) =>
    checked.diagnostics
      .flat()
      .filter((d) => d.code === "TSV062")
      .map((d) => [d.severity, d.span.start.offset, d.span.end.offset, d.message].join(" "));
  const core = inMode(mode, () => CORE_BACKEND.analyze(request).checked);
  return { core, coreWarnings: warnings(core) };
}

test("a fallback after a value that is never null warns at its fallbacks, alike in every mode, and never runs", () => {
  // (the gate's three named witnesses, then chains, parentheses and the read forms V30 §18 names; each a warning, at
  // the same site, in the same words and with the same ways for its fallbacks in the four modes)
  const sources = [
    "let n = null\nn = 1\nrepeat (n otherwise 2) {}\nexit\n",
    "say (1 otherwise null)\nexit\n",
    "let n = 9\nsay n otherwise 2\nexit\n",
    "let a = 1\nlet x = a otherwise 2 otherwise 3\nsay x\nexit\n",
    'let nickname: string? = null\nlet x = nickname otherwise "pet" otherwise "x"\nsay x\nexit\n',
    "let a = 1\nlet x = (a otherwise 2) otherwise 3\nsay x\nexit\n",
    "let o = {p: 1}\nlet x = o.p otherwise 2\nsay x\nexit\n",
    "let xs = [1, 2]\nlet x = xs[0] otherwise 0\nsay x\nexit\n",
    'let t = "14" otherwise "bad"\nsay toInteger(t, default: 0)\nexit\n',
    // (a possible kind proves as a definite one: a `get` with a default gives a possible whole number)
    "let xs = [1]\nlet x = xs.get(0, default: 2) otherwise 3\nsay x\nexit\n",
  ];
  // (a literal, a known property and a chain: the warning V30 §18 gives, over the fallbacks it names)
  const warned = (source: string, subject: string, fallbacks: string): string => {
    const one = fallbacks.split("otherwise").length === 2;
    const at = source.indexOf(fallbacks);
    return `warning ${at} ${at + fallbacks.length} '${subject}' is never null here, so ${one ? "the fallback after 'otherwise' is" : "the fallbacks after 'otherwise' are"} never used. Remove '${fallbacks}'.`;
  };
  const expected = new Map([
    [sources[1]!, [warned(sources[1]!, "1", "otherwise null")]],
    [sources[6]!, [warned(sources[6]!, "o.p", "otherwise 2")]],
    [sources[3]!, [warned(sources[3]!, "a", "otherwise 2 otherwise 3")]],
  ]);
  for (const source of sources) {
    const [first, ...others] = MODES.map((mode) => analysed(source, mode));
    assert.ok(first!.coreWarnings.length > 0, `${source}: a warning`);
    if (expected.has(source)) assert.deepEqual(first!.coreWarnings, expected.get(source), source);
    for (const other of others) {
      assert.deepEqual(other.coreWarnings, first!.coreWarnings, source);
      assert.deepEqual(other.core.ways.operands, first!.core.ways.operands, source);
    }
    // (a fallback that never runs: its way is never taken)
    assert.ok(
      [...first!.core.ways.operands.values()].some((ways) => ways[0] === false),
      `${source}: a dead fallback's way`,
    );
  }
});

test("a value that may be null, of unknown type or unread after a stop gets no warning", () => {
  const sources = [
    "let n = null\nlet x = n otherwise 2\nsay x\nexit\n",
    "let x = hostValue otherwise 1\nsay x\nexit\n",
    "let xs = [1, null]\nlet x = xs[0] otherwise 2\nsay x\nexit\n",
  ];
  for (const mode of MODES)
    for (const source of sources) {
      const { core } = analysed(source, mode);
      assert.deepEqual(
        core.diagnostics.flat().filter((d) => d.code === "TSV062"),
        [],
        source,
      );
      assert.equal(core.ways.operands.size, 0, source);
    }
});

test("a fallback that never runs is still checked: its error stays (ADR 0021 1.8)", () => {
  // (a fallback of another type is a compile error, also where it never runs, V30 §18)
  for (const mode of MODES) {
    const { core } = analysed('let n = 1\nsay n otherwise "x"\nexit\n', mode);
    const codes = core.diagnostics.flat().map((d) => `${d.severity} ${d.code}`);
    assert.ok(
      codes.some((code) => code.startsWith("error")),
      codes.join(" "),
    );
  }
});

/** A source's record as one line: its outcome, its diagnostics (kind, start, error or warning) and its checks. */
function c10Record(source: string): string {
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS);
  assert.ok(request !== null, source);
  const record = compactAnalysis(request);
  return [
    record.outcome,
    record.diagnostics
      .map((d) => `${d.kind}@${d.site.offset}:${d.class === "compile-error" ? "E" : "W"}`)
      .join(" "),
    record.checks
      .map((c) => `${c.kind}${c.boundary ? "B" : ""}:${c.target}[${c.against.join(",")}]`)
      .join(" "),
  ]
    .join(" | ")
    .trimEnd();
}

// (each cell's record in the four modes; the first group errs at the fallback where main ran it at runtime: a written
// or retained `T?` of one non-null family, as for `= 1`, at a root, an element, a dict's value, a nested literal, a
// parameter, a copy and an `otherwise` chain, and `get`'s default; the second group: the controls)
const cells: readonly (readonly [string, string, string])[] = [
  [
    "otherwise/host-one-family",
    'let input: integer? = hostValue\nlet result = input otherwise "bad"\nsay result',
    "compile-error | written-target@22:W written-target@61:E | copy-type:input[integer,null] copy-typeB:input[integer,null]",
  ],
  [
    "otherwise/host-number-wrong",
    'let input: number? = hostValue\nlet result = input otherwise "bad"\nsay result',
    "compile-error | written-target@21:W written-target@60:E | copy-type:input[number,null] copy-typeB:input[number,null]",
  ],
  [
    "otherwise/non-null-written",
    'let input: integer = hostValue\nlet result = input otherwise "bad"\nsay result',
    "compile-error | written-target@21:W static@50:W written-target@60:E | copy-type:input[integer] copy-typeB:input[integer]",
  ],
  [
    "otherwise/copy-retained",
    'let a: integer? = hostValue\nlet b = a\nlet result = b otherwise "bad"\nsay result',
    "compile-error | written-target@18:W written-target@63:E | copy-type:a[integer,null] copy-typeB:a[integer,null]",
  ],
  [
    "otherwise/mixed-known-host",
    'let choice = askChoice "?"\nlet input: integer? = 1\nif choice { input = hostValue }\nlet result = input otherwise "bad"\nsay result',
    "compile-error | written-target@71:W written-target@112:E | copy-type:input[integer,null] copy-typeB:input[integer,null]",
  ],
  [
    "otherwise/element",
    'let xs: list[integer?] = hostValue\nlet result = xs[0] otherwise "bad"\nsay result',
    "compile-error | written-target@25:W written-target@25:W written-target@64:E | copy-type:xs[list] copy-type:xs.element[integer,null] copy-typeB:xs[list]",
  ],
  [
    "otherwise/dict-value",
    'let d: dict[string, integer?] = hostValue\nlet result = d["a"] otherwise "bad"\nsay result',
    "compile-error | written-target@32:W written-target@32:W written-target@72:E | copy-type:d[dict] copy-type:d.entry[integer,null] copy-typeB:d[dict]",
  ],
  [
    "otherwise/nested-literal",
    'let input: list[integer]? = hostValue\nlet result = input otherwise ["bad"]\nsay result',
    "compile-error | written-target@28:W written-target@28:W written-target@51:W written-target@51:W written-target@68:E | copy-type:input[list,null] copy-type:input.element[integer] copy-typeB:input[list,null] copy-type:result.element[integer] copy-type:result.element[integer]",
  ],
  [
    "otherwise/parameter",
    'function use(input: integer?) { say input otherwise "bad" }\nuse(hostValue)',
    "compile-error | written-target@52:E written-target@64:W | copy-type:use.input[integer,null] copy-typeB:use.input[integer,null]",
  ],
  [
    "otherwise/chain",
    'let a: integer? = hostValue\nlet b: integer? = hostValue\nlet result = a otherwise b otherwise "bad"\nsay result',
    "compile-error | written-target@18:W written-target@46:W written-target@93:E | copy-type:a[integer,null] copy-typeB:a[integer,null] copy-type:b[integer,null] copy-typeB:b[integer,null]",
  ],
  [
    "otherwise/call-result",
    'function f(v): integer? {\n  return v\n}\nlet result = f(hostValue) otherwise "bad"\nsay result',
    "compile-error | written-target@35:W written-target@75:E | copy-type:f.result[integer,null] copy-typeB:f.v[unknown]",
  ],
  [
    "narrowed/not-null",
    'let n: integer? = hostValue\nif n != null { say n otherwise "bad" }',
    "compile-error | written-target@18:W written-target@59:E | copy-type:n[integer,null] copy-typeB:n[integer,null]",
  ],
  // (a `null` read has no element: it contributes no family, so the list's still decides, #1824)
  [
    "chain/null-read-first",
    'let a = null\nlet b: list[integer]? = hostValue\nsay a otherwise b otherwise ["bad"]',
    "compile-error | written-target@37:W written-target@37:W written-target@76:E | copy-type:b[list,null] copy-type:b.element[integer] copy-typeB:b[list,null]",
  ],
  [
    "chain/three",
    'let a: integer? = hostValue\nlet b: integer? = hostValue\nlet c: integer? = hostValue\nlet result = a otherwise b otherwise c otherwise "bad"\nsay result',
    "compile-error | written-target@18:W written-target@46:W written-target@74:W written-target@133:E | copy-type:a[integer,null] copy-typeB:a[integer,null] copy-type:b[integer,null] copy-typeB:b[integer,null] copy-type:c[integer,null] copy-typeB:c[integer,null]",
  ],
  [
    "chain/null-only-link",
    'let a: integer? = hostValue\nlet b: integer? = null\nlet result = a otherwise b otherwise "bad"\nsay result',
    "compile-error | written-target@18:W written-target@88:E | copy-type:a[integer,null] copy-typeB:a[integer,null]",
  ],
  [
    "chain/null-link",
    'let a: integer? = hostValue\nlet result = a otherwise null otherwise "bad"\nsay result',
    "compile-error | written-target@18:W written-target@68:E | copy-type:a[integer,null] copy-typeB:a[integer,null]",
  ],
  [
    "chain/known-link",
    'let a: integer? = hostValue\nlet result = a otherwise 1 otherwise "bad"\nsay result',
    "compile-error | written-target@18:W written-target@65:E | copy-type:a[integer,null] copy-typeB:a[integer,null]",
  ],
  [
    "get/host-element",
    'let xs: list[integer] = hostValue\nlet result = xs.get(0, default: "bad")\nsay result',
    "compile-error | written-target@24:W written-target@24:W written-target@66:E | copy-type:xs[list] copy-type:xs.element[integer] copy-typeB:xs[list]",
  ],
  [
    "otherwise/host-fitting",
    "let input: integer? = hostValue\nlet result = input otherwise 2\nsay result",
    "warning-runtime-check | written-target@22:W | copy-type:input[integer,null] copy-typeB:input[integer,null]",
  ],
  [
    "otherwise/host-number-family",
    "let input: number? = hostValue\nlet result = input otherwise 1\nsay result",
    "warning-runtime-check | written-target@21:W | copy-type:input[number,null] copy-typeB:input[number,null]",
  ],
  [
    "otherwise/known-only-null",
    'let input: integer? = null\nlet result = input otherwise "bad"\nsay result',
    // (a written local keeps its written type, whatever it holds, r4-484)
    "compile-error | written-target@56:E |",
  ],
  [
    "otherwise/known-integer",
    'let input: integer? = 1\nlet result = input otherwise "bad"\nsay result',
    "compile-error | static@43:W written-target@53:E |",
  ],
  [
    "otherwise/parameter-known",
    'function use(input: integer?) { say input otherwise "bad" }\nuse(1)',
    // (#2806: the body reads the written `integer?`, not the call's 1, so the fallback is not proved unused)
    "compile-error | written-target@52:E |",
  ],
  [
    "otherwise/receiving-union",
    'let input: integer? = hostValue\nlet result: integer | string = input otherwise "bad"\nsay result',
    "warning-runtime-check | written-target@22:W | copy-type:input[integer,null] copy-typeB:input[integer,null]",
  ],
  [
    "otherwise/two-families",
    "let input: integer | string | null = hostValue\nlet result = input otherwise true\nsay result",
    "compile-error | written-target@37:W written-target@76:E | copy-type:input[integer,string,null] copy-typeB:input[integer,string,null]",
  ],
  [
    "otherwise/unwritten",
    'let input = hostValue\nlet result = input otherwise "bad"\nsay result',
    "warning-runtime-check | written-target@35:W | copy-typeB:input[unknown] copy-type:result[string]",
  ],
  // (#1824, r4-484: a read the test proves only `null` takes its written type)
  [
    "narrowed/is-null",
    'let n: integer? = hostValue\nif n is null { say n otherwise "bad" }',
    "compile-error | written-target@18:W written-target@59:E | copy-type:n[integer,null] copy-typeB:n[integer,null]",
  ],
  [
    "otherwise/call-result-fitting",
    "function f(v): integer? {\n  return v\n}\nlet result = f(hostValue) otherwise 2\nsay result",
    "warning-runtime-check | written-target@35:W | copy-type:f.result[integer,null] copy-typeB:f.v[unknown]",
  ],
  [
    "chain/null-read-first-fitting",
    "let a = null\nlet b: list[integer]? = hostValue\nsay a otherwise b otherwise [2]",
    "warning-runtime-check | written-target@37:W written-target@37:W | copy-type:b[list,null] copy-type:b.element[integer] copy-typeB:b[list,null]",
  ],
  // (a known value that may be null, unwritten: its kind decides, so a fallback of another kind is V30 §18's error)
  [
    "otherwise/known-or-null",
    'let choice = askChoice "?"\nlet a = 1\nif choice { a = null }\nsay a otherwise "bad"',
    "compile-error | written-target@76:E |",
  ],
  [
    "chain/unknown-link",
    'let a: integer? = hostValue\nlet b = hostValue\nlet result = a otherwise b otherwise "bad"\nsay result',
    "warning-runtime-check | written-target@18:W written-target@59:W written-target@71:W | copy-type:a[integer,null] copy-typeB:a[integer,null] copy-typeB:b[unknown] copy-type:result[integer,string] copy-type:b[integer]",
  ],
  [
    "chain/two-family-links",
    "let a: integer? = hostValue\nlet b: string? = hostValue\nlet result = a otherwise b otherwise true\nsay result",
    "warning-runtime-check | written-target@18:W written-target@45:W written-target@80:W | copy-type:a[integer,null] copy-typeB:a[integer,null] copy-type:b[string,null] copy-typeB:b[string,null] copy-type:b[integer]",
  ],
  [
    "chain/fitting",
    "let a: integer? = hostValue\nlet b: integer? = hostValue\nlet result = a otherwise b otherwise 3\nsay result",
    "warning-runtime-check | written-target@18:W written-target@46:W | copy-type:a[integer,null] copy-typeB:a[integer,null] copy-type:b[integer,null] copy-typeB:b[integer,null]",
  ],
  [
    "get/host-fitting",
    "let xs: list[integer] = hostValue\nlet result = xs.get(0, default: 2)\nsay result",
    "warning-runtime-check | written-target@24:W written-target@24:W | copy-type:xs[list] copy-type:xs.element[integer] copy-typeB:xs[list]",
  ],
  [
    "get/unwritten",
    'let xs = hostValue\nlet result = xs.get(0, default: "bad")\nsay result',
    "warning-runtime-check | written-target@32:W member-read@32:W integer-use@39:W operator@39:W | copy-typeB:xs[unknown] copy-type:result[string] null-check:xs[non-null] integer-check:0[integer] operand:0[string]",
  ],
  [
    "get/known",
    'let xs = [1, 2]\nlet result = xs.get(0, default: "bad")\nsay result',
    "compile-error | written-target@48:E |",
  ],
  [
    "load/default",
    'let input: integer = load("x", default: "bad")\nsay input',
    "compile-error | written-target@40:E | copy-typeB:input[integer]",
  ],
  [
    "parse/default",
    'let input: integer = fromJson("1", default: "bad")\nsay input',
    "compile-error | written-target@44:E | copy-typeB:input[integer]",
  ],
];

test("C10 takes a fallback's family from its value's domain where the read cannot", () => {
  for (const mode of MODES)
    for (const [name, body, expected] of cells)
      assert.equal(
        inMode(mode, () => c10Record(`${body}\nexit\n`)),
        expected,
        `${name} ${JSON.stringify(mode)}`,
      );
});

/** k typed host declarations and one `otherwise` chain of them, with its last fallback (`#1824`'s C10 chains). */
function chainFamily(
  name: string,
  type: string,
  initial: (i: number) => string,
  last: string,
  right = false,
): WorkFamily {
  return {
    name,
    measures: "C10's domain of each link of an `otherwise` chain, at its root and below it",
    program: (k) => [
      {
        path: "main.tease",
        source: [
          ...Array.from({ length: k }, (_, i) => `let v${i}: ${type} = ${initial(i)}`),
          right
            ? `say ${Array.from({ length: k }, (_, i) => `v${i} otherwise (`).join("")}${last}${")".repeat(k)}`
            : `say ${Array.from({ length: k }, (_, i) => `v${i}`).join(" otherwise ")} otherwise ${last}`,
          "exit",
          "",
        ].join("\n"),
      },
    ],
  };
}

test("C10's domain of an otherwise chain is each link's, once per value and path: its work linear (#1824)", () => {
  // (a chain of nullable lists or dicts descends into the element, where each link's domain at that path was its whole
  // earlier chain's: 4k² + 73k + 2 more units than main; beside it the scalar chain and the known-list control)
  const families: readonly WorkFamily[] = [
    chainFamily("c10-chain-scalar", "integer?", () => "hostValue", "0"),
    chainFamily("c10-chain-list", "list[integer]?", () => "hostValue", "[0]"),
    chainFamily("c10-chain-dict", "dict[string, integer]?", () => "hostValue", 'dict{"a": 0}'),
    chainFamily("c10-chain-list-known", "list[integer]?", (i) => `[${i}]`, "[0]"),
    // (and nested on the right, `v0 otherwise (v1 otherwise (…))`: the fallback's own kinds a chain too)
    chainFamily("c10-chain-list-right", "list[integer]?", () => "hostValue", "[0]", true),
    chainFamily(
      "c10-chain-dict-right",
      "dict[string, integer]?",
      () => "hostValue",
      'dict{"a": 0}',
      true,
    ),
    // (nested collections on the right, and a chain interleaved with `get` defaults: the contract answers a
    // fallback's or a `get`'s result at a path once per value and path)
    chainFamily("c10-chain-rows-right", "list[list[integer]]?", () => "hostValue", "[[0]]", true),
    {
      name: "c10-chain-get-interleaved",
      measures: "C10's domain of a chain interleaved with `get` defaults, below its root",
      program: (k) => [
        {
          path: "main.tease",
          source: [
            ...Array.from({ length: k }, (_, i) => `let v${i}: list[integer]? = hostValue`),
            "let outer: list[list[integer]?] = hostValue",
            `say ${Array.from({ length: k }, (_, i) => `v${i} otherwise (outer.get(0, default: (`).join("")}[0]${")))".repeat(k)}`,
            "exit",
            "",
          ].join("\n"),
        },
      ],
    },
  ];
  const steep: string[] = [];
  for (const sizes of [
    [16, 32],
    [32, 64],
    [64, 128],
  ] as const)
    for (const unshared of [false, true])
      steep.push(...steepCounters(families, unshared, undefined, sizes));
  assert.deepEqual(steep, []);
});
