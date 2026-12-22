import type { ScalarTypeName } from "../../../ast.js";
import {
  argumentPlace,
  bareReturnMessage,
  declaredWhole,
  defaultPlace,
  endMessage,
  parameterFix,
  resultPlace,
  returnFix,
  type TransferPlace,
  type Visits,
} from "../../../store-fixes.js";
import { NULL_TYPE, scalar, type StaticType, union } from "../../../static-types.js";
import { typeFromAnnotation } from "../../../static-types/annotations.js";
import { type PlainKind, VALUE_KINDS } from "../../../values/value-kinds.js";
import type { SourceSite } from "../../graph.js";
import type { ItemTag } from "../items.js";
import { transferOf } from "../result.js";
import type { Diagnosed } from "./code-forms.js";
import type { MessageSource } from "./site.js";
import { collectionBeside } from "./storage.js";
import { storeFix, type StoreRule } from "./stores.js";
import { described, known } from "./words.js";

/**
 * Today's error (`src/store-fixes.ts`; V30 §§11, 17) at a whole value given as an argument, a default or a returned
 * value into a written type, a bare `return` and a function's end, as its binding recorded it (`transferOf`); the
 * route's own fix for a collection or an object value and where today's declares `= ...` or a collection beside another
 * type (V30 §13; ruling 55764 (c)). `null` for any other store.
 */
export function transferMessage(
  rule: StoreRule,
  kinds: readonly ItemTag[],
  text: string,
  at: SourceSite,
  source: MessageSource,
  diagnosed: Diagnosed,
): string | null {
  const transfer = transferOf(at);
  if (transfer === undefined || !rule.written || rule.steps.length > 0) return null;
  const said = (place: TransferPlace, fix: (value: StaticType) => string | null): string => {
    const value = valueType(kinds);
    const today = value === null ? null : fix(value);
    return `${place.subject}, so it cannot ${place.verb} ${described(kinds)}.${
      today ?? storeFix(rule, kinds, text, at, source, diagnosed, true)
    }`;
  };
  const fn = transfer.fn.name.name;
  if (!("parameter" in transfer)) {
    const written = transfer.fn.returnTypeAnnotation;
    if (written === null) return null;
    const declared = typeFromAnnotation(written);
    if (transfer.kind === "bare") return bareReturnMessage(fn, declared);
    if (transfer.kind === "end") return endMessage(fn, declared);
    return said(resultPlace(fn, declared), (value) => returnFix(declared, value));
  }
  const { parameter, value: written } = transfer;
  if (parameter.typeAnnotation === null) return null;
  const declared = typeFromAnnotation(parameter.typeAnnotation);
  const fix = (value: StaticType): string | null => {
    if (collectionBeside(union([declared, value]))) return null;
    // (the shared printer's visits, charged as the message's own work)
    const visits: Visits = { count: 0 };
    const today = parameterFix(parameter, declared, value, written, visits);
    source.charge(visits.count);
    return declaredWhole(parameter) || !today.includes("declare the parameter as") ? today : null;
  };
  return said(
    transfer.kind === "default"
      ? defaultPlace(parameter.name.name, declared)
      : argumentPlace(fn, parameter.name.name, declared),
    fix,
  );
}

/**
 * Kinds as the type today's fixes take, where each is a scalar, a kind without parts (a range, a speaker, …) or null;
 * `null` where one is a collection or an object, whose fix stays the route's own: the kinds hold no element type (#4016,
 * ruling 55764 (c)).
 */
function valueType(kinds: readonly ItemTag[]): StaticType | null {
  const types: StaticType[] = [];
  for (const kind of known(kinds)) {
    if (kind === "null") {
      types.push(NULL_TYPE);
      continue;
    }
    const held = VALUE_KINDS[kind].type;
    if (held === "parts") return null;
    if (held === "scalar") {
      // EVIDENCE: invariant: a value kind held as `scalar` is named by its scalar type's name (`VALUE_KINDS`).
      const name = kind as ScalarTypeName;
      types.push(scalar(name));
    } else {
      // EVIDENCE: invariant: a value kind held as `kind` is a plain kind, `StaticType`'s own (`VALUE_KINDS`).
      const plain = kind as Exclude<PlainKind, "null">;
      types.push({ kind: plain });
    }
  }
  return types.length === 0 ? null : union(types);
}
