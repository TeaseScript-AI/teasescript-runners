import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { isMessageMarkup, parseMessageMarkup } from "../../../src/message-markup.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** `plan`'s generated build, and a fresh session of it with `fresh`, at its default reading times unless they say. */
async function opened(plan: InstructionPlan, fresh: FreshRuntimeOptions = {}) {
  const build = await loadPlay(plan, generateJavaScript(plan));
  return {
    build,
    session: createFreshGeneratedSession(build, fresh),
    restore: (text: string) => restoreGeneratedSession(build, text),
  };
}

test("runs escapeMarkup through the protected Platform Standard Library prelude", () => {
  const compiled = compileSource(
    [
      'let dynamic = "**Mistress**"',
      'say "**Warning:** ${escapeMarkup(dynamic)}, no touching.", instant',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(compiled.diagnostics, []);
  assert.notEqual(compiled.plan, null);
  const output = playValid(
    'let dynamic = "**Mistress**"\nsay "**Warning:** ${escapeMarkup(dynamic)}, no touching.", instant\nexit',
  ).events.find((event) => event.kind === "say");
  assert.equal(output?.kind, "say");
  if (output?.kind !== "say") throw new Error("Expected authored say output.");
  assert.equal(output.text, "Warning: **Mistress**, no touching.");
  assert.equal(output.content.visibleText, output.text);
  assert.deepEqual(
    output.content.blocks[0]?.kind === "paragraph" ? output.content.blocks[0].lines[0]?.spans : [],
    [{ kind: "bold", start: 0, end: 8, depth: 0 }],
  );

  const protectedName = compileSource('let escapeMarkup = "shadow"');
  assert.ok(protectedName.semanticDiagnostics.some((diagnostic) => diagnostic.code === "TSV001"));
  assert.deepEqual(
    compileSource("say escapeMarkup(1), instant\nexit").diagnostics.map(
      (diagnostic) => diagnostic.code,
    ),
    ["TSV043"],
  );
  // `dynamic` hides the argument's type from the compiler, so the runtime check rejects it with the compiler's code.
  for (const [argument, message] of [
    [
      "1",
      "escapeMarkup(...) takes text (string), not a whole number (integer). Convert the value with the toString function first.",
    ],
    [
      "[1]",
      "escapeMarkup(...) takes text (string), not a list. Call join() on the list to combine its elements as text.",
    ],
    // `.join()` cannot join a list of lists.
    ["[[1]]", "escapeMarkup(...) takes text (string), not a list."],
    ["null", "escapeMarkup(...) takes text (string), not null."],
  ] as const) {
    const source = `function dynamic(value) { return value }\nsay escapeMarkup(dynamic(${argument})), instant\nexit`;
    const { failure } = playValid(source);
    const call = source.indexOf("escapeMarkup(");
    assert.deepEqual(
      [failure?.code, failure?.message, failure?.span.start.offset],
      ["TSV043", message, call],
      argument,
    );
  }
});

test("a parsed authored message shows once the reading time before it ends, also after a restore", async () => {
  const { session, restore } = await opened(
    compileValidPlan('say "first"\nsay "[u]**second**[/u]"\nexit'),
  );
  const reading = session.run();
  const gate = session.view().foregroundAction;
  if (gate?.kind !== "chatPacingGate") throw new Error("Expected a reading time.");
  assert.deepEqual(
    reading.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["first"],
  );

  const restored = restore(session.exportSave());
  assert.deepEqual(restored.view().foregroundAction, gate);
  restored.completeAction({
    actionId: gate.actionId,
    actionKind: "chatPacingGate",
    payload: { kind: "skip" },
  });
  const output = restored.run().events.find((event) => event.kind === "say");
  if (output?.kind !== "say") throw new Error("Expected resumed say output.");
  assert.equal(output.text, "second");
  assert.equal(output.content.visibleText, "second");
  assert.deepEqual(
    output.content.blocks[0]?.kind === "paragraph"
      ? output.content.blocks[0].lines[0]?.spans.map((span) => span.kind)
      : [],
    ["underline", "bold"],
  );

  // The gate counts the visible text only.
  const paced = (await opened(compileValidPlan('say "[color=#ff3344]x[/color]"\nexit'))).session;
  assert.equal(paced.run().events[0]?.kind, "say");
  const pacing = paced.view().foregroundAction;
  assert.equal(pacing?.kind, "chatPacingGate");
  assert.equal(pacing?.deadlineMs, 1_800);
});

test("a block-string fragment shown before a restored reading time is not evaluated or selected again", async () => {
  const { session, restore } = await opened(
    compileValidPlan(
      [
        "let evaluations = 0",
        "function fragment {",
        "  evaluations = evaluations + 1",
        '  return ["**Alpha**", "**Beta**"]',
        "}",
        'say "first", instant',
        'say """',
        "  # Selected",
        "  ${fragment()}",
        '"""',
        'say "evaluations=${evaluations}", instant',
        "exit",
      ].join("\n"),
    ),
    { seed: 0x2468_ace1 },
  );
  const waiting = session.run();
  const gate = session.view().foregroundAction;
  if (gate?.kind !== "chatPacingGate") throw new Error("Expected the block string's reading time.");
  const shown = waiting.events.filter((event) => event.kind === "say");
  assert.equal(shown.length, 2);
  const block = shown[1]!;
  assert.match(block.text, /^Selected\n(?:Alpha|Beta)$/u);
  assert.deepEqual(
    block.content.blocks.map((part) => part.kind),
    ["heading", "paragraph"],
  );
  assert.deepEqual(
    block.content.blocks[1]?.kind === "paragraph"
      ? block.content.blocks[1].lines[0]?.spans.map((span) => span.kind)
      : [],
    ["bold"],
  );
  const shownRngState = session.inspectState().state.rng.state;
  const restored = restore(session.exportSave());
  const release = {
    actionId: gate.actionId,
    actionKind: "chatPacingGate",
    payload: { kind: "skip" },
  };
  const uninterrupted = [...session.completeAction(release).events, ...session.run().events];
  const resumed = [...restored.completeAction(release).events, ...restored.run().events];
  assert.deepEqual(resumed, uninterrupted);
  assert.deepEqual(restored.inspectState(), session.inspectState());
  assert.deepEqual(
    resumed.filter((event) => event.kind === "say").map((event) => event.text),
    ["evaluations=1"],
  );
  assert.equal(restored.inspectState().state.rng.state, shownRngState);
});

test("preserves message markup in a say", () => {
  const { events, status } = playValid(
    [
      'let literal = "**dynamic**"',
      'say "# Heading\\nReusable **format** and ${escapeMarkup(literal)}"',
      "exit",
    ].join("\n"),
  );
  assert.equal(status, "halted");
  const output = events.find((event) => event.kind === "say");
  assert.equal(output?.kind, "say");
  if (output?.kind === "say") {
    assert.equal(output.text, "Heading\nReusable format and **dynamic**");
    assert.equal(isMessageMarkup(output.content), true);
  }
});

test("a repeated say shows each text's own markup, as another session and another build do", async () => {
  // One say shows these in turn: a repeat, changed text, empty, escaped and malformed markup, an earlier text again.
  const texts = [
    "**bold** start",
    "**bold** start",
    "plain words",
    "",
    "\\*escaped\\* stays",
    "[u]unclosed **mark",
    "**bold** start",
    "# Head\n- item",
  ];
  const source = `speaker vera {
    displayName: "Vera"
}
speaker anna {
    displayName: "Anna"
}
let texts = ${JSON.stringify(texts)}
let colors = ["white", "red", "white", "red", "white", "red", "white", "red"]
let paces = [0 s, 1 s, 0 s, 2 s, 0 s, 0 s, 1 s, 0 s]
let lines = []
let step = 0
for text in texts {
    if step % 2 == 0 {
        speaker vera
    } else {
        speaker anna
    }
    let line = say bubble(color: colors[step]) text, paces[step]
    lines.add(line)
    step += 1
}
lines[2].text = "changed *now*"
exit
`;
  const play = (session: GeneratedRuntimeSession) => {
    const events: GeneratedEvent[] = [];
    for (;;) {
      events.push(...session.run().events);
      const gate = session.view().foregroundAction;
      if (gate?.kind !== "chatPacingGate") break;
      events.push(...session.observeTime(gate.deadlineMs, []).events);
    }
    assert.equal(session.view().status, "halted");
    return { events, state: session.inspectState().state };
  };
  const immediate = { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
  const built = await opened(compileValidPlan(source), immediate);
  const first = play(built.session);
  const says = first.events.flatMap((event) => (event.kind === "say" ? [event] : []));
  assert.deepEqual(
    says.map((event) => event.content),
    texts.map((text) => parseMessageMarkup(text)),
  );
  for (const event of says) assert.equal(event.text, event.content.visibleText);
  // Speaker, presentation, reading time, and the message handle still come from every say.
  assert.deepEqual(
    says.map((event) => [event.speaker?.identifier, event.presentation]),
    says.map((_, index) => [index % 2 === 0 ? "vera" : "anna", says[index % 2]!.presentation]),
  );
  assert.notDeepEqual(says[0]!.presentation, says[1]!.presentation);
  assert.equal(
    first.events.filter(
      (event) => event.kind === "actionRequested" && event.action.kind === "chatPacingGate",
    ).length,
    3,
  );
  assert.deepEqual(
    first.events.flatMap((event) => (event.kind === "messageUpdated" ? [event.content] : [])),
    [parseMessageMarkup("changed *now*")],
  );
  assert.deepEqual(
    first.state.liveMessages.map((message) => [message.messageId, message.sourceText]),
    says.map((event, index) => [event.sequence, index === 2 ? "changed *now*" : texts[index]]),
  );
  // Another session of the same build, and one of a newly compiled build, show the same.
  for (const again of [
    play(createFreshGeneratedSession(built.build, immediate)),
    play((await opened(compileValidPlan(source), immediate)).session),
  ]) {
    assert.deepEqual(again.events, first.events);
    assert.deepEqual(again.state, first.state);
  }
});
