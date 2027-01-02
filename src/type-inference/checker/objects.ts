/**
 * Reads objects that the text writes out: each field is a variable of its own. A variable, or a field, that somewhere
 * gets an object that is not written out is not followed by its fields.
 */
import type { Expression, PropertyAccessExpression, Statement, TypeAnnotation } from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import { unwrap } from "../../expression-children.js";
import type { SourceSpan } from "../../source.js";
import { Allowed } from "./allowed.js";
import { loaded } from "./built-ins.js";
import { row } from "./forms.js";
import type { Fields, Step, Variable } from "./graph.js";
import { linesIn } from "./lines.js";
import { lookUp, type Scope } from "./making.js";
import type { Reader, SourceFile } from "./reader.js";

/** The fields of an object as the text writes them; null for a field that is no such object itself. */
interface Shape {
  readonly of: ReadonlyMap<string, Shape | null>;
  readonly isOutside: boolean;
}
interface Values {
  readonly of: ReadonlyMap<string, Step | Values>;
}
const isValues = (value: Step | Values): value is Values =>
  "of" in value && value.of instanceof Map;

/** The default of what comes from outside. */
export function defaultOf(node: Expression): Expression | null {
  if (node.kind === "loadExpression") return node.defaultValue;
  if (node.kind !== "callExpression" || node.callee.kind !== "identifier") return null;
  if (node.callee.name !== "fromJson") return null;
  const given = node.arguments.find(
    (each) => each.kind === "namedArgument" && each.name.name === "default",
  );
  return given?.value ?? null;
}

export class Objects {
  readonly #reader: Reader;
  /** The names of the variables, and of the fields, that get another object too. */
  readonly #others = new Set<string>();
  readonly #otherFields = new Set<string>();

  constructor(reader: Reader, files: readonly SourceFile[]) {
    this.#reader = reader;
    for (const { program } of files)
      for (const statement of linesIn(program.statements)) {
        const own = statement.kind === "globalStatement" ? statement.assignment : statement;
        if (own?.kind !== "assignmentStatement") continue;
        const value = unwrap(own.value);
        if (unwrap(defaultOf(value) ?? value).kind === "objectLiteral") continue;
        if (own.target.kind === "identifier") this.#others.add(own.target.name);
        else if (own.target.kind === "propertyAccessExpression")
          this.#otherFields.add(own.target.property.name);
      }
  }

  // DEPTH: the nesting of an object literal, which the parser bounds.
  #shapeOf(whole: Expression, scope: Scope): Shape | null {
    const node = unwrap(whole);
    if (node.kind === "objectLiteral")
      return {
        of: new Map(
          node.properties.map(({ name: { name }, value }) => [
            name,
            this.#otherFields.has(name) ? null : this.#shapeOf(value, scope),
          ]),
        ),
        isOutside: false,
      };
    if (node.kind === "identifier") {
      const own = lookUp(node.name, scope);
      return own?.kind === "variable" && own.fields !== null ? shapeOfFields(own.fields) : null;
    }
    const other = defaultOf(node);
    if (other === null || unwrap(other).kind !== "objectLiteral") return null;
    return { ...this.#shapeOf(other, scope)!, isOutside: true };
  }
  // DEPTH: as above.
  #giveFields(variable: Variable, { of, isOutside }: Shape): void {
    const { making } = this.#reader;
    const own = new Map<string, Variable>();
    for (const [name, inner] of of) {
      const field = making.variable(`${variable.name}.${name}`, null, false, variable.owner);
      if (inner !== null) this.#giveFields(field, inner);
      own.set(name, field);
    }
    variable.fields = { of: own, isOutside };
  }
  /** Gives the variable its fields where its first value and every later one is an object that is written out. */
  follow(
    variable: Variable,
    written: TypeAnnotation | null,
    initial: Expression,
    scope: Scope,
  ): void {
    if (written !== null || this.#others.has(variable.name)) return;
    const shape = this.#shapeOf(initial, scope);
    if (shape !== null) this.#giveFields(variable, shape);
  }

  /** The values of the fields of a whole object, worked out before any of them is stored. */
  *#valuesOf(
    { of }: Shape,
    whole: Expression,
    scope: Scope,
    span: SourceSpan,
    key: Step | null,
  ): CompileTask<Values> {
    const { making } = this.#reader;
    const node = unwrap(whole);
    if (node.kind === "identifier") {
      const own = lookUp(node.name, scope);
      // DEPTH: the nesting of an object literal, which the parser bounds.
      const read = (fields: Fields): Values => ({
        of: new Map(
          [...fields.of].map(([name, field]) => [
            name,
            field.fields === null
              ? making.add("read", span, { variable: field })
              : read(field.fields),
          ]),
        ),
      });
      if (own?.kind === "variable" && own.fields !== null) return read(own.fields);
    }
    const outside = defaultOf(node);
    if (outside !== null) {
      const from = node.kind === "loadExpression" ? node.key : firstArgument(node);
      const given = yield* compileChild(this.#reader.give(from, scope));
      return yield* compileChild(
        this.#valuesOf({ of, isOutside: true }, outside, scope, span, given),
      );
    }
    const values = new Map<string, Step | Values>();
    if (node.kind !== "objectLiteral") return { of: values };
    for (const { name, value } of node.properties) {
      const inner = of.get(name.name) ?? null;
      if (inner !== null && unwrap(value).kind === "objectLiteral") {
        const own = this.#valuesOf(inner, value, scope, span, key);
        values.set(name.name, yield* compileChild(own));
        continue;
      }
      const given = yield* compileChild(this.#reader.give(value, scope));
      values.set(name.name, key === null ? given : making.known(span, loaded, [key, given]));
    }
    return { of: values };
  }
  // DEPTH: as above.
  #storeValues(
    variable: Variable,
    values: Values,
    isDeclaration: boolean,
    span: SourceSpan,
    node: Statement | null,
  ): void {
    const { making } = this.#reader;
    const value = making.valueOf(span, "object");
    making.add("store", span, { variable, value, isDeclaration, node });
    for (const [name, own] of values.of) {
      const field = variable.fields?.of.get(name);
      if (field === undefined) continue;
      if (!isValues(own))
        making.add("store", span, { variable: field, value: own, isDeclaration, node: null });
      else if (field.fields !== null) this.#storeValues(field, own, isDeclaration, span, null);
    }
  }
  /** Stores a value, each field by itself where the variable is followed by its fields. */
  *store(
    variable: Variable,
    whole: Expression,
    scope: Scope,
    isDeclaration: boolean,
    span: SourceSpan,
    node: Statement | null,
  ): CompileTask<void> {
    const shape = variable.fields === null ? null : this.#shapeOf(whole, scope);
    if (shape !== null) {
      const values = yield* compileChild(this.#valuesOf(shape, whole, scope, span, null));
      this.#storeValues(variable, values, isDeclaration, span, node);
      return;
    }
    const value = yield* compileChild(this.#reader.give(whole, scope));
    this.#reader.making.add("store", span, { variable, value, isDeclaration, node });
  }

  /** The variable of a field; `absent` where the object is followed and has no such field, null where nobody follows it. */
  fieldOf(node: PropertyAccessExpression, scope: Scope): Variable | "absent" | null {
    const names: string[] = [];
    let at: Expression = node;
    for (; at.kind === "propertyAccessExpression"; at = unwrap(at.object))
      names.push(at.property.name);
    const own = at.kind === "identifier" ? lookUp(at.name, scope) : undefined;
    if (own?.kind !== "variable") return null;
    let found = own;
    for (const name of names.reverse()) {
      if (found.fields === null) return null;
      const field = found.fields.of.get(name);
      if (field === undefined) return found.fields.isOutside ? null : "absent";
      found = field;
    }
    return found;
  }
  /** The use of a field that the object does not have. */
  *absent(node: PropertyAccessExpression, scope: Scope): CompileTask<Step> {
    const of = yield* compileChild(this.#reader.give(node.object, scope));
    const needs = [Allowed.not("object")];
    return this.#reader.making.known(node.span, row(`.${node.property.name}`, { needs }), [of]);
  }
}
// DEPTH: the nesting of an object literal, which the parser bounds.
const shapeOfFields = ({ of, isOutside }: Fields): Shape => ({
  of: new Map(
    [...of].map(([name, { fields }]) => [name, fields === null ? null : shapeOfFields(fields)]),
  ),
  isOutside,
});
/** Of `fromJson(text, default: …)`, the text. */
function firstArgument(node: Expression): Expression {
  const own =
    node.kind === "callExpression"
      ? node.arguments.find(({ kind }) => kind === "positionalArgument")
      : undefined;
  return own?.value ?? node;
}
