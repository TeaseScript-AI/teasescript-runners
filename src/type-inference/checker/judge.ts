/**
 * Whether what comes is what a line asks for: the one judgment of each step in each kind of call. The messages and the checks
 * of the plan are both made from it, so nothing can be called checked without a check (ADR 0033, decision 11).
 *
 * When the script comes to a line, does it go right? Never: an error. Perhaps, or nobody can tell: a warning, and the run
 * checks it. Always: nothing (owner decisions 32 to 35, 196190 on #7927).
 */
import type { SourceSpan } from "../../source.js";
import type { CheckedPlace } from "../backend.js";
import type { Calls } from "./calls.js";
import { defaultOf, type Destination, destinationsOf, endOf, held } from "./destinations.js";
import type { Fact } from "./facts.js";
import { doubtIn, fits, misfitsOf, wrongIn } from "./fitting.js";
import type { NullTest, Parameter, Step } from "./graph.js";
import type { Kind } from "./kinds.js";
import { pairFits, takesTexts } from "./operators.js";
import { type Arm, ITEM, type Value, type Values } from "./values.js";

/** What a line asks and may not get. */
export interface Fault {
  /** Where the message stands: a step, or a function as a whole. */
  readonly at: { readonly span: SourceSpan };
  /** Which of the things that are asked there. */
  readonly part: string;
  readonly is: "perhaps" | "never";
  readonly needs: string;
  /** What comes instead, and which value of the line that is. */
  readonly found: readonly { readonly who: string; readonly what: Value }[];
}
/** A check that the plan has for this line. It is proved where the compiler knows that the value fits. */
export interface Check {
  readonly place: CheckedPlace;
  readonly type: Value;
  readonly name: string;
  readonly isProved: boolean;
}
export interface Judged {
  readonly faults: readonly Fault[];
  readonly checks: readonly Check[];
  /** A form that the checker does not take yet and that only the values show. */
  readonly notTaken: { readonly form: string; readonly span: SourceSpan } | null;
}
const NOTHING: Judged = { faults: [], checks: [], notTaken: null };

/** One value that a step uses itself, where a place would take it. */
interface Use {
  readonly of: Step;
  readonly part: string;
  readonly type: Value;
  readonly needs: string;
}
const ONE_VALUE =
  'one value that text can show (of a list `"${list}"` shows a random one, and `list[0]` the first)';

export class Judge {
  readonly #calls: Calls;
  readonly #values: Values;
  readonly #judged = new Map<Kind, Map<Step | Parameter, Judged>>();
  /** What text can show: one value, or a list of those. */
  readonly #oneShown: Value;
  readonly #shown: Value;

  constructor(calls: Calls) {
    const { values } = calls;
    this.#calls = calls;
    this.#values = values;
    this.#oneShown = values.sum([values.null, values.boolean, values.string, values.number]);
    this.#shown = values.join(this.#oneShown, values.list(this.#oneShown));
  }

  /** A step in one kind of call, or the default of a parameter where that kind leaves it out. */
  of(asked: Step | Parameter, kind: Kind): Judged {
    let own = this.#judged.get(kind);
    if (own === undefined) this.#judged.set(kind, (own = new Map()));
    let judged = own.get(asked);
    if (judged === undefined) own.set(asked, (judged = this.#judge(asked, kind)));
    return judged;
  }
  /** The end of a function that says that it gives something. */
  atEnd(kind: Kind): Judged {
    const end = endOf(this.#calls, kind);
    return end === null ? NOTHING : this.#taken([end], kind);
  }
  #judge(asked: Step | Parameter, kind: Kind): Judged {
    if (asked.kind === "parameter") {
      const taker = defaultOf(this.#calls, asked, kind);
      return taker === null ? NOTHING : this.#taken([taker], kind);
    }
    const takers = destinationsOf(this.#calls, asked, kind);
    if (takers.length > 0) return this.#taken(takers, kind);
    if (asked.kind === "nullTest") return this.#tested(asked, kind);
    if (asked.kind === "sum" || asked.kind === "compare") return this.#pair(asked, kind);
    const faults = this.#usesOf(asked).flatMap((use) => this.#used(use, kind));
    return faults.length === 0 ? NOTHING : { ...NOTHING, faults };
  }
  readonly #givenIn =
    (kind: Kind) =>
    (step: Step): Fact =>
      kind.given.get(step) ?? this.#calls.facts.none;
  /**
   * What a line uses of a value. An item of a list that is empty by then never comes, and showing such a list stops the
   * Tease as well: the line never goes right, and what is said of it goes by the items that the list had (196240 on #9389).
   */
  #usedOf({ now, may }: Fact, part: string): Value {
    const isEmpty = ({ kind, parts }: Arm): boolean =>
      part === "shown" && kind === "list" && parts.get(ITEM)!.value === this.#values.none;
    return now.arms.every(isEmpty) ? may : now;
  }

  /** Holds what goes into each place against its type. */
  #taken(takers: readonly Destination[], kind: Kind): Judged {
    const values = this.#values;
    const { showing, places } = this.#calls;
    const givenBy = this.#givenIn(kind);
    const faults: Fault[] = [];
    const checks: Check[] = [];
    let notTaken: Judged["notTaken"] = null;
    for (const { at, from, place, name, type, levels, by } of takers) {
      const given = from === null ? values.null : givenBy(from).now;
      const now = by === "written" ? given : values.cut(given, levels);
      if (by === "script" && !kind.isAside && doubtIn(values, now, type) === "outside")
        notTaken ??= {
          form: "a value from outside in a variable that the script gives a kind",
          span: at.span,
        };
      // (code that cannot run widens nothing, and a `null` or a fraction that it stores is no fault for that)
      const asked = by !== "written" && kind.isAside ? places.widened(type, now) : type;
      const { is, off } = held(values, from, now, asked, by === "written", givenBy);
      // (what stands in for a value that never came makes nothing right)
      const isLost = from !== null && kind.lost.has(from);
      for (const each of off) {
        const isWhole = each.at === from;
        const needs = `${isWhole ? name : `an element of the list for ${name}`} holds ${showing.words(each.type)}`;
        const found = [{ who: "this", what: each.wrong }];
        faults.push({
          at: isWhole ? at : each.at!,
          part: "taken",
          is: isLost ? "never" : each.is,
          needs,
          found,
        });
      }
      if (place !== null) checks.push({ place, type, name, isProved: is === "always" });
    }
    return { faults, checks, notTaken };
  }

  /**
   * Where this kind of call never takes one side of a test, the run makes sure that what is tested is of a kind that takes
   * the other: the Tease stops where it would go on the side that was left out (ADR 0033, decision 7).
   */
  #tested(step: NullTest, kind: Kind): Judged {
    const [took, ...others] = kind.sides.get(step)?.values() ?? [];
    if (took === undefined || others.length > 0) return NOTHING;
    const values = this.#values;
    const isOpen = values.openIn(took) !== null;
    const type = isOpen ? values.unknown : values.withParts(took, () => values.unknown);
    const name = "what this line compares with null";
    const place = { kind: "tested", node: step.node } as const;
    return { ...NOTHING, checks: [{ place, type, name, isProved: true }] };
  }

  /** What a step asks of the values that it uses. */
  #usesOf(step: Step): readonly Use[] {
    const values = this.#values;
    const anyList = values.list(values.unknown);
    switch (step.kind) {
      case "each":
        return [{ of: step.of, part: "list", type: anyList, needs: "a 'for' goes through a list" }];
      case "part":
        return [
          {
            of: step.of,
            part: "list",
            type: anyList,
            needs: "an index takes an element of a list",
          },
          {
            of: step.index,
            part: "index",
            type: values.whole,
            needs: "an index is a whole number (integer)",
          },
        ];
      case "condition":
        return [
          {
            of: step.value,
            part: "condition",
            type: values.boolean,
            needs: "a condition is true or false (boolean)",
          },
        ];
      case "count":
        return [
          {
            of: step.value,
            part: "count",
            type: values.whole,
            needs: "'repeat' takes a whole number (integer) of at least 0",
          },
        ];
      case "wait":
        return step.length === null
          ? []
          : [
              {
                of: step.length,
                part: "length",
                type: values.number,
                needs: "'wait' takes a number",
              },
            ];
      case "text":
        return step.shown.map((of) => ({
          of,
          part: "shown",
          type: this.#shown,
          needs: "a text shows one value or a list of values",
        }));
      case "ask":
        return [
          {
            of: step.question,
            part: "shown",
            type: this.#oneShown,
            needs: `a question shows ${ONE_VALUE}`,
          },
        ];
      case "show":
        return [
          {
            of: step.caption,
            part: "shown",
            type: this.#oneShown,
            needs: `a button shows ${ONE_VALUE}`,
          },
        ];
      default:
        return [];
    }
  }
  #used({ of, part, type, needs }: Use, kind: Kind): readonly Fault[] {
    const values = this.#values;
    const now = this.#usedOf(this.#givenIn(kind)(of), part);
    const is = fits(now, type);
    // (showing a value asks nothing of one that nobody knows: 191114 on #7927)
    const what = part === "shown" ? misfitsOf(values, now, type) : wrongIn(values, now, type);
    if (is === "always" || what === values.none) return [];
    return [{ at: of, part, is, needs, found: [{ who: "this", what }] }];
  }
  /** Two values that an operator takes together: two numbers, or two texts. */
  #pair(step: Extract<Step, { kind: "sum" | "compare" }>, kind: Kind): Judged {
    const values = this.#values;
    const { operator, left, right } = step;
    const usedOf = (side: Step): Value => this.#usedOf(this.#givenIn(kind)(side), "operator");
    const [a, b] = [usedOf(left), usedOf(right)];
    const areTexts = takesTexts(operator);
    const mayBeList = (value: Value): boolean =>
      values.has(value, "list") || values.openIn(value) !== null;
    const isAList = values.has(a, "list") || values.has(b, "list");
    if (areTexts && isAList && mayBeList(a) && mayBeList(b))
      return {
        ...NOTHING,
        notTaken: { form: `\`${operator}\` with a list on a side`, span: step.span },
      };
    const fit = pairFits(values, operator, a, b);
    if (fit.is === "always" || a === values.none || b === values.none) return NOTHING;
    const nameOf = (side: Step, else_: string): string =>
      side.kind === "read" ? `'${side.variable.name}'` : else_;
    const found = [
      { who: nameOf(left, "the left side"), what: fit.left },
      { who: nameOf(right, "the right side"), what: fit.right },
    ].filter(({ what }) => what !== values.none);
    const needs = `'${operator}' takes two numbers${areTexts ? " or two texts" : ""}`;
    const is = kind.lost.has(step) ? "never" : fit.is;
    return { ...NOTHING, faults: [{ at: step, part: "operator", is, needs, found }] };
  }
}
