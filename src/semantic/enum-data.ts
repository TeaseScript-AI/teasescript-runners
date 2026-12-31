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
import { unwrap } from "../expression-children.js";
import { createSourceSpan } from "../source.js";

/** The data of its whole enum, for each name that `withEnumData` puts in the program for one. */
const wholes = new WeakMap<Expression, ObjectLiteral>();

/**
 * What the plan has for `expression`: the data itself for the name of an enum, or for one of its entries. So it always
 * comes from the Tease's own text, no session keeps it, and a read takes no more of it than its entry.
 */
export function enumData(expression: Expression): Expression {
  const whole = wholes.get(expression);
  if (whole !== undefined || expression.kind !== "propertyAccessExpression")
    return whole ?? expression;
  const entries = wholes.get(unwrap(expression.object))?.properties;
  return entries?.find(({ name }) => name.name === expression.property.name)?.value ?? expression;
}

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
    wholes.set(name, this.#whole);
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
  return Object.assign(Array.isArray(part) ? [...part] : { ...part }, Object.fromEntries(changed));
}

/** The enum that `object` names, in parentheses or not. */
function nameOf(object: Expression, names: ReadonlyMap<string, EnumName>): EnumName | undefined {
  const inner = unwrap(object);
  return inner.kind === "identifier" ? names.get(inner.name) : undefined;
}
