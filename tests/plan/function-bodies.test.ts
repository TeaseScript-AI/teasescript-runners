import assert from "node:assert/strict";
import test from "node:test";

import type { FunctionDeclaration } from "../../src/ast.js";
import { type CompileOptions, compiledStatements } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { runtimeTimedWork } from "../../src/index.js";
import type { InstructionPlan, TypePlan } from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../src/runtime/chain/session.js";
import type {
  ByValueCheck,
  PlannedBodies,
  PlannedBody,
  PlannedCheck,
} from "../../src/type-inference/backend.js";
import { body, compileWithBodies, type Nodes } from "../helpers/hand-written-bodies.js";
import {
  type Answer,
  type Played,
  played,
  programOf,
} from "../type-core-production/checker/compile-and-play.js";

// Bodies of a function in the plan (ADR 0033, decision 11), written by hand: what each kind of check does when the
// script plays, and which body a call or a shown block runs.

const TEXT: TypePlan = { kind: "string" };
const NUMBER: TypePlan = { kind: "integer" };
const listOf = (element: TypePlan): TypePlan => ({ kind: "list", element });
const orNull = (type: TypePlan): TypePlan => ({ kind: "union", members: [type, { kind: "null" }] });

type Write = (files: readonly Nodes[]) => PlannedBodies;

function planOf(source: string, write: Write, options?: CompileOptions): InstructionPlan {
  const { plan, diagnostics } = compileWithBodies(source, write, options);
  assert.ok(plan !== null, JSON.stringify(diagnostics));
  return plan;
}

/** Plays a plan live and with its save restored at every wait, which has to go the same way. */
async function playedBothWays(
  plan: InstructionPlan,
  answers: readonly Answer[] = [],
): Promise<Played> {
  const program = await programOf(plan);
  const play = (isRestored: boolean): Played => {
    const left = [...answers];
    return played(program, () => left.shift() ?? null, isRestored);
  };
  const live = play(false);
  assert.deepEqual(play(true), live);
  return live;
}

const stopOf = ({ stop }: Played) => stop && { line: stop.line, code: stop.code };

/** A script whose function `keep` is called with `first` and then with `second`, from `main.tease`'s own lines. */
const twoCalls = (head: string, lines: readonly string[], first: string, second: string): string =>
  [
    head,
    "  wait 1 s",
    ...lines.map((line) => `  ${line}`),
    "}",
    "function take(y) { return y }",
    `keep(${first})`,
    `keep(${second})`,
    'say "end"',
    "exit",
  ].join("\n");

/** Two bodies for `keep`, one for each call; `isSwapped` gives each call the other one's. */
function bodiesForTwoCalls(
  checks: (nodes: Nodes, keep: FunctionDeclaration, type: TypePlan) => readonly PlannedCheck[],
  isSwapped: boolean,
): Write {
  return ([nodes]) => {
    const [keep, take] = [nodes!.declaration("keep"), nodes!.declaration("take")];
    const taken = body();
    const inner = nodes!
      .all("callExpression")
      .filter(({ callee }) => callee.kind === "identifier" && callee.name === "take")
      .map((call) => [call, taken] as const);
    const both = [TEXT, NUMBER].map((type) => body(checks(nodes!, keep, type), inner));
    const calls = nodes!
      .all("callExpression")
      .filter(({ callee }) => callee.kind === "identifier" && callee.name === "keep");
    const given = isSwapped ? both.toReversed() : both;
    return {
      files: [
        body(
          [],
          calls.map((call, index) => [call, given[index]!] as const),
        ),
      ],
      functions: new Map([
        [keep, both],
        [take, [taken]],
      ]),
    };
  };
}

interface Kind {
  readonly head?: string;
  /** From line 3 on. */
  readonly lines: readonly string[];
  readonly calls?: readonly [string, string];
  readonly checks: (
    nodes: Nodes,
    keep: FunctionDeclaration,
    type: TypePlan,
  ) => readonly PlannedCheck[];
  /** Where the play stops when each call runs the other one's body. */
  readonly stop: number;
  /** What the player does at each wait, and how the play then ends, where it does not come to the last line. */
  readonly answers?: readonly Answer[];
  readonly end?: string;
}
const LISTS = ['["a"]', "[1]"] as const;
const shownList =
  (find: (nodes: Nodes) => PlannedCheck["place"]): Kind["checks"] =>
  (nodes, _, type) => [{ place: find(nodes), check: { type: listOf(type), place: "This list" } }];
const KINDS: Readonly<Record<string, Kind>> = {
  "a 'let'": {
    lines: ["let y = x"],
    checks: (nodes, _, type) => [
      {
        place: { kind: "store", node: nodes.one("letStatement", 3) },
        check: { type, place: "'y'" },
      },
    ],
    stop: 3,
  },
  "an assignment": {
    lines: ["let y = x", "y = x"],
    checks: (nodes, _, type) => [
      {
        place: { kind: "store", node: nodes.one("assignmentStatement", 4) },
        check: { type, place: "'y'" },
      },
    ],
    stop: 4,
  },
  "an argument": {
    lines: ["take(x)"],
    checks: (nodes, _, type) => [
      {
        place: { kind: "argument", node: nodes.one("positionalArgument", 3) },
        check: { type, place: "'y'" },
      },
    ],
    stop: 3,
  },
  "a default": {
    head: "function keep(x, z = x) {",
    lines: ["say z"],
    checks: (_, keep, type) => [
      { place: { kind: "default", node: keep.parameters[1]! }, check: { type, place: "'z'" } },
    ],
    stop: 1,
  },
  "a return": {
    lines: ["return x"],
    checks: (nodes, _, type) => [
      {
        place: { kind: "return", node: nodes.one("returnStatement", 3) },
        check: { type, place: "The result" },
      },
    ],
    stop: 3,
  },
  "an item of a list that is written out": {
    lines: ["let y = [(x)]"],
    checks: (nodes, _, type) => {
      const [item] = nodes.one("listLiteral", 3).elements;
      return [{ place: { kind: "cell", node: item! }, check: { type, place: "An element" } }];
    },
    stop: 3,
  },
  "an added item": {
    lines: ["let y = [x]", "y.add(x)"],
    checks: (nodes, _, type) => [
      {
        place: { kind: "add", node: nodes.one("callExpression", 4) },
        check: { type, place: "An element" },
      },
    ],
    stop: 4,
  },
  "a list behind the line that changed it": {
    lines: ["let y = [x]", "y.add(x)"],
    checks: (nodes, _, type) => [
      {
        place: { kind: "after", node: nodes.one("expressionStatement", 4), name: "y" },
        check: { type: listOf(type), place: "'y'" },
      },
    ],
    stop: 4,
  },
  "a list that a line says": {
    lines: ["say x"],
    calls: LISTS,
    checks: shownList((nodes) => ({ kind: "shown", node: nodes.one("identifier", 3) })),
    stop: 3,
  },
  "a list that the value of a return changed": {
    lines: ["let y = [x]", "return y.add(x)"],
    checks: (nodes, _, type) => [
      {
        place: { kind: "after", node: nodes.one("returnStatement", 4), name: "y" },
        check: { type: listOf(type), place: "'y'" },
      },
    ],
    stop: 4,
  },
  "a list in a sentence": {
    lines: ['let y = "Here: ${x}"'],
    calls: LISTS,
    checks: shownList((nodes) => ({ kind: "shown", node: nodes.all("identifier", 3).at(-1)! })),
    stop: 3,
  },
  "a list that is saved": {
    lines: ['save x as "list"'],
    calls: LISTS,
    checks: shownList((nodes) => ({ kind: "shown", node: nodes.one("saveStatement", 3).value })),
    stop: 3,
  },
  "a list that becomes JSON": {
    lines: ["let y = toJson(x)"],
    calls: LISTS,
    checks: shownList((nodes) => ({
      kind: "shown",
      node: nodes.one("callExpression", 3).arguments[0]!.value,
    })),
    stop: 3,
  },
  "a list of an ask's options": {
    lines: ["let y = askChoice(x)"],
    calls: LISTS,
    checks: shownList((nodes) => ({ kind: "shown", node: nodes.all("identifier", 3).at(-1)! })),
    answers: [null, "a", null, "1"],
    stop: 3,
  },
  "a list of the options of an ask with several answers": {
    lines: ["let y = askChoices(x)"],
    calls: LISTS,
    checks: shownList((nodes) => ({ kind: "shown", node: nodes.all("identifier", 3).at(-1)! })),
    end: "waits for an answer",
    stop: 3,
  },
  "a list of the options of a form": {
    lines: ['let y = askForm "Which?", fields: { level: x }'],
    calls: LISTS,
    checks: shownList((nodes) => ({ kind: "shown", node: nodes.all("identifier", 3).at(-1)! })),
    end: "waits for an answer",
    stop: 3,
  },
  "a side that no call of this kind comes to": {
    lines: ["if x is string {", '  say "text"', "} else {", '  say "number"', "}"],
    checks: (nodes, _, type) => [
      {
        place: { kind: "closed", node: nodes.one("sayStatement", type === TEXT ? 6 : 4) },
        check: { type: { kind: "never" }, place: "This line" },
      },
    ],
    stop: 4,
  },
};

for (const [name, kind] of Object.entries(KINDS))
  test(`each call runs the body with its own check of ${name}`, async () => {
    const { head = "function keep(x) {", lines, calls, checks, stop, answers, end } = kind;
    const source = twoCalls(head, lines, ...(calls ?? (['"a"', "1"] as const)));
    const right = await playedBothWays(planOf(source, bodiesForTwoCalls(checks, false)), answers);
    assert.equal(right.stop, null);
    if (end === undefined) assert.equal(right.says.at(-1), "end");
    else assert.equal(right.end, end);
    const swapped = await playedBothWays(planOf(source, bodiesForTwoCalls(checks, true)), answers);
    assert.deepEqual(stopOf(swapped), { line: stop, code: "TSR058" });
  });

test("each call runs the body with its own check of a list that a host function gets", async () => {
  const source = twoCalls("function keep(x) {", ["report(x)"], ...LISTS);
  const checks = shownList((nodes) => ({
    kind: "shown",
    node: nodes.one("callExpression", 3).arguments[0]!.value,
  }));
  const play = async (isSwapped: boolean, isRestored: boolean) => {
    const plan = planOf(source, bodiesForTwoCalls(checks, isSwapped), { builtins: ["report"] });
    const program = await programOf(plan);
    let got = 0;
    const host = {
      report: () => {
        got += 1;
        return null;
      },
    };
    const pacing = { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
    let session = createFreshGeneratedSession(program, pacing, host);
    const events = [...session.run().events];
    while (!["halted", "failed"].includes(session.view().status)) {
      if (session.view().status === "running") {
        events.push(...session.run().events);
        continue;
      }
      if (isRestored) session = restoreGeneratedSession(program, session.exportSave(), host);
      const [next] = runtimeTimedWork(session.view());
      events.push(...session.observeTime(next!.deadlineMs, []).events);
    }
    const stop = events.find((event) => event.kind === "runtimeFailure");
    return { got, stop: stop && { line: stop.span.start.line + 1, code: stop.code } };
  };
  for (const isRestored of [false, true]) {
    assert.deepEqual(await play(false, isRestored), { got: 2, stop: undefined });
    // (the function of the host never hears of a list that does not fit)
    assert.deepEqual(await play(true, isRestored), { got: 0, stop: { line: 3, code: "TSR058" } });
  }
});

/** A plan in which each function, called from `main.tease`'s own lines, has one body with these checks. */
const oneBody =
  (checks: (nodes: Nodes) => readonly PlannedCheck[]): Write =>
  ([nodes]) => {
    const own = new Map(
      nodes!.all("functionDeclaration").map((each) => [each.name.name, body(checks(nodes!))]),
    );
    const calls = nodes!.all("callExpression").flatMap((call) => {
      const target = call.callee.kind === "identifier" ? own.get(call.callee.name) : undefined;
      return target === undefined ? [] : [[call, target] as const];
    });
    return {
      files: [body([], calls)],
      functions: new Map(
        nodes!.all("functionDeclaration").map((each) => [each, [own.get(each.name.name)!]]),
      ),
    };
  };

test("the null that a function gives without a value is held against its result", async () => {
  for (const [lines, stop, place] of [
    [["function keep(x) {", "  say x", "}"], 1, "end"],
    [["function keep(x) {", "  say x", "  return", "}"], 3, "return"],
  ] as const) {
    const source = [...lines, 'keep("a")', 'say "end"', "exit"].join("\n");
    const plan = (type: TypePlan) =>
      planOf(
        source,
        oneBody((nodes) => [
          {
            place:
              place === "end"
                ? { kind: "end", node: nodes.declaration("keep") }
                : { kind: "return", node: nodes.one("returnStatement", 3) },
            check: { type, place: "The result" },
          },
        ]),
      );
    assert.deepEqual((await playedBothWays(plan(orNull(TEXT)))).says, ["a", "end"]);
    assert.deepEqual(stopOf(await playedBothWays(plan(TEXT))), { line: stop, code: "TSR058" });
  }
});

/** What goes into 'y': a text where a text stands, and a number where a number stands. */
const alike = (otherwise: TypePlan | null): ByValueCheck => ({
  by: [TEXT, NUMBER].map((type) => ({ when: type, type })),
  otherwise,
  name: "y",
  place: "'y'",
});

test("what stands in a place says what goes in", async () => {
  const play = (first: string, second: string, otherwise: TypePlan | null) =>
    playedBothWays(
      planOf(
        `function keep(x, z) {\n  let y = x\n  wait 1 s\n  y = z\n  say y\n}\nkeep(${first}, ${second})\nexit`,
        oneBody((nodes) => [
          {
            place: { kind: "standing", node: nodes.one("assignmentStatement", 4) },
            check: alike(otherwise),
          },
        ]),
      ),
    );
  const stop = { line: 4, code: "TSR058" };
  assert.deepEqual((await play('"a"', '"b"', null)).says, ["b"]);
  assert.deepEqual((await play("1", "2", null)).says, ["2"]);
  assert.deepEqual(stopOf(await play('"a"', "2", null)), stop);
  assert.deepEqual((await play("null", "2", null)).says, ["2"]);
  assert.deepEqual((await play("null", "2", NUMBER)).says, ["2"]);
  assert.deepEqual(stopOf(await play("null", '"b"', NUMBER)), stop);
});

test("an item written as a literal keeps its check, also in a list of literals", async () => {
  const play = (type: TypePlan) =>
    playedBothWays(
      planOf('let y = [1, "a"]\nsay "end"\nexit', ([nodes]) => ({
        files: [
          body([
            {
              place: { kind: "cell", node: nodes!.one("listLiteral", 1).elements[1]! },
              check: { type, place: "An element" },
            },
          ]),
        ],
        functions: new Map(),
      })),
    );
  assert.deepEqual((await play(TEXT)).says, ["end"]);
  assert.deepEqual(stopOf(await play(NUMBER)), { line: 1, code: "TSR058" });
});

test("an added item is held to the items before it", async () => {
  const play = (item: string) =>
    playedBothWays(
      planOf(
        `function keep(x) {\n  let y = []\n  y.add(x)\n  y.add(${item})\n}\nkeep("a")\nsay "end"\nexit`,
        oneBody((nodes) =>
          [3, 4].map((line) => ({
            place: { kind: "add", node: nodes.one("callExpression", line) },
            check: { first: true, place: "An element" },
          })),
        ),
      ),
    );
  assert.deepEqual((await play('"b"')).says, ["end"]);
  assert.deepEqual(stopOf(await play("2")), { line: 4, code: "TSR058" });
});

test("a block runs the body that the line which shows it names, in each body of its function", async () => {
  const source = [
    "function offer(x) {",
    '  showPermanentButton "Show ${x}" {',
    "    let y = x",
    "    say y",
    "  }",
    "}",
    'offer("a")',
    "offer(1)",
    'say "on"',
    "wait 1 s",
    "exit",
  ].join("\n");
  const plan = (isSwapped: boolean) =>
    planOf(source, ([nodes]) => {
      const offer = nodes!.declaration("offer");
      const [block] = nodes!.all("block", 2);
      const both = [TEXT, NUMBER].map((type) => {
        const shown = body([
          {
            place: { kind: "store", node: nodes!.one("letStatement", 3) },
            check: { type, place: "'y'" },
          },
        ]);
        return body([], [[block!, shown]]);
      });
      const given = isSwapped ? both.toReversed() : both;
      const calls = [7, 8].map((line) => nodes!.one("callExpression", line));
      return {
        files: [
          body(
            [],
            calls.map((call, index) => [call, given[index]!] as const),
          ),
        ],
        functions: new Map([[offer, both]]),
      };
    });
  const presses = [{ press: "Show a" }, { press: "Show 1" }];
  const right = await playedBothWays(plan(false), presses);
  assert.equal(right.stop, null);
  assert.deepEqual(right.says.toSorted(), ["1", "a", "on"]);
  const swapped = await playedBothWays(plan(true), presses);
  assert.deepEqual(stopOf(swapped), { line: 3, code: "TSR058" });
});

test("files call the bodies of each other's global functions, and keep their own checks", async () => {
  const files = [
    {
      path: "main.tease",
      source: 'say shared("a")\nsay late\ncall "b.tease"\ncall "c.tease"\nexit',
    },
    {
      path: "b.tease",
      source: "global function shared(x) {\n  let y = x\n  return y\n}\nsay shared(1)\nend",
    },
    { path: "c.tease", source: "global late = 5\nsay shared(2)\nend" },
  ];
  const compiled = (isSwapped: boolean, late: TypePlan) =>
    compileWithBodies(files, (all) => {
      // (`main.tease` comes first in a plan, then the others by path)
      const [main, b, c] = [all[0]!, all[1]!, all[2]!];
      const both = [TEXT, NUMBER].map((type) =>
        body([
          {
            place: { kind: "store", node: b.one("letStatement", 2) },
            check: { type, place: "'y'" },
          },
        ]),
      );
      const [text, number] = isSwapped ? both.toReversed() : both;
      const own = new Map([
        [main.program, body([], [[main.one("callExpression", 1), text!]])],
        [b.program, body([], [[b.one("callExpression", 5), number!]])],
        [
          c.program,
          body(
            [
              {
                place: { kind: "store", node: c.one("globalStatement", 1) },
                check: { type: late, place: "'late'" },
              },
            ],
            [[c.one("callExpression", 2), number!]],
          ),
        ],
      ]);
      return {
        files: all.map(({ program }) => own.get(program)!),
        functions: new Map([[b.declaration("shared"), both]]),
      };
    });
  const play = async (isSwapped: boolean, late: TypePlan) => {
    const { plan, diagnostics } = compiled(isSwapped, late);
    assert.ok(plan !== null, JSON.stringify(diagnostics));
    return playedBothWays(plan);
  };
  assert.deepEqual((await play(false, NUMBER)).says, ["a", "5", "1", "2"]);
  assert.deepEqual(stopOf(await play(true, NUMBER)), { line: 2, code: "TSR058" });
  assert.deepEqual(stopOf(await play(false, TEXT)), { line: 1, code: "TSR058" });
});

/** `keep` called with a text and with a number, with one body for both or one for each, without a check. */
const unchecked =
  (count: 1 | 2): Write =>
  ([nodes]) => {
    const all = Array.from({ length: count }, () => body());
    const calls = nodes!.all("callExpression").filter(({ callee }) => callee.kind === "identifier");
    return {
      files: [
        body(
          [],
          calls.map((call, index) => [call, all[index % count]!] as const),
        ),
      ],
      functions: new Map([[nodes!.declaration("keep"), all]]),
    };
  };

test("a line is one line: its warnings stand once, and its statements stop in each body", () => {
  const source = [
    "function keep(x) {",
    "  if x is string {",
    '    say "text"',
    "    end",
    "  }",
    "  while true { say x }",
    "  say x",
    "}",
    'keep("a")',
    "keep(1)",
  ].join("\n");
  const one = compileWithBodies(source, unchecked(1));
  const two = compileWithBodies(source, unchecked(2));
  assert.ok(one.diagnostics.length >= 3, JSON.stringify(one.diagnostics));
  assert.deepEqual(two.diagnostics, one.diagnostics);
  const right = source.replace("    end\n", "") + "\nexit";
  const plan = planOf(right, unchecked(2));
  const marks = compiledStatements(plan)!;
  for (const { entryInstruction, endInstruction } of plan.functions) {
    const own = marks.filter(
      ({ start, end }) => start >= entryInstruction && end <= endInstruction,
    );
    assert.deepEqual(
      own.map((mark) => mark.class),
      ["if", "statement", "while", "statement", "statement"],
    );
    for (const { start, end, decides } of own)
      assert.ok(decides === null || (decides >= start && decides < end));
  }
  assert.doesNotThrow(() => generateJavaScript(plan, { form: "debug" }));
});

test("a body or a check that is missing, doubled or of another place does not compile", () => {
  const source = 'function keep(x) {\n  let y = x\n}\nkeep("a")\nexit';
  const refused = (reason: RegExp, write: (nodes: Nodes, keep: PlannedBody) => PlannedBodies) =>
    assert.throws(() => compileWithBodies(source, ([nodes]) => write(nodes!, body())), reason);
  const withChecks = (nodes: Nodes, checks: readonly PlannedCheck[]): PlannedBodies => {
    const keep = body(checks);
    return {
      files: [body([], [[nodes.one("callExpression", 4), keep]])],
      functions: new Map([[nodes.declaration("keep"), [keep]]]),
    };
  };
  const store = (nodes: Nodes) => ({ kind: "store", node: nodes.one("letStatement", 2) }) as const;
  refused(/Line 4 runs a body/u, (nodes, keep) => ({
    files: [body()],
    functions: new Map([[nodes.declaration("keep"), [keep]]]),
  }));
  refused(/Function 'keep' reached compilation without a body/u, (nodes, keep) => ({
    files: [body([], [[nodes.one("callExpression", 4), keep]])],
    functions: new Map(),
  }));
  refused(/Two checks of one place on line 2/u, (nodes) =>
    withChecks(
      nodes,
      [TEXT, NUMBER].map((type) => ({ place: store(nodes), check: { type, place: "'y'" } })),
    ),
  );
  refused(/The check of a 'store' is no fit/u, (nodes) =>
    withChecks(nodes, [{ place: store(nodes), check: alike(null) }]),
  );
});

test("plan validation takes a further body only behind the one before it, of the same declaration", () => {
  const source = 'function keep(x) { say x }\nkeep("a")\nkeep(1)\nexit';
  const plan = planOf(source, unchecked(2));
  assert.deepEqual(
    plan.functions.map(({ name, body: number }) => [name, number]),
    [
      ["keep", undefined],
      ["keep", 2],
    ],
  );
  assert.equal(validateInstructionPlan(JSON.parse(JSON.stringify(plan))).valid, true);
  const message = (change: (functions: Record<string, unknown>[]) => void) => {
    const copy = JSON.parse(JSON.stringify(plan));
    change(copy.functions);
    const result = validateInstructionPlan(copy);
    return result.valid ? null : result.errors[0]!.message;
  };
  const further =
    "A further body of a function follows the one before it, with the same declaration and the next number.";
  assert.equal(
    message(([, second]) => (second!["body"] = 3)),
    further,
  );
  assert.equal(
    message(([first]) => (first!["body"] = 2)),
    further,
  );
  assert.equal(
    message(([, second]) => (second!["global"] = true)),
    further,
  );
  assert.equal(
    message(([, second]) => delete second!["body"]),
    "Function names must be unique within a file.",
  );
});
