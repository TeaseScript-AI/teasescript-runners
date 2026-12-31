import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileSource } from "../../src/compiler.js";
import {
  BUTTON_TEXT_MESSAGE,
  buttonBackgroundMessage,
  buttonPropertyMessage,
  CHOICE_TEXT_MESSAGE,
  choicePropertyMessage,
} from "../../src/choice-rules.js";
import { normalizeColor } from "../../src/color.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import {
  activatePlayerRuntimeButton,
  createGeneratedPlayerSession,
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  playerRuntimeKeptStateJson,
  selectPlayerRuntimeChoice,
  submitPlayerRuntimeComposer,
} from "../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeForeground,
  playerRuntimePermanentButtons,
} from "../../player/runtime/runtime-view.js";
import {
  buildOfPlan,
  generatedStart,
  heldBuildOf,
  restoredFrom,
} from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/player-refusals.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";

const test = skipping(baseTest, import.meta.url);

const colours = ["gold", "oklch(0.7 0.18 45)"];

test("authored CSS backgrounds cross source, runtime, adapter and checkpoint for both button kinds", async () => {
  for (const colour of colours) {
    const literal = JSON.stringify(colour);
    const source = `let answer = askChoice yes: { text: "Yes", background: ${literal} }, no: "No"\nshowButton "Continue", background: ${literal}\nsay answer, instant\nexit`;
    const plan = compileValidPlan(source);
    assert.equal(validateInstructionPlan(plan).valid, true);
    const held = await heldBuildOf(buildOfPlan(plan));
    let session = createGeneratedPlayerSession(held.fresh({}));
    assert.equal(session.state.status, "waiting", colour);
    held.readSave(playerRuntimeKeptStateJson(session));
    const foreground = playerRuntimeForeground(session);
    assert.equal(foreground?.kind, "choose");
    if (foreground?.kind !== "choose") throw new Error("Expected choices");
    assert.equal(foreground.options[0]!.authoredFill, normalizeColor(colour));
    assert.equal(foreground.options[1]!.authoredFill, undefined);
    const restored = restoredFrom(held, createPlayerRuntimeRestorePoint(session));
    assert.deepEqual(playerRuntimeForeground(restored), foreground);
    const direct = selectPlayerRuntimeChoice(session, foreground.options[0]!.id)!;
    const resumed = selectPlayerRuntimeChoice(restored, foreground.options[0]!.id)!;
    assert.equal(direct.outcome.kind, "completed");
    assert.equal(
      playerRuntimeKeptStateJson(resumed.session),
      playerRuntimeKeptStateJson(direct.session),
    );
    session = resumed.session;
    assert.deepEqual(playerRuntimeForeground(session), {
      kind: "show-button",
      label: "Continue",
      accessibleName: "Continue",
      authoredFill: normalizeColor(colour),
    });
    const buttonRestored = restoredFrom(held, createPlayerRuntimeRestorePoint(session));
    assert.deepEqual(playerRuntimeForeground(buttonRestored), playerRuntimeForeground(session));
    const activated = activatePlayerRuntimeButton(session)!.session;
    assert.equal(
      playerRuntimeKeptStateJson(activated),
      playerRuntimeKeptStateJson(activatePlayerRuntimeButton(buttonRestored)!.session),
    );
    assert.equal(activated.state.status, "halted");
  }
});

/** `button`, as written after either command, in a script of its own after `before`. */
const commands = (button: string, before = ""): readonly string[] => [
  `${before}showButton ${button}\nexit`,
  `${before}showPermanentButton ${button} { say "Clicked." }\nwait 1 s\nexit`,
];

test("showButton and showPermanentButton take a text or a button object, whose own colour wins, also restored", async () => {
  const held = 'let held = { text: "Stop", background: "gold" }\n';
  const palette = '{ day: "gold", night: "navy" }.day';
  const cases: readonly (readonly [readonly string[], label: string, colour: string | null])[] = [
    // (`showButton`'s text and colour: the test above)
    [commands('"Stop", background: "firebrick"').slice(1), "Stop", "firebrick"],
    [commands('{ text: "Stop", background: "#336699" }'), "Stop", "#336699"],
    [commands("{ text: 5 }"), "5", null],
    [commands('held, background: "firebrick"', held), "Stop", "gold"],
    [commands(`"Stop", background: ${palette}`), "Stop", "gold"],
  ];
  for (const [sources, label, colour] of cases)
    for (const source of sources) {
      const permanent = source.includes("showPermanentButton");
      const { held: build, session } = await generatedStart(source);
      const restored = restoredFrom(build, createPlayerRuntimeRestorePoint(session));
      for (const shown of [session, restored]) {
        const foreground = playerRuntimeForeground(shown);
        assert.equal(foreground?.kind === "show-button", !permanent, source);
        const face =
          foreground?.kind === "show-button"
            ? foreground
            : playerRuntimePermanentButtons(shown.state)[0];
        assert.deepEqual(
          [face?.label, face?.authoredFill],
          [label, colour === null ? undefined : normalizeColor(colour)],
          source,
        );
      }
    }
});

test("a button object that a variable brings warns, and stops the script in the words of the compile error", async () => {
  for (const [button, message] of [
    ['{ text: "Go", background: 5 }', buttonBackgroundMessage("5")],
    ['{ text: "Go", value: 1 }', buttonPropertyMessage("value")],
  ])
    for (const source of commands("held", `let held = ${button}\n`)) {
      assert.deepEqual(
        compileSource(source).diagnostics.map(({ code, severity }) => [code, severity]),
        [["TSV078", "warning"]],
        source,
      );
      const { session } = await generatedStart(source);
      assert.deepEqual(
        [session.state.failure?.code, session.state.failure?.message],
        ["TSR052", message],
        source,
      );
    }
});

test("computed choice objects preserve source evaluation order, typed matching and captured colours", async () => {
  const source = `
let order = ""
function record(value) {
  order = "${"${order}"}${"${value}"}"
  return value
}
let option = { text: record("First"), background: record("red") }
let answer = askChoice option, { background: record("gold"), text: record("Second") }
showButton record("Continue"), background: record("blue")
say order, instant
say answer, instant
exit
`;
  const { held, session: started } = await generatedStart(source);
  let session = started;
  assert.equal(session.state.status, "waiting");
  session = restoredFrom(held, createPlayerRuntimeRestorePoint(session));
  const choices = playerRuntimeForeground(session);
  assert.equal(choices?.kind, "choose");
  if (choices?.kind !== "choose") throw new Error("Expected choices");
  assert.deepEqual(
    choices.options.map((option) => [option.label, option.authoredFill]),
    [
      ["First", normalizeColor("red")],
      ["Second", normalizeColor("gold")],
    ],
  );
  const submission = submitPlayerRuntimeComposer(session, "Second")!;
  assert.equal(submission.outcome.kind, "completed");
  session = restoredFrom(held, createPlayerRuntimeRestorePoint(submission.session));
  const button = playerRuntimeForeground(session);
  assert.equal(button?.kind === "show-button" ? button.authoredFill : null, normalizeColor("blue"));
  session = activatePlayerRuntimeButton(session)!.session;
  assert.equal(session.state.status, "halted");
  assert.deepEqual(
    session.transcriptEntries.map((entry) => entry.text),
    ["Second", "Continue", "FirstredgoldSecondContinueblue", "Second"],
  );
});

test("invalid and transparent authored backgrounds fail statically or before publishing a computed interaction", async () => {
  // Refused as an invalid choice, TSV029 (docs/DIAGNOSTICS.md), for the row's own rule (`choice-rules.ts`); each
  // source ends with `exit`, so a missing ending is no refusal of it.
  const refused = (source: string, rule: (message: string) => boolean) => {
    const { plan, diagnostics } = compileSource(source);
    assert.equal(plan, null, source);
    assert.deepEqual(
      diagnostics.map((diagnostic) => diagnostic.code),
      ["TSV029"],
      source,
    );
    assert.ok(rule(diagnostics[0]!.message), `${source}: ${diagnostics[0]!.message}`);
  };
  const background = buttonBackgroundMessage("").split(", but")[0]!;
  for (const colour of [
    "transparent",
    "#1234",
    "#12345680",
    "rgb(10 20 30 / 0.5)",
    "var(--accent)",
    "not-a-colour",
    "rood",
  ]) {
    const literal = JSON.stringify(colour);
    // (one colour for the permanent button: the check of the colour itself is shared)
    const permanent = (source: string) => (colour === "rood" ? [source] : []);
    for (const source of [
      `showButton "Continue", background: ${literal}\nexit`,
      ...permanent(`showPermanentButton { text: "Stop", background: ${literal} } { exit }\nexit`),
      `let answer = askChoice [{ text: "Yes", background: ${literal} }]\nexit`,
    ])
      refused(source, (message) => message.startsWith(background));
    const fill = `function fill { return ${literal} }\n`;
    for (const source of [
      `${fill}showButton "Continue", background: fill()\nexit`,
      ...permanent(`${fill}showPermanentButton "Stop", background: fill() { exit }\nexit`),
      `${fill}let answer = askChoice [{ text: "Yes", background: fill() }]\nexit`,
    ]) {
      const { held, session } = await generatedStart(source);
      assert.equal(session.state.status, "failed", source);
      assert.equal(playerRuntimeForeground(session), null);
      held.readSave(playerRuntimeKeptStateJson(session));
    }
  }
  for (const [source, rule] of [
    ['let answer = askChoice [{ background: "red" }]\nexit', CHOICE_TEXT_MESSAGE],
    ['let answer = askChoice [{ text: "Yes", typo: "red" }]\nexit', choicePropertyMessage("typo")],
    ['showButton { background: "red" }\nexit', BUTTON_TEXT_MESSAGE],
    [
      'showPermanentButton { text: "Stop", value: 1 } { exit }\nexit',
      buttonPropertyMessage("value"),
    ],
  ] as const)
    refused(source, (message) => message === rule);
});

test("a button that the source shows to be wrong is an error at the part to blame, in whichever ask or command", () => {
  const clear = (shown: string) => buttonBackgroundMessage(`text (string) "${shown}"`);
  const form = (fields: string, rest = "") => `let a = askForm("Q", fields: ${fields}${rest})`;
  const lists = 'texts: ["A", "B"], prefill: [true, false]';
  const cases: readonly (readonly [source: string, at: string, message: string])[] = [
    // (each place whose buttons an ask gives; `showButton`, `showPermanentButton` and a list's choice: the test above)
    [
      'let a = askChoice one: { text: "Go", value: 1 }, two: "Other"',
      "1",
      "This choice option has two values, one before ':' and one in its value property. Keep one.",
    ],
    [
      form("{ on: true }", ', submit: { text: "Go", value: 1 }'),
      "1",
      `askForm submit: ${buttonPropertyMessage("value")}`,
    ],
    [
      form("{ on: true }", ', cancel: { text: "Back", background: "clear" }'),
      '"clear"',
      `askForm cancel: ${clear("clear")}`,
    ],
    [
      `let a = askBooleans("Q", ${lists}, cancel: { background: "red" })`,
      '{ background: "red" }',
      `askBooleans cancel: ${BUTTON_TEXT_MESSAGE}`,
    ],
    [
      form('{ level: [{ text: "Low", hint: 1 }, { text: "High" }] }'),
      "1",
      `askForm field 'level': ${choicePropertyMessage("hint")}`,
    ],
    [
      form('dict{level: { options: [{ background: "red" }, { text: "High" }] }}'),
      '{ background: "red" }',
      `askForm field 'level': ${CHOICE_TEXT_MESSAGE}`,
    ],
    [
      form('{ on: { value: true, background: "clear" } }'),
      '"clear"',
      `askForm field 'on': ${clear("clear")}`,
    ],
    // (a colour that the compiler works out)
    [
      form(
        '{ on: { options: [{ value: true, text: "On" }, { value: false, text: "Off", background: "cl" + "ear" }] } }',
      ),
      '"cl" + "ear"',
      `askForm field 'on': ${clear("clear")}`,
    ],
    ['showButton "Go", background: "cl" + "ear"', '"cl" + "ear"', clear("clear")],
    ['const c = "clear"\nshowButton "Go", background: c', "c", clear("clear")],
    // (one error for each button, its other property first and then its own colour)
    ['showButton { text: "Go", background: "x", hint: 1 }', "1", buttonPropertyMessage("hint")],
    ['showButton { text: "Go", background: "x" }, background: "y"', '"x"', clear("x")],
    ['showButton { text: "Go", background: "red" }, background: "y"', '"y"', clear("y")],
  ];
  for (const [source, at, message] of cases)
    assert.deepEqual(
      compileSource(`${source}\nexit`).diagnostics.map((found) => [
        found.code,
        source.slice(found.span.start.offset, found.span.end.offset),
        found.message,
      ]),
      [["TSV029", at, message]],
      source,
    );
});

test("plan validation rejects an invalid background temporary", () => {
  const plan = JSON.parse(
    JSON.stringify(compileValidPlan('showButton "Continue", background: "red"\nexit')),
  );
  const instruction = plan.instructions.find(
    (item: { kind: string }) => item.kind === "interaction",
  );
  instruction.preparedUi.backgroundTemporary = plan.temporaryCount + 1;
  assert.equal(validateInstructionPlan(plan).valid, false);
});

test("background expressions can suspend and resume before either interaction is published", async () => {
  const { held, session: started } = await generatedStart(`
function fill(value) {
  wait 1 ms
  return value
}
let answer = askChoice 1: { text: "First", background: fill("gold") }, 2: "Second"
showButton "Continue", background: fill("blue")
say answer, instant
exit
`);
  let session = started;
  assert.equal(session.state.foregroundAction?.kind, "delay");
  session = restoredFrom(held, createPlayerRuntimeRestorePoint(session));
  session = observePlayerRuntimeTime(session, 10)!.session;
  const choices = playerRuntimeForeground(session);
  assert.equal(choices?.kind, "choose");
  if (choices?.kind !== "choose") throw new Error("Expected choices");
  assert.equal(choices.options[0]!.authoredFill, normalizeColor("gold"));
  session = selectPlayerRuntimeChoice(session, choices.options[0]!.id)!.session;
  assert.equal(session.state.foregroundAction?.kind, "delay");
  session = restoredFrom(held, createPlayerRuntimeRestorePoint(session));
  session = observePlayerRuntimeTime(session, 20)!.session;
  const button = playerRuntimeForeground(session);
  assert.equal(button?.kind, "show-button");
  if (button?.kind !== "show-button") throw new Error("Expected button");
  assert.equal(button.authoredFill, normalizeColor("blue"));
  session = activatePlayerRuntimeButton(session)!.session;
  assert.equal(session.state.status, "halted");
  assert.equal(session.transcriptEntries.at(-1)?.text, "1");
});

test("option objects may return the same value as other options", async () => {
  assert.deepEqual(
    compileSource('let answer = askChoice { text: "Same", background: "red" }, "Same"\nexit')
      .diagnostics,
    [],
  );
  const { session } = await generatedStart(
    'let text = "Same"\nlet answer = askChoice { text: text, background: "red" }, "Same"\nexit',
  );
  assert.equal(session.state.status, "waiting");
  assert.equal(playerRuntimeForeground(session)?.kind, "choose");
  const { held, session: plain } = await generatedStart(
    'let answer = askChoice { text: "Plain" }, "Other"\nexit',
  );
  assert.equal(plain.state.status, "waiting");
  assert.deepEqual(
    playerRuntimeForeground(restoredFrom(held, createPlayerRuntimeRestorePoint(plain))),
    playerRuntimeForeground(plain),
  );
});

test("a showButton background continues after its colon like the single-line form", async () => {
  const { session: singleLine } = await generatedStart(
    'showButton "Continue", background: "gold"\nexit',
  );
  const singleLineForeground = playerRuntimeForeground(singleLine);
  const singleLineStatus = activatePlayerRuntimeButton(singleLine)!.session.state.status;
  for (const source of [
    'showButton "Continue", background:\n    "gold"\nexit',
    'showButton "Continue",\n    background:\n\n    // fill\n    "gold"\nexit',
  ]) {
    const { session } = await generatedStart(source);
    assert.equal(session.state.status, "waiting", source);
    assert.deepEqual(playerRuntimeForeground(session), singleLineForeground, source);
    assert.deepEqual(
      activatePlayerRuntimeButton(session)!.session.state.status,
      singleLineStatus,
      source,
    );
  }
});
