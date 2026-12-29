import type { ExpressionPlan } from "../../plan/model.js";
import { entryCode } from "./entries.js";
import type { ExpressionWalk, Frame } from "./expressions.js";
import { type PathExit, TESTED } from "./reference-paths.js";

/** How a tested path's own code leaves its test, for `referencePath`; `undefined` off a tested path. */
export function pathExit(walk: ExpressionWalk, frame: Frame): PathExit | undefined {
  if (frame.tested === undefined) return undefined;
  return {
    leave: (nothing) => walk.leaveTest(nothing)!,
    rooted: () => {
      frame.holdsReference = true;
    },
  };
}

/**
 * A selected receiver's path into `frame.handle`, a part per stage, then, unless `read` is `false`, its value. `false`
 * while a part's operand is being written (`frame.operand` is `"child"`); `frame.next` counts the parts done.
 */
export function selectReceiver(
  walk: ExpressionWalk,
  frame: Frame,
  object: ExpressionPlan,
  read = true,
): boolean {
  const path = frame.path!;
  const handle = frame.handle!;
  let operand = "";
  if (frame.operand === "child") {
    operand = walk.written;
    frame.operand = "";
    frame.next += 1;
  }
  for (let part = path[frame.next]; part !== undefined; part = path[frame.next]) {
    if (part.kind === "operand") {
      frame.operand = "child";
      walk.child(part.expression);
      return false;
    }
    walk.statements.push(...part.statements(handle, operand));
    operand = "";
    frame.next += 1;
  }
  frame.next = 0;
  if (!read) return true;
  const receiver = walk.slot(frame.at + frame.held);
  const constant = frame.tested === undefined ? {} : TESTED;
  walk.statements.push(
    `${receiver} = ${entryCode(walk.pool, "referenceValue", constant, walk.P(object.span), handle)};`,
  );
  walk.leavesWhereNothing(receiver);
  walk.written = receiver;
  walk.inSlot = true;
  return true;
}
