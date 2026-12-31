import type {
  EnumDeclaration,
  Expression,
  GlobalStatement,
  Identifier,
  LetStatement,
  ObjectLiteral,
  Program,
  PropertyAccessExpression,
  Statement,
} from "../ast.js";
import { compileChild, runCompileTask, type CompileTask } from "../compile-continuation.js";
import { expressionChildren, unwrap } from "../expression-children.js";
import { createSourceSpan } from "../source.js";
import { writtenConstant } from "../written-constant.js";

/** The data that each name of an enum in `withEnumData`'s program has, and each property read of one. */
const values = new WeakMap<Expression, Expression>();

/** What the plan has instead of an expression of `values`: of data that a property is read of, only what that takes. */
const planned = new WeakMap<Expression, ObjectLiteral>();

/**
 * What the plan has for `expression`: for the name of an enum its data itself. So the data always comes from the Tease's
 * own text and no session keeps it. A read of a property takes that property into the plan and not the rest of its
 * entry, unless that has a part which could fail in play.
 */
export function enumData(expression: Expression): Expression {
  return planned.get(expression) ?? expression;
}

/** Notes what `read` reads of an enum's data, if anything: what its object needs for it, and the value it gives. */
function noteRead(read: PropertyAccessExpression): void {
  const object = unwrap(read.object);
  const data = values.get(object);
  if (data?.kind !== "objectLiteral") return;
  const property = data.properties.find(({ name }) => name.name === read.property.name);
  if (property === undefined) return;
  // (one entry never needs another)
  const isEntry = object.kind === "identifier";
  const needed = data.properties.filter(
    (each) => each === property || (!isEntry && !isWritten(each.value)),
  );
  planned.set(object, { ...data, properties: needed });
  if (needed.length === 1) values.set(read, unwrap(property.value));
}

/** Whether `value` is written out down to its last part, so that nothing in it can fail (cached, as reads repeat it). */
function isWritten(value: Expression): boolean {
  const known = written.get(value);
  if (known !== undefined) return known;
  let is = true;
  const parts = [value];
  for (let part = parts.pop(); is && part !== undefined; part = parts.pop()) {
    const inner = unwrap(part);
    if (COLLECTIONS.has(inner.kind)) parts.push(...expressionChildren(inner));
    else is = writtenConstant(inner) !== null;
  }
  written.set(value, is);
  return is;
}

const written = new WeakMap<Expression, boolean>();
const COLLECTIONS: ReadonlySet<Expression["kind"]> = new Set([
  "listLiteral",
  "setLiteral",
  "dictLiteral",
  "objectLiteral",
]);

/**
 * `program`, whose names are right, as the later stages read it: each enum is a constant of the file, with its entries as
 * an object, and a use of one reads that constant, `Exercise.toObject()` as a whole. A `let` that takes a constant's
 * value has a copy of its own (V30 §12), and the type checker's rules for constants hold for the enum. Only the checker
 * has the constant: nothing sets it (see `enumData`). A list of the entries has the checker judge them as the objects of
 * one list, which gives a property one type in every entry (V30 §15).
 */
export function withEnumData(program: Program): Program {
  const { enums, ...rest } = program;
  if (enums === undefined) return program;
  const names = new Map(enums.map((each) => [each.name.name, new EnumName(each)]));
  const statements = program.statements.map((statement) =>
    // (a global function does not know the enums of its file)
    statement.kind === "functionDeclaration" && statement.global
      ? statement
      : // EVIDENCE: invariant: only an expression is replaced, by an expression, so a statement stays one.
        (runCompileTask(replaced(statement, names, false)) as Statement),
  );
  return {
    ...rest,
    statements: [...[...names.values()].flatMap((name) => name.declarations()), ...statements],
  };
}

/** The constant that stands for an enum, with its name, which nothing else in the file has (V30 §15). */
class EnumName {
  readonly #whole: ObjectLiteral;
  /** Whether a start value reads it, so that it has to be there before the story: a `global const`. */
  #isAtStart = false;

  public constructor(private readonly declaration: EnumDeclaration) {
    const { entries, span } = declaration;
    this.#whole = {
      kind: "objectLiteral",
      properties: entries.map(({ name, data, span: at }) => ({
        kind: "objectProperty",
        name,
        value: data ?? { kind: "objectLiteral", properties: [], span: name.span },
        span: at,
      })),
      span,
    };
  }

  /** The constant's name as a value that stands at `span`, in a start value or not. */
  public at(span: Identifier["span"], isAtStart: boolean): Identifier {
    const name: Identifier = { ...this.declaration.name, span };
    values.set(name, this.#whole);
    planned.set(name, this.#whole);
    this.#isAtStart ||= isAtStart;
    return name;
  }

  public declarations(): (LetStatement | GlobalStatement)[] {
    const { name, entries, span } = this.declaration;
    const common = { constant: true, name, typeAnnotation: null, ofEnum: name.name, span } as const;
    const constant: LetStatement | GlobalStatement = this.#isAtStart
      ? { kind: "globalStatement", ...common, initial: this.#whole, assignment: null }
      : { kind: "letStatement", ...common, initializer: this.#whole };
    const elements = entries.flatMap((entry): PropertyAccessExpression[] =>
      entry.data === null
        ? []
        : [
            {
              kind: "propertyAccessExpression",
              object: this.at(entry.name.span, false),
              property: entry.name,
              span: entry.span,
            },
          ],
    );
    if (elements.length < 2) return [constant];
    // (the checker tells parts apart by where they stand, so the list stands on the entries, not on the whole enum)
    const at = createSourceSpan(elements[0]!.span.start, elements.at(-1)!.span.end);
    const list: LetStatement = {
      ...common,
      kind: "letStatement",
      constant: false,
      // (no script can write a name with a space)
      name: { ...name, name: `entries of ${name.name}` },
      initializer: { kind: "listLiteral", elements, span: at },
      span: at,
    };
    return [constant, list];
  }
}

/** A part of the parser's tree: a record or a list of parts, besides source spans and plain values. */
type TreePart = { readonly [field: string]: unknown } | readonly unknown[];

/** The fields of a global and of a speaker that hold a start value (V30 §12). */
const START_VALUES: ReadonlyMap<unknown, string> = new Map([
  ["globalStatement", "initial"],
  ["speakerDeclaration", "properties"],
]);

/** `part` with each use of an enum of `names` reading its constant; what holds none stays the same object. */
function* replaced(
  part: TreePart | Statement,
  names: ReadonlyMap<string, EnumName>,
  isAtStart: boolean,
): CompileTask<unknown> {
  // EVIDENCE: invariant: a part that is no expression has another kind, or none.
  const node = part as Expression;
  if (node.kind === "callExpression") {
    const callee = unwrap(node.callee);
    const whole =
      callee.kind === "propertyAccessExpression" && callee.property.name === "toObject"
        ? nameOf(callee.object, names)
        : undefined;
    if (whole !== undefined) return whole.at(node.span, isAtStart);
  }
  const changed: [string, unknown][] = [];
  for (const [field, value] of Object.entries(part)) {
    if (typeof value !== "object" || value === null || field === "span" || field.endsWith("Span"))
      continue;
    const isStart = isAtStart || START_VALUES.get(node.kind) === field;
    const next =
      (field === "object" ? nameOf(value as Expression, names) : undefined)?.at(
        (value as Expression).span,
        isStart,
      ) ?? (yield* compileChild(replaced(value, names, isStart)));
    if (next !== value) changed.push([field, next]);
  }
  if (changed.length === 0) return part;
  const copy = Object.assign(
    Array.isArray(part) ? [...part] : { ...part },
    Object.fromEntries(changed),
  ) as Expression;
  if (copy.kind === "propertyAccessExpression") noteRead(copy);
  return copy;
}

/** The enum that `object` names, in parentheses or not. */
function nameOf(object: Expression, names: ReadonlyMap<string, EnumName>): EnumName | undefined {
  const inner = unwrap(object);
  return inner.kind === "identifier" ? names.get(inner.name) : undefined;
}
