import type { DurationLiteral, NumberLiteral, Program } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import { CALENDAR_UNIT_FACTS, DURATION_UNIT_MILLISECONDS } from "../duration.js";
import type { Parser } from "../parser.js";
import { syntaxNodes } from "./syntax-nodes.js";

type AmountLiteral = NumberLiteral | DurationLiteral;

/**
 * How much one unit counts in its own part: milliseconds for exact units, days or months for calendar units. An exact
 * `d` or `w` counts days here too: one too long in milliseconds alone passes, and the plan's validation refuses it.
 */
const UNIT_MILLISECONDS: ReadonlyMap<string, number> = new Map([
  ...Object.entries(DURATION_UNIT_MILLISECONDS),
  ...Object.entries(CALENDAR_UNIT_FACTS).map(([unit, { count }]): [string, number] => [
    unit,
    count,
  ]),
]);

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
  if (literal.kind === "numberLiteral") return Number.isFinite(literal.value);
  const { value } = literal.amount;
  // (an amount that is not finite itself is the number literal's error)
  return (
    !Number.isFinite(value) || Number.isFinite(value * (UNIT_MILLISECONDS.get(literal.unit) ?? 1))
  );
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
