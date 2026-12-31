import type {
  CallExpression,
  EnumDeclaration,
  EnumUse,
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

/** A file as the name pass reads it, and the constants that its uses of enums name, for the stages behind that pass. */
export interface BoundFile {
  readonly program: Program;
  readonly constants: readonly (LetStatement | GlobalStatement)[];
}

/** Whether an entry of the enum has data, so that `toObject()` has something to hold. */
export function hasData({ entries }: EnumDeclaration): boolean {
  return entries.some(({ data }) => data !== null);
}

/** The method of an enum that gives a new object with its data. */
export const TO_OBJECT = "toObject";

/** Why a call of that method with `values` makes nothing, or `null` where it makes its object. */
export function toObjectFault(
  declaration: EnumDeclaration,
  { arguments: values }: CallExpression,
): "values" | "no data" | null {
  if (values.length > 0) return "values";
  return hasData(declaration) ? null : "no data";
}

/**
 * `program` with each right use of an enum bound, before any stage keeps facts of its nodes: in a read of an entry's
 * data the enum's name becomes that of a constant of this `file` alone, which has the data for the checker, and
 * `Mood.toObject()` becomes the only property of a new object, which holds that constant and no variable has. The name
 * pass reports every other use, and one in a global function, which knows no enum of its file.
 */
export function bindEnums(program: Program, file: number): BoundFile {
  if (program.enums === undefined) return { program, constants: [] };
  const names = new Map(program.enums.map((each) => [each.name.name, new BoundEnum(each, file)]));
  const statements = program.statements.map((statement) => {
    if (statement.kind === "functionDeclaration" && statement.global) return statement;
    // EVIDENCE: invariant: only an expression is replaced, by an expression, so a statement stays one.
    return runCompileTask(bound(statement, names, false)) as Statement;
  });
  const constants = [...names.values()].map((each) => each.constant());
  return { program: { ...program, statements }, constants };
}

/** The file as the stages behind the name pass read it: the same statements, behind the constants. */
export function withConstants({ program, constants }: BoundFile): Program {
  if (constants.length === 0) return program;
  const { enums: _, ...rest } = program;
  return { ...rest, statements: [...constants, ...rest.statements] };
}

class BoundEnum {
  /** Whether a start value reads it, so that the constant has to be there before the story: a `global const`. */
  #isAtStart = false;
  readonly #use: EnumUse;
  readonly #entries: ReadonlySet<string>;

  public constructor(
    private readonly declaration: EnumDeclaration,
    private readonly file: number,
  ) {
    this.#use = { name: declaration.name.name, hasData: hasData(declaration) };
    this.#entries = new Set(declaration.entries.map(({ name }) => name.name));
  }

  public hasEntry(name: string): boolean {
    return this.#entries.has(name);
  }

  /** The constant's name, standing for the enum's at `span`. */
  public named(span: Identifier["span"], isAtStart: boolean): Identifier {
    this.#isAtStart ||= isAtStart;
    // (no script can write a name with a space)
    const name = `enum ${this.file} ${this.#use.name}`;
    return { kind: "identifier", name, ofEnum: this.#use, span };
  }

  /** The new object that `call`, `toObject()` on `object`, makes, or `null` where the call is an error. */
  public whole(
    call: CallExpression,
    object: Expression,
    isAtStart: boolean,
  ): PropertyAccessExpression | null {
    if (toObjectFault(this.declaration, call) !== null) return null;
    const { callee, span } = call;
    const value = this.named(unwrap(object).span, isAtStart);
    const property: Identifier = { kind: "identifier", name: "whole", span };
    // (each part has a place of its own, by which the checker tells them apart)
    const holder: ObjectLiteral = {
      kind: "objectLiteral",
      properties: [{ kind: "objectProperty", name: property, value, span: value.span }],
      span: callee.span,
    };
    const ofEnum: EnumUse = { ...this.#use, method: TO_OBJECT };
    return { kind: "propertyAccessExpression", object: holder, property, ofEnum, span };
  }

  public constant(): LetStatement | GlobalStatement {
    const { entries, span } = this.declaration;
    const data: ObjectLiteral = {
      kind: "objectLiteral",
      properties: entries.map((entry) => ({
        kind: "objectProperty",
        name: entry.name,
        value: entry.data ?? { kind: "objectLiteral", properties: [], span: entry.name.span },
        span: entry.span,
      })),
      span,
    };
    const common = {
      constant: true,
      name: this.named(this.declaration.name.span, false),
      typeAnnotation: null,
      ofEnum: this.#use,
      span,
    } as const;
    return this.#isAtStart
      ? { kind: "globalStatement", ...common, initial: data, assignment: null }
      : { kind: "letStatement", ...common, initializer: data };
  }
}

/** The fields of a global and of a speaker that hold a start value (V30 §12). */
const START_VALUES: ReadonlyMap<unknown, string> = new Map([
  ["globalStatement", "initial"],
  ["speakerDeclaration", "properties"],
]);

/** A part of the parser's tree: a record or a list of parts, besides source spans and plain values. */
type TreePart = { readonly [field: string]: unknown } | readonly unknown[];

/** `part` of the parser's tree with the uses in it bound; a part that holds none stays the same object. */
function* bound(
  part: TreePart | Statement,
  names: ReadonlyMap<string, BoundEnum>,
  isAtStart: boolean,
): CompileTask<unknown> {
  // EVIDENCE: invariant: a part that is no expression has another kind, or none.
  const node = part as Expression;
  const use = boundUse(node, names, isAtStart);
  const fields = Object.entries(use ?? part);
  let changed = use !== null;
  for (const field of fields) {
    const [name, value] = field;
    if (
      typeof value !== "object" ||
      value === null ||
      name === "span" ||
      name.endsWith("Span") ||
      name === "ofEnum"
    )
      continue;
    const isStart = isAtStart || START_VALUES.get(node.kind) === name;
    const next = yield* compileChild(bound(value, names, isStart));
    if (next === value) continue;
    field[1] = next;
    changed = true;
  }
  if (!changed) return part;
  return Object.assign(Array.isArray(part) ? [] : {}, Object.fromEntries(fields));
}

/** What `node` is where it uses an enum rightly: a new object, or a read of an entry's data with the name bound. */
function boundUse(
  node: Expression,
  names: ReadonlyMap<string, BoundEnum>,
  isAtStart: boolean,
): Expression | null {
  if (node.kind === "callExpression") {
    const method = unwrap(node.callee);
    return method.kind === "propertyAccessExpression" && method.property.name === TO_OBJECT
      ? (nameOf(method.object, names)?.whole(node, method.object, isAtStart) ?? null)
      : null;
  }
  if (node.kind !== "propertyAccessExpression" && node.kind !== "indexExpression") return null;
  const entry = unwrap(node.object);
  if (entry.kind !== "propertyAccessExpression") return null;
  const used = nameOf(entry.object, names);
  if (used?.hasEntry(entry.property.name) !== true) return null;
  // (the parentheses stay out: they group without making a value, V30 §5)
  const name = used.named(unwrap(entry.object).span, isAtStart);
  return { ...node, object: { ...entry, object: name } };
}

/** The enum that `object` names, in parentheses or not. */
function nameOf(object: Expression, names: ReadonlyMap<string, BoundEnum>): BoundEnum | undefined {
  const inner = unwrap(object);
  return inner.kind === "identifier" ? names.get(inner.name) : undefined;
}
