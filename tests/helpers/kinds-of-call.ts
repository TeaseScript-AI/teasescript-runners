import assert from "node:assert/strict";

import type { Expression, Program, Statement } from "../../src/ast.js";
import { compileProjectWithBackend } from "../../src/compiler.js";
import {
  expressionParts,
  handlerBlocks,
  nestedStatements,
  statementExpressions,
} from "../../src/expression-children.js";
import type { InstructionPlan, TypePlan } from "../../src/plan/model.js";
import type { SourceSpan } from "../../src/source.js";
import { NO_CORE_CHECKS, type TypeAnalysisBackend } from "../../src/type-inference/backend.js";
import type { Script } from "./runtime/emitted-play.js";

// The plan of a script whose functions have calls of several kinds, each filled in by hand: no type analysis runs.

/** One entry for each kind of call, by its number: `undefined` for a kind the plan's groups leave out. */
type ByKind<T> = readonly (T | undefined)[];

/** What the calls of a script bring to its functions, and what that chooses in them. */
export interface KindsOfCall {
  /** How many kinds of call each such function has, by its name. */
  readonly counts: Readonly<Record<string, number>>;
  /** The kind of each call to one, by the call's text, which the script holds once. */
  readonly kinds: Readonly<Record<string, number | readonly number[]>>;
  /** The type a value has to have, `null` for any, by the text around `«it»`, which the script holds once. */
  readonly checks?: Readonly<Record<string, ByKind<TypePlan | null>>>;
  /** The type a `fromJson` reads its JSON as, by the call's text, which the script holds once. */
  readonly readers?: Readonly<Record<string, ByKind<TypePlan>>>;
}

/** The plan of `script`, which knows the host globals `globals`, with the kinds, checks and readers `given` alone. */
export function planByCall(
  script: Script,
  given: KindsOfCall,
  globals: readonly string[] = [],
): InstructionPlan {
  const files = typeof script === "string" ? [{ path: "main.tease", source: script }] : script;
  const backend: TypeAnalysisBackend = {
    name: "core",
    analyze(request) {
      const programs = request.files.map(({ program }) => program);
      const sources = files.map(({ source }) => source);
      const at = (text: string): Expression => expressionAt(programs, sources, text);
      const callAt = (text: string) => {
        const call = at(`«${text}»`);
        assert.ok(call.kind === "callExpression", `${text} is a call`);
        return call;
      };
      const functions = programs
        .flatMap(({ statements }) => statements)
        .filter((statement) => statement.kind === "functionDeclaration");
      const calls = {
        counts: new Map(
          Object.entries(given.counts).map(([name, count]) => [
            functions.find((each) => each.name.name === name)!,
            count,
          ]),
        ),
        kinds: new Map(Object.entries(given.kinds).map(([text, kind]) => [callAt(text), kind])),
        checks: new Map(
          Object.entries(given.checks ?? {}).map(([text, types]) => [
            at(text),
            {
              byCall: grouped(types).map(({ kinds, type }) => ({
                kinds,
                check: type === null ? null : { type, place: "the value" },
              })),
            },
          ]),
        ),
      };
      const expected = new Map(
        Object.entries(given.readers ?? {}).map(([text, types]) => [
          callAt(text),
          { byCall: grouped(types) },
        ]),
      );
      return {
        checked: {
          diagnostics: programs.map(() => []),
          runtimeChecks: new Map(),
          formShapes: new Map(),
          ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
          unreachable: new Set(),
          speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
          storageTypes: [],
          known: () => undefined,
          coreChecks: { ...NO_CORE_CHECKS, calls, expected },
        },
        facts: () => {
          throw new Error("no type analysis ran");
        },
      };
    },
  };
  const { plan, diagnostics } = compileProjectWithBackend(
    files,
    { globals: [...globals] },
    backend,
  );
  assert.ok(plan !== null, JSON.stringify(diagnostics));
  return plan;
}

/** The kinds of each type, a kind without one left out. */
function grouped<T>(types: ByKind<T>): { readonly kinds: readonly number[]; readonly type: T }[] {
  const groups = new Map<T, number[]>();
  types.forEach((type, kind) => {
    if (type !== undefined) groups.set(type, [...(groups.get(type) ?? []), kind]);
  });
  return [...groups].map(([type, kinds]) => ({ kinds, type }));
}

/** The one expression at `«it»` in `text`, which stands once in `sources`. */
function expressionAt(
  programs: readonly Program[],
  sources: readonly string[],
  text: string,
): Expression {
  const [before = "", value = "", after = ""] = text.split(/[«»]/u);
  const whole = before + value + after;
  const found = programs.flatMap((program, file) => {
    const start = sources[file]!.indexOf(whole);
    if (start === -1) return [];
    assert.equal(sources[file]!.indexOf(whole, start + 1), -1, `${text} stands once`);
    const from = start + before.length;
    return [...expressionsOf(program.statements)].filter(
      ({ span }) => span.start.offset === from && span.end.offset === from + value.length,
    );
  });
  assert.equal(found.length, 1, `${text} is one expression`);
  return found[0]!;
}

/** Every expression of `statements`, of functions and blocks in them too. */
function* expressionsOf(statements: readonly Statement[]): Generator<Expression, void, undefined> {
  const within = function* (
    expressions: readonly Expression[],
  ): Generator<Expression, void, undefined> {
    for (const expression of expressions) {
      yield expression;
      yield* within(expressionParts(expression));
      for (const block of handlerBlocks(expression)) yield* expressionsOf(block.statements);
    }
  };
  for (const statement of statements) {
    // (a `+=` or a `-=` reads its target)
    if (statement.kind === "assignmentStatement" && statement.operator !== "=")
      yield statement.target;
    yield* within(statementExpressions(statement));
    if (statement.kind === "functionDeclaration") {
      yield* within(statement.parameters.flatMap(({ defaultValue }) => defaultValue ?? []));
      yield* expressionsOf(statement.body.statements);
    }
    yield* expressionsOf(nestedStatements(statement));
    for (const block of handlerBlocks(statement)) yield* expressionsOf(block.statements);
  }
}

/** The line of `source` that holds `span`, with `«»` around what it spans. */
export function markedLine(source: string, span: SourceSpan): string {
  const { start, end } = span;
  const from = source.lastIndexOf("\n", start.offset - 1) + 1;
  const to = source.indexOf("\n", end.offset);
  const text = `${source.slice(from, start.offset)}«${source.slice(start.offset, end.offset)}»`;
  return `${text}${source.slice(end.offset, to === -1 ? undefined : to)}`.trim();
}
