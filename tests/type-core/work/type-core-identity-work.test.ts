// #2493: the identity view's work (`identitySteps`): none without an identity function, and with one each loop's units
// as a count of the syntax's own gives them (R38, R51); #2810: those of one walk of the objects and the calls' paths.
import assert from "node:assert/strict";
import test from "node:test";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { WorkLedger } from "../../../src/type-inference/core/budget.js";
import {
  checkedResult,
  coreCheckResult,
} from "../../../src/type-inference/core/check-result/check-result.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import { checkedOnSource, identityView } from "../../../src/type-inference/core/identity-view.js";
import type { CoreAnalysisRequest } from "../../../src/type-inference/core/program.js";
import { type WorkFamily } from "../../helpers/type-core/families/builders.js";
import { analysed, many, sized, steepCounters } from "../../helpers/type-core/type-core-work.js";
import { coreRequest, type SourceFile } from "../../helpers/type-core-analysis.js";

const main = (source: string): SourceFile[] => [{ path: "main.tease", source }];
const PASS = "global function pass(given) {\n  return given\n}\n";

test("the view takes no work without an identity function (#2493)", () => {
  const plain = coreRequest(main('let box = {n: 1}\nbox.n = 2\nsay "${box.n}"\nexit'))!;
  const none = identityView(plain);
  // (its own request, the compiler's files and options unchanged)
  assert.equal(none.source, plain);
  assert.equal(none.request.files, plain.files);
  assert.equal(none.request.options, plain.options);
  assert.equal(none.calls, 0);
  assert.equal(none.steps, 0);
  assert.equal(analyseCore(plain).budget.counts.has("identitySteps"), false);
});

/**
 * k of each: a function whose body reads a call, a call read beside one kept in a store's receiver, one kept in the
 * receiver of a method whose callee is in parentheses, and a written variable's start value (translated into the view).
 */
const IDENTITY_CALLS: WorkFamily = {
  name: "identity-calls",
  measures:
    "#2493: every loop of the view, its units per value, name, parentheses, ancestor and member",
  program: (k) =>
    main(
      PASS +
        many(k, (i) => `global function use${i}(q) {\n  let r = pass(q)\n  return r\n}`) +
        "\n" +
        many(
          k,
          (i) =>
            `let b${i} = {n: pass(${i})}\npass(b${i}).n = pass(1)\nlet xs${i} = [pass(${i})]\n(pass(xs${i}).add)(1)\nlet w${i} = pass(${i})\nw${i} = 2`,
        ) +
        "\nexit",
    ),
};

/** A value of the syntax tree as this count reads it: a node or a list, by its members. */
type Tree = { readonly [member: string]: unknown };
const isTree = (value: unknown): value is Tree => value !== null && typeof value === "object";
/** A container's members that are containers but `span` (what the view walks), as [key, value] pairs. */
const members = (value: Tree): [string, Tree][] =>
  Object.entries(value).flatMap(([key, child]): [string, Tree][] =>
    key !== "span" && isTree(child) ? [[key, child]] : [],
  );
const text = (value: unknown, member: string): string => {
  const found = isTree(value) ? value[member] : undefined;
  return typeof found === "string" ? found : "";
};
const kindOf = (value: unknown): string => text(value, "kind");
/**
 * The view's units for a request with an identity function `pass`, counted from its syntax by this test's own reading
 * (#2810): containers, parameters, a body's variables, callee parentheses, each `pass` call that may be read and its
 * function, the ancestors of each call read or grouped method's call (r4-519), each counted to its holder and once
 * more, each copy with its members, and the nodes that hold a call read (`holdersOf`).
 */
function expectedUnits(request: CoreAnalysisRequest): number {
  let units = 0;
  let functions = 0;
  for (const file of request.files) {
    // identityNames: a unit per file, per top-level statement, and per function name (each declared once here)
    units += 1;
    for (const statement of file.program.statements) {
      units += 1;
      if (statement.kind === "functionDeclaration") functions += 1;
    }
    // a unit for the file
    units += 1;
    const holders = new Map<Tree, { readonly holder: Tree; readonly key: string }>();
    const containers: Tree[] = [];
    const program: unknown = file.program;
    if (!isTree(program)) continue;
    // [value, holder, key, whether a function's body holds it]
    const stack: [Tree, Tree | null, string, boolean][] = [[program, null, "", false]];
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      units += 1;
      const [value, holder, key, inBody] = at;
      containers.push(value);
      if (holder !== null) holders.set(value, { holder, key });
      const declares = kindOf(value) === "functionDeclaration";
      if (declares) {
        const parameters = value["parameters"];
        units += Array.isArray(parameters) ? parameters.length : 0;
      }
      // a variable's or a loop's names, for the function whose body declares them (functions do not nest)
      if (inBody && kindOf(value) === "letStatement") units += 1;
      if (inBody && kindOf(value) === "forStatement")
        units += isTree(value["valueVariable"]) ? 2 : 1;
      if (kindOf(value) === "callExpression")
        for (let callee = value["callee"]; kindOf(callee) === "parenthesizedExpression";) {
          units += 1;
          callee = isTree(callee) ? callee["expression"] : undefined;
        }
      for (const [member, child] of members(value))
        stack.push([child, value, member, inBody || (declares && member === "body")]);
    }
    const inFunction = (value: Tree): boolean => {
      for (let up = holders.get(value); up !== undefined; up = holders.get(up.holder))
        if (kindOf(up.holder) === "functionDeclaration") return true;
      return false;
    };
    // the calls read: each call of `pass` but a store's or a changing method's receiver (the family's one method is
    // `add`, which changes its receiver)
    const kept = (call: Tree): boolean => {
      const up = holders.get(call);
      if (
        up === undefined ||
        kindOf(up.holder) !== "propertyAccessExpression" ||
        up.key !== "object"
      )
        return false;
      let above = holders.get(up.holder);
      while (above !== undefined && kindOf(above.holder) === "parenthesizedExpression")
        above = holders.get(above.holder);
      return (
        above !== undefined &&
        ((kindOf(above.holder) === "assignmentStatement" && above.key === "target") ||
          (kindOf(above.holder) === "callExpression" &&
            above.key === "callee" &&
            text(up.holder["property"], "name") === "add"))
      );
    };
    const reads = containers.filter(
      (value) =>
        kindOf(value) === "callExpression" &&
        kindOf(value["callee"]) === "identifier" &&
        text(value["callee"], "name") === "pass" &&
        !kept(value),
    );
    // (none of the family's is shadowed: each a unit, and one for the function around it)
    for (const call of reads) units += inFunction(call) ? 2 : 1;
    // the grouped methods' calls, each read as its ungrouped twin
    const grouped = containers.filter((value) => {
      let callee = value["callee"];
      if (kindOf(value) !== "callExpression" || kindOf(callee) !== "parenthesizedExpression")
        return false;
      while (kindOf(callee) === "parenthesizedExpression")
        callee = isTree(callee) ? callee["expression"] : undefined;
      return kindOf(callee) === "propertyAccessExpression";
    });
    if (reads.length === 0 && grouped.length === 0) continue;
    const marked = new Set<Tree>();
    for (const call of [...reads, ...grouped])
      for (
        let at: Tree | undefined = call;
        at !== undefined && !marked.has(at);
        at = holders.get(at)?.holder
      ) {
        units += 1;
        marked.add(at);
      }
    // each one counted to its holder, and each call read or grouped asked whether it waits for none
    units += marked.size + reads.length + grouped.length;
    // the nodes that hold a call read (`holdersOf`): a unit per call read, per node held and per holder asked; no call
    // read of the family stands in a call's arguments or a `load`, so the nodes held are those on the way up from
    // the calls read, each but the program under one holder
    const held = new Set<Tree>();
    for (const call of reads)
      for (
        let at: Tree | undefined = call;
        at !== undefined && !held.has(at);
        at = holders.get(at)?.holder
      )
        held.add(at);
    if (reads.length > 0) units += reads.length + 2 * held.size - 1;
    // the rebuild: each copy, and each member of a copy that is no call read (a list's elements, a node's members with
    // its span)
    for (const value of marked)
      units += 1 + (reads.includes(value) ? 0 : Object.keys(value).length);
    // the nodes translated into the view
    units += file.picks.size;
  }
  const options = request.options;
  units += functions;
  units +=
    (options.sharedWrites?.size ?? 0) +
    (options.written?.lets.size ?? 0) +
    (options.speakers?.size ?? 0);
  return units;
}

test("the view's work is each loop's units, as the syntax counts them, at three sizes (#2493, #2810)", () => {
  for (const k of [64, 128, 256]) {
    const request = sized(IDENTITY_CALLS, k).request;
    assert.equal(
      analyseCore(request).budget.counts.get("identitySteps"),
      expectedUnits(request),
      `k = ${k}`,
    );
  }
});

test("the view's work grows with the program, at three sizes (#2493)", () => {
  assert.deepEqual(
    [
      ...steepCounters([IDENTITY_CALLS]),
      ...steepCounters([IDENTITY_CALLS], false, undefined, [128, 256]),
    ],
    [],
  );
  for (const k of [64, 128, 256])
    assert.ok((analysed(sized(IDENTITY_CALLS, k)).budget.counts.get("identitySteps") ?? 0) > 0);
});

test("the result read back onto the source charges a unit per node it translates (#2493)", () => {
  const request = coreRequest(
    main(
      `${PASS}let xs: list[integer | string] = [1, "s"]\nlet w: integer = pass(xs[1])\nrepeat pass(xs[1]) {}\nexit`,
    ),
  )!;
  const view = identityView(request);
  const answers = analyseCore(view.request);
  const checked = coreCheckResult(
    answers,
    new SliceIndex(view.request.files.map((file) => file.program)),
    view.request,
  );
  const core = checked.coreChecks;
  const nodes =
    checked.runtimeChecks.size +
    checked.formShapes.size +
    checked.ways.paths.size +
    checked.unreachable.size +
    (core === undefined
      ? 0
      : core.requireExisting.size +
        core.indexChecks.size +
        core.fallbackChecks.size +
        core.expected.size +
        core.repairs.size +
        core.partChecks.size);
  assert.ok(nodes > 0);
  const work = new WorkLedger(1_000_000);
  checkedOnSource(view, checked, work);
  assert.equal(work.counts().get("identitySteps"), nodes);
});

test("a request analysed twice makes its view again in the second run, with the same answers and work (#2493)", () => {
  // (no view outlives its run: each analysis of the source makes its own, and only the view's own request names it)
  const request = coreRequest(
    main(
      `${PASS}let xs: list[integer | string] = [1, "s"]\nlet w: integer = pass(xs[1])\nrepeat pass(xs[1]) {}\nexit`,
    ),
  )!;
  const runs = [0, 1].map(() => {
    const answers = analyseCore(request);
    const checked = checkedResult(answers, request);
    return {
      view: answers.identity,
      steps: answers.budget.counts.get("identitySteps"),
      diagnostics: checked.diagnostics,
      checks: checked.checks,
    };
  });
  const [first, second] = runs;
  assert.ok(first !== undefined && second !== undefined && first.view.calls > 0);
  assert.notEqual(second.view, first.view);
  assert.equal(identityView(first.view.request), first.view);
  assert.deepEqual({ ...second, view: second.view.calls }, { ...first, view: first.view.calls });
});

test("an analysis makes its view once: the program reads the view made for it, a call read or none (#2493)", () => {
  for (const source of [
    'let box = {n: 1}\nbox.n = 2\nsay "${box.n}"\nexit',
    PASS + 'let box = {n: 1}\nbox.n = 2\nsay "${box.n}"\nexit',
    PASS + 'let n = pass(1)\nsay "${n}"\nexit',
  ]) {
    const request = coreRequest(main(source))!;
    // (as `coreOutcome` does: the view, then the analysis of the view's own request, never the compiler's)
    const view = identityView(request);
    assert.notEqual(view.request, request, source);
    assert.equal(analyseCore(view.request).identity, view, source);
  }
});

test("a copy of a view's own request with an option changed is analysed by its own options (#2493)", () => {
  const view = identityView(coreRequest(main(PASS + 'let n = pass(1)\nsay "${n}"\nexit'))!);
  assert.ok(view.calls > 0);
  const copy = {
    ...view.request,
    options: { ...view.request.options, globals: ["hostValue", "other"] },
  };
  const answers = analyseCore(copy);
  assert.notEqual(answers.identity, view);
  assert.equal(answers.identity.request.options, copy.options);
});
