// A function answered per call on the candidate route (#2768, `src/type-inference/core/region/README.md`): each regional
// request is made from its declaration and its call's facts alone, reaches no object of the root's, answers the same
// whatever its callers' text, and is never made where the driver cannot answer the function whole.

import assert from "node:assert/strict";
import test from "node:test";

import type { Expression, FunctionDeclaration, Program } from "../../../src/ast.js";
import { parse } from "../../../src/parser.js";
import { CandidateOutsideSlice } from "../../../src/type-inference/core/backend.js";
import { WorkLedger } from "../../../src/type-inference/core/budget.js";
import type { CoreProgram } from "../../../src/type-inference/core/program.js";
import {
  regionalRequest,
  type RequestFact,
} from "../../../src/type-inference/core/region/request.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { analysed, reached } from "../../helpers/type-core/region-requests.js";

interface Case {
  readonly name: string;
  readonly source: string;
  readonly fn: string;
  /**
   * Each request's facts by formal, in the driver's order (its calls' kinds, each of its first call's value, then its
   * obligations'), stated from V30 §11, §12.
   */
  readonly requests: readonly Readonly<Record<string, string>>[];
  /** The callees each request copies after the declaration, in the order the driver meets them. */
  readonly callees?: readonly string[];
}

const IN_CLAIM: readonly Case[] = [
  {
    name: "a result per call",
    source: 'function pair(a, b) {\n  return a + b\n}\nsay pair(1, 2)\nsay pair("x", "y")\nexit\n',
    fn: "pair",
    requests: [
      { a: "integer 1", b: "integer 2" },
      { a: "string x", b: "string y" },
    ],
  },
  {
    name: "named actuals bound by formal",
    source:
      'function pair(a, b) {\n  return a + b\n}\nsay pair(b: "y", a: "x")\nsay pair(1, 2)\nexit\n',
    fn: "pair",
    requests: [
      { a: "string x", b: "string y" },
      { a: "integer 1", b: "integer 2" },
    ],
  },
  {
    name: "a default reading an earlier formal, never supplied",
    source: 'function f(p, q = p) {\n  let copy = q\n  say copy + copy\n}\nf(3)\nf("z")\nexit\n',
    fn: "f",
    requests: [{ p: "integer 3" }, { p: "string z" }],
  },
  {
    name: "a default every call supplies, with its obligations",
    source:
      'function f(p, count = 1) {\n  let copy = p\n  say copy + copy\n  let whole: integer = count\n  say whole\n}\nf("a", 1)\nf(2, count: 2)\nf("a", 1)\nexit\n',
    fn: "f",
    requests: [
      { p: "string a", count: "integer 1" },
      { p: "integer 2", count: "integer 2" },
      { p: "string a" },
      { p: "integer 2" },
    ],
  },
  {
    name: "a written formal read from the host",
    source:
      'function f(p, spare: integer) {\n  let copy = p\n  say copy + copy\n  say spare\n}\nf(2, 1)\nf("q", 3)\nexit\n',
    fn: "f",
    requests: [
      { p: "integer 2", spare: "host" },
      { p: "string q", spare: "host" },
    ],
  },
  {
    // (V30 §12: a call's `2.5` makes every whole actual of `p` a number, in each request; one request per kind, of the
    // first call's value)
    name: "a formal widened by one call",
    source: 'function f(p) {\n  let c = p + p\n  say c\n}\nf(1)\nf(2.5)\nf("x")\nexit\n',
    fn: "f",
    requests: [{ p: "number 1" }, { p: "string x" }],
  },
  {
    // (the holder `twice` keeps the base's refusal alone, its actual a formal, and so does `g`, holding its one call:
    // `f`, holding g's, answers it)
    name: "a formal forwarded through two callees",
    source:
      'function twice(q) {\n  return q + q\n}\nfunction g(r) {\n  return twice(r)\n}\nfunction f(p) {\n  say g(p)\n}\nf(1)\nf("x")\nexit\n',
    fn: "f",
    requests: [{ p: "integer 1" }, { p: "string x" }],
    callees: ["g", "twice"],
  },
];

const declarationOf = (program: Program, name: string): FunctionDeclaration => {
  const found = program.statements.find(
    (statement): statement is FunctionDeclaration =>
      statement.kind === "functionDeclaration" && statement.name.name === name,
  );
  assert.ok(found, `no function '${name}'`);
  return found;
};

/** A generated actual as the facts are stated. */
function factText(value: Expression, host: (name: string) => boolean): string {
  switch (value.kind) {
    case "numberLiteral":
      return `${value.numericType} ${value.value}`;
    case "stringLiteral":
      assert.equal(value.parts.length, 1);
      assert.equal(value.parts[0]!.kind, "stringText");
      return `string ${value.parts[0]!.kind === "stringText" ? value.parts[0]!.value : ""}`;
    case "booleanLiteral":
      return `boolean ${value.value}`;
    case "nullLiteral":
      return "null";
    case "identifier":
      assert.ok(host(value.name), `the actual '${value.name}' is no host value`);
      return "host";
    default:
      return `no fact: ${value.kind}`;
  }
}

interface SyntaxNode {
  readonly kind: string;
  readonly span: {
    readonly start: { readonly offset: number };
    readonly end: { readonly offset: number };
  };
}

const isOffset = (value: unknown): value is { readonly offset: number } =>
  typeof value === "object" &&
  value !== null &&
  "offset" in value &&
  typeof value.offset === "number";

const isSyntaxNode = (value: unknown): value is SyntaxNode =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  typeof value.kind === "string" &&
  "span" in value &&
  typeof value.span === "object" &&
  value.span !== null &&
  "start" in value.span &&
  isOffset(value.span.start) &&
  "end" in value.span &&
  isOffset(value.span.end);

/** Each syntax node of a tree, by kind and span offsets. */
function syntaxNodes(from: unknown): SyntaxNode[] {
  return [...reached(from)].filter(isSyntaxNode);
}

const TAIL_KINDS: ReadonlySet<string> = new Set([
  "expressionStatement",
  "callExpression",
  "namedArgument",
  "identifier",
  "numberLiteral",
  "stringLiteral",
  "stringText",
  "booleanLiteral",
  "nullLiteral",
  "exitStatement",
  "program",
]);

/** The request a region was made from, as the route handed it over: its one file's text and syntax. */
function requestOf(region: CoreProgram): { readonly text: string; readonly program: Program } {
  assert.equal(region.identity.source.files.length, 1, "a request of one file");
  const file = region.identity.source.files[0]!;
  return { text: file.source, program: file.program };
}

test("each request is the declaration, its callees and one call of its facts, owned by them alone", () => {
  for (const c of IN_CLAIM) {
    const { result, root, regions } = analysed(c.source);
    assert.ok(!(result instanceof Error), `${c.name}: ${String(result)}`);
    assert.equal(result.plan === null, false, `${c.name}: a plan`);
    const rootProgram = root.identity.source.files[0]!.program;
    const declaration = declarationOf(rootProgram, c.fn);
    const callees = (c.callees ?? []).map((name) => declarationOf(rootProgram, name));
    const texts = [declaration, ...callees].map((copied) =>
      c.source.slice(copied.span.start.offset, copied.span.end.offset),
    );
    assert.equal(
      regions.length,
      c.requests.length,
      `${c.name}: one request per distinct tuple of kinds`,
    );
    regions.forEach((region, at) => {
      const { text, program } = requestOf(region);
      const copies = program.statements.slice(0, callees.length + 1);
      // (each copy's text where its span stands, whitespace alone between and after; the owner set, from each
      // declaration's own text parsed alone and moved to its copy's start, independently of the root's syntax)
      const owned = new Set<string>();
      let length = 0;
      copies.forEach((copy, i) => {
        const at = copy.span.start.offset;
        assert.match(text.slice(length, at), /^\s*$/, `${c.name}: no other text before copy ${i}`);
        assert.equal(
          text.slice(at, at + texts[i]!.length),
          texts[i],
          `${c.name}: copy ${i}'s text`,
        );
        for (const n of syntaxNodes(parse(texts[i]!).program.statements[0]))
          owned.add(`${n.kind}@${n.span.start.offset + at}:${n.span.end.offset + at}`);
        length = at + texts[i]!.length;
      });
      assert.match(text.slice(length), /^\s*$/, `${c.name}: no other text`);
      const [call, exit, ...rest] = program.statements.slice(callees.length + 1);
      assert.deepEqual(
        [...copies.map((copy) => copy.kind), call?.kind, exit?.kind, rest.length],
        [...copies.map(() => "functionDeclaration"), "expressionStatement", "exitStatement", 0],
      );
      copies.forEach((copy, i) =>
        assert.notEqual(copy, [declaration, ...callees][i], `${c.name}: a copy`),
      );
      assert.ok(call?.kind === "expressionStatement" && call.expression.kind === "callExpression");
      const generated = call.expression;
      assert.equal(generated.callee.kind === "identifier" && generated.callee.name, c.fn);
      const formals = new Set(declaration.parameters.map((parameter) => parameter.name.name));
      const facts: Record<string, string> = {};
      for (const argument of generated.arguments) {
        assert.equal(argument.kind, "namedArgument", `${c.name}: actuals by name`);
        const name = argument.kind === "namedArgument" ? argument.name.name : "";
        assert.ok(formals.has(name));
        facts[name] = factText(
          argument.value,
          (host) => region.globals.has(host) && !c.source.includes(host),
        );
      }
      assert.deepEqual(facts, c.requests[at], `${c.name}: request ${at}'s facts`);
      for (const node of syntaxNodes(program)) {
        const key = `${node.kind}@${node.span.start.offset}:${node.span.end.offset}`;
        if (node.kind === "program") continue;
        if (node.span.start.offset < length)
          assert.ok(owned.has(key), `${c.name}: ${key} is no copied declaration's`);
        else
          assert.ok(
            TAIL_KINDS.has(node.kind) && node.span.start.offset > length,
            `${c.name}: ${key} in the call`,
          );
      }
    });
  }
});

const PAIR = "function pair(a, b) {\n  let c = a + b\n  say c\n}\n";
/** A root whose caller writes a top-level variable and whose library file writes a global, and the same without. */
const WRITTEN = {
  source: `global g = 1\n${PAIR}let outside = 0\npair(1, 2)\npair("x", "y")\noutside = 7\nsay outside\nexit\n`,
  library: "function bump {\n  g = 2\n}\n",
};
const UNWRITTEN = `global g = 1\n${PAIR}pair(1, 2)\npair("x", "y")\nexit\n`;

/** A request's options (C9): its names and limit, and what the name check finds in its own file. */
const C9_OPTIONS: ReadonlySet<string> = new Set([
  "globals",
  "builtins",
  "typeAnalysisWorkLimit",
  "sharedWrites",
  "written",
  "speakers",
]);

test("a region reaches no syntax node, place, constraint, flow node, ledger or option of the root's", () => {
  for (const c of [
    ...IN_CLAIM,
    { name: "a root that writes a variable and a global", ...WRITTEN },
  ]) {
    const { root, regions } = analysed(c.source, "library" in c ? { library: c.library } : {});
    assert.ok(regions.length > 0, `${c.name}: requests`);
    const roots = new Set<unknown>([
      root,
      root.work,
      root.identity,
      root.scope,
      root.leftSlice,
      ...root.places,
      ...root.constraints,
      ...root.flow.nodes,
      ...root.flow.regions,
      ...root.files.flatMap((file) => [...reached(file.program)]),
      ...root.identity.source.files.flatMap((file) => [...reached(file.program)]),
    ]);
    roots.delete(undefined);
    for (const region of regions)
      for (const option of Object.keys(region.identity.source.options))
        assert.ok(C9_OPTIONS.has(option), `${c.name}: a region's option '${option}' is the root's`);
    for (const region of regions)
      for (const value of reached(region))
        assert.ok(
          !roots.has(value),
          `${c.name}: a region reaches the root's ${isSyntaxNode(value) ? value.kind : typeof value}`,
        );
  }
});

/** What a region answers that takes no coordinate: its ledger, names, nesting and size. */
function capabilities(
  region: CoreProgram,
): Readonly<Record<string, string | number | readonly unknown[]>> {
  return {
    text: requestOf(region).text,
    counts: [...region.work.counts()],
    total: region.work.total,
    allowance: region.work.allowance,
    spent: region.work.spent(),
    globals: [...region.globals],
    builtins: [...region.builtins],
    nesting: region.nesting,
    syntaxNodes: region.syntaxNodes,
    places: region.places.length,
    constraints: region.constraints.length,
  };
}

test("a region answers the same when its callers' and a peer call's text change, or the root writes a variable", () => {
  const before = analysed(`${PAIR}pair(1, 2)\npair("x", "y")\nexit\n`);
  const after = analysed(
    `${PAIR}say "first"\nlet t = 0\npair(b: 2, a: 1)\nif t == 0 { say "peer" }\npair(b: "y", a: "x")\nexit\n`,
  );
  assert.ok(!(before.result instanceof Error) && !(after.result instanceof Error));
  assert.equal(before.regions.length, 2);
  assert.deepEqual(after.regions.map(capabilities), before.regions.map(capabilities));
  const unwritten = analysed(UNWRITTEN);
  const written = analysed(WRITTEN.source, { library: WRITTEN.library });
  assert.equal(unwritten.regions.length, 2);
  assert.deepEqual(written.regions.map(capabilities), unwritten.regions.map(capabilities));
});

/** The compile's diagnostics, `severity code@text` in the source, or its refusal's sentence; `result` its analysis's. */
function answerOf(source: string, result = analysed(source).result): readonly string[] | string {
  if (result instanceof CandidateOutsideSlice) return result.what;
  assert.ok(!(result instanceof Error), source);
  return result.diagnostics.map(
    (d) => `${d.severity} ${d.code}@${source.slice(d.span.start.offset, d.span.end.offset)}`,
  );
}

test("a function the driver cannot answer whole makes no request, and the answer over all calls plans it", () => {
  // (each call adds two values of one kind, V30 §11: valid; the answer over all calls warns at the operation, #2768)
  for (const [name, source] of [
    [
      "a call in its own declaration",
      'function f(p) {\n  if false {\n    f(p)\n  }\n  let c = p + p\n  say c\n}\nf(1)\nf("x")\nexit\n',
    ],
    [
      // (V30 §12: the default's `2.5` widens `q`, which every obligation omits)
      "an obligation that omits a widened formal, every call supplying it",
      'function f(p, q = 2.5) {\n  let c = p + p\n  say c\n  say q + 1\n}\nf(1, 2)\nf("x", 3)\nexit\n',
    ],
    [
      // (no function holds the top level's read of `h`'s result: the driver refuses before any request, `f`'s too;
      // `h`'s two returns keep its answer the one over all calls, #2768 step 3a)
      "a refusal outside every function",
      'function f(p) {\n  let c = p + p\n  say c\n}\nfunction h(a) {\n  if a == null {\n    return a\n  }\n  return a\n}\nf(1)\nf("x")\nlet r = h(1)\nsay r + 1\nsay h("x")\nexit\n',
    ],
  ] as const) {
    const { regions, result } = analysed(source);
    assert.equal(regions.length, 0, `${name}: requests`);
    const answer = answerOf(source, result);
    assert.ok(
      Array.isArray(answer) &&
        answer.includes("warning TSV043@p + p") &&
        answer.every((d) => !d.startsWith("error")),
      `${name}: ${String(answer)}`,
    );
  }
});

// (V30 errs at a call whose argument the body's written store cannot take, ADR 0021 rule 1.5; that error per call is
// #4367's: over all calls the store's warning and its check stand, the same whatever the declaration order)
test("requests that differ leave the answer over all calls, its store's warning at the function, whatever another function answers", () => {
  const differing = "function g(p) {\n  let n: integer = p\n  say n\n}\n";
  const answered = "function pair(a, b) {\n  return a + b\n}\n";
  const calls = 'say pair(1, 2)\nsay pair("x", "y")\ng(1)\ng("a")\nexit\n';
  for (const source of [`${answered}${differing}${calls}`, `${differing}${answered}${calls}`]) {
    const { regions, result } = analysed(source);
    assert.equal(regions.length, 4);
    const answer = answerOf(source, result);
    assert.ok(
      Array.isArray(answer) &&
        answer.includes("warning TSV041@p") &&
        answer.every((d) => !d.startsWith("error")),
      String(answer),
    );
  }
});

test("an answer over all calls is the same in either declaration order, beside one whose calls differ", () => {
  // (#4640's final review: a root statement holding `pp`'s result, beside `use`, whose calls differ)
  const pp = "function pp(v) {\n  return v + v\n}\n";
  const holder = "function badHolder(q) {\n  let temp: boolean = pp(2)\n  return q - 1\n}\n";
  const statement = 'if true {\n  say badHolder(1 + 1)\n}\nsay pp("s")\n';
  for (const [form, use, calls] of [
    [
      "a direct store",
      "function use(q) {\n  let n: integer = q\n  say n\n}\n",
      'use(2)\nuse("no")\n',
    ],
    [
      "a store through a copied callee",
      "function inner(x) {\n  return x + x\n}\nfunction use(q) {\n  let n: integer = inner(q)\n  say n\n}\n",
      'use(2)\nuse("no")\n',
    ],
    [
      "a written result",
      "function use(q): integer {\n  let copy = q\n  return copy\n}\n",
      'say use(2)\nsay use("no")\n',
    ],
    [
      "a taken default",
      "function use(q = 2) {\n  let n: integer = q\n  say n\n}\n",
      'use()\nuse("no")\n',
    ],
  ]) {
    const [first, second] = [`${holder}${use}`, `${use}${holder}`].map((order) => {
      const source = `${pp}${order}${statement}${calls}exit\n`;
      const { result } = analysed(source);
      assert.ok(!(result instanceof Error) && result.plan !== null, `${form}: a plan`);
      return answerOf(source, result);
    });
    assert.ok(Array.isArray(first), `${form}: ${String(first)}`);
    assert.deepEqual([...second!].sort(), [...first].sort(), form);
  }
});

test("requests that differ inside a copied callee leave the callee's store warning over all calls", () => {
  const keep = "function keep(q) {\n  let n: integer = q\n  say n\n}\n";
  const source = `${keep}function f(p) {\n  keep(p)\n}\nf(1)\nf("x")\nexit\n`;
  const { result } = analysed(source);
  assert.ok(!(result instanceof Error) && result.plan !== null, "a plan");
  assert.deepEqual(answerOf(source, result), ["warning TSV041@q"]);
});

// (#4510's final review: a call the inventory missed widened nothing. V30 §12 widens `q` by `1.5` in every call, so
// `repeat n` errs; over all calls it is the count's warning and its check, the error #2720's)
test("a call in a say, a button or an ask used as a value widens its formal, and after `exit` plans", () => {
  const f =
    'function f(p, q): string {\n  let c = p\n  say c + c, instant\n  let n = q\n  repeat n { say "tick", instant }\n  return "ok"\n}\nf(2, 1)\nwait 1 ms\nf("x", 1)\n';
  for (const [name, tail] of [
    ["a say's value", "let seen = say f(3, 1.5), instant\nexit\n"],
    ["a button's label", "let b = showButton f(3, 1.5)\nexit\n"],
    ["an ask's prompt", "let t = askText f(3, 1.5)\nexit\n"],
    ["an ask's hint", 'let t = askText "q", hint: f(3, 1.5)\nexit\n'],
    ["a choice's option, a boolean actual", 'let choice = askChoice f(3, true), "b"\nexit\n'],
  ]) {
    const answer = answerOf(`${f}${tail}`);
    assert.ok(
      Array.isArray(answer) &&
        answer.includes("warning TSV011@n") &&
        answer.every((d) => !d.startsWith("error")),
      `${name}: ${String(answer)}`,
    );
  }
  // (after `exit`, where the call's widening is #4491's, the script plans)
  const afterExit = answerOf(`${f}exit\nlet seen = say f(3, 1.5), instant\n`);
  assert.ok(
    Array.isArray(afterExit) && afterExit.every((d) => !d.startsWith("error")),
    String(afterExit),
  );
});

const KIND_TUPLES = (() => {
  const formals = ["a", "b", "c", "d", "e", "g"];
  const locals = Array.from(
    { length: 32 },
    (_, k) => `  let c${k} = ${formals[k % 6]} + ${formals[k % 6]}\n  say c${k}`,
  );
  const calls = Array.from(
    { length: 32 },
    (_, i) => `f(${formals.map((_, k) => ((i >> k) & 1 ? '"x"' : "1")).join(", ")})`,
  );
  return `function f(${formals.join(", ")}) {\n${locals.join("\n")}\n}\n${calls.join("\n")}\nexit\n`;
})();

test("a stop of the compile's ledger in a region is the compile's own stop, in both worklist orders", () => {
  // (sharing on: the two worklist orders)
  for (const mode of HELD_MODES.filter(({ name }) => !name.includes("unshared")))
    mode.run(() => {
      const whole = analysed(KIND_TUPLES);
      const regional = whole.root.work.counts().get("regionWork") ?? 0;
      assert.equal(whole.regions.length, 32, `${mode.name}: one request per kind tuple`);
      const own = whole.regions.reduce((sum, region) => sum + region.work.total, 0);
      assert.ok(regional >= own, `${mode.name}: each region's units debited to the compile`);
      const limit = whole.root.work.total - Math.floor(regional / 2);
      const { result, regions } = analysed(KIND_TUPLES, { limit });
      assert.ok(!(result instanceof Error), `${mode.name}: ${String(result)}`);
      assert.equal(result.plan, null);
      assert.deepEqual(
        result.diagnostics.map((diagnostic) => diagnostic.code),
        ["TSC012"],
        `${mode.name}: the limit's error and nothing else`,
      );
      assert.ok(regions.length < 32, `${mode.name}: the regions stop with the compile`);
    });
});

test("the request's builder takes only a formal's fact of a listed kind and value", () => {
  const source = "function f(p, q) {\n  say p\n}\n";
  const declaration = declarationOf(parse(source).program, "f");
  const made = (facts: ReadonlyMap<string, RequestFact>) => () =>
    regionalRequest(
      new WorkLedger(Number.MAX_SAFE_INTEGER),
      "main.tease",
      source,
      declaration,
      facts,
      [],
      "regionHost",
      () => {},
    );
  assert.doesNotThrow(
    made(
      new Map<string, RequestFact>([
        ["p", { kind: "integer", value: 2 }],
        ["q", { kind: "host" }],
      ]),
    ),
  );
  // (each a value outside the builder's type, as a caller's mistake would hand it over; JSON has no such type)
  const wrong: readonly ReadonlyMap<string, RequestFact>[] = [
    '[["r", {"kind": "integer", "value": 2}]]',
    '[["p", {"kind": "list", "value": []}]]',
    '[["p", {"kind": "integer", "value": 2.5}]]',
    '[["p", {"kind": "number", "value": null}]]',
    '[["p", {"kind": "string", "value": 2}]]',
    '[["p", {"kind": "boolean", "value": "true"}]]',
    '[["p", {"kind": "null", "value": 0}]]',
  ].map((text) => new Map(JSON.parse(text)));
  for (const facts of wrong) assert.throws(made(facts), /A regional/);
});

// (#4640, plan 2: a shared callee held by a stub of its proved kind, README "The driver" and "The request")
const SHARED = "function pair(a, b) {\n  let local = a\n  say local\n  return a + b\n}\n";
const TWICE = "function twice(q) {\n  return q + q\n}\n";
const ONE_RECEIVER = `${SHARED}let n: integer = pair(1, 2)\nsay n\nsay pair("x", "y")\nexit\n`;
/** The requests of a root statement: those whose first statement is the statement, not a function. */
const receiving = (regions: readonly CoreProgram[]): readonly CoreProgram[] =>
  regions.filter(
    (region) => region.files[0]!.program.statements[0]!.kind !== "functionDeclaration",
  );

test("a shared callee is proved once a vector, each receiving statement makes one request, and a group no one formal tells apart makes none", () => {
  const one = analysed(ONE_RECEIVER);
  assert.ok(!(one.result instanceof Error), String(one.result));
  // (a second receiver of the same vector reuses its proof: one request more, its own)
  const two = analysed(
    `${SHARED}let n: integer = pair(1, 2)\nsay n\nlet m: integer = pair(3, 4)\nsay m\nsay pair("x", "y")\nexit\n`,
  );
  assert.ok(!(two.result instanceof Error), String(two.result));
  assert.equal(two.regions.length, one.regions.length + 1);
  assert.equal(receiving(two.regions).length, 2);
  // (a receiver inside another is answered in the outer one's request)
  const nested = analysed(
    `${SHARED}${TWICE}if pair(1, 2) > 2 {\n  let n: integer = twice(3)\n  say n\n}\nsay pair("x", "y")\nsay twice("z")\nexit\n`,
  );
  assert.ok(!(nested.result instanceof Error), String(nested.result));
  assert.equal(receiving(nested.regions).length, 1);
  // (a climb from a function whose one call stands in a statement that also holds its own refusal: the same request)
  const climbed = analysed(
    `${SHARED}${TWICE}function show(v) {\n  say v - 1\n}\nif pair(1, 2) > 2 {\n  show(twice(3))\n}\nsay pair("x", "y")\nsay twice("z")\nexit\n`,
  );
  assert.ok(!(climbed.result instanceof Error), String(climbed.result));
  assert.equal(receiving(climbed.regions).length, 1);
  // (a chain of functions, each with its one call in the one before and its own refusal at a shared callee: the first
  // one's request publishes the rest, and no other request copies them)
  const step = (i: number, next: string): string =>
    `${SHARED.replace("pair", `pair${i}`)}function step${i}(flag) {\n  let r: integer = pair${i}(1, 2)\n  say r\n  return ${next}\n}\nsay pair${i}("x", "y")\n`;
  const chained = analysed(
    `${step(0, "step1(1)")}${step(1, "step2(1)")}${step(2, "flag + flag")}say step0(1)\nexit\n`,
  );
  assert.ok(!(chained.result instanceof Error), String(chained.result));
  const copying = (name: string, regions = chained.regions): number =>
    regions.filter((region) =>
      region.files[0]!.program.statements.some(
        (statement) => statement.kind === "functionDeclaration" && statement.name.name === name,
      ),
    ).length;
  assert.deepEqual([copying("step1"), copying("step2")], [1, 1]);
  // (a root statement owns the chain, whichever holder comes first: reached by a climb from a holder declared before
  // the chain or after it, or answered for a refusal of its own; one request copies the chain's first function)
  const chain = `${step(0, "step1(1)")}${step(1, "flag + flag")}`;
  const other = `${TWICE}function other(flag) {\n  let r: integer = twice(2)\n  say r\n  return flag + flag\n}\nsay twice("z")\n`;
  const owner = `if true {\n  say step0(1)\n  say other(1 + 1)\n}\nexit\n`;
  for (const [order, source] of [
    ["the climbing holder first", `${other}${chain}${owner}`],
    ["the climbing holder last", `${chain}${other}${owner}`],
    [
      "a refusal of its own",
      `${chain}${SHARED}if pair(1, 2) > 2 {\n  say step0(1)\n}\nsay pair("x", "y")\nexit\n`,
    ],
  ]) {
    const owned = analysed(source!);
    assert.ok(!(owned.result instanceof Error), `${order}: ${String(owned.result)}`);
    assert.equal(copying("step0", owned.regions), 1, order);
  }
  // (V30 §§4, 11: (integer, integer), (integer, string) and (string, integer) collide at both formals, and `1 + "y"`
  // errs; the check pass builds no request, and over all calls `a + b` warns and is checked, the error #2720's)
  const collide = analysed(
    `${SHARED}let n: integer = pair(1, 2)\nsay n\nlet s: string = pair(1, "y")\nsay s\nlet t: string = pair("x", 2)\nsay t\nexit\n`,
  );
  assert.ok(!(collide.result instanceof Error), String(collide.result));
  assert.notEqual(collide.result.plan, null);
  assert.ok(
    collide.result.diagnostics.some((d) => d.code === "TSV043" && d.severity === "warning"),
  );
  assert.equal(collide.regions.length, 0);
});

test("a stub is its callee's signature under its proved kind, past the copied text, with the host's names for unnamed formals", () => {
  const [request] = receiving(analysed(ONE_RECEIVER).regions);
  const statements = request!.files[0]!.program.statements;
  const copiedEnd = Math.max(
    ...statements.filter((s) => s.kind !== "functionDeclaration").map((s) => s.span.end.offset),
  );
  const stubs = statements.filter(
    (s): s is FunctionDeclaration => s.kind === "functionDeclaration",
  );
  assert.deepEqual(
    stubs.map((stub) => stub.name.name),
    ["pair"],
  );
  const [stub] = stubs;
  // (a formal its call does not name takes a host's name, none of the callee's own)
  assert.equal(stub!.parameters.length, 2);
  for (const parameter of stub!.parameters) assert.ok(!["a", "b"].includes(parameter.name.name));
  assert.equal(
    stub!.returnTypeAnnotation?.kind === "namedType" && stub!.returnTypeAnnotation.name,
    "integer",
  );
  assert.deepEqual(
    stub!.body.statements.map((s) => s.kind),
    ["returnStatement"],
  );
  assert.ok(stub!.span.start.offset >= copiedEnd, "the stub stands past the copied text");
  assert.ok(stub!.body.span.start.offset >= copiedEnd, "its body is its own");
});

test("the compile's ledger charges each request's whole text beside its own work", () => {
  for (const source of [
    ONE_RECEIVER,
    `${SHARED}function f(p) {\n  let c = pair(2, 3)\n  say p + p\n  say c + 1\n}\nf(3)\nf("x")\nsay pair("s", "t")\nexit\n`,
  ]) {
    const { root, regions } = analysed(source);
    const charged = root.work.counts().get("regionWork") ?? 0;
    const own = regions.reduce((sum, region) => sum + region.work.total, 0);
    const text = regions.reduce((sum, region) => sum + region.files[0]!.source.length, 0);
    assert.ok(regions.length > 0);
    // (each text unit twice: before it is copied, and before the options pass's session-declaration visits; the
    // validator's own work is #4883)
    assert.ok(charged >= own + 2 * text, `${charged} < ${own} + 2 × ${text}`);
  }
});
