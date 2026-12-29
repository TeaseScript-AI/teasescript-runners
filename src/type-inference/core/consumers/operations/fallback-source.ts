import type { DictEntry, Expression } from "../../../../ast.js";
import type { PlaceId, SourceSite, TypeTerm } from "../../../graph.js";
import type { Consumers } from "../../consumers.js";
import { writtenOf } from "../../contract.js";
import type { ValueConstraint } from "../../program.js";
import { keyDeclaration } from "../../storage/key-index.js";
import { below, removedTerm } from "../names.js";

// Where the requirement of an `otherwise`'s fallback or a list or dict `get`'s default comes from (V30 §18, ADR 0021
// rule 7, #3790): the written type of the value it stands in for, or that value inferred.

/** A fallback's source: a written term or an inferred value, with the read forms its resolution took, operand first. */
export type FallbackSource =
  | { readonly kind: "written"; readonly term: TypeTerm; readonly forms: readonly ReadForm[] }
  | { readonly kind: "inferred"; readonly forms: readonly ReadForm[] };

/**
 * The read forms the resolution takes, in the order it tries them at each operand: authored parentheses, an identity
 * call the view reads as its argument (r4-452), a typed call's result, a `get`'s result, a removal's result, a
 * projection (a property, an index, a selection), a literal-key `load`, a binding or parameter, and any other value.
 */
export const READ_FORMS = [
  "parentheses",
  "identity",
  "result",
  "get",
  "removal",
  "projection",
  "load",
  "binding",
  "other",
] as const;
export type ReadForm = (typeof READ_FORMS)[number];

/**
 * What each expression kind is as a `load`'s default (`literalDefault`, r4-484, #5412): a scalar literal, a collection
 * literal whose parts are walked, parentheses (authored ones unwrapped, an identity view's inferred, r4-452), or
 * inferred. Every kind is named, so a new one is a type error until it is placed.
 */
export const LOAD_DEFAULT_FORMS: {
  readonly [K in Expression["kind"]]: "scalar" | "collection" | "parentheses" | "inferred";
} = {
  booleanLiteral: "scalar",
  nullLiteral: "scalar",
  numberLiteral: "scalar",
  stringLiteral: "scalar",
  listLiteral: "collection",
  setLiteral: "collection",
  dictLiteral: "collection",
  parenthesizedExpression: "parentheses",
  identifier: "inferred",
  durationLiteral: "inferred",
  unitExpression: "inferred",
  angleExpression: "inferred",
  regexLiteral: "inferred",
  objectLiteral: "inferred",
  propertyAccessExpression: "inferred",
  indexExpression: "inferred",
  callExpression: "inferred",
  unaryExpression: "inferred",
  binaryExpression: "inferred",
  rangeExpression: "inferred",
  interactionExpression: "inferred",
  sayExpression: "inferred",
  showButtonExpression: "inferred",
  showPopupExpression: "inferred",
  timerExpression: "inferred",
  playMediaExpression: "inferred",
  showCameraExpression: "inferred",
  showPermanentButtonExpression: "inferred",
  loadExpression: "inferred",
  importTextExpression: "inferred",
  tagQueryExpression: "inferred",
  typeTestExpression: "inferred",
};

/** Each walk's `literalDefault` answers by default expression, kept as long as the walk. */
const literalDefaults = new WeakMap<Consumers, Map<Expression, boolean>>();

/**
 * The source of `c`'s requirement, from its operand's syntax and graph place together (an `otherwise`'s left, a `get`'s
 * receiver one element below); inferred at an identity call, a call without a written result, an unwritten binding
 * (a copy too) and any other value. A read whose syntax lacks the form its graph steps through is recorded for the
 * route to refuse by name (`Consumers.fallbackRefusals`).
 */
export function fallbackSource(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "fallback" | "get" }>,
  owner: Expression | null,
  file: number,
): FallbackSource {
  const operand =
    owner === null
      ? null
      : c.kind === "fallback"
        ? owner.kind === "binaryExpression"
          ? owner.left
          : null
        : owner.kind === "callExpression" && owner.callee.kind === "propertyAccessExpression"
          ? owner.callee.object
          : null;
  const unfollowed = (expression: Expression | null): FallbackSource => {
    const site: SourceSite =
      expression === null
        ? c.site
        : { file, start: expression.span.start.offset, end: expression.span.end.offset };
    walk.fallbackRefusals.set(`${site.file}:${site.start}:${site.end}`, {
      site,
      what: "a fallback's read the requirement cannot follow",
    });
    return { kind: "inferred", forms: [] };
  };
  if (operand === null) return unfollowed(owner);
  const source = writtenSource(
    walk,
    operand,
    c.kind === "fallback" ? c.left : c.receiver,
    unfollowed,
  );
  if (source.kind === "inferred" || c.kind === "fallback") return source;
  const element = below(source.term, "element");
  return element === null
    ? { kind: "inferred", forms: source.forms }
    : { ...source, term: element };
}

/** The form each read takes (`READ_FORMS`): the resolution's one dispatch, which `writtenSource` follows. */
function readForm(walk: Consumers, expression: Expression, value: PlaceId): ReadForm {
  const { program } = walk.pass;
  if (expression.kind === "parenthesizedExpression")
    return program.identity.sourceOf(expression).kind === "callExpression"
      ? "identity"
      : "parentheses";
  if (walk.resultOfCall.has(value)) return "result";
  if (walk.getOf.has(value)) return "get";
  if (walk.removedOf.has(value)) return "removal";
  if (program.projOf.has(value)) return "projection";
  if (program.opOf.get(value)?.kind === "load") return "load";
  if (program.occurrenceOf.has(value)) return "binding";
  return "other";
}

function writtenSource(
  walk: Consumers,
  operand: Expression,
  place: PlaceId,
  unfollowed: (expression: Expression) => FallbackSource,
): FallbackSource {
  const { program } = walk.pass;
  // (each edge's step, nearest the operand last, applied to the root's term once the walk ends)
  const steps: ((term: TypeTerm | null) => TypeTerm | null)[] = [];
  const forms: ReadForm[] = [];
  let root: TypeTerm | null;
  for (let expression = operand, value = place; ;) {
    program.work.charge("checks");
    const form = readForm(walk, expression, value);
    forms.push(form);
    if (form === "identity" || form === "other") return { kind: "inferred", forms };
    if (form === "parentheses" && expression.kind === "parenthesizedExpression") {
      expression = expression.expression;
      continue;
    }
    if (form === "result") {
      root = writtenOf(program.place(walk.resultOfCall.get(value)!).kind);
      break;
    }
    if (form === "get" || form === "removal") {
      if (
        expression.kind !== "callExpression" ||
        expression.callee.kind !== "propertyAccessExpression"
      )
        return unfollowed(expression);
      const callee = expression.callee;
      if (form === "get") {
        steps.push((term) => below(term, "element"));
        value = walk.getOf.get(value)!;
      } else {
        const removal = walk.removedOf.get(value)!;
        steps.push((term) => removedTerm(term, removal.always));
        value = removal.receiver;
      }
      expression = callee.object;
      continue;
    }
    if (form === "projection") {
      if (expression.kind !== "propertyAccessExpression" && expression.kind !== "indexExpression")
        return unfollowed(expression);
      const projection = program.projOf.get(value)!;
      const step = projection.step.op === "iteration" ? "element" : projection.step.key;
      steps.push((term) => below(term, step));
      value = projection.owner;
      expression = expression.object;
      continue;
    }
    if (form === "load") {
      if (expression.kind !== "loadExpression") return unfollowed(expression);
      const load = program.opOf.get(value);
      if (load?.kind !== "load") return unfollowed(expression);
      // (a literal key, and a literal default or none, inside authored parentheses too: the key's declaration fixes
      // what the load gives, r4-484, #5412)
      if (authored(walk, expression.key).kind !== "stringLiteral")
        return { kind: "inferred", forms };
      root = load.receiver ?? keyDeclaration(program, load);
      if (root === null) return { kind: "inferred", forms };
      if (expression.defaultValue !== null && !literalDefault(walk, expression.defaultValue))
        return { kind: "inferred", forms };
      break;
    }
    root = writtenOf(program.place(program.occurrenceOf.get(value)!).kind);
    break;
  }
  let term = root;
  for (let index = steps.length - 1; index >= 0 && term !== null; index -= 1)
    term = steps[index]!(term);
  return term === null ? { kind: "inferred", forms } : { kind: "written", term, forms };
}

/**
 * Whether a `load`'s default is a literal its key's declaration may stand for (`LOAD_DEFAULT_FORMS`): a scalar literal,
 * or a list, set or dict literal whose elements or entry values are such literals, at any depth; the load's own default
 * check holds it against the declaration. A dict's keys type no value and are not read. Each part charges as visited.
 */
function literalDefault(walk: Consumers, expression: Expression): boolean {
  const { program } = walk.pass;
  program.work.charge("checks");
  let known = literalDefaults.get(walk);
  if (known === undefined) literalDefaults.set(walk, (known = new Map()));
  const answer = known.get(expression);
  if (answer !== undefined) return answer;
  const levels: { readonly parts: readonly (Expression | DictEntry)[]; next: number }[] = [
    { parts: [expression], next: 0 },
  ];
  let literal = true;
  while (literal && levels.length > 0) {
    program.work.charge("checks");
    const level = levels[levels.length - 1]!;
    const part = level.parts[level.next];
    if (part === undefined) {
      levels.pop();
      continue;
    }
    level.next += 1;
    const at = authored(walk, part.kind === "dictEntry" ? part.value : part);
    const form = LOAD_DEFAULT_FORMS[at.kind];
    if (form === "collection")
      levels.push({
        parts: at.kind === "dictLiteral" ? at.entries : "elements" in at ? at.elements : [],
        next: 0,
      });
    else literal = form === "scalar";
  }
  known.set(expression, literal);
  return literal;
}

/** `expression` inside its authored parentheses; a view's parentheses that stand for an identity call stay (r4-452). */
function authored(walk: Consumers, expression: Expression): Expression {
  const { program } = walk.pass;
  let at = expression;
  while (
    at.kind === "parenthesizedExpression" &&
    program.identity.sourceOf(at).kind !== "callExpression"
  ) {
    program.work.charge("checks");
    at = at.expression;
  }
  return at;
}
