import type { FormNumericKind } from "../../../plan/model.js";
import { VALUE_KINDS, type ValueKind } from "../../../values/value-kinds.js";
import type { FormFieldEvidence, FormFieldSyntax, PlaceId, SyntaxEvidence } from "../../graph.js";
import { joinParts, joinSteps } from "../budget.js";
import type { Contract } from "../contract.js";
import { SELECTED_TEXT, SELECTED_VALUE } from "../definitions.js";
import { isMissing, makeItem, REASON, type Item, type ItemTag } from "../items.js";
import { formFieldKind } from "../method-categories.js";
import { propertyStep } from "../program.js";
import { Retained, retainedModule } from "../retained/retained.js";
import type { Decision, Work } from "../solver.js";
import { unknownItem } from "./kinds.js";
import { optionEdits, type OptionEdits } from "./option-edits.js";
import { type DictField, survivingFields } from "./written-source.js";

// An `askForm` field's decision (V30 §20; #5778's design round, 77802 on #5696): one decision, from the type of what
// the field is written with, admits the ask, gives the plan a number start's kind and types the answer.

/** The decision of a field: what the plan and the answer take from it, and what stops it. */
export interface FieldDecision {
  /** The kind the plan gives a number start where no `type:` or `options:` decides the field; `null` where none can. */
  readonly numeric: FormNumericKind | null;
  /**
   * The answer's kinds (`null` among them where it may be absent); `null` where the form decides from values, and none
   * while a value read still has none, as the answer goes round a loop into its own options, or beside `dictOptions`.
   */
  readonly answer: readonly ValueKind[] | null;
  /** Whether the field may start as a number of no proved kind, which the ask's refusal holds (#5775). */
  readonly unproved: boolean;
  /** Whether its `options:` are surely a dict, which no field takes (V30 §20): the form would stop as it opens. */
  readonly dictOptions: boolean;
}

/** The contract's kinds at a path below the field's value: a start, a descriptor's property, or the value itself. */
export type FieldRead = (path: readonly string[]) => Work<readonly Item[]>;

/** The edits of the options at a path below the field's value (`optionEdits`). */
export type FieldEdits = (path: readonly string[]) => Work<OptionEdits>;

/** The contract's kinds of `value` at `path` below it: the kinds it may have, a type test's proof at its read applied. */
function contractRead(contract: Contract, value: PlaceId): FieldRead {
  // #1668: a form's read: its includer records `opaque`
  return (path) =>
    path.length === 0 ? contract.contractOfValue(value) : contract.contractOfValueAt(value, path);
}

/** What `objectFieldRead` gives for a descriptor's start with no kind yet, told from a settled read by identity. */
const UNREAD: readonly Item[] = Object.freeze([]);

/** A descriptor's start on its completed kinds: with none, as in a function that never returns, it is absent. */
const START: Decision = {
  choose: (input) => (input.length === 0 ? "absent" : "own"),
  answer: (choice, input) => (choice === "absent" ? [unknownItem(REASON.missing)] : input),
};

/** The kinds of a descriptor's `value:`, its settled lack of any decided (`START`): a demand once per field's value. */
export function* startKinds(contract: Contract, value: PlaceId): Work<readonly Item[]> {
  const site = contract.pass.program.ownPlaces[value]?.site ?? null;
  // #1668: a form's read: its includer records `opaque`
  return yield {
    key: joinParts("fs", value),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // #1668: a form's read: its includer records `opaque`
    make: () => contract.contractOfValueAt(value, ["value"]),
    decision: START,
  };
}

/**
 * `contractRead` for an object's field, whose descriptor's start may wait for its first kind: it may be the answer's
 * own (#9781). A dict's entries do not wait: their answers are joined, and waiting for one loses plans (#8101).
 */
function objectFieldRead(contract: Contract, value: PlaceId): FieldRead {
  const read = contractRead(contract, value);
  return function* (path) {
    // #1668: a form's read: its includer records `opaque`
    if (path.length !== 1 || path[0] !== "value") return yield* read(path);
    // #1668: a form's read: its includer records `opaque`
    const start = yield* startKinds(contract, value);
    return start.length === 0 ? UNREAD : start;
  };
}

/**
 * The decision of a field as the form decides its kind when it opens (`materializeField`): by a `type:` or `options:`
 * the source writes in place (`written`), else by each kind its value may have: a start's own, a cycle's options, a
 * descriptor's `type:`, `options:` and `value:`. A number start takes `number` where its type holds one, else `integer`;
 * an unknown that may be a value is unproved.
 */
export function* fieldDecision(
  read: FieldRead,
  written: FormFieldSyntax | null,
  edits: FieldEdits,
): Work<FieldDecision> {
  // #1668: a form's read: its includer records `opaque`
  if (yield* hasDictOptions(read, written))
    return { numeric: null, answer: [], unproved: false, dictOptions: true };
  const optional = written?.optional ?? false;
  if (written?.typed === true)
    // #1668: a form's read: its includer records `opaque`
    return decided(yield* typedAnswer(read, written, edits), optional);
  if (written?.options === true)
    // #1668: a form's read: its includer records `opaque`
    return decided(
      written.list
        ? yield* cycleAnswer(read, [], edits)
        : yield* optionsAnswer(read, yield* read(["value"]), edits),
      optional,
    );
  // #1668: a form's read: its includer records `opaque`
  const whole = yield* read([]);
  // #1668: a form's read: its includer records `opaque`
  return decision(yield* shownOf(whole, read, true, written === null ? null : optional, edits));
}

/**
 * `FieldDecision.dictOptions`: whatever a `type:` that is not written as text holds; one that is and takes no options
 * has an error of its own.
 */
function* hasDictOptions(read: FieldRead, written: FormFieldSyntax | null): Work<boolean> {
  if (written?.list === true) return false;
  const type = written?.type ?? null;
  if (type !== null && type !== "cycle" && type !== "boolean") return false;
  // #1668: a form's read: its includer records `opaque`
  if (!always(yield* read([]), "object")) return false;
  // #1668: a form's read: its includer records `opaque`
  return always(yield* read(["options"]), "dict");
}

/** A field's answer where its `type:` written as text decides it; a cycle's by its options; none for other text. */
function* typedAnswer(
  read: FieldRead,
  written: FormFieldSyntax,
  edits: FieldEdits,
): Work<readonly ValueKind[] | null> {
  if (written.type === "cycle") return yield* cycleAnswer(read, ["options"], edits);
  const kind = written.type === null ? undefined : formFieldKind(written.type);
  return kind === undefined ? null : [kind];
}

/**
 * A descriptor with `options:` and no `type:`, by the kinds of its `value:`: surely `true` or `false`, a toggle, which
 * answers a Boolean whatever its options hold; any other start, its options' kinds, as a toggle's are `true` and `false`.
 * A start with no kind yet may still be either: nothing is answered until it has one.
 */
function* optionsAnswer(
  read: FieldRead,
  start: readonly Item[],
  edits: FieldEdits,
): Work<readonly ValueKind[] | null> {
  if (start.length === 0) return [];
  if (always(start, "boolean")) return ["boolean"];
  return yield* cycleAnswer(read, ["options"], edits);
}

/**
 * The kinds of a cycle's options' values (V30 §19, §20), its options the list or set at `at`: an option's own, or what
 * its object was written to return. Where that is not known, or a store may have changed it (`optionEdits`), what its
 * `value` may hold counts too, or its `text` where it may have none. `null` where one is not known, and no kind while
 * the options read have none. An option of a kind no button returns stops the form as it opens and answers nothing.
 */
function* cycleAnswer(
  read: FieldRead,
  at: readonly string[],
  edits: FieldEdits,
): Work<readonly ValueKind[] | null> {
  const element = joinSteps(at, ["element"]);
  // #1668: a form's read: its includer records `opaque`
  const below = (step: string) => read(joinSteps(element, [step]));
  const given = (items: readonly Item[]) =>
    items.filter((item) => item.tag !== "unknown" || open(item));
  // #1668: a form's read: its includer records `opaque`
  const options = yield* read(element);
  const { givesNull, changed } = yield* edits(element);
  const held = options.filter((item) => item.tag !== "object");
  if (held.length < options.length) {
    // #1668: a form's read: its includer records `opaque`
    const written = given([...(yield* below(SELECTED_VALUE)), ...(yield* below(SELECTED_TEXT))]);
    const known = !written.some(open);
    if (known) held.push(...written);
    if (!known || changed) {
      // #1668: a form's read: its includer records `opaque`
      const value = yield* below("value");
      held.push(...given(value).filter((item) => !known || item.tag !== "null"));
      if (value.some(isMissing) && (!known || value.every(isMissing)))
        // #1668: a form's read: its includer records `opaque`
        held.push(...given(yield* below("text")));
    }
  }
  if (held.some(open)) return null;
  const kinds = held.flatMap(({ tag }) =>
    tag !== "unknown" && tag !== "empty" && VALUE_KINDS[tag].choice && (givesNull || tag !== "null")
      ? [tag]
      : [],
  );
  if (kinds.length > 0) return oneOfEach(kinds);
  // #1668: a form's read: its includer records `opaque`
  return held.length > 0 || (yield* below("value")).length > 0 ? null : [];
}

/** Each kind once, a whole number beside a number a number (V30 §19). */
function oneOfEach(kinds: readonly ValueKind[]): readonly ValueKind[] {
  return [
    ...new Set(
      kinds.includes("number")
        ? kinds.map((kind) => (kind === "integer" ? "number" : kind))
        : kinds,
    ),
  ];
}

function decided(answer: readonly ValueKind[] | null, optional: boolean): FieldDecision {
  return {
    numeric: null,
    answer: answer === null || !optional ? answer : oneOfEach([...answer, "null"]),
    unproved: false,
    dictOptions: false,
  };
}

/** An unknown that may be a value, not only a property the value lacks. */
function open(item: Item): boolean {
  return item.tag === "unknown" && (item.reasons & ~REASON.missing) !== 0;
}

/** Whether every value at a path is of one of `tags`, none absent. */
function always(items: readonly Item[], ...tags: readonly string[]): boolean {
  return items.length > 0 && items.every((item) => tags.includes(item.tag));
}

/** Whether a property may be present: a kind at it, not only its absence. */
function maybe(items: readonly Item[]): boolean {
  return items.some((item) => item.tag !== "unknown" || open(item));
}

/** What a field's value shows over each kind it may have: number kinds, answer kinds, and what leaves it open. */
interface Shown {
  readonly numbers: readonly FormNumericKind[];
  readonly answers: readonly ValueKind[];
  /** Whether the form decides the answer from values: a `type:` or options the kinds do not show. */
  readonly fromValues: boolean;
  readonly unproved: boolean;
  /** Whether a value read has no kind yet (`FieldDecision.answer`). */
  readonly unread: boolean;
  readonly optional: boolean;
}

const NOTHING: Shown = {
  numbers: [],
  answers: [],
  fromValues: false,
  unproved: false,
  unread: false,
  optional: false,
};

function joined(shown: readonly Shown[]): Shown {
  return {
    numbers: shown.flatMap((each) => each.numbers),
    answers: shown.flatMap((each) => each.answers),
    fromValues: shown.some((each) => each.fromValues),
    unproved: shown.some((each) => each.unproved),
    unread: shown.some((each) => each.unread),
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
  edits: FieldEdits,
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
      default:
        return NOTHING;
    }
  });
  const descriptor =
    whole && items.some((item) => item.tag === "object")
      ? yield* descriptorShown(read, written, edits)
      : NOTHING;
  const cycle =
    whole && items.some((item) => item.tag === "list")
      ? optionsShown(yield* cycleAnswer(read, [], edits))
      : NOTHING;
  const unread = items.length === 0;
  return joined([...each, descriptor, cycle, { ...NOTHING, unproved: unread, unread }]);
}

/** What the kinds a field's options answer show of it. */
function optionsShown(answers: readonly ValueKind[] | null): Shown {
  return answers === null
    ? { ...NOTHING, fromValues: true }
    : { ...NOTHING, answers, unread: answers.length === 0 };
}

/**
 * A descriptor's `type:`, `options:` and `value:`, each as its kinds show it present, absent or either; its `optional:`
 * as written in place (`written`), else as its kinds show it.
 */
function* descriptorShown(
  read: FieldRead,
  written: boolean | null,
  edits: FieldEdits,
): Work<Shown> {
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
  const cycle = maybe(options) ? optionsShown(yield* optionsAnswer(read, start, edits)) : NOTHING;
  if (always(options, "list", "set") || (start !== UNREAD && !maybe(start)))
    return joined([own, cycle]);
  return joined([own, cycle, yield* shownOf(start, read, false, written, edits)]);
}

/** A field's decision from what its value shows. */
function decision(shown: Shown): FieldDecision {
  const numeric: FormNumericKind | null = shown.numbers.includes("number")
    ? "number"
    : shown.numbers.includes("integer")
      ? "integer"
      : null;
  const all: readonly ValueKind[] = [
    ...shown.answers,
    ...(numeric === null ? [] : [numeric]),
    ...(shown.optional ? ["null" as const] : []),
  ];
  return {
    numeric,
    answer: shown.fromValues || (all.length === 0 && !shown.unread) ? null : oneOfEach(all),
    unproved: shown.unproved,
    dictOptions: false,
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
  return {
    numeric,
    answer:
      decisions.length === 0 || decisions.some((each) => each.answer === null)
        ? null
        : oneOfEach(answers),
    unproved: decisions.some((each) => each.unproved),
    dictOptions: decisions.some((each) => each.dictOptions),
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
  const edits =
    (value: PlaceId): FieldEdits =>
    (path) =>
      optionEdits(contract, value, path);
  if (evidence.fields === null) {
    // #1668: a form's read: its includer records `opaque`
    const whole = yield* contract.contractOfValue(fields);
    if (whole.length === 0 || !whole.every((item) => item.tag === "dict"))
      return [unknownItem(REASON.external)];
    if (rest.length === 0) return orNull(["dict"], evidence.cancellable);
    if (rest.length > 1 || rest.at(0) !== "element") return [];
    const entries =
      evidence.entries?.map((written) => ({ value: written.value, written })) ??
      (yield* stoppedFields(contract, fields));
    if (entries !== null) {
      const decisions: FieldDecision[] = [];
      for (const { value, written } of entries)
        decisions.push(yield* fieldDecision(contractRead(contract, value), written, edits(value)));
      return answerItems(joinedDecision(decisions));
    }
    const element = (path: readonly string[]) => joinSteps(["element"], path);
    // #1668: a form's read: its includer records `opaque`
    const read: FieldRead = (path) => contract.contractOfValueAt(fields, element(path));
    return answerItems(yield* fieldDecision(read, null, (path) => edits(fields)(element(path))));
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
  const read = objectFieldRead(contract, field.value);
  return answerItems(yield* fieldDecision(read, field, edits(field.value)));
}

/**
 * The fields of a dict that is still as written (`survivingFields`) where the options of one it surely has are a dict:
 * that one has its error and no answer, and the others are joined without it. `null` for any other dict.
 */
function* stoppedFields(
  contract: Contract,
  dict: PlaceId,
): Work<readonly Pick<DictField, "value" | "written">[] | null> {
  const fields = (yield* survivingFields(contract, dict)) ?? [];
  for (const { value, written, sure } of fields)
    // #1668: a form's read: its includer records `opaque`
    if (sure && (yield* hasDictOptions(contractRead(contract, value), written))) return fields;
  return null;
}

function answerItems(decision: FieldDecision): Item[] {
  return decision.answer === null ? [unknownItem(REASON.external)] : orNull(decision.answer, false);
}

/** An answer of one of `kinds`, certain where it is one; else, or where it may be `null`, each possible. */
function orNull(kinds: readonly ItemTag[], nullable: boolean): Item[] {
  const all: readonly ItemTag[] = [...kinds, ...(nullable ? ["null" as const] : [])];
  return all.map((kind) => makeItem(kind, null, all.length > 1 ? { cert: "pos" } : {}));
}
