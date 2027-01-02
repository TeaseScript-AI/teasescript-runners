// A script compiled with bodies that a test writes by hand, in the place of a type checker.

import type {
  Block,
  CallArgument,
  CallExpression,
  Expression,
  FunctionDeclaration,
  Program,
  Statement,
} from "../../src/ast.js";
import {
  type CompileOptions,
  compileProjectWithBackend,
  type ProjectSourceFile,
} from "../../src/compiler.js";
import type {
  PlannedBodies,
  PlannedBody,
  PlannedCheck,
  TypeAnalysisBackend,
} from "../../src/type-inference/backend.js";

type Node = Statement | Expression | CallArgument | Block;
type Of<Kind extends Node["kind"]> = Extract<Node, { kind: Kind }>;

/** In a syntax tree, what has a `kind` and a `span` is a node. */
const isNode = (part: unknown): part is Node =>
  typeof part === "object" && part !== null && "kind" in part && "span" in part;

/** The nodes of a file, each found by its kind and its line, counted from 1. */
export class Nodes {
  readonly #all: Node[] = [];

  public constructor(public readonly program: Program) {
    const work: unknown[] = [program];
    for (let each = work.pop(); each !== undefined; each = work.pop()) {
      if (Array.isArray(each)) work.push(...each.toReversed());
      else if (typeof each === "object" && each !== null) {
        if (isNode(each)) this.#all.push(each);
        work.push(...Object.values(each).toReversed());
      }
    }
  }

  /** The nodes of that kind that start on that line, in the order of the text. */
  public all<Kind extends Node["kind"]>(kind: Kind, line?: number): readonly Of<Kind>[] {
    return this.#all.filter(
      (node): node is Of<Kind> =>
        node.kind === kind && (line === undefined || node.span.start.line + 1 === line),
    );
  }

  public one<Kind extends Node["kind"]>(kind: Kind, line: number): Of<Kind> {
    const [found] = this.all(kind, line);
    if (found === undefined) throw new Error(`No ${kind} on line ${line}.`);
    return found;
  }

  public declaration(name: string): FunctionDeclaration {
    const found = this.all("functionDeclaration").find((each) => each.name.name === name);
    if (found === undefined) throw new Error(`No function '${name}'.`);
    return found;
  }
}

/** A body with these checks; `runs` names the body of each call and each shown block in it. */
export function body(
  checks: readonly PlannedCheck[] = [],
  runs: readonly (readonly [CallExpression | Block, PlannedBody])[] = [],
): PlannedBody {
  return { checks, unchecked: [], runs: new Map(runs) };
}

/** What a compile with these bodies gives; `write` gets the files in the plan's order. */
export function compileWithBodies(
  files: string | readonly ProjectSourceFile[],
  write: (files: readonly Nodes[]) => PlannedBodies,
  options: CompileOptions = {},
): ReturnType<typeof compileProjectWithBackend> {
  const backend: TypeAnalysisBackend = {
    name: "checker",
    analyze: (request) => ({
      checked: {
        diagnostics: request.files.map(() => []),
        runtimeChecks: new Map(),
        formShapes: new Map(),
        ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
        unreachable: new Set(),
        speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
        storageTypes: [],
        known: () => undefined,
        untoldWays: null,
      },
      bodies: write(request.files.map(({ program }) => new Nodes(program))),
      facts: () => {
        throw new Error("Bodies written by hand have no facts.");
      },
    }),
  };
  const sources = typeof files === "string" ? [{ path: "main.tease", source: files }] : files;
  return compileProjectWithBackend(sources, options, backend);
}
