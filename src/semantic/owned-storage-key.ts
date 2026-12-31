import type { Expression } from "../ast.js";
import { staticText } from "../expression-children.js";
import type { SemanticValidator } from "../semantic.js";
import { semanticCode } from "./diagnostics.js";

/** Refuses a `save`, `load` or `delete` whose written key is the one the language owns, `"lastVersion"` (#9524). */
export function reportOwnedKey(validator: SemanticValidator, key: Expression): void {
  if (staticText(key) !== "lastVersion") return;
  validator.report(
    semanticCode.ownedStorageKey,
    "TeaseScript keeps the key 'lastVersion' for the version of a player's save, which a script cannot read or save yet. Use another key.",
    key.span,
    true,
  );
}
