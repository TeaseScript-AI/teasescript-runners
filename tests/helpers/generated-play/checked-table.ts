import {
  GENERATED_TABLE_FORMAT,
  GENERATED_TABLE_VERSION,
  type GeneratedPlace,
} from "../../../src/compiler/javascript/model.js";
import { captureExternalData } from "../../../src/external-data-capture.js";
import {
  instructionSourcePath,
  type InstructionPlan,
  type PlanSourceLocation,
} from "../../../src/plan/model.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";

// A generated table's check before its module loads (`loadPlay`).

/**
 * The table's places, once the table is shown to be one `loadPlay` reads, of `plan`:
 * captured as plain data (`captureExternalData`), its `format` and `version` theirs, its `planSha256` the plan's
 * (`validatedPlanSha256`), each place an instruction of the plan and its file, with a span of exactly six whole
 * positions. It reads nothing else of it.
 */
export function checkedTable(given: unknown, plan: InstructionPlan): readonly GeneratedPlace[] {
  const captured = captureExternalData(given, "table");
  if (!captured.ok)
    throw new TypeError(
      `A generated table must be plain data: ${captured.failure.kind} at ${captured.failure.path}.`,
    );
  const table = captured.value;
  if (typeof table !== "object" || table === null)
    throw new TypeError("A generated table must be an object.");
  if (!("format" in table) || table.format !== GENERATED_TABLE_FORMAT)
    throw new TypeError(`A generated table's format must be '${GENERATED_TABLE_FORMAT}'.`);
  if (!("version" in table) || table.version !== GENERATED_TABLE_VERSION)
    throw new TypeError(`A generated table's version must be ${GENERATED_TABLE_VERSION}.`);
  if (!("planSha256" in table) || table.planSha256 !== validatedPlanSha256(plan))
    throw new TypeError("A generated table must belong to the loaded plan (its planSha256).");
  if (!("places" in table)) throw new TypeError("A generated table must list its places.");
  const listed = table.places;
  if (!Array.isArray(listed)) throw new TypeError("A generated table must list its places.");
  return listed.map((place: unknown): GeneratedPlace => {
    if (
      typeof place !== "object" ||
      place === null ||
      !("instruction" in place) ||
      !("file" in place) ||
      !("span" in place) ||
      !isIndex(place.instruction, plan.instructions.length) ||
      !isIndex(place.file, plan.files.length)
    )
      throw new TypeError(
        "A generated table's place must name an instruction and a file of the plan.",
      );
    if (plan.files[place.file]!.path !== instructionSourcePath(plan, place.instruction))
      throw new TypeError("A generated table's place must name the file its instruction is in.");
    return { instruction: place.instruction, file: place.file, span: checkedSpan(place.span) };
  });
}

function isIndex(value: unknown, length: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < length;
}

/** A place's span: its six positions, each a whole number of at least 0. Whether it is the right span, plays show. */
function checkedSpan(span: unknown): PlanSourceLocation {
  if (typeof span !== "object" || span === null)
    throw new TypeError("A generated table's place must have a span.");
  if (Object.keys(span).length !== 6)
    throw new TypeError("A generated table's span must have exactly its six positions.");
  const position = (value: unknown, key: string): number => {
    if (!isIndex(value, Number.MAX_SAFE_INTEGER))
      throw new TypeError(`A generated table's span must have a position '${key}'.`);
    return value;
  };
  return {
    so: position("so" in span ? span.so : undefined, "so"),
    sl: position("sl" in span ? span.sl : undefined, "sl"),
    sc: position("sc" in span ? span.sc : undefined, "sc"),
    eo: position("eo" in span ? span.eo : undefined, "eo"),
    el: position("el" in span ? span.el : undefined, "el"),
    ec: position("ec" in span ? span.ec : undefined, "ec"),
  };
}
