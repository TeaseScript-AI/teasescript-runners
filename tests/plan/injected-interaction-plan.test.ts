import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";
import type {
  ExpressionPlan,
  Instruction,
  InstructionPlan,
  InteractionInstruction,
  InteractionUiPayload,
  PlanSourceLocation,
} from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";

// Plan validation of an interaction result's handoff, over plans with a text interaction spliced in.

const defaults = {
  button: { kind: "localizedDefault", key: "continue" },
  text: { kind: "localizedDefault", key: "answer" },
  number: { kind: "localizedDefault", key: "number" },
  choice: { kind: "localizedDefault", key: "chooseOption" },
} as const;

interface InjectedInteractionPlan {
  readonly plan: InstructionPlan;
  readonly destinationTemporary: number;
  readonly interactionInstruction: number;
  readonly handoffInstruction: number;
  readonly clearInstruction: number;
}

/** `warnings` are the codes of the warnings that the source gives, in compiler order. */
function injectTextInteraction(
  source: string,
  warnings: readonly string[] = [],
): InjectedInteractionPlan {
  return injectInteraction(
    source,
    "text",
    { kind: "text", hint: null, accessibleName: defaults.text },
    warnings,
  );
}

function injectInteraction(
  source: string,
  interactionKind: "text" | "number" | "choice",
  ui: InteractionUiPayload,
  warnings: readonly string[] = [],
): InjectedInteractionPlan {
  const compiled = compileSource(source);
  assert.deepEqual(
    compiled.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
    warnings.map((code) => `warning ${code}`),
  );
  assert.notEqual(compiled.plan, null);
  const base = structuredClone(compiled.plan!);
  const marker = "__interaction_result__";
  const targetIndex = base.instructions.findIndex((instruction) =>
    containsLiteralMarker(instruction, marker),
  );
  assert.notEqual(targetIndex, -1, source);
  assert.equal(
    base.instructions.filter((instruction) => containsLiteralMarker(instruction, marker)).length,
    1,
    source,
  );

  const destinationTemporary = base.temporaryCount + 1;
  const markerInstruction = base.instructions[targetIndex]!;
  const callTransferTemporary =
    markerInstruction.kind === "callFunction" ? destinationTemporary + 1 : null;
  const insertedInstructionCount = callTransferTemporary === null ? 2 : 3;
  // EVIDENCE: replaceLiteralMarker recursively preserves this compiler-produced instruction except for its marker.
  const original = shiftInstructionTargets(
    replaceLiteralMarker(
      base.instructions[targetIndex],
      marker,
      callTransferTemporary ?? destinationTemporary,
    ) as Instruction,
    targetIndex,
    insertedInstructionCount,
  );
  const span = original.span;
  const expectedResult =
    interactionKind === "number" ? "number" : interactionKind === "choice" ? "choice" : "string";
  const interaction: InteractionInstruction = {
    kind: "interaction",
    interactionKind,
    target: "standardChat",
    speaker: null,
    destinationTemporary,
    expectedResult,
    ui,
    span,
  };
  const plan: InstructionPlan = {
    ...base,
    temporaryCount: callTransferTemporary ?? destinationTemporary,
    files: base.files.map((file) => ({
      ...file,
      rootEndInstruction: shiftBoundary(
        file.rootEndInstruction,
        targetIndex,
        insertedInstructionCount,
      ),
      endInstruction: shiftBoundary(file.endInstruction, targetIndex, insertedInstructionCount),
    })),
    functions: base.functions.map((definition) => ({
      ...definition,
      entryInstruction: shiftBoundary(
        definition.entryInstruction,
        targetIndex,
        insertedInstructionCount,
      ),
      bodyEntryInstruction: shiftBoundary(
        definition.bodyEntryInstruction,
        targetIndex,
        insertedInstructionCount,
      ),
      implicitReturnInstruction: shiftBoundary(
        definition.implicitReturnInstruction,
        targetIndex,
        insertedInstructionCount,
      ),
      endInstruction: shiftBoundary(
        definition.endInstruction,
        targetIndex,
        insertedInstructionCount,
      ),
    })),
    instructions: [
      ...base.instructions
        .slice(0, targetIndex)
        .map((instruction) =>
          shiftInstructionTargets(instruction, targetIndex, insertedInstructionCount),
        ),
      interaction,
      ...(callTransferTemporary === null
        ? [original]
        : [
            {
              kind: "storeTemporary" as const,
              temporaryId: callTransferTemporary,
              value: temporaryExpression(destinationTemporary, span),
              expectBoolean: false,
              span,
            },
          ]),
      { kind: "clearTemporary", temporaryId: destinationTemporary, span },
      ...(callTransferTemporary === null ? [] : [original]),
      ...base.instructions
        .slice(targetIndex + 1)
        .map((instruction) =>
          shiftInstructionTargets(instruction, targetIndex, insertedInstructionCount),
        ),
    ],
  };

  const validation = validateInstructionPlan(plan);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  return {
    plan,
    destinationTemporary,
    interactionInstruction: targetIndex,
    handoffInstruction: targetIndex + 1,
    clearInstruction: targetIndex + 2,
  };
}

function shiftBoundary(value: number, insertionIndex: number, amount = 2): number {
  return value > insertionIndex ? value + amount : value;
}

function shiftInstructionTargets(
  instruction: Instruction,
  insertionIndex: number,
  amount = 2,
): Instruction {
  switch (instruction.kind) {
    case "jump":
    case "jumpIfFalse":
    case "loopControl":
    case "prepareParameterDefault":
    case "goto":
      return { ...instruction, target: shiftBoundary(instruction.target, insertionIndex, amount) };
    case "loopStart":
      return {
        ...instruction,
        continueTarget: shiftBoundary(instruction.continueTarget, insertionIndex, amount),
        target: shiftBoundary(instruction.target, insertionIndex, amount),
      };
    case "callFunction":
      return {
        ...instruction,
        returnInstruction: shiftBoundary(instruction.returnInstruction, insertionIndex, amount),
      };
    case "transfer":
      // Its destination is a file's entry, which the fixture's file entries do not move.
      throw new Error("the handoff fixture does not shift a transfer's destination");
    case "declareGlobal":
    case "declareSpeaker":
    case "setDefaultSpeaker":
    case "copyPlayerProfile":
    case "enterScope":
    case "leaveScope":
    case "declareBinding":
    case "prepareReference":
    case "validateAssignmentTarget":
    case "assign":
    case "validateCallReceiver":
    case "evaluate":
    case "storeTemporary":
    case "prepareSaySpeaker":
    case "prepareSayContextualSpeaker":
    case "prepareSayText":
    case "prepareInteractionSpeaker":
    case "clearTemporary":
    case "clearTemporaries":
    case "bindSuppliedParameter":
    case "beginFunctionDefaults":
    case "bindDefaultParameter":
    case "enterFunctionBody":
    case "returnValue":
    case "returnVoid":
    case "say":
    case "wait":
    case "startTimer":
    case "showImage":
    case "showCamera":
    case "hideCamera":
    case "showPermanentButton":
    case "storageWrite":
    case "playMedia":
    case "stopAudio":
    case "interaction":
    case "capture":
    case "fileStore":
    case "lock":
    case "end":
    case "exit":
      return instruction;
  }
  // A new instruction kind must say whether it holds an instruction index the insertion moves.
  instruction satisfies never;
}

function containsLiteralMarker(value: unknown, marker: string): boolean {
  if (Array.isArray(value)) return value.some((item) => containsLiteralMarker(item, marker));
  if (typeof value !== "object" || value === null) return false;
  // EVIDENCE: after array and null checks, this read-only traversal examines the remaining object's enumerable values.
  const record = value as Record<string, unknown>;
  if (record.kind === "literal" && record.value === marker) return true;
  return Object.values(record).some((nested) => containsLiteralMarker(nested, marker));
}

function replaceLiteralMarker(
  value: unknown,
  marker: string,
  destinationTemporary: number,
  // oxlint-disable-next-line anti-slop/no-unknown-returns -- EVIDENCE: recursive heterogeneous plan transformation returns unknown until its instruction caller restores and checks the contract.
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => replaceLiteralMarker(item, marker, destinationTemporary));
  }
  if (typeof value !== "object" || value === null) return value;
  // EVIDENCE: after array and null checks, replacement copies the remaining object's own enumerable fields.
  const record = value as Record<string, unknown>;
  if (record.kind === "literal" && record.value === marker) {
    // oxlint-disable-next-line anti-slop/no-known-value-widening -- EVIDENCE: marker replacement returns an unvalidated temporary expression through this recursive unknown-data transformer.
    return {
      kind: "temporary",
      temporaryId: destinationTemporary,
      span: structuredClone(record.span),
    };
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, nested]) => [
      key,
      replaceLiteralMarker(nested, marker, destinationTemporary),
    ]),
  );
}

type ExternalRecord = Record<string, unknown>;

function externalRecord(value: unknown, label: string): ExternalRecord {
  assert.equal(typeof value, "object", `${label} must be an object`);
  assert.notEqual(value, null, `${label} must not be null`);
  // EVIDENCE: the preceding assertions exclude primitives and null before external fields are inspected.
  return value as ExternalRecord;
}

function externalArray(value: unknown, label: string): unknown[] {
  assert.ok(Array.isArray(value), `${label} must be an array`);
  return value;
}

function externalInstructions(plan: ExternalRecord): unknown[] {
  return externalArray(plan.instructions, "plan instructions");
}

function temporaryExpression(temporaryId: number, span: PlanSourceLocation): ExpressionPlan {
  return { kind: "temporary", temporaryId, span };
}

function literalExpression(
  value: string | number | boolean | null,
  span: PlanSourceLocation,
): ExpressionPlan {
  return { kind: "literal", value, span };
}

test("handoff shapes that would reach invalid runtime states are rejected", () => {
  const injected = injectTextInteraction('let answer = "__interaction_result__"\nsay answer\nexit');
  const span = injected.plan.instructions[injected.handoffInstruction]!.span;
  assert.equal(validateInstructionPlan(injected.plan).valid, true);
  // Compiler-produced instructions are valid on their own, so rows using them are invalid only
  // through their local handoff position.
  const bases = compileSource('wait 1 s\nsay "x", instant\nexit');
  assert.deepEqual(bases.diagnostics, []);
  const [validWait, validSay] = bases.plan!.instructions;
  assert.ok(validWait?.kind === "wait" && validSay?.kind === "say");
  const handoffPath = `$.instructions[${injected.handoffInstruction}]`;
  const clearPath = `$.instructions[${injected.clearInstruction}]`;
  const mutated = (mutate: (plan: ExternalRecord) => void, source = injected.plan) => {
    const plan = externalRecord(structuredClone(source), "plan");
    mutate(plan);
    return plan;
  };

  const targetInjected = injectTextInteraction(
    [
      'if true { say "before" } else { say "other" }',
      'let answer = "__interaction_result__"',
      "say answer",
      "exit",
    ].join("\n"),
    ["TSV065"],
  );
  const jumpIndex = targetInjected.plan.instructions.findIndex(
    (instruction) => instruction.kind === "jump",
  );
  assert.notEqual(jumpIndex, -1);

  // Accepting any of the invariant rows lets a validated plan reach a snapshot that validation
  // then rejects: a handoff missing at the next commit boundary, a destination still occupied when
  // the interaction runs again, or a handoff entered without its completed interaction.
  const rows: readonly {
    readonly id: string;
    readonly plan: ExternalRecord;
    readonly paths: readonly string[];
  }[] = [
    {
      id: "PR194-second-blocking-action",
      plan: mutated((plan) => {
        externalInstructions(plan)[injected.handoffInstruction] = { ...validWait, span };
      }),
      paths: [handoffPath],
    },
    {
      id: "PR194-missing-clear",
      plan: mutated((plan) => {
        externalInstructions(plan)[injected.clearInstruction] = { ...validSay, span };
      }),
      paths: [clearPath],
    },
    {
      id: "PR194-wrong-clear",
      plan: mutated((plan) => {
        plan.temporaryCount = injected.plan.temporaryCount + 1;
        externalRecord(externalInstructions(plan)[injected.clearInstruction], "clear").temporaryId =
          injected.destinationTemporary + 1;
      }),
      paths: [clearPath],
    },
    {
      id: "PR194-second-producer",
      plan: mutated((plan) => {
        externalInstructions(plan)[injected.clearInstruction] = {
          kind: "storeTemporary",
          temporaryId: injected.destinationTemporary,
          value: literalExpression("x", span),
          expectBoolean: false,
          span,
        };
      }),
      // Replacing the cleanup with a producer breaks both owner-only production and cleanup.
      paths: [`$.instructions[${injected.interactionInstruction}].destinationTemporary`, clearPath],
    },
    {
      id: "PR194-handoff-entry-target",
      plan: mutated((plan) => {
        externalRecord(externalInstructions(plan)[jumpIndex], "jump").target =
          targetInjected.handoffInstruction;
      }, targetInjected.plan),
      paths: [`$.instructions[${targetInjected.handoffInstruction}]`],
    },
  ];
  for (const row of rows) {
    const before = structuredClone(row.plan);
    assert.deepEqual(
      validateInstructionPlan(row.plan).errors.map((error) => [error.code, error.path]),
      row.paths.map((path) => ["TSC002", path]),
      row.id,
    );
    assert.deepEqual(row.plan, before, row.id);
  }
});
