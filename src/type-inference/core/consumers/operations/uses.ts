import {
  SPEAKER_FIELD_DOMAINS,
  SPEAKER_NAME_LISTS,
  speakerFieldVerdict,
  type SpeakerFieldDomain,
} from "../../../../speaker-terms.js";
import type { Constraint, PlaceId, ReachedFields, SourceSite } from "../../../graph.js";
import { copiesPlayerProfile } from "../../../../project-globals.js";
import { requiredKind } from "../../admission.js";
import type { Consumers } from "../../consumers.js";
import type { Offending } from "../model.js";
import { withoutEmpty } from "../../exact-path.js";
import { makeItem, REASON, type Item, type ItemTag } from "../../items.js";
import { siteKey } from "../../program.js";
import type { CountUse, DiagnosticRule } from "../../result.js";
import { BOOLEAN, SHOWN, TEXT } from "../kinds.js";
import { indexProjection } from "../names.js";
import { error } from "../reports/diagnostics.js";
import { consume, indexUse, integerOnly, wholeNumberCheck } from "./operands.js";
import { memberChecks } from "./receivers.js";
import { nullWarning, obligation, refusedStore, warning } from "../reports/warnings.js";

// The graph's uses (counts, indexes, range bounds, conditions, dict keys), and every access to a speaker's field.

/** The counts, indexes, range bounds, conditions and dict keys of the graph (V30 §6, §12). */
export function uses(walk: Consumers): void {
  const { program } = walk.pass;
  const flow = program.flow;
  const uses = walk.order([
    ...flow.indexUses.map((use) => ({ use, what: "index" })),
    ...flow.countUses.map((use) => ({ use, what: "repeat count" })),
    ...flow.rangeUses.map((use) => ({ use, what: "range bound" })),
    ...flow.conditionUses.map((use) => ({ use, what: "condition" })),
    ...flow.keyUses.map((use) => ({ use, what: "dict key" })),
  ]);
  walk.enter(1);
  for (const { use, what } of uses) {
    const operandSite: SourceSite = {
      file: use.file,
      start: use.operand.span.start.offset,
      end: use.operand.span.end.offset,
    };
    const node = program.exprAt(operandSite);
    if (node === null) continue;
    walk.reading = node;
    const place = program.placeBySite.get(siteKey(operandSite));
    const site: SourceSite = {
      file: use.file,
      start: use.span.start.offset,
      end: use.span.end.offset,
    };
    const counted: CountUse =
      what === "index"
        ? "index"
        : what === "range bound"
          ? (use.subject ?? "range")
          : (use.subject ?? "repeat");
    // never silent: an operand the core has no place for keeps its check
    if (place === undefined) {
      program.work.charge("checks");
      if (what === "condition" || what === "dict key") continue;
      warning(
        walk,
        "integer-use",
        site,
        makeItem("unknown", null, { reasons: REASON.opaque, context: "unmodelled", cert: "pos" }),
        obligation(
          "integer-check",
          site,
          program.textAt(operandSite),
          ["integer"],
          wholeNumberCheck(what, "a whole number"),
        ),
        { rule: "count", use: counted },
        [],
      );
      continue;
    }
    if (what === "condition")
      consume(walk, place, node, site, {
        need: BOOLEAN,
        against: ["boolean"],
        what: "a condition",
        rule: { rule: "boolean", operator: null },
      });
    else if (what === "dict key")
      consume(walk, place, node, site, {
        need: TEXT,
        against: ["string"],
        what: "a dict key",
        rule: { rule: "key" },
      });
    else if (what === "index") {
      const projection = indexProjection(walk, use.span, use.file);
      if (projection !== undefined) indexUse(walk, projection, place, node, site, what);
      else integerOnly(walk, place, node, site, what, "index");
    } else integerOnly(walk, place, node, site, what, counted);
  }
}

/**
 * The accesses to speakers' fields: one whose speakers the analysis names is judged by the fields it reaches
 * (`reachedFields`); a store of `player.copyFrom(playerProfile)` owes nothing; every other access through a speaker's
 * name is opaque and owes its member check. A declaration's start values are not accesses. A store into a name list's
 * element is judged as one of the list is.
 */
export function speakers(walk: Consumers): void {
  const { program } = walk.pass;
  const speakers = program.constraints
    .filter((c) => c.kind === "has" && c.type.kind === "atom" && c.type.name === "speaker")
    .map((c) => c.site)
    .sort((a, b) => a.file - b.file || a.start - b.start);
  // (the name list whose element a store writes)
  const listOf = (into: PlaceId) => {
    const owner = program.projOf.get(into)?.owner;
    const list = owner === undefined ? undefined : program.occurrenceOf.get(owner);
    const kind = list === undefined ? null : program.place(list).kind;
    return kind?.kind === "speakerProperty" && SPEAKER_NAME_LISTS.has(kind.name) ? kind : null;
  };
  const accesses = program.constraints.filter(
    (c) =>
      c.kind === "speakerRead" ||
      (c.kind === "speakerStore" && c.role !== "start value") ||
      (c.kind === "store" && listOf(c.into) !== null),
  );
  walk.enter(3);
  for (const c of walk.order(accesses)) {
    program.work.charge("checks");
    if (c.kind === "store") {
      const { speaker, name: property } = listOf(c.into)!;
      speakerField(walk, { ...c, speaker, property }, c.into);
    }
    if (c.kind !== "speakerRead" && c.kind !== "speakerStore") continue;
    if (c.reached !== undefined) {
      reachedFields(walk, c, c.reached, c.receiver ?? null);
      continue;
    }
    if (c.kind === "speakerRead" && c.declared === true) continue;
    const target = c.kind === "speakerStore" ? program.effectNode(c.site)?.statement : undefined;
    // (the copy gives the player each person field the profile has, text or a list of text as the host's profile is
    // checked at the session's start, V30 §37)
    if (target?.kind === "expressionStatement" && copiesPlayerProfile(target.expression)) continue;
    // a store's receiver: the nearest speaker site before it in its file, by binary search
    let low = 0;
    let high = speakers.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      program.work.charge("eventSteps");
      const found = speakers[middle]!;
      if (found.file < c.site.file || (found.file === c.site.file && found.start < c.site.start))
        low = middle + 1;
      else high = middle;
    }
    const before = low > 0 && speakers[low - 1]!.file === c.site.file ? speakers[low - 1]! : null;
    const site =
      target?.kind === "assignmentStatement"
        ? {
            file: c.site.file,
            start: target.target.span.start.offset,
            end: target.target.span.end.offset,
          }
        : c.kind === "speakerRead"
          ? c.site
          : (before ?? c.site);
    const speaker = c.speaker ?? "the speaker";
    nullWarning(
      walk,
      "member-read",
      site,
      makeItem("unknown", null, { reasons: REASON.opaque, context: "unmodelled", cert: "pos" }),
      c.kind === "speakerRead"
        ? `check that ${speaker} is not null and has .${c.property}`
        : `check that ${speaker} is not null and has writable .${c.property}`,
      speaker,
      {
        rule: "member",
        receiver: speaker,
        member: `.${c.property}`,
        use: c.kind === "speakerRead" ? "read" : "store",
      },
      [],
      ["non-null"],
      { text: speaker, kinds: ["speaker"], member: c.property },
    );
  }
}

/**
 * An access whose speakers the analysis names (V30 §37): the receiver's `null` (ADR 0021 rule 1.9) and a speaker without
 * the field are judged as an object's own (rule 1.4), and a value stored into a built-in field by its domain.
 */
function reachedFields(
  walk: Consumers,
  c: Extract<Constraint, { readonly kind: "speakerRead" | "speakerStore" }>,
  { speakers, lacking, fields, declared }: ReachedFields,
  receiver: PlaceId | null,
): void {
  const { program } = walk.pass;
  const use = c.kind === "speakerRead" ? "read" : "store";
  const builtIn = SPEAKER_FIELD_DOMAINS.has(c.property);
  // (a compound store's read of an own field stops first where the store would)
  if (use === "store" && c.role === "compound assignment" && !builtIn) return;
  const site = c.kind === "speakerRead" ? c.site : (c.target ?? c.site);
  const written = receiver === null ? null : program.place(receiver).site;
  const text = written === null ? (c.speaker ?? "the speaker") : program.textAt(written);
  if (fields.length === 0) {
    const rule: DiagnosticRule = {
      rule: "absent",
      receiver: text,
      property: c.property,
      store: null,
      properties: declared,
      speakers,
    };
    error(walk, "member-read", site, rule, []);
    return;
  }
  const node = program.exprAt(site) ?? program.effectNode(c.site);
  const kinds = receiver === null ? [] : withoutEmpty(walk.valueItems(receiver, node, []));
  const extra: Offending[] =
    lacking.length === 0
      ? []
      : [
          [
            makeItem("unknown", null, { reasons: REASON.missing, context: "missing", cert: "pos" }),
            `has .${c.property} before the ${use}`,
          ],
        ];
  memberChecks(
    walk,
    site,
    () => text,
    kinds.filter((item) => item.tag === "speaker" || item.tag === "null"),
    (tag) => tag === "speaker",
    use === "store" ? `a store of .${c.property}` : `.${c.property}`,
    use,
    () => text,
    `.${c.property}`,
    extra,
    receiver ?? undefined,
    undefined,
    undefined,
    false,
    lacking,
  );
  if (c.kind === "speakerStore" && builtIn) speakerField(walk, c);
}

/**
 * A store into a built-in field of speakers the analysis names (V30 §37, #2819): no member check, since a built-in field
 * needs no declaration; its value judged by the field's domain (`speakerFieldVerdict`), an unknown one warned and checked by the
 * runtime where the field is set. A store no route publishes owes a check at the store, which the slice refuses there
 * (`Contracts.stored`). `element`: the target of a store into an element of a name list, which takes text.
 */
function speakerField(
  walk: Consumers,
  c: Pick<Extract<Constraint, { kind: "speakerStore" }>, "site" | "value" | "speaker" | "property">,
  element: PlaceId | null = null,
): void {
  const { program } = walk.pass;
  const domain: SpeakerFieldDomain =
    element === null
      ? SPEAKER_FIELD_DOMAINS.get(c.property)!
      : { kind: "takes", kinds: ["string"] };
  // (an element as the source writes it: `petNames[0]`)
  const target = element === null ? null : program.place(element).site;
  const written = target === null ? c.property : program.textAt(target);
  const field = written.slice(Math.max(0, written.indexOf(c.property)));
  const label = `${c.speaker ?? "speaker"}.${field}`;
  // (the stored value where the store takes effect, as result conversion reads it at the statement: `Answers.at`)
  const node = program.effectNode(c.site);
  // (a store with no node of its own is judged by nothing here: refused, whatever it holds)
  if (node === null) {
    refusedStore(walk, c.site, label, undefined, {
      rule: "speakerField",
      field,
      takes: [],
      list: false,
      known: false,
      refused: "a store into a speaker's field the analysis has no node for",
    });
    return;
  }
  walk.reading = node;
  const items = withoutEmpty(walk.valueItems(c.value, node, []));
  const kinds = [...new Set(items.map((item) => item.tag))];
  // (a name list's elements, where every kind of the value is a list)
  const list = domain.kind === "fixed" && domain.list;
  const elements =
    list && kinds.length > 0 && kinds.every((kind) => kind === "list")
      ? withoutEmpty(walk.valueItems(c.value, node, ["element"]))
      : [];
  const elementKinds = [...new Set(elements.map((item) => item.tag))];
  const verdict = speakerFieldVerdict(domain, kinds, elementKinds);
  if (verdict === "fits") return;
  const text = domain.kind === "text field";
  const against: readonly ItemTag[] = text
    ? SHOWN
    : domain.kind === "takes"
      ? domain.kinds
      : domain.kind === "fixed"
        ? [domain.list ? "list" : "string"]
        : [];
  const fits = (item: Item): boolean => against.includes(item.tag);
  const rule = (list: boolean, known = false, refused: string | null = null): DiagnosticRule => ({
    rule: "speakerField",
    field,
    takes: text ? "text" : domain.kind === "fixed" && domain.list ? "text list" : against,
    list,
    known,
    refused,
  });
  // (ADR 0021 rule 1.7, as a store against its place's type, `admittedStores`: a value none of whose kinds the field
  // takes errs, whether each kind is definite or possible; never under a guard, where the runtime's check stands)
  const guarded = [...items, ...elements].some((item) => item.guarded === true);
  if (verdict === "outside" && !guarded) {
    if (elements.length > 0) error(walk, "operator", c.site, rule(true, true), elementKinds);
    else error(walk, "operator", c.site, rule(!list && kinds[0] === "list", true), kinds);
    return;
  }
  const offending = items.find((item) => !fits(item)) ?? items[0];
  const fitting = items.filter(fits);
  // (the runtime's own check, which the setter makes where it sets the field; a `null` the script itself can store
  // is ADR 0021 rule 1.9's compile error where its route is proved, read through any parentheses, as an operand's is)
  const nullItem = offending!.tag === "null";
  warning(
    walk,
    "operator",
    c.site,
    offending!,
    obligation(
      nullItem ? "null-check" : "operand",
      c.site,
      program.textAt(c.site),
      against.map((kind) => requiredKind(kind)),
      `check the speaker's ${field} where it is set`,
    ),
    // (a name list whose value is a list is judged by its elements, which its warning names)
    rule(elements.length > 0),
    fitting,
    null,
    nullItem ? c.value : undefined,
  );
}
