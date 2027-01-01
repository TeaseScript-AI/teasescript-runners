import { FORM_OPTIONS, isChoiceAsk, requiredAskOptionNames } from "../../ask-options.js";
import { IMAGE_REQUEST_OPTIONS } from "../../image-input.js";
import { type PlanValidationError, isRecord, planError } from "../validation-support.js";
import type { InstructionSummary } from "./instruction-summary.js";

interface RequestKeys {
  readonly admitted: ReadonlySet<string>;
  readonly required: readonly string[];
}

const FORM_REQUEST: RequestKeys = {
  admitted: new Set(FORM_OPTIONS),
  required: requiredAskOptionNames("form"),
};
const IMAGE_REQUEST: RequestKeys = {
  admitted: new Set(["message", ...IMAGE_REQUEST_OPTIONS]),
  required: [],
};

/** The fields of the plain store lowering writes a request or options list with: no flag that checks or replaces it. */
const PLAIN_STORE_FIELDS: ReadonlySet<string> = new Set([
  "kind",
  "temporaryId",
  "value",
  "expectBoolean",
  "span",
]);

/**
 * A prepared interaction's speaker, request and options temporaries each have one producer (`summary.producers`) of
 * the kind lowering writes: a `prepareInteractionSpeaker`; for a form or image request, a plain store of an object of
 * its keys; for a choice ask, a plain store of a list of one element per value. Order is not read here.
 */
export function validateCanonicalPreparedInteractions(
  instructions: readonly unknown[],
  summary: InstructionSummary,
  errors: PlanValidationError[],
): void {
  const producerOf = (temporaryId: unknown): number | null => {
    if (!Number.isSafeInteger(temporaryId)) return null;
    // EVIDENCE: validation: Number.isSafeInteger proved the numeric temporary ID above.
    const producers = summary.producers.get(temporaryId as number) ?? [];
    return producers.length === 1 ? producers[0]! : null;
  };
  const onlyProducer = (temporaryId: unknown): Record<string, unknown> | null => {
    const at = producerOf(temporaryId);
    const producer = at === null ? undefined : instructions[at];
    return isRecord(producer) ? producer : null;
  };
  const plainStores = new Map<number, boolean>();
  const storedValue = (temporaryId: unknown, kind: string): Record<string, unknown> | null => {
    const at = producerOf(temporaryId);
    const producer = at === null ? undefined : instructions[at];
    if (at === null || !isRecord(producer)) return null;
    let plain = plainStores.get(at);
    if (plain === undefined) {
      plain =
        producer.kind === "storeTemporary" &&
        producer.expectBoolean === false &&
        Object.keys(producer).every((field) => PLAIN_STORE_FIELDS.has(field));
      plainStores.set(at, plain);
    }
    return plain && isRecord(producer.value) && producer.value.kind === kind
      ? producer.value
      : null;
  };
  instructions.forEach((instruction, index) => {
    if (
      !isRecord(instruction) ||
      instruction.kind !== "interaction" ||
      !Object.hasOwn(instruction, "speakerTemporary")
    )
      return;
    const path = `$.instructions[${index}]`;
    if (onlyProducer(instruction.speakerTemporary)?.kind !== "prepareInteractionSpeaker")
      errors.push(
        planError(
          "TSC002",
          "A prepared interaction's speaker has one producer, a prepareInteractionSpeaker.",
          `${path}.speakerTemporary`,
        ),
      );
    const ui = instruction.preparedUi;
    if (!isRecord(ui)) return;
    if (typeof ui.kind === "string" && isChoiceAsk(ui.kind)) {
      const options = storedValue(ui.optionsTemporary, "list");
      if (
        options === null ||
        !Array.isArray(options.elements) ||
        !Array.isArray(ui.values) ||
        options.elements.length !== ui.values.length
      )
        errors.push(
          planError(
            "TSC002",
            "A prepared options list has one producer, a list store of one element per value.",
            `${path}.preparedUi.optionsTemporary`,
          ),
        );
      return;
    }
    const keys = ui.kind === "image" ? IMAGE_REQUEST : ui.kind === "form" ? FORM_REQUEST : null;
    if (keys === null) return;
    const request = storedValue(ui.requestTemporary, "object");
    // More properties than admitted keys repeat or add one; the bound keeps each consumer's read small.
    const names =
      request !== null &&
      Array.isArray(request.properties) &&
      request.properties.length <= keys.admitted.size
        ? request.properties.map((property: unknown) =>
            isRecord(property) ? property.name : undefined,
          )
        : null;
    if (
      names === null ||
      !names.every((name) => typeof name === "string" && keys.admitted.has(name)) ||
      !keys.required.every((name) => names.includes(name))
    )
      errors.push(
        planError(
          "TSC002",
          "A prepared request has one producer, an object store of the request's keys.",
          `${path}.preparedUi.requestTemporary`,
        ),
      );
  });
}
