import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { freshPlay, playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Messages that change in place (V30 §37 "Updatable messages", `docs/runtime/INTERACTIONS.md#message-handles`): a `say`
 * used as a value gives a `messageHandle`, whose `.text` reads and replaces the message's text.
 */

function messageTexts(events: readonly GeneratedEvent[]): string[][] {
  const messages = new Map<number, string[]>();
  for (const event of events) {
    if (event.kind === "say") messages.set(event.sequence, [event.text]);
    else if (event.kind === "messageUpdated") messages.get(event.messageId)!.push(event.text);
    else if (event.kind === "messageRemoved") messages.get(event.messageId)!.push("<removed>");
  }
  return [...messages.values()];
}

function lines(...source: string[]): string {
  return source.join("\n");
}

const liveMessages = (session: GeneratedRuntimeSession) =>
  session.inspectState().state.liveMessages;

/** `source`'s fresh session run to its first stop: its events, and the session to go on with. */
async function started(source: string) {
  const { session, restore } = await freshPlay(source);
  return { session, restore, events: [...session.run().events] };
}

/** The events of observing `nowMs` and running on. */
function at(session: GeneratedRuntimeSession, nowMs: number): GeneratedEvent[] {
  return [...session.observeTime(nowMs, []).events, ...session.run().events];
}

test("a say's handle reads its markup source and replaces or appends its text in place, through every copy", () => {
  const result = playValid(
    lines(
      'let line = say "*Waiting*.", instant',
      "let other = line",
      'line.text += "."',
      'other.text = "**Ready**"',
      'line.text = "**Ready**"',
      'line.text = ""',
      "say other.text, instant",
      'say "${line == other}", instant',
      "exit",
    ),
  );
  assert.equal(result.status, "halted");
  const [shown, ...updates] = result.events.filter(
    (event) => event.kind === "say" || event.kind === "messageUpdated",
  );
  assert.equal(shown?.kind, "say");
  // An unchanged text is no update; the empty text keeps the message.
  assert.deepEqual(
    updates.map((event) => [
      event.kind,
      event.kind === "messageUpdated" && event.messageId,
      event.text,
    ]),
    [
      ["messageUpdated", shown!.sequence, "Waiting.."],
      ["messageUpdated", shown!.sequence, "Ready"],
      ["messageUpdated", shown!.sequence, ""],
      ["say", false, ""],
      ["say", false, "true"],
    ],
  );
  const appended = updates[0]!;
  assert.ok(appended.kind === "messageUpdated");
  // The appended source is parsed whole, so the emphasis of the original text stays.
  assert.deepEqual(appended.content, {
    kind: "messageMarkup",
    visibleText: "Waiting..",
    blocks: [
      {
        kind: "paragraph",
        lines: [
          {
            text: "Waiting..",
            spans: [{ kind: "italic", start: 0, end: 7, depth: 0 }],
            ending: "",
          },
        ],
      },
    ],
  });
});

test("each run of a say value shows its own message, and a handle shows as its identity", () => {
  const result = playValid(
    lines(
      "let shown: messageHandle[] = []",
      "repeat 2 {",
      '    shown.add(say("Count", instant))',
      "}",
      'shown[1].text += ": 2"',
      "say shown[0], instant",
      "exit",
    ),
  );
  assert.equal(result.status, "halted");
  assert.deepEqual(messageTexts(result.events), [
    ["Count"],
    ["Count", "Count: 2"],
    [`<message ${result.events.find((event) => event.kind === "say")!.sequence}>`],
  ]);
});

test("a say value works wherever a value does, in source order, and one that does not run shows nothing", () => {
  const result = playValid(
    lines(
      "function shown(first: messageHandle, second: messageHandle) {",
      '    first.text += " 1"',
      "    return second",
      "}",
      'let last = shown(say("A", instant), say bubble() ("B", instant))',
      'last.text += " 2"',
      'if false and say("Never", instant) == last {',
      "}",
      "function made: messageHandle {",
      '    return say "Returned", instant',
      "}",
      "let returned = made()",
      'returned.text = "Returned!"',
      "exit",
    ),
    // The say on the right of `and` warns that it runs only when the left side is true.
    { warnings: ["TSV077"] },
  );
  assert.equal(result.status, "halted");
  assert.deepEqual(messageTexts(result.events), [
    ["A", "A 1"],
    ["B", "B 2"],
    ["Returned", "Returned!"],
  ]);
});

test("the importer's growing dots and stroke counter play and resume alike at every stop", async () => {
  const dots = lines(
    'let waiting = say "Waiting.", instant',
    "repeat 2 {",
    "    wait 1 s",
    '    waiting.text += "."',
    "}",
    "exit",
  );
  const counter = lines(
    "let count: integer = 0",
    'let strokes = say "Strokes: 0", instant',
    "repeat 3 {",
    "    wait 1 s",
    "    count += 1",
    '    strokes.text = "Strokes: ${count}"',
    "}",
    "exit",
  );
  const played = await playContinued(dots, { scenarioName: "growing dots" });
  assert.deepEqual(messageTexts(played.events), [["Waiting.", "Waiting..", "Waiting..."]]);
  const counted = await playContinued(counter, { scenarioName: "stroke counter" });
  const [strokes] = messageTexts(counted.events);
  assert.deepEqual(strokes, ["Strokes: 0", "Strokes: 1", "Strokes: 2", "Strokes: 3"]);
});

test("a method on a message's text keeps the text read before its arguments run, also across a wait", async () => {
  // The method's receiver is prepared before the argument waits, so the wait's stop lies in between.
  const prepared = await playContinued(
    lines(
      "function later {",
      "    wait 1 ms",
      '    return "B"',
      "}",
      'let line = say "A", instant',
      'say line.text.replace("A", later()), instant',
      "exit",
    ),
    { scenarioName: "prepared message text" },
  );
  assert.deepEqual(messageTexts(prepared.events), [["A"], ["B"]]);
  // An argument that changes the text does not change the receiver read before it, as for a text variable.
  const result = playValid(
    lines(
      "function later(message: messageHandle) {",
      '    message.text = "X"',
      '    return "B"',
      "}",
      'let line = say "A", instant',
      'say line.text.replace("A", later(line)), instant',
      "exit",
    ),
  );
  assert.deepEqual(messageTexts(result.events), [["A", "X"], ["B"]]);
});

test("an append reads the text before its value waits, so a change made meanwhile is replaced", async () => {
  const { session, events } = await started(
    lines(
      'let line = say "Ready", instant',
      'let tick = timer(duration: 1 s, async: true, display: "hidden") {',
      '    line.text = "Changed by the timer"',
      "}",
      'line.text += askText "Add what?"',
      "exit",
    ),
  );
  events.push(...at(session, 1_000));
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  const answered = session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: action.interactionKind,
    payload: { kind: "submittedText", submittedText: "!" },
  });
  events.push(...answered.events, ...session.run().events);
  assert.deepEqual(messageTexts(events)[0], ["Ready", "Changed by the timer", "Ready!"]);
});

test("a text write after a paced say waits for its reading time and starts no pacing of its own", async () => {
  const { session, events } = await started(
    lines('let line = say "Waiting", 2 s', 'line.text = "Ready"', 'say "Next", 1 s', "exit"),
  );
  assert.equal(session.view().status, "waiting");
  assert.deepEqual(messageTexts(events), [["Waiting"]]);
  const gate = session.view().foregroundAction;
  assert.ok(gate?.kind === "chatPacingGate");
  assert.equal(gate.deadlineMs, 2_000);

  assert.deepEqual(
    at(session, 2_000).flatMap((event) =>
      event.kind === "messageUpdated" || event.kind === "say"
        ? [`${event.kind} ${event.text}`]
        : [],
    ),
    ["messageUpdated Ready", "say Next"],
  );
  // The next message's second starts when the first message's reading time ends.
  const next = session.view().foregroundAction;
  assert.ok(next?.kind === "chatPacingGate");
  assert.equal(next.deadlineMs, 3_000);
});

test("remove() takes a message out of the conversation; its text stays readable, and nothing changes it any more", () => {
  const result = playValid(
    lines(
      'let line = say "*Waiting*", instant',
      "let other = line",
      'say "Next", instant',
      "line.remove()",
      'say "${line.text} ${line == other}", instant',
      'other.text = "Changed"',
      "let all = [other]",
      'all[0].text = "Changed"',
      "other.remove()",
      "say line, instant",
      "exit",
    ),
  );
  assert.equal(result.status, "halted");
  // Removing it again, through any copy, does nothing; a text write changes nothing and reports a developer warning,
  // whose advice names the handle as written, or `line` without a name.
  assert.deepEqual(messageTexts(result.events), [
    ["Waiting", "<removed>"],
    ["Next"],
    ["Waiting true"],
    ["<message 1>"],
  ]);
  const removal = result.events.find((event) => event.kind === "messageRemoved");
  assert.ok(removal?.kind === "messageRemoved");
  assert.equal(removal.span.start.line, 3);
  assert.deepEqual(
    result.events.flatMap((event) =>
      event.kind === "developerWarning"
        ? [`${event.code} ${event.span.start.line} ${event.message}`]
        : [],
    ),
    [
      `TSW010 5 This message was removed, so its text does not change. Show a new message with say instead. To keep a message you want to change later, empty it with 'other.text = ""' instead of removing it.`,
      `TSW010 7 This message was removed, so its text does not change. Show a new message with say instead. To keep a message you want to change later, empty it with 'line.text = ""' instead of removing it.`,
    ],
  );
});

test("a removed message stays removed across a save, and its handle keeps its rules", async () => {
  const { session, restore } = await started(
    lines(
      'let line = say "Waiting", instant',
      "line.remove()",
      "wait 1 s",
      'line.text = "Changed"',
      "line.remove()",
      'say "${line.text}", instant',
      "exit",
    ),
  );
  assert.deepEqual(liveMessages(session), [{ messageId: 1, sourceText: "Waiting", removed: true }]);
  const restored = restore(session.exportSave());
  assert.deepEqual(restored.inspectState(), session.inspectState());
  const direct = at(session, 1_000);
  assert.deepEqual(at(restored, 1_000), direct);
  assert.deepEqual(restored.inspectState(), session.inspectState());
  assert.deepEqual(
    direct.flatMap((event) =>
      event.kind === "actionCompleted" && event.settlement.actionKind === "delay"
        ? []
        : [event.kind === "say" ? event.text : event.kind],
    ),
    ["developerWarning", "Waiting", "exit"],
  );
});

test("remove() after a paced say waits for its reading time and starts no pacing of its own", async () => {
  const { session, events } = await started(
    lines('let line = say "Waiting", 2 s', "line.remove()", 'say "Next", 1 s', "exit"),
  );
  assert.deepEqual(messageTexts(events), [["Waiting"]]);
  assert.deepEqual(
    at(session, 2_000).flatMap((event) =>
      event.kind === "messageRemoved" || event.kind === "say" ? [event.kind] : [],
    ),
    ["messageRemoved", "say"],
  );
  // The next message's second starts when the first message's reading time ends.
  const next = session.view().foregroundAction;
  assert.ok(next?.kind === "chatPacingGate");
  assert.equal(next.deadlineMs, 3_000);
});

test("removing messages resumes equivalently at every stop, also from a timer block during a reading time", async () => {
  await playContinued(
    lines(
      'let first = say "First", instant',
      'let counter = say "Count: 0", instant',
      "let count = 0",
      'let tick = timer(duration: 1 s, async: true, display: "hidden", repeat: true) {',
      "    count += 1",
      "    if count == 2 {",
      "        first.remove()",
      "    }",
      '    counter.text = "Count: ${count}"',
      "}",
      'say "A paced message while the timer runs.", 3 s',
      "tick.stop()",
      "counter.remove()",
      'say "${first.text} ${counter.text}"',
      "exit",
    ),
    { scenarioName: "removed messages" },
  );
});

test("remove() takes no arguments (V30 §37), with the code a permanent button's remove(1) has", () => {
  assert.deepEqual(
    compileSource(
      lines('let line = say "Waiting", instant', "line.remove(1)", "exit"),
    ).diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`),
    ["TSV020 remove() takes no arguments, received 1."],
  );
});

test("a say value gives its handle when its message is shown and keeps it through its reading time", async () => {
  const { session, events, restore } = await started(
    lines('say "First", 1 s', 'let line = say "Second", 2 s', 'line.text += "!"', "exit"),
  );
  assert.equal(session.view().status, "waiting");
  assert.deepEqual(messageTexts(events), [["First"]]);
  assert.deepEqual(liveMessages(session), []);

  assert.deepEqual(messageTexts(at(session, 1_000)), [["Second"]]);
  assert.equal(session.view().foregroundAction?.kind, "chatPacingGate");
  assert.equal(liveMessages(session).length, 1);
  const restored = restore(session.exportSave());

  const released = at(session, 3_000);
  assert.deepEqual(at(restored, 3_000), released);
  assert.deepEqual(restored.inspectState(), session.inspectState());
  assert.equal(session.view().status, "halted");
  assert.deepEqual(
    released.flatMap((event) => (event.kind === "messageUpdated" ? [event.text] : [])),
    ["Second!"],
  );
});

test("an instant say after a paced say waits for its reading time, then gives its handle at once", async () => {
  const { session, events } = await started(
    lines('say "First", 1 s', 'let line = say "Now", instant', 'line.text += "!"', "exit"),
  );
  assert.deepEqual(messageTexts(events), [["First"]]);
  const result = at(session, 1_000);
  assert.equal(session.view().status, "halted");
  assert.deepEqual(messageTexts(result), [["Now", "Now!"]]);
});

test("message handles resume equivalently at every stop, through waits, a timer block, and pacing", async () => {
  for (const pacing of ["instant", "1 s"]) {
    await playContinued(
      lines(
        "let count = 0",
        `let dots = say("Waiting.", ${pacing})`,
        `let strokes = say "Strokes: 0", ${pacing}`,
        'let tick = timer(duration: 1 s, async: true, display: "hidden", repeat: true) {',
        "    count += 1",
        '    strokes.text = "Strokes: ${count}"',
        "}",
        "repeat 2 {",
        "    wait 1 s",
        '    dots.text += "."',
        "}",
        "wait 1500 ms",
        "tick.stop()",
        'dots.text = "Done after ${randomInteger(1..=6)}"',
        "say strokes.text",
        "exit",
      ),
      { scenarioName: `message handles, pacing ${pacing}` },
    );
  }
});

test("a public operation drops the messages no handle reaches, and keeps those a value still holds", () => {
  const ending = playValid(
    lines(
      "let kept = []",
      "function show {",
      '    let shown = say "Local", instant',
      "}",
      "function keep {",
      '    kept.add({ line: say("Kept", instant) })',
      "}",
      "show()",
      "keep()",
      'let gone = [say("Removed", instant)]',
      "gone.removeFirst()",
      'let captured = [say("Captured", instant)]',
      'let tick = timer(duration: 1 s, async: true, display: "hidden") {',
      '    captured[0].text = "Changed"',
      "}",
      "captured.removeFirst()",
      "wait 1 ms",
      "exit",
    ),
  );
  const ids = new Map(
    ending.events.flatMap((event) => (event.kind === "say" ? [[event.text, event.sequence]] : [])),
  );
  // Removing the only handle from the list the timer's block shares with the file leaves nothing to reach it.
  assert.deepEqual(liveMessages(ending.session), [
    { messageId: ids.get("Kept")!, sourceText: "Kept" },
  ]);
});

test("a handle that a timer block shares keeps its message while the block can still run", async () => {
  const { session, events } = await started(
    lines(
      "function start {",
      '    let line = say "Waiting", instant',
      '    timer(duration: 1 s, async: true, display: "hidden") {',
      '        line.text += "!"',
      "    }",
      "}",
      "start()",
      "wait 2 s",
      "exit",
    ),
  );
  assert.equal(session.view().status, "waiting");
  assert.equal(liveMessages(session).length, 1);
  assert.deepEqual(messageTexts([...events, ...at(session, 1_000)]), [["Waiting", "Waiting!"]]);
  // Once the block has run, nothing reaches the message.
  assert.deepEqual(liveMessages(session), []);
});

test("a write the compiler cannot check fails at runtime before it changes the message", () => {
  // Parameters without a type leave the receiver and value to the runtime.
  for (const [write, code] of [
    ['setColor(line, "red")', "TSV043"],
    ["say colorOf(line)", "TSR017"],
    ['callOn(line, "stop")', "TSR016"],
    ['callOn(line, "remove", 1)', "TSR028"],
  ] as const) {
    const result = playValid(
      lines(
        "function callOn(message, method, argument = null) {",
        '    if method == "stop" {',
        "        message.stop()",
        "    } else {",
        "        message.remove(argument)",
        "    }",
        "}",
        "function setColor(message, color) {",
        "    message.color = color",
        "}",
        "function colorOf(message) {",
        "    return message.color",
        "}",
        'let line = say "Kept", instant',
        write,
        "exit",
      ),
    );
    assert.equal(result.status, "failed", write);
    assert.equal(result.failure?.code, code, write);
    assert.deepEqual(messageTexts(result.events), [["Kept"]], write);
    assert.deepEqual(
      liveMessages(result.session).map((message) => message.sourceText),
      ["Kept"],
      write,
    );
  }
});

test("handles go with globals and callers across files, and a file's own handles end with it", async () => {
  const files = [
    {
      path: "main.tease",
      source: lines(
        "global kept: messageHandle[] = []",
        'let local = say "Local", instant',
        'kept.add(say("Global", instant))',
        'call "other.tease"',
        'local.text += "!"',
        'goto "last.tease"',
      ),
    },
    {
      path: "other.tease",
      source: lines('kept[0].text += "+"', 'let mine = say "Other", instant', "end"),
    },
    { path: "last.tease", source: lines('kept[0].text += "#"', "wait 1 s", "exit") },
  ];
  const compiled = compileProject(files);
  assert.deepEqual(compiled.diagnostics, []);
  const session = createFreshGeneratedSession(
    await loadPlay(compiled.plan!, generateJavaScript(compiled.plan!)),
    { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 },
  );
  const { events } = session.run();
  assert.equal(session.view().status, "waiting");
  assert.deepEqual(messageTexts(events), [
    ["Local", "Local!"],
    ["Global", "Global+", "Global+#"],
    ["Other"],
  ]);
  // Only the global list still reaches a message once main's activation and the call have ended.
  assert.deepEqual(
    liveMessages(session).map((message) => message.sourceText),
    ["Global+#"],
  );
  await playContinued(files, { scenarioName: "message handles across files" });
});
