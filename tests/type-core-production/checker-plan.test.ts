import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compiledStatements,
  compileProjectWithBackend,
  compileSourceWithBackend,
} from "../../src/compiler.js";
import { routeComposerText } from "../../src/interaction-completion.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { restoreGeneratedSession } from "../../src/runtime/chain/session.js";
import { isOwnFault, RuntimeFault } from "../../src/runtime/errors.js";
import type { Instruction, InstructionPlan, TypePlan } from "../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { repairedLoad } from "../../src/runtime/expression-rules/storage-load.js";
import { assertValueType } from "../../src/runtime/values/value-types.js";
import type { CheckerPlan, PlannedCheck } from "../../src/type-inference/backend.js";
import { checkerBackend } from "../../src/type-inference/checker/index.js";
import {
  emittedBuild,
  everyStopResumed,
  firstStop,
  saidTexts,
} from "../helpers/type-core/emitted-build.js";

function compile(source: string, change?: (original: CheckerPlan) => CheckerPlan) {
  let choice: CheckerPlan | undefined;
  const result = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    {},
    {
      name: checkerBackend.name,
      analyze(request) {
        const answer = checkerBackend.analyze(request);
        const { checked } = answer;
        const coreChecks = checked.coreChecks;
        if (!coreChecks?.checker) return answer;
        choice = coreChecks.checker;
        return change === undefined
          ? answer
          : {
              ...answer,
              checked: { ...checked, coreChecks: { ...coreChecks, checker: change(choice) } },
            };
      },
    },
  );
  assert.ok(result.plan, JSON.stringify(result.diagnostics));
  assert.ok(choice);
  return { plan: result.plan, choice, diagnostics: result.diagnostics };
}

function wrongAt(source: string, line: number): void {
  const { diagnostics, plan } = compileSourceWithBackend(source, {}, checkerBackend);
  assert.equal(plan, null);
  assert.deepEqual(
    diagnostics.map((d) => [d.code, d.severity, d.span.start.line + 1]),
    [["TSV041", "error", line]],
  );
}

test("V30 §§11, 14, each call selects a body that checks its own captured variable", () => {
  const { plan, choice } = compile(`let prize: integer | string = 7
function keep(value) {
  let mine = value
  showPermanentButton "Keep" { mine = prize }
}
keep(1)
keep(2)
keep("a")
exit`);
  const calls = plan.instructions.filter((i) => i.kind === "callFunction");
  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.functionId, calls[1]!.functionId);
  assert.notEqual(calls[0]!.functionId, calls[2]!.functionId);
  assert.equal(plan.functions.filter((f) => f.name === "keep").length, 2);
  const second = plan.functions.find((f) => f.specializationOf !== undefined);
  assert.ok(second?.specializationOf);
  assert.equal(second.specializationOf, plan.functions.find((f) => f.name === "keep")!.id);
  assert.deepEqual(validateInstructionPlan(plan).errors, []);
  const { specializationOf, ...unmarked } = second;
  for (const malformed of [
    unmarked,
    { ...second, specializationOf: second.id },
    { ...second, parameters: second.parameters.map((p) => ({ ...p, name: "another" })) },
    { ...second, global: !second.global },
    { ...second, bodySpan: second.declarationSpan },
  ]) {
    const functions: InstructionPlan["functions"] = plan.functions.map(
      (f): InstructionPlan["functions"][number] => (f === second ? malformed : f),
    );
    assert.equal(validateInstructionPlan({ ...plan, functions }).valid, false);
  }
  const functions = plan.functions.map((f) =>
    f.handler === null ? f : { ...f, specializationOf },
  );
  assert.equal(validateInstructionPlan({ ...plan, functions }).valid, false);
  assert.deepEqual(
    plan.instructions
      .filter((i) => i.kind === "assign")
      .map((i) => i.typeCheck?.type.kind)
      .sort(),
    ["integer", "string"],
  );
  const instructions = plan.instructions.map((i) =>
    i === calls[0] ? { ...i, functionId: calls[2]!.functionId } : i,
  );
  assert.throws(() => choice.verify({ ...plan, instructions }), /Wrong call body/);
});

test("ADR 0021 rule 1.1, the initializer decides ahead of an earlier function store", () => {
  const source = `function setPrize { prize = "gold" }
let prize = 1
setPrize()
exit`;
  wrongAt(source, 1);
});

test("V30 §§11, 12, an identity call in a loop keeps a list's kind after its input settles", () => {
  const prior = `function keep(p) { return p }
let x = [1]
let y = []
if askBoolean("Now?") { y = [] } else { y = keep(x) }
repeat 2 { y = keep(y) }
y = keep(y)
`;
  compile(prior + 'while askBoolean("Again?") { y = x }\nexit');
  wrongAt(prior + 'while askBoolean("Again?") { y = [x] }\nexit', 7);
});

test("V30 §11, recursive arguments with no result do not alternate call kinds", () => {
  const source = `function f(v) {
  if v != null { return null }
  return f(f(null))
}
if askBoolean("Again?") { f(null) }
exit`;
  const result = compileSourceWithBackend(source, { typeAnalysisWorkLimit: 50000 }, checkerBackend);
  assert.ok(result.plan, JSON.stringify(result.diagnostics));
});

test("V30 §13, a body cannot index a variable that can only hold null", () => {
  wrongAt(
    `let x = null
showPermanentButton "Set" { x = x[0] }
say "Ready"
exit`,
    2,
  );
});

test("V30 §13, a written union reaches the literal inside the list", () => {
  const script = `function show(xs: (integer | string)[][]) { say xs[0][1] }
show([[1, "a"]])
exit`;
  compile(script);
  wrongAt(script.replace(": (integer | string)[][]", ""), 2);
});

test("An untested optional parameter can supply the required text", () => {
  const { diagnostics, choice } = compile(
    'function showFile(file: string?) { let name: string = file }\nshowFile("notes")\nexit',
  );
  assert.deepEqual(
    diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [["warning", 1]],
  );
  assert.ok(
    choice.functions.some((body) =>
      body.checks.some(
        (entry) =>
          entry.on === "store" && !entry.check.proved && entry.check.type.kind === "string",
      ),
    ),
  );
});

test("V30 §13, a body can store the one matching member of a captured union", () => {
  const script = `function keep(v) { return v }
let x = [1]
let y = false
if askBoolean("Clear?") { y = null }
say keep(y), instant
showPermanentButton "Set" { x = keep(y) }
say "Ready"
exit`;
  const result = compile(script);
  assert.deepEqual(
    result.diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [["warning", 6]],
  );
  const store = result.plan.instructions.find(
    (i) => i.kind === "assign" && i.target.kind === "identifier" && i.target.name === "x",
  );
  assert.ok(store?.kind === "assign" && store.typeCheck && !store.typeCheck.proved);
  const direct = compile(
    script.replace('showPermanentButton "Set" { x = keep(y) }', "x = keep(y)"),
  );
  assert.deepEqual(
    direct.diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [["warning", 6]],
  );
});

test("ADR 0021 rule 1.3, a copy sees only stores that can already have reached it", () => {
  const before = `function keep(p) { return p }
let y = null
if askBoolean("Again?") { y = keep(y) }
let saved = y
`;
  const after = `function put(v) { y = v }
put(1)
exit`;
  compile(before + "saved = 1\n" + after);
  compile(before + "saved = false\n" + after);
  const loop = before
    .replace("if askBoolean", "while askBoolean")
    .replace("keep(y) }", "keep(y)\n  put(1) }");
  wrongAt(loop + "saved = false\n" + after, 6);
});

test("V30 §5, swapping inputs changes the operation even when both are numbers", () => {
  const { plan, choice } = compile("let score = 2\nlet rest = score - 1\nexit");
  const store = plan.instructions.find((i) => i.kind === "declareBinding" && i.name === "rest");
  assert.ok(store?.kind === "declareBinding" && store.value.kind === "binary");
  const expression = store.value;
  const replace = (value: typeof expression) =>
    choice.verify({
      ...plan,
      instructions: plan.instructions.map((i) => (i === store ? { ...store, value } : i)),
    });
  assert.throws(
    () => replace({ ...expression, left: expression.right, right: expression.left }),
    /Wrong input/,
  );
  assert.throws(() => replace({ ...expression, operator: "+" }), /Wrong input/);
});

test("V30 §5, calls that produce the right temporaries must also run in order", () => {
  const { plan, choice } = compile(`function left { say "left", instant
  return 3 }
function right { say "right", instant
  return 1 }
say left() - right(), instant
exit`);
  assert.deepEqual(saidTexts(firstStop(plan).events), ["left", "right", "2"]);
  const instructions = [...plan.instructions];
  const calls = instructions.flatMap((i, at) => (i.kind === "callFunction" ? [at] : []));
  const [a, b] = calls;
  assert.ok(a !== undefined && b !== undefined);
  [instructions[a], instructions[b]] = [instructions[b]!, instructions[a]!];
  assert.throws(() => choice.verify({ ...plan, instructions }), /Wrong input/);
});

test("V30 §12, a check of the list cannot replace a check of its elements", () => {
  const { plan, choice } = compile("let ids: integer[] = [1, 2]\nexit");
  const [store, ...tail] = plan.instructions;
  assert.ok(store?.kind === "declareBinding" && store.value.kind === "list");
  const [first, second] = store.value.elements;
  assert.ok(first && second?.cellCheck?.proved);
  const { cellCheck: _removed, ...element } = second;
  const value = { ...store.value, elements: [first, element] };
  assert.throws(
    () => choice.verify({ ...plan, instructions: [{ ...store, value }, ...tail] }),
    /Missing (?:type|operand) check/,
  );
});

test("V30 §12, a check cannot follow a store redirected to a different variable", () => {
  const { plan, choice } = compile("let x = 1\nlet y = 2\nx = y\nexit");
  const instructions = plan.instructions.map((i) =>
    i.kind === "assign" && i.target.kind === "identifier"
      ? { ...i, target: { ...i.target, name: "y" } }
      : i,
  );
  assert.throws(() => choice.verify({ ...plan, instructions }), /Wrong input/);
});

test("ADR 0033 §7, losing a store check or widening its proof fails plan verification", () => {
  const { plan, choice } = compile("let score = 1\nsay score + 2, instant\nexit");
  const [store, ...tail] = plan.instructions;
  assert.ok(store?.kind === "declareBinding" && store.typeCheck?.proved);
  const { typeCheck, ...other } = store;
  assert.throws(
    () => choice.verify({ ...plan, instructions: [other, ...tail] }),
    /Missing (?:type|store) check/,
  );
  const wider = { ...store, typeCheck: { ...typeCheck, type: { kind: "number" as const } } };
  assert.throws(
    () => choice.verify({ ...plan, instructions: [wider, ...tail] }),
    /Unexpected type check/,
  );
  const malformed = { ...store, typeCheck: { ...typeCheck, proved: false } };
  assert.equal(
    validateInstructionPlan({ ...plan, instructions: [malformed, ...tail] }).valid,
    false,
  );
  assert.ok(validateInstructionPlan(plan).valid);
  const { proved, ...ordinary } = typeCheck;
  assert.equal(proved, true);
  assert.throws(
    () => choice.verify({ ...plan, instructions: [{ ...store, typeCheck: ordinary }, ...tail] }),
    /Unexpected type check/,
  );
  assert.throws(
    () => assertValueType("text", typeCheck, store.span),
    (error) => error instanceof RuntimeFault && error.code === "TSR103" && isOwnFault(error),
  );
  assert.throws(
    () => assertValueType("text", ordinary, store.span),
    (error) => error instanceof RuntimeFault && error.code === "TSR058" && !isOwnFault(error),
  );
});

test("ADR 0033 §4, the ending check sees an exit only if a call can reach it", () => {
  const declaration = "function finish(x) { if x == null { exit } }\n";
  for (const other of ["", "function later { finish(null) }\n", "if false { finish(null) }\n"]) {
    const source = declaration + other + 'while true { if askBoolean("Stop?") { finish("Bye") } }';
    // The shared flow check owns the severity of a missing ending (#9418).
    const result = compileSourceWithBackend(source, {}, checkerBackend);
    assert.ok(result.diagnostics.some((d) => d.code === "TSV053"));
    const live = compile(source.replace('"Bye"', "null"));
    assert.ok(!live.diagnostics.some((d) => d.code === "TSV053"));
  }
  const ended = compile(declaration + 'finish("Bye")\nexit');
  assert.ok(ended.diagnostics.some((d) => d.code === "TSV066" && d.span.start.line === 0));
  const live = compile(declaration + 'finish("Bye")\nfinish(null)\nexit');
  assert.ok(!live.diagnostics.some((d) => d.code === "TSV066"));
});

test("ADR 0033 §11, destinations require checks even if the judge never asked for them", () => {
  const source = `function keep(n: integer = 3): integer { return n }
let score = keep()
say keep(4), instant
exit`;
  // Both the publisher and the plan lose this check. Only the source can expose its absence.
  for (const kind of [
    "letStatement",
    "positionalArgument",
    "functionParameter",
    "returnStatement",
  ]) {
    assert.throws(
      () =>
        compile(source, (choice) => {
          for (const { checks } of [choice.root, ...choice.functions]) {
            const at = checks.findIndex(
              (entry) => entry.on === "store" && entry.site.kind === kind,
            );
            if (at < 0) continue;
            assert.ok(Array.isArray(checks));
            checks.splice(at, 1);
            return choice;
          }
          assert.fail("No store for " + kind);
        }),
      /Missing (?:type|store) check/,
      kind,
    );
  }
});

test("ADR 0033 §11, a widened check in both the judgment and the plan contradicts the source", () => {
  assert.throws(
    () =>
      compile("let score: integer = 3\nexit", (choice) => {
        const checks = choice.root.checks;
        const at = checks.findIndex((entry) => entry.on === "store");
        assert.ok(at >= 0 && Array.isArray(checks));
        const store = checks[at]!;
        checks[at] = { ...store, check: { ...store.check, type: { kind: "number" } } };
        return choice;
      }),
    /Unexpected type check/,
  );
});

test("ADR 0033 §§7, 11, defaults, supplied arguments, entries and returns keep their checks", () => {
  const { plan, choice } = compile(`function keep(n: integer = 3): integer { return n }
say keep(), instant
say keep(4), instant
exit`);
  const called = plan.instructions.find((i) => i.kind === "callFunction" && i.arguments.length);
  assert.ok(called?.kind === "callFunction");
  const { typeCheck: supplied, ...argument } = called.arguments[0]!;
  assert.ok(supplied?.proved);
  const lose = (original: Instruction, replacement: Instruction) =>
    choice.verify({
      ...plan,
      instructions: plan.instructions.map((i) => (i === original ? replacement : i)),
    });
  assert.throws(
    () => lose(called, { ...called, arguments: [argument] }),
    /Missing (?:type|store) check/,
  );
  for (const kind of ["bindDefaultParameter", "returnValue"] as const) {
    const store = plan.instructions.find((i) => i.kind === kind && i.typeCheck);
    assert.ok(store?.kind === "bindDefaultParameter" || store?.kind === "returnValue");
    const { typeCheck, ...rest } = store;
    assert.ok(typeCheck?.proved);
    assert.throws(() => lose(store, rest), /Missing (?:type|store) check/);
  }
  const entry = plan.instructions[plan.functions[called.functionId - 1]!.bodyEntryInstruction];
  assert.ok(entry?.kind === "evaluate" && entry.expression.kind === "identifier");
  const { cellCheck, ...read } = entry.expression;
  assert.ok(cellCheck?.proved);
  assert.throws(() => lose(entry, { ...entry, expression: read }), /Missing (?:type|entry) check/);
});

test("ADR 0033 §§7, 11, a stop before dead code cannot follow its first effect", () => {
  const { plan, choice } = compile('if false { say "never", instant }\nexit');
  const instructions = [...plan.instructions];
  const at = instructions.findIndex(
    (i) => i.kind === "evaluate" && i.expression.cellCheck?.type.kind === "never",
  );
  assert.ok(at >= 0);
  [instructions[at], instructions[at + 1]] = [instructions[at + 1]!, instructions[at]!];
  assert.throws(() => choice.verify({ ...plan, instructions }), /Late stop/);
});

test("ADR 0021 rule 1.11, the implicit else stops before an impossible fallthrough", () => {
  const { plan, choice } = compile(`function pick(p): integer { if p != null { return 7 } }
say pick(1), instant
exit`);
  const branch = plan.instructions.find((i) => i.kind === "jumpIfFalse");
  assert.ok(branch);
  let at = branch.target;
  while (plan.instructions[at]?.kind === "clearTemporary") at++;
  const stop = plan.instructions[at];
  assert.ok(stop?.kind === "evaluate" && stop.expression.cellCheck?.proved);
  assert.equal(stop.expression.cellCheck.type.kind, "never");
  assert.deepEqual(saidTexts(firstStop(plan).events), ["7"]);
  const instructions = plan.instructions.map((i) =>
    i === branch ? { ...branch, target: at + 1 } : i,
  );
  assert.throws(() => choice.verify({ ...plan, instructions }), /Late stop/);
});

test("V30 §§11, 23, Debug resumes each copy at its own test, loop and parameter checks", () => {
  const { plan } = compile(`function keep(x) {
  let y = x
  let i = 0
  repeat 2 { i += 1 }
  while i > 0 {
    if false { while true { exit } }
    say y, instant
    i -= 1
  }
}
keep(1)
keep("x")
exit`);
  const facts = compiledStatements(plan);
  assert.ok(facts);
  assert.equal(plan.functions.length, 2);
  for (const [at, instruction] of plan.instructions.entries()) {
    if (instruction.kind !== "jumpIfFalse" && instruction.kind !== "loopStart") continue;
    const marks: typeof facts = facts.filter((fact) => fact.decides === at);
    assert.equal(marks.length, 1);
    const mark = marks[0]!;
    assert.ok(mark.start <= at && at < mark.end);
    if (instruction.kind !== "loopStart") continue;
    const next = plan.instructions[instruction.target - 1];
    assert.ok(next?.kind === "loopControl" && next.action === "continue");
    assert.equal(next.target, instruction.continueTarget);
    assert.equal(next.target, instruction.loopKind === "while" ? mark.start : at);
  }
  const replay = everyStopResumed(plan);
  assert.equal(replay.status, "halted");
  assert.deepEqual(saidTexts(replay.events), ["1", "1", "x", "x"]);
});

test("V30 §30, a live function copy can reach the only exit even when the last copy cannot", () => {
  const { plan } = compile(`function finish(text) {
  let last = text
  say last, instant
  exit
}
function later { finish(3) }
while true { if askBoolean("Stop?") { finish("Bye") } }`);
  assert.equal(plan.functions.filter((f) => f.name === "finish").length, 2);
  const result = resume(plan);
  assert.equal(result.status, "halted");
  assert.deepEqual(saidTexts(result.events), ["Bye"]);
});

// Give the runtime a wrong proof on purpose. The tests above exercise the separate verifier.
function falseProof(source: string, choose: (entry: PlannedCheck) => boolean): InstructionPlan {
  return compile(source, (original) => {
    const { root } = original;
    const [target, ...extra] = root.checks.filter(choose);
    assert.ok(target?.check.proved && extra.length === 0);
    const checks = root.checks.map((entry): PlannedCheck =>
      entry !== target ? entry : { ...entry, check: { ...entry.check, type: { kind: "never" } } },
    );
    return { ...original, root: { ...root, checks }, verify() {} };
  }).plan;
}

/** Continue a question or timer once, both directly and from its save. */
function resume(plan: InstructionPlan, reply = "Yes") {
  const { status, session } = firstStop(plan);
  assert.equal(status, "waiting");
  const restored = restoreGeneratedSession(emittedBuild(plan), session.exportSave());
  function finish(running: typeof session) {
    const action = running.view().foregroundAction;
    assert.ok(action);
    if (action.kind === "delay") {
      assert.equal(running.observeTime(action.deadlineMs).outcome.kind, "observed");
    } else {
      assert.ok(action.kind === "interaction");
      const answer = routeComposerText(action, reply);
      assert.ok(answer?.kind === "complete");
      const done = running.completeAction({
        actionId: action.actionId,
        actionKind: action.kind,
        interactionKind: action.interactionKind,
        payload: answer.payload,
      });
      assert.equal(done.outcome.kind, "completed");
    }
    const { events } = running.run();
    const { status, failure } = running.view();
    return { events, status, failure };
  }
  const live = finish(session);
  assert.deepEqual(finish(restored), live);
  return live;
}

test("ADR 0033 §7, a false proof stops play after a restored question and before any further say", () => {
  const source = 'let go = askBoolean("Go?")\nlet score = 1\nsay score, instant\nexit';
  const plan = falseProof(
    source,
    (entry) =>
      entry.on === "store" &&
      entry.site.kind === "letStatement" &&
      entry.site.name.name === "score",
  );
  const { status, failure, events } = resume(plan);
  assert.equal(status, "failed");
  assert.ok(failure && failure.code === "TSR103");
  assert.equal(failure.span.start.line, 1);
  assert.deepEqual(saidTexts(events), []);
});

test("V30 §5, a subtraction keeps its first value and waits for the second before checking", () => {
  const source = `let ticket: integer? = 7
function mark {
  say "marker", instant
  ticket = 9
  return 1
}
if askBoolean("Waive?") { ticket = null }
say ticket - mark(), instant
exit`;
  const { plan, diagnostics } = compile(source);
  assert.ok(
    diagnostics.some(
      (d) => d.code === "TSV041" && d.severity === "warning" && d.span.start.line === 7,
    ),
  );
  const kept = resume(plan, "No");
  assert.equal(kept.status, "halted");
  assert.deepEqual(saidTexts(kept.events), ["marker", "6"]);
  const waived = resume(plan);
  assert.ok(waived.failure && waived.failure.code === "TSR027");
  assert.equal(waived.failure.span.start.line, 7);
  assert.deepEqual(saidTexts(waived.events), ["marker"]);
  const ended = resume(compile(source.replace("ticket = 9", "if ticket == null { exit }")).plan);
  assert.equal(ended.status, "halted");
  assert.deepEqual(saidTexts(ended.events), ["marker"]);
});

test("ADR 0033 §7, a question with known text still checks its list elements", () => {
  const source = 'let go = askBoolean("${[1, 2][1] + 1}?")\nexit';
  const valid = compile(source);
  const first = firstStop(valid.plan);
  assert.equal(first.status, "waiting");
  assert.deepEqual(saidTexts(first.events), ["3?"]);
  const instructions = valid.plan.instructions.map((i) => {
    if (i.kind !== "prepareSayText") return i;
    const { field, ...unchecked } = i;
    assert.ok(field);
    return unchecked;
  });
  assert.throws(() => valid.choice.verify({ ...valid.plan, instructions }), /Wrong input/);
  const plan = falseProof(
    source,
    (entry) =>
      entry.on === "operand" && entry.site.kind === "numberLiteral" && entry.site.value === 2,
  );
  const { status, events, session } = firstStop(plan);
  assert.equal(status, "failed");
  assert.equal(session.view().failure?.code, "TSR103");
  assert.deepEqual(saidTexts(events), []);
});

test("V30 §5, a prepared list path checks each receiver where its key leaves it", () => {
  const filled = compile(`let rows: integer[]? = null
function fill { rows = [7]
  return 0 }
say rows[fill()], instant
exit`);
  assert.deepEqual(filled.diagnostics, []);
  assert.deepEqual(saidTexts(firstStop(filled.plan).events), ["7"]);
  const source = `function pick {
  wait 1 s
  return 0
}
let xs = [[8]]
let i = 0
let found = xs[i][pick()]
say found, instant
exit`;
  const { plan } = compile(source);
  emittedBuild(plan, "debug");
  assert.deepEqual(saidTexts(resume(plan).events), ["8"]);
  const first = firstStop(compile(source.replace("let i = 0", "let i = 1")).plan);
  assert.equal(first.status, "failed");
  assert.equal(first.session.view().failure?.code, "TSR025");
  const last = resume(compile(source.replace("return 0", "return 1")).plan);
  assert.equal(last.status, "failed");
  assert.equal(last.failure?.code, "TSR025");
  assert.deepEqual(saidTexts(last.events), []);
});

test("ADR 0033 §4, a call leaves only button effects that survive its last store", () => {
  const button = 'showPermanentButton "Clear" { n = null }';
  for (const before of [true, false]) {
    for (const overwrite of [true, false]) {
      const { diagnostics } = compile(`let n = 3
${before ? button : ""}
function pause {
  ${before ? "" : button}
  wait 1 s
  ${overwrite ? "n = 8" : ""}
}
pause()
say n - 1, instant
exit`);
      assert.deepEqual(
        diagnostics.map((d) => [d.severity, d.code, d.span.start.line + 1]),
        overwrite ? [] : [["warning", "TSV041", 9]],
      );
    }
  }
});

test("V30 §13, testing the same answer again can exclude a store before a copy", () => {
  const { plan, diagnostics } = compile(`let full = askBoolean("Full?")
let xs = []
if full { xs = ["apple"] }
if full { exit }
let mine = xs
mine = [1]
say mine[0], instant
exit`);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(saidTexts(resume(plan, "No").events), ["1"]);
  assert.deepEqual(saidTexts(resume(plan, "Yes").events), []);
});

test("ADR 0033 §3, a store depending on itself cannot decide before an independent item", () => {
  const source = `let x = [null]
let y = null
showPermanentButton "Set" { y = x[0] }
while askBoolean("Again?") { y = [false] }
while askBoolean("Again?") { x = y }
wait 1 s
exit`;
  const { diagnostics } = compile(source);
  assert.deepEqual(
    diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [
      ["warning", 3],
      ["warning", 3],
    ],
  );
  const independent = compileSourceWithBackend(
    source.replace("[null]", "[true]"),
    {},
    checkerBackend,
  );
  assert.equal(independent.plan, null);
  assert.deepEqual(
    independent.diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [
      ["warning", 3],
      ["error", 4],
      ["warning", 5],
    ],
  );
});

test("ADR 0021 rule 1.10, the work limit reports one refusal with the function and call count", () => {
  const source = `function step(x) {
    let a = x + 1
    let b = a + 1
    return b + 1
  }
  say step(1), instant
  exit`;
  const { plan, diagnostics } = compileSourceWithBackend(
    source,
    { typeAnalysisWorkLimit: 90 },
    checkerBackend,
  );
  assert.equal(plan, null);
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["TSC012"],
  );
  assert.match(diagnostics[0]!.message, /'step'.*1 kind/);
});

test("V30 §13, a bare list arm admits other contents even inside a list", () => {
  const { plan, diagnostics } =
    compile(`function read(xs: (integer[] | list)[]) { say xs[0][0] + "!", instant }
let words: (list | integer[])? = ["ok"]
read([words])
exit`);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(saidTexts(firstStop(plan).events), ["ok!"]);
});

test("ADR 0033 §7, a failed proof inside a list is the engine's fault", () => {
  const type: TypePlan = { kind: "list", element: { kind: "integer" } };
  const span = { so: 0, eo: 1, sl: 0, el: 0, sc: 0, ec: 1 };
  const list: SerializableRuntimeValue = { kind: "list", items: [1, "one"] };
  assert.throws(
    () => assertValueType(list, { place: "value", type, proved: true }, span),
    (e) => e instanceof RuntimeFault && e.code === "TSR103" && isOwnFault(e),
  );
});

test("V30 §25, a failed proof cannot silently replace a rescued record with its default", () => {
  const integer = { kind: "integer" } as const;
  const type: TypePlan = {
    kind: "object",
    properties: [
      { name: "kept", type: integer },
      { name: "items", type: { kind: "list", element: { kind: "object", properties: [] } } },
    ],
  };
  const record = (
    kept: number,
    ...items: SerializableRuntimeValue[]
  ): SerializableRuntimeValue => ({
    kind: "object",
    properties: [
      { name: "kept", value: kept },
      { name: "items", value: { kind: "list", items } },
    ],
  });
  const fallback = record(0);
  const rescue = (owed: TypePlan) =>
    repairedLoad(
      "saved",
      type,
      record(7, "bad"),
      fallback,
      () => {},
      () => [
        {
          typeCheck: { place: "saved", type: integer, proved: true },
          partChecks: [{ place: "kept", type: owed, path: [{ property: "kept" }] }],
        },
      ],
    );
  assert.deepEqual(rescue(integer), record(7));
  assert.deepEqual(rescue({ kind: "string" }), fallback);
});

test("An inferred variable cannot carry a proof across an unchecked host store", () => {
  for (const [source, line] of [
    ['let n = 4\nn = page\nshowPermanentButton "Use" { say n - 1 }\nwait 1 s\nexit', 2],
    ["let rows = [3]\nfunction show { for e in rows { say e } }\nrows = page\nshow()\nexit", 3],
    ["let xs = [1, page]\nexit", 1],
  ] as const) {
    const { diagnostics, plan } = compileSourceWithBackend(
      source,
      { globals: ["page"] },
      checkerBackend,
    );
    assert.equal(plan, null);
    assert.ok(
      diagnostics.some(
        (d) =>
          d.code === "TSC014" &&
          d.span.start.line + 1 === line &&
          d.message.includes("outside data"),
      ),
    );
  }
});

test("ADR 0021 rule 1.11, a copied argument can close a side in just one call", () => {
  for (const copied of ["item", "same(item)"]) {
    const source = `function same(p) { let y = p
  return y }
function show(item) {
  let there = ${copied}
  if there == null {
    there = 5
    let whole: integer = there
    say whole, instant
  }
}
show(null)
show("rope")
exit`;
    const { diagnostics, choice } = compile(source);
    assert.deepEqual(diagnostics, []);
    const shows = choice.functions.filter((body) => body.declaration?.name.name === "show");
    assert.equal(shows.length, 2);
    assert.equal(
      shows.filter((body) =>
        body.checks.some((entry) => entry.on === "edge" && entry.side === "then"),
      ).length,
      1,
    );
  }
});
