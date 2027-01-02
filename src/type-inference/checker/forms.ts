/**
 * What each form of the language asks of the values that it takes and gives back: one row for each. A built-in function,
 * method or property has its row in `built-ins.ts`; the forms with a step of their own have theirs in `asks`.
 */
import type { Allowed } from "./allowed.js";
import type { Kinds, KindTable } from "./kinds.js";

/** What a method does to the collection that it is called on. */
export type Change =
  /** Takes out all, or one item, or may take out one. */
  | "clears"
  | "takes"
  | "mayTake"
  /** Changes the order alone. */
  | "orders";

export interface Row {
  /** How a message names it. */
  readonly name: string;
  /** What each of its inputs may be; an input beyond them may be anything. */
  readonly needs: readonly Allowed[];
  /** What the items of each input may be, where the row asks something of them. */
  readonly items: readonly (Allowed | null)[];
  /** What must be of one kind together: the inputs, or the items of all the inputs. */
  readonly alike: "inputs" | "items" | null;
  /** The same row for one side of its first input, where the others hang on it; `needs` has what some side takes. */
  readonly of: ((side: Kinds) => Row) | null;
  /** What comes out, by what goes in. Nothing where an input that it goes by is still nothing. */
  readonly gives: (inputs: readonly Kinds[], table: KindTable) => Kinds;
  /** What it does to its first input. */
  readonly change: Change | null;
  /** Whether what it gives comes from outside the script. */
  readonly isOutside: boolean;
  /** Which input is its `default:`. One of another kind is right only where a written type takes both (V30 §18). */
  readonly other: number | null;
  /** Whether a text that goes in may not read as what comes out: without a `default:`, V30's warning. */
  readonly mayFail: boolean;
  /** Whether the script waits in it. */
  readonly waits: boolean;
  /** Whether the play goes on with a `null` all the same, so that it is a warning. */
  readonly playsOn: boolean;
}
export const row = (name: string, own: Partial<Omit<Row, "name">>): Row => ({
  name,
  needs: [],
  items: [],
  alike: null,
  of: null,
  gives: (_, table) => table.of("unknown"),
  change: null,
  isOutside: false,
  other: null,
  mayFail: false,
  waits: false,
  playsOn: false,
  ...own,
});
