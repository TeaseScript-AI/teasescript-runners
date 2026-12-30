/**
 * A second look at the finished plan (ADR 0033, decision 11): what it does, read from the plan
 * alone, held against what the script was checked to ask, both ways. It works out no types and asks
 * nothing of the judge, so that it cannot repeat a fault of it.
 */
import type { InstructionPlan, TypeCheckPlan, TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import type { PlannedBody } from "../backend.js";
import { type Found, placeOf, readingOf, type Taken, type What } from "./plan-reading.js";

/** One thing that a body was checked to do, by where it stands in the source. */
export interface Asked {
  readonly what: What;
  readonly span: SourceSpan;
  /** What it takes, in the order of the source. */
  readonly takes: readonly Taken[];
  /** The check that the plan makes there, or null where nothing says of which kind the value is. */
  readonly check: TypeCheckPlan | null;
  /** The type that was settled for the place, or null where nobody knows one. It hangs on nothing that a check says. */
  readonly owes: TypePlan | null;
  /** The body that a call runs or a line shows. */
  readonly runs: CheckedBody | null;
}
export interface CheckedBody extends PlannedBody {
  readonly name: string;
  readonly asks: readonly Asked[];
}
/** Throws where the plan and what was checked differ. `files` and `functions` are the bodies in the plan's order. */
export function holdAgainstPlan(
  plan: InstructionPlan,
  files: readonly CheckedBody[],
  functions: readonly CheckedBody[],
): void {
  // A function has the number of its place in the list; the body of a block is known by the line that shows it.
  const bodyOf = new Map<number, CheckedBody>();
  const own = plan.functions.filter(({ handler }) => handler === null);
  if (own.length !== functions.length)
    throw new Error(`The plan has ${own.length} functions, and ${functions.length} were checked.`);
  for (const [i, { id }] of own.entries()) bodyOf.set(id, functions[i]!);
  const next: { readonly body: CheckedBody; readonly from: number; readonly to: number }[] = [];
  for (const [i, { startInstruction, rootEndInstruction }] of plan.files.entries())
    next.push({ body: files[i]!, from: startInstruction, to: rootEndInstruction });
  for (const { id, entryInstruction, endInstruction } of own)
    next.push({ body: bodyOf.get(id)!, from: entryInstruction, to: endInstruction });
  const read = readingOf(plan);
  for (const { body, from, to } of next)
    for (const { what, runs } of hold(read(from, to), body, bodyOf)) {
      if (what !== "show" || runs === null) continue;
      const block = plan.functions[runs - 1]!;
      next.push({
        body: bodyOf.get(runs)!,
        from: block.entryInstruction,
        to: block.endInstruction,
      });
    }
  for (const { id, name } of plan.functions)
    if (!bodyOf.has(id)) throw new Error(`Nothing shows '${name}', number ${id} of the plan.`);
}

/** Holds one body of the plan against what it was checked to do. */
function hold(
  found: readonly Found[],
  body: CheckedBody,
  bodyOf: Map<number, CheckedBody>,
): readonly Found[] {
  const fail = (what: string, why: string, line: number): never => {
    throw new Error(`In '${body.name}', line ${line + 1}: the ${what} ${why}.`);
  };
  const asks = new Map<What, Map<number, Asked>>();
  for (const asked of body.asks) {
    let all = asks.get(asked.what);
    if (all === undefined) asks.set(asked.what, (all = new Map()));
    all.set(placeOf(asked.span), asked);
  }
  const met = new Set<Asked>();
  for (const { what, place, line, takes, check, runs, written } of found) {
    const asked = asks.get(what)?.get(place);
    if (asked === undefined) return fail(what, "is in the plan and was not checked", line);
    met.add(asked);
    if (takes.join() !== asked.takes.join())
      fail(
        what,
        `was checked to take ${asked.takes.join(", ")}, and the plan takes ${takes.join(", ")}`,
        line,
      );
    if (asked.check !== check)
      fail(
        what,
        `was checked to ask ${wordsOf(asked.check)}, and the plan asks ${wordsOf(check)}`,
        line,
      );
    // (the check itself cannot say so: one fault there leaves out both what was asked and what the plan got)
    for (const type of [asked.owes, written])
      if (type !== null && (check === null || keyOf(check.type) !== keyOf(type)))
        fail(
          what,
          `goes into a place of type ${JSON.stringify(type)}, and the plan asks ${wordsOf(check)}`,
          line,
        );
    if (runs === null || asked.runs === null) continue;
    if (!bodyOf.has(runs) && what === "show") bodyOf.set(runs, asked.runs);
    if (bodyOf.get(runs) !== asked.runs)
      fail(what, "runs another body in the plan than was checked", line);
  }
  for (const asked of body.asks)
    if (!met.has(asked))
      fail(asked.what, "was checked and is not in the plan", asked.span.start.line);
  return found;
}
const wordsOf = (check: TypeCheckPlan | null): string =>
  check === null ? "nothing" : JSON.stringify(check);
/** A type by its parts, in whichever order the members of a union stand. */
// DEPTH: a value is at most DEEPEST lists deep.
const keyOf = (type: TypePlan): string =>
  JSON.stringify(type, (_, each: unknown) => (Array.isArray(each) ? each.map(keyOf).sort() : each));
