import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, type ProjectSourceFile } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  loadPlay,
  type PlayOperation,
  type PlayTrace,
  playTrace,
} from "../../helpers/expected-play/trace.js";
import { eventsOf } from "../entries/hand-written.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Projects of several files on generated code: globals, global functions and speakers, set up before the story and
// known in every file, each play also restored from its save at every stop, the two required equal. Their compile
// checks stand beside the plays.

/** No reading times. */
const FRESH = { seed: 0x1234_5678, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
const RUN = { kind: "run" } as const;

function compiledPlan(
  files: readonly ProjectSourceFile[],
  options: { readonly globals?: readonly string[] } = {},
  warnings: readonly string[] = [],
): InstructionPlan {
  const result = compileProject(files, options);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
    warnings.map((code) => `warning ${code}`),
  );
  return result.plan!;
}

function diagnostics(
  files: readonly ProjectSourceFile[],
  options: { readonly globals?: readonly string[] } = {},
): [string, string, number][] {
  return compileProject(files, options).diagnostics.map((diagnostic) => [
    diagnostic.path,
    diagnostic.code,
    diagnostic.span.start.line + 1,
  ]);
}

function messages(files: readonly ProjectSourceFile[]): string[] {
  return compileProject(files).diagnostics.map((diagnostic) => diagnostic.message);
}

/** The play of `plan`, required equal when restored from its save at every stop. */
async function played(
  plan: InstructionPlan,
  fresh: FreshRuntimeOptions = {},
  operations: readonly PlayOperation[] = [RUN],
): Promise<PlayTrace> {
  const build = await loadPlay(plan, generateJavaScript(plan));
  const input = { build, fresh: { ...FRESH, ...fresh }, operations };
  const plain = playTrace(input);
  const restored = playTrace({ ...input, continued: { restoreAtStops: true } });
  assert.deepEqual(restored.operations, plain.operations, "the restored play is the plain one");
  return plain;
}

/** The lines `trace` said, each after its speaker's display name. */
function said(trace: PlayTrace): string[] {
  return eventsOf(trace).flatMap((event) => {
    if (event.kind !== "say") return [];
    // EVIDENCE: invariant: a projected say event holds its text and its speaker's record or null.
    const { text, speaker } = event as { text: string; speaker: { displayName: string } | null };
    return [speaker === null ? text : `${speaker.displayName}: ${text}`];
  });
}

/** The projected state after `trace`'s last operation. */
function ended(trace: PlayTrace) {
  // EVIDENCE: invariant: a trace's state is `projectRecord`'s projection of a snapshot, in today's snapshot shape.
  return trace.operations.at(-1)!.state as {
    globals: { name: string }[];
    failure: { path: string; span: { start: { line: number } } } | null;
  };
}

function globalNames(trace: PlayTrace): string[] {
  return ended(trace).globals.map((binding) => binding.name);
}

test("globals and speakers are set up before the story: main.tease first, then by path, in source order", async () => {
  const plan = compiledPlan(
    [
      {
        path: "main.tease",
        source: [
          'say "${first} ${second} ${third} ${fromHandler} ${fromAsk} ${bell.firstName} ${host.lastName}"',
          "first = 7",
          "again()",
          'say "${first}"',
          "exit",
          "function again {",
          "  global first = 1",
          "}",
        ].join("\n"),
      },
      {
        path: "b.tease",
        source: [
          'speaker host { lastName: "Second is ${second}" }',
          "function never {",
          "  global third = first + second",
          "}",
        ].join("\n"),
      },
      {
        path: "a.tease",
        source: [
          "if false {",
          "  global second = first + 1",
          "}",
          'timer async 1 s { global fromHandler = "h" }',
          'let go = askForm("Go?", fields: { a: false }, onTimeout: "submit", timeout: (timer async 1 s {',
          '  global fromAsk = "a"',
          '  speaker bell { firstName: "Bo" }',
          "}).remaining)",
          "end",
        ].join("\n"),
      },
    ],
    {},
    // Nothing starts a.tease.
    ["TSV065"],
  );
  const trace = await played(plan);
  assert.equal(trace.ending, "halted");
  // Every declaration has its value before main.tease starts, though no other file and no block around them ran.
  assert.deepEqual(said(trace), ["1 2 3 h a Bo Second is 2", "7"]);
  // Reaching a declaration later does nothing.
  assert.deepEqual(globalNames(trace), [
    "first",
    "second",
    "fromHandler",
    "fromAsk",
    "bell",
    "host",
    "third",
  ]);
});

test("a start value uses only literals, earlier globals, operators, and load", async () => {
  assert.deepEqual(
    diagnostics([
      {
        path: "main.tease",
        source: [
          "global early = later + 1",
          "global itself = itself",
          "global rolled = random()",
          'global asked = askText "Name?"',
          "global timed = timer async 5 s",
          'global lazy = load "k", default: helper()',
          "global either = false or chance(50)",
          "function helper { return 1 }",
          "let local = 2",
          "global fromLocal = local",
          "speaker vera { firstName: local }",
          "exit",
        ].join("\n"),
      },
      { path: "b.tease", source: "global later = 1" },
    ]),
    [
      ["main.tease", "TSV055", 1],
      ["main.tease", "TSV055", 2],
      ["main.tease", "TSV055", 3],
      ["main.tease", "TSV055", 4],
      ["main.tease", "TSV055", 5],
      ["main.tease", "TSV055", 6],
      ["main.tease", "TSV055", 7],
      ["main.tease", "TSV055", 10],
      ["main.tease", "TSV055", 11],
    ],
  );
  assert.deepEqual(
    messages([{ path: "main.tease", source: "global early = later\nglobal later = 1\nexit" }]),
    [
      "The start value of global 'early' cannot use 'later', which gets its value later: globals and speakers are set up in order, main.tease first, then the other files by path, each from top to bottom. Declare 'later' before 'early'.",
    ],
  );
  // Selecting at random is rejected where the type shows a list, and at runtime otherwise.
  assert.deepEqual(
    diagnostics([
      {
        path: "main.tease",
        source:
          'global picks = [1, 2]\nglobal pick = picks.random()\nglobal shown = "${picks}"\nexit',
      },
    ]),
    [
      ["main.tease", "TSV055", 2],
      ["main.tease", "TSV055", 3],
    ],
  );
  const unknown = await played(
    compiledPlan([
      {
        path: "main.tease",
        source: 'global pick = (load "pi" + "cks", default: [1, 2]).random()\nexit',
      },
    ]),
  );
  assert.equal(unknown.failure?.code, "TSR067");
  // findImages reads like a call, and is rejected like one.
  assert.deepEqual(
    diagnostics([{ path: "main.tease", source: 'global pics = findImages(all: ["room"])\nexit' }]),
    [["main.tease", "TSV055", 1]],
  );

  // Earlier globals, operators, and load with its default are fine.
  const plan = compiledPlan([
    {
      path: "main.tease",
      source: [
        "global base = 2",
        'global level = load "level", default: base',
        "global doubled = level * 2 + base",
        'global caption = "Level ${level} of ${[1, 2, 3].length}"',
        'say "${caption} ${doubled}"',
        "exit",
      ].join("\n"),
    },
  ]);
  assert.deepEqual(said(await played(plan)), ["Level 2 of 3 6"]);
  assert.deepEqual(said(await played(plan, { scriptStorage: [{ key: "level", value: 5 }] })), [
    "Level 5 of 3 12",
  ]);
});

test("a global with default: starts with that value and assigns its value where it stands", async () => {
  const plan = compiledPlan([
    {
      path: "main.tease",
      source: [
        'say "start ${attempts} ${level}"',
        "practice(3)",
        "practice(4)",
        'say "now ${attempts} ${level}"',
        "exit",
        "function practice(count) {",
        "  let localCount = count * 2",
        "  global attempts = localCount, default: 0",
        // The default belongs to the nearest construct that takes one: here the load.
        '  global level = load "level", default: 1',
        "  level = level + 10",
        "}",
      ].join("\n"),
    },
  ]);
  assert.deepEqual(said(await played(plan, { scriptStorage: [{ key: "level", value: 5 }] })), [
    "start 0 5",
    "now 8 25",
  ]);

  // Without default:, a local value is an error that explains both fixes.
  assert.deepEqual(
    messages([
      {
        path: "main.tease",
        source: [
          "function practice {",
          '  let localCount = askInteger "How many did you do?"',
          "  global attempts = localCount",
          "}",
          "exit",
        ].join("\n"),
      },
    ]),
    [
      "Global 'attempts' needs a value from the start of the session, before the story runs, so it cannot start with 'localCount'. Give 'attempts' a start value that suits every place that reads it before its new value comes. Do that with 'default:', as in 'global score = points, default: 0', or declare it with that value, as in 'global score = 0', and assign the new value on a later line, as in 'score = points'. A value that is chosen once needs a line that runs once. Null suits only where the type allows it and those places handle null.",
    ],
  );
  // A compact ask takes the prefill, so the start value would ask the player; grouping gives a default to the global.
  assert.deepEqual(
    diagnostics([
      { path: "main.tease", source: 'global name = askText "Name?", prefill: "nobody"\nexit' },
    ]),
    [["main.tease", "TSV055", 1]],
  );
  assert.deepEqual(
    diagnostics([
      { path: "main.tease", source: 'global name = (askText "Name?"), default: "nobody"\nexit' },
    ]),
    [],
  );
});

test("globals follow the let type rules with one type environment for all files", async () => {
  // V30 §12: main.tease's own store comes first in source order, so the store in b.tease is the error.
  assert.deepEqual(
    compileProject([
      { path: "main.tease", source: "global best = null\nsetBest()\nbest = 5\nexit" },
      { path: "b.tease", source: 'global function setBest {\n  best = "Ada"\n}' },
    ]).diagnostics.map((diagnostic) => [
      diagnostic.path,
      diagnostic.severity,
      diagnostic.code,
      diagnostic.span.start.line + 1,
    ]),
    [["b.tease", "error", "TSV041", 2]],
  );
  // An assignment in another file makes an integer global a number everywhere.
  assert.deepEqual(
    messages([
      {
        path: "main.tease",
        source: 'global speed = 1\nlet items = [1, 2, 3]\nsay "${items[speed]}"\nexit',
      },
      { path: "b.tease", source: "global function faster {\n  speed = speed * 1.5\n}" },
    ]),
    [
      "A list index must be a whole number (integer), but 'speed' is a number that can have decimals. 'speed' is a number because line 2 of b.tease can store a non-whole number in it. Round the number with the floor, round or ceil function first.",
    ],
  );
  // A start value narrows like a let: the start values after it and main.tease's top level know what it stored, until
  // a call may change it. A suggested declaration keeps the global a global.
  assert.deepEqual(
    said(
      await played(
        compiledPlan([
          {
            path: "main.tease",
            source:
              'global reward: integer | string = 1\nglobal next = reward + 1\nsay "${reward + 1} ${next}"\nexit',
          },
        ]),
      ),
    ),
    ["2 2"],
  );
  assert.deepEqual(
    diagnostics([
      {
        path: "main.tease",
        source: 'global reward: integer | string = 1\nchange()\nsay "${reward + 1}"\nexit',
      },
      { path: "b.tease", source: 'global function change {\n  reward = "high"\n}' },
    ]),
    [["main.tease", "TSV043", 3]],
  );
  assert.deepEqual(messages([{ path: "main.tease", source: "global x = 1\nx = null\nexit" }]), [
    "'x' holds a whole number (integer), so it cannot be set to null. To allow null, declare it as 'global x: integer? = ...'.",
  ]);

  // A declared type is checked at runtime for a value the compiler cannot know.
  const typed = compiledPlan([
    { path: "main.tease", source: 'global level: integer = load "le" + "vel", default: 1\nexit' },
  ]);
  assert.equal((await played(typed)).ending, "halted");
  assert.equal(
    (await played(typed, { scriptStorage: [{ key: "level", value: "high" }] })).failure?.code,
    "TSR058",
  );
});

test("a global or property that starts as null takes its type from a store in another file, also where read before it", async () => {
  // Another file stores the property after main.tease read it in checking order: main.tease sees `integer?`, null
  // before that file ran and the number after it.
  const main =
    'global params = { tcum: null, theme: null }\nlet v2 = params.tcum\nlet o2 = 0\nif v2 != null {\n  o2 = v2\n}\nsay "${o2}"\nif o2 == 0 {\n  goto "other.tease"\n}\nexit';
  assert.deepEqual(
    said(
      await played(
        compiledPlan([
          { path: "main.tease", source: main },
          { path: "other.tease", source: 'params.tcum = 5\ngoto "main.tease"' },
        ]),
      ),
    ),
    ["0", "5"],
  );
  // Stores in a global function, a timer block a global function starts, and a file a glob call picks decide
  // properties, also nested ones: reads before them give null.
  const decided = compiledPlan([
    {
      path: "main.tease",
      source: [
        "global params = { level: null, mode: null, opts: { pace: null } }",
        'say "${params.level} ${params.mode} ${params.opts.pace}"',
        "raise()",
        "arm()",
        'call "mods/*.tease"',
        "let level = params.level",
        "let mode = params.mode",
        "let pace = params.opts.pace",
        "if level != null and mode != null and pace != null {",
        '  say "${level + 1} ${mode.length} ${pace * 2}"',
        "}",
        "exit",
      ].join("\n"),
    },
    {
      path: "lib.tease",
      source:
        "global function raise {\n  params.level = 2\n}\nglobal function arm {\n  timer async 1 s { params.opts.pace = 1.5 }\n  wait 2 s\n}",
    },
    { path: "mods/fast.tease", source: 'params.mode = "fast"\nend' },
  ]);
  const timed = await played(decided, {}, [
    RUN,
    { kind: "observeTime", nowMs: 1_000, reports: [] },
    RUN,
    { kind: "observeTime", nowMs: 2_000, reports: [] },
    RUN,
  ]);
  assert.equal(timed.ending, "halted");
  assert.deepEqual(said(timed), ["null null null", "3 4 3"]);
  // A store of another type is checked against that type everywhere: in the file that read first, and at a later
  // store, which names the first one as without the earlier read.
  assert.deepEqual(
    diagnostics([
      {
        path: "main.tease",
        source:
          'global best = null\nlet o = 0\ncall "set.tease"\nif best != null {\n  o = best\n}\nsay "${o}"\nexit',
      },
      { path: "set.tease", source: 'best = "a"\nend' },
    ]),
    [["main.tease", "TSV041", 5]],
  );
  const conflicting = (read: string): string[] =>
    messages([
      {
        path: "main.tease",
        source: `global params = { level: null }\n${read}\ncall "a.tease"\ncall "b.tease"\nexit`,
      },
      { path: "a.tease", source: "params.level = 5\nend" },
      { path: "b.tease", source: 'params.level = "high"\nend' },
    ]);
  assert.deepEqual(conflicting("let level = params.level"), [
    "'params.level' holds a whole number (integer) or null since line 1 of a.tease, so it cannot take text (string). Use a separate property for a value of another type.",
  ]);
  assert.deepEqual(conflicting("let level = 0"), conflicting("let level = params.level"));
});

test("a global that is still null at the top of main.tease may be tested before another file sets it", async () => {
  // The start value makes `plain` null when main.tease begins, so the tested branch cannot run there; a later read,
  // after a call that may set it, takes the value.
  for (const declaration of ["global plain = null", "global plain: integer? = null"]) {
    const plan = compiledPlan(
      [
        {
          path: "main.tease",
          source: `${declaration}\nlet p = 0\nif plain != null {\n  p = plain\n}\ncall "set.tease"\nif plain != null {\n  p = plain\n}\nsay "\${p}"\nexit`,
        },
        { path: "set.tease", source: "plain = 5\nend" },
      ],
      {},
      ["TSV065"],
    );
    assert.deepEqual(said(await played(plan)), ["5"], declaration);
  }
});

test("the label check follows where a global's assignment runs", async () => {
  // A `global ... default:` assigns only when its declaration runs, so an unreachable one adds no way to a label and
  // reads nothing.
  const saidBy = async (source: string, warnings: readonly string[]) =>
    said(await played(compiledPlan([{ path: "main.tease", source }], {}, warnings)));
  assert.deepEqual(
    await saidBy(
      "if false { global ignored = skip(), default: null }\nlet x = 1\nlabel later\nsay x\nexit\nfunction skip { goto later }",
      ["TSV065"],
    ),
    ["1"],
  );
  assert.deepEqual(
    await saidBy(
      "goto later\nlet x = 1\nlabel later\nif false { global ignored = x, default: 0 }\nsay ignored\nexit",
      ["TSV065", "TSV065"],
    ),
    ["0"],
  );
});

test("a value the compiler cannot know, such as an untyped parameter, decides no null-first place and is checked when it runs", async () => {
  // An untyped parameter that a host value reaches is unknown, also for the global and the property it is stored in from
  // another file: reads before that store are not narrowed to null, and a known place checks the value when it runs.
  const project = (argument: string | null): ProjectSourceFile[] => [
    {
      path: "main.tease",
      source: [
        "global params = { tcum: null }",
        "global plain = null",
        "let v = params.tcum",
        "let o = 0",
        "if v != null {",
        "  o = v",
        "}",
        "let w = plain",
        "let p = 0",
        "if w != null {",
        "  p = w",
        "}",
        'say "${o} ${p}"',
        "if o == 0 and p == 0 {",
        '  goto "other.tease"',
        "}",
        "exit",
      ].join("\n"),
    },
    {
      path: "other.tease",
      source: `global function setT(t) {\n  params.tcum = t\n  plain = t\n}\n${argument === null ? "" : `setT(${argument})\n`}${argument === null ? "exit" : 'goto "main.tease"'}`,
    },
  ];
  assert.deepEqual(said(await played(compiledPlan(project("5")))), ["0 0", "5 5"]);
  // The stores keep the unknown value, here the host's `given`; main.tease's `o = v`, a known integer place, checks it
  // when it runs.
  const plan = compiledPlan(project("given"), { globals: ["given"] }, [
    "TSV041",
    "TSV041",
    "TSV042",
    "TSV042",
  ]);
  for (const given of ["high", 1.5]) {
    const trace = await played(plan, { globals: { given } });
    const failure = ended(trace).failure;
    assert.deepEqual(
      [said(trace), trace.failure?.code, failure?.path, failure?.span.start.line],
      [["0 0"], "TSR058", "main.tease", 5],
      String(given),
    );
  }
  // Without a call, nothing but null reaches the property, and the store that the warning names never runs.
  assert.deepEqual(
    said(
      await played(
        compiledPlan(
          [
            {
              path: "main.tease",
              source:
                'global params = { tcum: null }\nlet v = params.tcum\nlet o = 0\nif v != null {\n  o = v\n}\nsay "${o}"\nexit',
            },
            { path: "other.tease", source: "global function setT(t) {\n  params.tcum = t\n}" },
          ],
          {},
          ["TSV065"],
        ),
      ),
    ),
    ["0"],
  );
});

test("a global function is callable from every file and sees only globals, its parameters, and its locals", async () => {
  const plan = compiledPlan([
    {
      path: "main.tease",
      source: 'let tmp = "main"\nsay countdown(2)\nsay "${tmp} ${total}"\nexit',
    },
    {
      path: "lib/count.tease",
      source: [
        "global total = 0",
        "global function countdown(n) {",
        "  let tmp = n",
        "  total += tmp",
        "  announce(n)",
        '  if n == 0 { return "done" }',
        "  return countdown(n - 1)",
        "}",
      ].join("\n"),
    },
    {
      path: "lib/voice.tease",
      source:
        'speaker vera { displayName: "Vera" }\nglobal function announce(n) {\n  say as vera "${n}"\n}',
    },
  ]);
  assert.deepEqual(said(await played(plan)), ["Vera: 2", "Vera: 1", "Vera: 0", "done", "main 3"]);
  const [lib] = plan.functions.filter((definition) => definition.name === "countdown");
  assert.equal(lib?.global, true);

  assert.deepEqual(
    messages([
      {
        path: "main.tease",
        source: [
          "let secret = 1",
          "function helper { }",
          "global function punish(count) {",
          '  say "${secret}"',
          "  helper()",
          "}",
          "exit",
        ].join("\n"),
      },
    ]),
    [
      "Global function 'punish' can be called from any file, so it cannot use 'secret' of this file. Make 'secret' a global, or pass it as a parameter.",
      "Global function 'punish' can be called from any file, so it can call only global functions and built-ins, not 'helper' of this file. Make 'helper' a global function.",
    ],
  );
  // A global function's name is the project's: a function, variable, or parameter of that name is an error at both places.
  assert.deepEqual(
    diagnostics([
      { path: "main.tease", source: "global function punish { }\nexit" },
      {
        path: "other.tease",
        source: "function punish { }\nlet punish = 1\nfunction count(punish) { }",
      },
    ]),
    [
      ["main.tease", "TSV001", 1],
      ["main.tease", "TSV001", 1],
      ["main.tease", "TSV001", 1],
      ["other.tease", "TSV001", 1],
      ["other.tease", "TSV001", 2],
      ["other.tease", "TSV001", 3],
    ],
  );
  assert.deepEqual(
    messages([
      { path: "main.tease", source: "global function punish { }\nexit" },
      { path: "other.tease", source: "function punish { }" },
    ]),
    [
      "The global function 'punish' has the same name as the function on line 1 of other.tease. Globals, global functions, and speakers need a name of their own in the whole project. Rename one of them.",
      "'punish' is already the name of the global function on line 1 of main.tease. Globals, global functions, and speakers need a name of their own in the whole project. Rename one of them.",
    ],
  );
});

test("speakers are global: declared anywhere in any file and known in every file", async () => {
  const plan = compiledPlan(
    [
      {
        path: "main.tease",
        source: [
          "speaker vera",
          'say "Hello"',
          'say as cashier "Ask ${vera.firstName}"',
          "exit",
        ].join("\n"),
      },
      {
        path: "people.tease",
        source: [
          'global shop = "Corner"',
          "if false {",
          '  speaker vera { displayName: "Vera"\n    firstName: "Vera" }',
          "}",
          'global speaker cashier { displayName: "${shop} cashier" }',
          "end",
        ].join("\n"),
      },
    ],
    {},
    // Nothing starts people.tease.
    ["TSV065"],
  );
  assert.deepEqual(said(await played(plan)), ["Vera: Hello", "Corner cashier: Ask Vera"]);

  // A global is not a variable of its file: it has its value before any goto, unlike a skipped let.
  assert.deepEqual(
    diagnostics([
      {
        path: "main.tease",
        source: 'goto later\nlet n = 1\nglobal g = 1\nlabel later\nsay "${g}"\nexit',
      },
    ]),
    [["main.tease", "TSV065", 2]],
  );
  assert.deepEqual(
    diagnostics([
      { path: "main.tease", source: 'goto later\nlet n = 1\nlabel later\nsay "${n}"\nexit' },
    ]),
    [
      ["main.tease", "TSV065", 2],
      ["main.tease", "TSV054", 4],
    ],
  );

  // A file of declarations only runs nothing, so it needs no ending; a global with default: assigns where it stands.
  const main = { path: "main.tease", source: 'say "${shop}"\nexit' };
  assert.deepEqual(
    diagnostics([
      main,
      {
        path: "shop.tease",
        source: 'global shop = "Corner"\nglobal speaker clerk { }\nglobal function greet { }',
      },
    ]),
    [],
  );
  assert.deepEqual(
    diagnostics([
      main,
      { path: "shop.tease", source: 'global shop = "Corner"\nglobal caption = shop, default: ""' },
    ]),
    // Nothing starts that file here.
    [
      ["shop.tease", "TSV065", 2],
      ["shop.tease", "TSV052", 2],
    ],
  );

  // Two speakers of one name are an error at both places, also in sibling blocks and in the two spellings.
  assert.deepEqual(
    diagnostics([
      { path: "main.tease", source: "if true { global speaker voice { } }\nexit" },
      { path: "other.tease", source: "if true { speaker voice { } }" },
    ]),
    [
      ["main.tease", "TSV001", 1],
      ["other.tease", "TSV001", 1],
    ],
  );
});

test("a project with globals, a speaker, a global function's waits and a timer block plays the same restored", async () => {
  const plan = compiledPlan([
    {
      path: "main.tease",
      source:
        'global rounds = 2\nsay as vera "Start ${rounds}"\npractice(rounds)\nsay "Score ${score}"\nexit',
    },
    {
      path: "lib.tease",
      source: [
        'speaker vera { displayName: "Vera" }',
        "global score = rounds * 10",
        "global function practice(times) {",
        "  repeat times {",
        "    wait 1 s",
        "    score += 1",
        "  }",
        "  timer async 1 s { score += 100 }",
        "  wait 2 s",
        "}",
      ].join("\n"),
    },
  ]);
  const trace = await played(plan, {}, [
    RUN,
    ...[1, 2, 3, 4].flatMap((second): PlayOperation[] => [
      { kind: "observeTime", nowMs: second * 1_000, reports: [] },
      RUN,
    ]),
  ]);
  assert.equal(trace.ending, "halted");
  assert.deepEqual(said(trace), ["Vera: Start 2", "Score 122"]);
});

test("host globals keep their names, values, and read-only use, before the script's globals", async () => {
  const plan = compiledPlan(
    [
      { path: "main.tease", source: 'global bonus = hostScore + 1\nsay "${report()}"\nexit' },
      {
        path: "lib.tease",
        source: 'global function report {\n  return "${hostScore} ${bonus}"\n}',
      },
    ],
    { globals: ["hostScore"] },
    // (V30's warnings for outside data: the host value as an operand and shown as text)
    ["TSV043", "TSV042"],
  );
  const trace = await played(plan, { globals: { hostScore: 4 } });
  assert.deepEqual(said(trace), ["4 5"]);
  assert.deepEqual(globalNames(trace), ["hostScore", "bonus"]);
  assert.deepEqual(
    diagnostics([{ path: "main.tease", source: "hostScore = 1\nglobal hostScore = 2\nexit" }], {
      globals: ["hostScore"],
    }),
    [
      ["main.tease", "TSV001", 2],
      ["main.tease", "TSV004", 1],
    ],
  );
});

test("a runtime failure names the file whose source it points into", async () => {
  const startup = compiledPlan([
    { path: "main.tease", source: "global items: integer[] = []\nexit" },
    { path: "b.tease", source: "global first = items[3]" },
  ]);
  const failedAtStart = await played(startup);
  const failure = eventsOf(failedAtStart).find((event) => event.kind === "runtimeFailure");
  // EVIDENCE: invariant: a projected runtime failure event holds its code, path and span.
  const event = failure as {
    code: string;
    path: string;
    span: { start: { line: number; column: number } };
  };
  assert.deepEqual(
    [event.path, event.code, event.span.start.line, event.span.start.column],
    ["b.tease", "TSR025", 0, 21],
  );
  // The restored play also saved the failed session and read its save back.
  assert.equal(ended(failedAtStart).failure?.path, "b.tease");

  const inFunction = compiledPlan([
    { path: "main.tease", source: "fail()\nexit" },
    {
      path: "lib/fail.tease",
      source: 'global function fail {\n  let items = [1]\n  say "${items[2]}"\n}',
    },
  ]);
  const failedInFunction = ended(await played(inFunction)).failure;
  assert.deepEqual(
    [failedInFunction?.path, failedInFunction?.span.start.line],
    ["lib/fail.tease", 2],
  );
});
