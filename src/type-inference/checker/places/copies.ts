/**
 * What a copy takes along (ADR 0044, rule 10): the kind of its source where the text shows that something of that kind
 * is in it at that line; only its emptiness where nothing can be; and else nobody knows.
 */
import { changedBy } from "../changes.js";
import type { Before } from "../before/before.js";
import { ShownByText } from "../before/shown.js";
import type { Found } from "../before/walk.js";
import { rootOf } from "../before/asked.js";
import type { Body, Part, Read, Script, Step, Variable } from "../graph.js";
import type { Kinds } from "../kinds.js";
import type { Fixed } from "../literals.js";
import type { Line, Reading } from "./place.js";

export class Copies {
  readonly #shown: ShownByText;
  /** The lines of each body that put something into a variable or take something out. */
  readonly #changes = new Map<Variable, Map<Body, Step[]>>();
  readonly #shownAt = new Map<Step, readonly Step[]>();

  constructor(
    script: Script,
    private readonly before: Before,
    private readonly fixed: Fixed,
  ) {
    this.#shown = new ShownByText(script);
    for (const body of script.bodies)
      for (const step of body.steps) {
        const changed = changedBy(step);
        if (changed === null) continue;
        const own = this.#changes.get(changed.variable) ?? new Map<Body, Step[]>();
        this.#changes.set(changed.variable, own);
        own.set(body, [...(own.get(body) ?? []), step]);
      }
  }

  /** Whether the text does not show what was in the source of this value. */
  isDoubt(line: Line): boolean {
    const { step, reading } = line;
    if (step.kind === "call") return this.#isDoubtfulResult(reading.calls.get(step), new Set());
    if (step.kind === "part") return this.#isDoubtfulPart(step, reading);
    if (step.kind !== "read" || reading.placeOf(step.variable).isWritten) return false;
    if (reading.placeOf(step.variable).doubt !== null) return true;
    const found = this.before.found.get(step);
    return found !== undefined && this.#isDoubtfulRead(step, found, reading);
  }
  #isDoubtfulPart(step: Part, reading: Reading): boolean {
    const root = rootOf(step);
    if (root.kind !== "read" || this.cellOf(step) !== undefined) return false;
    const { items } = reading.at(step.of).kinds;
    const mayBeEmpty = items.says && items.each.some((side) => !side.says && !side.isOpen);
    return mayBeEmpty || reading.placeOf(root.variable).doubt !== null;
  }
  #isDoubtfulRead(step: Read, { all, bare }: Found, reading: Reading): boolean {
    const { arrivals } = reading.placeOf(step.variable);
    if (!arrivals.at(all).says) return false;
    const mayBeBare = bare.empty !== null && !arrivals.says(bare.empty);
    if (!mayBeBare && arrivals.emptyAt(bare) === null) return false;
    // (behind a line that takes something out nobody counts what is left)
    if (bare.isDrained) return true;
    const emptiers = [...arrivals.storesAt(bare)].filter((each) => !arrivals.says(each));
    return !this.#shownFor(step).some(
      (filler) =>
        arrivals.says(filler) &&
        arrivals.storesAt(all).has(filler) &&
        this.#shown.of(filler, step, emptiers) === "shown",
    );
  }
  /** What a function gives back may be a copy of something as well. */
  // DEPTH: functions that give back what another one gives, each once.
  #isDoubtfulResult(own: Reading | undefined, seen: Set<Reading>): boolean {
    if (own === undefined || own.result.isWritten || seen.has(own)) return false;
    seen.add(own);
    return own.body.steps.some((step) => {
      if (step.kind !== "return" || step.value === null) return false;
      return step.value.kind === "call"
        ? this.#isDoubtfulResult(own.calls.get(step.value), seen)
        : this.isDoubt(own.at(step.value));
    });
  }
  /** The stores of which the text shows, as long as nothing comes in between, that they can have run before this copy. */
  #shownFor(step: Read): readonly Step[] {
    let own = this.#shownAt.get(step);
    if (own !== undefined) return own;
    const { body } = step;
    const near = [
      body,
      ...(body.shownIn === null ? [] : [body.shownIn]),
      ...body.steps.flatMap((each) => (each.kind === "show" ? [each.block] : [])),
    ];
    own = near
      .flatMap((each) => this.#changes.get(step.variable)?.get(each) ?? [])
      .filter((filler) => this.#shown.of(filler, step) === "shown");
    this.#shownAt.set(step, own);
    return own;
  }
  /** Whether no line that says a kind can have run before this copy, for they stand on the two sides of one answer. */
  isApart({ reading }: Line, step: Read, { all }: Found): boolean {
    const near = this.#changes.get(step.variable)?.get(step.body) ?? [];
    const isApart = (filler: Step): boolean => this.#shown.of(filler, step) === "apart";
    if (!near.some(isApart)) return false;
    const { arrivals } = reading.placeOf(step.variable);
    return [...arrivals.storesAt(all)].every((each) => !arrivals.says(each) || isApart(each));
  }
  /** What the lines on this copy's own side have brought: none of them says a kind. */
  emptinessOf({ all }: Found, step: Read, line: Line, none: Kinds): Kinds {
    const { arrivals } = line.reading.placeOf(step.variable);
    let kinds = none;
    for (const each of arrivals.storesAt(all)) {
      arrivals.watch(each, line);
      if (!arrivals.says(each)) kinds = kinds.or(arrivals.of(each));
    }
    return kinds;
  }

  /** The cell that an item is, where the whole collection is written out and nothing has changed it since. */
  // DEPTH: how many steps the text goes into a collection.
  cellOf(step: Part): Step | undefined {
    if (step.other !== null || step.by.kind !== "index") return undefined;
    const from = step.of.kind === "part" ? this.cellOf(step.of) : this.#writtenOut(step.of);
    if (from?.kind !== "list" || from.body !== step.body) return undefined;
    const at = this.#constant(step.by.index);
    if (at === undefined) return undefined;
    if (from.keys === null)
      return from.shape === "list" && typeof at === "number" ? from.cells[at] : undefined;
    const keys = from.keys.map((key) => this.fixed.of(key));
    return keys.includes(undefined) ? undefined : from.cells[keys.lastIndexOf(at)];
  }
  #writtenOut(step: Step): Step | undefined {
    const only = step.kind === "read" ? this.before.found.get(step)?.all.only : null;
    return only !== null && only !== undefined && only !== "many" && only.kind === "store"
      ? only.value
      : undefined;
  }
  #constant(index: Step): ReturnType<Fixed["of"]> {
    if (index.kind === "literal") return index.value;
    if (index.kind !== "read") return undefined;
    const [store, ...others] = index.variable.stores;
    return store?.kind === "store" && others.length === 0 && store.body === index.body
      ? this.fixed.of(store.value)
      : undefined;
  }
}
