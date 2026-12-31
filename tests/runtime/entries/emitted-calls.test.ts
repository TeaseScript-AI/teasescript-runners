import assert from "node:assert/strict";
import test from "node:test";
import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validatedPlanSha256 } from "../../../src/plan/plan-hash.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { emittedEntries, missingEntries } from "../../helpers/generated-play/emitted-calls.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";

// The names generated code reads from `rt` against the library's entries. The expected plays' loader (`loadPlay` in
// `tests/helpers/expected-play/trace.ts`) checks every module it loads this way, its unreached code too; these programs
// show the check on modules the stage writes, whichever side lacks a name.

/** The entries of one library of a session of generated code by name, over a fresh session of `exit`. */
function library(): Map<string, unknown> {
  const plan = compileValidPlan("exit");
  let entries = new Map<string, unknown>();
  const table = new ProgramTable(plan, validatedPlanSha256(plan)).table(planAnalyses(plan));
  const build = loadBuild<GeneratedLibrary>(table, (rt) => {
    entries = new Map(Object.entries(rt));
    return { files: [], functions: {} };
  });
  createFreshGeneratedSession(build, { seed: 7 });
  return entries;
}

/** The plan of `source`, which compiles without an error; a warning, such as a type test's that is always true, stays. */
function compiled(source: string): InstructionPlan {
  const { plan, diagnostics } = compileProject([{ path: "main.tease", source }]);
  assert.ok(
    plan !== null && !diagnostics.some((diagnostic) => diagnostic.severity === "error"),
    source,
  );
  return plan;
}

/** Sample programs the stage admits, which between them reach many of the expression forms it writes a call for. */
const PROGRAMS: readonly string[] = [
  "say [1, 2] + [3], instant",
  'say -(1 + 2) == +3, instant\nsay not false, instant\nsay "a${1}b${[1][0]}", instant',
  'say set[1, 2], instant\nsay { a: 1 }.a, instant\nsay dict{ k: 1, ["j" + "k"]: 2 }, instant',
  "say (1 + 1) s, instant\nsay (2) calendar days, instant\nsay (1 + 44) deg, instant",
  "say 2 s, instant\nsay 1 calendar month, instant\nsay /a+/i, instant",
  "say 1..(2 + 1), instant\nsay 1 is integer, instant",
  "enum E { a { n: 1 + 2 } }\nsay E.a.n, instant",
].map((source) => `${source}\nexit`);

test("each name the stage's module for a listed program reads from rt is the library's", () => {
  const entries = library();
  for (const source of PROGRAMS)
    assert.deepEqual(
      missingEntries(generateJavaScript(compiled(source)).module, entries),
      [],
      source,
    );
  // A name the stage builds from the expression's kind is read in the text like any other.
  const names = emittedEntries(generateJavaScript(compiled(PROGRAMS[2]!)).module);
  for (const name of ["set", "object", "dict", "say", "exit"]) assert.ok(names.has(name), name);
});

test("a library without an entry the module reads fails the check, naming the entry", () => {
  const source = PROGRAMS[2]!;
  const { module } = generateJavaScript(compiled(source));
  const entries = library();
  const without = (...names: string[]) =>
    new Map([...entries].filter(([name]) => !names.includes(name)));
  assert.deepEqual(missingEntries(module, without("say", "set")), ["rt.say", "rt.set"], source);
  assert.deepEqual(missingEntries(module, without("say").set("say", null)), ["rt.say()"]);
});

test("a name in a string, comment, regex or other identifier is no read, a compared rt.EXIT needs no function, and rt used otherwise is refused", async () => {
  const source = 'say "rt.bogus(1) // rt.other", instant\nexit';
  const plan = compileValidPlan(source);
  const program = generateJavaScript(plan);
  assert.ok(program.module.includes("rt.bogus(1)"));
  // The load checks the names the text reads against the library as the session calls the program function: the
  // string's `rt.bogus` is none.
  createFreshGeneratedSession(await loadPlay(plan, program), { seed: 7 });
  const entries = library();
  assert.deepEqual(missingEntries("if (r === rt.EXIT) return rt.EXIT;", entries), []);
  assert.deepEqual(missingEntries("rt.EXIT();", entries), ["rt.EXIT()"]);
  assert.deepEqual(
    missingEntries(
      "/* rt.a( */ 'rt.b(' + `rt.c(` + xrt.d(1) + K.rt.e(1) + K. rt.f(1) + /rt.g\\(/",
      entries,
    ),
    [],
  );
  // A name is the whole identifier, escapes resolved, wherever the syntax puts it; a call through parentheses or `?.` is
  // a call.
  for (const [code, missing] of [
    ["`${rt.notAnEntry()}`", "rt.notAnEntry"],
    ["if (false) \\u0072t.notAnEntry()", "rt.notAnEntry"],
    ["rt.say\\u0042ogus()", "rt.sayBogus"],
    ["rt.sayΩ()", "rt.sayΩ"],
    ["const a = /[/*]/; rt.notAnEntry()", "rt.notAnEntry"],
    ["const a = /[//]/; rt.notAnEntry()", "rt.notAnEntry"],
    ["(rt.EXIT)()", "rt.EXIT()"],
    ["rt.EXIT?.()", "rt.EXIT()"],
    ["rt.toString()", "rt.toString"],
    ["r === rt.constructor", "rt.constructor"],
  ] as const)
    assert.deepEqual(missingEntries(code, entries), [missing], code);
  for (const use of [
    "rt[name](K[0], 0)",
    "const { say } = rt;",
    "const r = rt;",
    "rt?.say(K[0], 0)",
    "f({ rt });",
    "function inner(rt) { return rt.say; }",
    "export default function program(rt) { return 0; }\nfunction program(rt) {}",
    // Only what `rt.fixedValues` is given takes a library of its own.
    "rt.say((rt) => rt.exit());",
    // An entry not called is only compared or returned: anything else could invoke or change it unseen.
    "new rt.EXIT();",
    "new (rt.EXIT)();",
    "rt.EXIT``;",
    "(0, rt.EXIT)();",
    "delete rt.exit;",
    "rt.exit = 1;",
    "rt.exit++;",
    "f(rt.EXIT);",
    "const e = rt.EXIT;",
  ])
    assert.throws(() => emittedEntries(use), /uses rt other than as rt\.<name>/u, use);
});
