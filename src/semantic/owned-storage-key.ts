import type { Expression } from "../ast.js";
import { staticText } from "../expression-children.js";
import type { SemanticValidator } from "../semantic.js";
import { semanticCode } from "./diagnostics.js";

/** Refuses a `save`, `delete` or `load` whose written key is the one the language owns, `"lastVersion"` (#9524). */
export function reportOwnedKey(
  validator: SemanticValidator,
  key: Expression,
  use: "change" | "load",
): void {
  if (staticText(key) !== "lastVersion") return;
  validator.report(
    semanticCode.ownedStorageKey,
    use === "load"
      ? "The version of a player's save is read without 'load', as in 'lastVersion < \"2.0.0\"'. For a value of your own, use another key."
      : "TeaseScript keeps the key 'lastVersion' for the version of a player's save, which a script cannot save yet. Use another key.",
    key.span,
    true,
  );
}
