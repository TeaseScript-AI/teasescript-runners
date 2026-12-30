/** A script worked out by the parts of the new type checker, asked for what a compile does not show. */
import { parse } from "../../../src/parser.js";
import { Calls } from "../../../src/type-inference/checker/calls.js";
import { Judge } from "../../../src/type-inference/checker/judge.js";
import type { Kind } from "../../../src/type-inference/checker/kinds.js";
import { graphOf } from "../../../src/type-inference/checker/lines.js";
import { looksAt } from "../../../src/type-inference/checker/looks.js";
import { type Message, messagesOf } from "../../../src/type-inference/checker/messages.js";
import { randomFrom } from "./random-scripts.js";

/** What it says and what that cost, in the unit of the work limit. */
export interface WorkedOut {
  readonly said: readonly Message[];
  readonly work: number;
}

/** `order` takes the kinds of call in another order for each number; 0 is the checker's own. */
export function workedOut(source: string, globals: readonly string[], order = 0): WorkedOut {
  const { program, diagnostics } = parse(source);
  if (diagnostics.some(({ severity }) => severity === "error"))
    throw new Error(diagnostics[0]!.message);
  const script = graphOf(program.statements, 0, new Set(globals));
  if (script.notTaken.length > 0) return { said: [], work: 0 };
  let work = 0;
  const charge = (_: Kind, cost: number): void => {
    if ((work += cost) > 3_000_000) throw new Error("It costs more than 3,000,000.");
  };
  const looks = inOrder(order, () => looksAt(script, charge));
  return { said: messagesOf(looks, new Judge(looks.calls)), work };
}

function inOrder<T>(order: number, work: () => T): T {
  if (order === 0) return work();
  const { next } = Calls.prototype;
  const below = randomFrom(order);
  Calls.prototype.next = (waiting) => [...waiting][below(waiting.size)];
  try {
    return work();
  } finally {
    Calls.prototype.next = next;
  }
}
