// The programs a candidate compile analyses (#2768): its root, then one per regional request of an answered function,
// in the order the driver runs them, each as the core indexes it.

import type { Expression, Statement } from "../../../src/ast.js";
import { CORE_BACKEND, regionalOutput } from "../../../src/type-inference/core/backend.js";
import type { RegionalRequest } from "../../../src/type-inference/core/region/request.js";
import type { RegionalOutput } from "../../../src/type-inference/core/region/specialize.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import { compileProjectWithBackend, type ProjectCompilationResult } from "../../../src/compiler.js";

export interface Analysed {
  /** The compile's result, or the error it threw (the route's refusal). */
  readonly result: ProjectCompilationResult | Error;
  readonly root: CoreProgram;
  readonly regions: readonly CoreProgram[];
}

/**
 * Compiles `main.tease`, with a library file where one is given, on the candidate route, recording each program the core
 * indexes, its root first. Each is analysed without environments (`CoreProgram.environments`, #2768 step 3a): these
 * programs are the per-call route's (`backend.ts`'s `lifted`), which answers the calls no environment answers.
 */
function indexed(
  source: string,
  options: Options,
): {
  readonly result: ProjectCompilationResult | Error;
  readonly programs: readonly CoreProgram[];
} {
  const programs: CoreProgram[] = [];
  const index = CoreProgram.prototype.index;
  CoreProgram.prototype.index = function (this: CoreProgram): void {
    // (a program is indexed more than once)
    if (!programs.includes(this)) programs.push(this);
    // Regional requests and probes cannot use environments (#2768). Only the root needs the test override,
    // before the frozen survey locks its fields at the first switch.
    if (this !== programs[0] && this.environments)
      throw new Error("A regional program answers calls in their environments.");
    if (this.environments) {
      // EVIDENCE: invariant: `environments` is a plain field the analysis reads only after `index`.
      (this as { environments: boolean }).environments = false;
    }
    index.call(this);
  };
  let result: ProjectCompilationResult | Error;
  try {
    result = compileProjectWithBackend(
      [
        { path: "main.tease", source },
        ...(options.library === undefined
          ? []
          : [{ path: "library.tease", source: options.library }]),
      ],
      {
        globals: ["hostValue"],
        ...(options.limit === undefined ? {} : { typeAnalysisWorkLimit: options.limit }),
      },
      CORE_BACKEND,
    );
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    result = error;
  } finally {
    CoreProgram.prototype.index = index;
  }
  return { result, programs };
}

/** A compile's work limit, and a second file of the project beside `main.tease`. */
interface Options {
  readonly limit?: number;
  readonly library?: string;
}

/** `indexed`, of a source the core analyses: its root and its regions. */
export function analysed(source: string, options: Options = {}): Analysed {
  const { result, programs } = indexed(source, options);
  const [root, ...regions] = programs;
  if (root === undefined) throw new Error("The compile indexed no program.");
  return { result, root, regions };
}

/** Each object a value reaches through its properties, array elements and map and set entries, itself included. */
export function reached(from: unknown): ReadonlySet<object> {
  const seen = new Set<object>();
  const stack: unknown[] = [from];
  while (stack.length > 0) {
    const value = stack.pop();
    if (
      (typeof value !== "object" && typeof value !== "function") ||
      value === null ||
      seen.has(value)
    )
      continue;
    seen.add(value);
    if (value instanceof Map)
      for (const [key, entry] of value) {
        stack.push(key);
        stack.push(entry);
      }
    else if (value instanceof Set) for (const entry of value) stack.push(entry);
    for (const name of Object.getOwnPropertyNames(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (descriptor !== undefined && "value" in descriptor) stack.push(descriptor.value);
    }
  }
  return seen;
}

/** A request's literal actual with another value of its kind, or `null` for a kind of one value (`null`). */
function otherValue(value: Expression): Expression | null {
  switch (value.kind) {
    case "numberLiteral": {
      const other = value.numericType === "integer" ? value.value + 7 : value.value + 0.25;
      return { ...value, value: other, raw: String(other) };
    }
    case "stringLiteral":
      return {
        ...value,
        parts: value.parts.map((part) =>
          part.kind === "stringText"
            ? { ...part, value: `${part.value}~`, raw: `${part.raw}~` }
            : part,
        ),
      };
    case "booleanLiteral":
      return { ...value, value: !value.value };
    default:
      return null;
  }
}

/**
 * A regional output's entries inside its declaration, by kind, span and payload, as the publisher reads them, and its
 * generated call's result kind.
 */
function inside(output: RegionalOutput | null, length: number): readonly string[] | null {
  if (output === null) return null;
  // (the generated call's result kind, what a stub of the function returns)
  const entries: string[] = [`result ${output.result}`];
  for (const [node, plan] of output.checked.runtimeChecks)
    if (node.span.start.offset < length)
      entries.push(
        `check ${node.kind}@${node.span.start.offset}:${node.span.end.offset} ${JSON.stringify(plan)}`,
      );
  for (const diagnostic of output.checked.diagnostics.flat())
    if (diagnostic.span.start.offset < length)
      entries.push(
        `${diagnostic.code}@${diagnostic.span.start.offset}:${diagnostic.span.end.offset} ${diagnostic.message}`,
      );
  for (const refusal of output.refusals)
    if (refusal.start < length)
      entries.push(`refused ${refusal.what}@${refusal.start}:${refusal.end}`);
  const core = output.checked.coreChecks;
  if (core !== undefined)
    for (const [field, pairs] of [
      ["requireExisting", [...core.requireExisting].map((node) => [node, null] as const)],
      ["indexChecks", [...core.indexChecks].map((node) => [node, null] as const)],
      ["repairs", [...core.repairs].map((node) => [node, null] as const)],
      ["fallbackChecks", [...core.fallbackChecks]],
      ["expected", [...core.expected]],
      ["partChecks", [...core.partChecks]],
      ["constantWrites", [...(core.constantWrites ?? [])]],
    ] as const)
      for (const [node, payload] of pairs)
        if (node.span.start.offset < length)
          entries.push(
            `core ${field} ${node.kind}@${node.span.start.offset}:${node.span.end.offset} ${JSON.stringify(payload)}`,
          );
  return entries.sort();
}

/**
 * Each region of a compile analysed again with every actual of its generated call, and every stub's returned literal,
 * given another value of its kind: the regions whose entries inside the copied parts then differ, by their order (none
 * where no rule reads a value).
 */
export function valueDependent(source: string, library?: string): readonly string[] {
  const regions = indexed(source, library === undefined ? {} : { library }).programs.slice(1);
  const differing: string[] = [];
  for (const region of regions) {
    const file = region.identity.source.files[0]!;
    const statements = file.program.statements;
    const exitAt = statements.findIndex((statement) => statement.kind === "exitStatement");
    if (exitAt < 1) throw new Error("A region's request holds no copy before its `exit`.");
    // (the copies: the first part at 0, then each callee one position past the one before; then what is generated)
    const head = statements.slice(0, exitAt);
    const first = head.findIndex((statement) => statement.span.start.offset === 0);
    if (first === -1) throw new Error("A region's request copies nothing at 0.");
    let last = first;
    while (head[last + 1]?.kind === "functionDeclaration") last += 1;
    const length = head[last]!.span.end.offset;
    const vary = (statement: Statement, i: number): Statement => {
      if (i === head.length - 1 && i > last && statement.kind === "expressionStatement") {
        if (statement.expression.kind !== "callExpression")
          throw new Error("A region's request holds no call.");
        return {
          ...statement,
          expression: {
            ...statement.expression,
            arguments: statement.expression.arguments.map((argument) =>
              argument.kind === "namedArgument"
                ? { ...argument, value: otherValue(argument.value) ?? argument.value }
                : argument,
            ),
          },
        };
      }
      // (a stub, past `exit`: its one `return` of a literal)
      if (i > exitAt && statement.kind === "functionDeclaration") {
        const [returned] = statement.body.statements;
        if (returned?.kind !== "returnStatement" || returned.value === null)
          throw new Error("A stub returns no value.");
        const value = otherValue(returned.value) ?? returned.value;
        return { ...statement, body: { ...statement.body, statements: [{ ...returned, value }] } };
      }
      return statement;
    };
    const call = head.at(-1)!;
    const request = (statements: readonly Statement[]): RegionalRequest => ({
      file: { ...file, program: { ...file.program, statements } },
      globals: [...region.globals],
      copies: [],
      call: head.length - 1 > last ? call.span.start.offset : null,
    });
    const root = { files: [], options: { globals: [...region.globals] } };
    const before = inside(
      regionalOutput(root, request(statements), () => {}),
      length,
    );
    const after = inside(
      regionalOutput(root, request(statements.map((statement, i) => vary(statement, i))), () => {}),
      length,
    );
    if (JSON.stringify(before) !== JSON.stringify(after))
      differing.push(`request ${regions.indexOf(region)}`);
  }
  return differing;
}
