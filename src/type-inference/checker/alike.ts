/** What is written alike: which conditions are one choice, and which parts of a list are one place. */
import {
  type Body,
  factsOf,
  operandsOf,
  type Part,
  type Step,
  type Turn,
  type Variable,
  type Way,
} from "./graph.js";

type Fork = Extract<Turn, { kind: "fork" }>;

/** A condition that stands more than once in a body, and that no two times gives another answer by itself. */
export interface Choice {
  readonly key: string;
  readonly variables: readonly Variable[];
  /** Whether its first side is the second one of the key: `!=` is read as `==`. */
  readonly isTurned: boolean;
  /** What stands in a text: of a list each time another element is shown (V30 §16). */
  readonly shown: readonly Step[];
}
export class Alike {
  readonly #choices = new Map<Fork, Choice | null>();
  readonly #counted = new Set<Body>();

  choiceOf(turn: Fork): Choice | null {
    const { body } = turn.condition;
    if (!this.#counted.has(body)) this.#count(body);
    return this.#choices.get(turn) ?? null;
  }
  #count(body: Body): void {
    this.#counted.add(body);
    const byKey = new Map<string, [Fork, Choice][]>();
    for (const fork of forksIn(body.way)) {
      const choice = readAs(fork.condition);
      if (choice === null) continue;
      const own = byKey.get(choice.key) ?? [];
      byKey.set(choice.key, own);
      own.push([fork, choice]);
    }
    for (const own of byKey.values())
      if (own.length > 1) for (const [fork, choice] of own) this.#choices.set(fork, choice);
  }
}
function forksIn(way: Way): readonly Fork[] {
  const next = [...way];
  const forks: Fork[] = [];
  for (const turn of next)
    if (turn.kind === "fork") {
      forks.push(turn);
      next.push(...turn.first, ...turn.second);
    } else if (turn.kind === "loop") next.push(...turn.body);
  return forks;
}
function readAs(condition: Step): Choice | null {
  const all = allIn(condition);
  if (all.some((step) => factsOf(step).variesByItself === true)) return null;
  const isNullTest = condition.kind === "nullTest";
  return {
    key: [...(isNullTest ? ["null"] : [nameOf(condition)]), ...all.slice(1).map(nameOf)].join(" "),
    variables: variablesIn(all),
    isTurned: isNullTest && condition.operator === "!=",
    shown: all.flatMap((step) => (step.kind === "text" ? step.shown : [])),
  };
}
/** A value with all that it is worked out from. */
function allIn(value: Step): readonly Step[] {
  const all = [value];
  for (const step of all) all.push(...operandsOf(step));
  return all;
}
const variablesIn = (all: readonly Step[]): readonly Variable[] => [
  ...new Set(all.flatMap((step) => (step.kind === "read" ? [step.variable] : []))),
];

/** A part of a variable, as long as each read of it takes the same place (V30 §13). */
interface Path {
  readonly key: string;
  /** The variable, and those that its indexes are: a store into one of them makes it another place. */
  readonly variables: readonly Variable[];
}
/** Null where an index is calculated: such a part is read anew each time. */
export function pathOf(part: Part): Path | null {
  const keys: string[] = [];
  const all: Step[] = [];
  let of: Step = part;
  for (; of.kind === "part"; of = of.of) {
    const index = allIn(of.index);
    // (a sum of literals is written out too)
    const isWritten = index.every(({ kind }) => kind === "literal" || kind === "sum");
    if (!isWritten && of.index.kind !== "read") return null;
    keys.push(index.map(nameOf).join(" "));
    all.push(...index);
  }
  if (of.kind !== "read") return null;
  return { key: [nameOf(of), ...keys].join(", "), variables: variablesIn([...all, of]) };
}

/** What tells a step from another of the same operands. */
function nameOf(step: Step): string {
  const own = `${step.kind} ${operandsOf(step).length}`;
  if (step.kind === "read") return `${own} ${nameOfVariable(sourceOf(step.variable))}`;
  if (step.kind === "literal") return `${own} ${JSON.stringify(step.value)}`;
  if (step.kind === "text")
    return `${own} ${JSON.stringify(step.parts.map((part) => (typeof part === "string" ? part : null)))}`;
  return "operator" in step ? `${own} ${step.operator}` : own;
}
/** Two variables of one name stand in different places. */
export const nameOfVariable = ({ name, stores }: Variable): string =>
  `${name} ${stores[0]?.at ?? "of a call"}`;
/** What a variable is a copy of, where no line ever stores into either again. */
function sourceOf(variable: Variable): Variable {
  let own = variable;
  for (let only = onlyStoreOf(own); only?.kind === "read"; only = onlyStoreOf(own)) {
    if (onlyStoreOf(only.variable) === null) return own;
    own = only.variable;
  }
  return own;
}
/** The value that a variable is declared with, where that is all that it ever holds. */
function onlyStoreOf({ parameter, stores }: Variable): Step | null {
  const [only, ...others] = stores;
  return parameter === null && others.length === 0 && only?.kind === "store" ? only.value : null;
}
