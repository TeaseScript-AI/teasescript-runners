import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import type { Instruction, InstructionPlan, PlayMediaInstruction } from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import type { SourceSpan } from "../../src/source.js";
import { compileValidPlan as plan } from "../helpers/compile-valid-plan.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The span of the last occurrence of `text`, which names the offending token or expression. */
function lastSpan(source: string, text: string): readonly [number, number] {
  const start = source.lastIndexOf(text);
  assert.notEqual(start, -1, `${JSON.stringify(text)} must occur in ${JSON.stringify(source)}`);
  return [start, start + text.length];
}

function assertRejected(
  source: string,
  code: string,
  span: readonly [number, number],
  only = false,
): void {
  const result = compileSource(source);
  assert.equal(result.plan, null, `${JSON.stringify(source)} must not compile`);
  const found = result.diagnostics.map(
    (diagnostic) =>
      [diagnostic.code, diagnostic.span.start.offset, diagnostic.span.end.offset] as const,
  );
  assert.ok(
    found.some(
      ([foundCode, start, end]) => foundCode === code && start === span[0] && end === span[1],
    ),
    `${JSON.stringify(source)} should report ${code} at ${JSON.stringify(span)}; got ${JSON.stringify(found)}`,
  );
  if (only) assert.equal(found.length, 1, `${JSON.stringify(source)}: ${JSON.stringify(found)}`);
}

function kinds(instructions: readonly Instruction[]): string[] {
  return instructions.map((instruction) => instruction.kind);
}

test("accepted media forms compile", () => {
  const compiled = plan(
    [
      'showImage "images/room.jpg"',
      "hideImage",
      "showImage null",
      'playAudio "sounds/bell.mp3"',
      'playAudio async "music/beat.mp3"',
      'playAudio async repeat "music/beat.mp3"',
      'playVideo "videos/instructions.mp4"',
      'let fire = playVideo async repeat "videos/fireplace.mp4"',
      'let music = playAudio(file: "music/track.mp3", async: true, repeat: true, startAt: 2 min, endAt: 8 min, volume: 0.5)',
      'playAudio(file: "a.mp3", repeat: 3 times)',
      'playAudio(file: "a.mp3", repeat: 60 s)',
      'playAudio(file: "a.mp3", repeat: false)',
      "stopAudio",
      "exit",
    ].join("\n"),
  );
  const shown = kinds(compiled.instructions).filter((kind) =>
    ["showImage", "playMedia", "stopAudio"].includes(kind),
  );
  assert.deepEqual(shown, [
    ...Array<string>(3).fill("showImage"),
    ...Array<string>(9).fill("playMedia"),
    "stopAudio",
  ]);
});

test("a media block may use its own handle and the locals around it, but not a local declared after it", () => {
  plan(
    [
      "function scene {",
      '  let music = playAudio async "music.mp3" {',
      "    at 3 s {",
      "      music.volume = 0.2",
      "      music.pause()",
      "    }",
      "  }",
      "}",
      "scene()",
      "exit",
    ].join("\n"),
  );
  plan(
    [
      "function scene {",
      "  let level = 0.2",
      '  let music = playAudio async "music.mp3" {',
      "    at 3 s {",
      "      music.volume = level",
      "    }",
      "  }",
      "}",
      "scene()",
      "exit",
    ].join("\n"),
  );
  const laterLocal = [
    "function scene {",
    '  let music = playAudio async "music.mp3" {',
    "    at 3 s {",
    "      music.volume = level",
    "    }",
    "  }",
    "  let level = 0.2",
    "}",
    "scene()",
  ].join("\n");
  assertRejected(laterLocal, "TSV002", [
    laterLocal.indexOf("level"),
    laterLocal.indexOf("level") + 5,
  ]);
  // Without a let declaration there is no self-handle.
  const withoutHandle =
    'function scene {\n  playAudio async "a.mp3" {\n    music.stop()\n  }\n}\nscene()';
  assertRejected(withoutHandle, "TSV002", lastSpan(withoutHandle, "music"));
});

test("cue words stay ordinary identifiers outside cue positions", () => {
  plan(
    [
      "let at = 1",
      "let beforeEnd = 2",
      "function finish {",
      '  say "done"',
      "}",
      'playAudio async "a.mp3" {',
      "  at = 3",
      "  finish()",
      "}",
      'let async = "b.mp3"',
      "playAudio (async)",
      "exit",
    ].join("\n"),
  );
});

test("invalid media forms are rejected with focused diagnostics", () => {
  const cases: readonly (readonly [
    source: string,
    code: string,
    offending: string,
    soleDiagnostic?: true,
  ])[] = [
    ['let s = playAudio "bell.mp3"', "TSV069", 'playAudio "bell.mp3"'],
    ['let s = playAudio "bell.mp3"\nexit', "TSV069", 'playAudio "bell.mp3"', true],
    ['playAudio repeat "beat.mp3"', "TSV036", "repeat"],
    ['playVideo(file: "a.mp4", repeat: true)', "TSV036", "true"],
    ['playAudio(file: "a.mp3", repeat: 3)', "TSV036", "3"],
    ['playAudio(file: "a.mp3", repeat: 0 times)', "TSV036", "0"],
    ['playAudio(file: "a.mp3", repeat: 1.5 times)', "TSV036", "1.5"],
    ['playAudio(file: "a.mp3", repeat: 0 s)', "TSV036", "0 s"],
    ['playAudio(file: "a.mp3", repeat: "often")', "TSV036", '"often"'],
    ['playAudio(file: "a.mp3", startAt: -1 s)', "TSV036", "-1 s"],
    ['playAudio(file: "a.mp3", startAt: 10 s, endAt: 5 s)', "TSV036", "5 s"],
    ['playAudio(file: "a.mp3", startAt: "x")', "TSV036", '"x"'],
    ['playAudio(file: "a.mp3", volume: 2)', "TSV036", "2"],
    ['playAudio(file: "a.mp3", volume: 2)\nexit', "TSV036", "2", true],
    ['playAudio async "a.mp3" {\n  finish {\n  }\n  finish {\n  }\n}', "TSV069", "finish"],
    ['playAudio async repeat "a.mp3" {\n  finish {\n  }\n}', "TSV036", "finish"],
    ['playAudio async "a.mp3" {\n  at -1 s {\n  }\n}', "TSV036", "-1 s"],
    ['playAudio async "a.mp3" {\n  say "x"\n  at 1 s {\n  }\n}', "TSP035", "at"],
    ['playAudio(file: "a.mp3", loop: true)', "TSP035", "loop"],
    ['playAudio(file: "a.mp3", file: "b.mp3")', "TSP035", "file"],
    ['let yes = true\nplayAudio(file: "a.mp3", async: yes)', "TSP035", "yes"],
    ['playAudio("a.mp3")', "TSP035", '"a.mp3"'],
    ["playAudio(async: true)", "TSP035", "(async: true)"],
    ["hideImage()", "TSP035", "("],
    ['stopAudio "a.mp3"', "TSP035", '"a.mp3"'],
    ["stopAudio(music)", "TSP035", "(music)"],
    ["let stopAudio = 1", "TSV001", "stopAudio"],
    ['showImage("a.jpg")', "TSP035", "("],
    ["showImage 3", "TSV036", "3"],
    ['let m = playAudio async "a.mp3"\nm.loop = true', "TSV037", "loop"],
    ['let m = playAudio async "a.mp3"\nsay "${m.played}"', "TSV037", "played"],
    ['let m = playAudio async "a.mp3"\nm.rewind()', "TSV037", "rewind"],
    ['let m = playAudio async "a.mp3"\nm.stop(1)', "TSV037", "stop"],
    ['let m = playAudio async "a.mp3"\nm.volume = 1.5', "TSV037", "1.5"],
    // A value of another type is a type error of the store.
    ['let m = playAudio async "a.mp3"\nm.position = "start"', "TSV041", '"start"'],
    ['let m = playAudio async "a.mp3"\nm.remaining = 10', "TSV041", "10"],
    ['playAudio async "a.mp3" {\n  return 1\n}', "TSV033", "1"],
  ];
  for (const [source, code, offending, soleDiagnostic] of cases) {
    assertRejected(source, code, lastSpan(source, offending), soleDiagnostic);
  }
});

test("priorityInterrupt is a literal of the whole sound, which needs a block, and stands at no single cue", () => {
  const setting = "priorityInterrupt: true";
  const broken = "\n    priorityInterrupt:\n    true";
  for (const [source, code, offending] of [
    [`playAudio(file: "a.mp3", priorityInterrupt: 1 < 2) { exit }\nexit`, "TSP035", "1 < 2"],
    [
      `playAudio(file: "a.mp3", ${setting})\nexit`,
      "TSV069",
      `playAudio(file: "a.mp3", ${setting})`,
    ],
    [`playAudio "a.mp3" {\n  at 1 s, ${setting} { exit }\n}\nexit`, "TSP035", "priorityInterrupt"],
    [
      `playAudio "a.mp3" {\n  beforeEnd 1 s priorityInterrupt:\n    true { exit }\n}\nexit`,
      "TSP035",
      "priorityInterrupt",
    ],
    [`playAudio "a.mp3" {\n  finish,${broken} { exit }\n}\nexit`, "TSP035", "priorityInterrupt"],
  ] as const)
    assertRejected(source, code, lastSpan(source, offending), true);
});

test("cue detection needs a complete position and block; indexed and called uses stay ordinary", () => {
  plan(["let at = [0]", 'playAudio async "a.mp3" {', "  at[0] = 1", "}", "exit"].join("\n"));
  const cueWithoutBlock = 'playAudio async "a.mp3" {\n  at 1 s\n}';
  assertRejected(cueWithoutBlock, "TSP001", lastSpan(cueWithoutBlock, "at"));
  plan(
    [
      "function at(x) {",
      "}",
      "let beforeEnd = [0, 1]",
      'playAudio async "a" {',
      "  at (1)",
      "  beforeEnd [1] = 2",
      "}",
      "exit",
    ].join("\n"),
  );
});

test("cue positions may start with an object literal and continue like other expressions", () => {
  const offsets = (source: string): string[] =>
    plan(source)
      .instructions.filter(
        (instruction): instruction is PlayMediaInstruction => instruction.kind === "playMedia",
      )
      .flatMap((instruction) => instruction.cues.map((cue) => cue.kind));
  const firstError = (source: string) => {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    const diagnostic = result.diagnostics[0];
    return (
      diagnostic && [diagnostic.code, diagnostic.span.start.offset, diagnostic.span.end.offset]
    );
  };
  assert.deepEqual(offsets('playAudio "a" {\n  at { point: 1 s }.point { }\n}\nexit'), ["at"]);
  assert.deepEqual(
    offsets('playAudio "a" {\n  at 1 s +\n\n    2 s { }\n  beforeEnd (\n    1 s\n  ) { }\n}\nexit'),
    ["at", "beforeEnd"],
  );
  // The leading `{` is an object literal, not a cue block: the line stays an ordinary statement.
  const objectWithoutBlock = 'playAudio "a" {\n  at { say "x" }\n}';
  const atOffset = objectWithoutBlock.indexOf("at {");
  assert.deepEqual(firstError(objectWithoutBlock), ["TSP001", atOffset, atOffset + "at".length]);
  assert.deepEqual(
    offsets('playAudio "a" {\n  at (askNumber """${\n    1\n  }""") * 1 s { }\n}\nexit'),
    ["at"],
  );
  assert.deepEqual(
    offsets(
      'playAudio "a" {\n  beforeEnd askChoice 1 s,\n\n    2 s { }\n  at askChoice 3 s { }\n}\nexit',
    ),
    ["beforeEnd", "at"],
  );
  // Only a cue position ends a choice option at `{`.
  const choiceBeforeBrace = 'let x = askChoice 1: "One" {\n}';
  const choiceBrace = choiceBeforeBrace.indexOf("{");
  assert.deepEqual(firstError(choiceBeforeBrace), ["TSP031", choiceBrace, choiceBrace + 1]);
  // A block inside a cue position parses like any other block.
  const blockInPosition =
    'function point(x) {\n  return 1 s\n}\nplayAudio "a" {\n  at point(timer async 1 s {\n    let n = askChoice 1: "Once", 2: "Twice" { }\n  }) { }\n}';
  const innerBrace = blockInPosition.indexOf("{ }");
  assert.deepEqual(firstError(blockInPosition), ["TSP031", innerBrace, innerBrace + 1]);
});

test("media parse errors recover at the end of the line and keep enclosing blocks", () => {
  const source = 'if true { hideImage() }\nsay "next"\nshowImage("a.jpg")\nsay "last"';
  const result = compileSource(source);
  const text = (span: SourceSpan) => source.slice(span.start.offset, span.end.offset);
  assert.equal(result.plan, null);
  const openingParenthesisOffset = (call: string) => source.indexOf(`${call}(`) + call.length;
  assert.deepEqual(
    result.diagnostics.map(({ code, span }) => [code, span.start.offset, span.end.offset]),
    ["hideImage", "showImage"].map((call) => [
      "TSP035",
      openingParenthesisOffset(call),
      openingParenthesisOffset(call) + 1,
    ]),
  );
  assert.deepEqual(
    result.program.statements.map((statement) => [
      statement.kind,
      text(statement.span),
      statement.kind === "sayStatement" ? text(statement.value.span) : null,
    ]),
    [
      ["ifStatement", "if true { hideImage() }", null],
      ["sayStatement", 'say "next"', '"next"'],
      ["sayStatement", 'say "last"', '"last"'],
    ],
  );
  // stopAudio names the fix: one sound stops through its handle.
  const stopOne = compileSource('let m = playAudio async "a.mp3"\nstopAudio m\nexit');
  assert.equal(
    stopOne.diagnostics[0]?.message,
    "stopAudio takes no arguments. To stop one sound, keep its handle and call stop() on it.",
  );
  const inBlock = compileSource('if true { stopAudio { a: 1 } }\nsay "next"\nexit');
  assert.deepEqual(
    inBlock.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSP035"],
  );
  assert.deepEqual(
    inBlock.program.statements.map((statement) => statement.kind),
    ["ifStatement", "sayStatement", "exitStatement"],
  );
  const trailingComma = 'playAudio(file: "a.mp3",)';
  const missingArgument = trailingComma.indexOf(")");
  assertRejected(trailingComma, "TSP012", [missingArgument, missingArgument]);
});

test("media playback in a function parameter default compiles or fails inside the default", () => {
  // Rejecting media in a parameter default (TSV032) is a provisional implementation restriction, not TeaseScript
  // semantics. The default must give a valid plan or diagnostics located in it, never an internal compiler failure.
  const source = 'function f(m = playAudio async "a.mp3") {\n  m.stop()\n}';
  const result = compileSource(source);
  if (result.plan !== null) {
    assert.equal(validateInstructionPlan(result.plan).valid, true);
    return;
  }
  const [start, end] = lastSpan(source, 'playAudio async "a.mp3"');
  assert.notEqual(result.diagnostics.length, 0);
  for (const diagnostic of result.diagnostics) {
    assert.match(diagnostic.code, /^TS[LPV]\d{3}$/u);
    assert.ok(
      diagnostic.span.start.offset >= start && diagnostic.span.end.offset <= end,
      `${diagnostic.code} lies outside the default`,
    );
  }
});

test("deeply nested media operands compile without native recursion", () => {
  const depth = 2_500;
  const source = [
    "function name(value) {",
    '  return "a.mp3"',
    "}",
    `let m = ${"playAudio async name(".repeat(depth)}"a.mp3"${")".repeat(depth)}`,
    "exit",
  ].join("\n");
  const result = compileSource(source);
  assert.deepEqual(result.diagnostics, []);
  assert.notEqual(result.plan, null);
});

test("nested cue positions compile without exponential reparsing", () => {
  // Regression input: reparsing every cue position grows exponentially with this nesting depth.
  let play = 'playAudio async "a"';
  for (let level = 0; level < 40; level += 1) {
    play = `playAudio async "a" { at point(${play}) { } }`;
  }
  const result = compileSource(`function point(x) {\n  return 1 s\n}\nlet m = ${play}\nexit`);
  assert.deepEqual(result.diagnostics, []);
  assert.notEqual(result.plan, null);
});

test("statically evident invalid media values are compile errors", () => {
  const cases: readonly (readonly [string, string, string])[] = [
    ["playAudio 3", "TSV036", "3"],
    ["showImage -1", "TSV036", "-1"],
    ['playAudio(file: "a", endAt: 0 s)', "TSV036", "0 s"],
    ['let m = playAudio async "a"\nm.position += "x"', "TSV041", '"x"'],
    ['let m = playAudio async "a"\nm.remaining -= true', "TSV041", "true"],
    ['let m = playAudio async "a"\nm.position += 3', "TSV041", "3"],
    ['let m = playAudio async "a"\nm.volume += 1 s', "TSV041", "1 s"],
    ['playAudio(file: "a", repeat: 9007199254740992 times)', "TSV036", "9007199254740992"],
  ];
  for (const [source, code, offending] of cases) {
    assertRejected(source, code, lastSpan(source, offending));
  }
  plan('let m = playAudio async "a"\nm.volume += 0.5\nm.volume -= 2\nexit');
});

function mutablePlan(compiled: InstructionPlan): { instructions: Record<string, unknown>[] } {
  // EVIDENCE: JSON serialization preserves the compiled plan's plain-data shape; callers apply documented invalid mutations.
  return JSON.parse(JSON.stringify(compiled)) as { instructions: Record<string, unknown>[] };
}

test("plan validation rejects a finish on indefinite media", () => {
  const repeating = plan('playAudio async repeat "a" {\n  at 1 s {\n  }\n}\nexit');
  const play = repeating.instructions.find(
    (instruction): instruction is PlayMediaInstruction => instruction.kind === "playMedia",
  )!;
  const withFinish = mutablePlan(repeating);
  withFinish.instructions[repeating.instructions.indexOf(play)]!.finishFunctionId =
    play.cues[0]!.functionId;
  assert.equal(validateInstructionPlan(withFinish).valid, false);
});
