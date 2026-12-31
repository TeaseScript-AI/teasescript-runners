import type { DurationLiteral, NumberLiteral, Program } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import { CALENDAR_UNIT_FACTS, DURATION_UNIT_MILLISECONDS } from "../duration.js";
import type { Parser } from "./statement-parser.js";
import { syntaxNodes } from "./syntax-nodes.js";

type AmountLiteral = NumberLiteral | DurationLiteral;

const MESSAGES: Readonly<Record<AmountLiteral["kind"], string>> = {
  numberLiteral: "Numeric literal must evaluate to a finite number.",
  durationLiteral:
    "Duration literal must evaluate to a finite number of milliseconds, days, or months.",
};

/** `literal`, just read, noted for `nonFiniteDiagnostics` where it has an error of its own: `1e306 h`, not `1e999 h`. */
export function amountLiteral<T extends AmountLiteral>(parser: Parser, literal: T): T {
  if (!finite(literal)) parser.shared.nonFiniteLiterals.add(literal);
  return literal;
}

function finite(literal: AmountLiteral): boolean {
  // (one that reads as no number, such as `1e` or `2.0.0`, has the lexer's error)
  if (literal.kind === "numberLiteral") return literal.value !== Infinity;
  const { value } = literal.amount;
  const count = literal.calendar
    ? CALENDAR_UNIT_FACTS[literal.unit].count
    : DURATION_UNIT_MILLISECONDS[literal.unit];
  // (an amount that is not finite itself is the number literal's error)
  return !Number.isFinite(value) || Number.isFinite(value * count);
}

/**
 * The errors of the `noted` literals that `program` holds, in source order. A speculation reads a literal that another
 * parse reads again, and recovery drops some it read, so a noted literal is not always one of the program's.
 */
export function nonFiniteDiagnostics(
  program: Program,
  noted: ReadonlySet<unknown>,
): readonly Diagnostic[] {
  if (noted.size === 0) return [];
  const held: AmountLiteral[] = [];
  for (const node of syntaxNodes(program)) {
    if (!noted.has(node)) continue;
    // EVIDENCE: invariant: only `amountLiteral` notes a literal.
    held.push(node as AmountLiteral);
  }
  return held
    .sort((left, right) => left.span.start.offset - right.span.start.offset)
    .map(({ kind, span }) =>
      createDiagnostic(DiagnosticSeverity.Error, "TSC001", MESSAGES[kind], span),
    );
}
