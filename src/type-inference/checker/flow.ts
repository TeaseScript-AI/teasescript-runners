import type { Binding, Reach, Step } from "./reach.js";
import type { Decision, Run } from "./runs.js";

/** A shared answer for a variable at a store, an entry or a meeting of ways.
 * Its inputs are earlier answers, never a flattened list of reaching stores. */
export interface Feed {
  readonly at: Step;
  readonly variable: Binding;
  readonly from: Feed[];
}

export function included(run: Run) {
  return run.kind === "somebody" || (run.kind === "nobody" && run.reason === "unused");
}

export class Flow {
  readonly #memo = new Map<Binding, Map<Step, Feed>>();
  constructor(
    readonly graph: Reach,
    readonly runs: Decision,
    readonly changes: (step: Step, variable: Binding) => boolean = () => false,
  ) {}

  #previous(step: Step) {
    const paths = step.before.filter((x) => included(this.runs(x)));
    if (step.stage === "parameter" && paths.length > 1) return paths.slice(1);
    // Also follow an excluded region within itself when checking its mistakes.
    return paths.length ? paths : step.before;
  }

  before(step: Step, variable: Binding): Feed {
    const memo = this.#memo.get(variable) ?? new Map<Step, Feed>();
    this.#memo.set(variable, memo);
    const todo: Feed[] = [];
    const after = (start: Step): Feed => {
      const passed: Step[] = [];
      let at = start;
      for (;;) {
        const known = memo.get(at);
        if (known) {
          for (const old of passed) memo.set(old, known);
          return known;
        }
        passed.push(at);
        this.graph.work.charge(at.body);
        const begin = at.write === variable || at.stage === "entry";
        if (
          begin ||
          at.before.length !== 1 ||
          at.test?.binding === variable ||
          this.changes(at, variable)
        ) {
          const feed: Feed = { at, variable, from: [] };
          for (const old of passed) memo.set(old, feed);
          if (!begin) todo.push(feed);
          return feed;
        }
        at = at.before[0]!;
      }
    };
    const previous =
      step.read === variable && step.earlier && !variable.shared
        ? [step.earlier]
        : this.#previous(step);
    const result =
      previous.length === 1
        ? after(previous[0]!)
        : { at: step, variable, from: previous.map(after) };
    while (todo.length) {
      const feed = todo.pop()!;
      for (const parent of this.#previous(feed.at)) feed.from.push(after(parent));
    }
    return result;
  }
}
