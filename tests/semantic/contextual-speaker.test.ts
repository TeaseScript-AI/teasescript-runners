import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource, type ProjectSourceFile } from "../../src/compiler.js";
import { playValid } from "../helpers/runtime/emitted-play.js";
import { Story } from "../helpers/runtime/story-session.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const VERA = 'speaker vera {\n    title: "Mistress"\n    font: "Georgia"\n}';
const NO_SPEAKER_AT_RUNTIME =
  "This message has no speaker, so 'speaker' has no value: it names none with 'as', and no default speaker is set. Give it one with 'as name', or set a default speaker with 'speaker name' before it.";

const NO_SPEAKER_AT_COMPILE =
  "This message has no speaker, so 'speaker' has no value: it names none with 'as', and the script never sets a default speaker. Give it one with 'as name', or set a default speaker with 'speaker name'.";

/** Each diagnostic as its code, message, and the source it marks. */
function diagnostics(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

/** A default speaker that only one path sets, so the compiler cannot tell whether the message has a speaker. */
function onePath(on: boolean): string {
  return `${VERA}\nlet on = ${on}\nif on {\n    speaker vera\n}`;
}

/**
 * The places a message reads `speaker` (V30 §37), by route: a `say` that evaluates its own text, one that prepares it
 * because of a call, a mode, or an option, and an interaction, which prepares its speaker apart, also `askImage`,
 * written as a call. Each read is the only `speaker` of its source, with what a `say` shows when the message has one,
 * and the warnings its source then gives.
 */
const READS: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  ['say "${speaker.title}"', ["Mistress"], ["TSV042", "TSV043"]],
  ["say speaker.title.uppercase()", ["MISTRESS"], ["TSV043", "TSV043"]],
  ['let line = say "${speaker.title}"', ["Mistress"], ["TSV042", "TSV043"]],
  ['say "Hi", speaker.title.length * 1 ms', ["Hi"], ["TSV043", "TSV043", "TSV043"]],
  [
    'function f {\n    return "!"\n}\nsay "${speaker.title}${f()}"',
    ["Mistress!"],
    ["TSV042", "TSV043"],
  ],
  ['say prose(align: "center") "${speaker.title}"', ["Mistress"], ["TSV042", "TSV043"]],
  ['say bubble(font: speaker.font) "Hi"', ["Hi"], ["TSV043"]],
  ['function g {\n    say "${speaker.title}"\n}\ng()', ["Mistress"], ["TSV042", "TSV043"]],
  ['for i in 1..=1 {\n    say "${speaker.title}"\n}', ["Mistress"], ["TSV042", "TSV043"]],
  ['showButton "${speaker.title}"', [], ["TSV042", "TSV043"]],
  ['showButton "Go", timeout: speaker.title.length * 1 s', [], ["TSV043", "TSV043", "TSV043"]],
  ['let answer = askText "${speaker.title}"', ["Mistress"], ["TSV042", "TSV043"]],
  ['let answer = askChoice "${speaker.title}", "Other"', [], ["TSV042", "TSV043"]],
  [
    'let image = askImage("Show your ${speaker.title} your setup")',
    ["Show your Mistress your setup"],
    ["TSV042", "TSV043"],
  ],
  [
    'let image = askImage(hint: "Attach a photo", message: "${speaker.title}?")',
    ["Mistress?"],
    ["TSV042", "TSV043"],
  ],
  ['let image = askImage prose(font: speaker.font) ("Hi")', ["Hi"], ["TSV043"]],
  ['let image = askImage(hint: "For your ${speaker.title}")', [], ["TSV042", "TSV043"]],
];

test("'speaker' in a message without a speaker is a runtime error, wherever the message reads it", () => {
  for (const [read, , warnings] of READS) {
    const source = `${onePath(false)}\n${read}\nexit`;
    // TSV065: the default speaker that only the path not taken sets.
    const failure = playValid(source, { warnings: [...warnings, "TSV065"] }).failure;
    assert.deepEqual(
      failure === null
        ? null
        : [
            failure.code,
            failure.message,
            source.slice(failure.span.start.offset, failure.span.end.offset),
          ],
      ["TSR071", NO_SPEAKER_AT_RUNTIME, "speaker"],
      source,
    );
  }
});

test("a message reads the default speaker that its path set", () => {
  for (const [read, shown, warnings] of READS) {
    const source = `${onePath(true)}\n${read}\nexit`;
    const result = playValid(source, { warnings });
    assert.equal(result.failure, null, source);
    assert.deepEqual(result.said, shown, source);
    // A read that shows no text is an interaction's, which then waits for the player.
    if (shown.length === 0)
      assert.equal(result.session.view().foregroundAction?.kind, "interaction", source);
  }
});

test("a default speaker set after the message does not give it one", () => {
  const result = playValid([VERA, 'say "${speaker.title}"', "speaker vera", "exit"].join("\n"), {
    warnings: ["TSV042", "TSV043"],
  });
  assert.equal(result.failure?.code, "TSR071");
  assert.deepEqual(result.said, []);
});

test("a timer or button block reads the default speaker when it runs", () => {
  const blocks = [
    'timer async 1 s {\n    say "${speaker.title}", instant\n}',
    'showPermanentButton "Kneel" {\n    say "${speaker.title.lowercase()}", instant\n}',
  ].join("\n");
  const warnings = ["TSV042", "TSV043", "TSV043", "TSV043"];
  const without = new Story(`${onePath(false)}\n${blocks}\nwait 5 s\nexit`, {
    warnings: [...warnings, "TSV065"],
  });
  without.at(1_000);
  assert.equal(without.failure?.code, "TSR071");
  const pressed = new Story(`${onePath(false)}\n${blocks}\nwait 5 s\nexit`, {
    warnings: [...warnings, "TSV065"],
  });
  assert.equal(pressed.press(1), "pressed");
  assert.equal(pressed.failure?.code, "TSR071");
  const story = new Story(`${onePath(true)}\n${blocks}\nwait 5 s\nexit`, { warnings });
  story.at(1_000);
  assert.equal(story.press(1), "pressed");
  assert.equal(story.failure, null);
  assert.deepEqual(story.said(), ["Mistress", "mistress"]);
});

test("'speaker' in a message without 'as' is a compile error when the script never sets a default speaker", () => {
  const reads = [
    ...READS.map(([read]) => read),
    'timer async 1 s {\n    say "${speaker.title}"\n}',
    'showPermanentButton "Kneel" {\n    say "${speaker.title}"\n}',
    // An ask without 'as' inside a 'say as' text is a message of its own, with the default speaker.
    'say as vera "${askText "Q ${speaker.title}"}"',
    'say as vera "${askImage("Q ${speaker.title}")}"',
    'say as vera "${askImage("Q", hint: speaker.title)}"',
  ];
  for (const read of reads) {
    const source = `${VERA}\n${read}\nexit`;
    assert.deepEqual(diagnostics(source), [["TSV063", NO_SPEAKER_AT_COMPILE, "speaker"]], source);
  }
  // Without any speaker declared, too.
  assert.deepEqual(diagnostics('say "${speaker.title}"\nexit'), [
    ["TSV063", NO_SPEAKER_AT_COMPILE, "speaker"],
  ]);
});

test("a message with 'as', and a speaker's own property, read 'speaker' without a default speaker", () => {
  const result = playValid(
    [
      'speaker vera {\n    title: "Mistress"\n    alias: speaker.title + "!"\n}',
      'say as vera "${speaker.title} ${speaker.alias}"',
      'let answer = askText as vera "${speaker.title.uppercase()}?"',
      "exit",
    ].join("\n"),
    { warnings: ["TSV043", "TSV043", "TSV042", "TSV043", "TSV042", "TSV043", "TSV043", "TSV043"] },
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["Mistress Mistress!", "MISTRESS?"]);
  const image = playValid(
    `${VERA}\nlet image = askImage as vera ("\${speaker.title}?", hint: "For \${speaker.title}")\nexit`,
    { warnings: ["TSV042", "TSV043", "TSV042", "TSV043"] },
  );
  const action = image.session.view().foregroundAction;
  assert.ok(action?.kind === "interaction" && action.ui.kind === "image");
  assert.deepEqual([image.said, action.ui.hint], [["Mistress?"], "For Mistress"]);
});

test("an askImage reads the speaker who asks, not that of a 'say as' around it", () => {
  const result = playValid(
    [
      VERA,
      'speaker guide {\n    title: "Guide"\n}',
      "speaker guide",
      'say as vera "${askImage("Show your ${speaker.title}", hint: "For your ${speaker.title}")}"',
      "exit",
    ].join("\n"),
    { warnings: ["TSV042", "TSV043", "TSV042", "TSV043"] },
  );
  assert.equal(result.failure, null);
  assert.deepEqual(
    result.events.flatMap((event) =>
      event.kind === "say" ? [[event.speaker?.identifier, event.text]] : [],
    ),
    [["guide", "Show your Guide"]],
  );
  const action = result.session.view().foregroundAction;
  assert.ok(action?.kind === "interaction" && action.ui.kind === "image");
  assert.equal(action.ui.hint, "For your Guide");
});

test("'speaker' next to an askImage call, outside its arguments, is no message's speaker", () => {
  const source = `${VERA}\nspeaker vera\nlet image = askImage("Q") + speaker.title\nexit`;
  assert.deepEqual(diagnostics(source), [["TSV002", "Unknown variable 'speaker'.", "speaker"]]);
});

test("a default speaker set anywhere in the package leaves 'speaker' to the runtime", () => {
  const main = (setter: string): ProjectSourceFile => ({
    path: "main.tease",
    source: [VERA, setter, 'say "${speaker.title}"', "exit"].join("\n"),
  });
  const elsewhere: readonly (readonly ProjectSourceFile[])[] = [
    // In another file, which nothing starts here, in a function, or in a block that may not run.
    [main(""), { path: "cast.tease", source: "speaker vera\nend" }],
    [main("function cast {\n    speaker vera\n}")],
    [main("timer async 1 s {\n    speaker vera\n}")],
  ];
  for (const files of elsewhere) {
    const compiled = compileProject(files);
    assert.notEqual(compiled.plan, null, JSON.stringify(files));
    assert.deepEqual(
      compiled.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
      [
        ["main.tease", "TSV042"],
        ["main.tease", "TSV043"],
        ...(files.length > 1 ? [["cast.tease", "TSV065"]] : []),
      ],
      JSON.stringify(files),
    );
  }
});
