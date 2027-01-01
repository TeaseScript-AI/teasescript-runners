/** One kind of call: a body with the kinds of the values that its calls bring. What was found of it stands in `record.ts`. */
import type { Fact } from "./facts.js";
import type { Body, Call, Variable } from "./graph.js";

export interface Kind {
  readonly id: number;
  readonly body: Body;
  /** The kind whose line shows a block, and whose variables it shares. */
  readonly frame: Kind | null;
  /** What each parameter gets, or null where the calls leave it out. */
  readonly args: readonly (Fact | null)[];
  /** Whether only code that cannot run comes to it. */
  readonly isAside: boolean;
  /**
   * Null for a kind that goes by what is brought to it. One with a name of its own (`naming.ts`) goes by the call that got it, in
   * the kind where that stands, or by the kind inside which the calls of its function share it.
   */
  readonly own: { readonly call: Call | null; readonly inside: Kind } | null;
}

/** The kind whose own the variable is: one of those around this one, or the file. */
export function ownerOf(variable: Variable, kind: Kind, file: Kind): Kind {
  for (let at: Kind | null = kind; at !== null; at = at.frame)
    if (at.body === variable.owner) return at;
  return file;
}
