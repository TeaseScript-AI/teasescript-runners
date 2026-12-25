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

/** V30 §19: the kinds a button returns, a choice value, as the runtime's check of a choice takes them (TSR052). */
const CHOICE_VALUES: readonly ValueKind[] = VALUE_KIND_NAMES.filter(
  (kind) => VALUE_KINDS[kind].choice,
);

/** An option: a choice value, a choice object, or a list or set whose elements give the buttons. */
const OPTIONS: readonly ItemTag[] = [...CHOICE_VALUES, "object", "list", "set"];

/** An element of a list or set option: a choice value or a choice object. */
const ELEMENTS: readonly ItemTag[] = [...CHOICE_VALUES, "object"];

/**
 * TSV029 (V30 §19): what every button of an `askChoice` returns is a choice value: a written choice object's `value`,
 * or its `text` without one; a value option or element itself; a choice object the options hold without writing it, its
 * `value` or its `text` as the answer reads it (`choiceItems`). Each is decided over its known kinds: every one a
 * choice value, quiet; none and all definite, an error; else a warning whose check is the runtime's own check of the
 * buttons (TSR052) when the choice opens, a button's value the script cannot know among them, the known misfit alone
 * beside one. A labelled option's buttons return the label.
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
    member: { readonly member: "value" | "text"; readonly within: boolean } | null = null,
    otherwise: readonly string[] | null = null,
  ): void => {
    if (value === null) return;
    const quiet = quietKinds(walk, value, rest);
    if (quiet !== null && quiet.every((tag) => need.includes(tag))) {
      walk.skip(value);
      return;
    }
    program.work.charge("checks");
    const read = domainItems(walk, value, node, rest);
    // (a missing part is no misfit where what the button returns in its place, at `otherwise`, is always there)
    const items =
      otherwise !== null && !walk.valueItems(value, node, otherwise).some(isMissing)
        ? withoutMissing(read)
        : read;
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
        items.filter((found) => need.includes(found.tag)),
      );
  };
  const selected = (object: ChoiceObjectEvidence): void =>
    check(object.value ?? object.text, CHOICE_VALUES, "value");
  // a choice object the options hold without writing it, below `at`, as `choiceItems` reads its buttons: per record
  // alternative its `value`, else its `text`; a key with a store below it by its key, the `text` where some record
  // lacks the `value`, possible where some has one
  const held = (value: PlaceId, at: readonly string[]): void => {
    const stored = walk.pass.contract.choiceKeysStored();
    const within = at.length > 0;
    check(
      value,
      CHOICE_VALUES,
      "value",
      joinSteps(at, [stored.value ? "value" : SELECTED_VALUE]),
      false,
      { member: "value", within },
      stored.value ? joinSteps(at, ["text"]) : null,
    );
    if (!stored.text) {
      check(value, CHOICE_VALUES, "value", joinSteps(at, [SELECTED_TEXT]), false, {
        member: "text",
        within,
      });
      return;
    }
    const values = withoutEmpty(walk.valueItems(value, node, joinSteps(at, ["value"])));
    if (values.some(isMissing))
      check(
        value,
        CHOICE_VALUES,
        "value",
        joinSteps(at, ["text"]),
        values.some((item) => !isMissing(item)),
        { member: "text", within },
      );
  };
  c.arguments.forEach((argument, index) => {
    const option = options[index];
    if (option?.label !== undefined && option.label !== null) return;
    const content = option?.content;
    if (content?.kind === "object") {
      selected(content.object);
      return;
    }
    if (content?.kind === "list" || content?.kind === "set") {
      for (const element of content.elements)
        if (element.object !== null) selected(element.object);
        else {
          check(element.place, ELEMENTS, "element");
          if (domainItems(walk, element.place, node, []).some((item) => item.tag === "object"))
            held(element.place, []);
        }
      return;
    }
    // a computed option: a value, a choice object, or a list or set of them (an unknown one owes its option's check,
    // which the runtime makes of its buttons too)
    check(argument, OPTIONS, "option");
    const kinds = domainItems(walk, argument, node, []);
    if (kinds.some((item) => item.tag === "object")) held(argument, []);
    if (kinds.some((item) => item.tag === "list" || item.tag === "set")) {
      check(argument, ELEMENTS, "element", ["element"]);
      const elements = domainItems(walk, argument, node, ["element"]);
      if (elements.some((item) => item.tag === "object")) held(argument, ["element"]);
    }
  });
}
