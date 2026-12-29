// The stores into a message's `text` that the check result reads by their receiver's kinds where only message handles
// receive them: a literal's colours, checked as a say's text has (V30 §37, #4478), and a value a type test proved to be
// text, checked against `string` at the receiver as written
// (docs/specifications/type-inference-accepted-record/admission.md#r4-534).

import type { Expression, Statement } from "../../../ast.js";
import type { Answers } from "../answers.js";
import { withoutEmpty } from "../exact-path.js";
import type { ItemTag } from "../items.js";
import { handlesAlone, messageStore, shownAs } from "../slice-syntax/handle-positions.js";
import { nodeOf, type SliceIndex } from "./slice-index.js";

/** The kinds of an expression's value at its own node, as `Answers.at` gives them. */
function kindsAt(answers: Answers, index: SliceIndex, expression: Expression): readonly ItemTag[] {
  return (answers.at(nodeOf(answers, index, expression))?.items ?? []).map((item) => item.tag);
}

/** Whether `statement` stores into a message's `text` through a receiver holding a message handle and nothing but `null`. */
export function messageReceived(
  answers: Answers,
  index: SliceIndex,
  statement: Statement,
): boolean {
  return messageStore(statement) && handlesAlone(kindsAt(answers, index, statement.target.object));
}

/**
 * The receiver of `statement` where it stores into a message's `text`, through a receiver holding message handles and
 * nothing but `null`, a value whose kinds are all text, each proved by a type test where the value was read; else
 * `null`. r4-524 leaves such a store unjudged, and outside data a test proves text still owes its boundary (r4-534).
 */
export function provedTextReceiver(
  answers: Answers,
  index: SliceIndex,
  statement: Statement,
): Expression | null {
  if (!messageStore(statement)) return null;
  const receiver = statement.target.object;
  const value = withoutEmpty(answers.at(nodeOf(answers, index, statement.value))?.items ?? []);
  return handlesAlone(kindsAt(answers, index, receiver)) &&
    shownAs(
      value.map((item) => item.tag),
      "string",
    ) &&
    value.every((item) => item.proved === true)
    ? receiver
    : null;
}
