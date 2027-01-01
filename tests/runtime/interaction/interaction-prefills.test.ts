import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { restoreGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { PlayStep, PlayTrace } from "../../helpers/expected-play/trace.js";
import { AMSTERDAM } from "../../helpers/runtime/temporal-fixtures.js";
import {
  answer,
  complete,
  eventsAt,
  outcomeAt,
  played,
  RUN,
  said,
  started,
  stateAt,
  submitted,
  uiAt,
  unchanged,
  variable,
} from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The answer `text` to the pending interaction, of whichever kind it is. */
function typed(text: string | null = null): PlayStep {
  return (before) => {
    const action = stateAt({ operations: before }).foregroundAction!;
    // EVIDENCE: invariant: a pending field's projected UI holds its default answer, when it has one, as text.
    const { prefill } = action.ui as { prefill?: string };
    return {
      kind: "completeAction",
      request: {
        actionId: action.actionId,
        actionKind: "interaction",
        interactionKind: action.interactionKind,
        payload: submitted(text ?? prefill!),
      },
    };
  };
}

/** The UI of the field pending after `trace`'s operation `index`. */
function field(trace: PlayTrace, index = 0): { kind: string; hint?: string; prefill?: string } {
  // EVIDENCE: invariant: a pending field's projected UI holds its kind, and its hint and default answer when it has them.
  return uiAt(trace, index) as { kind: string; hint?: string; prefill?: string };
}

/** The transcript text of `trace`'s operation `index`. */
function transcript(trace: PlayTrace, index: number): string | undefined {
  return eventsAt(trace, index).find((event) => event.kind === "playerTranscript")?.text;
}

test("a prefill fills the field and submitting it unchanged returns the prefill", async () => {
  const cases = [
    {
      source: 'let answer = askText "Your name?", prefill: "Ada"\nexit',
      prefill: "Ada",
      result: "Ada",
    },
    {
      source:
        'speaker mistress { name: "Mistress" }\nlet answer = askText as mistress prefill: "Ada"\nexit',
      prefill: "Ada",
      result: "Ada",
    },
    { source: 'let answer = askNumber "How many?", prefill: 10\nexit', prefill: "10", result: 10 },
    {
      source: "let answer = askNumber prefill: -2.5e-7\nexit",
      prefill: "-2.5e-7",
      result: -2.5e-7,
    },
    { source: "let answer = askNumber prefill: -0\nexit", prefill: "0", result: 0 },
    {
      source: "let level = 3\nlet answer = askNumber prefill: level\nexit",
      prefill: "3",
      result: 3,
    },
    {
      source:
        'let base = 4\nlet answer = askNumber "Corner time",\n    prefill: base * 2 + 0.5\nexit',
      prefill: "8.5",
      result: 8.5,
    },
    {
      source: 'let name = "Ada"\nlet answer = askText "Name?", prefill: "${name} Lovelace"\nexit',
      prefill: "Ada Lovelace",
      result: "Ada Lovelace",
    },
  ];
  for (const scenario of cases) {
    const trace = await played(scenario.source, [RUN, typed(), RUN]);
    assert.equal(field(trace).prefill, scenario.prefill, scenario.source);
    assert.equal(outcomeAt(trace, 1), "completed", scenario.source);
    assert.equal(transcript(trace, 1), scenario.prefill, scenario.source);
    assert.equal(trace.ending, "halted", scenario.source);
    assert.equal(variable(trace, "answer"), scenario.result, scenario.source);
  }
});

test("the player may replace or clear a prefill, a cleared field is retried, and the settlement keeps the prefill", async () => {
  const trace = await played(
    'let answer = askText "Name?", prefill: value\nexit',
    [RUN, answer("text", submitted("")), answer("text", submitted("Grace")), RUN],
    { compile: { globals: ["value"] }, warnings: ["TSV078"], fresh: { globals: { value: "Ada" } } },
  );
  unchanged(trace, 1, "invalidPayload");
  assert.equal(trace.ending, "halted");
  assert.equal(variable(trace, "answer"), "Grace");
  // EVIDENCE: invariant: a projected state's retained settlement holds the UI its field presented.
  const settlement = stateAt(trace).lastSettlement as { ui: { prefill?: string } };
  assert.equal(settlement.ui.prefill, "Ada");
});

test("a dynamic prefill is evaluated once after the hint and survives a save", async () => {
  const trace = await played(
    'let calls = 0\nfunction next {\n    calls += 1\n    return calls * 10\n}\nlet answer = askNumber hint: "Hint ${next()}", prefill: next()\nexit',
    [RUN, answer("number", submitted("20")), RUN],
  );
  assert.deepEqual([field(trace).hint, field(trace).prefill], ["Hint 10", "20"]);
  assert.equal(trace.ending, "halted");
  assert.deepEqual([variable(trace, "answer"), variable(trace, "calls")], [20, 2]);
});

test("a prefill the compiler knows is wrong is a compile error that names the fix", () => {
  const cases = [
    // The earlier name of an ask's prefill (owner decision on #512, 2026-10-08), also written first.
    [
      'let answer = askText "Name?", default: "Ada"',
      "TSP032",
      "askText has no 'default:'. Use 'prefill:'.",
    ],
    ['let answer = askText default: "Ada"', "TSP032", "askText has no 'default:'. Use 'prefill:'."],
    [
      'let answer = askBooleans defaults: [true], texts: ["A"]',
      "TSP032",
      "askBooleans has no 'defaults:'. Use 'prefill:'.",
    ],
    [
      "let answer = askNumber(default: 3)",
      "TSP032",
      "askNumber has no 'default:'. Use 'prefill:'.",
    ],
    [
      'let answer = askBooleans "Which?", texts: ["A"], defaults: [true]',
      "TSP032",
      "askBooleans has no 'defaults:'. Use 'prefill:'.",
    ],
    [
      'let count = 3\nlet answer = askText "Code?", prefill: count\nexit',
      "TSV039",
      "The prefill of askText must be text, but 'count' holds a whole number (integer). Write it as text: 'prefill: \"${count}\"'.",
    ],
    [
      'let answer = askText "Code?", prefill: 10\nexit',
      "TSV039",
      "The prefill of askText must be text, not a whole number (integer). Write it as text: 'prefill: \"10\"'.",
    ],
    // importText's prefill is askText's (V30 §31), its message naming importText.
    [
      "let answer = importText(prefill: 10)\nexit",
      "TSV039",
      "The prefill of importText must be text, not a whole number (integer). Write it as text: 'prefill: \"10\"'.",
    ],
    [
      "let answer = askText prefill: value * 2\nexit",
      "TSV039",
      "The prefill of askText must be text. Write it as text with interpolation: 'prefill: \"${...}\"'.",
    ],
    [
      'let answer = askNumber "How many?", prefill: "10"\nexit',
      "TSV039",
      "The prefill of askNumber must be a number, not text (string). Write it as a number: 'prefill: 10'.",
    ],
    [
      'let name = "Ada"\nlet answer = askNumber prefill: name\nexit',
      "TSV039",
      "The prefill of askNumber must be a number, but 'name' holds text (string). Use a number, such as 'prefill: 10'.",
    ],
    [
      "let answer = askNumber prefill: 1 s + 2 s\nexit",
      "TSV039",
      "The prefill of askNumber must be a number, not a duration. Use a number, such as 'prefill: 10'.",
    ],
    [
      "let answer = askNumber prefill: 1 == 1\nexit",
      "TSV039",
      "The prefill of askNumber must be a number, not true or false (boolean). Use a number, such as 'prefill: 10'.",
    ],
    [
      'let answer = askText "Name?", prefill:',
      "TSP028",
      "Expected a prefill value after 'prefill:'.",
    ],
    ['let answer = askText "Name?" prefill: "Ada"', "TSP017", "Expected ',' before 'prefill:'."],
  ] as const;
  for (const [source, code, message] of cases) {
    const result = compileSource(source, { globals: ["value"] });
    assert.equal(result.plan, null, source);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
      [[code, message]],
      source,
    );
  }
});

test("inside an object literal, prefill: belongs to the nearest ask unless parentheses close it", async () => {
  const grouped = await played('let o = { name: askText "Name?", prefill: "Ada" }\nexit');
  assert.equal(field(grouped).prefill, "Ada");

  const property = await played(
    'let o = { name: (askText "Name?"), prefill: "Ada" }\nlet answer = o.prefill\nexit',
    [RUN, answer("text", submitted("Grace")), RUN],
  );
  assert.equal("prefill" in field(property), false);
  assert.equal(variable(property, "answer"), "Ada");
});

test("an invalid dynamic prefill fails before the field opens", async () => {
  const notText =
    "The prefill of askText must be text. Give a text as the prefill, or ask without 'prefill:'.";
  const notNumber =
    "The prefill of askNumber must be a finite number. Ask without 'prefill:' when there is no number to offer.";
  const notWhole =
    "The prefill of askInteger must be a whole number, not 2.5. Round the number with the floor, round or ceil function, or " +
    "ask without 'prefill:'.";
  const cases: [string, SerializableRuntimeValue, string][] = [
    ["let answer = askText prefill: value\nexit", 5, notText],
    [
      "let answer = importText(prefill: value)\nexit",
      5,
      "The prefill of importText must be text. Give a text as the prefill, or import without 'prefill:'.",
    ],
    // A value that interpolation cannot show either.
    [
      "let answer = askText prefill: value\nexit",
      { kind: "object", properties: [{ name: "name", value: "Ada" }] },
      notText,
    ],
    ["let answer = askNumber prefill: value\nexit", "10", notNumber],
    ["let answer = askInteger prefill: value\nexit", 2.5, notWhole],
    [
      "let answer = askInteger prefill: value\nexit",
      "5",
      `The prefill of askInteger must be a whole number, not text (string) "5". Convert the text with the toInteger function, or ask without 'prefill:'.`,
    ],
    [
      "let answer = askInteger prefill: value\nexit",
      "5.9",
      `The prefill of askInteger must be a whole number, not text (string) "5.9". Convert the text with the toNumber function and round it with the floor, round or ceil function, or ask without 'prefill:'.`,
    ],
    [
      "let answer = askInteger prefill: value\nexit",
      1e20,
      "The prefill of askInteger must be a whole number from -9007199254740991 through 9007199254740991, not 100000000000000000000. Give a whole number, such as 10, or ask without 'prefill:'.",
    ],
    [
      "let answer = askInteger prefill: value\nexit",
      "five",
      `The prefill of askInteger must be a whole number, not text (string) "five". Give a whole number, such as 10, or ask without 'prefill:'.`,
    ],
  ];
  for (const [source, value, message] of cases) {
    const label = `${source} with ${JSON.stringify(value)}`;
    const trace = await played(source, [RUN], {
      compile: { globals: ["value"] },
      warnings: ["TSV078"],
      fresh: { globals: { value } },
    });
    const { failure } = stateAt(trace);
    assert.deepEqual([failure?.code, failure?.message], ["TSR052", message], label);
    assert.equal(stateAt(trace).foregroundAction, null, label);
    assert.equal(
      eventsAt(trace, 0).some((event) => event.kind === "actionRequested"),
      false,
      label,
    );
  }
  const temporal = await played(
    'function same(text) {\n  return text\n}\nlet answer = askTime prefill: same("20:00")\nexit',
  );
  assert.equal(
    stateAt(temporal).failure?.message,
    "The prefill of askTime must be a time, not text (string). Convert the text with the toTime function.",
  );
});

test("a prefill that is null or blank when the field opens starts the field empty", async () => {
  const asks = [
    ["askText", "Ada"],
    ["askNumber", "2.5"],
    ["askInteger", "7"],
    ["askDate", "2026-10-04"],
    ["askTime", "14:30"],
    ["askDateTime", "2026-10-04T18:00"],
  ] as const;
  for (const [command, text] of asks) {
    // A first play has not saved the key yet, so `load` gives null; a saved value may also be blank text.
    for (const stored of [undefined, "", " \n\t"]) {
      const label = `${command} with ${JSON.stringify(stored)}`;
      const trace = await played(
        `let answer = ${command} hint: "Hint", prefill: load("sa" + "ved", default: null)\nsay "Got \${answer}"\nexit`,
        [RUN, typed(text), RUN],
        {
          // (V30 §13: the loaded prefill is outside data, checked as the field opens)
          warnings: ["TSV078"],
          fresh: {
            temporalContext: AMSTERDAM,
            ...(stored === undefined ? {} : { scriptStorage: [{ key: "saved", value: stored }] }),
          },
        },
      );
      assert.equal("prefill" in field(trace), false, label);
      assert.equal(outcomeAt(trace, 1), "completed", label);
      // A date or time answer is shown in the player's presentation, by the transcript and `say` alike.
      const shown = transcript(trace, 1);
      if (command === "askText" || command === "askNumber") assert.equal(shown, text, label);
      assert.equal(said(trace).at(-1), `Got ${shown}`, label);
    }
  }

  // Once saved, the same source prefills the field as before.
  const saved = await played(
    'let answer = askText "Your name?", prefill: load("name", default: "")\nexit',
    [RUN],
    { fresh: { scriptStorage: [{ key: "name", value: "Ada" }] } },
  );
  assert.equal(field(saved).prefill, "Ada");
});

test("a prefill that may be null compiles, and prefills only when it holds a value", async () => {
  const source = "let limit: number? = value\nlet answer = askNumber prefill: limit\nexit";
  const ui = async (value: number | null) =>
    field(
      await played(source, [RUN], {
        compile: { globals: ["value"] },
        // (the host's value comes from outside the script)
        warnings: ["TSV041"],
        fresh: { globals: { value } },
      }),
    );
  assert.equal("prefill" in (await ui(null)), false);
  assert.equal((await ui(5)).prefill, "5");
});

/** A save's plain data, as a test edits it. */
type State = { lastSettlement: { ui: { kind: string; prefill?: string } } };

test("an open field without a prefill restores without one", async () => {
  const source = 'let answer = askText "Your name?", prefill: load("name", default: "")\nexit';
  // Each stop's save restores the play, the field and the answered settlement alike.
  const trace = await played(source, [RUN, answer("text", submitted("Ada")), RUN]);
  assert.equal("prefill" in field(trace), false);
  assert.equal(variable(trace, "answer"), "Ada");

  const day = await played(
    'let day: date? = load("day", default: null)\nlet answer = askDate "Which day?", prefill: day\nexit',
    [RUN],
    { fresh: { temporalContext: AMSTERDAM } },
  );
  assert.equal("prefill" in field(day), false);
});

test("a computed prefill keeps its runtime arithmetic errors whether or not the hint is constant", async () => {
  for (const hint of ['"N"', "hint"]) {
    for (const source of [
      // A value that a function gives keeps the overflow a runtime error; a visible one is a compile error.
      `function dynamic(value) {\n    return value\n}\nlet big = dynamic(1e308)\nlet answer = askNumber ${hint}, prefill: 1 / (big * 10)\nexit`,
      `function dynamic(value) {\n    return value\n}\nlet big = dynamic(1e308)\nlet answer = askText ${hint}, prefill: "\${1 / (big * 10)}"\nexit`,
    ]) {
      const trace = await played(source, [RUN], {
        compile: { globals: ["hint"] },
        warnings: hint === "hint" ? ["TSV078"] : [],
        fresh: { globals: { hint: "N" } },
      });
      assert.equal(stateAt(trace).failure?.code, "TSR036", source);
      assert.equal(stateAt(trace).foregroundAction, null, source);
    }
  }
});

test("plan validation rejects a prefill that is not a valid answer", () => {
  const plan = structuredClone(compileValidPlan("let answer = askNumber prefill: 3\nexit"));
  const interaction = plan.instructions.find((instruction) => instruction.kind === "interaction");
  assert.ok(interaction?.kind === "interaction" && "ui" in interaction);
  // EVIDENCE: fixture replaces only the static number prefill with text that is not a number.
  (interaction.ui as { prefill: string }).prefill = "three";
  assert.equal(validateInstructionPlan(plan).valid, false);
});

test("a retained settlement of a field without a prefill presents none", async () => {
  const { build, session } = await started(
    "let answer = askText value\nexit",
    { globals: { value: "Ada" } },
    ["value"],
    ["TSV078"],
  );
  complete(session, "text", submitted("Grace"));
  session.run();
  const done = session.exportSave();
  assert.equal(restoreGeneratedSession(build, done).exportSave(), done);
  // EVIDENCE: fixture: a generated save is plain JSON data whose state holds these fields.
  const { ui } = (JSON.parse(done) as { state: State }).state.lastSettlement;
  assert.deepEqual([ui.kind, ui.prefill], ["text", undefined]);
});
