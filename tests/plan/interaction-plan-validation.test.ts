import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";
import {
  MAX_INTERACTION_AGGREGATE_UTF8_BYTES,
  MAX_INTERACTION_OPTION_ENTRIES,
} from "../../src/interaction-limits.js";
import type {
  InstructionPlan,
  InteractionInstruction,
  InteractionUiPayload,
} from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { withValidationTestStatistics } from "../../src/validation-testing.js";

// The plan validator's interaction rules, over plans with one static interaction in place of a compiled wait, so that
// each test controls the interaction's payload and its continuation alone. `interactionPlan` asserts that each plan it
// builds is valid, so a test's limit case is valid where it is built.

/** The plan of `wait 1 s\nexit` with its wait replaced by an interaction of `interactionKind` showing `ui`. */
function interactionPlan(
  interactionKind: InteractionInstruction["interactionKind"],
  ui: InteractionUiPayload,
): InstructionPlan {
  const compiled = compileSource("wait 1 s\nexit");
  assert.deepEqual(compiled.diagnostics, []);
  assert.notEqual(compiled.plan, null);
  const base = compiled.plan!;
  const waitIndex = base.instructions.findIndex((instruction) => instruction.kind === "wait");
  assert.notEqual(waitIndex, -1);
  const expectedResult =
    interactionKind === "button"
      ? "none"
      : interactionKind === "number"
        ? "number"
        : interactionKind === "choice"
          ? "choice"
          : "string";
  const interaction: InteractionInstruction = {
    kind: "interaction",
    interactionKind,
    target: "standardChat",
    speaker: null,
    destinationTemporary: interactionKind === "button" ? null : 1,
    expectedResult,
    ui,
    span: base.instructions[waitIndex]!.span,
  };
  const instructions = base.instructions.map((instruction, index) =>
    index === waitIndex ? interaction : instruction,
  );
  const plan = { ...base, temporaryCount: interactionKind === "button" ? 0 : 1, instructions };
  const validation = validateInstructionPlan(plan);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  return plan;
}

const defaults = {
  button: { kind: "localizedDefault", key: "continue" },
  text: { kind: "localizedDefault", key: "answer" },
  number: { kind: "localizedDefault", key: "number" },
  choice: { kind: "localizedDefault", key: "chooseOption" },
} as const;

test("a plan's choice option of -0 is refused", () => {
  const zeroChoice = interactionPlan("choice", {
    kind: "choice",
    options: [{ text: "Zero", value: 0 }],
    accessibleName: defaults.choice,
  });
  const negativeZeroPlan = structuredClone(zeroChoice);
  const choice = negativeZeroPlan.instructions[0];
  assert.ok(choice !== undefined && "ui" in choice && choice.ui.kind === "choice");
  // EVIDENCE: fixture: `negativeZeroPlan` is this test's own clone, so its option's readonly value may be written.
  (choice.ui.options[0] as { value: unknown }).value = -0;
  assert.equal(validateInstructionPlan(negativeZeroPlan).valid, false);
});

test("interaction definitions preflight each field against remaining aggregate bytes", () => {
  // The label is the button's only authored definition string.
  const exact = interactionPlan("button", {
    kind: "button",
    buttonLabel: "x".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES),
    accessibleName: defaults.button,
  });
  const tooLong = structuredClone(exact);
  const tooLongInteraction = tooLong.instructions.find(
    (instruction) => instruction.kind === "interaction",
  );
  assert.ok(
    tooLongInteraction?.kind === "interaction" &&
      "ui" in tooLongInteraction &&
      tooLongInteraction.ui.kind === "button",
  );
  const tooLongUi = tooLongInteraction.ui;
  // EVIDENCE: fixture extends only the button label beyond the aggregate byte limit.
  (tooLongUi as { buttonLabel: string }).buttonLabel += "x";
  assert.equal(validateInstructionPlan(tooLong).valid, false);

  const options = Array.from({ length: MAX_INTERACTION_OPTION_ENTRIES }, (_, index) => ({
    text: "",
    value: index,
  }));
  const exactOptions = interactionPlan("choice", {
    kind: "choice",
    options,
    accessibleName: defaults.choice,
  });
  const overOptions = structuredClone(exactOptions);
  const overOptionsInteraction = overOptions.instructions.find(
    (instruction) => instruction.kind === "interaction",
  );
  assert.ok(
    overOptionsInteraction?.kind === "interaction" &&
      "ui" in overOptionsInteraction &&
      overOptionsInteraction.ui.kind === "choice",
  );
  const ui = overOptionsInteraction.ui;
  // EVIDENCE: fixture appends one choice beyond the accepted option-count limit.
  Object.assign(ui, {
    options: [...ui.options, { text: "", value: MAX_INTERACTION_OPTION_ENTRIES }],
  });
  assert.equal(validateInstructionPlan(overOptions).valid, false);

  const exactAggregate = interactionPlan("text", {
    kind: "text",
    hint: "h".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES - 1),
    accessibleName: { kind: "text", text: "a" },
  });
  const overAggregate = structuredClone(exactAggregate);
  const overAggregateInteraction = overAggregate.instructions[0];
  assert.ok(
    overAggregateInteraction?.kind === "interaction" &&
      "ui" in overAggregateInteraction &&
      overAggregateInteraction.ui.kind === "text" &&
      overAggregateInteraction.ui.hint !== null,
  );
  // EVIDENCE: fixture extends only the text hint beyond the aggregate byte limit.
  (overAggregateInteraction.ui as { hint: string }).hint += "h";
  assert.equal(validateInstructionPlan(overAggregate).valid, false);

  // A value equal to its button text is counted once.
  const longText = "a".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES - 1);
  const choiceWithinAggregate = interactionPlan("choice", {
    kind: "choice",
    accessibleName: defaults.choice,
    options: [
      { text: longText, value: longText },
      { text: "b", value: "b" },
    ],
  });
  const choiceOverAggregate = structuredClone(choiceWithinAggregate);
  const choiceOverInteraction = choiceOverAggregate.instructions[0];
  assert.ok(
    choiceOverInteraction?.kind === "interaction" &&
      "ui" in choiceOverInteraction &&
      choiceOverInteraction.ui.kind === "choice" &&
      choiceOverInteraction.ui.options[1] !== undefined,
  );
  // EVIDENCE: fixture extends only the second choice text beyond the aggregate byte limit.
  (choiceOverInteraction.ui.options[1] as { text: string }).text += "b";
  assert.equal(validateInstructionPlan(choiceOverAggregate).valid, false);
});

test("explicit accessible names must contain non-whitespace content", () => {
  const malformed = interactionPlan("button", {
    kind: "button",
    buttonLabel: "Continue",
    accessibleName: defaults.button,
  });
  const interaction = malformed.instructions[0];
  assert.ok(
    interaction?.kind === "interaction" && "ui" in interaction && interaction.ui.kind === "button",
  );
  // Line separators are whitespace an ASCII-only check would miss.
  // EVIDENCE: fixture replaces only the button's accessible name with whitespace text.
  (interaction.ui as { accessibleName: InteractionUiPayload["accessibleName"] }).accessibleName = {
    kind: "text",
    text: "\u2028\u2029",
  };
  assert.equal(validateInstructionPlan(malformed).valid, false);
});

test("an oversized accessible name or choice value is refused by the plan validator", () => {
  // Each oversized ASCII field exceeds the aggregate budget left by the other authored strings by one byte.
  const oversizedBeside = (otherAuthoredText: string) =>
    "a".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES - otherAuthoredText.length + 1);
  const button = interactionPlan("button", {
    kind: "button",
    buttonLabel: "Continue",
    accessibleName: defaults.button,
  });
  const hugeAccessible = structuredClone(button);
  const hugeAccessibleInteraction = hugeAccessible.instructions[0];
  assert.ok(
    hugeAccessibleInteraction?.kind === "interaction" &&
      "ui" in hugeAccessibleInteraction &&
      hugeAccessibleInteraction.ui.kind === "button",
  );
  // EVIDENCE: fixture replaces only the button's accessible name with an oversized text value.
  (
    hugeAccessibleInteraction.ui as { accessibleName: InteractionUiPayload["accessibleName"] }
  ).accessibleName = { kind: "text", text: oversizedBeside("Continue") };
  assert.equal(validateInstructionPlan(hugeAccessible).valid, false);

  const identifier = interactionPlan("choice", {
    kind: "choice",
    options: [{ text: "Visible", value: "valid" }],
    accessibleName: defaults.choice,
  });
  const hugeIdentifier = structuredClone(identifier);
  const hugeIdentifierInteraction = hugeIdentifier.instructions[0];
  assert.ok(
    hugeIdentifierInteraction?.kind === "interaction" &&
      "ui" in hugeIdentifierInteraction &&
      hugeIdentifierInteraction.ui.kind === "choice" &&
      hugeIdentifierInteraction.ui.options[0] !== undefined,
  );
  // EVIDENCE: fixture replaces only the first choice value with an oversized identifier.
  (hugeIdentifierInteraction.ui.options[0] as { value: string }).value = oversizedBeside("Visible");
  assert.equal(validateInstructionPlan(hugeIdentifier).valid, false);
});

/** Counts UTF-8 measurements while the plan validator refuses `base` with these choice options. */
function exhaustedMeasurementCount(
  base: InstructionPlan,
  options: Extract<InteractionUiPayload, { kind: "choice" }>["options"],
): number | undefined {
  const plan = structuredClone(base);
  const interaction = plan.instructions[0];
  assert.ok(interaction?.kind === "interaction" && "ui" in interaction);
  // EVIDENCE: fixture replaces only the choice options of the validated plan.
  Object.assign(interaction.ui, { options });
  return withValidationTestStatistics((finish) => {
    assert.equal(validateInstructionPlan(plan).valid, false);
    return finish();
  }).counts.interactionUtf8Measurements;
}

test("plan validation stops UTF-8 measurement once a field exhausts the aggregate", () => {
  // `interactionUtf8Measurements` is a scoped regression oracle for bounded validation work: after one field
  // exhausts the aggregate, later fields must not be encoded, or a hostile plan would cost its field
  // count times the byte budget. Exact measurement counts are not a requirement.
  const base = interactionPlan("choice", {
    kind: "choice",
    options: [{ text: "One", value: "one" }],
    accessibleName: defaults.choice,
  });
  const half = MAX_INTERACTION_AGGREGATE_UTF8_BYTES / 2;
  // Each euro sign is three UTF-8 bytes, so this text exceeds the aggregate while its UTF-16 length
  // passes the constant-time length precheck and must be encoded.
  const multibyte = "€".repeat(Math.floor(MAX_INTERACTION_AGGREGATE_UTF8_BYTES / 3) + 1);
  assert.ok(multibyte.length <= MAX_INTERACTION_AGGREGATE_UTF8_BYTES);
  for (const [name, exhausting] of [
    // The text fills half the aggregate and the value exceeds the remaining half by one byte.
    ["value after a half-budget text", { text: "a".repeat(half), value: "b".repeat(half + 1) }],
    ["multibyte first text", { text: multibyte, value: "first" }],
  ] as const) {
    const alone = exhaustedMeasurementCount(base, [exhausting]);
    assert.ok((alone ?? 0) > 0, `${name}: exhausting field measured`);
    assert.equal(
      exhaustedMeasurementCount(base, [exhausting, { text: "later", value: "x" }]),
      alone,
      name,
    );
  }
});

test("result-bearing interactions require an in-region continuation", () => {
  // Every result-bearing kind reaches the same continuation check, so text represents them.
  const root = interactionPlan("text", { kind: "text", hint: null, accessibleName: defaults.text });
  const terminalRoot = {
    ...root,
    files: [{ ...root.files[0]!, rootEndInstruction: 1, endInstruction: 1 }],
    instructions: root.instructions.slice(0, 1),
  };
  // The cut also leaves the root region without its closing end, which is a separate error.
  assert.deepEqual(
    validateInstructionPlan(terminalRoot)
      .errors.filter((error) => error.path === "$.instructions[0]")
      .map((error) => error.message),
    ["Result-bearing interaction requires a local in-region result handoff."],
  );
});

test("the plan validator refuses a choice's malformed option values, UI field, result domain and target", () => {
  const base = interactionPlan("choice", {
    kind: "choice",
    options: [
      { text: "One", value: "one" },
      { text: "Two", value: "two" },
    ],
    accessibleName: defaults.choice,
  });
  // oxlint-disable-next-line typescript/no-explicit-any -- EVIDENCE: fixture callbacks corrupt choice values, the UI shape, result domain, and target with incompatible plan values.
  const mutations: Array<(plan: any) => void> = [
    (plan) => {
      delete plan.instructions[0].ui.options[1].value;
    },
    (plan) => {
      plan.instructions[0].ui.options[1].value = ["two"];
    },
    (plan) => {
      plan.instructions[0].ui.values = [];
    },
    (plan) => {
      plan.instructions[0].expectedResult = "number";
    },
    (plan) => {
      plan.instructions[0].target = "other";
    },
  ];
  for (const mutate of mutations) {
    const malformed = structuredClone(base);
    mutate(malformed);
    assert.equal(validateInstructionPlan(malformed).valid, false);
  }
});
