import type { Held } from "./maps.js";
import { Pairs } from "./pairs.js";
import type { Stores } from "./records.js";

/*
 * What a type stands under in the records: a number for each place in the script that one may stand at (`Values.widened`).
 */

/** What signs a part above this is a place, whose type fills it; below it are the steps of the script. */
export const PLACES = 3 << 29;

/** A number for each pair, the first of them above `last`. */
export class Numbers {
  readonly #known = new Pairs<number>();
  #last: number;

  public constructor(last: number) {
    this.#last = last;
  }

  public of(above: number, step: number): number {
    let id = this.#known.get(above, step);
    if (id === undefined) this.#known.set(above, step, (id = this.#last += 1));
    return id;
  }
}

/** What the places at and below a part that steps signed are named by. */
interface Name {
  readonly steps: Stores;
  /** The place that it was first read at. */
  from: number | null;
  /**
   * Whether it was read at another place too, so that it holds what several parts of its root took. A name that is read
   * below such a one alone takes what is told apart there.
   */
  shared: boolean;
}

/**
 * The places that a type may stand at: below a root (what a variable ever took, a list written in place, or what steps put
 * in together), by the steps that signed the last part above it and by the way down from there. So the script alone names
 * them, and there is an end to them: `tests/helpers/type-core/moment-depth.ts` holds each name to that. One name may stand
 * for several parts: `Values.tellApart`.
 */
export class Places {
  readonly #numbers = new Numbers(PLACES);
  /** Of each place that is no root, its root. */
  readonly #roots = new Map<number, number>();
  /** Of each place at or below a part that steps signed, its name. */
  readonly #names = new Map<number, Name>();
  readonly #records = new Map<number, Stores>();
  /** The root of all that steps signed in what steps put in: it is theirs, wherever it stands there. */
  readonly #recorded = this.#numbers.of(-1, 0);

  /** What a variable or a written list may be, by its number. */
  public root(number: number): number {
    return this.#numbers.of(-2, number);
  }

  /** What these steps put in. */
  public record(steps: Stores): number {
    const place = this.#numbers.of(-1, steps.id);
    this.#records.set(place, steps);
    this.#roots.set(place, this.#recorded);
    return place;
  }

  /** The steps whose record stands there; none where it is a place of its own. */
  public stepsAt(place: number): Stores | undefined {
    return this.#records.get(place);
  }

  /** A property, by its number, or the elements (`ELEMENTS`) of what stands at a place. */
  public below(place: number, part: number): number {
    const below = this.#under(place, this.#numbers.of(place, part));
    const name = this.#names.get(place);
    if (name !== undefined) this.#names.set(below, name);
    return below;
  }

  /** One for `type` alone where it stands at `places`, by the numbers of both: only for reads of a table that is finished. */
  public alone(place: number, type: Held): number {
    return this.#numbers.of(this.#numbers.of(-4, place), type.id);
  }

  /** What the parts of a part stand below that these steps signed together, wherever it is under the root of `place`. */
  public signed(place: number, steps: Stores): number {
    const root = this.rootOf(place);
    const signed = this.#under(root, this.#numbers.of(root, this.#numbers.of(-3, steps.id)));
    if (!this.#names.has(signed)) this.#names.set(signed, { steps, from: null, shared: false });
    return signed;
  }

  /** What stands at `place` is read by the name `signed`. */
  public read(signed: number, place: number): void {
    const name = this.#names.get(signed)!;
    name.from ??= place;
    if (name.shared || name.from === place) return;
    name.shared = true;
    this.sharedNames.push([this.rootOf(signed), name.steps]);
  }

  /** The names that several parts share, each by its root and its steps. */
  public readonly sharedNames: (readonly [number, Stores])[] = [];

  /** Whether what is known by the name of a place may come from another part. */
  public shared(place: number): boolean {
    return this.#names.get(place)?.shared === true;
  }

  public rootOf(place: number): number {
    return this.#roots.get(place) ?? place;
  }

  #under(above: number, place: number): number {
    this.#roots.set(place, this.rootOf(above));
    return place;
  }
}
