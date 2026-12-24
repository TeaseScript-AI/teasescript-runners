import type {
  BinaryExpression,
  CollectionType,
  Expression,
  SwitchCase,
  TypeAnnotation,
  TypeTestExpression,
  UnaryExpression,
} from "../../../ast.js";
import { expressionChildren } from "../../../expression-children.js";
import { dictMethod } from "../../../dict-operations.js";
import { listMethod } from "../../../list-methods.js";
import { caseLiteral } from "../../../switch-cases.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { PlaceId } from "../../graph.js";
import { conditionShape } from "../../narrowing-shapes.js";
import { joinParts, keepText, keptArray, keptParts, type WorkLedger } from "../budget.js";
import { keyBelow, keyOf, type Key } from "../definitions.js";
import type { Callable, FlowNode } from "../flow-graph.js";
import {
  mergeItems,
  provedItem,
  REASON,
  type Item,
  type ItemScope,
  type ItemTag,
  type Spelling,
} from "../items.js";
import { memberName, selectsElement } from "../method-categories.js";
import { placeAt, propertyName, propertyStep, siteKey } from "../program.js";
import type { AnalysisInput } from "../region/input.js";
import {
  copied,
  each,
  every,
  flatMapped,
  holds,
  mapped,
  passing,
  some,
  sorted,
  steps,
} from "../charged-iteration.js";
import { repeatedCollections } from "../written.js";
import { StatementTree } from "./statement-tree.js";
import { Laminar } from "./laminar.js";

/*
 * The narrowing definitions: a test defines its path at a branch entry (an arm, a `while` body or its way out past a
 * false condition, a `switch` case, the way past an arm that always leaves) or in a right-operand region (`and`, `or`)
 * with the kinds it leaves. A read finds the nearest by a binary search, never by scanning sibling paths; a collection
 * key's mutating calls are one sorted list. "Guarded" is `GuardIndex`'s mark alone. All is built once from the program.
 */

/** A step of a stable path: a property, a fixed index or key, or an index or key held in a plain variable. */
export type PathStep =
  /** A property's read by its author's name; `selects` where its step is a selection (`ResolvedStep`). */
  | { readonly kind: "property"; readonly name: string; readonly selects: boolean }
  | { readonly kind: "fixed"; readonly text: string }
  | { readonly kind: "variable"; readonly place: PlaceId }
  /** An element read by a computed index or `.random`: no test's path holds one; a read's trailing ones find scopes. */
  | { readonly kind: "element" };

/** A path below a binding, as the source writes it. */
export interface StablePath {
  readonly root: PlaceId;
  readonly steps: readonly PathStep[];
}

/**
 * A step's text in a refined location: `.n`, `[number:0]`, `[string:key]`, `[@12]` (an index variable's place), `[*]`.
 * A key's `\` and `]` are escaped, so its label ends at its first bare `]` and no key text spells another path (#1244).
 */
function stepLabel(step: PathStep, work: WorkLedger): string {
  work.charge("eventSteps");
  switch (step.kind) {
    case "property":
      return `.${step.name}`;
    case "fixed":
      return `[${step.text.replace(/[\\\]]/g, "\\$&")}]`;
    case "variable":
      return `[@${step.place}]`;
    case "element":
      return "[*]";
  }
}

/** Whether a step reads an element of a collection: an index, a key, or a selection (`first`, `last`, `random`). */
export function readsElement(step: PathStep, work: WorkLedger): boolean {
  work.charge("eventSteps");
  return step.kind !== "property" || step.selects;
}

/** An expression without the parentheses around it, each one walked charged (they nest as deep as written). */
export function peel(expression: Expression, work: WorkLedger): Expression {
  work.charge("eventSteps");
  let current = expression;
  for (const _ of steps(work, "eventSteps", () => current.kind === "parenthesizedExpression"))
    if (current.kind === "parenthesizedExpression") current = current.expression;
  return current;
}

/**
 * A condition's shape (`conditionShape`), the parentheses it walks charged: around the condition, and around a
 * comparison's operands, which it walks to find the `null` literal.
 */
export function shapeOf(
  expression: Expression,
  work: WorkLedger,
): ReturnType<typeof conditionShape> {
  work.charge("eventSteps");
  const node = peel(expression, work);
  if (node.kind === "binaryExpression" && (node.operator === "==" || node.operator === "!=")) {
    peel(node.left, work);
    peel(node.right, work);
  }
  return conditionShape(node);
}

/**
 * A literal index's or case's kind and key (`caseLiteral`), the parentheses and sign it walks charged, and the
 * literal's text it reads and makes charged as a kept text is.
 */
export function literalOf(
  expression: Expression,
  work: WorkLedger,
): ReturnType<typeof caseLiteral> {
  work.charge("eventSteps");
  const node = peel(expression, work);
  if (node.kind === "unaryExpression" && (node.operator === "-" || node.operator === "+"))
    peel(node.operand, work);
  if (node.kind === "stringLiteral") work.charge("indexSteps", node.parts.length);
  const literal = caseLiteral(node);
  if (literal !== undefined) keepText(work, literal.key.length);
  return literal;
}

/**
 * An expression's operands (`expressionChildren`), the parts it walks and gives none for charged as well: a string's
 * texts, a tag query's tags and operators.
 */
function childrenOf(expression: Expression, work: WorkLedger): readonly Expression[] {
  work.charge("indexSteps");
  if (expression.kind === "stringLiteral") work.charge("indexSteps", expression.parts.length);
  else if (expression.kind === "tagQueryExpression")
    work.charge("indexSteps", expression.steps.length);
  return expressionChildren(expression);
}

/** The contract key a path's read asks (every index, key and selection is `element`), a step charged per step. */
export function pathKey(path: StablePath, work: WorkLedger): Key {
  work.charge("eventSteps");
  let index = 0;
  const made: string[] = [];
  for (const _ of steps(work, "eventSteps", () => index < path.steps.length)) {
    const step = path.steps[index]!;
    made.push(
      step.kind === "property" && !readsElement(step, work) ? propertyStep(step.name) : "element",
    );
    index += 1;
  }
  return keyOf(path.root, made);
}

/**
 * #4440: for each property step a path names as a selection (`first`, `last`, `random`), the key of a store to that
 * step as an object's own property (`targetRoot`'s stored place keeps the name), whose keys below cover the stores
 * under it: `pathKey` keys the step as an element, so no event of the path's key is such a store.
 */
export function selectionStoreKeys(path: StablePath, work: WorkLedger): readonly Key[] {
  work.charge("eventSteps");
  const made: string[] = [];
  const keys: Key[] = [];
  let index = 0;
  for (const _ of steps(work, "eventSteps", () => index < path.steps.length)) {
    const step = path.steps[index]!;
    const element = step.kind !== "property" || readsElement(step, work);
    if (step.kind === "property" && element) {
      const stored = copied(work, "eventSteps", made);
      stored.push(step.name);
      const key = keyOf(path.root, stored);
      keepText(work, key.length);
      keys.push(key);
    }
    made.push(element ? "element" : propertyStep(step.name));
    index += 1;
  }
  return keys;
}

/**
 * An expression's stable path: a binding, or an own field of the one speaker its receiver may be, then properties, fixed
 * indexes or keys, and ones in plain variables; with `trailing`, element reads (a computed index, `.random`) where each
 * later step reads an element (`rows[i + 1][0]`), for an element scope (#1245). Else `null` (a call, a literal, a
 * speaker, a computed index's path). An assignment target's `root` is unread.
 */
export function stablePath(
  program: AnalysisInput,
  file: number,
  expression: Expression,
  trailing = false,
  root: PlaceId | null = null,
): StablePath | null {
  program.work.charge("eventSteps");
  const outermost: PathStep[] = [];
  let trailingOnly = true;
  const work = program.work;
  let current = peel(expression, work);
  let field: PlaceId | null = null;
  for (const _ of steps(work, "eventSteps", () => current.kind !== "identifier")) {
    if (current.kind === "propertyAccessExpression") {
      // (the own fields of speakers the access reaches)
      const fields =
        program.reachedFields.size === 0
          ? undefined
          : program.reachedFields.get(
              siteKey({ file, start: current.span.start.offset, end: current.span.end.offset }),
            );
      if (fields !== undefined) {
        if (root === null && fields.length !== 1) return null;
        field = root ?? fields[0]!;
        break;
      }
      const step = program.accessStep(current);
      if (step.draws) {
        if (!trailing || !trailingOnly) return null;
        outermost.push({ kind: "element" });
      } else {
        const selects = step.op === "selection";
        outermost.push({ kind: "property", name: propertyName(step.stored), selects });
        if (!selects) trailingOnly = false;
      }
      current = peel(current.object, work);
      continue;
    }
    if (current.kind !== "indexExpression") return null;
    const index = peel(current.index, work);
    const fixed = literalOf(index, work)?.key;
    const variable = index.kind === "identifier" ? bindingOf(program, file, index) : null;
    if (fixed !== undefined && (fixed.startsWith("number:") || fixed.startsWith("string:")))
      outermost.push({ kind: "fixed", text: fixed });
    else if (variable !== null) outermost.push({ kind: "variable", place: variable });
    else if (trailing && trailingOnly) outermost.push({ kind: "element" });
    else return null;
    current = peel(current.object, work);
  }
  const binding = field ?? root ?? bindingOf(program, file, current);
  if (binding === null) return null;
  let index = outermost.length;
  const ordered: PathStep[] = [];
  for (const _ of steps(work, "eventSteps", () => index > 0)) {
    index -= 1;
    ordered.push(outermost[index]!);
  }
  return { root: binding, steps: ordered };
}

/** The binding an identifier reads: a `let`, `global`, loop variable or parameter. */
function bindingOf(program: AnalysisInput, file: number, identifier: Expression): PlaceId | null {
  program.work.charge("eventSteps");
  const occurrence = placeAt(program, file, identifier.span);
  const binding = occurrence === undefined ? undefined : program.occurrenceOf.get(occurrence);
  const kind = binding === undefined ? undefined : program.ownPlaces[binding]?.kind.kind;
  return kind === "binding" || kind === "parameter" ? binding! : null;
}

/**
 * What a narrowing leaves: `non-null` (`!= null`, `is not null`, a `default` or later case after `case null`),
 * `null` (`== null`, `is null`, `case null`), `is` a type (each item replaced by its overlap with the type's kinds, less
 * those wholly within `except`: a case after cases that took them), or `is-not` a type (only items wholly within its
 * kinds removed).
 */
export type NarrowingForm =
  | { readonly kind: "non-null" }
  | { readonly kind: "null" }
  | {
      readonly kind: "is";
      readonly kinds: readonly ValueKind[];
      readonly except?: readonly ValueKind[];
      /** A type test's type as written (`TestedType.test`), whose spelling the kinds it narrows to carry (#1398). */
      readonly test?: TypeAnnotation;
    }
  | { readonly kind: "is-not"; readonly kinds: readonly ValueKind[] };

const NON_NULL: NarrowingForm = { kind: "non-null" };

const ONLY_NULL: NarrowingForm = { kind: "null" };

/** Whether an item of kind `tag` lies wholly within `kinds` (an integer is a number), each kind compared charged. */
function within(tag: ItemTag, kinds: readonly ValueKind[], work: WorkLedger): boolean {
  work.charge("mergeItems");
  return some(
    work,
    "mergeItems",
    kinds,
    (kind) => kind === tag || (tag === "integer" && kind === "number"),
  );
}

/**
 * The kind an item of kind `tag` keeps under a positive test of `kind`, or `null` when they are disjoint or the kept
 * kind lies wholly within `except`.
 */
function overlap(
  tag: ItemTag,
  kind: ValueKind,
  except: readonly ValueKind[] | undefined,
  work: WorkLedger,
): ItemTag | null {
  work.charge("mergeItems");
  // (a whole number passes `is integer`; an integer is a number)
  const kept =
    tag === "unknown" || tag === kind
      ? kind
      : (tag === "number" && kind === "integer") || (tag === "integer" && kind === "number")
        ? "integer"
        : null;
  return kept === null || except === undefined || !within(kept, except, work) ? kept : null;
}

/**
 * G's value: the items filtered by the form, with `is T`'s `spelling` (#1398). Emptiness is untouched; after a
 * positive test, `!= null` or `is not null`, one kind left without `unknown` is definite; after `is not T` certainties
 * stay. `is T` keeps the program's own kinds (`ownItem`, #2727), proved (#3844); a null test leaves the marks. An
 * empty result is the unreachable branch's value.
 */
export function narrowedItems(
  form: NarrowingForm,
  items: readonly Item[],
  scope: ItemScope,
  spelling: Spelling | undefined,
): Item[] {
  scope.work.charge("mergeItems");
  const work = scope.work;
  const kept: Item[] = [];
  for (const item of each(work, "mergeItems", items)) {
    if (item.tag === "empty") {
      kept.push(item);
      continue;
    }
    // (an unknown a stop left, `budget`, that the test proves of a kind is known by the test itself: the stop's reason
    // and word go; any other keeps its own, host data its external origin)
    const proof =
      item.tag === "unknown" && (item.reasons & REASON.budget) !== 0
        ? { reasons: item.reasons & ~REASON.budget, context: null }
        : {};
    // (external data the test proves of a kind still owes its ingress's boundary, #1073)
    const external =
      item.tag === "unknown" && (item.reasons & REASON.external) !== 0
        ? { fromExternal: true as const }
        : {};
    switch (form.kind) {
      case "non-null":
        if (item.tag !== "null") kept.push(item);
        break;
      case "null":
        if (item.tag === "null" || item.tag === "unknown")
          kept.push({ ...item, ...proof, ...external, tag: "null" });
        break;
      case "is":
        for (const kind of each(work, "mergeItems", form.kinds)) {
          const tag = overlap(item.tag, kind, form.except, work);
          if (tag !== null)
            kept.push(
              tag === item.tag
                ? provedItem(item)
                : {
                    ...provedItem(item),
                    ...proof,
                    ...external,
                    tag,
                    ...(spelling === undefined ? {} : { spelling }),
                  },
            );
        }
        break;
      case "is-not":
        if (item.tag === "unknown" || !within(item.tag, form.kinds, work)) kept.push(item);
        break;
    }
  }
  const merged = mergeItems(kept, scope);
  if (form.kind === "is-not") return merged;
  const left = passing(work, "mergeItems", merged, (item) => item.tag !== "empty");
  if (left.length !== 1 || left[0]!.tag === "unknown" || left[0]!.cert === "def") return merged;
  return mapped(work, "mergeItems", merged, (item) =>
    item === left[0] ? { ...item, cert: "def" } : item,
  );
}

/** Whether a narrowing of this form removes items of kind `tag`: a comparison per kind of a type test, charged. */
export function removes(form: NarrowingForm, tag: ItemTag, work: WorkLedger): boolean {
  work.charge("eventSteps");
  switch (form.kind) {
    case "non-null":
      return tag === "null";
    case "null":
      return tag !== "null";
    case "is":
      return every(
        work,
        "eventSteps",
        form.kinds,
        (kind) => overlap(tag, kind, form.except, work) === null,
      );
    case "is-not":
      return within(tag, form.kinds, work);
  }
}

/**
 * A type test's type: its kinds, `integer` not among them beside `number`; the collection kinds it names with an
 * element type (`integer[]`: `list`), which a negative test never removes (only items wholly within the tested type
 * are); and, for a single collection type beside `null` alone, the type its element step names. Walked with an
 * explicit stack: a type nests as deep as it is written.
 */
interface TestedType {
  readonly kinds: readonly ValueKind[];
  /** The type as written, whose written order the kinds it narrows to keep (#1398). */
  readonly test: TypeAnnotation;
  readonly constrained: ReadonlySet<ValueKind>;
  readonly element: TypeAnnotation | null;
}

function testedType(annotation: TypeAnnotation, work: WorkLedger): TestedType {
  work.charge("indexSteps");
  // (each kind once, however often the type names it: a filter's visits are bounded by the value kinds)
  const kinds = new Set<ValueKind>();
  const constrained = new Set<ValueKind>();
  const collections: CollectionType[] = [];
  let others = 0;
  const pending = [annotation];
  for (const _ of steps(work, "indexSteps", () => pending.length > 0)) {
    const type = pending.pop()!;
    switch (type.kind) {
      case "namedType":
        kinds.add(type.name);
        if (type.name !== "null") others += 1;
        break;
      case "listType":
      case "setType":
      case "dictType": {
        const kind = type.kind === "listType" ? "list" : type.kind === "setType" ? "set" : "dict";
        kinds.add(kind);
        constrained.add(kind);
        collections.push(type);
        break;
      }
      case "optionalType":
        kinds.add("null");
        pending.push(type.value);
        break;
      case "unionType":
        for (const member of each(work, "indexSteps", type.members)) pending.push(member);
        break;
    }
  }
  // (`number` passes every whole number, so `integer` beside it makes no integer of a number: V30 §13, #7105)
  if (kinds.has("number")) kinds.delete("integer");
  return {
    kinds: copied(work, "indexSteps", kinds),
    test: annotation,
    constrained,
    element:
      others > 0 || collections.length === 0
        ? null
        : collections.length === 1
          ? collections[0]!.element
          : repeatedElement(annotation, collections, work),
  };
}

/** The element of a test's several `collections` where they write one type (V30 §13), else `null`. */
function repeatedElement(
  annotation: TypeAnnotation,
  collections: readonly CollectionType[],
  work: WorkLedger,
): TypeAnnotation | null {
  work.charge("indexSteps");
  const repeated = repeatedCollections(annotation, work);
  let sole: CollectionType | null = null;
  for (const type of each(work, "indexSteps", collections)) {
    if (repeated.has(type)) continue;
    if (sole !== null) return null;
    sole = type;
  }
  return sole?.element ?? null;
}

/**
 * A test form at a truth position: the tested expression, the test (a null test, or a type test with its type),
 * and the outcome a region takes: `true` where the test holds (`x == null`, `x is T`), `false` where it fails.
 */
interface Fact {
  readonly tested: Expression;
  /** Where the test form ends (its `not`s included): the events of the condition after it are G's. */
  readonly end: number;
  readonly type: TestedType | null;
  readonly holds: boolean;
}

/** The complement arm, an `or`'s right operand, the way past a leave: the opposite outcome. */
function opposite(fact: Fact, work: WorkLedger): Fact {
  work.charge("indexSteps");
  return { ...fact, holds: !fact.holds };
}

/**
 * What a fact's outcome leaves: `null` alone or every item but `null` for a null test; for a type test that holds,
 * each item's overlap with the type, and an element step's test per element type the type names; for one that fails,
 * only the items wholly within the type removed (never a collection kind the type names with an element type).
 */
function formOf(
  fact: Fact,
  work: WorkLedger,
): { readonly form: NarrowingForm; readonly element: TypeAnnotation | null } {
  work.charge("indexSteps");
  const type = fact.type;
  if (type === null) return { form: fact.holds ? ONLY_NULL : NON_NULL, element: null };
  return fact.holds
    ? { form: { kind: "is", kinds: type.kinds, test: type.test }, element: type.element }
    : {
        form: {
          kind: "is-not",
          kinds: passing(work, "indexSteps", type.kinds, (kind) => !type.constrained.has(kind)),
        },
        element: null,
      };
}

/** A positive type test's form, as an element step's is. */
type IsForm = Extract<NarrowingForm, { readonly kind: "is" }>;

/** What a region knows of a path: its form, and the form of each element step below it (`elementForms`). */
interface Outcome {
  readonly form: NarrowingForm;
  readonly elements: Elements;
}

/** Element steps' forms, the outermost first, as a chain whose tail several forms share; `null` for none. */
type Elements = { readonly form: IsForm; readonly below: Elements } | null;

/** The forms of a lone collection type's element steps (`TestedType.element`), the type walked once. */
function elementForms(element: TypeAnnotation | null, work: WorkLedger): Elements {
  work.charge("indexSteps");
  const forms: IsForm[] = [];
  let at = element;
  for (const _ of steps(work, "indexSteps", () => at !== null)) {
    const inner = testedType(at!, work);
    forms.push({ kind: "is", kinds: inner.kinds, test: inner.test });
    at = inner.element;
  }
  return chained(forms, null, work);
}

/** `forms`, the outermost first, chained above `below`. */
function chained(forms: readonly IsForm[], below: Elements, work: WorkLedger): Elements {
  work.charge("indexSteps");
  let chain = below;
  let index = forms.length;
  for (const _ of steps(work, "indexSteps", () => index > 0)) {
    index -= 1;
    chain = { form: forms[index]!, below: chain };
  }
  return chain;
}

/** A fact's outcome (`formOf`) with its element steps' forms. */
function outcomeOf(fact: Fact, work: WorkLedger): Outcome {
  work.charge("indexSteps");
  const { form, element } = formOf(fact, work);
  return { form, elements: elementForms(element, work) };
}

/**
 * A test's forms (`testForm`): the expression it tests, the form its truth proves, and the form its falsity proves;
 * `null` for an expression that is no test.
 */
export function testForms(
  expression: Expression,
  work: WorkLedger,
): {
  readonly tested: Expression;
  readonly holding: NarrowingForm;
  readonly failing: NarrowingForm;
} | null {
  work.charge("indexSteps");
  const fact = testForm(expression, work);
  if (fact === null) return null;
  return {
    tested: fact.tested,
    holding: formOf(fact, work).form,
    failing: formOf({ ...fact, holds: !fact.holds }, work).form,
  };
}

/**
 * A test form: a null test or a type test, or `not` before one (its complement), with the outcome its truth takes;
 * `is null` and `is not null` are the null tests. An ordering, as in `items.length > 0`, is none, though the guard
 * index counts it (`testedOperands`, `indexes/guards.ts`). A chain of `not`s is walked, not recursed.
 */
function testForm(expression: Expression, work: WorkLedger): Fact | null {
  work.charge("indexSteps");
  const end = expression.span.end.offset;
  let shape = shapeOf(expression, work);
  let holds = true;
  for (const _ of steps(work, "indexSteps", () => shape.kind === "not"))
    if (shape.kind === "not") {
      holds = !holds;
      shape = shapeOf(shape.operand, work);
    }
  if (shape.kind === "null")
    return { tested: shape.tested, end, type: null, holds: shape.negated ? !holds : holds };
  if (shape.kind !== "type") return null;
  const type = testedType(shape.node.type, work);
  const outcome = shape.negated ? !holds : holds;
  if (type.kinds.length === 1 && type.kinds[0] === "null")
    return { tested: shape.tested, end, type: null, holds: outcome };
  return { tested: shape.tested, end, type, holds: outcome };
}

/**
 * The tests a condition's outcome proves: a test form's own outcome, or its opposite for the false outcome; an
 * `and`'s true outcome what each operand's true outcome proves, an `or`'s false outcome what each operand's false
 * outcome proves. Any other compound or negated condition proves nothing.
 */
function facts(condition: Expression, outcome: boolean, into: Fact[], work: WorkLedger): void {
  work.charge("indexSteps");
  const pending = [condition];
  for (const _ of steps(work, "indexSteps", () => pending.length > 0)) {
    const expression = pending.pop()!;
    const test = testForm(expression, work);
    if (test !== null) {
      into.push(outcome ? test : opposite(test, work));
      continue;
    }
    const shape = shapeOf(expression, work);
    if (shape.kind === (outcome ? "and" : "or")) pending.push(shape.right, shape.left);
  }
}

/** A narrowing definition G: its refined location, its form, where it is defined and where its input is read. */
export interface Narrowing {
  /** The refined location: the stable path's text, followed by `[*]` per element step a collection test names. */
  readonly location: string;
  readonly path: StablePath;
  /** The element steps the location adds to the tested path. */
  readonly elements: number;
  /** The contract key of the location: every index, key and element step is `element`. */
  readonly key: Key;
  /** The index and key variables of the tested path (dependency keys beside the key and its prefixes). */
  readonly variables: readonly Key[];
  /**
   * The collections the tested path reads an element of that hold an invalidation, by their keys (their invalidations
   * are G's events).
   */
  readonly collections: readonly Key[];
  /** The entry of the branch it defines; for an operand region, the test's own node, which every part of it follows. */
  readonly node: FlowNode;
  /**
   * An operand region (the right operands of the `and` or `or` chain whose left the test stands in), by its text;
   * `null` for a branch's region (the entry's).
   */
  readonly region: OperandSpan | null;
  /**
   * A branch's G: the rest of its condition after its test, whose events come between the test and the entry (an
   * `and`'s or `or`'s later operands); `null` for an operand region's.
   */
  readonly window: OperandSpan | null;
  /** The tested operand: G's input is the read there. */
  readonly input: FlowNode;
  readonly form: NarrowingForm;
  /**
   * #4440: a join's proof of a demanded value (`NarrowingProofs`): what holds on its ways in, each with the node where it
   * must hold (`NarrowingEvents.holds`); absent for a test's.
   */
  readonly meets?: readonly NarrowingMeet[];
}

/**
 * A part of a join's proof (`Narrowing.meets`): a definition, or a proof of an inner or an outer join, and the node
 * where it must hold: a way's last node, or, for the proof of the join around (`above`), the join itself.
 */
export interface NarrowingMeet {
  readonly g: Narrowing;
  readonly at: FlowNode;
  readonly above: boolean;
}

/** An operand region: its file and text span, from its test's end to its chain's end. */
export interface OperandSpan {
  readonly file: number;
  readonly start: number;
  readonly end: number;
}

/** A mutating method call of a collection (an invalidation): where it takes effect and the callable it stands in. */
interface Invalidation {
  readonly node: FlowNode;
  readonly file: number;
  readonly offset: number;
  readonly owner: Callable | null;
  readonly inBlock: boolean;
}

/**
 * One collection key's invalidations: positions outside block code, sorted, and where their calls end by file; the
 * callables holding them, each once; whether a block holds one.
 */
export interface Invalidations {
  readonly positions: readonly number[];
  readonly texts: ReadonlyMap<number, readonly number[]>;
  readonly owners: readonly (Callable | null)[];
  readonly inBlock: boolean;
}

/** A node of the trie of invalidated keys: a key's step below its parent's, and the key ending there, if one does. */
interface KeyNode {
  readonly children: Map<string, KeyNode>;
  key: Key | null;
}

/**
 * A node of the trie of tested paths: a path's steps from its root, each by its label; the refined locations of the
 * path ending here followed by k element steps, by k (k = 0: the path's own).
 */
interface PathNode {
  readonly children: Map<string, PathNode>;
  readonly locations: Map<number, string>;
}

/** A tested operand's path, its input and its trie node, with each depth below it made (`targetOf`). */
interface Target {
  readonly path: StablePath;
  readonly input: FlowNode;
  readonly variables: readonly Key[];
  readonly at: PathNode;
  readonly depths: Depth[];
}

/** A depth below a target's path: its refined location, its key, its collections, and the invalidations' trie there. */
interface Depth {
  readonly location: string;
  readonly key: Key;
  readonly collections: readonly Key[];
  readonly below: KeyNode | undefined;
}

/** Each program's narrowing index, made by the first pass that asks for it. */
const INDEXES = new WeakMap<AnalysisInput, NarrowingIndex>();

/**
 * The narrowing index of a program: its definitions per refined location and its invalidation lists, with the
 * statements and the route query's shared layer (`StatementTree`). Nothing in it depends on a pass's rejections, so a
 * program makes it once (`of`), charged to its ledger then, and every pass asks the same one.
 */
export class NarrowingIndex {
  /** The program's index, made and charged on its first ask. */
  public static of(program: AnalysisInput): NarrowingIndex {
    program.work.charge("indexSteps");
    let index = INDEXES.get(program);
    if (index === undefined) {
      index = new NarrowingIndex(program, new StatementTree(program));
      INDEXES.set(program, index);
    }
    return index;
  }

  /** The tested paths, per root, as a trie: a read finds its own location and its element scopes in one walk. */
  readonly #tested = new Map<PlaceId, PathNode>();
  /** The roots a type test (`is T`) names at some path: only a read of one may be proved of a kind (#3844). */
  readonly #typeTested = new Set<PlaceId>();
  /** #4006: the first steps' labels of the paths tests name below roots no type test names (`filterLabel`), once. */
  #filterLabels: Set<string> | null = null;
  /** The forms of the type tests whose effect a later read may not know (`unseenRemoves`). */
  #unseenForms: NarrowingForm[] | null = null;
  /** Each kind's answer from those forms, once. */
  readonly #unseen = new Map<ItemTag, boolean>();
  /** Per refined location, its branches' narrowing definitions by their regions in the dominator walk. */
  readonly #byLocation = new Map<string, Laminar<Narrowing>>();
  /** Per refined location and file, its operand regions' narrowing definitions by their text spans. */
  readonly #byOperand = new Map<string, Map<number, Laminar<Narrowing>>>();
  /** Per branch entry and refined location, its narrowing definitions in evaluation order. */
  readonly #atEntry = new Map<FlowNode, Map<string, Narrowing[]>>();
  /** Per collection key, its mutating method calls; and those keys as a trie of their steps per root. */
  readonly #invalidations = new Map<Key, Invalidations>();
  readonly #invalidated = new Map<PlaceId, KeyNode>();
  /** Every narrowing definition, in the order they are made. */
  readonly all: Narrowing[] = [];
  /** The fields of several speakers (`AnalysisInput.reachedFields`) that a test reads, which no path here names. */
  readonly unfollowed = new Set<readonly PlaceId[]>();
  /**
   * #4440: per refined location, the joins whose branches hold one of its definitions' entries, by their dominator
   * intervals (`joinAt`); made on the first ask.
   */
  #joinRegions: Map<string, Laminar<FlowNode>> | null = null;
  #joinIntervals: Laminar<FlowNode> | null = null;
  private constructor(
    readonly program: AnalysisInput,
    readonly statements: StatementTree,
  ) {
    program.work.charge("indexSteps");
    const work = program.work;
    const flow = program.flow;
    // (the invalidations first: a definition reads its collections among them)
    this.#invalidate();
    type Entry = { start: number; end: number; item: Narrowing };
    const lists = new Map<string, Entry[]>();
    const operands = new Map<string, Map<number, Entry[]>>();
    const targets = new Map<Expression, Target | null>();
    // (a tested operand's path, its input and its trie node, made once per operand; each depth once, `depthOf`; none
    // for an operand of the source that holds an identity call the view reads, a call's result, r4-520)
    const targetOf = (file: number, tested: Expression): Target | null => {
      work.charge("indexSteps");
      const written = peel(tested, work);
      if (program.identity.substitutes(written)) return null;
      const operand = program.identity.viewOf(written);
      const known = targets.get(operand);
      if (known !== undefined) return known;
      const path = stablePath(program, file, operand);
      const input = program.exprAt({
        file,
        start: operand.span.start.offset,
        end: operand.span.end.offset,
      });
      if (path === null || input === null) {
        this.#leave(file, operand);
        targets.set(operand, null);
        return null;
      }
      keptArray(work, path.steps);
      const kept = (key: Key): Key => {
        work.charge("indexSteps");
        keepText(work, key.length);
        return key;
      };
      const variables = flatMapped(work, "indexSteps", path.steps, (step) =>
        step.kind === "variable" ? [kept(keyOf(step.place, []))] : [],
      );
      const collections: Key[] = [];
      let below = this.#invalidated.get(path.root);
      let index = 0;
      for (const _ of steps(
        work,
        "indexSteps",
        () => below !== undefined && index < path.steps.length,
      )) {
        const step = path.steps[index]!;
        const reads = readsElement(step, work);
        if (reads && below!.key !== null) collections.push(below!.key);
        below = below!.children.get(
          step.kind === "property" && !reads ? propertyStep(step.name) : "element",
        );
        index += 1;
      }
      let at: PathNode | undefined = this.#tested.get(path.root);
      if (at === undefined) {
        at = { children: new Map(), locations: new Map() };
        this.#tested.set(path.root, at);
      }
      for (const step of each(work, "indexSteps", path.steps)) {
        const label = stepLabel(step, work);
        let child: PathNode | undefined = at.children.get(label);
        if (child === undefined) {
          child = { children: new Map(), locations: new Map() };
          at.children.set(label, child);
        }
        at = child;
      }
      const location = locationOf(path, work, 0, true);
      at.locations.set(0, location);
      const target: Target = {
        path,
        input,
        variables,
        at,
        depths: [{ location, key: kept(pathKey(path, work)), collections, below }],
      };
      targets.set(operand, target);
      return target;
    };
    // (the refined location, key and collections `elements` element steps below a target's path, made once each)
    const depthOf = (target: Target, elements: number): Depth => {
      work.charge("indexSteps");
      const depths = target.depths;
      for (const _ of steps(work, "indexSteps", () => depths.length <= elements)) {
        const above = depths[depths.length - 1]!;
        const location = locationOf(target.path, work, depths.length, true);
        target.at.locations.set(depths.length, location);
        const below = above.below;
        let collections = above.collections;
        if (below !== undefined && below.key !== null) {
          const more = copied(work, "indexSteps", collections);
          more.push(below.key);
          collections = more;
        }
        const key = keyBelow(above.key, ["element"]);
        keepText(work, key.length);
        depths.push({ location, key, collections, below: below?.children.get("element") });
      }
      return depths[elements]!;
    };
    const define = (
      node: FlowNode,
      file: number,
      tested: Expression,
      outcome: Outcome,
      region: OperandSpan | null = null,
      window: OperandSpan | null = null,
    ): void => {
      work.charge("indexSteps");
      if (!program.reached(node)) return;
      const target = targetOf(file, tested);
      if (target === null) return;
      let form = outcome.form;
      let chain = outcome.elements;
      let elements = -1;
      for (const _ of steps(work, "indexSteps", () => true)) {
        elements += 1;
        const { location, key, collections } = depthOf(target, elements);
        const g: Narrowing = {
          location,
          path: target.path,
          elements,
          key,
          variables: target.variables,
          collections,
          node,
          region,
          window,
          input: target.input,
          form,
        };
        this.all.push(g);
        if (form.kind === "is") this.#typeTested.add(target.path.root);
        if (region === null) {
          const list = lists.get(location);
          const entry = { start: program.position(node), end: program.positionEnd(node), item: g };
          if (list === undefined) lists.set(location, [entry]);
          else list.push(entry);
          let byLocation = this.#atEntry.get(node);
          if (byLocation === undefined) this.#atEntry.set(node, (byLocation = new Map()));
          const at = byLocation.get(location);
          if (at === undefined) byLocation.set(location, [g]);
          else at.push(g);
        } else {
          let byFile = operands.get(location);
          if (byFile === undefined) operands.set(location, (byFile = new Map()));
          const list = byFile.get(file);
          const entry = { start: region.start, end: region.end, item: g };
          if (list === undefined) byFile.set(file, [entry]);
          else list.push(entry);
        }
        if (chain === null) break;
        form = chain.form;
        chain = chain.below;
      }
    };
    const proven: Fact[] = [];
    for (const use of each(work, "indexSteps", flow.conditionUses))
      for (const [index, branch] of each(work, "indexSteps", use.branches.entries())) {
        if (index > 1) break;
        proven.length = 0;
        facts(program.identity.sourceOf(use.condition), index === 0, proven, work);
        for (const fact of each(work, "indexSteps", proven))
          define(branch, use.file, fact.tested, outcomeOf(fact, work), null, {
            file: use.file,
            start: fact.end,
            end: use.span.end.offset,
          });
      }
    for (const use of each(work, "indexSteps", flow.switchUses)) {
      const statement = statements.switchAt(use.file, use.span.start.offset, use.span.end.offset);
      if (statement === undefined) continue;
      const { knows } = switchForms(statement.cases, work);
      // (peeled once, so the arms' definitions do not each walk its parentheses, #3625)
      const subject = peel(program.identity.sourceOf(use.condition), work);
      for (const [index, branch] of each(work, "indexSteps", use.branches.entries())) {
        const known = knows[index < knows.length ? index : knows.length - 1]!;
        if (known !== null) define(branch, use.file, subject, known);
      }
    }
    this.#operandRegions(define);
    for (const [location, list] of each(work, "indexSteps", lists))
      this.#byLocation.set(location, new Laminar(work, list));
    for (const [location, byFile] of each(work, "indexSteps", operands)) {
      const nests = new Map<number, Laminar<Narrowing>>();
      for (const [file, list] of each(work, "indexSteps", byFile))
        nests.set(file, new Laminar(work, list));
      this.#byOperand.set(location, nests);
    }
  }

  /**
   * The operand regions: a test form in an `and` chain's left defines the chain's right operands after it, from its end
   * to the end of the highest `and` whose left holds it through `and`s alone; in an `or` chain's left, with its
   * complement, likewise; laminar per location. One walk of each outermost logical tree, read from the source (r4-520);
   * a test is not entered, and a logical below any other expression it reaches is a tree of its own.
   */
  #operandRegions(
    define: (
      node: FlowNode,
      file: number,
      tested: Expression,
      outcome: Outcome,
      region: OperandSpan,
    ) => void,
  ): void {
    this.program.work.charge("indexSteps");
    const program = this.program;
    const work = program.work;
    const logicals = sorted(
      work,
      "indexSteps",
      copied(work, "indexSteps", program.flow.logicals),
      (a, b) =>
        a.file - b.file ||
        a.expression.span.start.offset - b.expression.span.start.offset ||
        b.expression.span.end.offset - a.expression.span.end.offset,
    );
    let outer: { readonly file: number; readonly end: number } | null = null;
    type Visit = {
      readonly expression: Expression;
      readonly and: Expression | null;
      readonly or: Expression | null;
    };
    for (const logical of each(work, "indexSteps", logicals)) {
      const root = program.identity.sourceOf(logical.expression);
      if (outer !== null && outer.file === logical.file && root.span.end.offset <= outer.end)
        continue;
      outer = { file: logical.file, end: root.span.end.offset };
      const file = logical.file;
      const pending: Visit[] = [{ expression: root, and: null, or: null }];
      for (const _ of steps(work, "indexSteps", () => pending.length > 0)) {
        const { expression, and, or } = pending.pop()!;
        const test = testForm(expression, work);
        if (test !== null) {
          const node = program.exprAt({
            file,
            start: expression.span.start.offset,
            end: expression.span.end.offset,
          });
          for (const [top, fact] of each(work, "indexSteps", [
            [and, test],
            [or, opposite(test, work)],
          ] as const))
            if (node !== null && top !== null)
              define(node, file, fact.tested, outcomeOf(fact, work), {
                file,
                start: expression.span.end.offset,
                end: top.span.end.offset,
              });
          continue;
        }
        const shape = shapeOf(expression, work);
        if (shape.kind === "and" || shape.kind === "or") {
          const self = peel(expression, work);
          pending.push(
            shape.kind === "and"
              ? { expression: shape.right, and, or: null }
              : { expression: shape.right, and: null, or },
          );
          pending.push(
            shape.kind === "and"
              ? { expression: shape.left, and: and ?? self, or: null }
              : { expression: shape.left, and: null, or: or ?? self },
          );
          continue;
        }
        for (const child of each(work, "indexSteps", childrenOf(peel(expression, work), work)))
          pending.push({ expression: child, and: null, or: null });
      }
    }
  }

  /** Keeps the fields of several speakers that the tested `operand`, no path, reads (`unfollowed`). */
  #leave(file: number, operand: Expression): void {
    this.program.work.charge("indexSteps");
    const { work, reachedFields } = this.program;
    if (reachedFields.size === 0) return;
    let at: Expression | null = operand;
    for (const _ of steps(work, "indexSteps", () => at !== null)) {
      const read: Expression = peel(at!, work);
      const { start, end } = read.span;
      const fields = reachedFields.get(siteKey({ file, start: start.offset, end: end.offset }));
      if (fields !== undefined && fields.length > 1) this.unfollowed.add(fields);
      at =
        read.kind === "propertyAccessExpression" || read.kind === "indexExpression"
          ? read.object
          : null;
    }
  }

  /** The mutating method calls of collections, one sorted list per collection key. */
  #invalidate(): void {
    this.program.work.charge("indexSteps");
    const program = this.program;
    const work = program.work;
    const found = new Map<Key, Invalidation[]>();
    const add = (
      receiver: PlaceId,
      path: readonly string[] | null,
      at: FlowNode | null,
      site: { readonly file: number; readonly end: number },
    ): void => {
      work.charge("indexSteps");
      if (at === null || !program.live(at)) return;
      const target = program.targetRoot(program.occurrenceOf.get(receiver) ?? receiver);
      work.charge("indexSteps", target.path.length);
      const key = keyOf(target.root, path ?? target.path);
      const list = found.get(key);
      const entry: Invalidation = {
        node: at,
        file: site.file,
        offset: site.end,
        owner: program.flow.regions[at.region]!.kind === "handler" ? null : program.callableAt(at),
        inBlock: program.inBlockCode(at),
      };
      if (list === undefined) {
        keepText(work, key.length);
        found.set(key, [entry]);
        let at = this.#invalidated.get(target.root);
        if (at === undefined)
          this.#invalidated.set(target.root, (at = { children: new Map(), key: null }));
        for (const step of each(work, "indexSteps", path ?? target.path)) {
          let child: KeyNode | undefined = at.children.get(step);
          if (child === undefined)
            at.children.set(step, (child = { children: new Map(), key: null }));
          at = child;
        }
        at.key = key;
      } else list.push(entry);
    };
    for (const constraint of each(work, "indexSteps", program.constraints)) {
      if (
        constraint.kind === "operation" &&
        constraint.contract.family === "method" &&
        typeof constraint.receiver === "number" &&
        mutates(constraint.contract.name, work)
      )
        add(constraint.receiver, null, program.effectNode(constraint.site), constraint.site);
      if (constraint.kind === "store" && ADDS.has(constraint.how)) {
        const projection = program.projOf.get(constraint.into);
        if (projection === undefined || projection.step.op === "index") continue;
        const collection = copied(work, "indexSteps", program.targetRoot(constraint.into).path);
        collection.pop();
        // (an add takes effect at its call, as its definition does)
        add(
          constraint.into,
          collection,
          projection.node?.expression?.kind === "callExpression"
            ? projection.node
            : program.effectNode(constraint.site),
          constraint.site,
        );
      }
    }
    for (const [collection, list] of each(work, "indexSteps", found)) {
      const positions: number[] = [];
      const texts = new Map<number, number[]>();
      const owners: (Callable | null)[] = [];
      const seen = new Set<Callable | null>();
      let inBlock = false;
      for (const entry of each(work, "indexSteps", list)) {
        if (!seen.has(entry.owner)) {
          seen.add(entry.owner);
          owners.push(entry.owner);
        }
        if (entry.inBlock) {
          inBlock = true;
          continue;
        }
        positions.push(program.position(entry.node));
        const offsets = texts.get(entry.file);
        if (offsets === undefined) texts.set(entry.file, [entry.offset]);
        else offsets.push(entry.offset);
      }
      sorted(work, "indexSteps", positions, (a, b) => a - b);
      for (const offsets of each(work, "indexSteps", texts.values()))
        sorted(work, "indexSteps", offsets, (a, b) => a - b);
      this.#invalidations.set(collection, { positions, texts, owners, inBlock });
    }
  }

  /** A collection key's invalidations, or `undefined` without one. */
  public invalidations(key: Key): Invalidations | undefined {
    this.program.work.charge("eventSteps");
    return this.#invalidations.get(key);
  }

  /** #4006: whether a collection at or below `root` holds an invalidation (a reorder, a removal, a member's store). */
  public invalidatedUnder(root: PlaceId): boolean {
    this.program.work.charge("eventSteps");
    return this.#invalidated.has(root);
  }

  /** Whether a test names a path of `root` (a read of any other root has no narrowing definition). */
  public tests(root: PlaceId): boolean {
    this.program.work.charge("eventSteps");
    return this.#tested.has(root);
  }

  /** Whether a type test (`is T`) names a path of `root`: a test that may prove a kind of a read of it (#3844). */
  public typeTests(root: PlaceId): boolean {
    this.program.work.charge("eventSteps");
    return this.#typeTested.has(root);
  }

  /** #4006: whether any type test (`is T`) names a path: one a proof carried along copies and cells may start at. */
  public anyTypeTest(): boolean {
    this.program.work.charge("eventSteps");
    return this.#typeTested.size > 0;
  }

  /**
   * #4006: a step's label where a test of a root no type test names has a path beginning with it, else `null`: the
   * only first steps whose paths a stretch of copies must stop for (`ProofTransport.#origin`).
   */
  public filterLabel(step: PathStep): string | null {
    this.program.work.charge("eventSteps");
    const work = this.program.work;
    if (this.#filterLabels === null) {
      this.#filterLabels = new Set<string>();
      for (const [root, node] of each(work, "eventSteps", this.#tested))
        if (!this.#typeTested.has(root))
          for (const [label] of each(work, "eventSteps", node.children))
            this.#filterLabels.add(label);
    }
    const label = stepLabel(step, work);
    return this.#filterLabels.has(label) ? label : null;
  }

  /** #4006: whether a test may name `root`'s path that begins with `label` (`null`: none), or `root`'s own location. */
  public testsUnder(root: PlaceId, label: string | null): boolean {
    this.program.work.charge("eventSteps");
    const at = this.#tested.get(root);
    return (
      at !== undefined && (at.locations.size > 0 || (label !== null && at.children.has(label)))
    );
  }

  /** The nearest narrowing definition of `location` whose region holds `node`: a binary search and a climb. */
  public nearest(location: string, node: FlowNode): Narrowing | null {
    this.program.work.charge("eventSteps");
    const program = this.program;
    if (!program.reached(node)) return null;
    // (an operand region lies inside an expression, so inside every branch region that holds it: it is the nearer)
    const operand =
      node.span === null
        ? null
        : (this.#byOperand.get(location)?.get(node.file)?.innermost(node.span.start.offset) ??
          null);
    return operand ?? this.#byLocation.get(location)?.innermost(program.position(node)) ?? null;
  }

  /** The branches' narrowing definitions of a refined location. */
  public definitionsOf(location: string): readonly Narrowing[] {
    this.program.work.charge("eventSteps");
    return this.#byLocation.get(location)?.items ?? [];
  }

  /** The narrowing definitions of a refined location at a branch's entry, in evaluation order. */
  public atEntry(node: FlowNode, location: string): readonly Narrowing[] {
    this.program.work.charge("eventSteps");
    return this.#atEntry.get(node)?.get(location) ?? [];
  }

  /**
   * Whether some type test that a read may not know removes values of kind `tag` from what it tests or from that value's
   * elements (V30 §13), wherever it stands in the script: one the falsity of a `while` that no `break` leaves proves, and
   * one of several tests of a variable or what it holds, of which a read may know only the nearest.
   */
  public unseenRemoves(tag: ItemTag): boolean {
    this.program.work.charge("eventSteps");
    const known = this.#unseen.get(tag);
    if (known !== undefined) return known;
    const { program } = this;
    const { work } = program;
    if (this.#unseenForms === null) {
      this.#unseenForms = [];
      const proven: Fact[] = [];
      for (const use of each(work, "eventSteps", program.flow.conditionUses)) {
        const past = use.branches[1];
        if (use.falseExit !== true || past === undefined || !program.reached(past)) continue;
        // (a `break` joins the exit beyond the way past the condition, which then dominates no code)
        const exits = program.flow.successors(past);
        if (!some(work, "eventSteps", exits, (exit) => program.dom.dominates(past, exit))) continue;
        facts(program.identity.sourceOf(use.condition), false, proven, work);
      }
      for (const fact of each(work, "eventSteps", proven)) {
        if (fact.type === null) continue;
        const { form, elements } = outcomeOf(fact, work);
        this.#unseenForms.push(form);
        let below = elements;
        for (const _ of steps(work, "eventSteps", () => below !== null)) {
          this.#unseenForms.push(below!.form);
          below = below!.below;
        }
      }
      // (each root's one test, or `null` for several)
      const tests = new Map<PlaceId, FlowNode | null>();
      for (const { path, input } of each(work, "eventSteps", this.all))
        if (!tests.has(path.root)) tests.set(path.root, input);
        else if (tests.get(path.root) !== input) tests.set(path.root, null);
      for (const { path, form } of each(work, "eventSteps", this.all))
        if (tests.get(path.root) === null && (form.kind === "is" || form.kind === "is-not"))
          this.#unseenForms.push(form);
    }
    const removed = some(work, "eventSteps", this.#unseenForms, (form) => removes(form, tag, work));
    this.#unseen.set(tag, removed);
    return removed;
  }

  /**
   * The branches' definitions of `location` whose regions hold `node` and whose entries lie after the position
   * `after`, the innermost first: a binary search and a climb of the regions' nest.
   */
  public enclosing(location: string, node: FlowNode, after: number): readonly Narrowing[] {
    this.program.work.charge("eventSteps");
    const program = this.program;
    const nest = this.#byLocation.get(location);
    if (nest === undefined || !program.reached(node)) return [];
    const found: Narrowing[] = [];
    let index = nest.innermostIndex(program.position(node));
    for (const _ of steps(
      program.work,
      "eventSteps",
      () => index >= 0 && program.position(nest.items[index]!.node) > after,
    )) {
      found.push(nest.items[index]!);
      index = nest.parents[index]!;
    }
    return found;
  }

  /**
   * #4440: the innermost branch's definitions of `location` whose region holds `node`: the innermost and the others
   * made at its node (a compound condition's parts), a binary search and a climb of them.
   */
  public innermostAt(location: string, node: FlowNode): readonly Narrowing[] {
    this.program.work.charge("eventSteps");
    const program = this.program;
    const nest = this.#byLocation.get(location);
    if (nest === undefined || !program.reached(node)) return [];
    let index = nest.innermostIndex(program.position(node));
    if (index < 0) return [];
    const first = nest.items[index]!;
    const found: Narrowing[] = [];
    for (const _ of steps(
      program.work,
      "eventSteps",
      () => index >= 0 && nest.items[index]!.node === first.node,
    )) {
      found.push(nest.items[index]!);
      index = nest.parents[index]!;
    }
    return found;
  }

  /**
   * #4440: the innermost join that dominates `node` and whose branches (between its immediate dominator and itself)
   * hold the entry of a definition of one of `scopes`, or `null`: one search of each scope's join intervals. A join it
   * finds is a candidate only: its proof needs a part on every live way into it (`NarrowingProofs.#waysOf`).
   */
  public joinAt(scopes: readonly string[], node: FlowNode): FlowNode | null {
    this.program.work.charge("eventSteps");
    const program = this.program;
    if (scopes.length === 0 || !program.reached(node)) return null;
    const at = program.position(node);
    // (a node no join dominates has no join's proof: the joins' index is not built for it)
    if (this.#joinRegions === null && this.#dominating().innermost(at) === null) return null;
    const regions = this.#joins();
    let best: FlowNode | null = null;
    for (const location of each(program.work, "eventSteps", scopes)) {
      const nest = regions.get(location);
      if (nest === undefined) continue;
      const join = nest.innermost(at);
      if (join !== null && (best === null || program.position(join) > program.position(best)))
        best = join;
    }
    return best;
  }

  /** Each live join's interval in the dominator tree's walk: the nodes it dominates. */
  #dominating(): Laminar<FlowNode> {
    this.program.work.charge("eventSteps");
    if (this.#joinIntervals !== null) return this.#joinIntervals;
    const program = this.program;
    const entries: { start: number; end: number; item: FlowNode }[] = [];
    for (const join of each(program.work, "indexSteps", program.flow.joins))
      if (program.live(join))
        entries.push({ start: program.position(join), end: program.positionEnd(join), item: join });
    this.#joinIntervals = new Laminar(program.work, entries);
    return this.#joinIntervals;
  }

  /**
   * The joins per location (`joinAt`): those whose every live way holds a definition of a scope of it or an inner join's
   * proof of one (`NarrowingProofs`' ways); a join takes the definitions and joins it closes, innermost in their callable.
   * Each join is decided once, after those it closes; a location goes unlisted where a wider scope decides the join.
   */
  #joins(): Map<string, Laminar<FlowNode>> {
    this.program.work.charge("eventSteps");
    if (this.#joinRegions !== null) return this.#joinRegions;
    const program = this.program;
    const work = program.work;
    const spans = new Map<FlowNode | null, { start: number; end: number; item: FlowNode }[]>();
    const joins: FlowNode[] = [];
    for (const join of each(work, "indexSteps", program.flow.joins)) {
      const above = program.live(join) ? program.dom.idom(join) : null;
      if (above === null || above === join) continue;
      joins.push(join);
      const boundary = program.dom.edom(join);
      let list = spans.get(boundary);
      if (list === undefined) spans.set(boundary, (list = []));
      if (program.position(above) + 1 < program.position(join))
        list.push({
          start: program.position(above) + 1,
          end: program.position(join) - 1,
          item: join,
        });
      if (program.positionEnd(join) < program.positionEnd(above))
        list.push({
          start: program.positionEnd(join) + 1,
          end: program.positionEnd(above),
          item: join,
        });
    }
    const nests = new Map<FlowNode | null, Laminar<FlowNode>>();
    for (const [boundary, list] of each(work, "indexSteps", spans))
      nests.set(boundary, new Laminar(work, list));
    const closing = (node: FlowNode): FlowNode | null => {
      work.charge("indexSteps");
      const nest = nests.get(program.dom.edom(node));
      const index = nest === undefined ? -1 : nest.innermostIndex(program.position(node));
      return index < 0 ? null : nest!.items[index]!;
    };
    // (each join's live ways in by position, the scopes each holds, and per scope the ways that hold it)
    const ways = new Map<FlowNode, { readonly at: number; readonly holds: Set<string> }[]>();
    const counts = new Map<FlowNode, Map<string, number>>();
    const inner = new Map<FlowNode, FlowNode[]>();
    for (const join of each(work, "indexSteps", joins)) {
      const list: { readonly at: number; readonly holds: Set<string> }[] = [];
      let ordered = true;
      for (const at of each(work, "indexSteps", program.flow.predecessors(join))) {
        if (!program.liveWay(at, join)) continue;
        if (list.length > 0 && program.position(at) < list.at(-1)!.at) ordered = false;
        list.push({ at: program.position(at), holds: new Set() });
      }
      if (!ordered) sorted(work, "indexSteps", list, (a, b) => a.at - b.at);
      ways.set(join, list);
      counts.set(join, new Map());
      const around = closing(join);
      if (around === null) continue;
      const closed = inner.get(around);
      if (closed === undefined) inner.set(around, [join]);
      else closed.push(join);
    }
    // (the ways of `join` whose last nodes lie from `start` to `end`, a region's or an inner join's, hold `scopes`)
    const hold = (join: FlowNode, start: number, end: number, scopes: readonly string[]): void => {
      work.charge("indexSteps");
      const list = ways.get(join)!;
      const count = counts.get(join)!;
      let low = 0;
      let high = list.length;
      for (const _ of steps(work, "eventSteps", () => low < high)) {
        const middle = (low + high) >> 1;
        if (list[middle]!.at < start) low = middle + 1;
        else high = middle;
      }
      for (const _ of steps(work, "indexSteps", () => low < list.length && list[low]!.at <= end)) {
        const way = list[low]!;
        for (const scope of each(work, "indexSteps", scopes))
          if (!way.holds.has(scope)) {
            way.holds.add(scope);
            count.set(scope, (count.get(scope) ?? 0) + 1);
          }
        low += 1;
      }
    };
    const named = new Map<string, Narrowing>();
    for (const g of each(work, "indexSteps", this.all)) {
      // (an operand region is no way's, `enclosing`)
      if (g.region !== null) continue;
      if (!named.has(g.location)) named.set(g.location, g);
      const join = closing(g.node);
      if (join !== null)
        hold(join, program.position(g.node), program.positionEnd(g.node), [g.location]);
    }
    const chains = new Map<string, readonly string[]>();
    const chainOf = (location: string): readonly string[] => {
      work.charge("indexSteps");
      const known = chains.get(location);
      if (known !== undefined) return known;
      // (the scopes a read of the location's value finds, its path and the element steps below it, as `scopesOf` gives them)
      const g = named.get(location)!;
      const path = copied(work, "indexSteps", g.path.steps);
      let elements = g.elements;
      for (const _ of steps(work, "indexSteps", () => elements > 0)) {
        path.push({ kind: "element" });
        elements -= 1;
      }
      const scopes = this.scopesOf({ root: g.path.root, steps: path });
      const made = copied(work, "indexSteps", scopes);
      if (!holds(work, "indexSteps", scopes, location)) made.push(location);
      chains.set(location, made);
      return made;
    };
    // (the locations a join decides: each held one every way holds a scope of, and none of whose wider scopes every way
    // holds)
    const decide = (join: FlowNode): string[] => {
      work.charge("indexSteps");
      const list = ways.get(join)!;
      const count = counts.get(join)!;
      const made: string[] = [];
      for (const [location, held] of each(work, "indexSteps", count)) {
        const chain = chainOf(location);
        let present = 0;
        let wider = false;
        for (const scope of each(work, "indexSteps", chain)) {
          const holding = count.get(scope);
          if (holding === undefined) continue;
          present += 1;
          if (scope !== location && holding === list.length) wider = true;
        }
        if (wider) continue;
        if (
          present === 1
            ? held === list.length
            : every(work, "indexSteps", list, (way) =>
                some(work, "indexSteps", chain, (scope) => way.holds.has(scope)),
              )
        )
          made.push(location);
      }
      return made;
    };
    // (each join after the joins it closes, on an explicit stack; a join asked again while it waits adds nothing)
    const decided = new Map<FlowNode, readonly string[]>();
    const open = new Set<FlowNode>();
    const found = new Map<string, { start: number; end: number; item: FlowNode }[]>();
    for (const first of each(work, "indexSteps", joins)) {
      const pending: FlowNode[] = decided.has(first) ? [] : [first];
      for (const _ of steps(work, "indexSteps", () => pending.length > 0)) {
        const join = pending.at(-1)!;
        const closed = inner.get(join) ?? [];
        if (!open.has(join)) {
          open.add(join);
          for (const other of each(work, "indexSteps", closed))
            if (!decided.has(other) && !open.has(other)) pending.push(other);
          continue;
        }
        pending.pop();
        open.delete(join);
        for (const other of each(work, "indexSteps", closed)) {
          const scopes = decided.get(other) ?? [];
          if (scopes.length > 0)
            hold(join, program.position(other), program.positionEnd(other), scopes);
        }
        const made = decide(join);
        decided.set(join, made);
        for (const location of each(work, "indexSteps", made)) {
          const entry = {
            start: program.position(join),
            end: program.positionEnd(join),
            item: join,
          };
          const list = found.get(location);
          if (list === undefined) found.set(location, [entry]);
          else list.push(entry);
        }
      }
    }
    const regions = new Map<string, Laminar<FlowNode>>();
    for (const [location, list] of each(work, "indexSteps", found))
      regions.set(location, new Laminar(work, list));
    this.#joinRegions = regions;
    return regions;
  }

  /**
   * A path's dependency keys, as a definition of it has them: its key, its index and key variables, and the collections
   * it reads an element of that hold an invalidation; each step charged.
   */
  public dependenciesOf(path: StablePath): {
    readonly key: Key;
    readonly variables: readonly Key[];
    readonly collections: readonly Key[];
  } {
    this.program.work.charge("eventSteps");
    const work = this.program.work;
    const variables = flatMapped(work, "eventSteps", path.steps, (step) =>
      step.kind === "variable" ? [keyOf(step.place, [])] : [],
    );
    const collections: Key[] = [];
    let below = this.#invalidated.get(path.root);
    let index = 0;
    for (const _ of steps(
      work,
      "eventSteps",
      () => below !== undefined && index < path.steps.length,
    )) {
      const step = path.steps[index]!;
      const reads = readsElement(step, work);
      if (reads && below!.key !== null) collections.push(below!.key);
      below = below!.children.get(
        step.kind === "property" && !reads ? propertyStep(step.name) : "element",
      );
      index += 1;
    }
    return { key: pathKey(path, work), variables, collections };
  }

  /**
   * The scopes a read of a path finds (`nearestAt`): its own refined location and each element scope of its trailing
   * element steps that a test names, the outermost first; the path's own location beside them.
   */
  public scopesOf(path: StablePath): readonly string[] {
    this.program.work.charge("eventSteps");
    const work = this.program.work;
    const walk = path.steps;
    let first = walk.length;
    for (const _ of steps(
      work,
      "eventSteps",
      () => first > 0 && readsElement(walk[first - 1]!, work),
    ))
      first -= 1;
    const scopes: string[] = [];
    let at = this.#tested.get(path.root);
    let length = 0;
    for (const _ of steps(work, "eventSteps", () => at !== undefined)) {
      const location = length >= first ? at!.locations.get(walk.length - length) : undefined;
      if (location !== undefined) scopes.push(location);
      if (length === walk.length) break;
      at = at!.children.get(stepLabel(walk[length]!, work));
      length += 1;
    }
    return scopes;
  }

  /**
   * The path a read at `node` asks, with a consumer's demand below it (`nearestAt`), or `null` where none is stable or
   * a step below names no tested path.
   */
  public pathAt(
    node: FlowNode,
    below: { readonly length: number; at(index: number): string | undefined } = NO_STEPS,
  ): StablePath | null {
    this.program.work.charge("eventSteps");
    const program = this.program;
    const expression = node.expression;
    if (expression === undefined) return null;
    const path = stablePath(program, node.file, expression, true);
    if (path === null || below.length === 0) return path;
    const work = program.work;
    const longer: PathStep[] = [];
    for (const step of each(work, "eventSteps", path.steps)) longer.push(step);
    // (a demand below the read asks elements, `${xs}`'s, and properties, a copy's (#3844); a member, a selection
    // or any other step names no tested path here, the conservative answer)
    let index = 0;
    for (const _ of steps(work, "eventSteps", () => index < below.length)) {
      const step = below.at(index)!;
      if (step === "element") longer.push({ kind: "element" });
      else if (step.startsWith("#") || selectsElement(step) || memberName(step)) return null;
      else longer.push({ kind: "property", name: step, selects: false });
      index += 1;
    }
    return { root: path.root, steps: longer };
  }

  /**
   * The nearest narrowing definition of a read at `node`: of its path and each element scope of its trailing element
   * steps (`rows[i][j]`: `rows[i][*]`, `rows[*][*]`), the deepest region wins, linear in the read's path. `below`: a
   * consumer's demand below the read (`${xs}`'s element, #1073; a copy's properties, #3844), each step charged.
   */
  public nearestAt(
    node: FlowNode,
    below: { readonly length: number; at(index: number): string | undefined } = NO_STEPS,
    owns: ((index: number) => boolean) | null = null,
  ): Narrowing | null {
    this.program.work.charge("eventSteps");
    const program = this.program;
    const expression = node.expression;
    if (expression === undefined) return null;
    const path = stablePath(program, node.file, expression, true);
    if (path === null) return null;
    const work = program.work;
    let walk: readonly PathStep[] = path.steps;
    if (below.length > 0) {
      const longer: PathStep[] = [];
      for (const step of each(work, "eventSteps", path.steps)) longer.push(step);
      // (a demand below the read asks elements, `${xs}`'s, and properties, a copy's (#3844); a member, a selection
      // or any other step names no tested path here, the conservative answer)
      let index = 0;
      for (const _ of steps(work, "eventSteps", () => index < below.length)) {
        const step = below.at(index)!;
        if (step === "element") longer.push({ kind: "element" });
        // (a member's name its receiver owns is the object's property, #3979)
        else if (
          step.startsWith("#") ||
          ((selectsElement(step) || memberName(step)) && owns?.(index) !== true)
        )
          return null;
        else longer.push({ kind: "property", name: step, selects: false });
        index += 1;
      }
      walk = longer;
    }
    return this.nearestOf({ root: path.root, steps: walk }, node);
  }

  /**
   * The nearest narrowing definition at `node` of `path` and each element scope of its trailing element steps, the
   * deepest region winning (`nearestAt`'s walk); a fixed or held step finds only its own location (#4006).
   */
  public nearestOf(path: StablePath, node: FlowNode): Narrowing | null {
    this.program.work.charge("eventSteps");
    const program = this.program;
    const work = program.work;
    const walk = path.steps;
    let first = walk.length;
    for (const _ of steps(
      work,
      "eventSteps",
      () => first > 0 && readsElement(walk[first - 1]!, work),
    ))
      first -= 1;
    let best: Narrowing | null = null;
    let at = this.#tested.get(path.root);
    let length = 0;
    for (const _ of steps(work, "eventSteps", () => at !== undefined)) {
      const location = length >= first ? at!.locations.get(walk.length - length) : undefined;
      const g = location === undefined ? null : this.nearest(location, node);
      // (at an equal region the later, more specific scope wins: the read's own path last)
      if (g !== null && (best === null || !nearer(program, best, g))) best = g;
      if (length === walk.length) break;
      at = at!.children.get(stepLabel(walk[length]!, work));
      length += 1;
    }
    return best;
  }

  /**
   * The nearest definition at `node` of the scopes given, the outermost first (at an equal region the later wins),
   * beside each scope's own.
   */
  public nearestEach(
    scopes: readonly string[],
    node: FlowNode,
  ): { readonly best: Narrowing | null; readonly each: Narrowing[] } {
    this.program.work.charge("eventSteps");
    const program = this.program;
    let best: Narrowing | null = null;
    const found: Narrowing[] = [];
    for (const location of each(program.work, "eventSteps", scopes)) {
      const g = this.nearest(location, node);
      if (g === null) continue;
      found.push(g);
      // (at an equal region the later, more specific scope wins: the read's own path last)
      if (best === null || !nearer(program, best, g)) best = g;
    }
    return { best, each: found };
  }
}

/** No steps below a read (`nearestAt`'s default). */
const NO_STEPS: readonly string[] = [];

/** Whether `a` lies inside `b`'s region: an operand region inside a branch's, or the deeper of two of a kind. */
function nearer(program: AnalysisInput, a: Narrowing, b: Narrowing): boolean {
  program.work.charge("eventSteps");
  if ((a.region === null) !== (b.region === null)) return a.region !== null;
  return a.region !== null && b.region !== null
    ? a.region.start > b.region.start
    : program.position(a.node) > program.position(b.node);
}

/** The labels of a path's first `length` steps followed by `elements` element steps, each made charged. */
function labelsOf(path: StablePath, elements: number, length: number, work: WorkLedger): string[] {
  work.charge("eventSteps");
  const labels: string[] = [];
  let index = 0;
  for (const _ of steps(work, "eventSteps", () => index < length + elements)) {
    labels.push(index < length ? stepLabel(path.steps[index]!, work) : "[*]");
    index += 1;
  }
  return labels;
}

/**
 * The refined location of a path's first `length` steps followed by `elements` element steps, its labels made charged;
 * its text charged too where a structure keeps it (`kept`), made plain where a step only looks it up.
 */
export function locationOf(
  path: StablePath,
  work: WorkLedger,
  elements = 0,
  kept = false,
  length = path.steps.length,
): string {
  work.charge("eventSteps");
  const labels = labelsOf(path, elements, length, work);
  return kept ? keptParts(work, path.root, labels) : joinParts(path.root, labels);
}

/** The stores that add to a collection: an `add`, `addAll`, a dict's new entry. */
const ADDS: ReadonlySet<string> = new Set(["element", "elements", "entry"]);

/** Whether a method changes the collection it is called on in place (`ListMethod.changes`, `DictMethod.changes`). */
function mutates(name: string, work: WorkLedger): boolean {
  work.charge("indexSteps");
  return (listMethod(name)?.changes ?? dictMethod(name)?.changes) !== undefined;
}

/** A case's narrowing, or `null` for none. */
type CaseKnows = Outcome | null;

/**
 * A `switch`'s walk (`switchForms`): what each case, then `default` or the way past every case, knows, and which of
 * those branches it guards as its conjunction's tests would: a type case, a range or a lone `null` guards its own
 * branch, and any of them or a list holding `null` every later one (V30 §32: `null` beside other values tests nothing).
 */
interface SwitchForms {
  readonly knows: readonly CaseKnows[];
  readonly guards: readonly boolean[];
}

/** Per program's ledger, each `switch`'s walk by its cases. */
const SWITCHES = new WeakMap<WorkLedger, Map<readonly SwitchCase[], SwitchForms>>();

/** A `switch`'s walk (`caseForms`), made once per program: the narrowing, the guards and the route rule read it. */
export function switchForms(cases: readonly SwitchCase[], work: WorkLedger): SwitchForms {
  work.charge("indexSteps");
  let byCases = SWITCHES.get(work);
  if (byCases === undefined) SWITCHES.set(work, (byCases = new Map()));
  let made = byCases.get(cases);
  if (made === undefined) byCases.set(cases, (made = caseForms(cases, work)));
  return made;
}

/**
 * A case's test of a peeled subject as an `if` chain spells it (`s is T`; `s == a or s == b`; a range as `s >= a and
 * s < b`, `s <= b` where inclusive), built with the case's span, and what the condition walk (`facts`) proves from
 * it: true, under a `not`, and false.
 */
export function caseTestForms(
  subject: Expression,
  switchCase: SwitchCase,
  work: WorkLedger,
): {
  readonly holding: readonly NarrowingForm[];
  readonly negated: readonly NarrowingForm[];
  readonly failing: readonly NarrowingForm[];
} {
  work.charge("indexSteps");
  const span = switchCase.span;
  const binary = (
    operator: BinaryExpression["operator"],
    left: Expression,
    right: Expression,
  ): BinaryExpression => {
    work.charge("indexSteps");
    return { kind: "binaryExpression", operator, left, right, operatorSpan: span, span };
  };
  const equal = (value: Expression): Expression => {
    work.charge("indexSteps");
    const node = peel(value, work);
    return node.kind === "rangeExpression"
      ? binary(
          "and",
          binary(">=", subject, node.start),
          binary(node.inclusive ? "<=" : "<", subject, node.end),
        )
      : binary("==", subject, value);
  };
  const test = switchCase.typeTest;
  const typed: TypeTestExpression | null =
    test === null
      ? null
      : {
          kind: "typeTestExpression",
          value: subject,
          type: test.type,
          negated: test.negated,
          span,
        };
  let made: Expression | null = typed;
  for (const value of each(work, "indexSteps", switchCase.values))
    made = made === null ? equal(value) : binary("or", made, equal(value));
  const of = (condition: Expression, outcome: boolean): NarrowingForm[] => {
    work.charge("indexSteps");
    const into: Fact[] = [];
    facts(condition, outcome, into, work);
    const forms: NarrowingForm[] = [];
    for (const fact of each(work, "indexSteps", into)) forms.push(formOf(fact, work).form);
    return forms;
  };
  if (made === null) return { holding: [], negated: [], failing: [] };
  const not: UnaryExpression = { kind: "unaryExpression", operator: "not", operand: made, span };
  return { holding: of(made, true), negated: of(not, true), failing: of(made, false) };
}

/**
 * What the cases above left of the switched value, the walk's one value that each case's form is read from and each
 * case takes from: what every `case is not T` above leaves (`T`'s kinds and its elements' kinds at each depth, those of
 * several in common, no kind where they share none), or `null` (any kind) where no negation stands above, with its
 * spelling, less the `taken` kinds; `form` its form while it stands.
 */
interface Left {
  of: {
    readonly kinds: readonly ValueKind[];
    readonly elements: Elements;
    readonly test: TypeAnnotation;
  } | null;
  readonly taken: Set<ValueKind>;
  form: CaseKnows | undefined;
}

/** `case is not T` with nothing to remove: the identity form, as `if x is not T` gives. */
const NOTHING_REMOVED: Outcome = { form: { kind: "is-not", kinds: [] }, elements: null };

/**
 * What each case of a `switch` knows, then `default` and the way past every case (V30 §32): `case is T` knows `T`,
 * `case is not T` what remains without `T`, a lone `case null` `null`, another value case no fact of its own, in
 * `Left`. A case takes the kinds its type test passes whole (not a collection type with an element type) and `null`
 * when it lists `null`; `case is not T` leaves only `T`.
 */
function caseForms(cases: readonly SwitchCase[], work: WorkLedger): SwitchForms {
  work.charge("indexSteps");
  const knows: CaseKnows[] = [];
  const guards: boolean[] = [];
  const left: Left = { of: null, taken: new Set(), form: undefined };
  let above = false;
  let typed = false;
  // (what is left less `more`: one form per `Left` while nothing changes it, so a run of value cases shares it)
  const rest = (more: readonly ValueKind[]): CaseKnows => {
    work.charge("indexSteps");
    if (more.length === 0 && left.form !== undefined) return left.form;
    const except = copied(work, "indexSteps", left.taken);
    for (const kind of each(work, "indexSteps", more)) except.push(kind);
    const of = left.of;
    // (with nothing to remove after a type case, the identity form, as that test's `else` gives)
    const form =
      of === null
        ? (notForm(except, work) ?? (typed ? NOTHING_REMOVED : null))
        : isForm(of.kinds, of.test, of.elements, except, work);
    if (more.length === 0) left.form = form;
    return form;
  };
  const take = (kind: ValueKind): void => {
    work.charge("indexSteps");
    if (left.taken.has(kind)) return;
    left.taken.add(kind);
    left.form = undefined;
  };
  for (const switchCase of each(work, "indexSteps", cases)) {
    const test = switchCase.typeTest;
    if (test !== null) {
      guards.push(true);
      above = true;
      typed = true;
      left.form = undefined;
      const type = testedType(test.type, work);
      const whole = passing(work, "indexSteps", type.kinds, (kind) => !type.constrained.has(kind));
      const of = left.of;
      const kinds = of === null ? type.kinds : common(type.kinds, of.kinds, work);
      const own = elementForms(type.element, work);
      const elements = of === null ? own : commonElements(own, of.elements, work);
      if (test.negated) {
        knows.push(rest(whole));
        left.of = { kinds, elements, test: of?.test ?? type.test };
        left.form = undefined;
      } else {
        const except = copied(work, "indexSteps", left.taken);
        knows.push(isForm(kinds, type.test, elements, except, work));
        for (const kind of each(work, "indexSteps", whole)) take(kind);
      }
      continue;
    }
    const values = switchCase.values;
    const lone = values.length === 1 ? literalOf(values[0]!, work) : undefined;
    const nullable =
      !left.taken.has("null") &&
      (left.of === null || some(work, "indexSteps", left.of.kinds, (kind) => kind === "null"));
    const tests =
      lone?.of === "null" ||
      some(work, "indexSteps", values, (value) => peel(value, work).kind === "rangeExpression");
    guards.push(above || tests);
    knows.push(lone?.of === "null" && nullable ? { form: ONLY_NULL, elements: null } : rest([]));
    for (const value of each(work, "indexSteps", values))
      if (literalOf(value, work)?.of === "null") take("null");
    above ||= tests || left.taken.has("null");
  }
  knows.push(rest([]));
  guards.push(above);
  return { knows, guards };
}

/** The kinds two type tests both pass: an integer passes `is number`. */
function common(
  kinds: readonly ValueKind[],
  others: readonly ValueKind[],
  work: WorkLedger,
): ValueKind[] {
  work.charge("indexSteps");
  const both = new Set<ValueKind>();
  for (const kind of each(work, "indexSteps", kinds))
    for (const other of each(work, "indexSteps", others))
      if (kind === other) both.add(kind);
      else if (
        (kind === "integer" && other === "number") ||
        (kind === "number" && other === "integer")
      )
        both.add("integer");
  return copied(work, "indexSteps", both);
}

/**
 * The element steps' kinds two type tests both pass, depth by depth (`common`); below the shorter, the longer's tail,
 * shared: the work is the shorter's depth.
 */
function commonElements(own: Elements, others: Elements, work: WorkLedger): Elements {
  work.charge("indexSteps");
  const both: IsForm[] = [];
  let mine = own;
  let theirs = others;
  for (const _ of steps(work, "indexSteps", () => mine !== null && theirs !== null)) {
    both.push({ ...theirs!.form, kinds: common(mine!.form.kinds, theirs!.form.kinds, work) });
    mine = mine!.below;
    theirs = theirs!.below;
  }
  return chained(both, mine ?? theirs, work);
}

/** `is` the kinds, less those the cases above took; `is null` alone, where `null` is not taken, as `case null`. */
function isForm(
  kinds: readonly ValueKind[],
  test: TypeAnnotation,
  elements: Elements,
  except: readonly ValueKind[],
  work: WorkLedger,
): CaseKnows {
  work.charge("indexSteps");
  if (
    kinds.length === 1 &&
    kinds[0] === "null" &&
    !some(work, "indexSteps", except, (kind) => kind === "null")
  )
    return { form: ONLY_NULL, elements: null };
  return { form: { kind: "is", kinds, test, ...(except.length > 0 ? { except } : {}) }, elements };
}

/** `is-not` the kinds; `null` alone as `is not null`; no kinds, no narrowing. */
function notForm(kinds: readonly ValueKind[], work: WorkLedger): CaseKnows {
  work.charge("indexSteps");
  if (kinds.length === 0) return null;
  return {
    form: every(work, "indexSteps", kinds, (kind) => kind === "null")
      ? NON_NULL
      : { kind: "is-not", kinds },
    elements: null,
  };
}
