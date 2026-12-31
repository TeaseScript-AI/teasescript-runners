import type {
  CallExpression,
  EnumDeclaration,
  Expression,
  ObjectLiteral,
  Program,
  PropertyAccessExpression,
  Statement,
} from "../ast.js";
import { compileChild, runCompileTask, type CompileTask } from "../compile-continuation.js";
import type { Diagnostic } from "../diagnostics.js";
import { changesEntries } from "../dict-operations.js";
import { changesElements, reordersList } from "../list-methods.js";
import { rootName } from "../operation-checks.js";
import type { SyntaxNode } from "../parser/syntax-nodes.js";
import { createSourcePosition, createSourceSpan, type SourceSpan } from "../source.js";

/** The text of a copy starts at `from`, behind the source, and stands for what the script has at `use`. */
export interface EnumCopy {
  readonly from: number;
  readonly use: SourceSpan;
}

/** A file whose uses of the data of its enums stand there as that data. */
export interface WithEnumCopies {
  readonly program: Program;
  /** The file's source, with behind it the text of each copy: every copy has places of its own, as facts go by place. */
  readonly source: string;
  readonly copies: readonly EnumCopy[];
}

/** What the parser's tree is made of, besides values such as a name's text. */
type TreePart = SyntaxNode | SourceSpan | readonly unknown[];

/** The use that each span inside a copy stands for. */
const uses = new WeakMap<SourceSpan, SourceSpan>();

/** Where the script has what stands at `span`: a place inside a copy is that of the use. */
export function writtenSpan(span: SourceSpan): SourceSpan {
  return uses.get(span) ?? span;
}

/**
 * `diagnostics` with those inside a copy at the use, one of each code. Where the declaration of an enum has an error, the
 * copies only repeat it.
 */
export function atUses(
  { enums = [] }: Program,
  copies: readonly EnumCopy[],
  diagnostics: readonly Diagnostic[],
): readonly Diagnostic[] {
  if (copies.length === 0) return diagnostics;
  const isFaulty = diagnostics.some(
    ({ severity, span: { start } }) =>
      severity === "error" &&
      enums.some(({ span }) => span.start.offset <= start.offset && start.offset < span.end.offset),
  );
  const told = new Set<string>();
  return diagnostics.flatMap((diagnostic) => {
    const { code, severity, span } = diagnostic;
    const use = useAt(copies, span);
    if (use === null) return [diagnostic];
    const key = `${use.start.offset}:${use.end.offset}:${code}:${severity}`;
    if (isFaulty || told.has(key)) return [];
    told.add(key);
    return [use === span ? diagnostic : Object.freeze({ ...diagnostic, span: use })];
  });
}

/** The use that `span` lies in a copy for, `span` itself where a copy stands there, or `null`. */
export function useAt(copies: readonly EnumCopy[], span: SourceSpan): SourceSpan | null {
  const { start, end } = span;
  if (copies.length > 0 && start.offset >= copies[0]!.from)
    return copies.findLast(({ from }) => from <= start.offset)!.use;
  return copies.some(
    ({ use }) => use.start.offset === start.offset && use.end.offset === end.offset,
  )
    ? span
    : null;
}

/**
 * `program` with a copy of the data for `Exercise.squats.level` and `Exercise.toObject()`, which so mean what the same
 * data written there means, for every later stage. A use that is wrong or not built stays, for the name pass to report.
 */
export function withEnumCopies(program: Program, source: string): WithEnumCopies {
  if (program.enums === undefined) return { program, source, copies: [] };
  const copies = new Copies(program.enums, source);
  const statements = program.statements.map((statement) => {
    // (a global function does not know the enums of its file)
    if (statement.kind === "functionDeclaration" && statement.global) return statement;
    // EVIDENCE: invariant: only an expression is replaced, by an expression, so a statement stays one.
    return runCompileTask(copies.replaced(statement)) as Statement;
  });
  return { program: { ...program, statements }, source: copies.source, copies: copies.made };
}

class Copies {
  readonly #enums: ReadonlyMap<string, EnumDeclaration>;
  public readonly made: EnumCopy[] = [];

  public constructor(
    enums: readonly EnumDeclaration[],
    public source: string,
  ) {
    this.#enums = new Map(enums.map((each) => [each.name.name, each]));
  }

  /** `part` of the parser's tree with every use inside it replaced; what holds none stays the same object. */
  public *replaced(part: TreePart): CompileTask<TreePart> {
    if (isSpan(part)) return part;
    let kept: Expression | null = null;
    if (isKind(part, "callExpression")) {
      const copy = this.#object(part);
      if (copy !== null) return copy;
      if (this.#changes(part)) kept = part.callee;
    } else if (isKind(part, "propertyAccessExpression")) {
      const copy = this.#data(part);
      if (copy !== null) return copy;
    } else if (isKind(part, "assignmentStatement") && this.#enums.has(rootName(part.target) ?? ""))
      kept = part.target;
    const changed: [string, TreePart][] = [];
    for (const [field, value] of Object.entries(part)) {
      if (!isPart(value) || value === kept) continue;
      const next = yield* compileChild(this.replaced(value));
      if (next !== value) changed.push([field, next]);
    }
    if (changed.length === 0) return part;
    return Object.assign(
      Array.isArray(part) ? [...part] : { ...part },
      Object.fromEntries(changed),
    );
  }

  /** The object of `Exercise.toObject()`, with an empty one for an entry without data, or `null` for another call. */
  #object({ callee, arguments: values, span: use }: CallExpression): Expression | null {
    if (callee.kind !== "propertyAccessExpression" || callee.object.kind !== "identifier")
      return null;
    const declaration = this.#enums.get(callee.object.name);
    if (declaration === undefined || callee.property.name !== "toObject" || values.length > 0)
      return null;
    if (declaration.entries.every(({ data }) => data === null)) return null;
    return this.#copy(
      {
        kind: "objectLiteral",
        properties: declaration.entries.map(({ name, data, span }) => ({
          kind: "objectProperty",
          name,
          value: data ?? emptyAt(name.span),
          span,
        })),
        span: declaration.span,
      },
      use,
    );
  }

  /**
   * `Exercise.squats.best.count` as the same read of a copy of that entry's data, or `null` for another access. It stays
   * a read: like the data of a constant, it is no literal that decides a condition (ADR 0021 rule 1.11).
   */
  #data(access: PropertyAccessExpression): Expression | null {
    const path: PropertyAccessExpression[] = [];
    let root: Expression = access;
    for (; root.kind === "propertyAccessExpression"; root = root.object) path.push(root);
    const declaration = root.kind === "identifier" ? this.#enums.get(root.name) : undefined;
    const first = path.pop()!;
    const entry = declaration?.entries.find(({ name }) => name.name === first.property.name);
    if (entry === undefined || path.length === 0) return null;
    const names = path.map(({ property }) => property.name).reverse();
    let result = this.#copy(only(entry.data ?? emptyAt(entry.name.span), names), first.span);
    for (let outer = path.pop(); outer !== undefined; outer = path.pop())
      result = { ...outer, object: result };
    return result;
  }

  /** Whether the call changes a list or dict of an enum's data in place, which the name pass refuses. */
  #changes({ callee }: CallExpression): boolean {
    if (callee.kind !== "propertyAccessExpression") return false;
    const { name } = callee.property;
    return (
      (changesElements(name) || changesEntries(name) || reordersList(name)) &&
      this.#enums.has(rootName(callee.object) ?? "")
    );
  }

  /** A copy of `value`, at `use` as a whole and with places behind the source inside. */
  #copy(value: Expression, use: SourceSpan): Expression {
    const { start, end } = value.span;
    const shift = this.source.length - start.offset;
    this.made.push({ from: this.source.length, use });
    this.source += this.source.slice(start.offset, end.offset);
    const copied = (part: TreePart): TreePart => {
      if (isSpan(part)) {
        const [from, to] = [part.start, part.end].map(({ offset, line, column }) =>
          createSourcePosition(offset + shift, line, column),
        );
        const span = createSourceSpan(from!, to!);
        uses.set(span, use);
        return span;
      }
      const fields = Object.entries(part).map(
        ([field, value]) => [field, isPart(value) ? copied(value) : value] as const,
      );
      return Object.assign(Array.isArray(part) ? [] : {}, Object.fromEntries(fields));
    };
    // EVIDENCE: invariant: `copied` keeps every kind and field.
    return { ...(copied(value) as Expression), span: use };
  }
}

function isPart(value: unknown): value is TreePart {
  return typeof value === "object" && value !== null;
}

/** Whether a part of the parser's tree is a source span, the one record in it without a `kind`. */
function isSpan(part: TreePart): part is SourceSpan {
  return !Array.isArray(part) && !("kind" in part);
}

function isKind<Kind extends (Expression | Statement)["kind"]>(
  part: TreePart,
  kind: Kind,
): part is Extract<Expression | Statement, { kind: Kind }> {
  return "kind" in part && part.kind === kind;
}

/** `data` with only what a read of the properties `names` goes through, but whole where it lacks one, for the error. */
function only(data: Expression, names: readonly string[]): Expression {
  const [name, ...inner] = names;
  const property =
    data.kind === "objectLiteral"
      ? data.properties.find((each) => each.name.name === name)
      : undefined;
  return data.kind !== "objectLiteral" || property === undefined
    ? data
    : { ...data, properties: [{ ...property, value: only(property.value, inner) }] };
}

function emptyAt(span: SourceSpan): ObjectLiteral {
  return { kind: "objectLiteral", properties: [], span };
}
