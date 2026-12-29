import type { Expression } from "../../../ast.js";
import type { Answers } from "../answers.js";
import { propertyStep } from "../projection-steps.js";
import { nodeOf, siteKey, unwrap, type SliceIndex } from "./slice-index.js";

/** A cell reserved before the pass, as its literal's answer gives it (`Answers.literalCell`, `reserved`). */
export type ReservedCell =
  NonNullable<
    Extract<ReturnType<Answers["literalCell"]>, { readonly kind: "fit" | "none" }>["reserved"]
  > extends ReadonlyMap<string, infer Cell>
    ? Cell
    : never;

/**
 * #4551: each literal cell the analysis reserved before its pass, by its value's expression, as the literal holding it
 * answers at the cell's one step (`Answers.literalCell`). Asked only where the analysis reserved a cell
 * (`Answers.reservesCells`), so a script without one asks nothing more.
 */
export function reservedCells(
  answers: Answers,
  index: SliceIndex,
): ReadonlyMap<Expression, ReservedCell> {
  const found = new Map<Expression, ReservedCell>();
  if (!answers.reservesCells) return found;
  for (const literal of index.expressions) {
    answers.messageWork(1);
    if (
      literal.kind !== "listLiteral" &&
      literal.kind !== "dictLiteral" &&
      literal.kind !== "objectLiteral"
    )
      continue;
    const cells =
      literal.kind === "listLiteral"
        ? literal.elements
        : literal.kind === "dictLiteral"
          ? literal.entries.map((entry) => entry.value)
          : literal.properties.length === 1
            ? [literal.properties[0]!.value]
            : [];
    if (cells.length === 0) continue;
    const step =
      literal.kind === "objectLiteral" ? propertyStep(literal.properties[0]!.name.name) : "element";
    const answer = answers.literalCell(nodeOf(answers, index, literal), [step]);
    if ((answer.kind !== "fit" && answer.kind !== "none") || answer.reserved === undefined)
      continue;
    const file = index.fileOf(literal);
    for (const cell of cells) {
      const reserved = answer.reserved.get(siteKey(file, unwrap(cell).span));
      if (reserved !== undefined) found.set(unwrap(cell), reserved);
    }
  }
  return found;
}
