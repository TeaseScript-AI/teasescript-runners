/** What a line asks of a value that it uses itself: in types, in words, and whether what comes is that. */
import type { Fact, Facts } from "./facts.js";
import { type Fit, fits, misfitsOf, wrongIn } from "./fitting.js";
import type { Need } from "./forms.js";
import type { Value, Values } from "./values.js";

/** What of a value is asked: all of it, or what a text can show of it, which asks nothing of what nobody knows. */
interface Asked {
  readonly type: Value;
  readonly needs: string;
  /** Which message it is: two uses of one value that ask the same tell it once. */
  readonly part: string;
  readonly letsUnknown: boolean;
}
const ONE_VALUE =
  'one value that text can show (of a list `"${list}"` shows a random one, and `list[0]` the first)';

export class Asking {
  readonly #facts: Facts;
  readonly #asked: Readonly<Record<Need, Asked>>;

  constructor(facts: Facts) {
    this.#facts = facts;
    this.#asked = askedBy(facts.values);
  }
  of(need: Need): Asked {
    return this.#asked[need];
  }
  /** Whether a value goes right there, and what of it does not or is not known. */
  held(fact: Fact, need: Need): { readonly is: Fit; readonly what: Value } {
    const { values } = this.#facts;
    const { type, part, letsUnknown } = this.#asked[need];
    // (showing a list shows an item of it, and of an empty one what stands there is not there: 196240 on #9389)
    const shown = part === "shown" && this.#facts.isEmpty(fact) ? fact.may : fact.now;
    const now = values.withItems(values.real(shown));
    const what = letsUnknown ? misfitsOf(values, now, type) : wrongIn(values, now, type);
    return { is: fits(now, type), what };
  }
}
/** What each need asks, in types and in words. A need without a row does not compile. */
function askedBy(values: Values): Readonly<Record<Need, Asked>> {
  const oneShown = values.sum([values.null, values.boolean, values.string, values.number]);
  const anyList = values.list(values.unknown);
  const takesItem = "an index takes an element of a list";
  const shown = values.join(oneShown, values.list(oneShown));
  const strictly = (part: string, type: Value, needs: string): Asked => ({
    type,
    needs,
    part,
    letsUnknown: false,
  });
  return {
    "a list to go through": strictly("list", anyList, "a 'for' goes through a list"),
    "a list to take from": strictly("list", anyList, takesItem),
    // (what is missing on the way to an item is a missing item: owner decision 47)
    "a list to test an item of": strictly("list", values.join(anyList, values.null), takesItem),
    "an index": strictly("index", values.whole, "an index is a whole number (integer)"),
    "a condition": strictly("condition", values.boolean, "a condition is true or false (boolean)"),
    "a count": strictly(
      "count",
      values.whole,
      "'repeat' takes a whole number (integer) of at least 0",
    ),
    "a length": strictly("length", values.number, "'wait' takes a number"),
    "values to show": {
      type: shown,
      needs: "a text shows one value or a list of values",
      part: "shown",
      letsUnknown: true,
    },
    "a question": strictly("shown", oneShown, `a question shows ${ONE_VALUE}`),
    "a caption": strictly("shown", oneShown, `a button shows ${ONE_VALUE}`),
  };
}
