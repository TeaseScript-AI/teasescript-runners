import assert from "node:assert/strict";
import baseTest from "node:test";

import type { Statement } from "../../src/ast.js";
import { staticText } from "../../src/expression-children.js";
import { parse } from "../../src/parser.js";
import { someNode } from "../../src/project-globals.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { buildFlowGraph } from "../../src/type-inference/core/flow-graph.js";
import { CoreProgram } from "../../src/type-inference/core/program.js";
import { compileAndPlayVariants, type FlowKnob } from "../helpers/flow-differential.js";
import { coreRequest } from "../helpers/type-core-analysis.js";
import {
  filesOf,
  flowDifferences,
  markerLiveness,
} from "../helpers/type-core/type-core-flow-oracle.js";
import { FLOW_PROGRAMS, HOST_GLOBALS } from "../helpers/type-core/type-core-flow-programs.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The coarse core's flow graph against the lowering, over a corpus of every statement kind and every expression with
 * its own control flow (see `helpers/type-core/type-core-flow-oracle.ts` for what is compared, and how).
 */

test("the flow graph agrees with the lowering on every program of the corpus", () => {
  // A report of the first few differences of the first few programs: a broken graph differs in thousands.
  const report: string[] = [];
  let failing = 0;
  for (const program of FLOW_PROGRAMS) {
    const found = flowDifferences(program);
    const listed = program.refinements?.differences ?? [];
    const unexpected = found.filter((difference) => !listed.includes(difference));
    const missing = listed.filter((difference) => !found.includes(difference));
    if (unexpected.length === 0 && missing.length === 0) continue;
    failing += 1;
    if (failing <= 5)
      report.push(
        `${program.name}:`,
        ...unexpected.slice(0, 8).map((difference) => `  unexpected ${difference}`),
        ...missing.slice(0, 8).map((difference) => `  missing ${difference}`),
      );
  }
  assert.equal(failing, 0, `${failing} programs differ\n${report.join("\n")}`);
});

test("a graph that rules out the way a condition of literals or a switch name takes is found", () => {
  // Also where the type check rules it out on the plan, as it would with the graph's own answer. The oracle does not
  // read a join or an order of texts, which the runtime works out by its own rules, nor a range of a `case`.
  const texts = 'if "a" + "b" == "ab" { say "B" }\nif "😀" > "Ａ" { say "D" }\nexit\n';
  const range = 'switch 2 { case 1..3 { say "D" } default { say "E" } }\nexit\n';
  const named = (name: string) => FLOW_PROGRAMS.find((program) => program.name === name)!;
  for (const [program, runs, onPlan] of [
    [named("may-run-literal-comparison"), "D", true],
    [named("may-run-lazy-operand"), "C", true],
    [named("may-run-lazy-operand"), "E", true],
    [named("may-run-switches"), "G", true],
    [named("may-run-switch-statement"), "C", true],
    [{ name: "a join of texts", files: texts }, "B", false],
    [{ name: "an order of texts", files: texts }, "D", false],
    [{ name: "a range of a case", files: range }, "D", false],
  ] as const)
    for (const planToo of onPlan ? [false, true] : [false]) {
      const found = flowDifferences(program, (graph, ways) => {
        const marker = graph.nodes.find(
          ({ statement }) =>
            statement?.kind === "sayStatement" && staticText(statement.value) === runs,
        )!;
        // (neither way on from a branch or a loop: what is found stands on the oracle's reading alone)
        const decided = ["true", "false", "iterate", "exhausted"];
        const possible = (_: number, edge: string) => !decided.includes(edge);
        if (planToo) Object.assign(ways, { possible });
        return marker;
      });
      assert.ok(found.includes(`may run ${runs}: lowering=true graph=false`), program.name);
    }
});

test("no marker that the flow graph finds dead, or that cannot run by ADR 0021 rule 1.11, runs", () => {
  // The graph's dead code is a claim about every run (X1), the refinements of literal facts included: each program
  // with a marker the graph finds dead and without host values runs every way its stored knobs allow, its permanent
  // buttons pressed. What cannot run is that claim too.
  let checked = 0;
  for (const program of FLOW_PROGRAMS) {
    const files = filesOf(program);
    const markers = markerLiveness(program);
    const found = [...markers.values()];
    if (program.endless === true || found.every(({ live, mayRun }) => live && mayRun)) continue;
    if (files.some((file) => HOST_GLOBALS.some((name) => file.source.includes(name)))) continue;
    const knobs: FlowKnob[] = [
      ...new Set(
        files.flatMap((file) =>
          [...file.source.matchAll(/load "(k\d+)"/g)].map((match) => match[1]!),
        ),
      ),
    ].map((key) => ({ key }));
    const { runs } = compileAndPlayVariants(files, knobs, {}, null, null, true);
    assert.notEqual(runs.length, 0, `${program.name} runs`);
    for (const run of runs) {
      assert.notEqual(run.executed.size, 0, `${program.name} stops at a statement`);
      for (const said of run.says)
        assert.notEqual(
          markers.get(said)?.live,
          false,
          `${program.name}: ${said} runs, but the graph finds it dead`,
        );
      for (const said of run.says)
        assert.notEqual(
          markers.get(said)?.mayRun,
          false,
          `${program.name}: ${said} runs, but cannot run`,
        );
    }
    checked += 1;
  }
  assert.ok(checked >= 40, `${checked} programs run`);
});

test("a part of a path is used where the whole path is, and steps where its own next step is taken", () => {
  // V30 §5: the step fails at its own node, before a later key, argument or right side runs. Each row: a line, a part
  // of a path in it, and the nodes of its use and its step; `null` where the path goes no further than the part.
  const rows: readonly (readonly [string, string, string | null, string | null])[] = [
    ["say p.a[f()].b", "p", "expression p.a[f()].b", "expression p.a"],
    ["say p.a[f()].b", "p.a", "expression p.a[f()].b", "expression p.a[f()]"],
    ["say ((p.a)).b", "p.a", "expression ((p.a)).b", "expression ((p.a)).b"],
    ["say ((p.a))", "p.a", null, null],
    ["say [p.a[f()].b][0]", "p.a[f()].b", null, null],
    ["p.a.add(f())", "p", "call-in p.a.add(f())", "expression p.a"],
    ["p.a.add(f())", "p.a", "call-in p.a.add(f())", "expression p.a.add"],
    ["p.a[0] = f()", "p", "target-prepared p.a[0]", "expression p.a"],
    ["p.a[0] = f()", "p.a", "target-prepared p.a[0]", "target-prepared p.a[0]"],
    ["say same(p.a).b", "p.a", null, null],
    ['say load "k", default: p.a.b', "p.a", null, null],
    // (a speaker on the way ends the path to it, and one starts at its field, however the speaker is reached)
    ["say who().xs[f()]", "who().xs", "expression who().xs[f()]", "expression who().xs[f()]"],
    [
      "say who().xs.contains(f())",
      "who().xs",
      "call-in who().xs.contains(f())",
      "expression who().xs.contains",
    ],
    [
      "who().xs[f()] += 1",
      "who().xs",
      "target-prepared who().xs[f()]",
      "target-prepared who().xs[f()]",
    ],
    ["say q.xs[f()]", "q", null, "expression q.xs"],
    [
      "say same(vera).xs[f()]",
      "same(vera).xs",
      "expression same(vera).xs[f()]",
      "expression same(vera).xs[f()]",
    ],
    ["say make().xs[f()]", "make().xs", null, null],
  ];
  const before =
    "let p = { a: [{ b: 1 }] }\nfunction f { return 0 }\nfunction same(v) { return v }\n" +
    "speaker vera { xs: [1] }\nlet q = [vera].first\nfunction who { return vera }\n" +
    "function make { return { xs: [1] } }\n";
  for (const [line, part, used, stepped] of rows) {
    const source = `${before}${line}\nexit`;
    const { flow } = analyseCore(coreRequest([{ path: "main.tease", source }])!).program();
    const start = before.length + line.indexOf(part);
    const node = flow.expressionAt({ file: 0, start, end: start + part.length })!;
    const [atUse, atStep] = [flow.usedAt(node), flow.steppedAt(node)].map((at) =>
      at === node ? null : `${at.kind} ${source.slice(at.span!.start.offset, at.span!.end.offset)}`,
    );
    assert.deepEqual([atUse, atStep], [used, stepped], `${part} in ${line}`);
  }
});

test("the tests and outcomes along a condition lead to the branch its value takes", () => {
  // Whether each test holds of a and of b follows one way from the condition's first test to a branch: each test by
  // `testAt`, each choice by `outcomeOf`; in the source's graph and in the checker's.
  const statements: readonly (readonly [string, (a: boolean, b: boolean) => boolean])[] = [
    ['if a == null { say "x" }', (a) => a],
    ['if (not (a != null)) { say "x" }', (a) => a],
    ['if a == null and b == null { say "x" }', (a, b) => a && b],
    ['if a == null or not (b == null) { say "x" }', (a, b) => a || !b],
    ['if not (a == null and b == null) or b is null { say "x" }', (a, b) => !(a && b) || b],
    [
      'if (a == null or b == null) and (b != null or a == null) { say "x" }',
      (a, b) => (a || b) && (!b || a),
    ],
    ["while not (a is not integer) { break }", (a) => a],
  ];
  const walks = statements.flatMap(([statement, holds]) => {
    const before = "let a = null\nlet b = null\n";
    const request = coreRequest([{ path: "main.tease", source: `${before}${statement}\nexit` }])!;
    return [buildFlowGraph(request.files), new CoreProgram(request).flow].map((graph) => ({
      statement,
      holds,
      graph,
      start: before.length,
    }));
  });
  for (const { statement, holds, graph, start } of walks) {
    const [use] = graph.conditionUses;
    for (const values of [
      { a: false, b: false },
      { a: false, b: true },
      { a: true, b: false },
      { a: true, b: true },
    ]) {
      let node = graph.nodes.find(
        (each) => each.expression !== undefined && each.span!.start.offset > start,
      )!;
      let value: boolean | null = null;
      while (!use!.branches.includes(node)) {
        const test = graph.testAt(node);
        if (test !== null) {
          const isA = test.tested.kind === "identifier" && test.tested.name === "a";
          value = (isA ? values.a : values.b) !== test.negated;
        } else if (node.expression?.kind === "unaryExpression") value = !value!;
        const next = graph.successors(node).filter((to) => {
          const outcome = graph.outcomeOf(node, to);
          return outcome === null || outcome === value;
        });
        assert.equal(next.length, 1, `${statement}: one way on from node ${node.id}`);
        node = next[0]!;
      }
      assert.equal(node === use!.branches[0], holds(values.a, values.b), statement);
    }
  }
});

/** Every statement kind, so the corpus has each (TypeScript keeps the list complete). */
const STATEMENT_KINDS: Record<Statement["kind"], true> = {
  speakerDeclaration: true,
  speakerSetterStatement: true,
  sayStatement: true,
  showButtonStatement: true,
  waitStatement: true,
  timerStatement: true,
  showImageStatement: true,
  hideImageStatement: true,
  showCameraStatement: true,
  hideCameraStatement: true,
  showPopupStatement: true,
  openUrlStatement: true,
  exportTextStatement: true,
  showPermanentButtonStatement: true,
  playMediaStatement: true,
  stopAudioStatement: true,
  saveStatement: true,
  deleteStatement: true,
  exitStatement: true,
  endStatement: true,
  labelStatement: true,
  gotoStatement: true,
  callFileStatement: true,
  letStatement: true,
  globalStatement: true,
  assignmentStatement: true,
  ifStatement: true,
  switchStatement: true,
  repeatStatement: true,
  forStatement: true,
  whileStatement: true,
  breakStatement: true,
  continueStatement: true,
  functionDeclaration: true,
  returnStatement: true,
  expressionStatement: true,
};

test("the corpus holds every statement kind", () => {
  const seen = new Set<string>();
  for (const program of FLOW_PROGRAMS)
    for (const file of filesOf(program))
      someNode(parse(file.source).program, (node) => {
        if (typeof node.kind === "string") seen.add(node.kind);
        return false;
      });
  assert.deepEqual(
    Object.keys(STATEMENT_KINDS).filter((kind) => !seen.has(kind)),
    [],
  );
});
