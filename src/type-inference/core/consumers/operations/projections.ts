import type { PlaceId, SourceSite } from "../../../graph.js";
import { isExternal, isOpaque, requiredKind } from "../../admission.js";
import type { Consumers } from "../../consumers.js";
import { OWN_SELECTION, REFERENCE } from "../../contract.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import { makeItem, REASON, type ItemTag } from "../../items.js";
import { propertyName, type ProjectView } from "../../program.js";
import { explainingItem, type DiagnosticRule } from "../../result.js";
import { error } from "../reports/diagnostics.js";
import { defaultNull } from "./fallbacks.js";
import { hasProperty, unsettledItem } from "../kinds.js";
import type { Offending } from "../model.js";
import {
  keyLabel,
  kindsOf,
  ownSpan,
  quietKinds,
  receiverKinds,
  shownLabel,
  unlistedObject,
} from "../names.js";
import { consume } from "./operands.js";
import { memberChecks } from "./receivers.js";
import { obligation, propertiesOf, warning } from "../reports/warnings.js";

// A projection's consumers: a `for` loop's iterable, an element selection, a member access.

/** Whether a value is a collection's or a record's own syntax. */
function literalSyntax(walk: Consumers, value: PlaceId): boolean {
  const place = walk.pass.program.ownPlaces[value]?.kind;
  return (
    place?.kind === "value" &&
    ["listLiteral", "setLiteral", "dictLiteral", "objectLiteral"].includes(place.node)
  );
}

/** What a `for` loop goes through: a list, set, dict or range; a dict with a key and a value. */
const ITERABLE = ["list", "set", "dict", "range"] as const;

const DICT = ["dict"] as const;

/** A projection: a `for` loop's iterable, an element selection, a member read and its receiver's member checks. */
export function projection(walk: Consumers, c: ProjectView, node: FlowNode): void {
  const { contract } = walk.pass;
  const step = walk.pass.program.projOf.get(c.into)!.step;
  if (step.op === "iteration" || step.op === "entry") {
    const domain = step.op === "entry" ? DICT : ITERABLE;
    consume(walk, c.owner, node, c.site, {
      need: new Set(domain),
      against: domain,
      what: "the iterable of for",
      rule: { rule: "iterable", entries: step.op === "entry" },
    });
    return;
  }
  // (a named step: a property's read, its name a built-in's or not; the structural steps are an index and an element)
  const named = step.op !== "index" && step.op !== "element";
  const property = propertyName(step.stored);
  // an index step (`xs[i]`) is no object's member; a property named `index` is
  const indexStep = step.op === "index";
  if (!indexStep && !named) return;
  const receiverText = walk.pass.program.textAt(ownSpan(walk, c.owner, c.site));
  const member = indexStep ? "[i]" : `.${propertyName(property)}${step.called ? "()" : ""}`;
  if (named) defaultNull(walk, c.owner, node, c.site, member, "read");
  {
    const quiet = quietKinds(walk, c.owner);
    const own = named ? walk.run(contract.contractOfValueAt(c.into, [])) : [];
    if (
      quiet !== null &&
      quiet.every(
        (tag) =>
          tag !== "null" &&
          !REFERENCE.has(tag) &&
          (tag === "object" ? !indexStep : hasProperty(tag, property)),
      ) &&
      !own.some((item) => item.tag === "unknown" && (item.reasons & REASON.missing) !== 0) &&
      // (a member contract a stop left unsettled is no proof of the property)
      !own.some(unsettledItem) &&
      // (nor an unknown one of an object the analysis cannot list, which may lack it: ADR 1.8, #1436)
      !(
        own.some((item) => item.tag === "unknown") && unlistedObject(walk, c.owner, null) !== null
      ) &&
      !(
        step.op === "selection" &&
        quiet.some((tag) => tag === "list" || tag === "set" || tag === "object")
      )
    ) {
      walk.skip(c.owner);
      return;
    }
  }
  const owners = receiverKinds(walk, c.owner, node);
  const label = shownLabel(walk, keyLabel(walk, c.owner));
  if (
    step.op === "selection" &&
    owners.some(
      (item) => item.tag === "list" || item.tag === "set" || isOpaque(item) || isExternal(item),
    )
  )
    selection(walk, c.owner, node, c.site, member);
  walk.boundariesAt(owners, () => {
    const text = label();
    return obligation(
      "null-check",
      ownSpan(walk, c.owner, c.site),
      text,
      ["non-null"],
      `check that ${text} is not null and has ${member}`,
    );
  });
  const objects = owners.some((item) => item.tag === "object");
  const extra: Offending[] = [];
  if (objects && step.op === "selection") {
    if (!step.called) extra.push([OWN_SELECTION, `has its own ${member}`]);
  } else if (objects && named) {
    const value = walk.valueItems(c.into, node, []);
    const missing = value.filter(
      (item) => item.tag === "unknown" && (item.reasons & REASON.missing) !== 0,
    );
    const sources = withoutEmpty(walk.run(contract.contractOfValueAt(c.into, [])));
    const quietOwner = quietKinds(walk, c.owner) ?? [];
    if (
      missing.length > 0 &&
      sources.length > 0 &&
      sources.every((item) => item.tag === "unknown" && item.reasons === REASON.missing) &&
      quietOwner.length > 0 &&
      quietOwner.every((tag) => tag === "object") &&
      !owners.some((item) => item.guarded === true)
    ) {
      error(
        walk,
        "member-read",
        c.site,
        {
          rule: "absent",
          receiver: receiverText,
          property: propertyName(property),
          store: null,
          properties: [...propertiesOf(walk, { value: c.owner })],
        },
        [],
      );
      return;
    }
    // (a member read a stop left unsettled is no proof of the property either: its check stands, as a selection's; nor
    // is an unknown one of an object the analysis cannot list, a written or tested `object` included: ADR 1.8, #1436)
    const open =
      missing[0] ??
      value.find(unsettledItem) ??
      (value.some((item) => item.tag === "unknown")
        ? unlistedObject(walk, c.owner, { node, kinds: owners })
        : null);
    if (open !== undefined && open !== null) extra.push([open, `has .${property} before the read`]);
  }
  const takes = (tag: ItemTag): boolean =>
    tag === "object" ? !indexStep && !step.called : hasProperty(tag, property);
  // (a list's `join` read: its elements' type, every value they may take, at its `element` step, which decides whether
  // the fix's call is valid; its current contents may be empty)
  const elements =
    property === "join" && owners.some((item) => item.tag === "list")
      ? withoutEmpty(walk.run(contract.contractOfValueAt(c.owner, ["element"]))).map(
          (item) => item.tag,
        )
      : undefined;
  memberChecks(
    walk,
    c.site,
    label,
    owners,
    takes,
    step.called ? member : `.${property}`,
    step.called ? "call" : "read",
    () => receiverText,
    member,
    extra,
    c.owner,
    elements,
    undefined,
    false,
    // (no speaker has a member written as a call, whichever it is)
    step.called ? [] : null,
  );
}

/**
 * An element selection needs an element: one its contract holds, or else its exact value. No author sees its warning
 * (`readChecksItself`, `result.ts`): the read checks emptiness itself when the script runs.
 */
export function selection(
  walk: Consumers,
  value: PlaceId,
  node: FlowNode,
  site: SourceSite,
  what: string,
): void {
  const { contract } = walk.pass;
  const elements = walk.run(contract.contractOfValueAt(value, ["element"]));
  if (
    elements.length > 0 &&
    !elements.some((item) => item.tag === "empty") &&
    // (an element contract a stop left unsettled says nothing of emptiness)
    !elements.some(unsettledItem) &&
    !walk.run(contract.contractOfValue(value)).some((item) => item.tag === "unknown")
  ) {
    walk.skip(value);
    return;
  }
  const read = walk.valueItems(value, node, ["element"]);
  const kinds = kindsOf(walk, value, node);
  if (
    withoutEmpty(read).length > 0 &&
    !read.some((item) => item.tag === "empty") &&
    // (an element read a stop left unsettled is no proof of an element, a literal's own element is)
    (!read.some(unsettledItem) ||
      (literalSyntax(walk, value) &&
        walk.admission.literalChildren(value, "element").length > 0)) &&
    !kinds.some((item) => item.tag === "unknown")
  )
    return;
  // the obligation answers for every collection and every unknown that may be one
  const collections = kinds.filter(
    (item) =>
      item.tag === "list" || item.tag === "set" || item.tag === "dict" || item.tag === "object",
  );
  const item =
    explainingItem(
      kinds.filter((candidate) => collections.includes(candidate) || candidate.tag === "unknown"),
    ) ?? makeItem("list");
  const target = shownLabel(walk, keyLabel(walk, value))();
  const against = [...new Set(collections.map((found) => found.tag))];
  const rule: DiagnosticRule = {
    rule: "selection",
    collection: walk.pass.program.textAt(ownSpan(walk, value, site)),
    member: what,
  };
  warning(
    walk,
    "member-read",
    site,
    item,
    obligation(
      "empty-check",
      site,
      target,
      (against.length > 0 ? against : ["list" as const]).map((tag) => requiredKind(tag)),
      `check that ${target} is not empty before ${what}`,
    ),
    rule,
    [],
  );
}
