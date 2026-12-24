import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../src/compiler.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { validateInteractionInstruction } from "../../src/plan/validation/interaction.js";
import {
  INTERACTION_KINDS,
  type InstructionPlan,
  type PreparedInteractionInstruction,
  type PreparedInteractionUiPayload,
} from "../../src/plan/model.js";
import {
  numberedPreparedInteraction,
  preparedInteractionOperands,
  requiredInstructionTemporaries,
} from "../../src/plan/temporary-uses.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The operands of a prepared ask's UI, numbered by one table per kind: generated code passes them in this order and the
// save's reader requires them by it. Each descriptor below lists its fields out of the table's order, so that only the
// table can give the order asserted.

const NAME = { kind: "localizedDefault", key: "answer" } as const;

/** The operands of `prepared`. */
const operands = (prepared: PreparedInteractionUiPayload) => [
  ...preparedInteractionOperands(prepared),
];

/** `value` without its field `key`: the plan leaves an absent optional operand out. */
function without<T extends object, K extends keyof T>(
  value: T,
  key: K,
): T extends unknown ? Omit<T, K> : never {
  const copy: Partial<T> = { ...value };
  delete copy[key];
  // EVIDENCE: invariant: `copy` is `value` with only `key` deleted.
  return copy as T extends unknown ? Omit<T, K> : never;
}

test("a button's operands are its label, its background and its time limit", () => {
  const button = {
    kind: "button",
    timeoutTemporary: 3,
    backgroundTemporary: 2,
    buttonLabelTemporary: 1,
    accessibleName: NAME,
  } as const;
  assert.deepEqual(operands(button), [1, 2, 3]);
  assert.deepEqual(operands(without(button, "backgroundTemporary")), [1, 3]);
  assert.deepEqual(
    operands({ kind: "button", buttonLabelTemporary: 1, accessibleName: NAME }),
    [1],
  );
});

test("a text, number or date field's operands are its hint and its prefill, a null hint taking none", () => {
  for (const field of [
    { kind: "text", prefillTemporary: 5, hintTemporary: 4, accessibleName: NAME },
    { kind: "number", prefillTemporary: 5, hintTemporary: 4, integer: true, accessibleName: NAME },
    {
      kind: "temporal",
      prefillTemporary: 5,
      temporalKind: "date",
      hintTemporary: 4,
      accessibleName: NAME,
    },
  ] as const) {
    assert.deepEqual(operands(field), [4, 5], field.kind);
  }
  // A field the plan holds as `null` takes no position, as a field it leaves out (the button's).
  assert.deepEqual(
    operands({ kind: "text", hintTemporary: null, prefillTemporary: 5, accessibleName: NAME }),
    [5],
  );
});

test("a password field's operand is its hint", () => {
  assert.deepEqual(operands({ kind: "password", hintTemporary: 6, accessibleName: NAME }), [6]);
});

test("a choice's operands are its options and its prefill; its written values are no operand", () => {
  const choice = {
    kind: "choice",
    prefillTemporary: 8,
    values: ["a", 2, null],
    optionsTemporary: 7,
    booleanPrefill: true,
    accessibleName: NAME,
  } as const;
  assert.deepEqual(operands(choice), [7, 8]);
});

test("a popup's operands are its message and its button text", () => {
  const popup = {
    kind: "popup",
    buttonTextTemporary: 10,
    messageTemporary: 9,
    accessibleName: NAME,
  } as const;
  assert.deepEqual(operands(popup), [9, 10]);
});

test("a link's operands are its address, its button text and whether it always shows its button", () => {
  const url = {
    kind: "url",
    alwaysButtonTemporary: 13,
    buttonTextTemporary: 12,
    urlTemporary: 11,
    accessibleName: NAME,
  } as const;
  assert.deepEqual(operands(url), [11, 12, 13]);
});

test("an export's operands are its text, its title and its file name", () => {
  const exported = {
    kind: "export",
    fileNameTemporary: 16,
    titleTemporary: 15,
    textTemporary: 14,
    accessibleName: NAME,
  } as const;
  assert.deepEqual(operands(exported), [14, 15, 16]);
});

test("an image request's and a form's one operand is its request", () => {
  assert.deepEqual(operands({ kind: "image", requestTemporary: 17, accessibleName: NAME }), [17]);
  assert.deepEqual(
    operands({
      kind: "form",
      shape: { kind: "booleanList" },
      requestTemporary: 18,
      accessibleName: NAME,
    }),
    [18],
  );
});

test("a temporary named by two fields has one position, its first", () => {
  assert.deepEqual(
    operands({
      kind: "url",
      urlTemporary: 3,
      buttonTextTemporary: 4,
      alwaysButtonTemporary: 3,
      accessibleName: NAME,
    }),
    [3, 4],
  );
});

test("a descriptor holds each operand's position in its field, its other fields and their order as they were", () => {
  const rows: readonly (readonly [string, PreparedInteractionUiPayload, object, number[]])[] = [
    [
      "the title before the prefill, whatever their numbers and the fields' order",
      { kind: "import", prefillTemporary: 4, titleTemporary: 9, accessibleName: NAME },
      { kind: "import", prefillTemporary: 1, titleTemporary: 0, accessibleName: NAME },
      [9, 4],
    ],
    [
      "a null hint takes no position",
      { kind: "text", prefillTemporary: 5, hintTemporary: null, accessibleName: NAME },
      { kind: "text", prefillTemporary: 0, hintTemporary: null, accessibleName: NAME },
      [5],
    ],
    [
      "a button without its background",
      { kind: "button", timeoutTemporary: 3, buttonLabelTemporary: 1, accessibleName: NAME },
      { kind: "button", timeoutTemporary: 1, buttonLabelTemporary: 0, accessibleName: NAME },
      [1, 3],
    ],
    [
      "a repeated temporary at its first position",
      {
        kind: "url",
        alwaysButtonTemporary: 3,
        buttonTextTemporary: 4,
        urlTemporary: 3,
        accessibleName: NAME,
      },
      {
        kind: "url",
        alwaysButtonTemporary: 0,
        buttonTextTemporary: 1,
        urlTemporary: 0,
        accessibleName: NAME,
      },
      [3, 4],
    ],
    [
      "metadata",
      {
        kind: "choice",
        prefillTemporary: 8,
        values: ["a", 2, null],
        optionsTemporary: 7,
        booleanPrefill: true,
        accessibleName: NAME,
      },
      {
        kind: "choice",
        prefillTemporary: 1,
        values: ["a", 2, null],
        optionsTemporary: 0,
        booleanPrefill: true,
        accessibleName: NAME,
      },
      [7, 8],
    ],
  ];
  for (const [name, prepared, descriptor, wanted] of rows) {
    const numbered = numberedPreparedInteraction(prepared);
    // Entries, so that the fields' order counts: generated code writes the descriptor as it stands.
    assert.deepEqual(Object.entries(numbered.descriptor), Object.entries(descriptor), name);
    assert.deepEqual(numbered.operands, wanted, name);
  }
});

/** A plan with a prepared ask of every kind. */
function everyKindPlan(): InstructionPlan {
  const source = [
    'let h = "hint"',
    "let a = askText(h, hint: h, prefill: h)",
    "let b = askInteger(h, hint: h, prefill: 2)",
    "let c = askDate(h, hint: h)",
    "let d = askPassword(h, hint: h)",
    'let e = askChoice "A ${h}", "B", prefill: "B"',
    'showButton h, background: "#ff0000", timeout: 2 s',
    "showPopup(message: h, buttonText: h)",
    'openUrl("https://example.com", buttonText: h, alwaysButton: true)',
    'exportText(h, title: h, fileName: "a.txt")',
    "let k = importText(title: h, prefill: h)",
    "let i = askImage(h, allowSkip: true)",
    'let j = askForm(fields: { name: "" })',
    "exit",
  ].join("\n");
  const result = compileProject([{ path: "main.tease", source }], { images: [] });
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

test("a compiled prepared ask of every kind reads its speaker, then its operands in the table's order", () => {
  const plan = everyKindPlan();
  const kinds = new Set<string>();
  for (const instruction of plan.instructions) {
    if (instruction.kind !== "interaction" || !("preparedUi" in instruction)) continue;
    kinds.add(instruction.preparedUi.kind);
    assert.deepEqual(
      [...requiredInstructionTemporaries(instruction, null)],
      [instruction.speakerTemporary, ...preparedInteractionOperands(instruction.preparedUi)],
      instruction.preparedUi.kind,
    );
  }
  assert.deepEqual([...kinds].sort(), [...INTERACTION_KINDS].sort());
});

/** The fields of `kind`'s row in the operand table, in its order: those its operand reader reads. */
function operandRow(kind: PreparedInteractionUiPayload["kind"]): readonly string[] {
  const read: string[] = [];
  // (the table is private to its module: a UI that records each field read stands for it)
  const recording = new Proxy(
    { kind },
    {
      get(_target, field) {
        if (field !== "kind" && typeof field === "string") read.push(field);
        return field === "kind" ? kind : undefined;
      },
    },
  );
  // EVIDENCE: invariant: the reader reads `kind` and then the row's fields, each absent here.
  preparedInteractionOperands(recording as PreparedInteractionUiPayload);
  return read;
}

/** The fields of `ask`'s prepared UI that the validator reads or asks for, with the UI as compiled. */
function validatorReads(ask: PreparedInteractionInstruction, temporaryCount: number) {
  const read = new Set<string>();
  const recording = new Proxy(Object.fromEntries(Object.entries(ask.preparedUi)), {
    get(target, field) {
      if (typeof field !== "string") return undefined;
      read.add(field);
      return target[field];
    },
    has(target, field) {
      if (typeof field === "string") read.add(field);
      return field in target;
    },
  });
  validateInteractionInstruction({ ...ask, preparedUi: recording }, "$", temporaryCount, []);
  return read;
}

const OUT_OF_RANGE = "Temporary reference is outside the plan's temporary range.";
const REPEATED = "Prepared interaction temporaries must be pairwise distinct.";
const UNSUPPORTED = "Prepared interaction UI payload contains unsupported fields.";
/** Fields the validator refuses for a kind and still holds to the temporary range: a password takes no prefill. */
const REFUSED_FIELDS: Partial<Record<string, readonly string[]>> = {
  password: ["prefillTemporary"],
};

// The validator's temporary checks are a copy of the operand table at the plan boundary: an operand it misses would
// carry an unchecked temporary into the runtime. A field the validator holds to the temporary range must be in the
// row, unless the validator refuses it for the kind (`REFUSED_FIELDS`).
test("the plan validator holds each operand of the table's rows, and no other field, to the temporaries' rules", () => {
  const plan = everyKindPlan();
  const asks = plan.instructions.flatMap((instruction, index) =>
    instruction.kind === "interaction" && "preparedUi" in instruction
      ? [{ index, ask: instruction, row: operandRow(instruction.preparedUi.kind) }]
      : [],
  );
  const fields = new Set(
    asks.flatMap(({ ask, row }) => [
      ...row,
      ...Object.keys(ask.preparedUi),
      ...validatorReads(ask, plan.temporaryCount),
    ]),
  );
  fields.delete("kind");
  /** The messages validation gives at `field` of the ask at `index` with `value` there, and whether it refuses the UI. */
  const validated = ({ index, ask }: (typeof asks)[number], field: string, value: number) => {
    const path = `$.instructions[${index}].preparedUi`;
    const preparedUi = { ...ask.preparedUi, [field]: value };
    const instructions = plan.instructions.with(index, { ...ask, preparedUi });
    const errors = validateInstructionPlan({ ...plan, instructions }).errors;
    return {
      at: errors.filter((error) => error.path === `${path}.${field}`).map((e) => e.message),
      refused: errors.some((error) => error.path === path && error.message === UNSUPPORTED),
    };
  };
  assert.deepEqual(
    asks.map(({ ask }) => ask.preparedUi.kind).sort(),
    [...INTERACTION_KINDS].sort(),
  );
  for (const each of asks) {
    const { ask, row } = each;
    const kind = ask.preparedUi.kind;
    assert.notEqual(row.length, 0, kind);
    for (const field of fields) {
      const outside = validated(each, field, plan.temporaryCount + 1);
      if (row.includes(field)) {
        assert.ok(outside.at.includes(OUT_OF_RANGE), `${kind}.${field}: out of range, not refused`);
        const repeated = validated(each, field, ask.speakerTemporary);
        assert.ok(repeated.at.includes(REPEATED), `${kind}.${field}: the speaker's, not refused`);
      } else if (REFUSED_FIELDS[kind]?.includes(field)) {
        assert.ok(
          validated(each, field, plan.temporaryCount).refused,
          `${kind}.${field}: accepted`,
        );
      } else {
        assert.ok(!outside.at.includes(OUT_OF_RANGE), `${kind}.${field}: checked, not in the row`);
      }
    }
  }
});

function compiled(
  source: string,
  options: Parameters<typeof compileSource>[1] = {},
  warnings: readonly string[] = [],
) {
  const plan = compileValidPlan(source, options, warnings);
  assert.equal(validateInstructionPlan(plan).valid, true);
  return plan;
}

test("prepared-plan validation refuses a prepared UI of a kind no row of the operand table has", () => {
  const asked = compiled("let answer = askText hint\nexit", { globals: ["hint"] }, ["TSV078"]);
  // Refused, not thrown on: an inherited name, or not a string at all.
  for (const kind of ["unknown", "constructor", { toString: null }, ["text"]]) {
    const unknown = structuredClone(asked);
    const ask = unknown.instructions.find((instruction) => instruction.kind === "interaction");
    assert.ok(ask?.kind === "interaction" && "preparedUi" in ask);
    // EVIDENCE: fixture gives the prepared UI a kind the plan model does not have.
    (ask.preparedUi as { kind: unknown }).kind = kind;
    assert.equal(validateInstructionPlan(unknown).valid, false, JSON.stringify(kind));
  }
});
