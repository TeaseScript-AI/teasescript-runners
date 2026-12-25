import type { CallExpression, Expression } from "../../../ast.js";
import { CONVERSIONS, isConversion, valueConversionTakesKind } from "../../../conversions.js";
import { unwrap } from "../../../expression-children.js";
import { lazyDefaultArgument } from "../../../lazy-defaults.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { AdmittedType, Answers } from "../answers.js";
import type { FlowNode } from "../flow-graph.js";
import { makeItem, type Item, type ItemTag } from "../items.js";
import { tagBits } from "../narrowing/kind-bits.js";
import { operandRules, writtenNull } from "../slice-syntax/operand-rules.js";
import { nodeOf, type SliceIndex } from "./slice-index.js";

/**
 * A conversion's value by every kind that may reach it, `null` included (V30 §13, #4960, report 55345 on #4943): `fails`
 * where none converts; `converts` where each always does, or one may beside a possible `null`; `unsure` where one may and
 * one may not, text among them, which V30 warns of (r4-579); `defaulted` beside a `default:` proved of its row's kinds;
 * `base` for any other value, which keeps the base's rules.
 */
type ConversionOperand = "fails" | "converts" | "unsure" | "defaulted" | "base";

/**
 * Whether a run is proved to bring a kind: `true`; `false`; or the route query's answer for the kind at a read
 * (`Answers.routeBrings`), asked only where a plan would rest on it.
 */
type Support = boolean | { readonly node: FlowNode; readonly tag: ValueKind };

/** The kinds a value may be where it is evaluated, none missing, each with its support; `null` where they are open. */
type Domain = ReadonlyMap<ValueKind, Support>;

const CLASSES = new WeakMap<
  Answers,
  Map<Expression, { readonly class: ConversionOperand; readonly items: readonly Item[] }>
>();
const DOMAINS = new WeakMap<Answers, Map<FlowNode, Domain | null>>();
const WITNESSES = new WeakMap<Answers, Map<string, boolean>>();

/** Whether the conversion called `name` stops at text it cannot read: each conversion of a value but `toString` (V30 §13). */
export function failsOnText(name: string): boolean {
  if (!isConversion(name)) return false;
  const { takes, result } = CONVERSIONS[name];
  return takes === "value" && result !== "string";
}

/** Whether `call` is a conversion of a value with a `default:` written, its type proved or not (`defaultProved`). */
export function conversionDefaulted(call: CallExpression): boolean {
  return (
    call.callee.kind === "identifier" &&
    isConversion(call.callee.name) &&
    lazyDefaultArgument(call) !== null
  );
}

/**
 * The result of `call`, a conversion whose `default:` is a `null` written in place that its row admits (`writtenNull`,
 * identity calls aside), which makes the result optional (V30 §13); `null` for any other call.
 */
export function writtenNullDefault(call: CallExpression): ValueKind | null {
  const fallback = lazyDefaultArgument(call)?.argument.value;
  if (fallback === undefined || call.callee.kind !== "identifier") return null;
  const name = call.callee.name;
  if (!isConversion(name) || !writtenNull(operandRules(call.kind)?.[`${name}.default`], fallback))
    return null;
  const result = CONVERSIONS[name].result;
  return result === "unknown" ? null : result;
}

/**
 * The class of `operand`, the value of `call`, a conversion of a value, with the items of the kinds that reach it where
 * it fails, each operand's once per answers.
 */
export function conversionOperand(
  answers: Answers,
  index: SliceIndex,
  call: CallExpression,
  operand: Expression,
): { readonly class: ConversionOperand; readonly items: readonly Item[] } {
  const known = CLASSES.get(answers) ?? new Map();
  CLASSES.set(answers, known);
  const found = known.get(operand);
  if (found !== undefined) return found;
  const name = call.callee.kind === "identifier" ? call.callee.name : "";
  const conversion = isConversion(name) ? CONVERSIONS[name] : undefined;
  let classed: { readonly class: ConversionOperand; readonly items: readonly Item[] } = {
    class: "base",
    items: [],
  };
  const node = nodeOf(answers, index, operand);
  const domain = conversion?.takes === "value" ? domainOf(answers, node) : null;
  if (conversion?.takes === "value")
    if (lazyDefaultArgument(call) !== null) {
      if (domain !== null && defaultProved(answers, index, call, name))
        classed = { class: "defaulted", items: [] };
    } else if (domain === null) {
      // (open kinds, as of a parameter without a type or of text a test let in: text among them may not convert,
      // whatever the others are; beside a possible `null` the base's rules decide)
      const kinds = (answers.at(node)?.items ?? []).map((item) => item.tag);
      answers.messageWork(kinds.length);
      if (failsOnText(name) && kinds.includes("string") && !kinds.includes("null"))
        classed = { class: "unsure", items: [] };
    } else {
      answers.messageWork(domain.size);
      const converting = [...domain.keys()].filter((kind) =>
        valueConversionTakesKind(conversion, kind),
      );
      // (a plan that rests on a kind that may convert only where a run is proved to bring one: a kind that never reaches
      // the read decides nothing, round 2 on #4943)
      if (converting.length === 0)
        classed = { class: "fails", items: failing(answers, node, domain) };
      else if (
        converting.length === domain.size ||
        converting.some((kind) => supported(answers, domain.get(kind)!))
      )
        classed = {
          class:
            domain.has("null") ||
            (converting.length === domain.size && !(domain.has("string") && failsOnText(name)))
              ? "converts"
              : "unsure",
          items: [],
        };
    }
  known.set(operand, classed);
  return classed;
}

/**
 * Whether the `default:` of `call`, a conversion named `name`, is proved of its row's kinds (decision 55284 on #4943,
 * option a): its kinds closed and each one the row takes, so that a default that may be outside data, whose `null` #3791
 * leaves open, admits no value; a numeric row's, by the type it writes (`writtenDefault`). A conversion without a default
 * row takes any default.
 */
export function defaultProved(
  answers: Answers,
  index: SliceIndex,
  call: CallExpression,
  name: string,
): boolean {
  const fallback = lazyDefaultArgument(call)?.argument.value;
  if (fallback === undefined) return false;
  const takes = operandRules(call.kind)?.[`${name}.default`]?.takes;
  if (takes === undefined) return true;
  if (name === "toInteger" || name === "toNumber") {
    const written = writtenDefault(answers, index, fallback);
    return written !== null && takes.includes(written);
  }
  const domain = domainOf(answers, nodeOf(answers, index, fallback));
  if (domain === null) return false;
  answers.messageWork(domain.size);
  return [...domain.keys()].every((kind) => takes.includes(kind));
}

/**
 * The type a numeric default writes, which its items cannot tell (they say `integer` of every whole value; decision
 * 61009 on #5088): a number literal's, with its sign and parentheses; a whole variable's or parameter's written
 * `integer` or `number`; a call's written result of either. `null` for any other default, which keeps the base (#5124).
 */
function writtenDefault(
  answers: Answers,
  index: SliceIndex,
  fallback: Expression,
): "integer" | "number" | null {
  let value = unwrap(fallback);
  let signed = false;
  while (value.kind === "unaryExpression" && value.operator !== "not") {
    signed = true;
    value = unwrap(value.operand);
  }
  if (value.kind === "numberLiteral") return value.numericType;
  if (signed) return null;
  let admitted: AdmittedType | undefined;
  if (value.kind === "identifier") {
    const place = answers.at(nodeOf(answers, index, value))?.place;
    const own =
      place === null || place === undefined || place.path.length > 0
        ? undefined
        : answers.program().ownPlaces[place.id]?.kind;
    if (own?.kind === "binding" || own?.kind === "parameter")
      admitted = answers.admittedType(place!.id);
  } else if (value.kind === "callExpression") {
    const id = answers.placeAt(nodeOf(answers, index, value));
    const result = id === null ? undefined : answers.program().callSites.get(id)?.knownResult();
    if (result !== undefined) admitted = answers.admittedType(result);
  }
  const kind = admitted?.by === "written" && admitted.kinds.length === 1 ? admitted.kinds[0] : null;
  return kind === "integer" || kind === "number" ? kind : null;
}

/** The items of a failing value's kinds for its message: the occurrence's where it has them. */
function failing(answers: Answers, node: FlowNode, domain: Domain): readonly Item[] {
  const items = answers.at(node)?.items ?? [];
  answers.messageWork(items.length + domain.size);
  return [...domain.keys()].map(
    (kind) => items.find((item) => item.tag === kind) ?? makeItem(kind),
  );
}

/** Whether `support` holds, the route query asked once per read and kind. */
function supported(answers: Answers, support: Support): boolean {
  if (typeof support === "boolean") return support;
  const known = WITNESSES.get(answers) ?? new Map<string, boolean>();
  WITNESSES.set(answers, known);
  const key = `${support.node.id}:${support.tag}`;
  let found = known.get(key);
  if (found === undefined) known.set(key, (found = answers.routeBrings(support.node, support.tag)));
  return found;
}

/**
 * The domain of the value at `start`, composed through `otherwise` and the exact store a read takes (report 55345's
 * clause 3), each node's once per answers, by a stack of its own (a chain of copies or fallbacks grows with the source).
 * A part met again while it is still composed reads as open.
 */
function domainOf(answers: Answers, start: FlowNode): Domain | null {
  const memo = DOMAINS.get(answers) ?? new Map<FlowNode, Domain | null>();
  DOMAINS.set(answers, memo);
  const parts = new Map<FlowNode, readonly FlowNode[]>();
  const stack = [start];
  while (stack.length > 0) {
    const node = stack[stack.length - 1]!;
    if (memo.has(node)) {
      stack.pop();
      continue;
    }
    let needs = parts.get(node);
    if (needs === undefined) {
      parts.set(node, (needs = partsOf(answers, node)));
      const waiting = needs.filter((part) => !memo.has(part) && !parts.has(part));
      if (waiting.length > 0) {
        stack.push(...waiting);
        continue;
      }
    }
    answers.messageWork(needs.length + 1);
    memo.set(node, composed(answers, node, needs, memo));
    stack.pop();
  }
  return memo.get(start) ?? null;
}

/** The nodes a node's domain is composed of: an `otherwise`'s two sides, or a read's exact store (none: its own items). */
function partsOf(answers: Answers, node: FlowNode): readonly FlowNode[] {
  const expression = node.expression === undefined ? undefined : unwrap(node.expression);
  if (expression?.kind === "binaryExpression" && expression.operator === "otherwise") {
    const left = expressionNode(answers, node.file, expression.left);
    const right = expressionNode(answers, node.file, expression.right);
    return left === null || right === null ? [] : [left, right];
  }
  const store = answers.exactStore(node);
  return store === null ? [] : [store];
}

function expressionNode(answers: Answers, file: number, expression: Expression): FlowNode | null {
  const inner = unwrap(expression);
  return (
    answers.graph.expressionAt({
      file,
      start: inner.span.start.offset,
      end: inner.span.end.offset,
    }) ?? null
  );
}

/**
 * A node's domain from its parts' (`partsOf`), one not known yet open. A read whose exact store's value may be outside
 * data takes the kinds of its own items, each one a run may bring, where they close its domain (`readDomain`): that
 * store's check let in only the written type's kinds (V30 §13).
 */
function composed(
  answers: Answers,
  node: FlowNode,
  parts: readonly FlowNode[],
  memo: ReadonlyMap<FlowNode, Domain | null>,
): Domain | null {
  const domains = parts.map((part) => memo.get(part) ?? null);
  if (parts.length === 2) return otherwiseDomain(domains[0]!, domains[1]!);
  const stored = parts.length === 1 ? domains[0]! : null;
  // (a read that takes one exact store's value reads that value, cut to the proof that holds at the read)
  if (stored !== null) return proved(answers, node, new Map(stored));
  const outside = parts.length === 1 ? (answers.at(parts[0]!)?.items ?? []) : [];
  answers.messageWork(outside.length);
  return readDomain(
    answers,
    node,
    outside.some((item) => item.tag === "unknown"),
  );
}

/**
 * An `otherwise`'s domain (V30 §18): its left side's kinds but `null`, and where its left side may be `null` its right
 * side's, each brought only where that `null` is too; open where a side that may run is open.
 */
function otherwiseDomain(left: Domain | null, right: Domain | null): Domain | null {
  if (left === null) return null;
  const nil = left.get("null");
  if (nil === undefined) return left;
  if (right === null) return null;
  const kinds = new Map<ValueKind, Support>();
  for (const [kind, support] of left) if (kind !== "null") kinds.set(kind, support);
  for (const [kind, support] of right) kinds.set(kind, either(kinds.get(kind), both(support, nil)));
  return single(kinds);
}

/** Where a run brings either: `true` where one is, else the first that is not `false`. */
function either(a: Support | undefined, b: Support): Support {
  return a === undefined || a === false || b === true ? b : a;
}

/** Where a run brings both: one route query at most, else none proved. */
function both(a: Support, b: Support): Support {
  if (a === true) return b;
  if (b === true) return a;
  return false;
}

/**
 * A read's domain: a direct call's written result where it holds each item, every kind then brought; else its items'
 * kinds where each is closed; else the written type of the place read where it holds each item; else open. It is cut to
 * the proof that holds there. A kind of a whole read of a binding is brought where `brought` says, else where the route
 * query finds a route.
 */
function readDomain(answers: Answers, node: FlowNode, brought: boolean): Domain | null {
  const answer = answers.at(node);
  const all = answer?.items ?? [];
  answers.messageWork(all.length + 1);
  const items = all.filter((item) => item.tag !== "empty");
  if (items.length === 0 || items.some((item) => item.tag === "unknown")) return null;
  const result = writtenResult(answers, node, items);
  const bound =
    result ?? (items.every(closed) ? kindsOf(items) : null) ?? writtenPlace(answers, node, items);
  if (bound === null) return null;
  const place = answer?.place;
  const asked = place !== null && place !== undefined && place.path.length === 0;
  const kinds = new Map<ValueKind, Support>();
  for (const kind of bound)
    kinds.set(kind, result !== null || brought || (asked ? { node, tag: kind } : false));
  return proved(answers, node, kinds);
}

/** `kinds` cut to those the proof query allows at the read (report 55345's clause 2): open where none is left. */
function proved(answers: Answers, node: FlowNode, kinds: Map<ValueKind, Support>): Domain | null {
  const allowed = answers.provedAllowed(node);
  if (allowed !== null)
    for (const kind of kinds.keys()) if ((tagBits(kind) & allowed) === 0) kinds.delete(kind);
  return kinds.size === 0 ? null : single(kinds);
}

/** A domain of one kind brings it wherever the value is evaluated. */
function single(kinds: Map<ValueKind, Support>): Domain {
  if (kinds.size === 1) for (const kind of kinds.keys()) kinds.set(kind, true);
  return kinds;
}

/**
 * The kinds of the written result of the function `node` calls directly, where they hold each item (report 55186's
 * clause 3), else `null`.
 */
function writtenResult(
  answers: Answers,
  node: FlowNode,
  items: readonly Item[],
): readonly ValueKind[] | null {
  const id = answers.placeAt(node);
  const result = id === null ? undefined : answers.program().callSites.get(id)?.knownResult();
  if (result === undefined) return null;
  const admitted = answers.admittedType(result);
  return admitted.by === "written" ? holding(answers, admitted.kinds, items) : null;
}

/**
 * The kinds of the written type of the place a read reads, or of a written type its copy inherits, where they hold each
 * item and each item's mark is one such a type answers for (a guard's, a failed test's, an untyped parameter's), else
 * `null`: external data keeps the base's rules (report 55345's clause 2).
 */
function writtenPlace(
  answers: Answers,
  node: FlowNode,
  items: readonly Item[],
): readonly ValueKind[] | null {
  const place = answers.at(node)?.place;
  if (
    place === null ||
    place === undefined ||
    items.some(
      (item) =>
        item.fan !== undefined ||
        item.extOnly === true ||
        (item.fromExternal === true && item.proved !== true),
    )
  )
    return null;
  const admitted = answers.admittedType(place.id, place.path);
  return admitted.by === "written" || (admitted.by === "decided" && admitted.inherited)
    ? holding(answers, admitted.kinds, items)
    : null;
}

/** `kinds`, where closed and holding each item's kind, else `null`. */
function holding(
  answers: Answers,
  kinds: readonly ItemTag[],
  items: readonly Item[],
): readonly ValueKind[] | null {
  answers.messageWork(kinds.length + items.length);
  const found: ValueKind[] = [];
  let bits = 0;
  for (const kind of kinds) {
    if (kind === "unknown" || kind === "empty") return null;
    found.push(kind);
    bits |= tagBits(kind);
  }
  return found.length > 0 && items.every((item) => (tagBits(item.tag) & ~bits) === 0)
    ? found
    : null;
}

/** The value kinds of `items`, none of which is `unknown` or `empty`. */
function kindsOf(items: readonly Item[]): readonly ValueKind[] {
  const kinds: ValueKind[] = [];
  for (const { tag } of items) if (tag !== "unknown" && tag !== "empty") kinds.push(tag);
  return kinds;
}

/** An item whose kind it proves: a kind a test proved at the read, or one without a mark that proves none. */
function closed(item: Item): boolean {
  return (
    item.proved === true ||
    !(
      item.guarded === true ||
      item.tested === true ||
      item.extOnly === true ||
      item.fan !== undefined ||
      item.untypedParameter === true ||
      item.fromExternal === true
    )
  );
}
