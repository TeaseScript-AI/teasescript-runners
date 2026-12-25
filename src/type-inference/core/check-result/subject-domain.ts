import { type ScalarKey } from "../../../switch-cases.js";
import { members, resolved, valueKindOfType, type StaticType } from "../../../static-types.js";
import { VALUE_KIND_NAMES, type ValueKind } from "../../../values/value-kinds.js";
import { keep, textUnits, type WorkLedger } from "../budget.js";
import type { ItemTag } from "../items.js";
import { type Allowed, KINDS } from "../narrowing/kind-bits.js";

/*
 * What a tested value can still be (#2660): the parts of its domain a test takes whole or not at all, each open (any
 * value of it) or listed (the values a producer gives). A `switch` carries one domain through its cases in source
 * order: each case may match where some part may pass it, and takes only what certainly passes.
 */

/** A part of a value's domain: a value kind, with numbers split by value into whole and fractional ones. */
export type Bucket = Exclude<ValueKind, "integer" | "number"> | "whole" | "fraction";

/** Whether a test passes every value of a bucket, none, or some. */
type Outcome = "always" | "never" | "maybe";

/** The bucket of a value of kind `of`, as `scalarKey` gives it: `integer` a whole number, `number` a fractional one. */
function bucketOf(of: ValueKind): Bucket {
  return of === "integer" ? "whole" : of === "number" ? "fraction" : of;
}

const ALL: readonly Bucket[] = [...new Set(VALUE_KIND_NAMES.map(bucketOf))];

/** The buckets a value of an item's kind can be in: `unknown` any, `number` whole or fractional, `empty` none. */
export function bucketsOfTag(tag: ItemTag): readonly Bucket[] {
  if (tag === "unknown") return ALL;
  if (tag === "empty") return [];
  return tag === "number" ? ["whole", "fraction"] : [bucketOf(tag)];
}

/** The buckets of a proof's kinds, where `number` stands for the numbers that are not whole. */
export function bucketsOfKinds(kinds: Allowed): Bucket[] {
  return KINDS.filter((_, at) => (kinds & (1 << at)) !== 0).map((kind) => bucketOf(kind));
}

/** The values of each bucket a producer lists, made once per producer and shared by every domain that starts from it. */
export type Listing = ReadonlyMap<Bucket, ReadonlySet<string>>;

/** A producer's values as a listing, charged as what the publication keeps (`literalUnits`). */
export function listingOf(work: WorkLedger, values: readonly ScalarKey[]): Listing {
  const listing = new Map<Bucket, Set<string>>();
  for (const { of, key } of values) {
    keep(work, textUnits(key.length));
    const bucket = bucketOf(of);
    let keys = listing.get(bucket);
    if (keys === undefined) listing.set(bucket, (keys = new Set()));
    keys.add(key);
  }
  return listing;
}

/** The values of the buckets every domain lists, whatever its producer: `null`, and both booleans. */
const OWN: Listing = new Map<Bucket, ReadonlySet<string>>([
  ["null", new Set(["null"])],
  ["boolean", new Set(["boolean:true", "boolean:false"])],
]);

/** The outcome of a written type's test (`value is T`) on each bucket, and the test's identity (`typeKey`). */
export interface TypeTest {
  readonly identity: string;
  readonly outcome: (bucket: Bucket) => Outcome;
}

/**
 * The outcome of `value is T` on each bucket (V30 §13): a scalar, `null` or a kind alone in `T` (`list`, `set`, `dict`,
 * `object`) passes all of its bucket (`integer` the whole numbers, `number` all numbers), a collection or object type
 * with element or property types some of it (they decide), and nothing else passes; a member whose kind is not known
 * passes some of every bucket.
 */
export function typeTest(work: WorkLedger, type: StaticType, identity: string): TypeTest {
  const always = new Set<Bucket>();
  const maybe = new Set<Bucket>();
  let open = false;
  for (const member of members(type).map(resolved)) {
    work.charge("indexSteps");
    const kind = valueKindOfType(member);
    if (kind === undefined) open = true;
    else if (
      (member.kind === "list" || member.kind === "set" || member.kind === "dict") &&
      resolved(member.element).kind !== "unknown"
    )
      maybe.add(bucketOf(kind));
    else if (member.kind === "object" && member.properties !== null) maybe.add(bucketOf(kind));
    else if (kind === "number") always.add("whole").add("fraction");
    else always.add(bucketOf(kind));
  }
  return {
    identity,
    outcome: (bucket) =>
      open ? "maybe" : always.has(bucket) ? "always" : maybe.has(bucket) ? "maybe" : "never",
  };
}

/** The outcome of `value == null` on each bucket. */
export const NULL_TEST: TypeTest = {
  identity: "null",
  outcome: (bucket) => (bucket === "null" ? "always" : "never"),
};

/**
 * What one evaluated value can still be. Its listed buckets share their producer's sets: a case removes a value by its
 * key (`#removed`) and counts what each listed bucket has left, so a domain is never copied.
 */
export class SubjectDomain {
  readonly #work: WorkLedger;
  /** The buckets that may hold any of their values. */
  readonly #open = new Set<Bucket>();
  /** The listed buckets' values, and how many of them no case has taken. */
  readonly #listed = new Map<Bucket, ReadonlySet<string>>();
  readonly #left = new Map<Bucket, number>();
  readonly #removed = new Set<string>();
  /** The type tests that every value still here failed, by identity, with whether the test was negated. */
  readonly #failed = new Map<string, boolean>();

  /**
   * A domain of `buckets`: those `listing` lists hold its values, `null` and `boolean` their own, and the rest any of
   * theirs.
   */
  public constructor(work: WorkLedger, buckets: Iterable<Bucket>, listing: Listing | null) {
    this.#work = work;
    for (const bucket of buckets) {
      work.charge("indexSteps");
      const keys = listing?.get(bucket) ?? OWN.get(bucket);
      if (keys === undefined) this.#open.add(bucket);
      else if (!this.#listed.has(bucket)) {
        this.#listed.set(bucket, keys);
        this.#left.set(bucket, keys.size);
      }
    }
  }

  /** Whether no value is left. */
  public isEmpty(): boolean {
    this.#work.charge("indexSteps");
    if (this.#open.size > 0) return false;
    for (const left of this.#left.values()) if (left > 0) return false;
    return true;
  }

  /** The live buckets: open, or listed with a value left. */
  #live(): Bucket[] {
    const live = [...this.#open];
    for (const [bucket, left] of this.#left) if (left > 0) live.push(bucket);
    return live;
  }

  /** Whether `key` may still be here: its bucket open, or listed with `key` not taken. */
  public holds({ of, key }: ScalarKey): boolean {
    this.#work.charge("indexSteps");
    const bucket = bucketOf(of);
    if (this.#open.has(bucket)) return true;
    return (
      (this.#left.get(bucket) ?? 0) > 0 &&
      this.#listed.get(bucket)!.has(key) &&
      !this.#removed.has(key)
    );
  }

  /** Takes a listed value; an open bucket keeps its values, since one literal never takes them all. */
  public take({ of, key }: ScalarKey): void {
    if (!this.holds({ of, key })) return;
    const bucket = bucketOf(of);
    if (this.#open.has(bucket)) return;
    this.#removed.add(key);
    this.#left.set(bucket, this.#left.get(bucket)! - 1);
  }

  /** Whether every live bucket is one of `buckets`. */
  public within(buckets: readonly Bucket[]): boolean {
    return this.#live().every((bucket) => buckets.includes(bucket));
  }

  /**
   * Whether a value here may pass `test` (`negated`: `is not`), and whether one may fail it, by its buckets and by the
   * tests every value here already failed: one failed again fails, its opposite passes.
   */
  public outcomes(test: TypeTest, negated: boolean): { pass: boolean; fail: boolean } {
    this.#work.charge("indexSteps");
    const failed = this.#failed.get(test.identity);
    const empty = this.isEmpty();
    if (failed !== undefined) {
      const passes = failed !== negated && !empty;
      return { pass: passes, fail: !passes && !empty };
    }
    let pass = false;
    let fail = false;
    for (const bucket of this.#live()) {
      this.#work.charge("indexSteps");
      const outcome = swapped(test.outcome(bucket), negated);
      if (outcome !== "never") pass = true;
      if (outcome !== "always") fail = true;
    }
    return { pass, fail };
  }

  /** Takes every value that certainly passes `test` (`negated`: `is not`); the rest failed it. */
  public takePassing(test: TypeTest, negated: boolean): void {
    this.#work.charge("indexSteps");
    const failed = this.#failed.get(test.identity);
    if (failed !== undefined) {
      if (failed !== negated) this.#clear();
      return;
    }
    for (const bucket of this.#live()) {
      this.#work.charge("indexSteps");
      if (swapped(test.outcome(bucket), negated) !== "always") continue;
      this.#open.delete(bucket);
      if (this.#left.has(bucket)) this.#left.set(bucket, 0);
    }
    this.#failed.set(test.identity, negated);
  }

  #clear(): void {
    this.#open.clear();
    for (const bucket of this.#left.keys()) this.#left.set(bucket, 0);
  }
}

function swapped(outcome: Outcome, negated: boolean): Outcome {
  return !negated
    ? outcome
    : outcome === "always"
      ? "never"
      : outcome === "never"
        ? "always"
        : "maybe";
}
