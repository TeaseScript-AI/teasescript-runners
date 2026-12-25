import { VALUE_KIND_NAMES, VALUE_KINDS, type ValueKind } from "../../../values/value-kinds.js";
import type { ChoiceObjectEvidence, PlaceId } from "../../graph.js";
import { isExternal, isOpaque, requiredKind } from "../admission.js";
import { joinSteps } from "../budget.js";
import type { Consumers } from "../consumers.js";
import { error } from "../consumers/reports/diagnostics.js";
import { domainItems, ownSpan, quietKinds } from "../consumers/names.js";
import { obligation, warning } from "../consumers/reports/warnings.js";
import { isMissing, withoutMissing } from "../contract/choices.js";
import { SELECTED_TEXT, SELECTED_VALUE } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import type { ItemTag } from "../items.js";
import type { ValueConstraint } from "../program.js";
import { offendingKinds, type DiagnosticRule } from "../result.js";
import { heldChoiceObject } from "./choice-objects.js";

/** V30 §19: the kinds a button returns, a choice value, as the runtime's check of a choice takes them (TSR052). */
const CHOICE_VALUES: readonly ValueKind[] = VALUE_KIND_NAMES.filter(
  (kind) => VALUE_KINDS[kind].choice,
);

/** An option: a choice value, a choice object, or a list or set whose elements give the buttons. */
const OPTIONS: readonly ItemTag[] = [...CHOICE_VALUES, "object", "list", "set"];

/** An element of a list or set option: a choice value or a choice object. */
const ELEMENTS: readonly ItemTag[] = [...CHOICE_VALUES, "object"];

/** An element of a labelled option, whose buttons show their own value and return the label (`isVisibleScalar`). */
const LABELLED_ELEMENTS: readonly ItemTag[] = [
  ...VALUE_KIND_NAMES.filter((kind) => VALUE_KINDS[kind].shown !== null),
  "object",
];

/** A labelled option: what its button shows, a choice object, or a list or set of them. */
const LABELLED_OPTIONS: readonly ItemTag[] = [...LABELLED_ELEMENTS, "list", "set"];

/**
 * TSV029 (V30 §19): what each button of an `askChoice` returns, by its known kinds. All choice values, quiet; none, all
 * definite and the button certain to exist and return that part, an error; else, an unknown value included, a warning
 * whose check the runtime makes as the choice opens (TSR052). Beside an unknown, the known misfit alone is told. A
 * labelled option's buttons return the label and show their own value.
 */
export function choiceValues(
  walk: Consumers,
  c: Extract<ValueConstraint, { readonly kind: "operation" }>,
  node: FlowNode,
): void {
  const options = c.evidence?.kind === "choice" ? c.evidence.options : [];
  const { program } = walk.pass;
  const check = (
    value: PlaceId | null,
    need: readonly ItemTag[],
    part: Extract<DiagnosticRule, { rule: "choice" }>["part"],
    rest: readonly string[] = [],
    possible = false,
    member: { readonly member?: "value" | "text"; readonly within: boolean } | null = null,
  ): void => {
    if (value === null) return;
    const quiet = quietKinds(walk, value, rest);
    if (quiet !== null && quiet.every((tag) => need.includes(tag))) {
      walk.skip(value);
      return;
    }
    program.work.charge("checks");
    const read = domainItems(walk, value, node, rest);
    // (a button without the part returns the other one, and a read that found nothing stopped the script)
    const items = member?.member === undefined ? read : withoutMissing(read);
    const misfits = items.filter((item) =>
      item.tag === "unknown"
        ? part === "value" && (isOpaque(item) || isExternal(item))
        : !need.includes(item.tag),
    );
    const bad = misfits.some((item) => item.tag !== "unknown")
      ? misfits.filter((item) => item.tag !== "unknown")
      : misfits;
    if (bad.length === 0) return;
    const at = ownSpan(walk, value, c.site);
    const rule: DiagnosticRule = { rule: "choice", part, ...member };
    if (
      !possible &&
      bad.length === items.length &&
      items.every((item) => item.cert === "def" && item.tag !== "unknown")
    ) {
      error(
        walk,
        "operator",
        at,
        rule,
        items.map((item) => item.tag),
      );
      return;
    }
    const text = program.textAt(at);
    for (const { item } of offendingKinds(bad))
      warning(
        walk,
        "operator",
        at,
        item,
        obligation(
          "operand",
          at,
          text,
          need.map(requiredKind),
          `check that ${text} is a choice ${part} when the choice opens`,
        ),
        rule,
        // (no fits for what the option holds: the advice would test its holder for that type)
        member === null ? items.filter((found) => need.includes(found.tag)) : [],
      );
  };
  const selected = (object: ChoiceObjectEvidence): void =>
    check(object.value ?? object.text, CHOICE_VALUES, "value");
  // a choice object the options hold without writing it, below `at`, as `choiceItems` reads its buttons: per record
  // alternative its `value`, else its `text`; a key with a store below it by its key. A misfit is certain only where
  // every button returns that part: none where some record has the other, or where `mixed` says that the option may hold
  // another kind or no button
  const held = (value: PlaceId, at: readonly string[], mixed: boolean, labelled: boolean): void => {
    heldChoiceObject(walk, { site: c.site, node, value, at, mixed, labelled });
    if (labelled) return;
    const stored = walk.pass.contract.choiceKeysStored();
    const within = at.length > 0;
    const values = withoutEmpty(walk.valueItems(value, node, joinSteps(at, ["value"])));
    const lacking = values.some(isMissing);
    const having = mixed || values.some((item) => !isMissing(item));
    if (!stored.text || lacking)
      check(
        value,
        CHOICE_VALUES,
        "value",
        joinSteps(at, [stored.text ? "text" : SELECTED_TEXT]),
        having,
        { member: "text", within },
      );
    check(
      value,
      CHOICE_VALUES,
      "value",
      joinSteps(at, [stored.value ? "value" : SELECTED_VALUE]),
      mixed || lacking,
      { member: "value", within },
    );
  };
  c.arguments.forEach((argument, index) => {
    const option = options[index];
    const labelled = option?.label !== undefined && option.label !== null;
    const elementKinds = labelled ? LABELLED_ELEMENTS : ELEMENTS;
    const content = option?.content;
    if (content?.kind === "object") {
      if (!labelled) selected(content.object);
      return;
    }
    if (content?.kind === "list" || content?.kind === "set") {
      for (const element of content.elements)
        if (element.object !== null) {
          if (!labelled) selected(element.object);
        } else {
          check(element.place, elementKinds, "element");
          const kinds = domainItems(walk, element.place, node, []);
          if (kinds.some((item) => item.tag === "object"))
            held(element.place, [], !kinds.every((item) => item.tag === "object"), labelled);
        }
      return;
    }
    // a computed option: a value, a choice object, or a list or set of them (an unknown one owes its option's check,
    // which the runtime makes of its buttons too)
    check(argument, labelled ? LABELLED_OPTIONS : OPTIONS, "option");
    const kinds = domainItems(walk, argument, node, []);
    if (kinds.some((item) => item.tag === "object"))
      held(argument, [], !kinds.every((item) => item.tag === "object"), labelled);
    if (kinds.some((item) => item.tag === "list" || item.tag === "set")) {
      // (never a certain misfit: an element's kind is no proof that there is one, and an empty list gives no buttons,
      // #8549)
      check(argument, elementKinds, "element", ["element"], true, { within: true });
      if (domainItems(walk, argument, node, ["element"]).some((item) => item.tag === "object"))
        held(argument, ["element"], true, labelled);
    }
  });
}
