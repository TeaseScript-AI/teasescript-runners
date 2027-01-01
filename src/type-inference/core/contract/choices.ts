import { VALUE_KINDS, type ValueKind } from "../../../values/value-kinds.js";
import type { ChoiceObjectEvidence, ChoiceOptionEvidence, PlaceId } from "../../graph.js";
import { type ChoiceAsk, isChoiceAsk } from "../../../ask-options.js";
import { joinSteps } from "../budget.js";
import { SELECTED_TEXT, SELECTED_VALUE } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import {
  differsIn,
  isMissing,
  makeItem,
  weaken,
  withoutMissing,
  type Item,
  type ItemTag,
} from "../items.js";
import { interactionCategory } from "../method-categories.js";
import type { ValueConstraint } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import type { Work } from "../solver.js";
import type { Contract } from "../contract.js";
import { dictEntries } from "./dict-sizes.js";
import type { ChoiceGroup, ChoicePart } from "./model.js";
import { retainedModule } from "../retained/retained.js";

// A choice ask's items: its options' labels and values as its answer reads them.

/** The contributions of one kind a value-side gather reads inline; past it, a balanced tree of demands (`gathered`). */
export const WIDE = 8;

/** The choice ask an operation is, `null` for none: its answer is an option's value (V30 §19), or a list of them (§20). */
export function choiceAskOf(c: ValueConstraint | undefined): ChoiceAsk | null {
  if (c?.kind !== "operation" || c.contract.family !== "interaction") return null;
  const kind = interactionCategory(c.contract.name)?.kind;
  return isChoiceAsk(kind) ? kind : null;
}

/**
 * The rule of where a choice's answer travels (#1352): the operands whose value an operation's result is, unchanged,
 * where it takes them (V30 §18), both sides of an `otherwise` and a `get`'s default; none for any other value. An answer
 * reaches its destination through these alone; a literal's cell reaches it where the literal lands (`landingOf`).
 */
export function passedOperands(c: ValueConstraint | undefined): readonly PlaceId[] {
  return c?.kind === "fallback" ? [c.left, c.right] : c?.kind === "get" ? [c.fallback] : [];
}

/** The choice ask whose answer `value` is, as it stands or passed on (`passedOperands`), the first of several. */
export function answeredAsk(
  { opOf, work }: Pick<AnalysisInput, "opOf" | "work">,
  value: PlaceId,
): ChoiceAsk | null {
  const pending = [value];
  while (pending.length > 0) {
    const c = opOf.get(pending.pop()!);
    const ask = choiceAskOf(c);
    if (ask !== null) return ask;
    const passed = passedOperands(c);
    if (passed.length > 0) work.charge("indexSteps", passed.length);
    pending.push(...passed.toReversed());
  }
  return null;
}

/**
 * The answer of `askChoices` at `rest` but for its buttons' values: the list itself, or what an element read finds in
 * one that may be empty (`none`); and `below`, the path its elements are read at (`choiceItems`), `null` for none.
 */
export function checkedList(
  rest: readonly string[],
  none: Item,
): { readonly own: readonly Item[]; readonly below: readonly string[] | null } {
  if (rest.length === 0) return { own: [makeItem("list")], below: null };
  if (rest[0] !== "element") return { own: [], below: null };
  return { own: rest.length === 1 ? [none] : [], below: rest.slice(1) };
}

/**
 * V30 §19: per option of a choice ask, by index, the kind its written label gives, `null` for a labelled list or set
 * written empty (no button), or `undefined` without a label.
 */
export function choiceLabels(c: ValueConstraint): readonly (ValueKind | null | undefined)[] {
  const known = LABELS().get(c);
  if (known !== undefined) return known;
  const evidence = "evidence" in c ? c.evidence : undefined;
  if (evidence?.kind !== "choice") return [];
  const labels = evidence.options.map((option) =>
    option.label === null
      ? undefined
      : (option.content.kind === "list" || option.content.kind === "set") &&
          option.content.elements.length === 0
        ? null
        : option.label,
  );
  LABELS().set(c, labels);
  return labels;
}

/** Per written list or set option's elements, whether every one is a choice object (`choiceItems`), asked once. */
const OBJECTS_ONLY = retainedModule<readonly unknown[], boolean>("choices.OBJECTS_ONLY", "weakMap");

/** Each choice's labels (`choiceLabels`), made once: a wide choice's every part reads them. */
const LABELS = retainedModule<ValueConstraint, readonly (ValueKind | null | undefined)[]>(
  "choices.LABELS",
  "weakMap",
);

/**
 * A choice ask's answer at `rest` (V30 §19; an element's of `askChoices`): per option its label's kind, or its buttons'
 * values. Whether an object gives its `value` or its `text` is decided by the key's presence, never by what its value
 * resolves to (empty is unresolved, not absent). A key some store goes below after its record is made
 * (`choiceKeysStored`) is read by its key, as the literal's records no longer say what it holds.
 */
export function* choiceItems(
  c: Extract<ValueConstraint, { readonly kind: "operation" }>,
  asked: readonly string[],
  read: (value: PlaceId, path: readonly string[], element?: true) => Work<readonly Item[]>,
  contract: Contract,
  options: readonly ChoiceGroup[],
  part: ChoicePart = {},
): Work<Item[]> {
  const stored = contract.choiceKeysStored();
  // the answer is a scalar button (V30 §19, TSV029): an outer choice's selection of it is the button itself
  let from = 0;
  while (asked[from] === SELECTED_VALUE || asked[from] === SELECTED_TEXT) from += 1;
  const rest = from === 0 ? asked : asked.slice(from);
  const out: Item[] = [];
  const evidence = "evidence" in c && c.evidence?.kind === "choice" ? c.evidence.options : [];
  const labels = choiceLabels(c);
  // a button's value is a choice value, a scalar (V30 §19, TSV029): a value of another type is no answer,
  // as the run stops at it (`choiceValues`' error or check), and nothing stands below a scalar but an unknown's own
  // parts, so no record a button holds is ever composed into the answer
  const buttonValue = function* (
    place: PlaceId,
    path: readonly string[],
    element?: true,
  ): Work<Item[]> {
    // #1668: a choice's reads: its includer records `opaque`
    const value = withoutEmpty(yield* read(place, path, element));
    if (rest.length === 0) return value.filter(returned);
    if (!value.some((item) => item.tag === "unknown")) return [];
    // #1668: a choice's reads: its includer records `opaque`
    return withoutEmpty(yield* read(place, joinSteps(path, rest), element)).filter(
      (item) => item.tag === "unknown",
    );
  };
  // a choice object the options hold without writing it: per record alternative its `value` or its `text`; a key with a
  // store below it by its key: the `value` as its key gives it, the `text` of every record where some lacks the `value`,
  // possible where some has one
  const held = function* (option: PlaceId, at: readonly string[]): Work<void> {
    const value =
      stored.value || stored.text
        ? // #1668: a choice's reads: its includer records `opaque`
          withoutEmpty(yield* read(option, joinSteps(at, ["value"])))
        : [];
    const lacking = value.some(isMissing);
    const present = withoutMissing(value);
    // #1668: a choice's reads: its includer records `opaque`
    if (!stored.value) out.push(...(yield* buttonValue(option, joinSteps(at, [SELECTED_VALUE]))));
    else if (present.length > 0 || !lacking)
      out.push(
        ...(rest.length === 0
          ? present.filter(returned)
          : // #1668: a choice's reads: its includer records `opaque`
            yield* buttonValue(option, joinSteps(at, ["value"]))),
      );
    // #1668: a choice's reads: its includer records `opaque`
    if (!stored.text) out.push(...(yield* buttonValue(option, joinSteps(at, [SELECTED_TEXT]))));
    else if (lacking) {
      // #1668: a choice's reads: its includer records `opaque`
      const text = yield* buttonValue(option, joinSteps(at, ["text"]));
      out.push(...(present.length > 0 ? weaken(text) : text));
    }
  };
  // a written choice object's `value`, or its `text` without one; any other option or element by its value
  const button = function* (
    place: PlaceId,
    object: ChoiceObjectEvidence | null,
    element: boolean,
  ): Work<void> {
    const selected = object === null ? null : (object.value ?? object.text);
    if (object !== null && selected !== null) {
      // an element of a written list or set reads as its literal analogue, below the list's element step
      const key = object.value !== null ? "value" : "text";
      // #1668: a choice's reads: its includer records `opaque`
      out.push(...(yield* element ? buttonValue(place, [key], true) : buttonValue(selected, [])));
      return;
    }
    // #1668: a choice's reads: its includer records `opaque`
    const items = withoutEmpty(yield* read(place, []));
    if (items.some((item) => item.tag === "object")) yield* held(place, []);
    for (const item of items)
      if (item.tag !== "object" && (rest.length === 0 ? returned(item) : item.tag === "unknown"))
        out.push(item);
  };
  const option = function* (index: number): Work<void> {
    const argument = c.arguments[index]!;
    const label = labels[index];
    if (label !== undefined) {
      if (label !== null && rest.length === 0) out.push(makeItem(label));
      return;
    }
    const content: ChoiceOptionEvidence["content"] | undefined = evidence[index]?.content;
    if (content?.kind === "object") {
      yield* button(argument, content.object, false);
      return;
    }
    if (content?.kind === "list" || content?.kind === "set") {
      // written choice objects alone: together below the list's element step, as its literal analogue reads them
      // (several elements), each by the keys it writes, which no store reaches before the choice (once per list:
      // a wide choice's every part asks it)
      let objects = OBJECTS_ONLY().get(content.elements);
      if (objects === undefined)
        OBJECTS_ONLY().set(
          content.elements,
          (objects =
            content.elements.length > 0 &&
            content.elements.every((element) => element.object !== null)),
        );
      if (objects)
        for (const step of [SELECTED_VALUE, SELECTED_TEXT])
          // #1668: a choice's reads: its includer records `opaque`
          out.push(...(yield* buttonValue(argument, ["element", step])));
      else if (part.wide !== undefined && content.elements.length > WIDE)
        // #1668: a choice's reads: its includer records `opaque`
        out.push(...(yield* part.wide(index, content.elements.length, rest)));
      else
        for (const element of content.elements) yield* button(element.place, element.object, true);
      return;
    }
    // a computed option, or a dict: a list's or a set's elements, a dict's keys, a choice object, or a value
    // #1668: a choice's reads: its includer records `opaque`
    const items = withoutEmpty(yield* read(argument, []));
    const gives = (...kinds: readonly ItemTag[]) => items.some((item) => kinds.includes(item.tag));
    if (gives("list", "set"))
      // #1668: a choice's reads: its includer records `opaque`
      for (const item of withoutEmpty(yield* read(argument, ["element"])))
        if (item.tag === "object") yield* held(argument, ["element"]);
        else if (rest.length === 0 ? returned(item) : item.tag === "unknown") out.push(item);
    // (a dict's button returns its key, which is text whatever its label holds, V30 §20, §40)
    if (gives("dict") && rest.length === 0) {
      const entries = dictEntries(contract.pass, argument);
      if (entries !== "none")
        out.push(
          makeItem("string", null, entries === "some" ? {} : { cert: "pos", dictKey: true }),
        );
    }
    if (items.some((item) => item.tag === "object")) yield* held(argument, []);
    for (const item of items)
      if (["list", "set", "dict", "object"].includes(item.tag)) continue;
      else if (rest.length === 0 ? returned(item) : item.tag === "unknown") out.push(item);
  };
  // (a wide written list's elements of [lo, hi), `Values.choiceElements`)
  if (part.elements !== undefined) {
    const content = evidence[part.elements.index]?.content;
    if (content?.kind === "list" || content?.kind === "set")
      for (const element of content.elements.slice(part.elements.lo, part.elements.hi))
        yield* button(element.place, element.object, true);
    return out;
  }
  for (const { read: chosen, rest: others, mixed } of options.slice(part.lo, part.hi)) {
    const from = out.length;
    for (const index of chosen) yield* option(index);
    // (a mixed class's options differ where their answer holds a leaf or an operand's identity: each is read)
    if (others.length > 0 && out.slice(from).some((item) => differsIn(item, mixed)))
      for (const index of others) yield* option(index);
  }
  return out;
}

/** Whether an answer may hold this item: a choice value a button returns, or an unknown the run checks. */
const returned = (item: Item): boolean =>
  item.tag === "unknown" || (item.tag !== "empty" && VALUE_KINDS[item.tag].choice);
