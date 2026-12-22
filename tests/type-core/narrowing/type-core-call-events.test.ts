// A call between a test and a use drops the check only where it may run a store of the tested path (V30 §13, #6444,
// r4-523): on the type checker's route, in every held mode, with V30's answer and its run.

import assert from "node:assert/strict";
import test from "node:test";

import { answers, sitedIn } from "../../helpers/type-core/one-answer.js";
import { answered } from "../../helpers/type-core/type-core-candidate-asks-setup.js";

/** `f` tests `subject`, runs `other`, then uses it; the top level calls `f`, clears the subject, calls `f` again. */
function guarded(options: {
  readonly functions: string;
  readonly use: "switch" | "plus";
  readonly subject?: string;
  readonly head?: string;
  readonly clear?: string;
}): string {
  const subject = options.subject ?? "g";
  const use =
    options.use === "switch"
      ? `  switch ${subject} {\n    case is integer { return 1 }\n  }`
      : `  return ${subject} + 1`;
  return [
    options.head ?? "global g: integer? = 5",
    options.functions,
    "function f: integer {",
    `  if ${subject} == null { return 0 }`,
    "  other()",
    use,
    "}",
    "say f()",
    options.clear ?? "g = null",
    "say f()",
    "exit",
  ].join("\n");
}

const kept = (source: string, said: string): void =>
  answers(source, { plan: true, diagnostics: [] }, (plan) =>
    assertRun(plan, `halted - after 0 [${said}]`),
  );

function assertRun(plan: Parameters<typeof answered>[0], run: string): void {
  assert.equal(answered(plan, null), run);
}

test("a call that runs no store of the guarded global keeps its check: the switch takes every value (#6444)", () => {
  kept(guarded({ functions: 'function other {\n  say "hi"\n}', use: "switch" }), "hi | 1 | 0");
  kept(guarded({ functions: 'function other {\n  say "hi"\n}', use: "plus" }), "hi | 6 | 0");
  kept(
    guarded({
      head: "global g: integer? = 5\nglobal h = 0",
      functions: 'function other {\n  say "hi"\n  h = 3\n}',
      use: "switch",
    }),
    "hi | 1 | 0",
  );
});

test("a top-level local and a property keep their check across a call that runs none of their stores", () => {
  const other = 'function other {\n  say "hi"\n}';
  kept(
    guarded({
      head: "let n: integer? = 5",
      subject: "n",
      functions: `${other}\nfunction clear {\n  n = null\n}`,
      clear: "clear()",
      use: "switch",
    }),
    "hi | 1 | 0",
  );
  kept(
    guarded({
      head: "global box = { n: 5 }",
      subject: "box.n",
      functions: `${other}\nfunction clear {\n  box.n = null\n}`,
      clear: "clear()",
      use: "switch",
    }),
    "hi | 1 | 0",
  );
});

test("a call that may store null into the global, itself or through another call, keeps the warning and the check", () => {
  // (`other` is called a second time, so its code is not reached through `f`'s call alone)
  const maybe = "if g == 99 {\n    g = null\n  }";
  for (const functions of [
    `function other {\n  say "hi"\n  ${maybe}\n}`,
    `function other {\n  say "hi"\n  inner()\n}\nfunction inner {\n  ${maybe}\n}`,
  ]) {
    const source = guarded({ functions, use: "plus", clear: "g = null\nother()" });
    answers(
      source,
      { plan: true, diagnostics: sitedIn(source, "warning TSV043 return «g» + 1") },
      (plan) => assertRun(plan, "halted - after 0 [hi | 6 | hi | 0]"),
    );
  }
});

test("a call later in the condition drops the check only where it may store the global", () => {
  const wipe = "function wipe {\n  g = null\n  return true\n}";
  const quiet = 'function quiet {\n  say "q"\n  return true\n}';
  const source = (called: string): string =>
    [
      "global g: integer? = 5",
      wipe,
      quiet,
      `if g != null and ${called}() and g + 1 > 5 {`,
      '  say "big"',
      "}",
      "wipe()",
      "exit",
    ].join("\n");
  answers(source("quiet"), { plan: true, diagnostics: [] }, (plan) =>
    assertRun(plan, "halted - after 0 [q | big]"),
  );
  const dropped = source("wipe");
  answers(dropped, { plan: true, diagnostics: sitedIn(dropped, "warning TSV043 and «g» + 1 > 5") });
});

test("a scoreboard of 1,200 awards with one reset of every score plans as its 12-round control does (#6444's look)", () => {
  for (const rounds of [12, 1200]) {
    const each = (line: (index: number) => string): string =>
      Array.from({ length: rounds }, (_, index) => line(index)).join("\n");
    const source = [
      "global clearBoard = false",
      each((index) => `global score${index}: integer? = null`),
      each((index) => `function award${index} { score${index} = 1 }`),
      "function nextRound {\n  if clearBoard {",
      each((index) => `    score${index} = null`),
      "  }\n}",
      "let tally = 0",
      each(
        (index) =>
          `award${index}()\nif score${index} != null { tally += score${index} }\nnextRound()`,
      ),
      "clearBoard = true\nnextRound()\nsay tally\nexit",
    ].join("\n");
    answers(source, { plan: true, diagnostics: [] }, (plan) =>
      assertRun(plan, `halted - after 0 [${rounds}]`),
    );
  }
});
