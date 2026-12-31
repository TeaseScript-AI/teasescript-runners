import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createGeneratedPlayerSession,
  createPlayerRuntimeRestorePoint,
  playerRuntimeKeptStateJson,
  selectPlayerRuntimeChoice,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import { playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import { compileSource } from "../../src/compiler.js";
import { parse } from "../../src/parser.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import {
  buildOfPlan,
  generatedStart,
  heldBuildOf,
  restoredFrom,
} from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The open buttons, a preselected one marked with `*`. */
function buttons(session: PlayerRuntimeSession): readonly string[] {
  const foreground = playerRuntimeForeground(session);
  assert.equal(foreground?.kind, "choose");
  return foreground.options.map((option) => `${option.label}${option.preselected ? "*" : ""}`);
}

function warnings(session: PlayerRuntimeSession): readonly string[] {
  return session.events.flatMap((event) =>
    event.kind === "developerWarning" ? [`${event.code} ${event.message}`] : [],
  );
}

const PRELUDE = 'function question { return "Ready?" }\n';

test("prefill: preselects the first button with its value, which the Playroom marks but never chooses", async () => {
  // Each source, its buttons, and what choosing the last one returns.
  for (const [source, shown, last] of [
    ['let a = askChoice "Ready?", prefill: true', ["Yes*", "No"], "false"],
    ['let a = askChoice "Ready?", prefill: false', ["Yes", "No*"], "false"],
    ["let p = false\nlet a = askChoice(message: question(), prefill: p)", ["Yes", "No*"], "false"],
    ['let a = askChoice "Ready?"', ["Yes", "No"], "false"],
    [
      'let a = askChoice stay: "Stay", leave: "Leave", prefill: "leave"',
      ["Stay", "Leave*"],
      "leave",
    ],
    ["let a = askChoice 5, 10, 15, prefill: 10", ["5", "10*", "15"], "15"],
    ["let a = askChoice 5, 10, prefill: 10.0", ["5", "10*"], "10"],
    ["let a = askChoice 6, [7, 7], prefill: 7", ["6", "7*", "7"], "7"],
    [
      'let a = askChoice { value: "prefill", text: "Saved" }, other: "Other", prefill: "prefill"',
      ["Saved*", "Other"],
      "other",
    ],
    ["let level: integer? = null\nlet a = askChoice 6, 7, prefill: level", ["6", "7"], "7"],
    // Each part takes the next element of one list at its written place.
    [
      'let x = ["Q", "A", "B", "B"]\nlet a = askChoice message: x.removeFirst(), x.removeFirst(), x.removeFirst(), prefill: x.removeFirst()',
      ["A", "B*"],
      "B",
    ],
    [
      'let x = ["A", "B", "B", "Q"]\nlet a = askChoice(x.removeFirst(), x.removeFirst(), prefill: x.removeFirst(), message: x.removeFirst())',
      ["A", "B*"],
      "B",
    ],
    ["let a = askChoice 6, 7", ["6", "7"], "7"],
  ] as const) {
    let { session } = await generatedStart(`${PRELUDE}${source}\nsay "\${a}", instant\nexit`);
    assert.deepEqual(buttons(session), shown, source);
    assert.deepEqual(warnings(session), [], source);
    // The last button is chosen, preselected or not.
    const foreground = playerRuntimeForeground(session);
    assert.equal(foreground?.kind, "choose");
    session = selectPlayerRuntimeChoice(session, foreground.options.at(-1)!.id)!.session;
    assert.equal(session.state.status, "halted", source);
    assert.equal(session.transcriptEntries.at(-1)?.text, last, source);
  }
});

test("a prefill no button has preselects none and warns in Debug, and the script goes on", async () => {
  const { session } = await generatedStart(
    'let a = askChoice stay: "Stay", leave: "Leave", prefill: "Leave"\nexit',
  );
  assert.deepEqual(buttons(session), ["Stay", "Leave"]);
  assert.deepEqual(warnings(session), [
    "TSW017 No button has the prefill value (\"Leave\"), so none is preselected. 'prefill:' gives a button's value, not its text.",
  ]);
  assert.equal(session.state.status, "waiting");
});

test("a yes/no question's prefill known only at runtime is true or false, null or blank text preselects none, and else it fails", async () => {
  const plan = compileValidPlan(
    'function ask(p) {\n    return askChoice "Ready?", prefill: p\n}\nlet a = ask(value)\nexit',
    { globals: ["value"] },
    ["TSV078"],
  );
  const held = await heldBuildOf(buildOfPlan(plan));
  const started = (value: SerializableRuntimeValue) =>
    createGeneratedPlayerSession(held.fresh({ globals: { value } }));
  for (const [value, shown] of [
    [true, ["Yes*", "No"]],
    [false, ["Yes", "No*"]],
    [null, ["Yes", "No"]],
    ["  ", ["Yes", "No"]],
  ] as const) {
    const session = started(value);
    assert.deepEqual(buttons(session), shown, String(value));
    assert.deepEqual(warnings(session), [], String(value));
    // Its save restores to the same buttons.
    assert.deepEqual(
      buttons(restoredFrom(held, createPlayerRuntimeRestorePoint(session))),
      shown,
      String(value),
    );
  }
  for (const value of [5, "yes"]) {
    const { state } = started(value);
    assert.equal(state.foregroundAction, null, String(value));
    assert.deepEqual(
      [state.failure?.code, state.failure?.message],
      [
        "TSR052",
        `The prefill of the default yes/no buttons must be true or false, not ${value === 5 ? "a whole number (integer)" : "text (string)"}.`,
      ],
      String(value),
    );
  }
});

/** A choice's UI where a save holds it, waiting or answered. */
type SavedChoice = { ui: { preselected?: number } };

function waitingOf(save: string) {
  // EVIDENCE: fixture: a save the session just wrote, waiting at a choice.
  return JSON.parse(save) as { state: { foregroundAction: SavedChoice } };
}

function answeredOf(save: string) {
  // EVIDENCE: fixture: a save the session wrote after its choice was answered.
  return (JSON.parse(save) as { state: { lastSettlement: SavedChoice } }).state.lastSettlement;
}

test("a restored choice keeps its preselected button, and the answer keeps the mark", async () => {
  // A static ask and a prepared one, both marking their second button.
  for (const source of [
    'let a = askChoice "Ready?", prefill: false',
    "let p = 10\nlet a = askChoice 5, 10, prefill: p",
  ]) {
    const { held, session } = await generatedStart(`${source}\nexit`);
    const restored = restoredFrom(
      held,
      JSON.parse(JSON.stringify(createPlayerRuntimeRestorePoint(session))),
    );
    assert.deepEqual(playerRuntimeForeground(restored), playerRuntimeForeground(session), source);
    assert.equal(playerRuntimeKeptStateJson(restored), playerRuntimeKeptStateJson(session), source);
    const save = playerRuntimeKeptStateJson(session);
    assert.equal(waitingOf(save).state.foregroundAction.ui.preselected, 1, source);
    // The settlement keeps the preselected button it showed, and its save restores to the same save.
    const foreground = playerRuntimeForeground(session);
    assert.equal(foreground?.kind, "choose");
    const completed = selectPlayerRuntimeChoice(session, foreground.options[0]!.id)!;
    assert.equal(completed.outcome.kind, "completed", source);
    const point = createPlayerRuntimeRestorePoint(completed.session);
    assert.equal(answeredOf(point.checkpointJson).ui.preselected, 1, source);
    assert.equal(
      playerRuntimeKeptStateJson(restoredFrom(held, point)),
      point.checkpointJson,
      source,
    );
  }
  // A static preselected button outside the buttons is an invalid plan.
  const plan = structuredClone(compileValidPlan('let a = askChoice "Ready?", prefill: true\nexit'));
  const interaction = plan.instructions.find((instruction) => instruction.kind === "interaction");
  assert.ok(interaction !== undefined && "ui" in interaction && interaction.ui.kind === "choice");
  // EVIDENCE: fixture moves only the static preselected position past the two buttons.
  (interaction.ui as { preselected: number }).preselected = 2;
  assert.equal(validateInstructionPlan(plan).valid, false);
});

test("askChoice takes prefill: once, after its options, and a yes/no question's is true or false", () => {
  const errors = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.message);
  assert.deepEqual(errors("let a = askChoice prefill: 1, 2"), [
    "askChoice takes one 'prefill:', after its options, as in 'askChoice 5, 10, prefill: 10'.",
  ]);
  assert.deepEqual(errors("let a = askChoice 1, 2, prefill: 1, prefill: 2"), [
    "askChoice takes one 'prefill:', after its options, as in 'askChoice 5, 10, prefill: 10'.",
  ]);
  assert.deepEqual(errors("let a = askChoice 1, 2, prefill: 1, 3"), [
    "askChoice takes one 'prefill:', after its options, as in 'askChoice 5, 10, prefill: 10'.",
  ]);
  // Inside a grouping the error ends at its closing delimiter, so the next statement still parses.
  const grouped = "let a = (askChoice 1, 2, prefill: 1, prefill: 2)\nlet b = 3";
  assert.deepEqual(errors(grouped), [
    "askChoice takes one 'prefill:', after its options, as in 'askChoice 5, 10, prefill: 10'.",
  ]);
  assert.equal(parse(`${grouped}\nexit`).program.statements.length, 3);
  assert.deepEqual(errors('let a = askChoice "Q", prefill: null'), [
    "The prefill of askChoice is null, so no button is preselected, as without 'prefill:'. Remove 'prefill:', or fill it in.",
  ]);
  assert.deepEqual(errors('let a = askChoice "Q", prefill: "yes"'), [
    "The prefill of the default yes/no buttons must be true or false, not text (string).",
  ]);
  assert.deepEqual(errors('let a = askChoice "Q", default: true'), [
    "askChoice has no 'default:'. Use 'prefill:'.",
  ]);
});
