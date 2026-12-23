import { writtenConstant } from "../../written-constant.js";
import type { PlaceId } from "../graph.js";
import type { AnalysisInput } from "./region/input.js";

/**
 * Whether `place` is a constant as written (`writtenConstant`). It gives no kind: the analysis reads an identity call
 * as its argument in parentheses, so `-id(5)` is one too, whose kind other calls may widen (V30 §11).
 */
export function isConstantAt(program: AnalysisInput, place: PlaceId): boolean {
  program.work.charge("indexSteps");
  const { site, kind } = program.place(place);
  if (site === null || kind.kind !== "value") return false;
  const written = program.syntaxAt(site);
  return (
    written !== null && writtenConstant(written, () => program.work.charge("indexSteps")) !== null
  );
}
