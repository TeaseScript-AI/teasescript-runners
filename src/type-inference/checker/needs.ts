/** What a body needs of the bodies around it, by the text alone, with all that it calls or shows. */
import { circlesOf, partsOf } from "./circles.js";
import type { Body, Script, Step, Variable } from "./graph.js";

export class Needs {
  readonly #of = new Map<Body, ReadonlySet<Variable>>();
  /** The circles of functions that call each other: a block that one of them shows runs by itself. */
  readonly #circles: ReadonlyMap<Body, number>;
  readonly #shared = new Set<Variable>();
  /** For each block the variables that it names and that some block, shown before their `let`, may find not made yet. */
  readonly #late = new Map<Body, readonly Variable[]>();

  constructor({ bodies }: Script) {
    const next = (body: Body): readonly Body[] => body.steps.flatMap(runsOf);
    const showing = new Set<Body>();
    for (const { members } of partsOf(bodies, next)) {
      const all = new Set(members.flatMap((body) => namedIn(body)));
      for (const body of members)
        for (const run of next(body))
          for (const variable of this.#of.get(run) ?? []) all.add(variable);
      for (const body of members)
        this.#of.set(body, new Set([...all].filter((variable) => isInSight(variable, body))));
      const leads = members.some((body) =>
        body.steps.some(
          (step) => step.kind === "show" || runsOf(step).some((run) => showing.has(run)),
        ),
      );
      if (leads) for (const body of members) showing.add(body);
    }
    this.#circles = circlesOf(bodies, (body) =>
      body.steps.flatMap((step) => (step.kind === "call" ? [step.callee] : [])),
    );
    for (const body of bodies)
      for (const variable of namedIn(body)) if (variable.owner !== body) this.#shared.add(variable);
    const byBlocks = new Set(
      bodies.flatMap((body) => (body.kind === "block" ? [...this.of(body)] : [])),
    );
    const all = new Set<Variable>();
    for (const body of bodies) {
      const before = new Set<Body>();
      const named = new Set<Variable>();
      for (const step of body.steps) {
        if (step.kind === "store" && step.isDeclaration && named.has(step.variable))
          all.add(step.variable);
        for (const run of runsOf(step)) {
          if (before.has(run) || !(step.kind === "show" || showing.has(run))) continue;
          before.add(run);
          for (const variable of this.of(run)) if (byBlocks.has(variable)) named.add(variable);
        }
      }
    }
    if (all.size === 0) return;
    for (const body of bodies)
      if (body.kind === "block")
        this.#late.set(
          body,
          [...this.of(body)].filter((variable) => all.has(variable)),
        );
  }
  /** The variables from outside that it names, or anything that it calls or shows. */
  of(body: Body): ReadonlySet<Variable> {
    return this.#of.get(body)!;
  }
  /** The number of the circle of calls that a body stands in, or null. */
  circleOf(body: Body): number | null {
    return this.#circles.get(body) ?? null;
  }
  /** Whether another body than its own names a variable. */
  isShared(variable: Variable): boolean {
    return this.#shared.has(variable);
  }
  get hasLate(): boolean {
    return this.#late.size > 0;
  }
  lateOf(block: Body): readonly Variable[] {
    return this.#late.get(block)!;
  }
}
const runsOf = (step: Step): readonly Body[] =>
  step.kind === "call" ? [step.callee] : step.kind === "show" ? [step.block] : [];
const namedIn = ({ steps }: Body): readonly Variable[] => [
  ...new Set(steps.flatMap((step) => ("variable" in step ? [step.variable] : []))),
];
/** Whether a body sees a variable that is not its own: one of the file, or of a body whose line shows it. */
function isInSight({ owner }: Variable, body: Body): boolean {
  if (owner === body) return false;
  if (owner.kind === "file") return true;
  for (let at = body.shownIn; at !== null; at = at.shownIn) if (at === owner) return true;
  return false;
}
