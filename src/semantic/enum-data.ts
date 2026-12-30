import type { EnumDeclaration, Expression, LetStatement, ObjectProperty, Program } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import type { SourceSpan } from "../source.js";

/**
 * `program` for the type checker, with the entries' data of each enum as the list of a variable that the file starts
 * with, so that the checker judges the data by its rules for the objects of one list: a property has one type in every
 * entry (V30 §15). No script can use the variable, as no name has a space. The data stands there alone, since the
 * checker walks all that a program holds.
 */
export function withEnumData(program: Program): Program {
  const { enums, ...rest } = program;
  return enums === undefined
    ? program
    : { ...rest, statements: [...enums.map(dataOf), ...rest.statements] };
}

function dataOf({ name, entries, span }: EnumDeclaration): LetStatement {
  const elements = entries.flatMap(({ data }) => (data === null ? [] : [data]));
  return {
    kind: "letStatement",
    constant: false,
    name: { ...name, name: `enum ${name.name}` },
    typeAnnotation: null,
    initializer: { kind: "listLiteral", elements, span },
    span,
  };
}

/**
 * The type checker's `diagnostics` of `program`, where an entry that gives a property another type than one above it
 * hears of the entries instead of a list.
 */
export function inEnumWords(
  { enums }: Program,
  diagnostics: readonly Diagnostic[],
): readonly Diagnostic[] {
  if (enums === undefined) return diagnostics;
  return diagnostics.map((diagnostic) => {
    const { code, span } = diagnostic;
    const around = code === "TSV044" ? enums.find((each) => holds(each, span)) : undefined;
    const property = around === undefined ? null : propertyAt(around, span);
    return property === null
      ? diagnostic
      : Object.freeze({
          ...diagnostic,
          message: `'${property}' has another type here than in an entry above. Give '${property}' one type in every entry of '${around!.name.name}'.`,
        });
  });
}

function holds({ span }: Pick<Expression, "span">, { start }: SourceSpan): boolean {
  return span.start.offset <= start.offset && start.offset < span.end.offset;
}

/**
 * The property whose value at `span` differs from another entry's, as `best.count`, or `null` where it differs inside
 * its own entry: in one list, set or dict it is never the first element that does.
 */
function propertyAt({ entries }: EnumDeclaration, span: SourceSpan): string | null {
  const names: string[] = [];
  let part: Expression | null | undefined = entries.find((entry) => holds(entry, span))?.data;
  while (part !== null && part !== undefined) {
    if (part.kind === "objectLiteral") {
      const property: ObjectProperty | undefined = part.properties.find(({ value }) =>
        holds(value, span),
      );
      if (property === undefined) break;
      names.push(property.name.name);
      part = property.value;
    } else if (
      part.span.start.offset === span.start.offset &&
      part.span.end.offset === span.end.offset
    )
      return names.join(".");
    else if (part.kind === "listLiteral" || part.kind === "setLiteral")
      part = first(part.elements, span);
    else if (part.kind === "dictLiteral")
      part = first(
        part.entries.map(({ value }) => value),
        span,
      );
    else break;
  }
  return null;
}

function first(elements: readonly Expression[], span: SourceSpan): Expression | null {
  const element = elements[0];
  return element !== undefined && holds(element, span) ? element : null;
}
