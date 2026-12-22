// #2810: the identity view (r4-452) built from one walk of the program's objects and the paths from its calls gives,
// for every program of a family generated over the language's forms, the view #2493's walk of every value gave
// (`identity-view-oracle.ts`, its construction kept verbatim): the same calls read, a fresh copy of the same shape for
// each node it copies, the source's own object for each it keeps, and the same translations both ways.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { changesEntries, DICT_METHODS } from "../../src/dict-operations.js";
import { LIST_METHODS, listMethod } from "../../src/list-methods.js";
import type { CallExpression, Program } from "../../src/ast.js";
import { parse } from "../../src/parser.js";
import { identityView, type IdentityView } from "../../src/type-inference/core/identity-view.js";
import type { CoreAnalysisRequest } from "../../src/type-inference/core/program.js";
import { oracleView, type SyntaxNode } from "../helpers/type-core/identity-view-oracle.js";
import { coreRequest, type SourceFile } from "../helpers/type-core-analysis.js";

const PASS = "global function pass(given) {\n  return given\n}\n";
const OWN_PASS = "function pass(given) {\n  return given\n}\n";

/**
 * A request of `files` as parsed, before the front end's checks (which refuse a name that shadows a function); or the
 * first problem the parser found.
 */
function parsedRequest(files: readonly SourceFile[]): CoreAnalysisRequest | string {
  const parsed = files.map((file) => ({ file, result: parse(file.source) }));
  const problem = parsed.find(({ result }) => result.diagnostics.length > 0);
  if (problem !== undefined)
    return `${problem.file.source}: ${problem.result.diagnostics[0]?.message ?? ""}`;
  return {
    files: parsed.map(({ file, result }) => ({
      path: file.path,
      source: file.source,
      program: result.program,
      picks: new Map(),
    })),
    options: { builtins: [], globals: ["hostValue"] },
  };
}

type Tree = { readonly [member: string]: unknown };
const isTree = (value: unknown): value is Tree => value !== null && typeof value === "object";
const isNode = (value: unknown): value is SyntaxNode =>
  isTree(value) && typeof value["kind"] === "string";
const isCall = (value: unknown): value is CallExpression =>
  isNode(value) && value.kind === "callExpression";

/** Every object of `root`, `span` members included (a copy keeps its node's span); iterative. */
function objectsOf(root: Program): Set<object> {
  const seen = new Set<object>();
  const stack: unknown[] = [root];
  for (let value = stack.pop(); value !== undefined; value = stack.pop())
    if (isTree(value) && !seen.has(value)) {
      seen.add(value);
      for (const child of Object.values(value)) stack.push(child);
    }
  return seen;
}

/** How many times the view's walk (members but `span`) reaches an object it reached before: none in a tree. */
function sharedIn(root: Program): number {
  const seen = new Set<object>();
  let again = 0;
  const stack: unknown[] = [root];
  for (let value = stack.pop(); value !== undefined; value = stack.pop()) {
    if (!isTree(value)) continue;
    if (seen.has(value)) {
      again += 1;
      continue;
    }
    seen.add(value);
    for (const [key, child] of Object.entries(value)) if (key !== "span") stack.push(child);
  }
  return again;
}

/** A node translated into a view, as `identityView` translates the request's: `corr` maps the oracle's view to it. */
const intoView = (
  node: SyntaxNode,
  oracle: ReturnType<typeof oracleView>,
  corr: Map<object, object>,
): object => {
  const viewed = oracle.forth.get(node) ?? node;
  return corr.get(viewed) ?? viewed;
};

/** `actual`'s entries are `expected`'s, by identity and in order. */
function sameEntries(actual: Iterable<unknown>, expected: Iterable<unknown>, what: string): void {
  const [a, e] = [[...actual], [...expected]];
  assert.equal(a.length, e.length, what);
  a.forEach((entry, index) => {
    const other = e[index];
    if (Array.isArray(entry) && Array.isArray(other)) {
      assert.equal(entry[0], other[0], what);
      assert.equal(entry[1], other[1], what);
    } else assert.equal(entry, other, what);
  });
}

/**
 * Asserts that `identityView(request)` is the oracle's view of it: the same calls; each file's program walked beside
 * the oracle's, a kept object the source's own and a copy fresh with the same members; `sourceOf` and `viewOf` the
 * oracle's maps for every node on either side; the files the view keeps, its translated picks and options. Returns the
 * calls read, the times the source's walk reaches an object twice, and the kinds on the way to a call read.
 */
function sameView(
  request: CoreAnalysisRequest,
  what: string,
): { calls: number; shared: number; kinds: ReadonlySet<string> } {
  const view: IdentityView = identityView(request);
  const oracle = oracleView(request.files);
  assert.equal(view.calls, oracle.calls, what);
  const corr = new Map<object, object>();
  let shared = 0;
  request.files.forEach((file, index) => {
    const at = `${what} (${file.path})`;
    shared += sharedIn(file.program);
    const source = objectsOf(file.program);
    const viewed = view.request.files[index];
    const expected = oracle.files[index];
    assert.ok(viewed !== undefined && expected !== undefined, at);
    if (expected.calls === 0) assert.equal(viewed, file, at);
    else {
      assert.deepEqual(
        { ...viewed, program: null, picks: null },
        { ...file, program: null, picks: null },
        at,
      );
      assert.equal(viewed.path, file.path, at);
    }
    // (each copy beside its counterpart: the view's program, then each copy the view does not hold, as a call's
    // argument's is when the call is read as its parentheses)
    const pairs = (old: unknown, made: unknown): void => {
      const stack: [unknown, unknown][] = [[old, made]];
      for (let pair = stack.pop(); pair !== undefined; pair = stack.pop()) {
        const [before, after] = pair;
        if (!isTree(before)) {
          assert.ok(Object.is(before, after), at);
          continue;
        }
        const paired = corr.get(before);
        if (paired !== undefined) {
          assert.equal(after, paired, at);
          continue;
        }
        assert.ok(isTree(after), at);
        corr.set(before, after);
        if (source.has(before)) {
          // (a node the view keeps is the source's own object, untouched)
          assert.equal(after, before, at);
          continue;
        }
        assert.ok(!source.has(after), `${at}: a copy is fresh`);
        assert.equal(Array.isArray(after), Array.isArray(before), at);
        assert.deepEqual(Object.keys(after), Object.keys(before), at);
        for (const key of Object.keys(before)) stack.push([before[key], after[key]]);
      }
    };
    pairs(expected.program, viewed.program);
    for (const node of source)
      if (isNode(node)) {
        const copy = oracle.forth.get(node);
        if (copy !== undefined && !corr.has(copy)) pairs(copy, view.viewOf(node));
      }
    for (const node of source)
      if (isNode(node)) assert.equal(view.viewOf(node), intoView(node, oracle, corr), at);
    for (const [old, made] of corr)
      if (isNode(old) && isNode(made))
        assert.equal(view.sourceOf(made), oracle.back.get(old) ?? old, at);
    sameEntries(
      viewed.picks,
      [...file.picks].map(([target, files]) => [intoView(target, oracle, corr), files]),
      `${at}: picks`,
    );
  });
  const options = request.options;
  const made = view.request.options;
  if (oracle.calls === 0) {
    assert.equal(view.request.files, request.files, what);
    assert.equal(made, options, what);
  } else {
    assert.deepEqual(Object.keys(made), Object.keys(options), what);
    for (const key of [
      "globals",
      "builtins",
      "imageCatalog",
      "capturesTaggedPhotos",
      "scriptCatalog",
    ] as const)
      assert.equal(made[key], options[key], what);
    for (const key of ["sharedWrites", "speakers"] as const) {
      const given = options[key];
      if (given === undefined) assert.equal(made[key], undefined, what);
      else
        sameEntries(
          made[key] ?? [],
          [...given].map(([node, entry]) => [intoView(node, oracle, corr), entry]),
          `${what}: ${key}`,
        );
    }
    if (options.written === undefined) assert.equal(made.written, undefined, what);
    else {
      assert.equal(made.written?.globals, options.written.globals, what);
      sameEntries(
        made.written?.lets ?? [],
        [...options.written.lets].map((node) => intoView(node, oracle, corr)),
        `${what}: written`,
      );
    }
  }
  // (the kinds of the nodes on the way from a call read to its program: the old walk copied each, or read it as its
  // argument)
  const kinds = new Set([...oracle.forth.keys()].map((node) => node.kind));
  return { calls: view.calls, shared, kinds };
}

const main = (source: string): SourceFile[] => [{ path: "main.tease", source }];

/** The expressions a context holds (`@`): a call the view may read, and the shapes beside it that it must not. */
const EXPRESSIONS: readonly string[] = [
  "pass(hostValue)",
  "pass(pass(hostValue))",
  "pass([pass(hostValue), 1])",
  "(pass(hostValue) + pass(1))",
  "((pass(hostValue)))",
  "pass(hostValue).n",
  "pass(given: hostValue)",
  "pass(hostValue, 1)",
  "pass()",
  "(pass)(hostValue)",
  "hostValue.pass(1)",
  "other(hostValue)",
];

/**
 * The statements that hold an expression (`@`): each statement and expression kind of the syntax that holds one stands
 * in one of these or `TOP_CONTEXTS` (checked against `src/ast.ts`, `HOLD_NO_EXPRESSION`).
 */
const CONTEXTS: readonly string[] = [
  "let a = @",
  "let w = @\nw = 2",
  'say "${@}"',
  "repeat @ {}",
  'if @ {\n  say "x"\n} else if @ {\n  say "y"\n} else {\n  let e = @\n}',
  "while @ {\n  break\n}",
  'for i in @ {\n  say "${i}"\n}',
  'for k, v in @ {\n  say "${k}"\n}',
  "for i in 1..=@ {\n}",
  'switch @ {\n  case 1 {\n    let c = @\n  }\n  default {\n    say "d"\n  }\n}',
  "let xs = [@, 1]",
  "let d = dict{ k: @ }",
  "let o = {n: @}",
  "let s = set[@]",
  'say "${hostValue[@]}"',
  "hostValue.add(@)",
  "hostValue.n = @",
  "hostValue.n += @",
  "hostValue[0] -= @",
  "let t = @ is string",
  "let u = not @",
  "let q = @ otherwise 1",
  "let l = toInteger(@, default: 1)",
  "timer async 1 s {\n  let a = @\n}",
  'let m = playAudio async "m.mp3" {\n  at 1 s {\n    let a = @\n  }\n  finish {\n    say "${@}"\n  }\n}',
  'playAudio async "m.mp3" {\n  let a = @\n}',
  'let mo = playAudio async "m.mp3" {\n  beforeEnd @ {\n    say "e"\n  }\n}',
  "playAudio @",
  "let pm = playAudio(file: @, async: true)",
  // (the language refuses a compact command's first operand that starts with a parenthesis)
  'let r = askText "q" + @, hint: @',
  "let r = askText(@, prefill: @)",
  'let c = askChoice "q" + @, @',
  'let y = askBoolean "q" + @, yesText: @',
  'showButton "b" + @',
  'let b = showButton "b" + @, timeout: @',
  "showPermanentButton @ {\n  let a = @\n}",
  "let pb = showPermanentButton @ {\n  let a = @\n}",
  "wait @",
  "timer @",
  "let tm = timer(duration: @, async: true) {\n  let a = @\n}",
  "showImage @",
  'showImage tagged "bed" > @',
  "save @ as @",
  "delete @",
  "let l = load(@, default: @)",
  'showPopup "p" + @',
  "let pp = showPopup(@, buttonText: @)",
  "openUrl(@, buttonText: @)",
  "exportText(@, title: @)",
  "let it = importText(title: @)",
  "goto (@)",
  "call (@)",
  "say @, @",
  "say as ann @",
  "say bubble(color: @) @",
  "let sy = say @",
  "player.firstName = @",
  "let du = (@) s",
  "let an = (@) deg",
  "let tt = @ is not string",
  'switch hostValue {\n  case 1..@ {\n    say "r"\n  }\n  case is string {\n    let c = @\n  }\n}',
];

/** The statements that hold an expression only at a file's top. */
const TOP_CONTEXTS: readonly string[] = [
  "global gv = @",
  'speaker ann {\n  firstName: @\n}\nsay as ann "hi"',
];

/**
 * The statement and expression kinds of the syntax (`src/ast.ts`) that hold no expression, so no call: each other one
 * must stand on the way to a call the family reads.
 */
const HOLD_NO_EXPRESSION: ReadonlySet<string> = new Set([
  "breakStatement",
  "continueStatement",
  "endStatement",
  "exitStatement",
  "labelStatement",
  "hideCameraStatement",
  "hideImageStatement",
  "stopAudioStatement",
  "showCameraStatement",
  "showCameraExpression",
  "speakerSetterStatement",
]);

/**
 * Where a context stands: at a file's top, or in a function's body beside each way its names may or may not shadow
 * the callee (a parameter, a variable or loop variable before or after the call, in a block of its own, another
 * function's or the file's variable).
 */
const PLACES: readonly ((statements: string) => string)[] = [
  (s) => `${s}\n`,
  (s) => `global function run(q) {\n${s}\nreturn q\n}\n`,
  (s) => `global function run(pass) {\n${s}\nreturn pass\n}\n`,
  (s) => `global function run(q) {\nlet pass = 1\n${s}\nreturn q\n}\n`,
  (s) => `global function run(q) {\n${s}\nlet pass = 1\nreturn q\n}\n`,
  (s) => `global function run(q) {\n${s}\nif q {\n  let pass = 1\n}\nreturn q\n}\n`,
  (s) => `global function run(q) {\n${s}\nfor pass in [1] {\n}\nreturn q\n}\n`,
  (s) => `global function run(q) {\nfor k, pass in q {\n}\n${s}\nreturn q\n}\n`,
  (s) => `let pass = 1\nglobal function run(q) {\n${s}\nreturn q\n}\n`,
  (s) =>
    `function other(q) {\nlet pass = 1\nreturn [q]\n}\nglobal function run(q) {\n${s}\nreturn q\n}\n`,
];

/** The places of an expression outside a statement: a parameter's default, a return. */
const FUNCTION_PLACES: readonly ((expression: string) => string)[] = [
  (e) => `global function run(q = ${e}) {\nreturn q\n}\n`,
  (e) => `global function run(q = ${e}) {\nlet pass = 1\nreturn q\n}\n`,
  (e) => `global function run(q) {\nreturn ${e}\n}\n`,
  (e) => `global function run(q) {\nreturn ${e}\nlet pass = 1\n}\n`,
];

/** Where the identity function is declared, for a program in `main.tease`: what decides which files see it. */
const DECLARATIONS: readonly (readonly [string, (program: string) => SourceFile[]])[] = [
  ["a global one in the file", (p) => main(PASS + p)],
  ["the file's own", (p) => main(OWN_PASS + p)],
  ["a global one in another file", (p) => [...main(p), { path: "other.tease", source: PASS }]],
  ["another file's own", (p) => [...main(p), { path: "other.tease", source: OWN_PASS }]],
  [
    "a global one and another file's own of the name",
    (p) => [...main(PASS + p), { path: "other.tease", source: OWN_PASS }],
  ],
  [
    "a global function of the name that is no identity",
    (p) => main(`global function pass(given) {\n  return [given]\n}\n${p}`),
  ],
  [
    "the file's own beside another file's program",
    (p) => [...main(OWN_PASS + p), { path: "other.tease", source: "let z = pass(hostValue)\n" }],
  ],
];

const holes = (text: string, expression: string): string => text.replaceAll("@", expression);

/**
 * Runs `sameView` on each request and tallies its calls; every program of the family parses and is a tree (no object
 * shared).
 */
function family(requests: Iterable<readonly [string, CoreAnalysisRequest | string]>): {
  programs: number;
  calls: number;
  /** The programs with a call read, and those without one. */
  read: number;
  /** The kinds on the way to a call read (`sameView`). */
  kinds: ReadonlySet<string>;
} {
  let programs = 0;
  let calls = 0;
  let read = 0;
  const kinds = new Set<string>();
  const unparsed: string[] = [];
  for (const [what, request] of requests) {
    if (typeof request === "string") {
      unparsed.push(request);
      continue;
    }
    const seen = sameView(request, what);
    assert.equal(seen.shared, 0, `${what}: the parser shares an object`);
    programs += 1;
    calls += seen.calls;
    if (seen.calls > 0) read += 1;
    for (const kind of seen.kinds) kinds.add(kind);
  }
  assert.deepEqual(unparsed, []);
  return { programs, calls, read, kinds };
}

test("each form of the language holds an identity call as the old walk read it, at a file's top and in a function beside each shadowing (#2810)", () => {
  function* requests(): Generator<readonly [string, CoreAnalysisRequest | string]> {
    for (const context of CONTEXTS)
      for (const expression of EXPRESSIONS)
        for (const place of PLACES) {
          const program = place(holes(context, expression));
          yield [program, parsedRequest(main(PASS + program))];
        }
    for (const context of TOP_CONTEXTS)
      for (const expression of EXPRESSIONS) {
        const program = holes(context, expression);
        yield [program, parsedRequest(main(PASS + program))];
      }
    for (const expression of EXPRESSIONS)
      for (const place of FUNCTION_PLACES) {
        const program = place(expression);
        yield [program, parsedRequest(main(PASS + program))];
      }
  }
  const { programs, calls, read, kinds } = family(requests());
  assert.equal(
    programs,
    (CONTEXTS.length * PLACES.length + TOP_CONTEXTS.length + FUNCTION_PLACES.length) *
      EXPRESSIONS.length,
  );
  // (a call read and one kept in each kind of place: a calls' form, the shadowed ones, the shapes beside them)
  assert.ok(read > 0 && read < programs, `${calls} calls read in ${read} of ${programs} programs`);
  // every statement and expression of the syntax that holds an expression stands on the way to a call read
  const syntax = readFileSync(new URL("../../../src/ast.ts", import.meta.url), "utf8");
  const declared = new Set(
    [...syntax.matchAll(/kind: "(\w+(?:Statement|Expression))"/gu)].map((found) => found[1]!),
  );
  assert.deepEqual(
    [...declared].filter((kind) => !HOLD_NO_EXPRESSION.has(kind) && !kinds.has(kind)).sort(),
    [],
  );
});

test("which files see the identity function decides as the old walk did, for each form (#2810)", () => {
  function* requests(): Generator<readonly [string, CoreAnalysisRequest | string]> {
    for (const [declared, files] of DECLARATIONS)
      for (const context of CONTEXTS)
        for (const expression of ["pass(hostValue)", "pass(pass(hostValue))"])
          for (const place of [PLACES[0]!, PLACES[1]!]) {
            const program = place(holes(context, expression));
            yield [`${declared}: ${program}`, parsedRequest(files(program))];
          }
  }
  const { programs, read } = family(requests());
  assert.equal(programs, DECLARATIONS.length * CONTEXTS.length * 4);
  assert.ok(read > 0 && read < programs, `a call read in ${read} of ${programs} programs`);
});

/** Every method that changes its receiver (`changesReceiver`'s tables), and reading ones beside them. */
const METHODS: readonly string[] = [
  ...Object.keys(LIST_METHODS).filter((name) => listMethod(name)?.changes !== undefined),
  ...Object.keys(DICT_METHODS).filter((name) => changesEntries(name)),
  "copyFrom",
  "contains",
  "toList",
  "union",
];

test("a call in every place slot, through each receiver chain and each method that changes its receiver, as the old walk kept it (#2810)", () => {
  const receivers = [
    "pass(box)",
    "pass(pass(box))",
    "(pass(box))",
    "((pass(box)).a)",
    "pass(box).a[0]",
  ];
  function* requests(): Generator<readonly [string, CoreAnalysisRequest | string]> {
    for (const receiver of receivers) {
      const statements = [
        `${receiver}.n = pass(1)`,
        `${receiver}[0] = 1`,
        `${receiver}.a[pass(0)].b += 1`,
        `(${receiver}).n -= 1`,
        ...METHODS.flatMap((method) => [
          `${receiver}.${method}(pass(1))`,
          `${receiver}.a.${method}(1)`,
          `say "\${${receiver}.${method}}"`,
        ]),
      ];
      for (const statement of statements)
        for (const place of [PLACES[0]!, PLACES[1]!]) {
          const program = place(`let box = hostValue\n${statement}`);
          yield [program, parsedRequest(main(PASS + program))];
        }
    }
  }
  assert.ok(METHODS.length > 8);
  const { programs, read } = family(requests());
  assert.ok(
    programs > 500 && read > 0 && read < programs,
    `a call read in ${read} of ${programs} programs`,
  );
  // (a grouped method's call, read as its ungrouped twin, r4-519: the identity call in its receiver stays a call, as
  // the old walk kept it, and the view's call is the method's)
  let grouped = 0;
  // (each receiver once, in parentheses or not: `(pass(box))` is one of them already)
  const groupedReceivers = new Set(receivers.flatMap((receiver) => [receiver, `(${receiver})`]));
  for (const receiver of groupedReceivers)
    for (const method of METHODS)
      for (const place of [PLACES[0]!, PLACES[1]!]) {
        const program = place(`let box = hostValue\n(${receiver}.${method})(1)`);
        const request = parsedRequest(main(PASS + program));
        assert.ok(typeof request !== "string", program);
        const view = identityView(request);
        assert.equal(view.calls, oracleView(request.files).calls, program);
        assert.equal(view.grouped, 1, program);
        const source = [...objectsOf(request.files[0]!.program)].find(
          (node): node is CallExpression =>
            isCall(node) && node.callee.kind === "parenthesizedExpression",
        )!;
        const viewed = view.viewOf(source);
        assert.ok(viewed.kind === "callExpression", program);
        assert.equal(view.sourceOf(viewed), source, program);
        let member = source.callee;
        while (member.kind === "parenthesizedExpression") member = member.expression;
        // (the method itself, or its copy where an identity call in its receiver is read)
        assert.equal(viewed.callee, view.viewOf(member), program);
        grouped += 1;
      }
  assert.equal(grouped, groupedReceivers.size * METHODS.length * 2);
});

test("the request's picks and options read through the view as the old walk's maps read them (#2810)", () => {
  // (the front end's request: its picks, shared writes, written variables and speakers, each on a node of the view)
  const sources: readonly SourceFile[][] = [
    main(`${PASS}let w = pass(hostValue)\nw = 2\nlet v = [pass(1)]\nv.add(2)\nexit\n`),
    main(
      `${PASS}if hostValue {\n  let w = pass(hostValue)\n  timer async 1 s {\n    w = pass(2)\n  }\n}\nexit\n`,
    ),
    main(`${PASS}speaker ann { name: "Ann" }\nsay as ann "\${pass(speaker.name)}"\nexit\n`),
    [
      {
        path: "main.tease",
        source: `${PASS}if pass(hostValue) {\n  call "parts/*.tease"\n}\nexit\n`,
      },
      { path: "parts/a.tease", source: 'say "a"\nend\n' },
    ],
  ];
  const translated = { written: 0, sharedWrites: 0, speakers: 0, picks: 0 };
  for (const files of sources) {
    const request = coreRequest(files);
    assert.ok(request !== null, files[0]!.source);
    assert.ok(sameView(request, files[0]!.source).calls > 0, files[0]!.source);
    const options = request.options;
    translated.written += options.written?.lets.size ?? 0;
    translated.sharedWrites += options.sharedWrites?.size ?? 0;
    translated.speakers += options.speakers?.size ?? 0;
    for (const file of request.files) translated.picks += file.picks.size;
  }
  for (const [what, count] of Object.entries(translated)) assert.ok(count > 0, what);
});

test("syntax 30,008 deep gives the old walk's view without the native stack (#2810)", () => {
  const deep = ".x".repeat(30_008);
  for (const source of [
    `let a = pass(hostValue)${deep}\n`,
    `let box = hostValue\npass(box)${deep} = pass(1)\n`,
    `let box = hostValue\n(pass(box))${deep}.add(pass(1))\n`,
    `global function run(q) {\n  let a = pass(q)${deep}\n  return a\n}\n`,
  ]) {
    const request = parsedRequest(main(PASS + source));
    if (typeof request === "string") assert.fail(request);
    const seen = sameView(request, source.slice(0, 40));
    assert.ok(seen.calls > 0);
  }
});

const many = (k: number, row: (index: number) => string, by = "\n"): string =>
  Array.from({ length: k }, (_, i) => row(i)).join(by) + (by === "\n" ? "\n" : "");

/**
 * The sources whose view's work grows with `k` along one dimension each (#2810): statements that each
 * read a call, a chain of members above a call read, calls read in one list, functions that each read one, files that
 * each read one.
 */
const GROWTH: readonly (readonly [string, (k: number) => SourceFile[]])[] = [
  ["statements", (k) => main(PASS + many(k, (i) => `let v${i} = pass(1)`))],
  ["member-chain depth", (k) => main(`${PASS}let a = pass(hostValue)${".x".repeat(k)}\n`)],
  ["read-call width", (k) => main(`${PASS}let a = [${many(k, (i) => `pass(${i})`, ", ")}]\n`)],
  [
    "functions",
    (k) =>
      main(PASS + many(k, (i) => `global function f${i}(q) {\n  let r = pass(q)\n  return r\n}`)),
  ],
  [
    "files",
    (k) => [
      ...main(PASS),
      ...Array.from({ length: k }, (_, i) => ({
        path: `f${i}.tease`,
        source: "let v = pass(1)\n",
      })),
    ],
  ],
];

test("the view's work grows linearly and stays at most the old walk's, along each dimension at three doublings (#2810)", () => {
  for (const [dimension, source] of GROWTH) {
    const sizes = [1024, 2048, 4096].map((k) => {
      const request = parsedRequest(source(k));
      if (typeof request === "string") assert.fail(request);
      return { k, now: identityView(request).steps, before: oracleView(request.files).steps };
    });
    sizes.forEach(({ k, now, before }, index) => {
      const at = `${dimension}, k = ${k}: ${now} units, the old walk ${before}`;
      assert.ok(now <= before, at);
      const half = sizes[index - 1];
      if (half === undefined) return;
      // (a doubling at most doubles it, and adds no more than it added to the old walk)
      assert.ok(now <= 2 * half.now, at);
      assert.ok(now - half.now <= before - half.before, at);
    });
  }
});
