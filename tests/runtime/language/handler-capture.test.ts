import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../../src/compiler.js";
import { projectPermanentButtons } from "../../../src/runtime/background/permanent-buttons.js";
import type { GeneratedSessionView } from "../../../src/runtime/chain/host-operations.js";
import type {
  GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { freshPlay, playContinued } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Timer, media, and button blocks share the function, loop, and block variables of the code that creates them
 * (V30 §14): one variable, kept in the save while a resource or block still uses it.
 */

function said(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

/**
 * A simulated Playroom that clicks `ids` in order, each once no block is queued or running and `ready` holds; it lets
 * time pass otherwise.
 */
function clicking(
  ids: readonly number[],
  ready: (view: GeneratedSessionView) => boolean = () => true,
): (session: GeneratedRuntimeSession, events: readonly GeneratedEvent[]) => number | null {
  return (session, events) => {
    const id = ids[events.filter((event) => event.kind === "permanentButtonPressed").length];
    const view = session.view();
    const idle = view.queuedBlocks === 0 && view.interruptions.length === 0;
    const button = projectPermanentButtons(session.inspectState().state, []).find(
      (shown) => shown.buttonId === id,
    );
    return id !== undefined && button !== undefined && !button.busy && idle && ready(view)
      ? id
      : null;
  };
}

test("a block assigns the function's own variable, so Stop ends the loop after its running wait", async () => {
  const result = await playContinued(
    [
      "function challenge {",
      "    let stop = false",
      "    let rounds = 0",
      '    showPermanentButton "Stop" {',
      "        stop = true",
      "    }",
      "    while not stop {",
      "        rounds += 1",
      "        wait 5 s",
      "    }",
      '    say "stopped after ${rounds} rounds"',
      "}",
      "challenge()",
      "exit",
    ].join("\n"),
    // Clicked during the second wait, which still runs to its end.
    { press: clicking([1], (view) => view.currentSessionTimeMs >= 5_000) },
  );
  assert.deepEqual(said(result.events), ["stopped after 2 rounds"]);
  assert.equal(result.session.view().currentSessionTimeMs, 10_000);
});

test("each call, iteration, and loop-body let has its own variable; one declared outside a loop is shared", async () => {
  const offers = await playContinued(
    [
      "function offer(title: string, n: integer) {",
      "    showPermanentButton title {",
      "        n += 1",
      '        say "${title} ${n}"',
      "    }",
      "}",
      'offer("A", 1)',
      'offer("B", 10)',
      "wait 10 s",
      "exit",
    ].join("\n"),
    { press: clicking([1, 1, 2, 1]) },
  );
  // Both calls returned before the first click; their counters live on.
  assert.deepEqual(said(offers.events), ["A 2", "A 3", "B 11", "A 4"]);

  const loops = await playContinued(
    [
      "function show(names: list[string]) {",
      "    let clicks = 0",
      "    for name in names {",
      "        showPermanentButton name {",
      "            clicks += 1",
      '            say "${name} ${clicks}"',
      "        }",
      "    }",
      "    let turn = 0",
      "    while turn < 2 {",
      "        turn += 1",
      "        let mine = turn * 10",
      '        showPermanentButton "Round ${turn}" {',
      "            say mine",
      "        }",
      "    }",
      "    repeat 2 {",
      "        turn += 1",
      "        let copy = turn",
      '        showPermanentButton "Repeat ${copy}" {',
      '            say "r${copy}"',
      "        }",
      "    }",
      "}",
      'show(["x", "y", "z"])',
      "wait 10 s",
      "exit",
    ].join("\n"),
    { press: clicking([3, 1, 5, 2, 4, 7, 6]) },
  );
  assert.deepEqual(said(loops.events), ["z 1", "x 2", "20", "y 3", "10", "r4", "r3"]);
});

test("a button block's list takes its element from its own run's items, so a click whose call gave another kind stops at that add (#3706)", async () => {
  const source = [
    "function collect(a, b) {",
    '    showPermanentButton "Add" {',
    "        let rows = []",
    "        rows.add({field: a})",
    "        rows.add({field: b})",
    "        say rows.length, instant",
    "    }",
    "}",
    'collect("one", "two")',
    'collect(true, "two")',
    "wait 10 s",
    "exit",
  ].join("\n");
  // V30 §§11, 12: each run's list settles `field` on its first item; the second button's `true` then `"two"` differ.
  // Only the second add can meet an earlier item of another kind, so it alone warns (#6090).
  const result = await playContinued(source, {
    press: clicking([1, 2]),
    ending: "failed",
    warnings: ["TSV078"],
  });
  assert.deepEqual(said(result.events), ["2"]);
  const failure = result.session.view().failure;
  assert.deepEqual(
    [failure?.code, failure && source.slice(failure.span.start.offset, failure.span.end.offset)],
    ["TSR058", "{field: b}"],
  );
});

test("a nested block shares its creator's variables, also one only the inner block uses", async () => {
  const result = await playContinued(
    [
      "function arm(n: integer) {",
      '    showPermanentButton "Arm" {',
      "        timer async 1 s {",
      "            n += 1",
      '            say "n ${n}"',
      "        }",
      "    }",
      "}",
      "arm(5)",
      "wait 10 s",
      "exit",
    ].join("\n"),
    { press: clicking([1, 1], (view) => view.backgroundActions.length === 1) },
  );
  assert.deepEqual(said(result.events), ["n 6", "n 7"]);
});

test("every block of one media shares its variables across repeats", async () => {
  const result = await playContinued(
    [
      "function scene {",
      "    let phase = 0",
      '    playAudio(file: "a.mp3", repeat: 3 times) {',
      "        at 250 ms {",
      "            phase += 1",
      "        }",
      "        finish {",
      '            say "finish ${phase}"',
      "        }",
      "    }",
      '    say "after ${phase}"',
      "}",
      "scene()",
      "exit",
    ].join("\n"),
    { mediaDurationMs: 1_000 },
  );
  assert.deepEqual(said(result.events), ["finish 3", "after 3"]);
});

test("the creator's later assignment reaches the block, and assignment still copies values", async () => {
  const result = await playContinued(
    [
      "function example {",
      '    let message = "old"',
      "    timer async 1 s {",
      "        say message",
      "    }",
      '    message = "new"',
      "    let a = [1]",
      "    let b = a",
      '    showPermanentButton "Change" {',
      "        a[0] = 2",
      "    }",
      "    wait 5 s",
      '    say "${a[0]} / ${b[0]}"',
      "}",
      "example()",
      "exit",
    ].join("\n"),
    { press: clicking([1]) },
  );
  assert.deepEqual(said(result.events), ["new", "2 / 1"]);
});

test("blocks keep shared variables alive across transfers, removal, and a call", async () => {
  // A persistent button keeps counting in a function that returned, after a goto left its file.
  const persistent = await playContinued(
    [
      {
        path: "main.tease",
        source: [
          "function offer {",
          "    let n = 0",
          '    showPermanentButton "Add", persist: true {',
          "        n += 1",
          "        say n",
          "    }",
          "}",
          "offer()",
          'goto "room.tease"',
        ].join("\n"),
      },
      { path: "room.tease", source: "wait 10 s\nexit" },
    ],
    { press: clicking([1, 1]) },
  );
  assert.deepEqual(said(persistent.events), ["1", "2"]);

  // A block that removes its own button keeps running with the variable.
  const removed = await playContinued(
    [
      "function make {",
      "    let n = 0",
      '    return showPermanentButton "Once" {',
      "        n += 1",
      "        id.remove()",
      "        wait 2 s",
      '        say "n ${n}"',
      "    }",
      "}",
      "let id = make()",
      "wait 10 s",
      "exit",
    ].join("\n"),
    { press: clicking([1]) },
  );
  assert.deepEqual(said(removed.events), ["n 1"]);

  // A timer of the caller fires and finishes while a called file runs.
  const called = await playContinued([
    {
      path: "main.tease",
      source: [
        "function wait3 {",
        "    let n = 0",
        "    let t = timer(duration: 1 s, async: true, repeat: true) {",
        "        n += 1",
        "    }",
        "    timer async 1500 ms {",
        "        t.stop()",
        "    }",
        '    call "other.tease"',
        '    say "n ${n}"',
        "}",
        "wait3()",
        "exit",
      ].join("\n"),
    },
    { path: "other.tease", source: "wait 3 s\nend" },
  ]);
  assert.deepEqual(said(called.events), ["n 1"]);
});

/** A host playing `source`'s generated session operation by operation, restoring it from its save at each stop. */
class Session {
  readonly events: GeneratedEvent[] = [];

  private constructor(
    private session: GeneratedRuntimeSession,
    private readonly restore: (text: string) => GeneratedRuntimeSession,
  ) {}

  static async start(source: string): Promise<Session> {
    const { session, restore } = await freshPlay(source);
    return new Session(session, restore).run();
  }

  get status(): string {
    return this.session.view().status;
  }

  run(): this {
    return this.#take(this.session.run());
  }

  click(buttonId: number): this {
    const result = this.session.pressPermanentButton(buttonId);
    assert.equal(result.outcome.kind, "pressed");
    return this.#take(result).run();
  }

  answer(interactionKind: "text" | "number", text: string): this {
    const action = this.session.view().foregroundAction;
    assert.ok(action?.kind === "interaction");
    const result = this.session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind,
      payload: { kind: "submittedText", submittedText: text },
    });
    assert.equal(result.outcome.kind, "completed");
    return this.#take(result).run();
  }

  at(nowMs: number): this {
    return this.#take(this.session.observeTime(nowMs)).run();
  }

  #take(result: { readonly events: readonly GeneratedEvent[] }): this {
    this.events.push(...result.events);
    if (this.session.view().status !== "ready") {
      const save = this.session.exportSave();
      this.session = this.restore(save);
      assert.equal(this.session.exportSave(), save, "a restored session saves as its save");
    }
    return this;
  }
}

test("a suspended store writes the shared variable with the value it read before suspending", async () => {
  // The left value is read before the question; a click meanwhile sets 10, and the store then writes 1 + 2.
  const trap = await Session.start(
    [
      "function add {",
      "    let x = 1",
      '    showPermanentButton "Change" {',
      "        x = 10",
      "    }",
      '    x += askInteger "Add?"',
      "    say x",
      "}",
      "add()",
      "exit",
    ].join("\n"),
  );
  trap.click(1).answer("number", "2");
  assert.deepEqual(said(trap.events), ["Add?", "3"]);

  // A block's suspended element store reaches the function's list, also after its own question.
  const element = await Session.start(
    [
      "function fill {",
      '    let items = ["a", "b"]',
      '    showPermanentButton "Edit" {',
      '        items[1] = askText "New?"',
      "    }",
      "    wait 5 s",
      "    say items",
      "}",
      "fill()",
      "exit",
    ].join("\n"),
  );
  element.click(1).answer("text", "c").at(5_000);
  assert.deepEqual(said(element.events), ["New?", '["a", "c"]']);
  assert.equal(element.status, "halted");
});

test("the compiler shares the variables visible where a block is created, and checks their types", () => {
  const codes = (source: string): string[] =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.code);
  // A block that may set a variable to null ends what the function knows about it at a wait.
  assert.deepEqual(
    codes(
      [
        "function check(value: string?) {",
        "    timer async 1 s {",
        "        value = null",
        "    }",
        "    if value != null {",
        "        wait 2 s",
        "        say value.length",
        "    }",
        "}",
        'check("abc")',
      ].join("\n"),
    ),
    ["TSV043"],
  );
  // Also in a global function that another file calls first.
  assert.deepEqual(
    compileProject([
      { path: "main.tease", source: 'check("abc")\nexit' },
      {
        path: "helpers.tease",
        source: [
          "global function check(value: string?) {",
          "    timer async 1 s {",
          "        value = null",
          "    }",
          "    if value != null {",
          "        wait 2 s",
          "        say value.length",
          "    }",
          "}",
        ].join("\n"),
      },
    ]).diagnostics.map((diagnostic) => diagnostic.code),
    ["TSV043"],
  );
  // A variable of the same name that no block shares keeps its narrowing: a block's own one, or one in another block.
  for (const shared of [
    "        timer async 1 s {\n            let value = 1\n            value += 1\n        }",
    '        let value = "x"\n        timer async 1 s {\n            value = "y"\n        }',
  ])
    assert.deepEqual(
      codes(
        [
          "function optional(value: string?): string? {",
          "    return value",
          "}",
          "function f {",
          "    if true {",
          shared,
          "    }",
          "    if true {",
          '        let value = optional("abc")',
          "        if value != null {",
          "            wait 2 s",
          "            say value.length",
          "        }",
          "    }",
          "}",
          "f()",
        ].join("\n"),
      ),
      [],
    );
  // A block that only reads it does not.
  assert.deepEqual(
    codes(
      [
        "function check(value: string?) {",
        "    timer async 1 s {",
        "        if value != null {",
        "            say value",
        "        }",
        "    }",
        "    if value != null {",
        "        wait 2 s",
        "        say value.length",
        "    }",
        "}",
        'check("abc")',
      ].join("\n"),
    ),
    [],
  );
  // A block stores into the variable's own type.
  assert.deepEqual(
    codes(
      'function f {\n    let count = 0\n    showPermanentButton "a" {\n        count = "text"\n    }\n}\nf()',
    ),
    ["TSV041"],
  );
  // A local declared after the block is not visible in it, and a block's own variable may not hide a shared one.
  assert.deepEqual(
    codes(
      'function f {\n    showPermanentButton "a" {\n        say later\n    }\n    let later = 1\n}\nf()',
    ),
    ["TSV002"],
  );
  assert.deepEqual(
    compileSource(
      'function f {\n    let x = 1\n    showPermanentButton "a" {\n        let x = 2\n    }\n}\nf()\nexit',
    ).diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
    [
      [
        "TSV001",
        "'x' is already declared on line 2. To give it another value, leave out 'let'. For a second variable, choose another name.",
      ],
    ],
  );
  // A function called from a block sees its own names, not the block's.
  assert.deepEqual(
    codes(
      'function helper {\n    say n\n}\nfunction f {\n    let n = 1\n    showPermanentButton "a" {\n        helper()\n    }\n}\nf()',
    ),
    ["TSV002"],
  );
});

test("a block's own variable may have the name of a variable that its file declares later", async () => {
  const { events } = await playContinued(
    [
      "timer async 1 ms {",
      '    let colour = "red"',
      '    timer async 1 ms { say "inner ${colour}", instant }',
      "    wait 5 ms",
      '    for i in 1..=2 { say "${i} ${colour}", instant }',
      "}",
      "wait 20 ms",
      'let colour = "blue"',
      "let i = 7",
      'say "${i} ${colour}", instant',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(said(events), ["1 red", "2 red", "inner red", "7 blue"]);
});

/** The codes and messages that a script gets. */
function found(source: string): [string, string][] {
  return compileSource(source).diagnostics.map(({ code, message }) => [code, message]);
}

test("a block's own variable may not have a name that the block sees in its file", () => {
  assert.deepEqual(
    found("let x = 1\ntimer async 1 s { timer async 1 s { let x = 2 } }\nexit").map(
      ([code]) => code,
    ),
    ["TSV001"],
  );
});

test("a block does not see a variable that its file declares after creating it", () => {
  const codes = (source: string): string[] => found(source).map(([code]) => code);
  assert.deepEqual(codes('showPermanentButton "a" { later = 2 }\nlet later = 1\nexit'), ["TSV003"]);
  assert.deepEqual(found('showPermanentButton "a" { later() }\nlet later = 1\nexit'), [
    ["TSV019", "'later' is a variable, not a callable function."],
  ]);
  for (const source of [
    // The block of a top-level `let` sees that variable (V30 §27).
    "let t = timer(duration: 1 s, async: true, repeat: true) { timer async 1 ms { t.stop() } }\nexit",
    // A function sees every top-level variable of its file, and so does a block it creates.
    "function f { timer async 1 s { say later } }\nlet later = 1\nf()\nexit",
    // Globals, functions and labels stand for the whole file.
    "timer async 1 s {\n    f(g)\n    goto done\n}\nglobal g = 1\nfunction f(n) { say n }\nlabel done\nexit",
  ])
    assert.deepEqual(codes(source), [], source);
});

test("a block that uses a variable declared below it is told to move that one or to use a function", () => {
  const below =
    "'x' is declared below this timer, and its block sees only the variables declared above it. ";
  const inFunction =
    "Use 'x' in a function that the block calls: a function sees every variable of its file.";
  for (const [source, advice] of [
    ["timer async 1 s { say x }\nconst x = 1\nexit", "Move 'const x' to just above line 1."],
    [
      "let on = true\nif on {\n    timer async 1 s {\n        timer async 1 s { say x }\n    }\n}\nlet x = -1\nexit",
      "Move 'let x' to just above line 2.",
    ],
    ["let a = 1\ntimer async 1 s { say x }\na = 2\nlet x = a\nexit", inFunction],
    ["timer async 1 s { say x }\ntimer async 1 s { let x = 2 }\nlet x = 1\nexit", inFunction],
    ["timer async 1 s {\n    for x in [2] { say x }\n    say x\n}\nlet x = 1\nexit", inFunction],
    // A goto to the label comes back with the last round's value, which a moved `let` would set anew too soon.
    ["label again\ntimer async 1 s { say x }\nlet x = 1\nexit", inFunction],
  ] as const)
    assert.deepEqual(found(source), [["TSV002", below + advice]], source);
  assert.deepEqual(found('playAudio async "a" { finish { say x } }\nlet x = 1\nexit'), [
    [
      "TSV002",
      "'x' is declared below this block's sound or video, and the block sees only the variables declared above it. Move 'let x' to just above line 1.",
    ],
  ]);
  // A constant cannot change wherever it stands, so to move it would not help.
  assert.deepEqual(
    found("timer async 1 s { x += 1 }\nconst x = 1\nexit").map(([code]) => code),
    ["TSV004"],
  );
  // A block that declares the name itself, further down, does not know that one yet, also for a store.
  const own =
    "'x' is declared on line 4, below this line. Only what stands below its declaration knows it.";
  assert.deepEqual(
    found("timer async 1 s {\n    say x\n    x = 3\n    let x = 2\n}\nconst x = 1\nexit"),
    [
      ["TSV002", `Unknown variable 'x'. ${own}`],
      ["TSV003", `Cannot assign to unknown variable 'x'. ${own}`],
    ],
  );
});
