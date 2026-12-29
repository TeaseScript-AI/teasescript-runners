import type { ValueKind } from "../../../values/value-kinds.js";
import type { PlaceId } from "../../graph.js";
import type { DefinitionIndex } from "../definitions.js";
import { NULL } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { retainedModule } from "../retained/retained.js";
import {
  COLLECTIONS,
  kindsIn,
  OBJECT,
  OUTSIDE,
  PARTIAL,
  SUMMED,
  UNASKED,
  UNKNOWN,
  UNMET,
  UNSETTLED,
  type Value,
} from "./values.js";
import { entriesOf, find } from "./maps.js";
import { type Found, walk } from "./walk.js";

/**
 * What a value may be: a kind in it is one the walk could not rule out, never one that surely comes. `not known`: ask
 * elsewhere, and prove nothing by it. `nothing`: no value arrives.
 */
type Answer =
  | { readonly answer: "not known" }
  | { readonly answer: "nothing" }
  | {
      readonly answer: "known";
      /** Every kind it may be of, but for data from outside where `outside`. */
      readonly kinds: readonly ValueKind[];
      /** Whether it may also be data from outside, of any kind, which decides none (V30 §12). */
      readonly outside: boolean;
      /** Whether it is a copy of a written union's value of several kinds, which decides none of them (V30 §12). */
      readonly unsettled: boolean;
      /**
       * Whether it is no `null` only by a test outside the body it is read in, which the body does not inherit (V30 §13):
       * ask what the variable may hold.
       */
      readonly unasked: boolean;
      /** Whether no value passes the test before it: its kinds are the test's, for the code that is there. */
      readonly unmet: boolean;
    };

const NOT_KNOWN: Answer = { answer: "not known" };
const NOTHING: Answer = { answer: "nothing" };
const OUTSIDE_DATA: Answer = {
  answer: "known",
  kinds: ["null"],
  outside: true,
  unsettled: false,
  unasked: false,
  unmet: false,
};

/** What a value may hold where it is read. */
export type HoldsNow = Answer & { readonly when: "now" };
/** What a place may hold at any moment. */
export type MayHold = Answer & { readonly when: "ever" };

/** What `Moments.now` answers for many expressions with all their parts, as plain data. */
export interface WholeAnswers {
  /** The number in `nodes` of the answer for each expression asked, in their order; -1 where that is not known. */
  readonly at: readonly number[];
  readonly nodes: readonly WholeAnswer[];
}

interface WholeAnswer {
  /** As `now` gives them; none, and not `outside`, where it answers `nothing`. */
  readonly kinds: readonly ValueKind[];
  readonly outside: boolean;
  readonly unmet: boolean;
  /** The number of its elements' answer; -1 where that is not known, or where the table has no value here at all. */
  readonly element: number;
  /**
   * Each property that the table has of an object, in no order: the step to it, as `now` takes it, and its answer's
   * number or -1. Of another property nothing is ruled out.
   */
  readonly parts: readonly (readonly [step: string, node: number])[];
}

/**
 * Where a path leads: to a value of the table, `within` data that may be from outside or not; or to an answer without
 * one, which every longer path has too.
 */
type Reached = { readonly value: Value; readonly within: boolean } | Answer;

const reached = (value: Value | undefined, within: boolean): Reached =>
  value === undefined || (value.marks & (UNKNOWN | SUMMED)) !== 0 ? NOT_KNOWN : { value, within };

function answerOf(at: Reached): Answer {
  if ("answer" in at) return at;
  const { kinds, marks } = at.value;
  const outside = at.within || (marks & OUTSIDE) !== 0;
  if (kinds === 0 && !outside) return NOTHING;
  return {
    answer: "known",
    kinds: kindsIn(kinds),
    outside,
    unsettled: (marks & UNSETTLED) !== 0,
    unasked: (marks & UNASKED) !== 0,
    unmet: (marks & UNMET) !== 0,
  };
}

/** What each expression may hold where it stands, and what each place may ever hold (README). */
export class Moments {
  public constructor(private readonly found: Found) {}

  /** What the part at `path` of the expression `value` may hold where it stands; not known where no way leads. */
  public now(value: PlaceId, path: readonly string[] = []): HoldsNow {
    return { when: "now", ...this.#answer(this.found.seen.get(value), path) };
  }

  /** What the part at `path` of a variable, a parameter or a result may hold: what is written, else all it ever takes. */
  public mayHold(place: PlaceId, path: readonly string[] = []): MayHold {
    return { when: "ever", ...this.#answer(this.found.took.get(place), path) };
  }

  /**
   * What `now` answers for each of `values` with every part that the table has, one node for one answer. No node leads
   * back to itself: each goes one level down a value.
   */
  public whole(values: readonly PlaceId[]): WholeAnswers {
    const steps = [...this.found.names.keys()];
    const nodes: WholeAnswer[] = [];
    const alone = new Map<Value, number>();
    const inOutsideData = new Map<Value, number>();
    const byContent = new Map<string, number>();
    // (values that differ in what `now` does not tell, as in a list's length, have equal answers)
    const nodeOf = (node: WholeAnswer): number => {
      const content = JSON.stringify(node);
      let number = byContent.get(content);
      if (number === undefined) byContent.set(content, (number = nodes.push(node) - 1));
      return number;
    };
    // DEPTH: `DEEPEST`: each call numbers the parts one level down
    const numberOf = (at: Reached): number => {
      const answer = answerOf(at);
      if (answer.answer === "not known") return -1;
      const { kinds, outside, unmet } =
        answer.answer === "known" ? answer : { kinds: [], outside: false, unmet: false };
      if ("answer" in at) return nodeOf({ kinds, outside, unmet, element: -1, parts: [] });
      const known = at.within ? inOutsideData : alone;
      let number = known.get(at.value);
      if (number === undefined) {
        const named = [...entriesOf(at.value.parts)].map(([name]) => steps[name]!);
        number = nodeOf({
          kinds,
          outside,
          unmet,
          element: numberOf(this.#part(at, "element")),
          parts: named.map((step) => [step, numberOf(this.#part(at, step))]),
        });
        known.set(at.value, number);
      }
      return number;
    };
    const at = values.map((value) => numberOf(reached(this.found.seen.get(value), false)));
    return { at, nodes };
  }

  #answer(value: Value | undefined, path: readonly string[]): Answer {
    return answerOf(path.reduce((at, step) => this.#part(at, step), reached(value, false)));
  }

  #part(at: Reached, step: string): Reached {
    if ("answer" in at) return at;
    const { value, within } = at;
    // (as `Values.part`: only an object's own properties are known)
    if (step !== "element" && (value.kinds & ~(OBJECT | NULL)) !== 0) return NOT_KNOWN;
    const open = within || (value.marks & OUTSIDE) !== 0;
    const name = this.found.names.get(step);
    const own =
      step === "element" ? value.element : name === undefined ? null : find(value.parts, name);
    // (a property known of an object that is itself from outside is as a test or a store left it)
    if (own !== null) return reached(own, step === "element" ? open : within);
    if ((value.marks & PARTIAL) !== 0) return NOT_KNOWN;
    if (open) return OUTSIDE_DATA;
    // (a step that such a value does not have is no question about it, and `null` has none)
    const kinds = value.kinds & ~NULL;
    const empty = step === "element" && kinds !== 0 && (kinds & ~COLLECTIONS) === 0;
    return empty ? NOTHING : NOT_KNOWN;
  }
}

const MOMENTS = retainedModule<CoreProgram, Moments>("moments.MOMENTS", "weakMap");

/** The table of `program`, made on its first question: a compile that asks none pays nothing. */
export function momentsOf(program: CoreProgram, definitions: DefinitionIndex): Moments {
  let made = MOMENTS().get(program);
  if (made === undefined) MOMENTS().set(program, (made = new Moments(walk(program, definitions))));
  return made;
}
