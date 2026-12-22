// The syntax evidence of an ask, built from the source alone.

import type { CallExpression, DictLiteral, Expression, InteractionExpression } from "../ast.js";
import { staticText, unwrap } from "../expression-children.js";
import type {
  PlaceId,
  SyntaxEvidence,
  ChoiceElementEvidence,
  ChoiceObjectEvidence,
  ChoiceOptionEvidence,
  FormFieldEvidence,
  FormFieldSyntax,
} from "./graph.js";

/**
 * What the source says about an ask beyond its operands' types. `placeOf` gives the value place of a node the walk
 * visited, and throws for any other: call this after the ask's operands are walked. `toggleDicts` is the ask's file's
 * `toggleDictAsks`.
 */
export function interactionEvidence(
  expression: InteractionExpression,
  placeOf: (node: Expression) => PlaceId,
  toggleDicts: ReadonlySet<InteractionExpression>,
): SyntaxEvidence | undefined {
  if (expression.interactionKind === "form")
    return toggleDicts.has(expression)
      ? { kind: "toggleDict", cancellable: formCancellable(expression) }
      : formEvidence(expression, placeOf);
  if (expression.interactionKind !== "choice") return undefined;
  const property = (
    literal: Extract<Expression, { kind: "objectLiteral" }>,
    key: string,
  ): Expression | undefined =>
    literal.properties.find((candidate) => candidate.name.name === key)?.value;
  /** A written choice object's `value` and `text` places. */
  const choiceObject = (
    literal: Extract<Expression, { kind: "objectLiteral" }>,
  ): ChoiceObjectEvidence => {
    const value = property(literal, "value");
    const text = property(literal, "text");
    return {
      value: value === undefined ? null : placeOf(value),
      text: text === undefined ? null : placeOf(text),
    };
  };
  const element = (node: Expression): ChoiceElementEvidence => {
    const content = unwrap(node);
    return {
      place: placeOf(node),
      object: content.kind === "objectLiteral" ? choiceObject(content) : null,
    };
  };
  return {
    kind: "choice",
    options: expression.options.map((option): ChoiceOptionEvidence => {
      const content = unwrap(option.expression);
      return {
        label:
          option.value === null
            ? null
            : option.value.kind === "identifier"
              ? "string"
              : option.value.numericType === "integer"
                ? "integer"
                : "number",
        content:
          content.kind === "listLiteral" || content.kind === "setLiteral"
            ? {
                kind: content.kind === "listLiteral" ? "list" : "set",
                elements: content.elements.map(element),
              }
            : content.kind === "objectLiteral"
              ? { kind: "object", object: choiceObject(content) }
              : { kind: "other" },
      };
    }),
  };
}

/**
 * An `askForm`'s fields written in place as an object, or its entries as a dict whose keys are written as text, each as
 * its source shows it (`null` for fields written otherwise), and whether it may be cancelled (V30 §20).
 */
function formEvidence(
  expression: InteractionExpression,
  placeOf: (node: Expression) => PlaceId,
): Extract<SyntaxEvidence, { readonly kind: "form" }> {
  const named = (name: string) =>
    expression.formArguments.find((argument) => argument.name.name === name)?.value;
  const fields = named("fields");
  const object = fields === undefined ? undefined : unwrap(fields);
  const field = (name: string, value: Expression): FormFieldEvidence => ({
    ...formFieldSyntax(name, value),
    value: placeOf(value),
  });
  const keys = object?.kind === "dictLiteral" ? dictEntryNames(object) : null;
  return {
    kind: "form",
    fields:
      object?.kind === "objectLiteral"
        ? object.properties.map((property) => field(property.name.name, property.value))
        : null,
    entries:
      object?.kind === "dictLiteral" && keys !== null
        ? object.entries.map((entry, at) => field(keys[at]!, entry.value))
        : null,
    cancellable: formCancellable(expression),
  };
}

/** The keys of a dict written in place, each written as text; `null` where one is not. */
export function dictEntryNames(dict: DictLiteral): readonly string[] | null {
  const keys: string[] = [];
  for (const entry of dict.entries) {
    const key = staticText(entry.key);
    if (key === undefined) return null;
    keys.push(key);
  }
  return keys;
}

/** Whether a form may answer `null` (V30 §20): `cancel:` written, or `onTimeout:` written other than as `"submit"`. */
function formCancellable(expression: InteractionExpression): boolean {
  const named = (name: string) =>
    expression.formArguments.find((argument) => argument.name.name === name)?.value;
  const onTimeout = named("onTimeout");
  return (
    named("cancel") !== undefined || (onTimeout !== undefined && staticText(onTimeout) !== "submit")
  );
}

/** An `askForm` field written in place as `name: value`, as its source shows it. */
export function formFieldSyntax(name: string, value: Expression): FormFieldSyntax {
  const written = unwrap(value);
  const descriptor = written.kind === "objectLiteral" ? written : null;
  const property = (key: string) =>
    descriptor?.properties.find((candidate) => candidate.name.name === key)?.value;
  const type = property("type");
  const optional = property("optional");
  const unset = optional === undefined ? undefined : unwrap(optional);
  const options = written.kind === "listLiteral" ? written : property("options");
  return {
    name,
    type: type === undefined ? null : (staticText(type) ?? null),
    typed: type !== undefined,
    options: options !== undefined,
    list: written.kind === "listLiteral",
    cycle: options === undefined ? null : cycleKinds(unwrap(options)),
    optional: unset !== undefined && !(unset.kind === "booleanLiteral" && !unset.value),
  };
}

/** The kinds a cycle's options written in place return (V30 §19, §20), each once, or `null` where one is not shown. */
function cycleKinds(options: Expression): FormFieldSyntax["cycle"] {
  if (options.kind !== "listLiteral") return null;
  const kinds = new Set<LiteralKind>();
  for (const element of options.elements) {
    const option = unwrap(element);
    const returned =
      option.kind === "objectLiteral"
        ? (
            option.properties.find((property) => property.name.name === "value") ??
            option.properties.find((property) => property.name.name === "text")
          )?.value
        : option;
    const kind = returned === undefined ? null : literalStart(unwrap(returned));
    if (kind === null) return null;
    kinds.add(kind);
  }
  return kinds.size === 0 ? null : [...kinds];
}

type LiteralKind = NonNullable<FormFieldSyntax["cycle"]>[number];

/** The kind an option written as a literal returns, else `null`. */
function literalStart(start: Expression): LiteralKind | null {
  if (start.kind === "booleanLiteral") return "boolean";
  if (start.kind === "numberLiteral") return start.numericType === "integer" ? "integer" : "number";
  return start.kind === "stringLiteral" ? "text" : null;
}

/** An `askImage`'s evidence: skippable unless its `allowSkip:` is left out or written `false` (V30 §20). */
export function imageEvidence(
  call: CallExpression,
): Extract<SyntaxEvidence, { readonly kind: "image" }> {
  const skip = call.arguments.find(
    (argument) => argument.kind === "namedArgument" && argument.name.name === "allowSkip",
  );
  const written = skip === undefined ? undefined : unwrap(skip.value);
  return {
    kind: "image",
    skippable: written !== undefined && (written.kind !== "booleanLiteral" || written.value),
  };
}
