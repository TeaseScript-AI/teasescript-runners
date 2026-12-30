import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource, type ProjectSourceFile } from "../../src/compiler.js";
import { parse } from "../../src/parser.js";
import type { PermanentButtonPressOutcome } from "../../src/playback.js";
import {
  observePlayerRuntimeTime,
  pressPlayerRuntimePermanentButton,
  type PlayerEvent,
} from "../../player/runtime/runtime-adapter.js";
import type { GeneratedPlayerRunner, HeldBuild } from "../../player/runtime/generated-runner.js";
import { playerRuntimePermanentButtons } from "../../player/runtime/runtime-view.js";
import { generatedRunner, generatedStart, saveOf } from "../helpers/player/generated-builds.js";
import { servedPlay } from "../helpers/player/served-play.js";
import { skipping } from "../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** Immediate reading times, as the plays of this file take them. */
const IMMEDIATE = { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

/** Drives a generated session with clicks, answers, and time, restoring its save before and after each run. */
class Session {
  readonly held: HeldBuild;
  runner: GeneratedPlayerRunner;
  readonly events: PlayerEvent[];

  private constructor(
    held: HeldBuild,
    runner: GeneratedPlayerRunner,
    events: readonly PlayerEvent[],
  ) {
    this.held = held;
    this.runner = runner;
    this.events = [...events];
  }

  /** A session of `source` after its first run. */
  static async of(source: string | readonly ProjectSourceFile[]): Promise<Session> {
    if (typeof source !== "string") assert.deepEqual(compileProject(source).diagnostics, []);
    const { held, runner, events } = await generatedRunner(
      typeof source === "string" ? source : { files: source },
      IMMEDIATE,
    );
    const session = new Session(held, runner, events);
    session.#restore();
    return session;
  }

  get view() {
    return this.runner.view();
  }

  run(): this {
    this.#restore();
    this.events.push(...this.runner.run().events);
    this.#restore();
    return this;
  }

  at(nowMs: number): this {
    const observed = this.runner.observeTime(nowMs);
    assert.equal(observed.outcome.kind, "observed");
    this.events.push(...observed.events);
    return this.run();
  }

  /** Clicks a button without running the session; a click that is not accepted must change nothing. */
  press(buttonId: unknown): PermanentButtonPressOutcome["kind"] {
    const before = saveOf(this.runner);
    const result = this.runner.pressPermanentButton(buttonId);
    if (result.outcome.kind !== "pressed") assert.equal(saveOf(this.runner), before);
    this.events.push(...result.events);
    return result.outcome.kind;
  }

  click(buttonId: number): this {
    assert.equal(this.press(buttonId), "pressed");
    return this.run();
  }

  answer(text: string, actionId = this.view.foregroundAction?.actionId): string {
    assert.ok(actionId !== undefined);
    const result = this.runner.completeAction({
      actionId,
      actionKind: "interaction",
      interactionKind: "text",
      payload: { kind: "submittedText", submittedText: text },
    });
    this.events.push(...result.events);
    if (result.outcome.kind === "completed") this.run();
    return result.outcome.kind;
  }

  said(): string[] {
    return this.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  }

  /** The shown buttons as `text` or `text (busy)`, in creation order. */
  buttons(): string[] {
    return this.runner
      .permanentButtonProjection()
      .map((button) => `${button.text}${button.busy ? " (busy)" : ""}`);
  }

  #restore(): void {
    const save = saveOf(this.runner);
    this.runner = this.held.restore(save);
    assert.equal(saveOf(this.runner), save, "a save must round-trip exactly");
  }
}

/** The button IDs of `removed` settlements, in order. */
function removed(events: readonly PlayerEvent[]): number[] {
  return events.flatMap((event) =>
    event.kind === "actionCompleted" && event.settlement.actionKind === "permanentButton"
      ? [event.settlement.buttonId]
      : [],
  );
}

function errorCodes(source: string): string[] {
  return compileSource(source)
    .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => diagnostic.code);
}

test("clicks run their button's block while the script waits, also through a save at each wait", async () => {
  // Clicks 1 and 2 have the same text; click 2 queues while block 1 waits. Stop's goto leaves the file entry, which
  // removes every button but the persistent Pause; exit removes that too.
  const source = [
    "let count = 0",
    'showPermanentButton "Add one" {',
    "    count += 1",
    '    say "one: ${count}", instant',
    "    wait 1 s",
    "}",
    'showPermanentButton "Add one" {',
    "    count += 10",
    '    say "ten: ${count}"',
    "}",
    'showPermanentButton "Stop" {',
    "    goto stopped",
    "}",
    'showPermanentButton "Pause", persist: true {',
    '    say "paused"',
    "    wait 2 s",
    '    say "resumed"',
    "}",
    'say "waiting"',
    "wait 30 s",
    'say "never stopped"',
    "exit",
    "label stopped",
    'say "stopped at ${count}"',
    "wait 5 s",
    'say "done"',
    "exit",
  ].join("\n");
  const clicks = [1, 2, 4, 3, 4];
  const shown: string[] = [];
  const result = await servedPlay(source, {
    press: (runner, events) => {
      const buttons = runner.permanentButtonProjection();
      shown.push(buttons.map((button) => button.buttonId).join(","));
      const index = events.filter((event) => event.kind === "permanentButtonPressed").length;
      const button = buttons.find((candidate) => candidate.buttonId === clicks[index]);
      // The second click comes while the first block waits; the others once no block is queued or running.
      const view = runner.view();
      const idle = view.queuedBlocks === 0 && view.interruptions.length === 0;
      return button !== undefined && !button.busy && (idle || index === 1) ? button.buttonId : null;
    },
  });
  assert.deepEqual(
    result.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    [
      "waiting",
      "one: 1",
      "ten: 11",
      "paused",
      "resumed",
      "stopped at 11",
      "paused",
      "resumed",
      "done",
    ],
  );
  assert.deepEqual(
    result.events.flatMap((event) =>
      event.kind === "permanentButtonPressed" ? [`${event.buttonId} ${event.text}`] : [],
    ),
    ["1 Add one", "2 Add one", "4 Pause", "3 Stop", "4 Pause"],
  );
  assert.ok(shown.includes("1,2,3,4") && shown.includes("4"));
  assert.deepEqual(result.runner.permanentButtonProjection(), []);
});

test("a click interrupts a question, which returns with its identity, or a goto block abandons it", async () => {
  const session = await Session.of(
    [
      'showPermanentButton "Hint" {',
      '    say "hint"',
      "}",
      'showPermanentButton "Skip" {',
      "    goto skipped",
      "}",
      'let name = askText "Name?"',
      'say "hello ${name}"',
      "exit",
      "label skipped",
      'say "skipped"',
      "exit",
    ].join("\n"),
  );
  const question = session.view.foregroundAction;
  assert.equal(question?.kind, "interaction");
  session.click(1);
  // The question is said once; the block's output follows it, and the field returns without it.
  assert.deepEqual(session.said(), ["Name?", "hint"]);
  assert.deepEqual(session.view.foregroundAction, question);
  assert.deepEqual(
    session.events.filter(
      (event) => event.kind === "actionRequested" && event.action.kind === "interaction",
    ).length,
    1,
    "the question is not asked again",
  );
  assert.deepEqual(session.buttons(), ["Hint", "Skip"]);
  session.click(2);
  assert.deepEqual(session.said(), ["Name?", "hint", "skipped"]);
  assert.equal(session.view.status, "halted");
  assert.equal(session.answer("Bo", question!.actionId), "staleAction");
  assert.deepEqual(session.buttons(), []);
});

test("a busy, removed, unknown, early, or malformed click changes nothing", async () => {
  const session = await Session.of(
    [
      'let busy = showPermanentButton "Busy" {',
      '    say "busy", instant',
      "    wait 1 s",
      "}",
      'let gone = showPermanentButton "Gone" {',
      "}",
      "gone.remove()",
      'timer async 2 s { say "timer" }',
      "wait 10 s",
      "exit",
    ].join("\n"),
  );
  assert.equal(session.press(1), "pressed");
  assert.deepEqual(session.buttons(), ["Busy (busy)"]);
  assert.equal(session.press(1), "busy", "its click is queued");
  session.run();
  assert.equal(session.press(1), "busy", "its block runs");
  assert.equal(session.press(2), "removedButton");
  assert.equal(session.press(3), "unknownButton");
  for (const malformed of [0, -1, 1.5, "1", null])
    assert.equal(session.press(malformed), "invalidPayload");
  session.at(1000);
  assert.deepEqual(session.buttons(), ["Busy"], "the button is active again once its block ends");
  // The timer's block is due and runs before any later click.
  session.events.push(...session.runner.observeTime(2000).events);
  assert.equal(session.press(1), "executionPending");
  session.run();
  assert.deepEqual(session.said(), ["busy", "timer"]);
});

test("button.remove() removes a button and its queued click, but not a block that runs", async () => {
  const session = await Session.of(
    [
      'let a = showPermanentButton "A" {',
      '    say "a"',
      "}",
      'let b = showPermanentButton "B" {',
      "    b.remove()",
      '    say "b runs on"',
      "    say b",
      "    b.remove()",
      "}",
      'showPermanentButton "Remove A" {',
      "    wait 1 s",
      "    a.remove()",
      "}",
      "say a",
      "wait 10 s",
      "exit",
    ].join("\n"),
  );
  // A's click waits behind the running Remove A block, which removes A and drops the click.
  session.click(3);
  assert.equal(session.press(1), "pressed");
  session.run().at(1000);
  assert.deepEqual(session.buttons(), ["B", "Remove A"]);
  session.click(2);
  assert.deepEqual(session.said(), [
    '<permanent button "A">',
    "b runs on",
    "<permanent button, removed>",
  ]);
  assert.deepEqual(session.buttons(), ["Remove A"]);
  assert.deepEqual(removed(session.events), [1, 2], "each removal settles its button once");
  assert.equal(session.view.status, "waiting");
});

test("button.remove() plays through a save at each wait, and removing a gone button does nothing", async () => {
  const source = [
    'let hint = showPermanentButton "Hint" {',
    "    hint.remove()",
    '    say "Count out loud.", instant',
    "}",
    'let other = showPermanentButton "Other" {',
    "}",
    "wait 2 s",
    "hint.remove()",
    "other.remove()",
    "other.remove()",
    'say "done", instant',
    "exit",
  ].join("\n");
  const result = await servedPlay(source, {
    press: (runner, events) =>
      events.some((event) => event.kind === "permanentButtonPressed")
        ? null
        : (runner.permanentButtonProjection().find((button) => button.text === "Hint")?.buttonId ??
          null),
  });
  assert.deepEqual(
    result.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["Count out loud.", "done"],
  );
  // Hint removed itself in its block; the later removals of it and of Other's second do nothing.
  assert.deepEqual(removed(result.events), [1, 2]);
  assert.deepEqual(result.runner.permanentButtonProjection(), []);
});

test("removePermanentButton(...) is a compile error that names button.remove()", () => {
  const errors = (source: string) =>
    compileSource(source).diagnostics.map(
      (diagnostic) =>
        `${diagnostic.code} ${diagnostic.span.start.line}:${diagnostic.span.start.column} ${diagnostic.message}`,
    );
  const button = 'let stop = showPermanentButton "Stop" {\n}\n';
  assert.deepEqual(errors(`${button}removePermanentButton(stop)\nexit`), [
    "TSV018 2:0 removePermanentButton(...) is replaced by the button's own remove(), like stop() on a timer. Write 'stop.remove()'.",
  ]);
  assert.deepEqual(
    errors(`${button}let buttons = [stop]\nremovePermanentButton(buttons[0])\nexit`),
    [
      "TSV018 3:0 removePermanentButton(...) is replaced by the button's own remove(), like stop() on a timer. Call remove() on the button that showPermanentButton gave, as in 'button.remove()'.",
    ],
  );
  // The name stays reserved.
  assert.deepEqual(errorCodes("let removePermanentButton = 1\nexit"), ["TSV001"]);
});

test("a button belongs to the file entry that showed it unless it persists, and exit removes every button", async () => {
  const session = await Session.of([
    {
      path: "main.tease",
      source: [
        "function offerHelp {",
        '    showPermanentButton "Help" {',
        '        say "help"',
        "    }",
        "}",
        "offerHelp()",
        'let kept = showPermanentButton "Kept",',
        "    persist: true {",
        '    say "kept"',
        "}",
        'showPermanentButton "Dropped", persist: false {',
        '    say "dropped"',
        "}",
        'call "room.tease"',
        "wait 1 s",
        'goto "hall.tease"',
      ].join("\n"),
    },
    {
      path: "room.tease",
      source: 'showPermanentButton "Room" {\n    say "room"\n}\nwait 1 s\nend',
    },
    { path: "hall.tease", source: 'showPermanentButton "Quit" {\n    exit\n}\nwait 10 s\nexit' },
  ]);
  // A function's button belongs to its caller's entry, and a call keeps the caller's buttons.
  assert.deepEqual(session.buttons(), ["Help", "Kept", "Dropped", "Room"]);
  session.click(1).click(4);
  assert.deepEqual(session.said(), ["help", "room"]);
  // The end of the called file removes its own button.
  session.at(1000);
  assert.deepEqual(session.buttons(), ["Help", "Kept", "Dropped"]);
  // A goto leaves main's entry; only the persistent button stays, and `persist: false` is the default.
  session.at(2000);
  assert.deepEqual(session.buttons(), ["Kept", "Quit"]);
  session.click(2);
  assert.deepEqual(session.said(), ["help", "room", "kept"]);
  // An exit in a block ends the session and removes every button.
  session.click(5);
  assert.equal(session.view.status, "halted");
  assert.deepEqual(session.buttons(), []);
  // Leaving an entry settles its buttons; exit only clears the session.
  assert.deepEqual(removed(session.events), [4, 1, 3]);
});

test("permanent buttons need a block, shown text, and their own identifier", () => {
  assert.deepEqual(errorCodes('showPermanentButton "Stop"\nexit'), ["TSP018"]);
  assert.deepEqual(errorCodes('showPermanentButton("Stop") {\n}\nexit'), ["TSP035"]);
  assert.deepEqual(errorCodes('showPermanentButton ["a", "b"] {\n}\nexit'), ["TSV040"]);
  assert.deepEqual(errorCodes('showPermanentButton "Stop" {\n    return 1\n}\nexit'), ["TSV033"]);
  const button = 'let stop = showPermanentButton "Stop" {\n}\n';
  assert.deepEqual(errorCodes(`${button}say "\${stop}"\nexit`), ["TSV042"]);
  assert.deepEqual(errorCodes(`${button}save stop as "button"\nexit`), ["TSV043"]);
  assert.deepEqual(errorCodes(`${button}say stop.text\nexit`), ["TSV043"]);
  assert.deepEqual(errorCodes(`${button}stop.remove(stop)\nexit`), ["TSV043"]);
  assert.deepEqual(errorCodes(`${button}stop.stop()\nexit`), ["TSV043"]);
});

test("persist is a literal option of the command, and the block line it replaces names the fix", () => {
  /** Each error as `code line:column message`; the trailing errors show that parsing recovered after the option. */
  const errors = (source: string): string[] =>
    compileSource(source)
      .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
      .map(
        (diagnostic) =>
          `${diagnostic.code} ${diagnostic.span.start.line}:${diagnostic.span.start.column} ${diagnostic.message}`,
      );
  const after = "    let = 1\n}\nlet = 2\nexit";
  const recovered = (line: number) => [
    `TSP013 ${line}:8 Expected a variable identifier after 'let'.`,
    `TSP013 ${line + 2}:4 Expected a variable identifier after 'let'.`,
  ];
  assert.deepEqual(errors(`showPermanentButton "Pause \${1 + 2}" {\n    persist: true\n${after}`), [
    "TSP035 1:4 Write 'persist:' on the command instead of in the block: 'showPermanentButton \"Pause ${1 + 2}\", persist: true {'.",
    ...recovered(2),
  ]);
  const cases: [option: string, error: string][] = [
    [
      "persist: yes",
      "TSP035 0:37 showPermanentButton option 'persist' must be the literal true or false.",
    ],
    [
      "persist: true, persist: false",
      "TSP035 0:43 Duplicate showPermanentButton option 'persist'.",
    ],
    [
      "color: true",
      "TSP035 0:28 Unknown showPermanentButton option 'color'. Its options are 'background:' and 'persist:'.",
    ],
    [
      "timeout: 5 s",
      "TSP035 0:28 Unknown showPermanentButton option 'timeout'. A permanent button stays until remove() on its handle takes it away.",
    ],
    ["persist:", "TSP012 0:37 Expected true or false after 'persist:'."],
    ["background:", "TSP012 0:40 Expected a button background colour."],
  ];
  for (const [option, error] of cases) {
    assert.deepEqual(errors(`showPermanentButton "Stop", ${option} {\n${after}`), [
      error,
      ...recovered(1),
    ]);
  }
  // A missing value also leaves a block on the next line to the button.
  assert.deepEqual(errors(`showPermanentButton "Stop", persist:\n{\n${after}`), [
    "TSP012 1:0 Expected true or false after 'persist:'.",
    ...recovered(2),
  ]);

  // Text that would take the option as its own, such as a compact choice, is grouped in the replacement, which keeps
  // the two choice options and makes the button persist.
  const [replacement] = compileSource(
    'showPermanentButton askChoice "A", "B" {\n    persist: true\n    say "clicked"\n}\nexit',
  ).diagnostics.map(
    (diagnostic) => /'(showPermanentButton .*) \{'\.$/u.exec(diagnostic.message)?.[1],
  );
  assert.equal(replacement, 'showPermanentButton (askChoice "A", "B"), persist: true');
  const [statement] = parse(`${replacement} {\n    say "clicked"\n}\nexit`).program.statements;
  assert.ok(statement?.kind === "showPermanentButtonStatement");
  assert.equal(statement.persist, true);
  assert.ok(statement.text.kind === "parenthesizedExpression");
  assert.ok(statement.text.expression.kind === "interactionExpression");
  assert.equal(statement.text.expression.options.length, 2);
});

test("a first parameter's default shows its button only when its argument is left out", async () => {
  // The buttons shown at the first wait, after both calls.
  let shown: string[] | null = null;
  const result = await servedPlay(
    [
      'let other = showPermanentButton "Other" {',
      "}",
      'function make(button = showPermanentButton "Made" {',
      '    say "made"',
      "}) {",
      "    return button",
      "}",
      "let first = make()",
      "let second = make(other)",
      "say first",
      "say second, instant",
      "wait 1 s",
      "exit",
    ].join("\n"),
    {
      press: (runner, events) => {
        shown ??= runner
          .view()
          .backgroundActions.flatMap((action) =>
            action.kind === "permanentButton" ? [action.button.text] : [],
          );
        return events.some((event) => event.kind === "permanentButtonPressed") ? null : 2;
      },
    },
  );
  assert.deepEqual(shown, ["Other", "Made"]);
  assert.deepEqual(
    result.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ['<permanent button "Made">', '<permanent button "Other">', "made"],
  );
});

test("a block a parameter default shows may change variables when the script waits", () => {
  const source = [
    "let value: number | string = 1",
    'function make(button = showPermanentButton "Text" { value = "text" }) {',
    "    return button",
    "}",
    "let made = make()",
    "if value is number {",
    "    wait 1 s",
    '    say "${value + 1}"',
    "}",
    "exit",
  ].join("\n");
  assert.deepEqual(errorCodes(source), ["TSV043"]);
});

test("a button label may be quoted inside interpolation", async () => {
  const { events } = await generatedRunner(
    'say "count ${[showPermanentButton "Hint" {}].length}"\nexit',
    IMMEDIATE,
  );
  const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  assert.deepEqual(said, ["count 1"]);
});

test("deeply nested button text is checked without exhausting the native stack", () => {
  const depth = 2_000;
  const source = `let b = ${"showPermanentButton (".repeat(depth)}"x"${") {\n}".repeat(depth)}\nexit`;
  // Every label but the innermost is a button, which cannot be shown; the checks report that instead of failing.
  assert.deepEqual([...new Set(errorCodes(source))], ["TSV042"]);
});

test("mixing permanent buttons with other values suggests no unwritable type", () => {
  // (V30 §13: a permanent button has no type name, so no union holding one can be written)
  const source = 'let b = showPermanentButton "x" {\n}\nlet values = [b, 1]\nexit';
  assert.deepEqual(
    compileSource(source).diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
    [
      [
        "TSV044",
        "This list mixes a permanent button and a whole number (integer). A list holds one type. Use values of one type in it.",
      ],
    ],
  );
});

test("a choice that mixes a permanent button with another value suggests no unwritable type", () => {
  const button = 'let b = showPermanentButton "x" {\n}\n';
  for (const source of [
    `${button}let answer = askChoice { value: b, text: "B" }, { value: 1, text: "One" }\nexit`,
  ]) {
    const mixes = compileSource(source)
      .diagnostics.filter((diagnostic) => diagnostic.code === "TSV044")
      .map((diagnostic) => diagnostic.message);
    assert.equal(mixes.length, 1, source);
    assert.match(mixes[0]!, /keep permanent buttons apart/u, source);
  }
});

test("the Playroom shows a session's buttons, inactive while their block runs, and none once it ends", async () => {
  let { session } = await generatedStart(
    'showPermanentButton "Count" {\n    wait 1 s\n}\nshowPermanentButton "Quit" {\n    exit\n}\nwait 10 s\nexit',
  );
  assert.deepEqual(playerRuntimePermanentButtons(session.state), [
    { buttonId: 1, label: "Count", busy: false },
    { buttonId: 2, label: "Quit", busy: false },
  ]);
  const counted = pressPlayerRuntimePermanentButton(session, 1);
  assert.equal(counted.outcome.kind, "pressed");
  session = counted.session;
  // The press also ran the session, which started the block.
  assert.equal(session.state.interruptions.length, 1);
  assert.equal(playerRuntimePermanentButtons(session.state)[0]!.busy, true);
  assert.equal(pressPlayerRuntimePermanentButton(session, 1).outcome.kind, "busy");
  session = pressPlayerRuntimePermanentButton(session, 2).session;
  assert.equal(session.state.status, "waiting", "the Quit click waits behind the running block");
  assert.equal(pressPlayerRuntimePermanentButton(session, 2).outcome.kind, "busy");
  session = observePlayerRuntimeTime(session, 1000).session;
  assert.equal(session.state.status, "halted");
  assert.deepEqual(playerRuntimePermanentButtons(session.state), []);
});
