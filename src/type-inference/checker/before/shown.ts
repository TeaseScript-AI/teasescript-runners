/**
 * What the text plainly shows of a store and a later copy: a play in which the store has put its thing in, and it is
 * still there at the copy (ADR 0044, rule 10). Nothing here asks what runs.
 */
import type { Body, Branch, Loop, Script, Sides, Step, Turn, Variable, Way } from "../graph.js";

/** A way or a loop in which a step stands, and the one around it. */
interface Inside {
  readonly outer: Inside | null;
  readonly depth: number;
  readonly in:
    | { readonly kind: "branch"; readonly branch: Branch; readonly isTaken: boolean }
    | { readonly kind: "loop"; readonly loop: Loop }
    /** The right side of an `and`, an `or` or an `otherwise`. */
    | { readonly kind: "side" };
}
/** A condition that is one variable with one store, or a test on one: which, and how it comes out on this way. */
interface Flag {
  readonly variable: Variable;
  readonly test: Branch["test"];
  readonly is: boolean;
}
export type Shown = "shown" | "apart" | "unknown";

const CHANCES = new Set(["random", "randomInteger", "chance", "percentChance"]);

export class ShownByText {
  readonly #inside = new Map<Step, Inside | null>();
  readonly #goes = new Map<Body, boolean>();

  constructor({ bodies }: Script) {
    for (const { parameters, way } of bodies) {
      for (const { fallback } of parameters) if (fallback !== null) this.#along(fallback.way, null);
      this.#along(way, null);
    }
  }
  // DEPTH: ways in ways, which `compiler.checker-nesting` bounds.
  #along(way: Way, outer: Inside | null): void {
    const into = (own: Way, inside: Inside["in"]): void => this.#along(own, within(outer, inside));
    for (const turn of way) {
      switch (turn.kind) {
        case "step":
          this.#inside.set(turn.step, outer);
          break;
        case "fork":
          this.#fork(turn, outer);
          break;
        case "loop":
          this.#along(turn.head, outer);
          into(turn.body, { kind: "loop", loop: turn });
          break;
        case "either":
          into(turn.way, { kind: "side" });
          break;
        case "logic":
          this.#sides(turn.step.sides, outer);
          break;
        case "line":
        case "break":
        case "continue":
          break;
      }
    }
  }
  /** Each branch stands behind the ones above it that are not taken. */
  #fork({ branches, last }: Extract<Turn, { kind: "fork" }>, outer: Inside | null): void {
    let past = outer;
    for (const branch of branches) {
      this.#along(branch.head, past);
      this.#along(branch.way, within(past, { kind: "branch", branch, isTaken: true }));
      past = within(past, { kind: "branch", branch, isTaken: false });
    }
    this.#along(last, past);
  }
  #sides(sides: Sides, outer: Inside | null): void {
    if (sides.kind === "plain") this.#along(sides.way, outer);
    else if (sides.kind === "not") this.#sides(sides.of, outer);
    else
      for (const [i, part] of sides.parts.entries())
        this.#sides(part, i === 0 ? outer : within(outer, { kind: "side" }));
  }

  /** `emptiers` are the lines that may take out again what the store put in. */
  of(filler: Step, copy: Step, emptiers: readonly Step[] = []): Shown {
    const own = this.#inside.get(filler);
    const at = this.#inside.get(copy);
    if (own === undefined || at === undefined) return "unknown";
    return filler.body === copy.body
      ? this.#inOneBody({ step: filler, inside: own }, { step: copy, inside: at }, emptiers)
      : this.#overABlock(filler, copy, emptiers);
  }
  /** A block counts from the line that starts it (rule 8). */
  #overABlock(filler: Step, copy: Step, emptiers: readonly Step[]): Shown {
    const show =
      this.#showOf(copy.body, filler.body) ?? this.#showOf(filler.body, copy.body) ?? null;
    if (show === null) return "unknown";
    const isOpen =
      [filler, copy, show].every((each) => this.#opens(each)) &&
      emptiers.every((each) => (each.kind === "store" && each.isDeclaration) || this.#opens(each));
    return isOpen ? "shown" : "unknown";
  }
  /** The one line of a body that shows this block for good. */
  #showOf(outer: Body, block: Body): Step | undefined {
    if (block.kind !== "block" || block.shownIn !== outer || block.runBy.length !== 1)
      return undefined;
    let goes = this.#goes.get(outer);
    if (goes === undefined)
      this.#goes.set(outer, (goes = outer.steps.some(({ kind }) => kind === "gone")));
    return goes ? undefined : block.runBy[0];
  }
  #opens(step: Step): boolean {
    return around(this.#inside.get(step) ?? null).every((each) => opens(each, false));
  }
  #inOneBody(
    filler: { readonly step: Step; readonly inside: Inside | null },
    copy: { readonly step: Step; readonly inside: Inside | null },
    emptiers: readonly Step[],
  ): Shown {
    const flagged = flagsIn(around(filler.inside));
    if (flagged.some((a) => flagged.some((b) => isSameAsk(a, b) && a.is !== b.is))) return "apart";
    const common = meeting(filler.inside, copy.inside);
    const mine = around(filler.inside, common);
    const flags = flagsIn(mine);
    for (const each of around(copy.inside, common)) {
      const flag = flagOf(each);
      const same = flag === null ? undefined : flags.find((other) => isSameAsk(flag, other));
      if (same !== undefined && same.is !== flag!.is) return "apart";
      if (same === undefined && !opens(each, true)) return "unknown";
    }
    if (!mine.every((each) => opens(each, false))) return "unknown";
    const shared = around(common);
    const isInLoop = shared.some((each) => each.in.kind === "loop");
    if (!this.#isKept(filler.step, copy.step, emptiers, isInLoop)) return "unknown";
    // (what stands below the copy comes before it only the next time round)
    const isBefore =
      filler.step.number < copy.step.number ||
      shared.some((each) => each.in.kind === "loop" && opens(each, false)) ||
      copy.step.body.runBy.some((jump) => jump.body === copy.step.body && this.#opens(jump));
    return isBefore ? "shown" : "unknown";
  }
  /** What empties it in between stays out only where an answer or a chance keeps it out. */
  #isKept(filler: Step, copy: Step, emptiers: readonly Step[], isInLoop: boolean): boolean {
    const own = new Set(around(this.#inside.get(filler) ?? null));
    return emptiers.every((each) => {
      const isHere = each.body === copy.body;
      const isBetween = isHere
        ? each.number > filler.number || isInLoop
        : !(each.kind === "store" && each.isDeclaration && each.at < filler.at);
      if (!isBetween) return true;
      if (!isHere && this.#showOf(copy.body, each.body) === undefined) return false;
      return around(this.#inside.get(each) ?? null).every(
        (inside) => own.has(inside) || opens(inside, false),
      );
    });
  }
}
const within = (outer: Inside | null, inside: Inside["in"]): Inside => ({
  outer,
  depth: (outer?.depth ?? 0) + 1,
  in: inside,
});
/** All that a step stands in, up to `end`, from the inside out. */
function around(inside: Inside | null, end: Inside | null = null): readonly Inside[] {
  const all: Inside[] = [];
  for (let at = inside; at !== null && at !== end; at = at.outer) all.push(at);
  return all;
}
/** The innermost one in which both stand. */
function meeting(a: Inside | null, b: Inside | null): Inside | null {
  let [one, other] = [a, b];
  while (one !== other) {
    if ((one?.depth ?? 0) >= (other?.depth ?? 0)) one = one?.outer ?? null;
    else other = other?.outer ?? null;
  }
  return one;
}
const isSameAsk = (a: Flag, b: Flag): boolean =>
  a.variable === b.variable &&
  (a.test === b.test ||
    (a.test !== null && b.test !== null && a.test.onTrue.isSame(b.test.onTrue)));
const flagsIn = (all: readonly Inside[]): readonly Flag[] =>
  all.map(flagOf).filter((flag) => flag !== null);
function flagOf({ in: inside }: Inside): Flag | null {
  if (inside.kind !== "branch") return null;
  const { branch, isTaken } = inside;
  if (branch.test !== null) return asFlag(branch.test.tested, branch.test, isTaken);
  const { condition } = branch;
  return condition.kind === "logic"
    ? flagIn(condition.sides, isTaken)
    : asFlag(condition, null, isTaken);
}
// DEPTH: a `not` in another one, which `compiler.checker-nesting` bounds.
function flagIn(sides: Sides, is: boolean): Flag | null {
  if (sides.kind === "not") return flagIn(sides.of, !is);
  return sides.kind === "plain" ? asFlag(sides.value, sides.test, is) : null;
}
const asFlag = (step: Step, test: Branch["test"], is: boolean): Flag | null =>
  step.kind === "read" && step.variable.parameter === null && step.variable.stores.length === 1
    ? { variable: step.variable, test, is }
    : null;

/** Whether this way or loop surely runs, or an answer or a chance can make it run. */
function opens({ in: inside }: Inside, isHere: boolean): boolean {
  if (inside.kind === "side") return false;
  if (inside.kind === "loop") {
    const { runs, condition } = inside.loop;
    return runs === "surely" || runs === "endlessly" || byPlayer(condition, isHere);
  }
  const { runs, condition } = inside.branch;
  return runs === "maybe" ? byPlayer(condition, isHere) : (runs === "always") === inside.isTaken;
}
/**
 * Whether an answer or a chance alone says how this comes out. With `isHere` it has to be one that stands in the
 * condition itself.
 */
// DEPTH: a condition in another one, which `compiler.checker-nesting` bounds, and one copy for each variable.
function byPlayer(step: Step | null, isHere: boolean): boolean {
  if (step === null) return false;
  if (step.kind === "ask") return true;
  if (step.kind === "known") return CHANCES.has(step.row.name);
  if (step.kind === "read") {
    const { parameter, stores } = step.variable;
    const [store] = stores;
    const isOne = !isHere && parameter === null && stores.length === 1 && store?.kind === "store";
    return isOne && byPlayer(store.value, false);
  }
  const parts = partsOf(step);
  return (
    parts.some((each) => byPlayer(each, isHere)) &&
    parts.every((each) => each.kind === "literal" || byPlayer(each, isHere))
  );
}
function partsOf(step: Step): readonly Step[] {
  if (step.kind === "compare" || step.kind === "same" || step.kind === "sum")
    return [step.left, step.right];
  if (step.kind === "nullTest") return [step.of];
  return step.kind === "logic" ? valuesOf(step.sides) : [];
}
// DEPTH: conditions in conditions, which `compiler.checker-nesting` bounds.
const valuesOf = (sides: Sides): readonly Step[] =>
  sides.kind === "plain"
    ? [sides.value]
    : sides.kind === "not"
      ? valuesOf(sides.of)
      : sides.parts.flatMap(valuesOf);
