import type { PlaceId, SourceSite } from "../../../graph.js";
import { isExternal, isOpaque, requiredKind } from "../../admission.js";
import { admitsNumber } from "../../admission/kinds.js";
import type { Consumers } from "../../consumers.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import type { Item, ItemTag } from "../../items.js";
import {
  type CountUse,
  type DiagnosticKind,
  type DiagnosticRule,
  type ObligationKind,
} from "../../result.js";
import { error, nullSource } from "../reports/diagnostics.js";
import { provedFits } from "../reports/proved.js";
import { TEXT } from "../kinds.js";
import {
  keyLabel,
  kindsOf,
  ownSpan,
  quietItems,
  readRootOf,
  shownLabel,
  writtenNumber,
} from "../names.js";
import { obligation, warnGroups, warning } from "../reports/warnings.js";

// An operand's items against the kinds its use takes.

const INTEGER: ReadonlySet<ItemTag> = new Set(["integer"]);

/** What an operand's use takes and how its check is said (`consume`'s policy, one per call). */
interface OperandPolicy {
  /** The kinds that fit. */
  readonly need: ReadonlySet<ItemTag>;
  /** What a check of a misfit requires. */
  readonly against: readonly ItemTag[];
  /** The use as its check names it. */
  readonly what: string;
  readonly rule: DiagnosticRule;
  /** By default `operator`. */
  readonly kind?: DiagnosticKind;
  /**
   * A whole-number use, asking `writtenNumberUse` first (a read of a place written `number` that no test of its key
   * narrows errs), unless `soft`.
   */
  readonly whole?: boolean;
  /** What a misfit other than a null owes: the operand's own check (by default) or a whole number's. */
  readonly owes?: "operand" | "integer-check";
  /** The path read below the operand. */
  readonly rest?: readonly string[];
  /** Never an error (true), or the possible receiver's item whose key obligation is owed also where the key fits. */
  readonly soft?: Item | boolean;
  /** Only the operand's known kinds are judged here: an unknown beside them is another use's to judge (`addedList`). */
  readonly known?: boolean;
}

/** The sentence of a whole-number use's check (`what`: "repeat count", "index"): its value not null, or whole. */
export function wholeNumberCheck(what: string, on: "not null" | "a whole number"): string {
  return `check that the ${what} is ${on} when it runs`;
}

/**
 * An operand's items against the kinds its use takes (`OperandPolicy`): all definite and none fits is an error; an item
 * that does not fit, or an unmodelled unknown, a warning with its obligation. One obligation per offending kind: a
 * possible null owes its null-check, any other offending item what the use `owes`. Each error and warning of the
 * operand's own kinds is discharged where the proof query proves the operand fits (`provedFits`, #4440).
 */
export function consume(
  walk: Consumers,
  value: PlaceId | undefined,
  node: FlowNode,
  site: SourceSite,
  policy: OperandPolicy,
): void {
  if (value === undefined) return;
  const { need, against, what, rule, kind = "operator", rest = [], soft = false } = policy;
  const obligationKind = policy.owes ?? "operand";
  const owedBy = typeof soft === "object" ? soft : null;
  // (asked once, only where the use would err or warn; never where a check is owed whether or not the operand fits)
  let proof: boolean | undefined;
  const proved = (): boolean =>
    (proof ??= owedBy === null && provedFits(walk, value, rest, [...need]));
  if (
    policy.whole === true &&
    soft === false &&
    writtenNumberUse(walk, value, node, site, kind, rule, proved)
  )
    return;
  const { program } = walk.pass;
  // (a check owed whether or not the operand fits asks no quiet path)
  let quiet: Item[] | null = null;
  if (owedBy === null) {
    quiet = quietItems(walk, value, rest);
    if (quiet !== null && quiet.every((item) => need.has(item.tag))) {
      walk.skip(value);
      return;
    }
  }
  program.work.charge("checks");
  const items = withoutEmpty(walk.valueItems(value, node, rest));
  if (
    policy.whole === true &&
    soft === false &&
    rest.length === 0 &&
    decidedNumberUse(walk, value, site, kind, rule, quiet, items, proved)
  )
    return;
  const bad = items.filter((item) =>
    item.tag === "unknown"
      ? policy.known !== true && (isOpaque(item) || isExternal(item))
      : !need.has(item.tag),
  );
  if (bad.length === 0 && owedBy === null) return;
  const at = ownSpan(walk, value, site);
  // (#4440: an operand the proof query proves fits owes no warning, check or error of its kinds; host data keeps the
  // boundary check its ingress owes, as under a test of its own)
  if (proved()) {
    const label = shownLabel(walk, keyLabel(walk, value));
    const required = against.map((tag) => requiredKind(tag));
    walk.boundariesAt(items, () => obligation(obligationKind, at, label(), required, ""));
    return;
  }
  if (
    soft === false &&
    bad.length === items.length &&
    items.every((item) => item.cert === "def" && item.tag !== "unknown")
  ) {
    error(
      walk,
      kind,
      at,
      rule.rule === "iterable" && items.length === 1
        ? { ...rule, ...nullSource(walk, items[0], value) }
        : rule,
      items.map((item) => item.tag),
    );
    return;
  }
  const label = shownLabel(walk, keyLabel(walk, value));
  const on = (obliged: ObligationKind, text: string): string =>
    obligationKind === "integer-check"
      ? wholeNumberCheck(what, obliged === "null-check" ? "not null" : "a whole number")
      : obliged === "null-check"
        ? `check that ${text} is not null at ${what}`
        : `check the operand ${text} at ${what} when it runs`;
  const required = against.map((tag) => requiredKind(tag));
  const offending = bad.filter((item) => item.tag !== "null");
  const knownMisfits = offending.filter((item) => item.tag !== "unknown");
  // (a `for` loop's warning says that it leaves out an unknown type: only its message's way out reads it, `loopFix`)
  const warnedRule =
    rule.rule === "iterable" &&
    knownMisfits.length > 0 &&
    items.some((item) => item.tag === "unknown")
      ? { ...rule, leavesOutUnknown: true as const }
      : rule;
  const owe = (item: Item, obliged: ObligationKind, said: DiagnosticRule = warnedRule): boolean => {
    const text = label();
    return warning(
      walk,
      kind,
      at,
      item,
      obligation(
        obliged,
        at,
        obliged === "operand" ? program.textAt(at) : text,
        required,
        on(obliged, text),
      ),
      said,
      items.filter((item) => need.has(item.tag)),
    );
  };
  const nullItem = bad.find((item) => item.tag === "null");
  if (nullItem !== undefined)
    owe(
      nullItem,
      "null-check",
      rule.rule === "boolean" ? { ...rule, holds: items.map((item) => item.tag) } : warnedRule,
    );
  // (built-in arguments, keys and iterables: beside a known misfit, an unknown owes no second warning at the site, its
  // check the same one; a `for` loop's warning says so, `leavesOutUnknown`)
  const warned =
    knownMisfits.length > 0 &&
    (rule.rule === "argument" || rule.rule === "key" || rule.rule === "iterable")
      ? knownMisfits
      : offending;
  // (host data no ingress brought is checked here: `boundaryFor` reads the recipe's target and site and says its own
  // check, so the recipe says none)
  warnGroups(owedBy === null ? warned : offending, (item) => owe(item, obligationKind), owedBy);
  walk.boundariesAt(items, () => obligation(obligationKind, at, label(), required, ""));
}

/**
 * #1173, every whole-number use's one rule: a read of a place written `number` is no whole number by its type,
 * whatever value it holds now, an error under `rule`; a read under a test of its key is left to its items, which that
 * test narrows (`if p is integer`), as is one the proof query proves whole (`proved`); a read of a written union whose
 * value is known to be only its other members (`number?` holding `null`) is the error its items give. Whether it erred.
 */
function writtenNumberUse(
  walk: Consumers,
  value: PlaceId,
  node: FlowNode,
  site: SourceSite,
  kind: DiagnosticKind,
  rule: DiagnosticRule,
  proved: () => boolean,
): boolean {
  const term = writtenNumber(walk, value);
  if (term === null || walk.pass.guards.guardedRead(value) || proved()) return false;
  walk.pass.program.work.charge("checks");
  let kinds: readonly ItemTag[] = ["number"];
  if (term.kind === "union") {
    const items = withoutEmpty(walk.valueItems(value, node, []));
    if (
      items.length > 0 &&
      items.every(
        (item) =>
          item.cert === "def" &&
          item.tag !== "unknown" &&
          item.tag !== "integer" &&
          item.tag !== "number",
      )
    )
      kinds = items.map((item) => item.tag);
  }
  error(walk, kind, ownSpan(walk, value, site), rule, kinds);
  return true;
}

/**
 * A whole-number use of an unwritten place, read before the store that makes it a `number` reaches it (ADR 0021 rule
 * 1.2): its contract kinds hold the `number`. A written `number`'s error, naming the number's writer (F28): that store,
 * or an earlier outside-data store merged with it. Not for a parameter, a read under a type test (a guard mark) or
 * one the proof query proves whole (`proved`), or a number only outside data brings (#2727).
 */
function decidedNumberUse(
  walk: Consumers,
  value: PlaceId,
  site: SourceSite,
  kind: DiagnosticKind,
  rule: DiagnosticRule,
  quiet: readonly Item[] | null,
  items: readonly Item[],
  proved: () => boolean,
): boolean {
  const number = quiet?.find((item) => admitsNumber(item) && item.guarded !== true);
  if (number === undefined) return false;
  if (items.length === 0 || items.some((item) => item.tag !== "integer")) return false;
  const root = readRootOf(walk, value);
  if (root === null || walk.pass.program.place(root).kind.kind === "parameter") return false;
  if (number.writer === null || proved()) return false;
  const widened: SourceSite = {
    file: number.writer.file,
    start: number.writer.start,
    end: number.writer.end,
  };
  const file =
    widened.file === site.file ? {} : { widenedFile: walk.pass.program.pathOf(widened.file) };
  const named =
    rule.rule === "count" || rule.rule === "argument" ? { ...rule, widened, ...file } : rule;
  error(walk, kind, ownSpan(walk, value, site), named, ["number"]);
  return true;
}

/**
 * A whole-number use (a count, a position, an index): its value must be an integer, a read of a place written `number`
 * errs as `writtenNumberUse` rules, and a null here is never silent (`soft` as for `consume`).
 */
export function integerOnly(
  walk: Consumers,
  value: PlaceId,
  node: FlowNode,
  site: SourceSite,
  what: string,
  use: CountUse,
  soft: Item | boolean = false,
): void {
  consume(walk, value, node, site, {
    need: INTEGER,
    against: ["integer"],
    what,
    rule: { rule: "count", use },
    kind: "integer-use",
    whole: true,
    owes: "integer-check",
    soft,
  });
}

/**
 * An index or a key by the receiver's kind: a list's index is a whole number, a dict's key text, and a receiver of any
 * other kind owes neither, its own member check reporting it (an object is not indexed, V30 §15); a receiver whose
 * kinds hold `unknown`, or a dict beside another kind, dispatches to neither as an error: a `get`'s key owes each
 * possible receiver's obligation as a warning whether or not the key fits it; an index expression keeps the
 * receiver's dispatch, its misfits warnings.
 */
export function indexUse(
  walk: Consumers,
  receiver: PlaceId,
  index: PlaceId,
  node: FlowNode,
  site: SourceSite,
  what: string,
  get = false,
): void {
  const kinds = kindsOf(walk, receiver, node);
  const unknown = kinds.find((item) => item.tag === "unknown");
  const dict = kinds.find((item) => item.tag === "dict");
  const list = kinds.find((item) => item.tag === "list") ?? unknown;
  // (a null receiver is the member read's)
  const other = kinds.find((item) => item.tag !== "dict" && item.tag !== "null");
  const soft = unknown !== undefined || (dict !== undefined && other !== undefined);
  if (dict !== undefined || (get && unknown !== undefined)) {
    const owed: Item | boolean = soft ? (get ? (unknown ?? dict ?? true) : true) : false;
    consume(walk, index, node, site, {
      need: TEXT,
      against: ["string"],
      what: `a dict key at ${what}`,
      rule: { rule: "key" },
      soft: owed,
    });
  }
  if (list !== undefined)
    integerOnly(
      walk,
      index,
      node,
      site,
      what,
      get ? "get" : "index",
      soft ? (get ? (unknown ?? list) : true) : false,
    );
}
