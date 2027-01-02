import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileSource } from "../../src/compiler.js";
import {
  BUTTON_TEXT_MESSAGE,
  buttonBackgroundMessage,
  CHOICE_TEXT_MESSAGE,
  CHOICE_VALUE_RULE,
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
  generatedSessionOf,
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
      // (a save holds the face worked out, so one case for each command restores)
      const kept = source.startsWith(held)
        ? [restoredFrom(build, createPlayerRuntimeRestorePoint(session))]
        : [];
      for (const shown of [session, ...kept]) {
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

const extraInButton = (name: string) =>
  `A button object can only have 'text' and 'background', but this one has '${name}'. Remove it.`;
const extraInChoice = (name: string) =>
  `A choice object can only have 'value', 'text', and 'background', but this one has '${name}'. Remove it.`;
const noText = (name: string) =>
  `A button object can only have 'text' and 'background', but this one has '${name}'. If '${name}' holds the button's text, rename it to 'text'. If not, remove it and add 'text'.`;

test("a button object that a variable brings warns, and stops the script in the words of the compile error", async () => {
  for (const [button, message] of [
    ['{ text: "Go", background: 5 }', buttonBackgroundMessage("5")],
    ['{ text: "Go", value: 1 }', extraInButton("value")],
  ])
    for (const source of commands("held", `let held = ${button}\n`)) {
      const { plan, diagnostics } = compileSource(source);
      assert.deepEqual(
        diagnostics.map(({ code, severity }) => [code, severity]),
        [["TSV078", "warning"]],
        source,
      );
      const session = await generatedSessionOf(buildOfPlan(plan!));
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
    ['let answer = askChoice [{ text: "Yes", typo: "red" }]\nexit', extraInChoice("typo")],
    ['showButton { background: "red" }\nexit', BUTTON_TEXT_MESSAGE],
    ['showPermanentButton { text: "Stop", value: 1 } { exit }\nexit', extraInButton("value")],
  ] as const)
    refused(source, (message) => message === rule);
});

test("a button that the source shows to be wrong is an error at the part to blame, in whichever ask or command", () => {
  const clear = (shown: string) => buttonBackgroundMessage(`text (string) "${shown}"`);
  const form = (fields: string, rest = "") => `let a = askForm("Q", fields: ${fields}${rest})`;
  const cases: readonly (readonly [source: string, at: string, message: string])[] = [
    // (each place whose buttons an ask gives; `showButton`, `showPermanentButton` and a list's choice: the test above)
    [
      'let a = askChoice one: { text: "Go", value: 1 }, two: "Other"',
      "1",
      "This choice option has two values, one before ':' and one in its value property. Keep one.",
    ],
    [
      form("{ on: true }", ', submit: { text: "Go", value: 1 }'),
      "value",
      `askForm submit: ${extraInButton("value")}`,
    ],
    [
      form("{ on: true }", ', cancel: { text: "Back", background: "clear" }'),
      '"clear"',
      `askForm cancel: ${clear("clear")}`,
    ],
    [
      form("{ on: true }", ', cancel: { background: "red" }'),
      '{ background: "red" }',
      `askForm cancel: ${BUTTON_TEXT_MESSAGE}`,
    ],
    ['let a = askChoices { text: "Go", background: "clear" }, "Other"', '"clear"', clear("clear")],
    [
      form('{ level: [{ text: "Low", hint: 1 }, { text: "High" }] }'),
      "hint",
      `askForm field 'level': ${extraInChoice("hint")}`,
    ],
    [
      form('{ level: [{ text: "Low", value: { n: 1 } }, { text: "High" }] }'),
      "{ n: 1 }",
      `askForm field 'level': ${CHOICE_VALUE_RULE}.`,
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
    [
      form('{ on: { value: true, text: ["On"], background: "clear" } }'),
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
    // (one error for each button, in `buttonProblem`'s order, whatever kind its other parts are of)
    ['showButton { text: "Go", background: "x", hint: 1 }', "hint", extraInButton("hint")],
    ['showButton { background: 5, title: "Go" }', "title", noText("title")],
    ["showButton { background: 5 }", "{ background: 5 }", BUTTON_TEXT_MESSAGE],
    [
      form("{ on: true }", ", submit: { title: 1, background: 5 }"),
      "title",
      `askForm submit: ${noText("title")}`,
    ],
    [
      'let a = askChoice { text: "Go", value: { n: 1 }, hint: 1 }, "Other"',
      "hint",
      extraInChoice("hint"),
    ],
    [
      'let a = askChoice [{ text: "Go", value: hostValue, hint: 1 }]',
      "hint",
      extraInChoice("hint"),
    ],
    [
      'let a = askChoice one: { text: "Go", background: 5, value: { n: 1 } }, two: "Other"',
      "{ n: 1 }",
      "This choice option has two values, one before ':' and one in its value property. Keep one.",
    ],
    ['showButton { text: "Go", background: "x" }, background: "y"', '"x"', clear("x")],
    ['showButton { text: "Go", background: "red" }, background: "y"', '"y"', clear("y")],
  ];
  for (const [source, at, message] of cases)
    assert.deepEqual(
      compileSource(`${source}\nexit`, { globals: ["hostValue"] }).diagnostics.map((found) => [
        found.code,
        source.slice(found.span.start.offset, found.span.end.offset),
        found.message,
      ]),
      [["TSV029", at, message]],
      source,
    );
  // (an error inside one of its parts is not the button's)
  assert.deepEqual(
    compileSource('showButton { text: "${round("x")}", background: 5 }\nexit').diagnostics.map(
      ({ code }) => code,
    ),
    ["TSV043", "TSV029"],
  );
});

test("the advice at a property that no button has keeps what the creator wrote, and is right once followed", () => {
  const stop = (button: string) => `showPermanentButton ${button} { exit }`;
  const cases: readonly (readonly [source: string, advice: string, followed: string])[] = [
    [
      'showButton { txet: "Go", background: "red" }',
      "Did you mean 'text'?",
      'showButton { text: "Go", background: "red" }',
    ],
    [
      'let a = askChoice { text: "Go", backgound: "red" }, "Other"',
      "Did you mean 'background'?",
      'let a = askChoice { text: "Go", background: "red" }, "Other"',
    ],
    [
      'let a = askChoice [{ text: "Go", valeu: 1 }]',
      "Did you mean 'value'?",
      'let a = askChoice [{ text: "Go", value: 1 }]',
    ],
    // (the label before its ':' is the button's value already, and one 'text' is enough)
    ['let a = askChoice 1: { text: "Go", valeu: 1 }, 2: "Other"', "Remove it.", ""],
    ['showButton { text: "Go", txet: "Gone" }', "Remove it.", ""],
    // (once followed, the first case's script)
    ['showButton { text: "Go", color: "red" }', "Did you mean 'background'?", ""],
    ['showButton { text: "Go", background: "red", color: "red" }', "Remove it.", ""],
    [
      'showButton({ text: "Go", timeout: 5 s }, 3 s)',
      "Write 'timeout:' once, after the button object, as in 'showButton { text: \"Continue\" }, timeout: 5 s'. If it is already there, also without its name as in 'showButton(\"Continue\", 5 s)', keep the value you want.",
      'showButton { text: "Go" }, timeout: 5 s',
    ],
    [
      stop('{ text: "Go", persist: true }'),
      "Write 'persist:' once, after the button object, as in 'showPermanentButton { text: \"Stop\" }, persist: true { exit }'. If it is already there, keep the value you want.",
      stop('{ text: "Go" }, persist: true'),
    ],
    [
      stop('{ text: "Go", priorityInterrupt: true }'),
      "Write 'priorityInterrupt:' once, after the button object, as in 'showPermanentButton { text: \"Stop\" }, priorityInterrupt: true { exit }'. If it is already there, keep the value you want.",
      stop('{ text: "Go" }, priorityInterrupt: true'),
    ],
  ];
  for (const [source, advice, followed] of cases) {
    const messages = compileSource(`${source}\nexit`).diagnostics.map(({ message }) => message);
    assert.equal(messages.length, 1, source);
    assert.ok(messages[0]!.endsWith(`'. ${advice}`), `${source}: ${messages[0]!}`);
    if (followed !== "") compileValidPlan(`${followed}\nexit`);
  }
});

test("a form's dict is judged by the fields it gives: a later entry replaces the one with its key", async () => {
  const good = '[{ text: "Low", background: "gold" }, { text: "High" }]';
  const bad = '[{ text: "Low", background: "clear" }, { text: "High" }]';
  const form = (before: string, entries: string) =>
    `${before}\nlet a = askForm("Q", fields: dict{ ${entries} })\nexit`;
  const known = 'let key = "level"';
  /** A key the source does not show, which is `text` when the form opens. */
  const open = (text: string) =>
    `let key = "${text === "level" ? "mood" : "level"}"\nif load("turned", default: true) { key = "${text}" }`;
  for (const [source, subject] of [
    [form(known, `level: ${good}, [key]: ${bad}`), "'level'"],
    [form("", `level: ${good}, ["lev" + "el"]: ${bad}`), "'level'"],
    [form(known, `level: ${bad}, [key]: ${good}, mood: ${bad}`), "'mood'"],
    // (the last entry is there under any key)
    [form(open("mood"), `level: ${good}, [key.uppercase()]: ${bad}`), "[key.uppercase()]"],
  ] as const)
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ code, span, message }) => [
        code,
        span.start.offset,
        message,
      ]),
      [
        [
          "TSV029",
          source.lastIndexOf('"clear"'),
          `askForm field ${subject}: ${buttonBackgroundMessage('text (string) "clear"')}`,
        ],
      ],
      source,
    );
  compileValidPlan(form(known, `level: ${bad}, [key]: ${good}`));
  compileValidPlan(form(known, `[key]: ${bad}, level: ${good}`));
  // (an open key may be that of any entry before it: the form checks what it gets)
  for (const [source, stops] of [
    [form(open("level"), `level: ${bad}, [key]: ${good}`), false],
    [form(open("mood"), `level: ${bad}, [key]: ${good}`), true],
  ] as const) {
    const { session } = await generatedStart(source);
    assert.equal(session.state.failure?.code, stops ? "TSR052" : undefined, source);
  }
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
