import type { TypeAnnotation } from "../../../ast.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { PlaceId } from "../../graph.js";
import type { DefinitionIndex } from "../definitions.js";
import { type Allowed, NULL } from "../narrowing/kind-bits.js";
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
import { find } from "./maps.js";
import { type Found, walk, type Walked } from "./walk.js";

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

/** What each expression may hold where it stands, and what each place may ever hold (README). */
export class Moments {
  private readonly found: Found;

  public constructor(private readonly walked: Walked) {
    this.found = walked.found();
  }

  /** The same table with each function entered as any call that may come may enter it (README, "Any call"). */
  public ofAnyCall(): Moments {
    return new Moments(this.walked.ofAnyCall());
  }

  /**
   * Every kind that `now` has for a whole value, where it is tested for the type `tested`: 0 where no value arrives,
   * `null` where it is not known or from outside.
   */
  public kindsNow(value: PlaceId, tested?: TypeAnnotation): Allowed | null {
    const at = this.found.seen.get(value);
    if (at === undefined || (at.marks & (UNKNOWN | SUMMED | OUTSIDE)) !== 0) return null;
    if ((at.marks & UNMET) !== 0) return 0;
    return tested === undefined ? at.kinds : this.walked.kindsFor(at, tested);
  }

  /** What the part at `path` of the expression `value` may hold where it stands; not known where no way leads. */
  public now(value: PlaceId, path: readonly string[] = []): HoldsNow {
    return { when: "now", ...this.#answer(this.found.seen.get(value), path) };
  }

  /** What the part at `path` of a variable, a parameter or a result may hold: what is written, else all it ever takes. */
  public mayHold(place: PlaceId, path: readonly string[] = []): MayHold {
    return { when: "ever", ...this.#answer(this.found.took.get(place), path) };
  }

  #answer(value: Value | undefined, path: readonly string[]): Answer {
    if (value === undefined) return { answer: "not known" };
    let at: Value = value;
    // (whether `at` itself may be data from outside, whatever its own marks say: an element of such a collection)
    let outside = false;
    for (const step of path) {
      if ((at.marks & (UNKNOWN | SUMMED)) !== 0) return { answer: "not known" };
      // (as `Values.part`: only an object's own properties are known)
      if (step !== "element" && (at.kinds & ~(OBJECT | NULL)) !== 0) return { answer: "not known" };
      const open: boolean = outside || (at.marks & OUTSIDE) !== 0;
      const name = this.found.names.get(step);
      const own =
        step === "element" ? at.element : name === undefined ? null : find(at.parts, name);
      if (own === null) {
        if ((at.marks & PARTIAL) !== 0) return { answer: "not known" };
        if (open) return OUTSIDE_DATA;
        // (a step that such a value does not have is no question about it, and `null` has none)
        const kinds = at.kinds & ~NULL;
        const empty = step === "element" && kinds !== 0 && (kinds & ~COLLECTIONS) === 0;
        return { answer: empty ? "nothing" : "not known" };
      }
      // (a property known of an object that is itself from outside is as a test or a store left it)
      if (step === "element") outside = open;
      at = own;
    }
    const { kinds, marks } = at;
    if ((marks & (UNKNOWN | SUMMED)) !== 0) return { answer: "not known" };
    outside ||= (marks & OUTSIDE) !== 0;
    if (kinds === 0 && !outside) return { answer: "nothing" };
    return {
      answer: "known",
      kinds: kindsIn(kinds),
      outside,
      unsettled: (marks & UNSETTLED) !== 0,
      unasked: (marks & UNASKED) !== 0,
      unmet: (marks & UNMET) !== 0,
    };
  }
}

const MOMENTS = retainedModule<CoreProgram, Moments>("moments.MOMENTS", "weakMap");
const OF_ANY_CALL = retainedModule<CoreProgram, Moments>("moments.OF_ANY_CALL", "weakMap");

/** The table of `program`, made on its first question: a compile that asks none pays nothing. */
export function momentsOf(program: CoreProgram, definitions: DefinitionIndex): Moments {
  let made = MOMENTS().get(program);
  if (made === undefined) MOMENTS().set(program, (made = new Moments(walk(program, definitions))));
  return made;
}

/** The table of `program` for any call that may come, made on its first question. */
export function momentsOfAnyCall(program: CoreProgram, definitions: DefinitionIndex): Moments {
  let made = OF_ANY_CALL().get(program);
  if (made === undefined)
    OF_ANY_CALL().set(program, (made = momentsOf(program, definitions).ofAnyCall()));
  return made;
}
