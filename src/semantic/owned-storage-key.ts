import type { Expression } from "../ast.js";
import { staticText } from "../expression-children.js";
import type { SemanticValidator } from "../semantic.js";
import { semanticCode } from "./diagnostics.js";

/**
 * Whether the written key of a `save`, `delete` or `load` is the one the language owns, `"lastVersion"` (#9524), which
 * is refused. After such a `load` the types wait, since what it would give, and so its `default:`, needs no advice.
 */
export function reportOwnedKey(
  validator: SemanticValidator,
  key: Expression,
  use: "change" | "load",
): boolean {
  if (staticText(key) !== "lastVersion") return false;
  validator.report(
    semanticCode.ownedStorageKey,
    use === "load"
      ? "The version of a player's save is read without 'load', as in 'lastVersion < \"2.0.0\"'. For a value of your own, use another key."
      : "TeaseScript keeps the key 'lastVersion' for the version of a player's save, which a script cannot save yet. Use another key.",
    key.span,
    use === "change",
  );
  return true;
}
