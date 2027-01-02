import type { Statement } from "../ast.js";
import type { ControlOrigin, LoweringTrace, StatementRange } from "./lowering/compiler.js";

/** What reads a plan back as source: one in which each function stands once, so a statement has one range (`LoweringTrace`). */
export interface SourceTrace {
  readonly origins: ReadonlyMap<number, ControlOrigin>;
  readonly statements: ReadonlyMap<Statement, StatementRange>;
}

export function sourceTrace({ origins, statements }: LoweringTrace): SourceTrace {
  const ranges = new Map<Statement, StatementRange>();
  for (const range of statements) {
    if (ranges.has(range.statement))
      throw new TypeError("A plan that holds a function more than once was read back as source.");
    ranges.set(range.statement, range);
  }
  return { origins, statements: ranges };
}
