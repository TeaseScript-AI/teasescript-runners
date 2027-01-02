/** Which declaration each name of a project means, by the scopes of V30 §14, and who starts what. */
import type {
  Block,
  EnumDeclaration,
  Expression,
  FunctionDeclaration,
  Identifier,
  Program,
  Statement,
  TypeAnnotation,
} from "../../../../src/ast.js";

export interface File {
  readonly path: string;
  readonly number: number;
  readonly program: Program;
  readonly variables: ReadonlyMap<string, Variable>;
  readonly functions: ReadonlyMap<string, Routine>;
  readonly enums: ReadonlyMap<string, EnumDeclaration>;
}
/** A variable where it is made. */
export interface Variable {
  readonly name: string;
  readonly id: string;
  readonly file: number;
  readonly offset: number;
  readonly line: number;
  readonly written: TypeAnnotation | null;
  /** The function it is made in, or null at the level of a file or in the block of an interrupt there. */
  readonly routine: Routine | null;
  readonly isGlobal: boolean;
}
export interface Routine {
  readonly declaration: FunctionDeclaration;
  readonly file: number;
  readonly id: string;
  readonly parameters: readonly Variable[];
}
export interface Names {
  readonly files: readonly File[];
  readonly globals: ReadonlyMap<string, Variable>;
  readonly globalFunctions: ReadonlyMap<string, Routine>;
  /** The variable that a name means, where it means one of the script. */
  readonly uses: ReadonlyMap<Identifier, Variable>;
  /** The variable that a statement or a parameter makes, by the node of its name. */
  readonly made: ReadonlyMap<Identifier, Variable>;
  readonly speakers: ReadonlySet<string>;
  /** The function that a call by this name in a file runs. */
  routineOf(name: string, file: number): Routine | undefined;
}

type Scope = { readonly names: Map<string, Variable>; readonly outer: Scope | null };

export function namesOf(
  programs: readonly { readonly path: string; readonly program: Program }[],
): Names {
  const uses = new Map<Identifier, Variable>();
  const made = new Map<Identifier, Variable>();
  const globals = new Map<string, Variable>();
  const globalFunctions = new Map<string, Routine>();
  const files: File[] = [];
  const make = (
    name: Identifier,
    file: number,
    written: TypeAnnotation | null,
    routine: Routine | null,
    isGlobal = false,
  ): Variable => {
    const own: Variable = {
      name: name.name,
      id: `${file}:${name.span.start.offset}`,
      file,
      offset: name.span.start.offset,
      line: name.span.start.line + 1,
      written,
      routine,
      isGlobal,
    };
    made.set(name, own);
    return own;
  };

  for (const [number, { path, program }] of programs.entries()) {
    const variables = new Map<string, Variable>();
    const functions = new Map<string, Routine>();
    for (const statement of program.statements)
      if (statement.kind === "functionDeclaration") {
        const parameters: Variable[] = [];
        const own: Routine = {
          declaration: statement,
          file: number,
          id: `${number}:${statement.span.start.offset}`,
          parameters,
        };
        for (const { name, typeAnnotation } of statement.parameters)
          parameters.push(make(name, number, typeAnnotation, own));
        (statement.global ? globalFunctions : functions).set(statement.name.name, own);
      } else if (statement.kind === "letStatement")
        variables.set(
          statement.name.name,
          make(statement.name, number, statement.typeAnnotation, null),
        );
    const enums = new Map((program.enums ?? []).map((each) => [each.name.name, each]));
    files.push({ path, number, program, variables, functions, enums });
  }
  for (const file of files)
    for (const statement of statementsIn(file.program.statements))
      if (statement.kind === "globalStatement" && !globals.has(statement.name.name))
        globals.set(
          statement.name.name,
          make(statement.name, file.number, statement.typeAnnotation, null, true),
        );

  const top: Scope = { names: new Map(globals), outer: null };
  for (const file of files) {
    const level: Scope = { names: new Map(file.variables), outer: top };
    const inScope = (scope: Scope, name: string): Variable | undefined => {
      for (let at: Scope | null = scope; at !== null; at = at.outer) {
        const own = at.names.get(name);
        if (own !== undefined) return own;
      }
      return undefined;
    };
    const read = (node: unknown, scope: Scope, routine: Routine | null): void => {
      if (Array.isArray(node)) {
        for (const each of node) read(each, scope, routine);
        return;
      }
      if (!isNode(node)) return;
      switch (node.kind) {
        case "identifier": {
          const own = inScope(scope, node.name);
          if (own !== undefined) uses.set(node, own);
          return;
        }
        case "propertyAccessExpression":
          read(node.object, scope, routine);
          return;
        case "interactionChoiceOption":
          read(node.expression, scope, routine);
          return;
        case "objectProperty":
        case "speakerProperty":
        case "namedArgument":
          read(node.value, scope, routine);
          return;
        case "functionDeclaration": {
          const own = (node.global ? globalFunctions : file.functions).get(node.name.name)!;
          const outer = node.global ? top : level;
          const inner: Scope = {
            names: new Map(own.parameters.map((each) => [each.name, each])),
            outer,
          };
          for (const { defaultValue } of node.parameters) read(defaultValue, inner, own);
          read(node.body, inner, own);
          return;
        }
        case "block": {
          const inner: Scope = { names: new Map(), outer: scope };
          for (const statement of node.statements) read(statement, inner, routine);
          return;
        }
        case "letStatement": {
          // (the block of a file's `let music = playAudio async … { … }` sees `music`)
          const own =
            made.get(node.name) ?? make(node.name, file.number, node.typeAnnotation, routine);
          scope.names.set(own.name, own);
          read(node.initializer, scope, routine);
          return;
        }
        case "globalStatement":
          read(node.initial, top, routine);
          read(node.assignment, scope, routine);
          return;
        case "forStatement": {
          read(node.iterable, scope, routine);
          const inner: Scope = { names: new Map(), outer: scope };
          for (const name of [node.variable, node.valueVariable])
            if (name !== null) inner.names.set(name.name, make(name, file.number, null, routine));
          read(node.body, inner, routine);
          return;
        }
        default:
          for (const part of Object.values(node)) read(part, scope, routine);
      }
    };
    read(file.program.statements, level, null);
  }
  const speakers = new Set(
    files.flatMap(({ program }) =>
      program.statements.flatMap((each) =>
        each.kind === "speakerDeclaration" ? [each.name.name] : [],
      ),
    ),
  );
  return {
    files,
    globals,
    globalFunctions,
    uses,
    made,
    speakers,
    routineOf: (name, file) => files[file]!.functions.get(name) ?? globalFunctions.get(name),
  };
}

type Node =
  | Statement
  | Expression
  | Block
  | Extract<Statement, { kind: "speakerDeclaration" }>["properties"][number]
  | Extract<Expression, { kind: "objectLiteral" }>["properties"][number]
  | Extract<Expression, { kind: "interactionExpression" }>["options"][number]
  | Extract<
      Extract<Expression, { kind: "callExpression" }>["arguments"][number],
      { name: unknown }
    >;
/** A part of the parser's tree: its other objects (a span, a text, an unnamed part) hold no name of their own. */
function isNode(part: unknown): part is Node {
  return typeof part === "object" && part !== null && !("offset" in part);
}

/** All statements of a file, those in functions and blocks included. */
export function* statementsIn(part: unknown): Generator<Statement> {
  if (Array.isArray(part)) {
    for (const each of part) yield* statementsIn(each);
    return;
  }
  if (typeof part !== "object" || part === null || "offset" in part) return;
  if ("kind" in part && /(?:Statement|Declaration)$/u.test(String(part.kind))) {
    // EVIDENCE: invariant: an object of the tree whose kind ends so is a node of the parser's own statement types.
    yield part as Statement;
  }
  for (const inner of Object.values(part)) yield* statementsIn(inner);
}
