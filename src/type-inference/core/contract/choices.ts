import { VALUE_KINDS, type ValueKind } from "../../../values/value-kinds.js";
import type { ChoiceObjectEvidence, ChoiceOptionEvidence, PlaceId } from "../../graph.js";
import { type ChoiceAsk, isChoiceAsk } from "../../../ask-options.js";
import { joinSteps } from "../budget.js";
import type { Contract } from "../contract.js";
import { SELECTED_TEXT, SELECTED_VALUE } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import { differsIn, isMissing, makeItem, type Item } from "../items.js";
import { interactionCategory } from "../method-categories.js";
import type { ValueConstraint } from "../program.js";
import type { Work } from "../solver.js";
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
 * A button's value at `rest` below it, its option read by `read`: a choice value, a scalar (V30 §19, TSV029). A value of
 * another type is no answer, as the run stops at it (`choiceValues`' error or check), and nothing stands below a scalar
 * but an unknown's own parts, so no record a button holds is ever composed into the answer.
 */
function* buttonValueAt(
  read: (path: readonly string[]) => Work<readonly Item[]>,
  path: readonly string[],
  rest: readonly string[],
): Work<Item[]> {
  // #1668: a choice's reads: its includer records `opaque`
  const value = withoutEmpty(yield* read(path));
  if (rest.length === 0) return value.filter(returned);
  if (!value.some((item) => item.tag === "unknown")) return [];
  // #1668: a choice's reads: its includer records `opaque`
  return withoutEmpty(yield* read(joinSteps(path, rest))).filter((item) => item.tag === "unknown");
}

/**
 * What a choice object returns that the options hold without writing it, read by `read`: per record alternative its
 * `value` or its `text`, and each other kind that a store into that property may have put there (`edited`).
 */
export function* heldButton(
  read: (path: readonly string[]) => Work<readonly Item[]>,
  rest: readonly string[],
  edited: () => Work<readonly Item[]>,
): Work<Item[]> {
  // #1668: a choice's reads: its includer records `opaque`
  const value = yield* buttonValueAt(read, [SELECTED_VALUE], rest);
  // #1668: a choice's reads: its includer records `opaque`
  const written = [...value, ...(yield* buttonValueAt(read, [SELECTED_TEXT], rest))];
  if (rest.length > 0) return written;
  // #1668: a choice's reads: its includer records `opaque`
  const added = yield* edited();
  return [...written, ...added.filter(({ tag }) => !written.some((item) => item.tag === tag))];
}

/**
 * What a record that a variable holds returns where it is read at a known point (`read`): its `value` as its key gives it
 * there, or its `text` where it surely has none; `null` where it may have one or not.
 */
function* recordButton(
  read: (path: readonly string[]) => Work<readonly Item[]>,
): Work<Item[] | null> {
  // #1668: a choice's reads: its includer records `opaque`
  const value = withoutEmpty(yield* read(["value"]));
  if (!value.some(isMissing)) return value.filter(returned);
  // #1668: a choice's reads: its includer records `opaque`
  return value.every(isMissing) ? yield* buttonValueAt(read, ["text"], []) : null;
}

/**
 * A choice ask's answer at `rest` (V30 §19; an element's of `askChoices`): per option its label's kind, or its buttons'
 * values. Whether an object gives its `value` or its `text` is decided by the key's presence, never by what its value
 * resolves to (empty is unresolved, not absent). `exact`: `read` answers at the ask, not for every moment of the script.
 */
export function* choiceItems(
  c: Extract<ValueConstraint, { readonly kind: "operation" }>,
  asked: readonly string[],
  read: (value: PlaceId, path: readonly string[], element?: true) => Work<readonly Item[]>,
  contract: Pick<Contract, "returnedEdits" | "holdsEdited">,
  exact: boolean,
  options: readonly ChoiceGroup[],
  part: ChoicePart = {},
): Work<Item[]> {
  // the answer is a scalar button (V30 §19, TSV029): an outer choice's selection of it is the button itself
  let from = 0;
  while (asked[from] === SELECTED_VALUE || asked[from] === SELECTED_TEXT) from += 1;
  const rest = from === 0 ? asked : asked.slice(from);
  const out: Item[] = [];
  const evidence = "evidence" in c && c.evidence?.kind === "choice" ? c.evidence.options : [];
  const labels = choiceLabels(c);
  const buttonValue = (place: PlaceId, path: readonly string[], element?: true): Work<Item[]> =>
    // #1668: a choice's reads: its includer records `opaque`
    buttonValueAt((below) => read(place, below, element), path, rest);
  const held = function* (option: PlaceId, at: readonly string[]): Work<void> {
    if (exact && at.length === 0 && rest.length === 0 && contract.holdsEdited(option)) {
      // #1668: a choice's reads: its includer records `opaque`
      const own = yield* recordButton((path) => read(option, path));
      if (own !== null) {
        out.push(...own);
        return;
      }
    }
    // #1668: a choice's reads: its includer records `opaque`
    out.push(
      ...(yield* heldButton(
        (path) => read(option, joinSteps(at, path)),
        rest,
        () => contract.returnedEdits(option, at),
      )),
    );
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
    // a computed option: a list's or a set's elements, a choice object, or a value
    // #1668: a choice's reads: its includer records `opaque`
    const items = withoutEmpty(yield* read(argument, []));
    if (items.some((item) => item.tag === "list" || item.tag === "set"))
      // #1668: a choice's reads: its includer records `opaque`
      for (const item of withoutEmpty(yield* read(argument, ["element"])))
        if (item.tag === "object") yield* held(argument, ["element"]);
        else if (rest.length === 0 ? returned(item) : item.tag === "unknown") out.push(item);
    if (items.some((item) => item.tag === "object")) yield* held(argument, []);
    for (const item of items)
      if (item.tag === "list" || item.tag === "set" || item.tag === "object") continue;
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
