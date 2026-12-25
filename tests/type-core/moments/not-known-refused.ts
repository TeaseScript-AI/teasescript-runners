import type { FormFieldSyntax } from "../../../src/type-inference/graph.js";
import { NULL } from "../../../src/type-inference/core/narrowing/kind-bits.js";
import {
  isOnly,
  mayBe,
  namedKinds,
  type Value,
  type Values,
} from "../../../src/type-inference/core/moments/values.js";

/**
 * What the type check of this repository refuses, so that nobody can read "not known" as "known" by forgetting to ask.
 * Nothing runs it: a line that begins to compile makes its `@ts-expect-error` an error.
 */
export function refused(values: Values, value: Value, type: Value, field: FormFieldSyntax): Value[] {
  // @ts-expect-error Its kinds are all of them only where the value is known.
  const isNull = value.kinds === NULL;
  // @ts-expect-error The same, taken out of it.
  const { bare } = value;
  // @ts-expect-error Of a type that is held as a value too: a bare `list` takes any element.
  if (value.known && (value.kinds & type.kinds) === 0) return [];
  // @ts-expect-error Asking whether it is `unknown` leaves data from outside.
  if (!value.unknown && value.kinds === 0) return [];
  // @ts-expect-error Asking whether it is data from outside leaves `unknown`, which names no kinds.
  if (!value.outside && namedKinds(value) === 0) return [];
  // @ts-expect-error That no value comes needs its reason; a value that is not there yet has none.
  const missing: Value = values.nothing;
  // @ts-expect-error `undeclared` is no reason why no value comes.
  const later = values.none("it is not declared yet");
  // @ts-expect-error That it is data from outside needs whose it is; what nobody followed is nobody's.
  const lost: Value = values.outside;
  // @ts-expect-error A field that is not written there says nothing of its `type:`.
  const typed = field.typed;
  return [missing, later, lost, isNull || bare === 0 || typed ? value : type];
}

/** The same questions, asked. */
export function asked(values: Values, value: Value, field: FormFieldSyntax): Value {
  if (isOnly(value, NULL) || !mayBe(value, NULL)) return value;
  if (value.known && value.kinds === 0) return values.none("no value passes the test");
  if (!value.unknown && namedKinds(value) === NULL) return values.outside === value ? value : values.of(NULL);
  return field.known && field.typed ? values.undeclared : values.unknown;
}
