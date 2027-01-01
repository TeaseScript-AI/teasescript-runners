/**
 * What every kind of step says of itself: one row for each, with every answer written out. A form that leaves one out
 * does not compile, so none is passed over in silence. What a step does with its values is in the walk.
 */
import type { Body, Compare, Step, Sum, Variable } from "./graph.js";

/** What a line needs of a value that it uses itself. What goes into a place is asked by the type of the place. */
export type Need =
  | "a list to go through"
  | "a list to take from"
  | "a list to test an item of"
  | "an index"
  | "a condition"
  | "a count"
  | "a length"
  | "values to show"
  | "a question"
  | "a caption";
export interface Use {
  readonly of: Step;
  readonly needs: Need;
}
/** Two values that an operator takes together. */
export interface Pair {
  readonly operator: Sum["operator"] | Compare["operator"];
  readonly left: Step;
  readonly right: Step;
}

interface Form<S extends Step> {
  /** Every step whose value it takes, in the order of evaluation. */
  takes(step: S): readonly Step[];
  uses(step: S): readonly Use[];
  pair(step: S): Pair | null;
  /** What a list in the value that it gives can come from: itself, or an item of it. */
  givesOf(step: S): readonly (Step | Variable | Body)[];
  /** Whether other code may run before the next step does (ADR 0016, "Where other code runs"). */
  letsOthersRun(step: S): boolean;
  /** Whether no step of its way comes after it. */
  readonly endsWay: boolean;
}
const NOTHING = (): readonly [] => [];
const NO_PAIR = (): null => null;
const NEVER = (): boolean => false;

const FORMS: { readonly [K in Step["kind"]]: Form<Extract<Step, { kind: K }>> } = {
  literal: {
    takes: NOTHING,
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  text: {
    takes: ({ shown }) => shown,
    uses: ({ shown }) => shown.map((of) => ({ of, needs: "values to show" })),
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  list: {
    takes: ({ cells }) => cells,
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: ({ cells }) => cells,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  read: {
    takes: NOTHING,
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: ({ variable }) => [variable],
    letsOthersRun: NEVER,
    endsWay: false,
  },
  host: {
    takes: NOTHING,
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  part: {
    takes: ({ of, index }) => [of, index],
    uses: ({ of, index, isTested }) => [
      { of, needs: isTested ? "a list to test an item of" : "a list to take from" },
      { of: index, needs: "an index" },
    ],
    pair: NO_PAIR,
    givesOf: ({ of, index }) => [of, index],
    letsOthersRun: NEVER,
    endsWay: false,
  },
  call: {
    takes: ({ args }) => args,
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: ({ callee }) => [callee],
    letsOthersRun: NEVER,
    endsWay: false,
  },
  sum: {
    takes: ({ left, right }) => [left, right],
    uses: NOTHING,
    pair: (step) => step,
    givesOf: ({ left, right }) => [left, right],
    letsOthersRun: NEVER,
    endsWay: false,
  },
  compare: {
    takes: ({ left, right }) => [left, right],
    uses: NOTHING,
    pair: (step) => step,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  nullTest: {
    takes: ({ of }) => [of],
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  ask: {
    takes: ({ question }) => [question],
    uses: ({ question }) => [{ of: question, needs: "a question" }],
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: () => true,
    endsWay: false,
  },
  store: {
    takes: ({ value }) => [value],
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  each: {
    takes: ({ of }) => [of],
    uses: ({ of }) => [{ of, needs: "a list to go through" }],
    pair: NO_PAIR,
    givesOf: ({ of }) => [of],
    letsOthersRun: NEVER,
    endsWay: false,
  },
  say: {
    takes: ({ value }) => [value],
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: ({ isInstant }) => !isInstant,
    endsWay: false,
  },
  wait: {
    takes: ({ length }) => (length === null ? [] : [length]),
    uses: ({ length }) => (length === null ? [] : [{ of: length, needs: "a length" }]),
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: ({ isNothing }) => !isNothing,
    endsWay: false,
  },
  show: {
    takes: ({ caption }) => [caption],
    uses: ({ caption }) => [{ of: caption, needs: "a caption" }],
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  condition: {
    takes: ({ value }) => [value],
    uses: ({ value }) => [{ of: value, needs: "a condition" }],
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  count: {
    takes: ({ value }) => [value],
    uses: ({ value }) => [{ of: value, needs: "a count" }],
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: false,
  },
  return: {
    takes: ({ value }) => (value === null ? [] : [value]),
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: true,
  },
  exit: {
    takes: NOTHING,
    uses: NOTHING,
    pair: NO_PAIR,
    givesOf: NOTHING,
    letsOthersRun: NEVER,
    endsWay: true,
  },
};
/** The row of a step, to be asked of that step only: the table's type gives each kind the row for its own steps. */
export const formOf = (step: Step): Form<Step> => FORMS[step.kind];
