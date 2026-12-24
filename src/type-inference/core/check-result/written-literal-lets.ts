import type { Expression, Identifier, LetStatement } from "../../../ast.js";
import { dictMethod } from "../../../dict-operations.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import { listMethod } from "../../../list-methods.js";
import type { TypePlan } from "../../../plan/model.js";
import { staticNumber } from "../../../static-number.js";
import type { Answers } from "../answers.js";
import { type Item, type ItemTag, REASON } from "../items.js";
import { propertyName, propertyStep, siteKey } from "../program.js";
import {
  declarations,
  nodeOf,
  type SliceIndex,
  type Store,
  storedValue,
  unwrap,
  valuePlace,
} from "./slice-index.js";
import { kindsPlan } from "./store-contracts.js";

/**
 * Whether `item` is a value the analysis gives no type but outside data or an untyped parameter's (r4-509): an
 * `opaque` one (a removal's `null`, an open collection's element) or one past its budget wins over those marks; a
 * property a record lacks alone (`missing`) holds nothing.
 */
export const unmodelled = (item: Item): boolean =>
  item.tag === "unknown" &&
  ((item.reasons & (REASON.opaque | REASON.budget)) !== 0 ||
    ((item.reasons & ~REASON.missing) !== 0 &&
      (item.reasons & REASON.external) === 0 &&
      item.untypedParameter !== true));

/**
 * A check a write to an accounted place owes (#6363): at `value`, an occurrence of outside data or a record copy that
 * holds it, against `type`, the type its path receives (at a copy, the fields that hold outside data alone). `store` is
 * the write's, `stored` the type its whole value receives, `top` the value it brings.
 */
export interface Debt {
  readonly value: Expression;
  readonly type: TypePlan;
  readonly store: Store;
  readonly stored: TypePlan | null;
  readonly top: Expression;
}

/** A write, a contributor or a type outside the closed set below: the whole place keeps the base's answer. */
class Unproved extends Error {}

/** The kinds a path takes from the writes, the record fields its values name, and the paths below it. */
interface Shape {
  readonly tags: Set<ItemTag>;
  fields: string | null;
  readonly below: Map<string, Shape>;
}

/** A write's value landed: its store, the value and the shape of its path. */
interface Landed {
  readonly store: Store;
  readonly value: Expression;
  readonly shape: Shape;
}

/** An occurrence of outside data, at its path's shape; at a record copy, the copy's shape and the fields that hold it. */
interface Open {
  readonly value: Expression;
  readonly shape: Shape;
  readonly fields: Set<string> | null;
  readonly write: Landed;
}

/**
 * What the values of a place's writes are: whether one is a number written through signs or arithmetic (`computed`), and
 * whether the identity view marks one, or a copied record, as holding a substituted call (`called`, `#holdsCall`).
 */
interface Values {
  computed: boolean;
  called: boolean;
}

const LITERALS = new Set(["listLiteral", "setLiteral", "dictLiteral", "objectLiteral"]);
/** The kinds of the values a literal builds. */
export const BUILT: ReadonlySet<string> = new Set(["list", "set", "dict", "object"]);
const SCALAR_LITERALS = new Set(["numberLiteral", "booleanLiteral", "nullLiteral"]);
const SCALAR_ATOMS: ReadonlySet<string> = new Set([
  "integer",
  "number",
  "string",
  "boolean",
  "null",
]);
/** The changes in place that bring no value: a removal, a clear, a new order. */
const VALUELESS = new Set(["removes", "clears", "reorders"]);

/**
 * The checks each written literal `let` without a written type owes (#6363). Its writes: the initializer, a whole,
 * member or index `=`, an `add`, an `addAll` of a list literal; a removal, a clear, a reorder bring none. Their values
 * hold literals and written numbers, whose kinds alone decide each path's type, outside data (`#open`) and record copies
 * (`#copy`). Any other write or value leaves the whole place to the base's answer.
 */
export class WrittenLiteralLets {
  #debts: Debt[][] | undefined;
  /** The binding each read's site reads, with the count of its reads. */
  #reads = new Map<string, PlaceId>();
  #readCount = new Map<PlaceId, number>();

  public constructor(
    private readonly answers: Answers,
    private readonly index: SliceIndex,
    private readonly written: ReadonlySet<LetStatement>,
  ) {}

  /** The checks each accounted place owes, a place's all together; none where the script reads no outside data. */
  public all(): readonly (readonly Debt[])[] {
    if (this.#debts !== undefined) return this.#debts;
    this.#debts = [];
    // (an owed check starts at outside data alone)
    if (this.answers.program().globals.size === 0) return this.#debts;
    const constraints = this.answers.program().constraints;
    this.answers.messageWork(constraints.length);
    for (const constraint of constraints)
      if (constraint.kind === "read") {
        this.#reads.set(siteKey(constraint.point.site), constraint.binding);
        this.#readCount.set(constraint.binding, (this.#readCount.get(constraint.binding) ?? 0) + 1);
      }
    for (const [root, statement] of declarations(this.answers, this.index)) {
      this.answers.messageWork(1);
      try {
        const debts = this.#account(root, statement);
        if (debts.length > 0) this.#debts.push(debts);
      } catch (error) {
        if (!(error instanceof Unproved)) throw error;
      }
    }
    return this.#debts;
  }

  #account(root: PlaceId, statement: LetStatement): Debt[] {
    if (
      !this.written.has(statement) ||
      statement.typeAnnotation !== null ||
      !LITERALS.has(unwrap(statement.initializer).kind)
    )
      return [];
    const sites = this.answers.program().writes.get(root) ?? [];
    // (the name pass counts a write the collector's constraints do not show)
    if (sites.length === 0) throw new Unproved();
    const shape = newShape();
    const writes: Landed[] = [{ store: statement, value: statement.initializer, shape }];
    for (const site of sites) {
      this.answers.messageWork(1);
      // (an assignment's site is its statement's, a call's its own, which a call's statement shares)
      const found = this.index.findStatementAt(site);
      const node =
        found?.kind === "assignmentStatement" ? found : this.index.findExpressionAt(site);
      const add =
        node?.kind === "callExpression" && node.arguments.length === 1
          ? this.index.storeOf(node.arguments[0]!.value)
          : undefined;
      let store: Store;
      if (node?.kind === "assignmentStatement" && node.operator === "=") store = node;
      else if (add !== undefined && add === node) store = add;
      else if (node?.kind === "callExpression") {
        const callee = unwrap(node.callee);
        if (callee.kind !== "propertyAccessExpression") throw new Unproved();
        const name = callee.property.name;
        const changes = listMethod(name)?.changes ?? dictMethod(name)?.changes;
        if (changes === undefined || !VALUELESS.has(changes)) throw new Unproved();
        continue;
      } else throw new Unproved();
      const value = storedValue(store);
      if (
        store.kind === "callExpression" &&
        store.callee.property.name === "addAll" &&
        unwrap(value).kind !== "listLiteral"
      )
        throw new Unproved();
      const at = valuePlace(this.answers, this.index, store);
      if (at === null || at.id !== root) throw new Unproved();
      let start = shape;
      for (const step of at.path) start = below(start, step);
      writes.push({ store, value, shape: start });
    }
    const open: Open[] = [];
    // (the sites of the reads each source of outside data has here: every read it has must be one of them)
    const uses = new Map<PlaceId, Set<string>>();
    const values: Values = { computed: false, called: false };
    for (const write of writes) this.#contribute(write, open, uses, values);
    // (another call may widen the kind an identity call gives, V30 §11, which no contributor here shows, #3856)
    if (values.computed && values.called) throw new Unproved();
    for (const [binding, sites] of uses) {
      this.answers.messageWork(1);
      if (this.#readCount.get(binding) !== sites.size) throw new Unproved();
    }
    const plans = this.#plan(shape);
    const debts: Debt[] = [];
    // (outside data receives a scalar alone)
    const scalar = (type: TypePlan | null): TypePlan | null => {
      if (type !== null && members(type).some((member) => BUILT.has(member.kind)))
        throw new Unproved();
      return type;
    };
    for (const at of open) {
      this.answers.messageWork(1);
      let type: TypePlan | null;
      if (at.fields === null) type = scalar(plans.get(at.shape)!);
      else {
        const properties: { name: string; type: TypePlan }[] = [];
        for (const step of at.fields) {
          const field = scalar(plans.get(at.shape.below.get(step)!)!);
          if (field !== null) properties.push({ name: propertyName(step), type: field });
        }
        type = properties.length === 0 ? null : { kind: "object", properties };
      }
      if (type !== null)
        debts.push({
          value: at.value,
          type,
          store: at.write.store,
          stored: plans.get(at.write.shape)!,
          top: unwrap(at.write.value),
        });
    }
    return debts;
  }

  /**
   * What a write's value decides at each path it fills, closed: a collection or record literal, by its cells; a boolean,
   * `null` or plain text literal, or a number the source alone gives (`staticNumber`), its kind; outside data (`#open`),
   * nothing, where it owes a check; a record copy (`#copy`), its fields. Any other value is `Unproved`.
   */
  #contribute(write: Landed, open: Open[], uses: Map<PlaceId, Set<string>>, values: Values): void {
    const pending: {
      expression: Expression;
      shape: Shape;
      copy: Open | null;
      step: string | null;
    }[] = [{ expression: write.value, shape: write.shape, copy: null, step: null }];
    values.called ||= this.#holdsCall(write.value);
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      this.answers.messageWork(1);
      const expression = unwrap(next.expression);
      const shape = next.shape;
      // (a record copy holds scalars alone)
      if (next.copy !== null && LITERALS.has(expression.kind)) throw new Unproved();
      if (expression.kind === "listLiteral" || expression.kind === "setLiteral") {
        shape.tags.add(expression.kind === "listLiteral" ? "list" : "set");
        for (const element of expression.elements)
          pending.push({
            expression: element,
            shape: below(shape, "element"),
            copy: null,
            step: null,
          });
        continue;
      }
      if (expression.kind === "dictLiteral") {
        shape.tags.add("dict");
        for (const entry of expression.entries)
          pending.push({
            expression: entry.value,
            shape: below(shape, "element"),
            copy: null,
            step: null,
          });
        continue;
      }
      if (expression.kind === "objectLiteral") {
        shape.tags.add("object");
        const steps = expression.properties.map((property) => propertyStep(property.name.name));
        fields(shape, steps);
        expression.properties.forEach((property, at) =>
          pending.push({
            expression: property.value,
            shape: below(shape, steps[at]!),
            copy: null,
            step: null,
          }),
        );
        continue;
      }
      const literal =
        SCALAR_LITERALS.has(expression.kind) ||
        (expression.kind === "stringLiteral" &&
          expression.parts.every((part) => part.kind === "stringText"));
      if (literal || staticNumber(expression) !== undefined) {
        values.computed ||= !literal;
        const items = this.answers.at(nodeOf(this.answers, this.index, expression))?.items ?? [];
        if (items.length === 0 || items.some(unmodelled)) throw new Unproved();
        for (const item of items) shape.tags.add(item.tag);
        continue;
      }
      if (this.#open(expression, uses)) {
        if (next.copy === null) open.push({ value: expression, shape, fields: null, write });
        else next.copy.fields!.add(next.step!);
        continue;
      }
      const start = next.copy === null ? this.#copy(expression, uses) : null;
      if (start === null) throw new Unproved();
      values.called ||= start.called;
      const { record } = start;
      const copy: Open = { value: expression, shape, fields: new Set(), write };
      open.push(copy);
      shape.tags.add("object");
      const steps = record.properties.map((property) => propertyStep(property.name.name));
      fields(shape, steps);
      record.properties.forEach((property, at) =>
        pending.push({
          expression: property.value,
          shape: below(shape, steps[at]!),
          copy,
          step: steps[at]!,
        }),
      );
    }
  }

  /** Whether the identity view marks `expression` as holding a substituted call (`IdentityView.substitutes`). */
  #holdsCall(expression: Expression): boolean {
    const { identity } = this.answers;
    return identity.substitutes(identity.sourceOf(expression));
  }

  /**
   * Whether `expression` is outside data, whose value there is outside data (or absent): a host name no code writes, or
   * a fixed key of a `let` no code writes, whose written dict type holds more than one of number, text and truth value
   * (and `null` alone besides), starting as such a name. It registers its read sites, and the start's, in `uses`;
   * `#account` then requires every read of each source to be one of them.
   */
  #open(expression: Expression, uses: Map<PlaceId, Set<string>>): boolean {
    let read: Identifier;
    if (expression.kind === "identifier") {
      if (!this.#host(expression)) return false;
      read = expression;
    } else if (expression.kind === "indexExpression") {
      const key = unwrap(expression.index);
      const object = unwrap(expression.object);
      if (
        key.kind !== "stringLiteral" ||
        !key.parts.every((part) => part.kind === "stringText") ||
        object.kind !== "identifier"
      )
        return false;
      const binding = this.#readOf(object);
      const statement =
        binding === undefined ? undefined : declarations(this.answers, this.index).get(binding);
      if (statement === undefined || !this.#unwritten(binding!, statement)) return false;
      const written = this.answers.program().place(binding!).kind;
      const start = unwrap(statement.initializer);
      if (
        statement.typeAnnotation === null ||
        written.kind !== "binding" ||
        written.written?.kind !== "dict" ||
        !severalScalars(written.written.element) ||
        start.kind !== "identifier" ||
        !this.#host(start)
      )
        return false;
      use(uses, this.#readOf(start)!, start, this.index);
      read = object;
    } else return false;
    const items = this.answers.at(nodeOf(this.answers, this.index, expression))?.items ?? [];
    const outside = (item: Item): boolean =>
      item.tag === "unknown" &&
      (item.reasons & REASON.external) !== 0 &&
      !unmodelled(item) &&
      item.untypedParameter !== true;
    if (!items.some(outside) || !items.every((item) => outside(item) || item.tag === "empty"))
      throw new Unproved();
    use(uses, this.#readOf(read)!, read, this.index);
    return true;
  }

  /** Whether `expression` reads a host name no code writes. */
  #host(expression: Identifier): boolean {
    const binding = this.#readOf(expression);
    if (binding === undefined || this.answers.program().writes.has(binding)) return false;
    const kind = this.answers.program().place(binding).kind;
    return kind.kind === "binding" && kind.declared === "host";
  }

  /**
   * The record a read copies whole: a `let`'s without a written type that starts as a record literal, that no code
   * writes and that this read alone reads; `called`, whether that literal is marked as holding a call (`#holdsCall`).
   */
  #copy(expression: Expression, uses: Map<PlaceId, Set<string>>) {
    if (expression.kind !== "identifier") return null;
    const binding = this.#readOf(expression);
    const statement =
      binding === undefined ? undefined : declarations(this.answers, this.index).get(binding);
    if (statement === undefined || statement.typeAnnotation !== null) return null;
    const start = unwrap(statement.initializer);
    if (
      start.kind !== "objectLiteral" ||
      !this.#unwritten(binding!, statement) ||
      this.#readCount.get(binding!) !== 1
    )
      return null;
    use(uses, binding!, expression, this.index);
    return { record: start, called: this.#holdsCall(statement.initializer) };
  }

  #unwritten(binding: PlaceId, statement: LetStatement): boolean {
    return !this.written.has(statement) && !this.answers.program().writes.has(binding);
  }

  #readOf(identifier: Identifier): PlaceId | undefined {
    return this.#reads.get(siteKey(this.index.site(identifier)));
  }

  /** The type the shape's kinds give each path, deepest first; `null` where no write decides it. */
  #plan(root: Shape): Map<Shape, TypePlan | null> {
    const order: Shape[] = [];
    const pending = [root];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      this.answers.messageWork(1);
      order.push(next);
      for (const shape of next.below.values()) pending.push(shape);
    }
    const plans = new Map<Shape, TypePlan | null>();
    for (let at = order.length - 1; at >= 0; at--) {
      this.answers.messageWork(1);
      const shape = order[at]!;
      const families = new Set([...shape.tags].filter((tag) => tag !== "null"));
      if (families.has("number")) families.delete("integer");
      if (families.size > 1) throw new Unproved();
      const [family] = families;
      let plan: TypePlan | null;
      if (family === undefined) {
        if (shape.below.size > 0) throw new Unproved();
        plan = null;
      } else if (family === "list" || family === "set" || family === "dict") {
        for (const step of shape.below.keys()) if (step !== "element") throw new Unproved();
        const element = shape.below.get("element");
        plan = { kind: family, element: element === undefined ? null : plans.get(element)! };
      } else if (family === "object") {
        const names = new Set(shape.fields!.split("\n"));
        const properties: { name: string; type: TypePlan }[] = [];
        for (const [step, field] of shape.below) {
          if (!names.has(step)) throw new Unproved();
          const type = plans.get(field)!;
          if (type !== null) properties.push({ name: propertyName(step), type });
        }
        plan = { kind: "object", properties };
      } else {
        if (shape.below.size > 0) throw new Unproved();
        plan = kindsPlan([family]);
      }
      plans.set(
        shape,
        plan !== null && shape.tags.has("null")
          ? { kind: "union", members: [plan, { kind: "null" }] }
          : plan,
      );
    }
    return plans;
  }
}

const newShape = (): Shape => ({ tags: new Set(), fields: null, below: new Map() });

function below(shape: Shape, step: string): Shape {
  let next = shape.below.get(step);
  if (next === undefined) shape.below.set(step, (next = newShape()));
  return next;
}

/** Records a record's fields at `shape`: every record a place holds there has the same. */
function fields(shape: Shape, steps: readonly string[]): void {
  const names = steps.slice().sort().join("\n");
  if (shape.fields !== null && shape.fields !== names) throw new Unproved();
  shape.fields = names;
}

function use(
  uses: Map<PlaceId, Set<string>>,
  binding: PlaceId,
  read: Identifier,
  index: SliceIndex,
): void {
  const sites = uses.get(binding) ?? new Set<string>();
  sites.add(siteKey(index.site(read)));
  uses.set(binding, sites);
}

/** Whether a written element type is a union of scalars of more than one kind (`integer` is a `number`), `null` aside. */
function severalScalars(element: TypeTerm): boolean {
  if (element.kind !== "union") return false;
  const kinds = new Set<string>();
  for (const member of element.members) {
    if (member.kind !== "atom" || !SCALAR_ATOMS.has(member.name)) return false;
    if (member.name !== "null") kinds.add(member.name === "integer" ? "number" : member.name);
  }
  return kinds.size > 1;
}

function members(type: TypePlan): readonly TypePlan[] {
  return type.kind === "union" ? type.members : [type];
}
