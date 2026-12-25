import { isChoiceObjectProperty } from "../../../choice-rules.js";
import type { PlaceId, SourceSite } from "../../graph.js";
import { requiredKind } from "../admission.js";
import { joinSteps } from "../budget.js";
import { sorted } from "../charged-iteration.js";
import type { Consumers } from "../consumers.js";
import { ownSpan } from "../consumers/names.js";
import { error } from "../consumers/reports/diagnostics.js";
import { obligation, warning } from "../consumers/reports/warnings.js";
import { isMissing } from "../contract/choices.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import { makeItem, REASON, type Item } from "../items.js";
import { propertyName, propertyStep } from "../program.js";
import { propertyNames } from "../property-names.js";
import type { DiagnosticRule } from "../result.js";

type ChoiceRule = Extract<DiagnosticRule, { rule: "choice" }>;

/** Where an ask reads a choice object that it does not write itself. */
interface HeldChoice {
  readonly site: SourceSite;
  readonly node: FlowNode;
  readonly value: PlaceId;
  /** The object's path in `value`: none, or a list's or set's element. */
  readonly at: readonly string[];
  /** Whether the option may hold something else there, or nothing. */
  readonly mixed: boolean;
  /** Whether a value stands before the option's `:`. */
  readonly labelled: boolean;
}

/** A read of a property: its items, and whether every run of the ask meets the fault it was asked for. */
interface Fault {
  readonly items: readonly Item[];
  readonly sure: boolean;
}

// (an unknown that is missing and comes from outside too may be either: it counts as there and as missing)
const onlyMissing = (item: Item): boolean =>
  item.tag === "unknown" && item.reasons === REASON.missing;

/**
 * TSV029 (V30 §19, ADR 0021 rule 1.8): the properties of a choice object that a variable or a collection holds: those it
 * cannot have, a `value` beside the option's own, and the `text` it needs. An error where the object surely has the one
 * or lacks the other, else a warning whose check the runtime makes as the choice opens (TSR052). An element is never
 * sure: its items say what an element is, not that there is one, and an empty collection gives no button (#8549).
 */
export function heldChoiceObject(walk: Consumers, held: HeldChoice): void {
  const { node, value, at, mixed, labelled } = held;
  const { program } = walk.pass;
  const within = at.length > 0;
  const fault = (
    step: string,
    may: (item: Item) => boolean,
    must: (item: Item) => boolean,
  ): Fault | null => {
    program.work.charge("checks");
    const items = withoutEmpty(walk.valueItems(value, node, joinSteps(at, [step])));
    return items.some(may)
      ? { items, sure: !mixed && items.every((item) => item.cert === "def" && must(item)) }
      : null;
  };
  const present = (step: string): Fault | null =>
    fault(
      step,
      (item) => !onlyMissing(item),
      (item) => item.tag !== "unknown",
    );
  const tell = (part: Pick<ChoiceRule, "extra" | "lacks" | "labelled">, found: Fault): void =>
    report(
      walk,
      held,
      { rule: "choice", part: within ? "element" : "option", within, ...part },
      found,
    );

  const written = writtenNames(walk, value, at);
  const extra = written.flatMap((name) => {
    const found = isChoiceObjectProperty(name) ? null : present(propertyStep(name));
    return found === null ? [] : [{ name, ...found }];
  });
  const sure = extra.filter((each) => each.sure);
  const told = sure.length > 0 ? sure : extra;
  if (told.length > 0) tell({ extra: told.map(({ name }) => name) }, told[0]!);

  const own = labelled && written.includes("value") ? present("value") : null;
  if (own !== null) tell({ labelled: true }, own);

  const textless = fault("text", isMissing, onlyMissing);
  if (textless !== null) tell({ lacks: "text" }, textless);
}

/**
 * The names of the properties of the objects `value` may hold at `at`, as the script writes them: those of the objects
 * written there in the script's order, then an `askForm`'s fields and those a later line sets.
 */
function writtenNames(walk: Consumers, value: PlaceId, at: readonly string[]): readonly string[] {
  const { program } = walk.pass;
  const objects: { readonly site: SourceSite; readonly own: ReadonlySet<string> }[] = [];
  const found = propertyNames(
    walk.pass,
    (work) => walk.solve(work),
    { value, path: at },
    (literal, own) => {
      const { site } = program.place(literal);
      if (site !== null) objects.push({ site, own });
    },
  );
  // (the search meets the objects in no order of the script)
  sorted(
    program.work,
    "checks",
    objects,
    (a, b) => a.site.file - b.site.file || a.site.start - b.site.start,
  );
  const names = objects.flatMap(({ own }) => [...own].map(propertyName));
  return [...new Set([...names, ...found])];
}

function report(walk: Consumers, held: HeldChoice, rule: ChoiceRule, { items, sure }: Fault): void {
  const site = ownSpan(walk, held.value, held.site);
  if (sure) {
    error(walk, "operator", site, rule, ["object"]);
    return;
  }
  const text = walk.pass.program.textAt(site);
  // (the kind at the site is the object's; why it may be another object, the property's own item says)
  const known =
    items.find((item) => item.tag !== "unknown") ??
    walk.valueItems(held.value, held.node, held.at).find((item) => item.tag === "object");
  warning(
    walk,
    "operator",
    site,
    known === undefined ? makeItem("object", null, { cert: "pos" }) : { ...known, tag: "object" },
    obligation(
      "operand",
      site,
      text,
      [requiredKind("object")],
      `check that ${text} is a choice object when the choice opens`,
    ),
    rule,
    [],
  );
}
