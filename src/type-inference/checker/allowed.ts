/**
 * The sides that a place takes, or that a test leaves: these and no others, or all but these. Where a shape meets one
 * kind of that shape it may leave a side too many, and never one too few.
 */
import type { Collection, Kinds, PlainSide, Shape } from "./kinds.js";

/** A shape stands for every collection of that shape. */
type Member = PlainSide | Shape | Collection;
const shapeOf = (member: Member): Shape | null =>
  typeof member === "object"
    ? member.shape
    : member === "list" || member === "set" || member === "dict"
      ? member
      : null;

export class Allowed {
  private constructor(
    private readonly isNot: boolean,
    private readonly members: ReadonlySet<Member>,
  ) {}

  static readonly all = new Allowed(true, new Set());
  static only(...members: readonly (PlainSide | Shape)[]): Allowed {
    return new Allowed(false, new Set(members));
  }
  static not(...members: readonly (PlainSide | Shape)[]): Allowed {
    return new Allowed(true, new Set(members));
  }
  static ofKinds(kinds: Kinds): Allowed {
    return new Allowed(false, new Set([...kinds.plain, ...kinds.collections]));
  }

  takes(side: PlainSide | Collection): boolean {
    return this.#names(side) !== this.isNot;
  }
  /** Whether the member is named, by itself or by its shape. */
  #names(member: Member): boolean {
    return (
      this.members.has(member) || (typeof member === "object" && this.members.has(member.shape))
    );
  }
  get opposite(): Allowed {
    return new Allowed(!this.isNot, this.members);
  }
  isSame(other: Allowed): boolean {
    return (
      this === other ||
      (this.isNot === other.isNot &&
        this.members.size === other.members.size &&
        [...this.members].every((each) => other.members.has(each)))
    );
  }
  /** What both take. */
  and(other: Allowed): Allowed {
    if (this.isSame(other) || other.isSame(Allowed.all)) return this;
    if (this.isSame(Allowed.all)) return other;
    if (this.isNot && other.isNot)
      return new Allowed(true, new Set([...this.members, ...other.members]));
    if (this.isNot) return other.and(this);
    const own = [...this.members];
    const left = other.isNot
      ? own.filter((each) => !other.#names(each))
      : [
          ...own.filter((each) => other.#names(each)),
          ...[...other.members].filter((each) => this.#names(each)),
        ];
    return new Allowed(false, new Set(left));
  }
  /** What either takes. */
  or(other: Allowed): Allowed {
    if (this.isSame(other)) return this;
    if (!this.isNot && !other.isNot)
      return new Allowed(false, new Set([...this.members, ...other.members]));
    if (!this.isNot) return other.or(this);
    const own = [...this.members];
    const refused = other.isNot
      ? // (what both refuse)
        [
          ...own.filter((each) => other.#names(each)),
          ...[...other.members].filter((each) => this.#names(each)),
        ]
      : own.filter((each) => !other.#names(each) && !other.#hasPartOf(each));
    return new Allowed(true, new Set(refused));
  }
  #hasPartOf(member: Member): boolean {
    const shape = shapeOf(member);
    return (
      shape !== null &&
      shape === member &&
      [...this.members].some((each) => shapeOf(each) === shape)
    );
  }
}
