// pins: listed parentheses-unwrapping sites | line /^ {4}\d+,$|^ {2}"[^"]+": \[\d+, "/u
// #2493: the type analysis reads a call of an identity function as its argument in parentheses (`identity-view.ts`).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import type { CallExpression, ParenthesizedExpression } from "../../src/ast.js";
import { parse } from "../../src/parser.js";
import { identityView } from "../../src/type-inference/core/identity-view.js";
import { coreRequest, type SourceFile } from "../helpers/type-core-analysis.js";
import {
  analysisByLine,
  checkedByLine,
  compiledByLine,
  markedSource,
  MODES,
  type Mode,
} from "../helpers/type-core-oracles.js";

const main = (source: string): SourceFile[] => [{ path: "main.tease", source }];
const PASS = "global function pass(given) {\n  return given\n}\n";
const OWN_PASS = "function pass(given) {\n  return given\n}\n";

test("which calls the analysis reads as their argument", () => {
  // [form, files, calls read as their argument; null where the names fail before the analysis]
  const rows: readonly (readonly [string, readonly SourceFile[], number | null])[] = [
    ["a file's own helper", main(`${OWN_PASS}let a = pass(3)\nrepeat a {}\nexit`), 1],
    [
      "a global helper, from another file",
      [
        { path: "main.tease", source: 'let a = pass(3)\nsay "${a}"\nexit' },
        { path: "other.tease", source: PASS },
      ],
      1,
    ],
    [
      "a parameter of the helper's name in another file",
      [
        { path: "main.tease", source: `${OWN_PASS}let a = pass(3)\nsay "\${a}"\nexit` },
        { path: "other.tease", source: "global function run(pass) {\n  return pass\n}\n" },
      ],
      1,
    ],
    [
      "a variable of the helper's name in another file",
      [
        { path: "main.tease", source: `${OWN_PASS}let a = pass(3)\nsay "\${a}"\nexit` },
        {
          path: "other.tease",
          source: "global function run {\n  let pass = [1]\n  return pass\n}\n",
        },
      ],
      1,
    ],
    ["a named argument", main(`${PASS}let a = pass(given: 3)\nrepeat a {}\nexit`), 0],
    ["a method of the helper's name", main(`${PASS}let xs = [1]\nlet a = xs.pass(3)\nexit`), 0],
    [
      "two files' own helpers of one name",
      [
        { path: "main.tease", source: `${OWN_PASS}let a = pass(3)\nsay "\${a}"\nexit` },
        {
          path: "other.tease",
          source: 'function pass(given) {\n  return [given]\n}\nlet b = pass(4)\nsay "${b}"\n',
        },
      ],
      0,
    ],
    [
      "a typed parameter",
      main('function pass(given: number) {\n  return given\n}\nsay "${pass(3)}"\nexit'),
      0,
    ],
    [
      "a parameter's default",
      main('function pass(given = 1) {\n  return given\n}\nsay "${pass(3)}"\nexit'),
      0,
    ],
    [
      "a result type",
      main('function pass(given): number {\n  return given\n}\nsay "${pass(3)}"\nexit'),
      0,
    ],
    [
      "two parameters",
      main('function pass(given, other) {\n  return given\n}\nsay "${pass(3, 4)}"\nexit'),
      0,
    ],
    [
      "a body that does more",
      main('function pass(given) {\n  say "x"\n  return given\n}\nsay "${pass(3)}"\nexit'),
      0,
    ],
    // the front end refuses a name that shadows a function, and a call through a value
    [
      "a parameter's call",
      main(`${PASS}global function run(pass) {\n  return pass(3)\n}\nsay "\${run(1)}"\nexit`),
      null,
    ],
    [
      "a variable's call",
      main(
        `${PASS}global function run {\n  let pass = 2\n  return pass(3)\n}\nsay "\${run}"\nexit`,
      ),
      null,
    ],
    ["a loop variable", main(`${PASS}for pass in [1, 2] {\n  say "\${pass}"\n}\nexit`), null],
    [
      "a nested function",
      main(
        `${PASS}function run {\n  function pass(given) {\n    return [given]\n  }\n  return pass(1)\n}\nsay "\${run}"\nexit`,
      ),
      null,
    ],
    ["a call through a value", main(`${PASS}let f = pass\nlet a = f(3)\nexit`), null],
    // a place slot keeps the call (its result is a copy); a value beside it does not
    [
      "a store's receiver, and its value",
      main(`${PASS}let box = {n: 1}\npass(box).n = pass(2)\nexit`),
      1,
    ],
    [
      "a store's receiver below a property and an element, in parentheses",
      main(`${PASS}let box = {a: [{n: 1}]}\n(pass(box)).a[pass(0)].n += 1\nexit`),
      1,
    ],
    [
      "a changing method's receiver, and its argument",
      main(`${PASS}let xs = [1]\npass(xs).add(pass(2))\nexit`),
      1,
    ],
    ["a reading method's receiver", main(`${PASS}let xs = [1]\nsay "\${pass(xs).count}"\nexit`), 1],
    [
      "a null test's and a comparison's operands (a test reads a value)",
      main(`${PASS}let a = hostValue\nif pass(a) != null and pass(a.n) < 2 {\n  say "x"\n}\nexit`),
      2,
    ],
    [
      "a type test's subject and a switch subject (a test reads a value)",
      main(
        `${PASS}let a = hostValue\nif pass(a) is string {\n  say "x"\n}\nswitch pass(a) {\n  case is string {\n    say "s"\n  }\n}\nexit`,
      ),
      2,
    ],
  ];
  for (const [form, files, calls] of rows) {
    const request = coreRequest(files);
    assert.equal(request === null ? null : identityView(request).calls, calls, form);
  }
});

test("a call of an identity function is read as its argument: the parentheses, whose source is the call again, neither of which a caller may take for the other (#4744, #5125)", () => {
  const request = coreRequest(main(`${PASS}let a = pass(3)\nrepeat a {}\nexit`));
  assert.ok(request !== null);
  const statement = request.files[0]?.program.statements[1];
  assert.ok(statement?.kind === "letStatement" && statement.initializer.kind === "callExpression");
  const view = identityView(request);
  assert.equal(view.calls, 1);
  const viewed = view.viewOf(statement.initializer);
  // @ts-expect-error -- the view of a call may be the parentheses that read it.
  void (viewed satisfies CallExpression);
  assert.ok(viewed.kind === "parenthesizedExpression");
  const source = view.sourceOf(viewed);
  // @ts-expect-error -- the source of parentheses may be the call they read.
  const parentheses: ParenthesizedExpression = source;
  assert.equal(parentheses, statement.initializer);
});

test("an identity call keeps a narrowing as its argument in parentheses does, and ends what the argument ends", () => {
  // ADR 0021 rule 5.5 drops a check across "code that may run and change the path: a call"; the call of an identity
  // function runs its argument and nothing else
  const kept =
    'global data: string? = null\nglobal function change {\n  data = null\n  return 1\n}\nif hostValue {\n  data = "s"\n}\n' +
    'if data != null {\n  let other = ⟦5⟧\n  say "${data.length} ${other}"\n}\nlet x = change()\nexit';
  const ended =
    'global data: string? = "a"\nglobal function change {\n  data = null\n  return 1\n}\n' +
    'if data != null {\n  let other = ⟦change()⟧\n  say "${data.length} ${other}"\n}\nexit';
  for (const marked of [kept, ended]) {
    const files = (form: "pass" | "parentheses"): SourceFile[] => main(markedSource(marked, form));
    for (const mode of MODES)
      assert.equal(
        analysisByLine(files("pass"), mode),
        analysisByLine(files("parentheses"), mode),
        marked,
      );
  }
});

// Sources whose marked expressions pass through the helper: each gives what its twin gives, which declares the helper
// and calls it nowhere, in the analysis and in the finished compile and its run. Each row names what it reads across
// the view's boundary, and a run-time check's row the failure its run stops with.
const WRAPPED: readonly (readonly [string, string, string?])[] = [
  [
    "a run-time check of a typed variable's start value",
    'let w: integer = ⟦hostValue⟧\nsay "${w}"\nexit',
    "TSR058",
  ],
  [
    "a run-time check of a repeat count",
    'say "before"\nrepeat ⟦hostValue⟧ {\n  say "x"\n}\nexit',
    "TSR043",
  ],
  [
    "a written variable's start value (the front end's written variables)",
    'let text = ⟦"7,25"⟧\ntext = "  +7.25e1  "\nlet result = toNumber(text, default: 0.0)\nsay "${result}"\nexit',
  ],
  [
    "a function's sole return value",
    'global function ratio {\n  return ⟦3 / 2⟧\n}\nlet r = ratio()\nsay "${r}"\nexit',
  ],
  [
    // (a comparison's operand is a place slot, r4-452: the operands of its operand are values)
    "list elements and property values, a condition and the operands of a comparison's operand",
    "let point = {x: ⟦1⟧, ys: [⟦2⟧, ⟦2.5⟧]}\nif ⟦⟦point.x⟧ + ⟦1⟧ > 1⟧ {\n  repeat point.ys[0] {}\n}\nexit",
  ],
  ["a comparison's operand", 'let a = "s"\nif ⟦a⟧ == "s" {\n  say a\n}\nexit'],
];

test("a load's default passed through an identity function gives its twin's analysis", () => {
  // (the plan keeps the call: a default that is a call runs as instructions and its value is checked against the
  // load's type, `lowerLoadTask`, where a literal default stays inside the load)
  const marked = 'let n: integer = load("count", default: ⟦0⟧)\nsay "${n}"\nexit';
  for (const mode of MODES)
    assert.equal(
      analysisByLine(main(markedSource(marked, "pass")), mode),
      analysisByLine(main(markedSource(marked, "plain")), mode),
    );
});

test("a source whose values pass through an identity function gives what its twin gives, compiled and run past the syntax check that refuses a function", () => {
  for (const [what, marked, stop] of WRAPPED) {
    const twin = main(markedSource(marked, "plain"));
    const wrapped = main(markedSource(marked, "pass"));
    for (const mode of MODES) {
      assert.equal(analysisByLine(wrapped, mode), analysisByLine(twin, mode), what);
      const compiled = compiledByLine(wrapped, mode, ["hostValue"], "refused", { hostValue: "s" });
      assert.deepEqual(
        compiled,
        compiledByLine(twin, mode, ["hostValue"], "refused", { hostValue: "s" }),
        what,
      );
      if (stop !== undefined)
        assert.ok(
          compiled.run?.some((event) => event.startsWith(`${stop} at line `)),
          what,
        );
    }
  }
});

test("a widened identity result adds no run-time stop to its twin's run, past the syntax check that refuses a function", () => {
  // rule 1.2 makes `a` a number by the other calls, and its `repeat` a compile error the build does not give (#1173's
  // gap); the value is 3 when the script runs. A relation only: the route does not take a function yet.
  const marked = "let a = ⟦3⟧\nlet b = ⟦null⟧\nlet c = ⟦1.5⟧\nrepeat a {}\nexit";
  const stops = (form: "plain" | "pass", mode: Mode): readonly string[] | undefined =>
    compiledByLine(main(markedSource(marked, form)), mode).run?.filter((event) =>
      event.startsWith("TSR"),
    );
  for (const mode of MODES) assert.deepEqual(stops("pass", mode), stops("plain", mode));
});

const WITNESS_WHAT = "the receiver of a method whose callee is in parentheses";
const WITNESS = 'let xs = []\nlet held = xs\n(⟪xs⟫.add)(1)\nxs.add("s")\nsay "${xs[0]}"\nexit';

/**
 * Sources whose `⟪argument⟫` stands in a place slot, as `pass(argument)` or as `held`, a copy of the argument that the
 * line before declares in both forms: the call stays a call, its result a copy (#2493, r4-452).
 */
const PLACES: readonly (readonly [string, string])[] = [
  [
    "a store's receiver",
    'let box = {n: null}\nlet held = box\n⟪box⟫.n = 1\nlet whole: integer = box.n\nsay "${whole}"\nexit',
  ],
  [
    "a compound store's receiver",
    'let box = {n: 1}\nlet held = box\n⟪box⟫.n += 0.5\nlet whole: integer = box.n\nsay "${whole}"\nexit',
  ],
  [
    "an element store's receiver",
    'let xs = [null, 2]\nlet held = xs\n⟪xs⟫[0] = 1\nlet first: integer = xs[0]\nsay "${first}"\nexit',
  ],
  [
    "a store's receiver below a property",
    'let box = {a: {n: null}}\nlet held = box\n⟪box⟫.a.n = 1\nlet whole: integer = box.a.n\nsay "${whole}"\nexit',
  ],
  [
    "the receiver of `add`",
    'let xs = [1]\nlet held = xs\n⟪xs⟫.add(null)\nfor x in xs {\n  let v: integer = x\n  say "${v}"\n}\nexit',
  ],
  [
    "the receiver of `addAll`",
    'let xs = [1]\nlet held = xs\n⟪xs⟫.addAll([null])\nfor x in xs {\n  let v: integer = x\n  say "${v}"\n}\nexit',
  ],
  [
    "the receiver of a list method that changes it",
    'let xs = [null, 2]\nlet held = xs\nlet gone = ⟪xs⟫.removeAt(0)\nlet first: integer = xs[0]\nsay "${first} ${gone}"\nexit',
  ],
  [
    "the receiver of a dict method that changes it",
    'let d = dict{"a": null, "b": 2}\nlet held = d\nlet gone = ⟪d⟫.remove("a")\nfor k, v in d {\n  let w: integer = v\n  say "${k} ${w} ${gone}"\n}\nexit',
  ],
  [
    "the receiver of a changing method below an element",
    'let rows = [[1]]\nlet held = rows\n⟪rows⟫[0].add(null)\nfor x in rows[0] {\n  let v: integer = x\n  say "${v}"\n}\nexit',
  ],
  // the final re-check's witness (#2537): the collector reads a method through the parentheses around its callee
  [WITNESS_WHAT, WITNESS],
];

const placeForm = (marked: string, form: "pass" | "copy"): SourceFile[] =>
  main(
    PASS +
      marked.replace(/⟪([^⟫]*)⟫/gu, (_, argument: string) =>
        form === "pass" ? `pass(${argument})` : "held",
      ),
  );

/** `found` less each member of `kept`, as many times as `kept` holds it. */
const less = (found: readonly string[], kept: readonly string[]): string[] => {
  const left = [...kept];
  return found.filter((member) => {
    const at = left.indexOf(member);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
};

/**
 * `source` with parentheses, once and doubled, around each expression on the way from its statement to each call of
 * `pass` (the call, each receiver and callee above it, a method's call), one place per source (R49).
 */
function parenthesized(source: string): string[] {
  type Tree = { readonly [member: string]: unknown };
  const isTree = (value: unknown): value is Tree => value !== null && typeof value === "object";
  const text = (value: unknown, member: string): string => {
    const found = isTree(value) ? value[member] : undefined;
    return typeof found === "string" ? found : "";
  };
  const offset = (value: Tree, edge: "start" | "end"): number | null => {
    const span = value["span"];
    const at = isTree(span) ? span[edge] : undefined;
    const found = isTree(at) ? at["offset"] : undefined;
    return typeof found === "number" ? found : null;
  };
  const holders = new Map<Tree, { readonly holder: Tree; readonly key: string }>();
  const calls: Tree[] = [];
  const stack: [unknown, Tree | null, string][] = [[parse(source).program, null, ""]];
  for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
    const [value, holder, key] = at;
    if (!isTree(value)) continue;
    if (holder !== null) holders.set(value, { holder, key });
    if (text(value, "kind") === "callExpression" && text(value["callee"], "name") === "pass")
      calls.push(value);
    for (const [member, child] of Object.entries(value))
      if (member !== "span") stack.push([child, value, member]);
  }
  const out: string[] = [];
  for (const call of calls)
    for (
      let node: Tree = call, up = holders.get(node);
      up !== undefined && !text(node, "kind").endsWith("Statement");
      node = up.holder, up = holders.get(node)
    ) {
      // (an assignment's target is no expression of its own, nor a statement's call in parentheses a statement; a list
      // holds an argument, no expression)
      const target =
        (text(up.holder, "kind") === "assignmentStatement" && up.key === "target") ||
        text(up.holder, "kind") === "expressionStatement";
      const [start, end] = [offset(node, "start"), offset(node, "end")];
      if (target || !text(node, "kind").endsWith("Expression") || start === null || end === null)
        continue;
      for (const [open, close] of [
        ["(", ")"],
        ["((", "))"],
      ])
        out.push(
          source.slice(0, start) + open + source.slice(start, end) + close + source.slice(end),
        );
    }
  return out;
}

test("parentheses on the way from the statement to a call in a place slot leave the analysis as it is (#2493)", () => {
  for (const [what, marked] of PLACES) {
    const files = placeForm(marked, "pass");
    const variants = parenthesized(files[0]!.source);
    assert.ok(variants.length >= 2, what);
    assert.deepEqual(
      variants.filter((source) => coreRequest(main(source)) === null),
      [],
      `${what}: each form parses and resolves`,
    );
    for (const source of variants) {
      assert.equal(identityView(coreRequest(main(source))!).calls, 0, source);
      for (const mode of MODES)
        assert.equal(analysisByLine(main(source), mode), analysisByLine(files, mode), source);
    }
  }
});

test("a call in a place slot stays a call: no error its copy does not give but TSV067, every run-time check its copy has (#2493)", () => {
  for (const [what, marked] of PLACES) {
    assert.equal(identityView(coreRequest(placeForm(marked, "pass"))!).calls, 0, what);
    // (a statement that changes the call's result itself loses the change with that copy: TSV067, V30 §16, #2590)
    const slot = (PASS + marked).split("\n").findIndex((line) => line.includes("⟪")) + 1;
    const lost = /^\(*⟪/u.test((PASS + marked).split("\n")[slot - 1]!)
      ? [`main.tease:${slot} TSV067`]
      : [];
    for (const mode of MODES) {
      const called = checkedByLine(placeForm(marked, "pass"), mode)!;
      const copied = checkedByLine(placeForm(marked, "copy"), mode)!;
      assert.deepEqual(
        less(called.errors, copied.errors),
        lost,
        `${what}: ${JSON.stringify(mode)}`,
      );
      assert.deepEqual(less(copied.checks, called.checks), [], `${what}: ${JSON.stringify(mode)}`);
    }
  }
});

/**
 * Every reader of the analysis that unwraps parentheses (#2493, R41), by file: its mentions of a parenthesized
 * expression and its calls of the helpers that unwrap one (`unwrap`, `unwrapped`, `peel`), and the place slots among
 * them, the slots through which a write reaches (P1 a store's receiver chain, P2 a changing method's receiver), which the
 * view keeps as calls (`placeSlots`); every other reads a value, which a call's copy shares when it runs, a test's
 * subject too (it writes nothing). A new reader that names the kind or one of these helpers fails here until it is
 * classed; the count resolves no binding, so a helper imported under another name is not found.
 */
const UNWRAPPING: Readonly<Record<string, readonly [number, string]>> = {
  "checker/expressions.ts": [
    6,
    "values: every expression before its kind is looked at, with the case that is left over by then (`#giving`), a length, what a part is read of, down its path (`#part`), and of a test for `null` the side that is written `null` and the other (`#operation`)",
  ],
  "checker/lines.ts": [1, "values: a `for`'s collection, to see whether it is written empty"],
  "collector.ts": [
    14,
    "places: parentheses' own place (`#expression`), stored into only as a store's receiver (P1, `#assignment`) or a changing method's (P2, `#call`); `#mutate` (P1, P2); `#speakerName` and the speaker receivers it names (P1, P2's `copyFrom`, else a speaker's read); `label` (P2's receiver, named); the rest values, a switch's start value (ADR 0021 rule 1.11) among them",
  ],
  "core/admission/governed.ts": [
    1,
    "a value: a place's own expression, read for the cell a selector reads (`expressionOf`)",
  ],
  "core/admission/groups.ts": [
    5,
    "values: a copy operand's form, a record literal cell's value and a selected cell's record, read for landing discovery (`operandForm`, `placeOf`, `edgesIn`)",
  ],
  "core/admission/literals/reserve.ts": [
    11,
    "values: a selected literal's parent and object, a `let`'s start value, a cell's place, a copy's start value, the cells along one path (`reserveCells`, #4551), an initializer that names a host global (`reserveRequest`); an identity call's own parentheses, its place left unknown and its cell never reserved (`substituted`)",
  ],
  "core/admission/message-text.ts": [
    1,
    "a value: a text store's receiver and stored value, read at their own nodes as the route's screen reads them",
  ],
  "core/backend.ts": [
    2,
    "values: a read's projection links through their parentheses, charged before its answer (`answerAt`)",
  ],
  "core/check-result/answer-comparisons.ts": [
    2,
    "a comparison's two sides, each an answer or a value",
  ],
  "core/check-result/argument-values.ts": [
    1,
    "values: an argument, down to the list or set written there (`elementsOf`)",
  ],
  "core/check-result/call-items.ts": [
    5,
    "place: the add's receiver (P2); values: its batch and the helper's parameter reads, guard and returned batch (#6475)",
  ],
  "core/check-result/changed-copies.ts": [
    12,
    "places: the chain from a store's object (P1) or from a statement call's receiver, its callee read through parentheses, to its root, a changing method's receiver P2, an add's receiver as the link no unknown of its own takes; the rest values: a statement's call, a link's value at its nearest read",
  ],
  "core/check-result/check-result.ts": [
    14,
    "places: a store's target chain (P1, the written variable's root); the rest values: a count, an argument, a `removeAt` position, an expression's type, a call's callee, the range a loop, `toList()` or a draw reads in place (a draw's twice, as the view and as the source has it), and for a written range's warning its two bounds and the parentheses around it, where an error may stand (`grouped`, #7875)",
  ],
  "core/check-result/constant-writes.ts": [
    5,
    "places: the chain from a store's object (P1) or from a changing method's receiver (P2) to its root, and the place its error stands at; the rest values: a statement's call and its callee",
  ],
  "core/check-result/chosen-check.ts": [
    3,
    "values: a supplier's, the stored value's and a shown or returned read's parentheses as written, an identity call's apart (`grouped`), and a leaf's parentheses or identity call (`Leaves`)",
  ],
  "core/check-result/conversion-operands.ts": [
    4,
    "values: an `otherwise`'s two sides, the expression a node stands for, and a numeric default and its signs' operands, each read as the value it gives (`partsOf`, `expressionNode`, `writtenDefault`)",
  ],
  "core/check-result/form-starts.ts": [
    1,
    "a value: an askForm's `fields:` as written (`formDecisions`)",
  ],
  "core/check-result/function-places.ts": [
    22,
    "values: a kept check's stored value and its literal parts, a stored argument's or default's whole value (`#judge`), an argument's value as written and the read inside its parentheses (`#at`), a store's stored value against a refused diagnostic's site (`#untypedOverAllCalls`, `#transferOverAllCalls`, `unowed`, and the count's `#untypedBecause`, `#transferBecause`), a returned value and its `otherwise`'s operands against a site (`returnOwesNothing`), a returned value and the one that decided the result (`#returnsDisagree`), a decider's form (`#transferBecause`), a load's key as written (`#ownInputs`)",
  ],
  "core/check-result/held-names.ts": [
    6,
    "values: a store as a call, that call's callee and its receiver as a name, a store target's receiver as a name (`#added`), a variable's whole value and its `default:` (`#written`)",
  ],
  "core/check-result/insertions.ts": [
    6,
    "places: an add's receiver as a name or a part of one (`insertionRefusals`); values: a list's start literal (`startOf`), an argument's parentheses its walk descends (`argumentWalk`); the count's reasons: a receiver's start and an add's receiver (`receiverClass`, `otherClass`)",
  ],
  "core/check-result/known-arguments.ts": [
    1,
    "values: a known argument past its parentheses, where another check reads it (`knownArgumentErrors`)",
  ],
  "core/check-result/lengths.ts": [1, "values: a wait's or a timer's range of units"],
  "core/check-result/literal-cell-checks.ts": [
    34,
    "values: a cell and the literal it is in, a peer, a region's form, a selection of a cell, a store's value, a method's callee and receiver, a compared batch's outermost literal",
  ],
  "core/check-result/literal-cell-forms.ts": [
    1,
    "a value form: a grouping among the forms whose evaluation runs a cell's check (`ORDERED`)",
  ],
  "core/check-result/literal-cell-rule.ts": [
    16,
    "values: a literal's parent through parentheses, a statement's value, a speaker's start value, a call's callee, a store's value, a read's object, a member's receiver, a choice option, a cell screened and a cell walked, a warning's literal; targets: what a store or an add changes, and each holder above it (`storedProperties`)",
  ],
  "core/check-result/media-values.ts": [1, "values: a play's `repeat:` written `true`"],
  "core/check-result/operand-errors.ts": [
    8,
    "values: an operand as written (a list, a read), a list's elements written in place, and its own place beside the call's other operands; a pacing as the call it is; the site inside the parentheses of an operand whose row has one error for every kind (`otherKinds`), and one as the call it is (`writtenOtherwise`)",
  ],
  "core/check-result/otherwise.ts": [4, "values: a fallback's read and its literals"],
  "core/check-result/own-handles.ts": [
    1,
    "a value: a `let`'s or a global's play (`ownHandlesRefused`)",
  ],
  "core/check-result/per-call-stores.ts": [
    2,
    "values: a call's argument or a known store's value, on the source a whole-number literal it writes itself (`writtenInteger`)",
  ],
  "core/check-result/reserved-cells.ts": [
    2,
    "values: a reserved cell's value, by its site and as the rule's key (`reservedCells`, #4551)",
  ],
  "core/check-result/ruled-out-selections.ts": [
    1,
    "a value: a comparison's operand read for the `.length` of a list known empty",
  ],
  "core/check-result/runtime-plan.ts": [
    6,
    "values: a load's key, a stored argument's or default's whole value, a store's stored value against an owed check's site (`runtimeChecks`, twice, and the count's reasons, twice)",
  ],
  "core/check-result/single-call-join.ts": [
    7,
    "values: a join's stored list, the call's argument, a seed's literal and its items, a joined item, an add's receiver (`#prove`, `seededKind`, `#uses`)",
  ],
  "core/check-result/slice-index.ts": [
    10,
    "places: a store's target chain (P1, a stored parameter's or global's root, `targetRoot`); the rest values: a method's callee read through parentheses, its receiver visited as without them, an operand's sites, a count's or an index's role, a node's site, a transferred value's site, a dict literal key's site, a `remove`'s key site; `unwrapped` itself, each parenthesis charged",
  ],
  "core/check-result/start-values.ts": [
    2,
    "values: parentheses of a start value of literals and a `script` path's literal through them (`ofLiterals`)",
  ],
  "core/check-result/written-literal-lets.ts": [
    9,
    "values: a `let`'s start value, a changing call's callee, an `addAll`'s list, a write's value and each cell of its literals, a key and the dict it reads, a dict's and a copied record's start value",
  ],
  "core/check-result/storage.ts": [
    4,
    "values: a load default's literal kind and literal parts, whether it reads a variable (`writtenDefaultPlan`), and a saved value's form (`savedForm`)",
  ],
  "core/check-result/store-contracts.ts": [
    8,
    "values: literal data, a level's collections and objects, a value's provenance",
  ],
  "core/check-result/stored-asks.ts": [1, "a stored value that is an `askChoice`"],
  "core/check-result/tested-steps.ts": [
    3,
    "values: a tested read, what a step of its path reads from or by, and the list or dict a store changes",
  ],
  "core/check-result/ways.ts": [
    8,
    "values: the read a way's test or a `switch` reads and its producer, a condition and a comparison's operands as `conditionShape` reads them, a case value and a signed one's operand, a `repeat` count's parts",
  ],
  "core/consumers/operations/fallback-source.ts": [
    3,
    "values: a fallback's operand and a `load`'s key and default through authored parentheses, an identity call's where the view reads one (`readForm`, `authored`)",
  ],
  "core/consumers/reports/diagnostics.ts": [
    4,
    "values: a receiver's and an operand's value, a kind present",
  ],
  "core/contract/terms.ts": [
    1,
    "a value: a default's literal `null` (`literalNull`), a typeless parse's, load's or get's and a rejected load's",
  ],
  "core/flow-graph.ts": [
    3,
    "a value: a snapshot's literal data; kinds: parentheses decide no test of their own (`testAt`), and are no step of a path (`#moments`)",
  ],
  "core/flow-graph/expressions.ts": [
    9,
    "values: a callee, literals, an index, a key, the range a `randomInteger` draws from and its bounds, a play value's count; a kind: a path goes on through its parentheses (V30 §5)",
  ],
  "core/flow-graph/may-run.ts": [
    1,
    "a kind: a part the source writes with literals alone, its parentheses included (`admittedSource`)",
  ],
  "core/flow-graph/statements.ts": [
    8,
    "values: a condition, a count (a `repeat`'s and a play's), a range, an index, a subject's value",
  ],
  "core/flow-graph/stops.ts": [
    3,
    "values: a timer's length; a play a `let` or an `=` stores; a call's callee, whose name alone is read (`EXPRESSIONS`)",
  ],
  "core/identity-view.ts": [
    5,
    "the view: its parentheses, a place slot's chain, and a method's callee read through parentheses with the collector's `unwrap` and its parentheses counted (`placeSlots`); a grouped method's call's method (r4-519)",
  ],
  "core/indexes/guards.ts": [
    5,
    "values: a test's operands and their receiver chains, a plain test's names (`#plainlyRead`)",
  ],
  "core/invocations/arrivals.ts": [
    2,
    "values: a statement's expressions before a certain call or store, admitted as plain (`PLAIN`), and a left-out argument's default, admitted as a literal form (`INDEPENDENT`), each read for nothing else",
  ],
  "core/invocations/summary.ts": [1, "a value: whether a parameter's default is a literal"],
  "core/messages.ts": [1, "places: a changed value's receiver chain (`changedOf`, P1)"],
  "core/messages/causes.ts": [1, "a value a message names"],
  "core/messages/name-uses.ts": [
    11,
    "values, on the source: a load's key and its default, a saved value and its key, a `fromJson` and its default, and the value a variable is given (`staysCollection`)",
  ],
  "core/messages/other-types.ts": [1, "a text a message advises on, written in place or not"],
  "core/messages/run-checked.ts": [1, "a value a message names"],
  "core/messages/site.ts": [
    7,
    "values: what a message names and where, a changing call's callee (`changedBy`)",
  ],
  "core/messages/warnings.ts": [
    2,
    "values, on the source: a warned `load` and its key (`nullDefaultFix`)",
  ],
  "core/messages/words.ts": [1, "a kind a message names"],
  "core/moments/script.ts": [
    4,
    "values: a tested operand (`#test`), an index' literal position; on the source, the call that the view has parentheses for, and the argument it gives back (`#placeRelays`)",
  ],
  "core/moments/walk.ts": [1, "a kind: parentheses hand a condition's two outcomes on (`passes`)"],
  "core/named-forms.ts": [
    1,
    "a value, on the source: an `askForm`'s `fields:` through its parentheses (`namesSelectionField`)",
  ],
  "core/narrowing/loop-exit-admission.ts": [
    6,
    "values: a literal's form, its sign's and unit's amounts, a text's parts, a tested operand, a condition's own parentheses",
  ],
  "core/narrowing/mentions.ts": [
    3,
    "values on the files as written: a test's subject and its receiver chain to its root (`testMentions`); a grouping's kind, which tests nothing (`testedBy`)",
  ],
  "core/narrowing/narrowings.ts": [
    19,
    "places: a stable path's receiver chain as a store's root (`stablePath`, P1); the rest values: a test's subject (`testForm`, `define`), a `switch`'s subject once for its arms, a read's or a tested path, an index it reads, a condition's own parentheses, a case value (a range, also as its `if` test, `caseTestForms`); `peel` itself",
  ],
  "core/narrowing/proof-query.ts": [
    1,
    "a value: a store's value, whether it is a text with an interpolation (`storesInterpolation`)",
  ],
  "core/narrowing/route-entries.ts": [4, "values: a read's root, a transfer's script"],
  "core/narrowing/route-holding.ts": [3, "places: a store's target chain (P1); a callee's value"],
  "core/narrowing/route-tests.ts": [
    4,
    "values: a test's subject, a `switch`'s subject (also once for its `if` chain's tests); a condition's own parentheses",
  ],
  "core/narrowing/routes.ts": [1, "a value: its producer"],
  "core/program-syntax.ts": [
    4,
    "a call's callee: a grouped method's call read as its ungrouped twin (`ungroupedCall`, r4-519); a kind: parentheses change nothing themselves (`acts`); a value: a method's receiver (`partsChange`)",
  ],
  "core/region/producers.ts": [
    3,
    "values: an actual inside its parentheses (`bareOf`), on the source its producer, in the view or a request where its answer proves its kind (`provedKind`, `proofsOf`, `probeOf`), and the census's form of an actual and of a unary actual's operand (`actualForm`); a default, on the source, a literal or an earlier formal's read (the screen, a stub, the widening); an actual's grouped operands, in the view (`provedKind`)",
  ],
  "core/region/source-type.ts": [
    1,
    "a value: an expression's source type, a group's that of what it holds (`sourceTypes`)",
  ],
  "core/slice-answers.ts": [
    26,
    "values: a command operand or a unit's or an angle's amount, the host global itself (`operandAdmitted`), a checked operand's read (`transferRead`), an open operand's form (`openForm`), and a prefill's whole-number form (`wholeForm`); a choice's choice objects written in place (`unshownChoiceText`), on the source; a form button written in place for its `text:` (`buttonRefusal`); a join's scalar literal operands (`joins`); a type test's subject and its chain of objects (`throughProjection`); a clear's receiver and each step to its root (`heldByName`); the value stored into a message's text (`outsideAnswers`); a say's whole value (`selectionAdmitted`); a run-checked operand's warning site inside its parentheses (`checkedAt`, `outsideWarning`, and a number conversion's value its row admitted before the lift, `outsideAnswers`) and its list written in place, whose elements it judges (`kindsFit`, `fromOutside`); a choice's button, for an error exactly at it (`buttonErred`); the site of a run-checked operand only a possible `null` keeps out (`nullOperands`); a range's end, beside those the graph judges (`rowlessOperands`); `fromBase64`'s default and a `let`'s initializer, on the source (`base64LetDefault`); a `case` value that may be `null` (`neverMatching`)",
  ],
  "core/slice-syntax.ts": [
    6,
    "values: the syntax check's literals, on the source, an ask's and an import's prefill among them (`askPrefillAdmitted`, `importPrefillAdmitted`), `askForm`'s fields and descriptors written in place (`formRefusal`, `descriptorShown`); a read of a root union the screen does not admit (`screenReads`); a `let`'s or a global's play (`ownNameStores`)",
  ],
  // (a choice's labelled and plain list elements are unwrapped in one helper, `elementOperands`)
  "core/slice-syntax/operand-rules.ts": [
    18,
    "values: the syntax check's literals, on the source, an ask's and an import's prefill among them (`computedPrefill`, `computedImportPrefill`, `emptyLiteral`), `askForm`'s fields, descriptors and options written in place (`writtenFields`, `formStarts`, `formFieldOperands`, `optionParts`) and a field's `optional:` written `true` or `false`, and the command operand table's forms: a choice object's or a choice collection's literals (`choiceObjectShape`, `choiceOperands`, `elementOperands`), a choice's option written as a list or a set (`collectionLiteralOf`, for `choiceButtons`, `unshownChoiceText` and a choice of none), a source written `false` (`writtenFalse`), a conversion's `default:` written `null`, through an identity call too (`writtenNull`); an add's receiver's root through each step (`addRoot`), a name for `addCall` and one no name holds for `temporaryAdd`",
  ],
  "core/slice-syntax/positions.ts": [
    1,
    "a value: a position a table takes, a message handle's or a speaker's, through its parentheses (`positionsTaken`)",
  ],
  "core/slice-syntax/union-reads.ts": [
    3,
    "values: a read of a written union in its outermost parentheses and a `while` condition's `null` (`unionReadRefused`, `unionReads`)",
  ],
  "core/written-union-reads.ts": [
    5,
    "values: a written union's read, judged at its outermost source parentheses, an identity call's being an untyped argument (`consumed`); a selection's receiver, down to a call (`readsOf`); a literal's cell (`unionCellReads`); a key declaration's value, in the view and on the source (`keyDeclarations`)",
  ],
  "form-dicts.ts": [
    5,
    "values, on the source and the view alike: a `let`'s start, a toggle's descriptor and its `value:`, `fields:` and a `length` read's use, each through parentheses (`toggleDictAsks`); a toggle's store target is read without them",
  ],
  "missing-names.ts": [
    3,
    "values, on the source: a named read's receiver, a method's callee, and a storage key as written",
  ],
  "narrowing-shapes.ts": [3, "values: a test's subject (`conditionShape`); its operand's literal"],
  "syntax-evidence.ts": [
    6,
    "values: a choice option's and a written element's content, an `askForm`'s fields, descriptors and their `optional:` (`formFieldSyntax`), an `askImage`'s `allowSkip:` written `false` (`imageEvidence`)",
  ],
};

test('each type-inference file\'s count of "parenthesizedExpression" and of unwrap(, unwrapped( and peel( matches its inventory (#2493)', () => {
  const root = new URL("../../../src/type-inference/", import.meta.url);
  const found: Record<string, number> = {};
  for (const file of readdirSync(root, { encoding: "utf8", recursive: true }).sort()) {
    if (!file.endsWith(".ts")) continue;
    const count = [
      ...readFileSync(new URL(file, root), "utf8").matchAll(
        /\b(?:unwrap|unwrapped|peel)\(|"parenthesizedExpression"/gu,
      ),
    ].length;
    if (count > 0) found[file] = count;
  }
  assert.deepEqual(
    found,
    Object.fromEntries(Object.entries(UNWRAPPING).map(([file, [count]]) => [file, count])),
  );
});
