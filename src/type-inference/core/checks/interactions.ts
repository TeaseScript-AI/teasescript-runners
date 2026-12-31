import { VALUE_KIND_NAMES, VALUE_KINDS, type ValueKind } from "../../../values/value-kinds.js";
import type { ChoiceObjectEvidence, PlaceId } from "../../graph.js";
import { isExternal, isOpaque, requiredKind } from "../admission.js";
import { joinSteps } from "../budget.js";
import type { Consumers } from "../consumers.js";
import { error } from "../consumers/reports/diagnostics.js";
import { domainItems, ownSpan, quietKinds } from "../consumers/names.js";
import { obligation, warning } from "../consumers/reports/warnings.js";
import { SELECTED_TEXT, SELECTED_VALUE } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import { isMissing, withoutMissing, type Item, type ItemTag } from "../items.js";
import { leaves } from "../narrowing/kind-bits.js";
import { provedAllowed } from "../narrowing/proof-query.js";
import type { ValueConstraint } from "../program.js";
import { offendingKinds, type DiagnosticRule } from "../result.js";
import { OPERAND_POSITIONS } from "../slice-syntax/operand-rules.js";

/** V30 §19: the kinds a button returns, a choice value, as the runtime's check of a choice takes them (TSR052). */
const CHOICE_VALUES: readonly ValueKind[] = VALUE_KIND_NAMES.filter(
  (kind) => VALUE_KINDS[kind].choice,
);

/** An option: a choice value, a choice object, or a list or set whose elements give the buttons. */
const OPTIONS: readonly ItemTag[] = [...CHOICE_VALUES, "object", "list", "set"];

/** An element of a list or set option: a choice value or a choice object. */
const ELEMENTS: readonly ItemTag[] = [...CHOICE_VALUES, "object"];

/** The only option of a choice: a list or set, whose elements give the buttons. */
const ONLY_OPTION: readonly ItemTag[] =
  OPERAND_POSITIONS.interactionExpression["askChoice.only"].takes;

/**
 * TSV029 (V30 §19): what each button of an `askChoice` returns, by its known kinds. All choice values, quiet; none, all
 * definite and the button certain to exist and return that part, an error; else, an unknown value included, a warning
 * whose check the runtime makes as the choice opens (TSR052). Beside an unknown, the known misfit alone is told. A
 * labelled option's buttons return the label.
 */
export function choiceValues(
  walk: Consumers,
  c: Extract<ValueConstraint, { readonly kind: "operation" }>,
  node: FlowNode,
): void {
  const choice = c.evidence?.kind === "choice" ? c.evidence : null;
  const options = choice?.options ?? [];
  const { program } = walk.pass;
  const check = (
    value: PlaceId | null,
    need: readonly ItemTag[],
    part: Extract<DiagnosticRule, { rule: "choice" }>["part"],
    rest: readonly string[] = [],
    possible = false,
    member: { readonly member?: "value" | "text"; readonly within: boolean } | null = null,
    optional = false,
  ): void => {
    if (value === null) return;
    const quiet = quietKinds(walk, value, rest);
    if (quiet !== null && quiet.every((tag) => need.includes(tag))) {
      walk.skip(value);
      return;
    }
    program.work.charge("checks");
    const read = domainItems(walk, value, node, rest);
    const items = optional ? withoutMissing(read) : read;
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
        member !== null && withoutMissing([item]).length === 0 ? { ...rule, missing: true } : rule,
        // (no fits for what the option holds: the advice would test its holder for that type)
        member === null ? items.filter((found) => need.includes(found.tag)) : [],
      );
  };
  const selected = (object: ChoiceObjectEvidence): void =>
    check(object.value ?? object.text, CHOICE_VALUES, "value");
  // what the only option may hold where it is read, by the tests there, or `null` where that is its error: a kind that
  // gives no buttons, or outside data of no known type, leaves open whether the source asks a question or offers buttons
  // (V30 §20). What the analysis lost is no error, and `null` beside a list or set is the null rule's, at its operand's
  // row
  const onlyOption = (value: PlaceId): readonly Item[] | null => {
    const quiet = quietKinds(walk, value);
    if (quiet !== null && quiet.every((tag) => ONLY_OPTION.includes(tag))) {
      walk.skip(value);
      return domainItems(walk, value, node, []);
    }
    program.work.charge("checks");
    const read = walk.pass.values.provedRead(value);
    const allowed = read === null ? null : walk.solve(provedAllowed(walk.pass, read, []));
    const items = domainItems(walk, value, node, []).filter((item) => leaves(allowed, item.tag));
    // (a kind no option may have gets every option's error)
    if (items.length > 0 && items.every(({ tag }) => tag !== "unknown" && !OPTIONS.includes(tag))) {
      check(value, OPTIONS, "option");
      return null;
    }
    const shown = items.filter((item) => item.tag !== "unknown" || isExternal(item));
    const others = shown.filter(({ tag }) => !ONLY_OPTION.includes(tag));
    const known = others.every(({ tag }) => tag === "null");
    if (known && (others.length === 0 || others.length < items.length)) return items;
    error(
      walk,
      "operator",
      ownSpan(walk, value, c.site),
      { rule: "choice", part: "only", ...(choice?.asked === undefined ? {} : { asked: true }) },
      shown.map(({ tag }) => tag),
    );
    return null;
  };
  // a choice object the options hold without writing it, below `at`, as `choiceItems` reads its buttons: per record
  // alternative its `value`, else its `text`; a key with a store below it by its key. A misfit is certain only where
  // every button returns that part: none where some record has the other, or where `mixed` says that the option may hold
  // another kind or no button
  const held = (value: PlaceId, at: readonly string[], mixed: boolean): void => {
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
    // (a missing `value` is no misfit where the button has a `text`; one that may lack that too keeps its refusal, #8484)
    const textless = (): boolean =>
      lacking && walk.valueItems(value, node, joinSteps(at, ["text"])).some(isMissing);
    check(
      value,
      CHOICE_VALUES,
      "value",
      joinSteps(at, [stored.value ? "value" : SELECTED_VALUE]),
      mixed || lacking,
      { member: "value", within },
      stored.value && !textless(),
    );
  };
  c.arguments.forEach((argument, index) => {
    const option = options[index];
    const content = option?.content;
    const only = options.length === 1 && content?.kind !== "list" && content?.kind !== "set";
    const lone = only ? onlyOption(argument) : null;
    if (only && lone === null) return;
    if (option?.label !== undefined && option.label !== null) return;
    if (content?.kind === "object") {
      selected(content.object);
      return;
    }
    if (content?.kind === "list" || content?.kind === "set") {
      for (const element of content.elements)
        if (element.object !== null) selected(element.object);
        else {
          check(element.place, ELEMENTS, "element");
          const kinds = domainItems(walk, element.place, node, []);
          if (kinds.some((item) => item.tag === "object"))
            held(element.place, [], !kinds.every((item) => item.tag === "object"));
        }
      return;
    }
    // a computed option: a value, a choice object, or a list or set of them (an unknown one owes its option's check,
    // which the runtime makes of its buttons too)
    if (!only) check(argument, OPTIONS, "option");
    const kinds = lone ?? domainItems(walk, argument, node, []);
    if (kinds.some((item) => item.tag === "object"))
      held(argument, [], !kinds.every((item) => item.tag === "object"));
    if (kinds.some((item) => item.tag === "list" || item.tag === "set")) {
      // (never a certain misfit: an element's kind is no proof that there is one, and an empty list gives no buttons,
      // #8549)
      check(argument, ELEMENTS, "element", ["element"], true, { within: true });
      if (domainItems(walk, argument, node, ["element"]).some((item) => item.tag === "object"))
        held(argument, ["element"], true);
    }
  });
}
