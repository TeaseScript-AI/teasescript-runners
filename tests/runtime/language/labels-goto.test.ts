import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../../src/compiler.js";
import type { Instruction, InstructionPlan, PlanLabel } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type { GeneratedEvent } from "../../../src/runtime/chain/session.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function diagnostics(source: string): [string, number, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.span.start.line + 1,
    diagnostic.message,
  ]);
}

function codes(source: string): [string, number][] {
  return diagnostics(source).map(([code, line]) => [code, line]);
}

function outputs(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "say"
      ? [`say ${event.text}`]
      : event.kind === "runtimeFailure"
        ? [`failure ${event.code}`]
        : event.kind === "exit"
          ? ["exit"]
          : [],
  );
}

test("a goto continues at a label of the file, also from a function or out of loops", () => {
  const result = playValid(
    [
      "let count = 0",
      "label again",
      "let pass = count + 1",
      "count = pass",
      'say "pass ${pass}"',
      "if count < 3 { goto again }",
      "function leave {",
      "    repeat 3 {",
      "        while true { goto done }",
      "    }",
      "}",
      "leave()",
      'say "skipped"',
      "label done",
      'say "done"',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(outputs(result.events), [
    "say pass 1",
    "say pass 2",
    "say pass 3",
    "say done",
    "exit",
  ]);
  // Running `let pass` again set the same variable; the goto left the function, loops, and blocks behind.
  assert.deepEqual(result.session.inspectState().chain[0]!.bindings, [
    { name: "count", value: 3 },
    { name: "pass", value: 3 },
  ]);
});

test("a goto from an expiry block abandons the action it interrupted", async () => {
  const result = await playContinued(
    [
      "timer async 1 s {",
      "    goto late",
      "}",
      "let answer = askText",
      'say "never ${answer}"',
      "exit",
      "label late",
      'say "too late"',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(outputs(result.events), ["say too late", "exit"]);
  // The question was requested and is never answered or resumed.
  assert.equal(
    result.events.filter((event) => event.kind === "actionRequested").length,
    result.events.filter((event) => event.kind === "actionCompleted").length + 1,
  );
});

test("a goto stops non-persistent timers, and persistent timers keep running", async () => {
  const result = await playContinued(
    [
      'let once = timer(duration: 1 s, async: true, display: "hidden") { say "once" }',
      'let kept = timer(duration: 1 s, async: true, display: "hidden", repeat: true, persist: true) {',
      '    say "kept"',
      "}",
      "goto onward",
      "label onward",
      "wait 2500 ms",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(outputs(result.events), ["say kept", "say kept", "exit"]);
  const stopped = result.events.flatMap((event) =>
    event.kind === "actionCompleted" && event.settlement.actionKind === "timer"
      ? [event.settlement.settlementKind]
      : [],
  );
  assert.deepEqual(stopped, ["stopped"]);
});

test("a block's goto drops the queued blocks of finished non-persistent timers and keeps persistent ones", async () => {
  // Both one-shot timers finish at 1 s while the third timer's block runs, so their blocks wait; its goto then leaves
  // the activation that started them.
  const result = await playContinued(
    [
      'timer(duration: 1 s, async: true, display: "hidden") { say "dropped" }',
      'timer(duration: 1 s, async: true, display: "hidden", persist: true) { say "kept" }',
      'timer(duration: 500 ms, async: true, display: "hidden") {',
      "    wait 1 s",
      "    goto onward",
      "}",
      "wait 5 s",
      "exit",
      "label onward",
      "wait 1 s",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(outputs(result.events), ["say kept", "exit"]);
});

test("media keeps playing across a goto", async () => {
  const source = [
    'let music = playAudio async "music.mp3"',
    "goto next",
    "label next",
    "wait 1 s",
    "say music.state",
    "exit",
  ].join("\n");
  assert.deepEqual((await playContinued(source, { mediaDurationMs: 10_000, warnings: [] })).said, [
    "running",
  ]);
});

test("an end that runs before any file is called is a compile error", () => {
  assert.deepEqual(codes('say "start"\nlet n = 1\nif n > 0 { end }\nexit'), [["TSV070", 3]]);
});

test("labels stand in a file's outer scope, with unique names", () => {
  assert.deepEqual(codes("if true {\n    label inner\n}\nexit"), [["TSV051", 2]]);
  assert.deepEqual(codes("function f {\n    label inner\n}\nexit"), [["TSV051", 2]]);
  assert.deepEqual(codes("label twice\nlabel twice\nexit"), [["TSV051", 2]]);
  assert.deepEqual(codes("goto nowhere\nexit"), [["TSV051", 1]]);
  assert.deepEqual(codes("label random\nexit"), [["TSV001", 1]]);
  assert.deepEqual(codes("label\nexit"), [["TSP039", 1]]);
});

test("every file says how it ends, and the project reaches an exit", () => {
  const runsOff =
    "TSV052 The script can run past the end of this file. Add exit where the session should finish, or end to return to the file that called this one.";
  const format = ([code, , message]: [string, number, string]) => `${code} ${message}`;
  assert.deepEqual(diagnostics('say "hi"').map(format), [runsOff]);
  // A file of declarations only runs nothing, so it needs no ending; the project still needs an exit.
  assert.deepEqual(
    compileProject([
      { path: "main.tease", source: 'say "hi"\nexit' },
      { path: "helpers.tease", source: 'function helper {\n    say "helping"\n}' },
    ]).diagnostics,
    [],
  );
  assert.deepEqual(diagnostics('let n = 1\nif n > 0 { exit }\nsay "maybe"').map(format), [runsOff]);
  // Branches that all end need nothing after them, and a label can be reached after a transfer.
  assert.deepEqual(
    diagnostics("let n = 1\nif n > 0 { exit } else { goto again }\nlabel again\nexit"),
    [],
  );
  // Nothing leads to a label that no goto names after an exit, so the code after it never runs.
  assert.deepEqual(diagnostics('exit\nlabel later\nsay "later"'), [
    [
      "TSV065",
      3,
      "This code never runs, because no goto leads to label 'later' on line 2, and the code before it never continues there. Remove it, or add a goto to the label.",
    ],
  ]);
  assert.deepEqual(diagnostics("let n = 0\nwhile true { n += 1 }"), [
    [
      "TSV058",
      2,
      "If this loop starts, it has no way to stop. Add a condition with 'break' to leave the loop, or use 'exit' to finish the session.",
    ],
    [
      "TSV053",
      2,
      "The script never reaches exit, so the session has no end. Add exit where the session should finish.",
    ],
  ]);
  // An end in main.tease has no call to return to, which says why no exit runs.
  assert.deepEqual(diagnostics("end"), [
    [
      "TSV070",
      1,
      "This 'end' has no call to return to, because the session starts in 'main.tease' without one. Use 'exit' to finish the session, or 'goto' to continue in another file.",
    ],
  ]);
});

test("a variable is used after a label only when every way to the label set it", () => {
  // The ordinary loop: count is set before the label on every way there.
  assert.deepEqual(
    codes("let count = 0\nlabel again\ncount += 1\nif count < 3 { goto again }\nexit"),
    [],
  );
  assert.deepEqual(diagnostics("goto later\nlet x = 1\nlabel later\nsay x\nexit"), [
    [
      "TSV065",
      2,
      "This code never runs, because the 'goto' on line 1 always jumps away first. Remove it, or move it before the 'goto'.",
    ],
    [
      "TSV054",
      4,
      "A goto can reach this line without running 'let x' first, so x may have no value here. Move the label that the goto jumps to before 'let x', or set x on every way here.",
    ],
  ]);
  // A goto in a function or block has run what came before its call or start, and no more.
  assert.deepEqual(
    codes("let x = 1\nfunction f { goto later }\nf()\nlet y = 2\nlabel later\nsay x\ny = 3\nexit"),
    [["TSV054", 7]],
  );
  assert.deepEqual(
    codes(
      "let x = 1\ntimer async 1 s { goto later }\nlet y = 2\nwait 2 s\nlabel later\nsay x\nsay y\nexit",
    ),
    [["TSV054", 7]],
  );
  // A function never called adds no way to the label.
  assert.deepEqual(codes("function f { goto later }\nlet y = 2\nlabel later\nsay y\nexit"), []);
});

test("plan validation keeps gotos on labels and closes each root region with an end", () => {
  const plan = compileValidPlan("label top\nlet n = 1\nif n > 1 { goto top }\nexit");
  const errors = (changed: unknown): string[] =>
    validateInstructionPlan(changed).errors.map((error) => `${error.path} ${error.message}`);
  const gotoIndex = plan.instructions.findIndex((instruction) => instruction.kind === "goto");
  const file = plan.files[0]!;
  assert.deepEqual(file.labels, [{ name: "top", instruction: 0 }]);
  assert.equal(plan.instructions[file.rootEndInstruction - 1]!.kind, "end");

  const retarget = (target: number) => ({
    ...plan,
    instructions: plan.instructions.map((instruction, index) =>
      index === gotoIndex ? { ...instruction, target } : instruction,
    ),
  });
  assert.deepEqual(errors(retarget(1)), [
    `$.instructions[${gotoIndex}].target A goto must continue at a label of its own file.`,
  ]);
  const withLabels = (labels: readonly object[]) => ({ ...plan, files: [{ ...file, labels }] });
  assert.deepEqual(errors(withLabels([{ name: "top", instruction: file.rootEndInstruction }])), [
    "$.files[0].labels[0].instruction Plan labels stand in source order inside their file's root region.",
    `$.instructions[${gotoIndex}].target A goto must continue at a label of its own file.`,
  ]);
  assert.deepEqual(
    errors(
      withLabels([
        { name: "top", instruction: 0 },
        { name: "top", instruction: 1 },
      ]),
    ),
    ["$.files[0].labels[1].name Plan label names must be unique identifiers."],
  );
  const unclosed = {
    ...plan,
    instructions: plan.instructions.map((instruction, index) =>
      index === file.rootEndInstruction - 1
        ? { kind: "exit", span: instruction.span }
        : instruction,
    ),
  };
  assert.deepEqual(errors(unclosed), [
    "$.files[0].rootEndInstruction A file's root region must close with an end.",
  ]);
});

test("a goto that skips a let is found where functions and handlers use the variable", () => {
  for (const use of ["function read { say x }\nread()", "timer async 1 s { say x }\nwait 2 s"]) {
    assert.deepEqual(codes(`goto later\nlet x = 1\nlabel later\n${use}\nexit`), [
      ["TSV065", 2],
      ["TSV054", 4],
    ]);
  }
  // A goto that cannot run adds no way to the label; it is reported as code that never runs.
  assert.deepEqual(
    codes("function f {\n    return\n    goto later\n}\nf()\nlet x = 1\nlabel later\nsay x\nexit"),
    [["TSV065", 3]],
  );
  // A function called before the let is checked when it runs, as before labels existed.
  assert.deepEqual(codes("function read { say x }\nread()\nlet x = 1\nread()\nexit"), []);
  // Nor does a goto in a branch or loop body that certainly does not run, while one that may run does.
  for (const [start, expected] of [
    [
      'function jump: boolean { goto later }\nif true { say "yes" } else if jump() { say "no" }',
      [["TSV065", 2]],
    ],
    ["repeat 0 { goto later }", [["TSV065", 1]]],
    [
      'function jump: boolean { goto later }\nif false { say "yes" } else if jump() { say "no" }',
      [
        ["TSV065", 2],
        ["TSV054", 5],
      ],
    ],
    // The loop runs once, so the `let` after it never runs.
    [
      "repeat 1 { goto later }",
      [
        ["TSV065", 2],
        ["TSV054", 4],
      ],
    ],
  ] as const) {
    const source = `${start}\nlet x = 1\nlabel later\nsay x\nexit`;
    assert.deepEqual(codes(source), expected, start);
  }
  const deadBranch = playValid(
    'function jump: boolean { goto later }\nif true { say "yes" } else if jump() { say "no" }\nlet x = 1\nlabel later\nsay x\nexit',
    { warnings: ["TSV065"] },
  );
  assert.deepEqual(outputs(deadBranch.events), ["say yes", "say 1", "exit"]);
});

test("a button or timer is used at a label that only its own block jumps to (V30 §26)", async () => {
  const pressed = await playContinued(
    'let fail = showPermanentButton "Fail" { goto punish }\nwait 5 s\nexit\nlabel punish\nfail.remove()\nsay "punished"\nexit',
    {
      press: (_session, events) =>
        events.some((event) => event.kind === "permanentButtonPressed") ? null : 1,
    },
  );
  assert.deepEqual(outputs(pressed.events), ["say punished", "exit"]);
  const expired = await playContinued(
    'let t = timer async 1 s { goto late }\nwait 5 s\nexit\nlabel late\nsay "late ${t.state}"\nexit',
  );
  assert.deepEqual(outputs(expired.events), ["say late finished", "exit"]);
});

test("a goto of a block that can run before its let is done is a way past the let", () => {
  const rest = "wait 5 s\nexit\nlabel late";
  for (const [source, line] of [
    // The inner timer's block starts before the outer timer does.
    [
      `function seconds(what) { return 5 }\nlet t = timer async seconds(timer async 0 s { goto late }) s { say "x" }\n${rest}\nsay "\${t.state}"\nexit`,
      6,
    ],
    // The button can be pressed during the question.
    [
      `let o = { b: showPermanentButton "Go" { goto late }, n: askInteger "n?" }\n${rest}\nsay "\${o.n}"\nexit`,
      5,
    ],
    // The function runs after the label too, whose other goto skips the let, also where a test stands before the call.
    [
      'let on = false\nif askBoolean "Skip?" { goto late }\non = true\nlet t = timer async 1 s { show() }\nwait 3 s\nlabel late\nif on { show() }\nexit\nfunction show { say "${t.state}" }',
      9,
    ],
  ] as const)
    assert.deepEqual(codes(source), [["TSV054", line]], source);
});

test("a goto in a loop over a known list is a way past the let only where the loop runs", () => {
  for (const [start, expected] of [
    ["for value in [] { goto later }", [["TSV065", 1]]],
    [
      "for value in [1] { goto later }",
      [
        ["TSV065", 2],
        ["TSV054", 4],
      ],
    ],
  ] as const) {
    const source = `${start}\nlet x = 1\nlabel later\nsay x\nexit`;
    assert.deepEqual(codes(source), expected, start);
  }
});

test("a call counts as returning, so the file still says how it ends", () => {
  assert.deepEqual(diagnostics("function finish { exit }\nfinish()"), [
    [
      "TSV052",
      2,
      "This path reaches the end of the file after finish(). Even if finish ends the session, add exit (or end) here so the ending is explicit.",
    ],
  ]);
  assert.deepEqual(codes("function finish { exit }\nfinish()\nexit"), []);
  // A goto after a branch that always returns does not run, by the same flow as the ending check.
  assert.deepEqual(
    codes(
      "function f {\n    if true { return }\n    goto later\n}\nf()\nlet x = 1\nlabel later\nsay x\nexit",
    ),
    [["TSV065", 3]],
  );
});

test("plan validation keeps labels out of blocks, loops, and statements", () => {
  for (const [source, kind] of [
    ['let n = 1\nrepeat 2 { say "body" }\nexit', "loopControl"],
    ['let n = 1\nif n > 0 { say "body" }\nexit', "leaveScope"],
    ["let answer = askText\nexit", "declareBinding"],
  ] as const) {
    const plan = compileValidPlan(source);
    const target = plan.instructions.findIndex((instruction) => instruction.kind === kind);
    const errors = validateInstructionPlan({
      ...plan,
      files: [{ ...plan.files[0]!, labels: [{ name: "inside", instruction: target }] }],
      instructions: plan.instructions.map((instruction, index) =>
        index === 0 ? { kind: "goto", target, span: instruction.span } : instruction,
      ),
    }).errors.map((error) => error.message);
    assert.ok(
      errors.includes("A label must stand between statements of its file's outer scope."),
      kind,
    );
  }
});

test("plan validation finds a say presentation or button timeout that a label entry skips", () => {
  // Without the label the same plans are valid: the operand is set before it is read.
  const say = compileValidPlan('say "hello", instant\nexit');
  const sayInstruction = say.instructions.find((instruction) => instruction.kind === "say")!;
  const span = sayInstruction.span;
  const sayPlan = (step: Instruction, labels: readonly PlanLabel[]): InstructionPlan => ({
    ...say,
    temporaryCount: 1,
    instructions: [
      {
        kind: "storeTemporary",
        temporaryId: 1,
        value: { kind: "literal", value: null, span },
        expectBoolean: false,
        span,
      },
      step,
      { ...sayInstruction, presentation: { kind: "temporary", temporaryId: 1, span } },
      ...say.instructions.slice(say.instructions.indexOf(sayInstruction) + 1),
    ],
    files: [{ ...say.files[0]!, rootEndInstruction: 5, endInstruction: 5, labels }],
  });
  const button = compileValidPlan('let t = 1 s\nshowButton "Go", timeout: t\nexit');
  const [, speaker, label, timeout, interaction, ...rest] = button.instructions;
  assert.equal(timeout?.kind, "storeTemporary");
  const buttonPlan = (step: Instruction, labels: readonly PlanLabel[]): InstructionPlan => ({
    ...button,
    instructions: [timeout!, step, speaker!, label!, interaction!, ...rest],
    files: [{ ...button.files[0]!, labels }],
  });
  for (const plan of [sayPlan, buttonPlan]) {
    const evaluate: Instruction = {
      kind: "evaluate",
      expression: { kind: "literal", value: 1, span },
      span,
    };
    assert.deepEqual(validateInstructionPlan(plan(evaluate, [])).errors, []);
    const entry = plan({ kind: "goto", target: 2, span }, [{ name: "entry", instruction: 2 }]);
    assert.deepEqual(
      validateInstructionPlan(entry).errors.map((error) => error.message),
      ["A label must stand between statements of its file's outer scope."],
    );
  }
});
