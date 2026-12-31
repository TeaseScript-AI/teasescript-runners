import type { Expression } from "../ast.js";
import { staticText } from "../expression-children.js";
import { OWNED_STORAGE_KEY } from "../language-facts.js";
import type { SemanticValidator } from "../semantic.js";
import { semanticCode } from "./diagnostics.js";

/** Whether the written key of a `save`, `delete` or `load` is the one the language owns, which is refused. */
export function reportOwnedKey(
  validator: SemanticValidator,
  key: Expression,
  use: "change" | "load",
): boolean {
  if (staticText(key) !== OWNED_STORAGE_KEY) return false;
  validator.report(
    semanticCode.ownedStorageKey,
    use === "load"
      ? "The version of a player's save is read without 'load', as in 'lastVersion < \"2.0.0\"'. For a value of your own, use another key."
      : "TeaseScript keeps the key 'lastVersion' for the version of a player's save, which a script cannot save yet. Use another key.",
    key.span,
    true,
  );
  return true;
}
