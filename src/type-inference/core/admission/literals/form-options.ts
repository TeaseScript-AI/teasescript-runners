import type { PlaceId } from "../../../graph.js";
import type { Admission } from "../../admission.js";

/**
 * Whether a literal is the options of an `askForm` field written in place (V30 §20), its fields an object's properties
 * or a dict's entries: a list or set written as its descriptor's `options:`, or a list written as the field. Its
 * elements are buttons, which may give values of different types, and no place keeps the collection.
 */
export function isFormOptions(admission: Admission, literal: PlaceId): boolean {
  const { program, definitions } = admission.pass;
  const kindOf = (value: PlaceId): string | null => {
    const { kind } = program.place(value);
    return kind.kind === "value" ? kind.node : null;
  };
  const cellOf = (value: PlaceId): PlaceId | undefined =>
    definitions.byValue
      .get(value)
      ?.find((d) => d.kind === "whole" && program.cellOwner.has(d.place))?.place;
  const isFields = (value: PlaceId): boolean =>
    ["objectLiteral", "dictLiteral"].includes(kindOf(value) ?? "") &&
    program.consumersOf.get(value)?.some((use) => {
      const ask = use.kind === "part" ? program.opOf.get(use.result) : undefined;
      return (
        ask?.kind === "operation" &&
        ask.evidence?.kind === "form" &&
        ask.named.some((argument) => argument.name === "fields" && argument.value === value)
      );
    }) === true;
  const written = kindOf(literal);
  if (written !== "listLiteral" && written !== "setLiteral") return false;
  const cell = cellOf(literal);
  if (cell === undefined) return false;
  const { owner } = program.cellOwner.get(cell)!;
  if (isFields(owner)) return written === "listLiteral";
  const { kind } = program.place(cell);
  const field =
    kind.kind === "property" && kind.name === "options" && kindOf(owner) === "objectLiteral"
      ? cellOf(owner)
      : undefined;
  return field !== undefined && isFields(program.cellOwner.get(field)!.owner);
}
