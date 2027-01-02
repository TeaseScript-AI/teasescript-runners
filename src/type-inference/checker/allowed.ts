/**
 * The sides that a place takes, or that a test leaves: these and no others, or all but these. Where a shape meets one
 * kind of that shape it may leave a side too many, and never one too few.
 */
import type { Collection, Kinds, PlainSide, Shape } from "./kinds.js";

/** A shape stands for every collection of that shape. */
type Member = PlainSide | Shape | Collection;
interface Sides {
  /** Whether it is all but the members. */
  readonly isNot: boolean;
  readonly members: ReadonlySet<Member>;
}
const these = (members: Iterable<Member>): Sides => ({ isNot: false, members: new Set(members) });
const allBut = (members: Iterable<Member>): Sides => ({ isNot: true, members: new Set(members) });

export class Allowed {
  private constructor(
    private readonly sides: Sides,
    /** What a value is there of which nobody knew the kind, where a test names it. */
    readonly tells: Kinds | null = null,
  ) {}

  static readonly all = new Allowed(allBut([]));
  static only(...members: readonly (PlainSide | Shape)[]): Allowed {
    return new Allowed(these(members));
  }
  static not(...members: readonly (PlainSide | Shape)[]): Allowed {
    return new Allowed(allBut(members));
  }
  static ofKinds(kinds: Kinds): Allowed {
    return new Allowed(these([...kinds.plain, ...kinds.collections]));
  }
  telling(kinds: Kinds): Allowed {
    return new Allowed(this.sides, kinds);
  }

  takes(side: PlainSide | Collection): boolean {
    return names(this.sides, side) !== this.sides.isNot;
  }
  get opposite(): Allowed {
    return new Allowed({ isNot: !this.sides.isNot, members: this.sides.members });
  }
  get isAll(): boolean {
    return this.sides.isNot && this.sides.members.size === 0 && this.tells === null;
  }
  /** Whether it names what it takes, so that it asks for a kind and not only for no `null`. */
  get asksKind(): boolean {
    return !this.sides.isNot;
  }
  isSame(other: Allowed): boolean {
    if (this === other) return true;
    const [own, others] = [this.sides, other.sides];
    return (
      own.isNot === others.isNot &&
      this.tells === other.tells &&
      own.members.size === others.members.size &&
      [...own.members].every((each) => others.members.has(each))
    );
  }
  /** What both take. */
  and(other: Allowed): Allowed {
    if (this.isSame(other) || other.isAll) return this;
    if (this.isAll) return other;
    const [own, others] = [this.tells, other.tells];
    const tells =
      own === null ? others?.allowed(this) : others === null ? own.allowed(other) : own.and(others);
    return new Allowed(bothOf(this.sides, other.sides), tells ?? null);
  }
  /** What either takes. */
  or(other: Allowed): Allowed {
    if (this.isSame(other)) return this;
    const tells = this.tells !== null && other.tells !== null ? this.tells.or(other.tells) : null;
    return new Allowed(eitherOf(this.sides, other.sides), tells);
  }
}

/** Whether the member is named, by itself or by its shape. */
const names = ({ members }: Sides, member: Member): boolean =>
  members.has(member) || (typeof member === "object" && members.has(member.shape));
function bothOf(a: Sides, b: Sides): Sides {
  if (a.isNot && b.isNot) return allBut([...a.members, ...b.members]);
  if (a.isNot) return bothOf(b, a);
  return these(
    b.isNot
      ? [...a.members].filter((each) => !names(b, each))
      : [
          ...[...a.members].filter((each) => names(b, each)),
          ...[...b.members].filter((each) => names(a, each)),
        ],
  );
}
function eitherOf(a: Sides, b: Sides): Sides {
  if (!a.isNot && !b.isNot) return these([...a.members, ...b.members]);
  if (!a.isNot) return eitherOf(b, a);
  const own = [...a.members];
  return allBut(
    b.isNot
      ? // (what both refuse)
        [
          ...own.filter((each) => names(b, each)),
          ...[...b.members].filter((each) => names(a, each)),
        ]
      : own.filter((each) => !names(b, each) && !hasPartOf(b, each)),
  );
}
const shapeOf = (member: Member): Shape | null =>
  typeof member === "object"
    ? member.shape
    : member === "list" || member === "set" || member === "dict"
      ? member
      : null;
const hasPartOf = ({ members }: Sides, member: Member): boolean => {
  const shape = shapeOf(member);
  return shape !== null && shape === member && [...members].some((each) => shapeOf(each) === shape);
};
