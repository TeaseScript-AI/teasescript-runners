import type { ValueKind } from "../../../values/value-kinds.js";
import type { TypePlan } from "../../../plan/model.js";
import type { PlaceId } from "../../graph.js";
import type { DefinitionIndex } from "../definitions.js";
import { NULL } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { Retained, retainedModule } from "../retained/retained.js";
import {
  COLLECTIONS,
  excludesElements,
  kindsIn,
  OBJECT,
  PARTIAL,
  SUMMED,
  UNMET,
  UNSETTLED,
  type Value,
  namedKinds,
} from "./values.js";
import { find } from "./maps.js";
import { type Found, walk } from "./walk.js";
import { InCall } from "./in-call.js";
import { AllCalls, type Takes } from "./takes.js";
import { type CallNumbers, Views } from "./views.js";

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
      /** Whether no value passes the test before it: its kinds are the test's, for the code that is there. */
      readonly unmet: boolean;
      /** The properties that every object has which it may be, by their steps: a use of another needs a word (V30 §15). */
      readonly has: readonly string[];
    };

const OUTSIDE_DATA: Answer = {
  answer: "known",
  kinds: ["null"],
  outside: true,
  unsettled: false,
  unmet: false,
  has: [],
};

/** What a value may hold where it is read. */
export type HoldsNow = Answer & { readonly when: "now" };
/** What a place may hold at any moment. */
export type MayHold = Answer & { readonly when: "ever" };

/** What each expression may hold where it stands, and what each place may ever hold (README). */
export class Moments {
  /** Filled alongside the checks, including where a parse alone needs the call number. */
  public readonly readers = new Map<
    PlaceId,
    {
      numbers: CallNumbers;
      /** Only an unreachable call has no entry. */
      types: readonly (TypePlan | undefined)[];
    }
  >();

  public constructor(
    /** What the walk found (TRIAL: the verdict compares it whole). */
    public readonly found: Found,
    /** What type each place without a written type takes (TRIAL). */
    public readonly takes: Takes,
    /** What a value is in one call (TRIAL). */
    public readonly calls: InCall,
    /** Which calls a question is to be asked for (TRIAL). */
    public readonly views: Views,
  ) {}

  /** What the part at `path` of the expression `value` may hold where it stands; not known where no way leads. */
  public now(value: PlaceId, path: readonly string[] = []): HoldsNow {
    return { when: "now", ...this.#answer(this.found.seen.get(value), path) };
  }

  /** What the part at `path` of a variable, a parameter or a result may hold: what is written, else all it ever takes. */
  public mayHold(place: PlaceId, path: readonly string[] = []): MayHold {
    return { when: "ever", ...this.#answer(this.found.took.get(place), path) };
  }

  /** What the part at `path` of a speaker's field holds where a read finds it, over all its stores (V30 §37). */
  public field(value: PlaceId, path: readonly string[] = []): Answer {
    return this.#answer(this.calls.fields.held(value, this.views.shared), path);
  }

  // NOT KNOWN (at): `outside` stands beside the kinds in the answer
  #answer(value: Value | undefined, path: readonly string[]): Answer {
    if (value === undefined) return { answer: "not known" };
    let at: Value = value;
    // (whether `at` itself may be data from outside, whatever its own marks say: an element of such a collection)
    let outside = false;
    for (let index = 0; ; index++) {
      if (at.unknown || (at.marks & SUMMED) !== 0) return { answer: "not known" };
      const open: boolean = outside || at.outside;
      // When no value arrives, none of its parts arrives either.
      if (namedKinds(at) === 0 && !open) return { answer: "nothing" };
      const step = path[index];
      if (step === undefined) {
        outside = open;
        break;
      }
      if (step === "element" && !open && excludesElements(at)) return { answer: "nothing" };
      // (as `Values.part`: only an object's own properties are known)
      if (step !== "element" && (namedKinds(at) & ~(OBJECT | NULL)) !== 0) return { answer: "not known" };
      const name = this.found.names.get(step);
      const own =
        step === "element" ? at.element : name === undefined ? null : find(at.parts, name);
      if (own === null) {
        if ((at.marks & PARTIAL) !== 0) return { answer: "not known" };
        if (open) return OUTSIDE_DATA;
        // (a step that such a value does not have is no question about it, and `null` has none)
        const kinds = namedKinds(at) & ~NULL;
        const empty = step === "element" && kinds !== 0 && (kinds & ~COLLECTIONS) === 0;
        return { answer: empty ? "nothing" : "not known" };
      }
      // (a property known of an object that is itself from outside is as a test or a store left it)
      if (step === "element") outside = open;
      at = own;
    }
    const { marks } = at;
    return {
      answer: "known",
      kinds: kindsIn(namedKinds(at)),
      outside,
      unsettled: (marks & UNSETTLED) !== 0,
      unmet: (marks & UNMET) !== 0,
      has: outside ? [] : this.#hasOf(at),
    };
  }

  #hasOf(value: Value): readonly string[] {
    const { values } = this.found;
    return [...values.trees.entries(value.parts)]
      .filter(([name]) => values.hasPart(value, name) === "yes")
      .map(([name]) => values.nameOf(name));
  }
}

const MOMENTS = retainedModule<CoreProgram, Moments>("moments.MOMENTS", "weakMap");
/** What the first attempt of a route found, with the program it walked and who pays for what is asked of it. */
const WALKED = retainedModule<object, Walked>("moments.WALKED", "weakMap");

interface Walked {
  readonly program: CoreProgram;
  readonly found: Found;
  readonly payTo: (program: CoreProgram) => void;
}

/** The table of `program`, made on its first question: a compile that asks none pays nothing. */
export function momentsOf(program: CoreProgram, definitions: DefinitionIndex): Moments {
  let made = MOMENTS().get(program);
  if (made === undefined) {
    const found = foundOf(program, definitions);
    const calls = new InCall(program, definitions, found);
    const takes = new AllCalls(program, definitions, found, calls);
    MOMENTS().set(program, (made = new Moments(found, takes, calls, new Views(takes))));
  }
  return made;
}

/** What the walk finds; another attempt of the same route that reads the same script takes what the first one found. */
function foundOf(program: CoreProgram, definitions: DefinitionIndex): Found {
  const { attempts } = program;
  if (attempts === undefined) return walk(program, definitions);
  const before = WALKED().get(attempts);
  if (before !== undefined && isSameScript(before.program, program)) {
    before.payTo(program);
    return before.found;
  }
  const payer = Retained.record("moments.payer", { work: program.work });
  const found = walk(program, definitions, (units = 1) => payer.work.charge("momentSteps", units));
  // Captures only the retained payer record, whose work ledger belongs to the current attempt.
  const payTo = Retained.closure("moments.payTo", (next: CoreProgram) => {
    payer.work = next.work;
  });
  WALKED().set(attempts, { program, found, payTo });
  return found;
}

/**
 * Whether two programs are one for the walk: made of the same files, options and owed parts, their graphs give the same
 * things the same numbers. Only how calls are answered may differ, which the walk does not ask.
 */
function isSameScript(a: CoreProgram, b: CoreProgram): boolean {
  const same = <T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean =>
    left.size === right.size && [...left].every((each) => right.has(each));
  return (
    !a.regional &&
    !b.regional &&
    a.outsideParts.owed === b.outsideParts.owed &&
    a.files.length === b.files.length &&
    a.files.every((file, at) => file.path === b.files[at]!.path && file.source === b.files[at]!.source) &&
    same(a.globals, b.globals) &&
    same(a.builtins, b.builtins) &&
    a.places.length === b.places.length &&
    a.constraints.length === b.constraints.length &&
    a.flow.nodes.length === b.flow.nodes.length
  );
}
