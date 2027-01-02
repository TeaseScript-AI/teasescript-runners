/** What is told of each fault: an error, a warning, or nothing (ADR 0044, rules 2 to 5 and 9). */
import type { Diagnostic } from "../../../diagnostics.js";
import { createDiagnostic } from "../../../diagnostics.js";
import type { SourceSpan } from "../../../source.js";
import type { Broken, Fault } from "../faults/fault.js";

/** Whether a play comes to a fault: it does, none does, or nobody can tell. */
export type Comes = "comes" | "never" | "cannot tell";
export type Severity = "error" | "warning";
export interface Told {
  readonly file: number;
  readonly diagnostic: Diagnostic;
}

const severityOf = ({ weight, isUncalled }: Fault, comes: Comes): Severity | null => {
  if (weight === "sure") return isUncalled ? "warning" : "error";
  if (isUncalled || weight === "unknown") return "warning";
  if (comes === "never") return null;
  return weight === "playsOn" || comes === "cannot tell" ? "warning" : "error";
};

export function told(
  faults: readonly Fault[],
  broken: readonly Broken[],
  answers: ReadonlyMap<Fault, Comes>,
): readonly Told[] {
  const once = new Map<string, Told>();
  const tell = (
    own: Pick<Fault, "name">,
    severity: Severity,
    file: number,
    span: SourceSpan,
    text: string,
  ): void => {
    // (a line that is read in two bodies says the same once)
    const key = `${file} ${span.start.offset} ${span.end.offset} ${own.name}`;
    const had = once.get(key);
    if (had === undefined || (had.diagnostic.severity === "warning" && severity === "error"))
      once.set(key, { file, diagnostic: createDiagnostic(severity, "TSV041", text, span) });
  };
  for (const fault of faults) {
    const severity = severityOf(fault, answers.get(fault) ?? "cannot tell");
    const { body, span } = fault.step;
    if (severity !== null) tell(fault, severity, body.file, span, fault.text);
  }
  for (const { body, isUncalled } of broken) {
    const text = `'${body.name}' can end without returning a value.`;
    tell({ name: "end" }, isUncalled ? "warning" : "error", body.file, body.node.span, text);
  }
  return [...once.values()].sort(inOrder);
}
const inOrder = (a: Told, b: Told): number =>
  a.file - b.file || a.diagnostic.span.start.offset - b.diagnostic.span.start.offset;
