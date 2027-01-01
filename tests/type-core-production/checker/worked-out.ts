/** A script worked out by the parts of the new type checker, asked for what a compile does not show. */
import { parse } from "../../../src/parser.js";
import type { Choice } from "../../../src/type-inference/checker/choosing.js";
import { Findings } from "../../../src/type-inference/checker/findings.js";
import { Judge } from "../../../src/type-inference/checker/judge.js";
import type { Kind } from "../../../src/type-inference/checker/kinds.js";
import { graphOf } from "../../../src/type-inference/checker/lines.js";
import { type Message, messagesOf } from "../../../src/type-inference/checker/messages.js";
import { Pass } from "../../../src/type-inference/checker/pass.js";
import { solve } from "../../../src/type-inference/checker/solving.js";
import type { Listener } from "../../../src/type-inference/checker/tracing.js";
import { randomFrom } from "./random-scripts.js";

/** What it says and what that cost. */
export interface WorkedOut {
  readonly said: readonly Message[];
  /** Whether the checker takes every form of the script. */
  readonly isTaken: boolean;
  readonly cost: Cost;
  /** All that was chosen on the way, in that order. */
  readonly chosen: readonly Choice[];
}
export interface Cost {
  /** In the unit of the work limit. */
  readonly work: number;
  /** How often it went through the script from the start, and for how many kinds of call at the end. */
  readonly solves: number;
  readonly kinds: number;
}

/** `order` takes what stands beside each other in another order for each number; 0 is the checker's own. */
export function workedOut(
  source: string,
  globals: readonly string[],
  order = 0,
  listener: Listener | null = null,
): WorkedOut {
  const { program, diagnostics } = parse(source);
  if (diagnostics.some(({ severity }) => severity === "error"))
    throw new Error(diagnostics[0]!.message);
  const script = graphOf(program.statements, 0, new Set(globals));
  if (script.notTaken.length > 0)
    return { said: [], isTaken: false, cost: { work: 0, solves: 0, kinds: 0 }, chosen: [] };
  let work = 0;
  const charge = (_: Kind, more: number): void => {
    if ((work += more) > 3_000_000) throw new Error("It costs more than 3,000,000.");
  };
  const answer = inOrder(order, () => solve(script, charge, listener));
  const findings = new Findings(answer);
  const said = messagesOf(findings, new Judge(findings));
  const isTaken = said.every(({ code }) => code !== "TSC014");
  const { solves, passed, chosen } = answer;
  return { said, isTaken, cost: { work, solves, kinds: passed.size }, chosen };
}

/** Another order of the blocks and the functions that a round goes through. */
function inOrder<T>(order: number, work: () => T): T {
  if (order === 0) return work();
  const { order: own } = Pass;
  const below = randomFrom(order);
  Pass.order = (all) => {
    const left = [...all];
    return all.map(() => left.splice(below(left.length), 1)[0]!);
  };
  try {
    return work();
  } finally {
    Pass.order = own;
  }
}
