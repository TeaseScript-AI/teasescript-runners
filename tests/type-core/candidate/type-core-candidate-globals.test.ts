// The candidate route's globals (#3964, #4156): a `global` statement and its start value, and its name in any file,
// against the answers V30 §12 ("Global variables"), V30 §13 and ADR 0022 §6 give, stated in each row, in the four held
// modes; each mode's compile carries each checked store (`typeChecks`) of the public compile and runs as it does over
// the host values.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { startValueMessage } from "../../../src/start-value-rules.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { checkedResult } from "../../../src/type-inference/core/check-result/check-result.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { DOMAIN } from "../../helpers/type-core/row-guard-records.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import {
  everyStopResumed,
  saidTexts,
  unstartedResumed,
} from "../../helpers/type-core/emitted-build.js";
import type { GeneratedEvent } from "../../../src/runtime/chain/session.js";
import {
  OPTIONS,
  runWith,
  typeChecks,
  typeText,
} from "../../helpers/type-core/type-core-candidate-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

type Files = readonly { readonly path: string; readonly source: string }[];

/**
 * A row: its label, its project (files after `main.tease` each start with a line `#file PATH`), the route's answer, and
 * today's where it differs. An answer is `plan`, then `, checked at «…»` for each store whose value the plan checks; or
 * the compile errors, `error at «…»` (V30 §12's start-value error with its code and sentence, `TSV055 "…" at «…»`); or
 * `refused "…" at «…»`; a site names its file when the project has several.
 */
type Row = readonly [label: string, text: string, answer: string, today?: string];

function projectOf(text: string): Files {
  return text.split("\n#file ").map((part, index) => {
    const [path, body] =
      index === 0
        ? ["main.tease", part]
        : [part.slice(0, part.indexOf("\n")), part.slice(part.indexOf("\n") + 1)];
    return {
      path,
      source: /(^|\n)(exit|goto [^\n]*)$/.test(body) ? `${body}\n` : `${body}\nexit\n`,
    };
  });
}

function siteOf(files: Files, path: string, start: number, end: number): string {
  const text = files.find((file) => file.path === path)!.source.slice(start, end);
  return `«${text}»${files.length > 1 ? ` in ${path}` : ""}`;
}

const checked = (files: Files, plan: InstructionPlan) =>
  typeChecks(plan).map(({ file, so, eo }) => `, checked at ${siteOf(files, file, so, eo)}`);

/** A compile's answer as a row states it, with its plan. */
function answerOf(files: Files, compile: () => ReturnType<typeof compileProject>) {
  try {
    const { plan, diagnostics } = compile();
    const errors = diagnostics.flatMap((diagnostic) =>
      diagnostic.severity === "error"
        ? [
            `${diagnostic.code === "TSV055" ? `TSV055 "${diagnostic.message}"` : "error"} at ${siteOf(files, diagnostic.path, diagnostic.span.start.offset, diagnostic.span.end.offset)}`,
          ]
        : [],
    );
    return {
      plan,
      answer: plan === null ? errors.join("; ") : ["plan", ...checked(files, plan)].join(""),
    };
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    const site = siteOf(files, error.path, error.site.start, error.site.end);
    return { plan: null, answer: `refused "${error.what}" at ${site}` };
  }
}

/** A plan's checked stores as a multiset of `file so:eo type`. */
const checksIn = (plan: InstructionPlan) =>
  typeChecks(plan).map(({ file, so, eo, type }) => `${file} ${so}:${eo} ${typeText(type)}`);

/** Asserts each row; gives each row's route plan in the first mode, by label. */
function assertRows(rows: readonly Row[]): Map<string, InstructionPlan | null> {
  const plans = new Map<string, InstructionPlan | null>();
  for (const [label, text, answer, todays = answer] of rows) {
    const files = projectOf(text);
    const today = answerOf(files, () => compileProject(files, OPTIONS));
    assert.equal(today.answer, todays, `${label}: today`);
    for (const mode of HELD_MODES) {
      const where = `${label} [${mode.name}]`;
      const route = answerOf(files, () =>
        mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND)),
      );
      assert.equal(route.answer, answer, where);
      if (!plans.has(label)) plans.set(label, route.plan);
      if (route.plan === null || today.plan === null) continue;
      const carried = checksIn(route.plan);
      for (const check of checksIn(today.plan)) {
        const at = carried.indexOf(check);
        assert.ok(at >= 0, `${where}: today's check ${check}`);
        carried.splice(at, 1);
      }
      // (a project that reads no host value runs alike with each)
      for (const hostValue of text.includes("hostValue") ? DOMAIN : DOMAIN.slice(0, 1))
        assert.deepEqual(
          runWith(route.plan, hostValue),
          runWith(today.plan, hostValue),
          `${where} with ${JSON.stringify(hostValue)}`,
        );
    }
  }
  return plans;
}

test("a global of each start value form written of literals plans as today's, read in another file", () => {
  const read = (declaration: string, use: string) =>
    `${declaration}\ngoto "b.tease"\n#file b.tease\n${use}`;
  assertRows([
    ["a number", read("global g = 1.5", 'say "${g + 1}"'), "plan"],
    ["a boolean", read("global g = true", 'if g {\n  say "y"\n}'), "plan"],
    ["a text", read('global g = "a"', 'say "${g}"'), "plan"],
    [
      "null, a later store deciding",
      read("global g = null", 'g = "x"\nif g != null {\n  say g\n}'),
      "plan",
    ],
    ["a parenthesized integer", read("global g = (1)", "let k: integer = g"), "plan"],
    ["a list", read('global g = ["a"]', "say g[0]"), "plan"],
    [
      "an empty list, a later store deciding",
      read("global g = []", 'g = [1]\nsay "${g[0] + 1}"'),
      "plan",
    ],
    ["a dict", read("global g = dict{ a: 1 }", 'say "${g["a"] + 1}"'), "plan"],
    ["an object", read("global g = { n: 1 }", 'say "${g.n + 1}"'), "plan"],
    ["a written type it fits", read("global g: string? = null", 'g = "x"'), "plan"],
    ["a written type it does not fit", 'global g: integer = "s"', 'error at «"s"»'],
    // (a global is declared at the session's start wherever its statement stands)
    [
      "declared in a block",
      'say "${g + 1}"\n#file b.tease\nif hostValue == 1 {\n  global g = 0\n}',
      "plan",
    ],
    ["declared in a function", 'function f {\n  global g = 0\n}\nsay "${g + 1}"', "plan"],
  ]);
});

// (the syntax table's conditions hold a source for each of the row's conditions, in one file)
test("a global the screen refuses is refused at its file in any order of the files", () => {
  const files = projectOf('say "a"\n#file b.tease\nglobal g: integer | string = 1');
  for (const order of [files, [...files].reverse()])
    assert.throws(
      () => compileProjectWithBackend(order, OPTIONS, CORE_BACKEND),
      (error: unknown) =>
        error instanceof CandidateOutsideSlice &&
        error.path === "b.tease" &&
        error.site.start === "global g: ".length &&
        error.what === "this written type",
    );
});

test("a global's type is its start value's, or its first store's in source order across files", () => {
  assertRows([
    [
      "a store of another type in another file",
      'global g = 0\ngoto "b.tease"\n#file b.tease\ng = "s"',
      'error at «"s"» in b.tease',
    ],
    [
      "a store of another type in a global function of another file",
      'global g = 0\nuseIt()\n#file b.tease\nglobal function useIt {\n  g = "s"\n}',
      'error at «"s"» in b.tease',
    ],
    [
      "by path, not by run",
      'global g = null\ngoto "c.tease"\n#file b.tease\ng = "x"\n#file c.tease\ng = 1\ngoto "b.tease"',
      "error at «1» in c.tease",
    ],
    [
      "a later file's declaration decides a read before it",
      'let n: integer = g\n#file b.tease\nglobal g = "s"',
      "error at «g» in main.tease",
    ],
    [
      "a later file's start value decides before main's first store",
      'g = 1\n#file b.tease\nglobal g = "s"',
      "error at «1» in main.tease",
    ],
    [
      "a widening store before an integer use",
      "global g = 0\ng += 0.5\nlet k: integer = g",
      "error at «g»",
    ],
  ]);
});

test("main.tease starts with the start values, another file with what the stores before it left", () => {
  const plans = assertRows([
    ["main.tease", 'global g: string? = "s"\nlet t: string = g', "plan"],
    [
      "main.tease, the start value in another file",
      'let t: string = g\n#file b.tease\nglobal g: string? = "s"',
      "plan",
    ],
    // (V30 §13, Type tests and narrowing: a check holds where every route into the place establishes it, also in called
    // files)
    [
      "another file after a store",
      'global g: string? = "s"\ng = "x"\ngoto "b.tease"\n#file b.tease\nlet t: string = g\nsay t',
      "plan, checked at «let t: string = g» in b.tease",
    ],
    [
      "another file after a store of null",
      'global g: string? = "s"\ng = null\ngoto "b.tease"\n#file b.tease\nlet t: string = g',
      "error at «g» in b.tease",
    ],
  ]);
  assert.deepEqual(runWith(plans.get("another file after a store")!, 2), {
    status: "halted",
    failure: null,
    says: ["x"],
  });
});

test("each use of a global in a global function of another file is a let's", () => {
  const use = (declaration: string, body: string) =>
    `${declaration}\nuseIt()\n#file b.tease\nglobal function useIt {\n${body.replace(/^/gm, "  ")}\n}`;
  assertRows([
    ["a compound store", use("global g = 0", 'g += 1\nsay "${g}"'), "plan"],
    [
      "an element store of another type",
      use('global g = ["a"]', "g[0] = 1"),
      "error at «1» in b.tease",
    ],
    [
      "a property store of another type",
      use("global g = { n: 1 }", 'g.n = "s"'),
      'error at «"s"» in b.tease',
    ],
    ["a built-in's argument", use("global g = 2.5", 'say "${round(g)}"'), "plan"],
    [
      "a condition of an integer",
      use("global g = 1", 'if g {\n  say "y"\n}'),
      "error at «g» in b.tease",
    ],
    [
      "a repeat count of a number",
      use("global g = 1.5", 'repeat g {\n  say "r"\n}'),
      "error at «g» in b.tease",
    ],
    ["a list index", use("global g = 0", 'let xs = ["a"]\nsay xs[g]'), "plan"],
    ["a loop over it", use('global g = ["a"]', "for x in g {\n  say x\n}"), "plan"],
    [
      "a copy keeps its type",
      use("global g = 1", 'let c = g\nc = "s"'),
      'error at «"s"» in b.tease',
    ],
    [
      "a storage key",
      use('global k = "slot"', 'save 1 as k\nlet v = load(k, default: 0)\nsay "${v + 1}"'),
      "plan",
    ],
  ]);
});

test("outside data stored into a global keeps today's check, in its file and another (#3844)", () => {
  assertRows([
    [
      "a global function of another file",
      'global g = 0\nuseIt()\nsay "${g + 1}"\n#file b.tease\nglobal function useIt {\n  g = hostValue\n}',
      "plan, checked at «g = hostValue» in b.tease",
    ],
    [
      "a dict global's element in another file",
      'global d = dict{ a: 1 }\ngoto "b.tease"\n#file b.tease\nd["b"] = hostValue',
      'plan, checked at «d["b"] = hostValue» in b.tease',
    ],
    [
      "after a tested outside value decided it in another file",
      'global g = null\ngoto "b.tease"\n#file b.tease\nif hostValue is string {\n  g = hostValue\n}\ng = hostValue',
      // (the tested store is proved text; its check, as a `let`'s, runs the same)
      "plan, checked at «g = hostValue» in b.tease, checked at «g = hostValue» in b.tease",
    ],
  ]);
});

/** A load by a computed key: outside data of no type the compiler knows (ADR 0021 §6). */
const LOAD = 'load("op." + "key", default: 1)';

test("a start value of operators, earlier globals, loads and host values has its check on its declaration where one is owed; a list shown in ${…} and a random element of a list or set give V30's error, and a start value whose check leaves a part open is refused by name", () => {
  // (the compiler reports a refusal as its TSC014 error at the refused construct)
  // (V30 §12's error for a random selection in a start value: one sentence in both passes, `startValueMessage`)
  const selects = (
    name: string,
    use: "random" | "shownList",
    kind: "global" | "speaker" = "global",
  ) => `TSV055 "${startValueMessage({ kind, name }, { kind: use })}"`;
  assertRows([
    ["operators over literals", "global g: integer = 2 * 3 + 1", "plan"],
    ["a number into an integer", "global g: integer = 7 / 2", "error at «7 / 2»"],
    ["an earlier global's literal", "global a = 4\nglobal g: integer = a + 1", "plan"],
    [
      "outside data under a type that closes every part",
      `global g: integer = ${LOAD}`,
      `plan, checked at «global g: integer = ${LOAD}»`,
    ],
    [
      "outside data no check types, which may hold any part (#4156 step 4)",
      `global g = ${LOAD}`,
      `refused "a part check of a start value" at «${LOAD}»`,
      `error at «${LOAD}»`,
    ],
    [
      "a load whose default may be null",
      'global n: integer? = null\nglobal g: integer = load("score", default: n)',
      'plan, checked at «global g: integer = load("score", default: n)»',
    ],
    [
      "outside data in the start value of `default:`",
      `global g: integer = 0, default: ${LOAD}`,
      `plan, checked at «global g: integer = 0, default: ${LOAD}»`,
    ],
    [
      "a host value in the assignment of `default:`, which runs where it stands",
      "global g = hostValue, default: 0",
      "plan, checked at «global g = hostValue, default: 0»",
    ],
    [
      "a host value, directly, in a `load` default and in the `default:` start value, checked against the global's written type at the session's start (#5938)",
      'global h: integer = hostValue\nglobal a: integer = load("k", default: hostValue)\nglobal g: integer = 0, default: hostValue',
      'plan, checked at «global h: integer = hostValue», checked at «global a: integer = load("k", default: hostValue)», checked at «global g: integer = 0, default: hostValue»',
    ],
    [
      "a host value with no written type, which may hold any part (#4156 step 4)",
      "global g = hostValue",
      'refused "a part check of a start value" at «hostValue»',
      "error at «hostValue»",
    ],
    [
      "a list shown in ${…}, at any depth: V30 §12's error (#5939)",
      'global a = [1, 2]\nglobal g = ["${a}"]',
      `${selects("g", "shownList")} at «a»`,
    ],
    [
      "outside data shown in ${…}, warned and checked when the script runs",
      `global g = "\${${LOAD}}"`,
      "plan",
    ],
    [
      "a field named like a draw, shown in ${…}",
      'global settings = { group: { random: 7 } }\nglobal g = "${settings.group.random}"',
      "plan",
    ],
    ["an earlier global's number shown in ${…}", 'global a = 3\nglobal g = "n=${a}"', "plan"],
    [
      "a written type that leaves a part open below an element (#4156 step 4)",
      'global g: object[] = load("op." + "key", default: [])',
      'refused "a part check of a start value" at «load("op." + "key", default: [])»',
      'error at «load("op." + "key", default: [])»',
    ],
    [
      "a bare written list, whose elements no check reaches (#4156 step 4)",
      'global g: list = load("op." + "key", default: [])',
      'refused "a part check of a start value" at «load("op." + "key", default: [])»',
      'error at «load("op." + "key", default: [])»',
    ],
    [
      "an optional written type with an open member (#4156 step 4)",
      'global g: object? = load("op." + "key", default: null)',
      'refused "a part check of a start value" at «load("op." + "key", default: null)»',
      'error at «load("op." + "key", default: null)»',
    ],
    [
      "literals alone under a written type that leaves a part open, a part written later, as on main",
      "global g: object = { open: 1 }\ng.open = 2",
      "plan",
    ],
    [
      "a literal-key load under a written type that leaves a part open, nothing stored later (#4156 step 4)",
      'global g: object = load("probe.key", default: { known: 1 })',
      'refused "a part check of a start value" at «load("probe.key", default: { known: 1 })»',
      'error at «load("probe.key", default: { known: 1 })»',
    ],
    [
      "an object beyond literals with no outside data, a text shown in it (#4156 step 4)",
      'global g = { open: "${1}" }',
      'refused "a part check of a start value" at «{ open: "${1}" }»',
      'error at «{ open: "${1}" }»',
    ],
    [
      "a script reference, also within a part a join builds (the callee is no value of the slice)",
      'global g = [script("target.tease")] + [script("target.tease")]\n#file target.tease\nexit',
      "plan",
    ],
    [
      "outside data under a written type that closes its parts below an element",
      'global g: integer[] = load("op." + "key", default: [1])',
      'plan, checked at «global g: integer[] = load("op." + "key", default: [1])»',
    ],
    [
      "a join of collections under a written type, checked whole as its `let` twin (#2720: V30's error for a known number cell)",
      "global g: integer[] = [3] + [4.0]",
      "plan, checked at «global g: integer[] = [3] + [4.0]»",
    ],
    [
      "a random element of a list, also in an object whose type leaves a part open: V30 §12's error, not the part refusal (#5939)",
      "global a = [1, 2]\nglobal g = a.random\nglobal h = { x: a.random }",
      `${selects("g", "random")} at «a.random»; ${selects("h", "random")} at «a.random»`,
    ],
    [
      "an ordinary member read of a list keeps its answer (#5939)",
      "global a = [1, 2]\nglobal g: integer = a.length",
      "plan",
    ],
    [
      "a random element of a literal list or set, in parentheses or not, also in a speaker's property (#5939)",
      'global g: integer = ([2, 4]).random\nglobal h: integer = ((set[2, 4])).random\nspeaker guide { displayName: ["a", "b"].random }',
      `${selects("g", "random")} at «([2, 4]).random»; ${selects("h", "random")} at «((set[2, 4])).random»; ${selects("guide", "random", "speaker")} at «["a", "b"].random»`,
    ],
    [
      "a random element in a speaker's property (#5939)",
      'global names = ["a", "b"]\nspeaker guide { displayName: names.random }',
      `${selects("guide", "random", "speaker")} at «names.random»`,
    ],
    [
      "a random element beside another global's part refusal and a written type's error: V30 §12's error with the other, before the refusal (#5939)",
      'global g: integer = [1, 2].random\nglobal pending = hostValue\nglobal h: integer = "s"',
      `${selects("g", "random")} at «[1, 2].random»; error at «"s"»`,
    ],
    [
      "a random element beside an operator's proved error: both (#5939)",
      "global g: integer = [1, 2].random\nfunction f(n) {\n  let result = n + true\n}\nf(4)\nf(5)",
      `${selects("g", "random")} at «[1, 2].random»; error at «n + true»`,
    ],
    [
      "a list shown in a speaker's property beside a part refusal: V30 §12's error, before the refusal (#5939)",
      'speaker guide { mood: "${[1, 2]}" }\nglobal pending = hostValue',
      `${selects("guide", "shownList", "speaker")} at «[1, 2]»`,
    ],
    [
      "a random element of outside data, warned and checked when the script runs (#5939)",
      'global g: integer = (load("op." + "key", default: [1, 2])).random',
      'plan, checked at «global g: integer = (load("op." + "key", default: [1, 2])).random»',
    ],
    [
      "an object's own field named like a draw, which the analysis reads as unknown (#5346): no draw, no type a check gives (#4156 step 4)",
      "global g = { random: 7 }.random",
      'refused "a part check of a start value" at «{ random: 7 }.random»',
      "error at «{ random: 7 }.random»",
    ],
  ]);
  // (the site report's reader, `checkedResult` of `tools/analysis-sites.mjs`, carries V30 §12's error too)
  const request = coreRequest([
    { path: "main.tease", source: "global g: integer = [1, 2].random\nexit\n" },
  ]);
  assert.ok(request !== null);
  assert.deepEqual(
    checkedResult(analyseCore(request), request).diagnostics.map(
      ({ code, site }) => `${code}@${site.start}`,
    ),
    ["TSV055@20"],
  );
});

test("a start value's check runs at the session's start before the story, and its `default:` assignment's where it stands", () => {
  type Stored = NonNullable<Parameters<typeof runGlobals>[2]>;
  const wrong: Stored = [{ key: "op.key", value: "wrong" }];
  const rows: readonly (readonly [string, readonly (readonly [Stored, string])[]])[] = [
    [
      `global g: integer = ${LOAD}\nsay "\${g}"`,
      [
        [wrong, `failed TSR058 at «${LOAD}»; said none`],
        [[{ key: "op.key", value: 5 }], "halted; said 5"],
      ],
    ],
    [
      `say "\${g}"\nglobal g: integer = 0, default: ${LOAD}\nsay "\${g}"`,
      [
        [wrong, `failed TSR058 at «${LOAD}»; said none`],
        [[], "halted; said 1, 0"],
      ],
    ],
    [
      `say "\${g}"\nglobal g: integer = ${LOAD}, default: 7\nsay "\${g}"`,
      [
        [wrong, `failed TSR058 at «${LOAD}»; said 7`],
        [[], "halted; said 7, 1"],
      ],
    ],
    [
      'global n: integer? = null\nglobal g: integer = load("score", default: n)\nsay "${g}"',
      [
        [[], 'failed TSR058 at «load("score", default: n)»; said none'],
        [[{ key: "score", value: 4 }], "halted; said 4"],
      ],
    ],
    [
      `global g = "\${${LOAD}}"\nsay g`,
      [
        [
          [{ key: "op.key", value: { kind: "list", items: [1, 2] } }],
          `failed TSR067 at «${LOAD}»; said none`,
        ],
        [[{ key: "op.key", value: 5 }], "halted; said 5"],
      ],
    ],
  ];
  for (const [text, plays] of rows) {
    const files = projectOf(text);
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      assert.ok(plan !== null, text);
      for (const [storage, expected] of plays) {
        const run = runGlobals(plan, {}, storage);
        const at = run.failure?.match(/^(\w+)@(\d+):(\d+)$/);
        const said = run.said.map(({ text: shown }) => shown).join(", ") || "none";
        assert.equal(
          `${run.status}${at ? ` ${at[1]} at ${siteOf(files, "main.tease", Number(at[2]), Number(at[3]))}` : ""}; said ${said}`,
          expected,
          `${text} [${mode.name}] ${JSON.stringify(storage)}`,
        );
      }
    }
  }
});

test("a start value that reads a host value plays as its written type allows, in either file, fresh and restored (#5938)", () => {
  const ending = (files: Files, status: string, events: readonly GeneratedEvent[]) => {
    const failure = events.find((event) => event.kind === "runtimeFailure");
    const at =
      failure?.kind === "runtimeFailure"
        ? ` ${failure.code} at ${siteOf(files, failure.path, failure.span.start.offset, failure.span.end.offset)}`
        : "";
    return `${status}${at}; said ${saidTexts(events).join(", ") || "none"}`;
  };
  for (const text of [
    'global g: integer = hostValue\nsay "${g}"',
    'say "${g}"\n#file b.tease\nglobal g: integer = hostValue',
  ]) {
    const files = projectOf(text);
    const site = siteOf(files, files.at(-1)!.path, 20, 29);
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      assert.ok(plan !== null, text);
      for (const [hostValue, expected] of [
        [5, "halted; said 5"],
        ["5", `failed TSR058 at ${site}; said none`],
      ] as const) {
        const where = `${text} [${mode.name}] ${JSON.stringify(hostValue)}`;
        const fresh = { globals: { hostValue } };
        const { status, events } = unstartedResumed(plan, fresh);
        assert.equal(ending(files, status, events), expected, where);
        // (restored at each stop on the debug build: once, where the start value stands in another file)
        if (status === "halted" && files.length > 1) {
          const whole = everyStopResumed(plan, fresh);
          assert.equal(
            ending(files, whole.status, whole.events),
            expected,
            `${where}, saved at each stop`,
          );
        }
      }
    }
  }
});

test("a global's `default:` assignment is the store a message names where it widens the global to a number", () => {
  const files = projectOf('say "x".repeat(count)\nglobal count = 2.5, default: 2');
  for (const mode of HELD_MODES) {
    const { diagnostics } = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
    const notes = diagnostics.filter(({ message }) =>
      message.includes("'count' is a number because line 2 can store a non-whole number in it."),
    );
    assert.deepEqual(
      notes.map(({ code }) => code),
      ["TSV043"],
      mode.name,
    );
  }
});

test("a start value of literals wider than the engine's argument count plans: its elements are never spread into arguments", () => {
  const files = projectOf(`global g = [${"0, ".repeat(150_000)}0]\nexit`);
  const { plan, diagnostics } = compileProjectWithBackend(files, OPTIONS, CORE_BACKEND);
  assert.deepEqual(
    diagnostics.map(({ code }) => code),
    [],
  );
  assert.ok(plan !== null);
});
