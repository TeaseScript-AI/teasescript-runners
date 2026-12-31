import type { EnumDeclaration, LetStatement, Program } from "../ast.js";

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
    initializer: { kind: "listLiteral", elements, ofEnum: name.name, span },
    span,
  };
}
