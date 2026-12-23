import type { SourceSite } from "../../../graph.js";
import type { DiagnosticRule, Obligation } from "../../result.js";

/** Obligations of parts of one whole outside value. They share its warning, never its check. */
export const outsideParts = new WeakSet<Obligation>();

/**
 * The load with a default that a store warning's value is, as the checker's definitions prove it (#1468, `loadOrigin`):
 * it serves the fix that names that load. A value of any other source has none.
 */
export interface StoreOrigin {
  readonly load: SourceSite;
  /** The variable holding it. */
  readonly holder: string;
  /** The way from it to the place's property, as its key's steps (`element`, `entry`, a property's step). */
  readonly path: readonly string[];
}

/**
 * Each proved store rule's origin, by the rule object the consumers made for its one warning: beside the published
 * diagnostic, never in it, so a record holds nothing its message does not show. A rule copied or rebuilt has none.
 */
const origins = new WeakMap<DiagnosticRule, StoreOrigin>();

/** Records `origin` for `rule`, a rule made for one warning. */
export function proveOrigin(rule: DiagnosticRule, origin: StoreOrigin): void {
  origins.set(rule, origin);
}

/** The load proved for `rule`, else `undefined`, also where its value has another source. */
export function originOf(rule: DiagnosticRule): StoreOrigin | undefined {
  return origins.get(rule);
}
