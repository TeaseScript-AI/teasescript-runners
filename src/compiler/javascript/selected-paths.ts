import type { ExpressionPlan } from "../../plan/model.js";
import { entryCode } from "./entries.js";
import type { ExpressionWalk, Frame } from "./expressions.js";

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
  for (;;) {
    const resumed = frame.operand === "child";
    frame.operand = "";
    if (frame.next === 0) {
      const first = path.deferred ? path.steps[0]!.key! : path.value;
      if (first !== null && !resumed) {
        if (path.deferred) walk.statements.push(...(path.before ?? []));
        frame.operand = "child";
        walk.child(first);
        return false;
      }
      if (path.deferred) {
        walk.statements.push(
          `${path.root(handle, "")};`,
          ...(path.rooted === undefined ? [] : [path.rooted(handle)]),
          `${path.steps[0]!.call(handle, walk.written)};`,
        );
        frame.next = 2;
        continue;
      }
      walk.statements.push(`${path.root(handle, resumed ? walk.written : "")};`);
      if (path.rooted !== undefined) walk.statements.push(path.rooted(handle));
      frame.next = 1;
      continue;
    }
    const step = path.steps[frame.next - 1];
    if (step === undefined) break;
    if (step.key !== null && !resumed) {
      if (step.receiver !== null) walk.statements.push(`${step.receiver(handle)};`);
      frame.operand = "child";
      walk.child(step.key);
      return false;
    }
    if (step.again !== null) walk.statements.push(`${step.again(handle)};`);
    walk.statements.push(`${step.call(handle, resumed ? walk.written : "")};`);
    frame.next += 1;
  }
  frame.next = 0;
  if (!read) return true;
  const receiver = walk.slot(frame.at + frame.held);
  walk.statements.push(
    `${receiver} = ${entryCode(walk.pool, "referenceValue", {}, walk.P(object.span), handle)};`,
  );
  walk.written = receiver;
  walk.inSlot = true;
  return true;
}
