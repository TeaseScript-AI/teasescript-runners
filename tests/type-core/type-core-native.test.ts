import assert from "node:assert/strict";
// (`it`, node:test's own, for the in-process tests; `test`, the tests that await a child)
import { it } from "node:test";

import { analyseCore } from "../../src/type-inference/core/answers.js";
import { withConsumerOrder } from "../../src/type-inference/core/consumers.js";
import type { CoreAnalysisRequest } from "../../src/type-inference/core/program.js";
import { withSolverSeam } from "../../src/type-inference/core/solver.js";
import { coreRequest } from "../helpers/type-core-analysis.js";
import { SPREAD_CASES } from "../helpers/type-core/type-core-spreads.js";
import { childTest as test, nodeChild } from "../helpers/child-bound.js";

/*
 * Native resilience: the coarse core's answers on large flat programs stay on the heap and on the solver's
 * stack, never one call's arguments or one native frame per element, per store or per function.
 */

const program = (lines: readonly string[]): CoreAnalysisRequest => {
  const request = coreRequest([{ path: "main.tease", source: [...lines, "exit"].join("\n") }]);
  assert.ok(request !== null);
  return request;
};

/**
 * An element read of a result that a chain of 2,048 functions returns, each the next one's or a list, asks
 * whether several elements meet there through every function's result: on the solver's stack, never one native frame
 * per function.
 */
it("an element read through a chain of 2,048 returned results is answered within the native stack", () => {
  const functions = Array.from(
    { length: 2_048 },
    (_, index) =>
      `function get${index} {\n  if flagHost { return [1] }\n  return get${(index + 1) % 2_048}()\n}`,
  );
  const source = `let flagHost = askBoolean "flag"\n${functions.join("\n")}\nlet xs = [get0(), get0()]\nrepeat xs[0][0] {}\nexit`;
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const forward = analyseCore(request).outcome;
  const reversed = withSolverSeam({ reverseWorklist: true }, () =>
    withConsumerOrder(
      (list) => [...list].reverse(),
      () => analyseCore(request).outcome,
    ),
  );
  assert.deepEqual([forward, reversed], ["valid", "valid"]);
});

/**
 * #1049: a copy at the end of a chain of 4,096 copies, each place declared before its source is
 * copied into it, keeps the written type the chain starts from: resolved one place at a time on the heap,
 * never one native frame per link.
 */
it("a copy at the end of a chain of 4,096 copies keeps the written type within the native stack", () => {
  const size = 4_096;
  const request = program([
    "let typed: null = null",
    ...Array.from({ length: size }, (_, index) => `let a${index} = null`),
    ...Array.from({ length: size - 1 }, (_, index) => `a${index} = a${index + 1}`),
    `a${size - 1} = typed`,
    "let out = a0",
    "out = hostValue",
  ]);
  const observe = () => {
    const answers = analyseCore(request);
    return {
      outcome: answers.outcome,
      against: answers.checks
        .filter((check) => check.boundary && check.target === "out")
        .map((check) => check.against),
    };
  };
  const forward = observe();
  const reversed = withSolverSeam({ reverseWorklist: true }, () =>
    withConsumerOrder((list) => [...list].reverse(), observe),
  );
  const expected = { outcome: "warning-runtime-check", against: [["null"]] };
  assert.deepEqual([forward, reversed], [expected, expected]);
});

/*
 * long-comment -- the stack limits measured and why the copy forest's spans need no source-sized case, which the code cannot show
 * Source-sized lists append one by one, never spread as one call's arguments: S6's and S6c's
 * (the class keys). A call's arguments
 * overflow near 125,000 at Node's default stack and near 12,000 under a 100 KiB stack, so each case runs in a child of
 * that stack (`--stack-size=100`) at 30,000, where its spread restored fails: the same failure at a fraction of the
 * work (docs/TESTING.md#test-admission-and-consolidation; at 130,000 on the default stack each case took 3 to 21 s). The fifth of S6c's, the
 * copy forest's mark spans (`ExactPath.#forest`'s `found`), has no source-sized case: a source with more than four
 * anchors takes the cross-source index before the append (`FEW_ANCHORS`), and the copies of at most four anchors,
 * sorted by dominator position, make at most 2 × 4 − 1 = 7 runs of one nearest anchor (dominator intervals are laminar:
 * each nested anchor splits its ancestor's run once), one span each; 130,000 tested copies of a root beside four tested
 * side sources append one span.
 */

/** A spread case's result: the analysis's outcome, its diagnostics, its checks and the case's own fact if it has one. */
type SpreadResult = readonly [string, ...number[]];

async function spreadCase(name: string): Promise<SpreadResult> {
  // (each program resolves, so a child's failure is its size's)
  const spread = SPREAD_CASES[name];
  assert.ok(
    spread !== undefined && coreRequest([{ path: "main.tease", source: spread.source(3) }]),
  );
  const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    import {SPREAD_CASES} from ${url("../helpers/type-core/type-core-spreads.js")};
    const spread = SPREAD_CASES[${JSON.stringify(name)}];
    const answers = analyseCore(coreRequest([{path: "main.tease", source: spread.source(30_000)}]));
    const extra = spread.extra === undefined ? [] : [spread.extra(answers)];
    console.log([answers.outcome, answers.diagnostics.length, answers.checks.length, ...extra].join(" "));
  `;
  const child = await nodeChild(["--stack-size=100", "--input-type=module", "--eval", script], {
    maxBuffer: 64 * 1024,
  });
  assert.equal(child.error, undefined, `${name}: ${child.error?.message}`);
  assert.equal(child.status, 0, `${name}: exit ${child.status}\n${child.stderr.slice(-2_000)}`);
  const [outcome = "", ...counts] = child.stdout.trim().split(" ");
  return [outcome, ...counts.map(Number)];
}

test("a literal of 30,000 elements beside a host value is admitted within the native stack", async () => {
  // `Admission.literalChildren`: the literal's every element
  assert.deepEqual(await spreadCase("literal"), ["warning-runtime-check", 1, 2]);
});

test("30,000 stores to one property are analysed within the native stack", async () => {
  // `DefinitionLists`' definitions below a key
  assert.deepEqual(await spreadCase("stores"), ["valid", 0, 0]);
});

test("30,000 copies of a root replaced once are analysed within the native stack", async () => {
  // `ExactPath.#walkTrees`' copies of a source; each copy's host data owes its boundary
  assert.deepEqual(await spreadCase("copies"), ["warning-runtime-check", 1, 3]);
});

test("a root stored whole 30,000 times answers at its property within the native stack", async () => {
  // `DefinitionLists.ownEvents`: each store an event at the property
  assert.deepEqual(await spreadCase("wholes"), ["valid", 0, 0, 30_001]);
});

test("tests of one field beside a test of another merge their operand regions within the native stack", async () => {
  // `GuardIndex.#placeOperands`
  assert.deepEqual(await spreadCase("guards"), ["warning-runtime-check", 1, 2]);
});

test("a component of mutually recursive results is abandoned within the native stack", async () => {
  // `Solver.#abandon`; `outer()`'s written union `string | integer` read for `.length` is the route rule's error since
  // #1073 PR 4 (AD-1: a called function's written union proves itself)
  assert.deepEqual(await spreadCase("solver"), ["compile-error", 3, 0]);
});

test("a choice of written records is answered within the native stack", async () => {
  // `Contract.indexItems` at a selection step
  assert.deepEqual(await spreadCase("records"), ["valid", 0, 0]);
});

test("a choice record whose value holds host values is answered within the native stack", async () => {
  // `selectedAt`; a list as a button's value is TSV029's error (V30 §19), and the answer holds no list
  assert.deepEqual(await spreadCase("property"), ["compile-error", 1, 0]);
});

test("a choice of choices of many options is classed within the native stack", async () => {
  // `Contract.classOf`'s choice key
  assert.deepEqual(await spreadCase("choiceClass"), ["valid", 0, 0]);
});

test("a choice of a call of many arguments is classed within the native stack", async () => {
  // `Contract.classOf`'s operation key; the value, `max` of whole numbers, is a whole number (V30 §13, #3264)
  assert.deepEqual(await spreadCase("operationClass"), ["valid", 0, 0]);
});

/*
 * The route's walks of a function's body, the syntax table's declared names (`slice-syntax.ts`, `declaredNames`) and the
 * slice index's function of each statement (`SliceIndex`), push its statements one by one, never spread as one call's
 * arguments (#2806): each shape runs as the spread cases do, in a 100 KiB stack at 30,000 statements.
 */
test("a function body of 30,000 statements, straight or in a branch, is walked by the route within the native stack", async () => {
  const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);
  for (const [open, close] of [
    ["function f {\\n", "}\\n"],
    ["function f {\\nif hostValue == null {\\n", "}\\n}\\n"],
  ]) {
    // (the source is made in the child: one of this width does not fit a command line)
    const script = `
      import {compileSourceWithBackend} from ${url("../../src/compiler.js")};
      import {CORE_BACKEND} from ${url("../../src/type-inference/core/backend.js")};
      const source = "${open}" + "say 1\\n".repeat(30_000) + "${close}f()\\nexit\\n";
      const result = compileSourceWithBackend(source, {globals: ["hostValue"]}, CORE_BACKEND);
      console.log(result.plan !== null, result.diagnostics.map((d) => d.code).join(",") || "none");
    `;
    const child = await nodeChild(["--stack-size=100", "--input-type=module", "--eval", script], {
      maxBuffer: 64 * 1024,
    });
    assert.equal(child.error, undefined, child.error?.message);
    assert.equal(child.status, 0, `exit ${child.status}\n${child.stderr.slice(-2_000)}`);
    assert.equal(child.stdout.trim(), "true none");
  }
}, 2);

// #4320: the open operand's operator test (`slice-answers.ts`'s `holdsOperator`) pushes an operand's parts one by one.
test("an open operand holding a list of 30,000 elements is walked by the route within the native stack", async () => {
  const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    import {compileSourceWithBackend} from ${url("../../src/compiler.js")};
    import {CORE_BACKEND} from ${url("../../src/type-inference/core/backend.js")};
    const source = "function f(n) {\\nshowImage [n, " + '"a", '.repeat(30_000) + '"b"][0]\\n}\\nf("a")\\nf("b")\\nexit\\n';
    const result = compileSourceWithBackend(source, {}, CORE_BACKEND);
    console.log(result.plan !== null, result.diagnostics.map((d) => d.code).join(",") || "none");
  `;
  const child = await nodeChild(["--stack-size=100", "--input-type=module", "--eval", script], {
    maxBuffer: 64 * 1024,
  });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, `exit ${child.status}\n${child.stderr.slice(-2_000)}`);
  assert.equal(child.stdout.trim(), "true none");
});

/*
 * #2761: a fallback's contract (`Contracts.direct`) follows an `otherwise` chain and its join's written levels on the
 * heap, never a native frame per link, and a typed load's default's projections compile in the same stack. Each runs in
 * a 100 KiB stack, where the replaced recursion failed from 256 links and 512 projections; the default stack hides it
 * to about 1,900 links (2,300 nested right), in slow compiles. A small allowance stops the projections early.
 */
test("a chain of 512 otherwise and a load default of 512 projections are walked within the native stack", async () => {
  const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    import {compileSourceWithBackend} from ${url("../../src/compiler.js")};
    import {CORE_BACKEND} from ${url("../../src/type-inference/core/backend.js")};
    import {withTestAllowance} from ${url("../../src/type-inference/core/budget.js")};
    const compiled = (source) => {
      try {
        const result = compileSourceWithBackend(source, {globals: ["hostValue"]}, CORE_BACKEND);
        return [result.plan !== null, ...new Set(result.diagnostics.map((d) => d.code))].join(" ");
      } catch (error) {
        return error.what ?? String(error);
      }
    };
    const left = Array(512).fill("[[1]]").join(" otherwise ");
    const right = "[[1]] otherwise (".repeat(511) + "[[1]]" + ")".repeat(511);
    console.log(JSON.stringify([
      compiled("let x = (" + left + ").get(0, default: hostValue)\\nexit\\n"),
      compiled("let x = (" + right + ").get(0, default: hostValue)\\nexit\\n"),
      withTestAllowance(200, () =>
        compiled('let x = load("k", default: hostValue' + "[0]".repeat(512) + ")\\nexit\\n"),
      ),
    ]));
  `;
  const child = await nodeChild(["--stack-size=100", "--input-type=module", "--eval", script], {
    maxBuffer: 64 * 1024,
  });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, `exit ${child.status}\n${child.stderr.slice(-2_000)}`);
  // (each chain as a short one compiles; the load past its work limit is refused, #2801)
  assert.deepEqual(JSON.parse(child.stdout), [
    "true TSV041 TSV062",
    "true TSV041 TSV062",
    "false TSC012",
  ]);
});

test("deep stores retain their part check and take fractions and nulls along the full path", async () => {
  const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    import {CoreProgram} from ${url("../../src/type-inference/core/program.js")};
    import {DefinitionIndex} from ${url("../../src/type-inference/core/definitions.js")};
    import {momentsOf} from ${url("../../src/type-inference/core/moments/moments.js")};
    import {kindBits} from ${url("../../src/type-inference/core/narrowing/kind-bits.js")};
    import {propertyStep} from ${url("../../src/type-inference/core/projection-steps.js")};
    const program = new CoreProgram(coreRequest([{path: "main.tease", source: "let n = 1\\nexit"}]));
    program.index();
    const {takes, found} = momentsOf(program, new DefinitionIndex(program));
    const {levels} = takes;
    const path = Array(1024).fill(propertyStep("a"));
    const value = found.values.of(kindBits("integer"));
    const {level} = takes.ofStores([{path, site: {file: 0, start: 0, end: 1}, value}]);
    const [part] = levels.partsOf(level);
    const pulled = levels.pull(level, levels.maybeAny(level));
    const leaf = takes.downTo(pulled, path);
    const plain = takes.downTo(levels.skeleton(pulled), path);
    console.log(JSON.stringify([part.path.length, part.type.kind, leaf.taken.kind, leaf.nullable, plain.nullable]));
  `;
  const child = await nodeChild(["--stack-size=128", "--input-type=module", "--eval", script], {
    maxBuffer: 64 * 1024,
  });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), [1_024, "integer", "number", true, false]);
});

/** `count` property names whose touch-treap priorities (`priorityOf` in `core/touch.ts`) rise with their order. */
function chainNames(count: number): string[] {
  const priority = (name: string): number => {
    let hash = 2166136261;
    for (let at = 0; at < name.length; at += 1)
      hash = Math.imul(hash ^ name.charCodeAt(at), 16777619);
    return hash >>> 0;
  };
  const band = 2 ** 32 / count;
  return Array.from({ length: count }, (_, at) => {
    for (let suffix = 0; ; suffix += 1) {
      const name = `k${String(at).padStart(5, "0")}x${suffix.toString(36)}`;
      if (Math.floor(priority(name) / band) === at) return name;
    }
  });
}

/*
 * #3074: the touch tries' walks, two message helpers and four key and read walks run in loops or on explicit stacks,
 * never a native frame per level of a path, a treap or parentheses. Each row runs in a 64 KiB stack, where the
 * recursion of the walks it names failed; a treap of chain names (`chainNames`) is one chain, as deep as it is long.
 */
test("deep paths, chain-shaped treaps and nested parentheses are walked within the native stack", async () => {
  const nested = (depth: number, leaf: string): string =>
    "{a: ".repeat(depth) + leaf + "}".repeat(depth);
  const inBranch = (lets: string, body: string): string =>
    `${lets}function f(c: boolean) {\n${body}}\nf(true)\nexit\n`;
  const names = chainNames(1_500);
  const record = (value: string): string =>
    `{${names.map((name) => `${name}: ${value}`).join(", ")}}`;
  // (a deep read split into one step a binding, which the solver's read chain takes one at a time)
  const reads = (depth: number): string =>
    Array.from({ length: depth }, (_, at) => `let r${at + 1} = r${at}.a\n`).join("");
  const wide = `{${Array.from({ length: 25 }, (_, at) => `b${at}: 1`).join(", ")}}`;
  const sources: [string, string][] = [
    // (`nullCause`'s cause)
    [
      "parentheses",
      inBranch(
        "",
        `let x = {a: 1}\nif c {\nx = ${"(".repeat(600)}{a: ${"(".repeat(600)}null${")".repeat(600)}}${")".repeat(600)}\n}\nrepeat x.a {}\n`,
      ),
    ],
    // (`Touches.merge` and its direct merges)
    [
      "copies",
      inBranch(
        `let p = ${nested(150, "{v: 1}")}\nlet q = ${nested(150, '{v: "t"}')}\n`,
        "let z = p\nif c {\nz = q\n}\nreturn z\n",
      ),
    ],
    // (`branchWith`, `branchEntries`)
    [
      "treap",
      inBranch(
        `let p = ${record("1")}\nlet q = ${record('"t"')}\n`,
        "let z = p\nif c {\nz = q\n}\nreturn z\n",
      ),
    ],
    // (`Touches.#askedEntries`)
    ["treap beside host data", `let p = ${record("1")}\nlet l = [p, hostValue]\nexit\n`],
    // (`Touches.#unite`, `Touches.standsAt`)
    [
      "ring of three",
      inBranch(
        `let p = ${nested(200, "{v: 1, w: 1}")}\nlet q = ${nested(200, '{v: "t", w: 1}')}\nlet r = ${nested(200, '{v: 1, w: "t"}')}\n`,
        "let x = p\nlet y = q\nlet w = r\nif c {\nx = y\n}\nif c {\ny = w\n}\nw = x\nreturn w\n",
      ),
    ],
    [
      "ring of two",
      inBranch(
        `let p = ${nested(200, "{v: 1, w: 1}")}\nlet q = ${nested(200, '{v: "t", w: 1}')}\n`,
        "let x = p\nlet y = q\nif c {\nx = y\n}\ny = x\nreturn y\n",
      ),
    ],
    // (`holderOfKey`)
    ["split reads", `let r0 = ${nested(110, "1")}\n${reads(110)}let l = [r110, 2]\nexit\n`],
    // (`holderGroups`: the wider alternative leaves the deep levels to its first fold)
    [
      "split reads of a branch",
      `let r0 = ${nested(150, "1")}\nif hostValue {\nr0 = ${wide}\n}\n${reads(150)}let out: integer = r150\nexit\n`,
    ],
  ];
  const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    import {readFileSync} from "node:fs";
    import {compileSourceWithBackend} from ${url("../../src/compiler.js")};
    import {CORE_BACKEND} from ${url("../../src/type-inference/core/backend.js")};
    import {stablePath} from ${url("../../src/type-inference/core/messages/words.js")};
    import {prefixChains} from ${url("../../src/type-inference/core/admission/eligibility.js")};
    import {WorkLedger} from ${url("../../src/type-inference/core/budget.js")};
    import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    const rows = JSON.parse(readFileSync(0, "utf8")).map(([name, source]) => {
      const result = compileSourceWithBackend(source, {globals: ["hostValue"]}, CORE_BACKEND);
      return [name, ...new Set(result.diagnostics.map((d) => d.code))].join(" ");
    });
    rows.push("stable path " + stablePath("x" + ".a[0]".repeat(2_048)));
    const deep = "0|" + Array(2_048).fill("a").join(".");
    rows.push("prefix chain " + prefixChains(new WorkLedger(Number.MAX_SAFE_INTEGER))(deep).length);
    // (\`writtenTermOf\`: a chain of removals, through the core alone)
    const removals = "repeat hostValue" + ".removeAt(0)".repeat(200) + " {}\\nexit\\n";
    rows.push("removals " + analyseCore(coreRequest([{path: "main.tease", source: removals}])).outcome);
    console.log(JSON.stringify(rows));
  `;
  const child = await nodeChild(["--stack-size=64", "--input-type=module", "--eval", script], {
    input: JSON.stringify(sources),
    maxBuffer: 64 * 1024,
  });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, `exit ${child.status}\n${child.stderr.slice(-2_000)}`);
  assert.deepEqual(JSON.parse(child.stdout), [
    "parentheses TSV011",
    "copies TSV041",
    "treap TSV041",
    "treap beside host data TSV041",
    "ring of three TSV041",
    "ring of two TSV041",
    "split reads",
    "split reads of a branch TSV043 TSV041",
    "stable path true",
    "prefix chain 2048",
    "removals warning-runtime-check",
  ]);
});

/*
 * #3074: each row nests a written type, a type plan or a stored literal deep enough that a walk taking a native frame
 * per level overflows the child's 64 KiB stack.
 */
test("deep written unions, type plans and stored literals are walked within the native stack", async () => {
  const nested = (depth: number): string => "[".repeat(depth) + "1" + "]".repeat(depth);
  const nullable = (depth: number, leaf: string): string =>
    "[".repeat(depth) + leaf + ", null]".repeat(depth);
  const union = (depth: number): string =>
    Array.from({ length: depth }, (_, i) => (i % 2 ? "integer" : "boolean")).reduce(
      (inner, member) => `(${inner} | ${member})`,
      "string",
    );
  const choice = (value: string, read: string): string =>
    `let payload = {f: 1}\nlet options = [{text: "a", value: ${value}}, {text: "b", value: payload}]\nlet picked = askChoice options\nrepeat ${read} {}\nexit\n`;
  const compiled: [string, string][] = [
    // (`typeAtStep`, which failed here from 50, and in Node's default stack at 3,000)
    ["optional chain", `let x: integer${"?".repeat(100)} = hostValue\nexit\n`],
    // (`numberFamily`)
    [
      "fallback of a deep list",
      `let amount = [${nested(100)}, null][1]\nlet result = amount otherwise hostValue\nsay "AFTER"\nexit\n`,
    ],
    // (`annotationText`, and `typeTags` and `typeAtStep`: the slice bounds a type's list levels, not a `?` chain in one)
    ["optional element", `let cargo: integer${"?".repeat(450)}[] = hostValue\nexit\n`],
    // (`provesAtLeastAsStrict`)
    [
      "two nullable load defaults",
      `let a = load("review", default: ${nullable(100, "2")})\nlet b = load("review", default: ${nullable(100, "1.5")})\nexit\n`,
    ],
    // (`samePlan.key`, and `numberFamily`)
    [
      "nullable join",
      `let a: integer${"?[]".repeat(200)}[] = [${nullable(200, "2")}]\nlet b = a\nlet outside = hostValue\nlet r = (a.get(7, default: null) otherwise b.get(7, default: null)) otherwise outside[0]\nexit\n`,
    ],
  ];
  // (through the core alone, the analysis without the route's screen)
  const cores: [string, string][] = [
    // (`typeTags`, `permittedStep`)
    [
      "read of a copy",
      `let x: integer[]${"?".repeat(500)} = hostValue\nlet y = x\nlet z = y[0]\nexit\n`,
    ],
    // (`isNumber`)
    ["repeat of a number", `let x: number${"?".repeat(400)} = hostValue\nrepeat x {}\nexit\n`],
    // (`removedTerm`)
    ["removal", `let x: integer[]${"?".repeat(60)} = hostValue\nrepeat x.removeAt(0) {}\nexit\n`],
    // (`completeTerm`, its strict steps)
    [
      "copy of a deep list",
      `let c0: integer${"[]".repeat(60)} = hostValue\nlet l = [c0, 2]\nexit\n`,
    ],
    // (`completeTerm`, its union members)
    ["copy of a deep union", `let c0: ${union(420)}[] = hostValue\nlet l = [c0, [true]]\nexit\n`],
    // (`storedClass`: both its class references and `has` types, the first its lists' elements, the second its
    // records' properties)
    [
      "choice of a deep list",
      choice(`${"[".repeat(180)}payload${"]".repeat(180)}`, "picked.first"),
    ],
    [
      "choice of a deep record",
      choice(`${"{v: ".repeat(180)}payload${"}".repeat(180)}`, "picked.v"),
    ],
  ];
  const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    import {readFileSync} from "node:fs";
    import {compileSourceWithBackend} from ${url("../../src/compiler.js")};
    import {CORE_BACKEND} from ${url("../../src/type-inference/core/backend.js")};
    import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    const [compiled, cores] = JSON.parse(readFileSync(0, "utf8"));
    const rows = compiled.map(([name, source]) => {
      const result = compileSourceWithBackend(source, {globals: ["hostValue"]}, CORE_BACKEND);
      return [name, ...new Set(result.diagnostics.map((d) => d.code))].join(" ");
    });
    for (const [name, source] of cores)
      rows.push(name + " " + analyseCore(coreRequest([{path: "main.tease", source}])).outcome);
    console.log(JSON.stringify(rows));
  `;
  const child = await nodeChild(["--stack-size=64", "--input-type=module", "--eval", script], {
    input: JSON.stringify([compiled, cores]),
    maxBuffer: 64 * 1024,
  });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, `exit ${child.status}\n${child.stderr.slice(-2_000)}`);
  assert.deepEqual(JSON.parse(child.stdout), [
    "optional chain TSV041",
    "fallback of a deep list TSV041",
    "optional element TSV041",
    "two nullable load defaults",
    "nullable join TSV041 TSV043",
    "read of a copy warning-runtime-check",
    "repeat of a number compile-error",
    "removal compile-error",
    "copy of a deep list compile-error",
    "copy of a deep union warning-runtime-check",
    "choice of a deep list compile-error",
    "choice of a deep record compile-error",
  ]);
});
