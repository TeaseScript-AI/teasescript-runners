import {
  FIXED_GUARDED,
  SPEAKER_FIELD_DOMAINS,
  speakerFieldVerdict,
} from "../../../../speaker-terms.js";
import type { Constraint, SourceSite } from "../../../graph.js";
import { copiesPlayerProfile } from "../../../../project-globals.js";
import { requiredKind } from "../../admission.js";
import type { Consumers } from "../../consumers.js";
import { withoutEmpty } from "../../exact-path.js";
import { makeItem, REASON, type Item, type ItemTag } from "../../items.js";
import { siteKey } from "../../program.js";
import type { CountUse, DiagnosticRule } from "../../result.js";
import { BOOLEAN, SHOWN, TEXT } from "../kinds.js";
import { indexProjection } from "../names.js";
import { error } from "../reports/diagnostics.js";
import { consume, indexUse, integerOnly, wholeNumberCheck } from "./operands.js";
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
 * The accesses to a speaker's fields by its name: a store into a built-in field with a place of its own is judged by
 * the field's domain (`speakerField`); a store of `player.copyFrom(playerProfile)` owes nothing; every other access, a
 * read and a store into a custom field or through a speaker used as a value, is opaque and owes its member check. A
 * declaration's start values are not accesses.
 */
export function speakers(walk: Consumers): void {
  const { program } = walk.pass;
  const speakers = program.constraints
    .filter((c) => c.kind === "has" && c.type.kind === "atom" && c.type.name === "speaker")
    .map((c) => c.site)
    .sort((a, b) => a.file - b.file || a.start - b.start);
  const accesses = program.constraints.filter(
    (c) => c.kind === "speakerRead" || (c.kind === "speakerStore" && c.role !== "start value"),
  );
  walk.enter(3);
  for (const c of walk.order(accesses)) {
    if (c.kind !== "speakerRead" && c.kind !== "speakerStore") continue;
    program.work.charge("checks");
    if (c.kind === "speakerStore" && program.fieldStores.has(siteKey(c.site))) {
      speakerField(walk, c);
      continue;
    }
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
 * A store through a speaker's name into a built-in field (V30 §37, #2819). A speaker takes every property, so the store
 * owes no member check; its value is judged by the field's domain (`speakerFieldVerdict`). A name or title shows its
 * value as text (V30 §16): one it cannot show is an error, an unknown one a warning that the runtime checks where it
 * shows the name; `defaultSaySkippable`'s likewise, the runtime checking it where it is set (ADR 0018). A term takes
 * text and a name list a list of text, judged by its elements (V30 §37). A store that no route publishes owes a check at
 * the store, which the slice refuses there (`Contracts.stored`).
 */
function speakerField(walk: Consumers, c: Extract<Constraint, { kind: "speakerStore" }>): void {
  const { program } = walk.pass;
  const domain = SPEAKER_FIELD_DOMAINS.get(c.property)!;
  const label = `${c.speaker ?? "speaker"}.${c.property}`;
  // (the stored value where the store takes effect, as result conversion reads it at the statement: `Answers.at`)
  const node = program.effectNode(c.site);
  // (a store with no node of its own is judged by nothing here: refused, whatever it holds)
  if (node === null) {
    refusedStore(walk, c.site, label, undefined, {
      rule: "speakerField",
      field: c.property,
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
    field: c.property,
    takes: text ? "text" : domain.kind === "fixed" && domain.list ? "text list" : against,
    list,
    known,
    refused,
  });
  // (ADR 0021 rule 1.7, as a store against its place's type, `admittedStores`: a value none of whose kinds the field
  // takes errs, whether each kind is definite or possible; never under a guard, where a fixed field, which the runtime
  // does not check, refuses the store)
  const guarded = [...items, ...elements].some((item) => item.guarded === true);
  if (verdict === "outside" && !guarded) {
    if (elements.length > 0) error(walk, "operator", c.site, rule(true, true), elementKinds);
    else error(walk, "operator", c.site, rule(!list && kinds[0] === "list", true), kinds);
    return;
  }
  if (verdict === "outside" && domain.kind === "fixed") {
    refusedStore(walk, c.site, label, items[0], rule(false, false, FIXED_GUARDED));
    return;
  }
  const offending = items.find((item) => !fits(item)) ?? items[0];
  const fitting = items.filter(fits);
  if (typeof verdict === "object") {
    refusedStore(walk, c.site, label, offending, rule(false, false, verdict.refused));
    return;
  }
  // (the runtime's own check: `speakerText` where a name is shown, the setter where it checks the field)
  warning(
    walk,
    "operator",
    c.site,
    offending!,
    obligation(
      "operand",
      c.site,
      program.textAt(c.site),
      against.map((kind) => requiredKind(kind)),
      text
        ? `check the speaker's ${c.property} where it is shown`
        : `check the speaker's ${c.property} where it is set`,
    ),
    rule(false),
    fitting,
  );
}
