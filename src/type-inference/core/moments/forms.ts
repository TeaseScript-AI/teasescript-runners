import type { FormFieldEvidence, SyntaxEvidence } from "../../graph.js";
import {
  fieldDecision,
  joinedDecision,
  type FieldDecision,
  type FieldRead,
} from "../contract/form-answers.js";
import { unknownItem } from "../contract/kinds.js";
import { makeItem, REASON, type Item } from "../items.js";
import { propertyStep } from "../projection-steps.js";
import { find } from "./maps.js";
import {
  DICT,
  kindsIn,
  SUMMED,
  type Value,
  type Values,
  namedKinds,
} from "./values.js";

type Form = Extract<SyntaxEvidence, { readonly kind: "form" | "toggleDict" }>;

/** The same field decisions for the walk's answer and the plan that checks it at opening (V30 §20). */
export function formOf(values: Values, evidence: Form, fields: Value) {
  if (evidence.kind === "toggleDict") {
    const dict: FieldDecision = { numeric: null, answer: ["boolean"], unproved: false };
    return { shape: "dict" as const, dict, unproved: -1 };
  }
  const decide = (given: Value, written: FormFieldEvidence | null): FieldDecision => {
    values.charge();
    const read: FieldRead = function* (path) {
      return itemsAt(values, given, path);
    };
    const step = fieldDecision(read, written).next();
    if (!step.done) throw new Error("A form's read of the walk waited on a demand.");
    return step.value;
  };
  if (evidence.fields !== null) {
    const entries = evidence.fields.map((field) => ({
      name: field.name,
      decision: decide(
        find(fields.parts, values.name(propertyStep(field.name))) ?? values.unknown,
        field,
      ),
    }));
    return {
      shape: "object" as const,
      fields: entries,
      unproved: entries.findIndex((f) => f.decision.unproved),
    };
  }
  if (evidence.entries !== null) {
    const entries = evidence.entries.map((entry) =>
      decide(
        find(fields.cells, values.entryPosition(entry.name)) ?? fields.element ?? values.unknown,
        entry,
      ),
    );
    return {
      shape: "dict" as const,
      dict: joinedDecision(entries),
      unproved: entries.findIndex((f) => f.unproved),
    };
  }
  if (!fields.known || fields.kinds !== DICT)
    return { shape: "unknown" as const };
  const dict = decide(values.element(fields), null);
  return { shape: "dict" as const, dict, unproved: dict.unproved ? 0 : -1 };
}

/** Read the field rule's bounded paths. Missing, possibly missing and unknown are distinct. */
// NOT KNOWN (value): the item for data from outside is added below
function itemsAt(values: Values, given: Value, path: readonly string[]): Item[] {
  const missing = unknownItem(REASON.missing);
  const open = unknownItem(REASON.external);
  let value = given;
  let absent = false;
  for (const step of path) {
    if (!value.known || (value.marks & SUMMED) !== 0) return [open];
    if (step === "element") {
      value = values.element(value);
      continue;
    }
    const name = values.name(step);
    const has = values.hasPart(value, name);
    if (has === "no") return [missing];
    if (has === "not known") return [open];
    absent ||= has === "maybe";
    value = find(value.parts, name)!;
  }
  const items = value.unknown ? [] : kindsIn(namedKinds(value)).map((kind) => makeItem(kind));
  if (absent) items.push(missing);
  if (!value.known || (value.marks & SUMMED) !== 0) items.push(open);
  return items;
}
