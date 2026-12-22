import type { Expression } from "../../../ast.js";
import { handlerBlocks } from "../../../expression-children.js";
import type { Answers } from "../answers.js";
import { type SliceIndex, storePlace, unwrap } from "./slice-index.js";

/**
 * The first play written as a `let`'s or a global's value with a block whose blocks read their own name otherwise as
 * their own handle than as the variable, as the owner's answer to #6421 decides: where the variable has a written type
 * (its stores are judged against it, the handle's are not), or may hold more than a media handle (a store of `null`).
 */
export function ownHandleRefused(
  answers: Answers,
  index: SliceIndex,
): { readonly play: Expression; readonly what: string } | null {
  for (const statement of index.statements) {
    if (statement.kind !== "letStatement" && statement.kind !== "globalStatement") continue;
    const play = unwrap(
      statement.kind === "letStatement" ? statement.initializer : statement.initial,
    );
    if (play.kind !== "playMediaExpression" || handlerBlocks(play).length === 0) continue;
    if (statement.typeAnnotation !== null)
      return { play, what: "a play whose own name has a written type" };
    const place = storePlace(answers, index, statement);
    const kinds = place === null ? [] : answers.place(place.id, place.path).contract.kinds;
    if (kinds.length !== 1 || kinds[0]!.tag !== "media")
      return { play, what: "a play whose own name may hold more than its handle" };
  }
  return null;
}
