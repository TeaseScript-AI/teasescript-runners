import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource, type CompileOptions } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const NO_WAY_OUT =
  "If this loop starts, it has no way to stop. Add a condition with `break` to leave the loop, or use `exit` to finish the session.";

/** A start that can end the session, so the loop after it is the only thing to report. */
const QUIT = 'let answer = askChoice "Play", "Quit"\nif answer == "Quit" { exit }\n';

/** Each diagnostic as `line severity code`, and whether the source compiled to a plan. */
function report(
  source: string,
  options?: CompileOptions,
): { diagnostics: string[]; plan: boolean } {
  return reportOf(compileSource(source, options));
}

function reportOf(result: ReturnType<typeof compileSource>): {
  diagnostics: string[];
  plan: boolean;
} {
  return {
    diagnostics: result.diagnostics.map(
      (diagnostic) => `${diagnostic.span.start.line + 1} ${diagnostic.severity} ${diagnostic.code}`,
    ),
    plan: result.plan !== null,
  };
}

/** Each diagnostic of a project as `path:line code`. */
function projectReport(files: Readonly<Record<string, string>>): string[] {
  return compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
  ).diagnostics.map(
    (diagnostic) => `${diagnostic.path}:${diagnostic.span.start.line + 1} ${diagnostic.code}`,
  );
}

test("a while true or label loop with no way out is a warning, which does not prevent a plan", () => {
  const whileTrue = compileSource("while true { wait 1 s }\nexit");
  const [warning] = whileTrue.diagnostics;
  assert.deepEqual(
    [warning?.severity, warning?.code, warning?.message],
    ["warning", "TSV058", NO_WAY_OUT],
  );
  // The exit after the loop never runs, which is the separate ending error.
  assert.deepEqual(reportOf(whileTrue).diagnostics, ["1 warning TSV058", "2 error TSV053"]);
  assert.deepEqual(report('label again\nsay "Again", instant\nwait 1 s\ngoto again').diagnostics, [
    "4 warning TSV058",
    "4 error TSV053",
  ]);
  // On a path that otherwise ends, the warning on `while true` or the `goto` back is all there is.
  const parenthesized = "while (true) {\n    wait 1 s\n}";
  for (const [loop, line] of [
    ["while true { wait 1 s }", 3],
    [parenthesized, 3],
    ['label again\nsay "Again", instant\nwait 1 s\ngoto again', 6],
    // Asking, showing, and engine functions that only compute a value are no way out.
    ['while true {\n    let mood = askChoice "Good", "Bad"\n    say mood\n}', 3],
    ['while true {\n    let image = askImage("Show me")\n}', 3],
    ["while true {\n    let photo = takePhoto()\n}", 3],
    ['while true {\n    say "You rolled ${randomInteger(1..6)}", instant\n    wait 1 s\n}', 3],
    // Nor is a built-in method of a value.
    ["while true {\n    say answer.trim(), instant\n    wait 1 s\n}", 3],
    // A timer block without a way out does not end the loop.
    ['timer async 5 s { say "Hurry" }\nwhile true { wait 1 s }', 4],
    ["function idle {\n    while true { wait 1 s }\n}\nidle()\nexit", 4],
  ] as const) {
    const result = compileSource(QUIT + loop);
    assert.deepEqual(reportOf(result), { diagnostics: [`${line} warning TSV058`], plan: true });
    if (loop !== parenthesized) continue;
    // The warning marks the loop's first line, `while (true)`.
    const span = result.diagnostics[0]!.span;
    assert.deepEqual([span.start.column, span.end.line, span.end.column], [0, 2, 12]);
  }
  // A loop that never runs is not reported, as one after a loop that never ends, or the `goto` back after it.
  assert.deepEqual(
    report(QUIT + "label again\nwhile true { wait 1 s }\nwhile true { wait 2 s }\ngoto again")
      .diagnostics,
    ["4 warning TSV058"],
  );
});

test("a way out anywhere in the loop that can run, also nested, silences the warning", () => {
  for (const [source, options] of [
    [
      'while true {\n    let answer = askChoice "Continue", "Stop"\n    if answer == "Stop" { break }\n}\nexit',
      {},
    ],
    [
      'while true {\n    let answer = askChoice "Continue", "Stop"\n    if answer == "Stop" { goto done }\n    wait 1 s\n}\nlabel done\nexit',
      {},
    ],
    [
      'label again\nsay "Again"\nlet answer = askChoice "Again", "Stop"\nif answer == "Stop" { exit }\nwait 1 s\ngoto again',
      {},
    ],
    [
      `${QUIT}while true {\n    for n in 1..3 {\n        switch n {\n            case 2 { if answer == "Play" { exit } }\n        }\n    }\n}`,
      {},
    ],
    ["function wander {\n    while true { return }\n}\nwander()\nexit", {}],
    // A call of an author, host, or library function may end the session.
    [`function rest { wait 1 s }\n${QUIT}while true { rest() }`, {}],
    // Also one with a built-in method's name, or in such a method's arguments.
    [`function trim(text) { exit }\n${QUIT}while true { trim(answer) }`, {}],
    [`function pick { return "b" }\n${QUIT}while true { say answer.replace("a", pick()) }`, {}],
    [`${QUIT}while true { vibrate() }`, { builtins: ["vibrate"] }],
    [`${QUIT}while true { say escapeMarkup(answer) }`, {}],
    // Recursion is not one of the loops checked.
    ["function spin { spin() }\nspin()\nexit", {}],
  ] as const)
    assert.deepEqual(report(source, options), { diagnostics: [], plan: true }, source);
  assert.deepEqual(
    projectReport({
      "main.tease": `${QUIT}while true { call "chapter.tease" }`,
      "chapter.tease": "wait 1 s\nend",
    }),
    [],
  );
  // An end, in a file that a call waits for.
  assert.deepEqual(
    projectReport({
      "main.tease": 'call "game.tease"\nexit',
      "game.tease": `${QUIT}while true {\n    if answer == "Play" { end }\n}`,
    }),
    [],
  );
});

test("a way out that cannot run is no way out (owner decision, 2026-10-16)", () => {
  // In a branch that no literal lets run: the branch itself is reported once.
  assert.deepEqual(report(`${QUIT}while true {\n    if false { break }\n    wait 1 s\n}`), {
    diagnostics: ["3 warning TSV058", "4 warning TSV065"],
    plan: true,
  });
  // After a statement that never continues, or in the right side of an `and` that never runs.
  assert.deepEqual(
    report(`${QUIT}while true {\n    wait 1 s\n    continue\n    break\n}`).diagnostics,
    ["3 warning TSV058", "6 warning TSV065"],
  );
  assert.deepEqual(
    report(
      `function ready: boolean { return true }\n${QUIT}while true {\n    let done = false and ready()\n}`,
    ).diagnostics,
    ["4 warning TSV058"],
  );
  // A block whose creation cannot run, or one in a function that nothing calls, does not silence the warning.
  for (const [block, diagnostics] of [
    ["if false {\n    timer async 2 s { exit }\n}", ["2 warning TSV065", "6 warning TSV058"]],
    ["function limit {\n    timer async 2 s { exit }\n}", ["6 warning TSV058"]],
  ] as const)
    assert.deepEqual(
      report(`${block}\n${QUIT}while true { wait 1 s }`).diagnostics,
      diagnostics,
      block,
    );
});

test("a way out behind a null check that the declaration settles is no way out", () => {
  assert.deepEqual(
    report(
      `let name: string? = "Ann"\n${QUIT}while true {\n    if name == null { break }\n    wait 1 s\n}`,
    ),
    { diagnostics: ["5 warning TSV046", "4 warning TSV058"], plan: true },
  );
});

test("a label loop is an unconditional top-level goto back to an earlier label", () => {
  for (const source of [
    `${QUIT}label again\nsay "Again"\nif answer == "Play" { goto again }\nexit`,
    `${QUIT}label again\nsay "Again"\nrepeat 2 { goto again }`,
    `${QUIT}goto later\nlabel later\nwait 1 s\nexit`,
  ])
    assert.deepEqual(report(source), { diagnostics: [], plan: true }, source);
});

test("a timer or media block with a way out silences the warning in every file of the project", () => {
  for (const block of [
    "timer async 2 s { exit }",
    'playAudio async "song.mp3" {\n    finish { exit }\n}',
    "function stop { exit }\ntimer async 2 s { stop() }",
  ])
    assert.deepEqual(
      report(`${block}\n${QUIT}while true { wait 1 s }`),
      { diagnostics: [], plan: true },
      block,
    );
  const closed = {
    "main.tease": `${QUIT}call "chapter.tease"\nwhile true { wait 1 s }`,
    "chapter.tease": "label again\nwait 1 s\ngoto again",
  };
  assert.deepEqual(
    projectReport({
      ...closed,
      "timers.tease": 'function hurry {\n    timer async 5 s { say "Hurry" }\n}',
    }),
    ["main.tease:4 TSV058", "chapter.tease:3 TSV058"],
  );
  assert.deepEqual(
    projectReport({
      ...closed,
      "timers.tease": "function limit {\n    timer async 5 s { exit }\n}\nlimit()\nend",
    }),
    // Any block of the project counts (V30 §30), also of a file that nothing starts.
    ["timers.tease:4 TSV065"],
  );
});
