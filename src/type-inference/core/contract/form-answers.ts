import type { FormNumericKind } from "../../../plan/model.js";
import type { FormFieldEvidence, FormFieldSyntax, PlaceId, SyntaxEvidence } from "../../graph.js";
import { joinSteps } from "../budget.js";
import type { Contract } from "../contract.js";
import { makeItem, REASON, type Item, type ItemTag } from "../items.js";
import { formFieldKind } from "../method-categories.js";
import { propertyStep } from "../program.js";
import { Retained, retainedModule } from "../retained/retained.js";
import type { Work } from "../solver.js";
import { unknownItem } from "./kinds.js";

// An `askForm` field's decision (V30 §20; #5778's design round, 77802 on #5696): one decision, from the type of what
// the field is written with, admits the ask, gives the plan a number start's kind and types the answer.

/** The kinds a field answers: its composer's, or `null` where it may be absent. */
export type FieldAnswerKind = NonNullable<ReturnType<typeof formFieldKind>> | "null";

/** The decision of a field: the plan's kind for a number start, the answer's kinds, and whether it is unproved. */
export interface FieldDecision {
  /** The kind the plan gives a number start where no `type:` or `options:` decides the field; `null` where none can. */
  readonly numeric: FormNumericKind | null;
  /** The answer's kinds (`null` among them where it may be absent); `null` where the form decides from values. */
  readonly answer: readonly FieldAnswerKind[] | null;
  /** Whether the field may start as a number of no proved kind, which the ask's refusal holds (#5696). */
  readonly unproved: boolean;
}

/** The contract's kinds at a path below the field's value: a start, a descriptor's property, or the value itself. */
export type FieldRead = (path: readonly string[]) => Work<readonly Item[]>;

/** The contract's kinds of `value` at `path` below it: the kinds it may have, a type test's proof at its read applied. */
function contractRead(contract: Contract, value: PlaceId): FieldRead {
  // #1668: a form's read: its includer records `opaque`
  return (path) =>
    path.length === 0 ? contract.contractOfValue(value) : contract.contractOfValueAt(value, path);
}

/**
 * The decision of a field (`FieldDecision`) as the form decides its kind when it opens (`materializeField`): a `type:`
 * or `options:` the source writes in place (`written`) decides it; else each kind its value may have does: a start's
 * own, a cycle's options, a descriptor's `type:`, `options:` and `value:` as their kinds show them. A number start takes
 * `number` where its type holds one, else `integer`; an unknown that may be a value is unproved.
 */
export function* fieldDecision(
  read: FieldRead,
  written: FormFieldSyntax | null,
): Work<FieldDecision> {
  const optional = written?.optional ?? false;
  if (written?.typed === true) return decided(null, typedAnswer(written), optional);
  if (written?.options === true) {
    // #1668: a form's read: its includer records `opaque`
    const start = written.list ? [] : yield* read(["value"]);
    return decided(null, optionsAnswer(start, written.cycle), optional);
  }
  // #1668: a form's read: its includer records `opaque`
  return decision(yield* shownOf(yield* read([]), read, true, written === null ? null : optional));
}

/** A field's answer where its `type:` written as text decides it; a cycle's by its options; none for other text. */
function typedAnswer(written: FormFieldSyntax): readonly FieldAnswerKind[] | null {
  if (written.type === "cycle") return cycleAnswer(written.cycle);
  const kind = written.type === null ? undefined : formFieldKind(written.type);
  return kind === undefined ? null : [kind];
}

/**
 * A field with `options:`: a toggle where its start is a Boolean, a cycle of its options' kinds where it has none or one
 * of another kind; decided from values where it may be a Boolean or not.
 */
function optionsAnswer(
  start: readonly Item[],
  cycle: FormFieldSyntax["cycle"],
): readonly FieldAnswerKind[] | null {
  if (start.length > 0 && start.every((item) => item.tag === "boolean")) return ["boolean"];
  return start.some((item) => item.tag === "boolean" || open(item)) ? null : cycleAnswer(cycle);
}

function cycleAnswer(cycle: FormFieldSyntax["cycle"]): readonly FieldAnswerKind[] | null {
  return cycle === null ? null : cycle.map((kind) => (kind === "text" ? "string" : kind));
}

function decided(
  numeric: FormNumericKind | null,
  answer: readonly FieldAnswerKind[] | null,
  optional: boolean,
): FieldDecision {
  return {
    numeric,
    answer: answer === null || !optional ? answer : [...answer, "null"],
    unproved: false,
  };
}

/** An unknown that may be a value, not only a property the value lacks. */
function open(item: Item): boolean {
  return item.tag === "unknown" && (item.reasons & ~REASON.missing) !== 0;
}

/** Whether every value at a path is of `tag`, none absent. */
function always(items: readonly Item[], tag: string): boolean {
  return items.length > 0 && items.every((item) => item.tag === tag);
}

/** Whether a property may be present: a kind at it, not only its absence. */
function maybe(items: readonly Item[]): boolean {
  return items.some((item) => item.tag !== "unknown" || open(item));
}

/** What a field's value shows over each kind it may have: number kinds, answer kinds, and what leaves it open. */
interface Shown {
  readonly numbers: readonly FormNumericKind[];
  readonly answers: readonly FieldAnswerKind[];
  /** Whether the form decides the answer from values: a `type:` or options the kinds do not show. */
  readonly fromValues: boolean;
  readonly unproved: boolean;
  readonly optional: boolean;
}

const NOTHING: Shown = {
  numbers: [],
  answers: [],
  fromValues: false,
  unproved: false,
  optional: false,
};

function joined(shown: readonly Shown[]): Shown {
  return {
    numbers: shown.flatMap((each) => each.numbers),
    answers: shown.flatMap((each) => each.answers),
    fromValues: shown.some((each) => each.fromValues),
    unproved: shown.some((each) => each.unproved),
    optional: shown.some((each) => each.optional),
  };
}

/**
 * What a field's value (`whole`), or a descriptor's `value:`, shows by each kind it may have: a number's kind, a
 * scalar's answer, a cycle's or descriptor's (`descriptorShown`), an unknown that may be a value unproved; `null` or
 * another kind stops the form as it opens ("add a type", "cannot start as") and shows nothing.
 */
function* shownOf(
  items: readonly Item[],
  read: FieldRead,
  whole: boolean,
  written: boolean | null,
): Work<Shown> {
  const each = items.map((item): Shown => {
    switch (item.tag) {
      case "integer":
      case "number":
        return { ...NOTHING, numbers: [item.tag] };
      case "string":
      case "boolean":
      case "date":
      case "time":
      case "datetime":
        return { ...NOTHING, answers: [item.tag] };
      case "unknown":
        return { ...NOTHING, unproved: open(item) };
      case "list":
        return { ...NOTHING, fromValues: whole };
      default:
        return NOTHING;
    }
  });
  const descriptor =
    whole && items.some((item) => item.tag === "object")
      ? yield* descriptorShown(read, written)
      : NOTHING;
  return joined([...each, descriptor, { ...NOTHING, unproved: items.length === 0 }]);
}

/**
 * A descriptor's `type:`, `options:` and `value:`, each as its kinds show it present, absent or either; its `optional:`
 * as written in place (`written`), else as its kinds show it.
 */
function* descriptorShown(read: FieldRead, written: boolean | null): Work<Shown> {
  // #1668: a form's read: its includer records `opaque`
  const type = yield* read(["type"]);
  // #1668: a form's read: its includer records `opaque`
  const options = yield* read(["options"]);
  // #1668: a form's read: its includer records `opaque`
  const optional = written ?? maybe(yield* read(["optional"]));
  const own = { ...NOTHING, fromValues: maybe(type), optional };
  if (always(type, "string")) return own;
  // #1668: a form's read: its includer records `opaque`
  const start = yield* read(["value"]);
  const toggle = start.length > 0 && start.every((item) => item.tag === "boolean");
  const cycle: Shown = !maybe(options)
    ? NOTHING
    : toggle
      ? { ...NOTHING, answers: ["boolean"] }
      : { ...NOTHING, fromValues: true };
  if (always(options, "list") || !maybe(start)) return joined([own, cycle]);
  return joined([own, cycle, yield* shownOf(start, read, false, written)]);
}

/** A field's decision from what its value shows. */
function decision(shown: Shown): FieldDecision {
  const numeric: FormNumericKind | null = shown.numbers.includes("number")
    ? "number"
    : shown.numbers.includes("integer")
      ? "integer"
      : null;
  const all: readonly FieldAnswerKind[] = [
    ...shown.answers,
    ...(numeric === null ? [] : [numeric]),
    ...(shown.optional ? ["null" as const] : []),
  ];
  const answers = all.filter((kind, at) => all.indexOf(kind) === at);
  return {
    numeric,
    answer: shown.fromValues || answers.length === 0 ? null : answers,
    unproved: shown.unproved,
  };
}

/**
 * The decisions of a dict's entries written in place, joined (V30 §20): one plan kind for every number start, `number`
 * where any entry's is; each answer kind of any entry, `integer` as `number` where any entry answers a number, whatever
 * the starts (design report 77802 clause 3); decided from values, or unproved, where any entry is.
 */
export function joinedDecision(decisions: readonly FieldDecision[]): FieldDecision {
  const numerics = decisions.map((each) => each.numeric);
  const numeric: FormNumericKind | null = numerics.includes("number")
    ? "number"
    : numerics.includes("integer")
      ? "integer"
      : null;
  const answers = decisions.flatMap((each) => each.answer ?? []);
  const all = answers.includes("number")
    ? answers.map((kind) => (kind === "integer" ? "number" : kind))
    : answers;
  return {
    numeric,
    answer:
      decisions.length === 0 || decisions.some((each) => each.answer === null)
        ? null
        : [...new Set(all)],
    unproved: decisions.some((each) => each.unproved),
  };
}

/** Each form's fields by their steps (`propertyStep`), made once per evidence. */
const FORM_FIELD_STEPS = retainedModule<object, ReadonlyMap<string, FormFieldEvidence>>(
  "form-answers.FORM_FIELD_STEPS",
  "weakMap",
);

/**
 * `askForm`'s answer at a path: the object or dict (and `null` where cancellable); a field's or a dict's entry's by its
 * decision (`fieldDecision`; a written dict's entries joined, `joinedDecision`), each kind possible where it is one of
 * several, outside data where the form decides it from values; nothing below a field. A dict of toggles: the dict (and
 * `null` where cancellable), each value a Boolean.
 */
export function* formAnswerItems(
  contract: Contract,
  ask: {
    readonly evidence?: SyntaxEvidence;
    readonly named: readonly { readonly name: string; readonly value: PlaceId }[];
  },
  rest: { readonly length: number; at(index: number): string | undefined },
): Work<Item[]> {
  const evidence = ask.evidence;
  if (evidence?.kind === "toggleDict")
    return rest.length === 0
      ? orNull(["dict"], evidence.cancellable)
      : rest.length === 1 && rest.at(0) === "element"
        ? [makeItem("boolean")]
        : [];
  const fields = ask.named.find((argument) => argument.name === "fields")?.value;
  if (evidence?.kind !== "form" || fields === undefined) return [unknownItem(REASON.external)];
  if (evidence.fields === null) {
    // #1668: a form's read: its includer records `opaque`
    const whole = yield* contract.contractOfValue(fields);
    if (whole.length === 0 || !whole.every((item) => item.tag === "dict"))
      return [unknownItem(REASON.external)];
    if (rest.length === 0) return orNull(["dict"], evidence.cancellable);
    if (rest.length > 1 || rest.at(0) !== "element") return [];
    if (evidence.entries !== null) {
      const decisions: FieldDecision[] = [];
      for (const entry of evidence.entries)
        decisions.push(yield* fieldDecision(contractRead(contract, entry.value), entry));
      return answerItems(joinedDecision(decisions));
    }
    const read: FieldRead = (path) =>
      // #1668: a form's read: its includer records `opaque`
      contract.contractOfValueAt(fields, joinSteps(["element"], path));
    return answerItems(yield* fieldDecision(read, null));
  }
  if (rest.length === 0) return orNull(["object"], evidence.cancellable);
  if (rest.length > 1) return [];
  let steps = FORM_FIELD_STEPS().get(evidence);
  if (steps === undefined) {
    steps = Retained.map(
      "form-answers.FORM_FIELD_STEPS[]",
      evidence.fields.map((field) => [propertyStep(field.name), field] as const),
    );
    FORM_FIELD_STEPS().set(evidence, steps);
  }
  const field = steps.get(rest.at(0)!);
  if (field === undefined) return [unknownItem(REASON.missing)];
  return answerItems(yield* fieldDecision(contractRead(contract, field.value), field));
}

function answerItems(decision: FieldDecision): Item[] {
  return decision.answer === null ? [unknownItem(REASON.external)] : orNull(decision.answer, false);
}

/** An answer of one of `kinds`, certain where it is one; else, or where it may be `null`, each possible. */
function orNull(kinds: readonly ItemTag[], nullable: boolean): Item[] {
  const all: readonly ItemTag[] = [...kinds, ...(nullable ? ["null" as const] : [])];
  return all.map((kind) => makeItem(kind, null, all.length > 1 ? { cert: "pos" } : {}));
}
