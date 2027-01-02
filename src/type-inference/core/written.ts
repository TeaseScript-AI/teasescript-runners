import type {
  CollectionType,
  Expression,
  FunctionDeclaration,
  FunctionParameter,
  GlobalStatement,
  LetStatement,
  NamedType,
  Program,
  Statement,
  SwitchTypeTest,
  TypeAnnotation,
  TypeTestExpression,
  UnionType,
} from "../../ast.js";
import {
  expressionParts,
  handlerBlocks,
  nestedStatements,
  statementExpressions,
} from "../../expression-children.js";
import type { SourceSpan } from "../../source.js";
import { collectionTypeText } from "../../values/type-text.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../../values/value-kinds.js";
import type { SourceSite } from "../graph.js";
import type { WorkLedger } from "./budget.js";
import type { WrittenTypeError } from "./result.js";

/*
 * The core's check of written types (V30 §13, ADR 0021 3.4, ADR 0029 decision 1): a union holds a whole list, set or
 * dict only beside `null`, a scalar type or another whole one, wherever a type is written (ADR 0021 4.1), also inside
 * another type. It reads the written types alone, so one in code that never runs errs too.
 */

/** The type names that stand for any list, set or dict (V30 §13). */
const COLLECTION_NAMES: ReadonlySet<string> = new Set(["list", "set", "dict"]);

/**
 * V30 §13's scalar types: the value kinds of type `scalar` but `script` and `regex`, which V30 names among the
 * program-control types.
 */
export const SCALAR_NAMES: ReadonlySet<string> = new Set(
  VALUE_KIND_NAMES.filter(
    (kind) => VALUE_KINDS[kind].type === "scalar" && kind !== "script" && kind !== "regex",
  ),
);

/** A node that holds a written type: a variable's or a parameter's declaration, a function (its result), a type test. */
type Holder =
  | LetStatement
  | GlobalStatement
  | FunctionParameter
  | FunctionDeclaration
  | TypeTestExpression
  | SwitchTypeTest;

/** The written types of these programs that break the rule, one error per written type, by file in source order. */
export function writtenTypeErrors(programs: readonly Program[]): WrittenTypeError[] {
  const errors: WrittenTypeError[] = [];
  for (const [file, program] of programs.entries()) {
    const found: WrittenTypeError[] = [];
    for (const holder of holders(program)) {
      const type =
        holder.kind === "functionDeclaration"
          ? holder.returnTypeAnnotation
          : holder.kind === "typeTestExpression" || holder.kind === "switchTypeTest"
            ? holder.type
            : holder.typeAnnotation;
      const error = type === null ? null : unionError(file, type);
      if (error !== null) found.push(error);
    }
    for (const error of found.sort((a, b) => a.site.start - b.site.start)) errors.push(error);
  }
  return errors;
}

/**
 * Every holder of a written type in a program, its code reached as `expression-children.ts` gives each statement's and
 * expression's parts, so that no wrapper the parser puts around an expression (an ask's named argument) hides one.
 */
function holders(program: Program): Holder[] {
  const found: Holder[] = [];
  const statements: Statement[] = [...program.statements];
  const expressions: Expression[] = [];
  // (item by item: a list's tens of thousands of elements spread into arguments would pass the engine's limit)
  const add = <T>(to: T[], items: readonly T[]): void => {
    for (const item of items) to.push(item);
  };
  for (;;) {
    const statement = statements.pop();
    if (statement !== undefined) {
      if (statement.kind === "letStatement") found.push(statement);
      else if (statement.kind === "globalStatement") {
        found.push(statement);
        expressions.push(statement.initial);
      } else if (statement.kind === "functionDeclaration") {
        found.push(statement);
        add(found, statement.parameters);
        for (const parameter of statement.parameters)
          if (parameter.defaultValue !== null) expressions.push(parameter.defaultValue);
        add(statements, statement.body.statements);
      } else if (statement.kind === "switchStatement")
        for (const switchCase of statement.cases)
          if (switchCase.typeTest !== null) found.push(switchCase.typeTest);
      add(expressions, statementExpressions(statement));
      add(statements, nestedStatements(statement));
      for (const block of handlerBlocks(statement)) add(statements, block.statements);
      continue;
    }
    const expression = expressions.pop();
    if (expression === undefined) return found;
    if (expression.kind === "typeTestExpression") found.push(expression);
    add(expressions, expressionParts(expression));
    for (const block of handlerBlocks(expression)) add(statements, block.statements);
  }
}

/**
 * A position of a written type: its outermost union, every union in it, and its members through its unions and `?`
 * besides `null`.
 */
interface Level {
  readonly position: TypeAnnotation;
  readonly union: UnionType | null;
  readonly unions: readonly UnionType[];
  readonly members: readonly (NamedType | CollectionType)[];
  /** Whether `null` is a member: written, or by a `?` (`T?` is `T | null`). */
  readonly nullable: boolean;
}

/** The level at `position`, its members last first; `work` is charged each part of the type it passes. */
function levelOf(position: TypeAnnotation, work: WorkLedger | null = null): Level {
  let union: UnionType | null = null;
  const unions: UnionType[] = [];
  let nullable = false;
  const members: (NamedType | CollectionType)[] = [];
  const pending: TypeAnnotation[] = [position];
  for (let member = pending.pop(); member !== undefined; member = pending.pop()) {
    work?.charge("indexSteps");
    switch (member.kind) {
      case "unionType":
        union ??= member;
        unions.push(member);
        for (const inner of member.members) pending.push(inner);
        break;
      case "optionalType":
        nullable = true;
        pending.push(member.value);
        break;
      case "namedType":
        if (member.name === "null") nullable = true;
        else members.push(member);
        break;
      default:
        members.push(member);
    }
  }
  return { position, union, unions, members, nullable };
}

/**
 * A written type's levels, each with its members' distinct types: a name, or a collection's kind with its element's
 * type, so the same type written twice is one type (`list[integer] | list[integer]`,
 * `list[integer?] | list[integer | null]`).
 */
function identified(type: TypeAnnotation, work: WorkLedger | null = null): Identified[] {
  const levels: Level[] = [];
  const pending: TypeAnnotation[] = [type];
  for (let position = pending.pop(); position !== undefined; position = pending.pop()) {
    const level = levelOf(position, work);
    levels.push(level);
    for (const member of level.members)
      if (member.kind !== "namedType") pending.push(member.element);
  }
  // a collection's key holds its element's number, so a key stays as short as its level
  const types = new Map<string, number>();
  const typeOf = new Map<TypeAnnotation, number>();
  const found: Identified[] = [];
  for (let at = levels.length - 1; at >= 0; at -= 1) {
    const level = levels[at]!;
    const { position, members, nullable } = level;
    const names = new Map(
      members.map((member) => [
        member,
        member.kind === "namedType" ? member.name : `${member.kind} ${typeOf.get(member.element)}`,
      ]),
    );
    const distinct = new Set(names.values());
    const text = [...distinct, ...(nullable ? ["null"] : [])].sort().join(" | ");
    let known = types.get(text);
    if (known === undefined) types.set(text, (known = types.size));
    typeOf.set(position, known);
    const elements = new Set(
      members.flatMap((member) =>
        member.kind !== "namedType"
          ? [typeOf.get(member.element)!]
          : COLLECTION_NAMES.has(member.name)
            ? [BARE]
            : [],
      ),
    );
    found.push({ level, names, distinct, elements });
  }
  return found;
}

/**
 * A level of a written type with each member's type by name, equal types one name, the distinct ones, and its
 * collections' distinct element types, a bare `list`, `set` or `dict`'s open contents being one of its own (`BARE`).
 */
interface Identified {
  readonly level: Level;
  readonly names: ReadonlyMap<TypeAnnotation, string>;
  readonly distinct: ReadonlySet<string>;
  readonly elements: ReadonlySet<number>;
}

/** The element of a bare `list`, `set` or `dict`, beside the numbers `identified` gives written element types. */
const BARE = -1;

/**
 * The error of one written type: its first union in source order that holds a whole collection beside a type that is
 * neither `null`, a scalar type nor a whole collection, such as `object` or `range`.
 */
function unionError(file: number, type: TypeAnnotation): WrittenTypeError | null {
  let first: UnionType | null = null;
  for (const { level } of identified(type)) {
    const { union, members } = level;
    if (
      union !== null &&
      members.some(wholeCollection) &&
      members.some(
        (member) =>
          member.kind === "namedType" &&
          !SCALAR_NAMES.has(member.name) &&
          !COLLECTION_NAMES.has(member.name),
      ) &&
      (first === null || union.span.start.offset < first.span.start.offset)
    )
      first = union;
  }
  return first === null
    ? null
    : {
        class: "compile-error",
        kind: "written-type",
        code: "TSV075",
        site: siteOf(file, type.span),
        union: siteOf(file, first.span),
        suggestion: suggestionFor(first),
      };
}

/** Whether a member is a whole list, set or dict: one with a written element, or `list`, `set` or `dict` itself. */
function wholeCollection(member: NamedType | CollectionType): boolean {
  return member.kind !== "namedType" || COLLECTION_NAMES.has(member.name);
}

/** Whether a written type's outermost level holds a whole list, set or dict, through its unions and `?`. */
export function holdsCollection(type: TypeAnnotation): boolean {
  return levelOf(type).members.some(wholeCollection);
}

/**
 * The outermost level of a written type where the screen's member rule takes it (#3965, #4795), else `undefined`: two
 * distinct members besides `null` (`identified`), each a name `scalar` takes or a whole list, set or dict, of one element
 * type, a bare one's its own (the analysis reads their elements as one, `typeAtPath`), and each level below of one kind
 * beside `null` (#5758: a read of several kinds reaches an inferred cell unchecked).
 */
export function rootTaken(
  type: TypeAnnotation,
  scalar: (name: string) => boolean,
): { readonly unions: readonly UnionType[]; readonly nullable: boolean } | undefined {
  const levels = identified(type);
  const { level, distinct, elements } = levels[levels.length - 1]!;
  return level.union !== null &&
    distinct.size === 2 &&
    elements.size <= 1 &&
    level.members.every(
      (member) => member.kind !== "namedType" || scalar(member.name) || wholeCollection(member),
    ) &&
    levels.every((below) => below.level === level || below.distinct.size <= 1)
    ? level
    : undefined;
}

/**
 * Every union of each level of a written type that holds several distinct types, `null` not counted, its members
 * compared as `identified` does: `integer | string`, not `integer | integer` nor `integer | null`.
 */
export function severalKinds(type: TypeAnnotation): ReadonlySet<UnionType> {
  const several = new Set<UnionType>();
  for (const { level, distinct } of identified(type))
    if (distinct.size > 1) for (const union of level.unions) several.add(union);
  return several;
}

/**
 * Each union of each level of a written type that holds one distinct type as `identified` compares them, grouped ones
 * included: that type, or its `?` where `null` is beside it (V30 §13, ADR 0021 rule 3.2), with its first written member.
 */
export function oneType(
  type: TypeAnnotation,
): ReadonlyMap<
  UnionType,
  { readonly first: NamedType | CollectionType; readonly nullable: boolean }
> {
  const sole = new Map<
    UnionType,
    { readonly first: NamedType | CollectionType; readonly nullable: boolean }
  >();
  for (const { level, distinct } of identified(type))
    if (level.union !== null && distinct.size === 1) {
      const first = level.members.reduce((earliest, member) =>
        member.span.start.offset < earliest.span.start.offset ? member : earliest,
      );
      for (const union of level.unions) sole.set(union, { first, nullable: level.nullable });
    }
  return sole;
}

/**
 * The collection types a written type's unions repeat: each that an earlier member of its level already is
 * (`identified`), and each group of such members alone. A reader that leaves them out reads a collection type written
 * twice as that type (V30 §13). `work` is charged each part of the type.
 */
export function repeatedCollections(
  type: TypeAnnotation,
  work: WorkLedger | null = null,
): ReadonlySet<TypeAnnotation> {
  const repeated = new Set<TypeAnnotation>();
  for (const { level, names } of identified(type, work)) {
    if (level.members.length < 2) continue;
    const seen = new Set<string>();
    for (let at = level.members.length - 1; at >= 0; at -= 1) {
      const member = level.members[at]!;
      const name = names.get(member)!;
      if (!seen.has(name)) seen.add(name);
      else if (wholeCollection(member)) repeated.add(member);
    }
    // (an inner group stands after the one that holds it)
    for (let at = level.unions.length - 1; at >= 0; at -= 1) {
      const union = level.unions[at]!;
      if (union.members.every((member) => repeated.has(member))) repeated.add(union);
    }
  }
  return repeated;
}

/**
 * V30's suggestion for its example `n`'s form, `object | list[string]`: one collection of a type name beside names that
 * are no collection, `null` or its element moves the union inside it (#1104 point 3), members in written order, each
 * once, a `?` where written (`object? | set[string]` → `set[object? | string]`, `object | set[string]?` →
 * `set[object | string]?`); any other union has none, also one with `null` beside the collection.
 */
function suggestionFor(union: UnionType): string | null {
  const members: TypeAnnotation[] = [];
  const pending: TypeAnnotation[] = [union];
  for (let next = pending.pop(); next !== undefined; next = pending.pop())
    if (next.kind === "unionType")
      for (let at = next.members.length - 1; at >= 0; at -= 1) pending.push(next.members[at]!);
    else members.push(next);
  const scalar = (
    type: TypeAnnotation,
  ): { readonly name: string; readonly text: string } | null => {
    const named = type.kind === "optionalType" ? type.value : type;
    return named.kind === "namedType" && !COLLECTION_NAMES.has(named.name) && named.name !== "null"
      ? { name: named.name, text: named === type ? named.name : `${named.name}?` }
      : null;
  };
  const collectionOf = (type: TypeAnnotation): CollectionType | null => {
    const inner = type.kind === "optionalType" ? type.value : type;
    return inner.kind === "listType" || inner.kind === "setType" || inner.kind === "dictType"
      ? inner
      : null;
  };
  const [whole, ...more] = members.filter((member) => collectionOf(member) !== null);
  const collection = whole === undefined ? null : collectionOf(whole);
  const element = collection === null ? null : scalar(collection.element);
  if (whole === undefined || collection === null || element === null || more.length > 0)
    return null;
  const names = new Set<string>();
  for (const member of members) {
    const named = member === whole ? element : scalar(member);
    if (named === null || (member !== whole && named.name === element.name)) return null;
    names.add(named.text);
  }
  const kind =
    collection.kind === "listType" ? "list" : collection.kind === "setType" ? "set" : "dict";
  const written = collectionTypeText(kind, [...names].join(" | "));
  return whole.kind === "optionalType" ? `${written}?` : written;
}

function siteOf(file: number, span: SourceSpan): SourceSite {
  return { file, start: span.start.offset, end: span.end.offset };
}
